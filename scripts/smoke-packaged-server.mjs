import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  auditPackagedApp,
  copyAppRootToIsolatedTempDir,
  copyResourcesToIsolatedTempDir,
  readBundleManifest,
} from './app-packaging-audit.mjs';

const inputRoot = path.resolve(process.argv[2]);
const inputNode = process.argv[3] ? path.resolve(process.argv[3]) : process.execPath;
const identity = JSON.parse(await fs.readFile(path.join(inputRoot, 'packages/server/dist/generated/buildInfo.json'), 'utf8'));
if (process.env.SOURCE_SHA && identity.commit !== process.env.SOURCE_SHA) {
  throw new Error('Packaged source identity mismatch');
}

const hasPackagedSupervisor = fsSync.existsSync(
  path.join(inputRoot, 'packages/desktop-supervisor/dist/nativeRuntime.js'),
);
// Every product staged by `stage-runtime-app.mjs` carries bundle-manifest.json
// naming its artifact (tauri, linux, android, docker) and components.
const bundleManifest = readBundleManifest(inputRoot);
const isDesktopApp = bundleManifest
  ? bundleManifest.artifact === 'tauri'
  : identity.distribution === 'app' || (!identity.distribution && hasPackagedSupervisor);
const isBundled = Boolean(bundleManifest) || isDesktopApp;
// Bundled app roots other than Tauri resources (Linux, Android, Docker).
const isBundledAppRoot = isBundled && !isDesktopApp;
const hasClientTools = bundleManifest
  ? bundleManifest.components.includes('client-tools')
  : isDesktopApp;

/**
 * Verify no ancestor directory above `dir` contains a `node_modules` directory,
 * guaranteeing Node cannot silently fall back to the monorepo root `node_modules`.
 */
function assertNoAncestorNodeModules(dir) {
  let cursor = path.dirname(path.resolve(dir));
  while (true) {
    const nm = path.join(cursor, 'node_modules');
    if (fsSync.existsSync(nm)) {
      throw new Error(
        `Isolated smoke directory "${dir}" has an ancestor node_modules at "${nm}"; `
        + 'this could mask missing packaged dependencies.',
      );
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

async function allocateLoopbackPort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

/**
 * Verifies every packaged server worker bundle loads cleanly in isolation
 * (no ERR_MODULE_NOT_FOUND, SyntaxError, ReferenceError, or missing native addon).
 */
async function smokeServerWorkers(appRoot, nodeBin, env) {
  const serverDist = path.join(appRoot, 'packages', 'server', 'dist');
  const workerFiles = (await fs.readdir(serverDist))
    .filter((name) => name.endsWith('-worker-entry.js'))
    .sort();

  if (workerFiles.length === 0) {
    throw new Error(`No packaged worker entries found in ${serverDist}`);
  }

  for (const workerFile of workerFiles) {
    const workerPath = path.join(serverDist, workerFile);
    // 1. Fast syntax check
    execFileSync(nodeBin, ['--check', workerPath], { stdio: 'pipe' });

    // 2. Real isolated child-process boot check with IPC channel
    await new Promise((resolve, reject) => {
      let stderr = '';
      let settled = false;
      const workerTemp = fsSync.mkdtempSync(path.join(os.tmpdir(), 'tx5dr-worker-smoke-'));
      const child = spawn(nodeBin, [workerPath], {
        cwd: serverDist,
        env: {
          ...env,
          NODE_ENV: 'production',
          TX5DR_REVIEW_DIR: path.join(workerTemp, 'incomplete-qso-review'),
          TX5DR_HAMLIB_GENERATION: 'smoke-test',
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });

      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(aliveTimer);
        try { child.disconnect(); } catch { /* ignore */ }
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        setTimeout(() => {
          try { if (child.exitCode === null) child.kill('SIGKILL'); } catch { /* ignore */ }
          try { fsSync.rmSync(workerTemp, { recursive: true, force: true }); } catch { /* ignore */ }
        }, 200).unref();
        if (err) reject(err);
        else resolve();
      };

      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-4000); });
      child.on('message', (msg) => {
        // cw-decoder-worker sends { type: 'error' } when no modelPath is configured in TX5DR_CW_DECODER_INIT,
        // which still proves the worker module + onnxruntime-node loaded without module-resolution failure.
        if (msg && typeof msg === 'object' && (msg.type === 'ready' || (workerFile === 'cw-decoder-worker-entry.js' && msg.type === 'error'))) {
          finish();
        }
      });
      child.once('error', (err) => finish(err));
      child.once('exit', (code, signal) => {
        if (!settled && code !== 0) {
          finish(new Error(`Packaged worker ${workerFile} crashed on boot (code=${code}, signal=${signal}):\n${stderr}`));
        } else {
          finish();
        }
      });

      // If the worker stays alive for 700ms with zero module/startup error, its top-level imports succeeded.
      const aliveTimer = setTimeout(() => {
        if (/ERR_MODULE_NOT_FOUND|Cannot find module|SyntaxError|ReferenceError/.test(stderr)) {
          finish(new Error(`Packaged worker ${workerFile} emitted startup error:\n${stderr}`));
          return;
        }
        finish();
      }, 700);
    });
  }

  process.stdout.write(`Packaged server workers verified (${workerFiles.length}): ${workerFiles.join(', ')}\n`);
}

/**
 * Verifies desktop-supervisor boots from the isolated temp copy, completes
 * its stdout JSON handshake, serves /health + /stations/manager-url, and
 * exits cleanly via POST /shutdown.
 */
async function smokeIsolatedSupervisor(resourcesDir, nodeBin) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tx5dr-supervisor-isolated-'));
  const entry = path.join(resourcesDir, 'app', 'packages', 'desktop-supervisor', 'dist', 'index.js');
  let stderr = '';
  try {
    const child = spawn(nodeBin, [entry], {
      cwd: path.dirname(entry),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        TX5DR_PACKAGED: '1',
        APP_RESOURCES: resourcesDir,
        NODE_PATH: path.join(resourcesDir, 'app', 'node_modules'),
        TX5DR_CONFIG_DIR: path.join(tmpDir, 'config'),
        TX5DR_DATA_DIR: path.join(tmpDir, 'data'),
        TX5DR_LOGS_DIR: path.join(tmpDir, 'logs'),
        TX5DR_CACHE_DIR: path.join(tmpDir, 'cache'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-4000); });

    const handshake = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Isolated desktop-supervisor handshake timed out\n${stderr}`));
      }, 15_000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const idx = buf.indexOf('\n');
        if (idx >= 0) {
          clearTimeout(timer);
          try {
            resolve(JSON.parse(buf.slice(0, idx).trim()));
          } catch (err) {
            reject(err);
          }
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Isolated desktop-supervisor exited early with code ${code}\n${stderr}`));
      });
    });

    const healthResp = await fetch(`http://127.0.0.1:${handshake.port}/health`, {
      headers: { authorization: `Bearer ${handshake.token}` },
    });
    if (!healthResp.ok) throw new Error(`Isolated supervisor /health returned ${healthResp.status}`);
    const health = await healthResp.json();

    const managerResp = await fetch(`http://127.0.0.1:${handshake.port}/stations/manager-url`, {
      headers: { authorization: `Bearer ${handshake.token}` },
    });
    if (!managerResp.ok) throw new Error(`Isolated supervisor /stations/manager-url returned ${managerResp.status}`);

    await fetch(`http://127.0.0.1:${handshake.port}/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${handshake.token}` },
    });
    await new Promise((resolve) => {
      child.once('exit', () => resolve());
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 4000);
    });
    process.stdout.write(`Isolated desktop-supervisor handshake & health passed: ${health.buildInfo.version}\n`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}

async function smokeClientTools(appRoot, nodeBin) {
  for (const rel of ['packages/client-tools/src/proxy.js', 'packages/client-tools/src/remote-gateway.js']) {
    const abs = path.join(appRoot, rel);
    execFileSync(nodeBin, ['--check', abs], { stdio: 'pipe' });
  }
  process.stdout.write('Packaged client-tools syntax verified: proxy.js, remote-gateway.js\n');
}

/**
 * Starts the packaged client-tools proxy as the Android app does
 * (tx5dr-android-bridge RuntimeProcessSupport.kt): cwd = app root, a relative
 * `packages/client-tools/src/proxy.js` path, a minimal environment without
 * NODE_PATH, STATIC_DIR = the packaged web bundle and TARGET = the running
 * packaged server. Checks the ready file, the web index, an /api request and
 * a /api/ws WebSocket upgrade through the proxy.
 */
async function smokeClientToolsProxy(appRoot, nodeBin, serverPort) {
  const webDir = bundleManifest?.webDir || 'packages/web/dist';
  const staticDir = path.join(appRoot, ...webDir.split('/'));
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tx5dr-client-tools-smoke-'));
  const readyFile = path.join(temporary, 'client-tools-ready.json');
  const proxyPort = await allocateLoopbackPort();
  let output = '';
  const child = spawn(nodeBin, ['packages/client-tools/src/proxy.js'], {
    cwd: appRoot,
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: temporary,
      NODE_ENV: 'production',
      PORT: String(proxyPort),
      HOST: '127.0.0.1',
      TARGET: `http://127.0.0.1:${serverPort}`,
      STATIC_DIR: staticDir,
      TX5DR_PORT_SCAN_STEPS: '0',
      TX5DR_CLIENT_TOOLS_READY_FILE: readyFile,
      TX5DR_CLIENT_TOOLS_LOG_FILE: path.join(temporary, 'client-tools.log'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  child.stdout.on('data', (data) => { output = (output + data).slice(-8000); });
  child.stderr.on('data', (data) => { output = (output + data).slice(-8000); });
  try {
    let ready = null;
    for (let i = 0; i < 40 && !ready; i += 1) {
      if (child.exitCode !== null) throw new Error(`Packaged client-tools proxy exited: ${child.exitCode}\n${output}`);
      try {
        const state = JSON.parse(await fs.readFile(readyFile, 'utf8'));
        if (state.httpOk || state.error) ready = state;
      } catch { /* starting */ }
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!ready) throw new Error(`Packaged client-tools proxy wrote no ready file\n${output}`);
    if (!ready.httpOk || ready.httpPort !== proxyPort) {
      throw new Error(`Packaged client-tools proxy not ready: ${JSON.stringify(ready)}\n${output}`);
    }
    if (!ready.staticDirExists) throw new Error(`Packaged client-tools STATIC_DIR missing: ${staticDir}`);

    const base = `http://127.0.0.1:${proxyPort}`;
    const index = await fetch(`${base}/`, { signal: AbortSignal.timeout(5000) });
    const indexHtml = await index.text();
    if (!index.ok || !indexHtml.toLowerCase().includes('<html')) {
      throw new Error(`Packaged client-tools did not serve the web index: ${index.status}`);
    }
    const hello = await fetch(`${base}/api/hello`, { signal: AbortSignal.timeout(5000) });
    if (!hello.ok) throw new Error(`Packaged client-tools /api proxy failed: ${hello.status} ${await hello.text()}`);

    if (typeof WebSocket === 'function') {
      await new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/api/ws`);
        const timer = setTimeout(() => { socket.close(); reject(new Error('Packaged client-tools /api/ws upgrade timed out')); }, 5000);
        socket.addEventListener('open', () => { clearTimeout(timer); socket.close(); resolve(); });
        socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`Packaged client-tools /api/ws upgrade failed\n${output}`)); });
      });
    }
    process.stdout.write(`Packaged client-tools proxy verified: web index, /api and /api/ws via ${webDir}\n`);
  } finally {
    child.kill('SIGTERM');
    let timer;
    await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 5000); })]);
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}

/**
 * Loads the bundled `tx5dr update` script (linux/tx5dr-cli.sh) without touching
 * the network: an unknown option is rejected only after every import resolved.
 */
function smokeUpdateCli(appRoot, nodeBin) {
  const script = path.join(appRoot, 'packages/server/dist/scripts/update-cli.js');
  let stderr = '';
  try {
    execFileSync(nodeBin, [script, '--tx5dr-smoke-unknown-option'], {
      cwd: appRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    stderr = String(error.stderr ?? '');
  }
  if (!stderr.includes('Unknown option: --tx5dr-smoke-unknown-option')) {
    throw new Error(`Packaged update-cli.js failed to load:\n${stderr}`);
  }
  process.stdout.write('Packaged update-cli.js loaded\n');
}

// For bundled packages, copy the app (desktop: the entire resources tree) into an
// isolated temp directory outside the git workspace so Node CANNOT accidentally
// resolve missing modules from the monorepo root `node_modules`.
let isolatedResourcesDir = null;
let root = inputRoot;
let node = inputNode;

try {
  if (isDesktopApp) {
    const sourceResourcesDir = path.dirname(inputRoot);
    isolatedResourcesDir = copyResourcesToIsolatedTempDir(sourceResourcesDir, 'tx5dr-isolated-smoke-');
    assertNoAncestorNodeModules(isolatedResourcesDir);
    root = path.join(isolatedResourcesDir, 'app');

    // If caller passed a node binary inside the packaged resources dir, use the isolated copy.
    const relNode = path.relative(sourceResourcesDir, inputNode);
    if (!relNode.startsWith('..') && !path.isAbsolute(relNode)) {
      const candidateNode = path.join(isolatedResourcesDir, relNode);
      if (fsSync.existsSync(candidateNode)) {
        node = candidateNode;
      }
    }

    process.stdout.write(`Running isolated desktop app smoke test in ${isolatedResourcesDir} (zero ancestor node_modules)\n`);
  } else if (isBundledAppRoot) {
    const isolated = copyAppRootToIsolatedTempDir(inputRoot, 'tx5dr-isolated-smoke-');
    isolatedResourcesDir = isolated.tempRoot;
    assertNoAncestorNodeModules(isolatedResourcesDir);
    root = isolated.appRoot;
    process.stdout.write(`Running isolated ${bundleManifest.artifact} runtime app smoke test in ${root} (zero ancestor node_modules)\n`);
  }

  if (isBundled) {
    // 1. AST-based static dependency audit strictly inside isolated appRoot
    const audit = await auditPackagedApp(root);
    process.stdout.write(
      `Isolated AST dependency audit passed (artifact ${audit.artifact}, ${audit.checkedFiles} JS files, `
      + `${audit.checkedSpecifiers} specifiers, ${audit.verifiedWorkers.length} workers)\n`,
    );
  }

  let runtimeEnv = process.env;
  if (isDesktopApp) {
    const require = createRequire(import.meta.url);
    const { buildChildRuntimeEnv } = require(path.join(root, 'packages/desktop-supervisor/dist/nativeRuntime.js'));
    runtimeEnv = buildChildRuntimeEnv({ resourcesRoot: path.dirname(root), triplet: `${process.platform}-${process.arch}` });
  }

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'tx5dr-package-smoke-'));
  const port = await allocateLoopbackPort();
  const token = crypto.randomBytes(32).toString('hex');
  let output = '';
  const serverEntry = path.join(root, 'packages/server/dist/index.js');
  // Linux, Android and Docker start through server-launcher.js (systemd, the
  // Android app, supervisord); the Desktop supervisor starts index.js directly.
  const serverArgs = isBundledAppRoot
    ? [path.join(root, 'packages/server/dist/scripts/server-launcher.js'), serverEntry]
    : [serverEntry];
  const debuggerPath = process.env.TX5DR_SMOKE_DEBUGGER;
  const child = spawn(debuggerPath || node, debuggerPath
    ? ['-accepteula', '-e', '-x', process.env.TX5DR_SMOKE_DUMPS, node, ...serverArgs]
    : serverArgs, {
    cwd: path.join(root, 'packages/server/dist'),
    env: {
      ...runtimeEnv,
      NODE_ENV: 'production',
      PORT: String(port),
      HOST: '127.0.0.1',
      APP_RESOURCES: path.dirname(root),
      TX5DR_CONFIG_DIR: path.join(temporary, 'config'),
      TX5DR_DATA_DIR: path.join(temporary, 'data'),
      TX5DR_CACHE_DIR: path.join(temporary, 'cache'),
      TX5DR_LOGS_DIR: path.join(temporary, 'logs'),
      TX5DR_INTERNAL_SHUTDOWN_TOKEN: token,
      NODE_PATH: path.join(root, 'node_modules'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  child.stdout.on('data', (data) => { output = (output + data).slice(-12000); });
  child.stderr.on('data', (data) => { output = (output + data).slice(-12000); });

  try {
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      if (child.exitCode !== null) throw new Error(`Packaged server exited: ${child.exitCode}\n${output}`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/hello`, { signal: AbortSignal.timeout(500) });
        if (response.ok) { ready = true; break; }
      } catch { /* startup */ }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!ready) throw new Error(`Packaged server startup timeout\n${output}`);

    if (isBundled) {
      // Verify plugin UI stylesheet resolved via @tx5dr/plugin-api/ui.css
      const cssResp = await fetch(`http://127.0.0.1:${port}/api/plugins/_bridge/ui.css`);
      if (!cssResp.ok) throw new Error(`Plugin UI stylesheet endpoint failed: ${cssResp.status}`);
      const cssBody = await cssResp.text();
      if (!cssBody || cssBody.includes('stylesheet unavailable')) {
        throw new Error('Plugin UI stylesheet resolved empty/unavailable');
      }

      // Authenticate using the server's generated .admin-token and verify all builtin plugins + UI routes
      const adminToken = (await fs.readFile(path.join(temporary, 'config', '.admin-token'), 'utf8')).trim();
      const loginResp = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: adminToken }),
      });
      if (!loginResp.ok) throw new Error(`Admin token login failed: ${loginResp.status}`);
      const loginData = await loginResp.json();
      const jwt = loginData.jwt || loginData.token;
      if (!jwt) throw new Error(`Admin login returned no JWT: ${JSON.stringify(loginData)}`);

      const pluginsResp = await fetch(`http://127.0.0.1:${port}/api/plugins`, {
        headers: { authorization: `Bearer ${jwt}` },
      });
      if (!pluginsResp.ok) throw new Error(`/api/plugins returned ${pluginsResp.status}`);
      const pluginsData = await pluginsResp.json();
      const pluginsList = Array.isArray(pluginsData.plugins) ? pluginsData.plugins : [];
      const pluginNames = new Set(pluginsList.map((p) => p.name));
      for (const requiredPlugin of ['standard-qso', 'wavelog-sync', 'lotw-sync', 'clublog-sync', 'qrz-sync', 'no-reply-memory-filter']) {
        if (!pluginNames.has(requiredPlugin)) {
          throw new Error(`Missing expected builtin plugin "${requiredPlugin}" (loaded: ${[...pluginNames].join(', ')})`);
        }
      }

      // Verify builtin plugin UI static file serving (proves per-plugin import.meta.url dirPath works)
      const uiResp = await fetch(`http://127.0.0.1:${port}/api/plugins/wavelog-sync/ui/settings.html?callsign=N0CALL`, {
        headers: { authorization: `Bearer ${jwt}` },
      });
      if (!uiResp.ok) throw new Error(`Builtin plugin UI route failed: ${uiResp.status} ${await uiResp.text()}`);
      const uiHtml = await uiResp.text();
      if (!uiHtml.toLowerCase().includes('<html')) {
        throw new Error('Builtin plugin UI route did not return HTML');
      }

      process.stdout.write(`Packaged builtin plugins (${pluginsList.length}) & UI static assets verified\n`);
    }

    // Android starts client-tools itself; the Desktop App starts it through the
    // supervisor, which smokeIsolatedSupervisor covers.
    if (isBundledAppRoot && hasClientTools) {
      await smokeClientToolsProxy(root, node, port);
    }

    const response = await fetch(`http://127.0.0.1:${port}/api/system/internal/prepare-shutdown`, {
      method: 'POST',
      headers: { 'x-tx5dr-internal-token': token },
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) throw new Error(`Packaged server shutdown preparation failed: ${response.status}`);
    process.stdout.write(`Packaged server startup and persistence drain passed: ${identity.version} ${identity.commit}\n`);
  } finally {
    child.kill('SIGTERM');
    let timer;
    await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 45000); })]);
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }

  if (isBundled) {
    // Run the packaged native module preflight script directly from the isolated bundle
    const preflightOut = execFileSync(node, [path.join(root, 'packages/server/dist/scripts/check-native-modules.js')], {
      cwd: root,
      env: { ...process.env, ...runtimeEnv, NODE_PATH: path.join(root, 'node_modules') },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    if (!preflightOut.includes('DONE')) {
      throw new Error(`check-native-modules.js did not complete:\n${preflightOut}`);
    }
    const okCount = preflightOut.split('\n').filter((line) => line.startsWith('OK:')).length;
    process.stdout.write(`Packaged check-native-modules.js preflight passed (${okCount} modules OK)\n`);

    // Verify Host contract ESM imports (@tx5dr/plugin-api, @tx5dr/contracts, @tx5dr/core)
    // resolve strictly from isolated app/node_modules
    execFileSync(node, ['--input-type=module', '-e', `
      for (const spec of ['@tx5dr/contracts', '@tx5dr/core', '@tx5dr/plugin-api', '@tx5dr/plugin-api/toolkit', '@tx5dr/plugin-api/ft8', '@tx5dr/builtin-plugins']) {
        await import(spec);
      }
      console.log('Packaged Host contract ESM imports verified');
    `], {
      cwd: root,
      env: { ...process.env, ...runtimeEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    // Verify all forked server workers load cleanly in isolation
    await smokeServerWorkers(root, node, { ...process.env, ...runtimeEnv, NODE_PATH: path.join(root, 'node_modules') });

    smokeUpdateCli(root, node);
    if (hasClientTools) {
      await smokeClientTools(root, node);
    }
    if (isDesktopApp) {
      // Verify desktop-supervisor from the isolated temp copy
      await smokeIsolatedSupervisor(isolatedResourcesDir, node);
    }
  } else {
    // Unbundled trees (a development checkout) keep unbundled lazy imports
    process.stdout.write(execFileSync(node, ['--input-type=module', '-e', `
      for (const name of ['mqtt', 'fast-jwt']) {
        await import(name);
        console.log('Packaged lazy import passed: ' + name);
      }
    `], {
      cwd: path.join(root, 'packages/server/dist'),
      env: { ...process.env, ...runtimeEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }));
  }

  // Image Radio natives must load from the product's own module tree: evaluate the
  // check inside the packaged server directory, with the node binary under test.
  const imageRadioCheck = await fs.readFile(fileURLToPath(new URL('./smoke-image-radio.cjs', import.meta.url)), 'utf8');
  process.stdout.write(execFileSync(node, ['-e', imageRadioCheck], {
    cwd: path.join(root, 'packages/server/dist/scripts'),
    env: { ...process.env, ...runtimeEnv, NODE_PATH: path.join(root, 'node_modules') },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }));
} finally {
  if (isolatedResourcesDir) {
    await fs.rm(isolatedResourcesDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}
