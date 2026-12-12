# TX-5DR Repository Guidance

## Scope

TX-5DR is a Yarn 4 / Turborepo monorepo for a browser-operated amateur-radio
station. The server owns radio, audio, timing, logbook, and plugin state; Web,
the Desktop App (Tauri v2 + Node supervisor), Linux/Docker, and the Android
runtime consume the same server and contracts.

## New Features: Plugin First

- For a new feature a plugin could provide (automation/QSO policy, reacting to
  decodes or QSOs, external services or devices, extra panels), do not edit
  Host code. Ask the user, in their language, whether to build it as a plugin
  instead: it survives updates and needs no fork. Guide them to
  `npx create-tx5dr-plugin`, `@tx5dr/plugin-api` and the
  [plugin guide](docs/plugin-system.md).
- Change the Host only if the user insists or it cannot be a plugin. Missing
  Plugin API needs become generic Host capabilities (`tx5dr-plugin-api-change`).
- Bug fixes, improvements to existing features, UI, docs, tests and packaging:
  proceed without asking.

## Worktree Safety

- Work in the current primary checkout by default. Do not create or switch to a
  Git worktree unless the user explicitly requests one.
- Assume existing modified and untracked files belong to the user.
- Do not clean, reset, stash, broadly stage, or rewrite unrelated changes.
- Stage an exact file allowlist. Keep source, npm publication, deployment, and
  release operations separate unless the user explicitly authorizes each one.
- Treat investigation and review requests as read-only.

## Repository Map

- `packages/contracts`: Zod schemas and cross-process types.
- `packages/core`: runtime-neutral clients, clocks, parsers, and shared logic.
- `packages/server`: Fastify API, radio/audio engine, persistence, and plugin Host.
- `packages/web`: React UI and browser-side state projection.
- `packages/desktop-supervisor`: pure-Node desktop supervisor (embedded server/gateway lifecycle, Desktop HTTPS, remote stations, discovery, update feed & backup, loopback Control RPC).
- `packages/tauri-app`: thin Tauri v2 native desktop shell (windows, tray, global shortcuts, power-save blocker, native dialogs, `window.electronAPI` bridge shim, Minisign updater).
- `packages/plugin-api`: stable public plugin imports and testing helpers.
- `packages/builtin-plugins`: plugins shipped with the application.
- `packages/rigctld-server`: reusable NET rigctl TCP server.
- `packages/client-tools`: production/Android static entry and API proxy.
- `docs`: maintained engineering contracts, decisions, and development references.

## Sources of Truth

- Runtime schemas, implementation, and tests outrank prose documentation.
- Public plugin authors import from `@tx5dr/plugin-api`, not internal server or
  monorepo paths.
- User installation and operation documentation belongs in
  `boybook/tx-5dr-site`; do not create a competing operator guide here.
- Keep implementation plans out of maintained architecture documents. Record a
  durable decision or invariant, then rely on issues and Git history for progress.

## Engineering Decisions

- Aim for designs that are simple, cohesive, and unsurprising: one clear owner,
  explicit state and failure semantics, stable narrow interfaces, and as few
  exceptional branches as the domain allows. Elegance is clarity and economy,
  not the number of abstractions.
- Before adding a feature or fixing a bug, identify the owning boundary and the
  invariant that should govern the behavior. Prefer correcting that boundary to
  stacking a symptom-specific patch on top of the wrong owner.
- Choose the smallest coherent architectural change. Do not preserve a flawed
  design merely to finish quickly, but do not turn one requirement into a broad
  redesign of unrelated modules.
- Expand the architecture only when the existing abstraction cannot express the
  requirement cleanly. State the intended boundary, migration impact, and tests
  before changing multiple packages or lifecycle owners.
- Keep compatibility shims and temporary fallbacks explicit, scoped, and
  removable. Do not let them silently become a second architecture.
- Avoid clever indirection, hidden coupling, speculative generalization, and
  frameworks introduced for hypothetical future needs. Prefer code whose data
  flow and cleanup behavior can be understood from its owning module and tests.
- When a change moves ownership, alters a lifecycle, changes a cross-process
  contract, or materially changes event/data flow, update the corresponding
  maintained document under `docs` in the same change. Ordinary implementation
  details do not require architecture-document churn.

## Non-Negotiable Invariants

- Use Yarn through the repository's pinned `packageManager`; do not create an
  npm lockfile in this monorepo.
- Cross-process data requires a runtime schema or explicit decoder, not only a
  TypeScript interface.
- All radio protocol I/O goes through the owning connection's serialized queue.
  Frequency/mode changes use a compound operating-state operation when available.
- Software engine state, radio connection state, and physical radio power are
  separate axes. Do not map one to another implicitly.
- Tests share production owners and replace only external device/protocol boundaries.
  Follow [station testing](docs/architecture/station-testing.md); add regression
  cases instead of test-only connection, scheduler, decode or completion paths.
  Real-slot station/codec/native integration runs are explicit development
  validation and bug reproduction tools; never include them in `test:unit`,
  aggregate `test` scripts, or default CI. Keep unit regressions fast.
- RF automation fails closed when identity, slot, permission, or radio state is
  incomplete. Plugins submit decisions through the Host; they do not bypass it
  for raw PTT or device ownership.
- Keep Host and plugin responsibilities explicit. The Host provides generic,
  declared, permissioned, and testable mechanisms; plugins own feature policy,
  settings, and presentation. Do not branch on a plugin name or rely on private
  events, magic keys, undocumented context fields, or built-in-only shortcuts.
  A new Host capability must have neutral semantics and a public contract that
  another external plugin could use without knowing the original plugin.
- Frontend user-visible text uses i18n. Keep `zh`, `en`, and `ja` resources aligned
  and run `yarn check:i18n` after UI text changes.
- Use each package's `createLogger`; messages are English and contain no emoji.
  Do not add bare `console.log` calls to application code. Logging rules:
  - One record is one line. Pass structured context as the logger's second
    argument (rendered as compact JSON); never pre-render it with
    `JSON.stringify(x, null, 2)`, `util.inspect`, or multi-line template
    strings, and never wrap raw child-process output chunks in a context
    object — forward them line by line. Only an Error stack may span lines.
  - `info`/`warn` describe state changes and failures, not steady state. Code
    that runs per slot, per poll, per audio/spectrum frame, or on a timer
    under ~1 minute logs at `debug` (opt-in via `TX5DR_DEBUG_MODULES`), or
    `info` only when the observed value actually changed.
  - A condition re-detected repeatedly (busy queue, low event rate, stalled
    source, recurring retry) is aggregated, not re-logged per detection: use
    `SustainedConditionLog` (`packages/server/src/utils/sustained-log.ts`) for
    one start record, periodic `(ongoing)` summaries with counts, and one
    `cleared` record; or accumulate counters and emit an interval summary.
    A fixed short cooldown (for example "at most every 10s") is not
    aggregation.
  - Keep context small: identifiers, counts, durations, and the fields that
    changed. Do not attach whole snapshots, config objects, or arrays that
    grow with data size to records that repeat.
- Preserve authentication, authorization, HTTPS/origin policy, secret redaction,
  and persistence durability unless the requested change explicitly owns them.
- Every server product (Desktop App, Linux deb/rpm, Android runtime, Docker) is
  staged by `scripts/stage-runtime-app.mjs`, which bundles pure-JS runtime code
  with `esbuild` and stages external `node_modules` by dependency-graph
  allowlist (auto-detecting native/binary packages and Host contracts).
  Products differ only through `scripts/lib/runtime-artifacts.mjs`, never
  through package-name blocklists. New forked server workers must end in
  `-worker-entry.ts` and resolve relative to `import.meta.url`; new runtime dependencies, dynamic
  `import()`, or relative disk asset reads must pass `stage-runtime-app.mjs`
  (AST audit) and the isolated temp-dir `scripts/smoke-packaged-server.mjs`
  check so ancestor monorepo `node_modules` can never mask a missing package.

## Validation

Run focused checks while iterating, then broaden according to blast radius:

```bash
yarn lint
yarn test
yarn build
yarn check:i18n
```

Useful focused checks include:

```bash
yarn workspace @tx5dr/server test:unit
yarn workspace @tx5dr/plugin-api test
yarn workspace @tx5dr/plugin-api smoke:pack
yarn workspace @tx5dr/web test
```

For a relevant development validation or bug reproduction, explicitly select
`yarn test:station --case <case>` or the native/codec
`yarn workspace @tx5dr/server test:station-integration` checks. These are not
part of the full unit suite or routine CI.

Native-module, packaging, platform, and real-radio claims require evidence from
the relevant runtime or artifact; mock tests alone are not sufficient.

## Task-Specific Guidance

Repository skills under `.agents/skills` provide detailed procedures only when
the task matches them:

- `tx5dr-development`: application features and fixes across UI, server,
  contracts, persistence, desktop app (Tauri + supervisor), plugins, and
  radio/audio; hardware-specific boundaries are loaded only when relevant.
- `tx5dr-plugin-api-change`: public Plugin API, Host boundary, scaffold,
  marketplace, generated docs, and npm compatibility.
- `tx5dr-release`: coordinated Host stable/nightly publication, product checks,
  publication recovery and cleanup, plus separate APK/npm/site release boundaries.

Maintained engineering documents are indexed in `docs/README.md`.
