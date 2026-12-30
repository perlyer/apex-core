import { useEffect } from "react";
import { Activity, Clock, Cpu, GripHorizontal, Maximize2, Power, Trash2 } from "lucide-react";
import { Badge, Button, StatusDot } from "./ui";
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
  boostBusy?: boolean;
  purgeBusy?: boolean;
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
  boostBusy = false,
  purgeBusy = false,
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
    <div className="h-screen w-screen bg-[var(--bg-canvas)] text-[var(--fg-primary)] p-3 flex flex-col justify-between gap-2.5 select-none overflow-hidden">
      <div className="flex items-center justify-between gap-2">
        <div
          data-tauri-drag-region
          className="flex items-center gap-2 min-w-0 flex-1 cursor-grab active:cursor-grabbing"
        >
          <GripHorizontal
            data-tauri-drag-region
            className="h-3.5 w-3.5 text-[var(--fg-muted)] shrink-0"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <StatusDot tone={isLive ? "ok" : gamingModeActive ? "warn" : "idle"} />
          <span
            data-tauri-drag-region
            className="text-xs font-semibold tracking-tight text-[var(--fg-primary)] shrink-0"
            translate="no"
          >
            ApexCore
          </span>
          {activeGame && (
            <Badge tone="accent" mono title={activeGame} className="max-w-[120px]">
              {activeGame}
            </Badge>
          )}
        </div>
        <Button
          variant="secondary"
          size="xs"
          onClick={onExpand}
          title={t("Expand full window", "Развернуть окно")}
          aria-label={t("Expand full window", "Развернуть окно")}
        >
          <Maximize2 className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
          <span>{t("Expand", "Окно")}</span>
        </Button>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="apex-surface rounded-[9px] px-2.5 py-2 min-w-0">
          <div className="flex items-center gap-1 text-[10px] text-[var(--fg-muted)]">
            <Clock className="h-3 w-3 shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <span className="truncate">{t("Timer", "Таймер")}</span>
          </div>
          <div className="font-mono text-[13.5px] font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums truncate">
            {timer ? `${timer.current_ms.toFixed(2)} ms` : "—"}
          </div>
        </div>

        <div className="apex-surface rounded-[9px] px-2.5 py-2 min-w-0">
          <div className="flex items-center gap-1 text-[10px] text-[var(--fg-muted)]">
            <Cpu className="h-3 w-3 shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <span className="truncate">CPU / DPC</span>
          </div>
          <div className="font-mono text-[13.5px] font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums truncate">
            {cpuUsage ? `${cpuUsage.total_usage_pct.toFixed(0)}%` : "—"}{" "}
            <span className="text-[10.5px] font-normal text-[var(--accent-text)]">
              {cpuUsage ? `${cpuUsage.avg_dpc_pct.toFixed(2)}%` : ""}
            </span>
          </div>
        </div>

        <div className="apex-surface rounded-[9px] px-2.5 py-2 min-w-0">
          <div className="flex items-center gap-1 text-[10px] text-[var(--fg-muted)]">
            <Activity className="h-3 w-3 shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <span className="truncate">{t("Free RAM", "Своб. ОЗУ")}</span>
          </div>
          <div className="font-mono text-[13.5px] font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums truncate">
            {memory ? `${(memory.free_mb / 1024).toFixed(1)}G` : "—"}
          </div>
        </div>
      </div>

      {stutterRecorder?.running && (
        <div className="rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-inset)] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
          <span className="text-[var(--status-ok-text)] shrink-0">
            1%L {stutterRecorder.low_1_fps > 0 ? stutterRecorder.low_1_fps.toFixed(0) : "—"}
          </span>
          <span className="text-[var(--status-err-text)] shrink-0">
            {t("Stut", "Фриз")}: {stutterRecorder.stutter_count}
          </span>
          <span className="text-[var(--fg-secondary)] truncate">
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
        <Button
          variant={isLive ? "success" : gamingModeActive ? "warn" : "primary"}
          size="sm"
          disabled={boostBusy}
          onClick={onToggleBoost}
          className="flex-1"
        >
          <Power className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
          <span>
            {gamingModeActive
              ? t("Disable Boost", "Выключить Boost")
              : t("Enable Boost", "Включить Boost")}
          </span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          disabled={purgeBusy}
          onClick={onPurgeStandby}
          title={t("Purge Standby RAM", "Очистить Standby RAM")}
          aria-label={t("Purge Standby RAM", "Очистить Standby RAM")}
        >
          <Trash2 className="h-3.5 w-3.5 text-[var(--fg-secondary)]" strokeWidth={1.65} aria-hidden="true" />
          <span>RAM</span>
        </Button>
      </div>
    </div>
  );
}
