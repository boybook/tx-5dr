// Runtime app layouts for every product that ships the TX-5DR server.
//
// `scripts/stage-runtime-app.mjs` stages one canonical bundled app directory
// (server + workers, Host contracts, builtin plugins, web, resources and an
// allowlisted native node_modules) for any artifact below. The table is the
// only place artifacts differ: each product then adds its own thin layer
// (Tauri: portable Node and signing; Linux: system files and fpm; Android:
// tar.gz; Docker: COPY into the runtime image).
import fs from 'node:fs';
import path from 'node:path';

/**
 * - `components`: optional workspaces bundled next to the server.
 *   `client-tools` provides `packages/client-tools/src/{proxy,remote-gateway}.js`;
 *   `desktop-supervisor` provides `packages/desktop-supervisor/dist/{index,nativeRuntime}.js`.
 * - `webDir`: where the Vite web bundle goes, relative to the app root.
 * - `resourcesDir`: where `models/`, `licenses/` and `README.txt` go, relative
 *   to the app root (`..` for Tauri, whose resources sit beside `app/`).
 * - `stripAppImageConflicts`: on Linux, drop the libstdc++ shipped by wsjtx-lib
 *   and the onnxruntime CUDA/TensorRT providers, which linuxdeploy cannot bundle.
 *   Products without linuxdeploy keep them as they always have.
 */
export const RUNTIME_ARTIFACTS = {
  // Desktop App resources (packages/tauri-app/src-tauri/staged-resources/app).
  tauri: {
    components: ['client-tools', 'desktop-supervisor'],
    webDir: 'packages/web/dist',
    resourcesDir: '..',
    stripAppImageConflicts: true,
  },
  // deb/rpm: /usr/share/tx5dr. nginx serves /usr/share/tx5dr/web; systemd starts
  // packages/server/dist/scripts/server-launcher.js.
  linux: {
    components: [],
    webDir: 'web',
    resourcesDir: 'resources',
    stripAppImageConflicts: false,
  },
  // Android bridge runtime (/opt/tx5dr/current): the app starts server-launcher.js
  // and client-tools proxy.js with STATIC_DIR=packages/web/dist.
  android: {
    components: ['client-tools'],
    webDir: 'packages/web/dist',
    resourcesDir: 'resources',
    stripAppImageConflicts: false,
  },
  // Docker image (/app): nginx serves /app/packages/web/dist; supervisord starts
  // packages/server/dist/scripts/server-launcher.js.
  docker: {
    components: [],
    webDir: 'packages/web/dist',
    resourcesDir: 'resources',
    stripAppImageConflicts: false,
  },
};

export const BUNDLE_MANIFEST_FILE = 'bundle-manifest.json';

export function getRuntimeArtifact(name) {
  const artifact = RUNTIME_ARTIFACTS[name];
  if (!artifact) {
    throw new Error(`Unknown runtime artifact "${name}" (expected ${Object.keys(RUNTIME_ARTIFACTS).join(', ')})`);
  }
  return artifact;
}

/** Reads `bundle-manifest.json` from a bundled app directory, or null for unbundled layouts. */
export function readBundleManifest(appRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(appRoot, BUNDLE_MANIFEST_FILE), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Files every artifact's app root must contain, derived from its layout.
 * Resources staged outside the app root (Tauri) are checked by their product.
 */
export function requiredRuntimeFiles(layout) {
  const files = [
    'package.json',
    'packages/server/package.json',
    'packages/server/dist/index.js',
    'packages/server/dist/generated/buildInfo.json',
    'packages/server/dist/scripts/check-native-modules.js',
    'packages/server/dist/scripts/server-launcher.js',
    'packages/server/dist/scripts/update-cli.js',
    'node_modules/@tx5dr/contracts/package.json',
    'node_modules/@tx5dr/contracts/dist/index.js',
    'node_modules/@tx5dr/core/package.json',
    'node_modules/@tx5dr/core/dist/index.js',
    'node_modules/@tx5dr/plugin-api/package.json',
    'node_modules/@tx5dr/plugin-api/dist/index.js',
    'node_modules/@tx5dr/plugin-api/dist/ui.css',
    'node_modules/@tx5dr/builtin-plugins/package.json',
    'node_modules/@tx5dr/builtin-plugins/dist/index.js',
    `${layout.webDir}/index.html`,
  ];
  if (layout.components.includes('client-tools')) {
    files.push(
      'packages/client-tools/package.json',
      'packages/client-tools/src/proxy.js',
      'packages/client-tools/src/remote-gateway.js',
    );
  }
  if (layout.components.includes('desktop-supervisor')) {
    files.push(
      'packages/desktop-supervisor/package.json',
      'packages/desktop-supervisor/dist/index.js',
      'packages/desktop-supervisor/dist/nativeRuntime.js',
    );
  }
  if (!layout.resourcesDir.startsWith('..')) {
    files.push(
      `${layout.resourcesDir}/models/deepcw/model.onnx`,
      `${layout.resourcesDir}/models/deepcw/model.onnx.json`,
    );
  }
  return files;
}
