import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Info, ShieldCheck, X } from "lucide-react";
import { APEX_EASE } from "./UiMotion";

export interface TechInfoSpec {
  title: string;
  mechanism: string;
  apiOrKey: string;
  safetyNote: string;
}

const POPOVER_WIDTH = 320;
const EDGE_MARGIN = 12;

export function TechInfoTooltip({ spec }: { spec: TechInfoSpec }) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; openAbove: boolean }>({
    top: 0,
    left: 0,
    openAbove: false,
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const reposition = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popH = popRef.current?.offsetHeight ?? 200;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Keep clear of the left sidebar (224px) whenever viewport permits.
    const minLeft = vw >= 820 ? Math.min(236, vw - POPOVER_WIDTH - EDGE_MARGIN) : EDGE_MARGIN;
    const maxLeft = Math.max(EDGE_MARGIN, vw - POPOVER_WIDTH - EDGE_MARGIN);
    const desiredLeft = rect.right - POPOVER_WIDTH;
    const left = Math.max(minLeft, Math.min(desiredLeft, maxLeft));

    const spaceBelow = vh - rect.bottom - EDGE_MARGIN;
    const spaceAbove = rect.top - EDGE_MARGIN;
    const openAbove = spaceBelow < popH && spaceAbove > spaceBelow;
    const rawTop = openAbove ? rect.top - popH - 8 : rect.bottom + 8;
    const top = Math.max(EDGE_MARGIN, Math.min(rawTop, Math.max(EDGE_MARGIN, vh - popH - EDGE_MARGIN)));

    setCoords({ top, left, openAbove });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const raf = requestAnimationFrame(reposition);
    return () => cancelAnimationFrame(raf);
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScrollOrResize = () => setOpen(false);

    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open]);

  return (
    <div className="relative inline-flex items-center">
      <motion.button
        ref={btnRef}
        type="button"
        whileHover={{ scale: 1.08 }}
        whileTap={{ scale: 0.92 }}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title="Zero-Placebo Technical Specification"
        aria-expanded={open}
        className={`inline-flex h-5 w-5 items-center justify-center rounded-full border bg-zinc-900 ${
          open
            ? "border-blue-500/70 text-blue-300 shadow-[0_0_10px_rgba(59,130,246,0.25)]"
            : "border-zinc-700/80 text-zinc-400 hover:border-blue-500/60 hover:text-blue-300"
        }`}
      >
        <Info className="h-3 w-3" />
      </motion.button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={popRef}
                initial={{ opacity: 0, y: coords.openAbove ? 6 : -6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: coords.openAbove ? 4 : -4, scale: 0.96 }}
                transition={{ duration: 0.15, ease: APEX_EASE }}
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "fixed",
                  top: coords.top,
                  left: coords.left,
                  width: POPOVER_WIDTH,
                }}
                className="z-[90] rounded-xl border border-zinc-700 bg-[#15151b] p-3.5 text-left shadow-2xl shadow-black/80"
              >
                <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] pb-2">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-400">
                      Zero-Placebo Spec
                    </div>
                    <div className="text-xs font-semibold text-zinc-100 mt-0.5">{spec.title}</div>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={() => setOpen(false)}
                    className="text-zinc-500 hover:text-zinc-200 rounded p-0.5 hover:bg-white/10"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-2.5 space-y-2 text-[11px] leading-relaxed">
                  <p className="text-zinc-300">{spec.mechanism}</p>
                  <div className="rounded-lg border border-white/[0.08] bg-[#090A0D] px-2.5 py-2 font-mono text-[10.5px] text-amber-300 break-words whitespace-pre-wrap">
                    {spec.apiOrKey}
                  </div>
                  <div className="flex items-start gap-1.5 text-emerald-400/90">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5" />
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
