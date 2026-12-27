use crate::background::notify_hotkey_reload;
use crate::modules::cpu_manager::{
    CoreKind, CpuTopology, CpuUsageSnapshot, NoisyProcessInfo, RunningProcessInfo, WatchdogPreset,
    WatchdogRule, WatchdogStateSnapshot,
};
use crate::modules::diagnostics::{
    build_system_audit, clean_shader_caches as clean_shader_caches_impl,
    detect_conflicting_processes_in_list, inspect_shader_caches as inspect_shader_caches_impl,
    run_latency_benchmark as run_latency_benchmark_impl,
    scan_installed_games as scan_installed_games_impl, ConflictAppInfo, InstalledGameInfo,
    LatencyBenchmarkReport, ShaderCacheSummary, ShaderCleanResult, SystemAuditReport,
};
use crate::modules::drift_guard::{DriftReapplyResult, DriftedTweakItem};
use crate::modules::gpu_interrupts::{
    read_gaming_features, scan_pci_devices as scan_pci_devices_impl, set_interrupt_affinity,
    set_msi_mode, toggle_game_dvr as toggle_game_dvr_impl,
    toggle_game_mode as toggle_game_mode_impl, toggle_hags as toggle_hags_impl,
    toggle_mpo_disabled as toggle_mpo_disabled_impl, GamingFeaturesStatus, PciDeviceInfo,
    RegistryActionOutcome,
};
use crate::modules::memory_timer::{
    AutoPurgeConfig, MemorySnapshot, PurgeMode, PurgeResult, TimerResolutionInfo,
};
use crate::modules::net_probe::{run_network_probe as run_network_probe_impl, NetProbeReport};
use crate::modules::nic_tuner::{
    apply_mmcss_gaming_profile, optimize_nic_adapter as optimize_nic_adapter_impl,
    read_mmcss_status, restart_network_adapter as restart_network_adapter_impl,
    scan_network_adapters as scan_network_adapters_impl,
    set_nic_parameter as set_nic_parameter_impl, MmcssStatus, NetworkAdapterInfo,
    MMCSS_GAMES_SUBKEY, MMCSS_PROFILE_SUBKEY,
};
use crate::modules::power_plan::{
    query_bus_power_status, query_power_source_status, restore_power_baseline,
    set_core_parking_disabled as set_core_parking_disabled_impl,
    set_pcie_aspm as set_pcie_aspm_impl,
    set_usb_selective_suspend as set_usb_selective_suspend_impl, BusPowerStatus, PowerSourceStatus,
};
use crate::modules::safety_vault::{
    get_autostart_enabled, get_autostart_status as get_autostart_status_impl, lock_or_recover,
    open_external_url, relaunch_as_admin, AuditLogEntry, AutostartStatus, BackupSnapshot,
    RegistryHive, RegistryValueData, RevertReport, SafetyStatus,
};
use crate::modules::settings::{
    apply_builtin_preset_to_state, check_github_updates, decode_share_code, detect_install_kind,
    download_and_install_update as download_and_install_update_impl, encode_share_code,
    list_builtin_presets as list_builtin_presets_impl, parse_and_validate_profile_json,
    parse_hotkey_combo, resolve_is_english, ApexCoreProfileBundle, AppSettings, BuiltinPresetInfo,
    ProfileImportResult, SessionRecord, UpdateCheckResult, UpdateInstallResult,
    UpdateProgressEvent, GITHUB_REPO_URL, PROFILE_SCHEMA_VERSION,
};
use crate::state::{
    apply_gaming_mode_state, clear_pending_reboot, current_session_stats, emit_drift_status,
    localize_step_label, maybe_track_reboot, release_runtime_guards, remove_pending_reboot_prefix,
    schedule_process_exit, state_is_english, AppState, BoostStatusReport, InitialAppSnapshot,
};
use crate::tray::{reveal_main_window, sync_tray_visuals};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Size, State};

// --- Consolidated Startup Snapshot ---

#[tauri::command]
pub(crate) async fn get_initial_snapshot(app: AppHandle) -> Result<InitialAppSnapshot, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let safety = state.safety.get_status();
        let mut settings = state.settings.get();
        if let Some(ref lang) = state.lang_override {
            settings.language = lang.clone();
        }
        let autostart_status = get_autostart_status_impl();
        let cached_update = lock_or_recover(&state.latest_update).clone();
        let topology = state.cpu.get_topology();
        let watchdog = state.cpu.get_watchdog_state();
        let processes = state.cpu.list_processes().unwrap_or_default();
        let pci_devices = scan_pci_devices_impl().unwrap_or_default();
        let gaming_features = read_gaming_features(&pci_devices);
        let nic_adapters = scan_network_adapters_impl().unwrap_or_default();
        let mmcss_status = read_mmcss_status();
        let bus_power_status = query_bus_power_status();
        let memory = state.memory.sample_memory().ok();
        let auto_purge = state.memory.get_auto_purge_config();
        let timer = state.memory.query_timer_resolution().ok();
        let gaming_mode = *lock_or_recover(&state.gaming_mode_active);
        let mut boost_report = lock_or_recover(&state.last_boost_report).clone();
        boost_report.session_stats = current_session_stats(&state);
        let snapshots = state.safety.list_snapshots();
        let logs = state.safety.get_logs();
        let power_source = query_power_source_status();
        *lock_or_recover(&state.power_source) = power_source.clone();
        let mut conflicts = detect_conflicting_processes_in_list(&processes);
        for c in &mut conflicts {
            c.is_offloaded = state.cpu.is_pid_offloaded(c.pid);
        }
        let system_audit = timer.as_ref().map(|t| {
            let power = state.power.query_active_scheme();
            let (guid, name) = match &power {
                Some((g, n)) => (Some(g.as_str()), Some(n.as_str())),
                None => (None, None),
            };
            build_system_audit(
                &pci_devices,
                &gaming_features,
                t,
                guid,
                name,
                &mmcss_status,
                &bus_power_status,
                &processes,
            )
        });
        let pending_reboot_tweaks = lock_or_recover(&state.pending_reboot_tweaks).clone();
        let session_history = state.session_history.list();
        let config_drift = state.drift.detect_drift();

        InitialAppSnapshot {
            safety,
            settings,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            autostart_status,
            cached_update,
            topology,
            watchdog,
            processes,
            pci_devices,
            nic_adapters,
            mmcss_status,
            bus_power_status,
            gaming_features,
            memory,
            auto_purge,
            timer,
            gaming_mode,
            boost_report,
            snapshots,
            logs,
            system_audit,
            pending_reboot_tweaks,
            session_history,
            config_drift,
            power_source,
            conflicts,
        }
    })
    .await
    .map_err(|e| format!("Failed to load initial snapshot: {e}"))
}

// --- Safety Vault & Drift Guardian Commands ---

#[tauri::command]
pub(crate) fn get_safety_status(state: State<'_, AppState>) -> SafetyStatus {
    state.safety.get_status()
}

#[tauri::command]
pub(crate) async fn set_dry_run(enabled: bool, app: AppHandle) -> Result<SafetyStatus, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let status = state.safety.set_dry_run(enabled);
        let active = *lock_or_recover(&state.gaming_mode_active);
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
                protected_games: Vec::new(),
                active_profile: state.settings.get().boost_profile,
                active_game_profile: None,
                on_battery_saver: false,
                session_stats: current_session_stats(&state),
            };
            *lock_or_recover(&state.last_boost_report) = report.clone();
            sync_tray_visuals(&app, &report, is_en);
            let _ = app.emit("boost-status-changed", &report);
        }
        status
    })
    .await
    .map_err(|e| format!("set_dry_run task failed: {e}"))
}

#[tauri::command]
pub(crate) fn request_elevation(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.safety.is_admin() {
        return Ok(());
    }
    relaunch_as_admin()?;
    release_runtime_guards(&state);
    schedule_process_exit(app);
    Ok(())
}

#[tauri::command]
pub(crate) fn get_audit_logs(state: State<'_, AppState>) -> Vec<AuditLogEntry> {
    state.safety.get_logs()
}

#[tauri::command]
pub(crate) fn clear_audit_logs(state: State<'_, AppState>) {
    state.safety.clear_logs();
}

#[tauri::command]
pub(crate) fn list_backup_snapshots(state: State<'_, AppState>) -> Vec<BackupSnapshot> {
    state.safety.list_snapshots()
}

#[tauri::command]
pub(crate) async fn revert_all_to_defaults(app: AppHandle) -> Result<RevertReport, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if *lock_or_recover(&state.gaming_mode_active) {
            apply_gaming_mode_state(&app, &state, false);
        }
        if !state.safety.is_dry_run() {
            state.memory.release_timer_on_exit();
        }
        let mut rep = state.safety.revert_all_to_defaults()?;
        let (pwr_restored, pwr_failed, pwr_msgs) = restore_power_baseline(&state.safety);
        rep.processed_entries += pwr_restored + pwr_failed;
        rep.restored_count += pwr_restored;
        rep.failed_count += pwr_failed;
        rep.messages.extend(pwr_msgs);
        if !rep.dry_run && rep.failed_count == 0 {
            state.drift.clear_all();
            clear_pending_reboot(&app, &state);
            let _ = app.emit("config-drift-changed", Vec::<DriftedTweakItem>::new());
        }
        Ok(rep)
    })
    .await
    .map_err(|e| format!("revert_all_to_defaults task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn restore_backup_snapshot(
    filename: String,
    app: AppHandle,
) -> Result<RevertReport, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let rep = state.safety.restore_snapshot(&filename)?;
        if !rep.dry_run {
            emit_drift_status(&app, &state);
        }
        Ok(rep)
    })
    .await
    .map_err(|e| format!("restore_backup_snapshot task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn get_pending_reboot_tweaks(state: State<'_, AppState>) -> Vec<String> {
    lock_or_recover(&state.pending_reboot_tweaks).clone()
}

#[tauri::command]
pub(crate) fn dismiss_pending_reboot_tweaks(app: AppHandle, state: State<'_, AppState>) {
    clear_pending_reboot(&app, &state);
}

#[tauri::command]
pub(crate) async fn check_config_drift(app: AppHandle) -> Result<Vec<DriftedTweakItem>, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let list = state.drift.detect_drift();
        let _ = app.emit("config-drift-changed", &list);
        list
    })
    .await
    .map_err(|e| format!("check_config_drift task failed: {e}"))
}

#[tauri::command]
pub(crate) async fn reapply_config_drift(app: AppHandle) -> Result<DriftReapplyResult, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let is_en = state_is_english(&state);
        let res = state.drift.reapply_all(&state.safety, is_en);
        if !res.dry_run && res.reboot_required {
            maybe_track_reboot(
                &app,
                &state,
                &RegistryActionOutcome {
                    dry_run: false,
                    reboot_required: true,
                    message: String::new(),
                },
                "Drift Guardian Re-apply",
            );
        }
        let remaining = state.drift.detect_drift();
        let _ = app.emit("config-drift-changed", &remaining);
        res
    })
    .await
    .map_err(|e| format!("reapply_config_drift task failed: {e}"))
}

#[tauri::command]
pub(crate) fn dismiss_config_drift(id: Option<String>, app: AppHandle, state: State<'_, AppState>) {
    state.drift.dismiss(id.as_deref());
    let list = state.drift.detect_drift();
    let _ = app.emit("config-drift-changed", &list);
}

#[tauri::command]
pub(crate) fn get_session_history(state: State<'_, AppState>) -> Vec<SessionRecord> {
    state.session_history.list()
}

#[tauri::command]
pub(crate) fn clear_session_history(state: State<'_, AppState>) {
    state.session_history.clear();
}

// --- Window, Compact Mini-HUD, Settings, Presets & Updates ---

#[tauri::command]
pub(crate) fn show_main_window(app: AppHandle, state: State<'_, AppState>) {
    if state.started_minimized && !state.initial_show_skipped.swap(true, Ordering::SeqCst) {
        return;
    }
    reveal_main_window(&app);
}

#[tauri::command]
pub(crate) fn set_compact_mode(enabled: bool, app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        if enabled {
            let _ = window.unmaximize();
            let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(340.0, 220.0))));
            let _ = window.set_size(Size::Logical(LogicalSize::new(380.0, 260.0)));
            let _ = window.set_always_on_top(true);
            let _ = window.set_resizable(false);
        } else {
            let _ = window.set_always_on_top(false);
            let _ = window.set_resizable(true);
            let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(960.0, 640.0))));
            let _ = window.set_size(Size::Logical(LogicalSize::new(1180.0, 760.0)));
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn open_github_repo(url: Option<String>) -> Result<(), String> {
    let target = url.as_deref().unwrap_or(GITHUB_REPO_URL);
    open_external_url(target)
}

#[tauri::command]
pub(crate) fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub(crate) fn get_autostart() -> bool {
    get_autostart_enabled()
}

#[tauri::command]
pub(crate) async fn get_autostart_status() -> Result<AutostartStatus, String> {
    tokio::task::spawn_blocking(get_autostart_status_impl)
        .await
        .map_err(|e| format!("get_autostart_status task failed: {e}"))
}

#[tauri::command]
pub(crate) async fn set_autostart(
    enabled: bool,
    app: AppHandle,
) -> Result<AutostartStatus, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.safety.set_autostart_enabled(enabled)
    })
    .await
    .map_err(|e| format!("set_autostart task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn get_cached_update_status(state: State<'_, AppState>) -> Option<UpdateCheckResult> {
    lock_or_recover(&state.latest_update).clone()
}

pub async fn run_and_cache_update_check(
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
            progress_pct: None,
            downloaded_bytes: None,
            total_bytes: None,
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
        *lock_or_recover(&st.latest_update) = Some(res.clone());
    }

    if res.update_available {
        let _ = app.emit("update-available", &res);
        let _ = app.emit(
            "update-status",
            UpdateProgressEvent {
                stage: "available".to_string(),
                message: res.message.clone(),
                latest_version: res.latest_version.clone(),
                progress_pct: None,
                downloaded_bytes: None,
                total_bytes: None,
            },
        );
    } else {
        let _ = app.emit(
            "update-status",
            UpdateProgressEvent {
                stage: "up_to_date".to_string(),
                message: res.message.clone(),
                latest_version: res.latest_version.clone(),
                progress_pct: None,
                downloaded_bytes: None,
                total_bytes: None,
            },
        );
    }

    res
}

#[tauri::command]
pub(crate) async fn check_for_updates(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateCheckResult, String> {
    let ver = env!("CARGO_PKG_VERSION").to_string();
    let is_en = state_is_english(&state);
    Ok(run_and_cache_update_check(&app, ver, is_en).await)
}

#[tauri::command]
pub(crate) async fn download_and_install_update(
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
    let latest_ver = lock_or_recover(&state.latest_update)
        .as_ref()
        .and_then(|u| u.latest_version.clone());
    let relaunch_min = silent_relaunch.unwrap_or(false);

    let worker = tokio::task::spawn_blocking(move || {
        download_and_install_update_impl(
            &download_url,
            &asset_name,
            expected_sha256.as_deref(),
            true,
            relaunch_min,
            &safety,
            is_en,
            |stage, msg, pct, downloaded, total| {
                let _ = app_cb.emit(
                    "update-status",
                    UpdateProgressEvent {
                        stage: stage.to_string(),
                        message: msg.to_string(),
                        latest_version: latest_ver.clone(),
                        progress_pct: pct,
                        downloaded_bytes: downloaded,
                        total_bytes: total,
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
                    progress_pct: None,
                    downloaded_bytes: None,
                    total_bytes: None,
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

fn build_profile_bundle(state: &AppState) -> ApexCoreProfileBundle {
    ApexCoreProfileBundle {
        schema_version: PROFILE_SCHEMA_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        exported_at: chrono::Local::now().to_rfc3339(),
        settings: state.settings.get(),
        watchdog_rules: state.cpu.get_watchdog_state().rules,
        auto_purge: state.memory.get_auto_purge_config(),
    }
}

fn apply_imported_bundle(
    app: &AppHandle,
    state: &AppState,
    bundle: ApexCoreProfileBundle,
    source_label: &str,
) -> Result<ProfileImportResult, String> {
    let dry_run = state.safety.is_dry_run();
    let is_en = state_is_english(state);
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
            source_label,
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
    notify_hotkey_reload(state);
    let saved_rules = state
        .cpu
        .replace_all_rules(bundle.watchdog_rules, &state.safety)?;
    let _ = state
        .memory
        .set_auto_purge_config(bundle.auto_purge, &state.safety)?;

    let new_is_en = resolve_is_english(&saved_settings.language, state.lang_override.as_deref());
    let active = *lock_or_recover(&state.gaming_mode_active);
    if active {
        apply_gaming_mode_state(app, state, true);
    } else {
        let mut rep = lock_or_recover(&state.last_boost_report);
        rep.active_profile = saved_settings.boost_profile.clone();
        rep.summary = if new_is_en {
            "Ready to engage Boost".to_string()
        } else {
            "Ожидание активации Boost".to_string()
        };
        let snapshot = rep.clone();
        drop(rep);
        sync_tray_visuals(app, &snapshot, new_is_en);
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
        source_label,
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
pub(crate) fn export_profile_json(state: State<'_, AppState>) -> Result<String, String> {
    let bundle = build_profile_bundle(&state);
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
pub(crate) async fn import_profile_json(
    json: String,
    app: AppHandle,
) -> Result<ProfileImportResult, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let bundle = parse_and_validate_profile_json(&json)?;
        apply_imported_bundle(&app, &state, bundle, "apexcore-profile.json")
    })
    .await
    .map_err(|e| format!("import_profile_json task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn export_share_code(state: State<'_, AppState>) -> Result<String, String> {
    let bundle = build_profile_bundle(&state);
    encode_share_code(&bundle)
}

#[tauri::command]
pub(crate) async fn import_share_code(
    code: String,
    app: AppHandle,
) -> Result<ProfileImportResult, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let bundle = decode_share_code(&code)?;
        apply_imported_bundle(&app, &state, bundle, "APEX1 share code")
    })
    .await
    .map_err(|e| format!("import_share_code task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn list_builtin_presets() -> Vec<BuiltinPresetInfo> {
    list_builtin_presets_impl()
}

#[tauri::command]
pub(crate) async fn apply_builtin_preset(
    preset_id: String,
    app: AppHandle,
) -> Result<ProfileImportResult, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let (next_cfg, next_purge) = apply_builtin_preset_to_state(
            &preset_id,
            state.settings.get(),
            state.memory.get_auto_purge_config(),
        )?;
        let dry_run = state.safety.is_dry_run();
        let is_en = state_is_english(&state);
        if dry_run {
            let msg = if is_en {
                format!("[Dry-Run] Would apply preset '{preset_id}'.")
            } else {
                format!("[Dry-Run] Применил бы пресет «{preset_id}».")
            };
            return Ok(ProfileImportResult {
                dry_run: true,
                rules_imported: 0,
                exclusions_imported: next_cfg.offload_exclusions.len(),
                message: msg,
            });
        }
        let saved = state.settings.update(next_cfg)?;
        let _ = state
            .memory
            .set_auto_purge_config(next_purge, &state.safety)?;
        if *lock_or_recover(&state.gaming_mode_active) {
            apply_gaming_mode_state(&app, &state, true);
        } else {
            let mut rep = lock_or_recover(&state.last_boost_report);
            rep.active_profile = saved.boost_profile.clone();
            let snap = rep.clone();
            drop(rep);
            sync_tray_visuals(&app, &snap, is_en);
            let _ = app.emit("boost-status-changed", &snap);
        }
        let msg = if is_en {
            format!("Applied preset '{preset_id}'.")
        } else {
            format!("Применён пресет «{preset_id}».")
        };
        state.safety.record_log(
            "settings",
            "Applied Built-In Preset",
            &preset_id,
            false,
            true,
            msg.clone(),
        );
        Ok(ProfileImportResult {
            dry_run: false,
            rules_imported: 0,
            exclusions_imported: saved.offload_exclusions.len(),
            message: msg,
        })
    })
    .await
    .map_err(|e| format!("apply_builtin_preset task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn get_app_settings(state: State<'_, AppState>) -> AppSettings {
    let mut cfg = state.settings.get();
    if let Some(ref lang) = state.lang_override {
        cfg.language = lang.clone();
    }
    cfg
}

#[tauri::command]
pub(crate) async fn update_app_settings(
    mut settings: AppSettings,
    app: AppHandle,
) -> Result<AppSettings, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let prev = state.settings.get();
        if let Some((_, _, canonical)) = parse_hotkey_combo(&settings.global_hotkey) {
            settings.global_hotkey = canonical;
        } else {
            settings.global_hotkey = prev.global_hotkey.clone();
        }
        let saved = state.settings.update(settings)?;
        if !state.safety.is_dry_run() {
            for exe in &saved.offload_exclusions {
                let was_present = prev
                    .offload_exclusions
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(exe));
                if !was_present {
                    let _ = state.cpu.restore_offloaded_by_exe(exe, &state.safety);
                }
            }
        }
        if saved.global_hotkey != prev.global_hotkey
            || saved.global_hotkey_enabled != prev.global_hotkey_enabled
        {
            notify_hotkey_reload(&state);
        }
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
        let active = *lock_or_recover(&state.gaming_mode_active);
        let boost_behavior_changed = saved.boost_profile != prev.boost_profile
            || saved.smart_game_detect != prev.smart_game_detect
            || saved.smart_background_offload != prev.smart_background_offload
            || saved.power_plan_boost != prev.power_plan_boost
            || saved.offload_exclusions != prev.offload_exclusions
            || saved.streamer_mode != prev.streamer_mode;

        if active && boost_behavior_changed {
            apply_gaming_mode_state(&app, &state, true);
        } else {
            let mut rep = lock_or_recover(&state.last_boost_report);
            rep.active_profile = saved.boost_profile.clone();
            if active {
                for step in &mut rep.steps {
                    step.label = localize_step_label(&step.key, is_en);
                }
                rep.summary = if rep.dry_run {
                    if is_en {
                        "Dry-Run mode: Boost only simulated (switch to Live)".to_string()
                    } else {
                        "Режим Dry-Run: Boost только симулирован (переключите в Live)".to_string()
                    }
                } else if is_en {
                    format!(
                        "Optimization live ({}/{} modules active)",
                        rep.applied_count, rep.total_count
                    )
                } else {
                    format!(
                        "Ускорение реально применено ({}/{} модулей активно)",
                        rep.applied_count, rep.total_count
                    )
                };
            } else {
                rep.summary = if is_en {
                    "Ready to engage Boost".to_string()
                } else {
                    "Ожидание активации Boost".to_string()
                };
            }
            let snapshot = rep.clone();
            drop(rep);
            sync_tray_visuals(&app, &snapshot, is_en);
            let _ = app.emit("boost-status-changed", &snapshot);
        }
        Ok(saved)
    })
    .await
    .map_err(|e| format!("update_app_settings task failed: {e}"))?
}

// --- CPU & Watchdog ---

#[tauri::command]
pub(crate) fn get_cpu_topology(state: State<'_, AppState>) -> CpuTopology {
    state.cpu.get_topology()
}

#[tauri::command]
pub(crate) async fn refresh_cpu_topology(app: AppHandle) -> Result<CpuTopology, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.cpu.refresh_topology()
    })
    .await
    .map_err(|e| format!("refresh_cpu_topology task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn get_cpu_usage(state: State<'_, AppState>) -> Result<CpuUsageSnapshot, String> {
    state.cpu.sample_usage()
}

#[tauri::command]
pub(crate) fn get_watchdog_state(state: State<'_, AppState>) -> WatchdogStateSnapshot {
    state.cpu.get_watchdog_state()
}

#[tauri::command]
pub(crate) fn set_watchdog_enabled(
    enabled: bool,
    state: State<'_, AppState>,
) -> WatchdogStateSnapshot {
    state.cpu.set_watchdog_enabled(enabled, &state.safety)
}

#[tauri::command]
pub(crate) fn upsert_watchdog_rule(
    rule: WatchdogRule,
    state: State<'_, AppState>,
) -> Result<Vec<WatchdogRule>, String> {
    state.cpu.upsert_rule(rule, &state.safety)
}

#[tauri::command]
pub(crate) fn delete_watchdog_rule(
    rule_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<WatchdogRule>, String> {
    state.cpu.delete_rule(&rule_id, &state.safety)
}

#[tauri::command]
pub(crate) async fn list_running_processes(
    app: AppHandle,
) -> Result<Vec<RunningProcessInfo>, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.cpu.list_processes()
    })
    .await
    .map_err(|e| format!("list_running_processes task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn get_noisy_background_processes(
    app: AppHandle,
) -> Result<Vec<NoisyProcessInfo>, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let cfg = state.settings.get();
        state
            .cpu
            .list_noisy_background_processes(&cfg.offload_exclusions, cfg.streamer_mode)
    })
    .await
    .map_err(|e| format!("get_noisy_background_processes task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn apply_process_preset(
    pid: u32,
    exe_name: String,
    preset: WatchdogPreset,
    app: AppHandle,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state
            .cpu
            .apply_preset_to_pid(pid, &exe_name, &preset, &state.safety)
    })
    .await
    .map_err(|e| format!("apply_process_preset task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn restore_process_pid(pid: u32, app: AppHandle) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.cpu.restore_pid(pid, &state.safety)
    })
    .await
    .map_err(|e| format!("restore_process_pid task failed: {e}"))?
}

// --- GPU, Interrupts, NIC, Net Probe & Shader Cache ---

#[tauri::command]
pub(crate) async fn scan_pci_devices() -> Result<Vec<PciDeviceInfo>, String> {
    tokio::task::spawn_blocking(scan_pci_devices_impl)
        .await
        .map_err(|e| format!("scan_pci_devices task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn get_gaming_features() -> Result<GamingFeaturesStatus, String> {
    tokio::task::spawn_blocking(|| {
        let devices = scan_pci_devices_impl()?;
        Ok(read_gaming_features(&devices))
    })
    .await
    .map_err(|e| format!("get_gaming_features task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn set_device_msi_mode(
    device_reg_path: String,
    enable: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = set_msi_mode(&device_reg_path, enable, &state.safety)?;
        if !out.dry_run {
            let subkey = format!(
                "{}\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties",
                device_reg_path
            );
            state.drift.record_registry(
                &format!("msi:{device_reg_path}"),
                "gpu",
                "GPU/PCIe MSI Mode",
                "MSI Mode устройства PCIe",
                RegistryHive::Hklm,
                &subkey,
                "MSISupported",
                RegistryValueData::Dword(if enable { 1 } else { 0 }),
                true,
            );
            emit_drift_status(&app, &state);
        }
        maybe_track_reboot(
            &app,
            &state,
            &out,
            if enable {
                "MSI Mode (ON)"
            } else {
                "MSI Mode (OFF)"
            },
        );
        Ok(out)
    })
    .await
    .map_err(|e| format!("set_device_msi_mode task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn set_device_interrupt_affinity(
    device_reg_path: String,
    logical_cores: Vec<u32>,
    reset_default: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = set_interrupt_affinity(
            &device_reg_path,
            &logical_cores,
            reset_default,
            &state.safety,
        )?;
        if !out.dry_run {
            let pol_id = format!("irq_policy:{device_reg_path}");
            let mask_id = format!("irq_mask:{device_reg_path}");
            if reset_default {
                state.drift.dismiss(Some(&pol_id));
                state.drift.dismiss(Some(&mask_id));
            } else if !logical_cores.is_empty() {
                let mut mask = 0u64;
                for &c in &logical_cores {
                    if c < 64 {
                        mask |= 1u64 << c;
                    }
                }
                let subkey = format!(
                    "{}\\Device Parameters\\Interrupt Management\\Affinity Policy",
                    device_reg_path
                );
                state.drift.record_registry(
                    &pol_id,
                    "gpu",
                    "PCIe IRQ DevicePolicy",
                    "Политика IRQ PCIe",
                    RegistryHive::Hklm,
                    &subkey,
                    "DevicePolicy",
                    RegistryValueData::Dword(4),
                    true,
                );
                state.drift.record_registry(
                    &mask_id,
                    "gpu",
                    "PCIe IRQ AssignmentSetOverride",
                    "Маска IRQ PCIe",
                    RegistryHive::Hklm,
                    &subkey,
                    "AssignmentSetOverride",
                    RegistryValueData::Binary(mask.to_le_bytes().to_vec()),
                    true,
                );
            }
            emit_drift_status(&app, &state);
        }
        maybe_track_reboot(&app, &state, &out, "IRQ Affinity Policy");
        Ok(out)
    })
    .await
    .map_err(|e| format!("set_device_interrupt_affinity task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn toggle_hags(
    enable: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = toggle_hags_impl(enable, &state.safety)?;
        if !out.dry_run {
            state.drift.record_registry(
                "hags",
                "gpu",
                "HAGS (GPU Scheduling)",
                "HAGS (Планирование GPU)",
                RegistryHive::Hklm,
                "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers",
                "HwSchMode",
                RegistryValueData::Dword(if enable { 2 } else { 1 }),
                true,
            );
            emit_drift_status(&app, &state);
        }
        maybe_track_reboot(
            &app,
            &state,
            &out,
            if enable { "HAGS (ON)" } else { "HAGS (OFF)" },
        );
        Ok(out)
    })
    .await
    .map_err(|e| format!("toggle_hags task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn toggle_game_mode(
    enable: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = toggle_game_mode_impl(enable, &state.safety)?;
        if !out.dry_run {
            state.drift.record_registry(
                "game_mode",
                "gpu",
                "Windows Game Mode",
                "Игровой режим Windows",
                RegistryHive::Hkcu,
                "Software\\Microsoft\\GameBar",
                "AutoGameModeEnabled",
                RegistryValueData::Dword(if enable { 1 } else { 0 }),
                false,
            );
            emit_drift_status(&app, &state);
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("toggle_game_mode task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn toggle_mpo_disabled(
    disable_mpo: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = toggle_mpo_disabled_impl(disable_mpo, &state.safety)?;
        if !out.dry_run && disable_mpo {
            state.drift.record_registry(
                "mpo_disabled",
                "gpu",
                "Windows MPO Disabled",
                "Отключение MPO (DWM)",
                RegistryHive::Hklm,
                "SOFTWARE\\Microsoft\\Windows\\DWM",
                "OverlayTestMode",
                RegistryValueData::Dword(5),
                true,
            );
            emit_drift_status(&app, &state);
        } else if !out.dry_run {
            state.drift.dismiss(Some("mpo_disabled"));
            emit_drift_status(&app, &state);
        }
        maybe_track_reboot(
            &app,
            &state,
            &out,
            if disable_mpo {
                "MPO (Disabled)"
            } else {
                "MPO (Default)"
            },
        );
        Ok(out)
    })
    .await
    .map_err(|e| format!("toggle_mpo_disabled task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn toggle_game_dvr(
    enable_dvr: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = toggle_game_dvr_impl(enable_dvr, &state.safety)?;
        if !out.dry_run {
            state.drift.record_registry(
                "game_dvr",
                "gpu",
                "GameDVR Background Capture",
                "Фоновая запись GameDVR",
                RegistryHive::Hkcu,
                "System\\GameConfigStore",
                "GameDVR_Enabled",
                RegistryValueData::Dword(if enable_dvr { 1 } else { 0 }),
                false,
            );
            emit_drift_status(&app, &state);
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("toggle_game_dvr task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn set_core_parking_disabled(
    disable_parking: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = set_core_parking_disabled_impl(disable_parking, &state.safety)?;
        if !out.dry_run {
            state.drift.record_power_ac(
                "core_parking",
                "power",
                "CPU Core Parking (AC)",
                "Парковка ядер CPU (сеть)",
                "54533251-82be-4824-96c1-47b60b740d00",
                "0cc5b647-c1df-4637-891a-dec35c318583",
                if disable_parking { 100 } else { 10 },
            );
            emit_drift_status(&app, &state);
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("set_core_parking_disabled task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn scan_network_adapters() -> Result<Vec<NetworkAdapterInfo>, String> {
    tokio::task::spawn_blocking(scan_network_adapters_impl)
        .await
        .map_err(|e| format!("scan_network_adapters task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn set_nic_parameter(
    registry_subkey: String,
    param_name: String,
    value: String,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = set_nic_parameter_impl(&registry_subkey, &param_name, &value, &state.safety)?;
        if !out.dry_run {
            state.drift.record_registry(
                &format!("nic:{registry_subkey}\\{param_name}"),
                "network",
                &format!("NIC {param_name}"),
                &format!("NIC {param_name}"),
                RegistryHive::Hklm,
                &registry_subkey,
                &param_name,
                RegistryValueData::String(value.clone()),
                true,
            );
            emit_drift_status(&app, &state);
        }
        maybe_track_reboot(&app, &state, &out, &format!("NIC {param_name}"));
        Ok(out)
    })
    .await
    .map_err(|e| format!("set_nic_parameter task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn optimize_nic_adapter(
    registry_subkey: String,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = optimize_nic_adapter_impl(&registry_subkey, &state.safety)?;
        maybe_track_reboot(&app, &state, &out, "NIC Tuning");
        Ok(out)
    })
    .await
    .map_err(|e| format!("optimize_nic_adapter task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn restart_network_adapter(
    net_cfg_instance_id: String,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = restart_network_adapter_impl(&net_cfg_instance_id, &state.safety)?;
        if !out.dry_run {
            remove_pending_reboot_prefix(&app, &state, "NIC ");
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("restart_network_adapter task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn run_network_probe(target: String) -> Result<NetProbeReport, String> {
    tokio::task::spawn_blocking(move || run_network_probe_impl(&target))
        .await
        .map_err(|e| format!("run_network_probe task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn get_mmcss_status() -> MmcssStatus {
    read_mmcss_status()
}

#[tauri::command]
pub(crate) async fn apply_mmcss_profile(
    enable_gaming: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = apply_mmcss_gaming_profile(enable_gaming, &state.safety)?;
        if !out.dry_run && enable_gaming {
            state.drift.record_registry(
                "mmcss_net_throttle",
                "mmcss",
                "MMCSS NetworkThrottlingIndex",
                "MMCSS NetworkThrottlingIndex",
                RegistryHive::Hklm,
                MMCSS_PROFILE_SUBKEY,
                "NetworkThrottlingIndex",
                RegistryValueData::Dword(0xFFFF_FFFF),
                true,
            );
            state.drift.record_registry(
                "mmcss_game_prio",
                "mmcss",
                "MMCSS Games Priority",
                "Приоритет игр MMCSS",
                RegistryHive::Hklm,
                MMCSS_GAMES_SUBKEY,
                "Priority",
                RegistryValueData::Dword(6),
                true,
            );
            emit_drift_status(&app, &state);
        } else if !out.dry_run {
            state.drift.dismiss(Some("mmcss_net_throttle"));
            state.drift.dismiss(Some("mmcss_game_prio"));
            emit_drift_status(&app, &state);
        }
        maybe_track_reboot(&app, &state, &out, "MMCSS Gaming Profile");
        Ok(out)
    })
    .await
    .map_err(|e| format!("apply_mmcss_profile task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn get_bus_power_status() -> Result<BusPowerStatus, String> {
    tokio::task::spawn_blocking(query_bus_power_status)
        .await
        .map_err(|e| format!("get_bus_power_status task failed: {e}"))
}

#[tauri::command]
pub(crate) async fn set_usb_selective_suspend(
    disable: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = set_usb_selective_suspend_impl(disable, &state.safety)?;
        if !out.dry_run {
            state.drift.record_power_ac(
                "usb_suspend",
                "power",
                "USB Selective Suspend (AC)",
                "Отключение USB (сеть)",
                "2a737441-1930-4402-8d77-b2bebba308a3",
                "48e6b7a6-50f5-4782-a5d4-53bb8f07e226",
                if disable { 0 } else { 1 },
            );
            emit_drift_status(&app, &state);
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("set_usb_selective_suspend task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn set_pcie_aspm(
    disable_aspm: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let out = set_pcie_aspm_impl(disable_aspm, &state.safety)?;
        if !out.dry_run {
            state.drift.record_power_ac(
                "pcie_aspm",
                "power",
                "PCIe ASPM Link Power (AC)",
                "PCIe ASPM (сеть)",
                "501a4d13-42af-4429-9fd1-a8218c268e20",
                "ee12f906-d277-404b-b6da-e5fa1a576df5",
                if disable_aspm { 0 } else { 1 },
            );
            emit_drift_status(&app, &state);
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("set_pcie_aspm task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn inspect_shader_caches() -> Result<ShaderCacheSummary, String> {
    tokio::task::spawn_blocking(inspect_shader_caches_impl)
        .await
        .map_err(|e| format!("inspect_shader_caches task failed: {e}"))
}

#[tauri::command]
pub(crate) async fn clean_shader_caches(
    target_ids: Option<Vec<String>>,
    app: AppHandle,
) -> Result<ShaderCleanResult, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let is_en = state_is_english(&state);
        clean_shader_caches_impl(&state.safety, is_en, target_ids.as_deref())
    })
    .await
    .map_err(|e| format!("clean_shader_caches task failed: {e}"))
}

// --- RAM & System Timer ---

#[tauri::command]
pub(crate) fn get_memory_snapshot(state: State<'_, AppState>) -> Result<MemorySnapshot, String> {
    state.memory.sample_memory()
}

#[tauri::command]
pub(crate) async fn purge_memory(mode: PurgeMode, app: AppHandle) -> Result<PurgeResult, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.memory.purge_memory(mode, &state.safety)
    })
    .await
    .map_err(|e| format!("purge_memory task failed: {e}"))?
}

#[tauri::command]
pub(crate) fn get_auto_purge_config(state: State<'_, AppState>) -> AutoPurgeConfig {
    state.memory.get_auto_purge_config()
}

#[tauri::command]
pub(crate) fn set_auto_purge_config(
    config: AutoPurgeConfig,
    state: State<'_, AppState>,
) -> Result<AutoPurgeConfig, String> {
    state.memory.set_auto_purge_config(config, &state.safety)
}

#[tauri::command]
pub(crate) fn get_timer_resolution(
    state: State<'_, AppState>,
) -> Result<TimerResolutionInfo, String> {
    state.memory.query_timer_resolution()
}

#[tauri::command]
pub(crate) fn set_timer_resolution(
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
pub(crate) fn set_auto_timer_for_games(
    enabled: bool,
    state: State<'_, AppState>,
) -> TimerResolutionInfo {
    state.memory.set_auto_during_watched_games(enabled)
}

#[tauri::command]
pub(crate) async fn toggle_global_timer_requests(
    enable: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let dry_run = state.safety.is_dry_run();
        state
            .memory
            .toggle_global_timer_requests(enable, &state.safety)?;
        if !dry_run {
            state.drift.record_registry(
                "global_timer",
                "timer",
                "GlobalTimerResolutionRequests",
                "GlobalTimerResolutionRequests",
                RegistryHive::Hklm,
                "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\kernel",
                "GlobalTimerResolutionRequests",
                RegistryValueData::Dword(if enable { 1 } else { 0 }),
                true,
            );
            emit_drift_status(&app, &state);
        }
        let out = RegistryActionOutcome {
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
        };
        maybe_track_reboot(&app, &state, &out, "GlobalTimerResolutionRequests");
        Ok(out)
    })
    .await
    .map_err(|e| format!("toggle_global_timer_requests task failed: {e}"))?
}

// --- Boost, Audit, Benchmark & Game Scanner ---

#[tauri::command]
pub(crate) fn get_gaming_mode(state: State<'_, AppState>) -> bool {
    *lock_or_recover(&state.gaming_mode_active)
}

#[tauri::command]
pub(crate) fn get_boost_status(state: State<'_, AppState>) -> BoostStatusReport {
    let mut rep = lock_or_recover(&state.last_boost_report).clone();
    rep.session_stats = current_session_stats(&state);
    rep
}

#[tauri::command]
pub(crate) async fn set_gaming_mode(
    enabled: bool,
    app: AppHandle,
) -> Result<BoostStatusReport, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.manual_toggle_seq.fetch_add(1, Ordering::SeqCst);
        apply_gaming_mode_state(&app, &state, enabled)
    })
    .await
    .map_err(|e| format!("set_gaming_mode task failed: {e}"))
}

#[tauri::command]
pub(crate) async fn run_system_audit(app: AppHandle) -> Result<SystemAuditReport, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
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
        let procs = state.cpu.list_processes().unwrap_or_default();
        Ok(build_system_audit(
            &devices, &features, &timer, guid, name, &mmcss, &bus_power, &procs,
        ))
    })
    .await
    .map_err(|e| format!("run_system_audit task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn get_conflict_apps(app: AppHandle) -> Result<Vec<ConflictAppInfo>, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let procs = state.cpu.list_processes().unwrap_or_default();
        let mut conflicts = detect_conflicting_processes_in_list(&procs);
        for c in &mut conflicts {
            c.is_offloaded = state.cpu.is_pid_offloaded(c.pid);
        }
        conflicts
    })
    .await
    .map_err(|e| format!("get_conflict_apps task failed: {e}"))
}

#[tauri::command]
pub(crate) fn get_power_source_status() -> PowerSourceStatus {
    query_power_source_status()
}

#[tauri::command]
pub(crate) async fn apply_audit_fix(
    action: String,
    target: Option<String>,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let is_en = state_is_english(&state);
        match action.as_str() {
            "enable_gpu_msi" => {
                let reg_path =
                    target.ok_or_else(|| "Missing GPU device registry path".to_string())?;
                let out = set_msi_mode(&reg_path, true, &state.safety)?;
                if !out.dry_run {
                    let subkey = format!(
                        "{}\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties",
                        reg_path
                    );
                    state.drift.record_registry(
                        &format!("msi:{reg_path}"),
                        "gpu",
                        "GPU/PCIe MSI Mode",
                        "MSI Mode устройства PCIe",
                        RegistryHive::Hklm,
                        &subkey,
                        "MSISupported",
                        RegistryValueData::Dword(1),
                        true,
                    );
                    emit_drift_status(&app, &state);
                }
                maybe_track_reboot(&app, &state, &out, "GPU MSI Mode");
                Ok(out)
            }
            "move_gpu_irq" => {
                let reg_path =
                    target.ok_or_else(|| "Missing GPU device registry path".to_string())?;
                let topo = state.cpu.get_topology();
                let candidate = topo
                    .cores
                    .iter()
                    .find(|c| {
                        c.core_index != 0 && c.cppc_rank >= 3 && c.core_kind == CoreKind::PCore
                    })
                    .or_else(|| topo.cores.iter().find(|c| c.core_index != 0))
                    .or_else(|| topo.cores.first());
                let logical_idx = candidate
                    .and_then(|c| c.threads.first())
                    .map(|t| t.logical_index)
                    .unwrap_or(2);
                let out = set_interrupt_affinity(&reg_path, &[logical_idx], false, &state.safety)?;
                maybe_track_reboot(&app, &state, &out, "GPU IRQ Affinity");
                Ok(out)
            }
            "enable_global_timer" => {
                let dry_run = state.safety.is_dry_run();
                state
                    .memory
                    .toggle_global_timer_requests(true, &state.safety)?;
                if !dry_run {
                    state.drift.record_registry(
                        "global_timer",
                        "timer",
                        "GlobalTimerResolutionRequests",
                        "GlobalTimerResolutionRequests",
                        RegistryHive::Hklm,
                        "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\kernel",
                        "GlobalTimerResolutionRequests",
                        RegistryValueData::Dword(1),
                        true,
                    );
                }
                let out = RegistryActionOutcome {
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
                };
                maybe_track_reboot(&app, &state, &out, "GlobalTimerResolutionRequests");
                Ok(out)
            }
            "boost_power_plan" => {
                let dry_run = state.safety.is_dry_run();
                let status = state.power.engage_boost_permanent(&state.safety, is_en);
                Ok(RegistryActionOutcome {
                    dry_run,
                    reboot_required: false,
                    message: status.detail,
                })
            }
            "enable_hags" => {
                let out = toggle_hags_impl(true, &state.safety)?;
                if !out.dry_run {
                    state.drift.record_registry(
                        "hags",
                        "gpu",
                        "HAGS (GPU Scheduling)",
                        "HAGS (Планирование GPU)",
                        RegistryHive::Hklm,
                        "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers",
                        "HwSchMode",
                        RegistryValueData::Dword(2),
                        true,
                    );
                }
                maybe_track_reboot(&app, &state, &out, "HAGS (ON)");
                Ok(out)
            }
            "enable_game_mode" => {
                let out = toggle_game_mode_impl(true, &state.safety)?;
                if !out.dry_run {
                    state.drift.record_registry(
                        "game_mode",
                        "gpu",
                        "Windows Game Mode",
                        "Игровой режим Windows",
                        RegistryHive::Hkcu,
                        "Software\\Microsoft\\GameBar",
                        "AutoGameModeEnabled",
                        RegistryValueData::Dword(1),
                        false,
                    );
                    emit_drift_status(&app, &state);
                }
                Ok(out)
            }
            "disable_game_dvr" => {
                let out = toggle_game_dvr_impl(false, &state.safety)?;
                if !out.dry_run {
                    state.drift.record_registry(
                        "game_dvr",
                        "gpu",
                        "GameDVR Background Capture",
                        "Фоновая запись GameDVR",
                        RegistryHive::Hkcu,
                        "System\\GameConfigStore",
                        "GameDVR_Enabled",
                        RegistryValueData::Dword(0),
                        false,
                    );
                    emit_drift_status(&app, &state);
                }
                Ok(out)
            }
            "optimize_mmcss" => {
                let out = apply_mmcss_gaming_profile(true, &state.safety)?;
                if !out.dry_run {
                    state.drift.record_registry(
                        "mmcss_net_throttle",
                        "mmcss",
                        "MMCSS NetworkThrottlingIndex",
                        "MMCSS NetworkThrottlingIndex",
                        RegistryHive::Hklm,
                        MMCSS_PROFILE_SUBKEY,
                        "NetworkThrottlingIndex",
                        RegistryValueData::Dword(0xFFFF_FFFF),
                        true,
                    );
                    state.drift.record_registry(
                        "mmcss_game_prio",
                        "mmcss",
                        "MMCSS Games Priority",
                        "Приоритет игр MMCSS",
                        RegistryHive::Hklm,
                        MMCSS_GAMES_SUBKEY,
                        "Priority",
                        RegistryValueData::Dword(6),
                        true,
                    );
                    emit_drift_status(&app, &state);
                }
                maybe_track_reboot(&app, &state, &out, "MMCSS Gaming Profile");
                Ok(out)
            }
            "optimize_bus_power" => {
                let c = set_core_parking_disabled_impl(true, &state.safety)?;
                let u = set_usb_selective_suspend_impl(true, &state.safety)?;
                let p = set_pcie_aspm_impl(true, &state.safety)?;
                if !c.dry_run {
                    state.drift.record_power_ac(
                        "core_parking",
                        "power",
                        "CPU Core Parking (AC)",
                        "Парковка ядер CPU (сеть)",
                        "54533251-82be-4824-96c1-47b60b740d00",
                        "0cc5b647-c1df-4637-891a-dec35c318583",
                        100,
                    );
                }
                if !u.dry_run {
                    state.drift.record_power_ac(
                        "usb_suspend",
                        "power",
                        "USB Selective Suspend (AC)",
                        "Отключение USB (сеть)",
                        "2a737441-1930-4402-8d77-b2bebba308a3",
                        "48e6b7a6-50f5-4782-a5d4-53bb8f07e226",
                        0,
                    );
                }
                if !p.dry_run {
                    state.drift.record_power_ac(
                        "pcie_aspm",
                        "power",
                        "PCIe ASPM Link Power (AC)",
                        "PCIe ASPM (сеть)",
                        "501a4d13-42af-4429-9fd1-a8218c268e20",
                        "ee12f906-d277-404b-b6da-e5fa1a576df5",
                        0,
                    );
                }
                emit_drift_status(&app, &state);
                Ok(RegistryActionOutcome {
                    dry_run: c.dry_run || u.dry_run || p.dry_run,
                    reboot_required: false,
                    message: format!("{} {} {}", c.message, u.message, p.message),
                })
            }
            _ => Err(format!("Unsupported audit fix action: {action}")),
        }
    })
    .await
    .map_err(|e| format!("apply_audit_fix task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn run_latency_benchmark(
    state: State<'_, AppState>,
) -> Result<LatencyBenchmarkReport, String> {
    let active = *lock_or_recover(&state.gaming_mode_active);
    let restore_hold = state.memory.current_hold_100ns();
    tokio::task::spawn_blocking(move || run_latency_benchmark_impl(active, restore_hold))
        .await
        .map_err(|e| format!("Latency benchmark task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn scan_installed_games(
    state: State<'_, AppState>,
) -> Result<Vec<InstalledGameInfo>, String> {
    let rules = state.cpu.get_watchdog_state().rules;
    tokio::task::spawn_blocking(move || scan_installed_games_impl(&rules))
        .await
        .map_err(|e| format!("Game scanner task failed: {e}"))
}

// --- Native Elevated Windows File Open/Save Dialogs ---

#[derive(Debug, Clone, serde::Serialize)]
pub struct PickedTextFile {
    pub name: String,
    pub path: String,
    pub content: String,
}

const MAX_PICKED_TEXT_FILE_BYTES: u64 = 32 * 1024 * 1024;

#[cfg(windows)]
fn win32_pick_file_path(
    owner_hwnd: Option<isize>,
    title: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR,
        FOS_PATHMUSTEXIST, SIGDN_FILESYSPATH,
    };

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    let _com_guard = ComGuard(hr.is_ok());
    // RPC_E_CHANGED_MODE (0x80010106) means COM is already initialized with another model;
    // still fail loudly only on other errors.
    if hr.is_err() && hr != windows::core::HRESULT(0x80010106u32 as i32) {
        return Err(format!("CoInitializeEx failed: {:?}", hr));
    }

    unsafe {
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| format!("Failed to create IFileOpenDialog: {e}"))?;

        if let Ok(opts) = dialog.GetOptions() {
            let _ = dialog.SetOptions(
                opts | FOS_FILEMUSTEXIST
                    | FOS_PATHMUSTEXIST
                    | FOS_NOCHANGEDIR
                    | FOS_FORCEFILESYSTEM,
            );
        }

        let title_w = HSTRING::from(title);
        let _ = dialog.SetTitle(&title_w);

        let cleaned_exts: Vec<String> = extensions
            .into_iter()
            .map(|e| e.trim().trim_start_matches('.').to_string())
            .filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric()))
            .collect();
        let pattern = if cleaned_exts.is_empty() {
            "*.*".to_string()
        } else {
            cleaned_exts
                .iter()
                .map(|e| format!("*.{e}"))
                .collect::<Vec<_>>()
                .join(";")
        };

        let primary_name = HSTRING::from(filter_name);
        let primary_spec = HSTRING::from(pattern);
        let all_name = HSTRING::from("All Files (*.*)");
        let all_spec = HSTRING::from("*.*");

        let specs = [
            COMDLG_FILTERSPEC {
                pszName: PCWSTR(primary_name.as_ptr()),
                pszSpec: PCWSTR(primary_spec.as_ptr()),
            },
            COMDLG_FILTERSPEC {
                pszName: PCWSTR(all_name.as_ptr()),
                pszSpec: PCWSTR(all_spec.as_ptr()),
            },
        ];
        let _ = dialog.SetFileTypes(&specs);
        let _ = dialog.SetFileTypeIndex(1);

        let hwnd = owner_hwnd
            .map(|raw| HWND(raw as *mut std::ffi::c_void))
            .unwrap_or_default();
        if let Err(err) = dialog.Show(hwnd) {
            if err.code() == windows::core::HRESULT::from_win32(ERROR_CANCELLED.0) {
                return Ok(None);
            }
            return Err(format!("File open dialog failed: {err}"));
        }

        let item = dialog
            .GetResult()
            .map_err(|e| format!("Failed to read selected file: {e}"))?;
        let pwstr = item
            .GetDisplayName(SIGDN_FILESYSPATH)
            .map_err(|e| format!("Failed to resolve file path: {e}"))?;
        let path = pwstr
            .to_string()
            .map_err(|e| format!("Invalid UTF-16 file path: {e}"));
        CoTaskMemFree(Some(pwstr.0 as *const _));
        Ok(Some(path?))
    }
}

#[cfg(windows)]
fn win32_save_file_path(
    owner_hwnd: Option<isize>,
    title: String,
    default_name: String,
    filter_name: String,
    extension: String,
) -> Result<Option<String>, String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{
        FileSaveDialog, IFileSaveDialog, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_OVERWRITEPROMPT,
        FOS_PATHMUSTEXIST, SIGDN_FILESYSPATH,
    };

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    let _com_guard = ComGuard(hr.is_ok());
    if hr.is_err() && hr != windows::core::HRESULT(0x80010106u32 as i32) {
        return Err(format!("CoInitializeEx failed: {:?}", hr));
    }

    unsafe {
        let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| format!("Failed to create IFileSaveDialog: {e}"))?;

        if let Ok(opts) = dialog.GetOptions() {
            let _ = dialog.SetOptions(
                opts | FOS_OVERWRITEPROMPT
                    | FOS_PATHMUSTEXIST
                    | FOS_NOCHANGEDIR
                    | FOS_FORCEFILESYSTEM,
            );
        }

        let title_w = HSTRING::from(title);
        let _ = dialog.SetTitle(&title_w);

        let default_name_w = HSTRING::from(default_name);
        let _ = dialog.SetFileName(&default_name_w);

        let clean_ext = extension.trim().trim_start_matches('.').to_string();
        if !clean_ext.is_empty() && clean_ext.chars().all(|c| c.is_ascii_alphanumeric()) {
            let ext_w = HSTRING::from(clean_ext.as_str());
            let _ = dialog.SetDefaultExtension(&ext_w);
        }

        let pattern = if clean_ext.is_empty() {
            "*.*".to_string()
        } else {
            format!("*.{clean_ext}")
        };
        let primary_name = HSTRING::from(filter_name);
        let primary_spec = HSTRING::from(pattern);
        let all_name = HSTRING::from("All Files (*.*)");
        let all_spec = HSTRING::from("*.*");
        let specs = [
            COMDLG_FILTERSPEC {
                pszName: PCWSTR(primary_name.as_ptr()),
                pszSpec: PCWSTR(primary_spec.as_ptr()),
            },
            COMDLG_FILTERSPEC {
                pszName: PCWSTR(all_name.as_ptr()),
                pszSpec: PCWSTR(all_spec.as_ptr()),
            },
        ];
        let _ = dialog.SetFileTypes(&specs);
        let _ = dialog.SetFileTypeIndex(1);

        let hwnd = owner_hwnd
            .map(|raw| HWND(raw as *mut std::ffi::c_void))
            .unwrap_or_default();
        if let Err(err) = dialog.Show(hwnd) {
            if err.code() == windows::core::HRESULT::from_win32(ERROR_CANCELLED.0) {
                return Ok(None);
            }
            return Err(format!("File save dialog failed: {err}"));
        }

        let item = dialog
            .GetResult()
            .map_err(|e| format!("Failed to read destination path: {e}"))?;
        let pwstr = item
            .GetDisplayName(SIGDN_FILESYSPATH)
            .map_err(|e| format!("Failed to resolve save path: {e}"))?;
        let path = pwstr
            .to_string()
            .map_err(|e| format!("Invalid UTF-16 save path: {e}"));
        CoTaskMemFree(Some(pwstr.0 as *const _));
        Ok(Some(path?))
    }
}

#[tauri::command]
pub(crate) async fn pick_text_file(
    title: String,
    filter_name: String,
    extensions: Vec<String>,
    app: AppHandle,
) -> Result<Option<PickedTextFile>, String> {
    #[cfg(windows)]
    {
        let owner_hwnd = app
            .get_webview_window("main")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize);

        let selected = tokio::task::spawn_blocking(move || {
            std::thread::spawn(move || {
                win32_pick_file_path(owner_hwnd, title, filter_name, extensions)
            })
            .join()
            .map_err(|_| "File dialog thread panicked".to_string())?
        })
        .await
        .map_err(|e| format!("pick_text_file task failed: {e}"))??;

        let Some(path) = selected else {
            return Ok(None);
        };

        let meta = std::fs::metadata(&path)
            .map_err(|e| format!("Failed to inspect selected file: {e}"))?;
        if meta.len() > MAX_PICKED_TEXT_FILE_BYTES {
            return Err(format!(
                "Selected file is too large ({:.1} MiB; max 32 MiB).",
                meta.len() as f64 / (1024.0 * 1024.0)
            ));
        }

        let bytes =
            std::fs::read(&path).map_err(|e| format!("Failed to read selected file: {e}"))?;
        let name = std::path::Path::new(&path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let content = String::from_utf8_lossy(&bytes).into_owned();
        Ok(Some(PickedTextFile {
            name,
            path,
            content,
        }))
    }
    #[cfg(not(windows))]
    {
        let _ = (title, filter_name, extensions, app);
        Err("Native file picker is only implemented on Windows.".to_string())
    }
}

#[tauri::command]
pub(crate) async fn save_text_file(
    title: String,
    default_name: String,
    filter_name: String,
    extension: String,
    content: String,
    app: AppHandle,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let owner_hwnd = app
            .get_webview_window("main")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize);

        let selected = tokio::task::spawn_blocking(move || {
            std::thread::spawn(move || {
                win32_save_file_path(owner_hwnd, title, default_name, filter_name, extension)
            })
            .join()
            .map_err(|_| "Save dialog thread panicked".to_string())?
        })
        .await
        .map_err(|e| format!("save_text_file task failed: {e}"))??;

        let Some(path) = selected else {
            return Ok(None);
        };
        std::fs::write(&path, content.as_bytes())
            .map_err(|e| format!("Failed to save file: {e}"))?;
        Ok(Some(path))
    }
    #[cfg(not(windows))]
    {
        let _ = (title, default_name, filter_name, extension, content, app);
        Err("Native file save dialog is only implemented on Windows.".to_string())
    }
}
