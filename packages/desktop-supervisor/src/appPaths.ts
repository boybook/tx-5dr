import os from 'node:os';
import path from 'node:path';

/**
 * Canonical application directories shared with @tx5dr/server AppPaths.
 * Always uses 'TX-5DR' so paths stay identical across case-sensitive filesystems.
 */
export const APP_DIR_NAME = 'TX-5DR';

export function getAppConfigDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.TX5DR_CONFIG_DIR?.trim()) return path.resolve(env.TX5DR_CONFIG_DIR.trim());
  const home = os.homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_DIR_NAME);
  }
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_DIR_NAME);
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(xdgConfig, APP_DIR_NAME);
}

export function getAppDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.TX5DR_DATA_DIR?.trim()) return path.resolve(env.TX5DR_DATA_DIR.trim());
  const home = os.homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', APP_DIR_NAME);
  }
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), APP_DIR_NAME);
  }
  const xdgData = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(xdgData, APP_DIR_NAME);
}

export function getAppLogsDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.TX5DR_LOGS_DIR?.trim()) return path.resolve(env.TX5DR_LOGS_DIR.trim());
  const home = os.homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Logs', APP_DIR_NAME);
  }
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), APP_DIR_NAME, 'logs');
  }
  const xdgState = env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  return path.join(xdgState, APP_DIR_NAME, 'logs');
}

export function getAppCacheDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.TX5DR_CACHE_DIR?.trim()) return path.resolve(env.TX5DR_CACHE_DIR.trim());
  const home = os.homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Caches', APP_DIR_NAME);
  }
  if (platform === 'win32') {
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), APP_DIR_NAME, 'cache');
  }
  const xdgCache = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(xdgCache, APP_DIR_NAME);
}

export function getAppLogPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return path.join(getAppLogsDir(env, platform), 'app.log');
}

export function getAppRoots(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  return [
    getAppConfigDir(env, platform),
    getAppDataDir(env, platform),
    getAppLogsDir(env, platform),
    getAppCacheDir(env, platform),
  ];
}
