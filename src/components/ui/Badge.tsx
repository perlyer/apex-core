import type { HTMLAttributes } from "react";
import { cn } from "./cn";

export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "err" | "info" | "vcache";

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    "bg-[var(--bg-inset)] text-[var(--fg-secondary)] border-[var(--border-default)]",
  accent:
    "bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]",
  ok: "bg-[var(--status-ok-bg)] text-[var(--status-ok-text)] border-[var(--status-ok-border)]",
  warn: "bg-[var(--status-warn-bg)] text-[var(--status-warn-text)] border-[var(--status-warn-border)]",
  err: "bg-[var(--status-err-bg)] text-[var(--status-err-text)] border-[var(--status-err-border)]",
  info: "bg-[var(--series-blue-bg)] text-[var(--series-blue-text)] border-[var(--series-blue-border)]",
  vcache:
    "bg-[var(--series-vcache-bg)] text-[var(--series-vcache-text)] border-[var(--series-vcache-border)]",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  mono?: boolean;
}

export function Badge({ tone = "neutral", mono = false, className, children, ...props }: BadgeProps) {
  const isPrimitiveText = typeof children === "string" || typeof children === "number";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 max-w-full min-w-0 rounded border px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap",
        mono && "font-mono tabular-nums",
        TONE_CLASSES[tone],
        className
      )}
      {...props}
    >
      {isPrimitiveText ? <span className="min-w-0 truncate">{children}</span> : children}
    </span>
  );
}

const DOT_CLASSES: Record<"ok" | "warn" | "err" | "idle" | "accent", string> = {
  ok: "bg-[var(--status-ok)]",
  warn: "bg-[var(--status-warn)]",
  err: "bg-[var(--status-err)]",
  idle: "bg-[var(--status-idle)]",
  accent: "bg-[var(--accent)]",
};

export function StatusDot({
  tone,
  pulse = false,
  className,
}: {
  tone: "ok" | "warn" | "err" | "idle" | "accent";
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block h-2 w-2 rounded-full shrink-0",
        DOT_CLASSES[tone],
        pulse && "animate-pulse motion-reduce:animate-none",
        className
      )}
    />
  );
}
