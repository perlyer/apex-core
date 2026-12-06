import { motion } from "framer-motion";
import { Activity, ArrowUpRight, Cpu, HardDrive, Home, Settings, ShieldCheck } from "lucide-react";
import { BrandMark, GitHubIcon } from "./BrandMark";
import { APEX_SPRING } from "./UiMotion";
import type { NavTab } from "../types/apex";

interface SidebarProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  gamingModeActive: boolean;
  dryRun: boolean;
  onOpenGithub: () => void;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "dashboard", label: "Главная", icon: Home },
  { id: "cpu", label: "Ядра CPU", icon: Cpu },
  { id: "gpu", label: "GPU и IRQ", icon: HardDrive },
  { id: "memory", label: "RAM и Таймер", icon: Activity },
  { id: "backups", label: "Настройки", icon: Settings },
];

export function Sidebar({
  activeTab,
  onSelect,
  gamingModeActive,
  dryRun,
  onOpenGithub,
}: SidebarProps) {
  return (
    <aside className="w-56 shrink-0 border-r border-white/[0.08] bg-[#0b0c10] flex flex-col justify-between select-none">
      <div>
        <div className="px-4 py-4 border-b border-white/[0.08] flex items-center gap-3">
          <BrandMark size={34} boostActive={gamingModeActive} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="apex-hero-title text-[15px] text-zinc-100">ApexCore</span>
              <span className="apex-micro-badge px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-400">
                0.1
              </span>
            </div>
            <p className="text-[11px] text-zinc-500 truncate">User-Mode Optimizer</p>
          </div>
        </div>

        <nav className="p-2.5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <motion.button
                key={item.id}
                type="button"
                whileHover={{ x: 2 }}
                whileTap={{ scale: 0.98 }}
                transition={{ duration: 0.14 }}
                onClick={() => onSelect(item.id)}
                className={`relative w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left transition-colors ${
                  active ? "text-zinc-100" : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.03]"
                }`}
              >
                {active && (
                  <motion.div
                    layoutId="sidebar-active-pill"
                    transition={APEX_SPRING}
                    className="absolute inset-0 rounded-lg bg-[#151824] border border-blue-500/40 shadow-[0_0_16px_rgba(59,130,246,0.12)]"
                  />
                )}
                {active && (
                  <motion.div
                    layoutId="sidebar-active-bar"
                    transition={APEX_SPRING}
                    className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-blue-400"
                  />
                )}
                <Icon
                  className={`relative z-10 h-4 w-4 shrink-0 transition-colors ${
                    active ? "text-blue-400" : "text-zinc-500"
                  }`}
                />
                <span className="relative z-10 apex-card-title text-[13px] truncate">
                  {item.label}
                </span>
              </motion.button>
            );
          })}
        </nav>
      </div>

      <div className="p-3 border-t border-white/[0.08] space-y-2.5">
        <div className="rounded-lg border border-white/[0.08] bg-[#101116] px-3 py-2.5 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
          <span className="text-[11px] text-zinc-300 leading-tight">
            Zero Ring-0 · Античит-безопасно
          </span>
        </div>

        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] text-zinc-500">Статус</span>
          <span
            className={`apex-micro-badge flex items-center gap-1.5 ${
              gamingModeActive
                ? "text-emerald-400"
                : dryRun
                  ? "text-amber-400"
                  : "text-zinc-300"
            }`}
          >
            <motion.span
              animate={gamingModeActive ? { scale: [1, 1.35, 1] } : { scale: 1 }}
              transition={
                gamingModeActive
                  ? { repeat: Infinity, duration: 1.8, ease: "easeInOut" }
                  : { duration: 0.15 }
              }
              className={`h-1.5 w-1.5 rounded-full ${
                gamingModeActive ? "bg-emerald-400" : dryRun ? "bg-amber-400" : "bg-red-500"
              }`}
            />
            {gamingModeActive ? "BOOST ON" : dryRun ? "DRY-RUN" : "ОЖИДАНИЕ"}
          </span>
        </div>

        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.97 }}
          onClick={onOpenGithub}
          title="Открыть репозиторий на GitHub (perlyer/ApexCore)"
          className="w-full rounded-lg border border-white/[0.08] bg-[#101116] px-3 py-2 flex items-center justify-between text-xs text-zinc-300 hover:border-blue-500/45 hover:text-zinc-100"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <GitHubIcon className="h-3.5 w-3.5 text-zinc-200 shrink-0" />
            <span className="truncate font-medium">perlyer/ApexCore</span>
          </span>
          <ArrowUpRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
        </motion.button>
      </div>
    </aside>
  );
}
