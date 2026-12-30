import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "success" | "warn";
export type ButtonSize = "xs" | "sm" | "md";

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: "apex-btn-primary font-semibold",
  secondary: "apex-btn-control font-medium",
  ghost:
    "bg-transparent text-[var(--fg-secondary)] border-transparent hover:bg-[var(--bg-control)] hover:text-[var(--fg-primary)] font-medium",
  success:
    "bg-[var(--status-ok-bg)] text-[var(--status-ok-text)] border-[var(--status-ok-border)] hover:brightness-105 font-semibold",
  warn:
    "bg-[var(--status-warn-bg)] text-[var(--status-warn-text)] border-[var(--status-warn-border)] hover:brightness-105 font-medium",
  danger:
    "bg-[var(--status-err-bg)] text-[var(--status-err-text)] border-[var(--status-err-border)] hover:brightness-105 font-medium",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-7 px-2.5 text-[11.5px] gap-1.5 rounded-[7px]",
  sm: "h-8 px-3 text-xs gap-1.5 rounded-[7px]",
  md: "h-9 px-4 text-[13px] gap-2 rounded-lg",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = "secondary",
  size = "sm",
  type = "button",
  className,
  ref,
  ...props
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        "inline-flex items-center justify-center border whitespace-nowrap select-none disabled:opacity-45 disabled:cursor-not-allowed",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className
      )}
      {...props}
    />
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  "aria-label": string;
  variant?: "secondary" | "ghost" | "danger" | "warn";
  size?: "xs" | "sm";
  active?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({
  variant = "secondary",
  size = "sm",
  active = false,
  type = "button",
  className,
  ref,
  ...props
}: IconButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        "inline-flex items-center justify-center shrink-0 rounded-[7px] border select-none disabled:opacity-45 disabled:cursor-not-allowed",
        size === "xs" ? "h-7 w-7" : "h-8 w-8",
        active
          ? "bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]"
          : variant === "ghost"
            ? "bg-transparent text-[var(--fg-secondary)] border-transparent hover:bg-[var(--bg-control)] hover:text-[var(--fg-primary)]"
            : variant === "danger"
              ? "bg-[var(--status-err-bg)] text-[var(--status-err-text)] border-[var(--status-err-border)]"
              : variant === "warn"
                ? "bg-[var(--status-warn-bg)] text-[var(--status-warn-text)] border-[var(--status-warn-border)]"
                : "apex-btn-control text-[var(--fg-secondary)] hover:text-[var(--fg-primary)]",
        className
      )}
      {...props}
    />
  );
}
