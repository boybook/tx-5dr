use std::process::Command;

use serde_json::{json, Value};
#[cfg(target_os = "macos")]
use tauri::menu::SubmenuBuilder;
use tauri::menu::{Menu, MenuBuilder, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::bridge_policy::{SenderKind, WindowBridgeMeta};
use crate::state::AppState;

struct MenuStrings {
    about: &'static str,
    open_main: &'static str,
    open_devtools: &'static str,
    log_viewer: &'static str,
    open_browser: &'static str,
    manage_stations: &'static str,
    quit: &'static str,
}

fn strings_for(locale: &str) -> MenuStrings {
    if locale.starts_with("zh") {
        MenuStrings {
            about: "关于 TX-5DR",
            open_main: "打开主窗口",
            open_devtools: "打开开发者工具",
            log_viewer: "日志查看器",
            open_browser: "在浏览器中打开",
            manage_stations: "管理电台…",
            quit: "退出 TX-5DR",
        }
    } else {
        MenuStrings {
            about: "About TX-5DR",
            open_main: "Open Main Window",
            open_devtools: "Open DevTools",
            log_viewer: "Log Viewer",
            open_browser: "Open in Browser",
            manage_stations: "Manage Stations…",
            quit: "Quit TX-5DR",
        }
    }
}

pub fn setup_menus_and_tray(app: &AppHandle, locale: &str) -> Result<(), String> {
    let s = strings_for(locale);

    // Application menu (macOS standard menu bar with Edit/View/Window roles).
    #[cfg(target_os = "macos")]
    {
        let app_submenu = SubmenuBuilder::new(app, "TX-5DR")
            .item(&MenuItem::with_id(app, "app:about", s.about, true, None::<&str>).map_err(|e| e.to_string())?)
            .separator()
            .item(&MenuItem::with_id(app, "app:open-main", s.open_main, true, None::<&str>).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:open-browser", s.open_browser, true, None::<&str>).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:manage-stations", s.manage_stations, true, None::<&str>).map_err(|e| e.to_string())?)
            .separator()
            .item(&MenuItem::with_id(app, "app:log-viewer", s.log_viewer, true, None::<&str>).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:open-devtools", s.open_devtools, true, None::<&str>).map_err(|e| e.to_string())?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, None).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::hide_others(app, None).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::show_all(app, None).map_err(|e| e.to_string())?)
            .separator()
            .item(&MenuItem::with_id(app, "app:quit", s.quit, true, Some("CmdOrCtrl+Q")).map_err(|e| e.to_string())?)
            .build()
            .map_err(|e| e.to_string())?;

        let edit_submenu = SubmenuBuilder::new(app, "Edit")
            .item(&PredefinedMenuItem::undo(app, None).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::redo(app, None).map_err(|e| e.to_string())?)
            .separator()
            .item(&PredefinedMenuItem::cut(app, None).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::copy(app, None).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::paste(app, None).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::select_all(app, None).map_err(|e| e.to_string())?)
            .build()
            .map_err(|e| e.to_string())?;

        let window_submenu = SubmenuBuilder::new(app, "Window")
            .item(&PredefinedMenuItem::minimize(app, None).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::close_window(app, None).map_err(|e| e.to_string())?)
            .build()
            .map_err(|e| e.to_string())?;

        let menu = MenuBuilder::new(app)
            .item(&app_submenu)
            .item(&edit_submenu)
            .item(&window_submenu)
            .build()
            .map_err(|e| e.to_string())?;

        app.set_menu(menu).map_err(|e| e.to_string())?;
    }

    // System tray icon (all platforms: Windows/Linux tray, macOS menu bar icon).
    // Tray menu items use `tray:*` IDs while macOS app menu items use `app:*` IDs
    // so `TrayIconBuilder::on_menu_event` and `app.on_menu_event` never double-fire.
    let tray_menu = build_tray_menu(app, &s)?;
    let mut tray_builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("TX-5DR Digital Radio")
        .menu(&tray_menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app_handle, event| {
            if let Some(action) = event.id().as_ref().strip_prefix("tray:") {
                handle_menu_event(app_handle, action);
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            }
            | TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                #[cfg(not(target_os = "macos"))]
                {
                    let app_handle = tray.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::windows::ensure_main_window_visible(&app_handle).await;
                    });
                }
                let _ = tray;
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }
    let _ = tray_builder.build(app).map_err(|e| e.to_string())?;

    app.on_menu_event(|app_handle, event| {
        if let Some(action) = event.id().as_ref().strip_prefix("app:") {
            handle_menu_event(app_handle, action);
        }
    });

    Ok(())
}

fn build_tray_menu(app: &AppHandle, s: &MenuStrings) -> Result<Menu<tauri::Wry>, String> {
    MenuBuilder::new(app)
        .item(&MenuItem::with_id(app, "tray:about", s.about, true, None::<&str>).map_err(|e| e.to_string())?)
        .separator()
        .item(&MenuItem::with_id(app, "tray:open-main", s.open_main, true, None::<&str>).map_err(|e| e.to_string())?)
        .item(&MenuItem::with_id(app, "tray:open-devtools", s.open_devtools, true, None::<&str>).map_err(|e| e.to_string())?)
        .item(&MenuItem::with_id(app, "tray:log-viewer", s.log_viewer, true, None::<&str>).map_err(|e| e.to_string())?)
        .separator()
        .item(&MenuItem::with_id(app, "tray:open-browser", s.open_browser, true, None::<&str>).map_err(|e| e.to_string())?)
        .item(&MenuItem::with_id(app, "tray:manage-stations", s.manage_stations, true, None::<&str>).map_err(|e| e.to_string())?)
        .separator()
        .item(&MenuItem::with_id(app, "tray:quit", s.quit, true, None::<&str>).map_err(|e| e.to_string())?)
        .build()
        .map_err(|e| e.to_string())
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    let app_handle = app.clone();
    match id {
        "about" => {
            let state = app_handle.state::<AppState>();
            let meta = WindowBridgeMeta {
                station_id: "embedded".to_string(),
                kind: SenderKind::Embedded,
                origin: state.embedded_origin.lock().ok().and_then(|g| g.clone()),
                is_plugin_page: false,
                station_label: None,
                station_url: None,
            };
            let _ = crate::windows::open_about_window(&app_handle, &meta);
        }
        "open-main" => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::windows::ensure_main_window_visible(&app_handle).await;
            });
        }
        "open-devtools" => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::windows::ensure_main_window_visible(&app_handle).await;
                if let Some(win) = app_handle.get_webview_window("main") {
                    win.open_devtools();
                }
            });
        }
        "log-viewer" => {
            tauri::async_runtime::spawn(async move {
                open_logs_in_terminal(&app_handle).await;
            });
        }
        "open-browser" => {
            tauri::async_runtime::spawn(async move {
                open_in_system_browser(&app_handle).await;
            });
        }
        "manage-stations" => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::windows::open_station_manager_window(&app_handle).await;
            });
        }
        "quit" => {
            tauri::async_runtime::spawn(async move {
                crate::graceful_quit(&app_handle, false).await;
            });
        }
        _ => {}
    }
}

pub async fn open_in_system_browser(app: &AppHandle) {
    let state = app.state::<AppState>();
    let base_url = state
        .supervisor
        .get_json("/embedded/status")
        .await
        .ok()
        .and_then(|v| v.get("webUrl").and_then(Value::as_str).map(String::from))
        .unwrap_or_else(|| "http://127.0.0.1:8076".to_string());

    let auth_url = state
        .supervisor
        .post_json("/embedded/auth-url", json!({ "baseUrl": base_url }))
        .await
        .ok()
        .and_then(|v| v.get("url").and_then(Value::as_str).map(String::from))
        .unwrap_or(base_url);

    let _ = open::that(&auth_url);
}

pub async fn open_logs_in_terminal(app: &AppHandle) {
    let state = app.state::<AppState>();
    let logs_dir = state
        .supervisor
        .get_json("/health")
        .await
        .ok()
        .and_then(|v| {
            v.get("paths")
                .and_then(|p| p.get("logsDir"))
                .and_then(Value::as_str)
                .map(String::from)
        });

    let Some(dir) = logs_dir else {
        return;
    };

    let files: Vec<String> = ["app.log", "tx5dr-server.log", "client-tools.log"]
        .iter()
        .map(|name| std::path::Path::new(&dir).join(name))
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    if files.is_empty() {
        let _ = open::that(&dir);
        return;
    }

    #[cfg(target_os = "macos")]
    {
        let script_path = std::env::temp_dir().join("tx5dr-tail.sh");
        let quoted: Vec<String> = files.iter().map(|f| format!("\"{f}\"")).collect();
        let script = format!(
            "#!/bin/bash\necho \"TX-5DR Log Viewer\"\necho \"Log directory: {dir}\"\necho \"Press Ctrl+C to exit\"\necho \"\"\ntail -f {}\n",
            quoted.join(" ")
        );
        if std::fs::write(&script_path, script).is_ok() {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755));
            let _ = Command::new("open")
                .args(["-a", "Terminal", &script_path.to_string_lossy()])
                .spawn();
        }
    }

    #[cfg(target_os = "windows")]
    {
        let ps_files: Vec<String> = files.iter().map(|f| format!("'{f}'")).collect();
        let ps_cmd = format!(
            "$Host.UI.RawUI.WindowTitle = 'TX-5DR Log Viewer'; Get-Content {} -Wait -Tail 50",
            ps_files.join(", ")
        );
        let _ = Command::new("cmd")
            .args(["/c", "start", "powershell", "-NoExit", "-Command", &ps_cmd])
            .spawn();
    }

    #[cfg(target_os = "linux")]
    {
        let quoted: Vec<String> = files.iter().map(|f| format!("\"{f}\"")).collect();
        let tail_cmd = format!("tail -f {}", quoted.join(" "));
        let candidates: &[(&str, &[&str])] = &[
            ("/usr/bin/x-terminal-emulator", &["-e", &tail_cmd]),
            ("/usr/bin/gnome-terminal", &["--", "bash", "-c", &tail_cmd]),
            ("/usr/bin/konsole", &["-e", "bash", "-c", &tail_cmd]),
            ("/usr/bin/xfce4-terminal", &["-e", &tail_cmd]),
            ("/usr/bin/xterm", &["-e", &tail_cmd]),
        ];
        for (bin, args) in candidates {
            if std::path::Path::new(bin).exists() {
                let _ = Command::new(bin).args(*args).spawn();
                return;
            }
        }
        let _ = open::that(&dir);
    }
}

#[allow(dead_code)]
fn _keep_menu_imports(_: Option<&PredefinedMenuItem<tauri::Wry>>) {}
