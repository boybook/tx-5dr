use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Deserialize)]
struct SupervisorHandshake {
    #[serde(rename = "type")]
    kind: String,
    port: u16,
    token: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupervisorEvent {
    pub event_type: String,
    pub payload: Value,
}

pub struct SupervisorHandle {
    pub port: u16,
    pub token: String,
    pub is_packaged: bool,
    client: Client,
    child: Mutex<Option<Child>>,
}

fn current_triplet() -> String {
    let os = if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    };
    format!("{os}-{arch}")
}

#[cfg(target_os = "windows")]
fn normalize_resource_dir(dir: PathBuf) -> PathBuf {
    let raw = dir.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        if !stripped.starts_with("UNC\\") {
            return PathBuf::from(stripped);
        }
    }
    dir
}

#[cfg(not(target_os = "windows"))]
fn normalize_resource_dir(dir: PathBuf) -> PathBuf {
    dir
}

fn resolve_runtime_paths(resource_dir: Option<PathBuf>) -> (bool, PathBuf, PathBuf, PathBuf, PathBuf) {
    // In debug builds (`tauri dev` / `yarn dev:app`) or when attached to an external
    // dev server, always use the workspace source/dist layout rather than bundled
    // resources that may exist in `target/debug`.
    let allow_packaged = !cfg!(debug_assertions)
        && std::env::var_os("TX5DR_SERVER_READY_FILE").is_none()
        && std::env::var("TX5DR_DEV_EXTERNAL_SERVER").as_deref() != Ok("1");

    // Packaged layout: <resource_dir>/app/packages/desktop-supervisor/dist/index.js
    // and <resource_dir>/bin/<triplet>/node(.exe)
    if allow_packaged {
        if let Some(res_dir) = resource_dir.map(normalize_resource_dir) {
            let candidate_entry = res_dir
                .join("app")
                .join("packages")
                .join("desktop-supervisor")
                .join("dist")
                .join("index.js");
            let node_exe = if cfg!(target_os = "windows") {
                "node.exe"
            } else {
                "node"
            };
            let candidate_node = res_dir.join("bin").join(current_triplet()).join(node_exe);
            if candidate_entry.exists() && candidate_node.exists() {
                return (true, res_dir.clone(), res_dir.join("app"), candidate_node, candidate_entry);
            }
        }
    }

    // Development layout relative to Cargo manifest / repo root.
    let project_root = std::env::var_os("TX5DR_PROJECT_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .and_then(Path::parent)
                .and_then(Path::parent)
                .map(Path::to_path_buf)
                .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
        });

    let resources_root = project_root.join("resources");
    let entry = project_root
        .join("packages")
        .join("desktop-supervisor")
        .join("dist")
        .join("index.js");
    let node_bin = std::env::var_os("TX5DR_DEV_NODE_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("node"));

    (false, resources_root, project_root, node_bin, entry)
}

impl SupervisorHandle {
    pub fn spawn(resource_dir: Option<PathBuf>, locale: &str) -> Result<Self, String> {
        let (is_packaged, resources_root, project_root, node_bin, entry_path) =
            resolve_runtime_paths(resource_dir);

        if !entry_path.exists() {
            return Err(format!(
                "Desktop supervisor entrypoint not found: {}. Run yarn workspace @tx5dr/desktop-supervisor build first.",
                entry_path.display()
            ));
        }

        let mut cmd = Command::new(&node_bin);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd.arg(&entry_path)
            .env("TX5DR_PACKAGED", if is_packaged { "1" } else { "0" })
            .env("APP_RESOURCES", &resources_root)
            .env("TX5DR_PROJECT_ROOT", &project_root)
            .env("TX5DR_SUPERVISOR_PARENT_PID", std::process::id().to_string())
            .env("TX5DR_LOCALE", locale)
            .env("TX5DR_BUNDLE_TYPE", bundle_type_name())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        if is_packaged {
            cmd.env(
                "NODE_PATH",
                resources_root.join("app").join("node_modules"),
            );
            cmd.env("NODE_ENV", "production");
        } else if std::env::var_os("TX5DR_SERVER_READY_FILE").is_some() {
            cmd.env("TX5DR_DEV_EXTERNAL_SERVER", "1");
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn desktop supervisor ({}): {e}", node_bin.display()))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Supervisor stdout pipe unavailable".to_string())?;
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let handshake: SupervisorHandshake = loop {
            line.clear();
            let bytes = reader
                .read_line(&mut line)
                .map_err(|e| format!("Failed reading supervisor handshake: {e}"))?;
            if bytes == 0 {
                let status = child.try_wait().ok().flatten();
                return Err(format!(
                    "Desktop supervisor exited before handshake (status={status:?})"
                ));
            }
            let trimmed = line.trim();
            if trimmed.starts_with('{') {
                if let Ok(parsed) = serde_json::from_str::<SupervisorHandshake>(trimmed) {
                    if parsed.kind == "supervisor-ready" {
                        break parsed;
                    }
                }
            }
        };

        // Drain any remaining stdout in background so the pipe never blocks.
        std::thread::spawn(move || {
            let mut sink = String::new();
            while reader.read_line(&mut sink).unwrap_or(0) > 0 {
                sink.clear();
            }
        });

        let client = Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| format!("Failed creating supervisor HTTP client: {e}"))?;

        Ok(Self {
            port: handshake.port,
            token: handshake.token,
            is_packaged,
            client,
            child: Mutex::new(Some(child)),
        })
    }

    fn base_url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{}", self.port, path)
    }

    pub async fn get_json(&self, path: &str) -> Result<Value, String> {
        let resp = self
            .client
            .get(self.base_url(path))
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|e| format!("supervisor_rpc_error:{e}"))?;
        parse_rpc_response(resp).await
    }

    pub async fn post_json(&self, path: &str, body: Value) -> Result<Value, String> {
        let resp = self
            .client
            .post(self.base_url(path))
            .bearer_auth(&self.token)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("supervisor_rpc_error:{e}"))?;
        parse_rpc_response(resp).await
    }

    pub async fn put_json(&self, path: &str, body: Value) -> Result<Value, String> {
        let resp = self
            .client
            .put(self.base_url(path))
            .bearer_auth(&self.token)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("supervisor_rpc_error:{e}"))?;
        parse_rpc_response(resp).await
    }

    pub async fn stream_events<F>(&self, mut on_event: F)
    where
        F: FnMut(SupervisorEvent) + Send + 'static,
    {
        let sse_client = match Client::builder().build() {
            Ok(c) => c,
            Err(_) => return,
        };

        loop {
            let response = sse_client
                .get(self.base_url("/events"))
                .bearer_auth(&self.token)
                .send()
                .await;

            let Ok(resp) = response else {
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            };
            if !resp.status().is_success() {
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            }

            let mut stream = resp.bytes_stream();
            let mut buffer = String::new();
            let mut current_event = String::new();
            let mut current_data = String::new();

            while let Some(chunk) = stream.next().await {
                let Ok(bytes) = chunk else {
                    break;
                };
                buffer.push_str(&String::from_utf8_lossy(&bytes));
                while let Some(idx) = buffer.find('\n') {
                    let line = buffer[..idx].trim_end_matches('\r').to_string();
                    buffer.drain(..=idx);
                    if line.is_empty() {
                        if !current_event.is_empty() && !current_data.is_empty() {
                            if let Ok(payload) = serde_json::from_str::<Value>(&current_data) {
                                on_event(SupervisorEvent {
                                    event_type: current_event.clone(),
                                    payload,
                                });
                            }
                        }
                        current_event.clear();
                        current_data.clear();
                    } else if let Some(rest) = line.strip_prefix("event:") {
                        current_event = rest.trim().to_string();
                    } else if let Some(rest) = line.strip_prefix("data:") {
                        if !current_data.is_empty() {
                            current_data.push('\n');
                        }
                        current_data.push_str(rest.trim());
                    }
                }
            }

            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }

    pub async fn shutdown(&self) {
        let _ = self.post_json("/shutdown", serde_json::json!({})).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                if child.try_wait().ok().flatten().is_none() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }
}

async fn parse_rpc_response(resp: reqwest::Response) -> Result<Value, String> {
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("supervisor_read_error:{e}"))?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| Value::String(text.clone()));
    if !status.is_success() {
        let msg = parsed
            .get("error")
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| format!("http_{}", status.as_u16()));
        return Err(msg);
    }
    Ok(parsed)
}

/// How this binary was installed, as tauri-plugin-updater sees it. The
/// supervisor offers automatic updates only for the package type that can
/// replace this installation (NSIS, macOS app, AppImage).
fn bundle_type_name() -> &'static str {
    use tauri::utils::config::BundleType;
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::Deb) => "deb",
        Some(BundleType::Rpm) => "rpm",
        Some(BundleType::AppImage) => "appimage",
        Some(BundleType::Msi) => "msi",
        Some(BundleType::Nsis) => "nsis",
        Some(BundleType::App) | Some(BundleType::Dmg) => "app",
        _ => "unknown",
    }
}
