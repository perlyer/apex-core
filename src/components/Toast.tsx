import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, X, XCircle } from "lucide-react";
import { APEX_SPRING } from "./UiMotion";

export interface ToastMessage {
  id: string;
  tone: "green" | "amber" | "red";
  text: string;
}

export function ToastContainer({
  toasts,
  onDismiss,
  onPauseChange,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
  onPauseChange?: (id: string, paused: boolean) => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  return (
    <div
      role="region"
      aria-label="Notifications"
      aria-live="polite"
      aria-atomic="false"
      className="fixed bottom-5 right-5 z-[110] flex flex-col gap-2 max-w-sm pointer-events-none"
    >
      <AnimatePresence initial={false}>
        {toasts.map((t) => {
          const styles =
            t.tone === "green"
              ? "border-emerald-500/40 bg-[#0d1613] text-emerald-200"
              : t.tone === "amber"
                ? "border-amber-500/40 bg-[#17130b] text-amber-200"
                : "border-rose-500/40 bg-[#180d10] text-rose-200";
          const barColor =
            t.tone === "green"
              ? "bg-emerald-400/75"
              : t.tone === "amber"
                ? "bg-amber-400/75"
                : "bg-rose-400/75";
          const Icon =
            t.tone === "green"
              ? CheckCircle2
              : t.tone === "amber"
                ? AlertTriangle
                : XCircle;
          const isPaused = hoveredId === t.id;
          return (
            <motion.div
              key={t.id}
              role={t.tone === "red" ? "alert" : "status"}
              aria-live={t.tone === "red" ? "assertive" : "polite"}
              layout
              initial={{ opacity: 0, x: 28, scale: 0.94 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 24, scale: 0.95 }}
              transition={APEX_SPRING}
              onMouseEnter={() => {
                setHoveredId(t.id);
                onPauseChange?.(t.id, true);
              }}
              onMouseLeave={() => {
                setHoveredId((cur) => (cur === t.id ? null : cur));
                onPauseChange?.(t.id, false);
              }}
              className={`pointer-events-auto relative overflow-hidden rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl flex items-start gap-2.5 ${styles}`}
            >
              <Icon className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="flex-1 leading-snug">{t.text}</span>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => onDismiss(t.id)}
                className="opacity-60 hover:opacity-100 rounded p-0.5 hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <div
                className={`absolute bottom-0 left-0 right-0 h-0.5 origin-left ${barColor} transition-opacity ${
                  isPaused ? "opacity-40" : "opacity-100"
                }`}
              />
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
