import { useId, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "./cn";

export interface MetricTileProps {
  label: string;
  value: ReactNode;
  meta?: ReactNode;
  sublabel?: ReactNode;
  icon?: ReactNode;
  barPct?: number;
  barTone?: "accent" | "ok" | "warn" | "err" | "info";
  sparkline?: number[];
  sparkMax?: number;
  onClick?: () => void;
  className?: string;
}

const BAR_COLORS: Record<NonNullable<MetricTileProps["barTone"]>, string> = {
  accent: "bg-[var(--accent)]",
  ok: "bg-[var(--status-ok)]",
  warn: "bg-[var(--status-warn)]",
  err: "bg-[var(--status-err)]",
  info: "bg-[var(--series-blue)]",
};

const SPARK_STROKE: Record<NonNullable<MetricTileProps["barTone"]>, string> = {
  accent: "var(--accent-text)",
  ok: "var(--status-ok)",
  warn: "var(--status-warn)",
  err: "var(--status-err)",
  info: "var(--series-blue)",
};

function MiniSparkline({
  data,
  maxOverride,
  stroke,
}: {
  data: number[];
  maxOverride?: number;
  stroke: string;
}) {
  const gradId = useId();
  if (data.length < 2) return null;
  const recent = data.slice(-24);
  const peak = Math.max(maxOverride ?? 0, 0.5, ...recent);
  const w = 64;
  const h = 22;
  const pts = recent
    .map((v, idx) => {
      const x = (idx / Math.max(1, recent.length - 1)) * w;
      const y = h - Math.min(1, Math.max(0, v) / peak) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="w-16 h-[22px] shrink-0 overflow-visible opacity-85 group-hover:opacity-100 transition-opacity"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon fill={`url(#${gradId})`} points={`0,${h} ${pts} ${w},${h}`} />
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.45"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts}
      />
    </svg>
  );
}

export function MetricTile({
  label,
  value,
  meta,
  sublabel,
  icon,
  barPct,
  barTone = "accent",
  sparkline,
  sparkMax,
  onClick,
  className,
}: MetricTileProps) {
  const clamped = barPct === undefined ? undefined : Math.max(0, Math.min(100, barPct));

  const inner = (
    <div className="flex flex-col justify-between h-full min-w-0">
      <div>
        <div className="flex items-center justify-between gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--fg-secondary)] truncate">
            {icon && <span className="text-[var(--fg-muted)] shrink-0">{icon}</span>}
            <span className="truncate">{label}</span>
          </span>
          <span className="inline-flex items-center gap-1 shrink-0">
            {meta && (
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--fg-muted)]">
                {meta}
              </span>
            )}
            {onClick && (
              <ArrowUpRight
                className="h-3 w-3 text-[var(--fg-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
          </span>
        </div>

        <div className="mt-2 flex items-end justify-between gap-2 min-w-0">
          <div className="font-mono text-[19px] font-semibold leading-tight tracking-tight tabular-nums text-[var(--fg-primary)] truncate">
            {value}
          </div>
          {sparkline && sparkline.length >= 2 && (
            <MiniSparkline
              data={sparkline}
              maxOverride={sparkMax}
              stroke={SPARK_STROKE[barTone]}
            />
          )}
        </div>
      </div>

      <div className="mt-2.5 space-y-1.5">
        <div className="h-1.5 w-full rounded-full bg-[var(--bg-inset)] overflow-hidden border border-[var(--border-subtle)]">
          {clamped !== undefined ? (
            <div
              className={cn(
                "h-full rounded-full transition-[width] duration-300 ease-out",
                BAR_COLORS[barTone]
              )}
              style={{ width: `${clamped}%` }}
            />
          ) : (
            <div className="h-full w-full bg-transparent" />
          )}
        </div>

        {sublabel && (
          <div className="text-[11px] text-[var(--fg-muted)] truncate leading-snug">
            {sublabel}
          </div>
        )}
      </div>
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "group apex-surface apex-tile-lift rounded-[10px] p-3.5 text-left w-full h-full min-w-0 hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-strong)]",
          className
        )}
      >
        {inner}
      </button>
    );
  }

  return (
    <div className={cn("apex-surface rounded-[10px] p-3.5 h-full min-w-0", className)}>{inner}</div>
  );
}
