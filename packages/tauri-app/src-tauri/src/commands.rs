use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use url::Url;

use crate::bridge_policy::{authorize, Capability, SenderKind, WindowBridgeMeta};
use crate::shortcuts::{apply_shortcuts, unregister_all, ShortcutToggles};
use crate::state::AppState;

fn require_authorized(
    state: &AppState,
    window: &WebviewWindow,
    cap: Capability,
) -> Result<WindowBridgeMeta, String> {
    let meta = state
        .get_window_meta(window.label())
        .ok_or_else(|| "bridge_call_denied:untrusted_sender".to_string())?;
    let current_url = window
        .url()
        .map(|u| u.to_string())
        .unwrap_or_default();
    authorize(&meta, &current_url, cap)?;
    Ok(meta)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFilterOption {
    pub name: String,
    pub extensions: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectFileOptions {
    pub title: Option<String>,
    pub filters: Option<Vec<FileFilterOption>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectDirectoryOptions {
    pub title: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFileOptions {
    pub title: Option<String>,
    pub default_name: String,
    pub filters: Option<Vec<FileFilterOption>>,
    pub data: Vec<u8>,
}

#[tauri::command]
pub async fn bridge_window_open_about(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    let meta = require_authorized(&state, &window, Capability::Windows)?;
    crate::windows::open_about_window(&app, &meta)
}

#[tauri::command]
pub async fn bridge_window_open_logbook(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    query_string: String,
) -> Result<(), String> {
    let meta = require_authorized(&state, &window, Capability::Windows)?;
    crate::windows::open_logbook_window(&app, &meta, &query_string).await
}

#[tauri::command]
pub async fn bridge_window_open_live_map(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    query_string: String,
) -> Result<(), String> {
    let meta = require_authorized(&state, &window, Capability::Windows)?;
    crate::windows::open_live_map_window(&app, &meta, &query_string).await
}

#[tauri::command]
pub async fn bridge_window_open_plugin_page(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    query_string: String,
) -> Result<(), String> {
    let meta = require_authorized(&state, &window, Capability::Windows)?;
    crate::windows::open_plugin_page_window(&app, &meta, &query_string).await
}

#[tauri::command]
pub async fn bridge_window_open_spectrum(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    let meta = require_authorized(&state, &window, Capability::Windows)?;
    crate::windows::open_spectrum_window(&app, &meta, window.label().to_string()).await
}

/// Keyboard zoom from the Linux bridge shim (macOS uses the View menu, Windows
/// WebView2's native zoom). Any TX-5DR window may ask; zoom is app-wide.
#[tauri::command]
pub fn bridge_window_zoom(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    action: String,
) -> Result<(), String> {
    state
        .get_window_meta(window.label())
        .ok_or_else(|| "bridge_call_denied:untrusted_sender".to_string())?;
    let action = crate::zoom::ZoomAction::parse(&action).ok_or_else(|| "invalid_zoom_action".to_string())?;
    #[cfg(not(target_os = "windows"))]
    match action {
        crate::zoom::ZoomAction::Refresh => crate::zoom::refresh_window(&app, &window),
        _ => crate::zoom::change_zoom(&app, action),
    }
    #[cfg(target_os = "windows")]
    let _ = (app, window, action);
    Ok(())
}

#[tauri::command]
pub async fn bridge_shell_open_external(
    state: State<'_, AppState>,
    window: WebviewWindow,
    url: String,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::ExternalLinks)?;
    let parsed = Url::parse(&url).map_err(|_| "invalid_url".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("unsafe_protocol".to_string());
    }
    open::that(parsed.as_str()).map_err(|e| format!("open_external_failed:{e}"))
}

#[tauri::command]
pub async fn bridge_shell_open_path(
    state: State<'_, AppState>,
    window: WebviewWindow,
    path: String,
) -> Result<String, String> {
    require_authorized(&state, &window, Capability::OpenAppDirectory)?;
    let decision = state
        .supervisor
        .post_json("/paths/resolve-openable", json!({ "path": path }))
        .await?;
    if decision.get("allowed").and_then(Value::as_bool) != Some(true) {
        let reason = decision
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("denied");
        return Err(format!("open_path_denied:{reason}"));
    }
    let resolved = decision
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| "open_path_denied:invalid_path".to_string())?;
    if decision.get("exists").and_then(Value::as_bool) == Some(false) {
        std::fs::create_dir_all(resolved).map_err(|e| format!("mkdir_failed:{e}"))?;
    }
    open::that(resolved).map_err(|e| format!("open_path_failed:{e}"))?;
    Ok(String::new())
}

#[tauri::command]
pub async fn bridge_fs_select_file(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    options: Option<SelectFileOptions>,
) -> Result<Option<String>, String> {
    require_authorized(&state, &window, Capability::SelectPath)?;
    let mut dialog = app.dialog().file();
    if let Some(opts) = options {
        if let Some(title) = opts.title {
            dialog = dialog.set_title(title);
        }
        if let Some(filters) = opts.filters {
            for f in filters {
                let exts: Vec<&str> = f.extensions.iter().map(String::as_str).collect();
                dialog = dialog.add_filter(f.name, &exts);
            }
        }
    }
    let picked = tokio::task::spawn_blocking(move || dialog.blocking_pick_file())
        .await
        .map_err(|e| e.to_string())?;
    Ok(picked.map(|p| p.to_string()))
}

#[tauri::command]
pub async fn bridge_fs_select_directory(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    options: Option<SelectDirectoryOptions>,
) -> Result<Option<String>, String> {
    require_authorized(&state, &window, Capability::SelectPath)?;
    let mut dialog = app.dialog().file();
    if let Some(opts) = options {
        if let Some(title) = opts.title {
            dialog = dialog.set_title(title);
        }
    }
    let picked = tokio::task::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|e| e.to_string())?;
    Ok(picked.map(|p| p.to_string()))
}

#[tauri::command]
pub async fn bridge_fs_save_file(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    options: SaveFileOptions,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::SaveFile)?;
    if options.data.len() > 256 * 1024 * 1024 {
        return Err("RENDERER_FILE_TOO_LARGE".to_string());
    }
    let mut dialog = app.dialog().file().set_file_name(&options.default_name);
    if let Some(title) = options.title {
        dialog = dialog.set_title(title);
    }
    if let Some(filters) = options.filters {
        for f in filters {
            let exts: Vec<&str> = f.extensions.iter().map(String::as_str).collect();
            dialog = dialog.add_filter(f.name, &exts);
        }
    }
    let picked = tokio::task::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| e.to_string())?;
    let Some(file_path) = picked else {
        return Ok(json!({ "canceled": true }));
    };
    let path_str = file_path.to_string();
    std::fs::write(&path_str, &options.data).map_err(|e| format!("save_file_failed:{e}"))?;
    Ok(json!({ "canceled": false, "filePath": path_str }))
}

#[tauri::command]
pub async fn bridge_app_get_version(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<String, String> {
    require_authorized(&state, &window, Capability::AppInfo)?;
    let health = state.supervisor.get_json("/health").await?;
    Ok(health
        .get("buildInfo")
        .and_then(|b| b.get("version"))
        .and_then(Value::as_str)
        .unwrap_or(env!("CARGO_PKG_VERSION"))
        .to_string())
}

#[tauri::command]
pub async fn bridge_app_get_build_info(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::AppInfo)?;
    let health = state.supervisor.get_json("/health").await?;
    Ok(health.get("buildInfo").cloned().unwrap_or_else(|| json!({})))
}

#[tauri::command]
pub async fn bridge_app_quit(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::AppLifecycle)?;
    tauri::async_runtime::spawn(async move {
        crate::graceful_quit(&app, false).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn bridge_app_restart(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::AppLifecycle)?;
    tauri::async_runtime::spawn(async move {
        crate::graceful_quit(&app, true).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn bridge_config_get(
    state: State<'_, AppState>,
    window: WebviewWindow,
    key: String,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::CloseBehavior)?;
    let resp = state.supervisor.get_json(&format!("/config/{key}")).await?;
    Ok(resp.get("value").cloned().unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn bridge_config_set(
    state: State<'_, AppState>,
    window: WebviewWindow,
    key: String,
    value: Value,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::CloseBehavior)?;
    state
        .supervisor
        .put_json(&format!("/config/{key}"), json!({ "value": value }))
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn bridge_config_get_all(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::CloseBehavior)?;
    state.supervisor.get_json("/config").await
}

#[tauri::command]
pub async fn bridge_shortcuts_get_config(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::Shortcuts)?;
    state.supervisor.get_json("/shortcuts/config").await
}

#[tauri::command]
pub async fn bridge_shortcuts_get_toggles(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::Shortcuts)?;
    state.supervisor.get_json("/shortcuts/toggles").await
}

#[tauri::command]
pub async fn bridge_shortcuts_set_config(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    config: Value,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::ShortcutSettings)?;
    let saved = state
        .supervisor
        .put_json("/shortcuts/config", json!({ "config": config }))
        .await?;
    let toggles_val = state.supervisor.get_json("/shortcuts/toggles").await?;
    let toggles: ShortcutToggles =
        serde_json::from_value(toggles_val).unwrap_or(ShortcutToggles { enabled: true, global_enabled: false });
    Ok(apply_shortcuts(&app, &saved, &toggles))
}

#[tauri::command]
pub async fn bridge_shortcuts_set_toggles(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    toggles: Value,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::ShortcutSettings)?;
    let saved_toggles = state
        .supervisor
        .put_json("/shortcuts/toggles", json!({ "toggles": toggles }))
        .await?;
    let config = state.supervisor.get_json("/shortcuts/config").await?;
    let parsed: ShortcutToggles =
        serde_json::from_value(saved_toggles).unwrap_or(ShortcutToggles { enabled: true, global_enabled: false });
    Ok(apply_shortcuts(&app, &config, &parsed))
}

#[tauri::command]
pub async fn bridge_shortcuts_register(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    config: Option<Value>,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::ShortcutSettings)?;
    let effective = match config {
        Some(cfg) => {
            state
                .supervisor
                .put_json("/shortcuts/config", json!({ "config": cfg }))
                .await?
        }
        None => state.supervisor.get_json("/shortcuts/config").await?,
    };
    let toggles_val = state.supervisor.get_json("/shortcuts/toggles").await?;
    let toggles: ShortcutToggles =
        serde_json::from_value(toggles_val).unwrap_or(ShortcutToggles { enabled: true, global_enabled: false });
    Ok(apply_shortcuts(&app, &effective, &toggles))
}

#[tauri::command]
pub async fn bridge_shortcuts_start_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    _action_id: String,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::ShortcutSettings)?;
    unregister_all(&app);
    Ok(())
}

#[tauri::command]
pub async fn bridge_shortcuts_stop_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::ShortcutSettings)?;
    let config = state.supervisor.get_json("/shortcuts/config").await?;
    let toggles_val = state.supervisor.get_json("/shortcuts/toggles").await?;
    let toggles: ShortcutToggles =
        serde_json::from_value(toggles_val).unwrap_or(ShortcutToggles { enabled: true, global_enabled: false });
    let _ = apply_shortcuts(&app, &config, &toggles);
    Ok(())
}

#[tauri::command]
pub async fn bridge_updater_get_status(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopUpdates)?;
    state.supervisor.get_json("/updater/status").await
}

#[tauri::command]
pub async fn bridge_updater_check(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopUpdates)?;
    state.supervisor.post_json("/updater/check", json!({})).await
}

#[tauri::command]
pub async fn bridge_updater_set_channel(
    state: State<'_, AppState>,
    window: WebviewWindow,
    channel: String,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopUpdates)?;
    state
        .supervisor
        .post_json("/updater/channel", json!({ "channel": channel }))
        .await
}

#[tauri::command]
pub async fn bridge_updater_download(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    request: Value,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopUpdates)?;
    crate::updater::download_update(&app, request).await
}

#[tauri::command]
pub async fn bridge_updater_install_and_restart(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    request: Value,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopUpdates)?;
    crate::updater::install_and_restart(&app, request).await
}

#[tauri::command]
pub async fn bridge_updater_open_download(
    state: State<'_, AppState>,
    window: WebviewWindow,
    url: Option<String>,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::DesktopUpdates)?;
    let target = match url {
        Some(u) => u,
        None => {
            let status = state.supervisor.get_json("/updater/status").await?;
            status
                .get("downloadUrl")
                .and_then(Value::as_str)
                .unwrap_or("https://tx5dr.com")
                .to_string()
        }
    };
    let parsed = Url::parse(&target).map_err(|_| "invalid_url".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("unsafe_protocol".to_string());
    }
    open::that(parsed.as_str()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn bridge_https_get_status(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopHttps)?;
    state.supervisor.get_json("/https/status").await
}

#[tauri::command]
pub async fn bridge_https_get_share_urls(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopHttps)?;
    let status = state.supervisor.get_json("/https/status").await?;
    Ok(status.get("shareUrls").cloned().unwrap_or_else(|| json!([])))
}

#[tauri::command]
pub async fn bridge_https_generate_self_signed(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopHttps)?;
    state
        .supervisor
        .post_json("/https/self-signed", json!({}))
        .await
}

#[tauri::command]
pub async fn bridge_https_import_pem(
    state: State<'_, AppState>,
    window: WebviewWindow,
    cert_path: String,
    key_path: String,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopHttps)?;
    state
        .supervisor
        .post_json(
            "/https/import-pem",
            json!({ "certPath": cert_path, "keyPath": key_path }),
        )
        .await
}

#[tauri::command]
pub async fn bridge_https_apply_settings(
    state: State<'_, AppState>,
    window: WebviewWindow,
    update: Value,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopHttps)?;
    state.supervisor.post_json("/https/apply", update).await
}

#[tauri::command]
pub async fn bridge_https_disable(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopHttps)?;
    state.supervisor.post_json("/https/disable", json!({})).await
}

#[tauri::command]
pub async fn bridge_remote_access_get_preset(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopRemoteAccess)?;
    let resp = state.supervisor.get_json("/remote-access/preset").await?;
    Ok(resp.get("preset").cloned().unwrap_or_else(|| json!("local")))
}

#[tauri::command]
pub async fn bridge_remote_access_apply_preset(
    state: State<'_, AppState>,
    window: WebviewWindow,
    preset: String,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::DesktopRemoteAccess)?;
    state
        .supervisor
        .post_json("/remote-access/preset", json!({ "preset": preset }))
        .await
}

#[tauri::command]
pub async fn bridge_startup_logs_snapshot(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::StartupLogs)?;
    state.supervisor.get_json("/startup-logs/snapshot").await
}

#[tauri::command]
pub async fn bridge_startup_logs_open_folder(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::StartupLogs)?;
    let health = state.supervisor.get_json("/health").await?;
    let logs_dir = health
        .get("paths")
        .and_then(|p| p.get("logsDir"))
        .and_then(Value::as_str)
        .ok_or_else(|| "logs_dir_unavailable".to_string())?;
    std::fs::create_dir_all(logs_dir).map_err(|e| e.to_string())?;
    open::that(logs_dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn bridge_startup_logs_run_action(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    action_id: String,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::StartupLogs)?;
    match action_id.as_str() {
        "open-station-manager" => crate::windows::open_station_manager_window(&app).await,
        "open-vc-runtime-download" => {
            open::that("https://aka.ms/vs/17/release/vc_redist.x64.exe").map_err(|e| e.to_string())
        }
        _ => Err(format!("unsupported_startup_action:{action_id}")),
    }
}

#[tauri::command]
pub async fn bridge_stations_open_manager(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::Stations)?;
    crate::windows::open_station_manager_window(&app).await
}

#[tauri::command]
pub async fn bridge_stations_get_current(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    let meta = require_authorized(&state, &window, Capability::Stations)?;
    match meta.kind {
        SenderKind::Embedded => Ok(json!({
            "stationId": "embedded",
            "kind": "embedded",
            "label": Value::Null,
            "url": Value::Null,
        })),
        SenderKind::Remote => Ok(json!({
            "stationId": meta.station_id,
            "kind": "remote",
            "label": meta.station_label,
            "url": meta.station_url,
        })),
        SenderKind::Shell => Err("bridge_call_denied:capability_denied".to_string()),
    }
}

#[tauri::command]
pub async fn bridge_stations_get_state(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    state.supervisor.get_json("/stations/state").await
}

#[tauri::command]
pub async fn bridge_stations_subscribe(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    let _ = state
        .supervisor
        .post_json("/stations/discovery", json!({ "delta": 1 }))
        .await;
    state.supervisor.get_json("/stations/state").await
}

#[tauri::command]
pub async fn bridge_stations_unsubscribe(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    let _ = state
        .supervisor
        .post_json("/stations/discovery", json!({ "delta": -1 }))
        .await;
    Ok(())
}

#[tauri::command]
pub async fn bridge_stations_probe(
    state: State<'_, AppState>,
    window: WebviewWindow,
    url: String,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    state
        .supervisor
        .post_json("/stations/probe", json!({ "url": url }))
        .await
}

#[tauri::command]
pub async fn bridge_stations_save(
    state: State<'_, AppState>,
    window: WebviewWindow,
    input: Value,
) -> Result<Value, String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    state.supervisor.post_json("/stations/save", input).await
}

#[tauri::command]
pub async fn bridge_stations_remove(
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    state
        .supervisor
        .post_json("/stations/remove", json!({ "stationId": id }))
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn bridge_stations_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    crate::windows::open_station_by_id(&app, &id).await
}

#[tauri::command]
pub async fn bridge_stations_trust_certificate(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: String,
    fingerprint256: String,
) -> Result<(), String> {
    require_authorized(&state, &window, Capability::StationManagement)?;
    state
        .supervisor
        .post_json(
            "/stations/trust-certificate",
            json!({ "stationId": id, "fingerprint256": fingerprint256 }),
        )
        .await?;
    crate::windows::open_station_by_id(&app, &id).await
}

#[tauri::command]
pub async fn bridge_ft8_activity(
    state: State<'_, AppState>,
    window: WebviewWindow,
    action: String,
    snapshot: Option<crate::live_activity::Snapshot>,
) -> Result<i32, String> {
    let meta = require_authorized(&state, &window, Capability::AppLifecycle)?;
    if window.label() != "main" || meta.kind != SenderKind::Embedded || meta.is_plugin_page {
        return Err("bridge_call_denied:ft8_activity".into());
    }
    let input = match (action.as_str(), snapshot) {
        ("probe" | "stop", None) => action,
        ("preview", None) if !state.is_quitting.load(std::sync::atomic::Ordering::SeqCst) => action,
        ("update", Some(value)) if !state.is_quitting.load(std::sync::atomic::Ordering::SeqCst) => value.encode()?,
        _ => return Err("invalid_activity".into()),
    };
    crate::live_activity::send(input).await
}
