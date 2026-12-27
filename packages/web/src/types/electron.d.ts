import type { UpdateSelection } from '@tx5dr/contracts';
import type { StationSessionEvent, DesktopBridgeInfo, DesktopHttpsMode, DesktopHttpsStatus } from '@tx5dr/contracts';
import type { ShortcutConfig, ShortcutActionId, ShortcutToggles } from '../utils/shortcutPreferences';
import type { VoicePttShortcutPreset } from '../utils/voicePttShortcutPreferences';

export type DesktopUpdateSource = 'oss' | 'github';


interface ShortcutRegistrationStatus {
  config: ShortcutConfig;
  registered: Array<{ actionId: ShortcutActionId; accelerator: string }>;
  failed: Array<{ actionId: ShortcutActionId; accelerator: string; reason: string }>;
}

interface ShortcutCommandPayload {
  actionId: ShortcutActionId;
  accelerator?: string;
  source: 'electron';
}

interface ShortcutRecordedPayload {
  actionId: ShortcutActionId;
  binding: ShortcutConfig[ShortcutActionId];
}

interface ShortcutRecordingCancelledPayload {
  actionId: ShortcutActionId;
}

interface VoicePttShortcutConfigPayload {
  enabled: boolean;
  preset: VoicePttShortcutPreset;
}

export interface VoicePttShortcutCommandPayload {
  type: 'keydown' | 'keyup';
  code: string;
  key: string;
  repeat: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  location: number;
  source: 'electron-before-input';
}

export interface DesktopUpdateRecentCommit {
  id: string;
  shortId: string;
  title: string;
  publishedAt: string | null;
}

export type DesktopUpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'unsupported' | 'error';

export interface DesktopDownloadProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface DesktopUpdateStatus extends UpdateSelection {
  channel: 'release' | 'nightly';
  currentVersion: string;
  currentCommit: string | null;
  currentPublishedAt: string | null;
  checking: boolean;
  updateAvailable: boolean;
  latestVersion: string | null;
  latestCommit: string | null;
  latestCommitTitle: string | null;
  recentCommits: DesktopUpdateRecentCommit[];
  publishedAt: string | null;
  releaseNotes: string | null;
  downloadUrl: string | null;
  downloadOptions: Array<{
    name: string;
    url: string;
    packageType: string;
    platform: string;
    arch: string;
    recommended: boolean;
    source: DesktopUpdateSource;
    autoUpdateSupported: boolean;
    autoUpdateTarget: string | null;
    installerFamily: string | null;
  }>;
  metadataSource: DesktopUpdateSource | null;
  downloadSource: DesktopUpdateSource | null;
  errorMessage: string | null;
  target: 'app';
  distribution: 'app';
  identity: string | null;
  websiteUrl: string;
  phase: DesktopUpdatePhase;
  autoUpdateSupported: boolean;
  autoUpdateTarget: string | null;
  autoUpdateInstallerFamily: string | null;
  autoUpdateReason: string | null;
  requiredSystemVersion?: string | null;
  currentSystemVersion?: string | null;
  downloadProgress: DesktopDownloadProgress | null;
  downloaded: boolean;
  pendingInstallIdentity: string | null;
  lastInstallFailed: boolean;
}

type StartupLogSourceId = 'app' | 'server' | 'client-tools';
type StartupErrorKind =
  | 'vc_runtime'
  | 'server_timeout'
  | 'web_timeout'
  | 'port_conflict'
  | 'native_module'
  | 'child_crash'
  | 'child_start_failed'
  | 'unknown';
type StartupErrorActionId = 'open-vc-runtime-download';

interface StartupLogLine {
  id: number;
  source: StartupLogSourceId;
  text: string;
  time: string;
}

interface StartupLogSourceStatus {
  source: StartupLogSourceId;
  label: string;
  path: string;
  exists: boolean;
  size: number;
  error: string | null;
}

interface StartupLogsPayload {
  snapshot: boolean;
  sources: StartupLogSourceStatus[];
  lines: StartupLogLine[];
  startupError: StartupErrorPayload | null;
}

interface StartupErrorPayload {
  kind: StartupErrorKind;
  title: string;
  message: string;
  detail?: string;
  processName?: string;
  actions?: StartupErrorAction[];
}

interface StartupErrorAction {
  id: StartupErrorActionId;
  label: string;
  style: 'primary';
}

/**
 * Desktop shell bridge. Every namespace and member is present only when the
 * shell granted the matching capability to this page (see `bridge`), so callers
 * feature-detect each member they use.
 */
interface ElectronAPI {
  /** Absent when the page runs in a shell that predates the bridge contract. */
  bridge?: DesktopBridgeInfo;
  fs?: {
    selectFile?(options?: {
      title?: string;
      filters?: Array<{ name: string; extensions: string[] }>;
    }): Promise<string | null>;
    selectDirectory?(options?: { title?: string }): Promise<string | null>;
    saveFile?(options: {
      title?: string;
      defaultName: string;
      filters?: Array<{ name: string; extensions: string[] }>;
      data: Uint8Array;
    }): Promise<{ canceled: boolean; filePath?: string }>;
  };
  app?: {
    ft8Activity?(action: 'probe' | 'preview' | 'stop' | 'update', snapshot?: import('../notifications/ft8Activity').Snapshot): Promise<number>;
    getVersion?(): Promise<string>;
    getBuildInfo?(): Promise<unknown>;
    quit?(): Promise<void>;
    restart?(): Promise<void>;
  };
  updater?: {
    getStatus(): Promise<DesktopUpdateStatus>;
    check(): Promise<DesktopUpdateStatus>;
    setChannel(channel: 'release' | 'nightly'): Promise<DesktopUpdateStatus>;
    download(request: { identity: string; allowDowngrade: boolean }): Promise<DesktopUpdateStatus>;
    installAndRestart(request: { identity: string; allowDowngrade: boolean }): Promise<DesktopUpdateStatus>;
    openDownload(url?: string): Promise<void>;
    onStatus(callback: (status: DesktopUpdateStatus) => void): () => void;
  };
  startupLogs?: {
    openFolder(): Promise<void>;
    runAction(actionId: StartupErrorActionId): Promise<void>;
    subscribe(callback: (payload: StartupLogsPayload) => void): Promise<() => Promise<void>>;
  };
  window?: {
    openAbout?(): Promise<void>;
    openLogbookWindow?(queryString: string): Promise<void>;
    openLiveMapWindow?(queryString: string): Promise<void>;
    openPluginPageWindow?(queryString: string): Promise<void>;
    openSpectrumWindow?(): Promise<void>;
    onSpectrumWindowClosed?(callback: () => void): () => void;
    getZoomFactor?(): number;
    /** Native window corner radius in points (macOS desktop app), or null. */
    getCornerRadius?(): number | null;
  };
  shell?: {
    openExternal?(url: string): Promise<void>;
    openPath?(path: string): Promise<string>;
  };
  config?: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
    getAll(): Promise<Record<string, unknown>>;
  };
  /**
   * Global shortcuts of the desktop shell. Every station window can read them and
   * receive their commands; only the embedded station may change them, so the
   * setters are absent in remote station windows.
   */
  shortcuts?: {
    getConfig(): Promise<ShortcutConfig>;
    setConfig?(config: ShortcutConfig): Promise<ShortcutRegistrationStatus>;
    getToggles(): Promise<ShortcutToggles>;
    setToggles?(toggles: ShortcutToggles): Promise<ShortcutRegistrationStatus>;
    register?(config?: ShortcutConfig): Promise<ShortcutRegistrationStatus>;
    startRecording?(actionId: ShortcutActionId): Promise<void>;
    stopRecording?(): Promise<void>;
    onCommand(callback: (payload: ShortcutCommandPayload) => void): () => void;
    onRecorded(callback: (payload: ShortcutRecordedPayload) => void): () => void;
    onRecordingCancelled(callback: (payload: ShortcutRecordingCancelledPayload) => void): () => void;
  };
  voicePttShortcut?: {
    setConfig(config: VoicePttShortcutConfigPayload): Promise<void>;
    onCommand(callback: (payload: VoicePttShortcutCommandPayload) => void): () => void;
  };
  https?: {
    getStatus(): Promise<DesktopHttpsStatus>;
    getShareUrls(): Promise<string[]>;
    generateSelfSigned(): Promise<DesktopHttpsStatus>;
    importPemCertificate(certPath: string, keyPath: string): Promise<DesktopHttpsStatus>;
    applySettings(update: {
      enabled?: boolean;
      mode?: DesktopHttpsMode;
      httpsPort?: number;
      redirectExternalHttp?: boolean;
    }): Promise<DesktopHttpsStatus>;
    disable(): Promise<DesktopHttpsStatus>;
  };
  /**
   * Stations of the desktop shell. Station pages get `openManager` and
   * `getCurrent`; the management calls exist only on the shell's own pages.
   * Results are untyped here and decoded with the contracts schemas.
   */
  stations?: {
    openManager?(): Promise<void>;
    sessionChanged?(event: StationSessionEvent): Promise<unknown>;
    getCurrent?(): Promise<unknown>;
    getState?(): Promise<unknown>;
    subscribe?(callback: (state: unknown) => void): Promise<() => Promise<void>>;
    probe?(url: string): Promise<unknown>;
    save?(input: { id?: string; label: string; url: string; trustFingerprint256?: string | null }): Promise<{ id: string }>;
    remove?(id: string): Promise<void>;
    connect?(id: string): Promise<void>;
    trustCertificate?(id: string, fingerprint256: string): Promise<void>;
  };
  remoteAccess?: {
    getPreset(): Promise<'local' | 'lan' | 'public'>;
    applyPreset(preset: 'local' | 'lan' | 'public'): Promise<{ preset: 'local' | 'lan' | 'public'; https: DesktopHttpsStatus }>;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
