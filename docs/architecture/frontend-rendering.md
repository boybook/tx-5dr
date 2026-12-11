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

The existing meter coalescing interval in the WebSocket event map is independent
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
once. HeroUI pins several packages to a `@react-aria/utils` release without it,
so the root `resolutions` maps that release to a fixed one; when HeroUI changes
its pins, update the mapping and keep `src/test/reactAriaUseId.test.tsx`, which
renders a control through one of the pinned packages.

The CW decoder owns its transcript and control state. Its spectrum tuning
projection contains only the target, width, visibility and tuning actions.
Transcript updates do not invalidate the spectrum. Image paper rows continue to
use `ImagePaperRowStore`; frequency-domain frames continue to use the spectrum
controller's bounded render batches, outside React state.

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
five; sparse histories retain their previous buffer. Group measurement and
follow-to-bottom behavior continue to belong to the same virtualizer.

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

## Styles: HeroUI v2 and v3 together

During the HeroUI v3 migration both generations ship in the web bundle: v2 as
`@heroui/react`, v3 under the alias `@heroui-v3/react`. Every entry imports
`styles/global.ts`, which loads two separately built stylesheets in this order:

1. `styles/heroui-v3.css`: the v3 component CSS, compiled against the v3 theme.
   It emits no utilities and no preflight.
2. `index.css`: Tailwind, the v2 plugin (`tailwind.config.js` through
   `@config`) and the app's own CSS.

They are separate builds because the two generations give the same Tailwind
color names different meanings. v2 `bg-overlay` is the black modal backdrop,
v3 `bg-overlay` is the popover surface. v2 `bg-default` is a zinc-300 fill, v3
`bg-default` a light one. One build can hold only one meaning, and v2's own
components need theirs.

The two builds share only raw custom properties, whose names do not overlap:
v2 uses `--heroui-*`, v3 uses unprefixed names. Where both emit the same
Tailwind theme variable (for example `--radius-lg`), the values are equal and
`index.css` wins because it loads later. The v3 sheet leaves out the v3
global border-color reset and the v3 `dark` variant, which also follows the
system color scheme. Theme switching stays class-based (`light`/`dark` on
`<html>` and `<body>`), and both generations read it. v3 overlays sit at
z-index 100000, above every v2 overlay, so do not open a v2 popover inside a
v3 modal.

`styles/tokens.css` holds the brand colors as `--tx-*` tokens: accent,
background, foreground, surfaces, muted, separator and status colors. It maps
them onto the v3 variables. v2 keeps its own copy in `heroui-v2-themes.cjs`,
and `styles/tokens.test.ts` keeps the two equal. The plugin theme that the
Host injects into plugin pages (`packages/plugin-api/src/ui/theme.ts`) takes
its primary colors from the accent token; its own test checks that. App code that adopts v3
classes may use the v3 color names v2 does not use (`surface`, `muted`,
`accent`, `separator`, `default-soft` and others, registered in `index.css`).
The shared names keep their v2 meaning until v2 is removed.

`dev/heroui-coexistence.html` shows both generations side by side on the Vite
dev server (`?theme=dark` for dark). It is not a build input.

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
  re-renders (fails if the `@react-aria/utils` resolution is lost).
- `styles/tokens.test.ts`: the `--tx-*` tokens equal the colors HeroUI v2
  renders.

All paths above are relative to `packages/web/src`. Browser performance records
must identify the workload, source revision, viewport and development/production
build. Synthetic receive/display measurements do not prove hardware timing or
on-air behavior.
