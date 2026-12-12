use serde::{Deserialize, Serialize};
use url::Url;

pub const DESKTOP_BRIDGE_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Capability {
    Windows,
    ExternalLinks,
    SaveFile,
    SelectPath,
    OpenAppDirectory,
    AppInfo,
    AppLifecycle,
    CloseBehavior,
    Shortcuts,
    ShortcutSettings,
    DesktopUpdates,
    DesktopHttps,
    DesktopRemoteAccess,
    StartupLogs,
    Stations,
    StationManagement,
}

impl Capability {
    pub fn as_str(&self) -> &'static str {
        match self {
            Capability::Windows => "windows",
            Capability::ExternalLinks => "externalLinks",
            Capability::SaveFile => "saveFile",
            Capability::SelectPath => "selectPath",
            Capability::OpenAppDirectory => "openAppDirectory",
            Capability::AppInfo => "appInfo",
            Capability::AppLifecycle => "appLifecycle",
            Capability::CloseBehavior => "closeBehavior",
            Capability::Shortcuts => "shortcuts",
            Capability::ShortcutSettings => "shortcutSettings",
            Capability::DesktopUpdates => "desktopUpdates",
            Capability::DesktopHttps => "desktopHttps",
            Capability::DesktopRemoteAccess => "desktopRemoteAccess",
            Capability::StartupLogs => "startupLogs",
            Capability::Stations => "stations",
            Capability::StationManagement => "stationManagement",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SenderKind {
    Shell,
    Embedded,
    Remote,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowBridgeMeta {
    pub station_id: String,
    pub kind: SenderKind,
    pub origin: Option<String>,
    pub is_plugin_page: bool,
    pub station_label: Option<String>,
    pub station_url: Option<String>,
}

const SHELL_CAPABILITIES: &[Capability] = &[
    Capability::AppInfo,
    Capability::StartupLogs,
    Capability::Stations,
    Capability::StationManagement,
    Capability::ExternalLinks,
];

const EMBEDDED_CAPABILITIES: &[Capability] = &[
    Capability::Windows,
    Capability::ExternalLinks,
    Capability::SaveFile,
    Capability::SelectPath,
    Capability::OpenAppDirectory,
    Capability::AppInfo,
    Capability::AppLifecycle,
    Capability::CloseBehavior,
    Capability::Shortcuts,
    Capability::ShortcutSettings,
    Capability::DesktopUpdates,
    Capability::DesktopHttps,
    Capability::DesktopRemoteAccess,
    Capability::Stations,
];

const REMOTE_CAPABILITIES: &[Capability] = &[
    Capability::Windows,
    Capability::ExternalLinks,
    Capability::SaveFile,
    Capability::AppInfo,
    Capability::CloseBehavior,
    Capability::Shortcuts,
    Capability::Stations,
];

const PLUGIN_PAGE_DENIED: &[Capability] = &[
    Capability::AppLifecycle,
    Capability::OpenAppDirectory,
    Capability::ShortcutSettings,
    Capability::DesktopUpdates,
    Capability::DesktopHttps,
    Capability::DesktopRemoteAccess,
    Capability::Stations,
    Capability::StationManagement,
];

pub fn capabilities_for(kind: SenderKind, is_plugin_page: bool) -> Vec<Capability> {
    let base = match kind {
        SenderKind::Shell => SHELL_CAPABILITIES,
        SenderKind::Embedded => EMBEDDED_CAPABILITIES,
        SenderKind::Remote => REMOTE_CAPABILITIES,
    };
    base.iter()
        .copied()
        .filter(|cap| !(is_plugin_page && PLUGIN_PAGE_DENIED.contains(cap)))
        .collect()
}

pub fn is_shell_page_url(raw_url: &str) -> bool {
    let Ok(url) = Url::parse(raw_url) else {
        return false;
    };
    if url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost") {
        return true;
    }
    if (url.scheme() == "http" || url.scheme() == "https")
        && matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
        && (url.path().ends_with("/station-manager.html") || url.path().ends_with("/loading.html"))
    {
        return true;
    }
    false
}

pub fn authorize(
    meta: &WindowBridgeMeta,
    current_url: &str,
    required: Capability,
) -> Result<(), String> {
    let parsed_url = Url::parse(current_url).map_err(|_| "bridge_call_denied:invalid_url".to_string())?;

    // Shell pages (loading.html / station-manager.html) get shell capabilities only.
    if is_shell_page_url(current_url) {
        if SHELL_CAPABILITIES.contains(&required) {
            return Ok(());
        }
        return Err("bridge_call_denied:capability_denied".to_string());
    }

    if meta.kind == SenderKind::Shell {
        return Err("bridge_call_denied:untrusted_sender".to_string());
    }

    // Verify station origin matches the bound window origin.
    if parsed_url.scheme() != "http" && parsed_url.scheme() != "https" {
        return Err("bridge_call_denied:untrusted_sender".to_string());
    }
    let Some(bound_origin) = meta.origin.as_deref() else {
        return Err("bridge_call_denied:untrusted_sender".to_string());
    };
    let bound = Url::parse(bound_origin).map_err(|_| "bridge_call_denied:untrusted_sender".to_string())?;
    if parsed_url.origin() != bound.origin() {
        return Err("bridge_call_denied:untrusted_sender".to_string());
    }

    let is_plugin_page = meta.is_plugin_page || parsed_url.path().ends_with("/plugin-page.html");
    let allowed = capabilities_for(meta.kind, is_plugin_page);
    if allowed.contains(&required) {
        Ok(())
    } else {
        Err("bridge_call_denied:capability_denied".to_string())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationDecision {
    Allow,
    External,
    Deny,
}

/// Decides a navigation in a remote-station window. The webview asks for every frame
/// (WKWebView and WebKitGTK do not say which), so this also sees the frames inside the
/// page: `about:srcdoc` and `about:blank` load nothing from the network and stay in
/// place, which lets the sandboxed frame of a station description render.
pub fn classify_station_navigation(target_url: &str, station_origin: &str) -> NavigationDecision {
    let Ok(target) = Url::parse(target_url) else {
        return NavigationDecision::Deny;
    };
    if target.scheme() == "about" && matches!(target.path(), "srcdoc" | "blank") {
        return NavigationDecision::Allow;
    }
    let Ok(origin) = Url::parse(station_origin) else {
        return NavigationDecision::Deny;
    };
    if target.origin() == origin.origin() {
        return NavigationDecision::Allow;
    }
    if target.scheme() == "http" || target.scheme() == "https" {
        return NavigationDecision::External;
    }
    NavigationDecision::Deny
}

#[cfg(test)]
mod tests {
    use super::*;

    fn embedded_meta() -> WindowBridgeMeta {
        WindowBridgeMeta {
            station_id: "embedded".to_string(),
            kind: SenderKind::Embedded,
            origin: Some("http://127.0.0.1:8076".to_string()),
            is_plugin_page: false,
            station_label: None,
            station_url: None,
        }
    }

    fn remote_meta() -> WindowBridgeMeta {
        WindowBridgeMeta {
            station_id: "remote-12345678".to_string(),
            kind: SenderKind::Remote,
            origin: Some("http://127.0.0.1:18100".to_string()),
            is_plugin_page: false,
            station_label: Some("Remote Shack".to_string()),
            station_url: Some("https://192.168.1.50:8443".to_string()),
        }
    }

    #[test]
    fn embedded_allows_updates_and_https_but_denies_station_management() {
        let meta = embedded_meta();
        assert!(authorize(&meta, "http://127.0.0.1:8076/", Capability::DesktopUpdates).is_ok());
        assert!(authorize(&meta, "http://127.0.0.1:8076/", Capability::DesktopHttps).is_ok());
        assert!(authorize(&meta, "http://127.0.0.1:8076/", Capability::StationManagement).is_err());
    }

    #[test]
    fn remote_denies_local_privileges() {
        let meta = remote_meta();
        assert!(authorize(&meta, "http://127.0.0.1:18100/", Capability::Windows).is_ok());
        assert!(authorize(&meta, "http://127.0.0.1:18100/", Capability::Shortcuts).is_ok());
        assert!(authorize(&meta, "http://127.0.0.1:18100/", Capability::ShortcutSettings).is_err());
        assert!(authorize(&meta, "http://127.0.0.1:18100/", Capability::DesktopUpdates).is_err());
        assert!(authorize(&meta, "http://127.0.0.1:18100/", Capability::OpenAppDirectory).is_err());
        assert!(authorize(&meta, "http://127.0.0.1:18100/", Capability::DesktopHttps).is_err());
    }

    #[test]
    fn plugin_page_gets_reduced_capabilities() {
        let meta = embedded_meta();
        assert!(authorize(&meta, "http://127.0.0.1:8076/plugin-page.html?pluginName=a&pageId=b", Capability::SaveFile).is_ok());
        assert!(authorize(&meta, "http://127.0.0.1:8076/plugin-page.html?pluginName=a&pageId=b", Capability::AppLifecycle).is_err());
        assert!(authorize(&meta, "http://127.0.0.1:8076/plugin-page.html?pluginName=a&pageId=b", Capability::OpenAppDirectory).is_err());
    }

    #[test]
    fn foreign_origin_is_rejected() {
        let meta = embedded_meta();
        assert!(authorize(&meta, "https://evil.example/", Capability::AppInfo).is_err());
    }

    #[test]
    fn navigation_classification_matches_contract() {
        assert_eq!(
            classify_station_navigation("http://127.0.0.1:18100/logbook.html", "http://127.0.0.1:18100"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_station_navigation("https://tx5dr.com", "http://127.0.0.1:18100"),
            NavigationDecision::External
        );
        assert_eq!(
            classify_station_navigation("file:///etc/passwd", "http://127.0.0.1:18100"),
            NavigationDecision::Deny
        );
        assert_eq!(
            classify_station_navigation("about:srcdoc", "http://127.0.0.1:18100"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_station_navigation("about:blank", "http://127.0.0.1:18100"),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_station_navigation("about:config", "http://127.0.0.1:18100"),
            NavigationDecision::Deny
        );
    }
}
