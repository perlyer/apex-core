use crate::modules::gpu_interrupts::RegistryActionOutcome;
use crate::modules::safety_vault::{
    read_registry_value_raw, to_wide_null, RegistryHive, RegistryValueData, SafetyVault,
};
use serde::{Deserialize, Serialize};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
    REG_SZ,
};

pub const NIC_CLASS_ROOT: &str =
    "SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e972-e325-11ce-bfc1-08002be10318}";
pub const MMCSS_PROFILE_SUBKEY: &str =
    "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile";
pub const MMCSS_GAMES_SUBKEY: &str =
    "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games";

const ALLOWED_NIC_PARAMS: &[&str] = &[
    "*InterruptModeration",
    "*EEE",
    "EEE",
    "AdvancedEEE",
    "EnableGreenEthernet",
    "*GreenEthernet",
    "PowerSavingMode",
    "*FlowControl",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NicParamOption {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NicParamInfo {
    pub key_name: String,
    pub label_en: String,
    pub label_ru: String,
    pub description_en: String,
    pub description_ru: String,
    pub current_value: String,
    pub recommended_value: String,
    pub is_optimal: bool,
    pub options: Vec<NicParamOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkAdapterInfo {
    pub index_key: String,
    pub registry_subkey: String,
    pub name: String,
    pub component_id: String,
    pub net_cfg_instance_id: String,
    pub params: Vec<NicParamInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MmcssStatus {
    pub network_throttling_index: Option<u32>,
    pub system_responsiveness: Option<u32>,
    pub gpu_priority: Option<u32>,
    pub game_priority: Option<u32>,
    pub scheduling_category: Option<String>,
    pub is_optimal: bool,
}

struct NicParamSpec {
    key_name: &'static str,
    recommended_value: &'static str,
    label_en: &'static str,
    label_ru: &'static str,
    description_en: &'static str,
    description_ru: &'static str,
}

const NIC_PARAM_SPECS: &[NicParamSpec] = &[
    NicParamSpec {
        key_name: "*InterruptModeration",
        recommended_value: "0",
        label_en: "Interrupt Moderation",
        label_ru: "Модерация прерываний",
        description_en: "Disables NIC interrupt batching so incoming game packets trigger CPU interrupts immediately.",
        description_ru: "Отключает буферизацию прерываний сетевой карты для минимальной задержки пакетов.",
    },
    NicParamSpec {
        key_name: "*EEE",
        recommended_value: "0",
        label_en: "Energy-Efficient Ethernet (EEE)",
        label_ru: "Энергоэффективный Ethernet (EEE)",
        description_en: "Prevents PHY link sleep states that cause micro-stutters and packet latency spikes.",
        description_ru: "Отключает энергосберегающий сон PHY-линка, вызывающий микро-лаги и скачки пинга.",
    },
    NicParamSpec {
        key_name: "EEE",
        recommended_value: "0",
        label_en: "Energy-Efficient Ethernet (EEE)",
        label_ru: "Энергоэффективный Ethernet (EEE)",
        description_en: "Prevents PHY link sleep states that cause micro-stutters and packet latency spikes.",
        description_ru: "Отключает энергосберегающий сон PHY-линка, вызывающий микро-лаги и скачки пинга.",
    },
    NicParamSpec {
        key_name: "AdvancedEEE",
        recommended_value: "0",
        label_en: "Advanced EEE",
        label_ru: "Расширенный EEE",
        description_en: "Disables vendor extended EEE power-gating between traffic bursts.",
        description_ru: "Отключает расширенное энергосбережение EEE между сериями пакетов.",
    },
    NicParamSpec {
        key_name: "EnableGreenEthernet",
        recommended_value: "0",
        label_en: "Green Ethernet",
        label_ru: "Green Ethernet",
        description_en: "Keeps full transceiver TX/RX power regardless of cable length or idle gaps.",
        description_ru: "Удерживает полную мощность приёмопередатчика без урезания питания.",
    },
    NicParamSpec {
        key_name: "*GreenEthernet",
        recommended_value: "0",
        label_en: "Green Ethernet",
        label_ru: "Green Ethernet",
        description_en: "Keeps full transceiver TX/RX power regardless of cable length or idle gaps.",
        description_ru: "Удерживает полную мощность приёмопередатчика без урезания питания.",
    },
    NicParamSpec {
        key_name: "PowerSavingMode",
        recommended_value: "0",
        label_en: "Power Saving Mode",
        label_ru: "Режим энергосбережения",
        description_en: "Stops the adapter from downclocking or gating PHY clocks during light traffic.",
        description_ru: "Запрещает адаптеру снижать частоты PHY во время низкого сетевого трафика.",
    },
    NicParamSpec {
        key_name: "*FlowControl",
        recommended_value: "0",
        label_en: "Flow Control",
        label_ru: "Управление потоком",
        description_en: "Disables IEEE 802.3x PAUSE frames so real-time game packets are never stalled.",
        description_ru: "Отключает паузы IEEE 802.3x, чтобы пакеты игры не задерживались в очереди.",
    },
];

pub fn validate_nic_subkey(subkey: &str) -> Result<(), String> {
    let prefix = format!("{}\\", NIC_CLASS_ROOT);
    let Some(suffix) = subkey.strip_prefix(&prefix) else {
        return Err(format!("Invalid NIC registry subkey prefix: {subkey}"));
    };
    if suffix.len() != 4 || !suffix.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("Invalid NIC adapter index subkey: {suffix}"));
    }
    Ok(())
}

pub fn validate_nic_param_name(param_name: &str) -> Result<(), String> {
    if ALLOWED_NIC_PARAMS.contains(&param_name) {
        Ok(())
    } else {
        Err(format!(
            "Unsupported or non-whitelisted NIC parameter: {param_name}"
        ))
    }
}

pub fn validate_nic_param_value(value: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 16 || !value.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(format!("Invalid NIC parameter value: {value}"));
    }
    Ok(())
}

fn is_virtual_component_id(component_id: &str) -> bool {
    let lower = component_id.trim().to_ascii_lowercase();
    lower.starts_with("ms_") || lower.starts_with("root\\") || lower.starts_with("swd\\")
}

pub fn scan_network_adapters() -> Result<Vec<NetworkAdapterInfo>, String> {
    let subkeys = enumerate_subkeys(HKEY_LOCAL_MACHINE, NIC_CLASS_ROOT)?;
    let mut adapters = Vec::new();

    for index_key in subkeys {
        if index_key.len() != 4 || !index_key.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let registry_subkey = format!("{}\\{}", NIC_CLASS_ROOT, index_key);

        let Some(name) = read_reg_string(&registry_subkey, "DriverDesc")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let characteristics = read_reg_u32(&registry_subkey, "Characteristics").unwrap_or(0);
        // NCF_PHYSICAL (0x4) filters out software loopbacks, WAN miniports, and virtual bridges.
        if (characteristics & 0x4) == 0 {
            continue;
        }

        let component_id = read_reg_string(&registry_subkey, "ComponentId")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if is_virtual_component_id(&component_id) {
            continue;
        }

        let net_cfg_instance_id = read_reg_string(&registry_subkey, "NetCfgInstanceId")
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        let mut params = Vec::new();
        let mut has_eee = false;
        let mut has_green = false;

        for spec in NIC_PARAM_SPECS {
            if spec.key_name == "EEE" && has_eee {
                continue;
            }
            if spec.key_name == "*GreenEthernet" && has_green {
                continue;
            }

            let param_ndi_key = format!("{}\\Ndi\\params\\{}", registry_subkey, spec.key_name);
            if !registry_key_exists(&param_ndi_key) {
                continue;
            }

            if spec.key_name == "*EEE" || spec.key_name == "EEE" {
                has_eee = true;
            }
            if spec.key_name == "EnableGreenEthernet" || spec.key_name == "*GreenEthernet" {
                has_green = true;
            }

            let enum_subkey = format!("{}\\enum", param_ndi_key);
            let mut options = read_enum_options(&enum_subkey);
            if options.is_empty() {
                options = vec![
                    NicParamOption {
                        value: "0".to_string(),
                        label: "Disabled (0)".to_string(),
                    },
                    NicParamOption {
                        value: "1".to_string(),
                        label: "Enabled (1)".to_string(),
                    },
                ];
            }

            let current_value = read_reg_string(&registry_subkey, spec.key_name)
                .or_else(|| read_reg_string(&param_ndi_key, "default"))
                .map(|s| s.trim().to_string())
                .unwrap_or_default();

            let is_optimal = current_value == spec.recommended_value;

            params.push(NicParamInfo {
                key_name: spec.key_name.to_string(),
                label_en: spec.label_en.to_string(),
                label_ru: spec.label_ru.to_string(),
                description_en: spec.description_en.to_string(),
                description_ru: spec.description_ru.to_string(),
                current_value,
                recommended_value: spec.recommended_value.to_string(),
                is_optimal,
                options,
            });
        }

        adapters.push(NetworkAdapterInfo {
            index_key,
            registry_subkey,
            name,
            component_id,
            net_cfg_instance_id,
            params,
        });
    }

    adapters.sort_by(|a, b| {
        b.params
            .is_empty()
            .cmp(&a.params.is_empty())
            .reverse()
            .then_with(|| a.index_key.cmp(&b.index_key))
    });

    Ok(adapters)
}

pub fn set_nic_parameter(
    registry_subkey: &str,
    param_name: &str,
    value: &str,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    validate_nic_subkey(registry_subkey)?;
    validate_nic_param_name(param_name)?;
    validate_nic_param_value(value)?;

    let action = format!("Set NIC {} = {}", param_name, value);
    let description = format!(
        "Set network adapter parameter {} to \"{}\" in {}",
        param_name, value, registry_subkey
    );

    let dry_run = safety.write_registry_guarded(
        "network",
        &action,
        RegistryHive::Hklm,
        registry_subkey,
        param_name,
        RegistryValueData::String(value.to_string()),
        &description,
    )?;

    let message = if dry_run {
        format!(
            "[SIMULATED] Would set {} = \"{}\" on {}.",
            param_name, value, registry_subkey
        )
    } else {
        format!(
            "Updated {} = \"{}\" (backed up to Safety Vault). Reconnect adapter or reboot to take effect.",
            param_name, value
        )
    };

    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: !dry_run,
        message,
    })
}

pub fn optimize_nic_adapter(
    registry_subkey: &str,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    validate_nic_subkey(registry_subkey)?;
    let adapters = scan_network_adapters()?;
    let adapter = adapters
        .into_iter()
        .find(|a| a.registry_subkey.eq_ignore_ascii_case(registry_subkey))
        .ok_or_else(|| format!("Physical NIC not found at {}", registry_subkey))?;

    let non_optimal: Vec<&NicParamInfo> = adapter.params.iter().filter(|p| !p.is_optimal).collect();
    if non_optimal.is_empty() {
        return Ok(RegistryActionOutcome {
            dry_run: safety.is_dry_run(),
            reboot_required: false,
            message: format!(
                "{} is already at optimal low-latency settings.",
                adapter.name
            ),
        });
    }

    let mut dry_run = safety.is_dry_run();
    let mut updated_count = 0usize;
    for param in non_optimal {
        let out = set_nic_parameter(
            &adapter.registry_subkey,
            &param.key_name,
            &param.recommended_value,
            safety,
        )?;
        dry_run = out.dry_run;
        updated_count += 1;
    }

    let message = if dry_run {
        format!(
            "[SIMULATED] Would optimize {} parameters on {}.",
            updated_count, adapter.name
        )
    } else {
        format!(
            "Optimized {} parameters on {} (backed up to Safety Vault). Reconnect adapter or reboot to take effect.",
            updated_count, adapter.name
        )
    };

    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: !dry_run,
        message,
    })
}

pub fn read_mmcss_status() -> MmcssStatus {
    let network_throttling_index = read_reg_u32(MMCSS_PROFILE_SUBKEY, "NetworkThrottlingIndex");
    let system_responsiveness = read_reg_u32(MMCSS_PROFILE_SUBKEY, "SystemResponsiveness");
    let gpu_priority = read_reg_u32(MMCSS_GAMES_SUBKEY, "GPU Priority");
    let game_priority = read_reg_u32(MMCSS_GAMES_SUBKEY, "Priority");
    let scheduling_category =
        read_reg_string(MMCSS_GAMES_SUBKEY, "Scheduling Category").map(|s| s.trim().to_string());

    let is_optimal = network_throttling_index == Some(0xFFFF_FFFF)
        && system_responsiveness.is_some_and(|v| v <= 10)
        && gpu_priority == Some(8)
        && game_priority == Some(6)
        && scheduling_category
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("High"));

    MmcssStatus {
        network_throttling_index,
        system_responsiveness,
        gpu_priority,
        game_priority,
        scheduling_category,
        is_optimal,
    }
}

pub fn apply_mmcss_gaming_profile(
    enable_gaming: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    let (net_idx, sys_resp, gpu_prio, game_prio, category) = if enable_gaming {
        (0xFFFF_FFFFu32, 10u32, 8u32, 6u32, "High")
    } else {
        (10u32, 20u32, 8u32, 2u32, "Medium")
    };

    let dry_run = safety.write_registry_guarded(
        "mmcss",
        if enable_gaming {
            "Disable NetworkThrottlingIndex"
        } else {
            "Restore NetworkThrottlingIndex"
        },
        RegistryHive::Hklm,
        MMCSS_PROFILE_SUBKEY,
        "NetworkThrottlingIndex",
        RegistryValueData::Dword(net_idx),
        "MMCSS network packet throttling policy",
    )?;
    safety.write_registry_guarded(
        "mmcss",
        "Set SystemResponsiveness",
        RegistryHive::Hklm,
        MMCSS_PROFILE_SUBKEY,
        "SystemResponsiveness",
        RegistryValueData::Dword(sys_resp),
        "MMCSS background multimedia CPU reservation",
    )?;
    safety.write_registry_guarded(
        "mmcss",
        "Set Games GPU Priority",
        RegistryHive::Hklm,
        MMCSS_GAMES_SUBKEY,
        "GPU Priority",
        RegistryValueData::Dword(gpu_prio),
        "MMCSS Games task GPU priority",
    )?;
    safety.write_registry_guarded(
        "mmcss",
        "Set Games Scheduling Priority",
        RegistryHive::Hklm,
        MMCSS_GAMES_SUBKEY,
        "Priority",
        RegistryValueData::Dword(game_prio),
        "MMCSS Games task CPU priority",
    )?;
    safety.write_registry_guarded(
        "mmcss",
        "Set Games Scheduling Category",
        RegistryHive::Hklm,
        MMCSS_GAMES_SUBKEY,
        "Scheduling Category",
        RegistryValueData::String(category.to_string()),
        "MMCSS Games scheduling category",
    )?;

    let message = if dry_run {
        if enable_gaming {
            "[SIMULATED] Would apply MMCSS Gaming Profile (NetworkThrottling=OFF, Games=High/Prio=6)."
                .to_string()
        } else {
            "[SIMULATED] Would restore default Windows MMCSS profile.".to_string()
        }
    } else if enable_gaming {
        "Applied MMCSS Gaming Profile (backed up to Safety Vault). Reboot recommended to apply across active streams."
            .to_string()
    } else {
        "Restored Windows default MMCSS values (backed up to Safety Vault).".to_string()
    };

    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: !dry_run,
        message,
    })
}

fn enumerate_subkeys(root: HKEY, subkey: &str) -> Result<Vec<String>, String> {
    let wide = to_wide_null(subkey);
    unsafe {
        let mut hkey = HKEY::default();
        let status = RegOpenKeyExW(root, PCWSTR(wide.as_ptr()), 0, KEY_READ, &mut hkey);
        if status != ERROR_SUCCESS {
            return Err(format!("RegOpenKeyExW failed for {}", subkey));
        }

        let mut out = Vec::new();
        let mut index = 0u32;
        loop {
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
            }
            index += 1;
        }
        let _ = RegCloseKey(hkey);
        Ok(out)
    }
}

fn registry_key_exists(subkey: &str) -> bool {
    let wide = to_wide_null(subkey);
    unsafe {
        let mut hkey = HKEY::default();
        let ok = RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(wide.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        ) == ERROR_SUCCESS;
        if ok {
            let _ = RegCloseKey(hkey);
        }
        ok
    }
}

fn read_enum_options(enum_subkey: &str) -> Vec<NicParamOption> {
    let wide = to_wide_null(enum_subkey);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(wide.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        ) != ERROR_SUCCESS
        {
            return Vec::new();
        }

        let mut options = Vec::new();
        let mut index = 0u32;
        loop {
            let mut name_buf = [0u16; 128];
            let mut name_len = name_buf.len() as u32;
            let mut data_buf = [0u8; 512];
            let mut data_len = data_buf.len() as u32;
            let mut val_type = 0u32;

            let status = RegEnumValueW(
                hkey,
                index,
                PWSTR(name_buf.as_mut_ptr()),
                &mut name_len,
                None,
                Some(&mut val_type),
                Some(data_buf.as_mut_ptr()),
                Some(&mut data_len),
            );
            if status == ERROR_NO_MORE_ITEMS {
                break;
            }
            if status == ERROR_SUCCESS && val_type == REG_SZ.0 {
                let value_name = String::from_utf16_lossy(&name_buf[..name_len as usize])
                    .trim()
                    .to_string();
                let u16s: Vec<u16> = data_buf[..data_len as usize]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|c| u16::from_le_bytes(*c))
                    .take_while(|&w| w != 0)
                    .collect();
                let label = String::from_utf16_lossy(&u16s).trim().to_string();
                if !value_name.is_empty() && !label.is_empty() {
                    options.push(NicParamOption {
                        value: value_name,
                        label,
                    });
                }
            }
            index += 1;
        }
        let _ = RegCloseKey(hkey);

        options.sort_by(|a, b| {
            let na = a.value.parse::<i64>().unwrap_or(i64::MAX);
            let nb = b.value.parse::<i64>().unwrap_or(i64::MAX);
            na.cmp(&nb).then_with(|| a.value.cmp(&b.value))
        });

        options
    }
}

fn read_reg_string(subkey: &str, value_name: &str) -> Option<String> {
    match read_registry_value_raw(RegistryHive::Hklm, subkey, value_name) {
        Ok(Some(RegistryValueData::String(s))) => Some(s),
        _ => None,
    }
}

fn read_reg_u32(subkey: &str, value_name: &str) -> Option<u32> {
    match read_registry_value_raw(RegistryHive::Hklm, subkey, value_name) {
        Ok(Some(RegistryValueData::Dword(v))) => Some(v),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_nic_subkey_accepts_only_class_entries() {
        let valid = format!("{}\\0001", NIC_CLASS_ROOT);
        assert!(validate_nic_subkey(&valid).is_ok());
        assert!(validate_nic_subkey("SYSTEM\\CurrentControlSet\\Services\\Tcpip").is_err());
        assert!(validate_nic_subkey(&format!("{}\\0001\\Extra", NIC_CLASS_ROOT)).is_err());
        assert!(validate_nic_subkey(&format!("{}\\abcd", NIC_CLASS_ROOT)).is_err());
        assert!(validate_nic_subkey(&format!("{}\\..", NIC_CLASS_ROOT)).is_err());
    }

    #[test]
    fn validate_nic_param_name_and_value_whitelist() {
        assert!(validate_nic_param_name("*InterruptModeration").is_ok());
        assert!(validate_nic_param_name("*FlowControl").is_ok());
        assert!(validate_nic_param_name("ArbitraryKey").is_err());
        assert!(validate_nic_param_value("0").is_ok());
        assert!(validate_nic_param_value("3").is_ok());
        assert!(validate_nic_param_value("").is_err());
        assert!(validate_nic_param_value("0; calc").is_err());
    }

    #[test]
    fn live_nic_scan_succeeds() {
        let adapters = scan_network_adapters().expect("scan_network_adapters should succeed");
        println!("Detected {} physical NIC(s):", adapters.len());
        for a in &adapters {
            println!("  [{}] {} ({})", a.index_key, a.name, a.component_id);
            for p in &a.params {
                println!(
                    "    {} = '{}' (rec='{}', optimal={}, opts={})",
                    p.key_name,
                    p.current_value,
                    p.recommended_value,
                    p.is_optimal,
                    p.options.len()
                );
            }
        }
    }

    #[test]
    fn live_mmcss_read_succeeds() {
        let status = read_mmcss_status();
        println!(
            "MMCSS: net={:?} resp={:?} gpu={:?} prio={:?} cat={:?} optimal={}",
            status.network_throttling_index,
            status.system_responsiveness,
            status.gpu_priority,
            status.game_priority,
            status.scheduling_category,
            status.is_optimal
        );
        assert!(status.network_throttling_index.is_some());
    }
}
