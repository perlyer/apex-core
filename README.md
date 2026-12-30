<div align="center">

<img src=".github/readme/logo.png" alt="ApexCore Logo" width="88" />

# ApexCore

**Anti-cheat-safe user-mode gaming & FPS optimizer for Windows 10/11 (Zero Ring-0)**  
Lower input lag, reduce micro-stutters, and boost 1% Low FPS — up to **15.95× lower P99 scheduler wakeup latency**, **17.8× lower frame jitter**, and **5.66× higher 1% Low FPS** under heavy background contention, in a tiny **3.31 MiB** installer.

[![Rust](https://img.shields.io/badge/Rust-stable-17181B?style=flat-square&logo=rust&logoColor=white)](src-tauri/Cargo.toml)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-1F9D5C?style=flat-square&logo=tauri&logoColor=white)](src-tauri/tauri.conf.json)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-1F9D5C?style=flat-square)](#core-architecture)
[![Safety](https://img.shields.io/badge/Kernel%20Drivers-Zero%20Ring--0-1F9D5C?style=flat-square)](#safety--rollback)
[![Installer](https://img.shields.io/badge/NSIS%20Setup-3.31%20MiB-2A2D34?style=flat-square)](https://github.com/perlyer/apex-core/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc?style=flat-square)](LICENSE)

[Download](https://github.com/perlyer/apex-core/releases/latest) · [Install](#download--install) · [Benchmarks](#real-hardware-benchmarks) · [FAQ](#faq) · [Website](https://perlyer.github.io/apex-core/) · [Русский](README.ru.md) · [Changelog](CHANGELOG.md)

</div>

---

## Interface Preview

<div align="center">
  <img src=".github/readme/preview.png" alt="ApexCore Desktop Interface" width="100%" />
</div>

---

## Download & Install

Download the latest Windows 10/11 x64 release from [GitHub Releases](https://github.com/perlyer/apex-core/releases/latest):

| Package | Size | Notes |
| :--- | :--- | :--- |
| **[`ApexCore_0.4.0_x64-setup.exe`](https://github.com/perlyer/apex-core/releases/latest)** | `3.31 MiB` | **Recommended** — lightweight NSIS installer with desktop/tray integration |
| **[`ApexCore_0.4.0_x64_en-US.msi`](https://github.com/perlyer/apex-core/releases/latest)** | `5.13 MiB` | Standard Windows Installer package |
| **[`ApexCore-portable-x64.exe`](https://github.com/perlyer/apex-core/releases/latest)** | `13.48 MiB` | Standalone portable executable (no install required) |

> **Windows SmartScreen:** Open-source binaries are not EV-signed. If SmartScreen prompts on first launch, click **More info → Run anyway**. Every release includes `SHA256SUMS.txt` and per-file `.sha256` checksums so you can verify file integrity before running.

---

## Real Hardware Benchmarks

Measured locally across **3 trials (median)** on a real desktop PC running **Windows 11 Pro (Build 26300)**:

> **Test Rig:** `AMD Ryzen 7 7700 (8C/16T)` · `NVIDIA GeForce RTX 4060 Ti` · `32 GB RAM` · `Windows 11 Build 26300`

<div align="center">
  <img src=".github/readme/benchmarks.png" alt="ApexCore Hardware Benchmarks" width="100%" />
</div>

### Summary Comparison (Baseline vs ApexCore Boost)

| Scenario & Metric | Windows Baseline | ApexCore Boost | Measured Gain |
| :--- | :--- | :--- | :--- |
| **P99 Wakeup Latency (`Sleep(1)` under 16T load)** | `31.987 ms` | `2.006 ms` | **15.95× faster** |
| **Avg Wakeup Latency (`Sleep(1)` under 16T load)** | `10.214 ms` | `1.517 ms` | **6.73× faster** |
| **NTAPI System Timer Quantum (`NtSetTimerResolution`)** | `15.625 ms` *(OS default)* | `0.500 ms` | **31.25× finer** |
| **Frame Jitter StdDev (16-thread background load)** | `7.059 ms` | `0.397 ms` | **17.78× smoother** |
| **1% Low FPS (16-thread background load)** | `32.4 FPS` | `183.3 FPS` | **5.66× higher** |
| **Average FPS (16-thread background load)** | `79.4 FPS` | `385.6 FPS` | **4.86× higher** |
| **0.1% Low FPS / Stutter Floor (16-thread load)** | `29.4 FPS` | `117.5 FPS` | **4.00× higher** |
| **Max Frame Spike (16-thread load)** | `33.97 ms` | `8.51 ms` | **3.99× lower** |
| **Core Throughput (SMT Sibling Contention vs Pure Physical)** | `741.9 FPS` | `1110.5 FPS` | **+49.7% faster** |
| **Footprint (Native Rust Host RAM / Installer)** | — | `33.55 MB` / `3.31 MiB` | **Zero background bloat** |

### Reproduce on Your PC

Run the self-contained A/B benchmark suite (`NtQueryTimerResolution`, `NtSetTimerResolution`, `SetThreadAffinityMask`, 3-trial median):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-benchmarks.ps1
```

> Note: On active desktop sessions where browsers or Electron apps already lower the idle timer, `scripts/run-benchmarks.ps1` records both the hardware OS default bound (`15.625 ms`) and the pre-locked desktop quantum while executing all scheduler contention passes cleanly in user-mode and restoring timer handles on exit.

---

## Core Architecture

- **Windows 11 Fluent Precision UI & Native DWM Frosted Glass** — Native Windows 11 **Desktop Acrylic** (`DWMSBT_TRANSIENTWINDOW`), **Mica Alt** (`DWMSBT_TABBEDWINDOW`), and **Solid** window materials synced with the native titlebar (`DWMWA_USE_IMMERSIVE_DARK_MODE`) with automatic opaque `Solid` fallback on Windows 10 or when transparency is disabled, automatic `System` / `Dark` / `Light` theme support, NavigationView layout with grouped sidebar & spring transitions, `CoreTelemetryEmblem`, live 60s CPU/RAM sparklines, radial Readiness ring, local `Inter Variable` + `JetBrains Mono Variable` fonts, and frosted **Compact Mini-HUD**.
- **Zero-Config 1-Click Boost, Per-Game Overrides & Compact Mini-HUD** — Automatically detects ~40 popular games and fullscreen 3D titles, promotes them to `Pure Physical` / `3D V-Cache CCD` cores + `High Priority` + disables Windows 11 `EcoQoS` Power Throttling (`SetProcessInformation`), offloads background apps onto tail threads (with searchable icon-backed App Exclusions & 1-click **Streamer Mode**), supports per-game timer/power/offload overrides, switches `Desktop (0.5 ms + High Perf)` / `Laptop (1.0 ms)` profiles with automatic **Battery Auto-Saver** (`GetSystemPowerStatus`), includes an always-on-top **Compact Mini-HUD** (with live `1% Low` & stutter culprit indicator), custom global hotkeys (`Ctrl+Shift+B`), and `Ctrl+K` Command Palette.
- **ETW Stutter Flight Recorder & Live `.sys` DPC Attribution** — Passively traces Windows ETW (`EVENT_TRACE_SYSTEM_LOGGER_MODE` + `DXGI`, `DxgKrnl`, `D3D12`, `Dwm-Core`, `Audio GlitchDetection`, `Antimalware`) into a pre-allocated zero-allocation ring buffer (zero Ring-0 drivers, zero DLL injection). Captures live `Avg FPS`, `1% Low`, `0.1% Low`, `P99`, cadence judder (auto-filtering loading pauses `≥ 2 s`), resolves kernel ISR/DPC latency peaks to exact `.sys` drivers (`NtQuerySystemInformation(11)`), freezes a `~280 ms` window (`-250/+30 ms`) around each stutter to rank probable causes with confidence scores (`0–100%`) and 1-click ApexCore fixes, exports JSON reports, and attaches frame/stutter summaries to Session History.
- **16-Point Audit, Overlay Conflict Detector, Frame-Time A/B & Latency Test** — Includes a live 2-second before/after `Sleep(1)` scheduler benchmark (`P99`, `Avg`, `Jitter`), PresentMon / CapFrameX / FrameView / RTSS CSV **Frame-Time A/B Analyzer** (`Avg`, `1% Low`, `0.1% Low`, stutters, dual SVG curve), Session History A/B Compare with overlaid 60-point DPC curves & CSV export, **Config Drift Guardian** (`desired_tweaks.json` + automatic **GPU driver update detection** via `DEVPKEY_Device_DriverVersion`), and a **16-point Windows gaming audit** (`ReBAR`, `GPU MSI Mode`, `IRQ Affinity`, `Game Mode`, `GlobalTimerResolutionRequests`, `Power Plan`, `MMCSS`, `Core Parking / USB / PCIe ASPM`, `GameDVR`, `Display Hz`, `HVCI/VBS`, `HAGS`, `PCIe Link Gen/Width`, `RAM XMP/EXPO`, `Startup Apps`, `Overlay & RGB Conflicts`) with 1-click fixes.
- **100% Zero-PowerShell Native Engine** — Pure Win32/NTAPI backend (`powrprof.dll`, `WinHTTP`, `CfgMgr32` NIC cycling, `ShellExecuteExW` Task Scheduler elevation, built-in `--apex-update-helper` self-updater, and `iphlpapi.dll` ICMP **Network Ping & Jitter Probe** with RFC 3550 jitter and A/B deltas). Zero `powershell.exe` calls anywhere in the Rust runtime (enforced in CI).
- **CPU Topology, 8-Launcher Game & Anti-Cheat Scanner & Watchdog** — Queries `GetSystemCpuSetInformation` and `GetLogicalProcessorInformationEx` directly from Windows to map CCD/L3 domains (including AMD **3D V-Cache CCD**) and CPPC2 preferred cores, auto-scans **Steam, Epic, Riot, GOG, Xbox, EA App, Ubisoft Connect & Battle.net** installs plus running user apps with native `.exe` icons, detects anti-cheat signatures directly inside game directories (`EAC`, `BattlEye`, `Vanguard`, `EA AntiCheat`, `Ricochet`, `GameGuard`, `Denuvo AC`, `XIGNCODE3`), and offers a 1-click `+ Add ▾` preset menu.
- **GPU MSI Mode, Smart Shader Cache Manager, MMCSS & NIC Tuning** — Scans PCIe devices via `CfgMgr32` (with live vs max PCIe link speed/width and driver version for GPU, NVMe & NIC), inspects Resizable BAR (>256 MB), HAGS (`HwSchMode`), Game Mode, and Flip Model DXGI optimizations, moves GPU interrupts off `CPU 0`, manages NVIDIA/AMD/Intel/DirectX shader caches (`DXCache`, `DxcCache`, `ComputeCache`, `D3DSCache`) with **Clean Stale Only** mode (preserving fresh active shaders while pruning >30-day / pre-driver-update files) and `%LOCALAPPDATA%` low-disk-space warnings, unparks CPU cores (`CPMINCORES = 100%`), disables background `GameDVR` & optional `MPO`, optimizes Windows MMCSS & `NetworkThrottlingIndex`, toggles USB Selective Suspend & PCIe ASPM (`powrprof.dll`), and tunes physical NIC registry flags (`*InterruptModeration`, `*RSS`, buffers, `*EEE`, `PowerSavingMode`, `*FlowControl`, Green Ethernet) via `SafetyVault`.
- **Standby RAM Guard, Presets & `APEX1:` Share Codes** — Monitors locale-independent English PDH memory page lists (`Standby`, `Modified`, `Free & Zero`) and only purges stale Standby pages when *both* dual thresholds (`Standby > X` AND `Free < Y`) trigger. Includes 4 built-in presets (`Competitive FPS`, `Streaming PC`, `Dual-CCD X3D`, `Silent Laptop`), `APEX1:` share codes, JSON profile export/import, bilingual EN / RU UI (`--lang=en` / `--lang=ru`), enriched tray menu, and SHA-256 verified updates.

## Safety & Rollback

ApexCore operates **100% in Windows user-mode**:

- **Zero Ring-0 Drivers & Anti-Cheat Pre-Classification:** No custom `.sys` kernel drivers, no DLL injection, and no memory patching — Vanguard, EAC, BattlEye, FACEIT AC, and Ricochet titles are pre-classified and live-verified by executable image path before any `OpenProcess(PROCESS_SET_INFORMATION)` write attempt.
- **Strict Dry-Run Isolation:** Restores active live boosts and stops live ETW sessions on entry, simulating registry, timer, power-plan, ETW, and watchdog actions in the Audit Log without touching OS state or on-disk rules.
- **Atomic Safety Vault & 1-Click Revert:** Before writing any Windows Registry key for the first time, ApexCore atomically saves its exact original state and raw value type (`REG_DWORD`, `REG_QWORD`, `REG_SZ`, `REG_EXPAND_SZ`, `REG_MULTI_SZ`, `REG_BINARY`) to `%LOCALAPPDATA%\ApexCore\backups\baseline.json` plus timestamped JSON snapshots and `power_baseline.json`, enabling one-click full OS rollback at any time.
- **Hardened Cleanup & Updater:** Shader cache cleaning validates every ancestor directory against symlinks/NTFS junctions (`FILE_ATTRIBUTE_REPARSE_POINT`) and deletes via handle-confined `GetFinalPathNameByHandleW` checks; self-updates stage strictly inside `%LOCALAPPDATA%\ApexCore\updates\` with helper-side canonical path and SHA-256 re-verification.

---

## FAQ

- **Is ApexCore safe with Vanguard, Easy Anti-Cheat, BattlEye, and VAC?**  
  Yes. ApexCore runs 100% in Windows user-mode with zero custom `.sys` kernel drivers, zero DLL injection, and zero game-memory patching. It only uses documented Win32/NTAPI scheduling, timer, power plan, and registry APIs.
- **Can I undo every change ApexCore makes?**  
  Yes. Active boosts restore process priority, CPU affinity, timer resolution, and power plan automatically on disable or exit. Before changing any registry key for the first time, Safety Vault snapshots the original value to `%LOCALAPPDATA%\ApexCore\backups\baseline.json` for 1-click full OS rollback. You can also test changes first in **Dry-Run Mode**.
- **What is the difference between Desktop and Laptop profiles?**  
  **Desktop** sets a `0.5 ms` NTAPI timer quantum and switches to High / Ultimate Performance power plan during Boost. **Laptop** uses a `1.0 ms` timer quantum to improve responsiveness while avoiding unnecessary battery drain.
- **Why does Windows SmartScreen show a warning?**  
  Open-source releases do not include a paid commercial EV code-signing certificate. Check the binary against `SHA256SUMS.txt` from [Releases](https://github.com/perlyer/apex-core/releases/latest), then click **More info → Run anyway**.

---

## Build From Source

**Requirements:** Node.js 22+, Rust (`rust-toolchain.toml` pins `stable`), WiX / NSIS (bundled by Tauri bundler on Windows 10/11 x64).

```powershell
# Install frontend dependencies
npm install

# Run checks & tests
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run typecheck
node --experimental-strip-types scripts/test_frametime_parser.mjs
npm run build

# Build production executable & NSIS/MSI installers
npm run tauri build
```

Outputs:
- `src-tauri/target/release/ApexCore.exe` (`13.48 MiB`)
- `src-tauri/target/release/bundle/nsis/ApexCore_0.4.0_x64-setup.exe` (`3.31 MiB`)
- `src-tauri/target/release/bundle/msi/ApexCore_0.4.0_x64_en-US.msi` (`5.13 MiB`)

## License

[MIT](LICENSE)
