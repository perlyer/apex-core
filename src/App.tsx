import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { listen } from "@tauri-apps/api/event";
import { AlertCircle } from "lucide-react";
import { version as PKG_VERSION } from "../package.json";
import { BootSplash } from "./components/BootSplash";
import { Sidebar } from "./components/Sidebar";
import { ToastContainer, type ToastMessage } from "./components/Toast";
import { TopBar } from "./components/TopBar";
import { APEX_EASE } from "./components/UiMotion";
import { LanguageProvider, resolveAppLang, type AppLang } from "./lib/i18n";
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
  StutterRecorderSnapshot,
  SystemAuditReport,
  TimerResolutionInfo,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
  WatchdogPreset,
  WatchdogRule,
  WatchdogStateSnapshot,
} from "./types/apex";

const DashboardPage = lazy(() =>
  import("./pages/DashboardPage").then((m) => ({ default: m.DashboardPage }))
);
const CpuCoresPage = lazy(() =>
  import("./pages/CpuCoresPage").then((m) => ({ default: m.CpuCoresPage }))
);
const GpuInterruptsPage = lazy(() =>
  import("./pages/GpuInterruptsPage").then((m) => ({ default: m.GpuInterruptsPage }))
);
const RamTimerPage = lazy(() =>
  import("./pages/RamTimerPage").then((m) => ({ default: m.RamTimerPage }))
);
const StutterRecorderPage = lazy(() =>
  import("./pages/StutterRecorderPage").then((m) => ({ default: m.StutterRecorderPage }))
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
  stutter: { en: "ETW Stutter Flight Recorder", ru: "ETW Радар статтеров" },
  backups: { en: "Settings & Rollback", ru: "Настройки и Откат" },
};

const PREVIEW_LANG_KEY = "apexcore_preview_lang";

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("dashboard");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteLoaded, setPaletteLoaded] = useState(false);
  const [openAuditSignal, setOpenAuditSignal] = useState(0);
  const [openBenchSignal, setOpenBenchSignal] = useState(0);
  const [openHistorySignal, setOpenHistorySignal] = useState(0);
  const [openRadarSignal, setOpenRadarSignal] = useState(0);
  const [gpuNavRequest, setGpuNavRequest] = useState<{
    subTab: "pcie" | "system" | "network" | "shaders";
    targetId?: string;
    seq: number;
  } | null>(null);
  const gpuNavSeqRef = useRef(0);
  const [compactMode, setCompactMode] = useState(false);
  const [frametimeOpen, setFrametimeOpen] = useState(false);
  const [frametimeLoaded, setFrametimeLoaded] = useState(false);
  const [onboardingLoaded, setOnboardingLoaded] = useState(false);
  const [powerSource, setPowerSource] = useState<PowerSourceStatus | null>(null);
  const [conflicts, setConflicts] = useState<ConflictAppInfo[]>([]);
  const [configDrift, setConfigDrift] = useState<DriftedTweakItem[]>([]);
  const [stutterRecorder, setStutterRecorder] = useState<StutterRecorderSnapshot | null>(null);
  const [stutterBusy, setStutterBusy] = useState(false);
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
  const settingsRef = useRef<AppSettings | null>(null);
  const [appVersion, setAppVersion] = useState(PKG_VERSION);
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
  const [boostBusy, setBoostBusy] = useState(false);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const boostBusyRef = useRef(false);
  const compactBusyRef = useRef(false);
  const dryRunBusyRef = useRef(false);
  const purgeBusyRef = useRef(false);
  const safetySeqRef = useRef(0);
  const settingsQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [boostReport, setBoostReport] = useState<BoostStatusReport | null>(null);
  const [systemAudit, setSystemAudit] = useState<SystemAuditReport | null>(null);
  const [pendingRebootTweaks, setPendingRebootTweaks] = useState<string[]>([]);
  const [sessionHistory, setSessionHistory] = useState<SessionRecord[]>([]);
  const [dpcHistory, setDpcHistory] = useState<number[]>([]);
  const [lastSession, setLastSession] = useState<LastSessionSummary | null>(null);
  const lastSeenSessionIdRef = useRef<string | null>(null);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const toastPausedRef = useRef<Set<string>>(new Set());
  const silentModeRef = useRef(false);

  useEffect(() => {
    settingsRef.current = settings;
    silentModeRef.current = Boolean(settings?.silent_mode);
  }, [settings]);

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
      setToasts((prev) => {
        if (prev.length >= 4) {
          const evicted = prev.slice(0, prev.length - 3);
          for (const old of evicted) {
            const oldTimer = toastTimersRef.current.get(old.id);
            if (oldTimer !== undefined) {
              window.clearTimeout(oldTimer);
              toastTimersRef.current.delete(old.id);
            }
            toastPausedRef.current.delete(old.id);
          }
        }
        return [...prev.slice(-3), { id, tone, text }];
      });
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

  // Global Ctrl+K / Cmd+K shortcut for Command Palette (disabled while recording hotkey, in Compact Mini-HUD, or over another modal)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (compactMode) return;
        if (document.querySelector('[data-apex-recording-hotkey="true"]')) return;
        if (!paletteOpen && document.querySelector('[role="dialog"][aria-modal="true"][data-modal-active="true"]')) return;
        e.preventDefault();
        setPaletteLoaded(true);
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [compactMode, paletteOpen]);

  const onboardingOpen = Boolean(
    settings && settings.onboarding_completed === false && !showSplash
  );

  useEffect(() => {
    if (onboardingOpen) setOnboardingLoaded(true);
  }, [onboardingOpen]);

  const consumeAuditSignal = useCallback(() => setOpenAuditSignal(0), []);
  const consumeBenchSignal = useCallback(() => setOpenBenchSignal(0), []);
  const consumeHistorySignal = useCallback(() => setOpenHistorySignal(0), []);
  const consumeRadarSignal = useCallback(() => setOpenRadarSignal(0), []);
  const consumeGpuNavRequest = useCallback(() => setGpuNavRequest(null), []);
  const requestGpuSection = useCallback(
    (subTab: "pcie" | "system" | "network" | "shaders", targetId?: string) => {
      setActiveTab("gpu");
      setGpuNavRequest({ subTab, targetId, seq: ++gpuNavSeqRef.current });
    },
    []
  );

  const refreshSafetyAndLogs = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const seq = ++safetySeqRef.current;
    try {
      const [s, snaps, audit, rebootList] = await Promise.all([
        api.getSafetyStatus(),
        api.listBackupSnapshots(),
        api.getAuditLogs(),
        api.getPendingRebootTweaks().catch(() => []),
      ]);
      if (seq !== safetySeqRef.current) return;
      setSafety(s);
      setSnapshots(snaps);
      setLogs(audit);
      setPendingRebootTweaks(rebootList);
    } catch (err) {
      if (seq === safetySeqRef.current) {
        pushToastRef.current("red", String(err));
      }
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
      if (snap.stutter_recorder) setStutterRecorder(snap.stutter_recorder);
      if (snap.power_source) setPowerSource(snap.power_source);
      setConflicts(Array.isArray(snap.conflicts) ? snap.conflicts : []);
      const hist = snap.session_history ?? [];
      setSessionHistory(hist);
      lastSeenSessionIdRef.current = hist[0]?.id ?? null;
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
    const timerId = window.setTimeout(() => setShowSplash(false), 420);
    return () => window.clearTimeout(timerId);
  }, [loadCoreData]);

  // Event listeners with cancelled flag & sequence guard to prevent leaked listeners / out-of-order updates
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let gamingModeSeq = 0;
    const unlisteners: Array<() => void> = [];

    const register = <T,>(eventName: string, handler: (payload: T) => void) => {
      void listen<T>(eventName, (event) => {
        if (!cancelled) handler(event.payload);
      })
        .then((fn) => {
          if (cancelled) {
            fn();
          } else {
            unlisteners.push(fn);
          }
        })
        .catch(() => {});
    };

    register<boolean>("gaming-mode-changed", (active) => {
      setGamingMode(active);
      const seq = ++gamingModeSeq;
      void api
        .getWatchdogState()
        .then((wd) => {
          if (!cancelled && seq === gamingModeSeq) setWatchdog(wd);
        })
        .catch(() => {});
      void api
        .getTimerResolution()
        .then((tmr) => {
          if (!cancelled && seq === gamingModeSeq) setTimerInfo(tmr);
        })
        .catch(() => {});
      void refreshSafetyAndLogs();
    });

    register<BoostStatusReport>("boost-status-changed", (report) => {
      setBoostReport(report);
      setGamingMode(report.active);
    });

    register<AppSettings>("settings-changed", (next) => {
      setSettings(next);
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
      const head = records[0];
      if (!head) {
        lastSeenSessionIdRef.current = null;
      } else if (head.id !== lastSeenSessionIdRef.current) {
        lastSeenSessionIdRef.current = head.id;
        setLastSession({
          durationSecs: head.duration_secs,
          gamesBoosted: head.games_boosted,
          gamesCount: head.games_count,
          peakDpcPct: head.peak_dpc_pct,
          avgDpcPct: head.avg_dpc_pct,
          standbyReclaimedMb: head.standby_reclaimed_mb,
          endedAt: head.ended_at,
        });
      }
    });

    register<DriftedTweakItem[]>("config-drift-changed", (items) => {
      setConfigDrift(items);
    });

    register<PowerSourceStatus>("power-source-changed", (status) => {
      setPowerSource(status);
    });

    register<StutterRecorderSnapshot>("stutter-recorder-changed", (snap) => {
      setStutterRecorder(snap);
    });

    return () => {
      cancelled = true;
      for (const fn of unlisteners) {
        fn();
      }
    };
  }, [refreshSafetyAndLogs]);

  // 1s telemetry loop with overlap, sequence, and unmount cancellation guards
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let inFlight = false;
    let pollSeq = 0;
    let timerId: number | null = null;

    const pollOnce = async () => {
      if (disposed || inFlight || document.hidden) return;
      inFlight = true;
      const mySeq = ++pollSeq;
      try {
        const [sample, mem, tmr] = await Promise.all([
          api.getCpuUsage(),
          api.getMemorySnapshot(),
          api.getTimerResolution(),
        ]);
        if (disposed || mySeq !== pollSeq) return;
        setCpuUsage(sample);
        setDpcHistory((prev) => [...prev.slice(-59), sample.avg_dpc_pct]);
        setMemory(mem);
        setMemoryHistory((prev) => [...prev.slice(-59), mem]);
        setTimerInfo(tmr);
      } catch {
        // ignore transient poll errors
      } finally {
        inFlight = false;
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
      disposed = true;
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (activeTab === "backups") {
      void refreshSafetyAndLogs();
      if (installedApps.length === 0) {
        void refreshInstalledApps();
      }
      if (builtinPresets.length === 0 && isTauriRuntime()) {
        void api
          .listBuiltinPresets()
          .then((list) => {
            if (!cancelled && Array.isArray(list)) setBuiltinPresets(list);
          })
          .catch(() => {});
      }
    } else if (activeTab === "cpu" && installedApps.length === 0) {
      void refreshInstalledApps();
    } else if (activeTab === "gpu" && shaderCaches === null) {
      void refreshShaderCaches();
    } else if (activeTab === "stutter" && isTauriRuntime()) {
      void api
        .getStutterRecorderSnapshot()
        .then((snap) => {
          if (!cancelled) setStutterRecorder(snap);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    installedApps.length,
    builtinPresets.length,
    shaderCaches,
    refreshInstalledApps,
    refreshSafetyAndLogs,
    refreshShaderCaches,
  ]);

  // Poll ETW Flight Recorder only while actively recording and viewing Stutter tab or Compact HUD
  useEffect(() => {
    if (!isTauriRuntime() || !stutterRecorder?.running) return;
    if (activeTab !== "stutter" && !compactMode) return;
    let disposed = false;
    let busy = false;
    const id = window.setInterval(() => {
      if (disposed || busy || document.hidden) return;
      busy = true;
      void api
        .getStutterRecorderSnapshot()
        .then((snap) => {
          if (!disposed) setStutterRecorder(snap);
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    }, 1200);
    return () => {
      disposed = true;
      window.clearInterval(id);
    };
  }, [activeTab, compactMode, stutterRecorder?.running]);

  const previewMessage = useCallback(
    (actionLabelEn: string, actionLabelRu: string) =>
      tr(
        `Preview mode: "${actionLabelEn}" requires the desktop app.`,
        `Режим предпросмотра: «${actionLabelRu}» доступно в настольном приложении.`
      ),
    [tr]
  );

  const guardPreview = useCallback(
    (actionLabelEn: string, actionLabelRu: string): boolean => {
      if (isTauriRuntime()) return false;
      pushToast("amber", previewMessage(actionLabelEn, actionLabelRu));
      return true;
    },
    [previewMessage, pushToast]
  );

  const requireTauri = useCallback(
    (actionLabelEn: string, actionLabelRu: string) => {
      if (guardPreview(actionLabelEn, actionLabelRu)) {
        throw previewMessage(actionLabelEn, actionLabelRu);
      }
    },
    [guardPreview, previewMessage]
  );

  function enqueueSettingsMutation(
    updater: (current: AppSettings) => AppSettings | null,
    onSaved?: (saved: AppSettings) => Promise<void> | void
  ): Promise<void> {
    const task = settingsQueueRef.current.then(async () => {
      const current = settingsRef.current;
      if (!current) return;
      const next = updater(current);
      if (!next) return;
      try {
        const saved = await api.updateAppSettings(next);
        settingsRef.current = saved;
        setSettings(saved);
        if (onSaved) {
          await onSaved(saved);
        }
        await refreshSafetyAndLogs();
      } catch (err) {
        pushToastRef.current("red", String(err));
      }
    });
    settingsQueueRef.current = task.catch(() => {});
    return task;
  }

  async function handleUpdateSettings(next: AppSettings) {
    if (guardPreview("Save settings", "Сохранение настроек")) return;
    await enqueueSettingsMutation(() => next);
  }

  async function handleToggleAutoBoost() {
    if (guardPreview("Autopilot", "Автопилот")) return;
    await enqueueSettingsMutation(
      (cur) => ({ ...cur, auto_boost_enabled: !cur.auto_boost_enabled }),
      (saved) => {
        pushToast(
          "green",
          saved.auto_boost_enabled
            ? tr("Autopilot enabled", "Автопилот включён")
            : tr("Autopilot disabled", "Автопилот выключен")
        );
      }
    );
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
    await enqueueSettingsMutation(
      (cur) => (cur.language === nextLang ? null : { ...cur, language: nextLang }),
      async () => {
        setBoostReport(await api.getBoostStatus());
      }
    );
  }

  async function handleToggleSilentMode() {
    if (guardPreview("Silent Mode", "Тихий режим")) return;
    await enqueueSettingsMutation((cur) => ({ ...cur, silent_mode: !cur.silent_mode }));
  }

  async function handleToggleStreamerMode() {
    if (guardPreview("Streamer Mode", "Режим стримера")) return;
    await enqueueSettingsMutation(
      (cur) => ({ ...cur, streamer_mode: !cur.streamer_mode }),
      (saved) => {
        pushToast(
          "green",
          saved.streamer_mode
            ? tr("Streamer Mode enabled (OBS protected)", "Режим стримера включён (OBS защищён)")
            : tr("Streamer Mode disabled", "Режим стримера выключен")
        );
      }
    );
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
    const targetUrl = url ?? "https://github.com/perlyer/apex-core";
    if (!isTauriRuntime()) {
      try {
        const parsed = new URL(targetUrl);
        if (
          parsed.protocol !== "https:" ||
          (parsed.hostname !== "github.com" && !parsed.hostname.endsWith(".github.com"))
        ) {
          pushToast(
            "red",
            tr("Blocked unsafe external URL.", "Заблокирован небезопасный внешний URL.")
          );
          return;
        }
        window.open(parsed.toString(), "_blank", "noopener,noreferrer");
      } catch {
        pushToast("red", tr("Invalid external URL.", "Некорректный внешний URL."));
      }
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
    if (!safety || dryRunBusyRef.current) return;
    dryRunBusyRef.current = true;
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
    } finally {
      dryRunBusyRef.current = false;
    }
  }

  async function handleSwitchToLiveAndBoost() {
    if (guardPreview("Switch to Live & Boost", "Включить Live и Boost")) return;
    if (!safety || boostBusyRef.current) return;
    boostBusyRef.current = true;
    setBoostBusy(true);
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
    } finally {
      boostBusyRef.current = false;
      setBoostBusy(false);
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

  async function refreshConflictsAndAudit() {
    if (!isTauriRuntime()) return;
    const [cList, audit] = await Promise.all([
      api.getConflictApps().catch(() => null),
      api.runSystemAudit().catch(() => null),
    ]);
    if (Array.isArray(cList)) setConflicts(cList);
    if (audit) setSystemAudit(audit);
  }

  async function handleOffloadProcess(pid: number, exeName: string): Promise<string> {
    const res = await handleApplyPresetToPid(pid, exeName, { type: "background_offload" });
    await refreshConflictsAndAudit();
    return res;
  }

  async function handleRestoreProcess(pid: number, exeName: string): Promise<string> {
    if (guardPreview("Restore process", "Сброс приоритета процесса")) return "";
    try {
      const res = await api.restoreProcessPid(pid);
      setProcesses(await api.listRunningProcesses());
      await Promise.all([refreshSafetyAndLogs(), refreshConflictsAndAudit()]);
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
    let wasExcluded = false;
    await enqueueSettingsMutation(
      (cur) => {
        wasExcluded = cur.offload_exclusions.some(
          (x) => x.toLowerCase() === exeName.toLowerCase()
        );
        const nextList = wasExcluded
          ? cur.offload_exclusions.filter((x) => x.toLowerCase() !== exeName.toLowerCase())
          : [...cur.offload_exclusions, exeName];
        return { ...cur, offload_exclusions: nextList };
      },
      async () => {
        await refreshConflictsAndAudit();
        pushToast(
          "green",
          wasExcluded
            ? tr(`Removed ${exeName} from exclusions`, `${exeName} убран из исключений`)
            : tr(`Protected ${exeName} from background offload`, `${exeName} защищён от разгрузки`)
        );
      }
    );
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

  const refreshAuditIfAvailable = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const rep = await api.runSystemAudit();
      setSystemAudit(rep);
    } catch {
      // keep latest audit state on transient error
    }
  }, []);

  async function runRegistryAction(
    labelEn: string,
    labelRu: string,
    action: () => Promise<RegistryActionOutcome>,
    opts: { refreshGpu?: boolean; refreshAudit?: boolean } = {}
  ): Promise<RegistryActionOutcome> {
    if (guardPreview(labelEn, labelRu)) {
      return { dry_run: true, reboot_required: false, message: previewMessage(labelEn, labelRu) };
    }
    const out = await action();
    if (opts.refreshGpu !== false) {
      await refreshGpuData();
    }
    if (opts.refreshAudit) {
      await refreshAuditIfAvailable();
    }
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function runProfileImport(
    labelEn: string,
    labelRu: string,
    action: () => Promise<ProfileImportResult>
  ): Promise<ProfileImportResult> {
    requireTauri(labelEn, labelRu);
    const res = await action();
    if (!res.dry_run) {
      await loadCoreData();
    } else {
      await refreshSafetyAndLogs();
    }
    pushToast(res.dry_run ? "amber" : "green", res.message);
    return res;
  }

  async function handleApplyMmcss(enableGaming: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction(
      "MMCSS profile",
      "Профиль MMCSS",
      () => api.applyMmcssProfile(enableGaming),
      { refreshAudit: true }
    );
  }

  async function handleSetUsbSuspend(disable: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction(
      "USB Selective Suspend",
      "Временное отключение USB",
      () => api.setUsbSelectiveSuspend(disable),
      { refreshAudit: true }
    );
  }

  async function handleSetPcieAspm(disableAspm: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction(
      "PCIe ASPM",
      "PCIe ASPM",
      () => api.setPcieAspm(disableAspm),
      { refreshAudit: true }
    );
  }

  async function handleSetNicParam(
    registrySubkey: string,
    paramName: string,
    value: string
  ): Promise<RegistryActionOutcome> {
    return runRegistryAction("NIC parameter", "Параметр NIC", () =>
      api.setNicParameter(registrySubkey, paramName, value)
    );
  }

  async function handleOptimizeNic(registrySubkey: string): Promise<RegistryActionOutcome> {
    return runRegistryAction("Optimize NIC", "Оптимизация NIC", () =>
      api.optimizeNicAdapter(registrySubkey)
    );
  }

  async function handleRestartNic(netCfgInstanceId: string): Promise<RegistryActionOutcome> {
    return runRegistryAction("Reconnect NIC", "Переподключение NIC", () =>
      api.restartNetworkAdapter(netCfgInstanceId)
    );
  }

  async function handleRunNetworkProbe(target: string): Promise<NetProbeReport> {
    requireTauri("Network Ping Probe", "Зонд пинга сети");
    return api.runNetworkProbe(target);
  }

  async function handleToggleCompactMode() {
    if (compactBusyRef.current) return;
    compactBusyRef.current = true;
    const next = !compactMode;
    try {
      if (isTauriRuntime()) {
        await api.setCompactMode(next);
      }
      setCompactMode(next);
    } catch (err) {
      pushToast("red", String(err));
    } finally {
      compactBusyRef.current = false;
    }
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
    return runProfileImport("Apply preset", "Применение пресета", () =>
      api.applyBuiltinPreset(presetId)
    );
  }

  async function handleExportShareCode(): Promise<string> {
    requireTauri("Export share code", "Экспорт кода профиля");
    return api.exportShareCode();
  }

  async function handleImportShareCode(code: string): Promise<ProfileImportResult> {
    return runProfileImport("Import share code", "Импорт кода профиля", () =>
      api.importShareCode(code)
    );
  }

  async function handleCleanShaderCaches(
    targetIds?: string[],
    staleOnly?: boolean
  ): Promise<ShaderCleanResult> {
    requireTauri("Clean GPU Shader Cache", "Очистка кэша шейдеров");
    const res = await api.cleanShaderCaches(targetIds, staleOnly);
    await refreshShaderCaches();
    await refreshSafetyAndLogs();
    pushToast(res.dry_run ? "amber" : "green", res.message);
    return res;
  }

  async function handleStartStutterRecorder() {
    if (guardPreview("ETW Stutter Flight Recorder", "ETW регистратор статтеров")) return;
    setStutterBusy(true);
    try {
      const snap = await api.startStutterRecorder();
      setStutterRecorder(snap);
      pushToast(
        "green",
        tr(
          "ETW Flight Recorder started (passive, zero Ring-0).",
          "ETW-регистратор запущен (пассивный режим, без Ring-0)."
        )
      );
    } catch (err) {
      pushToast("red", String(err));
    } finally {
      setStutterBusy(false);
    }
  }

  async function handleStopStutterRecorder() {
    if (guardPreview("ETW Stutter Flight Recorder", "ETW регистратор статтеров")) return;
    setStutterBusy(true);
    try {
      const snap = await api.stopStutterRecorder();
      setStutterRecorder(snap);
      pushToast(
        "amber",
        tr("ETW Flight Recorder stopped.", "ETW-регистратор остановлен.")
      );
    } catch (err) {
      pushToast("red", String(err));
    } finally {
      setStutterBusy(false);
    }
  }

  async function handleSetStutterSensitivity(sens: "sensitive" | "balanced" | "strict") {
    if (guardPreview("Stutter sensitivity", "Чувствительность детектора")) return;
    try {
      setStutterRecorder(await api.setStutterSensitivity(sens));
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleClearStutterReports() {
    if (guardPreview("Clear stutter reports", "Очистка отчётов статтеров")) return;
    try {
      setStutterRecorder(await api.clearStutterReports());
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  async function handleExportStutterReports() {
    if (guardPreview("Export stutter JSON", "Экспорт JSON-отчёта")) return;
    try {
      const json = await api.exportStutterReportsJson();
      const saved = await api.saveTextFile(
        tr("Export Stutter Flight Recorder JSON", "Сохранить отчёт статтеров JSON"),
        "apexcore-stutter-reports.json",
        "JSON",
        "json",
        json
      );
      if (saved) {
        pushToast("green", tr(`Exported to ${saved}`, `Сохранено в ${saved}`));
      }
    } catch (err) {
      pushToast("red", String(err));
    }
  }

  function handleApplyStutterFix(fixAction: string) {
    switch (fixAction) {
      case "gpu_irq_msi":
        requestGpuSection("pcie");
        break;
      case "toggle_mpo":
      case "bus_power":
        requestGpuSection("system");
        break;
      case "nic_tune":
        requestGpuSection("network", "net-probe-section");
        break;
      case "open_shaders":
        requestGpuSection("shaders", "shader-cache-section");
        break;
      case "purge_standby":
        if (!guardPreview("Purge Standby RAM", "Очистка Standby RAM")) {
          void handlePurgeMemory("standby_list").catch((err) => pushToast("red", String(err)));
        }
        break;
      case "open_radar":
        setActiveTab("dashboard");
        setOpenRadarSignal((n) => n + 1);
        break;
      case "open_audit":
        setActiveTab("dashboard");
        setOpenAuditSignal((n) => n + 1);
        break;
      default:
        setActiveTab("dashboard");
    }
  }

  async function handleCheckUpdates(): Promise<UpdateCheckResult> {
    requireTauri("Check for Updates", "Проверка обновлений");
    const res = await api.checkForUpdates();
    setUpdateInfo(res);
    return res;
  }

  async function handleInstallUpdate(
    downloadUrl: string,
    assetName: string,
    expectedSha256: string | null
  ): Promise<UpdateInstallResult> {
    requireTauri("Install Update", "Установка обновления");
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
    ).catch(() => {});
  }

  async function handleExportProfile(): Promise<string> {
    requireTauri("Export profile", "Экспорт профиля");
    const json = await api.exportProfileJson();
    await refreshSafetyAndLogs();
    pushToast(
      safety?.dry_run ? "amber" : "green",
      tr("Profile exported to JSON", "Профиль экспортирован в JSON")
    );
    return json;
  }

  async function handleImportProfile(json: string): Promise<ProfileImportResult> {
    return runProfileImport("Import profile", "Импорт профиля", () =>
      api.importProfileJson(json)
    );
  }

  async function handleSetMsiMode(
    regPath: string,
    enable: boolean
  ): Promise<RegistryActionOutcome> {
    return runRegistryAction(
      "MSI Mode",
      "Режим MSI",
      () => api.setDeviceMsiMode(regPath, enable),
      { refreshAudit: true }
    );
  }

  async function handleSetAffinity(
    regPath: string,
    logicalCores: number[],
    resetDefault: boolean
  ): Promise<RegistryActionOutcome> {
    return runRegistryAction(
      "Interrupt Affinity",
      "Привязка IRQ",
      () => api.setDeviceInterruptAffinity(regPath, logicalCores, resetDefault),
      { refreshAudit: true }
    );
  }

  async function handleToggleHags(enable: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction("HAGS", "HAGS", () => api.toggleHags(enable), {
      refreshAudit: true,
    });
  }

  async function handleToggleGameMode(enable: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction(
      "Windows Game Mode",
      "Игровой режим Windows",
      () => api.toggleGameMode(enable),
      { refreshAudit: true }
    );
  }

  async function handleToggleMpo(disableMpo: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction("Windows MPO", "Windows MPO", () =>
      api.toggleMpoDisabled(disableMpo)
    );
  }

  async function handleToggleGameDvr(enableDvr: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction("GameDVR", "GameDVR", () => api.toggleGameDvr(enableDvr), {
      refreshAudit: true,
    });
  }

  async function handleSetCoreParking(disableParking: boolean): Promise<RegistryActionOutcome> {
    return runRegistryAction(
      "CPU Core Parking",
      "Парковка ядер CPU",
      () => api.setCoreParkingDisabled(disableParking),
      { refreshAudit: true }
    );
  }

  async function handlePurgeMemory(mode: PurgeMode): Promise<PurgeResult> {
    requireTauri("Purge Standby RAM", "Очистка Standby RAM");
    if (purgeBusyRef.current) {
      throw tr("Memory purge already in progress.", "Очистка памяти уже выполняется.");
    }
    purgeBusyRef.current = true;
    setPurgeBusy(true);
    try {
      const res = await api.purgeMemory(mode);
      setMemory(await api.getMemorySnapshot());
      setBoostReport(await api.getBoostStatus());
      await refreshSafetyAndLogs();
      pushToast(res.dry_run ? "amber" : "green", res.message);
      return res;
    } finally {
      purgeBusyRef.current = false;
      setPurgeBusy(false);
    }
  }

  const handleRefreshAudit = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const rep = await api.runSystemAudit();
      setSystemAudit(rep);
    } catch (err) {
      pushToastRef.current("red", String(err));
    }
  }, []);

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
    requireTauri("Save Auto-Purge", "Сохранение Auto-Purge");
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
    requireTauri("System Timer", "Системный таймер");
    const info = await api.setTimerResolution(desiredMs, enable, reason);
    setTimerInfo(info);
    await refreshSafetyAndLogs();
    return info;
  }

  async function handleToggleAutoTimerForGames(enabled: boolean): Promise<TimerResolutionInfo> {
    requireTauri("Auto Timer for Games", "Авто-таймер для игр");
    const info = await api.setAutoTimerForGames(enabled);
    setTimerInfo(info);
    return info;
  }

  async function handleToggleGlobalTimer(enable: boolean): Promise<RegistryActionOutcome> {
    if (guardPreview("GlobalTimerResolutionRequests", "GlobalTimerResolutionRequests")) {
      return {
        dry_run: true,
        reboot_required: false,
        message: previewMessage("GlobalTimerResolutionRequests", "GlobalTimerResolutionRequests"),
      };
    }
    const out = await api.toggleGlobalTimerRequests(enable);
    setTimerInfo(await api.getTimerResolution());
    await refreshSafetyAndLogs();
    pushToast(out.dry_run ? "amber" : "green", out.message);
    return out;
  }

  async function handleToggleGamingMode() {
    if (guardPreview("Boost Mode", "Режим Boost")) return;
    if (boostBusyRef.current) return;
    boostBusyRef.current = true;
    setBoostBusy(true);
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
    } finally {
      boostBusyRef.current = false;
      setBoostBusy(false);
    }
  }

  async function handleChangeProfile(profile: "esports" | "laptop") {
    if (guardPreview("Switch profile", "Смена профиля")) return;
    await enqueueSettingsMutation(
      (cur) => (cur.boost_profile === profile ? null : { ...cur, boost_profile: profile }),
      async () => {
        if (gamingMode) {
          const [report, tmr] = await Promise.all([
            api.getBoostStatus(),
            api.getTimerResolution(),
          ]);
          setBoostReport(report);
          setTimerInfo(tmr);
        }
        pushToast(
          "green",
          profile === "laptop"
            ? tr("Profile «Laptop · 1.0 ms» active", "Профиль «Ноутбук · 1.0 мс» активен")
            : tr("Profile «Desktop · 0.5 ms» active", "Профиль «ПК · 0.5 мс» активен")
        );
      }
    );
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
        api.getConflictApps().catch(() => null),
      ]);
      if (Array.isArray(cList)) setConflicts(cList);
      return procs;
    } catch (err) {
      pushToast("red", String(err));
      return [];
    }
  }

  async function handleRevertAll(): Promise<RevertReport> {
    requireTauri("Restore All Defaults", "Сброс всех настроек");
    const rep = await api.revertAllToDefaults();
    await loadCoreData();
    pushToast(
      rep.dry_run ? "amber" : "green",
      tr(`Revert finished (${rep.processed_entries})`, `Откат завершён (${rep.processed_entries})`)
    );
    return rep;
  }

  async function handleRestoreSnapshot(filename: string): Promise<RevertReport> {
    requireTauri("Restore Snapshot", "Восстановление снапшота");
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
              <div className="h-screen w-screen bg-[var(--bg-canvas)] text-[var(--fg-muted)] flex items-center justify-center text-xs">
                ApexCore HUD…
              </div>
            }
          >
            <CompactHud
              gamingModeActive={gamingMode}
              boostBusy={boostBusy}
              purgeBusy={purgeBusy}
              dryRun={safety?.dry_run ?? false}
              cpuUsage={cpuUsage}
              memory={memory}
              timer={timerInfo}
              boostReport={boostReport}
              stutterRecorder={stutterRecorder}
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
        <div className="h-screen w-screen bg-[var(--bg-canvas)] text-[var(--fg-primary)] flex overflow-hidden">
            <AnimatePresence>
              {showSplash && <BootSplash cpuName={topology?.brand_name} />}
            </AnimatePresence>
            <ToastContainer
              toasts={toasts}
              onDismiss={dismissToast}
              onPauseChange={handleToastPauseChange}
            />

          {paletteLoaded && (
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
                    void handleCleanShaderCaches(undefined, true).catch((err) =>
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
                onOpenNetProbe={() => requestGpuSection("network", "net-probe-section")}
                onOpenFrametimeAnalyzer={() => {
                  setFrametimeLoaded(true);
                  setFrametimeOpen(true);
                }}
              />
            </Suspense>
          )}

          {frametimeLoaded && (
            <Suspense fallback={null}>
              <FrametimeAnalyzerModal
                open={frametimeOpen}
                onClose={() => setFrametimeOpen(false)}
              />
            </Suspense>
          )}

          {onboardingLoaded && (
            <Suspense fallback={null}>
              <OnboardingModal
                open={onboardingOpen}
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
            isElevated={Boolean(safety?.is_elevated)}
            stutterRecorderActive={Boolean(stutterRecorder?.running)}
            cpuPct={cpuUsage?.total_usage_pct ?? null}
            ramPct={memory?.memory_load_pct ?? null}
            hasUpdate={Boolean(updateInfo?.update_available)}
            appVersion={appVersion}
            mobileOpen={mobileNavOpen}
            onCloseMobile={() => setMobileNavOpen(false)}
            onRequestElevation={() => void handleRequestElevation()}
            onChangeLanguage={(code) => void handleChangeLanguage(code)}
            onOpenGithub={() => void handleOpenGithub()}
          />

          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            <TopBar
              title={isEn ? TAB_TITLES[activeTab].en : TAB_TITLES[activeTab].ru}
              activeTab={activeTab}
              safety={safety}
              settings={settings}
              gamingModeActive={gamingMode}
              boostBusy={boostBusy}
              powerSource={powerSource}
              updateInfo={updateInfo}
              updateStage={updateStage}
              installingUpdate={installingUpdate}
              pendingRebootTweaks={pendingRebootTweaks}
              onOpenMobileMenu={() => setMobileNavOpen(true)}
              onInstallUpdate={handleTopBarInstallUpdate}
              onOpenCommandPalette={() => {
                setPaletteLoaded(true);
                setPaletteOpen(true);
              }}
              onDismissPendingReboot={() => void handleDismissPendingReboot()}
              onToggleCompactMode={() => void handleToggleCompactMode()}
              onToggleDryRun={() => void handleToggleDryRun()}
              onRequestElevation={() => void handleRequestElevation()}
              onToggleSilentMode={() => void handleToggleSilentMode()}
              onToggleGamingMode={() => void handleToggleGamingMode()}
            />

            <main className="flex-1 overflow-y-auto md:rounded-tl-[12px] md:border-t md:border-l border-[var(--border-default)] bg-[var(--bg-content-well)] p-4 lg:p-5">
              {!inTauri && (
                <div className="mb-4 rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] px-3.5 py-2 text-xs text-[var(--status-warn-text)] flex items-center gap-2.5">
                  <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.65} aria-hidden="true" />
                  <span className="min-w-0">
                    {tr("Browser preview — launch via ", "Предпросмотр в браузере — запустите через ")}
                    <code className="font-mono font-medium">npm run tauri dev</code>{" "}
                    {tr("or", "или")} <code className="font-mono font-medium">ApexCore.exe</code>.
                  </span>
                </div>
              )}

              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.14, ease: APEX_EASE }}
                  className={activeTab === "dashboard" ? "h-full" : ""}
                >
                  {activeTab === "dashboard" && (
                    <Suspense
                      fallback={
                        <div className="apex-surface rounded-lg p-8 text-center text-xs text-[var(--fg-muted)]">
                          {tr("Loading module…", "Загрузка модуля…")}
                        </div>
                      }
                    >
                      <DashboardPage
                      topology={topology}
                      cpuUsage={cpuUsage}
                      dpcHistory={dpcHistory}
                      pciDevices={pciDevices}
                      memory={memory}
                      memoryHistory={memoryHistory}
                      timer={timerInfo}
                      settings={settings}
                      gamingModeActive={gamingMode}
                      boostBusy={boostBusy}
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
                      onConsumeAuditSignal={consumeAuditSignal}
                      onConsumeBenchSignal={consumeBenchSignal}
                      onConsumeHistorySignal={consumeHistorySignal}
                      onConsumeRadarSignal={consumeRadarSignal}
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
                      onRunBenchmark={async () => {
                        requireTauri("Latency Benchmark", "Тест задержки");
                        return api.runLatencyBenchmark();
                      }}
                      onLoadNoisyProcesses={handleLoadNoisyProcesses}
                      onOffloadProcess={handleOffloadProcess}
                      onRestoreProcess={handleRestoreProcess}
                      onProtectProcess={handleProtectProcess}
                      onClearSessionHistory={handleClearSessionHistory}
                      onOpenFrametimeAnalyzer={() => {
                        setFrametimeLoaded(true);
                        setFrametimeOpen(true);
                      }}
                      onNavigate={setActiveTab}
                    />
                    </Suspense>
                  )}

                  {activeTab !== "dashboard" && (
                    <Suspense
                      fallback={
                        <div className="apex-surface rounded-lg p-8 text-center text-xs text-[var(--fg-muted)]">
                          {tr("Loading module…", "Загрузка модуля…")}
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
                            if (guardPreview("Refresh CPU topology", "Обновление топологии CPU")) return;
                            try {
                              setTopology(await api.refreshCpuTopology());
                            } catch (err) {
                              pushToast("red", String(err));
                            }
                          }}
                          onRefreshProcesses={async () => {
                            if (guardPreview("Refresh processes", "Обновление процессов")) return;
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
                          gpuNavRequest={gpuNavRequest}
                          onConsumeGpuNavRequest={consumeGpuNavRequest}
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

                      {activeTab === "stutter" && (
                        <StutterRecorderPage
                          snapshot={stutterRecorder}
                          isAdmin={Boolean(safety?.is_elevated)}
                          busy={stutterBusy}
                          onStart={handleStartStutterRecorder}
                          onStop={handleStopStutterRecorder}
                          onSetSensitivity={handleSetStutterSensitivity}
                          onClearReports={handleClearStutterReports}
                          onExportReports={handleExportStutterReports}
                          onRequestElevation={handleRequestElevation}
                          onApplyCauseFix={handleApplyStutterFix}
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
