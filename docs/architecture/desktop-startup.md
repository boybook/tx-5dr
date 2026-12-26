# Desktop startup readiness

On macOS, closing the last station window destroys the window without consulting
`closeBehavior`. The shell keeps the supervisor running until explicit quit and
handles Dock reopen when no windows are visible. Only Windows and Linux offer
the last-window close preference.

The desktop application splits into a thin Tauri v2 native shell (`packages/tauri-app`)
and a pure-Node desktop supervisor (`packages/desktop-supervisor`) connected over a
loopback HTTP+SSE Control RPC secured with a per-launch random Bearer token and a
parent-PID watchdog. The supervisor owns the browser gateway (`client-tools`) and its
startup readiness checks.

Once shutdown starts, pending backend and gateway launches must stop before
spawning a child. The embedded web gateway also watches a Node IPC channel to
the supervisor and closes its listeners on disconnect, even during a quiet
period with no log output. Standalone launches need no IPC channel. A failed
stdout or stderr pipe disables only that output. Process errors go directly to
the file logger, with stderr as a fallback. The gateway rotates `client-tools.log`
at 5 MiB and keeps one previous file, `client-tools.old.log`.

The embedded backend server is spawned with the same kind of IPC channel. If the
supervisor dies without stopping it, the server sees the channel disconnect and
runs its normal graceful shutdown. Standalone server launches (Linux Server,
Docker, development) have no channel and keep running. In every launch mode a
failed server stdout or stderr pipe, such as EPIPE after the reading parent
exited, disables only that terminal output; the server keeps writing
`tx5dr-server.log`.

The desktop supervisor treats its file log as the primary diagnostic sink in packaged builds. It writes normal packaged logs to `app.log` and uses stderr as a fallback when the file sink cannot be written. Packaged launches connected to an interactive terminal, or launches with `TX5DR_SUPERVISOR_STDERR=1`, retain normal stderr output for live debugging. Development launches continue to write to both sinks. A stderr failure disables that sink without affecting file logging or the stdout readiness handshake. Linux Server, Docker and Android use their own server or runtime logging paths and do not load the desktop supervisor.

In development (`yarn dev:app`), `scripts/dev-runtime.js`
starts the backend (`tsx watch`), Vite HMR, the `desktop-supervisor` TypeScript watcher, and
`tauri dev`; the supervisor attaches to the external backend ready file and Vite dev
server before launching `client-tools/src/proxy.js` on a dedicated gateway port
(`TX5DR_APP_GATEWAY_PORT`) with `DEV_WEB_TARGET`. The shell opens its loading window
as soon as the supervisor is built, so the supervisor's build must not depend on the
server build: it only reads the server build identity at runtime, which
`dev-runtime.js` mirrors from the canonical source file. Packaged `TX-5DR` owns both child
processes using the bundled portable Node runtime. `dev-runtime.js` also gives the
external backend and the supervisor a shared gateway ready-file path
(`TX5DR_NETWORK_ACCESS_FILE`) and internal control token, so the attached backend
resolves its browser entrypoint from the gateway's live ports and the supervisor can
refresh station discovery when the gateway starts or restarts. Backend identity and
negotiated ports remain governed by `backendPortNegotiation.ts` and the ready files.

Turbo's prerequisite builds may restore workspace outputs before the TypeScript watchers
start. Workspace watch tasks use `scripts/tsc-watch.mjs` to skip byte-identical writes,
including on their first emit. This keeps unchanged `dist` files from restarting an
already-ready backend or triggering Vite HMR during login. Real output changes still
reach the existing watchers; this does not make a multi-file emit atomic.

Every child the supervisor spawns with piped stdio is drained for its whole life
through `childOutput.ts`. Node writes to stdout/stderr pipes synchronously on
Windows, so an unread pipe freezes the child's event loop once its buffers fill.
Children keep leveled logs in their own files; the supervisor forwards their output
only at debug level and attaches the recent stderr tail to an unexpected exit.

`httpReadiness.ts` owns the lifetime of each frontend/gateway HTTP availability
check. It permits one in-flight request per check, bounds each attempt by the
remaining overall deadline, and releases the request, response and timers on
settlement. Socket timeout/error events cannot create independent retry chains.
Success and deadline expiry are terminal; no queued work may continue probing.

Availability uses response headers and retains the existing acceptance of HTTP
200–499, including authentication responses. A response body need not finish for
the check to release its connection. Local HTTPS gateway checks retain support
for the configured self-signed certificate. These checks do not replace backend
identity verification or change browser authentication and origin policies.

`packages/desktop-supervisor/src/__tests__/httpReadiness.test.ts` guards retry counts,
deadlines, late socket events, HTTPS options and cleanup with real local sockets.

## Station startup order

The embedded station's startup (`ensureEmbeddedStarted`) can run with or without owning a
window. When the last used station is remote, its window and gateway start first
and the embedded station starts in the background; embedded startup failures (VC
runtime, native modules, ports) are then recorded for the station manager instead
of taking over a window or raising dialogs, so a remote station stays usable on a
machine whose embedded server cannot start. Embedded startup error cards always
offer the station manager.

## Remote station gateway

A remote station is shown through `packages/client-tools/src/remote-gateway.js`,
a separate loopback gateway from the embedded `proxy.js`. It forwards every page,
API and WebSocket request to the station's own Web entrypoint, so the page is
served by the station build it talks to while its origin stays
`http://127.0.0.1:<port>` (a secure context). The port is fixed per station
profile because the page's browser storage, including its sign-in, is bound to
that origin; a bind conflict fails startup instead of moving to another port.

The gateway accepts only a loopback `Host` for its own port and, when present,
its own `Origin`; WebSocket upgrades must carry that origin. It does not forward
`Origin`, `Referer` or forwarding headers: the station sees an ordinary client
that still needs normal authentication, and station origin policy is unchanged.
Redirects within the station are rewritten to gateway paths; redirects to another
origin are refused. Either side ending a WebSocket tears down both sockets.

HTTPS stations are verified with system trust, or against a pinned SHA-256
certificate fingerprint before any request byte is sent. A mismatch fails the
request (`UPSTREAM_CERT_MISMATCH`) rather than falling back to an unverified
connection. `packages/client-tools/src/__tests__/remote-gateway.test.js` covers
these rules with real local sockets and certificates.
