use crate::modules::cpu_manager::{
    ActiveGameProfile, CpuManagerState, CpuTopology, RunningProcessInfo, SmartActivitySnapshot,
    WatchdogStateSnapshot,
};
use crate::modules::diagnostics::{ConflictAppInfo, SystemAuditReport};
use crate::modules::drift_guard::{DriftGuardState, DriftedTweakItem};
use crate::modules::etw_recorder::{EtwRecorderState, StutterRecorderSnapshot};
use crate::modules::gpu_interrupts::{GamingFeaturesStatus, PciDeviceInfo, RegistryActionOutcome};
use crate::modules::memory_timer::{
    AutoPurgeConfig, MemorySnapshot, MemoryTimerState, PurgeMode, TimerResolutionInfo,
};
use crate::modules::nic_tuner::{MmcssStatus, NetworkAdapterInfo};
use crate::modules::power_plan::{
    query_power_source_status, restore_power_baseline, BusPowerStatus, PowerPlanState,
    PowerSourceStatus,
};
use crate::modules::safety_vault::{
    lock_or_recover, AuditLogEntry, AutostartStatus, BackupSnapshot, RevertReport, SafetyStatus,
    SafetyVault, SingleInstanceGuard,
};
use crate::modules::settings::{
    download_and_install_update as download_and_install_update_impl, downsample_dpc_samples,
    resolve_is_english, AppSettings, SessionHistoryState, SessionRecord, SettingsState,
    UpdateCheckResult, UpdateInstallResult, UpdateProgressEvent,
};
use crate::tray::sync_tray_visuals;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::menu::MenuItem;
use tauri::{AppHandle, Emitter, Manager};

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
    #[serde(default)]
    pub protected_games: Vec<String>,
    pub active_profile: String,
    #[serde(default)]
    pub active_game_profile: Option<ActiveGameProfile>,
    #[serde(default)]
    pub on_battery_saver: bool,
    #[serde(default)]
    pub session_stats: SessionStats,
}

impl BoostStatusReport {
    pub fn idle(
        dry_run: bool,
        is_elevated: bool,
        active_profile: String,
        is_en: bool,
        session_stats: SessionStats,
    ) -> Self {
        Self {
            active: false,
            dry_run,
            is_elevated,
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
            active_profile,
            active_game_profile: None,
            on_battery_saver: false,
            session_stats,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InitialAppSnapshot {
    pub safety: SafetyStatus,
    pub settings: AppSettings,
    pub app_version: String,
    pub autostart_status: AutostartStatus,
    pub cached_update: Option<UpdateCheckResult>,
    pub topology: CpuTopology,
    pub watchdog: WatchdogStateSnapshot,
    pub processes: Vec<RunningProcessInfo>,
    pub pci_devices: Vec<PciDeviceInfo>,
    pub nic_adapters: Vec<NetworkAdapterInfo>,
    pub mmcss_status: MmcssStatus,
    pub bus_power_status: BusPowerStatus,
    pub gaming_features: GamingFeaturesStatus,
    pub memory: Option<MemorySnapshot>,
    pub auto_purge: AutoPurgeConfig,
    pub timer: Option<TimerResolutionInfo>,
    pub gaming_mode: bool,
    pub boost_report: BoostStatusReport,
    pub snapshots: Vec<BackupSnapshot>,
    pub logs: Vec<AuditLogEntry>,
    pub system_audit: Option<SystemAuditReport>,
    pub pending_reboot_tweaks: Vec<String>,
    pub session_history: Vec<SessionRecord>,
    pub config_drift: Vec<DriftedTweakItem>,
    pub power_source: PowerSourceStatus,
    pub conflicts: Vec<ConflictAppInfo>,
    pub stutter_recorder: StutterRecorderSnapshot,
}

pub struct AppState {
    pub safety: Arc<SafetyVault>,
    pub cpu: Arc<CpuManagerState>,
    pub memory: Arc<MemoryTimerState>,
    pub power: Arc<PowerPlanState>,
    pub settings: Arc<SettingsState>,
    pub session_history: Arc<SessionHistoryState>,
    pub drift: Arc<DriftGuardState>,
    pub etw: Arc<EtwRecorderState>,
    pub primary_gpu_driver_date_unix: Mutex<Option<i64>>,
    pub lang_override: Option<String>,
    pub boost_transition_lock: Mutex<()>,
    pub gaming_mode_active: Arc<Mutex<bool>>,
    pub boost_started_at_unix: Mutex<Option<i64>>,
    pub boost_started_at_str: Mutex<Option<String>>,
    pub boost_dpc_acc: Mutex<(f64, u64, f32)>, // (sum, count, peak)
    pub boost_dpc_series: Mutex<Vec<f32>>,
    pub power_source: Mutex<PowerSourceStatus>,
    pub manual_toggle_seq: Arc<AtomicU32>,
    pub allow_quit: Arc<AtomicBool>,
    pub single_instance_guard: Mutex<Option<SingleInstanceGuard>>,
    pub hotkey_thread_id: Arc<AtomicU32>,
    pub started_minimized: bool,
    pub initial_show_skipped: AtomicBool,
    pub tray_status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_profile_pc_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_profile_laptop_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_purge_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_show_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_revert_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub tray_quit_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub last_boost_report: Mutex<BoostStatusReport>,
    pub active_game_profile: Mutex<Option<ActiveGameProfile>>,
    pub latest_update: Mutex<Option<UpdateCheckResult>>,
    pub update_in_progress: Arc<AtomicBool>,
    pub pending_reboot_tweaks: Mutex<Vec<String>>,
}

pub fn current_session_stats(state: &AppState) -> SessionStats {
    SessionStats {
        boost_started_at_unix: *lock_or_recover(&state.boost_started_at_unix),
        games_boosted_count: state.cpu.session_boosted_games_count(),
        standby_reclaimed_mb: state.memory.session_reclaimed_mb(),
    }
}

pub fn state_is_english(state: &AppState) -> bool {
    let cfg = state.settings.get();
    resolve_is_english(&cfg.language, state.lang_override.as_deref())
}

pub fn record_pending_reboot(app: &AppHandle, state: &AppState, label: &str) {
    let list = {
        let mut pending = lock_or_recover(&state.pending_reboot_tweaks);
        if !pending.iter().any(|x| x.eq_ignore_ascii_case(label)) {
            pending.push(label.to_string());
        }
        pending.clone()
    };
    let _ = app.emit("pending-reboot-changed", &list);
}

pub fn clear_pending_reboot(app: &AppHandle, state: &AppState) {
    let list = {
        let mut pending = lock_or_recover(&state.pending_reboot_tweaks);
        pending.clear();
        pending.clone()
    };
    let _ = app.emit("pending-reboot-changed", &list);
}

pub fn emit_drift_status(app: &AppHandle, state: &AppState) {
    let list = state.drift.detect_drift();
    let _ = app.emit("config-drift-changed", &list);
}

pub fn remove_pending_reboot_prefix(app: &AppHandle, state: &AppState, prefix: &str) {
    let list = {
        let mut pending = lock_or_recover(&state.pending_reboot_tweaks);
        pending.retain(|x| !x.starts_with(prefix));
        pending.clone()
    };
    let _ = app.emit("pending-reboot-changed", &list);
}

pub fn maybe_track_reboot(
    app: &AppHandle,
    state: &AppState,
    outcome: &RegistryActionOutcome,
    label: &str,
) {
    if !outcome.dry_run && outcome.reboot_required {
        record_pending_reboot(app, state, label);
    }
}

pub fn localize_step_label(key: &str, is_en: bool) -> String {
    match key {
        "timer" => if is_en {
            "System Timer"
        } else {
            "Системный таймер"
        }
        .to_string(),
        "watchdog" => if is_en {
            "CPU & Games"
        } else {
            "CPU и Игры"
        }
        .to_string(),
        "power" => if is_en {
            "Power Plan"
        } else {
            "Схема питания"
        }
        .to_string(),
        "standby" => "Standby RAM".to_string(),
        other => other.to_string(),
    }
}

pub fn build_watchdog_step(
    enabled: bool,
    dry_run: bool,
    smart_detect: bool,
    rules_count: usize,
    activity: &SmartActivitySnapshot,
    is_en: bool,
) -> BoostStepResult {
    let label = localize_step_label("watchdog", is_en);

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
                "{} · offloaded: {}",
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
    } else if !activity.protected_games.is_empty() {
        if is_en {
            format!("Protected: {}", activity.protected_games.join(", "))
        } else {
            format!("Античит: {}", activity.protected_games.join(", "))
        }
    } else if !activity.offloaded_apps.is_empty() {
        if is_en {
            format!("Offloaded: {} · watching", activity.offloaded_apps.len())
        } else {
            format!("Фон: {} · ждёт игру", activity.offloaded_apps.len())
        }
    } else if smart_detect {
        if is_en {
            format!("Auto detect · {} rules", rules_count)
        } else {
            format!("Авто-поиск · {} правил", rules_count)
        }
    } else if rules_count > 0 {
        if is_en {
            format!("Active · {} rules", rules_count)
        } else {
            format!("Активен · {} правил", rules_count)
        }
    } else if is_en {
        "Active · Watching".to_string()
    } else {
        "Активен · Ожидание".to_string()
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

pub fn restore_runtime_os_state(
    memory: &MemoryTimerState,
    cpu: &CpuManagerState,
    power: &PowerPlanState,
    safety: &SafetyVault,
    etw: &EtwRecorderState,
) {
    etw.stop(None);
    memory.release_timer_on_exit();
    cpu.restore_all_modified_processes(safety);
    power.restore_on_exit();
}

pub fn release_runtime_guards(state: &AppState) {
    *lock_or_recover(&state.single_instance_guard) = None;
    state.allow_quit.store(true, Ordering::SeqCst);
    restore_runtime_os_state(
        &state.memory,
        &state.cpu,
        &state.power,
        &state.safety,
        &state.etw,
    );
}

pub fn revert_all_state(app: &AppHandle, state: &AppState) -> Result<RevertReport, String> {
    if *lock_or_recover(&state.gaming_mode_active) {
        apply_gaming_mode_state(app, state, false);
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
        clear_pending_reboot(app, state);
        let _ = app.emit("config-drift-changed", Vec::<DriftedTweakItem>::new());
    }
    Ok(rep)
}

pub fn set_boost_profile_state(app: &AppHandle, state: &AppState, target: &str) {
    let mut cfg = state.settings.get();
    cfg.boost_profile = target.to_string();
    let saved = state.settings.update(cfg).ok();
    let active = *lock_or_recover(&state.gaming_mode_active);
    if active {
        apply_gaming_mode_state(app, state, true);
    } else {
        let is_en = state_is_english(state);
        let mut rep = lock_or_recover(&state.last_boost_report);
        rep.active_profile = target.to_string();
        let snap = rep.clone();
        drop(rep);
        sync_tray_visuals(app, &snap, is_en);
        let _ = app.emit("boost-status-changed", &snap);
    }
    if let Some(ref s) = saved {
        let _ = app.emit("settings-changed", s);
    }
}

pub async fn execute_update_install(
    app: AppHandle,
    download_url: String,
    asset_name: String,
    expected_sha256: Option<String>,
    relaunch_minimized: bool,
    verify_against_cache: bool,
) -> Result<UpdateInstallResult, String> {
    let (is_en, safety, latest_ver, verified_sha, upd_flag) = {
        let state = app.state::<AppState>();
        let is_en = state_is_english(&state);
        let cached = lock_or_recover(&state.latest_update).clone();

        let effective_sha = if verify_against_cache {
            let Some(ref info) = cached else {
                return Err(if is_en {
                    "Update check required before installing an update.".to_string()
                } else {
                    "Перед установкой необходимо проверить обновления.".to_string()
                });
            };
            let url_ok = info.download_url.as_deref() == Some(download_url.as_str());
            let name_ok = info.asset_name.as_deref() == Some(asset_name.as_str());
            let Some(cached_sha) = info.expected_sha256.clone() else {
                return Err(if is_en {
                    "Update blocked: release asset has no verified SHA-256 checksum.".to_string()
                } else {
                    "Обновление отклонено: у релиза отсутствует контрольная сумма SHA-256."
                        .to_string()
                });
            };
            let sha_ok = expected_sha256
                .as_deref()
                .is_none_or(|s| s.trim().eq_ignore_ascii_case(&cached_sha));
            if !url_ok || !name_ok || !sha_ok {
                return Err(if is_en {
                    "Update blocked: requested package does not match verified GitHub release metadata."
                        .to_string()
                } else {
                    "Обновление отклонено: параметры пакета не совпадают с проверенным релизом GitHub."
                        .to_string()
                });
            }
            Some(cached_sha)
        } else {
            expected_sha256
        };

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

        (
            is_en,
            Arc::clone(&state.safety),
            cached.and_then(|u| u.latest_version),
            effective_sha,
            Arc::clone(&state.update_in_progress),
        )
    };

    let app_cb = app.clone();
    let latest_for_cb = latest_ver.clone();
    let worker = tokio::task::spawn_blocking(move || {
        download_and_install_update_impl(
            &download_url,
            &asset_name,
            verified_sha.as_deref(),
            true,
            relaunch_minimized,
            &safety,
            is_en,
            |stage, msg, pct, downloaded, total| {
                let _ = app_cb.emit(
                    "update-status",
                    UpdateProgressEvent {
                        stage: stage.to_string(),
                        message: msg.to_string(),
                        latest_version: latest_for_cb.clone(),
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
                if let Some(st) = app.try_state::<AppState>() {
                    release_runtime_guards(&st);
                }
                schedule_process_exit(app);
            } else {
                upd_flag.store(false, Ordering::SeqCst);
            }
            Ok(res)
        }
        Ok(Err(err)) => {
            upd_flag.store(false, Ordering::SeqCst);
            let _ = app.emit(
                "update-status",
                UpdateProgressEvent {
                    stage: "error".to_string(),
                    message: err.clone(),
                    latest_version: latest_ver,
                    progress_pct: None,
                    downloaded_bytes: None,
                    total_bytes: None,
                },
            );
            Err(err)
        }
        Err(e) => {
            upd_flag.store(false, Ordering::SeqCst);
            Err(format!("Update worker panicked: {e}"))
        }
    }
}

pub fn schedule_process_exit(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(80));
        app.exit(0);
        std::thread::sleep(std::time::Duration::from_millis(1500));
        std::process::exit(0);
    });
}

pub fn compute_effective_timer_ms(
    profile: &str,
    on_battery_saver: bool,
    game_profile: Option<&ActiveGameProfile>,
) -> f64 {
    let base = game_profile
        .and_then(|p| p.timer_ms_override)
        .filter(|v| v.is_finite() && *v >= 0.5 && *v <= 15.625)
        .unwrap_or(if profile == "laptop" || on_battery_saver {
            1.0
        } else {
            0.5
        });
    if on_battery_saver {
        base.max(1.0)
    } else {
        base
    }
}

pub fn apply_gaming_mode_state(
    app: &AppHandle,
    state: &AppState,
    enabled: bool,
) -> BoostStatusReport {
    let _transition_guard = lock_or_recover(&state.boost_transition_lock);
    apply_gaming_mode_state_locked(app, state, enabled)
}

pub fn reapply_if_gaming_mode_active(
    app: &AppHandle,
    state: &AppState,
) -> Option<BoostStatusReport> {
    let _transition_guard = lock_or_recover(&state.boost_transition_lock);
    if !*lock_or_recover(&state.gaming_mode_active) {
        return None;
    }
    Some(apply_gaming_mode_state_locked(app, state, true))
}

fn apply_gaming_mode_state_locked(
    app: &AppHandle,
    state: &AppState,
    enabled: bool,
) -> BoostStatusReport {
    let dry_run = state.safety.is_dry_run();
    let is_elevated = state.safety.is_admin();
    let is_en = state_is_english(state);
    let cfg = state.settings.get();
    let is_laptop = cfg.boost_profile == "laptop";
    let power_source = query_power_source_status();
    *lock_or_recover(&state.power_source) = power_source.clone();
    let on_battery_saver = cfg.auto_battery_saver && power_source.on_battery;

    let active_game_profile = if enabled {
        let rules = state.cpu.get_watchdog_state().rules;
        let procs = state.cpu.list_processes().unwrap_or_default();
        state
            .cpu
            .resolve_active_game_profile_in_list(&procs, &rules)
    } else {
        None
    };
    *lock_or_recover(&state.active_game_profile) = active_game_profile.clone();

    let desired_timer_ms = compute_effective_timer_ms(
        &cfg.boost_profile,
        on_battery_saver,
        active_game_profile.as_ref(),
    );

    let effective_power_boost = if on_battery_saver {
        false
    } else {
        match active_game_profile
            .as_ref()
            .and_then(|p| p.power_plan_override.as_deref())
        {
            Some("high") => true,
            Some("keep") => false,
            _ => !is_laptop && cfg.power_plan_boost,
        }
    };

    let effective_offload = active_game_profile
        .as_ref()
        .and_then(|p| p.offload_background)
        .unwrap_or(cfg.smart_background_offload);

    let prev_enabled = {
        let mut active_guard = lock_or_recover(&state.gaming_mode_active);
        let prev = *active_guard;
        *active_guard = enabled;
        prev
    };

    if enabled && !prev_enabled {
        let now_unix = chrono::Utc::now().timestamp();
        *lock_or_recover(&state.boost_started_at_unix) = Some(now_unix);
        *lock_or_recover(&state.boost_started_at_str) =
            Some(chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
        *lock_or_recover(&state.boost_dpc_acc) = (0.0, 0, 0.0);
        lock_or_recover(&state.boost_dpc_series).clear();
        state.cpu.reset_session_boosted_games();
        state.memory.reset_session_reclaimed_mb();
    } else if !enabled && prev_enabled {
        let started_unix = lock_or_recover(&state.boost_started_at_unix).take();
        let started_str = lock_or_recover(&state.boost_started_at_str).take();
        let (dpc_sum, dpc_cnt, peak_dpc) = {
            let mut acc = lock_or_recover(&state.boost_dpc_acc);
            let snap = *acc;
            *acc = (0.0, 0, 0.0);
            snap
        };
        let dpc_series_raw = {
            let mut s = lock_or_recover(&state.boost_dpc_series);
            let snap = s.clone();
            s.clear();
            snap
        };
        if !dry_run {
            if let Some(su) = started_unix {
                let dur = (chrono::Utc::now().timestamp() - su).max(0) as u64;
                if dur >= 2 {
                    let act = state.cpu.get_smart_activity();
                    let mut games = state.cpu.session_boosted_games_list();
                    for g in act.boosted_games.into_iter().chain(act.protected_games) {
                        if !games.iter().any(|x| x.eq_ignore_ascii_case(&g)) {
                            games.push(g);
                        }
                    }
                    let games_count = games.len().max(state.cpu.session_boosted_games_count());
                    let avg_dpc = if dpc_cnt > 0 {
                        (dpc_sum / (dpc_cnt as f64)) as f32
                    } else {
                        0.0
                    };
                    let rec = SessionRecord {
                        id: format!("sess-{}", chrono::Utc::now().timestamp_millis()),
                        started_at: started_str.unwrap_or_else(|| {
                            chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
                        }),
                        ended_at: chrono::Local::now().format("%H:%M:%S").to_string(),
                        duration_secs: dur,
                        games_boosted: games,
                        games_count,
                        avg_dpc_pct: avg_dpc,
                        peak_dpc_pct: peak_dpc,
                        standby_reclaimed_mb: state.memory.session_reclaimed_mb(),
                        profile: cfg.boost_profile.clone(),
                        dpc_samples: downsample_dpc_samples(&dpc_series_raw, 60),
                        stutter_summary: state.etw.session_summary(),
                    };
                    state.session_history.record(rec);
                    let _ = app.emit("session-history-changed", state.session_history.list());
                }
            }
        }
    }

    state.cpu.set_watchdog_enabled(enabled, &state.safety);

    let timer_reason = if enabled {
        if let Some(ref pg) = active_game_profile {
            format!("Game profile: {} ({:.3} ms)", pg.exe_name, desired_timer_ms)
        } else if is_laptop {
            "Laptop Mode (1.000 ms)".to_string()
        } else {
            "Desktop Boost (0.500 ms)".to_string()
        }
    } else {
        "Gaming Mode deactivated".to_string()
    };

    let timer_res =
        state
            .memory
            .set_timer_resolution(desired_timer_ms, enabled, &timer_reason, &state.safety);

    let timer_label = localize_step_label("timer", is_en);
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
                        format!("Simulated ({:.3} ms)", desired_timer_ms)
                    } else {
                        format!("Симуляция ({:.3} мс)", desired_timer_ms)
                    }
                } else if is_en {
                    format!(
                        "{:.3} ms (OS: {:.3} ms)",
                        info.requested_ms.unwrap_or(desired_timer_ms),
                        info.current_ms
                    )
                } else {
                    format!(
                        "{:.3} мс (ОС: {:.3} мс)",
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
                effective_offload,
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

    if enabled {
        let hint_exe = active_game_profile
            .as_ref()
            .map(|p| p.exe_name.clone())
            .or_else(|| activity.boosted_games.first().cloned())
            .or_else(|| activity.protected_games.first().cloned());
        state.etw.set_active_game_hint(hint_exe);
    }

    let watchdog_step = build_watchdog_step(
        enabled,
        dry_run,
        cfg.smart_game_detect,
        watchdog_rules_count,
        &activity,
        is_en,
    );

    let power_label = localize_step_label("power", is_en);
    let power_step = if enabled {
        if !effective_power_boost {
            let _ = state.power.restore_previous(&state.safety, is_en);
            let reason = if active_game_profile
                .as_ref()
                .and_then(|p| p.power_plan_override.as_deref())
                == Some("keep")
            {
                if is_en {
                    "Game override (OS plan)".to_string()
                } else {
                    "Профиль игры (схема ОС)".to_string()
                }
            } else if on_battery_saver {
                if is_en {
                    "Battery Saver (OS plan)".to_string()
                } else {
                    "От батареи (схема ОС)".to_string()
                }
            } else if is_laptop {
                if is_en {
                    "Laptop (OS plan)".to_string()
                } else {
                    "Ноутбук (схема ОС)".to_string()
                }
            } else if is_en {
                "Disabled in settings".to_string()
            } else {
                "Отключено в настройках".to_string()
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
                if snap.pdh_available
                    && snap.standby_total_mb > purge_cfg.standby_threshold_mb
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
                                format!("Simulated ({} MB)", snap.standby_total_mb)
                            } else {
                                format!("Симуляция ({} МБ)", snap.standby_total_mb)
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
                                    format!("Purged {} MB", res.reclaimed_mb)
                                } else {
                                    format!("Очищено {} МБ", res.reclaimed_mb)
                                },
                            },
                            Err(_) => BoostStepResult {
                                key: "standby".to_string(),
                                label: "Standby RAM".to_string(),
                                applied: false,
                                simulated: false,
                                needs_admin: !is_elevated,
                                detail: if is_en {
                                    "Admin rights required".to_string()
                                } else {
                                    "Нужны права Админа".to_string()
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
                            format!("Free {} MB", snap.free_mb)
                        } else {
                            format!("Свободно {} МБ", snap.free_mb)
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
        protected_games: activity.protected_games,
        active_profile: cfg.boost_profile,
        active_game_profile,
        on_battery_saver,
        session_stats: current_session_stats(state),
    };

    *lock_or_recover(&state.last_boost_report) = report.clone();
    sync_tray_visuals(app, &report, is_en);
    let _ = app.emit("gaming-mode-changed", enabled);
    let _ = app.emit("boost-status-changed", &report);
    report
}

#[cfg(test)]
mod tests {
    use super::compute_effective_timer_ms;
    use crate::modules::cpu_manager::ActiveGameProfile;

    fn profile_with_timer(ms: Option<f64>) -> ActiveGameProfile {
        ActiveGameProfile {
            exe_name: "cs2.exe".to_string(),
            timer_ms_override: ms,
            power_plan_override: None,
            offload_background: None,
        }
    }

    #[test]
    fn compute_effective_timer_ms_respects_profile_override_and_battery_floor() {
        assert!((compute_effective_timer_ms("esports", false, None) - 0.5).abs() < 1e-9);
        assert!((compute_effective_timer_ms("laptop", false, None) - 1.0).abs() < 1e-9);
        assert!((compute_effective_timer_ms("esports", true, None) - 1.0).abs() < 1e-9);

        let fast_override = profile_with_timer(Some(0.5));
        assert!(
            (compute_effective_timer_ms("laptop", false, Some(&fast_override)) - 0.5).abs() < 1e-9
        );
        // Battery saver floors per-game overrides below 1.0 ms back to 1.0 ms.
        assert!(
            (compute_effective_timer_ms("esports", true, Some(&fast_override)) - 1.0).abs() < 1e-9
        );

        let relaxed_override = profile_with_timer(Some(2.0));
        assert!(
            (compute_effective_timer_ms("esports", true, Some(&relaxed_override)) - 2.0).abs()
                < 1e-9
        );

        for invalid in [0.1, 0.0, -1.0, 20.0, f64::NAN, f64::INFINITY] {
            let bad = profile_with_timer(Some(invalid));
            assert!((compute_effective_timer_ms("esports", false, Some(&bad)) - 0.5).abs() < 1e-9);
            assert!((compute_effective_timer_ms("laptop", false, Some(&bad)) - 1.0).abs() < 1e-9);
        }
    }
}
