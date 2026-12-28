import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  AppWindow,
  ArrowUpRight,
  BatteryCharging,
  BellOff,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  FileJson,
  FolderOpen,
  Gamepad2,
  History,
  Keyboard,
  Layers,
  Minimize2,
  Plus,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { GitHubIcon } from "../components/BrandMark";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import {
  APEX_EASE,
  APEX_SPRING,
  AnimatedBanner,
  AnimatedModal,
  ToggleSwitch,
  registerOverlayEscape,
} from "../components/UiMotion";
import { useLang } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AppSettings,
  AuditLogEntry,
  AutostartStatus,
  BackupSnapshot,
  BuiltinPresetInfo,
  InstalledGameInfo,
  ProfileImportResult,
  RegistryValueData,
  RevertReport,
  SafetyStatus,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
} from "../types/apex";

interface BackupsLogsPageProps {
  safety: SafetyStatus | null;
  settings: AppSettings | null;
  appVersion: string;
  installedApps: InstalledGameInfo[];
  onRefreshApps: () => Promise<void>;
  autostartStatus: AutostartStatus | null;
  updateInfo: UpdateCheckResult | null;
  updateStage: UpdateProgressEvent | null;
  installingUpdate: boolean;
  snapshots: BackupSnapshot[];
  logs: AuditLogEntry[];
  onRefresh: () => void;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
  onToggleAutostart: (next: boolean) => Promise<void>;
  onOpenGithub: (url?: string) => Promise<void>;
  onCheckUpdates: () => Promise<UpdateCheckResult>;
  onInstallUpdate: (
    downloadUrl: string,
    assetName: string,
    expectedSha256: string | null
  ) => Promise<UpdateInstallResult>;
  onExportProfile: () => Promise<string>;
  onImportProfile: (json: string) => Promise<ProfileImportResult>;
  builtinPresets: BuiltinPresetInfo[];
  onApplyBuiltinPreset: (presetId: string) => Promise<ProfileImportResult>;
  onExportShareCode: () => Promise<string>;
  onImportShareCode: (code: string) => Promise<ProfileImportResult>;
  onRevertAll: () => Promise<RevertReport>;
  onRestoreSnapshot: (filename: string) => Promise<RevertReport>;
  onClearLogs: () => Promise<void>;
}

type LogFilter = "all" | "dry_run" | "live" | "errors";

interface FriendlyAppPreset {
  exe: string;
  label: string;
}

const COMMON_OFFLOAD_PRESETS: FriendlyAppPreset[] = [
  { exe: "obs64.exe", label: "OBS Studio" },
  { exe: "Discord.exe", label: "Discord" },
  { exe: "chrome.exe", label: "Google Chrome" },
  { exe: "Telegram.exe", label: "Telegram" },
  { exe: "Spotify.exe", label: "Spotify" },
  { exe: "msedge.exe", label: "Microsoft Edge" },
];

const EXTRA_FRIENDLY_NAMES: Record<string, string> = {
  "obs32.exe": "OBS Studio (32-bit)",
  "streamlabs obs.exe": "Streamlabs Desktop",
  "xsplit.core.exe": "XSplit Broadcaster",
  "nvidia broadcast.exe": "NVIDIA Broadcast",
  "firefox.exe": "Mozilla Firefox",
  "opera.exe": "Opera",
  "brave.exe": "Brave Browser",
  "vlc.exe": "VLC Media Player",
  "steamwebhelper.exe": "Steam Overlay",
  "voicemeeter.exe": "Voicemeeter",
  "voicemeeterpro.exe": "Voicemeeter Banana",
  "voicemeeter8x64.exe": "Voicemeeter Potato",
};

function resolveFriendlyAppInfo(
  exe: string,
  installedApps: InstalledGameInfo[]
): { label: string; iconUrl: string | null } {
  const norm = exe.trim().toLowerCase();
  const match = installedApps.find((a) => a.exe_name.toLowerCase() === norm);
  const presetMatch = COMMON_OFFLOAD_PRESETS.find((p) => p.exe.toLowerCase() === norm);
  const extraLabel = EXTRA_FRIENDLY_NAMES[norm];
  const fallbackStem = exe.replace(/\.exe$/i, "");
  return {
    label: presetMatch?.label ?? extraLabel ?? match?.name ?? fallbackStem,
    iconUrl: match?.icon_data_url ?? null,
  };
}

function keyEventToCombo(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (mods.length === 0) return null;

  const code = e.code;
  let mainKey: string | null = null;
  if (/^Key[A-Z]$/.test(code)) {
    mainKey = code.slice(3);
  } else if (/^Digit[0-9]$/.test(code)) {
    mainKey = code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(code)) {
    mainKey = code;
  } else if (code === "Insert" || code === "Home" || code === "End" || code === "Pause") {
    mainKey = code;
  }
  if (!mainKey) return null;
  return [...mods, mainKey].join("+");
}

function formatRegValue(val: RegistryValueData | null, missingLabel: string): string {
  if (!val) return missingLabel;
  if (val.kind === "Dword")
    return `REG_DWORD = ${val.value} (0x${val.value.toString(16).toUpperCase()})`;
  if (val.kind === "Qword") {
    try {
      const big = BigInt(val.value);
      return `REG_QWORD = ${big.toString(10)} (0x${big.toString(16).toUpperCase()})`;
    } catch {
      return `REG_QWORD = ${String(val.value)}`;
    }
  }
  if (val.kind === "String") return `REG_SZ = "${val.value}"`;
  return `REG_BINARY [${val.value.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ")}]`;
}

export function BackupsLogsPage({
  safety,
  settings,
  appVersion,
  installedApps,
  onRefreshApps,
  autostartStatus,
  updateInfo,
  updateStage,
  installingUpdate,
  snapshots,
  logs,
  onRefresh,
  onUpdateSettings,
  onToggleAutostart,
  onOpenGithub,
  onCheckUpdates,
  onInstallUpdate,
  onExportProfile,
  onImportProfile,
  builtinPresets,
  onApplyBuiltinPreset,
  onExportShareCode,
  onImportShareCode,
  onRevertAll,
  onRestoreSnapshot,
  onClearLogs,
}: BackupsLogsPageProps) {
  const { t } = useLang();
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [report, setReport] = useState<RevertReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedSnap, setExpandedSnap] = useState<string | null>(null);
  const [logFilter, setLogFilter] = useState<LogFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshSpin, setRefreshSpin] = useState(0);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateInstallStatus, setUpdateInstallStatus] = useState<UpdateInstallResult | null>(null);
  const [updateInstallError, setUpdateInstallError] = useState<string | null>(null);
  const autostartEnabled = Boolean(autostartStatus?.enabled);
  const autostartElevated = Boolean(autostartStatus?.elevated_task);
  const [profileStatus, setProfileStatus] = useState<{ tone: "emerald" | "amber" | "red"; text: string } | null>(null);
  const [busyProfile, setBusyProfile] = useState(false);
  const [busyPresetId, setBusyPresetId] = useState<string | null>(null);
  const [busyRevert, setBusyRevert] = useState(false);
  const [busyRestoreSnap, setBusyRestoreSnap] = useState<string | null>(null);
  const [shareCodeInput, setShareCodeInput] = useState("");
  const [appPickerOpen, setAppPickerOpen] = useState(false);
  const [appSearch, setAppSearch] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const pickerButtonRef = useRef<HTMLButtonElement | null>(null);
  const pickerPortalRef = useRef<HTMLDivElement | null>(null);
  const [pickerPos, setPickerPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({
    top: 120,
    left: 240,
    width: 320,
    maxHeight: 320,
  });
  const [recordingHotkey, setRecordingHotkey] = useState(false);

  const exclusions = settings?.offload_exclusions ?? [];

  useEffect(() => {
    if (!recordingHotkey || !settings) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingHotkey(false);
        return;
      }
      const combo = keyEventToCombo(e);
      if (combo) {
        setRecordingHotkey(false);
        void onUpdateSettings({ ...settings, global_hotkey: combo });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingHotkey, settings, onUpdateSettings]);

  const closePickerAndRestoreFocus = useCallback(() => {
    setAppPickerOpen(false);
    pickerButtonRef.current?.focus();
  }, []);

  const updatePickerPos = useCallback(() => {
    const btn = pickerButtonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const width = Math.min(320, Math.max(220, vw - margin * 2));
    const minLeft = vw >= 820 ? Math.min(236, Math.max(margin, vw - width - margin)) : margin;
    const maxLeft = Math.max(minLeft, vw - width - margin);
    const preferredLeft = rect.right - width;
    const left = Math.max(minLeft, Math.min(preferredLeft, maxLeft));

    const maxHeight = Math.max(160, vh - margin * 2);
    const measuredH = pickerPortalRef.current?.offsetHeight ?? 280;
    const popH = Math.min(measuredH, maxHeight);
    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openAbove = spaceBelow < popH && spaceAbove > spaceBelow;
    const rawTop = openAbove ? rect.top - popH - 8 : rect.bottom + 8;
    const top = Math.max(margin, Math.min(rawTop, Math.max(margin, vh - popH - margin)));
    setPickerPos({ top, left, width, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!appPickerOpen) return;
    updatePickerPos();
    const raf = requestAnimationFrame(updatePickerPos);
    return () => cancelAnimationFrame(raf);
  }, [appPickerOpen, appSearch, installedApps.length, updatePickerPos]);

  useEffect(() => {
    if (!appPickerOpen) return;
    if (installedApps.length === 0) {
      void onRefreshApps();
    }
    const unregisterEsc = registerOverlayEscape(closePickerAndRestoreFocus);
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        pickerRef.current?.contains(target) ||
        pickerPortalRef.current?.contains(target)
      ) {
        return;
      }
      setAppPickerOpen(false);
    };
    const onScroll = (e: Event) => {
      if (pickerPortalRef.current && e.target instanceof Node && pickerPortalRef.current.contains(e.target)) {
        return;
      }
      updatePickerPos();
    };
    window.addEventListener("resize", updatePickerPos);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      unregisterEsc();
      window.removeEventListener("resize", updatePickerPos);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [appPickerOpen, installedApps.length, onRefreshApps, closePickerAndRestoreFocus, updatePickerPos]);

  const pickerCandidates = useMemo(() => {
    const q = appSearch.trim().toLowerCase();
    const byLower = new Map<string, { exe: string; label: string; iconUrl: string | null; isRunning: boolean }>();
    for (const preset of COMMON_OFFLOAD_PRESETS) {
      const info = resolveFriendlyAppInfo(preset.exe, installedApps);
      const running = installedApps.some(
        (a) => a.exe_name.toLowerCase() === preset.exe.toLowerCase() && a.is_running
      );
      byLower.set(preset.exe.toLowerCase(), {
        exe: preset.exe,
        label: info.label,
        iconUrl: info.iconUrl,
        isRunning: running,
      });
    }
    for (const app of installedApps) {
      const lower = app.exe_name.toLowerCase();
      if (!byLower.has(lower)) {
        const info = resolveFriendlyAppInfo(app.exe_name, installedApps);
        byLower.set(lower, {
          exe: app.exe_name,
          label: info.label,
          iconUrl: app.icon_data_url,
          isRunning: app.is_running,
        });
      }
    }
    return Array.from(byLower.values())
      .filter((item) => {
        if (!q) return true;
        return item.label.toLowerCase().includes(q) || item.exe.toLowerCase().includes(q);
      })
      .sort((a, b) => Number(b.isRunning) - Number(a.isRunning) || a.label.localeCompare(b.label))
      .slice(0, 40);
  }, [appSearch, installedApps]);

  async function toggleExclusion(exe: string) {
    if (!settings) return;
    const norm = exe.trim();
    if (!norm) return;
    const exists = exclusions.some((x) => x.toLowerCase() === norm.toLowerCase());
    const nextList = exists
      ? exclusions.filter((x) => x.toLowerCase() !== norm.toLowerCase())
      : [...exclusions, norm];
    await onUpdateSettings({ ...settings, offload_exclusions: nextList });
  }

  async function handleAddFallbackExe() {
    const cleaned = appSearch.trim();
    if (!cleaned || !settings) return;
    const withExt = cleaned.toLowerCase().endsWith(".exe") ? cleaned : `${cleaned}.exe`;
    if (!exclusions.some((x) => x.toLowerCase() === withExt.toLowerCase())) {
      await onUpdateSettings({
        ...settings,
        offload_exclusions: [...exclusions, withExt],
      });
    }
    setAppSearch("");
    setAppPickerOpen(false);
  }

  async function handleCheckUpdates() {
    setCheckingUpdates(true);
    setUpdateInstallStatus(null);
    setUpdateInstallError(null);
    try {
      await onCheckUpdates();
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function handleInstallUpdate() {
    if (!updateInfo?.download_url || !updateInfo.asset_name) return;
    setUpdateInstallStatus(null);
    setUpdateInstallError(null);
    try {
      const res = await onInstallUpdate(
        updateInfo.download_url,
        updateInfo.asset_name,
        updateInfo.expected_sha256
      );
      setUpdateInstallStatus(res);
    } catch (err) {
      setUpdateInstallError(String(err));
    }
  }

  async function handleExportJson() {
    setBusyProfile(true);
    setProfileStatus(null);
    try {
      const json = await onExportProfile();
      const dateStr = new Date().toISOString().slice(0, 10);
      const defaultName = `apexcore-profile-${dateStr}.json`;
      const savedPath = await api.saveTextFile(
        t("Export ApexCore Profile", "Экспорт профиля ApexCore"),
        defaultName,
        "JSON Profile",
        "json",
        json
      );
      if (savedPath) {
        setProfileStatus({
          tone: "emerald",
          text: t(`Saved ${savedPath}`, `Сохранено: ${savedPath}`),
        });
      }
    } catch (err) {
      setProfileStatus({ tone: "red", text: String(err) });
    } finally {
      setBusyProfile(false);
    }
  }

  async function handleCopyShareCode() {
    setBusyProfile(true);
    setProfileStatus(null);
    try {
      const code = await onExportShareCode();
      setShareCodeInput(code);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code).catch(() => {});
      }
      setProfileStatus({
        tone: "emerald",
        text: t("Copied APEX1 share code to clipboard", "Код APEX1 скопирован в буфер обмена"),
      });
    } catch (err) {
      setProfileStatus({ tone: "red", text: String(err) });
    } finally {
      setBusyProfile(false);
    }
  }

  async function handleImportShareCodeClick() {
    const trimmed = shareCodeInput.trim();
    if (!trimmed) return;
    setBusyProfile(true);
    setProfileStatus(null);
    try {
      const res = await onImportShareCode(trimmed);
      setProfileStatus({
        tone: res.dry_run ? "amber" : "emerald",
        text: res.message,
      });
      if (!res.dry_run) setShareCodeInput("");
    } catch (err) {
      setProfileStatus({ tone: "red", text: String(err) });
    } finally {
      setBusyProfile(false);
    }
  }

  async function handleApplyPresetClick(presetId: string) {
    if (busyPresetId) return;
    setBusyPresetId(presetId);
    setProfileStatus(null);
    try {
      const res = await onApplyBuiltinPreset(presetId);
      setProfileStatus({
        tone: res.dry_run ? "amber" : "emerald",
        text: res.message,
      });
    } catch (err) {
      setProfileStatus({ tone: "red", text: String(err) });
    } finally {
      setBusyPresetId(null);
    }
  }

  async function handleImportButtonClick() {
    setBusyProfile(true);
    setProfileStatus(null);
    try {
      const picked = await api.pickTextFile(
        t("Import ApexCore Profile", "Импорт профиля ApexCore"),
        "JSON Profile",
        ["json"]
      );
      if (!picked) return;
      const res = await onImportProfile(picked.content);
      setProfileStatus({
        tone: res.dry_run ? "amber" : "emerald",
        text: res.message,
      });
    } catch (err) {
      setProfileStatus({ tone: "red", text: String(err) });
    } finally {
      setBusyProfile(false);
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
    if (busyRevert) return;
    setErrorMsg(null);
    setBusyRevert(true);
    try {
      const rep = await onRevertAll();
      setReport(rep);
      setConfirmRevert(false);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyRevert(false);
    }
  }

  async function handleRestoreSnap(filename: string) {
    if (busyRestoreSnap !== null || busyRevert) return;
    setErrorMsg(null);
    setBusyRestoreSnap(filename);
    try {
      const rep = await onRestoreSnapshot(filename);
      setReport(rep);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyRestoreSnap(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Autopilot & Behavior Settings */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h2 className="apex-card-title text-sm text-zinc-100">
              {t("Behavior & Autopilot", "Поведение и автопилот")}
            </h2>
            <span className="apex-micro-badge text-blue-400">
              {t("AUTOPILOT", "АВТОПИЛОТ")}
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="settings-lang-select" className="text-zinc-400">
              {t("Interface Language:", "Язык интерфейса:")}
            </label>
            <select
              id="settings-lang-select"
              value={settings?.language ?? "auto"}
              onChange={(e) =>
                settings && onUpdateSettings({ ...settings, language: e.target.value })
              }
              className="rounded-lg border border-zinc-700 bg-[#090A0D] px-2.5 py-1 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none"
            >
              <option value="auto">{t("Auto (Windows UI)", "Авто (язык Windows)")}</option>
              <option value="en">English</option>
              <option value="ru">Русский</option>
            </select>
          </div>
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
                {t("Autopilot Mode", "Автоматический режим")}
              </span>
              <ToggleSwitch
                checked={Boolean(settings?.auto_boost_enabled)}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, auto_boost_enabled: next })
                }
                accent="blue"
                ariaLabel={t("Autopilot Mode", "Автоматический режим")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "Auto-engages Boost when a watched game launches and restores everything on exit.",
                "Авто-включение Boost при запуске игры и полный откат при выходе."
              )}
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
                {t("Silent Mode", "Тихий режим")}
              </span>
              <ToggleSwitch
                checked={Boolean(settings?.silent_mode)}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, silent_mode: next })
                }
                accent="blue"
                ariaLabel={t("Silent Mode", "Тихий режим")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "Suppresses popup toast notifications and sound alerts while running.",
                "Без всплывающих тостов и звуковых сигналов во время работы."
              )}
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
                {t("Minimize to Tray", "Сворачивать в трей")}
              </span>
              <ToggleSwitch
                checked={settings?.minimize_to_tray ?? true}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, minimize_to_tray: next })
                }
                accent="blue"
                ariaLabel={t("Minimize to Tray on close", "Сворачивать в трей при закрытии")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "Closing (×) keeps ApexCore in the tray holding Boost. Quit via tray menu.",
                "При закрытии окна (×) программа остаётся в трее и удерживает Boost. Выход — через трей."
              )}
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
                {t("Windows Autostart", "Автозапуск Windows")}
              </span>
              <ToggleSwitch
                checked={autostartEnabled}
                onChange={(next) => void onToggleAutostart(next)}
                accent="emerald"
                ariaLabel={t("Start with Windows", "Автозапуск с Windows")}
              />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {autostartEnabled && (
                <span
                  className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold border ${
                    autostartElevated
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {autostartElevated
                    ? t("Admin · Task Scheduler", "Админ · Планировщик")
                    : t("Standard (No Admin)", "Без прав Админа")}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] text-zinc-400">
              {t(
                "Starts ApexCore minimized to tray with Administrator rights (Task Scheduler, no UAC prompt).",
                "Запускает ApexCore в трей сразу с правами Админа при входе в Windows (Планировщик, без UAC)."
              )}
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                smart_game_detect: !settings.smart_game_detect,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.smart_game_detect ?? true
                ? "border-blue-500/45 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Gamepad2 className="h-4 w-4 text-blue-400" />
                {t("Auto Game Detect", "Авто-детект игр")}
              </span>
              <ToggleSwitch
                checked={settings?.smart_game_detect ?? true}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, smart_game_detect: next })
                }
                accent="blue"
                ariaLabel={t("Auto Game Detect", "Авто-детект любых игр")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "Automatically detects popular & fullscreen games and applies Pure Physical + High Priority with zero setup.",
                "Сам находит популярные и полноэкранные игры и даёт Pure Physical + High Priority без ручного списка."
              )}
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                smart_background_offload: !settings.smart_background_offload,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.smart_background_offload ?? true
                ? "border-blue-500/45 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Layers className="h-4 w-4 text-blue-400" />
                {t("Background Offload", "Разгрузка фона")}
              </span>
              <ToggleSwitch
                checked={settings?.smart_background_offload ?? true}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, smart_background_offload: next })
                }
                accent="blue"
                ariaLabel={t("Background Offload", "Автоматическая разгрузка фона")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "Moves browsers, Discord, Telegram, and OBS onto tail threads while Boost is active.",
                "Во время Boost уводит браузеры, Discord, Telegram и OBS на хвостовые потоки CPU."
              )}
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                power_plan_boost: !settings.power_plan_boost,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.power_plan_boost ?? true
                ? "border-blue-500/45 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Zap className="h-4 w-4 text-blue-400" />
                {t("High Perf Power", "Питание High Perf")}
              </span>
              <ToggleSwitch
                checked={settings?.power_plan_boost ?? true}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, power_plan_boost: next })
                }
                accent="blue"
                ariaLabel={t("High Perf Power Plan", "Схема электропитания Boost")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "In Desktop profile, engages High/Ultimate Performance plan and restores yours after exit.",
                "В профиле «ПК» включает высокую/максимальную схему питания и возвращает обратно после игры."
              )}
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                global_hotkey_enabled: !settings.global_hotkey_enabled,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.global_hotkey_enabled ?? true
                ? "border-blue-500/45 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Keyboard className="h-4 w-4 text-blue-400" />
                {t("Global Hotkey", "Глобальный хоткей")}
              </span>
              <ToggleSwitch
                checked={settings?.global_hotkey_enabled ?? true}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, global_hotkey_enabled: next })
                }
                accent="blue"
                ariaLabel={t("Global Hotkey", "Глобальный хоткей")}
              />
            </div>
            <div
              data-apex-recording-hotkey={recordingHotkey ? "true" : undefined}
              className="mt-2 flex items-center gap-1.5"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setRecordingHotkey((prev) => !prev)}
                className={`flex-1 rounded-md border px-2 py-1 text-[11px] font-mono text-left transition-colors ${
                  recordingHotkey
                    ? "border-amber-400 bg-amber-500/15 text-amber-200 animate-pulse"
                    : "border-white/10 bg-[#090A0D] text-zinc-200 hover:border-blue-500/45"
                }`}
              >
                {recordingHotkey
                  ? t("Press keys (Esc cancel)...", "Нажмите клавиши (Esc — отмена)...")
                  : settings?.global_hotkey || "Ctrl+Shift+B"}
              </button>
              <button
                type="button"
                onClick={() => setRecordingHotkey((prev) => !prev)}
                className="rounded-md border border-blue-500/40 bg-blue-500/15 px-2 py-1 text-[11px] font-medium text-blue-200 hover:bg-blue-500/25"
              >
                {recordingHotkey ? t("Cancel", "Отмена") : t("Change", "Изм.")}
              </button>
              {(settings?.global_hotkey ?? "Ctrl+Shift+B") !== "Ctrl+Shift+B" && (
                <button
                  type="button"
                  title={t("Reset to Ctrl+Shift+B", "Сбросить на Ctrl+Shift+B")}
                  onClick={() =>
                    settings && onUpdateSettings({ ...settings, global_hotkey: "Ctrl+Shift+B" })
                  }
                  className="rounded-md border border-white/10 bg-[#090A0D] p-1 text-zinc-400 hover:text-zinc-100"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
              )}
            </div>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                streamer_mode: !settings.streamer_mode,
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.streamer_mode
                ? "border-emerald-500/45 bg-emerald-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Radio className="h-4 w-4 text-emerald-400" />
                {t("Streamer Mode", "Режим стримера")}
              </span>
              <ToggleSwitch
                checked={Boolean(settings?.streamer_mode)}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, streamer_mode: next })
                }
                accent="emerald"
                ariaLabel={t("Streamer Mode", "Режим стримера")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "Auto-protects OBS Studio, Streamlabs, NVIDIA Broadcast, Discord & Voicemeeter from CPU offload.",
                "Автоматически защищает OBS, Streamlabs, NVIDIA Broadcast, Discord и Voicemeeter от урезания CPU."
              )}
            </p>
          </motion.div>

          <motion.div
            whileHover={{ y: -2 }}
            transition={APEX_SPRING}
            onClick={() =>
              settings &&
              onUpdateSettings({
                ...settings,
                auto_battery_saver: !(settings.auto_battery_saver ?? true),
              })
            }
            className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
              settings?.auto_battery_saver ?? true
                ? "border-amber-500/45 bg-amber-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <BatteryCharging className="h-4 w-4 text-amber-400" />
                {t("Battery Auto-Saver", "Авто-экономия батареи")}
              </span>
              <ToggleSwitch
                checked={settings?.auto_battery_saver ?? true}
                onChange={(next) =>
                  settings && onUpdateSettings({ ...settings, auto_battery_saver: next })
                }
                accent="amber"
                ariaLabel={t("Battery Auto-Saver", "Авто-экономия батареи")}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {t(
                "Auto-clamps timer to 1.0 ms and restores OS power plan when a laptop unplugs from AC.",
                "При работе от батареи автоматически ставит 1.0 мс и возвращает штатную схему питания."
              )}
            </p>
          </motion.div>
        </div>
      </div>

      {/* Background Offload Exclusions Card */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="apex-card-title text-sm text-zinc-100 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                {t("Background Offload Exclusions", "Защищённые от разгрузки приложения")}
              </h2>
              {settings?.streamer_mode && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <Radio className="h-2.5 w-2.5" />
                  {t("Streamer Auto-Protect ON", "Автозащита стрима ВКЛ")}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              {t(
                "Pick apps from your PC below — protected programs keep full CPU access during Boost.",
                "Выберите программы с вашего ПК — защищённые приложения сохраняют полный доступ к CPU во время Boost."
              )}
            </p>
          </div>

          <div ref={pickerRef} className="relative">
            <button
              ref={pickerButtonRef}
              type="button"
              aria-expanded={appPickerOpen}
              aria-haspopup="dialog"
              onClick={() => setAppPickerOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-500/25"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("Choose App", "Выбрать программу")}</span>
            </button>

            {appPickerOpen &&
              typeof document !== "undefined" &&
              createPortal(
                <div
                  ref={pickerPortalRef}
                  role="dialog"
                  aria-label={t("Choose app to protect", "Выберите приложение для защиты")}
                  style={{
                    position: "fixed",
                    top: `${pickerPos.top}px`,
                    left: `${pickerPos.left}px`,
                    width: `${pickerPos.width}px`,
                    maxHeight: `${pickerPos.maxHeight}px`,
                  }}
                  className="flex flex-col rounded-xl border border-white/15 bg-[#0e1015] shadow-2xl shadow-black/80 z-[90] p-2.5 space-y-2 overflow-hidden overscroll-contain"
                >
                  <div className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-[#090A0D] px-2.5 py-1.5 shrink-0">
                    <Search className="h-3.5 w-3.5 text-zinc-500 shrink-0" aria-hidden="true" />
                    <input
                      type="text"
                      autoFocus
                      aria-label={t("Search running or installed apps", "Поиск по названию программы")}
                      value={appSearch}
                      onChange={(e) => setAppSearch(e.target.value)}
                      placeholder={t("Search running or installed apps...", "Поиск по названию программы...")}
                      className="w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                    />
                    {appSearch && (
                      <button
                        type="button"
                        aria-label={t("Clear app search", "Очистить поиск")}
                        onClick={() => setAppSearch("")}
                        className="text-zinc-500 hover:text-zinc-200"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  <div className="max-h-60 overflow-y-auto overscroll-contain space-y-1 pr-0.5">
                    {pickerCandidates.map((item) => {
                      const active = exclusions.some(
                        (x) => x.toLowerCase() === item.exe.toLowerCase()
                      );
                      return (
                        <button
                          key={item.exe}
                          type="button"
                          onClick={() => void toggleExclusion(item.exe)}
                          className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                            active
                              ? "bg-emerald-500/15 text-emerald-100"
                              : "hover:bg-white/[0.06] text-zinc-200"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {item.iconUrl ? (
                              <img
                                src={item.iconUrl}
                                alt=""
                                className="h-5 w-5 rounded shrink-0 object-contain"
                              />
                            ) : (
                              <AppWindow className="h-5 w-5 text-zinc-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-xs font-medium truncate">
                                <span className="truncate">{item.label}</span>
                                {item.isRunning && (
                                  <span
                                    title={t("Running now", "Запущено")}
                                    className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0"
                                  />
                                )}
                              </div>
                              <div className="text-[10px] font-mono text-zinc-500 truncate">
                                {item.exe}
                              </div>
                            </div>
                          </div>
                          {active && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                        </button>
                      );
                    })}

                    {appSearch.trim().length > 0 &&
                      !pickerCandidates.some(
                        (c) =>
                          c.exe.toLowerCase() ===
                          (appSearch.trim().toLowerCase().endsWith(".exe")
                            ? appSearch.trim().toLowerCase()
                            : `${appSearch.trim().toLowerCase()}.exe`)
                      ) && (
                        <button
                          type="button"
                          onClick={() => void handleAddFallbackExe()}
                          className="w-full flex items-center gap-2 rounded-lg border border-dashed border-blue-500/40 bg-blue-500/10 px-2.5 py-2 text-xs text-blue-200 hover:bg-blue-500/20"
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">
                            {t(`Protect custom: ${appSearch.trim()}`, `Добавить вручную: ${appSearch.trim()}`)}
                          </span>
                        </button>
                      )}
                  </div>
                </div>,
                document.body
              )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {COMMON_OFFLOAD_PRESETS.map((preset) => {
            const active = exclusions.some((x) => x.toLowerCase() === preset.exe.toLowerCase());
            const info = resolveFriendlyAppInfo(preset.exe, installedApps);
            return (
              <button
                key={preset.exe}
                type="button"
                title={preset.exe}
                onClick={() => void toggleExclusion(preset.exe)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-100"
                    : "border-white/10 bg-[#0b0c10] text-zinc-400 hover:text-zinc-200 hover:border-white/20"
                }`}
              >
                {info.iconUrl ? (
                  <img src={info.iconUrl} alt="" className="h-4 w-4 rounded-sm object-contain" />
                ) : (
                  <AppWindow className="h-3.5 w-3.5 opacity-70" />
                )}
                <span>{info.label}</span>
                {active && <X className="h-3 w-3 text-emerald-300" />}
              </button>
            );
          })}

          {exclusions
            .filter(
              (custom) =>
                !COMMON_OFFLOAD_PRESETS.some((p) => p.exe.toLowerCase() === custom.toLowerCase())
            )
            .map((custom) => {
              const info = resolveFriendlyAppInfo(custom, installedApps);
              return (
                <button
                  key={custom}
                  type="button"
                  title={custom}
                  onClick={() => void toggleExclusion(custom)}
                  className="max-w-full min-w-0 inline-flex items-center gap-1.5 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-100"
                >
                  {info.iconUrl ? (
                    <img src={info.iconUrl} alt="" className="h-4 w-4 rounded-sm object-contain shrink-0" />
                  ) : (
                    <AppWindow className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                  )}
                  <span className="truncate">{info.label}</span>
                  <X className="h-3 w-3 text-emerald-300 shrink-0" />
                </button>
              );
            })}
        </div>
      </div>

      {/* Built-in Quick Presets Grid */}
      {builtinPresets.length > 0 && (
        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-400" />
            <h2 className="apex-card-title text-sm text-zinc-100">
              {t("Built-in Optimization Presets", "Готовые пресеты оптимизации")}
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {builtinPresets.map((preset) => {
              const isActive =
                settings != null &&
                ((preset.id === "competitive_fps" &&
                  settings.boost_profile === "esports" &&
                  settings.smart_game_detect &&
                  settings.smart_background_offload &&
                  settings.power_plan_boost &&
                  !settings.streamer_mode &&
                  !settings.auto_boost_enabled) ||
                  (preset.id === "streaming_pc" &&
                    settings.boost_profile === "esports" &&
                    settings.smart_game_detect &&
                    settings.smart_background_offload &&
                    settings.power_plan_boost &&
                    settings.streamer_mode &&
                    !settings.auto_boost_enabled) ||
                  (preset.id === "dual_ccd_x3d" &&
                    settings.boost_profile === "esports" &&
                    settings.smart_game_detect &&
                    settings.smart_background_offload &&
                    settings.power_plan_boost &&
                    !settings.streamer_mode &&
                    settings.auto_boost_enabled) ||
                  (preset.id === "silent_laptop" &&
                    settings.boost_profile === "laptop" &&
                    !settings.power_plan_boost &&
                    !settings.smart_background_offload &&
                    !settings.streamer_mode &&
                    !settings.auto_boost_enabled));
              return (
              <div
                key={preset.id}
                className={`rounded-xl border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                  isActive
                    ? "border-emerald-500/45 bg-emerald-500/[0.06]"
                    : "border-white/[0.08] bg-[#0b0c10]"
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-100 truncate">
                      {t(preset.name_en, preset.name_ru)}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {isActive && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[9.5px] font-mono text-emerald-300">
                          {t("Active", "Активен")}
                        </span>
                      )}
                      <span className="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 text-[9.5px] font-mono text-blue-300">
                        {preset.badge}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    {t(preset.desc_en, preset.desc_ru)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyPresetId !== null}
                  onClick={() => void handleApplyPresetClick(preset.id)}
                  className={`w-full rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
                    isActive
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                      : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
                  }`}
                >
                  {busyPresetId === preset.id
                    ? t("Applying...", "Применение...")
                    : isActive
                      ? t("Re-apply Preset", "Применить снова")
                      : t("Apply Preset", "Применить пресет")}
                </button>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Profile Export / Import Card */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              <FileJson className="h-4 w-4 text-blue-400" />
              <h2 className="apex-card-title text-sm text-zinc-100">
                {t("Profile Export / Import (JSON)", "Экспорт и импорт профиля (JSON)")}
              </h2>
            </div>
            <p className="text-xs text-zinc-400">
              {t(
                "Portable backup of Settings, Watchdog Rules, Auto-Purge thresholds & Exclusions.",
                "Портативная копия настроек, правил Watchdog, порогов Auto-Purge и исключений."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              disabled={busyProfile}
              onClick={() => void handleExportJson()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3.5 py-2 text-xs font-medium text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t("Export JSON", "Экспорт JSON")}</span>
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              disabled={busyProfile}
              onClick={() => void handleImportButtonClick()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#0b0c10] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-blue-500/45 hover:text-white disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{t("Import JSON", "Импорт JSON")}</span>
            </motion.button>
          </div>
        </div>

        {/* Share Code (APEX1:...) Row */}
        <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center gap-2">
          <label htmlFor="settings-share-code" className="inline-flex items-center gap-1.5 text-xs text-zinc-400 shrink-0">
            <Share2 className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
            <span>{t("Share Code:", "Код профиля:")}</span>
          </label>
          <input
            id="settings-share-code"
            type="text"
            value={shareCodeInput}
            onChange={(e) => setShareCodeInput(e.target.value)}
            placeholder="APEX1:..."
            className="flex-1 min-w-[200px] rounded-lg border border-zinc-700 bg-[#090A0D] px-2.5 py-1.5 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={busyProfile}
            onClick={() => void handleCopyShareCode()}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>{t("Copy Code", "Скопировать код")}</span>
          </button>
          <button
            type="button"
            disabled={busyProfile || !shareCodeInput.trim()}
            onClick={() => void handleImportShareCodeClick()}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#0b0c10] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-indigo-500/45 disabled:opacity-40"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{t("Import Code", "Импорт кода")}</span>
          </button>
        </div>

        <AnimatePresence>
          {profileStatus && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className={`rounded-lg border px-3 py-2 text-xs font-mono flex items-center justify-between gap-2 ${
                profileStatus.tone === "emerald"
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                  : profileStatus.tone === "amber"
                    ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                    : "border-red-500/35 bg-red-500/10 text-red-200"
              }`}
            >
              <span>{profileStatus.text}</span>
              <button
                type="button"
                onClick={() => setProfileStatus(null)}
                className="text-[11px] underline shrink-0"
              >
                {t("Hide", "Скрыть")}
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* About, GitHub & Releases Card */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <GitHubIcon className="h-4 w-4 text-zinc-200" />
              <h2 className="apex-card-title text-sm text-zinc-100">
                {t("About & Auto-Updates", "О программе и автообновления")}
              </h2>
              <span className="apex-micro-badge px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
                v{appVersion}
              </span>
              {updateInfo?.install_kind && (
                <span className="apex-micro-badge px-2 py-0.5 rounded bg-white/[0.06] text-zinc-300 border border-white/10">
                  {updateInfo.install_kind === "nsis"
                    ? "NSIS"
                    : t("PORTABLE", "ПОРТАТИВНАЯ")}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              ApexCore by <span className="font-mono text-zinc-200">perlyer</span> · Open-Source MIT ·{" "}
              {t("Zero Kernel Drivers (User-Mode)", "Без драйверов ядра (Zero Ring-0)")}
            </p>

            <AnimatePresence>
              {updateInfo && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  className="space-y-1.5 pt-1 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`font-mono ${
                        updateInfo.update_available ? "text-emerald-300" : "text-zinc-300"
                      }`}
                    >
                      {updateInfo.message}
                    </span>
                    {updateInfo.checked_at && (
                      <span className="text-[11px] font-mono text-zinc-500">
                        ({t("checked at", "проверено в")} {updateInfo.checked_at})
                      </span>
                    )}
                    {updateInfo.update_available && (
                      <>
                        {updateInfo.release_notes && (
                          <button
                            type="button"
                            onClick={() => setShowNotes((v) => !v)}
                            className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#0b0c10] px-2 py-0.5 text-[11px] font-medium text-zinc-200 hover:border-blue-500/45"
                          >
                            <span>
                              {showNotes
                                ? t("Hide notes", "Скрыть описание")
                                : t("What's new", "Что нового")}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void onOpenGithub(updateInfo.release_url)}
                          className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#0b0c10] px-2 py-0.5 text-[11px] font-medium text-zinc-200 hover:border-blue-500/45"
                        >
                          <ArrowUpRight className="h-3 w-3" />
                          {t("Release Notes", "Страница релиза")}
                        </button>
                      </>
                    )}
                  </div>
                  {showNotes && updateInfo.release_notes && (
                    <div className="max-h-40 overflow-y-auto rounded-lg border border-white/10 bg-[#090A0D] p-3 text-[11px] text-zinc-300 whitespace-pre-wrap leading-relaxed">
                      {updateInfo.release_notes}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {updateStage && updateStage.stage !== "up_to_date" && updateStage.stage !== "available" && (
              <div
                className={`mt-1 rounded-md border px-2.5 py-1.5 font-mono text-[11px] space-y-1.5 max-w-md ${
                  updateStage.stage === "error"
                    ? "border-red-500/40 bg-red-500/10 text-red-200"
                    : updateStage.stage === "deferred_in_game"
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                      : "border-blue-500/35 bg-blue-500/10 text-blue-200"
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <span>{updateStage.message}</span>
                  {typeof updateStage.progress_pct === "number" && (
                    <span className="tabular-nums font-semibold">
                      {Math.round(updateStage.progress_pct)}%
                    </span>
                  )}
                </div>
                {typeof updateStage.progress_pct === "number" &&
                  updateStage.stage === "downloading" && (
                    <div className="h-1.5 w-full rounded-full bg-black/40 overflow-hidden">
                      <div
                        className="h-full bg-blue-400 transition-all duration-150"
                        style={{
                          width: `${Math.max(0, Math.min(100, updateStage.progress_pct))}%`,
                        }}
                      />
                    </div>
                  )}
              </div>
            )}

            {updateInstallStatus && (
              <div
                className={`mt-1 rounded-md border px-2.5 py-1.5 font-mono text-[11px] ${
                  updateInstallStatus.dry_run
                    ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                    : "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                }`}
              >
                {updateInstallStatus.verified_sha256 ? "SHA-256 ✓ · " : ""}
                {updateInstallStatus.message}
              </div>
            )}

            {updateInstallError && (
              <div className="mt-1 rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 font-mono text-[11px] text-red-200">
                {updateInstallError}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {updateInfo?.update_available && updateInfo.download_url && updateInfo.asset_name && (
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96 }}
                onClick={() => void handleInstallUpdate()}
                disabled={installingUpdate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
              >
                <Download className={`h-3.5 w-3.5 ${installingUpdate ? "animate-bounce" : ""}`} />
                <span>
                  {installingUpdate
                    ? t("Updating & Restarting...", "Обновление и перезапуск...")
                    : t(
                        `Update & Restart (SHA-256)${updateInfo.asset_size_bytes ? ` · ${(updateInfo.asset_size_bytes / (1024 * 1024)).toFixed(1)} MiB` : ""}`,
                        `Обновить и перезапустить (SHA-256)${updateInfo.asset_size_bytes ? ` · ${(updateInfo.asset_size_bytes / (1024 * 1024)).toFixed(1)} МиБ` : ""}`
                      )}
                </span>
              </motion.button>
            )}

            <motion.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => void handleCheckUpdates()}
              disabled={checkingUpdates || installingUpdate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3.5 py-2 text-xs font-medium text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdates ? "animate-spin" : ""}`} />
              <span>
                {checkingUpdates
                  ? t("Checking...", "Проверка...")
                  : t("Check for Updates", "Проверить обновления")}
              </span>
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

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-white/[0.06]">
          <div
            onClick={() =>
              settings &&
              void onUpdateSettings({
                ...settings,
                auto_check_updates: !(settings.auto_check_updates ?? true),
              })
            }
            className={`cursor-pointer rounded-xl border p-3 text-left transition-colors ${
              settings?.auto_check_updates ?? true
                ? "border-blue-500/40 bg-blue-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-100">
                {t("Auto-Check Updates", "Автопроверка обновлений")}
              </span>
              <ToggleSwitch
                checked={settings?.auto_check_updates ?? true}
                onChange={(next) =>
                  settings && void onUpdateSettings({ ...settings, auto_check_updates: next })
                }
                accent="blue"
                ariaLabel={t("Auto-Check Updates", "Автопроверка обновлений")}
              />
            </div>
            <p className="mt-1 text-[11px] text-zinc-400">
              {t(
                "Automatically checks GitHub Releases on startup and every 6 hours.",
                "Автоматически проверяет новые релизы на GitHub при старте и каждые 6 часов."
              )}
            </p>
          </div>

          <div
            onClick={() =>
              settings &&
              void onUpdateSettings({
                ...settings,
                auto_install_updates: !(settings.auto_install_updates ?? true),
              })
            }
            className={`cursor-pointer rounded-xl border p-3 text-left transition-colors ${
              settings?.auto_install_updates ?? true
                ? "border-emerald-500/40 bg-emerald-500/10"
                : "border-white/[0.08] bg-[#0b0c10] hover:border-white/[0.16]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-100">
                {t("Full Auto-Update (SHA-256)", "Полное автообновление (SHA-256)")}
              </span>
              <ToggleSwitch
                checked={settings?.auto_install_updates ?? true}
                onChange={(next) =>
                  settings && void onUpdateSettings({ ...settings, auto_install_updates: next })
                }
                accent="emerald"
                ariaLabel={t("Full Auto-Update", "Полное автообновление")}
              />
            </div>
            <p className="mt-1 text-[11px] text-zinc-400">
              {t(
                "Silently downloads, verifies SHA-256, installs & restarts outside active games.",
                "Тихо скачивает, сверяет SHA-256, ставит и перезапускает вне запущенных игр."
              )}
            </p>
          </div>
        </div>
      </div>

      {/* 1-Click Revert & Safety Vault Header */}
      <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-amber-400" />
            <h2 className="apex-card-title text-sm text-zinc-100">
              {t(
                "Windows Registry Backups & Rollback",
                "Резервные копии и откат реестра Windows"
              )}
            </h2>
            <TechInfoTooltip
              spec={{
                title: "Safety Vault Auto-Backup & Baseline Revert",
                mechanism: t(
                  "Saves the exact original value to baseline.json and snapshot_*.json before the first write to any registry key.",
                  "Перед первой записью любого ключа реестра оригинальное значение сохраняется в baseline.json и snapshot_*.json."
                ),
                apiOrKey:
                  "advapi32!RegQueryValueExW -> baseline.json -> RegSetValueExW / RegDeleteValueW",
                safetyNote: t(
                  "Honors Dry-Run mode for safe simulation preview.",
                  "Учитывает Dry-Run для безопасного предпросмотра."
                ),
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
            {t("Baseline keys:", "Ключей в эталоне:")}{" "}
            <span className="font-mono text-zinc-100">{safety?.baseline_entry_count ?? 0}</span> ·{" "}
            {t("Power baseline:", "Эталон питания:")}{" "}
            <span className="font-mono text-zinc-100">{safety?.power_baseline_count ?? 0}</span> ·{" "}
            {t("Snapshots:", "Снапшотов:")}{" "}
            <span className="font-mono text-zinc-100">{snapshots.length}</span>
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
            <span>{t("Refresh", "Обновить")}</span>
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => setConfirmRevert(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/45 bg-red-500/15 px-4 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/25"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{t("Restore All Defaults", "Сбросить всё по умолчанию")}</span>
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
                {safety?.dry_run
                  ? t("DRY-RUN SIMULATION", "DRY-RUN СИМУЛЯЦИЯ")
                  : t("REVERT CONFIRMATION", "ПОДТВЕРЖДЕНИЕ ОТКАТА")}
              </div>
              <h3 className="apex-card-title text-base text-zinc-100 mt-1">
                {safety?.dry_run
                  ? t("Simulate full rollback?", "Симулировать полный откат?")
                  : t("Restore all Windows registry keys?", "Вернуть все ключи Windows?")}
              </h3>
              <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                {safety?.dry_run
                  ? t(
                      "In Dry-Run mode the Windows Registry stays untouched — only the baseline.json recovery chain will be verified.",
                      "В режиме Dry-Run реестр Windows не изменится — будет проверена цепочка восстановления из baseline.json."
                    )
                  : t(
                      "All modified registry entries and system timer settings will be restored from the Safety Vault baseline.",
                      "Все изменённые параметры реестра и системного таймера будут возвращены к исходному эталону из Safety Vault."
                    )}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => setConfirmRevert(false)}
              className="rounded-lg border border-white/15 px-3.5 py-1.5 text-xs text-zinc-300 hover:text-white"
            >
              {t("Cancel", "Отмена")}
            </button>
            <motion.button
              type="button"
              disabled={busyRevert}
              whileTap={{ scale: 0.96 }}
              onClick={() => void handleRevertAll()}
              className="rounded-lg bg-red-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-400 shadow-[0_0_20px_rgba(239,68,68,0.28)] disabled:opacity-50"
            >
              {busyRevert
                ? t("Restoring...", "Откат...")
                : safety?.dry_run
                  ? t("Simulate", "Симулировать")
                  : t("Confirm Restore", "Подтвердить откат")}
            </motion.button>
          </div>
        </div>
      </AnimatedModal>

      <AnimatedBanner show={Boolean(errorMsg)} tone="red" className="flex items-center justify-between gap-3">
        <span className="min-w-0 break-words">{errorMsg}</span>
        <button
          type="button"
          onClick={() => setErrorMsg(null)}
          className="text-rose-200 hover:text-white underline text-[11px] shrink-0"
        >
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      <AnimatedBanner show={Boolean(report)} tone="emerald" className="p-4 space-y-2">
        {report && (
          <>
            <div className="flex items-center justify-between">
              <span className="font-semibold text-emerald-300">
                {report.dry_run
                  ? t("[Dry-Run] Rollback Simulation", "[Dry-Run] Симуляция отката")
                  : t("Rollback Completed", "Откат выполнен")}{" "}
                — {t("entries:", "записей:")} {report.processed_entries} ({t("Restored:", "Восстановлено:")}{" "}
                {report.restored_count}, {t("Deleted:", "Удалено:")} {report.deleted_count},{" "}
                {t("Failed:", "Ошибок:")} {report.failed_count})
              </span>
              <button
                type="button"
                onClick={() => setReport(null)}
                className="text-emerald-300 underline"
              >
                {t("Hide", "Скрыть")}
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
        <h3 className="apex-card-title text-sm text-zinc-100">
          {t("Registry JSON Snapshots", "JSON-снапшоты реестра")}
        </h3>

        {snapshots.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/10 p-5 text-center text-xs text-zinc-500">
            {t(
              "No live registry modifications recorded yet (Dry-Run does not create snapshots).",
              "Живых изменений реестра ещё не было (в Dry-Run снапшоты не создаются)."
            )}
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
                      className="flex flex-1 items-center gap-2 text-left min-w-0"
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
                      <span className="text-[11px] text-zinc-500 shrink-0">
                        ({snap.entries.length} · {snap.created_at})
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={busyRestoreSnap !== null || busyRevert}
                      onClick={() => void handleRestoreSnap(snap.filename)}
                      className="shrink-0 rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
                    >
                      {busyRestoreSnap === snap.filename
                        ? t("Restoring...", "Откат...")
                        : t("Restore", "Восстановить")}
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
                              <div className="text-zinc-300 break-all">
                                {entry.hive}\{entry.subkey}\{entry.value_name}
                              </div>
                              <div className="text-amber-300 break-all">
                                {t("Before:", "Было:")}{" "}
                                {entry.existed
                                  ? formatRegValue(entry.original_value, t("<missing>", "<не было>"))
                                  : t("<missing>", "<не было>")}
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
          <h3 className="apex-card-title text-sm text-zinc-100">
            {t("API & Registry Audit Log", "Аудит-лог API и реестра")}
          </h3>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-lg border border-white/[0.08] bg-[#090A0D] p-0.5 text-[11px]">
              {(
                [
                  { id: "all", label: t("All", "Все") },
                  { id: "dry_run", label: "Dry-Run" },
                  { id: "live", label: "Live" },
                  { id: "errors", label: t("Errors", "Ошибки") },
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
              <Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2.5 top-2" aria-hidden="true" />
              <input
                type="text"
                aria-label={t("Filter audit logs", "Фильтр журнала аудита")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("Filter API...", "Фильтр API...")}
                className="rounded-lg border border-white/10 bg-[#090A0D] pl-8 pr-3 py-1 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={onClearLogs}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0b0c10] px-2.5 py-1 text-xs text-zinc-300 hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" />
              <span>{t("Clear", "Очистить")}</span>
            </button>
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto rounded-lg border border-white/[0.08] bg-[#090A0D] divide-y divide-white/[0.05] font-mono text-[11px]">
          {filteredLogs.length === 0 ? (
            <div className="p-6 text-center text-zinc-500 font-sans text-xs">
              {t("No log entries match this filter.", "Нет записей по фильтру.")}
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
