import { motion } from "framer-motion";
import { BrandMark } from "./BrandMark";
import { APEX_EASE } from "./UiMotion";
import { useLang } from "../lib/i18n";

export function BootSplash({ cpuName }: { cpuName?: string }) {
  const { t } = useLang();
  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.2, ease: APEX_EASE } }}
      className="fixed inset-0 z-[120] bg-[var(--bg-canvas)] backdrop-blur-md flex flex-col items-center justify-center gap-4 select-none"
    >
      <motion.div
        initial={{ scale: 0.92, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.18, ease: APEX_EASE }}
      >
        <BrandMark size={54} />
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05, duration: 0.18, ease: APEX_EASE }}
        className="text-center px-6 space-y-2"
      >
        <div className="apex-hero-title text-lg text-[var(--fg-primary)]" translate="no">
          ApexCore
        </div>
        <div className="mx-auto w-32 h-[2px] rounded-full bg-[var(--border-default)] overflow-hidden">
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: "100%" }}
            transition={{ duration: 0.9, repeat: Infinity, ease: "easeInOut" }}
            className="h-full w-1/2 rounded-full bg-[var(--accent)]"
          />
        </div>
        <div className="font-mono text-[11px] text-[var(--fg-muted)] max-w-md truncate">
          {cpuName
            ? t(`Scanning: ${cpuName}`, `Сканирование: ${cpuName}`)
            : t("Initializing telemetry…", "Инициализация телеметрии…")}
        </div>
      </motion.div>
    </motion.div>
  );
}
