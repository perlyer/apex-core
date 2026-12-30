export type NavTab = "dashboard" | "cpu" | "gpu" | "memory" | "stutter" | "backups";

export interface SafetyStatus {
  is_elevated: boolean;
  dry_run: boolean;
  backups_dir: string;
  snapshot_count: number;
  baseline_entry_count: number;
  power_baseline_count?: number;
  total_logs: number;
}

export interface AppSettings {
  auto_boost_enabled: boolean;
  silent_mode: boolean;
  minimize_to_tray: boolean;
  smart_game_detect: boolean;
  smart_background_offload: boolean;
  power_plan_boost: boolean;
  global_hotkey_enabled: boolean;
  global_hotkey: string;
  streamer_mode: boolean;
  boost_profile: "esports" | "laptop" | string;
  language: "auto" | "en" | "ru" | string;
  offload_exclusions: string[];
  auto_check_updates: boolean;
  auto_install_updates: boolean;
  onboarding_completed?: boolean;
  auto_battery_saver?: boolean;
}

export interface PowerSourceStatus {
  has_battery: boolean;
  on_battery: boolean;
  battery_percent: number | null;
}

export interface ConflictAppInfo {
  pid: number;
  exe_name: string;
  product_name: string;
  severity: "warn" | "info" | string;
  reason_en: string;
  reason_ru: string;
  advice_en: string;
  advice_ru: string;
  is_offloaded?: boolean;
}

export interface PickedTextFile {
  name: string;
  path: string;
  content: string;
}

export interface AutostartStatus {
  enabled: boolean;
  elevated_task: boolean;
  method: "task_scheduler" | "registry_run" | "none" | string;
  target_path: string | null;
}

export interface SessionStats {
  boost_started_at_unix: number | null;
  games_boosted_count: number;
  standby_reclaimed_mb: number;
}

export interface BoostStepResult {
  key: string;
  label: string;
  applied: boolean;
  simulated: boolean;
  needs_admin: boolean;
  detail: string;
}

export interface BoostStatusReport {
  active: boolean;
  dry_run: boolean;
  is_elevated: boolean;
  applied_count: number;
  total_count: number;
  summary: string;
  steps: BoostStepResult[];
  boosted_games: string[];
  offloaded_apps: string[];
  protected_games?: string[];
  active_profile: string;
  active_game_profile?: ActiveGameProfile | null;
  on_battery_saver?: boolean;
  session_stats: SessionStats;
}

export interface ActiveGameProfile {
  exe_name: string;
  timer_ms_override: number | null;
  power_plan_override: string | null;
  offload_background: boolean | null;
}

export interface DriftedTweakItem {
  id: string;
  category: string;
  label_en: string;
  label_ru: string;
  expected_summary: string;
  actual_summary: string;
  reboot_required: boolean;
}

export interface DriftReapplyResult {
  dry_run: boolean;
  reapplied_count: number;
  failed_count: number;
  reboot_required: boolean;
  message: string;
}

export interface NetProbeReport {
  target_ip: string;
  sent: number;
  received: number;
  loss_pct: number;
  min_ms: number;
  avg_ms: number;
  p95_ms: number;
  max_ms: number;
  jitter_ms: number;
  samples_ms: Array<number | null>;
  timestamp: string;
}

export interface BuiltinPresetInfo {
  id: string;
  name_en: string;
  name_ru: string;
  desc_en: string;
  desc_ru: string;
  badge: string;
}

export interface DriverDpcStats {
  driver_name: string;
  category: string;
  max_us: number;
  avg_us: number;
  total_us: number;
  count: number;
  spike_count: number;
  last_core: number;
  suggested_fix: string | null;
}

export interface ProbableCause {
  cause_id: string;
  confidence: number;
  title_en: string;
  title_ru: string;
  detail_en: string;
  detail_ru: string;
  driver_or_target: string | null;
  fix_action: string | null;
  fix_label_en: string | null;
  fix_label_ru: string | null;
}

export interface StutterTimelineEvidence {
  offset_ms: number;
  kind: string;
  duration_ms: number;
  core: number;
  label: string;
}

export interface StutterEventReport {
  id: string;
  timestamp: string;
  trigger_kind: "spike" | "judder" | string;
  frame_ms: number;
  baseline_ms: number;
  display_hz: number;
  target_pid: number | null;
  target_exe: string | null;
  audio_correl: boolean;
  window_ms: number;
  causes: ProbableCause[];
  timeline: StutterTimelineEvidence[];
}

export interface StutterSessionSummary {
  total_frames: number;
  avg_fps: number;
  low_1_fps: number;
  low_01_fps: number;
  p99_ms: number;
  stutter_count: number;
  audio_glitch_count: number;
  top_cause_en: string | null;
  top_cause_ru: string | null;
}

export interface StutterRecorderSnapshot {
  running: boolean;
  requires_admin: boolean;
  started_at: string | null;
  sensitivity: "sensitive" | "balanced" | "strict" | string;
  display_hz: number;
  target_pid: number | null;
  target_exe: string | null;
  total_frames: number;
  avg_fps: number;
  low_1_fps: number;
  low_01_fps: number;
  p99_ms: number;
  median_ms: number;
  stutter_count: number;
  judder_count: number;
  audio_glitch_count: number;
  dwm_glitch_count: number;
  events_lost: number;
  recent_frametimes_ms: number[];
  top_drivers: DriverDpcStats[];
  recent_reports: StutterEventReport[];
  last_error: string | null;
}

export interface SessionRecord {
  id: string;
  started_at: string;
  ended_at: string;
  duration_secs: number;
  games_boosted: string[];
  games_count: number;
  avg_dpc_pct: number;
  peak_dpc_pct: number;
  standby_reclaimed_mb: number;
  profile: string;
  dpc_samples?: number[];
  stutter_summary?: StutterSessionSummary | null;
}

export interface NoisyProcessInfo {
  pid: number;
  name: string;
  memory_mb: number;
  thread_count: number;
  priority_label: string;
  is_offloaded: boolean;
  is_excluded: boolean;
}

export interface ShaderCacheEntry {
  id: string;
  vendor: string;
  label: string;
  path: string;
  size_mb: number;
  file_count: number;
  stale_mb?: number;
  stale_files?: number;
}

export interface ShaderCacheSummary {
  total_mb: number;
  total_files: number;
  total_stale_mb?: number;
  total_stale_files?: number;
  stale_days_threshold?: number;
  disk_free_gb?: number | null;
  disk_low_warning?: boolean;
  entries: ShaderCacheEntry[];
}

export interface ShaderCleanResult {
  dry_run: boolean;
  freed_mb: number;
  deleted_files: number;
  skipped_locked_files: number;
  message: string;
}

export interface InitialAppSnapshot {
  safety: SafetyStatus;
  settings: AppSettings;
  app_version: string;
  autostart_status: AutostartStatus;
  cached_update: UpdateCheckResult | null;
  topology: CpuTopology;
  watchdog: WatchdogStateSnapshot;
  processes: RunningProcessInfo[];
  pci_devices: PciDeviceInfo[];
  nic_adapters: NetworkAdapterInfo[];
  mmcss_status: MmcssStatus;
  bus_power_status: BusPowerStatus;
  gaming_features: GamingFeaturesStatus;
  memory: MemorySnapshot | null;
  auto_purge: AutoPurgeConfig;
  timer: TimerResolutionInfo | null;
  gaming_mode: boolean;
  boost_report: BoostStatusReport;
  snapshots: BackupSnapshot[];
  logs: AuditLogEntry[];
  system_audit: SystemAuditReport | null;
  pending_reboot_tweaks: string[];
  session_history: SessionRecord[];
  config_drift: DriftedTweakItem[];
  power_source: PowerSourceStatus;
  conflicts: ConflictAppInfo[];
  stutter_recorder?: StutterRecorderSnapshot;
}

export interface LatencyPassMetrics {
  samples: number;
  timer_ms: number;
  avg_ms: number;
  p95_ms: number;
  p99_ms: number;
  max_ms: number;
  jitter_ms: number;
}

export interface LatencyBenchmarkReport {
  boost_was_active: boolean;
  hardware_default_ms: number;
  current_pass: LatencyPassMetrics;
  boosted_pass: LatencyPassMetrics | null;
  p99_speedup_x: number | null;
  elapsed_ms: number;
}

export interface AuditCheckItem {
  id: string;
  status: "ok" | "warn" | "info" | string;
  title_en: string;
  title_ru: string;
  detail_en: string;
  detail_ru: string;
  fix_action: string | null;
  fix_target: string | null;
}

export interface SystemAuditReport {
  passed: number;
  total: number;
  items: AuditCheckItem[];
}

export interface InstalledGameInfo {
  name: string;
  exe_name: string;
  launcher: string;
  install_dir: string;
  auto_recognized: boolean;
  has_watchdog_rule: boolean;
  icon_data_url: string | null;
  is_running: boolean;
  anti_cheat?: string | null;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string;
  message: string;
  asset_name: string | null;
  download_url: string | null;
  expected_sha256: string | null;
  asset_size_bytes: number | null;
  release_notes: string | null;
  checked_at: string;
  install_kind: string;
}

export interface UpdateProgressEvent {
  stage:
    | "checking"
    | "available"
    | "up_to_date"
    | "downloading"
    | "verifying"
    | "installing"
    | "deferred_in_game"
    | "error"
    | string;
  message: string;
  latest_version: string | null;
  progress_pct?: number | null;
  downloaded_bytes?: number | null;
  total_bytes?: number | null;
}

export interface UpdateInstallResult {
  dry_run: boolean;
  verified_sha256: boolean;
  computed_sha256: string;
  installer_path: string;
  launched: boolean;
  message: string;
}

export interface ProfileImportResult {
  dry_run: boolean;
  rules_imported: number;
  exclusions_imported: number;
  message: string;
}

export interface NicParamOption {
  value: string;
  label: string;
}

export interface NicParamInfo {
  key_name: string;
  label_en: string;
  label_ru: string;
  description_en: string;
  description_ru: string;
  current_value: string;
  recommended_value: string;
  is_optimal: boolean;
  options: NicParamOption[];
}

export interface NetworkAdapterInfo {
  index_key: string;
  registry_subkey: string;
  name: string;
  component_id: string;
  net_cfg_instance_id: string;
  params: NicParamInfo[];
}

export interface MmcssStatus {
  network_throttling_index: number | null;
  system_responsiveness: number | null;
  gpu_priority: number | null;
  game_priority: number | null;
  scheduling_category: string | null;
  is_optimal: boolean;
}

export interface BusPowerStatus {
  usb_selective_suspend_ac: number | null;
  pcie_aspm_ac: number | null;
  core_parking_min_cores_ac: number | null;
  usb_optimal: boolean;
  pcie_optimal: boolean;
  core_parking_optimal: boolean;
}

export interface LastSessionSummary {
  durationSecs: number;
  gamesBoosted: string[];
  gamesCount: number;
  peakDpcPct: number;
  avgDpcPct: number;
  standbyReclaimedMb: number;
  endedAt: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  module: string;
  action: string;
  api_or_path: string;
  dry_run: boolean;
  success: boolean;
  details: string;
}

export type RegistryValueData =
  | { kind: "Dword"; value: number }
  | { kind: "Qword"; value: number | string }
  | { kind: "Binary"; value: number[] }
  | { kind: "String"; value: string };

export interface RegistryBackupEntry {
  id: string;
  hive: "HKLM" | "HKCU";
  subkey: string;
  value_name: string;
  existed: boolean;
  original_value: RegistryValueData | null;
  original_raw_type?: number | null;
  captured_at: string;
  description: string;
}

export interface BackupSnapshot {
  filename: string;
  created_at: string;
  description: string;
  entries: RegistryBackupEntry[];
}

export interface RevertReport {
  dry_run: boolean;
  processed_entries: number;
  restored_count: number;
  deleted_count: number;
  failed_count: number;
  messages: string[];
}

export type CoreKind = "p_core" | "e_core";

export interface LogicalThreadInfo {
  cpu_set_id: number;
  group: number;
  logical_index: number;
  core_index: number;
  is_smt: boolean;
  efficiency_class: number;
  scheduling_class: number;
  last_level_cache_index: number;
  numa_node_index: number;
  parked: boolean;
  real_time: boolean;
}

export interface PhysicalCoreInfo {
  core_index: number;
  display_index?: number;
  core_kind: CoreKind;
  efficiency_class: number;
  scheduling_class: number;
  cppc_rank: number;
  is_golden: boolean;
  golden_rank: number | null;
  ccd_index: number;
  numa_node_index: number;
  l1_cache_kb: number;
  l2_cache_kb: number;
  l3_cache_kb: number;
  threads: LogicalThreadInfo[];
}

export interface CcdDomain {
  id: number;
  l3_cache_kb: number;
  core_indices: number[];
  is_vcache?: boolean;
}

export interface CpuTopology {
  brand_name: string;
  base_mhz: number;
  physical_cores_count: number;
  logical_threads_count: number;
  p_core_count: number;
  e_core_count: number;
  is_hybrid: boolean;
  cppc_detected: boolean;
  smt_enabled: boolean;
  has_vcache_ccd?: boolean;
  vcache_ccd_id?: number | null;
  ccd_domains: CcdDomain[];
  cores: PhysicalCoreInfo[];
}

export interface LogicalLoadSample {
  logical_index: number;
  usage_pct: number;
  dpc_pct: number;
}

export interface CpuUsageSnapshot {
  total_usage_pct: number;
  avg_dpc_pct: number;
  per_thread: LogicalLoadSample[];
}

export type ProcessPriority =
  | "idle"
  | "below_normal"
  | "normal"
  | "above_normal"
  | "high";

export type WatchdogPreset =
  | { type: "pure_physical" }
  | { type: "vcache_ccd" }
  | { type: "all_p_cores" }
  | { type: "golden_cores"; top_n: number }
  | { type: "background_offload" }
  | { type: "custom"; logical_indices: number[]; priority: ProcessPriority };

export interface WatchdogRule {
  id: string;
  exe_name: string;
  preset: WatchdogPreset;
  enabled: boolean;
  trigger_gaming_timer: boolean;
  last_applied: string | null;
  last_pid: number | null;
  timer_ms_override?: number | null;
  power_plan_override?: string | null;
  offload_background?: boolean | null;
}

export interface RunningProcessInfo {
  pid: number;
  name: string;
  thread_count: number;
  memory_mb: number;
  priority_label: string;
  affinity_mask: number | null;
  affinity_mask_hex?: string | null;
  matched_rule_id: string | null;
}

export interface WatchdogStateSnapshot {
  watchdog_enabled: boolean;
  active_gaming_rule_match: string | null;
  rules: WatchdogRule[];
}

export type PciDeviceCategory =
  | "gpu"
  | "storage"
  | "audio"
  | "network"
  | "usb"
  | "other";

export interface PciDeviceInfo {
  pnp_instance_id: string;
  registry_path: string;
  name: string;
  vendor: string;
  vendor_id: string;
  device_id: string;
  service: string;
  location: string;
  category: PciDeviceCategory;
  is_discrete_gpu: boolean;
  msi_supported: boolean | null;
  message_limit: number | null;
  device_policy: number | null;
  assignment_mask: number | null;
  assignment_mask_hex?: string | null;
  active_target_mask: number | null;
  active_target_mask_hex?: string | null;
  device_priority: number | null;
  resizable_bar_enabled: boolean | null;
  largest_bar_mb: number | null;
  pcie_link_width?: number | null;
  pcie_max_link_width?: number | null;
  pcie_link_speed?: number | null;
  pcie_max_link_speed?: number | null;
  driver_version?: string | null;
  driver_date_unix?: number | null;
}

export interface GamingFeaturesStatus {
  hags_enabled: boolean | null;
  hags_raw: number | null;
  game_mode_enabled: boolean | null;
  windowed_optimizations_enabled: boolean;
  windowed_optimizations_note: string;
  resizable_bar_enabled: boolean | null;
  resizable_bar_gpu: string | null;
  resizable_bar_mb: number | null;
  mpo_disabled: boolean;
  game_dvr_enabled: boolean;
}

export interface RegistryActionOutcome {
  dry_run: boolean;
  reboot_required: boolean;
  message: string;
}

export type PurgeMode = "standby_list" | "low_priority_standby" | "working_sets";

export interface MemorySnapshot {
  total_mb: number;
  in_use_mb: number;
  available_mb: number;
  standby_core_mb: number;
  standby_normal_mb: number;
  standby_reserve_mb: number;
  standby_total_mb: number;
  modified_mb: number;
  free_mb: number;
  memory_load_pct: number;
  pagefile_total_mb: number;
  pagefile_used_mb: number;
  timestamp: string;
  pdh_available?: boolean;
}

export interface PurgeResult {
  dry_run: boolean;
  mode: PurgeMode;
  standby_before_mb: number;
  standby_after_mb: number;
  free_before_mb: number;
  free_after_mb: number;
  reclaimed_mb: number;
  message: string;
}

export interface AutoPurgeConfig {
  enabled: boolean;
  standby_threshold_mb: number;
  free_threshold_mb: number;
  cooldown_secs: number;
  auto_during_watched_games?: boolean;
}

export interface TimerResolutionInfo {
  min_ms: number;
  max_ms: number;
  current_ms: number;
  requested_ms: number | null;
  active_by_apexcore: boolean;
  active_reason: string;
  auto_during_watched_games: boolean;
  global_timer_requests_enabled: boolean | null;
}
