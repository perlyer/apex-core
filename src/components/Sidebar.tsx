import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  Blend,
  Cpu,
  HardDrive,
  Home,
  Monitor,
  Moon,
  Radio,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { version as PKG_VERSION } from "../../package.json";
import { BrandMark, GitHubIcon } from "./BrandMark";
import { APEX_EASE, registerOverlayEscape, useDialogFocus } from "./UiMotion";
import { IconButton, SegmentedControl, StatusDot } from "./ui";
import { useLang, type AppLang } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import type { NavTab } from "../types/apex";

interface SidebarProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  gamingModeActive: boolean;
  dryRun: boolean;
  isElevated?: boolean;
  stutterRecorderActive?: boolean;
  cpuPct?: number | null;
  ramPct?: number | null;
  hasUpdate?: boolean;
  appVersion?: string;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onRequestElevation?: () => void;
  onChangeLanguage: (lang: AppLang) => void;
  onOpenGithub: () => void;
}

interface NavGroup {
  labelEn: string;
  labelRu: string;
  items: Array<{
    id: NavTab;
    labelEn: string;
    labelRu: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    labelEn: "Overview",
    labelRu: "Обзор",
    items: [{ id: "dashboard", labelEn: "Overview", labelRu: "Главная", icon: Home }],
  },
  {
    labelEn: "System Tuning",
    labelRu: "Тюнинг системы",
    items: [
      { id: "cpu", labelEn: "CPU Cores", labelRu: "Ядра CPU", icon: Cpu },
      { id: "gpu", labelEn: "GPU & IRQ", labelRu: "GPU и IRQ", icon: HardDrive },
      { id: "memory", labelEn: "RAM & Timer", labelRu: "RAM и Таймер", icon: Activity },
    ],
  },
  {
    labelEn: "Diagnostics",
    labelRu: "Диагностика",
    items: [
      { id: "stutter", labelEn: "Stutter Radar", labelRu: "Статтеры", icon: Radio },
      { id: "backups", labelEn: "Settings", labelRu: "Настройки", icon: Settings },
    ],
  },
];

export function Sidebar({
  activeTab,
  onSelect,
  gamingModeActive,
  dryRun,
  isElevated = false,
  stutterRecorderActive = false,
  cpuPct = null,
  ramPct = null,
  hasUpdate = false,
  appVersion,
  mobileOpen = false,
  onCloseMobile,
  onRequestElevation,
  onChangeLanguage,
  onOpenGithub,
}: SidebarProps) {
  const { lang, t } = useLang();
  const { mode: themeMode, material, cycleMode, cycleMaterial } = useTheme();
  const drawerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!mobileOpen || !onCloseMobile) return;
    return registerOverlayEscape(onCloseMobile);
  }, [mobileOpen, onCloseMobile]);

  useDialogFocus(Boolean(mobileOpen), drawerRef);

  const ThemeIcon = themeMode === "system" ? Monitor : themeMode === "dark" ? Moon : Sun;
  const themeTooltip =
    themeMode === "system"
      ? t("Theme: System (click to switch)", "Тема: Системная (нажмите для смены)")
      : themeMode === "dark"
        ? t("Theme: Dark (click to switch)", "Тема: Тёмная (нажмите для смены)")
        : t("Theme: Light (click to switch)", "Тема: Светлая (нажмите для смены)");

  const materialTooltip =
    material === "acrylic"
      ? t("Glass: Acrylic (click to cycle Mica / Solid)", "Стекло: Акрил (нажмите для Mica / Сплошной)")
      : material === "mica"
        ? t("Glass: Mica (click to cycle Solid / Acrylic)", "Стекло: Mica (нажмите для Сплошной / Акрил)")
        : t("Material: Solid (click to enable Windows 11 Glass)", "Материал: Сплошной (нажмите для матового стекла)");

  const renderTrailingMeta = (id: NavTab) => {
    if (id === "cpu" && cpuPct !== null) {
      return (
        <span className="font-mono text-[10.5px] tabular-nums text-[var(--fg-muted)] shrink-0">
          {Math.round(cpuPct)}%
        </span>
      );
    }
    if (id === "memory" && ramPct !== null) {
      return (
        <span className="font-mono text-[10.5px] tabular-nums text-[var(--fg-muted)] shrink-0">
          {Math.round(ramPct)}%
        </span>
      );
    }
    if (id === "stutter" && stutterRecorderActive) {
      return (
        <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--status-ok-text)] shrink-0">
          <StatusDot tone="ok" pulse />
          REC
        </span>
      );
    }
    if (id === "backups" && hasUpdate) {
      return <StatusDot tone="accent" />;
    }
    return null;
  };

  const renderContent = (isDrawer: boolean) => (
    <>
      <div className="min-w-0">
        <div className="h-[52px] px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size={30} boostActive={gamingModeActive} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="apex-card-title text-[14px] text-[var(--fg-primary)]" translate="no">
                  ApexCore
                </span>
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-control)] border border-[var(--border-subtle)] text-[var(--fg-muted)]">
                  {appVersion ?? PKG_VERSION}
                </span>
              </div>
              <p className="text-[10.5px] text-[var(--fg-muted)] leading-none mt-1 truncate" translate="no">
                User-Mode · Windows 11
              </p>
            </div>
          </div>
          {isDrawer && onCloseMobile && (
            <IconButton
              variant="ghost"
              size="xs"
              onClick={onCloseMobile}
              aria-label={t("Close navigation menu", "Закрыть меню навигации")}
            >
              <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
            </IconButton>
          )}
        </div>

        <nav className="px-2.5 pt-2 pb-3 space-y-4" aria-label={t("Primary navigation", "Основная навигация")}>
          {NAV_GROUPS.map((group) => (
            <div key={group.labelEn} className="space-y-1">
              <div className="px-2.5 apex-micro-badge text-[var(--fg-muted)]">
                {t(group.labelEn, group.labelRu)}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelect(item.id);
                        if (isDrawer) onCloseMobile?.();
                      }}
                      aria-current={active ? "page" : undefined}
                      className={`relative w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-[7px] text-left text-[12.5px] min-w-0 ${
                        active
                          ? "text-[var(--fg-primary)] font-semibold"
                          : "text-[var(--fg-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--fg-primary)] font-medium"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId={isDrawer ? "apex-nav-pill-drawer" : "apex-nav-pill-desktop"}
                          transition={{ type: "spring", stiffness: 520, damping: 38, mass: 0.8 }}
                          aria-hidden="true"
                          className="absolute inset-0 rounded-[7px] bg-[var(--nav-active-bg)] border border-[var(--nav-active-border)] shadow-[var(--shadow-control)]"
                        />
                      )}
                      <Icon
                        strokeWidth={active ? 1.8 : 1.65}
                        className={`relative z-10 h-4 w-4 shrink-0 ${
                          active ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]"
                        }`}
                        aria-hidden="true"
                      />
                      <span className="relative z-10 truncate flex-1">{t(item.labelEn, item.labelRu)}</span>
                      <span className="relative z-10">{renderTrailingMeta(item.id)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      <div className="p-3 space-y-2.5">
        <div className="apex-surface rounded-[10px] px-3 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11.5px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--fg-primary)] truncate" translate="no">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.7} aria-hidden="true" />
              <span>Zero Ring-0</span>
            </span>
            <span
              className={`inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium shrink-0 ${
                gamingModeActive
                  ? "text-[var(--status-ok-text)]"
                  : dryRun
                    ? "text-[var(--status-warn-text)]"
                    : "text-[var(--fg-muted)]"
              }`}
            >
              <StatusDot tone={gamingModeActive ? "ok" : dryRun ? "warn" : "idle"} />
              {gamingModeActive ? "BOOST" : dryRun ? "DRY" : t("IDLE", "ПОКОЙ")}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] pt-1.5 border-t border-[var(--border-subtle)]">
            <span className="text-[var(--fg-muted)]">{t("Privileges", "Права ОС")}</span>
            {isElevated ? (
              <span className="font-mono text-[11px] text-[var(--status-ok-text)]">
                {t("Admin", "Админ")}
              </span>
            ) : onRequestElevation ? (
              <button
                type="button"
                onClick={onRequestElevation}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--status-warn-text)] hover:underline"
              >
                <ShieldAlert className="h-3 w-3 shrink-0" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Elevate", "Запросить")}</span>
              </button>
            ) : (
              <span className="font-mono text-[11px] text-[var(--fg-muted)]">User</span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-1">
          <SegmentedControl
            size="xs"
            value={lang}
            onChange={onChangeLanguage}
            ariaLabel={t("Language", "Язык")}
            options={[
              { value: "en", label: "EN" },
              { value: "ru", label: "RU" },
            ]}
          />

          <div className="flex items-center gap-1">
            <IconButton
              size="xs"
              variant="secondary"
              active={material !== "solid"}
              onClick={cycleMaterial}
              title={materialTooltip}
              aria-label={materialTooltip}
            >
              <Blend className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            </IconButton>

            <IconButton
              size="xs"
              variant="secondary"
              onClick={cycleMode}
              title={themeTooltip}
              aria-label={themeTooltip}
            >
              <ThemeIcon className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            </IconButton>

            <IconButton
              size="xs"
              variant="secondary"
              onClick={onOpenGithub}
              title={t(
                "Open GitHub repository (perlyer/apex-core)",
                "Открыть репозиторий на GitHub (perlyer/apex-core)"
              )}
              aria-label={t("Open GitHub repository", "Открыть репозиторий GitHub")}
            >
              <GitHubIcon className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <>
      <aside className="hidden md:flex w-[224px] shrink-0 bg-[var(--bg-chrome)] flex-col justify-between select-none">
        {renderContent(false)}
      </aside>

      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14, ease: APEX_EASE }}
              onClick={onCloseMobile}
              className="fixed inset-0 z-[70] bg-[var(--bg-overlay)] backdrop-blur-xs md:hidden"
            />
            <motion.aside
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              aria-label={t("Navigation menu", "Меню навигации")}
              data-modal-active={mobileOpen ? "true" : undefined}
              tabIndex={-1}
              initial={{ x: -240 }}
              animate={{ x: 0 }}
              exit={{ x: -240 }}
              transition={{ duration: 0.17, ease: APEX_EASE }}
              className="fixed inset-y-0 left-0 z-[75] w-60 max-w-[82vw] border-r border-[var(--border-strong)] apex-elevated flex flex-col justify-between select-none overflow-y-auto overscroll-contain md:hidden"
            >
              {renderContent(true)}
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
