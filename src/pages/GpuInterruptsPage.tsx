import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  HardDrive,
  Monitor,
  Network,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Usb,
  Volume2,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import { APEX_EASE, APEX_SPRING, AnimatedBanner, AnimatedModal } from "../components/UiMotion";
import { useLang } from "../lib/i18n";
import type {
  BusPowerStatus,
  CpuTopology,
  GamingFeaturesStatus,
  MmcssStatus,
  NetProbeReport,
  NetworkAdapterInfo,
  PciDeviceCategory,
  PciDeviceInfo,
  RegistryActionOutcome,
  ShaderCacheSummary,
  ShaderCleanResult,
} from "../types/apex";

interface GpuInterruptsPageProps {
  devices: PciDeviceInfo[];
  nicAdapters: NetworkAdapterInfo[];
  mmcssStatus: MmcssStatus | null;
  busPowerStatus: BusPowerStatus | null;
  features: GamingFeaturesStatus | null;
  topology: CpuTopology | null;
  shaderCaches: ShaderCacheSummary | null;
  openNetProbeSignal?: number;
  onConsumeNetProbeSignal?: () => void;
  onRefresh: () => void;
  onRefreshShaderCaches: () => Promise<void>;
  onCleanShaderCaches: (targetIds?: string[], staleOnly?: boolean) => Promise<ShaderCleanResult>;
  onRestartNic: (netCfgInstanceId: string) => Promise<RegistryActionOutcome>;
  onRunNetworkProbe: (target: string) => Promise<NetProbeReport>;
  onSetMsiMode: (regPath: string, enable: boolean) => Promise<RegistryActionOutcome>;
  onSetAffinity: (
    regPath: string,
    logicalCores: number[],
    resetDefault: boolean
  ) => Promise<RegistryActionOutcome>;
  onToggleHags: (enable: boolean) => Promise<RegistryActionOutcome>;
  onToggleGameMode: (enable: boolean) => Promise<RegistryActionOutcome>;
  onToggleMpo: (disableMpo: boolean) => Promise<RegistryActionOutcome>;
  onToggleGameDvr: (enableDvr: boolean) => Promise<RegistryActionOutcome>;
  onSetNicParam: (
    registrySubkey: string,
    paramName: string,
    value: string
  ) => Promise<RegistryActionOutcome>;
  onOptimizeNic: (registrySubkey: string) => Promise<RegistryActionOutcome>;
  onApplyMmcss: (enableGaming: boolean) => Promise<RegistryActionOutcome>;
  onSetUsbSuspend: (disable: boolean) => Promise<RegistryActionOutcome>;
  onSetPcieAspm: (disableAspm: boolean) => Promise<RegistryActionOutcome>;
  onSetCoreParking: (disableParking: boolean) => Promise<RegistryActionOutcome>;
}

const CATEGORY_TABS: Array<{ id: "all" | PciDeviceCategory; labelEn: string; labelRu: string }> = [
  { id: "all", labelEn: "All Devices", labelRu: "Все устройства" },
  { id: "gpu", labelEn: "GPUs", labelRu: "Видеокарты" },
  { id: "storage", labelEn: "Storage / NVMe", labelRu: "Накопители / NVMe" },
  { id: "audio", labelEn: "Audio", labelRu: "Аудио" },
  { id: "network", labelEn: "Network · NIC", labelRu: "Сеть · NIC" },
  { id: "usb", labelEn: "USB xHCI", labelRu: "USB xHCI" },
];

function parseMaskBigInt(
  mask: number | string | null | undefined,
  maskHex?: string | null
): bigint | null {
  if (maskHex && maskHex.trim()) {
    try {
      return BigInt(maskHex.trim());
    } catch {
      // fall through to numeric mask
    }
  }
  if (typeof mask === "string" && mask.trim()) {
    try {
      return BigInt(mask.trim());
    } catch {
      return null;
    }
  }
  if (typeof mask === "number" && Number.isFinite(mask) && mask >= 0) {
    return BigInt(Math.trunc(mask));
  }
  return null;
}

function decodeMaskCores(
  mask: number | string | null | undefined,
  maskHex?: string | null
): number[] {
  const big = parseMaskBigInt(mask, maskHex);
  if (big === null || big === 0n) return [];
  const cores: number[] = [];
  for (let i = 0; i < 64; i++) {
    if ((big & (1n << BigInt(i))) !== 0n) {
      cores.push(i);
    }
  }
  return cores;
}

function formatMaskHex(big: bigint): string {
  return `0x${big.toString(16).toUpperCase()}`;
}

function CategoryIcon({ cat }: { cat: PciDeviceCategory }) {
  switch (cat) {
    case "gpu":
      return <Monitor className="h-4 w-4 text-blue-400" />;
    case "storage":
      return <HardDrive className="h-4 w-4 text-emerald-400" />;
    case "audio":
      return <Volume2 className="h-4 w-4 text-amber-400" />;
    case "network":
      return <Network className="h-4 w-4 text-indigo-400" />;
    case "usb":
      return <Usb className="h-4 w-4 text-zinc-400" />;
    default:
      return <Cpu className="h-4 w-4 text-zinc-500" />;
  }
}

function formatThreadCount(count: number, isEn: boolean): string {
  if (isEn) {
    return count === 1 ? "1 thread" : `${count} threads`;
  }
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} поток`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} потока`;
  return `${count} потоков`;
}

function formatDevicePolicy(policy: number | null, isEn: boolean): string {
  switch (policy) {
    case 0:
      return "MachineDefault (0)";
    case 1:
      return "AllCloseProcessors (1)";
    case 2:
      return "OneCloseProcessor (2)";
    case 3:
      return "AllProcessors (3)";
    case 4:
      return "SpecifiedProcessors (4)";
    case 5:
      return "SpreadAllCores (5)";
    case null:
      return isEn ? "Default" : "По умолчанию";
    default:
      return `Windows Policy (${policy})`;
  }
}

export function GpuInterruptsPage({
  devices,
  nicAdapters,
  mmcssStatus,
  busPowerStatus,
  features,
  topology,
  shaderCaches,
  openNetProbeSignal,
  onConsumeNetProbeSignal,
  onRefresh,
  onRefreshShaderCaches,
  onCleanShaderCaches,
  onRestartNic,
  onRunNetworkProbe,
  onSetMsiMode,
  onSetAffinity,
  onToggleHags,
  onToggleGameMode,
  onToggleMpo,
  onToggleGameDvr,
  onSetNicParam,
  onOptimizeNic,
  onApplyMmcss,
  onSetUsbSuspend,
  onSetPcieAspm,
  onSetCoreParking,
}: GpuInterruptsPageProps) {
  const { isEn, t } = useLang();
  const [filterCat, setFilterCat] = useState<"all" | PciDeviceCategory>("all");
  const [editingDevice, setEditingDevice] = useState<PciDeviceInfo | null>(null);
  const [selectedCores, setSelectedCores] = useState<number[]>([]);
  const [banner, setBanner] = useState<RegistryActionOutcome | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rescanSpin, setRescanSpin] = useState(0);
  const [busyNicKey, setBusyNicKey] = useState<string | null>(null);
  const [busyPowerKey, setBusyPowerKey] = useState<string | null>(null);
  const [busyMsiPath, setBusyMsiPath] = useState<string | null>(null);
  const [busyAffinity, setBusyAffinity] = useState(false);
  const [busyFeatureKey, setBusyFeatureKey] = useState<string | null>(null);
  const [busyShaderClean, setBusyShaderClean] = useState(false);
  const [busyShaderRefresh, setBusyShaderRefresh] = useState(false);
  const [probeTarget, setProbeTarget] = useState("1.1.1.1");
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeLatest, setProbeLatest] = useState<NetProbeReport | null>(null);
  const [probeBaseline, setProbeBaseline] = useState<NetProbeReport | null>(null);

  useEffect(() => {
    if (openNetProbeSignal && openNetProbeSignal > 0) {
      onConsumeNetProbeSignal?.();
      setFilterCat("network");
      const id = window.setTimeout(() => {
        document
          .getElementById("net-probe-section")
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 60);
      return () => window.clearTimeout(id);
    }
  }, [openNetProbeSignal, onConsumeNetProbeSignal]);

  async function handleRunProbe() {
    if (probeBusy) return;
    setProbeBusy(true);
    setProbeError(null);
    try {
      const rep = await onRunNetworkProbe(probeTarget.trim() || "1.1.1.1");
      if (probeBaseline && probeBaseline.target_ip !== rep.target_ip) {
        setProbeBaseline(null);
      } else if (!probeBaseline && probeLatest && probeLatest.target_ip === rep.target_ip) {
        setProbeBaseline(probeLatest);
      }
      setProbeLatest(rep);
    } catch (err) {
      setProbeError(String(err));
    } finally {
      setProbeBusy(false);
    }
  }

  async function handleCleanShaders(targetIds?: string[], staleOnly?: boolean) {
    if (busyShaderClean) return;
    setErrorMsg(null);
    setBusyShaderClean(true);
    try {
      const res = await onCleanShaderCaches(targetIds, staleOnly);
      setBanner({
        dry_run: res.dry_run,
        reboot_required: false,
        message: res.message,
      });
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyShaderClean(false);
    }
  }

  async function handleRefreshShaders() {
    if (busyShaderRefresh) return;
    setErrorMsg(null);
    setBusyShaderRefresh(true);
    try {
      await onRefreshShaderCaches();
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyShaderRefresh(false);
    }
  }

  async function handleRestartNicClick(netCfgInstanceId: string) {
    if (!netCfgInstanceId) return;
    setErrorMsg(null);
    setBusyNicKey(`restart:${netCfgInstanceId}`);
    try {
      const outcome = await onRestartNic(netCfgInstanceId);
      setBanner(outcome);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyNicKey(null);
    }
  }

  async function handlePowerTuningAction(key: string, fn: () => Promise<RegistryActionOutcome>) {
    setErrorMsg(null);
    setBusyPowerKey(key);
    try {
      const outcome = await fn();
      setBanner(outcome);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyPowerKey(null);
    }
  }

  async function handleNicParamChange(
    registrySubkey: string,
    paramName: string,
    value: string
  ) {
    setErrorMsg(null);
    setBusyNicKey(`${registrySubkey}\\${paramName}`);
    try {
      const outcome = await onSetNicParam(registrySubkey, paramName, value);
      setBanner(outcome);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyNicKey(null);
    }
  }

  async function handleOptimizeNicClick(registrySubkey: string) {
    setErrorMsg(null);
    setBusyNicKey(registrySubkey);
    try {
      const outcome = await onOptimizeNic(registrySubkey);
      setBanner(outcome);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyNicKey(null);
    }
  }

  const filteredDevices = useMemo(() => {
    if (filterCat === "all") return devices;
    return devices.filter((d) => d.category === filterCat);
  }, [devices, filterCat]);

  const recommendedFreePCore = useMemo(() => {
    if (!topology || topology.cores.length === 0) return 2;
    const candidate =
      topology.cores.find((c) => c.core_index !== 0 && c.cppc_rank >= 3 && c.core_kind === "p_core") ??
      topology.cores.find((c) => c.core_index !== 0) ??
      topology.cores[0];
    return candidate.threads[0]?.logical_index ?? 2;
  }, [topology]);

  function openAffinityEditor(dev: PciDeviceInfo) {
    setEditingDevice(dev);
    const current = decodeMaskCores(dev.assignment_mask, dev.assignment_mask_hex);
    setSelectedCores(current.length > 0 ? current : [recommendedFreePCore]);
  }

  function toggleCoreSelection(logicalIndex: number) {
    setSelectedCores((prev) =>
      prev.includes(logicalIndex)
        ? prev.filter((c) => c !== logicalIndex)
        : [...prev, logicalIndex].sort((a, b) => a - b)
    );
  }

  async function handleMsiToggle(dev: PciDeviceInfo) {
    if (busyMsiPath !== null) return;
    setErrorMsg(null);
    setBusyMsiPath(dev.registry_path);
    try {
      const next = !(dev.msi_supported ?? false);
      const outcome = await onSetMsiMode(dev.registry_path, next);
      setBanner(outcome);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyMsiPath(null);
    }
  }

  async function handleApplyAffinity(resetDefault: boolean) {
    if (!editingDevice || busyAffinity) return;
    setErrorMsg(null);
    setBusyAffinity(true);
    try {
      const outcome = await onSetAffinity(
        editingDevice.registry_path,
        selectedCores,
        resetDefault
      );
      setBanner(outcome);
      setEditingDevice(null);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyAffinity(false);
    }
  }

  async function handleToggleHags() {
    if (!features || busyFeatureKey !== null) return;
    setErrorMsg(null);
    setBusyFeatureKey("hags");
    try {
      const outcome = await onToggleHags(!(features.hags_enabled ?? false));
      setBanner(outcome);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyFeatureKey(null);
    }
  }

  async function handleToggleGameModeClick() {
    if (!features || busyFeatureKey !== null) return;
    setErrorMsg(null);
    setBusyFeatureKey("gamemode");
    try {
      const outcome = await onToggleGameMode(!(features.game_mode_enabled ?? false));
      setBanner(outcome);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyFeatureKey(null);
    }
  }

  const renderNetworkSections = (alwaysShowNic: boolean) => (
    <>
      <MmcssAndBusPowerSection
        mmcss={mmcssStatus}
        busPower={busPowerStatus}
        features={features}
        busyKey={busyPowerKey}
        t={t}
        onApplyMmcss={(en) => void handlePowerTuningAction("mmcss", () => onApplyMmcss(en))}
        onSetCoreParking={(dis) =>
          void handlePowerTuningAction("parking", () => onSetCoreParking(dis))
        }
        onSetUsbSuspend={(dis) =>
          void handlePowerTuningAction("usb", () => onSetUsbSuspend(dis))
        }
        onSetPcieAspm={(dis) =>
          void handlePowerTuningAction("pcie", () => onSetPcieAspm(dis))
        }
        onToggleGameDvr={(en) =>
          void handlePowerTuningAction("dvr", () => onToggleGameDvr(en))
        }
        onToggleMpo={(dis) =>
          void handlePowerTuningAction("mpo", () => onToggleMpo(dis))
        }
      />
      {(alwaysShowNic || nicAdapters.length > 0) && (
        <NicTuningSection
          nicAdapters={nicAdapters}
          busyNicKey={busyNicKey}
          isEn={isEn}
          t={t}
          onParamChange={handleNicParamChange}
          onOptimize={handleOptimizeNicClick}
          onRestart={handleRestartNicClick}
        />
      )}
      <NetProbeSection
        target={probeTarget}
        busy={probeBusy}
        error={probeError}
        latest={probeLatest}
        baseline={probeBaseline}
        t={t}
        onTargetChange={setProbeTarget}
        onRun={() => void handleRunProbe()}
        onPinBaseline={() => probeLatest && setProbeBaseline(probeLatest)}
        onResetBaseline={() => setProbeBaseline(null)}
      />
    </>
  );

  const shaderSection = (
    <ShaderCacheSection
      shaderCaches={shaderCaches}
      busyClean={busyShaderClean}
      busyRefresh={busyShaderRefresh}
      t={t}
      onRefresh={() => void handleRefreshShaders()}
      onClean={(ids) => void handleCleanShaders(ids)}
    />
  );

  return (
    <div className="space-y-6">
      {/* Gaming Features Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-400">{t("HAGS (GPU Scheduling)", "HAGS (Планирование GPU)")}</span>
            <TechInfoTooltip
              spec={{
                title: "Hardware-Accelerated GPU Scheduling",
                mechanism: t(
                  "Moves GPU command scheduling from the CPU scheduler onto the GPU's dedicated hardware scheduling processor.",
                  "Переносит планирование команд GPU с планировщика CPU на выделенный аппаратный контроллер видеокарты."
                ),
                apiOrKey:
                  "HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers\\HwSchMode (2 = ON, 1 = OFF)",
                safetyNote: t(
                  "Standard Windows driver policy; backed up to Safety Vault before write.",
                  "Стандартная политика драйвера Windows; сохраняется в Safety Vault перед записью."
                ),
              }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span
              className={`text-sm font-semibold ${
                features?.hags_enabled ? "text-emerald-400" : "text-zinc-300"
              }`}
            >
              {features?.hags_enabled === null
                ? t("Unset", "Не задано")
                : features?.hags_enabled
                  ? t("Enabled (HwSchMode=2)", "Включён (HwSchMode=2)")
                  : t("Disabled (HwSchMode=1)", "Выключен (HwSchMode=1)")}
            </span>
            <button
              type="button"
              disabled={busyFeatureKey === "hags"}
              onClick={() => void handleToggleHags()}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-blue-500/50 disabled:opacity-50"
            >
              {busyFeatureKey === "hags" ? t("...", "...") : t("Toggle", "Перекл.")}
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-400">Resizable BAR (Above 4G)</span>
            <TechInfoTooltip
              spec={{
                title: t("PCIe Resizable BAR Detection", "Определение PCIe Resizable BAR"),
                mechanism: t(
                  "Reads allocated PCIe BAR memory ranges via Windows Configuration Manager (CfgMgr32). A range > 256 MB confirms active ReBAR.",
                  "Проверяет выделенные окна памяти PCIe BAR через Windows Configuration Manager (CfgMgr32). Окно > 256 МБ подтверждает активный ReBAR."
                ),
                apiOrKey:
                  "cfgmgr32.dll!CM_Locate_DevNodeW + CM_Get_First_Log_Conf + ResType_MemLarge",
                safetyNote: t("Read-only PCIe bus scan; toggleable in motherboard BIOS.", "Чтение ресурсов шины PCIe; при отключении включается в BIOS."),
              }}
            />
          </div>
          <div className="mt-2">
            <div
              className={`text-sm font-semibold flex items-center gap-1.5 ${
                features?.resizable_bar_enabled ? "text-emerald-400" : "text-amber-300"
              }`}
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {features?.resizable_bar_enabled
                  ? t(`Active (${features.resizable_bar_mb ?? 0} MB BAR)`, `Активен (${features.resizable_bar_mb ?? 0} МБ BAR)`)
                  : t("Default 256 MB / Off", "Стандарт 256 МБ / Выкл")}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 truncate mt-0.5">
              {features?.resizable_bar_gpu ?? t("Primary GPU", "Основная видеокарта")}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-400">{t("Windows Game Mode", "Игровой режим Windows")}</span>
            <TechInfoTooltip
              spec={{
                title: "Windows Game Mode",
                mechanism: t(
                  "Prioritizes active game threads and suppresses background Windows Update tasks during gameplay.",
                  "Повышает приоритет потоков активной игры и подавляет фоновые задачи Windows Update во время сессии."
                ),
                apiOrKey: "HKCU\\Software\\Microsoft\\GameBar\\AutoGameModeEnabled",
                safetyNote: t(
                  "Standard Windows GameBar user policy; backed up to Safety Vault.",
                  "Штатный параметр GameBar пользователя; сохраняется в Safety Vault."
                ),
              }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <div>
              <span
                className={`text-sm font-semibold ${
                  features?.game_mode_enabled ? "text-emerald-400" : "text-zinc-400"
                }`}
              >
                {features?.game_mode_enabled ? t("Enabled", "Включён") : t("Disabled", "Выключен")}
              </span>
              <div className="text-[11px] text-zinc-500 mt-0.5">
                {t("OS foreground focus priority", "Приоритет активного окна ОС")}
              </div>
            </div>
            <button
              type="button"
              disabled={busyFeatureKey === "gamemode"}
              onClick={() => void handleToggleGameModeClick()}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-blue-500/50 disabled:opacity-50"
            >
              {busyFeatureKey === "gamemode" ? t("...", "...") : t("Toggle", "Перекл.")}
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-400">{t("Windowed Optimizations", "Оптимизация в окне")}</span>
            <TechInfoTooltip
              spec={{
                title: t("DXGI Flip Model (Windowed Optimizations)", "DXGI Flip Model (Оптимизация игр в окне)"),
                mechanism: t(
                  "Promotes legacy BitBlt games to DirectFlip / Independent Flip to remove extra DWM compositor frame latency in borderless mode.",
                  "Переводит legacy BitBlt в режим DirectFlip / Independent Flip, убирая лишнюю задержку композитора DWM в окне без рамки."
                ),
                apiOrKey:
                  "HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences\\DirectXUserGlobalSettings",
                safetyNote: t("Read-only DirectX global preference inspection.", "Чтение глобальных параметров DirectX."),
              }}
            />
          </div>
          <div className="mt-2">
            <span
              className={`text-sm font-semibold ${
                features?.windowed_optimizations_enabled ? "text-emerald-400" : "text-amber-300"
              }`}
            >
              {features?.windowed_optimizations_enabled
                ? t("Flip Model active", "Flip Model активен")
                : t("Disabled", "Отключено")}
            </span>
            <div className="text-[11px] text-zinc-500 truncate mt-0.5">
              {features?.windowed_optimizations_note ?? ""}
            </div>
          </div>
        </div>
      </div>

      {/* Feedback / Reboot Banners */}
      <AnimatedBanner
        show={Boolean(banner)}
        tone={banner?.dry_run ? "amber" : "emerald"}
        className="flex items-center justify-between"
      >
        <span className="font-mono">{banner?.message}</span>
        <button type="button" onClick={() => setBanner(null)} className="text-[11px] underline">
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      <AnimatedBanner show={Boolean(errorMsg)} tone="red" className="flex items-center justify-between">
        <span>{errorMsg}</span>
        <button type="button" onClick={() => setErrorMsg(null)} className="text-[11px] underline">
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      {/* Filter & Refresh Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORY_TABS.map((tab) => {
            const active = filterCat === tab.id;
            return (
              <motion.button
                key={tab.id}
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => setFilterCat(tab.id)}
                className={`relative px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  active
                    ? "border-blue-500/50 text-blue-200"
                    : "border-white/[0.08] bg-[#101116] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="gpu-cat-pill"
                    transition={APEX_SPRING}
                    className="absolute inset-0 rounded-lg bg-blue-500/15"
                  />
                )}
                <span className="relative z-10">{t(tab.labelEn, tab.labelRu)}</span>
              </motion.button>
            );
          })}
        </div>

        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.95 }}
          onClick={() => {
            setRescanSpin((n) => n + 1);
            onRefresh();
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-[#101116] px-3 py-1.5 text-xs text-zinc-200 hover:border-zinc-600"
        >
          <motion.span
            key={rescanSpin}
            initial={{ rotate: 0 }}
            animate={{ rotate: rescanSpin > 0 ? 360 : 0 }}
            transition={{ duration: 0.45, ease: APEX_EASE }}
            className="inline-flex"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </motion.span>
          <span>{t("Scan PCIe Bus", "Сканировать шину PCIe")}</span>
        </motion.button>
      </div>

      {/* MMCSS + USB/PCIe Low-Latency Power + NIC Tuning (when Network tab active) */}
      {filterCat === "network" && renderNetworkSections(true)}

      {/* PCIe Devices Grid */}
      <div className="space-y-3">
        {filteredDevices.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#101116] p-6 text-center text-xs text-zinc-500">
            {devices.length === 0
              ? t(
                  "No PCIe devices detected — click «Scan PCIe Bus» to rescan hardware.",
                  "Устройства PCIe не обнаружены — нажмите «Сканировать шину PCIe»."
                )
              : t(
                  "No PCIe devices match this category filter.",
                  "Нет устройств PCIe в выбранной категории."
                )}
          </div>
        ) : (
          filteredDevices.map((dev, index) => {
            const assignmentBig = parseMaskBigInt(dev.assignment_mask, dev.assignment_mask_hex);
            const activeBig = parseMaskBigInt(dev.active_target_mask, dev.active_target_mask_hex);
            const overrideCores = decodeMaskCores(dev.assignment_mask, dev.assignment_mask_hex);
            const temporalCores = decodeMaskCores(dev.active_target_mask, dev.active_target_mask_hex);
            const rebootPending =
              dev.device_policy === 4 &&
              assignmentBig !== null &&
              (activeBig === null || assignmentBig !== activeBig);
            const core0Warning =
              (dev.device_policy === 4 && overrideCores.includes(0)) ||
              (dev.device_policy !== 4 &&
                dev.device_policy !== 5 &&
                dev.device_policy !== 3 &&
                temporalCores.length > 0 &&
                temporalCores.every((c) => c === 0));

            return (
              <motion.div
                key={dev.pnp_instance_id}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, delay: Math.min(index * 0.025, 0.15), ease: APEX_EASE }}
                className={`rounded-xl border p-4 bg-[#101116] apex-card-hover ${
                  dev.is_discrete_gpu ? "border-blue-500/35" : "border-white/[0.08]"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <CategoryIcon cat={dev.category} />
                      <span className="text-sm font-semibold text-zinc-100 break-words min-w-0">
                        {dev.name}
                      </span>
                      {dev.is_discrete_gpu && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-blue-500/15 text-blue-300 border border-blue-500/30">
                          {t("Discrete GPU", "Дискретный GPU")}
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-zinc-800 text-zinc-400">
                        VEN_{dev.vendor_id} · DEV_{dev.device_id} · {dev.service || "pci"}
                      </span>
                      {dev.pcie_link_width != null && (
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                            dev.pcie_max_link_width != null && dev.pcie_link_width < dev.pcie_max_link_width
                              ? "border-amber-500/40 bg-amber-500/12 text-amber-300"
                              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                          }`}
                          title={
                            dev.pcie_max_link_width != null
                              ? `PCIe Gen${dev.pcie_link_speed ?? "?"} x${dev.pcie_link_width} / Max Gen${dev.pcie_max_link_speed ?? "?"} x${dev.pcie_max_link_width}`
                              : undefined
                          }
                        >
                          PCIe{dev.pcie_link_speed ? ` Gen${dev.pcie_link_speed}` : ""} x{dev.pcie_link_width}
                          {dev.pcie_max_link_width != null && dev.pcie_link_width < dev.pcie_max_link_width
                            ? ` / x${dev.pcie_max_link_width}`
                            : ""}
                        </span>
                      )}
                      {dev.driver_version && (
                        <span
                          className="px-1.5 py-0.5 rounded bg-zinc-800/90 text-[10px] font-mono text-zinc-400"
                          title={t("Installed Windows driver version", "Версия установленного драйвера Windows")}
                        >
                          drv {dev.driver_version}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-500 truncate">
                      {dev.pnp_instance_id} {dev.location ? `· ${dev.location}` : ""}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 max-w-full min-w-0">
                    {/* MSI Mode toggle */}
                    <div className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-1.5">
                      <span className="text-xs text-zinc-300">MSI Mode</span>
                      <button
                        type="button"
                        disabled={busyMsiPath === dev.registry_path}
                        onClick={() => void handleMsiToggle(dev)}
                        className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold border transition disabled:opacity-50 ${
                          dev.msi_supported
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : "border-zinc-700 bg-zinc-800 text-zinc-400"
                        }`}
                      >
                        {busyMsiPath === dev.registry_path
                          ? "..."
                          : dev.msi_supported
                            ? t("ON", "ВКЛ")
                            : dev.msi_supported === false
                              ? t("OFF", "ВЫКЛ")
                              : t("UNSET", "НЕ ЗАДАНО")}
                      </button>
                      <TechInfoTooltip
                        spec={{
                          title: "MSI Mode (Message Signaled Interrupts)",
                          mechanism: t(
                            "Switches the PCIe device from legacy shared line-based IRQs to dedicated Message Signaled Interrupts to cut DPC latency.",
                            "Переключает устройство PCIe со старых разделяемых прерываний IRQ на выделенные Message Signaled Interrupts, снижая DPC-задержку."
                          ),
                          apiOrKey: `HKLM\\${dev.registry_path}\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties\\MSISupported`,
                          safetyNote: t(
                            "Backed up to Safety Vault before write. Reboot required.",
                            "Бэкап в Safety Vault до записи. Требуется перезагрузка."
                          ),
                        }}
                      />
                    </div>

                    {/* Interrupt Affinity Button */}
                    <div className="flex items-center gap-1.5 max-w-full min-w-0">
                      <button
                        type="button"
                        onClick={() => openAffinityEditor(dev)}
                        title={
                          dev.device_policy === 4 && overrideCores.length > 0
                            ? `IRQ: CPU ${overrideCores.join(", ")}`
                            : undefined
                        }
                        className="inline-flex items-center gap-1.5 max-w-full min-w-0 rounded-lg border border-blue-500/35 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-500/20"
                      >
                        <Cpu className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {dev.device_policy === 4 && overrideCores.length > 0
                            ? overrideCores.length > 4
                              ? `IRQ: CPU ${overrideCores.slice(0, 4).join(",")} +${overrideCores.length - 4}`
                              : `IRQ: CPU ${overrideCores.join(",")}`
                            : t("Configure IRQ", "Настроить IRQ")}
                        </span>
                      </button>
                      <TechInfoTooltip
                        spec={{
                          title: t("Interrupt Affinity Routing", "Привязка прерываний (Interrupt Affinity)"),
                          mechanism: t(
                            "Steers device DPC/ISR interrupts away from CPU 0 onto chosen physical P-Cores using DevicePolicy=4 (IrqPolicySpecifiedProcessors).",
                            "Направляет DPC/ISR-прерывания устройства с CPU 0 на выбранные физические P-ядра через DevicePolicy=4 (IrqPolicySpecifiedProcessors)."
                          ),
                          apiOrKey: `HKLM\\${dev.registry_path}\\Device Parameters\\Interrupt Management\\Affinity Policy`,
                          safetyNote: t(
                            "Auto-backed up before write. Applies after reboot.",
                            "Автобэкап до записи. Применяется после перезагрузки."
                          ),
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Current Temporal Routing Info */}
                <div className="mt-3 pt-2.5 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-zinc-400">
                    <span>
                      {t("Policy:", "Политика:")}{" "}
                      <span className="text-zinc-200">
                        {formatDevicePolicy(dev.device_policy, isEn)}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 flex-wrap">
                      {t("Active mask:", "Активная маска:")}{" "}
                      <span className="text-zinc-200">
                        {activeBig !== null
                          ? `${formatMaskHex(activeBig)} (${formatThreadCount(temporalCores.length, isEn)})`
                          : t("Dynamic", "Динамическая")}
                      </span>
                      {rebootPending && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px]">
                          {t("Reboot pending", "Ожидает рестарта")}
                        </span>
                      )}
                    </span>
                    {dev.message_limit !== null && (
                      <span>
                        {t("MSI limit:", "Лимит MSI:")} <span className="text-zinc-200">{dev.message_limit}</span>
                      </span>
                    )}
                  </div>

                  {core0Warning && (
                    <span className="inline-flex items-center gap-1 text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      {t(
                        "Routed through CPU 0 — recommend moving to a free P-Core",
                        "Обнаружен маршрут через CPU 0 — рекомендуем перенести на свободное P-ядро"
                      )}
                    </span>
                  )}
                </div>
              </motion.div>
            );
          })
        )}
      </div>

      {/* MMCSS, USB/PCIe Power & Network Adapter (NIC) Section (below PCIe in All Devices tab) */}
      {filterCat === "all" && (
        <>
          {renderNetworkSections(false)}
          {shaderSection}
        </>
      )}

      {filterCat === "gpu" && shaderSection}

      {/* Animated Interrupt Affinity Modal */}
      <AnimatedModal
        open={Boolean(editingDevice)}
        onClose={() => setEditingDevice(null)}
        maxWidthClass="max-w-xl"
      >
        {editingDevice && (
          <div className="space-y-4">
            <div className="flex items-start justify-between border-b border-white/[0.08] pb-3 gap-3">
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-wider text-blue-400 font-semibold">
                  {t("Interrupt Affinity Policy (IRQ)", "Настройка прерываний (IRQ Affinity)")}
                </div>
                <h3 className="text-base font-semibold text-zinc-100 mt-0.5 break-words">
                  {editingDevice.name}
                </h3>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {t(
                    "Select logical CPU cores to handle hardware interrupts for this device.",
                    "Выберите логические ядра CPU для обработки аппаратных прерываний устройства."
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingDevice(null)}
                className="text-xs text-zinc-400 hover:text-zinc-100"
              >
                {t("Close", "Закрыть")}
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <motion.button
                type="button"
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96 }}
                onClick={() => setSelectedCores([recommendedFreePCore])}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {t(
                    `Recommended free P-Core (CPU ${recommendedFreePCore})`,
                    `Рекомендуемое свободное P-ядро (CPU ${recommendedFreePCore})`
                  )}
                </span>
              </motion.button>
              <span className="text-xs font-mono text-zinc-400">
                {t("Mask:", "Маска:")} 0x
                {selectedCores
                  .reduce((acc, c) => acc | (1n << BigInt(c)), 0n)
                  .toString(16)
                  .toUpperCase()}
              </span>
            </div>

            <AnimatePresence initial={false}>
              {selectedCores.includes(0) && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: APEX_EASE }}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center gap-2"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    {t(
                      "Warning: CPU 0 handles OS system timers. Moving GPU interrupts to another physical P-Core usually lowers DPC latency.",
                      "Предупреждение: CPU 0 обрабатывает системные таймеры ОС. Перенос прерываний GPU на другое физическое P-ядро обычно снижает DPC-задержку."
                    )}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>

            {(topology?.cores ?? []).length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#0b0c10] p-5 text-center text-xs text-zinc-500">
                {t(
                  "CPU topology is unavailable — refresh CPU Cores before configuring IRQ affinity.",
                  "Топология CPU недоступна — обновите раздел «Ядра CPU» перед настройкой IRQ."
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 max-h-64 overflow-y-auto">
                {(topology?.cores ?? []).map((core) =>
                  core.threads.map((th) => {
                    const active = selectedCores.includes(th.logical_index);
                    return (
                      <motion.button
                        key={th.logical_index}
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        onClick={() => toggleCoreSelection(th.logical_index)}
                        className={`rounded-lg border px-2.5 py-2 text-left text-xs font-mono ${
                          active
                            ? "border-blue-400 bg-blue-500/20 text-blue-100 shadow-[0_0_12px_rgba(59,130,246,0.2)]"
                            : "border-white/[0.08] bg-[#0b0c10] text-zinc-400 hover:border-zinc-700"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span>CPU {th.logical_index}</span>
                          {core.is_golden && <span className="text-amber-400 text-[10px]">★</span>}
                        </div>
                        <div className="text-[10px] text-zinc-500 mt-0.5">
                          {t(
                            `Core #${core.display_index ?? core.core_index}`,
                            `Ядро #${core.display_index ?? core.core_index}`
                          )}{" "}
                          · {th.is_smt ? "SMT" : t("Phys", "Физ")}
                        </div>
                      </motion.button>
                    );
                  })
                )}
              </div>
            )}

            <div className="flex items-center justify-between pt-3 border-t border-white/[0.08]">
              <button
                type="button"
                disabled={busyAffinity}
                onClick={() => void handleApplyAffinity(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-600 disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t("Reset OS Default", "Сбросить в стандарт ОС")}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingDevice(null)}
                  className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300"
                >
                  {t("Cancel", "Отмена")}
                </button>
                <button
                  type="button"
                  disabled={
                    busyAffinity ||
                    selectedCores.length === 0 ||
                    (topology?.cores.length ?? 0) === 0
                  }
                  onClick={() => void handleApplyAffinity(false)}
                  className="rounded-lg bg-blue-500/25 border border-blue-500/50 px-4 py-1.5 text-xs font-semibold text-blue-100 hover:bg-blue-500/35 disabled:opacity-40"
                >
                  {busyAffinity ? t("Applying...", "Применение...") : t("Apply Policy", "Применить политику")}
                </button>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}

interface MmcssAndBusPowerSectionProps {
  mmcss: MmcssStatus | null;
  busPower: BusPowerStatus | null;
  features: GamingFeaturesStatus | null;
  busyKey: string | null;
  t: (en: string, ru: string) => string;
  onApplyMmcss: (enableGaming: boolean) => void;
  onSetCoreParking: (disableParking: boolean) => void;
  onSetUsbSuspend: (disable: boolean) => void;
  onSetPcieAspm: (disableAspm: boolean) => void;
  onToggleGameDvr: (enableDvr: boolean) => void;
  onToggleMpo: (disableMpo: boolean) => void;
}

function MmcssAndBusPowerSection({
  mmcss,
  busPower,
  features,
  busyKey,
  t,
  onApplyMmcss,
  onSetCoreParking,
  onSetUsbSuspend,
  onSetPcieAspm,
  onToggleGameDvr,
  onToggleMpo,
}: MmcssAndBusPowerSectionProps) {
  const mmcssOptimal = Boolean(mmcss?.is_optimal);
  const parkingOptimal = Boolean(busPower?.core_parking_optimal);
  const usbOptimal = Boolean(busPower?.usb_optimal);
  const pcieOptimal = Boolean(busPower?.pcie_optimal);
  const dvrDisabled = !features?.game_dvr_enabled;
  const mpoDisabled = Boolean(features?.mpo_disabled);

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-emerald-400" />
          <h2 className="apex-card-title text-sm text-zinc-100">
            {t(
              "MMCSS, Core Parking, Display & Low-Latency Power",
              "MMCSS, парковка ядер, дисплей и питание шин"
            )}
          </h2>
          <span className="apex-micro-badge text-emerald-300">WINDOWS 10/11</span>
        </div>
        <p className="text-xs text-zinc-400">
          {t(
            "Eliminates multimedia throttling, core/USB/PCIe micro-sleep, and background capture lag.",
            "Убирает лимит сетевых пакетов, парковку ядер, сон USB/PCIe и фоновую запись GameDVR."
          )}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {/* MMCSS Card */}
        <div
          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
            mmcssOptimal ? "border-emerald-500/30 bg-emerald-500/[0.04]" : "border-white/[0.08] bg-[#0b0c10]"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("MMCSS & Net Throttling", "MMCSS и Net Throttling")}
                </span>
                <TechInfoTooltip
                  spec={{
                    title: "MMCSS & NetworkThrottlingIndex",
                    mechanism: t(
                      "Disables Windows multimedia packet throttling (0xFFFFFFFF) and elevates Tasks\\Games scheduling priority.",
                      "Отключает лимит сетевых пакетов мультимедиа (0xFFFFFFFF) и повышает приоритет Tasks\\Games."
                    ),
                    apiOrKey:
                      "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile",
                    safetyNote: t(
                      "Backed up to Safety Vault; 1-click revert restores Windows defaults.",
                      "Автобэкап в Safety Vault; откат возвращает стандарт Windows."
                    ),
                  }}
                />
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-1">
                {t("Throttling:", "Лимит:")}{" "}
                <span className="text-zinc-200">
                  {mmcss?.network_throttling_index === 0xffffffff
                    ? t("Disabled (0xFFFFFFFF)", "Откл. (0xFFFFFFFF)")
                    : mmcss?.network_throttling_index ?? "10"}
                </span>{" "}
                · {t("Games Prio:", "Приоритет:")}{" "}
                <span className="text-zinc-200">
                  {mmcss?.game_priority ?? "—"} ({mmcss?.scheduling_category ?? "Medium"})
                </span>
              </div>
            </div>
            <span
              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                mmcssOptimal
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-300"
              }`}
            >
              {mmcssOptimal ? t("Optimal", "Оптимально") : t("Default", "Стандарт")}
            </span>
          </div>

          <button
            type="button"
            disabled={busyKey === "mmcss"}
            onClick={() => onApplyMmcss(!mmcssOptimal)}
            className={`w-full rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
              mmcssOptimal
                ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600"
                : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
            }`}
          >
            {busyKey === "mmcss"
              ? t("Applying...", "Применение...")
              : mmcssOptimal
                ? t("Restore Default", "Вернуть стандарт")
                : t("Optimize MMCSS", "Оптимизировать MMCSS")}
          </button>
        </div>

        {/* USB Selective Suspend Card */}
        <div
          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
            usbOptimal ? "border-emerald-500/30 bg-emerald-500/[0.04]" : "border-white/[0.08] bg-[#0b0c10]"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("USB Selective Suspend (AC)", "Временное откл. USB (сеть)")}
                </span>
                <TechInfoTooltip
                  spec={{
                    title: "USB Selective Suspend (powrprof.dll)",
                    mechanism: t(
                      "Prevents Windows from suspending idle USB root hub ports, eliminating stutters on 4K/8K mice and DACs.",
                      "Запрещает ОС усыплять USB-порты, убирая микрофризы 4K/8K мышей и щелчки USB-ЦАП."
                    ),
                    apiOrKey:
                      "powrprof.dll!PowerWriteACValueIndex (2a737441-... / 48e6b7a6-... = 0)",
                    safetyNote: t(
                      "Standard Windows power plan setting; applies immediately.",
                      "Штатная настройка схемы питания Windows; применяется мгновенно."
                    ),
                  }}
                />
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-1">
                {usbOptimal
                  ? t("Disabled (Always Active)", "Запрещено (всегда активен)")
                  : busPower?.usb_selective_suspend_ac === 1
                    ? t("Enabled (Power Saving)", "Разрешено (энергосбережение)")
                    : t("Unknown", "Не определено")}
              </div>
            </div>
            <span
              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                usbOptimal
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-300"
              }`}
            >
              {usbOptimal ? t("OFF · Optimal", "ВЫКЛ · Оптим.") : t("ON", "ВКЛ")}
            </span>
          </div>

          <button
            type="button"
            disabled={busyKey === "usb"}
            onClick={() => onSetUsbSuspend(!usbOptimal)}
            className={`w-full rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
              usbOptimal
                ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600"
                : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
            }`}
          >
            {busyKey === "usb"
              ? t("Applying...", "Применение...")
              : usbOptimal
                ? t("Re-enable Suspend", "Включить обратно")
                : t("Disable USB Suspend", "Отключить сон USB")}
          </button>
        </div>

        {/* PCIe ASPM Card */}
        <div
          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
            pcieOptimal ? "border-emerald-500/30 bg-emerald-500/[0.04]" : "border-white/[0.08] bg-[#0b0c10]"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("PCIe ASPM Link Power (AC)", "PCIe ASPM питание связи")}
                </span>
                <TechInfoTooltip
                  spec={{
                    title: "PCI Express Link State Power Management",
                    mechanism: t(
                      "Keeps PCIe GPU/NVMe links out of L0s/L1 low-power wake latency states when plugged into AC power.",
                      "Не даёт шинам PCIe (видеокарта/NVMe) уходить в сонные состояния L0s/L1 при питании от сети."
                    ),
                    apiOrKey:
                      "powrprof.dll!PowerWriteACValueIndex (SUB_PCIEXPRESS / ASPM = 0)",
                    safetyNote: t(
                      "Standard Windows power policy toggle; applies immediately without reboot.",
                      "Штатный параметр питания Windows; применяется сразу без перезагрузки."
                    ),
                  }}
                />
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-1">
                {pcieOptimal
                  ? t("Off (Full Link Ready)", "Откл. (мгновенный отклик)")
                  : busPower?.pcie_aspm_ac === 2
                    ? t("Maximum Power Savings", "Макс. энергосбережение")
                    : busPower?.pcie_aspm_ac === 1
                      ? t("Moderate Power Savings", "Умеренное энергосбережение")
                      : t("Unknown", "Не определено")}
              </div>
            </div>
            <span
              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                pcieOptimal
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-300"
              }`}
            >
              {pcieOptimal ? t("OFF · Optimal", "ВЫКЛ · Оптим.") : t("Saving", "Эконом.")}
            </span>
          </div>

          <button
            type="button"
            disabled={busyKey === "pcie"}
            onClick={() => onSetPcieAspm(!pcieOptimal)}
            className={`w-full rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
              pcieOptimal
                ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600"
                : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
            }`}
          >
            {busyKey === "pcie"
              ? t("Applying...", "Применение...")
              : pcieOptimal
                ? t("Restore Moderate ASPM", "Вернуть умеренный ASPM")
                : t("Turn OFF PCIe ASPM", "Отключить PCIe ASPM")}
          </button>
        </div>

        {/* CPU Core Parking Card */}
        <div
          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
            parkingOptimal ? "border-emerald-500/30 bg-emerald-500/[0.04]" : "border-white/[0.08] bg-[#0b0c10]"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("CPU Core Parking (AC)", "Парковка ядер CPU (сеть)")}
                </span>
                <TechInfoTooltip
                  spec={{
                    title: "CPU Core Parking (CPMINCORES)",
                    mechanism: t(
                      "Sets minimum unparked logical processors to 100% on AC power so sudden game bursts do not stall waking parked cores.",
                      "Удерживает 100% ядер активными (без парковки) при питании от сети, убирая микрофризы пробуждения ядер."
                    ),
                    apiOrKey:
                      "powrprof.dll!PowerWriteACValueIndex (SUB_PROCESSOR / CPMINCORES = 100)",
                    safetyNote: t(
                      "Standard Windows power policy setting; takes effect immediately.",
                      "Штатная настройка схемы питания Windows; применяется мгновенно."
                    ),
                  }}
                />
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-1">
                {busPower?.core_parking_min_cores_ac !== null &&
                busPower?.core_parking_min_cores_ac !== undefined
                  ? `${t("Min Unparked:", "Мин. активных:")} ${busPower.core_parking_min_cores_ac}%`
                  : t("Unknown", "Не определено")}
              </div>
            </div>
            <span
              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                parkingOptimal
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-300"
              }`}
            >
              {parkingOptimal ? t("100% · Optimal", "100% · Оптим.") : t("Parking", "Парковка")}
            </span>
          </div>

          <button
            type="button"
            disabled={busyKey === "parking"}
            onClick={() => onSetCoreParking(!parkingOptimal)}
            className={`w-full rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
              parkingOptimal
                ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600"
                : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
            }`}
          >
            {busyKey === "parking"
              ? t("Applying...", "Применение...")
              : parkingOptimal
                ? t("Allow Parking (10%)", "Разрешить парковку (10%)")
                : t("Unpark All Cores (100%)", "Разбудить все ядра (100%)")}
          </button>
        </div>

        {/* GameDVR Background Recording Card */}
        <div
          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
            dvrDisabled ? "border-emerald-500/30 bg-emerald-500/[0.04]" : "border-white/[0.08] bg-[#0b0c10]"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("GameDVR Background Capture", "Фоновая запись GameDVR")}
                </span>
                <TechInfoTooltip
                  spec={{
                    title: "Windows GameDVR / AppCapture",
                    mechanism: t(
                      "Disables silent Xbox Game Bar background frame capture so it stops consuming 3-8% GPU and VRAM bandwidth.",
                      "Отключает скрытую фоновую запись Xbox Game Bar, освобождая 3-8% ресурсов GPU и убирая лишнюю задержку вывода."
                    ),
                    apiOrKey:
                      "HKCU\\System\\GameConfigStore\\GameDVR_Enabled + HKCU\\...\\GameDVR\\AppCaptureEnabled",
                    safetyNote: t(
                      "Backed up to Safety Vault; 1-click revert restores original setting.",
                      "Бэкап в Safety Vault; откат возвращает исходное значение."
                    ),
                  }}
                />
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-1">
                {dvrDisabled
                  ? t("Disabled (Zero GPU Overhead)", "Выкл. (без нагрузки GPU)")
                  : t("Active (Recording Ready)", "Вкл. (фоновый захват)")}
              </div>
            </div>
            <span
              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                dvrDisabled
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-300"
              }`}
            >
              {dvrDisabled ? t("OFF · Optimal", "ВЫКЛ · Оптим.") : t("ON", "ВКЛ")}
            </span>
          </div>

          <button
            type="button"
            disabled={busyKey === "dvr"}
            onClick={() => onToggleGameDvr(dvrDisabled)}
            className={`w-full rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
              dvrDisabled
                ? "border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600"
                : "border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25"
            }`}
          >
            {busyKey === "dvr"
              ? t("Applying...", "Применение...")
              : dvrDisabled
                ? t("Re-enable GameDVR", "Включить GameDVR")
                : t("Disable GameDVR", "Отключить GameDVR")}
          </button>
        </div>

        {/* Windows MPO (Multi-Plane Overlay) Card */}
        <div
          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
            mpoDisabled ? "border-blue-500/30 bg-blue-500/[0.04]" : "border-white/[0.08] bg-[#0b0c10]"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Windows MPO (DWM Overlay)", "Windows MPO (Оверлей DWM)")}
                </span>
                <TechInfoTooltip
                  spec={{
                    title: "Multi-Plane Overlay (OverlayTestMode=5)",
                    mechanism: t(
                      "Optional NVIDIA/AMD workaround: disables DWM Multi-Plane Overlay to cure black flashes, alt-tab lag, or borderless stutters on multi-monitor setups.",
                      "Опционально для NVIDIA/AMD: отключает Multi-Plane Overlay (DWM), убирая статтеры в окне без рамки и при разных герцовках мониторов."
                    ),
                    apiOrKey: "HKLM\\SOFTWARE\\Microsoft\\Windows\\DWM\\OverlayTestMode = 5",
                    safetyNote: t(
                      "Backed up in Safety Vault. Requires Windows reboot to toggle.",
                      "Сохраняется в Safety Vault. Изменение требует перезагрузки Windows."
                    ),
                  }}
                />
              </div>
              <div className="text-[11px] font-mono text-zinc-400 mt-1">
                {mpoDisabled
                  ? t("Disabled (OverlayTestMode=5)", "Откл. (OverlayTestMode=5)")
                  : t("OS Default (Active)", "Стандарт ОС (Активен)")}
              </div>
            </div>
            <span
              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                mpoDisabled
                  ? "border-blue-500/35 bg-blue-500/15 text-blue-300"
                  : "border-zinc-700 bg-zinc-900 text-zinc-400"
              }`}
            >
              {mpoDisabled ? t("MPO OFF", "MPO ВЫКЛ") : t("Optional", "Опционально")}
            </span>
          </div>

          <button
            type="button"
            disabled={busyKey === "mpo"}
            onClick={() => onToggleMpo(!mpoDisabled)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-blue-500/50 disabled:opacity-50"
          >
            {busyKey === "mpo"
              ? t("Applying...", "Применение...")
              : mpoDisabled
                ? t("Restore Default MPO", "Вернуть стандартный MPO")
                : t("Disable MPO (Reboot)", "Отключить MPO (Рестарт)")}
          </button>
        </div>
      </div>
    </div>
  );
}

interface NicTuningSectionProps {
  nicAdapters: NetworkAdapterInfo[];
  busyNicKey: string | null;
  isEn: boolean;
  t: (en: string, ru: string) => string;
  onParamChange: (registrySubkey: string, paramName: string, value: string) => Promise<void>;
  onOptimize: (registrySubkey: string) => Promise<void>;
  onRestart: (netCfgInstanceId: string) => Promise<void>;
}

function NicTuningSection({
  nicAdapters,
  busyNicKey,
  isEn,
  t,
  onParamChange,
  onOptimize,
  onRestart,
}: NicTuningSectionProps) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 text-indigo-400" />
            <h2 className="apex-card-title text-sm text-zinc-100">
              {t("Network Adapter (NIC) Low-Latency Tuning", "Тонкая настройка сетевого адаптера (NIC)")}
            </h2>
            <span className="apex-micro-badge text-indigo-300">SAFETY VAULT</span>
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            {t(
              "Changes are automatically backed up in Safety Vault and take effect after reconnecting the adapter or restarting Windows.",
              "Изменения сохраняются в Safety Vault и вступают в силу после переподключения адаптера или перезагрузки Windows."
            )}
          </p>
        </div>
      </div>

      {nicAdapters.length === 0 ? (
        <div className="rounded-lg border border-white/[0.06] bg-[#0b0c10] px-4 py-3 text-xs text-zinc-500">
          {t("No physical network adapters detected.", "Физические сетевые адаптеры не обнаружены.")}
        </div>
      ) : (
        <div className="space-y-4">
          {nicAdapters.map((adapter) => {
            const nonOptimalCount = adapter.params.filter((p) => !p.is_optimal).length;
            const adapterBusy = busyNicKey === adapter.registry_subkey;

            return (
              <div
                key={adapter.registry_subkey}
                className="rounded-xl border border-white/[0.08] bg-[#0b0c10] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="text-sm font-semibold text-zinc-100 break-words min-w-0">
                        {adapter.name}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-zinc-800 text-zinc-400">
                        {adapter.index_key}
                      </span>
                      {adapter.params.length > 0 && nonOptimalCount === 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                          <CheckCircle2 className="h-3 w-3" />
                          {t("Optimal", "Оптимально")}
                        </span>
                      )}
                    </div>
                    {adapter.component_id && (
                      <div className="text-[11px] font-mono text-zinc-500 truncate mt-0.5">
                        {adapter.component_id}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <motion.button
                      type="button"
                      whileHover={{ y: -1 }}
                      whileTap={{ scale: 0.96 }}
                      disabled={
                        !adapter.net_cfg_instance_id ||
                        adapterBusy ||
                        busyNicKey === `restart:${adapter.net_cfg_instance_id}`
                      }
                      onClick={() => void onRestart(adapter.net_cfg_instance_id)}
                      title={
                        adapter.net_cfg_instance_id
                          ? t(
                              "Restart network adapter to apply NIC tweaks immediately",
                              "Переподключить сетевой адаптер, чтобы сразу применить настройки"
                            )
                          : t("Adapter GUID unavailable", "GUID адаптера недоступен")
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/12 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20 disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          busyNicKey === `restart:${adapter.net_cfg_instance_id}`
                            ? "animate-spin"
                            : ""
                        }`}
                      />
                      <span>{t("Reconnect Adapter", "Переподключить")}</span>
                    </motion.button>

                    {adapter.params.length > 0 && nonOptimalCount > 0 && (
                      <motion.button
                        type="button"
                        whileHover={{ y: -1 }}
                        whileTap={{ scale: 0.96 }}
                        disabled={adapterBusy}
                        onClick={() => void onOptimize(adapter.registry_subkey)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>
                          {adapterBusy
                            ? t("Applying...", "Применение...")
                            : t(
                                `Optimize NIC (${nonOptimalCount})`,
                                `Оптимизировать NIC (${nonOptimalCount})`
                              )}
                        </span>
                      </motion.button>
                    )}
                  </div>
                </div>

                {adapter.params.length === 0 ? (
                  <div className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.06] bg-[#101116] px-2.5 py-1 text-[11px] text-zinc-500">
                    {t(
                      "Driver exposes no Ethernet interrupt moderation or EEE power-saving keys.",
                      "Драйвер не предоставляет Ethernet-параметров модерации прерываний и EEE."
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                    {adapter.params.map((param) => {
                      const paramBusy = busyNicKey === `${adapter.registry_subkey}\\${param.key_name}`;
                      const label = isEn ? param.label_en : param.label_ru;
                      const desc = isEn ? param.description_en : param.description_ru;

                      return (
                        <div
                          key={param.key_name}
                          className={`rounded-lg border p-3 flex flex-col justify-between gap-2.5 ${
                            param.is_optimal
                              ? "border-emerald-500/25 bg-emerald-500/[0.04]"
                              : "border-white/[0.08] bg-[#101116]"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-semibold text-zinc-100 truncate">
                                  {label}
                                </span>
                                <TechInfoTooltip
                                  spec={{
                                    title: `${label} (${param.key_name})`,
                                    mechanism: desc,
                                    apiOrKey: `HKLM\\${adapter.registry_subkey}\\${param.key_name}`,
                                    safetyNote: t(
                                      "Backed up in Safety Vault; 1-click revert restores default.",
                                      "Бэкап в Safety Vault; откат возвращает исходное значение."
                                    ),
                                  }}
                                />
                              </div>
                              <div className="text-[10px] font-mono text-zinc-500">
                                {param.key_name}
                              </div>
                            </div>

                            <span
                              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                                param.is_optimal
                                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                                  : "border-amber-500/35 bg-amber-500/10 text-amber-300"
                              }`}
                            >
                              {param.is_optimal
                                ? t("Low-Latency", "Низк. задерж.")
                                : t("Default", "Стандарт")}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <select
                              aria-label={label}
                              value={param.current_value}
                              disabled={paramBusy || adapterBusy}
                              onChange={(e) =>
                                void onParamChange(
                                  adapter.registry_subkey,
                                  param.key_name,
                                  e.target.value
                                )
                              }
                              className="flex-1 min-w-0 rounded-md border border-zinc-700 bg-[#090A0D] px-2 py-1 text-xs text-zinc-100 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                            >
                              {!param.options.some((o) => o.value === param.current_value) &&
                                param.current_value !== "" && (
                                  <option value={param.current_value}>
                                    {param.current_value}
                                  </option>
                                )}
                              {param.options.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label} ({opt.value})
                                </option>
                              ))}
                            </select>

                            {!param.is_optimal && (
                              <button
                                type="button"
                                disabled={paramBusy || adapterBusy}
                                onClick={() =>
                                  void onParamChange(
                                    adapter.registry_subkey,
                                    param.key_name,
                                    param.recommended_value
                                  )
                                }
                                className="shrink-0 rounded-md border border-blue-500/40 bg-blue-500/15 px-2 py-1 text-[11px] font-medium text-blue-200 hover:bg-blue-500/25 disabled:opacity-50"
                              >
                                {t("Set Optimal", "Оптим.")}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface ShaderCacheSectionProps {
  shaderCaches: ShaderCacheSummary | null;
  busyClean: boolean;
  busyRefresh: boolean;
  t: (en: string, ru: string) => string;
  onRefresh: () => void;
  onClean: (targetIds?: string[], staleOnly?: boolean) => void;
}

function ShaderCacheSection({
  shaderCaches,
  busyClean,
  busyRefresh,
  t,
  onRefresh,
  onClean,
}: ShaderCacheSectionProps) {
  const entries = shaderCaches?.entries ?? [];
  const totalMb = shaderCaches?.total_mb ?? 0;
  const staleMb = shaderCaches?.total_stale_mb ?? 0;
  const staleFiles = shaderCaches?.total_stale_files ?? 0;
  const diskFreeGb = shaderCaches?.disk_free_gb ?? null;
  const diskLow = Boolean(shaderCaches?.disk_low_warning);

  return (
    <div id="shader-cache-section" className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <HardDrive className="h-4 w-4 text-blue-400" />
            <h2 className="apex-card-title text-sm text-zinc-100">
              {t("Smart GPU Shader Cache Manager", "Умный менеджер кэша шейдеров GPU")}
            </h2>
            <span className="apex-micro-badge text-blue-300">
              {totalMb.toFixed(1)} {t("MB", "МБ")}
            </span>
            {staleFiles > 0 && (
              <span className="apex-micro-badge px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                {t("Stale", "Устаревш.")}: {staleMb.toFixed(1)} {t("MB", "МБ")} ({staleFiles})
              </span>
            )}
            {diskFreeGb !== null && (
              <span
                className={`apex-micro-badge px-1.5 py-0.5 rounded border ${
                  diskLow
                    ? "bg-amber-500/15 text-amber-200 border-amber-500/40"
                    : "bg-zinc-900 text-zinc-400 border-zinc-700"
                }`}
              >
                {diskFreeGb.toFixed(1)} GB {t("free", "своб.")}
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            {t(
              "Distinguishes stale/pre-driver-update caches from active game shaders. Clean Stale Only reclaims space without triggering fresh shader compilation stutters.",
              "Отделяет устаревший кэш (старше 30 дней или прошлого драйвера) от свежего. Очистка только устаревших не вызывает повторную компиляцию шейдеров."
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.96 }}
            disabled={busyRefresh || busyClean}
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-[#0b0c10] px-3 py-1.5 text-xs text-zinc-200 hover:border-zinc-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyRefresh ? "animate-spin" : ""}`} />
            <span>{t("Refresh", "Обновить")}</span>
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.96 }}
            disabled={busyClean || staleFiles <= 0}
            onClick={() => onClean(undefined, true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>
              {busyClean
                ? t("Cleaning...", "Очистка...")
                : t("Clean Stale Only", "Только устаревшие")}
            </span>
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.96 }}
            disabled={busyClean || totalMb <= 0}
            onClick={() => onClean(undefined, false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/45 bg-blue-500/15 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-500/25 disabled:opacity-40"
          >
            <span>{t("Clean All", "Очистить всё")}</span>
          </motion.button>
        </div>
      </div>

      {diskLow && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t(
              "Low free disk space (< 15 GB) on %LOCALAPPDATA% drive can force GPU drivers to evict compiled shaders and cause recurring stutters.",
              "Мало свободного места (< 15 ГБ) на диске %LOCALAPPDATA%: драйвер GPU может принудительно вытеснять кэш шейдеров и вызывать повторные фризы."
            )}
          </span>
        </div>
      )}

      {entries.length === 0 ? (
        <div className="rounded-lg border border-white/[0.06] bg-[#0b0c10] px-4 py-3 text-xs text-zinc-500">
          {shaderCaches === null
            ? t("Inspecting shader cache folders...", "Сканирование папок кэша шейдеров...")
            : t("No GPU shader caches found.", "Кэш шейдеров GPU не обнаружен.")}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {entries.map((entry) => {
            const entryStaleFiles = entry.stale_files ?? 0;
            const entryStaleMb = entry.stale_mb ?? 0;
            return (
              <div
                key={entry.id}
                className="rounded-lg border border-white/[0.08] bg-[#0b0c10] p-3 flex flex-col justify-between gap-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-100 truncate">{entry.label}</span>
                  <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-300 shrink-0">
                    {entry.vendor}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-mono text-zinc-400">
                    <span className="text-zinc-200">
                      {entry.size_mb.toFixed(1)} {t("MB", "МБ")}
                    </span>{" "}
                    · {entry.file_count} {t("files", "файлов")}
                    {entryStaleFiles > 0 && (
                      <span className="text-amber-300">
                        {" "}
                        · {entryStaleMb.toFixed(1)} {t("stale", "уст.")}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {entryStaleFiles > 0 && (
                      <button
                        type="button"
                        disabled={busyClean}
                        onClick={() => onClean([entry.id], true)}
                        className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                      >
                        {t("Stale", "Уст.")}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyClean || entry.size_mb <= 0}
                      onClick={() => onClean([entry.id], false)}
                      className="rounded border border-blue-500/35 bg-blue-500/10 px-2 py-0.5 text-[10.5px] font-medium text-blue-200 hover:bg-blue-500/20 disabled:opacity-40"
                    >
                      {t("Clean", "Очистить")}
                    </button>
                  </div>
                </div>
                <div className="text-[10px] font-mono text-zinc-500 truncate" title={entry.path}>
                  {entry.path}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const PROBE_PRESETS = [
  { ip: "1.1.1.1", label: "Cloudflare" },
  { ip: "8.8.8.8", label: "Google" },
  { ip: "9.9.9.9", label: "Quad9" },
  { ip: "155.133.248.1", label: "Valve EU" },
];

interface NetProbeSectionProps {
  target: string;
  busy: boolean;
  error: string | null;
  latest: NetProbeReport | null;
  baseline: NetProbeReport | null;
  t: (en: string, ru: string) => string;
  onTargetChange: (next: string) => void;
  onRun: () => void;
  onPinBaseline: () => void;
  onResetBaseline: () => void;
}

function NetProbeSection({
  target,
  busy,
  error,
  latest,
  baseline,
  t,
  onTargetChange,
  onRun,
  onPinBaseline,
  onResetBaseline,
}: NetProbeSectionProps) {
  const validSamples = (latest?.samples_ms ?? []).filter((v): v is number => v !== null);
  const peak = Math.max(1, ...validSamples);

  const sameTarget = Boolean(latest && baseline && latest.target_ip === baseline.target_ip);
  const hasOk = Boolean(latest && latest.received > 0);
  const baseHasOk = Boolean(baseline && baseline.received > 0);
  const deltaAvg = sameTarget && hasOk && baseHasOk ? latest!.avg_ms - baseline!.avg_ms : null;
  const deltaJitter =
    sameTarget && hasOk && baseHasOk ? latest!.jitter_ms - baseline!.jitter_ms : null;
  const deltaP95 = sameTarget && hasOk && baseHasOk ? latest!.p95_ms - baseline!.p95_ms : null;

  return (
    <div
      id="net-probe-section"
      className="rounded-xl border border-white/[0.08] bg-[#101116] p-5 space-y-3.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <Activity className="h-4 w-4 text-emerald-400" />
            <h2 className="apex-card-title text-sm text-zinc-100">
              {t("Network Ping & Jitter Probe (ICMP)", "Зонд пинга и джиттера сети (ICMP)")}
            </h2>
            <span className="apex-micro-badge text-emerald-300">iphlpapi.dll</span>
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            {t(
              "Native Win32 ICMP Echo (12 packets · RFC 3550 jitter) to verify NIC tweaks before/after.",
              "Нативный Win32 ICMP Echo (12 пакетов · джиттер RFC 3550) для замера до и после настройки NIC."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {PROBE_PRESETS.map((p) => (
            <button
              key={p.ip}
              type="button"
              onClick={() => onTargetChange(p.ip)}
              className={`rounded-md border px-2 py-1 text-[10.5px] font-mono transition-colors ${
                target === p.ip
                  ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
                  : "border-white/10 bg-[#0b0c10] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {p.label}
            </button>
          ))}
          <input
            type="text"
            aria-label={t("ICMP target IPv4 address", "Целевой IPv4-адрес ICMP")}
            value={target}
            onChange={(e) => onTargetChange(e.target.value)}
            placeholder="IPv4"
            className="w-32 rounded-lg border border-zinc-700 bg-[#090A0D] px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={busy}
            onClick={onRun}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            <span>{busy ? t("Probing...", "Замер...") : t("Run Probe", "Замер")}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {error}
        </div>
      )}

      {latest && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
              <div className="text-[10px] text-zinc-500">Avg RTT</div>
              <div className="font-mono text-base font-bold text-zinc-100 mt-0.5 tabular-nums">
                {hasOk ? `${latest.avg_ms.toFixed(2)} ms` : "—"}
              </div>
              {deltaAvg !== null && (
                <div className={`font-mono text-[10px] ${deltaAvg <= 0 ? "text-emerald-400" : "text-amber-400"}`}>
                  {deltaAvg > 0 ? "+" : ""}{deltaAvg.toFixed(2)} ms vs base
                </div>
              )}
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
              <div className="text-[10px] text-zinc-500">P95 RTT</div>
              <div className="font-mono text-base font-bold text-zinc-100 mt-0.5 tabular-nums">
                {hasOk ? `${latest.p95_ms.toFixed(2)} ms` : "—"}
              </div>
              {deltaP95 !== null && (
                <div className={`font-mono text-[10px] ${deltaP95 <= 0 ? "text-emerald-400" : "text-amber-400"}`}>
                  {deltaP95 > 0 ? "+" : ""}{deltaP95.toFixed(2)} ms vs base
                </div>
              )}
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
              <div className="text-[10px] text-zinc-500">Jitter (RFC 3550)</div>
              <div className="font-mono text-base font-bold text-blue-300 mt-0.5 tabular-nums">
                {hasOk ? `${latest.jitter_ms.toFixed(2)} ms` : "—"}
              </div>
              {deltaJitter !== null && (
                <div className={`font-mono text-[10px] ${deltaJitter <= 0 ? "text-emerald-400" : "text-amber-400"}`}>
                  {deltaJitter > 0 ? "+" : ""}{deltaJitter.toFixed(2)} ms vs base
                </div>
              )}
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2">
              <div className="text-[10px] text-zinc-500">{t("Packet Loss", "Потери")}</div>
              <div className={`font-mono text-base font-bold mt-0.5 tabular-nums ${latest.loss_pct > 0 ? "text-rose-400" : "text-emerald-400"}`}>
                {latest.loss_pct.toFixed(1)}%
              </div>
              <div className="font-mono text-[10px] text-zinc-500">
                {latest.received}/{latest.sent} · {latest.timestamp}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-[11px] font-mono text-zinc-400">
              {latest.target_ip} · {hasOk ? `Min ${latest.min_ms.toFixed(1)} ms · Max ${latest.max_ms.toFixed(1)} ms` : t("All packets timed out", "Все пакеты потеряны")}
            </div>
            {latest.samples_ms.length >= 2 && (
              <svg viewBox="0 0 220 34" className="w-56 h-8 overflow-visible">
                {latest.samples_ms.map((val, idx) => {
                  const x = (idx / Math.max(1, latest.samples_ms.length - 1)) * 212 + 4;
                  if (val === null) {
                    return (
                      <line key={idx} x1={x} x2={x} y1={4} y2={30} stroke="#f43f5e" strokeWidth="2">
                        <title>{`#${idx + 1}: Timeout`}</title>
                      </line>
                    );
                  }
                  const h = Math.max(3, Math.min(26, (val / peak) * 26));
                  return (
                    <rect
                      key={idx}
                      x={x - 3}
                      y={30 - h}
                      width={6}
                      height={h}
                      rx={1.5}
                      fill={val > latest.p95_ms ? "#f59e0b" : "#34d399"}
                      opacity={0.85}
                    >
                      <title>{`#${idx + 1}: ${val.toFixed(2)} ms`}</title>
                    </rect>
                  );
                })}
              </svg>
            )}
            <div className="flex items-center gap-2">
              {hasOk && (
                <button
                  type="button"
                  onClick={onPinBaseline}
                  className="text-[11px] text-emerald-300 hover:text-emerald-100 underline"
                >
                  {t("Pin Baseline", "Зафикс. базу")}
                </button>
              )}
              {baseline && (
                <button
                  type="button"
                  onClick={onResetBaseline}
                  className="text-[11px] text-zinc-400 hover:text-white underline"
                >
                  {t("Reset Baseline", "Сбросить базу")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
