# Changelog

All notable changes to **ApexCore** are documented in this file.

## [Unreleased]

### Added
- **Fluent Precision · Alpine Green UI Redesign & Shared Design System (`src/components/ui/`):** Complete visual & UX overhaul across all 6 pages and 11 components using Windows 11 Fluent 2 + Linear optical hierarchy, local `Inter Variable` + `JetBrains Mono Variable` typography, shared compound primitives (`Card`, `Tabs`, `Button`, `IconButton`, `Badge`, `StatusDot`, `MetricTile`, `SegmentedControl`, `Field`, `SectionHeader`, `EmptyState`), and sub-tab organization for dense CPU, GPU, and Settings workflows.
- **Native Windows 11 Frosted Glass & Theme Engine (`set_window_appearance`, `src/lib/theme.tsx`):** Added real Windows 11 DWM **Desktop Acrylic** (`DWMSBT_TRANSIENTWINDOW`), **Mica Alt** (`DWMSBT_TABBEDWINDOW`), and **Solid** window materials via `DwmExtendFrameIntoClientArea` + `tauri::window::Effect`, automatic `DWMWA_USE_IMMERSIVE_DARK_MODE` titlebar synchronization, and persisted `System` / `Dark` / `Light` theme switching (accessible from Sidebar, Settings, and `Ctrl+K` Command Palette).
- **Flagship Motion, Telemetry Visuals & Brand Identity:** Added Framer Motion spring `layoutId` pills across Sidebar, Tabs, and SegmentedControls; machined `CoreTelemetryEmblem` dial & Windows 11 Fluent Reveal cursor catchlight in Dashboard Hero; radial Readiness score ring; live 60s CPU/DPC & Standby RAM micro-sparklines on Overview tiles; gradient area fills on RAM & ETW charts; and regenerated Alpine Emerald app, taskbar, tray, and web favicon icons (`src-tauri/icons/*`, `public/favicon.svg`).
- **ETW Stutter Flight Recorder, Smart Shader Cache & 8-Launcher Scanner (`etw_recorder.rs`, `diagnostics.rs`):** Added passive zero-allocation ETW tracing (`DXGI`, `DxgKrnl`, `D3D12`, `Dwm-Core`, `Audio GlitchDetection`, kernel ISR/DPC `.sys` driver attribution), `StutterRecorderPage`, **Clean Stale Only** GPU shader cache pruning with disk-space warnings, GPU driver update drift tracking (`gpu_driver_state.json`), and expanded 8-launcher game & static anti-cheat scanner.
- **Landing Page & Visual Assets Refresh (`docs/index.html`, `docs/og-preview.png`, `.github/readme/*`):** Redesigned the bilingual EN/RU website in Fluent Precision · Alpine Green with Dark/Light switcher, regenerated EN/RU desktop previews, updated benchmarks graphic, OG social card, and logos.

### Fixed
- **BG Radar & Readiness Audit Conflict State (`DashboardPage.tsx`, `App.tsx`, `commands.rs`):** Cleared the amber warning badge on the `BG Radar` button and reconciled the `conflict_apps` audit item (`reconcile_audit_conflicts`) once detected overlay/RGB conflicts are mitigated via EcoQoS offload or added to offload exclusions; added 1-click **Offload All** and **Protect** toggles directly on conflict cards.
- **Shader Cache `staleOnly` Forwarding (`GpuInterruptsPage.tsx`):** Fixed `ShaderCacheSection` dropping the `staleOnly` argument when invoking `handleCleanShaders`.

## [0.3.1] - 2026-12-28

### Security & Reliability
- **Win32 CPU Topology Safety (`cpu_manager.rs`):** Replaced unaligned raw casts over `GetSystemCpuSetInformation` / `GetLogicalProcessorInformationEx` buffers with aligned `Vec<u64>`, strict bounds checks, `offset_of!`, and `read_unaligned`.
- **Pre-Classified Anti-Cheat Guard:** Classifies kernel anti-cheat titles (Vanguard, EAC, BattlEye, Ricochet) before any `OpenProcess(PROCESS_SET_INFORMATION)` write attempt.
- **Symlink / NTFS Junction Hardening (`diagnostics.rs`):** Guarded elevated shader cache cleanup and executable scanners against symlinks, `FILE_ATTRIBUTE_REPARSE_POINT` junctions, and deep directory recursion (depth limit 8).
- **Hardened Self-Updater (`settings.rs`, `commands.rs`):** Fixed deterministic checksum asset selection (`<asset>.sha256` -> `SHA256SUMS.txt`), validated download URL/SHA-256 against cached release metadata with path-traversal filtering, moved staging from `%TEMP%` to `%LOCALAPPDATA%\ApexCore\updates\`, added helper-side SHA-256 re-verification before execution, fixed unquoted NSIS `/D=<path>` via `CommandExt::raw_arg`, and derived WinHTTP User-Agent from `CARGO_PKG_VERSION`.
- **Atomic `SafetyVault` & Registry Type Fidelity:** Added atomic sibling-`.tmp` + rename writes (`write_json_atomic`) across `SafetyVault`, `settings`, `cpu_manager`, `memory_timer`, and `drift_guard`; writes disk backups before in-memory commit; propagates `record_power_baseline` errors; preserves `original_raw_type` for `REG_EXPAND_SZ` / `REG_MULTI_SZ`; hardened elevated Task Scheduler XML creation (`create_new` in `base_dir` + `WAIT_OBJECT_0` check); bounded Win32 registry enumeration loops against non-`ERROR_NO_MORE_ITEMS` error spins.
- **Authenticode Release Workflow (`.github/workflows/release.yml`):** Fixed `Optional Authenticode Signing` secret guard so signing runs whenever `WINDOWS_SIGN_PFX_B64` is configured.

### Fixed
- **Backend Concurrency, Dry-Run & IPC:**
  - Fixed `WatchdogPreset::VCacheCcd` serde tag (`"vcache_ccd"` with `"v_cache_ccd"` alias) to match frontend/documented X3D rules.
  - Serialized concurrent `apply_gaming_mode_state` calls with `boost_transition_lock`; unified tray & IPC `revert_all_state`, `set_boost_profile_state`, `apply_audit_fix`, NIC, and MMCSS handlers with Drift Guardian tracking and sync events.
  - Strictly isolated Dry-Run mode from live OS timer holds, `run_latency_benchmark`, power plans, process restoration maps, and `watchdog_rules.json` (releasing live OS state on Dry-Run entry and handling `STATUS_TIMER_RESOLUTION_NOT_SET`).
  - Closed `game_timer_held` leak when disabling watched-game timer mid-game; enforced Battery Auto-Saver precedence over per-game overrides and live settings toggles.
  - Added lossless 64-bit hex bitmasks (`assignment_mask_hex`, `active_target_mask_hex`, `affinity_mask_hex`) and string-serialized `REG_QWORD` for >52-thread CPUs.
  - Added missing `core:window:allow-start-dragging` Tauri capability for Compact Mini-HUD window dragging.
  - Fixed `GetMessageW` error loop (`> 0`), Intel UHD/Iris Xe iGPU misclassification, unchecked BAR size `+ 1`, built-in preset `streamer_mode`/`auto_boost_enabled` resets, and `scripts/run-benchmarks.ps1` / `scripts/generate-sha256sums.ps1` edge cases.
- **Frontend UI, Portals, State & Accessibility:**
  - Portaled clipped dropdowns and popovers (`CpuCoresPage` preset menu, `BackupsLogsPage` Choose App picker, `TopBar` Reboot popover, `TechInfoTooltip`, `CommandPalette`) to `document.body` with measured viewport flip/clamp and scroll/resize repositioning.
  - Added viewport-clamped scrolling (`max-h-[calc(100dvh-2rem)]`), `role="dialog"`, `aria-modal="true"`, focus trapping/restoration, LIFO Escape stack, and `data-modal-active` exit guard to `AnimatedModal`.
  - Fixed System Audit modal re-opening / 1s polling spam, client-side `sessionAccRef` drift, `GpuInterruptsPage` per-card Shader Clean `targetIds` forwarding and 64-core IRQ pill horizontal overflow, 1s telemetry poll race/unmount cancellation guards, responsive mobile drawer `Sidebar` & wrapping `TopBar`, `N=0` empty states, `N=max` text truncation, `https://` URL validation, ARIA live regions/labels, `:focus-visible`, and `docs/index.html` (`16/16` copy, `prefers-reduced-motion`, Arrow-key tablist).
- **Code Cleanup & Deduplication:** Removed 10 unused Tauri getter commands/wrappers, 4 dead `cpu_manager` helpers, unused `PowerPlanStatus` fields, and unused CSS rules/vars; consolidated Win32 COM file dialog STA helpers, Base64 encoder, registry/tray helpers, and transparent browser fallback in `api.saveTextFile` / `api.pickTextFile`.

## [0.3.0] - 2026-12-27

### Added
- **100% Zero-PowerShell Runtime:** Replaced the last 3 `powershell.exe` calls with native Win32 `ShellExecuteExW("runas")` elevation for Task Scheduler autostart and a built-in `--apex-update-helper` self-updater mode (enforced in CI).
- **Frame-Time A/B Analyzer (PresentMon / CapFrameX / FrameView / RTSS CSV):** Added lazy-loaded modal (`FrametimeAnalyzerModal`) with dual CSV import, demo A/B loader, Avg / 1% Low / 0.1% Low / P99 / Stutter metrics, and overlaid frame-time curve SVG.
- **Smart Overlay & RGB Conflict Detector (16-Point Audit):** Detects Nahimic, ASUS Armoury Crate/Aura, Corsair iCUE, Wallpaper Engine, Overwolf, Medal/Outplayed, NZXT CAM, Logitech G HUB, and RTSS/Afterburner (`conflict_apps` check #16 + BG Radar conflict section with 1-click EcoQoS offload).
- **Laptop Battery Auto-Saver (`GetSystemPowerStatus`):** Automatically detects battery transitions, clamps Boost timer to `1.0 ms`, restores OS power plan, shows TopBar `Battery XX% · 1.0ms` badge, and adds `auto_battery_saver` toggle in Settings.
- **Session DPC % Curves & Periodic Drift Guard:** Captures downsampled 60-point `dpc_samples` in `sessions.json` with overlaid A/B SVG curve in Session History; adds 15-minute idle Config Drift check loop.
- **Multi-OS CI & Code Signing Docs:** Added `ubuntu-latest` `verify-frontend` job (typecheck, build, parser tests, `< 500 KiB` bundle guard) and `Zero-PowerShell` check in `.github/workflows/ci.yml`, plus [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).
- **Pure Native `CfgMgr32` NIC Restart:** Replaced the last `powershell.exe` runtime invocation with native `CM_Locate_DevNodeW` -> `CM_Disable_DevNode` -> `CM_Enable_DevNode` adapter cycling.
- **Native ICMP Network Ping & Jitter Probe (`iphlpapi.dll`):** Added 12-packet IPv4 echo probe with RFC 3550 jitter, P95 latency, sparkline chart, and before/after A/B baseline delta inside `GPU & IRQ → Network`.
- **Config Drift Guardian (`desired_tweaks.json`):** Records applied Registry and Power AC tweaks, detects OS/driver resets at startup, and surfaces a 1-click **Re-apply All** banner on the Dashboard.
- **Per-Game Profile Overrides:** Watchdog rules now support per-game `timer_ms_override` (`0.5` / `1.0 ms`), `power_plan_override` (`high` / `keep`), and `offload_background` toggles with live switching.
- **Built-in Presets & `APEX1:` Share Codes:** Added 4 one-click presets (`Competitive FPS`, `Streaming PC`, `Dual-CCD X3D`, `Silent Laptop`) and pure-std URL-safe base64 `APEX1:...` export/import codes.
- **Compact Always-On-Top Mini-HUD & Enriched Tray:** Added `CompactHud` (`set_compact_mode`) toggled from TopBar or `Ctrl+K`, plus Desktop/Laptop profile switchers and Standby RAM purge in the system tray menu.
- **15-Point System Audit:** Expanded audit with GPU **PCIe Link Gen/Width** (`CM_Get_DevNode_PropertyW`), **RAM XMP/EXPO Speed** (native SMBIOS Type 17 via `GetSystemFirmwareTable(RSMB)`), and **Startup Apps** (`Run` minus disabled `StartupApproved\Run`).
- **Session History A/B Compare & CSV Export:** Select any 2 recorded sessions for side-by-side delta comparison or export `apexcore-sessions.csv`.
- **Modular Rust Backend & Optional CI Signing:** Split `src-tauri/src/lib.rs` into `state.rs`, `tray.rs`, `background.rs`, and `commands.rs` (slim entrypoint); added guarded Authenticode signing hook (`WINDOWS_SIGN_PFX_B64`) in `.github/workflows/release.yml`.
- **Native Win32 Power Plan (`powrprof.dll`) & Updater (`WinHTTP`):** Eliminated all `powercfg.exe` and PowerShell HTTP subprocesses. Added S0ix fallback scheme duplication, `power_baseline.json` restore, HTTPS-only `WinHTTP` with `DISALLOW_HTTPS_TO_HTTP`, throttled download progress (`%`), and mandatory SHA-256 verification.
- **AMD 3D V-Cache CCD & Win11 EcoQoS:** Added `vcache_ccd` and `all_p_cores` presets, `3D V-Cache` CCD domain badges, sequential `Core #0..#N` labels, soft `SetProcessDefaultCpuSets` preference, and 3-mode `PowerThrottlingMode` (EcoQoS for background offload).
- **12-Point System Audit & Shader Cache Cleaner:** Expanded audit checks with Display Refresh Rate (`EnumDisplaySettingsExW`), HVCI/VBS, and HAGS; added whitelisted `%LOCALAPPDATA%` NVIDIA/AMD/DirectX Shader Cache Cleaner and 1-click **Reconnect Adapter** (`net_cfg_instance_id`).
- **UX Power-Ups:** Added `Ctrl+K` / `Cmd+K` Command Palette, 15s First-Launch Onboarding Modal, TopBar `Pending Reboot` pill & popover, Session History modal (`sessions.json`), Noisy Background Radar modal, Anti-Cheat `Protected` pills, and interactive hover tooltips on RAM & 60s DPC charts.
- **Async Backend & Bundle Splitting:** Converted all blocking Tauri commands to `async fn` + `tokio::task::spawn_blocking`, added consolidated `get_initial_snapshot`, paused 1s polling when hidden, and lazy-loaded secondary pages (`React.lazy`).

### Fixed
- Fixed elevated WebView2 file pickers by replacing HTML `<input type="file">` flows with native Win32 `IFileOpenDialog`/`IFileSaveDialog` (`pick_text_file`, `save_text_file`) for Frame-Time A/B CSV, Profile JSON, and Session CSV; portaled `AnimatedModal` to `document.body` (`z-[80]`), raised `ToastContainer` to `z-[110]`, and added `EcoQoS ✓` / `Restore` state, `manual` offload tracking, and inline feedback to BG Radar conflict cards and process rows.
- Fixed inverted `Disable GameDVR` button polarity in GPU & IRQ tuning.
- Fixed `+ Choose App` dropdown clipping at `960x640` via `createPortal` + viewport clamping and Escape closing.
- Fixed `TechInfoTooltip` clipping via portal smart positioning.
- Fixed RAM segmented bar overflow (`>100%`) by subtracting `modified_mb` and normalizing segments.
- Fixed numeric input snap-back on Backspace (`RamTimerPage`, `CpuCoresPage`).
- Fixed `obs64.exe` missing in CPU `Running` tab by merging all live processes unconditionally.
- Fixed `REG_QWORD` backup/restore support, `validate_snapshot_filename` path-traversal guard, poison-safe `lock_or_recover`, OEM XML decoding, and multi-monitor fullscreen detection.
- Fixed `docs/index.html` RU Visual Tour duplicate screenshot and added mobile table scroll fade.

## [0.2.1] - 2026-12-07

### Highlights
- **Landing Page & Release Packaging:** Published bilingual EN/RU landing page (`docs/index.html`), updated `v0.2.1` release assets (`2.93 MiB` NSIS setup, `4.57 MiB` MSI, `11.45 MiB` portable), and aligned README/CHANGELOG checksum instructions.

## [0.2.0] - 2026-12-06

### Highlights
- **Zero-Config Smart Game Detection:** Automatically detects ~40 popular games and fullscreen borderless/exclusive 3D game windows, assigning `Pure Physical` CPU sets and `High Priority` with zero manual setup.
- **Automatic Background Offload, Streamer Mode & App-Picker Exclusions:** Moves browsers, Discord, Telegram, OBS, Spotify, and launchers onto tail/E-core threads during Boost. Settings now show native app icons and friendly display names with a searchable app picker (`+ Choose App`), plus a 1-click **Streamer Mode** toggle that auto-protects OBS Studio, Streamlabs, XSplit, NVIDIA Broadcast, Discord, and Voicemeeter.
- **Power Throttling (`EcoQoS`) Disable & Full Rollback:** Uses `SetProcessInformation(ProcessPowerThrottling)` alongside CPU Sets, Affinity, Priority, NTAPI timer handle, and power plan switching, restoring every modified process cleanly on Boost disable or exit.
- **Desktop (`0.5 ms`) & Laptop (`1.0 ms`) Profiles:** Segmented profile selector above secondary controls with automatic `High Performance` / `Ultimate Performance` power-plan switching (`powercfg`) in Desktop mode.
- **Built-in Live Scheduler Benchmark & 9-Point Readiness Audit:** 2-second before/after `Sleep(1)` latency benchmark (`Avg`, `P99`, `Jitter`, timer quantum) and 9-point system health audit (`ReBAR`, `GPU MSI Mode`, `GPU IRQ`, `Game Mode`, `GlobalTimerResolutionRequests`, `Power Plan`, `MMCSS & Network Throttling`, `Core Parking / USB / PCIe ASPM`, `GameDVR`) with 1-click fixes.
- **CPU Core Parking, MPO, GameDVR, MMCSS, USB & PCIe ASPM Tuning:** Unparks 100% of CPU cores on AC power (`CPMINCORES`), toggles USB Selective Suspend & PCIe ASPM (`powercfg`), disables background `GameDVR` screen capture & optional Windows `MPO` (`OverlayTestMode=5`), optimizes Windows `Multimedia\SystemProfile` (`NetworkThrottlingIndex = 0xFFFFFFFF`), and adds a direct Windows Game Mode toggle.
- **60s DPC % Sparkline & Last Session Summary:** Real-time 60-second DPC interrupt sparkline inside `CPU Cores` plus a dismissible post-session summary on the main Dashboard (duration, boosted games, peak/avg DPC %, reclaimed Standby RAM).
- **Automated `SHA256SUMS.txt` Release Checksums:** Added [generate-sha256sums.ps1](scripts/generate-sha256sums.ps1) and release workflow verification for `SHA256SUMS.txt`.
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
