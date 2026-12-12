import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  slots: { type: 'string' },
  frames: { type: 'string', default: '16' },
  'interval-ms': { type: 'string', default: '0' },
  'hold-ms': { type: 'string', default: '0' },
  'web-dist': { type: 'string' },
  help: { type: 'boolean' },
} });

if (values.help) {
  process.stdout.write(`Usage: yarn test:decode-replay [--slots COUNT] [--frames COUNT]
  --interval-ms MS   Pace live updates instead of syncing history as a batch
  --hold-ms MS       Keep the main window open after replay for inspection
  --web-dist DIR     Use a prebuilt Web frontend (default: packages/web/dist)

Requires macOS and prebuilt server, supervisor, Web frontend and Tauri debug app.
`);
} else {
  await run();
}

function makePackets(slots, framesPerSlot, schema) {
  const slotMs = 15_000;
  const historyEnd = Math.floor(Date.now() / slotMs) * slotMs;
  const timestamp = new Date().toISOString();
  let lastCallsign;
  const packets = Array.from({ length: slots }, (_, index) => {
    const startMs = historyEnd - (slots - index) * slotMs;
    const endMs = startMs + slotMs;
    const frames = Array.from({ length: framesPerSlot }, (_, i) => {
      const number = index * framesPerSlot + i;
      const letters = [676, 26, 1].map(divisor => String.fromCharCode(65 + Math.floor(number / divisor) % 26)).join('');
      const callsign = `K${1 + Math.floor(number / 17_576) % 9}${letters}`;
      if (i === 0) lastCallsign = callsign;
      const grid = `FN${10 + i % 80}`;
      return {
        message: `CQ ${callsign} ${grid}`, snr: -22 + (i * 7 + index * 3) % 41,
        dt: ((i * 3 + index) % 15 - 7) / 10,
        freq: 230 + Math.round(i * 2550 / Math.max(1, framesPerSlot - 1)),
        confidence: 1,
        logbookAnalysis: {
          callsign, grid, prefix: 'K', dxccId: 291, dxccEntity: 'United States',
          dxccStatus: 'current', isNewCallsign: i % 3 !== 0, isNewGrid: i % 4 !== 0,
          isNewDxccEntity: false, isNewBandDxccEntity: false, isConfirmedDxcc: true,
        },
      };
    });
    return JSON.stringify(schema.parse({
      type: 'slotPackUpdated', timestamp,
      data: {
        slotId: `FT8-${startMs / slotMs}-${startMs}`, startMs, endMs, frames,
        stats: {
          totalDecodes: 1, successfulDecodes: 1, totalFramesBeforeDedup: frames.length,
          totalFramesAfterDedup: frames.length, lastUpdated: endMs, updateSeq: 1,
        },
        decodeHistory: [{ windowIdx: 0, timestamp: endMs, frameCount: frames.length, processingTimeMs: 300, decodeDepth: 3, decodeStage: 50 }],
        frequencyContext: { frequency: 14_074_000, mode: 'FT8', band: '20m', radioMode: 'USB' },
      },
    }));
  });
  return { packets, lastCallsign };
}

// The page reports receive counts and the last virtual row. Replay itself uses
// the normal WebSocket connection and leaves application state ownership intact.
function observationScript(lastCallsign) {
  return `<script>
localStorage.setItem('tx5dr-language', 'en');
localStorage.setItem('spectrum-display-collapsed', 'true');
const NativeWebSocket = window.WebSocket;
let syncing = false, historyPackets = 0, received = 0;
window.WebSocket = class extends NativeWebSocket {
  constructor(...args) {
    super(...args);
    this.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') return;
      const header = data.slice(0, 160);
      if (header.includes('"slotPacksReset"')) {
        syncing = JSON.parse(data).data.phase === 'start';
        if (syncing) historyPackets = 0;
      } else if (header.includes('"slotPackUpdated"')) {
        if (syncing) historyPackets++;
        received++;
      }
    });
  }
};
const timer = setInterval(async () => {
  if (!document.body?.textContent.includes('Station Dummy')) return;
  const indices = [...document.querySelectorAll('[data-index]')].map(row => Number(row.dataset.index));
  const latestVisible = document.body.textContent.includes(${JSON.stringify(lastCallsign)});
  const response = await fetch('/__decode-replay', { method: 'POST', body: JSON.stringify({
    syncing, historyPackets, received, latestVisible, largestIndex: Math.max(-1, ...indices),
  }) }).catch(() => null);
  if (response?.status === 205) clearInterval(timer);
}, 100);
</script>`;
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function serveReplay({ stationUrl, webDist, WebSocket, WebSocketServer, lastCallsign, onObservation }) {
  const connections = new Set();
  let target;
  let replaying = false;
  let complete = false;
  const mimeTypes = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  const pageScript = observationScript(lastCallsign);
  const frontend = createServer(async (req, res) => {
    const path = new URL(req.url, stationUrl).pathname;
    if (path === '/__decode-replay' && req.method === 'POST') {
      let data = '';
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 2048) {
          res.writeHead(413).end();
          return;
        }
      }
      try {
        onObservation(JSON.parse(data));
        res.writeHead(complete ? 205 : 204).end();
      } catch {
        res.writeHead(400).end();
      }
      return;
    }
    const file = join(webDist, path === '/' ? 'index.html' : path);
    if (file.startsWith(webDist + sep)) {
      try {
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': mimeTypes[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(path === '/' ? body.toString('utf8').replace('</head>', pageScript + '</head>') : body);
        return;
      } catch {}
    }
    res.writeHead(404).end();
  });
  const relay = createServer((req, res) => {
    const upstream = request(new URL(req.url, stationUrl), { method: req.method, headers: req.headers });
    upstream.on('response', response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  const websocketServer = new WebSocketServer({ noServer: true });
  relay.on('upgrade', (req, socket, head) => {
    if (req.url !== '/api/ws') return socket.destroy();
    websocketServer.handleUpgrade(req, socket, head, downstream => {
      const forwarded = ['origin', 'x-forwarded-host', 'x-forwarded-proto'];
      const headers = Object.fromEntries(forwarded.filter(name => req.headers[name]).map(name => [name, req.headers[name]]));
      const upstream = new WebSocket(new URL(req.url, stationUrl.replace(/^http/, 'ws')), { headers });
      const pending = [];
      downstream.on('message', (data, binary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary });
        else if (upstream.readyState === WebSocket.CONNECTING) pending.push([data, binary]);
      });
      upstream.on('open', () => {
        for (const [data, binary] of pending.splice(0)) upstream.send(data, { binary });
      });
      upstream.on('message', (data, binary) => {
        if (downstream.readyState !== WebSocket.OPEN) return;
        const header = binary ? '' : data.subarray(0, 160).toString();
        if (header.includes('"serverHandshakeComplete"')) target = downstream;
        if (replaying && (header.includes('"slotPackUpdated"') || header.includes('"slotPacksReset"'))) return;
        downstream.send(data, { binary });
      });
      downstream.on('close', () => { if (target === downstream) target = undefined; upstream.close(); });
      downstream.on('error', () => upstream.close());
      upstream.on('close', () => downstream.close());
      upstream.on('error', () => downstream.close());
    });
  });
  for (const server of [frontend, relay]) server.on('connection', socket => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  const close = () => {
    for (const socket of connections) socket.destroy();
    frontend.close();
    relay.close();
  };
  try {
    const [frontendPort, relayPort] = await Promise.all([listen(frontend), listen(relay)]);
    return {
      frontendPort, relayPort, target: () => target,
      beginReplay: () => { replaying = true; },
      finishObservation: () => { complete = true; },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

function processes() {
  return execFileSync('/bin/ps', ['-axo', 'pid=,rss=,comm='], { encoding: 'utf8' })
    .split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
    .map(([, pid, rss, command]) => ({ pid: Number(pid), rssKiB: Number(rss), binary: command.split('/').at(-1) }));
}

function sampleWebKit(initialPids) {
  return processes().filter(proc => !initialPids.has(proc.pid) && /WebKit\.(WebContent|GPU|Networking)/.test(proc.binary)).map(proc => {
    let physicalBytes = null;
    try {
      const output = execFileSync('/usr/bin/footprint', ['-f', 'bytes', '-p', String(proc.pid)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      const result = output.match(/\bphys_footprint:\s+(\d+) B/);
      if (result) physicalBytes = Number(result[1]);
    } catch {}
    return { ...proc, physicalBytes };
  });
}

async function run() {
  if (process.platform !== 'darwin') throw new Error('Decode replay uses the macOS Tauri debug app');
  if (processes().some(proc => /^(tx5dr-app|TX-5DR)$/i.test(proc.binary))) throw new Error('Close the existing desktop app before starting the isolated replay');
  const intervalMs = Number(values['interval-ms']);
  const slots = Number(values.slots ?? (intervalMs ? 100 : 1000));
  const frames = Number(values.frames);
  const holdMs = Number(values['hold-ms']);
  const { SLOT_PACK_HISTORY_LIMIT, WSSlotPackUpdatedMessageSchema, WSSlotPacksResetMessageSchema, OBSERVABILITY_NOTICE_VERSION } = await import('@tx5dr/contracts');
  const { WebSocket, WebSocketServer } = await import('ws');
  if (![slots, frames, intervalMs, holdMs].every(Number.isSafeInteger) ||
      slots < 1 || slots > SLOT_PACK_HISTORY_LIMIT || frames < 1 || frames > 128 ||
      intervalMs < 0 || holdMs < 0 || slots * intervalMs + holdMs > 420_000) {
    throw new Error(`Use 1–${SLOT_PACK_HISTORY_LIMIT} slots, 1–128 frames and at most 420 s of pacing plus hold`);
  }
  const webDist = await realpath(resolve(values['web-dist'] ?? join(root, 'packages/web/dist')));
  const app = join(root, 'packages/tauri-app/src-tauri/target/debug/tx5dr-app');
  const generateStarted = performance.now();
  const { packets, lastCallsign } = makePackets(slots, frames, WSSlotPackUpdatedMessageSchema);
  const generateMs = performance.now() - generateStarted;
  const artifacts = await mkdtemp(join(tmpdir(), 'tx5dr-decode-replay-'));
  process.stderr.write(`Decode replay artifacts: ${artifacts}\n`);
  const caseId = 'ft8-caller';
  const stationProcess = spawn(process.execPath, ['scripts/station-test.mjs', '--serve', '--case', caseId, '--artifacts', artifacts, '--skip-build'], { cwd: root, stdio: 'ignore' });
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
  const waitFor = async (check, description, durationMs = 20_000) => {
    const end = Date.now() + durationMs;
    do {
      abort.signal.throwIfAborted();
      const value = await check();
      if (value) return value;
      await sleep(50, undefined, { signal: abort.signal });
    } while (Date.now() < end);
    throw new Error(`Timed out waiting for ${description}`);
  };

  let preview;
  let desktop;
  let stopStation;
  let desktopError;
  try {
    const station = await waitFor(async () => {
      if (stationProcess.exitCode !== null) throw new Error('Dummy station exited before startup');
      return readJson(join(artifacts, caseId, 'session.json')).catch(() => null);
    }, 'the isolated Dummy station', 65_000);
    if (!station.tokenFile || station.phase !== 'serving') throw new Error('Dummy station is not serving');
    const token = (await readFile(station.tokenFile, 'utf8')).trim();
    const api = (path, method, body, jwt) => fetch(station.serverUrl + path, {
      method, headers: { 'content-type': 'application/json', ...(jwt && { authorization: 'Bearer ' + jwt }) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    const { jwt } = await (await api('/api/auth/login', 'POST', { token })).json();
    if (!jwt) throw new Error('Dummy station login failed');
    stopStation = () => api('/api/station-test/stop', 'POST', {}, jwt);
    const consent = await api('/api/settings/observability', 'PUT', { enabled: false, noticeVersion: OBSERVABILITY_NOTICE_VERSION }, jwt);
    if (!consent.ok) throw new Error('Could not set observability preferences on the Dummy station');

    let observation;
    preview = await serveReplay({ stationUrl: station.serverUrl, webDist, WebSocket, WebSocketServer, lastCallsign, onObservation: data => { observation = data; } });
    const portProbe = createServer();
    const gatewayPort = await listen(portProbe);
    await new Promise(done => portProbe.close(done));
    const desktopDir = join(artifacts, 'desktop');
    await mkdir(desktopDir);
    const readyFile = join(desktopDir, 'server-ready.json');
    const ready = await readJson(join(station.artifactDir, 'ready.json'));
    await writeFile(readyFile, JSON.stringify({ ...ready, baseUrl: `http://127.0.0.1:${preview.relayPort}`, httpPort: preview.relayPort, requestedPort: preview.relayPort }));
    const initialPids = new Set(processes().map(proc => proc.pid));
    const startupStarted = performance.now();
    desktop = spawn(app, [], {
      cwd: root, stdio: 'ignore',
      env: {
        ...process.env, TX5DR_PROJECT_ROOT: root, TX5DR_DEV_NODE_PATH: process.execPath,
        TX5DR_DEV_EXTERNAL_SERVER: '1', TX5DR_SERVER_READY_FILE: readyFile,
        TX5DR_WEB_DEV_PORT: String(preview.frontendPort), TX5DR_APP_GATEWAY_PORT: String(gatewayPort),
        TX5DR_CONFIG_DIR: join(station.artifactDir, 'config'), TX5DR_DATA_DIR: join(desktopDir, 'data'),
        TX5DR_LOGS_DIR: join(desktopDir, 'logs'), TX5DR_CACHE_DIR: join(desktopDir, 'cache'),
        TX5DR_DISCOVERY: '0', TX5DR_TELEMETRY_CONSENT: 'disabled',
      },
    });
    desktop.on('error', error => { desktopError = error; });
    const target = await waitFor(() => {
      if (desktopError) throw desktopError;
      if (desktop.exitCode !== null) throw new Error('Tauri exited during replay startup');
      return observation && preview.target();
    }, 'the authenticated Tauri main window', 40_000);
    const startupMs = performance.now() - startupStarted;
    const before = sampleWebKit(initialPids);
    const priorPackets = observation.received;
    const deliver = payload => new Promise((done, fail) => target.send(payload, error => error ? fail(error) : done()));
    const reset = phase => JSON.stringify(WSSlotPacksResetMessageSchema.parse({ type: 'slotPacksReset', timestamp: new Date().toISOString(), data: { phase } }));
    const sendStarted = performance.now();
    preview.beginReplay();
    if (!intervalMs) await deliver(reset('start'));
    for (let index = 0; index < packets.length; index++) {
      abort.signal.throwIfAborted();
      await deliver(packets[index]);
      if (intervalMs && index + 1 < packets.length) await sleep(intervalMs, undefined, { signal: abort.signal });
    }
    if (!intervalMs) await deliver(reset('complete'));
    const sendMs = performance.now() - sendStarted;
    const visible = await waitFor(() => {
      if (desktop.exitCode !== null) throw new Error('Tauri exited before displaying the replay');
      const delivered = intervalMs ? observation.received - priorPackets >= slots : observation.historyPackets === slots && !observation.syncing;
      return delivered && observation.latestVisible && observation.largestIndex === slots - 1 && observation;
    }, 'the final replay group in the decode list');
    const displayedMs = performance.now() - sendStarted;
    preview.finishObservation();
    const output = join(artifacts, 'result.json');
    const result = {
      revision: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      webDist, slots, framesPerSlot: frames, frameCount: slots * frames, intervalMs,
      packetBytes: packets.reduce((sum, packet) => sum + Buffer.byteLength(packet), 0),
      generateMs, startupMs, sendMs, displayedMs, visible, before, after: sampleWebKit(initialPids),
    };
    await writeFile(output, JSON.stringify(result, null, 2) + '\n');
    process.stdout.write(JSON.stringify({ output, ...result }) + '\n');
    if (holdMs) await sleep(holdMs, undefined, { signal: abort.signal });
  } finally {
    if (desktop?.pid && desktop.exitCode === null && desktop.signalCode === null) desktop.kill('SIGTERM');
    preview?.close();
    if (stopStation) await stopStation().catch(() => {});
    for (let i = 0; i < 45 && stationProcess.exitCode === null && stationProcess.signalCode === null; i++) await sleep(100);
    if (stationProcess.exitCode === null && stationProcess.signalCode === null) stationProcess.kill('SIGTERM');
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}
