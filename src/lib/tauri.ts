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
  ProfileImportResult,
  PurgeMode,
  PurgeResult,
  RegistryActionOutcome,
  RevertReport,
  RunningProcessInfo,
  SafetyStatus,
  ShaderCacheSummary,
  ShaderCleanResult,
  StutterRecorderSnapshot,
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

function browserPickTextFile(extensions: string[]): Promise<PickedTextFile | null> {
  if (typeof document === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise<PickedTextFile | null>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    const accept = extensions
      .map((ext) => ext.trim().replace(/^\.+/, ""))
      .filter((ext) => ext.length > 0)
      .map((ext) => `.${ext}`)
      .join(",");
    if (accept) {
      input.accept = accept;
    }
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.opacity = "0";
    input.style.pointerEvents = "none";

    let settled = false;
    let focusTimer: number | null = null;

    const cleanup = () => {
      if (focusTimer !== null) {
        window.clearTimeout(focusTimer);
        focusTimer = null;
      }
      window.removeEventListener("focus", onWindowFocus);
      input.removeEventListener("change", onChange);
      input.removeEventListener("cancel", onCancel);
      input.remove();
    };

    const finish = (value: PickedTextFile | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onChange = () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      void file
        .text()
        .then((content) => finish({ name: file.name, path: file.name, content }))
        .catch(fail);
    };

    const onCancel = () => {
      finish(null);
    };

    const onWindowFocus = () => {
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish(null);
        }
      }, 300);
    };

    input.addEventListener("change", onChange);
    input.addEventListener("cancel", onCancel);
    window.addEventListener("focus", onWindowFocus);
    document.body.appendChild(input);
    input.click();
  });
}

function browserSaveTextFile(
  defaultName: string,
  extension: string,
  content: string
): Promise<string | null> {
  if (typeof document === "undefined") {
    return Promise.resolve(null);
  }
  const ext = extension.trim().replace(/^\.+/, "").toLowerCase();
  const mime =
    ext === "json"
      ? "application/json;charset=utf-8"
      : ext === "csv"
        ? "text/csv;charset=utf-8"
        : "text/plain;charset=utf-8";
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return Promise.resolve(defaultName);
}

export const api = {
  // Consolidated Startup
  getInitialSnapshot: () => callBackend<InitialAppSnapshot>("get_initial_snapshot"),

  // Window & Settings
  showMainWindow: () => callBackend<void>("show_main_window"),
  setWindowAppearance: (
    resolvedTheme: "dark" | "light",
    material: string
  ): Promise<string | void> =>
    isTauriRuntime()
      ? callBackend<string | void>("set_window_appearance", { resolvedTheme, material })
      : Promise.resolve(material === "mica_alt" ? "mica" : material),
  setCompactMode: (enabled: boolean) => callBackend<void>("set_compact_mode", { enabled }),
  openGithubRepo: (url?: string) => callBackend<void>("open_github_repo", { url }),
  setAutostart: (enabled: boolean) => callBackend<AutostartStatus>("set_autostart", { enabled }),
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
  clearSessionHistory: () => callBackend<void>("clear_session_history"),

  // CPU & Watchdog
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

  // Native Elevated Windows File Dialogs (with transparent browser fallback outside Tauri)
  pickTextFile: (
    title: string,
    filterName: string,
    extensions: string[]
  ): Promise<PickedTextFile | null> =>
    isTauriRuntime()
      ? callBackend<PickedTextFile | null>("pick_text_file", {
          title,
          filterName,
          extensions,
        })
      : browserPickTextFile(extensions),
  saveTextFile: (
    title: string,
    defaultName: string,
    filterName: string,
    extension: string,
    content: string
  ): Promise<string | null> =>
    isTauriRuntime()
      ? callBackend<string | null>("save_text_file", {
          title,
          defaultName,
          filterName,
          extension,
          content,
        })
      : browserSaveTextFile(defaultName, extension, content),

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
  cleanShaderCaches: (targetIds?: string[], staleOnly?: boolean) =>
    callBackend<ShaderCleanResult>("clean_shader_caches", {
      targetIds: targetIds ?? null,
      staleOnly: staleOnly ?? false,
    }),

  // RAM & System Timer
  getMemorySnapshot: () => callBackend<MemorySnapshot>("get_memory_snapshot"),
  purgeMemory: (mode: PurgeMode) => callBackend<PurgeResult>("purge_memory", { mode }),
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
  getBoostStatus: () => callBackend<BoostStatusReport>("get_boost_status"),
  setGamingMode: (enabled: boolean) => callBackend<BoostStatusReport>("set_gaming_mode", { enabled }),
  runSystemAudit: () => callBackend<SystemAuditReport>("run_system_audit"),
  getConflictApps: () => callBackend<ConflictAppInfo[]>("get_conflict_apps"),
  applyAuditFix: (action: string, target?: string | null) =>
    callBackend<RegistryActionOutcome>("apply_audit_fix", { action, target: target ?? null }),
  runLatencyBenchmark: () => callBackend<LatencyBenchmarkReport>("run_latency_benchmark"),
  scanInstalledGames: () => callBackend<InstalledGameInfo[]>("scan_installed_games"),

  // ETW Stutter Flight Recorder
  getStutterRecorderSnapshot: () =>
    callBackend<StutterRecorderSnapshot>("get_stutter_recorder_snapshot"),
  startStutterRecorder: () =>
    callBackend<StutterRecorderSnapshot>("start_stutter_recorder"),
  stopStutterRecorder: () =>
    callBackend<StutterRecorderSnapshot>("stop_stutter_recorder"),
  setStutterSensitivity: (sensitivity: string) =>
    callBackend<StutterRecorderSnapshot>("set_stutter_sensitivity", { sensitivity }),
  clearStutterReports: () =>
    callBackend<StutterRecorderSnapshot>("clear_stutter_reports"),
  exportStutterReportsJson: () =>
    callBackend<string>("export_stutter_reports_json"),
};
