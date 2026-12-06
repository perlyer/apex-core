import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Cpu,
  Crown,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import { APEX_EASE, APEX_SPRING, AnimatedBanner, ToggleSwitch } from "../components/UiMotion";
import type {
  CpuTopology,
  CpuUsageSnapshot,
  PhysicalCoreInfo,
  ProcessPriority,
  RunningProcessInfo,
  WatchdogPreset,
  WatchdogRule,
  WatchdogStateSnapshot,
} from "../types/apex";

interface CpuCoresPageProps {
  topology: CpuTopology | null;
  usage: CpuUsageSnapshot | null;
  watchdog: WatchdogStateSnapshot | null;
  processes: RunningProcessInfo[];
  onRefreshTopology: () => void;
  onRefreshProcesses: () => void;
  onToggleWatchdog: (enabled: boolean) => void;
  onSaveRule: (rule: WatchdogRule) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
  onApplyPresetToPid: (pid: number, exeName: string, preset: WatchdogPreset) => Promise<string>;
}

const QUICK_GAME_PRESETS: Array<{
  label: string;
  exe_name: string;
  preset: WatchdogPreset;
  trigger_gaming_timer: boolean;
}> = [
  { label: "CS2", exe_name: "cs2.exe", preset: { type: "golden_cores", top_n: 4 }, trigger_gaming_timer: true },
  { label: "Valorant", exe_name: "VALORANT-Win64-Shipping.exe", preset: { type: "golden_cores", top_n: 4 }, trigger_gaming_timer: true },
  { label: "Dota 2", exe_name: "dota2.exe", preset: { type: "pure_physical" }, trigger_gaming_timer: true },
  { label: "Apex Legends", exe_name: "r5apex.exe", preset: { type: "pure_physical" }, trigger_gaming_timer: true },
  { label: "Fortnite", exe_name: "FortniteClient-Win64-Shipping.exe", preset: { type: "pure_physical" }, trigger_gaming_timer: true },
  { label: "Cyberpunk 2077", exe_name: "Cyberpunk2077.exe", preset: { type: "pure_physical" }, trigger_gaming_timer: true },
  { label: "Rust", exe_name: "RustClient.exe", preset: { type: "pure_physical" }, trigger_gaming_timer: true },
  { label: "PUBG", exe_name: "TslGame.exe", preset: { type: "pure_physical" }, trigger_gaming_timer: true },
  { label: "Discord (Фон)", exe_name: "Discord.exe", preset: { type: "background_offload" }, trigger_gaming_timer: false },
  { label: "Chrome (Фон)", exe_name: "chrome.exe", preset: { type: "background_offload" }, trigger_gaming_timer: false },
];

function formatPreset(preset: WatchdogPreset): string {
  switch (preset.type) {
    case "pure_physical":
      return "Pure Physical (без SMT)";
    case "golden_cores":
      return `Golden Cores (Топ ${preset.top_n})`;
    case "background_offload":
      return "Фоновая разгрузка (Offload)";
    case "custom":
      return `Вручную (${preset.logical_indices.length} потоков · ${preset.priority})`;
  }
}

export function CpuCoresPage({
  topology,
  usage,
  watchdog,
  processes,
  onRefreshTopology,
  onRefreshProcesses,
  onToggleWatchdog,
  onSaveRule,
  onDeleteRule,
  onApplyPresetToPid,
}: CpuCoresPageProps) {
  const [selectedCore, setSelectedCore] = useState<PhysicalCoreInfo | null>(null);
  const [exeInput, setExeInput] = useState("");
  const [presetType, setPresetType] = useState<WatchdogPreset["type"]>("pure_physical");
  const [goldenTopN, setGoldenTopN] = useState(4);
  const [customThreads, setCustomThreads] = useState<number[]>([0, 2, 4, 6]);
  const [customPriority, setCustomPriority] = useState<ProcessPriority>("high");
  const [triggerTimer, setTriggerTimer] = useState(true);
  const [procFilter, setProcFilter] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [rescanSpin, setRescanSpin] = useState(0);
  const [procSpin, setProcSpin] = useState(0);

  const usageByLogical = useMemo(() => {
    const map = new Map<number, { usage: number; dpc: number }>();
    if (usage) {
      for (const sample of usage.per_thread) {
        map.set(sample.logical_index, {
          usage: sample.usage_pct,
          dpc: sample.dpc_pct,
        });
      }
    }
    return map;
  }, [usage]);

  const coreByIndex = useMemo(() => {
    const map = new Map<number, PhysicalCoreInfo>();
    if (topology) {
      for (const c of topology.cores) {
        map.set(c.core_index, c);
      }
    }
    return map;
  }, [topology]);

  const savedExeSet = useMemo(() => {
    const set = new Set<string>();
    for (const r of watchdog?.rules ?? []) {
      set.add(r.exe_name.toLowerCase());
    }
    return set;
  }, [watchdog]);

  const filteredProcesses = useMemo(() => {
    const q = procFilter.trim().toLowerCase();
    return processes
      .filter((p) => !q || p.name.toLowerCase().includes(q) || String(p.pid).includes(q))
      .slice(0, 45);
  }, [processes, procFilter]);

  function buildCurrentPreset(): WatchdogPreset {
    if (presetType === "pure_physical") return { type: "pure_physical" };
    if (presetType === "golden_cores") return { type: "golden_cores", top_n: goldenTopN };
    if (presetType === "background_offload") return { type: "background_offload" };
    return {
      type: "custom",
      logical_indices: customThreads,
      priority: customPriority,
    };
  }

  async function handleAddRule(e: React.FormEvent) {
    e.preventDefault();
    if (!exeInput.trim()) return;
    const rule: WatchdogRule = {
      id: "",
      exe_name: exeInput.trim(),
      preset: buildCurrentPreset(),
      enabled: true,
      trigger_gaming_timer: triggerTimer,
      last_applied: null,
      last_pid: null,
    };
    await onSaveRule(rule);
    setFeedback(`Правило Watchdog для ${rule.exe_name} сохранено`);
    setExeInput("");
  }

  async function handleQuickPresetAdd(item: (typeof QUICK_GAME_PRESETS)[number]) {
    if (savedExeSet.has(item.exe_name.toLowerCase())) {
      setFeedback(`Правило для ${item.exe_name} уже добавлено`);
      return;
    }
    await onSaveRule({
      id: "",
      exe_name: item.exe_name,
      preset: item.preset,
      enabled: true,
      trigger_gaming_timer: item.trigger_gaming_timer,
      last_applied: null,
      last_pid: null,
    });
    setFeedback(`Добавлен пресет ${item.label} (${item.exe_name})`);
  }

  async function handleApplyNow(pid: number, exeName: string, preset: WatchdogPreset) {
    try {
      const res = await onApplyPresetToPid(pid, exeName, preset);
      setFeedback(res);
    } catch (err) {
      setFeedback(`Ошибка: ${String(err)}`);
    }
  }

  function toggleCustomThread(idx: number) {
    setCustomThreads((prev) =>
      prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx].sort((a, b) => a - b)
    );
  }

  const activeCore = selectedCore ?? topology?.cores[0] ?? null;

  return (
    <div className="space-y-6">
      {/* Header Summary Strip */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        <div className="xl:col-span-2 rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Cpu className="h-4 w-4 text-blue-400" />
              <span>Топология процессора</span>
            </div>
            <h2 className="text-base font-semibold text-zinc-100 mt-1 truncate">
              {topology?.brand_name ?? "Сканирование CPU..."}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-mono">
              <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-200">
                {topology?.physical_cores_count ?? 0} Физ. /{" "}
                {topology?.logical_threads_count ?? 0} Потоков
              </span>
              <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
                {topology?.p_core_count ?? 0} P-Cores
              </span>
              {(topology?.e_core_count ?? 0) > 0 && (
                <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                  {topology?.e_core_count} E-Cores
                </span>
              )}
              <span
                className={`px-2 py-0.5 rounded border ${
                  topology?.cppc_detected
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                    : "bg-zinc-800 text-zinc-400 border-zinc-700"
                }`}
              >
                {topology?.cppc_detected ? "CPPC2 / ITBM активен" : "Единый SchedulingClass"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <TechInfoTooltip
              spec={{
                title: "Топология CPU и CPPC2 Preferred Cores",
                mechanism:
                  "Запрашивает классы эффективности ядер, SMT-пары, L1/L2/L3 кэш-домены и ранги ACPI CPPC2 / Intel ITBM 3.0 напрямую у ядра Windows.",
                apiOrKey:
                  "kernel32.dll!GetSystemCpuSetInformation + GetLogicalProcessorInformationEx",
                safetyNote: "Запрос топологии только для чтения; драйверы не нужны.",
              }}
            />
            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => {
                setRescanSpin((n) => n + 1);
                onRefreshTopology();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:border-zinc-600"
            >
              <motion.span
                key={rescanSpin}
                initial={{ rotate: 0 }}
                animate={{ rotate: rescanSpin > 0 ? 360 : 0 }}
                transition={{ duration: 0.45, ease: APEX_EASE }}
                className="inline-flex"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </motion.span>
              <span>Обновить</span>
            </motion.button>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Общая нагрузка CPU</span>
            <TechInfoTooltip
              spec={{
                title: "Телеметрия потоков и DPC",
                mechanism:
                  "Вычисляет дельты времени Idle, User, Kernel и DPC по каждому логическому потоку в реальном времени.",
                apiOrKey: "ntdll.dll!NtQuerySystemInformation(SystemProcessorPerformanceInformation = 8)",
                safetyNote: "Стандартный user-mode запрос производительности NT.",
              }}
            />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
              {usage ? `${usage.total_usage_pct.toFixed(1)}%` : "0.0%"}
            </span>
            <span className="text-xs font-mono text-emerald-400">
              DPC {usage ? `${usage.avg_dpc_pct.toFixed(2)}%` : "0.00%"}
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-blue-400 transition-all duration-300"
              style={{ width: `${Math.min(100, usage?.total_usage_pct ?? 0)}%` }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Process Watchdog</span>
            <TechInfoTooltip
              spec={{
                title: "Демон Process Watchdog",
                mechanism:
                  "Каждые 2 секунды отслеживает запущенные процессы и автоматически назначает CPU Sets, маски affinity и приоритет процессам из правил.",
                apiOrKey:
                  "kernel32.dll!SetProcessDefaultCpuSets + SetProcessAffinityMask + SetPriorityClass",
                safetyNote: "Планирование только в user-mode; учитывает режим Dry-Run.",
              }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <span className="text-sm font-medium text-zinc-200">
              Правил активно: {watchdog?.rules.filter((r) => r.enabled).length ?? 0}
            </span>
            <button
              type="button"
              onClick={() => onToggleWatchdog(!(watchdog?.watchdog_enabled ?? false))}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                watchdog?.watchdog_enabled
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600"
              }`}
            >
              {watchdog?.watchdog_enabled ? "Демон ВКЛ" : "Демон ВЫКЛ"}
            </button>
          </div>
          <div className="mt-1 text-[11px] text-zinc-500 truncate">
            {watchdog?.active_gaming_rule_match
              ? `Активная игра: ${watchdog.active_gaming_rule_match}`
              : "Ожидание запущенных игр из правил"}
          </div>
        </div>
      </div>

      <AnimatedBanner show={Boolean(feedback)} tone="blue" className="flex items-center justify-between">
        <span className="font-mono">{feedback}</span>
        <button
          type="button"
          onClick={() => setFeedback(null)}
          className="text-blue-300 hover:text-white text-[11px]"
        >
          Скрыть
        </button>
      </AnimatedBanner>

      {/* Core Matrix grouped by CCD / L3 Cache Domain + Core Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 space-y-4">
          {(topology?.ccd_domains ?? []).map((ccd) => {
            const ccdCores = ccd.core_indices
              .map((idx) => coreByIndex.get(idx))
              .filter((c): c is PhysicalCoreInfo => Boolean(c));

            return (
              <div
                key={ccd.id}
                className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 space-y-3"
              >
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 text-blue-400" />
                    <span className="text-sm font-semibold text-zinc-100">
                      CCD / L3 Домен #{ccd.id}
                    </span>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                      L3: {(ccd.l3_cache_kb / 1024).toFixed(0)} МБ ({ccdCores.length} ядер)
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-amber-400" /> Золотое ядро
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-blue-400" /> P-Core
                    </span>
                    {topology?.is_hybrid && (
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-zinc-500" /> E-Core
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {ccdCores.map((core) => {
                    const isSelected = activeCore?.core_index === core.core_index;
                    return (
                      <motion.button
                        key={core.core_index}
                        type="button"
                        whileHover={{ y: -2 }}
                        whileTap={{ scale: 0.97 }}
                        transition={APEX_SPRING}
                        onClick={() => setSelectedCore(core)}
                        className={`text-left rounded-xl border p-3 transition ${
                          core.is_golden
                            ? isSelected
                              ? "border-amber-400 bg-amber-500/12 shadow-[0_0_20px_rgba(245,158,11,0.18)]"
                              : "border-amber-500/45 bg-amber-500/[0.06] hover:border-amber-400/80"
                            : isSelected
                              ? "border-blue-400 bg-blue-500/10"
                              : "border-white/[0.08] bg-[#0b0c10] hover:border-zinc-700"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-semibold font-mono text-zinc-100">
                            Ядро #{core.core_index}
                          </span>
                          {core.is_golden ? (
                            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                              <Crown className="h-2.5 w-2.5" />
                              Топ #{core.golden_rank}
                            </span>
                          ) : (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${
                                core.core_kind === "p_core"
                                  ? "bg-blue-500/15 text-blue-300"
                                  : "bg-zinc-800 text-zinc-400"
                              }`}
                            >
                              {core.core_kind === "p_core" ? "P-Core" : "E-Core"}
                            </span>
                          )}
                        </div>

                        <div className="mt-1.5 flex items-center justify-between text-[10.5px] font-mono text-zinc-400">
                          <span>CPPC #{core.cppc_rank}</span>
                          <span>Sched {core.scheduling_class}</span>
                        </div>

                        <div className="mt-2.5 space-y-1.5">
                          {core.threads.map((t) => {
                            const sample = usageByLogical.get(t.logical_index);
                            const pct = sample?.usage ?? 0;
                            return (
                              <div key={t.logical_index} className="space-y-0.5">
                                <div className="flex items-center justify-between text-[10px] font-mono">
                                  <span className="text-zinc-300">
                                    CPU {t.logical_index}{" "}
                                    <span className="text-zinc-500">
                                      {t.is_smt ? "(SMT)" : "(Физ)"}
                                    </span>
                                  </span>
                                  <span className="tabular-nums text-zinc-300">
                                    {pct.toFixed(0)}%
                                  </span>
                                </div>
                                <div className="h-1.5 w-full rounded-full bg-zinc-800/90 overflow-hidden">
                                  <div
                                    className={`h-full transition-all duration-300 ${
                                      core.is_golden
                                        ? "bg-amber-400"
                                        : t.is_smt
                                          ? "bg-indigo-400/80"
                                          : "bg-emerald-400"
                                    }`}
                                    style={{ width: `${Math.min(100, pct)}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </motion.button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Selected Core Inspector */}
        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <AnimatePresence mode="wait" initial={false}>
            {activeCore ? (
              <motion.div
                key={activeCore.core_index}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.16, ease: APEX_EASE }}
                className="space-y-4"
              >
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-zinc-500">
                      Инспектор ядра
                    </div>
                    <h3 className="text-base font-semibold text-zinc-100 mt-0.5">
                      Физическое ядро #{activeCore.core_index}
                    </h3>
                  </div>
                  {activeCore.is_golden && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 border border-amber-500/40 px-2.5 py-1 text-xs font-semibold text-amber-300">
                      <Sparkles className="h-3.5 w-3.5" />
                      Золотое #{activeCore.golden_rank}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">Ранг CPPC</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      #{activeCore.cppc_rank} из {topology?.physical_cores_count}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">Sched / Eff класс</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      {activeCore.scheduling_class} / {activeCore.efficiency_class}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">Кэш L1 / L2</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      {activeCore.l1_cache_kb} КБ / {activeCore.l2_cache_kb} КБ
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">L3 Домен / NUMA</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      CCD {activeCore.ccd_index} · NUMA {activeCore.numa_node_index}
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-zinc-300">Потоки и CpuSet ID</div>
                  {activeCore.threads.map((t) => {
                    const sample = usageByLogical.get(t.logical_index);
                    return (
                      <div
                        key={t.logical_index}
                        className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2 flex items-center justify-between text-xs font-mono"
                      >
                        <div>
                          <span className="text-zinc-100">CPU {t.logical_index}</span>
                          <span className="ml-2 text-zinc-500">
                            {t.is_smt ? "SMT-поток" : "Физический поток"}
                          </span>
                        </div>
                        <div className="text-right">
                          <div className="text-zinc-200">
                            CpuSet 0x{t.cpu_set_id.toString(16).toUpperCase()}
                          </div>
                          <div className="text-[10.5px] text-emerald-400">
                            Нагр. {(sample?.usage ?? 0).toFixed(1)}% · DPC{" "}
                            {(sample?.dpc ?? 0).toFixed(2)}%
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            ) : (
              <div className="text-xs text-zinc-500">Выберите ядро слева для инспекции.</div>
            )}
          </AnimatePresence>

          <div className="mt-4 pt-3 border-t border-white/[0.08] text-[11px] text-zinc-400 leading-relaxed">
            <strong className="text-zinc-200">Совет:</strong> не направляйте прерывания GPU на{" "}
            <code className="text-amber-300">CPU 0</code>. Используйте «Золотые ядра» для игр и
            выносите Discord / браузер на хвостовые потоки.
          </div>
        </div>
      </div>

      {/* Process Watchdog Rule Builder + Running Processes */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-5">
        {/* Rule Builder & Saved Rules */}
        <div className="xl:col-span-2 rounded-xl border border-white/[0.08] bg-[#101116] p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Правила Watchdog</h3>
              <p className="text-xs text-zinc-400">
                Авто-закрепление игр на P-ядрах или разгрузка фона
              </p>
            </div>
            <Zap className="h-4 w-4 text-blue-400" />
          </div>

          {/* One-Click Popular Game Presets */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-zinc-400">Быстрые пресеты игр (1 клик):</div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_GAME_PRESETS.map((item) => {
                const added = savedExeSet.has(item.exe_name.toLowerCase());
                return (
                  <motion.button
                    key={item.exe_name}
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={() => void handleQuickPresetAdd(item)}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${
                      added
                        ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
                        : "border-white/10 bg-[#0b0c10] text-zinc-300 hover:border-blue-500/45 hover:text-white"
                    }`}
                  >
                    {added ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Plus className="h-3 w-3 text-blue-400" />
                    )}
                    <span>{item.label}</span>
                  </motion.button>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={handleAddRule}
            className="space-y-3 border border-white/[0.08] rounded-lg p-3 bg-[#0b0c10]"
          >
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">
                Исполняемый файл (`.exe`)
              </label>
              <input
                type="text"
                value={exeInput}
                onChange={(e) => setExeInput(e.target.value)}
                placeholder="например cs2.exe, discord.exe"
                className="w-full rounded-lg border border-zinc-700 bg-[#090A0D] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">Пресет планирования</label>
              <select
                value={presetType}
                onChange={(e) => setPresetType(e.target.value as WatchdogPreset["type"])}
                className="w-full rounded-lg border border-zinc-700 bg-[#090A0D] px-3 py-1.5 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="pure_physical">Pure Physical (без SMT) · High Priority</option>
                <option value="golden_cores">Golden Cores (CPPC Топ-N) · High</option>
                <option value="background_offload">Фоновая разгрузка (E-Cores / хвост)</option>
                <option value="custom">Своя маска потоков</option>
              </select>
            </div>

            {presetType === "golden_cores" && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-400">Топ Golden P-Cores:</span>
                <input
                  type="number"
                  min={1}
                  max={topology?.p_core_count ?? 8}
                  value={goldenTopN}
                  onChange={(e) => setGoldenTopN(Number(e.target.value) || 2)}
                  className="w-20 rounded border border-zinc-700 bg-[#090A0D] px-2 py-1 text-xs font-mono text-zinc-100"
                />
              </div>
            )}

            {presetType === "custom" && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1">
                  {Array.from({ length: topology?.logical_threads_count ?? 8 }).map((_, idx) => {
                    const active = customThreads.includes(idx);
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => toggleCustomThread(idx)}
                        className={`px-2 py-0.5 rounded text-[10.5px] font-mono border ${
                          active
                            ? "border-blue-500 bg-blue-500/20 text-blue-200"
                            : "border-white/[0.08] bg-zinc-900 text-zinc-500"
                        }`}
                      >
                        {idx}
                      </button>
                    );
                  })}
                </div>
                <select
                  value={customPriority}
                  onChange={(e) => setCustomPriority(e.target.value as ProcessPriority)}
                  className="w-full rounded border border-zinc-700 bg-[#090A0D] px-2 py-1 text-xs text-zinc-200"
                >
                  <option value="high">Высокий (High)</option>
                  <option value="above_normal">Выше среднего (Above Normal)</option>
                  <option value="normal">Обычный (Normal)</option>
                  <option value="below_normal">Ниже среднего (Below Normal)</option>
                  <option value="idle">Низкий (Idle)</option>
                </select>
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-zinc-300">
              <span>Авто-таймер 0.5 мс при запуске процесса</span>
              <ToggleSwitch
                checked={triggerTimer}
                onChange={setTriggerTimer}
                accent="blue"
                ariaLabel="Авто-таймер 0.5 мс при запуске процесса"
              />
            </div>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-500/20 border border-blue-500/40 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-500/30"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Сохранить правило</span>
            </button>
          </form>

          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {(watchdog?.rules ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 text-center py-4 border border-dashed border-white/[0.08] rounded-lg">
                Правил пока нет — выберите пресет игры выше или процесс справа.
              </div>
            ) : (
              <AnimatePresence initial={false}>
                {watchdog?.rules.map((rule) => (
                  <motion.div
                    key={rule.id}
                    layout
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, x: -16, scale: 0.97 }}
                    transition={APEX_SPRING}
                    className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono font-semibold text-zinc-100 truncate">
                          {rule.exe_name}
                        </span>
                        {rule.trigger_gaming_timer && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300">
                            0.5мс
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate">
                        {formatPreset(rule.preset)}
                      </div>
                      {rule.last_applied && (
                        <div className="text-[10px] font-mono text-emerald-400 mt-0.5">
                          Применено: {rule.last_applied} (PID {rule.last_pid})
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteRule(rule.id)}
                      className="p-1.5 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                      title="Удалить правило"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </motion.div>
                ))}
              </AnimatePresence>
            )}
          </div>
        </div>

        {/* Live Running Processes Table */}
        <div className="xl:col-span-3 rounded-xl border border-white/[0.08] bg-[#101116] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Запущенные процессы</h3>
              <p className="text-xs text-zinc-400">
                Мгновенное применение CPU Sets / Affinity или выбор для правила
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={procFilter}
                  onChange={(e) => setProcFilter(e.target.value)}
                  placeholder="Поиск процесса или PID..."
                  className="rounded-lg border border-zinc-700 bg-[#090A0D] pl-8 pr-3 py-1 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => {
                  setProcSpin((n) => n + 1);
                  onRefreshProcesses();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-600"
              >
                <motion.span
                  key={procSpin}
                  initial={{ rotate: 0 }}
                  animate={{ rotate: procSpin > 0 ? 360 : 0 }}
                  transition={{ duration: 0.45, ease: APEX_EASE }}
                  className="inline-flex"
                >
                  <RefreshCw className="h-3 w-3" />
                </motion.span>
                <span>Обновить</span>
              </motion.button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-96 overflow-y-auto rounded-lg border border-white/[0.08]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#16161c] text-[11px] text-zinc-400 border-b border-white/[0.08]">
                <tr>
                  <th className="py-2 px-3 font-medium">Процесс</th>
                  <th className="py-2 px-2 font-medium">PID</th>
                  <th className="py-2 px-2 font-medium">ОЗУ</th>
                  <th className="py-2 px-2 font-medium">Приоритет</th>
                  <th className="py-2 px-2 font-medium">Маска</th>
                  <th className="py-2 px-3 font-medium text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {filteredProcesses.map((proc) => (
                  <tr key={proc.pid} className="hover:bg-zinc-900/60">
                    <td className="py-2 px-3 font-mono text-zinc-100 max-w-[180px] truncate">
                      <button
                        type="button"
                        onClick={() => setExeInput(proc.name)}
                        className="hover:text-blue-300 text-left truncate"
                        title="Нажмите, чтобы подставить в правило Watchdog"
                      >
                        {proc.name}
                      </button>
                    </td>
                    <td className="py-2 px-2 font-mono text-zinc-400 tabular-nums">{proc.pid}</td>
                    <td className="py-2 px-2 font-mono text-zinc-300 tabular-nums">
                      {proc.memory_mb.toFixed(0)} МБ
                    </td>
                    <td className="py-2 px-2 text-zinc-300">{proc.priority_label}</td>
                    <td className="py-2 px-2 font-mono text-zinc-400">
                      {proc.affinity_mask !== null
                        ? `0x${proc.affinity_mask.toString(16).toUpperCase()}`
                        : "Защищён"}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        onClick={() =>
                          handleApplyNow(proc.pid, proc.name, { type: "pure_physical" })
                        }
                        className="inline-flex items-center gap-1 rounded border border-blue-500/35 bg-blue-500/10 px-2 py-0.5 text-[10.5px] text-blue-300 hover:bg-blue-500/20"
                        title="Физические P-ядра (без SMT) + Высокий приоритет"
                      >
                        <Play className="h-2.5 w-2.5" /> Физ
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleApplyNow(proc.pid, proc.name, { type: "golden_cores", top_n: 4 })
                        }
                        className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10.5px] text-amber-300 hover:bg-amber-500/20"
                        title="Топ-4 CPPC2 Золотых ядра"
                      >
                        Gold
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleApplyNow(proc.pid, proc.name, { type: "background_offload" })
                        }
                        className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 text-[10.5px] text-zinc-300 hover:bg-zinc-700"
                        title="Вынести на E-ядра / хвостовые потоки"
                      >
                        Фон
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
