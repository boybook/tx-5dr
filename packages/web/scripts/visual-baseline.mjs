#!/usr/bin/env node
/**
 * Main-screen visual baseline.
 *
 *   capture  For each supported station-test case, starts an isolated Dummy station
 *            (`yarn test:station --serve --case ...`), drives it through the normal
 *            API/WebSocket into idle and transmitting states, and screenshots the main
 *            screen in light/dark on desktop and mobile viewports with the locally
 *            installed Chrome. A station-test session is bound to one mode, so each
 *            case gets its own session.
 *   compare  Compares two capture sets pixel by pixel and writes diff images.
 *
 * A development tool for UI dependency migrations; never part of `test` or CI.
 * Live regions (waterfall, clock, meters, slot countdowns) are masked because
 * they depend on wall-clock timing rather than on the UI code being compared.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import crypto from 'node:crypto';
import { chromium } from 'playwright-core';
import { OBSERVABILITY_NOTICE_VERSION } from '@tx5dr/contracts';

const webRoot = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(webRoot, '../..');
const OPERATOR_ID = 'station-operator';

const VIEWS = [
  { id: 'light-desktop', theme: 'light', viewport: { width: 1440, height: 900 }, mobile: false },
  { id: 'dark-desktop', theme: 'dark', viewport: { width: 1440, height: 900 }, mobile: false },
  { id: 'light-mobile', theme: 'light', viewport: { width: 390, height: 844 }, mobile: true },
  { id: 'dark-mobile', theme: 'dark', viewport: { width: 390, height: 844 }, mobile: true },
];

// Elements whose pixels follow wall-clock time, audio or decode timing. Matched by
// element or text pattern so that the UI under comparison needs no test hooks.
const LIVE_REGION_SELECTORS = [
  'canvas', // waterfall / spectrum
  // Meter reading rows of RadioMetersDisplay (fixed width, unlike the value text).
  'div.flex-1.px-2 > div.mb-1.justify-between:has(> span.font-mono.tabular-nums)',
  '[role="progressbar"]', // meter bars
  '.w-1\\.5.h-1\\.5.rounded-full', // clock sync dot
];
// Hidden only while shooting: the operator header colour follows the current slot parity.
const SCREENSHOT_STYLE = `
.radio-operator-card .absolute.inset-0.transition-colors,
.radio-operator-card .progress-bar-mask { visibility: hidden !important; }
`;
const LIVE_TEXT_PATTERNS = [
  /\d{2}:\d{2}:\d{2}/, // clocks, slot and decode timestamps
  /^\s*\d{2}:\d{2}\s*$/,
  /\d{4}-\d{2}-\d{2}/,
  /^\s*\d{6}\s*$/, // compact HHMMSS on narrow decode rows
];

// station-test UI sessions support these cases; each one is bound to its mode.
const CASES = [
  { id: 'ft8-caller', states: [{ id: 'ft8-idle' }, { id: 'ft8-tx', tx: 'operator' }] },
  { id: 'ft4-caller', states: [{ id: 'ft4-idle' }, { id: 'ft4-tx', tx: 'operator' }] },
  { id: 'rtty-caller', states: [{ id: 'rtty-idle' }, { id: 'rtty-tx', tx: 'rtty' }] },
];

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await pause(200);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function usage() {
  process.stdout.write(`Usage:
  yarn workspace @tx5dr/web visual:capture --out DIR [--skip-build] [--only ft8-idle,rtty-tx]
  yarn workspace @tx5dr/web visual:compare BASE_DIR NEW_DIR [--out DIFF_DIR] [--tolerance N] [--max-pixels N]

capture   Isolated Dummy station per case + local Chrome; screenshots every main-screen state.
          --skip-build reuses existing server/web build output (build first after source changes).
compare   Pixel comparison; exits 1 when any screenshot differs or is missing.
          --tolerance: per-channel delta ignored (default 2); --max-pixels: differing
          pixels per image reported as noise (default 64, the observed run-to-run floor).
Output directories are not tracked; keep them outside the repository or under packages/web/.visual/.
`);
}

/** Starts the existing station-test UI session for one case and resolves its manifest. */
async function startStation(outDir, caseId, skipBuild) {
  const artifacts = path.join(outDir, 'station', caseId);
  await fs.rm(artifacts, { recursive: true, force: true });
  const args = [path.join(repoRoot, 'scripts/station-test.mjs'), '--serve', '--case', caseId, '--artifacts', artifacts];
  if (skipBuild) args.push('--skip-build');
  const child = spawn(process.execPath, args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const sessionFile = path.join(artifacts, caseId, 'session.json');
  const session = await until(async () => {
    if (child.exitCode !== null) throw new Error(`Station session exited early:\n${output}`);
    try {
      const value = JSON.parse(await fs.readFile(sessionFile, 'utf8'));
      return value.phase === 'serving' ? value : false;
    } catch { return false; }
  }, 15 * 60_000, `station UI session ${caseId}`);
  const stop = async jwt => {
    if (jwt) await api(session, jwt, '/api/station-test/stop', { method: 'POST', body: {} }).catch(() => {});
    let timer;
    await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 60_000); })]);
    clearTimeout(timer);
    if (child.exitCode === null) { child.kill('SIGTERM'); await exited; }
  };
  return { session, stop };
}

/** A normal authenticated WebSocket client used to observe and drive transmission state. */
async function connectDriver(serverUrl, jwt) {
  const socket = new WebSocket(`${serverUrl.replace(/^http/, 'ws')}/api/ws`);
  const state = { ptt: false, handshaken: false };
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    const data = message.data;
    if (message.type === 'authResult' && data?.success) {
      send('clientHandshake', { clientInstanceId: `visual-baseline-${crypto.randomUUID()}`, enabledOperatorIds: [OPERATOR_ID], selectedOperatorId: OPERATOR_ID });
    }
    if (message.type === 'serverHandshakeComplete') state.handshaken = true;
    if (message.type === 'pttStatusChanged') state.ptt = Boolean(data?.isTransmitting);
  });
  function send(type, data) {
    socket.send(JSON.stringify({ type, timestamp: new Date().toISOString(), ...(data === undefined ? {} : { data }) }));
  }
  await once(socket, 'open');
  send('authToken', { jwt });
  await until(() => state.handshaken, 10_000, 'driver WebSocket handshake');
  return { socket, state, send };
}

async function api(session, jwt, route, { method = 'GET', body } = {}) {
  const headers = { authorization: `Bearer ${jwt}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${session.serverUrl}${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${method} ${route} failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function capture(options) {
  const outDir = path.resolve(options.out);
  const only = options.only ? new Set(options.only.split(',')) : null;
  const shotsDir = path.join(outDir, 'shots');
  await fs.rm(shotsDir, { recursive: true, force: true });
  await fs.mkdir(shotsDir, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const files = [];
  const captured = [];
  let skipBuild = Boolean(options['skip-build']);
  try {
    for (const entry of CASES) {
      const states = entry.states.filter(state => !only || only.has(state.id));
      if (!states.length) continue;
      process.stdout.write(`Case ${entry.id}: starting station\n`);
      const station = await startStation(outDir, entry.id, skipBuild);
      skipBuild = true; // The first session builds server and web; later ones reuse it.
      let jwt, driver;
      const contexts = [];
      try {
        const { session } = station;
        const token = (await fs.readFile(session.tokenFile, 'utf8')).trim();
        jwt = (await (await fetch(`${session.serverUrl}/api/auth/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
        })).json()).jwt;
        if (!jwt) throw new Error('Station login failed');
        // First-run consent prompt is answered once, as an operator would.
        await api(session, jwt, '/api/settings/observability', { method: 'PUT', body: { enabled: false, noticeVersion: OBSERVABILITY_NOTICE_VERSION } });
        const pages = await Promise.all(VIEWS.map(view => openView(browser, view, session.webUrl, jwt, contexts)));
        // Connected after the views mount, so every view receives the final client count.
        driver = await connectDriver(session.serverUrl, jwt);
        for (const state of states) {
          process.stdout.write(`State ${state.id}\n`);
          const stopTx = state.tx ? await startTransmission(state.tx, { driver, session, jwt }) : null;
          try {
            await pause(state.tx ? 2000 : 3000);
            const names = (await Promise.all(pages.map(({ view, page }) => shootView(page, view, state.id, shotsDir)))).flat();
            if (state.tx && !driver.state.ptt) throw new Error(`${state.id}: transmission ended before screenshots completed`);
            files.push(...names);
            captured.push(state.id);
          } finally {
            if (stopTx) await stopTx();
          }
        }
      } finally {
        await Promise.all(contexts.map(context => context.close().catch(() => {})));
        driver?.socket.close();
        await station.stop(jwt);
      }
    }
    const manifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      git: gitIdentity(),
      chrome: browser.version(),
      react: JSON.parse(await fs.readFile(path.join(repoRoot, 'node_modules/react/package.json'), 'utf8')).version,
      views: VIEWS,
      states: captured,
      liveRegionSelectors: LIVE_REGION_SELECTORS,
      liveTextPatterns: LIVE_TEXT_PATTERNS.map(String),
      screenshotStyle: SCREENSHOT_STYLE,
      files,
    };
    await fs.writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    process.stdout.write(`Captured ${files.length} screenshots in ${shotsDir}\n`);
  } finally {
    await browser.close().catch(() => {});
  }
}

async function openView(browser, view, webUrl, jwt, contexts) {
  const context = await browser.newContext({
    viewport: view.viewport, deviceScaleFactor: 1, isMobile: view.mobile, hasTouch: view.mobile,
    colorScheme: view.theme, reducedMotion: 'reduce', locale: 'zh-CN', timezoneId: 'UTC',
  });
  contexts.push(context);
  await context.addInitScript(([storedJwt, theme]) => {
    localStorage.setItem('tx5dr_jwt', storedJwt);
    localStorage.setItem('tx5dr-theme-mode', theme);
    localStorage.setItem('tx5dr-language', 'zh');
  }, [jwt, view.theme]);
  const page = await context.newPage();
  page.on('pageerror', error => process.stderr.write(`[${view.id}] page error: ${error.message}\n`));
  await page.goto(webUrl);
  // The main screen is ready once the radio control (hidden in a mobile pane) shows the station.
  await page.getByText('Station Dummy').first().waitFor({ state: 'attached', timeout: 30_000 });
  return { view, page };
}

async function shootView(page, view, stateId, shotsDir) {
  const names = [];
  for (const pane of view.mobile ? ['left', 'right'] : [null]) {
    if (pane) await selectMobilePane(page, pane);
    const name = `${stateId}__${view.id}${pane ? `-${pane}` : ''}.png`;
    await page.evaluate(() => document.fonts.ready);
    const mask = [
      ...LIVE_REGION_SELECTORS.map(selector => page.locator(selector)),
      ...LIVE_TEXT_PATTERNS.map(pattern => page.getByText(pattern)),
    // Hidden mobile panes keep their boxes; masking them would paint over the visible pane.
    ].map(locator => locator.filter({ visible: true }));
    if (process.env.VISUAL_BASELINE_DEBUG) {
      const labels = [...LIVE_REGION_SELECTORS, ...LIVE_TEXT_PATTERNS.map(String)];
      const counts = await Promise.all(mask.map(locator => locator.count()));
      process.stdout.write(`[${name}] masks ${labels.map((label, index) => `${label}=${counts[index]}`).join(' ')}\n`);
    }
    await page.screenshot({ path: path.join(shotsDir, name), animations: 'disabled', caret: 'hide', mask, maskColor: '#ff00ff', style: SCREENSHOT_STYLE });
    names.push(name);
  }
  if (view.mobile) await selectMobilePane(page, 'left');
  return names;
}

function gitIdentity() {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim().length > 0;
    return { sha, dirty };
  } catch { return null; }
}

/** Starts a transmission through the mode's normal command and returns its stop action. */
async function startTransmission(kind, { driver, session, jwt }) {
  const { send, state } = driver;
  const waitPtt = (on, timeoutMs, label) => until(() => state.ptt === on, timeoutMs, label);
  if (kind === 'operator') {
    await api(session, jwt, `/api/operators/${OPERATOR_ID}/start`, { method: 'POST', body: {} });
    await waitPtt(true, 40_000, 'operator transmission');
    return async () => {
      await api(session, jwt, `/api/operators/${OPERATOR_ID}/stop`, { method: 'POST', body: {} });
      await waitPtt(false, 30_000, 'operator transmission end');
    };
  }
  if (kind === 'rtty') {
    send('rttyTxAppend', { text: `CQ CQ CQ DE BG5DRB BG5DRB BG5DRB ${'RY'.repeat(40)} K`, operatorId: OPERATOR_ID });
    await waitPtt(true, 15_000, 'RTTY transmission');
    return async () => { send('rttyTxAbort'); await waitPtt(false, 15_000, 'RTTY transmission end'); };
  }
  throw new Error(`Unknown transmission kind ${kind}`);
}

async function selectMobilePane(page, pane) {
  const tabs = page.getByRole('tablist', { name: '页面切换' }).getByRole('tab');
  await tabs.nth(pane === 'left' ? 0 : 1).click();
  await pause(400);
}

async function compare(baseDir, newDir, options) {
  // Compositing rounds translucent shadows by +-1 per channel between runs.
  const tolerance = Number(options.tolerance ?? 2);
  // Two captures of unchanged code differ by at most a few dozen anti-aliasing pixels.
  const maxPixels = Number(options['max-pixels'] ?? 64);
  const diffDir = path.resolve(options.out ?? path.join(newDir, 'diff'));
  await fs.rm(diffDir, { recursive: true, force: true });
  await fs.mkdir(diffDir, { recursive: true });
  const list = async dir => (await fs.readdir(path.join(dir, 'shots'))).filter(name => name.endsWith('.png')).sort();
  const baseFiles = await list(baseDir);
  const newFiles = new Set(await list(newDir));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  const rows = [];
  try {
    for (const name of baseFiles) {
      if (!newFiles.has(name)) { rows.push({ name, status: 'missing' }); continue; }
      newFiles.delete(name);
      const [a, b] = await Promise.all([baseDir, newDir].map(dir => fs.readFile(path.join(dir, 'shots', name))));
      if (a.equals(b)) { rows.push({ name, status: 'identical', pixels: 0 }); continue; }
      const result = await page.evaluate(async ([a64, b64, channelTolerance]) => {
        const load = async src => { const image = new Image(); image.src = src; await image.decode(); return image; };
        const [ia, ib] = await Promise.all([load(`data:image/png;base64,${a64}`), load(`data:image/png;base64,${b64}`)]);
        if (ia.width !== ib.width || ia.height !== ib.height) return { sizeMismatch: `${ia.width}x${ia.height} vs ${ib.width}x${ib.height}` };
        const read = image => {
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        };
        const da = read(ia), db = read(ib);
        const out = new OffscreenCanvas(ia.width, ia.height);
        const oc = out.getContext('2d');
        oc.globalAlpha = 0.25; oc.drawImage(ia, 0, 0); oc.globalAlpha = 1;
        const overlay = oc.getImageData(0, 0, ia.width, ia.height);
        let pixels = 0;
        for (let i = 0; i < da.data.length; i += 4) {
          const delta = Math.max(Math.abs(da.data[i] - db.data[i]), Math.abs(da.data[i + 1] - db.data[i + 1]), Math.abs(da.data[i + 2] - db.data[i + 2]));
          if (delta > channelTolerance) {
            pixels++;
            overlay.data[i] = 255; overlay.data[i + 1] = 0; overlay.data[i + 2] = 0; overlay.data[i + 3] = 255;
          }
        }
        if (!pixels) return { pixels };
        oc.putImageData(overlay, 0, 0);
        const blob = await out.convertToBlob({ type: 'image/png' });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { pixels, diff: btoa(binary) };
      }, [a.toString('base64'), b.toString('base64'), tolerance]);
      if (result.sizeMismatch) { rows.push({ name, status: 'size', detail: result.sizeMismatch }); continue; }
      if (result.diff) await fs.writeFile(path.join(diffDir, name), Buffer.from(result.diff, 'base64'));
      rows.push({ name, status: !result.pixels ? 'identical' : result.pixels <= maxPixels ? 'noise' : 'different', pixels: result.pixels });
    }
    for (const name of newFiles) rows.push({ name, status: 'extra' });
  } finally {
    await browser.close();
  }
  for (const row of rows) {
    if (row.status !== 'identical') process.stdout.write(`${row.status.padEnd(10)} ${row.name}${row.pixels ? ` (${row.pixels} px)` : ''}${row.detail ? ` ${row.detail}` : ''}\n`);
  }
  const failed = rows.filter(row => !['identical', 'noise'].includes(row.status));
  const noise = rows.filter(row => row.status === 'noise').length;
  await fs.writeFile(path.join(diffDir, 'report.json'), JSON.stringify({ tolerance, maxPixels, rows }, null, 2));
  process.stdout.write(`${rows.length - failed.length}/${rows.length} match (${noise} within ${maxPixels} px noise); report ${path.join(diffDir, 'report.json')}\n`);
  if (failed.length) process.exitCode = 1;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' }, only: { type: 'string' }, tolerance: { type: 'string' }, 'max-pixels': { type: 'string' },
    'skip-build': { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
  },
});
const [command, ...rest] = positionals;
if (values.help || !command) { usage(); process.exit(values.help ? 0 : 1); }
if (command === 'capture') {
  if (!values.out) throw new Error('capture requires --out DIR');
  await capture(values);
} else if (command === 'compare') {
  if (rest.length !== 2) throw new Error('compare requires BASE_DIR NEW_DIR');
  await compare(path.resolve(rest[0]), path.resolve(rest[1]), values);
} else {
  usage();
  process.exit(1);
}
