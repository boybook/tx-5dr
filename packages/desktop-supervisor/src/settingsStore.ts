import fs from 'node:fs';
import path from 'node:path';
import type { RemoteAccessPreset } from '@tx5dr/contracts';
import { getAppConfigDir } from './appPaths.js';
import { isValidPageZoom } from './bridgePolicy.js';
import {
  DEFAULT_DESKTOP_HTTPS_CONFIG,
  sanitizeDesktopHttpsConfig,
  type PersistentDesktopHttpsConfig,
} from './desktopHttps.js';
import {
  createDefaultShortcutConfig,
  createDefaultShortcutToggles,
  normalizeShortcutConfig,
  normalizeShortcutToggles,
  type ShortcutConfig,
  type ShortcutToggles,
} from './shortcuts.js';
import { createDefaultStationSettings, decodeStationSettings, type StationSettings } from './stationProfiles.js';
import { createLogger } from './utils/logger.js';

const logger = createLogger('SettingsStore');

export const DESKTOP_SETTINGS_FILE = 'desktop-settings.json';
export const LEGACY_ELECTRON_SETTINGS_FILE = 'electron-settings.json';

export interface DesktopSettings {
  updateChannel?: 'release' | 'nightly';
  closeBehavior: 'ask' | 'tray' | 'quit';
  /** Desktop page zoom factor (macOS/Linux); absent means 100%. */
  pageZoom?: number;
  desktopHttps: PersistentDesktopHttpsConfig;
  remoteAccessPreset: RemoteAccessPreset;
  shortcuts: ShortcutConfig;
  shortcutToggles: ShortcutToggles;
  stations: StationSettings;
}

export function createDefaultDesktopSettings(): DesktopSettings {
  return {
    closeBehavior: 'ask',
    desktopHttps: { ...DEFAULT_DESKTOP_HTTPS_CONFIG },
    remoteAccessPreset: 'local',
    shortcuts: createDefaultShortcutConfig(),
    shortcutToggles: createDefaultShortcutToggles(),
    stations: createDefaultStationSettings(),
  };
}

export function normalizeDesktopSettings(value: unknown): DesktopSettings {
  const defaults = createDefaultDesktopSettings();
  if (!value || typeof value !== 'object') return defaults;
  const raw = value as Record<string, unknown>;
  const closeBehavior = raw.closeBehavior === 'tray' || raw.closeBehavior === 'quit' || raw.closeBehavior === 'ask'
    ? raw.closeBehavior
    : defaults.closeBehavior;
  const remoteAccessPreset = raw.remoteAccessPreset === 'local' || raw.remoteAccessPreset === 'lan' || raw.remoteAccessPreset === 'public'
    ? raw.remoteAccessPreset
    : defaults.remoteAccessPreset;
  const updateChannel = raw.updateChannel === 'release' || raw.updateChannel === 'nightly'
    ? raw.updateChannel
    : undefined;
  const pageZoom = isValidPageZoom(raw.pageZoom) ? raw.pageZoom : undefined;

  return {
    ...(updateChannel ? { updateChannel } : {}),
    closeBehavior,
    ...(pageZoom !== undefined ? { pageZoom } : {}),
    desktopHttps: sanitizeDesktopHttpsConfig(raw.desktopHttps as Partial<PersistentDesktopHttpsConfig> | undefined),
    remoteAccessPreset,
    shortcuts: normalizeShortcutConfig(raw.shortcuts),
    shortcutToggles: normalizeShortcutToggles(raw.shortcutToggles),
    stations: decodeStationSettings(raw.stations),
  };
}

export function safeWriteFileSync(
  filePath: string,
  data: string | Buffer,
  options: { backups?: number; mode?: number } = {},
): void {
  const backups = options.backups ?? 3;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(tempPath, 'w', options.mode ?? 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  if (backups > 0 && fs.existsSync(filePath)) {
    for (let i = backups - 1; i >= 1; i -= 1) {
      const older = `${filePath}.bak.${i}`;
      const newer = `${filePath}.bak.${i + 1}`;
      if (fs.existsSync(older)) {
        try {
          fs.renameSync(older, newer);
        } catch {
          // ignore backup rotation errors
        }
      }
    }
    try {
      fs.copyFileSync(filePath, `${filePath}.bak.1`);
    } catch {
      // ignore backup copy errors
    }
  }

  fs.renameSync(tempPath, filePath);
}

function readJsonWithBackupsSync<T>(
  filePath: string,
  fallback: () => T,
  normalize: (value: unknown) => T,
  backups = 3,
): { value: T; loaded: boolean } {
  const candidates = [filePath];
  for (let i = 1; i <= backups; i += 1) {
    candidates.push(`${filePath}.bak.${i}`);
  }
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      return { value: normalize(raw), loaded: true };
    } catch (error) {
      logger.warn(`Failed to parse settings file ${candidate}`, error);
    }
  }
  return { value: fallback(), loaded: false };
}

export class DesktopSettingsStore {
  private readonly primaryPath: string;
  private readonly legacyPath: string;

  constructor(configDir: string = getAppConfigDir()) {
    this.primaryPath = path.join(configDir, DESKTOP_SETTINGS_FILE);
    this.legacyPath = path.join(configDir, LEGACY_ELECTRON_SETTINGS_FILE);
  }

  get filePath(): string {
    return this.primaryPath;
  }

  load(): DesktopSettings {
    const primary = readJsonWithBackupsSync(
      this.primaryPath,
      createDefaultDesktopSettings,
      normalizeDesktopSettings,
    );
    if (primary.loaded) {
      return primary.value;
    }

    // One-time transparent migration from legacy electron-settings.json.
    const legacy = readJsonWithBackupsSync(
      this.legacyPath,
      createDefaultDesktopSettings,
      normalizeDesktopSettings,
    );
    if (legacy.loaded) {
      logger.info('Migrated legacy electron-settings.json to desktop-settings.json');
      this.save(legacy.value);
      return legacy.value;
    }

    return createDefaultDesktopSettings();
  }

  save(settings: DesktopSettings): boolean {
    try {
      const normalized = normalizeDesktopSettings(settings);
      safeWriteFileSync(this.primaryPath, `${JSON.stringify(normalized, null, 2)}\n`, {
        backups: 3,
        mode: 0o600,
      });
      return true;
    } catch (error) {
      logger.error('Failed to persist desktop settings', error);
      return false;
    }
  }
}
