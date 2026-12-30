mod background;
mod commands;
pub mod modules;
mod state;
mod tray;

use modules::cpu_manager::CpuManagerState;
use modules::drift_guard::DriftGuardState;
use modules::etw_recorder::EtwRecorderState;
use modules::memory_timer::MemoryTimerState;
use modules::power_plan::{query_power_source_status, PowerPlanState};
use modules::safety_vault::{
    append_startup_log, get_autostart_status as get_autostart_status_impl, normalize_win_path,
    try_acquire_single_instance, wait_for_pid_exit, SafetyVault,
};
use modules::settings::{
    cleanup_stale_update_dirs, maybe_run_native_updater_helper, resolve_is_english,
    SessionHistoryState, SettingsState,
};
use state::{restore_runtime_os_state, AppState, BoostStatusReport, SessionStats};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Manager, RunEvent, WindowEvent};
use tray::{reveal_main_window, setup_system_tray};

fn parse_cli_flag_from<I, T, F>(args: I, flag: &str, mut parse: F) -> Option<T>
where
    I: IntoIterator<Item = String>,
    F: FnMut(&str) -> Option<T>,
{
    let prefix = format!("{flag}=");
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        if let Some(val) = arg.strip_prefix(&prefix) {
            if let Some(parsed) = parse(val.trim()) {
                return Some(parsed);
            }
        } else if arg == flag {
            if let Some(val) = iter.next() {
                if let Some(parsed) = parse(val.trim()) {
                    return Some(parsed);
                }
            }
        }
    }
    None
}

fn parse_wait_pid_from<I>(args: I) -> Option<u32>
where
    I: IntoIterator<Item = String>,
{
    parse_cli_flag_from(args, "--wait-pid", |v| v.parse::<u32>().ok())
}

fn parse_lang_override_from<I>(args: I) -> Option<String>
where
    I: IntoIterator<Item = String>,
{
    parse_cli_flag_from(args, "--lang", |v| {
        let norm = v.to_ascii_lowercase();
        (norm == "en" || norm == "ru").then_some(norm)
    })
}

fn parse_wait_pid_arg() -> Option<u32> {
    parse_wait_pid_from(std::env::args().skip(1))
}

fn parse_lang_override_arg() -> Option<String> {
    parse_lang_override_from(std::env::args().skip(1))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        append_startup_log(&format!("PANIC: {info}"));
    }));

    if maybe_run_native_updater_helper() {
        append_startup_log("Native update helper finished; exiting.");
        return;
    }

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
    cleanup_stale_update_dirs(&safety.base_dir());
    let cpu = Arc::new(CpuManagerState::new(safety.base_dir()));
    let memory = Arc::new(MemoryTimerState::new(safety.base_dir()));
    let power = Arc::new(PowerPlanState::new());
    let settings = Arc::new(SettingsState::new(safety.base_dir()));
    let session_history = Arc::new(SessionHistoryState::new(safety.base_dir()));
    let drift = Arc::new(DriftGuardState::new(safety.base_dir()));
    let etw = Arc::new(EtwRecorderState::new(safety.base_dir()));
    let initial_cfg = settings.get();
    let initial_is_en = resolve_is_english(&initial_cfg.language, lang_override.as_deref());
    let initial_report = BoostStatusReport::idle(
        safety.is_dry_run(),
        safety.is_admin(),
        initial_cfg.boost_profile,
        initial_is_en,
        SessionStats::default(),
    );

    let app_state = AppState {
        safety: Arc::clone(&safety),
        cpu: Arc::clone(&cpu),
        memory: Arc::clone(&memory),
        power: Arc::clone(&power),
        settings: Arc::clone(&settings),
        session_history: Arc::clone(&session_history),
        drift: Arc::clone(&drift),
        etw: Arc::clone(&etw),
        primary_gpu_driver_date_unix: Mutex::new(None),
        lang_override,
        boost_transition_lock: Mutex::new(()),
        gaming_mode_active: Arc::new(Mutex::new(false)),
        boost_started_at_unix: Mutex::new(None),
        boost_started_at_str: Mutex::new(None),
        boost_dpc_acc: Mutex::new((0.0, 0, 0.0)),
        boost_dpc_series: Mutex::new(Vec::new()),
        power_source: Mutex::new(query_power_source_status()),
        manual_toggle_seq: Arc::new(AtomicU32::new(0)),
        allow_quit: Arc::new(AtomicBool::new(false)),
        single_instance_guard: Mutex::new(Some(single_instance_guard)),
        hotkey_thread_id: Arc::new(AtomicU32::new(0)),
        started_minimized,
        initial_show_skipped: AtomicBool::new(false),
        tray_status_item: Mutex::new(None),
        tray_toggle_item: Mutex::new(None),
        tray_profile_pc_item: Mutex::new(None),
        tray_profile_laptop_item: Mutex::new(None),
        tray_purge_item: Mutex::new(None),
        tray_show_item: Mutex::new(None),
        tray_revert_item: Mutex::new(None),
        tray_quit_item: Mutex::new(None),
        last_boost_report: Mutex::new(initial_report),
        active_game_profile: Mutex::new(None),
        latest_update: Mutex::new(None),
        update_in_progress: Arc::new(AtomicBool::new(false)),
        pending_reboot_tweaks: Mutex::new(Vec::new()),
    };

    let memory_on_exit = Arc::clone(&memory);
    let cpu_on_exit = Arc::clone(&cpu);
    let power_on_exit = Arc::clone(&power);
    let safety_on_exit = Arc::clone(&safety);
    let etw_on_exit = Arc::clone(&etw);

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
            let webview_dir = state.safety.base_dir().join("webview2");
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
                    Ok(win) => {
                        let _ = commands::apply_window_appearance_to_webview(
                            &win,
                            "dark",
                            commands::WindowMaterial::Acrylic,
                        );
                        append_startup_log(&format!(
                            "Main webview window created cleanly (data_dir={})",
                            webview_dir.display()
                        ));
                    }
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

            if state.safety.is_admin() && !state.safety.is_dry_run() {
                let safety_mig = Arc::clone(&state.safety);
                let cur_exe_norm = std::env::current_exe()
                    .map(|p| normalize_win_path(&p))
                    .unwrap_or_default();
                tauri::async_runtime::spawn_blocking(move || {
                    let st = get_autostart_status_impl();
                    let needs_upgrade = st.enabled
                        && (st.method == "registry_run"
                            || (st.method == "task_scheduler"
                                && (!st.elevated_task
                                    || st
                                        .target_path
                                        .as_deref()
                                        .map(|p| !p.eq_ignore_ascii_case(&cur_exe_norm))
                                        .unwrap_or(true))));
                    if needs_upgrade {
                        let _ = safety_mig.set_autostart_enabled(true);
                    }
                });
            }

            background::spawn_background_loops(app.handle().clone(), &state);
            setup_system_tray(app.handle(), &state)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_initial_snapshot,
            commands::get_safety_status,
            commands::set_dry_run,
            commands::request_elevation,
            commands::get_audit_logs,
            commands::clear_audit_logs,
            commands::list_backup_snapshots,
            commands::revert_all_to_defaults,
            commands::restore_backup_snapshot,
            commands::get_pending_reboot_tweaks,
            commands::dismiss_pending_reboot_tweaks,
            commands::check_config_drift,
            commands::reapply_config_drift,
            commands::dismiss_config_drift,
            commands::clear_session_history,
            commands::show_main_window,
            commands::set_window_appearance,
            commands::set_compact_mode,
            commands::open_github_repo,
            commands::set_autostart,
            commands::check_for_updates,
            commands::download_and_install_update,
            commands::export_profile_json,
            commands::import_profile_json,
            commands::export_share_code,
            commands::import_share_code,
            commands::list_builtin_presets,
            commands::apply_builtin_preset,
            commands::update_app_settings,
            commands::refresh_cpu_topology,
            commands::get_cpu_usage,
            commands::get_watchdog_state,
            commands::set_watchdog_enabled,
            commands::upsert_watchdog_rule,
            commands::delete_watchdog_rule,
            commands::list_running_processes,
            commands::get_noisy_background_processes,
            commands::apply_process_preset,
            commands::restore_process_pid,
            commands::pick_text_file,
            commands::save_text_file,
            commands::scan_pci_devices,
            commands::get_gaming_features,
            commands::set_device_msi_mode,
            commands::set_device_interrupt_affinity,
            commands::toggle_hags,
            commands::toggle_game_mode,
            commands::toggle_mpo_disabled,
            commands::toggle_game_dvr,
            commands::scan_network_adapters,
            commands::set_nic_parameter,
            commands::optimize_nic_adapter,
            commands::restart_network_adapter,
            commands::run_network_probe,
            commands::get_mmcss_status,
            commands::apply_mmcss_profile,
            commands::get_bus_power_status,
            commands::set_usb_selective_suspend,
            commands::set_pcie_aspm,
            commands::set_core_parking_disabled,
            commands::inspect_shader_caches,
            commands::clean_shader_caches,
            commands::get_memory_snapshot,
            commands::purge_memory,
            commands::set_auto_purge_config,
            commands::get_timer_resolution,
            commands::set_timer_resolution,
            commands::set_auto_timer_for_games,
            commands::toggle_global_timer_requests,
            commands::get_boost_status,
            commands::set_gaming_mode,
            commands::run_system_audit,
            commands::get_conflict_apps,
            commands::apply_audit_fix,
            commands::run_latency_benchmark,
            commands::scan_installed_games,
            commands::get_stutter_recorder_snapshot,
            commands::start_stutter_recorder,
            commands::stop_stutter_recorder,
            commands::set_stutter_sensitivity,
            commands::clear_stutter_reports,
            commands::export_stutter_reports_json,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ApexCore");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            restore_runtime_os_state(
                &memory_on_exit,
                &cpu_on_exit,
                &power_on_exit,
                &safety_on_exit,
                &etw_on_exit,
            );
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{parse_lang_override_from, parse_wait_pid_from};

    #[test]
    fn cli_flag_parsers_handle_inline_and_separate_values() {
        assert_eq!(
            parse_wait_pid_from(["--minimized".into(), "--wait-pid=4242".into()]),
            Some(4242)
        );
        assert_eq!(
            parse_wait_pid_from(["--wait-pid".into(), " 9001 ".into()]),
            Some(9001)
        );
        assert_eq!(parse_wait_pid_from(["--wait-pid".into()]), None);
        assert_eq!(parse_wait_pid_from(["--wait-pid=abc".into()]), None);

        assert_eq!(
            parse_lang_override_from(["--lang=RU".into()]),
            Some("ru".to_string())
        );
        assert_eq!(
            parse_lang_override_from(["--lang".into(), "en".into()]),
            Some("en".to_string())
        );
        assert_eq!(parse_lang_override_from(["--lang=de".into()]), None);
    }
}
