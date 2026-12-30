import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AppWindow,
  Check,
  ChevronDown,
  Cpu,
  Crown,
  Gamepad2,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import {
  APEX_EASE,
  APEX_SPRING,
  AnimatedBanner,
  ToggleSwitch,
  registerOverlayEscape,
} from "../components/UiMotion";
import { useLang } from "../lib/i18n";
import type {
  CpuTopology,
  CpuUsageSnapshot,
  InstalledGameInfo,
  PhysicalCoreInfo,
  ProcessPriority,
  RunningProcessInfo,
  WatchdogPreset,
  WatchdogRule,
  WatchdogStateSnapshot,
} from "../types/apex";

type AppFilterTab = "all" | "games" | "running" | "added";
interface CpuCoresPageProps {
  topology: CpuTopology | null;
  usage: CpuUsageSnapshot | null;
  dpcHistory: number[];
  watchdog: WatchdogStateSnapshot | null;
  processes: RunningProcessInfo[];
  installedGames: InstalledGameInfo[];
  onRefreshTopology: () => void;
  onRefreshProcesses: () => void;
  onRefreshApps: () => Promise<void>;
  onToggleWatchdog: (enabled: boolean) => void;
  onSaveRule: (rule: WatchdogRule) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
  onApplyPresetToPid: (pid: number, exeName: string, preset: WatchdogPreset) => Promise<string>;
}

function formatPreset(preset: WatchdogPreset, isEn: boolean): string {
  switch (preset.type) {
    case "pure_physical":
      return isEn ? "Pure Physical (no SMT)" : "Pure Physical (без SMT)";
    case "vcache_ccd":
      return isEn ? "3D V-Cache CCD" : "3D V-Cache CCD";
    case "all_p_cores":
      return isEn ? "All P-Cores · SMT ON" : "Все P-ядра · SMT ВКЛ";
    case "golden_cores":
      return isEn ? `Golden Cores (Top ${preset.top_n})` : `Golden Cores (Топ ${preset.top_n})`;
    case "background_offload":
      return isEn ? "Background Offload" : "Фоновая разгрузка (Offload)";
    case "custom":
      return isEn
        ? `Custom (${preset.logical_indices.length} threads · ${preset.priority})`
        : `Вручную (${preset.logical_indices.length} потоков · ${preset.priority})`;
  }
}

export function CpuCoresPage({
  topology,
  usage,
  dpcHistory,
  watchdog,
  processes,
  installedGames,
  onRefreshTopology,
  onRefreshProcesses,
  onRefreshApps,
  onToggleWatchdog,
  onSaveRule,
  onDeleteRule,
  onApplyPresetToPid,
}: CpuCoresPageProps) {
  const { isEn, t } = useLang();
  const [selectedCoreIndex, setSelectedCoreIndex] = useState<number | null>(null);
  const [exeInput, setExeInput] = useState("");
  const [presetType, setPresetType] = useState<WatchdogPreset["type"]>("pure_physical");
  const [goldenTopNDraft, setGoldenTopNDraft] = useState("4");
  const [customThreads, setCustomThreads] = useState<number[]>([0, 2, 4, 6]);
  const [customPriority, setCustomPriority] = useState<ProcessPriority>("high");
  const [triggerTimer, setTriggerTimer] = useState(true);
  const [timerOverrideDraft, setTimerOverrideDraft] = useState<"" | "0.5" | "1.0">("");
  const [powerOverride, setPowerOverride] = useState<"" | "high" | "keep">("");
  const [offloadOverride, setOffloadOverride] = useState<"" | "on" | "off">("");
  const [appFilter, setAppFilter] = useState("");
  const [appTab, setAppTab] = useState<AppFilterTab>("all");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [rescanSpin, setRescanSpin] = useState(0);
  const [scanningGames, setScanningGames] = useState(false);
  const [openMenuApp, setOpenMenuApp] = useState<{ exeName: string; name: string } | null>(null);
  const [menuPos, setMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ top: 0, left: 0, width: 224, maxHeight: 280 });
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuPortalRef = useRef<HTMLDivElement | null>(null);
  const [hoveredDpcIdx, setHoveredDpcIdx] = useState<number | null>(null);

  // Clamp initial customThreads whenever topology changes
  useEffect(() => {
    const count = topology?.logical_threads_count ?? 0;
    if (count > 0) {
      setCustomThreads((prev) => prev.filter((idx) => idx < count));
    }
  }, [topology?.logical_threads_count]);

  async function handleScanLibraries(silent = false) {
    setScanningGames(true);
    try {
      await onRefreshApps();
      if (!silent) {
        onRefreshProcesses();
        setFeedback(
          t(
            `Libraries and running processes refreshed`,
            `Список игр и активных процессов обновлён`
          )
        );
      }
    } catch (err) {
      if (!silent) {
        setFeedback(t(`Scan error: ${String(err)}`, `Ошибка сканирования: ${String(err)}`));
      }
    } finally {
      setScanningGames(false);
    }
  }

  useEffect(() => {
    if (installedGames.length === 0) {
      void handleScanLibraries(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeMenuAndRestoreFocus = useCallback(() => {
    setOpenMenuApp(null);
    menuTriggerRef.current?.focus();
  }, []);

  const repositionMenu = useCallback(() => {
    const btn = menuTriggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.bottom < 0 || rect.top > vh) {
      setOpenMenuApp(null);
      return;
    }
    const margin = 12;
    const width = Math.min(224, Math.max(180, vw - margin * 2));
    const maxHeight = Math.max(140, vh - margin * 2);
    const menuH = Math.min(menuPortalRef.current?.offsetHeight ?? 200, maxHeight);
    const left = Math.max(margin, Math.min(rect.right - width, vw - width - margin));
    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openAbove = spaceBelow < menuH && spaceAbove > spaceBelow;
    const rawTop = openAbove ? rect.top - menuH - 6 : rect.bottom + 6;
    const top = Math.max(margin, Math.min(rawTop, Math.max(margin, vh - menuH - margin)));
    setMenuPos({ top, left, width, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!openMenuApp) return;
    repositionMenu();
    const raf = requestAnimationFrame(repositionMenu);
    return () => cancelAnimationFrame(raf);
  }, [openMenuApp, repositionMenu]);

  useEffect(() => {
    if (!openMenuApp) return;
    const unregisterEsc = registerOverlayEscape(closeMenuAndRestoreFocus);
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuTriggerRef.current?.contains(target)) return;
      if (menuPortalRef.current?.contains(target)) return;
      setOpenMenuApp(null);
    };
    const onScroll = (e: Event) => {
      if (menuPortalRef.current && e.target instanceof Node && menuPortalRef.current.contains(e.target)) {
        return;
      }
      repositionMenu();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", repositionMenu);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      unregisterEsc();
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", repositionMenu);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [openMenuApp, closeMenuAndRestoreFocus, repositionMenu]);

  const ruleByExe = useMemo(() => {
    const map = new Map<string, WatchdogRule>();
    for (const r of watchdog?.rules ?? []) {
      map.set(r.exe_name.toLowerCase(), r);
    }
    return map;
  }, [watchdog]);

  const iconByExe = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of installedGames) {
      if (g.icon_data_url) {
        map.set(g.exe_name.toLowerCase(), g.icon_data_url);
      }
    }
    return map;
  }, [installedGames]);

  const runningMetaByExe = useMemo(() => {
    const map = new Map<string, { pid: number; memoryMb: number }>();
    for (const p of processes) {
      const key = p.name.toLowerCase();
      const prev = map.get(key);
      if (prev) {
        prev.memoryMb += p.memory_mb;
      } else {
        map.set(key, { pid: p.pid, memoryMb: p.memory_mb });
      }
    }
    return map;
  }, [processes]);

  const mergedAppCatalog = useMemo(() => {
    const list: InstalledGameInfo[] = [...installedGames];
    const seen = new Set(list.map((g) => g.exe_name.toLowerCase()));
    for (const p of processes) {
      const lower = p.name.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      list.push({
        name: p.name.replace(/\.exe$/i, ""),
        exe_name: p.name,
        launcher: "App",
        install_dir: "",
        auto_recognized: false,
        has_watchdog_rule: ruleByExe.has(lower),
        icon_data_url: null,
        is_running: true,
      });
    }
    return list;
  }, [installedGames, processes, ruleByExe]);

  const appCounts = useMemo(() => {
    return {
      all: mergedAppCatalog.length,
      games: mergedAppCatalog.filter((g) => g.launcher !== "App" || g.auto_recognized).length,
      running: mergedAppCatalog.filter(
        (g) => g.is_running || runningMetaByExe.has(g.exe_name.toLowerCase())
      ).length,
      added: mergedAppCatalog.filter((g) => ruleByExe.has(g.exe_name.toLowerCase())).length,
    };
  }, [mergedAppCatalog, runningMetaByExe, ruleByExe]);

  const filteredApps = useMemo(() => {
    const q = appFilter.trim().toLowerCase();
    return mergedAppCatalog.filter((g) => {
      const lower = g.exe_name.toLowerCase();
      const meta = runningMetaByExe.get(lower);
      const isLive = g.is_running || Boolean(meta);
      const isGame = g.launcher !== "App" || g.auto_recognized;
      const isAdded = ruleByExe.has(lower);

      if (appTab === "games" && !isGame) return false;
      if (appTab === "running" && !isLive) return false;
      if (appTab === "added" && !isAdded) return false;

      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        lower.includes(q) ||
        (meta !== undefined && String(meta.pid).includes(q))
      );
    });
  }, [mergedAppCatalog, appFilter, appTab, runningMetaByExe, ruleByExe]);

  async function handleAssignPresetForExe(
    exeName: string,
    label: string,
    preset: WatchdogPreset,
    timerFlag: boolean
  ) {
    const existing = ruleByExe.get(exeName.toLowerCase());
    try {
      await onSaveRule({
        id: existing?.id ?? "",
        exe_name: exeName,
        preset,
        enabled: true,
        trigger_gaming_timer: timerFlag,
        last_applied: existing?.last_applied ?? null,
        last_pid: existing?.last_pid ?? null,
        timer_ms_override: existing?.timer_ms_override ?? null,
        power_plan_override: existing?.power_plan_override ?? null,
        offload_background: existing?.offload_background ?? null,
      });
      const liveMeta = runningMetaByExe.get(exeName.toLowerCase());
      if (liveMeta) {
        await onApplyPresetToPid(liveMeta.pid, exeName, preset).catch(() => null);
      }
      setOpenMenuApp(null);
      setFeedback(
        t(
          `Saved ${formatPreset(preset, true)} for ${label} (${exeName})`,
          `Назначено «${formatPreset(preset, false)}» для ${label} (${exeName})`
        )
      );
    } catch (err) {
      setOpenMenuApp(null);
      setFeedback(t(`Failed to save rule: ${String(err)}`, `Ошибка сохранения правила: ${String(err)}`));
    }
  }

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

  function buildCurrentPreset(): WatchdogPreset | null {
    if (presetType === "pure_physical") return { type: "pure_physical" };
    if (presetType === "vcache_ccd") return { type: "vcache_ccd" };
    if (presetType === "all_p_cores") return { type: "all_p_cores" };
    if (presetType === "golden_cores") {
      const maxP = topology?.p_core_count ?? 8;
      const parsed = Math.max(1, Math.min(maxP, parseInt(goldenTopNDraft, 10) || 2));
      return { type: "golden_cores", top_n: parsed };
    }
    if (presetType === "background_offload") return { type: "background_offload" };
    if (customThreads.length === 0) return null;
    return {
      type: "custom",
      logical_indices: customThreads,
      priority: customPriority,
    };
  }

  function loadRuleIntoForm(rule: WatchdogRule) {
    setExeInput(rule.exe_name);
    setPresetType(rule.preset.type);
    if (rule.preset.type === "golden_cores") {
      setGoldenTopNDraft(String(rule.preset.top_n));
    } else if (rule.preset.type === "custom") {
      setCustomThreads(rule.preset.logical_indices);
      setCustomPriority(rule.preset.priority);
    }
    setTriggerTimer(rule.trigger_gaming_timer);
    setTimerOverrideDraft(
      rule.timer_ms_override === 0.5
        ? "0.5"
        : rule.timer_ms_override === 1
          ? "1.0"
          : ""
    );
    setPowerOverride(
      rule.power_plan_override === "high" || rule.power_plan_override === "keep"
        ? rule.power_plan_override
        : ""
    );
    setOffloadOverride(
      rule.offload_background === true
        ? "on"
        : rule.offload_background === false
          ? "off"
          : ""
    );
  }

  async function handleAddRule(e: React.FormEvent) {
    e.preventDefault();
    if (!exeInput.trim()) return;
    const preset = buildCurrentPreset();
    if (!preset) {
      setFeedback(
        t(
          "Select at least one logical thread for custom affinity.",
          "Выберите хотя бы один логический поток для своей маски."
        )
      );
      return;
    }
    const rule: WatchdogRule = {
      id: "",
      exe_name: exeInput.trim(),
      preset,
      enabled: true,
      trigger_gaming_timer: triggerTimer,
      last_applied: null,
      last_pid: null,
      timer_ms_override: timerOverrideDraft ? Number(timerOverrideDraft) : null,
      power_plan_override: powerOverride || null,
      offload_background: offloadOverride === "on" ? true : offloadOverride === "off" ? false : null,
    };
    try {
      await onSaveRule(rule);
      setFeedback(
        t(`Watchdog rule saved for ${rule.exe_name}`, `Правило Watchdog для ${rule.exe_name} сохранено`)
      );
      setExeInput("");
      setTimerOverrideDraft("");
      setPowerOverride("");
      setOffloadOverride("");
    } catch (err) {
      setFeedback(t(`Failed to save rule: ${String(err)}`, `Ошибка сохранения правила: ${String(err)}`));
    }
  }

  function toggleCustomThread(idx: number) {
    setCustomThreads((prev) =>
      prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx].sort((a, b) => a - b)
    );
  }

  const activeCore =
    (selectedCoreIndex !== null ? coreByIndex.get(selectedCoreIndex) : undefined) ??
    topology?.cores[0] ??
    null;

  return (
    <div className="space-y-6">
      {/* Header Summary Strip */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        <div className="xl:col-span-2 rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Cpu className="h-4 w-4 text-blue-400" />
              <span>{t("Processor Topology", "Топология процессора")}</span>
            </div>
            <h2 className="text-base font-semibold text-zinc-100 mt-1 truncate">
              {topology?.brand_name ?? t("Scanning CPU...", "Сканирование CPU...")}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-mono">
              <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-200">
                {topology?.physical_cores_count ?? 0} {t("Cores", "Физ.")} /{" "}
                {topology?.logical_threads_count ?? 0} {t("Threads", "Потоков")}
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
                {topology?.cppc_detected
                  ? t("CPPC2 / ITBM active", "CPPC2 / ITBM активен")
                  : t("Uniform SchedulingClass", "Единый SchedulingClass")}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <TechInfoTooltip
              spec={{
                title: t("CPU Topology & CPPC2 Preferred Cores", "Топология CPU и CPPC2 Preferred Cores"),
                mechanism: t(
                  "Queries core efficiency classes, SMT pairs, L1/L2/L3 cache domains, and ACPI CPPC2 / Intel ITBM 3.0 rankings directly from the Windows kernel.",
                  "Запрашивает классы эффективности ядер, SMT-пары, L1/L2/L3 кэш-домены и ранги ACPI CPPC2 / Intel ITBM 3.0 напрямую у ядра Windows."
                ),
                apiOrKey:
                  "kernel32.dll!GetSystemCpuSetInformation + GetLogicalProcessorInformationEx",
                safetyNote: t("Read-only topology query; no kernel driver required.", "Запрос топологии только для чтения; драйверы не нужны."),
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
              <span>{t("Refresh", "Обновить")}</span>
            </motion.button>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>{t("Total CPU Load", "Общая нагрузка CPU")}</span>
            <TechInfoTooltip
              spec={{
                title: t("Per-Thread Load & DPC Telemetry", "Телеметрия потоков и DPC"),
                mechanism: t(
                  "Computes Idle, User, Kernel, and DPC delta times per logical hardware thread in real time.",
                  "Вычисляет дельты времени Idle, User, Kernel и DPC по каждому логическому потоку в реальном времени."
                ),
                apiOrKey: "ntdll.dll!NtQuerySystemInformation(SystemProcessorPerformanceInformation = 8)",
                safetyNote: t("Standard read-only NT performance counter query.", "Стандартный user-mode запрос производительности NT."),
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
          {dpcHistory.length >= 2 && (() => {
            const peak = Math.max(0.5, ...dpcHistory);
            const pts = dpcHistory
              .map((v, idx) => {
                const x = (idx / Math.max(1, dpcHistory.length - 1)) * 120;
                const y = 22 - Math.min(1, v / peak) * 19;
                return `${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(" ");
            const hi = hoveredDpcIdx !== null && hoveredDpcIdx < dpcHistory.length ? hoveredDpcIdx : null;
            const hiX = hi !== null ? (hi / Math.max(1, dpcHistory.length - 1)) * 120 : 0;
            const hiY = hi !== null ? 22 - Math.min(1, dpcHistory[hi] / peak) * 19 : 0;
            return (
              <div className="mt-2.5 pt-2 border-t border-white/[0.06] flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono text-zinc-500 tabular-nums">
                  {hi !== null
                    ? `-${dpcHistory.length - 1 - hi}s · ${dpcHistory[hi].toFixed(2)}%`
                    : `${t("60s DPC", "DPC 60с")} · Peak ${Math.max(...dpcHistory).toFixed(2)}%`}
                </span>
                <svg
                  viewBox="0 0 120 24"
                  className="w-28 h-5 overflow-visible cursor-crosshair"
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const rel = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                    setHoveredDpcIdx(Math.round(rel * (dpcHistory.length - 1)));
                  }}
                  onMouseLeave={() => setHoveredDpcIdx(null)}
                >
                  <polyline
                    fill="none"
                    stroke="#34d399"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={pts}
                  />
                  {hi !== null && (
                    <>
                      <line x1={hiX} x2={hiX} y1={0} y2={24} stroke="rgba(255,255,255,0.25)" strokeWidth="0.8" />
                      <circle cx={hiX} cy={hiY} r="2.2" fill="#34d399" />
                    </>
                  )}
                </svg>
              </div>
            );
          })()}
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Process Watchdog</span>
            <TechInfoTooltip
              spec={{
                title: t("Process Watchdog Daemon", "Демон Process Watchdog"),
                mechanism: t(
                  "Scans running processes every 2 seconds and automatically enforces CPU Sets, affinity masks, and process priority according to your rules.",
                  "Каждые 2 секунды отслеживает запущенные процессы и автоматически назначает CPU Sets, маски affinity и приоритет процессам из правил."
                ),
                apiOrKey:
                  "kernel32.dll!SetProcessDefaultCpuSets + SetProcessAffinityMask + SetPriorityClass",
                safetyNote: t("User-mode scheduling only; respects Dry-Run mode.", "Планирование только в user-mode; учитывает режим Dry-Run."),
              }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between">
            <span className="text-sm font-medium text-zinc-200">
              {t("Active rules:", "Правил активно:")} {watchdog?.rules.filter((r) => r.enabled).length ?? 0}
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
              {watchdog?.watchdog_enabled ? t("Daemon ON", "Демон ВКЛ") : t("Daemon OFF", "Демон ВЫКЛ")}
            </button>
          </div>
          <div className="mt-1 text-[11px] text-zinc-500 truncate">
            {watchdog?.active_gaming_rule_match
              ? t(`Active game: ${watchdog.active_gaming_rule_match}`, `Активная игра: ${watchdog.active_gaming_rule_match}`)
              : t("Watching for rule-matched games", "Ожидание запущенных игр из правил")}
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
          {t("Hide", "Скрыть")}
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
                      {t(`CCD / L3 Domain #${ccd.id}`, `CCD / L3 Домен #${ccd.id}`)}
                    </span>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                      L3: {(ccd.l3_cache_kb / 1024).toFixed(0)} {t(`MB (${ccdCores.length} cores)`, `МБ (${ccdCores.length} ядер)`)}
                    </span>
                    {ccd.is_vcache && (
                      <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-violet-500/20 text-violet-300 border border-violet-500/35">
                        3D V-Cache
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-amber-400" /> {t("Golden Core", "Золотое ядро")}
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
                        onClick={() => setSelectedCoreIndex(core.core_index)}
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
                            {t(
                              `Core #${core.display_index ?? core.core_index}`,
                              `Ядро #${core.display_index ?? core.core_index}`
                            )}
                          </span>
                          {core.is_golden ? (
                            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                              <Crown className="h-2.5 w-2.5" />
                              {t(`Top #${core.golden_rank}`, `Топ #${core.golden_rank}`)}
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
                          {core.threads.map((th) => {
                            const sample = usageByLogical.get(th.logical_index);
                            const pct = sample?.usage ?? 0;
                            return (
                              <div key={th.logical_index} className="space-y-0.5">
                                <div className="flex items-center justify-between text-[10px] font-mono">
                                  <span className="text-zinc-300">
                                    CPU {th.logical_index}{" "}
                                    <span className="text-zinc-500">
                                      {th.is_smt ? "(SMT)" : t("(Phys)", "(Физ)")}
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
                                        : th.is_smt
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
                      {t("Core Inspector", "Инспектор ядра")}
                    </div>
                    <h3 className="text-base font-semibold text-zinc-100 mt-0.5">
                      {t(
                        `Physical Core #${activeCore.display_index ?? activeCore.core_index}`,
                        `Физическое ядро #${activeCore.display_index ?? activeCore.core_index}`
                      )}
                    </h3>
                  </div>
                  {activeCore.is_golden && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 border border-amber-500/40 px-2.5 py-1 text-xs font-semibold text-amber-300">
                      <Sparkles className="h-3.5 w-3.5" />
                      {t(`Golden #${activeCore.golden_rank}`, `Золотое #${activeCore.golden_rank}`)}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">{t("CPPC Rank", "Ранг CPPC")}</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      #{activeCore.cppc_rank} {t("of", "из")} {topology?.physical_cores_count}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">{t("Sched / Eff Class", "Sched / Eff класс")}</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      {activeCore.scheduling_class} / {activeCore.efficiency_class}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">{t("L1 / L2 Cache", "Кэш L1 / L2")}</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      {activeCore.l1_cache_kb} {t("KB", "КБ")} / {activeCore.l2_cache_kb} {t("KB", "КБ")}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-2.5">
                    <div className="text-zinc-500 text-[11px]">{t("L3 Domain / NUMA", "L3 Домен / NUMA")}</div>
                    <div className="font-mono font-semibold text-zinc-100 mt-0.5">
                      CCD {activeCore.ccd_index} · NUMA {activeCore.numa_node_index}
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-zinc-300">
                    {t("Threads & CpuSet ID", "Потоки и CpuSet ID")}
                  </div>
                  {activeCore.threads.map((th) => {
                    const sample = usageByLogical.get(th.logical_index);
                    return (
                      <div
                        key={th.logical_index}
                        className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2 flex items-center justify-between text-xs font-mono"
                      >
                        <div>
                          <span className="text-zinc-100">CPU {th.logical_index}</span>
                          <span className="ml-2 text-zinc-500">
                            {th.is_smt ? t("SMT Thread", "SMT-поток") : t("Physical Thread", "Физический поток")}
                          </span>
                        </div>
                        <div className="text-right">
                          <div className="text-zinc-200">
                            CpuSet 0x{th.cpu_set_id.toString(16).toUpperCase()}
                          </div>
                          <div className="text-[10.5px] text-emerald-400">
                            {t("Load", "Нагр.")} {(sample?.usage ?? 0).toFixed(1)}% · DPC{" "}
                            {(sample?.dpc ?? 0).toFixed(2)}%
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            ) : (
              <div className="text-xs text-zinc-500">
                {t("Select a core on the left to inspect.", "Выберите ядро слева для инспекции.")}
              </div>
            )}
          </AnimatePresence>

          <div className="mt-4 pt-3 border-t border-white/[0.08] text-[11px] text-zinc-400 leading-relaxed">
            <strong className="text-zinc-200">{t("Tip:", "Совет:")}</strong>{" "}
            {t(
              "avoid routing GPU interrupts to ",
              "не направляйте прерывания GPU на "
            )}
            <code className="text-amber-300">CPU 0</code>.{" "}
            {t(
              "Pin games to Physical/Golden Cores and offload Discord / browsers to tail threads.",
              "Используйте «Золотые ядра» для игр и выносите Discord / браузер на хвостовые потоки."
            )}
          </div>
        </div>
      </div>

      {/* Saved Watchdog Rules (with icons) + Spacious Games & Apps Scanner */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-5">
        {/* Left Column: Added / Saved Rules + Custom Rule Form */}
        <div className="xl:col-span-2 rounded-xl border border-white/[0.08] bg-[#101116] p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                {t("Added Rules (Watchdog)", "Добавленные правила")}
              </h3>
              <p className="text-xs text-zinc-400">
                {t(
                  "Active rules applied automatically when processes start",
                  "Активные правила, применяемые автоматически при запуске"
                )}
              </p>
            </div>
            <span className="px-2 py-0.5 rounded bg-white/[0.06] text-[11px] font-mono text-zinc-300">
              {watchdog?.rules.length ?? 0}
            </span>
          </div>

          {/* Saved Rules List with Native Icons */}
          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {(watchdog?.rules ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 text-center py-5 border border-dashed border-white/[0.08] rounded-lg">
                {t(
                  "No rules yet — choose any game or app on the right.",
                  "Правил пока нет — выберите игру или программу справа."
                )}
              </div>
            ) : (
              <AnimatePresence initial={false}>
                {watchdog?.rules.map((rule) => {
                  const iconUrl = iconByExe.get(rule.exe_name.toLowerCase());
                  return (
                    <motion.div
                      key={rule.id}
                      layout
                      initial={{ opacity: 0, y: 6, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, x: -16, scale: 0.97 }}
                      transition={APEX_SPRING}
                      className={`rounded-lg border p-2.5 flex items-center justify-between gap-2.5 transition-opacity ${
                        rule.enabled
                          ? "border-white/[0.08] bg-[#0b0c10]"
                          : "border-white/[0.05] bg-[#0b0c10]/60 opacity-60"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="h-7 w-7 rounded-md bg-[#090A0D] border border-white/[0.08] flex items-center justify-center shrink-0 overflow-hidden">
                          {iconUrl ? (
                            <img
                              src={iconUrl}
                              alt={rule.exe_name}
                              className="h-5 w-5 object-contain"
                            />
                          ) : rule.trigger_gaming_timer ? (
                            <Gamepad2 className="h-3.5 w-3.5 text-blue-400" />
                          ) : (
                            <AppWindow className="h-3.5 w-3.5 text-zinc-400" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-mono font-semibold text-zinc-100 truncate">
                              {rule.exe_name}
                            </span>
                            {rule.timer_ms_override != null ? (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 font-mono shrink-0">
                                {rule.timer_ms_override.toFixed(1)}ms
                              </span>
                            ) : (
                              rule.trigger_gaming_timer && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 shrink-0">
                                  {t("0.5ms", "0.5мс")}
                                </span>
                              )
                            )}
                            {rule.power_plan_override === "high" && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 shrink-0">
                                High Perf
                              </span>
                            )}
                            {rule.power_plan_override === "keep" && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-700/60 text-zinc-300 shrink-0">
                                {t("OS Plan", "План ОС")}
                              </span>
                            )}
                            {rule.offload_background === false && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 shrink-0">
                                {t("No Offload", "Без разгр.")}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate">
                            {formatPreset(rule.preset, isEn)}
                          </div>
                          {rule.last_applied && (
                            <div className="text-[10px] font-mono text-emerald-400 mt-0.5">
                              {t("Applied:", "Применено:")} {rule.last_applied} (PID {rule.last_pid})
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <ToggleSwitch
                          checked={rule.enabled}
                          onChange={(next) => {
                            void onSaveRule({ ...rule, enabled: next }).catch((err) =>
                              setFeedback(
                                t(
                                  `Failed to update rule: ${String(err)}`,
                                  `Ошибка обновления правила: ${String(err)}`
                                )
                              )
                            );
                          }}
                          accent="emerald"
                          ariaLabel={t(
                            `Toggle rule ${rule.exe_name}`,
                            `Переключить правило ${rule.exe_name}`
                          )}
                        />
                        <button
                          type="button"
                          onClick={() => loadRuleIntoForm(rule)}
                          aria-label={t(`Edit rule ${rule.exe_name}`, `Редактировать правило ${rule.exe_name}`)}
                          className="p-1.5 rounded text-zinc-500 hover:text-blue-300 hover:bg-blue-500/10"
                          title={t("Edit rule", "Редактировать правило")}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteRule(rule.id)}
                          aria-label={t(`Delete rule ${rule.exe_name}`, `Удалить правило ${rule.exe_name}`)}
                          className="p-1.5 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                          title={t("Delete rule", "Удалить правило")}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            )}
          </div>

          <form
            onSubmit={handleAddRule}
            className="space-y-3 border border-white/[0.08] rounded-lg p-3 bg-[#0b0c10]"
          >
            <div className="text-[11px] font-medium text-zinc-300">
              {t("Manual / Custom Mask Rule", "Ручное правило / своя маска")}
            </div>
            <div>
              <label htmlFor="watchdog-exe-input" className="block text-[11px] text-zinc-400 mb-1">
                {t("Executable (.exe)", "Исполняемый файл (.exe)")}
              </label>
              <input
                id="watchdog-exe-input"
                type="text"
                value={exeInput}
                onChange={(e) => setExeInput(e.target.value)}
                placeholder={t("e.g. cs2.exe, discord.exe", "например cs2.exe, discord.exe")}
                className="w-full rounded-lg border border-zinc-700 bg-[#090A0D] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="watchdog-preset-select" className="block text-[11px] text-zinc-400 mb-1">
                {t("Scheduling Preset", "Пресет планирования")}
              </label>
              <select
                id="watchdog-preset-select"
                value={presetType}
                onChange={(e) => setPresetType(e.target.value as WatchdogPreset["type"])}
                className="w-full rounded-lg border border-zinc-700 bg-[#090A0D] px-3 py-1.5 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="pure_physical">
                  {t("Pure Physical (no SMT) · High Priority", "Pure Physical (без SMT) · High Priority")}
                </option>
                {topology?.has_vcache_ccd && (
                  <option value="vcache_ccd">
                    {t("3D V-Cache CCD · High Priority", "3D V-Cache CCD · High Priority")}
                  </option>
                )}
                <option value="all_p_cores">
                  {t("All P-Cores · SMT ON · High Priority", "Все P-ядра · SMT ВКЛ · High Priority")}
                </option>
                <option value="golden_cores">
                  {t("Golden Cores (CPPC Top-N) · High", "Golden Cores (CPPC Топ-N) · High")}
                </option>
                <option value="background_offload">
                  {t("Background Offload (E-Cores / tail)", "Фоновая разгрузка (E-Cores / хвост)")}
                </option>
                <option value="custom">{t("Custom thread mask", "Своя маска потоков")}</option>
              </select>
            </div>

            {presetType === "golden_cores" && (
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="watchdog-golden-topn" className="text-zinc-400">
                  {t("Top Golden P-Cores:", "Топ Golden P-Cores:")}
                </label>
                <input
                  id="watchdog-golden-topn"
                  type="number"
                  min={1}
                  max={topology?.p_core_count ?? 8}
                  value={goldenTopNDraft}
                  onChange={(e) => setGoldenTopNDraft(e.target.value)}
                  onBlur={() => {
                    const maxP = topology?.p_core_count ?? 8;
                    const clamped = Math.max(1, Math.min(maxP, parseInt(goldenTopNDraft, 10) || 2));
                    setGoldenTopNDraft(String(clamped));
                  }}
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
                  aria-label={t("Custom process priority", "Приоритет процесса")}
                  value={customPriority}
                  onChange={(e) => setCustomPriority(e.target.value as ProcessPriority)}
                  className="w-full rounded border border-zinc-700 bg-[#090A0D] px-2 py-1 text-xs text-zinc-200"
                >
                  <option value="high">High</option>
                  <option value="above_normal">Above Normal</option>
                  <option value="normal">Normal</option>
                  <option value="below_normal">Below Normal</option>
                  <option value="idle">Idle</option>
                </select>
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-zinc-300">
              <span>{t("Auto 0.5 ms timer on launch", "Авто-таймер 0.5 мс при запуске процесса")}</span>
              <ToggleSwitch
                checked={triggerTimer}
                onChange={setTriggerTimer}
                accent="blue"
                ariaLabel={t("Auto 0.5 ms timer on launch", "Авто-таймер 0.5 мс при запуске процесса")}
              />
            </div>

            <div className="grid grid-cols-3 gap-1.5 pt-1">
              <select
                value={timerOverrideDraft}
                onChange={(e) => setTimerOverrideDraft(e.target.value as "" | "0.5" | "1.0")}
                aria-label={t("Per-game timer override", "Таймер для игры")}
                className="rounded border border-zinc-700 bg-[#090A0D] px-1.5 py-1 text-[10.5px] text-zinc-200 focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t("Timer: Default", "Таймер: авто")}</option>
                <option value="0.5">0.5 ms</option>
                <option value="1.0">1.0 ms</option>
              </select>
              <select
                value={powerOverride}
                onChange={(e) => setPowerOverride(e.target.value as "" | "high" | "keep")}
                aria-label={t("Per-game power plan override", "Питание для игры")}
                className="rounded border border-zinc-700 bg-[#090A0D] px-1.5 py-1 text-[10.5px] text-zinc-200 focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t("Plan: Default", "План: авто")}</option>
                <option value="high">High Perf</option>
                <option value="keep">{t("Keep OS Plan", "План ОС")}</option>
              </select>
              <select
                value={offloadOverride}
                onChange={(e) => setOffloadOverride(e.target.value as "" | "on" | "off")}
                aria-label={t("Per-game background offload", "Разгрузка фона")}
                className="rounded border border-zinc-700 bg-[#090A0D] px-1.5 py-1 text-[10.5px] text-zinc-200 focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t("Offload: Auto", "Фон: авто")}</option>
                <option value="on">{t("Offload ON", "Фон ВКЛ")}</option>
                <option value="off">{t("No Offload", "Без разгр.")}</option>
              </select>
            </div>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-500/20 border border-blue-500/40 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-500/30"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t("Save Rule", "Сохранить правило")}</span>
            </button>
          </form>
        </div>

        {/* Right Column: Spacious Games & Running Apps Picker with Icons + Search + Filters */}
        <div className="xl:col-span-3 rounded-xl border border-white/[0.08] bg-[#101116] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                {t("Games & Applications", "Игры и приложения")}
              </h3>
              <p className="text-xs text-zinc-400">
                {t(
                  "Installed Steam/Epic/Riot titles & live user apps with native icons — pick a preset or apply live",
                  "Игры Steam/Epic/Riot и запущенные программы с иконками — выбор режима в 1 клик"
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={scanningGames}
              onClick={() => void handleScanLibraries(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:border-blue-500/45 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanningGames ? "animate-spin" : ""}`} />
              <span>{scanningGames ? t("Scanning...", "Поиск...") : t("Refresh", "Обновить")}</span>
            </button>
          </div>

          {/* Search Input + Quick Filter Pills */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-3 top-2" aria-hidden="true" />
              <input
                type="text"
                aria-label={t("Search games and applications", "Поиск игр и приложений")}
                value={appFilter}
                onChange={(e) => setAppFilter(e.target.value)}
                placeholder={t(
                  "Search by name, .exe, or PID...",
                  "Поиск по названию, .exe или PID..."
                )}
                className="w-full rounded-lg border border-zinc-700 bg-[#090A0D] pl-8 pr-8 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
              {appFilter && (
                <button
                  type="button"
                  onClick={() => setAppFilter("")}
                  aria-label={t("Clear search", "Очистить поиск")}
                  className="absolute right-2.5 top-2 text-zinc-500 hover:text-zinc-200"
                  title={t("Clear search", "Очистить поиск")}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#090A0D] p-0.5 text-[11px]">
              {(
                [
                  { id: "all", label: t("All", "Все"), count: appCounts.all },
                  { id: "games", label: t("Games", "Игры"), count: appCounts.games },
                  { id: "running", label: t("Running", "Активные"), count: appCounts.running },
                  { id: "added", label: t("Added", "В списке"), count: appCounts.added },
                ] as const
              ).map((tab) => {
                const active = appTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAppTab(tab.id)}
                    className={`relative px-2.5 py-1 rounded-md transition-colors flex items-center gap-1.5 ${
                      active ? "text-zinc-100 font-semibold" : "text-zinc-500 hover:text-zinc-300"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="app-filter-pill"
                        transition={APEX_SPRING}
                        className="absolute inset-0 rounded-md bg-white/10"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                    <span className="relative z-10 font-mono text-[10px] opacity-70">
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Spacious Cards List */}
          <div className="max-h-[470px] overflow-y-auto space-y-1.5 pr-1">
            {filteredApps.length === 0 ? (
              <div className="py-10 text-center text-xs text-zinc-500 border border-dashed border-white/[0.08] rounded-lg">
                {t(
                  "No matching games or apps — try clearing filters or type a PID / .exe.",
                  "Ничего не найдено — сбросьте фильтр или введите .exe / PID."
                )}
              </div>
            ) : (
              filteredApps.map((g) => {
                const lower = g.exe_name.toLowerCase();
                const existingRule = ruleByExe.get(lower);
                const liveMeta = runningMetaByExe.get(lower);
                const isLive = g.is_running || Boolean(liveMeta);
                const menuOpen = openMenuApp?.exeName === g.exe_name;

                return (
                  <div
                    key={`${g.launcher}-${g.exe_name}`}
                    className="relative flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-[#0b0c10] hover:border-white/[0.15] px-3 py-2 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-8 w-8 rounded-lg bg-[#090A0D] border border-white/[0.08] flex items-center justify-center shrink-0 overflow-hidden">
                        {g.icon_data_url ? (
                          <img
                            src={g.icon_data_url}
                            alt={g.name}
                            className="h-6 w-6 object-contain"
                          />
                        ) : g.launcher !== "App" ? (
                          <Gamepad2 className="h-4 w-4 text-blue-400" />
                        ) : (
                          <AppWindow className="h-4 w-4 text-zinc-400" />
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {isLive && (
                            <span
                              className="h-2 w-2 rounded-full bg-emerald-400 shrink-0"
                              title={t("Currently running", "Сейчас запущено")}
                            />
                          )}
                          <span className="text-xs font-semibold text-zinc-100 truncate">
                            {g.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-400 shrink-0">
                            {g.launcher}
                          </span>
                          {g.auto_recognized && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-[10px] font-mono text-emerald-300 shrink-0">
                              Auto
                            </span>
                          )}
                          {g.anti_cheat && (
                            <span
                              className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-mono text-amber-300 shrink-0"
                              title={t(
                                `Detected ${g.anti_cheat} anti-cheat in game folder (ApexCore will keep this process read-only / anti-cheat safe).`,
                                `В папке игры обнаружен античит ${g.anti_cheat} (ApexCore не вмешивается в процесс, полностью безопасно).`
                              )}
                            >
                              {g.anti_cheat}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10.5px] text-zinc-500 truncate mt-0.5">
                          {g.exe_name}
                          {liveMeta
                            ? ` · PID ${liveMeta.pid} · ${liveMeta.memoryMb.toFixed(0)} ${t("MB", "МБ")}`
                            : ""}
                          {existingRule
                            ? ` · ${formatPreset(existingRule.preset, isEn)}`
                            : ""}
                        </div>
                      </div>
                    </div>

                    <div className="relative shrink-0">
                      <button
                        type="button"
                        aria-expanded={menuOpen}
                        aria-haspopup="menu"
                        onClick={(e) => {
                          if (menuOpen) {
                            setOpenMenuApp(null);
                          } else {
                            menuTriggerRef.current = e.currentTarget;
                            setOpenMenuApp({ exeName: g.exe_name, name: g.name });
                          }
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs border transition-colors ${
                          existingRule
                            ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20"
                            : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
                        }`}
                      >
                        {existingRule ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Plus className="h-3.5 w-3.5 text-blue-300" aria-hidden="true" />
                        )}
                        <span>
                          {existingRule ? t("Added", "Добавлено") : t("Add", "Добавить")}
                        </span>
                        <ChevronDown className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          {openMenuApp &&
            typeof document !== "undefined" &&
            createPortal(
              <div
                ref={menuPortalRef}
                role="menu"
                aria-label={t(`Preset menu for ${openMenuApp.name}`, `Пресеты для ${openMenuApp.name}`)}
                style={{
                  position: "fixed",
                  top: menuPos.top,
                  left: menuPos.left,
                  width: menuPos.width,
                  maxHeight: menuPos.maxHeight,
                }}
                className="z-[90] overflow-y-auto overscroll-contain rounded-lg border border-zinc-700 bg-[#15161d] p-1 shadow-2xl shadow-black/80 text-left"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleAssignPresetForExe(
                      openMenuApp.exeName,
                      openMenuApp.name,
                      { type: "pure_physical" },
                      true
                    )
                  }
                  className="w-full text-left rounded px-2.5 py-1.5 text-[11px] text-zinc-200 hover:bg-blue-500/20 hover:text-white flex items-center justify-between"
                >
                  <span>Pure Physical</span>
                  <span className="text-[9.5px] font-mono text-zinc-400">High · No SMT</span>
                </button>
                {topology?.has_vcache_ccd && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      void handleAssignPresetForExe(
                        openMenuApp.exeName,
                        openMenuApp.name,
                        { type: "vcache_ccd" },
                        true
                      )
                    }
                    className="w-full text-left rounded px-2.5 py-1.5 text-[11px] text-zinc-200 hover:bg-violet-500/20 hover:text-violet-200 flex items-center justify-between"
                  >
                    <span>3D V-Cache CCD</span>
                    <span className="text-[9.5px] font-mono text-violet-400/90">X3D</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleAssignPresetForExe(
                      openMenuApp.exeName,
                      openMenuApp.name,
                      { type: "all_p_cores" },
                      true
                    )
                  }
                  className="w-full text-left rounded px-2.5 py-1.5 text-[11px] text-zinc-200 hover:bg-emerald-500/20 hover:text-emerald-200 flex items-center justify-between"
                >
                  <span>{t("All P-Cores", "Все P-ядра")}</span>
                  <span className="text-[9.5px] font-mono text-emerald-400/80">SMT ON</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleAssignPresetForExe(
                      openMenuApp.exeName,
                      openMenuApp.name,
                      { type: "golden_cores", top_n: 4 },
                      true
                    )
                  }
                  className="w-full text-left rounded px-2.5 py-1.5 text-[11px] text-zinc-200 hover:bg-amber-500/20 hover:text-amber-200 flex items-center justify-between"
                >
                  <span>{t("Golden Cores (Top 4)", "Golden Cores (Топ-4)")}</span>
                  <span className="text-[9.5px] font-mono text-amber-400/80">CPPC2</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleAssignPresetForExe(
                      openMenuApp.exeName,
                      openMenuApp.name,
                      { type: "background_offload" },
                      false
                    )
                  }
                  className="w-full text-left rounded px-2.5 py-1.5 text-[11px] text-zinc-200 hover:bg-zinc-800 flex items-center justify-between"
                >
                  <span>{t("Background Offload", "Разгрузка фона")}</span>
                  <span className="text-[9.5px] font-mono text-zinc-400">E-Cores</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExeInput(openMenuApp.exeName);
                    setPresetType("custom");
                    setOpenMenuApp(null);
                  }}
                  className="w-full text-left rounded px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800 border-t border-white/[0.06] mt-0.5 pt-1.5"
                >
                  {t("Custom thread mask...", "Своя маска потоков...")}
                </button>
              </div>,
              document.body
            )}
        </div>
      </div>
    </div>
  );
}
