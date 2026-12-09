import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';

import { scanLogbookFileInline } from '../persistence/LogbookScanCore.js';
import type { AdifBackupSummary, AdifBackupWorkerProgress } from './AdifBackupWorker.js';

/**
 * Backup copy/scan work shared by the isolated worker process and the
 * in-process path used by unit tests.
 */
export interface AdifBackupHooks {
  onSourceOpened?: () => void;
  onProgress?: (progress: AdifBackupWorkerProgress) => void;
}

const CHUNK_BYTES = 64 * 1024;
const PROGRESS_BYTES = 1024 * 1024;
/** Copy the fixed-size source snapshot to a new private file and verify it. */
export async function copyAndScanAdifBackup(
  request: { sourcePath: string; targetPath: string },
  hooks: AdifBackupHooks = {},
): Promise<AdifBackupSummary> {
  const source = await fs.open(request.sourcePath, constants.O_RDONLY);
  let target: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    const sourceStat = await source.stat();
    if (!sourceStat.isFile()) throw new Error('ADIF backup source is not a regular file');
    const fixedSize = sourceStat.size;
    hooks.onSourceOpened?.();
    target = await fs.open(
      request.targetPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    await target.chmod(0o600);
    hooks.onProgress?.({ bytesCopied: 0, totalBytes: fixedSize });

    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let position = 0;
    let nextProgress = PROGRESS_BYTES;
    while (position < fixedSize) {
      const requested = Math.min(buffer.length, fixedSize - position);
      const { bytesRead } = await source.read(buffer, 0, requested, position);
      if (bytesRead <= 0) throw new Error('ADIF backup source ended before its fixed EOF');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      let written = 0;
      while (written < bytesRead) {
        const result = await target.write(chunk, written, bytesRead - written, position + written);
        if (result.bytesWritten <= 0) throw new Error('ADIF backup write made no forward progress');
        written += result.bytesWritten;
      }
      position += bytesRead;
      if (position >= nextProgress || position === fixedSize) {
        hooks.onProgress?.({ bytesCopied: position, totalBytes: fixedSize });
        while (nextProgress <= position) nextProgress += PROGRESS_BYTES;
      }
    }
    if (fixedSize === 0) {
      hooks.onProgress?.({ bytesCopied: 0, totalBytes: 0 });
    }
    await target.sync();
    await target.close();
    target = undefined;

    const scan = await scanLogbookFileInline(request.targetPath);
    const sha256 = hash.digest('hex');
    if (scan.generation.contentHash !== sha256 || scan.generation.size !== fixedSize) {
      throw new Error('ADIF backup verification did not match the fixed source snapshot');
    }
    return {
      size: fixedSize,
      sha256,
      recordCount: scan.scan.records.length,
      opaqueRecordCount: scan.recordProjections.filter(record => !record.qso).length,
      incompleteTail: Boolean(scan.scan.incompleteTailRange)
        || scan.scan.safeEnd !== scan.scan.byteLength,
      issueCount: scan.scan.issues.length,
    };
  } finally {
    await target?.close().catch(() => undefined);
    await source.close().catch(() => undefined);
  }
}

/** Scan an existing backup or logbook file and summarize it. */
export async function scanAdifBackup(
  request: { sourcePath: string },
  hooks: AdifBackupHooks = {},
): Promise<AdifBackupSummary> {
  const scan = await scanLogbookFileInline(request.sourcePath, progress => {
    if (progress.phase !== 'read') return;
    hooks.onProgress?.({ bytesCopied: progress.bytesRead, totalBytes: progress.totalBytes });
  }, () => hooks.onSourceOpened?.());
  return {
    size: scan.generation.size,
    sha256: scan.generation.contentHash,
    recordCount: scan.scan.records.length,
    opaqueRecordCount: scan.recordProjections.filter(record => !record.qso).length,
    incompleteTail: Boolean(scan.scan.incompleteTailRange)
      || scan.scan.safeEnd !== scan.scan.byteLength,
    issueCount: scan.scan.issues.length,
  };
}
