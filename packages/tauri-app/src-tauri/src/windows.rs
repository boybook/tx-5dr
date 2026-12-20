use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};
use tauri::utils::config::BackgroundThrottlingPolicy;
#[cfg(not(target_os = "windows"))]
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

use crate::bridge_policy::{
    capabilities_for, classify_station_navigation, NavigationDecision, SenderKind, WindowBridgeMeta,
    DESKTOP_BRIDGE_VERSION,
};
use crate::locale::AppLanguage;
use crate::state::AppState;

const BRIDGE_SHIM_TEMPLATE: &str = include_str!("../assets/bridge-shim.js");
static WINDOW_SEQ: AtomicU64 = AtomicU64::new(1);

fn build_bridge_init_script(kind: SenderKind, is_plugin_page: bool) -> String {
    let caps: Vec<&'static str> = capabilities_for(kind, is_plugin_page)
        .into_iter()
        .map(|c| c.as_str())
        .collect();
    let kind_str = match kind {
        SenderKind::Shell => "shell",
        SenderKind::Embedded => "embedded",
        SenderKind::Remote => "remote",
    };
    let boot = json!({
        "version": DESKTOP_BRIDGE_VERSION,
        "kind": kind_str,
        "capabilities": caps,
        // Linux has no app menu to carry the zoom accelerators, so the shim listens
        // for them (keyboard only). See zoom.rs.
        "zoomKeys": cfg!(target_os = "linux"),
    });
    BRIDGE_SHIM_TEMPLATE.replace("__TX5DR_BRIDGE_BOOT__", &boot.to_string())
}

fn next_window_label(prefix: &str) -> String {
    let id = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{id}")
}

#[cfg(target_os = "macos")]
fn station_store_identifier(station_id: &str) -> [u8; 16] {
    let mut out = [0u8; 16];
    let bytes = station_id.as_bytes();
    for (i, b) in bytes.iter().enumerate() {
        out[i % 16] ^= b.wrapping_mul((i as u8).wrapping_add(31));
    }
    out
}

fn apply_platform_window_defaults<'a>(
    app: &AppHandle,
    mut builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    #[allow(unused_variables)] station_id_for_isolation: Option<&str>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .background_throttling(BackgroundThrottlingPolicy::Disabled);
        if let Some(station_id) = station_id_for_isolation {
            builder = builder.data_store_identifier(station_store_identifier(station_id));
        }
    }
    // Page zoom: macOS/Linux reapply the app-wide factor on every page load (a new
    // window or a reload), Windows hands zoom to WebView2 natively. See zoom.rs.
    #[cfg(not(target_os = "windows"))]
    {
        builder = builder.on_page_load(|window, payload| {
            let factor = crate::zoom::current_zoom(window.app_handle());
            match payload.event() {
                PageLoadEvent::Started => {
                    let _ = window.set_zoom(factor);
                }
                PageLoadEvent::Finished => {
                    crate::zoom::apply_to_window(&window, factor);
                    #[cfg(target_os = "macos")]
                    crate::window_corners::push(&window, true);
                }
            }
        });
    }
    #[cfg(target_os = "windows")]
    {
        builder = builder.zoom_hotkeys_enabled(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = BackgroundThrottlingPolicy::Disabled;
        if let Some(station_id) = station_id_for_isolation {
            let base = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("tx5dr"));
            let dir = base.join("webview-profiles").join(station_id);
            let _ = std::fs::create_dir_all(&dir);
            builder = builder.data_directory(dir);
        }
    }
    builder
}

/// Native macOS 26+ toolbar windows (Finder, Safari, System Settings) inset the
/// traffic lights equally from the top and left edges so they sit centred in the
/// toolbar. Our toolbar row is 48pt tall (centre at 24pt), so the 16pt buttons
/// go at 16pt from the left with their centre at 24pt. Every window but the
/// spectrum window, whose top-left overlay is laid out for the default position.
fn with_toolbar_traffic_lights<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    #[cfg(target_os = "macos")]
    {
        // tao's offsets are not the button frame: on macOS 27 the close button's
        // frame lands 1pt left of x and 10pt above y, measured through the
        // accessibility API, so (17, 26) puts its frame at (16, 16).
        builder.traffic_light_position(tauri::LogicalPosition::new(17.0, 26.0))
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder
    }
}

#[cfg(target_os = "linux")]
fn enable_linux_media(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = webview.inner().settings() {
            settings.set_enable_webrtc(true);
            settings.set_enable_media_stream(true);
        }
    });
}

#[cfg(not(target_os = "linux"))]
fn enable_linux_media(_window: &WebviewWindow) {}

// A terminated main renderer leaves a permanently blank window while the
// station keeps running (#67). macOS reports it through
// Builder::on_web_content_process_terminate (see lib.rs); Linux and Windows
// are subscribed here on the native WebView.
#[cfg(target_os = "linux")]
fn watch_main_renderer_exit(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let _ = window.with_webview(move |webview| {
        use webkit2gtk::WebViewExt;
        webview.inner().connect_web_process_terminated(move |_, reason| {
            eprintln!("Main WebView terminated: {reason:?}");
            queue_main_renderer_recovery(&app);
        });
    });
}

#[cfg(target_os = "windows")]
fn watch_main_renderer_exit(window: &WebviewWindow) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        },
        ProcessFailedEventHandler,
    };

    let app = window.app_handle().clone();
    // The COM event source owns the handler for this WebView's lifetime.
    // Do not capture the controller in its callback or create a COM cycle.
    if let Err(error) = window.with_webview(move |webview| {
        let result = (|| -> Result<(), String> {
            let core = unsafe { webview.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                unsafe { args.ProcessFailedKind(&mut kind)? };
                // A dead browser process cannot be repaired by navigation.
                // GPU/utility process exits are handled by WebView2 itself.
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    queue_main_recovery(&app, true);
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    queue_main_renderer_recovery(&app);
                }
                Ok(())
            }));
            let mut token = 0i64;
            unsafe { core.add_ProcessFailed(&handler, &mut token) }.map_err(|e| e.to_string())
        })();
        if let Err(error) = result {
            eprintln!("WebView2 process failure subscription failed: {error}");
        }
    }) {
        eprintln!("Unable to access WebView2 process failure subscription: {error}");
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn watch_main_renderer_exit(_window: &WebviewWindow) {}

fn sync_open_stations(app: &AppHandle, active_station_id: Option<String>) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let ids = state.open_station_ids();
    let sup = state.supervisor.clone();
    tauri::async_runtime::spawn(async move {
        let _ = sup
            .post_json(
                "/stations/open-windows",
                json!({
                    "openStationIds": ids,
                    "activeStationId": active_station_id,
                }),
            )
            .await;
    });
}

pub fn create_embedded_main_window(app: &AppHandle, initial_url: Option<String>) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("main") {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(existing);
    }

    let state = app.state::<AppState>();
    let embedded_origin = state.embedded_origin.lock().ok().and_then(|g| g.clone());

    let webview_url = match initial_url {
        Some(raw) => WebviewUrl::External(raw.parse().map_err(|e| format!("invalid_url:{e}"))?),
        None => WebviewUrl::App("loading.html".into()),
    };

    let init_script = build_bridge_init_script(SenderKind::Embedded, false);
    let mut builder = WebviewWindowBuilder::new(app, "main", webview_url)
        .title("TX-5DR")
        .inner_size(1200.0, 800.0)
        .min_inner_size(800.0, 560.0)
        .initialization_script(&init_script);

    builder = apply_platform_window_defaults(app, builder, None);
    builder = with_toolbar_traffic_lights(builder);

    let window = builder.build().map_err(|e| format!("window_build_failed:{e}"))?;
    enable_linux_media(&window);
    watch_main_renderer_exit(&window);

    state.register_window(
        "main".to_string(),
        WindowBridgeMeta {
            station_id: "embedded".to_string(),
            kind: SenderKind::Embedded,
            origin: embedded_origin,
            is_plugin_page: false,
            station_label: None,
            station_url: None,
        },
    );
    state.note_station_focused("main");
    attach_station_window_events(app, &window, "embedded".to_string(), SenderKind::Embedded);
    sync_open_stations(app, Some("embedded".to_string()));
    Ok(window)
}

pub async fn navigate_main_to_embedded(app: &AppHandle, origin: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.embedded_origin.lock() {
        *guard = Some(origin.clone());
    }
    if let Ok(mut map) = state.windows.lock() {
        if let Some(meta) = map.get_mut("main") {
            meta.origin = Some(origin.clone());
        }
    }

    let auth_resp = state
        .supervisor
        .post_json("/embedded/auth-url", json!({ "baseUrl": origin }))
        .await?;
    let auth_url = auth_resp
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or(&origin)
        .to_string();

    if let Some(main_win) = app.get_webview_window("main") {
        let parsed: tauri::Url = auth_url.parse().map_err(|e| format!("invalid_url:{e}"))?;
        main_win.navigate(parsed).map_err(|e| format!("navigate_main_failed:{e}"))?;
    }
    Ok(())
}

/// Native renderer-exit events can arrive more than once for one failure;
/// coalesce them and stop automatic recovery if the renderer keeps dying.
fn claim_renderer_recovery(last: &mut Option<std::time::Instant>, now: std::time::Instant) -> bool {
    if last.is_some_and(|previous| now.saturating_duration_since(previous).as_secs() < 60) {
        return false;
    }
    *last = Some(now);
    true
}

pub fn queue_main_renderer_recovery(app: &AppHandle) {
    queue_main_recovery(app, false);
}

fn queue_main_recovery(app: &AppHandle, recreate: bool) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if state.is_quitting.load(Ordering::SeqCst) || app.get_webview_window("main").is_none() {
        return;
    }
    let allowed = state
        .last_renderer_recovery
        .lock()
        .map(|mut last| claim_renderer_recovery(&mut last, std::time::Instant::now()))
        .unwrap_or(false);
    if !allowed {
        eprintln!("Repeated main renderer termination; use the tray to recover the main window");
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = reload_ready_main_after_renderer_exit(&app, recreate).await {
            eprintln!("Main renderer recovery failed: {error}");
        }
    });
}

/// Reloads the main window against the running station. A renderer exit is
/// not a backend failure: never restart the radio server from here.
async fn reload_ready_main_after_renderer_exit(app: &AppHandle, recreate: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.is_quitting.load(Ordering::SeqCst) || app.get_webview_window("main").is_none() {
        return Ok(());
    }
    let info = state.supervisor.get_json("/embedded/status").await?;
    if info.get("status").and_then(Value::as_str) != Some("ready") {
        return Err("embedded_station_not_ready".to_string());
    }
    let origin = info
        .get("webUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "station_origin_unavailable".to_string())?
        .to_string();
    if state.is_quitting.load(Ordering::SeqCst) {
        return Ok(());
    }
    if recreate {
        recreate_embedded_webviews(app).await?;
    }
    navigate_main_to_embedded(app, origin).await
}

// A browser-process failure invalidates every control sharing the embedded
// data directory. Close those controls, wait until their native handles and
// registrations are gone, then create the main window again against the
// existing supervisor.
async fn recreate_embedded_webviews(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let labels: Vec<String> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| {
            label == "main"
                || state
                    .get_window_meta(label)
                    .is_some_and(|meta| meta.kind != SenderKind::Remote)
        })
        .map(|(label, window)| window.destroy().map(|_| label).map_err(|e| e.to_string()))
        .collect::<Result<_, _>>()?;
    for _ in 0..100 {
        if state.is_quitting.load(Ordering::SeqCst) {
            return Err("desktop_shutting_down".into());
        }
        if labels
            .iter()
            .all(|label| app.get_webview_window(label).is_none() && state.get_window_meta(label).is_none())
        {
            create_embedded_main_window(app, None)?;
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    Err("webview_destroy_timeout".into())
}

/// Explicit recovery from the tray / app menu: reuse a healthy station and
/// only start it again when the supervisor reports it unavailable.
pub async fn recover_main_window(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut info = state.supervisor.get_json("/embedded/status").await?;
    if info.get("status").and_then(Value::as_str) != Some("ready") {
        info = state.supervisor.post_json("/embedded/start", json!({})).await?;
    }
    if info.get("status").and_then(Value::as_str) != Some("ready") {
        return Err("embedded_station_not_ready".to_string());
    }
    let origin = info
        .get("webUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "station_origin_unavailable".to_string())?
        .to_string();
    ensure_main_window_visible(app).await?;
    if navigate_main_to_embedded(app, origin.clone()).await.is_ok() {
        return Ok(());
    }
    recreate_embedded_webviews(app).await?;
    navigate_main_to_embedded(app, origin).await
}

pub async fn ensure_main_window_visible(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let state = app.state::<AppState>();
    let info = state.supervisor.get_json("/embedded/status").await.ok();
    let is_ready = info
        .as_ref()
        .and_then(|v| v.get("status"))
        .and_then(Value::as_str)
        == Some("ready");

    if is_ready {
        let web_url = info
            .as_ref()
            .and_then(|v| v.get("webUrl"))
            .and_then(Value::as_str)
            .unwrap_or("http://127.0.0.1:8076")
            .to_string();
        if let Ok(mut guard) = state.embedded_origin.lock() {
            *guard = Some(web_url.clone());
        }
        let auth_resp = state
            .supervisor
            .post_json("/embedded/auth-url", json!({ "baseUrl": web_url }))
            .await
            .ok();
        let target_url = auth_resp
            .as_ref()
            .and_then(|v| v.get("url"))
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or(web_url);
        let _ = create_embedded_main_window(app, Some(target_url))?;
    } else {
        let _ = create_embedded_main_window(app, None)?;
    }
    Ok(())
}

pub fn open_about_window(app: &AppHandle, meta: &WindowBridgeMeta) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("about") {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let origin = resolve_origin(app, meta)?;
    let url = format!("{origin}/about.html");
    let init_script = build_bridge_init_script(meta.kind, false);
    let mut builder = WebviewWindowBuilder::new(
        app,
        "about",
        WebviewUrl::External(url.parse().map_err(|e| format!("invalid_url:{e}"))?),
    )
    .title("About TX-5DR")
    .inner_size(720.0, 760.0)
    .min_inner_size(600.0, 500.0)
    .maximizable(false)
    .initialization_script(&init_script);

    let isolation_id = (meta.kind == SenderKind::Remote).then_some(meta.station_id.as_str());
    builder = apply_platform_window_defaults(app, builder, isolation_id);
    if meta.kind == SenderKind::Remote {
        let origin_guard = origin.clone();
        builder = builder.on_navigation(move |nav_url| match classify_station_navigation(nav_url.as_str(), &origin_guard) {
            NavigationDecision::Allow => true,
            NavigationDecision::External => {
                let _ = open::that(nav_url.as_str());
                false
            }
            NavigationDecision::Deny => false,
        });
    }

    builder = with_toolbar_traffic_lights(builder);
    let window = builder.build().map_err(|e| format!("about_window_failed:{e}"))?;
    enable_linux_media(&window);

    let state = app.state::<AppState>();
    state.register_window("about".to_string(), meta.clone());
    let app_clone = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(s) = app_clone.try_state::<AppState>() {
                s.unregister_window("about");
            }
        }
    });
    Ok(())
}

pub async fn open_logbook_window(app: &AppHandle, meta: &WindowBridgeMeta, query_string: &str) -> Result<(), String> {
    let origin = resolve_origin(app, meta)?;
    let target_url = station_page_url(app, meta, &origin, &format!("/logbook.html?{query_string}")).await;
    let label = next_window_label("logbook");
    let init_script = build_bridge_init_script(meta.kind, false);

    let mut builder = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External(target_url.parse().map_err(|e| format!("invalid_url:{e}"))?),
    )
    .title("TX-5DR Logbook")
    .inner_size(1200.0, 800.0)
    .initialization_script(&init_script);

    let isolation_id = (meta.kind == SenderKind::Remote).then_some(meta.station_id.as_str());
    builder = apply_platform_window_defaults(app, builder, isolation_id);
    if meta.kind == SenderKind::Remote {
        let origin_guard = origin.clone();
        builder = builder.on_navigation(move |nav_url| match classify_station_navigation(nav_url.as_str(), &origin_guard) {
            NavigationDecision::Allow => true,
            NavigationDecision::External => {
                let _ = open::that(nav_url.as_str());
                false
            }
            NavigationDecision::Deny => false,
        });
    }

    builder = with_toolbar_traffic_lights(builder);
    let window = builder.build().map_err(|e| format!("logbook_window_failed:{e}"))?;
    enable_linux_media(&window);

    let state = app.state::<AppState>();
    state.register_window(label.clone(), meta.clone());
    let app_clone = app.clone();
    let label_clone = label.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(s) = app_clone.try_state::<AppState>() {
                s.unregister_window(&label_clone);
            }
        }
    });
    Ok(())
}

pub async fn open_live_map_window(app: &AppHandle, meta: &WindowBridgeMeta, query_string: &str) -> Result<(), String> {
    let origin = resolve_origin(app, meta)?;
    let path = if query_string.is_empty() {
        "/livemap.html".to_string()
    } else {
        format!("/livemap.html?{query_string}")
    };
    let target_url = station_page_url(app, meta, &origin, &path).await;
    let label = next_window_label("livemap");
    let init_script = build_bridge_init_script(meta.kind, false);

    let mut builder = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External(target_url.parse().map_err(|e| format!("invalid_url:{e}"))?),
    )
    .title("TX-5DR Live Map")
    .inner_size(1280.0, 820.0)
    .min_inner_size(640.0, 420.0)
    .initialization_script(&init_script);

    let isolation_id = (meta.kind == SenderKind::Remote).then_some(meta.station_id.as_str());
    builder = apply_platform_window_defaults(app, builder, isolation_id);
    if meta.kind == SenderKind::Remote {
        let origin_guard = origin.clone();
        builder = builder.on_navigation(move |nav_url| match classify_station_navigation(nav_url.as_str(), &origin_guard) {
            NavigationDecision::Allow => true,
            NavigationDecision::External => {
                let _ = open::that(nav_url.as_str());
                false
            }
            NavigationDecision::Deny => false,
        });
    }

    builder = with_toolbar_traffic_lights(builder);
    let window = builder.build().map_err(|e| format!("live_map_window_failed:{e}"))?;
    enable_linux_media(&window);

    let state = app.state::<AppState>();
    state.register_window(label.clone(), meta.clone());
    let app_clone = app.clone();
    let label_clone = label.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(s) = app_clone.try_state::<AppState>() {
                s.unregister_window(&label_clone);
            }
        }
    });
    Ok(())
}

pub async fn open_plugin_page_window(app: &AppHandle, meta: &WindowBridgeMeta, query_string: &str) -> Result<(), String> {
    let origin = resolve_origin(app, meta)?;
    let target_url = station_page_url(app, meta, &origin, &format!("/plugin-page.html?{query_string}")).await;
    let label = next_window_label("plugin-page");
    let init_script = build_bridge_init_script(meta.kind, true);

    let mut builder = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External(target_url.parse().map_err(|e| format!("invalid_url:{e}"))?),
    )
    .title("TX-5DR Plugin")
    .inner_size(1200.0, 800.0)
    .min_inner_size(640.0, 480.0)
    .initialization_script(&init_script);

    let isolation_id = (meta.kind == SenderKind::Remote).then_some(meta.station_id.as_str());
    builder = apply_platform_window_defaults(app, builder, isolation_id);
    builder = with_toolbar_traffic_lights(builder);

    let window = builder.build().map_err(|e| format!("plugin_window_failed:{e}"))?;
    enable_linux_media(&window);

    let mut plugin_meta = meta.clone();
    plugin_meta.is_plugin_page = true;
    let state = app.state::<AppState>();
    state.register_window(label.clone(), plugin_meta);
    let app_clone = app.clone();
    let label_clone = label.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(s) = app_clone.try_state::<AppState>() {
                s.unregister_window(&label_clone);
            }
        }
    });
    Ok(())
}

pub async fn open_spectrum_window(
    app: &AppHandle,
    meta: &WindowBridgeMeta,
    opener_label: String,
) -> Result<(), String> {
    let origin = resolve_origin(app, meta)?;
    let target_url = station_page_url(app, meta, &origin, "/spectrum.html").await;
    let label = next_window_label("spectrum");
    let init_script = build_bridge_init_script(meta.kind, false);

    let mut builder = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External(target_url.parse().map_err(|e| format!("invalid_url:{e}"))?),
    )
    .title("TX-5DR Spectrum")
    .inner_size(1200.0, 500.0)
    .min_inner_size(600.0, 200.0)
    .initialization_script(&init_script);

    let isolation_id = (meta.kind == SenderKind::Remote).then_some(meta.station_id.as_str());
    builder = apply_platform_window_defaults(app, builder, isolation_id);

    let window = builder.build().map_err(|e| format!("spectrum_window_failed:{e}"))?;
    enable_linux_media(&window);

    let state = app.state::<AppState>();
    state.register_window(label.clone(), meta.clone());
    if let Ok(mut openers) = state.spectrum_openers.lock() {
        openers.insert(label.clone(), opener_label);
    }

    let app_clone = app.clone();
    let label_clone = label.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(s) = app_clone.try_state::<AppState>() {
                s.unregister_window(&label_clone);
                let opener = s
                    .spectrum_openers
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&label_clone));
                if let Some(opener_id) = opener {
                    if let Some(opener_win) = app_clone.get_webview_window(&opener_id) {
                        let _ = opener_win.emit("tx5dr:spectrum-window-closed", json!({}));
                    }
                }
            }
        }
    });
    Ok(())
}

pub async fn open_station_manager_window(app: &AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("station-manager") {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let state = app.state::<AppState>();
    let mgr = state.supervisor.get_json("/stations/manager-url").await.ok();
    let origin = mgr
        .as_ref()
        .and_then(|v| v.get("origin"))
        .and_then(Value::as_str)
        .unwrap_or("http://127.0.0.1:8076")
        .to_string();
    let url = mgr
        .as_ref()
        .and_then(|v| v.get("url"))
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| format!("{origin}/station-manager.html"));
    let init_script = build_bridge_init_script(SenderKind::Shell, false);

    let mut builder = WebviewWindowBuilder::new(
        app,
        "station-manager",
        WebviewUrl::External(url.parse().map_err(|e| format!("invalid_url:{e}"))?),
    )
    .title("TX-5DR Stations")
    .inner_size(860.0, 680.0)
    .min_inner_size(640.0, 480.0)
    .initialization_script(&init_script);

    builder = apply_platform_window_defaults(app, builder, None);
    builder = with_toolbar_traffic_lights(builder);
    let window = builder.build().map_err(|e| format!("station_manager_window_failed:{e}"))?;
    enable_linux_media(&window);

    state.register_window(
        "station-manager".to_string(),
        WindowBridgeMeta {
            station_id: "shell".to_string(),
            kind: SenderKind::Shell,
            origin: Some(origin),
            is_plugin_page: false,
            station_label: None,
            station_url: None,
        },
    );

    let app_clone = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(s) = app_clone.try_state::<AppState>() {
                s.unregister_window("station-manager");
                let sup = s.supervisor.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = sup.post_json("/stations/discovery", json!({ "delta": -1 })).await;
                });
            }
        }
    });
    Ok(())
}

pub async fn open_station_by_id(app: &AppHandle, station_id: &str) -> Result<(), String> {
    if station_id == "embedded" {
        return ensure_main_window_visible(app).await;
    }

    let label = format!("remote-{station_id}");
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let state = app.state::<AppState>();
    let resp = state
        .supervisor
        .post_json("/stations/connect", json!({ "stationId": station_id }))
        .await?;

    if resp.get("ok").and_then(Value::as_bool) != Some(true) {
        let _ = open_station_manager_window(app).await;
        return Ok(());
    }

    let origin = resp
        .get("origin")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_remote_gateway_origin".to_string())?
        .to_string();
    let station_label = resp
        .get("profile")
        .and_then(|p| p.get("label"))
        .and_then(Value::as_str)
        .map(String::from);
    let station_url = resp
        .get("profile")
        .and_then(|p| p.get("url"))
        .and_then(Value::as_str)
        .map(String::from);

    let init_script = build_bridge_init_script(SenderKind::Remote, false);
    let title = station_label
        .as_deref()
        .map(|l| format!("TX-5DR - {l}"))
        .unwrap_or_else(|| "TX-5DR Remote Station".to_string());

    let origin_guard = origin.clone();
    let mut builder = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::External(origin.parse().map_err(|e| format!("invalid_url:{e}"))?),
    )
    .title(title)
    .inner_size(1200.0, 800.0)
    .min_inner_size(800.0, 560.0)
    .initialization_script(&init_script)
    .on_navigation(move |nav_url| match classify_station_navigation(nav_url.as_str(), &origin_guard) {
        NavigationDecision::Allow => true,
        NavigationDecision::External => {
            let _ = open::that(nav_url.as_str());
            false
        }
        NavigationDecision::Deny => false,
    });

    builder = apply_platform_window_defaults(app, builder, Some(station_id));
    builder = with_toolbar_traffic_lights(builder);
    let window = builder.build().map_err(|e| format!("remote_window_failed:{e}"))?;
    enable_linux_media(&window);

    state.register_window(
        label.clone(),
        WindowBridgeMeta {
            station_id: station_id.to_string(),
            kind: SenderKind::Remote,
            origin: Some(origin),
            is_plugin_page: false,
            station_label,
            station_url,
        },
    );
    state.note_station_focused(&label);
    attach_station_window_events(app, &window, station_id.to_string(), SenderKind::Remote);
    sync_open_stations(app, Some(station_id.to_string()));
    Ok(())
}

fn attach_station_window_events(
    app: &AppHandle,
    window: &WebviewWindow,
    station_id: String,
    kind: SenderKind,
) {
    let app_clone = app.clone();
    let label = window.label().to_string();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(true) => {
            if let Some(state) = app_clone.try_state::<AppState>() {
                state.note_station_focused(&label);
            }
        }
        // macOS closes even the last window normally; ExitRequested keeps the app alive.
        WindowEvent::CloseRequested { api, .. } if !cfg!(target_os = "macos") => {
            let Some(state) = app_clone.try_state::<AppState>() else {
                return;
            };
            if state.is_quitting.load(Ordering::SeqCst) {
                return;
            }
            // If another station window stays open, only close this window.
            let open_count = state.open_station_ids().len();
            if open_count <= 1 {
                api.prevent_close();
                let app_for_dialog = app_clone.clone();
                let label_for_dialog = label.clone();
                tauri::async_runtime::spawn(async move {
                    handle_close_behavior(&app_for_dialog, &label_for_dialog).await;
                });
            }
        }
        WindowEvent::Destroyed => {
            if label == "main" {
                tauri::async_runtime::spawn(crate::live_activity::send("stop".into()));
            }
            if let Some(state) = app_clone.try_state::<AppState>() {
                state.unregister_window(&label);
                sync_open_stations(&app_clone, None);
                if kind == SenderKind::Remote {
                    let sup = state.supervisor.clone();
                    let sid = station_id.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = sup
                            .post_json("/stations/disconnect", json!({ "stationId": sid }))
                            .await;
                    });
                }
            }
        }
        _ => {}
    });
}

async fn handle_close_behavior(app: &AppHandle, window_label: &str) {
    let state = app.state::<AppState>();
    let behavior = state
        .supervisor
        .get_json("/config/closeBehavior")
        .await
        .ok()
        .and_then(|v| v.get("value").and_then(Value::as_str).map(String::from))
        .unwrap_or_else(|| "ask".to_string());

    if behavior == "tray" {
        if let Some(win) = app.get_webview_window(window_label) {
            let _ = win.destroy();
        }
        return;
    }
    if behavior == "quit" {
        crate::graceful_quit(app, false).await;
        return;
    }

    let title = "TX-5DR";
    let (message, bg_label, quit_label, cancel_label) = match AppLanguage::from_locale(&state.locale) {
        AppLanguage::Zh => (
            "关闭主窗口时，是否隐藏到后台继续运行电台服务？",
            "隐藏到后台",
            "完全退出",
            "取消",
        ),
        AppLanguage::Ja => (
            "メインウインドウを閉じても、TX-5DR をバックグラウンドで実行し続けますか？",
            "バックグラウンドで実行",
            "完全に終了",
            "キャンセル",
        ),
        AppLanguage::En => (
            "Keep TX-5DR running in the background when closing the main window?",
            "Run in Background",
            "Quit Completely",
            "Cancel",
        ),
    };

    let app_for_dialog = app.clone();
    let bg_str = bg_label.to_string();
    let quit_str = quit_label.to_string();
    let cancel_str = cancel_label.to_string();
    let result = tokio::task::spawn_blocking(move || {
        app_for_dialog
            .dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                bg_str,
                quit_str,
                cancel_str,
            ))
            .blocking_show_with_result()
    })
    .await
    .unwrap_or(MessageDialogResult::Cancel);

    match result {
        MessageDialogResult::Yes => {
            if let Some(win) = app.get_webview_window(window_label) {
                let _ = win.destroy();
            }
        }
        MessageDialogResult::No => {
            crate::graceful_quit(app, false).await;
        }
        MessageDialogResult::Custom(label) if label == bg_label => {
            if let Some(win) = app.get_webview_window(window_label) {
                let _ = win.destroy();
            }
        }
        MessageDialogResult::Custom(label) if label == quit_label => {
            crate::graceful_quit(app, false).await;
        }
        _ => {
            // Cancel: keep the window open.
        }
    }
}

fn resolve_origin(app: &AppHandle, meta: &WindowBridgeMeta) -> Result<String, String> {
    if let Some(origin) = meta.origin.clone() {
        return Ok(origin);
    }
    let state = app.state::<AppState>();
    state
        .embedded_origin
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "station_origin_unavailable".to_string())
}

async fn station_page_url(app: &AppHandle, meta: &WindowBridgeMeta, origin: &str, path: &str) -> String {
    let raw = format!("{origin}{path}");
    if meta.kind == SenderKind::Embedded {
        let state = app.state::<AppState>();
        if let Ok(resp) = state
            .supervisor
            .post_json("/embedded/auth-url", json!({ "baseUrl": raw }))
            .await
        {
            if let Some(url) = resp.get("url").and_then(Value::as_str) {
                return url.to_string();
            }
        }
    }
    raw
}

#[cfg(test)]
mod renderer_recovery_tests {
    use super::claim_renderer_recovery;
    use std::time::{Duration, Instant};

    #[test]
    fn duplicate_native_events_are_coalesced() {
        let now = Instant::now();
        let mut last = None;
        assert!(claim_renderer_recovery(&mut last, now));
        assert!(!claim_renderer_recovery(&mut last, now + Duration::from_secs(1)));
        assert!(!claim_renderer_recovery(&mut last, now + Duration::from_secs(59)));
        assert!(claim_renderer_recovery(&mut last, now + Duration::from_secs(60)));
    }
}
