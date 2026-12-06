use serde::{Deserialize, Serialize};
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;

pub const GITHUB_REPO_URL: &str = "https://github.com/perlyer/ApexCore";
pub const GITHUB_RELEASES_URL: &str = "https://github.com/perlyer/ApexCore/releases";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn default_true() -> bool {
    true
}

fn default_profile() -> String {
    "esports".to_string()
}

fn default_language() -> String {
    "auto".to_string()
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
    #[serde(default = "default_profile")]
    pub boost_profile: String,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub offload_exclusions: Vec<String>,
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
            boost_profile: default_profile(),
            language: default_language(),
            offload_exclusions: Vec::new(),
        }
    }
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: String,
    pub message: String,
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

pub fn check_github_updates(current_version: &str, is_en: bool) -> UpdateCheckResult {
    let script = format!(
        "$ProgressPreference='SilentlyContinue'; try {{ $r = Invoke-RestMethod -Uri 'https://api.github.com/repos/perlyer/ApexCore/releases/latest' -Headers @{{ 'User-Agent' = 'ApexCore/{}'; 'Accept' = 'application/vnd.github+json' }} -TimeoutSec 6; [PSCustomObject]@{{ ok=$true; tag=$r.tag_name; url=$r.html_url }} | ConvertTo-Json -Compress }} catch {{ $code = try {{ [int]$_.Exception.Response.StatusCode.value__ }} catch {{ 0 }}; [PSCustomObject]@{{ ok=$false; code=$code }} | ConvertTo-Json -Compress }}",
        current_version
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
        return UpdateCheckResult {
            current_version: current_version.to_string(),
            latest_version: None,
            update_available: false,
            release_url: GITHUB_RELEASES_URL.to_string(),
            message: if is_en {
                "Failed to launch update check".to_string()
            } else {
                "Не удалось запустить проверку обновлений".to_string()
            },
        };
    };

    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: serde_json::Value = match serde_json::from_str(stdout.trim()) {
        Ok(v) => v,
        Err(_) => {
            return UpdateCheckResult {
                current_version: current_version.to_string(),
                latest_version: None,
                update_available: false,
                release_url: GITHUB_RELEASES_URL.to_string(),
                message: if is_en {
                    "GitHub API unreachable — check your connection".to_string()
                } else {
                    "GitHub API недоступен — проверьте соединение".to_string()
                },
            };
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

    UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: None,
        update_available: false,
        release_url: GITHUB_RELEASES_URL.to_string(),
        message: msg,
    }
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
}
