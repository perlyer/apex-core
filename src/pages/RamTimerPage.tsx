import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Activity, Clock, Gauge, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import { AnimatedBanner, ToggleSwitch } from "../components/UiMotion";
import { useLang } from "../lib/i18n";
import type {
  AutoPurgeConfig,
  MemorySnapshot,
  PurgeMode,
  PurgeResult,
  RegistryActionOutcome,
  TimerResolutionInfo,
} from "../types/apex";

interface RamTimerPageProps {
  memory: MemorySnapshot | null;
  history: MemorySnapshot[];
  autoPurge: AutoPurgeConfig | null;
  timer: TimerResolutionInfo | null;
  onPurge: (mode: PurgeMode) => Promise<PurgeResult>;
  onSaveAutoPurge: (cfg: AutoPurgeConfig) => Promise<AutoPurgeConfig>;
  onSetTimer: (desiredMs: number, enable: boolean, reason: string) => Promise<TimerResolutionInfo>;
  onToggleAutoTimerForGames: (enabled: boolean) => Promise<TimerResolutionInfo>;
  onToggleGlobalTimer: (enable: boolean) => Promise<RegistryActionOutcome>;
}

function buildPolyline(values: number[], maxVal: number, width: number, height: number): string {
  if (values.length === 0) return "";
  const safeMax = Math.max(maxVal, 1);
  return values
    .map((v, i) => {
      const x = values.length === 1 ? width : (i / (values.length - 1)) * width;
      const y = height - (Math.min(Math.max(v, 0), safeMax) / safeMax) * (height - 8) - 4;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function RamTimerPage({
  memory,
  history,
  autoPurge,
  timer,
  onPurge,
  onSaveAutoPurge,
  onSetTimer,
  onToggleAutoTimerForGames,
  onToggleGlobalTimer,
}: RamTimerPageProps) {
  const { t } = useLang();
  const [purgeBanner, setPurgeBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyPurge, setBusyPurge] = useState<PurgeMode | null>(null);
  const [busyGuard, setBusyGuard] = useState(false);
  const [busyTimer, setBusyTimer] = useState(false);
  const [busyGlobalTimer, setBusyGlobalTimer] = useState(false);
  const [standbyDraft, setStandbyDraft] = useState<string>(
    String(autoPurge?.standby_threshold_mb ?? 4096)
  );
  const [freeDraft, setFreeDraft] = useState<string>(String(autoPurge?.free_threshold_mb ?? 1024));
  const [cooldownDraft, setCooldownDraft] = useState<string>(
    String(autoPurge?.cooldown_secs ?? 60)
  );
  const [customTimerMs, setCustomTimerMs] = useState<number>(timer?.requested_ms ?? 0.5);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    if (!autoPurge) return;
    setStandbyDraft(String(autoPurge.standby_threshold_mb));
    setFreeDraft(String(autoPurge.free_threshold_mb));
    setCooldownDraft(String(autoPurge.cooldown_secs));
  }, [autoPurge]);

  useEffect(() => {
    if (timer?.active_by_apexcore && timer.requested_ms != null) {
      setCustomTimerMs(timer.requested_ms >= 0.9 ? 1.0 : 0.5);
    }
  }, [timer?.active_by_apexcore, timer?.requested_ms]);

  const effectiveCfg: AutoPurgeConfig = useMemo(() => {
    const parsedStandby = Number(standbyDraft);
    const parsedFree = Number(freeDraft);
    const parsedCooldown = Number(cooldownDraft);
    return {
      enabled: autoPurge?.enabled ?? false,
      standby_threshold_mb:
        Number.isFinite(parsedStandby) && parsedStandby >= 256
          ? Math.round(parsedStandby)
          : autoPurge?.standby_threshold_mb ?? 4096,
      free_threshold_mb:
        Number.isFinite(parsedFree) && parsedFree >= 128
          ? Math.round(parsedFree)
          : autoPurge?.free_threshold_mb ?? 1024,
      cooldown_secs:
        Number.isFinite(parsedCooldown) && parsedCooldown >= 10
          ? Math.round(parsedCooldown)
          : autoPurge?.cooldown_secs ?? 60,
      auto_during_watched_games: autoPurge?.auto_during_watched_games ?? true,
    };
  }, [autoPurge, standbyDraft, freeDraft, cooldownDraft]);

  const totalMb = Math.max(memory?.total_mb ?? 1, 1);
  // Windows counts Modified pages inside Active/In-Use on GlobalMemoryStatusEx;
  // subtract modified_mb for the segmented bar so segments never exceed 100%.
  const activeInUseMb = Math.max(0, (memory?.in_use_mb ?? 0) - (memory?.modified_mb ?? 0));
  const rawStandbyMb = memory?.standby_total_mb ?? 0;
  const rawModifiedMb = memory?.modified_mb ?? 0;
  const rawFreeMb = memory?.free_mb ?? 0;
  const barSum = Math.max(totalMb, activeInUseMb + rawStandbyMb + rawModifiedMb + rawFreeMb);
  const inUsePct = Number(((activeInUseMb / barSum) * 100).toFixed(2));
  const standbyPct = Number(((rawStandbyMb / barSum) * 100).toFixed(2));
  const modifiedPct = Number(((rawModifiedMb / barSum) * 100).toFixed(2));
  const freePct =
    rawFreeMb > 0
      ? Math.max(0, Number((100 - inUsePct - standbyPct - modifiedPct).toFixed(2)))
      : 0;

  const triggerReady =
    memory !== null &&
    memory.pdh_available !== false &&
    memory.standby_total_mb > effectiveCfg.standby_threshold_mb &&
    memory.free_mb < effectiveCfg.free_threshold_mb;

  async function runPurge(mode: PurgeMode) {
    setErrorMsg(null);
    setBusyPurge(mode);
    try {
      const res = await onPurge(mode);
      setPurgeBanner(res.message);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyPurge(null);
    }
  }

  async function saveGuard(nextEnabled?: boolean) {
    if (busyGuard) return;
    setErrorMsg(null);
    setBusyGuard(true);
    try {
      const saved = await onSaveAutoPurge({
        ...effectiveCfg,
        enabled: nextEnabled ?? effectiveCfg.enabled,
      });
      setStandbyDraft(String(saved.standby_threshold_mb));
      setFreeDraft(String(saved.free_threshold_mb));
      setCooldownDraft(String(saved.cooldown_secs));
      setPurgeBanner(
        t(
          `Smart Auto-Purge thresholds saved (enabled=${saved.enabled}, Standby > ${saved.standby_threshold_mb} MB AND Free < ${saved.free_threshold_mb} MB)`,
          `Пороги Smart Auto-Purge сохранены (вкл=${saved.enabled}, Standby > ${saved.standby_threshold_mb} МБ И Free < ${saved.free_threshold_mb} МБ)`
        )
      );
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyGuard(false);
    }
  }

  async function handleTimerToggle(enable: boolean, ms: number) {
    if (busyTimer) return;
    setErrorMsg(null);
    setBusyTimer(true);
    try {
      await onSetTimer(
        ms,
        enable,
        enable
          ? t(`Manual hold ${ms.toFixed(3)} ms`, `Ручное удержание ${ms.toFixed(3)} мс`)
          : t("Manual release", "Ручной сброс")
      );
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyTimer(false);
    }
  }

  async function handleAutoTimerToggle(next: boolean) {
    if (busyTimer) return;
    setErrorMsg(null);
    setBusyTimer(true);
    try {
      await onToggleAutoTimerForGames(next);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyTimer(false);
    }
  }

  async function handleGlobalTimerToggle() {
    if (busyGlobalTimer) return;
    setErrorMsg(null);
    setBusyGlobalTimer(true);
    try {
      const next = !(timer?.global_timer_requests_enabled ?? false);
      const out = await onToggleGlobalTimer(next);
      setPurgeBanner(out.message);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyGlobalTimer(false);
    }
  }

  const inUseSeries = history.map((h) => h.in_use_mb);
  const standbySeries = history.map((h) => h.standby_total_mb);
  const hoveredSnap = hoverIdx !== null ? history[hoverIdx] ?? null : null;

  return (
    <div className="space-y-6">
      <AnimatedBanner show={Boolean(purgeBanner)} tone="blue" className="flex items-center justify-between gap-3">
        <span className="font-mono">{purgeBanner}</span>
        <button type="button" onClick={() => setPurgeBanner(null)} className="underline text-[11px] shrink-0">
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      <AnimatedBanner show={Boolean(errorMsg)} tone="red" className="flex items-center justify-between gap-3">
        <span>{errorMsg}</span>
        <button type="button" onClick={() => setErrorMsg(null)} className="underline text-[11px] shrink-0">
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      {memory && memory.pdh_available === false && (
        <AnimatedBanner show tone="amber">
          {t(
            "Windows PDH memory counters are unavailable — Smart Auto-Purge is paused automatically to prevent false triggers.",
            "Счётчики памяти PDH Windows недоступны — умный Auto-Purge поставлен на паузу во избежание ложных срабатываний."
          )}
        </AnimatedBanner>
      )}

      {/* RAM Breakdown & Live Timeline */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Activity className="h-4 w-4 text-emerald-400" />
              <span>
                {t(
                  "Physical Memory Allocation (PDH + GlobalMemoryStatusEx)",
                  "Распределение физической памяти (PDH + GlobalMemoryStatusEx)"
                )}
              </span>
            </div>
            <h2 className="text-lg font-semibold text-zinc-100 mt-1 font-mono tabular-nums">
              {memory
                ? `${(memory.total_mb / 1024).toFixed(1)} ${t("GB", "ГБ")} (${memory.total_mb} ${t("MB", "МБ")})`
                : t("Scanning...", "Сканирование...")}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <TechInfoTooltip
              spec={{
                title: t("Memory Page Lists & Standby Cache", "Списки страниц памяти и Standby-кэш"),
                mechanism: t(
                  "Reads active memory load via GlobalMemoryStatusEx and exact kernel page-list counters (Standby Core/Normal/Reserve, Modified, Free & Zero) via locale-independent English PDH counters.",
                  "Считывает занятую память через GlobalMemoryStatusEx и точные размеры списков страниц ядра (Standby Core/Normal/Reserve, Modified, Free & Zero) через английские PDH-счётчики."
                ),
                apiOrKey:
                  "kernel32!GlobalMemoryStatusEx + pdh!PdhAddEnglishCounterW(\\Memory\\Standby Cache * Bytes)",
                safetyNote: t(
                  "Read-only telemetry; works consistently across all Windows UI locales.",
                  "Телеметрия только для чтения; работает на любой локали Windows."
                ),
              }}
            />
            <span className="px-2.5 py-1 rounded-lg bg-zinc-900 border border-white/[0.08] text-xs font-mono text-zinc-200">
              {t("Used:", "Занято:")} {memory?.memory_load_pct ?? 0}%
            </span>
          </div>
        </div>

        {/* Segmented Composition Bar (normalized <= 100%) */}
        <div className="space-y-2">
          <div className="h-4 w-full rounded-lg bg-zinc-900 border border-white/[0.08] overflow-hidden flex">
            <div
              className="bg-blue-500 transition-all duration-300"
              style={{ width: `${inUsePct.toFixed(2)}%` }}
              title={t(`In Use (excl. Modified): ${activeInUseMb} MB`, `Активна (без Modified): ${activeInUseMb} МБ`)}
            />
            <div
              className="bg-amber-400 transition-all duration-300"
              style={{ width: `${standbyPct.toFixed(2)}%` }}
              title={t(`Standby Cache: ${rawStandbyMb} MB`, `Standby кэш: ${rawStandbyMb} МБ`)}
            />
            <div
              className="bg-rose-400 transition-all duration-300"
              style={{ width: `${modifiedPct.toFixed(2)}%` }}
              title={`Modified: ${rawModifiedMb} ${t("MB", "МБ")}`}
            />
            <div
              className="bg-emerald-400 transition-all duration-300"
              style={{ width: `${freePct.toFixed(2)}%` }}
              title={t(`Free & Zero: ${rawFreeMb} MB`, `Свободно (Free & Zero): ${rawFreeMb} МБ`)}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-3">
              <div className="flex items-center gap-1.5 text-zinc-400">
                <span className="h-2 w-2 rounded-full bg-blue-500" /> {t("In Use", "Активная (In Use)")}
              </div>
              <div className="font-mono font-semibold text-zinc-100 mt-1 tabular-nums">
                {memory?.in_use_mb ?? 0} {t("MB", "МБ")}
              </div>
            </div>
            <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-3">
              <div className="flex items-center gap-1.5 text-zinc-400">
                <span className="h-2 w-2 rounded-full bg-amber-400" /> {t("Standby Cache", "Standby кэш")}
              </div>
              <div className="font-mono font-semibold text-amber-300 mt-1 tabular-nums">
                {rawStandbyMb} {t("MB", "МБ")}
              </div>
              <div className="text-[10px] font-mono text-zinc-500 mt-0.5">
                C:{memory?.standby_core_mb ?? 0} · N:{memory?.standby_normal_mb ?? 0} · R:
                {memory?.standby_reserve_mb ?? 0}
              </div>
            </div>
            <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-3">
              <div className="flex items-center gap-1.5 text-zinc-400">
                <span className="h-2 w-2 rounded-full bg-rose-400" /> {t("Modified List", "Modified список")}
              </div>
              <div className="font-mono font-semibold text-zinc-100 mt-1 tabular-nums">
                {rawModifiedMb} {t("MB", "МБ")}
              </div>
            </div>
            <div className="rounded-lg bg-[#0b0c10] border border-white/[0.08] p-3">
              <div className="flex items-center gap-1.5 text-zinc-400">
                <span className="h-2 w-2 rounded-full bg-emerald-400" /> {t("Free & Zero", "Свободно (Free)")}
              </div>
              <div className="font-mono font-semibold text-emerald-300 mt-1 tabular-nums">
                {rawFreeMb} {t("MB", "МБ")}
              </div>
            </div>
          </div>
        </div>

        {/* SVG Rolling Timeline Chart with Y-Axis & Interactive Hover Tooltip */}
        <div className="rounded-lg border border-white/[0.08] bg-[#090A0D] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 mb-2">
            <span>
              {t(`Memory History (last ${history.length}s)`, `История памяти (последние ${history.length} сек)`)}
              {hoveredSnap && (
                <span className="ml-2 font-mono text-zinc-200">
                  [{hoveredSnap.timestamp}] In Use: {hoveredSnap.in_use_mb} · Standby: {hoveredSnap.standby_total_mb} {t("MB", "МБ")}
                </span>
              )}
            </span>
            <div className="flex items-center gap-4 font-mono">
              <span className="text-blue-400">── {t("In Use", "Активная")}</span>
              <span className="text-amber-400">── {t("Standby Cache", "Standby кэш")}</span>
            </div>
          </div>
          {history.length < 2 ? (
            <div className="h-28 flex items-center justify-center text-xs text-zinc-500 font-mono">
              {t("Collecting live telemetry samples...", "Сбор живой телеметрии...")}
            </div>
          ) : (
            <div className="flex items-stretch gap-2">
              <div className="flex flex-col justify-between text-[9.5px] font-mono text-zinc-500 py-0.5 shrink-0">
                <span>{(totalMb / 1024).toFixed(0)}G</span>
                <span>{(totalMb / 2048).toFixed(0)}G</span>
                <span>0</span>
              </div>
              <svg
                viewBox="0 0 600 110"
                className="w-full h-28 overflow-visible cursor-crosshair"
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  setHoverIdx(Math.round(ratio * (history.length - 1)));
                }}
                onMouseLeave={() => setHoverIdx(null)}
              >
                <line x1="0" y1="27" x2="600" y2="27" stroke="#27272a" strokeDasharray="3 3" />
                <line x1="0" y1="55" x2="600" y2="55" stroke="#27272a" strokeDasharray="3 3" />
                <line x1="0" y1="83" x2="600" y2="83" stroke="#27272a" strokeDasharray="3 3" />
                <polyline
                  fill="none"
                  stroke="#3b82f6"
                  strokeWidth="2"
                  points={buildPolyline(inUseSeries, totalMb, 600, 110)}
                />
                <polyline
                  fill="none"
                  stroke="#fbbf24"
                  strokeWidth="2"
                  points={buildPolyline(standbySeries, totalMb, 600, 110)}
                />
                {hoverIdx !== null && history.length > 1 && (
                  <line
                    x1={(hoverIdx / (history.length - 1)) * 600}
                    x2={(hoverIdx / (history.length - 1)) * 600}
                    y1="0"
                    y2="110"
                    stroke="rgba(255,255,255,0.35)"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                )}
              </svg>
            </div>
          )}
        </div>
      </div>

      {/* Purge Actions + Smart Auto-Trigger + System Timer Resolution */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Standby Purge & Smart Auto-Trigger */}
        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                {t("Standby List & Smart Auto-Purge", "Standby List и Умная автоочистка")}
              </h3>
              <p className="text-xs text-zinc-400">
                {t(
                  "Purges stale Standby pages only when free memory drops below threshold",
                  "Сброс устаревших страниц Standby только при нехватке свободной ОЗУ"
                )}
              </p>
            </div>
            <TechInfoTooltip
              spec={{
                title: t("Standby List & Working Sets Purge", "Очистка Standby List и Working Sets"),
                mechanism: t(
                  "Acquires SeProfileSingleProcessPrivilege and invokes NtSetSystemInformation(SystemMemoryListInformation = 80) with MemoryPurgeStandbyList (4).",
                  "Запрашивает привилегию SeProfileSingleProcessPrivilege и вызывает NtSetSystemInformation(SystemMemoryListInformation = 80) с командой MemoryPurgeStandbyList (4)."
                ),
                apiOrKey:
                  "ntdll.dll!NtSetSystemInformation(80) + advapi32!AdjustTokenPrivileges",
                safetyNote: t(
                  "Standard Windows memory manager API; requires Admin rights in Live mode.",
                  "Стандартный API диспетчера памяти Windows; требует прав Администратора в Live."
                ),
              }}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <motion.button
              type="button"
              disabled={busyPurge !== null}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => runPurge("standby_list")}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{busyPurge === "standby_list" ? t("Purging...", "Очистка...") : t("Purge Standby", "Очистить Standby")}</span>
            </motion.button>
            <motion.button
              type="button"
              disabled={busyPurge !== null}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => runPurge("low_priority_standby")}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-600 disabled:opacity-50"
            >
              <span>{busyPurge === "low_priority_standby" ? t("Purging...", "Очистка...") : "Low-Prio Standby"}</span>
            </motion.button>
            <motion.button
              type="button"
              disabled={busyPurge !== null}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => runPurge("working_sets")}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
            >
              <span>{busyPurge === "working_sets" ? t("Purging...", "Очистка...") : t("Empty Working Sets", "Сброс Working Sets")}</span>
            </motion.button>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-emerald-400" />
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Smart Auto-Purge (Dual Threshold)", "Умный Auto-Purge (двойной порог)")}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-[11px] font-mono ${effectiveCfg.enabled ? "text-emerald-300" : "text-zinc-500"}`}>
                  {effectiveCfg.enabled ? t("ON", "ВКЛ") : t("OFF", "ВЫКЛ")}
                </span>
                <ToggleSwitch
                  checked={effectiveCfg.enabled}
                  disabled={busyGuard}
                  onChange={(next) => void saveGuard(next)}
                  accent="emerald"
                  ariaLabel={t("Smart Auto-Purge", "Умный Auto-Purge")}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-xs">
              <div>
                <label htmlFor="ram-standby-threshold" className="block text-[10.5px] text-zinc-400 mb-1">
                  {t("If Standby > (MB)", "Если Standby > (МБ)")}
                </label>
                <input
                  id="ram-standby-threshold"
                  type="number"
                  min={256}
                  step={256}
                  value={standbyDraft}
                  onChange={(e) => setStandbyDraft(e.target.value)}
                  onBlur={() => {
                    if (standbyDraft.trim() === "" || Number(standbyDraft) < 256) {
                      setStandbyDraft(String(effectiveCfg.standby_threshold_mb));
                    }
                  }}
                  className="w-full rounded border border-zinc-700 bg-[#090A0D] px-2.5 py-1 font-mono text-zinc-100"
                />
              </div>
              <div>
                <label htmlFor="ram-free-threshold" className="block text-[10.5px] text-zinc-400 mb-1">
                  {t("AND Free < (MB)", "И Свободно < (МБ)")}
                </label>
                <input
                  id="ram-free-threshold"
                  type="number"
                  min={128}
                  step={128}
                  value={freeDraft}
                  onChange={(e) => setFreeDraft(e.target.value)}
                  onBlur={() => {
                    if (freeDraft.trim() === "" || Number(freeDraft) < 128) {
                      setFreeDraft(String(effectiveCfg.free_threshold_mb));
                    }
                  }}
                  className="w-full rounded border border-zinc-700 bg-[#090A0D] px-2.5 py-1 font-mono text-zinc-100"
                />
              </div>
              <div>
                <label htmlFor="ram-cooldown-secs" className="block text-[10.5px] text-zinc-400 mb-1">
                  {t("Cooldown (sec)", "Пауза (сек)")}
                </label>
                <input
                  id="ram-cooldown-secs"
                  type="number"
                  min={10}
                  step={10}
                  value={cooldownDraft}
                  onChange={(e) => setCooldownDraft(e.target.value)}
                  onBlur={() => {
                    if (cooldownDraft.trim() === "" || Number(cooldownDraft) < 10) {
                      setCooldownDraft(String(effectiveCfg.cooldown_secs));
                    }
                  }}
                  className="w-full rounded border border-zinc-700 bg-[#090A0D] px-2.5 py-1 font-mono text-zinc-100"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span
                className={`text-[11px] font-mono ${
                  triggerReady ? "text-amber-300" : "text-zinc-500"
                }`}
              >
                {triggerReady
                  ? t(
                      "Threshold triggered (Standby high & Free low)",
                      "Условие сработало (Standby высокий и Free низкий)"
                    )
                  : t(
                      "Cache ratio healthy — no purge needed",
                      "Соотношение кэша в норме — очистка не требуется"
                    )}
              </span>
              <button
                type="button"
                disabled={busyGuard}
                onClick={() => void saveGuard()}
                className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1 text-xs text-zinc-200 hover:border-blue-500/50 disabled:opacity-50"
              >
                {busyGuard ? t("Saving...", "Сохранение...") : t("Save Thresholds", "Сохранить пороги")}
              </button>
            </div>
          </div>
        </div>

        {/* System Timer Resolution */}
        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                {t("System Timer (NTAPI)", "Системный таймер (NTAPI)")}
              </h3>
              <p className="text-xs text-zinc-400">
                {t(
                  "High-precision scheduler quantum (0.500 ms) during gameplay",
                  "Высокоточный квант планировщика (0.500 мс) на время игры"
                )}
              </p>
            </div>
            <TechInfoTooltip
              spec={{
                title: t("NTAPI Timer & GlobalTimerResolutionRequests", "Таймер NTAPI и GlobalTimerResolutionRequests"),
                mechanism: t(
                  "Queries hardware timer bounds and holds a 0.500 ms (5000 x 100 ns) quantum via NtSetTimerResolution. Always releases the handle on exit.",
                  "Запрашивает аппаратные границы таймера и удерживает квант 0.500 мс (5000 x 100 нс) через NtSetTimerResolution. При выходе всегда освобождает дескриптор."
                ),
                apiOrKey:
                  "ntdll.dll!NtQueryTimerResolution + NtSetTimerResolution | HKLM\\...\\GlobalTimerResolutionRequests",
                safetyNote: t("Automatically released on exit (RunEvent::Exit).", "Автоматически освобождается при закрытии (RunEvent::Exit)."),
              }}
            />
          </div>

          <div className="grid grid-cols-3 gap-3 text-xs">
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
              <div className="text-zinc-400 flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-blue-400" /> {t("Current", "Текущий")}
              </div>
              <div className="font-mono text-base font-semibold text-blue-300 mt-1 tabular-nums">
                {timer ? `${timer.current_ms.toFixed(3)} ${t("ms", "мс")}` : "—"}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
              <div className="text-zinc-400 flex items-center gap-1">
                <Gauge className="h-3.5 w-3.5 text-emerald-400" /> {t("Max Precision", "Макс. точность")}
              </div>
              <div className="font-mono text-base font-semibold text-zinc-100 mt-1 tabular-nums">
                {timer ? `${timer.max_ms.toFixed(3)} ${t("ms", "мс")}` : "—"}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
              <div className="text-zinc-400">{t("OS Default", "Сток ОС")}</div>
              <div className="font-mono text-base font-semibold text-zinc-300 mt-1 tabular-nums">
                {timer ? `${timer.min_ms.toFixed(3)} ${t("ms", "мс")}` : "—"}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-zinc-100">
                  {t("Timer Hold:", "Удержание таймера:")}{" "}
                  <span className={timer?.active_by_apexcore ? "text-blue-300" : "text-zinc-400"}>
                    {timer?.active_by_apexcore
                      ? t(
                          `ACTIVE (${timer.requested_ms?.toFixed(3)} ms)`,
                          `АКТИВНО (${timer.requested_ms?.toFixed(3)} мс)`
                        )
                      : t("Off", "Выключено")}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500">{timer?.active_reason ?? ""}</div>
              </div>

              <div className="flex items-center gap-2">
                <select
                  aria-label={t("Timer resolution target", "Целевой квант таймера")}
                  value={customTimerMs}
                  onChange={(e) => setCustomTimerMs(Number(e.target.value))}
                  className="rounded border border-zinc-700 bg-[#090A0D] px-2 py-1 text-xs font-mono text-zinc-100"
                >
                  <option value={0.5}>0.500 {t("ms", "мс")}</option>
                  <option value={1.0}>1.000 {t("ms", "мс")}</option>
                </select>
                {timer?.active_by_apexcore ? (
                  <motion.button
                    type="button"
                    disabled={busyTimer}
                    whileHover={{ y: -1 }}
                    whileTap={{ scale: 0.96 }}
                    onClick={() => void handleTimerToggle(false, customTimerMs)}
                    className="rounded-lg border border-zinc-600 bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
                  >
                    {t("Release Timer", "Снять удержание")}
                  </motion.button>
                ) : (
                  <motion.button
                    type="button"
                    disabled={busyTimer}
                    whileHover={{ y: -1 }}
                    whileTap={{ scale: 0.96 }}
                    onClick={() => void handleTimerToggle(true, customTimerMs)}
                    className="rounded-lg border border-blue-500/45 bg-blue-500/20 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-500/30 disabled:opacity-50"
                  >
                    {t(`Engage ${customTimerMs.toFixed(1)} ms`, `Активировать ${customTimerMs.toFixed(1)} мс`)}
                  </motion.button>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-white/[0.08] text-xs text-zinc-300">
              <span>
                {t(
                  "Auto-enable 0.500 ms when Watchdog games launch",
                  "Авто-включение 0.500 мс при запуске игр из Watchdog"
                )}
              </span>
              <ToggleSwitch
                checked={timer?.auto_during_watched_games ?? true}
                disabled={busyTimer}
                onChange={(next) => void handleAutoTimerToggle(next)}
                accent="blue"
                ariaLabel={t(
                  "Auto-enable 0.500 ms when Watchdog games launch",
                  "Авто-включение 0.500 мс при запуске игр из Watchdog"
                )}
              />
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                <span>Win11 GlobalTimerResolutionRequests</span>
              </div>
              <div className="text-[11px] text-zinc-400 mt-0.5">
                {t(
                  "Propagates process timer resolution requests system-wide on Windows 11 (reboot required)",
                  "Распространяет запросы таймера процесса на все потоки Windows 11 (нужна перезагрузка)"
                )}
              </div>
            </div>
            <button
              type="button"
              disabled={busyGlobalTimer}
              onClick={() => void handleGlobalTimerToggle()}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border shrink-0 disabled:opacity-50 ${
                timer?.global_timer_requests_enabled
                  ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                  : "border-zinc-700 bg-zinc-900 text-zinc-300"
              }`}
            >
              {timer?.global_timer_requests_enabled ? t("1 (On)", "1 (Вкл)") : t("0 / Unset", "0 / Не задано")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
