# Code Signing & Windows Release QA Checklist

## 1. Automated Authenticode Signing (`.github/workflows/release.yml`)

The release workflow already includes a guarded **Optional Authenticode Signing** step that signs:
- `ApexCore_*_x64-setup.exe` (NSIS installer)
- `ApexCore_*_x64_en-US.msi` (MSI package)
- `ApexCore.exe` / `ApexCore-portable-x64.exe`

### Option A — Commercial OV/EV PFX Certificate
Add two repository secrets in **GitHub → Settings → Secrets and variables → Actions**:
1. `WINDOWS_SIGN_PFX_B64`: Base64-encoded `.pfx` file (`[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))`)
2. `WINDOWS_SIGN_PASSWORD`: Password protecting the `.pfx`

The workflow decodes the PFX into `$env:RUNNER_TEMP`, signs with SHA-256 + DigiCert RFC 3161 timestamping, and always deletes the temporary PFX in a `finally {}` block.

### Option B — SignPath Foundation (Free for Open Source)
1. Apply at SignPath Foundation referencing `https://github.com/perlyer/apex-core` (MIT, public, reproducible GitHub Actions build).
2. Connect the GitHub Actions workflow artifact (`release-artifacts/*`) to a SignPath signing policy (review → approve → release).
3. Keep `WINDOWS_SIGN_PFX_B64` unset if signing externally via SignPath action.

## 2. Physical Windows 10/11 Release QA Checklist

Run before tagging `v0.3.0` / `v1.0.0`:
- [ ] **Pure-Native NIC Cycle (`CfgMgr32`):** Verify Realtek 2.5GbE / Intel I225-V / Wi-Fi reconnects cleanly without losing link permanently.
- [ ] **SMBIOS Type 17 (`GetSystemFirmwareTable(RSMB)`):** Test on DDR4 desktop, DDR5 desktop (XMP on/off), and laptop (LPDDR5/LPDDR5X).
- [ ] **PCIe Link (`DEVPKEY_PCI_*`):** Verify GPU, NVMe SSD, and NIC link speed/width badges match GPU-Z / CrystalDiskInfo.
- [ ] **ICMP Probe (`iphlpapi.dll`):** Verify `1.1.1.1` / `8.8.8.8` RTT, P95, jitter, and timeout handling with firewall/VPN on.
- [ ] **Zero-PowerShell Autostart & Updater:** Toggle elevated Windows Autostart (UAC via `ShellExecuteExW`) and test self-update (`--apex-update-helper`) for both NSIS and Portable builds.
- [ ] **Battery Auto-Saver (`GetSystemPowerStatus`):** On a laptop, unplug AC while Boost is active and verify timer clamps to `1.0 ms`, TopBar shows `Battery XX% · 1.0ms`, and OS power plan is restored; plug back in and verify Desktop profile resumes.
- [ ] **Compact Mini-HUD:** Test entering Mini-HUD from a **maximized** window (`unmaximize()`), dragging via header (`data-tauri-drag-region`), and pressing `Escape` to expand on 100%, 125%, and 150% DPI scaling across multi-monitor setups.
- [ ] **Overlay / RGB Conflict Detector:** Verify detection and 1-click EcoQoS offload for Nahimic, Armoury Crate, iCUE, Wallpaper Engine, Overwolf, Medal, NZXT CAM, G HUB, and RTSS.
- [ ] **Anti-Cheat Smoke Check:** Confirm ApexCore never attempts `OpenProcess` writes against Vanguard / EAC / BattlEye protected titles and marks them `Anti-Cheat Safe`.
