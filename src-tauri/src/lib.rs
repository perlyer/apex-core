pub mod modules;

use modules::cpu_manager::{
    CpuManagerState, CpuTopology, CpuUsageSnapshot, RunningProcessInfo, SmartActivitySnapshot,
    WatchdogPreset, WatchdogRule, WatchdogStateSnapshot,
};
use modules::diagnostics::{
    build_system_audit, run_latency_benchmark as run_latency_benchmark_impl,
    scan_installed_games as scan_installed_games_impl, InstalledGameInfo, LatencyBenchmarkReport,
    SystemAuditReport,
};
use modules::gpu_interrupts::{
    read_gaming_features, scan_pci_devices as scan_pci_devices_impl, set_interrupt_affinity,
    set_msi_mode, toggle_game_dvr as toggle_game_dvr_impl,
    toggle_game_mode as toggle_game_mode_impl, toggle_hags as toggle_hags_impl,
    toggle_mpo_disabled as toggle_mpo_disabled_impl, GamingFeaturesStatus, PciDeviceInfo,
    RegistryActionOutcome,
};
use modules::memory_timer::{
    AutoPurgeConfig, MemorySnapshot, MemoryTimerState, PurgeMode, PurgeResult, TimerResolutionInfo,
};
use modules::nic_tuner::{
    apply_mmcss_gaming_profile, optimize_nic_adapter as optimize_nic_adapter_impl,
    read_mmcss_status, scan_network_adapters as scan_network_adapters_impl,
    set_nic_parameter as set_nic_parameter_impl, MmcssStatus, NetworkAdapterInfo,
};
use modules::power_plan::{
    query_bus_power_status, set_core_parking_disabled as set_core_parking_disabled_impl,
    set_pcie_aspm as set_pcie_aspm_impl,
    set_usb_selective_suspend as set_usb_selective_suspend_impl, BusPowerStatus, PowerPlanState,
};
use modules::safety_vault::{
    append_startup_log, get_autostart_enabled, get_autostart_status as get_autostart_status_impl,
    normalize_win_path, open_external_url, relaunch_as_admin, try_acquire_single_instance,
    wait_for_pid_exit, AuditLogEntry, AutostartStatus, BackupSnapshot, RevertReport, SafetyStatus,
    SafetyVault, SingleInstanceGuard,
};
use modules::settings::{
    check_github_updates, detect_install_kind,
    download_and_install_update as download_and_install_update_impl,
    parse_and_validate_profile_json, parse_hotkey_combo, resolve_is_english, ApexCoreProfileBundle,
    AppSettings, ProfileImportResult, SettingsState, UpdateCheckResult, UpdateInstallResult,
    UpdateProgressEvent, GITHUB_REPO_URL, PROFILE_SCHEMA_VERSION,
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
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
pub struct SessionStats {
    pub boost_started_at_unix: Option<i64>,
    pub games_boosted_count: usize,
    pub standby_reclaimed_mb: u64,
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
    pub boosted_games: Vec<String>,
    pub offloaded_apps: Vec<String>,
    pub active_profile: String,
    #[serde(default)]
    pub session_stats: SessionStats,
}

pub struct AppState {
    pub safety: Arc<SafetyVault>,
    pub cpu: Arc<CpuManagerState>,
    pub memory: Arc<MemoryTimerState>,
    pub power: Arc<PowerPlanState>,
    pub settings: Arc<SettingsState>,
    pub lang_override: Option<String>,
    pub gaming_mode_active: Arc<Mutex<bool>>,
    pub boost_started_at_unix: Mutex<Option<i64>>,
    pub allow_quit: Arc<AtomicBool>,
    pub single_instance_guard: Mutex<Option<SingleInstanceGuard>>,
    pub hotkey_thread_id: Arc<AtomicU32>,
    pub started_minimized: bool,
    pub initial_show_skipped: AtomicBool,
    pub tray_status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_show_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_revert_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_quit_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub last_boost_report: Mutex<BoostStatusReport>,
    pub latest_update: Mutex<Option<UpdateCheckResult>>,
    pub update_in_progress: Arc<AtomicBool>,
}

fn current_session_stats(state: &AppState) -> SessionStats {
    SessionStats {
        boost_started_at_unix: *state
            .boost_started_at_unix
            .lock()
            .expect("boost_started_at_unix mutex"),
        games_boosted_count: state.cpu.session_boosted_games_count(),
        standby_reclaimed_mb: state.memory.session_reclaimed_mb(),
    }
}

fn state_is_english(state: &AppState) -> bool {
    let cfg = state.settings.get();
    resolve_is_english(&cfg.language, state.lang_override.as_deref())
}

fn parse_wait_pid_arg() -> Option<u32> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if let Some(val) = arg.strip_prefix("--wait-pid=") {
            if let Ok(pid) = val.trim().parse::<u32>() {
                return Some(pid);
            }
        } else if arg == "--wait-pid" {
            if let Some(val) = args.next() {
                if let Ok(pid) = val.trim().parse::<u32>() {
                    return Some(pid);
                }
            }
        }
    }
    None
}

fn parse_lang_override_arg() -> Option<String> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if let Some(val) = arg.strip_prefix("--lang=") {
            let norm = val.trim().to_ascii_lowercase();
            if norm == "en" || norm == "ru" {
                return Some(norm);
            }
        } else if arg == "--lang" {
            if let Some(val) = args.next() {
                let norm = val.trim().to_ascii_lowercase();
                if norm == "en" || norm == "ru" {
                    return Some(norm);
                }
            }
        }
    }
    None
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

pub fn sync_tray_visuals(app: &AppHandle, report: &BoostStatusReport, is_en: bool) {
    let quantum = if report.active_profile == "laptop" {
        "1.000"
    } else {
        "0.500"
    };
    let unit = if is_en { "ms" } else { "мс" };

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(icon) = build_tray_icon_with_status_dot(report.active, report.dry_run) {
            let _ = tray.set_icon(Some(icon));
        }
        let tip = if report.active && !report.dry_run {
            if is_en {
                format!("ApexCore · Boost ACTIVE ({} ms · Watchdog)", quantum)
            } else {
                format!("ApexCore · Boost АКТИВЕН ({} мс · Watchdog)", quantum)
            }
        } else if report.active && report.dry_run {
            if is_en {
                "ApexCore · Boost [Dry-Run simulation]".to_string()
            } else {
                "ApexCore · Boost [Dry-Run симуляция]".to_string()
            }
        } else if is_en {
            "ApexCore · Idle (in tray)".to_string()
        } else {
            "ApexCore · Ожидание (в трее)".to_string()
        };
        let _ = tray.set_tooltip(Some(&tip));
    }

    if let Some(st) = app.try_state::<AppState>() {
        if let Some(item) = st
            .tray_status_item
            .lock()
            .expect("tray_status_item mutex")
            .as_ref()
        {
            let status_txt = if report.active && !report.dry_run {
                if is_en {
                    format!("● Status: Boost ACTIVE ({} {})", quantum, unit)
                } else {
                    format!("● Статус: Boost АКТИВЕН ({} {})", quantum, unit)
                }
            } else if report.active && report.dry_run {
                if is_en {
                    "● Status: Simulation (Dry-Run)".to_string()
                } else {
                    "● Статус: Симуляция (Dry-Run)".to_string()
                }
            } else if is_en {
                "○ Status: Idle".to_string()
            } else {
                "○ Статус: Ожидание".to_string()
            };
            let _ = item.set_text(&status_txt);
        }
        if let Some(item) = st
            .tray_toggle_item
            .lock()
            .expect("tray_toggle_item mutex")
            .as_ref()
        {
            let toggle_txt = if report.active {
                if is_en {
                    "Disable Boost"
                } else {
                    "Выключить Boost"
                }
            } else if is_en {
                "Enable Boost"
            } else {
                "Включить Boost"
            };
            let _ = item.set_text(toggle_txt);
        }
        if let Some(item) = st
            .tray_show_item
            .lock()
            .expect("tray_show_item mutex")
            .as_ref()
        {
            let _ = item.set_text(if is_en {
                "Open ApexCore"
            } else {
                "Открыть ApexCore"
            });
        }
        if let Some(item) = st
            .tray_revert_item
            .lock()
            .expect("tray_revert_item mutex")
            .as_ref()
        {
            let _ = item.set_text(if is_en {
                "Restore All Defaults"
            } else {
                "Сбросить всё по умолчанию"
            });
        }
        if let Some(item) = st
            .tray_quit_item
            .lock()
            .expect("tray_quit_item mutex")
            .as_ref()
        {
            let _ = item.set_text(if is_en { "Quit" } else { "Выход" });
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
    let is_en = state_is_english(&state);
    if active {
        apply_gaming_mode_state(&app, &state, true);
    } else {
        let report = BoostStatusReport {
            active: false,
            dry_run: enabled,
            is_elevated: status.is_elevated,
            applied_count: 0,
            total_count: 4,
            summary: if is_en {
                "Ready to engage Boost".to_string()
            } else {
                "Ожидание активации Boost".to_string()
            },
            steps: Vec::new(),
            boosted_games: Vec::new(),
            offloaded_apps: Vec::new(),
            active_profile: state.settings.get().boost_profile,
            session_stats: current_session_stats(&state),
        };
        *state.last_boost_report.lock().expect("boost_report mutex") = report.clone();
        sync_tray_visuals(&app, &report, is_en);
        let _ = app.emit("boost-status-changed", &report);
    }
    status
}

fn release_runtime_guards(state: &AppState) {
    *state
        .single_instance_guard
        .lock()
        .expect("single_instance mutex") = None;
    state.allow_quit.store(true, Ordering::SeqCst);
    state.memory.release_timer_on_exit();
    state.cpu.restore_all_modified_processes(&state.safety);
    state.power.restore_on_exit();
}

fn schedule_process_exit(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(80));
        app.exit(0);
        std::thread::sleep(std::time::Duration::from_millis(1500));
        std::process::exit(0);
    });
}

#[tauri::command]
fn request_elevation(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.safety.is_admin() {
        return Ok(());
    }
    relaunch_as_admin()?;
    release_runtime_guards(&state);
    schedule_process_exit(app);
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
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn get_autostart() -> bool {
    get_autostart_enabled()
}

#[tauri::command]
fn get_autostart_status() -> AutostartStatus {
    get_autostart_status_impl()
}

#[tauri::command]
fn set_autostart(enabled: bool, state: State<'_, AppState>) -> Result<AutostartStatus, String> {
    state.safety.set_autostart_enabled(enabled)
}

#[tauri::command]
fn get_cached_update_status(state: State<'_, AppState>) -> Option<UpdateCheckResult> {
    state
        .latest_update
        .lock()
        .expect("latest_update mutex")
        .clone()
}

async fn run_and_cache_update_check(
    app: &AppHandle,
    ver: String,
    is_en: bool,
) -> UpdateCheckResult {
    let _ = app.emit(
        "update-status",
        UpdateProgressEvent {
            stage: "checking".to_string(),
            message: if is_en {
                "Checking GitHub Releases...".to_string()
            } else {
                "Проверка обновлений на GitHub...".to_string()
            },
            latest_version: None,
        },
    );

    let fallback_ver = ver.clone();
    let res = tokio::task::spawn_blocking(move || check_github_updates(&ver, is_en))
        .await
        .unwrap_or_else(|_| UpdateCheckResult {
            current_version: fallback_ver,
            latest_version: None,
            update_available: false,
            release_url: format!("{}/releases", GITHUB_REPO_URL),
            message: if is_en {
                "Failed to check for updates".to_string()
            } else {
                "Не удалось проверить обновления".to_string()
            },
            asset_name: None,
            download_url: None,
            expected_sha256: None,
            asset_size_bytes: None,
            release_notes: None,
            checked_at: chrono::Local::now().format("%H:%M:%S").to_string(),
            install_kind: detect_install_kind().as_str().to_string(),
        });

    if let Some(st) = app.try_state::<AppState>() {
        *st.latest_update.lock().expect("latest_update mutex") = Some(res.clone());
    }

    if res.update_available {
        let _ = app.emit("update-available", &res);
        let _ = app.emit(
            "update-status",
            UpdateProgressEvent {
                stage: "available".to_string(),
                message: res.message.clone(),
                latest_version: res.latest_version.clone(),
            },
        );
    } else {
        let _ = app.emit(
            "update-status",
            UpdateProgressEvent {
                stage: "up_to_date".to_string(),
                message: res.message.clone(),
                latest_version: res.latest_version.clone(),
            },
        );
    }

    res
}

#[tauri::command]
async fn check_for_updates(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateCheckResult, String> {
    let ver = env!("CARGO_PKG_VERSION").to_string();
    let is_en = state_is_english(&state);
    Ok(run_and_cache_update_check(&app, ver, is_en).await)
}

#[tauri::command]
async fn download_and_install_update(
    download_url: String,
    asset_name: String,
    expected_sha256: Option<String>,
    silent_relaunch: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateInstallResult, String> {
    let is_en = state_is_english(&state);
    if state
        .update_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(if is_en {
            "Update installation is already running.".to_string()
        } else {
            "Установка обновления уже выполняется.".to_string()
        });
    }

    let safety = Arc::clone(&state.safety);
    let app_cb = app.clone();
    let latest_ver = state
        .latest_update
        .lock()
        .expect("latest_update mutex")
        .as_ref()
        .and_then(|u| u.latest_version.clone());
    let relaunch_min = silent_relaunch.unwrap_or(false);

    let worker = tokio::task::spawn_blocking(move || {
        download_and_install_update_impl(
            &download_url,
            &asset_name,
            expected_sha256.as_deref(),
            false,
            relaunch_min,
            &safety,
            is_en,
            |stage, msg| {
                let _ = app_cb.emit(
                    "update-status",
                    UpdateProgressEvent {
                        stage: stage.to_string(),
                        message: msg.to_string(),
                        latest_version: latest_ver.clone(),
                    },
                );
            },
        )
    })
    .await;

    match worker {
        Ok(Ok(res)) => {
            if !res.dry_run && res.launched {
                release_runtime_guards(&state);
                schedule_process_exit(app);
            } else {
                state.update_in_progress.store(false, Ordering::SeqCst);
            }
            Ok(res)
        }
        Ok(Err(err)) => {
            state.update_in_progress.store(false, Ordering::SeqCst);
            let _ = app.emit(
                "update-status",
                UpdateProgressEvent {
                    stage: "error".to_string(),
                    message: err.clone(),
                    latest_version: None,
                },
            );
            Err(err)
        }
        Err(e) => {
            state.update_in_progress.store(false, Ordering::SeqCst);
            Err(format!("Update worker panicked: {e}"))
        }
    }
}

#[tauri::command]
fn export_profile_json(state: State<'_, AppState>) -> Result<String, String> {
    let settings = state.settings.get();
    let watchdog_rules = state.cpu.get_watchdog_state().rules;
    let auto_purge = state.memory.get_auto_purge_config();
    let bundle = ApexCoreProfileBundle {
        schema_version: PROFILE_SCHEMA_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        exported_at: chrono::Local::now().to_rfc3339(),
        settings,
        watchdog_rules,
        auto_purge,
    };
    let json = serde_json::to_string_pretty(&bundle)
        .map_err(|e| format!("Failed to serialize profile bundle: {e}"))?;
    state.safety.record_log(
        "settings",
        "Exported Profile Bundle",
        "apexcore-profile.json",
        state.safety.is_dry_run(),
        true,
        format!(
            "Exported {} watchdog rule(s) and {} exclusion(s)",
            bundle.watchdog_rules.len(),
            bundle.settings.offload_exclusions.len()
        ),
    );
    Ok(json)
}

#[tauri::command]
fn import_profile_json(
    json: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ProfileImportResult, String> {
    let bundle = parse_and_validate_profile_json(&json)?;
    let dry_run = state.safety.is_dry_run();
    let is_en = state_is_english(&state);
    let rules_count = bundle.watchdog_rules.len();
    let excl_count = bundle.settings.offload_exclusions.len();

    if dry_run {
        let msg = if is_en {
            format!(
                "[SIMULATED] Would import {} Watchdog rule(s) and {} exclusion(s).",
                rules_count, excl_count
            )
        } else {
            format!(
                "[СИМУЛЯЦИЯ] Импорт {} правил Watchdog и {} исключений.",
                rules_count, excl_count
            )
        };
        state.safety.record_log(
            "settings",
            "Import Profile Bundle (Dry-Run)",
            "apexcore-profile.json",
            true,
            true,
            msg.clone(),
        );
        return Ok(ProfileImportResult {
            dry_run: true,
            rules_imported: rules_count,
            exclusions_imported: excl_count,
            message: msg,
        });
    }

    let saved_settings = state.settings.update(bundle.settings)?;
    notify_hotkey_reload(&state);
    let saved_rules = state
        .cpu
        .replace_all_rules(bundle.watchdog_rules, &state.safety)?;
    let _ = state
        .memory
        .set_auto_purge_config(bundle.auto_purge, &state.safety)?;

    let new_is_en = resolve_is_english(&saved_settings.language, state.lang_override.as_deref());
    let active = *state.gaming_mode_active.lock().expect("gaming_mode mutex");
    if active {
        apply_gaming_mode_state(&app, &state, true);
    } else {
        let mut rep = state.last_boost_report.lock().expect("boost_report mutex");
        rep.active_profile = saved_settings.boost_profile.clone();
        rep.summary = if new_is_en {
            "Ready to engage Boost".to_string()
        } else {
            "Ожидание активации Boost".to_string()
        };
        let snapshot = rep.clone();
        drop(rep);
        sync_tray_visuals(&app, &snapshot, new_is_en);
        let _ = app.emit("boost-status-changed", &snapshot);
    }

    let msg = if new_is_en {
        format!(
            "Imported settings, {} Watchdog rule(s), and {} exclusion(s).",
            saved_rules.len(),
            saved_settings.offload_exclusions.len()
        )
    } else {
        format!(
            "Импортированы настройки, {} правил Watchdog и {} исключений.",
            saved_rules.len(),
            saved_settings.offload_exclusions.len()
        )
    };
    state.safety.record_log(
        "settings",
        "Imported Profile Bundle",
        "apexcore-profile.json",
        false,
        true,
        msg.clone(),
    );

    Ok(ProfileImportResult {
        dry_run: false,
        rules_imported: saved_rules.len(),
        exclusions_imported: saved_settings.offload_exclusions.len(),
        message: msg,
    })
}

#[tauri::command]
fn get_app_settings(state: State<'_, AppState>) -> AppSettings {
    let mut cfg = state.settings.get();
    if let Some(ref lang) = state.lang_override {
        cfg.language = lang.clone();
    }
    cfg
}

#[tauri::command]
fn update_app_settings(
    mut settings: AppSettings,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    if let Some((_, _, canonical)) = parse_hotkey_combo(&settings.global_hotkey) {
        settings.global_hotkey = canonical;
    } else {
        settings.global_hotkey = state.settings.get().global_hotkey;
    }
    let saved = state.settings.update(settings)?;
    notify_hotkey_reload(&state);
    state.safety.record_log(
        "settings",
        "Updated App Settings",
        "settings.json",
        state.safety.is_dry_run(),
        true,
        format!(
            "auto_boost={}, silent_mode={}, minimize_to_tray={}, hotkey={}, streamer={}, lang={}",
            saved.auto_boost_enabled,
            saved.silent_mode,
            saved.minimize_to_tray,
            saved.global_hotkey,
            saved.streamer_mode,
            saved.language
        ),
    );
    let is_en = resolve_is_english(&saved.language, state.lang_override.as_deref());
    let active = *state.gaming_mode_active.lock().expect("gaming_mode mutex");
    if active {
        apply_gaming_mode_state(&app, &state, true);
    } else {
        let mut rep = state.last_boost_report.lock().expect("boost_report mutex");
        rep.active_profile = saved.boost_profile.clone();
        rep.summary = if is_en {
            "Ready to engage Boost".to_string()
        } else {
            "Ожидание активации Boost".to_string()
        };
        let snapshot = rep.clone();
        drop(rep);
        sync_tray_visuals(&app, &snapshot, is_en);
        let _ = app.emit("boost-status-changed", &snapshot);
    }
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

#[tauri::command]
fn toggle_game_mode(
    enable: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    toggle_game_mode_impl(enable, &state.safety)
}

#[tauri::command]
fn toggle_mpo_disabled(
    disable_mpo: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    toggle_mpo_disabled_impl(disable_mpo, &state.safety)
}

#[tauri::command]
fn toggle_game_dvr(
    enable_dvr: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    toggle_game_dvr_impl(enable_dvr, &state.safety)
}

#[tauri::command]
fn set_core_parking_disabled(
    disable_parking: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    set_core_parking_disabled_impl(disable_parking, &state.safety)
}

#[tauri::command]
fn scan_network_adapters() -> Result<Vec<NetworkAdapterInfo>, String> {
    scan_network_adapters_impl()
}

#[tauri::command]
fn set_nic_parameter(
    registry_subkey: String,
    param_name: String,
    value: String,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    set_nic_parameter_impl(&registry_subkey, &param_name, &value, &state.safety)
}

#[tauri::command]
fn optimize_nic_adapter(
    registry_subkey: String,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    optimize_nic_adapter_impl(&registry_subkey, &state.safety)
}

#[tauri::command]
fn get_mmcss_status() -> MmcssStatus {
    read_mmcss_status()
}

#[tauri::command]
fn apply_mmcss_profile(
    enable_gaming: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    apply_mmcss_gaming_profile(enable_gaming, &state.safety)
}

#[tauri::command]
fn get_bus_power_status() -> BusPowerStatus {
    query_bus_power_status()
}

#[tauri::command]
fn set_usb_selective_suspend(
    disable: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    set_usb_selective_suspend_impl(disable, &state.safety)
}

#[tauri::command]
fn set_pcie_aspm(
    disable_aspm: bool,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    set_pcie_aspm_impl(disable_aspm, &state.safety)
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
    let mut rep = state
        .last_boost_report
        .lock()
        .expect("boost_report mutex")
        .clone();
    rep.session_stats = current_session_stats(&state);
    rep
}

#[tauri::command]
fn run_system_audit(state: State<'_, AppState>) -> Result<SystemAuditReport, String> {
    let devices = scan_pci_devices_impl()?;
    let features = read_gaming_features(&devices);
    let timer = state.memory.query_timer_resolution()?;
    let power = state.power.query_active_scheme();
    let (guid, name) = match &power {
        Some((g, n)) => (Some(g.as_str()), Some(n.as_str())),
        None => (None, None),
    };
    let mmcss = read_mmcss_status();
    let bus_power = query_bus_power_status();
    Ok(build_system_audit(
        &devices, &features, &timer, guid, name, &mmcss, &bus_power,
    ))
}

#[tauri::command]
fn apply_audit_fix(
    action: String,
    target: Option<String>,
    state: State<'_, AppState>,
) -> Result<RegistryActionOutcome, String> {
    let is_en = state_is_english(&state);
    match action.as_str() {
        "enable_gpu_msi" => {
            let reg_path = target.ok_or_else(|| "Missing GPU device registry path".to_string())?;
            set_msi_mode(&reg_path, true, &state.safety)
        }
        "move_gpu_irq" => {
            let reg_path = target.ok_or_else(|| "Missing GPU device registry path".to_string())?;
            let topo = state.cpu.get_topology();
            let candidate = topo
                .cores
                .iter()
                .find(|c| {
                    c.core_index != 0 && c.cppc_rank >= 3 && format!("{:?}", c.core_kind) == "PCore"
                })
                .or_else(|| topo.cores.iter().find(|c| c.core_index != 0))
                .or_else(|| topo.cores.first());
            let logical_idx = candidate
                .and_then(|c| c.threads.first())
                .map(|t| t.logical_index)
                .unwrap_or(2);
            set_interrupt_affinity(&reg_path, &[logical_idx], false, &state.safety)
        }
        "enable_global_timer" => {
            let dry_run = state.safety.is_dry_run();
            state
                .memory
                .toggle_global_timer_requests(true, &state.safety)?;
            Ok(RegistryActionOutcome {
                dry_run,
                reboot_required: true,
                message: if dry_run {
                    if is_en {
                        "[Dry-Run] Simulated GlobalTimerResolutionRequests=1".to_string()
                    } else {
                        "[Dry-Run] Симуляция GlobalTimerResolutionRequests=1".to_string()
                    }
                } else if is_en {
                    "Enabled GlobalTimerResolutionRequests=1 (reboot required)".to_string()
                } else {
                    "Включён GlobalTimerResolutionRequests=1 (нужна перезагрузка)".to_string()
                },
            })
        }
        "boost_power_plan" => {
            let dry_run = state.safety.is_dry_run();
            let status = state.power.engage_boost(&state.safety, is_en);
            Ok(RegistryActionOutcome {
                dry_run,
                reboot_required: false,
                message: status.detail,
            })
        }
        "enable_game_mode" => toggle_game_mode_impl(true, &state.safety),
        "disable_game_dvr" => toggle_game_dvr_impl(false, &state.safety),
        "optimize_mmcss" => apply_mmcss_gaming_profile(true, &state.safety),
        "optimize_bus_power" => {
            let c = set_core_parking_disabled_impl(true, &state.safety)?;
            let u = set_usb_selective_suspend_impl(true, &state.safety)?;
            let p = set_pcie_aspm_impl(true, &state.safety)?;
            Ok(RegistryActionOutcome {
                dry_run: c.dry_run || u.dry_run || p.dry_run,
                reboot_required: false,
                message: format!("{} {} {}", c.message, u.message, p.message),
            })
        }
        _ => Err(format!("Unsupported audit fix action: {action}")),
    }
}

#[tauri::command]
async fn run_latency_benchmark(
    state: State<'_, AppState>,
) -> Result<LatencyBenchmarkReport, String> {
    let active = *state.gaming_mode_active.lock().expect("gaming_mode mutex");
    tokio::task::spawn_blocking(move || run_latency_benchmark_impl(active))
        .await
        .map_err(|e| format!("Latency benchmark task failed: {e}"))?
}

#[tauri::command]
async fn scan_installed_games(
    state: State<'_, AppState>,
) -> Result<Vec<InstalledGameInfo>, String> {
    let rules = state.cpu.get_watchdog_state().rules;
    tokio::task::spawn_blocking(move || scan_installed_games_impl(&rules))
        .await
        .map_err(|e| format!("Game scanner task failed: {e}"))
}

fn reveal_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn build_watchdog_step(
    enabled: bool,
    dry_run: bool,
    smart_detect: bool,
    rules_count: usize,
    activity: &SmartActivitySnapshot,
    is_en: bool,
) -> BoostStepResult {
    let label = if is_en {
        "CPU & Games".to_string()
    } else {
        "CPU и Игры".to_string()
    };

    if !enabled {
        return BoostStepResult {
            key: "watchdog".to_string(),
            label,
            applied: false,
            simulated: false,
            needs_admin: false,
            detail: if is_en {
                "Stopped".to_string()
            } else {
                "Остановлен".to_string()
            },
        };
    }

    let detail = if dry_run {
        if is_en {
            format!("Simulated ({} rules)", rules_count)
        } else {
            format!("Симуляция ({} правил)", rules_count)
        }
    } else if !activity.boosted_games.is_empty() && !activity.offloaded_apps.is_empty() {
        if is_en {
            format!(
                "{} · offloaded: {} apps",
                activity.boosted_games.join(", "),
                activity.offloaded_apps.len()
            )
        } else {
            format!(
                "{} · фон: {} проц.",
                activity.boosted_games.join(", "),
                activity.offloaded_apps.len()
            )
        }
    } else if !activity.boosted_games.is_empty() {
        if is_en {
            format!("Game: {}", activity.boosted_games.join(", "))
        } else {
            format!("Игра: {}", activity.boosted_games.join(", "))
        }
    } else if !activity.offloaded_apps.is_empty() {
        if is_en {
            format!(
                "Offloaded: {} · watching games",
                activity.offloaded_apps.len()
            )
        } else {
            format!(
                "Фон разгружен: {} · ждёт игру",
                activity.offloaded_apps.len()
            )
        }
    } else if smart_detect {
        if is_en {
            format!("Auto game detect · {} rules", rules_count)
        } else {
            format!("Авто-поиск игр · {} правил", rules_count)
        }
    } else if rules_count > 0 {
        if is_en {
            format!("Active · {} rules", rules_count)
        } else {
            format!("Активен · {} правил", rules_count)
        }
    } else if is_en {
        "Active · Watching games".to_string()
    } else {
        "Активен · Ожидает игры".to_string()
    };

    BoostStepResult {
        key: "watchdog".to_string(),
        label,
        applied: !dry_run,
        simulated: dry_run,
        needs_admin: false,
        detail,
    }
}

pub fn apply_gaming_mode_state(
    app: &AppHandle,
    state: &AppState,
    enabled: bool,
) -> BoostStatusReport {
    let dry_run = state.safety.is_dry_run();
    let is_elevated = state.safety.is_admin();
    let is_en = state_is_english(state);
    let cfg = state.settings.get();
    let is_laptop = cfg.boost_profile == "laptop";
    let desired_timer_ms = if is_laptop { 1.0 } else { 0.5 };

    let prev_enabled = *state.gaming_mode_active.lock().expect("gaming_mode mutex");
    *state.gaming_mode_active.lock().expect("gaming_mode mutex") = enabled;
    if enabled && !prev_enabled {
        *state
            .boost_started_at_unix
            .lock()
            .expect("boost_started_at_unix mutex") = Some(chrono::Utc::now().timestamp());
        state.cpu.reset_session_boosted_games();
    } else if !enabled {
        *state
            .boost_started_at_unix
            .lock()
            .expect("boost_started_at_unix mutex") = None;
    }
    state.cpu.set_watchdog_enabled(enabled, &state.safety);

    let timer_res = state.memory.set_timer_resolution(
        desired_timer_ms,
        enabled,
        if enabled {
            if is_laptop {
                "Laptop Mode (1.000 ms)"
            } else {
                "Desktop Boost (0.500 ms)"
            }
        } else {
            "Gaming Mode deactivated"
        },
        &state.safety,
    );

    let timer_label = if is_en {
        "System Timer".to_string()
    } else {
        "Системный таймер".to_string()
    };

    let timer_step = if enabled {
        match timer_res {
            Ok(info) => BoostStepResult {
                key: "timer".to_string(),
                label: timer_label,
                applied: !dry_run && info.active_by_apexcore,
                simulated: dry_run,
                needs_admin: false,
                detail: if dry_run {
                    if is_en {
                        format!("Dry-Run simulated ({:.3} ms)", desired_timer_ms)
                    } else {
                        format!("Симуляция Dry-Run ({:.3} мс)", desired_timer_ms)
                    }
                } else if is_en {
                    format!(
                        "{:.3} ms active (OS: {:.3} ms)",
                        info.requested_ms.unwrap_or(desired_timer_ms),
                        info.current_ms
                    )
                } else {
                    format!(
                        "{:.3} мс активен (ОС: {:.3} мс)",
                        info.requested_ms.unwrap_or(desired_timer_ms),
                        info.current_ms
                    )
                },
            },
            Err(err) => BoostStepResult {
                key: "timer".to_string(),
                label: timer_label,
                applied: false,
                simulated: false,
                needs_admin: false,
                detail: if is_en {
                    format!("NTAPI error: {err}")
                } else {
                    format!("Ошибка NTAPI: {err}")
                },
            },
        }
    } else {
        BoostStepResult {
            key: "timer".to_string(),
            label: timer_label,
            applied: false,
            simulated: false,
            needs_admin: false,
            detail: if is_en {
                "Restored OS default".to_string()
            } else {
                "Возвращён стандарт ОС".to_string()
            },
        }
    };

    let watchdog_rules_count = state
        .cpu
        .get_watchdog_state()
        .rules
        .iter()
        .filter(|r| r.enabled)
        .count();

    let activity = if enabled {
        if !dry_run {
            state.cpu.tick_smart_boost(
                cfg.smart_game_detect,
                cfg.smart_background_offload,
                &cfg.offload_exclusions,
                cfg.streamer_mode,
                &state.safety,
            )
        } else {
            SmartActivitySnapshot::default()
        }
    } else {
        state.cpu.restore_all_modified_processes(&state.safety);
        SmartActivitySnapshot::default()
    };

    let watchdog_step = build_watchdog_step(
        enabled,
        dry_run,
        cfg.smart_game_detect,
        watchdog_rules_count,
        &activity,
        is_en,
    );

    let power_label = if is_en {
        "Power Plan".to_string()
    } else {
        "Схема питания".to_string()
    };

    let power_step = if enabled {
        if is_laptop || !cfg.power_plan_boost {
            let reason = if is_laptop {
                if is_en {
                    "Laptop profile (OS plan)".to_string()
                } else {
                    "Профиль Ноутбук (схема ОС)".to_string()
                }
            } else if is_en {
                "Disabled in settings".to_string()
            } else {
                "Переключение отключено в настройках".to_string()
            };
            BoostStepResult {
                key: "power".to_string(),
                label: power_label,
                applied: !dry_run,
                simulated: dry_run,
                needs_admin: false,
                detail: reason,
            }
        } else {
            let p_status = state.power.engage_boost(&state.safety, is_en);
            BoostStepResult {
                key: "power".to_string(),
                label: power_label,
                applied: !dry_run && p_status.boost_applied,
                simulated: dry_run,
                needs_admin: false,
                detail: p_status.detail,
            }
        }
    } else {
        let p_status = state.power.restore_previous(&state.safety, is_en);
        BoostStepResult {
            key: "power".to_string(),
            label: power_label,
            applied: false,
            simulated: false,
            needs_admin: false,
            detail: p_status.detail,
        }
    };

    let standby_step = if enabled {
        let purge_cfg = state.memory.get_auto_purge_config();
        match state.memory.sample_memory() {
            Ok(snap) => {
                if snap.standby_total_mb > purge_cfg.standby_threshold_mb
                    && snap.free_mb < purge_cfg.free_threshold_mb
                {
                    if dry_run {
                        BoostStepResult {
                            key: "standby".to_string(),
                            label: "Standby RAM".to_string(),
                            applied: false,
                            simulated: true,
                            needs_admin: false,
                            detail: if is_en {
                                format!("Simulated purge ({} MB Standby)", snap.standby_total_mb)
                            } else {
                                format!("Симуляция очистки ({} МБ Standby)", snap.standby_total_mb)
                            },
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
                                detail: if is_en {
                                    format!("Purged {} MB Standby", res.reclaimed_mb)
                                } else {
                                    format!("Очищено {} МБ Standby", res.reclaimed_mb)
                                },
                            },
                            Err(_) => BoostStepResult {
                                key: "standby".to_string(),
                                label: "Standby RAM".to_string(),
                                applied: false,
                                simulated: false,
                                needs_admin: !is_elevated,
                                detail: if is_en {
                                    "Admin rights required for Standby purge".to_string()
                                } else {
                                    "Нужны права Админа для очистки Standby".to_string()
                                },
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
                        detail: if is_en {
                            format!(
                                "Healthy · Free {} MB (Standby {} MB)",
                                snap.free_mb, snap.standby_total_mb
                            )
                        } else {
                            format!(
                                "В норме · свободно {} МБ (Standby {} МБ)",
                                snap.free_mb, snap.standby_total_mb
                            )
                        },
                    }
                }
            }
            Err(_) => BoostStepResult {
                key: "standby".to_string(),
                label: "Standby RAM".to_string(),
                applied: false,
                simulated: dry_run,
                needs_admin: false,
                detail: if is_en {
                    "Monitoring active".to_string()
                } else {
                    "Мониторинг активен".to_string()
                },
            },
        }
    } else {
        BoostStepResult {
            key: "standby".to_string(),
            label: "Standby RAM".to_string(),
            applied: false,
            simulated: false,
            needs_admin: false,
            detail: if is_en {
                "Background monitoring".to_string()
            } else {
                "Фоновый мониторинг".to_string()
            },
        }
    };

    let steps = vec![timer_step, watchdog_step, power_step, standby_step];
    let applied_count = steps.iter().filter(|s| s.applied).count();
    let total_count = steps.len();
    let summary = if !enabled {
        if is_en {
            "Boost disabled — processes, timer, and power plan restored".to_string()
        } else {
            "Boost выключен — процессы, таймер и питание возвращены в норму".to_string()
        }
    } else if dry_run {
        if is_en {
            "Dry-Run mode: Boost only simulated (switch to Live)".to_string()
        } else {
            "Режим Dry-Run: Boost только симулирован (переключите в Live)".to_string()
        }
    } else if is_en {
        format!(
            "Optimization live ({}/{} modules active)",
            applied_count, total_count
        )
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
        boosted_games: activity.boosted_games,
        offloaded_apps: activity.offloaded_apps,
        active_profile: cfg.boost_profile,
        session_stats: current_session_stats(state),
    };

    *state.last_boost_report.lock().expect("boost_report mutex") = report.clone();
    sync_tray_visuals(app, &report, is_en);
    let _ = app.emit("gaming-mode-changed", enabled);
    let _ = app.emit("boost-status-changed", &report);
    report
}

const WM_APEX_RELOAD_HOTKEY: u32 = 0x8001; // WM_APP + 1

fn notify_hotkey_reload(state: &AppState) {
    let tid = state.hotkey_thread_id.load(Ordering::SeqCst);
    if tid != 0 {
        unsafe {
            let _ = windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW(
                tid,
                WM_APEX_RELOAD_HOTKEY,
                windows::Win32::Foundation::WPARAM(0),
                windows::Win32::Foundation::LPARAM(0),
            );
        }
    }
}

fn spawn_global_hotkey_listener(app: AppHandle) {
    std::thread::spawn(move || {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::Threading::GetCurrentThreadId;
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT,
        };
        use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

        let register_current = || unsafe {
            let (mods, vk) = app
                .try_state::<AppState>()
                .and_then(|st| {
                    parse_hotkey_combo(&st.settings.get().global_hotkey).map(|(m, v, _)| (m, v))
                })
                .unwrap_or((0x0002 | 0x0004, 0x42));
            RegisterHotKey(
                HWND::default(),
                1,
                HOT_KEY_MODIFIERS(mods | MOD_NOREPEAT.0),
                vk,
            )
            .is_ok()
        };

        unsafe {
            if let Some(st) = app.try_state::<AppState>() {
                st.hotkey_thread_id
                    .store(GetCurrentThreadId(), Ordering::SeqCst);
            }
            let _ = register_current();

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                if msg.message == WM_HOTKEY && msg.wParam.0 == 1 {
                    if let Some(st) = app.try_state::<AppState>() {
                        if st.settings.get().global_hotkey_enabled {
                            let next = !*st.gaming_mode_active.lock().expect("gaming_mode mutex");
                            apply_gaming_mode_state(&app, &st, next);
                        }
                    }
                } else if msg.message == WM_APEX_RELOAD_HOTKEY {
                    let _ = UnregisterHotKey(HWND::default(), 1);
                    let _ = register_current();
                }
            }
            let _ = UnregisterHotKey(HWND::default(), 1);
        }
    });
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
    std::panic::set_hook(Box::new(|info| {
        append_startup_log(&format!("PANIC: {info}"));
    }));

    let wait_pid = parse_wait_pid_arg();
    let raw_args: Vec<String> = std::env::args().collect();
    append_startup_log(&format!(
        "Startup args={:?}, elevated={}",
        raw_args,
        modules::safety_vault::is_elevated()
    ));
    if let Some(pid) = wait_pid {
        append_startup_log(&format!("Waiting for parent PID {} to exit...", pid));
        wait_for_pid_exit(pid, 8000);
    }

    let wait_for_relaunch =
        raw_args.iter().any(|a| a == "--elevated-relaunch") || wait_pid.is_some();
    let Some(single_instance_guard) = try_acquire_single_instance(wait_for_relaunch) else {
        append_startup_log("Single-instance mutex busy; exiting duplicate process");
        return;
    };
    let started_minimized = raw_args.iter().any(|a| a == "--minimized" || a == "--tray");
    let lang_override = parse_lang_override_arg();

    let safety = Arc::new(SafetyVault::new());
    let cpu = Arc::new(CpuManagerState::new(safety.base_dir()));
    let memory = Arc::new(MemoryTimerState::new(safety.base_dir()));
    let power = Arc::new(PowerPlanState::new());
    let settings = Arc::new(SettingsState::new(safety.base_dir()));
    let initial_cfg = settings.get();
    let initial_is_en = resolve_is_english(&initial_cfg.language, lang_override.as_deref());
    let initial_report = BoostStatusReport {
        active: false,
        dry_run: safety.is_dry_run(),
        is_elevated: safety.is_admin(),
        applied_count: 0,
        total_count: 4,
        summary: if initial_is_en {
            "Ready to engage Boost".to_string()
        } else {
            "Ожидание активации Boost".to_string()
        },
        steps: Vec::new(),
        boosted_games: Vec::new(),
        offloaded_apps: Vec::new(),
        active_profile: initial_cfg.boost_profile,
        session_stats: SessionStats::default(),
    };

    let app_state = AppState {
        safety: Arc::clone(&safety),
        cpu: Arc::clone(&cpu),
        memory: Arc::clone(&memory),
        power: Arc::clone(&power),
        settings: Arc::clone(&settings),
        lang_override,
        gaming_mode_active: Arc::new(Mutex::new(false)),
        boost_started_at_unix: Mutex::new(None),
        allow_quit: Arc::new(AtomicBool::new(false)),
        single_instance_guard: Mutex::new(Some(single_instance_guard)),
        hotkey_thread_id: Arc::new(AtomicU32::new(0)),
        started_minimized,
        initial_show_skipped: AtomicBool::new(false),
        tray_status_item: Mutex::new(None),
        tray_toggle_item: Mutex::new(None),
        tray_show_item: Mutex::new(None),
        tray_revert_item: Mutex::new(None),
        tray_quit_item: Mutex::new(None),
        last_boost_report: Mutex::new(initial_report),
        latest_update: Mutex::new(None),
        update_in_progress: Arc::new(AtomicBool::new(false)),
    };

    let memory_on_exit = Arc::clone(&memory);
    let cpu_on_exit = Arc::clone(&cpu);
    let power_on_exit = Arc::clone(&power);
    let safety_on_exit = Arc::clone(&safety);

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

            // Create the main window with a separate WebView2 UserDataFolder per elevation level
            // so elevated relaunches never hit E_ACCESSDENIED on the Standard-User WebView2 cache.
            let webview_dir = state.safety.base_dir().join(if state.safety.is_admin() {
                "webview2-admin"
            } else {
                "webview2-user"
            });
            let _ = std::fs::create_dir_all(&webview_dir);
            if let Some(window_config) = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
            {
                match tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)
                    .and_then(|b| b.data_directory(webview_dir.clone()).build())
                {
                    Ok(_) => append_startup_log(&format!(
                        "Main webview window created cleanly (data_dir={})",
                        webview_dir.display()
                    )),
                    Err(err) => {
                        append_startup_log(&format!("Main webview window creation failed: {err}"));
                        return Err(Box::new(err));
                    }
                }
            }

            if !state.started_minimized {
                let app_reveal = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(3500)).await;
                    if let Some(w) = app_reveal.get_webview_window("main") {
                        if !w.is_visible().unwrap_or(true) {
                            append_startup_log("Fallback reveal triggered for main window");
                            reveal_main_window(&app_reveal);
                        }
                    }
                });
            }

            // Silently upgrade legacy HKCU Run or stale Task Scheduler entry when elevated.
            if state.safety.is_admin() && !state.safety.is_dry_run() {
                let safety_mig = Arc::clone(&state.safety);
                let cur_exe_norm = std::env::current_exe()
                    .map(|p| normalize_win_path(&p))
                    .unwrap_or_default();
                tauri::async_runtime::spawn_blocking(move || {
                    let st = get_autostart_status_impl();
                    let needs_upgrade = st.method == "registry_run"
                        || (st.method == "task_scheduler"
                            && (!st.elevated_task
                                || st
                                    .target_path
                                    .as_deref()
                                    .map(|p| !p.eq_ignore_ascii_case(&cur_exe_norm))
                                    .unwrap_or(true)));
                    if needs_upgrade {
                        let _ = safety_mig.set_autostart_enabled(true);
                    }
                });
            }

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
                        if let Some(exe) = cpu_bg.detect_any_running_game(cfg.smart_game_detect) {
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
                                        format!(
                                            "Detected game {}, Boost engaged automatically.",
                                            exe
                                        ),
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
                                    "Game exited; reverted Boost to idle.".to_string(),
                                );
                            }
                        }
                    }

                    let current_gaming = *gaming_bg.lock().expect("gaming_mode mutex");
                    if current_gaming && !safety_bg.is_dry_run() {
                        let activity = cpu_bg.tick_smart_boost(
                            cfg.smart_game_detect,
                            cfg.smart_background_offload,
                            &cfg.offload_exclusions,
                            cfg.streamer_mode,
                            &safety_bg,
                        );
                        if let Some(st) = app_bg.try_state::<AppState>() {
                            let new_stats = current_session_stats(&st);
                            let mut rep = st.last_boost_report.lock().expect("boost_report mutex");
                            if rep.boosted_games != activity.boosted_games
                                || rep.offloaded_apps != activity.offloaded_apps
                                || rep.session_stats.games_boosted_count
                                    != new_stats.games_boosted_count
                                || rep.session_stats.standby_reclaimed_mb
                                    != new_stats.standby_reclaimed_mb
                            {
                                let rules_cnt = cpu_bg
                                    .get_watchdog_state()
                                    .rules
                                    .iter()
                                    .filter(|r| r.enabled)
                                    .count();
                                let is_en = state_is_english(&st);
                                let new_wd = build_watchdog_step(
                                    true,
                                    false,
                                    cfg.smart_game_detect,
                                    rules_cnt,
                                    &activity,
                                    is_en,
                                );
                                if let Some(slot) =
                                    rep.steps.iter_mut().find(|s| s.key == "watchdog")
                                {
                                    *slot = new_wd;
                                }
                                rep.boosted_games = activity.boosted_games;
                                rep.offloaded_apps = activity.offloaded_apps;
                                rep.session_stats = new_stats;
                                let snapshot_rep = rep.clone();
                                drop(rep);
                                let _ = app_bg.emit("boost-status-changed", &snapshot_rep);
                            }
                        }
                    } else {
                        let active_game = cpu_bg.tick_watchdog(&safety_bg);
                        if mem_bg.is_auto_during_watched_games() {
                            let timer_ms = if cfg.boost_profile == "laptop" {
                                1.0
                            } else {
                                0.5
                            };
                            if let Some(exe) = active_game {
                                if !game_timer_held {
                                    let _ = mem_bg.set_timer_resolution(
                                        timer_ms,
                                        true,
                                        &format!("Watched game: {}", exe),
                                        &safety_bg,
                                    );
                                    game_timer_held = true;
                                }
                            } else if game_timer_held {
                                if !current_gaming {
                                    let _ = mem_bg.set_timer_resolution(
                                        timer_ms,
                                        false,
                                        "Watched game exited",
                                        &safety_bg,
                                    );
                                }
                                game_timer_held = false;
                            }
                        }
                    }
                }
            });

            spawn_global_hotkey_listener(app.handle().clone());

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

            // Background Auto-Check & Auto-Update Loop (6s after startup, then every 6h)
            let app_upd = app.handle().clone();
            let safety_upd = Arc::clone(&state.safety);
            let settings_upd = Arc::clone(&state.settings);
            let cpu_upd = Arc::clone(&state.cpu);
            let gaming_upd = Arc::clone(&state.gaming_mode_active);
            let upd_flag = Arc::clone(&state.update_in_progress);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(6)).await;
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(6 * 3600));
                loop {
                    interval.tick().await;
                    let cfg = settings_upd.get();
                    if !cfg.auto_check_updates {
                        continue;
                    }
                    let is_en = app_upd
                        .try_state::<AppState>()
                        .map(|s| state_is_english(&s))
                        .unwrap_or(true);
                    let res = run_and_cache_update_check(
                        &app_upd,
                        env!("CARGO_PKG_VERSION").to_string(),
                        is_en,
                    )
                    .await;

                    if !(res.update_available
                        && cfg.auto_install_updates
                        && !safety_upd.is_dry_run())
                    {
                        continue;
                    }
                    let (Some(dl_url), Some(asset_name), Some(sha)) = (
                        res.download_url.clone(),
                        res.asset_name.clone(),
                        res.expected_sha256.clone(),
                    ) else {
                        continue;
                    };

                    // Never interrupt an active gaming session or Boost; wait until idle.
                    let mut deferred_notified = false;
                    loop {
                        let cur_cfg = settings_upd.get();
                        if !cur_cfg.auto_install_updates || safety_upd.is_dry_run() {
                            break;
                        }
                        let in_boost = *gaming_upd.lock().expect("gaming_mode mutex");
                        let game_running = cpu_upd
                            .detect_any_running_game(cur_cfg.smart_game_detect)
                            .is_some();
                        if !in_boost && !game_running {
                            break;
                        }
                        if !deferred_notified {
                            deferred_notified = true;
                            let _ = app_upd.emit(
                                "update-status",
                                UpdateProgressEvent {
                                    stage: "deferred_in_game".to_string(),
                                    message: if is_en {
                                        "Update ready — will install after exiting game".to_string()
                                    } else {
                                        "Обновление готово — установится после выхода из игры"
                                            .to_string()
                                    },
                                    latest_version: res.latest_version.clone(),
                                },
                            );
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    }

                    let cur_cfg = settings_upd.get();
                    if !cur_cfg.auto_install_updates || safety_upd.is_dry_run() {
                        continue;
                    }
                    if upd_flag
                        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                        .is_err()
                    {
                        continue;
                    }

                    let relaunch_minimized = app_upd
                        .get_webview_window("main")
                        .and_then(|w| w.is_visible().ok())
                        .map(|vis| !vis)
                        .unwrap_or(true);

                    let app_cb = app_upd.clone();
                    let safety_cb = Arc::clone(&safety_upd);
                    let latest_ver = res.latest_version.clone();
                    let install_res = tokio::task::spawn_blocking(move || {
                        download_and_install_update_impl(
                            &dl_url,
                            &asset_name,
                            Some(&sha),
                            true,
                            relaunch_minimized,
                            &safety_cb,
                            is_en,
                            |stage, msg| {
                                let _ = app_cb.emit(
                                    "update-status",
                                    UpdateProgressEvent {
                                        stage: stage.to_string(),
                                        message: msg.to_string(),
                                        latest_version: latest_ver.clone(),
                                    },
                                );
                            },
                        )
                    })
                    .await;

                    match install_res {
                        Ok(Ok(outcome)) if !outcome.dry_run && outcome.launched => {
                            if let Some(st) = app_upd.try_state::<AppState>() {
                                release_runtime_guards(&st);
                            }
                            schedule_process_exit(app_upd.clone());
                            break;
                        }
                        Ok(Err(err)) => {
                            upd_flag.store(false, Ordering::SeqCst);
                            let _ = app_upd.emit(
                                "update-status",
                                UpdateProgressEvent {
                                    stage: "error".to_string(),
                                    message: err,
                                    latest_version: res.latest_version.clone(),
                                },
                            );
                        }
                        _ => {
                            upd_flag.store(false, Ordering::SeqCst);
                        }
                    }
                }
            });

            // Windows System Tray with dynamic Green/Amber/Red status dot
            let tray_is_en = state_is_english(&state);
            let status_item = MenuItem::with_id(
                app,
                "status_label",
                if tray_is_en {
                    "○ Status: Idle"
                } else {
                    "○ Статус: Ожидание"
                },
                false,
                None::<&str>,
            )?;
            let toggle_item = MenuItem::with_id(
                app,
                "toggle_gaming",
                if tray_is_en {
                    "Enable Boost"
                } else {
                    "Включить Boost"
                },
                true,
                None::<&str>,
            )?;
            let show_item = MenuItem::with_id(
                app,
                "show",
                if tray_is_en {
                    "Open ApexCore"
                } else {
                    "Открыть ApexCore"
                },
                true,
                None::<&str>,
            )?;
            let revert_item = MenuItem::with_id(
                app,
                "revert_all",
                if tray_is_en {
                    "Restore All Defaults"
                } else {
                    "Сбросить всё по умолчанию"
                },
                true,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(
                app,
                "quit",
                if tray_is_en { "Quit" } else { "Выход" },
                true,
                None::<&str>,
            )?;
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
            *state.tray_show_item.lock().expect("tray_show_item mutex") = Some(show_item);
            *state
                .tray_revert_item
                .lock()
                .expect("tray_revert_item mutex") = Some(revert_item);
            *state.tray_quit_item.lock().expect("tray_quit_item mutex") = Some(quit_item);

            if let Ok(icon) = build_tray_icon_with_status_dot(false, state.safety.is_dry_run()) {
                let _ = TrayIconBuilder::with_id(TRAY_ID)
                    .icon(icon)
                    .tooltip(if tray_is_en {
                        "ApexCore · Idle (in tray)"
                    } else {
                        "ApexCore · Ожидание (в трее)"
                    })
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
                                let next =
                                    !*st.gaming_mode_active.lock().expect("gaming_mode mutex");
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
                                st.cpu.restore_all_modified_processes(&st.safety);
                                st.power.restore_on_exit();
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
            get_app_version,
            get_autostart,
            get_autostart_status,
            set_autostart,
            get_cached_update_status,
            check_for_updates,
            download_and_install_update,
            export_profile_json,
            import_profile_json,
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
            toggle_game_mode,
            toggle_mpo_disabled,
            toggle_game_dvr,
            scan_network_adapters,
            set_nic_parameter,
            optimize_nic_adapter,
            get_mmcss_status,
            apply_mmcss_profile,
            get_bus_power_status,
            set_usb_selective_suspend,
            set_pcie_aspm,
            set_core_parking_disabled,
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
            run_system_audit,
            apply_audit_fix,
            run_latency_benchmark,
            scan_installed_games,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ApexCore");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            memory_on_exit.release_timer_on_exit();
            cpu_on_exit.restore_all_modified_processes(&safety_on_exit);
            power_on_exit.restore_on_exit();
        }
    });
}
