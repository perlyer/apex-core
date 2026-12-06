use crate::modules::safety_vault::{
    read_registry_value_raw, RegistryHive, RegistryValueData, SafetyVault,
};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::c_void;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use windows::Win32::Foundation::{CloseHandle, HANDLE, MAX_PATH, RECT};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::SystemInformation::{
    CacheData, CacheInstruction, CacheUnified, GetLogicalProcessorInformationEx,
    GetSystemCpuSetInformation, RelationCache, RelationProcessorCore, SYSTEM_CPU_SET_INFORMATION,
    SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
};
use windows::Win32::System::Threading::{
    GetPriorityClass, GetProcessAffinityMask, OpenProcess, SetPriorityClass,
    SetProcessAffinityMask, SetProcessDefaultCpuSets, ABOVE_NORMAL_PRIORITY_CLASS,
    BELOW_NORMAL_PRIORITY_CLASS, HIGH_PRIORITY_CLASS, IDLE_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, REALTIME_PRIORITY_CLASS,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetSystemMetrics, GetWindowRect, GetWindowThreadProcessId, SM_CXSCREEN,
    SM_CYSCREEN,
};

const KNOWN_GAME_EXES: &[&str] = &[
    "cs2.exe",
    "valorant-win64-shipping.exe",
    "dota2.exe",
    "r5apex.exe",
    "fortniteclient-win64-shipping.exe",
    "cyberpunk2077.exe",
    "rustclient.exe",
    "tslgame.exe",
    "pubg.exe",
    "gta5.exe",
    "gta5_enhanced.exe",
    "escapefromtarkov.exe",
    "overwatch.exe",
    "cod.exe",
    "bf2042.exe",
    "rainbowsix.exe",
    "eldenring.exe",
    "witcher3.exe",
    "rdr2.exe",
    "helldivers2.exe",
    "deadlock.exe",
    "league of legends.exe",
    "minecraft.windows.exe",
    "worldofwarcraft.exe",
    "destiny2.exe",
    "warframe.x64.exe",
    "starfield.exe",
    "bg3.exe",
    "bg3_dx11.exe",
    "stalker2-win64-shipping.exe",
    "marvel-win64-shipping.exe",
    "pathofexilesteam.exe",
    "pathofexile2steam.exe",
    "b1-win64-shipping.exe",
    "forzahorizon5.exe",
    "rocketleague.exe",
    "dayz_x64.exe",
    "squadgame.exe",
    "palworld-win64-shipping.exe",
    "readyornot-win64-shipping.exe",
];

const KNOWN_BACKGROUND_APPS: &[&str] = &[
    "discord.exe",
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "opera.exe",
    "brave.exe",
    "telegram.exe",
    "spotify.exe",
    "steamwebhelper.exe",
    "epicwebhelper.exe",
    "obs64.exe",
];

const NON_GAME_FULLSCREEN_EXCLUSIONS: &[&str] = &[
    "explorer.exe",
    "apexcore.exe",
    "dwm.exe",
    "applicationframehost.exe",
    "shellexperiencehost.exe",
    "searchhost.exe",
    "lockapp.exe",
    "code.exe",
    "devenv.exe",
    "vlc.exe",
    "mpv.exe",
];

const STREAMER_PROTECTED_EXES: &[&str] = &[
    "obs64.exe",
    "obs32.exe",
    "streamlabs obs.exe",
    "xsplit.core.exe",
    "nvidia broadcast.exe",
    "discord.exe",
    "discordptb.exe",
    "discordcanary.exe",
    "voicemeeter.exe",
    "voicemeeterpro.exe",
    "voicemeeter8.exe",
    "voicemeeter8x64.exe",
];

pub fn is_streamer_protected_exe(exe_name: &str) -> bool {
    let lower = exe_name.trim().to_ascii_lowercase();
    STREAMER_PROTECTED_EXES.contains(&lower.as_str())
}

#[repr(C)]
struct ProcessPowerThrottlingState {
    version: u32,
    control_mask: u32,
    state_mask: u32,
}

const PROCESS_POWER_THROTTLING: u32 = 4;
const PROCESS_POWER_THROTTLING_CURRENT_VERSION: u32 = 1;
const PROCESS_POWER_THROTTLING_EXECUTION_SPEED: u32 = 0x1;

#[link(name = "kernel32")]
extern "system" {
    fn SetProcessInformation(
        h_process: HANDLE,
        process_information_class: u32,
        process_information: *const c_void,
        process_information_size: u32,
    ) -> i32;
}

pub fn set_process_power_throttling(handle: HANDLE, disable_throttling: bool) -> bool {
    let state = ProcessPowerThrottlingState {
        version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        control_mask: if disable_throttling {
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED
        } else {
            0
        },
        state_mask: 0,
    };
    unsafe {
        SetProcessInformation(
            handle,
            PROCESS_POWER_THROTTLING,
            &state as *const ProcessPowerThrottlingState as *const c_void,
            std::mem::size_of::<ProcessPowerThrottlingState>() as u32,
        ) != 0
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct SmartActivitySnapshot {
    pub boosted_games: Vec<String>,
    pub offloaded_apps: Vec<String>,
}

pub fn is_known_game_exe(exe: &str) -> bool {
    let lower = exe.trim().to_ascii_lowercase();
    KNOWN_GAME_EXES.iter().any(|&g| g == lower)
}

pub fn is_known_background_exe(exe: &str) -> bool {
    let lower = exe.trim().to_ascii_lowercase();
    KNOWN_BACKGROUND_APPS.iter().any(|&b| b == lower)
}

pub fn is_fullscreen_game_candidate(exe: &str, memory_mb: f64) -> bool {
    let lower = exe.trim().to_ascii_lowercase();
    if lower.is_empty() || memory_mb < 300.0 {
        return false;
    }
    if KNOWN_BACKGROUND_APPS.iter().any(|&b| b == lower)
        || NON_GAME_FULLSCREEN_EXCLUSIONS.iter().any(|&x| x == lower)
    {
        return false;
    }
    true
}

fn detect_foreground_fullscreen_pid() -> Option<u32> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return None;
        }
        let screen_w = GetSystemMetrics(SM_CXSCREEN);
        let screen_h = GetSystemMetrics(SM_CYSCREEN);
        if screen_w <= 0 || screen_h <= 0 {
            return None;
        }
        let win_w = rect.right - rect.left;
        let win_h = rect.bottom - rect.top;
        if win_w * 100 >= screen_w * 95 && win_h * 100 >= screen_h * 95 {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid > 4 {
                return Some(pid);
            }
        }
        None
    }
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(
        system_information_class: u32,
        system_information: *mut c_void,
        system_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
}

const SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION_CLASS: u32 = 8;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct SystemProcessorPerformanceInformation {
    idle_time: i64,
    kernel_time: i64,
    user_time: i64,
    dpc_time: i64,
    interrupt_time: i64,
    interrupt_count: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CoreKind {
    PCore,
    ECore,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogicalThreadInfo {
    pub cpu_set_id: u32,
    pub group: u16,
    pub logical_index: u32,
    pub core_index: u8,
    pub is_smt: bool,
    pub efficiency_class: u8,
    pub scheduling_class: u8,
    pub last_level_cache_index: u8,
    pub numa_node_index: u8,
    pub parked: bool,
    pub real_time: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhysicalCoreInfo {
    pub core_index: u8,
    pub core_kind: CoreKind,
    pub efficiency_class: u8,
    pub scheduling_class: u8,
    pub cppc_rank: usize,
    pub is_golden: bool,
    pub golden_rank: Option<usize>,
    pub ccd_index: u8,
    pub numa_node_index: u8,
    pub l1_cache_kb: u32,
    pub l2_cache_kb: u32,
    pub l3_cache_kb: u32,
    pub threads: Vec<LogicalThreadInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CcdDomain {
    pub id: u8,
    pub l3_cache_kb: u32,
    pub core_indices: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CpuTopology {
    pub brand_name: String,
    pub base_mhz: u32,
    pub physical_cores_count: usize,
    pub logical_threads_count: usize,
    pub p_core_count: usize,
    pub e_core_count: usize,
    pub is_hybrid: bool,
    pub cppc_detected: bool,
    pub smt_enabled: bool,
    pub ccd_domains: Vec<CcdDomain>,
    pub cores: Vec<PhysicalCoreInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogicalLoadSample {
    pub logical_index: u32,
    pub usage_pct: f32,
    pub dpc_pct: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CpuUsageSnapshot {
    pub total_usage_pct: f32,
    pub avg_dpc_pct: f32,
    pub per_thread: Vec<LogicalLoadSample>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProcessPriority {
    Idle,
    BelowNormal,
    Normal,
    AboveNormal,
    High,
}

impl ProcessPriority {
    pub fn to_win32_flag(self) -> u32 {
        match self {
            Self::Idle => IDLE_PRIORITY_CLASS.0,
            Self::BelowNormal => BELOW_NORMAL_PRIORITY_CLASS.0,
            Self::Normal => NORMAL_PRIORITY_CLASS.0,
            Self::AboveNormal => ABOVE_NORMAL_PRIORITY_CLASS.0,
            Self::High => HIGH_PRIORITY_CLASS.0,
        }
    }

    pub fn from_win32_flag(flag: u32) -> &'static str {
        if flag == REALTIME_PRIORITY_CLASS.0 {
            "Realtime"
        } else if flag == HIGH_PRIORITY_CLASS.0 {
            "High"
        } else if flag == ABOVE_NORMAL_PRIORITY_CLASS.0 {
            "Above Normal"
        } else if flag == BELOW_NORMAL_PRIORITY_CLASS.0 {
            "Below Normal"
        } else if flag == IDLE_PRIORITY_CLASS.0 {
            "Idle"
        } else {
            "Normal"
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WatchdogPreset {
    PurePhysical,
    GoldenCores {
        top_n: usize,
    },
    BackgroundOffload,
    Custom {
        logical_indices: Vec<u32>,
        priority: ProcessPriority,
    },
}

impl WatchdogPreset {
    pub fn label(&self) -> String {
        match self {
            Self::PurePhysical => "Pure Physical (No SMT)".to_string(),
            Self::GoldenCores { top_n } => format!("Golden Cores Priority (Top {top_n})"),
            Self::BackgroundOffload => "Background Offload".to_string(),
            Self::Custom {
                logical_indices, ..
            } => format!("Custom ({} threads)", logical_indices.len()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchdogRule {
    pub id: String,
    pub exe_name: String,
    pub preset: WatchdogPreset,
    pub enabled: bool,
    pub trigger_gaming_timer: bool,
    pub last_applied: Option<String>,
    pub last_pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunningProcessInfo {
    pub pid: u32,
    pub name: String,
    pub thread_count: u32,
    pub memory_mb: f64,
    pub priority_label: String,
    pub affinity_mask: Option<u64>,
    pub matched_rule_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchdogStateSnapshot {
    pub watchdog_enabled: bool,
    pub active_gaming_rule_match: Option<String>,
    pub rules: Vec<WatchdogRule>,
}

struct PerfSample {
    idle: i64,
    total: i64,
    dpc: i64,
}

pub struct CpuManagerState {
    topology: Mutex<CpuTopology>,
    prev_perf: Mutex<Vec<PerfSample>>,
    rules_path: PathBuf,
    rules: Mutex<Vec<WatchdogRule>>,
    watchdog_enabled: Mutex<bool>,
    applied_pids: Mutex<HashSet<(u32, String)>>,
    active_gaming_match: Mutex<Option<String>>,
    modified_pids: Mutex<HashMap<u32, (String, bool)>>,
    smart_activity: Mutex<SmartActivitySnapshot>,
    session_boosted_games: Mutex<HashSet<String>>,
}

impl CpuManagerState {
    pub fn new(base_dir: PathBuf) -> Self {
        let topology = scan_cpu_topology().unwrap_or_else(|_| CpuTopology {
            brand_name: "Unknown Processor".into(),
            base_mhz: 0,
            physical_cores_count: 1,
            logical_threads_count: 1,
            p_core_count: 1,
            e_core_count: 0,
            is_hybrid: false,
            cppc_detected: false,
            smt_enabled: false,
            ccd_domains: Vec::new(),
            cores: Vec::new(),
        });

        let rules_path = base_dir.join("watchdog_rules.json");
        let rules: Vec<WatchdogRule> = fs::read_to_string(&rules_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let initial_perf =
            read_raw_perf_counters(topology.logical_threads_count).unwrap_or_default();

        Self {
            topology: Mutex::new(topology),
            prev_perf: Mutex::new(initial_perf),
            rules_path,
            rules: Mutex::new(rules),
            watchdog_enabled: Mutex::new(false),
            applied_pids: Mutex::new(HashSet::new()),
            active_gaming_match: Mutex::new(None),
            modified_pids: Mutex::new(HashMap::new()),
            smart_activity: Mutex::new(SmartActivitySnapshot::default()),
            session_boosted_games: Mutex::new(HashSet::new()),
        }
    }

    pub fn get_topology(&self) -> CpuTopology {
        self.topology.lock().expect("topology mutex").clone()
    }

    pub fn refresh_topology(&self) -> Result<CpuTopology, String> {
        let topo = scan_cpu_topology()?;
        *self.topology.lock().expect("topology mutex") = topo.clone();
        Ok(topo)
    }

    pub fn sample_usage(&self) -> Result<CpuUsageSnapshot, String> {
        let count = self
            .topology
            .lock()
            .expect("topology mutex")
            .logical_threads_count;
        let current = read_raw_perf_counters(count)?;
        let mut prev = self.prev_perf.lock().expect("prev_perf mutex");

        if prev.len() != current.len() {
            *prev = current;
            return Ok(CpuUsageSnapshot {
                total_usage_pct: 0.0,
                avg_dpc_pct: 0.0,
                per_thread: (0..count as u32)
                    .map(|idx| LogicalLoadSample {
                        logical_index: idx,
                        usage_pct: 0.0,
                        dpc_pct: 0.0,
                    })
                    .collect(),
            });
        }

        let mut per_thread = Vec::with_capacity(current.len());
        let mut sum_usage = 0.0f32;
        let mut sum_dpc = 0.0f32;

        for (i, cur) in current.iter().enumerate() {
            let old = &prev[i];
            let d_total = (cur.total - old.total).max(0) as f64;
            let d_idle = (cur.idle - old.idle).max(0) as f64;
            let d_dpc = (cur.dpc - old.dpc).max(0) as f64;

            let (usage_pct, dpc_pct) = if d_total > 0.0 {
                let busy = ((d_total - d_idle).max(0.0) / d_total) * 100.0;
                let dpc = (d_dpc / d_total) * 100.0;
                (busy.clamp(0.0, 100.0) as f32, dpc.clamp(0.0, 100.0) as f32)
            } else {
                (0.0, 0.0)
            };

            sum_usage += usage_pct;
            sum_dpc += dpc_pct;
            per_thread.push(LogicalLoadSample {
                logical_index: i as u32,
                usage_pct,
                dpc_pct,
            });
        }

        *prev = current;

        let n = per_thread.len().max(1) as f32;
        Ok(CpuUsageSnapshot {
            total_usage_pct: sum_usage / n,
            avg_dpc_pct: sum_dpc / n,
            per_thread,
        })
    }

    pub fn get_watchdog_state(&self) -> WatchdogStateSnapshot {
        WatchdogStateSnapshot {
            watchdog_enabled: *self.watchdog_enabled.lock().expect("watchdog mutex"),
            active_gaming_rule_match: self
                .active_gaming_match
                .lock()
                .expect("gaming match mutex")
                .clone(),
            rules: self.rules.lock().expect("rules mutex").clone(),
        }
    }

    pub fn set_watchdog_enabled(
        &self,
        enabled: bool,
        safety: &SafetyVault,
    ) -> WatchdogStateSnapshot {
        *self.watchdog_enabled.lock().expect("watchdog mutex") = enabled;
        if !enabled {
            *self.active_gaming_match.lock().expect("gaming match mutex") = None;
        }
        safety.record_log(
            "cpu",
            if enabled {
                "Process Watchdog Enabled"
            } else {
                "Process Watchdog Paused"
            },
            "CreateToolhelp32Snapshot + SetProcessDefaultCpuSets",
            safety.is_dry_run(),
            true,
            format!(
                "Process Watchdog daemon {}.",
                if enabled {
                    "started (2s poll)"
                } else {
                    "paused"
                }
            ),
        );
        self.get_watchdog_state()
    }

    pub fn upsert_rule(
        &self,
        mut rule: WatchdogRule,
        safety: &SafetyVault,
    ) -> Result<Vec<WatchdogRule>, String> {
        let exe_trimmed = rule.exe_name.trim().to_string();
        if exe_trimmed.is_empty() {
            return Err("Executable name cannot be empty.".into());
        }
        rule.exe_name = exe_trimmed;
        if rule.id.trim().is_empty() {
            rule.id = format!(
                "rule-{}-{}",
                rule.exe_name.to_ascii_lowercase().replace(' ', "_"),
                Local::now().format("%H%M%S")
            );
        }

        let mut rules = self.rules.lock().expect("rules mutex");
        if let Some(existing) = rules.iter_mut().find(|r| r.id == rule.id) {
            *existing = rule.clone();
        } else {
            rules.push(rule.clone());
        }
        self.save_rules_locked(&rules)?;
        // Clear applied PID cache so updated rule applies immediately
        self.applied_pids
            .lock()
            .expect("applied_pids mutex")
            .clear();

        safety.record_log(
            "cpu",
            "Saved Watchdog Rule",
            &rule.exe_name,
            safety.is_dry_run(),
            true,
            format!("Preset: {} (enabled={})", rule.preset.label(), rule.enabled),
        );
        Ok(rules.clone())
    }

    pub fn delete_rule(
        &self,
        rule_id: &str,
        safety: &SafetyVault,
    ) -> Result<Vec<WatchdogRule>, String> {
        let mut rules = self.rules.lock().expect("rules mutex");
        rules.retain(|r| r.id != rule_id);
        self.save_rules_locked(&rules)?;
        safety.record_log(
            "cpu",
            "Deleted Watchdog Rule",
            rule_id,
            safety.is_dry_run(),
            true,
            "Removed rule from watchdog_rules.json".to_string(),
        );
        Ok(rules.clone())
    }

    pub fn replace_all_rules(
        &self,
        incoming: Vec<WatchdogRule>,
        safety: &SafetyVault,
    ) -> Result<Vec<WatchdogRule>, String> {
        let mut seen = HashSet::new();
        let mut sanitized = Vec::new();
        for mut rule in incoming {
            let trimmed = rule.exe_name.trim().to_string();
            if trimmed.is_empty() {
                continue;
            }
            let lower = trimmed.to_ascii_lowercase();
            if !seen.insert(lower.clone()) {
                continue;
            }
            rule.exe_name = trimmed;
            if rule.id.trim().is_empty() {
                rule.id = format!("rule-{}-{}", lower.replace(' ', "_"), sanitized.len() + 1);
            }
            rule.last_applied = None;
            rule.last_pid = None;
            sanitized.push(rule);
        }

        let mut rules = self.rules.lock().expect("rules mutex");
        *rules = sanitized.clone();
        self.save_rules_locked(&rules)?;
        self.applied_pids
            .lock()
            .expect("applied_pids mutex")
            .clear();

        safety.record_log(
            "cpu",
            "Imported Watchdog Rules",
            "watchdog_rules.json",
            safety.is_dry_run(),
            true,
            format!(
                "Loaded {} rule(s) from imported profile bundle",
                rules.len()
            ),
        );
        Ok(sanitized)
    }

    fn save_rules_locked(&self, rules: &[WatchdogRule]) -> Result<(), String> {
        if let Some(parent) = self.rules_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(rules)
            .map_err(|e| format!("Failed to serialize rules: {e}"))?;
        fs::write(&self.rules_path, json)
            .map_err(|e| format!("Failed to write watchdog_rules.json: {e}"))
    }

    pub fn list_processes(&self) -> Result<Vec<RunningProcessInfo>, String> {
        let rules = self.rules.lock().expect("rules mutex").clone();
        enumerate_running_processes(&rules)
    }

    pub fn detect_running_gaming_rule(&self) -> Option<String> {
        self.detect_any_running_game(false)
    }

    pub fn detect_any_running_game(&self, smart_detect: bool) -> Option<String> {
        let rules_snapshot = self.rules.lock().expect("rules mutex").clone();
        let game_rules: Vec<&WatchdogRule> = rules_snapshot
            .iter()
            .filter(|r| r.enabled && r.trigger_gaming_timer)
            .collect();
        let Ok(procs) = enumerate_running_processes(&rules_snapshot) else {
            return None;
        };

        for proc in &procs {
            if game_rules
                .iter()
                .any(|r| proc.name.eq_ignore_ascii_case(&r.exe_name))
            {
                return Some(proc.name.clone());
            }
        }

        if !smart_detect {
            return None;
        }

        for proc in &procs {
            if is_known_game_exe(&proc.name) {
                return Some(proc.name.clone());
            }
        }

        if let Some(fg_pid) = detect_foreground_fullscreen_pid() {
            if let Some(proc) = procs.iter().find(|p| p.pid == fg_pid) {
                if is_fullscreen_game_candidate(&proc.name, proc.memory_mb) {
                    return Some(proc.name.clone());
                }
            }
        }

        None
    }

    pub fn get_smart_activity(&self) -> SmartActivitySnapshot {
        self.smart_activity
            .lock()
            .expect("smart_activity mutex")
            .clone()
    }

    pub fn session_boosted_games_count(&self) -> usize {
        self.session_boosted_games
            .lock()
            .expect("session_boosted_games mutex")
            .len()
    }

    pub fn reset_session_boosted_games(&self) {
        self.session_boosted_games
            .lock()
            .expect("session_boosted_games mutex")
            .clear();
    }

    pub fn tick_smart_boost(
        &self,
        smart_game_detect: bool,
        smart_bg_offload: bool,
        offload_exclusions: &[String],
        streamer_mode: bool,
        safety: &SafetyVault,
    ) -> SmartActivitySnapshot {
        let _ = self.tick_watchdog(safety);
        let enabled = *self.watchdog_enabled.lock().expect("watchdog mutex");
        if !enabled {
            let empty = SmartActivitySnapshot::default();
            *self.smart_activity.lock().expect("smart_activity mutex") = empty.clone();
            return empty;
        }

        let rules_snapshot = self.rules.lock().expect("rules mutex").clone();
        let Ok(procs) = enumerate_running_processes(&rules_snapshot) else {
            return self.get_smart_activity();
        };

        let live_pid_set: HashSet<u32> = procs.iter().map(|p| p.pid).collect();
        {
            let mut mods = self.modified_pids.lock().expect("modified_pids mutex");
            mods.retain(|pid, _| live_pid_set.contains(pid));
        }

        let fg_pid = if smart_game_detect {
            detect_foreground_fullscreen_pid()
        } else {
            None
        };
        let topo = self.get_topology();

        let mut games_seen: Vec<String> = Vec::new();
        let mut offload_seen: Vec<String> = Vec::new();

        for proc in &procs {
            let matched_user_rule = rules_snapshot
                .iter()
                .find(|r| r.enabled && r.exe_name.eq_ignore_ascii_case(&proc.name));

            if let Some(rule) = matched_user_rule {
                match rule.preset {
                    WatchdogPreset::BackgroundOffload => {
                        if !offload_seen
                            .iter()
                            .any(|x| x.eq_ignore_ascii_case(&proc.name))
                        {
                            offload_seen.push(proc.name.clone());
                        }
                    }
                    _ => {
                        if rule.trigger_gaming_timer
                            && !games_seen
                                .iter()
                                .any(|x| x.eq_ignore_ascii_case(&proc.name))
                        {
                            games_seen.push(proc.name.clone());
                        }
                    }
                }
                continue;
            }

            let is_auto_game = smart_game_detect
                && (is_known_game_exe(&proc.name)
                    || (fg_pid == Some(proc.pid)
                        && is_fullscreen_game_candidate(&proc.name, proc.memory_mb)));

            if is_auto_game {
                if !games_seen
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&proc.name))
                {
                    games_seen.push(proc.name.clone());
                }
                self.session_boosted_games
                    .lock()
                    .expect("session_boosted_games mutex")
                    .insert(proc.name.to_ascii_lowercase());
                let already = self
                    .modified_pids
                    .lock()
                    .expect("modified_pids mutex")
                    .contains_key(&proc.pid);
                if !already
                    && apply_process_rule(
                        proc.pid,
                        &proc.name,
                        &WatchdogPreset::PurePhysical,
                        &topo,
                        safety,
                    )
                    .is_ok()
                {
                    self.modified_pids
                        .lock()
                        .expect("modified_pids mutex")
                        .insert(proc.pid, (proc.name.clone(), true));
                }
                continue;
            }

            if smart_bg_offload && is_known_background_exe(&proc.name) {
                if is_excluded_from_offload(&proc.name, offload_exclusions, streamer_mode) {
                    let was_offloaded = {
                        let mut mods = self.modified_pids.lock().expect("modified_pids mutex");
                        matches!(mods.get(&proc.pid), Some((_, false)))
                            && mods.remove(&proc.pid).is_some()
                    };
                    if was_offloaded {
                        let _ = restore_process_defaults(proc.pid, &proc.name, &topo, safety);
                    }
                    continue;
                }
                if !offload_seen
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&proc.name))
                {
                    offload_seen.push(proc.name.clone());
                }
                let already = self
                    .modified_pids
                    .lock()
                    .expect("modified_pids mutex")
                    .contains_key(&proc.pid);
                if !already
                    && apply_process_rule(
                        proc.pid,
                        &proc.name,
                        &WatchdogPreset::BackgroundOffload,
                        &topo,
                        safety,
                    )
                    .is_ok()
                {
                    self.modified_pids
                        .lock()
                        .expect("modified_pids mutex")
                        .insert(proc.pid, (proc.name.clone(), false));
                }
            }
        }

        let snap = SmartActivitySnapshot {
            boosted_games: games_seen,
            offloaded_apps: offload_seen,
        };
        *self.smart_activity.lock().expect("smart_activity mutex") = snap.clone();
        snap
    }

    pub fn restore_all_modified_processes(&self, safety: &SafetyVault) -> usize {
        let entries: Vec<(u32, (String, bool))> = {
            let mut mods = self.modified_pids.lock().expect("modified_pids mutex");
            mods.drain().collect()
        };
        let mut applied_rules_entries: Vec<(u32, String)> = Vec::new();
        {
            let mut app_pids = self.applied_pids.lock().expect("applied_pids mutex");
            for (pid, _) in app_pids.drain() {
                applied_rules_entries.push((pid, "watchdog".to_string()));
            }
        }

        *self.smart_activity.lock().expect("smart_activity mutex") =
            SmartActivitySnapshot::default();
        *self.active_gaming_match.lock().expect("gaming match mutex") = None;

        let topo = self.get_topology();
        let mut seen = HashSet::new();
        let mut restored = 0usize;

        for (pid, (exe, _)) in entries {
            if seen.insert(pid) && restore_process_defaults(pid, &exe, &topo, safety).is_ok() {
                restored += 1;
            }
        }
        for (pid, tag) in applied_rules_entries {
            if seen.insert(pid) && restore_process_defaults(pid, &tag, &topo, safety).is_ok() {
                restored += 1;
            }
        }
        restored
    }

    pub fn apply_preset_to_pid(
        &self,
        pid: u32,
        exe_name: &str,
        preset: &WatchdogPreset,
        safety: &SafetyVault,
    ) -> Result<String, String> {
        let topo = self.get_topology();
        apply_process_rule(pid, exe_name, preset, &topo, safety)
    }

    /// Runs one Watchdog scan pass; returns `Some(exe_name)` if any `trigger_gaming_timer` rule
    /// currently has a live matching process running.
    pub fn tick_watchdog(&self, safety: &SafetyVault) -> Option<String> {
        let enabled = *self.watchdog_enabled.lock().expect("watchdog mutex");
        if !enabled {
            return None;
        }

        let rules_snapshot = self.rules.lock().expect("rules mutex").clone();
        if rules_snapshot.is_empty() {
            *self.active_gaming_match.lock().expect("gaming match mutex") = None;
            return None;
        }

        let procs = match enumerate_running_processes(&rules_snapshot) {
            Ok(p) => p,
            Err(_) => return None,
        };

        let live_pid_set: HashSet<u32> = procs.iter().map(|p| p.pid).collect();
        {
            let mut applied = self.applied_pids.lock().expect("applied_pids mutex");
            applied.retain(|(pid, _)| live_pid_set.contains(pid));
        }

        let topo = self.get_topology();
        let mut active_gaming_exe: Option<String> = None;
        let mut updated_rule_timestamps: Vec<(String, u32)> = Vec::new();

        for proc in &procs {
            for rule in rules_snapshot.iter().filter(|r| r.enabled) {
                if proc.name.eq_ignore_ascii_case(&rule.exe_name) {
                    if rule.trigger_gaming_timer && active_gaming_exe.is_none() {
                        active_gaming_exe = Some(proc.name.clone());
                    }

                    let key = (proc.pid, rule.id.clone());
                    let already_applied = self
                        .applied_pids
                        .lock()
                        .expect("applied_pids mutex")
                        .contains(&key);

                    if !already_applied
                        && apply_process_rule(proc.pid, &proc.name, &rule.preset, &topo, safety)
                            .is_ok()
                    {
                        self.applied_pids
                            .lock()
                            .expect("applied_pids mutex")
                            .insert(key);
                        updated_rule_timestamps.push((rule.id.clone(), proc.pid));
                    }
                }
            }
        }

        if !updated_rule_timestamps.is_empty() {
            let now_str = Local::now().format("%H:%M:%S").to_string();
            let mut rules = self.rules.lock().expect("rules mutex");
            for (rid, pid) in updated_rule_timestamps {
                if let Some(r) = rules.iter_mut().find(|r| r.id == rid) {
                    r.last_applied = Some(now_str.clone());
                    r.last_pid = Some(pid);
                }
            }
            let _ = self.save_rules_locked(&rules);
        }

        *self.active_gaming_match.lock().expect("gaming match mutex") = active_gaming_exe.clone();
        active_gaming_exe
    }
}

pub fn scan_cpu_topology() -> Result<CpuTopology, String> {
    let brand_name = read_cpu_brand_name();
    let base_mhz = read_cpu_base_mhz();

    let cpu_sets = query_system_cpu_sets()?;
    let (smt_cores, cache_map) = query_logical_processor_info()?;

    let mut min_eff = u8::MAX;
    let mut max_eff = 0u8;
    let mut min_sched = u8::MAX;
    let mut max_sched = 0u8;

    for cs in &cpu_sets {
        min_eff = min_eff.min(cs.efficiency_class);
        max_eff = max_eff.max(cs.efficiency_class);
        min_sched = min_sched.min(cs.scheduling_class);
        max_sched = max_sched.max(cs.scheduling_class);
    }

    let is_hybrid = max_eff > min_eff;
    let cppc_detected = max_sched > min_sched;

    // Group logical threads by (group, core_index)
    let mut grouped: BTreeMap<(u16, u8), Vec<LogicalThreadInfo>> = BTreeMap::new();
    for cs in cpu_sets {
        grouped
            .entry((cs.group, cs.core_index))
            .or_default()
            .push(cs);
    }

    let mut cores = Vec::with_capacity(grouped.len());
    for ((_group, core_idx), mut threads) in grouped {
        threads.sort_by_key(|t| t.logical_index);
        for (pos, t) in threads.iter_mut().enumerate() {
            t.is_smt = pos > 0;
        }

        let primary = &threads[0];
        let core_kind = if is_hybrid && primary.efficiency_class < max_eff {
            CoreKind::ECore
        } else {
            CoreKind::PCore
        };

        let caches = cache_map
            .get(&primary.logical_index)
            .copied()
            .unwrap_or_default();

        cores.push(PhysicalCoreInfo {
            core_index: core_idx,
            core_kind,
            efficiency_class: primary.efficiency_class,
            scheduling_class: primary.scheduling_class,
            cppc_rank: 0,
            is_golden: false,
            golden_rank: None,
            ccd_index: primary.last_level_cache_index,
            numa_node_index: primary.numa_node_index,
            l1_cache_kb: caches.l1_kb,
            l2_cache_kb: caches.l2_kb,
            l3_cache_kb: caches.l3_kb,
            threads,
        });
    }

    // Rank physical cores descending by (efficiency_class, scheduling_class), tie-break ascending core_index
    let mut rank_order: Vec<usize> = (0..cores.len()).collect();
    rank_order.sort_by(|&a, &b| {
        cores[b]
            .efficiency_class
            .cmp(&cores[a].efficiency_class)
            .then_with(|| cores[b].scheduling_class.cmp(&cores[a].scheduling_class))
            .then_with(|| cores[a].core_index.cmp(&cores[b].core_index))
    });

    for (rank_idx, &core_pos) in rank_order.iter().enumerate() {
        let rank = rank_idx + 1;
        cores[core_pos].cppc_rank = rank;
        if cppc_detected && rank <= 2 && cores[core_pos].core_kind == CoreKind::PCore {
            cores[core_pos].is_golden = true;
            cores[core_pos].golden_rank = Some(rank);
        }
    }

    // Re-sort physical cores in physical core_index order for matrix layout
    cores.sort_by_key(|c| c.core_index);

    // Group into CCD / L3 domains
    let mut ccd_map: BTreeMap<u8, (u32, Vec<u8>)> = BTreeMap::new();
    for core in &cores {
        let entry = ccd_map
            .entry(core.ccd_index)
            .or_insert((core.l3_cache_kb, Vec::new()));
        entry.0 = entry.0.max(core.l3_cache_kb);
        entry.1.push(core.core_index);
    }

    let ccd_domains: Vec<CcdDomain> = ccd_map
        .into_iter()
        .map(|(id, (l3_cache_kb, core_indices))| CcdDomain {
            id,
            l3_cache_kb,
            core_indices,
        })
        .collect();

    let p_core_count = cores
        .iter()
        .filter(|c| c.core_kind == CoreKind::PCore)
        .count();
    let e_core_count = cores
        .iter()
        .filter(|c| c.core_kind == CoreKind::ECore)
        .count();
    let logical_threads_count: usize = cores.iter().map(|c| c.threads.len()).sum();
    let smt_enabled = smt_cores > 0 || logical_threads_count > cores.len();

    Ok(CpuTopology {
        brand_name,
        base_mhz,
        physical_cores_count: cores.len(),
        logical_threads_count,
        p_core_count,
        e_core_count,
        is_hybrid,
        cppc_detected,
        smt_enabled,
        ccd_domains,
        cores,
    })
}

fn read_cpu_brand_name() -> String {
    match read_registry_value_raw(
        RegistryHive::Hklm,
        "HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
        "ProcessorNameString",
    ) {
        Ok(Some(RegistryValueData::String(s))) => s.trim().to_string(),
        _ => "x64 Processor".to_string(),
    }
}

fn read_cpu_base_mhz() -> u32 {
    match read_registry_value_raw(
        RegistryHive::Hklm,
        "HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
        "~MHz",
    ) {
        Ok(Some(RegistryValueData::Dword(mhz))) => mhz,
        _ => 0,
    }
}

fn query_system_cpu_sets() -> Result<Vec<LogicalThreadInfo>, String> {
    unsafe {
        let mut required_len = 0u32;
        let _ = GetSystemCpuSetInformation(None, 0, &mut required_len, HANDLE::default(), 0);
        if required_len == 0 {
            return Err("GetSystemCpuSetInformation returned 0 buffer length.".into());
        }

        let mut buf = vec![0u8; required_len as usize];
        let ok = GetSystemCpuSetInformation(
            Some(buf.as_mut_ptr() as *mut SYSTEM_CPU_SET_INFORMATION),
            required_len,
            &mut required_len,
            HANDLE::default(),
            0,
        );
        if !ok.as_bool() {
            return Err("GetSystemCpuSetInformation failed.".into());
        }

        let mut result = Vec::new();
        let mut offset = 0usize;
        while offset + std::mem::size_of::<u32>() <= required_len as usize {
            let ptr = buf.as_ptr().add(offset) as *const SYSTEM_CPU_SET_INFORMATION;
            let entry = &*ptr;
            if entry.Size == 0 {
                break;
            }
            let cs = entry.Anonymous.CpuSet;
            let flags = cs.Anonymous1.AllFlags;
            result.push(LogicalThreadInfo {
                cpu_set_id: cs.Id,
                group: cs.Group,
                logical_index: cs.LogicalProcessorIndex as u32,
                core_index: cs.CoreIndex,
                is_smt: false,
                efficiency_class: cs.EfficiencyClass,
                scheduling_class: cs.Anonymous2.SchedulingClass,
                last_level_cache_index: cs.LastLevelCacheIndex,
                numa_node_index: cs.NumaNodeIndex,
                parked: (flags & 0x01) != 0,
                real_time: (flags & 0x08) != 0,
            });
            offset += entry.Size as usize;
        }

        Ok(result)
    }
}

#[derive(Default, Clone, Copy)]
struct LogicalCacheSummary {
    l1_kb: u32,
    l2_kb: u32,
    l3_kb: u32,
}

fn query_logical_processor_info() -> Result<(usize, HashMap<u32, LogicalCacheSummary>), String> {
    let mut smt_cores = 0usize;
    let mut cache_map: HashMap<u32, LogicalCacheSummary> = HashMap::new();

    unsafe {
        // 1. RelationProcessorCore
        let mut len = 0u32;
        let _ = GetLogicalProcessorInformationEx(RelationProcessorCore, None, &mut len);
        if len > 0 {
            let mut buf = vec![0u8; len as usize];
            if GetLogicalProcessorInformationEx(
                RelationProcessorCore,
                Some(buf.as_mut_ptr() as *mut SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX),
                &mut len,
            )
            .is_ok()
            {
                let mut offset = 0usize;
                while offset < len as usize {
                    let entry = &*(buf.as_ptr().add(offset)
                        as *const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX);
                    if entry.Size == 0 {
                        break;
                    }
                    if entry.Anonymous.Processor.Flags != 0 {
                        smt_cores += 1;
                    }
                    offset += entry.Size as usize;
                }
            }
        }

        // 2. RelationCache
        let mut cache_len = 0u32;
        let _ = GetLogicalProcessorInformationEx(RelationCache, None, &mut cache_len);
        if cache_len > 0 {
            let mut buf = vec![0u8; cache_len as usize];
            if GetLogicalProcessorInformationEx(
                RelationCache,
                Some(buf.as_mut_ptr() as *mut SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX),
                &mut cache_len,
            )
            .is_ok()
            {
                let mut offset = 0usize;
                while offset < cache_len as usize {
                    let entry = &*(buf.as_ptr().add(offset)
                        as *const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX);
                    if entry.Size == 0 {
                        break;
                    }
                    let cache = entry.Anonymous.Cache;
                    let size_kb = cache.CacheSize / 1024;
                    let mask = cache.Anonymous.GroupMask.Mask;
                    let group = cache.Anonymous.GroupMask.Group as u32;

                    for bit in 0..64u32 {
                        if (mask & (1usize << bit)) != 0 {
                            let logical_idx = group * 64 + bit;
                            let summary = cache_map.entry(logical_idx).or_default();
                            match cache.Level {
                                1 => {
                                    if cache.Type == CacheData
                                        || cache.Type == CacheInstruction
                                        || cache.Type == CacheUnified
                                    {
                                        summary.l1_kb = summary.l1_kb.saturating_add(size_kb);
                                    }
                                }
                                2 => {
                                    summary.l2_kb = summary.l2_kb.max(size_kb);
                                }
                                3 => {
                                    summary.l3_kb = summary.l3_kb.max(size_kb);
                                }
                                _ => {}
                            }
                        }
                    }

                    offset += entry.Size as usize;
                }
            }
        }
    }

    Ok((smt_cores, cache_map))
}

fn read_raw_perf_counters(logical_count: usize) -> Result<Vec<PerfSample>, String> {
    let count = logical_count.max(1);
    let mut infos = vec![SystemProcessorPerformanceInformation::default(); count];
    let byte_len = (count * std::mem::size_of::<SystemProcessorPerformanceInformation>()) as u32;
    let mut ret_len = 0u32;

    let status = unsafe {
        NtQuerySystemInformation(
            SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION_CLASS,
            infos.as_mut_ptr() as *mut c_void,
            byte_len,
            &mut ret_len,
        )
    };
    if status < 0 {
        return Err(format!(
            "NtQuerySystemInformation(SystemProcessorPerformanceInformation) failed: NTSTATUS(0x{:08X})",
            status as u32
        ));
    }

    let returned =
        (ret_len as usize) / std::mem::size_of::<SystemProcessorPerformanceInformation>();
    Ok(infos
        .into_iter()
        .take(returned)
        .map(|s| PerfSample {
            idle: s.idle_time,
            total: s.kernel_time + s.user_time,
            dpc: s.dpc_time,
        })
        .collect())
}

pub fn compute_target_cores(
    topology: &CpuTopology,
    preset: &WatchdogPreset,
) -> (Vec<u32>, u64, ProcessPriority) {
    let mut cpu_set_ids = Vec::new();
    let mut mask = 0u64;

    let priority = match preset {
        WatchdogPreset::PurePhysical => {
            for core in topology
                .cores
                .iter()
                .filter(|c| c.core_kind == CoreKind::PCore)
            {
                if let Some(primary) = core.threads.first() {
                    cpu_set_ids.push(primary.cpu_set_id);
                    if primary.logical_index < 64 {
                        mask |= 1u64 << primary.logical_index;
                    }
                }
            }
            ProcessPriority::High
        }
        WatchdogPreset::GoldenCores { top_n } => {
            let mut p_cores: Vec<&PhysicalCoreInfo> = topology
                .cores
                .iter()
                .filter(|c| c.core_kind == CoreKind::PCore)
                .collect();
            p_cores.sort_by_key(|c| c.cppc_rank);
            for core in p_cores.into_iter().take((*top_n).max(1)) {
                if let Some(primary) = core.threads.first() {
                    cpu_set_ids.push(primary.cpu_set_id);
                    if primary.logical_index < 64 {
                        mask |= 1u64 << primary.logical_index;
                    }
                }
            }
            ProcessPriority::High
        }
        WatchdogPreset::BackgroundOffload => {
            let e_cores: Vec<&PhysicalCoreInfo> = topology
                .cores
                .iter()
                .filter(|c| c.core_kind == CoreKind::ECore)
                .collect();
            if !e_cores.is_empty() {
                for core in e_cores {
                    for t in &core.threads {
                        cpu_set_ids.push(t.cpu_set_id);
                        if t.logical_index < 64 {
                            mask |= 1u64 << t.logical_index;
                        }
                    }
                }
            } else {
                // Homogeneous CPU: select the 2 lowest-ranked physical cores (highest cppc_rank)
                let mut ordered: Vec<&PhysicalCoreInfo> = topology.cores.iter().collect();
                ordered.sort_by_key(|a| std::cmp::Reverse(a.cppc_rank));
                let offload_count = if ordered.len() >= 4 { 2 } else { 1 };
                for core in ordered.into_iter().take(offload_count) {
                    for t in &core.threads {
                        cpu_set_ids.push(t.cpu_set_id);
                        if t.logical_index < 64 {
                            mask |= 1u64 << t.logical_index;
                        }
                    }
                }
            }
            ProcessPriority::BelowNormal
        }
        WatchdogPreset::Custom {
            logical_indices,
            priority,
        } => {
            let wanted: HashSet<u32> = logical_indices.iter().copied().collect();
            for core in &topology.cores {
                for t in &core.threads {
                    if wanted.contains(&t.logical_index) {
                        cpu_set_ids.push(t.cpu_set_id);
                        if t.logical_index < 64 {
                            mask |= 1u64 << t.logical_index;
                        }
                    }
                }
            }
            *priority
        }
    };

    (cpu_set_ids, mask, priority)
}

pub fn apply_process_rule(
    pid: u32,
    exe_name: &str,
    preset: &WatchdogPreset,
    topology: &CpuTopology,
    safety: &SafetyVault,
) -> Result<String, String> {
    let (cpu_set_ids, mask, priority) = compute_target_cores(topology, preset);
    if cpu_set_ids.is_empty() || mask == 0 {
        return Err("No target CPU cores resolved for preset.".into());
    }

    let dry_run = safety.is_dry_run();
    let api_label = format!("PID {} ({}) -> SetProcessDefaultCpuSets + SetProcessAffinityMask(0x{:X}) + SetPriorityClass({:?})", pid, exe_name, mask, priority);

    if dry_run {
        let msg = format!(
            "[SIMULATED] Preset '{}' -> CpuSetIds {:?}, AffinityMask 0x{:X}, Priority {:?}",
            preset.label(),
            cpu_set_ids,
            mask,
            priority
        );
        safety.record_log(
            "cpu",
            "Apply Process Rule",
            &api_label,
            true,
            true,
            msg.clone(),
        );
        return Ok(msg);
    }

    unsafe {
        let handle = OpenProcess(
            PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )
        .map_err(|e| {
            let msg = format!("OpenProcess(PID {}) denied/failed: {}", pid, e);
            safety.record_log(
                "cpu",
                "Apply Process Rule",
                &api_label,
                false,
                false,
                msg.clone(),
            );
            msg
        })?;

        let cpu_set_ok = SetProcessDefaultCpuSets(handle, Some(&cpu_set_ids)).as_bool();
        let affinity_res = SetProcessAffinityMask(handle, mask as usize);
        let priority_res = SetPriorityClass(
            handle,
            windows::Win32::System::Threading::PROCESS_CREATION_FLAGS(priority.to_win32_flag()),
        );
        let is_gaming_preset = matches!(
            preset,
            WatchdogPreset::PurePhysical | WatchdogPreset::GoldenCores { .. }
        ) || matches!(
            priority,
            ProcessPriority::AboveNormal | ProcessPriority::High
        );
        let throttling_disabled = if is_gaming_preset {
            set_process_power_throttling(handle, true)
        } else {
            false
        };
        let _ = CloseHandle(handle);

        let success = cpu_set_ok || affinity_res.is_ok();
        let detail = format!(
            "Preset '{}': SetProcessDefaultCpuSets={}, SetProcessAffinityMask={}, SetPriorityClass={}, PowerThrottling={}",
            preset.label(),
            if cpu_set_ok { "OK" } else { "SKIP" },
            if affinity_res.is_ok() { "OK" } else { "ERR" },
            if priority_res.is_ok() { "OK" } else { "ERR" },
            if throttling_disabled { "OFF" } else { "DEFAULT" },
        );
        safety.record_log(
            "cpu",
            "Apply Process Rule",
            &api_label,
            false,
            success,
            detail.clone(),
        );

        if !success {
            return Err(detail);
        }
        Ok(detail)
    }
}

pub fn is_excluded_from_offload(
    exe_name: &str,
    exclusions: &[String],
    streamer_mode: bool,
) -> bool {
    if streamer_mode && is_streamer_protected_exe(exe_name) {
        return true;
    }
    let norm = exe_name.trim().to_ascii_lowercase();
    exclusions.iter().any(|item| {
        let ex = item.trim().to_ascii_lowercase();
        !ex.is_empty()
            && (ex == norm || ex.trim_end_matches(".exe") == norm.trim_end_matches(".exe"))
    })
}

pub fn restore_process_defaults(
    pid: u32,
    exe_name: &str,
    topology: &CpuTopology,
    safety: &SafetyVault,
) -> Result<(), String> {
    if safety.is_dry_run() {
        return Ok(());
    }
    let full_mask: usize =
        if topology.logical_threads_count == 0 || topology.logical_threads_count >= 64 {
            usize::MAX
        } else {
            ((1u64 << topology.logical_threads_count) - 1) as usize
        };

    unsafe {
        let handle = OpenProcess(
            PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )
        .map_err(|e| format!("OpenProcess({}) failed: {}", pid, e))?;

        let _ = SetProcessDefaultCpuSets(handle, None);
        let _ = SetProcessAffinityMask(handle, full_mask);
        let _ = SetPriorityClass(
            handle,
            windows::Win32::System::Threading::PROCESS_CREATION_FLAGS(NORMAL_PRIORITY_CLASS.0),
        );
        let _ = set_process_power_throttling(handle, false);
        let _ = CloseHandle(handle);
    }

    safety.record_log(
        "cpu",
        "Restored Process Scheduling",
        &format!("PID {} ({})", pid, exe_name),
        false,
        true,
        "Cleared CpuSets, restored full affinity mask & Normal priority".to_string(),
    );
    Ok(())
}

pub fn enumerate_running_processes(
    rules: &[WatchdogRule],
) -> Result<Vec<RunningProcessInfo>, String> {
    let mut results = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
            .map_err(|e| format!("CreateToolhelp32Snapshot failed: {e}"))?;

        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };

        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let pid = entry.th32ProcessID;
                if pid > 4 {
                    let raw_name = &entry.szExeFile;
                    let len = raw_name
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(raw_name.len())
                        .min(MAX_PATH as usize);
                    let name = String::from_utf16_lossy(&raw_name[..len]);

                    let (priority_label, affinity_mask, memory_mb) = query_process_details(pid);
                    let matched_rule_id = rules
                        .iter()
                        .find(|r| r.exe_name.eq_ignore_ascii_case(&name))
                        .map(|r| r.id.clone());

                    results.push(RunningProcessInfo {
                        pid,
                        name,
                        thread_count: entry.cntThreads,
                        memory_mb,
                        priority_label,
                        affinity_mask,
                        matched_rule_id,
                    });
                }

                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }

    results.sort_by(|a, b| {
        b.memory_mb
            .partial_cmp(&a.memory_mb)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(results)
}

fn query_process_details(pid: u32) -> (String, Option<u64>, f64) {
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return ("Protected".to_string(), None, 0.0);
        };

        let prio_raw = GetPriorityClass(handle);
        let priority_label = if prio_raw == 0 {
            "Normal".to_string()
        } else {
            ProcessPriority::from_win32_flag(prio_raw).to_string()
        };

        let mut proc_mask = 0usize;
        let mut sys_mask = 0usize;
        let affinity_mask = if GetProcessAffinityMask(handle, &mut proc_mask, &mut sys_mask).is_ok()
        {
            Some(proc_mask as u64)
        } else {
            None
        };

        let mut pmc = PROCESS_MEMORY_COUNTERS {
            cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
            ..Default::default()
        };
        let memory_mb = if GetProcessMemoryInfo(
            handle,
            &mut pmc,
            std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
        )
        .is_ok()
        {
            (pmc.WorkingSetSize as f64) / (1024.0 * 1024.0)
        } else {
            0.0
        };

        let _ = CloseHandle(handle);
        (priority_label, affinity_mask, memory_mb)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_cpu_topology_and_usage_detection() {
        let topo = scan_cpu_topology().expect("scan_cpu_topology should succeed on Windows");
        println!(
            "CPU: {} | {} MHz | Physical={} | Logical={} | Hybrid={} | CPPC={} | CCDs={}",
            topo.brand_name,
            topo.base_mhz,
            topo.physical_cores_count,
            topo.logical_threads_count,
            topo.is_hybrid,
            topo.cppc_detected,
            topo.ccd_domains.len()
        );
        for c in &topo.cores {
            println!(
                "  Core {:02}: {:?} | Eff={} Sched={} | CPPC Rank={} Golden={:?} | L1={}KB L2={}KB L3={}KB | Threads={:?}",
                c.core_index,
                c.core_kind,
                c.efficiency_class,
                c.scheduling_class,
                c.cppc_rank,
                c.golden_rank,
                c.l1_cache_kb,
                c.l2_cache_kb,
                c.l3_cache_kb,
                c.threads.iter().map(|t| (t.logical_index, t.is_smt, t.cpu_set_id)).collect::<Vec<_>>()
            );
        }

        assert!(topo.physical_cores_count >= 1);
        assert!(topo.logical_threads_count >= topo.physical_cores_count);
        assert!(!topo.cores.is_empty());

        let state = CpuManagerState::new(std::env::temp_dir().join("apexcore_cpu_test"));
        std::thread::sleep(std::time::Duration::from_millis(120));
        let usage = state.sample_usage().expect("sample_usage");
        println!(
            "Live CPU Usage: {:.1}% | Avg DPC: {:.2}% | Samples={}",
            usage.total_usage_pct,
            usage.avg_dpc_pct,
            usage.per_thread.len()
        );
        assert_eq!(usage.per_thread.len(), topo.logical_threads_count);

        let (pure_ids, pure_mask, _) = compute_target_cores(&topo, &WatchdogPreset::PurePhysical);
        assert_eq!(pure_ids.len(), topo.p_core_count);
        assert_ne!(pure_mask, 0);

        let (gold_ids, gold_mask, _) =
            compute_target_cores(&topo, &WatchdogPreset::GoldenCores { top_n: 2 });
        assert!(!gold_ids.is_empty());
        assert_ne!(gold_mask, 0);
    }

    #[test]
    fn hybrid_p_and_e_core_background_offload_targets_e_cores() {
        let hybrid_topo = CpuTopology {
            brand_name: "Simulated Hybrid CPU".into(),
            base_mhz: 3500,
            physical_cores_count: 4,
            logical_threads_count: 6,
            p_core_count: 2,
            e_core_count: 2,
            is_hybrid: true,
            cppc_detected: true,
            smt_enabled: true,
            ccd_domains: vec![CcdDomain {
                id: 0,
                l3_cache_kb: 24576,
                core_indices: vec![0, 2, 4, 5],
            }],
            cores: vec![
                PhysicalCoreInfo {
                    core_index: 0,
                    core_kind: CoreKind::PCore,
                    efficiency_class: 1,
                    scheduling_class: 6,
                    cppc_rank: 1,
                    is_golden: true,
                    golden_rank: Some(1),
                    ccd_index: 0,
                    numa_node_index: 0,
                    l1_cache_kb: 80,
                    l2_cache_kb: 2048,
                    l3_cache_kb: 24576,
                    threads: vec![
                        LogicalThreadInfo {
                            cpu_set_id: 256,
                            group: 0,
                            logical_index: 0,
                            core_index: 0,
                            is_smt: false,
                            efficiency_class: 1,
                            scheduling_class: 6,
                            last_level_cache_index: 0,
                            numa_node_index: 0,
                            parked: false,
                            real_time: false,
                        },
                        LogicalThreadInfo {
                            cpu_set_id: 257,
                            group: 0,
                            logical_index: 1,
                            core_index: 0,
                            is_smt: true,
                            efficiency_class: 1,
                            scheduling_class: 6,
                            last_level_cache_index: 0,
                            numa_node_index: 0,
                            parked: false,
                            real_time: false,
                        },
                    ],
                },
                PhysicalCoreInfo {
                    core_index: 2,
                    core_kind: CoreKind::PCore,
                    efficiency_class: 1,
                    scheduling_class: 5,
                    cppc_rank: 2,
                    is_golden: true,
                    golden_rank: Some(2),
                    ccd_index: 0,
                    numa_node_index: 0,
                    l1_cache_kb: 80,
                    l2_cache_kb: 2048,
                    l3_cache_kb: 24576,
                    threads: vec![
                        LogicalThreadInfo {
                            cpu_set_id: 258,
                            group: 0,
                            logical_index: 2,
                            core_index: 2,
                            is_smt: false,
                            efficiency_class: 1,
                            scheduling_class: 5,
                            last_level_cache_index: 0,
                            numa_node_index: 0,
                            parked: false,
                            real_time: false,
                        },
                        LogicalThreadInfo {
                            cpu_set_id: 259,
                            group: 0,
                            logical_index: 3,
                            core_index: 2,
                            is_smt: true,
                            efficiency_class: 1,
                            scheduling_class: 5,
                            last_level_cache_index: 0,
                            numa_node_index: 0,
                            parked: false,
                            real_time: false,
                        },
                    ],
                },
                PhysicalCoreInfo {
                    core_index: 4,
                    core_kind: CoreKind::ECore,
                    efficiency_class: 0,
                    scheduling_class: 1,
                    cppc_rank: 3,
                    is_golden: false,
                    golden_rank: None,
                    ccd_index: 0,
                    numa_node_index: 0,
                    l1_cache_kb: 96,
                    l2_cache_kb: 1024,
                    l3_cache_kb: 24576,
                    threads: vec![LogicalThreadInfo {
                        cpu_set_id: 260,
                        group: 0,
                        logical_index: 4,
                        core_index: 4,
                        is_smt: false,
                        efficiency_class: 0,
                        scheduling_class: 1,
                        last_level_cache_index: 0,
                        numa_node_index: 0,
                        parked: false,
                        real_time: false,
                    }],
                },
                PhysicalCoreInfo {
                    core_index: 5,
                    core_kind: CoreKind::ECore,
                    efficiency_class: 0,
                    scheduling_class: 0,
                    cppc_rank: 4,
                    is_golden: false,
                    golden_rank: None,
                    ccd_index: 0,
                    numa_node_index: 0,
                    l1_cache_kb: 96,
                    l2_cache_kb: 1024,
                    l3_cache_kb: 24576,
                    threads: vec![LogicalThreadInfo {
                        cpu_set_id: 261,
                        group: 0,
                        logical_index: 5,
                        core_index: 5,
                        is_smt: false,
                        efficiency_class: 0,
                        scheduling_class: 0,
                        last_level_cache_index: 0,
                        numa_node_index: 0,
                        parked: false,
                        real_time: false,
                    }],
                },
            ],
        };

        let (offload_ids, offload_mask, prio) =
            compute_target_cores(&hybrid_topo, &WatchdogPreset::BackgroundOffload);
        assert_eq!(offload_ids, vec![260, 261]);
        assert_eq!(offload_mask, (1 << 4) | (1 << 5));
        assert_eq!(prio, ProcessPriority::BelowNormal);

        let (pure_ids, pure_mask, pure_prio) =
            compute_target_cores(&hybrid_topo, &WatchdogPreset::PurePhysical);
        assert_eq!(pure_ids, vec![256, 258]);
        assert_eq!(pure_mask, (1 << 0) | (1 << 2));
        assert_eq!(pure_prio, ProcessPriority::High);
    }

    #[test]
    fn known_game_and_background_classifiers_work() {
        assert!(is_known_game_exe("CS2.EXE"));
        assert!(is_known_game_exe("VALORANT-Win64-Shipping.exe"));
        assert!(!is_known_game_exe("discord.exe"));

        assert!(is_known_background_exe("Discord.exe"));
        assert!(is_known_background_exe("chrome.exe"));
        assert!(!is_known_background_exe("cs2.exe"));

        assert!(is_fullscreen_game_candidate("MyIndieGame.exe", 640.0));
        assert!(!is_fullscreen_game_candidate("chrome.exe", 1200.0));
        assert!(!is_fullscreen_game_candidate("explorer.exe", 900.0));
        assert!(!is_fullscreen_game_candidate("tiny.exe", 50.0));

        let excl = vec!["obs64.exe".to_string(), "discord".to_string()];
        assert!(is_excluded_from_offload("OBS64.EXE", &excl, false));
        assert!(is_excluded_from_offload("Discord.exe", &excl, false));
        assert!(!is_excluded_from_offload("chrome.exe", &excl, false));
    }

    #[test]
    fn streamer_mode_protects_obs_and_discord_automatically() {
        let empty: Vec<String> = Vec::new();
        assert!(!is_excluded_from_offload("obs64.exe", &empty, false));
        assert!(!is_excluded_from_offload("Discord.exe", &empty, false));
        assert!(is_excluded_from_offload("obs64.exe", &empty, true));
        assert!(is_excluded_from_offload("Discord.exe", &empty, true));
        assert!(is_excluded_from_offload(
            "NVIDIA Broadcast.exe",
            &empty,
            true
        ));
        assert!(!is_excluded_from_offload("chrome.exe", &empty, true));
    }

    #[test]
    fn power_throttling_disables_and_restores_on_current_process() {
        use windows::Win32::System::Threading::GetCurrentProcess;
        let me = unsafe { GetCurrentProcess() };
        assert!(set_process_power_throttling(me, true));
        assert!(set_process_power_throttling(me, false));
    }
}
