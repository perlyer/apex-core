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
  Power,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import { APEX_EASE, APEX_SPRING } from "../components/UiMotion";
import type {
  AppSettings,
  BoostStatusReport,
  CpuTopology,
  CpuUsageSnapshot,
  MemorySnapshot,
  NavTab,
  PciDeviceInfo,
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
  onToggleGamingMode: () => Promise<void>;
  onSwitchToLiveAndBoost: () => Promise<void>;
  onRequestElevation: () => Promise<void>;
  onToggleAutoBoost: () => Promise<void>;
  onToggleSilentMode: () => Promise<void>;
  onNavigate: (tab: NavTab) => void;
}

const PIPELINE_STAGES = [
  "Анализ CPPC2 / Golden Cores...",
  "Установка таймера 0.500 мс...",
  "Проверка Standby RAM & Watchdog...",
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
  onToggleGamingMode,
  onSwitchToLiveAndBoost,
  onRequestElevation,
  onToggleAutoBoost,
  onToggleSilentMode,
  onNavigate,
}: DashboardPageProps) {
  const [optimizingPhase, setOptimizingPhase] = useState<number | null>(null);
  const [pulseKey, setPulseKey] = useState(0);

  const primaryGpu =
    pciDevices.find((d) => d.is_discrete_gpu) ??
    pciDevices.find((d) => d.category === "gpu") ??
    null;

  const goldenCount = topology?.cores.filter((c) => c.is_golden).length ?? 0;

  useEffect(() => {
    if (optimizingPhase === null) return;
    if (optimizingPhase >= PIPELINE_STAGES.length) {
      setOptimizingPhase(null);
      return;
    }
    const t = window.setTimeout(() => {
      setOptimizingPhase((prev) => (prev !== null ? prev + 1 : null));
    }, 240);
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

  return (
    <div className="h-full flex flex-col justify-between gap-5 py-1">
      {/* Main Hero Area */}
      <div className="relative flex-1 min-h-[340px] rounded-2xl border border-white/[0.08] bg-[#0e1015] apex-dot-grid overflow-hidden flex flex-col items-center justify-center p-6">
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

        <div className="relative z-10 flex flex-col items-center text-center max-w-2xl w-full">
          <div className="flex items-center gap-2 mb-4">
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
                ? "BOOST ПРИМЕНЁН · LIVE"
                : isSimulated
                  ? "СИМУЛЯЦИЯ · DRY-RUN (НЕ ПРИМЕНЕНО)"
                  : "ГОТОВ К ОПТИМИЗАЦИИ"}
            </span>
            <TechInfoTooltip
              spec={{
                title: "User-Mode Boost Pipeline",
                mechanism:
                  "Запускает Process Watchdog (CPPC2 / P-Cores), удерживает 0.500 мс таймер (NtSetTimerResolution) и контролирует Standby RAM без драйверов ядра.",
                apiOrKey:
                  "SetProcessDefaultCpuSets + NtSetTimerResolution(5000) + NtSetSystemInformation(80)",
                safetyNote: "Мгновенный откат при выключении или закрытии программы из трея.",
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
                  className="pointer-events-none absolute h-40 w-40 rounded-full border-2 border-emerald-400/60"
                />
              )}
            </AnimatePresence>

            <motion.button
              type="button"
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.95 }}
              transition={APEX_SPRING}
              onClick={handleHeroClick}
              className={`group relative h-40 w-40 rounded-full border-2 flex flex-col items-center justify-center gap-1.5 transition-colors duration-300 ${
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
                    <CheckCircle2 className="h-8 w-8 text-emerald-400" />
                  </motion.div>
                ) : isSimulated ? (
                  <motion.div
                    key="boost-sim"
                    initial={{ scale: 0.75, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.75, opacity: 0 }}
                    transition={APEX_SPRING}
                  >
                    <AlertTriangle className="h-8 w-8 text-amber-400" />
                  </motion.div>
                ) : (
                  <motion.div
                    key="boost-off"
                    initial={{ scale: 0.75, opacity: 0, rotate: 15 }}
                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                    exit={{ scale: 0.75, opacity: 0, rotate: -15 }}
                    transition={APEX_SPRING}
                  >
                    <Power className="h-8 w-8 text-blue-400 group-hover:text-blue-300 transition-colors" />
                  </motion.div>
                )}
              </AnimatePresence>

              <span className="apex-hero-title text-base text-zinc-100">
                {isBusy
                  ? "Запуск..."
                  : gamingModeActive
                    ? "Выключить"
                    : "Оптимизировать"}
              </span>
              <span className="font-mono text-[11px] text-zinc-400">
                {isLiveActive
                  ? "0.500 мс · Активно"
                  : isSimulated
                    ? "Dry-Run симуляция"
                    : "1-Click Boost"}
              </span>
            </motion.button>
          </div>

          {/* Staged Pipeline Feedback Line */}
          <div className="mt-4 h-5 flex items-center justify-center overflow-hidden">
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
                  {PIPELINE_STAGES[optimizingPhase]}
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
                    ? "Ускорение реально применено — при закрытии (×) программа свернётся в трей"
                    : isSimulated
                      ? "Включён режим Dry-Run: настройки ОС не изменены. Нажмите кнопку ниже для Live."
                      : "Безопасная user-mode настройка CPU, таймера и Standby RAM"}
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
                className="mt-3 inline-flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 shadow-[0_0_16px_rgba(16,185,129,0.2)]"
              >
                <Zap className="h-3.5 w-3.5" />
                <span>Переключить в Live и применить ускорение</span>
              </motion.button>
            )}
          </AnimatePresence>

          {/* Live Proof Strip — Concrete Module Verification */}
          <AnimatePresence>
            {gamingModeActive && boostReport && boostReport.steps.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.98 }}
                transition={{ duration: 0.2, ease: APEX_EASE }}
                className="mt-4 w-full grid grid-cols-1 sm:grid-cols-3 gap-2 text-left"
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
                            Админ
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

          {/* Autopilot & Silent Mode Compact Pills */}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={onToggleAutoBoost}
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs ${
                settings?.auto_boost_enabled
                  ? "border-blue-500/45 bg-blue-500/15 text-blue-200 shadow-[0_0_16px_rgba(59,130,246,0.14)]"
                  : "border-white/10 bg-[#101116] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Bot className="h-3.5 w-3.5" />
              <span>Автоматический режим</span>
              <span className="inline-flex items-center gap-1 apex-micro-badge">
                <motion.span
                  animate={{ scale: settings?.auto_boost_enabled ? 1 : 0.75 }}
                  className={`h-1.5 w-1.5 rounded-full ${
                    settings?.auto_boost_enabled ? "bg-emerald-400" : "bg-zinc-600"
                  }`}
                />
                {settings?.auto_boost_enabled ? "ВКЛ" : "ВЫКЛ"}
              </span>
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={onToggleSilentMode}
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs ${
                settings?.silent_mode
                  ? "border-blue-500/45 bg-blue-500/15 text-blue-200 shadow-[0_0_16px_rgba(59,130,246,0.14)]"
                  : "border-white/10 bg-[#101116] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <BellOff className="h-3.5 w-3.5" />
              <span>Тихий режим</span>
              <span className="inline-flex items-center gap-1 apex-micro-badge">
                <motion.span
                  animate={{ scale: settings?.silent_mode ? 1 : 0.75 }}
                  className={`h-1.5 w-1.5 rounded-full ${
                    settings?.silent_mode ? "bg-blue-400" : "bg-zinc-600"
                  }`}
                />
                {settings?.silent_mode ? "ВКЛ" : "ВЫКЛ"}
              </span>
            </motion.button>
          </div>
        </div>
      </div>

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
              <span>Процессор</span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-zinc-100 tabular-nums">
              {cpuUsage ? `${cpuUsage.total_usage_pct.toFixed(1)}%` : "0.0%"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {topology
                ? `${topology.physical_cores_count}C/${topology.logical_threads_count}T · Golden: ${goldenCount}`
                : "Сканирование..."}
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
              <span>ОЗУ / Standby</span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-zinc-100 tabular-nums">
              {memory ? `${memory.standby_total_mb} МБ` : "—"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {memory
                ? `Свободно: ${memory.free_mb} МБ · Занято ${memory.memory_load_pct}%`
                : "Чтение PDH..."}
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
              <span>Системный таймер</span>
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-zinc-100 tabular-nums">
              {timer ? `${timer.current_ms.toFixed(3)} мс` : "—"}
            </div>
            <div className="text-[11px] font-mono text-zinc-400 truncate">
              {timer ? `Предел: ${timer.max_ms.toFixed(3)} мс` : "NTAPI Timer"}
            </div>
          </div>
          <Clock className="h-4 w-4 text-zinc-600 group-hover:text-amber-400 group-hover:translate-x-0.5 transition-all shrink-0" />
        </motion.button>
      </div>

      {/* Minimalist Real Hardware Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11.5px] font-mono text-zinc-500">
        <span className="truncate">
          {topology?.brand_name ?? "CPU"} · {primaryGpu?.name ?? "GPU"} ·{" "}
          {memory ? `${Math.round(memory.total_mb / 1024)} GB RAM` : "RAM"}
        </span>
        <span className="text-zinc-600">
          DPC {cpuUsage ? `${cpuUsage.avg_dpc_pct.toFixed(2)}%` : "0.00%"}
        </span>
      </div>
    </div>
  );
}
