pub mod modules;

use modules::cpu_manager::{
    CpuManagerState, CpuTopology, CpuUsageSnapshot, RunningProcessInfo, WatchdogPreset,
    WatchdogRule, WatchdogStateSnapshot,
};
use modules::gpu_interrupts::{
    read_gaming_features, scan_pci_devices as scan_pci_devices_impl, set_interrupt_affinity,
    set_msi_mode, toggle_hags as toggle_hags_impl, GamingFeaturesStatus, PciDeviceInfo,
    RegistryActionOutcome,
};
use modules::memory_timer::{
    AutoPurgeConfig, MemorySnapshot, MemoryTimerState, PurgeMode, PurgeResult, TimerResolutionInfo,
};
use modules::safety_vault::{
    get_autostart_enabled, open_external_url, relaunch_as_admin, try_acquire_single_instance,
    AuditLogEntry, BackupSnapshot, RevertReport, SafetyStatus, SafetyVault,
};
use modules::settings::{
    check_github_updates, AppSettings, SettingsState, UpdateCheckResult, GITHUB_REPO_URL,
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoostStepResult {
    pub key: String,
    pub label: String,
    pub applied: bool,
    pub simulated: bool,
    pub needs_admin: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BoostStatusReport {
    pub active: bool,
    pub dry_run: bool,
    pub is_elevated: bool,
    pub applied_count: usize,
    pub total_count: usize,
    pub summary: String,
    pub steps: Vec<BoostStepResult>,
}

pub struct AppState {
    pub safety: Arc<SafetyVault>,
    pub cpu: Arc<CpuManagerState>,
    pub memory: Arc<MemoryTimerState>,
    pub settings: Arc<SettingsState>,
    pub gaming_mode_active: Arc<Mutex<bool>>,
    pub allow_quit: Arc<AtomicBool>,
    pub started_minimized: bool,
    pub initial_show_skipped: AtomicBool,
    pub tray_status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub last_boost_report: Mutex<BoostStatusReport>,
}

const TRAY_ID: &str = "apexcore-tray";

pub fn build_tray_icon_with_status_dot(
    boost_active: bool,
    dry_run: bool,
) -> Result<Image<'static>, String> {
    let raw = include_bytes!("../icons/32x32.png");
    let mut rgba = image::load_from_memory(raw)
        .map_err(|e| format!("Failed to decode tray base icon: {e}"))?
        .to_rgba8();

    let (w, h) = rgba.dimensions();
    let cx = (w as f32) - 8.0;
    let cy = (h as f32) - 8.0;
    let halo_r = 8.4f32;
    let dot_r = 6.2f32;
    let dot_rgb: [u8; 3] = if boost_active && !dry_run {
        [16, 185, 129] // #10B981 Emerald
    } else if boost_active && dry_run {
        [245, 158, 11] // #F59E0B Amber
    } else {
        [239, 68, 68] // #EF4444 Red
    };

    for y in 0..h {
        for x in 0..w {
            let dx = (x as f32) - cx;
            let dy = (y as f32) - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= dot_r {
                rgba.put_pixel(x, y, image::Rgba([dot_rgb[0], dot_rgb[1], dot_rgb[2], 255]));
            } else if dist <= halo_r {
                rgba.put_pixel(x, y, image::Rgba([9, 10, 13, 255]));
            }
        }
    }

    Ok(Image::new_owned(rgba.into_raw(), w, h))
}

pub fn sync_tray_visuals(app: &AppHandle, report: &BoostStatusReport) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(icon) = build_tray_icon_with_status_dot(report.active, report.dry_run) {
            let _ = tray.set_icon(Some(icon));
        }
        let tip = if report.active && !report.dry_run {
            "ApexCore · Boost АКТИВЕН (0.500 мс · Watchdog)"
        } else if report.active && report.dry_run {
            "ApexCore · Boost [Dry-Run симуляция]"
        } else {
            "ApexCore · Ожидание (в трее)"
        };
        let _ = tray.set_tooltip(Some(tip));
    }

    if let Some(st) = app.try_state::<AppState>() {
        if let Some(item) = st
            .tray_status_item
            .lock()
            .expect("tray_status_item mutex")
            .as_ref()
        {
            let status_txt = if report.active && !report.dry_run {
                "● Статус: Boost АКТИВЕН (0.500 мс)"
            } else if report.active && report.dry_run {
                "● Статус: Симуляция (Dry-Run)"
            } else {
                "○ Статус: Ожидание"
            };
            let _ = item.set_text(status_txt);
        }
        if let Some(item) = st
            .tray_toggle_item
            .lock()
            .expect("tray_toggle_item mutex")
            .as_ref()
        {
            let toggle_txt = if report.active {
                "Выключить Boost"
            } else {
                "Включить Boost"
            };
            let _ = item.set_text(toggle_txt);
        }
    }
}

// --- Safety Vault Commands ---

#[tauri::command]
fn get_safety_status(state: State<'_, AppState>) -> SafetyStatus {
    state.safety.get_status()
}

#[tauri::command]
fn set_dry_run(enabled: bool, app: AppHandle, state: State<'_, AppState>) -> SafetyStatus {
    let status = state.safety.set_dry_run(enabled);
    let active = *state.gaming_mode_active.lock().expect("gaming_mode mutex");
    if active {
        apply_gaming_mode_state(&app, &state, true);
    } else {
        let report = BoostStatusReport {
            active: false,
            dry_run: enabled,
            is_elevated: status.is_elevated,
            applied_count: 0,
            total_count: 3,
            summary: "Ожидание активации Boost".to_string(),
            steps: Vec::new(),
        };
        *state.last_boost_report.lock().expect("boost_report mutex") = report.clone();
        sync_tray_visuals(&app, &report);
        let _ = app.emit("boost-status-changed", &report);
    }
    status
}

#[tauri::command]
fn request_elevation(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.safety.is_admin() {
        return Ok(());
    }
    relaunch_as_admin()?;
    state.allow_quit.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn get_audit_logs(state: State<'_, AppState>) -> Vec<AuditLogEntry> {
    state.safety.get_logs()
}

#[tauri::command]
fn clear_audit_logs(state: State<'_, AppState>) {
    state.safety.clear_logs();
}

#[tauri::command]
fn list_backup_snapshots(state: State<'_, AppState>) -> Vec<BackupSnapshot> {
    state.safety.list_snapshots()
}

#[tauri::command]
fn revert_all_to_defaults(state: State<'_, AppState>) -> Result<RevertReport, String> {
    state.safety.revert_all_to_defaults()
}

#[tauri::command]
fn restore_backup_snapshot(
    filename: String,
    state: State<'_, AppState>,
) -> Result<RevertReport, String> {
    state.safety.restore_snapshot(&filename)
}

// --- Settings & Window Commands ---

#[tauri::command]
fn show_main_window(app: AppHandle, state: State<'_, AppState>) {
    if state.started_minimized && !state.initial_show_skipped.swap(true, Ordering::SeqCst) {
        return;
    }
    reveal_main_window(&app);
}

#[tauri::command]
fn open_github_repo(url: Option<String>) -> Result<(), String> {
    let target = url.as_deref().unwrap_or(GITHUB_REPO_URL);
    open_external_url(target)
}

#[tauri::command]
fn get_autostart() -> bool {
    get_autostart_enabled()
}

#[tauri::command]
fn set_autostart(enabled: bool, state: State<'_, AppState>) -> Result<bool, String> {
    state.safety.set_autostart_enabled(enabled)
}

#[tauri::command]
async fn check_for_updates() -> UpdateCheckResult {
    let ver = env!("CARGO_PKG_VERSION").to_string();
    tokio::task::spawn_blocking(move || check_github_updates(&ver))
        .await
        .unwrap_or_else(|_| UpdateCheckResult {
            current_version: env!("CARGO_PKG_VERSION").to_string(),
            latest_version: None,
            update_available: false,
            release_url: format!("{}/releases", GITHUB_REPO_URL),
            message: "Не удалось проверить обновления".to_string(),
        })
}

#[tauri::command]
fn get_app_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.get()
}

#[tauri::command]
fn update_app_settings(
    settings: AppSettings,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    let saved = state.settings.update(settings)?;
    state.safety.record_log(
        "settings",
        "Updated App Settings",
        "settings.json",
        state.safety.is_dry_run(),
        true,
        format!(
            "auto_boost={}, silent_mode={}, minimize_to_tray={}",
            saved.auto_boost_enabled, saved.silent_mode, saved.minimize_to_tray
        ),
    );
    Ok(saved)
}

// --- CPU & Watchdog Commands ---

#[tauri::command]
fn get_cpu_topology(state: State<'_, AppState>) -> CpuTopology {
    state.cpu.get_topology()
}

#[tauri::command]
fn refresh_cpu_topology(state: State<'_, AppState>) -> Result<CpuTopology, String> {
    state.cpu.refresh_topology()
}

#[tauri::command]
fn get_cpu_usage(state: State<'_, AppState>) -> Result<CpuUsageSnapshot, String> {
    state.cpu.sample_usage()
}

#[tauri::command]
fn get_watchdog_state(state: State<'_, AppState>) -> WatchdogStateSnapshot {
    state.cpu.get_watchdog_state()
}

#[tauri::command]
fn set_watchdog_enabled(enabled: bool, state: State<'_, AppState>) -> WatchdogStateSnapshot {
    state.cpu.set_watchdog_enabled(enabled, &state.safety)
}

#[tauri::command]
fn upsert_watchdog_rule(
    rule: WatchdogRule,
    state: State<'_, AppState>,
) -> Result<Vec<WatchdogRule>, String> {
    state.cpu.upsert_rule(rule, &state.safety)
}

#[tauri::command]
fn delete_watchdog_rule(
    rule_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<WatchdogRule>, String> {
    state.cpu.delete_rule(&rule_id, &state.safety)
}

#[tauri::command]
fn list_running_processes(state: State<'_, AppState>) -> Result<Vec<RunningProcessInfo>, String> {
    state.cpu.list_processes()
}

#[tauri::command]
fn apply_process_preset(
    pid: u32,
    exe_name: String,
    preset: WatchdogPreset,
    state: State<'_, AppState>,
) -> Result<String, String> {
    state
        .cpu
        .apply_preset_to_pid(pid, &exe_name, &preset, &state.safety)
}

// --- GPU & Interrupts Commands ---

#[tauri::command]
fn scan_pci_devices() -> Result<Vec<PciDeviceInfo>, String> {
    scan_pci_devices_impl()
}

#[tauri::command]
fn get_gaming_features() -> Result<GamingFeaturesStatus, String> {
    let devices = scan_pci_devices_impl()?;
    Ok(read_gaming_features(&devices))
}

#[tauri::command]
fn set_device_msi_mode(
    device_reg_path: String,
    enable: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    set_msi_mode(&device_reg_path, enable, &state.safety)
}

#[tauri::command]
fn set_device_interrupt_affinity(
    device_reg_path: String,
    logical_cores: Vec<u32>,
    reset_default: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    set_interrupt_affinity(
        &device_reg_path,
        &logical_cores,
        reset_default,
        &state.safety,
    )
}

#[tauri::command]
fn toggle_hags(enable: bool, state: State<'_, AppState>) -> Result<RegistryActionOutcome, String> {
    toggle_hags_impl(enable, &state.safety)
}

// --- RAM & System Timer Commands ---

#[tauri::command]
fn get_memory_snapshot(state: State<'_, AppState>) -> Result<MemorySnapshot, String> {
    state.memory.sample_memory()
}

#[tauri::command]
fn purge_memory(mode: PurgeMode, state: State<'_, AppState>) -> Result<PurgeResult, String> {
    state.memory.purge_memory(mode, &state.safety)
}

#[tauri::command]
fn get_auto_purge_config(state: State<'_, AppState>) -> AutoPurgeConfig {
    state.memory.get_auto_purge_config()
}

#[tauri::command]
fn set_auto_purge_config(
    config: AutoPurgeConfig,
    state: State<'_, AppState>,
) -> Result<AutoPurgeConfig, String> {
    state.memory.set_auto_purge_config(config, &state.safety)
}

#[tauri::command]
fn get_timer_resolution(state: State<'_, AppState>) -> Result<TimerResolutionInfo, String> {
    state.memory.query_timer_resolution()
}

#[tauri::command]
fn set_timer_resolution(
    desired_ms: f64,
    enable: bool,
    reason: String,
    state: State<'_, AppState>,
) -> Result<TimerResolutionInfo, String> {
    state
        .memory
        .set_timer_resolution(desired_ms, enable, &reason, &state.safety)
}

#[tauri::command]
fn set_auto_timer_for_games(enabled: bool, state: State<'_, AppState>) -> TimerResolutionInfo {
    state.memory.set_auto_during_watched_games(enabled)
}

#[tauri::command]
fn toggle_global_timer_requests(
    enable: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    let dry_run = state.safety.is_dry_run();
    state
        .memory
        .toggle_global_timer_requests(enable, &state.safety)?;
    Ok(RegistryActionOutcome {
        dry_run,
        reboot_required: true,
        message: if dry_run {
            format!(
                "[Dry-Run] Simulated GlobalTimerResolutionRequests={}",
                if enable { 1 } else { 0 }
            )
        } else {
            format!(
                "Set GlobalTimerResolutionRequests={} (reboot required)",
                if enable { 1 } else { 0 }
            )
        },
    })
}

#[tauri::command]
fn get_gaming_mode(state: State<'_, AppState>) -> bool {
    *state.gaming_mode_active.lock().expect("gaming_mode mutex")
}

#[tauri::command]
fn get_boost_status(state: State<'_, AppState>) -> BoostStatusReport {
    state
        .last_boost_report
        .lock()
        .expect("boost_report mutex")
        .clone()
}

fn reveal_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn apply_gaming_mode_state(
    app: &AppHandle,
    state: &AppState,
    enabled: bool,
) -> BoostStatusReport {
    let dry_run = state.safety.is_dry_run();
    let is_elevated = state.safety.is_admin();

    *state.gaming_mode_active.lock().expect("gaming_mode mutex") = enabled;
    state.cpu.set_watchdog_enabled(enabled, &state.safety);

    let timer_res = state.memory.set_timer_resolution(
        0.5,
        enabled,
        if enabled {
            "1-Click Gaming Mode"
        } else {
            "Gaming Mode deactivated"
        },
        &state.safety,
    );

    let timer_step = if enabled {
        match timer_res {
            Ok(info) => BoostStepResult {
                key: "timer".to_string(),
                label: "Системный таймер".to_string(),
                applied: !dry_run && info.active_by_apexcore,
                simulated: dry_run,
                needs_admin: false,
                detail: if dry_run {
                    "Симуляция Dry-Run (0.500 мс)".to_string()
                } else {
                    format!(
                        "{:.3} мс активен (ОС: {:.3} мс)",
                        info.requested_ms.unwrap_or(0.5),
                        info.current_ms
                    )
                },
            },
            Err(err) => BoostStepResult {
                key: "timer".to_string(),
                label: "Системный таймер".to_string(),
                applied: false,
                simulated: false,
                needs_admin: false,
                detail: format!("Ошибка NTAPI: {err}"),
            },
        }
    } else {
        BoostStepResult {
            key: "timer".to_string(),
            label: "Системный таймер".to_string(),
            applied: false,
            simulated: false,
            needs_admin: false,
            detail: "Возвращён стандарт ОС".to_string(),
        }
    };

    let watchdog_rules_count = state
        .cpu
        .get_watchdog_state()
        .rules
        .iter()
        .filter(|r| r.enabled)
        .count();

    let watchdog_step = if enabled {
        let matched = if !dry_run {
            state.cpu.tick_watchdog(&state.safety)
        } else {
            None
        };
        let detail = if dry_run {
            format!("Симуляция ({} правил)", watchdog_rules_count)
        } else if let Some(exe) = matched {
            format!("Применено к {}", exe)
        } else if watchdog_rules_count > 0 {
            format!(
                "Активен · {} правил (CPPC2 / P-Cores)",
                watchdog_rules_count
            )
        } else {
            "Активен · Готов к правилам Watchdog".to_string()
        };
        BoostStepResult {
            key: "watchdog".to_string(),
            label: "CPU Watchdog".to_string(),
            applied: !dry_run,
            simulated: dry_run,
            needs_admin: false,
            detail,
        }
    } else {
        BoostStepResult {
            key: "watchdog".to_string(),
            label: "CPU Watchdog".to_string(),
            applied: false,
            simulated: false,
            needs_admin: false,
            detail: "Остановлен".to_string(),
        }
    };

    let standby_step = if enabled {
        let cfg = state.memory.get_auto_purge_config();
        match state.memory.sample_memory() {
            Ok(snap) => {
                if snap.standby_total_mb > cfg.standby_threshold_mb
                    && snap.free_mb < cfg.free_threshold_mb
                {
                    if dry_run {
                        BoostStepResult {
                            key: "standby".to_string(),
                            label: "Standby RAM".to_string(),
                            applied: false,
                            simulated: true,
                            needs_admin: false,
                            detail: format!(
                                "Симуляция очистки ({} МБ Standby)",
                                snap.standby_total_mb
                            ),
                        }
                    } else {
                        match state
                            .memory
                            .purge_memory(PurgeMode::StandbyList, &state.safety)
                        {
                            Ok(res) => BoostStepResult {
                                key: "standby".to_string(),
                                label: "Standby RAM".to_string(),
                                applied: true,
                                simulated: false,
                                needs_admin: false,
                                detail: format!("Очищено {} МБ Standby", res.reclaimed_mb),
                            },
                            Err(_) => BoostStepResult {
                                key: "standby".to_string(),
                                label: "Standby RAM".to_string(),
                                applied: false,
                                simulated: false,
                                needs_admin: !is_elevated,
                                detail: "Нужны права Админа для очистки Standby".to_string(),
                            },
                        }
                    }
                } else {
                    BoostStepResult {
                        key: "standby".to_string(),
                        label: "Standby RAM".to_string(),
                        applied: !dry_run,
                        simulated: dry_run,
                        needs_admin: false,
                        detail: format!(
                            "В норме · свободно {} МБ (Standby {} МБ)",
                            snap.free_mb, snap.standby_total_mb
                        ),
                    }
                }
            }
            Err(_) => BoostStepResult {
                key: "standby".to_string(),
                label: "Standby RAM".to_string(),
                applied: false,
                simulated: dry_run,
                needs_admin: false,
                detail: "Мониторинг активен".to_string(),
            },
        }
    } else {
        BoostStepResult {
            key: "standby".to_string(),
            label: "Standby RAM".to_string(),
            applied: false,
            simulated: false,
            needs_admin: false,
            detail: "Фоновый мониторинг".to_string(),
        }
    };

    let steps = vec![timer_step, watchdog_step, standby_step];
    let applied_count = steps.iter().filter(|s| s.applied).count();
    let total_count = steps.len();
    let summary = if !enabled {
        "Boost выключен — параметры возвращены в стандарт ОС".to_string()
    } else if dry_run {
        "Режим Dry-Run: Boost только симулирован (переключите в Live)".to_string()
    } else {
        format!(
            "Ускорение реально применено ({}/{} модулей активно)",
            applied_count, total_count
        )
    };

    let report = BoostStatusReport {
        active: enabled,
        dry_run,
        is_elevated,
        applied_count,
        total_count,
        summary,
        steps,
    };

    *state.last_boost_report.lock().expect("boost_report mutex") = report.clone();
    sync_tray_visuals(app, &report);
    let _ = app.emit("gaming-mode-changed", enabled);
    let _ = app.emit("boost-status-changed", &report);
    report
}

#[tauri::command]
fn set_gaming_mode(
    enabled: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BoostStatusReport, String> {
    Ok(apply_gaming_mode_state(&app, &state, enabled))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let Some(_single_instance_guard) = try_acquire_single_instance() else {
        return;
    };
    let started_minimized = std::env::args().any(|a| a == "--minimized" || a == "--tray");

    let safety = Arc::new(SafetyVault::new());
    let cpu = Arc::new(CpuManagerState::new(safety.base_dir()));
    let memory = Arc::new(MemoryTimerState::new(safety.base_dir()));
    let settings = Arc::new(SettingsState::new(safety.base_dir()));
    let initial_report = BoostStatusReport {
        active: false,
        dry_run: safety.is_dry_run(),
        is_elevated: safety.is_admin(),
        applied_count: 0,
        total_count: 3,
        summary: "Ожидание активации Boost".to_string(),
        steps: Vec::new(),
    };

    let app_state = AppState {
        safety: Arc::clone(&safety),
        cpu: Arc::clone(&cpu),
        memory: Arc::clone(&memory),
        settings: Arc::clone(&settings),
        gaming_mode_active: Arc::new(Mutex::new(false)),
        allow_quit: Arc::new(AtomicBool::new(false)),
        started_minimized,
        initial_show_skipped: AtomicBool::new(false),
        tray_status_item: Mutex::new(None),
        tray_toggle_item: Mutex::new(None),
        last_boost_report: Mutex::new(initial_report),
    };

    let memory_on_exit = Arc::clone(&memory);

    let app = tauri::Builder::default()
        .manage(app_state)
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let st = window.app_handle().state::<AppState>();
                    let quitting = st.allow_quit.load(Ordering::SeqCst);
                    let hide_to_tray = st.settings.get().minimize_to_tray;
                    if !quitting && hide_to_tray {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .setup(|app| {
            let state = app.state::<AppState>();
            let app_bg = app.handle().clone();
            let cpu_bg = Arc::clone(&state.cpu);
            let mem_bg = Arc::clone(&state.memory);
            let safety_bg = Arc::clone(&state.safety);
            let settings_bg = Arc::clone(&state.settings);
            let gaming_bg = Arc::clone(&state.gaming_mode_active);

            // Background Watchdog + Silent Autopilot + Auto-Timer loop (2s poll)
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
                let mut autopilot_engaged = false;
                let mut game_timer_held = false;
                loop {
                    interval.tick().await;
                    let cfg = settings_bg.get();
                    let manual_gaming = *gaming_bg.lock().expect("gaming_mode mutex");

                    if cfg.auto_boost_enabled {
                        if let Some(exe) = cpu_bg.detect_running_gaming_rule() {
                            if !manual_gaming && !autopilot_engaged {
                                if let Some(st) = app_bg.try_state::<AppState>() {
                                    apply_gaming_mode_state(&app_bg, &st, true);
                                    autopilot_engaged = true;
                                    safety_bg.record_log(
                                        "autopilot",
                                        "Auto-Boost Engaged",
                                        &exe,
                                        safety_bg.is_dry_run(),
                                        true,
                                        format!("Detected watched game {}, Boost engaged automatically.", exe),
                                    );
                                }
                            }
                        } else if autopilot_engaged {
                            if let Some(st) = app_bg.try_state::<AppState>() {
                                apply_gaming_mode_state(&app_bg, &st, false);
                                autopilot_engaged = false;
                                safety_bg.record_log(
                                    "autopilot",
                                    "Auto-Boost Reverted",
                                    "Watchdog",
                                    safety_bg.is_dry_run(),
                                    true,
                                    "Watched game exited; reverted Boost to idle.".to_string(),
                                );
                            }
                        }
                    }

                    let active_game = cpu_bg.tick_watchdog(&safety_bg);
                    let current_gaming = *gaming_bg.lock().expect("gaming_mode mutex");
                    if mem_bg.is_auto_during_watched_games() {
                        if let Some(exe) = active_game {
                            if !game_timer_held {
                                let _ = mem_bg.set_timer_resolution(
                                    0.5,
                                    true,
                                    &format!("Watched game: {}", exe),
                                    &safety_bg,
                                );
                                game_timer_held = true;
                            }
                        } else if game_timer_held {
                            if !current_gaming {
                                let _ = mem_bg.set_timer_resolution(
                                    0.5,
                                    false,
                                    "Watched game exited",
                                    &safety_bg,
                                );
                            }
                            game_timer_held = false;
                        }
                    }
                }
            });

            // Background Smart Memory Auto-Purge Guard (5s poll)
            let mem_purge_bg = Arc::clone(&state.memory);
            let safety_purge_bg = Arc::clone(&state.safety);
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
                loop {
                    interval.tick().await;
                    mem_purge_bg.tick_auto_purge(&safety_purge_bg);
                }
            });

            // Windows System Tray with dynamic Green/Amber/Red status dot
            let status_item = MenuItem::with_id(
                app,
                "status_label",
                "○ Статус: Ожидание",
                false,
                None::<&str>,
            )?;
            let toggle_item =
                MenuItem::with_id(app, "toggle_gaming", "Включить Boost", true, None::<&str>)?;
            let show_item =
                MenuItem::with_id(app, "show", "Открыть ApexCore", true, None::<&str>)?;
            let revert_item = MenuItem::with_id(
                app,
                "revert_all",
                "Сбросить всё по умолчанию",
                true,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &status_item,
                    &toggle_item,
                    &show_item,
                    &revert_item,
                    &quit_item,
                ],
            )?;

            *state
                .tray_status_item
                .lock()
                .expect("tray_status_item mutex") = Some(status_item);
            *state
                .tray_toggle_item
                .lock()
                .expect("tray_toggle_item mutex") = Some(toggle_item);

            if let Ok(icon) = build_tray_icon_with_status_dot(false, state.safety.is_dry_run()) {
                let _ = TrayIconBuilder::with_id(TRAY_ID)
                    .icon(icon)
                    .tooltip("ApexCore · Ожидание (в трее)")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_tray_icon_event(|tray, event| match event {
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                        | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        } => {
                            reveal_main_window(tray.app_handle());
                        }
                        _ => {}
                    })
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "show" => reveal_main_window(app),
                        "toggle_gaming" => {
                            if let Some(st) = app.try_state::<AppState>() {
                                let next = !*st
                                    .gaming_mode_active
                                    .lock()
                                    .expect("gaming_mode mutex");
                                apply_gaming_mode_state(app, &st, next);
                            }
                        }
                        "revert_all" => {
                            if let Some(st) = app.try_state::<AppState>() {
                                apply_gaming_mode_state(app, &st, false);
                                let _ = st.safety.revert_all_to_defaults();
                            }
                        }
                        "quit" => {
                            if let Some(st) = app.try_state::<AppState>() {
                                st.allow_quit.store(true, Ordering::SeqCst);
                                st.memory.release_timer_on_exit();
                            }
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .build(app);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_safety_status,
            set_dry_run,
            request_elevation,
            get_audit_logs,
            clear_audit_logs,
            list_backup_snapshots,
            revert_all_to_defaults,
            restore_backup_snapshot,
            show_main_window,
            open_github_repo,
            get_autostart,
            set_autostart,
            check_for_updates,
            get_app_settings,
            update_app_settings,
            get_cpu_topology,
            refresh_cpu_topology,
            get_cpu_usage,
            get_watchdog_state,
            set_watchdog_enabled,
            upsert_watchdog_rule,
            delete_watchdog_rule,
            list_running_processes,
            apply_process_preset,
            scan_pci_devices,
            get_gaming_features,
            set_device_msi_mode,
            set_device_interrupt_affinity,
            toggle_hags,
            get_memory_snapshot,
            purge_memory,
            get_auto_purge_config,
            set_auto_purge_config,
            get_timer_resolution,
            set_timer_resolution,
            set_auto_timer_for_games,
            toggle_global_timer_requests,
            get_gaming_mode,
            get_boost_status,
            set_gaming_mode,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ApexCore");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            memory_on_exit.release_timer_on_exit();
        }
    });
}
