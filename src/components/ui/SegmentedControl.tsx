import { useId, type ReactNode } from "react";
import { motion } from "framer-motion";
import { cn } from "./cn";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  size = "sm",
  className,
}: {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (next: T) => void;
  ariaLabel?: string;
  size?: "xs" | "sm";
  className?: string;
}) {
  const groupId = useId();

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex items-center rounded-[8px] border border-[var(--border-default)] bg-[var(--bg-inset)] p-[3px] gap-0.5",
        className
      )}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={opt.disabled}
            aria-pressed={selected}
            aria-label={opt.ariaLabel}
            onClick={() => onChange(opt.value)}
            className={cn(
              "relative inline-flex items-center justify-center gap-1.5 rounded-[5px] whitespace-nowrap disabled:opacity-45",
              size === "xs" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs",
              selected
                ? "text-[var(--fg-primary)] font-semibold"
                : "text-[var(--fg-secondary)] hover:text-[var(--fg-primary)] font-medium"
            )}
          >
            {selected && (
              <motion.span
                layoutId={`${groupId}-thumb`}
                transition={{ type: "spring", stiffness: 540, damping: 38, mass: 0.75 }}
                aria-hidden="true"
                className="absolute inset-0 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-default)] shadow-[var(--shadow-control)]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
