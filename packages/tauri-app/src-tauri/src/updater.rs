use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::state::{AppState, DownloadedUpdate};

/// Downloads the selected update artifact while broadcasting progress through the supervisor.
pub async fn download_update(app: &AppHandle, request: Value) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let payload = state
        .supervisor
        .post_json("/updater/resolve-install", request)
        .await?;

    let identity = payload
        .get("identity")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_update_identity".to_string())?
        .to_string();
    let url_str = payload
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_update_url".to_string())?;
    validate_download_url(url_str)?;
    payload
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_updater_signature".to_string())?;

    let _ = state
        .supervisor
        .post_json(
            "/updater/runtime-state",
            json!({
                "phase": "downloading",
                "downloaded": false,
                "errorMessage": Value::Null,
                "downloadProgress": { "percent": 0, "transferred": 0, "total": 0, "bytesPerSecond": 0 }
            }),
        )
        .await;

    let maybe_update = pinned_update(app, &payload).await?;
    let Some(update) = maybe_update else {
        let status = state
            .supervisor
            .post_json(
                "/updater/runtime-state",
                json!({
                    "phase": "idle",
                    "downloaded": false,
                    "errorMessage": Value::Null
                }),
            )
            .await?;
        return Ok(status);
    };

    let sup_for_progress = state.supervisor.clone();
    let started_at = std::time::Instant::now();
    let mut transferred: u64 = 0;

    let bytes = update
        .download(
            move |chunk_len, content_len| {
                transferred += chunk_len as u64;
                let total = content_len.unwrap_or(0);
                let percent = if total > 0 {
                    ((transferred as f64 / total as f64) * 100.0).min(100.0)
                } else {
                    0.0
                };
                let elapsed = started_at.elapsed().as_secs_f64().max(0.001);
                let bps = (transferred as f64 / elapsed) as u64;
                let sup = sup_for_progress.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = sup
                        .post_json(
                            "/updater/runtime-state",
                            json!({
                                "phase": "downloading",
                                "downloadProgress": {
                                    "percent": percent,
                                    "transferred": transferred,
                                    "total": total,
                                    "bytesPerSecond": bps,
                                }
                            }),
                        )
                        .await;
                });
            },
            || {},
        )
        .await
        .map_err(|e| {
            let err_msg = e.to_string();
            let sup = state.supervisor.clone();
            let msg_clone = err_msg.clone();
            tauri::async_runtime::spawn(async move {
                let _ = sup
                    .post_json(
                        "/updater/runtime-state",
                        json!({
                            "phase": "error",
                            "downloaded": false,
                            "errorMessage": msg_clone,
                        }),
                    )
                    .await;
            });
            err_msg
        })?;

    if let Ok(mut guard) = state.downloaded_update_bytes.lock() {
        *guard = Some(DownloadedUpdate {
            identity,
            payload,
            bytes: Some(bytes),
        });
    }

    state
        .supervisor
        .post_json(
            "/updater/runtime-state",
            json!({
                "phase": "downloaded",
                "downloaded": true,
                "errorMessage": Value::Null,
                "downloadProgress": { "percent": 100, "transferred": transferred, "total": transferred, "bytesPerSecond": 0 }
            }),
        )
        .await
}

/// Gracefully drains & stops the embedded server, creates a mandatory data backup,
/// then installs the verified downloaded update and restarts the application.
pub async fn install_and_restart(app: &AppHandle, request: Value) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let cached = state
        .downloaded_update_bytes
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "update_not_downloaded".to_string())?;

    let req_identity = request
        .get("identity")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_update_identity".to_string())?;
    if cached.identity != req_identity {
        return Err("update_identity_mismatch".to_string());
    }

    let bytes = cached
        .bytes
        .clone()
        .ok_or_else(|| "update_bytes_missing".to_string())?;

    let _ = state
        .supervisor
        .post_json("/updater/runtime-state", json!({ "phase": "installing" }))
        .await;

    // Step 1: Re-check the cached bytes against the pinned manifest while the
    // station is still running. `Update::install` repeats this verification
    // (signature and signed version), so a package that would be refused there
    // must be refused here, before anything is stopped.
    let update = match preflight_install(app, &cached.payload, &bytes).await {
        Ok(update) => update,
        Err(err) => {
            report_install_error(&state, &err).await;
            return Err(err);
        }
    };

    // Step 2: Drain writes, stop embedded Node children, create backup, write pending marker.
    let prepared = state
        .supervisor
        .post_json("/updater/prepare-install", request)
        .await;
    if let Err(err) = prepared {
        report_install_error(&state, &err).await;
        return Err(err);
    }

    // Step 3: Install. The supervisor is shut down first so no Node child holds
    // files the installer replaces. If the platform installer fails, relaunch
    // the current version: its supervisor restarts the station and reports the
    // unfinished install from the pending marker written in step 2.
    crate::shortcuts::unregister_all(app);
    state.supervisor.shutdown().await;
    // On success macOS/Linux relaunch into the new version here and Windows has
    // already exited into the installer; on failure this relaunches the old one.
    let _ = update.install(bytes);
    app.restart();
}

/// Builds the pinned `Update` for an install payload and verifies the cached
/// package bytes against it.
async fn preflight_install(
    app: &AppHandle,
    payload: &Value,
    bytes: &[u8],
) -> Result<tauri_plugin_updater::Update, String> {
    let update = pinned_update(app, payload)
        .await?
        .ok_or_else(|| "update_unavailable_on_install".to_string())?;
    update.verify(bytes).map_err(|e| e.to_string())?;
    Ok(update)
}

async fn report_install_error(state: &tauri::State<'_, AppState>, message: &str) {
    let _ = state
        .supervisor
        .post_json(
            "/updater/runtime-state",
            json!({ "phase": "error", "errorMessage": message }),
        )
        .await;
}

/// Resolves the user-selected asset through tauri-plugin-updater using a
/// one-shot loopback manifest, so Tauri's Minisign verifier and platform
/// installer handle exactly that URL and signature.
///
/// The artifact is signed for the bundle version, which has no SemVer build
/// metadata (see `bundle_version`); announcing the canonical `+g<commit>`
/// version would fail the plugin's signed-version check at download and again
/// at install.
async fn pinned_update(
    app: &AppHandle,
    payload: &Value,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let version = payload
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("0.0.0");
    let url_str = payload
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_update_url".to_string())?;
    validate_download_url(url_str)?;
    let signature = payload
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_updater_signature".to_string())?;

    let manifest_url = serve_ephemeral_manifest(pinned_manifest(
        version,
        url_str,
        signature,
        payload.get("notes").cloned().unwrap_or(Value::Null),
        payload.get("pubDate").cloned().unwrap_or(Value::Null),
    ))
    .await?;

    let mut builder = app.updater_builder().version_comparator(|_, _| true);
    if let Ok(parsed) = manifest_url.parse() {
        builder = builder.endpoints(vec![parsed]).map_err(|e| e.to_string())?;
    }
    let updater = builder.build().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

fn pinned_manifest(
    version: &str,
    url: &str,
    signature: &str,
    notes: Value,
    pub_date: Value,
) -> Value {
    let target = current_tauri_target();
    json!({
        "version": bundle_version(version),
        "notes": notes,
        "pub_date": pub_date,
        "platforms": {
            target: {
                "signature": signature,
                "url": url,
            }
        }
    })
}

fn current_tauri_target() -> &'static str {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "darwin-aarch64"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "darwin-x86_64"
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "windows-x86_64"
    } else if cfg!(all(target_os = "windows", target_arch = "aarch64")) {
        "windows-aarch64"
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        "linux-aarch64"
    } else {
        "linux-x86_64"
    }
}

async fn serve_ephemeral_manifest(manifest: Value) -> Result<String, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("manifest_listener_error:{e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("manifest_addr_error:{e}"))?
        .port();
    let body = serde_json::to_string(&manifest).map_err(|e| e.to_string())?;

    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut req_buf = [0u8; 1024];
            let _ = stream.read(&mut req_buf).await;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });

    Ok(format!("http://127.0.0.1:{port}/latest.json"))
}

/// Strips SemVer build metadata (`+g<commit>`) from a canonical TX-5DR version.
///
/// Must match `normalizeBundleSemver` in `scripts/prepare-app-release.mjs`: the
/// bundle (and therefore the version recorded in the Minisign trusted comment)
/// is built without build metadata, and tauri-plugin-updater compares the
/// signed and announced versions with SemVer equality, which includes it.
fn bundle_version(version: &str) -> &str {
    version.split_once('+').map_or(version, |(base, _)| base)
}

fn validate_download_url(raw: &str) -> Result<(), String> {
    let parsed = url::Url::parse(raw).map_err(|_| "invalid_update_url".to_string())?;
    if parsed.scheme() == "https" {
        return Ok(());
    }
    let allow_loopback_http = std::env::var("TX5DR_UPDATER_ALLOW_LOOPBACK_HTTP")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    if allow_loopback_http
        && parsed.scheme() == "http"
        && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"))
    {
        return Ok(());
    }
    Err("insecure_update_url".to_string())
}

#[cfg(test)]
mod tests {
    use super::{bundle_version, pinned_manifest, validate_download_url};
    use serde_json::Value;

    // Download and install build their `Update` from the same pinned manifest;
    // tauri-plugin-updater checks its version against the signed bundle version
    // both times, so a nightly must be announced without build metadata.
    #[test]
    fn pinned_manifest_announces_the_signed_bundle_version() {
        let manifest = pinned_manifest(
            "1.0.3-nightly.202612101617+g8661272",
            "https://dl.tx5dr.com/a.tar.gz",
            "sig",
            Value::Null,
            Value::Null,
        );
        assert_eq!(manifest["version"], "1.0.3-nightly.202612101617");
        let platform = manifest["platforms"]
            .as_object()
            .and_then(|platforms| platforms.values().next())
            .expect("one platform entry");
        assert_eq!(platform["url"], "https://dl.tx5dr.com/a.tar.gz");
        assert_eq!(platform["signature"], "sig");
    }

    #[test]
    fn bundle_version_strips_nightly_build_metadata() {
        assert_eq!(
            bundle_version("1.0.3-nightly.202612101617+g8661272"),
            "1.0.3-nightly.202612101617"
        );
    }

    #[test]
    fn bundle_version_keeps_versions_without_build_metadata() {
        assert_eq!(bundle_version("1.0.3"), "1.0.3");
        assert_eq!(
            bundle_version("1.0.3-nightly.202612101617"),
            "1.0.3-nightly.202612101617"
        );
    }

    #[test]
    fn bundle_version_matches_signed_version_under_semver_equality() {
        // tauri-plugin-updater rejects the download unless these compare equal.
        let signed = semver::Version::parse("1.0.3-nightly.202612101617").unwrap();
        let announced = semver::Version::parse(bundle_version(
            "1.0.3-nightly.202612101617+g8661272",
        ))
        .unwrap();
        assert_eq!(signed, announced);
        let raw = semver::Version::parse("1.0.3-nightly.202612101617+g8661272").unwrap();
        assert_ne!(signed, raw);
    }

    #[test]
    fn allows_https_download_urls() {
        assert!(validate_download_url("https://downloads.tx5dr.example/app.tar.gz").is_ok());
    }

    #[test]
    fn rejects_non_https_download_urls_by_default() {
        assert!(validate_download_url("http://downloads.tx5dr.example/app.tar.gz").is_err());
        assert!(validate_download_url("file:///tmp/app.tar.gz").is_err());
    }
}
