import { EventEmitter } from 'eventemitter3';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { createTciCapabilityBindings } from '../capabilities/tci-bindings.js';
import type { RadioCapabilityBindings } from '../capabilities/types.js';
import {
  TciClient,
  TciError,
  TciSampleType,
  TciTxAudioSync,
  normalizeSampleType,
  payloadToFloat32,
  type TciTxAudioSyncSnapshot,
  type TciTxChronoRequest,
  type TciStreamFrame,
  type TciHandshakeResult,
  type TciClientOptions,
  type TciIqCapabilities,
  type TciMeterCapabilities,
  type TciMeterStreamSession,
  type TciMeterSupport,
  type TciRxMeterFrame,
  type TciTxMeterFrame,
} from 'tci-client-node';
import type { MeterCapabilities, TciSpectrumSettings, TunerCapabilities, TunerStatus } from '@tx5dr/contracts';
import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../../utils/errors/RadioError.js';
import { createLogger } from '../../utils/logger.js';
import { buildLevelMeterReading, formatSValue } from './meterUtils.js';
import { RadioIoQueue } from './RadioIoQueue.js';
import { ConfigManager } from '../../config/config-manager.js';
import {
  type ApplyOperatingStateRequest,
  type ApplyOperatingStateResult,
  type IRadioConnection,
  type IRadioConnectionEvents,
  type MeterData,
  type RadioConnectionConfig,
  RadioConnectionState,
  RadioConnectionType,
  type RadioModeBandwidth,
  type RadioModeInfo,
  type RadioWriteResult,
  type SetRadioModeOptions,
} from './IRadioConnection.js';

const logger = createLogger('TciConnection');
const DEFAULT_TCI_PORT = 40001;
const DEFAULT_TCI_AUDIO_RATE = 12_000;
const TCI_COMMAND_TIMEOUT_MS = 1_500;
const TCI_CONNECT_TIMEOUT_MS = 6_000;
const TCI_WRITE_TIMEOUT_MS = 3_000;
const TCI_FREQUENCY_WRITE_SETTLE_MS = 250;
const TCI_TX_STREAM_BUFFERING_MS = 150;
const TCI_METER_INTERVAL_MS = 300;
const TCI_METER_MIN_FRESHNESS_MS = 1_000;
const TCI_TUNE_RELEASE_TIMEOUT_MS = 1_500;

/** Protocol timing knobs. Production uses the defaults; tests shorten them to exercise timeouts quickly. */
export interface TciConnectionOptions {
  writeTimeoutMs?: number;
  commandTimeoutMs?: number;
  tuneReleaseTimeoutMs?: number;
  /** Time allowed after connecting to read back controls the radio did not announce. */
  initialReadbackBudgetMs?: number;
}

/** A handle is scoped to one audio session, never to a later replacement. */
export interface PreparedTciAudioTransmission {
  drain(timeoutMs: number): Promise<void>;
  end(): void;
}
const TCI_AUDIO_NEGOTIATION_COMMANDS = new Set([
  'audio_samplerate',
  'audio_stream_sample_type',
  'audio_stream_channels',
  'audio_stream_samples',
  'tx_stream_audio_buffering',
]);
const TCI_FREQUENCY_COMMANDS = new Set(['vfo', 'dds', 'modulation']);

export class TciConnection extends EventEmitter<IRadioConnectionEvents> implements IRadioConnection {
  private capabilityBindings?: RadioCapabilityBindings;
  private capabilitySessionId = randomUUID();
  private monitorInitializationAttempted = false;
  private readonly ioQueue = new RadioIoQueue({ label: 'TCI WebSocket' });
  private ioSessionId = 0;
  private client: TciClient | null = null;
  private currentConfig: RadioConnectionConfig | null = null;
  private state = RadioConnectionState.DISCONNECTED;
  private lastKnownFrequency: number | null = null;
  private lastKnownMode: string | null = null;
  private lastKnownPtt: boolean | null = null;
  /** Radio-owned tune carrier state; null when the session never reported it. */
  private lastKnownTune: boolean | null = null;
  /** The startup state carried TUNE for our TRX, which is the support evidence. */
  private radioTuneSupported = false;
  /** This client switched the tune carrier on and must switch it off again. */
  private radioTuneOwned = false;
  // A state-ack timeout means a TRX/TUNE command may already be in flight. Do
  // not allow a later lease to reuse this session and apply an old ON/OFF.
  private txStateUncertain = false;
  private backgroundTasksStarted = false;
  private meterSession: TciMeterStreamSession | null = null;
  private meterFreshnessMs = Math.max(TCI_METER_MIN_FRESHNESS_MS, TCI_METER_INTERVAL_MS * 4);
  private meterExpiryTimer: NodeJS.Timeout | null = null;
  private meterCapabilities: MeterCapabilities = createEmptyMeterCapabilities();
  private meterInvalidFrameCount = 0;
  private meterExpiryCount = 0;
  private lastRxMeterFrameAtMs = 0;
  private lastTxMeterFrameAtMs = 0;
  private rxMeterIntervalLogged = false;
  private txMeterIntervalLogged = false;
  private lastRxLevelDbm: number | null = null;
  private lastRxLevelAtMs = 0;
  private lastTxPowerW: number | null = null;
  private lastTxPowerAtMs = 0;
  private lastSWR: number | null = null;
  private lastSwrAtMs = 0;
  private lastAlc: MeterData['alc'] = null;
  private lastAlcAtMs = 0;
  private lastDrivePercent: number | null = null;
  private handshakeResult: TciHandshakeResult | null = null;
  private connectedUrl: string | null = null;
  private audioRunning = false;
  private lineOutRunning = false;
  private readonly audioStreamOwners = new Set<string>();
  private txAudioSync: TciTxAudioSync | null = null;
  private preparedTxAudio: { sync: TciTxAudioSync; onConsumed: (samples: number) => void } | null = null;
  private txChronoTraceLogged = false;
  private txFallbackChronoCount = 0;
  private txFallbackRequestedSamples = 0;
  private txFallbackCopiedSamples = 0;
  private txFallbackMissingSamples = 0;
  private readonly options: TciConnectionOptions;
  private tciIqSpectrumController: {
    getSupportedSpans(): Promise<readonly number[]>;
    getCurrentSpan(): Promise<number | null>;
    setSpan(spanHz: number): Promise<number>;
    isActive?: () => boolean;
    getTciSpectrumSettings?: () => TciSpectrumSettings;
    setTciSpectrumSettings?: (settings: TciSpectrumSettings) => Promise<TciSpectrumSettings>;
  } | null = null;
  private tciRxFilterBandReadPromise: Promise<[number, number] | null> | null = null;

  constructor(options: TciConnectionOptions = {}) {
    super();
    this.options = options;
  }

  getType(): RadioConnectionType {
    return RadioConnectionType.TCI;
  }

  getState(): RadioConnectionState {
    return this.state;
  }

  isHealthy(): boolean {
    return this.state === RadioConnectionState.CONNECTED
      && !this.txStateUncertain
      && Boolean(this.client?.isConnected());
  }

  isConnected(): boolean {
    return this.isHealthy();
  }

  isCriticalOperationActive(): boolean {
    return this.ioQueue.isCriticalActive();
  }

  getRadioIoQueueSnapshot() {
    return this.ioQueue.getSnapshot();
  }

  async connect(config: RadioConnectionConfig): Promise<void> {
    if (this.client) {
      await this.disconnect('reconnect');
    }

    if (config.type !== 'tci') {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: `Configuration type error: expected 'tci', got '${config.type}'`,
        userMessage: 'Radio configuration type is incorrect',
        suggestions: ['Select TCI / SunSDR as the radio connection type'],
      });
    }

    const tci = config.tci;
    if (!tci?.host || !tci.port) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: 'TCI configuration missing required fields: tci.host, tci.port',
        userMessage: 'TCI configuration is incomplete',
        suggestions: ['Enter the ExpertSDR TCI host', 'Enter the TCI WebSocket port (default 40001)'],
      });
    }

    this.currentConfig = config;
    this.ioSessionId += 1;
    this.capabilityBindings = undefined;
    this.capabilitySessionId = randomUUID();
    this.monitorInitializationAttempted = false;
    this.lastKnownFrequency = null;
    this.lastKnownMode = null;
    this.lastKnownPtt = null;
    this.resetRadioTuneState();
    this.lastDrivePercent = null;
    this.resetMeterState();
    this.backgroundTasksStarted = false;
    this.handshakeResult = null;
    this.connectedUrl = null;
    this.txStateUncertain = false;
    this.audioRunning = false;
    this.audioStreamOwners.clear();
    this.resetTxAudioSync('connect');
    this.setState(RadioConnectionState.CONNECTING);

    try {
      let client: TciClient | null = null;
      let handshake: TciHandshakeResult | null = null;
      let connectedUrl: string | null = null;
      let lastError: unknown;
      for (const url of resolveTciEndpointCandidates(tci)) {
        const candidate = new TciClient({
          url,
          receiver: tci.receiver ?? 0,
          trx: tci.trx ?? 0,
          vfo: tci.vfo ?? 0,
          connectTimeoutMs: TCI_CONNECT_TIMEOUT_MS,
          handshakeTimeoutMs: 10_000,
          commandTimeoutMs: this.options.commandTimeoutMs ?? TCI_COMMAND_TIMEOUT_MS,
          writeAckMode: 'state',
          writeTimeoutMs: this.options.writeTimeoutMs ?? TCI_WRITE_TIMEOUT_MS,
          frequencyWriteSettleMs: TCI_FREQUENCY_WRITE_SETTLE_MS,
          dialect: tci.dialect ?? 'auto',
        });
        try {
          logger.info('Connecting to TCI radio candidate', {
            url,
            dialect: tci.dialect ?? 'auto',
            receiver: tci.receiver ?? 0,
            trx: tci.trx ?? 0,
            vfo: tci.vfo ?? 0,
          });
          handshake = await candidate.connect();
          client = candidate;
          connectedUrl = url;
          break;
        } catch (error) {
          lastError = error;
          logger.warn('TCI endpoint candidate failed', {
            url,
            code: error instanceof TciError ? error.code : undefined,
            error: error instanceof Error ? error.message : String(error),
          });
          candidate.removeAllListeners();
          await candidate.disconnect().catch(() => undefined);
        }
      }
      if (!client || !handshake || !connectedUrl) throw lastError ?? new Error('No TCI endpoint candidate succeeded');
      this.client = client;
      this.setupClientListeners(client);
      this.connectedUrl = connectedUrl;
      this.handshakeResult = handshake;
      await client.configureAudio({
        sampleRate: tci.audioSampleRate ?? DEFAULT_TCI_AUDIO_RATE,
        sampleType: TciSampleType.FLOAT32,
        channels: 1,
        samplesPerFrame: 512,
        txBufferingMs: TCI_TX_STREAM_BUFFERING_MS,
      });
      const state = client.getState();
      this.lastKnownFrequency = state.frequencies[`${tci.receiver ?? 0}:${tci.vfo ?? 0}`] ?? null;
      this.lastKnownMode = state.modes[`${tci.receiver ?? 0}:${tci.vfo ?? 0}`] ?? null;
      this.lastKnownPtt = typeof state.ptt[String(tci.trx ?? 0)] === 'boolean'
        ? state.ptt[String(tci.trx ?? 0)]
        : null;
      this.lastDrivePercent = state.drive[String(tci.trx ?? 0)] ?? null;
      const startupTune = state.tune[String(tci.trx ?? 0)];
      this.radioTuneSupported = typeof startupTune === 'boolean' && state.receiveOnly !== true;
      this.lastKnownTune = typeof startupTune === 'boolean' ? startupTune : null;

      this.setState(RadioConnectionState.CONNECTED);
      this.emit('connected');
      logger.info('TCI radio connected successfully', {
        device: handshake.identity.device,
        protocolName: handshake.identity.programName,
        protocolVersion: handshake.identity.protocolVersion,
        dialect: handshake.dialect.dialect.id,
        radioTune: this.radioTuneSupported,
        frequencyConfirmation: handshake.dialect.dialect.frequencyWriteAcknowledgement ?? 'state',
        ddsConfirmation: handshake.dialect.dialect.ddsWriteAcknowledgement ?? 'state',
        confidence: handshake.dialect.confidence,
        warnings: handshake.dialect.warnings,
        endpoint: connectedUrl,
      });
    } catch (error) {
      await this.cleanup();
      this.setState(RadioConnectionState.ERROR);
      throw this.convertError(error, 'connect');
    }
  }

  async disconnect(reason?: string): Promise<void> {
    logger.info(`Disconnecting TCI radio: ${reason || 'no reason'}`);
    await this.releaseOwnedRadioTune();
    this.ioSessionId += 1;
    await this.cleanup();
    this.txStateUncertain = false;
    this.setState(RadioConnectionState.DISCONNECTED);
    this.emit('disconnected', reason);
  }

  startBackgroundTasks(): void {
    if (this.backgroundTasksStarted) return;
    this.backgroundTasksStarted = true;
    const sessionId = this.ioSessionId;
    void this.startMeterStream(sessionId).catch((error) => {
      if (sessionId !== this.ioSessionId) return;
      logger.debug('TCI meter stream start failed', error);
    });
  }

  async setFrequency(frequency: number): Promise<void> {
    await this.runTask('setFrequency', async () => {
      this.checkConnected();
      await this.writeOperatingFrequency(Math.round(frequency));
    }, { critical: true });
  }

  async writeAndReadDial(frequency: number): Promise<number | null> {
    return this.runTask('writeAndReadDial', async () => {
      this.checkConnected();
      const tci = this.currentConfig?.tci;
      // Do not deduplicate a compensating restore against the pre-shift cache.
      await this.client!.setFrequency(Math.round(frequency));
      this.syncStateFromClient();
      return this.client!.getState().frequencies[`${tci?.receiver ?? 0}:${tci?.vfo ?? 0}`] ?? null;
    }, { critical: true });
  }

  /** Called inside the connection queue; the client owns protocol confirmation. */
  private async writeOperatingFrequency(targetFrequency: number): Promise<void> {
    const client = this.client!;
    const tci = this.currentConfig?.tci;
    const address = { receiver: tci?.receiver ?? 0, vfo: tci?.vfo ?? 0 };
    if (this.isFrequencyAlreadyApplied(targetFrequency)) return;
    const startedAt = performance.now();
    logger.debug('TCI VFO write started', { ...address, requestedHz: targetFrequency });
    try {
      await client.setFrequency(targetFrequency);
      // A successful write has real protocol evidence. Project that state,
      // avoiding a second optimistic event for the same VFO notification.
      this.syncStateFromClient();
      logger.debug('TCI VFO write confirmed', {
        ...address,
        requestedHz: targetFrequency,
        observedHz: client.getState().frequencies[`${address.receiver}:${address.vfo}`],
        elapsedMs: Math.round(performance.now() - startedAt),
      });
    } catch (error) {
      logger.warn('TCI VFO write not confirmed', {
        ...address,
        requestedHz: targetFrequency,
        observedHz: client.getState().frequencies[`${address.receiver}:${address.vfo}`],
        elapsedMs: Math.round(performance.now() - startedAt),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  async setDdsFrequency(frequency: number, receiver = this.currentConfig?.tci?.receiver ?? 0): Promise<void> {
    await this.runTask('setDdsFrequency', async () => {
      this.checkConnected();
      const targetFrequency = Math.round(frequency);
      if (!Number.isFinite(targetFrequency) || targetFrequency < 0 || !Number.isInteger(receiver) || receiver < 0) {
        throw new Error(`Invalid TCI DDS frequency: ${frequency}`);
      }
      logger.info('TCI DDS center-frequency write started', {
        receiver,
        frequencyHz: targetFrequency,
      });
      await this.client!.setDdsFrequency(targetFrequency, receiver);
      logger.info('TCI DDS center-frequency write completed', {
        receiver,
        frequencyHz: targetFrequency,
        reportedIqCenterHz: this.client!.getState().dds[String(receiver)],
      });
    }, { critical: true });
  }

  async getFrequency(): Promise<number> {
    return this.runTask('getFrequency', async () => {
      this.checkConnected();
      const frequency = await this.client!.getFrequency();
      if (typeof frequency === 'number' && Number.isFinite(frequency) && frequency > 0) {
        this.lastKnownFrequency = frequency;
        return frequency;
      }
      if (this.lastKnownFrequency !== null) {
        return this.lastKnownFrequency;
      }
      throw new Error('TCI frequency read returned no value');
    }, { id: 'getFrequency' });
  }

  async setPTT(enabled: boolean): Promise<void> {
    await this.runTask('setPTT', async () => {
      this.assertTransmitStateCertain('setPTT');
      this.checkConnected();
      if (!enabled) {
        this.resetTxAudioSync('ptt-off');
      }
      if (this.isPttAlreadyApplied(enabled)) {
        logger.debug('TCI state matched before write', { operation: 'setPTT', ptt: enabled });
        this.lastKnownPtt = enabled;
        if (!enabled) this.clearTxMeterData(true);
        return;
      }
      try {
        await this.client!.setPtt(enabled, { source: enabled ? 'tci' : undefined });
      } catch (error) {
        if (isTciCommandTimeout(error)) {
          this.lastKnownPtt = null;
          this.markTransmitStateUncertain('setPTT', enabled);
        }
        throw error;
      }
      this.lastKnownPtt = enabled;
      if (!enabled) {
        this.resetTxAudioSync('ptt-off');
        this.clearTxMeterData(true);
      }
    }, { critical: true });
  }

  async getPTT(): Promise<boolean> {
    return this.runTask('getPTT', async () => {
      this.checkConnected();
      const ptt = await this.client!.getPtt();
      if (typeof ptt === 'boolean') {
        this.lastKnownPtt = ptt;
        if (!ptt) this.clearTxMeterData(true);
      }
      return this.lastKnownPtt ?? false;
    }, { id: 'getPTT' });
  }

  supportsRadioTune(): boolean {
    return this.radioTuneSupported && this.isConnected();
  }

  /**
   * TCI `TUNE`: the radio software generates the carrier and applies TUNE_DRIVE.
   * OFF is the safe direction of an uncertain transmit state, so it only needs
   * an open socket and remains available after the session was poisoned.
   */
  async setRadioTune(enabled: boolean): Promise<void> {
    await this.runTask('setRadioTune', async () => {
      if (enabled) {
        this.assertTransmitStateCertain('setRadioTune');
        this.checkConnected();
      } else if (!this.client?.isConnected()) {
        this.checkConnected();
      }
      if (!this.radioTuneSupported) {
        throw new RadioError({
          code: RadioErrorCode.INVALID_OPERATION,
          message: 'TCI session did not report TUNE state; radio tune is unavailable',
          userMessage: 'This radio does not provide a TCI tune function',
          severity: RadioErrorSeverity.WARNING,
          context: { operation: 'setRadioTune', protocol: 'tci', recoverable: true },
        });
      }
      // Ownership is claimed before the write so a disconnect racing an
      // unconfirmed ON still sends the compensating OFF.
      if (enabled) this.radioTuneOwned = true;
      const trx = this.currentConfig?.tci?.trx ?? 0;
      if (this.txStateUncertain) {
        // Only OFF reaches here. The cached state is stale and would let the
        // client skip the write, so send it unconditionally and take the reply.
        await this.client!.setTune(false, trx, { ackMode: 'reply' });
      } else if (this.lastKnownTune !== enabled) {
        try {
          await this.client!.setTune(enabled, trx);
        } catch (error) {
          if (isTciCommandTimeout(error)) {
            this.lastKnownTune = null;
            this.markTransmitStateUncertain('setRadioTune', enabled);
          }
          throw error;
        }
        this.syncStateFromClient();
      }
      if (!enabled) this.radioTuneOwned = false;
    }, { critical: true });
  }

  async setMode(mode: string, _bandwidth?: RadioModeBandwidth, options?: SetRadioModeOptions): Promise<void> {
    await this.runTask('setMode', async () => {
      this.checkConnected();
      const tciMode = this.normalizeMode(mode, options);
      if (this.isModeAlreadyApplied(tciMode)) {
        logger.debug('TCI state matched before write', { operation: 'setMode', mode: tciMode });
        this.lastKnownMode = tciMode.toLowerCase();
        return;
      }
      await this.client!.setMode(tciMode);
      this.lastKnownMode = tciMode.toLowerCase();
    }, { critical: true });
  }

  async applyOperatingState(request: ApplyOperatingStateRequest): Promise<ApplyOperatingStateResult> {
    return this.runTask('applyOperatingState', async () => {
      this.checkConnected();
      let frequencyApplied = false;
      let modeApplied = false;
      let modeError: Error | undefined;

      if (request.frequency !== undefined) {
        const targetFrequency = Math.round(request.frequency);
        try {
          await this.writeOperatingFrequency(targetFrequency);
          frequencyApplied = true;
        } catch (error) {
          if (!isTciCommandTimeout(error)) throw error;
        }
      }

      if (request.mode) {
        try {
          const tciMode = this.normalizeMode(request.mode, request.options);
          if (this.isModeAlreadyApplied(tciMode)) {
            logger.debug('TCI state matched before write', { operation: 'applyOperatingState.setMode', mode: tciMode });
            this.lastKnownMode = tciMode.toLowerCase();
            modeApplied = true;
          } else {
            await this.client!.setMode(tciMode);
            this.lastKnownMode = tciMode.toLowerCase();
            modeApplied = true;
          }
        } catch (error) {
          if (isTciCommandTimeout(error)) {
            logger.warn('TCI write timeout tolerated', {
              operation: 'applyOperatingState.setMode',
              mode: request.mode,
              error: error instanceof Error ? error.message : String(error),
            });
            modeError = this.convertError(error, 'applyOperatingState.setMode');
          } else if (!request.tolerateModeFailure) {
            throw error;
          } else {
            modeError = error instanceof Error ? error : new Error(String(error));
          }
        }
      }

      return { frequencyApplied, modeApplied, modeError };
    }, { critical: true });
  }

  async getMode(): Promise<RadioModeInfo> {
    return this.runTask('getMode', async () => {
      this.checkConnected();
      const mode = await this.client!.getMode();
      if (mode) {
        this.lastKnownMode = mode;
      }
      return { mode: (mode ?? this.lastKnownMode ?? 'UNKNOWN').toUpperCase(), bandwidth: 'Normal' };
    }, { id: 'getMode' });
  }

  async getSupportedModes(): Promise<string[]> {
    const modes = this.client?.getState().modulations ?? [];
    return modes.length > 0 ? modes.map((mode) => mode.toUpperCase()) : ['LSB', 'USB', 'CW', 'AM', 'NFM', 'DIGU', 'DIGL'];
  }

  supportsCWMessageKeyer(): boolean {
    return true;
  }

  async sendCWMessage(message: string, _wpm: number): Promise<void> {
    await this.runTask('sendCWMessage', async () => {
      this.checkConnected();
      await this.client!.sendCwMessage(message);
    }, { critical: true });
  }

  async stopCWMessage(): Promise<void> {
    await this.runTask('stopCWMessage', async () => {
      if (!this.client?.isConnected()) {
        return;
      }
      await this.client.stopCw();
    }, { critical: true });
  }

  getMeterCapabilities(): MeterCapabilities {
    return { ...this.meterCapabilities };
  }

  async getTunerCapabilities(): Promise<TunerCapabilities> {
    return { supported: false, hasSwitch: false, hasManualTune: false };
  }

  async getTunerStatus(): Promise<TunerStatus> {
    return { enabled: false, active: false, status: 'idle' };
  }

  async setSplitEnabled(enabled: boolean): Promise<void> {
    await this.runTask('setSplitEnabled', async () => {
      this.checkConnected();
      await this.client!.setSplit(enabled);
    }, { critical: true });
  }

  async getSplitEnabled(): Promise<boolean> {
    const trx = this.currentConfig?.tci?.trx ?? 0;
    const enabled = this.client?.getState().split[String(trx)];
    if (typeof enabled !== 'boolean') throw new Error(`No TCI Split observation for TRX ${trx}`);
    return enabled;
  }

  async setRFPower(value: number): Promise<RadioWriteResult<number>> {
    return this.runTask('setRFPower', async () => {
      this.checkConnected();
      const requested = Math.max(0, Math.min(1, value));
      const result = await this.client!.setDriveWithResult(Math.round(requested * 100));
      const applied = Math.max(0, Math.min(1, result.applied / 100));
      this.lastDrivePercent = result.applied;
      return {
        requested,
        applied,
        outcome: result.outcome,
        acknowledgement: result.acknowledgement,
      };
    }, { critical: true });
  }

  async getRFPower(): Promise<number> {
    return this.runTask('getRFPower', async () => {
      this.checkConnected();
      const trx = this.currentConfig?.tci?.trx ?? 0;
      const drive = await this.client!.getDrive(trx);
      if (typeof drive !== 'number') throw new Error('TCI drive level is not available');
      this.lastDrivePercent = drive;
      return Math.max(0, Math.min(1, drive / 100));
    }, { id: 'getRFPower' });
  }

  getCapabilityBindings(): RadioCapabilityBindings {
    this.checkConnected();
    if (this.capabilityBindings) return this.capabilityBindings;
    const client = this.client!;
    const session = this.ioSessionId;
    const assertSession = () => {
      if (this.client !== client || this.ioSessionId !== session || !this.isConnected()) {
        throw new RadioError({ code: RadioErrorCode.INVALID_STATE, message: 'TCI capability session expired',
          userMessage: 'Radio connection changed', severity: RadioErrorSeverity.WARNING });
      }
    };
    this.capabilityBindings = createTciCapabilityBindings(client, {
      sessionId: this.capabilitySessionId,
      receiver: this.currentConfig?.tci?.receiver ?? 0,
      trx: this.currentConfig?.tci?.trx ?? 0,
      channel: this.currentConfig?.tci?.vfo ?? 0,
      initialReadbackBudgetMs: this.options.initialReadbackBudgetMs,
      run: (name, task, observation, replacePending) => this.runTask(name, async () => {
        assertSession();
        return task();
      }, { id: observation || replacePending ? name : undefined, lowPriority: observation, replacePending }),
      assertIdle: () => {
        assertSession();
        if (this.lastKnownPtt !== false || this.lastKnownTune === true || this.txStateUncertain) {
          throw new RadioError({ code: RadioErrorCode.INVALID_OPERATION, message: 'Radio must be confirmed idle for this setting',
            userMessage: 'Radio is busy or its transmit state is unknown', severity: RadioErrorSeverity.WARNING,
            context: { recoverable: true } });
        }
      },
    });
    return this.capabilityBindings;
  }

  setKnownFrequency(frequencyHz: number): void {
    if (Number.isFinite(frequencyHz) && frequencyHz > 0) {
      this.lastKnownFrequency = frequencyHz;
    }
  }

  getConnectionInfo() {
    return {
      type: this.getType(),
      state: this.getState(),
      config: {
        type: this.currentConfig?.type,
        tci: this.currentConfig?.tci,
      },
      diagnostics: this.handshakeResult ? {
        endpoint: this.connectedUrl,
        device: this.handshakeResult.identity.device,
        protocolName: this.handshakeResult.identity.programName,
        protocolVersion: this.handshakeResult.identity.protocolVersion,
        dialect: this.handshakeResult.dialect.dialect.id,
        confidence: this.handshakeResult.dialect.confidence,
        warnings: this.handshakeResult.dialect.warnings,
      } : undefined,
    };
  }

  registerTciIqSpectrumController(controller: {
    getSupportedSpans(): Promise<readonly number[]>;
    getCurrentSpan(): Promise<number | null>;
    setSpan(spanHz: number): Promise<number>;
  }): void {
    this.tciIqSpectrumController = controller;
  }

  unregisterTciIqSpectrumController(controller: object): void {
    if (this.tciIqSpectrumController === controller) {
      this.tciIqSpectrumController = null;
    }
  }

  async getTciIqSampleRates(): Promise<number[]> {
    // Capability negotiation must expose the protocol's actual IQ sample-rate
    // options.  The spectrum controller's `getSupportedSpans()` is a view
    // concern (it may reject rates that cannot satisfy a local display window),
    // so using it here would make the radio capability panel advertise an
    // incomplete and session-dependent set of values.
    const rates = this.getTciIqSupport().supportedSampleRates;
    return Array.from(new Set(rates.filter((rate) => Number.isFinite(rate) && rate > 0))).sort((a, b) => a - b);
  }

  async getTciIqSampleRate(): Promise<number | null> {
    const current = await this.tciIqSpectrumController?.getCurrentSpan().catch(() => null);
    if (typeof current === 'number' && Number.isFinite(current) && current > 0) return current;
    const configured = ConfigManager.getInstance().getTciIqSampleRate();
    if (configured !== null) return configured;
    const observed = this.getTciIqSupport().currentSampleRate;
    return typeof observed === 'number' && Number.isFinite(observed) && observed > 0 ? observed : null;
  }

  async setTciIqSampleRate(sampleRate: number): Promise<number> {
    const supported = await this.getTciIqSampleRates();
    const requested = Math.round(sampleRate);
    if (!supported.includes(requested)) throw new Error(`Unsupported TCI IQ sample rate: ${sampleRate}`);
    if (!this.tciIqSpectrumController || this.tciIqSpectrumController.isActive?.() === false) {
      // Persist the desired global rate even while the optional spectrum
      // stream is stopped. The next source start will negotiate it with TCI.
      await ConfigManager.getInstance().updateTciIqSampleRate(requested);
      return requested;
    }
    const applied = await this.tciIqSpectrumController.setSpan(requested);
    await ConfigManager.getInstance().updateTciIqSampleRate(applied);
    return applied;
  }

  async getTciSpectrumSettings(): Promise<TciSpectrumSettings> {
    return this.tciIqSpectrumController?.getTciSpectrumSettings?.()
      ?? ConfigManager.getInstance().getTciSpectrumSettings();
  }

  async setTciSpectrumSettings(settings: TciSpectrumSettings): Promise<TciSpectrumSettings> {
    const applied = await this.tciIqSpectrumController?.setTciSpectrumSettings?.(settings);
    if (applied) return applied;
    // Persist while the optional stream is stopped; the source reads this
    // global configuration when it is created or restarted.
    await ConfigManager.getInstance().updateTciSpectrumSettings(settings);
    return ConfigManager.getInstance().getTciSpectrumSettings();
  }

  getAudioSampleRate(): number {
    return this.currentConfig?.tci?.audioSampleRate ?? DEFAULT_TCI_AUDIO_RATE;
  }

  supportsNativeLineOutStream(): boolean {
    return this.handshakeResult?.dialect.dialect.lineOutStreamMode === 'native-stream';
  }

  getTciIqSupport(): TciIqCapabilities {
    if (this.client?.isConnected()) {
      try {
        return this.client.getIqCapabilities();
      } catch {}
    }
    const dialect = this.handshakeResult?.dialect.dialect;
    return {
      supported: Boolean(dialect?.supportsIqStream),
      supportedSampleRates: [...(dialect?.iqSampleRates ?? [])],
    };
  }

  getTciIqIfLimits(): [number, number] | null {
    const limits = this.client?.getState().ifLimits;
    if (!limits || !Number.isFinite(limits[0]) || !Number.isFinite(limits[1]) || limits[1] <= limits[0]) {
      return null;
    }
    return [limits[0], limits[1]];
  }

  async getTciRxFilterBand(): Promise<[number, number] | null> {
    if (!this.client) return null;
    const receiver = this.currentConfig?.tci?.receiver ?? 0;
    const cached = this.client.getState().rxFilterBands[String(receiver)];
    if (cached) return [cached[0], cached[1]];
    if (this.tciRxFilterBandReadPromise) return this.tciRxFilterBandReadPromise;
    this.tciRxFilterBandReadPromise = this.runTask('getTciRxFilterBand', () => this.client!.getRxFilterBand(receiver), { id: 'getTciRxFilterBand', lowPriority: true })
      .catch(() => undefined)
      .then((band) => band && Number.isFinite(band[0]) && Number.isFinite(band[1]) && band[1] >= band[0]
        ? [band[0], band[1]] as [number, number]
        : null)
      .finally(() => {
        this.tciRxFilterBandReadPromise = null;
      });
    const band = await this.tciRxFilterBandReadPromise;
    if (!band || !Number.isFinite(band[0]) || !Number.isFinite(band[1]) || band[1] < band[0]) return null;
    return [band[0], band[1]];
  }

  getTciIqClientOptions(): TciClientOptions | null {
    const tci = this.currentConfig?.tci;
    const dialect = this.handshakeResult?.dialect.dialect;
    if (!this.connectedUrl || !tci || !dialect?.supportsIqStream || !this.isConnected()) return null;
    return {
      url: this.connectedUrl,
      receiver: tci.receiver ?? 0,
      trx: tci.trx ?? 0,
      vfo: tci.vfo ?? 0,
      connectTimeoutMs: TCI_CONNECT_TIMEOUT_MS,
      handshakeTimeoutMs: 10_000,
      commandTimeoutMs: this.options.commandTimeoutMs ?? TCI_COMMAND_TIMEOUT_MS,
      dialect: dialect.id,
    };
  }

  async startAudioStream(owner = 'rx'): Promise<void> {
    this.checkConnected();
    this.audioStreamOwners.add(owner);
    if (this.audioRunning) {
      return;
    }
    try {
      await this.client!.startAudio(this.currentConfig?.tci?.receiver ?? 0);
      this.audioRunning = true;
    } catch (error) {
      this.audioStreamOwners.delete(owner);
      throw error;
    }
  }

  async startLineOutStream(): Promise<void> {
    await this.runTask('startLineOutStream', async () => {
      this.checkConnected();
      if (!this.supportsNativeLineOutStream()) throw new Error('TCI dialect does not provide a native Line Out stream');
      if (this.lineOutRunning) return;
      const client = this.client!;
      const sessionId = this.ioSessionId;
      await client.startLineOut(this.currentConfig?.tci?.receiver ?? 0);
      this.assertSession(sessionId);
      this.lineOutRunning = true;
      if (!this.monitorInitializationAttempted) {
        this.monitorInitializationAttempted = true;
        const monitor = client.getControlCapabilities().find((control) => control.id === 'mon_enable');
        try { if (monitor?.support !== 'unsupported') await client.setMonitorEnabled(true); }
        catch (error) { logger.warn('TCI monitor initialization was not confirmed', error); }
      }
    });
  }

  async stopLineOutStream(): Promise<void> {
    if (!this.client?.isConnected() || !this.lineOutRunning) {
      this.lineOutRunning = false;
      return;
    }
    await this.runTask('stopLineOutStream', async () => {
      const sessionId = this.ioSessionId;
      await this.client?.stopLineOut(this.currentConfig?.tci?.receiver ?? 0);
      this.assertSession(sessionId);
      this.lineOutRunning = false;
    });
  }

  async stopAudioStream(owner = 'rx'): Promise<void> {
    this.audioStreamOwners.delete(owner);
    if (this.audioStreamOwners.size > 0) {
      return;
    }
    if (!this.client?.isConnected() || !this.audioRunning) {
      this.audioRunning = false;
      return;
    }
    await this.client.stopAudio(this.currentConfig?.tci?.receiver ?? 0);
    this.audioRunning = false;
  }

  async sendAudio(samples: Float32Array): Promise<void> {
    this.checkConnected();
    if (this.preparedTxAudio) throw new Error('Cannot append to a prepared TCI audio transmission');
    this.ensureTxAudioSync().push(samples);
  }

  beginPreparedTxAudio(samples: Float32Array, sampleRate: number, onConsumed: (samples: number) => void): PreparedTciAudioTransmission {
    this.checkConnected();
    if (samples.length === 0) throw new Error('Prepared TCI audio is empty');
    const sync = this.createTxAudioSync();
    const format = sync.snapshot();
    if (format.sampleRate !== sampleRate || format.channels !== 1) throw new Error('Prepared TCI audio format no longer matches the connection');
    this.resetTxAudioSync('superseded-by-prepared-transmission');
    sync.begin();
    // Atomic on the JS thread: CHRONO can only see this session after all PCM
    // is available. Serialization and zero-padding remain in tci-client-node.
    sync.push(samples);
    this.txAudioSync = sync;
    this.preparedTxAudio = { sync, onConsumed };
    return {
      drain: async (timeoutMs) => {
        if (this.txAudioSync !== sync) throw new Error('Prepared TCI audio session is no longer active');
        await sync.drain(timeoutMs);
      },
      end: () => {
        if (this.txAudioSync === sync) this.resetTxAudioSync('tx-end');
      },
    };
  }

  beginTxAudio(): void {
    this.resetTxAudioSync('superseded-by-new-transmission');
    this.txAudioSync = this.createTxAudioSync();
    this.txAudioSync.begin();
    this.txChronoTraceLogged = false;
    this.txFallbackChronoCount = 0;
    this.txFallbackRequestedSamples = 0;
    this.txFallbackCopiedSamples = 0;
    this.txFallbackMissingSamples = 0;
    const snapshot = this.txAudioSync.snapshot();
    logger.debug(
      `TCI TX audio sync armed sampleRate=${snapshot.sampleRate} channels=${snapshot.channels} sampleType=${snapshot.sampleType} samplesPerFrame=${snapshot.samplesPerFrame} targetLeadMs=${snapshot.targetLeadMs} recommendedPumpIntervalMs=${snapshot.recommendedPumpIntervalMs} queuedSamples=${snapshot.queuedSamples} queuedAudioMs=${snapshot.queuedAudioMs.toFixed(3)}`,
    );
  }

  async waitForTxAudioDrain(timeoutMs: number): Promise<void> {
    const sync = this.txAudioSync;
    if (!sync || sync.snapshot().queuedSamples <= 0) {
      return;
    }
    await sync.drain(timeoutMs);
  }

  endTxAudio(): void {
    this.resetTxAudioSync('tx-end');
  }

  getTxAudioSyncSnapshot(): TciTxAudioSyncSnapshot | null {
    return this.txAudioSync?.snapshot() ?? null;
  }

  private setupClientListeners(client: TciClient): void {
    client.on('disconnected', (reason) => {
      if (this.client !== client) return;
      this.backgroundTasksStarted = false;
      this.resetTxAudioSync('disconnected');
      this.resetMeterState();
      this.resetRadioTuneState();
      this.setState(RadioConnectionState.DISCONNECTED);
      this.emit('disconnected', reason instanceof Error ? reason.message : String(reason ?? 'TCI disconnected'));
    });
    client.on('error', (error) => this.emit('error', this.convertError(error, 'event')));
    client.on('state', () => this.syncStateFromClient());
    client.on('tci:tx', (raw) => {
      if (this.client !== client) return;
      const name = raw.split(':', 1)[0]?.toLowerCase();
      if (TCI_FREQUENCY_COMMANDS.has(name)) logger.debug('TCI frequency command sent', { raw });
    });
    client.on('command', (command) => {
      if (this.client !== client) return;
      if (TCI_FREQUENCY_COMMANDS.has(command.name)) {
        logger.debug('TCI frequency state received', { command: command.name, args: command.args });
      }
      if (TCI_AUDIO_NEGOTIATION_COMMANDS.has(command.name)) {
        logger.debug('TCI audio negotiation command observed', {
          command: command.name,
          args: command.args,
        });
      }
    });
    client.on('rxAudioFrame', (frame) => this.handleRxAudioFrame(frame));
    client.on('lineoutAudioFrame', (frame) => this.handleLineOutAudioFrame(frame));
    client.on('txChrono', (request) => {
      if (this.client !== client) return;
      this.handleTxChrono(request);
    });
  }

  private createTxAudioSync(): TciTxAudioSync {
    const audio = this.client?.getState().audio;
    return new TciTxAudioSync({
      sampleRate: audio?.sampleRate ?? this.getAudioSampleRate(),
      sampleType: normalizeSampleType(audio?.sampleType ?? TciSampleType.FLOAT32),
      channels: audio?.channels ?? 1,
      samplesPerFrame: audio?.samplesPerFrame ?? 512,
      targetLeadMs: audio?.txBufferingMs ?? TCI_TX_STREAM_BUFFERING_MS,
      minLeadMs: 120,
      maxLeadMs: 180,
    });
  }

  private ensureTxAudioSync(): TciTxAudioSync {
    if (!this.txAudioSync) {
      this.txAudioSync = this.createTxAudioSync();
      this.txAudioSync.begin();
    }
    return this.txAudioSync;
  }

  private resetTxAudioSync(reason: string): void {
    this.preparedTxAudio = null;
    const sync = this.txAudioSync;
    if (sync) {
      this.logTxAudioDiagnostics(reason, sync.snapshot());
      sync.end(reason);
    }
    this.txAudioSync = null;
    this.txChronoTraceLogged = false;
    this.txFallbackChronoCount = 0;
    this.txFallbackRequestedSamples = 0;
    this.txFallbackCopiedSamples = 0;
    this.txFallbackMissingSamples = 0;
  }

  private logTxAudioDiagnostics(reason: string, snapshot: TciTxAudioSyncSnapshot): void {
    const intervalCount = Math.max(0, snapshot.chronoCount - 1);
    const summary = [
      `reason=${reason}`,
      `sampleRate=${snapshot.sampleRate}`,
      `channels=${snapshot.channels}`,
      `sampleType=${snapshot.sampleType}`,
      `samplesPerFrame=${snapshot.samplesPerFrame}`,
      `targetLeadMs=${snapshot.targetLeadMs}`,
      `frameDurationMs=${snapshot.frameDurationMs.toFixed(3)}`,
      `recommendedPumpIntervalMs=${snapshot.recommendedPumpIntervalMs}`,
      `enqueueCount=${snapshot.enqueueCount}`,
      `enqueuedSamples=${snapshot.enqueuedSamples}`,
      `queuedSamples=${snapshot.queuedSamples}`,
      `queuedAudioMs=${snapshot.queuedAudioMs.toFixed(3)}`,
      `chronoCount=${snapshot.chronoCount}`,
      `requestedSamples=${snapshot.requestedSamples}`,
      `copiedSamples=${snapshot.copiedSamples}`,
      `underflowFrames=${snapshot.underflowFrames}`,
      `underflowSamples=${snapshot.underflowSamples}`,
      `fallbackChronoCount=${this.txFallbackChronoCount}`,
      `fallbackRequestedSamples=${this.txFallbackRequestedSamples}`,
      `fallbackCopiedSamples=${this.txFallbackCopiedSamples}`,
      `fallbackMissingSamples=${this.txFallbackMissingSamples}`,
      `maxQueuedSamples=${snapshot.maxQueuedSamples}`,
      `minQueuedSamplesBeforeChrono=${snapshot.minQueuedSamplesBeforeChrono}`,
      `averageChronoIntervalMs=${intervalCount > 0 && snapshot.averageChronoIntervalMs !== null ? snapshot.averageChronoIntervalMs.toFixed(3) : 'null'}`,
      `minChronoIntervalMs=${snapshot.minChronoIntervalMs === null ? 'null' : snapshot.minChronoIntervalMs.toFixed(3)}`,
      `maxChronoIntervalMs=${snapshot.maxChronoIntervalMs.toFixed(3)}`,
    ].join(' ');
    if (reason === 'tx-end' || reason === 'ptt-off' || reason === 'connection-cleanup') {
      logger.info(`TCI TX audio diagnostics summary ${summary}`);
      return;
    }
    logger.debug(`TCI TX audio diagnostics summary ${summary}`);
  }

  private syncStateFromClient(): void {
    if (!this.client) return;
    const tci = this.currentConfig?.tci;
    const state = this.client.getState();
    const rxKey = `${tci?.receiver ?? 0}:${tci?.vfo ?? 0}`;
    const trxKey = String(tci?.trx ?? 0);
    const frequency = state.frequencies[rxKey];
    if (typeof frequency === 'number' && frequency > 0 && frequency !== this.lastKnownFrequency) {
      this.lastKnownFrequency = frequency;
      this.emit('frequencyChanged', frequency);
    }
    const mode = state.modes[rxKey];
    if (mode) {
      this.lastKnownMode = mode;
    }
    if (typeof state.ptt[trxKey] === 'boolean') {
      const nextPtt = state.ptt[trxKey];
      const wasPtt = this.lastKnownPtt;
      this.lastKnownPtt = nextPtt;
      if (wasPtt !== false && !nextPtt) this.clearTxMeterData(true);
    }
    if (typeof state.drive[trxKey] === 'number') {
      this.lastDrivePercent = state.drive[trxKey];
    }
    // After an unconfirmed TUNE write the client state is stale, not evidence
    // that the carrier is off; keep ownership so the safe OFF is still sent.
    const tune = this.txStateUncertain ? undefined : state.tune[trxKey];
    if (typeof tune === 'boolean' && tune !== this.lastKnownTune) {
      const wasTune = this.lastKnownTune;
      this.lastKnownTune = tune;
      if (!tune) {
        this.radioTuneOwned = false;
        if (wasTune) this.clearTxMeterData(true);
      }
      this.emit('radioTuneChanged', tune);
    }
  }

  /**
   * Best-effort OFF for a carrier this client started. Thetis keeps TUNE on
   * after a client disconnects, so the client must not leave it running.
   */
  private async releaseOwnedRadioTune(): Promise<void> {
    if (!this.radioTuneOwned || !this.client?.isConnected()) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.setRadioTune(false),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('TCI tune release timed out')), this.options.tuneReleaseTimeoutMs ?? TCI_TUNE_RELEASE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      logger.warn('TCI tune release before disconnect was not confirmed', error);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private resetRadioTuneState(): void {
    this.lastKnownTune = null;
    this.radioTuneSupported = false;
    this.radioTuneOwned = false;
  }

  private assertTransmitStateCertain(operation: string): void {
    if (!this.txStateUncertain) return;
    throw new RadioError({
      code: RadioErrorCode.OPERATION_TIMEOUT,
      message: 'TCI transmit state is uncertain; reconnect before issuing another transmit command',
      userMessage: 'TCI transmit state is uncertain. Reconnect the radio before transmitting again.',
      severity: RadioErrorSeverity.CRITICAL,
      context: { operation, protocol: 'tci', stateUncertain: true },
    });
  }

  private markTransmitStateUncertain(operation: string, enabled: boolean): void {
    this.txStateUncertain = true;
    this.setState(RadioConnectionState.ERROR);
    logger.error('TCI transmit state acknowledgement timed out; poisoning session', { operation, enabled });
  }

  private async startMeterStream(sessionId: number): Promise<void> {
    const client = this.client;
    const tci = this.currentConfig?.tci;
    if (!client || !tci || sessionId !== this.ioSessionId || !client.isConnected()) return;
    const session = await client.openMeterStream({
      receiver: tci.receiver ?? 0,
      channel: tci.vfo ?? 0,
      trx: tci.trx ?? 0,
      intervalMs: TCI_METER_INTERVAL_MS,
    });
    if (client !== this.client || sessionId !== this.ioSessionId) {
      await session.close().catch(() => undefined);
      return;
    }

    this.meterSession = session;
    this.meterFreshnessMs = Math.max(
      TCI_METER_MIN_FRESHNESS_MS,
      (session.appliedIntervalMs ?? session.requestedIntervalMs) * 4,
    );
    this.applyMeterStreamCapabilities(session.getCapabilities());
    session.on('capabilitiesChanged', (capabilities) => {
      if (this.meterSession === session) this.applyMeterStreamCapabilities(capabilities);
    });
    session.on('rxFrame', (frame) => this.handleRxMeterFrame(frame));
    session.on('txFrame', (frame) => this.handleTxMeterFrame(frame));
    session.on('error', (error) => {
      if (error.code === 'protocol-error') this.meterInvalidFrameCount += 1;
    });
    session.on('closed', () => {
      if (this.meterSession !== session) return;
      logger.info('TCI meter stream stopped', {
        invalidFrameCount: this.meterInvalidFrameCount,
        expiryCount: this.meterExpiryCount,
      });
      this.meterSession = null;
    });
    logger.info('TCI meter stream started', {
      requestedIntervalMs: session.requestedIntervalMs,
      appliedIntervalMs: session.appliedIntervalMs,
      receiver: session.receiver,
      channel: session.channel,
      trx: session.trx,
    });
  }

  private handleRxMeterFrame(frame: TciRxMeterFrame): void {
    this.noteMeterInterval('rx', frame.receivedAtMs);
    this.lastRxLevelDbm = frame.levelDbm;
    this.lastRxLevelAtMs = frame.receivedAtMs;
    this.observeMeterCapabilities({ strength: true });
    this.emitMeterData();
    this.scheduleMeterExpiry();
  }

  private handleTxMeterFrame(frame: TciTxMeterFrame): void {
    this.noteMeterInterval('tx', frame.receivedAtMs);
    let changed = false;
    const powerWatts = frame.rmsPowerWatts ?? frame.peakPowerWatts;
    if (powerWatts !== undefined) {
      this.lastTxPowerW = powerWatts;
      this.lastTxPowerAtMs = frame.receivedAtMs;
      this.observeMeterCapabilities({ power: true, powerWatts: true });
      changed = true;
    }
    if (frame.swr !== undefined) {
      this.lastSWR = frame.swr;
      this.lastSwrAtMs = frame.receivedAtMs;
      this.observeMeterCapabilities({ swr: true });
      changed = true;
    }
    let alc = frame.alc;
    if (!alc && this.handshakeResult?.identity.device?.trim().toLowerCase() === 'openx6x00') {
      // OpenX6X00 appends its 0–10 front-panel ALC reading to TX_SENSORS.
      // The ExpertSDR3 dialect leaves this sixth field in extraArgs.
      const field = frame.extraArgs?.[0]?.trim();
      if (field && /^\d+(?:\.\d+)?$/.test(field)) {
        const level = Number(field);
        if (level <= 10) alc = { value: level * 10, unit: 'percent' };
      }
    }
    if (alc) {
      const raw = alc.value;
      const isDbfs = alc.unit === 'dbfs';
      const percent = isDbfs
        ? clampPercent(((raw + 20) / 20) * 100)
        : clampPercent(raw);
      this.lastAlc = {
        raw,
        percent,
        alert: isDbfs ? raw >= -3 : percent >= 100,
        unit: alc.unit,
      };
      this.lastAlcAtMs = frame.receivedAtMs;
      this.observeMeterCapabilities({ alc: true });
      changed = true;
    }
    if (changed) {
      this.emitMeterData();
      this.scheduleMeterExpiry();
    }
  }

  /**
   * A recognised dialect declares the meters its sensor commands carry, so the
   * meter slots can be shown before the first TX frame (power and SWR only
   * arrive while transmitting). An unrecognised dialect declares nothing and
   * keeps discovering meters from real frames.
   */
  private applyMeterStreamCapabilities(capabilities: TciMeterCapabilities): void {
    const update: Partial<MeterCapabilities> = {};
    if (isMeterSupported(capabilities.rxLevel)) update.strength = true;
    if (isMeterSupported(capabilities.txRmsPower) || isMeterSupported(capabilities.txPeakPower)) {
      update.power = true;
      update.powerWatts = true;
    }
    if (isMeterSupported(capabilities.txSwr)) update.swr = true;
    if (isMeterSupported(capabilities.txAlcDbfs)) update.alc = true;
    if (Object.keys(update).length > 0) this.observeMeterCapabilities(update);
  }

  private observeMeterCapabilities(update: Partial<MeterCapabilities>): void {
    const next = { ...this.meterCapabilities, ...update };
    if (sameMeterCapabilities(next, this.meterCapabilities)) return;
    this.meterCapabilities = next;
    logger.info('TCI meter capabilities updated', next);
    this.emit('meterCapabilitiesChanged', { ...next });
  }

  private noteMeterInterval(kind: 'rx' | 'tx', receivedAtMs: number): void {
    const previous = kind === 'rx' ? this.lastRxMeterFrameAtMs : this.lastTxMeterFrameAtMs;
    const alreadyLogged = kind === 'rx' ? this.rxMeterIntervalLogged : this.txMeterIntervalLogged;
    if (previous > 0 && !alreadyLogged) {
      logger.info('TCI meter interval observed', { kind, intervalMs: receivedAtMs - previous });
      if (kind === 'rx') this.rxMeterIntervalLogged = true;
      else this.txMeterIntervalLogged = true;
    }
    if (kind === 'rx') this.lastRxMeterFrameAtMs = receivedAtMs;
    else this.lastTxMeterFrameAtMs = receivedAtMs;
  }

  private emitMeterData(): void {
    this.emit('meterData', this.buildMeterData());
  }

  private buildMeterData(): MeterData {
    const frequency = this.lastKnownFrequency ?? 14_000_000;
    const s9Dbm = frequency < 30_000_000 ? -73 : -93;
    const dbOffset = (this.lastRxLevelDbm ?? s9Dbm) - s9Dbm;
    const level = this.lastRxLevelDbm === null
      ? null
      : buildLevelMeterReading(this.lastRxLevelDbm, dbOffset, frequency, 's-meter-dbm', formatSValue(dbOffset));
    const powerWatts = this.lastTxPowerW;
    return {
      swr: this.lastSWR === null ? null : { raw: this.lastSWR, swr: this.lastSWR, alert: this.lastSWR >= 2.5 },
      alc: this.lastAlc,
      level,
      power: powerWatts === null || powerWatts === undefined
        ? null
        : { raw: powerWatts, percent: null, watts: powerWatts, maxWatts: null },
    };
  }

  private scheduleMeterExpiry(): void {
    if (this.meterExpiryTimer) clearTimeout(this.meterExpiryTimer);
    const timestamps = [this.lastRxLevelAtMs, this.lastTxPowerAtMs, this.lastSwrAtMs, this.lastAlcAtMs]
      .filter((value) => value > 0);
    if (timestamps.length === 0) {
      this.meterExpiryTimer = null;
      return;
    }
    const nextExpiryAt = Math.min(...timestamps) + this.meterFreshnessMs;
    this.meterExpiryTimer = setTimeout(() => this.expireMeterData(), Math.max(1, nextExpiryAt - Date.now()));
  }

  private expireMeterData(): void {
    this.meterExpiryTimer = null;
    const now = Date.now();
    let changed = false;
    if (this.lastRxLevelAtMs > 0 && now - this.lastRxLevelAtMs >= this.meterFreshnessMs) {
      this.lastRxLevelDbm = null;
      this.lastRxLevelAtMs = 0;
      changed = true;
    }
    if (this.lastTxPowerAtMs > 0 && now - this.lastTxPowerAtMs >= this.meterFreshnessMs) {
      this.lastTxPowerW = null;
      this.lastTxPowerAtMs = 0;
      changed = true;
    }
    if (this.lastSwrAtMs > 0 && now - this.lastSwrAtMs >= this.meterFreshnessMs) {
      this.lastSWR = null;
      this.lastSwrAtMs = 0;
      changed = true;
    }
    if (this.lastAlcAtMs > 0 && now - this.lastAlcAtMs >= this.meterFreshnessMs) {
      this.lastAlc = null;
      this.lastAlcAtMs = 0;
      changed = true;
    }
    if (changed) {
      this.meterExpiryCount += 1;
      this.emitMeterData();
    }
    this.scheduleMeterExpiry();
  }

  private clearTxMeterData(emit: boolean): void {
    const changed = this.lastTxPowerW !== null || this.lastSWR !== null || this.lastAlc !== null;
    this.lastTxPowerW = null;
    this.lastTxPowerAtMs = 0;
    this.lastSWR = null;
    this.lastSwrAtMs = 0;
    this.lastAlc = null;
    this.lastAlcAtMs = 0;
    if (changed && emit) this.emitMeterData();
    this.scheduleMeterExpiry();
  }

  private resetMeterState(): void {
    if (this.meterExpiryTimer) clearTimeout(this.meterExpiryTimer);
    this.meterExpiryTimer = null;
    this.meterSession = null;
    this.meterFreshnessMs = Math.max(TCI_METER_MIN_FRESHNESS_MS, TCI_METER_INTERVAL_MS * 4);
    this.meterCapabilities = createEmptyMeterCapabilities();
    this.meterInvalidFrameCount = 0;
    this.meterExpiryCount = 0;
    this.lastRxMeterFrameAtMs = 0;
    this.lastTxMeterFrameAtMs = 0;
    this.rxMeterIntervalLogged = false;
    this.txMeterIntervalLogged = false;
    this.lastRxLevelDbm = null;
    this.lastRxLevelAtMs = 0;
    this.lastTxPowerW = null;
    this.lastTxPowerAtMs = 0;
    this.lastSWR = null;
    this.lastSwrAtMs = 0;
    this.lastAlc = null;
    this.lastAlcAtMs = 0;
  }

  private handleRxAudioFrame(frame: TciStreamFrame): void {
    if (this.lineOutRunning) return;
    try {
      const samples = payloadToFloat32(frame);
      this.emit('audioFrame', samples, { timestampMs: Date.now(), sampleRate: frame.sampleRate, channels: frame.channels });
    } catch (error) {
      this.emit('error', this.convertError(error, 'rxAudioFrame'));
    }
  }

  private handleLineOutAudioFrame(frame: TciStreamFrame): void {
    try {
      const decoded = payloadToFloat32(frame);
      let samples = decoded;
      if (frame.channels === 2) {
        samples = new Float32Array(Math.floor(decoded.length / 2));
        for (let i = 0; i < samples.length; i += 1) {
          samples[i] = (decoded[i * 2]! + decoded[i * 2 + 1]!) / 2;
        }
      }
      this.emit('audioFrame', samples, { timestampMs: Date.now(), sampleRate: frame.sampleRate, channels: 1 });
    } catch (error) {
      this.emit('error', this.convertError(error, 'lineoutAudioFrame'));
    }
  }

  private handleTxChrono(request: TciTxChronoRequest): void {
    try {
      const sync = this.txAudioSync;
      if (!sync) {
        const fallbackSync = this.createTxAudioSync();
        fallbackSync.begin();
        const result = fallbackSync.serviceChrono(request);
        this.txFallbackChronoCount += 1;
        this.txFallbackRequestedSamples += request.sampleCount;
        this.txFallbackCopiedSamples += result.copiedSamples;
        this.txFallbackMissingSamples += result.missingSamples;
        logger.debug(
          `TCI TX chrono served by fallback sync requestedSamples=${request.sampleCount} copiedSamples=${result.copiedSamples} missingSamples=${result.missingSamples}`,
        );
        this.client?.sendTxAudioForChrono(request, result.samples);
        return;
      }
      if (this.preparedTxAudio?.sync === sync) {
        const format = sync.snapshot();
        if (request.sampleRate !== format.sampleRate || request.channels !== format.channels) {
          throw new Error('TCI audio format changed during prepared transmission');
        }
      }
      const result = sync.serviceChrono(request);
      if (!this.txChronoTraceLogged) {
        this.txChronoTraceLogged = true;
        const snapshot = sync.snapshot();
        logger.debug(
          `TCI TX chrono path active requestedSamples=${request.sampleCount} copiedSamples=${result.copiedSamples} missingSamples=${result.missingSamples} queuedSamples=${snapshot.queuedSamples} queuedAudioMs=${snapshot.queuedAudioMs.toFixed(3)} samplesPerFrame=${snapshot.samplesPerFrame} targetLeadMs=${snapshot.targetLeadMs} recommendedPumpIntervalMs=${snapshot.recommendedPumpIntervalMs}`,
        );
      }
      this.client?.sendTxAudioForChrono(request, result.samples);
      if (result.copiedSamples > 0 && this.preparedTxAudio?.sync === sync) {
        try { this.preparedTxAudio.onConsumed(sync.snapshot().copiedSamples); }
        catch (error) { logger.warn('Prepared TCI audio consumption observer failed', error); }
      }
    } catch (error) {
      if (this.preparedTxAudio) this.resetTxAudioSync('tx-chrono-failed');
      this.emit('error', this.convertError(error, 'txChrono'));
    }
  }

  private async cleanup(): Promise<void> {
    const client = this.client;
    const meterSession = this.meterSession;
    this.client = null;
    this.backgroundTasksStarted = false;
    this.audioRunning = false;
    this.lineOutRunning = false;
    this.audioStreamOwners.clear();
    this.resetRadioTuneState();
    this.resetTxAudioSync('connection-cleanup');
    await meterSession?.close().catch((error) => logger.debug('TCI meter stream cleanup failed', error));
    if (client) {
      client.removeAllListeners();
      await client.disconnect().catch((error) => logger.debug('TCI disconnect cleanup failed', error));
    }
    this.resetMeterState();
  }

  private checkConnected(): void {
    if (!this.client?.isConnected() || this.state !== RadioConnectionState.CONNECTED) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_STATE,
        message: `TCI connection is not connected (state=${this.state})`,
        userMessage: 'TCI radio is not connected',
        severity: RadioErrorSeverity.WARNING,
      });
    }
  }

  private async runTask<T>(
    name: string,
    task: () => Promise<T>,
    options: { id?: string; critical?: boolean; lowPriority?: boolean; replacePending?: boolean } = {},
  ): Promise<T> {
    const sessionId = this.ioSessionId;
    return this.ioQueue.run({ sessionId, name, id: options.id, critical: options.critical, lowPriority: options.lowPriority, replacePending: options.replacePending }, async () => {
      try {
        this.assertSession(sessionId);
        const result = await task();
        this.assertSession(sessionId);
        return result;
      } catch (error) {
        throw this.convertError(error, name);
      }
    });
  }

  private assertSession(sessionId: number): void {
    if (this.ioSessionId !== sessionId) throw new RadioError({
      code: RadioErrorCode.INVALID_STATE, message: 'TCI operation belongs to an expired connection session',
      userMessage: 'Radio connection changed', severity: RadioErrorSeverity.WARNING,
    });
  }

  private setState(state: RadioConnectionState): void {
    if (this.state === state) {
      return;
    }
    this.state = state;
    this.emit('stateChanged', state);
  }

  private normalizeMode(mode: string, options?: SetRadioModeOptions): string {
    const upper = mode.trim().toUpperCase();
    if (upper === 'FT8' || upper === 'FT4') return 'DIGU';
    if (['USB-D', 'USB-DATA', 'PKTUSB', 'DATA-U', 'DIGU'].includes(upper)) return 'DIGU';
    if (['LSB-D', 'LSB-DATA', 'PKTLSB', 'DATA-L', 'DIGL'].includes(upper)) return 'DIGL';
    if (options?.intent === 'digital' && upper === 'USB') return 'DIGU';
    if (options?.intent === 'digital' && upper === 'LSB') return 'DIGL';
    return upper;
  }

  private isFrequencyAlreadyApplied(frequency: number): boolean {
    if (this.isSameFrequency(this.lastKnownFrequency, frequency)) {
      return true;
    }
    const tci = this.currentConfig?.tci;
    const stateFrequency = this.client?.getState().frequencies[`${tci?.receiver ?? 0}:${tci?.vfo ?? 0}`];
    return this.isSameFrequency(stateFrequency, frequency);
  }

  private isModeAlreadyApplied(mode: string): boolean {
    const normalized = mode.toLowerCase();
    if (this.lastKnownMode?.toLowerCase() === normalized) {
      return true;
    }
    const tci = this.currentConfig?.tci;
    return this.client?.getState().modes[`${tci?.receiver ?? 0}:${tci?.vfo ?? 0}`]?.toLowerCase() === normalized;
  }

  private isPttAlreadyApplied(enabled: boolean): boolean {
    if (this.lastKnownPtt === enabled) {
      return true;
    }
    const trx = this.currentConfig?.tci?.trx ?? 0;
    return this.client?.getState().ptt[String(trx)] === enabled;
  }

  private isSameFrequency(left: number | null | undefined, right: number | null | undefined): boolean {
    return typeof left === 'number'
      && typeof right === 'number'
      && Number.isFinite(left)
      && Number.isFinite(right)
      && Math.round(left) === Math.round(right);
  }

  private convertError(error: unknown, operation: string): RadioError {
    if (error instanceof RadioError) {
      return error;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (operation.startsWith('control.') && error instanceof TciError
      && !['disconnected', 'not-connected', 'connect-timeout'].includes(error.code)) {
      return new RadioError({ code: RadioErrorCode.INVALID_OPERATION,
        message: `TCI control operation failed (${operation}): ${message}`,
        userMessage: 'Radio parameter operation was not confirmed', severity: RadioErrorSeverity.WARNING,
        cause: error, context: { recoverable: true, operation, protocol: 'tci' } });
    }
    const isTciError = error instanceof TciError;
    const isWriteTimeout = isTciCommandTimeout(error) && isTciWriteOperation(operation);
    const code = isTciError && error.code === 'connect-timeout'
      ? RadioErrorCode.CONNECTION_TIMEOUT
      : isTciError && (error.code === 'not-connected' || error.code === 'disconnected')
        ? RadioErrorCode.CONNECTION_LOST
        : isTciError && error.code === 'command-timeout'
          ? RadioErrorCode.OPERATION_TIMEOUT
          : message.toLowerCase().includes('timeout')
            ? RadioErrorCode.OPERATION_TIMEOUT
            : RadioErrorCode.WEBSOCKET_ERROR;
    return new RadioError({
      code,
      message: `TCI ${operation} failed: ${message}`,
      userMessage: 'TCI radio operation failed',
      severity: isWriteTimeout ? RadioErrorSeverity.WARNING : RadioErrorSeverity.ERROR,
      suggestions: [
        'Check that ExpertSDR/SunSDR TCI server is enabled',
        'Confirm the TCI host and port are reachable',
        'Avoid connecting multiple TCI clients if the radio rejects them',
      ],
      cause: error,
      context: {
        operation,
        protocol: 'tci',
        writeTimeout: isWriteTimeout,
        recoverable: isWriteTimeout,
        stateUncertain: (operation === 'setPTT' || operation === 'setRadioTune') && this.txStateUncertain,
      },
    });
  }
}

function isTciCommandTimeout(error: unknown): boolean {
  return error instanceof TciError && error.code === 'command-timeout';
}

function isTciWriteOperation(operation: string): boolean {
  return operation === 'setFrequency'
    || operation === 'setPTT'
    || operation === 'setRadioTune'
    || operation === 'setMode'
    || operation === 'applyOperatingState'
    || operation.startsWith('applyOperatingState.');
}

export function resolveTciEndpointCandidates(tci: NonNullable<RadioConnectionConfig['tci']>): string[] {
  if (tci.url) return [new URL(tci.url).toString()];
  const configuredPort = tci.port || DEFAULT_TCI_PORT;
  const ports = tci.autoDiscoverPorts !== false && configuredPort === DEFAULT_TCI_PORT
    ? [DEFAULT_TCI_PORT, 50_001]
    : [configuredPort];
  return ports.map((port) => {
    const host = tci.host.includes(':') && !tci.host.startsWith('[') ? `[${tci.host}]` : tci.host;
    return new URL(`ws://${host}:${port}/`).toString();
  });
}

function createEmptyMeterCapabilities(): MeterCapabilities {
  return { strength: false, swr: false, alc: false, power: false, powerWatts: false };
}

function isMeterSupported(support: TciMeterSupport): boolean {
  return support === 'declared' || support === 'acknowledged' || support === 'observed';
}

function sameMeterCapabilities(left: MeterCapabilities, right: MeterCapabilities): boolean {
  return left.strength === right.strength
    && left.swr === right.swr
    && left.alc === right.alc
    && left.power === right.power
    && left.powerWatts === right.powerWatts;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}
