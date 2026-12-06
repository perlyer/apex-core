use crate::modules::gpu_interrupts::RegistryActionOutcome;
use crate::modules::safety_vault::SafetyVault;
use serde::{Deserialize, Serialize};
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::Mutex;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const GUID_ULTIMATE_PERFORMANCE: &str = "e9a42b02-d5df-448d-aa00-03f14749eb61";
const GUID_HIGH_PERFORMANCE: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";
const SUB_USB: &str = "2a737441-1930-4402-8d77-b2bebba308a3";
const SETTING_USB_SUSPEND: &str = "48e6b7a6-50f5-4782-a5d4-53bb8f07e226";
const SUB_PCIE: &str = "501a4d13-42af-4429-9fd1-a8218c268e20";
const SETTING_PCIE_ASPM: &str = "ee12f906-d277-404b-b6da-e5fa1a576df5";
const SUB_PROCESSOR: &str = "54533251-82be-4824-96c1-47b60b740d00";
const SETTING_CPMINCORES: &str = "0cc5b647-c1df-4637-891a-dec35c318583";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BusPowerStatus {
    pub usb_selective_suspend_ac: Option<u32>,
    pub pcie_aspm_ac: Option<u32>,
    pub core_parking_min_cores_ac: Option<u32>,
    pub usb_optimal: bool,
    pub pcie_optimal: bool,
    pub core_parking_optimal: bool,
}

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

pub fn parse_powercfg_ac_index(output: &str) -> Option<u32> {
    let mut vals = Vec::new();
    for line in output.lines() {
        for token in line.split_whitespace() {
            let clean = token.trim_matches(|c: char| !c.is_ascii_alphanumeric());
            if let Some(hex) = clean
                .strip_prefix("0x")
                .or_else(|| clean.strip_prefix("0X"))
            {
                if !hex.is_empty() && hex.len() <= 8 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    if let Ok(val) = u32::from_str_radix(hex, 16) {
                        vals.push(val);
                    }
                }
            }
        }
    }
    // In `powercfg /qh`, the final two hex tokens on both enum and range settings are AC and DC indices.
    if vals.len() >= 2 {
        Some(vals[vals.len() - 2])
    } else {
        vals.first().copied()
    }
}

fn query_power_setting_ac(sub_guid: &str, setting_guid: &str) -> Option<u32> {
    let out = Command::new("powercfg.exe")
        .args(["/qh", "SCHEME_CURRENT", sub_guid, setting_guid])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    parse_powercfg_ac_index(&text)
}

pub fn query_bus_power_status() -> BusPowerStatus {
    let usb_selective_suspend_ac = query_power_setting_ac(SUB_USB, SETTING_USB_SUSPEND);
    let pcie_aspm_ac = query_power_setting_ac(SUB_PCIE, SETTING_PCIE_ASPM);
    let core_parking_min_cores_ac = query_power_setting_ac(SUB_PROCESSOR, SETTING_CPMINCORES);
    BusPowerStatus {
        usb_selective_suspend_ac,
        pcie_aspm_ac,
        core_parking_min_cores_ac,
        usb_optimal: usb_selective_suspend_ac == Some(0),
        pcie_optimal: pcie_aspm_ac == Some(0),
        core_parking_optimal: core_parking_min_cores_ac == Some(100),
    }
}

fn apply_powercfg_ac_value(
    module_label: &str,
    sub_guid: &str,
    setting_guid: &str,
    index: u32,
    safety: &SafetyVault,
    success_msg: String,
    sim_msg: String,
) -> Result<RegistryActionOutcome, String> {
    let dry_run = safety.is_dry_run();
    let idx_str = index.to_string();
    let api_label = format!(
        "powercfg /setacvalueindex SCHEME_CURRENT {} {} {}",
        sub_guid, setting_guid, idx_str
    );

    if dry_run {
        safety.record_log(
            "power",
            module_label,
            &api_label,
            true,
            true,
            sim_msg.clone(),
        );
        return Ok(RegistryActionOutcome {
            dry_run: true,
            reboot_required: false,
            message: sim_msg,
        });
    }

    let status = Command::new("powercfg.exe")
        .args([
            "/setacvalueindex",
            "SCHEME_CURRENT",
            sub_guid,
            setting_guid,
            &idx_str,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map_err(|e| format!("Failed to invoke powercfg.exe: {e}"))?;

    if !status.success() {
        let err = format!(
            "powercfg /setacvalueindex failed (code {:?}). Administrator rights may be required.",
            status.code()
        );
        safety.record_log("power", module_label, &api_label, false, false, err.clone());
        return Err(err);
    }

    let _ = Command::new("powercfg.exe")
        .args(["/setactive", "SCHEME_CURRENT"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    safety.record_log(
        "power",
        module_label,
        &api_label,
        false,
        true,
        success_msg.clone(),
    );
    Ok(RegistryActionOutcome {
        dry_run: false,
        reboot_required: false,
        message: success_msg,
    })
}

pub fn set_usb_selective_suspend(
    disable: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    let index = if disable { 0 } else { 1 };
    let sim = if disable {
        "[SIMULATED] Would disable USB Selective Suspend on active AC power scheme."
    } else {
        "[SIMULATED] Would enable USB Selective Suspend on active AC power scheme."
    };
    let ok = if disable {
        "USB Selective Suspend disabled on active AC power scheme (immediate)."
    } else {
        "USB Selective Suspend re-enabled on active AC power scheme."
    };
    apply_powercfg_ac_value(
        if disable {
            "Disable USB Selective Suspend"
        } else {
            "Enable USB Selective Suspend"
        },
        SUB_USB,
        SETTING_USB_SUSPEND,
        index,
        safety,
        ok.to_string(),
        sim.to_string(),
    )
}

pub fn set_pcie_aspm(
    disable_aspm: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    let index = if disable_aspm { 0 } else { 1 };
    let sim = if disable_aspm {
        "[SIMULATED] Would turn OFF PCIe Link State Power Management (ASPM) on AC power."
    } else {
        "[SIMULATED] Would set PCIe ASPM to Moderate Power Savings on AC power."
    };
    let ok = if disable_aspm {
        "PCIe ASPM turned OFF on active AC power scheme (immediate)."
    } else {
        "PCIe ASPM set to Moderate Power Savings."
    };
    apply_powercfg_ac_value(
        if disable_aspm {
            "Disable PCIe ASPM"
        } else {
            "Enable PCIe ASPM (Moderate)"
        },
        SUB_PCIE,
        SETTING_PCIE_ASPM,
        index,
        safety,
        ok.to_string(),
        sim.to_string(),
    )
}

pub fn set_core_parking_disabled(
    disable_parking: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    let index = if disable_parking { 100 } else { 10 };
    let sim = if disable_parking {
        "[SIMULATED] Would set CPU Core Parking Minimum Cores (CPMINCORES) to 100% on AC power."
    } else {
        "[SIMULATED] Would restore CPU Core Parking Minimum Cores (CPMINCORES) to 10% on AC power."
    };
    let ok = if disable_parking {
        "Disabled CPU Core Parking (CPMINCORES = 100%) on active AC power scheme (immediate)."
    } else {
        "Restored Windows default CPU Core Parking (CPMINCORES = 10%) on active AC power scheme."
    };
    apply_powercfg_ac_value(
        if disable_parking {
            "Disable CPU Core Parking (100%)"
        } else {
            "Restore CPU Core Parking (10%)"
        },
        SUB_PROCESSOR,
        SETTING_CPMINCORES,
        index,
        safety,
        ok.to_string(),
        sim.to_string(),
    )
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

    #[test]
    fn parses_powercfg_ac_index_locale_independently() {
        let ru_out = "\
GUID схемы питания: efca0581-b76c-4218-87e5-fab31627998c (Максимальная производительность)\n\
    Текущий индекс настройки питания от сети: 0x00000001\n\
    Текущий индекс настройки питания от батарей: 0x00000000\n";
        assert_eq!(parse_powercfg_ac_index(ru_out), Some(1));

        let en_out = "\
Power Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c (High performance)\n\
    Current AC Power Setting Index: 0x00000000\n\
    Current DC Power Setting Index: 0x00000002\n";
        assert_eq!(parse_powercfg_ac_index(en_out), Some(0));

        let cpm_ru_out = "\
GUID схемы питания: efca0581-b76c-4218-87e5-fab31627998c (Максимальная производительность)\n\
  GUID подгруппы: 54533251-82be-4824-96c1-47b60b740d00\n\
    GUID настройки питания: 0cc5b647-c1df-4637-891a-dec35c318583\n\
      Минимальная возможная настройка: 0x00000000\n\
      Максимальная возможная настройка: 0x00000064\n\
      Инкремент возможных настроек: 0x00000001\n\
    Текущий индекс настройки питания от сети: 0x00000064\n\
    Текущий индекс настройки питания от батарей: 0x0000000a\n";
        assert_eq!(parse_powercfg_ac_index(cpm_ru_out), Some(100));
    }
}
