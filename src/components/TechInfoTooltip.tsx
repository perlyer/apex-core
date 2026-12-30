import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Info, ShieldCheck, X } from "lucide-react";
import { APEX_EASE, registerOverlayEscape } from "./UiMotion";
import { useLang } from "../lib/i18n";

export interface TechInfoSpec {
  title: string;
  mechanism: string;
  apiOrKey: string;
  safetyNote: string;
}

const POPOVER_MAX_WIDTH = 320;
const EDGE_MARGIN = 12;

export function TechInfoTooltip({ spec }: { spec: TechInfoSpec }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
    openAbove: boolean;
  }>({
    top: 0,
    left: 0,
    width: POPOVER_MAX_WIDTH,
    maxHeight: 420,
    openAbove: false,
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    btnRef.current?.focus();
  }, []);

  const reposition = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(POPOVER_MAX_WIDTH, Math.max(220, vw - EDGE_MARGIN * 2));
    const maxHeight = Math.max(160, vh - EDGE_MARGIN * 2);
    const popH = Math.min(popRef.current?.offsetHeight ?? 200, maxHeight);

    const minLeft = vw >= 820 ? Math.min(224, vw - width - EDGE_MARGIN) : EDGE_MARGIN;
    const maxLeft = Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN);
    const desiredLeft = rect.right - width;
    const left = Math.max(minLeft, Math.min(desiredLeft, maxLeft));

    const spaceBelow = vh - rect.bottom - EDGE_MARGIN;
    const spaceAbove = rect.top - EDGE_MARGIN;
    const openAbove = spaceBelow < popH && spaceAbove > spaceBelow;
    const rawTop = openAbove ? rect.top - popH - 6 : rect.bottom + 6;
    const top = Math.max(EDGE_MARGIN, Math.min(rawTop, Math.max(EDGE_MARGIN, vh - popH - EDGE_MARGIN)));

    setCoords({ top, left, width, maxHeight, openAbove });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const raf = requestAnimationFrame(reposition);
    return () => cancelAnimationFrame(raf);
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const unregisterEsc = registerOverlayEscape(closeAndRestoreFocus);
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (popRef.current && e.target instanceof Node && popRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    };
    const onResize = () => reposition();

    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      unregisterEsc();
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, closeAndRestoreFocus, reposition]);

  const specTriggerLabel = t(
    "Zero-Placebo Technical Specification",
    "Техническая спецификация Zero-Placebo"
  );

  return (
    <div className="relative inline-flex items-center">
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title={specTriggerLabel}
        aria-label={specTriggerLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`inline-flex h-5 w-5 items-center justify-center rounded-full border ${
          open
            ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
            : "border-[var(--border-default)] bg-[var(--bg-control)] text-[var(--fg-muted)] hover:border-[var(--border-strong)] hover:text-[var(--fg-primary)]"
        }`}
      >
        <Info className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={popRef}
                role="dialog"
                aria-label={spec.title}
                initial={{ opacity: 0, y: coords.openAbove ? 4 : -4, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: coords.openAbove ? 3 : -3, scale: 0.98 }}
                transition={{ duration: 0.13, ease: APEX_EASE }}
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "fixed",
                  top: coords.top,
                  left: coords.left,
                  width: coords.width,
                  maxHeight: coords.maxHeight,
                }}
                className="z-[90] overflow-y-auto overscroll-contain rounded-xl apex-elevated p-3.5 text-left"
              >
                <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                  <div className="min-w-0">
                    <div className="apex-micro-badge text-[var(--accent-text)]">
                      {t("Zero-Placebo Spec", "Спецификация Zero-Placebo")}
                    </div>
                    <div className="text-xs font-semibold text-[var(--fg-primary)] mt-0.5 break-words">
                      {spec.title}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={t("Close", "Закрыть")}
                    onClick={closeAndRestoreFocus}
                    className="text-[var(--fg-muted)] hover:text-[var(--fg-primary)] rounded p-0.5 hover:bg-[var(--bg-control)] shrink-0"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  </button>
                </div>

                <div className="mt-2.5 space-y-2 text-[11.5px] leading-relaxed">
                  <p className="text-[var(--fg-secondary)]">{spec.mechanism}</p>
                  <div className="rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] px-2.5 py-2 font-mono text-[10.5px] text-[var(--fg-primary)] break-words whitespace-pre-wrap">
                    {spec.apiOrKey}
                  </div>
                  <div className="flex items-start gap-1.5 text-[var(--status-ok-text)]">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5" strokeWidth={1.65} aria-hidden="true" />
                    <span>{spec.safetyNote}</span>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
