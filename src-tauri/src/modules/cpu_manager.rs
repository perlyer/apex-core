use crate::modules::safety_vault::{
    lock_or_recover, nt_query_system_information, read_registry_value_raw, write_json_atomic,
    RegistryHive, RegistryValueData, SafetyVault,
};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::c_void;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, HANDLE, MAX_PATH, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::SystemInformation::{
    CacheData, CacheInstruction, CacheUnified, GetLogicalProcessorInformationEx,
    GetSystemCpuSetInformation, RelationCache, RelationProcessorCore, CACHE_RELATIONSHIP,
    PROCESSOR_RELATIONSHIP, SYSTEM_CPU_SET_INFORMATION, SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
};
use windows::Win32::System::Threading::{
    GetPriorityClass, GetProcessAffinityMask, OpenProcess, QueryFullProcessImageNameW,
    SetPriorityClass, SetProcessAffinityMask, SetProcessDefaultCpuSets,
    ABOVE_NORMAL_PRIORITY_CLASS, BELOW_NORMAL_PRIORITY_CLASS, HIGH_PRIORITY_CLASS,
    IDLE_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS, PROCESS_NAME_FORMAT,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, REALTIME_PRIORITY_CLASS,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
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

const ANTICHEAT_PROTECTED_EXES: &[&str] = &[
    // Riot Vanguard
    "valorant-win64-shipping.exe",
    "valorant.exe",
    "league of legends.exe",
    // EasyAntiCheat (EAC)
    "r5apex.exe",
    "fortniteclient-win64-shipping.exe",
    "rustclient.exe",
    "eldenring.exe",
    "squadgame.exe",
    "deadbydaylight-win64-shipping.exe",
    "discovery.exe",
    "lostark.exe",
    "haloinfinite.exe",
    "aces.exe",
    "huntgame.exe",
    "vrchat.exe",
    "starwarsbattlefrontii.exe",
    "paladins.exe",
    "smite.exe",
    // BattlEye
    "tslgame.exe",
    "pubg.exe",
    "escapefromtarkov.exe",
    "rainbowsix.exe",
    "rainbowsix_be.exe",
    "destiny2.exe",
    "dayz_x64.exe",
    "arma3_x64.exe",
    "shootergame.exe",
    "gta5.exe",
    "gta5_enhanced.exe",
    // Ricochet / EA AC / nProtect GameGuard
    "cod.exe",
    "modernwarfare.exe",
    "bf2042.exe",
    "fc24.exe",
    "fc25.exe",
    "helldivers2.exe",
];

const KERNEL_ANTICHEAT_PROCESSES: &[&str] = &[
    "vgc.exe",
    "vgtray.exe",
    "easyanticheat.exe",
    "easyanticheat_eos.exe",
    "beservice.exe",
    "bedaisy.exe",
    "faceitservice.exe",
    "faceitclient.exe",
    "eaanticheat.gameservice.exe",
    "eaanticheat.gameservicelauncher.exe",
    "gamemon.des",
    "gamemon64.des",
];

pub fn is_anticheat_protected_exe(exe: &str) -> bool {
    let lower = exe.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    ANTICHEAT_PROTECTED_EXES.contains(&lower.as_str())
        || KERNEL_ANTICHEAT_PROCESSES.contains(&lower.as_str())
        || lower.contains("easyanticheat")
        || lower.contains("battleye")
        || lower.contains("vanguard")
        || lower.contains("faceit")
}

fn is_faceit_ac_running(procs: &[RunningProcessInfo]) -> bool {
    procs.iter().any(|p| {
        let l = p.name.to_ascii_lowercase();
        l == "faceitservice.exe" || l == "faceitclient.exe"
    })
}

fn is_faceit_ac_running_live() -> bool {
    let mut found = false;
    let _ = for_each_toolhelp_process(|_pid, _threads, name| {
        let l = name.to_ascii_lowercase();
        if l == "faceitservice.exe" || l == "faceitclient.exe" {
            found = true;
        }
    });
    found
}

fn is_protected_in_context(exe: &str, faceit_running: bool) -> bool {
    is_anticheat_protected_exe(exe) || (faceit_running && exe.eq_ignore_ascii_case("cs2.exe"))
}

pub fn validate_manual_preset_target(
    requested_exe: &str,
    live_exe: &str,
    faceit_running: bool,
) -> Result<(), String> {
    if is_protected_in_context(requested_exe, faceit_running)
        || is_protected_in_context(live_exe, faceit_running)
    {
        return Err(format!(
            "Anti-Cheat Safe: skipped OpenProcess write on protected process {live_exe}."
        ));
    }
    if !live_exe.eq_ignore_ascii_case(requested_exe.trim()) {
        return Err(format!(
            "Process mismatch: PID now belongs to '{live_exe}' instead of '{}'. Refresh process list and retry.",
            requested_exe.trim()
        ));
    }
    Ok(())
}

pub(crate) fn query_process_image_path(pid: u32) -> Option<PathBuf> {
    if pid <= 4 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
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
            Some(PathBuf::from(full))
        } else {
            None
        }
    }
}

struct ToolhelpSnapshotGuard(HANDLE);

impl Drop for ToolhelpSnapshotGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

/// Shared Win32 Toolhelp32 process iterator with RAII `CloseHandle` cleanup.
pub(crate) fn for_each_toolhelp_process<F>(mut visitor: F) -> Result<(), String>
where
    F: FnMut(u32, u32, String),
{
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
            .map_err(|e| format!("CreateToolhelp32Snapshot failed: {e}"))?;
        let _guard = ToolhelpSnapshotGuard(snapshot);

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
                    visitor(pid, entry.cntThreads, name);
                }

                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
    }
    Ok(())
}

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PowerThrottlingMode {
    DisableForGame,
    EnableEcoQos,
    RestoreDefault,
}

#[link(name = "kernel32")]
extern "system" {
    fn SetProcessInformation(
        h_process: HANDLE,
        process_information_class: u32,
        process_information: *const c_void,
        process_information_size: u32,
    ) -> i32;
}

pub fn set_process_power_throttling_mode(handle: HANDLE, mode: PowerThrottlingMode) -> bool {
    let (control_mask, state_mask) = match mode {
        PowerThrottlingMode::DisableForGame => (PROCESS_POWER_THROTTLING_EXECUTION_SPEED, 0),
        PowerThrottlingMode::EnableEcoQos => (
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        ),
        PowerThrottlingMode::RestoreDefault => (0, 0),
    };
    let state = ProcessPowerThrottlingState {
        version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        control_mask,
        state_mask,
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
    #[serde(default)]
    pub protected_games: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoisyProcessInfo {
    pub pid: u32,
    pub name: String,
    pub memory_mb: f64,
    pub thread_count: u32,
    pub priority_label: String,
    pub is_offloaded: bool,
    pub is_excluded: bool,
}

#[derive(Debug, Clone)]
struct OriginalProcessState {
    exe_name: String,
    original_priority_class: u32,
    original_affinity_mask: Option<usize>,
    is_game: bool,
    manual: bool,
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
        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(hmon, &mut mi).as_bool() {
            return None;
        }
        let mon_w = (mi.rcMonitor.right as i64) - (mi.rcMonitor.left as i64);
        let mon_h = (mi.rcMonitor.bottom as i64) - (mi.rcMonitor.top as i64);
        if mon_w <= 0 || mon_h <= 0 {
            return None;
        }
        let win_w = (rect.right as i64) - (rect.left as i64);
        let win_h = (rect.bottom as i64) - (rect.top as i64);
        if win_w * 100 >= mon_w * 95 && win_h * 100 >= mon_h * 95 {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid > 4 {
                return Some(pid);
            }
        }
        None
    }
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
    #[serde(default)]
    pub group: u16,
    pub core_index: u8,
    #[serde(default)]
    pub display_index: usize,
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
    #[serde(default)]
    pub is_vcache: bool,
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
    #[serde(default)]
    pub has_vcache_ccd: bool,
    #[serde(default)]
    pub vcache_ccd_id: Option<u8>,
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
    #[serde(rename = "vcache_ccd", alias = "v_cache_ccd")]
    VCacheCcd,
    AllPCores,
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
            Self::VCacheCcd => "3D V-Cache CCD".to_string(),
            Self::AllPCores => "All P-Cores (SMT ON)".to_string(),
            Self::GoldenCores { top_n } => format!("Golden Cores Priority (Top {top_n})"),
            Self::BackgroundOffload => "Background Offload (EcoQoS)".to_string(),
            Self::Custom {
                logical_indices, ..
            } => format!("Custom ({} threads)", logical_indices.len()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActiveGameProfile {
    pub exe_name: String,
    pub timer_ms_override: Option<f64>,
    pub power_plan_override: Option<String>,
    pub offload_background: Option<bool>,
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
    #[serde(default)]
    pub timer_ms_override: Option<f64>,
    #[serde(default)]
    pub power_plan_override: Option<String>,
    #[serde(default)]
    pub offload_background: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunningProcessInfo {
    pub pid: u32,
    pub name: String,
    pub thread_count: u32,
    pub memory_mb: f64,
    pub priority_label: String,
    pub affinity_mask: Option<u64>,
    pub affinity_mask_hex: Option<String>,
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
    dry_run_logged_pids: Mutex<HashSet<(u32, String)>>,
    active_gaming_match: Mutex<Option<String>>,
    modified_pids: Mutex<HashMap<u32, OriginalProcessState>>,
    denied_pids: Mutex<HashMap<u32, String>>,
    smart_activity: Mutex<SmartActivitySnapshot>,
    session_boosted_games: Mutex<HashMap<String, String>>,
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
            has_vcache_ccd: false,
            vcache_ccd_id: None,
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
            dry_run_logged_pids: Mutex::new(HashSet::new()),
            active_gaming_match: Mutex::new(None),
            modified_pids: Mutex::new(HashMap::new()),
            denied_pids: Mutex::new(HashMap::new()),
            smart_activity: Mutex::new(SmartActivitySnapshot::default()),
            session_boosted_games: Mutex::new(HashMap::new()),
        }
    }

    pub fn get_topology(&self) -> CpuTopology {
        lock_or_recover(&self.topology).clone()
    }

    pub fn refresh_topology(&self) -> Result<CpuTopology, String> {
        let topo = scan_cpu_topology()?;
        *lock_or_recover(&self.topology) = topo.clone();
        Ok(topo)
    }

    pub fn sample_usage(&self) -> Result<CpuUsageSnapshot, String> {
        let count = lock_or_recover(&self.topology).logical_threads_count;
        let current = read_raw_perf_counters(count)?;
        let mut prev = lock_or_recover(&self.prev_perf);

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
            watchdog_enabled: *lock_or_recover(&self.watchdog_enabled),
            active_gaming_rule_match: lock_or_recover(&self.active_gaming_match).clone(),
            rules: lock_or_recover(&self.rules).clone(),
        }
    }

    pub fn set_watchdog_enabled(
        &self,
        enabled: bool,
        safety: &SafetyVault,
    ) -> WatchdogStateSnapshot {
        *lock_or_recover(&self.watchdog_enabled) = enabled;
        if !enabled {
            *lock_or_recover(&self.active_gaming_match) = None;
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

        let mut rules = lock_or_recover(&self.rules);
        let mut next_rules = rules.clone();
        if let Some(existing) = next_rules
            .iter_mut()
            .find(|r| r.id == rule.id || r.exe_name.eq_ignore_ascii_case(&rule.exe_name))
        {
            rule.id = existing.id.clone();
            *existing = rule.clone();
        } else {
            next_rules.push(rule.clone());
        }

        if safety.is_dry_run() {
            safety.record_log(
                "cpu",
                "Saved Watchdog Rule (Dry-Run)",
                &rule.exe_name,
                true,
                true,
                format!(
                    "[SIMULATED] Preset: {} (enabled={}) — watchdog_rules.json untouched",
                    rule.preset.label(),
                    rule.enabled
                ),
            );
            return Ok(rules.clone());
        }

        self.save_rules_locked(&next_rules)?;
        *rules = next_rules.clone();
        // Clear applied PID cache so updated rule applies immediately
        lock_or_recover(&self.applied_pids).clear();

        safety.record_log(
            "cpu",
            "Saved Watchdog Rule",
            &rule.exe_name,
            false,
            true,
            format!("Preset: {} (enabled={})", rule.preset.label(), rule.enabled),
        );
        Ok(next_rules)
    }

    pub fn delete_rule(
        &self,
        rule_id: &str,
        safety: &SafetyVault,
    ) -> Result<Vec<WatchdogRule>, String> {
        let mut rules = lock_or_recover(&self.rules);
        if safety.is_dry_run() {
            safety.record_log(
                "cpu",
                "Deleted Watchdog Rule (Dry-Run)",
                rule_id,
                true,
                true,
                "[SIMULATED] Would remove rule from watchdog_rules.json".to_string(),
            );
            return Ok(rules.clone());
        }

        let mut next_rules = rules.clone();
        next_rules.retain(|r| r.id != rule_id);
        self.save_rules_locked(&next_rules)?;
        *rules = next_rules.clone();
        safety.record_log(
            "cpu",
            "Deleted Watchdog Rule",
            rule_id,
            false,
            true,
            "Removed rule from watchdog_rules.json".to_string(),
        );
        Ok(next_rules)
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

        let mut rules = lock_or_recover(&self.rules);
        if safety.is_dry_run() {
            safety.record_log(
                "cpu",
                "Imported Watchdog Rules (Dry-Run)",
                "watchdog_rules.json",
                true,
                true,
                format!(
                    "[SIMULATED] Would load {} rule(s) from imported profile bundle",
                    sanitized.len()
                ),
            );
            return Ok(rules.clone());
        }

        self.save_rules_locked(&sanitized)?;
        *rules = sanitized.clone();
        lock_or_recover(&self.applied_pids).clear();

        safety.record_log(
            "cpu",
            "Imported Watchdog Rules",
            "watchdog_rules.json",
            false,
            true,
            format!(
                "Loaded {} rule(s) from imported profile bundle",
                rules.len()
            ),
        );
        Ok(sanitized)
    }

    pub fn clear_dry_run_tracking(&self) {
        lock_or_recover(&self.dry_run_logged_pids).clear();
    }

    fn save_rules_locked(&self, rules: &[WatchdogRule]) -> Result<(), String> {
        let json = serde_json::to_string_pretty(rules)
            .map_err(|e| format!("Failed to serialize rules: {e}"))?;
        write_json_atomic(&self.rules_path, json.as_bytes())
            .map_err(|e| format!("Failed to write watchdog_rules.json: {e}"))
    }

    pub fn list_processes(&self) -> Result<Vec<RunningProcessInfo>, String> {
        let rules = lock_or_recover(&self.rules).clone();
        enumerate_running_processes(&rules)
    }

    pub fn list_noisy_background_processes(
        &self,
        exclusions: &[String],
        streamer_mode: bool,
    ) -> Result<Vec<NoisyProcessInfo>, String> {
        let rules = lock_or_recover(&self.rules).clone();
        let procs = self.list_processes()?;
        let mods = lock_or_recover(&self.modified_pids);
        let mut out: Vec<NoisyProcessInfo> = procs
            .into_iter()
            .filter(|p| {
                let lower = p.name.to_ascii_lowercase();
                if lower == "apexcore.exe"
                    || lower == "memory compression"
                    || lower == "registry"
                    || lower == "system"
                    || lower == "dwm.exe"
                    || lower == "explorer.exe"
                    || lower == "svchost.exe"
                    || lower == "csrss.exe"
                    || lower == "lsass.exe"
                    || lower == "wininit.exe"
                    || lower == "services.exe"
                    || lower == "msmpeng.exe"
                    || is_known_game_exe(&p.name)
                    || rules.iter().any(|r| {
                        r.enabled
                            && r.trigger_gaming_timer
                            && r.exe_name.eq_ignore_ascii_case(&p.name)
                    })
                {
                    return false;
                }
                p.memory_mb >= 40.0
            })
            .map(|p| {
                let is_offloaded = matches!(mods.get(&p.pid), Some(s) if !s.is_game);
                let is_excluded = is_excluded_from_offload(&p.name, exclusions, streamer_mode);
                NoisyProcessInfo {
                    pid: p.pid,
                    name: p.name,
                    memory_mb: p.memory_mb,
                    thread_count: p.thread_count,
                    priority_label: p.priority_label,
                    is_offloaded,
                    is_excluded,
                }
            })
            .collect();
        out.sort_by(|a, b| b.memory_mb.total_cmp(&a.memory_mb));
        out.truncate(8);
        Ok(out)
    }

    pub fn detect_any_running_game(&self, smart_detect: bool) -> Option<String> {
        let rules_snapshot = lock_or_recover(&self.rules).clone();
        let Ok(procs) = enumerate_running_processes(&rules_snapshot) else {
            return None;
        };
        self.detect_any_running_game_in_list(&procs, &rules_snapshot, smart_detect)
    }

    pub fn resolve_active_game_profile_in_list(
        &self,
        procs: &[RunningProcessInfo],
        rules_snapshot: &[WatchdogRule],
    ) -> Option<ActiveGameProfile> {
        for proc in procs {
            if let Some(rule) = rules_snapshot.iter().find(|r| {
                r.enabled
                    && r.exe_name.eq_ignore_ascii_case(&proc.name)
                    && (r.timer_ms_override.is_some()
                        || r.power_plan_override.is_some()
                        || r.offload_background.is_some())
            }) {
                return Some(ActiveGameProfile {
                    exe_name: proc.name.clone(),
                    timer_ms_override: rule.timer_ms_override,
                    power_plan_override: rule.power_plan_override.clone(),
                    offload_background: rule.offload_background,
                });
            }
        }
        None
    }

    pub fn detect_any_running_game_in_list(
        &self,
        procs: &[RunningProcessInfo],
        rules_snapshot: &[WatchdogRule],
        smart_detect: bool,
    ) -> Option<String> {
        let game_rules: Vec<&WatchdogRule> = rules_snapshot
            .iter()
            .filter(|r| r.enabled && r.trigger_gaming_timer)
            .collect();

        for proc in procs {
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

        for proc in procs {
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
        lock_or_recover(&self.smart_activity).clone()
    }

    pub fn session_boosted_games_count(&self) -> usize {
        lock_or_recover(&self.session_boosted_games).len()
    }

    pub fn session_boosted_games_list(&self) -> Vec<String> {
        let mut names: Vec<String> = lock_or_recover(&self.session_boosted_games)
            .values()
            .cloned()
            .collect();
        names.sort_by_key(|a| a.to_ascii_lowercase());
        names
    }

    pub fn reset_session_boosted_games(&self) {
        lock_or_recover(&self.session_boosted_games).clear();
    }

    pub fn tick_smart_boost(
        &self,
        smart_game_detect: bool,
        smart_bg_offload: bool,
        offload_exclusions: &[String],
        streamer_mode: bool,
        safety: &SafetyVault,
    ) -> SmartActivitySnapshot {
        let rules_snapshot = lock_or_recover(&self.rules).clone();
        let Ok(procs) = enumerate_running_processes(&rules_snapshot) else {
            return self.get_smart_activity();
        };
        self.tick_smart_boost_with_list(
            &procs,
            &rules_snapshot,
            smart_game_detect,
            smart_bg_offload,
            offload_exclusions,
            streamer_mode,
            safety,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn tick_smart_boost_with_list(
        &self,
        procs: &[RunningProcessInfo],
        rules_snapshot: &[WatchdogRule],
        smart_game_detect: bool,
        smart_bg_offload: bool,
        offload_exclusions: &[String],
        streamer_mode: bool,
        safety: &SafetyVault,
    ) -> SmartActivitySnapshot {
        let _ = self.tick_watchdog_with_list(procs, rules_snapshot, safety);
        let enabled = *lock_or_recover(&self.watchdog_enabled);
        if !enabled {
            let empty = SmartActivitySnapshot::default();
            *lock_or_recover(&self.smart_activity) = empty.clone();
            return empty;
        }

        let dry_run = safety.is_dry_run();
        let live_pid_set: HashSet<u32> = procs.iter().map(|p| p.pid).collect();
        lock_or_recover(&self.modified_pids).retain(|pid, _| live_pid_set.contains(pid));
        lock_or_recover(&self.dry_run_logged_pids).retain(|(pid, _)| live_pid_set.contains(pid));
        lock_or_recover(&self.denied_pids).retain(|pid, _| live_pid_set.contains(pid));

        let fg_pid = if smart_game_detect {
            detect_foreground_fullscreen_pid()
        } else {
            None
        };
        let topo = self.get_topology();

        if !smart_bg_offload {
            let bg_to_restore: Vec<(u32, OriginalProcessState)> = {
                let mut mods = lock_or_recover(&self.modified_pids);
                let bg_pids: Vec<u32> = mods
                    .iter()
                    .filter(|(_, s)| !s.is_game && !s.manual)
                    .map(|(pid, _)| *pid)
                    .collect();
                bg_pids
                    .into_iter()
                    .filter_map(|pid| mods.remove(&pid).map(|orig| (pid, orig)))
                    .collect()
            };
            for (pid, orig) in bg_to_restore {
                let _ = restore_process_defaults(pid, &orig, &topo, safety);
            }
        }

        let default_game_preset = if topo.has_vcache_ccd {
            WatchdogPreset::VCacheCcd
        } else {
            WatchdogPreset::PurePhysical
        };

        let mut games_seen: Vec<String> = Vec::new();
        let mut offload_seen: Vec<String> = Vec::new();
        let mut protected_seen: Vec<String> = Vec::new();
        let faceit_running = is_faceit_ac_running(procs);

        for proc in procs {
            let matched_user_rule = rules_snapshot
                .iter()
                .find(|r| r.enabled && r.exe_name.eq_ignore_ascii_case(&proc.name));

            if let Some(rule) = matched_user_rule {
                match rule.preset {
                    WatchdogPreset::BackgroundOffload => {
                        if !is_protected_in_context(&proc.name, faceit_running)
                            && !offload_seen
                                .iter()
                                .any(|x| x.eq_ignore_ascii_case(&proc.name))
                        {
                            offload_seen.push(proc.name.clone());
                        }
                    }
                    _ => {
                        if rule.trigger_gaming_timer {
                            let is_protected = is_protected_in_context(&proc.name, faceit_running)
                                || lock_or_recover(&self.denied_pids).contains_key(&proc.pid);
                            lock_or_recover(&self.session_boosted_games)
                                .entry(proc.name.to_ascii_lowercase())
                                .or_insert_with(|| proc.name.clone());
                            if is_protected {
                                if !protected_seen
                                    .iter()
                                    .any(|x| x.eq_ignore_ascii_case(&proc.name))
                                {
                                    protected_seen.push(proc.name.clone());
                                }
                            } else if !games_seen
                                .iter()
                                .any(|x| x.eq_ignore_ascii_case(&proc.name))
                            {
                                games_seen.push(proc.name.clone());
                            }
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
                let is_known_ac = is_protected_in_context(&proc.name, faceit_running);
                let already_denied = lock_or_recover(&self.denied_pids).contains_key(&proc.pid);
                if is_known_ac || already_denied {
                    lock_or_recover(&self.session_boosted_games)
                        .entry(proc.name.to_ascii_lowercase())
                        .or_insert_with(|| proc.name.clone());
                    if is_known_ac && !already_denied {
                        lock_or_recover(&self.denied_pids).insert(proc.pid, proc.name.clone());
                        safety.record_log(
                            "cpu",
                            "Anti-Cheat Safe (Skipped OpenProcess Write)",
                            &format!("PID {} ({})", proc.pid, proc.name),
                            safety.is_dry_run(),
                            true,
                            "Recognized kernel anti-cheat title; skipped OpenProcess write handle and optimizing OS environment instead.".to_string(),
                        );
                    }
                    if !protected_seen
                        .iter()
                        .any(|x| x.eq_ignore_ascii_case(&proc.name))
                    {
                        protected_seen.push(proc.name.clone());
                    }
                    continue;
                }

                if !games_seen
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&proc.name))
                {
                    games_seen.push(proc.name.clone());
                }
                lock_or_recover(&self.session_boosted_games)
                    .entry(proc.name.to_ascii_lowercase())
                    .or_insert_with(|| proc.name.clone());

                let smart_key = (proc.pid, "__smart_game__".to_string());
                let already = if dry_run {
                    lock_or_recover(&self.dry_run_logged_pids).contains(&smart_key)
                } else {
                    lock_or_recover(&self.modified_pids).contains_key(&proc.pid)
                };
                if !already {
                    match apply_process_rule_capturing(
                        proc.pid,
                        &proc.name,
                        &default_game_preset,
                        &topo,
                        safety,
                        true,
                    ) {
                        Ok((_, orig)) => {
                            if dry_run {
                                lock_or_recover(&self.dry_run_logged_pids).insert(smart_key);
                            } else {
                                lock_or_recover(&self.modified_pids).insert(proc.pid, orig);
                            }
                        }
                        Err((is_access_denied, _)) if is_access_denied => {
                            lock_or_recover(&self.denied_pids).insert(proc.pid, proc.name.clone());
                            safety.record_log(
                                "cpu",
                                "Anti-Cheat Protected Process",
                                &format!("PID {} ({})", proc.pid, proc.name),
                                false,
                                true,
                                "OpenProcess denied by anti-cheat; skipping direct affinity edits and optimizing OS environment instead.".to_string(),
                            );
                            if !protected_seen
                                .iter()
                                .any(|x| x.eq_ignore_ascii_case(&proc.name))
                            {
                                protected_seen.push(proc.name.clone());
                            }
                            games_seen.retain(|x| !x.eq_ignore_ascii_case(&proc.name));
                        }
                        Err(_) => {}
                    }
                }
                continue;
            }

            if smart_bg_offload && is_known_background_exe(&proc.name) {
                if is_excluded_from_offload(&proc.name, offload_exclusions, streamer_mode) {
                    let prev_state = {
                        let mut mods = lock_or_recover(&self.modified_pids);
                        if matches!(mods.get(&proc.pid), Some(s) if !s.is_game && !s.manual) {
                            mods.remove(&proc.pid)
                        } else {
                            None
                        }
                    };
                    if let Some(orig) = prev_state {
                        let _ = restore_process_defaults(proc.pid, &orig, &topo, safety);
                    }
                    continue;
                }
                if lock_or_recover(&self.denied_pids).contains_key(&proc.pid) {
                    continue;
                }
                if !offload_seen
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&proc.name))
                {
                    offload_seen.push(proc.name.clone());
                }
                let offload_key = (proc.pid, "__smart_offload__".to_string());
                let already = if dry_run {
                    lock_or_recover(&self.dry_run_logged_pids).contains(&offload_key)
                } else {
                    lock_or_recover(&self.modified_pids).contains_key(&proc.pid)
                };
                if !already {
                    match apply_process_rule_capturing(
                        proc.pid,
                        &proc.name,
                        &WatchdogPreset::BackgroundOffload,
                        &topo,
                        safety,
                        false,
                    ) {
                        Ok((_, orig)) => {
                            if dry_run {
                                lock_or_recover(&self.dry_run_logged_pids).insert(offload_key);
                            } else {
                                lock_or_recover(&self.modified_pids).insert(proc.pid, orig);
                            }
                        }
                        Err((is_access_denied, _)) if is_access_denied => {
                            lock_or_recover(&self.denied_pids).insert(proc.pid, proc.name.clone());
                        }
                        Err(_) => {}
                    }
                }
            }
        }

        let snap = SmartActivitySnapshot {
            boosted_games: games_seen,
            offloaded_apps: offload_seen,
            protected_games: protected_seen,
        };
        *lock_or_recover(&self.smart_activity) = snap.clone();
        snap
    }

    pub fn restore_all_modified_processes(&self, safety: &SafetyVault) -> usize {
        // `modified_pids` and `applied_pids` only contain genuinely Live-modified PIDs,
        // so always restore OS scheduling even if Dry-Run was toggled on afterward.
        let entries: Vec<(u32, OriginalProcessState)> =
            lock_or_recover(&self.modified_pids).drain().collect();
        let applied_rules_entries: Vec<u32> = lock_or_recover(&self.applied_pids)
            .drain()
            .map(|(pid, _)| pid)
            .collect();
        lock_or_recover(&self.dry_run_logged_pids).clear();

        *lock_or_recover(&self.smart_activity) = SmartActivitySnapshot::default();
        *lock_or_recover(&self.active_gaming_match) = None;

        let topo = self.get_topology();
        let mut seen = HashSet::new();
        let mut restored = 0usize;

        for (pid, orig) in entries {
            if seen.insert(pid) && restore_process_defaults(pid, &orig, &topo, safety).is_ok() {
                restored += 1;
            }
        }
        for pid in applied_rules_entries {
            let fallback = OriginalProcessState {
                exe_name: "watchdog".to_string(),
                original_priority_class: NORMAL_PRIORITY_CLASS.0,
                original_affinity_mask: None,
                is_game: true,
                manual: false,
            };
            if seen.insert(pid) && restore_process_defaults(pid, &fallback, &topo, safety).is_ok() {
                restored += 1;
            }
        }
        restored
    }

    pub fn is_pid_offloaded(&self, pid: u32) -> bool {
        matches!(
            lock_or_recover(&self.modified_pids).get(&pid),
            Some(s) if !s.is_game
        )
    }

    pub fn restore_pid(&self, pid: u32, safety: &SafetyVault) -> Result<String, String> {
        let topo = self.get_topology();
        if safety.is_dry_run() {
            let msg = format!("[SIMULATED] Restored PID {} to default scheduling", pid);
            safety.record_log(
                "cpu",
                "Restored Process Scheduling",
                &format!("PID {pid}"),
                true,
                true,
                msg.clone(),
            );
            return Ok(msg);
        }

        let orig = lock_or_recover(&self.modified_pids).remove(&pid);
        lock_or_recover(&self.applied_pids).retain(|(p, _)| *p != pid);
        if let Some(orig) = orig {
            let exe = orig.exe_name.clone();
            restore_process_defaults(pid, &orig, &topo, safety)?;
            Ok(format!("Restored PID {pid} ({exe}) to default scheduling"))
        } else {
            Ok(format!("PID {pid} already at default scheduling"))
        }
    }

    pub fn restore_offloaded_by_exe(&self, exe_name: &str, safety: &SafetyVault) -> usize {
        if safety.is_dry_run() {
            return 0;
        }
        let targets: Vec<(u32, OriginalProcessState)> = {
            let mut mods = lock_or_recover(&self.modified_pids);
            let pids: Vec<u32> = mods
                .iter()
                .filter(|(_, s)| !s.is_game && s.exe_name.eq_ignore_ascii_case(exe_name))
                .map(|(pid, _)| *pid)
                .collect();
            pids.into_iter()
                .filter_map(|pid| mods.remove(&pid).map(|orig| (pid, orig)))
                .collect()
        };
        let topo = self.get_topology();
        let mut restored = 0usize;
        for (pid, orig) in targets {
            lock_or_recover(&self.applied_pids).retain(|(p, _)| *p != pid);
            if restore_process_defaults(pid, &orig, &topo, safety).is_ok() {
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
        let faceit_running = is_faceit_ac_running_live();
        if is_protected_in_context(exe_name, faceit_running) {
            let msg = format!(
                "Anti-Cheat Safe: skipped OpenProcess write on protected process {exe_name} (PID {pid})."
            );
            safety.record_log(
                "cpu",
                "Anti-Cheat Safe (Skipped OpenProcess Write)",
                &format!("PID {pid} ({exe_name})"),
                safety.is_dry_run(),
                true,
                msg.clone(),
            );
            return Err(msg);
        }

        let effective_exe = if !safety.is_dry_run() {
            let Some(live_path) = query_process_image_path(pid) else {
                return Err(format!(
                    "Process PID {pid} ({exe_name}) exited or cannot be inspected read-only."
                ));
            };
            let live_exe = live_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            if let Err(err) = validate_manual_preset_target(exe_name, &live_exe, faceit_running) {
                safety.record_log(
                    "cpu",
                    "Anti-Cheat Safe (Skipped OpenProcess Write)",
                    &format!("PID {pid} ({live_exe})"),
                    false,
                    true,
                    err.clone(),
                );
                return Err(err);
            }
            live_exe
        } else {
            exe_name.to_string()
        };

        let topo = self.get_topology();
        let is_game = !matches!(preset, WatchdogPreset::BackgroundOffload);
        match apply_process_rule_capturing(pid, &effective_exe, preset, &topo, safety, is_game) {
            Ok((msg, orig)) => {
                if !safety.is_dry_run() {
                    let mut mods = lock_or_recover(&self.modified_pids);
                    mods.entry(pid)
                        .and_modify(|existing| {
                            existing.is_game = is_game;
                            existing.manual = true;
                        })
                        .or_insert_with(|| {
                            let mut s = orig;
                            s.manual = true;
                            s
                        });
                }
                Ok(msg)
            }
            Err((_, err)) => Err(err),
        }
    }

    pub fn tick_watchdog_with_list(
        &self,
        procs: &[RunningProcessInfo],
        rules_snapshot: &[WatchdogRule],
        safety: &SafetyVault,
    ) -> Option<String> {
        let enabled = *lock_or_recover(&self.watchdog_enabled);
        if !enabled {
            return None;
        }
        if rules_snapshot.is_empty() {
            *lock_or_recover(&self.active_gaming_match) = None;
            return None;
        }

        let dry_run = safety.is_dry_run();
        let live_pid_set: HashSet<u32> = procs.iter().map(|p| p.pid).collect();
        lock_or_recover(&self.applied_pids).retain(|(pid, _)| live_pid_set.contains(pid));
        lock_or_recover(&self.dry_run_logged_pids).retain(|(pid, _)| live_pid_set.contains(pid));
        lock_or_recover(&self.denied_pids).retain(|pid, _| live_pid_set.contains(pid));

        let topo = self.get_topology();
        let faceit_running = is_faceit_ac_running(procs);
        let mut active_gaming_exe: Option<String> = None;
        let mut updated_rule_timestamps: Vec<(String, u32)> = Vec::new();

        for proc in procs {
            for rule in rules_snapshot.iter().filter(|r| r.enabled) {
                if proc.name.eq_ignore_ascii_case(&rule.exe_name) {
                    if rule.trigger_gaming_timer && active_gaming_exe.is_none() {
                        active_gaming_exe = Some(proc.name.clone());
                    }

                    if is_protected_in_context(&proc.name, faceit_running) {
                        let newly_marked = lock_or_recover(&self.denied_pids)
                            .insert(proc.pid, proc.name.clone())
                            .is_none();
                        if newly_marked {
                            safety.record_log(
                                "cpu",
                                "Anti-Cheat Safe (Skipped OpenProcess Write)",
                                &format!("PID {} ({})", proc.pid, proc.name),
                                dry_run,
                                true,
                                "Recognized kernel anti-cheat title; skipped Watchdog OpenProcess write handle.".to_string(),
                            );
                        }
                        continue;
                    }

                    let key = (proc.pid, rule.id.clone());
                    let already_applied = if dry_run {
                        lock_or_recover(&self.dry_run_logged_pids).contains(&key)
                    } else {
                        lock_or_recover(&self.applied_pids).contains(&key)
                    };
                    let is_denied = lock_or_recover(&self.denied_pids).contains_key(&proc.pid);

                    if !already_applied && !is_denied {
                        let is_game = !matches!(rule.preset, WatchdogPreset::BackgroundOffload);
                        match apply_process_rule_capturing(
                            proc.pid,
                            &proc.name,
                            &rule.preset,
                            &topo,
                            safety,
                            is_game,
                        ) {
                            Ok((_, orig)) => {
                                if dry_run {
                                    lock_or_recover(&self.dry_run_logged_pids).insert(key);
                                } else {
                                    lock_or_recover(&self.applied_pids).insert(key);
                                    lock_or_recover(&self.modified_pids)
                                        .entry(proc.pid)
                                        .or_insert(orig);
                                    updated_rule_timestamps.push((rule.id.clone(), proc.pid));
                                }
                            }
                            Err((is_access_denied, _)) if is_access_denied => {
                                lock_or_recover(&self.denied_pids)
                                    .insert(proc.pid, proc.name.clone());
                            }
                            Err(_) => {}
                        }
                    }
                }
            }
        }

        if !dry_run && !updated_rule_timestamps.is_empty() {
            let now_str = Local::now().format("%H:%M:%S").to_string();
            let mut rules = lock_or_recover(&self.rules);
            for (rid, pid) in updated_rule_timestamps {
                if let Some(r) = rules.iter_mut().find(|r| r.id == rid) {
                    r.last_applied = Some(now_str.clone());
                    r.last_pid = Some(pid);
                }
            }
            let _ = self.save_rules_locked(&rules);
        }

        *lock_or_recover(&self.active_gaming_match) = active_gaming_exe.clone();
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
    for ((group, core_idx), mut threads) in grouped {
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
            group,
            core_index: core_idx,
            display_index: 0,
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

    // Rank physical cores descending by (efficiency_class, scheduling_class), tie-break ascending (group, core_index)
    let mut rank_order: Vec<usize> = (0..cores.len()).collect();
    rank_order.sort_by(|&a, &b| {
        cores[b]
            .efficiency_class
            .cmp(&cores[a].efficiency_class)
            .then_with(|| cores[b].scheduling_class.cmp(&cores[a].scheduling_class))
            .then_with(|| cores[a].group.cmp(&cores[b].group))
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

    // Re-sort physical cores in (group, core_index) order and assign sequential display indices
    cores.sort_by_key(|c| (c.group, c.core_index));
    for (idx, core) in cores.iter_mut().enumerate() {
        core.display_index = idx;
    }

    // Group into CCD / L3 domains keyed by (group, raw_llc_index) so >64-thread multi-group CPUs
    // never collide across processor groups, and detect asymmetric 3D V-Cache CCD (Dual-CCD X3D).
    let (ccd_domains, vcache_ccd_id) = build_ccd_domains(&mut cores);
    let has_vcache_ccd = vcache_ccd_id.is_some();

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
        has_vcache_ccd,
        vcache_ccd_id,
        ccd_domains,
        cores,
    })
}

fn build_ccd_domains(cores: &mut [PhysicalCoreInfo]) -> (Vec<CcdDomain>, Option<u8>) {
    let mut key_to_domain_id: BTreeMap<(u16, u8), u8> = BTreeMap::new();
    for core in cores.iter() {
        let next_id = key_to_domain_id.len().min(u8::MAX as usize) as u8;
        key_to_domain_id
            .entry((core.group, core.ccd_index))
            .or_insert(next_id);
    }

    let mut ccd_map: BTreeMap<u8, (u32, Vec<u8>)> = BTreeMap::new();
    for core in cores.iter_mut() {
        let domain_id = *key_to_domain_id
            .get(&(core.group, core.ccd_index))
            .unwrap_or(&core.ccd_index);
        core.ccd_index = domain_id;
        let entry = ccd_map
            .entry(domain_id)
            .or_insert((core.l3_cache_kb, Vec::new()));
        entry.0 = entry.0.max(core.l3_cache_kb);
        entry.1.push(core.core_index);
    }

    let min_l3 = ccd_map.values().map(|(l3, _)| *l3).min().unwrap_or(0);
    let max_l3 = ccd_map.values().map(|(l3, _)| *l3).max().unwrap_or(0);
    let asymmetric_vcache = ccd_map.len() >= 2 && min_l3 > 0 && max_l3 >= min_l3.saturating_mul(2);

    let ccd_domains: Vec<CcdDomain> = ccd_map
        .into_iter()
        .map(|(id, (l3_cache_kb, core_indices))| CcdDomain {
            id,
            l3_cache_kb,
            core_indices,
            is_vcache: asymmetric_vcache && l3_cache_kb == max_l3,
        })
        .collect();
    let vcache_ccd_id = ccd_domains.iter().find(|d| d.is_vcache).map(|d| d.id);
    (ccd_domains, vcache_ccd_id)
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

        let word_count = (required_len as usize).div_ceil(std::mem::size_of::<u64>());
        let mut words = vec![0u64; word_count];
        let buf_cap = (words.len() * std::mem::size_of::<u64>()) as u32;
        let ok = GetSystemCpuSetInformation(
            Some(words.as_mut_ptr() as *mut SYSTEM_CPU_SET_INFORMATION),
            buf_cap,
            &mut required_len,
            HANDLE::default(),
            0,
        );
        if !ok.as_bool() {
            return Err("GetSystemCpuSetInformation failed.".into());
        }

        let bytes_ptr = words.as_ptr() as *const u8;
        let returned_len = (required_len as usize).min(buf_cap as usize);
        let size_off = std::mem::offset_of!(SYSTEM_CPU_SET_INFORMATION, Size);
        let min_entry_size = std::mem::size_of::<SYSTEM_CPU_SET_INFORMATION>();

        let mut result = Vec::new();
        let mut offset = 0usize;
        while offset + size_off + std::mem::size_of::<u32>() <= returned_len {
            let entry_ptr = bytes_ptr.add(offset);
            let entry_size =
                std::ptr::read_unaligned(entry_ptr.add(size_off) as *const u32) as usize;
            if entry_size < min_entry_size || offset.saturating_add(entry_size) > returned_len {
                break;
            }
            let entry = std::ptr::read_unaligned(entry_ptr as *const SYSTEM_CPU_SET_INFORMATION);
            let cs = entry.Anonymous.CpuSet;
            let flags = cs.Anonymous1.AllFlags;
            result.push(LogicalThreadInfo {
                cpu_set_id: cs.Id,
                group: cs.Group,
                logical_index: (cs.Group as u32) * 64 + (cs.LogicalProcessorIndex as u32),
                core_index: cs.CoreIndex,
                is_smt: false,
                efficiency_class: cs.EfficiencyClass,
                scheduling_class: cs.Anonymous2.SchedulingClass,
                last_level_cache_index: cs.LastLevelCacheIndex,
                numa_node_index: cs.NumaNodeIndex,
                parked: (flags & 0x01) != 0,
                real_time: (flags & 0x08) != 0,
            });
            offset += entry_size;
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
    let size_off = std::mem::offset_of!(SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX, Size);
    let anon_off = std::mem::offset_of!(SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX, Anonymous);

    unsafe {
        // 1. RelationProcessorCore
        let mut len = 0u32;
        let _ = GetLogicalProcessorInformationEx(RelationProcessorCore, None, &mut len);
        if len > 0 {
            let word_count = (len as usize).div_ceil(std::mem::size_of::<u64>());
            let mut words = vec![0u64; word_count];
            let mut cap_len = (words.len() * std::mem::size_of::<u64>()) as u32;
            if GetLogicalProcessorInformationEx(
                RelationProcessorCore,
                Some(words.as_mut_ptr() as *mut SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX),
                &mut cap_len,
            )
            .is_ok()
            {
                let bytes_ptr = words.as_ptr() as *const u8;
                let returned_len = (cap_len as usize).min(words.len() * std::mem::size_of::<u64>());
                let min_proc_size = anon_off + std::mem::size_of::<PROCESSOR_RELATIONSHIP>();
                let mut offset = 0usize;
                while offset + anon_off <= returned_len {
                    let base = bytes_ptr.add(offset);
                    let entry_size =
                        std::ptr::read_unaligned(base.add(size_off) as *const u32) as usize;
                    if entry_size < anon_off || offset.saturating_add(entry_size) > returned_len {
                        break;
                    }
                    if entry_size >= min_proc_size {
                        let proc_rel = std::ptr::read_unaligned(
                            base.add(anon_off) as *const PROCESSOR_RELATIONSHIP
                        );
                        if proc_rel.Flags != 0 {
                            smt_cores += 1;
                        }
                    }
                    offset += entry_size;
                }
            }
        }

        // 2. RelationCache
        let mut cache_len = 0u32;
        let _ = GetLogicalProcessorInformationEx(RelationCache, None, &mut cache_len);
        if cache_len > 0 {
            let word_count = (cache_len as usize).div_ceil(std::mem::size_of::<u64>());
            let mut words = vec![0u64; word_count];
            let mut cap_len = (words.len() * std::mem::size_of::<u64>()) as u32;
            if GetLogicalProcessorInformationEx(
                RelationCache,
                Some(words.as_mut_ptr() as *mut SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX),
                &mut cap_len,
            )
            .is_ok()
            {
                let bytes_ptr = words.as_ptr() as *const u8;
                let returned_len = (cap_len as usize).min(words.len() * std::mem::size_of::<u64>());
                let min_cache_size = anon_off + std::mem::size_of::<CACHE_RELATIONSHIP>();
                let mut offset = 0usize;
                while offset + anon_off <= returned_len {
                    let base = bytes_ptr.add(offset);
                    let entry_size =
                        std::ptr::read_unaligned(base.add(size_off) as *const u32) as usize;
                    if entry_size < anon_off || offset.saturating_add(entry_size) > returned_len {
                        break;
                    }
                    if entry_size >= min_cache_size {
                        let cache = std::ptr::read_unaligned(
                            base.add(anon_off) as *const CACHE_RELATIONSHIP
                        );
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
                    }
                    offset += entry_size;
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
        nt_query_system_information(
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
        WatchdogPreset::VCacheCcd => {
            let target_ccd = topology.vcache_ccd_id;
            let iter_cores: Vec<&PhysicalCoreInfo> = if let Some(ccd_id) = target_ccd {
                topology
                    .cores
                    .iter()
                    .filter(|c| c.ccd_index == ccd_id)
                    .collect()
            } else {
                topology
                    .cores
                    .iter()
                    .filter(|c| c.core_kind == CoreKind::PCore)
                    .collect()
            };
            for core in iter_cores {
                if let Some(primary) = core.threads.first() {
                    cpu_set_ids.push(primary.cpu_set_id);
                    if primary.logical_index < 64 {
                        mask |= 1u64 << primary.logical_index;
                    }
                }
            }
            ProcessPriority::High
        }
        WatchdogPreset::AllPCores => {
            for core in topology
                .cores
                .iter()
                .filter(|c| c.core_kind == CoreKind::PCore)
            {
                for t in &core.threads {
                    cpu_set_ids.push(t.cpu_set_id);
                    if t.logical_index < 64 {
                        mask |= 1u64 << t.logical_index;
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
            } else if let Some(vcache_id) = topology.vcache_ccd_id {
                // On dual-CCD AMD X3D, offload background apps to the non-V-Cache CCD
                for core in topology.cores.iter().filter(|c| c.ccd_index != vcache_id) {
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

fn apply_process_rule_capturing(
    pid: u32,
    exe_name: &str,
    preset: &WatchdogPreset,
    topology: &CpuTopology,
    safety: &SafetyVault,
    is_game: bool,
) -> Result<(String, OriginalProcessState), (bool, String)> {
    let (cpu_set_ids, mask, priority) = compute_target_cores(topology, preset);
    if cpu_set_ids.is_empty() {
        return Err((false, "No target CPU cores resolved for preset.".into()));
    }

    let dry_run = safety.is_dry_run();
    let api_label = format!(
        "PID {} ({}) -> SetProcessDefaultCpuSets + SetPriorityClass({:?})",
        pid, exe_name, priority
    );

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
        return Ok((
            msg,
            OriginalProcessState {
                exe_name: exe_name.to_string(),
                original_priority_class: NORMAL_PRIORITY_CLASS.0,
                original_affinity_mask: None,
                is_game,
                manual: false,
            },
        ));
    }

    unsafe {
        let handle = OpenProcess(
            PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )
        .map_err(|e| {
            let is_denied = e.code() == ERROR_ACCESS_DENIED.to_hresult();
            let msg = format!("OpenProcess(PID {}) denied/failed: {}", pid, e);
            if !is_denied {
                safety.record_log(
                    "cpu",
                    "Apply Process Rule",
                    &api_label,
                    false,
                    false,
                    msg.clone(),
                );
            }
            (is_denied, msg)
        })?;

        let orig_prio_raw = GetPriorityClass(handle);
        let original_priority_class = if orig_prio_raw == 0 {
            NORMAL_PRIORITY_CLASS.0
        } else {
            orig_prio_raw
        };
        let mut proc_mask = 0usize;
        let mut sys_mask = 0usize;
        let original_affinity_mask =
            if GetProcessAffinityMask(handle, &mut proc_mask, &mut sys_mask).is_ok() {
                Some(proc_mask)
            } else {
                None
            };

        // Prefer soft Windows 10/11 CPU Sets; only apply hard affinity mask if CPU Sets fail
        // and the system has <= 64 logical threads in group 0.
        let cpu_set_ok = SetProcessDefaultCpuSets(handle, Some(&cpu_set_ids)).as_bool();
        let affinity_applied = if !cpu_set_ok && mask != 0 && topology.logical_threads_count <= 64 {
            SetProcessAffinityMask(handle, mask as usize).is_ok()
        } else {
            false
        };

        let success = cpu_set_ok || affinity_applied;
        let throttle_mode = match preset {
            WatchdogPreset::BackgroundOffload => PowerThrottlingMode::EnableEcoQos,
            WatchdogPreset::PurePhysical
            | WatchdogPreset::VCacheCcd
            | WatchdogPreset::AllPCores
            | WatchdogPreset::GoldenCores { .. } => PowerThrottlingMode::DisableForGame,
            WatchdogPreset::Custom { priority, .. } => match priority {
                ProcessPriority::AboveNormal | ProcessPriority::High => {
                    PowerThrottlingMode::DisableForGame
                }
                ProcessPriority::BelowNormal | ProcessPriority::Idle => {
                    PowerThrottlingMode::EnableEcoQos
                }
                ProcessPriority::Normal => PowerThrottlingMode::RestoreDefault,
            },
        };
        let (priority_ok, throttle_ok) = if success {
            let p_ok = SetPriorityClass(
                handle,
                windows::Win32::System::Threading::PROCESS_CREATION_FLAGS(priority.to_win32_flag()),
            )
            .is_ok();
            let t_ok = set_process_power_throttling_mode(handle, throttle_mode);
            (p_ok, t_ok)
        } else {
            (false, false)
        };
        let _ = CloseHandle(handle);

        let throttle_label = match (throttle_ok, throttle_mode) {
            (true, PowerThrottlingMode::DisableForGame) => "OFF",
            (true, PowerThrottlingMode::EnableEcoQos) => "ECOQOS",
            _ => "DEFAULT",
        };
        let detail = format!(
            "Preset '{}': CpuSets={}, HardAffinity={}, Priority={}, PowerThrottling={}",
            preset.label(),
            if cpu_set_ok { "OK" } else { "SKIP" },
            if affinity_applied { "OK" } else { "SOFT" },
            if priority_ok { "OK" } else { "ERR" },
            throttle_label,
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
            return Err((false, detail));
        }
        Ok((
            detail,
            OriginalProcessState {
                exe_name: exe_name.to_string(),
                original_priority_class,
                original_affinity_mask,
                is_game,
                manual: false,
            },
        ))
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

fn restore_process_defaults(
    pid: u32,
    orig: &OriginalProcessState,
    topology: &CpuTopology,
    safety: &SafetyVault,
) -> Result<(), String> {
    let fallback_mask: usize =
        if topology.logical_threads_count == 0 || topology.logical_threads_count >= 64 {
            usize::MAX
        } else {
            ((1u64 << topology.logical_threads_count) - 1) as usize
        };
    let target_mask = orig.original_affinity_mask.unwrap_or(fallback_mask);

    unsafe {
        let handle = OpenProcess(
            PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )
        .map_err(|e| format!("OpenProcess({}) failed: {}", pid, e))?;

        let _ = SetProcessDefaultCpuSets(handle, None);
        if topology.logical_threads_count <= 64 {
            let _ = SetProcessAffinityMask(handle, target_mask);
        }
        let _ = SetPriorityClass(
            handle,
            windows::Win32::System::Threading::PROCESS_CREATION_FLAGS(orig.original_priority_class),
        );
        let _ = set_process_power_throttling_mode(handle, PowerThrottlingMode::RestoreDefault);
        let _ = CloseHandle(handle);
    }

    safety.record_log(
        "cpu",
        "Restored Process Scheduling",
        &format!("PID {} ({})", pid, orig.exe_name),
        false,
        true,
        format!(
            "Cleared CpuSets, restored affinity & original priority ({})",
            ProcessPriority::from_win32_flag(orig.original_priority_class)
        ),
    );
    Ok(())
}

pub fn enumerate_running_processes(
    rules: &[WatchdogRule],
) -> Result<Vec<RunningProcessInfo>, String> {
    let mut results = Vec::new();
    for_each_toolhelp_process(|pid, thread_count, name| {
        let (priority_label, affinity_mask, memory_mb) = query_process_details(pid);
        let matched_rule_id = rules
            .iter()
            .find(|r| r.exe_name.eq_ignore_ascii_case(&name))
            .map(|r| r.id.clone());

        results.push(RunningProcessInfo {
            pid,
            name,
            thread_count,
            memory_mb,
            priority_label,
            affinity_mask_hex: affinity_mask.map(|m| format!("0x{:X}", m)),
            affinity_mask,
            matched_rule_id,
        });
    })?;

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
            has_vcache_ccd: false,
            vcache_ccd_id: None,
            ccd_domains: vec![CcdDomain {
                id: 0,
                l3_cache_kb: 24576,
                core_indices: vec![0, 2, 4, 5],
                is_vcache: false,
            }],
            cores: vec![
                PhysicalCoreInfo {
                    group: 0,
                    core_index: 0,
                    display_index: 0,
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
                    group: 0,
                    core_index: 2,
                    display_index: 1,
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
                    group: 0,
                    core_index: 4,
                    display_index: 2,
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
                    group: 0,
                    core_index: 5,
                    display_index: 3,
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
    fn legacy_watchdog_rule_json_defaults_per_game_overrides() {
        let raw = r#"{
            "id": "r1",
            "exe_name": "cs2.exe",
            "preset": { "type": "pure_physical" },
            "enabled": true,
            "trigger_gaming_timer": true,
            "last_applied": null,
            "last_pid": null
        }"#;
        let parsed: WatchdogRule = serde_json::from_str(raw).expect("parse legacy rule");
        assert!(parsed.timer_ms_override.is_none());
        assert!(parsed.power_plan_override.is_none());
        assert!(parsed.offload_background.is_none());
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
        assert!(set_process_power_throttling_mode(
            me,
            PowerThrottlingMode::DisableForGame
        ));
        assert!(set_process_power_throttling_mode(
            me,
            PowerThrottlingMode::RestoreDefault
        ));
    }

    #[test]
    fn vcache_ccd_serde_uses_vcache_ccd_and_accepts_legacy_alias() {
        let json = serde_json::to_string(&WatchdogPreset::VCacheCcd).unwrap();
        assert_eq!(json, r#"{"type":"vcache_ccd"}"#);
        let from_new: WatchdogPreset = serde_json::from_str(r#"{"type":"vcache_ccd"}"#).unwrap();
        assert_eq!(from_new, WatchdogPreset::VCacheCcd);
        let from_old: WatchdogPreset = serde_json::from_str(r#"{"type":"v_cache_ccd"}"#).unwrap();
        assert_eq!(from_old, WatchdogPreset::VCacheCcd);
    }

    #[test]
    fn anticheat_protected_exes_blocked_without_openprocess() {
        assert!(is_anticheat_protected_exe("VALORANT-Win64-Shipping.exe"));
        assert!(is_anticheat_protected_exe(
            "FortniteClient-Win64-Shipping.exe"
        ));
        assert!(is_anticheat_protected_exe("EscapeFromTarkov.exe"));
        assert!(is_anticheat_protected_exe("cod.exe"));
        assert!(!is_anticheat_protected_exe("notepad.exe"));
    }

    #[test]
    fn manual_offload_tracking_and_restore_pid_work() {
        let state = CpuManagerState::new(std::env::temp_dir());
        let safety = SafetyVault::new();
        safety.set_dry_run(true);

        assert!(!state.is_pid_offloaded(424242));
        {
            let mut mods = lock_or_recover(&state.modified_pids);
            mods.insert(
                424242,
                OriginalProcessState {
                    exe_name: "demo_bg.exe".to_string(),
                    original_priority_class: NORMAL_PRIORITY_CLASS.0,
                    original_affinity_mask: None,
                    is_game: false,
                    manual: true,
                },
            );
        }
        assert!(state.is_pid_offloaded(424242));

        // Dry-run restore returns simulated confirmation without touching OS handles
        let msg = state
            .restore_pid(424242, &safety)
            .expect("dry-run restore_pid should succeed");
        assert!(msg.contains("SIMULATED"));

        // Switching entry to game flag marks it no longer offloaded
        lock_or_recover(&state.modified_pids)
            .entry(424242)
            .and_modify(|e| {
                e.is_game = true;
                e.manual = true;
            });
        assert!(!state.is_pid_offloaded(424242));
    }

    #[test]
    fn apply_preset_to_pid_dry_run_does_not_mutate_modified_pids() {
        let state = CpuManagerState::new(std::env::temp_dir());
        let safety = SafetyVault::new();
        safety.set_dry_run(true);

        let msg = state
            .apply_preset_to_pid(
                99999,
                "wallpaper32.exe",
                &WatchdogPreset::BackgroundOffload,
                &safety,
            )
            .expect("dry-run apply_preset_to_pid should succeed");
        assert!(msg.contains("SIMULATED"));
        assert!(!state.is_pid_offloaded(99999));
    }

    #[test]
    fn validate_manual_preset_target_enforces_faceit_and_pid_image_match() {
        assert!(validate_manual_preset_target("cs2.exe", "cs2.exe", false).is_ok());
        assert!(validate_manual_preset_target("cs2.exe", "cs2.exe", true).is_err());
        assert!(validate_manual_preset_target(
            "wallpaper32.exe",
            "VALORANT-Win64-Shipping.exe",
            false
        )
        .is_err());
        assert!(validate_manual_preset_target("chrome.exe", "discord.exe", false).is_err());
    }

    #[test]
    fn dry_run_upsert_and_delete_rule_do_not_mutate_disk_or_rules() {
        let dir = std::env::temp_dir().join(format!(
            "apexcore_wd_dry_{}",
            Local::now().format("%Y%m%d%H%M%S%f")
        ));
        let _ = fs::remove_dir_all(&dir);
        let safety = SafetyVault::with_base_dir(dir.clone());
        let state = CpuManagerState::new(dir.clone());

        let rule = WatchdogRule {
            id: "r-live".to_string(),
            exe_name: "cs2.exe".to_string(),
            preset: WatchdogPreset::PurePhysical,
            enabled: true,
            trigger_gaming_timer: true,
            last_applied: None,
            last_pid: None,
            timer_ms_override: None,
            power_plan_override: None,
            offload_background: None,
        };
        let live_rules = state
            .upsert_rule(rule.clone(), &safety)
            .expect("live upsert should succeed");
        assert_eq!(live_rules.len(), 1);
        let disk_before = fs::read_to_string(dir.join("watchdog_rules.json")).unwrap();

        safety.set_dry_run(true);
        let mut dry_rule = rule;
        dry_rule.id = "r-dry".to_string();
        dry_rule.exe_name = "dota2.exe".to_string();
        let after_upsert = state
            .upsert_rule(dry_rule, &safety)
            .expect("dry-run upsert should succeed");
        assert_eq!(after_upsert.len(), 1);
        assert_eq!(
            fs::read_to_string(dir.join("watchdog_rules.json")).unwrap(),
            disk_before
        );

        let after_delete = state
            .delete_rule("r-live", &safety)
            .expect("dry-run delete should succeed");
        assert_eq!(after_delete.len(), 1);
        assert_eq!(
            fs::read_to_string(dir.join("watchdog_rules.json")).unwrap(),
            disk_before
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn smart_boost_preserves_manual_offload_when_auto_bg_offload_disabled() {
        let dir = std::env::temp_dir().join(format!(
            "apexcore_manual_offload_{}",
            Local::now().format("%Y%m%d%H%M%S%f")
        ));
        let _ = fs::remove_dir_all(&dir);
        let safety = SafetyVault::with_base_dir(dir.clone());
        let state = CpuManagerState::new(dir.clone());
        state.set_watchdog_enabled(true, &safety);

        lock_or_recover(&state.modified_pids).insert(
            77777,
            OriginalProcessState {
                exe_name: "wallpaper64.exe".to_string(),
                original_priority_class: NORMAL_PRIORITY_CLASS.0,
                original_affinity_mask: None,
                is_game: false,
                manual: true,
            },
        );
        let procs = vec![RunningProcessInfo {
            pid: 77777,
            name: "wallpaper64.exe".to_string(),
            thread_count: 8,
            memory_mb: 120.0,
            priority_label: "Below Normal".to_string(),
            affinity_mask: None,
            affinity_mask_hex: None,
            matched_rule_id: None,
        }];
        let _ = state.tick_smart_boost_with_list(&procs, &[], false, false, &[], false, &safety);
        assert!(
            state.is_pid_offloaded(77777),
            "Manual offload must survive !smart_bg_offload tick"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_group_ccd_domains_do_not_collide_across_processor_groups() {
        let mut cores = vec![
            PhysicalCoreInfo {
                group: 0,
                core_index: 0,
                display_index: 0,
                core_kind: CoreKind::PCore,
                efficiency_class: 0,
                scheduling_class: 1,
                cppc_rank: 1,
                is_golden: false,
                golden_rank: None,
                ccd_index: 0,
                numa_node_index: 0,
                l1_cache_kb: 64,
                l2_cache_kb: 1024,
                l3_cache_kb: 32768,
                threads: Vec::new(),
            },
            PhysicalCoreInfo {
                group: 1,
                core_index: 0,
                display_index: 1,
                core_kind: CoreKind::PCore,
                efficiency_class: 0,
                scheduling_class: 1,
                cppc_rank: 2,
                is_golden: false,
                golden_rank: None,
                ccd_index: 0,
                numa_node_index: 1,
                l1_cache_kb: 64,
                l2_cache_kb: 1024,
                l3_cache_kb: 32768,
                threads: Vec::new(),
            },
        ];
        let (domains, _) = build_ccd_domains(&mut cores);
        assert_eq!(domains.len(), 2);
        assert_eq!(cores[0].ccd_index, 0);
        assert_eq!(cores[1].ccd_index, 1);
    }
}
