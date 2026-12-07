import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { DesktopHttpsMode, RemoteAccessPreset } from '@tx5dr/contracts';
import { getAppCacheDir, getAppConfigDir, getAppDataDir, getAppLogsDir } from './appPaths.js';
import { registerSensitiveLogValue } from './sensitiveLog.js';
import { DesktopSupervisor } from './supervisor.js';
import { createLogger } from './utils/logger.js';

const logger = createLogger('ControlServer');

const MAX_BODY_BYTES = 1024 * 1024;

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('request_body_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error('invalid_json_body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

export interface StartedControlServer {
  port: number;
  token: string;
  close: () => Promise<void>;
}

export async function startControlServer(
  supervisor: DesktopSupervisor,
  options: { token?: string; onShutdownRequested?: () => void } = {},
): Promise<StartedControlServer> {
  const token = options.token ?? crypto.randomBytes(32).toString('hex');
  registerSensitiveLogValue(token);

  const sseClients = new Set<ServerResponse>();
  const disposeEvents = supervisor.onEvent((event) => {
    const frame = `event: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  });

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Control RPC request failed', { url: req.url, method: req.method, message });
      if (!res.headersSent) {
        sendJson(res, 400, { error: message });
      }
    });
  });

  function isAuthorized(req: IncomingMessage): boolean {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return false;
    const provided = header.slice('Bearer '.length);
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(token, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const method = req.method || 'GET';
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        buildInfo: supervisor.getBuildInfo(),
        embedded: supervisor.getEmbeddedInfo(),
        paths: {
          configDir: getAppConfigDir(),
          dataDir: getAppDataDir(),
          logsDir: getAppLogsDir(),
          cacheDir: getAppCacheDir(),
        },
      });
      return;
    }

    if (method === 'POST' && pathname === '/embedded/start') {
      sendJson(res, 200, await supervisor.ensureEmbeddedStarted());
      return;
    }

    if (method === 'GET' && pathname === '/embedded/status') {
      sendJson(res, 200, supervisor.getEmbeddedInfo());
      return;
    }

    if (method === 'POST' && pathname === '/embedded/auth-url') {
      const body = await readJsonBody(req);
      const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl : undefined;
      sendJson(res, 200, { url: await supervisor.buildAuthenticatedUrl(baseUrl) });
      return;
    }

    if (method === 'GET' && pathname === '/startup-logs/snapshot') {
      sendJson(res, 200, supervisor.startupLogs.getSnapshot());
      return;
    }

    if (method === 'GET' && pathname === '/config') {
      sendJson(res, 200, supervisor.getAllWhitelistedConfig());
      return;
    }

    if (pathname.startsWith('/config/')) {
      const key = decodeURIComponent(pathname.slice('/config/'.length));
      if (method === 'GET') {
        sendJson(res, 200, { value: supervisor.getWhitelistedConfig(key) });
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        supervisor.setWhitelistedConfig(key, body.value);
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    if (method === 'GET' && pathname === '/https/status') {
      sendJson(res, 200, await supervisor.getDesktopHttpsStatus());
      return;
    }

    if (method === 'POST' && pathname === '/https/self-signed') {
      sendJson(res, 200, await supervisor.generateSelfSignedHttps());
      return;
    }

    if (method === 'POST' && pathname === '/https/import-pem') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await supervisor.importPemHttps(String(body.certPath ?? ''), String(body.keyPath ?? '')));
      return;
    }

    if (method === 'POST' && pathname === '/https/apply') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await supervisor.applyHttpsSettings({
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        mode: body.mode as DesktopHttpsMode | undefined,
        httpsPort: typeof body.httpsPort === 'number' ? body.httpsPort : undefined,
        redirectExternalHttp: typeof body.redirectExternalHttp === 'boolean' ? body.redirectExternalHttp : undefined,
      }));
      return;
    }

    if (method === 'POST' && pathname === '/https/disable') {
      sendJson(res, 200, await supervisor.disableHttps());
      return;
    }

    if (method === 'GET' && pathname === '/remote-access/preset') {
      sendJson(res, 200, { preset: supervisor.getRemoteAccessPreset() });
      return;
    }

    if (method === 'POST' && pathname === '/remote-access/preset') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await supervisor.applyRemoteAccessPreset(body.preset as RemoteAccessPreset));
      return;
    }

    if (method === 'GET' && pathname === '/shortcuts/config') {
      sendJson(res, 200, supervisor.getShortcutsConfig());
      return;
    }

    if (method === 'PUT' && pathname === '/shortcuts/config') {
      const body = await readJsonBody(req);
      sendJson(res, 200, supervisor.setShortcutsConfig(body.config ?? body));
      return;
    }

    if (method === 'GET' && pathname === '/shortcuts/toggles') {
      sendJson(res, 200, supervisor.getShortcutToggles());
      return;
    }

    if (method === 'PUT' && pathname === '/shortcuts/toggles') {
      const body = await readJsonBody(req);
      sendJson(res, 200, supervisor.setShortcutToggles(body.toggles ?? body));
      return;
    }

    if (method === 'POST' && pathname === '/paths/resolve-openable') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await supervisor.resolveAppPath(body.path));
      return;
    }

    if (method === 'GET' && pathname === '/stations/state') {
      sendJson(res, 200, supervisor.buildStationsState());
      return;
    }

    if (method === 'GET' && pathname === '/stations/manager-url') {
      sendJson(res, 200, await supervisor.getStationManagerUrl());
      return;
    }

    if (method === 'POST' && pathname === '/stations/open-windows') {
      const body = await readJsonBody(req);
      const ids = Array.isArray(body.openStationIds)
        ? body.openStationIds.filter((v): v is string => typeof v === 'string')
        : [];
      const activeStationId = typeof body.activeStationId === 'string' ? body.activeStationId : undefined;
      supervisor.setOpenStations(ids, activeStationId);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/stations/discovery') {
      const body = await readJsonBody(req);
      const delta = typeof body.delta === 'number' ? body.delta : 0;
      supervisor.setStationManagerSubscribed(delta);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/stations/probe') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await supervisor.probeStationUrl(typeof body.url === 'string' ? body.url : ''));
      return;
    }

    if (method === 'POST' && pathname === '/stations/save') {
      const body = await readJsonBody(req);
      const profile = supervisor.saveStation({
        id: typeof body.id === 'string' ? body.id : undefined,
        label: typeof body.label === 'string' ? body.label : '',
        url: typeof body.url === 'string' ? body.url : '',
        trustFingerprint256: typeof body.trustFingerprint256 === 'string' ? body.trustFingerprint256 : null,
      });
      sendJson(res, 200, { id: profile.id, profile });
      return;
    }

    if (method === 'POST' && pathname === '/stations/remove') {
      const body = await readJsonBody(req);
      await supervisor.removeStation(String(body.stationId ?? ''));
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/stations/trust-certificate') {
      const body = await readJsonBody(req);
      const profile = supervisor.trustStationCertificate(
        String(body.stationId ?? ''),
        String(body.fingerprint256 ?? ''),
      );
      sendJson(res, 200, { ok: true, profile });
      return;
    }

    if (method === 'POST' && pathname === '/stations/connect') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await supervisor.connectRemoteStation(String(body.stationId ?? '')));
      return;
    }

    if (method === 'POST' && pathname === '/stations/disconnect') {
      const body = await readJsonBody(req);
      await supervisor.stopRemoteGateway(String(body.stationId ?? ''));
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname === '/updater/status') {
      sendJson(res, 200, supervisor.updateFeed.getStatus());
      return;
    }

    if (method === 'POST' && pathname === '/updater/check') {
      sendJson(res, 200, await supervisor.updateFeed.checkForUpdates());
      return;
    }

    if (method === 'POST' && pathname === '/updater/channel') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await supervisor.updateFeed.setChannel(body));
      return;
    }

    if (method === 'POST' && pathname === '/updater/resolve-install') {
      const body = await readJsonBody(req);
      sendJson(res, 200, supervisor.updateFeed.resolveInstallPayload(body));
      return;
    }

    if (method === 'POST' && pathname === '/updater/runtime-state') {
      const body = await readJsonBody(req);
      sendJson(res, 200, supervisor.updateFeed.updateRuntimeState(body as Parameters<typeof supervisor.updateFeed.updateRuntimeState>[0]));
      return;
    }

    if (method === 'POST' && pathname === '/updater/prepare-install') {
      const body = await readJsonBody(req);
      const payload = supervisor.updateFeed.resolveInstallPayload(body);
      const { backupPath } = await supervisor.prepareForUpdateInstall();
      supervisor.updateFeed.recordPendingInstall(payload);
      sendJson(res, 200, { ok: true, backupPath, payload });
      return;
    }

    if (method === 'POST' && pathname === '/shutdown') {
      await supervisor.shutdown();
      sendJson(res, 200, { ok: true });
      setTimeout(() => {
        options.onShutdownRequested?.();
      }, 20);
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    token,
    close: async () => {
      disposeEvents();
      for (const client of sseClients) {
        try { client.end(); } catch { /* ignore */ }
      }
      sseClients.clear();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
