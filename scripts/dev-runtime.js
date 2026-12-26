const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const mode = process.argv[2] || process.env.TX5DR_DEV_MODE || 'web';
if (!['web', 'app'].includes(mode)) {
  console.error(`Unknown mode: ${mode}`);
  process.exit(1);
}

const PROJECT_ROOT = path.resolve(__dirname, '..');
const LOCAL_MARKETPLACE_PLUGIN_DIR = path.join(PROJECT_ROOT, '.dev', 'plugins');
const DEFAULT_SERVER_PORT = 4000;
const DEFAULT_WEB_PORT = 8076;
let turboChild = null;
let shuttingDown = false;
let selectedServerPort = Number(process.env.PORT || DEFAULT_SERVER_PORT);
let selectedWebPort = Number(process.env.WEB_PORT || process.env.TX5DR_WEB_DEV_PORT || DEFAULT_WEB_PORT);
const serverReadyFile = process.env.TX5DR_SERVER_READY_FILE
  || path.join(os.tmpdir(), `tx5dr-server-ready-${process.pid}.json`);
const hasExplicitServerPort = Boolean(process.env.PORT && process.env.PORT.trim());
const strictServerPort = process.env.TX5DR_SERVER_PORT_STRICT === '1'
  || ['0', 'false', 'no', 'off'].includes(String(process.env.TX5DR_SERVER_PORT_AUTO || '').toLowerCase());
if (!Number.isInteger(selectedServerPort) || selectedServerPort <= 0 || selectedServerPort > 65535) {
  selectedServerPort = DEFAULT_SERVER_PORT;
}
if (!Number.isInteger(selectedWebPort) || selectedWebPort <= 0 || selectedWebPort > 65535) {
  selectedWebPort = DEFAULT_WEB_PORT;
}

function isPortFree(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

async function findFreePort(start, maxStep = 50, host = '0.0.0.0', avoid) {
  const avoidSet = new Set(Array.isArray(avoid) ? avoid : avoid ? [avoid] : []);
  for (let i = 0; i <= maxStep; i += 1) {
    const candidate = start + i;
    if (avoidSet.has(candidate)) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(candidate, host)) {
      return candidate;
    }
  }
  throw new Error(`No free web port found from ${start} to ${start + maxStep}`);
}

function terminate(child, signal = 'SIGTERM') {
  if (!child || child.killed) return;
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
}

function withPreserveSymlinks(nodeOptions = '') {
  const flags = new Set(String(nodeOptions).split(/\s+/).filter(Boolean));
  flags.add('--preserve-symlinks');
  return Array.from(flags).join(' ');
}

// The desktop supervisor reads the Host build identity from the server package
// export (`dist/generated/buildInfo.json`, a verbatim tsc copy of the canonical
// source file). Dev does not build the server, so mirror the canonical file
// instead of gating the Tauri window on a full server build.
function syncServerBuildInfoForSupervisor() {
  const source = path.join(PROJECT_ROOT, 'packages', 'server', 'src', 'generated', 'buildInfo.json');
  const target = path.join(PROJECT_ROOT, 'packages', 'server', 'dist', 'generated', 'buildInfo.json');
  const content = fs.readFileSync(source);
  try {
    if (fs.readFileSync(target).equals(content)) return;
  } catch {
    // Missing on a fresh checkout.
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  console.log('[dev-runtime] Synced server build info for the desktop supervisor');
}

async function startTurbo() {
  const pluginDirectory = process.env.TX5DR_PLUGINS_DIR
    || (fs.existsSync(LOCAL_MARKETPLACE_PLUGIN_DIR) ? LOCAL_MARKETPLACE_PLUGIN_DIR : null);
  selectedServerPort = hasExplicitServerPort
    ? selectedServerPort
    : strictServerPort
      ? selectedServerPort
      : await findFreePort(selectedServerPort, 50, '0.0.0.0');
  selectedWebPort = await findFreePort(selectedWebPort, 50, '0.0.0.0', selectedServerPort);
  const selectedAppGatewayPort = mode === 'app'
    ? await findFreePort(
        Number(process.env.TX5DR_APP_GATEWAY_PORT || (selectedWebPort + 1)),
        50,
        '0.0.0.0',
        [selectedServerPort, selectedWebPort],
      )
    : null;
  // The supervisor owns the gateway ready file and the backend reads it to
  // announce the active browser port. Share that path and the internal control
  // token with both processes so the external dev server behaves like the
  // packaged one.
  const networkAccessFile = mode === 'app'
    ? process.env.TX5DR_NETWORK_ACCESS_FILE
      || path.join(os.tmpdir(), `tx5dr-network-access-${process.pid}.json`)
    : null;
  const internalShutdownToken = mode === 'app'
    ? process.env.TX5DR_INTERNAL_SHUTDOWN_TOKEN || crypto.randomBytes(32).toString('hex')
    : null;
  if (mode === 'app') {
    syncServerBuildInfoForSupervisor();
  }
  try {
    fs.unlinkSync(serverReadyFile);
  } catch {
    // No stale ready file to remove.
  }
  console.log(`[dev-runtime] Mode: ${mode}`);
  console.log(`[dev-runtime] Server port: ${selectedServerPort}${hasExplicitServerPort ? ' (explicit)' : strictServerPort ? ' (strict)' : ''}`);
  console.log(`[dev-runtime] Web dev server port (Vite HMR): ${selectedWebPort}`);
  if (selectedAppGatewayPort) {
    console.log(`[dev-runtime] Desktop app gateway port: ${selectedAppGatewayPort}`);
  }
  if (networkAccessFile) {
    console.log(`[dev-runtime] Gateway network access file: ${networkAccessFile}`);
  }
  console.log(`[dev-runtime] Server ready file: ${serverReadyFile}`);
  console.log(`[dev-runtime] rtc-data-audio UDP port: ${process.env.RTC_DATA_AUDIO_UDP_PORT || '50110'}`);
  if (pluginDirectory) {
    console.log(`[dev-runtime] Plugin directory: ${path.resolve(pluginDirectory)}`);
  }

  // Preserve Turbo's dependency graph so workspace packages are built before
  // the server and desktop supervisor import their dist entrypoints.
  const args = [
    'turbo',
    'run',
    'dev',
    '--env-mode=loose',
    '--concurrency=20',
    '--filter=!@tx5dr/client-tools',
  ];
  if (mode === 'web') {
    args.push('--filter=!@tx5dr/tauri-app', '--filter=!@tx5dr/desktop-supervisor');
  }

  const env = {
    ...process.env,
    PORT: String(selectedServerPort),
    TX5DR_BACKEND_TARGET: `http://127.0.0.1:${selectedServerPort}`,
    TX5DR_SERVER_READY_FILE: serverReadyFile,
    TX5DR_SERVER_PORT_AUTO: process.env.TX5DR_SERVER_PORT_AUTO || (hasExplicitServerPort ? '0' : '1'),
    TX5DR_SERVER_PORT_SCAN_STEPS: process.env.TX5DR_SERVER_PORT_SCAN_STEPS || '50',
    TX5DR_DEV_NODE_PATH: process.env.TX5DR_DEV_NODE_PATH || process.execPath,
    WEB_PORT: String(selectedWebPort),
    TX5DR_WEB_DEV_PORT: String(selectedWebPort),
    ...(mode === 'app'
      ? {
          TX5DR_APP_GATEWAY_PORT: String(selectedAppGatewayPort),
          TX5DR_RUNTIME_MANAGEMENT: 'app',
          EMBEDDED: 'true',
          TX5DR_NETWORK_ACCESS_FILE: networkAccessFile,
          TX5DR_INTERNAL_SHUTDOWN_TOKEN: internalShutdownToken,
        }
      : {}),
    RTC_DATA_AUDIO_UDP_PORT: process.env.RTC_DATA_AUDIO_UDP_PORT || '50110',
    RTC_DATA_AUDIO_ICE_UDP_MUX: process.env.RTC_DATA_AUDIO_ICE_UDP_MUX || '1',
    ...(pluginDirectory
      ? {
          TX5DR_PLUGINS_DIR: path.resolve(pluginDirectory),
        }
      : {}),
    NODE_OPTIONS: withPreserveSymlinks(process.env.NODE_OPTIONS),
  };

  turboChild = spawn('yarn', args, {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    env,
    shell: true,
  });

  turboChild.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}

function installSignalHandlers() {
  const handler = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    terminate(turboChild, signal);
    setTimeout(() => process.exit(0), 200);
  };

  process.on('SIGINT', handler);
  process.on('SIGTERM', handler);
}

(async () => {
  try {
    installSignalHandlers();
    await startTurbo();
  } catch (error) {
    console.error(`[dev-runtime] ${error instanceof Error ? error.message : String(error)}`);
    terminate(turboChild, 'SIGTERM');
    process.exit(1);
  }
})();
