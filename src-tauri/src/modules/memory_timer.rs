use crate::modules::safety_vault::{
    lock_or_recover, read_registry_value_raw, write_json_atomic, RegistryHive, RegistryValueData,
    SafetyVault,
};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::ffi::c_void;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_NOT_ALL_ASSIGNED, HANDLE, LUID};
use windows::Win32::Security::{
    AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
    SE_PROF_SINGLE_PROCESS_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterValue,
    PdhOpenQueryW, PDH_FMT_COUNTERVALUE, PDH_FMT_LARGE,
};
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

#[link(name = "ntdll")]
extern "system" {
    fn NtSetSystemInformation(
        system_information_class: u32,
        system_information: *const c_void,
        system_information_length: u32,
    ) -> i32;

    fn NtQueryTimerResolution(
        minimum_resolution: *mut u32,
        maximum_resolution: *mut u32,
        current_resolution: *mut u32,
    ) -> i32;

    fn NtSetTimerResolution(
        desired_resolution: u32,
        set_resolution: u8,
        current_resolution: *mut u32,
    ) -> i32;
}

const SYSTEM_MEMORY_LIST_INFORMATION: u32 = 80;
const PDH_RETRY_COOLDOWN_SECS: u64 = 30;
pub const KERNEL_SESSION_SUBKEY: &str =
    "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\kernel";

pub fn nt_query_timer_resolution() -> Result<(u32, u32, u32), i32> {
    let mut min_100ns = 0u32;
    let mut max_100ns = 0u32;
    let mut cur_100ns = 0u32;
    let status = unsafe { NtQueryTimerResolution(&mut min_100ns, &mut max_100ns, &mut cur_100ns) };
    if status < 0 {
        Err(status)
    } else {
        Ok((min_100ns, max_100ns, cur_100ns))
    }
}

pub fn nt_set_timer_resolution(desired_100ns: u32, enable: bool) -> Result<u32, i32> {
    let mut actual_100ns = 0u32;
    let status = unsafe {
        NtSetTimerResolution(desired_100ns, if enable { 1 } else { 0 }, &mut actual_100ns)
    };
    if status < 0 {
        Err(status)
    } else {
        Ok(actual_100ns)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PurgeMode {
    StandbyList,
    LowPriorityStandby,
    WorkingSets,
}

impl PurgeMode {
    fn nt_command(self) -> u32 {
        match self {
            Self::WorkingSets => 2,
            Self::StandbyList => 4,
            Self::LowPriorityStandby => 5,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::StandbyList => "Purge Standby List (cmd=4)",
            Self::LowPriorityStandby => "Purge Low-Priority Standby List (cmd=5)",
            Self::WorkingSets => "Empty Working Sets (cmd=2)",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemorySnapshot {
    pub total_mb: u64,
    pub in_use_mb: u64,
    pub available_mb: u64,
    pub standby_core_mb: u64,
    pub standby_normal_mb: u64,
    pub standby_reserve_mb: u64,
    pub standby_total_mb: u64,
    pub modified_mb: u64,
    pub free_mb: u64,
    pub memory_load_pct: u32,
    pub pagefile_total_mb: u64,
    pub pagefile_used_mb: u64,
    pub timestamp: String,
    #[serde(default = "default_true")]
    pub pdh_available: bool,
}

pub(crate) fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PurgeResult {
    pub dry_run: bool,
    pub mode: PurgeMode,
    pub standby_before_mb: u64,
    pub standby_after_mb: u64,
    pub free_before_mb: u64,
    pub free_after_mb: u64,
    pub reclaimed_mb: i64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoPurgeConfig {
    pub enabled: bool,
    pub standby_threshold_mb: u64,
    pub free_threshold_mb: u64,
    pub cooldown_secs: u64,
    #[serde(default = "default_true")]
    pub auto_during_watched_games: bool,
}

impl Default for AutoPurgeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            standby_threshold_mb: 4096,
            free_threshold_mb: 1024,
            cooldown_secs: 60,
            auto_during_watched_games: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimerResolutionInfo {
    pub min_ms: f64,
    pub max_ms: f64,
    pub current_ms: f64,
    pub requested_ms: Option<f64>,
    pub active_by_apexcore: bool,
    pub active_reason: String,
    pub auto_during_watched_games: bool,
    pub global_timer_requests_enabled: Option<bool>,
}

struct PdhMemoryQuery {
    query: isize,
    standby_core: isize,
    standby_normal: isize,
    standby_reserve: isize,
    modified: isize,
    free_and_zero: isize,
}

// PDH handles are process-global Win32 handles synchronized behind a Mutex.
unsafe impl Send for PdhMemoryQuery {}

impl PdhMemoryQuery {
    fn new() -> Option<Self> {
        unsafe {
            let mut query = 0isize;
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut query) != 0 {
                return None;
            }

            let add = |path: PCWSTR| -> Option<isize> {
                let mut h = 0isize;
                if PdhAddEnglishCounterW(query, path, 0, &mut h) == 0 {
                    Some(h)
                } else {
                    None
                }
            };

            let standby_core = add(w!("\\Memory\\Standby Cache Core Bytes"));
            let standby_normal = add(w!("\\Memory\\Standby Cache Normal Priority Bytes"));
            let standby_reserve = add(w!("\\Memory\\Standby Cache Reserve Bytes"));
            let modified = add(w!("\\Memory\\Modified Page List Bytes"));
            let free_and_zero = add(w!("\\Memory\\Free & Zero Page List Bytes"));

            if let (Some(sc), Some(sn), Some(sr), Some(md), Some(fz)) = (
                standby_core,
                standby_normal,
                standby_reserve,
                modified,
                free_and_zero,
            ) {
                let _ = PdhCollectQueryData(query);
                Some(Self {
                    query,
                    standby_core: sc,
                    standby_normal: sn,
                    standby_reserve: sr,
                    modified: md,
                    free_and_zero: fz,
                })
            } else {
                let _ = PdhCloseQuery(query);
                None
            }
        }
    }

    fn read_mb(&self) -> Option<(u64, u64, u64, u64, u64)> {
        unsafe {
            if PdhCollectQueryData(self.query) != 0 {
                return None;
            }

            let read_counter_mb = |counter: isize| -> u64 {
                let mut val = PDH_FMT_COUNTERVALUE::default();
                if PdhGetFormattedCounterValue(counter, PDH_FMT_LARGE, None, &mut val) == 0 {
                    let bytes = val.Anonymous.largeValue.max(0) as u64;
                    bytes / (1024 * 1024)
                } else {
                    0
                }
            };

            Some((
                read_counter_mb(self.standby_core),
                read_counter_mb(self.standby_normal),
                read_counter_mb(self.standby_reserve),
                read_counter_mb(self.modified),
                read_counter_mb(self.free_and_zero),
            ))
        }
    }
}

impl Drop for PdhMemoryQuery {
    fn drop(&mut self) {
        unsafe {
            let _ = PdhCloseQuery(self.query);
        }
    }
}

struct TimerHoldState {
    os_active: bool,
    os_requested_100ns: Option<u32>,
    sim_active: bool,
    sim_requested_100ns: Option<u32>,
    reason: String,
    auto_during_watched_games: bool,
}

pub struct MemoryTimerState {
    pdh: Mutex<Option<PdhMemoryQuery>>,
    pdh_last_retry: Mutex<Option<Instant>>,
    config_path: PathBuf,
    auto_purge: Mutex<AutoPurgeConfig>,
    last_auto_purge: Mutex<Option<Instant>>,
    timer_op_lock: Mutex<()>,
    timer_hold: Mutex<TimerHoldState>,
    session_reclaimed_mb: AtomicU64,
}

impl MemoryTimerState {
    pub fn new(base_dir: PathBuf) -> Self {
        let config_path = base_dir.join("memory_timer_config.json");
        let auto_purge: AutoPurgeConfig = fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let initial_auto_timer = auto_purge.auto_during_watched_games;
        let initial_pdh = PdhMemoryQuery::new();
        let initial_retry = if initial_pdh.is_none() {
            Some(Instant::now())
        } else {
            None
        };
        Self {
            pdh: Mutex::new(initial_pdh),
            pdh_last_retry: Mutex::new(initial_retry),
            config_path,
            auto_purge: Mutex::new(auto_purge),
            last_auto_purge: Mutex::new(None),
            timer_op_lock: Mutex::new(()),
            timer_hold: Mutex::new(TimerHoldState {
                os_active: false,
                os_requested_100ns: None,
                sim_active: false,
                sim_requested_100ns: None,
                reason: "Default OS quantum".into(),
                auto_during_watched_games: initial_auto_timer,
            }),
            session_reclaimed_mb: AtomicU64::new(0),
        }
    }

    pub fn session_reclaimed_mb(&self) -> u64 {
        self.session_reclaimed_mb.load(Ordering::Relaxed)
    }

    pub fn reset_session_reclaimed_mb(&self) {
        self.session_reclaimed_mb.store(0, Ordering::Relaxed);
    }

    pub fn current_hold_100ns(&self) -> Option<u32> {
        let hold = lock_or_recover(&self.timer_hold);
        if hold.os_active {
            hold.os_requested_100ns
        } else {
            None
        }
    }

    pub fn clear_simulated_hold(&self) {
        let mut hold = lock_or_recover(&self.timer_hold);
        if hold.sim_active {
            hold.sim_active = false;
            hold.sim_requested_100ns = None;
            if !hold.os_active {
                hold.reason = "Default OS quantum".into();
            }
        }
    }

    pub fn sample_memory(&self) -> Result<MemorySnapshot, String> {
        let mut mem = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        unsafe {
            GlobalMemoryStatusEx(&mut mem)
                .map_err(|e| format!("GlobalMemoryStatusEx failed: {e}"))?;
        }

        let total_mb = mem.ullTotalPhys / (1024 * 1024);
        let available_mb = mem.ullAvailPhys / (1024 * 1024);
        let in_use_mb = total_mb.saturating_sub(available_mb);
        let pagefile_total_mb = mem.ullTotalPageFile / (1024 * 1024);
        let pagefile_avail_mb = mem.ullAvailPageFile / (1024 * 1024);
        let pagefile_used_mb = pagefile_total_mb.saturating_sub(pagefile_avail_mb);

        let pdh_reading = {
            let mut pdh_guard = lock_or_recover(&self.pdh);
            if pdh_guard.is_none() {
                let should_retry = {
                    let mut last = lock_or_recover(&self.pdh_last_retry);
                    let due = last
                        .map(|t| t.elapsed() >= Duration::from_secs(PDH_RETRY_COOLDOWN_SECS))
                        .unwrap_or(true);
                    if due {
                        *last = Some(Instant::now());
                    }
                    due
                };
                if should_retry {
                    *pdh_guard = PdhMemoryQuery::new();
                }
            }
            pdh_guard.as_ref().and_then(|q| q.read_mb())
        };

        let (
            standby_core_mb,
            standby_normal_mb,
            standby_reserve_mb,
            modified_mb,
            free_mb,
            pdh_available,
        ) = match pdh_reading {
            Some((sc, sn, sr, md, fz)) => (sc, sn, sr, md, fz, true),
            // Safe fallback when PDH counters are broken: report free=available and pdh_available=false
            // so Smart Auto-Purge never enters an infinite purge loop.
            None => (0, 0, 0, 0, available_mb, false),
        };

        let standby_total_mb = standby_core_mb + standby_normal_mb + standby_reserve_mb;

        Ok(MemorySnapshot {
            total_mb,
            in_use_mb,
            available_mb,
            standby_core_mb,
            standby_normal_mb,
            standby_reserve_mb,
            standby_total_mb,
            modified_mb,
            free_mb,
            memory_load_pct: mem.dwMemoryLoad,
            pagefile_total_mb,
            pagefile_used_mb,
            timestamp: Local::now().format("%H:%M:%S").to_string(),
            pdh_available,
        })
    }

    pub fn get_auto_purge_config(&self) -> AutoPurgeConfig {
        lock_or_recover(&self.auto_purge).clone()
    }

    pub fn set_auto_purge_config(
        &self,
        mut cfg: AutoPurgeConfig,
        safety: &SafetyVault,
    ) -> Result<AutoPurgeConfig, String> {
        cfg.standby_threshold_mb = cfg.standby_threshold_mb.max(256);
        cfg.free_threshold_mb = cfg.free_threshold_mb.max(128);
        cfg.cooldown_secs = cfg.cooldown_secs.max(10);

        if safety.is_dry_run() {
            safety.record_log(
                "memory",
                "Updated Smart Auto-Purge Guard (Dry-Run)",
                "AutoPurgeConfig",
                true,
                true,
                format!(
                    "[SIMULATED] enabled={}, Standby > {} MB AND Free < {} MB (cooldown {}s)",
                    cfg.enabled, cfg.standby_threshold_mb, cfg.free_threshold_mb, cfg.cooldown_secs
                ),
            );
            return Ok(self.get_auto_purge_config());
        }

        self.persist_auto_purge_locked(&cfg)?;
        *lock_or_recover(&self.auto_purge) = cfg.clone();
        lock_or_recover(&self.timer_hold).auto_during_watched_games = cfg.auto_during_watched_games;

        safety.record_log(
            "memory",
            "Updated Smart Auto-Purge Guard",
            "AutoPurgeConfig",
            false,
            true,
            format!(
                "enabled={}, Standby > {} MB AND Free < {} MB (cooldown {}s)",
                cfg.enabled, cfg.standby_threshold_mb, cfg.free_threshold_mb, cfg.cooldown_secs
            ),
        );
        Ok(cfg)
    }

    fn persist_auto_purge_locked(&self, cfg: &AutoPurgeConfig) -> Result<(), String> {
        let json = serde_json::to_string_pretty(cfg)
            .map_err(|e| format!("Failed to serialize AutoPurgeConfig: {e}"))?;
        write_json_atomic(&self.config_path, json.as_bytes())
            .map_err(|e| format!("Failed to write memory_timer_config.json: {e}"))
    }

    pub fn purge_memory(
        &self,
        mode: PurgeMode,
        safety: &SafetyVault,
    ) -> Result<PurgeResult, String> {
        let before = self.sample_memory()?;
        let dry_run = safety.is_dry_run();
        let api_label = format!(
            "ntdll.dll!NtSetSystemInformation(SystemMemoryListInformation=80, {})",
            mode.label()
        );

        if dry_run {
            let msg = format!(
                "[SIMULATED] Would acquire SeProfileSingleProcessPrivilege and execute {} (current Standby={} MB, Free={} MB)",
                mode.label(),
                before.standby_total_mb,
                before.free_mb
            );
            safety.record_log("memory", mode.label(), &api_label, true, true, msg.clone());
            return Ok(PurgeResult {
                dry_run: true,
                mode,
                standby_before_mb: before.standby_total_mb,
                standby_after_mb: before.standby_total_mb,
                free_before_mb: before.free_mb,
                free_after_mb: before.free_mb,
                reclaimed_mb: 0,
                message: msg,
            });
        }

        enable_profile_single_process_privilege()?;

        let cmd = mode.nt_command();
        let status = unsafe {
            NtSetSystemInformation(
                SYSTEM_MEMORY_LIST_INFORMATION,
                &cmd as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            )
        };
        if status < 0 {
            let err = format!(
                "NtSetSystemInformation failed with NTSTATUS(0x{:08X}). Administrator rights required.",
                status as u32
            );
            safety.record_log(
                "memory",
                mode.label(),
                &api_label,
                false,
                false,
                err.clone(),
            );
            return Err(err);
        }

        let after = self.sample_memory().unwrap_or_else(|_| before.clone());
        let reclaimed_mb = before.standby_total_mb as i64 - after.standby_total_mb as i64;
        if reclaimed_mb > 0 {
            self.session_reclaimed_mb
                .fetch_add(reclaimed_mb as u64, Ordering::Relaxed);
        }
        let msg = format!(
            "Executed {}: Standby {} MB -> {} MB (reclaimed {} MB), Free {} MB -> {} MB",
            mode.label(),
            before.standby_total_mb,
            after.standby_total_mb,
            reclaimed_mb,
            before.free_mb,
            after.free_mb
        );
        safety.record_log("memory", mode.label(), &api_label, false, true, msg.clone());

        Ok(PurgeResult {
            dry_run: false,
            mode,
            standby_before_mb: before.standby_total_mb,
            standby_after_mb: after.standby_total_mb,
            free_before_mb: before.free_mb,
            free_after_mb: after.free_mb,
            reclaimed_mb,
            message: msg,
        })
    }

    pub fn tick_auto_purge(&self, safety: &SafetyVault) {
        let cfg = self.get_auto_purge_config();
        if !cfg.enabled {
            return;
        }
        if !safety.is_admin() && !safety.is_dry_run() {
            return;
        }
        {
            let last = lock_or_recover(&self.last_auto_purge);
            if let Some(prev) = *last {
                if prev.elapsed() < Duration::from_secs(cfg.cooldown_secs) {
                    return;
                }
            }
        }
        let Ok(snap) = self.sample_memory() else {
            return;
        };
        if !snap.pdh_available {
            return;
        }
        if should_trigger_auto_purge(&cfg, snap.standby_total_mb, snap.free_mb) {
            // Update cooldown even on error so failures never spam audit logs every 5 seconds.
            *lock_or_recover(&self.last_auto_purge) = Some(Instant::now());
            let _ = self.purge_memory(PurgeMode::StandbyList, safety);
        }
    }

    pub fn query_timer_resolution(&self) -> Result<TimerResolutionInfo, String> {
        let (min_100ns, max_100ns, cur_100ns) = nt_query_timer_resolution().map_err(|status| {
            format!(
                "NtQueryTimerResolution failed: NTSTATUS(0x{:08X})",
                status as u32
            )
        })?;

        let global_req = match read_registry_value_raw(
            RegistryHive::Hklm,
            KERNEL_SESSION_SUBKEY,
            "GlobalTimerResolutionRequests",
        ) {
            Ok(Some(RegistryValueData::Dword(v))) => Some(v != 0),
            _ => None,
        };

        let hold = lock_or_recover(&self.timer_hold);
        let active_any = hold.os_active || hold.sim_active;
        let requested_any = if hold.os_active {
            hold.os_requested_100ns
        } else if hold.sim_active {
            hold.sim_requested_100ns
        } else {
            None
        };

        Ok(TimerResolutionInfo {
            min_ms: (min_100ns as f64) / 10_000.0,
            max_ms: (max_100ns as f64) / 10_000.0,
            current_ms: (cur_100ns as f64) / 10_000.0,
            requested_ms: requested_any.map(|v| (v as f64) / 10_000.0),
            active_by_apexcore: active_any,
            active_reason: hold.reason.clone(),
            auto_during_watched_games: hold.auto_during_watched_games,
            global_timer_requests_enabled: global_req,
        })
    }

    pub fn set_auto_during_watched_games(&self, enabled: bool) -> TimerResolutionInfo {
        {
            let mut hold = lock_or_recover(&self.timer_hold);
            hold.auto_during_watched_games = enabled;
        }
        {
            let mut cfg = lock_or_recover(&self.auto_purge);
            cfg.auto_during_watched_games = enabled;
            let _ = self.persist_auto_purge_locked(&cfg);
        }
        self.query_timer_resolution()
            .unwrap_or(TimerResolutionInfo {
                min_ms: 15.625,
                max_ms: 0.5,
                current_ms: 15.625,
                requested_ms: None,
                active_by_apexcore: false,
                active_reason: "Default OS quantum".into(),
                auto_during_watched_games: enabled,
                global_timer_requests_enabled: None,
            })
    }

    pub fn is_auto_during_watched_games(&self) -> bool {
        lock_or_recover(&self.timer_hold).auto_during_watched_games
    }

    pub fn set_timer_resolution(
        &self,
        desired_ms: f64,
        enable: bool,
        reason: &str,
        safety: &SafetyVault,
    ) -> Result<TimerResolutionInfo, String> {
        if !desired_ms.is_finite() || desired_ms <= 0.0 {
            return Err(format!(
                "Invalid desired timer resolution: {desired_ms} ms (must be finite and > 0)."
            ));
        }

        let _op_guard = lock_or_recover(&self.timer_op_lock);
        let info = self.query_timer_resolution()?;
        let clamped_ms =
            desired_ms.clamp(info.max_ms.min(info.min_ms), info.max_ms.max(info.min_ms));
        let desired_100ns = (clamped_ms * 10_000.0).round() as u32;

        let dry_run = safety.is_dry_run();
        let api_label = format!(
            "ntdll.dll!NtSetTimerResolution({} [100ns], set={})",
            desired_100ns,
            if enable { 1 } else { 0 }
        );

        if dry_run {
            {
                let mut hold = lock_or_recover(&self.timer_hold);
                hold.sim_active = enable;
                hold.sim_requested_100ns = if enable { Some(desired_100ns) } else { None };
                if !hold.os_active {
                    hold.reason = if enable {
                        format!("[Simulated] {}", reason)
                    } else {
                        "Default OS quantum".into()
                    };
                }
            }
            safety.record_log(
                "memory",
                if enable {
                    "Acquire Timer Resolution (Dry-Run)"
                } else {
                    "Release Timer Resolution (Dry-Run)"
                },
                &api_label,
                true,
                true,
                format!(
                    "[SIMULATED] {:.3} ms timer resolution ({})",
                    clamped_ms, reason
                ),
            );
            return self.query_timer_resolution();
        }

        const STATUS_TIMER_RESOLUTION_NOT_SET: i32 = 0xC000_0245u32 as i32;
        let (was_os_active, active_os_100ns) = {
            let hold = lock_or_recover(&self.timer_hold);
            (hold.os_active, hold.os_requested_100ns)
        };
        let effective_100ns = if enable {
            desired_100ns
        } else {
            active_os_100ns.unwrap_or(desired_100ns)
        };
        let live_api_label = format!(
            "ntdll.dll!NtSetTimerResolution({} [100ns], set={})",
            effective_100ns,
            if enable { 1 } else { 0 }
        );

        let actual_100ns = match nt_set_timer_resolution(effective_100ns, enable) {
            Ok(v) => v,
            Err(status)
                if !enable && !was_os_active && status == STATUS_TIMER_RESOLUTION_NOT_SET =>
            {
                (info.current_ms * 10_000.0).round() as u32
            }
            Err(status) => {
                let err = format!(
                    "NtSetTimerResolution failed: NTSTATUS(0x{:08X})",
                    status as u32
                );
                safety.record_log(
                    "memory",
                    "Set Timer Resolution",
                    &live_api_label,
                    false,
                    false,
                    err.clone(),
                );
                return Err(err);
            }
        };

        {
            let mut hold = lock_or_recover(&self.timer_hold);
            hold.os_active = enable;
            hold.os_requested_100ns = if enable { Some(desired_100ns) } else { None };
            hold.sim_active = false;
            hold.sim_requested_100ns = None;
            hold.reason = if enable {
                reason.to_string()
            } else {
                "Default OS quantum".into()
            };
        }

        safety.record_log(
            "memory",
            if enable {
                "Acquire High-Precision Timer"
            } else {
                "Release High-Precision Timer"
            },
            &live_api_label,
            false,
            true,
            format!(
                "Actual OS timer resolution: {:.3} ms ({})",
                (actual_100ns as f64) / 10_000.0,
                reason
            ),
        );

        self.query_timer_resolution()
    }

    /// Cleanly releases any active real OS `NtSetTimerResolution` hold when the application exits,
    /// enters Dry-Run mode, or when Gaming Mode / Watchdog game triggers deactivate.
    pub fn release_timer_on_exit(&self) {
        let _op_guard = lock_or_recover(&self.timer_op_lock);
        let requested = {
            let mut hold = lock_or_recover(&self.timer_hold);
            hold.sim_active = false;
            hold.sim_requested_100ns = None;
            if !hold.os_active {
                hold.reason = "Default OS quantum".into();
                return;
            }
            hold.os_active = false;
            hold.reason = "Released on exit".into();
            hold.os_requested_100ns.take().unwrap_or(5000)
        };

        let _ = nt_set_timer_resolution(requested, false);
    }

    pub fn toggle_global_timer_requests(
        &self,
        enable: bool,
        safety: &SafetyVault,
    ) -> Result<bool, String> {
        let val = if enable { 1u32 } else { 0u32 };
        safety.write_registry_guarded(
            "memory",
            if enable {
                "Enable GlobalTimerResolutionRequests"
            } else {
                "Disable GlobalTimerResolutionRequests"
            },
            RegistryHive::Hklm,
            KERNEL_SESSION_SUBKEY,
            "GlobalTimerResolutionRequests",
            RegistryValueData::Dword(val),
            "Windows 11 GlobalTimerResolutionRequests kernel setting",
        )
    }
}

pub fn should_trigger_auto_purge(cfg: &AutoPurgeConfig, standby_mb: u64, free_mb: u64) -> bool {
    cfg.enabled && standby_mb > cfg.standby_threshold_mb && free_mb < cfg.free_threshold_mb
}

fn enable_profile_single_process_privilege() -> Result<(), String> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        )
        .map_err(|e| format!("OpenProcessToken failed: {e}"))?;

        let mut luid = LUID::default();
        if let Err(e) =
            LookupPrivilegeValueW(PCWSTR::null(), SE_PROF_SINGLE_PROCESS_NAME, &mut luid)
        {
            let _ = CloseHandle(token);
            return Err(format!("LookupPrivilegeValueW failed: {e}"));
        }

        let tp = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };

        let adj = AdjustTokenPrivileges(token, false, Some(&tp), 0, None, None);
        let last_err = GetLastError();
        let _ = CloseHandle(token);

        if let Err(e) = adj {
            return Err(format!("AdjustTokenPrivileges failed: {e}"));
        }
        if last_err == ERROR_NOT_ALL_ASSIGNED {
            return Err(
                "SeProfileSingleProcessPrivilege not assigned — Administrator elevation is required."
                    .into(),
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_memory_counters_and_timer_resolution_query() {
        let state = MemoryTimerState::new(std::env::temp_dir().join("apexcore_mem_test"));
        std::thread::sleep(Duration::from_millis(80));
        let snap = state.sample_memory().expect("sample_memory should succeed");
        println!(
            "RAM: Total={} MB | InUse={} MB ({}%) | Standby={} MB (Core={}, Normal={}, Reserve={}) | Modified={} MB | Free={} MB",
            snap.total_mb,
            snap.in_use_mb,
            snap.memory_load_pct,
            snap.standby_total_mb,
            snap.standby_core_mb,
            snap.standby_normal_mb,
            snap.standby_reserve_mb,
            snap.modified_mb,
            snap.free_mb
        );
        assert!(snap.total_mb > 1024);

        let timer = state
            .query_timer_resolution()
            .expect("query_timer_resolution should succeed");
        println!(
            "Timer Resolution: Min={:.3} ms | Max={:.3} ms | Current={:.3} ms | GlobalTimerRequests={:?}",
            timer.min_ms,
            timer.max_ms,
            timer.current_ms,
            timer.global_timer_requests_enabled
        );
        assert!(timer.min_ms >= timer.max_ms);
        assert!(timer.current_ms > 0.0);
    }

    #[test]
    fn smart_auto_purge_guard_requires_both_conditions() {
        let mut cfg = AutoPurgeConfig {
            enabled: false,
            standby_threshold_mb: 4096,
            free_threshold_mb: 1024,
            cooldown_secs: 60,
            auto_during_watched_games: true,
        };
        // Disabled -> never triggers
        assert!(!should_trigger_auto_purge(&cfg, 8192, 256));

        cfg.enabled = true;
        // High standby + plenty of free RAM -> false
        assert!(!should_trigger_auto_purge(&cfg, 8192, 2048));
        // Low standby + low free RAM -> false
        assert!(!should_trigger_auto_purge(&cfg, 2048, 256));
        // High standby AND low free RAM -> true
        assert!(should_trigger_auto_purge(&cfg, 8192, 512));
    }

    #[test]
    fn set_timer_resolution_rejects_non_finite_and_non_positive_values() {
        let dir = std::env::temp_dir().join(format!(
            "apexcore_mem_nan_{}",
            Local::now().format("%Y%m%d%H%M%S%f")
        ));
        let _ = fs::remove_dir_all(&dir);
        let safety = SafetyVault::with_base_dir(dir.clone());
        let state = MemoryTimerState::new(dir.clone());
        assert!(state
            .set_timer_resolution(f64::NAN, true, "nan", &safety)
            .is_err());
        assert!(state
            .set_timer_resolution(f64::INFINITY, true, "inf", &safety)
            .is_err());
        assert!(state
            .set_timer_resolution(0.0, true, "zero", &safety)
            .is_err());
        assert!(state
            .set_timer_resolution(-0.5, true, "neg", &safety)
            .is_err());

        safety.set_dry_run(true);
        let next = AutoPurgeConfig {
            enabled: true,
            standby_threshold_mb: 2048,
            free_threshold_mb: 512,
            cooldown_secs: 30,
            auto_during_watched_games: false,
        };
        let returned = state
            .set_auto_purge_config(next, &safety)
            .expect("dry-run auto purge config should succeed");
        assert!(!returned.enabled);
        assert!(!dir.join("memory_timer_config.json").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
