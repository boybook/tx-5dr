import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PluginContextFor } from '@tx5dr/plugin-api';
import type { QSORecord } from '@tx5dr/contracts';
import { ClubLogSyncProvider } from './provider.js';

/** Automatic uploads re-read queued QSOs; every QSO a test creates is persisted. */
const persistedQsos = new Map<string, QSORecord>();

function createQso(id: string, overrides: Partial<QSORecord> = {}): QSORecord {
  const record: QSORecord = {
    id,
    callsign: 'N0CALL',
    frequency: 14_074_000,
    mode: 'FT8',
    startTime: Date.parse('2026-04-17T12:00:00.000Z'),
    endTime: Date.parse('2026-04-17T12:01:00.000Z'),
    messageHistory: [],
    myCallsign: 'BG5DRB',
    myGrid: 'PM01AA',
    ...overrides,
  };
  persistedQsos.set(id, record);
  return record;
}

function createContext(fetchImpl: (input: string, init?: RequestInit) => Promise<Response>) {
  const store = new Map<string, unknown>();
  const queryQSOs = vi.fn(async (_filter?: unknown) => [] as QSORecord[]);
  const applyQsoBatch = vi.fn(async () => {
    throw new Error('Club Log must not mutate the local logbook');
  });

  const ctx = {
    store: {
      global: {
        flush: vi.fn(async () => undefined),
        get: vi.fn((key: string) => store.get(key)),
        set: vi.fn((key: string, value: unknown) => {
          store.set(key, value);
        }),
      },
    },
    logbook: {
      forCallsign: vi.fn(() => ({
        queryQSOs,
        applyQsoBatch,
        readQsoSnapshot: vi.fn(async ({ ids }: { ids: string[] }) => ({
          revision: '1',
          records: ids.flatMap(id => persistedQsos.get(id) ?? []),
        })),
      })),
    },
    log: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    fetch: vi.fn(fetchImpl),
  };

  return {
    ctx: ctx as unknown as PluginContext,
    fetch: ctx.fetch,
    queryQSOs,
    applyQsoBatch,
    store,
  };
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

function withApiKey(value = 'developer-api-key') {
  process.env.TX5DR_CLUBLOG_API_KEY = value;
}

function configure(provider: ClubLogSyncProvider) {
  provider.setConfig('BG5DRB', {
    email: 'ham@example.com',
    password: 'app-password',
    autoUploadQSO: true,
  });
}

describe('ClubLogSyncProvider', () => {
  it('retains the success ledger when a stale automatic upload waits behind a manual upload', async () => {
    withApiKey();
    let release!: (response: Response) => void; let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const f = createContext(async () => { started(); return new Promise<Response>(resolve => { release = resolve; }); });
    const provider = new ClubLogSyncProvider(f.ctx); configure(provider);
    const original = createQso('one'); f.queryQSOs.mockResolvedValue([original]);
    const first = provider.upload('BG5DRB', { records: [original] }); await entered;
    const queued = provider.upload('BG5DRB', { trigger: 'auto', records: [original] });
    expect(() => configure(provider)).toThrow();
    expect((await provider.upload('BG5DRB', { records: [original] })).failures?.[0]?.code).toBe('sync_busy');
    release(textResponse('File queued')); expect((await first).uploaded).toBe(1);
    expect((await queued).uploaded).toBe(0);
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });

  it('uploads the current record and drops a deleted one from an automatic upload', async () => {
    withApiKey(); const f = createContext(async () => textResponse('QSO OK'));
    const provider = new ClubLogSyncProvider(f.ctx); configure(provider);
    const stale = createQso('edited', { mode: '' });
    createQso('edited');
    const deleted = createQso('deleted'); persistedQsos.delete('deleted');
    const result = await provider.upload('BG5DRB', { trigger: 'auto', records: [stale, deleted] });
    expect(result).toMatchObject({ uploaded: 1, failed: 0 });
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });

  it('marks a record with missing data as a permanent per-QSO failure', async () => {
    withApiKey(); const f = createContext(async () => textResponse('QSO OK'));
    const provider = new ClubLogSyncProvider(f.ctx); configure(provider);
    const result = await provider.upload('BG5DRB', { trigger: 'auto', records: [createQso('no-mode', { mode: '' })] });
    expect(result.failures?.[0]).toMatchObject({ qsoId: 'no-mode', retryable: false });
  });

  afterEach(() => {
    delete process.env.TX5DR_CLUBLOG_API_KEY;
    vi.restoreAllMocks();
  });

  it('reuses a ledger across automatic calls and retries failed persistence before clearing the queue', async () => {
    withApiKey(); const f = createContext(async () => textResponse('QSO OK'));
    const provider = new ClubLogSyncProvider(f.ctx); configure(provider);
    const store = f.ctx.store.global;
    const flush = vi.mocked(store.flush);
    flush.mockRejectedValueOnce(new Error('disk failure'));
    const first = createQso('one');
    await expect(provider.upload('BG5DRB', { trigger: 'auto', records: [first] })).rejects.toThrow('disk failure');
    expect((await provider.upload('BG5DRB', { trigger: 'auto', records: [first] })).skipped).toBe(1);
    const get = vi.mocked(store.get); get.mockClear();
    expect((await provider.upload('BG5DRB', { trigger: 'auto', records: [createQso('two', { startTime: first.startTime + 60000 })] })).uploaded).toBe(1);
    expect(get.mock.calls.filter(([key]) => String(key).startsWith('ledger:'))).toHaveLength(0);
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });
  it('requires developer API key in addition to user credentials', async () => {
    const { ctx } = createContext(async () => textResponse('QSO OK'));
    const provider = new ClubLogSyncProvider(ctx);
    provider.setConfig('BG5DRB', {
      email: 'ham@example.com',
      password: 'app-password',
      autoUploadQSO: true,
    });

    expect(provider.isConfigured('BG5DRB')).toBe(false);
    const result = await provider.upload('BG5DRB', { trigger: 'auto', records: [createQso('qso-1')] });

    expect(result.failures).toEqual([
      expect.objectContaining({
        code: 'clublog_api_key_unavailable',
        providerId: 'clublog',
      }),
    ]);
  });

  it('auto-upload uses explicit records and posts a realtime form', async () => {
    withApiKey();
    const { ctx, fetch, queryQSOs, applyQsoBatch } = createContext(async () => textResponse('QSO OK'));
    const provider = new ClubLogSyncProvider(ctx);
    configure(provider);

    const result = await provider.upload('BG5DRB', { trigger: 'auto', records: [createQso('qso-1')] });

    expect(result).toEqual({ uploaded: 1, skipped: 0, failed: 0, failures: undefined });
    expect(queryQSOs).not.toHaveBeenCalled();
    expect(applyQsoBatch).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://clublog.org/realtime.php');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeInstanceOf(URLSearchParams);
    const body = init?.body as URLSearchParams;
    expect(body.get('email')).toBe('ham@example.com');
    expect(body.get('password')).toBe('app-password');
    expect(body.get('callsign')).toBe('BG5DRB');
    expect(body.get('api')).toBe('developer-api-key');
    expect(body.get('adif')).toContain('<EOR>');
  });

  it('accepts Club Log realtime responses containing only OK', async () => {
    withApiKey();
    const { ctx, fetch } = createContext(async () => textResponse('OK'));
    const provider = new ClubLogSyncProvider(ctx);
    configure(provider);

    const result = await provider.upload('BG5DRB', { trigger: 'auto', records: [createQso('qso-1')] });

    expect(result).toEqual({ uploaded: 1, skipped: 0, failed: 0, failures: undefined });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('treats duplicate realtime responses as skipped and remembers them', async () => {
    withApiKey();
    const { ctx, fetch } = createContext(async () => textResponse('QSO Duplicate'));
    const provider = new ClubLogSyncProvider(ctx);
    configure(provider);
    const qso = createQso('qso-1');

    const first = await provider.upload('BG5DRB', { trigger: 'auto', records: [qso] });
    const second = await provider.upload('BG5DRB', { trigger: 'auto', records: [qso] });

    expect(first.uploaded).toBe(0);
    expect(first.skipped).toBe(1);
    expect(second.skipped).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops realtime upload on forbidden response', async () => {
    withApiKey();
    const { ctx, fetch } = createContext(async () => textResponse('Forbidden', 403));
    const provider = new ClubLogSyncProvider(ctx);
    configure(provider);

    const result = await provider.upload('BG5DRB', {
      trigger: 'auto',
      records: [createQso('qso-1'), createQso('qso-2')],
    });

    // An account-level refusal leaves every record unsent and queued, so it names no QSO.
    expect(result.failed).toBe(2);
    expect(result.failures).toHaveLength(1);
    expect(result.failures?.[0]).toEqual(expect.objectContaining({
      code: 'clublog_upload_forbidden',
      httpStatus: 403,
    }));
    expect(result.failures?.[0]?.qsoId).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not leak secrets in failures', async () => {
    withApiKey('secret-api-key');
    const { ctx } = createContext(async () => textResponse('Rejected secret-api-key app-password ham@example.com', 400));
    const provider = new ClubLogSyncProvider(ctx);
    configure(provider);

    const result = await provider.upload('BG5DRB', { trigger: 'auto', records: [createQso('qso-1')] });
    const failureText = JSON.stringify(result.failures);

    expect(failureText).not.toContain('secret-api-key');
    expect(failureText).not.toContain('app-password');
    expect(failureText).not.toContain('ham@example.com');
    expect(failureText).toContain('[redacted]');
  });

  it('manual upload submits batch ADIF and skips ledger entries later', async () => {
    withApiKey();
    const { ctx, fetch, queryQSOs, applyQsoBatch } = createContext(async () => textResponse('File queued'));
    const provider = new ClubLogSyncProvider(ctx);
    configure(provider);
    const qso = createQso('qso-1');
    queryQSOs.mockResolvedValue([qso]);

    const first = await provider.upload('BG5DRB', { trigger: 'manual' });
    const second = await provider.upload('BG5DRB', { trigger: 'manual' });

    expect(first).toEqual({ submitted: 1, uploaded: 1, skipped: 0, failed: 0, failures: undefined });
    expect(second.uploaded).toBe(0);
    expect(second.skipped).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(applyQsoBatch).not.toHaveBeenCalled();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://clublog.org/putlogs.php');
    expect(init?.body).toBeInstanceOf(FormData);
    const form = init?.body as FormData;
    expect(form.get('email')).toBe('ham@example.com');
    expect(form.get('password')).toBe('app-password');
    expect(form.get('callsign')).toBe('BG5DRB');
    expect(form.get('api')).toBe('developer-api-key');
    expect(form.get('clear')).toBe('0');
    expect(form.get('file')).toBeInstanceOf(Blob);
  });

  it('preflight reports blocked callsign mismatches', async () => {
    withApiKey();
    const { ctx, queryQSOs } = createContext(async () => textResponse('File queued'));
    const provider = new ClubLogSyncProvider(ctx);
    configure(provider);
    queryQSOs.mockResolvedValue([createQso('qso-1', { myCallsign: 'OTHER' })]);

    const preflight = await provider.getUploadPreflight('BG5DRB');

    expect(preflight.ready).toBe(false);
    expect(preflight.pendingCount).toBe(1);
    expect(preflight.uploadableCount).toBe(0);
    expect(preflight.blockedCount).toBe(1);
    expect(preflight.issues).toEqual([
      expect.objectContaining({ code: 'clublog_qso_callsign_mismatch', severity: 'error' }),
    ]);
  });
});
type PluginContext = PluginContextFor<readonly ['network', 'logbook:read', 'logbook:write']>;
