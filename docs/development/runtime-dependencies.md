# Runtime dependency sources

Committed manifests and `yarn.lock` must install from a standalone TX-5DR checkout.
CI runners, Docker build contexts and packaged consumers have no sibling protocol
library checkouts. Local `portal:` links are temporary development overrides and
must stay out of shared branches.

Prefer a registry version that contains every required public API. If a dependency
has required changes that are not yet released, pin its full Git commit. Its pack
hook must produce the ESM, CommonJS and declaration entries named in `exports`;
neither a developer's existing `dist` directory nor a CI checkout of a moving branch
may supply those files. Replace the Git pin with a verified registry version when
that version is published.

`tci-client-node` is currently pinned this way because the registry release does
not yet include the Line Out dialect and parameter controls used by TX-5DR. The
library owns compilation through `prepack`; TX-5DR owns the dependency reference
and Yarn lockfile. Publishing that library is a separate operation.

After local portal testing, restore the shared dependency reference and regenerate
the lockfile with the repository's pinned Yarn version. Validate dependency changes
in a fresh source export without sibling checkouts or pre-existing `node_modules`:

```sh
yarn install --immutable
yarn build
yarn test:tci-controls-integration
```

The install must preserve the lockfile. Verify public entries from the installed
package, including `tci-client-node/controls` and `tci-client-node/testing`, before
relying on source-level tests. CI uses immutable installs and Yarn 4 configuration
such as `YARN_HTTP_TIMEOUT`; dependency errors must not trigger lockfile rewrites
or obsolete dependency repair scripts.

Packaged startup checks must use an environment meeting the distributed native
libraries' requirements (currently GLIBC 2.38 and GLIBCXX 3.4.32). Linux build
runners use Ubuntu 24.04; Android PRoot and Docker use Debian 13. Linux hosts
must meet these runtime-library requirements before starting the app. The
installer does not add a newer Debian repository to upgrade system libraries
across distribution versions. Windows audify retains its source-build
policy for the existing WASAPI patch.

The Windows audify patch releases the WASAPI device enumerator before COM
uninitialization. Reversing that order can unload `MMDevApi.dll` before its
interface is released during garbage collection, crashing even without an
open audio stream. Windows CI exercises repeated enumeration and collection
as well as full packaged server startup.

## Validation and diagnostic dependencies

Contracts use Zod 4. Nested configuration defaults that must be parsed use
`prefault`, so legacy files receive the same field defaults as explicit empty
objects. HTTP schemas use Zod's native JSON Schema conversion with draft-07
and input semantics for request bodies; handlers still perform the authoritative
Zod parse, including refinements. Configuration patch schemas remove top-level
default wrappers before making fields optional; an omitted patch field must
never overwrite existing settings with a creation default. Consumers must use `ZodError.issues` for
validation details. The serialized request and configuration formats are
independent of Zod's TypeScript API.

Root resolutions constrain legacy upstream pins for Babel, Busboy, XML parsing,
minimatch, temporary files, UUID and CMake tooling. Remove a constraint when its
parent accepts a fixed version and an immutable install and dependency audit
confirm that the obsolete branch is absent. CMake 8 keeps native builds on tar 7;
validate source builds as well as prebuilt native loading when changing it.

Use `yarn workspace @tx5dr/server profile:cpu` or `profile:heap` for Node's native
CPU and allocation profiles. These replace the unmaintained Clinic toolchain;
they write standard `.cpuprofile` and `.heapprofile` files on process exit for
inspection in developer tools. They do not reproduce Clinic's HTML reports or
Bubbleprof's async graph.

## Desktop app bundling and isolated dependency audit

Desktop App builds (`scripts/prepare-app-resources.mjs`) bundle pure-JS runtime
code with `esbuild` and stage `app/node_modules` via a strict dependency-graph
allowlist rather than copying and pruning the monorepo `node_modules` tree. This
eliminates duplicate workspace copies and keeps the packaged file count low for
cross-platform installers (especially Windows NSIS extraction and antivirus scans).

- **Bundled runtime entrypoints**:
  - `@tx5dr/server` (`packages/server/dist/index.js`, all auto-discovered
    `*-worker-entry.js` files emitted flat in `packages/server/dist/` alongside
    shared `chunk-*.js` files, standalone `scripts/check-native-modules.js`, and
    copied `generated/buildInfo.json`).
  - `@tx5dr/desktop-supervisor` (`dist/index.js` and `dist/nativeRuntime.js`, CJS).
  - `@tx5dr/client-tools` (`src/proxy.js` and `src/remote-gateway.js`, ESM).
  - Host plugin contracts live only in `app/node_modules/@tx5dr/{contracts,core,plugin-api,builtin-plugins}`
    (single canonical copy; no duplicates under `app/packages/`). Each active
    built-in plugin is bundled at `dist/<plugin>/index.js` with its `ui/`
    directory preserved so `path.dirname(fileURLToPath(import.meta.url))` always
    locates its own static UI assets.
- **Automatic externalization**:
  - `prepare-app-resources.mjs` walks `dependencies` and `optionalDependencies`
    across the runtime workspaces and automatically marks any package external if
    it (or any transitive dependency) contains native/binary files (`.node`,
    `.dylib`, `.dll`, `.so*`, `.wasm`, `.onnx`, `prebuilds/`, or `binding.gyp`).
  - Dynamic `import(moduleName)` preflight targets declared in `NATIVE_MODULES`
    (`packages/server/src/scripts/check-native-modules.ts`) are read directly and
    externalized automatically.
  - Only the transitive closure of external packages (plus explicitly justified
    shared test contracts such as `pngjs`) is copied into `app/node_modules`, with
    foreign-platform prebuilds removed.
- **Zero-ancestor-leakage verification**:
  - `scripts/app-packaging-audit.mjs` runs at the end of `prepare-app-resources.mjs`
    and again inside `scripts/smoke-packaged-server.mjs`. It parses emitted JS
    bundles via `esbuild` AST scanning and asserts every non-builtin, non-optional
    specifier resolves strictly inside `app/node_modules` (never escaping to an
    ancestor `node_modules`).
  - For Desktop App artifacts, `scripts/smoke-packaged-server.mjs` copies
    `resources/{app,bin,models}` into an isolated `os.tmpdir()` directory outside
    the repository tree (asserting no ancestor `node_modules` exists), then runs
    the AST audit, boots the packaged server, verifies all built-in plugins and
    UI routes, executes `check-native-modules.js`, checks Host contract ESM
    imports, forks every `*-worker-entry.js`, verifies `client-tools` and
    `desktop-supervisor` handshake/health, and runs `smoke-image-radio.cjs`.
- **Adding new modules, workers, or disk assets**:
  - Always declare new runtime dependencies in the owning workspace's
    `dependencies` (never rely on hoisted transitive packages).
  - Name any new forked server worker `*-worker-entry.ts` and resolve it as a
    sibling of `import.meta.url` so bundling and unbundled development stay aligned.
  - Run the local isolation check after dependency or packaging edits:

```sh
yarn build
node scripts/prepare-app-resources.mjs
node scripts/smoke-packaged-server.mjs \
  packages/tauri-app/src-tauri/staged-resources/app \
  packages/tauri-app/src-tauri/staged-resources/bin/<platform>-<arch>/node
node --test scripts/tests/app-packaging-audit.test.mjs
```
