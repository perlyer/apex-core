# Changelog

All notable changes to **ApexCore** are documented in this file.

## [0.2.0] - 2026-12-06

### Highlights
- **Zero-Config Smart Game Detection:** Automatically detects ~40 popular games and fullscreen borderless/exclusive 3D game windows, assigning `Pure Physical` CPU sets and `High Priority` with zero manual setup.
- **Automatic Background Offload, Streamer Mode & App-Picker Exclusions:** Moves browsers, Discord, Telegram, OBS, Spotify, and launchers onto tail/E-core threads during Boost. Settings now show native app icons and friendly display names with a searchable app picker (`+ Choose App`), plus a 1-click **Streamer Mode** toggle that auto-protects OBS Studio, Streamlabs, XSplit, NVIDIA Broadcast, Discord, and Voicemeeter.
- **Power Throttling (`EcoQoS`) Disable & Full Rollback:** Uses `SetProcessInformation(ProcessPowerThrottling)` alongside CPU Sets, Affinity, Priority, NTAPI timer handle, and power plan switching, restoring every modified process cleanly on Boost disable or exit.
- **Desktop (`0.5 ms`) & Laptop (`1.0 ms`) Profiles:** Segmented profile selector above secondary controls with automatic `High Performance` / `Ultimate Performance` power-plan switching (`powercfg`) in Desktop mode.
- **Built-in Live Scheduler Benchmark & 9-Point Readiness Audit:** 2-second before/after `Sleep(1)` latency benchmark (`Avg`, `P99`, `Jitter`, timer quantum) and 9-point system health audit (`ReBAR`, `GPU MSI Mode`, `GPU IRQ`, `Game Mode`, `GlobalTimerResolutionRequests`, `Power Plan`, `MMCSS & Network Throttling`, `Core Parking / USB / PCIe ASPM`, `GameDVR`) with 1-click fixes.
- **CPU Core Parking, MPO, GameDVR, MMCSS, USB & PCIe ASPM Tuning:** Unparks 100% of CPU cores on AC power (`CPMINCORES`), toggles USB Selective Suspend & PCIe ASPM (`powercfg`), disables background `GameDVR` screen capture & optional Windows `MPO` (`OverlayTestMode=5`), optimizes Windows `Multimedia\SystemProfile` (`NetworkThrottlingIndex = 0xFFFFFFFF`), and adds a direct Windows Game Mode toggle.
- **60s DPC % Sparkline & Last Session Summary:** Real-time 60-second DPC interrupt sparkline inside `CPU Cores` plus a dismissible post-session summary on the main Dashboard (duration, boosted games, peak/avg DPC %, reclaimed Standby RAM).
- **Automated `SHA256SUMS.txt` Release Checksums:** Added [generate-sha256sums.ps1](file:///c:/Users/Admin/Desktop/apex-core/scripts/generate-sha256sums.ps1) and release workflow verification for `SHA256SUMS.txt`.
- **Network Adapter (NIC) Low-Latency Tuning:** Scans physical Ethernet/Wi-Fi adapters in Windows Registry (`HKLM\...\Control\Class\{4d36e972-e325-11ce-bfc1-08002be10318}`), inspects driver-supported keys (`*InterruptModeration`, `*EEE`, `AdvancedEEE`, `EnableGreenEthernet`, `PowerSavingMode`, `*FlowControl`) with localized driver enums, and applies 1-click low-latency presets with automatic `SafetyVault` backups and `Dry-Run` simulation.
- **1-Click In-App Updater with SHA-256 Verification:** Fetches the latest GitHub Release installer (`*_x64-setup.exe`), computes & verifies its FIPS 180-4 SHA-256 checksum against the release asset digest / `SHA256SUMS.txt` in `%TEMP%\ApexCore-Update\`, rejects any hash mismatch, and launches the installer cleanly.
- **Portable Profile Export / Import (JSON):** Exports and imports `AppSettings`, `WatchdogRule[]`, `AutoPurgeConfig`, and offload exclusions into a single schema-validated `.json` bundle with `Dry-Run` preview support.
- **Installed Games & Active Apps Scanner with Native `.exe` Icons:** Automatically scans Steam (`libraryfolders.vdf` / `appmanifest_*.acf`), Epic Games (`.item`), Riot Games, and live running user apps, extracts native Win32 `.exe` icons (`ExtractIconExW` + `GetDIBits`), and lets you assign any scheduling preset via a compact `+ Add ▾` dropdown menu (`Pure Physical`, `Golden Cores`, `Background Offload`, or custom mask).
- **Customizable Global Hotkey & Live Session Telemetry:** Record any custom key combination (default `Ctrl+Shift+B`) with instant Win32 hotkey re-registration (`RegisterHotKey`), 4-module Live Proof Strip (`System Timer`, `CPU & Games`, `Power Plan`, `Standby RAM`), and live session timer / games / reclaimed Standby MB counters.
- **Bilingual EN / RU Interface:** Instant `EN / RU` switcher in the sidebar & Settings, Windows UI auto-detection (`GetUserDefaultUILanguage`), and `--lang=en` / `--lang=ru` CLI flag support.
- **PCIe / NVMe IRQ UI Polish:** Filters unresolved INF `%1/%2` location tokens, displays human-readable Windows IRQ policy names, and avoids false `CPU 0` warnings on multi-core spread policies (`Policy 3` / `Policy 5`).

## [0.1.0] - 2026-12-06

### Highlights
- **Zero Ring-0 User-Mode Optimizer:** Safe for Vanguard, EAC, BattlEye, and VAC.
- **1-Click Boost & Silent Autopilot:** Automatic CPPC2 Golden Core routing (`Pure Physical` / `Golden Cores`), `0.500 ms` NTAPI timer precision (`NtSetTimerResolution`), and Standby RAM monitoring with automatic rollback on exit.
- **CPU Topology & Process Watchdog:** Inspects physical cores, SMT siblings, CCD/L3 cache domains, and ACPI CPPC2 rankings via Windows APIs, with 1-click presets for popular games (`CS2`, `Valorant`, `Dota 2`, `Apex Legends`, `Fortnite`, `Cyberpunk 2077`, `Rust`, `PUBG`) and background offload (`Discord`, `Chrome`).
- **GPU MSI Mode & IRQ Affinity:** PCIe bus scanner (`SetupDi*` / `CfgMgr32`), Resizable BAR detection, HAGS (`HwSchMode`), and `CPU 0` interrupt avoidance.
- **Standby List Guard & System Timer:** Locale-independent English PDH page-list telemetry and dual-threshold auto-purge guard.
- **Safety Vault & 1-Click Revert:** Auto-backup to `%LOCALAPPDATA%\ApexCore\backups\baseline.json`, JSON snapshots, Dry-Run simulator, and instant OS restore.
- **Desktop Polish:** Single-instance mutex protection, minimize-to-tray on close (`WM_CLOSE`), optional Windows autostart (`--minimized`), Green/Amber/Red system tray indicator dot, local `Montserrat Variable` + `JetBrains Mono Variable` fonts, Framer Motion UI transitions, and GitHub release update checker.
