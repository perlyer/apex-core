import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { listen } from "@tauri-apps/api/event";
import { AlertCircle } from "lucide-react";
import { BootSplash } from "./components/BootSplash";
import { Sidebar } from "./components/Sidebar";
import { ToastContainer, type ToastMessage } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { APEX_EASE } from "./components/UiMotion";
import { LanguageProvider, resolveAppLang, type AppLang } from "./lib/i18n";
import { DashboardPage } from "./pages/DashboardPage";
import { api, isTauriRuntime } from "./lib/tauri";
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
  GamingFeaturesStatus,
  InstalledGameInfo,
  LastSessionSummary,
  MemorySnapshot,
  MmcssStatus,
  NavTab,
  NetProbeReport,
  NetworkAdapterInfo,
  NoisyProcessInfo,
  PciDeviceInfo,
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
  UpdateProgressEvent,
  WatchdogPreset,
  WatchdogRule,
  WatchdogStateSnapshot,
} from "./types/apex";

const CpuCoresPage = lazy(() =>
  import("./pages/CpuCoresPage").then((m) => ({ default: m.CpuCoresPage }))
);
const GpuInterruptsPage = lazy(() =>
  import("./pages/GpuInterruptsPage").then((m) => ({ default: m.GpuInterruptsPage }))
);
const RamTimerPage = lazy(() =>
  import("./pages/RamTimerPage").then((m) => ({ default: m.RamTimerPage }))
);
const BackupsLogsPage = lazy(() =>
  import("./pages/BackupsLogsPage").then((m) => ({ default: m.BackupsLogsPage }))
);
const CompactHud = lazy(() =>
  import("./components/CompactHud").then((m) => ({ default: m.CompactHud }))
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const OnboardingModal = lazy(() =>
  import("./components/OnboardingModal").then((m) => ({ default: m.OnboardingModal }))
);
const FrametimeAnalyzerModal = lazy(() =>
  import("./components/FrametimeAnalyzerModal").then((m) => ({
    default: m.FrametimeAnalyzerModal,
  }))
);

const TAB_TITLES: Record<NavTab, { en: string; ru: string }> = {
  dashboard: { en: "Overview", ru: "Главная" },
  cpu: { en: "CPU Cores & Watchdog", ru: "Ядра CPU и Watchdog" },
  gpu: { en: "GPU & IRQ Affinity", ru: "Видеокарта и IRQ" },
  memory: { en: "RAM & System Timer", ru: "RAM и Системный таймер" },
  backups: { en: "Settings & Rollback", ru: "Настройки и Откат" },
};

const PREVIEW_LANG_KEY = "apexcore_preview_lang";

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("dashboard");
  const [showSplash, setShowSplash] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [openAuditSignal, setOpenAuditSignal] = useState(0);
  const [openBenchSignal, setOpenBenchSignal] = useState(0);
  const [openHistorySignal, setOpenHistorySignal] = useState(0);
  const [openRadarSignal, setOpenRadarSignal] = useState(0);
  const [openNetProbeSignal, setOpenNetProbeSignal] = useState(0);
  const [compactMode, setCompactMode] = useState(false);
  const [frametimeOpen, setFrametimeOpen] = useState(false);
  const [powerSource, setPowerSource] = useState<PowerSourceStatus | null>(null);
  const [conflicts, setConflicts] = useState<ConflictAppInfo[]>([]);
  const [configDrift, setConfigDrift] = useState<DriftedTweakItem[]>([]);
  const [builtinPresets, setBuiltinPresets] = useState<BuiltinPresetInfo[]>([]);
  const [previewLang, setPreviewLang] = useState<AppLang>(() => {
    try {
      const saved = window.localStorage.getItem(PREVIEW_LANG_KEY);
      return saved === "ru" ? "ru" : "en";
    } catch {
      return "en";
    }
  });

  const [safety, setSafety] = useState<SafetyStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [appVersion, setAppVersion] = useState("0.3.0");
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
  const [shaderCaches, setShaderCaches] = useState<ShaderCacheSummary | null>(null);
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
  const [pendingRebootTweaks, setPendingRebootTweaks] = useState<string[]>([]);
  const [sessionHistory, setSessionHistory] = useState<SessionRecord[]>([]);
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
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const toastPausedRef = useRef<Set<string>>(new Set());
  const silentModeRef = useRef(false);

  useEffect(() => {
    silentModeRef.current = Boolean(settings?.silent_mode);
  }, [settings?.silent_mode]);

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    toastPausedRef.current.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const scheduleToastDismiss = useCallback(
    (id: string, delayMs: number) => {
      const prev = toastTimersRef.current.get(id);
      if (prev !== undefined) window.clearTimeout(prev);
      const timer = window.setTimeout(() => {
        if (!toastPausedRef.current.has(id)) {
          dismissToast(id);
        }
      }, delayMs);
      toastTimersRef.current.set(id, timer);
    },
    [dismissToast]
  );

  const handleToastPauseChange = useCallback(
    (id: string, paused: boolean) => {
      if (paused) {
        toastPausedRef.current.add(id);
        const timer = toastTimersRef.current.get(id);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          toastTimersRef.current.delete(id);
        }
      } else {
        toastPausedRef.current.delete(id);
        scheduleToastDismiss(id, 1800);
      }
    },
    [scheduleToastDismiss]
  );

  const pushToast = useCallback(
    (tone: ToastMessage["tone"], text: string) => {
      if (silentModeRef.current && tone !== "red") return;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
      scheduleToastDismiss(id, tone === "red" ? 5200 : 3800);
    },
    [scheduleToastDismiss]
  );

  const pushToastRef = useRef(pushToast);
  useEffect(() => {
    pushToastRef.current = pushToast;
  }, [pushToast]);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const resolvedLang: AppLang = isTauriRuntime()
    ? resolveAppLang(settings?.language)
    : previewLang;
  const isEn = resolvedLang === "en";
  const tr = useCallback((en: string, ru: string) => (isEn ? en : ru), [isEn]);

  useEffect(() => {
    document.documentElement.lang = resolvedLang;
  }, [resolvedLang]);

  // Global Ctrl+K / Cmd+K shortcut for Command Palette (disabled while recording hotkey or in Compact Mini-HUD)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (compactMode) return;
        if (document.querySelector('[data-apex-recording-hotkey="true"]')) return;
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [compactMode]);

  const refreshSafetyAndLogs = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const [s, snaps, audit, rebootList] = await Promise.all([
        api.getSafetyStatus(),
        api.listBackupSnapshots(),
        api.getAuditLogs(),
        api.getPendingRebootTweaks().catch(() => []),
      ]);
      setSafety(s);
      setSnapshots(snaps);
      setLogs(audit);
      setPendingRebootTweaks(rebootList);
    } catch (err) {
      pushToastRef.current("red", String(err));
    }
  }, []);

  const refreshInstalledApps = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await api.scanInstalledGames();
      setInstalledApps(list);
    } catch {
      // ignore background scan errors
    }
  }, []);

  const refreshShaderCaches = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const summary = await api.inspectShaderCaches();
      setShaderCaches(summary);
    } catch (err) {
      pushToastRef.current("red", String(err));
    }
  }, []);

  const loadCoreData = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const snap = await api.getInitialSnapshot();
      setSafety(snap.safety);
      setSettings(snap.settings);
      setAppVersion(snap.app_version);
      setAutostartStatus(snap.autostart_status);
      if (snap.cached_update) {
        setUpdateInfo(snap.cached_update);
      }
      setTopology(snap.topology);
      setWatchdog(snap.watchdog);
      setProcesses(snap.processes);
      setPciDevices(snap.pci_devices);
      setNicAdapters(snap.nic_adapters);
      setMmcssStatus(snap.mmcss_status);
      setBusPowerStatus(snap.bus_power_status);
      setGamingFeatures(snap.gaming_features);
      if (snap.memory) {
        setMemory(snap.memory);
        setMemoryHistory([snap.memory]);
      }
      setAutoPurge(snap.auto_purge);
      setTimerInfo(snap.timer);
      setGamingMode(snap.gaming_mode);
      setBoostReport(snap.boost_report);
      setSnapshots(snap.snapshots);
      setLogs(snap.logs);
      setSystemAudit(snap.system_audit);
      setPendingRebootTweaks(snap.pending_reboot_tweaks ?? []);
      setConfigDrift(snap.config_drift ?? []);
      if (snap.power_source) setPowerSource(snap.power_source);
      setConflicts(Array.isArray(snap.conflicts) ? snap.conflicts : []);
      setSessionHistory(snap.session_history ?? []);
      void api
        .listBuiltinPresets()
        .then((list) => {
          if (Array.isArray(list)) setBuiltinPresets(list);
        })
        .catch(() => {});
    } catch (err) {
      pushToastRef.current("red", String(err));
    }
  }, []);

  useEffect(() => {
    if (isTauriRuntime()) {
      void api.showMainWindow().catch(() => {});
    }
    void loadCoreData();
    const timerId = window.setTimeout(() => setShowSplash(false), 600);
    return () => window.clearTimeout(timerId);
  }, [loadCoreData]);

  // Event listeners with cancelled flag to prevent leaked listeners
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    const register = <T,>(eventName: string, handler: (payload: T) => void) => {
      void listen<T>(eventName, (event) => {
        if (!cancelled) handler(event.payload);
      }).then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisteners.push(fn);
        }
      });
    };

    register<boolean>("gaming-mode-changed", (active) => {
      setGamingMode(active);
      void api.getWatchdogState().then(setWatchdog).catch(() => {});
      void api.getTimerResolution().then(setTimerInfo).catch(() => {});
      void refreshSafetyAndLogs();
    });

    register<BoostStatusReport>("boost-status-changed", (report) => {
      setBoostReport(report);
      setGamingMode(report.active);
    });

    register<UpdateCheckResult>("update-available", (info) => {
      setUpdateInfo(info);
      pushToastRef.current("green", info.message);
    });

    register<UpdateProgressEvent>("update-status", (evt) => {
      setUpdateStage(evt);
      const st = evt.stage;
      setInstallingUpdate(st === "downloading" || st === "verifying" || st === "installing");
    });

    register<string[]>("pending-reboot-changed", (items) => {
      setPendingRebootTweaks(items);
    });

    register<SessionRecord[]>("session-history-changed", (records) => {
      setSessionHistory(records);
    });

    register<DriftedTweakItem[]>("config-drift-changed", (items) => {
      setConfigDrift(items);
    });

    register<PowerSourceStatus>("power-source-changed", (status) => {
      setPowerSource(status);
    });

    return () => {
      cancelled = true;
      for (const fn of unlisteners) {
        fn();
      }
    };
  }, [refreshSafetyAndLogs]);

  // 1s telemetry loop, automatically paused when window/document is hidden
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let timerId: number | null = null;

    const pollOnce = async () => {
      if (document.hidden) return;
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
    };

    const startPolling = () => {
      if (timerId !== null) return;
      timerId = window.setInterval(() => void pollOnce(), 1000);
    };
    const stopPolling = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        void pollOnce();
        startPolling();
      }
    };

    if (!document.hidden) {
      startPolling();
    }
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibility);
    };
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
      if (builtinPresets.length === 0 && isTauriRuntime()) {
        void api
        .listBuiltinPresets()
        .then((list) => {
          if (Array.isArray(list)) setBuiltinPresets(list);
        })
        .catch(() => {});
      }
    } else if (activeTab === "cpu" && installedApps.length === 0) {
      void refreshInstalledApps();
    } else if (activeTab === "gpu" && shaderCaches === null) {
      void refreshShaderCaches();
    }
  }, [
    activeTab,
    installedApps.length,
    builtinPresets.length,
    shaderCaches,
    refreshInstalledApps,
    refreshSafetyAndLogs,
    refreshShaderCaches,
  ]);

  const guardPreview = useCallback(
    (actionLabelEn: string, actionLabelRu: string): boolean => {
      if (isTauriRuntime()) return false;
      pushToast(
        "amber",
        tr(
          `Preview mode: "${actionLabelEn}" requires the desktop app.`,
          `Режим предпросмотра: «${actionLabelRu}» доступно в настольном приложении.`
        )
      );
      return true;
    },
    [pushToast, tr]
  );

  async function handleUpdateSettings(next: AppSettings) {
    if (guardPreview("Save settings", "Сохранение настроек")) return;
    try {
      const saved = await api.updateAppSettings(next);
      setSettings(saved);
      await refreshSafetyAndLogs();
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleToggleAutoBoost() {
    if (guardPreview("Autopilot", "Автопилот")) return;
    if (!settings) return;
    try {
      const next = !settings.auto_boost_enabled;
      const saved = await api.updateAppSettings({ ...settings, auto_boost_enabled: next });
      setSettings(saved);
      await refreshSafetyAndLogs();
      pushToast(
        "green",
        next ? tr("Autopilot enabled", "Автопилот включён") : tr("Autopilot disabled", "Автопилот выключен")
      );
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleChangeLanguage(nextLang: AppLang) {
    if (!isTauriRuntime()) {
      setPreviewLang(nextLang);
      try {
        window.localStorage.setItem(PREVIEW_LANG_KEY, nextLang);
      } catch {
        // ignore storage errors
      }
      return;
    }
    if (!settings || settings.language === nextLang) return;
    try {
      const saved = await api.updateAppSettings({ ...settings, language: nextLang });
      setSettings(saved);
      setBoostReport(await api.getBoostStatus());
      await refreshSafetyAndLogs();
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleToggleSilentMode() {
    if (guardPreview("Silent Mode", "Тихий режим")) return;
    if (!settings) return;
    try {
      const next = !settings.silent_mode;
      const saved = await api.updateAppSettings({ ...settings, silent_mode: next });
      setSettings(saved);
      await refreshSafetyAndLogs();
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleToggleStreamerMode() {
    if (guardPreview("Streamer Mode", "Режим стримера")) return;
    if (!settings) return;
    try {
      const next = !settings.streamer_mode;
      const saved = await api.updateAppSettings({ ...settings, streamer_mode: next });
      setSettings(saved);
      await refreshSafetyAndLogs();
      pushToast(
        "green",
        next
          ? tr("Streamer Mode enabled (OBS protected)", "Режим стримера включён (OBS защищён)")
          : tr("Streamer Mode disabled", "Режим стримера выключен")
      );
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleToggleAutostart(next: boolean) {
    if (guardPreview("Autostart", "Автозапуск")) return;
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
    if (!isTauriRuntime()) {
      window.open(url ?? "https://github.com/perlyer/apex-core", "_blank", "noopener,noreferrer");
      return;
    }
    try {
      await api.openGithubRepo(url);
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleToggleDryRun() {
    if (guardPreview("Dry-Run toggle", "Переключение Dry-Run")) return;
    if (!safety) return;
    try {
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
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleSwitchToLiveAndBoost() {
    if (guardPreview("Switch to Live & Boost", "Включить Live и Boost")) return;
    if (!safety) return;
    try {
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
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleRequestElevation() {
    if (guardPreview("Administrator elevation", "Запрос прав администратора")) return;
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
    if (guardPreview("Watchdog toggle", "Переключение Watchdog")) return;
    try {
      const wd = await api.setWatchdogEnabled(enabled);
      setWatchdog(wd);
      await refreshSafetyAndLogs();
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleSaveRule(rule: WatchdogRule) {
    if (guardPreview("Save Watchdog rule", "Сохранение правила Watchdog")) return;
    try {
      await api.upsertWatchdogRule(rule);
      setWatchdog(await api.getWatchdogState());
      await refreshSafetyAndLogs();
      pushToast("green", tr(`Rule saved for ${rule.exe_name}`, `Правило для ${rule.exe_name} сохранено`));
    } catch (err) {
      pushToast("red", String(err));
      throw err;
    }
  }

  async function handleDeleteRule(ruleId: string) {
    if (guardPreview("Delete Watchdog rule", "Удаление правила Watchdog")) return;
    try {
      await api.deleteWatchdogRule(ruleId);
      setWatchdog(await api.getWatchdogState());
      await refreshSafetyAndLogs();
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleApplyPresetToPid(
    pid: number,
    exeName: string,
    preset: WatchdogPreset
  ): Promise<string> {
    if (guardPreview("Apply process preset", "Применение пресета к процессу")) return "";
    try {
      const res = await api.applyProcessPreset(pid, exeName, preset);
      setProcesses(await api.listRunningProcesses());
      await refreshSafetyAndLogs();
      pushToast(
        safety?.dry_run ? "amber" : "green",
        safety?.dry_run
          ? tr(`[Dry-Run] Simulated for ${exeName}`, `[Dry-Run] Симулировано для ${exeName}`)
          : tr(`Applied to ${exeName}`, `Применено к ${exeName}`)
      );
      return res;
    } catch (err) {
      pushToast("red", String(err));
      throw err;
    }
  }

  async function handleOffloadProcess(pid: number, exeName: string): Promise<string> {
    return handleApplyPresetToPid(pid, exeName, { type: "background_offload" });
  }

  async function handleRestoreProcess(pid: number, exeName: string): Promise<string> {
    if (guardPreview("Restore process", "Сброс приоритета процесса")) return "";
    try {
      const res = await api.restoreProcessPid(pid);
      setProcesses(await api.listRunningProcesses());
      await refreshSafetyAndLogs();
      pushToast(
        safety?.dry_run ? "amber" : "green",
        safety?.dry_run
          ? tr(`[Dry-Run] Simulated restore for ${exeName}`, `[Dry-Run] Симулирован сброс ${exeName}`)
          : tr(`Restored ${exeName} to defaults`, `${exeName} возвращён к стандартным параметрам`)
      );
      return res;
    } catch (err) {
      pushToast("red", String(err));
      throw err;
    }
  }

  async function handleProtectProcess(exeName: string) {
    if (guardPreview("Protect process", "Защита процесса")) return;
    if (!settings) return;
    try {
      const exists = settings.offload_exclusions.some(
        (x) => x.toLowerCase() === exeName.toLowerCase()
      );
      const nextList = exists
        ? settings.offload_exclusions.filter((x) => x.toLowerCase() !== exeName.toLowerCase())
        : [...settings.offload_exclusions, exeName];
      const saved = await api.updateAppSettings({ ...settings, offload_exclusions: nextList });
      setSettings(saved);
      await refreshSafetyAndLogs();
      pushToast(
        "green",
        exists
          ? tr(`Removed ${exeName} from exclusions`, `${exeName} убран из исключений`)
          : tr(`Protected ${exeName} from background offload`, `${exeName} защищён от разгрузки`)
      );
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleDismissPendingReboot() {
    if (!isTauriRuntime()) {
      setPendingRebootTweaks([]);
      return;
    }
    try {
      await api.dismissPendingRebootTweaks();
      setPendingRebootTweaks([]);
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function refreshGpuData() {
    if (!isTauriRuntime()) return;
    try {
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
    } catch (err) {
      pushToast("red", String(err));
    }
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

  async function handleRestartNic(netCfgInstanceId: string): Promise<RegistryActionOutcome> {
    const out = await api.restartNetworkAdapter(netCfgInstanceId);
    await refreshGpuData();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleRunNetworkProbe(target: string): Promise<NetProbeReport> {
    if (!isTauriRuntime()) {
      throw new Error("Tauri runtime unavailable");
    }
    return api.runNetworkProbe(target);
  }

  async function handleToggleCompactMode() {
    const next = !compactMode;
    if (isTauriRuntime()) {
      try {
        await api.setCompactMode(next);
      } catch (err) {
        pushToast("red", String(err));
        return;
      }
    }
    setCompactMode(next);
  }

  async function handleReapplyDrift() {
    if (guardPreview("Re-apply drifted tweaks", "Восстановление твиков")) return;
    try {
      const res = await api.reapplyConfigDrift();
      const updated = await api.checkConfigDrift().catch(() => []);
      setConfigDrift(updated);
      await refreshGpuData();
      await refreshSafetyAndLogs();
      pushToast(res.dry_run ? "amber" : "green", res.message);
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleDismissDrift(id?: string) {
    if (!isTauriRuntime()) {
      setConfigDrift((prev) => (id ? prev.filter((x) => x.id !== id) : []));
      return;
    }
    try {
      await api.dismissConfigDrift(id);
      setConfigDrift(await api.checkConfigDrift().catch(() => []));
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleApplyBuiltinPreset(presetId: string): Promise<ProfileImportResult> {
    const res = await api.applyBuiltinPreset(presetId);
    if (!res.dry_run) {
      await loadCoreData();
    } else {
      await refreshSafetyAndLogs();
    }
    pushToast(res.dry_run ? "amber" : "green", res.message);
    return res;
  }

  async function handleExportShareCode(): Promise<string> {
    return api.exportShareCode();
  }

  async function handleImportShareCode(code: string): Promise<ProfileImportResult> {
    const res = await api.importShareCode(code);
    if (!res.dry_run) {
      await loadCoreData();
    } else {
      await refreshSafetyAndLogs();
    }
    pushToast(res.dry_run ? "amber" : "green", res.message);
    return res;
  }

  async function handleCleanShaderCaches(targetIds?: string[]): Promise<ShaderCleanResult> {
    const res = await api.cleanShaderCaches(targetIds);
    await refreshShaderCaches();
    await refreshSafetyAndLogs();
    pushToast(res.dry_run ? "amber" : "green", res.message);
    return res;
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
      pushToast("red", String(err));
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
    setSystemAudit(await api.runSystemAudit().catch(() => systemAudit));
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
    try {
      const rep = await api.runSystemAudit();
      setSystemAudit(rep);
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleApplyAuditFix(action: string, target?: string | null) {
    if (guardPreview("Apply Audit Fix", "Применение исправления аудита")) return;
    try {
      const out = await api.applyAuditFix(action, target);
      await refreshGpuData();
      setTimerInfo(await api.getTimerResolution());
      setSystemAudit(await api.runSystemAudit());
      pushToast(out.dry_run ? "amber" : "green", out.message);
    } catch (err) {
      pushToast("red", String(err));
    }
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
    if (guardPreview("Boost Mode", "Режим Boost")) return;
    try {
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
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleChangeProfile(profile: "esports" | "laptop") {
    if (guardPreview("Switch profile", "Смена профиля")) return;
    if (!settings || settings.boost_profile === profile) return;
    try {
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
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleCompleteOnboarding(opts: {
    profile: "esports" | "laptop";
    streamerMode: boolean;
    dryRun: boolean;
    openAudit: boolean;
  }) {
    if (!settings) return;
    try {
      if (safety && safety.dry_run !== opts.dryRun) {
        const updatedSafety = await api.setDryRun(opts.dryRun);
        setSafety(updatedSafety);
      }
      const saved = await api.updateAppSettings({
        ...settings,
        boost_profile: opts.profile,
        streamer_mode: opts.streamerMode,
        onboarding_completed: true,
      });
      setSettings(saved);
      await refreshSafetyAndLogs();
      if (opts.openAudit) {
        setActiveTab("dashboard");
        setOpenAuditSignal((n) => n + 1);
      }
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleClearSessionHistory() {
    if (guardPreview("Clear history", "Очистка истории")) return;
    try {
      await api.clearSessionHistory();
      setSessionHistory([]);
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleLoadNoisyProcesses(): Promise<NoisyProcessInfo[]> {
    if (!isTauriRuntime()) return [];
    try {
      const [procs, cList] = await Promise.all([
        api.getNoisyBackgroundProcesses(),
        api.getConflictApps().catch(() => conflicts),
      ]);
      if (Array.isArray(cList)) setConflicts(cList);
      return procs;
    } catch (err) {
      pushToast("red", String(err));
      return [];
    }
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
    if (guardPreview("Clear logs", "Очистка журнала")) return;
    try {
      await api.clearAuditLogs();
      await refreshSafetyAndLogs();
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  const inTauri = isTauriRuntime();

  if (compactMode) {
    return (
      <LanguageProvider lang={resolvedLang}>
        <MotionConfig reducedMotion="user">
          <ToastContainer
            toasts={toasts}
            onDismiss={dismissToast}
            onPauseChange={handleToastPauseChange}
          />
          <Suspense
            fallback={
              <div className="h-screen w-screen bg-[#090A0D] text-zinc-400 flex items-center justify-center text-xs">
                ApexCore HUD...
              </div>
            }
          >
            <CompactHud
              gamingModeActive={gamingMode}
              dryRun={safety?.dry_run ?? false}
              cpuUsage={cpuUsage}
              memory={memory}
              timer={timerInfo}
              boostReport={boostReport}
              onToggleBoost={() => void handleToggleGamingMode()}
              onPurgeStandby={() => {
                if (!guardPreview("Purge Standby RAM", "Очистка Standby RAM")) {
                  void handlePurgeMemory("standby_list").catch((err) =>
                    pushToast("red", String(err))
                  );
                }
              }}
              onExpand={() => void handleToggleCompactMode()}
            />
          </Suspense>
        </MotionConfig>
      </LanguageProvider>
    );
  }

  return (
    <LanguageProvider lang={resolvedLang}>
      <MotionConfig reducedMotion="user">
        <div className="h-screen w-screen bg-[#090A0D] text-zinc-100 flex overflow-hidden">
          <AnimatePresence>
            {showSplash && <BootSplash cpuName={topology?.brand_name} />}
          </AnimatePresence>
          <ToastContainer
            toasts={toasts}
            onDismiss={dismissToast}
            onPauseChange={handleToastPauseChange}
          />

          {paletteOpen && (
            <Suspense fallback={null}>
              <CommandPalette
                open={paletteOpen}
                onClose={() => setPaletteOpen(false)}
                onNavigate={setActiveTab}
                onToggleBoost={() => void handleToggleGamingMode()}
                onToggleDryRun={() => void handleToggleDryRun()}
                onToggleSilent={() => void handleToggleSilentMode()}
                onToggleStreamer={() => void handleToggleStreamerMode()}
                onPurgeStandby={() => {
                  if (!guardPreview("Purge Standby RAM", "Очистка Standby RAM")) {
                    void handlePurgeMemory("standby_list").catch((err) =>
                      pushToast("red", String(err))
                    );
                  }
                }}
                onCleanShaders={() => {
                  if (!guardPreview("Clean GPU Shader Cache", "Очистка кэша шейдеров")) {
                    void handleCleanShaderCaches().catch((err) =>
                      pushToast("red", String(err))
                    );
                  }
                }}
                onOpenAudit={() => {
                  setActiveTab("dashboard");
                  setOpenAuditSignal((n) => n + 1);
                }}
                onOpenBench={() => {
                  setActiveTab("dashboard");
                  setOpenBenchSignal((n) => n + 1);
                }}
                onOpenHistory={() => {
                  setActiveTab("dashboard");
                  setOpenHistorySignal((n) => n + 1);
                }}
                onOpenRadar={() => {
                  setActiveTab("dashboard");
                  setOpenRadarSignal((n) => n + 1);
                }}
                onSwitchProfile={(p) => void handleChangeProfile(p)}
                onCheckUpdates={() => {
                  if (!guardPreview("Check for Updates", "Проверка обновлений")) {
                    void handleCheckUpdates()
                      .then((r) => pushToast(r.update_available ? "green" : "amber", r.message))
                      .catch((err) => pushToast("red", String(err)));
                  }
                }}
                onToggleLanguage={() => void handleChangeLanguage(isEn ? "ru" : "en")}
                onToggleCompactMode={() => void handleToggleCompactMode()}
                onOpenNetProbe={() => {
                  setActiveTab("gpu");
                  setOpenNetProbeSignal((n) => n + 1);
                }}
                onOpenFrametimeAnalyzer={() => setFrametimeOpen(true)}
              />
            </Suspense>
          )}

          {frametimeOpen && (
            <Suspense fallback={null}>
              <FrametimeAnalyzerModal
                open={frametimeOpen}
                onClose={() => setFrametimeOpen(false)}
              />
            </Suspense>
          )}

          {Boolean(settings && settings.onboarding_completed === false && !showSplash) && (
            <Suspense fallback={null}>
              <OnboardingModal
                open={Boolean(settings && settings.onboarding_completed === false && !showSplash)}
                topology={topology}
                pciDevices={pciDevices}
                initialDryRun={Boolean(safety?.dry_run)}
                onChangeLanguage={(code) => void handleChangeLanguage(code)}
                onComplete={(opts) => void handleCompleteOnboarding(opts)}
              />
            </Suspense>
          )}

          <Sidebar
            activeTab={activeTab}
            onSelect={setActiveTab}
            gamingModeActive={gamingMode}
            dryRun={safety?.dry_run ?? false}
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
              powerSource={powerSource}
              updateInfo={updateInfo}
              updateStage={updateStage}
              installingUpdate={installingUpdate}
              pendingRebootTweaks={pendingRebootTweaks}
              onInstallUpdate={handleTopBarInstallUpdate}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onDismissPendingReboot={() => void handleDismissPendingReboot()}
              onToggleCompactMode={() => void handleToggleCompactMode()}
              onToggleDryRun={() => void handleToggleDryRun()}
              onRequestElevation={() => void handleRequestElevation()}
              onToggleSilentMode={() => void handleToggleSilentMode()}
              onToggleGamingMode={() => void handleToggleGamingMode()}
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
                      configDrift={configDrift}
                      conflicts={conflicts}
                      lastSession={lastSession}
                      sessionHistory={sessionHistory}
                      openAuditSignal={openAuditSignal}
                      openBenchSignal={openBenchSignal}
                      openHistorySignal={openHistorySignal}
                      openRadarSignal={openRadarSignal}
                      onDismissLastSession={() => setLastSession(null)}
                      onToggleGamingMode={handleToggleGamingMode}
                      onSwitchToLiveAndBoost={handleSwitchToLiveAndBoost}
                      onChangeProfile={handleChangeProfile}
                      onRequestElevation={handleRequestElevation}
                      onToggleAutoBoost={handleToggleAutoBoost}
                      onToggleSilentMode={handleToggleSilentMode}
                      onRefreshAudit={handleRefreshAudit}
                      onApplyAuditFix={handleApplyAuditFix}
                      onReapplyDrift={handleReapplyDrift}
                      onDismissDrift={handleDismissDrift}
                      onRunBenchmark={() => api.runLatencyBenchmark()}
                      onLoadNoisyProcesses={handleLoadNoisyProcesses}
                      onOffloadProcess={handleOffloadProcess}
                      onRestoreProcess={handleRestoreProcess}
                      onProtectProcess={handleProtectProcess}
                      onClearSessionHistory={handleClearSessionHistory}
                      onOpenFrametimeAnalyzer={() => setFrametimeOpen(true)}
                      onNavigate={setActiveTab}
                    />
                  )}

                  {activeTab !== "dashboard" && (
                    <Suspense
                      fallback={
                        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-8 text-center text-xs text-zinc-500">
                          {tr("Loading module...", "Загрузка модуля...")}
                        </div>
                      }
                    >
                      {activeTab === "cpu" && (
                        <CpuCoresPage
                          topology={topology}
                          usage={cpuUsage}
                          dpcHistory={dpcHistory}
                          watchdog={watchdog}
                          processes={processes}
                          installedGames={installedApps}
                          onRefreshTopology={async () => {
                            try {
                              setTopology(await api.refreshCpuTopology());
                            } catch (err) {
                              pushToast("red", String(err));
                            }
                          }}
                          onRefreshProcesses={async () => {
                            try {
                              setProcesses(await api.listRunningProcesses());
                            } catch (err) {
                              pushToast("red", String(err));
                            }
                          }}
                          onRefreshApps={refreshInstalledApps}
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
                          shaderCaches={shaderCaches}
                          openNetProbeSignal={openNetProbeSignal}
                          onRefresh={refreshGpuData}
                          onRefreshShaderCaches={refreshShaderCaches}
                          onCleanShaderCaches={handleCleanShaderCaches}
                          onRestartNic={handleRestartNic}
                          onRunNetworkProbe={handleRunNetworkProbe}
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
                          builtinPresets={builtinPresets}
                          onApplyBuiltinPreset={handleApplyBuiltinPreset}
                          onExportShareCode={handleExportShareCode}
                          onImportShareCode={handleImportShareCode}
                          onRevertAll={handleRevertAll}
                          onRestoreSnapshot={handleRestoreSnapshot}
                          onClearLogs={handleClearLogs}
                        />
                      )}
                    </Suspense>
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
