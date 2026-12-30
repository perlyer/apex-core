import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";

export const APEX_EASE: [number, number, number, number] = [0.2, 0, 0, 1];

const APEX_SPRING_SNAPPY = {
  duration: 0.12,
  ease: APEX_EASE,
};

// Shared LIFO Escape stack so pressing Escape only dismisses the topmost active overlay
// (TechInfoTooltip / TopBar or page popover > CommandPalette > AnimatedModal).
const escapeStack: Array<() => void> = [];
let escapeListenerAttached = false;

function handleGlobalOverlayEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || escapeStack.length === 0) return;
  const top = escapeStack[escapeStack.length - 1];
  e.preventDefault();
  e.stopImmediatePropagation();
  top();
}

export function registerOverlayEscape(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  escapeStack.push(handler);
  if (!escapeListenerAttached) {
    window.addEventListener("keydown", handleGlobalOverlayEscape, true);
    escapeListenerAttached = true;
  }
  return () => {
    const idx = escapeStack.lastIndexOf(handler);
    if (idx !== -1) escapeStack.splice(idx, 1);
    if (escapeStack.length === 0 && escapeListenerAttached) {
      window.removeEventListener("keydown", handleGlobalOverlayEscape, true);
      escapeListenerAttached = false;
    }
  };
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogFocusEntry {
  containerRef: RefObject<HTMLElement | null>;
}

// Shared LIFO focus-trap stack mirroring escapeStack so only the topmost open
// dialog/drawer traps Tab navigation when overlays stack.
const dialogFocusStack: DialogFocusEntry[] = [];
let dialogTabListenerAttached = false;

function handleGlobalDialogTab(e: KeyboardEvent) {
  if (e.key !== "Tab" || dialogFocusStack.length === 0) return;
  const top = dialogFocusStack[dialogFocusStack.length - 1];
  const root = top.containerRef.current;
  if (!root) return;
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null
  );
  if (nodes.length === 0) {
    e.preventDefault();
    root.focus();
    return;
  }
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (e.shiftKey) {
    if (!active || active === first || !root.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (!active || active === last || !root.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

export function useDialogFocus(open: boolean, containerRef: RefObject<HTMLElement | null>) {
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const entry: DialogFocusEntry = { containerRef };
    dialogFocusStack.push(entry);
    if (!dialogTabListenerAttached) {
      window.addEventListener("keydown", handleGlobalDialogTab);
      dialogTabListenerAttached = true;
    }

    const raf = requestAnimationFrame(() => {
      if (dialogFocusStack[dialogFocusStack.length - 1] !== entry) return;
      const root = containerRef.current;
      if (!root) return;
      if (!root.contains(document.activeElement)) {
        const first = root.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        (first ?? root).focus();
      }
    });

    return () => {
      cancelAnimationFrame(raf);
      const idx = dialogFocusStack.lastIndexOf(entry);
      if (idx !== -1) dialogFocusStack.splice(idx, 1);
      if (dialogFocusStack.length === 0 && dialogTabListenerAttached) {
        window.removeEventListener("keydown", handleGlobalDialogTab);
        dialogTabListenerAttached = false;
      }
      const prev = prevFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
      prevFocusRef.current = null;
    };
  }, [open, containerRef]);
}

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  maxWidthClass?: string;
  ariaLabel?: string;
  children: ReactNode;
}

export function AnimatedModal({
  open,
  onClose,
  maxWidthClass = "max-w-xl",
  ariaLabel,
  children,
}: AnimatedModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const el = dialogRef.current;
    if (el) el.dataset.modalActive = "true";
    const raf = requestAnimationFrame(() => {
      if (dialogRef.current) dialogRef.current.dataset.modalActive = "true";
    });
    const unregister = registerOverlayEscape(() => onCloseRef.current());
    return () => {
      cancelAnimationFrame(raf);
      unregister();
      const node = dialogRef.current ?? el;
      if (node) delete node.dataset.modalActive;
    };
  }, [open]);

  useDialogFocus(open, dialogRef);

  const modalTree = (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, pointerEvents: "auto" }}
          exit={{ opacity: 0, pointerEvents: "none" }}
          transition={{ duration: 0.16, ease: APEX_EASE }}
          onClick={onClose}
          className="fixed inset-0 z-[80] bg-[var(--bg-overlay)] backdrop-blur-xs flex items-center justify-center p-4 overscroll-contain"
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            data-modal-active={open ? "true" : undefined}
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.975, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.985, y: 4 }}
            transition={{ duration: 0.17, ease: APEX_EASE }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${maxWidthClass} max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-xl apex-elevated p-5 text-[var(--fg-primary)] focus:outline-none`}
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
  accent?: "accent" | "amber";
  disabled?: boolean;
  ariaLabel?: string;
}

export function ToggleSwitch({
  checked,
  onChange,
  accent = "accent",
  disabled = false,
  ariaLabel,
}: ToggleSwitchProps) {
  const activeTrack =
    accent === "amber"
      ? "border-transparent bg-[var(--status-warn)]"
      : "border-transparent bg-[var(--accent)]";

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
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-[2px] disabled:opacity-40 disabled:cursor-not-allowed ${
        checked
          ? `${activeTrack} justify-end`
          : "border-[var(--border-strong)] bg-[var(--bg-inset)] justify-start hover:border-[var(--fg-muted)]"
      }`}
    >
      <motion.span
        layout
        transition={APEX_SPRING_SNAPPY}
        className={`h-3.5 w-3.5 rounded-full shadow-xs ${
          checked ? "bg-[var(--fg-on-accent)]" : "bg-[var(--fg-secondary)]"
        }`}
      />
    </button>
  );
}

const BANNER_STYLES: Record<"blue" | "emerald" | "amber" | "red", string> = {
  blue: "border-[var(--series-blue-border)] bg-[var(--series-blue-bg)] text-[var(--series-blue-text)]",
  emerald: "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-text)]",
  amber: "border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn-text)]",
  red: "border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-text)]",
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
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.14, ease: APEX_EASE }}
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${BANNER_STYLES[tone]} ${className}`}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
