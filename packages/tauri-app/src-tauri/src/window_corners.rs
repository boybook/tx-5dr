//! Reports each window's native corner radius to its page, so overlays drawn
//! along the window edge (the transmit frame) follow the window's own corners.
//!
//! The radius differs between macOS releases and between window styles (macOS 14
//! and 15 use 10pt; macOS 26 grows it for toolbar windows; macOS 27.3 draws our
//! overlay-titlebar windows at 16pt), so it is read from the window rather than
//! from a table. A full-screen window has square corners and reports 0.

use std::collections::HashMap;
use std::sync::Mutex;

use objc2::runtime::AnyObject;
use objc2::{msg_send, sel};
use objc2_foundation::NSProcessInfo;
use tauri::WebviewWindow;

/// `NSWindowStyleMaskFullScreen`.
const STYLE_MASK_FULL_SCREEN: usize = 1 << 14;

/// Last radius pushed to each window's page, so live resizing does not re-run
/// page script on every frame.
static PUSHED: Mutex<Option<HashMap<String, f64>>> = Mutex::new(None);

/// Radius to use when AppKit does not expose one: 10pt through macOS 15 (Big
/// Sur's look), 16pt from macOS 26 on (titlebar windows without a toolbar).
fn fallback_radius(major_version: isize) -> f64 {
    if major_version >= 26 {
        16.0
    } else {
        10.0
    }
}

/// Reads the corner radius, in points, AppKit draws this window with.
/// Must run on the main thread.
fn read_radius(window: &WebviewWindow) -> Option<f64> {
    let ptr = window.ns_window().ok()? as *mut AnyObject;
    // SAFETY: tauri hands out the live NSWindow pointer for this window, and
    // this runs on the main thread, where AppKit objects may be messaged.
    let ns_window = unsafe { ptr.as_ref() }?;
    let style_mask: usize = unsafe { msg_send![ns_window, styleMask] };
    if style_mask & STYLE_MASK_FULL_SCREEN != 0 {
        return Some(0.0);
    }
    let responds: bool = unsafe { msg_send![ns_window, respondsToSelector: sel!(_cornerRadius)] };
    if responds {
        // Private, but stable since macOS 11 and what NSThemeFrame draws with.
        let radius: f64 = unsafe { msg_send![ns_window, _cornerRadius] };
        if radius.is_finite() && (0.0..64.0).contains(&radius) {
            return Some(radius);
        }
    }
    let major = NSProcessInfo::processInfo()
        .operatingSystemVersion()
        .majorVersion;
    Some(fallback_radius(major))
}

/// Pushes the window's corner radius to its page. `force` re-sends an unchanged
/// value, which a page load needs because it resets page script.
pub fn push(window: &WebviewWindow, force: bool) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(radius) = read_radius(&target) else {
            return;
        };
        if let Ok(mut pushed) = PUSHED.lock() {
            let pushed = pushed.get_or_insert_with(HashMap::new);
            let previous = pushed.insert(target.label().to_string(), radius);
            if !force && previous == Some(radius) {
                return;
            }
        }
        let _ = target.eval(format!(
            "window.__TX5DR_SET_WINDOW_CORNER_RADIUS__ && window.__TX5DR_SET_WINDOW_CORNER_RADIUS__({radius});"
        ));
    });
}

/// Drops the remembered radius of a closed window.
pub fn forget(label: &str) {
    if let Ok(mut pushed) = PUSHED.lock() {
        if let Some(pushed) = pushed.as_mut() {
            pushed.remove(label);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fallback_radius;

    #[test]
    fn falls_back_to_the_release_radius() {
        assert_eq!(fallback_radius(14), 10.0);
        assert_eq!(fallback_radius(15), 10.0);
        assert_eq!(fallback_radius(26), 16.0);
        assert_eq!(fallback_radius(27), 16.0);
    }
}
