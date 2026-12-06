import { motion } from "framer-motion";
import { BrandMark } from "./BrandMark";
import { useLang } from "../lib/i18n";

export function BootSplash({ cpuName }: { cpuName?: string }) {
  const { t } = useLang();
  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.28, ease: "easeOut" } }}
      className="fixed inset-0 z-[100] bg-[#090A0D] apex-dot-grid flex flex-col items-center justify-center gap-4 select-none"
    >
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      >
        <BrandMark size={64} />
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.08, duration: 0.25 }}
        className="text-center"
      >
        <div className="apex-hero-title text-xl text-zinc-100">ApexCore</div>
        <div className="mt-1 font-mono text-[11px] text-zinc-400">
          {cpuName
            ? t(`Scanning: ${cpuName}`, `Сканирование: ${cpuName}`)
            : t("Initializing telemetry...", "Инициализация телеметрии...")}
        </div>
      </motion.div>
    </motion.div>
  );
}
