# Changelog

All notable changes to **ApexCore** are documented in this file.

## [0.1.0] - 2026-12-06

### Highlights
- **Zero Ring-0 User-Mode Optimizer:** Safe for Vanguard, EAC, BattlEye, and VAC.
- **1-Click Boost & Silent Autopilot:** Automatic CPPC2 Golden Core routing (`Pure Physical` / `Golden Cores`), `0.500 ms` NTAPI timer precision (`NtSetTimerResolution`), and Standby RAM monitoring with automatic rollback on exit.
- **CPU Topology & Process Watchdog:** Inspects physical cores, SMT siblings, CCD/L3 cache domains, and ACPI CPPC2 rankings via Windows APIs, with 1-click presets for popular games (`CS2`, `Valorant`, `Dota 2`, `Apex Legends`, `Fortnite`, `Cyberpunk 2077`, `Rust`, `PUBG`) and background offload (`Discord`, `Chrome`).
- **GPU MSI Mode & IRQ Affinity:** PCIe bus scanner (`SetupDi*` / `CfgMgr32`), Resizable BAR detection, HAGS (`HwSchMode`), and `CPU 0` interrupt avoidance.
- **Standby List Guard & System Timer:** Locale-independent English PDH page-list telemetry and dual-threshold auto-purge guard.
- **Safety Vault & 1-Click Revert:** Auto-backup to `%LOCALAPPDATA%\ApexCore\backups\baseline.json`, JSON snapshots, Dry-Run simulator, and instant OS restore.
- **Desktop Polish:** Single-instance mutex protection, minimize-to-tray on close (`WM_CLOSE`), optional Windows autostart (`--minimized`), Green/Amber/Red system tray indicator dot, local `Montserrat Variable` + `JetBrains Mono Variable` fonts, Framer Motion UI transitions, and GitHub release update checker.
