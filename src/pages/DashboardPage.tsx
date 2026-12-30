import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  Gamepad2,
  Gauge,
  HardDrive,
  History,
  Info,
  Laptop,
  Monitor,
  Power,
  Radar,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import { APEX_EASE, AnimatedModal } from "../components/UiMotion";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  MetricTile,
  SegmentedControl,
  StatusDot,
} from "../components/ui";
import { useLang } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AppSettings,
  BoostStatusReport,
  ConflictAppInfo,
  CpuTopology,
  CpuUsageSnapshot,
  DriftedTweakItem,
  LastSessionSummary,
  LatencyBenchmarkReport,
  MemorySnapshot,
  NavTab,
  NoisyProcessInfo,
  PciDeviceInfo,
  SessionRecord,
  SystemAuditReport,
  TimerResolutionInfo,
} from "../types/apex";

interface DashboardPageProps {
  topology: CpuTopology | null;
  cpuUsage: CpuUsageSnapshot | null;
  dpcHistory?: number[];
  pciDevices: PciDeviceInfo[];
  memory: MemorySnapshot | null;
  memoryHistory?: MemorySnapshot[];
  timer: TimerResolutionInfo | null;
  settings: AppSettings | null;
  gamingModeActive: boolean;
  boostBusy?: boolean;
  dryRun: boolean;
  boostReport: BoostStatusReport | null;
  systemAudit: SystemAuditReport | null;
  configDrift?: DriftedTweakItem[];
  conflicts?: ConflictAppInfo[];
  lastSession: LastSessionSummary | null;
  sessionHistory: SessionRecord[];
  openAuditSignal?: number;
  openBenchSignal?: number;
  openHistorySignal?: number;
  openRadarSignal?: number;
  onConsumeAuditSignal?: () => void;
  onConsumeBenchSignal?: () => void;
  onConsumeHistorySignal?: () => void;
  onConsumeRadarSignal?: () => void;
  onDismissLastSession: () => void;
  onToggleGamingMode: () => Promise<void>;
  onSwitchToLiveAndBoost: () => Promise<void>;
  onChangeProfile: (profile: "esports" | "laptop") => Promise<void>;
  onRequestElevation: () => Promise<void>;
  onToggleAutoBoost: () => Promise<void>;
  onToggleSilentMode: () => Promise<void>;
  onRefreshAudit: () => Promise<void>;
  onApplyAuditFix: (action: string, target?: string | null) => Promise<void>;
  onReapplyDrift?: () => Promise<void>;
  onDismissDrift?: (id?: string) => Promise<void>;
  onRunBenchmark: () => Promise<LatencyBenchmarkReport>;
  onLoadNoisyProcesses: () => Promise<NoisyProcessInfo[]>;
  onOffloadProcess: (pid: number, exeName: string) => Promise<string>;
  onRestoreProcess?: (pid: number, exeName: string) => Promise<string>;
  onProtectProcess: (exeName: string) => Promise<void>;
  onClearSessionHistory: () => Promise<void>;
  onOpenFrametimeAnalyzer?: () => void;
  onNavigate: (tab: NavTab) => void;
}

function formatDurationMMSS(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

const PIPELINE_STAGES = [
  {
    en: "Analyzing CPPC2 & physical cores…",
    ru: "Анализ CPPC2 и физических ядер…",
  },
  {
    en: "Configuring NTAPI timer & power plan…",
    ru: "Настройка таймера NTAPI и схемы питания…",
  },
  {
    en: "Detecting games & guarding Standby RAM…",
    ru: "Поиск игр и защита Standby RAM…",
  },
];

function CoreTelemetryEmblem({
  state,
}: {
  state: "idle" | "busy" | "live" | "sim";
}) {
  const ringColor =
    state === "live"
      ? "var(--status-ok)"
      : state === "sim"
        ? "var(--status-warn)"
        : state === "busy"
          ? "var(--accent-top)"
          : "var(--border-strong)";

  const coreFill =
    state === "live"
      ? "var(--status-ok)"
      : state === "sim"
        ? "var(--status-warn)"
        : "var(--accent)";

  return (
    <div
      className="relative hidden sm:flex h-[54px] w-[54px] shrink-0 items-center justify-center select-none"
      aria-hidden="true"
    >
      <svg viewBox="0 0 56 56" className="h-[54px] w-[54px] overflow-visible">
        {/* 12 machined precision dial ticks */}
        {Array.from({ length: 12 }).map((_, i) => {
          const deg = i * 30;
          return (
            <line
              key={i}
              x1="28"
              y1="2.5"
              x2="28"
              y2={i % 3 === 0 ? "5.8" : "4.6"}
              stroke={state === "live" && i % 3 === 0 ? "var(--status-ok)" : "var(--border-strong)"}
              strokeWidth={i % 3 === 0 ? "1.25" : "0.9"}
              strokeLinecap="round"
              transform={`rotate(${deg} 28 28)`}
            />
          );
        })}

        {/* Inner machined ring */}
        <circle
          cx="28"
          cy="28"
          r="20.5"
          fill="var(--bg-inset)"
          stroke="var(--border-default)"
          strokeWidth="1"
        />

        {/* Dynamic orbital status arc */}
        <motion.circle
          cx="28"
          cy="28"
          r="20.5"
          fill="none"
          stroke={ringColor}
          strokeWidth={state === "idle" ? "1.2" : "1.8"}
          strokeLinecap="round"
          strokeDasharray={state === "busy" ? "36 96" : state === "idle" ? "24 108" : "129 0"}
          animate={state === "busy" ? { rotate: 360 } : { rotate: 0 }}
          transition={
            state === "busy"
              ? { duration: 1.0, repeat: Infinity, ease: "linear" }
              : { duration: 0.4, ease: APEX_EASE }
          }
          style={{ transformOrigin: "28px 28px" }}
        />

        {/* Center 2x2 Silicon Core Die */}
        <rect x="19" y="19" width="7.6" height="7.6" rx="1.8" fill="var(--fg-primary)" fillOpacity="0.78" />
        <motion.rect
          x="29.4"
          y="19"
          width="7.6"
          height="7.6"
          rx="1.8"
          fill={coreFill}
          animate={
            state === "live"
              ? { fillOpacity: [0.82, 1, 0.82] }
              : { fillOpacity: state === "idle" ? 0.72 : 0.95 }
          }
          transition={state === "live" ? { duration: 2.6, repeat: Infinity, ease: "easeInOut" } : { duration: 0.2 }}
        />
        <rect x="19" y="29.4" width="7.6" height="7.6" rx="1.8" fill="var(--fg-primary)" fillOpacity="0.28" />
        <rect x="29.4" y="29.4" width="7.6" height="7.6" rx="1.8" fill="var(--fg-primary)" fillOpacity="0.78" />
      </svg>
    </div>
  );
}

function ReadinessRing({
  passed,
  total,
}: {
  passed: number;
  total: number;
}) {
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((passed / total) * 100))) : 0;
  const r = 18;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct / 100);
  const strokeColor =
    total === 0
      ? "var(--border-strong)"
      : passed >= total
        ? "var(--status-ok)"
        : pct >= 70
          ? "var(--accent)"
          : "var(--status-warn)";

  return (
    <div className="relative h-11 w-11 shrink-0 flex items-center justify-center">
      <svg viewBox="0 0 44 44" className="h-11 w-11 -rotate-90" aria-hidden="true">
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke="var(--bg-inset)"
          strokeWidth="3.2"
        />
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={total > 0 ? offset : circ}
          style={{ transition: "stroke-dashoffset 400ms cubic-bezier(0.2, 0, 0, 1)" }}
        />
      </svg>
      <span className="absolute font-mono text-[10.5px] font-semibold tabular-nums text-[var(--fg-primary)]">
        {total > 0 ? `${passed}/${total}` : "—"}
      </span>
    </div>
  );
}

function OffloadActionButtons({
  isOffloaded,
  isBusy,
  canRestore,
  onOffload,
  onRestore,
  t,
}: {
  isOffloaded: boolean;
  isBusy: boolean;
  canRestore: boolean;
  onOffload: () => void;
  onRestore: () => void;
  t: (en: string, ru: string) => string;
}) {
  if (isOffloaded) {
    return (
      <>
        <Badge tone="ok" mono>
          EcoQoS ✓
        </Badge>
        {canRestore && (
          <Button variant="secondary" size="xs" disabled={isBusy} onClick={onRestore}>
            {isBusy ? "…" : t("Restore", "Сбросить")}
          </Button>
        )}
      </>
    );
  }
  return (
    <Button variant="secondary" size="xs" disabled={isBusy} onClick={onOffload}>
      {isBusy ? t("Applying…", "Применение…") : t("Offload / EcoQoS", "На хвост / EcoQoS")}
    </Button>
  );
}

export function DashboardPage({
  topology,
  cpuUsage,
  dpcHistory = [],
  pciDevices,
  memory,
  memoryHistory = [],
  timer,
  settings,
  gamingModeActive,
  boostBusy = false,
  dryRun,
  boostReport,
  systemAudit,
  configDrift = [],
  conflicts = [],
  lastSession,
  sessionHistory,
  openAuditSignal,
  openBenchSignal,
  openHistorySignal,
  openRadarSignal,
  onConsumeAuditSignal,
  onConsumeBenchSignal,
  onConsumeHistorySignal,
  onConsumeRadarSignal,
  onDismissLastSession,
  onToggleGamingMode,
  onSwitchToLiveAndBoost,
  onChangeProfile,
  onRequestElevation,
  onToggleAutoBoost,
  onRefreshAudit,
  onApplyAuditFix,
  onReapplyDrift,
  onDismissDrift,
  onRunBenchmark,
  onLoadNoisyProcesses,
  onOffloadProcess,
  onRestoreProcess,
  onProtectProcess,
  onClearSessionHistory,
  onOpenFrametimeAnalyzer,
  onNavigate,
}: DashboardPageProps) {
  const { isEn, t } = useLang();
  const [optimizingPhase, setOptimizingPhase] = useState<number | null>(null);
  const [togglingBoost, setTogglingBoost] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [auditOpen, setAuditOpen] = useState(false);
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [fixingAll, setFixingAll] = useState(false);
  const [benchOpen, setBenchOpen] = useState(false);
  const [benchRunning, setBenchRunning] = useState(false);
  const [benchReport, setBenchReport] = useState<LatencyBenchmarkReport | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [sessionExportError, setSessionExportError] = useState<string | null>(null);
  const [driftBusy, setDriftBusy] = useState(false);
  const [driftExpanded, setDriftExpanded] = useState(false);
  const [radarOpen, setRadarOpen] = useState(false);
  const [radarLoading, setRadarLoading] = useState(false);
  const [radarBusyPid, setRadarBusyPid] = useState<number | null>(null);
  const [radarFeedback, setRadarFeedback] = useState<{
    tone: "emerald" | "amber" | "red";
    text: string;
  } | null>(null);
  const [noisyProcs, setNoisyProcs] = useState<NoisyProcessInfo[]>([]);

  useEffect(() => {
    if (openAuditSignal && openAuditSignal > 0) {
      onConsumeAuditSignal?.();
      setAuditOpen(true);
      void onRefreshAudit();
    }
  }, [openAuditSignal, onConsumeAuditSignal, onRefreshAudit]);

  useEffect(() => {
    if (openBenchSignal && openBenchSignal > 0) {
      onConsumeBenchSignal?.();
      void handleStartBenchmark();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openBenchSignal, onConsumeBenchSignal]);

  useEffect(() => {
    if (openHistorySignal && openHistorySignal > 0) {
      onConsumeHistorySignal?.();
      setHistoryOpen(true);
    }
  }, [openHistorySignal, onConsumeHistorySignal]);

  useEffect(() => {
    const validIds = new Set(sessionHistory.map((s) => s.id));
    setCompareIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [sessionHistory]);

  useEffect(() => {
    if (openRadarSignal && openRadarSignal > 0) {
      onConsumeRadarSignal?.();
      void openRadar();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRadarSignal, onConsumeRadarSignal]);

  async function refreshRadar(silent = false) {
    if (!silent) setRadarLoading(true);
    try {
      const list = await onLoadNoisyProcesses();
      setNoisyProcs(list);
    } finally {
      if (!silent) setRadarLoading(false);
    }
  }

  async function openRadar() {
    setRadarOpen(true);
    setRadarFeedback(null);
    await refreshRadar(false);
  }

  async function handleRadarOffload(pid: number, exeName: string) {
    setRadarBusyPid(pid);
    setRadarFeedback(null);
    try {
      await onOffloadProcess(pid, exeName);
      setRadarFeedback({
        tone: dryRun ? "amber" : "emerald",
        text: dryRun
          ? t(
              `[Dry-Run] Simulated EcoQoS offload for ${exeName} (PID ${pid})`,
              `[Dry-Run] Симулирована разгрузка EcoQoS для ${exeName} (PID ${pid})`
            )
          : t(
              `Applied EcoQoS & BelowNormal to ${exeName} (PID ${pid})`,
              `EcoQoS и BelowNormal применены к ${exeName} (PID ${pid})`
            ),
      });
      await refreshRadar(true);
    } catch (err) {
      setRadarFeedback({
        tone: "red",
        text: t(
          `Failed for ${exeName} (PID ${pid}): ${String(err)}`,
          `Ошибка для ${exeName} (PID ${pid}): ${String(err)}`
        ),
      });
    } finally {
      setRadarBusyPid(null);
    }
  }

  async function handleRadarRestore(pid: number, exeName: string) {
    if (!onRestoreProcess) return;
    setRadarBusyPid(pid);
    setRadarFeedback(null);
    try {
      await onRestoreProcess(pid, exeName);
      setRadarFeedback({
        tone: dryRun ? "amber" : "emerald",
        text: dryRun
          ? t(
              `[Dry-Run] Simulated restore for ${exeName} (PID ${pid})`,
              `[Dry-Run] Симулирован сброс для ${exeName} (PID ${pid})`
            )
          : t(
              `Restored default scheduling for ${exeName} (PID ${pid})`,
              `Стандартный режим восстановлен для ${exeName} (PID ${pid})`
            ),
      });
      await refreshRadar(true);
    } catch (err) {
      setRadarFeedback({
        tone: "red",
        text: t(
          `Restore failed for ${exeName} (PID ${pid}): ${String(err)}`,
          `Ошибка сброса для ${exeName} (PID ${pid}): ${String(err)}`
        ),
      });
    } finally {
      setRadarBusyPid(null);
    }
  }

  async function handleRadarProtect(pid: number, exeName: string, currentlyExcluded: boolean) {
    setRadarBusyPid(pid);
    setRadarFeedback(null);
    try {
      await onProtectProcess(exeName);
      setRadarFeedback({
        tone: "emerald",
        text: currentlyExcluded
          ? t(`Removed ${exeName} from offload exclusions`, `${exeName} удалён из исключений разгрузки`)
          : t(`Protected ${exeName} from automatic offload`, `${exeName} защищён от автоматической разгрузки`),
      });
      await refreshRadar(true);
    } catch (err) {
      setRadarFeedback({ tone: "red", text: String(err) });
    } finally {
      setRadarBusyPid(null);
    }
  }

  useEffect(() => {
    if (!gamingModeActive || !boostReport?.session_stats?.boost_started_at_unix) return;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [gamingModeActive, boostReport?.session_stats?.boost_started_at_unix]);

  async function handleStartBenchmark() {
    if (benchRunning) return;
    setBenchOpen(true);
    setBenchRunning(true);
    setBenchError(null);
    try {
      const res = await onRunBenchmark();
      setBenchReport(res);
    } catch (err) {
      setBenchError(String(err));
    } finally {
      setBenchRunning(false);
    }
  }

  async function handleAuditFix(itemId: string, action: string, target?: string | null) {
    setFixingId(itemId);
    try {
      await onApplyAuditFix(action, target);
    } finally {
      setFixingId(null);
    }
  }

  async function handleFixAllWarnings() {
    if (fixingAll || fixingId !== null) return;
    const fixables = (systemAudit?.items ?? []).filter(
      (item) => item.status === "warn" && Boolean(item.fix_action)
    );
    if (fixables.length === 0) return;
    setFixingAll(true);
    try {
      for (const item of fixables) {
        setFixingId(item.id);
        await onApplyAuditFix(item.fix_action!, item.fix_target);
      }
    } finally {
      setFixingId(null);
      setFixingAll(false);
    }
  }

  const primaryGpu =
    pciDevices.find((d) => d.is_discrete_gpu) ??
    pciDevices.find((d) => d.category === "gpu") ??
    null;

  const goldenCount = topology?.cores.filter((c) => c.is_golden).length ?? 0;
  const activeProfile = settings?.boost_profile === "laptop" ? "laptop" : "esports";
  const hotkeyLabel =
    settings?.global_hotkey_enabled === false
      ? null
      : settings?.global_hotkey || "Ctrl+Shift+B";

  useEffect(() => {
    if (optimizingPhase === null) return;
    if (optimizingPhase >= PIPELINE_STAGES.length) {
      setOptimizingPhase(null);
      return;
    }
    const timerId = window.setTimeout(() => {
      setOptimizingPhase((prev) => (prev !== null ? prev + 1 : null));
    }, 200);
    return () => window.clearTimeout(timerId);
  }, [optimizingPhase]);

  async function handleHeroClick() {
    if (togglingBoost || boostBusy) return;
    setTogglingBoost(true);
    try {
      if (!gamingModeActive) {
        setOptimizingPhase(0);
      } else {
        setOptimizingPhase(null);
      }
      await onToggleGamingMode();
    } catch {
      setOptimizingPhase(null);
    } finally {
      setTogglingBoost(false);
    }
  }

  const isBusy =
    togglingBoost ||
    boostBusy ||
    (optimizingPhase !== null && optimizingPhase < PIPELINE_STAGES.length);
  const isLiveActive = gamingModeActive && !dryRun;
  const isSimulated = gamingModeActive && dryRun;
  const boostedGames = boostReport?.boosted_games ?? [];
  const offloadedApps = boostReport?.offloaded_apps ?? [];
  const protectedGames = boostReport?.protected_games ?? [];
  const sessionStats = boostReport?.session_stats;
  const sessionElapsedSecs =
    sessionStats?.boost_started_at_unix != null
      ? Math.max(0, nowSec - sessionStats.boost_started_at_unix)
      : 0;

  const allAuditItems = systemAudit?.items ?? [];
  const warnAuditItems = allAuditItems.filter((item) => item.status === "warn");
  const auditHasWarn = warnAuditItems.length > 0;
  const fixableWarnCount = warnAuditItems.filter((item) => Boolean(item.fix_action)).length;

  const exclusionSet = new Set(
    (settings?.offload_exclusions ?? []).map((x) => x.toLowerCase())
  );
  const isConflictHandled = (c: ConflictAppInfo) =>
    Boolean(
      c.is_offloaded ||
        noisyProcs.some((p) => p.pid === c.pid && p.is_offloaded) ||
        exclusionSet.has(c.exe_name.toLowerCase())
    );
  const unhandledWarnConflicts = conflicts.filter(
    (c) => c.severity === "warn" && !isConflictHandled(c)
  );
  const handledConflictsCount = conflicts.filter((c) => isConflictHandled(c)).length;

  async function handleOffloadAllConflicts() {
    if (radarBusyPid !== null || unhandledWarnConflicts.length === 0) return;
    setRadarFeedback(null);
    let okCount = 0;
    for (const c of unhandledWarnConflicts) {
      setRadarBusyPid(c.pid);
      try {
        await onOffloadProcess(c.pid, c.exe_name);
        okCount += 1;
      } catch {
        // continue with remaining conflicts
      }
    }
    setRadarBusyPid(null);
    await refreshRadar(true);
    if (okCount > 0) {
      setRadarFeedback({
        tone: dryRun ? "amber" : "emerald",
        text: dryRun
          ? t(
              `[Dry-Run] Simulated EcoQoS offload for ${okCount} conflict(s)`,
              `[Dry-Run] Симулирована разгрузка EcoQoS для ${okCount} конфликтов`
            )
          : t(
              `Applied EcoQoS offload to ${okCount} conflict(s)`,
              `EcoQoS применён к ${okCount} конфликтующим процессам`
            ),
      });
    }
  }

  // Prioritize warnings with direct 1-click fixes for the Dashboard Quick-Fix card
  const prioritizedQuickItems = [
    ...warnAuditItems.filter((item) => Boolean(item.fix_action)),
    ...warnAuditItems.filter((item) => !item.fix_action),
    ...allAuditItems.filter((item) => item.status !== "warn"),
  ].slice(0, 4);

  const sessionTotals = sessionHistory.reduce(
    (acc, s) => {
      acc.duration += s.duration_secs;
      acc.reclaimed += s.standby_reclaimed_mb;
      acc.dpcSum += s.avg_dpc_pct;
      return acc;
    },
    { duration: 0, reclaimed: 0, dpcSum: 0 }
  );
  const avgSessionDpc =
    sessionHistory.length > 0 ? sessionTotals.dpcSum / sessionHistory.length : 0;

  const comparedSessions =
    compareIds.length === 2
      ? compareIds
          .map((id) => sessionHistory.find((s) => s.id === id))
          .filter((s): s is SessionRecord => Boolean(s))
      : [];

  function toggleCompareSession(id: string) {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  }

  async function handleExportSessionsCsv() {
    if (sessionHistory.length === 0) return;
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const header = [
      "id",
      "started_at",
      "ended_at",
      "duration_secs",
      "profile",
      "games_count",
      "games_boosted",
      "avg_dpc_pct",
      "peak_dpc_pct",
      "standby_reclaimed_mb",
    ].join(",");
    const rows = sessionHistory.map((s) =>
      [
        esc(s.id),
        esc(s.started_at),
        esc(s.ended_at),
        s.duration_secs,
        esc(s.profile),
        s.games_count,
        esc(s.games_boosted.join("; ")),
        s.avg_dpc_pct.toFixed(3),
        s.peak_dpc_pct.toFixed(3),
        s.standby_reclaimed_mb,
      ].join(",")
    );
    const csv = [header, ...rows].join("\n");
    setSessionExportError(null);
    try {
      await api.saveTextFile(
        t("Export Session History CSV", "Экспорт истории сессий CSV"),
        "apexcore-sessions.csv",
        "CSV File",
        "csv",
        csv
      );
    } catch (err) {
      setSessionExportError(
        t(`CSV export failed: ${String(err)}`, `Ошибка экспорта CSV: ${String(err)}`)
      );
    }
  }

  async function handleReapplyDriftClick() {
    if (!onReapplyDrift || driftBusy) return;
    setDriftBusy(true);
    try {
      await onReapplyDrift();
    } finally {
      setDriftBusy(false);
    }
  }

  async function handleDismissDriftClick(id?: string) {
    if (!onDismissDrift || driftBusy) return;
    setDriftBusy(true);
    try {
      await onDismissDrift(id);
    } finally {
      setDriftBusy(false);
    }
  }

  return (
    <div className="min-h-full min-w-0 flex flex-col justify-between gap-4">
      <div className="space-y-4 min-w-0">
        {/* Config Drift Guardian Banner */}
        <AnimatePresence>
          {configDrift.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14, ease: APEX_EASE }}
              className="rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] px-4 py-3 text-xs space-y-2"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <AlertTriangle
                    className="h-4 w-4 text-[var(--status-warn-text)] shrink-0 mt-0.5"
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[var(--status-warn-text)] break-words">
                      {t(
                        `Config Drift Guardian: ${configDrift.length} tweak(s) reset by Windows or driver update`,
                        `Защита конфигурации: сброшено твиков — ${configDrift.length} (обновление ОС/драйвера)`
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--fg-secondary)] truncate mt-0.5">
                      {configDrift
                        .slice(0, 3)
                        .map((d) => (isEn ? d.label_en : d.label_ru))
                        .join(" · ")}
                      {configDrift.length > 3 ? ` +${configDrift.length - 3}` : ""}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setDriftExpanded((v) => !v)}
                  >
                    {driftExpanded ? t("Hide Details", "Скрыть") : t("Details", "Детали")}
                  </Button>
                  {onReapplyDrift && (
                    <Button
                      variant="warn"
                      size="xs"
                      disabled={driftBusy}
                      onClick={() => void handleReapplyDriftClick()}
                    >
                      <RotateCcw
                        className={`h-3 w-3 ${driftBusy ? "animate-spin" : ""}`}
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                      <span>
                        {driftBusy ? t("Applying…", "Примен…") : t("Re-apply All", "Вернуть все")}
                      </span>
                    </Button>
                  )}
                  {onDismissDrift && (
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={driftBusy}
                      onClick={() => void handleDismissDriftClick()}
                    >
                      {t("Dismiss", "Скрыть")}
                    </Button>
                  )}
                </div>
              </div>

              {driftExpanded && (
                <div className="pt-2 border-t border-[var(--status-warn-border)] space-y-1.5">
                  {configDrift.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2.5 py-1.5 font-mono text-[11px]"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-sans font-semibold text-[var(--fg-primary)]">
                          {isEn ? item.label_en : item.label_ru}
                        </span>
                        <span className="ml-2 text-[var(--fg-muted)]">
                          {item.expected_summary} →{" "}
                          <span className="text-[var(--status-warn-text)]">
                            {item.actual_summary}
                          </span>
                        </span>
                      </div>
                      {onDismissDrift && (
                        <IconButton
                          variant="ghost"
                          size="xs"
                          disabled={driftBusy}
                          onClick={() => void handleDismissDriftClick(item.id)}
                          aria-label={t("Dismiss this tweak", "Скрыть этот твик")}
                        >
                          <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Command Center Top Bento Row: 1-Click Boost (7 cols) + 1-Click Quick Fixes (5 cols) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card
            padding="lg"
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              e.currentTarget.style.setProperty("--mx", `${e.clientX - rect.left}px`);
              e.currentTarget.style.setProperty("--my", `${e.clientY - rect.top}px`);
            }}
            style={
              {
                "--hero-wash": isLiveActive
                  ? "var(--hero-wash-active)"
                  : isSimulated
                    ? "var(--hero-wash-warn)"
                    : "var(--hero-wash-idle)",
              } as React.CSSProperties
            }
            className="apex-hero-card lg:col-span-7 flex flex-col justify-between gap-4 min-w-0"
          >
            <div className="space-y-3.5 min-w-0 relative z-10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 min-w-0">
                  <StatusDot
                    tone={isLiveActive ? "ok" : isSimulated ? "warn" : "idle"}
                  />
                  <span
                    className={`text-xs font-medium ${
                      isLiveActive
                        ? "text-[var(--status-ok-text)]"
                        : isSimulated
                          ? "text-[var(--status-warn-text)]"
                          : "text-[var(--fg-secondary)]"
                    }`}
                  >
                    {isLiveActive
                      ? t("Boost active · Live", "Boost активен · Live")
                      : isSimulated
                        ? t("Simulation · Dry-Run (OS unchanged)", "Симуляция · Dry-Run (ОС не изменена)")
                        : t("Ready to optimize", "Система в обычном режиме")}
                  </span>
                  <TechInfoTooltip
                    spec={{
                      title: "User-Mode Boost Pipeline",
                      mechanism: t(
                        "Runs automatic game detection and Process Watchdog (Pure Physical / P-Cores), offloads background apps to tail threads, locks the 0.500/1.000 ms NTAPI timer, switches power plan, and guards Standby RAM.",
                        "Запускает авто-поиск игр и Process Watchdog (Pure Physical / P-Cores), разгружает фоновые программы на хвостовые потоки, удерживает 0.500/1.000 мс NTAPI таймер, переключает схему питания и контролирует Standby RAM."
                      ),
                      apiOrKey:
                        "SetProcessDefaultCpuSets + NtSetTimerResolution + powrprof.dll!PowerSetActiveScheme + NtSetSystemInformation(80)",
                      safetyNote: t(
                        "Instant rollback of all process masks, timer quantum, and power plan on disable or exit.",
                        "Мгновенный откат всех процессов, таймера и питания при выключении или выходе."
                      ),
                    }}
                  />
                </div>

                {hotkeyLabel && (
                  <kbd className="font-mono text-[10.5px] px-2 py-0.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--fg-secondary)]">
                    {hotkeyLabel}
                  </kbd>
                )}
              </div>

              <div className="flex items-start justify-between gap-4 min-w-0">
                <div className="min-w-0 flex-1">
                  <h2 className="apex-hero-title text-[19px] text-[var(--fg-primary)]">
                    {isLiveActive
                      ? t(
                          "Latency minimized, background isolated",
                          "Задержка снижена, фоновые процессы изолированы"
                        )
                      : isSimulated
                        ? t(
                            "Dry-Run active — switch to Live to apply",
                            "Dry-Run активен — переключите в Live для применения"
                          )
                        : t(
                            "One click to prepare Windows for gaming",
                            "Одно нажатие — и система готова к игре"
                          )}
                  </h2>

                  <div className="mt-1.5 min-h-[20px]">
                    <AnimatePresence mode="wait" initial={false}>
                      {isBusy && optimizingPhase !== null ? (
                        <motion.p
                          key={`stage-${optimizingPhase}`}
                          initial={{ opacity: 0, y: 3 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -3 }}
                          transition={{ duration: 0.13, ease: APEX_EASE }}
                          className="font-mono text-xs text-[var(--accent-text)]"
                        >
                          {t(PIPELINE_STAGES[optimizingPhase].en, PIPELINE_STAGES[optimizingPhase].ru)}
                        </motion.p>
                      ) : (
                        <motion.p
                          key={isLiveActive ? "live" : isSimulated ? "sim" : "idle"}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.13, ease: APEX_EASE }}
                          className="text-xs text-[var(--fg-secondary)] leading-relaxed"
                        >
                          {isLiveActive
                            ? t(
                                "Auto game detection & background offload are running — safe to minimize to tray (×).",
                                "Авто-детект игр и разгрузка фона работают — окно можно свернуть в трей (×)."
                              )
                            : isSimulated
                              ? t(
                                  "Dry-Run previews every optimization step safely without modifying Windows settings.",
                                  "Dry-Run безопасно проверяет каждый шаг оптимизации без изменений в Windows."
                                )
                              : t(
                                  "Locks NTAPI timer, routes games to optimal physical/V-Cache cores, guards Standby RAM & protects OBS — zero kernel drivers.",
                                  "Настраивает таймер NTAPI, направляет игры на оптимальные/V-Cache ядра, контролирует Standby RAM и защищает OBS — без драйверов ядра."
                                )}
                        </motion.p>
                      )}
                    </AnimatePresence>
                  </div>
                </div>

                <CoreTelemetryEmblem
                  state={isBusy ? "busy" : isLiveActive ? "live" : isSimulated ? "sim" : "idle"}
                />
              </div>

              {isSimulated && (
                <div>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={togglingBoost || boostBusy}
                    onClick={() => void onSwitchToLiveAndBoost()}
                  >
                    <Zap className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {t("Switch to Live & Apply Boost", "Переключить в Live и применить Boost")}
                    </span>
                  </Button>
                </div>
              )}

              {/* Live 4-subsystem pipeline pills */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {[
                  {
                    key: "timer",
                    label: activeProfile === "laptop" ? "1.0 ms NTAPI" : "0.5 ms NTAPI",
                    active: isLiveActive || Boolean(timer?.active_by_apexcore),
                  },
                  {
                    key: "cpu",
                    label: topology?.has_vcache_ccd ? "3D V-Cache" : t("Pure Phys", "Физ. ядра"),
                    active: isLiveActive,
                  },
                  {
                    key: "ram",
                    label: "Standby RAM",
                    active: isLiveActive,
                  },
                  {
                    key: "power",
                    label: activeProfile === "laptop" ? t("Quiet Plan", "Щадящ. план") : "High Perf",
                    active: isLiveActive,
                  },
                ].map((pill) => (
                  <div
                    key={pill.key}
                    className={`rounded-[7px] border px-2 py-1.5 flex items-center gap-1.5 text-[10.5px] font-mono min-w-0 ${
                      pill.active
                        ? "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-text)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-inset)] text-[var(--fg-muted)]"
                    }`}
                  >
                    <StatusDot tone={pill.active ? "ok" : "idle"} />
                    <span className="truncate">{pill.label}</span>
                  </div>
                ))}
              </div>

              {/* Compact automation controls row (zero duplicate Silent button) */}
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  value={activeProfile}
                  onChange={(p) => void onChangeProfile(p)}
                  ariaLabel={t("Boost profile", "Профиль ускорения")}
                  options={[
                    {
                      value: "esports",
                      label: (
                        <>
                          <Monitor className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                          <span>{t("Desktop · 0.5 ms", "ПК · 0.5 мс")}</span>
                        </>
                      ),
                    },
                    {
                      value: "laptop",
                      label: (
                        <>
                          <Laptop className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                          <span>{t("Laptop · 1.0 ms", "Ноутбук · 1.0 мс")}</span>
                        </>
                      ),
                    },
                  ]}
                />

                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void onToggleAutoBoost()}
                  aria-pressed={Boolean(settings?.auto_boost_enabled)}
                  className={
                    settings?.auto_boost_enabled
                      ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--fg-primary)]"
                      : ""
                  }
                >
                  <Bot
                    className={`h-3.5 w-3.5 ${
                      settings?.auto_boost_enabled ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]"
                    }`}
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <span>{t("Autopilot", "Автопилот")}</span>
                  <span className="font-mono text-[10.5px] text-[var(--fg-muted)]">
                    {settings?.auto_boost_enabled ? t("ON", "ВКЛ") : t("OFF", "ВЫКЛ")}
                  </span>
                </Button>
              </div>
            </div>

            <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-mono text-[var(--fg-secondary)]">
                {isLiveActive ? (
                  <>
                    <Badge tone="ok" mono>
                      {t("Session", "Сессия")} {formatDurationMMSS(sessionElapsedSecs)}
                    </Badge>
                    <Badge mono>
                      {t("Games", "Игр")}: {sessionStats?.games_boosted_count ?? 0}
                    </Badge>
                    <Badge mono>
                      Standby: {sessionStats?.standby_reclaimed_mb ?? 0} {t("MB", "МБ")}
                    </Badge>
                  </>
                ) : (
                  <span className="font-sans text-[11.5px] text-[var(--fg-muted)]">
                    {activeProfile === "laptop"
                      ? t("Profile: 1.000 ms timer · battery-conscious", "Профиль: таймер 1.000 мс · щадит батарею")
                      : t("Profile: 0.500 ms timer · High Performance", "Профиль: таймер 0.500 мс · макс. отклик")}
                  </span>
                )}
              </div>

              <Button
                variant={isLiveActive ? "success" : isSimulated ? "warn" : "primary"}
                size="md"
                disabled={togglingBoost || boostBusy}
                onClick={() => void handleHeroClick()}
                className="min-w-[172px]"
              >
                {isLiveActive ? (
                  <CheckCircle2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Power className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                )}
                <span>
                  {isBusy
                    ? t("Starting…", "Запуск…")
                    : gamingModeActive
                      ? t("Disable Boost", "Выключить Boost")
                      : t("Enable Boost", "Включить Boost")}
                </span>
              </Button>
            </div>
          </Card>

          {/* Right 5 cols: 1-Click Quick Fix & System Readiness Card */}
          <Card padding="md" className="lg:col-span-5 flex flex-col justify-between min-w-0">
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-2.5 pb-3 border-b border-[var(--border-subtle)]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <ReadinessRing
                    passed={systemAudit?.passed ?? 0}
                    total={systemAudit?.total ?? 0}
                  />
                  <div className="min-w-0">
                    <div className="apex-card-title text-[13.5px] text-[var(--fg-primary)] truncate">
                      {fixableWarnCount > 0
                        ? t(`Quick Fixes (${fixableWarnCount})`, `Правки (${fixableWarnCount})`)
                        : t("System Readiness", "Готовность системы")}
                    </div>
                    <div className="text-[11px] text-[var(--fg-muted)] font-mono tabular-nums truncate">
                      {systemAudit
                        ? t(
                            `${systemAudit.passed} of ${systemAudit.total} checks passed`,
                            `Пройдено ${systemAudit.passed} из ${systemAudit.total}`
                          )
                        : t("Run audit in desktop app", "Доступно в настольном приложении")}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {fixableWarnCount > 0 && (
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={fixingAll || fixingId !== null}
                      onClick={() => void handleFixAllWarnings()}
                    >
                      <Sparkles className="h-3 w-3" strokeWidth={1.7} aria-hidden="true" />
                      <span>{fixingAll ? t("Fixing…", "Фикс…") : t("Fix All", "Исправить")}</span>
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setAuditOpen(true);
                      void onRefreshAudit();
                    }}
                  >
                    {t("All", "Все")}
                  </Button>
                </div>
              </div>

              {prioritizedQuickItems.length === 0 ? (
                <div className="py-7 text-center space-y-2">
                  <ShieldCheck
                    className="h-5 w-5 text-[var(--accent-text)] mx-auto"
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <div className="text-xs text-[var(--fg-secondary)] max-w-xs mx-auto leading-relaxed">
                    {systemAudit === null
                      ? t(
                          "System readiness audit checks GPU MSI mode, HAGS, MPO, GameDVR, Core Parking & Timer.",
                          "Аудит проверяет MSI-режим GPU, HAGS, MPO, GameDVR, парковку ядер и системный таймер."
                        )
                      : t("All checked optimizations are already optimal.", "Все проверенные параметры уже оптимальны.")}
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)] mt-1">
                  {prioritizedQuickItems.map((item) => {
                    const isWarn = item.status === "warn";
                    const isOk = item.status === "ok";
                    return (
                      <div
                        key={item.id}
                        className="py-2 px-1.5 -mx-1.5 rounded-[7px] hover:bg-[var(--bg-control)] transition-colors flex items-center justify-between gap-2.5 min-w-0"
                      >
                        <div className="flex items-start gap-2 min-w-0 flex-1">
                          <StatusDot
                            tone={isOk ? "ok" : isWarn ? "warn" : "idle"}
                            className="mt-1.5"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--fg-primary)] truncate">
                              {isEn ? item.title_en : item.title_ru}
                            </div>
                            <div className="text-[11px] text-[var(--fg-muted)] truncate">
                              {isEn ? item.detail_en : item.detail_ru}
                            </div>
                          </div>
                        </div>

                        {item.fix_action ? (
                          <Button
                            variant="secondary"
                            size="xs"
                            disabled={fixingAll || fixingId !== null}
                            onClick={() =>
                              void handleAuditFix(item.id, item.fix_action!, item.fix_target)
                            }
                            className="shrink-0"
                          >
                            {fixingId === item.id ? "…" : t("Fix", "Исправить")}
                          </Button>
                        ) : isOk ? (
                          <Badge tone="ok" className="shrink-0">
                            {t("OK", "Ок")}
                          </Badge>
                        ) : (
                          <Badge tone={isWarn ? "warn" : "neutral"} className="shrink-0">
                            {isWarn ? t("Check", "Пров.") : t("Info", "Инфо")}
                          </Badge>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="pt-2.5 mt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[11px] text-[var(--fg-muted)]">
              <span className="truncate">
                {t("Every change creates a 1-click backup", "Каждая правка сохраняет бэкап")}
              </span>
              <button
                type="button"
                onClick={() => onNavigate("gpu")}
                className="font-medium text-[var(--accent-text)] hover:underline shrink-0"
              >
                {t("Pro tweaks →", "Все твики →")}
              </button>
            </div>
          </Card>
        </div>

        {/* Live 4-Module Proof Ledger & Active Games (shown when Boost is active) */}
        <AnimatePresence>
          {gamingModeActive && boostReport && boostReport.steps.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14, ease: APEX_EASE }}
              className="space-y-2.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {boostReport.steps.map((step) => (
                  <Card key={step.key} padding="sm" className="flex items-start gap-2.5 min-w-0">
                    {step.applied ? (
                      <CheckCircle2
                        className="h-4 w-4 text-[var(--status-ok-text)] shrink-0 mt-0.5"
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertTriangle
                        className="h-4 w-4 text-[var(--status-warn-text)] shrink-0 mt-0.5"
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-medium text-[var(--fg-primary)] truncate">
                          {step.label}
                        </span>
                        {step.needs_admin && (
                          <button
                            type="button"
                            onClick={() => void onRequestElevation()}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-[var(--status-warn-bg)] text-[var(--status-warn-text)] border border-[var(--status-warn-border)] shrink-0"
                          >
                            <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
                            {t("Admin", "Админ")}
                          </button>
                        )}
                      </div>
                      <div
                        className="font-mono text-[11px] text-[var(--fg-secondary)] truncate mt-0.5"
                        title={step.detail}
                      >
                        {step.detail}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>

              {isLiveActive &&
                (boostReport.active_game_profile ||
                  boostedGames.length > 0 ||
                  protectedGames.length > 0 ||
                  offloadedApps.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    {boostReport.active_game_profile && (
                      <Badge
                        tone="accent"
                        mono
                        title={boostReport.active_game_profile.exe_name}
                        className="max-w-full"
                      >
                        <Zap className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 truncate">
                          {boostReport.active_game_profile.exe_name}
                          {boostReport.active_game_profile.timer_ms_override != null
                            ? ` · ${boostReport.active_game_profile.timer_ms_override.toFixed(3)} ms`
                            : ""}
                          {boostReport.active_game_profile.power_plan_override === "keep"
                            ? t(" · OS Plan", " · План ОС")
                            : boostReport.active_game_profile.power_plan_override === "high"
                              ? " · High Perf"
                              : ""}
                          {boostReport.active_game_profile.offload_background === false
                            ? t(" · No Offload", " · Без разгрузки")
                            : ""}
                        </span>
                      </Badge>
                    )}
                    {boostedGames.map((exe) => (
                      <Badge key={exe} tone="ok" mono title={exe} className="max-w-full">
                        <Gamepad2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 truncate">
                          {exe} ({topology?.has_vcache_ccd ? "X3D" : "Pure Phys"})
                        </span>
                      </Badge>
                    ))}
                    {protectedGames.map((exe) => (
                      <Badge
                        key={`ac-${exe}`}
                        tone="vcache"
                        mono
                        className="max-w-full"
                        title={t(
                          `${exe} — Anti-Cheat protected: ApexCore optimizes the OS environment without touching the game process`,
                          `${exe} — Защищено античитом: ApexCore оптимизирует окружение ОС, не трогая процесс игры`
                        )}
                      >
                        <Shield className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 truncate">
                          {exe} · {t("Anti-Cheat Safe", "Античит")}
                        </span>
                      </Badge>
                    ))}
                    {offloadedApps.length > 0 && (
                      <Badge tone="info" mono className="max-w-full">
                        <span className="min-w-0 truncate">
                          {t("Offloaded:", "Разгружено:")} {offloadedApps.slice(0, 3).join(", ")}
                          {offloadedApps.length > 3 ? ` +${offloadedApps.length - 3}` : ""}
                        </span>
                      </Badge>
                    )}
                  </div>
                )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Dismissible Last Gaming Session Summary */}
        <AnimatePresence>
          {!gamingModeActive && lastSession && (
            <motion.div
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14, ease: APEX_EASE }}
              className="rounded-lg border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[var(--fg-primary)]">
                <span className="inline-flex items-center gap-1.5 font-sans font-semibold text-[var(--status-ok-text)]">
                  <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  {t("Last Boost Session", "Итоги последней сессии")}
                </span>
                <span>{formatDurationMMSS(lastSession.durationSecs)}</span>
                <span>
                  {lastSession.gamesCount} {t("games", "игр")}
                  {lastSession.gamesBoosted.length > 0
                    ? ` (${lastSession.gamesBoosted.slice(0, 2).join(", ")})`
                    : ""}
                </span>
                <span>
                  DPC {lastSession.avgDpcPct.toFixed(2)}% / {lastSession.peakDpcPct.toFixed(2)}%
                </span>
                <span>
                  Standby +{lastSession.standbyReclaimedMb} {t("MB", "МБ")}
                </span>
              </div>
              <IconButton
                variant="ghost"
                size="xs"
                onClick={onDismissLastSession}
                aria-label={t("Dismiss summary", "Скрыть сводку")}
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              </IconButton>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 4 Live Telemetry Tiles with staggered entrance & live sparklines */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.0, ease: APEX_EASE }}
            className="min-w-0"
          >
            <MetricTile
              label={t("Processor", "Процессор")}
              icon={<Cpu className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />}
              meta={cpuUsage ? `DPC ${cpuUsage.avg_dpc_pct.toFixed(2)}%` : "CPPC2"}
              value={cpuUsage ? `${cpuUsage.total_usage_pct.toFixed(1)}%` : "0.0%"}
              barPct={cpuUsage?.total_usage_pct ?? 0}
              barTone="accent"
              sparkline={dpcHistory}
              sublabel={
                topology
                  ? `${topology.physical_cores_count}C / ${topology.logical_threads_count}T · ★${goldenCount}`
                  : t("Scanning topology…", "Поиск топологии…")
              }
              onClick={() => onNavigate("cpu")}
            />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.035, ease: APEX_EASE }}
            className="min-w-0"
          >
            <MetricTile
              label={t("GPU & IRQ", "GPU и IRQ")}
              icon={<HardDrive className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />}
              meta={primaryGpu?.msi_supported ? "MSI" : "INTx"}
              value={primaryGpu?.msi_supported ? "MSI ON" : "IRQ"}
              barPct={primaryGpu ? (primaryGpu.msi_supported ? 100 : 35) : 0}
              barTone={primaryGpu?.msi_supported ? "ok" : "warn"}
              sublabel={
                primaryGpu?.pcie_link_width != null &&
                primaryGpu?.pcie_max_link_width != null &&
                primaryGpu.pcie_link_width < primaryGpu.pcie_max_link_width ? (
                  <span className="text-[var(--status-warn-text)] font-mono">
                    PCIe x{primaryGpu.pcie_link_width}/x{primaryGpu.pcie_max_link_width}
                  </span>
                ) : primaryGpu?.resizable_bar_enabled ? (
                  `ReBAR · ${primaryGpu.largest_bar_mb ?? 0} MB`
                ) : (
                  primaryGpu?.name ?? "PCIe"
                )
              }
              onClick={() => onNavigate("gpu")}
            />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.07, ease: APEX_EASE }}
            className="min-w-0"
          >
            <MetricTile
              label={t("Standby RAM", "Standby ОЗУ")}
              icon={<Activity className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />}
              meta={memory ? `${memory.memory_load_pct}%` : "PDH"}
              value={memory ? `${memory.standby_total_mb} ${t("MB", "МБ")}` : "—"}
              barPct={memory?.memory_load_pct ?? 0}
              barTone={(memory?.memory_load_pct ?? 0) > 85 ? "warn" : "ok"}
              sparkline={memoryHistory.map((m) => m.standby_total_mb)}
              sparkMax={memory?.total_mb}
              sublabel={
                memory
                  ? t(`Free ${memory.free_mb} MB`, `Свободно ${memory.free_mb} МБ`)
                  : "Memory"
              }
              onClick={() => onNavigate("memory")}
            />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.105, ease: APEX_EASE }}
            className="min-w-0"
          >
            <MetricTile
              label={t("Kernel Timer", "Таймер ядра")}
              icon={<Clock className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />}
              meta="NT API"
              value={timer ? `${timer.current_ms.toFixed(3)} ${t("ms", "мс")}` : "—"}
              barPct={
                timer
                  ? Math.max(8, Math.min(100, Math.round((1 - Math.min(timer.current_ms, 15.625) / 15.625) * 100)))
                  : 0
              }
              barTone={timer && timer.current_ms <= 1.05 ? "ok" : "info"}
              sublabel={
                timer
                  ? t(
                      `Min: ${timer.max_ms.toFixed(3)} ms`,
                      `Предел: ${timer.max_ms.toFixed(3)} мс`
                    )
                  : "NtSetTimerResolution"
              }
              onClick={() => onNavigate("memory")}
            />
          </motion.div>
        </div>
      </div>

      {/* Hardware Summary & Quick Diagnostics Dock */}
      <div className="apex-surface rounded-[10px] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs min-w-0">
        <span className="font-mono text-[11px] text-[var(--fg-muted)] truncate min-w-0 max-w-full md:max-w-md">
          {topology?.brand_name ?? "CPU"} · {primaryGpu?.name ?? "GPU"} ·{" "}
          {memory ? `${Math.round(memory.total_mb / 1024)} GB RAM` : "RAM"}
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant={unhandledWarnConflicts.length > 0 ? "warn" : "secondary"}
            size="xs"
            onClick={() => void openRadar()}
          >
            <Radar
              className={`h-3.5 w-3.5 ${
                unhandledWarnConflicts.length === 0 && handledConflictsCount > 0
                  ? "text-[var(--status-ok-text)]"
                  : ""
              }`}
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <span>
              {t("BG Radar", "Фон-радар")}
              {unhandledWarnConflicts.length > 0
                ? ` (${unhandledWarnConflicts.length})`
                : handledConflictsCount > 0
                  ? " ✓"
                  : ""}
            </span>
          </Button>

          {onOpenFrametimeAnalyzer && (
            <Button variant="secondary" size="xs" onClick={onOpenFrametimeAnalyzer}>
              <Activity className="h-3.5 w-3.5 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
              <span>Frame-Time A/B</span>
            </Button>
          )}

          <Button variant="secondary" size="xs" onClick={() => setHistoryOpen(true)}>
            <History className="h-3.5 w-3.5 text-[var(--fg-muted)]" strokeWidth={1.65} aria-hidden="true" />
            <span>
              {t("Sessions", "Сессии")}
              {sessionHistory.length > 0 ? ` (${sessionHistory.length})` : ""}
            </span>
          </Button>

          <Button
            variant={auditHasWarn ? "warn" : "secondary"}
            size="xs"
            onClick={() => {
              setAuditOpen(true);
              void onRefreshAudit();
            }}
          >
            {auditHasWarn ? (
              <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
            )}
            <span>
              {t("Audit", "Аудит")} {systemAudit ? `${systemAudit.passed}/${systemAudit.total}` : "—"}
            </span>
          </Button>

          <Button variant="secondary" size="xs" onClick={() => void handleStartBenchmark()}>
            <Gauge className="h-3.5 w-3.5 text-[var(--fg-muted)]" strokeWidth={1.65} aria-hidden="true" />
            <span>{t("Latency Test", "Тест задержки")}</span>
          </Button>
        </div>
      </div>

      {/* System Readiness Audit Modal */}
      <AnimatedModal
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        maxWidthClass="max-w-xl"
        ariaLabel={t("Windows Gaming Configuration Audit", "Проверка конфигурации Windows")}
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
            <div className="min-w-0">
              <div className="apex-micro-badge text-[var(--accent-text)]">
                {t("SYSTEM READINESS CHECK", "АУДИТ ГОТОВНОСТИ СИСТЕМЫ")}
              </div>
              <h2 className="apex-card-title text-base text-[var(--fg-primary)] mt-1">
                {t("Windows Gaming Configuration Audit", "Проверка конфигурации Windows")}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {fixableWarnCount > 0 && (
                <Button
                  variant="primary"
                  size="xs"
                  disabled={fixingAll || fixingId !== null}
                  onClick={() => void handleFixAllWarnings()}
                >
                  <Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  <span>
                    {fixingAll
                      ? t("Fixing…", "Исправл…")
                      : t(`Fix All (${fixableWarnCount})`, `Исправить все (${fixableWarnCount})`)}
                  </span>
                </Button>
              )}
              <Button variant="secondary" size="xs" onClick={() => void onRefreshAudit()}>
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Refresh", "Обновить")}</span>
              </Button>
              <IconButton
                variant="ghost"
                size="xs"
                onClick={() => setAuditOpen(false)}
                aria-label={t("Close", "Закрыть")}
              >
                <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              </IconButton>
            </div>
          </div>

          <div className="space-y-2 max-h-80 overflow-y-auto overscroll-contain pr-1">
            {allAuditItems.length === 0 ? (
              <EmptyState
                title={
                  systemAudit === null
                    ? t("Running system readiness checks…", "Выполняется аудит системы…")
                    : t("No audit checks available.", "Нет доступных проверок аудита.")
                }
              />
            ) : (
              allAuditItems.map((item) => (
                <Card.Inset
                  key={item.id}
                  className="p-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {item.status === "ok" ? (
                      <CheckCircle2
                        className="h-4 w-4 text-[var(--status-ok-text)] shrink-0 mt-0.5"
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                    ) : item.status === "warn" ? (
                      <AlertTriangle
                        className="h-4 w-4 text-[var(--status-warn-text)] shrink-0 mt-0.5"
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                    ) : (
                      <Info
                        className="h-4 w-4 text-[var(--series-blue-text)] shrink-0 mt-0.5"
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--fg-primary)] break-words">
                        {isEn ? item.title_en : item.title_ru}
                      </div>
                      <div className="text-[11.5px] text-[var(--fg-secondary)] mt-0.5 break-words">
                        {isEn ? item.detail_en : item.detail_ru}
                      </div>
                    </div>
                  </div>

                  {item.fix_action && (
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={fixingAll || fixingId !== null}
                      onClick={() =>
                        void handleAuditFix(item.id, item.fix_action!, item.fix_target)
                      }
                      className="shrink-0"
                    >
                      <Wrench className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                      <span>
                        {fixingId === item.id ? t("Fixing…", "Примен…") : t("Fix", "Исправить")}
                      </span>
                    </Button>
                  )}
                </Card.Inset>
              ))
            )}
          </div>
        </div>
      </AnimatedModal>

      {/* Built-in 2s Scheduler Latency Benchmark Modal */}
      <AnimatedModal
        open={benchOpen}
        onClose={() => setBenchOpen(false)}
        maxWidthClass="max-w-lg"
        ariaLabel={t("Sleep(1) Wakeup Latency & Jitter", "Задержка пробуждения Sleep(1) и джиттер")}
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
            <div>
              <div className="apex-micro-badge text-[var(--accent-text)]">
                {t("LIVE SCHEDULER BENCHMARK", "ЖИВОЙ ЗАМЕР ПЛАНИРОВЩИКА")}
              </div>
              <h2 className="apex-card-title text-base text-[var(--fg-primary)] mt-1">
                {t("Sleep(1) Wakeup Latency & Jitter", "Задержка пробуждения Sleep(1) и джиттер")}
              </h2>
            </div>
            <IconButton
              variant="ghost"
              size="xs"
              onClick={() => setBenchOpen(false)}
              aria-label={t("Close", "Закрыть")}
            >
              <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
            </IconButton>
          </div>

          {benchRunning ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-center">
              <RefreshCw
                className="h-6 w-6 text-[var(--accent-text)] animate-spin"
                strokeWidth={1.65}
                aria-hidden="true"
              />
              <div className="text-xs text-[var(--fg-secondary)]">
                {t(
                  "Measuring baseline vs 0.500 ms NTAPI scheduler quantum (~2s)…",
                  "Измеряем задержку планировщика Windows до и с 0.500 мс NTAPI (~2 сек)…"
                )}
              </div>
            </div>
          ) : benchError ? (
            <div className="rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] p-3 text-xs text-[var(--status-err-text)]">
              {benchError}
            </div>
          ) : benchReport ? (
            <div className="space-y-3">
              {benchReport.p99_speedup_x !== null && (
                <div className="rounded-lg border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs text-[var(--status-ok-text)] font-medium">
                    {benchReport.boosted_pass
                      ? t(
                          "Measured P99 wakeup speedup with ApexCore Boost:",
                          "Замеренное ускорение P99 с ApexCore Boost:"
                        )
                      : t(
                          "Measured P99 speedup vs OS default (15.625 ms):",
                          "Ускорение P99 относительно стока ОС:"
                        )}
                  </span>
                  <span className="font-mono text-base font-bold tabular-nums text-[var(--status-ok-text)]">
                    {benchReport.p99_speedup_x.toFixed(2)}x
                  </span>
                </div>
              )}

              <div className={`grid gap-3 ${benchReport.boosted_pass ? "grid-cols-2" : "grid-cols-1"}`}>
                <Card.Inset className="p-3 space-y-1.5 font-mono text-xs tabular-nums">
                  <div className="text-[11px] font-sans font-semibold text-[var(--fg-secondary)]">
                    {benchReport.boosted_pass
                      ? t("Current OS Baseline", "Текущее состояние ОС")
                      : t("Active Measurement", "Активный замер")}
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--fg-muted)]">Timer:</span>
                    <span className="text-[var(--fg-primary)]">{benchReport.current_pass.timer_ms.toFixed(3)} ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--fg-muted)]">Avg:</span>
                    <span className="text-[var(--fg-primary)]">{benchReport.current_pass.avg_ms.toFixed(3)} ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--fg-muted)]">P99:</span>
                    <span className="text-[var(--fg-primary)] font-semibold">{benchReport.current_pass.p99_ms.toFixed(3)} ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--fg-muted)]">Jitter:</span>
                    <span className="text-[var(--fg-secondary)]">{benchReport.current_pass.jitter_ms.toFixed(3)} ms</span>
                  </div>
                </Card.Inset>

                {benchReport.boosted_pass && (
                  <div className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3 space-y-1.5 font-mono text-xs tabular-nums">
                    <div className="text-[11px] font-sans font-semibold text-[var(--accent-text)]">
                      ApexCore (0.500 ms NTAPI)
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--fg-secondary)]">Timer:</span>
                      <span className="text-[var(--accent-text)]">{benchReport.boosted_pass.timer_ms.toFixed(3)} ms</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--fg-secondary)]">Avg:</span>
                      <span className="text-[var(--fg-primary)]">{benchReport.boosted_pass.avg_ms.toFixed(3)} ms</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--fg-secondary)]">P99:</span>
                      <span className="text-[var(--accent-text)] font-semibold">{benchReport.boosted_pass.p99_ms.toFixed(3)} ms</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--fg-secondary)]">Jitter:</span>
                      <span className="text-[var(--fg-primary)]">{benchReport.boosted_pass.jitter_ms.toFixed(3)} ms</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-2.5 border-t border-[var(--border-subtle)] text-[11px] text-[var(--fg-muted)]">
                <span>
                  {t(
                    `Completed in ${benchReport.elapsed_ms} ms (timer handle released)`,
                    `Завершено за ${benchReport.elapsed_ms} мс (дескриптор таймера освобождён)`
                  )}
                </span>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={benchRunning}
                  onClick={() => void handleStartBenchmark()}
                >
                  <RefreshCw className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                  <span>{t("Run Again", "Повторить")}</span>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </AnimatedModal>

      {/* Persisted Session History Modal */}
      <AnimatedModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        maxWidthClass="max-w-xl"
        ariaLabel={t("Past Boost Sessions", "Последние сессии Boost")}
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
            <div>
              <div className="apex-micro-badge text-[var(--accent-text)]">
                {t("SESSION TELEMETRY LOG", "ИСТОРИЯ ИГРОВЫХ СЕССИЙ")}
              </div>
              <h2 className="apex-card-title text-base text-[var(--fg-primary)] mt-1">
                {t("Past Boost Sessions", "Последние сессии Boost")}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {onOpenFrametimeAnalyzer && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    setHistoryOpen(false);
                    onOpenFrametimeAnalyzer();
                  }}
                >
                  <Activity className="h-3 w-3 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
                  <span>Frame-Time A/B</span>
                </Button>
              )}
              {sessionHistory.length > 0 && (
                <>
                  <Button variant="secondary" size="xs" onClick={() => void handleExportSessionsCsv()}>
                    <Download className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                    <span>{t("Export CSV", "CSV")}</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setCompareIds([]);
                      void onClearSessionHistory();
                    }}
                  >
                    <Trash2 className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                    <span>{t("Clear", "Очистить")}</span>
                  </Button>
                </>
              )}
              <IconButton
                variant="ghost"
                size="xs"
                onClick={() => setHistoryOpen(false)}
                aria-label={t("Close", "Закрыть")}
              >
                <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              </IconButton>
            </div>
          </div>

          {sessionExportError && (
            <div className="rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-text)] flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">{sessionExportError}</span>
              <button
                type="button"
                onClick={() => setSessionExportError(null)}
                className="underline text-[11px] shrink-0"
              >
                {t("Hide", "Скрыть")}
              </button>
            </div>
          )}

          {sessionHistory.length === 0 ? (
            <EmptyState
              icon={<History className="h-5 w-5" strokeWidth={1.65} aria-hidden="true" />}
              title={t(
                "No completed Live Boost sessions recorded yet.",
                "Завершённых Live-сессий Boost пока нет."
              )}
            />
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <Card.Inset className="px-3 py-2">
                  <div className="text-[10.5px] text-[var(--fg-muted)]">{t("Sessions", "Сессий")}</div>
                  <div className="font-mono font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                    {sessionHistory.length}
                  </div>
                </Card.Inset>
                <Card.Inset className="px-3 py-2">
                  <div className="text-[10.5px] text-[var(--fg-muted)]">{t("Total Time", "Время")}</div>
                  <div className="font-mono font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                    {formatDurationMMSS(sessionTotals.duration)}
                  </div>
                </Card.Inset>
                <Card.Inset className="px-3 py-2">
                  <div className="text-[10.5px] text-[var(--fg-muted)]">{t("Reclaimed RAM", "Очищено RAM")}</div>
                  <div className="font-mono font-semibold text-[var(--accent-text)] mt-0.5 tabular-nums">
                    {sessionTotals.reclaimed} {t("MB", "МБ")}
                  </div>
                </Card.Inset>
                <Card.Inset className="px-3 py-2">
                  <div className="text-[10.5px] text-[var(--fg-muted)]">{t("Avg DPC", "Средний DPC")}</div>
                  <div className="font-mono font-semibold text-[var(--series-blue-text)] mt-0.5 tabular-nums">
                    {avgSessionDpc.toFixed(2)}%
                  </div>
                </Card.Inset>
              </div>

              {comparedSessions.length === 2 &&
                (() => {
                  const [a, b] = comparedSessions;
                  const durDelta = b.duration_secs - a.duration_secs;
                  const avgDpcDelta = b.avg_dpc_pct - a.avg_dpc_pct;
                  const peakDpcDelta = b.peak_dpc_pct - a.peak_dpc_pct;
                  const ramDelta = b.standby_reclaimed_mb - a.standby_reclaimed_mb;
                  const fmtSigned = (n: number, suffix: string, digits = 2) =>
                    `${n > 0 ? "+" : ""}${n.toFixed(digits)}${suffix}`;
                  return (
                    <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--accent-text)]">
                          {t("A/B Session Compare", "Сравнение сессий A/B")}
                        </span>
                        <button
                          type="button"
                          onClick={() => setCompareIds([])}
                          className="text-[11px] text-[var(--fg-secondary)] hover:text-[var(--fg-primary)] underline"
                        >
                          {t("Reset", "Сбросить")}
                        </button>
                      </div>
                      <div className="text-[11px] font-mono text-[var(--fg-secondary)] truncate">
                        A: {a.games_boosted[0] ?? a.started_at} · B: {b.games_boosted[0] ?? b.started_at}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] tabular-nums">
                        <Card.Inset className="px-2 py-1.5">
                          <div className="text-[10px] font-sans text-[var(--fg-muted)]">{t("Duration Δ", "Время Δ")}</div>
                          <div className="text-[var(--fg-primary)]">
                            {durDelta >= 0 ? "+" : "-"}
                            {formatDurationMMSS(Math.abs(durDelta))}
                          </div>
                        </Card.Inset>
                        <Card.Inset className="px-2 py-1.5">
                          <div className="text-[10px] font-sans text-[var(--fg-muted)]">Avg DPC Δ</div>
                          <div className={avgDpcDelta <= 0 ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"}>
                            {fmtSigned(avgDpcDelta, "%")}
                          </div>
                        </Card.Inset>
                        <Card.Inset className="px-2 py-1.5">
                          <div className="text-[10px] font-sans text-[var(--fg-muted)]">Peak DPC Δ</div>
                          <div className={peakDpcDelta <= 0 ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"}>
                            {fmtSigned(peakDpcDelta, "%")}
                          </div>
                        </Card.Inset>
                        <Card.Inset className="px-2 py-1.5">
                          <div className="text-[10px] font-sans text-[var(--fg-muted)]">Standby Δ</div>
                          <div className={ramDelta >= 0 ? "text-[var(--status-ok-text)]" : "text-[var(--fg-secondary)]"}>
                            {ramDelta >= 0 ? "+" : ""}
                            {ramDelta} {t("MB", "МБ")}
                          </div>
                        </Card.Inset>
                      </div>

                      {((a.dpc_samples?.length ?? 0) >= 2 || (b.dpc_samples?.length ?? 0) >= 2) &&
                        (() => {
                          const sA = a.dpc_samples ?? [];
                          const sB = b.dpc_samples ?? [];
                          const peak = Math.max(0.5, ...sA, ...sB);
                          const toPts = (arr: number[]) =>
                            arr
                              .map((v, i) => {
                                const x = (i / Math.max(1, arr.length - 1)) * 420;
                                const y = 46 - Math.min(1, v / peak) * 40;
                                return `${x.toFixed(1)},${y.toFixed(1)}`;
                              })
                              .join(" ");
                          return (
                            <Card.Inset className="px-2.5 py-2 space-y-1">
                              <div className="flex items-center justify-between text-[10.5px] font-mono text-[var(--fg-secondary)]">
                                <span>{t("Overlaid DPC % Curve", "Наложенный график DPC %")}</span>
                                <div className="flex items-center gap-2.5">
                                  {sA.length >= 2 && (
                                    <span className="inline-flex items-center gap-1 text-[var(--series-blue-text)]">
                                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--series-blue)]" />A
                                    </span>
                                  )}
                                  {sB.length >= 2 && (
                                    <span className="inline-flex items-center gap-1 text-[var(--accent-text)]">
                                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />B
                                    </span>
                                  )}
                                </div>
                              </div>
                              <svg viewBox="0 0 420 50" className="w-full h-14 overflow-visible" aria-hidden="true">
                                {sA.length >= 2 && (
                                  <polyline
                                    fill="none"
                                    stroke="var(--series-blue)"
                                    strokeWidth="1.5"
                                    strokeLinejoin="round"
                                    points={toPts(sA)}
                                  />
                                )}
                                {sB.length >= 2 && (
                                  <polyline
                                    fill="none"
                                    stroke="var(--accent)"
                                    strokeWidth="1.7"
                                    strokeLinejoin="round"
                                    points={toPts(sB)}
                                  />
                                )}
                              </svg>
                            </Card.Inset>
                          );
                        })()}
                    </div>
                  );
                })()}

              {sessionHistory.length >= 2 && comparedSessions.length < 2 && (
                <div className="text-[11px] text-[var(--fg-muted)]">
                  {t(
                    "Select any 2 sessions below to compare A/B deltas.",
                    "Выберите любые 2 сессии ниже для сравнения дельт A/B."
                  )}
                </div>
              )}

              <div className="max-h-72 overflow-y-auto overscroll-contain space-y-2 pr-1">
                {sessionHistory.map((s) => {
                  const selectedIdx = compareIds.indexOf(s.id);
                  const isSelected = selectedIdx !== -1;
                  return (
                    <div
                      key={s.id}
                      className={`rounded-lg border px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs min-w-0 ${
                        isSelected
                          ? "border-[var(--accent-border)] bg-[var(--accent-soft)]"
                          : "border-[var(--border-default)] bg-[var(--bg-inset)]"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1 max-w-full">
                        {sessionHistory.length >= 2 && (
                          <button
                            type="button"
                            onClick={() => toggleCompareSession(s.id)}
                            aria-label={t("Select for A/B compare", "Выбрать для сравнения A/B")}
                            className={`h-5 w-5 rounded border text-[10px] font-mono font-bold shrink-0 flex items-center justify-center ${
                              isSelected
                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--fg-on-accent)]"
                                : "border-[var(--border-strong)] bg-[var(--bg-control)] text-[var(--fg-muted)] hover:border-[var(--accent)]"
                            }`}
                          >
                            {isSelected ? (selectedIdx === 0 ? "A" : "B") : ""}
                          </button>
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--fg-primary)] truncate">
                            {s.games_boosted.length > 0
                              ? s.games_boosted.join(", ")
                              : t("Desktop Boost Session", "Сессия Boost")}
                          </div>
                          <div className="font-mono text-[10.5px] text-[var(--fg-muted)]">
                            {s.started_at} → {s.ended_at} · {s.profile}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-[var(--fg-secondary)] shrink-0 flex-wrap">
                        <span>{formatDurationMMSS(s.duration_secs)}</span>
                        <span>
                          DPC {s.avg_dpc_pct.toFixed(2)}% / {s.peak_dpc_pct.toFixed(2)}%
                        </span>
                        {s.stutter_summary && (
                          <span className="text-[var(--series-blue-text)]">
                            1%L {s.stutter_summary.low_1_fps.toFixed(0)} · {s.stutter_summary.stutter_count}{" "}
                            {t("stut", "фриз")}
                          </span>
                        )}
                        <span className="text-[var(--status-ok-text)]">
                          +{s.standby_reclaimed_mb} {t("MB", "МБ")}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </AnimatedModal>

      {/* Noisy Background Culprit Radar Modal */}
      <AnimatedModal
        open={radarOpen}
        onClose={() => setRadarOpen(false)}
        maxWidthClass="max-w-lg"
        ariaLabel={t("Heaviest Background Processes", "Самые тяжёлые фоновые процессы")}
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
            <div>
              <div className="apex-micro-badge text-[var(--accent-text)]">
                {t("BACKGROUND CULPRIT RADAR", "РАДАР ФОНОВОЙ НАГРУЗКИ")}
              </div>
              <h2 className="apex-card-title text-base text-[var(--fg-primary)] mt-1">
                {t("Heaviest Background Processes", "Самые тяжёлые фоновые процессы")}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Button variant="secondary" size="xs" onClick={() => void refreshRadar(false)}>
                <RefreshCw
                  className={`h-3 w-3 ${radarLoading ? "animate-spin" : ""}`}
                  strokeWidth={1.65}
                  aria-hidden="true"
                />
                <span>{t("Refresh", "Обновить")}</span>
              </Button>
              <IconButton
                variant="ghost"
                size="xs"
                onClick={() => setRadarOpen(false)}
                aria-label={t("Close", "Закрыть")}
              >
                <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              </IconButton>
            </div>
          </div>

          {radarFeedback && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                radarFeedback.tone === "emerald"
                  ? "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-text)]"
                  : radarFeedback.tone === "amber"
                    ? "border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn-text)]"
                    : "border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-text)]"
              }`}
            >
              <span className="min-w-0 leading-snug">{radarFeedback.text}</span>
              <IconButton
                variant="ghost"
                size="xs"
                aria-label={t("Dismiss message", "Скрыть сообщение")}
                onClick={() => setRadarFeedback(null)}
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              </IconButton>
            </div>
          )}

          {conflicts.length > 0 && (
            <div className="space-y-2 pb-2 border-b border-[var(--border-subtle)]">
              <div className="flex items-center justify-between gap-2">
                <div
                  className={`apex-micro-badge flex items-center gap-1.5 ${
                    unhandledWarnConflicts.length > 0
                      ? "text-[var(--status-warn-text)]"
                      : "text-[var(--status-ok-text)]"
                  }`}
                >
                  {unhandledWarnConflicts.length > 0 ? (
                    <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  )}
                  <span>
                    {unhandledWarnConflicts.length > 0
                      ? t(
                          `Overlay / RGB Conflicts (${unhandledWarnConflicts.length} active)`,
                          `Конфликты оверлеев / RGB (активных: ${unhandledWarnConflicts.length})`
                        )
                      : t(
                          `Overlay / RGB Conflicts — All Handled (${conflicts.length})`,
                          `Конфликты оверлеев / RGB — все обработаны (${conflicts.length})`
                        )}
                  </span>
                </div>

                {unhandledWarnConflicts.length > 0 && (
                  <Button
                    variant="primary"
                    size="xs"
                    disabled={radarBusyPid !== null}
                    onClick={() => void handleOffloadAllConflicts()}
                  >
                    <Sparkles className="h-3 w-3" strokeWidth={1.7} aria-hidden="true" />
                    <span>{t("Offload All", "Разгрузить все")}</span>
                  </Button>
                )}
              </div>

              <div className="space-y-2 max-h-52 overflow-y-auto overscroll-contain pr-1">
                {conflicts.map((c) => {
                  const isOffloaded = Boolean(
                    c.is_offloaded || noisyProcs.some((p) => p.pid === c.pid && p.is_offloaded)
                  );
                  const isExcluded = exclusionSet.has(c.exe_name.toLowerCase());
                  const isProcBusy = radarBusyPid === c.pid;
                  return (
                    <Card.Inset
                      key={`${c.product_name}-${c.pid}`}
                      className="px-3 py-2 text-xs flex flex-col sm:flex-row sm:items-start justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-[var(--fg-primary)] break-words">{c.product_name}</span>
                          <span className="font-mono text-[10.5px] text-[var(--fg-muted)] break-all">
                            {c.exe_name} · PID {c.pid}
                          </span>
                          {isOffloaded ? (
                            <Badge tone="ok" mono>
                              EcoQoS
                            </Badge>
                          ) : isExcluded ? (
                            <Badge tone="ok" mono>
                              {t("Protected", "Защищено")}
                            </Badge>
                          ) : (
                            <Badge tone={c.severity === "warn" ? "warn" : "info"} mono>
                              {c.severity}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11.5px] text-[var(--fg-secondary)]">
                          {isEn ? c.reason_en : c.reason_ru}
                        </div>
                        <div className="text-[11px] text-[var(--fg-muted)]">
                          {isEn ? c.advice_en : c.advice_ru}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                        <Button
                          variant={isExcluded ? "success" : "secondary"}
                          size="xs"
                          disabled={radarBusyPid !== null}
                          onClick={() => void handleRadarProtect(c.pid, c.exe_name, isExcluded)}
                        >
                          {isExcluded ? t("Protected", "Защищено") : t("Protect", "Защитить")}
                        </Button>
                        <OffloadActionButtons
                          isOffloaded={isOffloaded}
                          isBusy={isProcBusy || radarBusyPid !== null}
                          canRestore={Boolean(onRestoreProcess)}
                          onOffload={() => void handleRadarOffload(c.pid, c.exe_name)}
                          onRestore={() => void handleRadarRestore(c.pid, c.exe_name)}
                          t={t}
                        />
                      </div>
                    </Card.Inset>
                  );
                })}
              </div>
            </div>
          )}

          {radarLoading && noisyProcs.length === 0 ? (
            <EmptyState title={t("Scanning active processes…", "Сканирование процессов…")} />
          ) : noisyProcs.length === 0 ? (
            <EmptyState
              title={t("No heavy background apps detected.", "Тяжёлых фоновых процессов не обнаружено.")}
            />
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto overscroll-contain pr-1">
              {noisyProcs.map((proc) => {
                const isProcBusy = radarBusyPid === proc.pid;
                return (
                  <Card.Inset
                    key={proc.pid}
                    className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-mono font-semibold text-[var(--fg-primary)] truncate" title={proc.name}>
                        {proc.name}{" "}
                        <span className="text-[var(--fg-muted)] font-normal">PID {proc.pid}</span>
                      </div>
                      <div className="font-mono text-[10.5px] tabular-nums text-[var(--fg-secondary)]">
                        {proc.memory_mb.toFixed(0)} {t("MB", "МБ")} · {proc.thread_count}T ·{" "}
                        {proc.priority_label}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                      <Button
                        variant={proc.is_excluded ? "success" : "secondary"}
                        size="xs"
                        disabled={radarBusyPid !== null}
                        onClick={() => void handleRadarProtect(proc.pid, proc.name, proc.is_excluded)}
                      >
                        {proc.is_excluded ? t("Protected", "Защищено") : t("Protect", "Защитить")}
                      </Button>
                      <OffloadActionButtons
                        isOffloaded={proc.is_offloaded}
                        isBusy={isProcBusy || radarBusyPid !== null}
                        canRestore={Boolean(onRestoreProcess)}
                        onOffload={() => void handleRadarOffload(proc.pid, proc.name)}
                        onRestore={() => void handleRadarRestore(proc.pid, proc.name)}
                        t={t}
                      />
                    </div>
                  </Card.Inset>
                );
              })}
            </div>
          )}
        </div>
      </AnimatedModal>
    </div>
  );
}
