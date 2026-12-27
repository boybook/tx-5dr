import { uploadAutomaticBatches } from '../_shared/auto-upload-batches.js';
import { UploadAcceptance } from '../_shared/upload-acceptance.js';
import { currentUploadRecords } from '../_shared/current-upload-records.js';
import { SyncOperationGate, SyncBusyError, busyUpload, busyDownload } from '../_shared/sync-operation-gate.js';
/* eslint-disable @typescript-eslint/no-explicit-any */
// QRZSyncProvider — HTTP response handling requires any

import type {
  PluginContextFor,
  LogbookSyncProvider,
  SyncAction,
  SyncTestResult,
  SyncUploadResult,
  SyncDownloadResult,
  SyncDownloadOptions,
  SyncUploadOptions,
  SyncFailure,
} from '@tx5dr/plugin-api';

type PluginContext = PluginContextFor<readonly ['network', 'logbook:read', 'logbook:write']>;
import type { QSORecord } from '@tx5dr/contracts';
import {
  convertQSOToADIF,
  createSyncFailure,
  errorToSyncFailure,
  parseADIFFields,
  parseADIFDateTime,
  parseADIFRecord,
  normalizeCallsign,
  sanitizeSyncFailureText,
} from '@tx5dr/plugin-api';
import { getBandFromFrequency } from '@tx5dr/core';
import {
  reconcileLogbookBatch,
  WorkingLogbookIndex,
  type BatchLogbookAccess,
  type LogbookBatchMutation,
  type LogbookSnapshot,
  type ReconcileResult,
} from '../_shared/logbook-sync-reconcile.js';

const QRZ_API_URL = 'https://logbook.qrz.com/api';
const QRZ_USER_AGENT = 'TX5DR-QRZSync/1.0';
const QRZ_REQUEST_TIMEOUT_MS = 15000;
const QRZ_FETCH_TIMEOUT_MS = 30000;
const QRZ_FETCH_PAGE_SIZE = 250;
const QRZ_DOWNLOAD_MATCH_TOLERANCE_MS = 2 * 60 * 1000;
const QRZ_DOWNLOAD_FREQUENCY_TOLERANCE_HZ = 3000;

/**
 * Per-callsign QRZ configuration stored in plugin KVStore.
 */
export interface QRZPluginConfig {
  apiKey: string;
  autoUploadQSO: boolean;
  lastSyncTime?: number;
}

type UploadStatus = 'created' | 'replaced' | 'failed' | 'duplicate' | 'auth';

interface UploadResult {
  success: boolean;
  status: UploadStatus;
  message: string;
}

type QRZFetchPage = {
  count: number;
  records: QSORecord[];
  nextAfterLogId: number | null;
};

const CONFIG_KEY_PREFIX = 'config:';

function normalizeExactCallsign(value?: string): string {
  return (value || '').trim().toUpperCase();
}

function normalizeQsoMode(value?: string): string {
  const mode = (value || '').trim().toUpperCase();
  return mode === 'USB' || mode === 'LSB' ? 'SSB' : mode;
}

function qsoBand(qso: QSORecord): string {
  const band = getBandFromFrequency(qso.frequency);
  return band === 'Unknown' ? '' : band.toUpperCase();
}

/**
 * QRZ.com sync provider — implements LogbookSyncProvider.
 *
 * Manages per-callsign configuration in the plugin's global KVStore
 * and communicates with QRZ.com Logbook API for QSO upload/download.
 */
export class QRZSyncProvider implements LogbookSyncProvider {
  private readonly operationGate = new SyncOperationGate();
  readonly id = 'qrz';
  readonly displayName = 'QRZ.com';
  readonly color = 'warning' as const;
  readonly accessScope = 'operator' as const;
  readonly settingsPageId = 'settings';
  readonly actions: SyncAction[] = [
    { id: 'download', label: 'Download', icon: 'download', operation: 'download' },
    { id: 'upload', label: 'Upload', icon: 'upload', operation: 'upload' },
    { id: 'full_sync', label: 'Full Sync', icon: 'sync', operation: 'full_sync' },
  ];

  private readonly acceptance: UploadAcceptance;
  constructor(private ctx: PluginContext) { this.acceptance = new UploadAcceptance(ctx.store.global, 'qrz'); }

  // ===== Config helpers =====

  private configKey(callsign: string): string {
    // Use normalizeCallsign so save (via requireBoundCallsign) and read paths
    // resolve to the same key for suffixed callsigns like "W1ABC/P".
    return `${CONFIG_KEY_PREFIX}${normalizeCallsign(callsign)}`;
  }

  /** Read per-callsign config from KVStore (synchronous — KVStore is in-memory). */
  getConfig(callsign: string): QRZPluginConfig | null {
    return this.ctx.store.global.get<QRZPluginConfig | undefined>(this.configKey(callsign)) ?? null;
  }

  /** Write per-callsign config to KVStore (synchronous write, async flush). */
  setConfig(callsign: string, config: QRZPluginConfig): void {
    this.operationGate.assertIdle(callsign);
    this.writeConfig(callsign, config);
  }
  private writeConfig(callsign: string, config: QRZPluginConfig): void {
    this.ctx.store.global.set(this.configKey(callsign), config);
  }

  // ===== LogbookSyncProvider implementation =====

  isConfigured(callsign: string): boolean {
    const config = this.getConfig(callsign);
    return !!config?.apiKey;
  }

  isAutoUploadEnabled(callsign: string): boolean {
    const config = this.getConfig(callsign);
    return !!(config?.apiKey && config.autoUploadQSO);
  }

  async testConnection(callsign: string): Promise<SyncTestResult> {
    const config = this.getConfig(callsign);
    if (!config?.apiKey) {
      const failure = this.createFailure('qrz_not_configured', 'API key is required', {
        operation: 'test_connection',
      });
      return { success: false, message: failure.message, failures: [failure] };
    }

    try {
      const result = await this.fetchStatus(config.apiKey);
      return {
        success: true,
        message: 'Connection successful',
        details: {
          callsign: result.callsign,
          logbookCount: result.logbookCount,
        },
      };
    } catch (err) {
      const failure = this.errorFailure(err, 'test_connection', 'qrz_connection_failed', config);
      this.ctx.log.error('Connection test failed', err);
      return { success: false, message: failure.message, failures: [failure] };
    }
  }

  async upload(callsign: string, options?: SyncUploadOptions): Promise<SyncUploadResult> {
    try { return await this.operationGate.run(callsign, () => options?.trigger === 'auto' && options.records && options.records.length > 100
      ? uploadAutomaticBatches(options.records, records => this.uploadImpl(callsign, { ...options, records }))
      : this.uploadImpl(callsign, options), options?.trigger === 'auto'); }
    catch (error) { if (error instanceof SyncBusyError) return busyUpload(this.id); throw error; }
  }
  private async uploadImpl(callsign: string, options?: SyncUploadOptions): Promise<SyncUploadResult> {
    const config = this.getConfig(callsign);
    if (!config?.apiKey) {
      return {
        uploaded: 0,
        skipped: 0,
        failed: 0,
        failures: [
          this.createFailure('qrz_not_configured', 'QRZ not configured', {
            operation: 'upload',
          }),
        ],
      };
    }
    const logbook = this.ctx.logbook.forCallsign(callsign);
    await this.acceptance.repair(callsign, logbook, options?.trigger === 'auto');

    const qsos = options?.records
      ? (await currentUploadRecords(logbook, options.records, options.trigger !== 'auto')).filter((qso) => qso.qrzQslSent !== 'Y')
      : await this.queryPendingQsos(logbook);

    if (qsos.length === 0) {
      return { uploaded: 0, skipped: 0, failed: 0 };
    }

    let failed = 0;
    const failures: SyncFailure[] = [];
    const accepted: Array<{ qso: QSORecord; acceptedAt: number }> = [];

    for (const qso of qsos) {
      try {
        const result = await this.uploadSingleQSO(config.apiKey, qso);
        if (result.status === 'created' || result.status === 'replaced' || result.status === 'duplicate') {
          accepted.push({ qso, acceptedAt: Date.now() });
        } else if (result.status === 'auth') {
          // An account-level refusal says nothing about the records: report it once,
          // without a QSO, so queued records stay pending until the key is fixed.
          failed += qsos.length - accepted.length - failed;
          failures.push(createSyncFailure({
            code: 'qrz_auth_failed', message: result.message, source: 'remote', operation: 'upload',
            providerId: this.id, secrets: [config.apiKey],
          }));
          break;
        } else {
          failed++;
          failures.push(this.createQsoFailure(qso, 'qrz_upload_rejected', result.message, config));
        }
      } catch (err) {
        failed++;
        failures.push(this.createQsoFailure(
          qso,
          'qrz_upload_failed',
          err instanceof Error ? err.message : 'Unknown error',
          config,
        ));
      }
    }

    if (accepted.length === 0) {
      return {
        submitted: qsos.length,
        uploaded: 0,
        skipped: 0,
        failed,
        failures: failures.length > 0 ? failures : undefined,
      };
    }

    let localUpdates = 0;
    try {
      await this.acceptance.remember(callsign, new Map(accepted.map(item => [item.qso.id, item.acceptedAt])));
      const reconciled = await reconcileLogbookBatch(
        logbook as BatchLogbookAccess,
        snapshot => this.planUploadStatusUpdates(snapshot, accepted),
        2, options?.trigger === 'auto' ? { ids: accepted.map(item => item.qso.id) } : undefined,
      );
      localUpdates = reconciled.batch.outcomes.filter(outcome => outcome.status === 'updated').length;
      await this.acceptance.clear(callsign);
    } catch (err) {
      failures.push(createSyncFailure({
        code: 'qrz_upload_logbook_failed',
        message: err instanceof Error ? err.message : 'Failed to persist QRZ upload status',
        source: 'logbook',
        retryable: true,
        operation: 'upload',
        providerId: this.id,
        secrets: [config.apiKey],
      }));
      return {
        submitted: qsos.length,
        uploaded: 0,
        skipped: 0,
        failed: failed + accepted.length,
        failures,
      };
    }

    if (localUpdates > 0) {
      try {
        await logbook.notifyUpdated();
      } catch (err) {
        failures.push(createSyncFailure({
          code: 'qrz_upload_notify_failed',
          message: err instanceof Error ? err.message : 'Failed to notify the logbook update',
          source: 'host',
          operation: 'upload',
          providerId: this.id,
          secrets: [config.apiKey],
        }));
      }
    }
    if (failed === 0) {
      this.writeConfig(callsign, { ...config, lastSyncTime: Date.now() });
    }

    return {
      submitted: qsos.length,
      uploaded: accepted.length,
      skipped: 0,
      failed,
      failures: failures.length > 0 ? failures : undefined,
    };
  }

  private planUploadStatusUpdates(
    snapshot: LogbookSnapshot,
    accepted: ReadonlyArray<{ qso: QSORecord; acceptedAt: number }>,
  ): { mutations: LogbookBatchMutation[]; value: undefined } {
    const byId = new Map(snapshot.records.map(record => [record.id, record]));
    const mutations: LogbookBatchMutation[] = [];
    for (const { qso, acceptedAt } of accepted) {
      const current = byId.get(qso.id);
      if (!current) throw new Error(`QSO with id ${qso.id} not found after QRZ upload`);
      const updates: Partial<QSORecord> = {};
      if (current.qrzQslSent !== 'Y') updates.qrzQslSent = 'Y';
      if (!current.qrzQslSentDate) updates.qrzQslSentDate = acceptedAt;
      if (!Object.keys(updates).length) continue;
      mutations.push({ type: 'update', qsoId: qso.id, updates });
      byId.set(current.id, { ...current, ...updates });
    }
    return { mutations, value: undefined };
  }

  private async queryPendingQsos(
    logbook: ReturnType<PluginContext['logbook']['forCallsign']>,
  ): Promise<QSORecord[]> {
    // Manual upload scans the logbook so historical unsent records are still covered.
    const allQsos = await logbook.queryQSOs({});
    return allQsos.filter((qso) => qso.qrzQslSent !== 'Y');
  }

  async download(callsign: string, options?: SyncDownloadOptions): Promise<SyncDownloadResult> {
    try { return await this.operationGate.run(callsign, () => this.downloadImpl(callsign, options)); }
    catch (error) { if (error instanceof SyncBusyError) return busyDownload(this.id); throw error; }
  }
  private async downloadImpl(callsign: string, _options?: SyncDownloadOptions): Promise<SyncDownloadResult> {
    const config = this.getConfig(callsign);
    if (!config?.apiKey) {
      return {
        downloaded: 0,
        matched: 0,
        updated: 0,
        failures: [
          this.createFailure('qrz_not_configured', 'QRZ not configured', {
            operation: 'download',
          }),
        ],
      };
    }
    const logbook = this.ctx.logbook.forCallsign(callsign);

    let records: QSORecord[];
    try {
      records = await this.downloadQSOs(config.apiKey);
    } catch (err) {
      return {
        downloaded: 0,
        matched: 0,
        updated: 0,
        failures: [this.errorFailure(err, 'download', 'qrz_download_failed', config)],
      };
    }

    let reconciled: ReconcileResult<{ matched: number }>;
    try {
      reconciled = await reconcileLogbookBatch(
        logbook as BatchLogbookAccess,
        snapshot => this.planDownload(snapshot, records),
      );
    } catch (err) {
      const failure = createSyncFailure({
        code: 'qrz_download_logbook_failed',
        message: err instanceof Error ? err.message : 'Failed to commit downloaded QSOs',
        source: 'logbook',
        retryable: true,
        operation: 'download',
        providerId: this.id,
        secrets: [config.apiKey],
      });
      return {
        downloaded: records.length,
        matched: 0,
        updated: 0,
        imported: 0,
        failures: [failure],
      };
    }

    const updated = reconciled.batch.outcomes.filter(outcome => outcome.status === 'updated').length;
    const imported = reconciled.batch.outcomes.filter(outcome => outcome.status === 'added').length;
    let notifyFailure: SyncFailure | undefined;
    if (updated > 0 || imported > 0) {
      try {
        await logbook.notifyUpdated();
      } catch (err) {
        notifyFailure = createSyncFailure({
          code: 'qrz_download_notify_failed',
          message: err instanceof Error ? err.message : 'Failed to notify the logbook update',
          source: 'host',
          operation: 'download',
          providerId: this.id,
          secrets: [config.apiKey],
        });
      }
    }
    return {
      downloaded: records.length,
      matched: reconciled.value.matched,
      updated,
      imported,
      failures: notifyFailure ? [notifyFailure] : undefined,
    };
  }

  private planDownload(
    snapshot: LogbookSnapshot,
    records: readonly QSORecord[],
  ): { mutations: LogbookBatchMutation[]; value: { matched: number } } {
    const index = new WorkingLogbookIndex(snapshot.records);
    const mutations: LogbookBatchMutation[] = [];
    let matched = 0;

    for (const remoteQSO of records) {
      const localMatch = this.findBestLocalMatch(index, remoteQSO);
      if (!localMatch) {
        mutations.push({ type: 'add', record: remoteQSO });
        index.add(remoteQSO);
        continue;
      }

      matched += 1;
      if (remoteQSO.qrzQslReceived !== 'Y') continue;
      const updates: Partial<QSORecord> = {};
      if (localMatch.qrzQslReceived !== 'Y') updates.qrzQslReceived = 'Y';
      if (Number.isFinite(remoteQSO.qrzQslReceivedDate) && localMatch.qrzQslReceivedDate !== remoteQSO.qrzQslReceivedDate) {
        updates.qrzQslReceivedDate = remoteQSO.qrzQslReceivedDate;
      }
      if (!Object.keys(updates).length) continue;
      mutations.push({ type: 'update', qsoId: localMatch.id, updates });
      index.replace({ ...localMatch, ...updates, id: localMatch.id });
    }

    return { mutations, value: { matched } };
  }

  private findBestLocalMatch(index: WorkingLogbookIndex, remote: QSORecord): QSORecord | null {
    const candidates = index.queryCallsignTimeRange(
      remote.callsign,
      remote.startTime - QRZ_DOWNLOAD_MATCH_TOLERANCE_MS,
      (remote.endTime || remote.startTime) + QRZ_DOWNLOAD_MATCH_TOLERANCE_MS,
      25,
    );
    const remoteStation = normalizeExactCallsign(remote.myCallsign);
    const remoteBand = qsoBand(remote);
    const remoteMode = normalizeQsoMode(remote.mode);

    const scored = candidates
      .filter((local) => {
        const localStation = normalizeExactCallsign(local.myCallsign);
        if (remoteStation && localStation && remoteStation !== localStation) return false;
        if (remoteBand && qsoBand(local) && remoteBand !== qsoBand(local)) return false;
        if (remoteMode && normalizeQsoMode(local.mode) && remoteMode !== normalizeQsoMode(local.mode)) return false;
        return Math.abs((local.frequency || 0) - (remote.frequency || 0)) <= QRZ_DOWNLOAD_FREQUENCY_TOLERANCE_HZ;
      })
      .map((local) => {
        const timeDelta = Math.abs(local.startTime - remote.startTime);
        let score = 0;
        if (remoteStation && normalizeExactCallsign(local.myCallsign) === remoteStation) score += 8;
        if (remoteBand && qsoBand(local) === remoteBand) score += 5;
        if (remoteMode && normalizeQsoMode(local.mode) === remoteMode) score += 5;
        score += Math.max(0, 3 - Math.floor(timeDelta / 60_000));
        return { local, score, timeDelta };
      })
      .sort((left, right) => right.score - left.score || left.timeDelta - right.timeDelta);

    return scored[0]?.local ?? null;
  }

  // ===== QRZ API methods =====

  /**
   * Test connection using ACTION=STATUS.
   * Exposed for use by the page handler's testConnection action.
   */
  async fetchStatus(apiKey: string): Promise<{ callsign?: string; logbookCount?: number }> {
    const params = {
      KEY: apiKey,
      ACTION: 'STATUS',
    };

    let response: Response;
    try {
      response = await this.postToQRZ(params, QRZ_REQUEST_TIMEOUT_MS);
    } catch (err) {
      throw this.wrapNetworkError(err);
    }

    if (!response.ok) {
      throw new Error(await this.extractHttpErrorMessage(response, configSecrets(apiKey)));
    }

    const responseText = await response.text();
    this.ctx.log.debug('STATUS response', { body: responseText });

    const parsed = this.parseQRZResponse(responseText);

    if (parsed.RESULT === 'OK') {
      return {
        callsign: parsed.CALLSIGN,
        logbookCount: parsed.COUNT ? parseInt(parsed.COUNT, 10) : undefined,
      };
    } else if (parsed.RESULT === 'AUTH' || parsed.RESULT === 'FAIL') {
      throw new Error(sanitizeSyncFailureText(parsed.REASON || 'Invalid API key or request failed', [apiKey]));
    } else {
      throw new Error(`Unknown QRZ response: ${this.sanitizeResponseText(responseText, [apiKey])}`);
    }
  }

  private async uploadSingleQSO(apiKey: string, qso: QSORecord): Promise<UploadResult> {
    const adifString = convertQSOToADIF(qso);

    this.ctx.log.debug('Uploading QSO', {
      callsign: qso.callsign,
      mode: qso.mode,
      frequency: qso.frequency,
    });

    const params = {
      KEY: apiKey,
      ACTION: 'INSERT',
      ADIF: adifString,
    };

    let response: Response;
    try {
      response = await this.postToQRZ(params, QRZ_REQUEST_TIMEOUT_MS);
    } catch (err) {
      throw this.wrapNetworkError(err);
    }

    const responseText = await response.text();
    this.ctx.log.debug('INSERT response', { status: response.status, body: responseText });

    if (!response.ok) {
      throw new Error(this.messageFromTextResponse(
        responseText,
        `HTTP error ${response.status}: ${response.statusText}`,
        [apiKey],
      ));
    }

    const parsed = this.parseQRZResponse(responseText);

    if (parsed.RESULT === 'OK') {
      return { success: true, status: 'created', message: 'Upload successful' };
    } else if (parsed.RESULT === 'REPLACE') {
      return { success: true, status: 'replaced', message: 'Existing record replaced' };
    } else {
      const message = sanitizeSyncFailureText(
        parsed.REASON || `Upload failed: ${this.sanitizeResponseText(responseText, [apiKey])}`,
        [apiKey],
      );
      // The QSO already exists in the QRZ logbook: the goal of the upload is met.
      if (parsed.RESULT === 'FAIL' && /duplicate/i.test(parsed.REASON ?? '')) {
        return { success: true, status: 'duplicate', message };
      }
      if (parsed.RESULT === 'AUTH') return { success: false, status: 'auth', message };
      this.ctx.log.warn('QSO upload rejected', { callsign: qso.callsign, message });
      return { success: false, status: 'failed', message };
    }
  }

  private async downloadQSOs(apiKey: string): Promise<QSORecord[]> {
    const records: QSORecord[] = [];
    let afterLogId = 0;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const option = this.buildFetchOption({ afterLogId, max: QRZ_FETCH_PAGE_SIZE });
      const params: Record<string, string> = {
        KEY: apiKey,
        ACTION: 'FETCH',
        OPTION: option,
      };

      this.ctx.log.debug('Fetching QRZ page', {
        afterLogId,
        pageSize: QRZ_FETCH_PAGE_SIZE,
      });

      let response: Response;
      try {
        response = await this.postToQRZ(params, QRZ_FETCH_TIMEOUT_MS);
      } catch (err) {
        throw this.wrapNetworkError(err);
      }

      if (!response.ok) {
        throw new Error(this.messageFromTextResponse(
          await response.text(),
          `HTTP error ${response.status}: ${response.statusText}`,
          [apiKey],
        ));
      }

      const responseText = await response.text();
      this.ctx.log.debug('FETCH response length', { bytes: responseText.length });

      const parsed = this.parseQRZResponse(responseText);

      if (parsed.RESULT === 'FAIL' || parsed.RESULT === 'AUTH') {
        throw new Error(sanitizeSyncFailureText(parsed.REASON || 'QRZ API request failed', [apiKey]));
      }

      if (parsed.RESULT !== 'OK') {
        throw new Error(`Unknown QRZ response: ${this.sanitizeResponseText(responseText, [apiKey])}`);
      }

      const totalCount = parsed.COUNT ? Number.parseInt(parsed.COUNT, 10) : undefined;
      const page = this.parseFetchAdifPage(parsed.ADIF || '');
      if (page.count === 0) {
        // FETCH requests ADIF with a positive MAX, so a positive matching
        // count must include records even on a later page.
        if (totalCount !== undefined && totalCount > 0) {
          throw new Error(`QRZ reported ${totalCount} matching QSOs but returned no ADIF records`);
        }
        this.ctx.log.debug('No QSO data returned for current page', { afterLogId, totalCount });
        break;
      }

      records.push(...page.records);

      this.ctx.log.info('Downloaded QRZ page', {
        pageCount: page.count,
        totalCount,
        nextAfterLogId: page.nextAfterLogId,
      });

      if (page.count < QRZ_FETCH_PAGE_SIZE) {
        break;
      }

      if (page.nextAfterLogId === null || page.nextAfterLogId <= afterLogId) {
        throw new Error('QRZ paging failed: missing or invalid app_qrzlog_logid');
      }

      afterLogId = page.nextAfterLogId;
    }

    this.ctx.log.info('Downloaded QSO records from QRZ', { count: records.length });
    return records;
  }

  // ===== QRZ response parsing =====

  /**
   * Parse QRZ response format.
   * QRZ responses are name-value pairs separated by &, e.g.: RESULT=OK&COUNT=5&LOGIDS=123,456
   * Responses may also contain newlines and a nested DATA field.
   */
  private parseQRZResponse(text: string): Record<string, string> {
    const result = this.parseNameValuePairs(text);
    const nestedData = result.DATA;

    if (nestedData?.includes('=')) {
      const nestedPairs = this.parseNameValuePairs(nestedData);
      for (const [key, value] of Object.entries(nestedPairs)) {
        if (!(key in result)) {
          result[key] = value;
        }
      }
    }

    return result;
  }

  private parseNameValuePairs(text: string): Record<string, string> {
    const result: Record<string, string> = {};
    const cleaned = text.trim();
    const keyRegex = /(?:^|&)([A-Z_]+)=/g;
    const matches = Array.from(cleaned.matchAll(keyRegex));

    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      const key = match[1];
      const valueStart = (match.index ?? 0) + match[0].length;
      const nextMatch = matches[index + 1];
      const valueEnd = nextMatch ? (nextMatch.index ?? cleaned.length) : cleaned.length;
      const value = cleaned.substring(valueStart, valueEnd).trim();
      result[key] = value;
    }

    return result;
  }

  private buildFetchOption(options: {
    afterLogId?: number;
    max?: number;
  }): string {
    return [
      'TYPE:ADIF',
      `MAX:${options.max ?? QRZ_FETCH_PAGE_SIZE}`,
      `AFTERLOGID:${options.afterLogId ?? 0}`,
    ].join(',');
  }

  private parseFetchAdifPage(adifData: string): QRZFetchPage {
    const eohIndex = adifData.search(/<eoh>/i);
    const body = eohIndex >= 0 ? adifData.substring(eohIndex + 5) : adifData;
    const recordStrings = body.split(/<eor>/i).filter(record => record.trim().length > 0);
    const records: QSORecord[] = [];
    let highestLogId: number | null = null;

    for (const recordStr of recordStrings) {
      const fields = parseADIFFields(recordStr);
      const rawLogId = fields.app_qrzlog_logid;
      if (rawLogId) {
        const parsedLogId = Number.parseInt(rawLogId, 10);
        if (Number.isFinite(parsedLogId) && (highestLogId === null || parsedLogId > highestLogId)) {
          highestLogId = parsedLogId;
        }
      }

      const parsedRecord = parseADIFRecord(recordStr, 'qrz');
      if (!parsedRecord) {
        continue;
      }

      records.push(parsedRecord);

      const qrzStatus = fields.app_qrzlog_status?.toUpperCase();
      if ((qrzStatus === 'C' || qrzStatus === 'Y') && fields.app_qrzlog_qsldate) {
        try {
          parsedRecord.qrzQslReceivedDate = new Date(
            parseADIFDateTime(fields.app_qrzlog_qsldate, '000000'),
          ).getTime();
        } catch { /* Ignore malformed provider metadata. */ }
      }
    }

    return {
      count: recordStrings.length,
      records,
      nextAfterLogId: highestLogId === null ? null : highestLogId + 1,
    };
  }

  // ===== Network helpers =====

  private async postToQRZ(params: Record<string, string>, timeoutMs: number): Promise<Response> {
    const fetchFn = this.ctx.fetch;
    if (!fetchFn) {
      throw new Error('Network access not available (missing "network" permission)');
    }

    return fetchFn(QRZ_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': QRZ_USER_AGENT,
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  private wrapNetworkError(err: unknown): Error {
    const e = err as any;
    if (e?.name === 'AbortError' || e?.name === 'TimeoutError' || e?.code === 'ABORT_ERR') {
      return new Error('Connection timeout: QRZ server response too slow');
    }
    if (e?.code === 'UND_ERR_SOCKET') {
      if (e.cause?.message?.includes('ECONNREFUSED')) {
        return new Error('Connection refused: cannot connect to QRZ server');
      }
      if (e.cause?.message?.includes('ENOTFOUND')) {
        return new Error('DNS resolution failed: QRZ server not found');
      }
      return new Error(`Network error: ${e.cause?.message ?? e.message}`);
    }
    if (e?.message?.includes('fetch failed')) {
      return new Error('Network request failed: check network connection and firewall');
    }
    return new Error(`QRZ connection failed: ${e?.message ?? 'Unknown error'}`);
  }

  private createFailure(
    code: string,
    message: string,
    options: Partial<SyncFailure> & { secrets?: Array<string | undefined | null> } = {},
  ): SyncFailure {
    return createSyncFailure({
      code,
      message,
      source: options.source ?? 'provider',
      operation: options.operation,
      providerId: this.id,
      httpStatus: options.httpStatus,
      retryable: options.retryable,
      detail: options.detail,
      secrets: options.secrets,
    });
  }

  private errorFailure(
    err: unknown,
    operation: NonNullable<SyncFailure['operation']>,
    code: string,
    config?: QRZPluginConfig,
  ): SyncFailure {
    return errorToSyncFailure(err, {
      code,
      message: 'QRZ sync failed',
      source: this.isNetworkError(err) ? 'network' : 'remote',
      operation,
      providerId: this.id,
      retryable: this.isNetworkError(err),
      secrets: [config?.apiKey],
    });
  }

  private createQsoFailure(
    qso: QSORecord,
    code: string,
    message: string,
    config: QRZPluginConfig,
  ): SyncFailure {
    return createSyncFailure({
      code,
      message,
      source: this.isNetworkMessage(message) ? 'network' : 'remote',
      operation: 'upload',
      providerId: this.id,
      qsoId: qso.id,
      qsoCallsign: qso.callsign,
      retryable: this.isNetworkMessage(message),
      secrets: [config.apiKey],
    });
  }

  private async extractHttpErrorMessage(response: Response, secrets: string[]): Promise<string> {
    const text = await response.text().catch(() => '');
    return this.messageFromTextResponse(text, `HTTP error ${response.status}: ${response.statusText}`, secrets);
  }

  private messageFromTextResponse(
    responseText: string,
    fallback: string,
    secrets: Array<string | undefined | null>,
  ): string {
    const parsed = this.parseQRZResponse(responseText);
    const message = parsed.REASON || (responseText ? `${fallback}: ${this.sanitizeResponseText(responseText, secrets)}` : fallback);
    return sanitizeSyncFailureText(message, secrets);
  }

  private sanitizeResponseText(text: string, secrets: Array<string | undefined | null> = []): string {
    return sanitizeSyncFailureText(text.replace(/\s+/g, ' ').trim().slice(0, 500) || 'empty response', secrets);
  }

  private isNetworkError(err: unknown): boolean {
    const e = err as any;
    return e?.name === 'AbortError'
      || e?.name === 'TimeoutError'
      || e?.code === 'ABORT_ERR'
      || e?.code === 'UND_ERR_SOCKET'
      || this.isNetworkMessage(e?.message);
  }

  private isNetworkMessage(message: unknown): boolean {
    return typeof message === 'string'
      && /network|timeout|connection|dns|fetch failed|refused/i.test(message);
  }
}

function configSecrets(apiKey: string): string[] {
  return [apiKey];
}
