import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  BellOff,
  Blend,
  Check,
  Cpu,
  Download,
  Gauge,
  Globe,
  HardDrive,
  History,
  Home,
  Laptop,
  Monitor,
  Moon,
  Radar,
  Radio,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  TerminalSquare,
  Trash2,
  Zap,
} from "lucide-react";
import { APEX_EASE, registerOverlayEscape, useDialogFocus } from "./UiMotion";
import { useLang } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import type { NavTab } from "../types/apex";

export interface PaletteAction {
  id: string;
  labelEn: string;
  labelRu: string;
  category: "action" | "nav" | "appearance";
  keywords: string;
  active?: boolean;
  icon:
    | "home"
    | "cpu"
    | "gpu"
    | "memory"
    | "settings"
    | "zap"
    | "bell"
    | "dry"
    | "radio"
    | "trash"
    | "audit"
    | "bench"
    | "history"
    | "radar"
    | "desktop"
    | "laptop"
    | "update"
    | "lang"
    | "theme-system"
    | "theme-dark"
    | "theme-light"
    | "glass"
    | "solid";
  run: () => void;
}

function ActionIcon({ kind }: { kind: PaletteAction["icon"] }) {
  const cls = "h-4 w-4 text-[var(--fg-muted)] shrink-0";
  switch (kind) {
    case "home":
      return <Home className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "cpu":
      return <Cpu className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "gpu":
      return <HardDrive className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "memory":
      return <Activity className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "settings":
      return <Settings className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "zap":
      return <Zap className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />;
    case "bell":
      return <BellOff className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "dry":
      return <TerminalSquare className="h-4 w-4 text-[var(--status-warn-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />;
    case "radio":
      return <Radio className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />;
    case "trash":
      return <Trash2 className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "audit":
      return <ShieldCheck className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />;
    case "bench":
      return <Gauge className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "history":
      return <History className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "radar":
      return <Radar className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "desktop":
      return <Monitor className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "laptop":
      return <Laptop className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "update":
      return <Download className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />;
    case "lang":
      return <Globe className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "theme-system":
      return <Monitor className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "theme-dark":
      return <Moon className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "theme-light":
      return <Sun className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "glass":
      return <Blend className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />;
    case "solid":
      return <Square className={cls} strokeWidth={1.65} aria-hidden="true" />;
    default:
      return <Sparkles className={cls} strokeWidth={1.65} aria-hidden="true" />;
  }
}

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onToggleBoost,
  onToggleDryRun,
  onToggleSilent,
  onToggleStreamer,
  onPurgeStandby,
  onCleanShaders,
  onOpenAudit,
  onOpenBench,
  onOpenHistory,
  onOpenRadar,
  onSwitchProfile,
  onCheckUpdates,
  onToggleLanguage,
  onToggleCompactMode,
  onOpenNetProbe,
  onOpenFrametimeAnalyzer,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onToggleBoost: () => void;
  onToggleDryRun: () => void;
  onToggleSilent: () => void;
  onToggleStreamer: () => void;
  onPurgeStandby: () => void;
  onCleanShaders: () => void;
  onOpenAudit: () => void;
  onOpenBench?: () => void;
  onOpenHistory?: () => void;
  onOpenRadar?: () => void;
  onSwitchProfile?: (profile: "esports" | "laptop") => void;
  onCheckUpdates?: () => void;
  onToggleLanguage?: () => void;
  onToggleCompactMode?: () => void;
  onOpenNetProbe?: () => void;
  onOpenFrametimeAnalyzer?: () => void;
}) {
  const { isEn, t } = useLang();
  const { mode: themeMode, material, setMode: setThemeMode, setMaterial } = useTheme();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      { id: "boost", labelEn: "Toggle Boost Mode", labelRu: "Включить / выключить Boost", category: "action", keywords: "boost optimize gaming буст ускорение", icon: "zap", run: onToggleBoost },
      { id: "purge", labelEn: "Purge Standby RAM", labelRu: "Очистить Standby RAM", category: "action", keywords: "ram memory standby purge очистить память озу", icon: "trash", run: onPurgeStandby },
      { id: "shaders", labelEn: "Clean GPU Shader Cache", labelRu: "Очистить кэш шейдеров GPU", category: "action", keywords: "shader cache nvidia amd intel dxcache шейдеры", icon: "trash", run: onCleanShaders },
      { id: "audit", labelEn: "Open System Audit", labelRu: "Открыть аудит системы", category: "action", keywords: "audit check readiness аудит проверка", icon: "audit", run: onOpenAudit },
    ];
    if (onOpenBench) {
      list.push({ id: "bench", labelEn: "Run 2s Latency Benchmark", labelRu: "Запустить тест задержки (2 сек)", category: "action", keywords: "benchmark latency sleep jitter замер тест задержки", icon: "bench", run: onOpenBench });
    }
    if (onOpenHistory) {
      list.push({ id: "history", labelEn: "Open Session History", labelRu: "Открыть историю сессий", category: "action", keywords: "sessions history stats log история сессии статистика", icon: "history", run: onOpenHistory });
    }
    if (onOpenRadar) {
      list.push({ id: "radar", labelEn: "Open Noisy Background Radar", labelRu: "Открыть радар фоновых процессов", category: "action", keywords: "radar noisy background processes offload радар фон процессы", icon: "radar", run: onOpenRadar });
    }
    if (onOpenNetProbe) {
      list.push({ id: "netprobe", labelEn: "Run Network Ping & Jitter Probe", labelRu: "Тест пинга и джиттера сети", category: "action", keywords: "network ping jitter loss probe icmp сеть пинг джиттер", icon: "bench", run: onOpenNetProbe });
    }
    if (onOpenFrametimeAnalyzer) {
      list.push({ id: "frametime", labelEn: "Open Frame-Time A/B Analyzer (PresentMon CSV)", labelRu: "Анализатор Frame-Time A/B (PresentMon CSV)", category: "action", keywords: "frametime fps 1% 0.1% low presentmon capframex rtss csv фпс статтеры", icon: "bench", run: onOpenFrametimeAnalyzer });
    }
    if (onToggleCompactMode) {
      list.push({ id: "hud", labelEn: "Toggle Compact Mini-HUD", labelRu: "Компактный Mini-HUD", category: "action", keywords: "hud compact mini overlay widget мини виджет", icon: "desktop", run: onToggleCompactMode });
    }
    if (onSwitchProfile) {
      list.push(
        { id: "prof-pc", labelEn: "Switch Profile: Desktop (0.5 ms)", labelRu: "Профиль: ПК (0.5 мс)", category: "action", keywords: "profile desktop esports 0.5ms профиль пк", icon: "desktop", run: () => onSwitchProfile("esports") },
        { id: "prof-laptop", labelEn: "Switch Profile: Laptop (1.0 ms)", labelRu: "Профиль: Ноутбук (1.0 мс)", category: "action", keywords: "profile laptop battery 1.0ms профиль ноутбук", icon: "laptop", run: () => onSwitchProfile("laptop") }
      );
    }
    list.push(
      { id: "dry", labelEn: "Toggle Dry-Run / Live Mode", labelRu: "Переключить Dry-Run / Live", category: "action", keywords: "dry run live simulate симуляция", icon: "dry", run: onToggleDryRun },
      { id: "silent", labelEn: "Toggle Silent Mode", labelRu: "Переключить тихий режим", category: "action", keywords: "silent quiet toast тихий уведомления", icon: "bell", run: onToggleSilent },
      { id: "streamer", labelEn: "Toggle Streamer Mode (OBS Protect)", labelRu: "Переключить режим стримера (OBS)", category: "action", keywords: "streamer obs discord broadcast стрим", icon: "radio", run: onToggleStreamer }
    );
    if (onCheckUpdates) {
      list.push({ id: "upd", labelEn: "Check for Updates", labelRu: "Проверить обновления", category: "action", keywords: "update release version github обновление релиз", icon: "update", run: onCheckUpdates });
    }

    list.push(
      { id: "nav-dash", labelEn: "Go to Overview", labelRu: "Перейти: Главная", category: "nav", keywords: "overview home dashboard главная", icon: "home", run: () => onNavigate("dashboard") },
      { id: "nav-cpu", labelEn: "Go to CPU Cores & Watchdog", labelRu: "Перейти: Ядра CPU и Watchdog", category: "nav", keywords: "cpu cores watchdog x3d ядра процессор", icon: "cpu", run: () => onNavigate("cpu") },
      { id: "nav-gpu", labelEn: "Go to GPU & IRQ Affinity", labelRu: "Перейти: GPU и IRQ", category: "nav", keywords: "gpu msi irq nic mmcss видеокарта сеть", icon: "gpu", run: () => onNavigate("gpu") },
      { id: "nav-mem", labelEn: "Go to RAM & System Timer", labelRu: "Перейти: RAM и Таймер", category: "nav", keywords: "ram timer ntapi память таймер", icon: "memory", run: () => onNavigate("memory") },
      { id: "nav-stutter", labelEn: "Go to ETW Stutter Flight Recorder", labelRu: "Перейти: ETW Радар статтеров", category: "nav", keywords: "stutter etw dpc flight recorder audio glitch статтеры фризы драйвер", icon: "radio", run: () => onNavigate("stutter") },
      { id: "nav-cfg", labelEn: "Go to Settings & Rollback", labelRu: "Перейти: Настройки и Откат", category: "nav", keywords: "settings backup rollback logs настройки откат", icon: "settings", run: () => onNavigate("backups") }
    );

    list.push(
      { id: "mat-acrylic", labelEn: "Glass Material: Acrylic (Windows 11 Frosted)", labelRu: "Стекло: Акрил (матовое стекло Windows 11)", category: "appearance", keywords: "glass acrylic blur frosted стекло акрил размытие матовое", icon: "glass", active: material === "acrylic", run: () => setMaterial("acrylic") },
      { id: "mat-mica", labelEn: "Glass Material: Mica (Windows 11 Wallpaper Tint)", labelRu: "Стекло: Mica (мягкий тон обоев Windows 11)", category: "appearance", keywords: "glass mica tabbed wallpaper стекло мика обои", icon: "glass", active: material === "mica", run: () => setMaterial("mica") },
      { id: "mat-solid", labelEn: "Window Material: Solid (Opaque)", labelRu: "Материал: Сплошной (без прозрачности)", category: "appearance", keywords: "solid opaque disable glass сплошной выключить стекло", icon: "solid", active: material === "solid", run: () => setMaterial("solid") },
      { id: "theme-sys", labelEn: "Theme: System (Windows)", labelRu: "Тема: Системная (Windows)", category: "appearance", keywords: "theme system auto тема система windows", icon: "theme-system", active: themeMode === "system", run: () => setThemeMode("system") },
      { id: "theme-dark", labelEn: "Theme: Dark", labelRu: "Тема: Тёмная", category: "appearance", keywords: "theme dark night тема тёмная темная", icon: "theme-dark", active: themeMode === "dark", run: () => setThemeMode("dark") },
      { id: "theme-light", labelEn: "Theme: Light", labelRu: "Тема: Светлая", category: "appearance", keywords: "theme light day тема светлая", icon: "theme-light", active: themeMode === "light", run: () => setThemeMode("light") }
    );
    if (onToggleLanguage) {
      list.push({ id: "lang", labelEn: "Switch Language (EN / RU)", labelRu: "Сменить язык (EN / RU)", category: "appearance", keywords: "language english russian язык русский английский", icon: "lang", run: onToggleLanguage });
    }
    return list;
  }, [
    material,
    onCheckUpdates,
    onCleanShaders,
    onNavigate,
    onOpenAudit,
    onOpenBench,
    onOpenFrametimeAnalyzer,
    onOpenHistory,
    onOpenNetProbe,
    onOpenRadar,
    onPurgeStandby,
    onSwitchProfile,
    onToggleBoost,
    onToggleCompactMode,
    onToggleDryRun,
    onToggleLanguage,
    onToggleSilent,
    onToggleStreamer,
    setMaterial,
    setThemeMode,
    themeMode,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.labelEn.toLowerCase().includes(q) ||
        a.labelRu.toLowerCase().includes(q) ||
        a.keywords.toLowerCase().includes(q)
    );
  }, [actions, query]);

  const grouped = useMemo(() => {
    const sections: Array<{
      key: PaletteAction["category"];
      titleEn: string;
      titleRu: string;
      items: Array<{ action: PaletteAction; flatIndex: number }>;
    }> = [
      { key: "action", titleEn: "Quick Actions", titleRu: "Быстрые действия", items: [] },
      { key: "nav", titleEn: "Navigation", titleRu: "Навигация", items: [] },
      { key: "appearance", titleEn: "Appearance & Glass", titleRu: "Оформление и стекло", items: [] },
    ];
    let idx = 0;
    for (const sec of sections) {
      for (const a of filtered) {
        if (a.category === sec.key) {
          sec.items.push({ action: a, flatIndex: idx++ });
        }
      }
    }
    return sections.filter((s) => s.items.length > 0);
  }, [filtered]);

  const flatOrdered = useMemo(
    () => grouped.flatMap((g) => g.items.map((x) => x.action)),
    [grouped]
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, open]);

  useEffect(() => {
    if (!open) return;
    return registerOverlayEscape(() => onCloseRef.current());
  }, [open]);

  useDialogFocus(open, dialogRef);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (flatOrdered.length === 0) return;
        setActiveIdx((i) => Math.min(flatOrdered.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (flatOrdered.length === 0) return;
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && flatOrdered[activeIdx]) {
        e.preventDefault();
        flatOrdered[activeIdx].run();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeIdx, flatOrdered, open]);

  const paletteTree = (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: APEX_EASE }}
          onClick={onClose}
          className="fixed inset-0 z-[95] bg-[var(--bg-overlay)] backdrop-blur-xs flex items-start justify-center pt-[10vh] px-4 overscroll-contain"
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={t("Command Palette", "Палитра команд")}
            tabIndex={-1}
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.985 }}
            transition={{ duration: 0.15, ease: APEX_EASE }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[calc(100dvh-2rem)] flex flex-col rounded-xl apex-elevated overflow-hidden focus:outline-none"
          >
            <div className="flex items-center gap-2.5 border-b border-[var(--border-default)] px-3.5 py-2.5 shrink-0 transition-colors focus-within:border-[var(--accent)] focus-within:shadow-[inset_0_-1px_0_0_var(--accent)] focus-within:bg-[var(--bg-control)]/40">
              <Search className="h-4 w-4 text-[var(--fg-muted)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <input
                type="text"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                aria-label={t("Search commands or pages", "Поиск команд или вкладок")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("Search commands, glass, theme or tabs…", "Поиск команд, стекла, темы или разделов…")}
                className="w-full bg-transparent text-[13px] text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:outline-none"
              />
              <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--fg-muted)] shrink-0">
                ESC
              </kbd>
            </div>

            <div
              role="listbox"
              aria-label={t("Commands", "Команды")}
              className="max-h-80 overflow-y-auto overscroll-contain p-1.5 space-y-2"
            >
              {grouped.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--fg-muted)]">
                  {t("No matching commands.", "Команды не найдены.")}
                </div>
              ) : (
                grouped.map((section) => {
                  const groupHeadingId = `command-palette-group-${section.key}`;
                  return (
                    <div key={section.key} role="group" aria-labelledby={groupHeadingId}>
                      <div
                        id={groupHeadingId}
                        className="px-2.5 py-1 apex-micro-badge text-[var(--fg-muted)]"
                      >
                        {isEn ? section.titleEn : section.titleRu}
                      </div>
                      <div className="space-y-0.5">
                        {section.items.map(({ action, flatIndex }) => {
                          const selected = flatIndex === activeIdx;
                          return (
                            <button
                              key={action.id}
                              role="option"
                              aria-selected={selected}
                              ref={(el) => {
                                itemRefs.current[flatIndex] = el;
                              }}
                              type="button"
                              onMouseEnter={() => setActiveIdx(flatIndex)}
                              onFocus={() => setActiveIdx(flatIndex)}
                              onClick={() => {
                                action.run();
                                onClose();
                              }}
                              className={`w-full flex items-center justify-between gap-3 rounded-[7px] px-2.5 py-2 text-left text-xs ${
                                selected
                                  ? "bg-[var(--nav-active-bg)] text-[var(--fg-primary)] font-medium"
                                  : "text-[var(--fg-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--fg-primary)]"
                              }`}
                            >
                              <span className="inline-flex items-center gap-2.5 min-w-0">
                                <ActionIcon kind={action.icon} />
                                <span className="truncate">{isEn ? action.labelEn : action.labelRu}</span>
                              </span>
                              {action.active && (
                                <Check className="h-3.5 w-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={2} aria-hidden="true" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3.5 py-2 flex items-center justify-between text-[10.5px] font-mono text-[var(--fg-muted)] shrink-0">
              <span>↑↓ {t("Navigate", "Навигация")} · ↵ {t("Run", "Выбрать")}</span>
              <span>Ctrl+K</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (typeof document === "undefined") return paletteTree;
  return createPortal(paletteTree, document.body);
}
