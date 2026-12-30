import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  BellOff,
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
import { APEX_EASE, APEX_SPRING, AnimatedModal } from "../components/UiMotion";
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
  pciDevices: PciDeviceInfo[];
  memory: MemorySnapshot | null;
  timer: TimerResolutionInfo | null;
  settings: AppSettings | null;
  gamingModeActive: boolean;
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
    en: "Analyzing CPPC2 & physical cores...",
    ru: "Анализ CPPC2 / физических ядер...",
  },
  {
    en: "Configuring NTAPI timer & power plan...",
    ru: "Настройка кванта NTAPI и питания...",
  },
  {
    en: "Auto-detecting games & guarding Standby RAM...",
    ru: "Авто-поиск игр и защита Standby RAM...",
  },
];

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
        <span className="px-2 py-1 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 text-[11px] font-mono">
          EcoQoS ✓
        </span>
        {canRestore && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onRestore}
            className="rounded border border-white/15 bg-zinc-900 px-2 py-1 text-[10.5px] font-medium text-zinc-300 hover:border-amber-500/40 hover:text-amber-200 disabled:opacity-50"
          >
            {isBusy ? "..." : t("Restore", "Сбросить")}
          </button>
        )}
      </>
    );
  }
  return (
    <button
      type="button"
      disabled={isBusy}
      onClick={onOffload}
      className="shrink-0 rounded border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 text-[11px] font-medium text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
    >
      {isBusy
        ? t("Applying...", "Применение...")
        : t("Offload / EcoQoS", "На хвост / EcoQoS")}
    </button>
  );
}

export function DashboardPage({
  topology,
  cpuUsage,
  pciDevices,
  memory,
  timer,
  settings,
  gamingModeActive,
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
  onToggleSilentMode,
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
  const [pulseKey, setPulseKey] = useState(0);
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
    if (openRadarSignal && openRadarSignal > 0) {
      onConsumeRadarSignal?.();
      void openRadar();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRadarSignal, onConsumeRadarSignal]);

  async function refreshRadar(silent = false) {
    if (!silent) {
      setRadarLoading(true);
    }
    try {
      const list = await onLoadNoisyProcesses();
      setNoisyProcs(list);
    } finally {
      if (!silent) {
        setRadarLoading(false);
      }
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
          ? t(
              `Removed ${exeName} from offload exclusions`,
              `${exeName} удалён из исключений разгрузки`
            )
          : t(
              `Protected ${exeName} from automatic offload`,
              `${exeName} защищён от автоматической разгрузки`
            ),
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
      ? t("1-Click Boost", "Запуск в 1 клик")
      : settings?.global_hotkey || "Ctrl+Shift+B";

  useEffect(() => {
    if (optimizingPhase === null) return;
    if (optimizingPhase >= PIPELINE_STAGES.length) {
      setOptimizingPhase(null);
      return;
    }
    const t = window.setTimeout(() => {
      setOptimizingPhase((prev) => (prev !== null ? prev + 1 : null));
    }, 220);
    return () => window.clearTimeout(t);
  }, [optimizingPhase]);

  async function handleHeroClick() {
    if (togglingBoost) return;
    setTogglingBoost(true);
    try {
      if (!gamingModeActive) {
        setOptimizingPhase(0);
        setPulseKey((k) => k + 1);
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

  const isBusy = togglingBoost || (optimizingPhase !== null && optimizingPhase < PIPELINE_STAGES.length);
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
  const auditHasWarn = Boolean(systemAudit?.items.some((item) => item.status === "warn"));
  const fixableWarnCount = (systemAudit?.items ?? []).filter(
    (item) => item.status === "warn" && Boolean(item.fix_action)
  ).length;
  const sessionTotals = sessionHistory.reduce(
    (acc, s) => {
      acc.duration += s.duration_secs;
      acc.reclaimed += s.standby_reclaimed_mb;
      acc.dpcSum += s.avg_dpc_pct;
      return acc;
    },
    { duration: 0, reclaimed: 0, dpcSum: 0 }
  );
  const avgSessionDpc = sessionHistory.length > 0 ? sessionTotals.dpcSum / sessionHistory.length : 0;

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
    try {
      await api.saveTextFile(
        t("Export Session History CSV", "Экспорт истории сессий CSV"),
        "apexcore-sessions.csv",
        "CSV File",
        "csv",
        csv
      );
    } catch {
      // ignore save dialog errors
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
    <div className="min-h-full min-w-0 flex flex-col justify-between gap-4 py-1">
      {/* Config Drift Guardian Banner */}
      <AnimatePresence>
        {configDrift.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="rounded-xl border border-amber-500/40 bg-amber-500/[0.08] px-4 py-2.5 text-xs space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="font-semibold text-amber-200">
                    {t(
                      `Config Drift Guardian: ${configDrift.length} tweak(s) reset by Windows/driver update`,
                      `Защита конфигурации: сброшено твиков — ${configDrift.length} (обновление ОС/драйвера)`
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-amber-200/80 truncate mt-0.5">
                    {configDrift
                      .slice(0, 3)
                      .map((d) => (isEn ? d.label_en : d.label_ru))
                      .join(" · ")}
                    {configDrift.length > 3 ? ` +${configDrift.length - 3}` : ""}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setDriftExpanded((v) => !v)}
                  className="rounded-lg border border-amber-500/35 bg-black/20 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/15"
                >
                  {driftExpanded ? t("Hide Details", "Скрыть детали") : t("Details", "Детали")}
                </button>
                {onReapplyDrift && (
                  <button
                    type="button"
                    disabled={driftBusy}
                    onClick={() => void handleReapplyDriftClick()}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-400/55 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
                  >
                    <RotateCcw className={`h-3 w-3 ${driftBusy ? "animate-spin" : ""}`} />
                    <span>{driftBusy ? t("Applying...", "Примен...") : t("Re-apply All", "Вернуть все")}</span>
                  </button>
                )}
                {onDismissDrift && (
                  <button
                    type="button"
                    disabled={driftBusy}
                    onClick={() => void handleDismissDriftClick()}
                    className="rounded-lg border border-white/15 bg-black/20 px-2 py-1 text-[11px] text-zinc-300 hover:text-white disabled:opacity-50"
                  >
                    {t("Dismiss", "Скрыть")}
                  </button>
                )}
              </div>
            </div>

            {driftExpanded && (
              <div className="pt-2 border-t border-amber-500/25 space-y-1.5">
                {configDrift.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-black/25 px-2.5 py-1.5 font-mono text-[11px]"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-sans font-semibold text-amber-100">
                        {isEn ? item.label_en : item.label_ru}
                      </span>
                      <span className="ml-2 text-zinc-400">
                        {item.expected_summary} → <span className="text-amber-300">{item.actual_summary}</span>
                      </span>
                    </div>
                    {onDismissDrift && (
                      <button
                        type="button"
                        disabled={driftBusy}
                        onClick={() => void handleDismissDriftClick(item.id)}
                        title={t("Dismiss this tweak", "Скрыть этот твик")}
                        className="rounded p-0.5 text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Hero Area — ambient glow clipped in inner layer so content never clips at 960x640 */}
      <div className="relative flex-1 min-w-0 rounded-2xl border border-white/[0.08] bg-[#0e1015] apex-dot-grid flex flex-col items-center justify-center p-4 lg:p-6">
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl flex items-center justify-center">
          <motion.div
            animate={{
              scale: [1, 1.08, 1],
              opacity: [0.22, 0.32, 0.22],
            }}
            transition={{ repeat: Infinity, duration: 4, ease: "easeInOut" }}
            className="h-80 w-80 rounded-full blur-[110px] transition-colors duration-500"
            style={{
              backgroundColor: isLiveActive
                ? "#10B981"
                : isSimulated
                  ? "#F59E0B"
                  : "#3B82F6",
            }}
          />
        </div>

        <div className="relative z-10 flex flex-col items-center text-center max-w-3xl w-full min-w-0">
          <div className="flex items-center gap-2 mb-3.5">
            <span
              className={`apex-micro-badge px-2.5 py-1 rounded-full border flex items-center gap-1.5 transition-colors duration-300 ${
                isLiveActive
                  ? "border-emerald-500/45 bg-emerald-500/12 text-emerald-300"
                  : isSimulated
                    ? "border-amber-500/45 bg-amber-500/12 text-amber-300"
                    : "border-blue-500/35 bg-blue-500/10 text-blue-300"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isLiveActive
                    ? "bg-emerald-400 animate-pulse"
                    : isSimulated
                      ? "bg-amber-400 animate-pulse"
                      : "bg-blue-400"
                }`}
              />
              {isLiveActive
                ? t("BOOST APPLIED · LIVE", "BOOST ПРИМЕНЁН · LIVE")
                : isSimulated
                  ? t("SIMULATION · DRY-RUN (NOT APPLIED)", "СИМУЛЯЦИЯ · DRY-RUN (НЕ ПРИМЕНЕНО)")
                  : t("READY TO OPTIMIZE", "ГОТОВ К ОПТИМИЗАЦИИ")}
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

          {/* Tactile Hero Button with Shockwave Ring */}
          <div className="relative flex items-center justify-center">
            <AnimatePresence>
              {pulseKey > 0 && isLiveActive && (
                <motion.span
                  key={pulseKey}
                  initial={{ scale: 0.96, opacity: 0.55 }}
                  animate={{ scale: 1.4, opacity: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.65, ease: APEX_EASE }}
                  className="pointer-events-none absolute h-44 w-44 rounded-full border-2 border-emerald-400/60"
                />
              )}
            </AnimatePresence>

            <motion.button
              type="button"
              disabled={togglingBoost}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.95 }}
              transition={APEX_SPRING}
              onClick={handleHeroClick}
              className={`group relative h-36 w-36 lg:h-44 lg:w-44 px-3 rounded-full border-2 flex flex-col items-center justify-center gap-1 transition-colors duration-300 disabled:opacity-80 ${
                isLiveActive
                  ? "border-emerald-400/75 bg-[#0d1c17] shadow-[0_0_55px_rgba(16,185,129,0.28)]"
                  : isSimulated
                    ? "border-amber-400/75 bg-[#1b150b] shadow-[0_0_45px_rgba(245,158,11,0.22)]"
                    : "border-blue-500/60 bg-[#101522] shadow-[0_0_55px_rgba(59,130,246,0.25)] hover:border-blue-400"
              }`}
            >
              {(gamingModeActive || isBusy) && (
                <motion.span
                  animate={{ rotate: 360 }}
                  transition={{ repeat: Infinity, duration: 8, ease: "linear" }}
                  className={`absolute -inset-2.5 rounded-full border border-dashed pointer-events-none ${
                    isLiveActive
                      ? "border-emerald-400/45"
                      : isSimulated
                        ? "border-amber-400/45"
                        : "border-blue-400/50"
                  }`}
                />
              )}

              <AnimatePresence mode="wait" initial={false}>
                {isLiveActive ? (
                  <motion.div
                    key="boost-on"
                    initial={{ scale: 0.75, opacity: 0, rotate: -15 }}
                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                    exit={{ scale: 0.75, opacity: 0, rotate: 15 }}
                    transition={APEX_SPRING}
                  >
                    <CheckCircle2 className="h-7 w-7 text-emerald-400" />
                  </motion.div>
                ) : isSimulated ? (
                  <motion.div
                    key="boost-sim"
                    initial={{ scale: 0.75, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.75, opacity: 0 }}
                    transition={APEX_SPRING}
                  >
                    <AlertTriangle className="h-7 w-7 text-amber-400" />
                  </motion.div>
                ) : (
                  <motion.div
                    key="boost-off"
                    initial={{ scale: 0.75, opacity: 0, rotate: 15 }}
                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                    exit={{ scale: 0.75, opacity: 0, rotate: -15 }}
                    transition={APEX_SPRING}
                  >
                    <Power className="h-7 w-7 text-blue-400 group-hover:text-blue-300 transition-colors" />
                  </motion.div>
                )}
              </AnimatePresence>

              <span className="apex-hero-title text-[14.5px] text-zinc-100">
                {isBusy
                  ? t("Starting...", "Запуск...")
                  : gamingModeActive
                    ? t("Disable", "Выключить")
                    : t("Optimize", "Оптимизировать")}
              </span>
              <span className="font-mono text-[10.5px] text-zinc-400">
                {isLiveActive
                  ? activeProfile === "laptop"
                    ? t("1.000 ms · Quiet", "1.000 мс · Тихий")
                    : t("0.500 ms · Max", "0.500 мс · Макс.")
                  : isSimulated
                    ? "Dry-Run"
                    : hotkeyLabel}
              </span>
            </motion.button>
          </div>

          {/* Staged Pipeline Feedback Line */}
          <div className="mt-3.5 min-h-5 flex items-center justify-center px-2">
            <AnimatePresence mode="wait" initial={false}>
              {isBusy && optimizingPhase !== null ? (
                <motion.span
                  key={`stage-${optimizingPhase}`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16, ease: APEX_EASE }}
                  className="font-mono text-xs text-blue-300"
                >
                  {t(PIPELINE_STAGES[optimizingPhase].en, PIPELINE_STAGES[optimizingPhase].ru)}
                </motion.span>
              ) : (
                <motion.span
                  key={isLiveActive ? "desc-live" : isSimulated ? "desc-sim" : "desc-off"}
                  initial={{ opacity: 0, y: 5 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  transition={{ duration: 0.18, ease: APEX_EASE }}
                  className={`text-xs ${isSimulated ? "text-amber-200/90" : "text-zinc-400"}`}
                >
                  {isLiveActive
                    ? t(
                        "Auto game detection & background offload are active — safe to minimize to tray (×)",
                        "Авто-детект игр и разгрузка фона активны — окно можно свернуть в трей (×)"
                      )
                    : isSimulated
                      ? t(
                          "Dry-Run mode is enabled: OS settings are unchanged. Click below to go Live.",
                          "Включён режим Dry-Run: настройки ОС не изменены. Нажмите кнопку ниже для Live."
                        )
                      : t(
                          "Automatically accelerates any game and offloads background apps to free threads",
                          "Автоматически ускоряет любую игру и уводит фоновые приложения на свободные потоки"
                        )}
                </motion.span>
              )}
            </AnimatePresence>
          </div>

          {/* Direct switch button when Boost was started in Dry-Run */}
          <AnimatePresence>
            {isSimulated && (
              <motion.button
                type="button"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96 }}
                onClick={onSwitchToLiveAndBoost}
                className="mt-2.5 inline-flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 shadow-[0_0_16px_rgba(16,185,129,0.2)]"
              >
                <Zap className="h-3.5 w-3.5" />
                <span>
                  {t(
                    "Switch to Live and apply optimization",
                    "Переключить в Live и применить ускорение"
                  )}
                </span>
              </motion.button>
            )}
          </AnimatePresence>

          {/* Live 4-Module Proof Strip */}
          <AnimatePresence>
            {gamingModeActive && boostReport && boostReport.steps.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.98 }}
                transition={{ duration: 0.2, ease: APEX_EASE }}
                className="mt-3.5 w-full grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-left"
              >
                {boostReport.steps.map((step) => (
                  <div
                    key={step.key}
                    className={`rounded-lg border px-3 py-2 flex items-start gap-2 ${
                      step.applied
                        ? "border-emerald-500/35 bg-emerald-500/[0.08]"
                        : "border-amber-500/35 bg-amber-500/[0.08]"
                    }`}
                  >
                    {step.applied ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-semibold text-zinc-100 truncate">
                          {step.label}
                        </span>
                        {step.needs_admin && (
                          <button
                            type="button"
                            onClick={onRequestElevation}
                            className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/30"
                          >
                            <ShieldAlert className="h-2.5 w-2.5" />
                            {t("Admin", "Админ")}
                          </button>
                        )}
                      </div>
                      <div
                        className={`font-mono text-[10px] truncate mt-0.5 ${
                          step.applied ? "text-emerald-300/90" : "text-amber-300/90"
                        }`}
                        title={step.detail}
                      >
                        {step.detail}
                      </div>
                    </div>
                  </div>
                ))}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Real-Time Detected Games, Offloaded Background & Session Stats Pills */}
          <AnimatePresence>
            {isLiveActive && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                className="mt-2.5 w-full max-w-full min-w-0 flex flex-wrap items-center justify-center gap-2 text-[11px]"
              >
                <span className="max-w-full min-w-0 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#101116] px-2.5 py-0.5 font-mono text-zinc-300">
                  <Clock className="h-3 w-3 text-zinc-400 shrink-0" />
                  <span className="truncate">
                    {t("Session", "Сессия")} {formatDurationMMSS(sessionElapsedSecs)} ·{" "}
                    {t("Games:", "Игр:")} {sessionStats?.games_boosted_count ?? 0} · Standby:{" "}
                    {sessionStats?.standby_reclaimed_mb ?? 0} {t("MB", "МБ")}
                  </span>
                </span>
                {boostReport?.active_game_profile && (
                  <span className="max-w-full min-w-0 inline-flex items-center gap-1.5 rounded-full border border-indigo-500/45 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-indigo-200">
                    <Zap className="h-3 w-3 text-indigo-400 shrink-0" />
                    <span className="truncate">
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
                  </span>
                )}
                {boostedGames.map((exe) => (
                  <span
                    key={exe}
                    className="max-w-full min-w-0 inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-emerald-200"
                  >
                    <Gamepad2 className="h-3 w-3 text-emerald-400 shrink-0" />
                    <span className="truncate">
                      {t("Game:", "Игра:")} {exe} ({topology?.has_vcache_ccd ? "X3D" : "Pure Phys"})
                    </span>
                  </span>
                ))}
                {protectedGames.map((exe) => (
                  <span
                    key={`ac-${exe}`}
                    className="max-w-full min-w-0 inline-flex items-center gap-1.5 rounded-full border border-violet-500/40 bg-violet-500/10 px-2.5 py-0.5 font-mono text-violet-200"
                    title={t(
                      "Anti-Cheat protected: ApexCore optimizes the OS environment without touching the game process",
                      "Защищено античитом: ApexCore оптимизирует окружение ОС, не трогая процесс игры"
                    )}
                  >
                    <Shield className="h-3 w-3 text-violet-400 shrink-0" />
                    <span className="truncate">
                      {exe} · {t("Anti-Cheat Safe", "Античит")}
                    </span>
                  </span>
                ))}
                {offloadedApps.length > 0 && (
                  <span className="max-w-full min-w-0 inline-flex items-center gap-1.5 rounded-full border border-blue-500/35 bg-blue-500/10 px-2.5 py-0.5 font-mono text-blue-200">
                    <Sparkles className="h-3 w-3 text-blue-400 shrink-0" />
                    <span className="truncate">
                      {t("Offloaded:", "Фон разгружен:")} {offloadedApps.slice(0, 3).join(", ")}
                      {offloadedApps.length > 3 ? ` +${offloadedApps.length - 3}` : ""}
                    </span>
                  </span>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Profile Switcher Row (Above Secondary Controls) */}
          <div className="mt-4 max-w-full flex items-center justify-center">
            <div className="max-w-full inline-flex flex-wrap items-center justify-center rounded-full border border-white/10 bg-[#101116] p-0.5 text-[11.5px]">
              {(
                [
                  { id: "esports", label: t("Desktop · 0.5 ms", "ПК · 0.5 мс"), icon: Monitor },
                  { id: "laptop", label: t("Laptop · 1.0 ms", "Ноутбук · 1.0 мс"), icon: Laptop },
                ] as const
              ).map((p) => {
                const Icon = p.icon;
                const active = activeProfile === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void onChangeProfile(p.id)}
                    className={`relative inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 transition-colors ${
                      active ? "text-zinc-100 font-semibold" : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="profile-pill"
                        transition={APEX_SPRING}
                        className="absolute inset-0 rounded-full bg-blue-500/20 border border-blue-500/45"
                      />
                    )}
                    <Icon className={`relative z-10 h-3 w-3 ${active ? "text-blue-300" : ""}`} />
                    <span className="relative z-10">{p.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Secondary Compact Controls */}
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">

            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={onToggleAutoBoost}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${
                settings?.auto_boost_enabled
                  ? "border-blue-500/45 bg-blue-500/15 text-blue-200 shadow-[0_0_16px_rgba(59,130,246,0.14)]"
                  : "border-white/10 bg-[#101116] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Bot className="h-3.5 w-3.5" />
              <span>{t("Autopilot", "Автопилот")}</span>
              <span className="inline-flex items-center gap-1 apex-micro-badge">
                <motion.span
                  animate={{ scale: settings?.auto_boost_enabled ? 1 : 0.75 }}
                  className={`h-1.5 w-1.5 rounded-full ${
                    settings?.auto_boost_enabled ? "bg-emerald-400" : "bg-zinc-600"
                  }`}
                />
                {settings?.auto_boost_enabled ? t("ON", "ВКЛ") : t("OFF", "ВЫКЛ")}
              </span>
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={onToggleSilentMode}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${
                settings?.silent_mode
                  ? "border-blue-500/45 bg-blue-500/15 text-blue-200 shadow-[0_0_16px_rgba(59,130,246,0.14)]"
                  : "border-white/10 bg-[#101116] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <BellOff className="h-3.5 w-3.5" />
              <span>{t("Silent", "Тихий")}</span>
              <span className="inline-flex items-center gap-1 apex-micro-badge">
                <motion.span
                  animate={{ scale: settings?.silent_mode ? 1 : 0.75 }}
                  className={`h-1.5 w-1.5 rounded-full ${
                    settings?.silent_mode ? "bg-blue-400" : "bg-zinc-600"
                  }`}
                />
                {settings?.silent_mode ? t("ON", "ВКЛ") : t("OFF", "ВЫКЛ")}
              </span>
            </motion.button>
          </div>
        </div>
      </div>

      {/* Dismissible Last Gaming Session Summary (shown after Boost ends) */}
      <AnimatePresence>
        {!gamingModeActive && lastSession && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
          >
            <div className="flex flex-wrap items-center gap-3 font-mono text-zinc-200">
              <span className="inline-flex items-center gap-1.5 font-sans font-semibold text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t("Last Boost Session", "Итоги последней сессии")}
              </span>
              <span>⏱ {formatDurationMMSS(lastSession.durationSecs)}</span>
              <span>
                🎮 {lastSession.gamesCount} {t("games", "игр")}
                {lastSession.gamesBoosted.length > 0
                  ? ` (${lastSession.gamesBoosted.slice(0, 2).join(", ")})`
                  : ""}
              </span>
              <span>
                ⚡ DPC {t("Avg", "Ср.")} {lastSession.avgDpcPct.toFixed(2)}% · {t("Peak", "Пик")}{" "}
                {lastSession.peakDpcPct.toFixed(2)}%
              </span>
              <span>
                🧠 Standby {lastSession.standbyReclaimedMb} {t("MB", "МБ")}
              </span>
            </div>
            <button
              type="button"
              onClick={onDismissLastSession}
              aria-label={t("Dismiss summary", "Скрыть сводку")}
              className="text-zinc-400 hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 4 Compact Live Telemetry Cards (CPU, GPU & IRQ, RAM, Timer) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.03, ease: APEX_EASE }}
          whileHover={{ y: -2, borderColor: "rgba(59,130,246,0.45)" }}
          whileTap={{ scale: 0.985 }}
          onClick={() => onNavigate("cpu")}
          className="group rounded-xl border border-white/[0.08] bg-[#101116] px-3.5 py-3 text-left flex items-center justify-between gap-2"
        >
          <div className="min-w-0">
            <div className="apex-micro-badge text-zinc-400 flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-blue-400 shrink-0" />
              <span className="truncate">{t("Processor", "Процессор")}</span>
            </div>
            <div className="mt-1 font-mono text-base lg:text-lg font-bold text-zinc-100 tabular-nums">
              {cpuUsage ? `${cpuUsage.total_usage_pct.toFixed(1)}%` : "0.0%"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {topology
                ? `${topology.physical_cores_count}C/${topology.logical_threads_count}T · ★${goldenCount}`
                : t("Scanning...", "Поиск...")}
            </div>
          </div>
          <Zap className="h-4 w-4 text-zinc-600 group-hover:text-blue-400 transition-colors shrink-0 hidden sm:block" />
        </motion.button>

        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.05, ease: APEX_EASE }}
          whileHover={{ y: -2, borderColor: "rgba(99,102,241,0.45)" }}
          whileTap={{ scale: 0.985 }}
          onClick={() => onNavigate("gpu")}
          className="group rounded-xl border border-white/[0.08] bg-[#101116] px-3.5 py-3 text-left flex items-center justify-between gap-2"
        >
          <div className="min-w-0">
            <div className="apex-micro-badge text-zinc-400 flex items-center gap-1.5">
              <HardDrive className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
              <span className="truncate">{t("GPU & IRQ", "GPU и IRQ")}</span>
            </div>
            <div className="mt-1 font-mono text-base lg:text-lg font-bold text-zinc-100 tabular-nums">
              {primaryGpu?.msi_supported ? "MSI ON" : t("IRQ", "IRQ")}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {primaryGpu?.pcie_link_width != null &&
              primaryGpu?.pcie_max_link_width != null &&
              primaryGpu.pcie_link_width < primaryGpu.pcie_max_link_width ? (
                <span className="text-amber-300">
                  PCIe x{primaryGpu.pcie_link_width}/x{primaryGpu.pcie_max_link_width}
                </span>
              ) : primaryGpu?.resizable_bar_enabled ? (
                `ReBAR ${primaryGpu.largest_bar_mb ?? 0} MB`
              ) : (
                primaryGpu?.name ?? "PCIe"
              )}
            </div>
          </div>
          <HardDrive className="h-4 w-4 text-zinc-600 group-hover:text-indigo-400 transition-colors shrink-0 hidden sm:block" />
        </motion.button>

        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.07, ease: APEX_EASE }}
          whileHover={{ y: -2, borderColor: "rgba(16,185,129,0.45)" }}
          whileTap={{ scale: 0.985 }}
          onClick={() => onNavigate("memory")}
          className="group rounded-xl border border-white/[0.08] bg-[#101116] px-3.5 py-3 text-left flex items-center justify-between gap-2"
        >
          <div className="min-w-0">
            <div className="apex-micro-badge text-zinc-400 flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">{t("Standby RAM", "Standby ОЗУ")}</span>
            </div>
            <div className="mt-1 font-mono text-base lg:text-lg font-bold text-zinc-100 tabular-nums">
              {memory ? `${memory.standby_total_mb} ${t("MB", "МБ")}` : "—"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {memory
                ? t(
                    `Free ${memory.free_mb} MB · ${memory.memory_load_pct}%`,
                    `Своб. ${memory.free_mb} МБ · ${memory.memory_load_pct}%`
                  )
                : "PDH"}
            </div>
          </div>
          <Activity className="h-4 w-4 text-zinc-600 group-hover:text-emerald-400 transition-colors shrink-0 hidden sm:block" />
        </motion.button>

        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.09, ease: APEX_EASE }}
          whileHover={{ y: -2, borderColor: "rgba(245,158,11,0.45)" }}
          whileTap={{ scale: 0.985 }}
          onClick={() => onNavigate("memory")}
          className="group rounded-xl border border-white/[0.08] bg-[#101116] px-3.5 py-3 text-left flex items-center justify-between gap-2"
        >
          <div className="min-w-0">
            <div className="apex-micro-badge text-zinc-400 flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              <span className="truncate">{t("Timer", "Таймер")}</span>
            </div>
            <div className="mt-1 font-mono text-base lg:text-lg font-bold text-zinc-100 tabular-nums">
              {timer ? `${timer.current_ms.toFixed(3)} ${t("ms", "мс")}` : "—"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {timer ? t(`Min: ${timer.max_ms.toFixed(3)} ms`, `Предел: ${timer.max_ms.toFixed(3)} мс`) : "NTAPI"}
            </div>
          </div>
          <Clock className="h-4 w-4 text-zinc-600 group-hover:text-amber-400 transition-colors shrink-0 hidden sm:block" />
        </motion.button>
      </div>

      {/* Minimalist Real Hardware Strip + Quick Diagnostics */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11.5px] font-mono text-zinc-500 min-w-0">
        <span className="truncate min-w-0 max-w-full md:max-w-md">
          {topology?.brand_name ?? "CPU"} · {primaryGpu?.name ?? "GPU"} ·{" "}
          {memory ? `${Math.round(memory.total_mb / 1024)} GB RAM` : "RAM"}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void openRadar()}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
              conflicts.some((c) => c.severity === "warn")
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                : "border-white/10 bg-[#101116] text-zinc-300 hover:border-blue-500/40 hover:text-blue-200"
            }`}
          >
            <Radar className="h-3 w-3 text-indigo-400" />
            <span>
              {t("BG Radar", "Фон-радар")}
              {conflicts.length > 0 ? ` (${conflicts.length})` : ""}
            </span>
          </button>

          {onOpenFrametimeAnalyzer && (
            <button
              type="button"
              onClick={onOpenFrametimeAnalyzer}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#101116] px-2 py-0.5 text-[11px] text-zinc-300 hover:border-emerald-500/40 hover:text-emerald-200 transition-colors"
            >
              <Activity className="h-3 w-3 text-emerald-400" />
              <span>{t("Frame-Time A/B", "Frame-Time A/B")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#101116] px-2 py-0.5 text-[11px] text-zinc-300 hover:border-blue-500/40 hover:text-blue-200 transition-colors"
          >
            <History className="h-3 w-3 text-zinc-400" />
            <span>
              {t("Sessions", "Сессии")} {sessionHistory.length > 0 ? `(${sessionHistory.length})` : ""}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setAuditOpen(true);
              void onRefreshAudit();
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
              auditHasWarn
                ? "border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                : "border-white/10 bg-[#101116] text-zinc-300 hover:border-blue-500/40"
            }`}
          >
            {auditHasWarn ? (
              <AlertTriangle className="h-3 w-3 text-amber-400" />
            ) : (
              <ShieldCheck className="h-3 w-3 text-emerald-400" />
            )}
            <span>
              {t("Audit", "Аудит")}{" "}
              {systemAudit ? `${systemAudit.passed}/${systemAudit.total}` : "—"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleStartBenchmark()}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#101116] px-2 py-0.5 text-[11px] text-zinc-300 hover:border-blue-500/40 hover:text-blue-200 transition-colors"
          >
            <Gauge className="h-3 w-3 text-blue-400" />
            <span>{t("Latency Test", "Тест задержки")}</span>
          </button>
        </div>
      </div>

      {/* System Readiness Audit Modal */}
      <AnimatedModal
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-white/[0.08] pb-3">
            <div>
              <div className="apex-micro-badge text-blue-400">
                {t("SYSTEM READINESS CHECK", "АУДИТ ГОТОВНОСТИ СИСТЕМЫ")}
              </div>
              <h3 className="apex-card-title text-base text-zinc-100 mt-1">
                {t("Windows Gaming Configuration Audit", "Проверка конфигурации Windows")}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              {fixableWarnCount > 0 && (
                <button
                  type="button"
                  disabled={fixingAll || fixingId !== null}
                  onClick={() => void handleFixAllWarnings()}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>
                    {fixingAll
                      ? t("Fixing...", "Исправл...")
                      : t(`Fix All (${fixableWarnCount})`, `Исправить все (${fixableWarnCount})`)}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void onRefreshAudit()}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-600"
              >
                <RefreshCw className="h-3 w-3" />
                <span>{t("Refresh", "Обновить")}</span>
              </button>
              <button
                type="button"
                onClick={() => setAuditOpen(false)}
                className="text-xs text-zinc-400 hover:text-white px-1.5 py-1"
              >
                {t("Close", "Закрыть")}
              </button>
            </div>
          </div>

          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {(systemAudit?.items ?? []).length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-white/[0.08] rounded-lg">
                {systemAudit === null
                  ? t("Running system readiness checks...", "Выполняется аудит системы...")
                  : t("No audit checks available.", "Нет доступных проверок аудита.")}
              </div>
            ) : (
              (systemAudit?.items ?? []).map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {item.status === "ok" ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : item.status === "warn" ? (
                      <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-zinc-100 break-words">
                        {isEn ? item.title_en : item.title_ru}
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-0.5 break-words">
                        {isEn ? item.detail_en : item.detail_ru}
                      </div>
                    </div>
                  </div>

                  {item.fix_action && (
                    <button
                      type="button"
                      disabled={fixingAll || fixingId !== null}
                      onClick={() =>
                        void handleAuditFix(item.id, item.fix_action!, item.fix_target)
                      }
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-blue-500/45 bg-blue-500/15 px-2.5 py-1 text-[11px] font-semibold text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
                    >
                      <Wrench className="h-3 w-3" />
                      <span>
                        {fixingId === item.id ? t("Fixing...", "Примен...") : t("Fix", "Исправить")}
                      </span>
                    </button>
                  )}
                </div>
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
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-white/[0.08] pb-3">
            <div>
              <div className="apex-micro-badge text-blue-400">
                {t("LIVE SCHEDULER BENCHMARK", "ЖИВОЙ ЗАМЕР ПЛАНИРОВЩИКА")}
              </div>
              <h3 className="apex-card-title text-base text-zinc-100 mt-1">
                {t("Sleep(1) Wakeup Latency & Jitter", "Задержка пробуждения Sleep(1) и джиттер")}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setBenchOpen(false)}
              className="text-xs text-zinc-400 hover:text-white"
            >
              {t("Close", "Закрыть")}
            </button>
          </div>

          {benchRunning ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-center">
              <RefreshCw className="h-7 w-7 text-blue-400 animate-spin" />
              <div className="text-xs text-zinc-300">
                {t(
                  "Measuring baseline vs 0.500 ms NTAPI scheduler quantum (~2s)...",
                  "Измеряем задержку планировщика Windows до и с 0.500 мс NTAPI (~2 сек)..."
                )}
              </div>
            </div>
          ) : benchError ? (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
              {benchError}
            </div>
          ) : benchReport ? (
            <div className="space-y-3">
              {benchReport.p99_speedup_x !== null && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 flex items-center justify-between">
                  <span className="text-xs text-emerald-200 font-medium">
                    {benchReport.boosted_pass
                      ? t("Measured P99 wakeup speedup with ApexCore Boost:", "Замеренное ускорение P99 с ApexCore Boost:")
                      : t("Measured P99 speedup vs OS default (15.625 ms):", "Ускорение P99 относительно стока ОС:")}
                  </span>
                  <span className="font-mono text-base font-bold text-emerald-300">
                    {benchReport.p99_speedup_x.toFixed(2)}x
                  </span>
                </div>
              )}

              <div className={`grid gap-3 ${benchReport.boosted_pass ? "grid-cols-2" : "grid-cols-1"}`}>
                <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3 space-y-1.5 font-mono text-xs">
                  <div className="text-[11px] font-sans font-semibold text-zinc-400">
                    {benchReport.boosted_pass
                      ? t("Current OS Baseline", "Текущее состояние ОС")
                      : t("Active Measurement", "Активный замер")}
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Timer:</span>
                    <span className="text-zinc-200">{benchReport.current_pass.timer_ms.toFixed(3)} ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Avg:</span>
                    <span className="text-zinc-200">{benchReport.current_pass.avg_ms.toFixed(3)} ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">P99:</span>
                    <span className="text-zinc-100 font-semibold">{benchReport.current_pass.p99_ms.toFixed(3)} ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Jitter:</span>
                    <span className="text-zinc-300">{benchReport.current_pass.jitter_ms.toFixed(3)} ms</span>
                  </div>
                </div>

                {benchReport.boosted_pass && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/[0.06] p-3 space-y-1.5 font-mono text-xs">
                    <div className="text-[11px] font-sans font-semibold text-emerald-300">
                      ApexCore (0.500 ms NTAPI)
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Timer:</span>
                      <span className="text-emerald-300">{benchReport.boosted_pass.timer_ms.toFixed(3)} ms</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Avg:</span>
                      <span className="text-emerald-200">{benchReport.boosted_pass.avg_ms.toFixed(3)} ms</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">P99:</span>
                      <span className="text-emerald-300 font-semibold">{benchReport.boosted_pass.p99_ms.toFixed(3)} ms</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-400">Jitter:</span>
                      <span className="text-emerald-200">{benchReport.boosted_pass.jitter_ms.toFixed(3)} ms</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-white/[0.08] text-[11px] text-zinc-500">
                <span>
                  {t(
                    `Completed in ${benchReport.elapsed_ms} ms (timer handle released)`,
                    `Завершено за ${benchReport.elapsed_ms} мс (дескриптор таймера освобождён)`
                  )}
                </span>
                <button
                  type="button"
                  disabled={benchRunning}
                  onClick={() => void handleStartBenchmark()}
                  className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 text-xs text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>{t("Run Again", "Повторить")}</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </AnimatedModal>

      {/* Persisted Session History Modal */}
      <AnimatedModal open={historyOpen} onClose={() => setHistoryOpen(false)} maxWidthClass="max-w-xl">
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-white/[0.08] pb-3">
            <div>
              <div className="apex-micro-badge text-emerald-400">
                {t("SESSION TELEMETRY LOG", "ИСТОРИЯ ИГРОВЫХ СЕССИЙ")}
              </div>
              <h3 className="apex-card-title text-base text-zinc-100 mt-1">
                {t("Past Boost Sessions", "Последние сессии Boost")}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              {onOpenFrametimeAnalyzer && (
                <button
                  type="button"
                  onClick={() => {
                    setHistoryOpen(false);
                    onOpenFrametimeAnalyzer();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-200 hover:bg-emerald-500/20"
                >
                  <Activity className="h-3 w-3" />
                  <span>{t("Frame-Time A/B", "Frame-Time A/B")}</span>
                </button>
              )}
              {sessionHistory.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleExportSessionsCsv()}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-500/35 bg-blue-500/10 px-2.5 py-1 text-xs text-blue-200 hover:bg-blue-500/20"
                  >
                    <Download className="h-3 w-3" />
                    <span>{t("Export CSV", "CSV")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCompareIds([]);
                      void onClearSessionHistory();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-400 hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{t("Clear", "Очистить")}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="text-xs text-zinc-400 hover:text-white px-1.5 py-1"
              >
                {t("Close", "Закрыть")}
              </button>
            </div>
          </div>

          {sessionHistory.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-white/[0.08] rounded-lg">
              {t(
                "No completed Live Boost sessions recorded yet.",
                "Завершённых Live-сессий Boost пока нет."
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
                  <div className="text-[10px] text-zinc-500">{t("Sessions", "Сессий")}</div>
                  <div className="font-mono font-semibold text-zinc-100 mt-0.5 tabular-nums">
                    {sessionHistory.length}
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
                  <div className="text-[10px] text-zinc-500">{t("Total Time", "Время")}</div>
                  <div className="font-mono font-semibold text-zinc-100 mt-0.5 tabular-nums">
                    {formatDurationMMSS(sessionTotals.duration)}
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
                  <div className="text-[10px] text-zinc-500">{t("Reclaimed RAM", "Очищено RAM")}</div>
                  <div className="font-mono font-semibold text-emerald-300 mt-0.5 tabular-nums">
                    {sessionTotals.reclaimed} {t("MB", "МБ")}
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
                  <div className="text-[10px] text-zinc-500">{t("Avg DPC", "Средний DPC")}</div>
                  <div className="font-mono font-semibold text-blue-300 mt-0.5 tabular-nums">
                    {avgSessionDpc.toFixed(2)}%
                  </div>
                </div>
              </div>
              {comparedSessions.length === 2 && (() => {
                const [a, b] = comparedSessions;
                const durDelta = b.duration_secs - a.duration_secs;
                const avgDpcDelta = b.avg_dpc_pct - a.avg_dpc_pct;
                const peakDpcDelta = b.peak_dpc_pct - a.peak_dpc_pct;
                const ramDelta = b.standby_reclaimed_mb - a.standby_reclaimed_mb;
                const fmtSigned = (n: number, suffix: string, digits = 2) =>
                  `${n > 0 ? "+" : ""}${n.toFixed(digits)}${suffix}`;
                return (
                  <div className="rounded-lg border border-blue-500/35 bg-blue-500/[0.08] p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-blue-200">
                        {t("A/B Session Compare", "Сравнение сессий A/B")}
                      </span>
                      <button
                        type="button"
                        onClick={() => setCompareIds([])}
                        className="text-[11px] text-blue-300 hover:text-white"
                      >
                        {t("Reset", "Сбросить")}
                      </button>
                    </div>
                    <div className="text-[10.5px] font-mono text-zinc-300 truncate">
                      A: {a.games_boosted[0] ?? a.started_at} · B: {b.games_boosted[0] ?? b.started_at}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]">
                      <div className="rounded bg-black/25 px-2 py-1.5">
                        <div className="text-[9.5px] text-zinc-500">{t("Duration Δ", "Время Δ")}</div>
                        <div className="text-zinc-100">{durDelta >= 0 ? "+" : "-"}{formatDurationMMSS(Math.abs(durDelta))}</div>
                      </div>
                      <div className="rounded bg-black/25 px-2 py-1.5">
                        <div className="text-[9.5px] text-zinc-500">Avg DPC Δ</div>
                        <div className={avgDpcDelta <= 0 ? "text-emerald-300" : "text-amber-300"}>
                          {fmtSigned(avgDpcDelta, "%")}
                        </div>
                      </div>
                      <div className="rounded bg-black/25 px-2 py-1.5">
                        <div className="text-[9.5px] text-zinc-500">Peak DPC Δ</div>
                        <div className={peakDpcDelta <= 0 ? "text-emerald-300" : "text-amber-300"}>
                          {fmtSigned(peakDpcDelta, "%")}
                        </div>
                      </div>
                      <div className="rounded bg-black/25 px-2 py-1.5">
                        <div className="text-[9.5px] text-zinc-500">Standby Δ</div>
                        <div className={ramDelta >= 0 ? "text-emerald-300" : "text-zinc-300"}>
                          {ramDelta >= 0 ? "+" : ""}{ramDelta} {t("MB", "МБ")}
                        </div>
                      </div>
                    </div>
                    {((a.dpc_samples?.length ?? 0) >= 2 || (b.dpc_samples?.length ?? 0) >= 2) && (() => {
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
                        <div className="rounded bg-black/25 px-2.5 py-2 space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
                            <span>{t("Overlaid DPC % Curve", "Наложенный график DPC %")}</span>
                            <div className="flex items-center gap-2.5">
                              {sA.length >= 2 && (
                                <span className="inline-flex items-center gap-1 text-blue-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-blue-400" />A
                                </span>
                              )}
                              {sB.length >= 2 && (
                                <span className="inline-flex items-center gap-1 text-emerald-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />B
                                </span>
                              )}
                            </div>
                          </div>
                          <svg viewBox="0 0 420 50" className="w-full h-14 overflow-visible">
                            {sA.length >= 2 && (
                              <polyline
                                fill="none"
                                stroke="#60a5fa"
                                strokeWidth="1.5"
                                strokeLinejoin="round"
                                points={toPts(sA)}
                              />
                            )}
                            {sB.length >= 2 && (
                              <polyline
                                fill="none"
                                stroke="#34d399"
                                strokeWidth="1.6"
                                strokeLinejoin="round"
                                points={toPts(sB)}
                              />
                            )}
                          </svg>
                        </div>
                      );
                    })()}
                  </div>
                );
              })()}
              {sessionHistory.length >= 2 && comparedSessions.length < 2 && (
                <div className="text-[11px] text-zinc-500">
                  {t(
                    "Select any 2 sessions below to compare A/B deltas.",
                    "Выберите любые 2 сессии ниже для сравнения дельт A/B."
                  )}
                </div>
              )}
              <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
              {sessionHistory.map((s) => {
                const selectedIdx = compareIds.indexOf(s.id);
                const isSelected = selectedIdx !== -1;
                return (
                <div
                  key={s.id}
                  className={`rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
                    isSelected
                      ? "border-blue-500/45 bg-blue-500/[0.08]"
                      : "border-white/[0.08] bg-[#0b0c10]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {sessionHistory.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => toggleCompareSession(s.id)}
                        className={`h-5 w-5 rounded border text-[10px] font-mono font-bold shrink-0 flex items-center justify-center ${
                          isSelected
                            ? "border-blue-400 bg-blue-500/30 text-blue-100"
                            : "border-white/15 bg-zinc-900 text-zinc-500 hover:border-blue-500/40"
                        }`}
                        title={t("Select for A/B compare", "Выбрать для сравнения A/B")}
                      >
                        {isSelected ? (selectedIdx === 0 ? "A" : "B") : ""}
                      </button>
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold text-zinc-100 truncate">
                        {s.games_boosted.length > 0
                          ? s.games_boosted.join(", ")
                          : t("Desktop Boost Session", "Сессия Boost")}
                      </div>
                      <div className="font-mono text-[10.5px] text-zinc-500">
                        {s.started_at} → {s.ended_at} · {s.profile}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-300 shrink-0 flex-wrap">
                    <span>⏱ {formatDurationMMSS(s.duration_secs)}</span>
                    <span>DPC {s.avg_dpc_pct.toFixed(2)}% / {s.peak_dpc_pct.toFixed(2)}%</span>
                    {s.stutter_summary && (
                      <span className="text-blue-300">
                        1%L {s.stutter_summary.low_1_fps.toFixed(0)} · {s.stutter_summary.stutter_count}{" "}
                        {t("stut", "фриз")}
                      </span>
                    )}
                    <span className="text-emerald-300">+{s.standby_reclaimed_mb} {t("MB", "МБ")}</span>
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
      <AnimatedModal open={radarOpen} onClose={() => setRadarOpen(false)} maxWidthClass="max-w-lg">
        <div className="space-y-4">
          <div className="flex items-start justify-between border-b border-white/[0.08] pb-3">
            <div>
              <div className="apex-micro-badge text-indigo-400">
                {t("BACKGROUND CULPRIT RADAR", "РАДАР ФОНОВОЙ НАГРУЗКИ")}
              </div>
              <h3 className="apex-card-title text-base text-zinc-100 mt-1">
                {t("Heaviest Background Processes", "Самые тяжёлые фоновые процессы")}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void refreshRadar(false)}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300"
              >
                <RefreshCw className={`h-3 w-3 ${radarLoading ? "animate-spin" : ""}`} />
                <span>{t("Refresh", "Обновить")}</span>
              </button>
              <button
                type="button"
                onClick={() => setRadarOpen(false)}
                className="text-xs text-zinc-400 hover:text-white px-1.5 py-1"
              >
                {t("Close", "Закрыть")}
              </button>
            </div>
          </div>

          {radarFeedback && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                radarFeedback.tone === "emerald"
                  ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-200"
                  : radarFeedback.tone === "amber"
                    ? "border-amber-500/40 bg-amber-500/12 text-amber-200"
                    : "border-rose-500/40 bg-rose-500/12 text-rose-200"
              }`}
            >
              <span className="min-w-0 leading-snug">{radarFeedback.text}</span>
              <button
                type="button"
                aria-label={t("Dismiss message", "Скрыть сообщение")}
                onClick={() => setRadarFeedback(null)}
                className="opacity-70 hover:opacity-100 shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {conflicts.length > 0 && (
            <div className="space-y-2 pb-2 border-b border-white/[0.08]">
              <div className="apex-micro-badge text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="h-3 w-3 text-amber-400" />
                <span>
                  {t(
                    `Detected Overlay / RGB Conflicts (${conflicts.length})`,
                    `Обнаружены конфликты оверлеев / RGB (${conflicts.length})`
                  )}
                </span>
              </div>
              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {conflicts.map((c) => {
                const isOffloaded = Boolean(
                  c.is_offloaded || noisyProcs.some((p) => p.pid === c.pid && p.is_offloaded)
                );
                const isBusy = radarBusyPid === c.pid;
                return (
                <div
                  key={`${c.product_name}-${c.pid}`}
                  className={`rounded-lg border px-3 py-2 text-xs flex flex-wrap items-start justify-between gap-2 ${
                    c.severity === "warn"
                      ? "border-amber-500/35 bg-amber-500/[0.07]"
                      : "border-blue-500/30 bg-blue-500/[0.06]"
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold text-zinc-100">{c.product_name}</span>
                      <span className="font-mono text-[10px] text-zinc-400 break-all">
                        {c.exe_name} · PID {c.pid}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono uppercase ${
                          c.severity === "warn"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-blue-500/20 text-blue-300"
                        }`}
                      >
                        {c.severity}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-300">
                      {isEn ? c.reason_en : c.reason_ru}
                    </div>
                    <div className="text-[10.5px] text-zinc-400">
                      {isEn ? c.advice_en : c.advice_ru}
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5">
                    <OffloadActionButtons
                      isOffloaded={isOffloaded}
                      isBusy={isBusy}
                      canRestore={Boolean(onRestoreProcess)}
                      onOffload={() => void handleRadarOffload(c.pid, c.exe_name)}
                      onRestore={() => void handleRadarRestore(c.pid, c.exe_name)}
                      t={t}
                    />
                  </div>
                </div>
                );
              })}
              </div>
            </div>
          )}

          {radarLoading && noisyProcs.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">
              {t("Scanning active processes...", "Сканирование процессов...")}
            </div>
          ) : noisyProcs.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-white/[0.08] rounded-lg">
              {t("No heavy background apps detected.", "Тяжёлых фоновых процессов не обнаружено.")}
            </div>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {noisyProcs.map((proc) => {
                const isBusy = radarBusyPid === proc.pid;
                return (
                <div
                  key={proc.pid}
                  className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-zinc-100 truncate">
                      {proc.name} <span className="text-zinc-500 font-normal">PID {proc.pid}</span>
                    </div>
                    <div className="font-mono text-[10.5px] text-zinc-400">
                      {proc.memory_mb.toFixed(0)} {t("MB", "МБ")} · {proc.thread_count}T · {proc.priority_label}
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleRadarProtect(proc.pid, proc.name, proc.is_excluded)}
                      className={`rounded border px-2 py-1 text-[10.5px] font-medium transition-colors disabled:opacity-50 ${
                        proc.is_excluded
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                          : "border-white/10 bg-zinc-900 text-zinc-300 hover:border-emerald-500/35 hover:text-emerald-200"
                      }`}
                    >
                      {proc.is_excluded ? t("Protected", "Защищено") : t("Protect", "Защитить")}
                    </button>
                    <OffloadActionButtons
                      isOffloaded={proc.is_offloaded}
                      isBusy={isBusy}
                      canRestore={Boolean(onRestoreProcess)}
                      onOffload={() => void handleRadarOffload(proc.pid, proc.name)}
                      onRestore={() => void handleRadarRestore(proc.pid, proc.name)}
                      t={t}
                    />
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>
      </AnimatedModal>
    </div>
  );
}
