import { useEffect, useState } from "react";
import { Cpu, Laptop, Monitor, Radio, ShieldCheck } from "lucide-react";
import { AnimatedModal, ToggleSwitch } from "./UiMotion";
import { Badge, Button, Card, SegmentedControl } from "./ui";
import { useLang, type AppLang } from "../lib/i18n";
import type { CpuTopology, PciDeviceInfo } from "../types/apex";

export function OnboardingModal({
  open,
  topology,
  pciDevices,
  initialDryRun = false,
  onChangeLanguage,
  onComplete,
}: {
  open: boolean;
  topology: CpuTopology | null;
  pciDevices: PciDeviceInfo[];
  initialDryRun?: boolean;
  onChangeLanguage?: (lang: AppLang) => void;
  onComplete: (opts: {
    profile: "esports" | "laptop";
    streamerMode: boolean;
    dryRun: boolean;
    openAudit: boolean;
  }) => void;
}) {
  const { lang, t } = useLang();
  const [profile, setProfile] = useState<"esports" | "laptop">("esports");
  const [streamerMode, setStreamerMode] = useState(false);
  const [dryRun, setDryRun] = useState(initialDryRun);

  useEffect(() => {
    if (open) {
      setDryRun(initialDryRun);
    }
  }, [initialDryRun, open]);

  const primaryGpu =
    pciDevices.find((d) => d.is_discrete_gpu) ?? pciDevices.find((d) => d.category === "gpu");

  return (
    <AnimatedModal
      open={open}
      onClose={() => onComplete({ profile, streamerMode, dryRun, openAudit: false })}
      maxWidthClass="max-w-lg"
      ariaLabel={t("Quick 15-Second Setup", "Быстрая настройка за 15 секунд")}
    >
      <div className="space-y-4">
        <div className="border-b border-[var(--border-subtle)] pb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="apex-micro-badge text-[var(--accent-text)]">
              {t("WELCOME TO APEXCORE", "ДОБРО ПОЖАЛОВАТЬ В APEXCORE")}
            </div>
            <h2 className="apex-hero-title text-[17px] text-[var(--fg-primary)] mt-1">
              {t("Quick 15-Second Setup", "Быстрая настройка за 15 секунд")}
            </h2>
            <p className="text-xs text-[var(--fg-secondary)] mt-1">
              {t(
                "100% user-mode optimizer (Zero Ring-0). Safe for Vanguard, EAC, BattlEye & VAC.",
                "100% user-mode оптимизатор (Zero Ring-0). Безопасен для Vanguard, EAC, BattlEye и VAC."
              )}
            </p>
          </div>
          {onChangeLanguage && (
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
          )}
        </div>

        <Card.Inset className="p-3 text-xs space-y-2">
          <div className="flex items-center gap-2 text-[var(--fg-primary)] font-medium min-w-0">
            <Cpu className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
            <span className="truncate">{topology?.brand_name ?? t("Scanning CPU…", "Поиск CPU…")}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {topology && (
              <Badge mono>
                {topology.physical_cores_count}C / {topology.logical_threads_count}T
              </Badge>
            )}
            {topology?.has_vcache_ccd && (
              <Badge tone="vcache" mono>
                3D V-Cache CCD
              </Badge>
            )}
            {topology?.is_hybrid && (
              <Badge tone="info" mono>
                P/E Hybrid
              </Badge>
            )}
            {primaryGpu && (
              <Badge mono title={primaryGpu.name} className="max-w-[260px]">
                {primaryGpu.name}
              </Badge>
            )}
          </div>
        </Card.Inset>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            aria-pressed={profile === "esports"}
            onClick={() => setProfile("esports")}
            className={`rounded-lg border p-3 text-left ${
              profile === "esports"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--fg-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--fg-secondary)] hover:border-[var(--border-strong)]"
            }`}
          >
            <Monitor
              className={`h-4 w-4 mb-1.5 ${
                profile === "esports" ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]"
              }`}
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <div className="text-xs font-semibold text-[var(--fg-primary)]">
              {t("Desktop · 0.5 ms", "ПК · 0.5 мс")}
            </div>
            <div className="text-[11px] text-[var(--fg-secondary)] mt-0.5">
              {t("Max responsiveness + High Perf", "Макс. отклик + High Perf")}
            </div>
          </button>

          <button
            type="button"
            aria-pressed={profile === "laptop"}
            onClick={() => setProfile("laptop")}
            className={`rounded-lg border p-3 text-left ${
              profile === "laptop"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--fg-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--fg-secondary)] hover:border-[var(--border-strong)]"
            }`}
          >
            <Laptop
              className={`h-4 w-4 mb-1.5 ${
                profile === "laptop" ? "text-[var(--accent-text)]" : "text-[var(--fg-muted)]"
              }`}
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <div className="text-xs font-semibold text-[var(--fg-primary)]">
              {t("Laptop · 1.0 ms", "Ноутбук · 1.0 мс")}
            </div>
            <div className="text-[11px] text-[var(--fg-secondary)] mt-0.5">
              {t("Quiet thermals, battery-friendly", "Тихий режим, бережёт батарею")}
            </div>
          </button>
        </div>

        <div className="space-y-2">
          <Card.Inset className="px-3 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[var(--fg-primary)] min-w-0">
              <Radio className="h-4 w-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <span className="truncate">
                {t("Streamer Mode (protect OBS / Discord)", "Режим стримера (защита OBS / Discord)")}
              </span>
            </div>
            <ToggleSwitch
              checked={streamerMode}
              onChange={setStreamerMode}
              accent="accent"
              ariaLabel={t("Streamer Mode (protect OBS / Discord)", "Режим стримера (защита OBS / Discord)")}
            />
          </Card.Inset>

          <Card.Inset className="px-3 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[var(--fg-primary)] min-w-0">
              <ShieldCheck className="h-4 w-4 text-[var(--status-warn-text)] shrink-0" strokeWidth={1.65} aria-hidden="true" />
              <span className="truncate">
                {t("Start in Dry-Run preview (no OS changes)", "Начать в Dry-Run (только симуляция)")}
              </span>
            </div>
            <ToggleSwitch
              checked={dryRun}
              onChange={setDryRun}
              accent="amber"
              ariaLabel={t("Start in Dry-Run preview (no OS changes)", "Начать в Dry-Run (только симуляция)")}
            />
          </Card.Inset>
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-[var(--border-subtle)]">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onComplete({ profile, streamerMode, dryRun, openAudit: false })}
          >
            {t("Skip", "Пропустить")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onComplete({ profile, streamerMode, dryRun, openAudit: true })}
          >
            {t("Save & Run System Audit", "Сохранить и запустить аудит")}
          </Button>
        </div>
      </div>
    </AnimatedModal>
  );
}
