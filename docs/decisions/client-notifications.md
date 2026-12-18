# Client Notification Ownership

The web client owns event notification preferences, event deduplication and
delivery. Browser, Electron and Android clients share this implementation.
Preferences are local to the origin and are not station configuration. The
versioned client preferences import the legacy QSO flag only when the new key
does not exist; reads do not write migrations. All settings entry points share
one controller.

The application subscribes once to existing WebSocket events. QSO records produce
system notifications only in the background with notification permission. RX
FT8/FT4 messages can produce sound when the existing structured parser identifies
both the sender and a destination matching a client-enabled operator. Unknown
identities, free text, CQ and TX frames do not produce reply notifications.

Reply identity is the pair of local and remote callsigns. Each directed message
renews a two-minute inactivity window, measured using slot timestamps. A slot
can alert only once across staged updates and multiple callers. Replay and
initial snapshots establish deduplication baselines without delivery; old or
out-of-order messages cannot rearm a caller. Disconnect resets reply state and
reconnection waits for handshake completion. Caches are bounded and subscriptions
are removed with their owning client.

The sound player owns a separate Web Audio context connected only to the local
default output. It does not use radio monitoring, capture or TX audio resources.
Assets are bundled CC0 recordings. User gestures unlock playback, and blocked or
unprepared event sounds are dropped instead of queued. Turning sound off stops
current and pending playback. System-notification permissions do not gate audio.

New event types belong in the client event union and explicit handlers, with
separate event policy and output drivers. This boundary does not provide server
or plugin notification APIs. Multiple open clients deliver independently.

Plugin synchronization results use the same client ownership boundary. Providers
supply credential-free status, operation IDs, revisions and optional trigger/
launch correlation. Initial loads and reconnects establish a quiet baseline;
only a manual operation launched by this client can produce a once-per-operation
result toast. Automatic successes stay quiet. Historical failures, automatic
failures and resumable work mark the provider entry for inspection.

Active manual work has a collapsible status strip; read failures preserve the
last progress with an unavailable marker. Browser-session presentation memory
is bounded and scoped by callsign, provider and operation. Dismissal and notice
memory never changes plugin checkpoints or execution. The Host validates and
projects provider status, while the plugin owns leases, pause, retries and
completion. This adds no plugin Toast API or Host task scheduler.

The settings update badge indicates an unread available target in the selected
update channel. Read state is scoped by product, channel and build identity.
An available stable-channel migration is shown inside the update page and does
not light the badge for an up-to-date nightly subscription. Dismissing that prompt
does not mark future updates as read or change the subscribed channel.

## FT8 Live Activity on macOS

The embedded main window can display one read-only activity for its selected,
visible operator. It shares live reply deduplication with sound and observes
operator-scoped log additions independently of notification permission. Actual
digital PTT ownership drives TX. The strategy switch only arms the session.
Changing modes, losing the connection, closing the window or disabling the
preference ends the activity. The minimal layout uses distinct symbols because
the microphone privacy indicator can occupy the primary presentation.

The Apple Silicon desktop build embeds a signed WidgetKit extension and a
Swift bridge when macOS SDK 27.3 or later is available. The Rust command loads
the bridge only from the app bundle. Both Swift targets keep the macOS 14
minimum and gate ActivityKit on 27.3. `TX5DR_FT8_ACTIVITY=0` omits these components
at build time. Plain `tauri dev` has no embedded extension.

The Swift bridge limits presentation to macOS 27.3+ on explicitly supported
PROLED XDR MacBook Pro models with the built-in display active. Add new verified
identifiers to `IslandHardware` and its contract test. Capability is checked
before enabling the preference or preview. Unsupported devices do not use a
menu-bar fallback. A missing preference defaults to enabled, while an explicit
false is preserved. The user's system permission remains authoritative.

`yarn dev:app:activity` uses the development server with a separate signed
`com.tx5dr.app.dev` bundle. Restart it after Swift or Rust changes. `yarn activity:preview` runs a local-only demo. `yarn activity:doctor` inspects the
registered extension, while `yarn activity:check` verifies the release bundle.
A test request never drives PTT. A real activity preempts the 15-second demo.
Dismissing a live activity suppresses requests until the session is stopped.

On arm64 release CI, `TX5DR_FT8_ACTIVITY=required` makes the SDK and native
components mandatory. `auto` permits local builds with older SDKs. `disabled`
is the explicit opt-out. Check both the app and the extracted update payload
before upload. The numeric build number is shared between app and extension.
