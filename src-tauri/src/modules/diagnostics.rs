use crate::modules::cpu_manager::{
    for_each_toolhelp_process, is_known_background_exe, is_known_game_exe,
    query_process_image_path, RunningProcessInfo, WatchdogRule,
};
use crate::modules::gpu_interrupts::{GamingFeaturesStatus, PciDeviceCategory, PciDeviceInfo};
use crate::modules::memory_timer::{
    nt_query_timer_resolution, nt_set_timer_resolution, TimerResolutionInfo,
};
use crate::modules::nic_tuner::MmcssStatus;
use crate::modules::power_plan::BusPowerStatus;
use crate::modules::safety_vault::{
    encode_base64_custom, enumerate_registry_subkeys, enumerate_registry_values, lock_or_recover,
    read_registry_value_raw, to_wide_null, RegistryHive, RegistryValueData, SafetyVault,
};
use image::{ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HWND};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, EnumDisplaySettingsExW, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DEVMODEW, DIB_RGB_COLORS, ENUM_CURRENT_SETTINGS,
    ENUM_DISPLAY_SETTINGS_FLAGS, ENUM_DISPLAY_SETTINGS_MODE,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FileDispositionInfo, GetDiskFreeSpaceExW, GetFinalPathNameByHandleW,
    SetFileInformationByHandle, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_NAME_NORMALIZED, FILE_SHARE_NONE, OPEN_EXISTING,
};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
use windows::Win32::System::SystemInformation::{GetSystemFirmwareTable, RSMB};
use windows::Win32::UI::Shell::ExtractIconExW;
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

const POWER_SAVER_GUID: &str = "a1841308-3541-4fab-bc81-f71556f20b4a";
const MAX_FS_WALK_DEPTH: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LatencyPassMetrics {
    pub samples: usize,
    pub timer_ms: f64,
    pub avg_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub max_ms: f64,
    pub jitter_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LatencyBenchmarkReport {
    pub boost_was_active: bool,
    pub hardware_default_ms: f64,
    pub current_pass: LatencyPassMetrics,
    pub boosted_pass: Option<LatencyPassMetrics>,
    pub p99_speedup_x: Option<f64>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditCheckItem {
    pub id: String,
    pub status: String, // "ok" | "warn" | "info"
    pub title_en: String,
    pub title_ru: String,
    pub detail_en: String,
    pub detail_ru: String,
    pub fix_action: Option<String>,
    pub fix_target: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemAuditReport {
    pub passed: usize,
    pub total: usize,
    pub items: Vec<AuditCheckItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledGameInfo {
    pub name: String,
    pub exe_name: String,
    pub launcher: String,
    pub install_dir: String,
    pub auto_recognized: bool,
    pub has_watchdog_rule: bool,
    pub icon_data_url: Option<String>,
    pub is_running: bool,
    #[serde(default)]
    pub anti_cheat: Option<String>,
}

struct ScopedTimerHold {
    target_100ns: u32,
    restore_100ns: Option<u32>,
    active: bool,
}

impl ScopedTimerHold {
    fn acquire(target_100ns: u32, restore_100ns: Option<u32>) -> Self {
        let active = nt_set_timer_resolution(target_100ns, true).is_ok();
        Self {
            target_100ns,
            restore_100ns,
            active,
        }
    }
}

impl Drop for ScopedTimerHold {
    fn drop(&mut self) {
        if self.active {
            let _ = nt_set_timer_resolution(self.target_100ns, false);
            if let Some(prev) = self.restore_100ns {
                let _ = nt_set_timer_resolution(prev, true);
            }
        }
    }
}

fn query_timer_bounds_ms() -> (f64, f64) {
    match nt_query_timer_resolution() {
        Ok((min_100ns, _max_100ns, cur_100ns)) => {
            ((min_100ns as f64) / 10_000.0, (cur_100ns as f64) / 10_000.0)
        }
        Err(_) => (15.625, 15.625),
    }
}

pub fn compute_pass_metrics(samples_ms: &[f64], timer_ms: f64) -> LatencyPassMetrics {
    if samples_ms.is_empty() {
        return LatencyPassMetrics {
            samples: 0,
            timer_ms,
            avg_ms: 0.0,
            p95_ms: 0.0,
            p99_ms: 0.0,
            max_ms: 0.0,
            jitter_ms: 0.0,
        };
    }

    let n = samples_ms.len();
    let sum: f64 = samples_ms.iter().sum();
    let avg_ms = sum / (n as f64);

    let variance = samples_ms
        .iter()
        .map(|v| {
            let d = v - avg_ms;
            d * d
        })
        .sum::<f64>()
        / (n as f64);
    let jitter_ms = variance.sqrt();

    let mut sorted = samples_ms.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));

    let p95_idx = ((n as f64 * 0.95).ceil() as usize)
        .saturating_sub(1)
        .min(n - 1);
    let p99_idx = ((n as f64 * 0.99).ceil() as usize)
        .saturating_sub(1)
        .min(n - 1);

    LatencyPassMetrics {
        samples: n,
        timer_ms,
        avg_ms,
        p95_ms: sorted[p95_idx],
        p99_ms: sorted[p99_idx],
        max_ms: sorted[n - 1],
        jitter_ms,
    }
}

fn measure_sleep_1ms_pass(max_samples: usize, max_duration: Duration) -> LatencyPassMetrics {
    for _ in 0..3 {
        std::thread::sleep(Duration::from_millis(1));
    }
    let (_, timer_ms) = query_timer_bounds_ms();
    let mut samples = Vec::with_capacity(max_samples);
    let start = Instant::now();

    for _ in 0..max_samples {
        if start.elapsed() >= max_duration {
            break;
        }
        let t0 = Instant::now();
        std::thread::sleep(Duration::from_millis(1));
        samples.push(t0.elapsed().as_secs_f64() * 1000.0);
    }

    compute_pass_metrics(&samples, timer_ms)
}

pub fn run_latency_benchmark(
    boost_currently_active: bool,
    restore_hold_100ns: Option<u32>,
    allow_live_timer: bool,
) -> Result<LatencyBenchmarkReport, String> {
    let total_start = Instant::now();
    let (hardware_default_ms, _) = query_timer_bounds_ms();

    let current_pass = measure_sleep_1ms_pass(100, Duration::from_millis(1100));

    let (boosted_pass, p99_speedup_x) =
        if allow_live_timer && !boost_currently_active && current_pass.timer_ms > 0.75 {
            let hold = ScopedTimerHold::acquire(5_000, restore_hold_100ns);
            std::thread::sleep(Duration::from_millis(15));
            let boosted = measure_sleep_1ms_pass(120, Duration::from_millis(600));
            drop(hold);
            let ratio = if boosted.p99_ms > 0.05 {
                (current_pass.p99_ms / boosted.p99_ms).max(0.1)
            } else {
                1.0
            };
            (Some(boosted), Some(ratio))
        } else {
            let ratio = (hardware_default_ms / current_pass.p99_ms.max(0.05)).max(1.0);
            (None, Some(ratio))
        };

    Ok(LatencyBenchmarkReport {
        boost_was_active: boost_currently_active,
        hardware_default_ms,
        current_pass,
        boosted_pass,
        p99_speedup_x,
        elapsed_ms: total_start.elapsed().as_millis() as u64,
    })
}

fn decode_bitmask_cores(mask: u64) -> Vec<u32> {
    let mut out = Vec::new();
    for i in 0..64u32 {
        if (mask & (1u64 << i)) != 0 {
            out.push(i);
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConflictAppInfo {
    pub pid: u32,
    pub exe_name: String,
    pub product_name: String,
    pub severity: String, // "warn" | "info"
    pub reason_en: String,
    pub reason_ru: String,
    pub advice_en: String,
    pub advice_ru: String,
    #[serde(default)]
    pub is_offloaded: bool,
}

struct ConflictSignature {
    exes: &'static [&'static str],
    product_name: &'static str,
    severity: &'static str,
    reason_en: &'static str,
    reason_ru: &'static str,
    advice_en: &'static str,
    advice_ru: &'static str,
}

const CONFLICT_SIGNATURES: &[ConflictSignature] = &[
    ConflictSignature {
        exes: &["nahimicservice.exe", "nahimicsvc64.exe", "nahimic3.exe"],
        product_name: "Nahimic Audio",
        severity: "warn",
        reason_en: "Injects audio hooks & frequently triggers DPC spikes or crashes in DX12 games.",
        reason_ru: "Внедряет аудио-хуки и часто вызывает DPC-спайки или вылеты в DX12-играх.",
        advice_en: "Disable Nahimic service or offload its companion process during gaming.",
        advice_ru: "Отключите службу Nahimic или уведите фоновый процесс на хвостовые ядра.",
    },
    ConflictSignature {
        exes: &["armourycrate.exe", "lightingservice.exe"],
        product_name: "ASUS Armoury Crate / Aura",
        severity: "warn",
        reason_en: "RGB polling service wakes CPU cores frequently, raising idle DPC latency.",
        reason_ru: "Служба опроса RGB регулярно будит ядра CPU и повышает DPC-задержку.",
        advice_en: "Offload to EcoQoS or switch to static motherboard hardware lighting.",
        advice_ru: "Уведите процесс в EcoQoS или используйте статическую аппаратную подсветку.",
    },
    ConflictSignature {
        exes: &["icue.exe", "corsair.service.exe"],
        product_name: "Corsair iCUE",
        severity: "warn",
        reason_en: "Continuous USB HID polling can compete with 4K/8K gaming mice and add micro-stutters.",
        reason_ru: "Постоянный опрос USB HID может конкурировать с игровыми мышами 4K/8K и вызывать статтеры.",
        advice_en: "Save profile to device onboard memory or offload iCUE during Boost.",
        advice_ru: "Сохраните профиль в память устройства или разгрузите iCUE на время Boost.",
    },
    ConflictSignature {
        exes: &["wallpaper32.exe", "wallpaper64.exe"],
        product_name: "Wallpaper Engine",
        severity: "warn",
        reason_en: "Consumes GPU VRAM & frame scheduler time when not paused on fullscreen apps.",
        reason_ru: "Расходует VRAM и ресурсы планировщика GPU, если не ставится на паузу.",
        advice_en: "Set Wallpaper Engine to 'Stop' on fullscreen apps or offload it.",
        advice_ru: "Включите паузу/остановку для полноэкранных игр или уведите в фон.",
    },
    ConflictSignature {
        exes: &["overwolf.exe", "overwolfbrowser.exe"],
        product_name: "Overwolf Overlay",
        severity: "warn",
        reason_en: "Chromium-based overlay hooks DirectX/Vulkan present calls and increases 1% Low jitter.",
        reason_ru: "Оверлей на Chromium перехватывает кадры DirectX/Vulkan и ухудшает 1% Low FPS.",
        advice_en: "Close Overwolf during ranked matches or offload its browser helpers.",
        advice_ru: "Закрывайте Overwolf на время рейтинговых матчей или разгрузите процессы.",
    },
    ConflictSignature {
        exes: &["medal.exe", "medalencoder.exe", "outplayed.exe"],
        product_name: "Medal / Outplayed",
        severity: "warn",
        reason_en: "Continuous background video encoding competes with NVENC/VCN and disk I/O.",
        reason_ru: "Фоновая запись клипов нагружает энкодер GPU и диск.",
        advice_en: "Pause clipping during benchmark or offload encoder helper.",
        advice_ru: "Ставьте запись на паузу при замерах или разгрузите кодировщик.",
    },
    ConflictSignature {
        exes: &["nzxt cam.exe"],
        product_name: "NZXT CAM",
        severity: "warn",
        reason_en: "Sensor polling loops add periodic kernel/DPC spikes on Ryzen & Intel CPUs.",
        reason_ru: "Циклы опроса датчиков создают периодические DPC-спайки.",
        advice_en: "Offload to EcoQoS or close while playing competitive FPS.",
        advice_ru: "Уведите в EcoQoS или закрывайте во время соревновательных FPS.",
    },
    ConflictSignature {
        exes: &["lghub_agent.exe"],
        product_name: "Logitech G HUB",
        severity: "info",
        reason_en: "Background agent polls HID/USB devices; usually harmless but worth checking.",
        reason_ru: "Фоновый агент опрашивает HID/USB-устройства; обычно безопасен, но стоит учитывать.",
        advice_en: "Use On-Board Memory Mode when possible for lowest overhead.",
        advice_ru: "По возможности включите встроенную память мыши для минимальных накладных расходов.",
    },
    ConflictSignature {
        exes: &["rtss.exe", "msiafterburner.exe"],
        product_name: "MSI Afterburner / RTSS",
        severity: "info",
        reason_en: "Monitoring overlay hooks DirectX; aggressive 100 ms sensor polling can cause frame spikes.",
        reason_ru: "Мониторинг внедряется в DirectX; частый опрос датчиков может давать микро-пики.",
        advice_en: "Set hardware polling interval to 1000 ms+ (especially GPU power sensors).",
        advice_ru: "Увеличьте интервал опроса датчиков до 1000 мс+ (особенно датчиков питания GPU).",
    },
];

pub fn detect_conflicting_processes_in_list(procs: &[RunningProcessInfo]) -> Vec<ConflictAppInfo> {
    let mut found = Vec::new();
    let mut seen_products = HashSet::new();

    for proc in procs {
        let lower = proc.name.to_ascii_lowercase();
        for sig in CONFLICT_SIGNATURES {
            if sig.exes.iter().any(|e| *e == lower) {
                if seen_products.insert(sig.product_name) {
                    found.push(ConflictAppInfo {
                        pid: proc.pid,
                        exe_name: proc.name.clone(),
                        product_name: sig.product_name.to_string(),
                        severity: sig.severity.to_string(),
                        reason_en: sig.reason_en.to_string(),
                        reason_ru: sig.reason_ru.to_string(),
                        advice_en: sig.advice_en.to_string(),
                        advice_ru: sig.advice_ru.to_string(),
                        is_offloaded: false,
                    });
                }
                break;
            }
        }
    }

    found.sort_by(|a, b| {
        let sa = if a.severity == "warn" { 0 } else { 1 };
        let sb = if b.severity == "warn" { 0 } else { 1 };
        sa.cmp(&sb)
            .then_with(|| a.product_name.cmp(&b.product_name))
    });
    found
}

#[allow(clippy::too_many_arguments)]
pub fn build_system_audit(
    devices: &[PciDeviceInfo],
    features: &GamingFeaturesStatus,
    timer: &TimerResolutionInfo,
    active_power_guid: Option<&str>,
    active_power_name: Option<&str>,
    mmcss: &MmcssStatus,
    bus_power: &BusPowerStatus,
    running_procs: &[RunningProcessInfo],
) -> SystemAuditReport {
    let mut items = Vec::new();

    // 1. Resizable BAR
    let rebar_ok = features.resizable_bar_enabled == Some(true);
    items.push(AuditCheckItem {
        id: "rebar".to_string(),
        status: if rebar_ok { "ok" } else { "info" }.to_string(),
        title_en: "PCIe Resizable BAR".to_string(),
        title_ru: "PCIe Resizable BAR".to_string(),
        detail_en: if rebar_ok {
            format!(
                "Active ({} MB BAR window)",
                features.resizable_bar_mb.unwrap_or(0)
            )
        } else {
            "256 MB default window (enable Above 4G / ReBAR in BIOS if supported)".to_string()
        },
        detail_ru: if rebar_ok {
            format!(
                "Активен (окно BAR {} МБ)",
                features.resizable_bar_mb.unwrap_or(0)
            )
        } else {
            "Стандартное окно 256 МБ (можно включить в BIOS)".to_string()
        },
        fix_action: None,
        fix_target: None,
    });

    // 2. Discrete GPU MSI Mode
    let gpu = devices.iter().find(|d| d.is_discrete_gpu).or_else(|| {
        devices
            .iter()
            .find(|d| d.category == PciDeviceCategory::Gpu)
    });
    if let Some(gpu_dev) = gpu {
        let msi_ok = gpu_dev.msi_supported == Some(true);
        items.push(AuditCheckItem {
            id: "gpu_msi".to_string(),
            status: if msi_ok { "ok" } else { "warn" }.to_string(),
            title_en: "GPU MSI Mode".to_string(),
            title_ru: "GPU MSI Mode".to_string(),
            detail_en: if msi_ok {
                format!("Enabled on {}", gpu_dev.name)
            } else {
                format!(
                    "Legacy IRQ active on {} — MSI lowers DPC latency",
                    gpu_dev.name
                )
            },
            detail_ru: if msi_ok {
                format!("Включён на {}", gpu_dev.name)
            } else {
                format!("Выключен на {} — MSI снижает DPC-задержку", gpu_dev.name)
            },
            fix_action: if msi_ok {
                None
            } else {
                Some("enable_gpu_msi".to_string())
            },
            fix_target: if msi_ok {
                None
            } else {
                Some(gpu_dev.registry_path.clone())
            },
        });

        // 3. GPU IRQ affinity check (respecting Policy 3 & 5)
        let override_cores = gpu_dev
            .assignment_mask
            .map(decode_bitmask_cores)
            .unwrap_or_default();
        let temporal_cores = gpu_dev
            .active_target_mask
            .map(decode_bitmask_cores)
            .unwrap_or_default();
        let irq_cpu0_only = (gpu_dev.device_policy == Some(4) && override_cores.contains(&0))
            || (!matches!(gpu_dev.device_policy, Some(3) | Some(4) | Some(5))
                && !temporal_cores.is_empty()
                && temporal_cores.iter().all(|&c| c == 0));

        items.push(AuditCheckItem {
            id: "gpu_irq".to_string(),
            status: if irq_cpu0_only { "warn" } else { "ok" }.to_string(),
            title_en: "GPU IRQ Affinity".to_string(),
            title_ru: "Маршрут прерываний GPU".to_string(),
            detail_en: if irq_cpu0_only {
                "GPU interrupts are routed only to CPU 0 (shares core with OS timers)".to_string()
            } else if gpu_dev.device_policy == Some(4) && !override_cores.is_empty() {
                format!(
                    "Pinned cleanly to CPU {}",
                    override_cores
                        .iter()
                        .map(|c| c.to_string())
                        .collect::<Vec<_>>()
                        .join(",")
                )
            } else {
                "Not bottlenecked on CPU 0".to_string()
            },
            detail_ru: if irq_cpu0_only {
                "Прерывания GPU идут только на CPU 0 (делит ядро с таймером ОС)".to_string()
            } else if gpu_dev.device_policy == Some(4) && !override_cores.is_empty() {
                format!(
                    "Вынесены на CPU {}",
                    override_cores
                        .iter()
                        .map(|c| c.to_string())
                        .collect::<Vec<_>>()
                        .join(",")
                )
            } else {
                "Не упирается в CPU 0".to_string()
            },
            fix_action: if irq_cpu0_only {
                Some("move_gpu_irq".to_string())
            } else {
                None
            },
            fix_target: if irq_cpu0_only {
                Some(gpu_dev.registry_path.clone())
            } else {
                None
            },
        });
    }

    // 4. Windows Game Mode
    let gm_ok = features.game_mode_enabled == Some(true);
    items.push(AuditCheckItem {
        id: "game_mode".to_string(),
        status: if gm_ok { "ok" } else { "info" }.to_string(),
        title_en: "Windows Game Mode".to_string(),
        title_ru: "Игровой режим Windows".to_string(),
        detail_en: if gm_ok {
            "Enabled — prioritizes foreground game scheduling".to_string()
        } else {
            "Disabled in GameBar settings".to_string()
        },
        detail_ru: if gm_ok {
            "Включён — приоритезирует потоки активной игры".to_string()
        } else {
            "Отключён в параметрах Windows".to_string()
        },
        fix_action: if gm_ok {
            None
        } else {
            Some("enable_game_mode".to_string())
        },
        fix_target: None,
    });

    // 5. Win11 GlobalTimerResolutionRequests
    let global_timer_ok = timer.global_timer_requests_enabled == Some(true);
    items.push(AuditCheckItem {
        id: "global_timer".to_string(),
        status: if global_timer_ok { "ok" } else { "warn" }.to_string(),
        title_en: "Win11 Global Timer Requests".to_string(),
        title_ru: "Win11 GlobalTimerResolutionRequests".to_string(),
        detail_en: if global_timer_ok {
            "Enabled (1) — game receives full 0.500 ms precision".to_string()
        } else {
            "Unset — recommended on Win11 so games benefit from 0.500 ms timer".to_string()
        },
        detail_ru: if global_timer_ok {
            "Включён (1) — игры получают полный квант 0.500 мс".to_string()
        } else {
            "Не задан — нужен на Win11, чтобы таймер 0.500 мс действовал на игру".to_string()
        },
        fix_action: if global_timer_ok {
            None
        } else {
            Some("enable_global_timer".to_string())
        },
        fix_target: None,
    });

    // 6. Active Power Plan
    let is_power_saver = active_power_guid
        .map(|g| g.eq_ignore_ascii_case(POWER_SAVER_GUID))
        .unwrap_or(false);
    let plan_label = active_power_name.unwrap_or("Windows Plan");
    items.push(AuditCheckItem {
        id: "power_plan".to_string(),
        status: if is_power_saver { "warn" } else { "ok" }.to_string(),
        title_en: "Power Plan".to_string(),
        title_ru: "Схема электропитания".to_string(),
        detail_en: if is_power_saver {
            format!(
                "Power Saver active ({}) — throttles CPU boost clocks",
                plan_label
            )
        } else {
            format!("Active: {}", plan_label)
        },
        detail_ru: if is_power_saver {
            format!(
                "Активна экономия энергии ({}) — режет частоты CPU",
                plan_label
            )
        } else {
            format!("Активна: {}", plan_label)
        },
        fix_action: if is_power_saver {
            Some("boost_power_plan".to_string())
        } else {
            None
        },
        fix_target: None,
    });

    // 7. MMCSS & Network Throttling Index
    items.push(AuditCheckItem {
        id: "mmcss".to_string(),
        status: if mmcss.is_optimal { "ok" } else { "warn" }.to_string(),
        title_en: "MMCSS & Network Throttling".to_string(),
        title_ru: "MMCSS и сетевой троттлинг".to_string(),
        detail_en: if mmcss.is_optimal {
            "NetworkThrottlingIndex disabled · Games task High Priority (6)".to_string()
        } else {
            "Default Windows multimedia throttling — gaming optimization removes packet throttling"
                .to_string()
        },
        detail_ru: if mmcss.is_optimal {
            "NetworkThrottlingIndex отключён · Tasks\\Games High Priority (6)".to_string()
        } else {
            "Стандартный троттлинг мультимедиа ОС — оптимизация убирает паузы сетевых пакетов"
                .to_string()
        },
        fix_action: if mmcss.is_optimal {
            None
        } else {
            Some("optimize_mmcss".to_string())
        },
        fix_target: None,
    });

    // 8. USB Selective Suspend, PCIe ASPM & CPU Core Parking
    let bus_ok = bus_power.usb_optimal && bus_power.pcie_optimal && bus_power.core_parking_optimal;
    items.push(AuditCheckItem {
        id: "bus_power".to_string(),
        status: if bus_ok { "ok" } else { "warn" }.to_string(),
        title_en: "CPU Core Parking, USB & PCIe Power".to_string(),
        title_ru: "Парковка ядер, USB и PCIe ASPM".to_string(),
        detail_en: if bus_ok {
            "Core Parking 100% Unparked · USB Suspend OFF · PCIe ASPM OFF (AC)".to_string()
        } else {
            format!(
                "Power saving active (CorePark={}, USB={}, ASPM={}) — causes wakeup & IRQ micro-stutters",
                if bus_power.core_parking_optimal {
                    "OFF"
                } else {
                    "ON"
                },
                if bus_power.usb_optimal { "OFF" } else { "ON" },
                if bus_power.pcie_optimal { "OFF" } else { "ON" }
            )
        },
        detail_ru: if bus_ok {
            "Парковка ядер 100% откл. · USB ВЫКЛ · PCIe ASPM ВЫКЛ (от сети)".to_string()
        } else {
            format!(
                "Активно энергосбережение (Ядра={}, USB={}, ASPM={}) — вызывает микро-лаги пробуждения",
                if bus_power.core_parking_optimal {
                    "100%"
                } else {
                    "Парк."
                },
                if bus_power.usb_optimal {
                    "ВЫКЛ"
                } else {
                    "ВКЛ"
                },
                if bus_power.pcie_optimal {
                    "ВЫКЛ"
                } else {
                    "ВКЛ"
                }
            )
        },
        fix_action: if bus_ok {
            None
        } else {
            Some("optimize_bus_power".to_string())
        },
        fix_target: None,
    });

    // 9. Windows GameDVR Background Recording
    let dvr_off = !features.game_dvr_enabled;
    items.push(AuditCheckItem {
        id: "game_dvr".to_string(),
        status: if dvr_off { "ok" } else { "warn" }.to_string(),
        title_en: "GameDVR Background Recording".to_string(),
        title_ru: "Фоновая запись GameDVR".to_string(),
        detail_en: if dvr_off {
            "Disabled — zero background Xbox Game Bar GPU/capture overhead".to_string()
        } else {
            "Enabled — background capture can consume 3-8% GPU and add input lag".to_string()
        },
        detail_ru: if dvr_off {
            "Отключена — нет фоновой нагрузки Xbox Game Bar на GPU".to_string()
        } else {
            "Включена — фоновая запись отъедает 3-8% GPU и добавляет инпут-лаг".to_string()
        },
        fix_action: if dvr_off {
            None
        } else {
            Some("disable_game_dvr".to_string())
        },
        fix_target: None,
    });

    // 10. Primary Display Refresh Rate Check
    if let Some((cur_hz, max_hz)) = query_primary_display_refresh_hz() {
        let hz_ok = cur_hz >= max_hz || max_hz == 0;
        items.push(AuditCheckItem {
            id: "display_hz".to_string(),
            status: if hz_ok { "ok" } else { "warn" }.to_string(),
            title_en: "Display Refresh Rate".to_string(),
            title_ru: "Частота обновления монитора".to_string(),
            detail_en: if hz_ok {
                format!("Running at native maximum ({cur_hz} Hz)")
            } else {
                format!("Set to {cur_hz} Hz, but your monitor supports {max_hz} Hz! Change in Display Settings.")
            },
            detail_ru: if hz_ok {
                format!("Работает на максимуме ({cur_hz} Гц)")
            } else {
                format!("Выбрано {cur_hz} Гц, но монитор поддерживает {max_hz} Гц! Повысьте в параметрах экрана.")
            },
            fix_action: None,
            fix_target: None,
        });
    }

    // 11. VBS / HVCI (Memory Integrity) — Read-Only Informational Audit
    let hvci_enabled = matches!(
        read_registry_value_raw(
            RegistryHive::Hklm,
            "SYSTEM\\CurrentControlSet\\Control\\DeviceGuard\\Scenarios\\HypervisorEnforcedCodeIntegrity",
            "Enabled"
        ),
        Ok(Some(RegistryValueData::Dword(1)))
    );
    items.push(AuditCheckItem {
        id: "hvci_vbs".to_string(),
        status: if hvci_enabled { "info" } else { "ok" }.to_string(),
        title_en: "Memory Integrity (VBS / HVCI)".to_string(),
        title_ru: "Целостность памяти (VBS / HVCI)".to_string(),
        detail_en: if hvci_enabled {
            "Enabled (extra security, can reduce FPS by 5–10% on Windows 11). Toggle manually in Windows Security if desired.".to_string()
        } else {
            "Disabled — zero hypervisor overhead on gaming frame times".to_string()
        },
        detail_ru: if hvci_enabled {
            "Включена (защита ОС, может снижать FPS на 5–10% в Win11). Отключается вручную в «Безопасности Windows».".to_string()
        } else {
            "Отключена — нет потерь FPS от виртуализации ядра".to_string()
        },
        fix_action: None,
        fix_target: None,
    });

    // 12. HAGS (Hardware-Accelerated GPU Scheduling)
    let hags_on = features.hags_enabled == Some(true);
    items.push(AuditCheckItem {
        id: "hags".to_string(),
        status: if hags_on { "ok" } else { "info" }.to_string(),
        title_en: "HAGS (GPU Scheduling)".to_string(),
        title_ru: "HAGS (Планирование GPU)".to_string(),
        detail_en: if hags_on {
            "Enabled (HwSchMode=2) — required for DLSS Frame Generation".to_string()
        } else {
            "Disabled or unset — enable for DLSS Frame Generation / modern DX12 titles".to_string()
        },
        detail_ru: if hags_on {
            "Включён (HwSchMode=2) — необходим для DLSS Frame Generation".to_string()
        } else {
            "Выключен — нужен для DLSS Frame Generation и современных DX12-игр".to_string()
        },
        fix_action: if hags_on {
            None
        } else {
            Some("enable_hags".to_string())
        },
        fix_target: None,
    });

    // 13. PCIe Link Width / Speed for primary discrete GPU
    if let Some(gpu_dev) = gpu {
        if let (Some(cur_w), Some(max_w)) = (gpu_dev.pcie_link_width, gpu_dev.pcie_max_link_width) {
            let cur_s = gpu_dev.pcie_link_speed.unwrap_or(0);
            let max_s = gpu_dev.pcie_max_link_speed.unwrap_or(0);
            let width_ok = cur_w >= max_w;
            let gen_en = if cur_s > 0 && max_s > 0 && cur_s != max_s {
                format!("PCIe Gen{cur_s} (max Gen{max_s}) x{cur_w}")
            } else if cur_s > 0 {
                format!("PCIe Gen{cur_s} x{cur_w}")
            } else {
                format!("x{cur_w}")
            };
            items.push(AuditCheckItem {
                id: "pcie_link".to_string(),
                status: if width_ok { "ok" } else { "warn" }.to_string(),
                title_en: "GPU PCIe Link Speed".to_string(),
                title_ru: "Шина PCIe видеокарты".to_string(),
                detail_en: if width_ok {
                    format!("Running at {gen_en} (max x{max_w})")
                } else {
                    format!(
                        "Link width degraded: {gen_en} active vs x{max_w} max (check slot/M.2 lane sharing)"
                    )
                },
                detail_ru: if width_ok {
                    format!("Активен режим {gen_en} (макс. x{max_w})")
                } else {
                    format!(
                        "Линия урезана: {gen_en} вместо x{max_w} (проверьте слот или общие линии M.2)"
                    )
                },
                fix_action: None,
                fix_target: None,
            });
        }
    }

    // 14. RAM XMP/EXPO & Dual-Channel Check (SMBIOS Type 17)
    if let Some(mem_info) = read_smbios_memory_summary() {
        let xmp_off = mem_info.configured_mts > 0
            && mem_info.rated_mts > 0
            && mem_info.configured_mts < mem_info.rated_mts;
        let single_dimm = mem_info.populated_dimms == 1
            && mem_info.total_dimms >= 2
            && !mem_info.generation.starts_with("LP");
        let status = if xmp_off || single_dimm { "warn" } else { "ok" };
        let gen_lbl = mem_info.generation.as_str();
        let detail_en = if xmp_off {
            format!(
                "{gen_lbl} running at {} MT/s (rated {} MT/s) — enable XMP/EXPO in BIOS",
                mem_info.configured_mts, mem_info.rated_mts
            )
        } else if single_dimm {
            format!(
                "Single {gen_lbl} DIMM detected ({} MT/s) — dual-channel improves 1% Low FPS",
                mem_info.configured_mts
            )
        } else {
            format!(
                "{}x {gen_lbl} @ {} MT/s",
                mem_info.populated_dimms, mem_info.configured_mts
            )
        };
        let detail_ru = if xmp_off {
            format!(
                "{gen_lbl} работает на {} MT/s (паспорт {} MT/s) — включите XMP/EXPO в BIOS",
                mem_info.configured_mts, mem_info.rated_mts
            )
        } else if single_dimm {
            format!(
                "Один модуль {gen_lbl} ({} MT/s) — двухканал ощутимо поднимает 1% Low FPS",
                mem_info.configured_mts
            )
        } else {
            format!(
                "{}x {gen_lbl} @ {} MT/s",
                mem_info.populated_dimms, mem_info.configured_mts
            )
        };
        items.push(AuditCheckItem {
            id: "ram_xmp".to_string(),
            status: status.to_string(),
            title_en: "RAM XMP/EXPO & Channels".to_string(),
            title_ru: "Память XMP/EXPO и каналы".to_string(),
            detail_en,
            detail_ru,
            fix_action: None,
            fix_target: None,
        });
    }

    // 15. Active Windows Startup Entries Check
    let startup_count = count_active_startup_apps();
    let startup_ok = startup_count < 10;
    items.push(AuditCheckItem {
        id: "startup_apps".to_string(),
        status: if startup_ok { "ok" } else { "warn" }.to_string(),
        title_en: "Startup Apps Impact".to_string(),
        title_ru: "Автозагрузка Windows".to_string(),
        detail_en: if startup_ok {
            format!("{startup_count} active Run entry/entries (clean)")
        } else {
            format!("{startup_count} active startup apps — consider disabling unused entries in Task Manager")
        },
        detail_ru: if startup_ok {
            format!("Активно записей автозагрузки: {startup_count} (норма)")
        } else {
            format!("В автозагрузке {startup_count} программ — отключите лишние в Диспетчере задач")
        },
        fix_action: None,
        fix_target: None,
    });

    // 16. Conflicting Overlays & RGB Background Utilities
    let conflicts = detect_conflicting_processes_in_list(running_procs);
    let warn_conflicts: Vec<&ConflictAppInfo> =
        conflicts.iter().filter(|c| c.severity == "warn").collect();
    let conflict_status = if !warn_conflicts.is_empty() {
        "warn"
    } else if !conflicts.is_empty() {
        "info"
    } else {
        "ok"
    };
    let conflict_names = conflicts
        .iter()
        .map(|c| c.product_name.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    items.push(AuditCheckItem {
        id: "conflict_apps".to_string(),
        status: conflict_status.to_string(),
        title_en: "Overlays & RGB Conflicts".to_string(),
        title_ru: "Конфликты оверлеев и RGB".to_string(),
        detail_en: if conflicts.is_empty() {
            "No known DPC-heavy overlays or RGB utilities detected".to_string()
        } else {
            format!(
                "Detected {}: {conflict_names} (review in BG Radar)",
                conflicts.len()
            )
        },
        detail_ru: if conflicts.is_empty() {
            "Конфликтующих оверлеев и RGB-утилит не обнаружено".to_string()
        } else {
            format!(
                "Обнаружено {}: {conflict_names} (см. Фон-радар)",
                conflicts.len()
            )
        },
        fix_action: None,
        fix_target: None,
    });

    let passed = items.iter().filter(|i| i.status == "ok").count();
    let total = items.len();
    SystemAuditReport {
        passed,
        total,
        items,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmbiosMemorySummary {
    pub total_dimms: usize,
    pub populated_dimms: usize,
    pub configured_mts: u32,
    pub rated_mts: u32,
    pub generation: String,
}

pub fn parse_smbios_memory_devices(raw_rsmb: &[u8]) -> Option<SmbiosMemorySummary> {
    if raw_rsmb.len() < 8 {
        return None;
    }
    let table_len =
        u32::from_le_bytes([raw_rsmb[4], raw_rsmb[5], raw_rsmb[6], raw_rsmb[7]]) as usize;
    let end = raw_rsmb.len().min(8usize.saturating_add(table_len));
    let mut offset = 8usize;
    let mut total_dimms = 0usize;
    let mut populated_dimms = 0usize;
    let mut max_rated = 0u32;
    let mut max_configured = 0u32;
    let mut mem_type_code = 0u8;

    while offset + 4 <= end {
        let entry_type = raw_rsmb[offset];
        let entry_len = raw_rsmb[offset + 1] as usize;
        if entry_len < 4 || offset + entry_len > end {
            break;
        }
        if entry_type == 17 && entry_len >= 0x17 {
            total_dimms += 1;
            let size_raw = u16::from_le_bytes([raw_rsmb[offset + 0x0C], raw_rsmb[offset + 0x0D]]);
            let mut populated = size_raw != 0 && size_raw != 0xFFFF;
            if size_raw == 0x7FFF && entry_len >= 0x20 {
                let ext = u32::from_le_bytes([
                    raw_rsmb[offset + 0x1C],
                    raw_rsmb[offset + 0x1D],
                    raw_rsmb[offset + 0x1E],
                    raw_rsmb[offset + 0x1F],
                ]);
                populated = ext > 0;
            }
            if populated {
                populated_dimms += 1;
                let t = raw_rsmb[offset + 0x12];
                if t != 0 {
                    mem_type_code = t;
                }
                let speed =
                    u16::from_le_bytes([raw_rsmb[offset + 0x15], raw_rsmb[offset + 0x16]]) as u32;
                let rated = if speed != 0 && speed != 0xFFFF {
                    speed
                } else {
                    0
                };
                let configured = if entry_len >= 0x22 {
                    let cs = u16::from_le_bytes([raw_rsmb[offset + 0x20], raw_rsmb[offset + 0x21]])
                        as u32;
                    if cs != 0 && cs != 0xFFFF {
                        cs
                    } else {
                        rated
                    }
                } else {
                    rated
                };
                max_rated = max_rated.max(rated);
                max_configured = max_configured.max(configured);
            }
        }
        // Advance past formatted section + double-null string terminator.
        let mut str_pos = offset + entry_len;
        while str_pos + 1 < end {
            if raw_rsmb[str_pos] == 0 && raw_rsmb[str_pos + 1] == 0 {
                str_pos += 2;
                break;
            }
            str_pos += 1;
        }
        if str_pos <= offset {
            break;
        }
        offset = str_pos;
    }

    if populated_dimms == 0 {
        return None;
    }
    let generation = match mem_type_code {
        0x18 => "DDR3",
        0x1A => "DDR4",
        0x1E => "LPDDR4",
        0x22 => "DDR5",
        0x23 => "LPDDR5",
        0x24 => "LPDDR5X",
        _ => "DDR",
    }
    .to_string();
    Some(SmbiosMemorySummary {
        total_dimms,
        populated_dimms,
        configured_mts: max_configured,
        rated_mts: max_rated,
        generation,
    })
}

fn read_smbios_memory_summary() -> Option<SmbiosMemorySummary> {
    unsafe {
        let needed = GetSystemFirmwareTable(RSMB, 0, None);
        if !(8..=2 * 1024 * 1024).contains(&needed) {
            return None;
        }
        let mut buf = vec![0u8; needed as usize];
        let written = GetSystemFirmwareTable(RSMB, 0, Some(&mut buf));
        if written < 8 {
            return None;
        }
        buf.truncate(written as usize);
        parse_smbios_memory_devices(&buf)
    }
}

fn count_active_startup_apps() -> usize {
    const RUN_KEYS: [&str; 2] = [
        "Software\\Microsoft\\Windows\\CurrentVersion\\Run",
        "Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run",
    ];
    const APPROVED_KEYS: [&str; 2] = [
        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run",
        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32",
    ];

    let mut disabled = HashSet::new();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for approved_key in APPROVED_KEYS {
            for (name, _, bytes) in enumerate_registry_values(root, approved_key, 64) {
                if bytes.first().is_some_and(|&b| (b & 1) == 1) {
                    disabled.insert(name.to_ascii_lowercase());
                }
            }
        }
    }

    let mut active = HashSet::new();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for run_key in RUN_KEYS {
            for (name, _, _) in enumerate_registry_values(root, run_key, 0) {
                let lower = name.to_ascii_lowercase();
                if !disabled.contains(&lower) {
                    active.insert(lower);
                }
            }
        }
    }
    active.len()
}

fn query_primary_display_refresh_hz() -> Option<(u32, u32)> {
    unsafe {
        let mut current = DEVMODEW {
            dmSize: std::mem::size_of::<DEVMODEW>() as u16,
            ..Default::default()
        };
        if !EnumDisplaySettingsExW(
            PCWSTR::null(),
            ENUM_CURRENT_SETTINGS,
            &mut current,
            ENUM_DISPLAY_SETTINGS_FLAGS(0),
        )
        .as_bool()
        {
            return None;
        }
        let cur_w = current.dmPelsWidth;
        let cur_h = current.dmPelsHeight;
        let cur_bpp = current.dmBitsPerPel;
        let cur_hz = current.dmDisplayFrequency;
        let mut max_hz = cur_hz;
        let mut mode_idx = 0u32;
        loop {
            let mut mode = DEVMODEW {
                dmSize: std::mem::size_of::<DEVMODEW>() as u16,
                ..Default::default()
            };
            if !EnumDisplaySettingsExW(
                PCWSTR::null(),
                ENUM_DISPLAY_SETTINGS_MODE(mode_idx),
                &mut mode,
                ENUM_DISPLAY_SETTINGS_FLAGS(0),
            )
            .as_bool()
            {
                break;
            }
            if mode.dmPelsWidth == cur_w
                && mode.dmPelsHeight == cur_h
                && mode.dmBitsPerPel == cur_bpp
            {
                max_hz = max_hz.max(mode.dmDisplayFrequency);
            }
            mode_idx += 1;
            if mode_idx > 2048 {
                break;
            }
        }
        Some((cur_hz, max_hz))
    }
}

const DEFAULT_STALE_SHADER_DAYS: u64 = 30;
const LOW_DISK_FREE_GB_THRESHOLD: f64 = 15.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShaderCacheEntry {
    pub id: String,
    pub vendor: String,
    pub label: String,
    pub path: String,
    pub size_mb: f64,
    pub file_count: usize,
    #[serde(default)]
    pub stale_mb: f64,
    #[serde(default)]
    pub stale_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShaderCacheSummary {
    pub total_mb: f64,
    pub total_files: usize,
    #[serde(default)]
    pub total_stale_mb: f64,
    #[serde(default)]
    pub total_stale_files: usize,
    #[serde(default)]
    pub stale_days_threshold: u64,
    #[serde(default)]
    pub disk_free_gb: Option<f64>,
    #[serde(default)]
    pub disk_low_warning: bool,
    pub entries: Vec<ShaderCacheEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShaderCleanResult {
    pub dry_run: bool,
    pub freed_mb: f64,
    pub deleted_files: usize,
    pub skipped_locked_files: usize,
    pub message: String,
}

fn shader_cache_targets() -> Vec<(&'static str, &'static str, &'static str, PathBuf, PathBuf)> {
    let mut out = Vec::new();
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let root = PathBuf::from(local_app_data);
        out.extend([
            (
                "nvidia_dxcache",
                "NVIDIA",
                "DXCache (DirectX)",
                root.clone(),
                root.join("NVIDIA").join("DXCache"),
            ),
            (
                "nvidia_glcache",
                "NVIDIA",
                "GLCache (OpenGL/Vulkan)",
                root.clone(),
                root.join("NVIDIA").join("GLCache"),
            ),
            (
                "nvidia_compute_cache",
                "NVIDIA",
                "ComputeCache (CUDA/Compute)",
                root.clone(),
                root.join("NVIDIA").join("ComputeCache"),
            ),
            (
                "nvidia_nv_cache_local",
                "NVIDIA",
                "NV_Cache (Local)",
                root.clone(),
                root.join("NVIDIA").join("NV_Cache"),
            ),
            (
                "amd_dxcache",
                "AMD",
                "DxCache (DirectX)",
                root.clone(),
                root.join("AMD").join("DxCache"),
            ),
            (
                "amd_dxccache",
                "AMD",
                "DxcCache (DX12 Modern)",
                root.clone(),
                root.join("AMD").join("DxcCache"),
            ),
            (
                "amd_glcache",
                "AMD",
                "GLCache (OpenGL)",
                root.clone(),
                root.join("AMD").join("GLCache"),
            ),
            (
                "amd_vkcache",
                "AMD",
                "VkCache (Vulkan)",
                root.clone(),
                root.join("AMD").join("VkCache"),
            ),
            (
                "intel_shadercache",
                "Intel",
                "ShaderCache",
                root.clone(),
                root.join("Intel").join("ShaderCache"),
            ),
            (
                "windows_d3d",
                "DirectX",
                "D3DSCache",
                root.clone(),
                root.join("D3DSCache"),
            ),
        ]);
    }
    if let Some(program_data) = std::env::var_os("PROGRAMDATA") {
        let pd_root = PathBuf::from(program_data);
        out.push((
            "nvidia_nv_cache_pd",
            "NVIDIA",
            "NV_Cache (ProgramData)",
            pd_root.clone(),
            pd_root.join("NVIDIA Corporation").join("NV_Cache"),
        ));
    }
    out
}

pub fn compute_stale_shader_cutoff(now_unix: i64, gpu_driver_date_unix: Option<i64>) -> i64 {
    let age_cutoff = now_unix.saturating_sub((DEFAULT_STALE_SHADER_DAYS * 86_400) as i64);
    if let Some(drv_ts) = gpu_driver_date_unix {
        // If GPU driver was installed/released more recently than 30 days ago (and not in the future),
        // shader cache files older than the driver are obsolete from the previous driver version.
        if drv_ts > age_cutoff && drv_ts <= now_unix {
            return drv_ts;
        }
    }
    age_cutoff
}

fn file_modified_unix(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

fn query_disk_free_gb(dir: &Path) -> Option<f64> {
    let wide = to_wide_null(&dir.to_string_lossy());
    let mut free_avail: u64 = 0;
    unsafe {
        if GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut free_avail), None, None).is_ok() {
            return Some((free_avail as f64) / (1024.0 * 1024.0 * 1024.0));
        }
    }
    None
}

fn metadata_is_symlink_or_reparse(meta: &fs::Metadata) -> bool {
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

fn is_symlink_or_reparse(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return true;
    };
    metadata_is_symlink_or_reparse(&meta)
}

/// Validates that `target` and EVERY ancestor component from `base_root` down to `target`
/// contains no symlink/junction reparse point, and that `canonicalize(target)` stays strictly
/// inside `canonicalize(base_root)`.
pub fn validate_safe_cache_root(base_root: &Path, target: &Path) -> Option<PathBuf> {
    if !base_root.exists() || !target.exists() {
        return None;
    }
    if is_symlink_or_reparse(base_root) {
        return None;
    }
    let rel = target.strip_prefix(base_root).ok()?;
    let mut cursor = base_root.to_path_buf();
    for comp in rel.components() {
        if !matches!(comp, std::path::Component::Normal(_)) {
            return None;
        }
        cursor.push(comp);
        if is_symlink_or_reparse(&cursor) {
            return None;
        }
    }
    let canon_base = fs::canonicalize(base_root).ok()?;
    let canon_target = fs::canonicalize(target).ok()?;
    if canon_target == canon_base || !canon_target.starts_with(&canon_base) {
        return None;
    }
    if !canon_target.is_dir() {
        return None;
    }
    Some(canon_target)
}

/// Deletes a regular file via a Win32 handle opened with `FILE_FLAG_OPEN_REPARSE_POINT`
/// after confirming via `GetFinalPathNameByHandleW` that the opened file handle still resides
/// strictly within `canon_root` (mitigating elevated parent-junction TOCTOU races).
fn delete_file_confined(path: &Path, canon_root: &Path) -> bool {
    const WIN32_DELETE_ACCESS: u32 = 0x0001_0000;
    let wide = to_wide_null(&path.to_string_lossy());
    unsafe {
        let Ok(handle) = CreateFileW(
            PCWSTR(wide.as_ptr()),
            WIN32_DELETE_ACCESS,
            FILE_SHARE_NONE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT,
            None,
        ) else {
            return false;
        };

        let mut final_buf = [0u16; 1024];
        let len = GetFinalPathNameByHandleW(handle, &mut final_buf, FILE_NAME_NORMALIZED) as usize;
        let confined = if len > 0 && len < final_buf.len() {
            let final_path = PathBuf::from(String::from_utf16_lossy(&final_buf[..len]));
            final_path.starts_with(canon_root)
        } else {
            false
        };

        let ok = if confined {
            let disp = FILE_DISPOSITION_INFO {
                DeleteFile: true.into(),
            };
            SetFileInformationByHandle(
                handle,
                FileDispositionInfo,
                &disp as *const FILE_DISPOSITION_INFO as *const c_void,
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
            .is_ok()
        } else {
            false
        };
        let _ = CloseHandle(handle);
        ok
    }
}

fn dir_size_and_stale_counts(
    dir: &Path,
    depth: usize,
    stale_cutoff_unix: i64,
) -> (u64, usize, u64, usize) {
    if depth > MAX_FS_WALK_DEPTH || is_symlink_or_reparse(dir) {
        return (0, 0, 0, 0);
    }
    let mut bytes = 0u64;
    let mut files = 0usize;
    let mut stale_bytes = 0u64;
    let mut stale_files = 0usize;
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0, 0, 0);
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if metadata_is_symlink_or_reparse(&meta) {
            continue;
        }
        if meta.is_dir() {
            let (b, c, sb, sc) = dir_size_and_stale_counts(&p, depth + 1, stale_cutoff_unix);
            bytes = bytes.saturating_add(b);
            files += c;
            stale_bytes = stale_bytes.saturating_add(sb);
            stale_files += sc;
        } else if meta.is_file() {
            let len = meta.len();
            bytes = bytes.saturating_add(len);
            files += 1;
            if file_modified_unix(&meta).is_some_and(|ts| ts < stale_cutoff_unix) {
                stale_bytes = stale_bytes.saturating_add(len);
                stale_files += 1;
            }
        }
    }
    (bytes, files, stale_bytes, stale_files)
}

pub fn inspect_shader_caches(gpu_driver_date_unix: Option<i64>) -> ShaderCacheSummary {
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let stale_cutoff = compute_stale_shader_cutoff(now_unix, gpu_driver_date_unix);
    let disk_free_gb = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .and_then(|p| query_disk_free_gb(&p))
        .map(|gb| (gb * 10.0).round() / 10.0);
    let disk_low_warning = disk_free_gb.is_some_and(|gb| gb < LOW_DISK_FREE_GB_THRESHOLD);

    let mut entries = Vec::new();
    let mut total_bytes = 0u64;
    let mut total_files = 0usize;
    let mut total_stale_bytes = 0u64;
    let mut total_stale_files = 0usize;

    for (id, vendor, label, base_root, path) in shader_cache_targets() {
        let Some(safe_root) = validate_safe_cache_root(&base_root, &path) else {
            continue;
        };
        let (bytes, count, stale_b, stale_c) =
            dir_size_and_stale_counts(&safe_root, 0, stale_cutoff);
        total_bytes = total_bytes.saturating_add(bytes);
        total_files += count;
        total_stale_bytes = total_stale_bytes.saturating_add(stale_b);
        total_stale_files += stale_c;
        entries.push(ShaderCacheEntry {
            id: id.to_string(),
            vendor: vendor.to_string(),
            label: label.to_string(),
            path: path.to_string_lossy().to_string(),
            size_mb: (bytes as f64) / (1024.0 * 1024.0),
            file_count: count,
            stale_mb: (stale_b as f64) / (1024.0 * 1024.0),
            stale_files: stale_c,
        });
    }

    ShaderCacheSummary {
        total_mb: (total_bytes as f64) / (1024.0 * 1024.0),
        total_files,
        total_stale_mb: (total_stale_bytes as f64) / (1024.0 * 1024.0),
        total_stale_files,
        stale_days_threshold: DEFAULT_STALE_SHADER_DAYS,
        disk_free_gb,
        disk_low_warning,
        entries,
    }
}

fn clean_files_recursive(
    canon_root: &Path,
    dir: &Path,
    depth: usize,
    stale_cutoff_unix: Option<i64>,
    freed: &mut u64,
    deleted: &mut usize,
    skipped: &mut usize,
) {
    if depth > MAX_FS_WALK_DEPTH || is_symlink_or_reparse(dir) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            *skipped += 1;
            continue;
        };
        if metadata_is_symlink_or_reparse(&meta) {
            *skipped += 1;
            continue;
        }
        if meta.is_dir() {
            clean_files_recursive(
                canon_root,
                &p,
                depth + 1,
                stale_cutoff_unix,
                freed,
                deleted,
                skipped,
            );
            continue;
        }
        if !meta.is_file() {
            *skipped += 1;
            continue;
        }
        if let Some(cutoff) = stale_cutoff_unix {
            let is_stale = file_modified_unix(&meta).is_some_and(|ts| ts < cutoff);
            if !is_stale {
                *skipped += 1;
                continue;
            }
        }
        let size = meta.len();
        if delete_file_confined(&p, canon_root) {
            *freed = freed.saturating_add(size);
            *deleted += 1;
        } else {
            *skipped += 1;
        }
    }
}

pub fn clean_shader_caches(
    safety: &SafetyVault,
    is_en: bool,
    target_ids: Option<&[String]>,
    stale_only: bool,
    gpu_driver_date_unix: Option<i64>,
) -> ShaderCleanResult {
    let filter_ids: Option<HashSet<&str>> = target_ids
        .filter(|ids| !ids.is_empty())
        .map(|ids| ids.iter().map(String::as_str).collect());
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let cutoff = if stale_only {
        Some(compute_stale_shader_cutoff(now_unix, gpu_driver_date_unix))
    } else {
        None
    };
    let dry_run = safety.is_dry_run();
    if dry_run {
        let summary = inspect_shader_caches(gpu_driver_date_unix);
        let (total_files, total_mb) = if let Some(ref wanted) = filter_ids {
            summary
                .entries
                .iter()
                .filter(|e| wanted.contains(e.id.as_str()))
                .fold((0usize, 0.0f64), |(f, m), e| {
                    if stale_only {
                        (f + e.stale_files, m + e.stale_mb)
                    } else {
                        (f + e.file_count, m + e.size_mb)
                    }
                })
        } else if stale_only {
            (summary.total_stale_files, summary.total_stale_mb)
        } else {
            (summary.total_files, summary.total_mb)
        };
        let mode_en = if stale_only { "stale " } else { "" };
        let mode_ru = if stale_only {
            "устаревших "
        } else {
            ""
        };
        let msg = if is_en {
            format!(
                "[Dry-Run] Would clean {total_files} {mode_en}shader cache file(s) (~{total_mb:.1} MB)."
            )
        } else {
            format!(
                "[Dry-Run] Очистил бы {total_files} {mode_ru}файл(ов) шейдеров (~{total_mb:.1} МБ)."
            )
        };
        safety.record_log(
            "gpu",
            if stale_only {
                "Clean Stale Shader Cache (Dry-Run)"
            } else {
                "Clean Shader Cache (Dry-Run)"
            },
            "%LOCALAPPDATA%\\NVIDIA|AMD|Intel|D3DSCache",
            true,
            true,
            msg.clone(),
        );
        return ShaderCleanResult {
            dry_run: true,
            freed_mb: total_mb,
            deleted_files: total_files,
            skipped_locked_files: 0,
            message: msg,
        };
    }

    let mut freed_bytes = 0u64;
    let mut deleted = 0usize;
    let mut skipped = 0usize;
    for (id, _, _, base_root, path) in shader_cache_targets() {
        if filter_ids.as_ref().is_some_and(|w| !w.contains(id)) {
            continue;
        }
        if let Some(canon_root) = validate_safe_cache_root(&base_root, &path) {
            clean_files_recursive(
                &canon_root,
                &canon_root,
                0,
                cutoff,
                &mut freed_bytes,
                &mut deleted,
                &mut skipped,
            );
        }
    }
    let freed_mb = (freed_bytes as f64) / (1024.0 * 1024.0);
    let msg = if is_en {
        if stale_only {
            format!(
                "Cleaned {deleted} stale shader file(s) ({freed_mb:.1} MB freed, {skipped} fresh/active preserved)."
            )
        } else {
            format!(
                "Cleaned {deleted} shader cache file(s) ({freed_mb:.1} MB freed, {skipped} in use skipped)."
            )
        }
    } else if stale_only {
        format!(
            "Очищено {deleted} устаревших файлов кэша (освобождено {freed_mb:.1} МБ, сохранено свежих/занятых: {skipped})."
        )
    } else {
        format!(
            "Очищено {deleted} файл(ов) кэша шейдеров (освобождено {freed_mb:.1} МБ, занято/пропущено: {skipped})."
        )
    };
    safety.record_log(
        "gpu",
        if stale_only {
            "Clean Stale Shader Cache"
        } else {
            "Clean Shader Cache"
        },
        "%LOCALAPPDATA%\\NVIDIA|AMD|Intel|D3DSCache",
        false,
        true,
        msg.clone(),
    );
    ShaderCleanResult {
        dry_run: false,
        freed_mb,
        deleted_files: deleted,
        skipped_locked_files: skipped,
        message: msg,
    }
}

fn unescape_vdf_path(raw: &str) -> String {
    raw.replace("\\\\", "\\")
}

pub fn parse_vdf_library_paths(content: &str) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for line in content.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if !lower.starts_with("\"path\"") {
            continue;
        }
        let tokens: Vec<&str> = trimmed.split('"').collect();
        if tokens.len() >= 4 {
            let path_str = unescape_vdf_path(tokens[3]);
            if !path_str.is_empty() {
                paths.push(PathBuf::from(path_str));
            }
        }
    }
    paths
}

pub fn parse_acf_manifest(content: &str) -> Option<(String, String)> {
    let mut name: Option<String> = None;
    let mut install_dir: Option<String> = None;

    for line in content.lines() {
        let trimmed = line.trim();
        let tokens: Vec<&str> = trimmed.split('"').collect();
        if tokens.len() < 4 {
            continue;
        }
        let key = tokens[1];
        let val = tokens[3];
        if key.eq_ignore_ascii_case("name") {
            name = Some(val.to_string());
        } else if key.eq_ignore_ascii_case("installdir") {
            install_dir = Some(val.to_string());
        }
    }

    match (name, install_dir) {
        (Some(n), Some(d)) if !n.trim().is_empty() && !d.trim().is_empty() => Some((n, d)),
        _ => None,
    }
}

fn is_non_game_helper_exe(exe_lower: &str) -> bool {
    const BLOCKLIST: &[&str] = &[
        "unins",
        "uninstall",
        "setup",
        "install",
        "redist",
        "vcredist",
        "dxsetup",
        "crashhandler",
        "crashreport",
        "crashpad",
        "bsdtar",
        "easyanticheat",
        "battleye",
        "be_service",
        "beservice",
        "cefprocess",
        "webview",
        "updater",
        "launcherhelper",
    ];
    BLOCKLIST.iter().any(|k| exe_lower.contains(k))
}

fn find_primary_game_exe(root: &Path) -> Option<(String, PathBuf)> {
    let mut candidates: Vec<(bool, u64, String, PathBuf)> = Vec::new();
    collect_exe_candidates(root, 0, 3, &mut candidates);
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    candidates
        .into_iter()
        .next()
        .map(|(_, _, name, path)| (name, path))
}

fn collect_exe_candidates(
    dir: &Path,
    depth: usize,
    max_depth: usize,
    out: &mut Vec<(bool, u64, String, PathBuf)>,
) {
    if is_symlink_or_reparse(dir) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if is_symlink_or_reparse(&path) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            if depth < max_depth {
                collect_exe_candidates(&path, depth + 1, max_depth, out);
            }
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("exe") {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = fname.to_ascii_lowercase();
        if is_non_game_helper_exe(&lower) {
            continue;
        }
        let size = meta.len();
        if size < 128 * 1024 {
            continue;
        }
        out.push((is_known_game_exe(fname), size, fname.to_string(), path));
    }
}

pub fn encode_base64(bytes: &[u8]) -> String {
    encode_base64_custom(bytes, false, true)
}

fn icon_cache() -> &'static Mutex<HashMap<PathBuf, Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn extract_exe_icon_data_url(exe_path: &Path) -> Option<String> {
    if !exe_path.exists() {
        return None;
    }
    if let Some(cached) = lock_or_recover(icon_cache()).get(exe_path) {
        return cached.clone();
    }
    let extracted = extract_exe_icon_data_url_uncached(exe_path);
    lock_or_recover(icon_cache()).insert(exe_path.to_path_buf(), extracted.clone());
    extracted
}

fn extract_exe_icon_data_url_uncached(exe_path: &Path) -> Option<String> {
    let wide = to_wide_null(&exe_path.to_string_lossy());

    unsafe {
        let mut hicon = HICON::default();
        let extracted = ExtractIconExW(PCWSTR(wide.as_ptr()), 0, Some(&mut hicon), None, 1);
        if extracted == 0 || hicon.0.is_null() {
            return None;
        }

        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            let _ = DestroyIcon(hicon);
            return None;
        }

        let result = (|| -> Option<String> {
            let color_bmp = if !icon_info.hbmColor.is_invalid() {
                icon_info.hbmColor
            } else {
                return None;
            };

            let mut bmp = BITMAP::default();
            if GetObjectW(
                color_bmp,
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut bmp as *mut _ as *mut core::ffi::c_void),
            ) == 0
            {
                return None;
            }

            let w = bmp.bmWidth;
            let h = bmp.bmHeight;
            if w <= 0 || h <= 0 || w > 256 || h > 256 {
                return None;
            }

            let hdc = GetDC(HWND::default());
            if hdc.0.is_null() {
                return None;
            }

            let mut bmi = BITMAPINFO::default();
            bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = w;
            bmi.bmiHeader.biHeight = -h;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB.0;

            let pixel_count = (w as usize) * (h as usize);
            let mut bgra = vec![0u8; pixel_count * 4];
            let copied = GetDIBits(
                hdc,
                color_bmp,
                0,
                h as u32,
                Some(bgra.as_mut_ptr() as *mut core::ffi::c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );

            let has_alpha = bgra.as_chunks::<4>().0.iter().any(|px| px[3] != 0);
            let mut mask_bgra: Option<Vec<u8>> = None;
            if !has_alpha && !icon_info.hbmMask.is_invalid() {
                let mut mask_bmi = BITMAPINFO::default();
                mask_bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
                mask_bmi.bmiHeader.biWidth = w;
                mask_bmi.bmiHeader.biHeight = -h;
                mask_bmi.bmiHeader.biPlanes = 1;
                mask_bmi.bmiHeader.biBitCount = 32;
                mask_bmi.bmiHeader.biCompression = BI_RGB.0;
                let mut m = vec![0u8; pixel_count * 4];
                let mask_copied = GetDIBits(
                    hdc,
                    icon_info.hbmMask,
                    0,
                    h as u32,
                    Some(m.as_mut_ptr() as *mut core::ffi::c_void),
                    &mut mask_bmi,
                    DIB_RGB_COLORS,
                );
                if mask_copied > 0 {
                    mask_bgra = Some(m);
                }
            }

            let _ = ReleaseDC(HWND::default(), hdc);
            if copied == 0 {
                return None;
            }

            let mut rgba = vec![0u8; pixel_count * 4];
            for i in 0..pixel_count {
                let b = bgra[i * 4];
                let g = bgra[i * 4 + 1];
                let r = bgra[i * 4 + 2];
                let a = if has_alpha {
                    bgra[i * 4 + 3]
                } else if let Some(ref m) = mask_bgra {
                    if m[i * 4] > 127 {
                        0
                    } else {
                        255
                    }
                } else {
                    255
                };
                rgba[i * 4] = r;
                rgba[i * 4 + 1] = g;
                rgba[i * 4 + 2] = b;
                rgba[i * 4 + 3] = a;
            }

            let img = RgbaImage::from_raw(w as u32, h as u32, rgba)?;
            let mut png_bytes = Vec::new();
            image::DynamicImage::ImageRgba8(img)
                .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
                .ok()?;

            Some(format!(
                "data:image/png;base64,{}",
                encode_base64(&png_bytes)
            ))
        })();

        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(icon_info.hbmColor);
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(icon_info.hbmMask);
        }
        let _ = DestroyIcon(hicon);
        result
    }
}

fn is_ignored_running_exe(exe_lower: &str, path_lower: &str) -> bool {
    if path_lower.starts_with(r"c:\windows\")
        || path_lower.contains(r"\windowsapps\microsoft.")
        || path_lower.contains(r"\microsoft\edgewebview\")
    {
        return true;
    }
    const SKIP_EXES: &[&str] = &[
        "apexcore.exe",
        "conhost.exe",
        "runtimebroker.exe",
        "applicationframehost.exe",
        "shellexperiencehost.exe",
        "searchhost.exe",
        "startmenuexperiencehost.exe",
        "textinputhost.exe",
        "msedgewebview2.exe",
        "crashpad_handler.exe",
        "gamebarftserver.exe",
        "nvcontainer.exe",
        "nvdisplay.container.exe",
        "steamwebhelper.exe",
        "epicwebhelper.exe",
    ];
    SKIP_EXES.contains(&exe_lower) || is_non_game_helper_exe(exe_lower)
}

fn enumerate_user_apps_with_paths() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let _ = for_each_toolhelp_process(|pid, _threads, exe_name| {
        let exe_lower = exe_name.to_ascii_lowercase();
        if exe_lower.is_empty() || seen.contains(&exe_lower) {
            return;
        }
        if let Some(full_path) = query_process_image_path(pid) {
            let full_lower = full_path.to_string_lossy().to_ascii_lowercase();
            if !is_ignored_running_exe(&exe_lower, &full_lower) {
                seen.insert(exe_lower);
                out.push((exe_name, full_path));
            }
        }
    });

    out
}

pub fn parse_epic_item_manifest(content: &str) -> Option<(String, String, PathBuf)> {
    let v: serde_json::Value = serde_json::from_str(content).ok()?;
    let name = v.get("DisplayName")?.as_str()?.trim().to_string();
    let launch_rel = v.get("LaunchExecutable")?.as_str()?.trim();
    let install_loc = v.get("InstallLocation")?.as_str()?.trim();
    if name.is_empty() || launch_rel.is_empty() {
        return None;
    }
    let exe_name = Path::new(launch_rel)
        .file_name()
        .and_then(|n| n.to_str())?
        .to_string();
    if exe_name.is_empty() {
        return None;
    }
    Some((name, exe_name, PathBuf::from(install_loc)))
}

fn is_shared_library_container_name(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "common"
            | "steamapps"
            | "program files"
            | "program files (x86)"
            | "xboxgames"
            | "riot games"
            | "ea games"
            | "games"
            | "epic games"
            | "ubisoft game launcher"
            | "users"
            | "appdata"
            | "local"
            | "roaming"
            | "windows"
    )
}

fn is_engine_binary_subdir_name(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "win64" | "win32" | "binaries" | "x64" | "x86" | "bin" | "bin64" | "shipping" | "game"
    )
}

fn walk_ac_dir(dir: &Path, depth: usize, max_depth: usize) -> Option<&'static str> {
    if depth > max_depth || !dir.is_dir() || is_symlink_or_reparse(dir) {
        return None;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return None;
    };
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = name.to_ascii_lowercase();
        if lower.contains("easyanticheat")
            || lower == "start_protected_game.exe"
            || lower == "eac_server.dll"
        {
            return Some("EAC");
        }
        if lower == "battleye" || lower.starts_with("beclient") || lower.starts_with("beservice") {
            return Some("BattlEye");
        }
        if lower.contains("eaanticheat") {
            return Some("EA AntiCheat");
        }
        if lower.contains("atvi-randgrid") || lower.contains("ricochet") {
            return Some("Ricochet");
        }
        if lower == "gameguard" || lower.starts_with("gamemon") {
            return Some("GameGuard");
        }
        if lower.contains("denuvo-anti-cheat") || lower.contains("denuvo_anticheat") {
            return Some("Denuvo AC");
        }
        if lower.contains("xigncode") {
            return Some("XIGNCODE3");
        }
        if depth < max_depth && p.is_dir() && !is_symlink_or_reparse(&p) {
            subdirs.push(p);
        }
    }
    for sub in subdirs {
        if let Some(hit) = walk_ac_dir(&sub, depth + 1, max_depth) {
            return Some(hit);
        }
    }
    None
}

fn detect_anti_cheat_by_exe_name(exe_name: &str) -> Option<&'static str> {
    let exe_lower = exe_name.to_ascii_lowercase();
    if exe_lower.contains("valorant") || exe_lower == "league of legends.exe" {
        return Some("Vanguard");
    }
    if exe_lower == "cod.exe" {
        return Some("Ricochet");
    }
    None
}

/// Static symlink-safe check for known anti-cheat binaries/folders strictly INSIDE a game's
/// install root (never climbs `.parent()` into shared library folders like `steamapps\common`).
pub fn detect_anti_cheat_in_dir(game_root: &Path, exe_name: &str) -> Option<String> {
    if let Some(ac) = detect_anti_cheat_by_exe_name(exe_name) {
        return Some(ac.to_string());
    }
    if let Some(name) = game_root.file_name().and_then(|n| n.to_str()) {
        if is_shared_library_container_name(&name.to_ascii_lowercase()) {
            return None;
        }
    }
    walk_ac_dir(game_root, 0, 3).map(str::to_string)
}

/// Static check when only an executable's directory is known (e.g. running apps / GOG).
/// Climbs out of known engine binary subdirectories (`Win64`/`Binaries`/`x64`/`bin`/`Game`)
/// up to 3 levels, stopping strictly before shared container roots (`common`, `Program Files`, etc.).
pub fn detect_anti_cheat_for_exe_dir(exe_dir: &Path, exe_name: &str) -> Option<String> {
    if let Some(ac) = detect_anti_cheat_by_exe_name(exe_name) {
        return Some(ac.to_string());
    }
    let mut candidate = exe_dir;
    for _ in 0..3 {
        let Some(name) = candidate.file_name().and_then(|n| n.to_str()) else {
            break;
        };
        let lower = name.to_ascii_lowercase();
        if !is_engine_binary_subdir_name(&lower) {
            break;
        }
        let Some(parent) = candidate.parent() else {
            break;
        };
        let Some(parent_name) = parent.file_name().and_then(|n| n.to_str()) else {
            break;
        };
        if is_shared_library_container_name(&parent_name.to_ascii_lowercase()) {
            break;
        }
        candidate = parent;
    }
    if let Some(name) = candidate.file_name().and_then(|n| n.to_str()) {
        if is_shared_library_container_name(&name.to_ascii_lowercase()) {
            return None;
        }
    }
    candidate.parent()?;
    walk_ac_dir(candidate, 0, 3).map(str::to_string)
}

pub fn scan_installed_games(watchdog_rules: &[WatchdogRule]) -> Vec<InstalledGameInfo> {
    let mut results: Vec<InstalledGameInfo> = Vec::new();
    let mut seen_exes: HashSet<String> = HashSet::new();

    let rule_set: HashSet<String> = watchdog_rules
        .iter()
        .map(|r| r.exe_name.to_ascii_lowercase())
        .collect();

    let mut push_item = |name: String,
                         exe_name: String,
                         launcher: &str,
                         exe_path: &Path,
                         game_root: Option<&Path>,
                         is_running: bool| {
        let lower = exe_name.to_ascii_lowercase();
        if lower.is_empty() || !seen_exes.insert(lower.clone()) {
            return;
        }
        let icon_data_url = extract_exe_icon_data_url(exe_path);
        let install_dir_path = exe_path.parent();
        let install_dir = install_dir_path
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let anti_cheat = match game_root {
            Some(root) => detect_anti_cheat_in_dir(root, &exe_name),
            None => install_dir_path.and_then(|dir| detect_anti_cheat_for_exe_dir(dir, &exe_name)),
        };
        results.push(InstalledGameInfo {
            name,
            auto_recognized: is_known_game_exe(&exe_name),
            has_watchdog_rule: rule_set.contains(&lower),
            exe_name,
            launcher: launcher.to_string(),
            install_dir,
            icon_data_url,
            is_running,
            anti_cheat,
        });
    };

    // 1. Steam Libraries
    let steam_root =
        match read_registry_value_raw(RegistryHive::Hkcu, "Software\\Valve\\Steam", "SteamPath") {
            Ok(Some(RegistryValueData::String(p))) if !p.trim().is_empty() => PathBuf::from(p),
            _ => PathBuf::from(r"C:\Program Files (x86)\Steam"),
        };

    let mut steam_libs = Vec::new();
    if steam_root.exists() {
        steam_libs.push(steam_root.clone());
    }
    let lib_vdf = steam_root.join("steamapps").join("libraryfolders.vdf");
    if let Ok(vdf_txt) = fs::read_to_string(&lib_vdf) {
        for p in parse_vdf_library_paths(&vdf_txt) {
            if p.exists() && !steam_libs.iter().any(|x| x == &p) {
                steam_libs.push(p);
            }
        }
    }

    for lib in steam_libs {
        let steamapps = lib.join("steamapps");
        let Ok(entries) = fs::read_dir(&steamapps) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !(fname.starts_with("appmanifest_") && fname.ends_with(".acf")) {
                continue;
            }
            let Ok(acf) = fs::read_to_string(&path) else {
                continue;
            };
            let Some((name, install_dir)) = parse_acf_manifest(&acf) else {
                continue;
            };
            if name
                .to_ascii_lowercase()
                .contains("steamworks common redistributables")
            {
                continue;
            }
            let game_dir = steamapps.join("common").join(&install_dir);
            if !game_dir.exists() {
                continue;
            }
            if let Some((exe, exe_path)) = find_primary_game_exe(&game_dir) {
                push_item(name, exe, "Steam", &exe_path, Some(&game_dir), false);
            }
        }
    }

    // 2. Epic Games Manifests
    let epic_dir = PathBuf::from(r"C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests");
    if let Ok(entries) = fs::read_dir(epic_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("item") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            if let Some((name, exe, install_dir)) = parse_epic_item_manifest(&raw) {
                let full_exe = serde_json::from_str::<serde_json::Value>(&raw)
                    .ok()
                    .and_then(|v| {
                        v.get("LaunchExecutable")
                            .and_then(|l| l.as_str())
                            .map(|rel| install_dir.join(rel.replace('/', "\\")))
                    })
                    .unwrap_or_else(|| install_dir.join(&exe));
                push_item(name, exe, "Epic", &full_exe, Some(&install_dir), false);
            }
        }
    }

    // 3. Riot Games (discover across ALL drives via RiotClientInstalls.json + Metadata)
    let mut riot_roots: Vec<PathBuf> = vec![PathBuf::from(r"C:\Riot Games")];
    if let Ok(raw) = fs::read_to_string(r"C:\ProgramData\Riot Games\RiotClientInstalls.json") {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            for key in ["rc_default", "rc_live", "rc_beta"] {
                if let Some(p) = v.get(key).and_then(|x| x.as_str()) {
                    if let Some(parent) = Path::new(p).parent().and_then(|d| d.parent()) {
                        let candidate = parent.to_path_buf();
                        if !riot_roots.contains(&candidate) {
                            riot_roots.push(candidate);
                        }
                    }
                }
            }
        }
    }
    for root in &riot_roots {
        let candidates = [
            (
                "VALORANT",
                root.join("VALORANT"),
                root.join(r"VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe"),
            ),
            (
                "League of Legends",
                root.join("League of Legends"),
                root.join(r"League of Legends\Game\League of Legends.exe"),
            ),
        ];
        for (name, game_dir, p) in candidates {
            if p.exists() {
                if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                    push_item(
                        name.to_string(),
                        fname.to_string(),
                        "Riot",
                        &p,
                        Some(&game_dir),
                        false,
                    );
                }
            }
        }
    }

    // 3b. GOG Galaxy (registry)
    if let Ok(gog_root) =
        enumerate_registry_subkeys(HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\GOG.com\\Games")
    {
        for gid in gog_root {
            let sub = format!("SOFTWARE\\WOW6432Node\\GOG.com\\Games\\{gid}");
            let name = read_registry_value_raw(RegistryHive::Hklm, &sub, "gameName")
                .ok()
                .flatten()
                .and_then(|v| match v {
                    RegistryValueData::String(s) if !s.trim().is_empty() => Some(s),
                    _ => None,
                });
            let exe_full = read_registry_value_raw(RegistryHive::Hklm, &sub, "exe")
                .ok()
                .flatten()
                .and_then(|v| match v {
                    RegistryValueData::String(s) if !s.trim().is_empty() => Some(PathBuf::from(s)),
                    _ => None,
                });
            if let (Some(n), Some(p)) = (name, exe_full) {
                if p.exists() {
                    if let Some(fname) = p.file_name().and_then(|f| f.to_str()) {
                        push_item(n, fname.to_string(), "GOG", &p, None, false);
                    }
                }
            }
        }
    }

    // 3c. Xbox / Game Pass folders across common drives
    for drive in ['C', 'D', 'E', 'F', 'G'] {
        let xbox_dir = PathBuf::from(format!(r"{}:\XboxGames", drive));
        let Ok(entries) = fs::read_dir(&xbox_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let game_dir = entry.path();
            if !game_dir.is_dir() {
                continue;
            }
            let content_dir = game_dir.join("Content");
            let scan_dir = if content_dir.exists() {
                content_dir
            } else {
                game_dir.clone()
            };
            if let Some((exe, exe_path)) = find_primary_game_exe(&scan_dir) {
                let display_name = game_dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&exe)
                    .to_string();
                push_item(display_name, exe, "Xbox", &exe_path, Some(&game_dir), false);
            }
        }
    }

    // 3d. Ubisoft Connect (registry)
    if let Ok(ubi_ids) = enumerate_registry_subkeys(
        HKEY_LOCAL_MACHINE,
        "SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs",
    ) {
        for uid in ubi_ids {
            let sub = format!("SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\{uid}");
            if let Ok(Some(RegistryValueData::String(dir_str))) =
                read_registry_value_raw(RegistryHive::Hklm, &sub, "InstallDir")
            {
                let game_dir = PathBuf::from(dir_str.trim());
                if game_dir.is_dir() {
                    if let Some((exe, exe_path)) = find_primary_game_exe(&game_dir) {
                        let name = game_dir
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or(&exe)
                            .to_string();
                        push_item(name, exe, "Ubisoft", &exe_path, Some(&game_dir), false);
                    }
                }
            }
        }
    }

    // 3e. EA App / Origin (registry + common EA Games folders)
    let mut ea_dirs: Vec<(Option<String>, PathBuf)> = Vec::new();
    if let Ok(ea_keys) =
        enumerate_registry_subkeys(HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\EA Games")
    {
        for key in ea_keys {
            let sub = format!("SOFTWARE\\WOW6432Node\\EA Games\\{key}");
            if let Ok(Some(RegistryValueData::String(dir_str))) =
                read_registry_value_raw(RegistryHive::Hklm, &sub, "Install Dir")
            {
                ea_dirs.push((Some(key), PathBuf::from(dir_str.trim())));
            }
        }
    }
    for root_str in [r"C:\Program Files\EA Games", r"D:\EA Games", r"E:\EA Games"] {
        let root = PathBuf::from(root_str);
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() && !ea_dirs.iter().any(|(_, existing)| existing == &p) {
                    ea_dirs.push((None, p));
                }
            }
        }
    }
    for (reg_name, game_dir) in ea_dirs {
        if !game_dir.is_dir() {
            continue;
        }
        if let Some((exe, exe_path)) = find_primary_game_exe(&game_dir) {
            let name = reg_name.unwrap_or_else(|| {
                game_dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&exe)
                    .to_string()
            });
            push_item(name, exe, "EA App", &exe_path, Some(&game_dir), false);
        }
    }

    // 3f. Battle.net (Uninstall registry entries published by Blizzard Entertainment)
    if let Ok(uninst_keys) = enumerate_registry_subkeys(
        HKEY_LOCAL_MACHINE,
        "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    ) {
        for uk in uninst_keys {
            let sub = format!(
                "SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{uk}"
            );
            let publisher = read_registry_value_raw(RegistryHive::Hklm, &sub, "Publisher")
                .ok()
                .flatten()
                .and_then(|v| match v {
                    RegistryValueData::String(s) => Some(s),
                    _ => None,
                })
                .unwrap_or_default();
            if !publisher.to_ascii_lowercase().contains("blizzard") {
                continue;
            }
            let display_name = read_registry_value_raw(RegistryHive::Hklm, &sub, "DisplayName")
                .ok()
                .flatten()
                .and_then(|v| match v {
                    RegistryValueData::String(s) if !s.trim().is_empty() => Some(s),
                    _ => None,
                });
            let install_loc = read_registry_value_raw(RegistryHive::Hklm, &sub, "InstallLocation")
                .ok()
                .flatten()
                .and_then(|v| match v {
                    RegistryValueData::String(s) if !s.trim().is_empty() => Some(PathBuf::from(s)),
                    _ => None,
                });
            if let (Some(name), Some(game_dir)) = (display_name, install_loc) {
                if name.to_ascii_lowercase().contains("battle.net") || !game_dir.is_dir() {
                    continue;
                }
                if let Some((exe, exe_path)) = find_primary_game_exe(&game_dir) {
                    push_item(name, exe, "Battle.net", &exe_path, Some(&game_dir), false);
                }
            }
        }
    }

    // 4. Active user processes with icons (or recognized game/background apps)
    let running_apps = enumerate_user_apps_with_paths();
    for (exe_name, exe_path) in running_apps {
        let lower = exe_name.to_ascii_lowercase();
        if let Some(existing) = results
            .iter_mut()
            .find(|g| g.exe_name.eq_ignore_ascii_case(&exe_name))
        {
            existing.is_running = true;
            if existing.icon_data_url.is_none() {
                existing.icon_data_url = extract_exe_icon_data_url(&exe_path);
            }
            continue;
        }
        let icon_data_url = extract_exe_icon_data_url(&exe_path);
        if icon_data_url.is_none()
            && !is_known_game_exe(&exe_name)
            && !is_known_background_exe(&exe_name)
        {
            continue;
        }
        let display_name = Path::new(&exe_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&exe_name)
            .to_string();
        if !seen_exes.insert(lower.clone()) {
            continue;
        }
        let anti_cheat = exe_path
            .parent()
            .and_then(|dir| detect_anti_cheat_for_exe_dir(dir, &exe_name));
        results.push(InstalledGameInfo {
            name: display_name,
            auto_recognized: is_known_game_exe(&exe_name),
            has_watchdog_rule: rule_set.contains(&lower),
            exe_name,
            launcher: "App".to_string(),
            install_dir: exe_path
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default(),
            icon_data_url,
            is_running: true,
            anti_cheat,
        });
    }

    results.sort_by(|a, b| {
        let a_game = a.launcher != "App" || a.auto_recognized;
        let b_game = b.launcher != "App" || b.auto_recognized;
        b.is_running
            .cmp(&a.is_running)
            .then_with(|| b_game.cmp(&a_game))
            .then_with(|| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            })
    });
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_smbios_type17_detects_xmp_and_ddr5() {
        let mut table = vec![0u8; 0x22];
        table[0] = 17; // Type 17 Memory Device
        table[1] = 0x22; // Length 34 bytes
        table[0x0C] = 0x00;
        table[0x0D] = 0x40; // 16384 MB
        table[0x12] = 0x22; // DDR5
        table[0x15..0x17].copy_from_slice(&6000u16.to_le_bytes()); // Rated 6000 MT/s
        table[0x20..0x22].copy_from_slice(&4800u16.to_le_bytes()); // Configured 4800 MT/s
        table.extend_from_slice(&[0, 0]); // Double-null terminator

        let mut rsmb = vec![0u8; 8];
        let len = table.len() as u32;
        rsmb[4..8].copy_from_slice(&len.to_le_bytes());
        rsmb.extend_from_slice(&table);

        let parsed = parse_smbios_memory_devices(&rsmb).expect("should parse SMBIOS Type 17");
        assert_eq!(parsed.populated_dimms, 1);
        assert_eq!(parsed.generation, "DDR5");
        assert_eq!(parsed.rated_mts, 6000);
        assert_eq!(parsed.configured_mts, 4800);
    }

    #[test]
    fn compute_pass_metrics_calculates_stats() {
        let samples = vec![1.0, 1.5, 2.0, 2.5, 10.0];
        let m = compute_pass_metrics(&samples, 0.5);
        assert_eq!(m.samples, 5);
        assert!((m.avg_ms - 3.4).abs() < 1e-6);
        assert!((m.max_ms - 10.0).abs() < 1e-6);
        assert!((m.p99_ms - 10.0).abs() < 1e-6);
        assert!(m.jitter_ms > 3.0);
    }

    #[test]
    fn parses_steam_vdf_and_acf_manifests() {
        let vdf = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
	}
}
"#;
        let libs = parse_vdf_library_paths(vdf);
        assert_eq!(
            libs,
            vec![
                PathBuf::from(r"C:\Program Files (x86)\Steam"),
                PathBuf::from(r"D:\SteamLibrary")
            ]
        );

        let acf = r#"
"AppState"
{
	"appid"		"730"
	"name"		"Counter-Strike 2"
	"installdir"		"Counter-Strike Global Offensive"
}
"#;
        assert_eq!(
            parse_acf_manifest(acf),
            Some((
                "Counter-Strike 2".to_string(),
                "Counter-Strike Global Offensive".to_string()
            ))
        );
    }

    #[test]
    fn parses_epic_item_manifest() {
        let item = r#"{
            "DisplayName": "Fortnite",
            "InstallLocation": "D:\\Games\\Fortnite",
            "LaunchExecutable": "FortniteGame/Binaries/Win64/FortniteClient-Win64-Shipping.exe"
        }"#;
        assert_eq!(
            parse_epic_item_manifest(item),
            Some((
                "Fortnite".to_string(),
                "FortniteClient-Win64-Shipping.exe".to_string(),
                PathBuf::from(r"D:\Games\Fortnite")
            ))
        );
    }

    #[test]
    fn base64_encodes_correctly() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn smbios_handles_short_type17_and_lpddr5x_without_panic() {
        // Truncated 0x16-byte Type 17 entry must be skipped safely without OOB read at 0x16
        let mut short_table = vec![0u8; 8 + 0x16 + 2];
        short_table[4..8].copy_from_slice(&((0x16u32 + 2).to_le_bytes()));
        short_table[8] = 17;
        short_table[9] = 0x16;
        assert!(parse_smbios_memory_devices(&short_table).is_none());

        // Single populated LPDDR5X DIMM (0x24) in a 2-slot table
        let entry_len = 0x22usize;
        let mut lp_table = vec![0u8; 8 + (entry_len + 2) * 2];
        let payload_len = ((entry_len + 2) * 2) as u32;
        lp_table[4..8].copy_from_slice(&payload_len.to_le_bytes());
        // Entry 1: populated LPDDR5X 7500 MT/s
        let e1 = 8;
        lp_table[e1] = 17;
        lp_table[e1 + 1] = entry_len as u8;
        lp_table[e1 + 0x0C..e1 + 0x0E].copy_from_slice(&16384u16.to_le_bytes());
        lp_table[e1 + 0x12] = 0x24;
        lp_table[e1 + 0x15..e1 + 0x17].copy_from_slice(&7500u16.to_le_bytes());
        lp_table[e1 + 0x20..e1 + 0x22].copy_from_slice(&7500u16.to_le_bytes());
        // Entry 2: empty slot
        let e2 = 8 + entry_len + 2;
        lp_table[e2] = 17;
        lp_table[e2 + 1] = entry_len as u8;
        let summary = parse_smbios_memory_devices(&lp_table).expect("should parse LPDDR5X");
        assert_eq!(summary.generation, "LPDDR5X");
        assert_eq!(summary.populated_dimms, 1);
        assert_eq!(summary.total_dimms, 2);
        assert_eq!(summary.configured_mts, 7500);
    }

    #[test]
    fn conflict_detector_deduplicates_and_sorts_warnings_first() {
        let mk = |pid: u32, name: &str| RunningProcessInfo {
            pid,
            name: name.to_string(),
            thread_count: 10,
            memory_mb: 120.0,
            priority_label: "Normal".to_string(),
            affinity_mask: None,
            affinity_mask_hex: None,
            matched_rule_id: None,
        };
        let procs = vec![
            mk(10, "RTSS.exe"),
            mk(20, "NahimicService.exe"),
            mk(30, "NahimicSvc64.exe"),
            mk(40, "wallpaper64.exe"),
            mk(50, "notepad.exe"),
        ];
        let found = detect_conflicting_processes_in_list(&procs);
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].severity, "warn");
        assert_eq!(found[0].product_name, "Nahimic Audio");
        assert_eq!(found[1].product_name, "Wallpaper Engine");
        assert_eq!(found[2].severity, "info");
        assert_eq!(found[2].product_name, "MSI Afterburner / RTSS");
    }

    #[test]
    fn live_system_audit_smbios_and_startup_smoke() {
        let smbios = read_smbios_memory_summary();
        println!("SMBIOS RAM summary: {:?}", smbios);
        let startup_count = count_active_startup_apps();
        println!("Active startup apps count: {startup_count}");

        let devices = crate::modules::gpu_interrupts::scan_pci_devices()
            .expect("scan_pci_devices should succeed");
        let features = crate::modules::gpu_interrupts::read_gaming_features(&devices);
        let mem_state = crate::modules::memory_timer::MemoryTimerState::new(std::env::temp_dir());
        let timer = mem_state
            .query_timer_resolution()
            .expect("query_timer_resolution should succeed");
        let mmcss = crate::modules::nic_tuner::read_mmcss_status();
        let bus_power = crate::modules::power_plan::query_bus_power_status();
        let power = crate::modules::power_plan::PowerPlanState::new().query_active_scheme();
        let (p_guid, p_name) = match &power {
            Some((g, n)) => (Some(g.as_str()), Some(n.as_str())),
            None => (None, None),
        };
        let procs = crate::modules::cpu_manager::enumerate_running_processes(&[])
            .expect("enumerate_running_processes should succeed");
        let conflicts = detect_conflicting_processes_in_list(&procs);
        println!(
            "Detected {} running process(es), {} conflict(s):",
            procs.len(),
            conflicts.len()
        );
        for c in &conflicts {
            println!(
                "  [{}] {} ({}, PID {})",
                c.severity, c.product_name, c.exe_name, c.pid
            );
        }

        let audit = build_system_audit(
            &devices, &features, &timer, p_guid, p_name, &mmcss, &bus_power, &procs,
        );
        println!("System Audit: {}/{} passed", audit.passed, audit.total);
        for item in &audit.items {
            println!("  [{}] {}: {}", item.status, item.id, item.detail_en);
        }
        assert!(
            audit.items.len() >= 12,
            "Expected >= 12 audit items, got {}",
            audit.items.len()
        );
    }

    #[test]
    fn compute_stale_shader_cutoff_prefers_recent_gpu_driver_date() {
        let now = 1_750_000_000i64;
        let old_driver = now - (90 * 86_400);
        let recent_driver = now - (5 * 86_400);
        assert_eq!(
            compute_stale_shader_cutoff(now, Some(old_driver)),
            now - (DEFAULT_STALE_SHADER_DAYS * 86_400) as i64
        );
        assert_eq!(
            compute_stale_shader_cutoff(now, Some(recent_driver)),
            recent_driver
        );
        assert_eq!(
            compute_stale_shader_cutoff(now, None),
            now - (DEFAULT_STALE_SHADER_DAYS * 86_400) as i64
        );
    }

    #[test]
    fn detect_anti_cheat_in_dir_identifies_common_signatures() {
        let dir = std::env::temp_dir().join(format!("apexcore_ac_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let eac_dir = dir.join("EasyAntiCheat");
        fs::create_dir_all(&eac_dir).expect("create eac dir");
        assert_eq!(
            detect_anti_cheat_in_dir(&dir, "game.exe").as_deref(),
            Some("EAC")
        );
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(
            detect_anti_cheat_in_dir(Path::new("."), "VALORANT-Win64-Shipping.exe").as_deref(),
            Some("Vanguard")
        );
    }

    #[test]
    fn detect_anti_cheat_does_not_leak_across_sibling_games_in_common() {
        let base = std::env::temp_dir().join(format!("apexcore_ac_iso_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let common = base.join("steamapps").join("common");
        let eac_game = common.join("ApexLegends");
        let clean_game = common.join("Cyberpunk2077");
        let unreal_bin = eac_game.join("Binaries").join("Win64");
        fs::create_dir_all(eac_game.join("EasyAntiCheat")).unwrap();
        fs::create_dir_all(&unreal_bin).unwrap();
        fs::create_dir_all(clean_game.join("bin").join("x64")).unwrap();

        assert_eq!(
            detect_anti_cheat_in_dir(&eac_game, "r5apex.exe").as_deref(),
            Some("EAC")
        );
        assert_eq!(
            detect_anti_cheat_in_dir(&clean_game, "cyberpunk2077.exe"),
            None
        );
        assert_eq!(
            detect_anti_cheat_for_exe_dir(&unreal_bin, "game.exe").as_deref(),
            Some("EAC")
        );
        assert_eq!(
            detect_anti_cheat_for_exe_dir(&clean_game.join("bin").join("x64"), "cyberpunk2077.exe"),
            None
        );
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_safe_cache_root_blocks_escape_and_traversal() {
        let base = std::env::temp_dir().join(format!("apexcore_cache_safe_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let local_root = base.join("LocalAppData");
        let valid_cache = local_root.join("NVIDIA").join("DXCache");
        let outside = base.join("Outside");
        fs::create_dir_all(&valid_cache).unwrap();
        fs::create_dir_all(&outside).unwrap();

        assert!(validate_safe_cache_root(&local_root, &valid_cache).is_some());
        assert!(validate_safe_cache_root(&local_root, &outside).is_none());
        assert!(validate_safe_cache_root(&local_root, &local_root).is_none());
        assert!(
            validate_safe_cache_root(&local_root, &local_root.join("..").join("Outside")).is_none()
        );
        let _ = fs::remove_dir_all(&base);
    }
}
