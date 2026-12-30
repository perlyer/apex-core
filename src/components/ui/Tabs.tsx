import {
  createContext,
  useContext,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { motion } from "framer-motion";
import { cn } from "./cn";

interface TabsContextValue {
  value: string;
  onValueChange: (next: string) => void;
  baseId: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext() {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error("Tabs sub-components must be used inside <Tabs>");
  return ctx;
}

function TabsRoot<T extends string>({
  value,
  onValueChange,
  className,
  children,
}: {
  value: T;
  onValueChange: (next: T) => void;
  className?: string;
  children: ReactNode;
}) {
  const baseId = useId();
  return (
    <TabsContext.Provider
      value={{ value, onValueChange: (next) => onValueChange(next as T), baseId }}
    >
      <div className={cn("space-y-4", className)}>{children}</div>
    </TabsContext.Provider>
  );
}

function TabsList({
  ariaLabel,
  className,
  children,
}: {
  ariaLabel: string;
  className?: string;
  children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const triggers = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)') ?? []
    );
    if (triggers.length === 0) return;
    const currentIdx = triggers.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIdx === -1) return;

    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (currentIdx + 1) % triggers.length;
    else if (e.key === "ArrowLeft") nextIdx = (currentIdx - 1 + triggers.length) % triggers.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = triggers.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      triggers[nextIdx].focus();
      triggers[nextIdx].click();
    }
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={cn(
        "flex items-center gap-1 overflow-x-auto pb-1 border-b border-[var(--border-default)]",
        className
      )}
    >
      {children}
    </div>
  );
}

function TabsTrigger({
  value,
  badge,
  icon,
  className,
  children,
}: {
  value: string;
  badge?: ReactNode;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const { value: activeValue, onValueChange, baseId } = useTabsContext();
  const active = activeValue === value;

  return (
    <button
      type="button"
      role="tab"
      id={`${baseId}-tab-${value}`}
      aria-selected={active}
      aria-controls={`${baseId}-panel-${value}`}
      tabIndex={active ? 0 : -1}
      onClick={() => onValueChange(value)}
      className={cn(
        "relative inline-flex items-center gap-1.5 rounded-[7px] px-3 py-1.5 text-xs whitespace-nowrap shrink-0",
        active
          ? "text-[var(--fg-primary)] font-semibold"
          : "bg-transparent text-[var(--fg-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--fg-primary)] font-medium",
        className
      )}
    >
      {active && (
        <motion.span
          layoutId={`${baseId}-active-tab`}
          transition={{ type: "spring", stiffness: 520, damping: 38, mass: 0.8 }}
          aria-hidden="true"
          className="absolute inset-0 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-control)]"
        />
      )}
      {icon && (
        <span
          aria-hidden="true"
          className={cn("relative z-10", active ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]")}
        >
          {icon}
        </span>
      )}
      <span className="relative z-10">{children}</span>
      {badge !== undefined && badge !== null && (
        <span
          className={cn(
            "relative z-10 ml-0.5 rounded px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums",
            active
              ? "bg-[var(--bg-inset)] text-[var(--accent-text)]"
              : "bg-[var(--bg-inset)] text-[var(--fg-muted)]"
          )}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

function TabsPanel({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: ReactNode;
}) {
  const { value: activeValue, baseId } = useTabsContext();
  if (activeValue !== value) return null;
  return (
    <div
      role="tabpanel"
      id={`${baseId}-panel-${value}`}
      aria-labelledby={`${baseId}-tab-${value}`}
      className={cn("space-y-4", className)}
    >
      {children}
    </div>
  );
}

export const Tabs = /*#__PURE__*/ Object.assign(TabsRoot, {
  List: TabsList,
  Trigger: TabsTrigger,
  Panel: TabsPanel,
});
