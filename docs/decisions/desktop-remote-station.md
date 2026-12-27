# Desktop shell, stations and the bridge contract

## Decision

The desktop application is a shell that shows a station's own Web UI. A station
(the embedded server, or a remote TX-5DR the user connects to) always serves the
UI built from the same source as its server, so the UI-to-server protocol is never
negotiated across builds. Only two contracts cross builds:

- `GET /api/station/identity` (`StationIdentitySchema` in `@tx5dr/contracts`):
  public, unauthenticated build identity. It carries no paths, network addresses,
  callsigns or credentials. A station without it is refused, not guessed at.
- The desktop bridge (`window.electronAPI`): shell capabilities offered to the
  page. `DESKTOP_BRIDGE_VERSION` and `DesktopBridgeCapabilitySchema` define it;
  pages read the grant from `electronAPI.bridge` and feature-detect each member.

Compatibility rules: a new shell capability is added to the capability list;
`DESKTOP_BRIDGE_VERSION` changes only when an older shell cannot satisfy a page.
A station advertises the lowest bridge version its UI requires
(`desktopBridge.minVersion`).

## Trust and capability policy

The trust boundary is the station the user chose. Its pages and plugins (plugin
iframes are same-origin with the station page) receive only capabilities that are
safe to grant to that station. `packages/tauri-app/src-tauri/src/bridge_policy.rs`
(mirrored by `packages/desktop-supervisor/src/bridgePolicy.ts`) owns the
command-to-capability table and classifies every Tauri IPC caller from its window
label, current URL origin, and registered station role before a handler runs; the
injected `window.electronAPI` bridge shim (`packages/tauri-app/src-tauri/assets/bridge-shim.js`)
is a convenience keeping `DESKTOP_BRIDGE_VERSION = 1` wire compatibility, not the
enforcement point.

| Sender | Capabilities |
| --- | --- |
| Shell page (`tauri://` / `http://tauri.localhost` shell assets `loading.html` and `station-manager.html`) | app info, startup logs, open and manage stations |
| Embedded station | windows, external links, save/select files, open app directories, app info and lifecycle, close behavior, shortcuts, shortcut settings, desktop updates, desktop HTTPS, desktop remote access, open station manager |
| Remote station | windows, external links, save file, app info, close behavior, shortcuts (read and receive commands), open station manager |

Global shortcuts act on every application and persist in the shell, so changing,
registering or recording them (`shortcutSettings`) belongs to the embedded
station; a remote station window shows them read-only.

Every station page may open the station manager and read which desktop station
it belongs to (`stations.getCurrent`: kind, and for a remote station the name
and address the user saved). Managing, probing, trusting and opening stations
(`stationManagement`) is available only to the shell's own pages: `loading.html`
and the station manager, `station-manager.html` from the shell's own packaged Web
build (the Vite dev server page in development), never a page served by a
station. Shell pages are recognized by their URL without query or hash, compared
with percent escapes decoded (Chromium and `pathToFileURL` escape characters such
as `[`, `]`, `~` and `%` differently), passed to the preload by the main process
and re-checked for every call. The station list and connection
state crossing to that page are decoded with `DesktopStationsStateSchema` and the
related schemas in `@tx5dr/contracts`.

The iOS app (`tx5dr-ios`) shows station pages in a web view and offers the same
version 1 bridge as a remote station window. Its `stations` capability offers
`stations.getCurrent` and `stations.openManager`, which returns to the app's
station list. The station home page may also offer `stationSession`. Test both
the capability and the member, never just the presence of `electronAPI`.

`stationSession` adds `stations.sessionChanged(event)`. The event is one of the
following strings. The only reply field is `automaticSignIn` (a boolean). No
credentials, JWTs or identity data cross this interface. The host validates
the sending main frame, loopback origin, station home page and live connection.

- `signedIn` means a new web login supersedes any in-flight native renewal.
  It does not replace the saved credential. The page warns if automatic sign-in
  will still apply on the next open. Simply restoring a JWT sends no event.
- `signedOut` follows explicit confirmation and local sign-out. The host stops
  renewal, retires the injection script and removes the local credential.
  A failed or malformed acknowledgement, or one still reporting automatic
  sign-in, prompts the user to finish signing out in the app.
- `invalidated` reports rejection during session restoration. It ends renewal
  for this session without deleting the saved credential. Network failures and
  cross-tab storage notifications do not count as explicit sign-outs.

Older pages and hosts without this capability retain independent web and host
sign-in. The desktop shell does not advertise it. The server remains the sole
authority on permissions. A station allowing public viewing says nothing about
the role of a restored session.

The main page, logbook, live map and spectrum declare `viewport-fit=cover` and place
their own controls inside the safe area with the `--page-inset-*` variables of
`packages/web/src/index.css`; the iOS app then gives them its whole window and sets the
`--window-corner-*` variables described there. A page without the declaration is
inset by the app, so older stations and plugin pages keep working.

Standalone plugin page windows never receive app lifecycle, app directories,
shortcut settings, desktop updates, desktop HTTPS, desktop remote access or the
station manager, even for their own station; their preload is granted the same
reduced set. Subframes and unknown origins or sessions are rejected.

Known gap: plugin iframes inside a station page are sandboxed with
`allow-same-origin`, so a plugin's UI can reach `parent.electronAPI` and its calls
arrive from the station page's main frame. It therefore holds that page's
capabilities. This predates the remote station work and needs plugin UIs on
their own origin (or without `allow-same-origin`) to close; until then the frame
check stops only frames that are not same-origin.

`shell:openPath` opens only paths that resolve, after following symbolic links,
inside the app's config, data, logs or cache roots
(`appDirectoryPolicy.ts`). Station pages may read or write only whitelisted
shell settings through `config:*`, each with a value validator.

Embedded station windows keep their existing web preferences; tightening them is
separate from this contract.

## Stations and windows

`packages/desktop-supervisor/src/stationProfiles.ts` owns the persisted station list:
the embedded station always exists and is not stored; each remote profile keeps
its normalized origin, a fixed loopback gateway port, an optional pinned
certificate and the last identity seen. The last opened or focused station is
opened first on the next launch.

Each station has at most one station window, and stations can be open side by
side. Opening a station focuses its window or creates one; it never closes another
station. A remote station renders in its own isolated persistent webview data store
(deterministic UUID `data_store_identifier` on macOS WKWebView, per-station
`data_directory` under app cache on Windows WebView2 / Linux WebKitGTK).
Navigation stays on the gateway origin, other web links open in the system browser,
and a remote gateway runs while any window of that station is open and stops when
its last window closes.

Closing a station window while another station window stays open only closes
that window; the embedded server keeps running as in background mode. Closing the
last station window applies the configured close behavior.

Keyboard capture for voice PTT is held per window, so a PTT key acts only on the
window that has focus. System-wide shortcuts act on the station window that was
focused last; with several stations open, that is the one the operator used most
recently.

Before loading a remote station the shell probes `/api/station/identity`
(`stationProbe.ts`). A missing or invalid identity, an unsupported bridge version,
an unreachable station or a redirect is shown on the station's connect page
instead of loading anything. HTTPS stations use system trust; otherwise the user
confirms the presented SHA-256 fingerprint, which is then pinned. A changed pinned
certificate blocks the connection until the user explicitly trusts the newly
presented fingerprint; only a fingerprint the station just presented can be trusted.

## Local network discovery

Stations announce themselves as DNS-SD `_tx5dr._tcp` (see
[server startup](../architecture/server-startup.md)). The desktop client browses
only while the station manager is open (`stationDiscovery.ts`). An announcement
is listed only after the station at the announced address answered
`/api/station/identity` with the announced instance ID; the embedded station's own
announcement is ignored. Its display name comes from the station's public profile,
because announcements carry no callsign or host name: address records use a
name derived from the instance ID.

macOS requires Local Network permission for multicast DNS. The packaged app
declares `NSLocalNetworkUsageDescription` and `NSBonjourServices`
(`_tx5dr._tcp`) in `packages/tauri-app/src-tauri/Info.plist`; without them, both
browsing and the embedded server's announcement are silently blocked. A development
Tauri binary has its own permission entry under System Settings > Privacy & Security
> Local Network.
