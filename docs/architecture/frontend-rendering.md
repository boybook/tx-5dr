# Frontend state and rendering

## Ownership

`RadioProvider` owns the browser projection of the server's radio state. Its
reducers, WebSocket bootstrap, authentication lifetime and spectrum negotiator
remain the source of truth. Presentation contexts project that state; they do
not keep independent copies or change the server's control decisions.

Components subscribe to the domain they display. Actions have a stable context
separate from state. Meter readings belong to `RadioMetersPanel` and explicit
meter consumers, rather than the surrounding digital, voice, CW or image
workspace. Operator selection is independent of operator runtime snapshots.
Spectrum selection and split state have their own projections. The full-state
hook remains available for consumers which actually need the complete snapshot.

Meter fills animate a horizontal scale over a fixed-width track to avoid
relayout between readings. The meter coalescing interval in the WebSocket event map is independent
of these render boundaries. PTT, tune tone, connection state and transmit
permissions are never delayed to reduce render frequency. Meter samples retain
their identity across the TX epoch guard: an equal numeric value can still be a
new sample after rekeying. A missing reading holds its own last sample and
deadline; another meter updating cannot clear or extend that deadline.

The server re-sends the spectrum session state with each audio spectrum frame.
The reducer keeps the previous state reference when that payload is unchanged,
so the mode and spectrum contexts do not re-render their consumers at the
frame rate. A long-lived control must not re-render with every frame: each
render of a HeroUI control used to leave a `FinalizationRegistry` entry behind
until unmount. The upstream fix (`react-aria` 3.51 and later) registers each id
once. The web package pins `react-aria` and `react-aria-components` to releases
that include it; `src/test/reactAriaUseId.test.tsx` renders HeroUI controls and
fails if a dependency brings back an older release.

The CW decoder owns its transcript and control state. Its spectrum tuning
projection contains only the target, width, visibility and tuning actions.
Transcript updates do not invalidate the spectrum. Image paper rows continue to
use `ImagePaperRowStore`; frequency-domain frames continue to use the spectrum
controller's bounded render batches, outside React state.

The audio waterfall estimates a noise reference per immutable spectrum row.
`SpectrumAutoRange` weakly caches one scalar per row on the current axis.
An incoming row must not recolor history when receiver gain or TX/RX changes.
Incremental uploads and full rebuilds use the same per-row mapping, including
after resize or context restoration. Manual mode uses one fixed scale for all
rows. Brightness and dynamic range are local
display preferences; the server's spectrum analysis preset and optional
baseline flattening remain shared, administrator-controlled settings.

## Plugin projection

Each authenticated `RadioProvider` contains one `PluginSnapshotProvider`.
Consumers share one REST hydration and one subscription per plugin event. No
consumer starts its own copy of the plugin snapshot lifecycle.

Hydration begins only after the business WebSocket handshake is ready. Updates
received during hydration are replayed over the REST snapshot, preserving
generation ordering and panel contribution changes. Disposed requests and
subscriptions cannot update a later identity. An identity or permission change
hides the previous snapshot immediately. A transient disconnect retains the
displayed snapshot, while the next ready connection hydrates a fresh Host epoch,
whose generation may have restarted.

This is a browser projection of the existing public plugin contract. It adds no
Host capability or plugin-specific event semantics.

## Derived views and background work

Secondary mode layouts and settings/profile dialogs load on demand. Radio,
notification and image-paper providers remain outside the loading boundaries.
`ModePane` keys its suspense boundary by engine mode so outgoing view effects
are cleaned up even while the incoming module is still loading. Local view
state retains the same lifetime as the corresponding mode or open dialog.

Core's `FT8MessageParser.parseDecodedSender` owns sender identity for passive
views and logbook analysis. `parseDecodedSenderCallsign` is its callsign-only
form. The message panel uses `resolveFrameCallsign` for filtering and manual
selection even when operator analysis is absent. For `<...> JE3GUG PM74`, the
sender is known while the protocol type remains `unknown` and the frame supplies
no trusted grid. For `JE3GUG <...> RR73`, only the addressee is known. Never
scan for the first recognizable callsign. Automatic replies and QSO transitions
still require protocol parsing and the partial-decode guard. Test both directions
at the consuming view as well as in Core, with and without operator analysis.

Decoded frame groups are derived during rendering, rather than copied into
state by an effect. `createSlotPackFrameProjector` owns a `WeakMap` for one
slot-duration/filter configuration. Unchanged immutable `SlotPack` objects reuse
their groups and message objects; replacing a pack reprojects it. Changing the
mode's slot duration or filters creates a new projector. Grouping, history
retention, TX sentinel exclusion and message selection remain unchanged.
The related-message view depends on its frozen/live groups, not on internal
sequence bookkeeping; tracking an unrelated slot does not invalidate an empty
view. Live RX entries remain available for later target selection.

Row memoization requires stable message objects, highlight helpers and event
callbacks. Callback closures which bind a message belong inside the row, after
the memoization boundary. Local hover and scroll updates must still reach the
current row and spectrum.

Virtualization retains whole groups and always includes the visible range.
Overscan stops after roughly 32 message rows on each side, with the existing
five-group maximum. Dense slots therefore do not multiply the offscreen DOM by
five; sparse histories retain their previous buffer. The virtualizer measures
the groups and supplies the scroll extent. Groups use their measured offset
as an absolute top position. The frame table coalesces automatic
tail scrolling while the reader is following the bottom. A manual jump uses
the current extent immediately, and late measurements can schedule another
follow. Scrolling away cancels a pending follow. Only a new bottom group or a
new row schedules a follow; progressive decodes that refine existing values do
not. Pointer movement over the list in the last three seconds holds the pending
follow (resting the pointer does not), and a mouse leaving the list releases
it. The pointer timestamp lives in a ref fed by passive listeners, so it adds
no renders.

Digital slot masks and voice/CW progress fills animate `transform: scaleX`,
using a fixed width and the original time/phase calculations. They must not
animate width: continuously changing geometry forces layout at the display's
refresh rate. The digital mask anchors to the right; playback/wait fills anchor
to the left.
Slot progress remains entirely CSS-driven. The animation key follows the global
slot ID, and the starting mask and remaining duration use the supplied phase
sample. TX/RX changes inside that slot must preserve the existing animation
element and clock. `forwards` fill holds a completed bar at its endpoint; only a
new slot (or a deliberate view mount with the current phase) starts an animation.

The UTC clock keeps its existing offset and polling cadence, but updates React
state only when the displayed second changes. The logbook globe pauses drawing
when its element is offscreen or the document is hidden, and resumes when both
are visible. Pausing drawing does not stop data synchronization or discard
camera state.

## Live map and logbook

The logbook keeps its HTTP history and `/api/ws/logbook` notifications while
its optional live overlay runs `/api/ws/live` only in the QSO view. The
standalone map uses the same feed and never mounts the logbook table.
Public viewing (when allowed) and authenticated viewers receive only on-air
decodes, timing and frequency. The server excludes TX, private locator sources,
operator state, logbook analysis, reception feedback and commands for both
initial snapshots and updates. Changing between viewer and operator requires
a fresh connection. Viewer layer preferences are independent of operator views.

## Styles and theme colors

The web app uses HeroUI v3. `src/index.css` imports Tailwind, then
`@heroui/styles`, then `src/styles/tokens.css`. The tokens file holds the
brand colors (`--tx-*`) and maps them onto the HeroUI theme variables; HeroUI
derives hover, soft and field colors from those. App code uses the semantic
color names (`surface`, `muted`, `separator`, `accent`, `accent-soft`, the
status colors and their `-soft` forms), not numbered shades.

The `dark:` variant follows the `.dark` class that `hooks/useTheme.ts` writes,
not the system setting, because the app has its own light/dark/system choice.

The plugin theme that the Host injects into plugin pages
(`packages/plugin-api/src/ui/theme.ts`) takes its primary colors from the
accent tokens; `theme.test.ts` there checks it.

## Guard checks

- `store/__tests__/radioStore.rendering.test.tsx`: subscription isolation,
  immediate PTT projection, operator identity and mode timing changes.
- `hooks/__tests__/usePluginSnapshot.test.tsx`: shared subscriptions, hydration
  races, identity changes, reconnect generations and cleanup.
- `hooks/__tests__/useBufferedMeterData.hook.test.tsx`: independent hold
  deadlines, fresh TX samples and timer cleanup.
- `hooks/__tests__/useCWDecoder.rendering.test.tsx`: transcript versus tuning
  subscriptions.
- `components/radio/digital/slotPackFrameProjection.test.ts`: incremental
  projection, FT4 alignment, filtering and grouping.
- `components/logbook/RecentQSOGlobeCard.rendering.test.tsx`: visibility-driven
  drawing and stable scene data across presentation updates.
- `layout/ModePane.test.tsx`: outgoing mode cleanup during asynchronous loading.
- `components/radio/digital/frameVirtualRange.test.ts`: visible-range retention
  and bounded overscan for dense, sparse and edge ranges.
- `store/__tests__/radioStore.spectrumSession.test.ts`: unchanged session state
  keeps its reference.
- `test/reactAriaUseId.test.tsx`: react-aria ids register once across
  re-renders (fails if an older react-aria release comes back).

All paths above are relative to `packages/web/src`. Browser performance records
must identify the workload, source revision, viewport and development/production
build. Synthetic receive/display measurements do not prove hardware timing or
on-air behavior.
