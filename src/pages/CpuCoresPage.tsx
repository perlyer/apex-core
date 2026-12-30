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
  AnimatedBanner,
  ToggleSwitch,
  registerOverlayEscape,
} from "../components/UiMotion";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  StatusDot,
  Tabs,
} from "../components/ui";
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
type CpuSubTab = "topology" | "watchdog";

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
      return "3D V-Cache CCD";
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
  const [subTab, setSubTab] = useState<CpuSubTab>("topology");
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
          t("Libraries and running processes refreshed", "Список игр и активных процессов обновлён")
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

  const appCounts = useMemo(
    () => ({
      all: mergedAppCatalog.length,
      games: mergedAppCatalog.filter((g) => g.launcher !== "App" || g.auto_recognized).length,
      running: mergedAppCatalog.filter(
        (g) => g.is_running || runningMetaByExe.has(g.exe_name.toLowerCase())
      ).length,
      added: mergedAppCatalog.filter((g) => ruleByExe.has(g.exe_name.toLowerCase())).length,
    }),
    [mergedAppCatalog, runningMetaByExe, ruleByExe]
  );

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
      rule.timer_ms_override === 0.5 ? "0.5" : rule.timer_ms_override === 1 ? "1.0" : ""
    );
    setPowerOverride(
      rule.power_plan_override === "high" || rule.power_plan_override === "keep"
        ? rule.power_plan_override
        : ""
    );
    setOffloadOverride(
      rule.offload_background === true ? "on" : rule.offload_background === false ? "off" : ""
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
      offload_background:
        offloadOverride === "on" ? true : offloadOverride === "off" ? false : null,
    };
    try {
      await onSaveRule(rule);
      setFeedback(
        t(
          `Watchdog rule saved for ${rule.exe_name}`,
          `Правило Watchdog для ${rule.exe_name} сохранено`
        )
      );
      setExeInput("");
      setTimerOverrideDraft("");
      setPowerOverride("");
      setOffloadOverride("");
    } catch (err) {
      setFeedback(
        t(`Failed to save rule: ${String(err)}`, `Ошибка сохранения правила: ${String(err)}`)
      );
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

  const activeRulesCount = watchdog?.rules.filter((r) => r.enabled).length ?? 0;

  return (
    <div className="space-y-4">
      {/* Header Summary Strip */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-3">
        <Card padding="md" className="xl:col-span-2 flex items-center justify-between gap-4 min-w-0">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs text-[var(--fg-secondary)]">
              <Cpu className="h-3.5 w-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <span>{t("Processor Topology", "Топология процессора")}</span>
            </div>
            <h2 className="apex-card-title text-[15px] text-[var(--fg-primary)] mt-1 truncate">
              {topology?.brand_name ?? t("Scanning CPU…", "Сканирование CPU…")}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge mono>
                {topology?.physical_cores_count ?? 0}C / {topology?.logical_threads_count ?? 0}T
              </Badge>
              <Badge tone="info" mono>
                {topology?.p_core_count ?? 0} P-Cores
              </Badge>
              {(topology?.e_core_count ?? 0) > 0 && (
                <Badge mono>{topology?.e_core_count} E-Cores</Badge>
              )}
              <Badge tone={topology?.cppc_detected ? "warn" : "neutral"} mono>
                {topology?.cppc_detected
                  ? t("CPPC2 / ITBM active", "CPPC2 / ITBM активен")
                  : t("Uniform SchedulingClass", "Единый SchedulingClass")}
              </Badge>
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
                safetyNote: t(
                  "Read-only topology query; no kernel driver required.",
                  "Запрос топологии только для чтения; драйверы не нужны."
                ),
              }}
            />
            <Button variant="secondary" size="xs" onClick={onRefreshTopology}>
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{t("Refresh", "Обновить")}</span>
            </Button>
          </div>
        </Card>

        <Card padding="md" className="flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between text-xs text-[var(--fg-secondary)]">
            <span>{t("Total CPU Load", "Общая нагрузка CPU")}</span>
            <TechInfoTooltip
              spec={{
                title: t("Per-Thread Load & DPC Telemetry", "Телеметрия потоков и DPC"),
                mechanism: t(
                  "Computes Idle, User, Kernel, and DPC delta times per logical hardware thread in real time.",
                  "Вычисляет дельты времени Idle, User, Kernel и DPC по каждому логическому потоку в реальном времени."
                ),
                apiOrKey: "ntdll.dll!NtQuerySystemInformation(SystemProcessorPerformanceInformation = 8)",
                safetyNote: t(
                  "Standard read-only NT performance counter query.",
                  "Стандартный user-mode запрос производительности NT."
                ),
              }}
            />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="text-xl font-semibold font-mono tabular-nums text-[var(--fg-primary)]">
              {usage ? `${usage.total_usage_pct.toFixed(1)}%` : "0.0%"}
            </span>
            <span className="text-xs font-mono tabular-nums text-[var(--accent-text)]">
              DPC {usage ? `${usage.avg_dpc_pct.toFixed(2)}%` : "0.00%"}
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--bg-inset)] overflow-hidden">
            <div
              className="h-full bg-[var(--accent)] transition-[width] duration-200"
              style={{ width: `${Math.min(100, usage?.total_usage_pct ?? 0)}%` }}
            />
          </div>
          {dpcHistory.length >= 2 &&
            (() => {
              const peak = Math.max(0.5, ...dpcHistory);
              const pts = dpcHistory
                .map((v, idx) => {
                  const x = (idx / Math.max(1, dpcHistory.length - 1)) * 120;
                  const y = 22 - Math.min(1, v / peak) * 19;
                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(" ");
              const hi =
                hoveredDpcIdx !== null && hoveredDpcIdx < dpcHistory.length ? hoveredDpcIdx : null;
              const hiX = hi !== null ? (hi / Math.max(1, dpcHistory.length - 1)) * 120 : 0;
              const hiY = hi !== null ? 22 - Math.min(1, dpcHistory[hi] / peak) * 19 : 0;
              return (
                <div className="mt-2 pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-mono text-[var(--fg-muted)] tabular-nums truncate">
                    {hi !== null
                      ? `-${dpcHistory.length - 1 - hi}s · ${dpcHistory[hi].toFixed(2)}%`
                      : `${t("60s DPC", "DPC 60с")} · Peak ${Math.max(...dpcHistory).toFixed(2)}%`}
                  </span>
                  <svg
                    viewBox="0 0 120 24"
                    className="w-24 h-5 overflow-visible cursor-crosshair shrink-0"
                    onMouseMove={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const rel = Math.max(
                        0,
                        Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))
                      );
                      setHoveredDpcIdx(Math.round(rel * (dpcHistory.length - 1)));
                    }}
                    onMouseLeave={() => setHoveredDpcIdx(null)}
                  >
                    <polyline
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="1.5"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      points={pts}
                    />
                    {hi !== null && (
                      <>
                        <line
                          x1={hiX}
                          x2={hiX}
                          y1={0}
                          y2={24}
                          stroke="var(--border-strong)"
                          strokeWidth="0.9"
                        />
                        <circle cx={hiX} cy={hiY} r="2.2" fill="var(--accent)" />
                      </>
                    )}
                  </svg>
                </div>
              );
            })()}
        </Card>

        <Card padding="md" className="flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between text-xs text-[var(--fg-secondary)]">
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
                safetyNote: t(
                  "User-mode scheduling only; respects Dry-Run mode.",
                  "Планирование только в user-mode; учитывает режим Dry-Run."
                ),
              }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--fg-primary)]">
              {t("Active rules:", "Правил:")}{" "}
              <span className="font-mono tabular-nums">{activeRulesCount}</span>
            </span>
            <Button
              variant={watchdog?.watchdog_enabled ? "success" : "secondary"}
              size="xs"
              onClick={() => onToggleWatchdog(!(watchdog?.watchdog_enabled ?? false))}
            >
              {watchdog?.watchdog_enabled ? t("Daemon ON", "Демон ВКЛ") : t("Daemon OFF", "Демон ВЫКЛ")}
            </Button>
          </div>
          <div className="mt-1.5 text-[11px] text-[var(--fg-muted)] truncate">
            {watchdog?.active_gaming_rule_match
              ? t(
                  `Active game: ${watchdog.active_gaming_rule_match}`,
                  `Активная игра: ${watchdog.active_gaming_rule_match}`
                )
              : t("Watching for rule-matched games", "Ожидание игр из списка правил")}
          </div>
        </Card>
      </div>

      <AnimatedBanner show={Boolean(feedback)} tone="emerald" className="flex items-center justify-between gap-3">
        <span className="font-mono truncate">{feedback}</span>
        <button
          type="button"
          onClick={() => setFeedback(null)}
          className="text-[11px] underline shrink-0"
        >
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      {/* Sub-tabs: Topology & Core Matrix vs Watchdog & Games */}
      <Tabs value={subTab} onValueChange={setSubTab}>
        <Tabs.List ariaLabel={t("CPU sections", "Разделы CPU")}>
          <Tabs.Trigger
            value="topology"
            icon={<Layers className="h-3.5 w-3.5" strokeWidth={1.65} />}
            badge={topology?.physical_cores_count ?? 0}
          >
            {t("Topology & Core Matrix", "Топология и ядра")}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="watchdog"
            icon={<Gamepad2 className="h-3.5 w-3.5" strokeWidth={1.65} />}
            badge={watchdog?.rules.length ?? 0}
          >
            {t("Watchdog Rules & Games", "Watchdog и игры")}
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Panel value="topology">
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div className="xl:col-span-2 space-y-4">
              {(topology?.ccd_domains ?? []).length === 0 ? (
                <EmptyState
                  icon={<Cpu className="h-5 w-5" strokeWidth={1.65} aria-hidden="true" />}
                  title={t("No CPU topology data available", "Данные о топологии CPU пока недоступны")}
                  description={t(
                    "Launch the desktop application to read live CCD / L3 cache domains and CPPC2 core rankings.",
                    "Запустите настольное приложение для чтения живой топологии CCD / L3 и рангов CPPC2."
                  )}
                />
              ) : (
                (topology?.ccd_domains ?? []).map((ccd) => {
                  const ccdCores = ccd.core_indices
                    .map((idx) => coreByIndex.get(idx))
                    .filter((c): c is PhysicalCoreInfo => Boolean(c));

                  return (
                    <Card key={ccd.id} padding="md" className="space-y-3">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Layers className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
                          <h3 className="apex-card-title text-sm text-[var(--fg-primary)]">
                            {t(`CCD / L3 Domain #${ccd.id}`, `CCD / L3 Домен #${ccd.id}`)}
                          </h3>
                          <Badge mono>
                            L3: {(ccd.l3_cache_kb / 1024).toFixed(0)}{" "}
                            {t(`MB (${ccdCores.length}C)`, `МБ (${ccdCores.length}Я)`)}
                          </Badge>
                          {ccd.is_vcache && (
                            <Badge tone="vcache" mono>
                              3D V-Cache
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-[var(--fg-muted)]">
                          <span className="inline-flex items-center gap-1">
                            <span className="h-2 w-2 rounded-full bg-[var(--status-warn)]" />
                            {t("Golden", "Золотое")}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="h-2 w-2 rounded-full bg-[var(--series-blue)]" />
                            P-Core
                          </span>
                          {topology?.is_hybrid && (
                            <span className="inline-flex items-center gap-1">
                              <span className="h-2 w-2 rounded-full bg-[var(--status-idle)]" />
                              E-Core
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                        {ccdCores.map((core) => {
                          const isSelected = activeCore?.core_index === core.core_index;
                          return (
                            <button
                              key={core.core_index}
                              type="button"
                              onClick={() => setSelectedCoreIndex(core.core_index)}
                              className={`text-left rounded-lg border p-3 min-w-0 ${
                                isSelected
                                  ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                  : core.is_golden
                                    ? "border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] hover:border-[var(--status-warn)]"
                                    : "border-[var(--border-default)] bg-[var(--bg-inset)] hover:border-[var(--border-strong)]"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-xs font-semibold font-mono text-[var(--fg-primary)]">
                                  {t(
                                    `Core #${core.display_index ?? core.core_index}`,
                                    `Ядро #${core.display_index ?? core.core_index}`
                                  )}
                                </span>
                                {core.is_golden ? (
                                  <Badge tone="warn" mono className="px-1.5 py-0 text-[10px]">
                                    <Crown className="h-2.5 w-2.5" aria-hidden="true" />
                                    #{core.golden_rank}
                                  </Badge>
                                ) : (
                                  <Badge
                                    tone={core.core_kind === "p_core" ? "info" : "neutral"}
                                    mono
                                    className="px-1.5 py-0 text-[10px]"
                                  >
                                    {core.core_kind === "p_core" ? "P" : "E"}
                                  </Badge>
                                )}
                              </div>

                              <div className="mt-1.5 flex items-center justify-between text-[10.5px] font-mono text-[var(--fg-muted)]">
                                <span>CPPC #{core.cppc_rank}</span>
                                <span>Sched {core.scheduling_class}</span>
                              </div>

                              <div className="mt-2.5 space-y-1.5">
                                {core.threads.map((th) => {
                                  const sample = usageByLogical.get(th.logical_index);
                                  const pct = sample?.usage ?? 0;
                                  return (
                                    <div key={th.logical_index} className="space-y-0.5">
                                      <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums">
                                        <span className="text-[var(--fg-secondary)]">
                                          CPU {th.logical_index}{" "}
                                          <span className="text-[var(--fg-muted)]">
                                            {th.is_smt ? "(SMT)" : t("(Phys)", "(Физ)")}
                                          </span>
                                        </span>
                                        <span className="text-[var(--fg-primary)]">
                                          {pct.toFixed(0)}%
                                        </span>
                                      </div>
                                      <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                                        <div
                                          className={`h-full transition-[width] duration-200 ${
                                            core.is_golden
                                              ? "bg-[var(--status-warn)]"
                                              : th.is_smt
                                                ? "bg-[var(--series-blue)]"
                                                : "bg-[var(--accent)]"
                                          }`}
                                          style={{ width: `${Math.min(100, pct)}%` }}
                                        />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </Card>
                  );
                })
              )}
            </div>

            {/* Selected Core Inspector */}
            <Card padding="md" className="flex flex-col justify-between">
              <AnimatePresence mode="wait" initial={false}>
                {activeCore ? (
                  <motion.div
                    key={activeCore.core_index}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.13, ease: APEX_EASE }}
                    className="space-y-4"
                  >
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3 gap-2">
                      <div className="min-w-0">
                        <div className="apex-micro-badge text-[var(--fg-muted)]">
                          {t("Core Inspector", "Инспектор ядра")}
                        </div>
                        <h3 className="apex-card-title text-[15px] text-[var(--fg-primary)] mt-0.5 truncate">
                          {t(
                            `Physical Core #${activeCore.display_index ?? activeCore.core_index}`,
                            `Физическое ядро #${activeCore.display_index ?? activeCore.core_index}`
                          )}
                        </h3>
                      </div>
                      {activeCore.is_golden && (
                        <Badge tone="warn">
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          {t(`Golden #${activeCore.golden_rank}`, `Золотое #${activeCore.golden_rank}`)}
                        </Badge>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <Card.Inset className="p-2.5">
                        <div className="text-[11px] text-[var(--fg-muted)]">{t("CPPC Rank", "Ранг CPPC")}</div>
                        <div className="font-mono font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                          #{activeCore.cppc_rank} / {topology?.physical_cores_count}
                        </div>
                      </Card.Inset>
                      <Card.Inset className="p-2.5">
                        <div className="text-[11px] text-[var(--fg-muted)]">{t("Sched / Eff", "Sched / Eff")}</div>
                        <div className="font-mono font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                          {activeCore.scheduling_class} / {activeCore.efficiency_class}
                        </div>
                      </Card.Inset>
                      <Card.Inset className="p-2.5">
                        <div className="text-[11px] text-[var(--fg-muted)]">{t("L1 / L2 Cache", "Кэш L1 / L2")}</div>
                        <div className="font-mono font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                          {activeCore.l1_cache_kb} / {activeCore.l2_cache_kb} {t("KB", "КБ")}
                        </div>
                      </Card.Inset>
                      <Card.Inset className="p-2.5">
                        <div className="text-[11px] text-[var(--fg-muted)]">{t("Domain / NUMA", "Домен / NUMA")}</div>
                        <div className="font-mono font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                          CCD {activeCore.ccd_index} · NUMA {activeCore.numa_node_index}
                        </div>
                      </Card.Inset>
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-medium text-[var(--fg-secondary)]">
                        {t("Threads & CpuSet ID", "Потоки и CpuSet ID")}
                      </div>
                      {activeCore.threads.map((th) => {
                        const sample = usageByLogical.get(th.logical_index);
                        return (
                          <Card.Inset
                            key={th.logical_index}
                            className="px-3 py-2 flex items-center justify-between text-xs font-mono tabular-nums"
                          >
                            <div>
                              <span className="text-[var(--fg-primary)]">CPU {th.logical_index}</span>
                              <span className="ml-2 font-sans text-[11px] text-[var(--fg-muted)]">
                                {th.is_smt ? t("SMT", "SMT") : t("Physical", "Физ.")}
                              </span>
                            </div>
                            <div className="text-right">
                              <div className="text-[var(--fg-primary)]">
                                0x{th.cpu_set_id.toString(16).toUpperCase()}
                              </div>
                              <div className="text-[10.5px] text-[var(--accent-text)]">
                                {(sample?.usage ?? 0).toFixed(1)}% · DPC {(sample?.dpc ?? 0).toFixed(2)}%
                              </div>
                            </div>
                          </Card.Inset>
                        );
                      })}
                    </div>
                  </motion.div>
                ) : (
                  <EmptyState
                    title={t("Select a core on the left to inspect.", "Выберите ядро слева для инспекции.")}
                  />
                )}
              </AnimatePresence>

              <div className="mt-4 pt-3 border-t border-[var(--border-subtle)] text-[11.5px] text-[var(--fg-secondary)] leading-relaxed">
                <strong className="text-[var(--fg-primary)]">{t("Tip:", "Совет:")}</strong>{" "}
                {t("avoid routing GPU interrupts to ", "не направляйте прерывания GPU на ")}
                <code className="text-[var(--status-warn-text)] font-mono">CPU 0</code>.{" "}
                {t(
                  "Pin games to Physical/Golden Cores and offload Discord or browsers to tail threads.",
                  "Закрепляйте игры на физических/золотых ядрах, а Discord и браузеры — на хвостовых потоках."
                )}
              </div>
            </Card>
          </div>
        </Tabs.Panel>

        <Tabs.Panel value="watchdog">
          <div className="grid grid-cols-1 xl:grid-cols-5 gap-4">
            {/* Left Column: Saved Rules + Manual Form */}
            <Card padding="md" className="xl:col-span-2 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="apex-card-title text-sm text-[var(--fg-primary)]">
                    {t("Saved Watchdog Rules", "Добавленные правила")}
                  </h3>
                  <p className="text-xs text-[var(--fg-secondary)]">
                    {t(
                      "Applied automatically when matching processes start",
                      "Применяются автоматически при запуске процесса"
                    )}
                  </p>
                </div>
                <Badge mono>{watchdog?.rules.length ?? 0}</Badge>
              </div>

              <div className="space-y-2 max-h-64 overflow-y-auto overscroll-contain pr-1">
                {(watchdog?.rules ?? []).length === 0 ? (
                  <EmptyState
                    title={t("No rules yet", "Правил пока нет")}
                    description={t(
                      "Pick any game or app on the right, or create a manual rule below.",
                      "Выберите игру или программу справа либо добавьте правило вручную ниже."
                    )}
                  />
                ) : (
                  watchdog?.rules.map((rule) => {
                    const iconUrl = iconByExe.get(rule.exe_name.toLowerCase());
                    return (
                      <Card.Inset
                        key={rule.id}
                        className={`p-2.5 flex items-center justify-between gap-2.5 ${
                          rule.enabled ? "" : "opacity-60"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="h-7 w-7 rounded-md bg-[var(--bg-surface)] border border-[var(--border-default)] flex items-center justify-center shrink-0 overflow-hidden">
                            {iconUrl ? (
                              <img src={iconUrl} alt="" className="h-5 w-5 object-contain" />
                            ) : rule.trigger_gaming_timer ? (
                              <Gamepad2 className="h-3.5 w-3.5 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
                            ) : (
                              <AppWindow className="h-3.5 w-3.5 text-[var(--fg-muted)]" strokeWidth={1.65} aria-hidden="true" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-mono font-semibold text-[var(--fg-primary)] truncate">
                                {rule.exe_name}
                              </span>
                              {rule.timer_ms_override != null ? (
                                <Badge tone="info" mono className="px-1.5 py-0 text-[10px]">
                                  {rule.timer_ms_override.toFixed(1)}ms
                                </Badge>
                              ) : (
                                rule.trigger_gaming_timer && (
                                  <Badge tone="accent" mono className="px-1.5 py-0 text-[10px]">
                                    0.5ms
                                  </Badge>
                                )
                              )}
                              {rule.power_plan_override === "high" && (
                                <Badge tone="warn" className="px-1.5 py-0 text-[10px]">
                                  High Perf
                                </Badge>
                              )}
                              {rule.power_plan_override === "keep" && (
                                <Badge className="px-1.5 py-0 text-[10px]">
                                  {t("OS Plan", "План ОС")}
                                </Badge>
                              )}
                              {rule.offload_background === false && (
                                <Badge tone="ok" className="px-1.5 py-0 text-[10px]">
                                  {t("No Offload", "Без разгр.")}
                                </Badge>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--fg-secondary)] truncate">
                              {formatPreset(rule.preset, isEn)}
                            </div>
                            {rule.last_applied && (
                              <div className="text-[10.5px] font-mono text-[var(--status-ok-text)] mt-0.5">
                                {t("Applied:", "Применено:")} {rule.last_applied} (PID {rule.last_pid})
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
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
                            accent="accent"
                            ariaLabel={t(
                              `Toggle rule ${rule.exe_name}`,
                              `Переключить правило ${rule.exe_name}`
                            )}
                          />
                          <IconButton
                            variant="ghost"
                            size="xs"
                            onClick={() => loadRuleIntoForm(rule)}
                            aria-label={t(`Edit rule ${rule.exe_name}`, `Редактировать правило ${rule.exe_name}`)}
                            title={t("Edit rule", "Редактировать правило")}
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            variant="ghost"
                            size="xs"
                            onClick={() => void onDeleteRule(rule.id)}
                            aria-label={t(`Delete rule ${rule.exe_name}`, `Удалить правило ${rule.exe_name}`)}
                            title={t("Delete rule", "Удалить правило")}
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                          </IconButton>
                        </div>
                      </Card.Inset>
                    );
                  })
                )}
              </div>

              <form onSubmit={handleAddRule} className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] p-3">
                <div className="text-xs font-semibold text-[var(--fg-primary)]">
                  {t("Manual / Custom Mask Rule", "Ручное правило / своя маска")}
                </div>

                <div>
                  <label htmlFor="watchdog-exe-input" className="block text-[11px] text-[var(--fg-secondary)] mb-1">
                    {t("Executable (.exe)", "Исполняемый файл (.exe)")}
                  </label>
                  <Input
                    id="watchdog-exe-input"
                    type="text"
                    spellCheck={false}
                    autoComplete="off"
                    value={exeInput}
                    onChange={(e) => setExeInput(e.target.value)}
                    placeholder={t("e.g. cs2.exe, discord.exe…", "например cs2.exe, discord.exe…")}
                  />
                </div>

                <div>
                  <label htmlFor="watchdog-preset-select" className="block text-[11px] text-[var(--fg-secondary)] mb-1">
                    {t("Scheduling Preset", "Пресет планирования")}
                  </label>
                  <Select
                    id="watchdog-preset-select"
                    value={presetType}
                    onChange={(e) => setPresetType(e.target.value as WatchdogPreset["type"])}
                    className="w-full"
                  >
                    <option value="pure_physical">
                      {t("Pure Physical (no SMT) · High Priority", "Pure Physical (без SMT) · High Priority")}
                    </option>
                    {topology?.has_vcache_ccd && (
                      <option value="vcache_ccd">3D V-Cache CCD · High Priority</option>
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
                  </Select>
                </div>

                {presetType === "golden_cores" && (
                  <div className="flex items-center justify-between text-xs gap-2">
                    <label htmlFor="watchdog-golden-topn" className="text-[var(--fg-secondary)]">
                      {t("Top Golden P-Cores:", "Топ Golden P-Cores:")}
                    </label>
                    <Input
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
                      className="w-20 font-mono"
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
                            className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                              active
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold"
                                : "border-[var(--border-default)] bg-[var(--bg-control)] text-[var(--fg-muted)]"
                            }`}
                          >
                            {idx}
                          </button>
                        );
                      })}
                    </div>
                    <Select
                      aria-label={t("Custom process priority", "Приоритет процесса")}
                      value={customPriority}
                      onChange={(e) => setCustomPriority(e.target.value as ProcessPriority)}
                      className="w-full"
                    >
                      <option value="high">High</option>
                      <option value="above_normal">Above Normal</option>
                      <option value="normal">Normal</option>
                      <option value="below_normal">Below Normal</option>
                      <option value="idle">Idle</option>
                    </Select>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-xs text-[var(--fg-primary)]">
                  <span>{t("Auto 0.5 ms timer on launch", "Авто-таймер 0.5 мс при запуске")}</span>
                  <ToggleSwitch
                    checked={triggerTimer}
                    onChange={setTriggerTimer}
                    accent="accent"
                    ariaLabel={t("Auto 0.5 ms timer on launch", "Авто-таймер 0.5 мс при запуске")}
                  />
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <Select
                    value={timerOverrideDraft}
                    onChange={(e) => setTimerOverrideDraft(e.target.value as "" | "0.5" | "1.0")}
                    aria-label={t("Per-game timer override", "Таймер для игры")}
                    className="h-7 px-1.5 text-[11px]"
                  >
                    <option value="">{t("Timer: Auto", "Таймер: авто")}</option>
                    <option value="0.5">0.5 ms</option>
                    <option value="1.0">1.0 ms</option>
                  </Select>
                  <Select
                    value={powerOverride}
                    onChange={(e) => setPowerOverride(e.target.value as "" | "high" | "keep")}
                    aria-label={t("Per-game power plan override", "Питание для игры")}
                    className="h-7 px-1.5 text-[11px]"
                  >
                    <option value="">{t("Plan: Auto", "План: авто")}</option>
                    <option value="high">High Perf</option>
                    <option value="keep">{t("OS Plan", "План ОС")}</option>
                  </Select>
                  <Select
                    value={offloadOverride}
                    onChange={(e) => setOffloadOverride(e.target.value as "" | "on" | "off")}
                    aria-label={t("Per-game background offload", "Разгрузка фона")}
                    className="h-7 px-1.5 text-[11px]"
                  >
                    <option value="">{t("Offload: Auto", "Фон: авто")}</option>
                    <option value="on">{t("Offload ON", "Фон ВКЛ")}</option>
                    <option value="off">{t("No Offload", "Без разгр.")}</option>
                  </Select>
                </div>

                <Button type="submit" variant="primary" size="sm" className="w-full">
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                  <span>{t("Save Rule", "Сохранить правило")}</span>
                </Button>
              </form>
            </Card>

            {/* Right Column: Games & Applications Picker */}
            <Card padding="md" className="xl:col-span-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="apex-card-title text-sm text-[var(--fg-primary)]">
                    {t("Games & Applications", "Игры и приложения")}
                  </h3>
                  <p className="text-xs text-[var(--fg-secondary)]">
                    {t(
                      "Installed Steam/Epic/Riot titles & live user apps — assign a preset in 1 click",
                      "Игры Steam/Epic/Riot и запущенные программы — назначение режима в 1 клик"
                    )}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={scanningGames}
                  onClick={() => void handleScanLibraries(false)}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${scanningGames ? "animate-spin" : ""}`}
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <span>{scanningGames ? t("Scanning…", "Поиск…") : t("Refresh", "Обновить")}</span>
                </Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search
                    className="h-3.5 w-3.5 text-[var(--fg-muted)] absolute left-2.5 top-2.5 pointer-events-none"
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <Input
                    type="text"
                    spellCheck={false}
                    autoComplete="off"
                    aria-label={t("Search games and applications", "Поиск игр и приложений")}
                    value={appFilter}
                    onChange={(e) => setAppFilter(e.target.value)}
                    placeholder={t(
                      "Search by name, .exe, or PID…",
                      "Поиск по названию, .exe или PID…"
                    )}
                    className="pl-8 pr-8"
                  />
                  {appFilter && (
                    <button
                      type="button"
                      onClick={() => setAppFilter("")}
                      aria-label={t("Clear search", "Очистить поиск")}
                      className="absolute right-2.5 top-2 text-[var(--fg-muted)] hover:text-[var(--fg-primary)]"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <SegmentedControl
                  size="xs"
                  value={appTab}
                  onChange={setAppTab}
                  ariaLabel={t("Filter applications", "Фильтр приложений")}
                  options={[
                    { value: "all", label: `${t("All", "Все")} ${appCounts.all}` },
                    { value: "games", label: `${t("Games", "Игры")} ${appCounts.games}` },
                    { value: "running", label: `${t("Running", "Актив.")} ${appCounts.running}` },
                    { value: "added", label: `${t("Added", "Правила")} ${appCounts.added}` },
                  ]}
                />
              </div>

              <div className="max-h-[470px] overflow-y-auto overscroll-contain space-y-1.5 pr-1">
                {filteredApps.length === 0 ? (
                  <EmptyState
                    title={t("No matching games or apps", "Ничего не найдено")}
                    description={t(
                      "Try clearing filters or type a PID or .exe name.",
                      "Сбросьте фильтр или введите .exe / PID."
                    )}
                  />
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
                        className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] hover:border-[var(--border-strong)] px-3 py-2"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="h-8 w-8 rounded-md bg-[var(--bg-surface)] border border-[var(--border-default)] flex items-center justify-center shrink-0 overflow-hidden">
                            {g.icon_data_url ? (
                              <img src={g.icon_data_url} alt="" className="h-6 w-6 object-contain" />
                            ) : g.launcher !== "App" ? (
                              <Gamepad2 className="h-4 w-4 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
                            ) : (
                              <AppWindow className="h-4 w-4 text-[var(--fg-muted)]" strokeWidth={1.65} aria-hidden="true" />
                            )}
                          </div>

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {isLive && <StatusDot tone="ok" />}
                              <span className="text-xs font-semibold text-[var(--fg-primary)] truncate">
                                {g.name}
                              </span>
                              <Badge mono className="px-1.5 py-0 text-[10px]">
                                {g.launcher}
                              </Badge>
                              {g.auto_recognized && (
                                <Badge tone="ok" mono className="px-1.5 py-0 text-[10px]">
                                  Auto
                                </Badge>
                              )}
                              {g.anti_cheat && (
                                <Badge
                                  tone="warn"
                                  mono
                                  className="px-1.5 py-0 text-[10px]"
                                  title={t(
                                    `Detected ${g.anti_cheat} anti-cheat (ApexCore keeps this process read-only / anti-cheat safe).`,
                                    `Обнаружен античит ${g.anti_cheat} (ApexCore не вмешивается в процесс, полностью безопасно).`
                                  )}
                                >
                                  {g.anti_cheat}
                                </Badge>
                              )}
                            </div>
                            <div className="font-mono text-[11px] text-[var(--fg-muted)] truncate mt-0.5 tabular-nums">
                              {g.exe_name}
                              {liveMeta
                                ? ` · PID ${liveMeta.pid} · ${liveMeta.memoryMb.toFixed(0)} ${t("MB", "МБ")}`
                                : ""}
                              {existingRule ? ` · ${formatPreset(existingRule.preset, isEn)}` : ""}
                            </div>
                          </div>
                        </div>

                        <Button
                          variant={existingRule ? "success" : "secondary"}
                          size="xs"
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
                          className="shrink-0"
                        >
                          {existingRule ? (
                            <Check className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span>{existingRule ? t("Added", "Добавлено") : t("Add", "Добавить")}</span>
                          <ChevronDown className="h-3.5 w-3.5 opacity-75" strokeWidth={1.65} aria-hidden="true" />
                        </Button>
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
                    className="z-[90] overflow-y-auto overscroll-contain rounded-lg apex-elevated p-1 text-left"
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
                      className="w-full text-left rounded-md px-2.5 py-1.5 text-xs text-[var(--fg-primary)] hover:bg-[var(--accent-soft)] flex items-center justify-between gap-2"
                    >
                      <span>Pure Physical</span>
                      <span className="text-[10px] font-mono text-[var(--fg-muted)]">No SMT</span>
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
                        className="w-full text-left rounded-md px-2.5 py-1.5 text-xs text-[var(--fg-primary)] hover:bg-[var(--series-vcache-bg)] flex items-center justify-between gap-2"
                      >
                        <span>3D V-Cache CCD</span>
                        <span className="text-[10px] font-mono text-[var(--series-vcache-text)]">X3D</span>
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
                      className="w-full text-left rounded-md px-2.5 py-1.5 text-xs text-[var(--fg-primary)] hover:bg-[var(--accent-soft)] flex items-center justify-between gap-2"
                    >
                      <span>{t("All P-Cores", "Все P-ядра")}</span>
                      <span className="text-[10px] font-mono text-[var(--accent-text)]">SMT ON</span>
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
                      className="w-full text-left rounded-md px-2.5 py-1.5 text-xs text-[var(--fg-primary)] hover:bg-[var(--status-warn-bg)] flex items-center justify-between gap-2"
                    >
                      <span>{t("Golden Cores (Top 4)", "Golden Cores (Топ-4)")}</span>
                      <span className="text-[10px] font-mono text-[var(--status-warn-text)]">CPPC2</span>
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
                      className="w-full text-left rounded-md px-2.5 py-1.5 text-xs text-[var(--fg-primary)] hover:bg-[var(--bg-control)] flex items-center justify-between gap-2"
                    >
                      <span>{t("Background Offload", "Разгрузка фона")}</span>
                      <span className="text-[10px] font-mono text-[var(--fg-muted)]">E-Cores</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setExeInput(openMenuApp.exeName);
                        setPresetType("custom");
                        setOpenMenuApp(null);
                      }}
                      className="w-full text-left rounded-md px-2.5 py-1.5 text-xs text-[var(--fg-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--fg-primary)] border-t border-[var(--border-subtle)] mt-1 pt-1.5"
                    >
                      {t("Custom thread mask…", "Своя маска потоков…")}
                    </button>
                  </div>,
                  document.body
                )}
            </Card>
          </div>
        </Tabs.Panel>
      </Tabs>
    </div>
  );
}
