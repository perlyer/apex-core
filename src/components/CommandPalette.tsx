import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  BellOff,
  Cpu,
  Download,
  Gauge,
  Globe,
  HardDrive,
  History,
  Home,
  Laptop,
  Monitor,
  Radar,
  Radio,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  Trash2,
  Zap,
} from "lucide-react";
import { APEX_EASE, registerOverlayEscape, useDialogFocus } from "./UiMotion";
import { useLang } from "../lib/i18n";
import type { NavTab } from "../types/apex";

export interface PaletteAction {
  id: string;
  labelEn: string;
  labelRu: string;
  category: "nav" | "action";
  keywords: string;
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
    | "lang";
  run: () => void;
}

function ActionIcon({ kind }: { kind: PaletteAction["icon"] }) {
  const cls = "h-4 w-4 text-zinc-400 shrink-0";
  switch (kind) {
    case "home":
      return <Home className={cls} />;
    case "cpu":
      return <Cpu className={cls} />;
    case "gpu":
      return <HardDrive className={cls} />;
    case "memory":
      return <Activity className={cls} />;
    case "settings":
      return <Settings className={cls} />;
    case "zap":
      return <Zap className="h-4 w-4 text-emerald-400 shrink-0" />;
    case "bell":
      return <BellOff className={cls} />;
    case "dry":
      return <TerminalSquare className="h-4 w-4 text-amber-400 shrink-0" />;
    case "radio":
      return <Radio className="h-4 w-4 text-emerald-400 shrink-0" />;
    case "trash":
      return <Trash2 className="h-4 w-4 text-blue-400 shrink-0" />;
    case "audit":
      return <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />;
    case "bench":
      return <Gauge className="h-4 w-4 text-blue-400 shrink-0" />;
    case "history":
      return <History className={cls} />;
    case "radar":
      return <Radar className="h-4 w-4 text-indigo-400 shrink-0" />;
    case "desktop":
      return <Monitor className="h-4 w-4 text-blue-400 shrink-0" />;
    case "laptop":
      return <Laptop className="h-4 w-4 text-emerald-400 shrink-0" />;
    case "update":
      return <Download className="h-4 w-4 text-emerald-400 shrink-0" />;
    case "lang":
      return <Globe className={cls} />;
    default:
      return <Sparkles className={cls} />;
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
    if (onToggleLanguage) {
      list.push({ id: "lang", labelEn: "Switch Language (EN / RU)", labelRu: "Сменить язык (EN / RU)", category: "action", keywords: "language english russian язык русский английский", icon: "lang", run: onToggleLanguage });
    }
    list.push(
      { id: "nav-dash", labelEn: "Go to Overview", labelRu: "Перейти: Главная", category: "nav", keywords: "overview home dashboard главная", icon: "home", run: () => onNavigate("dashboard") },
      { id: "nav-cpu", labelEn: "Go to CPU Cores & Watchdog", labelRu: "Перейти: Ядра CPU и Watchdog", category: "nav", keywords: "cpu cores watchdog x3d ядра процессор", icon: "cpu", run: () => onNavigate("cpu") },
      { id: "nav-gpu", labelEn: "Go to GPU & IRQ Affinity", labelRu: "Перейти: GPU и IRQ", category: "nav", keywords: "gpu msi irq nic mmcss видеокарта сеть", icon: "gpu", run: () => onNavigate("gpu") },
      { id: "nav-mem", labelEn: "Go to RAM & System Timer", labelRu: "Перейти: RAM и Таймер", category: "nav", keywords: "ram timer ntapi память таймер", icon: "memory", run: () => onNavigate("memory") },
      { id: "nav-stutter", labelEn: "Go to ETW Stutter Flight Recorder", labelRu: "Перейти: ETW Радар статтеров", category: "nav", keywords: "stutter etw dpc flight recorder audio glitch статтеры фризы драйвер", icon: "radio", run: () => onNavigate("stutter") },
      { id: "nav-cfg", labelEn: "Go to Settings & Rollback", labelRu: "Перейти: Настройки и Откат", category: "nav", keywords: "settings backup rollback logs настройки откат", icon: "settings", run: () => onNavigate("backups") }
    );
    return list;
  }, [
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
        if (filtered.length === 0) return;
        setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (filtered.length === 0) return;
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && filtered[activeIdx]) {
        e.preventDefault();
        filtered[activeIdx].run();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeIdx, filtered, open]);

  const paletteTree = (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-[95] bg-black/70 backdrop-blur-sm flex items-start justify-center pt-[10vh] px-4 overscroll-contain"
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={t("Command Palette", "Палитра команд")}
            tabIndex={-1}
            initial={{ opacity: 0, y: -12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.97 }}
            transition={{ duration: 0.16, ease: APEX_EASE }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[calc(100dvh-2rem)] flex flex-col rounded-2xl border border-zinc-700/90 bg-[#101116] shadow-2xl overflow-hidden focus:outline-none"
          >
            <div className="flex items-center gap-2.5 border-b border-white/[0.08] px-4 py-3 shrink-0">
              <Search className="h-4 w-4 text-zinc-400 shrink-0" aria-hidden="true" />
              <input
                type="text"
                autoFocus
                aria-label={t("Search commands or pages", "Поиск команд или вкладок")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("Search commands or pages...", "Поиск команд или вкладок...")}
                className="w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-white/10 bg-zinc-900 text-zinc-400">
                ESC
              </kbd>
            </div>

            <div role="listbox" className="max-h-72 overflow-y-auto overscroll-contain p-1.5">
              {filtered.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500">
                  {t("No matching commands.", "Команды не найдены.")}
                </div>
              ) : (
                filtered.map((item, idx) => {
                  const selected = idx === activeIdx;
                  return (
                    <button
                      key={item.id}
                      role="option"
                      aria-selected={selected}
                      ref={(el) => {
                        itemRefs.current[idx] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onFocus={() => setActiveIdx(idx)}
                      onClick={() => {
                        item.run();
                        onClose();
                      }}
                      className={`w-full flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                        selected
                          ? "bg-blue-500/20 text-white"
                          : "text-zinc-300 hover:bg-white/[0.04]"
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <ActionIcon kind={item.icon} />
                        <span>{isEn ? item.labelEn : item.labelRu}</span>
                      </span>
                      <span className="font-mono text-[10px] uppercase text-zinc-500">
                        {item.category === "nav" ? t("Tab", "Вкладка") : t("Action", "Действие")}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (typeof document === "undefined") return paletteTree;
  return createPortal(paletteTree, document.body);
}
