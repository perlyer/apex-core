import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  BatteryCharging,
  BellOff,
  Download,
  Lock,
  PictureInPicture2,
  RotateCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TerminalSquare,
  Zap,
} from "lucide-react";
import { APEX_EASE } from "./UiMotion";
import { useLang } from "../lib/i18n";
import type {
  AppSettings,
  PowerSourceStatus,
  SafetyStatus,
  UpdateCheckResult,
  UpdateProgressEvent,
} from "../types/apex";

interface TopBarProps {
  title: string;
  safety: SafetyStatus | null;
  settings: AppSettings | null;
  gamingModeActive: boolean;
  powerSource?: PowerSourceStatus | null;
  updateInfo?: UpdateCheckResult | null;
  updateStage?: UpdateProgressEvent | null;
  installingUpdate?: boolean;
  pendingRebootTweaks?: string[];
  onInstallUpdate?: () => void;
  onOpenCommandPalette?: () => void;
  onDismissPendingReboot?: () => void;
  onToggleCompactMode?: () => void;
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
  powerSource,
  updateInfo,
  updateStage,
  installingUpdate,
  pendingRebootTweaks = [],
  onInstallUpdate,
  onOpenCommandPalette,
  onDismissPendingReboot,
  onToggleCompactMode,
  onToggleDryRun,
  onRequestElevation,
  onToggleSilentMode,
  onToggleGamingMode,
}: TopBarProps) {
  const { t } = useLang();
  const [rebootOpen, setRebootOpen] = useState(false);
  const rebootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!rebootOpen) return;
    const onDown = (e: MouseEvent) => {
      if (rebootRef.current && !rebootRef.current.contains(e.target as Node)) {
        setRebootOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRebootOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [rebootOpen]);

  const isElevated = safety?.is_elevated ?? false;
  const dryRun = safety?.dry_run ?? false;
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
    <header className="relative z-30 h-14 shrink-0 border-b border-white/[0.08] bg-[#0b0c10]/95 backdrop-blur px-4 lg:px-6 flex items-center justify-between gap-2.5">
      <div className="min-w-0 overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1
            key={title}
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 5 }}
            transition={{ duration: 0.16, ease: APEX_EASE }}
            className="apex-card-title text-[13px] lg:text-sm text-zinc-100 truncate"
          >
            {title}
          </motion.h1>
        </AnimatePresence>
      </div>

      <div className="flex items-center gap-1.5 lg:gap-2 shrink-0">
        {powerSource?.has_battery && powerSource.on_battery && (
          <span
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/12 px-2 py-1 text-[11px] font-mono text-amber-200"
            title={t(
              "Running on battery — Battery Auto-Saver uses 1.0 ms timer & keeps OS power plan",
              "Работа от батареи — авто-экономия использует таймер 1.0 мс и схему ОС"
            )}
          >
            <BatteryCharging className="h-3.5 w-3.5 text-amber-400" />
            <span>
              {t("Battery", "Батарея")}{" "}
              {powerSource.battery_percent != null ? `${powerSource.battery_percent}%` : ""} · 1.0ms
            </span>
          </span>
        )}
        {pendingRebootTweaks.length > 0 && (
          <div ref={rebootRef} className="relative">
            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => setRebootOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/45 bg-amber-500/15 px-2 py-1 text-[11px] lg:text-xs font-medium text-amber-200 hover:bg-amber-500/25"
              title={t(
                "Some changes require a Windows restart to take effect",
                "Некоторые изменения вступят в силу после перезагрузки Windows"
              )}
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">{t("Reboot", "Рестарт")}</span>
              <span className="font-mono text-[10px] px-1 rounded bg-amber-500/25">
                {pendingRebootTweaks.length}
              </span>
            </motion.button>
            <AnimatePresence>
              {rebootOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -4, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={{ duration: 0.14 }}
                  className="absolute left-0 top-9 z-50 w-64 rounded-xl border border-amber-500/35 bg-[#141310] p-3 text-left shadow-2xl"
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="text-[11px] font-semibold text-amber-300">
                      {t("Pending Reboot Changes", "Ждут перезагрузки Windows")}
                    </div>
                    {onDismissPendingReboot && (
                      <button
                        type="button"
                        onClick={() => {
                          onDismissPendingReboot();
                          setRebootOpen(false);
                        }}
                        className="text-[10.5px] text-zinc-400 hover:text-zinc-100 underline"
                      >
                        {t("Clear", "Скрыть")}
                      </button>
                    )}
                  </div>
                  <ul className="space-y-1 text-[11px] font-mono text-zinc-200">
                    {pendingRebootTweaks.map((item) => (
                      <li key={item} className="flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" />
                        <span className="truncate">{item}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 pt-2 border-t border-white/[0.08] text-[10.5px] text-zinc-400">
                    {t(
                      "Restart Windows when convenient to activate all driver & kernel settings.",
                      "Перезагрузите Windows в удобный момент для активации всех правок."
                    )}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {onToggleCompactMode && (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={onToggleCompactMode}
            title={t("Compact Mini-HUD", "Компактный Mini-HUD")}
            className="inline-flex items-center justify-center rounded-lg border border-white/10 bg-[#101116] p-1.5 text-zinc-400 hover:text-zinc-100 hover:border-blue-500/45"
          >
            <PictureInPicture2 className="h-3.5 w-3.5" />
          </motion.button>
        )}

        {onOpenCommandPalette && (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={onOpenCommandPalette}
            title={t("Quick Actions (Ctrl+K)", "Быстрые команды (Ctrl+K)")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#101116] px-2 py-1 text-[11px] lg:text-xs text-zinc-400 hover:text-zinc-200 hover:border-white/20"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden lg:inline font-mono text-[10.5px] text-zinc-500">Ctrl+K</span>
          </motion.button>
        )}

        {hasUpdate && onInstallUpdate && (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            disabled={busyStage}
            onClick={onInstallUpdate}
            title={updateInfo?.message}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-2 lg:px-2.5 py-1 text-[11px] lg:text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-60"
          >
            <Download className={`h-3.5 w-3.5 ${busyStage ? "animate-bounce" : ""}`} />
            <span>
              {busyStage
                ? updateStage?.stage === "verifying"
                  ? "SHA-256..."
                  : updateStage?.stage === "installing"
                    ? t("Restart...", "Рестарт...")
                    : updateStage?.progress_pct != null
                      ? `${updateStage.progress_pct}%`
                      : t("Updating...", "Загрузка...")
                : `${updateInfo?.latest_version ?? t("Update", "Обн.")}`}
            </span>
          </motion.button>
        )}

        {isElevated ? (
          <div className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 lg:px-2.5 py-1 text-[11px] lg:text-xs text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("Admin", "Админ")}</span>
          </div>
        ) : (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={onRequestElevation}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 lg:px-2.5 py-1 text-[11px] lg:text-xs text-amber-200 hover:bg-amber-500/20"
            title={t("Relaunch as Administrator", "Перезапустить от Администратора")}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{t("Elevate", "Админ")}</span>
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
          className={`inline-flex items-center gap-1 rounded-lg border px-2 lg:px-2.5 py-1 text-[11px] lg:text-xs ${
            silent
              ? "border-blue-500/40 bg-blue-500/15 text-blue-200"
              : "border-white/10 bg-[#101116] text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <BellOff className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">{silent ? t("Silent", "Тихий") : t("Normal", "Обычный")}</span>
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
          className={`inline-flex items-center gap-1 rounded-lg border px-2 lg:px-2.5 py-1 text-[11px] lg:text-xs ${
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
          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 lg:px-3 py-1 text-[11px] lg:text-xs font-semibold ${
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
