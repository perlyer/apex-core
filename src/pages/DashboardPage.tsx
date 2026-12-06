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
  Gamepad2,
  Gauge,
  Info,
  Laptop,
  Monitor,
  Power,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import { APEX_EASE, APEX_SPRING, AnimatedModal } from "../components/UiMotion";
import { useLang } from "../lib/i18n";
import type {
  AppSettings,
  BoostStatusReport,
  CpuTopology,
  CpuUsageSnapshot,
  LastSessionSummary,
  LatencyBenchmarkReport,
  MemorySnapshot,
  NavTab,
  PciDeviceInfo,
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
  lastSession: LastSessionSummary | null;
  onDismissLastSession: () => void;
  onToggleGamingMode: () => Promise<void>;
  onSwitchToLiveAndBoost: () => Promise<void>;
  onChangeProfile: (profile: "esports" | "laptop") => Promise<void>;
  onRequestElevation: () => Promise<void>;
  onToggleAutoBoost: () => Promise<void>;
  onToggleSilentMode: () => Promise<void>;
  onRefreshAudit: () => Promise<void>;
  onApplyAuditFix: (action: string, target?: string | null) => Promise<void>;
  onRunBenchmark: () => Promise<LatencyBenchmarkReport>;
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
  lastSession,
  onDismissLastSession,
  onToggleGamingMode,
  onSwitchToLiveAndBoost,
  onChangeProfile,
  onRequestElevation,
  onToggleAutoBoost,
  onToggleSilentMode,
  onRefreshAudit,
  onApplyAuditFix,
  onRunBenchmark,
  onNavigate,
}: DashboardPageProps) {
  const { isEn, t } = useLang();
  const [optimizingPhase, setOptimizingPhase] = useState<number | null>(null);
  const [pulseKey, setPulseKey] = useState(0);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [auditOpen, setAuditOpen] = useState(false);
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [benchOpen, setBenchOpen] = useState(false);
  const [benchRunning, setBenchRunning] = useState(false);
  const [benchReport, setBenchReport] = useState<LatencyBenchmarkReport | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);

  useEffect(() => {
    if (!gamingModeActive || !boostReport?.session_stats?.boost_started_at_unix) return;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [gamingModeActive, boostReport?.session_stats?.boost_started_at_unix]);

  async function handleStartBenchmark() {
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
    if (!gamingModeActive) {
      setOptimizingPhase(0);
      setPulseKey((k) => k + 1);
      await onToggleGamingMode();
    } else {
      setOptimizingPhase(null);
      await onToggleGamingMode();
    }
  }

  const isBusy = optimizingPhase !== null && optimizingPhase < PIPELINE_STAGES.length;
  const isLiveActive = gamingModeActive && !dryRun;
  const isSimulated = gamingModeActive && dryRun;
  const boostedGames = boostReport?.boosted_games ?? [];
  const offloadedApps = boostReport?.offloaded_apps ?? [];
  const sessionStats = boostReport?.session_stats;
  const sessionElapsedSecs =
    sessionStats?.boost_started_at_unix != null
      ? Math.max(0, nowSec - sessionStats.boost_started_at_unix)
      : 0;

  return (
    <div className="h-full flex flex-col justify-between gap-4 py-1">
      {/* Main Hero Area */}
      <div className="relative flex-1 min-h-[340px] rounded-2xl border border-white/[0.08] bg-[#0e1015] apex-dot-grid overflow-hidden flex flex-col items-center justify-center p-5">
        {/* Breathing ambient radial aura */}
        <motion.div
          animate={{
            scale: [1, 1.08, 1],
            opacity: [0.22, 0.32, 0.22],
          }}
          transition={{ repeat: Infinity, duration: 4, ease: "easeInOut" }}
          className="pointer-events-none absolute h-80 w-80 rounded-full blur-[110px] transition-colors duration-500"
          style={{
            backgroundColor: isLiveActive
              ? "#10B981"
              : isSimulated
                ? "#F59E0B"
                : "#3B82F6",
          }}
        />

        <div className="relative z-10 flex flex-col items-center text-center max-w-3xl w-full">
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
                  "SetProcessDefaultCpuSets + NtSetTimerResolution + powercfg /setactive + NtSetSystemInformation(80)",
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
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.95 }}
              transition={APEX_SPRING}
              onClick={handleHeroClick}
              className={`group relative h-44 w-44 px-3 rounded-full border-2 flex flex-col items-center justify-center gap-1 transition-colors duration-300 ${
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
          <div className="mt-3.5 h-5 flex items-center justify-center overflow-hidden">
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
                className="mt-2.5 flex flex-wrap items-center justify-center gap-2 text-[11px]"
              >
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#101116] px-2.5 py-0.5 font-mono text-zinc-300">
                  <Clock className="h-3 w-3 text-zinc-400" />
                  <span>
                    {t("Session", "Сессия")} {formatDurationMMSS(sessionElapsedSecs)} ·{" "}
                    {t("Games:", "Игр:")} {sessionStats?.games_boosted_count ?? 0} · Standby:{" "}
                    {sessionStats?.standby_reclaimed_mb ?? 0} {t("MB", "МБ")}
                  </span>
                </span>
                {boostedGames.map((exe) => (
                  <span
                    key={exe}
                    className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-emerald-200"
                  >
                    <Gamepad2 className="h-3 w-3 text-emerald-400" />
                    <span>
                      {t("Game:", "Игра:")} {exe} (High · Pure Phys)
                    </span>
                  </span>
                ))}
                {offloadedApps.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/35 bg-blue-500/10 px-2.5 py-0.5 font-mono text-blue-200">
                    <Sparkles className="h-3 w-3 text-blue-400" />
                    <span>
                      {t("Offloaded:", "Фон разгружен:")} {offloadedApps.slice(0, 3).join(", ")}
                      {offloadedApps.length > 3 ? ` +${offloadedApps.length - 3}` : ""}
                    </span>
                  </span>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Profile Switcher Row (Above Secondary Controls) */}
          <div className="mt-4 flex items-center justify-center">
            <div className="inline-flex items-center rounded-full border border-white/10 bg-[#101116] p-0.5 text-[11.5px]">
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

      {/* 3 Compact Live Telemetry Pills */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.03, ease: APEX_EASE }}
          whileHover={{ y: -3, borderColor: "rgba(59,130,246,0.45)" }}
          whileTap={{ scale: 0.985 }}
          onClick={() => onNavigate("cpu")}
          className="group rounded-xl border border-white/[0.08] bg-[#101116] px-4 py-3.5 text-left flex items-center justify-between gap-3"
        >
          <div className="min-w-0">
            <div className="apex-micro-badge text-zinc-400 flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-blue-400" />
              <span>{t("Processor", "Процессор")}</span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-zinc-100 tabular-nums">
              {cpuUsage ? `${cpuUsage.total_usage_pct.toFixed(1)}%` : "0.0%"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {topology
                ? `${topology.physical_cores_count}C/${topology.logical_threads_count}T · Golden: ${goldenCount}`
                : t("Scanning...", "Сканирование...")}
            </div>
          </div>
          <Zap className="h-4 w-4 text-zinc-600 group-hover:text-blue-400 group-hover:translate-x-0.5 transition-all shrink-0" />
        </motion.button>

        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.06, ease: APEX_EASE }}
          whileHover={{ y: -3, borderColor: "rgba(16,185,129,0.45)" }}
          whileTap={{ scale: 0.985 }}
          onClick={() => onNavigate("memory")}
          className="group rounded-xl border border-white/[0.08] bg-[#101116] px-4 py-3.5 text-left flex items-center justify-between gap-3"
        >
          <div className="min-w-0">
            <div className="apex-micro-badge text-zinc-400 flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              <span>{t("RAM / Standby", "ОЗУ / Standby")}</span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-zinc-100 tabular-nums">
              {memory ? `${memory.standby_total_mb} ${t("MB", "МБ")}` : "—"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {memory
                ? t(
                    `Free: ${memory.free_mb} MB · Used ${memory.memory_load_pct}%`,
                    `Свободно: ${memory.free_mb} МБ · Занято ${memory.memory_load_pct}%`
                  )
                : t("Reading PDH...", "Чтение PDH...")}
            </div>
          </div>
          <Activity className="h-4 w-4 text-zinc-600 group-hover:text-emerald-400 group-hover:translate-x-0.5 transition-all shrink-0" />
        </motion.button>

        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.09, ease: APEX_EASE }}
          whileHover={{ y: -3, borderColor: "rgba(245,158,11,0.45)" }}
          whileTap={{ scale: 0.985 }}
          onClick={() => onNavigate("memory")}
          className="group rounded-xl border border-white/[0.08] bg-[#101116] px-4 py-3.5 text-left flex items-center justify-between gap-3"
        >
          <div className="min-w-0">
            <div className="apex-micro-badge text-zinc-400 flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-amber-400" />
              <span>{t("System Timer", "Системный таймер")}</span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-zinc-100 tabular-nums">
              {timer ? `${timer.current_ms.toFixed(3)} ${t("ms", "мс")}` : "—"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {timer ? t(`Limit: ${timer.max_ms.toFixed(3)} ms`, `Предел: ${timer.max_ms.toFixed(3)} мс`) : "NTAPI Timer"}
            </div>
          </div>
          <Clock className="h-4 w-4 text-zinc-600 group-hover:text-amber-400 group-hover:translate-x-0.5 transition-all shrink-0" />
        </motion.button>
      </div>

      {/* Minimalist Real Hardware Strip + Quick Diagnostics */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11.5px] font-mono text-zinc-500">
        <span className="truncate">
          {topology?.brand_name ?? "CPU"} · {primaryGpu?.name ?? "GPU"} ·{" "}
          {memory ? `${Math.round(memory.total_mb / 1024)} GB RAM` : "RAM"}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setAuditOpen(true);
              void onRefreshAudit();
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
              systemAudit && systemAudit.passed < systemAudit.total
                ? "border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                : "border-white/10 bg-[#101116] text-zinc-300 hover:border-blue-500/40"
            }`}
          >
            <ShieldCheck className="h-3 w-3 text-emerald-400" />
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

          <span className="text-zinc-600 hidden sm:inline">
            DPC {cpuUsage ? `${cpuUsage.avg_dpc_pct.toFixed(2)}%` : "0.00%"}
            {(settings?.global_hotkey_enabled ?? true) ? ` · ${settings?.global_hotkey || "Ctrl+Shift+B"}` : ""}
          </span>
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
            {(systemAudit?.items ?? []).map((item) => (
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
                    <div className="text-xs font-semibold text-zinc-100">
                      {isEn ? item.title_en : item.title_ru}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {isEn ? item.detail_en : item.detail_ru}
                    </div>
                  </div>
                </div>

                {item.fix_action && (
                  <button
                    type="button"
                    disabled={fixingId === item.id}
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
            ))}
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
                  onClick={() => void handleStartBenchmark()}
                  className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/15 px-2.5 py-1 text-xs text-blue-200 hover:bg-blue-500/25"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>{t("Run Again", "Повторить")}</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </AnimatedModal>
    </div>
  );
}
