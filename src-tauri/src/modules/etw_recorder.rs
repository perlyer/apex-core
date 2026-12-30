use crate::modules::cpu_manager::query_process_image_path;
use crate::modules::safety_vault::{
    lock_or_recover, nt_query_system_information, to_wide_null, write_json_atomic, SafetyVault,
};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use windows::core::{GUID, PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, FILETIME, HWND};
use windows::Win32::Graphics::Gdi::{
    EnumDisplaySettingsExW, DEVMODEW, ENUM_CURRENT_SETTINGS, ENUM_DISPLAY_SETTINGS_FLAGS,
    ENUM_DISPLAY_SETTINGS_MODE,
};
use windows::Win32::System::Diagnostics::Etw::{
    CloseTrace, ControlTraceW, EnableTraceEx2, OpenTraceW, ProcessTrace, StartTraceW,
    CONTROLTRACE_HANDLE, EVENT_CONTROL_CODE_ENABLE_PROVIDER, EVENT_HEADER_FLAG_PROCESSOR_INDEX,
    EVENT_RECORD, EVENT_TRACE_CONTROL_STOP, EVENT_TRACE_FLAG, EVENT_TRACE_FLAG_DISK_IO,
    EVENT_TRACE_FLAG_DPC, EVENT_TRACE_FLAG_INTERRUPT, EVENT_TRACE_FLAG_MEMORY_HARD_FAULTS,
    EVENT_TRACE_LOGFILEW, EVENT_TRACE_PROPERTIES, EVENT_TRACE_REAL_TIME_MODE,
    EVENT_TRACE_SYSTEM_LOGGER_MODE, PROCESSTRACE_HANDLE, PROCESS_TRACE_MODE_EVENT_RECORD,
    PROCESS_TRACE_MODE_RAW_TIMESTAMP, PROCESS_TRACE_MODE_REAL_TIME, TRACE_LEVEL_INFORMATION,
    TRACE_LEVEL_VERBOSE, WNODE_FLAG_TRACED_GUID,
};
use windows::Win32::System::Performance::QueryPerformanceFrequency;
use windows::Win32::System::ProcessStatus::{EnumDeviceDrivers, GetDeviceDriverBaseNameW};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

const KERNEL_SESSION_NAME: &str = "ApexCore-Kernel-ETW";
const FRAME_SESSION_NAME: &str = "ApexCore-Frame-ETW";

const RING_CAPACITY: usize = 4096;
const MAX_STORED_REPORTS: usize = 50;
const MAX_RECENT_FRAMETIMES: usize = 90;
const MAX_ACTIVE_FRAMETIME_SAMPLE_POOL: usize = 1200;
const LOADING_SCREEN_CUTOFF_MS: f64 = 2000.0;
const FLIGHT_WINDOW_BEFORE_US: i64 = 250_000; // 250 ms before stutter
const FLIGHT_WINDOW_AFTER_US: i64 = 30_000; // 30 ms after stutter (~280 ms total)
const TRIGGER_COOLDOWN_US: i64 = 450_000; // 450 ms minimum spacing between reports
const DWM_DEDUP_WINDOW_US: i64 = 50_000; // 50 ms peak-retaining dedup for DWM glitches
const INVALID_PROCESSTRACE_HANDLE_VAL: u64 = u64::MAX;

// Public Microsoft Windows ETW Provider GUIDs
// Microsoft-Windows-DXGI: {CA11C036-0102-4A2D-A6AD-F03CFED5D3C9}
const GUID_DXGI: GUID = GUID::from_u128(0xca11c036_0102_4a2d_a6ad_f03cfed5d3c9);
// Microsoft-Windows-DxgKrnl: {802EC45A-1E99-4B83-9920-87C98277BA9D}
const GUID_DXGKRNL: GUID = GUID::from_u128(0x802ec45a_1e99_4b83_9920_87c98277ba9d);
// Microsoft-Windows-D3D12 (Runtime PSO / Shader creation): {5D8087DD-3A9B-4F56-90DF-49196CDC4F11}
const GUID_D3D12: GUID = GUID::from_u128(0x5d8087dd_3a9b_4f56_90df_49196cdc4f11);
// Microsoft-Windows-Dwm-Core: {9E9BBA3C-2E38-40CB-99F4-9E8281425164}
const GUID_DWM_CORE: GUID = GUID::from_u128(0x9e9bba3c_2e38_40cb_99f4_9e8281425164);
// Microsoft-Windows-Audio (GlitchDetection keyword 0x0400000000000000): {AE4BD3BE-F36F-45B6-8D21-BDD6FB832853}
const GUID_AUDIO: GUID = GUID::from_u128(0xae4bd3be_f36f_45b6_8d21_bdd6fb832853);
// Microsoft-Windows-Antimalware-Engine: {751EF305-6C6E-4FED-B847-02EF79D26AEF}
const GUID_ANTIMALWARE: GUID = GUID::from_u128(0x751ef305_6c6e_4fed_b847_02ef79d26aef);

// Classic NT Kernel Logger Event GUIDs (delivered via EVENT_TRACE_SYSTEM_LOGGER_MODE)
// PerfInfo (ISR / DPC): {CE1DBFB4-137E-4DA6-87B0-3F59AA102CBC}
const GUID_PERFINFO: GUID = GUID::from_u128(0xce1dbfb4_137e_4da6_87b0_3f59aa102cbc);
// PageFault (HardFault): {3D6FA8D3-FE05-11D0-9DDA-00C04FD7BA7C}
const GUID_PAGEFAULT: GUID = GUID::from_u128(0x3d6fa8d3_fe05_11d0_9dda_00c04fd7ba7c);
// DiskIo (Read / Write): {3D6FA8D4-FE05-11D0-9DDA-00C04FD7BA7C}
const GUID_DISKIO: GUID = GUID::from_u128(0x3d6fa8d4_fe05_11d0_9dda_00c04fd7ba7c);

const KEYWORD_AUDIO_GLITCH: u64 = 0x0400_0000_0000_0000;
const KEYWORD_DXGKRNL_CAPTURE: u64 = 0x1 | 0x4 | 0x20; // Base + VidMm paging + Present/Flip
const KEYWORD_D3D12_PSO: u64 = 0x1 | 0x4 | 0x8 | 0x10; // Runtime / PSO object creation keywords
const KEYWORD_ANTIMALWARE_SCAN: u64 = 0x1 | 0x2 | 0x4 | 0x10; // File / stream scan keywords
const KEYWORD_DWM_SCHEDULE: u64 = 0x2;
const FG_PID_REFRESH_US: i64 = 250_000;
const DUAL_SESSION_IDLE_FALLBACK_MS: u64 = 1_500;

const SYSTEM_MODULE_INFORMATION_CLASS: u32 = 11;
const STATUS_INFO_LENGTH_MISMATCH: i32 = -1073741820; // 0xC0000004

#[repr(C)]
struct RtlProcessModuleInformation {
    section: *mut c_void,
    mapped_base: *mut c_void,
    image_base: *mut c_void,
    image_size: u32,
    flags: u32,
    load_order_index: u16,
    init_order_index: u16,
    load_count: u16,
    offset_to_file_name: u16,
    full_path_name: [u8; 256],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StutterSensitivity {
    Sensitive,
    Balanced,
    Strict,
}

impl StutterSensitivity {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "sensitive" => Self::Sensitive,
            "strict" => Self::Strict,
            _ => Self::Balanced,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sensitive => "sensitive",
            Self::Balanced => "balanced",
            Self::Strict => "strict",
        }
    }

    fn median_multiplier(self) -> f64 {
        match self {
            Self::Sensitive => 1.75,
            Self::Balanced => 2.15,
            Self::Strict => 2.75,
        }
    }

    fn min_floor_ms(self) -> f64 {
        match self {
            Self::Sensitive => 18.0,
            Self::Balanced => 24.0,
            Self::Strict => 34.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionSource {
    Kernel,
    Frame,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum HotEventKind {
    Empty = 0,
    FramePresent = 1,
    DpcSpike = 2,
    IsrSpike = 3,
    AudioGlitch = 4,
    DwmGlitch = 5,
    HardPageFault = 6,
    DiskIoStall = 7,
    ShaderPsoCompile = 8,
    VramPaging = 9,
    AntimalwareScan = 10,
}

/// Decodes the Windows ETW CPU core index safely from `ETW_BUFFER_CONTEXT` per `EVENT_HEADER_FLAG_PROCESSOR_INDEX`.
#[inline]
pub fn extract_event_core_index(flags: u16, processor_index: u16, processor_number: u8) -> u16 {
    if (flags & (EVENT_HEADER_FLAG_PROCESSOR_INDEX as u16)) != 0 {
        processor_index
    } else {
        processor_number as u16
    }
}

/// Filters `Microsoft-Windows-D3D12` events strictly to PSO/shader creation events
/// (avoiding generic CommandList/Resource/Fence Start/Stop opcodes).
#[inline]
pub fn is_d3d12_pso_create_event(event_id: u16, opcode: u8) -> bool {
    (35..=48).contains(&event_id) && (opcode == 1 || opcode == 2)
}

/// Filters `Microsoft-Windows-Antimalware-Engine` events strictly to real-time file/stream scans
/// (excluding periodic engine heartbeat and configuration telemetry).
#[inline]
pub fn is_antimalware_scan_event(event_id: u16, opcode: u8) -> bool {
    matches!(event_id, 1 | 2 | 5 | 6 | 14 | 15) && (opcode == 1 || opcode == 2)
}

/// Fixed-size, Copy event stored in the pre-allocated ring buffer (zero heap allocations on hot path).
#[derive(Debug, Clone, Copy)]
pub struct HotEvent {
    pub timestamp_us: i64,
    pub duration_us: u32,
    pub pid: u32,
    pub core: u16,
    pub driver_idx: u16,
    pub kind: HotEventKind,
    pub sub_code: u8,
    pub extra: u16,
}

impl Default for HotEvent {
    fn default() -> Self {
        Self {
            timestamp_us: 0,
            duration_us: 0,
            pid: 0,
            core: 0,
            driver_idx: u16::MAX,
            kind: HotEventKind::Empty,
            sub_code: 0,
            extra: 0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DriverRange {
    pub start: u64,
    pub end: u64,
    pub name_idx: u16,
}

#[derive(Debug, Clone, Default)]
pub struct DriverSymbolTable {
    pub ranges: Vec<DriverRange>,
    pub names: Vec<String>,
}

impl DriverSymbolTable {
    pub fn resolve_idx(&self, addr: u64) -> u16 {
        if addr == 0 || self.ranges.is_empty() {
            return u16::MAX;
        }
        let pos = self.ranges.partition_point(|r| r.start <= addr);
        if pos == 0 {
            return u16::MAX;
        }
        let cand = &self.ranges[pos - 1];
        if addr >= cand.start && addr < cand.end {
            cand.name_idx
        } else {
            u16::MAX
        }
    }

    pub fn name(&self, idx: u16) -> Option<&str> {
        if idx == u16::MAX {
            None
        } else {
            self.names.get(idx as usize).map(String::as_str)
        }
    }
}

/// Pre-allocated circular buffer — zero allocations after construction.
pub struct FixedRingBuffer {
    slots: Vec<HotEvent>,
    write_pos: usize,
    filled: usize,
}

impl FixedRingBuffer {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(64);
        Self {
            slots: vec![HotEvent::default(); cap],
            write_pos: 0,
            filled: 0,
        }
    }

    #[inline]
    pub fn push(&mut self, ev: HotEvent) {
        let cap = self.slots.len();
        self.slots[self.write_pos] = ev;
        self.write_pos = (self.write_pos + 1) % cap;
        if self.filled < cap {
            self.filled += 1;
        }
    }

    pub fn snapshot_window(&self, start_us: i64, end_us: i64) -> Vec<HotEvent> {
        let cap = self.slots.len();
        let mut out = Vec::new();
        let start_idx = if self.filled < cap { 0 } else { self.write_pos };
        for offset in 0..self.filled {
            let ev = self.slots[(start_idx + offset) % cap];
            if ev.kind != HotEventKind::Empty
                && ev.timestamp_us >= start_us
                && ev.timestamp_us <= end_us
            {
                out.push(ev);
            }
        }
        out.sort_by_key(|e| e.timestamp_us);
        out
    }

    pub fn clear(&mut self) {
        for slot in &mut self.slots {
            *slot = HotEvent::default();
        }
        self.write_pos = 0;
        self.filled = 0;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriverDpcStats {
    pub driver_name: String,
    pub category: String,
    pub max_us: u32,
    pub avg_us: f64,
    pub total_us: u64,
    pub count: u64,
    pub spike_count: u64,
    pub last_core: u16,
    pub suggested_fix: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbableCause {
    pub cause_id: String,
    pub confidence: f64,
    pub title_en: String,
    pub title_ru: String,
    pub detail_en: String,
    pub detail_ru: String,
    pub driver_or_target: Option<String>,
    pub fix_action: Option<String>,
    pub fix_label_en: Option<String>,
    pub fix_label_ru: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StutterTimelineEvidence {
    pub offset_ms: f64,
    pub kind: String,
    pub duration_ms: f64,
    pub core: u16,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StutterEventReport {
    pub id: String,
    pub timestamp: String,
    pub trigger_kind: String, // "spike" | "judder"
    pub frame_ms: f64,
    pub baseline_ms: f64,
    pub display_hz: u32,
    pub target_pid: Option<u32>,
    pub target_exe: Option<String>,
    pub audio_correl: bool,
    pub window_ms: u32,
    pub causes: Vec<ProbableCause>,
    pub timeline: Vec<StutterTimelineEvidence>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StutterSessionSummary {
    pub total_frames: u64,
    pub avg_fps: f64,
    pub low_1_fps: f64,
    pub low_01_fps: f64,
    pub p99_ms: f64,
    pub stutter_count: u64,
    pub audio_glitch_count: u64,
    pub top_cause_en: Option<String>,
    pub top_cause_ru: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StutterRecorderSnapshot {
    pub running: bool,
    pub requires_admin: bool,
    pub started_at: Option<String>,
    pub sensitivity: String,
    pub display_hz: u32,
    pub target_pid: Option<u32>,
    pub target_exe: Option<String>,
    pub total_frames: u64,
    pub avg_fps: f64,
    pub low_1_fps: f64,
    pub low_01_fps: f64,
    pub p99_ms: f64,
    pub median_ms: f64,
    pub stutter_count: u64,
    pub judder_count: u64,
    pub audio_glitch_count: u64,
    pub dwm_glitch_count: u64,
    pub events_lost: u64,
    pub recent_frametimes_ms: Vec<f32>,
    pub top_drivers: Vec<DriverDpcStats>,
    pub recent_reports: Vec<StutterEventReport>,
    pub last_error: Option<String>,
}

#[derive(Debug, Default)]
struct DriverAccumulator {
    max_us: u32,
    total_us: u64,
    count: u64,
    spike_count: u64,
    last_core: u16,
}

#[derive(Debug)]
struct PendingTrigger {
    trigger_ts_us: i64,
    freeze_ready_us: i64,
    trigger_wall: Instant,
    frame_ms: f64,
    baseline_ms: f64,
    trigger_kind: &'static str,
    target_pid: u32,
}

struct RecorderCore {
    ring: FixedRingBuffer,
    drivers: Arc<DriverSymbolTable>,
    driver_stats: HashMap<u16, DriverAccumulator>,
    display_hz: u32,
    sensitivity: StutterSensitivity,
    target_pid: Option<u32>,
    target_pid_exe: Option<String>,
    hint_exe: Option<String>,
    kernel_active: bool,
    frame_active: bool,
    last_kernel_ts_us: i64,
    last_frame_ts_us: i64,
    last_present_by_pid: HashMap<u32, i64>,
    last_dxgi_by_pid: HashMap<u32, i64>,
    last_shader_ev_us: i64,
    recent_frametimes: VecDeque<f32>,
    active_frametimes_pool: VecDeque<f64>,
    total_frames: u64,
    stutter_count: u64,
    judder_count: u64,
    audio_glitch_count: u64,
    dwm_glitch_count: u64,
    last_dwm_glitch_us: i64,
    last_trigger_us: i64,
    pending_trigger: Option<PendingTrigger>,
    reports: Vec<StutterEventReport>,
    next_report_seq: u64,
}

impl RecorderCore {
    fn new(
        display_hz: u32,
        drivers: Arc<DriverSymbolTable>,
        existing_reports: Vec<StutterEventReport>,
    ) -> Self {
        Self {
            ring: FixedRingBuffer::new(RING_CAPACITY),
            drivers,
            driver_stats: HashMap::new(),
            display_hz: display_hz.clamp(30, 500),
            sensitivity: StutterSensitivity::Balanced,
            target_pid: None,
            target_pid_exe: None,
            hint_exe: None,
            kernel_active: false,
            frame_active: false,
            last_kernel_ts_us: 0,
            last_frame_ts_us: 0,
            last_present_by_pid: HashMap::new(),
            last_dxgi_by_pid: HashMap::new(),
            last_shader_ev_us: 0,
            recent_frametimes: VecDeque::with_capacity(MAX_RECENT_FRAMETIMES + 4),
            active_frametimes_pool: VecDeque::with_capacity(MAX_ACTIVE_FRAMETIME_SAMPLE_POOL + 4),
            total_frames: 0,
            stutter_count: 0,
            judder_count: 0,
            audio_glitch_count: 0,
            dwm_glitch_count: 0,
            last_dwm_glitch_us: 0,
            last_trigger_us: 0,
            pending_trigger: None,
            reports: existing_reports,
            next_report_seq: 1,
        }
    }

    fn effective_target_exe(&self) -> Option<String> {
        self.target_pid_exe
            .clone()
            .or_else(|| self.hint_exe.clone())
    }

    fn reset_live_metrics(
        &mut self,
        display_hz: u32,
        drivers: Arc<DriverSymbolTable>,
        kernel_active: bool,
        frame_active: bool,
    ) {
        self.ring.clear();
        self.drivers = drivers;
        self.driver_stats.clear();
        self.display_hz = display_hz.clamp(30, 500);
        self.target_pid = None;
        self.target_pid_exe = None;
        self.kernel_active = kernel_active;
        self.frame_active = frame_active;
        self.last_kernel_ts_us = 0;
        self.last_frame_ts_us = 0;
        self.last_present_by_pid.clear();
        self.last_dxgi_by_pid.clear();
        self.last_shader_ev_us = 0;
        self.recent_frametimes.clear();
        self.active_frametimes_pool.clear();
        self.total_frames = 0;
        self.stutter_count = 0;
        self.judder_count = 0;
        self.audio_glitch_count = 0;
        self.dwm_glitch_count = 0;
        self.last_dwm_glitch_us = 0;
        self.last_trigger_us = 0;
        self.pending_trigger = None;
    }

    #[cfg(test)]
    fn ingest_hot_event(&mut self, ev: HotEvent) -> Option<StutterEventReport> {
        self.ingest_hot_event_from(SessionSource::Frame, ev, 0).0
    }

    fn advance_watermark(&mut self, source: SessionSource, ts_us: i64) {
        match source {
            SessionSource::Kernel => {
                if ts_us > self.last_kernel_ts_us {
                    self.last_kernel_ts_us = ts_us;
                }
            }
            SessionSource::Frame => {
                if ts_us > self.last_frame_ts_us {
                    self.last_frame_ts_us = ts_us;
                }
            }
        }
    }

    fn try_finalize_pending(&mut self, current_ev_ts_us: i64) -> Option<StutterEventReport> {
        let ready = if let Some(ref pending) = self.pending_trigger {
            if !self.kernel_active && !self.frame_active {
                current_ev_ts_us >= pending.freeze_ready_us
            } else {
                let kernel_ok =
                    !self.kernel_active || self.last_kernel_ts_us >= pending.freeze_ready_us;
                let frame_ok =
                    !self.frame_active || self.last_frame_ts_us >= pending.freeze_ready_us;
                let wall_expired = pending.trigger_wall.elapsed()
                    >= Duration::from_millis(DUAL_SESSION_IDLE_FALLBACK_MS);
                (kernel_ok && frame_ok) || wall_expired
            }
        } else {
            false
        };
        if !ready {
            return None;
        }
        let pending = self.pending_trigger.take()?;
        let report = self.build_report(&pending);
        self.reports.insert(0, report.clone());
        if self.reports.len() > MAX_STORED_REPORTS {
            self.reports.truncate(MAX_STORED_REPORTS);
        }
        Some(report)
    }

    /// Returns `(optional finalized report, optional newly-active target PID needing exe resolution)`.
    fn ingest_hot_event_from(
        &mut self,
        source: SessionSource,
        ev: HotEvent,
        cached_fg_pid: u32,
    ) -> (Option<StutterEventReport>, Option<u32>) {
        self.advance_watermark(source, ev.timestamp_us);
        let mut new_target_pid: Option<u32> = None;

        match ev.kind {
            HotEventKind::DpcSpike | HotEventKind::IsrSpike => {
                if ev.driver_idx != u16::MAX {
                    let entry = self.driver_stats.entry(ev.driver_idx).or_default();
                    entry.count += 1;
                    entry.total_us = entry.total_us.saturating_add(ev.duration_us as u64);
                    if ev.duration_us > entry.max_us {
                        entry.max_us = ev.duration_us;
                    }
                    if ev.duration_us >= 500 {
                        entry.spike_count += 1;
                    }
                    entry.last_core = ev.core;
                }
                // Only keep notable DPC/ISR entries (>= 120 us) in the 280 ms ring buffer
                if ev.duration_us >= 120 {
                    self.ring.push(ev);
                }
            }
            HotEventKind::AudioGlitch => {
                self.audio_glitch_count += 1;
                self.ring.push(ev);
            }
            HotEventKind::DwmGlitch => {
                // Peak-retaining 50 ms deduplication window
                if ev.timestamp_us.saturating_sub(self.last_dwm_glitch_us) >= DWM_DEDUP_WINDOW_US {
                    self.dwm_glitch_count += 1;
                    self.last_dwm_glitch_us = ev.timestamp_us;
                    self.ring.push(ev);
                }
            }
            HotEventKind::ShaderPsoCompile => {
                // Coalesce bursty PSO events within 2 ms so ring buffer stays uncrowded
                if ev.timestamp_us.saturating_sub(self.last_shader_ev_us) >= 2_000 {
                    self.last_shader_ev_us = ev.timestamp_us;
                    self.ring.push(ev);
                }
            }
            HotEventKind::FramePresent => {
                new_target_pid = self.handle_frame_present(ev, cached_fg_pid);
            }
            HotEventKind::Empty => {}
            _ => {
                self.ring.push(ev);
            }
        }

        let report = self.try_finalize_pending(ev.timestamp_us);
        (report, new_target_pid)
    }

    fn handle_frame_present(&mut self, ev: HotEvent, cached_fg_pid: u32) -> Option<u32> {
        if ev.pid == 0 {
            return None;
        }
        // Prevent double-counting DX11/DX12 frames that emit both DXGI Present (extra=0)
        // and DxgKrnl Flip (extra=1); keep DxgKrnl Flip active for Vulkan/OpenGL apps.
        if ev.extra == 0 {
            self.last_dxgi_by_pid.insert(ev.pid, ev.timestamp_us);
            if self.last_dxgi_by_pid.len() > 64 {
                let cutoff = ev.timestamp_us - 10_000_000;
                self.last_dxgi_by_pid.retain(|_, ts| *ts >= cutoff);
            }
        } else if let Some(&last_dxgi) = self.last_dxgi_by_pid.get(&ev.pid) {
            if ev.timestamp_us.saturating_sub(last_dxgi) < 2_000_000 {
                return None;
            }
        }
        let prev = self.last_present_by_pid.insert(ev.pid, ev.timestamp_us);
        // Cap map size against churn from short-lived processes
        if self.last_present_by_pid.len() > 64 {
            let cutoff = ev.timestamp_us - 10_000_000;
            self.last_present_by_pid.retain(|_, ts| *ts >= cutoff);
        }
        let prev_ts = prev?;
        let delta_us = ev.timestamp_us.saturating_sub(prev_ts);
        if delta_us <= 200 {
            return None;
        }
        let frame_ms = (delta_us as f64) / 1000.0;
        // Filter out loading screens, menus, and Alt-Tab pauses (>= 2 seconds)
        if frame_ms >= LOADING_SCREEN_CUTOFF_MS {
            return None;
        }

        // Track foreground / primary active presenting PID
        let mut newly_selected_pid: Option<u32> = None;
        if self.target_pid.is_none()
            || (self.target_pid != Some(ev.pid) && cached_fg_pid != 0 && cached_fg_pid == ev.pid)
        {
            self.target_pid = Some(ev.pid);
            self.target_pid_exe = None;
            newly_selected_pid = Some(ev.pid);
        }
        if self.target_pid != Some(ev.pid) {
            return None;
        }

        let mut frame_ev = ev;
        frame_ev.duration_us = delta_us.min(u32::MAX as i64) as u32;
        self.ring.push(frame_ev);

        self.total_frames += 1;
        if self.recent_frametimes.len() >= MAX_RECENT_FRAMETIMES {
            self.recent_frametimes.pop_front();
        }
        self.recent_frametimes.push_back(frame_ms as f32);

        if self.active_frametimes_pool.len() >= MAX_ACTIVE_FRAMETIME_SAMPLE_POOL {
            self.active_frametimes_pool.pop_front();
        }
        self.active_frametimes_pool.push_back(frame_ms);

        // Need a small warm-up window to establish baseline cadence
        if self.recent_frametimes.len() < 12 {
            return newly_selected_pid;
        }

        let baseline_ms = compute_recent_median(&self.recent_frametimes, 30);
        let refresh_ms = 1000.0 / (self.display_hz.max(30) as f64);
        let spike_threshold_ms = (baseline_ms * self.sensitivity.median_multiplier())
            .max(refresh_ms * 2.0)
            .max(self.sensitivity.min_floor_ms());

        let is_spike = frame_ms >= spike_threshold_ms;
        let is_judder =
            !is_spike && detect_cadence_judder(&self.recent_frametimes, baseline_ms, refresh_ms);

        if (is_spike || is_judder)
            && self.pending_trigger.is_none()
            && ev.timestamp_us.saturating_sub(self.last_trigger_us) >= TRIGGER_COOLDOWN_US
        {
            if is_spike {
                self.stutter_count += 1;
            } else {
                self.judder_count += 1;
            }
            self.last_trigger_us = ev.timestamp_us;
            self.pending_trigger = Some(PendingTrigger {
                trigger_ts_us: ev.timestamp_us,
                freeze_ready_us: ev.timestamp_us + FLIGHT_WINDOW_AFTER_US,
                trigger_wall: Instant::now(),
                frame_ms,
                baseline_ms,
                trigger_kind: if is_spike { "spike" } else { "judder" },
                target_pid: ev.pid,
            });
        }

        newly_selected_pid
    }

    fn build_report(&mut self, pending: &PendingTrigger) -> StutterEventReport {
        let win_start = pending.trigger_ts_us - FLIGHT_WINDOW_BEFORE_US;
        let win_end = pending.trigger_ts_us + FLIGHT_WINDOW_AFTER_US;
        let window_events = self.ring.snapshot_window(win_start, win_end);
        let (causes, timeline, audio_correl) = attribute_stutter_window(
            &window_events,
            pending.trigger_ts_us,
            pending.frame_ms,
            pending.baseline_ms,
            pending.target_pid,
            &self.drivers,
        );

        let seq = self.next_report_seq;
        self.next_report_seq += 1;

        StutterEventReport {
            id: format!("stutter-{}-{}", Local::now().format("%H%M%S"), seq),
            timestamp: Local::now().format("%H:%M:%S%.3f").to_string(),
            trigger_kind: pending.trigger_kind.to_string(),
            frame_ms: round2(pending.frame_ms),
            baseline_ms: round2(pending.baseline_ms),
            display_hz: self.display_hz,
            target_pid: Some(pending.target_pid),
            target_exe: self.effective_target_exe(),
            audio_correl,
            window_ms: ((FLIGHT_WINDOW_BEFORE_US + FLIGHT_WINDOW_AFTER_US) / 1000) as u32,
            causes,
            timeline,
        }
    }

    fn compute_frametime_stats(&self) -> (f64, f64, f64, f64, f64) {
        if self.active_frametimes_pool.is_empty() {
            return (0.0, 0.0, 0.0, 0.0, 0.0);
        }
        let mut sorted: Vec<f64> = self.active_frametimes_pool.iter().copied().collect();
        let n = sorted.len();
        let sum: f64 = sorted.iter().sum();
        let avg_ms = sum / (n as f64);
        let avg_fps = if avg_ms > 0.01 { 1000.0 / avg_ms } else { 0.0 };

        sorted.sort_by(|a, b| a.total_cmp(b));
        let median_ms = sorted[n / 2];
        let p99_idx = ((n as f64 * 0.99).ceil() as usize)
            .saturating_sub(1)
            .min(n - 1);
        let p99_ms = sorted[p99_idx];

        let low1_count = ((n as f64) * 0.01).ceil().max(1.0) as usize;
        let low1_slice = &sorted[n.saturating_sub(low1_count)..];
        let low1_avg = low1_slice.iter().sum::<f64>() / (low1_slice.len().max(1) as f64);
        let low_1_fps = if low1_avg > 0.01 {
            1000.0 / low1_avg
        } else {
            0.0
        };

        let low01_count = ((n as f64) * 0.001).ceil().max(1.0) as usize;
        let low01_slice = &sorted[n.saturating_sub(low01_count)..];
        let low01_avg = low01_slice.iter().sum::<f64>() / (low01_slice.len().max(1) as f64);
        let low_01_fps = if low01_avg > 0.01 {
            1000.0 / low01_avg
        } else {
            0.0
        };

        (avg_fps, low_1_fps, low_01_fps, p99_ms, median_ms)
    }

    fn top_drivers(&self, limit: usize) -> Vec<DriverDpcStats> {
        let mut list: Vec<DriverDpcStats> = self
            .driver_stats
            .iter()
            .filter_map(|(&idx, acc)| {
                let name = self.drivers.name(idx)?.to_string();
                let (category, suggested_fix) = classify_driver_name(&name);
                Some(DriverDpcStats {
                    driver_name: name,
                    category: category.to_string(),
                    max_us: acc.max_us,
                    avg_us: if acc.count > 0 {
                        round2((acc.total_us as f64) / (acc.count as f64))
                    } else {
                        0.0
                    },
                    total_us: acc.total_us,
                    count: acc.count,
                    spike_count: acc.spike_count,
                    last_core: acc.last_core,
                    suggested_fix: suggested_fix.map(str::to_string),
                })
            })
            .collect();
        list.sort_by(|a, b| {
            b.max_us
                .cmp(&a.max_us)
                .then_with(|| b.spike_count.cmp(&a.spike_count))
                .then_with(|| b.total_us.cmp(&a.total_us))
        });
        list.truncate(limit);
        list
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn compute_recent_median(samples: &VecDeque<f32>, take_last: usize) -> f64 {
    let n = samples.len();
    if n == 0 {
        return 16.67;
    }
    let start = n.saturating_sub(take_last);
    let mut vals: Vec<f64> = samples.iter().skip(start).map(|&v| v as f64).collect();
    vals.sort_by(|a, b| a.total_cmp(b));
    vals[vals.len() / 2]
}

fn detect_cadence_judder(samples: &VecDeque<f32>, baseline_ms: f64, refresh_ms: f64) -> bool {
    let n = samples.len();
    if n < 8 {
        return false;
    }
    let tail: Vec<f64> = samples.iter().skip(n - 8).map(|&v| v as f64).collect();
    let mean = tail.iter().sum::<f64>() / (tail.len() as f64);
    let var = tail
        .iter()
        .map(|v| {
            let d = v - mean;
            d * d
        })
        .sum::<f64>()
        / (tail.len() as f64);
    let stddev = var.sqrt();
    let max_delta = tail
        .windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0.0_f64, f64::max);
    let std_thresh = (refresh_ms * 0.55).max(baseline_ms * 0.38).max(4.5);
    stddev >= std_thresh && max_delta >= (refresh_ms * 1.5).max(10.0)
}

pub fn classify_driver_name(name: &str) -> (&'static str, Option<&'static str>) {
    let lower = name.to_ascii_lowercase();
    if lower.contains("nvlddmkm")
        || lower.contains("amdkmdag")
        || lower.contains("amdkmdap")
        || lower.contains("igdkmd")
        || lower.contains("dxgkrnl")
        || lower.contains("dxgmms")
    {
        return ("GPU", Some("gpu_irq_msi"));
    }
    if lower.contains("ndis")
        || lower.contains("tcpip")
        || lower.contains("rt640")
        || lower.contains("rt25")
        || lower.contains("e1d")
        || lower.contains("e2f")
        || lower.contains("e2fn")
        || lower.contains("netwtw")
        || lower.contains("qcamain")
        || lower.contains("mtkwl")
    {
        return ("Network", Some("nic_tune"));
    }
    if lower.contains("storport")
        || lower.contains("stornvme")
        || lower.contains("ntfs")
        || lower.contains("fltmgr")
        || lower.contains("iaStor".to_ascii_lowercase().as_str())
    {
        return ("Storage", None);
    }
    if lower.contains("hdaud")
        || lower.contains("portcls")
        || lower.contains("usbaudio")
        || lower.contains("rtkvhd")
        || lower.contains("nahimic")
    {
        return ("Audio", None);
    }
    if lower.contains("usbxhci")
        || lower.contains("ucx01000")
        || lower.contains("acpi")
        || lower.contains("wdf01000")
    {
        return ("USB / Bus", Some("bus_power"));
    }
    if lower.contains("wdfilter") || lower.contains("mpfilter") || lower.contains("easyanticheat") {
        return ("Security", None);
    }
    ("Kernel", None)
}

/// Pure, deterministic root-cause attribution engine over a frozen ~280 ms flight-recorder window.
pub fn attribute_stutter_window(
    events: &[HotEvent],
    trigger_ts_us: i64,
    frame_ms: f64,
    baseline_ms: f64,
    _target_pid: u32,
    drivers: &DriverSymbolTable,
) -> (Vec<ProbableCause>, Vec<StutterTimelineEvidence>, bool) {
    let mut dpc_by_driver: HashMap<u16, (u32, u64, usize, u16)> = HashMap::new(); // (max_us, sum_us, count, core)
    let mut audio_glitches = 0usize;
    let mut audio_near_trigger = false;
    let mut dwm_glitches = 0usize;
    let mut hard_faults = 0usize;
    let mut hard_fault_total_us = 0u64;
    let mut disk_stalls = 0usize;
    let mut disk_max_us = 0u32;
    let mut shader_events = 0usize;
    let mut vram_paging_events = 0usize;
    let mut antimalware_events = 0usize;

    let mut timeline = Vec::new();

    for ev in events {
        let offset_ms = round2(((ev.timestamp_us - trigger_ts_us) as f64) / 1000.0);
        let dur_ms = round2((ev.duration_us as f64) / 1000.0);
        match ev.kind {
            HotEventKind::DpcSpike | HotEventKind::IsrSpike => {
                if ev.duration_us >= 350 {
                    let entry = dpc_by_driver
                        .entry(ev.driver_idx)
                        .or_insert((0, 0, 0, ev.core));
                    if ev.duration_us > entry.0 {
                        entry.0 = ev.duration_us;
                        entry.3 = ev.core;
                    }
                    entry.1 = entry.1.saturating_add(ev.duration_us as u64);
                    entry.2 += 1;

                    let drv = drivers.name(ev.driver_idx).unwrap_or("unknown.sys");
                    let kind_str = if ev.kind == HotEventKind::IsrSpike {
                        "ISR"
                    } else {
                        "DPC"
                    };
                    timeline.push(StutterTimelineEvidence {
                        offset_ms,
                        kind: kind_str.to_string(),
                        duration_ms: dur_ms,
                        core: ev.core,
                        label: format!("{kind_str} {drv} ({:.2} ms on CPU {})", dur_ms, ev.core),
                    });
                }
            }
            HotEventKind::AudioGlitch => {
                audio_glitches += 1;
                if (ev.timestamp_us - trigger_ts_us).abs() <= 45_000 {
                    audio_near_trigger = true;
                }
                timeline.push(StutterTimelineEvidence {
                    offset_ms,
                    kind: "Audio".to_string(),
                    duration_ms: dur_ms,
                    core: ev.core,
                    label: format!("Audio GlitchDetection (Event {})", ev.sub_code),
                });
            }
            HotEventKind::DwmGlitch => {
                dwm_glitches += 1;
                timeline.push(StutterTimelineEvidence {
                    offset_ms,
                    kind: "DWM".to_string(),
                    duration_ms: dur_ms,
                    core: ev.core,
                    label: "DWM SCHEDULE_GLITCH (Compositor)".to_string(),
                });
            }
            HotEventKind::HardPageFault => {
                hard_faults += 1;
                hard_fault_total_us = hard_fault_total_us.saturating_add(ev.duration_us as u64);
                if ev.duration_us >= 1_500 || hard_faults <= 3 {
                    timeline.push(StutterTimelineEvidence {
                        offset_ms,
                        kind: "Memory".to_string(),
                        duration_ms: dur_ms,
                        core: ev.core,
                        label: format!("Hard Page Fault (PID {})", ev.pid),
                    });
                }
            }
            HotEventKind::DiskIoStall => {
                if ev.duration_us >= 3_000 {
                    disk_stalls += 1;
                    disk_max_us = disk_max_us.max(ev.duration_us);
                    timeline.push(StutterTimelineEvidence {
                        offset_ms,
                        kind: "Disk".to_string(),
                        duration_ms: dur_ms,
                        core: ev.core,
                        label: format!("Disk I/O stall ({:.1} ms)", dur_ms),
                    });
                }
            }
            HotEventKind::ShaderPsoCompile => {
                shader_events += 1;
                timeline.push(StutterTimelineEvidence {
                    offset_ms,
                    kind: "Shader".to_string(),
                    duration_ms: dur_ms,
                    core: ev.core,
                    label: "D3D12 Pipeline State / Shader Compile".to_string(),
                });
            }
            HotEventKind::VramPaging => {
                vram_paging_events += 1;
                if vram_paging_events <= 3 {
                    timeline.push(StutterTimelineEvidence {
                        offset_ms,
                        kind: "VRAM".to_string(),
                        duration_ms: dur_ms,
                        core: ev.core,
                        label: "DxgKrnl VidMm VRAM Paging / Eviction".to_string(),
                    });
                }
            }
            HotEventKind::AntimalwareScan => {
                antimalware_events += 1;
                if antimalware_events <= 2 {
                    timeline.push(StutterTimelineEvidence {
                        offset_ms,
                        kind: "AV".to_string(),
                        duration_ms: dur_ms,
                        core: ev.core,
                        label: "Windows Antimalware / Defender Scan Activity".to_string(),
                    });
                }
            }
            HotEventKind::FramePresent => {
                if ev.timestamp_us == trigger_ts_us {
                    timeline.push(StutterTimelineEvidence {
                        offset_ms: 0.0,
                        kind: "Frame".to_string(),
                        duration_ms: round2(frame_ms),
                        core: ev.core,
                        label: format!(
                            "Frame hitch {:.1} ms (baseline {:.1} ms)",
                            frame_ms, baseline_ms
                        ),
                    });
                }
            }
            HotEventKind::Empty => {}
        }
    }

    let mut causes: Vec<ProbableCause> = Vec::new();

    // 1. DPC / ISR Driver Spike Attribution
    if let Some((&top_idx, &(max_us, sum_us, cnt, core))) = dpc_by_driver
        .iter()
        .max_by_key(|(_, (max_u, sum_u, _, _))| (*max_u, *sum_u))
    {
        if max_us >= 500 || sum_us >= 1_500 {
            let drv = drivers.name(top_idx).unwrap_or("kernel-driver.sys");
            let (_, fix) = classify_driver_name(drv);
            let mut conf: f64 = if max_us >= 4_000 {
                0.90
            } else if max_us >= 2_000 {
                0.80
            } else if max_us >= 1_000 {
                0.68
            } else {
                0.52
            };
            if audio_near_trigger {
                conf = (conf + 0.08).min(0.97);
            }
            if core == 0 {
                conf = (conf + 0.04).min(0.97);
            }
            let (fix_en, fix_ru) = match fix {
                Some("gpu_irq_msi") => (
                    Some("Move GPU IRQ / MSI".to_string()),
                    Some("Перенести IRQ / MSI GPU".to_string()),
                ),
                Some("nic_tune") => (
                    Some("Tune NIC & RSS".to_string()),
                    Some("Настроить NIC и RSS".to_string()),
                ),
                Some("bus_power") => (
                    Some("Disable USB/ASPM Power Save".to_string()),
                    Some("Отключить энергосбережение USB/ASPM".to_string()),
                ),
                _ => (None, None),
            };
            causes.push(ProbableCause {
                cause_id: "dpc_driver".to_string(),
                confidence: round2(conf),
                title_en: format!("DPC/ISR Driver Spike ({drv})"),
                title_ru: format!("DPC/ISR спайк драйвера ({drv})"),
                detail_en: format!(
                    "{drv} blocked CPU {core} for up to {:.2} ms ({cnt} burst(s), {:.2} ms total) inside the 280 ms stutter window.",
                    (max_us as f64) / 1000.0,
                    (sum_us as f64) / 1000.0
                ),
                detail_ru: format!(
                    "Драйвер {drv} удерживал CPU {core} до {:.2} мс ({cnt} всплеск(ов), всего {:.2} мс) в окне 280 мс вокруг фриза.",
                    (max_us as f64) / 1000.0,
                    (sum_us as f64) / 1000.0
                ),
                driver_or_target: Some(drv.to_string()),
                fix_action: fix.map(str::to_string),
                fix_label_en: fix_en,
                fix_label_ru: fix_ru,
            });
        }
    }

    // 2. Shader Compilation / D3D12 PSO Stall
    if shader_events > 0 {
        let conf = (0.72 + ((shader_events.min(5) as f64) * 0.05)).min(0.94);
        causes.push(ProbableCause {
            cause_id: "shader_compile".to_string(),
            confidence: round2(conf),
            title_en: "D3D12 Shader / PSO Compilation Stall".to_string(),
            title_ru: "Компиляция шейдеров / PSO (D3D12)".to_string(),
            detail_en: format!(
                "Detected {shader_events} runtime D3D12 pipeline state / shader compilation event(s). This is game shader compilation (often right after a GPU driver update), not an OS scheduler fault."
            ),
            detail_ru: format!(
                "Зафиксировано {shader_events} событий компиляции шейдеров/PSO D3D12. Это компиляция шейдеров игры (часто сразу после обновления драйвера GPU), а не проблема планировщика ОС."
            ),
            driver_or_target: Some("D3D12 PSO".to_string()),
            fix_action: Some("open_shaders".to_string()),
            fix_label_en: Some("Inspect Shader Cache".to_string()),
            fix_label_ru: Some("Проверить кэш шейдеров".to_string()),
        });
    }

    // 3. VRAM Paging / Overcommit
    if vram_paging_events >= 2 {
        let conf = (0.58 + ((vram_paging_events.min(8) as f64) * 0.04)).min(0.88);
        causes.push(ProbableCause {
            cause_id: "vram_paging".to_string(),
            confidence: round2(conf),
            title_en: "VRAM Paging / Memory Overcommit".to_string(),
            title_ru: "Свопинг видеопамяти (VRAM Overcommit)".to_string(),
            detail_en: format!(
                "{vram_paging_events} VidMm VRAM paging/eviction events coincided with the hitch. Lowering texture quality or closing browser GPU tabs usually eliminates this."
            ),
            detail_ru: format!(
                "Зафиксировано {vram_paging_events} событий выгрузки/подкачки VRAM (VidMm). Снижение качества текстур или закрытие GPU-вкладок браузера устраняет такие фризы."
            ),
            driver_or_target: Some("dxgkrnl / VidMm".to_string()),
            fix_action: None,
            fix_label_en: None,
            fix_label_ru: None,
        });
    }

    // 4. Hard Page Faults / RAM Standby Pressure
    if hard_faults >= 4 || hard_fault_total_us >= 8_000 {
        let conf = (0.54 + ((hard_faults.min(12) as f64) * 0.03)).min(0.86);
        causes.push(ProbableCause {
            cause_id: "memory_fault".to_string(),
            confidence: round2(conf),
            title_en: "Hard Page Faults / Memory Reclamation".to_string(),
            title_ru: "Жёсткие ошибки страниц RAM (Page Faults)".to_string(),
            detail_en: format!(
                "{hard_faults} hard page fault(s) ({:.1} ms cumulative) stalled memory allocation during the frame.",
                (hard_fault_total_us as f64) / 1000.0
            ),
            detail_ru: format!(
                "{hard_faults} жёстких page faults (всего {:.1} мс) затормозили выделение памяти в момент кадра.",
                (hard_fault_total_us as f64) / 1000.0
            ),
            driver_or_target: Some("Standby RAM".to_string()),
            fix_action: Some("purge_standby".to_string()),
            fix_label_en: Some("Purge Standby RAM".to_string()),
            fix_label_ru: Some("Очистить Standby RAM".to_string()),
        });
    }

    // 5. Synchronous Disk I/O Stall
    if disk_stalls > 0 {
        let conf = if disk_max_us >= 15_000 {
            0.84
        } else if disk_max_us >= 8_000 {
            0.70
        } else {
            0.55
        };
        causes.push(ProbableCause {
            cause_id: "disk_io".to_string(),
            confidence: round2(conf),
            title_en: "Disk I/O Asset Streaming Stall".to_string(),
            title_ru: "Задержка дискового ввода-вывода (Disk I/O)".to_string(),
            detail_en: format!(
                "{disk_stalls} slow disk I/O operation(s) peaking at {:.1} ms blocked frame completion.",
                (disk_max_us as f64) / 1000.0
            ),
            detail_ru: format!(
                "{disk_stalls} медленных операций диска (пик {:.1} мс) задержали подготовку кадра.",
                (disk_max_us as f64) / 1000.0
            ),
            driver_or_target: Some("Storage I/O".to_string()),
            fix_action: None,
            fix_label_en: None,
            fix_label_ru: None,
        });
    }

    // 6. Background Antimalware / Defender Scan
    if antimalware_events > 0 {
        let conf = (0.62 + ((antimalware_events.min(6) as f64) * 0.04)).min(0.86);
        causes.push(ProbableCause {
            cause_id: "antimalware".to_string(),
            confidence: round2(conf),
            title_en: "Background Antimalware / Defender Scan".to_string(),
            title_ru: "Фоновое сканирование Antimalware / Defender".to_string(),
            detail_en: format!(
                "Captured {antimalware_events} Windows Antimalware scan event(s) during the stutter. Adding the game folder to Defender exclusions prevents mid-game I/O spikes."
            ),
            detail_ru: format!(
                "Зафиксировано {antimalware_events} событий сканирования Windows Antimalware в момент фриза. Добавление папки игры в исключения Defender убирает такие спайки."
            ),
            driver_or_target: Some("MsMpEng.exe".to_string()),
            fix_action: None,
            fix_label_en: None,
            fix_label_ru: None,
        });
    }

    // 7. DWM Compositor Glitch
    if dwm_glitches > 0 {
        causes.push(ProbableCause {
            cause_id: "dwm_glitch".to_string(),
            confidence: 0.66,
            title_en: "DWM Desktop Compositor Glitch".to_string(),
            title_ru: "Сбой композитора рабочего стола (DWM)".to_string(),
            detail_en: format!(
                "Dwm-Core emitted {dwm_glitches} SCHEDULE_GLITCH event(s). Common with multi-monitor mixed Hz or MPO issues."
            ),
            detail_ru: format!(
                "Dwm-Core выдал {dwm_glitches} сбоев SCHEDULE_GLITCH. Часто встречается при разных Гц мониторов или проблемах MPO."
            ),
            driver_or_target: Some("dwm.exe".to_string()),
            fix_action: Some("toggle_mpo".to_string()),
            fix_label_en: Some("Check MPO / Flip Model".to_string()),
            fix_label_ru: Some("Проверить MPO / Flip Model".to_string()),
        });
    }

    // 8. System-wide Audio + Frame Correlation / Possible BIOS SMI Firmware Pause
    if audio_glitches > 0 && causes.is_empty() {
        causes.push(ProbableCause {
            cause_id: "smi_firmware".to_string(),
            confidence: 0.78,
            title_en: "System-Wide Hitch (Possible Firmware / BIOS SMI)".to_string(),
            title_ru: "Общесистемный фриз (вероятно BIOS SMI / питание)".to_string(),
            detail_en: format!(
                "Audio render glitched simultaneously with a {:.1} ms visual stall while no kernel driver or disk stall appeared in ETW — classic signature of BIOS SMI, fTPM, or RGB/EC polling.",
                frame_ms
            ),
            detail_ru: format!(
                "Звук и кадр ({:.1} мс) одновременно споткнулись при чистом ETW по драйверам и диску — классический признак BIOS SMI, fTPM или опроса датчиков RGB/EC.",
                frame_ms
            ),
            driver_or_target: Some("BIOS SMI / Audio".to_string()),
            fix_action: Some("open_audit".to_string()),
            fix_label_en: Some("Open 16-Point Audit".to_string()),
            fix_label_ru: Some("Открыть аудит системы".to_string()),
        });
    } else if audio_near_trigger && !causes.is_empty() {
        causes.push(ProbableCause {
            cause_id: "audio_correl".to_string(),
            confidence: 0.64,
            title_en: "Confirmed System-Wide Hitch (Audio Dropped Too)".to_string(),
            title_ru: "Подтверждён общесистемный фриз (дёрнулся звук)".to_string(),
            detail_en: "Windows Audio GlitchDetection fired within ±45 ms of the frame spike, confirming a machine-level pause rather than an isolated game engine hitch.".to_string(),
            detail_ru: "Windows Audio GlitchDetection сработал в пределах ±45 мс от спайка кадра — это системная пауза, а не локальный статтер движка игры.".to_string(),
            driver_or_target: Some("Audio Pipeline".to_string()),
            fix_action: None,
            fix_label_en: None,
            fix_label_ru: None,
        });
    }

    // 10. Honest Zero-Placebo Fallback: Game Engine / Traversal Stutter
    if causes.is_empty() {
        causes.push(ProbableCause {
            cause_id: "engine_stutter".to_string(),
            confidence: 0.72,
            title_en: "Game Engine / Traversal Stutter (OS Clean)".to_string(),
            title_ru: "Статтер движка игры / подгрузка мира (ОС чиста)".to_string(),
            detail_en: format!(
                "Frame spiked to {:.1} ms while DPC/ISR, audio, VRAM paging, disk I/O, and background apps remained quiet. This hitch originates inside the game engine itself.",
                frame_ms
            ),
            detail_ru: format!(
                "Кадр подскочил до {:.1} мс, но DPC/ISR, звук, VRAM, диск и фон были спокойны. Этот фриз вызван самим движком игры (traversal/GC), а не Windows.",
                frame_ms
            ),
            driver_or_target: None,
            fix_action: None,
            fix_label_en: None,
            fix_label_ru: None,
        });
    }

    causes.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
    causes.truncate(4);
    timeline.truncate(16);

    (causes, timeline, audio_glitches > 0)
}

fn query_primary_display_hz() -> u32 {
    unsafe {
        let mut dm = DEVMODEW {
            dmSize: std::mem::size_of::<DEVMODEW>() as u16,
            ..Default::default()
        };
        let ok = EnumDisplaySettingsExW(
            PCWSTR::null(),
            ENUM_DISPLAY_SETTINGS_MODE(ENUM_CURRENT_SETTINGS.0),
            &mut dm,
            ENUM_DISPLAY_SETTINGS_FLAGS(0),
        );
        if ok.as_bool() && dm.dmDisplayFrequency >= 30 && dm.dmDisplayFrequency <= 500 {
            dm.dmDisplayFrequency
        } else {
            60
        }
    }
}

fn current_foreground_pid() -> u32 {
    unsafe {
        let hwnd: HWND = GetForegroundWindow();
        if hwnd.0.is_null() {
            return 0;
        }
        let mut pid = 0u32;
        let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        pid
    }
}

fn query_qpc_frequency() -> f64 {
    unsafe {
        let mut freq: i64 = 0;
        if QueryPerformanceFrequency(&mut freq).is_ok() && freq > 0 {
            freq as f64
        } else {
            10_000_000.0
        }
    }
}

/// Snapshot loaded kernel `.sys` drivers with exact base + size via NtQuerySystemInformation(11),
/// falling back gracefully to EnumDeviceDrivers if unavailable.
pub fn snapshot_kernel_drivers() -> DriverSymbolTable {
    if let Some(table) = snapshot_drivers_via_ntapi() {
        if !table.ranges.is_empty() {
            return table;
        }
    }
    snapshot_drivers_via_psapi()
}

fn snapshot_drivers_via_ntapi() -> Option<DriverSymbolTable> {
    unsafe {
        let mut buf_size: u32 = 256 * 1024;
        for _ in 0..4 {
            let word_len = (buf_size as usize).div_ceil(std::mem::size_of::<u64>());
            let mut words = vec![0u64; word_len];
            let byte_cap = words.len() * std::mem::size_of::<u64>();
            let mut needed: u32 = 0;
            let status = nt_query_system_information(
                SYSTEM_MODULE_INFORMATION_CLASS,
                words.as_mut_ptr() as *mut c_void,
                byte_cap as u32,
                &mut needed,
            );
            if status == STATUS_INFO_LENGTH_MISMATCH {
                buf_size = needed.saturating_add(65536).min(16 * 1024 * 1024);
                continue;
            }
            if status != 0 {
                return None;
            }
            if byte_cap < 8 {
                return None;
            }
            let bytes_ptr = words.as_ptr() as *const u8;
            let count = std::ptr::read_unaligned(bytes_ptr as *const u32) as usize;
            let header_offset = std::mem::align_of::<RtlProcessModuleInformation>().max(8);
            let item_size = std::mem::size_of::<RtlProcessModuleInformation>();
            let max_items = byte_cap.saturating_sub(header_offset) / item_size;
            let safe_count = count.min(max_items).min(2048);

            let mut names = Vec::with_capacity(safe_count);
            let mut ranges = Vec::with_capacity(safe_count);
            for i in 0..safe_count {
                let ptr = bytes_ptr.add(header_offset + i * item_size)
                    as *const RtlProcessModuleInformation;
                let info = std::ptr::read_unaligned(ptr);
                let base = info.image_base as u64;
                let size = info.image_size as u64;
                if base == 0 || size == 0 {
                    continue;
                }
                let start_off = (info.offset_to_file_name as usize).min(255);
                let slice = &info.full_path_name[start_off..];
                let nul_pos = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
                let raw_name = String::from_utf8_lossy(&slice[..nul_pos])
                    .trim()
                    .to_string();
                let name = if raw_name.is_empty() {
                    format!("driver_{i}.sys")
                } else {
                    raw_name
                };
                if names.len() >= (u16::MAX as usize) {
                    break;
                }
                let name_idx = names.len() as u16;
                names.push(name);
                ranges.push(DriverRange {
                    start: base,
                    end: base.saturating_add(size),
                    name_idx,
                });
            }
            ranges.sort_by_key(|r| r.start);
            return Some(DriverSymbolTable { ranges, names });
        }
        None
    }
}

fn snapshot_drivers_via_psapi() -> DriverSymbolTable {
    unsafe {
        let mut needed: u32 = 0;
        let _ = EnumDeviceDrivers(std::ptr::null_mut(), 0, &mut needed);
        let count = (needed as usize / std::mem::size_of::<*mut c_void>()).clamp(64, 1024);
        let mut bases: Vec<*mut c_void> = vec![std::ptr::null_mut(); count];
        let mut actual_bytes: u32 = 0;
        if EnumDeviceDrivers(
            bases.as_mut_ptr(),
            (bases.len() * std::mem::size_of::<*mut c_void>()) as u32,
            &mut actual_bytes,
        )
        .is_err()
        {
            return DriverSymbolTable::default();
        }
        let actual_count =
            (actual_bytes as usize / std::mem::size_of::<*mut c_void>()).min(bases.len());
        let mut raw: Vec<(u64, String)> = Vec::with_capacity(actual_count);
        let mut name_buf = [0u16; 260];
        for &base_ptr in &bases[..actual_count] {
            let addr = base_ptr as u64;
            if addr == 0 {
                continue;
            }
            let len = GetDeviceDriverBaseNameW(base_ptr as *const c_void, &mut name_buf) as usize;
            if len > 0 {
                let name = String::from_utf16_lossy(&name_buf[..len.min(name_buf.len())]);
                raw.push((addr, name));
            }
        }
        raw.sort_by_key(|(addr, _)| *addr);
        let mut names = Vec::with_capacity(raw.len());
        let mut ranges = Vec::with_capacity(raw.len());
        for (i, (start, name)) in raw.iter().enumerate() {
            if names.len() >= (u16::MAX as usize) {
                break;
            }
            let next_start = raw
                .get(i + 1)
                .map(|(n, _)| *n)
                .unwrap_or_else(|| start.saturating_add(16 * 1024 * 1024));
            let end = next_start.min(start.saturating_add(64 * 1024 * 1024));
            let name_idx = names.len() as u16;
            names.push(name.clone());
            ranges.push(DriverRange {
                start: *start,
                end,
                name_idx,
            });
        }
        DriverSymbolTable { ranges, names }
    }
}

struct CallbackContext {
    source: SessionSource,
    core: Arc<Mutex<RecorderCore>>,
    drivers: Arc<DriverSymbolTable>,
    stop_flag: Arc<AtomicBool>,
    events_lost: Arc<AtomicU64>,
    persist_tx: SyncSender<Vec<StutterEventReport>>,
    cached_fg_pid: Arc<AtomicU32>,
    fg_last_refresh_us: Arc<AtomicI64>,
    qpc_freq: f64,
}

impl CallbackContext {
    #[inline]
    fn ticks_to_us(&self, ticks: i64) -> i64 {
        ((ticks as f64) * 1_000_000.0 / self.qpc_freq) as i64
    }

    #[inline]
    fn refresh_and_get_fg_pid(&self, now_us: i64) -> u32 {
        let last = self.fg_last_refresh_us.load(Ordering::Relaxed);
        if now_us.saturating_sub(last) >= FG_PID_REFRESH_US
            && self
                .fg_last_refresh_us
                .compare_exchange(last, now_us, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            let pid = current_foreground_pid();
            self.cached_fg_pid.store(pid, Ordering::Relaxed);
            return pid;
        }
        self.cached_fg_pid.load(Ordering::Relaxed)
    }
}

unsafe extern "system" fn etw_buffer_callback(logfile: *mut EVENT_TRACE_LOGFILEW) -> u32 {
    if logfile.is_null() {
        return 0;
    }
    let ctx_ptr = (*logfile).Context as *const CallbackContext;
    if ctx_ptr.is_null() {
        return 0;
    }
    let ctx = &*ctx_ptr;
    let lost = (*logfile).EventsLost as u64;
    if lost > 0 {
        ctx.events_lost.fetch_max(lost, Ordering::Relaxed);
    }
    if ctx.stop_flag.load(Ordering::Relaxed) {
        0
    } else {
        1
    }
}

unsafe extern "system" fn etw_event_record_callback(record: *mut EVENT_RECORD) {
    if record.is_null() {
        return;
    }
    let rec = &*record;
    let ctx_ptr = rec.UserContext as *const CallbackContext;
    if ctx_ptr.is_null() {
        return;
    }
    let ctx = &*ctx_ptr;
    if ctx.stop_flag.load(Ordering::Relaxed) {
        return;
    }

    let hdr = &rec.EventHeader;
    let provider = hdr.ProviderId;
    let desc = &hdr.EventDescriptor;
    let ts_us = ctx.ticks_to_us(hdr.TimeStamp);
    let core_idx = extract_event_core_index(
        hdr.Flags,
        rec.BufferContext.Anonymous.ProcessorIndex,
        rec.BufferContext.Anonymous.Anonymous.ProcessorNumber,
    );
    let pid = hdr.ProcessId;
    let data = if !rec.UserData.is_null() && rec.UserDataLength > 0 {
        std::slice::from_raw_parts(rec.UserData as *const u8, rec.UserDataLength as usize)
    } else {
        &[]
    };

    let mut hot: Option<HotEvent> = None;

    if provider == GUID_PERFINFO {
        // Classic NT Kernel PerfInfo DPC (66, 68, 69) / ISR (67)
        let is_dpc = matches!(desc.Opcode, 66 | 68 | 69);
        let is_isr = desc.Opcode == 67;
        if (is_dpc || is_isr) && data.len() >= 16 {
            let initial_time = i64::from_le_bytes([
                data[0], data[1], data[2], data[3], data[4], data[5], data[6], data[7],
            ]);
            let routine = u64::from_le_bytes([
                data[8], data[9], data[10], data[11], data[12], data[13], data[14], data[15],
            ]);
            let raw_delta = hdr.TimeStamp.saturating_sub(initial_time);
            let dur_us = if raw_delta > 0 {
                ctx.ticks_to_us(raw_delta).clamp(0, u32::MAX as i64) as u32
            } else {
                0
            };
            if dur_us >= 30 {
                // Lock-free O(log N) binary search against immutable driver table
                let drv_idx = ctx.drivers.resolve_idx(routine);
                hot = Some(HotEvent {
                    timestamp_us: ts_us,
                    duration_us: dur_us,
                    pid: 0,
                    core: core_idx,
                    driver_idx: drv_idx,
                    kind: if is_isr {
                        HotEventKind::IsrSpike
                    } else {
                        HotEventKind::DpcSpike
                    },
                    sub_code: desc.Opcode,
                    extra: 0,
                });
            }
        }
    } else if provider == GUID_DXGI {
        // Present Start (42) / PresentMultiplaneOverlay Start (55)
        if matches!(desc.Id, 42 | 55) {
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: 0,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::FramePresent,
                sub_code: (desc.Id & 0xFF) as u8,
                extra: 0,
            });
        }
    } else if provider == GUID_DXGKRNL {
        // VidMm Paging / Eviction events vs Flip fallback (Vulkan / DX12 flips)
        if matches!(desc.Id, 184 | 168 | 259) {
            // DxgKrnl Present / Flip events (serves Vulkan/DX12 when DXGI Present isn't emitted)
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: 0,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::FramePresent,
                sub_code: (desc.Id & 0xFF) as u8,
                extra: 1,
            });
        } else if (desc.Keyword & 0x4) != 0 && matches!(desc.Task, 30..=45) {
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: 0,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::VramPaging,
                sub_code: (desc.Id & 0xFF) as u8,
                extra: 0,
            });
        }
    } else if provider == GUID_D3D12 {
        // Strictly match D3D12 Runtime PSO / Pipeline creation event IDs
        if is_d3d12_pso_create_event(desc.Id, desc.Opcode) {
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: 0,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::ShaderPsoCompile,
                sub_code: (desc.Id & 0xFF) as u8,
                extra: 0,
            });
        }
    } else if provider == GUID_DWM_CORE {
        // Task 17 / Event ID 24: SCHEDULE_GLITCH
        if desc.Id == 24 || desc.Task == 17 {
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: 0,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::DwmGlitch,
                sub_code: (desc.Id & 0xFF) as u8,
                extra: 0,
            });
        }
    } else if provider == GUID_AUDIO {
        // Audio GlitchDetection Event IDs 26..=49
        if (26..=49).contains(&desc.Id) {
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: 0,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::AudioGlitch,
                sub_code: desc.Id as u8,
                extra: 0,
            });
        }
    } else if provider == GUID_ANTIMALWARE {
        if is_antimalware_scan_event(desc.Id, desc.Opcode) {
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: 0,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::AntimalwareScan,
                sub_code: (desc.Id & 0xFF) as u8,
                extra: 0,
            });
        }
    } else if provider == GUID_PAGEFAULT && desc.Opcode == 32 && data.len() >= 8 {
        // Classic HardFault: InitialTime is first i64
        let initial_time = i64::from_le_bytes([
            data[0], data[1], data[2], data[3], data[4], data[5], data[6], data[7],
        ]);
        let raw_delta = hdr.TimeStamp.saturating_sub(initial_time);
        let dur_us = if raw_delta > 0 {
            ctx.ticks_to_us(raw_delta).clamp(0, u32::MAX as i64) as u32
        } else {
            500
        };
        hot = Some(HotEvent {
            timestamp_us: ts_us,
            duration_us: dur_us,
            pid,
            core: core_idx,
            driver_idx: u16::MAX,
            kind: HotEventKind::HardPageFault,
            sub_code: desc.Opcode,
            extra: 0,
        });
    } else if provider == GUID_DISKIO && matches!(desc.Opcode, 10 | 11) && data.len() >= 48 {
        // Classic DiskIo Read(10)/Write(11): HighResResponseTime at offset 40 on x64
        let resp_ticks = i64::from_le_bytes([
            data[40], data[41], data[42], data[43], data[44], data[45], data[46], data[47],
        ]);
        let dur_us = if resp_ticks > 0 {
            ctx.ticks_to_us(resp_ticks).clamp(0, u32::MAX as i64) as u32
        } else {
            0
        };
        if dur_us >= 2_500 {
            hot = Some(HotEvent {
                timestamp_us: ts_us,
                duration_us: dur_us,
                pid,
                core: core_idx,
                driver_idx: u16::MAX,
                kind: HotEventKind::DiskIoStall,
                sub_code: desc.Opcode,
                extra: 0,
            });
        }
    }

    if let Some(ev) = hot {
        let fg_pid = if ev.kind == HotEventKind::FramePresent {
            ctx.refresh_and_get_fg_pid(ts_us)
        } else {
            0
        };
        let (maybe_persist, new_pid) = {
            let mut guard = lock_or_recover(&ctx.core);
            let (report_opt, pid_opt) = guard.ingest_hot_event_from(ctx.source, ev, fg_pid);
            let persist = report_opt.map(|_| guard.reports.clone());
            (persist, pid_opt)
        };
        if let Some(resolved_pid) = new_pid {
            let exe_name = query_process_image_path(resolved_pid)
                .and_then(|p| p.file_name().and_then(|n| n.to_str()).map(str::to_string));
            let mut guard = lock_or_recover(&ctx.core);
            if guard.target_pid == Some(resolved_pid) {
                guard.target_pid_exe = exe_name;
            }
        }
        if let Some(reports) = maybe_persist {
            // Non-blocking handoff to background writer so ProcessTrace never stalls on fsync.
            let _ = ctx.persist_tx.try_send(reports);
        }
    } else {
        // Still advance this session's watermark so dual-session freeze never stalls on quiet events.
        let maybe_persist = {
            let mut guard = lock_or_recover(&ctx.core);
            guard.advance_watermark(ctx.source, ts_us);
            guard
                .try_finalize_pending(ts_us)
                .map(|_| guard.reports.clone())
        };
        if let Some(reports) = maybe_persist {
            let _ = ctx.persist_tx.try_send(reports);
        }
    }
}

fn build_trace_properties_buf(
    session_name: &str,
    log_file_mode: u32,
    enable_flags: EVENT_TRACE_FLAG,
) -> Vec<u64> {
    let props_size = std::mem::size_of::<EVENT_TRACE_PROPERTIES>();
    let name_wide = to_wide_null(session_name);
    let name_bytes = name_wide.len() * 2;
    let total_size = props_size + name_bytes + 64;
    let word_len = total_size.div_ceil(std::mem::size_of::<u64>());
    let actual_byte_len = word_len * std::mem::size_of::<u64>();
    let mut words = vec![0u64; word_len];

    unsafe {
        let base_ptr = words.as_mut_ptr() as *mut u8;
        let props = &mut *(words.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES);
        props.Wnode.BufferSize = actual_byte_len as u32;
        props.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
        props.Wnode.ClientContext = 1; // QPC high-resolution clock
        props.BufferSize = 64; // 64 KB per buffer
        props.MinimumBuffers = 8;
        props.MaximumBuffers = 32;
        props.FlushTimer = 1; // 1s flush for live UI responsiveness
        props.LogFileMode = log_file_mode;
        props.EnableFlags = enable_flags;
        props.LoggerNameOffset = props_size as u32;

        let dst = base_ptr.add(props_size) as *mut u16;
        std::ptr::copy_nonoverlapping(name_wide.as_ptr(), dst, name_wide.len());
    }
    words
}

fn stop_etw_session_by_name(session_name: &str) {
    let wide = to_wide_null(session_name);
    let mut buf = build_trace_properties_buf(session_name, 0, EVENT_TRACE_FLAG(0));
    unsafe {
        let _ = ControlTraceW(
            CONTROLTRACE_HANDLE::default(),
            PCWSTR(wide.as_ptr()),
            buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
            EVENT_TRACE_CONTROL_STOP,
        );
    }
}

fn start_kernel_etw_session() -> Result<CONTROLTRACE_HANDLE, String> {
    stop_etw_session_by_name(KERNEL_SESSION_NAME);
    let wide = to_wide_null(KERNEL_SESSION_NAME);
    let flags = EVENT_TRACE_FLAG(
        EVENT_TRACE_FLAG_DPC.0
            | EVENT_TRACE_FLAG_INTERRUPT.0
            | EVENT_TRACE_FLAG_MEMORY_HARD_FAULTS.0
            | EVENT_TRACE_FLAG_DISK_IO.0,
    );
    let mut buf = build_trace_properties_buf(
        KERNEL_SESSION_NAME,
        EVENT_TRACE_REAL_TIME_MODE | EVENT_TRACE_SYSTEM_LOGGER_MODE,
        flags,
    );
    let mut handle = CONTROLTRACE_HANDLE::default();
    let err = unsafe {
        StartTraceW(
            &mut handle,
            PCWSTR(wide.as_ptr()),
            buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
        )
    };
    if err != ERROR_SUCCESS {
        return Err(format!(
            "StartTraceW({KERNEL_SESSION_NAME}) failed with Win32 error {}",
            err.0
        ));
    }
    Ok(handle)
}

fn start_frame_etw_session() -> Result<CONTROLTRACE_HANDLE, String> {
    stop_etw_session_by_name(FRAME_SESSION_NAME);
    let wide = to_wide_null(FRAME_SESSION_NAME);
    let mut buf = build_trace_properties_buf(
        FRAME_SESSION_NAME,
        EVENT_TRACE_REAL_TIME_MODE,
        EVENT_TRACE_FLAG(0),
    );
    let mut handle = CONTROLTRACE_HANDLE::default();
    let err = unsafe {
        StartTraceW(
            &mut handle,
            PCWSTR(wide.as_ptr()),
            buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES,
        )
    };
    if err != ERROR_SUCCESS {
        return Err(format!(
            "StartTraceW({FRAME_SESSION_NAME}) failed with Win32 error {}",
            err.0
        ));
    }

    // Enable graphics, DWM, Audio GlitchDetection & Antimalware providers (best-effort per provider)
    let providers: &[(GUID, u8, u64)] = &[
        (GUID_DXGI, TRACE_LEVEL_INFORMATION as u8, 0),
        (
            GUID_DXGKRNL,
            TRACE_LEVEL_INFORMATION as u8,
            KEYWORD_DXGKRNL_CAPTURE,
        ),
        (GUID_D3D12, TRACE_LEVEL_INFORMATION as u8, KEYWORD_D3D12_PSO),
        (
            GUID_DWM_CORE,
            TRACE_LEVEL_INFORMATION as u8,
            KEYWORD_DWM_SCHEDULE,
        ),
        (GUID_AUDIO, TRACE_LEVEL_VERBOSE as u8, KEYWORD_AUDIO_GLITCH),
        (
            GUID_ANTIMALWARE,
            TRACE_LEVEL_INFORMATION as u8,
            KEYWORD_ANTIMALWARE_SCAN,
        ),
    ];

    for &(guid, level, keyword) in providers {
        unsafe {
            let _ = EnableTraceEx2(
                handle,
                &guid,
                EVENT_CONTROL_CODE_ENABLE_PROVIDER.0,
                level,
                keyword,
                0,
                0,
                None,
            );
        }
    }

    Ok(handle)
}

#[allow(clippy::too_many_arguments)]
fn spawn_consumer_thread(
    session_name: &'static str,
    source: SessionSource,
    core: Arc<Mutex<RecorderCore>>,
    drivers: Arc<DriverSymbolTable>,
    stop_flag: Arc<AtomicBool>,
    events_lost: Arc<AtomicU64>,
    persist_tx: SyncSender<Vec<StutterEventReport>>,
    cached_fg_pid: Arc<AtomicU32>,
    fg_last_refresh_us: Arc<AtomicI64>,
    qpc_freq: f64,
) -> (JoinHandle<()>, mpsc::Receiver<Result<(), String>>) {
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let handle = thread::spawn(move || {
        let mut wide = to_wide_null(session_name);
        let ctx = Box::new(CallbackContext {
            source,
            core,
            drivers,
            stop_flag: Arc::clone(&stop_flag),
            events_lost,
            persist_tx,
            cached_fg_pid,
            fg_last_refresh_us,
            qpc_freq,
        });
        let ctx_raw = Box::into_raw(ctx);

        let mut logfile = EVENT_TRACE_LOGFILEW {
            LoggerName: PWSTR(wide.as_mut_ptr()),
            BufferCallback: Some(etw_buffer_callback),
            Context: ctx_raw as *mut c_void,
            ..Default::default()
        };
        logfile.Anonymous1.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME
            | PROCESS_TRACE_MODE_EVENT_RECORD
            | PROCESS_TRACE_MODE_RAW_TIMESTAMP;
        logfile.Anonymous2.EventRecordCallback = Some(etw_event_record_callback);

        let trace_handle: PROCESSTRACE_HANDLE = unsafe { OpenTraceW(&mut logfile) };
        if trace_handle.Value != INVALID_PROCESSTRACE_HANDLE_VAL && trace_handle.Value != 0 {
            let _ = ready_tx.send(Ok(()));
            let handles = [trace_handle];
            unsafe {
                let _ = ProcessTrace(&handles, None::<*const FILETIME>, None::<*const FILETIME>);
                let _ = CloseTrace(trace_handle);
            }
        } else {
            let _ = ready_tx.send(Err(format!("OpenTraceW({session_name}) failed")));
        }

        // Reclaim CallbackContext after ProcessTrace has completely exited
        unsafe {
            let _ = Box::from_raw(ctx_raw);
        }
    });
    (handle, ready_rx)
}

fn spawn_report_writer_thread(
    reports_path: PathBuf,
) -> (SyncSender<Vec<StutterEventReport>>, JoinHandle<()>) {
    let (tx, rx) = mpsc::sync_channel::<Vec<StutterEventReport>>(4);
    let handle = thread::spawn(move || {
        while let Ok(mut latest) = rx.recv() {
            // Coalesce bursty updates so we only write the latest snapshot once.
            while let Ok(newer) = rx.try_recv() {
                latest = newer;
            }
            if let Ok(json) = serde_json::to_string_pretty(&latest) {
                let _ = write_json_atomic(&reports_path, json.as_bytes());
            }
        }
    });
    (tx, handle)
}

struct ActiveSessions {
    simulated: bool,
    stop_flag: Arc<AtomicBool>,
    started_at: String,
    kernel_thread: Option<JoinHandle<()>>,
    frame_thread: Option<JoinHandle<()>>,
    writer_thread: Option<JoinHandle<()>>,
}

impl ActiveSessions {
    fn shutdown(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        if !self.simulated {
            stop_etw_session_by_name(KERNEL_SESSION_NAME);
            stop_etw_session_by_name(FRAME_SESSION_NAME);
        }
        if let Some(h) = self.kernel_thread.take() {
            let _ = h.join();
        }
        if let Some(h) = self.frame_thread.take() {
            let _ = h.join();
        }
        if let Some(h) = self.writer_thread.take() {
            let _ = h.join();
        }
    }
}

impl Drop for ActiveSessions {
    fn drop(&mut self) {
        if self.kernel_thread.is_some()
            || self.frame_thread.is_some()
            || self.writer_thread.is_some()
        {
            self.shutdown();
        }
    }
}

pub struct EtwRecorderState {
    reports_path: PathBuf,
    core: Arc<Mutex<RecorderCore>>,
    events_lost: Arc<AtomicU64>,
    lifecycle_lock: Mutex<()>,
    active: Mutex<Option<ActiveSessions>>,
    last_error: Mutex<Option<String>>,
}

impl EtwRecorderState {
    pub fn new(base_dir: PathBuf) -> Self {
        let reports_path = base_dir.join("stutter_events.json");
        let existing: Vec<StutterEventReport> = fs::read_to_string(&reports_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let hz = query_primary_display_hz();
        Self {
            reports_path,
            core: Arc::new(Mutex::new(RecorderCore::new(
                hz,
                Arc::new(DriverSymbolTable::default()),
                existing,
            ))),
            events_lost: Arc::new(AtomicU64::new(0)),
            lifecycle_lock: Mutex::new(()),
            active: Mutex::new(None),
            last_error: Mutex::new(None),
        }
    }

    pub fn is_running(&self) -> bool {
        lock_or_recover(&self.active).is_some()
    }

    pub fn set_sensitivity(&self, sensitivity: &str) -> StutterSensitivity {
        let parsed = StutterSensitivity::parse(sensitivity);
        lock_or_recover(&self.core).sensitivity = parsed;
        parsed
    }

    pub fn set_active_game_hint(&self, exe_name: Option<String>) {
        lock_or_recover(&self.core).hint_exe = exe_name;
    }

    pub fn start(&self, safety: &SafetyVault) -> Result<StutterRecorderSnapshot, String> {
        let _life_guard = lock_or_recover(&self.lifecycle_lock);

        if lock_or_recover(&self.active).is_some() {
            return Ok(self.snapshot(safety));
        }

        if safety.is_dry_run() {
            let hz = query_primary_display_hz();
            self.events_lost.store(0, Ordering::Relaxed);
            lock_or_recover(&self.core).reset_live_metrics(
                hz,
                Arc::new(DriverSymbolTable::default()),
                false,
                false,
            );
            *lock_or_recover(&self.last_error) = None;
            *lock_or_recover(&self.active) = Some(ActiveSessions {
                simulated: true,
                stop_flag: Arc::new(AtomicBool::new(false)),
                started_at: Local::now().format("%H:%M:%S").to_string(),
                kernel_thread: None,
                frame_thread: None,
                writer_thread: None,
            });
            safety.record_log(
                "etw",
                "ETW Flight Recorder Started (Dry-Run)",
                "StartTraceW(ApexCore-Kernel-ETW + ApexCore-Frame-ETW)",
                true,
                true,
                "[SIMULATED] Dry-Run active: simulated passive ETW flight recorder without opening kernel sessions or writing stutter_events.json.".to_string(),
            );
            return Ok(self.snapshot(safety));
        }

        if !safety.is_admin() {
            let msg =
                "Administrator privileges are required to open real-time Windows ETW sessions."
                    .to_string();
            *lock_or_recover(&self.last_error) = Some(msg.clone());
            return Err(msg);
        }

        let hz = query_primary_display_hz();
        let drivers = Arc::new(snapshot_kernel_drivers());
        let qpc_freq = query_qpc_frequency();
        self.events_lost.store(0, Ordering::Relaxed);

        let mut kernel_res = start_kernel_etw_session();
        let mut frame_res = start_frame_etw_session();

        if let (Err(ke), Err(fe)) = (&kernel_res, &frame_res) {
            let msg = format!("Failed to start ETW sessions: kernel=({ke}); frame=({fe})");
            *lock_or_recover(&self.last_error) = Some(msg.clone());
            return Err(msg);
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let cached_fg_pid = Arc::new(AtomicU32::new(current_foreground_pid()));
        let fg_last_refresh_us = Arc::new(AtomicI64::new(0));
        let (persist_tx, writer_thread) = spawn_report_writer_thread(self.reports_path.clone());

        let mut kernel_thread: Option<JoinHandle<()>> = None;
        if kernel_res.is_ok() {
            let (jh, rx) = spawn_consumer_thread(
                KERNEL_SESSION_NAME,
                SessionSource::Kernel,
                Arc::clone(&self.core),
                Arc::clone(&drivers),
                Arc::clone(&stop_flag),
                Arc::clone(&self.events_lost),
                persist_tx.clone(),
                Arc::clone(&cached_fg_pid),
                Arc::clone(&fg_last_refresh_us),
                qpc_freq,
            );
            match rx.recv_timeout(Duration::from_secs(2)) {
                Ok(Ok(())) => kernel_thread = Some(jh),
                Ok(Err(e)) => {
                    stop_etw_session_by_name(KERNEL_SESSION_NAME);
                    let _ = jh.join();
                    kernel_res = Err(e);
                }
                Err(_) => {
                    stop_flag.store(true, Ordering::SeqCst);
                    stop_etw_session_by_name(KERNEL_SESSION_NAME);
                    let _ = jh.join();
                    stop_flag.store(false, Ordering::SeqCst);
                    kernel_res = Err("OpenTraceW(ApexCore-Kernel-ETW) timed out".to_string());
                }
            }
        }

        let mut frame_thread: Option<JoinHandle<()>> = None;
        if frame_res.is_ok() {
            let (jh, rx) = spawn_consumer_thread(
                FRAME_SESSION_NAME,
                SessionSource::Frame,
                Arc::clone(&self.core),
                Arc::clone(&drivers),
                Arc::clone(&stop_flag),
                Arc::clone(&self.events_lost),
                persist_tx.clone(),
                Arc::clone(&cached_fg_pid),
                Arc::clone(&fg_last_refresh_us),
                qpc_freq,
            );
            match rx.recv_timeout(Duration::from_secs(2)) {
                Ok(Ok(())) => frame_thread = Some(jh),
                Ok(Err(e)) => {
                    stop_etw_session_by_name(FRAME_SESSION_NAME);
                    let _ = jh.join();
                    frame_res = Err(e);
                }
                Err(_) => {
                    stop_etw_session_by_name(FRAME_SESSION_NAME);
                    let _ = jh.join();
                    frame_res = Err("OpenTraceW(ApexCore-Frame-ETW) timed out".to_string());
                }
            }
        }
        // Drop local sender so writer thread terminates automatically once consumer threads exit.
        drop(persist_tx);

        if kernel_thread.is_none() && frame_thread.is_none() {
            let _ = writer_thread.join();
            let ke = kernel_res.err().unwrap_or_default();
            let fe = frame_res.err().unwrap_or_default();
            let msg = format!("Failed to open ETW consumers: kernel=({ke}); frame=({fe})");
            *lock_or_recover(&self.last_error) = Some(msg.clone());
            return Err(msg);
        }

        lock_or_recover(&self.core).reset_live_metrics(
            hz,
            Arc::clone(&drivers),
            kernel_thread.is_some(),
            frame_thread.is_some(),
        );

        let partial_warn = match (&kernel_res, &frame_res) {
            (Err(ke), Ok(_)) => Some(format!(
                "Kernel DPC trace unavailable ({ke}); frame trace active."
            )),
            (Ok(_), Err(fe)) => Some(format!(
                "Frame trace unavailable ({fe}); kernel DPC trace active."
            )),
            _ => None,
        };
        *lock_or_recover(&self.last_error) = partial_warn;

        *lock_or_recover(&self.active) = Some(ActiveSessions {
            simulated: false,
            stop_flag,
            started_at: Local::now().format("%H:%M:%S").to_string(),
            kernel_thread,
            frame_thread,
            writer_thread: Some(writer_thread),
        });

        safety.record_log(
            "etw",
            "ETW Flight Recorder Started",
            "StartTraceW(ApexCore-Kernel-ETW + ApexCore-Frame-ETW)",
            false,
            true,
            "Started passive read-only ETW flight recorder (zero ring-0 drivers, zero DLL injection).".to_string(),
        );

        Ok(self.snapshot(safety))
    }

    pub fn stop(&self, safety: Option<&SafetyVault>) {
        let _life_guard = lock_or_recover(&self.lifecycle_lock);
        let taken = lock_or_recover(&self.active).take();
        if let Some(mut sess) = taken {
            let was_simulated = sess.simulated;
            sess.shutdown();
            if let Some(s) = safety {
                s.record_log(
                    "etw",
                    if was_simulated {
                        "ETW Flight Recorder Stopped (Dry-Run)"
                    } else {
                        "ETW Flight Recorder Stopped"
                    },
                    "ControlTraceW(EVENT_TRACE_CONTROL_STOP)",
                    was_simulated || s.is_dry_run(),
                    true,
                    if was_simulated {
                        "[SIMULATED] Stopped simulated ETW flight recorder.".to_string()
                    } else {
                        "Stopped passive ETW flight recorder sessions cleanly.".to_string()
                    },
                );
            }
        }
    }

    pub fn clear_reports(&self, safety: &SafetyVault) {
        if safety.is_dry_run() {
            safety.record_log(
                "etw",
                "Clear Stutter Reports (Dry-Run)",
                "stutter_events.json",
                true,
                true,
                "[SIMULATED] Would clear captured stutter reports and stutter_events.json."
                    .to_string(),
            );
            return;
        }
        let mut core = lock_or_recover(&self.core);
        core.reports.clear();
        core.stutter_count = 0;
        core.judder_count = 0;
        core.audio_glitch_count = 0;
        core.dwm_glitch_count = 0;
        core.driver_stats.clear();
        if let Ok(json) = serde_json::to_string_pretty(&core.reports) {
            let _ = write_json_atomic(&self.reports_path, json.as_bytes());
        }
    }

    pub fn export_reports_json(&self) -> Result<String, String> {
        let reports = lock_or_recover(&self.core).reports.clone();
        serde_json::to_string_pretty(&reports)
            .map_err(|e| format!("Failed to serialize stutter reports: {e}"))
    }

    pub fn session_summary(&self) -> Option<StutterSessionSummary> {
        let core = lock_or_recover(&self.core);
        if core.total_frames == 0 && core.stutter_count == 0 && core.reports.is_empty() {
            return None;
        }
        let (avg_fps, low_1_fps, low_01_fps, p99_ms, _) = core.compute_frametime_stats();
        let top_cause = core.reports.first().and_then(|r| r.causes.first());
        Some(StutterSessionSummary {
            total_frames: core.total_frames,
            avg_fps: round2(avg_fps),
            low_1_fps: round2(low_1_fps),
            low_01_fps: round2(low_01_fps),
            p99_ms: round2(p99_ms),
            stutter_count: core.stutter_count + core.judder_count,
            audio_glitch_count: core.audio_glitch_count,
            top_cause_en: top_cause.map(|c| c.title_en.clone()),
            top_cause_ru: top_cause.map(|c| c.title_ru.clone()),
        })
    }

    pub fn snapshot(&self, safety: &SafetyVault) -> StutterRecorderSnapshot {
        let (running, started_at) = {
            let guard = lock_or_recover(&self.active);
            match guard.as_ref() {
                Some(s) => (true, Some(s.started_at.clone())),
                None => (false, None),
            }
        };
        let core = lock_or_recover(&self.core);
        let (avg_fps, low_1_fps, low_01_fps, p99_ms, median_ms) = core.compute_frametime_stats();
        StutterRecorderSnapshot {
            running,
            requires_admin: !safety.is_admin(),
            started_at,
            sensitivity: core.sensitivity.as_str().to_string(),
            display_hz: core.display_hz,
            target_pid: core.target_pid,
            target_exe: core.effective_target_exe(),
            total_frames: core.total_frames,
            avg_fps: round2(avg_fps),
            low_1_fps: round2(low_1_fps),
            low_01_fps: round2(low_01_fps),
            p99_ms: round2(p99_ms),
            median_ms: round2(median_ms),
            stutter_count: core.stutter_count,
            judder_count: core.judder_count,
            audio_glitch_count: core.audio_glitch_count,
            dwm_glitch_count: core.dwm_glitch_count,
            events_lost: self.events_lost.load(Ordering::Relaxed),
            recent_frametimes_ms: core.recent_frametimes.iter().copied().collect(),
            top_drivers: core.top_drivers(12),
            recent_reports: core.reports.clone(),
            last_error: lock_or_recover(&self.last_error).clone(),
        }
    }
}

impl Drop for EtwRecorderState {
    fn drop(&mut self) {
        self.stop(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_drivers() -> DriverSymbolTable {
        DriverSymbolTable {
            names: vec![
                "nvlddmkm.sys".to_string(),
                "ndis.sys".to_string(),
                "storport.sys".to_string(),
            ],
            ranges: vec![
                DriverRange {
                    start: 0xFFFF_F800_1000_0000,
                    end: 0xFFFF_F800_1200_0000,
                    name_idx: 0,
                },
                DriverRange {
                    start: 0xFFFF_F800_2000_0000,
                    end: 0xFFFF_F800_2010_0000,
                    name_idx: 1,
                },
                DriverRange {
                    start: 0xFFFF_F800_3000_0000,
                    end: 0xFFFF_F800_3008_0000,
                    name_idx: 2,
                },
            ],
        }
    }

    #[test]
    fn driver_symbol_table_binary_search_resolves_exact_ranges() {
        let table = sample_drivers();
        assert_eq!(table.resolve_idx(0xFFFF_F800_1000_1234), 0);
        assert_eq!(table.name(0), Some("nvlddmkm.sys"));
        assert_eq!(table.resolve_idx(0xFFFF_F800_2005_0000), 1);
        assert_eq!(table.resolve_idx(0xFFFF_F800_1200_0000), u16::MAX);
        assert_eq!(table.resolve_idx(0), u16::MAX);
    }

    #[test]
    fn ring_buffer_preserves_window_and_wraps_cleanly() {
        let mut ring = FixedRingBuffer::new(64);
        for i in 0..100i64 {
            ring.push(HotEvent {
                timestamp_us: i * 1000,
                duration_us: 500,
                kind: HotEventKind::DpcSpike,
                ..Default::default()
            });
        }
        let win = ring.snapshot_window(80_000, 95_000);
        assert_eq!(win.len(), 16);
        assert_eq!(win.first().map(|e| e.timestamp_us), Some(80_000));
        assert_eq!(win.last().map(|e| e.timestamp_us), Some(95_000));
    }

    #[test]
    fn attribution_ranks_gpu_dpc_and_audio_correlation_with_fix() {
        let drivers = sample_drivers();
        let t = 5_000_000i64;
        let events = vec![
            HotEvent {
                timestamp_us: t - 5_000,
                duration_us: 4_200,
                core: 0,
                driver_idx: 0,
                kind: HotEventKind::DpcSpike,
                ..Default::default()
            },
            HotEvent {
                timestamp_us: t - 1_000,
                duration_us: 0,
                core: 0,
                kind: HotEventKind::AudioGlitch,
                sub_code: 36,
                ..Default::default()
            },
            HotEvent {
                timestamp_us: t,
                duration_us: 42_000,
                pid: 4242,
                core: 2,
                kind: HotEventKind::FramePresent,
                ..Default::default()
            },
        ];
        let (causes, timeline, audio_correl) =
            attribute_stutter_window(&events, t, 42.0, 8.3, 4242, &drivers);
        assert!(audio_correl);
        assert!(!timeline.is_empty());
        assert_eq!(causes[0].cause_id, "dpc_driver");
        assert_eq!(causes[0].driver_or_target.as_deref(), Some("nvlddmkm.sys"));
        assert_eq!(causes[0].fix_action.as_deref(), Some("gpu_irq_msi"));
        assert!(causes[0].confidence >= 0.90);
    }

    #[test]
    fn attribution_reports_clean_engine_stutter_when_os_is_quiet() {
        let drivers = sample_drivers();
        let t = 2_000_000i64;
        let events = vec![HotEvent {
            timestamp_us: t,
            duration_us: 55_000,
            pid: 999,
            core: 4,
            kind: HotEventKind::FramePresent,
            ..Default::default()
        }];
        let (causes, _, audio_correl) =
            attribute_stutter_window(&events, t, 55.0, 10.0, 999, &drivers);
        assert!(!audio_correl);
        assert_eq!(causes.len(), 1);
        assert_eq!(causes[0].cause_id, "engine_stutter");
    }

    #[test]
    fn attribution_detects_shader_compile_and_smi_heuristics() {
        let drivers = sample_drivers();
        let t = 3_000_000i64;
        let shader_events = vec![HotEvent {
            timestamp_us: t - 12_000,
            kind: HotEventKind::ShaderPsoCompile,
            pid: 100,
            ..Default::default()
        }];
        let (causes, _, _) = attribute_stutter_window(&shader_events, t, 48.0, 8.0, 100, &drivers);
        assert_eq!(causes[0].cause_id, "shader_compile");

        let smi_events = vec![HotEvent {
            timestamp_us: t - 4_000,
            kind: HotEventKind::AudioGlitch,
            sub_code: 38,
            ..Default::default()
        }];
        let (smi_causes, _, audio) =
            attribute_stutter_window(&smi_events, t, 40.0, 8.0, 100, &drivers);
        assert!(audio);
        assert_eq!(smi_causes[0].cause_id, "smi_firmware");
    }

    #[test]
    fn recorder_core_ignores_loading_screens_and_triggers_on_active_spike() {
        let drivers = Arc::new(sample_drivers());
        let mut core = RecorderCore::new(144, drivers, Vec::new());
        let mut ts = 1_000_000i64;
        // 20 smooth frames at ~10 ms
        for _ in 0..20 {
            ts += 10_000;
            let _ = core.ingest_hot_event(HotEvent {
                timestamp_us: ts,
                pid: 777,
                kind: HotEventKind::FramePresent,
                ..Default::default()
            });
        }
        assert_eq!(core.stutter_count, 0);

        // 3-second loading screen must be filtered out
        ts += 3_000_000;
        let _ = core.ingest_hot_event(HotEvent {
            timestamp_us: ts,
            pid: 777,
            kind: HotEventKind::FramePresent,
            ..Default::default()
        });
        assert_eq!(core.stutter_count, 0);

        // Real 60 ms stutter with DPC culprit right before it
        let _ = core.ingest_hot_event(HotEvent {
            timestamp_us: ts + 50_000,
            duration_us: 3_500,
            core: 0,
            driver_idx: 0,
            kind: HotEventKind::DpcSpike,
            ..Default::default()
        });
        ts += 60_000;
        let _ = core.ingest_hot_event(HotEvent {
            timestamp_us: ts,
            pid: 777,
            kind: HotEventKind::FramePresent,
            ..Default::default()
        });
        assert_eq!(core.stutter_count, 1);

        // Post-window +35 ms frame finalizes frozen 280 ms flight recorder report
        ts += 35_000;
        let report = core.ingest_hot_event(HotEvent {
            timestamp_us: ts,
            pid: 777,
            kind: HotEventKind::FramePresent,
            ..Default::default()
        });
        let rep = report.expect("Expected finalized stutter report");
        assert_eq!(rep.trigger_kind, "spike");
        assert_eq!(rep.causes[0].cause_id, "dpc_driver");
        assert_eq!(
            rep.causes[0].driver_or_target.as_deref(),
            Some("nvlddmkm.sys")
        );
    }

    #[test]
    fn trace_properties_buffer_is_aligned_for_event_trace_properties() {
        let buf = build_trace_properties_buf(
            KERNEL_SESSION_NAME,
            EVENT_TRACE_REAL_TIME_MODE,
            EVENT_TRACE_FLAG(0),
        );
        let align = std::mem::align_of::<EVENT_TRACE_PROPERTIES>();
        assert_eq!((buf.as_ptr() as usize) % align, 0);
        let props = unsafe { &*(buf.as_ptr() as *const EVENT_TRACE_PROPERTIES) };
        assert_eq!(
            props.Wnode.BufferSize as usize,
            buf.len() * std::mem::size_of::<u64>()
        );
    }

    #[test]
    fn extract_event_core_index_handles_classic_mof_alignment_and_processor_index() {
        // Classic MOF event without EVENT_HEADER_FLAG_PROCESSOR_INDEX: Alignment=8 in high byte
        let bogus_union_u16 = (8u16 << 8) | 3u16; // 2051
        assert_eq!(extract_event_core_index(0, bogus_union_u16, 3), 3);
        // Modern event with EVENT_HEADER_FLAG_PROCESSOR_INDEX (multi-group core 72)
        assert_eq!(
            extract_event_core_index(EVENT_HEADER_FLAG_PROCESSOR_INDEX as u16, 72, 8),
            72
        );
    }

    #[test]
    fn dual_session_watermark_waits_for_kernel_dpc_before_freezing_stutter() {
        let drivers = Arc::new(sample_drivers());
        let mut core = RecorderCore::new(144, drivers, Vec::new());
        core.kernel_active = true;
        core.frame_active = true;

        let mut ts = 1_000_000i64;
        for _ in 0..20 {
            ts += 10_000;
            let _ = core.ingest_hot_event_from(
                SessionSource::Frame,
                HotEvent {
                    timestamp_us: ts,
                    pid: 777,
                    kind: HotEventKind::FramePresent,
                    ..Default::default()
                },
                777,
            );
        }

        // Frame stutter at ts + 60 ms while Kernel watermark is still behind
        ts += 60_000;
        let (r1, _) = core.ingest_hot_event_from(
            SessionSource::Frame,
            HotEvent {
                timestamp_us: ts,
                pid: 777,
                kind: HotEventKind::FramePresent,
                ..Default::default()
            },
            777,
        );
        assert!(r1.is_none());

        // Frame advances +35 ms past freeze_ready_us, but Kernel has NOT reached freeze_ready_us yet
        let (r2, _) = core.ingest_hot_event_from(
            SessionSource::Frame,
            HotEvent {
                timestamp_us: ts + 35_000,
                pid: 777,
                kind: HotEventKind::FramePresent,
                ..Default::default()
            },
            777,
        );
        assert!(
            r2.is_none(),
            "Must wait for Kernel session watermark before freezing report"
        );

        // Now Kernel session flushes the DPC spike at ts - 5ms and advances past freeze_ready_us
        let _ = core.ingest_hot_event_from(
            SessionSource::Kernel,
            HotEvent {
                timestamp_us: ts - 5_000,
                duration_us: 4_000,
                core: 0,
                driver_idx: 0,
                kind: HotEventKind::DpcSpike,
                ..Default::default()
            },
            777,
        );
        let (r3, _) = core.ingest_hot_event_from(
            SessionSource::Kernel,
            HotEvent {
                timestamp_us: ts + 40_000,
                duration_us: 100,
                core: 1,
                driver_idx: 1,
                kind: HotEventKind::DpcSpike,
                ..Default::default()
            },
            777,
        );
        let rep = r3.expect("Report should finalize once both sessions pass freeze_ready_us");
        assert_eq!(rep.causes[0].cause_id, "dpc_driver");
        assert_eq!(
            rep.causes[0].driver_or_target.as_deref(),
            Some("nvlddmkm.sys")
        );
    }

    #[test]
    fn d3d12_and_antimalware_filters_reject_generic_events() {
        assert!(is_d3d12_pso_create_event(36, 1));
        assert!(is_d3d12_pso_create_event(42, 2));
        assert!(!is_d3d12_pso_create_event(100, 1));
        assert!(!is_d3d12_pso_create_event(36, 0));

        assert!(is_antimalware_scan_event(1, 1));
        assert!(is_antimalware_scan_event(14, 2));
        assert!(!is_antimalware_scan_event(50, 0));
        assert!(!is_antimalware_scan_event(50, 1));
    }

    #[test]
    fn dry_run_etw_start_stop_and_clear_do_not_mutate_disk_and_hint_clears() {
        let dir = std::env::temp_dir().join(format!(
            "apexcore_etw_dry_{}",
            Local::now().format("%Y%m%d%H%M%S%f")
        ));
        let _ = fs::remove_dir_all(&dir);
        let safety = SafetyVault::with_base_dir(dir.clone());
        safety.set_dry_run(true);

        let etw = EtwRecorderState::new(dir.clone());
        etw.set_active_game_hint(Some("cs2.exe".to_string()));
        assert_eq!(etw.snapshot(&safety).target_exe.as_deref(), Some("cs2.exe"));
        etw.set_active_game_hint(None);
        assert_eq!(etw.snapshot(&safety).target_exe, None);

        let snap = etw.start(&safety).expect("dry-run start must succeed");
        assert!(snap.running);
        assert!(etw.is_running());
        // Idempotent concurrent/duplicate start
        let snap2 = etw.start(&safety).expect("duplicate start must succeed");
        assert!(snap2.running);
        assert!(!dir.join("stutter_events.json").exists());

        etw.clear_reports(&safety);
        assert!(!dir.join("stutter_events.json").exists());

        etw.stop(Some(&safety));
        assert!(!etw.is_running());
        assert!(safety
            .get_logs()
            .iter()
            .any(|l| l.module == "etw" && l.dry_run && l.action.contains("Started")));
        let _ = fs::remove_dir_all(&dir);
    }
}
