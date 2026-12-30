use chrono::Local;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::hash_map::RandomState;
use std::collections::VecDeque;
use std::ffi::c_void;
use std::fs::{self, OpenOptions};
use std::hash::{BuildHasher, Hasher};
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND,
    ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, HANDLE, HWND, WAIT_OBJECT_0,
};
use windows::Win32::Globalization::{MultiByteToWideChar, CP_OEMCP, MB_ERR_INVALID_CHARS};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW,
    RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
    KEY_SET_VALUE, REG_BINARY, REG_DWORD, REG_OPTION_NON_VOLATILE, REG_QWORD, REG_SZ,
    REG_VALUE_TYPE,
};
use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
use windows::Win32::System::Threading::{
    CreateMutexW, GetCurrentProcess, GetExitCodeProcess, OpenProcess, OpenProcessToken,
    WaitForSingleObject, PROCESS_SYNCHRONIZE,
};
use windows::Win32::UI::Shell::{
    ShellExecuteExW, ShellExecuteW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, SetForegroundWindow, ShowWindow, SW_HIDE, SW_RESTORE, SW_SHOW, SW_SHOWNORMAL,
};

const MAX_IN_MEMORY_LOGS: usize = 500;
const MAX_AUDIT_LOG_BYTES: u64 = 512 * 1024;
const MAX_REG_ENUM_ITEMS: u32 = 16_384;
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;
static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(
        system_information_class: u32,
        system_information: *mut c_void,
        system_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
}

pub(crate) unsafe fn nt_query_system_information(
    system_information_class: u32,
    system_information: *mut c_void,
    system_information_length: u32,
    return_length: *mut u32,
) -> i32 {
    NtQuerySystemInformation(
        system_information_class,
        system_information,
        system_information_length,
        return_length,
    )
}

pub fn decode_utf16le_nul(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .take_while(|&u| u != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

pub fn system32_exe(name: &str) -> PathBuf {
    let mut buf = [0u16; 512];
    let len = unsafe { GetSystemDirectoryW(Some(&mut buf)) } as usize;
    if len > 0 && len < buf.len() {
        let dir = String::from_utf16_lossy(&buf[..len]);
        return PathBuf::from(dir).join(name);
    }
    PathBuf::from(r"C:\Windows\System32").join(name)
}

pub(crate) fn lock_or_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn random_hex_128() -> String {
    let mut parts = [0u64; 2];
    for slot in &mut parts {
        let mut h = RandomState::new().build_hasher();
        h.write_u32(std::process::id());
        h.write_u64(ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed));
        if let Ok(dur) = SystemTime::now().duration_since(UNIX_EPOCH) {
            h.write_u128(dur.as_nanos());
        }
        *slot = h.finish();
    }
    format!("{:016x}{:016x}", parts[0], parts[1])
}

pub fn write_json_atomic(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent dir for {}: {e}", path.display()))?;
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("state.json");
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_file_name(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));

    let write_res = (|| -> Result<(), String> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temp file {}: {e}", tmp_path.display()))?;
        f.write_all(content)
            .map_err(|e| format!("Failed to write temp file {}: {e}", tmp_path.display()))?;
        f.sync_all()
            .map_err(|e| format!("Failed to sync temp file {}: {e}", tmp_path.display()))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to atomically replace {}: {err}",
            path.display()
        ));
    }
    Ok(())
}

pub fn encode_base64_custom(bytes: &[u8], url_safe: bool, pad: bool) -> String {
    const STD_TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const URL_TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let table = if url_safe { URL_TABLE } else { STD_TABLE };
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(table[((n >> 18) & 63) as usize] as char);
        out.push(table[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(table[((n >> 6) & 63) as usize] as char);
        } else if pad {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(table[(n & 63) as usize] as char);
        } else if pad {
            out.push('=');
        }
    }
    out
}

pub fn validate_snapshot_filename(filename: &str) -> Result<(), String> {
    let trimmed = filename.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || !trimmed.starts_with("snapshot_")
        || !trimmed.ends_with(".json")
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!("Invalid backup snapshot filename: {filename}"));
    }
    Ok(())
}

pub fn decode_oem_or_utf8(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        return decode_utf16le_nul(&bytes[2..]);
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    // Fall back to Windows OEM code page (e.g. CP866 on Russian Windows)
    unsafe {
        let needed = MultiByteToWideChar(CP_OEMCP, MB_ERR_INVALID_CHARS, bytes, None);
        let flags = if needed > 0 {
            MB_ERR_INVALID_CHARS
        } else {
            windows::Win32::Globalization::MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0)
        };
        let len = MultiByteToWideChar(CP_OEMCP, flags, bytes, None);
        if len > 0 {
            let mut wide = vec![0u16; len as usize];
            let written = MultiByteToWideChar(CP_OEMCP, flags, bytes, Some(&mut wide));
            if written > 0 {
                wide.truncate(written as usize);
                return String::from_utf16_lossy(&wide);
            }
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum RegistryHive {
    Hklm,
    Hkcu,
}

impl RegistryHive {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Hklm => "HKLM",
            Self::Hkcu => "HKCU",
        }
    }

    pub fn root_hkey(&self) -> HKEY {
        match self {
            Self::Hklm => HKEY_LOCAL_MACHINE,
            Self::Hkcu => HKEY_CURRENT_USER,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct LosslessU64(u64);

impl Serialize for LosslessU64 {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0.to_string())
    }
}

impl<'de> Deserialize<'de> for LosslessU64 {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct QwordVisitor;
        impl<'de> serde::de::Visitor<'de> for QwordVisitor {
            type Value = LosslessU64;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a u64 integer or decimal/hex string")
            }

            fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(LosslessU64(v))
            }

            fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Self::Value, E> {
                u64::try_from(v)
                    .map(LosslessU64)
                    .map_err(|_| E::custom(format!("negative QWORD value: {v}")))
            }

            fn visit_str<E: serde::de::Error>(self, s: &str) -> Result<Self::Value, E> {
                let trimmed = s.trim();
                let parsed = if let Some(hex) = trimmed
                    .strip_prefix("0x")
                    .or_else(|| trimmed.strip_prefix("0X"))
                {
                    u64::from_str_radix(hex, 16)
                } else {
                    trimmed.parse::<u64>()
                };
                parsed
                    .map(LosslessU64)
                    .map_err(|e| E::custom(format!("invalid QWORD string '{s}': {e}")))
            }
        }
        deserializer.deserialize_any(QwordVisitor)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegistryValueData {
    Dword(u32),
    Qword(u64),
    Binary(Vec<u8>),
    String(String),
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", content = "value")]
enum WireRegistryValueData {
    Dword(u32),
    Qword(LosslessU64),
    Binary(Vec<u8>),
    String(String),
}

impl Serialize for RegistryValueData {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let wire = match self {
            Self::Dword(v) => WireRegistryValueData::Dword(*v),
            Self::Qword(v) => WireRegistryValueData::Qword(LosslessU64(*v)),
            Self::Binary(b) => WireRegistryValueData::Binary(b.clone()),
            Self::String(s) => WireRegistryValueData::String(s.clone()),
        };
        wire.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for RegistryValueData {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = WireRegistryValueData::deserialize(deserializer)?;
        Ok(match wire {
            WireRegistryValueData::Dword(v) => Self::Dword(v),
            WireRegistryValueData::Qword(LosslessU64(v)) => Self::Qword(v),
            WireRegistryValueData::Binary(b) => Self::Binary(b),
            WireRegistryValueData::String(s) => Self::String(s),
        })
    }
}

impl RegistryValueData {
    pub fn display_summary(&self) -> String {
        match self {
            Self::Dword(v) => format!("REG_DWORD = {} (0x{:X})", v, v),
            Self::Qword(v) => format!("REG_QWORD = {} (0x{:X})", v, v),
            Self::Binary(bytes) => {
                let hex: Vec<String> = bytes.iter().map(|b| format!("{:02X}", b)).collect();
                format!("REG_BINARY [{}]", hex.join(" "))
            }
            Self::String(s) => format!("REG_SZ = \"{}\"", s),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PowerSettingBackupEntry {
    pub id: String,
    pub scheme_guid: String,
    pub subgroup_guid: String,
    pub setting_guid: String,
    pub original_ac_index: u32,
    pub captured_at: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegistryBackupEntry {
    pub id: String,
    pub hive: RegistryHive,
    pub subkey: String,
    pub value_name: String,
    pub existed: bool,
    pub original_value: Option<RegistryValueData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_raw_type: Option<u32>,
    pub captured_at: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSnapshot {
    pub filename: String,
    pub created_at: String,
    pub description: String,
    pub entries: Vec<RegistryBackupEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditLogEntry {
    pub id: String,
    pub timestamp: String,
    pub module: String,
    pub action: String,
    pub api_or_path: String,
    pub dry_run: bool,
    pub success: bool,
    pub details: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SafetyStatus {
    pub is_elevated: bool,
    pub dry_run: bool,
    pub backups_dir: String,
    pub snapshot_count: usize,
    pub baseline_entry_count: usize,
    #[serde(default)]
    pub power_baseline_count: usize,
    pub total_logs: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevertReport {
    pub dry_run: bool,
    pub processed_entries: usize,
    pub restored_count: usize,
    pub deleted_count: usize,
    pub failed_count: usize,
    pub messages: Vec<String>,
}

struct VaultInner {
    dry_run: bool,
    is_elevated: bool,
    base_dir: PathBuf,
    backups_dir: PathBuf,
    baseline_path: PathBuf,
    power_baseline_path: PathBuf,
    audit_log_path: PathBuf,
    baseline: Vec<RegistryBackupEntry>,
    power_baseline: Vec<PowerSettingBackupEntry>,
    logs: VecDeque<AuditLogEntry>,
    next_log_seq: u64,
}

pub struct SafetyVault {
    inner: Mutex<VaultInner>,
}

impl SafetyVault {
    pub fn new() -> Self {
        let base_dir = resolve_app_data_dir();
        Self::with_base_dir(base_dir)
    }

    pub fn with_base_dir(base_dir: PathBuf) -> Self {
        let backups_dir = base_dir.join("backups");
        let _ = fs::create_dir_all(&backups_dir);

        let baseline_path = backups_dir.join("baseline.json");
        let power_baseline_path = backups_dir.join("power_baseline.json");
        let audit_log_path = backups_dir.join("audit_log.jsonl");

        let baseline: Vec<RegistryBackupEntry> = fs::read_to_string(&baseline_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();

        let power_baseline: Vec<PowerSettingBackupEntry> = fs::read_to_string(&power_baseline_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();

        let mut logs = VecDeque::with_capacity(MAX_IN_MEMORY_LOGS);
        let mut needs_rotation = false;
        if let Ok(meta) = fs::metadata(&audit_log_path) {
            if meta.len() > MAX_AUDIT_LOG_BYTES {
                needs_rotation = true;
            }
        }
        if let Ok(raw) = fs::read_to_string(&audit_log_path) {
            for line in raw.lines().filter(|l| !l.trim().is_empty()) {
                if let Ok(entry) = serde_json::from_str::<AuditLogEntry>(line) {
                    if logs.len() >= MAX_IN_MEMORY_LOGS {
                        logs.pop_front();
                    }
                    logs.push_back(entry);
                }
            }
        }
        if needs_rotation {
            rewrite_audit_log_locked(&audit_log_path, &logs);
        }

        let elevated = is_elevated();
        let next_log_seq = (logs.len() as u64) + 1;

        let vault = Self {
            inner: Mutex::new(VaultInner {
                dry_run: false,
                is_elevated: elevated,
                base_dir,
                backups_dir,
                baseline_path,
                power_baseline_path,
                audit_log_path,
                baseline,
                power_baseline,
                logs,
                next_log_seq,
            }),
        };

        vault.record_log(
            "safety",
            "Session Initialized",
            "OpenProcessToken + GetTokenInformation(TokenElevation)",
            false,
            true,
            format!(
                "Admin elevation: {}. Mode: Live (Safety Vault auto-backup active; Dry-Run toggleable anytime).",
                if elevated { "ACTIVE" } else { "STANDARD USER" }
            ),
        );

        vault
    }

    pub fn base_dir(&self) -> PathBuf {
        lock_or_recover(&self.inner).base_dir.clone()
    }

    pub fn is_dry_run(&self) -> bool {
        lock_or_recover(&self.inner).dry_run
    }

    pub fn is_admin(&self) -> bool {
        lock_or_recover(&self.inner).is_elevated
    }

    pub fn set_dry_run(&self, enabled: bool) -> SafetyStatus {
        {
            let mut inner = lock_or_recover(&self.inner);
            inner.dry_run = enabled;
        }
        self.record_log(
            "safety",
            if enabled {
                "Dry-Run Enabled"
            } else {
                "Dry-Run Disabled"
            },
            "SafetyVault::set_dry_run",
            enabled,
            true,
            if enabled {
                "All system mutations will be simulated and logged without touching Registry or processes."
                    .to_string()
            } else {
                "Live mode active: writes will apply to Windows after capturing JSON backups."
                    .to_string()
            },
        );
        self.get_status()
    }

    pub fn get_status(&self) -> SafetyStatus {
        let inner = lock_or_recover(&self.inner);
        let snapshot_count = count_snapshot_files(&inner.backups_dir);
        SafetyStatus {
            is_elevated: inner.is_elevated,
            dry_run: inner.dry_run,
            backups_dir: inner.backups_dir.to_string_lossy().to_string(),
            snapshot_count,
            baseline_entry_count: inner.baseline.len(),
            power_baseline_count: inner.power_baseline.len(),
            total_logs: inner.logs.len(),
        }
    }

    pub fn get_logs(&self) -> Vec<AuditLogEntry> {
        let inner = lock_or_recover(&self.inner);
        inner.logs.iter().cloned().rev().collect()
    }

    pub fn clear_logs(&self) {
        let mut inner = lock_or_recover(&self.inner);
        inner.logs.clear();
        let _ = fs::write(&inner.audit_log_path, "");
    }

    pub fn record_power_baseline(&self, entry: PowerSettingBackupEntry) -> Result<(), String> {
        let mut inner = lock_or_recover(&self.inner);
        if inner.power_baseline.iter().any(|e| e.id == entry.id) {
            return Ok(());
        }
        let mut next = inner.power_baseline.clone();
        next.push(entry);
        let json = serde_json::to_string_pretty(&next)
            .map_err(|e| format!("Failed to serialize power_baseline.json: {e}"))?;
        write_json_atomic(&inner.power_baseline_path, json.as_bytes())
            .map_err(|e| format!("Failed to write power_baseline.json: {e}"))?;
        inner.power_baseline = next;
        Ok(())
    }

    pub fn get_power_baseline(&self) -> Vec<PowerSettingBackupEntry> {
        lock_or_recover(&self.inner).power_baseline.clone()
    }

    pub fn clear_power_baseline(&self) -> Result<(), String> {
        let mut inner = lock_or_recover(&self.inner);
        write_json_atomic(&inner.power_baseline_path, b"[]")?;
        inner.power_baseline.clear();
        Ok(())
    }

    pub fn record_log(
        &self,
        module: &str,
        action: &str,
        api_or_path: &str,
        dry_run: bool,
        success: bool,
        details: String,
    ) {
        let mut inner = lock_or_recover(&self.inner);
        let seq = inner.next_log_seq;
        inner.next_log_seq += 1;

        let entry = AuditLogEntry {
            id: format!("log-{}-{}", Local::now().format("%H%M%S"), seq),
            timestamp: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
            module: module.to_string(),
            action: action.to_string(),
            api_or_path: api_or_path.to_string(),
            dry_run,
            success,
            details,
        };

        if inner.logs.len() >= MAX_IN_MEMORY_LOGS {
            inner.logs.pop_front();
        }
        inner.logs.push_back(entry.clone());

        let too_large = fs::metadata(&inner.audit_log_path)
            .map(|m| m.len() > MAX_AUDIT_LOG_BYTES)
            .unwrap_or(false);
        if too_large {
            rewrite_audit_log_locked(&inner.audit_log_path, &inner.logs);
        } else if let Ok(line) = serde_json::to_string(&entry) {
            if let Ok(mut file) = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&inner.audit_log_path)
            {
                let _ = writeln!(file, "{}", line);
            }
        }
    }

    pub fn list_snapshots(&self) -> Vec<BackupSnapshot> {
        let inner = lock_or_recover(&self.inner);
        let mut snapshots = Vec::new();
        if let Ok(entries) = fs::read_dir(&inner.backups_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("snapshot_") && name.ends_with(".json") {
                        if let Ok(raw) = fs::read_to_string(&path) {
                            if let Ok(snap) = serde_json::from_str::<BackupSnapshot>(&raw) {
                                snapshots.push(snap);
                            }
                        }
                    }
                }
            }
        }
        snapshots.sort_by(|a, b| b.filename.cmp(&a.filename));
        snapshots
    }

    /// Captures the current Windows Registry state before any write.
    /// Preserves the true original value in `baseline.json` if not yet recorded,
    /// and writes a timestamped `snapshot_YYYYMMDD_HHMMSS.json`.
    pub fn capture_registry_before_write(
        &self,
        hive: RegistryHive,
        subkey: &str,
        value_name: &str,
        description: &str,
    ) -> Result<RegistryBackupEntry, String> {
        let current = read_registry_value_with_type(hive, subkey, value_name)?;
        let (existed, original_value, original_raw_type) = match current {
            Some((val, raw_type)) => {
                let preserve_type =
                    matches!(val, RegistryValueData::Binary(_)) && raw_type != REG_BINARY.0;
                (
                    true,
                    Some(val),
                    if preserve_type { Some(raw_type) } else { None },
                )
            }
            None => (false, None, None),
        };
        let entry = RegistryBackupEntry {
            id: format!(
                "{}\\{}\\{}",
                hive.as_str(),
                subkey.to_ascii_lowercase(),
                value_name.to_ascii_lowercase()
            ),
            hive,
            subkey: subkey.to_string(),
            value_name: value_name.to_string(),
            existed,
            original_value,
            original_raw_type,
            captured_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
            description: description.to_string(),
        };

        self.persist_backup_entry(entry.clone(), description)?;
        Ok(entry)
    }

    pub fn persist_backup_entry(
        &self,
        entry: RegistryBackupEntry,
        snapshot_description: &str,
    ) -> Result<String, String> {
        self.persist_backup_entries(vec![entry], snapshot_description)
    }

    pub fn persist_backup_entries(
        &self,
        entries: Vec<RegistryBackupEntry>,
        snapshot_description: &str,
    ) -> Result<String, String> {
        let mut inner = lock_or_recover(&self.inner);
        let _ = fs::create_dir_all(&inner.backups_dir);

        let mut next_baseline = inner.baseline.clone();
        let mut baseline_dirty = false;
        for entry in &entries {
            if !next_baseline.iter().any(|e| e.id == entry.id) {
                next_baseline.push(entry.clone());
                baseline_dirty = true;
            }
        }
        if baseline_dirty {
            let baseline_json = serde_json::to_string_pretty(&next_baseline)
                .map_err(|e| format!("Failed to serialize baseline: {e}"))?;
            write_json_atomic(&inner.baseline_path, baseline_json.as_bytes())
                .map_err(|e| format!("Failed to write baseline.json: {e}"))?;
            inner.baseline = next_baseline;
        }

        let stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
        let filename = format!("snapshot_{}.json", stamp);
        let snap_path = inner.backups_dir.join(&filename);

        let mut snapshot = if snap_path.exists() {
            fs::read_to_string(&snap_path)
                .ok()
                .and_then(|s| serde_json::from_str::<BackupSnapshot>(&s).ok())
                .unwrap_or_else(|| BackupSnapshot {
                    filename: filename.clone(),
                    created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
                    description: snapshot_description.to_string(),
                    entries: Vec::new(),
                })
        } else {
            BackupSnapshot {
                filename: filename.clone(),
                created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
                description: snapshot_description.to_string(),
                entries: Vec::new(),
            }
        };

        for entry in entries {
            if !snapshot.entries.iter().any(|e| e.id == entry.id) {
                snapshot.entries.push(entry);
            }
        }

        let snap_json = serde_json::to_string_pretty(&snapshot)
            .map_err(|e| format!("Failed to serialize snapshot: {e}"))?;
        write_json_atomic(&snap_path, snap_json.as_bytes())
            .map_err(|e| format!("Failed to write snapshot file: {e}"))?;

        Ok(filename)
    }

    /// Writes multiple registry values under a single atomic backup snapshot.
    pub fn write_registry_batch_guarded(
        &self,
        module: &str,
        action: &str,
        snapshot_description: &str,
        writes: &[(RegistryHive, &str, &str, RegistryValueData, &str)],
    ) -> Result<bool, String> {
        let dry_run = self.is_dry_run();
        if dry_run {
            for (hive, subkey, value_name, new_value, _) in writes {
                let full_path = format!("{}\\{}\\{}", hive.as_str(), subkey, value_name);
                let current_preview = read_registry_value_raw(*hive, subkey, value_name)
                    .ok()
                    .flatten()
                    .map(|v| v.display_summary())
                    .unwrap_or_else(|| "<not set>".to_string());
                self.record_log(
                    module,
                    action,
                    &full_path,
                    true,
                    true,
                    format!(
                        "[SIMULATED] Would backup current ({}) and set {}",
                        current_preview,
                        new_value.display_summary()
                    ),
                );
            }
            return Ok(true);
        }

        let needs_admin = writes.iter().any(|(hive, ..)| *hive == RegistryHive::Hklm);
        if needs_admin && !self.is_admin() {
            let msg = "Administrator privileges required to modify HKLM registry keys. Enable Dry-Run Mode or Relaunch as Administrator.".to_string();
            let log_target = if writes.len() == 1 {
                format!("{}\\{}\\{}", writes[0].0.as_str(), writes[0].1, writes[0].2)
            } else {
                snapshot_description.to_string()
            };
            self.record_log(module, action, &log_target, false, false, msg.clone());
            return Err(msg);
        }

        let mut backup_entries = Vec::with_capacity(writes.len());
        for (hive, subkey, value_name, _, desc) in writes {
            let current = read_registry_value_with_type(*hive, subkey, value_name)?;
            let (existed, original_value, original_raw_type) = match current {
                Some((val, raw_type)) => {
                    let preserve_type =
                        matches!(val, RegistryValueData::Binary(_)) && raw_type != REG_BINARY.0;
                    (
                        true,
                        Some(val),
                        if preserve_type { Some(raw_type) } else { None },
                    )
                }
                None => (false, None, None),
            };
            backup_entries.push(RegistryBackupEntry {
                id: format!(
                    "{}\\{}\\{}",
                    hive.as_str(),
                    subkey.to_ascii_lowercase(),
                    value_name.to_ascii_lowercase()
                ),
                hive: *hive,
                subkey: (*subkey).to_string(),
                value_name: (*value_name).to_string(),
                existed,
                original_value,
                original_raw_type,
                captured_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
                description: (*desc).to_string(),
            });
        }
        self.persist_backup_entries(backup_entries, snapshot_description)?;

        for (hive, subkey, value_name, new_value, _) in writes {
            let full_path = format!("{}\\{}\\{}", hive.as_str(), subkey, value_name);
            match write_registry_value_raw(*hive, subkey, value_name, new_value) {
                Ok(()) => {
                    self.record_log(
                        module,
                        action,
                        &full_path,
                        false,
                        true,
                        format!("Wrote {} (snapshot saved)", new_value.display_summary()),
                    );
                }
                Err(err) => {
                    self.record_log(module, action, &full_path, false, false, err.clone());
                    return Err(err);
                }
            }
        }
        Ok(false)
    }

    /// Executes a guarded Registry write:
    /// 1. In Dry-Run mode, logs the exact planned operation without modifying Windows.
    /// 2. In Live mode, requires elevation, captures auto-backup first, then writes Registry.
    #[allow(clippy::too_many_arguments)]
    pub fn write_registry_guarded(
        &self,
        module: &str,
        action: &str,
        hive: RegistryHive,
        subkey: &str,
        value_name: &str,
        new_value: RegistryValueData,
        description: &str,
    ) -> Result<bool, String> {
        self.write_registry_batch_guarded(
            module,
            action,
            description,
            &[(hive, subkey, value_name, new_value, description)],
        )
    }

    pub fn delete_registry_guarded(
        &self,
        module: &str,
        action: &str,
        hive: RegistryHive,
        subkey: &str,
        value_name: &str,
        description: &str,
    ) -> Result<bool, String> {
        let dry_run = self.is_dry_run();
        let full_path = format!("{}\\{}\\{}", hive.as_str(), subkey, value_name);

        if dry_run {
            self.record_log(
                module,
                action,
                &full_path,
                true,
                true,
                "[SIMULATED] Would backup current value and delete registry value (restore default)."
                    .to_string(),
            );
            return Ok(true);
        }

        if hive == RegistryHive::Hklm && !self.is_admin() {
            let msg =
                "Administrator privileges required to delete HKLM registry values.".to_string();
            self.record_log(module, action, &full_path, false, false, msg.clone());
            return Err(msg);
        }

        let _ = self.capture_registry_before_write(hive, subkey, value_name, description)?;
        match delete_registry_value_raw(hive, subkey, value_name) {
            Ok(()) => {
                self.record_log(
                    module,
                    action,
                    &full_path,
                    false,
                    true,
                    "Backed up and deleted registry value to restore Windows default.".to_string(),
                );
                Ok(false)
            }
            Err(err) => {
                self.record_log(module, action, &full_path, false, false, err.clone());
                Err(err)
            }
        }
    }

    pub fn revert_all_to_defaults(&self) -> Result<RevertReport, String> {
        let (dry_run, is_elevated, entries) = {
            let inner = lock_or_recover(&self.inner);
            (inner.dry_run, inner.is_elevated, inner.baseline.clone())
        };

        self.apply_restore_entries(
            "Revert All to Windows Defaults",
            &entries,
            dry_run,
            is_elevated,
        )
    }

    pub fn restore_snapshot(&self, filename: &str) -> Result<RevertReport, String> {
        validate_snapshot_filename(filename)?;
        let (dry_run, is_elevated, snap_path) = {
            let inner = lock_or_recover(&self.inner);
            (
                inner.dry_run,
                inner.is_elevated,
                inner.backups_dir.join(filename),
            )
        };

        let raw = fs::read_to_string(&snap_path)
            .map_err(|e| format!("Failed to read snapshot {}: {}", filename, e))?;
        let snap: BackupSnapshot = serde_json::from_str(&raw)
            .map_err(|e| format!("Failed to parse snapshot {}: {}", filename, e))?;

        self.apply_restore_entries(
            &format!("Restore Snapshot {}", filename),
            &snap.entries,
            dry_run,
            is_elevated,
        )
    }

    fn apply_restore_entries(
        &self,
        action_name: &str,
        entries: &[RegistryBackupEntry],
        dry_run: bool,
        is_elevated: bool,
    ) -> Result<RevertReport, String> {
        let mut restored_count = 0usize;
        let mut deleted_count = 0usize;
        let mut failed_count = 0usize;
        let mut messages = Vec::new();

        for entry in entries {
            let full_path = format!(
                "{}\\{}\\{}",
                entry.hive.as_str(),
                entry.subkey,
                entry.value_name
            );

            if dry_run {
                let msg = if entry.existed {
                    let val_desc = entry
                        .original_value
                        .as_ref()
                        .map(|v| v.display_summary())
                        .unwrap_or_else(|| "original value".to_string());
                    restored_count += 1;
                    format!("[SIMULATED] Restore {} -> {}", full_path, val_desc)
                } else {
                    deleted_count += 1;
                    format!(
                        "[SIMULATED] Delete {} (did not exist originally)",
                        full_path
                    )
                };
                messages.push(msg);
                continue;
            }

            if entry.hive == RegistryHive::Hklm && !is_elevated {
                failed_count += 1;
                messages.push(format!(
                    "SKIPPED {} (Administrator rights required)",
                    full_path
                ));
                continue;
            }

            if entry.existed {
                if let Some(orig) = &entry.original_value {
                    match write_registry_value_with_type(
                        entry.hive,
                        &entry.subkey,
                        &entry.value_name,
                        orig,
                        entry.original_raw_type,
                    ) {
                        Ok(()) => {
                            restored_count += 1;
                            messages.push(format!(
                                "Restored {} -> {}",
                                full_path,
                                orig.display_summary()
                            ));
                        }
                        Err(err) => {
                            failed_count += 1;
                            messages.push(format!("FAILED {}: {}", full_path, err));
                        }
                    }
                }
            } else {
                match delete_registry_value_raw(entry.hive, &entry.subkey, &entry.value_name) {
                    Ok(()) => {
                        deleted_count += 1;
                        messages.push(format!("Deleted {} (restored absence)", full_path));
                    }
                    Err(err) => {
                        failed_count += 1;
                        messages.push(format!("FAILED deleting {}: {}", full_path, err));
                    }
                }
            }
        }

        let success = failed_count == 0;
        self.record_log(
            "safety",
            action_name,
            "RegSetValueExW / RegDeleteValueW",
            dry_run,
            success,
            format!(
                "Processed {} baseline entries (restored: {}, deleted: {}, failed: {})",
                entries.len(),
                restored_count,
                deleted_count,
                failed_count
            ),
        );

        Ok(RevertReport {
            dry_run,
            processed_entries: entries.len(),
            restored_count,
            deleted_count,
            failed_count,
            messages,
        })
    }
}

impl Default for SafetyVault {
    fn default() -> Self {
        Self::new()
    }
}

fn rewrite_audit_log_locked(path: &Path, logs: &VecDeque<AuditLogEntry>) {
    let mut content = String::new();
    for entry in logs {
        if let Ok(line) = serde_json::to_string(entry) {
            content.push_str(&line);
            content.push('\n');
        }
    }
    let _ = write_json_atomic(path, content.as_bytes());
}

pub fn consume_reveal_flag(base_dir: &Path) -> bool {
    let flag = base_dir.join("reveal.flag");
    if flag.exists() {
        let _ = fs::remove_file(&flag);
        return true;
    }
    false
}

pub fn resolve_app_data_dir() -> PathBuf {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local_app_data).join("ApexCore")
    } else {
        std::env::temp_dir().join("ApexCore")
    }
}

fn count_snapshot_files(dir: &Path) -> usize {
    fs::read_dir(dir)
        .ok()
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| {
                    e.file_name()
                        .to_str()
                        .map(|n| n.starts_with("snapshot_") && n.ends_with(".json"))
                        .unwrap_or(false)
                })
                .count()
        })
        .unwrap_or(0)
}

pub fn normalize_win_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

pub fn append_startup_log(line: &str) {
    let dir = resolve_app_data_dir();
    let _ = fs::create_dir_all(&dir);
    let log_path = dir.join("startup.log");
    if let Ok(meta) = fs::metadata(&log_path) {
        if meta.len() > 128 * 1024 {
            let _ = fs::write(&log_path, "[startup.log rotated]\n");
        }
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let _ = writeln!(
            file,
            "{} [pid:{}] {}",
            Local::now().format("%Y-%m-%d %H:%M:%S%.3f"),
            std::process::id(),
            line
        );
    }
}

pub fn wait_for_pid_exit(pid: u32, timeout_ms: u32) {
    if pid == 0 || pid == std::process::id() {
        return;
    }
    unsafe {
        if let Ok(handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            let _ = WaitForSingleObject(handle, timeout_ms);
            let _ = CloseHandle(handle);
        }
    }
}

pub fn is_elevated() -> bool {
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut ret_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut _),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
}

pub fn relaunch_as_admin() -> Result<(), String> {
    let exe_path =
        std::env::current_exe().map_err(|e| format!("Unable to resolve executable path: {e}"))?;
    let exe_str = normalize_win_path(&exe_path);
    let args = format!("--elevated-relaunch --wait-pid={}", std::process::id());
    let dir_str = exe_path.parent().map(normalize_win_path);

    let exe_wide = to_wide_null(&exe_str);
    let args_wide = to_wide_null(&args);
    let dir_wide = dir_str.as_deref().map(to_wide_null);
    let lp_dir = dir_wide
        .as_ref()
        .map(|v| PCWSTR(v.as_ptr()))
        .unwrap_or(PCWSTR::null());

    append_startup_log(&format!(
        "relaunch_as_admin: ShellExecuteW(runas) '{}' '{}'",
        exe_str, args
    ));

    unsafe {
        let res = ShellExecuteW(
            HWND::default(),
            w!("runas"),
            PCWSTR(exe_wide.as_ptr()),
            PCWSTR(args_wide.as_ptr()),
            lp_dir,
            SW_SHOWNORMAL,
        );
        if (res.0 as isize) <= 32 {
            let msg = format!(
                "UAC elevation request was cancelled or failed (ShellExecuteW code {}).",
                res.0 as isize
            );
            append_startup_log(&msg);
            return Err(msg);
        }
    }
    append_startup_log("relaunch_as_admin: elevated child spawned successfully");
    Ok(())
}

pub fn validate_external_github_url(url: &str) -> Result<(), String> {
    let trimmed = url;
    if trimmed.is_empty()
        || trimmed.len() > 512
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
        || !(trimmed == "https://github.com/perlyer/apex-core"
            || trimmed.starts_with("https://github.com/perlyer/apex-core/"))
    {
        return Err("Only official perlyer/apex-core GitHub links are permitted.".to_string());
    }
    Ok(())
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    validate_external_github_url(url)?;
    let url_wide = to_wide_null(url);
    unsafe {
        let res = ShellExecuteW(
            HWND::default(),
            w!("open"),
            PCWSTR(url_wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
        if (res.0 as isize) <= 32 {
            return Err(format!(
                "Failed to open URL in browser (ShellExecuteW code {}).",
                res.0 as isize
            ));
        }
    }
    Ok(())
}

pub struct SingleInstanceGuard(HANDLE);

// Win32 mutex HANDLE is synchronization-safe to drop from the shutting-down owner thread/state.
unsafe impl Send for SingleInstanceGuard {}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

fn acquire_named_single_instance(name: PCWSTR, max_attempts: usize) -> Option<SingleInstanceGuard> {
    let attempts = max_attempts.max(1);
    for attempt in 0..attempts {
        unsafe {
            match CreateMutexW(None, false, name) {
                Ok(handle) => {
                    if GetLastError() != ERROR_ALREADY_EXISTS {
                        return Some(SingleInstanceGuard(handle));
                    }
                    let _ = CloseHandle(handle);
                }
                Err(err) => {
                    // ERROR_ACCESS_DENIED happens when an elevated instance already holds the mutex.
                    if err.code() != ERROR_ACCESS_DENIED.to_hresult() {
                        return Some(SingleInstanceGuard(HANDLE::default()));
                    }
                }
            }
        }
        if attempt + 1 < attempts {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    None
}

pub fn try_acquire_single_instance(wait_for_relaunch: bool) -> Option<SingleInstanceGuard> {
    let max_attempts = if wait_for_relaunch { 80 } else { 1 };
    if let Some(guard) =
        acquire_named_single_instance(w!("Local\\ApexCore_SingleInstance_v1"), max_attempts)
    {
        return Some(guard);
    }
    unsafe {
        if let Ok(hwnd) = FindWindowW(PCWSTR::null(), w!("ApexCore")) {
            if !hwnd.is_invalid() {
                let _ = ShowWindow(hwnd, SW_SHOW);
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let _ = SetForegroundWindow(hwnd);
            }
        }
    }
    // Cross-privilege fallback: if the running instance is elevated and UIPI blocks
    // ShowWindow/SetForegroundWindow, signal it via a local flag file.
    let dir = resolve_app_data_dir();
    let _ = fs::create_dir_all(&dir);
    let _ = fs::write(dir.join("reveal.flag"), Local::now().to_rfc3339());
    None
}

const AUTOSTART_RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const AUTOSTART_VALUE_NAME: &str = "ApexCore";
const AUTOSTART_TASK_NAME: &str = "ApexCore";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutostartStatus {
    pub enabled: bool,
    pub elevated_task: bool,
    pub method: String,
    pub target_path: Option<String>,
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn xml_unescape(s: &str) -> String {
    s.replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn current_windows_user_id() -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "Interactive".to_string());
    let domain = std::env::var("USERDOMAIN").unwrap_or_default();
    if domain.trim().is_empty() {
        user
    } else {
        format!("{}\\{}", domain.trim(), user.trim())
    }
}

pub fn build_autostart_task_xml(exe_path: &str, working_dir: &str, user_id: &str) -> String {
    let exe_esc = xml_escape(exe_path);
    let dir_esc = xml_escape(working_dir);
    let user_esc = xml_escape(user_id);
    format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n",
            "<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">\r\n",
            "  <RegistrationInfo>\r\n",
            "    <Author>ApexCore</Author>\r\n",
            "    <Description>Start ApexCore minimized with Administrator privileges at user logon.</Description>\r\n",
            "  </RegistrationInfo>\r\n",
            "  <Triggers>\r\n",
            "    <LogonTrigger>\r\n",
            "      <Enabled>true</Enabled>\r\n",
            "      <UserId>{user}</UserId>\r\n",
            "      <Delay>PT3S</Delay>\r\n",
            "    </LogonTrigger>\r\n",
            "  </Triggers>\r\n",
            "  <Principals>\r\n",
            "    <Principal id=\"Author\">\r\n",
            "      <UserId>{user}</UserId>\r\n",
            "      <LogonType>InteractiveToken</LogonType>\r\n",
            "      <RunLevel>HighestAvailable</RunLevel>\r\n",
            "    </Principal>\r\n",
            "  </Principals>\r\n",
            "  <Settings>\r\n",
            "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\r\n",
            "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\r\n",
            "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\r\n",
            "    <AllowHardTerminate>false</AllowHardTerminate>\r\n",
            "    <StartWhenAvailable>true</StartWhenAvailable>\r\n",
            "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\r\n",
            "    <IdleSettings>\r\n",
            "      <StopOnIdleEnd>false</StopOnIdleEnd>\r\n",
            "      <RestartOnIdle>false</RestartOnIdle>\r\n",
            "    </IdleSettings>\r\n",
            "    <AllowStartOnDemand>true</AllowStartOnDemand>\r\n",
            "    <Enabled>true</Enabled>\r\n",
            "    <Hidden>false</Hidden>\r\n",
            "    <RunOnlyIfIdle>false</RunOnlyIfIdle>\r\n",
            "    <WakeToRun>false</WakeToRun>\r\n",
            "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\r\n",
            "    <Priority>7</Priority>\r\n",
            "  </Settings>\r\n",
            "  <Actions Context=\"Author\">\r\n",
            "    <Exec>\r\n",
            "      <Command>{exe}</Command>\r\n",
            "      <Arguments>--minimized</Arguments>\r\n",
            "      <WorkingDirectory>{dir}</WorkingDirectory>\r\n",
            "    </Exec>\r\n",
            "  </Actions>\r\n",
            "</Task>\r\n"
        ),
        user = user_esc,
        exe = exe_esc,
        dir = dir_esc
    )
}

fn extract_xml_tag_value(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(xml_unescape(xml[start..end].trim()))
}

pub fn is_task_xml_enabled(xml: &str) -> bool {
    let mut rest = xml;
    while let Some(pos) = rest.find("<Enabled>") {
        let after = &rest[pos + "<Enabled>".len()..];
        let Some(end) = after.find("</Enabled>") else {
            break;
        };
        if after[..end].trim().eq_ignore_ascii_case("false") {
            return false;
        }
        rest = &after[end + "</Enabled>".len()..];
    }
    true
}

pub fn parse_task_xml_info(xml: &str) -> (bool, Option<String>) {
    let elevated = extract_xml_tag_value(xml, "RunLevel")
        .map(|v| v.eq_ignore_ascii_case("HighestAvailable"))
        .unwrap_or(false);
    let command = extract_xml_tag_value(xml, "Command")
        .map(|s| s.trim().trim_matches('"').trim().to_string())
        .filter(|s| !s.is_empty());
    (elevated, command)
}

fn query_scheduled_task_info() -> Option<(bool, bool, Option<String>)> {
    let out = Command::new(system32_exe("schtasks.exe"))
        .args(["/Query", "/TN", AUTOSTART_TASK_NAME, "/XML"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let xml = decode_oem_or_utf8(&out.stdout);
    let enabled = is_task_xml_enabled(&xml);
    let (elevated, target) = parse_task_xml_info(&xml);
    Some((enabled, elevated, target))
}

pub fn get_autostart_status() -> AutostartStatus {
    if let Some((enabled, elevated, target)) = query_scheduled_task_info() {
        return AutostartStatus {
            enabled,
            elevated_task: elevated,
            method: "task_scheduler".to_string(),
            target_path: target,
        };
    }

    if let Ok(Some(RegistryValueData::String(val))) = read_registry_value_raw(
        RegistryHive::Hkcu,
        AUTOSTART_RUN_SUBKEY,
        AUTOSTART_VALUE_NAME,
    ) {
        if val.to_ascii_lowercase().contains("apexcore") {
            return AutostartStatus {
                enabled: true,
                elevated_task: false,
                method: "registry_run".to_string(),
                target_path: Some(val),
            };
        }
    }

    AutostartStatus {
        enabled: false,
        elevated_task: false,
        method: "none".to_string(),
        target_path: None,
    }
}

fn write_utf16_le_bom_new(path: &Path, content: &str) -> Result<(), String> {
    let mut bytes = Vec::with_capacity(2 + content.len() * 2);
    bytes.push(0xFF);
    bytes.push(0xFE);
    for unit in content.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("Failed to create task XML {}: {e}", path.display()))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Failed to write task XML: {e}"))?;
    file.sync_all()
        .map_err(|e| format!("Failed to sync task XML: {e}"))
}

pub fn run_elevated_process(exe: &str, params: &str, timeout_ms: u32) -> Result<u32, String> {
    let exe_w = to_wide_null(exe);
    let params_w = to_wide_null(params);
    unsafe {
        let mut sei = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS,
            lpVerb: w!("runas"),
            lpFile: PCWSTR(exe_w.as_ptr()),
            lpParameters: PCWSTR(params_w.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        ShellExecuteExW(&mut sei).map_err(|e| format!("ShellExecuteExW(runas) failed: {e}"))?;
        if sei.hProcess.is_invalid() || sei.hProcess.0.is_null() {
            return Err("Elevated process handle was not returned.".to_string());
        }
        let wait_status = WaitForSingleObject(sei.hProcess, timeout_ms);
        if wait_status != WAIT_OBJECT_0 {
            let _ = CloseHandle(sei.hProcess);
            return Err(format!(
                "Elevated process did not finish within timeout ({timeout_ms} ms)."
            ));
        }
        let mut exit_code = 1u32;
        let _ = GetExitCodeProcess(sei.hProcess, &mut exit_code);
        let _ = CloseHandle(sei.hProcess);
        Ok(exit_code)
    }
}

fn run_schtasks_create(xml_path: &Path, is_admin: bool) -> Result<(), String> {
    let xml_str = normalize_win_path(xml_path);
    let schtasks_path = system32_exe("schtasks.exe");
    if is_admin {
        let out = Command::new(&schtasks_path)
            .args([
                "/Create",
                "/TN",
                AUTOSTART_TASK_NAME,
                "/XML",
                &xml_str,
                "/F",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("Failed to run schtasks.exe: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "Failed to create autostart scheduled task.".to_string()
            } else {
                format!("Failed to create autostart scheduled task: {stderr}")
            });
        }
    } else {
        let params = format!(
            "/Create /TN \"{}\" /XML \"{}\" /F",
            AUTOSTART_TASK_NAME, xml_str
        );
        let schtasks_str = normalize_win_path(&schtasks_path);
        let code = run_elevated_process(&schtasks_str, &params, 30_000).map_err(|_| {
            "Administrator permission (UAC) is required to enable elevated Windows Autostart."
                .to_string()
        })?;
        if code != 0 {
            return Err(format!(
                "Failed to create autostart scheduled task (exit code {code})."
            ));
        }
    }
    Ok(())
}

fn run_schtasks_delete(is_admin: bool) -> Result<(), String> {
    let schtasks_path = system32_exe("schtasks.exe");
    let code = if is_admin {
        let out = Command::new(&schtasks_path)
            .args(["/Delete", "/TN", AUTOSTART_TASK_NAME, "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("Failed to run schtasks.exe: {e}"))?;
        out.status.code().unwrap_or(1) as u32
    } else {
        let params = format!("/Delete /TN \"{}\" /F", AUTOSTART_TASK_NAME);
        let schtasks_str = normalize_win_path(&schtasks_path);
        run_elevated_process(&schtasks_str, &params, 30_000).map_err(|_| {
            "Administrator permission (UAC) is required to remove the elevated autostart task."
                .to_string()
        })?
    };

    if code != 0 && query_scheduled_task_info().is_some() {
        return Err(format!(
            "Failed to delete autostart scheduled task (exit code {code})."
        ));
    }
    Ok(())
}

impl SafetyVault {
    pub fn set_autostart_enabled(&self, enabled: bool) -> Result<AutostartStatus, String> {
        let dry_run = self.is_dry_run();
        if enabled {
            let exe_path = std::env::current_exe()
                .map_err(|e| format!("Unable to resolve executable path: {e}"))?;
            let exe_str = normalize_win_path(&exe_path);
            let dir_str = exe_path
                .parent()
                .map(normalize_win_path)
                .unwrap_or_else(|| ".".to_string());
            let cmd = format!("\"{}\" --minimized", exe_str);
            if dry_run {
                self.record_log(
                    "settings",
                    "Enable Windows Autostart (Dry-Run)",
                    "Task Scheduler \\ApexCore (HighestAvailable)",
                    true,
                    true,
                    cmd,
                );
                return Ok(AutostartStatus {
                    enabled: true,
                    elevated_task: true,
                    method: "task_scheduler".to_string(),
                    target_path: Some(exe_str),
                });
            }

            let xml_content =
                build_autostart_task_xml(&exe_str, &dir_str, &current_windows_user_id());
            let xml_dir = self.base_dir();
            let _ = fs::create_dir_all(&xml_dir);
            let xml_path = xml_dir.join(format!("autostart_{}.xml", random_hex_128()));
            write_utf16_le_bom_new(&xml_path, &xml_content)?;
            let create_res = run_schtasks_create(&xml_path, self.is_admin());
            let _ = fs::remove_file(&xml_path);
            if let Err(err) = create_res {
                self.record_log(
                    "settings",
                    "Enable Windows Autostart",
                    "Task Scheduler \\ApexCore (HighestAvailable)",
                    false,
                    false,
                    err.clone(),
                );
                return Err(err);
            }

            // Remove any legacy non-elevated HKCU Run entry to avoid duplicate launches.
            let _ = delete_registry_value_raw(
                RegistryHive::Hkcu,
                AUTOSTART_RUN_SUBKEY,
                AUTOSTART_VALUE_NAME,
            );

            let status = get_autostart_status();
            if !status.enabled {
                let err =
                    "Administrator permission (UAC) is required to enable elevated Windows Autostart."
                        .to_string();
                self.record_log(
                    "settings",
                    "Enable Windows Autostart",
                    "Task Scheduler \\ApexCore (HighestAvailable)",
                    false,
                    false,
                    err.clone(),
                );
                return Err(err);
            }

            self.record_log(
                "settings",
                "Enable Elevated Windows Autostart",
                "Task Scheduler \\ApexCore (HighestAvailable)",
                false,
                true,
                cmd,
            );
            Ok(status)
        } else {
            if dry_run {
                self.record_log(
                    "settings",
                    "Disable Windows Autostart (Dry-Run)",
                    "Task Scheduler \\ApexCore & HKCU\\...\\Run\\ApexCore",
                    true,
                    true,
                    "Would remove scheduled task and HKCU Run entry".to_string(),
                );
                return Ok(AutostartStatus {
                    enabled: false,
                    elevated_task: false,
                    method: "none".to_string(),
                    target_path: None,
                });
            }

            let _ = delete_registry_value_raw(
                RegistryHive::Hkcu,
                AUTOSTART_RUN_SUBKEY,
                AUTOSTART_VALUE_NAME,
            );

            if query_scheduled_task_info().is_some() {
                if let Err(err) = run_schtasks_delete(self.is_admin()) {
                    self.record_log(
                        "settings",
                        "Disable Windows Autostart",
                        "Task Scheduler \\ApexCore",
                        false,
                        false,
                        err.clone(),
                    );
                    return Err(err);
                }
            }

            let status = get_autostart_status();
            self.record_log(
                "settings",
                "Disable Windows Autostart",
                "Task Scheduler \\ApexCore & HKCU\\...\\Run\\ApexCore",
                false,
                true,
                "Removed ApexCore from Windows startup".to_string(),
            );
            Ok(status)
        }
    }
}

pub fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn enumerate_registry_subkeys(root: HKEY, subkey: &str) -> Result<Vec<String>, String> {
    let wide = to_wide_null(subkey);
    unsafe {
        let mut hkey = HKEY::default();
        let status = RegOpenKeyExW(root, PCWSTR(wide.as_ptr()), 0, KEY_READ, &mut hkey);
        if status != ERROR_SUCCESS {
            return Err(format!("RegOpenKeyExW failed for {}", subkey));
        }

        let mut out = Vec::new();
        let mut index = 0u32;
        while index < MAX_REG_ENUM_ITEMS {
            let mut name_buf = [0u16; 256];
            let mut name_len = name_buf.len() as u32;
            let enum_status = RegEnumKeyExW(
                hkey,
                index,
                PWSTR(name_buf.as_mut_ptr()),
                &mut name_len,
                None,
                PWSTR::null(),
                None,
                None,
            );
            if enum_status == ERROR_NO_MORE_ITEMS {
                break;
            }
            if enum_status == ERROR_SUCCESS {
                out.push(String::from_utf16_lossy(&name_buf[..name_len as usize]));
            } else if enum_status != ERROR_MORE_DATA {
                break;
            }
            index += 1;
        }
        let _ = RegCloseKey(hkey);
        Ok(out)
    }
}

pub fn enumerate_registry_values(
    root: HKEY,
    subkey: &str,
    max_data_len: usize,
) -> Vec<(String, u32, Vec<u8>)> {
    let wide = to_wide_null(subkey);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(root, PCWSTR(wide.as_ptr()), 0, KEY_READ, &mut hkey) != ERROR_SUCCESS {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut data_buf = vec![0u8; max_data_len];
        let mut index = 0u32;
        while index < MAX_REG_ENUM_ITEMS {
            let mut name_buf = [0u16; 256];
            let mut name_len = name_buf.len() as u32;
            let mut val_type = 0u32;
            let mut data_len = data_buf.len() as u32;
            let status = if max_data_len > 0 {
                RegEnumValueW(
                    hkey,
                    index,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    Some(&mut val_type),
                    Some(data_buf.as_mut_ptr()),
                    Some(&mut data_len),
                )
            } else {
                RegEnumValueW(
                    hkey,
                    index,
                    PWSTR(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    Some(&mut val_type),
                    None,
                    None,
                )
            };
            if status == ERROR_NO_MORE_ITEMS {
                break;
            }
            if status == ERROR_SUCCESS {
                let name = String::from_utf16_lossy(&name_buf[..name_len as usize])
                    .trim()
                    .to_string();
                if !name.is_empty() {
                    let slice_len = if max_data_len > 0 {
                        (data_len as usize).min(data_buf.len())
                    } else {
                        0
                    };
                    out.push((name, val_type, data_buf[..slice_len].to_vec()));
                }
            } else if status != ERROR_MORE_DATA {
                break;
            }
            index += 1;
        }
        let _ = RegCloseKey(hkey);
        out
    }
}

pub fn registry_key_exists(root: HKEY, subkey: &str) -> bool {
    let wide = to_wide_null(subkey);
    unsafe {
        let mut hkey = HKEY::default();
        let ok =
            RegOpenKeyExW(root, PCWSTR(wide.as_ptr()), 0, KEY_READ, &mut hkey) == ERROR_SUCCESS;
        if ok {
            let _ = RegCloseKey(hkey);
        }
        ok
    }
}

pub fn read_reg_string(hive: RegistryHive, subkey: &str, value_name: &str) -> Option<String> {
    match read_registry_value_raw(hive, subkey, value_name) {
        Ok(Some(RegistryValueData::String(s))) => Some(s),
        _ => None,
    }
}

pub fn read_reg_u32(hive: RegistryHive, subkey: &str, value_name: &str) -> Option<u32> {
    match read_registry_value_raw(hive, subkey, value_name) {
        Ok(Some(RegistryValueData::Dword(v))) => Some(v),
        _ => None,
    }
}

fn read_registry_value_with_type(
    hive: RegistryHive,
    subkey: &str,
    value_name: &str,
) -> Result<Option<(RegistryValueData, u32)>, String> {
    let subkey_w = to_wide_null(subkey);
    let value_w = to_wide_null(value_name);

    unsafe {
        let mut hkey = HKEY::default();
        let status = RegOpenKeyExW(
            hive.root_hkey(),
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        );
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(format!(
                "RegOpenKeyExW failed for {}\\{}: WIN32_ERROR({})",
                hive.as_str(),
                subkey,
                status.0
            ));
        }

        let mut val_type = REG_VALUE_TYPE::default();
        let mut size = 0u32;
        let query_len = RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut val_type),
            None,
            Some(&mut size),
        );

        if query_len == ERROR_FILE_NOT_FOUND {
            let _ = RegCloseKey(hkey);
            return Ok(None);
        }
        if query_len != ERROR_SUCCESS {
            let _ = RegCloseKey(hkey);
            return Err(format!(
                "RegQueryValueExW length failed for {}\\{}\\{}: WIN32_ERROR({})",
                hive.as_str(),
                subkey,
                value_name,
                query_len.0
            ));
        }

        let mut buf = vec![0u8; size.max(1) as usize];
        let query_data = RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut val_type),
            Some(buf.as_mut_ptr()),
            Some(&mut size),
        );
        let _ = RegCloseKey(hkey);

        if query_data != ERROR_SUCCESS {
            return Err(format!(
                "RegQueryValueExW data failed for {}\\{}\\{}: WIN32_ERROR({})",
                hive.as_str(),
                subkey,
                value_name,
                query_data.0
            ));
        }

        buf.truncate(size as usize);

        let parsed = match val_type {
            REG_DWORD if buf.len() >= 4 => {
                let v = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
                RegistryValueData::Dword(v)
            }
            REG_QWORD if buf.len() >= 8 => {
                let v = u64::from_le_bytes([
                    buf[0], buf[1], buf[2], buf[3], buf[4], buf[5], buf[6], buf[7],
                ]);
                RegistryValueData::Qword(v)
            }
            REG_SZ => RegistryValueData::String(decode_utf16le_nul(&buf)),
            _ => RegistryValueData::Binary(buf),
        };

        Ok(Some((parsed, val_type.0)))
    }
}

pub fn read_registry_value_raw(
    hive: RegistryHive,
    subkey: &str,
    value_name: &str,
) -> Result<Option<RegistryValueData>, String> {
    Ok(read_registry_value_with_type(hive, subkey, value_name)?.map(|(val, _)| val))
}

fn write_registry_value_with_type(
    hive: RegistryHive,
    subkey: &str,
    value_name: &str,
    data: &RegistryValueData,
    raw_type_override: Option<u32>,
) -> Result<(), String> {
    let subkey_w = to_wide_null(subkey);
    let value_w = to_wide_null(value_name);

    unsafe {
        let mut hkey = HKEY::default();
        let create_status = RegCreateKeyExW(
            hive.root_hkey(),
            PCWSTR(subkey_w.as_ptr()),
            0,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &mut hkey,
            None,
        );
        if create_status != ERROR_SUCCESS {
            return Err(format!(
                "RegCreateKeyExW failed for {}\\{}: WIN32_ERROR({})",
                hive.as_str(),
                subkey,
                create_status.0
            ));
        }

        let (reg_type, bytes): (REG_VALUE_TYPE, Vec<u8>) = match data {
            RegistryValueData::Dword(v) => (REG_DWORD, v.to_le_bytes().to_vec()),
            RegistryValueData::Qword(v) => (REG_QWORD, v.to_le_bytes().to_vec()),
            RegistryValueData::Binary(b) => (
                raw_type_override.map(REG_VALUE_TYPE).unwrap_or(REG_BINARY),
                b.clone(),
            ),
            RegistryValueData::String(s) => {
                let wide = to_wide_null(s);
                let mut raw = Vec::with_capacity(wide.len() * 2);
                for w in wide {
                    raw.extend_from_slice(&w.to_le_bytes());
                }
                (REG_SZ, raw)
            }
        };

        let set_status = RegSetValueExW(hkey, PCWSTR(value_w.as_ptr()), 0, reg_type, Some(&bytes));
        let _ = RegCloseKey(hkey);

        if set_status != ERROR_SUCCESS {
            return Err(format!(
                "RegSetValueExW failed for {}\\{}\\{}: WIN32_ERROR({})",
                hive.as_str(),
                subkey,
                value_name,
                set_status.0
            ));
        }
        Ok(())
    }
}

pub fn write_registry_value_raw(
    hive: RegistryHive,
    subkey: &str,
    value_name: &str,
    data: &RegistryValueData,
) -> Result<(), String> {
    write_registry_value_with_type(hive, subkey, value_name, data, None)
}

pub fn delete_registry_value_raw(
    hive: RegistryHive,
    subkey: &str,
    value_name: &str,
) -> Result<(), String> {
    let subkey_w = to_wide_null(subkey);
    let value_w = to_wide_null(value_name);

    unsafe {
        let mut hkey = HKEY::default();
        let status = RegOpenKeyExW(
            hive.root_hkey(),
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        if status != ERROR_SUCCESS {
            return Err(format!(
                "RegOpenKeyExW failed for {}\\{}: WIN32_ERROR({})",
                hive.as_str(),
                subkey,
                status.0
            ));
        }
        let del_status = RegDeleteValueW(hkey, PCWSTR(value_w.as_ptr()));
        let _ = RegCloseKey(hkey);
        if del_status != ERROR_SUCCESS && del_status != ERROR_FILE_NOT_FOUND {
            return Err(format!(
                "RegDeleteValueW failed for {}\\{}\\{}: WIN32_ERROR({})",
                hive.as_str(),
                subkey,
                value_name,
                del_status.0
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(name: &str) -> (SafetyVault, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "apexcore_test_{}_{}",
            name,
            Local::now().format("%Y%m%d%H%M%S%f")
        ));
        let _ = fs::remove_dir_all(&dir);
        let vault = SafetyVault::with_base_dir(dir.clone());
        (vault, dir)
    }

    #[test]
    fn baseline_preserves_first_original_entry() {
        let (vault, dir) = temp_vault("baseline");

        let first = RegistryBackupEntry {
            id: "HKLM\\test\\key".into(),
            hive: RegistryHive::Hklm,
            subkey: "Test\\Key".into(),
            value_name: "MSISupported".into(),
            existed: true,
            original_value: Some(RegistryValueData::Dword(0)),
            original_raw_type: None,
            captured_at: "2026-12-06 12:00:00".into(),
            description: "Original".into(),
        };
        vault
            .persist_backup_entry(first, "Initial change")
            .expect("first persist");

        // Second capture for same ID must NOT overwrite baseline's original value
        let second = RegistryBackupEntry {
            id: "HKLM\\test\\key".into(),
            hive: RegistryHive::Hklm,
            subkey: "Test\\Key".into(),
            value_name: "MSISupported".into(),
            existed: true,
            original_value: Some(RegistryValueData::Dword(1)),
            original_raw_type: None,
            captured_at: "2026-12-06 12:05:00".into(),
            description: "Modified".into(),
        };
        vault
            .persist_backup_entry(second, "Second change")
            .expect("second persist");

        let status = vault.get_status();
        assert_eq!(status.baseline_entry_count, 1);

        let raw = fs::read_to_string(dir.join("backups").join("baseline.json")).unwrap();
        let loaded: Vec<RegistryBackupEntry> = serde_json::from_str(&raw).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].original_value, Some(RegistryValueData::Dword(0)));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dry_run_does_not_create_snapshot_or_mutate_registry() {
        let (vault, dir) = temp_vault("dryrun");
        vault.set_dry_run(true);

        let simulated = vault
            .write_registry_guarded(
                "gpu",
                "Enable MSI Mode",
                RegistryHive::Hklm,
                "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers",
                "NonExistentApexCoreTestValue",
                RegistryValueData::Dword(1),
                "Dry-run test",
            )
            .expect("dry run must succeed without admin");

        assert!(simulated);
        assert_eq!(vault.get_status().baseline_entry_count, 0);
        assert!(vault
            .get_logs()
            .iter()
            .any(|l| l.dry_run && l.action == "Enable MSI Mode"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn single_instance_guard_releases_mutex_on_drop() {
        let mutex_name = format!(
            "Local\\ApexCore_TestMutex_{}",
            Local::now().format("%Y%m%d%H%M%S%f")
        );
        let wide = to_wide_null(&mutex_name);
        let first = acquire_named_single_instance(PCWSTR(wide.as_ptr()), 1);
        assert!(first.is_some());

        // While first guard is alive, second acquire fails immediately.
        assert!(acquire_named_single_instance(PCWSTR(wide.as_ptr()), 1).is_none());

        // Dropping first guard frees the named mutex so relaunched instance acquires cleanly.
        drop(first);
        let second = acquire_named_single_instance(PCWSTR(wide.as_ptr()), 1);
        assert!(second.is_some());
    }

    #[test]
    fn normalize_win_path_strips_verbatim_prefix() {
        assert_eq!(
            normalize_win_path(Path::new(r"\\?\C:\Program Files\ApexCore\ApexCore.exe")),
            r"C:\Program Files\ApexCore\ApexCore.exe"
        );
        assert_eq!(
            normalize_win_path(Path::new(r"G:\ApexCore\ApexCore.exe")),
            r"G:\ApexCore\ApexCore.exe"
        );
    }

    #[test]
    fn validate_snapshot_filename_blocks_traversal() {
        assert!(validate_snapshot_filename("snapshot_20261227_120000.json").is_ok());
        assert!(validate_snapshot_filename("../baseline.json").is_err());
        assert!(validate_snapshot_filename("..\\baseline.json").is_err());
        assert!(validate_snapshot_filename("foo/snapshot_1.json").is_err());
        assert!(validate_snapshot_filename("baseline.json").is_err());
        assert!(validate_snapshot_filename("snapshot_bad;cmd.json").is_err());
    }

    #[test]
    fn autostart_task_xml_escapes_and_sets_highest_run_level() {
        let xml = build_autostart_task_xml(
            r"G:\Apps & Tools\ApexCore.exe",
            r"G:\Apps & Tools",
            r"PC\Admin",
        );
        assert!(xml.contains("<RunLevel>HighestAvailable</RunLevel>"));
        assert!(xml.contains("<Arguments>--minimized</Arguments>"));
        assert!(xml.contains("<Command>G:\\Apps &amp; Tools\\ApexCore.exe</Command>"));
        let (elevated, cmd) = parse_task_xml_info(&xml);
        assert!(elevated);
        assert_eq!(cmd.as_deref(), Some(r"G:\Apps & Tools\ApexCore.exe"));
        assert!(is_task_xml_enabled(&xml));

        let disabled_xml = xml.replace("<Enabled>true</Enabled>", "<Enabled>false</Enabled>");
        assert!(!is_task_xml_enabled(&disabled_xml));
        let quoted_xml = xml.replace(
            "<Command>G:\\Apps &amp; Tools\\ApexCore.exe</Command>",
            "<Command>&quot;G:\\Apps &amp; Tools\\ApexCore.exe&quot;</Command>",
        );
        let (_, quoted_cmd) = parse_task_xml_info(&quoted_xml);
        assert_eq!(quoted_cmd.as_deref(), Some(r"G:\Apps & Tools\ApexCore.exe"));
    }

    #[test]
    fn qword_serializes_losslessly_and_deserializes_numbers_or_strings() {
        let val = RegistryValueData::Qword(u64::MAX);
        let json = serde_json::to_string(&val).unwrap();
        assert_eq!(json, r#"{"kind":"Qword","value":"18446744073709551615"}"#);
        let from_str: RegistryValueData = serde_json::from_str(&json).unwrap();
        assert_eq!(from_str, val);
        let from_num: RegistryValueData =
            serde_json::from_str(r#"{"kind":"Qword","value":42}"#).unwrap();
        assert_eq!(from_num, RegistryValueData::Qword(42));
    }

    #[test]
    fn decode_utf16le_nul_handles_empty_interior_nul_and_odd_tail() {
        assert_eq!(decode_utf16le_nul(&[]), "");
        assert_eq!(decode_utf16le_nul(b"A"), "");
        // "Hi\0X" with trailing odd byte
        let bytes = [b'H', 0, b'i', 0, 0, 0, b'X', 0, 0xFF];
        assert_eq!(decode_utf16le_nul(&bytes), "Hi");
        let odd = [b'O', 0, b'K', 0, 0x42];
        assert_eq!(decode_utf16le_nul(&odd), "OK");
    }

    #[test]
    fn validate_external_github_url_enforces_strict_repo_scope() {
        assert!(validate_external_github_url("https://github.com/perlyer/apex-core").is_ok());
        assert!(
            validate_external_github_url("https://github.com/perlyer/apex-core/releases").is_ok()
        );
        assert!(validate_external_github_url("https://github.com/perlyer/other-repo").is_err());
        assert!(
            validate_external_github_url("https://github.com/perlyer/apex-core/../evil").is_err()
        );
        assert!(validate_external_github_url(
            "https://github.com/perlyer/apex-core/releases?a=1 b"
        )
        .is_err());
        assert!(validate_external_github_url("https://github.com/perlyer/apex-core\r\n").is_err());
    }
}
