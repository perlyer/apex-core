<div align="center">

<img src=".github/readme/logo.png" alt="ApexCore Logo" width="88" />

# ApexCore

**Безопасный user-mode игровой оптимизатор и FPS-бустер для Windows 10/11 (Zero Ring-0)**  
Снижает input lag и микрофризы, поднимает 1% Low FPS — до **15.95× ниже задержка пробуждения планировщика (P99)**, **17.8× меньше джиттер кадра** и **5.66× выше 1% Low FPS** под фоновой нагрузкой в компактном установщике весом всего **3.31 МБ**.

[![Rust](https://img.shields.io/badge/Rust-stable-17181B?style=flat-square&logo=rust&logoColor=white)](src-tauri/Cargo.toml)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-1F9D5C?style=flat-square&logo=tauri&logoColor=white)](src-tauri/tauri.conf.json)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-1F9D5C?style=flat-square)](#возможности-и-архитектура)
[![Safety](https://img.shields.io/badge/Драйверы%20ядра-Zero%20Ring--0-1F9D5C?style=flat-square)](#безопасность-и-откат)
[![Installer](https://img.shields.io/badge/NSIS%20Setup-3.31%20MiB-2A2D34?style=flat-square)](https://github.com/perlyer/apex-core/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc?style=flat-square)](LICENSE)

[Скачать](https://github.com/perlyer/apex-core/releases/latest) · [Установка](#скачать-и-установить) · [Замеры](#реальные-замеры-на-железе-до--после) · [FAQ](#частые-вопросы) · [Сайт](https://perlyer.github.io/apex-core/) · [English](README.md) · [Changelog](CHANGELOG.md)

</div>

---

## Интерфейс

<div align="center">
  <img src=".github/readme/preview-ru.png" alt="Интерфейс ApexCore" width="100%" />
</div>

---

## Скачать и установить

Скачайте готовую сборку для Windows 10/11 x64 со страницы [GitHub Releases](https://github.com/perlyer/apex-core/releases/latest):

| Пакет | Размер | Примечание |
| :--- | :--- | :--- |
| **[`ApexCore_0.4.0_x64-setup.exe`](https://github.com/perlyer/apex-core/releases/latest)** | `3.31 MiB` | **Рекомендуется** — компактный NSIS-установщик |
| **[`ApexCore_0.4.0_x64_en-US.msi`](https://github.com/perlyer/apex-core/releases/latest)** | `5.13 MiB` | Стандартный пакет Windows Installer |
| **[`ApexCore-portable-x64.exe`](https://github.com/perlyer/apex-core/releases/latest)** | `13.48 MiB` | Портативная версия без установки |

> **Предупреждение Windows SmartScreen:** Open-source сборки не подписаны коммерческим EV-сертификатом. При первом запуске нажмите **Подробнее → Выполнить в любом случае**. Для проверки целостности в каждом релизе лежат `SHA256SUMS.txt` и отдельные `.sha256` файлы.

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
| **Потребление и вес (Rust-хост / Установщик)** | — | `33.55 МБ` / `3.31 MiB` | **Минимум нагрузки на ПК** |

### Воспроизвести замер у себя на ПК

Запустите локальный воспроизводимый A/B-скрипт (`NtQueryTimerResolution`, `NtSetTimerResolution`, `SetThreadAffinityMask`, медиана 3 прогонов):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-benchmarks.ps1
```

---

## Возможности и архитектура

- **Интерфейс Windows 11 Fluent Precision и нативное матовое стекло DWM** — аппаратные материалы окна Windows 11 **Desktop Acrylic** (`DWMSBT_TRANSIENTWINDOW`), **Mica Alt** (`DWMSBT_TABBEDWINDOW`) и **Сплошной** с синхронизацией системного заголовка (`DWMWA_USE_IMMERSIVE_DARK_MODE`) и автоматическим переходом на непрозрачный `Solid` в Windows 10 или при отключённой прозрачности, авто-тема `Система` / `Тёмная` / `Светлая`, каркас NavigationView со сгруппированным сайдбаром и spring-перелётами, живой объект `CoreTelemetryEmblem`, 60-секундные спарклайны CPU/RAM, радиальное кольцо готовности, локальные шрифты `Inter Variable` + `JetBrains Mono Variable` и стеклянный **Compact Mini-HUD**.
- **Boost в 1 клик, Per-Game overrides и Compact Mini-HUD** — автоматически распознаёт ~40 популярных игр и полноэкранные 3D-приложения (`Pure Physical` / `3D V-Cache CCD` + `High Priority` + отключение `EcoQoS` Power Throttling), уводит фоновые программы на хвостовые потоки с **Режимом стримера** (автозащита OBS, Streamlabs, NVIDIA Broadcast, Discord, Voicemeeter), поддерживает отдельные overrides на каждую игру (таймер / питание / разгрузка фона), профили `ПК (0.5 мс + High Perf)` / `Ноутбук (1.0 мс)` с **Battery Auto-Saver** (`GetSystemPowerStatus`), мини-окно **Compact Mini-HUD** (с живым индикатором `1% Low` и причины статтера), свой хоткей (`Ctrl+Shift+B`) и палитру команд `Ctrl+K`.
- **ETW «Чёрный ящик» статтеров и живой топ `.sys`-драйверов DPC** — пассивно отслеживает провайдеры Windows ETW (`EVENT_TRACE_SYSTEM_LOGGER_MODE` + `DXGI`, `DxgKrnl`, `D3D12`, `Dwm-Core`, `Audio GlitchDetection`, `Antimalware`) в предвыделенный кольцевой буфер с нулевыми аллокациями (без Ring-0 драйверов и DLL-инжектов). Считает живые `Avg FPS`, `1% Low`, `0.1% Low`, `P99` и джаддер (отсекая экраны загрузки `≥ 2 с`), определяет точные `.sys`-драйверы пиков ISR/DPC (`NtQuerySystemInformation(11)`), замораживает окно `~280 мс` (`-250/+30 мс`) вокруг каждого фриза, ранжирует причины с оценкой уверенности (`0–100%`) и кнопками 1-click фиксов, экспортирует отчёты в JSON и прикрепляет сводку к истории сессий.
- **16-пунктный Аудит, Детектор конфликтов и Frame-Time A/B** — встроенный 2-секундный тест `Sleep(1)` (`P99`, `Avg`, `Jitter`), анализатор CSV **Frame-Time A/B** (PresentMon / CapFrameX / FrameView / RTSS: `Avg`, `1% Low`, `0.1% Low`, статтеры и наложенный график), история сессий с наложенными 60-точечными DPC-кривыми и экспортом CSV, **Config Drift Guardian** (`desired_tweaks.json` + **детект обновлений драйвера GPU** через `DEVPKEY_Device_DriverVersion`) и проверка **16 параметров Windows** (`ReBAR`, `GPU MSI Mode`, `IRQ Affinity`, `Game Mode`, `GlobalTimerResolutionRequests`, схема питания, `MMCSS`, `Парковка ядер / USB / PCIe ASPM`, `GameDVR`, герцовка экрана, `HVCI/VBS`, `HAGS`, ширина/поколение `PCIe Link`, `RAM XMP/EXPO`, автозагрузка и **конфликты оверлеев/RGB**) с исправлением в 1 клик.
- **100% Zero-PowerShell нативный движок** — чистые Win32/NTAPI (`powrprof.dll`, `WinHTTP`, `CfgMgr32` рестарт NIC, `ShellExecuteExW` для Task Scheduler, встроенный `--apex-update-helper` самообновитель и нативный `iphlpapi.dll` ICMP **зонд пинга и джиттера** с RFC 3550 и A/B дельтами). Ноль вызовов `powershell.exe` в Rust-рантайме (проверяется в CI).
- **Топология CPU, сканер 8 лаунчеров + античитов и Watchdog** — считывает `GetSystemCpuSetInformation` и `GetLogicalProcessorInformationEx` (P/E-ядра, SMT-пары, L3/CCD-домены, AMD **3D V-Cache CCD**, ранги CPPC2), автоматически находит игры (**Steam, Epic, Riot, GOG, Xbox, EA App, Ubisoft Connect и Battle.net**) и запущенные приложения с родными иконками из `.exe`, а также статически определяет античит в папке игры (`EAC`, `BattlEye`, `Vanguard`, `EA AntiCheat`, `Ricochet`, `GameGuard`, `Denuvo AC`, `XIGNCODE3`).
- **GPU MSI Mode, умный менеджер кэша шейдеров, MMCSS и тюнинг NIC** — сканирует PCIe-устройства через `CfgMgr32` (показывает реальный/максимальный режим PCIe и версию драйвера для GPU, NVMe и NIC), проверяет ReBAR, HAGS, Game Mode и Flip Model, переносит прерывания GPU с `CPU 0`, управляет кэшами NVIDIA/AMD/Intel/DirectX (`DXCache`, `DxcCache`, `ComputeCache`, `D3DSCache`) в режиме **«Только устаревшие»** (сохраняет свежие шейдеры текущих игр, удаляя файлы старше 30 дней или прошлого драйвера, плюс проверяет свободное место на диске), снимает парковку ядер (`CPMINCORES = 100%`), отключает `GameDVR` и опционально `MPO`, оптимизирует MMCSS и параметры физического сетевого адаптера (`*InterruptModeration`, `*RSS`, буферы, `*EEE`, `PowerSavingMode`, `*FlowControl`, Green Ethernet).
- **Standby RAM Guard, Пресеты и `APEX1:` коды профиля** — читает англоязычные счётчики PDH независимо от языка Windows и очищает Standby-кэш только при выполнении **обоих** порогов (`Standby > X` И `Free < Y`). Включает 4 встроенных пресета (`Киберспорт FPS`, `Стрим / OBS`, `Ryzen X3D`, `Тихий ноутбук`), обмен профилями через `APEX1:`, экспорт/импорт JSON, двуязычный интерфейс EN / RU (`--lang=en` / `--lang=ru`), расширенный трей и автообновление с проверкой SHA-256.

## Безопасность и откат

ApexCore работает **строго в user-mode Windows**:

- **Zero Ring-0 и предклассификация античитов:** никаких самописных `.sys`-драйверов ядра, инъекций DLL или патчей памяти — защищённые игры (Vanguard, EAC, BattlEye, FACEIT AC, Ricochet) отсекаются и перепроверяются по реальному пути исполняемого файла PID до любой попытки `OpenProcess(PROCESS_SET_INFORMATION)`.
- **Строгая изоляция Dry-Run:** при включении Dry-Run активные live-оптимизации и ETW-сессии останавливаются и откатываются, а дальнейшие операции с реестром, таймером, питанием, ETW и Watchdog только симулируются в аудит-логе без изменений системы.
- **Атомарный Safety Vault и откат в 1 клик:** перед первой модификацией любого ключа реестра оригинальное значение и точный тип (`REG_DWORD`, `REG_QWORD`, `REG_SZ`, `REG_EXPAND_SZ`, `REG_MULTI_SZ`, `REG_BINARY`) атомарно сохраняются в `%LOCALAPPDATA%\ApexCore\backups\baseline.json`, JSON-снапшоты и `power_baseline.json` для полного отката в 1 клик.
- **Защищённая очистка и самообновление:** очистка кэша шейдеров проверяет на симлинки/NTFS-junction всю цепочку родительских папок (`FILE_ATTRIBUTE_REPARSE_POINT`) и удаляет файлы через handle-проверку `GetFinalPathNameByHandleW`; обновления скачиваются строго в `%LOCALAPPDATA%\ApexCore\updates\` с повторной канонической и SHA-256 проверкой перед запуском установщика.

---

## Частые вопросы

- **Безопасен ли ApexCore для античитов (Vanguard, EAC, BattlEye, VAC)?**  
  Да. Приложение работает строго в user-mode Windows без собственных `.sys`-драйверов ядра, инъекций DLL и модификации памяти игр — используются только штатные Win32/NTAPI-интерфейсы планировщика, таймера, схемы питания и реестра.
- **Можно ли полностью откатить все изменения?**  
  Да. При выключении Boost или выходе из программы приоритеты процессов, привязка к ядрам, системный таймер и схема питания возвращаются в исходное состояние. Перед первым изменением любого ключа реестра Safety Vault сохраняет оригинал в `%LOCALAPPDATA%\ApexCore\backups\baseline.json` для отката в 1 клик. Также доступен безопасный режим **Dry-Run**.
- **Чем отличаются профили ПК и Ноутбук?**  
  Профиль **ПК** выставляет квант системного таймера `0.5 мс` и переводит питание в High / Ultimate Performance на время Boost. Профиль **Ноутбук** использует `1.0 мс` для плавности без лишнего разряда батареи.
- **Почему срабатывает Windows SmartScreen?**  
  У open-source сборок нет платной EV-подписи. Вы можете сверить хеш по `SHA256SUMS.txt` в [Releases](https://github.com/perlyer/apex-core/releases/latest) и нажать **Подробнее → Выполнить в любом случае**.

---

## Сборка из исходников

**Требования:** Node.js 22+, Rust (`stable` через `rust-toolchain.toml`), Windows 10/11 x64.

```powershell
npm install

# Проверки кода и тесты
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run typecheck
node --experimental-strip-types scripts/test_frametime_parser.mjs
npm run build

# Релизная сборка и установщики NSIS / MSI
npm run tauri build
```

Готовые артефакты:
- `src-tauri/target/release/ApexCore.exe` (`13.48 MiB`)
- `src-tauri/target/release/bundle/nsis/ApexCore_0.4.0_x64-setup.exe` (`3.31 MiB`)
- `src-tauri/target/release/bundle/msi/ApexCore_0.4.0_x64_en-US.msi` (`5.13 MiB`)

## Лицензия

[MIT](LICENSE)
