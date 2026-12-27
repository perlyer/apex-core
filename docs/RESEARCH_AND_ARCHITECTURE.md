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
   - **Auto-Backup Engine**: Before any registry key is touched for the first time, its original state (existence, value type, raw data) is captured into an immutable `baseline.json` plus a timestamped `snapshot_YYYYMMDD_HHMMSS.json`.
   - **Live Mode with Safety-First Auto-Backup**: Runs in Live mode by default with automatic `SafetyVault` backups before every mutation. **Dry-Run Mode** can be toggled anytime (and is also offered in Onboarding) to simulate mutations and log exact API calls/registry paths without touching the system.
   - **1-Click Full Revert**: Restores every modified registry key and power-plan baseline (`power_baseline.json`) back to its original Windows state.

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
    * `SetProcessDefaultCpuSets` (preferred soft Windows 10/11 scheduler hint; falls back to `SetProcessAffinityMask` only if CPU Sets fail and `<=64` logical threads) + `SetPriorityClass` (`HIGH_PRIORITY_CLASS` / `BELOW_NORMAL_PRIORITY_CLASS`) + `SetProcessInformation(ProcessPowerThrottling)` (disables throttling for games; enables Windows 11 **EcoQoS** for background offload).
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
  * **Zero-PowerShell Elevated Autostart & Native Updater**: Uses `ShellExecuteExW("runas")` + `WaitForSingleObject` for Task Scheduler elevation and a built-in `--apex-update-helper` mode inside `ApexCore.exe` for NSIS/MSI/portable updates (zero `powershell.exe` invocations in `src-tauri/src/`).
  * **Battery / AC Auto-Adaptation (`GetSystemPowerStatus`)**: Detects laptop battery transitions in real time and automatically clamps Boost timer to `1.0 ms` while restoring the OS power plan when unplugged.
  * **16-Point Audit & Overlay Conflict Detector**: Extends the PCIe/SMBIOS/Startup audit with detection of known DPC-heavy overlays/RGB agents (Nahimic, Armoury Crate, iCUE, Wallpaper Engine, Overwolf, Medal, NZXT CAM, G HUB, RTSS) and 1-click EcoQoS offload.
  * **Frame-Time A/B Analyzer**: Pure TypeScript PresentMon / CapFrameX / FrameView / RTSS CSV parser computing Avg, 1% Low, 0.1% Low, P99, and stutter deltas with overlaid dual SVG curves.
  * **PCIe Link, SMBIOS RAM & Startup Audit (16 checks)**: Reads live vs max PCIe link speed/width via `CM_Get_DevNode_PropertyW` (GPU, NVMe, NIC), parses SMBIOS Type 17 memory speed via `GetSystemFirmwareTable(RSMB, 0, ...)`, and audits enabled 64/32-bit startup entries (`Run`/`WOW6432Node` minus disabled `StartupApproved`).
  * **Auto-Updater (`WinHTTP`)**: Uses native Win32 `WinHTTP` (`winhttp_get`) with HTTPS-only enforcement, `WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP`, throttled download progress events, and mandatory FIPS 180-4 SHA-256 checksum verification (zero PowerShell HTTP calls).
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

---

## 3. Application Architecture

```text
apex-core/
├── docs/
│   └── RESEARCH_AND_ARCHITECTURE.md
├── src/                               # React 19 + TypeScript + Tailwind v4 Frontend
│   ├── components/                    # Sidebar, TopBar, TechInfoTooltip (Zero-Placebo)
│   ├── pages/                         # Dashboard, CpuCores, GpuInterrupts, RamTimer, BackupsLogs
│   ├── lib/                           # Tauri invoke bridge
│   └── types/                         # Shared TypeScript DTO definitions
└── src-tauri/                         # Rust Backend (Tauri v2)
    └── src/
        ├── lib.rs                     # Slim entrypoint, builder, RunEvent::Exit cleanup
        ├── state.rs                   # AppState, Boost pipeline, pending-reboot helpers
        ├── tray.rs                    # System tray menu (Desktop/Laptop/Purge) & status icon
        ├── background.rs              # Hotkey listener, Autopilot/Watchdog & Auto-Purge loops
        ├── commands.rs                # Typed async Tauri IPC commands
        └── modules/
            ├── safety_vault.rs        # Elevation, Dry-Run, Baseline/Snapshots, Audit Log
            ├── drift_guard.rs         # desired_tweaks.json OS/driver drift detection & re-apply
            ├── net_probe.rs           # Native Win32 iphlpapi.dll ICMP ping & jitter probe
            ├── cpu_manager.rs         # CPPC2 Topology, Live Per-Core Load, Process Watchdog
            ├── gpu_interrupts.rs      # PCI Enum, PCIe link, MSI Mode, IRQ Affinity, ReBAR, HAGS
            └── memory_timer.rs        # GlobalMemory + PDH, Standby Purge, Timer Resolution
```

### Persistence Layout (`%LOCALAPPDATA%\ApexCore\`)

* `backups/baseline.json` — Immutable first-seen original Windows Registry values for 1-click full revert.
* `backups/power_baseline.json` — Original Windows power-plan GUID and AC value indices (USB Suspend, PCIe ASPM, Core Parking).
* `backups/desired_tweaks.json` — Applied Registry and Power AC tweaks tracked by Config Drift Guardian.
* `backups/snapshot_YYYYMMDD_HHMMSS.json` — Timestamped pre-mutation snapshots.
* `backups/audit_log.jsonl` — Append-only structured audit log of every Dry-Run and Live action (rotated above 512 KB to latest 500 entries).
* `settings.json` — Persisted UI/behavior preferences, global hotkey, exclusions, and `onboarding_completed`.
* `sessions.json` — Recent completed Live Boost session summaries (up to 20 records).
* `watchdog_rules.json` — Persisted Process Watchdog rules and presets.
* `memory_timer_config.json` — Persisted Standby RAM dual-threshold auto-purge and game-timer settings.
* `startup.log` — Early startup/elevation diagnostics log.
