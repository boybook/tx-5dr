//! App-wide page zoom for the desktop windows (View → Zoom In / Zoom Out / Actual Size).
//!
//! macOS drives zoom from the application menu and Linux from a keyboard-only
//! listener in the bridge shim; both land in [`change_zoom`], which applies one
//! zoom factor to every window and persists it through the supervisor. Windows
//! uses WebView2's native zoom (`zoom_hotkeys_enabled`) and never calls into here.
//! The bridge shim asks for [`refresh_window`] when an iframe starts rendering,
//! working around WebKit's layout of subframes that loaded while hidden.
//!
//! Tauri's own `zoom_hotkeys_enabled` polyfill on macOS/Linux is deliberately not
//! used: it also zooms on Ctrl+wheel, which is how a trackpad pinch arrives, so it
//! would fight the globe and waterfall pinch gestures.
#![cfg_attr(target_os = "windows", allow(dead_code))]

#[cfg(not(target_os = "windows"))]
use serde_json::json;
#[cfg(not(target_os = "windows"))]
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(not(target_os = "windows"))]
use crate::state::AppState;

/// Supervisor config key holding the persisted zoom factor.
#[cfg(not(target_os = "windows"))]
const CONFIG_KEY: &str = "pageZoom";

/// Zoom steps, matching the Chromium presets users knew from the Electron build.
const ZOOM_LEVELS: &[f64] = &[0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0];
const EPSILON: f64 = 0.001;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZoomAction {
    In,
    Out,
    Reset,
    /// Re-apply the current factor to the sender's window (see [`refresh_window`]).
    Refresh,
}

impl ZoomAction {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "in" => Some(Self::In),
            "out" => Some(Self::Out),
            "reset" => Some(Self::Reset),
            "refresh" => Some(Self::Refresh),
            _ => None,
        }
    }
}

/// Clamps a stored or requested factor into the supported range; garbage becomes 1.0.
pub fn sanitize_zoom(value: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        return 1.0;
    }
    value.clamp(ZOOM_LEVELS[0], ZOOM_LEVELS[ZOOM_LEVELS.len() - 1])
}

/// The factor after applying `action` to `current`, snapping to the next preset step.
pub fn next_zoom(current: f64, action: ZoomAction) -> f64 {
    let current = sanitize_zoom(current);
    match action {
        ZoomAction::Reset => 1.0,
        ZoomAction::Refresh => current,
        ZoomAction::In => ZOOM_LEVELS
            .iter()
            .copied()
            .find(|level| *level > current + EPSILON)
            .unwrap_or(current),
        ZoomAction::Out => ZOOM_LEVELS
            .iter()
            .rev()
            .copied()
            .find(|level| *level < current - EPSILON)
            .unwrap_or(current),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn current_zoom(app: &AppHandle) -> f64 {
    app.try_state::<AppState>()
        .and_then(|state| state.page_zoom.lock().ok().map(|z| *z))
        .unwrap_or(1.0)
}

/// Applies the app-wide zoom factor to one window and tells its bridge shim about it.
#[cfg(not(target_os = "windows"))]
pub fn apply_to_window(window: &WebviewWindow, factor: f64) {
    let _ = window.set_zoom(factor);
    sync_factor_to_page(window, factor);
}

/// Lets `electronAPI.window.getZoomFactor()` report the real factor (used for the
/// macOS traffic-light inset). Page loads reset page JS, so this runs again on each.
#[cfg(not(target_os = "windows"))]
pub fn sync_factor_to_page(window: &WebviewWindow, factor: f64) {
    let _ = window.eval(format!(
        "window.__TX5DR_SET_PAGE_ZOOM__ && window.__TX5DR_SET_PAGE_ZOOM__({factor});"
    ));
}

/// Offset used to step a window off its zoom factor and back.
#[cfg(not(target_os = "windows"))]
const REFRESH_NUDGE: f64 = 0.001;

/// Re-applies the current zoom factor to one window.
///
/// WebKit gives a subframe whose document loaded while the frame was not
/// rendered (display:none) a layout at 1/zoom of its box. Setting the same
/// factor again is a no-op, so the window is stepped off the factor and back,
/// which re-propagates the zoom to every subframe. The bridge shim asks for this
/// when an iframe starts rendering; at 1.0 there is nothing to correct.
#[cfg(not(target_os = "windows"))]
pub fn refresh_window(app: &AppHandle, window: &WebviewWindow) {
    let factor = current_zoom(app);
    if (factor - 1.0).abs() < EPSILON {
        return;
    }
    let _ = window.set_zoom(factor - REFRESH_NUDGE);
    let _ = window.set_zoom(factor);
}

#[cfg(not(target_os = "windows"))]
fn set_zoom_everywhere(app: &AppHandle, factor: f64) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut z) = state.page_zoom.lock() {
            *z = factor;
        }
    }
    for (_, window) in app.webview_windows() {
        apply_to_window(&window, factor);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn change_zoom(app: &AppHandle, action: ZoomAction) {
    let current = current_zoom(app);
    let next = next_zoom(current, action);
    if (next - current).abs() < EPSILON {
        return;
    }
    set_zoom_everywhere(app, next);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(state) = app_handle.try_state::<AppState>() {
            let _ = state
                .supervisor
                .put_json(&format!("/config/{CONFIG_KEY}"), json!({ "value": next }))
                .await;
        }
    });
}

/// Restores the persisted zoom factor at startup.
#[cfg(not(target_os = "windows"))]
pub async fn restore_persisted_zoom(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let Ok(resp) = state.supervisor.get_json(&format!("/config/{CONFIG_KEY}")).await else {
        return;
    };
    if let Some(value) = resp.get("value").and_then(serde_json::Value::as_f64) {
        let factor = sanitize_zoom(value);
        if (factor - current_zoom(app)).abs() >= EPSILON {
            set_zoom_everywhere(app, factor);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_through_presets() {
        assert_eq!(next_zoom(1.0, ZoomAction::In), 1.1);
        assert_eq!(next_zoom(1.1, ZoomAction::In), 1.25);
        assert_eq!(next_zoom(1.0, ZoomAction::Out), 0.9);
        assert_eq!(next_zoom(0.9, ZoomAction::Out), 0.8);
        assert_eq!(next_zoom(1.75, ZoomAction::Reset), 1.0);
        assert_eq!(next_zoom(1.25, ZoomAction::Refresh), 1.25);
    }

    #[test]
    fn snaps_off_preset_values_to_the_next_step() {
        assert_eq!(next_zoom(1.05, ZoomAction::In), 1.1);
        assert_eq!(next_zoom(1.05, ZoomAction::Out), 1.0);
    }

    #[test]
    fn stops_at_the_ends() {
        assert_eq!(next_zoom(3.0, ZoomAction::In), 3.0);
        assert_eq!(next_zoom(0.5, ZoomAction::Out), 0.5);
    }

    #[test]
    fn sanitizes_bad_values() {
        assert_eq!(sanitize_zoom(f64::NAN), 1.0);
        assert_eq!(sanitize_zoom(-2.0), 1.0);
        assert_eq!(sanitize_zoom(10.0), 3.0);
        assert_eq!(sanitize_zoom(0.1), 0.5);
    }

    #[test]
    fn parses_actions() {
        assert_eq!(ZoomAction::parse("in"), Some(ZoomAction::In));
        assert_eq!(ZoomAction::parse("out"), Some(ZoomAction::Out));
        assert_eq!(ZoomAction::parse("reset"), Some(ZoomAction::Reset));
        assert_eq!(ZoomAction::parse("refresh"), Some(ZoomAction::Refresh));
        assert_eq!(ZoomAction::parse("bogus"), None);
    }
}
