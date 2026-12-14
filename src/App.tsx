import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { listen } from "@tauri-apps/api/event";
import { AlertCircle } from "lucide-react";
import { BootSplash } from "./components/BootSplash";
import { Sidebar } from "./components/Sidebar";
import { ToastContainer, type ToastMessage } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { APEX_EASE } from "./components/UiMotion";
import { LanguageProvider, resolveAppLang, type AppLang } from "./lib/i18n";
import { BackupsLogsPage } from "./pages/BackupsLogsPage";
import { CpuCoresPage } from "./pages/CpuCoresPage";
import { DashboardPage } from "./pages/DashboardPage";
import { GpuInterruptsPage } from "./pages/GpuInterruptsPage";
import { RamTimerPage } from "./pages/RamTimerPage";
import { api, isTauriRuntime } from "./lib/tauri";
import type {
  AppSettings,
  AuditLogEntry,
  AutoPurgeConfig,
  AutostartStatus,
  BackupSnapshot,
  BoostStatusReport,
  BusPowerStatus,
  CpuTopology,
  CpuUsageSnapshot,
  GamingFeaturesStatus,
  InstalledGameInfo,
  LastSessionSummary,
  MemorySnapshot,
  MmcssStatus,
  NavTab,
  NetworkAdapterInfo,
  PciDeviceInfo,
  ProfileImportResult,
  PurgeMode,
  PurgeResult,
  RegistryActionOutcome,
  RevertReport,
  RunningProcessInfo,
  SafetyStatus,
  SystemAuditReport,
  TimerResolutionInfo,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
  WatchdogPreset,
  WatchdogRule,
  WatchdogStateSnapshot,
} from "./types/apex";

const TAB_TITLES: Record<NavTab, { en: string; ru: string }> = {
  dashboard: { en: "Overview", ru: "Главная" },
  cpu: { en: "CPU Cores & Watchdog", ru: "Ядра CPU и Watchdog" },
  gpu: { en: "GPU & IRQ Affinity", ru: "Видеокарта и IRQ" },
  memory: { en: "RAM & System Timer", ru: "RAM и Системный таймер" },
  backups: { en: "Settings & Rollback", ru: "Настройки и Откат" },
};

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("dashboard");
  const [showSplash, setShowSplash] = useState(true);
  const [safety, setSafety] = useState<SafetyStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [appVersion, setAppVersion] = useState("0.2.1");
  const [autostartStatus, setAutostartStatus] = useState<AutostartStatus | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateStage, setUpdateStage] = useState<UpdateProgressEvent | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [topology, setTopology] = useState<CpuTopology | null>(null);
  const [cpuUsage, setCpuUsage] = useState<CpuUsageSnapshot | null>(null);
  const [watchdog, setWatchdog] = useState<WatchdogStateSnapshot | null>(null);
  const [processes, setProcesses] = useState<RunningProcessInfo[]>([]);
  const [pciDevices, setPciDevices] = useState<PciDeviceInfo[]>([]);
  const [nicAdapters, setNicAdapters] = useState<NetworkAdapterInfo[]>([]);
  const [mmcssStatus, setMmcssStatus] = useState<MmcssStatus | null>(null);
  const [busPowerStatus, setBusPowerStatus] = useState<BusPowerStatus | null>(null);
  const [installedApps, setInstalledApps] = useState<InstalledGameInfo[]>([]);
  const [gamingFeatures, setGamingFeatures] = useState<GamingFeaturesStatus | null>(null);
  const [memory, setMemory] = useState<MemorySnapshot | null>(null);
  const [memoryHistory, setMemoryHistory] = useState<MemorySnapshot[]>([]);
  const [autoPurge, setAutoPurge] = useState<AutoPurgeConfig | null>(null);
  const [timerInfo, setTimerInfo] = useState<TimerResolutionInfo | null>(null);
  const [snapshots, setSnapshots] = useState<BackupSnapshot[]>([]);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [gamingMode, setGamingMode] = useState(false);
  const [boostReport, setBoostReport] = useState<BoostStatusReport | null>(null);
  const [systemAudit, setSystemAudit] = useState<SystemAuditReport | null>(null);
  const [dpcHistory, setDpcHistory] = useState<number[]>([]);
  const [lastSession, setLastSession] = useState<LastSessionSummary | null>(null);
  const sessionAccRef = useRef({
    active: false,
    startedAtUnix: 0,
    dpcSum: 0,
    dpcCount: 0,
    peakDpc: 0,
    games: new Set<string>(),
    reclaimedMb: 0,
    dryRun: false,
  });
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback(
    (tone: ToastMessage["tone"], text: string) => {
      if (settings?.silent_mode) return;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3800);
    },
    [settings?.silent_mode]
  );

  const refreshSafetyAndLogs = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const [s, snaps, audit] = await Promise.all([
      api.getSafetyStatus(),
      api.listBackupSnapshots(),
      api.getAuditLogs(),
    ]);
    setSafety(s);
    setSnapshots(snaps);
    setLogs(audit);
  }, []);

  const loadCoreData = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const [
      s,
      cfg,
      appVer,
      autoRun,
      cachedUpd,
      topo,
      wd,
      procs,
      pci,
      nics,
      mmcss,
      busPwr,
      gf,
      mem,
      apCfg,
      tmr,
      gm,
      br,
      snaps,
      audit,
      sysAudit,
    ] = await Promise.all([
      api.getSafetyStatus(),
      api.getAppSettings(),
      api.getAppVersion().catch(() => "0.2.1"),
      api.getAutostartStatus(),
      api.getCachedUpdateStatus().catch(() => null),
      api.getCpuTopology(),
      api.getWatchdogState(),
      api.listRunningProcesses(),
      api.scanPciDevices(),
      api.scanNetworkAdapters().catch(() => []),
      api.getMmcssStatus().catch(() => null),
      api.getBusPowerStatus().catch(() => null),
      api.getGamingFeatures(),
      api.getMemorySnapshot(),
      api.getAutoPurgeConfig(),
      api.getTimerResolution(),
      api.getGamingMode(),
      api.getBoostStatus(),
      api.listBackupSnapshots(),
      api.getAuditLogs(),
      api.runSystemAudit().catch(() => null),
    ]);
    setSafety(s);
    setSettings(cfg);
    setAppVersion(appVer);
    setAutostartStatus(autoRun);
    if (cachedUpd) {
      setUpdateInfo(cachedUpd);
    }
    setTopology(topo);
    setWatchdog(wd);
    setProcesses(procs);
    setPciDevices(pci);
    setNicAdapters(nics);
    setMmcssStatus(mmcss);
    setBusPowerStatus(busPwr);
    setGamingFeatures(gf);
    setMemory(mem);
    setMemoryHistory([mem]);
    setAutoPurge(apCfg);
    setTimerInfo(tmr);
    setGamingMode(gm);
    setBoostReport(br);
    setSnapshots(snaps);
    setLogs(audit);
    setSystemAudit(sysAudit);
  }, []);

  useEffect(() => {
    if (isTauriRuntime()) {
      void api.showMainWindow();
    }
    void loadCoreData();
    const timerId = window.setTimeout(() => setShowSplash(false), 600);
    return () => window.clearTimeout(timerId);
  }, [loadCoreData]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlistenGaming: (() => void) | undefined;
    let unlistenReport: (() => void) | undefined;
    let unlistenUpdateAvail: (() => void) | undefined;
    let unlistenUpdateStatus: (() => void) | undefined;

    void listen<boolean>("gaming-mode-changed", (event) => {
      setGamingMode(event.payload);
      void api.getWatchdogState().then(setWatchdog);
      void api.getTimerResolution().then(setTimerInfo);
      void refreshSafetyAndLogs();
    }).then((fn) => {
      unlistenGaming = fn;
    });

    void listen<BoostStatusReport>("boost-status-changed", (event) => {
      setBoostReport(event.payload);
      setGamingMode(event.payload.active);
    }).then((fn) => {
      unlistenReport = fn;
    });

    void listen<UpdateCheckResult>("update-available", (event) => {
      setUpdateInfo(event.payload);
      pushToast("green", event.payload.message);
    }).then((fn) => {
      unlistenUpdateAvail = fn;
    });

    void listen<UpdateProgressEvent>("update-status", (event) => {
      setUpdateStage(event.payload);
      const st = event.payload.stage;
      setInstallingUpdate(st === "downloading" || st === "verifying" || st === "installing");
    }).then((fn) => {
      unlistenUpdateStatus = fn;
    });

    return () => {
      if (unlistenGaming) unlistenGaming();
      if (unlistenReport) unlistenReport();
      if (unlistenUpdateAvail) unlistenUpdateAvail();
      if (unlistenUpdateStatus) unlistenUpdateStatus();
    };
  }, [pushToast, refreshSafetyAndLogs]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const id = window.setInterval(async () => {
      try {
        const [sample, mem, tmr] = await Promise.all([
          api.getCpuUsage(),
          api.getMemorySnapshot(),
          api.getTimerResolution(),
        ]);
        setCpuUsage(sample);
        setDpcHistory((prev) => [...prev.slice(-59), sample.avg_dpc_pct]);
        if (sessionAccRef.current.active && !sessionAccRef.current.dryRun) {
          sessionAccRef.current.dpcSum += sample.avg_dpc_pct;
          sessionAccRef.current.dpcCount += 1;
          sessionAccRef.current.peakDpc = Math.max(
            sessionAccRef.current.peakDpc,
            sample.avg_dpc_pct
          );
        }
        setMemory(mem);
        setMemoryHistory((prev) => [...prev.slice(-59), mem]);
        setTimerInfo(tmr);
      } catch {
        // ignore transient poll errors
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const refreshInstalledApps = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const list = await api.scanInstalledGames().catch(() => []);
    setInstalledApps(list);
  }, []);

  useEffect(() => {
    const acc = sessionAccRef.current;
    if (gamingMode) {
      if (!acc.active) {
        acc.active = true;
        acc.startedAtUnix =
          boostReport?.session_stats?.boost_started_at_unix ?? Math.floor(Date.now() / 1000);
        acc.dpcSum = 0;
        acc.dpcCount = 0;
        acc.peakDpc = 0;
        acc.games = new Set(boostReport?.boosted_games ?? []);
        acc.reclaimedMb = boostReport?.session_stats?.standby_reclaimed_mb ?? 0;
        acc.dryRun = Boolean(boostReport?.dry_run ?? safety?.dry_run);
      } else {
        for (const g of boostReport?.boosted_games ?? []) {
          acc.games.add(g);
        }
        acc.reclaimedMb = Math.max(
          acc.reclaimedMb,
          boostReport?.session_stats?.standby_reclaimed_mb ?? 0
        );
        acc.dryRun = Boolean(boostReport?.dry_run ?? safety?.dry_run);
      }
    } else if (acc.active) {
      const durationSecs = Math.max(0, Math.floor(Date.now() / 1000) - acc.startedAtUnix);
      const gamesBoosted = Array.from(acc.games);
      const gamesCount = Math.max(
        gamesBoosted.length,
        boostReport?.session_stats?.games_boosted_count ?? 0
      );
      const avgDpcPct = acc.dpcCount > 0 ? acc.dpcSum / acc.dpcCount : 0;
      const peakDpcPct = acc.peakDpc;
      const standbyReclaimedMb = acc.reclaimedMb;
      const wasDry = acc.dryRun;
      acc.active = false;
      if (!wasDry && durationSecs >= 2) {
        setLastSession({
          durationSecs,
          gamesBoosted,
          gamesCount,
          peakDpcPct,
          avgDpcPct,
          standbyReclaimedMb,
          endedAt: new Date().toLocaleTimeString(),
        });
      }
    }
  }, [gamingMode, boostReport, safety?.dry_run]);

  useEffect(() => {
    if (activeTab === "backups") {
      void refreshSafetyAndLogs();
      if (installedApps.length === 0) {
        void refreshInstalledApps();
      }
    }
  }, [activeTab, installedApps.length, refreshInstalledApps, refreshSafetyAndLogs]);

  async function handleUpdateSettings(next: AppSettings) {
    const saved = await api.updateAppSettings(next);
    setSettings(saved);
    await refreshSafetyAndLogs();
  }

  const resolvedLang = resolveAppLang(settings?.language);
  const isEn = resolvedLang === "en";
  const tr = useCallback((en: string, ru: string) => (isEn ? en : ru), [isEn]);

  async function handleToggleAutoBoost() {
    if (!settings) return;
    const next = !settings.auto_boost_enabled;
    await handleUpdateSettings({ ...settings, auto_boost_enabled: next });
    pushToast("green", next ? tr("Autopilot enabled", "Автопилот включён") : tr("Autopilot disabled", "Автопилот выключен"));
  }

  async function handleChangeLanguage(nextLang: AppLang) {
    if (!settings) {
      return;
    }
    if (settings.language === nextLang) return;
    const saved = await api.updateAppSettings({ ...settings, language: nextLang });
    setSettings(saved);
    setBoostReport(await api.getBoostStatus());
    await refreshSafetyAndLogs();
  }

  async function handleToggleSilentMode() {
    if (!settings) return;
    const next = !settings.silent_mode;
    const saved = await api.updateAppSettings({ ...settings, silent_mode: next });
    setSettings(saved);
    await refreshSafetyAndLogs();
  }

  async function handleToggleAutostart(next: boolean) {
    try {
      const status = await api.setAutostart(next);
      setAutostartStatus(status);
      await refreshSafetyAndLogs();
      pushToast(
        safety?.dry_run ? "amber" : "green",
        status.enabled
          ? status.elevated_task
            ? tr(
                "Elevated autostart enabled (Task Scheduler · Admin)",
                "Автозапуск с правами Админа включён (Планировщик задач)"
              )
            : tr("Windows autostart enabled", "Автозапуск с Windows включён")
          : tr("Windows autostart disabled", "Автозапуск с Windows отключён")
      );
    } catch (err) {
      pushToast("amber", String(err));
    }
  }

  async function handleOpenGithub(url?: string) {
    await api.openGithubRepo(url);
  }

  async function handleToggleDryRun() {
    if (!safety) return;
    const updated = await api.setDryRun(!safety.dry_run);
    setSafety(updated);
    const [br, tmr] = await Promise.all([api.getBoostStatus(), api.getTimerResolution()]);
    setBoostReport(br);
    setTimerInfo(tmr);
    await refreshSafetyAndLogs();
    pushToast(
      updated.dry_run ? "amber" : "green",
      updated.dry_run
        ? tr("Dry-Run mode enabled", "Режим Dry-Run включён")
        : tr("Live mode enabled — changes apply to OS", "Режим Live включён — изменения применяются к ОС")
    );
  }

  async function handleSwitchToLiveAndBoost() {
    if (!safety) return;
    const updated = await api.setDryRun(false);
    setSafety(updated);
    const report = await api.setGamingMode(true);
    setGamingMode(report.active);
    setBoostReport(report);
    const [wd, tmr] = await Promise.all([api.getWatchdogState(), api.getTimerResolution()]);
    setWatchdog(wd);
    setTimerInfo(tmr);
    await refreshSafetyAndLogs();
    pushToast("green", report.summary);
  }

  async function handleRequestElevation() {
    try {
      await api.requestElevation();
    } catch (err) {
      pushToast(
        "amber",
        tr(
          `Elevation cancelled or unavailable: ${String(err)}`,
          `Повышение прав отменено или недоступно: ${String(err)}`
        )
      );
    }
  }

  async function handleToggleWatchdog(enabled: boolean) {
    const wd = await api.setWatchdogEnabled(enabled);
    setWatchdog(wd);
    await refreshSafetyAndLogs();
  }

  async function handleSaveRule(rule: WatchdogRule) {
    await api.upsertWatchdogRule(rule);
    setWatchdog(await api.getWatchdogState());
    await refreshSafetyAndLogs();
    pushToast("green", tr(`Rule saved for ${rule.exe_name}`, `Правило для ${rule.exe_name} сохранено`));
  }

  async function handleDeleteRule(ruleId: string) {
    await api.deleteWatchdogRule(ruleId);
    setWatchdog(await api.getWatchdogState());
    await refreshSafetyAndLogs();
  }

  async function handleApplyPresetToPid(
    pid: number,
    exeName: string,
    preset: WatchdogPreset
  ): Promise<string> {
    const res = await api.applyProcessPreset(pid, exeName, preset);
    setProcesses(await api.listRunningProcesses());
    await refreshSafetyAndLogs();
    pushToast("green", tr(`Applied to ${exeName}`, `Применено к ${exeName}`));
    return res;
  }

  async function refreshGpuData() {
    const [pci, nics, mmcss, busPwr, gf] = await Promise.all([
      api.scanPciDevices(),
      api.scanNetworkAdapters().catch(() => []),
      api.getMmcssStatus().catch(() => null),
      api.getBusPowerStatus().catch(() => null),
      api.getGamingFeatures(),
    ]);
    setPciDevices(pci);
    setNicAdapters(nics);
    setMmcssStatus(mmcss);
    setBusPowerStatus(busPwr);
    setGamingFeatures(gf);
    await refreshSafetyAndLogs();
  }

  async function handleApplyMmcss(enableGaming: boolean): Promise<RegistryActionOutcome> {
    const out = await api.applyMmcssProfile(enableGaming);
    await refreshGpuData();
    setSystemAudit(await api.runSystemAudit().catch(() => systemAudit));
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleSetUsbSuspend(disable: boolean): Promise<RegistryActionOutcome> {
    const out = await api.setUsbSelectiveSuspend(disable);
    await refreshGpuData();
    setSystemAudit(await api.runSystemAudit().catch(() => systemAudit));
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleSetPcieAspm(disableAspm: boolean): Promise<RegistryActionOutcome> {
    const out = await api.setPcieAspm(disableAspm);
    await refreshGpuData();
    setSystemAudit(await api.runSystemAudit().catch(() => systemAudit));
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleSetNicParam(
    registrySubkey: string,
    paramName: string,
    value: string
  ): Promise<RegistryActionOutcome> {
    const out = await api.setNicParameter(registrySubkey, paramName, value);
    await refreshGpuData();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleOptimizeNic(registrySubkey: string): Promise<RegistryActionOutcome> {
    const out = await api.optimizeNicAdapter(registrySubkey);
    await refreshGpuData();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleCheckUpdates(): Promise<UpdateCheckResult> {
    const res = await api.checkForUpdates();
    setUpdateInfo(res);
    return res;
  }

  async function handleInstallUpdate(
    downloadUrl: string,
    assetName: string,
    expectedSha256: string | null
  ): Promise<UpdateInstallResult> {
    setInstallingUpdate(true);
    try {
      const res = await api.downloadAndInstallUpdate(
        downloadUrl,
        assetName,
        expectedSha256,
        false
      );
      await refreshSafetyAndLogs();
      pushToast(res.dry_run ? "amber" : "green", res.message);
      if (res.dry_run || !res.launched) {
        setInstallingUpdate(false);
      }
      return res;
    } catch (err) {
      setInstallingUpdate(false);
      throw err;
    }
  }

  function handleTopBarInstallUpdate() {
    if (!updateInfo?.download_url || !updateInfo.asset_name) return;
    void handleInstallUpdate(
      updateInfo.download_url,
      updateInfo.asset_name,
      updateInfo.expected_sha256
    ).catch((err) => {
      pushToast("red", String(err));
    });
  }

  async function handleExportProfile(): Promise<string> {
    const json = await api.exportProfileJson();
    await refreshSafetyAndLogs();
    pushToast(
      safety?.dry_run ? "amber" : "green",
      tr("Profile exported to JSON", "Профиль экспортирован в JSON")
    );
    return json;
  }

  async function handleImportProfile(json: string): Promise<ProfileImportResult> {
    const res = await api.importProfileJson(json);
    if (!res.dry_run) {
      await loadCoreData();
    } else {
      await refreshSafetyAndLogs();
    }
    pushToast(res.dry_run ? "amber" : "green", res.message);
    return res;
  }

  async function handleSetMsiMode(
    regPath: string,
    enable: boolean
  ): Promise<RegistryActionOutcome> {
    const out = await api.setDeviceMsiMode(regPath, enable);
    await refreshGpuData();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleSetAffinity(
    regPath: string,
    logicalCores: number[],
    resetDefault: boolean
  ): Promise<RegistryActionOutcome> {
    const out = await api.setDeviceInterruptAffinity(regPath, logicalCores, resetDefault);
    await refreshGpuData();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleToggleHags(enable: boolean): Promise<RegistryActionOutcome> {
    const out = await api.toggleHags(enable);
    await refreshGpuData();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleToggleGameMode(enable: boolean): Promise<RegistryActionOutcome> {
    const out = await api.toggleGameMode(enable);
    await refreshGpuData();
    setSystemAudit(await api.runSystemAudit().catch(() => systemAudit));
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleToggleMpo(disableMpo: boolean): Promise<RegistryActionOutcome> {
    const out = await api.toggleMpoDisabled(disableMpo);
    await refreshGpuData();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleToggleGameDvr(enableDvr: boolean): Promise<RegistryActionOutcome> {
    const out = await api.toggleGameDvr(enableDvr);
    await refreshGpuData();
    setSystemAudit(await api.runSystemAudit().catch(() => systemAudit));
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleSetCoreParking(disableParking: boolean): Promise<RegistryActionOutcome> {
    const out = await api.setCoreParkingDisabled(disableParking);
    await refreshGpuData();
    setSystemAudit(await api.runSystemAudit().catch(() => systemAudit));
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handlePurgeMemory(mode: PurgeMode): Promise<PurgeResult> {
    const res = await api.purgeMemory(mode);
    setMemory(await api.getMemorySnapshot());
    setBoostReport(await api.getBoostStatus());
    await refreshSafetyAndLogs();
    pushToast(res.dry_run ? "amber" : "green", res.message);
    return res;
  }

  async function handleRefreshAudit() {
    if (!isTauriRuntime()) return;
    const rep = await api.runSystemAudit();
    setSystemAudit(rep);
  }

  async function handleApplyAuditFix(action: string, target?: string | null) {
    const out = await api.applyAuditFix(action, target);
    await refreshGpuData();
    setTimerInfo(await api.getTimerResolution());
    setSystemAudit(await api.runSystemAudit());
    pushToast(out.dry_run ? "amber" : "green", out.message);
  }

  async function handleSaveAutoPurge(cfg: AutoPurgeConfig): Promise<AutoPurgeConfig> {
    const saved = await api.setAutoPurgeConfig(cfg);
    setAutoPurge(saved);
    await refreshSafetyAndLogs();
    return saved;
  }

  async function handleSetTimer(
    desiredMs: number,
    enable: boolean,
    reason: string
  ): Promise<TimerResolutionInfo> {
    const info = await api.setTimerResolution(desiredMs, enable, reason);
    setTimerInfo(info);
    await refreshSafetyAndLogs();
    return info;
  }

  async function handleToggleAutoTimerForGames(enabled: boolean): Promise<TimerResolutionInfo> {
    const info = await api.setAutoTimerForGames(enabled);
    setTimerInfo(info);
    return info;
  }

  async function handleToggleGlobalTimer(enable: boolean): Promise<RegistryActionOutcome> {
    const out = await api.toggleGlobalTimerRequests(enable);
    setTimerInfo(await api.getTimerResolution());
    await refreshSafetyAndLogs();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleToggleGamingMode() {
    const report = await api.setGamingMode(!gamingMode);
    setGamingMode(report.active);
    setBoostReport(report);
    const [wd, tmr] = await Promise.all([api.getWatchdogState(), api.getTimerResolution()]);
    setWatchdog(wd);
    setTimerInfo(tmr);
    await refreshSafetyAndLogs();
    if (!report.active) {
      pushToast("amber", report.summary);
    } else if (report.dry_run) {
      pushToast(
        "amber",
        tr(
          "Dry-Run: Boost simulated only (switch to Live)",
          "Dry-Run: Boost только симулирован (переключите в Live)"
        )
      );
    } else {
      pushToast("green", report.summary);
    }
  }

  async function handleChangeProfile(profile: "esports" | "laptop") {
    if (!settings || settings.boost_profile === profile) return;
    const saved = await api.updateAppSettings({ ...settings, boost_profile: profile });
    setSettings(saved);
    if (gamingMode) {
      const report = await api.setGamingMode(true);
      setBoostReport(report);
      setTimerInfo(await api.getTimerResolution());
    }
    await refreshSafetyAndLogs();
    pushToast(
      "green",
      profile === "laptop"
        ? tr("Profile «Laptop · 1.0 ms» active", "Профиль «Ноутбук · 1.0 мс» активен")
        : tr("Profile «Desktop · 0.5 ms» active", "Профиль «ПК · 0.5 мс» активен")
    );
  }

  async function handleRevertAll(): Promise<RevertReport> {
    const rep = await api.revertAllToDefaults();
    await loadCoreData();
    pushToast(
      rep.dry_run ? "amber" : "green",
      tr(`Revert finished (${rep.processed_entries})`, `Откат завершён (${rep.processed_entries})`)
    );
    return rep;
  }

  async function handleRestoreSnapshot(filename: string): Promise<RevertReport> {
    const rep = await api.restoreBackupSnapshot(filename);
    await loadCoreData();
    return rep;
  }

  async function handleClearLogs() {
    await api.clearAuditLogs();
    await refreshSafetyAndLogs();
  }

  const inTauri = isTauriRuntime();

  return (
    <LanguageProvider lang={resolvedLang}>
      <MotionConfig reducedMotion="user">
        <div className="h-screen w-screen bg-[#090A0D] text-zinc-100 flex overflow-hidden">
          <AnimatePresence>
            {showSplash && <BootSplash cpuName={topology?.brand_name} />}
          </AnimatePresence>
          <ToastContainer
            toasts={toasts}
            onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
          />

          <Sidebar
            activeTab={activeTab}
            onSelect={setActiveTab}
            gamingModeActive={gamingMode}
            dryRun={safety?.dry_run ?? true}
            appVersion={appVersion}
            onChangeLanguage={(code) => void handleChangeLanguage(code)}
            onOpenGithub={() => void handleOpenGithub()}
          />

          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            <TopBar
              title={isEn ? TAB_TITLES[activeTab].en : TAB_TITLES[activeTab].ru}
              safety={safety}
              settings={settings}
              gamingModeActive={gamingMode}
              updateInfo={updateInfo}
              updateStage={updateStage}
              installingUpdate={installingUpdate}
              onInstallUpdate={handleTopBarInstallUpdate}
              onToggleDryRun={handleToggleDryRun}
              onRequestElevation={handleRequestElevation}
              onToggleSilentMode={handleToggleSilentMode}
              onToggleGamingMode={handleToggleGamingMode}
            />

            <main className="flex-1 overflow-y-auto p-5">
              {!inTauri && (
                <div className="mb-5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200 flex items-center gap-2.5">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>
                    {tr("Browser preview — launch via ", "Предпросмотр в браузере — запустите через ")}
                    <code className="font-mono text-amber-100">npm run tauri dev</code>{" "}
                    {tr("or", "или")} <code className="font-mono text-amber-100">ApexCore.exe</code>.
                  </span>
                </div>
              )}

            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: APEX_EASE }}
                className={activeTab === "dashboard" ? "h-full" : ""}
              >
                {activeTab === "dashboard" && (
                  <DashboardPage
                    topology={topology}
                    cpuUsage={cpuUsage}
                    pciDevices={pciDevices}
                    memory={memory}
                    timer={timerInfo}
                    settings={settings}
                    gamingModeActive={gamingMode}
                    dryRun={safety?.dry_run ?? false}
                    boostReport={boostReport}
                    systemAudit={systemAudit}
                    lastSession={lastSession}
                    onDismissLastSession={() => setLastSession(null)}
                    onToggleGamingMode={handleToggleGamingMode}
                    onSwitchToLiveAndBoost={handleSwitchToLiveAndBoost}
                    onChangeProfile={handleChangeProfile}
                    onRequestElevation={handleRequestElevation}
                    onToggleAutoBoost={handleToggleAutoBoost}
                    onToggleSilentMode={handleToggleSilentMode}
                    onRefreshAudit={handleRefreshAudit}
                    onApplyAuditFix={handleApplyAuditFix}
                    onRunBenchmark={() => api.runLatencyBenchmark()}
                    onNavigate={setActiveTab}
                  />
                )}

                {activeTab === "cpu" && (
                  <CpuCoresPage
                    topology={topology}
                    usage={cpuUsage}
                    dpcHistory={dpcHistory}
                    watchdog={watchdog}
                    processes={processes}
                    onRefreshTopology={async () => setTopology(await api.refreshCpuTopology())}
                    onRefreshProcesses={async () => setProcesses(await api.listRunningProcesses())}
                    onScanInstalledGames={() => api.scanInstalledGames()}
                    onToggleWatchdog={handleToggleWatchdog}
                    onSaveRule={handleSaveRule}
                    onDeleteRule={handleDeleteRule}
                    onApplyPresetToPid={handleApplyPresetToPid}
                  />
                )}

                {activeTab === "gpu" && (
                  <GpuInterruptsPage
                    devices={pciDevices}
                    nicAdapters={nicAdapters}
                    mmcssStatus={mmcssStatus}
                    busPowerStatus={busPowerStatus}
                    features={gamingFeatures}
                    topology={topology}
                    onRefresh={refreshGpuData}
                    onSetMsiMode={handleSetMsiMode}
                    onSetAffinity={handleSetAffinity}
                    onToggleHags={handleToggleHags}
                    onToggleGameMode={handleToggleGameMode}
                    onToggleMpo={handleToggleMpo}
                    onToggleGameDvr={handleToggleGameDvr}
                    onSetNicParam={handleSetNicParam}
                    onOptimizeNic={handleOptimizeNic}
                    onApplyMmcss={handleApplyMmcss}
                    onSetUsbSuspend={handleSetUsbSuspend}
                    onSetPcieAspm={handleSetPcieAspm}
                    onSetCoreParking={handleSetCoreParking}
                  />
                )}

                {activeTab === "memory" && (
                  <RamTimerPage
                    memory={memory}
                    history={memoryHistory}
                    autoPurge={autoPurge}
                    timer={timerInfo}
                    onPurge={handlePurgeMemory}
                    onSaveAutoPurge={handleSaveAutoPurge}
                    onSetTimer={handleSetTimer}
                    onToggleAutoTimerForGames={handleToggleAutoTimerForGames}
                    onToggleGlobalTimer={handleToggleGlobalTimer}
                  />
                )}

                {activeTab === "backups" && (
                  <BackupsLogsPage
                    safety={safety}
                    settings={settings}
                    appVersion={appVersion}
                    installedApps={installedApps}
                    onRefreshApps={refreshInstalledApps}
                    autostartStatus={autostartStatus}
                    updateInfo={updateInfo}
                    updateStage={updateStage}
                    installingUpdate={installingUpdate}
                    snapshots={snapshots}
                    logs={logs}
                    onRefresh={refreshSafetyAndLogs}
                    onUpdateSettings={handleUpdateSettings}
                    onToggleAutostart={handleToggleAutostart}
                    onOpenGithub={handleOpenGithub}
                    onCheckUpdates={handleCheckUpdates}
                    onInstallUpdate={handleInstallUpdate}
                    onExportProfile={handleExportProfile}
                    onImportProfile={handleImportProfile}
                    onRevertAll={handleRevertAll}
                    onRestoreSnapshot={handleRestoreSnapshot}
                    onClearLogs={handleClearLogs}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
    </MotionConfig>
    </LanguageProvider>
  );
}
