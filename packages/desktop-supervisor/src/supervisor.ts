import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Bonjour } from 'bonjour-service';
import type {
  DesktopBridgeCapability,
  DesktopHttpsMode,
  DesktopHttpsStatus,
  DesktopStationsState,
  RemoteAccessPreset,
} from '@tx5dr/contracts';
import {
  getAppCacheDir,
  getAppConfigDir,
  getAppDataDir,
  getAppLogsDir,
  getAppRoots,
} from './appPaths.js';
import { resolveOpenableAppPath, type OpenablePathDecision } from './appDirectoryPolicy.js';
import {
  findAvailableBackendPort,
  isRetryableBackendReadyError,
  getReadyErrorPort,
  probeTx5drServer,
  waitForServerReadyWithProbe,
  type ServerReadyState,
} from './backendPortNegotiation.js';
import { isBridgeConfigKey, isValidBridgeConfigValue, listBridgeConfigKeys } from './bridgePolicy.js';
import { BrowserLoginAuthService } from './browserLoginAuth.js';
import {
  buildDesktopHttpsStatus,
  disableDesktopHttps,
  ensureDefaultSelfSignedCertificate,
  generateSelfSignedCertificate,
  importPemCertificate,
  sanitizeDesktopHttpsConfig,
  type PersistentDesktopHttpsConfig,
} from './desktopHttps.js';
import { BUILD_INFO, type BuildInfo } from './generated/buildInfo.js';
import { waitForUrl } from './httpReadiness.js';
import { getMessages } from './i18n.js';
import {
  buildChildRuntimeEnv,
  buildNativeModuleCheckExitResult,
  isDegradableNativeModuleCheckFailure,
  type NativeModuleCheckModuleResult,
  type NativeModuleCheckResult,
} from './nativeRuntime.js';
import { isPrepareShutdownSuccess } from './prepareShutdown.js';
import { RemoteGatewaySupervisor, RemoteGatewayStartError } from './remoteGatewayProcess.js';
import { registerSensitiveLogValue } from './sensitiveLog.js';
import { awaitServerReadyWithCleanup } from './serverStartupCleanup.js';
import { DesktopSettingsStore, type DesktopSettings } from './settingsStore.js';
import {
  normalizeShortcutConfig,
  normalizeShortcutToggles,
  type ShortcutConfig,
  type ShortcutToggles,
} from './shortcuts.js';
import { drainChildOutput } from './childOutput.js';
import { StartupLogHub, type StartupErrorActionId, type StartupErrorKind, type StartupLogsPayload } from './startupLogs.js';
import { STATION_SERVICE_TYPE, StationDiscovery, toStationCandidate } from './stationDiscovery.js';
import { probeStation, type StationProbeResult } from './stationProbe.js';
import {
  EMBEDDED_STATION_ID,
  createRemoteStationProfile,
  findRemoteStation,
  gatewayOrigin,
  normalizeStationUrl,
  removeRemoteStation,
  upsertRemoteStation,
  type RemoteStationProfile,
} from './stationProfiles.js';
import { createUpdateBackup } from './updateBackup.js';
import { DesktopUpdateFeed, type DesktopUpdateStatus, type TauriUpdatePayload } from './updateFeed.js';
import { createLogger } from './utils/logger.js';
import { detectWindowsVCRuntime, VC_REDIST_MIN_VERSION } from './vcRuntime.js';

const logger = createLogger('DesktopSupervisor');

const DEFAULT_SERVER_PORT = 4000;
const DEFAULT_WEB_HTTP_PORT = 8076;
const DEFAULT_PORT_SCAN_STEPS = 50;

export interface SupervisorOptions {
  isPackaged: boolean;
  resourcesRoot: string;
  projectRoot: string;
  externalDevServer?: boolean;
  locale?: string;
}

export interface EmbeddedRuntimeInfo {
  status: 'idle' | 'starting' | 'ready' | 'failed';
  serverPort: number | null;
  webPort: number | null;
  webUrl: string;
  httpsPort: number | null;
}

export interface SupervisorEvent {
  type: 'startupLogs' | 'stations' | 'embeddedReady' | 'updaterStatus';
  payload: unknown;
}

interface WebGatewayReadyState {
  pid: number;
  httpPort: number | null;
  httpOk: boolean;
  httpsPort: number | null;
  httpsOk: boolean;
  error?: { code?: string | null; message?: string } | null;
}

interface ChildShutdownResult {
  name: string;
  durationMs: number;
  forced: boolean;
  skipped: boolean;
}

function getTriplet(): string {
  return `${process.platform}-${process.arch}`;
}

function getLanIpv4Addresses(): string[] {
  const result = new Set<string>();
  try {
    for (const nets of Object.values(os.networkInterfaces())) {
      if (!nets) continue;
      for (const net of nets) {
        if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
          result.add(net.address);
        }
      }
    }
  } catch {
    // ignore
  }
  return [...result];
}

function hasChildExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null;
}

/**
 * The backend reads the gateway ready file to announce and display the active
 * browser entrypoint. In external dev mode the dev runner owns the path so the
 * external backend and the supervisor agree on it; packaged launches keep the
 * app cache location.
 */
export function resolveClientToolsReadyPath(
  externalDevServer: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = externalDevServer ? env.TX5DR_NETWORK_ACCESS_FILE?.trim() : undefined;
  return override ? path.resolve(override) : path.join(getAppCacheDir(env), 'client-tools-ready.json');
}

/**
 * Packaged launches keep a per-launch random token. With an external dev
 * server the backend and supervisor start from different processes, so the dev
 * runner provides one shared token for authenticated internal calls.
 */
export function resolveInternalControlToken(
  externalDevServer: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const shared = externalDevServer ? env.TX5DR_INTERNAL_SHUTDOWN_TOKEN?.trim() : undefined;
  return shared || crypto.randomBytes(32).toString('hex');
}

export class DesktopSupervisor {
  readonly settingsStore: DesktopSettingsStore;
  readonly startupLogs: StartupLogHub;
  readonly updateFeed: DesktopUpdateFeed;

  private serverProcess: ChildProcess | null = null;
  private webProcess: ChildProcess | null = null;
  private shellStaticServer: http.Server | null = null;
  private shellStaticOrigin: string | null = null;
  private readonly remoteGateways = new Map<string, RemoteGatewaySupervisor>();
  private readonly remoteConnections = new Map<string, DesktopStationsState['connections'][string]>();
  private readonly openStationIds = new Set<string>();
  private readonly intentionalShutdowns = new WeakSet<ChildProcess>();

  private selectedServerPort: number | null = null;
  private selectedWebPort: number | null = null;
  private selectedHttpsPort: number | null = null;
  private embeddedStatus: 'idle' | 'starting' | 'ready' | 'failed' = 'idle';
  private embeddedStartPromise: Promise<void> | null = null;
  private shuttingDown = false;

  private readonly internalShutdownToken: string;
  private readonly browserLoginAuth: BrowserLoginAuthService;
  private discovery: StationDiscovery | null = null;
  private bonjourInstance: Bonjour | null = null;
  private stationSubscribers = 0;

  private readonly eventListeners = new Set<(event: SupervisorEvent) => void>();

  constructor(private readonly options: SupervisorOptions) {
    this.internalShutdownToken = resolveInternalControlToken(Boolean(options.externalDevServer));
    registerSensitiveLogValue(this.internalShutdownToken);
    this.settingsStore = new DesktopSettingsStore(getAppConfigDir());
    this.startupLogs = new StartupLogHub(getAppLogsDir());

    this.browserLoginAuth = new BrowserLoginAuthService({
      requestJson: (reqPath, reqOptions) => this.requestBackendJson(reqPath, reqOptions),
      readAdminToken: () => this.readAdminTokenFile(),
      getAdminTokenVersion: () => this.getAdminTokenFileVersion(),
    });

    this.updateFeed = new DesktopUpdateFeed({
      getChannel: () => this.settingsStore.load().updateChannel ?? BUILD_INFO.channel,
      saveChannel: (channel) => {
        const current = this.settingsStore.load();
        if (!this.settingsStore.save({ ...current, updateChannel: channel })) {
          throw new Error('update_preferences_write_failed');
        }
      },
      isPackaged: options.isPackaged,
      // A packaged shell always reports how it was installed; a missing value
      // fails closed to manual updates rather than offering a foreign package.
      bundleType: options.isPackaged ? (process.env.TX5DR_BUNDLE_TYPE || 'unknown') : undefined,
    });

    this.startupLogs.subscribe((payload) => {
      this.emit({ type: 'startupLogs', payload });
    });
    this.updateFeed.onStatus((status) => {
      this.emit({ type: 'updaterStatus', payload: status });
    });
  }

  onEvent(listener: (event: SupervisorEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  private emit(event: SupervisorEvent): void {
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch {
        // ignore
      }
    }
  }

  getBuildInfo(): BuildInfo {
    return BUILD_INFO;
  }

  getEmbeddedInfo(): EmbeddedRuntimeInfo {
    return {
      status: this.embeddedStatus,
      serverPort: this.selectedServerPort,
      webPort: this.selectedWebPort,
      webUrl: this.getWebUrl(),
      httpsPort: this.selectedHttpsPort,
    };
  }

  getWebUrl(): string {
    if (this.options.externalDevServer && !this.selectedWebPort) {
      const devPort = Number(process.env.TX5DR_WEB_DEV_PORT || process.env.WEB_PORT || DEFAULT_WEB_HTTP_PORT);
      return `http://127.0.0.1:${devPort}`;
    }
    return `http://127.0.0.1:${this.selectedWebPort || DEFAULT_WEB_HTTP_PORT}`;
  }

  private getNodeBinary(): string {
    if (!this.options.isPackaged) {
      return process.env.TX5DR_DEV_NODE_PATH || process.execPath;
    }
    const exe = process.platform === 'win32' ? 'node.exe' : 'node';
    return path.join(this.options.resourcesRoot, 'bin', getTriplet(), exe);
  }

  private getServerReadyPath(): string {
    if (this.options.externalDevServer && process.env.TX5DR_SERVER_READY_FILE) {
      return process.env.TX5DR_SERVER_READY_FILE;
    }
    return path.join(getAppCacheDir(), 'server-ready.json');
  }

  private getClientToolsReadyPath(): string {
    return resolveClientToolsReadyPath(Boolean(this.options.externalDevServer));
  }

  private getClientToolsLogPath(): string {
    return path.join(getAppLogsDir(), 'client-tools.log');
  }

  private getAdminTokenPath(): string {
    return path.join(getAppConfigDir(), '.admin-token');
  }

  private readAdminTokenFile(): string | null {
    try {
      const tokenPath = this.getAdminTokenPath();
      if (!fs.existsSync(tokenPath)) return null;
      const content = fs.readFileSync(tokenPath, 'utf8').trim();
      return content || null;
    } catch {
      return null;
    }
  }

  private getAdminTokenFileVersion(): string | null {
    try {
      const stat = fs.statSync(this.getAdminTokenPath());
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return null;
    }
  }

  private getServerEntryPath(): string {
    return this.options.isPackaged
      ? path.join(this.options.resourcesRoot, 'app', 'packages', 'server', 'dist', 'index.js')
      : path.join(this.options.projectRoot, 'packages', 'server', 'dist', 'index.js');
  }

  private getWebGatewayEntryPath(): string {
    return this.options.isPackaged
      ? path.join(this.options.resourcesRoot, 'app', 'packages', 'client-tools', 'src', 'proxy.js')
      : path.join(this.options.projectRoot, 'packages', 'client-tools', 'src', 'proxy.js');
  }

  private getRemoteGatewayEntryPath(): string {
    return this.options.isPackaged
      ? path.join(this.options.resourcesRoot, 'app', 'packages', 'client-tools', 'src', 'remote-gateway.js')
      : path.join(this.options.projectRoot, 'packages', 'client-tools', 'src', 'remote-gateway.js');
  }

  private getStaticWebDir(): string {
    return this.options.isPackaged
      ? path.join(this.options.resourcesRoot, 'app', 'packages', 'web', 'dist')
      : path.join(this.options.projectRoot, 'packages', 'web', 'dist');
  }

  private buildChildEnv(extraEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
    if (!this.options.isPackaged) {
      return {
        ...process.env,
        TX5DR_RUNTIME_MANAGEMENT: 'app',
        EMBEDDED: 'true',
        ...extraEnv,
      };
    }
    return buildChildRuntimeEnv({
      resourcesRoot: this.options.resourcesRoot,
      triplet: getTriplet(),
      currentEnv: process.env,
      extraEnv: {
        TX5DR_RUNTIME_MANAGEMENT: 'app',
        EMBEDDED: 'true',
        ...extraEnv,
      },
    });
  }

  private setStartupError(kind: StartupErrorKind, detail?: string, actions: StartupErrorActionId[] = []): void {
    this.embeddedStatus = 'failed';
    const msgs = getMessages(this.options.locale ?? 'en').startupErrors;
    const template = msgs[kind];
    const uniqueActions = [...new Set<StartupErrorActionId>([...actions, 'open-station-manager'])];
    const detailParts = [template.detail, detail || null, msgs.logHint].filter((v): v is string => Boolean(v));
    this.startupLogs.setStartupError({
      kind,
      title: template.title,
      message: template.message,
      detail: detailParts.join('\n'),
      actions: uniqueActions.map(id => ({
        id,
        label: msgs.actions[id],
        style: 'primary',
      })),
    });
    this.broadcastStationsState();
  }

  async ensureEmbeddedStarted(): Promise<EmbeddedRuntimeInfo> {
    if (this.shuttingDown || this.embeddedStatus === 'ready') {
      return this.getEmbeddedInfo();
    }
    if (!this.embeddedStartPromise) {
      this.embeddedStartPromise = this.startEmbeddedInternal().finally(() => {
        if (this.embeddedStatus !== 'ready') {
          this.embeddedStartPromise = null;
        }
      });
    }
    await this.embeddedStartPromise;
    return this.getEmbeddedInfo();
  }

  private async startEmbeddedInternal(): Promise<void> {
    this.embeddedStatus = 'starting';
    this.startupLogs.setStartupError(null);
    this.broadcastStationsState();

    // 1. Windows VC++ runtime preflight
    if (process.platform === 'win32') {
      const vc = detectWindowsVCRuntime({
        resourcesRoot: this.options.resourcesRoot,
        triplet: getTriplet(),
      });
      if (!vc.installed || !vc.versionOk) {
        logger.error('Windows VC++ runtime missing or outdated', vc);
        this.setStartupError(
          'vc_runtime',
          `Required Visual C++ Redistributable >= ${VC_REDIST_MIN_VERSION.major}.${VC_REDIST_MIN_VERSION.minor} (${vc.detail})`,
          ['open-vc-runtime-download'],
        );
        return;
      }
    }

    // 2. Native module preflight in packaged mode
    if (this.options.isPackaged) {
      const check = await this.runNativeModuleCheck();
      if (!check.success && !isDegradableNativeModuleCheckFailure(check)) {
        const failedNames = check.modules.filter(m => !m.ok).map(m => `${m.name}: ${m.error ?? 'failed'}`);
        const detail = check.crashedModule
          ? `Native module crashed during load: ${check.crashedModule}`
          : failedNames.join('\n');
        logger.error('Native module check failed', check);
        this.setStartupError('native_module', detail);
        return;
      }
    }

    // 3. Start or attach to backend server
    if (this.shuttingDown) return;
    try {
      if (this.options.externalDevServer) {
        await this.attachExternalDevServer();
      } else {
        await this.startEmbeddedServer();
      }
    } catch (error) {
      if (this.shuttingDown) return;
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Embedded server failed to start', { message });
      this.setStartupError(
        message.includes('EADDRINUSE') || message.includes('BackendPortExhausted') ? 'port_conflict' : 'server_timeout',
        message,
      );
      return;
    }

    // 4. Start embedded web proxy gateway
    if (this.shuttingDown) return;
    try {
      await this.ensureDesktopHttpsCert();
      await this.startWebGateway();
    } catch (error) {
      if (this.shuttingDown) return;
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Web gateway failed to start', { message });
      this.setStartupError('web_timeout', message);
      return;
    }

    // 5. Verify web gateway responds
    if (this.shuttingDown) return;
    const webUrl = this.getWebUrl();
    const ok = await waitForUrl(webUrl, 15_000, 200);
    if (this.shuttingDown) return;
    if (!ok) {
      this.setStartupError('web_timeout', `Web gateway did not answer at ${webUrl}`);
      return;
    }

    this.embeddedStatus = 'ready';
    logger.info('Embedded station ready', {
      serverPort: this.selectedServerPort,
      webPort: this.selectedWebPort,
      httpsPort: this.selectedHttpsPort,
    });
    this.broadcastStationsState();
    this.emit({ type: 'embeddedReady', payload: this.getEmbeddedInfo() });
  }

  private async runNativeModuleCheck(): Promise<NativeModuleCheckResult> {
    const scriptPath = path.join(
      this.options.resourcesRoot,
      'app',
      'packages',
      'server',
      'dist',
      'scripts',
      'check-native-modules.js',
    );
    if (!fs.existsSync(scriptPath)) {
      return { success: true, modules: [], crashedModule: null, exitCode: 0, signal: null, timeout: false };
    }
    return new Promise((resolve) => {
      const child = spawn(this.getNodeBinary(), [scriptPath], {
        cwd: path.dirname(scriptPath),
        env: this.buildChildEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const modules: NativeModuleCheckModuleResult[] = [];
      let lastChecking: string | null = null;
      let buffer = '';
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve(buildNativeModuleCheckExitResult({ code: null, signal: 'SIGKILL', modules, lastChecking, timeout: true }));
      }, 20_000);

      // Undrained stderr would block the check on Windows; its protocol is stdout only.
      child.stderr?.resume();
      child.stdout?.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('CHECKING:')) {
            lastChecking = line.slice('CHECKING:'.length).trim();
          } else if (line.startsWith('OK:')) {
            modules.push({ name: line.slice('OK:'.length).trim(), ok: true });
            lastChecking = null;
          } else if (line.startsWith('FAIL:')) {
            const rest = line.slice('FAIL:'.length);
            const idx = rest.indexOf(':');
            const name = idx >= 0 ? rest.slice(0, idx).trim() : rest.trim();
            const error = idx >= 0 ? rest.slice(idx + 1).trim() : 'failed';
            modules.push({ name, ok: false, error });
            lastChecking = null;
          }
        }
      });

      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve(buildNativeModuleCheckExitResult({ code, signal, modules, lastChecking }));
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        resolve({
          success: false,
          modules: [{ name: 'node', ok: false, error: error.message }],
          crashedModule: null,
          exitCode: 1,
          signal: null,
          timeout: false,
        });
      });
    });
  }

  private readServerReadyFile(minTimestampMs?: number): ServerReadyState | null {
    try {
      const readyPath = this.getServerReadyPath();
      if (!fs.existsSync(readyPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(readyPath, 'utf8')) as ServerReadyState;
      if (minTimestampMs && parsed.timestamp) {
        const ts = Date.parse(parsed.timestamp);
        if (!Number.isNaN(ts) && ts < minTimestampMs - 2000) return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private async attachExternalDevServer(): Promise<void> {
    const readyFile = this.getServerReadyPath();
    logger.info('Waiting for external dev server', { readyFile });
    const ready = await waitForServerReadyWithProbe({
      readyFile,
      readReadyFile: () => this.readServerReadyFile(),
      timeoutMs: 60_000,
      intervalMs: 250,
      logger,
    });
    this.selectedServerPort = ready.httpPort;
    const devWebPort = Number(process.env.TX5DR_WEB_DEV_PORT || process.env.WEB_PORT || DEFAULT_WEB_HTTP_PORT);
    const viteReady = await waitForUrl(`http://127.0.0.1:${devWebPort}`, 30_000, 250);
    if (!viteReady) {
      throw new Error(`Dev web server not reachable on port ${devWebPort}`);
    }
  }

  private async startEmbeddedServer(): Promise<void> {
    const readyFile = this.getServerReadyPath();
    fs.mkdirSync(path.dirname(readyFile), { recursive: true });
    const avoidPorts = new Set<number>();

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      fs.rmSync(readyFile, { force: true });
      const selection = await findAvailableBackendPort({
        startPort: DEFAULT_SERVER_PORT,
        scanSteps: DEFAULT_PORT_SCAN_STEPS,
        avoidPorts,
        logger,
      });
      if (this.shuttingDown) return;
      const startedAt = Date.now();
      const serverEntry = this.getServerEntryPath();
      const env = this.buildChildEnv({
        PORT: String(selection.port),
        HOST: '127.0.0.1',
        TX5DR_SERVER_READY_FILE: readyFile,
        TX5DR_SERVER_PORT_AUTO: '1',
        TX5DR_SERVER_PORT_SCAN_STEPS: String(DEFAULT_PORT_SCAN_STEPS),
        TX5DR_INTERNAL_SHUTDOWN_TOKEN: this.internalShutdownToken,
        TX5DR_NETWORK_ACCESS_FILE: this.getClientToolsReadyPath(),
        TX5DR_CONFIG_DIR: getAppConfigDir(),
        TX5DR_DATA_DIR: getAppDataDir(),
        TX5DR_CACHE_DIR: getAppCacheDir(),
        TX5DR_LOGS_DIR: getAppLogsDir(),
      });

      logger.info('Spawning embedded server', { attempt, port: selection.port, serverEntry });
      const child = spawn(this.getNodeBinary(), [serverEntry], {
        cwd: path.dirname(serverEntry),
        env,
        // The IPC channel lets the server stop itself if the supervisor dies.
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      });
      this.serverProcess = child;
      this.wireChildLogging('server', child);

      try {
        const ready = await awaitServerReadyWithCleanup({
          waitForServerReady: () => waitForServerReadyWithProbe({
            readyFile,
            readReadyFile: () => this.readServerReadyFile(startedAt),
            timeoutMs: 45_000,
            intervalMs: 250,
            healthFailureTimeoutMs: 12_000,
            logger,
          }),
          getServerProcess: () => this.serverProcess,
          setServerProcess: (proc) => { this.serverProcess = proc; },
          killProcess: (proc, name) => this.killProcess(proc, name),
        });
        this.selectedServerPort = ready.httpPort;
        return;
      } catch (error) {
        if (!this.shuttingDown && isRetryableBackendReadyError(error) && attempt < 3) {
          const badPort = getReadyErrorPort(error);
          if (badPort) avoidPorts.add(badPort);
          avoidPorts.add(selection.port);
          continue;
        }
        throw error;
      }
    }
  }

  private async ensureDesktopHttpsCert(): Promise<void> {
    const settings = this.settingsStore.load();
    const ensured = await ensureDefaultSelfSignedCertificate({
      configDir: getAppConfigDir(),
      hostname: os.hostname(),
      lanAddresses: getLanIpv4Addresses(),
      existingConfig: settings.desktopHttps,
    });
    if (ensured.changed) {
      this.settingsStore.save({ ...settings, desktopHttps: ensured.config });
    }
  }

  private buildWebGatewayEnv(): Record<string, string> {
    const settings = this.settingsStore.load();
    const listenHost = settings.remoteAccessPreset === 'local' ? '127.0.0.1' : '0.0.0.0';
    const httpsCfg = sanitizeDesktopHttpsConfig(settings.desktopHttps);
    const httpsEnable = settings.remoteAccessPreset !== 'local' && httpsCfg.enabled && Boolean(httpsCfg.certPath && httpsCfg.keyPath);
    const devWebPort = Number(process.env.TX5DR_WEB_DEV_PORT || process.env.WEB_PORT || DEFAULT_WEB_HTTP_PORT);
    const devGatewayPort = Number(process.env.TX5DR_APP_GATEWAY_PORT || (devWebPort + 1));
    const requestedPort = this.options.externalDevServer ? devGatewayPort : DEFAULT_WEB_HTTP_PORT;

    const env: Record<string, string> = {
      PORT: String(requestedPort),
      HOST: listenHost,
      PUBLIC: listenHost === '0.0.0.0' ? '1' : '0',
      TARGET: `http://127.0.0.1:${this.selectedServerPort || DEFAULT_SERVER_PORT}`,
      STATIC_DIR: this.getStaticWebDir(),
      HTTPS_ENABLE: httpsEnable ? '1' : '0',
      HTTPS_PORT: String(httpsCfg.httpsPort),
      HTTPS_CERT_FILE: httpsCfg.certPath ?? '',
      HTTPS_KEY_FILE: httpsCfg.keyPath ?? '',
      HTTPS_REDIRECT_EXTERNAL_HTTP: httpsCfg.redirectExternalHttp ? '1' : '0',
      TX5DR_CLIENT_TOOLS_READY_FILE: this.getClientToolsReadyPath(),
      TX5DR_CLIENT_TOOLS_LOG_FILE: this.getClientToolsLogPath(),
      TX5DR_WEB_LISTEN_HOST: listenHost,
      // The gateway writes the ready file the backend consumes; it must not
      // read its own shared path back as an injected network access file.
      TX5DR_NETWORK_ACCESS_FILE: '',
      // The gateway never calls the backend's internal endpoints.
      TX5DR_INTERNAL_SHUTDOWN_TOKEN: '',
    };

    if (this.options.externalDevServer) {
      env.DEV_WEB_TARGET = `http://127.0.0.1:${devWebPort}`;
    }
    return env;
  }

  private async startWebGateway(): Promise<void> {
    if (this.shuttingDown) return;
    const readyFile = this.getClientToolsReadyPath();
    fs.mkdirSync(path.dirname(readyFile), { recursive: true });
    fs.rmSync(readyFile, { force: true });

    const gatewayEntry = this.getWebGatewayEntryPath();
    const env = this.buildChildEnv(this.buildWebGatewayEnv());
    logger.info('Spawning client-tools web gateway', { gatewayEntry });
    const child = spawn(this.getNodeBinary(), [gatewayEntry], {
      cwd: path.dirname(gatewayEntry),
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.webProcess = child;
    this.wireChildLogging('client-tools', child);

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (this.shuttingDown) return;
      if (hasChildExited(child)) {
        throw new Error(`Web gateway exited unexpectedly (code=${child.exitCode}, signal=${child.signalCode})`);
      }
      const ready = this.readWebGatewayReadyFile(child.pid);
      if (ready) {
        if (!ready.httpOk || !ready.httpPort) {
          throw new Error(ready.error?.message || 'Web gateway failed to bind HTTP port');
        }
        this.selectedWebPort = ready.httpPort;
        this.selectedHttpsPort = ready.httpsOk ? ready.httpsPort : null;
        await this.refreshEmbeddedServerDiscovery();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Timed out waiting for web gateway ready file');
  }

  private readWebGatewayReadyFile(expectedPid?: number): WebGatewayReadyState | null {
    try {
      const readyPath = this.getClientToolsReadyPath();
      if (!fs.existsSync(readyPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(readyPath, 'utf8')) as WebGatewayReadyState;
      if (expectedPid && parsed.pid !== expectedPid) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async restartWebGateway(): Promise<void> {
    if (this.shuttingDown) return;
    if (this.webProcess) {
      await this.killProcess(this.webProcess, 'client-tools', { softTimeoutMs: 1000, forceTimeoutMs: 400 });
      this.webProcess = null;
    }
    await this.ensureDesktopHttpsCert();
    await this.startWebGateway();
  }

  private wireChildLogging(name: string, child: ChildProcess): void {
    const output = drainChildOutput(child, {
      onLine: (stream, line) => logger.debug(`[child:${name}:${stream}] ${line}`),
    });
    child.on('exit', (code, signal) => {
      if (!this.intentionalShutdowns.has(child) && !this.shuttingDown) {
        logger.warn(`Child process exited unexpectedly`, { name, code, signal, recentStderr: output.recentStderr() });
      }
    });
    child.on('error', (error) => {
      logger.error(`Child process spawn error`, { name, message: error.message });
    });
  }

  private killProcess(
    proc: ChildProcess | null,
    name: string,
    options: { softTimeoutMs?: number; forceTimeoutMs?: number } = {},
  ): Promise<ChildShutdownResult> {
    const startedAt = Date.now();
    if (!proc || hasChildExited(proc)) {
      return Promise.resolve({ name, durationMs: 0, forced: false, skipped: true });
    }
    const softTimeoutMs = options.softTimeoutMs ?? 2000;
    const forceTimeoutMs = options.forceTimeoutMs ?? 500;
    this.intentionalShutdowns.add(proc);

    return new Promise((resolve) => {
      let finished = false;
      let forced = false;
      let softTimer: NodeJS.Timeout | null = null;
      let forceTimer: NodeJS.Timeout | null = null;

      const finish = () => {
        if (finished) return;
        finished = true;
        if (softTimer) clearTimeout(softTimer);
        if (forceTimer) clearTimeout(forceTimer);
        proc.off('exit', onExit);
        resolve({ name, durationMs: Date.now() - startedAt, forced, skipped: false });
      };

      const onExit = () => finish();

      const escalate = () => {
        if (hasChildExited(proc)) {
          finish();
          return;
        }
        forced = true;
        try {
          if (process.platform === 'win32' && proc.pid) {
            spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          } else {
            proc.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
        forceTimer = setTimeout(finish, forceTimeoutMs);
      };

      proc.once('exit', onExit);
      softTimer = setTimeout(escalate, softTimeoutMs);
      try {
        proc.kill('SIGTERM');
      } catch {
        escalate();
      }
    });
  }

  private async refreshEmbeddedServerDiscovery(): Promise<void> {
    if (!this.selectedServerPort) return;
    if (!this.options.externalDevServer && (!this.serverProcess || hasChildExited(this.serverProcess))) return;
    const port = this.selectedServerPort;
    await new Promise<void>((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/system/internal/refresh-discovery',
        method: 'POST',
        timeout: 5_000,
        headers: {
          'content-type': 'application/json',
          'x-tx5dr-internal-token': this.internalShutdownToken,
        },
      }, (res) => {
        res.resume();
        res.on('end', () => resolve());
      });
      req.on('error', () => resolve());
      req.on('timeout', () => {
        req.destroy();
        resolve();
      });
      req.end('{}');
    });
  }

  async prepareEmbeddedServerShutdown(reason: string): Promise<boolean> {
    if (!this.serverProcess || hasChildExited(this.serverProcess) || !this.selectedServerPort) {
      return true;
    }
    const port = this.selectedServerPort;
    return new Promise((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/system/internal/prepare-shutdown',
        method: 'POST',
        timeout: 45_000,
        headers: {
          'content-type': 'application/json',
          'x-tx5dr-internal-token': this.internalShutdownToken,
        },
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve(isPrepareShutdownSuccess(res.statusCode, body)));
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.end(JSON.stringify({ reason }));
    });
  }

  async stopAllChildren(): Promise<ChildShutdownResult[]> {
    const results: ChildShutdownResult[] = [];
    for (const [stationId, gateway] of this.remoteGateways) {
      await gateway.stop().catch(() => undefined);
      this.remoteGateways.delete(stationId);
    }
    if (this.webProcess) {
      results.push(await this.killProcess(this.webProcess, 'client-tools', { softTimeoutMs: 1000, forceTimeoutMs: 400 }));
      this.webProcess = null;
    }
    if (this.serverProcess) {
      await this.prepareEmbeddedServerShutdown('app-quit').catch(() => false);
      results.push(await this.killProcess(this.serverProcess, 'server', { softTimeoutMs: 45_000, forceTimeoutMs: 2_000 }));
      this.serverProcess = null;
    }
    if (this.shellStaticServer) {
      const srv = this.shellStaticServer;
      this.shellStaticServer = null;
      this.shellStaticOrigin = null;
      await new Promise<void>(resolve => srv.close(() => resolve()));
    }
    return results;
  }

  async prepareForUpdateInstall(): Promise<{ backupPath: string }> {
    if (this.serverProcess && !hasChildExited(this.serverProcess)) {
      const prepared = await this.prepareEmbeddedServerShutdown('desktop-update');
      if (!prepared) {
        throw new Error('update_shutdown_not_safe');
      }
    }
    const results = await this.stopAllChildren();
    if (results.some(r => r.forced)) {
      throw new Error('update_shutdown_forced');
    }
    const configDir = getAppConfigDir();
    const dataDir = getAppDataDir();
    const backupDestination = path.join(path.dirname(dataDir), 'TX-5DR-update-backups');
    const backupPath = await createUpdateBackup(
      [configDir, dataDir],
      backupDestination,
      BUILD_INFO,
      {
        sessionDataDir: configDir,
        excludeDirs: [
          getAppLogsDir(),
          getAppCacheDir(),
          path.join(dataDir, 'webview-profiles'),
          path.join(dataDir, 'EBWebView'),
        ],
      },
    );
    logger.info('Pre-update backup created', { backupPath });
    return { backupPath };
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.stopDiscovery();
    this.startupLogs.dispose();
    await this.stopAllChildren();
  }

  // ===== Backend auth helper =====

  private requestBackendJson(
    reqPath: string,
    reqOptions: { method?: string; body?: unknown; authorization?: string } = {},
  ): Promise<{ statusCode: number; body: unknown }> {
    const port = this.selectedServerPort || DEFAULT_SERVER_PORT;
    return new Promise((resolve, reject) => {
      const payload = reqOptions.body !== undefined ? JSON.stringify(reqOptions.body) : null;
      const headers: Record<string, string> = { accept: 'application/json' };
      if (payload) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(payload));
      }
      if (reqOptions.authorization) {
        headers.authorization = reqOptions.authorization;
      }
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: reqOptions.method ?? 'GET',
        timeout: 5_000,
        headers,
      }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          let parsed: unknown = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { parsed = data; }
          resolve({ statusCode: res.statusCode ?? 0, body: parsed });
        });
      });
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('backend_request_timeout')));
      if (payload) req.write(payload);
      req.end();
    });
  }

  async buildAuthenticatedUrl(baseUrl?: string): Promise<string> {
    const target = baseUrl || this.getWebUrl();
    try {
      return await this.browserLoginAuth.buildAuthenticatedUrl(target);
    } catch (error) {
      logger.warn('Failed to attach browser login code; falling back to unauthenticated URL', {
        message: error instanceof Error ? error.message : String(error),
      });
      return target;
    }
  }

  async checkServerHealth(): Promise<boolean> {
    if (!this.selectedServerPort) return false;
    const probe = await probeTx5drServer(`http://127.0.0.1:${this.selectedServerPort}`, 2000);
    return probe.ok;
  }

  // ===== Config / HTTPS / Remote Access / Shortcuts =====

  getWhitelistedConfig(key: string): unknown {
    if (!isBridgeConfigKey(key)) throw new Error('config_key_not_allowed');
    const settings = this.settingsStore.load() as unknown as Record<string, unknown>;
    return settings[key] ?? null;
  }

  setWhitelistedConfig(key: string, value: unknown): void {
    if (!isBridgeConfigKey(key)) throw new Error('config_key_not_allowed');
    if (!isValidBridgeConfigValue(key, value)) throw new Error('config_value_invalid');
    const settings = this.settingsStore.load();
    (settings as unknown as Record<string, unknown>)[key] = value;
    if (!this.settingsStore.save(settings)) {
      throw new Error('config_write_failed');
    }
  }

  getAllWhitelistedConfig(): Record<string, unknown> {
    const settings = this.settingsStore.load() as unknown as Record<string, unknown>;
    return Object.fromEntries(listBridgeConfigKeys().map(key => [key, settings[key] ?? null]));
  }

  async getDesktopHttpsStatus(): Promise<DesktopHttpsStatus> {
    const settings = this.settingsStore.load();
    return buildDesktopHttpsStatus({
      configDir: getAppConfigDir(),
      config: settings.desktopHttps,
      hostname: os.hostname(),
      httpPort: this.selectedWebPort || DEFAULT_WEB_HTTP_PORT,
      httpsPort: this.selectedHttpsPort,
      lanAddresses: getLanIpv4Addresses(),
    });
  }

  private async persistDesktopHttpsConfig(next: PersistentDesktopHttpsConfig): Promise<DesktopHttpsStatus> {
    const current = this.settingsStore.load();
    this.settingsStore.save({ ...current, desktopHttps: next });
    if (this.webProcess && this.selectedServerPort) {
      await this.restartWebGateway();
    }
    return this.getDesktopHttpsStatus();
  }

  async generateSelfSignedHttps(): Promise<DesktopHttpsStatus> {
    const current = this.settingsStore.load();
    const next = await generateSelfSignedCertificate({
      configDir: getAppConfigDir(),
      hostname: os.hostname(),
      lanAddresses: getLanIpv4Addresses(),
      existingConfig: current.desktopHttps,
    });
    return this.persistDesktopHttpsConfig(next);
  }

  async importPemHttps(certPath: string, keyPath: string): Promise<DesktopHttpsStatus> {
    if (!certPath || !keyPath) throw new Error('certificate_paths_required');
    const current = this.settingsStore.load();
    const next = await importPemCertificate({
      configDir: getAppConfigDir(),
      certPath,
      keyPath,
      existingConfig: current.desktopHttps,
    });
    return this.persistDesktopHttpsConfig(next);
  }

  async applyHttpsSettings(update: {
    enabled?: boolean;
    mode?: DesktopHttpsMode;
    httpsPort?: number;
    redirectExternalHttp?: boolean;
  }): Promise<DesktopHttpsStatus> {
    const current = this.settingsStore.load();
    const next = sanitizeDesktopHttpsConfig({ ...current.desktopHttps, ...update });
    if (next.enabled && next.mode === 'self-signed') {
      const ensured = await ensureDefaultSelfSignedCertificate({
        configDir: getAppConfigDir(),
        hostname: os.hostname(),
        lanAddresses: getLanIpv4Addresses(),
        existingConfig: next,
      });
      return this.persistDesktopHttpsConfig(ensured.config);
    }
    return this.persistDesktopHttpsConfig(next);
  }

  async disableHttps(): Promise<DesktopHttpsStatus> {
    const current = this.settingsStore.load();
    const next = await disableDesktopHttps(current.desktopHttps);
    return this.persistDesktopHttpsConfig(next);
  }

  getRemoteAccessPreset(): RemoteAccessPreset {
    return this.settingsStore.load().remoteAccessPreset;
  }

  async applyRemoteAccessPreset(preset: RemoteAccessPreset): Promise<{ preset: RemoteAccessPreset; https: DesktopHttpsStatus }> {
    if (!['local', 'lan', 'public'].includes(preset)) throw new Error('invalid_remote_access_preset');
    const previous = this.settingsStore.load();
    const next: DesktopSettings = {
      ...previous,
      remoteAccessPreset: preset,
      desktopHttps: sanitizeDesktopHttpsConfig({
        ...previous.desktopHttps,
        enabled: preset !== 'local',
        mode: preset === 'public' && previous.desktopHttps.mode === 'imported-pem' ? 'imported-pem' : 'self-signed',
        redirectExternalHttp: preset !== 'local',
      }),
    };
    this.settingsStore.save(next);
    try {
      if (preset !== 'local' && next.desktopHttps.mode === 'self-signed') {
        const ensured = await ensureDefaultSelfSignedCertificate({
          configDir: getAppConfigDir(),
          hostname: os.hostname(),
          lanAddresses: getLanIpv4Addresses(),
          existingConfig: next.desktopHttps,
        });
        this.settingsStore.save({ ...next, desktopHttps: ensured.config });
      }
      if (this.webProcess && this.selectedServerPort) {
        await this.restartWebGateway();
      }
      return { preset, https: await this.getDesktopHttpsStatus() };
    } catch (error) {
      this.settingsStore.save(previous);
      if (this.webProcess && this.selectedServerPort) {
        await this.restartWebGateway().catch(() => undefined);
      }
      throw error;
    }
  }

  getShortcutsConfig(): ShortcutConfig {
    return this.settingsStore.load().shortcuts;
  }

  setShortcutsConfig(config: unknown): ShortcutConfig {
    const normalized = normalizeShortcutConfig(config);
    const current = this.settingsStore.load();
    if (!this.settingsStore.save({ ...current, shortcuts: normalized })) {
      throw new Error('failed_to_persist_shortcut_config');
    }
    return normalized;
  }

  getShortcutToggles(): ShortcutToggles {
    return this.settingsStore.load().shortcutToggles;
  }

  setShortcutToggles(toggles: unknown): ShortcutToggles {
    const normalized = normalizeShortcutToggles(toggles);
    const current = this.settingsStore.load();
    if (!this.settingsStore.save({ ...current, shortcutToggles: normalized })) {
      throw new Error('failed_to_persist_shortcut_toggles');
    }
    return normalized;
  }

  async resolveAppPath(requestedPath: unknown): Promise<OpenablePathDecision> {
    return resolveOpenableAppPath(requestedPath, { roots: getAppRoots() });
  }

  // ===== Stations, Discovery & Remote Gateways =====

  setOpenStations(ids: string[], activeStationId?: string): void {
    this.openStationIds.clear();
    for (const id of ids) this.openStationIds.add(id);
    if (activeStationId) {
      const current = this.settingsStore.load();
      if (activeStationId === EMBEDDED_STATION_ID || findRemoteStation(current.stations, activeStationId)) {
        if (current.stations.activeStationId !== activeStationId) {
          this.settingsStore.save({
            ...current,
            stations: { ...current.stations, activeStationId },
          });
        }
      }
    }
    this.broadcastStationsState();
  }

  setStationManagerSubscribed(delta: number): void {
    this.stationSubscribers = Math.max(0, this.stationSubscribers + delta);
    if (this.stationSubscribers > 0) {
      this.startDiscovery();
    } else {
      this.stopDiscovery();
    }
  }

  private startDiscovery(): void {
    if (this.discovery?.running) return;
    this.discovery = new StationDiscovery({
      browse: (onUp, onDown) => {
        const bonjour = new Bonjour();
        this.bonjourInstance = bonjour;
        const browser = bonjour.find({ type: STATION_SERVICE_TYPE }, (service) => {
          onUp({
            name: service.name,
            port: service.port,
            addresses: service.addresses,
            txt: service.txt as Record<string, unknown> | undefined,
          });
        });
        browser.on('down', (service: { name: string; port: number; addresses?: string[]; txt?: Record<string, unknown> }) => {
          onDown({
            name: service.name,
            port: service.port,
            addresses: service.addresses,
            txt: service.txt,
          });
        });
        return {
          stop: () => {
            try { browser.stop(); } catch { /* ignore */ }
            try { bonjour.destroy(); } catch { /* ignore */ }
            this.bonjourInstance = null;
          },
        };
      },
      describe: async (candidate) => {
        const result = await probeStation(candidate.url);
        if (result.kind !== 'ok') return null;
        if (result.identity.instanceId.toLowerCase() !== candidate.instanceId) return null;
        return {
          label: candidate.serviceName || new URL(candidate.url).host,
          hostVersion: result.identity.hostVersion,
        };
      },
      onChange: () => this.broadcastStationsState(),
    });
    this.discovery.start();
  }

  private stopDiscovery(): void {
    this.discovery?.stop();
    this.discovery = null;
    if (this.bonjourInstance) {
      try { this.bonjourInstance.destroy(); } catch { /* ignore */ }
      this.bonjourInstance = null;
    }
  }

  buildStationsState(): DesktopStationsState {
    const settings = this.settingsStore.load();
    const startupError = this.startupLogs.getStartupError();
    const discovered = (this.discovery?.list() ?? []).map((item) => {
      const existing = settings.stations.profiles.find(p => p.lastIdentity?.instanceId === item.instanceId || p.url === item.url);
      return {
        ...item,
        profileId: existing?.id ?? null,
      };
    });
    return {
      activeStationId: settings.stations.activeStationId,
      openStationIds: [...this.openStationIds],
      embedded: {
        id: EMBEDDED_STATION_ID,
        status: this.embeddedStatus,
        error: startupError ? { title: startupError.title, message: startupError.message } : null,
      },
      profiles: settings.stations.profiles.map(profile => ({
        id: profile.id,
        label: profile.label,
        url: profile.url,
        pinnedFingerprint256: profile.tls?.fingerprint256 ?? null,
        lastIdentity: profile.lastIdentity ?? null,
      })),
      connections: Object.fromEntries(this.remoteConnections.entries()),
      discovered,
    };
  }

  private broadcastStationsState(): void {
    this.emit({ type: 'stations', payload: this.buildStationsState() });
  }

  async probeStationUrl(rawUrl: string): Promise<{ url?: string } & (StationProbeResult | { kind: 'invalid-url'; reason: string })> {
    const normalized = normalizeStationUrl(rawUrl);
    if (!normalized.ok) return { kind: 'invalid-url', reason: normalized.reason };
    const result = await probeStation(normalized.url);
    return { url: normalized.url, ...result };
  }

  saveStation(input: { id?: string; label: string; url: string; trustFingerprint256?: string | null }): RemoteStationProfile {
    const current = this.settingsStore.load();
    const normalized = normalizeStationUrl(input.url);
    if (!normalized.ok) throw new Error(`invalid_station_url:${normalized.reason}`);

    let profile: RemoteStationProfile;
    const existing = input.id ? findRemoteStation(current.stations, input.id) : null;
    if (existing) {
      profile = {
        ...existing,
        label: input.label.trim() || new URL(normalized.url).host,
        url: normalized.url,
        tls: input.trustFingerprint256
          ? { fingerprint256: input.trustFingerprint256, pinnedAt: new Date().toISOString() }
          : existing.tls,
      };
    } else {
      profile = createRemoteStationProfile({ label: input.label, url: normalized.url }, current.stations.profiles);
      if (input.trustFingerprint256) {
        profile = {
          ...profile,
          tls: { fingerprint256: input.trustFingerprint256, pinnedAt: new Date().toISOString() },
        };
      }
    }

    const updatedStations = upsertRemoteStation(current.stations, profile);
    this.settingsStore.save({ ...current, stations: updatedStations });
    this.broadcastStationsState();
    return profile;
  }

  async removeStation(stationId: string): Promise<void> {
    await this.stopRemoteGateway(stationId);
    this.remoteConnections.delete(stationId);
    this.openStationIds.delete(stationId);
    const current = this.settingsStore.load();
    const updatedStations = removeRemoteStation(current.stations, stationId);
    this.settingsStore.save({ ...current, stations: updatedStations });
    this.broadcastStationsState();
  }

  trustStationCertificate(stationId: string, fingerprint256: string): RemoteStationProfile {
    const current = this.settingsStore.load();
    const profile = findRemoteStation(current.stations, stationId);
    if (!profile) throw new Error('station_not_found');
    const updated: RemoteStationProfile = {
      ...profile,
      tls: { fingerprint256, pinnedAt: new Date().toISOString() },
    };
    this.settingsStore.save({ ...current, stations: upsertRemoteStation(current.stations, updated) });
    this.broadcastStationsState();
    return updated;
  }

  async connectRemoteStation(stationId: string): Promise<{ ok: true; origin: string; profile: RemoteStationProfile } | { ok: false; state: DesktopStationsState['connections'][string] }> {
    const current = this.settingsStore.load();
    const profile = findRemoteStation(current.stations, stationId);
    if (!profile) throw new Error('station_not_found');

    this.remoteConnections.set(stationId, { stationId, phase: 'probing' });
    this.broadcastStationsState();

    const probe = await probeStation(profile.url, { pinnedFingerprint256: profile.tls?.fingerprint256 ?? null });
    if (probe.kind !== 'ok') {
      const failedState: DesktopStationsState['connections'][string] =
        probe.kind === 'certificate-untrusted'
          ? { stationId, phase: 'needs-trust', certificate: probe.certificate }
          : probe.kind === 'certificate-changed'
            ? {
                stationId,
                phase: 'failed',
                error: { kind: 'certificate-changed' },
                changed: { expected: probe.expected, actual: probe.actual },
              }
            : probe.kind === 'bridge-too-old'
              ? { stationId, phase: 'failed', error: { kind: 'bridge-too-old', required: probe.required } }
              : probe.kind === 'redirect'
                ? { stationId, phase: 'failed', error: { kind: 'redirect', location: probe.location } }
                : probe.kind === 'not-a-station'
                  ? { stationId, phase: 'failed', error: { kind: 'not-a-station', code: String(probe.status ?? '') } }
                  : { stationId, phase: 'failed', error: { kind: 'unreachable', code: probe.code } };
      this.remoteConnections.set(stationId, failedState);
      this.broadcastStationsState();
      return { ok: false, state: failedState };
    }

    // Record last seen identity
    const refreshed: RemoteStationProfile = {
      ...profile,
      lastIdentity: {
        instanceId: probe.identity.instanceId,
        hostVersion: probe.identity.hostVersion,
        seenAt: new Date().toISOString(),
      },
    };
    this.settingsStore.save({
      ...current,
      stations: upsertRemoteStation({ ...current.stations, activeStationId: stationId }, refreshed),
    });

    this.remoteConnections.set(stationId, { stationId, phase: 'gateway' });
    this.broadcastStationsState();

    let supervisor = this.remoteGateways.get(stationId);
    if (!supervisor) {
      supervisor = new RemoteGatewaySupervisor({
        paths: {
          readyFile: path.join(getAppCacheDir(), `remote-gateway-${stationId}-ready.json`),
          logFile: path.join(getAppLogsDir(), `remote-gateway-${stationId}.log`),
        },
        spawn: (gatewayEnv) => {
          const child = spawn(this.getNodeBinary(), [this.getRemoteGatewayEntryPath()], {
            cwd: path.dirname(this.getRemoteGatewayEntryPath()),
            env: this.buildChildEnv(gatewayEnv),
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
          this.wireChildLogging(`remote-gateway:${stationId}`, child);
          return child;
        },
        stop: async (child) => {
          await this.killProcess(child, `remote-gateway:${stationId}`, { softTimeoutMs: 1000, forceTimeoutMs: 400 });
        },
      });
      this.remoteGateways.set(stationId, supervisor);
    }

    try {
      await supervisor.ensure(refreshed);
    } catch (error) {
      const code = error instanceof RemoteGatewayStartError ? error.code : 'GATEWAY_ERROR';
      const failedState: DesktopStationsState['connections'][string] = {
        stationId,
        phase: 'failed',
        error: { kind: 'gateway', code },
      };
      this.remoteConnections.set(stationId, failedState);
      this.broadcastStationsState();
      return { ok: false, state: failedState };
    }

    const origin = gatewayOrigin(refreshed);
    this.remoteConnections.set(stationId, { stationId, phase: 'connected' });
    this.broadcastStationsState();
    return { ok: true, origin, profile: refreshed };
  }

  async stopRemoteGateway(stationId: string): Promise<void> {
    const gateway = this.remoteGateways.get(stationId);
    if (gateway) {
      this.remoteGateways.delete(stationId);
      await gateway.stop().catch(() => undefined);
    }
  }

  getStationProfile(stationId: string): RemoteStationProfile | null {
    return findRemoteStation(this.settingsStore.load().stations, stationId);
  }

  /**
   * Resolves a loopback URL for `station-manager.html` that stays reachable even
   * when the embedded server fails to start (so operators can always recover by
   * connecting to a remote station).
   */
  async getStationManagerUrl(): Promise<{ origin: string; url: string }> {
    if (this.embeddedStatus === 'ready' && this.selectedWebPort) {
      const origin = this.getWebUrl();
      return { origin, url: `${origin}/station-manager.html` };
    }
    if (this.options.externalDevServer) {
      const devWebPort = Number(process.env.TX5DR_WEB_DEV_PORT || process.env.WEB_PORT || DEFAULT_WEB_HTTP_PORT);
      const origin = `http://127.0.0.1:${devWebPort}`;
      return { origin, url: `${origin}/station-manager.html` };
    }
    if (this.shellStaticOrigin) {
      return { origin: this.shellStaticOrigin, url: `${this.shellStaticOrigin}/station-manager.html` };
    }

    const staticRoot = path.resolve(this.getStaticWebDir());
    const mimeTypes: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
    };

    const server = http.createServer((req, res) => {
      const reqPath = new URL(req.url || '/station-manager.html', 'http://127.0.0.1').pathname;
      const rel = reqPath === '/' ? 'station-manager.html' : reqPath.replace(/^\/+/, '');
      const fullPath = path.resolve(staticRoot, rel);
      if (!fullPath.startsWith(staticRoot + path.sep) && fullPath !== staticRoot) {
        res.writeHead(403);
        res.end();
        return;
      }
      fs.readFile(fullPath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end();
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'content-type': mimeTypes[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    this.shellStaticServer = server;
    this.shellStaticOrigin = `http://127.0.0.1:${port}`;
    return { origin: this.shellStaticOrigin, url: `${this.shellStaticOrigin}/station-manager.html` };
  }
}

export type {
  DesktopBridgeCapability,
  DesktopUpdateStatus,
  StartupLogsPayload,
  TauriUpdatePayload,
};
export { toStationCandidate };
