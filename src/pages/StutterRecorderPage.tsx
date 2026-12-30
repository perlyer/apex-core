import { useMemo, useState } from "react";
import { motion } from "framer-motion";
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

const SENSITIVITIES: Array<{
  id: "sensitive" | "balanced" | "strict";
  labelEn: string;
  labelRu: string;
}> = [
  { id: "sensitive", labelEn: "Sensitive", labelRu: "Чувствит." },
  { id: "balanced", labelEn: "Balanced", labelRu: "Баланс" },
  { id: "strict", labelEn: "Strict", labelRu: "Строгий" },
];

function confidenceColor(conf: number): string {
  if (conf >= 0.8) return "bg-red-500/80 text-red-200 border-red-500/40";
  if (conf >= 0.62) return "bg-amber-500/75 text-amber-200 border-amber-500/40";
  return "bg-blue-500/75 text-blue-200 border-blue-500/40";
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
      <div className="h-24 rounded-lg border border-dashed border-white/[0.08] bg-[#0b0c10] flex items-center justify-center text-xs text-zinc-500">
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
    <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-2.5">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-24 overflow-visible">
        <line
          x1="0"
          y1={baseY}
          x2={w}
          y2={baseY}
          stroke="rgba(16,185,129,0.35)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />
        <line
          x1="0"
          y1={threshY}
          x2={w}
          y2={threshY}
          stroke="rgba(239,68,68,0.35)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <polyline
          fill="none"
          stroke="#60a5fa"
          strokeWidth="1.75"
          strokeLinejoin="round"
          points={points}
        />
        {samples.map((v, idx) => {
          if (v < spikeThresh) return null;
          const cx = idx * stepX;
          const cy = h - Math.min(1, v / maxMs) * (h - 10) - 4;
          return <circle key={idx} cx={cx} cy={cy} r="2.8" fill="#f87171" />;
        })}
      </svg>
    </div>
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

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Radio
                className={`h-4 w-4 ${running ? "text-emerald-400 animate-pulse" : "text-blue-400"}`}
              />
              <h1 className="apex-hero-title text-base text-zinc-100">
                {t("ETW Stutter Flight Recorder", "ETW «Чёрный ящик» статтеров")}
              </h1>
              <span
                className={`apex-micro-badge px-2 py-0.5 rounded border ${
                  running
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-zinc-700 bg-zinc-900 text-zinc-400"
                }`}
              >
                {running ? t("RECORDING LIVE", "ЗАПИСЬ LIVE") : t("STANDBY", "ОЖИДАНИЕ")}
              </span>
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
            <p className="text-xs text-zinc-400 max-w-2xl">
              {t(
                "Captures real-time frame pacing, audio glitches, D3D12 shader compiles & exact .sys kernel DPC drivers in a rolling ring buffer — freezing 280 ms around each stutter to pinpoint the root cause.",
                "Отслеживает фреймтаймы, аудио-глитчи, компиляцию шейдеров D3D12 и точные .sys драйверы DPC в кольцевом буфере — замораживая 280 мс вокруг каждого фриза для точной причины."
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {!isAdmin ? (
              <button
                type="button"
                onClick={() => void onRequestElevation()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>{t("Run as Admin for ETW", "Запустить от имени Админа")}</span>
              </button>
            ) : running ? (
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.97 }}
                disabled={busy}
                onClick={() => void onStop()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/50 bg-red-500/15 px-3.5 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-50"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>{t("Stop Recorder", "Остановить запись")}</span>
              </motion.button>
            ) : (
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.97 }}
                disabled={busy}
                onClick={() => void onStart()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-3.5 py-2 text-xs font-semibold text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>{t("Start Flight Recorder", "Запустить регистратор")}</span>
              </motion.button>
            )}

            <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#0b0c10] p-0.5 text-[11px]">
              {SENSITIVITIES.map((s) => {
                const active = (snapshot?.sensitivity ?? "balanced") === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => void onSetSensitivity(s.id)}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      active
                        ? "bg-blue-500/25 text-blue-200 font-semibold"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {t(s.labelEn, s.labelRu)}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              disabled={reports.length === 0}
              onClick={() => void onExportReports()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-[#0b0c10] px-2.5 py-2 text-xs text-zinc-200 hover:border-zinc-500 disabled:opacity-40"
              title={t("Export stutter reports as JSON", "Экспортировать отчёты в JSON")}
            >
              <Download className="h-3.5 w-3.5" />
              <span>JSON</span>
            </button>

            <button
              type="button"
              disabled={reports.length === 0 && topDrivers.length === 0}
              onClick={() => void onClearReports()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-[#0b0c10] px-2.5 py-2 text-xs text-zinc-300 hover:border-red-500/45 hover:text-red-200 disabled:opacity-40"
              title={t("Clear captured reports", "Очистить отчёты")}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {snapshot?.last_error && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{snapshot.last_error}</span>
          </div>
        )}

        {/* Live Telemetry Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
            <div className="text-[10.5px] text-zinc-500">{t("Avg FPS", "Средний FPS")}</div>
            <div className="font-mono text-base font-bold text-zinc-100 mt-0.5 tabular-nums">
              {snapshot && snapshot.avg_fps > 0 ? snapshot.avg_fps.toFixed(1) : "—"}
            </div>
            <div className="text-[10px] font-mono text-zinc-500">
              {snapshot?.display_hz ?? 60} Hz {snapshot?.target_exe ? `· ${snapshot.target_exe}` : ""}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
            <div className="text-[10.5px] text-zinc-500">1% Low</div>
            <div className="font-mono text-base font-bold text-emerald-300 mt-0.5 tabular-nums">
              {snapshot && snapshot.low_1_fps > 0 ? snapshot.low_1_fps.toFixed(1) : "—"}
            </div>
            <div className="text-[10px] font-mono text-zinc-500">
              0.1% Low:{" "}
              {snapshot && snapshot.low_01_fps > 0 ? snapshot.low_01_fps.toFixed(1) : "—"}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
            <div className="text-[10.5px] text-zinc-500">P99 / Median</div>
            <div className="font-mono text-base font-bold text-blue-300 mt-0.5 tabular-nums">
              {snapshot && snapshot.p99_ms > 0 ? `${snapshot.p99_ms.toFixed(1)} ms` : "—"}
            </div>
            <div className="text-[10px] font-mono text-zinc-500">
              med: {snapshot && snapshot.median_ms > 0 ? `${snapshot.median_ms.toFixed(1)} ms` : "—"}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
            <div className="text-[10.5px] text-zinc-500">{t("Stutters", "Статтеры")}</div>
            <div className="font-mono text-base font-bold text-red-300 mt-0.5 tabular-nums">
              {snapshot?.stutter_count ?? 0}
            </div>
            <div className="text-[10px] font-mono text-zinc-500">
              {t("Judder", "Джаддер")}: {snapshot?.judder_count ?? 0}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
            <div className="text-[10.5px] text-zinc-500">{t("Audio / DWM", "Аудио / DWM")}</div>
            <div className="font-mono text-base font-bold text-amber-300 mt-0.5 tabular-nums">
              {snapshot?.audio_glitch_count ?? 0}{" "}
              <span className="text-xs text-zinc-500">/ {snapshot?.dwm_glitch_count ?? 0}</span>
            </div>
            <div className="text-[10px] font-mono text-zinc-500">
              {t("GlitchDetection ETW", "GlitchDetection ETW")}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3">
            <div className="text-[10.5px] text-zinc-500">{t("Active Frames", "Кадров")}</div>
            <div className="font-mono text-base font-bold text-zinc-200 mt-0.5 tabular-nums">
              {snapshot?.total_frames ?? 0}
            </div>
            <div className="text-[10px] font-mono text-zinc-500">
              {t("Lost ETW", "Потерь ETW")}: {snapshot?.events_lost ?? 0}
            </div>
          </div>
        </div>

        {/* Live Frame-Time Sparkline */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-blue-400" />
              {t(
                "Live Frame-Time Cadence (DXGI / DxgKrnl · loading pauses ≥ 2s filtered)",
                "Живой ритм фреймтаймов (DXGI / DxgKrnl · экраны загрузки ≥ 2с отфильтрованы)"
              )}
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              {t("Green = median · Red = spike threshold", "Зелёная = медиана · Красная = порог спайка")}
            </span>
          </div>
          <FrametimeSparkline
            samples={snapshot?.recent_frametimes_ms ?? []}
            baselineMs={snapshot?.median_ms || 16.67}
          />
        </div>
      </div>

      {/* Main 2-Column Diagnostics: Frozen Reports + Top Kernel DPC Drivers */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left: Frozen 280ms Flight Recorder Reports (7 cols) */}
        <div className="xl:col-span-7 rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Flame className="h-4 w-4 text-red-400" />
              <h2 className="apex-card-title text-sm text-zinc-100">
                {t("Captured Stutter Reports (~280 ms Window)", "Зафиксированные фризы (окно ~280 мс)")}
              </h2>
              <span className="apex-micro-badge text-zinc-400">{reports.length}</span>
            </div>
          </div>

          {reports.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.08] bg-[#0b0c10] p-6 text-center space-y-1.5">
              <ShieldCheck className="h-6 w-6 text-emerald-400/80 mx-auto" />
              <div className="text-xs font-medium text-zinc-300">
                {running
                  ? t(
                      "Monitoring active — no frame stutters triggered yet.",
                      "Мониторинг активен — фризы пока не зафиксированы."
                    )
                  : t(
                      "Start the Flight Recorder and launch a game to capture root-cause stutter snapshots.",
                      "Запустите регистратор и откройте игру — при любом фризе здесь появится разбор причины."
                    )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Compact clickable list */}
              <div className="flex gap-2 overflow-x-auto pb-1">
                {reports.slice(0, 12).map((rep) => {
                  const active = selectedReport?.id === rep.id;
                  const top = rep.causes[0];
                  return (
                    <button
                      key={rep.id}
                      type="button"
                      onClick={() => setSelectedReportId(rep.id)}
                      className={`shrink-0 text-left rounded-lg border px-3 py-2 transition-colors min-w-[165px] ${
                        active
                          ? "border-blue-500/50 bg-[#151824]"
                          : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.18]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-bold text-red-300">
                          {rep.frame_ms.toFixed(1)} ms
                        </span>
                        <span className="text-[10px] font-mono text-zinc-500">{rep.timestamp}</span>
                      </div>
                      <div className="text-[10.5px] text-zinc-300 truncate mt-0.5">
                        {top ? (isEn ? top.title_en : top.title_ru) : rep.trigger_kind}
                      </div>
                      <div className="flex items-center gap-1.5 mt-1">
                        <span className="px-1.5 py-0.2 rounded bg-zinc-800 text-[9.5px] font-mono uppercase text-zinc-400">
                          {rep.trigger_kind}
                        </span>
                        {rep.audio_correl && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-amber-500/15 text-[9.5px] font-mono text-amber-300">
                            <Volume2 className="h-2.5 w-2.5" />
                            Audio
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Detailed inspector for selected stutter */}
              {selectedReport && (
                <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-4 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-sm font-bold text-red-300">
                        {selectedReport.frame_ms.toFixed(1)} ms
                      </span>
                      <span className="text-xs text-zinc-500">
                        vs {selectedReport.baseline_ms.toFixed(1)} ms {t("baseline", "база")} ·{" "}
                        {selectedReport.display_hz} Hz
                      </span>
                      {selectedReport.target_exe && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 font-mono text-[10.5px]">
                          {selectedReport.target_exe}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-zinc-500">
                      {selectedReport.timestamp} · {selectedReport.window_ms} ms window
                    </span>
                  </div>

                  {/* Probable Causes with Confidence & 1-Click Fix */}
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                      {t("Ranked Probable Causes", "Вероятные причины (Confidence)")}
                    </div>
                    {selectedReport.causes.map((cause, idx) => (
                      <div
                        key={`${cause.cause_id}-${idx}`}
                        className="rounded-lg border border-white/[0.07] bg-[#101116] p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`px-1.5 py-0.5 rounded border font-mono text-[10.5px] font-bold shrink-0 ${confidenceColor(
                                cause.confidence
                              )}`}
                            >
                              {Math.round(cause.confidence * 100)}%
                            </span>
                            <span className="text-xs font-semibold text-zinc-100 truncate">
                              {isEn ? cause.title_en : cause.title_ru}
                            </span>
                          </div>
                          {cause.fix_action && (
                            <button
                              type="button"
                              onClick={() => onApplyCauseFix(cause.fix_action!)}
                              className="inline-flex items-center gap-1 rounded-md border border-blue-500/45 bg-blue-500/15 px-2.5 py-1 text-[11px] font-medium text-blue-200 hover:bg-blue-500/25 shrink-0"
                            >
                              <Wrench className="h-3 w-3" />
                              <span>
                                {isEn
                                  ? cause.fix_label_en ?? "Fix in ApexCore"
                                  : cause.fix_label_ru ?? "Исправить"}
                              </span>
                            </button>
                          )}
                        </div>
                        <p className="text-[11.5px] text-zinc-400 leading-relaxed">
                          {isEn ? cause.detail_en : cause.detail_ru}
                        </p>
                      </div>
                    ))}
                  </div>

                  {/* Supporting Evidence Timeline */}
                  {selectedReport.timeline.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        {t("Frozen Window Timeline", "Таймлайн событий в окне")}
                      </div>
                      <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                        {selectedReport.timeline.map((ev, i) => (
                          <div
                            key={i}
                            className="flex items-center justify-between gap-2 text-[11px] font-mono rounded bg-[#101116] px-2.5 py-1 border border-white/[0.04]"
                          >
                            <span className="text-zinc-500 w-16 shrink-0">
                              {ev.offset_ms >= 0 ? `+${ev.offset_ms.toFixed(1)}` : ev.offset_ms.toFixed(1)}{" "}
                              ms
                            </span>
                            <span className="px-1.5 rounded bg-zinc-800 text-zinc-300 text-[10px] shrink-0">
                              {ev.kind}
                            </span>
                            <span className="text-zinc-300 truncate flex-1">{ev.label}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Live Kernel DPC/ISR Top Drivers (5 cols) */}
        <div className="xl:col-span-5 rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-blue-400" />
              <h2 className="apex-card-title text-sm text-zinc-100">
                {t("Top Kernel DPC / ISR Drivers (.sys)", "Топ драйверов DPC / ISR (.sys)")}
              </h2>
            </div>
            <span className="apex-micro-badge text-zinc-500">{topDrivers.length}</span>
          </div>

          <p className="text-xs text-zinc-400">
            {t(
              "Live per-driver interrupt & DPC execution peaks resolved from kernel ETW (zero Ring-0 driver).",
              "Живые пики прерываний и DPC по конкретным .sys-драйверам из системного ETW (без Ring-0 драйвера)."
            )}
          </p>

          {topDrivers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.08] bg-[#0b0c10] p-6 text-center text-xs text-zinc-500">
              {running
                ? t("Waiting for kernel DPC/ISR samples...", "Ожидание данных DPC/ISR от ядра...")
                : t(
                    "Start the Flight Recorder to identify which .sys drivers cause DPC latency spikes.",
                    "Запустите регистратор, чтобы увидеть, какие .sys-драйверы создают DPC-спайки."
                  )}
            </div>
          ) : (
            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
              {topDrivers.map((drv) => {
                const maxMs = drv.max_us / 1000;
                const hot = maxMs >= 1.5;
                const warn = maxMs >= 0.5 && !hot;
                return (
                  <div
                    key={drv.driver_name}
                    className="rounded-lg border border-white/[0.07] bg-[#0b0c10] p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs font-semibold text-zinc-100 truncate">
                          {drv.driver_name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-400 shrink-0">
                          {drv.category}
                        </span>
                      </div>
                      <span
                        className={`font-mono text-xs font-bold shrink-0 tabular-nums ${
                          hot ? "text-red-300" : warn ? "text-amber-300" : "text-emerald-300"
                        }`}
                      >
                        {maxMs.toFixed(2)} ms
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-zinc-500">
                      <span>
                        avg {drv.avg_us.toFixed(0)} µs · {drv.spike_count}{" "}
                        {t("spikes", "спайк.")} · CPU {drv.last_core}
                      </span>
                      {drv.suggested_fix && (
                        <button
                          type="button"
                          onClick={() => onApplyCauseFix(drv.suggested_fix!)}
                          className="text-blue-300 hover:text-blue-200 underline underline-offset-2"
                        >
                          {t("Optimize →", "Оптимизировать →")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
