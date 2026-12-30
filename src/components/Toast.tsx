import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, X, XCircle } from "lucide-react";
import { APEX_EASE } from "./UiMotion";
import { useLang } from "../lib/i18n";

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
  const { t } = useLang();
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  return (
    <div
      role="region"
      aria-label={t("Notifications", "Уведомления")}
      aria-live="polite"
      aria-atomic="false"
      className="fixed bottom-4 right-4 z-[110] flex flex-col gap-2 max-w-sm pointer-events-none"
    >
      <AnimatePresence initial={false}>
        {toasts.map((item) => {
          const iconColor =
            item.tone === "green"
              ? "text-[var(--status-ok-text)]"
              : item.tone === "amber"
                ? "text-[var(--status-warn-text)]"
                : "text-[var(--status-err-text)]";
          const barColor =
            item.tone === "green"
              ? "bg-[var(--status-ok)]"
              : item.tone === "amber"
                ? "bg-[var(--status-warn)]"
                : "bg-[var(--status-err)]";
          const Icon =
            item.tone === "green"
              ? CheckCircle2
              : item.tone === "amber"
                ? AlertTriangle
                : XCircle;
          const isPaused = hoveredId === item.id;
          return (
            <motion.div
              key={item.id}
              role={item.tone === "red" ? "alert" : "status"}
              aria-live={item.tone === "red" ? "assertive" : "polite"}
              layout
              initial={{ opacity: 0, x: 18, scale: 0.98 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 14, scale: 0.98 }}
              transition={{ duration: 0.16, ease: APEX_EASE }}
              onMouseEnter={() => {
                setHoveredId(item.id);
                onPauseChange?.(item.id, true);
              }}
              onMouseLeave={() => {
                setHoveredId((cur) => (cur === item.id ? null : cur));
                onPauseChange?.(item.id, false);
              }}
              className="pointer-events-auto relative overflow-hidden rounded-lg apex-elevated px-3.5 py-2.5 text-xs text-[var(--fg-primary)] flex items-start gap-2.5"
            >
              <Icon className={`h-4 w-4 shrink-0 mt-0.5 ${iconColor}`} strokeWidth={1.65} aria-hidden="true" />
              <span className="flex-1 leading-snug break-words">{item.text}</span>
              <button
                type="button"
                aria-label={t("Dismiss notification", "Закрыть уведомление")}
                onClick={() => onDismiss(item.id)}
                className="text-[var(--fg-muted)] hover:text-[var(--fg-primary)] rounded p-0.5 hover:bg-[var(--bg-control)] shrink-0"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              </button>
              <div
                className={`absolute bottom-0 left-0 right-0 h-[2px] ${barColor} transition-opacity ${
                  isPaused ? "opacity-35" : "opacity-85"
                }`}
              />
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
