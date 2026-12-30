import { useEffect } from "react";
import { Activity, Clock, Cpu, Maximize2, Power, Trash2 } from "lucide-react";
import { useLang } from "../lib/i18n";
import type {
  BoostStatusReport,
  CpuUsageSnapshot,
  MemorySnapshot,
  StutterRecorderSnapshot,
  TimerResolutionInfo,
} from "../types/apex";

interface CompactHudProps {
  gamingModeActive: boolean;
  dryRun: boolean;
  cpuUsage: CpuUsageSnapshot | null;
  memory: MemorySnapshot | null;
  timer: TimerResolutionInfo | null;
  boostReport: BoostStatusReport | null;
  stutterRecorder?: StutterRecorderSnapshot | null;
  onToggleBoost: () => void;
  onPurgeStandby: () => void;
  onExpand: () => void;
}

export function CompactHud({
  gamingModeActive,
  dryRun,
  cpuUsage,
  memory,
  timer,
  boostReport,
  stutterRecorder,
  onToggleBoost,
  onPurgeStandby,
  onExpand,
}: CompactHudProps) {
  const { isEn, t } = useLang();
  const isLive = gamingModeActive && !dryRun;
  const activeGame =
    boostReport?.active_game_profile?.exe_name ??
    boostReport?.boosted_games?.[0] ??
    boostReport?.protected_games?.[0] ??
    null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onExpand();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onExpand]);

  return (
    <div className="h-screen w-screen bg-[#090A0D] text-zinc-100 p-3 flex flex-col justify-between select-none overflow-hidden border border-white/[0.08]">
      <div className="flex items-center justify-between gap-2">
        <div
          data-tauri-drag-region
          className="flex items-center gap-2 min-w-0 flex-1 cursor-grab active:cursor-grabbing"
        >
          <span
            data-tauri-drag-region
            className={`h-2 w-2 rounded-full shrink-0 ${
              isLive
                ? "bg-emerald-400 animate-pulse"
                : gamingModeActive
                  ? "bg-amber-400"
                  : "bg-zinc-500"
            }`}
          />
          <span
            data-tauri-drag-region
            className="text-xs font-bold tracking-tight text-zinc-100"
          >
            ApexCore HUD
          </span>
          {activeGame && (
            <span
              data-tauri-drag-region
              className="truncate font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30"
            >
              {activeGame}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onExpand}
          title={t("Expand full window", "Развернуть окно")}
          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#101116] px-2 py-1 text-[10.5px] text-zinc-300 hover:border-blue-500/45 hover:text-white shrink-0"
        >
          <Maximize2 className="h-3 w-3" />
          <span>{t("Expand", "Полное")}</span>
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-white/[0.08] bg-[#101116] px-2.5 py-2">
          <div className="flex items-center gap-1 text-[10px] text-zinc-500">
            <Clock className="h-3 w-3 text-amber-400" />
            <span>{t("Timer", "Таймер")}</span>
          </div>
          <div className="font-mono text-sm font-bold text-zinc-100 mt-0.5 tabular-nums">
            {timer ? `${timer.current_ms.toFixed(2)} ms` : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-white/[0.08] bg-[#101116] px-2.5 py-2">
          <div className="flex items-center gap-1 text-[10px] text-zinc-500">
            <Cpu className="h-3 w-3 text-blue-400" />
            <span>CPU / DPC</span>
          </div>
          <div className="font-mono text-sm font-bold text-zinc-100 mt-0.5 tabular-nums">
            {cpuUsage ? `${cpuUsage.total_usage_pct.toFixed(0)}%` : "—"}{" "}
            <span className="text-[10px] font-normal text-emerald-400">
              {cpuUsage ? `${cpuUsage.avg_dpc_pct.toFixed(2)}%` : ""}
            </span>
          </div>
        </div>
        <div className="rounded-lg border border-white/[0.08] bg-[#101116] px-2.5 py-2">
          <div className="flex items-center gap-1 text-[10px] text-zinc-500">
            <Activity className="h-3 w-3 text-emerald-400" />
            <span>{t("Free RAM", "Своб. ОЗУ")}</span>
          </div>
          <div className="font-mono text-sm font-bold text-zinc-100 mt-0.5 tabular-nums">
            {memory ? `${(memory.free_mb / 1024).toFixed(1)}G` : "—"}
          </div>
        </div>
      </div>

      {stutterRecorder?.running && (
        <div className="rounded-lg border border-blue-500/25 bg-[#101116] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10.5px] font-mono">
          <span className="text-emerald-300 shrink-0">
            1%L {stutterRecorder.low_1_fps > 0 ? stutterRecorder.low_1_fps.toFixed(0) : "—"}
          </span>
          <span className="text-red-300 shrink-0">
            {t("Stut", "Фриз")}: {stutterRecorder.stutter_count}
          </span>
          <span className="text-zinc-400 truncate">
            {stutterRecorder.recent_reports[0]?.causes[0]
              ? isEn
                ? stutterRecorder.recent_reports[0].causes[0].driver_or_target ??
                  stutterRecorder.recent_reports[0].causes[0].title_en
                : stutterRecorder.recent_reports[0].causes[0].driver_or_target ??
                  stutterRecorder.recent_reports[0].causes[0].title_ru
              : "ETW OK"}
          </span>
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleBoost}
          className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-semibold transition-colors ${
            isLive
              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
              : gamingModeActive
                ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                : "border-blue-500/50 bg-blue-500/20 text-blue-100 hover:bg-blue-500/30"
          }`}
        >
          <Power className="h-3.5 w-3.5" />
          <span>
            {gamingModeActive
              ? t("Disable Boost", "Выключить Boost")
              : t("Enable Boost", "Включить Boost")}
          </span>
        </button>

        <button
          type="button"
          onClick={onPurgeStandby}
          title={t("Purge Standby RAM", "Очистить Standby RAM")}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/10 bg-[#101116] px-3 py-2 text-xs text-zinc-300 hover:border-blue-500/45 hover:text-white shrink-0"
        >
          <Trash2 className="h-3.5 w-3.5 text-blue-400" />
          <span>RAM</span>
        </button>
      </div>
    </div>
  );
}
