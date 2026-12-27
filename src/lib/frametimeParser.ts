// Pure TypeScript PresentMon / CapFrameX / FrameView / RTSS frame-time CSV parser.
// Compatible with Node --experimental-strip-types (no enums, no parameter properties).

export interface FrametimeReport {
  label: string;
  sourceColumn: string;
  frameCount: number;
  durationSec: number;
  avgFps: number;
  low1Fps: number;
  low01Fps: number;
  avgMs: number;
  p99Ms: number;
  maxMs: number;
  stutterCount: number;
  stutterPct: number;
  curveMs: number[];
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

const KNOWN_COLUMNS = [
  "msbetweenpresents",
  "msbetweendisplaychange",
  "frametime",
  "frame_time_ms",
  "frametimems",
  "frame time (ms)",
  "ms_between_presents",
];

function detectHeaderAndColumn(lines: string[]): {
  headerIdx: number;
  colIdx: number;
  colName: string;
  delimiter: string;
} {
  const limit = Math.min(lines.length, 30);
  for (let i = 0; i < limit; i++) {
    const raw = lines[i];
    if (!raw || !raw.trim()) continue;
    const delimiter =
      raw.includes("\t") && !raw.includes(",")
        ? "\t"
        : raw.includes(";") && raw.split(";").length > raw.split(",").length
          ? ";"
          : ",";
    const cols = splitCsvLine(raw, delimiter);
    for (let c = 0; c < cols.length; c++) {
      const norm = cols[c].toLowerCase().replace(/\s+/g, " ").trim();
      if (KNOWN_COLUMNS.includes(norm)) {
        return { headerIdx: i, colIdx: c, colName: cols[c], delimiter };
      }
    }
  }
  throw new Error(
    "Unsupported CSV format: expected PresentMon 'MsBetweenPresents', CapFrameX, FrameView, or RTSS 'Frametime' column."
  );
}

function downsampleCurve(values: number[], maxPoints: number): number[] {
  if (values.length <= maxPoints) return values;
  const out: number[] = [];
  const n = values.length;
  for (let i = 0; i < maxPoints; i++) {
    const start = Math.floor((i * n) / maxPoints);
    const end = Math.max(start + 1, Math.min(n, Math.floor(((i + 1) * n) / maxPoints)));
    let maxVal = 0;
    for (let j = start; j < end; j++) {
      if (values[j] > maxVal) maxVal = values[j];
    }
    out.push(maxVal);
  }
  return out;
}

export function parseFrametimeCsv(text: string, label = "Capture"): FrametimeReport {
  const cleaned = text.replace(/^\uFEFF/, "");
  const lines = cleaned.split(/\r?\n/);
  const { headerIdx, colIdx, colName, delimiter } = detectHeaderAndColumn(lines);

  const frameTimesMs: number[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    const cells = splitCsvLine(line, delimiter);
    if (colIdx >= cells.length) continue;
    const rawNum = cells[colIdx].replace(",", ".");
    const val = Number.parseFloat(rawNum);
    if (Number.isFinite(val) && val > 0.1 && val < 2000) {
      frameTimesMs.push(val);
    }
  }

  if (frameTimesMs.length < 10) {
    throw new Error(
      `Not enough valid frame-time samples (${frameTimesMs.length} found; need at least 10).`
    );
  }

  const totalMs = frameTimesMs.reduce((a, b) => a + b, 0);
  const avgMs = totalMs / frameTimesMs.length;
  const avgFps = 1000 / avgMs;

  const sortedDesc = [...frameTimesMs].sort((a, b) => b - a);
  const idx1 = Math.max(1, Math.ceil(sortedDesc.length * 0.01));
  const idx01 = Math.max(1, Math.ceil(sortedDesc.length * 0.001));

  const worst1AvgMs = sortedDesc.slice(0, idx1).reduce((a, b) => a + b, 0) / idx1;
  const worst01AvgMs = sortedDesc.slice(0, idx01).reduce((a, b) => a + b, 0) / idx01;
  const p99Ms = sortedDesc[Math.min(sortedDesc.length - 1, idx1 - 1)];
  const maxMs = sortedDesc[0];

  const sortedAsc = [...frameTimesMs].sort((a, b) => a - b);
  const medianMs = sortedAsc[Math.floor(sortedAsc.length / 2)];
  const stutterThreshold = Math.max(avgMs * 2, medianMs + 10);
  const stutterCount = frameTimesMs.filter((ms) => ms > stutterThreshold).length;

  return {
    label,
    sourceColumn: colName,
    frameCount: frameTimesMs.length,
    durationSec: totalMs / 1000,
    avgFps,
    low1Fps: 1000 / worst1AvgMs,
    low01Fps: 1000 / worst01AvgMs,
    avgMs,
    p99Ms,
    maxMs,
    stutterCount,
    stutterPct: (stutterCount / frameTimesMs.length) * 100,
    curveMs: downsampleCurve(frameTimesMs, 120),
  };
}

function buildSyntheticPresentMonCsv(samples: number[]): string {
  const rows = ["Application,ProcessID,MsBetweenPresents"];
  for (const ms of samples) {
    rows.push(`cs2.exe,4210,${ms.toFixed(3)}`);
  }
  return rows.join("\n");
}

// Deterministic demo captures showing realistic 1% / 0.1% Low improvement
export const DEMO_BASELINE_CSV = buildSyntheticPresentMonCsv(
  Array.from({ length: 180 }, (_, i) => {
    const wave = Math.sin(i * 0.35) * 0.8 + (i % 7 === 0 ? 1.8 : 0);
    const spike = i === 32 || i === 88 || i === 141 ? 14.5 : i % 29 === 0 ? 6.2 : 0;
    return 4.4 + Math.max(0, wave) + spike;
  })
);

export const DEMO_BOOSTED_CSV = buildSyntheticPresentMonCsv(
  Array.from({ length: 180 }, (_, i) => {
    const wave = Math.sin(i * 0.35) * 0.35 + (i % 13 === 0 ? 0.55 : 0);
    const spike = i === 88 ? 2.4 : 0;
    return 4.1 + Math.max(0, wave) + spike;
  })
);
