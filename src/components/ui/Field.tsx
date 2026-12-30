import type {
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
} from "react";
import { cn } from "./cn";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  ref?: Ref<HTMLInputElement>;
}

export function Input({ className, ref, ...props }: InputProps) {
  return (
    <input
      ref={ref}
      className={cn(
        "h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-control)] px-2.5 text-xs text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] hover:border-[var(--border-strong)] focus:border-[var(--accent)] disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  ref?: Ref<HTMLSelectElement>;
}

export function Select({ className, ref, ...props }: SelectProps) {
  return (
    <select
      ref={ref}
      className={cn(
        "h-8 rounded-md border border-[var(--border-strong)] bg-[var(--bg-control)] px-2.5 text-xs text-[var(--fg-primary)] hover:bg-[var(--bg-control-hover)] focus:border-[var(--accent)] disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
}

export function FieldRow({
  label,
  description,
  tooltip,
  control,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  tooltip?: ReactNode;
  control: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 py-2.5 border-b border-[var(--border-subtle)] last:border-b-0",
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-medium text-[var(--fg-primary)] truncate">{label}</span>
          {tooltip}
        </div>
        {description && (
          <p className="text-[11.5px] text-[var(--fg-secondary)] leading-snug mt-0.5 break-words">
            {description}
          </p>
        )}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}
