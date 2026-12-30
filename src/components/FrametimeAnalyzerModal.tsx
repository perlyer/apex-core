import { useState, type DragEvent } from "react";
import { Activity, Sparkles, Trash2, Upload, X } from "lucide-react";
import { AnimatedModal } from "./UiMotion";
import { Button, Card, EmptyState, IconButton } from "./ui";
import { useLang } from "../lib/i18n";
import { api } from "../lib/tauri";
import {
  DEMO_BASELINE_CSV,
  DEMO_BOOSTED_CSV,
  parseFrametimeCsv,
  type FrametimeReport,
} from "../lib/frametimeParser";

interface FrametimeAnalyzerModalProps {
  open: boolean;
  onClose: () => void;
}

function formatSignedPct(
  before: number,
  after: number,
  higherIsBetter: boolean
): {
  text: string;
  good: boolean;
} {
  if (before <= 0) return { text: "—", good: true };
  const pct = ((after - before) / before) * 100;
  const good = higherIsBetter ? pct >= 0 : pct <= 0;
  return { text: `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`, good };
}

export function FrametimeAnalyzerModal({ open, onClose }: FrametimeAnalyzerModalProps) {
  const { t } = useLang();
  const [baseline, setBaseline] = useState<FrametimeReport | null>(null);
  const [boosted, setBoosted] = useState<FrametimeReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickingSlot, setPickingSlot] = useState<"base" | "boost" | null>(null);
  const [dragSlot, setDragSlot] = useState<"base" | "boost" | null>(null);

  function applyParsedCsv(slot: "base" | "boost", text: string, label: string) {
    const rep = parseFrametimeCsv(text, label);
    if (slot === "base") setBaseline(rep);
    else setBoosted(rep);
  }

  async function handleFile(slot: "base" | "boost", file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      applyParsedCsv(slot, text, file.name);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handlePickSlot(slot: "base" | "boost") {
    if (pickingSlot !== null) return;
    setError(null);
    setPickingSlot(slot);
    try {
      const title =
        slot === "base"
          ? t("Select Baseline CSV (Before)", "Выберите базовый CSV (До)")
          : t("Select ApexCore CSV (After)", "Выберите CSV после Boost (После)");
      const picked = await api.pickTextFile(title, "CSV / Frame-Time Logs", ["csv", "txt"]);
      if (picked) {
        applyParsedCsv(slot, picked.content, picked.name);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setPickingSlot(null);
    }
  }

  function handleDrop(slot: "base" | "boost", e: DragEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragSlot(null);
    if (pickingSlot !== null) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void handleFile(slot, file);
    }
  }

  function handleLoadDemo() {
    setError(null);
    setBaseline(parseFrametimeCsv(DEMO_BASELINE_CSV, "demo-baseline-presentmon.csv"));
    setBoosted(parseFrametimeCsv(DEMO_BOOSTED_CSV, "demo-boosted-presentmon.csv"));
  }

  function handleClear() {
    setError(null);
    setBaseline(null);
    setBoosted(null);
  }

  const maxCurveMs = Math.max(
    10,
    ...(baseline?.curveMs ?? []),
    ...(boosted?.curveMs ?? [])
  );

  function toPolyline(curve: number[]): string {
    return curve
      .map((val, idx) => {
        const x = (idx / Math.max(1, curve.length - 1)) * 560;
        const y = 112 - Math.min(1, val / maxCurveMs) * 102;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }

  const avgDelta =
    baseline && boosted ? formatSignedPct(baseline.avgFps, boosted.avgFps, true) : null;
  const low1Delta =
    baseline && boosted ? formatSignedPct(baseline.low1Fps, boosted.low1Fps, true) : null;
  const low01Delta =
    baseline && boosted ? formatSignedPct(baseline.low01Fps, boosted.low01Fps, true) : null;
  const p99Delta =
    baseline && boosted ? formatSignedPct(baseline.p99Ms, boosted.p99Ms, false) : null;

  return (
    <AnimatedModal
      open={open}
      onClose={onClose}
      maxWidthClass="max-w-2xl"
      ariaLabel={t("Frame-Time A/B Analyzer", "Сравнение Frame-Time A/B")}
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
          <div className="min-w-0">
            <div className="apex-micro-badge text-[var(--accent-text)]">
              {t("PRESENTMON / CAPFRAMEX / RTSS CSV", "АНАЛИЗ КАДРОВОГО ВРЕМЕНИ CSV")}
            </div>
            <h2 className="apex-card-title text-base text-[var(--fg-primary)] mt-1 flex items-center gap-2">
              <Activity className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <span>{t("Frame-Time A/B Analyzer", "Сравнение Frame-Time A/B")}</span>
            </h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {(baseline || boosted) && (
              <Button variant="ghost" size="xs" onClick={handleClear}>
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Clear", "Сбросить")}</span>
              </Button>
            )}
            <Button variant="secondary" size="xs" onClick={handleLoadDemo}>
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
              <span>{t("Load Demo A/B", "Демо A/B")}</span>
            </Button>
            <IconButton
              variant="ghost"
              size="xs"
              onClick={onClose}
              aria-label={t("Close", "Закрыть")}
            >
              <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
            </IconButton>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <button
            type="button"
            disabled={pickingSlot !== null}
            onClick={() => void handlePickSlot("base")}
            onDragOver={(e) => {
              e.preventDefault();
              setDragSlot("base");
            }}
            onDragLeave={() => setDragSlot((cur) => (cur === "base" ? null : cur))}
            onDrop={(e) => handleDrop("base", e)}
            className={`text-left rounded-lg border p-3 flex items-center justify-between gap-2 disabled:opacity-60 ${
              dragSlot === "base"
                ? "border-[var(--status-warn)] bg-[var(--status-warn-bg)]"
                : "border-[var(--status-warn-border)] bg-[var(--bg-inset)] hover:bg-[var(--bg-surface-hover)]"
            }`}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[var(--status-warn-text)]">
                {t("A · Baseline CSV (Before)", "A · Базовый CSV (До)")}
              </div>
              <div className="font-mono text-[11px] text-[var(--fg-secondary)] truncate mt-0.5">
                {pickingSlot === "base"
                  ? t("Opening file dialog…", "Открытие выбора файла…")
                  : baseline
                    ? `${baseline.label} · ${baseline.frameCount}f`
                    : t("Click or drop PresentMon / CapFrameX CSV", "Нажмите или перетащите CSV")}
              </div>
            </div>
            <Upload className="h-4 w-4 text-[var(--status-warn-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={pickingSlot !== null}
            onClick={() => void handlePickSlot("boost")}
            onDragOver={(e) => {
              e.preventDefault();
              setDragSlot("boost");
            }}
            onDragLeave={() => setDragSlot((cur) => (cur === "boost" ? null : cur))}
            onDrop={(e) => handleDrop("boost", e)}
            className={`text-left rounded-lg border p-3 flex items-center justify-between gap-2 disabled:opacity-60 ${
              dragSlot === "boost"
                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                : "border-[var(--accent-border)] bg-[var(--bg-inset)] hover:bg-[var(--bg-surface-hover)]"
            }`}
          >
            <div className="min-w-0">
              <div className="font-semibold text-[var(--accent-text)]">
                {t("B · ApexCore CSV (After)", "B · ApexCore CSV (После)")}
              </div>
              <div className="font-mono text-[11px] text-[var(--fg-secondary)] truncate mt-0.5">
                {pickingSlot === "boost"
                  ? t("Opening file dialog…", "Открытие выбора файла…")
                  : boosted
                    ? `${boosted.label} · ${boosted.frameCount}f`
                    : t("Click or drop PresentMon / CapFrameX CSV", "Нажмите или перетащите CSV")}
              </div>
            </div>
            <Upload className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-text)]">
            {error}
          </div>
        )}

        {!baseline && !boosted && (
          <EmptyState
            icon={<Activity className="h-5 w-5" strokeWidth={1.65} aria-hidden="true" />}
            title={t("Compare before & after captures", "Сравните замеры «до» и «после»")}
            description={t(
              "Pick two PresentMon, CapFrameX, FrameView, or RTSS CSV captures above to compare Avg FPS, 1% / 0.1% Low, P99, and stutters — or click Load Demo A/B.",
              "Выберите два CSV-лога PresentMon, CapFrameX, FrameView или RTSS выше для сравнения Avg FPS, 1% / 0.1% Low, P99 и статтеров — либо нажмите «Демо A/B»."
            )}
          />
        )}

        {(baseline || boosted) && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono tabular-nums">
              <Card.Inset className="px-2.5 py-2">
                <div className="text-[10.5px] font-sans text-[var(--fg-muted)]">Avg FPS</div>
                <div className="text-sm font-semibold text-[var(--fg-primary)] mt-0.5">
                  {(boosted ?? baseline)!.avgFps.toFixed(0)}
                </div>
                {avgDelta && (
                  <div className={`text-[10.5px] ${avgDelta.good ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"}`}>
                    {avgDelta.text}
                  </div>
                )}
              </Card.Inset>

              <Card.Inset className="px-2.5 py-2">
                <div className="text-[10.5px] font-sans text-[var(--fg-muted)]">1% Low</div>
                <div className="text-sm font-semibold text-[var(--accent-text)] mt-0.5">
                  {(boosted ?? baseline)!.low1Fps.toFixed(0)}
                </div>
                {low1Delta && (
                  <div className={`text-[10.5px] ${low1Delta.good ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"}`}>
                    {low1Delta.text}
                  </div>
                )}
              </Card.Inset>

              <Card.Inset className="px-2.5 py-2">
                <div className="text-[10.5px] font-sans text-[var(--fg-muted)]">0.1% Low</div>
                <div className="text-sm font-semibold text-[var(--series-blue-text)] mt-0.5">
                  {(boosted ?? baseline)!.low01Fps.toFixed(0)}
                </div>
                {low01Delta && (
                  <div className={`text-[10.5px] ${low01Delta.good ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"}`}>
                    {low01Delta.text}
                  </div>
                )}
              </Card.Inset>

              <Card.Inset className="px-2.5 py-2">
                <div className="text-[10.5px] font-sans text-[var(--fg-muted)]">P99 ms</div>
                <div className="text-sm font-semibold text-[var(--fg-primary)] mt-0.5">
                  {(boosted ?? baseline)!.p99Ms.toFixed(2)}
                </div>
                {p99Delta && (
                  <div className={`text-[10.5px] ${p99Delta.good ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"}`}>
                    {p99Delta.text}
                  </div>
                )}
              </Card.Inset>

              <Card.Inset className="px-2.5 py-2">
                <div className="text-[10.5px] font-sans text-[var(--fg-muted)]">
                  {t("Stutters", "Статтеры")}
                </div>
                <div className="text-sm font-semibold text-[var(--status-warn-text)] mt-0.5">
                  {(boosted ?? baseline)!.stutterCount}
                </div>
                {baseline && boosted && (
                  <div className="text-[10.5px] text-[var(--fg-muted)]">
                    {baseline.stutterCount} → {boosted.stutterCount}
                  </div>
                )}
              </Card.Inset>
            </div>

            <Card.Inset className="p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--fg-secondary)]">
                <span>
                  {t("Frame-Time Curve (lower & flatter is smoother)", "График времени кадра (ниже и ровнее = плавнее)")}
                </span>
                <div className="flex items-center gap-3">
                  {baseline && (
                    <span className="inline-flex items-center gap-1.5 text-[var(--status-warn-text)]">
                      <span className="h-2 w-2 rounded-full bg-[var(--status-warn)]" />
                      Baseline
                    </span>
                  )}
                  {boosted && (
                    <span className="inline-flex items-center gap-1.5 text-[var(--accent-text)]">
                      <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
                      ApexCore
                    </span>
                  )}
                </div>
              </div>
              <svg viewBox="0 0 560 120" className="w-full h-32 overflow-visible" aria-hidden="true">
                <line x1="0" x2="560" y1="112" y2="112" stroke="var(--border-default)" strokeWidth="1" />
                <line x1="0" x2="560" y1="60" y2="60" stroke="var(--border-subtle)" strokeDasharray="4 4" strokeWidth="1" />
                {baseline && (
                  <polyline
                    fill="none"
                    stroke="var(--status-warn)"
                    strokeWidth="1.6"
                    strokeOpacity="0.85"
                    strokeLinejoin="round"
                    points={toPolyline(baseline.curveMs)}
                  />
                )}
                {boosted && (
                  <polyline
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="1.9"
                    strokeLinejoin="round"
                    points={toPolyline(boosted.curveMs)}
                  />
                )}
              </svg>
              <div className="flex items-center justify-between text-[10.5px] font-mono text-[var(--fg-muted)]">
                <span>0 ms</span>
                <span>
                  Peak {maxCurveMs.toFixed(1)} ms · Column: {(boosted ?? baseline)!.sourceColumn}
                </span>
              </div>
            </Card.Inset>
          </div>
        )}
      </div>
    </AnimatedModal>
  );
}
