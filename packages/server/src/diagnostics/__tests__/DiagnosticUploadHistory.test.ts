import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DiagnosticUploadHistoryEntry } from '@tx5dr/contracts';
import { DiagnosticUploadHistory } from '../DiagnosticUploadHistory.js';

const roots: string[] = [];

async function historyFile() {
  const root = await mkdtemp(join(tmpdir(), 'tx5dr-diagnostic-history-'));
  roots.push(root);
  return join(root, 'diagnostic-upload-history.json');
}

function entry(index: number, extra: Partial<DiagnosticUploadHistoryEntry> = {}): DiagnosticUploadHistoryEntry {
  return {
    uploadId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    sourceId: 'server',
    requestedFromMs: 1_000,
    requestedToMs: 2_000,
    includedFromMs: 1_000,
    includedToMs: 2_000,
    lineCount: 10,
    uncompressedBytes: 100,
    compressedBytes: 50,
    acceptedAt: '2026-12-09T10:00:00.000Z',
    retainedUntil: '2027-01-08T10:00:00.000Z',
    ...extra,
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('DiagnosticUploadHistory', () => {
  it('keeps the newest uploads first, bounded, and survives a reload', async () => {
    const file = await historyFile();
    const history = new DiagnosticUploadHistory(async () => file, 3);
    for (let index = 1; index <= 4; index += 1) await history.record(entry(index, { feedback: `note ${index}` }));

    const reloaded = new DiagnosticUploadHistory(async () => file, 3);
    expect((await reloaded.list()).map(item => item.feedback)).toEqual(['note 4', 'note 3', 'note 2']);
  });

  it('replaces a repeated receipt instead of listing it twice', async () => {
    const file = await historyFile();
    const history = new DiagnosticUploadHistory(async () => file);
    await history.record(entry(1));
    await history.record(entry(2));
    await history.record(entry(1, { lineCount: 99 }));

    const uploads = await history.list();
    expect(uploads.map(item => item.uploadId)).toEqual([entry(1).uploadId, entry(2).uploadId]);
    expect(uploads[0].lineCount).toBe(99);
  });

  it('drops malformed records without losing valid ones', async () => {
    const file = await historyFile();
    await writeFile(file, JSON.stringify({ version: 1, uploads: [{ uploadId: 'broken' }, entry(7)] }));

    const history = new DiagnosticUploadHistory(async () => file);
    expect((await history.list()).map(item => item.uploadId)).toEqual([entry(7).uploadId]);
    expect(await readFile(file, 'utf8')).toContain(entry(7).uploadId);
  });
});
