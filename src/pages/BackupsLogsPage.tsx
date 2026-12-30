import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  AppWindow,
  ArrowUpRight,
  BatteryCharging,
  BellOff,
  Blend,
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
  Monitor,
  Moon,
  Plus,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Sparkles,
  Sun,
  TerminalSquare,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import { GitHubIcon } from "../components/BrandMark";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import {
  APEX_EASE,
  AnimatedBanner,
  AnimatedModal,
  ToggleSwitch,
  registerOverlayEscape,
} from "../components/UiMotion";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  StatusDot,
  Tabs,
} from "../components/ui";
import { useLang } from "../lib/i18n";
import { useTheme, type SurfaceMaterial, type ThemeMode } from "../lib/theme";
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

type SettingsSubTab = "general" | "presets" | "rollback" | "audit";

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
  const { mode: themeMode, material, setMode: setThemeMode, setMaterial } = useTheme();
  const [subTab, setSubTab] = useState<SettingsSubTab>("general");
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [report, setReport] = useState<RevertReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedSnap, setExpandedSnap] = useState<string | null>(null);
  const [logFilter, setLogFilter] = useState<LogFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateInstallStatus, setUpdateInstallStatus] = useState<UpdateInstallResult | null>(null);
  const [updateInstallError, setUpdateInstallError] = useState<string | null>(null);
  const autostartEnabled = Boolean(autostartStatus?.enabled);
  const autostartElevated = Boolean(autostartStatus?.elevated_task);
  const [profileStatus, setProfileStatus] = useState<{
    tone: "emerald" | "amber" | "red";
    text: string;
  } | null>(null);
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
  }>({ top: 120, left: 240, width: 320, maxHeight: 320 });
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
    const minLeft = vw >= 820 ? Math.min(224, Math.max(margin, vw - width - margin)) : margin;
    const maxLeft = Math.max(minLeft, vw - width - margin);
    const preferredLeft = rect.right - width;
    const left = Math.max(minLeft, Math.min(preferredLeft, maxLeft));

    const maxHeight = Math.max(160, vh - margin * 2);
    const measuredH = pickerPortalRef.current?.offsetHeight ?? 280;
    const popH = Math.min(measuredH, maxHeight);
    const spaceBelow = vh - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openAbove = spaceBelow < popH && spaceAbove > spaceBelow;
    const rawTop = openAbove ? rect.top - popH - 6 : rect.bottom + 6;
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
      if (pickerRef.current?.contains(target) || pickerPortalRef.current?.contains(target)) {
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
    const byLower = new Map<
      string,
      { exe: string; label: string; iconUrl: string | null; isRunning: boolean }
    >();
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

  const behaviorItems = [
    {
      key: "auto_boost",
      icon: Bot,
      title: t("Autopilot Mode", "Автоматический режим"),
      desc: t(
        "Auto-engages Boost when a watched game launches and restores everything on exit.",
        "Авто-включение Boost при запуске игры и полный откат при выходе."
      ),
      checked: Boolean(settings?.auto_boost_enabled),
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, auto_boost_enabled: next }),
    },
    {
      key: "silent",
      icon: BellOff,
      title: t("Silent Mode", "Тихий режим"),
      desc: t(
        "Suppresses popup toast notifications and sound alerts while running.",
        "Без всплывающих уведомлений и звуковых сигналов во время работы."
      ),
      checked: Boolean(settings?.silent_mode),
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, silent_mode: next }),
    },
    {
      key: "tray",
      icon: Minimize2,
      title: t("Minimize to Tray", "Сворачивать в трей"),
      desc: t(
        "Closing (×) keeps ApexCore in the tray holding Boost. Quit via tray menu.",
        "При закрытии окна (×) программа остаётся в трее и удерживает Boost. Выход — через трей."
      ),
      checked: settings?.minimize_to_tray ?? true,
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, minimize_to_tray: next }),
    },
    {
      key: "smart_detect",
      icon: Gamepad2,
      title: t("Auto Game Detect", "Авто-детект игр"),
      desc: t(
        "Automatically detects popular & fullscreen games and applies Pure Physical + High Priority.",
        "Сам находит популярные и полноэкранные игры и даёт Pure Physical + High Priority."
      ),
      checked: settings?.smart_game_detect ?? true,
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, smart_game_detect: next }),
    },
    {
      key: "offload",
      icon: Layers,
      title: t("Background Offload", "Разгрузка фона"),
      desc: t(
        "Moves browsers, Discord, Telegram, and OBS onto tail threads while Boost is active.",
        "Во время Boost уводит браузеры, Discord, Telegram и OBS на хвостовые потоки CPU."
      ),
      checked: settings?.smart_background_offload ?? true,
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, smart_background_offload: next }),
    },
    {
      key: "power",
      icon: Zap,
      title: t("High Perf Power", "Питание High Perf"),
      desc: t(
        "In Desktop profile, engages High/Ultimate Performance plan and restores yours after exit.",
        "В профиле «ПК» включает высокую схему питания и возвращает обратно после игры."
      ),
      checked: settings?.power_plan_boost ?? true,
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, power_plan_boost: next }),
    },
    {
      key: "streamer",
      icon: Radio,
      title: t("Streamer Mode", "Режим стримера"),
      desc: t(
        "Auto-protects OBS Studio, Streamlabs, NVIDIA Broadcast, Discord & Voicemeeter from offload.",
        "Автоматически защищает OBS, Streamlabs, NVIDIA Broadcast, Discord и Voicemeeter."
      ),
      checked: Boolean(settings?.streamer_mode),
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, streamer_mode: next }),
    },
    {
      key: "battery",
      icon: BatteryCharging,
      title: t("Battery Auto-Saver", "Авто-экономия батареи"),
      desc: t(
        "Auto-clamps timer to 1.0 ms and restores OS power plan when a laptop unplugs from AC.",
        "При работе от батареи автоматически ставит 1.0 мс и возвращает штатную схему питания."
      ),
      checked: settings?.auto_battery_saver ?? true,
      onChange: (next: boolean) =>
        settings && void onUpdateSettings({ ...settings, auto_battery_saver: next }),
    },
  ];

  return (
    <div className="space-y-4">
      <AnimatedBanner show={Boolean(errorMsg)} tone="red" className="flex items-center justify-between gap-3">
        <span className="min-w-0 break-words">{errorMsg}</span>
        <button type="button" onClick={() => setErrorMsg(null)} className="underline text-[11px] shrink-0">
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      <AnimatedBanner show={Boolean(report)} tone="emerald" className="p-3.5 space-y-2">
        {report && (
          <>
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold">
                {report.dry_run
                  ? t("[Dry-Run] Rollback Simulation", "[Dry-Run] Симуляция отката")
                  : t("Rollback Completed", "Откат выполнен")}{" "}
                — {t("entries:", "записей:")} {report.processed_entries} (
                {t("Restored:", "Восстановлено:")} {report.restored_count},{" "}
                {t("Deleted:", "Удалено:")} {report.deleted_count}, {t("Failed:", "Ошибок:")}{" "}
                {report.failed_count})
              </span>
              <button type="button" onClick={() => setReport(null)} className="underline text-[11px] shrink-0">
                {t("Hide", "Скрыть")}
              </button>
            </div>
            {report.messages.length > 0 && (
              <div className="max-h-32 overflow-y-auto font-mono text-[11px] space-y-0.5">
                {report.messages.map((m, idx) => (
                  <div key={idx}>{m}</div>
                ))}
              </div>
            )}
          </>
        )}
      </AnimatedBanner>

      <Tabs value={subTab} onValueChange={setSubTab}>
        <Tabs.List ariaLabel={t("Settings sections", "Разделы настроек")}>
          <Tabs.Trigger
            value="general"
            icon={<Settings className="h-3.5 w-3.5" strokeWidth={1.65} />}
          >
            {t("General & Autopilot", "Общие и автопилот")}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="presets"
            icon={<Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} />}
          >
            {t("Presets & Profiles", "Пресеты и профили")}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="rollback"
            icon={<History className="h-3.5 w-3.5" strokeWidth={1.65} />}
            badge={snapshots.length}
          >
            {t("Rollback & Snapshots", "Откат и снапшоты")}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="audit"
            icon={<TerminalSquare className="h-3.5 w-3.5" strokeWidth={1.65} />}
            badge={logs.length}
          >
            {t("Audit Log & About", "Журнал и о программе")}
          </Tabs.Trigger>
        </Tabs.List>

        {/* Sub-tab 1: General, Appearance, Autopilot & Exclusions */}
        <Tabs.Panel value="general">
          <Card padding="lg" className="space-y-4">
            <div className="space-y-3 pb-3.5 border-b border-[var(--border-subtle)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
                    {t("Appearance, Glass Material & Language", "Оформление, матовое стекло и язык")}
                  </h2>
                  <p className="text-[11.5px] text-[var(--fg-secondary)] mt-0.5">
                    {material === "acrylic"
                      ? t(
                          "Windows 11 Desktop Acrylic — live frosted glass blur behind the shell.",
                          "Windows 11 Desktop Acrylic — живое матовое стекло поверх окон и рабочего стола."
                        )
                      : material === "mica"
                        ? t(
                            "Windows 11 Mica Alt — subtle native desktop wallpaper tinting.",
                            "Windows 11 Mica Alt — мягкое системное тонирование в цвет обоев."
                          )
                        : t(
                            "Solid Fluent surface — classic opaque appearance with zero backdrop blur.",
                            "Сплошной режим Fluent 2 — классический непрозрачный интерфейс без размытия."
                          )}
                  </p>
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <label htmlFor="settings-lang-select" className="text-[var(--fg-secondary)]">
                    {t("Language:", "Язык:")}
                  </label>
                  <Select
                    id="settings-lang-select"
                    value={settings?.language ?? "auto"}
                    onChange={(e) =>
                      settings && void onUpdateSettings({ ...settings, language: e.target.value })
                    }
                    className="h-7 text-xs"
                  >
                    <option value="auto">{t("Auto (Windows UI)", "Авто (Windows)")}</option>
                    <option value="en">English</option>
                    <option value="ru">Русский</option>
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--fg-secondary)]">{t("Theme:", "Тема:")}</span>
                  <SegmentedControl<ThemeMode>
                    size="xs"
                    value={themeMode}
                    onChange={setThemeMode}
                    ariaLabel={t("Appearance theme", "Тема оформления")}
                    options={[
                      {
                        value: "system",
                        label: (
                          <>
                            <Monitor className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                            <span>{t("System", "Система")}</span>
                          </>
                        ),
                      },
                      {
                        value: "dark",
                        label: (
                          <>
                            <Moon className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                            <span>{t("Dark", "Тёмная")}</span>
                          </>
                        ),
                      },
                      {
                        value: "light",
                        label: (
                          <>
                            <Sun className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                            <span>{t("Light", "Светлая")}</span>
                          </>
                        ),
                      },
                    ]}
                  />
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[var(--fg-secondary)]">{t("Material:", "Стекло:")}</span>
                  <SegmentedControl<SurfaceMaterial>
                    size="xs"
                    value={material}
                    onChange={setMaterial}
                    ariaLabel={t("Window glass material", "Материал окна")}
                    options={[
                      {
                        value: "acrylic",
                        label: (
                          <>
                            <Blend className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                            <span>{t("Acrylic", "Акрил")}</span>
                          </>
                        ),
                      },
                      {
                        value: "mica",
                        label: <span>Mica</span>,
                      },
                      {
                        value: "solid",
                        label: <span>{t("Solid", "Сплошной")}</span>,
                      },
                    ]}
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {behaviorItems.map((item) => {
                const Icon = item.icon;
                return (
                  <Card.Inset
                    key={item.key}
                    className="p-3.5 flex flex-col justify-between gap-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--fg-primary)] min-w-0">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            item.checked ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]"
                          }`}
                          strokeWidth={1.65}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.title}</span>
                      </span>
                      <ToggleSwitch
                        checked={item.checked}
                        onChange={item.onChange}
                        accent="accent"
                        ariaLabel={item.title}
                      />
                    </div>
                    <p className="text-[11.5px] text-[var(--fg-secondary)] leading-snug">
                      {item.desc}
                    </p>
                  </Card.Inset>
                );
              })}

              {/* Windows Autostart Card */}
              <Card.Inset className="p-3.5 flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--fg-primary)] min-w-0">
                    <Power
                      className={`h-4 w-4 shrink-0 ${
                        autostartEnabled ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]"
                      }`}
                      strokeWidth={1.65}
                      aria-hidden="true"
                    />
                    <span className="truncate">{t("Windows Autostart", "Автозапуск Windows")}</span>
                  </span>
                  <ToggleSwitch
                    checked={autostartEnabled}
                    onChange={(next) => void onToggleAutostart(next)}
                    accent="accent"
                    ariaLabel={t("Start with Windows", "Автозапуск с Windows")}
                  />
                </div>
                {autostartEnabled && (
                  <div>
                    <Badge tone={autostartElevated ? "ok" : "warn"}>
                      {autostartElevated
                        ? t("Admin · Task Scheduler", "Админ · Планировщик")
                        : t("Standard (No Admin)", "Без прав Админа")}
                    </Badge>
                  </div>
                )}
                <p className="text-[11.5px] text-[var(--fg-secondary)] leading-snug">
                  {t(
                    "Starts minimized to tray with Administrator rights via Task Scheduler (no UAC prompt).",
                    "Запускает в трей с правами Админа через Планировщик задач (без окна UAC)."
                  )}
                </p>
              </Card.Inset>

              {/* Global Hotkey Card */}
              <Card.Inset className="p-3.5 flex flex-col justify-between gap-2 md:col-span-2 xl:col-span-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--fg-primary)] min-w-0">
                    <Keyboard
                      className={`h-4 w-4 shrink-0 ${
                        settings?.global_hotkey_enabled ?? true
                          ? "text-[var(--accent-text)]"
                          : "text-[var(--fg-muted)]"
                      }`}
                      strokeWidth={1.65}
                      aria-hidden="true"
                    />
                    <span className="truncate">{t("Global Hotkey", "Глобальный хоткей")}</span>
                  </span>
                  <ToggleSwitch
                    checked={settings?.global_hotkey_enabled ?? true}
                    onChange={(next) =>
                      settings && void onUpdateSettings({ ...settings, global_hotkey_enabled: next })
                    }
                    accent="accent"
                    ariaLabel={t("Global Hotkey", "Глобальный хоткей")}
                  />
                </div>

                <div
                  data-apex-recording-hotkey={recordingHotkey ? "true" : undefined}
                  className="flex items-center gap-1.5"
                >
                  <button
                    type="button"
                    onClick={() => setRecordingHotkey((prev) => !prev)}
                    className={`flex-1 min-w-0 rounded-md border px-2.5 py-1.5 text-[11.5px] font-mono text-left truncate ${
                      recordingHotkey
                        ? "border-[var(--status-warn)] bg-[var(--status-warn-bg)] text-[var(--status-warn-text)]"
                        : "border-[var(--border-strong)] bg-[var(--bg-control)] text-[var(--fg-primary)] hover:bg-[var(--bg-control-hover)]"
                    }`}
                  >
                    {recordingHotkey
                      ? t("Press keys (Esc cancel)…", "Нажмите клавиши (Esc — отмена)…")
                      : settings?.global_hotkey || "Ctrl+Shift+B"}
                  </button>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setRecordingHotkey((prev) => !prev)}
                  >
                    {recordingHotkey ? t("Cancel", "Отмена") : t("Change", "Изм.")}
                  </Button>
                  {(settings?.global_hotkey ?? "Ctrl+Shift+B") !== "Ctrl+Shift+B" && (
                    <IconButton
                      variant="secondary"
                      size="xs"
                      aria-label={t("Reset to Ctrl+Shift+B", "Сбросить на Ctrl+Shift+B")}
                      title={t("Reset to Ctrl+Shift+B", "Сбросить на Ctrl+Shift+B")}
                      onClick={() =>
                        settings &&
                        void onUpdateSettings({ ...settings, global_hotkey: "Ctrl+Shift+B" })
                      }
                    >
                      <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                    </IconButton>
                  )}
                </div>
              </Card.Inset>
            </div>
          </Card>

          {/* Background Offload Exclusions Card */}
          <Card padding="lg" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <ShieldCheck className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
                  <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
                    {t("Background Offload Exclusions", "Защищённые от разгрузки приложения")}
                  </h2>
                  {settings?.streamer_mode && (
                    <Badge tone="ok">
                      <Radio className="h-3 w-3" aria-hidden="true" />
                      {t("Streamer Auto-Protect ON", "Автозащита стрима ВКЛ")}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-[var(--fg-secondary)] mt-0.5">
                  {t(
                    "Protected programs keep full CPU access during Boost.",
                    "Защищённые приложения сохраняют полный доступ к CPU во время Boost."
                  )}
                </p>
              </div>

              <div ref={pickerRef} className="relative">
                <Button
                  ref={pickerButtonRef}
                  variant="secondary"
                  size="xs"
                  aria-expanded={appPickerOpen}
                  aria-haspopup="dialog"
                  onClick={() => setAppPickerOpen((v) => !v)}
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  <span>{t("Choose App", "Выбрать программу")}</span>
                </Button>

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
                      className="flex flex-col rounded-xl apex-elevated z-[90] p-2.5 space-y-2 overflow-hidden overscroll-contain"
                    >
                      <div className="relative shrink-0">
                        <Search
                          className="h-3.5 w-3.5 text-[var(--fg-muted)] absolute left-2.5 top-2.5 pointer-events-none"
                          strokeWidth={1.65}
                          aria-hidden="true"
                        />
                        <Input
                          type="text"
                          autoFocus
                          autoComplete="off"
                          spellCheck={false}
                          aria-label={t("Search running or installed apps", "Поиск по названию программы")}
                          value={appSearch}
                          onChange={(e) => setAppSearch(e.target.value)}
                          placeholder={t("Search running or installed apps…", "Поиск программы…")}
                          className="pl-8 pr-7"
                        />
                        {appSearch && (
                          <button
                            type="button"
                            aria-label={t("Clear app search", "Очистить поиск")}
                            onClick={() => setAppSearch("")}
                            className="absolute right-2 top-2 text-[var(--fg-muted)] hover:text-[var(--fg-primary)]"
                          >
                            <X className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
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
                              className={`w-full flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left ${
                                active
                                  ? "bg-[var(--accent-soft)] text-[var(--fg-primary)]"
                                  : "hover:bg-[var(--bg-control)] text-[var(--fg-secondary)] hover:text-[var(--fg-primary)]"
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
                                  <AppWindow className="h-4 w-4 text-[var(--fg-muted)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
                                )}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 text-xs font-medium truncate">
                                    <span className="truncate">{item.label}</span>
                                    {item.isRunning && <StatusDot tone="ok" />}
                                  </div>
                                  <div className="text-[10.5px] font-mono text-[var(--fg-muted)] truncate">
                                    {item.exe}
                                  </div>
                                </div>
                              </div>
                              {active && (
                                <Check className="h-3.5 w-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.75} aria-hidden="true" />
                              )}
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
                              className="w-full flex items-center gap-2 rounded-md border border-dashed border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-2 text-xs text-[var(--accent-text)]"
                            >
                              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">
                                {t(
                                  `Protect custom: ${appSearch.trim()}`,
                                  `Добавить вручную: ${appSearch.trim()}`
                                )}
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
                const active = exclusions.some(
                  (x) => x.toLowerCase() === preset.exe.toLowerCase()
                );
                const info = resolveFriendlyAppInfo(preset.exe, installedApps);
                return (
                  <button
                    key={preset.exe}
                    type="button"
                    title={preset.exe}
                    aria-pressed={active}
                    onClick={() => void toggleExclusion(preset.exe)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${
                      active
                        ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--fg-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--fg-secondary)] hover:text-[var(--fg-primary)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    {info.iconUrl ? (
                      <img src={info.iconUrl} alt="" className="h-4 w-4 rounded-sm object-contain" />
                    ) : (
                      <AppWindow className="h-3.5 w-3.5 opacity-70" strokeWidth={1.65} aria-hidden="true" />
                    )}
                    <span>{info.label}</span>
                    {active && <X className="h-3 w-3 text-[var(--accent-text)]" aria-hidden="true" />}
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
                      className="max-w-full min-w-0 inline-flex items-center gap-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-medium text-[var(--fg-primary)]"
                    >
                      {info.iconUrl ? (
                        <img
                          src={info.iconUrl}
                          alt=""
                          className="h-4 w-4 rounded-sm object-contain shrink-0"
                        />
                      ) : (
                        <AppWindow className="h-3.5 w-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
                      )}
                      <span className="truncate">{info.label}</span>
                      <X className="h-3 w-3 text-[var(--accent-text)] shrink-0" aria-hidden="true" />
                    </button>
                  );
                })}
            </div>
          </Card>
        </Tabs.Panel>

        {/* Sub-tab 2: Built-in Presets & Profile Export/Import/Share */}
        <Tabs.Panel value="presets">
          {builtinPresets.length > 0 && (
            <Card padding="lg" className="space-y-4">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
                <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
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
                    <Card.Inset
                      key={preset.id}
                      className={`p-3.5 flex flex-col justify-between gap-3 ${
                        isActive ? "border-[var(--accent-border)] bg-[var(--accent-soft)]" : ""
                      }`}
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--fg-primary)] truncate">
                            {t(preset.name_en, preset.name_ru)}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {isActive && (
                              <Badge tone="ok" mono className="px-1.5 py-0 text-[10px]">
                                {t("Active", "Активен")}
                              </Badge>
                            )}
                            <Badge mono className="px-1.5 py-0 text-[10px]">
                              {preset.badge}
                            </Badge>
                          </div>
                        </div>
                        <p className="text-[11.5px] text-[var(--fg-secondary)] leading-relaxed">
                          {t(preset.desc_en, preset.desc_ru)}
                        </p>
                      </div>

                      <Button
                        variant={isActive ? "success" : "primary"}
                        size="xs"
                        disabled={busyPresetId !== null}
                        onClick={() => void handleApplyPresetClick(preset.id)}
                        className="w-full"
                      >
                        {busyPresetId === preset.id
                          ? t("Applying…", "Применение…")
                          : isActive
                            ? t("Re-apply Preset", "Применить снова")
                            : t("Apply Preset", "Применить пресет")}
                      </Button>
                    </Card.Inset>
                  );
                })}
              </div>
            </Card>
          )}

          <Card padding="lg" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <FileJson className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
                  <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
                    {t("Profile Export / Import (JSON)", "Экспорт и импорт профиля (JSON)")}
                  </h2>
                </div>
                <p className="text-xs text-[var(--fg-secondary)]">
                  {t(
                    "Portable backup of Settings, Watchdog Rules, Auto-Purge thresholds & Exclusions.",
                    "Портативная копия настроек, правил Watchdog, порогов Auto-Purge и исключений."
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" size="sm" disabled={busyProfile} onClick={() => void handleExportJson()}>
                  <Download className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  <span>{t("Export JSON", "Экспорт JSON")}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busyProfile}
                  onClick={() => void handleImportButtonClick()}
                >
                  <Upload className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  <span>{t("Import JSON", "Импорт JSON")}</span>
                </Button>
              </div>
            </div>

            <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2">
              <label
                htmlFor="settings-share-code"
                className="inline-flex items-center gap-1.5 text-xs text-[var(--fg-secondary)] shrink-0"
              >
                <Share2 className="h-3.5 w-3.5 text-[var(--fg-muted)]" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Share Code:", "Код профиля:")}</span>
              </label>
              <Input
                id="settings-share-code"
                type="text"
                spellCheck={false}
                autoComplete="off"
                value={shareCodeInput}
                onChange={(e) => setShareCodeInput(e.target.value)}
                placeholder="APEX1:…"
                className="flex-1 min-w-[200px] font-mono"
              />
              <Button variant="secondary" size="sm" disabled={busyProfile} onClick={() => void handleCopyShareCode()}>
                <Copy className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Copy Code", "Скопировать код")}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyProfile || !shareCodeInput.trim()}
                onClick={() => void handleImportShareCodeClick()}
              >
                <Upload className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Import Code", "Импорт кода")}</span>
              </Button>
            </div>

            <AnimatedBanner
              show={Boolean(profileStatus)}
              tone={
                profileStatus?.tone === "red"
                  ? "red"
                  : profileStatus?.tone === "amber"
                    ? "amber"
                    : "emerald"
              }
              className="flex items-center justify-between gap-2 font-mono"
            >
              <span>{profileStatus?.text}</span>
              <button
                type="button"
                onClick={() => setProfileStatus(null)}
                className="text-[11px] underline shrink-0"
              >
                {t("Hide", "Скрыть")}
              </button>
            </AnimatedBanner>
          </Card>
        </Tabs.Panel>

        {/* Sub-tab 3: Rollback Safety Vault & JSON Snapshots */}
        <Tabs.Panel value="rollback">
          <Card padding="lg" className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <History className="h-4 w-4 text-[var(--status-warn-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
                <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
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
              <div className="flex items-center gap-2 text-xs font-mono text-[var(--fg-muted)] truncate">
                <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} aria-hidden="true" />
                <span className="truncate">
                  {safety?.backups_dir ?? "%LOCALAPPDATA%\\ApexCore\\backups"}
                </span>
              </div>
              <div className="text-xs text-[var(--fg-secondary)] font-mono tabular-nums">
                {t("Baseline keys:", "Ключей в эталоне:")}{" "}
                <span className="text-[var(--fg-primary)] font-semibold">
                  {safety?.baseline_entry_count ?? 0}
                </span>{" "}
                · {t("Power baseline:", "Эталон питания:")}{" "}
                <span className="text-[var(--fg-primary)] font-semibold">
                  {safety?.power_baseline_count ?? 0}
                </span>{" "}
                · {t("Snapshots:", "Снапшотов:")}{" "}
                <span className="text-[var(--fg-primary)] font-semibold">{snapshots.length}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button variant="secondary" size="sm" onClick={onRefresh}>
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Refresh", "Обновить")}</span>
              </Button>
              <Button variant="danger" size="sm" onClick={() => setConfirmRevert(true)}>
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Restore All Defaults", "Сбросить всё по умолчанию")}</span>
              </Button>
            </div>
          </Card>

          <Card padding="lg" className="space-y-3">
            <h3 className="apex-card-title text-sm text-[var(--fg-primary)]">
              {t("Registry JSON Snapshots", "JSON-снапшоты реестра")}
            </h3>

            {snapshots.length === 0 ? (
              <EmptyState
                title={t("No live registry modifications recorded yet", "Живых изменений реестра пока не было")}
                description={t(
                  "Dry-Run mode does not create snapshots. Live tweaks are automatically backed up here.",
                  "В режиме Dry-Run снапшоты не создаются. Живые правки автоматически сохраняются здесь."
                )}
              />
            ) : (
              <div className="space-y-2">
                {snapshots.map((snap) => {
                  const isOpen = expandedSnap === snap.filename;
                  return (
                    <Card.Inset key={snap.filename} className="overflow-hidden">
                      <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => setExpandedSnap(isOpen ? null : snap.filename)}
                          className="flex flex-1 items-center gap-2 text-left min-w-0"
                        >
                          <motion.span
                            animate={{ rotate: isOpen ? 90 : 0 }}
                            transition={{ duration: 0.14, ease: APEX_EASE }}
                            className="inline-flex shrink-0"
                          >
                            <ChevronRight className="h-4 w-4 text-[var(--fg-muted)]" strokeWidth={1.65} aria-hidden="true" />
                          </motion.span>
                          <span className="font-mono text-xs text-[var(--fg-primary)] truncate">
                            {snap.filename}
                          </span>
                          <span className="text-[11px] font-mono text-[var(--fg-muted)] shrink-0">
                            ({snap.entries.length} · {snap.created_at})
                          </span>
                        </button>

                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={busyRestoreSnap !== null || busyRevert}
                          onClick={() => void handleRestoreSnap(snap.filename)}
                          className="shrink-0"
                        >
                          {busyRestoreSnap === snap.filename
                            ? t("Restoring…", "Откат…")
                            : t("Restore", "Восстановить")}
                        </Button>
                      </div>

                      <AnimatePresence initial={false}>
                        {isOpen && (
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.16, ease: APEX_EASE }}
                            className="overflow-hidden border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                          >
                            <div className="px-4 py-2.5 space-y-1.5">
                              {snap.entries.map((entry) => (
                                <div key={entry.id} className="text-[11px] font-mono">
                                  <div className="text-[var(--fg-primary)] break-all">
                                    {entry.hive}\{entry.subkey}\{entry.value_name}
                                  </div>
                                  <div className="text-[var(--status-warn-text)] break-all">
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
                    </Card.Inset>
                  );
                })}
              </div>
            )}
          </Card>
        </Tabs.Panel>

        {/* Sub-tab 4: Audit Log Console + About & Auto-Updates */}
        <Tabs.Panel value="audit">
          <Card padding="lg" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
                {t("API & Registry Audit Log", "Аудит-лог API и реестра")}
              </h2>

              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl<LogFilter>
                  size="xs"
                  value={logFilter}
                  onChange={setLogFilter}
                  ariaLabel={t("Filter audit logs", "Фильтр журнала")}
                  options={[
                    { value: "all", label: t("All", "Все") },
                    { value: "dry_run", label: "Dry-Run" },
                    { value: "live", label: "Live" },
                    { value: "errors", label: t("Errors", "Ошибки") },
                  ]}
                />

                <div className="relative">
                  <Search
                    className="h-3.5 w-3.5 text-[var(--fg-muted)] absolute left-2.5 top-2 pointer-events-none"
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <Input
                    type="text"
                    spellCheck={false}
                    autoComplete="off"
                    aria-label={t("Filter audit logs", "Фильтр журнала аудита")}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t("Filter API…", "Фильтр API…")}
                    className="h-7 w-40 pl-8"
                  />
                </div>

                <Button variant="secondary" size="xs" onClick={() => void onClearLogs()}>
                  <Trash2 className="h-3 w-3" strokeWidth={1.65} aria-hidden="true" />
                  <span>{t("Clear", "Очистить")}</span>
                </Button>
              </div>
            </div>

            <div className="max-h-80 overflow-y-auto overscroll-contain rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] divide-y divide-[var(--border-subtle)] font-mono text-[11px]">
              {filteredLogs.length === 0 ? (
                <div className="p-6 text-center text-[var(--fg-muted)] font-sans text-xs">
                  {t("No log entries match this filter.", "Нет записей по фильтру.")}
                </div>
              ) : (
                filteredLogs.map((log) => (
                  <div key={log.id} className="p-3 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        {log.success ? (
                          <CheckCircle2
                            className="h-3.5 w-3.5 text-[var(--status-ok-text)] shrink-0"
                            strokeWidth={1.65}
                            aria-hidden="true"
                          />
                        ) : (
                          <AlertTriangle
                            className="h-3.5 w-3.5 text-[var(--status-err-text)] shrink-0"
                            strokeWidth={1.65}
                            aria-hidden="true"
                          />
                        )}
                        <Badge mono className="px-1.5 py-0 text-[10px] uppercase">
                          {log.module}
                        </Badge>
                        <Badge tone={log.dry_run ? "warn" : "accent"} mono className="px-1.5 py-0 text-[10px]">
                          {log.dry_run ? "DRY-RUN" : "LIVE"}
                        </Badge>
                        <span className="text-[var(--fg-primary)] font-semibold font-sans text-xs">
                          {log.action}
                        </span>
                      </div>
                      <span className="text-[var(--fg-muted)] tabular-nums">{log.timestamp}</span>
                    </div>
                    <div className="text-[var(--series-blue-text)] break-all pl-5">
                      {log.api_or_path}
                    </div>
                    <div className="text-[var(--fg-secondary)] pl-5 font-sans text-xs">
                      {log.details}
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>

          {/* About, GitHub & Auto-Updates */}
          <Card padding="lg" className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <GitHubIcon className="h-4 w-4 text-[var(--fg-primary)]" />
                  <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
                    {t("About & Auto-Updates", "О программе и автообновления")}
                  </h2>
                  <Badge tone="accent" mono>
                    v{appVersion}
                  </Badge>
                  {updateInfo?.install_kind && (
                    <Badge mono>
                      {updateInfo.install_kind === "nsis" ? "NSIS" : t("PORTABLE", "ПОРТАТИВНАЯ")}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-[var(--fg-secondary)]">
                  ApexCore by <span className="font-mono text-[var(--fg-primary)]">perlyer</span> · Open-Source MIT ·{" "}
                  {t("Zero Kernel Drivers (User-Mode)", "Без драйверов ядра (Zero Ring-0)")}
                </p>

                {updateInfo && (
                  <div className="space-y-1.5 pt-1 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`font-mono ${
                          updateInfo.update_available
                            ? "text-[var(--status-ok-text)]"
                            : "text-[var(--fg-secondary)]"
                        }`}
                      >
                        {updateInfo.message}
                      </span>
                      {updateInfo.checked_at && (
                        <span className="text-[11px] font-mono text-[var(--fg-muted)]">
                          ({t("checked at", "проверено в")} {updateInfo.checked_at})
                        </span>
                      )}
                      {updateInfo.update_available && (
                        <>
                          {updateInfo.release_notes && (
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => setShowNotes((v) => !v)}
                            >
                              {showNotes
                                ? t("Hide notes", "Скрыть описание")
                                : t("What's new", "Что нового")}
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() => void onOpenGithub(updateInfo.release_url)}
                          >
                            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                            <span>{t("Release Notes", "Страница релиза")}</span>
                          </Button>
                        </>
                      )}
                    </div>
                    {showNotes && updateInfo.release_notes && (
                      <Card.Inset className="max-h-40 overflow-y-auto p-3 text-[11.5px] text-[var(--fg-secondary)] whitespace-pre-wrap leading-relaxed">
                        {updateInfo.release_notes}
                      </Card.Inset>
                    )}
                  </div>
                )}

                {updateStage &&
                  updateStage.stage !== "up_to_date" &&
                  updateStage.stage !== "available" && (
                    <Card.Inset className="p-2.5 font-mono text-[11px] space-y-1.5 max-w-md">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[var(--fg-primary)]">{updateStage.message}</span>
                        {typeof updateStage.progress_pct === "number" && (
                          <span className="tabular-nums font-semibold text-[var(--accent-text)]">
                            {Math.round(updateStage.progress_pct)}%
                          </span>
                        )}
                      </div>
                      {typeof updateStage.progress_pct === "number" &&
                        updateStage.stage === "downloading" && (
                          <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                            <div
                              className="h-full bg-[var(--accent)] transition-[width] duration-150"
                              style={{
                                width: `${Math.max(0, Math.min(100, updateStage.progress_pct))}%`,
                              }}
                            />
                          </div>
                        )}
                    </Card.Inset>
                  )}

                {updateInstallStatus && (
                  <div className="rounded-md border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--status-ok-text)]">
                    {updateInstallStatus.verified_sha256 ? "SHA-256 ✓ · " : ""}
                    {updateInstallStatus.message}
                  </div>
                )}

                {updateInstallError && (
                  <div className="rounded-md border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--status-err-text)]">
                    {updateInstallError}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {updateInfo?.update_available && updateInfo.download_url && updateInfo.asset_name && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={installingUpdate}
                    onClick={() => void handleInstallUpdate()}
                  >
                    <Download className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                    <span>
                      {installingUpdate
                        ? t("Updating & Restarting…", "Обновление и перезапуск…")
                        : t(
                            `Update & Restart${updateInfo.asset_size_bytes ? ` · ${(updateInfo.asset_size_bytes / (1024 * 1024)).toFixed(1)} MiB` : ""}`,
                            `Обновить и перезапустить${updateInfo.asset_size_bytes ? ` · ${(updateInfo.asset_size_bytes / (1024 * 1024)).toFixed(1)} МиБ` : ""}`
                          )}
                    </span>
                  </Button>
                )}

                <Button
                  variant="secondary"
                  size="sm"
                  disabled={checkingUpdates || installingUpdate}
                  onClick={() => void handleCheckUpdates()}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${checkingUpdates ? "animate-spin" : ""}`}
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <span>
                    {checkingUpdates
                      ? t("Checking…", "Проверка…")
                      : t("Check for Updates", "Проверить обновления")}
                  </span>
                </Button>

                <Button variant="secondary" size="sm" onClick={() => void onOpenGithub()}>
                  <GitHubIcon className="h-3.5 w-3.5" />
                  <span>GitHub</span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-[var(--fg-muted)]" aria-hidden="true" />
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-[var(--border-subtle)]">
              <Card.Inset className="p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--fg-primary)]">
                    {t("Auto-Check Updates", "Автопроверка обновлений")}
                  </span>
                  <ToggleSwitch
                    checked={settings?.auto_check_updates ?? true}
                    onChange={(next) =>
                      settings && void onUpdateSettings({ ...settings, auto_check_updates: next })
                    }
                    accent="accent"
                    ariaLabel={t("Auto-Check Updates", "Автопроверка обновлений")}
                  />
                </div>
                <p className="text-[11.5px] text-[var(--fg-secondary)]">
                  {t(
                    "Automatically checks GitHub Releases on startup and every 6 hours.",
                    "Автоматически проверяет новые релизы на GitHub при старте и каждые 6 часов."
                  )}
                </p>
              </Card.Inset>

              <Card.Inset className="p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--fg-primary)]">
                    {t("Full Auto-Update (SHA-256)", "Полное автообновление (SHA-256)")}
                  </span>
                  <ToggleSwitch
                    checked={settings?.auto_install_updates ?? true}
                    onChange={(next) =>
                      settings && void onUpdateSettings({ ...settings, auto_install_updates: next })
                    }
                    accent="accent"
                    ariaLabel={t("Full Auto-Update", "Полное автообновление")}
                  />
                </div>
                <p className="text-[11.5px] text-[var(--fg-secondary)]">
                  {t(
                    "Silently downloads, verifies SHA-256, installs & restarts outside active games.",
                    "Тихо скачивает, сверяет SHA-256, ставит и перезапускает вне запущенных игр."
                  )}
                </p>
              </Card.Inset>
            </div>
          </Card>
        </Tabs.Panel>
      </Tabs>

      {/* Revert Confirmation Modal */}
      <AnimatedModal
        open={confirmRevert}
        onClose={() => setConfirmRevert(false)}
        maxWidthClass="max-w-md"
        ariaLabel={t("Restore all Windows registry keys?", "Вернуть все ключи Windows?")}
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] p-2 shrink-0">
              <AlertTriangle className="h-5 w-5 text-[var(--status-err-text)]" strokeWidth={1.65} aria-hidden="true" />
            </div>
            <div>
              <div className="apex-micro-badge text-[var(--status-err-text)]">
                {safety?.dry_run
                  ? t("DRY-RUN SIMULATION", "DRY-RUN СИМУЛЯЦИЯ")
                  : t("REVERT CONFIRMATION", "ПОДТВЕРЖДЕНИЕ ОТКАТА")}
              </div>
              <h2 className="apex-card-title text-base text-[var(--fg-primary)] mt-1">
                {safety?.dry_run
                  ? t("Simulate full rollback?", "Симулировать полный откат?")
                  : t("Restore all Windows registry keys?", "Вернуть все ключи Windows?")}
              </h2>
              <p className="text-xs text-[var(--fg-secondary)] mt-1 leading-relaxed">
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

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--border-subtle)]">
            <Button variant="ghost" size="sm" onClick={() => setConfirmRevert(false)}>
              {t("Cancel", "Отмена")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={busyRevert}
              onClick={() => void handleRevertAll()}
            >
              {busyRevert
                ? t("Restoring…", "Откат…")
                : safety?.dry_run
                  ? t("Simulate", "Симулировать")
                  : t("Confirm Restore", "Подтвердить откат")}
            </Button>
          </div>
        </div>
      </AnimatedModal>
    </div>
  );
}
