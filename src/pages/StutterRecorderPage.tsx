import { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Cpu,
  Download,
  Flame,
  Play,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Volume2,
  Wrench,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  SegmentedControl,
  StatusDot,
  type BadgeTone,
} from "../components/ui";
import { useLang } from "../lib/i18n";
import type { StutterEventReport, StutterRecorderSnapshot } from "../types/apex";

interface StutterRecorderPageProps {
  snapshot: StutterRecorderSnapshot | null;
  isAdmin: boolean;
  busy: boolean;
  onStart: () => Promise<void>;
  onStop: () => Promise<void>;
  onSetSensitivity: (sensitivity: "sensitive" | "balanced" | "strict") => Promise<void>;
  onClearReports: () => Promise<void>;
  onExportReports: () => Promise<void>;
  onRequestElevation: () => Promise<void>;
  onApplyCauseFix: (fixAction: string) => void;
}

function confidenceTone(conf: number): BadgeTone {
  if (conf >= 0.8) return "err";
  if (conf >= 0.62) return "warn";
  return "info";
}

function FrametimeSparkline({
  samples,
  baselineMs,
}: {
  samples: number[];
  baselineMs: number;
}) {
  if (samples.length < 2) {
    return (
      <div className="h-24 rounded-md border border-dashed border-[var(--border-default)] bg-[var(--bg-inset)] flex items-center justify-center text-xs text-[var(--fg-muted)] font-mono">
        —
      </div>
    );
  }
  const w = 640;
  const h = 92;
  const maxMs = Math.max(25, ...samples, baselineMs * 2.5);
  const stepX = w / Math.max(1, samples.length - 1);
  const points = samples
    .map((v, idx) => {
      const x = (idx * stepX).toFixed(1);
      const y = (h - Math.min(1, v / maxMs) * (h - 10) - 4).toFixed(1);
      return `${x},${y}`;
    })
    .join(" ");
  const spikeThresh = Math.max(baselineMs * 2.0, 22);
  const baseY = h - Math.min(1, baselineMs / maxMs) * (h - 10) - 4;
  const threshY = h - Math.min(1, spikeThresh / maxMs) * (h - 10) - 4;

  return (
    <Card.Inset className="p-2.5">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-24 overflow-visible" aria-hidden="true">
        <defs>
          <linearGradient id="etw-frametime-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--series-blue)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--series-blue)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line
          x1="0"
          y1={baseY}
          x2={w}
          y2={baseY}
          stroke="var(--accent)"
          strokeOpacity="0.4"
          strokeDasharray="4 4"
          strokeWidth="1"
        />
        <line
          x1="0"
          y1={threshY}
          x2={w}
          y2={threshY}
          stroke="var(--status-err)"
          strokeOpacity="0.4"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <polygon fill="url(#etw-frametime-fill)" points={`0,${h} ${points} ${w},${h}`} />
        <polyline
          fill="none"
          stroke="var(--series-blue)"
          strokeWidth="1.75"
          strokeLinejoin="round"
          points={points}
        />
        {samples.map((v, idx) => {
          if (v < spikeThresh) return null;
          const cx = idx * stepX;
          const cy = h - Math.min(1, v / maxMs) * (h - 10) - 4;
          return <circle key={idx} cx={cx} cy={cy} r="2.8" fill="var(--status-err)" />;
        })}
      </svg>
    </Card.Inset>
  );
}

export function StutterRecorderPage({
  snapshot,
  isAdmin,
  busy,
  onStart,
  onStop,
  onSetSensitivity,
  onClearReports,
  onExportReports,
  onRequestElevation,
  onApplyCauseFix,
}: StutterRecorderPageProps) {
  const { isEn, t } = useLang();
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [showAllReports, setShowAllReports] = useState(false);

  const running = snapshot?.running ?? false;
  const reports = snapshot?.recent_reports ?? [];
  const topDrivers = snapshot?.top_drivers ?? [];

  const selectedReport: StutterEventReport | null = useMemo(() => {
    if (reports.length === 0) return null;
    if (selectedReportId) {
      const hit = reports.find((r) => r.id === selectedReportId);
      if (hit) return hit;
    }
    return reports[0];
  }, [reports, selectedReportId]);

  const currentSens =
    snapshot?.sensitivity === "sensitive" || snapshot?.sensitivity === "strict"
      ? snapshot.sensitivity
      : "balanced";

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <Card padding="lg" className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Radio
                className={`h-4 w-4 shrink-0 ${
                  running ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]"
                }`}
                strokeWidth={1.65}
                aria-hidden="true"
              />
              <h2 className="apex-hero-title text-[15.5px] text-[var(--fg-primary)]">
                {t("ETW Stutter Flight Recorder", "ETW «Чёрный ящик» статтеров")}
              </h2>
              <Badge tone={running ? "ok" : "neutral"} mono>
                <StatusDot tone={running ? "ok" : "idle"} pulse={running} />
                {running ? t("RECORDING LIVE", "ЗАПИСЬ LIVE") : t("STANDBY", "ОЖИДАНИЕ")}
              </Badge>
              <TechInfoTooltip
                spec={{
                  title: t("Zero Ring-0 ETW Flight Recorder", "ETW-регистратор без Ring-0"),
                  mechanism: t(
                    "Passively subscribes to Windows ETW providers (EVENT_TRACE_SYSTEM_LOGGER_MODE for ISR/DPC/Disk/PageFaults + DXGI/DxgKrnl/D3D12/Dwm-Core/Audio GlitchDetection) into a fixed 4096-slot pre-allocated ring buffer. Freezes ~280 ms (-250/+30 ms) around any frame spike or cadence judder to rank probable causes.",
                    "Пассивно читает системные провайдеры Windows ETW (EVENT_TRACE_SYSTEM_LOGGER_MODE для ISR/DPC/диска/page faults + DXGI/DxgKrnl/D3D12/Dwm-Core/Audio GlitchDetection) в предвыделенный кольцевой буфер на 4096 событий. При фризе замораживает окно ~280 мс (-250/+30 мс) и ранжирует вероятные причины."
                  ),
                  apiOrKey: "StartTraceW / EnableTraceEx2 / OpenTraceW / NtQuerySystemInformation(11)",
                  safetyNote: t(
                    "Zero DLL injection, zero custom .sys drivers, anti-cheat safe. Links verified culprits directly to ApexCore 1-click fixes.",
                    "Без DLL-инжектов и своих .sys драйверов, безопасно для античитов. Связывает найденных виновников напрямую с 1-click фиксами ApexCore."
                  ),
                }}
              />
            </div>
            <p className="text-xs text-[var(--fg-secondary)] max-w-2xl leading-relaxed">
              {t(
                "Captures real-time frame pacing, audio glitches, D3D12 shader compiles & exact .sys kernel DPC drivers in a rolling ring buffer — freezing 280 ms around each stutter to pinpoint the root cause.",
                "Отслеживает фреймтаймы, аудио-глитчи, компиляцию шейдеров D3D12 и точные .sys драйверы DPC в кольцевом буфере — замораживая 280 мс вокруг каждого фриза для точной причины."
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {!isAdmin ? (
              <Button variant="warn" size="sm" onClick={() => void onRequestElevation()}>
                <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Run as Admin for ETW", "Запустить от Админа")}</span>
              </Button>
            ) : running ? (
              <Button variant="danger" size="sm" disabled={busy} onClick={() => void onStop()}>
                <Square className="h-3.5 w-3.5 fill-current" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Stop Recorder", "Остановить запись")}</span>
              </Button>
            ) : (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void onStart()}>
                <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Start Flight Recorder", "Запустить регистратор")}</span>
              </Button>
            )}

            <SegmentedControl
              size="xs"
              value={currentSens}
              onChange={(s) => void onSetSensitivity(s)}
              ariaLabel={t("Detection sensitivity", "Чувствительность детектора")}
              options={[
                { value: "sensitive", label: t("Sensitive", "Чувств."), disabled: busy },
                { value: "balanced", label: t("Balanced", "Баланс"), disabled: busy },
                { value: "strict", label: t("Strict", "Строгий"), disabled: busy },
              ]}
            />

            <Button
              variant="secondary"
              size="xs"
              disabled={busy || reports.length === 0}
              onClick={() => void onExportReports()}
              title={t("Export stutter reports as JSON", "Экспортировать отчёты в JSON")}
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>JSON</span>
            </Button>

            <IconButton
              variant="secondary"
              size="xs"
              disabled={busy || (reports.length === 0 && topDrivers.length === 0)}
              onClick={() => void onClearReports()}
              aria-label={t("Clear captured reports", "Очистить отчёты")}
              title={t("Clear captured reports", "Очистить отчёты")}
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            </IconButton>
          </div>
        </div>

        {snapshot?.last_error && (
          <div className="rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] px-3 py-2 text-xs text-[var(--status-warn-text)] flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <span>{snapshot.last_error}</span>
          </div>
        )}

        {/* Live Telemetry Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <Card.Inset className="p-3 min-w-0">
            <div className="text-[11px] text-[var(--fg-muted)]">{t("Avg FPS", "Средний FPS")}</div>
            <div className="font-mono text-base font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
              {snapshot && snapshot.avg_fps > 0 ? snapshot.avg_fps.toFixed(1) : "—"}
            </div>
            <div className="text-[10.5px] font-mono text-[var(--fg-muted)] truncate">
              {snapshot?.display_hz ?? 60} Hz {snapshot?.target_exe ? `· ${snapshot.target_exe}` : ""}
            </div>
          </Card.Inset>

          <Card.Inset className="p-3 min-w-0">
            <div className="text-[11px] text-[var(--fg-muted)]">1% Low</div>
            <div className="font-mono text-base font-semibold text-[var(--accent-text)] mt-0.5 tabular-nums">
              {snapshot && snapshot.low_1_fps > 0 ? snapshot.low_1_fps.toFixed(1) : "—"}
            </div>
            <div className="text-[10.5px] font-mono text-[var(--fg-muted)] tabular-nums">
              0.1%L: {snapshot && snapshot.low_01_fps > 0 ? snapshot.low_01_fps.toFixed(1) : "—"}
            </div>
          </Card.Inset>

          <Card.Inset className="p-3 min-w-0">
            <div className="text-[11px] text-[var(--fg-muted)]">P99 / Median</div>
            <div className="font-mono text-base font-semibold text-[var(--series-blue-text)] mt-0.5 tabular-nums">
              {snapshot && snapshot.p99_ms > 0 ? `${snapshot.p99_ms.toFixed(1)} ms` : "—"}
            </div>
            <div className="text-[10.5px] font-mono text-[var(--fg-muted)] tabular-nums">
              med: {snapshot && snapshot.median_ms > 0 ? `${snapshot.median_ms.toFixed(1)} ms` : "—"}
            </div>
          </Card.Inset>

          <Card.Inset className="p-3 min-w-0">
            <div className="text-[11px] text-[var(--fg-muted)]">{t("Stutters", "Статтеры")}</div>
            <div className="font-mono text-base font-semibold text-[var(--status-err-text)] mt-0.5 tabular-nums">
              {snapshot?.stutter_count ?? 0}
            </div>
            <div className="text-[10.5px] font-mono text-[var(--fg-muted)] tabular-nums">
              {t("Judder", "Джаддер")}: {snapshot?.judder_count ?? 0}
            </div>
          </Card.Inset>

          <Card.Inset className="p-3 min-w-0">
            <div className="text-[11px] text-[var(--fg-muted)]">{t("Audio / DWM", "Аудио / DWM")}</div>
            <div className="font-mono text-base font-semibold text-[var(--status-warn-text)] mt-0.5 tabular-nums">
              {snapshot?.audio_glitch_count ?? 0}{" "}
              <span className="text-xs text-[var(--fg-muted)]">/ {snapshot?.dwm_glitch_count ?? 0}</span>
            </div>
            <div className="text-[10.5px] font-mono text-[var(--fg-muted)] truncate">
              ETW Glitch
            </div>
          </Card.Inset>

          <Card.Inset className="p-3 min-w-0">
            <div className="text-[11px] text-[var(--fg-muted)]">{t("Frames", "Кадров")}</div>
            <div className="font-mono text-base font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
              {snapshot?.total_frames ?? 0}
            </div>
            <div className="text-[10.5px] font-mono text-[var(--fg-muted)] tabular-nums">
              {t("Lost ETW", "Потерь")}: {snapshot?.events_lost ?? 0}
            </div>
          </Card.Inset>
        </div>

        {/* Live Frame-Time Sparkline */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--fg-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-[var(--series-blue-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              {t(
                "Live Frame-Time Cadence (DXGI / DxgKrnl · loading pauses ≥ 2s filtered)",
                "Живой ритм фреймтаймов (DXGI / DxgKrnl · загрузки ≥ 2с отфильтрованы)"
              )}
            </span>
            <span className="font-mono text-[10.5px] text-[var(--fg-muted)]">
              {t("Green = median · Red = spike threshold", "Зелёная = медиана · Красная = порог спайка")}
            </span>
          </div>
          <FrametimeSparkline
            samples={snapshot?.recent_frametimes_ms ?? []}
            baselineMs={snapshot?.median_ms || 16.67}
          />
        </div>
      </Card>

      {/* Main 2-Column Diagnostics: Frozen Reports + Top Kernel DPC Drivers */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Card padding="lg" className="xl:col-span-7 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Flame className="h-4 w-4 text-[var(--status-err-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <h3 className="apex-card-title text-sm text-[var(--fg-primary)] truncate">
                {t("Captured Stutter Reports (~280 ms Window)", "Зафиксированные фризы (окно ~280 мс)")}
              </h3>
            </div>
            <Badge mono>{reports.length}</Badge>
          </div>

          {reports.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck className="h-5 w-5 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />}
              title={
                running
                  ? t("Monitoring active — no frame stutters triggered yet", "Мониторинг активен — фризы пока не зафиксированы")
                  : t("No stutter snapshots yet", "Снимков статтеров пока нет")
              }
              description={t(
                "Start the Flight Recorder and launch a game to capture root-cause stutter snapshots.",
                "Запустите регистратор и откройте игру — при любом фризе здесь появится разбор причины."
              )}
            />
          ) : (
            <div className="space-y-3">
              <div className="flex gap-2 overflow-x-auto pb-1">
                {(showAllReports ? reports : reports.slice(0, 12)).map((rep) => {
                  const active = selectedReport?.id === rep.id;
                  const top = rep.causes[0];
                  return (
                    <button
                      key={rep.id}
                      type="button"
                      onClick={() => setSelectedReportId(rep.id)}
                      className={`shrink-0 text-left rounded-lg border px-3 py-2 min-w-[168px] max-w-[230px] overflow-hidden ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-[var(--border-default)] bg-[var(--bg-inset)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold tabular-nums text-[var(--status-err-text)]">
                          {rep.frame_ms.toFixed(1)} ms
                        </span>
                        <span className="text-[10.5px] font-mono text-[var(--fg-muted)]">
                          {rep.timestamp}
                        </span>
                      </div>
                      <div
                        className="text-[11px] text-[var(--fg-primary)] truncate mt-0.5"
                        title={top ? (isEn ? top.title_en : top.title_ru) : rep.trigger_kind}
                      >
                        {top ? (isEn ? top.title_en : top.title_ru) : rep.trigger_kind}
                      </div>
                      <div className="flex items-center gap-1.5 mt-1.5">
                        <Badge mono className="px-1.5 py-0 text-[10px] uppercase">
                          {rep.trigger_kind}
                        </Badge>
                        {rep.audio_correl && (
                          <Badge tone="warn" mono className="px-1.5 py-0 text-[10px]">
                            <Volume2 className="h-2.5 w-2.5" aria-hidden="true" />
                            Audio
                          </Badge>
                        )}
                      </div>
                    </button>
                  );
                })}
                {reports.length > 12 && (
                  <button
                    type="button"
                    onClick={() => setShowAllReports((v) => !v)}
                    className="shrink-0 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-inset)] hover:bg-[var(--bg-control)] px-3 py-2 text-xs font-medium text-[var(--accent-text)] whitespace-nowrap"
                  >
                    {showAllReports
                      ? t("Show latest 12", "Показать 12")
                      : t(`Show all (${reports.length})`, `Показать все (${reports.length})`)}
                  </button>
                )}
              </div>

              {selectedReport && (
                <Card.Inset className="p-3.5 space-y-3 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap min-w-0 max-w-full">
                      <span className="font-mono text-sm font-semibold tabular-nums text-[var(--status-err-text)]">
                        {selectedReport.frame_ms.toFixed(1)} ms
                      </span>
                      <span className="text-xs text-[var(--fg-secondary)] font-mono tabular-nums">
                        vs {selectedReport.baseline_ms.toFixed(1)} ms {t("baseline", "база")} ·{" "}
                        {selectedReport.display_hz} Hz
                      </span>
                      {selectedReport.target_exe && (
                        <Badge
                          tone="accent"
                          mono
                          title={selectedReport.target_exe}
                          className="max-w-full"
                        >
                          {selectedReport.target_exe}
                        </Badge>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-[var(--fg-muted)]">
                      {selectedReport.timestamp} · {selectedReport.window_ms} ms
                    </span>
                  </div>

                  <div className="space-y-2">
                    <div className="apex-micro-badge text-[var(--fg-muted)]">
                      {t("Ranked Probable Causes", "Вероятные причины (Confidence)")}
                    </div>
                    {selectedReport.causes.map((cause, idx) => (
                      <div
                        key={`${cause.cause_id}-${idx}`}
                        className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 min-w-0">
                            <Badge tone={confidenceTone(cause.confidence)} mono>
                              {Math.round(cause.confidence * 100)}%
                            </Badge>
                            <span className="text-xs font-semibold text-[var(--fg-primary)] truncate">
                              {isEn ? cause.title_en : cause.title_ru}
                            </span>
                          </div>
                          {cause.fix_action && (
                            <Button
                              variant="primary"
                              size="xs"
                              onClick={() => onApplyCauseFix(cause.fix_action!)}
                            >
                              <Wrench className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                              <span>
                                {isEn
                                  ? cause.fix_label_en ?? "Fix in ApexCore"
                                  : cause.fix_label_ru ?? "Исправить"}
                              </span>
                            </Button>
                          )}
                        </div>
                        <p className="text-xs text-[var(--fg-secondary)] leading-relaxed">
                          {isEn ? cause.detail_en : cause.detail_ru}
                        </p>
                      </div>
                    ))}
                  </div>

                  {selectedReport.timeline.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="apex-micro-badge text-[var(--fg-muted)]">
                        {t("Frozen Window Timeline", "Таймлайн событий в окне")}
                      </div>
                      <div className="max-h-44 overflow-y-auto overscroll-contain space-y-1 pr-1">
                        {selectedReport.timeline.map((ev, i) => (
                          <div
                            key={i}
                            className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums rounded bg-[var(--bg-surface)] px-2.5 py-1 border border-[var(--border-subtle)]"
                          >
                            <span className="text-[var(--fg-muted)] w-16 shrink-0">
                              {ev.offset_ms >= 0
                                ? `+${ev.offset_ms.toFixed(1)}`
                                : ev.offset_ms.toFixed(1)}{" "}
                              ms
                            </span>
                            <Badge mono className="px-1.5 py-0 text-[10px]">
                              {ev.kind}
                            </Badge>
                            <span className="text-[var(--fg-primary)] truncate flex-1">
                              {ev.label}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </Card.Inset>
              )}
            </div>
          )}
        </Card>

        {/* Right: Live Kernel DPC/ISR Top Drivers (5 cols) */}
        <Card padding="lg" className="xl:col-span-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Cpu className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <h3 className="apex-card-title text-sm text-[var(--fg-primary)] truncate">
                {t("Top Kernel DPC / ISR Drivers (.sys)", "Топ драйверов DPC / ISR (.sys)")}
              </h3>
            </div>
            <Badge mono>{topDrivers.length}</Badge>
          </div>

          <p className="text-xs text-[var(--fg-secondary)] leading-relaxed">
            {t(
              "Live per-driver interrupt & DPC execution peaks resolved from kernel ETW (zero Ring-0 driver).",
              "Живые пики прерываний и DPC по конкретным .sys-драйверам из системного ETW (без Ring-0 драйвера)."
            )}
          </p>

          {topDrivers.length === 0 ? (
            <EmptyState
              title={
                running
                  ? t("Waiting for kernel DPC/ISR samples…", "Ожидание данных DPC/ISR…")
                  : t("No driver samples yet", "Данных по драйверам пока нет")
              }
              description={t(
                "Start the Flight Recorder to identify which .sys drivers cause DPC latency spikes.",
                "Запустите регистратор, чтобы увидеть, какие .sys-драйверы создают DPC-спайки."
              )}
            />
          ) : (
            <div className="space-y-2 max-h-[540px] overflow-y-auto overscroll-contain pr-1">
              {topDrivers.map((drv) => {
                const maxMs = drv.max_us / 1000;
                const hot = maxMs >= 1.5;
                const warn = maxMs >= 0.5 && !hot;
                return (
                  <Card.Inset key={drv.driver_name} className="p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs font-semibold text-[var(--fg-primary)] truncate">
                          {drv.driver_name}
                        </span>
                        <Badge mono className="px-1.5 py-0 text-[10px]">
                          {drv.category}
                        </Badge>
                      </div>
                      <span
                        className={`font-mono text-xs font-semibold shrink-0 tabular-nums ${
                          hot
                            ? "text-[var(--status-err-text)]"
                            : warn
                              ? "text-[var(--status-warn-text)]"
                              : "text-[var(--accent-text)]"
                        }`}
                      >
                        {maxMs.toFixed(2)} ms
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--fg-muted)]">
                      <span>
                        avg {drv.avg_us.toFixed(0)} µs · {drv.spike_count}{" "}
                        {t("spikes", "спайк.")} · CPU {drv.last_core}
                      </span>
                      {drv.suggested_fix && (
                        <button
                          type="button"
                          onClick={() => onApplyCauseFix(drv.suggested_fix!)}
                          className="font-sans font-medium text-[var(--accent-text)] hover:underline shrink-0"
                        >
                          {t("Optimize →", "Исправить →")}
                        </button>
                      )}
                    </div>
                  </Card.Inset>
                );
              })}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
