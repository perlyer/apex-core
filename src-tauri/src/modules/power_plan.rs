use crate::modules::gpu_interrupts::RegistryActionOutcome;
use crate::modules::safety_vault::{
    decode_utf16le_nul, lock_or_recover, PowerSettingBackupEntry, SafetyVault,
};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use windows::core::GUID;
use windows::Win32::Foundation::{LocalFree, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, HLOCAL};
use windows::Win32::System::Power::{
    GetSystemPowerStatus, PowerDuplicateScheme, PowerEnumerate, PowerGetActiveScheme,
    PowerReadACValueIndex, PowerReadFriendlyName, PowerSetActiveScheme, PowerWriteACValueIndex,
    PowerWriteFriendlyName, ACCESS_SCHEME, SYSTEM_POWER_STATUS,
};

const GUID_ULTIMATE_PERFORMANCE_STR: &str = "e9a42b02-d5df-448d-aa00-03f14749eb61";
const GUID_HIGH_PERFORMANCE_STR: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

const GUID_ULTIMATE_PERFORMANCE: GUID = GUID::from_u128(0xe9a42b02_d5df_448d_aa00_03f14749eb61);
const GUID_HIGH_PERFORMANCE: GUID = GUID::from_u128(0x8c5e7fda_e8bf_4a96_9a85_a6e23a8c635c);

const SUB_USB: GUID = GUID::from_u128(0x2a737441_1930_4402_8d77_b2bebba308a3);
const SETTING_USB_SUSPEND: GUID = GUID::from_u128(0x48e6b7a6_50f5_4782_a5d4_53bb8f07e226);
const SUB_PCIE: GUID = GUID::from_u128(0x501a4d13_42af_4429_9fd1_a8218c268e20);
const SETTING_PCIE_ASPM: GUID = GUID::from_u128(0xee12f906_d277_404b_b6da_e5fa1a576df5);
const SUB_PROCESSOR: GUID = GUID::from_u128(0x54533251_82be_4824_96c1_47b60b740d00);
const SETTING_CPMINCORES: GUID = GUID::from_u128(0x0cc5b647_c1df_4637_891a_dec35c318583);

pub const SUB_USB_STR: &str = "2a737441-1930-4402-8d77-b2bebba308a3";
pub const SETTING_USB_SUSPEND_STR: &str = "48e6b7a6-50f5-4782-a5d4-53bb8f07e226";
pub const SUB_PCIE_STR: &str = "501a4d13-42af-4429-9fd1-a8218c268e20";
pub const SETTING_PCIE_ASPM_STR: &str = "ee12f906-d277-404b-b6da-e5fa1a576df5";
pub const SUB_PROCESSOR_STR: &str = "54533251-82be-4824-96c1-47b60b740d00";
pub const SETTING_CPMINCORES_STR: &str = "0cc5b647-c1df-4637-891a-dec35c318583";
pub const ACTIVE_POWER_SCHEME_BASELINE_ID: &str = "active_power_scheme";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct PowerSourceStatus {
    pub has_battery: bool,
    pub on_battery: bool,
    pub battery_percent: Option<u8>,
}

pub fn query_power_source_status() -> PowerSourceStatus {
    unsafe {
        let mut s = SYSTEM_POWER_STATUS::default();
        if GetSystemPowerStatus(&mut s).is_err() {
            return PowerSourceStatus::default();
        }
        // BatteryFlag 128 = no system battery, 255 = unknown
        let has_battery = s.BatteryFlag != 128 && s.BatteryFlag != 255;
        // ACLineStatus: 0 = Offline (battery), 1 = Online (AC), 255 = Unknown
        let on_battery = has_battery && s.ACLineStatus == 0;
        let battery_percent = if has_battery && s.BatteryLifePercent <= 100 {
            Some(s.BatteryLifePercent)
        } else {
            None
        };
        PowerSourceStatus {
            has_battery,
            on_battery,
            battery_percent,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BusPowerStatus {
    pub usb_selective_suspend_ac: Option<u32>,
    pub pcie_aspm_ac: Option<u32>,
    pub core_parking_min_cores_ac: Option<u32>,
    pub usb_optimal: bool,
    pub pcie_optimal: bool,
    pub core_parking_optimal: bool,
}

#[derive(Debug, Clone, Default)]
pub struct PowerPlanStatus {
    pub boost_applied: bool,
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
        let guid = get_active_scheme_guid()?;
        let name = read_scheme_friendly_name(&guid).unwrap_or_else(|| format_guid(&guid));
        Some((format_guid(&guid), name))
    }

    pub fn find_high_perf_scheme(&self, is_en: bool) -> Option<(String, String)> {
        let schemes = enumerate_power_schemes();
        if schemes.contains(&GUID_ULTIMATE_PERFORMANCE) {
            return Some((
                GUID_ULTIMATE_PERFORMANCE_STR.to_string(),
                if is_en {
                    "Ultimate Performance".to_string()
                } else {
                    "Максимальная производительность".to_string()
                },
            ));
        }
        if schemes.contains(&GUID_HIGH_PERFORMANCE) {
            return Some((
                GUID_HIGH_PERFORMANCE_STR.to_string(),
                if is_en {
                    "High Performance".to_string()
                } else {
                    "Высокая производительность".to_string()
                },
            ));
        }
        // Check if we previously created a tuned ApexCore scheme on Modern Standby (S0ix) systems
        for g in &schemes {
            if let Some(name) = read_scheme_friendly_name(g) {
                if name.to_ascii_lowercase().contains("apexcore") {
                    return Some((format_guid(g), name));
                }
            }
        }
        None
    }

    fn find_or_duplicate_boost_scheme(&self, source: &GUID, is_en: bool) -> Option<(GUID, String)> {
        if let Some((guid_str, label)) = self.find_high_perf_scheme(is_en) {
            if let Some(parsed) = parse_guid(&guid_str) {
                return Some((parsed, label));
            }
        }
        // Modern Standby (S0ix) fallback: duplicate active scheme and tune AC indices.
        unsafe {
            let mut dest_ptr: *mut GUID = std::ptr::null_mut();
            if PowerDuplicateScheme(None, source, &mut dest_ptr) == ERROR_SUCCESS
                && !dest_ptr.is_null()
            {
                let dest = *dest_ptr;
                let _ = LocalFree(HLOCAL(dest_ptr.cast()));
                let _ = PowerWriteACValueIndex(
                    None,
                    &dest,
                    Some(&SUB_PROCESSOR),
                    Some(&SETTING_CPMINCORES),
                    100,
                );
                let _ = PowerWriteACValueIndex(
                    None,
                    &dest,
                    Some(&SUB_PCIE),
                    Some(&SETTING_PCIE_ASPM),
                    0,
                );
                let _ = PowerWriteACValueIndex(
                    None,
                    &dest,
                    Some(&SUB_USB),
                    Some(&SETTING_USB_SUSPEND),
                    0,
                );
                let label = "ApexCore Performance";
                let _ = PowerWriteFriendlyName(None, &dest, None, None, &encode_utf16le_nul(label));
                let display_label = if is_en {
                    "ApexCore Performance (Tuned S0ix)".to_string()
                } else {
                    "ApexCore Производительность (S0ix)".to_string()
                };
                return Some((dest, display_label));
            }
        }
        None
    }

    fn engage_boost_inner(
        &self,
        safety: &SafetyVault,
        is_en: bool,
        permanent: bool,
    ) -> PowerPlanStatus {
        let dry_run = safety.is_dry_run();
        let Some(current_guid) = get_active_scheme_guid() else {
            return PowerPlanStatus {
                boost_applied: false,
                detail: if is_en {
                    "Failed to query PowerGetActiveScheme".to_string()
                } else {
                    "Не удалось опросить PowerGetActiveScheme".to_string()
                },
            };
        };

        let current_guid_str = format_guid(&current_guid);
        let current_name =
            read_scheme_friendly_name(&current_guid).unwrap_or_else(|| current_guid_str.clone());

        if current_guid == GUID_ULTIMATE_PERFORMANCE
            || current_guid == GUID_HIGH_PERFORMANCE
            || current_name.to_ascii_lowercase().contains("apexcore")
        {
            *lock_or_recover(&self.boost_applied) = true;
            return PowerPlanStatus {
                boost_applied: true,
                detail: if is_en {
                    format!("Active plan: {}", current_name)
                } else {
                    format!("Активна схема: {}", current_name)
                },
            };
        }

        let target_opt = if dry_run {
            self.find_high_perf_scheme(is_en)
                .and_then(|(g, lbl)| parse_guid(&g).map(|parsed| (parsed, lbl)))
        } else {
            self.find_or_duplicate_boost_scheme(&current_guid, is_en)
        };

        let Some((target_guid, target_label)) = target_opt else {
            return PowerPlanStatus {
                boost_applied: false,
                detail: if is_en {
                    format!("OS plan active ({})", current_name)
                } else {
                    format!("Активна схема ОС ({})", current_name)
                },
            };
        };
        let target_guid_str = format_guid(&target_guid);

        if dry_run {
            safety.record_log(
                "power",
                "Switch Power Plan (Dry-Run)",
                &format!("PowerSetActiveScheme({})", target_guid_str),
                true,
                true,
                format!("[SIMULATED] {} -> {}", current_name, target_label),
            );
            return PowerPlanStatus {
                boost_applied: false,
                detail: if is_en {
                    format!("Simulated: {}", target_label)
                } else {
                    format!("Симуляция: {}", target_label)
                },
            };
        }

        if permanent {
            let baseline_entry = PowerSettingBackupEntry {
                id: ACTIVE_POWER_SCHEME_BASELINE_ID.to_string(),
                scheme_guid: current_guid_str.clone(),
                subgroup_guid: String::new(),
                setting_guid: String::new(),
                original_ac_index: 0,
                captured_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
                description: format!("Original Active Power Scheme ({current_name})"),
            };
            if let Err(err) = safety.record_power_baseline(baseline_entry) {
                return PowerPlanStatus {
                    boost_applied: false,
                    detail: if is_en {
                        format!("Failed to backup power scheme baseline: {err}")
                    } else {
                        format!("Не удалось сохранить бэкап схемы питания: {err}")
                    },
                };
            }
        }

        let err = unsafe { PowerSetActiveScheme(None, Some(&target_guid)) };
        if err == ERROR_SUCCESS {
            if !permanent {
                let mut prev = lock_or_recover(&self.previous_guid);
                if prev.is_none() {
                    *prev = Some(current_guid_str.clone());
                }
            }
            *lock_or_recover(&self.boost_applied) = true;
            safety.record_log(
                "power",
                if permanent {
                    "Set High Performance Power Plan (Audit Fix)"
                } else {
                    "Engaged High Performance Power Plan"
                },
                &format!("PowerSetActiveScheme({})", target_guid_str),
                false,
                true,
                format!("{} -> {}", current_name, target_label),
            );
            PowerPlanStatus {
                boost_applied: true,
                detail: if is_en {
                    format!("Active: {}", target_label)
                } else {
                    format!("Активна: {}", target_label)
                },
            }
        } else {
            PowerPlanStatus {
                boost_applied: false,
                detail: if is_en {
                    format!("Kept OS plan ({})", current_name)
                } else {
                    format!("Оставлена схема ОС ({})", current_name)
                },
            }
        }
    }

    pub fn engage_boost(&self, safety: &SafetyVault, is_en: bool) -> PowerPlanStatus {
        self.engage_boost_inner(safety, is_en, false)
    }

    pub fn engage_boost_permanent(&self, safety: &SafetyVault, is_en: bool) -> PowerPlanStatus {
        self.engage_boost_inner(safety, is_en, true)
    }

    pub fn restore_previous(&self, safety: &SafetyVault, is_en: bool) -> PowerPlanStatus {
        // `previous_guid` is only populated after a real Live switch, so always restore
        // the OS scheme even if Dry-Run was toggled on afterward.
        let prev = lock_or_recover(&self.previous_guid).take();
        *lock_or_recover(&self.boost_applied) = false;

        if let Some(prev_guid_str) = prev {
            if let Some(prev_guid) = parse_guid(&prev_guid_str) {
                let _ = unsafe { PowerSetActiveScheme(None, Some(&prev_guid)) };
                safety.record_log(
                    "power",
                    "Restored Original Power Plan",
                    &format!("PowerSetActiveScheme({})", prev_guid_str),
                    false,
                    true,
                    "Restored original OS power plan".to_string(),
                );
            }
        }

        let (_, cur_name) = self.query_active_scheme().unwrap_or_else(|| {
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
            boost_applied: false,
            detail: if is_en {
                format!("Restored: {}", cur_name)
            } else {
                format!("Восстановлена: {}", cur_name)
            },
        }
    }

    pub fn restore_on_exit(&self) {
        let prev = lock_or_recover(&self.previous_guid).take();
        *lock_or_recover(&self.boost_applied) = false;
        if let Some(prev_guid_str) = prev {
            if let Some(prev_guid) = parse_guid(&prev_guid_str) {
                let _ = unsafe { PowerSetActiveScheme(None, Some(&prev_guid)) };
            }
        }
    }
}

impl Default for PowerPlanState {
    fn default() -> Self {
        Self::new()
    }
}

pub fn format_guid(g: &GUID) -> String {
    format!(
        "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        g.data1,
        g.data2,
        g.data3,
        g.data4[0],
        g.data4[1],
        g.data4[2],
        g.data4[3],
        g.data4[4],
        g.data4[5],
        g.data4[6],
        g.data4[7]
    )
}

pub fn parse_guid(s: &str) -> Option<GUID> {
    let clean = s.trim().trim_matches(|c| c == '{' || c == '}');
    if !clean.is_ascii() {
        return None;
    }
    let parts: Vec<&str> = clean.split('-').collect();
    if parts.len() != 5
        || parts[0].len() != 8
        || parts[1].len() != 4
        || parts[2].len() != 4
        || parts[3].len() != 4
        || parts[4].len() != 12
    {
        return None;
    }
    let data1 = u32::from_str_radix(parts[0], 16).ok()?;
    let data2 = u16::from_str_radix(parts[1], 16).ok()?;
    let data3 = u16::from_str_radix(parts[2], 16).ok()?;
    let mut data4 = [0u8; 8];
    data4[0] = u8::from_str_radix(&parts[3][0..2], 16).ok()?;
    data4[1] = u8::from_str_radix(&parts[3][2..4], 16).ok()?;
    for i in 0..6 {
        data4[2 + i] = u8::from_str_radix(&parts[4][i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(GUID {
        data1,
        data2,
        data3,
        data4,
    })
}

fn get_active_scheme_guid() -> Option<GUID> {
    unsafe {
        let mut ptr: *mut GUID = std::ptr::null_mut();
        if PowerGetActiveScheme(None, &mut ptr) == ERROR_SUCCESS && !ptr.is_null() {
            let guid = *ptr;
            let _ = LocalFree(HLOCAL(ptr.cast()));
            Some(guid)
        } else {
            None
        }
    }
}

fn enumerate_power_schemes() -> Vec<GUID> {
    let mut out = Vec::new();
    let mut index = 0u32;
    loop {
        let mut guid = GUID::zeroed();
        let mut size = std::mem::size_of::<GUID>() as u32;
        let err = unsafe {
            PowerEnumerate(
                None,
                None,
                None,
                ACCESS_SCHEME,
                index,
                Some((&mut guid as *mut GUID).cast()),
                &mut size,
            )
        };
        if err == ERROR_NO_MORE_ITEMS {
            break;
        }
        if err == ERROR_SUCCESS {
            out.push(guid);
        }
        index += 1;
        if index > 64 {
            break;
        }
    }
    out
}

fn encode_utf16le_nul(s: &str) -> Vec<u8> {
    let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
    for unit in s.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes.extend_from_slice(&0u16.to_le_bytes());
    bytes
}

fn read_scheme_friendly_name(scheme: &GUID) -> Option<String> {
    unsafe {
        let mut size = 0u32;
        let _ = PowerReadFriendlyName(None, Some(scheme), None, None, None, &mut size);
        if size < 2 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        if PowerReadFriendlyName(
            None,
            Some(scheme),
            None,
            None,
            Some(buf.as_mut_ptr()),
            &mut size,
        ) != ERROR_SUCCESS
        {
            return None;
        }
        let name = decode_utf16le_nul(&buf[..(size as usize).min(buf.len())])
            .trim()
            .to_string();
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }
}

fn read_power_ac_index(scheme: &GUID, subgroup: &GUID, setting: &GUID) -> Option<u32> {
    unsafe {
        let mut value = 0u32;
        if PowerReadACValueIndex(
            None,
            Some(scheme),
            Some(subgroup),
            Some(setting),
            &mut value,
        ) == ERROR_SUCCESS
        {
            Some(value)
        } else {
            None
        }
    }
}

pub fn read_active_power_ac_index(subgroup_guid: &str, setting_guid: &str) -> Option<u32> {
    let scheme = get_active_scheme_guid()?;
    let sub = parse_guid(subgroup_guid)?;
    let setting = parse_guid(setting_guid)?;
    read_power_ac_index(&scheme, &sub, &setting)
}

pub fn write_active_power_ac_index(
    subgroup_guid: &str,
    setting_guid: &str,
    index: u32,
    safety: &SafetyVault,
    label: &str,
) -> Result<(), String> {
    let sub = parse_guid(subgroup_guid)
        .ok_or_else(|| format!("Invalid power subgroup GUID: {subgroup_guid}"))?;
    let setting = parse_guid(setting_guid)
        .ok_or_else(|| format!("Invalid power setting GUID: {setting_guid}"))?;
    let _ = apply_power_ac_value(
        label,
        &sub,
        subgroup_guid,
        &setting,
        setting_guid,
        index,
        safety,
        format!("Re-applied power setting {label} -> {index}"),
        format!("[SIMULATED] Would re-apply power setting {label} -> {index}"),
    )?;
    Ok(())
}

pub fn query_bus_power_status() -> BusPowerStatus {
    let Some(scheme) = get_active_scheme_guid() else {
        return BusPowerStatus {
            usb_selective_suspend_ac: None,
            pcie_aspm_ac: None,
            core_parking_min_cores_ac: None,
            usb_optimal: false,
            pcie_optimal: false,
            core_parking_optimal: false,
        };
    };

    let usb_selective_suspend_ac = read_power_ac_index(&scheme, &SUB_USB, &SETTING_USB_SUSPEND);
    let pcie_aspm_ac = read_power_ac_index(&scheme, &SUB_PCIE, &SETTING_PCIE_ASPM);
    let core_parking_min_cores_ac =
        read_power_ac_index(&scheme, &SUB_PROCESSOR, &SETTING_CPMINCORES);

    BusPowerStatus {
        usb_selective_suspend_ac,
        pcie_aspm_ac,
        core_parking_min_cores_ac,
        usb_optimal: usb_selective_suspend_ac == Some(0),
        pcie_optimal: pcie_aspm_ac == Some(0),
        core_parking_optimal: core_parking_min_cores_ac == Some(100),
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_power_ac_value(
    module_label: &str,
    sub_guid: &GUID,
    sub_str: &str,
    setting_guid: &GUID,
    setting_str: &str,
    index: u32,
    safety: &SafetyVault,
    success_msg: String,
    sim_msg: String,
) -> Result<RegistryActionOutcome, String> {
    let dry_run = safety.is_dry_run();
    let api_label = format!(
        "PowerWriteACValueIndex(SCHEME_CURRENT, {}, {}, {})",
        sub_str, setting_str, index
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

    let scheme = get_active_scheme_guid()
        .ok_or_else(|| "Failed to query active Windows power scheme.".to_string())?;
    let scheme_str = format_guid(&scheme);

    if let Some(orig) = read_power_ac_index(&scheme, sub_guid, setting_guid) {
        let entry = PowerSettingBackupEntry {
            id: format!("{}\\{}\\{}", scheme_str, sub_str, setting_str),
            scheme_guid: scheme_str,
            subgroup_guid: sub_str.to_string(),
            setting_guid: setting_str.to_string(),
            original_ac_index: orig,
            captured_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
            description: module_label.to_string(),
        };
        safety.record_power_baseline(entry)?;
    }

    let write_err =
        unsafe { PowerWriteACValueIndex(None, &scheme, Some(sub_guid), Some(setting_guid), index) };
    if write_err != ERROR_SUCCESS {
        let err = format!(
            "PowerWriteACValueIndex failed (WIN32_ERROR {}). Administrator rights may be required.",
            write_err.0
        );
        safety.record_log("power", module_label, &api_label, false, false, err.clone());
        return Err(err);
    }

    let _ = unsafe { PowerSetActiveScheme(None, Some(&scheme)) };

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

pub fn restore_power_baseline(safety: &SafetyVault) -> (usize, usize, Vec<String>) {
    let entries = safety.get_power_baseline();
    if entries.is_empty() {
        return (0, 0, Vec::new());
    }
    let dry_run = safety.is_dry_run();
    let mut restored = 0usize;
    let mut failed = 0usize;
    let mut messages = Vec::new();
    let active = get_active_scheme_guid();
    let mut final_active_scheme = active;

    for entry in &entries {
        if entry.id == ACTIVE_POWER_SCHEME_BASELINE_ID {
            if dry_run {
                restored += 1;
                messages.push(format!(
                    "[SIMULATED] Restore {} -> {}",
                    entry.description, entry.scheme_guid
                ));
                continue;
            }
            let Some(orig_scheme) = parse_guid(&entry.scheme_guid) else {
                failed += 1;
                messages.push(format!("FAILED invalid scheme GUID in {}", entry.id));
                continue;
            };
            let err = unsafe { PowerSetActiveScheme(None, Some(&orig_scheme)) };
            if err == ERROR_SUCCESS {
                restored += 1;
                final_active_scheme = Some(orig_scheme);
                messages.push(format!(
                    "Restored {} -> {}",
                    entry.description, entry.scheme_guid
                ));
            } else {
                failed += 1;
                messages.push(format!(
                    "FAILED restoring {} (WIN32_ERROR {})",
                    entry.description, err.0
                ));
            }
            continue;
        }

        if dry_run {
            restored += 1;
            messages.push(format!(
                "[SIMULATED] Restore power setting {} -> {}",
                entry.description, entry.original_ac_index
            ));
            continue;
        }
        let (Some(scheme), Some(sub), Some(setting)) = (
            parse_guid(&entry.scheme_guid),
            parse_guid(&entry.subgroup_guid),
            parse_guid(&entry.setting_guid),
        ) else {
            failed += 1;
            messages.push(format!("FAILED invalid GUID in {}", entry.id));
            continue;
        };

        let err = unsafe {
            PowerWriteACValueIndex(
                None,
                &scheme,
                Some(&sub),
                Some(&setting),
                entry.original_ac_index,
            )
        };
        if err == ERROR_SUCCESS {
            restored += 1;
            messages.push(format!(
                "Restored power setting {} -> {}",
                entry.description, entry.original_ac_index
            ));
        } else {
            failed += 1;
            messages.push(format!(
                "FAILED restoring {} (WIN32_ERROR {})",
                entry.description, err.0
            ));
        }
    }

    if !dry_run {
        if let Some(scheme) = final_active_scheme {
            let _ = unsafe { PowerSetActiveScheme(None, Some(&scheme)) };
        }
        if failed == 0 {
            let _ = safety.clear_power_baseline();
        }
    }

    (restored, failed, messages)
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
    apply_power_ac_value(
        if disable {
            "Disable USB Selective Suspend"
        } else {
            "Enable USB Selective Suspend"
        },
        &SUB_USB,
        SUB_USB_STR,
        &SETTING_USB_SUSPEND,
        SETTING_USB_SUSPEND_STR,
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
    apply_power_ac_value(
        if disable_aspm {
            "Disable PCIe ASPM"
        } else {
            "Enable PCIe ASPM (Moderate)"
        },
        &SUB_PCIE,
        SUB_PCIE_STR,
        &SETTING_PCIE_ASPM,
        SETTING_PCIE_ASPM_STR,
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
    apply_power_ac_value(
        if disable_parking {
            "Disable CPU Core Parking (100%)"
        } else {
            "Restore CPU Core Parking (10%)"
        },
        &SUB_PROCESSOR,
        SUB_PROCESSOR_STR,
        &SETTING_CPMINCORES,
        SETTING_CPMINCORES_STR,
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
    fn guid_roundtrip_works() {
        let formatted = format_guid(&GUID_HIGH_PERFORMANCE);
        assert_eq!(formatted, GUID_HIGH_PERFORMANCE_STR);
        let parsed = parse_guid(&formatted).expect("should parse valid guid");
        assert_eq!(parsed, GUID_HIGH_PERFORMANCE);
        assert!(parse_guid("not-a-guid").is_none());
        // Multi-byte UTF-8 with matching 8-4-4-4-12 byte lengths must return None without panicking
        assert!(parse_guid("12345678-1234-1234-a€-123456789012").is_none());
        assert!(parse_guid("12345678-1234-1234-1234-a€123456789").is_none());
    }

    #[test]
    fn active_power_scheme_baseline_entry_roundtrips_and_simulates_revert() {
        let dir = std::env::temp_dir().join(format!(
            "apexcore_pwr_base_{}",
            Local::now().format("%Y%m%d%H%M%S%f")
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let safety = SafetyVault::with_base_dir(dir.clone());
        let entry = PowerSettingBackupEntry {
            id: ACTIVE_POWER_SCHEME_BASELINE_ID.to_string(),
            scheme_guid: GUID_HIGH_PERFORMANCE_STR.to_string(),
            subgroup_guid: String::new(),
            setting_guid: String::new(),
            original_ac_index: 0,
            captured_at: "2026-12-30 12:00:00".to_string(),
            description: "Original Active Power Scheme (Balanced)".to_string(),
        };
        safety
            .record_power_baseline(entry.clone())
            .expect("record power scheme baseline");
        let loaded = safety.get_power_baseline();
        assert_eq!(loaded, vec![entry]);

        safety.set_dry_run(true);
        let (restored, failed, msgs) = restore_power_baseline(&safety);
        assert_eq!(restored, 1);
        assert_eq!(failed, 0);
        assert!(msgs
            .iter()
            .any(|m| m.contains(GUID_HIGH_PERFORMANCE_STR) && m.contains("SIMULATED")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn encode_utf16le_nul_works() {
        let bytes = encode_utf16le_nul("Apex");
        assert_eq!(bytes, vec![b'A', 0, b'p', 0, b'e', 0, b'x', 0, 0, 0]);
    }

    #[test]
    fn live_power_source_and_bus_power_query() {
        let ps = query_power_source_status();
        let bp = query_bus_power_status();
        let active = PowerPlanState::new().query_active_scheme();
        println!(
            "PowerSource: has_battery={} on_battery={} pct={:?}",
            ps.has_battery, ps.on_battery, ps.battery_percent
        );
        println!(
            "BusPower: usb_ac={:?}(opt={}) pcie_ac={:?}(opt={}) parking_ac={:?}(opt={})",
            bp.usb_selective_suspend_ac,
            bp.usb_optimal,
            bp.pcie_aspm_ac,
            bp.pcie_optimal,
            bp.core_parking_min_cores_ac,
            bp.core_parking_optimal
        );
        println!("ActivePowerScheme: {:?}", active);
        assert!(active.is_some(), "Expected an active Windows power scheme");
    }
}
