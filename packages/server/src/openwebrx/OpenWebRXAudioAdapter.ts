import { EventEmitter } from 'eventemitter3';
import { OpenWebRXClient } from '@openwebrx-js/api';
import type { OpenWebRXSpectrumFrame, ServerConfig, Profile } from '@openwebrx-js/api';
import type {
  AudioSidecarOpenWebRXPhase,
  AudioSidecarOpenWebRXStatus,
  OpenWebRXStationConfig,
} from '@tx5dr/contracts';
import { RadioError, RadioErrorCode } from '../utils/errors/RadioError.js';
import { createLogger } from '../utils/logger.js';
import { OpenWebRXProfileService } from './OpenWebRXProfileService.js';

const logger = createLogger('OpenWebRXAudioAdapter');

/** Internal sample rate matching TX-5DR pipeline (zero resample) */
const INTERNAL_SAMPLE_RATE = 12000;

/** Max retries when profile is hijacked by another user */
const PROFILE_RECLAIM_MAX_RETRIES = 3;

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_STALL_TIMEOUT_MS = 12_000;
const DEFAULT_WATCHDOG_INTERVAL_MS = 3_000;

export interface OpenWebRXAudioAdapterOptions {
  connectTimeoutMs?: number;
  stallTimeoutMs?: number;
  watchdogIntervalMs?: number;
  createClient?: (options: { url: string; outputRate: number }) => OpenWebRXClient;
}

export interface OpenWebRXAudioAdapterEvents {
  'audioData': (samples: Float32Array) => void;
  'spectrumFrame': (frame: OpenWebRXSpectrumFrame) => void;
  'error': (error: Error) => void;
  'connected': () => void;
  'disconnected': (code: number, reason: string) => void;
  'profileChanged': (profileId: string) => void;
  'profileSelectRequired': (data: {
    requestId: string;
    targetFrequency: number;
    profiles: Array<{ id: string; name: string }>;
    currentProfileId: string | null;
  }) => void;
  'clientCountChanged': (count: number) => void;
  'cooldownWait': (data: { waitMs: number; profileId: string }) => void;
  'stateChanged': (snapshot: AudioSidecarOpenWebRXStatus) => void;
}

/**
 * OpenWebRX audio adapter for engine runtime.
 * Manages OpenWebRX client connection, profile selection, frequency tuning,
 * receive-liveness watchdog, and feeds 12kHz audio into the TX-5DR audio pipeline.
 */
export class OpenWebRXAudioAdapter extends EventEmitter<OpenWebRXAudioAdapterEvents> {
  private client: OpenWebRXClient;
  private stationConfig: OpenWebRXStationConfig;
  private readonly connectTimeoutMs: number;
  private readonly stallTimeoutMs: number;
  private readonly watchdogIntervalMs: number;
  private isReceiving = false;
  private _isConnected = false;
  private clientListenersAttached = false;

  // Frequency, profile, and runtime status tracking
  private targetFrequency: number = 0;
  private currentProfileId: string | null = null;
  private lastEmittedProfileId: string | null = null;
  private currentProfileName: string | null = null;
  private currentConfig: ServerConfig | null = null;
  private serverVersion: string | null = null;
  private clientCount = 0;
  private cooldownUntilMs: number | null = null;
  private cooldownToken = 0;
  private pendingProfileSelect = false;
  private frequencyCovered: boolean | null = null;
  private banned = false;
  private lastFatalError: RadioError | null = null;
  private lastActivityAt = 0;
  private latestSpectrumFrame: OpenWebRXSpectrumFrame | null = null;
  private latestMainSpectrumFrame: OpenWebRXSpectrumFrame | null = null;
  private latestSecondarySpectrumFrame: OpenWebRXSpectrumFrame | null = null;
  private profileReclaimRetries: number = 0;
  private digitalDetailSpectrumMode: 'ft8' | 'ft4' | null = null;
  private digitalDetailSpectrumOffsetHz = 1500;

  // Timers cleaned up on stopReceiving() / disconnect()
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private abortPendingConnect: ((err: Error) => void) | null = null;
  private reapplyTuningTimer: ReturnType<typeof setTimeout> | null = null;
  private reclaimTimer: ReturnType<typeof setTimeout> | null = null;
  private reclaimRetuneTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;

  // Bound event handlers for proper cleanup
  private boundHandleAudio: (pcm: Int16Array) => void;
  private boundHandleConfig: (config: ServerConfig) => void;
  private boundHandleSpectrum: (frame: OpenWebRXSpectrumFrame) => void;
  private boundHandleSecondarySpectrum: (frame: OpenWebRXSpectrumFrame) => void;
  private boundHandleError: (err: Error) => void;
  private boundHandleDisconnected: (code: number, reason: string) => void;
  private boundHandleBackoff: (reason: string) => void;
  private boundHandleClientCount: (count: number) => void;
  private readonly boundNoopClientError = () => {};

  constructor(stationConfig: OpenWebRXStationConfig, options?: OpenWebRXAudioAdapterOptions) {
    super();
    this.stationConfig = stationConfig;
    this.connectTimeoutMs = options?.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.stallTimeoutMs = options?.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
    this.watchdogIntervalMs = options?.watchdogIntervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS;
    const createClient = options?.createClient ?? ((opts) => new OpenWebRXClient(opts));
    this.client = createClient({
      url: stationConfig.url,
      outputRate: INTERNAL_SAMPLE_RATE,
    });

    // Bind handlers
    this.boundHandleAudio = this.handleAudioFrame.bind(this);
    this.boundHandleConfig = this.handleConfigChange.bind(this);
    this.boundHandleSpectrum = this.handleSpectrumFrame.bind(this);
    this.boundHandleSecondarySpectrum = this.handleSecondarySpectrumFrame.bind(this);
    this.boundHandleError = this.handleError.bind(this);
    this.boundHandleDisconnected = this.handleDisconnected.bind(this);
    this.boundHandleBackoff = this.handleBackoff.bind(this);
    this.boundHandleClientCount = this.handleClientCount.bind(this);

    logger.info('Initialized', { station: stationConfig.name, url: stationConfig.url });
  }

  /**
   * Connect to the OpenWebRX server with a bounded handshake timeout.
   */
  async connect(): Promise<string> {
    logger.info('Connecting to OpenWebRX server', { url: this.stationConfig.url });
    this.banned = false;
    this.lastFatalError = null;
    this.attachClientListeners();

    try {
      const version = await Promise.race([
        this.client.connect(),
        new Promise<never>((_, reject) => {
          this.abortPendingConnect = reject;
          this.connectTimer = setTimeout(() => {
            this.connectTimer = null;
            reject(new RadioError({
              code: RadioErrorCode.CONNECTION_TIMEOUT,
              message: `OpenWebRX connection timed out after ${this.connectTimeoutMs}ms`,
              userMessage: 'OpenWebRX connection timed out',
              context: { openwebrxClassification: 'network-disconnected' },
            }));
          }, this.connectTimeoutMs);
        }),
      ]);
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      this.abortPendingConnect = null;

      if (this.lastFatalError) {
        throw this.lastFatalError;
      }
      if (!this.client.isConnected()) {
        throw new RadioError({
          code: RadioErrorCode.CONNECTION_LOST,
          message: 'OpenWebRX disconnected during handshake',
          userMessage: 'OpenWebRX disconnected while connecting',
          context: { openwebrxClassification: 'network-disconnected' },
        });
      }

      this._isConnected = true;
      this.serverVersion = version;
      this.lastActivityAt = Date.now();

      const profiles = await this.waitForProfilesOrAbort(3000);

      if (this.lastFatalError) {
        throw this.lastFatalError;
      }
      if (!this._isConnected || !this.client.isConnected()) {
        throw new RadioError({
          code: RadioErrorCode.CONNECTION_LOST,
          message: 'OpenWebRX disconnected during handshake',
          userMessage: 'OpenWebRX disconnected while connecting',
          context: { openwebrxClassification: 'network-disconnected' },
        });
      }

      this.emitStateChanged();
      this.emit('connected');
      logger.info('Connected to OpenWebRX server', {
        version,
        station: this.stationConfig.name,
        profiles: profiles.length,
      });
      return version;
    } catch (error) {
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      this.abortPendingConnect = null;
      this._isConnected = false;
      this.clearTimers();
      this.safeDisconnectClient();
      this.emitStateChanged();
      throw error;
    }
  }

  /**
   * Disconnect from the OpenWebRX server and release all listeners/timers.
   */
  disconnect(): void {
    logger.info('Disconnecting from OpenWebRX server');

    if (this.abortPendingConnect) {
      const abort = this.abortPendingConnect;
      this.abortPendingConnect = null;
      abort(new RadioError({
        code: RadioErrorCode.OPERATION_CANCELLED,
        message: 'OpenWebRX connection cancelled',
      }));
    }

    this.stopReceiving();
    this.clearTimers();
    this.safeDisconnectClient();

    this._isConnected = false;
    this.lastFatalError = null;
    this.currentProfileId = null;
    this.lastEmittedProfileId = null;
    this.currentProfileName = null;
    this.currentConfig = null;
    this.serverVersion = null;
    this.clientCount = 0;
    this.cooldownUntilMs = null;
    this.pendingProfileSelect = false;
    this.frequencyCovered = null;
    this.latestSpectrumFrame = null;
    this.latestMainSpectrumFrame = null;
    this.latestSecondarySpectrumFrame = null;

    this.emitStateChanged();
    logger.info('Disconnected from OpenWebRX server');
  }

  /**
   * Set the target frequency and auto-select appropriate profile
   */
  async setTargetFrequency(hz: number): Promise<void> {
    this.targetFrequency = hz;
    logger.info('Setting target frequency', { frequency: hz });

    if (!this._isConnected) {
      logger.warn('Not connected, frequency will be set on connect');
      this.emitStateChanged();
      return;
    }

    await this.tuneToFrequency(hz);
  }

  /**
   * Start receiving audio from the OpenWebRX client
   */
  startReceiving(): void {
    if (this.isReceiving) {
      logger.warn('Already receiving audio');
      return;
    }

    logger.info('Starting audio reception');
    this.lastActivityAt = Date.now();
    this.client.on('audio', this.boundHandleAudio);
    this.client.startDsp();
    this.isReceiving = true;
    this.startWatchdog();

    // The OpenWebRXClient library has internal logic: when pendingProfileSwitch
    // is true and dspStarted becomes true, the next config message from the
    // server triggers an auto-restart that resets the ADPCM decoder and
    // overrides modulation/frequency with profile defaults.
    // Re-apply our settings after a delay to recover from this.
    if (this.targetFrequency > 0 || this.digitalDetailSpectrumMode) {
      if (this.reapplyTuningTimer) {
        clearTimeout(this.reapplyTuningTimer);
      }
      this.reapplyTuningTimer = setTimeout(() => {
        this.reapplyTuningTimer = null;
        if (!this.isReceiving || !this._isConnected) {
          return;
        }
        const inCooldown = this.cooldownUntilMs !== null && Date.now() < this.cooldownUntilMs;
        if (inCooldown) {
          return;
        }
        if (this.targetFrequency > 0 && !this.pendingProfileSelect && this.frequencyCovered !== false) {
          logger.debug('Re-applying DSP settings after startDsp', { frequency: this.targetFrequency });
          this.applyTuning(this.targetFrequency);
        } else if (this.digitalDetailSpectrumMode) {
          logger.debug('Re-applying digital detail spectrum after startDsp', {
            mode: this.digitalDetailSpectrumMode,
            offsetHz: this.digitalDetailSpectrumOffsetHz,
          });
          this.client.enableDigitalDetailSpectrum({
            mode: this.digitalDetailSpectrumMode,
            offsetHz: this.digitalDetailSpectrumOffsetHz,
          });
        }
      }, 1000);
    }

    logger.info('Audio reception started');
  }

  /**
   * Stop receiving audio
   */
  stopReceiving(): void {
    this.stopWatchdog();
    if (this.reapplyTuningTimer) {
      clearTimeout(this.reapplyTuningTimer);
      this.reapplyTuningTimer = null;
    }

    if (!this.isReceiving) return;

    logger.info('Stopping audio reception');
    this.client.off('audio', this.boundHandleAudio);
    this.isReceiving = false;
    logger.info('Audio reception stopped');
  }

  /**
   * Get connection status
   */
  isConnected(): boolean {
    return this._isConnected && this.client.isConnected();
  }

  /**
   * Get the sample rate (always 12kHz)
   */
  getSampleRate(): number {
    return INTERNAL_SAMPLE_RATE;
  }

  /**
   * Get the OpenWebRX client profiles
   */
  getProfiles(): Profile[] {
    return this.client.getProfiles();
  }

  /**
   * Get current server config
   */
  getServerConfig(): ServerConfig | null {
    return this.currentConfig;
  }

  getLatestSpectrumFrame(): OpenWebRXSpectrumFrame | null {
    return this.latestSpectrumFrame;
  }

  getLatestMainSpectrumFrame(): OpenWebRXSpectrumFrame | null {
    return this.latestMainSpectrumFrame;
  }

  getLatestSecondarySpectrumFrame(): OpenWebRXSpectrumFrame | null {
    return this.latestSecondarySpectrumFrame;
  }

  enableDigitalDetailSpectrum(mode: 'ft8' | 'ft4', offsetHz = 1500): void {
    this.digitalDetailSpectrumMode = mode;
    this.digitalDetailSpectrumOffsetHz = offsetHz;

    if (this._isConnected) {
      this.client.enableDigitalDetailSpectrum({ mode, offsetHz });
    }

    if (this.latestSecondarySpectrumFrame) {
      this.latestSpectrumFrame = this.latestSecondarySpectrumFrame;
      this.emit('spectrumFrame', this.latestSecondarySpectrumFrame);
    }
    this.emitStateChanged();
  }

  disableDigitalDetailSpectrum(): void {
    this.digitalDetailSpectrumMode = null;

    if (this._isConnected) {
      this.client.disableDigitalDetailSpectrum();
    }

    if (this.latestMainSpectrumFrame) {
      this.latestSpectrumFrame = this.latestMainSpectrumFrame;
      this.emit('spectrumFrame', this.latestMainSpectrumFrame);
    }
    this.emitStateChanged();
  }

  isDigitalDetailSpectrumEnabled(): boolean {
    return this.digitalDetailSpectrumMode !== null;
  }

  getDigitalDetailSpectrumConfig(): { mode: 'ft8' | 'ft4'; offsetHz: number } | null {
    if (!this.digitalDetailSpectrumMode) {
      return null;
    }
    return {
      mode: this.digitalDetailSpectrumMode,
      offsetHz: this.digitalDetailSpectrumOffsetHz,
    };
  }

  /**
   * Check if receiving audio
   */
  isReceivingAudio(): boolean {
    return this.isReceiving;
  }

  /**
   * Get current client count on the OpenWebRX server
   */
  getClientCount(): number {
    return this.clientCount;
  }

  /**
   * Return the fatal startup/backoff error recorded during the latest session, if any.
   */
  getLastFatalError(): RadioError | null {
    return this.lastFatalError;
  }

  /**
   * Build the authoritative runtime status snapshot for this adapter.
   */
  getRuntimeSnapshot(): AudioSidecarOpenWebRXStatus {
    const connected = this._isConnected && this.client.isConnected();
    let phase: AudioSidecarOpenWebRXPhase;
    if (this.banned) {
      phase = 'banned';
    } else if (!this._isConnected) {
      phase = 'idle';
    } else if (this.cooldownUntilMs !== null && this.cooldownUntilMs > Date.now()) {
      phase = 'cooldown';
    } else if (this.pendingProfileSelect || this.frequencyCovered === false) {
      phase = 'waiting-profile';
    } else {
      phase = 'connected';
    }

    return {
      stationId: this.stationConfig.id,
      stationName: this.stationConfig.name,
      stationUrl: this.stationConfig.url,
      phase,
      connected,
      serverVersion: this.serverVersion,
      currentProfileId: this.currentProfileId,
      currentProfileName: this.currentProfileName,
      centerFreq: this.currentConfig?.center_freq ?? null,
      sampleRate: this.currentConfig?.samp_rate ?? null,
      targetFrequency: this.targetFrequency > 0 ? this.targetFrequency : null,
      frequencyCovered: this.frequencyCovered,
      clientCount: this.clientCount,
      cooldownUntilMs: this.cooldownUntilMs,
      detailSpectrumActive: this.digitalDetailSpectrumMode !== null,
      pendingProfileSelect: this.pendingProfileSelect,
    };
  }

  // ===== Private methods =====

  private attachClientListeners(): void {
    if (this.clientListenersAttached) return;
    this.client.off('error', this.boundNoopClientError);
    this.client.on('config', this.boundHandleConfig);
    this.client.on('fft', this.boundHandleSpectrum);
    this.client.on('secondaryFft', this.boundHandleSecondarySpectrum);
    this.client.on('error', this.boundHandleError);
    this.client.on('disconnected', this.boundHandleDisconnected);
    this.client.on('backoff', this.boundHandleBackoff);
    this.client.on('clients', this.boundHandleClientCount);
    this.clientListenersAttached = true;
  }

  private detachClientListeners(): void {
    if (!this.clientListenersAttached) return;
    this.client.off('audio', this.boundHandleAudio);
    this.client.off('config', this.boundHandleConfig);
    this.client.off('fft', this.boundHandleSpectrum);
    this.client.off('secondaryFft', this.boundHandleSecondarySpectrum);
    this.client.off('error', this.boundHandleError);
    this.client.off('disconnected', this.boundHandleDisconnected);
    this.client.off('backoff', this.boundHandleBackoff);
    this.client.off('clients', this.boundHandleClientCount);
    this.clientListenersAttached = false;
  }

  /**
   * Detach operational listeners and close the underlying Node EventEmitter client
   * while keeping a safe no-op 'error' listener attached so async ws close errors
   * emitted on process.nextTick cannot crash the server process.
   */
  private safeDisconnectClient(): void {
    this.detachClientListeners();
    this.client.off('error', this.boundNoopClientError);
    this.client.on('error', this.boundNoopClientError);
    try {
      this.client.disconnect();
    } catch {
      // ignore disconnect errors during teardown
    }
  }

  private async waitForProfilesOrAbort(timeoutMs: number): Promise<Profile[]> {
    let onAbortError: ((err: Error) => void) | null = null;
    let onAbortDisconnect: ((code: number, reason: string) => void) | null = null;

    const abortPromise = new Promise<never>((_, reject) => {
      onAbortError = () => {
        if (this.lastFatalError) {
          reject(this.lastFatalError);
        }
      };
      onAbortDisconnect = (_code: number, reason: string) => {
        reject(this.lastFatalError ?? new RadioError({
          code: RadioErrorCode.CONNECTION_LOST,
          message: reason || 'OpenWebRX disconnected while waiting for profiles',
          userMessage: 'OpenWebRX disconnected while connecting',
          context: { openwebrxClassification: 'network-disconnected' },
        }));
      };
      this.on('error', onAbortError);
      this.once('disconnected', onAbortDisconnect);
    });

    try {
      return await Promise.race([
        this.client.waitForProfiles(timeoutMs),
        abortPromise,
      ]);
    } finally {
      if (onAbortError) {
        this.off('error', onAbortError);
      }
      if (onAbortDisconnect) {
        this.off('disconnected', onAbortDisconnect);
      }
    }
  }

  private clearTimers(): void {
    this.stopWatchdog();
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.reapplyTuningTimer) {
      clearTimeout(this.reapplyTuningTimer);
      this.reapplyTuningTimer = null;
    }
    if (this.reclaimTimer) {
      clearTimeout(this.reclaimTimer);
      this.reclaimTimer = null;
    }
    if (this.reclaimRetuneTimer) {
      clearTimeout(this.reclaimRetuneTimer);
      this.reclaimRetuneTimer = null;
    }
  }

  private startWatchdog(): void {
    this.stopWatchdog();
    if (this.stallTimeoutMs <= 0 || this.watchdogIntervalMs <= 0) {
      return;
    }
    this.watchdogTimer = setInterval(() => {
      this.checkReceiveLiveness();
    }, this.watchdogIntervalMs);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private checkReceiveLiveness(): void {
    if (!this._isConnected || !this.isReceiving) {
      this.stopWatchdog();
      return;
    }
    if (this.cooldownUntilMs !== null && Date.now() < this.cooldownUntilMs) {
      this.lastActivityAt = Date.now();
      return;
    }
    if (this.pendingProfileSelect) {
      this.lastActivityAt = Date.now();
      return;
    }
    const silentMs = Date.now() - this.lastActivityAt;
    if (silentMs < this.stallTimeoutMs) {
      return;
    }

    logger.warn('OpenWebRX stream stalled without audio or spectrum frames', {
      station: this.stationConfig.name,
      silentMs,
    });

    this._isConnected = false;
    this.isReceiving = false;
    this.clearTimers();
    this.safeDisconnectClient();

    const stallError = new RadioError({
      code: RadioErrorCode.CONNECTION_LOST,
      message: 'OpenWebRX stream stalled (no audio or spectrum frames received)',
      userMessage: 'OpenWebRX stream stalled',
      context: { openwebrxClassification: 'stream-stalled', silentMs },
    });

    this.emitStateChanged();
    this.emit('error', stallError);
    this.emit('disconnected', 4000, 'stream stalled');
  }

  private emitStateChanged(): void {
    this.emit('stateChanged', this.getRuntimeSnapshot());
  }

  private emitProfileChangedIfNeeded(profileId: string): void {
    if (this.lastEmittedProfileId === profileId) {
      return;
    }
    this.lastEmittedProfileId = profileId;
    this.emit('profileChanged', profileId);
  }

  /**
   * Tune to the specified frequency, switching profile if needed.
   *
   * Strategy:
   * 1. Current profile covers -> tune directly (instant).
   * 2. Cached profile covers -> switch via ProfileService + tune.
   * 3. No match -> emit profileSelectRequired for manual admin selection.
   */
  private async tuneToFrequency(hz: number): Promise<void> {
    const svc = OpenWebRXProfileService.getInstance();

    // 1. Current profile covers -> tune directly
    if (this.currentConfig) {
      const cc = this.currentConfig.center_freq ?? 0;
      const sr = this.currentConfig.samp_rate ?? 0;
      if (svc.isFrequencyCovered(hz, cc, sr)) {
        this.frequencyCovered = true;
        this.pendingProfileSelect = false;
        this.cooldownUntilMs = null;
        this.applyTuning(hz);
        this.emitStateChanged();
        logger.info('Tuned within current profile', { frequency: hz, centerFreq: cc });
        return;
      }
    }

    // 2. Cached profile covers the frequency
    const cachedId = svc.findCoveringProfileFromCache(this.stationConfig.url, hz);
    if (cachedId && cachedId !== this.currentProfileId) {
      logger.info('Found covering profile in cache', { profileId: cachedId, frequency: hz });
      this.currentProfileId = cachedId;
      this.currentProfileName = this.client.getProfiles().find((p) => p.id === cachedId)?.name ?? cachedId;
      this.profileReclaimRetries = 0;
      this.pendingProfileSelect = false;
      let activeCooldownToken: number | null = null;
      try {
        await svc.switchProfile(this.client, this.stationConfig.url, cachedId, {
          onCooldownWait: (waitMs) => {
            activeCooldownToken = ++this.cooldownToken;
            this.cooldownUntilMs = Date.now() + waitMs;
            this.lastActivityAt = Date.now();
            this.emitStateChanged();
            this.emit('cooldownWait', { waitMs, profileId: cachedId });
          },
        });
      } finally {
        if (activeCooldownToken !== null && this.cooldownToken === activeCooldownToken) {
          this.cooldownUntilMs = null;
        }
        this.lastActivityAt = Date.now();
        this.emitStateChanged();
      }
      this.currentConfig = this.client.getConfig();
      if (this.currentConfig?.center_freq && this.currentConfig?.samp_rate) {
        this.frequencyCovered = svc.isFrequencyCovered(
          hz,
          this.currentConfig.center_freq,
          this.currentConfig.samp_rate,
        );
      }
      this.applyTuning(hz);
      this.emitProfileChangedIfNeeded(cachedId);
      this.emitStateChanged();
      return;
    }

    // 3. No match -> request manual profile selection from admin
    logger.warn('No profile covers target frequency, requesting manual selection', { frequency: hz });
    this.frequencyCovered = false;
    this.pendingProfileSelect = true;
    this.emitStateChanged();
    this.emit('profileSelectRequired', {
      requestId: `psr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      targetFrequency: hz,
      profiles: this.client.getProfiles().map(p => ({ id: p.id, name: p.name })),
      currentProfileId: this.currentProfileId,
    });
  }

  /**
   * Apply frequency, modulation, and bandpass settings.
   */
  private applyTuning(hz: number): void {
    this.client.setFrequency(hz);
    this.client.setModulation('usb');
    this.client.setBandpass(0, 3000);
    if (this.digitalDetailSpectrumMode) {
      this.client.enableDigitalDetailSpectrum({
        mode: this.digitalDetailSpectrumMode,
        offsetHz: this.digitalDetailSpectrumOffsetHz,
      });
    }
  }

  /**
   * Verify that a profile covers the target frequency, switch to it, and apply tuning.
   * Used for user-initiated manual profile selection (bypasses cooldown).
   */
  async verifyAndApplyProfile(profileId: string, targetFrequency: number): Promise<{
    success: boolean;
    centerFreq?: number;
    sampRate?: number;
    error?: string;
  }> {
    // Update currentProfileId BEFORE switching so handleConfigChange
    // doesn't treat this as an external hijack and attempt to reclaim.
    this.currentProfileId = profileId;
    this.currentProfileName = this.client.getProfiles().find((p) => p.id === profileId)?.name ?? profileId;
    this.profileReclaimRetries = 0;
    this.cooldownUntilMs = null;

    const svc = OpenWebRXProfileService.getInstance();
    const config = await svc.switchProfile(
      this.client, this.stationConfig.url, profileId, { bypassCooldown: true }
    );
    this.currentConfig = this.client.getConfig();

    if (svc.isFrequencyCovered(targetFrequency, config.centerFreq, config.sampRate)) {
      this.frequencyCovered = true;
      this.pendingProfileSelect = false;
      this.lastActivityAt = Date.now();
      this.applyTuning(targetFrequency);
      this.emitProfileChangedIfNeeded(profileId);
      this.emitStateChanged();
      logger.info('Manual profile verified and applied', { profileId, targetFrequency });
      return { success: true, ...config };
    }
    this.frequencyCovered = false;
    this.emitStateChanged();
    logger.warn('Manual profile does not cover target', { profileId, targetFrequency, ...config });
    return { success: false, ...config, error: 'frequency_not_covered' };
  }

  /**
   * Handle audio frame from OpenWebRX (Int16Array at 12kHz)
   */
  private handleAudioFrame(pcm16: Int16Array): void {
    this.lastActivityAt = Date.now();
    try {
      const samples = new Float32Array(pcm16.length);
      for (let i = 0; i < pcm16.length; i++) {
        samples[i] = pcm16[i] / 32768.0;
      }

      this.emit('audioData', samples);
    } catch (error) {
      logger.error('Failed to process audio frame', error);
      this.emit('error', error as Error);
    }
  }

  /**
   * Handle config change from server (detect profile hijacking)
   */
  private handleConfigChange(config: ServerConfig): void {
    this.lastActivityAt = Date.now();
    this.currentConfig = config;

    const serverProfileId = config.sdr_id && config.profile_id
      ? `${config.sdr_id}|${config.profile_id}`
      : null;

    const svc = OpenWebRXProfileService.getInstance();

    // Update global cache
    if (serverProfileId && config.center_freq && config.samp_rate) {
      const profileName = this.client.getProfiles().find(p => p.id === serverProfileId)?.name ?? serverProfileId;
      svc.cacheConfig(
        this.stationConfig.url, serverProfileId, profileName,
        config.center_freq, config.samp_rate
      );
    }

    if (this.targetFrequency > 0 && config.center_freq && config.samp_rate) {
      this.frequencyCovered = svc.isFrequencyCovered(
        this.targetFrequency,
        config.center_freq,
        config.samp_rate,
      );
      if (this.frequencyCovered) {
        this.pendingProfileSelect = false;
      }
    }

    // Detect profile hijacking (another user switched the profile)
    if (this.currentProfileId && serverProfileId && serverProfileId !== this.currentProfileId) {
      logger.warn('Profile was switched externally', {
        expected: this.currentProfileId,
        actual: serverProfileId,
      });

      if (this.profileReclaimRetries < PROFILE_RECLAIM_MAX_RETRIES) {
        this.profileReclaimRetries++;
        logger.info('Attempting to reclaim profile', {
          attempt: this.profileReclaimRetries,
          maxRetries: PROFILE_RECLAIM_MAX_RETRIES,
        });

        if (this.reclaimTimer) {
          clearTimeout(this.reclaimTimer);
        }
        this.reclaimTimer = setTimeout(() => {
          this.reclaimTimer = null;
          if (this._isConnected && this.currentProfileId) {
            const reclaimProfileId = this.currentProfileId;
            let activeCooldownToken: number | null = null;
            svc.switchProfile(
              this.client, this.stationConfig.url, reclaimProfileId, {
                onCooldownWait: (waitMs) => {
                  activeCooldownToken = ++this.cooldownToken;
                  this.cooldownUntilMs = Date.now() + waitMs;
                  this.lastActivityAt = Date.now();
                  this.emitStateChanged();
                  this.emit('cooldownWait', { waitMs, profileId: reclaimProfileId });
                },
              }
            ).then(() => {
              if (!this._isConnected || this.targetFrequency <= 0) {
                return;
              }
              if (this.reclaimRetuneTimer) {
                clearTimeout(this.reclaimRetuneTimer);
              }
              this.reclaimRetuneTimer = setTimeout(() => {
                this.reclaimRetuneTimer = null;
                if (this._isConnected && this.targetFrequency > 0) {
                  this.applyTuning(this.targetFrequency);
                }
              }, 1000);
            }).catch(err => {
              if (err?.name === 'ProfileSwitchCancelledError') {
                logger.debug('Profile reclaim cancelled by newer request');
              } else {
                logger.error('Failed to reclaim profile', err);
              }
            }).finally(() => {
              if (activeCooldownToken !== null && this.cooldownToken === activeCooldownToken) {
                this.cooldownUntilMs = null;
              }
              this.lastActivityAt = Date.now();
              this.emitStateChanged();
            });
          }
        }, 2000);
      } else {
        logger.error('Profile reclaim retries exhausted', {
          station: this.stationConfig.name,
          profileId: this.currentProfileId,
        });
        this.emit('error', new Error(
          `SDR profile was switched by another user and could not be reclaimed after ${PROFILE_RECLAIM_MAX_RETRIES} attempts`
        ));
      }
    } else if (serverProfileId) {
      const profileName = this.client.getProfiles().find(p => p.id === serverProfileId)?.name ?? serverProfileId;
      this.currentProfileId = serverProfileId;
      this.currentProfileName = profileName;
      this.profileReclaimRetries = 0;
      this.emitProfileChangedIfNeeded(serverProfileId);
    }

    this.emitStateChanged();
    logger.debug('Config updated', {
      centerFreq: config.center_freq,
      sampRate: config.samp_rate,
      profileId: serverProfileId,
    });
  }

  private handleSpectrumFrame(frame: OpenWebRXSpectrumFrame): void {
    this.lastActivityAt = Date.now();
    this.latestMainSpectrumFrame = frame;
    if (!this.digitalDetailSpectrumMode) {
      this.latestSpectrumFrame = frame;
      this.emit('spectrumFrame', frame);
    }
  }

  private handleSecondarySpectrumFrame(frame: OpenWebRXSpectrumFrame): void {
    this.lastActivityAt = Date.now();
    this.latestSecondarySpectrumFrame = frame;
    if (this.digitalDetailSpectrumMode) {
      this.latestSpectrumFrame = frame;
      this.emit('spectrumFrame', frame);
    }
  }

  /**
   * Handle error from OpenWebRX client
   */
  private handleError(err: Error): void {
    logger.error('OpenWebRX client error', err);
    this.emit('error', err);
  }

  /**
   * Handle disconnection from OpenWebRX server
   */
  private handleDisconnected(code: number, reason: string): void {
    logger.warn('Disconnected from OpenWebRX server', { code, reason });
    this._isConnected = false;
    this.isReceiving = false;
    this.clearTimers();
    this.emitStateChanged();
    this.emit('disconnected', code, reason);
  }

  /**
   * Handle client count change from OpenWebRX server
   */
  private handleClientCount(count: number): void {
    this.clientCount = count;
    logger.debug('OpenWebRX client count changed', { count });
    this.emit('clientCountChanged', count);
    this.emitStateChanged();
  }

  /**
   * Handle backoff signal from server (bot detection / too many clients)
   */
  private handleBackoff(reason: string): void {
    logger.error('Server requested backoff', { reason, station: this.stationConfig.name });
    this._isConnected = false;
    this.isReceiving = false;
    this.clearTimers();
    this.safeDisconnectClient();

    const isBan = reason.toLowerCase().includes('ban');
    this.banned = isBan;

    const error = isBan
      ? new RadioError({
          code: RadioErrorCode.AUTH_FAILED,
          message: `OpenWebRX server banned this IP: ${reason}`,
          userMessage: `OpenWebRX server banned this IP (${reason}). Rapid profile switching can trigger a 12-hour IP ban.`,
          context: { openwebrxClassification: 'ip-banned', unrecoverable: true, reason },
        })
      : new RadioError({
          code: RadioErrorCode.CONNECTION_FAILED,
          message: `OpenWebRX server rejected connection: ${reason}`,
          userMessage: `OpenWebRX server rejected connection: ${reason}`,
          context: { openwebrxClassification: 'server-backoff', reason },
        });

    this.lastFatalError = error;
    this.emitStateChanged();
    this.emit('error', error);
    this.emit('disconnected', 4001, reason);
  }
}
