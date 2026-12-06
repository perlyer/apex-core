<div align="center">

<img src=".github/readme/logo.png" alt="ApexCore Logo" width="88" />

# ApexCore

**Безопасный user-mode оптимизатор производительности для Windows 10/11**  
До **15.95× ниже задержка пробуждения планировщика (P99)**, **17.8× меньше джиттер кадра** и **5.66× выше 1% Low FPS** под фоновой нагрузкой — в компактном установщике весом всего **2.67 МБ**.

[![Rust](https://img.shields.io/badge/Rust-1.99-090A0D?style=flat-square&logo=rust&logoColor=white)](src-tauri/Cargo.toml)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-3B82F6?style=flat-square&logo=tauri&logoColor=white)](src-tauri/tauri.conf.json)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-10B981?style=flat-square)](#возможности-и-архитектура)
[![Safety](https://img.shields.io/badge/Драйверы%20ядра-Zero%20Ring--0-10B981?style=flat-square)](#безопасность-и-откат)
[![Installer](https://img.shields.io/badge/NSIS%20Setup-2.70%20MiB-3B82F6?style=flat-square)](https://github.com/perlyer/ApexCore/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc?style=flat-square)](LICENSE)

[English](README.md) · [Русский](README.ru.md) · [Changelog](CHANGELOG.md)

</div>

---

## Интерфейс

<div align="center">
  <img src=".github/readme/preview.png" alt="Интерфейс ApexCore" width="100%" />
</div>

---

## Реальные замеры на железе (До / После)

Все показатели сняты локально по **медиане 3 прогонов** на реальном ПК под **Windows 11 Pro (Build 26300)**:

> **Тестовый стенд:** `AMD Ryzen 7 7700 (8C/16T)` · `NVIDIA GeForce RTX 4060 Ti` · `32 GB RAM` · `Windows 11 Build 26300`

<div align="center">
  <img src=".github/readme/benchmarks.png" alt="ApexCore Реальные Замеры" width="100%" />
</div>

### Сводная таблица замеров

| Сценарий и метрика | Без ApexCore (Сток) | С ApexCore Boost | Реальный прирост |
| :--- | :--- | :--- | :--- |
| **Задержка P99 (`Sleep(1)` при 16-поточной нагрузке)** | `31.987 мс` | `2.006 мс` | **в 15.95× быстрее** |
| **Средняя задержка (`Sleep(1)` при 16-поточной нагрузке)** | `10.214 мс` | `1.517 мс` | **в 6.73× быстрее** |
| **Системный таймер NTAPI (`NtSetTimerResolution`)** | `15.625 мс` *(сток ОС)* | `0.500 мс` | **в 31.25× точнее** |
| **Джиттер времени кадра (StdDev при нагрузке)** | `7.059 мс` | `0.397 мс` | **в 17.78× ровнее** |
| **1% Low FPS (при 16-поточной фоновой нагрузке)** | `32.4 FPS` | `183.3 FPS` | **в 5.66× выше** |
| **Средний FPS (при 16-поточной фоновой нагрузке)** | `79.4 FPS` | `385.6 FPS` | **в 4.86× выше** |
| **0.1% Low FPS / редкие фризы (при нагрузке)** | `29.4 FPS` | `117.5 FPS` | **в 4.00× выше** |
| **Максимальный спайк кадра (при нагрузке)** | `33.97 мс` | `8.51 мс` | **в 3.99× меньше** |
| **Изоляция ядер (SMT-сосед vs чистое физическое ядро)** | `741.9 FPS` | `1110.5 FPS` | **+49.7% быстрее** |
| **Потребление и вес (Rust-хост / Установщик)** | — | `33.55 МБ` / `2.67 MiB` | **Минимум нагрузки на ПК** |

### Воспроизвести замер у себя на ПК

Запустите локальный воспроизводимый A/B-скрипт (`NtQueryTimerResolution`, `NtSetTimerResolution`, `SetThreadAffinityMask`, медиана 3 прогонов):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-benchmarks.ps1
```

---

## Возможности и архитектура

- **Boost в один клик и Live-подтверждение** — одна кнопка активирует маршрутизацию на лучшие CPPC2-ядра, квант таймера `0.500 мс` и контроль Standby RAM, а сразу под ней отображается статус каждого модуля. В режиме Автопилота Boost сам включается при запуске игры и откатывается при выходе.
- **Топология CPU и пресеты игр (Watchdog)** — напрямую считывает `GetSystemCpuSetInformation` и `GetLogicalProcessorInformationEx` (P/E-ядра, SMT-пары, L3/CCD-домены, ранги CPPC2). Встроенные пресеты в 1 клик (`CS2`, `Valorant`, `Dota 2`, `Apex Legends`, `Fortnite`, `Cyberpunk 2077`, `Rust`, `PUBG`, а также разгрузка `Discord` и `Chrome`).
- **GPU MSI Mode и IRQ Affinity** — сканирует PCIe-устройства через `SetupDi*` / `CfgMgr32`, проверяет Resizable BAR (>256 МБ), HAGS (`HwSchMode`) и DXGI Flip Model, а также переносит прерывания видеокарты с `CPU 0` на свободное физическое P-ядро.
- **Standby RAM Guard и Таймер NTAPI** — читает англоязычные счётчики PDH независимо от языка Windows и очищает Standby-кэш только при выполнении **обоих** порогов (`Standby > X` И `Free < Y`). При закрытии программы (`RunEvent::Exit`) всегда освобождает дескриптор таймера.
- **Трей, Single-Instance, автозапуск и обновления** — закрытие окна (`×`) сворачивает ApexCore в трей с ярким зелёным/янтарным/красным индикатором и строкой статуса в меню; защита от второго запуска через Named Mutex; автозапуск с Windows в свёрнутом виде (`--minimized`) и встроенная проверка релизов на GitHub.

## Безопасность и откат

ApexCore работает **строго в user-mode Windows**:

- **Zero Ring-0:** никаких самописных `.sys`-драйверов ядра, инъекций DLL или патчей памяти — полная совместимость с Vanguard, Easy Anti-Cheat, BattlEye и VAC.
- **Режим Dry-Run:** симулирует все записи в реестр в аудит-логе без реальных изменений системы.
- **Safety Vault и откат в 1 клик:** перед первой модификацией любого ключа реестра оригинальное значение сохраняется в `%LOCALAPPDATA%\ApexCore\backups\baseline.json` и JSON-снапшоты. Кнопка «Сбросить всё по умолчанию» возвращает все параметры в исходное состояние.

---

## Сборка из исходников

**Требования:** Node.js 20+, Rust (`stable` через `rust-toolchain.toml`), Windows 10/11 x64.

```powershell
npm install

# Проверки кода и тесты
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run build

# Релизная сборка и установщики NSIS / MSI
npm run tauri build
```

Готовые артефакты:
- `src-tauri/target/release/ApexCore.exe` (`10.49 MiB`)
- `src-tauri/target/release/bundle/nsis/ApexCore_0.1.0_x64-setup.exe` (`2.70 MiB`)
- `src-tauri/target/release/bundle/msi/ApexCore_0.1.0_x64_en-US.msi` (`4.24 MiB`)

## Лицензия

[MIT](LICENSE)
