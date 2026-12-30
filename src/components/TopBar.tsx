import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  BatteryCharging,
  BellOff,
  Download,
  Lock,
  Menu,
  PictureInPicture2,
  RotateCw,
  Search,
  ShieldAlert,
  TerminalSquare,
  Zap,
} from "lucide-react";
import { APEX_EASE, registerOverlayEscape } from "./UiMotion";
import { Button, IconButton, StatusDot } from "./ui";
import { useLang } from "../lib/i18n";
import type {
  AppSettings,
  NavTab,
  PowerSourceStatus,
  SafetyStatus,
  UpdateCheckResult,
  UpdateProgressEvent,
} from "../types/apex";

interface TopBarProps {
  title: string;
  activeTab: NavTab;
  safety: SafetyStatus | null;
  settings: AppSettings | null;
  gamingModeActive: boolean;
  powerSource?: PowerSourceStatus | null;
  updateInfo?: UpdateCheckResult | null;
  updateStage?: UpdateProgressEvent | null;
  installingUpdate?: boolean;
  pendingRebootTweaks?: string[];
  onOpenMobileMenu?: () => void;
  onInstallUpdate?: () => void;
  onOpenCommandPalette?: () => void;
  onDismissPendingReboot?: () => void;
  onToggleCompactMode?: () => void;
  onToggleDryRun: () => void;
  onRequestElevation: () => void;
  onToggleSilentMode: () => void;
  onToggleGamingMode: () => void;
}

const REBOOT_POPOVER_WIDTH = 264;
const EDGE_MARGIN = 12;

export function TopBar({
  title,
  activeTab,
  safety,
  settings,
  gamingModeActive,
  powerSource,
  updateInfo,
  updateStage,
  installingUpdate,
  pendingRebootTweaks = [],
  onOpenMobileMenu,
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
  const [rebootPos, setRebootPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ top: 52, left: 12, width: REBOOT_POPOVER_WIDTH, maxHeight: 360 });
  const rebootBtnRef = useRef<HTMLButtonElement>(null);
  const rebootPopRef = useRef<HTMLDivElement>(null);

  const closeRebootPopover = useCallback(() => {
    setRebootOpen(false);
    rebootBtnRef.current?.focus();
  }, []);

  const updateRebootPos = useCallback(() => {
    const btn = rebootBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(REBOOT_POPOVER_WIDTH, Math.max(200, vw - EDGE_MARGIN * 2));
    const maxHeight = Math.max(140, vh - rect.bottom - EDGE_MARGIN * 2);
    const popH = Math.min(rebootPopRef.current?.offsetHeight ?? 200, maxHeight);
    const desiredLeft = rect.right - width;
    const left = Math.max(EDGE_MARGIN, Math.min(desiredLeft, vw - width - EDGE_MARGIN));
    const top = Math.max(
      EDGE_MARGIN,
      Math.min(rect.bottom + 6, Math.max(EDGE_MARGIN, vh - popH - EDGE_MARGIN))
    );
    setRebootPos({ top, left, width, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!rebootOpen) return;
    updateRebootPos();
    const raf = requestAnimationFrame(updateRebootPos);
    return () => cancelAnimationFrame(raf);
  }, [rebootOpen, updateRebootPos, pendingRebootTweaks.length]);

  useEffect(() => {
    if (!rebootOpen) return;
    const unregisterEsc = registerOverlayEscape(closeRebootPopover);
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rebootBtnRef.current?.contains(target)) return;
      if (rebootPopRef.current?.contains(target)) return;
      setRebootOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", updateRebootPos);
    window.addEventListener("scroll", updateRebootPos, true);
    return () => {
      unregisterEsc();
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", updateRebootPos);
      window.removeEventListener("scroll", updateRebootPos, true);
    };
  }, [rebootOpen, closeRebootPopover, updateRebootPos]);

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

  const compactHudLabel = t("Compact Mini-HUD", "Компактный Mini-HUD");
  const paletteLabel = t("Quick Commands (Ctrl+K)", "Быстрые команды (Ctrl+K)");
  const elevateLabel = t("Relaunch as Administrator", "Перезапустить от Администратора");
  const silentLabel = silent
    ? t("Silent mode enabled (click to unmute alerts)", "Тихий режим включён (нажмите, чтобы вернуть уведомления)")
    : t("Silent mode: suppress toast alerts", "Тихий режим: скрывать всплывающие уведомления");
  const rebootLabel = t(
    "Some changes require a Windows restart to take effect",
    "Некоторые изменения вступят в силу после перезагрузки Windows"
  );

  return (
    <header className="relative z-30 h-[52px] shrink-0 bg-[var(--bg-chrome)] px-4 lg:px-5 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
        {onOpenMobileMenu && (
          <IconButton
            variant="secondary"
            size="xs"
            onClick={onOpenMobileMenu}
            aria-label={t("Open navigation menu", "Открыть меню навигации")}
            className="md:hidden"
          >
            <Menu className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
          </IconButton>
        )}
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1
            key={title}
            initial={{ opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 3 }}
            transition={{ duration: 0.13, ease: APEX_EASE }}
            className="apex-card-title text-[15px] text-[var(--fg-primary)] truncate"
          >
            {title}
          </motion.h1>
        </AnimatePresence>

        {activeTab === "dashboard" && gamingModeActive && (
          <span
            className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium shrink-0 ${
              dryRun
                ? "border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn-text)]"
                : "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-text)]"
            }`}
          >
            <StatusDot tone={dryRun ? "warn" : "ok"} pulse={!dryRun} />
            {dryRun ? "DRY-RUN" : "BOOST LIVE"}
          </span>
        )}
      </div>

      <div className="flex items-center justify-end gap-1.5 shrink-0">
        {powerSource?.has_battery && powerSource.on_battery && (
          <span
            className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] px-2 h-7 text-[11px] font-mono tabular-nums text-[var(--status-warn-text)]"
            title={t(
              "Running on battery — Battery Auto-Saver uses 1.0 ms timer & keeps OS power plan",
              "Работа от батареи — авто-экономия использует таймер 1.0 мс и схему ОС"
            )}
          >
            <BatteryCharging className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <span className="hidden lg:inline">
              {powerSource.battery_percent != null ? `${powerSource.battery_percent}%` : t("Battery", "Батарея")} · 1.0ms
            </span>
            <span className="lg:hidden">
              {powerSource.battery_percent != null ? `${powerSource.battery_percent}%` : "BAT"}
            </span>
          </span>
        )}

        {pendingRebootTweaks.length > 0 && (
          <div className="relative">
            <Button
              ref={rebootBtnRef}
              variant="warn"
              size="xs"
              onClick={() => setRebootOpen((v) => !v)}
              aria-label={rebootLabel}
              aria-expanded={rebootOpen}
              aria-haspopup="dialog"
              title={rebootLabel}
            >
              <RotateCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span className="hidden xl:inline">{t("Reboot", "Рестарт")}</span>
              <span className="font-mono text-[10.5px] tabular-nums">{pendingRebootTweaks.length}</span>
            </Button>
            {typeof document !== "undefined" &&
              createPortal(
                <AnimatePresence>
                  {rebootOpen && (
                    <motion.div
                      ref={rebootPopRef}
                      role="dialog"
                      aria-label={t("Pending Reboot Changes", "Ждут перезагрузки Windows")}
                      initial={{ opacity: 0, y: -4, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -4, scale: 0.98 }}
                      transition={{ duration: 0.13, ease: APEX_EASE }}
                      style={{
                        position: "fixed",
                        top: rebootPos.top,
                        left: rebootPos.left,
                        width: rebootPos.width,
                        maxHeight: rebootPos.maxHeight,
                      }}
                      className="z-[90] overflow-y-auto overscroll-contain rounded-xl apex-elevated p-3.5 text-left"
                    >
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
                        <div className="text-xs font-semibold text-[var(--status-warn-text)]">
                          {t("Pending Reboot Changes", "Ждут перезагрузки Windows")}
                        </div>
                        {onDismissPendingReboot && (
                          <button
                            type="button"
                            onClick={() => {
                              onDismissPendingReboot();
                              setRebootOpen(false);
                            }}
                            className="text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg-primary)] underline shrink-0"
                          >
                            {t("Clear", "Скрыть")}
                          </button>
                        )}
                      </div>
                      <ul className="mt-2 space-y-1.5 text-[11px] font-mono text-[var(--fg-primary)]">
                        {pendingRebootTweaks.map((item) => (
                          <li key={item} className="flex items-center gap-2 min-w-0">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)] shrink-0" />
                            <span className="truncate">{item}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2.5 pt-2 border-t border-[var(--border-subtle)] text-[11px] text-[var(--fg-secondary)] leading-snug">
                        {t(
                          "Restart Windows when convenient to activate all driver & kernel settings.",
                          "Перезагрузите Windows в удобный момент для активации всех правок."
                        )}
                      </p>
                    </motion.div>
                  )}
                </AnimatePresence>,
                document.body
              )}
          </div>
        )}

        {hasUpdate && onInstallUpdate && (
          <Button
            variant="success"
            size="xs"
            disabled={busyStage}
            onClick={onInstallUpdate}
            title={updateInfo?.message}
            aria-label={updateInfo?.message ?? t("Install available update", "Установить обновление")}
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            <span>
              {busyStage
                ? updateStage?.stage === "verifying"
                  ? "SHA-256…"
                  : updateStage?.stage === "installing"
                    ? t("Restart…", "Рестарт…")
                    : updateStage?.progress_pct != null
                      ? `${updateStage.progress_pct}%`
                      : t("Updating…", "Загрузка…")
                : `${updateInfo?.latest_version ?? t("Update", "Обн.")}`}
            </span>
          </Button>
        )}

        {!isElevated && (
          <IconButton
            variant="warn"
            size="xs"
            onClick={onRequestElevation}
            aria-label={elevateLabel}
            title={elevateLabel}
            className="md:hidden"
          >
            <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
          </IconButton>
        )}

        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={paletteLabel}
            aria-label={paletteLabel}
            className="h-7 px-2.5 rounded-[7px] border border-[var(--border-default)] bg-[var(--bg-control)] hover:bg-[var(--bg-control-hover)] hover:border-[var(--border-strong)] shadow-[var(--shadow-control)] inline-flex items-center gap-2 text-[11.5px] text-[var(--fg-muted)]"
          >
            <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <span className="hidden lg:inline text-[var(--fg-secondary)]">
              {t("Search commands…", "Команды…")}
            </span>
            <kbd className="hidden sm:inline font-mono text-[10px] px-1 py-0.2 rounded bg-[var(--bg-inset)] border border-[var(--border-subtle)] text-[var(--fg-muted)]">
              Ctrl+K
            </kbd>
          </button>
        )}

        <Button
          variant={dryRun ? "warn" : "secondary"}
          size="xs"
          onClick={onToggleDryRun}
          aria-pressed={dryRun}
          title={t(
            "Dry-Run simulates registry writes without modifying Windows",
            "Dry-Run симулирует записи в реестр без изменений ОС"
          )}
          className="font-mono"
        >
          {dryRun ? (
            <TerminalSquare className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
          ) : (
            <Lock className="h-3.5 w-3.5 text-[var(--fg-muted)]" strokeWidth={1.65} aria-hidden="true" />
          )}
          <span>{dryRun ? "Dry-Run" : "Live"}</span>
        </Button>

        <IconButton
          variant="secondary"
          size="xs"
          active={silent}
          onClick={onToggleSilentMode}
          aria-label={silentLabel}
          aria-pressed={silent}
          title={silentLabel}
        >
          <BellOff className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
        </IconButton>

        {onToggleCompactMode && (
          <IconButton
            variant="secondary"
            size="xs"
            onClick={onToggleCompactMode}
            title={compactHudLabel}
            aria-label={compactHudLabel}
          >
            <PictureInPicture2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
          </IconButton>
        )}

        {activeTab !== "dashboard" && (
          <Button
            variant={gamingModeActive ? "success" : "primary"}
            size="xs"
            onClick={onToggleGamingMode}
            aria-pressed={gamingModeActive}
          >
            <Zap className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>{gamingModeActive ? t("Boost ON", "Boost ВКЛ") : "Boost"}</span>
          </Button>
        )}
      </div>
    </header>
  );
}
