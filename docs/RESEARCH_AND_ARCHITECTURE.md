# ApexCore — Technical Research & Architecture Specification

> **Project Name:** ApexCore (`apex-core`)
> **Target Platform:** Windows 10 (21H2+) & Windows 11 (x64)
> **Stack:** Rust (Tauri v2 Backend) + React 19 / TypeScript / Tailwind CSS v4 (WebView2 Frontend)
> **Core Principle:** Zero-Placebo, Zero Ring 0 Drivers, 100% Anti-Cheat Safe, Full Auditability & Rollback

---

## 1. Core Engineering Philosophy

Many legacy "PC optimizers" rely on placebo registry tweaks or ship vulnerable third-party Ring 0 kernel drivers (such as `WinRing0.sys`), which create severe security risks and trigger modern anti-cheat systems (**Riot Vanguard**, **FACEIT AC**, **Ricochet**, **EasyAntiCheat**, **BattlEye**).

**ApexCore** strictly operates in **User-Mode** using documented Windows NT mechanisms, Win32 APIs, official configuration registries, and standard NTAPI system calls:

1. **Zero Custom Kernel Drivers (`.sys`)**: No Ring 0 code injection or unsigned drivers.
2. **Zero-Placebo Principle**: Every single toggle and action exposes an `(i)` technical breakdown detailing the exact Win32/NTAPI function, DLL, or Windows Registry key & value modified.
3. **Safety-First Mutation**:
   - **Auto-Backup Engine**: Before any registry key is touched for the first time, its original state (existence, exact `REG_VALUE_TYPE` via `original_raw_type` including `REG_EXPAND_SZ`/`REG_MULTI_SZ`, lossless `REG_QWORD` string serialization, and raw data) is atomically persisted (`write_json_atomic` sibling temp-file + rename, disk-before-memory commit) into an immutable `baseline.json` plus a timestamped `snapshot_YYYYMMDD_HHMMSS.json`.
   - **Live Mode with Strict Dry-Run Isolation**: Runs in Live mode by default with automatic `SafetyVault` backups before every mutation. **Dry-Run Mode** restores active live OS boosts upon entry and simulates all registry, power-plan, timer, latency-benchmark, and watchdog operations without mutating OS state or on-disk rules.
   - **1-Click Full Revert**: Restores every modified registry key (with exact original value types) and power-plan baseline (`power_baseline.json`) back to its original Windows state via serialized state helpers shared across IPC and system tray.

---

## 2. Subsystem Technical Research

### A. CPU: Preferred Cores (CPPC2 / ITBM 3.0), Heterogeneity & Scheduler

* **Silicon Quality & Preferred Cores**: Modern processors expose per-core silicon capability ratings via ACPI firmware tables: **AMD CPPC2** (*Collaborative Processor Performance Control*) and **Intel ITBM 3.0** (*Turbo Boost Max*). Windows reads these ratings and surfaces them to user-mode scheduling APIs.
* **Common Bottlenecks**:
  * Games spawning primary render/simulation threads on lower-binned cores or migrating across cores/CCDs (particularly impactful on dual-CCD AMD Ryzen X3D processors).
  * Scheduler placing background apps (browsers, launchers, overlays) on Golden P-cores, or placing latency-sensitive threads onto E-cores (Intel hybrid) or competing SMT siblings.
* **Legal User-Mode APIs**:
  * **Topology Discovery**:
    * `GetSystemCpuSetInformation` (`kernel32.dll`) returns `SYSTEM_CPU_SET_INFORMATION` records containing `Id` (CpuSetId), `Group`, `LogicalProcessorIndex`, `CoreIndex`, `LastLevelCacheIndex` (L3/CCD domain), `NumaNodeIndex`, `EfficiencyClass` (P-core vs E-core), `SchedulingClass` (CPPC2 / ITBM preferred rank), `Parked`, and `RealTime`.
    * `GetLogicalProcessorInformationEx` (`kernel32.dll`) with `RelationProcessorCore` and `RelationCache` identifies SMT/Hyper-Threading siblings and exact L1i/L1d/L2/L3 cache sizes.
  * **Per-Thread Telemetry**:
    * `NtQuerySystemInformation(SystemProcessorPerformanceInformation = 8)` (`ntdll.dll`) provides per-logical-processor idle, kernel, user, DPC, and interrupt times for accurate per-core utilization and DPC load calculation.
  * **Process Watchdog & Affinity**:
    * Pre-classifies kernel anti-cheat titles (Vanguard, EAC, BattlEye, FACEIT AC, Ricochet) and verifies live PID image paths (`query_process_image_path`) before any `OpenProcess(PROCESS_SET_INFORMATION)` write attempt so protected games are never opened for modification.
    * `SetProcessDefaultCpuSets` (preferred soft Windows 10/11 scheduler hint; falls back to `SetProcessAffinityMask` only if CPU Sets fail and `<=64` logical threads) + `SetPriorityClass` (`HIGH_PRIORITY_CLASS` / `BELOW_NORMAL_PRIORITY_CLASS`) + `SetProcessInformation(ProcessPowerThrottling)` (disables throttling for games; enables Windows 11 **EcoQoS** for background offload). Manual EcoQoS offloads (`manual = true`) are preserved across smart-boost ticks, and multi-group (>64 logical threads) topologies group cores/CCDs by `(group, index)` while capping PCIe IRQ affinity masks safely to Windows Processor Group 0 (`logical_index < 64`).
    * Exposes lossless 64-bit hex affinity masks (`affinity_mask_hex`, `assignment_mask_hex`, `active_target_mask_hex`) over IPC so CPUs with >52 logical threads never lose precision in JavaScript `number` parsing.
    * Presets:
      * **Pure Physical (No SMT)**: Primary non-SMT thread of every P-core + `High` priority.
      * **3D V-Cache CCD (`vcache_ccd`)**: Targets the largest L3 V-Cache CCD on asymmetric AMD Ryzen X3D CPUs (auto-selected during Boost on X3D chips).
      * **All P-Cores · SMT ON (`all_p_cores`)**: All threads on P-Cores + `High` priority.
      * **Golden Cores Priority**: Top-N physical cores by `(EfficiencyClass, SchedulingClass)` + `High` priority.
      * **Background Offload**: E-cores (on hybrid CPUs), non-V-Cache CCD (on asymmetric X3D CPUs), or lowest-ranked physical cores + `Below Normal` priority + EcoQoS.

### B. GPU & Interrupt Subsystem (MSI Mode, DPC/ISR Affinity, HAGS, ReBAR)

* **The Core 0 Interrupt Bottleneck**: PCIe devices (GPUs, NVMe controllers, NICs, USB xHCI, HD Audio) communicate with the CPU via hardware interrupts (IRQ) and Deferred Procedure Calls (DPCs). By default, Windows frequently routes device interrupts (`nvlddmkm.sys`, `amdkmdag.sys`, `dxgkrnl.sys`) to `Core 0`. When a game's main thread also saturates Core 0, DPC latency spikes cause micro-stutters (degrading 0.1% / 1% Low FPS).
* **Registry & CfgMgr32 Mechanisms**:
  * **PCIe Device Discovery (`CfgMgr32`)**: Enumerates `HKLM\SYSTEM\CurrentControlSet\Enum\PCI\<DeviceID>\<InstanceID>`, filters phantom devices via `CM_Locate_DevNodeW`, resolves localized names via `CM_Get_DevNode_PropertyW` (`DEVPKEY_Device_FriendlyName` / `DeviceDesc` / `BusReportedDeviceDesc`), and classifies devices by `ClassGUID` and `Service` (`Display`, `NVMe/Storage`, `Audio`, `Network`, `USB`).
  * **Power Plan Engine (`powrprof.dll`)**: Uses native `PowerGetActiveScheme`, `PowerSetActiveScheme`, `PowerReadACValueIndex`, `PowerWriteACValueIndex`, `PowerReadFriendlyName`, `PowerEnumerate`, and `PowerDuplicateScheme` (zero `powercfg.exe` subprocesses) with S0ix fallback scheme duplication and `power_baseline.json` restoration.
  * **Pure Native NIC Restart (`CfgMgr32`)**: Cycles physical network adapters using `CM_Locate_DevNodeW`, `CM_Disable_DevNode(CM_DISABLE_UI_NOT_OK)`, and `CM_Enable_DevNode` (zero `powershell.exe` runtime invocations).
  * **Network Ping & Jitter Probe (`iphlpapi.dll`)**: Native Win32 `IcmpCreateFile` / `IcmpSendEcho` / `IcmpCloseHandle` probe (12 packets, RFC 3550 jitter, P95 RTT) for before/after NIC verification.
  * **Zero-PowerShell Elevated Autostart & Native Updater**: Uses `ShellExecuteExW("runas")` + `WaitForSingleObject` (`WAIT_OBJECT_0` verified, `create_new` random XML in `base_dir`) for Task Scheduler elevation and a built-in `--apex-update-helper` mode inside `ApexCore.exe` for NSIS/MSI/portable updates (zero `powershell.exe` invocations in `src-tauri/src/`).
  * **Battery / AC Auto-Adaptation (`GetSystemPowerStatus`)**: Detects laptop battery transitions and live setting toggles in real time, clamping Boost timer to `1.0 ms` (taking precedence over per-game overrides) while restoring the OS power plan when unplugged.
  * **16-Point Audit, Smart Shader Cache Manager, 8-Launcher Scanner & Overlay Conflict Detector**: Extends the PCIe/SMBIOS/Startup audit with detection of known DPC-heavy overlays/RGB agents (Nahimic, Armoury Crate, iCUE, Wallpaper Engine, Overwolf, Medal, NZXT CAM, G HUB, RTSS) and 1-click EcoQoS offload; manages NVIDIA/AMD/Intel/DirectX shader caches (`DXCache`, `DxcCache`, `ComputeCache`, `D3DSCache`) with stale-only pruning (>30 days or pre-GPU-driver-update cutoff), `%LOCALAPPDATA%` free-space checks (`GetDiskFreeSpaceExW`), full ancestor-chain symlink/junction validation (`FILE_ATTRIBUTE_REPARSE_POINT`) + handle-confined deletion (`CreateFileW(FILE_FLAG_OPEN_REPARSE_POINT | DELETE)` + `GetFinalPathNameByHandleW`), and scoped static anti-cheat detection across Steam, Epic, Riot, GOG, Xbox, EA App, Ubisoft Connect, and Battle.net installs (never climbing into shared parent library roots).
  * **GPU Driver Update Drift Detection**: Reads `DEVPKEY_Device_DriverVersion` and `DEVPKEY_Device_DriverDate` via `CM_Get_DevNode_PropertyW`, persists baseline driver state in `gpu_driver_state.json`, and alerts via Config Drift Guardian when a GPU driver update may have reset MSI/IRQ settings and flushed the driver shader cache.
  * **Frame-Time A/B Analyzer**: Pure TypeScript PresentMon / CapFrameX / FrameView / RTSS CSV parser computing Avg, 1% Low, 0.1% Low, P99, and stutter deltas with overlaid dual SVG curves.
  * **PCIe Link, SMBIOS RAM & Startup Audit (16 checks)**: Reads live vs max PCIe link speed/width via `CM_Get_DevNode_PropertyW` (GPU, NVMe, NIC), parses SMBIOS Type 17 memory speed via `GetSystemFirmwareTable(RSMB, 0, ...)`, and audits enabled 64/32-bit startup entries (`Run`/`WOW6432Node` minus disabled `StartupApproved`).
  * **Auto-Updater (`WinHTTP`)**: Uses native Win32 `WinHTTP` (`winhttp_get`, `CARGO_PKG_VERSION` User-Agent) with HTTPS-only enforcement, `WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP`, cached-release URL/SHA-256 validation, deterministic checksum selection (`<asset>.sha256` → `SHA256SUMS.txt`), staging in `%LOCALAPPDATA%\ApexCore\updates\` (never `%TEMP%`), and helper-side FIPS 180-4 SHA-256 re-verification before execution (with unquoted NSIS `raw_arg("/D=...")`).
  * **MSI Mode (Message Signaled Interrupts)**:
    * Key: `...\Device Parameters\Interrupt Management\MessageSignaledInterruptProperties`
    * Value: `MSISupported` (`REG_DWORD`: `1` = enabled, `0` = line-based IRQ).
    * Eliminates legacy pin-based IRQ sharing and reduces interrupt latency. Requires reboot to take effect.
  * **Interrupt Affinity Policy**:
    * Key: `...\Device Parameters\Interrupt Management\Affinity Policy`
    * Values: `DevicePolicy = 4` (`IrqPolicySpecifiedProcessors`, `REG_DWORD`) and `AssignmentSetOverride` (`REG_BINARY` 8-byte little-endian bitmask targeting a dedicated, non-Core-0 physical P-core).
    * Active runtime routing can be observed in `Affinity Policy - Temporal` (`TargetSet`).
  * **Graphics & Bus Features**:
    * **HAGS (Hardware-Accelerated GPU Scheduling)**: `HKLM\SYSTEM\CurrentControlSet\Control\GraphicsDrivers\HwSchMode` (`2` = Enabled, `1` = Disabled).
    * **Game Mode**: `HKCU\Software\Microsoft\GameBar\AutoGameModeEnabled` / `AllowAutoGameMode`.
    * **Windowed Optimizations (Flip Model)**: `HKCU\Software\Microsoft\DirectX\UserGpuPreferences\DirectXUserGlobalSettings` (`SwapEffectUpgradeEnable`).
    * **Resizable BAR (ReBAR)**: Inspected directly via Windows Configuration Manager API (`CM_Locate_DevNodeW`, `CM_Get_First_Log_Conf(ALLOC_LOG_CONF)`, `CM_Get_Next_Res_Des` for `ResType_MemLarge` / `ResType_Mem`). A GPU memory BAR larger than 256 MB indicates active Resizable BAR.

### C. RAM & System Timer Resolution

* **Standby Cache & Page Lists**:
  * Windows aggressively caches file I/O in the Standby List. Under sudden memory allocation bursts in heavy games, memory manager reclamation can introduce frame-time hitches if Standby pages dominate while Free pages drop near zero.
  * **Telemetry (Locale-Independent)**:
    * `GlobalMemoryStatusEx` for Total, In-Use, Available, and Memory Load %.
    * PDH English counters via `PdhOpenQueryW` + `PdhAddEnglishCounterW` (works on all Windows UI locales without requiring Admin rights):
      * `\Memory\Standby Cache Core Bytes`
      * `\Memory\Standby Cache Normal Priority Bytes`
      * `\Memory\Standby Cache Reserve Bytes`
      * `\Memory\Modified Page List Bytes`
      * `\Memory\Free & Zero Page List Bytes`
  * **Safe Purge Mechanism**:
    * Acquire `SeProfileSingleProcessPrivilege` on the process token via `OpenProcessToken` + `LookupPrivilegeValueW` + `AdjustTokenPrivileges`.
    * Call `NtSetSystemInformation(SystemMemoryListInformation = 80, &command, 4)` (`ntdll.dll`):
      * `MemoryPurgeStandbyList = 4`
      * `MemoryPurgeLowPriorityStandbyList = 5`
      * `MemoryEmptyWorkingSets = 2`
  * **Smart Auto-Trigger Guard**: Never blindly purge on a fixed 5-second interval (which destroys OS file-cache hit rates). Only trigger when **both** conditions hold simultaneously (`Standby > X MB` AND `Free < Y MB`) with a configurable cooldown.
* **System Timer Resolution**:
  * Default Windows tick interval is `15.625 ms` (`156250` 100-ns units).
  * `NtQueryTimerResolution` / `NtSetTimerResolution` (`ntdll.dll`) allow requesting `0.500 ms` (`5000` 100-ns units) while gaming to reduce thread scheduler sleep jitter and input latency, automatically releasing the request when the game closes or when ApexCore exits.
  * Windows 11 `GlobalTimerResolutionRequests`: `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\kernel\GlobalTimerResolutionRequests` (`REG_DWORD = 1`), controlling whether per-process timer requests apply system-wide across background/foreground apps.

### D. ETW Stutter Flight Recorder & Root-Cause Attribution (`etw_recorder.rs`)

* **Zero Ring-0 Passive Tracing**: Opens two read-only real-time ETW sessions (`StartTraceW` / `EnableTraceEx2` / `OpenTraceW` / `ProcessTrace`) serialized via `lifecycle_lock` with `OpenTraceW` handshake error handling, `ActiveSessions::drop` cleanup, strict Dry-Run isolation, 8-byte-aligned `Vec<u64>` Win32 property/module buffers, `EVENT_HEADER_FLAG_PROCESSOR_INDEX` validation, and `PROCESS_TRACE_MODE_RAW_TIMESTAMP` (unified QPC clock) with clean `ControlTraceW(EVENT_TRACE_CONTROL_STOP)` shutdown on stop/exit:
  * **Kernel System Logger (`ApexCore-Kernel-ETW`, `EVENT_TRACE_SYSTEM_LOGGER_MODE`)**: Captures ISR/DPC bursts, hard page faults, and slow disk I/O without hijacking the legacy singleton `NT Kernel Logger`. Maps DPC/ISR routine addresses to exact `.sys` kernel drivers via lock-free binary search over a `NtQuerySystemInformation(SystemModuleInformation = 11)` module table (with `EnumDeviceDrivers` fallback).
  * **Graphics & Audio Providers (`ApexCore-Frame-ETW`)**: Subscribes to `Microsoft-Windows-DXGI` (Present), `Microsoft-Windows-DxgKrnl` (Vulkan/DX12 flips without double-counting DXGI + VidMm VRAM paging), `Microsoft-Windows-D3D12` (narrowed PSO/shader compilation event IDs 35–48), `Microsoft-Windows-Dwm-Core` (`SCHEDULE_GLITCH` with 50 ms deduplication), `Microsoft-Windows-Audio` (`GlitchDetection` channel Event IDs 26–49), and `Microsoft-Windows-Antimalware-Engine` (narrowed scan event IDs 1, 2, 5, 6, 14, 15).
* **Zero-Alloc Rolling Ring Buffer & ~280 ms Watermark Freeze**: Pre-allocates a 4096-slot circular buffer of fixed `Copy` events (`HotEvent`), caches foreground PID atomically outside the callback lock, and offloads `stutter_events.json` disk writes to a dedicated writer thread. Filters loading pauses (`≥ 2 s`), coordinates dual-session kernel/frame watermarks (with 1500 ms safety bound), computes display-Hz-scaled spike and cadence-judder thresholds, and freezes a `[-250 ms, +30 ms]` window around each hitch to rank probable causes (`0.0–1.0` confidence) linked directly to ApexCore 1-click fixes.

---

## 3. Application Architecture

```text
apex-core/
├── docs/
│   ├── index.html                     # Bilingual EN/RU Fluent Precision landing page (Dark/Light)
│   ├── CODE_SIGNING.md
│   └── RESEARCH_AND_ARCHITECTURE.md
├── public/
│   └── favicon.svg
├── src/                               # React 19 + TypeScript + Tailwind v4 Frontend
│   ├── components/                    # Sidebar, TopBar, CompactHud, CommandPalette, OnboardingModal, FrametimeAnalyzerModal, TechInfoTooltip, UiMotion, Toast, BootSplash, BrandMark
│   │   └── ui/                        # Shared Fluent Precision primitives (Button, Card, Badge, Tabs, SegmentedControl, Field, MetricTile, SectionHeader, EmptyState, useAnchoredPopover)
│   ├── pages/                         # Dashboard, CpuCores, GpuInterrupts, RamTimer, StutterRecorder, BackupsLogs
│   ├── lib/                           # Tauri invoke bridge (tauri.ts), i18n.tsx, theme.tsx (Theme + Windows 11 Acrylic/Mica/Solid with Win10 fallback), frametimeParser.ts
│   └── types/                         # Shared TypeScript DTO definitions
└── src-tauri/                         # Rust Backend (Tauri v2)
    └── src/
        ├── lib.rs                     # Slim entrypoint, builder, RunEvent::Exit cleanup
        ├── state.rs                   # AppState, Boost pipeline, pending-reboot helpers
        ├── tray.rs                    # System tray menu (Desktop/Laptop/Purge) & status icon
        ├── background.rs              # Hotkey listener, Autopilot/Watchdog & Auto-Purge loops
        ├── commands.rs                # Typed async Tauri IPC commands + main-thread Windows 10/11 DWM Acrylic/Mica/Solid appearance (`set_window_appearance`)
        └── modules/
            ├── safety_vault.rs        # Elevation, Dry-Run, Baseline/Snapshots, Audit Log
            ├── settings.rs            # Settings, Built-in Presets, Share Codes, Session History, WinHTTP Updater
            ├── drift_guard.rs         # desired_tweaks.json & gpu_driver_state.json drift detection & re-apply
            ├── etw_recorder.rs        # Passive ETW Flight Recorder, Live .sys DPC Attribution & Stutter Scoring
            ├── diagnostics.rs         # 16-Point Audit, Latency Benchmark, Smart Shader Cache, 8-Launcher & Anti-Cheat Scanner
            ├── cpu_manager.rs         # CPPC2 Topology, Live Per-Core Load, Process Watchdog
            ├── gpu_interrupts.rs      # PCI Enum, PCIe link, GPU Driver Version/Date, MSI Mode, IRQ Affinity, ReBAR, HAGS
            ├── nic_tuner.rs           # NIC Advanced Flags, Pure CfgMgr32 Reconnect, MMCSS Gaming Profile
            ├── power_plan.rs          # Native powrprof.dll Power Plans, USB Suspend, PCIe ASPM, Core Parking
            ├── net_probe.rs           # Native Win32 iphlpapi.dll ICMP ping & jitter probe
            └── memory_timer.rs        # GlobalMemory + PDH, Standby Purge, Timer Resolution
```

### Persistence Layout (`%LOCALAPPDATA%\ApexCore\`)

* `backups/baseline.json` — Immutable, atomically written first-seen original Windows Registry values (preserving raw `REG_*` types) for 1-click full revert.
* `backups/power_baseline.json` — Original Windows power-plan GUID and AC value indices (USB Suspend, PCIe ASPM, Core Parking).
* `backups/snapshot_YYYYMMDD_HHMMSS.json` — Timestamped pre-mutation snapshots.
* `backups/audit_log.jsonl` — Append-only structured audit log of every Dry-Run and Live action (rotated above 512 KB to latest 500 entries).
* `desired_tweaks.json` — Atomically persisted Registry and Power AC tweaks tracked by Config Drift Guardian (`%LOCALAPPDATA%\ApexCore\desired_tweaks.json`).
* `gpu_driver_state.json` — Last-seen primary GPU driver version baseline for update drift alerts.
* `stutter_events.json` — Latest captured ~280 ms ETW Flight Recorder stutter reports (up to 50 records).
* `updates/` — Staged installer downloads verified by FIPS 180-4 SHA-256 before and inside `--apex-update-helper`.
* `settings.json` — Persisted UI/behavior preferences, global hotkey, exclusions, and `onboarding_completed`.
* `sessions.json` — Recent completed Live Boost session summaries (up to 20 records).
* `watchdog_rules.json` — Persisted Process Watchdog rules and presets.
* `memory_timer_config.json` — Persisted Standby RAM dual-threshold auto-purge and game-timer settings.
* `startup.log` — Early startup/elevation diagnostics log.
