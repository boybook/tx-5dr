import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  EmptyReleaseChannelError,
  fetchChannelManifest,
  releaseIdentity,
  updateOperation,
} from '@tx5dr/core';
import {
  UpdateInstallRequestSchema,
  UpdatePreferencesSchema,
  type ReleaseManifest,
  type SystemUpdateChannel,
  type UpdateSelection,
} from '@tx5dr/contracts';
import { getAppConfigDir } from './appPaths.js';
import { BUILD_INFO } from './generated/buildInfo.js';
import { createLogger } from './utils/logger.js';

const logger = createLogger('UpdateFeed');

const WEBSITE_URL = 'https://tx5dr.com';
const PENDING_UPDATE_FILE = 'pending-update-install.json';
const RECENT_COMMITS_LIMIT = 10;

export type DesktopUpdateSource = 'oss' | 'github';
export type DesktopUpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'unsupported'
  | 'error';

export interface DesktopDownloadProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface DesktopDownloadOption {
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
}

export interface DesktopUpdateRecentCommit {
  id: string;
  shortId: string;
  title: string;
  publishedAt: string | null;
}

export interface DesktopUpdateStatus extends UpdateSelection {
  channel: SystemUpdateChannel;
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
  downloadOptions: DesktopDownloadOption[];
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
  /** Lowest OS version the latest release supports, when the manifest states one. */
  requiredSystemVersion: string | null;
  /** This machine's OS version, when known. */
  currentSystemVersion: string | null;
  downloadProgress: DesktopDownloadProgress | null;
  downloaded: boolean;
  pendingInstallIdentity: string | null;
  lastInstallFailed: boolean;
}

export interface TauriUpdatePayload {
  identity: string;
  version: string;
  notes: string | null;
  pubDate: string | null;
  url: string;
  signature: string | null;
  sha256: string;
  allowDowngrade: boolean;
  operation: NonNullable<UpdateSelection['operation']>;
}

interface PendingUpdateInstall {
  channel?: SystemUpdateChannel;
  identity: string;
  version: string | null;
  commit: string | null;
  writtenAt: string;
}

const VERSION_PATTERN = /^\d+(\.\d+){0,2}$/;

/** Numeric comparison of dotted versions; null when either is not a plain version. */
export function compareSystemVersions(a: string, b: string): number | null {
  if (!VERSION_PATTERN.test(a) || !VERSION_PATTERN.test(b)) return null;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** macOS product version (e.g. "14.6.1"), or null when it cannot be read. */
function detectMacosVersion(): string | null {
  try {
    const version = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 }).trim();
    return VERSION_PATTERN.test(version) ? version : null;
  } catch {
    return null;
  }
}

function currentPlatformName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return 'linux';
}

function currentArchName(arch: string = process.arch): string {
  return arch === 'arm64' ? 'arm64' : 'x64';
}

function pickAssetUrl(
  asset: ReleaseManifest['assets'][number],
  preferredSource: DesktopUpdateSource,
): { url: string; source: DesktopUpdateSource } {
  const ossUrl = asset.url_oss ?? asset.url_cn ?? null;
  const ghUrl = asset.url_github ?? asset.url_global ?? null;
  if (preferredSource === 'oss' && ossUrl) return { url: ossUrl, source: 'oss' };
  if (preferredSource === 'github' && ghUrl) return { url: ghUrl, source: 'github' };
  if (ossUrl) return { url: ossUrl, source: 'oss' };
  if (ghUrl) return { url: ghUrl, source: 'github' };
  return { url: asset.url, source: preferredSource };
}

/**
 * Installer family (as written into `tauri_update.installerFamily`) that can
 * replace an installation of this bundle type, or null when none can: deb, rpm,
 * msi and the Windows portable zip are updated by installing a new package.
 */
function installerFamilyForBundle(bundleType: string | null): string | null {
  switch (bundleType) {
    case 'nsis': return 'nsis';
    case 'app': return 'mac-tar';
    case 'appimage': return 'appimage';
    default: return null;
  }
}

function manualInstallReason(platform: string, installerFamily: string | null | undefined, autoAssetPublished: boolean): string {
  if (!autoAssetPublished || installerFamily === undefined) return 'no_auto_update_asset';
  if (platform === 'linux') return 'auto_update_requires_appimage';
  if (platform === 'windows') return 'auto_update_requires_nsis_installer';
  return 'auto_update_asset_unavailable';
}

function resolveTauriUpdateMeta(asset: ReleaseManifest['assets'][number]): {
  supported: boolean;
  target: string | null;
  installerFamily: string | null;
  signature: string | null;
} | null {
  if (asset.tauri_update?.supported) {
    return {
      supported: true,
      target: asset.tauri_update.target ?? null,
      installerFamily: asset.tauri_update.installerFamily ?? null,
      signature: typeof asset.tauri_update.signature === 'string' && asset.tauri_update.signature.trim()
        ? asset.tauri_update.signature.trim()
        : null,
    };
  }
  const legacy = asset.auto_update as (Record<string, unknown> & {
    supported?: boolean;
    target?: string;
    installerFamily?: string;
    signature?: string;
  }) | undefined;
  if (legacy?.supported && typeof legacy.target === 'string' && legacy.target.startsWith('tauri-')) {
    return {
      supported: true,
      target: legacy.target,
      installerFamily: legacy.installerFamily ?? null,
      signature: typeof legacy.signature === 'string' && legacy.signature.trim() ? legacy.signature.trim() : null,
    };
  }
  return null;
}

function matchesPendingRecord(pending: PendingUpdateInstall): boolean {
  if (pending.channel && pending.channel !== BUILD_INFO.channel) return false;
  if (pending.version && pending.version !== BUILD_INFO.version) return false;
  if (pending.commit && BUILD_INFO.commit && BUILD_INFO.commit !== 'development') {
    const expected = pending.commit.toLowerCase();
    const actual = BUILD_INFO.commit.toLowerCase();
    if (!actual.startsWith(expected) && !expected.startsWith(actual)) return false;
  }
  return true;
}

export class DesktopUpdateFeed {
  private status: DesktopUpdateStatus;
  private latestManifest: ReleaseManifest | null = null;
  private latestPrepared: TauriUpdatePayload | null = null;
  private readonly pendingFilePath: string;
  private readonly systemVersion: string | null;
  private readonly listeners = new Set<(status: DesktopUpdateStatus) => void>();

  constructor(
    private readonly options: {
      getChannel: () => SystemUpdateChannel;
      saveChannel: (channel: SystemUpdateChannel) => void;
      isPackaged: boolean;
      configDir?: string;
      baseUrl?: string;
      platform?: NodeJS.Platform;
      arch?: string;
      /** OS version override (tests). Defaults to sw_vers on macOS, otherwise unknown. */
      systemVersion?: string | null;
      /**
       * How the running app was installed (`TX5DR_BUNDLE_TYPE` from the Tauri
       * shell: nsis, msi, app, appimage, deb, rpm, unknown). Only an asset whose
       * installer family can replace this installation is offered for automatic
       * update. Omitted, assets are not filtered by installation type.
       */
      bundleType?: string | null;
    },
  ) {
    this.pendingFilePath = path.join(options.configDir ?? getAppConfigDir(), PENDING_UPDATE_FILE);
    this.systemVersion = options.systemVersion !== undefined
      ? options.systemVersion
      : (options.platform ?? process.platform) === 'darwin' && process.platform === 'darwin'
        ? detectMacosVersion()
        : null;
    const pending = this.readPendingInstall();
    let lastInstallFailed = false;
    if (pending) {
      if (matchesPendingRecord(pending)) {
        this.clearPendingInstall();
      } else {
        lastInstallFailed = true;
        this.clearPendingInstall();
      }
    }

    const channel = options.getChannel();
    this.status = {
      channel,
      currentChannel: BUILD_INFO.channel,
      targetChannel: channel,
      availability: 'up-to-date',
      operation: 'none',
      channelEditable: true,
      currentVersion: BUILD_INFO.version,
      currentCommit: BUILD_INFO.commit === 'development' ? null : BUILD_INFO.commit,
      currentPublishedAt: BUILD_INFO.buildTimestamp === 'development' ? null : BUILD_INFO.buildTimestamp,
      checking: false,
      updateAvailable: false,
      latestVersion: null,
      latestCommit: null,
      latestCommitTitle: null,
      recentCommits: [],
      publishedAt: null,
      releaseNotes: null,
      downloadUrl: null,
      downloadOptions: [],
      metadataSource: null,
      downloadSource: null,
      errorMessage: lastInstallFailed ? 'update_install_not_completed' : null,
      target: 'app',
      distribution: 'app',
      identity: null,
      websiteUrl: WEBSITE_URL,
      phase: lastInstallFailed ? 'error' : 'idle',
      autoUpdateSupported: false,
      autoUpdateTarget: null,
      autoUpdateInstallerFamily: null,
      autoUpdateReason: options.isPackaged ? null : 'unpackaged_build',
      requiredSystemVersion: null,
      currentSystemVersion: this.systemVersion,
      downloadProgress: null,
      downloaded: false,
      pendingInstallIdentity: null,
      lastInstallFailed,
    };
  }

  getStatus(): DesktopUpdateStatus {
    return { ...this.status, downloadOptions: [...this.status.downloadOptions] };
  }

  onStatus(listener: (status: DesktopUpdateStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snapshot = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // ignore listener failure
      }
    }
  }

  private readPendingInstall(): PendingUpdateInstall | null {
    try {
      if (!fs.existsSync(this.pendingFilePath)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.pendingFilePath, 'utf8')) as Partial<PendingUpdateInstall>;
      if (typeof parsed.identity !== 'string' || !parsed.identity) return null;
      return {
        channel: parsed.channel === 'release' || parsed.channel === 'nightly' ? parsed.channel : undefined,
        identity: parsed.identity,
        version: typeof parsed.version === 'string' ? parsed.version : null,
        commit: typeof parsed.commit === 'string' ? parsed.commit : null,
        writtenAt: typeof parsed.writtenAt === 'string' ? parsed.writtenAt : new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }

  recordPendingInstall(payload: TauriUpdatePayload): void {
    const record: PendingUpdateInstall = {
      channel: this.status.channel,
      identity: payload.identity,
      version: payload.version,
      commit: this.status.latestCommit,
      writtenAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(this.pendingFilePath), { recursive: true });
    fs.writeFileSync(this.pendingFilePath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    this.status = { ...this.status, pendingInstallIdentity: payload.identity };
    this.emit();
  }

  clearPendingInstall(): void {
    try {
      fs.rmSync(this.pendingFilePath, { force: true });
    } catch {
      // ignore
    }
  }

  async setChannel(input: unknown): Promise<DesktopUpdateStatus> {
    const parsed = UpdatePreferencesSchema.parse(input);
    this.options.saveChannel(parsed.channel);
    this.latestManifest = null;
    this.latestPrepared = null;
    this.status = {
      ...this.status,
      channel: parsed.channel,
      targetChannel: parsed.channel,
      downloaded: false,
      downloadProgress: null,
      phase: 'idle',
      errorMessage: null,
      lastInstallFailed: false,
    };
    this.emit();
    return this.checkForUpdates();
  }

  async checkForUpdates(): Promise<DesktopUpdateStatus> {
    const channel = this.options.getChannel();
    const baseUrl = this.options.baseUrl ?? process.env.TX5DR_UPDATE_BASE_URL ?? 'https://dl.tx5dr.com';
    this.status = {
      ...this.status,
      channel,
      targetChannel: channel,
      checking: true,
      phase: 'checking',
      errorMessage: null,
      downloaded: false,
      downloadProgress: null,
    };
    this.emit();

    try {
      const { manifest, source } = await fetchChannelManifest('app', channel, baseUrl);
      this.latestManifest = manifest;

      const platform = currentPlatformName(this.options.platform);
      const arch = currentArchName(this.options.arch);
      const operation = updateOperation(
        {
          channel: BUILD_INFO.channel,
          version: BUILD_INFO.version,
          commit: BUILD_INFO.commit === 'development' ? null : BUILD_INFO.commit,
        },
        manifest,
      );
      const identity = releaseIdentity(manifest);
      const updateAvailable = operation !== 'none';

      const matchingAssets = manifest.assets.filter(a => a.platform === platform && a.arch === arch);
      const bundleType = this.options.bundleType;
      const installerFamily = bundleType === undefined ? undefined : installerFamilyForBundle(bundleType);
      const autoAsset = matchingAssets.find((a) => {
        const meta = resolveTauriUpdateMeta(a);
        return Boolean(meta?.supported)
          && (installerFamily === undefined || (installerFamily !== null && meta?.installerFamily === installerFamily));
      });
      const autoMeta = autoAsset ? resolveTauriUpdateMeta(autoAsset) : null;
      const samePackageAsset = bundleType
        ? matchingAssets.find(a => a.package_type.toLowerCase() === bundleType.toLowerCase())
        : undefined;
      const primaryAsset = autoAsset ?? samePackageAsset ?? matchingAssets[0] ?? manifest.assets[0] ?? null;

      // A release built for a newer OS than this machine runs would install and
      // then fail to open, so offer neither the automatic nor a manual package.
      // An unknown or unparseable version on either side does not block.
      const requiredSystemVersion = matchingAssets
        .map(asset => asset.minimum_system_version)
        .find((v): v is string => typeof v === 'string' && v.length > 0) ?? null;
      const systemTooOld = Boolean(
        updateAvailable
        && requiredSystemVersion
        && this.systemVersion
        && compareSystemVersions(this.systemVersion, requiredSystemVersion) === -1,
      );
      if (systemTooOld) {
        logger.info('Latest release requires a newer OS; not offering it', {
          required: requiredSystemVersion,
          current: this.systemVersion,
          version: manifest.version,
        });
      }

      const downloadOptions: DesktopDownloadOption[] = systemTooOld ? [] : matchingAssets.map((asset) => {
        const picked = pickAssetUrl(asset, source);
        const meta = resolveTauriUpdateMeta(asset);
        return {
          name: asset.name,
          url: picked.url,
          packageType: asset.package_type,
          platform: asset.platform,
          arch: asset.arch,
          recommended: asset === primaryAsset,
          source: picked.source,
          autoUpdateSupported: Boolean(meta?.supported),
          autoUpdateTarget: meta?.target ?? null,
          installerFamily: meta?.installerFamily ?? null,
        };
      });

      const pickedPrimary = primaryAsset && !systemTooOld ? pickAssetUrl(primaryAsset, source) : null;
      const autoUpdateSignature = autoMeta?.signature ?? null;

      const autoSupported = Boolean(
        this.options.isPackaged
        && !systemTooOld
        && autoAsset
        && autoMeta?.supported
        && autoUpdateSignature,
      );

      this.latestPrepared = autoAsset && pickedPrimary && !systemTooOld
        ? {
            identity,
            version: manifest.version,
            notes: manifest.release_notes ?? null,
            pubDate: manifest.published_at ?? null,
            url: pickAssetUrl(autoAsset, source).url,
            signature: autoUpdateSignature,
            sha256: autoAsset.sha256,
            allowDowngrade: operation === 'downgrade' || operation === 'switch',
            operation,
          }
        : null;

      const recentCommits: DesktopUpdateRecentCommit[] = (manifest.recent_commits ?? [])
        .slice(0, RECENT_COMMITS_LIMIT)
        .map(item => ({
          id: item.id,
          shortId: item.short_id,
          title: item.title,
          publishedAt: item.published_at ?? null,
        }));

      this.status = {
        ...this.status,
        checking: false,
        availability: updateAvailable ? 'available' : 'up-to-date',
        operation,
        updateAvailable,
        latestVersion: manifest.version,
        latestCommit: manifest.commit,
        latestCommitTitle: manifest.commit_title ?? null,
        recentCommits,
        publishedAt: manifest.published_at,
        releaseNotes: manifest.release_notes ?? null,
        downloadUrl: pickedPrimary?.url ?? null,
        downloadOptions,
        metadataSource: source,
        downloadSource: pickedPrimary?.source ?? source,
        identity,
        phase: systemTooOld ? 'unsupported' : updateAvailable ? 'available' : 'idle',
        autoUpdateSupported: autoSupported,
        autoUpdateTarget: autoMeta?.target ?? null,
        autoUpdateInstallerFamily: autoMeta?.installerFamily ?? null,
        autoUpdateReason: systemTooOld
          ? 'system_version_unsupported'
          : !this.options.isPackaged
            ? 'unpackaged_build'
            : !autoAsset
              ? manualInstallReason(platform, installerFamily, matchingAssets.some(a => Boolean(resolveTauriUpdateMeta(a)?.supported)))
              : !autoUpdateSignature
                ? 'missing_updater_signature'
                : null,
        requiredSystemVersion,
        currentSystemVersion: this.systemVersion,
        errorMessage: null,
      };
      this.emit();
      return this.getStatus();
    } catch (error) {
      if (error instanceof EmptyReleaseChannelError) {
        this.status = {
          ...this.status,
          checking: false,
          availability: 'empty',
          operation: 'none',
          updateAvailable: false,
          phase: 'idle',
          errorMessage: null,
        };
        this.emit();
        return this.getStatus();
      }
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Update check failed', { channel, message });
      this.status = {
        ...this.status,
        checking: false,
        availability: 'error',
        phase: 'error',
        errorMessage: message,
      };
      this.emit();
      return this.getStatus();
    }
  }

  resolveInstallPayload(requestInput: unknown): TauriUpdatePayload {
    const request = UpdateInstallRequestSchema.parse(requestInput);
    if (this.status.autoUpdateReason === 'system_version_unsupported') {
      throw new Error('system_version_unsupported');
    }
    if (!this.latestPrepared || !this.latestManifest) {
      throw new Error('update_not_checked');
    }
    if (this.latestPrepared.identity !== request.identity) {
      throw new Error('update_identity_mismatch');
    }
    if ((this.latestPrepared.operation === 'downgrade' || this.latestPrepared.operation === 'switch') && !request.allowDowngrade) {
      throw new Error('downgrade_confirmation_required');
    }
    return this.latestPrepared;
  }

  updateRuntimeState(patch: Partial<Pick<DesktopUpdateStatus, 'phase' | 'downloadProgress' | 'downloaded' | 'errorMessage'>>): DesktopUpdateStatus {
    this.status = { ...this.status, ...patch };
    this.emit();
    return this.getStatus();
  }
}
