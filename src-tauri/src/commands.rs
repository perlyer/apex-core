use crate::background::notify_hotkey_reload;
use crate::modules::cpu_manager::{
    CoreKind, CpuTopology, CpuUsageSnapshot, NoisyProcessInfo, PhysicalCoreInfo,
    RunningProcessInfo, WatchdogPreset, WatchdogRule, WatchdogStateSnapshot,
};
use crate::modules::diagnostics::{
    build_system_audit, clean_shader_caches as clean_shader_caches_impl,
    detect_conflicting_processes_in_list, inspect_shader_caches as inspect_shader_caches_impl,
    run_latency_benchmark as run_latency_benchmark_impl,
    scan_installed_games as scan_installed_games_impl, ConflictAppInfo, InstalledGameInfo,
    LatencyBenchmarkReport, ShaderCacheSummary, ShaderCleanResult, SystemAuditReport,
};
use crate::modules::drift_guard::{DriftReapplyResult, DriftedTweakItem};
use crate::modules::etw_recorder::StutterRecorderSnapshot;
use crate::modules::gpu_interrupts::{
    read_gaming_features, scan_pci_devices as scan_pci_devices_impl, set_interrupt_affinity,
    set_msi_mode, toggle_game_dvr as toggle_game_dvr_impl,
    toggle_game_mode as toggle_game_mode_impl, toggle_hags as toggle_hags_impl,
    toggle_mpo_disabled as toggle_mpo_disabled_impl, GamingFeaturesStatus, PciDeviceCategory,
    PciDeviceInfo, RegistryActionOutcome, DWM_SUBKEY, GAME_BAR_SUBKEY, GAME_CONFIG_STORE_SUBKEY,
    HAGS_SUBKEY,
};
use crate::modules::memory_timer::{
    AutoPurgeConfig, MemorySnapshot, PurgeMode, PurgeResult, TimerResolutionInfo,
    KERNEL_SESSION_SUBKEY,
};
use crate::modules::net_probe::{run_network_probe as run_network_probe_impl, NetProbeReport};
use crate::modules::nic_tuner::{
    apply_mmcss_gaming_profile, optimize_nic_adapter_with_applied, read_mmcss_status,
    restart_network_adapter as restart_network_adapter_impl,
    scan_network_adapters as scan_network_adapters_impl,
    set_nic_parameter as set_nic_parameter_impl, MmcssStatus, NetworkAdapterInfo,
    MMCSS_GAMES_SUBKEY, MMCSS_PROFILE_SUBKEY,
};
use crate::modules::power_plan::{
    query_bus_power_status, query_power_source_status,
    set_core_parking_disabled as set_core_parking_disabled_impl,
    set_pcie_aspm as set_pcie_aspm_impl,
    set_usb_selective_suspend as set_usb_selective_suspend_impl, BusPowerStatus,
    SETTING_CPMINCORES_STR, SETTING_PCIE_ASPM_STR, SETTING_USB_SUSPEND_STR, SUB_PCIE_STR,
    SUB_PROCESSOR_STR, SUB_USB_STR,
};
use crate::modules::safety_vault::{
    get_autostart_status as get_autostart_status_impl, lock_or_recover, open_external_url,
    read_registry_value_raw, relaunch_as_admin, AuditLogEntry, AutostartStatus, BackupSnapshot,
    RegistryHive, RegistryValueData, RevertReport, SafetyStatus,
};
use crate::modules::settings::{
    apply_builtin_preset_to_state, check_github_updates, decode_share_code, detect_install_kind,
    encode_share_code, list_builtin_presets as list_builtin_presets_impl,
    parse_and_validate_profile_json, parse_hotkey_combo, resolve_is_english, ApexCoreProfileBundle,
    AppSettings, BuiltinPresetInfo, ProfileImportResult, UpdateCheckResult, UpdateInstallResult,
    UpdateProgressEvent, GITHUB_REPO_URL, PROFILE_SCHEMA_VERSION,
};
use crate::state::{
    apply_gaming_mode_state, clear_pending_reboot, current_session_stats, emit_drift_status,
    execute_update_install, localize_step_label, maybe_track_reboot, release_runtime_guards,
    remove_pending_reboot_prefix, revert_all_state, schedule_process_exit, state_is_english,
    AppState, BoostStatusReport, InitialAppSnapshot,
};
use crate::tray::{reveal_main_window, sync_tray_visuals};
use std::sync::atomic::Ordering;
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
        if let Some(primary_gpu) = pci_devices.iter().find(|d| d.is_discrete_gpu).or_else(|| {
            pci_devices
                .iter()
                .find(|d| d.category == PciDeviceCategory::Gpu)
        }) {
            if let Some(ref drv_ver) = primary_gpu.driver_version {
                state
                    .drift
                    .sync_gpu_driver_version(&primary_gpu.name, drv_ver);
            }
            *lock_or_recover(&state.primary_gpu_driver_date_unix) = primary_gpu.driver_date_unix;
        }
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
            let mut audit = build_system_audit(
                &pci_devices,
                &gaming_features,
                t,
                guid,
                name,
                &mmcss_status,
                &bus_power_status,
                &processes,
            );
            reconcile_audit_conflicts(&mut audit, &conflicts, &settings.offload_exclusions);
            audit
        });
        let pending_reboot_tweaks = lock_or_recover(&state.pending_reboot_tweaks).clone();
        let session_history = state.session_history.list();
        let config_drift = state.drift.detect_drift();
        let stutter_recorder = state.etw.snapshot(&state.safety);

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
            stutter_recorder,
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
        let is_en = state_is_english(&state);
        if enabled {
            // Release any active Live OS runtime mutations cleanly BEFORE enabling Dry-Run
            // so real timer holds, high-perf power plan, ETW sessions, and process edits never leak.
            state.etw.stop(None);
            state.memory.release_timer_on_exit();
            state.cpu.restore_all_modified_processes(&state.safety);
            let _ = state.power.restore_previous(&state.safety, is_en);
        } else {
            state.memory.clear_simulated_hold();
            state.cpu.clear_dry_run_tracking();
        }
        let status = state.safety.set_dry_run(enabled);
        let _ = app.emit(
            "stutter-recorder-changed",
            state.etw.snapshot(&state.safety),
        );
        let active = *lock_or_recover(&state.gaming_mode_active);
        if active {
            apply_gaming_mode_state(&app, &state, true);
        } else {
            let report = BoostStatusReport::idle(
                enabled,
                status.is_elevated,
                state.settings.get().boost_profile,
                is_en,
                current_session_stats(&state),
            );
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
        revert_all_state(&app, &state)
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WindowMaterial {
    Solid,
    Mica,
    MicaAlt,
    Acrylic,
}

pub(crate) fn parse_window_material(raw: &str) -> WindowMaterial {
    match raw.trim().to_ascii_lowercase().as_str() {
        "solid" | "opaque" | "off" => WindowMaterial::Solid,
        "mica" => WindowMaterial::Mica,
        "mica_alt" | "tabbed" => WindowMaterial::MicaAlt,
        "acrylic" | "glass" => WindowMaterial::Acrylic,
        _ => WindowMaterial::Acrylic,
    }
}

pub(crate) fn window_material_token(material: WindowMaterial) -> &'static str {
    match material {
        WindowMaterial::Solid => "solid",
        WindowMaterial::Mica | WindowMaterial::MicaAlt => "mica",
        WindowMaterial::Acrylic => "acrylic",
    }
}

pub(crate) fn resolve_effective_window_material(
    requested: WindowMaterial,
    win_build: u32,
    transparency_enabled: bool,
) -> (WindowMaterial, &'static str) {
    if requested == WindowMaterial::Solid || !transparency_enabled || win_build < 22_000 {
        return (WindowMaterial::Solid, "solid");
    }
    // Windows 11 21H2 (22000..22621): DWMWA_SYSTEMBACKDROP_TYPE (22621+) is unavailable,
    // and legacy SWCA Acrylic lags during window drag; fall back to Solid for Acrylic
    // and standard Mica for Tabbed/MicaAlt.
    let effective = if win_build < 22_621 {
        match requested {
            WindowMaterial::Acrylic => WindowMaterial::Solid,
            WindowMaterial::MicaAlt => WindowMaterial::Mica,
            other => other,
        }
    } else {
        requested
    };
    (effective, window_material_token(effective))
}

#[cfg(windows)]
fn query_windows_build_number() -> u32 {
    use windows::Win32::System::SystemInformation::OSVERSIONINFOW;

    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(lpVersionInformation: *mut OSVERSIONINFOW) -> i32;
    }

    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    if unsafe { RtlGetVersion(&mut info) } == 0 {
        info.dwBuildNumber
    } else {
        0
    }
}

#[cfg(windows)]
fn is_windows_transparency_enabled() -> bool {
    match read_registry_value_raw(
        RegistryHive::Hkcu,
        r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        "EnableTransparency",
    ) {
        Ok(Some(RegistryValueData::Dword(v))) => v != 0,
        _ => true,
    }
}

pub(crate) fn apply_window_appearance_to_webview(
    window: &tauri::WebviewWindow,
    resolved_theme: &str,
    material: WindowMaterial,
) -> &'static str {
    let is_dark = !resolved_theme.trim().eq_ignore_ascii_case("light");
    let theme = if is_dark {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    };

    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use tauri::window::{Effect, EffectsBuilder};
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE,
        };
        use windows::Win32::UI::Controls::MARGINS;

        let win_build = query_windows_build_number();
        let transparency_enabled = is_windows_transparency_enabled();
        let (effective, effective_token) =
            resolve_effective_window_material(material, win_build, transparency_enabled);

        let effect_cfg = match effective {
            WindowMaterial::Solid => None,
            WindowMaterial::Mica => Some(
                EffectsBuilder::new()
                    .effect(if is_dark {
                        Effect::MicaDark
                    } else {
                        Effect::MicaLight
                    })
                    .build(),
            ),
            WindowMaterial::MicaAlt => Some(
                EffectsBuilder::new()
                    .effect(if is_dark {
                        Effect::TabbedDark
                    } else {
                        Effect::TabbedLight
                    })
                    .build(),
            ),
            WindowMaterial::Acrylic => Some(EffectsBuilder::new().effect(Effect::Acrylic).build()),
        };

        let win_for_ui = window.clone();
        let _ = window.run_on_main_thread(move || {
            let _ = win_for_ui.set_theme(Some(theme));
            if let Ok(raw_hwnd) = win_for_ui.hwnd() {
                let hwnd = HWND(raw_hwnd.0);
                let dark_flag: u32 = if is_dark { 1 } else { 0 };
                let margins = if effective == WindowMaterial::Solid {
                    MARGINS {
                        cxLeftWidth: 0,
                        cxRightWidth: 0,
                        cyTopHeight: 0,
                        cyBottomHeight: 0,
                    }
                } else {
                    // Extending DWM frame across the full client area is required on Windows 11 22H2+
                    // so DWMWA_SYSTEMBACKDROP_TYPE (Acrylic / Mica / Tabbed) paints behind WebView2.
                    MARGINS {
                        cxLeftWidth: -1,
                        cxRightWidth: -1,
                        cyTopHeight: -1,
                        cyBottomHeight: -1,
                    }
                };
                unsafe {
                    let _ = DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_USE_IMMERSIVE_DARK_MODE,
                        &dark_flag as *const u32 as *const c_void,
                        std::mem::size_of::<u32>() as u32,
                    );
                    let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
                }
            }

            // Always clear any prior DWM backdrop before applying a new one so switching
            // Acrylic <-> Mica <-> Solid never leaves stale compositor attributes behind.
            let _ = win_for_ui.set_effects(None);
            if let Some(cfg) = effect_cfg {
                let _ = win_for_ui.set_effects(Some(cfg));
            }
        });

        effective_token
    }

    #[cfg(not(windows))]
    {
        let _ = window.set_theme(Some(theme));
        let _ = material;
        "solid"
    }
}

#[tauri::command]
pub(crate) fn set_window_appearance(
    resolved_theme: String,
    material: String,
    app: AppHandle,
) -> Result<String, String> {
    if let Some(window) = app.get_webview_window("main") {
        let parsed = parse_window_material(&material);
        let effective = apply_window_appearance_to_webview(&window, &resolved_theme, parsed);
        Ok(effective.to_string())
    } else {
        Ok("solid".to_string())
    }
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
) -> Result<UpdateInstallResult, String> {
    execute_update_install(
        app,
        download_url,
        asset_name,
        expected_sha256,
        silent_relaunch.unwrap_or(false),
        true,
    )
    .await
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
            || saved.streamer_mode != prev.streamer_mode
            || saved.auto_battery_saver != prev.auto_battery_saver;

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

fn apply_device_msi_mode_helper(
    app: &AppHandle,
    state: &AppState,
    device_reg_path: &str,
    enable: bool,
    reboot_label: &str,
) -> Result<RegistryActionOutcome, String> {
    let out = set_msi_mode(device_reg_path, enable, &state.safety)?;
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
        emit_drift_status(app, state);
    }
    maybe_track_reboot(app, state, &out, reboot_label);
    Ok(out)
}

fn apply_device_irq_affinity_helper(
    app: &AppHandle,
    state: &AppState,
    device_reg_path: &str,
    logical_cores: &[u32],
    reset_default: bool,
    reboot_label: &str,
) -> Result<RegistryActionOutcome, String> {
    let out = set_interrupt_affinity(device_reg_path, logical_cores, reset_default, &state.safety)?;
    if !out.dry_run {
        let pol_id = format!("irq_policy:{device_reg_path}");
        let mask_id = format!("irq_mask:{device_reg_path}");
        if reset_default {
            state.drift.dismiss(Some(&pol_id));
            state.drift.dismiss(Some(&mask_id));
        } else if !logical_cores.is_empty() {
            let mut mask = 0u64;
            for &c in logical_cores {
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
        emit_drift_status(app, state);
    }
    maybe_track_reboot(app, state, &out, reboot_label);
    Ok(out)
}

fn apply_hags_helper(
    app: &AppHandle,
    state: &AppState,
    enable: bool,
) -> Result<RegistryActionOutcome, String> {
    let out = toggle_hags_impl(enable, &state.safety)?;
    if !out.dry_run {
        state.drift.record_registry(
            "hags",
            "gpu",
            "HAGS (GPU Scheduling)",
            "HAGS (Планирование GPU)",
            RegistryHive::Hklm,
            HAGS_SUBKEY,
            "HwSchMode",
            RegistryValueData::Dword(if enable { 2 } else { 1 }),
            true,
        );
        emit_drift_status(app, state);
    }
    maybe_track_reboot(
        app,
        state,
        &out,
        if enable { "HAGS (ON)" } else { "HAGS (OFF)" },
    );
    Ok(out)
}

fn apply_game_mode_helper(
    app: &AppHandle,
    state: &AppState,
    enable: bool,
) -> Result<RegistryActionOutcome, String> {
    let out = toggle_game_mode_impl(enable, &state.safety)?;
    if !out.dry_run {
        state.drift.record_registry(
            "game_mode",
            "gpu",
            "Windows Game Mode",
            "Игровой режим Windows",
            RegistryHive::Hkcu,
            GAME_BAR_SUBKEY,
            "AutoGameModeEnabled",
            RegistryValueData::Dword(if enable { 1 } else { 0 }),
            false,
        );
        emit_drift_status(app, state);
    }
    Ok(out)
}

fn apply_game_dvr_helper(
    app: &AppHandle,
    state: &AppState,
    enable_dvr: bool,
) -> Result<RegistryActionOutcome, String> {
    let out = toggle_game_dvr_impl(enable_dvr, &state.safety)?;
    if !out.dry_run {
        state.drift.record_registry(
            "game_dvr",
            "gpu",
            "GameDVR Background Capture",
            "Фоновая запись GameDVR",
            RegistryHive::Hkcu,
            GAME_CONFIG_STORE_SUBKEY,
            "GameDVR_Enabled",
            RegistryValueData::Dword(if enable_dvr { 1 } else { 0 }),
            false,
        );
        emit_drift_status(app, state);
    }
    Ok(out)
}

fn apply_core_parking_helper(
    app: &AppHandle,
    state: &AppState,
    disable_parking: bool,
) -> Result<RegistryActionOutcome, String> {
    let out = set_core_parking_disabled_impl(disable_parking, &state.safety)?;
    if !out.dry_run {
        state.drift.record_power_ac(
            "core_parking",
            "power",
            "CPU Core Parking (AC)",
            "Парковка ядер CPU (сеть)",
            SUB_PROCESSOR_STR,
            SETTING_CPMINCORES_STR,
            if disable_parking { 100 } else { 10 },
        );
        emit_drift_status(app, state);
    }
    Ok(out)
}

fn apply_usb_suspend_helper(
    app: &AppHandle,
    state: &AppState,
    disable: bool,
) -> Result<RegistryActionOutcome, String> {
    let out = set_usb_selective_suspend_impl(disable, &state.safety)?;
    if !out.dry_run {
        state.drift.record_power_ac(
            "usb_suspend",
            "power",
            "USB Selective Suspend (AC)",
            "Отключение USB (сеть)",
            SUB_USB_STR,
            SETTING_USB_SUSPEND_STR,
            if disable { 0 } else { 1 },
        );
        emit_drift_status(app, state);
    }
    Ok(out)
}

fn apply_pcie_aspm_helper(
    app: &AppHandle,
    state: &AppState,
    disable_aspm: bool,
) -> Result<RegistryActionOutcome, String> {
    let out = set_pcie_aspm_impl(disable_aspm, &state.safety)?;
    if !out.dry_run {
        state.drift.record_power_ac(
            "pcie_aspm",
            "power",
            "PCIe ASPM Link Power (AC)",
            "PCIe ASPM (сеть)",
            SUB_PCIE_STR,
            SETTING_PCIE_ASPM_STR,
            if disable_aspm { 0 } else { 1 },
        );
        emit_drift_status(app, state);
    }
    Ok(out)
}

fn apply_mmcss_helper(
    app: &AppHandle,
    state: &AppState,
    enable_gaming: bool,
) -> Result<RegistryActionOutcome, String> {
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
            "mmcss_sys_resp",
            "mmcss",
            "MMCSS SystemResponsiveness",
            "MMCSS SystemResponsiveness",
            RegistryHive::Hklm,
            MMCSS_PROFILE_SUBKEY,
            "SystemResponsiveness",
            RegistryValueData::Dword(10),
            true,
        );
        state.drift.record_registry(
            "mmcss_gpu_prio",
            "mmcss",
            "MMCSS Games GPU Priority",
            "Приоритет GPU MMCSS",
            RegistryHive::Hklm,
            MMCSS_GAMES_SUBKEY,
            "GPU Priority",
            RegistryValueData::Dword(8),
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
        state.drift.record_registry(
            "mmcss_sched_cat",
            "mmcss",
            "MMCSS Games Scheduling Category",
            "Категория планировщика MMCSS",
            RegistryHive::Hklm,
            MMCSS_GAMES_SUBKEY,
            "Scheduling Category",
            RegistryValueData::String("High".to_string()),
            true,
        );
        emit_drift_status(app, state);
    } else if !out.dry_run {
        for id in [
            "mmcss_net_throttle",
            "mmcss_sys_resp",
            "mmcss_gpu_prio",
            "mmcss_game_prio",
            "mmcss_sched_cat",
        ] {
            state.drift.dismiss(Some(id));
        }
        emit_drift_status(app, state);
    }
    maybe_track_reboot(app, state, &out, "MMCSS Gaming Profile");
    Ok(out)
}

fn apply_global_timer_helper(
    app: &AppHandle,
    state: &AppState,
    enable: bool,
    is_en: bool,
) -> Result<RegistryActionOutcome, String> {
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
            KERNEL_SESSION_SUBKEY,
            "GlobalTimerResolutionRequests",
            RegistryValueData::Dword(if enable { 1 } else { 0 }),
            true,
        );
        emit_drift_status(app, state);
    }
    let val = if enable { 1 } else { 0 };
    let out = RegistryActionOutcome {
        dry_run,
        reboot_required: true,
        message: if dry_run {
            if is_en {
                format!("[Dry-Run] Simulated GlobalTimerResolutionRequests={val}")
            } else {
                format!("[Dry-Run] Симуляция GlobalTimerResolutionRequests={val}")
            }
        } else if is_en {
            format!("Set GlobalTimerResolutionRequests={val} (reboot required)")
        } else {
            format!("Установлен GlobalTimerResolutionRequests={val} (нужна перезагрузка)")
        },
    };
    maybe_track_reboot(app, state, &out, "GlobalTimerResolutionRequests");
    Ok(out)
}

#[tauri::command]
pub(crate) async fn set_device_msi_mode(
    device_reg_path: String,
    enable: bool,
    app: AppHandle,
) -> Result<RegistryActionOutcome, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        apply_device_msi_mode_helper(
            &app,
            &state,
            &device_reg_path,
            enable,
            if enable {
                "MSI Mode (ON)"
            } else {
                "MSI Mode (OFF)"
            },
        )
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
        apply_device_irq_affinity_helper(
            &app,
            &state,
            &device_reg_path,
            &logical_cores,
            reset_default,
            "IRQ Affinity Policy",
        )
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
        apply_hags_helper(&app, &state, enable)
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
        apply_game_mode_helper(&app, &state, enable)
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
                DWM_SUBKEY,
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
        apply_game_dvr_helper(&app, &state, enable_dvr)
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
        apply_core_parking_helper(&app, &state, disable_parking)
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
        let (out, applied_pairs) =
            optimize_nic_adapter_with_applied(&registry_subkey, &state.safety)?;
        if !out.dry_run && !applied_pairs.is_empty() {
            for (param_name, value) in applied_pairs {
                state.drift.record_registry(
                    &format!("nic:{registry_subkey}\\{param_name}"),
                    "network",
                    &format!("NIC {param_name}"),
                    &format!("NIC {param_name}"),
                    RegistryHive::Hklm,
                    &registry_subkey,
                    &param_name,
                    RegistryValueData::String(value),
                    true,
                );
            }
            emit_drift_status(&app, &state);
        }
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
        apply_mmcss_helper(&app, &state, enable_gaming)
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
        apply_usb_suspend_helper(&app, &state, disable)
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
        apply_pcie_aspm_helper(&app, &state, disable_aspm)
    })
    .await
    .map_err(|e| format!("set_pcie_aspm task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn inspect_shader_caches(app: AppHandle) -> Result<ShaderCacheSummary, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let drv_date = *lock_or_recover(&state.primary_gpu_driver_date_unix);
        inspect_shader_caches_impl(drv_date)
    })
    .await
    .map_err(|e| format!("inspect_shader_caches task failed: {e}"))
}

#[tauri::command]
pub(crate) async fn clean_shader_caches(
    target_ids: Option<Vec<String>>,
    stale_only: Option<bool>,
    app: AppHandle,
) -> Result<ShaderCleanResult, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let is_en = state_is_english(&state);
        let drv_date = *lock_or_recover(&state.primary_gpu_driver_date_unix);
        clean_shader_caches_impl(
            &state.safety,
            is_en,
            target_ids.as_deref(),
            stale_only.unwrap_or(false),
            drv_date,
        )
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
        let is_en = state_is_english(&state);
        apply_global_timer_helper(&app, &state, enable, is_en)
    })
    .await
    .map_err(|e| format!("toggle_global_timer_requests task failed: {e}"))?
}

// --- Boost, Audit, Benchmark & Game Scanner ---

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

fn reconcile_audit_conflicts(
    audit: &mut SystemAuditReport,
    conflicts: &[ConflictAppInfo],
    exclusions: &[String],
) {
    if conflicts.is_empty() {
        return;
    }
    let is_handled = |c: &ConflictAppInfo| -> bool {
        c.is_offloaded
            || exclusions
                .iter()
                .any(|ex| ex.eq_ignore_ascii_case(&c.exe_name))
    };
    let unhandled_warn: Vec<&ConflictAppInfo> = conflicts
        .iter()
        .filter(|c| c.severity == "warn" && !is_handled(c))
        .collect();
    if unhandled_warn.is_empty() {
        if let Some(item) = audit.items.iter_mut().find(|i| i.id == "conflict_apps") {
            let count = conflicts.len();
            item.status = "ok".to_string();
            item.detail_en =
                format!("Handled {count} background overlay/RGB app(s) via EcoQoS or exclusions");
            item.detail_ru =
                format!("Обработано фоновых оверлеев/RGB: {count} (EcoQoS или исключения)");
        }
        audit.passed = audit.items.iter().filter(|i| i.status == "ok").count();
    }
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
        let mut conflicts = detect_conflicting_processes_in_list(&procs);
        for c in &mut conflicts {
            c.is_offloaded = state.cpu.is_pid_offloaded(c.pid);
        }
        let cfg = state.settings.get();
        let mut audit = build_system_audit(
            &devices, &features, &timer, guid, name, &mmcss, &bus_power, &procs,
        );
        reconcile_audit_conflicts(&mut audit, &conflicts, &cfg.offload_exclusions);
        Ok(audit)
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

fn select_gpu_irq_logical_core(topo: &CpuTopology) -> Option<u32> {
    let primary_group0_thread = |c: &PhysicalCoreInfo| {
        c.threads
            .iter()
            .find(|t| t.group == 0 && t.logical_index < 64)
            .map(|t| t.logical_index)
    };
    topo.cores
        .iter()
        .find(|c| {
            c.group == 0
                && c.core_index != 0
                && c.cppc_rank >= 3
                && c.core_kind == CoreKind::PCore
                && primary_group0_thread(c).is_some()
        })
        .or_else(|| {
            topo.cores
                .iter()
                .find(|c| c.group == 0 && c.core_index != 0 && primary_group0_thread(c).is_some())
        })
        .or_else(|| {
            topo.cores
                .iter()
                .find(|c| c.group == 0 && primary_group0_thread(c).is_some())
        })
        .and_then(primary_group0_thread)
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
                apply_device_msi_mode_helper(&app, &state, &reg_path, true, "GPU MSI Mode")
            }
            "move_gpu_irq" => {
                let reg_path =
                    target.ok_or_else(|| "Missing GPU device registry path".to_string())?;
                let topo = state.cpu.get_topology();
                let logical_idx = select_gpu_irq_logical_core(&topo).ok_or_else(|| {
                    "No Group-0 logical core (< 64) available for GPU IRQ affinity".to_string()
                })?;
                apply_device_irq_affinity_helper(
                    &app,
                    &state,
                    &reg_path,
                    &[logical_idx],
                    false,
                    "GPU IRQ Affinity",
                )
            }
            "enable_global_timer" => apply_global_timer_helper(&app, &state, true, is_en),
            "boost_power_plan" => {
                let dry_run = state.safety.is_dry_run();
                let status = state.power.engage_boost_permanent(&state.safety, is_en);
                Ok(RegistryActionOutcome {
                    dry_run,
                    reboot_required: false,
                    message: status.detail,
                })
            }
            "enable_hags" => apply_hags_helper(&app, &state, true),
            "enable_game_mode" => apply_game_mode_helper(&app, &state, true),
            "disable_game_dvr" => apply_game_dvr_helper(&app, &state, false),
            "optimize_mmcss" => apply_mmcss_helper(&app, &state, true),
            "optimize_bus_power" => {
                let c = apply_core_parking_helper(&app, &state, true)?;
                let u = apply_usb_suspend_helper(&app, &state, true)?;
                let p = apply_pcie_aspm_helper(&app, &state, true)?;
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
    let allow_live_timer = !state.safety.is_dry_run();
    let restore_hold = if allow_live_timer {
        state.memory.current_hold_100ns()
    } else {
        None
    };
    tokio::task::spawn_blocking(move || {
        run_latency_benchmark_impl(active, restore_hold, allow_live_timer)
    })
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
struct ComStaGuard(bool);

#[cfg(windows)]
impl ComStaGuard {
    fn init() -> Result<Self, String> {
        use windows::Win32::System::Com::{
            CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        };
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
        // RPC_E_CHANGED_MODE (0x80010106) means COM is already initialized with another model.
        if hr.is_err() && hr != windows::core::HRESULT(0x80010106u32 as i32) {
            return Err(format!("CoInitializeEx failed: {:?}", hr));
        }
        Ok(Self(hr.is_ok()))
    }
}

#[cfg(windows)]
impl Drop for ComStaGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { windows::Win32::System::Com::CoUninitialize() };
        }
    }
}

#[cfg(windows)]
unsafe fn shell_item_to_path(
    item: &windows::Win32::UI::Shell::IShellItem,
) -> Result<String, String> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::SIGDN_FILESYSPATH;
    let pwstr = item
        .GetDisplayName(SIGDN_FILESYSPATH)
        .map_err(|e| format!("Failed to resolve file path: {e}"))?;
    let path = pwstr
        .to_string()
        .map_err(|e| format!("Invalid UTF-16 file path: {e}"));
    CoTaskMemFree(Some(pwstr.0 as *const _));
    path
}

#[cfg(windows)]
async fn run_sta_file_dialog<F>(
    app: &AppHandle,
    task_label: &'static str,
    f: F,
) -> Result<Option<String>, String>
where
    F: FnOnce(Option<isize>) -> Result<Option<String>, String> + Send + 'static,
{
    let owner_hwnd = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize);
    tokio::task::spawn_blocking(move || {
        std::thread::spawn(move || f(owner_hwnd))
            .join()
            .map_err(|_| format!("{task_label} dialog thread panicked"))?
    })
    .await
    .map_err(|e| format!("{task_label} task failed: {e}"))?
}

#[cfg(windows)]
unsafe fn run_common_file_dialog(
    dialog: &windows::Win32::UI::Shell::IFileDialog,
    owner_hwnd: Option<isize>,
    extra_options: windows::Win32::UI::Shell::FILEOPENDIALOGOPTIONS,
    title: &str,
    filter_name: &str,
    pattern: &str,
    dialog_kind: &str,
) -> Result<Option<String>, String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST};

    if let Ok(opts) = dialog.GetOptions() {
        let _ = dialog.SetOptions(
            opts | extra_options | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR | FOS_FORCEFILESYSTEM,
        );
    }

    let title_w = HSTRING::from(title);
    let _ = dialog.SetTitle(&title_w);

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
        return Err(format!("File {dialog_kind} dialog failed: {err}"));
    }

    let item = dialog
        .GetResult()
        .map_err(|e| format!("Failed to read {dialog_kind} file path: {e}"))?;
    Ok(Some(shell_item_to_path(&item)?))
}

#[cfg(windows)]
fn win32_pick_file_path(
    owner_hwnd: Option<isize>,
    title: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    use windows::core::Interface;
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileDialog, IFileOpenDialog, FOS_FILEMUSTEXIST,
    };

    let _com_guard = ComStaGuard::init()?;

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

    unsafe {
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| format!("Failed to create IFileOpenDialog: {e}"))?;
        let common: IFileDialog = dialog
            .cast()
            .map_err(|e| format!("Failed to cast IFileOpenDialog: {e}"))?;
        run_common_file_dialog(
            &common,
            owner_hwnd,
            FOS_FILEMUSTEXIST,
            &title,
            &filter_name,
            &pattern,
            "open",
        )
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
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        FileSaveDialog, IFileDialog, IFileSaveDialog, FOS_OVERWRITEPROMPT,
    };

    let _com_guard = ComStaGuard::init()?;

    let clean_ext = extension.trim().trim_start_matches('.').to_string();
    let valid_ext = !clean_ext.is_empty() && clean_ext.chars().all(|c| c.is_ascii_alphanumeric());
    let pattern = if valid_ext {
        format!("*.{clean_ext}")
    } else {
        "*.*".to_string()
    };

    unsafe {
        let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| format!("Failed to create IFileSaveDialog: {e}"))?;

        let default_name_w = HSTRING::from(default_name);
        let _ = dialog.SetFileName(&default_name_w);

        if valid_ext {
            let ext_w = HSTRING::from(clean_ext.as_str());
            let _ = dialog.SetDefaultExtension(&ext_w);
        }

        let common: IFileDialog = dialog
            .cast()
            .map_err(|e| format!("Failed to cast IFileSaveDialog: {e}"))?;
        run_common_file_dialog(
            &common,
            owner_hwnd,
            FOS_OVERWRITEPROMPT,
            &title,
            &filter_name,
            &pattern,
            "save",
        )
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
        let selected = run_sta_file_dialog(&app, "pick_text_file", move |owner_hwnd| {
            win32_pick_file_path(owner_hwnd, title, filter_name, extensions)
        })
        .await?;

        let Some(path) = selected else {
            return Ok(None);
        };

        tokio::task::spawn_blocking(move || {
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
        })
        .await
        .map_err(|e| format!("pick_text_file read task failed: {e}"))?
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
        let selected = run_sta_file_dialog(&app, "save_text_file", move |owner_hwnd| {
            win32_save_file_path(owner_hwnd, title, default_name, filter_name, extension)
        })
        .await?;

        let Some(path) = selected else {
            return Ok(None);
        };
        tokio::task::spawn_blocking(move || {
            std::fs::write(&path, content.as_bytes())
                .map_err(|e| format!("Failed to save file: {e}"))?;
            Ok(Some(path))
        })
        .await
        .map_err(|e| format!("save_text_file write task failed: {e}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = (title, default_name, filter_name, extension, content, app);
        Err("Native file save dialog is only implemented on Windows.".to_string())
    }
}

// --- ETW Stutter Flight Recorder & Live DPC Driver Attribution ---

#[tauri::command]
pub(crate) fn get_stutter_recorder_snapshot(state: State<'_, AppState>) -> StutterRecorderSnapshot {
    state.etw.snapshot(&state.safety)
}

#[tauri::command]
pub(crate) async fn start_stutter_recorder(
    app: AppHandle,
) -> Result<StutterRecorderSnapshot, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let snap = state.etw.start(&state.safety)?;
        let _ = app.emit("stutter-recorder-changed", &snap);
        Ok(snap)
    })
    .await
    .map_err(|e| format!("start_stutter_recorder task failed: {e}"))?
}

#[tauri::command]
pub(crate) async fn stop_stutter_recorder(
    app: AppHandle,
) -> Result<StutterRecorderSnapshot, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.etw.stop(Some(&state.safety));
        let snap = state.etw.snapshot(&state.safety);
        let _ = app.emit("stutter-recorder-changed", &snap);
        snap
    })
    .await
    .map_err(|e| format!("stop_stutter_recorder task failed: {e}"))
}

#[tauri::command]
pub(crate) fn set_stutter_sensitivity(
    sensitivity: String,
    state: State<'_, AppState>,
) -> StutterRecorderSnapshot {
    let _ = state.etw.set_sensitivity(&sensitivity);
    state.etw.snapshot(&state.safety)
}

#[tauri::command]
pub(crate) fn clear_stutter_reports(state: State<'_, AppState>) -> StutterRecorderSnapshot {
    state.etw.clear_reports(&state.safety);
    state.etw.snapshot(&state.safety)
}

#[tauri::command]
pub(crate) fn export_stutter_reports_json(state: State<'_, AppState>) -> Result<String, String> {
    state.etw.export_reports_json()
}

#[cfg(test)]
mod tests {
    use super::{
        parse_window_material, reconcile_audit_conflicts, resolve_effective_window_material,
        select_gpu_irq_logical_core, WindowMaterial,
    };
    use crate::modules::cpu_manager::{CoreKind, CpuTopology, LogicalThreadInfo, PhysicalCoreInfo};
    use crate::modules::diagnostics::{AuditCheckItem, ConflictAppInfo, SystemAuditReport};

    #[test]
    fn parse_window_material_handles_all_variants() {
        assert_eq!(parse_window_material("solid"), WindowMaterial::Solid);
        assert_eq!(parse_window_material("opaque"), WindowMaterial::Solid);
        assert_eq!(parse_window_material("mica"), WindowMaterial::Mica);
        assert_eq!(parse_window_material("mica_alt"), WindowMaterial::MicaAlt);
        assert_eq!(parse_window_material("tabbed"), WindowMaterial::MicaAlt);
        assert_eq!(parse_window_material("acrylic"), WindowMaterial::Acrylic);
        assert_eq!(parse_window_material("unknown"), WindowMaterial::Acrylic);
    }

    #[test]
    fn resolve_effective_window_material_downgrades_win10_21h2_and_transparency_off() {
        // Windows 10 (build 19045) -> always Solid
        for req in [
            WindowMaterial::Solid,
            WindowMaterial::Mica,
            WindowMaterial::MicaAlt,
            WindowMaterial::Acrylic,
        ] {
            assert_eq!(
                resolve_effective_window_material(req, 19_045, true),
                (WindowMaterial::Solid, "solid")
            );
        }

        // Windows 11 22H2+ with transparency disabled -> always Solid
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::Acrylic, 22_631, false),
            (WindowMaterial::Solid, "solid")
        );
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::Mica, 22_631, false),
            (WindowMaterial::Solid, "solid")
        );

        // Windows 11 21H2 (22000) -> Acrylic falls back to Solid, MicaAlt to Mica
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::Acrylic, 22_000, true),
            (WindowMaterial::Solid, "solid")
        );
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::MicaAlt, 22_000, true),
            (WindowMaterial::Mica, "mica")
        );
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::Mica, 22_000, true),
            (WindowMaterial::Mica, "mica")
        );

        // Windows 11 22H2+ (22621+) with transparency enabled -> preserves requested backdrop
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::Acrylic, 22_621, true),
            (WindowMaterial::Acrylic, "acrylic")
        );
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::Mica, 22_621, true),
            (WindowMaterial::Mica, "mica")
        );
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::MicaAlt, 26_100, true),
            (WindowMaterial::MicaAlt, "mica")
        );
        assert_eq!(
            resolve_effective_window_material(WindowMaterial::Solid, 26_100, true),
            (WindowMaterial::Solid, "solid")
        );
    }

    #[test]
    fn select_gpu_irq_logical_core_stays_strictly_within_group_zero() {
        let mk_core =
            |group: u16, core_index: u8, logical_index: u32, rank: usize| PhysicalCoreInfo {
                group,
                core_index,
                display_index: core_index as usize,
                core_kind: CoreKind::PCore,
                efficiency_class: 0,
                scheduling_class: 0,
                cppc_rank: rank,
                is_golden: false,
                golden_rank: None,
                ccd_index: group as u8,
                numa_node_index: 0,
                l1_cache_kb: 64,
                l2_cache_kb: 1024,
                l3_cache_kb: 32768,
                threads: vec![LogicalThreadInfo {
                    cpu_set_id: 256 + logical_index,
                    group,
                    logical_index,
                    core_index,
                    is_smt: false,
                    efficiency_class: 0,
                    scheduling_class: 0,
                    last_level_cache_index: 0,
                    numa_node_index: 0,
                    parked: false,
                    real_time: false,
                }],
            };

        let topo = CpuTopology {
            brand_name: "Test Dual-Group CPU".to_string(),
            base_mhz: 4000,
            physical_cores_count: 3,
            logical_threads_count: 3,
            p_core_count: 3,
            e_core_count: 0,
            is_hybrid: false,
            cppc_detected: true,
            smt_enabled: false,
            has_vcache_ccd: false,
            vcache_ccd_id: None,
            ccd_domains: vec![],
            cores: vec![
                // Group 1 has a high-rank P-Core listed first, which must NOT be selected
                mk_core(1, 1, 64, 5),
                mk_core(0, 0, 0, 1),
                mk_core(0, 2, 4, 4),
            ],
        };
        assert_eq!(select_gpu_irq_logical_core(&topo), Some(4));

        // Topology with only Group 1 cores -> returns None rather than an invalid >= 64 index
        let group1_only = CpuTopology {
            cores: vec![mk_core(1, 1, 64, 5)],
            ..topo
        };
        assert_eq!(select_gpu_irq_logical_core(&group1_only), None);
    }

    #[test]
    fn reconcile_audit_conflicts_clears_warn_when_offloaded_or_excluded() {
        let mut audit = SystemAuditReport {
            passed: 0,
            total: 1,
            items: vec![AuditCheckItem {
                id: "conflict_apps".to_string(),
                status: "warn".to_string(),
                title_en: "Overlays & RGB Conflicts".to_string(),
                title_ru: "Конфликты оверлеев и RGB".to_string(),
                detail_en: "Detected 1".to_string(),
                detail_ru: "Обнаружено 1".to_string(),
                fix_action: None,
                fix_target: None,
            }],
        };
        let conflicts = vec![ConflictAppInfo {
            pid: 100,
            exe_name: "wallpaper64.exe".to_string(),
            product_name: "Wallpaper Engine".to_string(),
            severity: "warn".to_string(),
            reason_en: String::new(),
            reason_ru: String::new(),
            advice_en: String::new(),
            advice_ru: String::new(),
            is_offloaded: true,
        }];
        reconcile_audit_conflicts(&mut audit, &conflicts, &[]);
        assert_eq!(audit.items[0].status, "ok");
        assert_eq!(audit.passed, 1);
    }
}
