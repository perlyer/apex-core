import { useEffect, useState } from "react";
import { Cpu, Laptop, Monitor, Radio, ShieldCheck, Sparkles } from "lucide-react";
import { AnimatedModal, ToggleSwitch } from "./UiMotion";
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
  onComplete: (opts: { profile: "esports" | "laptop"; streamerMode: boolean; dryRun: boolean; openAudit: boolean }) => void;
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
    >
      <div className="space-y-4">
        <div className="border-b border-white/[0.08] pb-3 flex items-start justify-between gap-3">
          <div>
            <div className="apex-micro-badge text-blue-400 inline-flex items-center gap-1.5">
              <Sparkles className="h-3 w-3" />
              <span>{t("WELCOME TO APEXCORE", "ДОБРО ПОЖАЛОВАТЬ В APEXCORE")}</span>
            </div>
            <h2 className="apex-hero-title text-lg text-zinc-100 mt-1">
              {t("Quick 15-Second Setup", "Быстрая настройка за 15 секунд")}
            </h2>
            <p className="text-xs text-zinc-400 mt-1">
              {t(
                "100% user-mode optimizer (Zero Ring-0). Safe for Vanguard, EAC, BattlEye & VAC.",
                "100% user-mode оптимизатор (Zero Ring-0). Безопасен для Vanguard, EAC, BattlEye и VAC."
              )}
            </p>
          </div>
          {onChangeLanguage && (
            <div className="inline-flex shrink-0 items-center rounded-md border border-white/10 bg-[#0b0c10] p-0.5 text-[10px] font-mono">
              {(["en", "ru"] as const).map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => onChangeLanguage(code)}
                  className={`px-2 py-0.5 rounded transition-colors ${
                    lang === code
                      ? "bg-blue-500/25 text-blue-200 font-semibold"
                      : "text-zinc-500 hover:text-zinc-200"
                  }`}
                >
                  {code.toUpperCase()}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Hardware detection card */}
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0c10] p-3 text-xs space-y-1.5">
          <div className="flex items-center gap-2 text-zinc-200 font-medium">
            <Cpu className="h-3.5 w-3.5 text-blue-400" />
            <span className="truncate">{topology?.brand_name ?? t("Scanning CPU...", "Поиск CPU...")}</span>
          </div>
          <div className="flex flex-wrap gap-1.5 font-mono text-[10.5px]">
            {topology && (
              <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                {topology.physical_cores_count}C / {topology.logical_threads_count}T
              </span>
            )}
            {topology?.has_vcache_ccd && (
              <span className="px-2 py-0.5 rounded bg-violet-500/20 text-violet-300 border border-violet-500/35">
                3D V-Cache CCD
              </span>
            )}
            {topology?.is_hybrid && (
              <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
                P/E Hybrid
              </span>
            )}
            {primaryGpu && (
              <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 truncate max-w-[260px]">
                {primaryGpu.name}
              </span>
            )}
          </div>
        </div>

        {/* Profile selection */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => setProfile("esports")}
            className={`rounded-xl border p-3 text-left transition-colors ${
              profile === "esports"
                ? "border-blue-500/60 bg-blue-500/15 text-zinc-100"
                : "border-white/[0.08] bg-[#0b0c10] text-zinc-400 hover:border-white/20"
            }`}
          >
            <Monitor className="h-4 w-4 text-blue-400 mb-1.5" />
            <div className="text-xs font-semibold">{t("Desktop · 0.5 ms", "ПК · 0.5 мс")}</div>
            <div className="text-[10.5px] text-zinc-400 mt-0.5">
              {t("Max responsiveness + High Perf", "Макс. отклик + High Perf")}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setProfile("laptop")}
            className={`rounded-xl border p-3 text-left transition-colors ${
              profile === "laptop"
                ? "border-blue-500/60 bg-blue-500/15 text-zinc-100"
                : "border-white/[0.08] bg-[#0b0c10] text-zinc-400 hover:border-white/20"
            }`}
          >
            <Laptop className="h-4 w-4 text-emerald-400 mb-1.5" />
            <div className="text-xs font-semibold">{t("Laptop · 1.0 ms", "Ноутбук · 1.0 мс")}</div>
            <div className="text-[10.5px] text-zinc-400 mt-0.5">
              {t("Quiet thermals, battery-friendly", "Тихий режим, бережёт батарею")}
            </div>
          </button>
        </div>

        {/* Toggles */}
        <div className="space-y-2">
          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-zinc-200">
              <Radio className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>{t("Streamer Mode (protect OBS / Discord)", "Режим стримера (защита OBS / Discord)")}</span>
            </div>
            <ToggleSwitch
              checked={streamerMode}
              onChange={setStreamerMode}
              accent="emerald"
              ariaLabel={t("Streamer Mode (protect OBS / Discord)", "Режим стримера (защита OBS / Discord)")}
            />
          </div>
          <div className="rounded-lg border border-white/[0.08] bg-[#0b0c10] px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-zinc-200">
              <ShieldCheck className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              <span>{t("Start in Dry-Run preview (no OS changes)", "Начать в Dry-Run (только симуляция)")}</span>
            </div>
            <ToggleSwitch
              checked={dryRun}
              onChange={setDryRun}
              accent="amber"
              ariaLabel={t("Start in Dry-Run preview (no OS changes)", "Начать в Dry-Run (только симуляция)")}
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-white/[0.08]">
          <button
            type="button"
            onClick={() => onComplete({ profile, streamerMode, dryRun, openAudit: false })}
            className="text-xs text-zinc-400 hover:text-zinc-200 px-2 py-1.5"
          >
            {t("Skip", "Пропустить")}
          </button>
          <button
            type="button"
            onClick={() => onComplete({ profile, streamerMode, dryRun, openAudit: true })}
            className="rounded-lg bg-blue-500 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-400 shadow-[0_0_20px_rgba(59,130,246,0.3)]"
          >
            {t("Save & Run System Audit", "Сохранить и запустить аудит")}
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}
