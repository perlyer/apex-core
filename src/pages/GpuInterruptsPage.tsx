import { useEffect, useMemo, useRef, useState } from "react";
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
  X,
} from "lucide-react";
import { TechInfoTooltip } from "../components/TechInfoTooltip";
import { APEX_EASE, AnimatedBanner, AnimatedModal } from "../components/UiMotion";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  Tabs,
} from "../components/ui";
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

type GpuSubTab = "pcie" | "system" | "network" | "shaders";

interface GpuNavRequest {
  subTab: GpuSubTab;
  targetId?: string;
  seq: number;
}

interface GpuInterruptsPageProps {
  devices: PciDeviceInfo[];
  nicAdapters: NetworkAdapterInfo[];
  mmcssStatus: MmcssStatus | null;
  busPowerStatus: BusPowerStatus | null;
  features: GamingFeaturesStatus | null;
  topology: CpuTopology | null;
  shaderCaches: ShaderCacheSummary | null;
  gpuNavRequest?: GpuNavRequest | null;
  onConsumeGpuNavRequest?: () => void;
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
  { id: "all", labelEn: "All", labelRu: "Все" },
  { id: "gpu", labelEn: "GPUs", labelRu: "Видеокарты" },
  { id: "storage", labelEn: "NVMe", labelRu: "NVMe" },
  { id: "audio", labelEn: "Audio", labelRu: "Аудио" },
  { id: "network", labelEn: "Network", labelRu: "Сеть" },
  { id: "usb", labelEn: "USB", labelRu: "USB" },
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
  const cls = "h-4 w-4 shrink-0 text-[var(--fg-muted)]";
  switch (cat) {
    case "gpu":
      return <Monitor className="h-4 w-4 shrink-0 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />;
    case "storage":
      return <HardDrive className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "audio":
      return <Volume2 className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "network":
      return <Network className={cls} strokeWidth={1.65} aria-hidden="true" />;
    case "usb":
      return <Usb className={cls} strokeWidth={1.65} aria-hidden="true" />;
    default:
      return <Cpu className={cls} strokeWidth={1.65} aria-hidden="true" />;
  }
}

function formatThreadCount(count: number, isEn: boolean): string {
  if (isEn) return count === 1 ? "1 thread" : `${count} threads`;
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
  gpuNavRequest,
  onConsumeGpuNavRequest,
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
  const [subTab, setSubTab] = useState<GpuSubTab>(() => gpuNavRequest?.subTab ?? "pcie");
  const navScrollTimerRef = useRef<number | null>(null);
  const [filterCat, setFilterCat] = useState<"all" | PciDeviceCategory>("all");
  const [editingDevice, setEditingDevice] = useState<PciDeviceInfo | null>(null);
  const [selectedCores, setSelectedCores] = useState<number[]>([]);
  const [banner, setBanner] = useState<RegistryActionOutcome | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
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
    return () => {
      if (navScrollTimerRef.current !== null) {
        window.clearTimeout(navScrollTimerRef.current);
        navScrollTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!gpuNavRequest) return;
    const { subTab: targetSubTab, targetId } = gpuNavRequest;
    setSubTab(targetSubTab);
    onConsumeGpuNavRequest?.();
    if (navScrollTimerRef.current !== null) {
      window.clearTimeout(navScrollTimerRef.current);
      navScrollTimerRef.current = null;
    }
    navScrollTimerRef.current = window.setTimeout(() => {
      navScrollTimerRef.current = null;
      if (targetId) {
        document.getElementById(targetId)?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      } else {
        document.querySelector("main")?.scrollTo({ top: 0 });
      }
    }, 60);
  }, [gpuNavRequest, onConsumeGpuNavRequest]);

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
    if (!netCfgInstanceId || busyNicKey !== null) return;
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
    if (busyPowerKey !== null) return;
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
    if (busyNicKey !== null) return;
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
    if (busyNicKey !== null) return;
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
    const group0Cores = topology.cores.filter((c) =>
      c.threads.some((th) => th.logical_index >= 0 && th.logical_index < 64)
    );
    const candidate =
      group0Cores.find((c) => c.core_index !== 0 && c.cppc_rank >= 3 && c.core_kind === "p_core") ??
      group0Cores.find((c) => c.core_index !== 0) ??
      group0Cores[0];
    const firstGroup0Thread = candidate?.threads.find(
      (th) => th.logical_index >= 0 && th.logical_index < 64
    );
    return firstGroup0Thread?.logical_index ?? 2;
  }, [topology]);

  function openAffinityEditor(dev: PciDeviceInfo) {
    setEditingDevice(dev);
    const current = decodeMaskCores(dev.assignment_mask, dev.assignment_mask_hex).filter(
      (idx) => idx >= 0 && idx < 64
    );
    setSelectedCores(current.length > 0 ? current : [recommendedFreePCore]);
  }

  function toggleCoreSelection(logicalIndex: number) {
    if (logicalIndex < 0 || logicalIndex >= 64) return;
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

  return (
    <div className="space-y-4">
      <AnimatedBanner
        show={Boolean(banner)}
        tone={banner?.dry_run ? "amber" : "emerald"}
        className="flex items-center justify-between gap-3"
      >
        <span className="font-mono break-words">{banner?.message}</span>
        <button type="button" onClick={() => setBanner(null)} className="text-[11px] underline shrink-0">
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      <AnimatedBanner show={Boolean(errorMsg)} tone="red" className="flex items-center justify-between gap-3">
        <span className="break-words">{errorMsg}</span>
        <button type="button" onClick={() => setErrorMsg(null)} className="text-[11px] underline shrink-0">
          {t("Hide", "Скрыть")}
        </button>
      </AnimatedBanner>

      {/* 4 Clean Sub-Tabs eliminating infinite vertical scroll */}
      <Tabs value={subTab} onValueChange={setSubTab}>
        <Tabs.List ariaLabel={t("GPU & IRQ sections", "Разделы GPU и IRQ")}>
          <Tabs.Trigger
            value="pcie"
            icon={<Monitor className="h-3.5 w-3.5" strokeWidth={1.65} />}
            badge={devices.length}
          >
            {t("PCIe & MSI/IRQ", "PCIe и MSI/IRQ")}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="system"
            icon={<Gauge className="h-3.5 w-3.5" strokeWidth={1.65} />}
          >
            {t("System & Bus Power", "Система и шины")}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="network"
            icon={<Network className="h-3.5 w-3.5" strokeWidth={1.65} />}
            badge={nicAdapters.length}
          >
            {t("Network & Probe", "Сеть и пинг")}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="shaders"
            icon={<HardDrive className="h-3.5 w-3.5" strokeWidth={1.65} />}
            badge={shaderCaches ? `${shaderCaches.total_mb.toFixed(0)}M` : undefined}
          >
            {t("Shader Cache", "Кэш шейдеров")}
          </Tabs.Trigger>
        </Tabs.List>

        {/* Sub-tab 1: PCIe Devices, MSI Mode & IRQ Affinity */}
        <Tabs.Panel value="pcie">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              size="xs"
              value={filterCat}
              onChange={setFilterCat}
              ariaLabel={t("Filter PCIe devices", "Фильтр устройств PCIe")}
              options={CATEGORY_TABS.map((c) => ({
                value: c.id,
                label: t(c.labelEn, c.labelRu),
              }))}
            />

            <Button variant="secondary" size="xs" onClick={onRefresh}>
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{t("Scan PCIe Bus", "Сканировать PCIe")}</span>
            </Button>
          </div>

          <div className="space-y-2.5">
            {filteredDevices.length === 0 ? (
              <EmptyState
                icon={<Monitor className="h-5 w-5" strokeWidth={1.65} aria-hidden="true" />}
                title={
                  devices.length === 0
                    ? t("No PCIe devices detected", "Устройства PCIe не обнаружены")
                    : t("No devices in this category", "Нет устройств в этой категории")
                }
                description={t(
                  "Click Scan PCIe Bus in the desktop app to inspect GPU, NVMe, Audio, NIC, and USB interrupt policies.",
                  "Нажмите «Сканировать PCIe» в настольном приложении для проверки видеокарты, NVMe, аудио, сети и USB."
                )}
              />
            ) : (
              filteredDevices.map((dev) => {
                const assignmentBig = parseMaskBigInt(dev.assignment_mask, dev.assignment_mask_hex);
                const activeBig = parseMaskBigInt(dev.active_target_mask, dev.active_target_mask_hex);
                const overrideCores = decodeMaskCores(dev.assignment_mask, dev.assignment_mask_hex);
                const temporalCores = decodeMaskCores(
                  dev.active_target_mask,
                  dev.active_target_mask_hex
                );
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
                  <Card
                    key={dev.pnp_instance_id}
                    padding="md"
                    className={
                      dev.is_discrete_gpu ? "border-[var(--accent-border)]" : ""
                    }
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0 flex-1 max-w-full">
                        <div className="flex items-center gap-2 flex-wrap min-w-0 max-w-full">
                          <CategoryIcon cat={dev.category} />
                          <span className="text-[13.5px] font-semibold text-[var(--fg-primary)] break-words min-w-0">
                            {dev.name}
                          </span>
                          {dev.is_discrete_gpu && (
                            <Badge tone="accent">{t("Discrete GPU", "Дискретный GPU")}</Badge>
                          )}
                          <Badge
                            mono
                            title={`VEN_${dev.vendor_id} · DEV_${dev.device_id} · ${dev.service || "pci"}`}
                          >
                            {`VEN_${dev.vendor_id} · DEV_${dev.device_id} · ${dev.service || "pci"}`}
                          </Badge>
                          {dev.pcie_link_width != null && (
                            <Badge
                              tone={
                                dev.pcie_max_link_width != null &&
                                dev.pcie_link_width < dev.pcie_max_link_width
                                  ? "warn"
                                  : "ok"
                              }
                              mono
                              title={
                                dev.pcie_max_link_width != null
                                  ? `PCIe Gen${dev.pcie_link_speed ?? "?"} x${dev.pcie_link_width} / Max Gen${dev.pcie_max_link_speed ?? "?"} x${dev.pcie_max_link_width}`
                                  : undefined
                              }
                            >
                              PCIe{dev.pcie_link_speed ? ` Gen${dev.pcie_link_speed}` : ""} x
                              {dev.pcie_link_width}
                              {dev.pcie_max_link_width != null &&
                              dev.pcie_link_width < dev.pcie_max_link_width
                                ? ` / x${dev.pcie_max_link_width}`
                                : ""}
                            </Badge>
                          )}
                          {dev.driver_version && (
                            <Badge
                              mono
                              title={`${t("Installed Windows driver version", "Версия драйвера Windows")}: ${dev.driver_version}`}
                            >
                              {`drv ${dev.driver_version}`}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--fg-muted)] truncate">
                          {dev.pnp_instance_id} {dev.location ? `· ${dev.location}` : ""}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                        <div className="flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-inset)] px-2.5 py-1">
                          <span className="text-xs text-[var(--fg-secondary)]">MSI</span>
                          <Button
                            variant={dev.msi_supported ? "success" : "secondary"}
                            size="xs"
                            disabled={busyMsiPath === dev.registry_path}
                            onClick={() => void handleMsiToggle(dev)}
                            className="h-6 px-2 font-mono text-[11px]"
                          >
                            {busyMsiPath === dev.registry_path
                              ? "…"
                              : dev.msi_supported
                                ? t("ON", "ВКЛ")
                                : dev.msi_supported === false
                                  ? t("OFF", "ВЫКЛ")
                                  : t("UNSET", "НЕТ")}
                          </Button>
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

                        <div className="flex items-center gap-1.5">
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() => openAffinityEditor(dev)}
                            title={
                              dev.device_policy === 4 && overrideCores.length > 0
                                ? `IRQ: CPU ${overrideCores.join(", ")}`
                                : undefined
                            }
                          >
                            <Cpu className="h-3.5 w-3.5 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
                            <span>
                              {dev.device_policy === 4 && overrideCores.length > 0
                                ? overrideCores.length > 4
                                  ? `IRQ: CPU ${overrideCores.slice(0, 4).join(",")} +${overrideCores.length - 4}`
                                  : `IRQ: CPU ${overrideCores.join(",")}`
                                : t("Configure IRQ", "Настроить IRQ")}
                            </span>
                          </Button>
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

                    <div className="mt-3 pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--fg-muted)]">
                        <span>
                          {t("Policy:", "Политика:")}{" "}
                          <span className="text-[var(--fg-primary)]">
                            {formatDevicePolicy(dev.device_policy, isEn)}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 flex-wrap">
                          {t("Active mask:", "Активная маска:")}{" "}
                          <span className="text-[var(--fg-primary)]">
                            {activeBig !== null
                              ? `${formatMaskHex(activeBig)} (${formatThreadCount(temporalCores.length, isEn)})`
                              : t("Dynamic", "Динамическая")}
                          </span>
                          {rebootPending && (
                            <Badge tone="warn" mono className="px-1.5 py-0 text-[10px]">
                              {t("Reboot pending", "Ожидает рестарта")}
                            </Badge>
                          )}
                        </span>
                        {dev.message_limit !== null && (
                          <span>
                            {t("MSI limit:", "Лимит MSI:")}{" "}
                            <span className="text-[var(--fg-primary)]">{dev.message_limit}</span>
                          </span>
                        )}
                      </div>

                      {core0Warning && (
                        <span className="inline-flex items-center gap-1 text-[var(--status-warn-text)] font-sans text-[11.5px]">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} aria-hidden="true" />
                          {t(
                            "Routed through CPU 0 — recommend moving to a free P-Core",
                            "Маршрут через CPU 0 — рекомендуем перенести на свободное P-ядро"
                          )}
                        </span>
                      )}
                    </div>
                  </Card>
                );
              })
            )}
          </div>
        </Tabs.Panel>

        {/* Sub-tab 2: Windows Gaming Features + MMCSS & Low-Latency Bus Power */}
        <Tabs.Panel value="system">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            <Card padding="md" className="flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--fg-secondary)]">
                  {t("HAGS (GPU Scheduling)", "HAGS (Планирование GPU)")}
                </span>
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
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-xs font-semibold ${
                    features?.hags_enabled ? "text-[var(--accent-text)]" : "text-[var(--fg-primary)]"
                  }`}
                >
                  {features?.hags_enabled === null
                    ? t("Unset", "Не задано")
                    : features?.hags_enabled
                      ? t("Enabled (2)", "Включён (2)")
                      : t("Disabled (1)", "Выключен (1)")}
                </span>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={busyFeatureKey === "hags"}
                  onClick={() => void handleToggleHags()}
                >
                  {busyFeatureKey === "hags" ? "…" : t("Toggle", "Перекл.")}
                </Button>
              </div>
            </Card>

            <Card padding="md" className="flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--fg-secondary)]">Resizable BAR</span>
                <TechInfoTooltip
                  spec={{
                    title: t("PCIe Resizable BAR Detection", "Определение PCIe Resizable BAR"),
                    mechanism: t(
                      "Reads allocated PCIe BAR memory ranges via Windows Configuration Manager (CfgMgr32). A range > 256 MB confirms active ReBAR.",
                      "Проверяет выделенные окна памяти PCIe BAR через Windows Configuration Manager (CfgMgr32). Окно > 256 МБ подтверждает активный ReBAR."
                    ),
                    apiOrKey:
                      "cfgmgr32.dll!CM_Locate_DevNodeW + CM_Get_First_Log_Conf + ResType_MemLarge",
                    safetyNote: t(
                      "Read-only PCIe bus scan; toggleable in motherboard BIOS.",
                      "Чтение ресурсов шины PCIe; включается в BIOS материнской платы."
                    ),
                  }}
                />
              </div>
              <div>
                <div
                  className={`text-xs font-semibold flex items-center gap-1.5 ${
                    features?.resizable_bar_enabled
                      ? "text-[var(--accent-text)]"
                      : "text-[var(--status-warn-text)]"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.65} aria-hidden="true" />
                  <span>
                    {features?.resizable_bar_enabled
                      ? t(`Active (${features.resizable_bar_mb ?? 0} MB)`, `Активен (${features.resizable_bar_mb ?? 0} МБ)`)
                      : t("Default 256 MB / Off", "Стандарт 256 МБ / Выкл")}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--fg-muted)] truncate mt-0.5">
                  {features?.resizable_bar_gpu ?? t("Primary GPU", "Основная видеокарта")}
                </div>
              </div>
            </Card>

            <Card padding="md" className="flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--fg-secondary)]">
                  {t("Windows Game Mode", "Игровой режим Windows")}
                </span>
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
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-xs font-semibold ${
                    features?.game_mode_enabled ? "text-[var(--accent-text)]" : "text-[var(--fg-secondary)]"
                  }`}
                >
                  {features?.game_mode_enabled ? t("Enabled", "Включён") : t("Disabled", "Выключен")}
                </span>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={busyFeatureKey === "gamemode"}
                  onClick={() => void handleToggleGameModeClick()}
                >
                  {busyFeatureKey === "gamemode" ? "…" : t("Toggle", "Перекл.")}
                </Button>
              </div>
            </Card>

            <Card padding="md" className="flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--fg-secondary)]">
                  {t("Windowed Optimizations", "Оптимизация в окне")}
                </span>
                <TechInfoTooltip
                  spec={{
                    title: t("DXGI Flip Model (Windowed Optimizations)", "DXGI Flip Model (Оптимизация игр в окне)"),
                    mechanism: t(
                      "Promotes legacy BitBlt games to DirectFlip / Independent Flip to remove extra DWM compositor frame latency in borderless mode.",
                      "Переводит legacy BitBlt в режим DirectFlip / Independent Flip, убирая лишнюю задержку композитора DWM в окне без рамки."
                    ),
                    apiOrKey:
                      "HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences\\DirectXUserGlobalSettings",
                    safetyNote: t(
                      "Read-only DirectX global preference inspection.",
                      "Чтение глобальных параметров DirectX."
                    ),
                  }}
                />
              </div>
              <div>
                <div
                  className={`text-xs font-semibold ${
                    features?.windowed_optimizations_enabled
                      ? "text-[var(--accent-text)]"
                      : "text-[var(--status-warn-text)]"
                  }`}
                >
                  {features?.windowed_optimizations_enabled
                    ? t("Flip Model active", "Flip Model активен")
                    : t("Disabled", "Отключено")}
                </div>
                <div className="text-[11px] text-[var(--fg-muted)] truncate mt-0.5">
                  {features?.windowed_optimizations_note ?? ""}
                </div>
              </div>
            </Card>
          </div>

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
        </Tabs.Panel>

        {/* Sub-tab 3: Network Adapter Tuning + ICMP Ping Probe */}
        <Tabs.Panel value="network">
          <NicTuningSection
            nicAdapters={nicAdapters}
            busyNicKey={busyNicKey}
            isEn={isEn}
            t={t}
            onParamChange={handleNicParamChange}
            onOptimize={handleOptimizeNicClick}
            onRestart={handleRestartNicClick}
          />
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
        </Tabs.Panel>

        {/* Sub-tab 4: Smart GPU Shader Cache Manager */}
        <Tabs.Panel value="shaders">
          <ShaderCacheSection
            shaderCaches={shaderCaches}
            busyClean={busyShaderClean}
            busyRefresh={busyShaderRefresh}
            t={t}
            onRefresh={() => void handleRefreshShaders()}
            onClean={(ids, staleOnly) => void handleCleanShaders(ids, staleOnly)}
          />
        </Tabs.Panel>
      </Tabs>

      {/* Interrupt Affinity Modal */}
      <AnimatedModal
        open={Boolean(editingDevice)}
        onClose={() => setEditingDevice(null)}
        maxWidthClass="max-w-xl"
        ariaLabel={t("Interrupt Affinity Policy (IRQ)", "Настройка прерываний (IRQ Affinity)")}
      >
        {editingDevice && (
          <div className="space-y-4">
            <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3 gap-3">
              <div className="min-w-0">
                <div className="apex-micro-badge text-[var(--accent-text)]">
                  {t("Interrupt Affinity Policy (IRQ)", "Настройка прерываний (IRQ Affinity)")}
                </div>
                <h2 className="apex-card-title text-base text-[var(--fg-primary)] mt-1 break-words">
                  {editingDevice.name}
                </h2>
                <p className="text-xs text-[var(--fg-secondary)] mt-0.5">
                  {t(
                    "Select logical CPU cores to handle hardware interrupts for this device.",
                    "Выберите логические ядра CPU для обработки аппаратных прерываний устройства."
                  )}
                </p>
              </div>
              <IconButton
                variant="ghost"
                size="xs"
                onClick={() => setEditingDevice(null)}
                aria-label={t("Close", "Закрыть")}
              >
                <X className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              </IconButton>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => setSelectedCores([recommendedFreePCore])}
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" strokeWidth={1.65} aria-hidden="true" />
                <span>
                  {t(
                    `Recommended free P-Core (CPU ${recommendedFreePCore})`,
                    `Рекомендуемое P-ядро (CPU ${recommendedFreePCore})`
                  )}
                </span>
              </Button>
              <span className="text-xs font-mono text-[var(--fg-secondary)] tabular-nums">
                {t("Mask:", "Маска:")} 0x
                {selectedCores
                  .filter((c) => c >= 0 && c < 64)
                  .reduce((acc, c) => acc | (1n << BigInt(c)), 0n)
                  .toString(16)
                  .toUpperCase()}
              </span>
            </div>

            {(topology?.logical_threads_count ?? 0) > 64 && (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-inset)] px-3 py-2 text-[11.5px] text-[var(--fg-secondary)]">
                {t(
                  "Windows 64-bit IRQ Affinity Policy targets Processor Group 0 (CPU 0–63); threads 64+ are disabled.",
                  "64-битная политика IRQ Affinity в Windows поддерживает Group 0 (CPU 0–63); потоки 64+ отключены."
                )}
              </div>
            )}

            <AnimatePresence initial={false}>
              {selectedCores.includes(0) && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14, ease: APEX_EASE }}
                  className="rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] px-3 py-2 text-xs text-[var(--status-warn-text)] flex items-center gap-2"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.65} aria-hidden="true" />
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
              <EmptyState
                title={t(
                  "CPU topology is unavailable — refresh CPU Cores before configuring IRQ affinity.",
                  "Топология CPU недоступна — обновите раздел «Ядра CPU» перед настройкой IRQ."
                )}
              />
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 max-h-64 overflow-y-auto overscroll-contain">
                {(topology?.cores ?? []).map((core) =>
                  core.threads.map((th) => {
                    const outOfGroup0 = th.logical_index < 0 || th.logical_index >= 64;
                    const active = !outOfGroup0 && selectedCores.includes(th.logical_index);
                    return (
                      <button
                        key={th.logical_index}
                        type="button"
                        disabled={outOfGroup0}
                        title={
                          outOfGroup0
                            ? t(
                                "Unavailable: Windows 64-bit IRQ mask supports CPU 0–63 (Group 0) only",
                                "Недоступно: 64-битная маска IRQ Windows поддерживает только CPU 0–63 (Group 0)"
                              )
                            : undefined
                        }
                        onClick={() => toggleCoreSelection(th.logical_index)}
                        className={`rounded-md border px-2.5 py-2 text-left text-xs font-mono disabled:opacity-40 disabled:cursor-not-allowed ${
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--fg-primary)] font-semibold"
                            : "border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--fg-secondary)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span>CPU {th.logical_index}</span>
                          {core.is_golden && (
                            <span className="text-[var(--status-warn-text)] text-[10px]">★</span>
                          )}
                        </div>
                        <div className="text-[10.5px] text-[var(--fg-muted)] mt-0.5 font-sans">
                          {t(
                            `Core #${core.display_index ?? core.core_index}`,
                            `Ядро #${core.display_index ?? core.core_index}`
                          )}{" "}
                          · {th.is_smt ? "SMT" : t("Phys", "Физ")}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
              <Button
                variant="secondary"
                size="xs"
                disabled={busyAffinity}
                onClick={() => void handleApplyAffinity(true)}
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{t("Reset OS Default", "Сбросить в стандарт ОС")}</span>
              </Button>

              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setEditingDevice(null)}>
                  {t("Cancel", "Отмена")}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={
                    busyAffinity ||
                    selectedCores.length === 0 ||
                    (topology?.cores.length ?? 0) === 0
                  }
                  onClick={() => void handleApplyAffinity(false)}
                >
                  {busyAffinity
                    ? t("Applying…", "Применение…")
                    : t("Apply Policy", "Применить политику")}
                </Button>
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

  const cards = [
    {
      key: "mmcss",
      title: t("MMCSS & Net Throttling", "MMCSS и Net Throttling"),
      optimal: mmcssOptimal,
      badge: mmcssOptimal ? t("Optimal", "Оптимально") : t("Default", "Стандарт"),
      badgeTone: mmcssOptimal ? ("ok" as const) : ("warn" as const),
      meta: `${t("Throttling:", "Лимит:")} ${
        mmcss?.network_throttling_index === 0xffffffff
          ? t("Off (0xFFFFFFFF)", "Откл.")
          : mmcss?.network_throttling_index ?? "10"
      } · Prio ${mmcss?.game_priority ?? "—"}`,
      btnLabel: mmcssOptimal ? t("Restore Default", "Вернуть стандарт") : t("Optimize MMCSS", "Оптимизировать MMCSS"),
      onClick: () => onApplyMmcss(!mmcssOptimal),
      spec: {
        title: "MMCSS & NetworkThrottlingIndex",
        mechanism: t(
          "Disables Windows multimedia packet throttling (0xFFFFFFFF) and elevates Tasks\\Games scheduling priority.",
          "Отключает лимит сетевых пакетов мультимедиа (0xFFFFFFFF) и повышает приоритет Tasks\\Games."
        ),
        apiOrKey: "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile",
        safetyNote: t(
          "Backed up to Safety Vault; 1-click revert restores Windows defaults.",
          "Автобэкап в Safety Vault; откат возвращает стандарт Windows."
        ),
      },
    },
    {
      key: "usb",
      title: t("USB Selective Suspend (AC)", "Временное откл. USB (сеть)"),
      optimal: usbOptimal,
      badge: usbOptimal ? t("OFF · Optimal", "ВЫКЛ · Оптим.") : t("ON", "ВКЛ"),
      badgeTone: usbOptimal ? ("ok" as const) : ("warn" as const),
      meta: usbOptimal
        ? t("Disabled (Always Active)", "Запрещено (всегда активен)")
        : busPower?.usb_selective_suspend_ac === 1
          ? t("Enabled (Power Saving)", "Разрешено (энергосбережение)")
          : t("Unknown", "Не определено"),
      btnLabel: usbOptimal ? t("Re-enable Suspend", "Включить обратно") : t("Disable USB Suspend", "Отключить сон USB"),
      onClick: () => onSetUsbSuspend(!usbOptimal),
      spec: {
        title: "USB Selective Suspend (powrprof.dll)",
        mechanism: t(
          "Prevents Windows from suspending idle USB root hub ports, eliminating stutters on 4K/8K mice and DACs.",
          "Запрещает ОС усыплять USB-порты, убирая микрофризы 4K/8K мышей и щелчки USB-ЦАП."
        ),
        apiOrKey: "powrprof.dll!PowerWriteACValueIndex (2a737441-... / 48e6b7a6-... = 0)",
        safetyNote: t(
          "Standard Windows power plan setting; applies immediately.",
          "Штатная настройка схемы питания Windows; применяется мгновенно."
        ),
      },
    },
    {
      key: "pcie",
      title: t("PCIe ASPM Link Power (AC)", "PCIe ASPM питание связи"),
      optimal: pcieOptimal,
      badge: pcieOptimal ? t("OFF · Optimal", "ВЫКЛ · Оптим.") : t("Saving", "Эконом."),
      badgeTone: pcieOptimal ? ("ok" as const) : ("warn" as const),
      meta: pcieOptimal
        ? t("Off (Full Link Ready)", "Откл. (мгновенный отклик)")
        : busPower?.pcie_aspm_ac === 2
          ? t("Maximum Power Savings", "Макс. энергосбережение")
          : busPower?.pcie_aspm_ac === 1
            ? t("Moderate Power Savings", "Умеренное энергосбережение")
            : t("Unknown", "Не определено"),
      btnLabel: pcieOptimal ? t("Restore Moderate ASPM", "Вернуть ASPM") : t("Turn OFF PCIe ASPM", "Отключить PCIe ASPM"),
      onClick: () => onSetPcieAspm(!pcieOptimal),
      spec: {
        title: "PCI Express Link State Power Management",
        mechanism: t(
          "Keeps PCIe GPU/NVMe links out of L0s/L1 low-power wake latency states when plugged into AC power.",
          "Не даёт шинам PCIe (видеокарта/NVMe) уходить в сонные состояния L0s/L1 при питании от сети."
        ),
        apiOrKey: "powrprof.dll!PowerWriteACValueIndex (SUB_PCIEXPRESS / ASPM = 0)",
        safetyNote: t(
          "Standard Windows power policy toggle; applies immediately without reboot.",
          "Штатный параметр питания Windows; применяется сразу без перезагрузки."
        ),
      },
    },
    {
      key: "parking",
      title: t("CPU Core Parking (AC)", "Парковка ядер CPU (сеть)"),
      optimal: parkingOptimal,
      badge: parkingOptimal ? t("100% · Optimal", "100% · Оптим.") : t("Parking", "Парковка"),
      badgeTone: parkingOptimal ? ("ok" as const) : ("warn" as const),
      meta:
        busPower?.core_parking_min_cores_ac !== null &&
        busPower?.core_parking_min_cores_ac !== undefined
          ? `${t("Min Unparked:", "Мин. активных:")} ${busPower.core_parking_min_cores_ac}%`
          : t("Unknown", "Не определено"),
      btnLabel: parkingOptimal
        ? t("Allow Parking (10%)", "Разрешить парковку (10%)")
        : t("Unpark All Cores (100%)", "Разбудить все ядра (100%)"),
      onClick: () => onSetCoreParking(!parkingOptimal),
      spec: {
        title: "CPU Core Parking (CPMINCORES)",
        mechanism: t(
          "Sets minimum unparked logical processors to 100% on AC power so sudden game bursts do not stall waking parked cores.",
          "Удерживает 100% ядер активными (без парковки) при питании от сети, убирая микрофризы пробуждения ядер."
        ),
        apiOrKey: "powrprof.dll!PowerWriteACValueIndex (SUB_PROCESSOR / CPMINCORES = 100)",
        safetyNote: t(
          "Standard Windows power policy setting; takes effect immediately.",
          "Штатная настройка схемы питания Windows; применяется мгновенно."
        ),
      },
    },
    {
      key: "dvr",
      title: t("GameDVR Background Capture", "Фоновая запись GameDVR"),
      optimal: dvrDisabled,
      badge: dvrDisabled ? t("OFF · Optimal", "ВЫКЛ · Оптим.") : t("ON", "ВКЛ"),
      badgeTone: dvrDisabled ? ("ok" as const) : ("warn" as const),
      meta: dvrDisabled
        ? t("Disabled (Zero GPU Overhead)", "Выкл. (без нагрузки GPU)")
        : t("Active (Recording Ready)", "Вкл. (фоновый захват)"),
      btnLabel: dvrDisabled ? t("Re-enable GameDVR", "Включить GameDVR") : t("Disable GameDVR", "Отключить GameDVR"),
      onClick: () => onToggleGameDvr(dvrDisabled),
      spec: {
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
      },
    },
    {
      key: "mpo",
      title: t("Windows MPO (DWM Overlay)", "Windows MPO (Оверлей DWM)"),
      optimal: mpoDisabled,
      badge: mpoDisabled ? t("MPO OFF", "MPO ВЫКЛ") : t("Optional", "Опционально"),
      badgeTone: mpoDisabled ? ("accent" as const) : ("neutral" as const),
      meta: mpoDisabled
        ? t("Disabled (OverlayTestMode=5)", "Откл. (OverlayTestMode=5)")
        : t("OS Default (Active)", "Стандарт ОС (Активен)"),
      btnLabel: mpoDisabled
        ? t("Restore Default MPO", "Вернуть стандартный MPO")
        : t("Disable MPO (Reboot)", "Отключить MPO (Рестарт)"),
      onClick: () => onToggleMpo(!mpoDisabled),
      spec: {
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
      },
    },
  ];

  return (
    <Card padding="lg" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Gauge className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
          <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
            {t(
              "MMCSS, Core Parking, Display & Low-Latency Power",
              "MMCSS, парковка ядер, дисплей и питание шин"
            )}
          </h2>
          <Badge mono>WINDOWS 10/11</Badge>
        </div>
        <p className="text-xs text-[var(--fg-secondary)]">
          {t(
            "Eliminates multimedia throttling, core/USB/PCIe micro-sleep, and background capture lag.",
            "Убирает лимит сетевых пакетов, парковку ядер, сон USB/PCIe и фоновую запись GameDVR."
          )}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {cards.map((c) => (
          <Card.Inset key={c.key} className="p-3.5 flex flex-col justify-between gap-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-xs font-semibold text-[var(--fg-primary)] truncate">
                    {c.title}
                  </span>
                  <TechInfoTooltip spec={c.spec} />
                </div>
                <div className="text-[11px] font-mono text-[var(--fg-secondary)] mt-1 break-words">
                  {c.meta}
                </div>
              </div>
              <Badge tone={c.badgeTone} mono className="shrink-0">
                {c.badge}
              </Badge>
            </div>

            <Button
              variant={c.optimal || c.key === "mpo" ? "secondary" : "primary"}
              size="xs"
              disabled={busyKey !== null}
              onClick={c.onClick}
              className="w-full"
            >
              {busyKey === c.key ? t("Applying…", "Применение…") : c.btnLabel}
            </Button>
          </Card.Inset>
        ))}
      </div>
    </Card>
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
    <Card padding="lg" className="space-y-4">
      <div>
        <div className="flex items-center gap-2 flex-wrap">
          <Network className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
          <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
            {t("Network Adapter (NIC) Low-Latency Tuning", "Тонкая настройка сетевого адаптера (NIC)")}
          </h2>
          <Badge mono>SAFETY VAULT</Badge>
        </div>
        <p className="text-xs text-[var(--fg-secondary)] mt-0.5">
          {t(
            "Changes are backed up in Safety Vault and take effect after reconnecting the adapter or restarting Windows.",
            "Изменения сохраняются в Safety Vault и вступают в силу после переподключения адаптера или перезагрузки Windows."
          )}
        </p>
      </div>

      {nicAdapters.length === 0 ? (
        <EmptyState
          title={t("No physical network adapters detected.", "Физические сетевые адаптеры не обнаружены.")}
        />
      ) : (
        <div className="space-y-3">
          {nicAdapters.map((adapter) => {
            const nonOptimalCount = adapter.params.filter((p) => !p.is_optimal).length;
            const adapterBusy = busyNicKey === adapter.registry_subkey;

            return (
              <Card.Inset key={adapter.registry_subkey} className="p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="text-[13.5px] font-semibold text-[var(--fg-primary)] break-words min-w-0">
                        {adapter.name}
                      </span>
                      <Badge mono>{adapter.index_key}</Badge>
                      {adapter.params.length > 0 && nonOptimalCount === 0 && (
                        <Badge tone="ok">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          {t("Optimal", "Оптимально")}
                        </Badge>
                      )}
                    </div>
                    {adapter.component_id && (
                      <div className="text-[11px] font-mono text-[var(--fg-muted)] truncate mt-0.5">
                        {adapter.component_id}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full sm:shrink-0">
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={
                        !adapter.net_cfg_instance_id ||
                        busyNicKey !== null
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
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          busyNicKey === `restart:${adapter.net_cfg_instance_id}`
                            ? "animate-spin"
                            : ""
                        }`}
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                      <span>{t("Reconnect Adapter", "Переподключить")}</span>
                    </Button>

                    {adapter.params.length > 0 && nonOptimalCount > 0 && (
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={busyNicKey !== null}
                        onClick={() => void onOptimize(adapter.registry_subkey)}
                      >
                        <Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                        <span>
                          {adapterBusy
                            ? t("Applying…", "Применение…")
                            : t(
                                `Optimize NIC (${nonOptimalCount})`,
                                `Оптимизировать NIC (${nonOptimalCount})`
                              )}
                        </span>
                      </Button>
                    )}
                  </div>
                </div>

                {adapter.params.length === 0 ? (
                  <div className="text-xs text-[var(--fg-muted)]">
                    {t(
                      "Driver exposes no Ethernet interrupt moderation or EEE power-saving keys.",
                      "Драйвер не предоставляет Ethernet-параметров модерации прерываний и EEE."
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                    {adapter.params.map((param) => {
                      const label = isEn ? param.label_en : param.label_ru;
                      const desc = isEn ? param.description_en : param.description_ru;

                      return (
                        <div
                          key={param.key_name}
                          className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 flex flex-col justify-between gap-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-semibold text-[var(--fg-primary)] truncate">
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
                              <div className="text-[10.5px] font-mono text-[var(--fg-muted)]">
                                {param.key_name}
                              </div>
                            </div>

                            <Badge tone={param.is_optimal ? "ok" : "warn"} mono className="shrink-0">
                              {param.is_optimal ? t("Optimal", "Оптим.") : t("Default", "Стандарт")}
                            </Badge>
                          </div>

                          <div className="flex items-center gap-2">
                            <Select
                              aria-label={label}
                              value={param.current_value}
                              disabled={busyNicKey !== null}
                              onChange={(e) =>
                                void onParamChange(
                                  adapter.registry_subkey,
                                  param.key_name,
                                  e.target.value
                                )
                              }
                              className="flex-1 min-w-0 h-7 text-[11.5px]"
                            >
                              {!param.options.some((o) => o.value === param.current_value) &&
                                param.current_value !== "" && (
                                  <option value={param.current_value}>{param.current_value}</option>
                                )}
                              {param.options.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label} ({opt.value})
                                </option>
                              ))}
                            </Select>

                            {!param.is_optimal && (
                              <Button
                                variant="secondary"
                                size="xs"
                                disabled={busyNicKey !== null}
                                onClick={() =>
                                  void onParamChange(
                                    adapter.registry_subkey,
                                    param.key_name,
                                    param.recommended_value
                                  )
                                }
                              >
                                {t("Optimal", "Оптим.")}
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card.Inset>
            );
          })}
        </div>
      )}
    </Card>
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
    <Card id="shader-cache-section" padding="lg" className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <HardDrive className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
              {t("Smart GPU Shader Cache Manager", "Умный менеджер кэша шейдеров GPU")}
            </h2>
            <Badge mono>
              {totalMb.toFixed(1)} {t("MB", "МБ")}
            </Badge>
            {staleFiles > 0 && (
              <Badge tone="warn" mono>
                {t("Stale", "Устаревш.")}: {staleMb.toFixed(1)} {t("MB", "МБ")} ({staleFiles})
              </Badge>
            )}
            {diskFreeGb !== null && (
              <Badge tone={diskLow ? "warn" : "neutral"} mono>
                {diskFreeGb.toFixed(1)} GB {t("free", "своб.")}
              </Badge>
            )}
          </div>
          <p className="text-xs text-[var(--fg-secondary)] mt-0.5 leading-relaxed">
            {t(
              "Distinguishes stale/pre-driver-update caches from active game shaders. Clean Stale Only reclaims space without triggering fresh shader compilation stutters.",
              "Отделяет устаревший кэш (старше 30 дней или прошлого драйвера) от свежего. Очистка только устаревших не вызывает повторную компиляцию шейдеров."
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap min-w-0 max-w-full">
          <Button variant="secondary" size="xs" disabled={busyRefresh || busyClean} onClick={onRefresh}>
            <RefreshCw
              className={`h-3.5 w-3.5 ${busyRefresh ? "animate-spin" : ""}`}
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <span>{t("Refresh", "Обновить")}</span>
          </Button>

          <Button
            variant="primary"
            size="xs"
            disabled={busyClean || staleFiles <= 0}
            onClick={() => onClean(undefined, true)}
          >
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
            <span>
              {busyClean ? t("Cleaning…", "Очистка…") : t("Clean Stale Only", "Только устаревшие")}
            </span>
          </Button>

          <Button
            variant="secondary"
            size="xs"
            disabled={busyClean || totalMb <= 0}
            onClick={() => onClean(undefined, false)}
          >
            <span>{t("Clean All", "Очистить всё")}</span>
          </Button>
        </div>
      </div>

      {diskLow && (
        <div className="rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] px-3 py-2 text-xs text-[var(--status-warn-text)] flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.65} aria-hidden="true" />
          <span>
            {t(
              "Low free disk space (< 15 GB) on %LOCALAPPDATA% drive can force GPU drivers to evict compiled shaders and cause recurring stutters.",
              "Мало свободного места (< 15 ГБ) на диске %LOCALAPPDATA%: драйвер GPU может принудительно вытеснять кэш шейдеров и вызывать повторные фризы."
            )}
          </span>
        </div>
      )}

      {entries.length === 0 ? (
        <EmptyState
          title={
            shaderCaches === null
              ? t("Inspecting shader cache folders…", "Сканирование папок кэша шейдеров…")
              : t("No GPU shader caches found.", "Кэш шейдеров GPU не обнаружен.")
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {entries.map((entry) => {
            const entryStaleFiles = entry.stale_files ?? 0;
            const entryStaleMb = entry.stale_mb ?? 0;
            return (
              <Card.Inset key={entry.id} className="p-3 flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--fg-primary)] truncate">
                    {entry.label}
                  </span>
                  <Badge mono className="shrink-0">
                    {entry.vendor}
                  </Badge>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-mono tabular-nums text-[var(--fg-secondary)]">
                    <span className="text-[var(--fg-primary)] font-medium">
                      {entry.size_mb.toFixed(1)} {t("MB", "МБ")}
                    </span>{" "}
                    · {entry.file_count} {t("files", "ф.")}
                    {entryStaleFiles > 0 && (
                      <span className="text-[var(--status-warn-text)]">
                        {" "}
                        · {entryStaleMb.toFixed(1)} {t("stale", "уст.")}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {entryStaleFiles > 0 && (
                      <Button
                        variant="success"
                        size="xs"
                        disabled={busyClean}
                        onClick={() => onClean([entry.id], true)}
                        className="h-6 px-2 text-[10.5px]"
                      >
                        {t("Stale", "Уст.")}
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={busyClean || entry.size_mb <= 0}
                      onClick={() => onClean([entry.id], false)}
                      className="h-6 px-2 text-[10.5px]"
                    >
                      {t("Clean", "Очистить")}
                    </Button>
                  </div>
                </div>
                <div className="text-[10.5px] font-mono text-[var(--fg-muted)] truncate" title={entry.path}>
                  {entry.path}
                </div>
              </Card.Inset>
            );
          })}
        </div>
      )}
    </Card>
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
    <Card id="net-probe-section" padding="lg" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Activity className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <h2 className="apex-card-title text-sm text-[var(--fg-primary)]">
              {t("Network Ping & Jitter Probe (ICMP)", "Зонд пинга и джиттера сети (ICMP)")}
            </h2>
            <Badge mono>iphlpapi.dll</Badge>
          </div>
          <p className="text-xs text-[var(--fg-secondary)] mt-0.5">
            {t(
              "Native Win32 ICMP Echo (12 packets · RFC 3550 jitter) to verify NIC tweaks before/after.",
              "Нативный Win32 ICMP Echo (12 пакетов · джиттер RFC 3550) для замера до и после настройки NIC."
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {PROBE_PRESETS.map((p) => (
            <Button
              key={p.ip}
              variant={target === p.ip ? "success" : "secondary"}
              size="xs"
              onClick={() => onTargetChange(p.ip)}
              className="font-mono"
            >
              {p.label}
            </Button>
          ))}
          <Input
            type="text"
            spellCheck={false}
            autoComplete="off"
            aria-label={t("ICMP target IPv4 address", "Целевой IPv4-адрес ICMP")}
            value={target}
            onChange={(e) => onTargetChange(e.target.value)}
            placeholder="IPv4…"
            className="w-32 h-7 font-mono"
          />
          <Button variant="primary" size="xs" disabled={busy} onClick={onRun}>
            <RefreshCw
              className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`}
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <span>{busy ? t("Probing…", "Замер…") : t("Run Probe", "Замер")}</span>
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-text)]">
          {error}
        </div>
      )}

      {latest && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <Card.Inset className="px-3 py-2">
              <div className="text-[11px] text-[var(--fg-muted)]">Avg RTT</div>
              <div className="font-mono text-base font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                {hasOk ? `${latest.avg_ms.toFixed(2)} ms` : "—"}
              </div>
              {deltaAvg !== null && (
                <div
                  className={`font-mono text-[10.5px] ${
                    deltaAvg <= 0 ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"
                  }`}
                >
                  {deltaAvg > 0 ? "+" : ""}
                  {deltaAvg.toFixed(2)} ms vs base
                </div>
              )}
            </Card.Inset>

            <Card.Inset className="px-3 py-2">
              <div className="text-[11px] text-[var(--fg-muted)]">P95 RTT</div>
              <div className="font-mono text-base font-semibold text-[var(--fg-primary)] mt-0.5 tabular-nums">
                {hasOk ? `${latest.p95_ms.toFixed(2)} ms` : "—"}
              </div>
              {deltaP95 !== null && (
                <div
                  className={`font-mono text-[10.5px] ${
                    deltaP95 <= 0 ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"
                  }`}
                >
                  {deltaP95 > 0 ? "+" : ""}
                  {deltaP95.toFixed(2)} ms vs base
                </div>
              )}
            </Card.Inset>

            <Card.Inset className="px-3 py-2">
              <div className="text-[11px] text-[var(--fg-muted)]">Jitter (RFC 3550)</div>
              <div className="font-mono text-base font-semibold text-[var(--series-blue-text)] mt-0.5 tabular-nums">
                {hasOk ? `${latest.jitter_ms.toFixed(2)} ms` : "—"}
              </div>
              {deltaJitter !== null && (
                <div
                  className={`font-mono text-[10.5px] ${
                    deltaJitter <= 0 ? "text-[var(--status-ok-text)]" : "text-[var(--status-warn-text)]"
                  }`}
                >
                  {deltaJitter > 0 ? "+" : ""}
                  {deltaJitter.toFixed(2)} ms vs base
                </div>
              )}
            </Card.Inset>

            <Card.Inset className="px-3 py-2">
              <div className="text-[11px] text-[var(--fg-muted)]">{t("Packet Loss", "Потери")}</div>
              <div
                className={`font-mono text-base font-semibold mt-0.5 tabular-nums ${
                  latest.loss_pct > 0 ? "text-[var(--status-err-text)]" : "text-[var(--status-ok-text)]"
                }`}
              >
                {latest.loss_pct.toFixed(1)}%
              </div>
              <div className="font-mono text-[10.5px] text-[var(--fg-muted)]">
                {latest.received}/{latest.sent} · {latest.timestamp}
              </div>
            </Card.Inset>
          </div>

          <Card.Inset className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-[11px] font-mono tabular-nums text-[var(--fg-secondary)]">
              {latest.target_ip} ·{" "}
              {hasOk
                ? `Min ${latest.min_ms.toFixed(1)} ms · Max ${latest.max_ms.toFixed(1)} ms`
                : t("All packets timed out", "Все пакеты потеряны")}
            </div>

            {latest.samples_ms.length >= 2 && (
              <svg viewBox="0 0 220 34" className="w-56 h-8 overflow-visible" aria-hidden="true">
                {latest.samples_ms.map((val, idx) => {
                  const x = (idx / Math.max(1, latest.samples_ms.length - 1)) * 212 + 4;
                  if (val === null) {
                    return (
                      <line key={idx} x1={x} x2={x} y1={4} y2={30} stroke="var(--status-err)" strokeWidth="2">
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
                      fill={val > latest.p95_ms ? "var(--status-warn)" : "var(--accent)"}
                      opacity={0.88}
                    >
                      <title>{`#${idx + 1}: ${val.toFixed(2)} ms`}</title>
                    </rect>
                  );
                })}
              </svg>
            )}

            <div className="flex items-center gap-2.5">
              {hasOk && (
                <button
                  type="button"
                  onClick={onPinBaseline}
                  className="text-[11.5px] font-medium text-[var(--accent-text)] hover:underline"
                >
                  {t("Pin Baseline", "Зафикс. базу")}
                </button>
              )}
              {baseline && (
                <button
                  type="button"
                  onClick={onResetBaseline}
                  className="text-[11.5px] text-[var(--fg-secondary)] hover:text-[var(--fg-primary)] underline"
                >
                  {t("Reset Baseline", "Сбросить базу")}
                </button>
              )}
            </div>
          </Card.Inset>
        </div>
      )}
    </Card>
  );
}
