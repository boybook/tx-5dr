use std::process::Command;

use serde_json::{json, Value};
#[cfg(target_os = "macos")]
use tauri::menu::SubmenuBuilder;
use tauri::menu::{Menu, MenuBuilder, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::bridge_policy::{SenderKind, WindowBridgeMeta};
use crate::locale::AppLanguage;
use crate::state::AppState;

struct MenuStrings {
    about: &'static str,
    open_main: &'static str,
    recover_main: &'static str,
    open_devtools: &'static str,
    log_viewer: &'static str,
    open_browser: &'static str,
    manage_stations: &'static str,
    quit: &'static str,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    mac: MacMenuStrings,
}

/// Labels only the macOS application menu bar uses.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct MacMenuStrings {
    hide: &'static str,
    hide_others: &'static str,
    show_all: &'static str,
    edit: &'static str,
    undo: &'static str,
    redo: &'static str,
    cut: &'static str,
    copy: &'static str,
    paste: &'static str,
    select_all: &'static str,
    view: &'static str,
    actual_size: &'static str,
    zoom_in: &'static str,
    zoom_out: &'static str,
    window: &'static str,
    minimize: &'static str,
    close_window: &'static str,
}

fn strings_for(locale: &str) -> MenuStrings {
    match AppLanguage::from_locale(locale) {
        AppLanguage::Zh => MenuStrings {
            about: "关于 TX-5DR",
            open_main: "打开主窗口",
            recover_main: "重新加载主窗口",
            open_devtools: "打开开发者工具",
            log_viewer: "日志查看器",
            open_browser: "在浏览器中打开",
            manage_stations: "管理电台…",
            quit: "退出 TX-5DR",
            mac: MacMenuStrings {
                hide: "隐藏 TX-5DR",
                hide_others: "隐藏其他",
                show_all: "全部显示",
                edit: "编辑",
                undo: "撤销",
                redo: "重做",
                cut: "剪切",
                copy: "拷贝",
                paste: "粘贴",
                select_all: "全选",
                view: "显示",
                actual_size: "实际大小",
                zoom_in: "放大",
                zoom_out: "缩小",
                window: "窗口",
                minimize: "最小化",
                close_window: "关闭窗口",
            },
        },
        AppLanguage::Ja => MenuStrings {
            about: "TX-5DR について",
            open_main: "メインウインドウを開く",
            recover_main: "メインウインドウを再読み込み",
            open_devtools: "開発者ツールを開く",
            log_viewer: "ログビューア",
            open_browser: "ブラウザで開く",
            manage_stations: "局を管理…",
            quit: "TX-5DR を終了",
            mac: MacMenuStrings {
                hide: "TX-5DR を隠す",
                hide_others: "ほかを隠す",
                show_all: "すべてを表示",
                edit: "編集",
                undo: "取り消す",
                redo: "やり直す",
                cut: "カット",
                copy: "コピー",
                paste: "ペースト",
                select_all: "すべてを選択",
                view: "表示",
                actual_size: "実際のサイズ",
                zoom_in: "拡大",
                zoom_out: "縮小",
                window: "ウインドウ",
                minimize: "しまう",
                close_window: "ウインドウを閉じる",
            },
        },
        AppLanguage::En => MenuStrings {
            about: "About TX-5DR",
            open_main: "Open Main Window",
            recover_main: "Reload Main Window",
            open_devtools: "Open DevTools",
            log_viewer: "Log Viewer",
            open_browser: "Open in Browser",
            manage_stations: "Manage Stations…",
            quit: "Quit TX-5DR",
            mac: MacMenuStrings {
                hide: "Hide TX-5DR",
                hide_others: "Hide Others",
                show_all: "Show All",
                edit: "Edit",
                undo: "Undo",
                redo: "Redo",
                cut: "Cut",
                copy: "Copy",
                paste: "Paste",
                select_all: "Select All",
                view: "View",
                actual_size: "Actual Size",
                zoom_in: "Zoom In",
                zoom_out: "Zoom Out",
                window: "Window",
                minimize: "Minimize",
                close_window: "Close Window",
            },
        },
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
            .item(&MenuItem::with_id(app, "app:recover-main", s.recover_main, true, None::<&str>).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:open-browser", s.open_browser, true, None::<&str>).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:manage-stations", s.manage_stations, true, None::<&str>).map_err(|e| e.to_string())?)
            .separator()
            .item(&MenuItem::with_id(app, "app:log-viewer", s.log_viewer, true, None::<&str>).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:open-devtools", s.open_devtools, true, None::<&str>).map_err(|e| e.to_string())?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, Some(s.mac.hide)).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::hide_others(app, Some(s.mac.hide_others)).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::show_all(app, Some(s.mac.show_all)).map_err(|e| e.to_string())?)
            .separator()
            .item(&MenuItem::with_id(app, "app:quit", s.quit, true, Some("CmdOrCtrl+Q")).map_err(|e| e.to_string())?)
            .build()
            .map_err(|e| e.to_string())?;

        let edit_submenu = SubmenuBuilder::new(app, s.mac.edit)
            .item(&PredefinedMenuItem::undo(app, Some(s.mac.undo)).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::redo(app, Some(s.mac.redo)).map_err(|e| e.to_string())?)
            .separator()
            .item(&PredefinedMenuItem::cut(app, Some(s.mac.cut)).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::copy(app, Some(s.mac.copy)).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::paste(app, Some(s.mac.paste)).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::select_all(app, Some(s.mac.select_all)).map_err(|e| e.to_string())?)
            .build()
            .map_err(|e| e.to_string())?;

        // Page zoom, as in the Electron build's View menu. Handled by zoom.rs.
        let view_submenu = SubmenuBuilder::new(app, s.mac.view)
            .item(&MenuItem::with_id(app, "app:zoom-reset", s.mac.actual_size, true, Some("CmdOrCtrl+0")).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:zoom-in", s.mac.zoom_in, true, Some("CmdOrCtrl+=")).map_err(|e| e.to_string())?)
            .item(&MenuItem::with_id(app, "app:zoom-out", s.mac.zoom_out, true, Some("CmdOrCtrl+-")).map_err(|e| e.to_string())?)
            .build()
            .map_err(|e| e.to_string())?;

        let window_submenu = SubmenuBuilder::new(app, s.mac.window)
            .item(&PredefinedMenuItem::minimize(app, Some(s.mac.minimize)).map_err(|e| e.to_string())?)
            .item(&PredefinedMenuItem::close_window(app, Some(s.mac.close_window)).map_err(|e| e.to_string())?)
            .build()
            .map_err(|e| e.to_string())?;

        let menu = MenuBuilder::new(app)
            .item(&app_submenu)
            .item(&edit_submenu)
            .item(&view_submenu)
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

    // macOS menu bar icons are monochrome template images that follow the menu bar's
    // appearance; Windows and Linux trays show the coloured app icon.
    #[cfg(target_os = "macos")]
    {
        let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-macos-template.png"))
            .map_err(|e| e.to_string())?;
        tray_builder = tray_builder.icon(icon).icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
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
        .item(&MenuItem::with_id(app, "tray:recover-main", s.recover_main, true, None::<&str>).map_err(|e| e.to_string())?)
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
        "recover-main" => {
            tauri::async_runtime::spawn(async move {
                if let Err(error) = crate::windows::recover_main_window(&app_handle).await {
                    eprintln!("Main window recovery failed: {error}");
                }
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
        #[cfg(target_os = "macos")]
        "zoom-in" => crate::zoom::change_zoom(&app_handle, crate::zoom::ZoomAction::In),
        #[cfg(target_os = "macos")]
        "zoom-out" => crate::zoom::change_zoom(&app_handle, crate::zoom::ZoomAction::Out),
        #[cfg(target_os = "macos")]
        "zoom-reset" => crate::zoom::change_zoom(&app_handle, crate::zoom::ZoomAction::Reset),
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
