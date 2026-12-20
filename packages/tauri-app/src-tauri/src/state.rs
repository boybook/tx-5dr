use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::Value;

use crate::bridge_policy::WindowBridgeMeta;
use crate::power::PowerAssertion;
use crate::supervisor::SupervisorHandle;

pub struct AppState {
    pub supervisor: Arc<SupervisorHandle>,
    #[allow(dead_code)]
    pub locale: String,
    pub windows: Mutex<HashMap<String, WindowBridgeMeta>>,
    pub spectrum_openers: Mutex<HashMap<String, String>>,
    pub last_focused_station_window: Mutex<Option<String>>,
    pub embedded_origin: Mutex<Option<String>>,
    /// App-wide page zoom factor (macOS/Linux; Windows uses WebView2 native zoom).
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    pub page_zoom: Mutex<f64>,
    pub is_quitting: AtomicBool,
    pub last_renderer_recovery: Mutex<Option<Instant>>,
    pub registered_shortcuts: Mutex<HashMap<String, String>>,
    pub downloaded_update_bytes: Mutex<Option<DownloadedUpdate>>,
    pub _power: PowerAssertion,
}

#[derive(Debug, Clone)]
pub struct DownloadedUpdate {
    pub identity: String,
    pub payload: Value,
    pub bytes: Option<Vec<u8>>,
}

impl AppState {
    pub fn new(supervisor: Arc<SupervisorHandle>, locale: String) -> Self {
        Self {
            supervisor,
            locale,
            windows: Mutex::new(HashMap::new()),
            spectrum_openers: Mutex::new(HashMap::new()),
            last_focused_station_window: Mutex::new(None),
            embedded_origin: Mutex::new(None),
            page_zoom: Mutex::new(1.0),
            is_quitting: AtomicBool::new(false),
            last_renderer_recovery: Mutex::new(None),
            registered_shortcuts: Mutex::new(HashMap::new()),
            downloaded_update_bytes: Mutex::new(None),
            _power: PowerAssertion::start(),
        }
    }

    pub fn register_window(&self, label: String, meta: WindowBridgeMeta) {
        if let Ok(mut map) = self.windows.lock() {
            map.insert(label, meta);
        }
    }

    pub fn unregister_window(&self, label: &str) -> Option<WindowBridgeMeta> {
        let removed = self.windows.lock().ok().and_then(|mut map| map.remove(label));
        if let Ok(mut focused) = self.last_focused_station_window.lock() {
            if focused.as_deref() == Some(label) {
                *focused = None;
            }
        }
        removed
    }

    pub fn get_window_meta(&self, label: &str) -> Option<WindowBridgeMeta> {
        self.windows.lock().ok().and_then(|map| map.get(label).cloned())
    }

    pub fn open_station_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .windows
            .lock()
            .map(|map| {
                map.values()
                    .filter(|m| m.kind != crate::bridge_policy::SenderKind::Shell && !m.is_plugin_page)
                    .map(|m| m.station_id.clone())
                    .collect()
            })
            .unwrap_or_default();
        ids.sort();
        ids.dedup();
        ids
    }

    pub fn note_station_focused(&self, label: &str) {
        if let Ok(mut focused) = self.last_focused_station_window.lock() {
            *focused = Some(label.to_string());
        }
    }

    pub fn shortcut_target_window(&self) -> Option<String> {
        if let Ok(focused) = self.last_focused_station_window.lock() {
            if let Some(label) = focused.clone() {
                return Some(label);
            }
        }
        self.windows.lock().ok().and_then(|map| {
            map.iter()
                .find(|(_, m)| m.kind != crate::bridge_policy::SenderKind::Shell && !m.is_plugin_page)
                .map(|(label, _)| label.clone())
        })
    }
}
