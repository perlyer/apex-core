<div align="center">

<img src=".github/readme/logo.png" alt="ApexCore Logo" width="88" />

# ApexCore

**Anti-cheat-safe user-mode system optimizer for Windows 10/11**  
Up to **15.95× lower P99 scheduler wakeup latency**, **17.8× lower frame jitter**, and **5.66× higher 1% Low FPS** under heavy background contention — in a tiny **2.67 MiB** installer.

[![Rust](https://img.shields.io/badge/Rust-1.99-090A0D?style=flat-square&logo=rust&logoColor=white)](src-tauri/Cargo.toml)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-3B82F6?style=flat-square&logo=tauri&logoColor=white)](src-tauri/tauri.conf.json)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-10B981?style=flat-square)](#core-architecture)
[![Safety](https://img.shields.io/badge/Kernel%20Drivers-Zero%20Ring--0-10B981?style=flat-square)](#safety--rollback)
[![Installer](https://img.shields.io/badge/NSIS%20Setup-2.70%20MiB-3B82F6?style=flat-square)](https://github.com/perlyer/ApexCore/releases)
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
| **Footprint (Native Rust Host RAM / Installer)** | — | `33.55 MB` / `2.67 MiB` | **Zero background bloat** |

### Reproduce on Your PC

Run the self-contained A/B benchmark suite (`NtQueryTimerResolution`, `NtSetTimerResolution`, `SetThreadAffinityMask`, 3-trial median):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-benchmarks.ps1
```

> Note: On active desktop sessions where browsers or Electron apps already lower the idle timer, `scripts/run-benchmarks.ps1` records both the hardware OS default bound (`15.625 ms`) and the pre-locked desktop quantum while executing all scheduler contention passes cleanly in user-mode and restoring timer handles on exit.

---

## Core Architecture

- **One-Click Boost & Live Proof Strip** — Arms the full user-mode pipeline (CPPC2 Golden Core pinning, `0.500 ms` NTAPI timer hold, Standby RAM guard) and displays per-module verification directly on the main screen. Autopilot auto-engages Boost when watched games start and reverts cleanly on exit.
- **CPU Topology & 1-Click Game Watchdog** — Queries `GetSystemCpuSetInformation` and `GetLogicalProcessorInformationEx` directly from Windows to map CCD/L3 domains and CPPC2 preferred cores. Includes 1-click presets for popular games (`CS2`, `Valorant`, `Dota 2`, `Apex Legends`, `Fortnite`, `Cyberpunk 2077`, `Rust`, `PUBG`) and background offload (`Discord`, `Chrome`).
- **GPU MSI Mode & IRQ Affinity** — Scans PCIe devices via `SetupDi*` / `CfgMgr32`, inspects Resizable BAR (>256 MB), HAGS (`HwSchMode`), and Flip Model DXGI optimizations, and safely moves GPU interrupts off `CPU 0` onto a free physical P-core.
- **Standby RAM Guard & NTAPI Timer** — Monitors locale-independent English PDH memory page lists (`Standby`, `Modified`, `Free & Zero`) and only purges stale Standby pages when *both* dual thresholds (`Standby > X` AND `Free < Y`) trigger. Always calls `NtSetTimerResolution(5000, false)` on shutdown (`RunEvent::Exit`).
- **Tray Behavior, Single-Instance & Updates** — Closing (`×`) minimizes cleanly to the System Tray with a dynamic Green/Amber/Red status badge; a Win32 Named Mutex prevents duplicate instances; optional `HKCU\...\Run` `--minimized` autostart; built-in GitHub Releases update checker.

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
- `src-tauri/target/release/ApexCore.exe` (`10.49 MiB`)
- `src-tauri/target/release/bundle/nsis/ApexCore_0.1.0_x64-setup.exe` (`2.70 MiB`)
- `src-tauri/target/release/bundle/msi/ApexCore_0.1.0_x64_en-US.msi` (`4.24 MiB`)

## License

[MIT](LICENSE)
