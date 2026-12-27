use crate::commands::run_and_cache_update_check;
use crate::modules::cpu_manager::enumerate_running_processes;
use crate::modules::power_plan::query_power_source_status;
use crate::modules::safety_vault::{consume_reveal_flag, lock_or_recover};
use crate::modules::settings::{
    download_and_install_update as download_and_install_update_impl, parse_hotkey_combo,
    UpdateProgressEvent,
};
use crate::state::{
    apply_gaming_mode_state, build_watchdog_step, current_session_stats, release_runtime_guards,
    schedule_process_exit, state_is_english, AppState,
};
use crate::tray::reveal_main_window;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

const WM_APEX_RELOAD_HOTKEY: u32 = 0x8001; // WM_APP + 1

pub fn notify_hotkey_reload(state: &AppState) {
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

pub fn spawn_global_hotkey_listener(app: AppHandle) {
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
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Some(st) = app_clone.try_state::<AppState>() {
                            if st.settings.get().global_hotkey_enabled {
                                let next = !*lock_or_recover(&st.gaming_mode_active);
                                st.manual_toggle_seq.fetch_add(1, Ordering::SeqCst);
                                apply_gaming_mode_state(&app_clone, &st, next);
                            }
                        }
                    });
                } else if msg.message == WM_APEX_RELOAD_HOTKEY {
                    let _ = UnregisterHotKey(HWND::default(), 1);
                    let _ = register_current();
                }
            }
            let _ = UnregisterHotKey(HWND::default(), 1);
        }
    });
}

pub fn spawn_background_loops(app: AppHandle, state: &AppState) {
    // 1. Cross-privilege reveal watcher (500ms poll for UIPI-blocked tray wake)
    let app_reveal_flag = app.clone();
    let base_dir_flag = state.safety.base_dir();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_millis(500));
        loop {
            interval.tick().await;
            if consume_reveal_flag(&base_dir_flag) {
                reveal_main_window(&app_reveal_flag);
            }
        }
    });

    // 2. Background Watchdog + Silent Autopilot + Per-Game Profile + Auto-Timer loop (2s single-pass)
    let app_bg = app.clone();
    let cpu_bg = Arc::clone(&state.cpu);
    let mem_bg = Arc::clone(&state.memory);
    let safety_bg = Arc::clone(&state.safety);
    let settings_bg = Arc::clone(&state.settings);
    let gaming_bg = Arc::clone(&state.gaming_mode_active);
    let manual_seq_bg = Arc::clone(&state.manual_toggle_seq);
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
        let mut autopilot_engaged = false;
        let mut game_timer_held = false;
        let mut last_manual_seq = manual_seq_bg.load(Ordering::SeqCst);

        loop {
            interval.tick().await;
            let app_tick = app_bg.clone();
            let cpu_tick = Arc::clone(&cpu_bg);
            let mem_tick = Arc::clone(&mem_bg);
            let safety_tick = Arc::clone(&safety_bg);
            let settings_tick = Arc::clone(&settings_bg);
            let gaming_tick = Arc::clone(&gaming_bg);
            let seq_tick = Arc::clone(&manual_seq_bg);

            let next_flags = tokio::task::spawn_blocking(move || {
                let cfg = settings_tick.get();
                let cur_seq = seq_tick.load(Ordering::SeqCst);
                let manual_changed = cur_seq != last_manual_seq;
                let manual_gaming = *lock_or_recover(&gaming_tick);
                if manual_changed && !manual_gaming {
                    autopilot_engaged = false;
                }
                if !cfg.auto_boost_enabled {
                    autopilot_engaged = false;
                }
                last_manual_seq = cur_seq;

                // Sample backend DPC during active Boost so session history works even while hidden in tray
                if manual_gaming && !safety_tick.is_dry_run() {
                    if let Ok(sample) = cpu_tick.sample_usage() {
                        if let Some(st) = app_tick.try_state::<AppState>() {
                            let mut acc = lock_or_recover(&st.boost_dpc_acc);
                            acc.0 += sample.avg_dpc_pct as f64;
                            acc.1 += 1;
                            acc.2 = acc.2.max(sample.avg_dpc_pct);
                            drop(acc);
                            let mut series = lock_or_recover(&st.boost_dpc_series);
                            if series.len() < 3600 {
                                series.push(sample.avg_dpc_pct);
                            }
                        }
                    }
                }

                // Battery / AC auto-adaptation
                let pwr_now = query_power_source_status();
                let (pwr_changed, battery_toggled) = app_tick
                    .try_state::<AppState>()
                    .map(|st| {
                        let mut prev = lock_or_recover(&st.power_source);
                        let changed = *prev != pwr_now;
                        let toggled = prev.on_battery != pwr_now.on_battery;
                        if changed {
                            *prev = pwr_now.clone();
                        }
                        (changed, toggled)
                    })
                    .unwrap_or((false, false));
                if pwr_changed {
                    let _ = app_tick.emit("power-source-changed", &pwr_now);
                }
                if battery_toggled && manual_gaming && cfg.auto_battery_saver {
                    if let Some(st) = app_tick.try_state::<AppState>() {
                        apply_gaming_mode_state(&app_tick, &st, true);
                    }
                }

                // SINGLE process enumeration per 2s tick
                let rules_snapshot = cpu_tick.get_watchdog_state().rules;
                let procs = enumerate_running_processes(&rules_snapshot).unwrap_or_default();

                if cfg.auto_boost_enabled {
                    if let Some(exe) = cpu_tick.detect_any_running_game_in_list(
                        &procs,
                        &rules_snapshot,
                        cfg.smart_game_detect,
                    ) {
                        if !manual_gaming && !autopilot_engaged {
                            if let Some(st) = app_tick.try_state::<AppState>() {
                                apply_gaming_mode_state(&app_tick, &st, true);
                                autopilot_engaged = true;
                                safety_tick.record_log(
                                    "autopilot",
                                    "Auto-Boost Engaged",
                                    &exe,
                                    safety_tick.is_dry_run(),
                                    true,
                                    format!("Detected game {}, Boost engaged automatically.", exe),
                                );
                            }
                        }
                    } else if autopilot_engaged {
                        if let Some(st) = app_tick.try_state::<AppState>() {
                            apply_gaming_mode_state(&app_tick, &st, false);
                            autopilot_engaged = false;
                            safety_tick.record_log(
                                "autopilot",
                                "Auto-Boost Reverted",
                                "Watchdog",
                                safety_tick.is_dry_run(),
                                true,
                                "Game exited; reverted Boost to idle.".to_string(),
                            );
                        }
                    }
                }

                let current_gaming = *lock_or_recover(&gaming_tick);
                if current_gaming && !safety_tick.is_dry_run() {
                    let active_profile_now =
                        cpu_tick.resolve_active_game_profile_in_list(&procs, &rules_snapshot);
                    let profile_changed = app_tick
                        .try_state::<AppState>()
                        .map(|st| *lock_or_recover(&st.active_game_profile) != active_profile_now)
                        .unwrap_or(false);
                    if profile_changed {
                        if let Some(st) = app_tick.try_state::<AppState>() {
                            apply_gaming_mode_state(&app_tick, &st, true);
                        }
                    } else {
                        let effective_offload = active_profile_now
                            .as_ref()
                            .and_then(|p| p.offload_background)
                            .unwrap_or(cfg.smart_background_offload);
                        let activity = cpu_tick.tick_smart_boost_with_list(
                            &procs,
                            &rules_snapshot,
                            cfg.smart_game_detect,
                            effective_offload,
                            &cfg.offload_exclusions,
                            cfg.streamer_mode,
                            &safety_tick,
                        );
                        if let Some(st) = app_tick.try_state::<AppState>() {
                            let new_stats = current_session_stats(&st);
                            let mut rep = lock_or_recover(&st.last_boost_report);
                            if rep.boosted_games != activity.boosted_games
                                || rep.offloaded_apps != activity.offloaded_apps
                                || rep.protected_games != activity.protected_games
                                || rep.session_stats.games_boosted_count
                                    != new_stats.games_boosted_count
                                || rep.session_stats.standby_reclaimed_mb
                                    != new_stats.standby_reclaimed_mb
                            {
                                let rules_cnt = rules_snapshot.iter().filter(|r| r.enabled).count();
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
                                rep.protected_games = activity.protected_games;
                                rep.session_stats = new_stats;
                                let snapshot_rep = rep.clone();
                                drop(rep);
                                let _ = app_tick.emit("boost-status-changed", &snapshot_rep);
                            }
                        }
                    }
                } else {
                    let active_game =
                        cpu_tick.tick_watchdog_with_list(&procs, &rules_snapshot, &safety_tick);
                    if mem_tick.is_auto_during_watched_games() {
                        let timer_ms = if cfg.boost_profile == "laptop" {
                            1.0
                        } else {
                            0.5
                        };
                        if let Some(exe) = active_game {
                            if !game_timer_held {
                                let _ = mem_tick.set_timer_resolution(
                                    timer_ms,
                                    true,
                                    &format!("Watched game: {}", exe),
                                    &safety_tick,
                                );
                                game_timer_held = true;
                            }
                        } else if game_timer_held {
                            if !current_gaming {
                                let _ = mem_tick.set_timer_resolution(
                                    timer_ms,
                                    false,
                                    "Watched game exited",
                                    &safety_tick,
                                );
                            }
                            game_timer_held = false;
                        }
                    }
                }

                (autopilot_engaged, game_timer_held, last_manual_seq)
            })
            .await;

            if let Ok((ap, gt, seq)) = next_flags {
                autopilot_engaged = ap;
                game_timer_held = gt;
                last_manual_seq = seq;
            }
        }
    });

    // 3. Global hotkey listener
    spawn_global_hotkey_listener(app.clone());

    // 4. Background Smart Memory Auto-Purge Guard (5s poll)
    let mem_purge_bg = Arc::clone(&state.memory);
    let safety_purge_bg = Arc::clone(&state.safety);
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
        loop {
            interval.tick().await;
            let mem = Arc::clone(&mem_purge_bg);
            let saf = Arc::clone(&safety_purge_bg);
            let _ = tokio::task::spawn_blocking(move || mem.tick_auto_purge(&saf)).await;
        }
    });

    // 5. Periodic Config Drift Guardian check (every 15 minutes when idle)
    let app_drift = app.clone();
    let drift_bg = Arc::clone(&state.drift);
    let safety_drift = Arc::clone(&state.safety);
    let gaming_drift = Arc::clone(&state.gaming_mode_active);
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(15 * 60));
        let mut last_ids: Vec<String> = Vec::new();
        loop {
            interval.tick().await;
            if *lock_or_recover(&gaming_drift) {
                continue;
            }
            let drift_c = Arc::clone(&drift_bg);
            let saf_c = Arc::clone(&safety_drift);
            let app_c = app_drift.clone();
            let prev = last_ids.clone();
            if let Ok(next_ids) = tokio::task::spawn_blocking(move || {
                let items = drift_c.detect_drift();
                let mut ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
                ids.sort();
                if ids != prev {
                    if !ids.is_empty() {
                        saf_c.record_log(
                            "drift",
                            "Config Drift Detected",
                            "desired_tweaks.json",
                            saf_c.is_dry_run(),
                            true,
                            format!(
                                "Detected {} drifted optimization(s): {}",
                                ids.len(),
                                ids.join(", ")
                            ),
                        );
                    }
                    let _ = app_c.emit("config-drift-changed", &items);
                }
                ids
            })
            .await
            {
                last_ids = next_ids;
            }
        }
    });

    // 6. Background Auto-Check & Auto-Update Loop (6s after startup, then every 6h)
    let app_upd = app;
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
            let res =
                run_and_cache_update_check(&app_upd, env!("CARGO_PKG_VERSION").to_string(), is_en)
                    .await;

            if !(res.update_available && cfg.auto_install_updates && !safety_upd.is_dry_run()) {
                continue;
            }
            let (Some(dl_url), Some(asset_name), Some(sha)) = (
                res.download_url.clone(),
                res.asset_name.clone(),
                res.expected_sha256.clone(),
            ) else {
                continue;
            };

            let mut deferred_notified = false;
            loop {
                let cur_cfg = settings_upd.get();
                if !cur_cfg.auto_install_updates || safety_upd.is_dry_run() {
                    break;
                }
                let in_boost = *lock_or_recover(&gaming_upd);
                let cpu_chk = Arc::clone(&cpu_upd);
                let smart_flag = cur_cfg.smart_game_detect;
                let game_running = tokio::task::spawn_blocking(move || {
                    cpu_chk.detect_any_running_game(smart_flag).is_some()
                })
                .await
                .unwrap_or(false);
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
                                "Обновление готово — установится после выхода из игры".to_string()
                            },
                            latest_version: res.latest_version.clone(),
                            progress_pct: None,
                            downloaded_bytes: None,
                            total_bytes: None,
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
                            progress_pct: None,
                            downloaded_bytes: None,
                            total_bytes: None,
                        },
                    );
                }
                _ => {
                    upd_flag.store(false, Ordering::SeqCst);
                }
            }
        }
    });
}
