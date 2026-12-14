use crate::modules::cpu_manager::WatchdogRule;
use crate::modules::memory_timer::AutoPurgeConfig;
use crate::modules::safety_vault::{normalize_win_path, SafetyVault};
use serde::{Deserialize, Serialize};
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

pub const GITHUB_REPO_URL: &str = "https://github.com/perlyer/apex-core";
pub const GITHUB_RELEASES_URL: &str = "https://github.com/perlyer/apex-core/releases";
pub const GITHUB_DOWNLOAD_PREFIX: &str = "https://github.com/perlyer/apex-core/releases/download/";
const GITHUB_DOWNLOAD_PREFIX_LEGACY: &str =
    "https://github.com/perlyer/ApexCore/releases/download/";
pub const PROFILE_SCHEMA_VERSION: u32 = 1;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_PROFILE_JSON_BYTES: usize = 2_000_000;
const MIN_INSTALLER_SIZE_BYTES: usize = 100_000;

fn default_true() -> bool {
    true
}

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
    if url.len() > 512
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

    let prefer_flag = if prefer_portable { "$true" } else { "$false" };
    let script = format!(
        concat!(
            "$ProgressPreference='SilentlyContinue'; ",
            "$preferPortable={}; ",
            "try {{ ",
            "$hdr = @{{ 'User-Agent' = 'ApexCore/{}'; 'Accept' = 'application/vnd.github+json' }}; ",
            "$r = Invoke-RestMethod -Uri 'https://api.github.com/repos/perlyer/apex-core/releases/latest' -Headers $hdr -TimeoutSec 6; ",
            "$assets = @($r.assets); ",
            "$asset = $null; ",
            "if ($preferPortable) {{ $asset = $assets | Where-Object {{ $_.name -ilike '*portable*.exe' }} | Select-Object -First 1 }}; ",
            "if (-not $asset) {{ $asset = $assets | Where-Object {{ $_.name -ilike '*x64-setup.exe' }} | Select-Object -First 1 }}; ",
            "if (-not $asset) {{ $asset = $assets | Where-Object {{ $_.name -ilike '*setup.exe' }} | Select-Object -First 1 }}; ",
            "if (-not $asset) {{ $asset = $assets | Where-Object {{ $_.name -ilike '*.exe' }} | Select-Object -First 1 }}; ",
            "if (-not $asset) {{ $asset = $assets | Where-Object {{ $_.name -ilike '*.msi' }} | Select-Object -First 1 }}; ",
            "$digest = if ($asset -and $asset.digest) {{ [string]$asset.digest }} else {{ $null }}; ",
            "$sums = $null; ",
            "if ($asset -and -not $digest) {{ ",
            "  $sa = $assets | Where-Object {{ $_.name -imatch 'sha256|checksum' }} | Select-Object -First 1; ",
            "  if ($sa -and $sa.browser_download_url) {{ ",
            "    try {{ $resp = Invoke-WebRequest -UseBasicParsing -Uri $sa.browser_download_url -Headers $hdr -TimeoutSec 6; $sums = [string]$resp.Content }} catch {{}} ",
            "  }} ",
            "}}; ",
            "$notes = $null; ",
            "if ($r.body) {{ $b = [string]$r.body; $notes = if ($b.Length -gt 1200) {{ $b.Substring(0, 1200) }} else {{ $b }} }}; ",
            "[PSCustomObject]@{{ ",
            "  ok=$true; ",
            "  tag=$r.tag_name; ",
            "  url=$r.html_url; ",
            "  body=$notes; ",
            "  asset_name=$(if ($asset) {{ [string]$asset.name }} else {{ $null }}); ",
            "  download_url=$(if ($asset) {{ [string]$asset.browser_download_url }} else {{ $null }}); ",
            "  asset_size=$(if ($asset) {{ [uint64]$asset.size }} else {{ $null }}); ",
            "  asset_digest=$digest; ",
            "  sums_text=$sums ",
            "}} | ConvertTo-Json -Compress ",
            "}} catch {{ ",
            "$code = try {{ [int]$_.Exception.Response.StatusCode.value__ }} catch {{ 0 }}; ",
            "[PSCustomObject]@{{ ok=$false; code=$code }} | ConvertTo-Json -Compress ",
            "}}"
        ),
        prefer_flag, current_version
    );

    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let Ok(out) = output else {
        return empty_err(if is_en {
            "Failed to launch update check".to_string()
        } else {
            "Не удалось запустить проверку обновлений".to_string()
        });
    };

    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: serde_json::Value = match serde_json::from_str(stdout.trim()) {
        Ok(v) => v,
        Err(_) => {
            return empty_err(if is_en {
                "GitHub API unreachable — check your connection".to_string()
            } else {
                "GitHub API недоступен — проверьте соединение".to_string()
            });
        }
    };

    if parsed.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        let tag = parsed
            .get("tag")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let url = parsed
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or(GITHUB_RELEASES_URL)
            .to_string();
        let asset_name = parsed
            .get("asset_name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let download_url = parsed
            .get("download_url")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let asset_size_bytes = parsed.get("asset_size").and_then(|v| v.as_u64());
        let asset_digest = parsed.get("asset_digest").and_then(|v| v.as_str());
        let sums_text = parsed.get("sums_text").and_then(|v| v.as_str());
        let release_notes = parsed
            .get("body")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(ToString::to_string);
        let expected_sha256 = asset_name
            .as_deref()
            .and_then(|name| parse_sha256_from_digest_or_sums(asset_digest, sums_text, name));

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
        return UpdateCheckResult {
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
        };
    }

    let code = parsed.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
    let msg = if code == 404 {
        if is_en {
            "No GitHub releases published yet".to_string()
        } else {
            "Релизы на GitHub ещё не опубликованы".to_string()
        }
    } else if is_en {
        "Failed to fetch releases from GitHub".to_string()
    } else {
        "Не удалось получить список релизов с GitHub".to_string()
    };

    empty_err(msg)
}

fn ps_sq_escape(s: &str) -> String {
    s.replace('\'', "''")
}

pub fn build_apply_update_script(
    install_kind: &InstallKind,
    downloaded_path: &Path,
    parent_pid: u32,
    relaunch_minimized: bool,
) -> String {
    let dl_str = ps_sq_escape(&normalize_win_path(downloaded_path));
    let mut arg_items = vec![format!("'--wait-pid={}'", parent_pid)];
    if relaunch_minimized {
        arg_items.push("'--minimized'".to_string());
    }
    let relaunch_args = format!("@({})", arg_items.join(", "));
    let dl_name_lower = downloaded_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let body = match install_kind {
        InstallKind::Nsis { install_dir } => {
            let dir_str = ps_sq_escape(&normalize_win_path(install_dir));
            let exe_target = ps_sq_escape(&normalize_win_path(&install_dir.join("ApexCore.exe")));
            if dl_name_lower.ends_with(".msi") {
                format!(
                    concat!(
                        "  $msiArgs = '/i \"' + $downloaded + '\" /passive /norestart'\n",
                        "  $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList $msiArgs -Wait -PassThru\n",
                        "  if ($proc.ExitCode -ne 0) {{ throw \"MSI installer exited with code $($proc.ExitCode)\" }}\n",
                        "  $relaunchExe = '{exe}'\n",
                        "  $relaunchDir = '{dir}'\n"
                    ),
                    exe = exe_target,
                    dir = dir_str,
                )
            } else {
                format!(
                    concat!(
                        "  $installDir = '{dir}'\n",
                        "  $proc = Start-Process -FilePath $downloaded -ArgumentList ('/S /D=' + $installDir) -Wait -PassThru\n",
                        "  if ($proc.ExitCode -ne 0) {{ throw \"NSIS installer exited with code $($proc.ExitCode)\" }}\n",
                        "  $relaunchExe = '{exe}'\n",
                        "  $relaunchDir = $installDir\n"
                    ),
                    dir = dir_str,
                    exe = exe_target,
                )
            }
        }
        InstallKind::Portable { exe_path } => {
            let target_str = ps_sq_escape(&normalize_win_path(exe_path));
            let work_dir = exe_path
                .parent()
                .map(normalize_win_path)
                .unwrap_or_else(|| ".".to_string());
            let dir_str = ps_sq_escape(&work_dir);
            if dl_name_lower.contains("setup") || dl_name_lower.ends_with(".msi") {
                format!(
                    concat!(
                        "  $proc = Start-Process -FilePath $downloaded -Wait -PassThru\n",
                        "  if ($proc.ExitCode -ne 0) {{ throw \"Installer exited with code $($proc.ExitCode)\" }}\n",
                        "  $relaunchExe = $null\n",
                        "  $relaunchDir = '{dir}'\n"
                    ),
                    dir = dir_str,
                )
            } else {
                format!(
                    concat!(
                        "  $targetExe = '{target}'\n",
                        "  $backupExe = $targetExe + '.bak'\n",
                        "  try {{\n",
                        "    Copy-Item -LiteralPath $targetExe -Destination $backupExe -Force -ErrorAction SilentlyContinue\n",
                        "    Move-Item -LiteralPath $downloaded -Destination $targetExe -Force\n",
                        "    Remove-Item -LiteralPath $backupExe -Force -ErrorAction SilentlyContinue\n",
                        "  }} catch {{\n",
                        "    if (Test-Path -LiteralPath $backupExe) {{\n",
                        "      Move-Item -LiteralPath $backupExe -Destination $targetExe -Force -ErrorAction SilentlyContinue\n",
                        "    }}\n",
                        "    throw\n",
                        "  }}\n",
                        "  $relaunchExe = $targetExe\n",
                        "  $relaunchDir = '{dir}'\n"
                    ),
                    target = target_str,
                    dir = dir_str,
                )
            }
        }
    };

    format!(
        concat!(
            "$ErrorActionPreference = 'Stop'\n",
            "$parentPid = {pid}\n",
            "$downloaded = '{dl}'\n",
            "for ($i = 0; $i -lt 120; $i++) {{\n",
            "  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) {{ break }}\n",
            "  Start-Sleep -Milliseconds 250\n",
            "}}\n",
            "Start-Sleep -Milliseconds 500\n",
            "try {{\n",
            "{body}",
            "  if ($relaunchExe -and (Test-Path -LiteralPath $relaunchExe)) {{\n",
            "    Start-Process -FilePath $relaunchExe -WorkingDirectory $relaunchDir -ArgumentList {args}\n",
            "  }}\n",
            "}} finally {{\n",
            "  Remove-Item -LiteralPath $downloaded -Force -ErrorAction SilentlyContinue\n",
            "  if ($MyInvocation.MyCommand.Path) {{\n",
            "    Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue\n",
            "  }}\n",
            "}}\n"
        ),
        pid = parent_pid,
        dl = dl_str,
        body = body,
        args = relaunch_args,
    )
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
    F: Fn(&str, &str),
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
            "Auto-update skipped: release asset has no SHA-256 checksum."
        } else {
            "Автообновление пропущено: у релиза отсутствует SHA-256 хеш."
        }
        .to_string());
    }

    let update_dir = std::env::temp_dir().join("ApexCore-Update");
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
    );

    fs::create_dir_all(&update_dir)
        .map_err(|e| format!("Failed to create temp update folder: {e}"))?;

    let ps_out = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri $env:APEX_UPDATE_URL -OutFile $env:APEX_UPDATE_OUT -TimeoutSec 120",
        ])
        .env("APEX_UPDATE_URL", download_url)
        .env("APEX_UPDATE_OUT", &dest_str)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed to launch update downloader: {e}"))?;

    if !ps_out.status.success() {
        let _ = fs::remove_file(&dest_path);
        let stderr = String::from_utf8_lossy(&ps_out.stderr).trim().to_string();
        let err = if is_en {
            format!("Update download failed: {stderr}")
        } else {
            format!("Ошибка загрузки обновления: {stderr}")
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
    );

    let bytes = fs::read(&dest_path).map_err(|e| format!("Failed to read installer file: {e}"))?;
    if bytes.len() < MIN_INSTALLER_SIZE_BYTES {
        let _ = fs::remove_file(&dest_path);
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
            let _ = fs::remove_file(&dest_path);
            let err = if is_en {
                format!(
                    "SHA-256 verification FAILED! Expected {}, got {}. File removed.",
                    expected, computed
                )
            } else {
                format!(
                    "Проверка SHA-256 НЕ ПРОЙДЕНА! Ожидался {}, получен {}. Файл удалён.",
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

    on_stage(
        "installing",
        if is_en {
            "Installing update and restarting ApexCore..."
        } else {
            "Установка обновления и перезапуск ApexCore..."
        },
    );

    let install_kind = detect_install_kind();
    let script_content = build_apply_update_script(
        &install_kind,
        &dest_path,
        std::process::id(),
        relaunch_minimized,
    );
    let script_path = update_dir.join("apply-update.ps1");
    let script_str = normalize_win_path(&script_path);
    let mut script_bytes = vec![0xEF, 0xBB, 0xBF];
    script_bytes.extend_from_slice(script_content.as_bytes());
    fs::write(&script_path, script_bytes)
        .map_err(|e| format!("Failed to write update helper script: {e}"))?;

    Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
            &script_str,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| {
            let err = format!("Failed to launch background updater: {e}");
            safety.record_log(
                "updater",
                "Launch Background Updater",
                &script_str,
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
        let settings: AppSettings = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        Self {
            path,
            inner: Mutex::new(settings),
        }
    }

    pub fn get(&self) -> AppSettings {
        self.inner.lock().expect("settings mutex").clone()
    }

    pub fn update(&self, next: AppSettings) -> Result<AppSettings, String> {
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(&next)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        fs::write(&self.path, json).map_err(|e| format!("Failed to write settings.json: {e}"))?;

        *self.inner.lock().expect("settings mutex") = next.clone();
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
    fn build_apply_update_script_handles_nsis_and_portable() {
        let nsis_script = build_apply_update_script(
            &InstallKind::Nsis {
                install_dir: PathBuf::from(r"G:\My Apps\ApexCore"),
            },
            Path::new(r"C:\Temp\ApexCore_0.3.0_x64-setup.exe"),
            4242,
            true,
        );
        assert!(nsis_script.contains("'/S /D=' + $installDir"));
        assert!(nsis_script.contains("'--wait-pid=4242', '--minimized'"));

        let portable_script = build_apply_update_script(
            &InstallKind::Portable {
                exe_path: PathBuf::from(r"D:\Portable\ApexCore.exe"),
            },
            Path::new(r"C:\Temp\ApexCore-portable-x64.exe"),
            1337,
            false,
        );
        assert!(portable_script
            .contains("Move-Item -LiteralPath $downloaded -Destination $targetExe -Force"));
        assert!(portable_script.contains("@('--wait-pid=1337')"));
    }
}
