use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    phase: String,
    tx: bool,
    call: String,
    message: String,
    frequency: String,
    label: String,
    deadline: u64,
    decoded: Option<String>,
}

impl Snapshot {
    pub fn encode(&self) -> Result<String, String> {
        if !matches!(
            self.phase.as_str(),
            "cq" | "listen"
                | "call"
                | "wait"
                | "report"
                | "closing"
                | "reply"
                | "logged"
                | "failed"
                | "unknown"
        ) || self.call.len() > 32
            || self.message.len() > 128
            || self
                .decoded
                .as_ref()
                .is_some_and(|s| s.len() > 96 || s.chars().any(char::is_control))
            || self.frequency.len() > 32
            || self.label.len() > 24
            || [&self.call, &self.message, &self.frequency, &self.label]
                .iter()
                .any(|s| s.chars().any(char::is_control))
            || self.deadline > 10_000_000_000_000
        {
            return Err("invalid_activity".into());
        }
        serde_json::to_string(self).map_err(|_| "invalid_activity".into())
    }
}

#[cfg(target_os = "macos")]
pub async fn send(input: String) -> Result<i32, String> {
    use libloading::Library;
    use std::sync::OnceLock;
    static BRIDGE: OnceLock<Option<Library>> = OnceLock::new();
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    type Sender = tokio::sync::oneshot::Sender<i32>;
    extern "C" fn complete(token: usize, value: i32) {
        // Bridge.swift calls back exactly once, even for unsupported platforms.
        let sender = unsafe { Box::from_raw(token as *mut Sender) };
        let _ = sender.send(value);
    }
    // Keep ordering even when the invoking webview closes while an update is in flight.
    let guard = tokio::time::timeout(std::time::Duration::from_secs(5), LOCK.lock())
        .await
        .map_err(|_| "activity_busy".to_string())?;
    let task = tauri::async_runtime::spawn(async move {
        let _guard = guard;
        let library = BRIDGE.get_or_init(|| {
            let exe = std::env::current_exe().ok()?;
            let contents = exe.parent()?.parent()?;
            if !contents.ends_with("Contents")
                || !contents.join("PlugIns/RadioWidget.appex").is_dir()
            {
                return None;
            }
            // Fixed sibling in the signed app bundle. Keep Swift loaded for ActivityKit tasks.
            unsafe { Library::new(contents.join("Frameworks/libFT8.dylib")).ok() }
        });
        let Some(lib) = library else { return Ok(0) };
        let value = std::ffi::CString::new(input).map_err(|_| "invalid_activity")?;
        let (sender, receiver) = tokio::sync::oneshot::channel::<i32>();
        unsafe {
            let invoke = lib.get::<unsafe extern "C" fn(*const std::ffi::c_char, usize, extern "C" fn(usize,i32))>(b"tx5dr_live_activity_async\0")
                .map_err(|_| "missing_activity_bridge".to_string())?;
            invoke(
                value.as_ptr(),
                Box::into_raw(Box::new(sender)) as usize,
                complete,
            );
        }
        receiver
            .await
            .map_err(|_| "activity_callback_failed".to_string())
    });
    tokio::time::timeout(std::time::Duration::from_secs(5), task)
        .await
        .map_err(|_| "activity_timeout".to_string())?
        .map_err(|e| e.to_string())?
}
#[cfg(not(target_os = "macos"))]
pub async fn send(_: String) -> Result<i32, String> {
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::Snapshot;
    #[test]
    fn accepts_shared_frames() {
        let frames: Vec<Snapshot> =
            serde_json::from_str(include_str!("../../macos/tests/frames.json")).unwrap();
        assert_eq!(frames.len(), 10);
        for frame in frames {
            assert!(frame.encode().is_ok());
        }
    }
    #[test]
    fn validates_activity_input_before_calling_swift() {
        let mut input = Snapshot {
            phase: "reply".into(),
            tx: false,
            call: "JA1XYZ".into(),
            message: "BG5ABC JA1XYZ PM95".into(),
            frequency: "14.074 MHz".into(),
            label: "RX".into(),
            deadline: 0,
            decoded: None,
        };
        assert!(input.encode().is_ok());
        input.message.push('\n');
        assert!(input.encode().is_err());
        input.message = "x".repeat(129);
        assert!(input.encode().is_err());
        input.message.clear();
        input.phase = "invalid".into();
        assert!(input.encode().is_err());
    }
}
