use crate::modules::safety_vault::SafetyVault;
use serde::{Deserialize, Serialize};
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::Mutex;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const GUID_ULTIMATE_PERFORMANCE: &str = "e9a42b02-d5df-448d-aa00-03f14749eb61";
const GUID_HIGH_PERFORMANCE: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PowerPlanStatus {
    pub current_guid: String,
    pub current_name: String,
    pub boost_applied: bool,
    pub previous_guid: Option<String>,
    pub detail: String,
}

pub struct PowerPlanState {
    previous_guid: Mutex<Option<String>>,
    boost_applied: Mutex<bool>,
}

impl PowerPlanState {
    pub fn new() -> Self {
        Self {
            previous_guid: Mutex::new(None),
            boost_applied: Mutex::new(false),
        }
    }

    pub fn query_active_scheme(&self) -> Option<(String, String)> {
        let out = Command::new("powercfg.exe")
            .args(["/getactivescheme"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        parse_powercfg_line(&text)
    }

    pub fn find_high_perf_scheme(&self, is_en: bool) -> Option<(String, String)> {
        let out = Command::new("powercfg.exe")
            .args(["/list"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let schemes: Vec<(String, String)> = text.lines().filter_map(parse_powercfg_line).collect();

        if let Some(u) = schemes
            .iter()
            .find(|(g, _)| g.eq_ignore_ascii_case(GUID_ULTIMATE_PERFORMANCE))
        {
            return Some((
                u.0.clone(),
                if is_en {
                    "Ultimate Performance".to_string()
                } else {
                    "Максимальная производительность".to_string()
                },
            ));
        }
        if let Some(h) = schemes
            .iter()
            .find(|(g, _)| g.eq_ignore_ascii_case(GUID_HIGH_PERFORMANCE))
        {
            return Some((
                h.0.clone(),
                if is_en {
                    "High Performance".to_string()
                } else {
                    "Высокая производительность".to_string()
                },
            ));
        }
        None
    }

    pub fn engage_boost(&self, safety: &SafetyVault, is_en: bool) -> PowerPlanStatus {
        let dry_run = safety.is_dry_run();
        let Some((current_guid, current_name)) = self.query_active_scheme() else {
            return PowerPlanStatus {
                current_guid: String::new(),
                current_name: if is_en {
                    "Unknown".to_string()
                } else {
                    "Не определена".to_string()
                },
                boost_applied: false,
                previous_guid: None,
                detail: if is_en {
                    "Failed to query powercfg".to_string()
                } else {
                    "Не удалось опросить powercfg".to_string()
                },
            };
        };

        if current_guid.eq_ignore_ascii_case(GUID_ULTIMATE_PERFORMANCE)
            || current_guid.eq_ignore_ascii_case(GUID_HIGH_PERFORMANCE)
        {
            *self.boost_applied.lock().expect("power boost mutex") = true;
            return PowerPlanStatus {
                current_guid,
                current_name: current_name.clone(),
                boost_applied: true,
                previous_guid: self.previous_guid.lock().expect("prev_guid mutex").clone(),
                detail: if is_en {
                    format!("Active plan: {}", current_name)
                } else {
                    format!("Активна схема: {}", current_name)
                },
            };
        }

        let Some((target_guid, target_label)) = self.find_high_perf_scheme(is_en) else {
            return PowerPlanStatus {
                current_guid,
                current_name: current_name.clone(),
                boost_applied: false,
                previous_guid: None,
                detail: if is_en {
                    format!("OS plan active ({})", current_name)
                } else {
                    format!("Активна схема ОС ({})", current_name)
                },
            };
        };

        if dry_run {
            safety.record_log(
                "power",
                "Switch Power Plan (Dry-Run)",
                &format!("powercfg /setactive {}", target_guid),
                true,
                true,
                format!("[SIMULATED] {} -> {}", current_name, target_label),
            );
            return PowerPlanStatus {
                current_guid: target_guid,
                current_name: target_label.clone(),
                boost_applied: false,
                previous_guid: Some(current_guid),
                detail: if is_en {
                    format!("Simulated: {}", target_label)
                } else {
                    format!("Симуляция: {}", target_label)
                },
            };
        }

        {
            let mut prev = self.previous_guid.lock().expect("prev_guid mutex");
            if prev.is_none() {
                *prev = Some(current_guid.clone());
            }
        }

        let status = Command::new("powercfg.exe")
            .args(["/setactive", &target_guid])
            .creation_flags(CREATE_NO_WINDOW)
            .status();

        match status {
            Ok(s) if s.success() => {
                *self.boost_applied.lock().expect("power boost mutex") = true;
                safety.record_log(
                    "power",
                    "Engaged High Performance Power Plan",
                    &format!("powercfg /setactive {}", target_guid),
                    false,
                    true,
                    format!("{} -> {}", current_name, target_label),
                );
                PowerPlanStatus {
                    current_guid: target_guid,
                    current_name: target_label.clone(),
                    boost_applied: true,
                    previous_guid: Some(current_guid),
                    detail: if is_en {
                        format!("Active: {}", target_label)
                    } else {
                        format!("Активна: {}", target_label)
                    },
                }
            }
            _ => PowerPlanStatus {
                current_guid,
                current_name: current_name.clone(),
                boost_applied: false,
                previous_guid: None,
                detail: if is_en {
                    format!("Kept OS plan ({})", current_name)
                } else {
                    format!("Оставлена схема ОС ({})", current_name)
                },
            },
        }
    }

    pub fn restore_previous(&self, safety: &SafetyVault, is_en: bool) -> PowerPlanStatus {
        let prev = self.previous_guid.lock().expect("prev_guid mutex").take();
        *self.boost_applied.lock().expect("power boost mutex") = false;

        if let Some(prev_guid) = prev {
            if !safety.is_dry_run() {
                let _ = Command::new("powercfg.exe")
                    .args(["/setactive", &prev_guid])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status();
                safety.record_log(
                    "power",
                    "Restored Original Power Plan",
                    &format!("powercfg /setactive {}", prev_guid),
                    false,
                    true,
                    "Restored original OS power plan".to_string(),
                );
            }
        }

        let (cur_guid, cur_name) = self.query_active_scheme().unwrap_or_else(|| {
            (
                String::new(),
                if is_en {
                    "OS Default".to_string()
                } else {
                    "Стандарт ОС".to_string()
                },
            )
        });
        PowerPlanStatus {
            current_guid: cur_guid,
            current_name: cur_name.clone(),
            boost_applied: false,
            previous_guid: None,
            detail: if is_en {
                format!("Restored: {}", cur_name)
            } else {
                format!("Восстановлена: {}", cur_name)
            },
        }
    }

    pub fn restore_on_exit(&self) {
        let prev = self.previous_guid.lock().expect("prev_guid mutex").take();
        *self.boost_applied.lock().expect("power boost mutex") = false;
        if let Some(prev_guid) = prev {
            let _ = Command::new("powercfg.exe")
                .args(["/setactive", &prev_guid])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    }
}

impl Default for PowerPlanState {
    fn default() -> Self {
        Self::new()
    }
}

fn is_guid_str(s: &str) -> bool {
    if s.len() != 36 {
        return false;
    }
    let bytes = s.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

pub fn parse_powercfg_line(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mut found_guid = None;
    for token in trimmed.split_whitespace() {
        let clean = token.trim_matches(|c: char| !c.is_ascii_hexdigit() && c != '-');
        if is_guid_str(clean) {
            found_guid = Some(clean.to_lowercase());
            break;
        }
    }
    let guid = found_guid?;

    let name = if let (Some(open), Some(close)) = (trimmed.find('('), trimmed.rfind(')')) {
        if close > open + 1 {
            trimmed[open + 1..close].trim().to_string()
        } else {
            guid.clone()
        }
    } else {
        guid.clone()
    };

    Some((guid, name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_powercfg_guid_locale_independently() {
        let ru_line =
            "GUID схемы питания: 381b4222-f694-41f0-9685-ff5bb260df2e  (Сбалансированная)";
        assert_eq!(
            parse_powercfg_line(ru_line),
            Some((
                "381b4222-f694-41f0-9685-ff5bb260df2e".to_string(),
                "Сбалансированная".to_string()
            ))
        );

        let en_line =
            "Power Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (High performance) *";
        assert_eq!(
            parse_powercfg_line(en_line),
            Some((
                "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c".to_string(),
                "High performance".to_string()
            ))
        );

        assert_eq!(
            parse_powercfg_line("Существующие схемы питания (* активна)"),
            None
        );
    }
}
