use crate::modules::memory_timer::PurgeMode;
use crate::modules::safety_vault::lock_or_recover;
use crate::state::{
    apply_gaming_mode_state, release_runtime_guards, revert_all_state, set_boost_profile_state,
    state_is_english, AppState, BoostStatusReport,
};
use std::sync::atomic::Ordering;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

pub const TRAY_ID: &str = "apexcore-tray";

struct TrayLabels {
    tooltip: String,
    status: String,
    toggle: &'static str,
    profile_pc: &'static str,
    profile_laptop: &'static str,
    purge: &'static str,
    show: &'static str,
    revert: &'static str,
    quit: &'static str,
}

fn effective_tray_quantum_ms(report: &BoostStatusReport) -> f64 {
    let base = report
        .active_game_profile
        .as_ref()
        .and_then(|p| p.timer_ms_override)
        .filter(|v| *v >= 0.5 && *v <= 15.625)
        .unwrap_or(
            if report.active_profile == "laptop" || report.on_battery_saver {
                1.0
            } else {
                0.5
            },
        );
    if report.on_battery_saver {
        base.max(1.0)
    } else {
        base
    }
}

fn build_tray_labels(report: &BoostStatusReport, is_en: bool) -> TrayLabels {
    let quantum = format!("{:.3}", effective_tray_quantum_ms(report));
    let unit = if is_en { "ms" } else { "мс" };
    let is_laptop = report.active_profile == "laptop";

    let tooltip = if report.active && !report.dry_run {
        if is_en {
            format!("ApexCore · Boost ACTIVE ({} ms · Watchdog)", quantum)
        } else {
            format!("ApexCore · Boost АКТИВЕН ({} мс · Watchdog)", quantum)
        }
    } else if report.active && report.dry_run {
        if is_en {
            "ApexCore · Boost [Dry-Run simulation]".to_string()
        } else {
            "ApexCore · Boost [Dry-Run симуляция]".to_string()
        }
    } else if is_en {
        "ApexCore · Idle (in tray)".to_string()
    } else {
        "ApexCore · Ожидание (в трее)".to_string()
    };

    let status = if report.active && !report.dry_run {
        if is_en {
            format!("● Status: Boost ACTIVE ({} {})", quantum, unit)
        } else {
            format!("● Статус: Boost АКТИВЕН ({} {})", quantum, unit)
        }
    } else if report.active && report.dry_run {
        if is_en {
            "● Status: Simulation (Dry-Run)".to_string()
        } else {
            "● Статус: Симуляция (Dry-Run)".to_string()
        }
    } else if is_en {
        "○ Status: Idle".to_string()
    } else {
        "○ Статус: Ожидание".to_string()
    };

    let toggle = if report.active {
        if is_en {
            "Disable Boost"
        } else {
            "Выключить Boost"
        }
    } else if is_en {
        "Enable Boost"
    } else {
        "Включить Boost"
    };

    let profile_pc = if !is_laptop {
        if is_en {
            "● Profile: Desktop (0.5 ms)"
        } else {
            "● Профиль: ПК (0.5 мс)"
        }
    } else if is_en {
        "○ Profile: Desktop (0.5 ms)"
    } else {
        "○ Профиль: ПК (0.5 мс)"
    };

    let profile_laptop = if is_laptop {
        if is_en {
            "● Profile: Laptop (1.0 ms)"
        } else {
            "● Профиль: Ноутбук (1.0 мс)"
        }
    } else if is_en {
        "○ Profile: Laptop (1.0 ms)"
    } else {
        "○ Профиль: Ноутбук (1.0 мс)"
    };

    TrayLabels {
        tooltip,
        status,
        toggle,
        profile_pc,
        profile_laptop,
        purge: if is_en {
            "Purge Standby RAM"
        } else {
            "Очистить Standby RAM"
        },
        show: if is_en {
            "Open ApexCore"
        } else {
            "Открыть ApexCore"
        },
        revert: if is_en {
            "Restore All Defaults"
        } else {
            "Сбросить всё по умолчанию"
        },
        quit: if is_en { "Quit" } else { "Выход" },
    }
}

pub fn reveal_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn build_tray_icon_with_status_dot(
    boost_active: bool,
    dry_run: bool,
) -> Result<Image<'static>, String> {
    let base_bytes = include_bytes!("../icons/32x32.png");
    let mut rgba = image::load_from_memory(base_bytes)
        .map_err(|e| format!("Failed to decode tray icon PNG: {e}"))?
        .to_rgba8();
    let (w, h) = rgba.dimensions();
    let cx = (w as f32) - 6.0;
    let cy = (h as f32) - 6.0;
    let dot_r = 4.2f32;
    let halo_r = 5.6f32;

    let dot_rgb: [u8; 3] = if boost_active && !dry_run {
        [16, 185, 129] // #10B981 Emerald
    } else if boost_active && dry_run {
        [245, 158, 11] // #F59E0B Amber
    } else {
        [239, 68, 68] // #EF4444 Red
    };

    for y in 0..h {
        for x in 0..w {
            let dx = (x as f32) - cx;
            let dy = (y as f32) - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= dot_r {
                rgba.put_pixel(x, y, image::Rgba([dot_rgb[0], dot_rgb[1], dot_rgb[2], 255]));
            } else if dist <= halo_r {
                rgba.put_pixel(x, y, image::Rgba([9, 10, 13, 255]));
            }
        }
    }

    Ok(Image::new_owned(rgba.into_raw(), w, h))
}

pub fn sync_tray_visuals(app: &AppHandle, report: &BoostStatusReport, is_en: bool) {
    let labels = build_tray_labels(report, is_en);

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(icon) = build_tray_icon_with_status_dot(report.active, report.dry_run) {
            let _ = tray.set_icon(Some(icon));
        }
        let _ = tray.set_tooltip(Some(&labels.tooltip));
    }

    if let Some(st) = app.try_state::<AppState>() {
        if let Some(item) = lock_or_recover(&st.tray_status_item).as_ref() {
            let _ = item.set_text(&labels.status);
        }
        if let Some(item) = lock_or_recover(&st.tray_toggle_item).as_ref() {
            let _ = item.set_text(labels.toggle);
        }
        if let Some(item) = lock_or_recover(&st.tray_profile_pc_item).as_ref() {
            let _ = item.set_text(labels.profile_pc);
        }
        if let Some(item) = lock_or_recover(&st.tray_profile_laptop_item).as_ref() {
            let _ = item.set_text(labels.profile_laptop);
        }
        if let Some(item) = lock_or_recover(&st.tray_purge_item).as_ref() {
            let _ = item.set_text(labels.purge);
        }
        if let Some(item) = lock_or_recover(&st.tray_show_item).as_ref() {
            let _ = item.set_text(labels.show);
        }
        if let Some(item) = lock_or_recover(&st.tray_revert_item).as_ref() {
            let _ = item.set_text(labels.revert);
        }
        if let Some(item) = lock_or_recover(&st.tray_quit_item).as_ref() {
            let _ = item.set_text(labels.quit);
        }
    }
}

pub fn setup_system_tray(app: &AppHandle, state: &AppState) -> tauri::Result<()> {
    let tray_is_en = state_is_english(state);
    let initial_report = lock_or_recover(&state.last_boost_report).clone();
    let labels = build_tray_labels(&initial_report, tray_is_en);

    let status_item = MenuItem::with_id(app, "status_label", &labels.status, false, None::<&str>)?;
    let toggle_item = MenuItem::with_id(app, "toggle_gaming", labels.toggle, true, None::<&str>)?;
    let profile_pc_item =
        MenuItem::with_id(app, "profile_pc", labels.profile_pc, true, None::<&str>)?;
    let profile_laptop_item = MenuItem::with_id(
        app,
        "profile_laptop",
        labels.profile_laptop,
        true,
        None::<&str>,
    )?;
    let purge_item = MenuItem::with_id(app, "purge_standby", labels.purge, true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let show_item = MenuItem::with_id(app, "show", labels.show, true, None::<&str>)?;
    let revert_item = MenuItem::with_id(app, "revert_all", labels.revert, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", labels.quit, true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &toggle_item,
            &profile_pc_item,
            &profile_laptop_item,
            &purge_item,
            &sep1,
            &show_item,
            &revert_item,
            &quit_item,
        ],
    )?;

    *lock_or_recover(&state.tray_status_item) = Some(status_item);
    *lock_or_recover(&state.tray_toggle_item) = Some(toggle_item);
    *lock_or_recover(&state.tray_profile_pc_item) = Some(profile_pc_item);
    *lock_or_recover(&state.tray_profile_laptop_item) = Some(profile_laptop_item);
    *lock_or_recover(&state.tray_purge_item) = Some(purge_item);
    *lock_or_recover(&state.tray_show_item) = Some(show_item);
    *lock_or_recover(&state.tray_revert_item) = Some(revert_item);
    *lock_or_recover(&state.tray_quit_item) = Some(quit_item);

    if let Ok(icon) = build_tray_icon_with_status_dot(false, state.safety.is_dry_run()) {
        let _ = TrayIconBuilder::with_id(TRAY_ID)
            .icon(icon)
            .tooltip(&labels.tooltip)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => {
                    reveal_main_window(tray.app_handle());
                }
                _ => {}
            })
            .on_menu_event(|app, event| match event.id.as_ref() {
                "show" => reveal_main_window(app),
                "toggle_gaming" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Some(st) = app_c.try_state::<AppState>() {
                            let next = !*lock_or_recover(&st.gaming_mode_active);
                            st.manual_toggle_seq.fetch_add(1, Ordering::SeqCst);
                            apply_gaming_mode_state(&app_c, &st, next);
                        }
                    });
                }
                "profile_pc" | "profile_laptop" => {
                    let target = if event.id.as_ref() == "profile_laptop" {
                        "laptop"
                    } else {
                        "esports"
                    };
                    let app_c = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Some(st) = app_c.try_state::<AppState>() {
                            set_boost_profile_state(&app_c, &st, target);
                        }
                    });
                }
                "purge_standby" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Some(st) = app_c.try_state::<AppState>() {
                            let _ = st.memory.purge_memory(PurgeMode::StandbyList, &st.safety);
                        }
                    });
                }
                "revert_all" => {
                    let app_c = app.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Some(st) = app_c.try_state::<AppState>() {
                            let _ = revert_all_state(&app_c, &st);
                        }
                    });
                }
                "quit" => {
                    if let Some(st) = app.try_state::<AppState>() {
                        release_runtime_guards(&st);
                    }
                    app.exit(0);
                }
                _ => {}
            })
            .build(app);
    }

    Ok(())
}
