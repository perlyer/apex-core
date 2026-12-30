import type { ReactNode } from "react";
import { cn } from "./cn";

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-inset)] px-4 py-7 text-center flex flex-col items-center justify-center gap-2",
        className
      )}
    >
      {icon && <div className="text-[var(--fg-muted)]">{icon}</div>}
      <div className="text-xs font-medium text-[var(--fg-primary)]">{title}</div>
      {description && (
        <p className="text-[11.5px] text-[var(--fg-secondary)] max-w-md leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
