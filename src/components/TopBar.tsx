import { AnimatePresence, motion } from "framer-motion";
import {
  BellOff,
  Download,
  Lock,
  ShieldAlert,
  ShieldCheck,
  TerminalSquare,
  Zap,
} from "lucide-react";
import { APEX_EASE } from "./UiMotion";
import { useLang } from "../lib/i18n";
import type {
  AppSettings,
  SafetyStatus,
  UpdateCheckResult,
  UpdateProgressEvent,
} from "../types/apex";

interface TopBarProps {
  title: string;
  safety: SafetyStatus | null;
  settings: AppSettings | null;
  gamingModeActive: boolean;
  updateInfo?: UpdateCheckResult | null;
  updateStage?: UpdateProgressEvent | null;
  installingUpdate?: boolean;
  onInstallUpdate?: () => void;
  onToggleDryRun: () => void;
  onRequestElevation: () => void;
  onToggleSilentMode: () => void;
  onToggleGamingMode: () => void;
}

export function TopBar({
  title,
  safety,
  settings,
  gamingModeActive,
  updateInfo,
  updateStage,
  installingUpdate,
  onInstallUpdate,
  onToggleDryRun,
  onRequestElevation,
  onToggleSilentMode,
  onToggleGamingMode,
}: TopBarProps) {
  const { t } = useLang();
  const isElevated = safety?.is_elevated ?? false;
  const dryRun = safety?.dry_run ?? true;
  const silent = settings?.silent_mode ?? false;
  const hasUpdate = Boolean(
    updateInfo?.update_available && updateInfo.download_url && updateInfo.asset_name
  );
  const busyStage =
    installingUpdate ||
    updateStage?.stage === "downloading" ||
    updateStage?.stage === "verifying" ||
    updateStage?.stage === "installing";

  return (
    <header className="h-14 shrink-0 border-b border-white/[0.08] bg-[#0b0c10]/95 backdrop-blur px-6 flex items-center justify-between gap-4">
      <div className="min-w-0 overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1
            key={title}
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 5 }}
            transition={{ duration: 0.16, ease: APEX_EASE }}
            className="apex-card-title text-sm text-zinc-100 truncate"
          >
            {title}
          </motion.h1>
        </AnimatePresence>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {hasUpdate && onInstallUpdate && (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            disabled={busyStage}
            onClick={onInstallUpdate}
            title={updateInfo?.message}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-60"
          >
            <Download className={`h-3.5 w-3.5 ${busyStage ? "animate-bounce" : ""}`} />
            <span>
              {busyStage
                ? updateStage?.stage === "verifying"
                  ? t("Verifying...", "SHA-256...")
                  : updateStage?.stage === "installing"
                    ? t("Restarting...", "Перезапуск...")
                    : t("Updating...", "Загрузка...")
                : t(
                    `Update ${updateInfo?.latest_version ?? ""}`.trim(),
                    `Обновить ${updateInfo?.latest_version ?? ""}`.trim()
                  )}
            </span>
          </motion.button>
        )}

        {isElevated ? (
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{t("Admin", "Админ")}</span>
          </div>
        ) : (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={onRequestElevation}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200 hover:bg-amber-500/20"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>{t("Elevate", "Повысить права")}</span>
          </motion.button>
        )}

        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.95 }}
          onClick={onToggleSilentMode}
          title={t(
            "Silent mode: suppresses toast notifications and alerts",
            "Тихий режим: без всплывающих уведомлений и звуковых сигналов"
          )}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
            silent
              ? "border-blue-500/40 bg-blue-500/15 text-blue-200"
              : "border-white/10 bg-[#101116] text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <BellOff className="h-3.5 w-3.5" />
          <span>{silent ? t("Silent", "Тихий") : t("Normal", "Обычный")}</span>
        </motion.button>

        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.95 }}
          onClick={onToggleDryRun}
          title={t(
            "Dry-Run simulates registry writes without modifying Windows",
            "Dry-Run симулирует записи в реестр без изменений ОС"
          )}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
            dryRun
              ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
              : "border-white/10 bg-[#101116] text-zinc-300 hover:border-white/20"
          }`}
        >
          {dryRun ? <TerminalSquare className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
          <span>{dryRun ? "Dry-Run" : "Live"}</span>
        </motion.button>

        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.95 }}
          onClick={onToggleGamingMode}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-semibold ${
            gamingModeActive
              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.24)]"
              : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
          }`}
        >
          <Zap className={`h-3.5 w-3.5 ${gamingModeActive ? "text-emerald-300" : ""}`} />
          <span>{gamingModeActive ? t("Boost ON", "Boost ВКЛ") : "Boost"}</span>
        </motion.button>
      </div>
    </header>
  );
}
