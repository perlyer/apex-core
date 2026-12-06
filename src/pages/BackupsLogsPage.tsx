import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  BellOff,
  Bot,
  CheckCircle2,
  ChevronRight,
  Download,
  FolderOpen,
  History,
  Minimize2,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { GitHubIcon } from "../components/BrandMark";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import {
  APEX_EASE,
  APEX_SPRING,
  AnimatedBanner,
  AnimatedModal,
  ToggleSwitch,
} from "../components/UiMotion";
import type {
  AppSettings,
  AuditLogEntry,
  BackupSnapshot,
  RegistryValueData,
  RevertReport,
  SafetyStatus,
  UpdateCheckResult,
} from "../types/apex";

interface BackupsLogsPageProps {
  safety: SafetyStatus | null;
  settings: AppSettings | null;
  autostartEnabled: boolean;
  snapshots: BackupSnapshot[];
  logs: AuditLogEntry[];
  onRefresh: () => void;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onToggleAutostart: (next: boolean) => Promise<void>;
  onOpenGithub: (url?: string) => Promise<void>;
  onCheckUpdates: () => Promise<UpdateCheckResult>;
  onRevertAll: () => Promise<RevertReport>;
  onRestoreSnapshot: (filename: string) => Promise<RevertReport>;
  onClearLogs: () => Promise<void>;
}

type LogFilter = "all" | "dry_run" | "live" | "errors";

function formatRegValue(val: RegistryValueData | null): string {
  if (!val) return "<отсутствовал>";
  if (val.kind === "Dword")
    return `REG_DWORD = ${val.value} (0x${val.value.toString(16).toUpperCase()})`;
  if (val.kind === "String") return `REG_SZ = "${val.value}"`;
  return `REG_BINARY [${val.value.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ")}]`;
}

export function BackupsLogsPage({
  safety,
  settings,
  autostartEnabled,
  snapshots,
  logs,
  onRefresh,
  onUpdateSettings,
  onToggleAutostart,
  onOpenGithub,
  onCheckUpdates,
  onRevertAll,
  onRestoreSnapshot,
  onClearLogs,
}: BackupsLogsPageProps) {
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [report, setReport] = useState<RevertReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedSnap, setExpandedSnap] = useState<string | null>(null);
  const [logFilter, setLogFilter] = useState<LogFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshSpin, setRefreshSpin] = useState(0);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);

  async function handleCheckUpdates() {
    setCheckingUpdates(true);
    try {
      const res = await onCheckUpdates();
      setUpdateInfo(res);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setCheckingUpdates(false);
    }
  }

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((l) => {
      if (logFilter === "dry_run" && !l.dry_run) return false;
      if (logFilter === "live" && l.dry_run) return false;
      if (logFilter === "errors" && l.success) return false;
      if (!q) return true;
      return (
        l.module.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        l.api_or_path.toLowerCase().includes(q) ||
        l.details.toLowerCase().includes(q)
      );
    });
  }, [logs, logFilter, searchQuery]);

  async function handleRevertAll() {
    setErrorMsg(null);
    try {
      const rep = await onRevertAll();
      setReport(rep);
      setConfirmRevert(false);
    } catch (err) {
      setErrorMsg(String(err));
    }
  }

  async function handleRestoreSnap(filename: string) {
    setErrorMsg(null);
    try {
      const rep = await onRestoreSnapshot(filename);
      setReport(rep);
    } catch (err) {
      setErrorMsg(String(err));
    }
  }

  return (
    <div className="space-y-5">
      {/* Autopilot & Silent Mode Settings */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="apex-card-title text-sm text-zinc-100">Поведение и автопилот</h2>
          <span className="apex-micro-badge text-blue-400">AUTOPILOT</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                auto_boost_enabled: !settings.auto_boost_enabled,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.auto_boost_enabled
                ? "border-blue-500/45 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Bot className="h-4 w-4 text-blue-400" />
                Автоматический режим
              </span>
              <ToggleSwitch
                checked={Boolean(settings?.auto_boost_enabled)}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, auto_boost_enabled: next })
                }
                accent="blue"
                ariaLabel="Автоматический режим"
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              Авто-включение Boost при запуске игры из правил Watchdog и откат при выходе.
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                silent_mode: !settings.silent_mode,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.silent_mode
                ? "border-blue-500/45 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <BellOff className="h-4 w-4 text-blue-400" />
                Тихий режим
              </span>
              <ToggleSwitch
                checked={Boolean(settings?.silent_mode)}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, silent_mode: next })
                }
                accent="blue"
                ariaLabel="Тихий режим"
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              Без всплывающих тостов и звуковых сигналов во время работы.
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                minimize_to_tray: !settings.minimize_to_tray,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.minimize_to_tray
                ? "border-blue-500/45 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Minimize2 className="h-4 w-4 text-blue-400" />
                Сворачивать в трей
              </span>
              <ToggleSwitch
                checked={settings?.minimize_to_tray ?? true}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, minimize_to_tray: next })
                }
                accent="blue"
                ariaLabel="Сворачивать в трей при закрытии"
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              При закрытии окна (×) программа остаётся в трее и удерживает Boost. Выход — через трей.
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() => void onToggleAutostart(!autostartEnabled)}
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              autostartEnabled
                ? "border-emerald-500/45 bg-emerald-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Power className="h-4 w-4 text-emerald-400" />
                Автозапуск Windows
              </span>
              <ToggleSwitch
                checked={autostartEnabled}
                onChange={(next) => void onToggleAutostart(next)}
                accent="emerald"
                ariaLabel="Автозапуск с Windows"
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              Запускать ApexCore свёрнутым в трей вместе с Windows (без прав Админа).
            </p>
          </motion.div>
        </div>
      </div>

      {/* About, GitHub & Releases Card */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <GitHubIcon className="h-4 w-4 text-zinc-200" />
            <h2 className="apex-card-title text-sm text-zinc-100">О программе и обновления</h2>
            <span className="apex-micro-badge px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
              v0.1.0
            </span>
          </div>
          <p className="text-xs text-zinc-400">
            ApexCore by <span className="font-mono text-zinc-200">perlyer</span> · Open-Source MIT ·
            Без драйверов ядра (Zero Ring-0)
          </p>
          <AnimatePresence>
            {updateInfo && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className="flex flex-wrap items-center gap-2 pt-1 text-xs"
              >
                <span
                  className={`font-mono ${
                    updateInfo.update_available ? "text-emerald-300" : "text-zinc-300"
                  }`}
                >
                  {updateInfo.message}
                </span>
                {updateInfo.update_available && (
                  <button
                    type="button"
                    onClick={() => void onOpenGithub(updateInfo.release_url)}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                  >
                    <Download className="h-3 w-3" />
                    Скачать релиз
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.96 }}
            onClick={() => void handleCheckUpdates()}
            disabled={checkingUpdates}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3.5 py-2 text-xs font-medium text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdates ? "animate-spin" : ""}`} />
            <span>{checkingUpdates ? "Проверка..." : "Проверить обновления"}</span>
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.96 }}
            onClick={() => void onOpenGithub()}
            className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#0b0c10] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-blue-500/45 hover:text-white"
          >
            <GitHubIcon className="h-3.5 w-3.5" />
            <span>GitHub</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-zinc-400" />
          </motion.button>
        </div>
      </div>

      {/* 1-Click Revert & Safety Vault Header */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-amber-400" />
            <h2 className="apex-card-title text-sm text-zinc-100">
              Резервные копии и откат реестра Windows
            </h2>
            <TechInfoTooltip
              spec={{
                title: "Safety Vault Auto-Backup & Baseline Revert",
                mechanism:
                  "Перед первой записью любого ключа реестра оригинальное значение сохраняется в baseline.json и snapshot_*.json.",
                apiOrKey:
                  "advapi32!RegQueryValueExW -> baseline.json -> RegSetValueExW / RegDeleteValueW",
                safetyNote: "Учитывает Dry-Run для безопасного предпросмотра.",
              }}
            />
          </div>
          <div className="flex items-center gap-2 text-xs font-mono text-zinc-400 truncate">
            <FolderOpen className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
            <span className="truncate">
              {safety?.backups_dir ?? "%LOCALAPPDATA%\\ApexCore\\backups"}
            </span>
          </div>
          <div className="text-xs text-zinc-400">
            Ключей в эталоне:{" "}
            <span className="font-mono text-zinc-100">{safety?.baseline_entry_count ?? 0}</span> ·
            Снапшотов: <span className="font-mono text-zinc-100">{snapshots.length}</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => {
              setRefreshSpin((n) => n + 1);
              onRefresh();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0b0c10] px-3 py-2 text-xs text-zinc-200 hover:border-white/20"
          >
            <motion.span
              key={refreshSpin}
              initial={{ rotate: 0 }}
              animate={{ rotate: refreshSpin > 0 ? 360 : 0 }}
              transition={{ duration: 0.45, ease: APEX_EASE }}
              className="inline-flex"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </motion.span>
            <span>Обновить</span>
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => setConfirmRevert(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/45 bg-red-500/15 px-4 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/25"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Сбросить всё по умолчанию</span>
          </motion.button>
        </div>
      </div>

      {/* Animated Revert Confirmation Modal */}
      <AnimatedModal
        open={confirmRevert}
        onClose={() => setConfirmRevert(false)}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <div className="rounded-xl border border-red-500/40 bg-red-500/15 p-2.5 shrink-0">
              <AlertTriangle className="h-5 w-5 text-red-400" />
            </div>
            <div>
              <div className="apex-micro-badge text-red-400">
                {safety?.dry_run ? "DRY-RUN СИМУЛЯЦИЯ" : "ПОДТВЕРЖДЕНИЕ ОТКАТА"}
              </div>
              <h3 className="apex-card-title text-base text-zinc-100 mt-1">
                {safety?.dry_run
                  ? "Симулировать полный откат?"
                  : "Вернуть все ключи Windows?"}
              </h3>
              <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                {safety?.dry_run
                  ? "В режиме Dry-Run реестр Windows не изменится — будет проверена цепочка восстановления из baseline.json."
                  : "Все изменённые параметры реестра и системного таймера будут возвращены к исходному эталону из Safety Vault."}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => setConfirmRevert(false)}
              className="rounded-lg border border-white/15 px-3.5 py-1.5 text-xs text-zinc-300 hover:text-white"
            >
              Отмена
            </button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={handleRevertAll}
              className="rounded-lg bg-red-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-400 shadow-[0_0_20px_rgba(239,68,68,0.28)]"
            >
              {safety?.dry_run ? "Симулировать" : "Подтвердить откат"}
            </motion.button>
          </div>
        </div>
      </AnimatedModal>

      <AnimatedBanner show={Boolean(errorMsg)} tone="red">
        {errorMsg}
      </AnimatedBanner>

      <AnimatedBanner show={Boolean(report)} tone="emerald" className="p-4 space-y-2">
        {report && (
          <>
            <div className="flex items-center justify-between">
              <span className="font-semibold text-emerald-300">
                {report.dry_run ? "[Dry-Run] Симуляция отката" : "Откат выполнен"} — записей:{" "}
                {report.processed_entries} (Восстановлено: {report.restored_count}, Удалено:{" "}
                {report.deleted_count}, Ошибок: {report.failed_count})
              </span>
              <button
                type="button"
                onClick={() => setReport(null)}
                className="text-emerald-300 underline"
              >
                Скрыть
              </button>
            </div>
            {report.messages.length > 0 && (
              <div className="max-h-32 overflow-y-auto font-mono text-[11px] text-zinc-200 space-y-0.5">
                {report.messages.map((m, idx) => (
                  <div key={idx}>{m}</div>
                ))}
              </div>
            )}
          </>
        )}
      </AnimatedBanner>

      {/* JSON Backup Snapshots */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3">
        <h3 className="apex-card-title text-sm text-zinc-100">JSON-снапшоты реестра</h3>

        {snapshots.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/10 p-5 text-center text-xs text-zinc-500">
            Живых изменений реестра ещё не было (в Dry-Run снапшоты не создаются).
          </div>
        ) : (
          <div className="space-y-2">
            {snapshots.map((snap) => {
              const isOpen = expandedSnap === snap.filename;
              return (
                <div
                  key={snap.filename}
                  className="rounded-lg border border-white/[0.08] bg-[#0b0c10] overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedSnap(isOpen ? null : snap.filename)}
                      className="flex items-center gap-2 text-left min-w-0"
                    >
                      <motion.span
                        animate={{ rotate: isOpen ? 90 : 0 }}
                        transition={{ duration: 0.18, ease: APEX_EASE }}
                        className="inline-flex shrink-0"
                      >
                        <ChevronRight className="h-4 w-4 text-zinc-400" />
                      </motion.span>
                      <span className="font-mono text-xs text-zinc-100 truncate">
                        {snap.filename}
                      </span>
                      <span className="text-[11px] text-zinc-500">
                        ({snap.entries.length} · {snap.created_at})
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRestoreSnap(snap.filename)}
                      className="rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-500/20"
                    >
                      Восстановить
                    </button>
                  </div>

                  <AnimatePresence initial={false}>
                    {isOpen && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2, ease: APEX_EASE }}
                        className="overflow-hidden border-t border-white/[0.08] bg-[#090A0D]"
                      >
                        <div className="px-4 py-2.5 space-y-1.5">
                          {snap.entries.map((entry) => (
                            <div key={entry.id} className="text-[11px] font-mono">
                              <div className="text-zinc-300">
                                {entry.hive}\{entry.subkey}\{entry.value_name}
                              </div>
                              <div className="text-amber-300">
                                Было: {entry.existed ? formatRegValue(entry.original_value) : "<не было>"}
                              </div>
                            </div>
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Audit Log Console */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="apex-card-title text-sm text-zinc-100">Аудит-лог API и реестра</h3>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-lg border border-white/[0.08] bg-[#090A0D] p-0.5 text-[11px]">
              {(
                [
                  { id: "all", label: "Все" },
                  { id: "dry_run", label: "Dry-Run" },
                  { id: "live", label: "Live" },
                  { id: "errors", label: "Ошибки" },
                ] as const
              ).map((f) => {
                const active = logFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setLogFilter(f.id)}
                    className={`relative px-2.5 py-1 rounded-md transition-colors ${
                      active ? "text-zinc-100 font-semibold" : "text-zinc-500 hover:text-zinc-300"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="log-filter-pill"
                        transition={APEX_SPRING}
                        className="absolute inset-0 rounded-md bg-white/10"
                      />
                    )}
                    <span className="relative z-10">{f.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="relative">
              <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2.5 top-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Фильтр API..."
                className="rounded-lg border border-white/10 bg-[#090A0D] pl-8 pr-3 py-1 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={onClearLogs}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0b0c10] px-2.5 py-1 text-xs text-zinc-300 hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" />
              <span>Очистить</span>
            </button>
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto rounded-lg border border-white/[0.08] bg-[#090A0D] divide-y divide-white/[0.05] font-mono text-[11px]">
          {filteredLogs.length === 0 ? (
            <div className="p-6 text-center text-zinc-500 font-sans text-xs">
              Нет записей по фильтру.
            </div>
          ) : (
            filteredLogs.map((log) => (
              <div key={log.id} className="p-3 space-y-1 hover:bg-white/[0.02] transition-colors">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {log.success ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-red-400 shrink-0" />
                    )}
                    <span className="apex-micro-badge px-1.5 py-0.5 rounded bg-white/[0.07] text-zinc-300">
                      {log.module}
                    </span>
                    <span
                      className={`apex-micro-badge px-1.5 py-0.5 rounded ${
                        log.dry_run
                          ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                          : "bg-blue-500/15 text-blue-300 border border-blue-500/30"
                      }`}
                    >
                      {log.dry_run ? "DRY-RUN" : "LIVE"}
                    </span>
                    <span className="text-zinc-100 font-semibold font-sans text-xs">
                      {log.action}
                    </span>
                  </div>
                  <span className="text-zinc-500">{log.timestamp}</span>
                </div>
                <div className="text-blue-300/90 break-all pl-5">{log.api_or_path}</div>
                <div className="text-zinc-400 pl-5 font-sans text-xs">{log.details}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
