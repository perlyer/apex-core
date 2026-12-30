use crate::modules::cpu_manager::WatchdogRule;
use crate::modules::memory_timer::{default_true, AutoPurgeConfig};
use crate::modules::safety_vault::{
    encode_base64_custom, lock_or_recover, normalize_win_path, resolve_app_data_dir, system32_exe,
    to_wide_null, wait_for_pid_exit, write_json_atomic, SafetyVault, CREATE_NO_WINDOW,
};
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use windows::core::{w, PCWSTR};
use windows::Win32::Networking::WinHttp::{
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
    WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    WinHttpSetOption, WinHttpSetTimeouts, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE,
    WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP,
    WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
};

pub const GITHUB_REPO_URL: &str = "https://github.com/perlyer/apex-core";
pub const GITHUB_RELEASES_URL: &str = "https://github.com/perlyer/apex-core/releases";
pub const GITHUB_DOWNLOAD_PREFIX: &str = "https://github.com/perlyer/apex-core/releases/download/";
const GITHUB_DOWNLOAD_PREFIX_LEGACY: &str =
    "https://github.com/perlyer/ApexCore/releases/download/";
pub const PROFILE_SCHEMA_VERSION: u32 = 1;
const MAX_PROFILE_JSON_BYTES: usize = 2_000_000;
const MIN_INSTALLER_SIZE_BYTES: usize = 100_000;
const MAX_DOWNLOAD_BYTES: usize = 150 * 1024 * 1024;
const MAX_SESSION_HISTORY: usize = 20;

fn default_profile() -> String {
    "esports".to_string()
}

fn default_language() -> String {
    "auto".to_string()
}

fn default_hotkey() -> String {
    "Ctrl+Shift+B".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub auto_boost_enabled: bool,
    pub silent_mode: bool,
    pub minimize_to_tray: bool,
    #[serde(default = "default_true")]
    pub smart_game_detect: bool,
    #[serde(default = "default_true")]
    pub smart_background_offload: bool,
    #[serde(default = "default_true")]
    pub power_plan_boost: bool,
    #[serde(default = "default_true")]
    pub global_hotkey_enabled: bool,
    #[serde(default = "default_hotkey")]
    pub global_hotkey: String,
    #[serde(default)]
    pub streamer_mode: bool,
    #[serde(default = "default_profile")]
    pub boost_profile: String,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub offload_exclusions: Vec<String>,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_true")]
    pub auto_install_updates: bool,
    #[serde(default = "default_true")]
    pub onboarding_completed: bool,
    #[serde(default = "default_true")]
    pub auto_battery_saver: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            auto_boost_enabled: true,
            silent_mode: false,
            minimize_to_tray: true,
            smart_game_detect: true,
            smart_background_offload: true,
            power_plan_boost: true,
            global_hotkey_enabled: true,
            global_hotkey: default_hotkey(),
            streamer_mode: false,
            boost_profile: default_profile(),
            language: default_language(),
            offload_exclusions: Vec::new(),
            auto_check_updates: true,
            auto_install_updates: true,
            onboarding_completed: true,
            auto_battery_saver: true,
        }
    }
}

pub fn parse_hotkey_combo(combo: &str) -> Option<(u32, u32, String)> {
    const MOD_ALT_BIT: u32 = 0x0001;
    const MOD_CONTROL_BIT: u32 = 0x0002;
    const MOD_SHIFT_BIT: u32 = 0x0004;
    const MOD_WIN_BIT: u32 = 0x0008;

    let mut mods = 0u32;
    let mut key: Option<(u32, String)> = None;

    for raw_part in combo.split('+') {
        let part = raw_part.trim();
        if part.is_empty() {
            continue;
        }
        let upper = part.to_ascii_uppercase();
        match upper.as_str() {
            "CTRL" | "CONTROL" => mods |= MOD_CONTROL_BIT,
            "ALT" => mods |= MOD_ALT_BIT,
            "SHIFT" => mods |= MOD_SHIFT_BIT,
            "WIN" | "SUPER" | "META" => mods |= MOD_WIN_BIT,
            "INSERT" | "INS" => key = Some((0x2D, "Insert".to_string())),
            "HOME" => key = Some((0x24, "Home".to_string())),
            "END" => key = Some((0x23, "End".to_string())),
            "PAUSE" => key = Some((0x13, "Pause".to_string())),
            _ => {
                if let Some(fnum_str) = upper.strip_prefix('F') {
                    if let Ok(fnum) = fnum_str.parse::<u32>() {
                        if (1..=12).contains(&fnum) {
                            key = Some((0x70 + (fnum - 1), format!("F{fnum}")));
                            continue;
                        }
                    }
                }
                if upper.len() == 1 {
                    let b = upper.as_bytes()[0];
                    if b.is_ascii_uppercase() || b.is_ascii_digit() {
                        key = Some((b as u32, upper));
                        continue;
                    }
                }
                return None;
            }
        }
    }

    if mods == 0 {
        return None;
    }
    let (vk, key_label) = key?;

    let mut parts = Vec::new();
    if (mods & MOD_CONTROL_BIT) != 0 {
        parts.push("Ctrl");
    }
    if (mods & MOD_ALT_BIT) != 0 {
        parts.push("Alt");
    }
    if (mods & MOD_SHIFT_BIT) != 0 {
        parts.push("Shift");
    }
    if (mods & MOD_WIN_BIT) != 0 {
        parts.push("Win");
    }
    parts.push(&key_label);

    Some((mods, vk, parts.join("+")))
}

#[cfg(windows)]
fn is_windows_ui_russian() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    (unsafe { GetUserDefaultUILanguage() } & 0x03FF) == 0x19
}

#[cfg(not(windows))]
fn is_windows_ui_russian() -> bool {
    false
}

pub fn resolve_is_english(setting: &str, cli_override: Option<&str>) -> bool {
    let effective = cli_override.unwrap_or(setting);
    if effective.eq_ignore_ascii_case("en") {
        true
    } else if effective.eq_ignore_ascii_case("ru") {
        false
    } else {
        !is_windows_ui_russian()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallKind {
    Nsis { install_dir: PathBuf },
    Portable { exe_path: PathBuf },
}

impl InstallKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Nsis { .. } => "nsis",
            Self::Portable { .. } => "portable",
        }
    }
}

pub fn detect_install_kind_from_exe(exe_path: &Path) -> InstallKind {
    if let Some(parent) = exe_path.parent() {
        if parent.join("uninstall.exe").exists() {
            return InstallKind::Nsis {
                install_dir: PathBuf::from(normalize_win_path(parent)),
            };
        }
    }
    InstallKind::Portable {
        exe_path: PathBuf::from(normalize_win_path(exe_path)),
    }
}

pub fn detect_install_kind() -> InstallKind {
    match std::env::current_exe() {
        Ok(exe) => detect_install_kind_from_exe(&exe),
        Err(_) => InstallKind::Portable {
            exe_path: PathBuf::from("ApexCore.exe"),
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: String,
    pub message: String,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub expected_sha256: Option<String>,
    pub asset_size_bytes: Option<u64>,
    pub release_notes: Option<String>,
    pub checked_at: String,
    pub install_kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub message: String,
    pub latest_version: Option<String>,
    #[serde(default)]
    pub progress_pct: Option<u8>,
    #[serde(default)]
    pub downloaded_bytes: Option<u64>,
    #[serde(default)]
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionRecord {
    pub id: String,
    pub started_at: String,
    pub ended_at: String,
    pub duration_secs: u64,
    pub games_boosted: Vec<String>,
    pub games_count: usize,
    pub avg_dpc_pct: f32,
    pub peak_dpc_pct: f32,
    pub standby_reclaimed_mb: u64,
    pub profile: String,
    #[serde(default)]
    pub dpc_samples: Vec<f32>,
    #[serde(default)]
    pub stutter_summary: Option<crate::modules::etw_recorder::StutterSessionSummary>,
}

pub fn downsample_dpc_samples(samples: &[f32], max_points: usize) -> Vec<f32> {
    if samples.is_empty() || max_points == 0 {
        return Vec::new();
    }
    if samples.len() <= max_points {
        return samples.to_vec();
    }
    let mut out = Vec::with_capacity(max_points);
    let n = samples.len();
    for i in 0..max_points {
        let start = i * n / max_points;
        let end = ((i + 1) * n / max_points).max(start + 1).min(n);
        let sum: f32 = samples[start..end].iter().copied().sum();
        out.push(sum / ((end - start) as f32));
    }
    out
}

pub struct SessionHistoryState {
    path: PathBuf,
    inner: Mutex<Vec<SessionRecord>>,
}

impl SessionHistoryState {
    pub fn new(base_dir: PathBuf) -> Self {
        let path = base_dir.join("sessions.json");
        let records: Vec<SessionRecord> = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Self {
            path,
            inner: Mutex::new(records),
        }
    }

    pub fn list(&self) -> Vec<SessionRecord> {
        lock_or_recover(&self.inner).clone()
    }

    pub fn record(&self, rec: SessionRecord) {
        let mut items = lock_or_recover(&self.inner);
        items.insert(0, rec);
        if items.len() > MAX_SESSION_HISTORY {
            items.truncate(MAX_SESSION_HISTORY);
        }
        if let Ok(json) = serde_json::to_string_pretty(&*items) {
            let _ = write_json_atomic(&self.path, json.as_bytes());
        }
    }

    pub fn clear(&self) {
        let mut items = lock_or_recover(&self.inner);
        items.clear();
        let _ = write_json_atomic(&self.path, b"[]");
    }
}

struct WinHttpHandle(*mut c_void);

impl Drop for WinHttpHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}

fn parse_https_url(url: &str) -> Result<(String, u16, String), String> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| "Only HTTPS URLs are supported by the ApexCore updater.".to_string())?;
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if authority.is_empty() {
        return Err("URL missing host.".to_string());
    }
    let (host, port) = if let Some((h, p)) = authority.rsplit_once(':') {
        let port = p
            .parse::<u16>()
            .map_err(|_| format!("Invalid port in URL: {p}"))?;
        (h.to_string(), port)
    } else {
        (authority.to_string(), 443u16)
    };
    Ok((host, port, path.to_string()))
}

fn winhttp_get<F>(
    url: &str,
    headers: &str,
    timeout_ms: i32,
    mut on_progress: F,
) -> Result<(u16, Vec<u8>), String>
where
    F: FnMut(u64, Option<u64>),
{
    let (host, port, path) = parse_https_url(url)?;
    let host_w = to_wide_null(&host);
    let path_w = to_wide_null(&path);
    let ua_w = to_wide_null(concat!("ApexCore/", env!("CARGO_PKG_VERSION")));
    let headers_w: Vec<u16> = headers.encode_utf16().collect();

    unsafe {
        let session = WinHttpHandle(WinHttpOpen(
            PCWSTR(ua_w.as_ptr()),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        ));
        if session.0.is_null() {
            return Err("WinHttpOpen failed.".to_string());
        }

        let _ = WinHttpSetTimeouts(session.0, timeout_ms, timeout_ms, timeout_ms, timeout_ms);
        let policy_bytes = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP.to_ne_bytes();
        let _ = WinHttpSetOption(
            Some(session.0.cast()),
            WINHTTP_OPTION_REDIRECT_POLICY,
            Some(&policy_bytes),
        );

        let connect = WinHttpHandle(WinHttpConnect(session.0, PCWSTR(host_w.as_ptr()), port, 0));
        if connect.0.is_null() {
            return Err(format!("WinHttpConnect failed for {host}."));
        }

        let request = WinHttpHandle(WinHttpOpenRequest(
            connect.0,
            w!("GET"),
            PCWSTR(path_w.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        ));
        if request.0.is_null() {
            return Err("WinHttpOpenRequest failed.".to_string());
        }

        let hdr_opt = if headers_w.is_empty() {
            None
        } else {
            Some(headers_w.as_slice())
        };
        WinHttpSendRequest(request.0, hdr_opt, None, 0, 0, 0)
            .map_err(|e| format!("WinHttpSendRequest failed: {e}"))?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut())
            .map_err(|e| format!("WinHttpReceiveResponse failed: {e}"))?;

        let mut status_code = 0u32;
        let mut status_size = std::mem::size_of::<u32>() as u32;
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&mut status_code as *mut u32).cast()),
            &mut status_size,
            std::ptr::null_mut(),
        )
        .map_err(|e| format!("WinHttpQueryHeaders(status) failed: {e}"))?;

        let mut cl_buf = [0u16; 64];
        let mut cl_size = (cl_buf.len() * 2) as u32;
        let total_bytes: Option<u64> = if WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_CONTENT_LENGTH,
            PCWSTR::null(),
            Some(cl_buf.as_mut_ptr().cast()),
            &mut cl_size,
            std::ptr::null_mut(),
        )
        .is_ok()
        {
            let units = (cl_size as usize) / 2;
            let text = String::from_utf16_lossy(&cl_buf[..units.min(cl_buf.len())]);
            text.trim().trim_end_matches('\0').parse::<u64>().ok()
        } else {
            None
        };

        let mut body = Vec::new();
        if let Some(t) = total_bytes {
            if t <= MAX_DOWNLOAD_BYTES as u64 {
                body.reserve(t as usize);
            }
        }
        let mut buf = [0u8; 65536];
        let mut last_report_bytes = 0u64;
        let mut last_report_pct = 0u8;

        loop {
            let mut avail = 0u32;
            WinHttpQueryDataAvailable(request.0, &mut avail)
                .map_err(|e| format!("WinHttpQueryDataAvailable failed: {e}"))?;
            if avail == 0 {
                break;
            }
            let to_read = (avail as usize).min(buf.len()) as u32;
            let mut read = 0u32;
            WinHttpReadData(request.0, buf.as_mut_ptr().cast(), to_read, &mut read)
                .map_err(|e| format!("WinHttpReadData failed: {e}"))?;
            if read == 0 {
                break;
            }
            if body.len().saturating_add(read as usize) > MAX_DOWNLOAD_BYTES {
                return Err("Downloaded payload exceeds maximum safe size (150 MB).".to_string());
            }
            body.extend_from_slice(&buf[..read as usize]);

            let downloaded = body.len() as u64;
            let pct = total_bytes
                .filter(|&t| t > 0)
                .map(|t| ((downloaded.saturating_mul(100)) / t).min(100) as u8);
            let should_emit = match pct {
                Some(p) => p >= last_report_pct.saturating_add(2) || p == 100,
                None => downloaded.saturating_sub(last_report_bytes) >= 256 * 1024,
            };
            if should_emit {
                last_report_bytes = downloaded;
                if let Some(p) = pct {
                    last_report_pct = p;
                }
                on_progress(downloaded, total_bytes);
            }
        }

        on_progress(body.len() as u64, total_bytes);
        Ok((status_code as u16, body))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInstallResult {
    pub dry_run: bool,
    pub verified_sha256: bool,
    pub computed_sha256: String,
    pub installer_path: String,
    pub launched: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApexCoreProfileBundle {
    pub schema_version: u32,
    pub app_version: String,
    pub exported_at: String,
    pub settings: AppSettings,
    pub watchdog_rules: Vec<WatchdogRule>,
    pub auto_purge: AutoPurgeConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuiltinPresetInfo {
    pub id: String,
    pub name_en: String,
    pub name_ru: String,
    pub desc_en: String,
    pub desc_ru: String,
    pub badge: String,
}

pub fn list_builtin_presets() -> Vec<BuiltinPresetInfo> {
    vec![
        BuiltinPresetInfo {
            id: "competitive_fps".to_string(),
            name_en: "Competitive FPS".to_string(),
            name_ru: "Киберспорт FPS".to_string(),
            desc_en: "0.5 ms timer, High Perf power, smart game detect & aggressive background offload.".to_string(),
            desc_ru: "Таймер 0.5 мс, High Perf питание, авто-детект игр и разгрузка фона.".to_string(),
            badge: "0.5 MS".to_string(),
        },
        BuiltinPresetInfo {
            id: "streaming_pc".to_string(),
            name_en: "Streaming PC".to_string(),
            name_ru: "Стрим / OBS".to_string(),
            desc_en: "0.5 ms timer with Streamer Mode protecting OBS, Streamlabs, Discord & Voicemeeter.".to_string(),
            desc_ru: "Таймер 0.5 мс + Режим стримера (защита OBS, Streamlabs, Discord и Voicemeeter).".to_string(),
            badge: "OBS SAFE".to_string(),
        },
        BuiltinPresetInfo {
            id: "dual_ccd_x3d".to_string(),
            name_en: "Dual-CCD X3D".to_string(),
            name_ru: "Ryzen X3D (2 CCD)".to_string(),
            desc_en: "Tuned for 7900X3D/7950X3D/9950X3D: auto-routes games to 3D V-Cache CCD & offloads background.".to_string(),
            desc_ru: "Для 7900X3D/7950X3D/9950X3D: игры на V-Cache CCD, фон — на второй CCD.".to_string(),
            badge: "3D V-CACHE".to_string(),
        },
        BuiltinPresetInfo {
            id: "silent_laptop".to_string(),
            name_en: "Silent Laptop".to_string(),
            name_ru: "Тихий ноутбук".to_string(),
            desc_en: "1.0 ms timer, keeps OS power plan for lower thermals & battery savings.".to_string(),
            desc_ru: "Таймер 1.0 мс, штатная схема питания для низкого нагрева и экономии батареи.".to_string(),
            badge: "1.0 MS".to_string(),
        },
    ]
}

pub fn apply_builtin_preset_to_state(
    preset_id: &str,
    mut settings: AppSettings,
    mut auto_purge: AutoPurgeConfig,
) -> Result<(AppSettings, AutoPurgeConfig), String> {
    match preset_id.trim() {
        "competitive_fps" => {
            settings.boost_profile = "esports".to_string();
            settings.smart_game_detect = true;
            settings.smart_background_offload = true;
            settings.power_plan_boost = true;
            settings.streamer_mode = false;
            settings.auto_boost_enabled = false;
            auto_purge.enabled = true;
            auto_purge.standby_threshold_mb = 4096;
            auto_purge.free_threshold_mb = 2048;
            auto_purge.cooldown_secs = 60;
            auto_purge.auto_during_watched_games = true;
        }
        "streaming_pc" => {
            settings.boost_profile = "esports".to_string();
            settings.smart_game_detect = true;
            settings.smart_background_offload = true;
            settings.power_plan_boost = true;
            settings.streamer_mode = true;
            settings.auto_boost_enabled = false;
            auto_purge.enabled = true;
            auto_purge.standby_threshold_mb = 6144;
            auto_purge.free_threshold_mb = 2048;
            auto_purge.cooldown_secs = 90;
            auto_purge.auto_during_watched_games = true;
        }
        "dual_ccd_x3d" => {
            settings.boost_profile = "esports".to_string();
            settings.smart_game_detect = true;
            settings.smart_background_offload = true;
            settings.power_plan_boost = true;
            settings.streamer_mode = false;
            settings.auto_boost_enabled = true;
            auto_purge.enabled = true;
            auto_purge.standby_threshold_mb = 4096;
            auto_purge.free_threshold_mb = 2048;
            auto_purge.cooldown_secs = 60;
            auto_purge.auto_during_watched_games = true;
        }
        "silent_laptop" => {
            settings.boost_profile = "laptop".to_string();
            settings.smart_game_detect = true;
            settings.smart_background_offload = false;
            settings.power_plan_boost = false;
            settings.streamer_mode = false;
            settings.auto_boost_enabled = false;
            auto_purge.enabled = true;
            auto_purge.standby_threshold_mb = 6144;
            auto_purge.free_threshold_mb = 1536;
            auto_purge.cooldown_secs = 120;
            auto_purge.auto_during_watched_games = true;
        }
        other => return Err(format!("Unknown built-in preset: {other}")),
    }
    Ok((settings, auto_purge))
}

const SHARE_CODE_PREFIX: &str = "APEX1:";
const MAX_SHARE_CODE_LEN: usize = 65_536;

fn b64url_encode(input: &[u8]) -> String {
    encode_base64_custom(input, true, false)
}

fn b64url_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'-' | b'+' => Some(62),
        b'_' | b'/' => Some(63),
        _ => None,
    }
}

fn b64url_decode(input: &str) -> Result<Vec<u8>, String> {
    let cleaned = input.trim().trim_end_matches('=');
    let bytes = cleaned.as_bytes();
    let mut out = Vec::with_capacity((bytes.len() * 3) / 4);
    let mut i = 0usize;
    while i < bytes.len() {
        let rem = bytes.len() - i;
        if rem == 1 {
            return Err("Invalid share code encoding length.".to_string());
        }
        let v0 = b64url_val(bytes[i]).ok_or("Invalid base64url character in share code.")?;
        let v1 = b64url_val(bytes[i + 1]).ok_or("Invalid base64url character in share code.")?;
        out.push((v0 << 2) | (v1 >> 4));
        if rem >= 3 {
            let v2 =
                b64url_val(bytes[i + 2]).ok_or("Invalid base64url character in share code.")?;
            out.push(((v1 & 0x0F) << 4) | (v2 >> 2));
            if rem >= 4 {
                let v3 =
                    b64url_val(bytes[i + 3]).ok_or("Invalid base64url character in share code.")?;
                out.push(((v2 & 0x03) << 6) | v3);
            }
        }
        i += 4;
    }
    Ok(out)
}

pub fn encode_share_code(bundle: &ApexCoreProfileBundle) -> Result<String, String> {
    let json =
        serde_json::to_vec(bundle).map_err(|e| format!("Failed to serialize share bundle: {e}"))?;
    let code = format!("{SHARE_CODE_PREFIX}{}", b64url_encode(&json));
    if code.len() > MAX_SHARE_CODE_LEN {
        return Err("Profile is too large for a share code (use JSON export instead).".to_string());
    }
    Ok(code)
}

pub fn decode_share_code(code: &str) -> Result<ApexCoreProfileBundle, String> {
    let trimmed = code.trim();
    if trimmed.len() > MAX_SHARE_CODE_LEN {
        return Err("Share code exceeds maximum allowed length (64 KB).".to_string());
    }
    let payload = trimmed
        .strip_prefix(SHARE_CODE_PREFIX)
        .ok_or_else(|| "Share code must start with 'APEX1:'.".to_string())?;
    let decoded = b64url_decode(payload)?;
    let raw_json =
        String::from_utf8(decoded).map_err(|_| "Share code payload is not valid UTF-8.")?;
    parse_and_validate_profile_json(&raw_json)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileImportResult {
    pub dry_run: bool,
    pub rules_imported: usize,
    pub exclusions_imported: usize,
    pub message: String,
}

pub fn parse_and_validate_profile_json(raw: &str) -> Result<ApexCoreProfileBundle, String> {
    if raw.len() > MAX_PROFILE_JSON_BYTES {
        return Err("Profile JSON exceeds maximum allowed size (2 MB).".to_string());
    }
    let mut bundle: ApexCoreProfileBundle =
        serde_json::from_str(raw).map_err(|e| format!("Invalid profile JSON: {e}"))?;
    if bundle.schema_version != PROFILE_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported profile schema_version {} (expected {}).",
            bundle.schema_version, PROFILE_SCHEMA_VERSION
        ));
    }

    let profile = bundle.settings.boost_profile.trim().to_ascii_lowercase();
    bundle.settings.boost_profile = if profile == "laptop" {
        "laptop".to_string()
    } else {
        "esports".to_string()
    };

    let lang = bundle.settings.language.trim().to_ascii_lowercase();
    bundle.settings.language = match lang.as_str() {
        "en" => "en".to_string(),
        "ru" => "ru".to_string(),
        _ => "auto".to_string(),
    };

    bundle.settings.global_hotkey = parse_hotkey_combo(&bundle.settings.global_hotkey)
        .map(|(_, _, canon)| canon)
        .unwrap_or_else(default_hotkey);

    bundle.settings.offload_exclusions = bundle
        .settings
        .offload_exclusions
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    Ok(bundle)
}

pub fn parse_semver(tag: &str) -> Option<(u32, u32, u32)> {
    let cleaned = tag.trim().trim_start_matches('v').trim_start_matches('V');
    let core = cleaned.split('-').next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    let patch = parts.next()?.parse::<u32>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(c), Some(l)) => l > c,
        _ => false,
    }
}

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (i, word) in block.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut hex = String::with_capacity(64);
    for word in h {
        hex.push_str(&format!("{word:08x}"));
    }
    hex
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn parse_sha256_from_digest_or_sums(
    digest: Option<&str>,
    sums_text: Option<&str>,
    asset_name: &str,
) -> Option<String> {
    if let Some(raw) = digest {
        let trimmed = raw.trim();
        let candidate = trimmed
            .strip_prefix("sha256:")
            .or_else(|| trimmed.strip_prefix("SHA256:"))
            .unwrap_or(trimmed)
            .trim();
        if is_valid_sha256_hex(candidate) {
            return Some(candidate.to_ascii_lowercase());
        }
    }

    if let Some(sums) = sums_text {
        let target_lower = asset_name.trim().to_ascii_lowercase();
        for line in sums.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let mut parts = trimmed.split_whitespace();
            let Some(hash_part) = parts.next() else {
                continue;
            };
            if !is_valid_sha256_hex(hash_part) {
                continue;
            }
            let Some(file_part) = parts.next() else {
                continue;
            };
            let cleaned_file = file_part.trim_start_matches('*').to_ascii_lowercase();
            let basename = cleaned_file
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or(&cleaned_file);
            if basename == target_lower {
                return Some(hash_part.to_ascii_lowercase());
            }
        }
    }

    None
}

pub fn validate_update_download_url(url: &str) -> Result<(), String> {
    let valid_prefix =
        url.starts_with(GITHUB_DOWNLOAD_PREFIX) || url.starts_with(GITHUB_DOWNLOAD_PREFIX_LEGACY);
    let lower = url.to_ascii_lowercase();
    let has_traversal_or_special = lower.contains("..")
        || lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
        || url.contains('\\')
        || url.contains('?')
        || url.contains('#');
    if url.len() > 512
        || has_traversal_or_special
        || url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\'' || c == '"')
        || !valid_prefix
    {
        return Err(
            "Update download URL must originate from https://github.com/perlyer/apex-core/releases/download/"
                .to_string(),
        );
    }
    Ok(())
}

pub fn select_checksum_asset<'a>(
    assets: &'a [serde_json::Value],
    selected_asset_name: &str,
) -> Option<&'a serde_json::Value> {
    let name_of = |a: &'a serde_json::Value| -> Option<String> {
        a.get("name")
            .and_then(|n| n.as_str())
            .map(|n| n.trim().to_ascii_lowercase())
    };
    let exact_per_asset = format!("{}.sha256", selected_asset_name.trim().to_ascii_lowercase());
    if let Some(hit) = assets
        .iter()
        .find(|a| name_of(a).as_deref() == Some(exact_per_asset.as_str()))
    {
        return Some(hit);
    }
    if let Some(hit) = assets.iter().find(|a| {
        matches!(
            name_of(a).as_deref(),
            Some("sha256sums.txt") | Some("checksums.txt") | Some("sha256sums")
        )
    }) {
        return Some(hit);
    }
    assets.iter().find(|a| {
        name_of(a)
            .map(|n| {
                (n.contains("sha256") || n.contains("checksum"))
                    && !n.ends_with(".exe.sha256")
                    && !n.ends_with(".msi.sha256")
            })
            .unwrap_or(false)
    })
}

pub fn sanitize_asset_filename(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || trimmed.contains("..")
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err(format!("Unsafe installer filename: {name}"));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.ends_with(".exe") && !lower.ends_with(".msi") {
        return Err(format!(
            "Installer asset must have .exe or .msi extension: {trimmed}"
        ));
    }
    Ok(trimmed.to_string())
}

pub fn should_fetch_checksum_asset(asset_digest: Option<&str>, asset_name: &str) -> bool {
    parse_sha256_from_digest_or_sums(asset_digest, None, asset_name).is_none()
}

pub fn check_github_updates(current_version: &str, is_en: bool) -> UpdateCheckResult {
    let install_kind = detect_install_kind();
    let kind_str = install_kind.as_str().to_string();
    let prefer_portable = matches!(install_kind, InstallKind::Portable { .. });
    let checked_at = chrono::Local::now().format("%H:%M:%S").to_string();

    let empty_err = |msg: String| UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: None,
        update_available: false,
        release_url: GITHUB_RELEASES_URL.to_string(),
        message: msg,
        asset_name: None,
        download_url: None,
        expected_sha256: None,
        asset_size_bytes: None,
        release_notes: None,
        checked_at: checked_at.clone(),
        install_kind: kind_str.clone(),
    };

    let api_headers = format!(
        "Accept: application/vnd.github+json\r\nUser-Agent: ApexCore/{}\r\n",
        current_version
    );
    let (status_code, body) = match winhttp_get(
        "https://api.github.com/repos/perlyer/apex-core/releases/latest",
        &api_headers,
        8_000,
        |_, _| {},
    ) {
        Ok(res) => res,
        Err(_) => {
            return empty_err(if is_en {
                "GitHub API unreachable — check your connection".to_string()
            } else {
                "GitHub API недоступен — проверьте соединение".to_string()
            });
        }
    };

    if status_code == 404 {
        return empty_err(if is_en {
            "No GitHub releases published yet".to_string()
        } else {
            "Релизы на GitHub ещё не опубликованы".to_string()
        });
    }
    if !(200..300).contains(&status_code) {
        return empty_err(if is_en {
            format!("Failed to fetch releases from GitHub (HTTP {status_code})")
        } else {
            format!("Не удалось получить список релизов с GitHub (HTTP {status_code})")
        });
    }

    let parsed: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => {
            return empty_err(if is_en {
                "Invalid JSON response from GitHub API".to_string()
            } else {
                "Некорректный ответ GitHub API".to_string()
            });
        }
    };

    let tag = parsed
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let url = parsed
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or(GITHUB_RELEASES_URL)
        .to_string();
    let release_notes = parsed
        .get("body")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(1600).collect::<String>());

    let empty_assets = Vec::new();
    let assets = parsed
        .get("assets")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty_assets);

    let find_asset = |predicate: &dyn Fn(&str) -> bool| -> Option<&serde_json::Value> {
        assets.iter().find(|a| {
            a.get("name")
                .and_then(|n| n.as_str())
                .map(|n| predicate(&n.to_ascii_lowercase()))
                .unwrap_or(false)
        })
    };

    let selected = if prefer_portable {
        find_asset(&|n| n.contains("portable") && n.ends_with(".exe"))
    } else {
        None
    }
    .or_else(|| find_asset(&|n| n.ends_with("x64-setup.exe")))
    .or_else(|| find_asset(&|n| n.ends_with("setup.exe")))
    .or_else(|| find_asset(&|n| n.ends_with(".exe")))
    .or_else(|| find_asset(&|n| n.ends_with(".msi")));

    let asset_name = selected
        .and_then(|a| a.get("name"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let download_url = selected
        .and_then(|a| a.get("browser_download_url"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let asset_size_bytes = selected
        .and_then(|a| a.get("size"))
        .and_then(|v| v.as_u64());
    let asset_digest = selected
        .and_then(|a| a.get("digest"))
        .and_then(|v| v.as_str());

    let mut sums_text: Option<String> = None;
    if let Some(sel_name) = asset_name.as_deref() {
        if should_fetch_checksum_asset(asset_digest, sel_name) {
            if let Some(sums_asset) = select_checksum_asset(assets, sel_name) {
                if let Some(sums_url) = sums_asset
                    .get("browser_download_url")
                    .and_then(|v| v.as_str())
                {
                    if validate_update_download_url(sums_url).is_ok() {
                        if let Ok((200, bytes)) =
                            winhttp_get(sums_url, &api_headers, 8_000, |_, _| {})
                        {
                            sums_text = Some(String::from_utf8_lossy(&bytes).into_owned());
                        }
                    }
                }
            }
        }
    }

    let expected_sha256 = asset_name.as_deref().and_then(|name| {
        parse_sha256_from_digest_or_sums(asset_digest, sums_text.as_deref(), name)
    });

    let newer = is_newer_version(current_version, &tag);
    let msg = if newer {
        if is_en {
            format!("New version available: {}", tag)
        } else {
            format!("Доступна новая версия {}", tag)
        }
    } else if is_en {
        format!("You are running the latest version v{}", current_version)
    } else {
        format!("Установлена актуальная версия v{}", current_version)
    };

    UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: if tag.is_empty() { None } else { Some(tag) },
        update_available: newer,
        release_url: url,
        message: msg,
        asset_name,
        download_url,
        expected_sha256,
        asset_size_bytes,
        release_notes,
        checked_at,
        install_kind: kind_str,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeUpdaterArgs {
    pub parent_pid: u32,
    pub kind: String,
    pub downloaded_file: PathBuf,
    pub target_path: PathBuf,
    pub relaunch_minimized: bool,
    pub expected_sha256: Option<String>,
}

pub fn build_native_updater_args(
    install_kind: &InstallKind,
    downloaded_file: &Path,
    parent_pid: u32,
    relaunch_minimized: bool,
    expected_sha256: Option<&str>,
) -> Vec<String> {
    let (kind, target) = match install_kind {
        InstallKind::Nsis { install_dir } => ("nsis", normalize_win_path(install_dir)),
        InstallKind::Portable { exe_path } => ("portable", normalize_win_path(exe_path)),
    };
    let mut args = vec![
        "--apex-update-helper".to_string(),
        format!("--parent-pid={parent_pid}"),
        format!("--kind={kind}"),
        format!("--downloaded={}", normalize_win_path(downloaded_file)),
        format!("--target={target}"),
    ];
    if let Some(sha) = expected_sha256.filter(|s| is_valid_sha256_hex(s)) {
        args.push(format!("--expected-sha256={}", sha.to_ascii_lowercase()));
    }
    if relaunch_minimized {
        args.push("--relaunch-minimized".to_string());
    }
    args
}

pub fn parse_native_updater_args(args: &[String]) -> Option<NativeUpdaterArgs> {
    if !args.iter().any(|a| a == "--apex-update-helper") {
        return None;
    }
    let mut parent_pid: Option<u32> = None;
    let mut kind: Option<String> = None;
    let mut downloaded: Option<PathBuf> = None;
    let mut target: Option<PathBuf> = None;
    let mut relaunch_minimized = false;
    let mut expected_sha256: Option<String> = None;

    for arg in args {
        if let Some(v) = arg.strip_prefix("--parent-pid=") {
            parent_pid = v.trim().parse::<u32>().ok();
        } else if let Some(v) = arg.strip_prefix("--kind=") {
            let norm = v.trim().to_ascii_lowercase();
            if norm == "nsis" || norm == "portable" {
                kind = Some(norm);
            }
        } else if let Some(v) = arg.strip_prefix("--downloaded=") {
            if !v.trim().is_empty() {
                downloaded = Some(PathBuf::from(v.trim()));
            }
        } else if let Some(v) = arg.strip_prefix("--target=") {
            if !v.trim().is_empty() {
                target = Some(PathBuf::from(v.trim()));
            }
        } else if let Some(v) = arg.strip_prefix("--expected-sha256=") {
            let hex = v.trim();
            if is_valid_sha256_hex(hex) {
                expected_sha256 = Some(hex.to_ascii_lowercase());
            }
        } else if arg == "--relaunch-minimized" {
            relaunch_minimized = true;
        }
    }

    Some(NativeUpdaterArgs {
        parent_pid: parent_pid?,
        kind: kind?,
        downloaded_file: downloaded?,
        target_path: target?,
        relaunch_minimized,
        expected_sha256,
    })
}

fn is_path_reparse_or_symlink(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return true;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

/// Ensures the updater helper only executes/copies a regular `.exe`/`.msi` staged strictly inside
/// `<updates_root>` with no symlink/junction reparse points along the path.
pub fn validate_updater_staged_file(
    downloaded_file: &Path,
    updates_root: &Path,
) -> Result<PathBuf, String> {
    if !downloaded_file.is_absolute() || is_path_reparse_or_symlink(downloaded_file) {
        return Err("Updater payload path is missing, relative, or a reparse point.".to_string());
    }
    if is_path_reparse_or_symlink(updates_root) {
        return Err("Updates staging root is missing or a reparse point.".to_string());
    }
    let file_name = downloaded_file
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid updater payload filename.".to_string())?;
    let _ = sanitize_asset_filename(file_name)?;

    let canon_root = fs::canonicalize(updates_root)
        .map_err(|e| format!("Failed to canonicalize updates root: {e}"))?;
    let canon_file = fs::canonicalize(downloaded_file)
        .map_err(|e| format!("Failed to canonicalize updater payload: {e}"))?;
    if canon_file == canon_root || !canon_file.starts_with(&canon_root) {
        return Err("Updater payload escapes staging updates directory.".to_string());
    }

    // Also reject any reparse point on intermediate directories inside updates_root.
    if let Ok(rel) = downloaded_file.strip_prefix(updates_root) {
        let mut cursor = updates_root.to_path_buf();
        for comp in rel.components() {
            cursor.push(comp);
            if is_path_reparse_or_symlink(&cursor) {
                return Err("Reparse point detected inside updates staging path.".to_string());
            }
        }
    }
    Ok(canon_file)
}

/// Prunes stale `updates/upd-*` helper staging directories from previous updates on normal boot.
pub fn cleanup_stale_update_dirs(base_dir: &Path) {
    let updates_dir = base_dir.join("updates");
    if !updates_dir.exists() || is_path_reparse_or_symlink(&updates_dir) {
        return;
    }
    let current_dir_name = format!("upd-{}", std::process::id());
    let Ok(entries) = fs::read_dir(&updates_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("upd-") || name == current_dir_name {
            continue;
        }
        if is_path_reparse_or_symlink(&p) {
            continue;
        }
        let _ = fs::remove_dir_all(&p);
    }
}

/// Executes built-in zero-PowerShell update helper mode when spawned with `--apex-update-helper`.
/// Returns `true` if helper mode ran (caller should exit immediately without starting Tauri UI).
pub fn maybe_run_native_updater_helper() -> bool {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let Some(opts) = parse_native_updater_args(&raw_args) else {
        return false;
    };

    wait_for_pid_exit(opts.parent_pid, 30_000);
    std::thread::sleep(std::time::Duration::from_millis(500));

    let updates_root = resolve_app_data_dir().join("updates");
    let Ok(staged_file) = validate_updater_staged_file(&opts.downloaded_file, &updates_root) else {
        return true;
    };

    // Re-verify SHA-256 right before executing/copying the staged payload to defeat TOCTOU.
    let Some(expected_sha) = opts.expected_sha256.as_deref() else {
        let _ = fs::remove_file(&staged_file);
        return true;
    };
    let Ok(disk_bytes) = fs::read(&staged_file) else {
        return true;
    };
    if !sha256_hex(&disk_bytes).eq_ignore_ascii_case(expected_sha) {
        let _ = fs::remove_file(&staged_file);
        return true;
    }

    let dl_name_lower = staged_file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let my_pid = std::process::id();
    let mut relaunch_exe: Option<PathBuf> = None;
    let msiexec_path = system32_exe("msiexec.exe");

    if opts.kind == "nsis" {
        if dl_name_lower.ends_with(".msi") {
            let status = Command::new(&msiexec_path)
                .args([
                    "/i",
                    &normalize_win_path(&staged_file),
                    "/passive",
                    "/norestart",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
            if status.is_ok_and(|s| s.success()) {
                relaunch_exe = Some(opts.target_path.join("ApexCore.exe"));
            }
        } else {
            let target_norm = normalize_win_path(&opts.target_path);
            let safe_nsis_dir = opts.target_path.is_absolute()
                && !target_norm
                    .chars()
                    .any(|c| matches!(c, '"' | '\r' | '\n' | '\0'));
            let mut cmd = Command::new(&staged_file);
            cmd.arg("/S");
            if safe_nsis_dir {
                // NSIS requires `/D=<path>` as the absolute final unquoted argument, even with spaces.
                cmd.raw_arg(format!("/D={target_norm}"));
            }
            let status = cmd.creation_flags(CREATE_NO_WINDOW).status();
            if status.is_ok_and(|s| s.success()) {
                relaunch_exe = Some(opts.target_path.join("ApexCore.exe"));
            }
        }
    } else if dl_name_lower.ends_with(".msi") {
        let status = Command::new(&msiexec_path)
            .args(["/i", &normalize_win_path(&staged_file), "/qn"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        if status.is_ok_and(|s| s.success()) {
            let default_installed = std::env::var_os("LOCALAPPDATA").map(|p| {
                PathBuf::from(p)
                    .join("Programs")
                    .join("ApexCore")
                    .join("ApexCore.exe")
            });
            relaunch_exe = default_installed
                .filter(|p| p.exists())
                .or_else(|| Some(opts.target_path.clone()));
        }
    } else if dl_name_lower.contains("setup") {
        let status = Command::new(&staged_file)
            .arg("/S")
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        if status.is_ok_and(|s| s.success()) {
            let default_installed = std::env::var_os("LOCALAPPDATA").map(|p| {
                PathBuf::from(p)
                    .join("Programs")
                    .join("ApexCore")
                    .join("ApexCore.exe")
            });
            relaunch_exe = default_installed
                .filter(|p| p.exists())
                .or_else(|| Some(opts.target_path.clone()));
        }
    } else {
        let backup_exe = PathBuf::from(format!("{}.bak", normalize_win_path(&opts.target_path)));
        let _ = fs::copy(&opts.target_path, &backup_exe);
        if fs::copy(&staged_file, &opts.target_path).is_ok() {
            let _ = fs::remove_file(&backup_exe);
            relaunch_exe = Some(opts.target_path.clone());
        } else if backup_exe.exists() {
            let _ = fs::rename(&backup_exe, &opts.target_path);
        }
    }

    if let Some(exe) = relaunch_exe {
        if exe.exists() {
            let mut cmd = Command::new(&exe);
            cmd.arg(format!("--wait-pid={my_pid}"));
            if opts.relaunch_minimized {
                cmd.arg("--minimized");
            }
            if let Some(dir) = exe.parent() {
                cmd.current_dir(dir);
            }
            let _ = cmd.spawn();
        }
    }

    let _ = fs::remove_file(&staged_file);
    true
}

#[allow(clippy::too_many_arguments)]
pub fn download_and_install_update<F>(
    download_url: &str,
    asset_name: &str,
    expected_sha256: Option<&str>,
    require_sha256: bool,
    relaunch_minimized: bool,
    safety: &SafetyVault,
    is_en: bool,
    on_stage: F,
) -> Result<UpdateInstallResult, String>
where
    F: Fn(&str, &str, Option<u8>, Option<u64>, Option<u64>),
{
    validate_update_download_url(download_url)?;
    let safe_name = sanitize_asset_filename(asset_name)?;
    let normalized_expected = match expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        Some(hex) => {
            if !is_valid_sha256_hex(hex) {
                return Err("Invalid expected SHA-256 format".to_string());
            }
            Some(hex.to_ascii_lowercase())
        }
        None => None,
    };

    if require_sha256 && normalized_expected.is_none() {
        return Err(if is_en {
            "Update blocked: release asset has no SHA-256 checksum."
        } else {
            "Обновление отклонено: у релиза отсутствует контрольная сумма SHA-256."
        }
        .to_string());
    }

    let update_dir = safety
        .base_dir()
        .join("updates")
        .join(format!("upd-{}", std::process::id()));
    let dest_path = update_dir.join(&safe_name);
    let dest_str = normalize_win_path(&dest_path);

    if safety.is_dry_run() {
        let msg = if is_en {
            format!(
                "[SIMULATED] Would download {} to {}, verify SHA-256 ({}), apply update and restart.",
                safe_name,
                dest_str,
                normalized_expected
                    .as_deref()
                    .map(|h| &h[..12])
                    .unwrap_or("unsigned")
            )
        } else {
            format!(
                "[СИМУЛЯЦИЯ] Загрузка {} в {}, проверка SHA-256 ({}), обновление и перезапуск.",
                safe_name,
                dest_str,
                normalized_expected
                    .as_deref()
                    .map(|h| &h[..12])
                    .unwrap_or("нет хеша")
            )
        };
        safety.record_log(
            "updater",
            "Install Update (Dry-Run)",
            download_url,
            true,
            true,
            msg.clone(),
        );
        return Ok(UpdateInstallResult {
            dry_run: true,
            verified_sha256: normalized_expected.is_some(),
            computed_sha256: normalized_expected.unwrap_or_default(),
            installer_path: dest_str,
            launched: false,
            message: msg,
        });
    }

    on_stage(
        "downloading",
        if is_en {
            "Downloading update package..."
        } else {
            "Скачивание пакета обновления..."
        },
        Some(0),
        Some(0),
        None,
    );

    fs::create_dir_all(&update_dir)
        .map_err(|e| format!("Failed to create temp update folder: {e}"))?;

    let dl_headers = "Accept: application/octet-stream\r\nUser-Agent: ApexCore-Updater\r\n";
    let dl_res = winhttp_get(download_url, dl_headers, 120_000, |downloaded, total| {
        let pct = total
            .filter(|&t| t > 0)
            .map(|t| ((downloaded.saturating_mul(100)) / t).min(100) as u8);
        let msg = match pct {
            Some(p) => {
                if is_en {
                    format!("Downloading update... {p}%")
                } else {
                    format!("Скачивание обновления... {p}%")
                }
            }
            None => {
                if is_en {
                    format!(
                        "Downloading update... {:.1} MiB",
                        (downloaded as f64) / (1024.0 * 1024.0)
                    )
                } else {
                    format!(
                        "Скачивание обновления... {:.1} МиБ",
                        (downloaded as f64) / (1024.0 * 1024.0)
                    )
                }
            }
        };
        on_stage("downloading", &msg, pct, Some(downloaded), total);
    });

    let (http_status, bytes) = match dl_res {
        Ok(res) => res,
        Err(err) => {
            safety.record_log(
                "updater",
                "Download Update",
                download_url,
                false,
                false,
                err.clone(),
            );
            return Err(if is_en {
                format!("Update download failed: {err}")
            } else {
                format!("Ошибка загрузки обновления: {err}")
            });
        }
    };

    if !(200..300).contains(&http_status) {
        let err = if is_en {
            format!("Update download failed (HTTP {http_status})")
        } else {
            format!("Ошибка загрузки обновления (HTTP {http_status})")
        };
        safety.record_log(
            "updater",
            "Download Update",
            download_url,
            false,
            false,
            err.clone(),
        );
        return Err(err);
    }

    on_stage(
        "verifying",
        if is_en {
            "Verifying SHA-256 signature..."
        } else {
            "Проверка контрольной суммы SHA-256..."
        },
        Some(100),
        Some(bytes.len() as u64),
        Some(bytes.len() as u64),
    );

    if bytes.len() < MIN_INSTALLER_SIZE_BYTES {
        let err = if is_en {
            "Downloaded file is unexpectedly small (< 100 KB) — aborted for safety."
        } else {
            "Скачанный файл слишком мал (< 100 КБ) — загрузка отклонена."
        };
        safety.record_log(
            "updater",
            "Verify Update Size",
            &dest_str,
            false,
            false,
            err.to_string(),
        );
        return Err(err.to_string());
    }

    let computed = sha256_hex(&bytes);
    let verified_sha256 = if let Some(expected) = &normalized_expected {
        if !computed.eq_ignore_ascii_case(expected) {
            let err = if is_en {
                format!(
                    "SHA-256 verification FAILED! Expected {}, got {}.",
                    expected, computed
                )
            } else {
                format!(
                    "Проверка SHA-256 НЕ ПРОЙДЕНА! Ожидался {}, получен {}.",
                    expected, computed
                )
            };
            safety.record_log(
                "updater",
                "Verify SHA-256",
                &dest_str,
                false,
                false,
                err.clone(),
            );
            return Err(err);
        }
        true
    } else {
        false
    };

    fs::write(&dest_path, &bytes)
        .map_err(|e| format!("Failed to write verified installer file: {e}"))?;

    on_stage(
        "installing",
        if is_en {
            "Installing update and restarting ApexCore..."
        } else {
            "Установка обновления и перезапуск ApexCore..."
        },
        Some(100),
        Some(bytes.len() as u64),
        Some(bytes.len() as u64),
    );

    let install_kind = detect_install_kind();
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Failed to resolve current executable: {e}"))?;
    let helper_exe = update_dir.join("ApexCore-updater.exe");
    fs::copy(&current_exe, &helper_exe)
        .map_err(|e| format!("Failed to stage native update helper: {e}"))?;
    let helper_str = normalize_win_path(&helper_exe);
    let helper_args = build_native_updater_args(
        &install_kind,
        &dest_path,
        std::process::id(),
        relaunch_minimized,
        Some(&computed),
    );

    Command::new(&helper_exe)
        .args(&helper_args)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| {
            let err = format!("Failed to launch native update helper: {e}");
            safety.record_log(
                "updater",
                "Launch Native Updater Helper",
                &helper_str,
                false,
                false,
                err.clone(),
            );
            err
        })?;

    let msg = if verified_sha256 {
        if is_en {
            format!(
                "SHA-256 verified ({}...) — applying update & restarting...",
                &computed[..16]
            )
        } else {
            format!(
                "SHA-256 подтверждён ({}...) — обновление и перезапуск...",
                &computed[..16]
            )
        }
    } else if is_en {
        format!(
            "Downloaded ({}...) — applying update & restarting...",
            &computed[..16]
        )
    } else {
        format!(
            "Загружен ({}...) — обновление и перезапуск...",
            &computed[..16]
        )
    };

    safety.record_log(
        "updater",
        "Install Update",
        &dest_str,
        false,
        true,
        msg.clone(),
    );

    Ok(UpdateInstallResult {
        dry_run: false,
        verified_sha256,
        computed_sha256: computed,
        installer_path: dest_str,
        launched: true,
        message: msg,
    })
}

pub struct SettingsState {
    path: PathBuf,
    inner: Mutex<AppSettings>,
}

impl SettingsState {
    pub fn new(base_dir: PathBuf) -> Self {
        let path = base_dir.join("settings.json");
        let existed = path.exists();
        let mut settings: AppSettings = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if !existed {
            settings.onboarding_completed = false;
        }

        Self {
            path,
            inner: Mutex::new(settings),
        }
    }

    pub fn get(&self) -> AppSettings {
        lock_or_recover(&self.inner).clone()
    }

    pub fn update(&self, next: AppSettings) -> Result<AppSettings, String> {
        let json = serde_json::to_string_pretty(&next)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        write_json_atomic(&self.path, json.as_bytes())
            .map_err(|e| format!("Failed to write settings.json: {e}"))?;

        *lock_or_recover(&self.inner) = next.clone();
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::cpu_manager::WatchdogPreset;

    #[test]
    fn semver_comparison_works() {
        assert_eq!(parse_semver("v0.2.1"), Some((0, 2, 1)));
        assert!(is_newer_version("0.1.0", "v0.1.1"));
        assert!(is_newer_version("0.1.0", "v0.2.0"));
        assert!(!is_newer_version("0.1.0", "v0.1.0"));
        assert!(!is_newer_version("0.2.0", "v0.1.9"));
    }

    #[test]
    fn language_resolution_respects_setting_and_override() {
        assert!(resolve_is_english("en", None));
        assert!(!resolve_is_english("ru", None));
        assert!(resolve_is_english("ru", Some("en")));
        assert!(!resolve_is_english("en", Some("ru")));
    }

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn parse_sha256_supports_github_digest_and_sums_file() {
        let expected = "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1";
        assert_eq!(
            parse_sha256_from_digest_or_sums(
                Some(&format!("sha256:{}", expected.to_ascii_uppercase())),
                None,
                "ApexCore_0.2.1_x64-setup.exe"
            ),
            Some(expected.to_string())
        );

        let sums = format!(
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  ApexCore_0.2.1_x64_en-US.msi\n{}  *ApexCore_0.2.1_x64-setup.exe\n",
            expected
        );
        assert_eq!(
            parse_sha256_from_digest_or_sums(None, Some(&sums), "ApexCore_0.2.1_x64-setup.exe"),
            Some(expected.to_string())
        );
    }

    #[test]
    fn update_url_and_filename_validation_blocks_unsafe_inputs() {
        assert!(validate_update_download_url(
            "https://github.com/perlyer/apex-core/releases/download/v0.2.1/ApexCore_0.2.1_x64-setup.exe"
        )
        .is_ok());
        assert!(validate_update_download_url(
            "https://github.com/perlyer/ApexCore/releases/download/v0.2.1/ApexCore_0.2.1_x64-setup.exe"
        )
        .is_ok());
        assert!(validate_update_download_url("https://evil.example.com/setup.exe").is_err());
        assert!(validate_update_download_url(
            "https://github.com/perlyer/apex-core/releases/download/v0.2.1/a.exe; calc"
        )
        .is_err());
        assert!(validate_update_download_url(
            "https://github.com/perlyer/apex-core/releases/download/../../../../evil/repo/releases/download/v1/a.exe"
        )
        .is_err());
        assert!(validate_update_download_url(
            "https://github.com/perlyer/apex-core/releases/download/v0.2.1/%2e%2e/evil.exe"
        )
        .is_err());

        let multi_assets = vec![
            serde_json::json!({"name": "ApexCore-portable-x64.exe.sha256"}),
            serde_json::json!({"name": "ApexCore_0.3.0_x64-setup.exe.sha256"}),
            serde_json::json!({"name": "SHA256SUMS.txt"}),
        ];
        assert_eq!(
            select_checksum_asset(&multi_assets, "ApexCore_0.3.0_x64-setup.exe")
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str()),
            Some("ApexCore_0.3.0_x64-setup.exe.sha256")
        );
        assert_eq!(
            select_checksum_asset(&multi_assets, "ApexCore_0.3.0_x64_en-US.msi")
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str()),
            Some("SHA256SUMS.txt")
        );

        assert!(sanitize_asset_filename("ApexCore_0.2.1_x64-setup.exe").is_ok());
        assert!(sanitize_asset_filename("ApexCore_0.2.1_x64_en-US.msi").is_ok());
        assert!(sanitize_asset_filename("../evil.exe").is_err());
        assert!(sanitize_asset_filename("payload.ps1").is_err());
    }

    #[test]
    fn profile_bundle_roundtrip_and_validation() {
        let bundle = ApexCoreProfileBundle {
            schema_version: PROFILE_SCHEMA_VERSION,
            app_version: "0.2.0".to_string(),
            exported_at: "2026-12-06T22:50:00Z".to_string(),
            settings: AppSettings {
                boost_profile: "laptop".to_string(),
                language: "ru".to_string(),
                offload_exclusions: vec![" obs64.exe ".to_string(), String::new()],
                ..AppSettings::default()
            },
            watchdog_rules: vec![WatchdogRule {
                id: "rule-cs2".to_string(),
                exe_name: "cs2.exe".to_string(),
                preset: WatchdogPreset::PurePhysical,
                enabled: true,
                trigger_gaming_timer: true,
                last_applied: None,
                last_pid: None,
                timer_ms_override: None,
                power_plan_override: None,
                offload_background: None,
            }],
            auto_purge: AutoPurgeConfig::default(),
        };

        let raw = serde_json::to_string_pretty(&bundle).unwrap();
        let parsed = parse_and_validate_profile_json(&raw).expect("valid bundle should parse");
        assert_eq!(parsed.settings.boost_profile, "laptop");
        assert_eq!(parsed.settings.language, "ru");
        assert_eq!(parsed.settings.offload_exclusions, vec!["obs64.exe"]);
        assert_eq!(parsed.watchdog_rules.len(), 1);

        let bad_schema = raw.replace("\"schema_version\": 1", "\"schema_version\": 99");
        assert!(parse_and_validate_profile_json(&bad_schema).is_err());
        assert!(parse_and_validate_profile_json("{not json").is_err());
    }

    #[test]
    fn hotkey_combo_parser_handles_valid_and_rejects_bare_letters() {
        assert_eq!(
            parse_hotkey_combo("ctrl+shift+b"),
            Some((0x0002 | 0x0004, 0x42, "Ctrl+Shift+B".to_string()))
        );
        assert_eq!(
            parse_hotkey_combo("Alt+Ctrl+F9"),
            Some((0x0001 | 0x0002, 0x78, "Ctrl+Alt+F9".to_string()))
        );
        assert_eq!(
            parse_hotkey_combo("Ctrl+Insert"),
            Some((0x0002, 0x2D, "Ctrl+Insert".to_string()))
        );
        assert!(parse_hotkey_combo("B").is_none());
        assert!(parse_hotkey_combo("F9").is_none());
        assert!(parse_hotkey_combo("Ctrl+").is_none());
        assert!(parse_hotkey_combo("").is_none());
    }

    #[test]
    fn app_settings_defaults_enable_auto_updates() {
        let defaults = AppSettings::default();
        assert!(defaults.auto_check_updates);
        assert!(defaults.auto_install_updates);

        // Old settings.json without update fields must safely default both to true.
        let legacy_json = r#"{"auto_boost_enabled":true}"#;
        let parsed: AppSettings = serde_json::from_str(legacy_json).unwrap();
        assert!(parsed.auto_check_updates);
        assert!(parsed.auto_install_updates);
    }

    #[test]
    fn detect_install_kind_distinguishes_nsis_and_portable() {
        let dir = std::env::temp_dir().join(format!(
            "apex_install_kind_{}",
            chrono::Local::now().format("%Y%m%d%H%M%S%f")
        ));
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("ApexCore.exe");
        fs::write(&exe, b"exe").unwrap();

        assert!(matches!(
            detect_install_kind_from_exe(&exe),
            InstallKind::Portable { .. }
        ));

        fs::write(dir.join("uninstall.exe"), b"uninst").unwrap();
        assert!(matches!(
            detect_install_kind_from_exe(&exe),
            InstallKind::Nsis { .. }
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_updater_args_roundtrip_nsis_and_portable() {
        let test_sha = "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1";
        let nsis_args = build_native_updater_args(
            &InstallKind::Nsis {
                install_dir: PathBuf::from(r"G:\My Apps\ApexCore"),
            },
            Path::new(r"C:\Temp\ApexCore_0.3.0_x64-setup.exe"),
            4242,
            true,
            Some(test_sha),
        );
        let parsed_nsis = parse_native_updater_args(&nsis_args).expect("parse nsis args");
        assert_eq!(parsed_nsis.parent_pid, 4242);
        assert_eq!(parsed_nsis.kind, "nsis");
        assert!(parsed_nsis.relaunch_minimized);
        assert_eq!(parsed_nsis.expected_sha256.as_deref(), Some(test_sha));

        let portable_args = build_native_updater_args(
            &InstallKind::Portable {
                exe_path: PathBuf::from(r"D:\Portable\ApexCore.exe"),
            },
            Path::new(r"C:\Temp\ApexCore-portable-x64.exe"),
            1337,
            false,
            None,
        );
        let parsed_port = parse_native_updater_args(&portable_args).expect("parse portable args");
        assert_eq!(parsed_port.parent_pid, 1337);
        assert_eq!(parsed_port.kind, "portable");
        assert!(!parsed_port.relaunch_minimized);
        assert!(parsed_port.expected_sha256.is_none());
    }

    #[test]
    fn downsample_dpc_samples_buckets_correctly() {
        assert!(downsample_dpc_samples(&[], 60).is_empty());
        let short = vec![0.2, 0.4, 0.6];
        assert_eq!(downsample_dpc_samples(&short, 60), short);
        let long: Vec<f32> = (0..120).map(|i| i as f32).collect();
        let ds = downsample_dpc_samples(&long, 60);
        assert_eq!(ds.len(), 60);
        assert!((ds[0] - 0.5).abs() < 0.001);
        assert!((ds[59] - 118.5).abs() < 0.001);
    }

    #[test]
    fn share_code_roundtrip_and_builtin_presets_work() {
        let (cfg, purge) = apply_builtin_preset_to_state(
            "streaming_pc",
            AppSettings::default(),
            AutoPurgeConfig::default(),
        )
        .expect("preset should apply");
        assert!(cfg.streamer_mode);
        assert!(!cfg.auto_boost_enabled);
        assert_eq!(cfg.boost_profile, "esports");
        assert!(purge.enabled);

        let (x3d_cfg, _) =
            apply_builtin_preset_to_state("dual_ccd_x3d", cfg.clone(), purge.clone())
                .expect("dual_ccd_x3d preset should apply");
        assert!(!x3d_cfg.streamer_mode);
        assert!(x3d_cfg.auto_boost_enabled);

        let (fps_cfg, _) = apply_builtin_preset_to_state("competitive_fps", x3d_cfg, purge.clone())
            .expect("competitive_fps preset should apply");
        assert!(!fps_cfg.streamer_mode);
        assert!(!fps_cfg.auto_boost_enabled);

        let bundle = ApexCoreProfileBundle {
            schema_version: PROFILE_SCHEMA_VERSION,
            app_version: "0.2.1".to_string(),
            exported_at: "2026-12-27T00:00:00Z".to_string(),
            settings: cfg,
            watchdog_rules: Vec::new(),
            auto_purge: purge,
        };
        let code = encode_share_code(&bundle).expect("encode share code");
        assert!(code.starts_with("APEX1:"));
        let decoded = decode_share_code(&code).expect("decode share code");
        assert!(decoded.settings.streamer_mode);
        assert!(decode_share_code("INVALID:123").is_err());
    }

    #[test]
    fn checksum_fallback_triggers_on_empty_or_non_sha256_digest() {
        let valid = "sha256:248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1";
        assert!(!should_fetch_checksum_asset(
            Some(valid),
            "ApexCore_0.4.0_x64-setup.exe"
        ));
        assert!(should_fetch_checksum_asset(
            None,
            "ApexCore_0.4.0_x64-setup.exe"
        ));
        assert!(should_fetch_checksum_asset(
            Some(""),
            "ApexCore_0.4.0_x64-setup.exe"
        ));
        assert!(should_fetch_checksum_asset(
            Some("md5:deadbeef"),
            "ApexCore_0.4.0_x64-setup.exe"
        ));
    }

    #[test]
    fn validate_updater_staged_file_blocks_outside_and_traversal_paths() {
        let base = std::env::temp_dir().join(format!(
            "apex_upd_stage_{}",
            chrono::Local::now().format("%Y%m%d%H%M%S%f")
        ));
        let updates = base.join("updates");
        let staged_dir = updates.join("upd-1234");
        let outside_dir = base.join("outside");
        fs::create_dir_all(&staged_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let valid_exe = staged_dir.join("ApexCore_0.4.0_x64-setup.exe");
        let bad_ext = staged_dir.join("payload.ps1");
        let outside_exe = outside_dir.join("evil.exe");
        fs::write(&valid_exe, b"MZ").unwrap();
        fs::write(&bad_ext, b"echo").unwrap();
        fs::write(&outside_exe, b"MZ").unwrap();

        assert!(validate_updater_staged_file(&valid_exe, &updates).is_ok());
        assert!(validate_updater_staged_file(&bad_ext, &updates).is_err());
        assert!(validate_updater_staged_file(&outside_exe, &updates).is_err());
        assert!(validate_updater_staged_file(
            &staged_dir
                .join("..")
                .join("..")
                .join("outside")
                .join("evil.exe"),
            &updates
        )
        .is_err());

        cleanup_stale_update_dirs(&base);
        assert!(!staged_dir.exists());
        let _ = fs::remove_dir_all(&base);
    }
}
