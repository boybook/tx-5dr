import fs from 'node:fs/promises';
import path from 'node:path';

// Chromium owns these entries under sessionData and can keep them locked until
// Electron exits. They are not station data; never filter these names elsewhere.
const CHROMIUM_SESSION_ENTRIES = new Set([
  'Network', 'Cookies', 'Cookies-journal', 'Cache', 'Code Cache', 'GPUCache',
  'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache',
  'blob_storage', 'Local Storage', 'Session Storage', 'IndexedDB', 'WebStorage',
  'Service Worker', 'File System', 'shared_proto_db', 'SharedStorage',
  'SharedStorage-wal', 'SharedStorage-shm', 'Storage', 'Partitions',
  'Local State', 'Preferences', 'Secure Preferences', 'TransportSecurity',
  'Trust Tokens', 'Trust Tokens-journal', 'Reporting and NEL',
  'Reporting and NEL-journal', 'QuotaManager', 'QuotaManager-journal',
  'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile',
]);

export const DEFAULT_UPDATE_BACKUP_MAX_RETAINED = 3;

const BACKUP_DIR_PATTERN = /^before-update-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z$/;

export interface CreateUpdateBackupOptions {
  sessionDataDir?: string;
  /** Directories to exclude if nested inside a backed-up root (e.g. app logs, caches, WebView profiles). */
  excludeDirs?: string[];
  /** Maximum number of completed update backup directories to keep. Defaults to 3. */
  maxRetained?: number;
}

async function resolveCanonicalPath(targetPath: string): Promise<string | undefined> {
  try {
    return await fs.realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Prunes older completed `before-update-*` snapshots after a new backup is
 * atomically committed. Unrelated directories, partial backups, and the newly
 * created snapshot are never removed.
 */
export async function pruneOldUpdateBackups(
  destination: string,
  keepBackupName: string,
  maxRetained = DEFAULT_UPDATE_BACKUP_MAX_RETAINED,
): Promise<string[]> {
  if (!Number.isFinite(maxRetained) || maxRetained <= 0) return [];
  let entries;
  try {
    entries = await fs.readdir(destination, { withFileTypes: true });
  } catch {
    return [];
  }

  const completed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !BACKUP_DIR_PATTERN.test(entry.name)) continue;
    try {
      await fs.access(path.join(destination, entry.name, 'backup.json'));
      completed.push(entry.name);
    } catch {
      // Skip incomplete or non-backup directories.
    }
  }

  // ISO-8601 UTC timestamps sort newest-first in reverse lexicographical order.
  completed.sort((a, b) => b.localeCompare(a));

  const keep = new Set<string>([keepBackupName]);
  for (const name of completed) {
    if (keep.size >= maxRetained) break;
    keep.add(name);
  }

  const removed: string[] = [];
  for (const name of completed) {
    if (keep.has(name)) continue;
    const fullPath = path.join(destination, name);
    try {
      await fs.rm(fullPath, { recursive: true, force: true });
      removed.push(fullPath);
    } catch {
      // Best-effort pruning must never fail an already-committed backup.
    }
  }
  return removed;
}

/** Called only after the embedded server has drained writes and exited. */
export async function createUpdateBackup(
  roots: string[], destination: string, source: unknown,
  options: CreateUpdateBackupOptions = {},
): Promise<string> {
  const uniqueRoots = [...new Set(roots.map(root => path.resolve(root)))];
  // Resolve actual filesystem casing: Electron's app name and station directory
  // can differ in case on Windows and on case-insensitive macOS volumes.
  const sessionDataDir = options.sessionDataDir
    ? await resolveCanonicalPath(options.sessionDataDir)
    : undefined;
  const canonicalExcludeDirs = new Set<string>();
  for (const dir of options.excludeDirs ?? []) {
    const resolved = await resolveCanonicalPath(dir);
    if (resolved) canonicalExcludeDirs.add(resolved);
  }
  const backup = path.join(destination, `before-update-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  if (uniqueRoots.some(root => backup === root || backup.startsWith(`${root}${path.sep}`))) throw new Error('backup_must_be_outside_data');
  const staging = `${backup}.partial`;
  await fs.mkdir(destination, { recursive: true, mode: 0o700 });
  // Only clean up staging created by this attempt, never an older partial backup.
  await fs.mkdir(staging, { mode: 0o700 });
  const entries: Array<{ source: string; directory: string }> = [];
  const excludedPaths: string[] = [];
  try {
    for (const [index, root] of uniqueRoots.entries()) {
      try { await fs.access(root); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; continue; }
      const canonicalRoot = await fs.realpath(root);
      const directory = `data-${index}`;
      await fs.cp(root, path.join(staging, directory), {
        recursive: true, dereference: false, errorOnExist: true, force: false,
        filter: file => {
          const canonicalFile = path.join(canonicalRoot, path.relative(root, file));
          if (canonicalFile !== canonicalRoot && canonicalExcludeDirs.has(canonicalFile)) {
            excludedPaths.push(file);
            return false;
          }
          if (sessionDataDir && path.dirname(canonicalFile) === sessionDataDir
              && CHROMIUM_SESSION_ENTRIES.has(path.basename(canonicalFile))) {
            excludedPaths.push(file);
            return false;
          }
          return true;
        },
      });
      entries.push({ source: root, directory });
    }
    await fs.writeFile(path.join(staging, 'backup.json'), JSON.stringify({ schemaVersion: 1, source, createdAt: new Date().toISOString(), entries, excludedPaths }, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(staging, 'RESTORE.txt'), 'Stop TX-5DR before restoring. Reinstall the source application version. Copy the backed-up contents of each directory listed in backup.json over its original path; do not delete the destination directory first. Browser session storage, logs, and caches listed in excludedPaths are not included. Restoring replaces backed-up files with this snapshot; preserve newer data separately first. Third-party plugin compatibility is not guaranteed.\n');
    await fs.rename(staging, backup);
    await pruneOldUpdateBackups(destination, path.basename(backup), options.maxRetained);
    return backup;
  } catch (error) {
    // Do not publish a partial snapshot or hide the original station-data error.
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
