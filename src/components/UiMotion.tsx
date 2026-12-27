import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";

export const APEX_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const APEX_SPRING = {
  type: "spring" as const,
  stiffness: 460,
  damping: 32,
  mass: 0.8,
};

export const APEX_SPRING_SNAPPY = {
  type: "spring" as const,
  stiffness: 560,
  damping: 34,
  mass: 0.7,
};

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  maxWidthClass?: string;
  children: ReactNode;
}

export function AnimatedModal({
  open,
  onClose,
  maxWidthClass = "max-w-xl",
  children,
}: AnimatedModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const modalTree = (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, pointerEvents: "auto" }}
          exit={{ opacity: 0, pointerEvents: "none" }}
          transition={{ duration: 0.18, ease: APEX_EASE }}
          onClick={onClose}
          className="fixed inset-0 z-[80] bg-black/72 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={APEX_SPRING}
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${maxWidthClass} rounded-2xl border border-zinc-700/90 bg-[#101116] p-5 shadow-2xl shadow-black/75`}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (typeof document === "undefined") {
    return modalTree;
  }
  return createPortal(modalTree, document.body);
}

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  accent?: "blue" | "emerald" | "amber";
  disabled?: boolean;
  ariaLabel?: string;
}

export function ToggleSwitch({
  checked,
  onChange,
  accent = "blue",
  disabled = false,
  ariaLabel,
}: ToggleSwitchProps) {
  const activeTrack =
    accent === "emerald"
      ? "border-emerald-500/60 bg-emerald-500/25 shadow-[0_0_12px_rgba(16,185,129,0.22)]"
      : accent === "amber"
        ? "border-amber-500/60 bg-amber-500/25 shadow-[0_0_12px_rgba(245,158,11,0.22)]"
        : "border-blue-500/60 bg-blue-500/25 shadow-[0_0_12px_rgba(59,130,246,0.24)]";

  const activeThumb =
    accent === "emerald"
      ? "bg-emerald-300"
      : accent === "amber"
        ? "bg-amber-300"
        : "bg-blue-300";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors disabled:opacity-40 ${
        checked
          ? `${activeTrack} justify-end`
          : "border-white/15 bg-[#090A0D] justify-start hover:border-white/25"
      }`}
    >
      <motion.span
        layout
        transition={APEX_SPRING_SNAPPY}
        className={`h-3.5 w-3.5 rounded-full shadow-sm ${checked ? activeThumb : "bg-zinc-400"}`}
      />
    </button>
  );
}

const BANNER_STYLES: Record<"blue" | "emerald" | "amber" | "red", string> = {
  blue: "border-blue-500/35 bg-blue-500/10 text-blue-200",
  emerald: "border-emerald-500/35 bg-emerald-500/10 text-emerald-200",
  amber: "border-amber-500/35 bg-amber-500/10 text-amber-200",
  red: "border-rose-500/40 bg-rose-500/10 text-rose-200",
};

interface AnimatedBannerProps {
  show: boolean;
  tone: "blue" | "emerald" | "amber" | "red";
  className?: string;
  children: ReactNode;
}

export function AnimatedBanner({
  show,
  tone,
  className = "",
  children,
}: AnimatedBannerProps) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          initial={{ opacity: 0, y: -6, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.985 }}
          transition={{ duration: 0.18, ease: APEX_EASE }}
          className={`rounded-xl border px-4 py-2.5 text-xs ${BANNER_STYLES[tone]} ${className}`}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
