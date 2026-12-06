<div align="center">

<img src=".github/readme/logo.png" alt="ApexCore Logo" width="88" />

# ApexCore

**Anti-cheat-safe user-mode system optimizer for Windows 10/11**  
Up to **15.95× lower P99 scheduler wakeup latency**, **17.8× lower frame jitter**, and **5.66× higher 1% Low FPS** under heavy background contention — in a tiny **2.89 MiB** installer.

[![Rust](https://img.shields.io/badge/Rust-1.99-090A0D?style=flat-square&logo=rust&logoColor=white)](src-tauri/Cargo.toml)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-3B82F6?style=flat-square&logo=tauri&logoColor=white)](src-tauri/tauri.conf.json)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-10B981?style=flat-square)](#core-architecture)
[![Safety](https://img.shields.io/badge/Kernel%20Drivers-Zero%20Ring--0-10B981?style=flat-square)](#safety--rollback)
[![Installer](https://img.shields.io/badge/NSIS%20Setup-2.89%20MiB-3B82F6?style=flat-square)](https://github.com/perlyer/ApexCore/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc?style=flat-square)](LICENSE)

[English](README.md) · [Русский](README.ru.md) · [Changelog](CHANGELOG.md)

</div>

---

## Interface Preview

<div align="center">
  <img src=".github/readme/preview.png" alt="ApexCore Desktop Interface" width="100%" />
</div>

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
| **Footprint (Native Rust Host RAM / Installer)** | — | `33.55 MB` / `2.89 MiB` | **Zero background bloat** |

### Reproduce on Your PC

Run the self-contained A/B benchmark suite (`NtQueryTimerResolution`, `NtSetTimerResolution`, `SetThreadAffinityMask`, 3-trial median):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-benchmarks.ps1
```

> Note: On active desktop sessions where browsers or Electron apps already lower the idle timer, `scripts/run-benchmarks.ps1` records both the hardware OS default bound (`15.625 ms`) and the pre-locked desktop quantum while executing all scheduler contention passes cleanly in user-mode and restoring timer handles on exit.

---

## Core Architecture

- **Zero-Config 1-Click Boost & Custom Global Hotkey (`Ctrl+Shift+B`)** — Automatically detects ~40 popular games and fullscreen 3D titles, promotes them to `Pure Physical` cores + `High Priority` + disables Windows 11 `EcoQoS` Power Throttling (`SetProcessInformation`), offloads background apps onto tail threads (with searchable icon-backed App Exclusions & 1-click **Streamer Mode**), switches `Desktop (0.5 ms + High Perf)` / `Laptop (1.0 ms)` profiles, supports custom user-recorded global hotkeys, and cleanly restores every process, timer, and power plan on disable/exit.
- **Built-In Latency Test, Session Summary & 9-Point Audit** — Includes a live 2-second before/after `Sleep(1)` scheduler benchmark (`P99`, `Avg`, `Jitter`), a 60s DPC sparkline & post-session summary, and a 9-point Windows gaming audit (`ReBAR`, `GPU MSI Mode`, `IRQ Affinity`, `Game Mode`, `GlobalTimerResolutionRequests`, `Power Plan`, `MMCSS`, `Core Parking / USB / PCIe ASPM`, `GameDVR`) with 1-click fixes.
- **CPU Topology, Native App/Game Scanner & Watchdog** — Queries `GetSystemCpuSetInformation` and `GetLogicalProcessorInformationEx` directly from Windows to map CCD/L3 domains and CPPC2 preferred cores, plus auto-scans Steam/Epic/Riot installs and running user apps with native `.exe` icons and a 1-click `+ Add ▾` preset menu.
- **GPU MSI Mode, Core Parking, MPO, GameDVR, MMCSS & NIC Tuning** — Scans PCIe devices via `SetupDi*` / `CfgMgr32`, inspects Resizable BAR (>256 MB), HAGS (`HwSchMode`), Game Mode, and Flip Model DXGI optimizations, moves GPU interrupts off `CPU 0`, unparks CPU cores (`CPMINCORES = 100%`), disables background `GameDVR` & optional `MPO`, optimizes Windows MMCSS & `NetworkThrottlingIndex`, toggles USB Selective Suspend & PCIe ASPM (`powercfg`), and tunes physical NIC registry flags (`*InterruptModeration`, `*EEE`, `PowerSavingMode`, `*FlowControl`, Green Ethernet) via `SafetyVault`.
- **Standby RAM Guard & NTAPI Timer** — Monitors locale-independent English PDH memory page lists (`Standby`, `Modified`, `Free & Zero`) and only purges stale Standby pages when *both* dual thresholds (`Standby > X` AND `Free < Y`) trigger. Always releases the timer handle on shutdown (`RunEvent::Exit`).
- **Bilingual EN / RU UI, Portable Profiles & SHA-256 Updater** — Instant `EN / RU` switcher (`--lang=en` / `--lang=ru`), clean minimize-to-tray (`WM_CLOSE`) with Green/Amber/Red status dot, Win32 Named Mutex single-instance guard, optional `--minimized` autostart, 1-click JSON profile export/import, and an in-app GitHub Release updater with SHA-256 verification.

## Safety & Rollback

ApexCore operates **100% in Windows user-mode**:

- **Zero Ring-0 Drivers:** No custom `.sys` kernel drivers, no DLL injection, and no memory patching — safe for kernel anti-cheats (Vanguard, EAC, BattlEye, VAC).
- **Dry-Run Mode:** Simulates every registry operation in the Audit Log without touching `HKLM`/`HKCU`.
- **Safety Vault Auto-Backup & 1-Click Revert:** Before writing any Windows Registry key for the first time, ApexCore saves its exact original state to `%LOCALAPPDATA%\ApexCore\backups\baseline.json` plus timestamped JSON snapshots, enabling one-click full OS rollback at any time.

---

## Build From Source

**Requirements:** Node.js 20+, Rust (`rust-toolchain.toml` pins `stable`), WiX / NSIS (bundled by Tauri bundler on Windows 10/11 x64).

```powershell
# Install frontend dependencies
npm install

# Run checks & tests
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run build

# Build production executable & NSIS/MSI installers
npm run tauri build
```

Outputs:
- `src-tauri/target/release/ApexCore.exe` (`11.24 MiB`)
- `src-tauri/target/release/bundle/nsis/ApexCore_0.2.0_x64-setup.exe` (`2.89 MiB`)
- `src-tauri/target/release/bundle/msi/ApexCore_0.2.0_x64_en-US.msi` (`4.50 MiB`)

## License

[MIT](LICENSE)
