use crate::modules::cpu_manager::{is_known_background_exe, is_known_game_exe, WatchdogRule};
use crate::modules::gpu_interrupts::{GamingFeaturesStatus, PciDeviceCategory, PciDeviceInfo};
use crate::modules::memory_timer::TimerResolutionInfo;
use crate::modules::nic_tuner::MmcssStatus;
use crate::modules::power_plan::BusPowerStatus;
use crate::modules::safety_vault::{read_registry_value_raw, RegistryHive, RegistryValueData};
use image::{ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, MAX_PATH};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Shell::ExtractIconExW;
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryTimerResolution(min_res: *mut u32, max_res: *mut u32, current_res: *mut u32) -> i32;
    fn NtSetTimerResolution(desired_res: u32, set_res: u8, current_res: *mut u32) -> i32;
}

const POWER_SAVER_GUID: &str = "a1841308-3541-4fab-bc81-f71556f20b4a";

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
}

struct ScopedTimerHold {
    target_100ns: u32,
    active: bool,
}

impl ScopedTimerHold {
    fn acquire(target_100ns: u32) -> Self {
        let mut cur = 0u32;
        let status = unsafe { NtSetTimerResolution(target_100ns, 1, &mut cur) };
        Self {
            target_100ns,
            active: status >= 0,
        }
    }
}

impl Drop for ScopedTimerHold {
    fn drop(&mut self) {
        if self.active {
            let mut cur = 0u32;
            unsafe {
                let _ = NtSetTimerResolution(self.target_100ns, 0, &mut cur);
            }
        }
    }
}

fn query_timer_bounds_ms() -> (f64, f64) {
    let mut min_100ns = 156_250u32;
    let mut max_100ns = 5_000u32;
    let mut cur_100ns = 156_250u32;
    let status = unsafe { NtQueryTimerResolution(&mut min_100ns, &mut max_100ns, &mut cur_100ns) };
    if status < 0 {
        return (15.625, 15.625);
    }
    ((min_100ns as f64) / 10_000.0, (cur_100ns as f64) / 10_000.0)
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
) -> Result<LatencyBenchmarkReport, String> {
    let total_start = Instant::now();
    let (hardware_default_ms, _) = query_timer_bounds_ms();

    let current_pass = measure_sleep_1ms_pass(100, Duration::from_millis(1100));

    let (boosted_pass, p99_speedup_x) = if !boost_currently_active && current_pass.timer_ms > 0.75 {
        let hold = ScopedTimerHold::acquire(5_000);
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

pub fn build_system_audit(
    devices: &[PciDeviceInfo],
    features: &GamingFeaturesStatus,
    timer: &TimerResolutionInfo,
    active_power_guid: Option<&str>,
    active_power_name: Option<&str>,
    mmcss: &MmcssStatus,
    bus_power: &BusPowerStatus,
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

    let passed = items.iter().filter(|i| i.status == "ok").count();
    let total = items.len();
    SystemAuditReport {
        passed,
        total,
        items,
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
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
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
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if size < 128 * 1024 {
            continue;
        }
        out.push((is_known_game_exe(fname), size, fname.to_string(), path));
    }
}

pub fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn extract_exe_icon_data_url(exe_path: &Path) -> Option<String> {
    if !exe_path.exists() {
        return None;
    }
    let mut wide: Vec<u16> = exe_path
        .as_os_str()
        .to_string_lossy()
        .encode_utf16()
        .collect();
    wide.push(0);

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
                let mut m = vec![0u8; pixel_count * 4];
                let mask_copied = GetDIBits(
                    hdc,
                    icon_info.hbmMask,
                    0,
                    h as u32,
                    Some(m.as_mut_ptr() as *mut core::ffi::c_void),
                    &mut bmi,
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

    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return out;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };

        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let pid = entry.th32ProcessID;
                if pid > 4 {
                    let len = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len())
                        .min(MAX_PATH as usize);
                    let exe_name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                    let exe_lower = exe_name.to_ascii_lowercase();

                    if !exe_lower.is_empty() && !seen.contains(&exe_lower) {
                        if let Ok(handle) =
                            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
                        {
                            let mut buf = [0u16; 1024];
                            let mut size = buf.len() as u32;
                            let ok = QueryFullProcessImageNameW(
                                handle,
                                PROCESS_NAME_FORMAT(0),
                                PWSTR(buf.as_mut_ptr()),
                                &mut size,
                            );
                            let _ = CloseHandle(handle);
                            if ok.is_ok() && size > 0 {
                                let full = String::from_utf16_lossy(&buf[..size as usize]);
                                let full_lower = full.to_ascii_lowercase();
                                if !is_ignored_running_exe(&exe_lower, &full_lower) {
                                    seen.insert(exe_lower);
                                    out.push((exe_name, PathBuf::from(full)));
                                }
                            }
                        }
                    }
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }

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

pub fn scan_installed_games(watchdog_rules: &[WatchdogRule]) -> Vec<InstalledGameInfo> {
    let mut results: Vec<InstalledGameInfo> = Vec::new();
    let mut seen_exes: HashSet<String> = HashSet::new();

    let rule_set: HashSet<String> = watchdog_rules
        .iter()
        .map(|r| r.exe_name.to_ascii_lowercase())
        .collect();

    let mut push_item =
        |name: String, exe_name: String, launcher: &str, exe_path: &Path, is_running: bool| {
            let lower = exe_name.to_ascii_lowercase();
            if lower.is_empty() || !seen_exes.insert(lower.clone()) {
                return;
            }
            let icon_data_url = extract_exe_icon_data_url(exe_path);
            let install_dir = exe_path
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            results.push(InstalledGameInfo {
                name,
                auto_recognized: is_known_game_exe(&exe_name),
                has_watchdog_rule: rule_set.contains(&lower),
                exe_name,
                launcher: launcher.to_string(),
                install_dir,
                icon_data_url,
                is_running,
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
                push_item(name, exe, "Steam", &exe_path, false);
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
                push_item(name, exe, "Epic", &full_exe, false);
            }
        }
    }

    // 3. Riot Games
    let riot_candidates = [
        (
            "VALORANT",
            r"C:\Riot Games\VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe",
        ),
        (
            "League of Legends",
            r"C:\Riot Games\League of Legends\Game\League of Legends.exe",
        ),
    ];
    for (name, exe_path_str) in riot_candidates {
        let p = Path::new(exe_path_str);
        if p.exists() {
            if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                push_item(name.to_string(), fname.to_string(), "Riot", p, false);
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
}
