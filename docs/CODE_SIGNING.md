# Code Signing & Windows Release QA Checklist

## 1. Automated Authenticode Signing (`.github/workflows/release.yml`)

The release workflow includes a guarded pre-build **Optional Authenticode Signing** configuration (`bundle.windows.signCommand` via a temporary `tauri.sign.conf.json`) so Tauri v2 signs every binary during `tauri build` — including the embedded `ApexCore.exe` inside installers:
- `ApexCore.exe` / `ApexCore-portable-x64.exe` (including the binary packaged inside NSIS & MSI bundles)
- NSIS uninstaller stubs & `ApexCore_*_x64-setup.exe` (NSIS installer)
- `ApexCore_*_x64_en-US.msi` (MSI package)

### Option A — Commercial OV/EV PFX Certificate
Add two repository secrets in **GitHub → Settings → Secrets and variables → Actions**:
1. `WINDOWS_SIGN_PFX_B64`: Base64-encoded `.pfx` file (`[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))`)
2. `WINDOWS_SIGN_PASSWORD`: Password protecting the `.pfx`

The workflow decodes the PFX into `$env:RUNNER_TEMP`, writes a temporary helper script and `tauri.sign.conf.json` (reading `WINDOWS_SIGN_PASSWORD` from the environment, never embedding it in arguments), signs with SHA-256 + DigiCert RFC 3161 timestamping during `tauri build`, and removes all temporary signing artifacts in an `if: always()` cleanup step.

### Option B — SignPath Foundation (Free for Open Source)
1. Apply at SignPath Foundation referencing `https://github.com/perlyer/apex-core` (MIT, public, reproducible GitHub Actions build).
2. Connect the GitHub Actions workflow artifact (`release-artifacts/*`) to a SignPath signing policy (review → approve → release).
3. Keep `WINDOWS_SIGN_PFX_B64` unset if signing externally via SignPath action.

## 2. Physical Windows 10/11 Release QA Checklist

Run before tagging `v0.4.0` / `v1.0.0`:
- [ ] **ETW Stutter Flight Recorder (`etw_recorder.rs`):** Start/stop recording on Windows 10/11 (Live & Dry-Run), verify real-time `.sys` DPC attribution (`NtQuerySystemInformation(11)`), dual-session watermark freeze window, 1-click fix deep-links (`open_shaders`, `nic_tune`, `toggle_mpo`, `bus_power`), and clean ETW session shutdown on Stop and app exit.
- [ ] **Windows 11 DWM Acrylic/Mica & Windows 10 Solid Fallback:** Switch `Acrylic` / `Mica` / `Solid` and `Dark` / `Light` themes on Windows 11 22H2+, verify clean opaque `Solid` fallback on Windows 10 or when Windows *Transparency effects* (`EnableTransparency=0`) are disabled.
- [ ] **Smart Shader Cache & GPU Driver Drift:** Verify **Clean Stale Only** preserves fresh shaders, parent-junction guard blocks reparse points, and `gpu_driver_state.json` triggers a drift alert after a GPU driver version change.
- [ ] **8-Launcher & Anti-Cheat Scanner:** Verify Steam/Epic/Riot/GOG/Xbox/EA/Ubisoft/Battle.net detection without false-flagging unrelated games in shared `steamapps\common` directories.
- [ ] **Pure-Native NIC Cycle (`CfgMgr32`):** Verify Realtek 2.5GbE / Intel I225-V / Wi-Fi reconnects cleanly without losing link permanently.
- [ ] **SMBIOS Type 17 (`GetSystemFirmwareTable(RSMB)`):** Test on DDR4 desktop, DDR5 desktop (XMP on/off), and laptop (LPDDR5/LPDDR5X).
- [ ] **PCIe Link (`DEVPKEY_PCI_*`):** Verify GPU, NVMe SSD, and NIC link speed/width badges match GPU-Z / CrystalDiskInfo.
- [ ] **ICMP Probe (`iphlpapi.dll`):** Verify `1.1.1.1` / `8.8.8.8` RTT, P95, jitter, and timeout handling with firewall/VPN on.
- [ ] **Zero-PowerShell Autostart & Updater:** Toggle elevated Windows Autostart (UAC via `ShellExecuteExW`) and test self-update (`--apex-update-helper`) for both NSIS and Portable builds.
- [ ] **Battery Auto-Saver (`GetSystemPowerStatus`):** On a laptop, unplug AC while Boost is active and verify timer clamps to `1.0 ms`, TopBar shows `Battery XX% · 1.0ms`, and OS power plan is restored; plug back in and verify Desktop profile resumes.
- [ ] **Compact Mini-HUD:** Test entering Mini-HUD from a **maximized** window (`unmaximize()`), dragging via header (`data-tauri-drag-region`), and pressing `Escape` to expand on 100%, 125%, and 150% DPI scaling across multi-monitor setups.
- [ ] **Overlay / RGB Conflict Detector:** Verify detection and 1-click EcoQoS offload for Nahimic, Armoury Crate, iCUE, Wallpaper Engine, Overwolf, Medal, NZXT CAM, G HUB, and RTSS.
- [ ] **Anti-Cheat Smoke Check:** Confirm ApexCore never attempts `OpenProcess` writes against Vanguard / EAC / BattlEye protected titles and marks them `Anti-Cheat Safe`.
