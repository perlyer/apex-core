import { useRef, useState, type DragEvent } from "react";
import { Activity, Sparkles, Trash2, Upload } from "lucide-react";
import { AnimatedModal } from "./UiMotion";
import { useLang } from "../lib/i18n";
import { api, isTauriRuntime } from "../lib/tauri";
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

function formatSignedPct(before: number, after: number, higherIsBetter: boolean): {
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
  const baseInputRef = useRef<HTMLInputElement | null>(null);
  const boostInputRef = useRef<HTMLInputElement | null>(null);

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
    if (!isTauriRuntime()) {
      (slot === "base" ? baseInputRef : boostInputRef).current?.click();
      return;
    }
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
    <AnimatedModal open={open} onClose={onClose} maxWidthClass="max-w-2xl">
      <div className="space-y-4">
        <div className="flex items-start justify-between border-b border-white/[0.08] pb-3 gap-3">
          <div>
            <div className="apex-micro-badge text-emerald-400">
              {t("PRESENTMON / CAPFRAMEX / RTSS CSV", "АНАЛИЗ КАДРОВОГО ВРЕМЕНИ CSV")}
            </div>
            <h3 className="apex-card-title text-base text-zinc-100 mt-1 flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <span>{t("Frame-Time A/B Analyzer", "Сравнение Frame-Time A/B")}</span>
            </h3>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {(baseline || boosted) && (
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-900 px-2 py-1 text-xs text-zinc-400 hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
                <span>{t("Clear", "Сбросить")}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleLoadDemo}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              <Sparkles className="h-3 w-3" />
              <span>{t("Load Demo A/B", "Демо A/B")}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-zinc-400 hover:text-white px-1.5 py-1"
            >
              {t("Close", "Закрыть")}
            </button>
          </div>
        </div>

        <input
          ref={baseInputRef}
          type="file"
          accept=".csv,.txt"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void handleFile("base", file);
          }}
        />
        <input
          ref={boostInputRef}
          type="file"
          accept=".csv,.txt"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void handleFile("boost", file);
          }}
        />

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
            className={`text-left rounded-xl border p-3 flex items-center justify-between gap-2 transition-colors disabled:opacity-60 ${
              dragSlot === "base"
                ? "border-amber-300 bg-amber-500/20"
                : "border-amber-500/35 bg-amber-500/[0.06] hover:border-amber-400/60 hover:bg-amber-500/[0.11]"
            }`}
          >
            <div className="min-w-0">
              <div className="font-semibold text-amber-200">
                {t("A · Baseline CSV (Before)", "A · Базовый CSV (До)")}
              </div>
              <div className="font-mono text-[10.5px] text-zinc-400 truncate mt-0.5">
                {pickingSlot === "base"
                  ? t("Opening file dialog...", "Открытие выбора файла...")
                  : baseline
                    ? `${baseline.label} · ${baseline.frameCount}f`
                    : t("Click or drop PresentMon / CapFrameX CSV", "Нажмите или перетащите CSV")}
              </div>
            </div>
            <Upload className="h-4 w-4 text-amber-300 shrink-0" />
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
            className={`text-left rounded-xl border p-3 flex items-center justify-between gap-2 transition-colors disabled:opacity-60 ${
              dragSlot === "boost"
                ? "border-emerald-300 bg-emerald-500/20"
                : "border-emerald-500/35 bg-emerald-500/[0.06] hover:border-emerald-400/60 hover:bg-emerald-500/[0.11]"
            }`}
          >
            <div className="min-w-0">
              <div className="font-semibold text-emerald-200">
                {t("B · ApexCore CSV (After)", "B · ApexCore CSV (После)")}
              </div>
              <div className="font-mono text-[10.5px] text-zinc-400 truncate mt-0.5">
                {pickingSlot === "boost"
                  ? t("Opening file dialog...", "Открытие выбора файла...")
                  : boosted
                    ? `${boosted.label} · ${boosted.frameCount}f`
                    : t("Click or drop PresentMon / CapFrameX CSV", "Нажмите или перетащите CSV")}
              </div>
            </div>
            <Upload className="h-4 w-4 text-emerald-300 shrink-0" />
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {error}
          </div>
        )}

        {!baseline && !boosted && (
          <div className="rounded-xl border border-dashed border-white/[0.10] bg-[#0b0c10]/60 px-4 py-6 text-center space-y-2 text-xs text-zinc-400">
            <div>
              {t(
                "Pick two PresentMon, CapFrameX, FrameView, or RTSS CSV captures (or drag & drop them above) to compare Avg FPS, 1% / 0.1% Low, P99, and stutters.",
                "Выберите два CSV-лога PresentMon, CapFrameX, FrameView или RTSS (либо перетащите их выше) для сравнения Avg FPS, 1% / 0.1% Low, P99 и статтеров."
              )}
            </div>
            <div className="text-[11px] text-zinc-500">
              {t(
                "No logs yet? Click «Load Demo A/B» to preview an instant comparison.",
                "Нет логов под рукой? Нажмите «Демо A/B», чтобы сразу посмотреть пример сравнения."
              )}
            </div>
          </div>
        )}

        {(baseline || boosted) && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono">
              <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                <div className="text-[10px] font-sans text-zinc-500">Avg FPS</div>
                <div className="text-sm font-bold text-zinc-100 mt-0.5">
                  {(boosted ?? baseline)!.avgFps.toFixed(0)}
                </div>
                {avgDelta && (
                  <div className={`text-[10px] ${avgDelta.good ? "text-emerald-400" : "text-amber-400"}`}>
                    {avgDelta.text}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                <div className="text-[10px] font-sans text-zinc-500">1% Low</div>
                <div className="text-sm font-bold text-emerald-300 mt-0.5">
                  {(boosted ?? baseline)!.low1Fps.toFixed(0)}
                </div>
                {low1Delta && (
                  <div className={`text-[10px] ${low1Delta.good ? "text-emerald-400" : "text-amber-400"}`}>
                    {low1Delta.text}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                <div className="text-[10px] font-sans text-zinc-500">0.1% Low</div>
                <div className="text-sm font-bold text-blue-300 mt-0.5">
                  {(boosted ?? baseline)!.low01Fps.toFixed(0)}
                </div>
                {low01Delta && (
                  <div className={`text-[10px] ${low01Delta.good ? "text-emerald-400" : "text-amber-400"}`}>
                    {low01Delta.text}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                <div className="text-[10px] font-sans text-zinc-500">P99 ms</div>
                <div className="text-sm font-bold text-zinc-100 mt-0.5">
                  {(boosted ?? baseline)!.p99Ms.toFixed(2)}
                </div>
                {p99Delta && (
                  <div className={`text-[10px] ${p99Delta.good ? "text-emerald-400" : "text-amber-400"}`}>
                    {p99Delta.text}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-2.5 py-2">
                <div className="text-[10px] font-sans text-zinc-500">{t("Stutters", "Статтеры")}</div>
                <div className="text-sm font-bold text-amber-300 mt-0.5">
                  {(boosted ?? baseline)!.stutterCount}
                </div>
                {baseline && boosted && (
                  <div className="text-[10px] text-zinc-400">
                    {baseline.stutterCount} → {boosted.stutterCount}
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0b0c10] p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
                <span>{t("Frame-Time Curve (lower & flatter is smoother)", "График времени кадра (ниже и ровнее = плавнее)")}</span>
                <div className="flex items-center gap-3">
                  {baseline && (
                    <span className="inline-flex items-center gap-1 text-amber-300">
                      <span className="h-2 w-2 rounded-full bg-amber-400" />
                      Baseline
                    </span>
                  )}
                  {boosted && (
                    <span className="inline-flex items-center gap-1 text-emerald-300">
                      <span className="h-2 w-2 rounded-full bg-emerald-400" />
                      ApexCore
                    </span>
                  )}
                </div>
              </div>
              <svg viewBox="0 0 560 120" className="w-full h-32 overflow-visible">
                <line x1="0" x2="560" y1="112" y2="112" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
                <line x1="0" x2="560" y1="60" y2="60" stroke="rgba(255,255,255,0.05)" strokeDasharray="4 4" strokeWidth="1" />
                {baseline && (
                  <polyline
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth="1.6"
                    strokeOpacity="0.85"
                    strokeLinejoin="round"
                    points={toPolyline(baseline.curveMs)}
                  />
                )}
                {boosted && (
                  <polyline
                    fill="none"
                    stroke="#34d399"
                    strokeWidth="1.9"
                    strokeLinejoin="round"
                    points={toPolyline(boosted.curveMs)}
                  />
                )}
              </svg>
              <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500">
                <span>0 ms</span>
                <span>Peak {maxCurveMs.toFixed(1)} ms · Column: {(boosted ?? baseline)!.sourceColumn}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </AnimatedModal>
  );
}
