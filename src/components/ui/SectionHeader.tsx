import type { ReactNode } from "react";
import { cn } from "./cn";

export function SectionHeader({
  eyebrow,
  title,
  description,
  tooltip,
  actions,
  as = "h2",
  className,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  tooltip?: ReactNode;
  actions?: ReactNode;
  as?: "h2" | "h3";
  className?: string;
}) {
  const Heading = as;
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-3", className)}>
      <div className="min-w-0 flex-1">
        {eyebrow && (
          <div className="apex-micro-badge text-[var(--accent-text)] mb-1">{eyebrow}</div>
        )}
        <div className="flex items-center gap-2 min-w-0">
          <Heading className="apex-card-title text-sm text-[var(--fg-primary)] truncate">
            {title}
          </Heading>
          {tooltip}
        </div>
        {description && (
          <p className="text-xs text-[var(--fg-secondary)] mt-0.5 leading-relaxed break-words">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
