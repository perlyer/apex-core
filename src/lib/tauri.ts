import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  AuditLogEntry,
  AutoPurgeConfig,
  AutostartStatus,
  BackupSnapshot,
  BoostStatusReport,
  BuiltinPresetInfo,
  BusPowerStatus,
  ConflictAppInfo,
  CpuTopology,
  CpuUsageSnapshot,
  DriftedTweakItem,
  DriftReapplyResult,
  GamingFeaturesStatus,
  InitialAppSnapshot,
  InstalledGameInfo,
  LatencyBenchmarkReport,
  MemorySnapshot,
  MmcssStatus,
  NetProbeReport,
  NetworkAdapterInfo,
  NoisyProcessInfo,
  PciDeviceInfo,
  PickedTextFile,
  PowerSourceStatus,
  ProfileImportResult,
  PurgeMode,
  PurgeResult,
  RegistryActionOutcome,
  RevertReport,
  RunningProcessInfo,
  SafetyStatus,
  SessionRecord,
  ShaderCacheSummary,
  ShaderCleanResult,
  SystemAuditReport,
  TimerResolutionInfo,
  UpdateCheckResult,
  UpdateInstallResult,
  WatchdogPreset,
  WatchdogRule,
  WatchdogStateSnapshot,
} from "../types/apex";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function callBackend<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error(`Tauri runtime unavailable when invoking '${cmd}'`);
  }
  return invoke<T>(cmd, args);
}

export const api = {
  // Consolidated Startup
  getInitialSnapshot: () => callBackend<InitialAppSnapshot>("get_initial_snapshot"),

  // Window & Settings
  showMainWindow: () => callBackend<void>("show_main_window"),
  setCompactMode: (enabled: boolean) => callBackend<void>("set_compact_mode", { enabled }),
  openGithubRepo: (url?: string) => callBackend<void>("open_github_repo", { url }),
  getAppVersion: () => callBackend<string>("get_app_version"),
  getAutostart: () => callBackend<boolean>("get_autostart"),
  getAutostartStatus: () => callBackend<AutostartStatus>("get_autostart_status"),
  setAutostart: (enabled: boolean) => callBackend<AutostartStatus>("set_autostart", { enabled }),
  getCachedUpdateStatus: () => callBackend<UpdateCheckResult | null>("get_cached_update_status"),
  checkForUpdates: () => callBackend<UpdateCheckResult>("check_for_updates"),
  downloadAndInstallUpdate: (
    downloadUrl: string,
    assetName: string,
    expectedSha256: string | null,
    silentRelaunch?: boolean
  ) =>
    callBackend<UpdateInstallResult>("download_and_install_update", {
      downloadUrl,
      assetName,
      expectedSha256,
      silentRelaunch: silentRelaunch ?? false,
    }),
  exportProfileJson: () => callBackend<string>("export_profile_json"),
  importProfileJson: (json: string) =>
    callBackend<ProfileImportResult>("import_profile_json", { json }),
  exportShareCode: () => callBackend<string>("export_share_code"),
  importShareCode: (code: string) =>
    callBackend<ProfileImportResult>("import_share_code", { code }),
  listBuiltinPresets: () => callBackend<BuiltinPresetInfo[]>("list_builtin_presets"),
  applyBuiltinPreset: (presetId: string) =>
    callBackend<ProfileImportResult>("apply_builtin_preset", { presetId }),
  getAppSettings: () => callBackend<AppSettings>("get_app_settings"),
  updateAppSettings: (settings: AppSettings) =>
    callBackend<AppSettings>("update_app_settings", { settings }),

  // Safety Vault
  getSafetyStatus: () => callBackend<SafetyStatus>("get_safety_status"),
  setDryRun: (enabled: boolean) => callBackend<SafetyStatus>("set_dry_run", { enabled }),
  requestElevation: () => callBackend<void>("request_elevation"),
  getAuditLogs: () => callBackend<AuditLogEntry[]>("get_audit_logs"),
  clearAuditLogs: () => callBackend<void>("clear_audit_logs"),
  listBackupSnapshots: () => callBackend<BackupSnapshot[]>("list_backup_snapshots"),
  revertAllToDefaults: () => callBackend<RevertReport>("revert_all_to_defaults"),
  restoreBackupSnapshot: (filename: string) =>
    callBackend<RevertReport>("restore_backup_snapshot", { filename }),
  getPendingRebootTweaks: () => callBackend<string[]>("get_pending_reboot_tweaks"),
  dismissPendingRebootTweaks: () => callBackend<void>("dismiss_pending_reboot_tweaks"),
  checkConfigDrift: () => callBackend<DriftedTweakItem[]>("check_config_drift"),
  reapplyConfigDrift: () => callBackend<DriftReapplyResult>("reapply_config_drift"),
  dismissConfigDrift: (id?: string) =>
    callBackend<void>("dismiss_config_drift", { id: id ?? null }),
  getSessionHistory: () => callBackend<SessionRecord[]>("get_session_history"),
  clearSessionHistory: () => callBackend<void>("clear_session_history"),

  // CPU & Watchdog
  getCpuTopology: () => callBackend<CpuTopology>("get_cpu_topology"),
  refreshCpuTopology: () => callBackend<CpuTopology>("refresh_cpu_topology"),
  getCpuUsage: () => callBackend<CpuUsageSnapshot>("get_cpu_usage"),
  getWatchdogState: () => callBackend<WatchdogStateSnapshot>("get_watchdog_state"),
  setWatchdogEnabled: (enabled: boolean) =>
    callBackend<WatchdogStateSnapshot>("set_watchdog_enabled", { enabled }),
  upsertWatchdogRule: (rule: WatchdogRule) =>
    callBackend<WatchdogRule[]>("upsert_watchdog_rule", { rule }),
  deleteWatchdogRule: (ruleId: string) =>
    callBackend<WatchdogRule[]>("delete_watchdog_rule", { ruleId }),
  listRunningProcesses: () => callBackend<RunningProcessInfo[]>("list_running_processes"),
  getNoisyBackgroundProcesses: () =>
    callBackend<NoisyProcessInfo[]>("get_noisy_background_processes"),
  applyProcessPreset: (pid: number, exeName: string, preset: WatchdogPreset) =>
    callBackend<string>("apply_process_preset", { pid, exeName, preset }),
  restoreProcessPid: (pid: number) =>
    callBackend<string>("restore_process_pid", { pid }),

  // Native Elevated Windows File Dialogs
  pickTextFile: (title: string, filterName: string, extensions: string[]) =>
    callBackend<PickedTextFile | null>("pick_text_file", {
      title,
      filterName,
      extensions,
    }),
  saveTextFile: (
    title: string,
    defaultName: string,
    filterName: string,
    extension: string,
    content: string
  ) =>
    callBackend<string | null>("save_text_file", {
      title,
      defaultName,
      filterName,
      extension,
      content,
    }),

  // GPU & Interrupts
  scanPciDevices: () => callBackend<PciDeviceInfo[]>("scan_pci_devices"),
  getGamingFeatures: () => callBackend<GamingFeaturesStatus>("get_gaming_features"),
  setDeviceMsiMode: (deviceRegPath: string, enable: boolean) =>
    callBackend<RegistryActionOutcome>("set_device_msi_mode", { deviceRegPath, enable }),
  setDeviceInterruptAffinity: (
    deviceRegPath: string,
    logicalCores: number[],
    resetDefault: boolean
  ) =>
    callBackend<RegistryActionOutcome>("set_device_interrupt_affinity", {
      deviceRegPath,
      logicalCores,
      resetDefault,
    }),
  toggleHags: (enable: boolean) =>
    callBackend<RegistryActionOutcome>("toggle_hags", { enable }),
  toggleGameMode: (enable: boolean) =>
    callBackend<RegistryActionOutcome>("toggle_game_mode", { enable }),
  toggleMpoDisabled: (disableMpo: boolean) =>
    callBackend<RegistryActionOutcome>("toggle_mpo_disabled", { disableMpo }),
  toggleGameDvr: (enableDvr: boolean) =>
    callBackend<RegistryActionOutcome>("toggle_game_dvr", { enableDvr }),
  scanNetworkAdapters: () => callBackend<NetworkAdapterInfo[]>("scan_network_adapters"),
  setNicParameter: (registrySubkey: string, paramName: string, value: string) =>
    callBackend<RegistryActionOutcome>("set_nic_parameter", {
      registrySubkey,
      paramName,
      value,
    }),
  optimizeNicAdapter: (registrySubkey: string) =>
    callBackend<RegistryActionOutcome>("optimize_nic_adapter", { registrySubkey }),
  restartNetworkAdapter: (netCfgInstanceId: string) =>
    callBackend<RegistryActionOutcome>("restart_network_adapter", { netCfgInstanceId }),
  runNetworkProbe: (target: string) =>
    callBackend<NetProbeReport>("run_network_probe", { target }),
  getMmcssStatus: () => callBackend<MmcssStatus>("get_mmcss_status"),
  applyMmcssProfile: (enableGaming: boolean) =>
    callBackend<RegistryActionOutcome>("apply_mmcss_profile", { enableGaming }),
  getBusPowerStatus: () => callBackend<BusPowerStatus>("get_bus_power_status"),
  setUsbSelectiveSuspend: (disable: boolean) =>
    callBackend<RegistryActionOutcome>("set_usb_selective_suspend", { disable }),
  setPcieAspm: (disableAspm: boolean) =>
    callBackend<RegistryActionOutcome>("set_pcie_aspm", { disableAspm }),
  setCoreParkingDisabled: (disableParking: boolean) =>
    callBackend<RegistryActionOutcome>("set_core_parking_disabled", { disableParking }),
  inspectShaderCaches: () => callBackend<ShaderCacheSummary>("inspect_shader_caches"),
  cleanShaderCaches: (targetIds?: string[]) =>
    callBackend<ShaderCleanResult>("clean_shader_caches", { targetIds: targetIds ?? null }),

  // RAM & System Timer
  getMemorySnapshot: () => callBackend<MemorySnapshot>("get_memory_snapshot"),
  purgeMemory: (mode: PurgeMode) => callBackend<PurgeResult>("purge_memory", { mode }),
  getAutoPurgeConfig: () => callBackend<AutoPurgeConfig>("get_auto_purge_config"),
  setAutoPurgeConfig: (config: AutoPurgeConfig) =>
    callBackend<AutoPurgeConfig>("set_auto_purge_config", { config }),
  getTimerResolution: () => callBackend<TimerResolutionInfo>("get_timer_resolution"),
  setTimerResolution: (desiredMs: number, enable: boolean, reason: string) =>
    callBackend<TimerResolutionInfo>("set_timer_resolution", {
      desiredMs,
      enable,
      reason,
    }),
  setAutoTimerForGames: (enabled: boolean) =>
    callBackend<TimerResolutionInfo>("set_auto_timer_for_games", { enabled }),
  toggleGlobalTimerRequests: (enable: boolean) =>
    callBackend<RegistryActionOutcome>("toggle_global_timer_requests", { enable }),

  // Gaming Mode & Diagnostics
  getGamingMode: () => callBackend<boolean>("get_gaming_mode"),
  getBoostStatus: () => callBackend<BoostStatusReport>("get_boost_status"),
  setGamingMode: (enabled: boolean) => callBackend<BoostStatusReport>("set_gaming_mode", { enabled }),
  runSystemAudit: () => callBackend<SystemAuditReport>("run_system_audit"),
  getConflictApps: () => callBackend<ConflictAppInfo[]>("get_conflict_apps"),
  getPowerSourceStatus: () => callBackend<PowerSourceStatus>("get_power_source_status"),
  applyAuditFix: (action: string, target?: string | null) =>
    callBackend<RegistryActionOutcome>("apply_audit_fix", { action, target: target ?? null }),
  runLatencyBenchmark: () => callBackend<LatencyBenchmarkReport>("run_latency_benchmark"),
  scanInstalledGames: () => callBackend<InstalledGameInfo[]>("scan_installed_games"),
};
