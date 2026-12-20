mod bridge_policy;
mod commands;
mod live_activity;
mod locale;
mod power;
mod shortcuts;
mod state;
mod supervisor;
mod tray;
mod updater;
#[cfg(target_os = "macos")]
mod window_corners;
mod windows;
mod zoom;

use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, RunEvent};

use crate::locale::detect_system_locale;
use crate::shortcuts::{apply_shortcuts, unregister_all, ShortcutToggles};
use crate::state::AppState;
use crate::supervisor::SupervisorHandle;

fn build_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

pub async fn graceful_quit(app: &AppHandle, relaunch: bool) {
    let Some(state) = app.try_state::<AppState>() else {
        if relaunch {
            app.restart();
        }
        app.exit(0);
        return;
    };

    if state.is_quitting.swap(true, Ordering::SeqCst) {
        return;
    }

    unregister_all(app);
    let _ = live_activity::send("stop".into()).await;
    for (_, win) in app.webview_windows() {
        let _ = win.destroy();
    }
    state.supervisor.shutdown().await;

    if relaunch {
        app.restart();
    }
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let locale = detect_system_locale();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let app_handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = windows::ensure_main_window_visible(&app_handle).await;
            });
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::bridge_window_open_about,
            commands::bridge_window_open_logbook,
            commands::bridge_window_open_live_map,
            commands::bridge_window_open_plugin_page,
            commands::bridge_window_open_spectrum,
            commands::bridge_window_zoom,
            commands::bridge_shell_open_external,
            commands::bridge_shell_open_path,
            commands::bridge_fs_select_file,
            commands::bridge_fs_select_directory,
            commands::bridge_fs_save_file,
            commands::bridge_app_get_version,
            commands::bridge_ft8_activity,
            commands::bridge_app_get_build_info,
            commands::bridge_app_quit,
            commands::bridge_app_restart,
            commands::bridge_config_get,
            commands::bridge_config_set,
            commands::bridge_config_get_all,
            commands::bridge_shortcuts_get_config,
            commands::bridge_shortcuts_get_toggles,
            commands::bridge_shortcuts_set_config,
            commands::bridge_shortcuts_set_toggles,
            commands::bridge_shortcuts_register,
            commands::bridge_shortcuts_start_recording,
            commands::bridge_shortcuts_stop_recording,
            commands::bridge_updater_get_status,
            commands::bridge_updater_check,
            commands::bridge_updater_set_channel,
            commands::bridge_updater_download,
            commands::bridge_updater_install_and_restart,
            commands::bridge_updater_open_download,
            commands::bridge_https_get_status,
            commands::bridge_https_get_share_urls,
            commands::bridge_https_generate_self_signed,
            commands::bridge_https_import_pem,
            commands::bridge_https_apply_settings,
            commands::bridge_https_disable,
            commands::bridge_remote_access_get_preset,
            commands::bridge_remote_access_apply_preset,
            commands::bridge_startup_logs_snapshot,
            commands::bridge_startup_logs_open_folder,
            commands::bridge_startup_logs_run_action,
            commands::bridge_stations_open_manager,
            commands::bridge_stations_get_current,
            commands::bridge_stations_get_state,
            commands::bridge_stations_subscribe,
            commands::bridge_stations_unsubscribe,
            commands::bridge_stations_probe,
            commands::bridge_stations_save,
            commands::bridge_stations_remove,
            commands::bridge_stations_connect,
            commands::bridge_stations_trust_certificate,
        ])
        .setup(move |app| {
            let resource_dir = app.path().resource_dir().ok();
            let supervisor = Arc::new(
                SupervisorHandle::spawn(resource_dir, &locale)
                    .map_err(std::io::Error::other)?,
            );

            let is_packaged = supervisor.is_packaged;
            app.manage(AppState::new(supervisor.clone(), locale.clone()));

            tray::setup_menus_and_tray(app.handle(), &locale)
                .map_err(std::io::Error::other)?;

            // Create initial main window immediately displaying loading.html.
            windows::create_embedded_main_window(app.handle(), None)
                .map_err(std::io::Error::other)?;

            // Pump SSE events from the Node desktop supervisor to Tauri windows.
            let app_for_sse = app.handle().clone();
            let sup_for_sse = supervisor.clone();
            tauri::async_runtime::spawn(async move {
                sup_for_sse
                    .stream_events(move |ev| match ev.event_type.as_str() {
                        "startupLogs" => {
                            let _ = app_for_sse.emit("tx5dr:startup-logs", ev.payload);
                        }
                        "stations" => {
                            let _ = app_for_sse.emit("tx5dr:stations-state", ev.payload);
                        }
                        "updaterStatus" => {
                            let _ = app_for_sse.emit("tx5dr:updater-status", ev.payload);
                        }
                        "embeddedReady" => {
                            if let Some(web_url) = ev.payload.get("webUrl").and_then(Value::as_str) {
                                let app_nav = app_for_sse.clone();
                                let origin = web_url.to_string();
                                tauri::async_runtime::spawn(async move {
                                    let _ = windows::navigate_main_to_embedded(&app_nav, origin).await;
                                });
                            }
                        }
                        _ => {}
                    })
                    .await;
            });

            // Initialize global shortcuts, start embedded station, and check updates in background.
            let app_for_boot = app.handle().clone();
            let sup_for_boot = supervisor.clone();
            tauri::async_runtime::spawn(async move {
                #[cfg(not(target_os = "windows"))]
                zoom::restore_persisted_zoom(&app_for_boot).await;

                if let (Ok(cfg), Ok(toggles_val)) = (
                    sup_for_boot.get_json("/shortcuts/config").await,
                    sup_for_boot.get_json("/shortcuts/toggles").await,
                ) {
                    if let Ok(toggles) = serde_json::from_value::<ShortcutToggles>(toggles_val) {
                        let _ = apply_shortcuts(&app_for_boot, &cfg, &toggles);
                    }
                }

                // Check active station; if remote, open remote window while embedded starts in background.
                if let Ok(stations_state) = sup_for_boot.get_json("/stations/state").await {
                    if let Some(active) = stations_state.get("activeStationId").and_then(Value::as_str) {
                        if active != "embedded" {
                            let _ = windows::open_station_by_id(&app_for_boot, active).await;
                        }
                    }
                }

                let _ = sup_for_boot.post_json("/embedded/start", json!({})).await;

                if is_packaged {
                    let _ = sup_for_boot.post_json("/updater/check", json!({})).await;
                }
            });

            Ok(())
        });

    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        if webview.label() == "main" {
            windows::queue_main_renderer_recovery(webview.app_handle());
        }
    });

    let app = builder
        .build(build_context())
        .expect("error while building TX-5DR application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                if !state.is_quitting.load(Ordering::SeqCst) {
                    // Keep app alive in Tray / Dock when all windows are closed.
                    api.prevent_exit();
                }
            }
        }
        // Entering or leaving full screen resizes the window and squares or
        // rounds its corners; live resizing is deduplicated in window_corners.
        #[cfg(target_os = "macos")]
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Resized(_),
            ..
        } => {
            if let Some(window) = app_handle.get_webview_window(&label) {
                window_corners::push(&window, false);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => window_corners::forget(&label),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            let handle = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let _ = windows::ensure_main_window_visible(&handle).await;
            });
        }
        _ => {}
    });
}

#[cfg(test)]
mod acl_tests {
    use tauri::ipc::Origin;
    use url::Url;

    #[test]
    fn loopback_station_origin_is_allowed_bridge_and_window_drag_commands() {
        let mut context = super::build_context();
        let authority = context.runtime_authority_mut();

        let loopback_http = Origin::Remote {
            url: Url::parse("http://127.0.0.1:8076/?browser_login_code=test123").unwrap(),
        };
        let remote_gateway = Origin::Remote {
            url: Url::parse("http://127.0.0.1:18100/logbook.html?operatorId=op1").unwrap(),
        };
        let loopback_https = Origin::Remote {
            url: Url::parse("https://localhost:8443/").unwrap(),
        };
        let foreign = Origin::Remote {
            url: Url::parse("https://evil.example/").unwrap(),
        };

        for origin in [&loopback_http, &remote_gateway, &loopback_https, &Origin::Local] {
            for cmd in [
                "bridge_window_open_logbook",
                "bridge_window_open_live_map",
                "bridge_window_open_about",
                "bridge_window_open_plugin_page",
                "bridge_window_open_spectrum",
                "bridge_window_zoom",
                "bridge_stations_open_manager",
                "bridge_updater_get_status",
                "bridge_https_get_status",
                "bridge_shortcuts_get_config",
                "bridge_shortcuts_set_config",
                "bridge_shortcuts_set_toggles",
                "bridge_shortcuts_start_recording",
                "bridge_shortcuts_stop_recording",
                "plugin:event|listen",
                "plugin:event|unlisten",
                "plugin:window|start_dragging",
                "plugin:window|internal_toggle_maximize",
            ] {
                assert!(
                    authority.resolve_access(cmd, "main", "main", origin).is_some(),
                    "Expected ACL to allow {cmd} for origin {origin}"
                );
            }
        }

        assert!(
            authority
                .resolve_access("bridge_window_open_logbook", "main", "main", &foreign)
                .is_none(),
            "Foreign origin must not be allowed bridge commands"
        );
        assert!(
            authority
                .resolve_access("plugin:window|start_dragging", "main", "main", &foreign)
                .is_none(),
            "Foreign origin must not be allowed window dragging"
        );
    }
}
