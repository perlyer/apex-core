use crate::modules::safety_vault::{
    read_registry_value_raw, to_wide_null, RegistryHive, RegistryValueData, SafetyVault,
};
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Free_Log_Conf_Handle, CM_Free_Res_Des_Handle, CM_Get_DevNode_PropertyW,
    CM_Get_First_Log_Conf, CM_Get_Next_Res_Des, CM_Get_Res_Des_Data, CM_Get_Res_Des_Data_Size,
    CM_Locate_DevNodeW, ResType_All, ResType_Mem, ResType_MemLarge, ALLOC_LOG_CONF,
    CM_LOCATE_DEVNODE_NORMAL, CM_RESTYPE, CR_SUCCESS, MEM_LARGE_RESOURCE, MEM_RESOURCE,
};
use windows::Win32::Devices::Properties::{
    DEVPKEY_Device_BusReportedDeviceDesc, DEVPKEY_Device_DeviceDesc, DEVPKEY_Device_FriendlyName,
    DEVPROPKEY, DEVPROPTYPE, DEVPROP_TYPE_STRING, DEVPROP_TYPE_UINT32,
};

// WDK pciprop.h: {3AB22E31-8264-4B4E-9AF5-A8D2D8E33E62}
const PCI_DEVPROP_GUID: windows::core::GUID =
    windows::core::GUID::from_u128(0x3ab22e31_8264_4b4e_9af5_a8d2d8e33e62);
const DEVPKEY_PCI_CURRENT_LINK_SPEED: DEVPROPKEY = DEVPROPKEY {
    fmtid: PCI_DEVPROP_GUID,
    pid: 9,
};
const DEVPKEY_PCI_CURRENT_LINK_WIDTH: DEVPROPKEY = DEVPROPKEY {
    fmtid: PCI_DEVPROP_GUID,
    pid: 10,
};
const DEVPKEY_PCI_MAX_LINK_SPEED: DEVPROPKEY = DEVPROPKEY {
    fmtid: PCI_DEVPROP_GUID,
    pid: 11,
};
const DEVPKEY_PCI_MAX_LINK_WIDTH: DEVPROPKEY = DEVPROPKEY {
    fmtid: PCI_DEVPROP_GUID,
    pid: 12,
};
use windows::Win32::Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
    KEY_READ,
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum PciDeviceCategory {
    Gpu,
    Storage,
    Audio,
    Network,
    Usb,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PciDeviceInfo {
    pub pnp_instance_id: String,
    pub registry_path: String,
    pub name: String,
    pub vendor: String,
    pub vendor_id: String,
    pub device_id: String,
    pub service: String,
    pub location: String,
    pub category: PciDeviceCategory,
    pub is_discrete_gpu: bool,
    pub msi_supported: Option<bool>,
    pub message_limit: Option<u32>,
    pub device_policy: Option<u32>,
    pub assignment_mask: Option<u64>,
    pub active_target_mask: Option<u64>,
    pub device_priority: Option<u32>,
    pub resizable_bar_enabled: Option<bool>,
    pub largest_bar_mb: Option<u64>,
    pub pcie_link_width: Option<u32>,
    pub pcie_max_link_width: Option<u32>,
    pub pcie_link_speed: Option<u32>,
    pub pcie_max_link_speed: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GamingFeaturesStatus {
    pub hags_enabled: Option<bool>,
    pub hags_raw: Option<u32>,
    pub game_mode_enabled: Option<bool>,
    pub windowed_optimizations_enabled: bool,
    pub windowed_optimizations_note: String,
    pub resizable_bar_enabled: Option<bool>,
    pub resizable_bar_gpu: Option<String>,
    pub resizable_bar_mb: Option<u64>,
    pub mpo_disabled: bool,
    pub game_dvr_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryActionOutcome {
    pub dry_run: bool,
    pub reboot_required: bool,
    pub message: String,
}

const PCI_ENUM_ROOT: &str = "SYSTEM\\CurrentControlSet\\Enum\\PCI";
const HAGS_SUBKEY: &str = "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers";
const DWM_SUBKEY: &str = "SOFTWARE\\Microsoft\\Windows\\DWM";
const GAME_BAR_SUBKEY: &str = "Software\\Microsoft\\GameBar";
const GAME_CONFIG_STORE_SUBKEY: &str = "System\\GameConfigStore";
const GAME_DVR_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR";
const DIRECTX_PREFS_SUBKEY: &str = "Software\\Microsoft\\DirectX\\UserGpuPreferences";

pub fn scan_pci_devices() -> Result<Vec<PciDeviceInfo>, String> {
    let device_keys = enumerate_subkeys(HKEY_LOCAL_MACHINE, PCI_ENUM_ROOT)?;
    let mut devices = Vec::new();

    for dev_key in device_keys {
        let dev_subkey = format!("{}\\{}", PCI_ENUM_ROOT, dev_key);
        let Ok(instances) = enumerate_subkeys(HKEY_LOCAL_MACHINE, &dev_subkey) else {
            continue;
        };

        let (vendor_id, device_id) = parse_ven_dev(&dev_key);

        for inst_key in instances {
            let inst_subkey = format!("{}\\{}", dev_subkey, inst_key);
            let im_subkey = format!("{}\\Device Parameters\\Interrupt Management", inst_subkey);
            let has_im = registry_key_exists(HKEY_LOCAL_MACHINE, &im_subkey);

            let class_guid = read_reg_string(HKEY_LOCAL_MACHINE, &inst_subkey, "ClassGUID")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let service =
                read_reg_string(HKEY_LOCAL_MACHINE, &inst_subkey, "Service").unwrap_or_default();

            let category = classify_pci_device(&class_guid, &service);
            if !has_im && category != PciDeviceCategory::Gpu {
                continue;
            }
            if category == PciDeviceCategory::Other {
                continue;
            }

            let pnp_instance_id = format!("PCI\\{}\\{}", dev_key, inst_key);
            // Filter out phantom/disconnected PCIe devices via CfgMgr32
            let devinst = locate_present_devnode(&pnp_instance_id);
            let Some(devinst) = devinst else {
                continue;
            };

            let raw_desc = read_devnode_property_string(devinst, &DEVPKEY_Device_FriendlyName)
                .or_else(|| read_devnode_property_string(devinst, &DEVPKEY_Device_DeviceDesc))
                .or_else(|| {
                    read_devnode_property_string(devinst, &DEVPKEY_Device_BusReportedDeviceDesc)
                })
                .or_else(|| read_reg_string(HKEY_LOCAL_MACHINE, &inst_subkey, "FriendlyName"))
                .or_else(|| read_reg_string(HKEY_LOCAL_MACHINE, &inst_subkey, "DeviceDesc"))
                .unwrap_or_else(|| dev_key.clone());
            let name = clean_inf_display_name(&raw_desc);

            let raw_mfg = read_reg_string(HKEY_LOCAL_MACHINE, &inst_subkey, "Mfg")
                .map(|m| clean_inf_display_name(&m))
                .unwrap_or_else(|| vendor_name_from_id(&vendor_id).to_string());

            let location = read_reg_string(HKEY_LOCAL_MACHINE, &inst_subkey, "LocationInformation")
                .map(|l| clean_inf_display_name(&l))
                .filter(|l| !l.contains("%1") && !l.contains("%2") && !l.contains("%3"))
                .unwrap_or_default();

            let msi_subkey = format!("{}\\MessageSignaledInterruptProperties", im_subkey);
            let msi_supported =
                read_reg_u32(HKEY_LOCAL_MACHINE, &msi_subkey, "MSISupported").map(|v| v != 0);
            let message_limit = read_reg_u32(HKEY_LOCAL_MACHINE, &msi_subkey, "MessageNumberLimit");

            let aff_subkey = format!("{}\\Affinity Policy", im_subkey);
            let device_policy = read_reg_u32(HKEY_LOCAL_MACHINE, &aff_subkey, "DevicePolicy");
            let device_priority = read_reg_u32(HKEY_LOCAL_MACHINE, &aff_subkey, "DevicePriority");
            let assignment_mask =
                read_reg_mask(HKEY_LOCAL_MACHINE, &aff_subkey, "AssignmentSetOverride");

            let temp_subkey = format!("{}\\Affinity Policy - Temporal", im_subkey);
            let active_target_mask = read_reg_mask(HKEY_LOCAL_MACHINE, &temp_subkey, "TargetSet");

            let name_lower = name.to_ascii_lowercase();
            let is_amd_igpu = name_lower.contains("radeon(tm) graphics")
                || name_lower.contains("radeon 780m")
                || name_lower.contains("radeon 760m")
                || name_lower.contains("radeon 680m")
                || name_lower.contains("vega");
            let is_intel_igpu = (name_lower.contains("uhd graphics")
                || name_lower.contains("iris"))
                && !name_lower.contains("arc");
            let is_discrete_gpu = category == PciDeviceCategory::Gpu
                && (vendor_id.eq_ignore_ascii_case("10DE")
                    || service.eq_ignore_ascii_case("nvlddmkm")
                    || service.eq_ignore_ascii_case("igdkmdn")
                    || name_lower.contains("intel(r) arc")
                    || (!is_amd_igpu && !is_intel_igpu));

            let (resizable_bar_enabled, largest_bar_mb) = if category == PciDeviceCategory::Gpu {
                detect_resizable_bar(&pnp_instance_id)
            } else {
                (None, None)
            };

            let (pcie_link_speed, pcie_link_width, pcie_max_link_speed, pcie_max_link_width) = if matches!(
                category,
                PciDeviceCategory::Gpu | PciDeviceCategory::Storage | PciDeviceCategory::Network
            ) {
                (
                    read_devnode_property_u32(devinst, &DEVPKEY_PCI_CURRENT_LINK_SPEED),
                    read_devnode_property_u32(devinst, &DEVPKEY_PCI_CURRENT_LINK_WIDTH),
                    read_devnode_property_u32(devinst, &DEVPKEY_PCI_MAX_LINK_SPEED),
                    read_devnode_property_u32(devinst, &DEVPKEY_PCI_MAX_LINK_WIDTH),
                )
            } else {
                (None, None, None, None)
            };

            devices.push(PciDeviceInfo {
                pnp_instance_id,
                registry_path: inst_subkey,
                name,
                vendor: raw_mfg,
                vendor_id: vendor_id.clone(),
                device_id: device_id.clone(),
                service,
                location,
                category,
                is_discrete_gpu,
                msi_supported,
                message_limit,
                device_policy,
                assignment_mask,
                active_target_mask,
                device_priority,
                resizable_bar_enabled,
                largest_bar_mb,
                pcie_link_width,
                pcie_max_link_width,
                pcie_link_speed,
                pcie_max_link_speed,
            });
        }
    }

    devices.sort_by(|a, b| {
        b.is_discrete_gpu
            .cmp(&a.is_discrete_gpu)
            .then_with(|| a.category.cmp(&b.category))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(devices)
}

pub fn read_gaming_features(devices: &[PciDeviceInfo]) -> GamingFeaturesStatus {
    let hags_raw = match read_registry_value_raw(RegistryHive::Hklm, HAGS_SUBKEY, "HwSchMode") {
        Ok(Some(RegistryValueData::Dword(v))) => Some(v),
        _ => None,
    };
    let hags_enabled = hags_raw.map(|v| v == 2);

    let auto_game =
        match read_registry_value_raw(RegistryHive::Hkcu, GAME_BAR_SUBKEY, "AutoGameModeEnabled") {
            Ok(Some(RegistryValueData::Dword(v))) => Some(v != 0),
            _ => None,
        };
    let allow_game =
        match read_registry_value_raw(RegistryHive::Hkcu, GAME_BAR_SUBKEY, "AllowAutoGameMode") {
            Ok(Some(RegistryValueData::Dword(v))) => Some(v != 0),
            _ => None,
        };
    // Windows 11 enables Game Mode by default unless explicitly disabled via registry
    let game_mode_enabled = auto_game.or(allow_game).or(Some(true));

    let dx_global = match read_registry_value_raw(
        RegistryHive::Hkcu,
        DIRECTX_PREFS_SUBKEY,
        "DirectXUserGlobalSettings",
    ) {
        Ok(Some(RegistryValueData::String(s))) => s,
        _ => String::new(),
    };
    let (windowed_optimizations_enabled, windowed_optimizations_note) =
        if dx_global.contains("SwapEffectUpgradeEnable=0") {
            (
                false,
                "Explicitly disabled in DirectXUserGlobalSettings".into(),
            )
        } else if dx_global.contains("SwapEffectUpgradeEnable=1") {
            (
                true,
                "Explicitly enabled in DirectXUserGlobalSettings".into(),
            )
        } else {
            (true, "Windows 11 default (Flip Model active)".into())
        };

    let mpo_disabled = read_reg_u32(HKEY_LOCAL_MACHINE, DWM_SUBKEY, "OverlayTestMode") == Some(5);
    let dvr_store = read_reg_u32(
        HKEY_CURRENT_USER,
        GAME_CONFIG_STORE_SUBKEY,
        "GameDVR_Enabled",
    );
    let app_capture = read_reg_u32(HKEY_CURRENT_USER, GAME_DVR_SUBKEY, "AppCaptureEnabled");
    let game_dvr_enabled = dvr_store == Some(1) || app_capture == Some(1);

    let primary_gpu = devices.iter().find(|d| d.is_discrete_gpu).or_else(|| {
        devices
            .iter()
            .find(|d| d.category == PciDeviceCategory::Gpu)
    });

    GamingFeaturesStatus {
        hags_enabled,
        hags_raw,
        game_mode_enabled,
        windowed_optimizations_enabled,
        windowed_optimizations_note,
        resizable_bar_enabled: primary_gpu.and_then(|g| g.resizable_bar_enabled),
        resizable_bar_gpu: primary_gpu.map(|g| g.name.clone()),
        resizable_bar_mb: primary_gpu.and_then(|g| g.largest_bar_mb),
        mpo_disabled,
        game_dvr_enabled,
    }
}

pub fn set_msi_mode(
    device_reg_path: &str,
    enable: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    validate_pci_subkey(device_reg_path)?;
    let subkey = format!(
        "{}\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties",
        device_reg_path
    );
    let val = if enable { 1u32 } else { 0u32 };

    let dry_run = safety.write_registry_guarded(
        "gpu",
        if enable {
            "Enable MSI Mode"
        } else {
            "Disable MSI Mode"
        },
        RegistryHive::Hklm,
        &subkey,
        "MSISupported",
        RegistryValueData::Dword(val),
        "PCIe Message Signaled Interrupts (MSISupported)",
    )?;

    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: true,
        message: if dry_run {
            format!(
                "[Dry-Run] Simulated MSISupported={} for {}",
                val, device_reg_path
            )
        } else {
            format!("Set MSISupported={} (reboot required to apply)", val)
        },
    })
}

pub fn set_interrupt_affinity(
    device_reg_path: &str,
    logical_cores: &[u32],
    reset_default: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    validate_pci_subkey(device_reg_path)?;
    let subkey = format!(
        "{}\\Device Parameters\\Interrupt Management\\Affinity Policy",
        device_reg_path
    );

    if reset_default {
        let dry_p = safety.delete_registry_guarded(
            "gpu",
            "Reset IRQ DevicePolicy",
            RegistryHive::Hklm,
            &subkey,
            "DevicePolicy",
            "Reset PCIe IRQ DevicePolicy to Windows default",
        )?;
        let _ = safety.delete_registry_guarded(
            "gpu",
            "Reset IRQ AssignmentSetOverride",
            RegistryHive::Hklm,
            &subkey,
            "AssignmentSetOverride",
            "Reset PCIe IRQ AssignmentSetOverride to Windows default",
        )?;
        return Ok(RegistryActionOutcome {
            dry_run: dry_p,
            reboot_required: true,
            message: if dry_p {
                "[Dry-Run] Simulated reset of Interrupt Affinity Policy to Windows default.".into()
            } else {
                "Reset Interrupt Affinity Policy to Windows default (reboot required).".into()
            },
        });
    }

    if logical_cores.is_empty() {
        return Err("Select at least one target logical CPU core for Interrupt Affinity.".into());
    }

    let mut mask = 0u64;
    for &c in logical_cores {
        if c >= 64 {
            return Err(format!(
                "Logical CPU index {} exceeds 64-bit group 0 mask.",
                c
            ));
        }
        mask |= 1u64 << c;
    }

    let dry_policy = safety.write_registry_batch_guarded(
        "gpu",
        "Set IRQ Affinity Policy",
        &format!("IRQ Affinity Policy for {}", device_reg_path),
        &[
            (
                RegistryHive::Hklm,
                &subkey,
                "DevicePolicy",
                RegistryValueData::Dword(4),
                "IrqPolicySpecifiedProcessors (4)",
            ),
            (
                RegistryHive::Hklm,
                &subkey,
                "AssignmentSetOverride",
                RegistryValueData::Binary(mask.to_le_bytes().to_vec()),
                "PCIe Interrupt Affinity Override Bitmask",
            ),
        ],
    )?;

    Ok(RegistryActionOutcome {
        dry_run: dry_policy,
        reboot_required: true,
        message: if dry_policy {
            format!(
                "[Dry-Run] Simulated DevicePolicy=4 & AssignmentSetOverride=0x{:X} (cores {:?})",
                mask, logical_cores
            )
        } else {
            format!(
                "Pinned IRQ Affinity to cores {:?} (mask 0x{:X}, reboot required)",
                logical_cores, mask
            )
        },
    })
}

pub fn toggle_hags(enable: bool, safety: &SafetyVault) -> Result<RegistryActionOutcome, String> {
    let val = if enable { 2u32 } else { 1u32 };
    let dry_run = safety.write_registry_guarded(
        "gpu",
        if enable {
            "Enable HAGS"
        } else {
            "Disable HAGS"
        },
        RegistryHive::Hklm,
        HAGS_SUBKEY,
        "HwSchMode",
        RegistryValueData::Dword(val),
        "Hardware-Accelerated GPU Scheduling (HwSchMode)",
    )?;

    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: true,
        message: if dry_run {
            format!("[Dry-Run] Simulated HwSchMode={}", val)
        } else {
            format!("Set HwSchMode={} (reboot required)", val)
        },
    })
}

pub fn toggle_game_mode(
    enable: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    let val = if enable { 1u32 } else { 0u32 };
    let action = if enable {
        "Enable Windows Game Mode"
    } else {
        "Disable Windows Game Mode"
    };
    let dry_run = safety.write_registry_batch_guarded(
        "gpu",
        action,
        action,
        &[
            (
                RegistryHive::Hkcu,
                GAME_BAR_SUBKEY,
                "AutoGameModeEnabled",
                RegistryValueData::Dword(val),
                "Windows Auto Game Mode",
            ),
            (
                RegistryHive::Hkcu,
                GAME_BAR_SUBKEY,
                "AllowAutoGameMode",
                RegistryValueData::Dword(val),
                "Windows Allow Auto Game Mode",
            ),
        ],
    )?;

    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: false,
        message: if dry_run {
            format!("[Dry-Run] Simulated AutoGameModeEnabled={}", val)
        } else if enable {
            "Windows Game Mode enabled (backed up to Safety Vault).".to_string()
        } else {
            "Windows Game Mode disabled (backed up to Safety Vault).".to_string()
        },
    })
}

pub fn toggle_mpo_disabled(
    disable_mpo: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    if disable_mpo {
        let dry_run = safety.write_registry_guarded(
            "gpu",
            "Disable Windows MPO (OverlayTestMode=5)",
            RegistryHive::Hklm,
            DWM_SUBKEY,
            "OverlayTestMode",
            RegistryValueData::Dword(5),
            "Disable DWM Multi-Plane Overlay (MPO) to prevent multi-monitor / borderless stutters",
        )?;
        Ok(RegistryActionOutcome {
            dry_run,
            reboot_required: !dry_run,
            message: if dry_run {
                "[Dry-Run] Simulated DWM OverlayTestMode=5 (disable MPO).".to_string()
            } else {
                "Disabled Windows MPO (OverlayTestMode=5, backed up to Safety Vault). Reboot required."
                    .to_string()
            },
        })
    } else {
        let dry_run = safety.delete_registry_guarded(
            "gpu",
            "Restore Windows MPO Default",
            RegistryHive::Hklm,
            DWM_SUBKEY,
            "OverlayTestMode",
            "Restore Windows default DWM Multi-Plane Overlay (MPO)",
        )?;
        Ok(RegistryActionOutcome {
            dry_run,
            reboot_required: !dry_run,
            message: if dry_run {
                "[Dry-Run] Simulated deleting DWM OverlayTestMode (restore MPO default)."
                    .to_string()
            } else {
                "Restored Windows default MPO (deleted OverlayTestMode). Reboot required."
                    .to_string()
            },
        })
    }
}

pub fn toggle_game_dvr(
    enable_dvr: bool,
    safety: &SafetyVault,
) -> Result<RegistryActionOutcome, String> {
    let val = if enable_dvr { 1u32 } else { 0u32 };
    let action = if enable_dvr {
        "Enable Windows GameDVR"
    } else {
        "Disable Windows GameDVR Background Recording"
    };
    let dry_run = safety.write_registry_batch_guarded(
        "gpu",
        action,
        action,
        &[
            (
                RegistryHive::Hkcu,
                GAME_CONFIG_STORE_SUBKEY,
                "GameDVR_Enabled",
                RegistryValueData::Dword(val),
                "Windows GameDVR background capture",
            ),
            (
                RegistryHive::Hkcu,
                GAME_DVR_SUBKEY,
                "AppCaptureEnabled",
                RegistryValueData::Dword(val),
                "Windows Xbox Game Bar AppCaptureEnabled",
            ),
        ],
    )?;

    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: false,
        message: if dry_run {
            format!("[Dry-Run] Simulated GameDVR_Enabled={}", val)
        } else if enable_dvr {
            "Re-enabled Windows GameDVR (backed up to Safety Vault).".to_string()
        } else {
            "Disabled Windows GameDVR background recording (backed up to Safety Vault).".to_string()
        },
    })
}

pub fn validate_pci_subkey(subkey: &str) -> Result<(), String> {
    if subkey.contains("..") || subkey.bytes().any(|b| b < 0x20) || subkey.ends_with('\\') {
        return Err("Invalid PCI device registry path.".into());
    }
    let upper = subkey.to_ascii_uppercase();
    let Some(rest) = upper.strip_prefix("SYSTEM\\CURRENTCONTROLSET\\ENUM\\PCI\\") else {
        return Err("Invalid PCI device registry path.".into());
    };
    let parts: Vec<&str> = rest.split('\\').collect();
    if parts.len() != 2 || parts[0].is_empty() || parts[1].is_empty() {
        return Err("Invalid PCI device registry path.".into());
    }
    Ok(())
}

fn locate_present_devnode(pnp_instance_id: &str) -> Option<u32> {
    let wide = to_wide_null(pnp_instance_id);
    unsafe {
        let mut devinst = 0u32;
        if CM_Locate_DevNodeW(
            &mut devinst,
            PCWSTR(wide.as_ptr()),
            CM_LOCATE_DEVNODE_NORMAL,
        ) == CR_SUCCESS
        {
            Some(devinst)
        } else {
            None
        }
    }
}

fn read_devnode_property_string(devinst: u32, prop_key: &DEVPROPKEY) -> Option<String> {
    unsafe {
        let mut prop_type = DEVPROPTYPE(0);
        let mut size = 0u32;
        let _ = CM_Get_DevNode_PropertyW(devinst, prop_key, &mut prop_type, None, &mut size, 0);
        if size < 2 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let cr = CM_Get_DevNode_PropertyW(
            devinst,
            prop_key,
            &mut prop_type,
            Some(buf.as_mut_ptr()),
            &mut size,
            0,
        );
        if cr != CR_SUCCESS || prop_type != DEVPROP_TYPE_STRING {
            return None;
        }
        let u16s: Vec<u16> = buf[..(size as usize).min(buf.len())]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .take_while(|&w| w != 0)
            .collect();
        let text = String::from_utf16_lossy(&u16s).trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }
}

fn read_devnode_property_u32(devinst: u32, prop_key: &DEVPROPKEY) -> Option<u32> {
    unsafe {
        let mut prop_type = DEVPROPTYPE(0);
        let mut val = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let cr = CM_Get_DevNode_PropertyW(
            devinst,
            prop_key,
            &mut prop_type,
            Some((&mut val as *mut u32).cast()),
            &mut size,
            0,
        );
        if cr == CR_SUCCESS && prop_type == DEVPROP_TYPE_UINT32 && size >= 4 {
            Some(val)
        } else {
            None
        }
    }
}

pub fn detect_resizable_bar(pnp_instance_id: &str) -> (Option<bool>, Option<u64>) {
    let wide = to_wide_null(pnp_instance_id);
    unsafe {
        let mut devinst = 0u32;
        if CM_Locate_DevNodeW(
            &mut devinst,
            PCWSTR(wide.as_ptr()),
            CM_LOCATE_DEVNODE_NORMAL,
        ) != CR_SUCCESS
        {
            return (None, None);
        }

        let mut log_conf = 0usize;
        if CM_Get_First_Log_Conf(Some(&mut log_conf), devinst, ALLOC_LOG_CONF) != CR_SUCCESS {
            return (None, None);
        }

        let mut largest_bytes: u64 = 0;
        let mut current_res = log_conf;
        let mut is_first = true;

        loop {
            let mut next_res = 0usize;
            let mut res_type = CM_RESTYPE(0);
            let cr = CM_Get_Next_Res_Des(
                &mut next_res,
                current_res,
                ResType_All,
                Some(&mut res_type),
                0,
            );
            if !is_first {
                let _ = CM_Free_Res_Des_Handle(current_res);
            }
            is_first = false;

            if cr != CR_SUCCESS {
                break;
            }

            if res_type == ResType_MemLarge || res_type == ResType_Mem {
                let mut data_size = 0u32;
                if CM_Get_Res_Des_Data_Size(&mut data_size, next_res, 0) == CR_SUCCESS
                    && data_size > 0
                {
                    let mut buf = vec![0u8; data_size as usize];
                    if CM_Get_Res_Des_Data(next_res, buf.as_mut_ptr() as *mut c_void, data_size, 0)
                        == CR_SUCCESS
                    {
                        if res_type == ResType_MemLarge
                            && buf.len() >= std::mem::size_of::<MEM_LARGE_RESOURCE>()
                        {
                            let mem =
                                std::ptr::read_unaligned(buf.as_ptr() as *const MEM_LARGE_RESOURCE);
                            let h = mem.MEM_LARGE_Header;
                            if h.MLD_Alloc_End >= h.MLD_Alloc_Base {
                                let len = h.MLD_Alloc_End - h.MLD_Alloc_Base + 1;
                                largest_bytes = largest_bytes.max(len);
                            }
                        } else if res_type == ResType_Mem
                            && buf.len() >= std::mem::size_of::<MEM_RESOURCE>()
                        {
                            let mem = std::ptr::read_unaligned(buf.as_ptr() as *const MEM_RESOURCE);
                            let h = mem.MEM_Header;
                            if h.MD_Alloc_End >= h.MD_Alloc_Base {
                                let len = h.MD_Alloc_End - h.MD_Alloc_Base + 1;
                                largest_bytes = largest_bytes.max(len);
                            }
                        }
                    }
                }
            }

            current_res = next_res;
        }

        let _ = CM_Free_Log_Conf_Handle(log_conf);

        if largest_bytes == 0 {
            (None, None)
        } else {
            let mb = largest_bytes / (1024 * 1024);
            (Some(mb > 256), Some(mb))
        }
    }
}

fn classify_pci_device(class_guid: &str, service: &str) -> PciDeviceCategory {
    let svc = service.to_ascii_lowercase();
    if class_guid == "{4d36e968-e325-11ce-bfc1-08002be10318}"
        || svc == "nvlddmkm"
        || svc == "amduw23g"
        || svc == "amdkmdag"
        || svc == "igfx"
    {
        return PciDeviceCategory::Gpu;
    }

    if class_guid == "{4d36e97b-e325-11ce-bfc1-08002be10318}"
        || class_guid == "{4d36e96a-e325-11ce-bfc1-08002be10318}"
        || matches!(
            svc.as_str(),
            "stornvme" | "storahci" | "nvme" | "secnvme" | "iastorac" | "iastorv"
        )
    {
        return PciDeviceCategory::Storage;
    }

    if class_guid == "{4d36e96c-e325-11ce-bfc1-08002be10318}" || svc == "hdaudbus" {
        return PciDeviceCategory::Audio;
    }

    if class_guid == "{4d36e972-e325-11ce-bfc1-08002be10318}" {
        return PciDeviceCategory::Network;
    }

    if class_guid == "{36fc9e60-c465-11cf-8056-444553540000}" || svc == "usbxhci" {
        return PciDeviceCategory::Usb;
    }

    PciDeviceCategory::Other
}

fn parse_ven_dev(dev_key: &str) -> (String, String) {
    let upper = dev_key.to_ascii_uppercase();
    let ven = upper
        .split('&')
        .find(|p| p.starts_with("VEN_"))
        .map(|p| p.trim_start_matches("VEN_").to_string())
        .unwrap_or_default();
    let dev = upper
        .split('&')
        .find(|p| p.starts_with("DEV_"))
        .map(|p| p.trim_start_matches("DEV_").to_string())
        .unwrap_or_default();
    (ven, dev)
}

fn vendor_name_from_id(ven_id: &str) -> &'static str {
    match ven_id {
        "10DE" => "NVIDIA",
        "1002" | "1022" => "AMD",
        "8086" => "Intel",
        "10EC" => "Realtek",
        "14C3" => "MediaTek",
        "1B21" => "ASMedia",
        "2646" => "Kingston",
        "144D" => "Samsung",
        _ => "PCIe Vendor",
    }
}

fn clean_inf_display_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let after_inf = if trimmed.starts_with('@') {
        if let Some((_, rhs)) = trimmed.split_once(';') {
            rhs.trim()
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    let head = if let Some((h, _)) = after_inf.split_once(";(") {
        h.trim()
    } else {
        after_inf
    };
    // Strip unresolved INF format placeholders like "%1", "%2", "%3" and double spaces
    let cleaned: String = head
        .split_whitespace()
        .filter(|tok| {
            !(tok.starts_with('%')
                && tok.len() <= 3
                && tok[1..].bytes().all(|b| b.is_ascii_digit()))
        })
        .collect::<Vec<_>>()
        .join(" ");
    cleaned
        .replace(" — (", " (")
        .replace("  ", " ")
        .trim()
        .to_string()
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

fn registry_key_exists(root: HKEY, subkey: &str) -> bool {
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

fn read_reg_string(root: HKEY, subkey: &str, value_name: &str) -> Option<String> {
    let hive = if root == HKEY_LOCAL_MACHINE {
        RegistryHive::Hklm
    } else {
        RegistryHive::Hkcu
    };
    match read_registry_value_raw(hive, subkey, value_name) {
        Ok(Some(RegistryValueData::String(s))) => Some(s),
        _ => None,
    }
}

fn read_reg_u32(root: HKEY, subkey: &str, value_name: &str) -> Option<u32> {
    let hive = if root == HKEY_LOCAL_MACHINE {
        RegistryHive::Hklm
    } else {
        RegistryHive::Hkcu
    };
    match read_registry_value_raw(hive, subkey, value_name) {
        Ok(Some(RegistryValueData::Dword(v))) => Some(v),
        _ => None,
    }
}

fn read_reg_mask(root: HKEY, subkey: &str, value_name: &str) -> Option<u64> {
    let hive = if root == HKEY_LOCAL_MACHINE {
        RegistryHive::Hklm
    } else {
        RegistryHive::Hkcu
    };
    match read_registry_value_raw(hive, subkey, value_name) {
        Ok(Some(RegistryValueData::Dword(v))) => Some(v as u64),
        Ok(Some(RegistryValueData::Binary(bytes))) => {
            if bytes.is_empty() {
                None
            } else {
                let mut padded = [0u8; 8];
                let copy_len = bytes.len().min(8);
                padded[..copy_len].copy_from_slice(&bytes[..copy_len]);
                Some(u64::from_le_bytes(padded))
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_pci_subkey_strict_format() {
        assert!(validate_pci_subkey(
            "SYSTEM\\CurrentControlSet\\Enum\\PCI\\VEN_10DE&DEV_2803\\4&1234&0&0008"
        )
        .is_ok());
        assert!(validate_pci_subkey("SYSTEM\\CurrentControlSet\\Enum\\PCI\\..\\Control").is_err());
        assert!(validate_pci_subkey("SYSTEM\\CurrentControlSet\\Enum\\PCI\\ONLYONE").is_err());
        assert!(validate_pci_subkey("SYSTEM\\CurrentControlSet\\Enum\\PCI\\A\\B\\C").is_err());
        assert!(validate_pci_subkey("HKLM\\SYSTEM\\Other").is_err());
    }

    #[test]
    fn live_pci_devices_and_gaming_features_scan() {
        let devices = scan_pci_devices().expect("scan_pci_devices should succeed");
        println!(
            "Detected {} PCIe devices with Interrupt Management / GPU:",
            devices.len()
        );
        for d in &devices {
            println!(
                "  [{:?}] {} (VEN_{} DEV_{}, svc={}) | MSI={:?} | Policy={:?} | Override={:?} | ActiveTarget={:?} | ReBAR={:?} ({:?} MB) | PCIe=Gen{:?}x{:?}/Gen{:?}x{:?}",
                d.category,
                d.name,
                d.vendor_id,
                d.device_id,
                d.service,
                d.msi_supported,
                d.device_policy,
                d.assignment_mask.map(|m| format!("0x{:X}", m)),
                d.active_target_mask.map(|m| format!("0x{:X}", m)),
                d.resizable_bar_enabled,
                d.largest_bar_mb,
                d.pcie_link_speed,
                d.pcie_link_width,
                d.pcie_max_link_speed,
                d.pcie_max_link_width
            );
        }

        let features = read_gaming_features(&devices);
        println!("Gaming features: {:?}", features);

        // Headless CI VMs (windows-latest) may lack physical PCIe devices, GPUs, and HAGS keys.
        if std::env::var_os("CI").is_none() {
            assert!(
                !devices.is_empty(),
                "Should detect at least one PCIe Interrupt Management device"
            );
            assert!(devices.iter().any(|d| d.category == PciDeviceCategory::Gpu));
            assert!(features.hags_raw.is_some());
        }
    }
}
