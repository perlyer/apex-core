import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Info, ShieldCheck, X } from "lucide-react";
import { APEX_EASE } from "./UiMotion";

export interface TechInfoSpec {
  title: string;
  mechanism: string;
  apiOrKey: string;
  safetyNote: string;
}

export function TechInfoTooltip({ spec }: { spec: TechInfoSpec }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <motion.button
        type="button"
        whileHover={{ scale: 1.08 }}
        whileTap={{ scale: 0.92 }}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title="Zero-Placebo Technical Specification"
        className={`inline-flex h-5 w-5 items-center justify-center rounded-full border bg-zinc-900 ${
          open
            ? "border-blue-500/70 text-blue-300 shadow-[0_0_10px_rgba(59,130,246,0.25)]"
            : "border-zinc-700/80 text-zinc-400 hover:border-blue-500/60 hover:text-blue-300"
        }`}
      >
        <Info className="h-3 w-3" />
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.96 }}
            transition={{ duration: 0.16, ease: APEX_EASE }}
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-7 z-50 w-80 origin-top-right rounded-xl border border-zinc-700 bg-[#15151b] p-3.5 text-left shadow-2xl shadow-black/75"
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
                onClick={() => setOpen(false)}
                className="text-zinc-500 hover:text-zinc-200 rounded p-0.5 hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-2.5 space-y-2 text-[11px] leading-relaxed">
              <p className="text-zinc-300">{spec.mechanism}</p>
              <div className="rounded-lg border border-white/[0.08] bg-[#090A0D] px-2.5 py-2 font-mono text-[10.5px] text-amber-300 break-all">
                {spec.apiOrKey}
              </div>
              <div className="flex items-start gap-1.5 text-emerald-400/90">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{spec.safetyNote}</span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
