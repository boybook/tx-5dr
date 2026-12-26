import { EventEmitter } from 'eventemitter3';
import {
  AudioSidecarStatus,
  type AudioDeviceSettings,
  type AudioSidecarClassification,
  type AudioSidecarOpenWebRXPhase,
  type AudioSidecarOpenWebRXStatus,
  type DigitalRadioEngineEvents,
  type OpenWebRXStationConfig,
} from '@tx5dr/contracts';
import { ConfigManager } from '../config/config-manager.js';
import { RadioError, RadioErrorCode } from '../utils/errors/RadioError.js';
import { createLogger } from '../utils/logger.js';
import { OpenWebRXAudioAdapter } from './OpenWebRXAudioAdapter.js';

const logger = createLogger('OpenWebRXRuntimeController');

const OPENWEBRX_DEVICE_ID_PREFIX = 'openwebrx-';
const OPENWEBRX_DEVICE_NAME_PREFIX = '[SDR]';
const OPENWEBRX_DETAIL_OFFSET_HZ = 1500;

export interface OpenWebRXStationResolution {
  configured: boolean;
  station: OpenWebRXStationConfig | null;
  requestedStationId: string | null;
  requestedLabel: string | null;
}

export function isOpenWebRXAudioInputConfig(
  audioConfig: Pick<AudioDeviceSettings, 'inputDeviceId' | 'inputDeviceName'> | null | undefined,
): boolean {
  return Boolean(
    audioConfig?.inputDeviceId?.startsWith(OPENWEBRX_DEVICE_ID_PREFIX)
    || audioConfig?.inputDeviceName?.startsWith(OPENWEBRX_DEVICE_NAME_PREFIX),
  );
}

export function resolveConfiguredOpenWebRXStation(
  audioConfig: Pick<AudioDeviceSettings, 'inputDeviceId' | 'inputDeviceName'> | null | undefined,
  stations: OpenWebRXStationConfig[],
): OpenWebRXStationResolution {
  if (!isOpenWebRXAudioInputConfig(audioConfig)) {
    return {
      configured: false,
      station: null,
      requestedStationId: null,
      requestedLabel: null,
    };
  }

  const requestedStationId = audioConfig?.inputDeviceId?.startsWith(OPENWEBRX_DEVICE_ID_PREFIX)
    ? audioConfig.inputDeviceId.slice(OPENWEBRX_DEVICE_ID_PREFIX.length)
    : null;
  const requestedLabel = audioConfig?.inputDeviceName ?? audioConfig?.inputDeviceId ?? null;

  let station: OpenWebRXStationConfig | undefined;
  if (requestedStationId) {
    station = stations.find((candidate) => candidate.id === requestedStationId);
  }

  if (!station && audioConfig?.inputDeviceName?.startsWith(OPENWEBRX_DEVICE_NAME_PREFIX)) {
    const stationName = audioConfig.inputDeviceName.replace(/^\[SDR\]\s*/, '');
    station = stations.find((candidate) => candidate.name === stationName);
  }

  return {
    configured: true,
    station: station ?? null,
    requestedStationId,
    requestedLabel,
  };
}

export interface OpenWebRXRuntimeControllerEvents {
  stateChanged: () => void;
}

export interface OpenWebRXRuntimeControllerDeps {
  engineEmitter: EventEmitter<DigitalRadioEngineEvents>;
  getCurrentModeName?: () => string | null;
  createAdapter?: (station: OpenWebRXStationConfig) => OpenWebRXAudioAdapter;
}

/**
 * Owns the engine's active OpenWebRX adapter session and sticky session intent
 * (target frequency and per-session detail spectrum override) across reconnects.
 * AudioStreamManager acquires and releases sessions here so AudioSidecarController
 * acts as the single lifecycle and retry owner for OpenWebRX input.
 */
export class OpenWebRXRuntimeController extends EventEmitter<OpenWebRXRuntimeControllerEvents> {
  private readonly engineEmitter: EventEmitter<DigitalRadioEngineEvents>;
  private readonly getCurrentModeName: () => string | null;
  private readonly createAdapter: (station: OpenWebRXStationConfig) => OpenWebRXAudioAdapter;

  private adapter: OpenWebRXAudioAdapter | null = null;
  private activeStation: OpenWebRXStationConfig | null = null;
  private lastAcquiredStationId: string | null = null;
  private generation = 0;
  private adapterCleanup: (() => void) | null = null;
  private lastTargetFrequency: number | null = null;
  /**
   * Per-session user override for digital detail (DET) spectrum mode:
   * - null: follow mode default (DET in FT8/FT4, FULL otherwise)
   * - false: user explicitly switched to FULL for this session
   * - true: user explicitly enabled DET for this session
   */
  private userDetailSpectrumOverride: boolean | null = null;
  private readonly engineFrequencyObserver = (data: { frequency?: number }) => {
    if (typeof data?.frequency !== 'number' || !Number.isFinite(data.frequency)) {
      return;
    }
    this.lastTargetFrequency = data.frequency;
    if (this.adapter && this.adapter.isConnected()) {
      this.adapter.setTargetFrequency(data.frequency).catch((err) => {
        if ((err as Error)?.name === 'ProfileSwitchCancelledError') {
          logger.debug('OpenWebRX profile switch cancelled by newer request');
        } else {
          logger.error('Failed to sync OpenWebRX frequency', err);
        }
      });
    }
  };
  private readonly engineModeObserver = (mode?: { name?: string }) => {
    if (!this.adapter || !this.adapter.isConnected()) {
      return;
    }
    const desired = this.resolveDesiredDetailSpectrum(mode?.name ?? this.getCurrentModeName());
    if (desired) {
      const currentDetail = typeof this.adapter.getDigitalDetailSpectrumConfig === 'function'
        ? this.adapter.getDigitalDetailSpectrumConfig()
        : null;
      if (!currentDetail || currentDetail.mode !== desired.mode || currentDetail.offsetHz !== desired.offsetHz) {
        if (typeof this.adapter.enableDigitalDetailSpectrum === 'function') {
          this.adapter.enableDigitalDetailSpectrum(desired.mode, desired.offsetHz);
        }
      }
    } else if (
      typeof this.adapter.isDigitalDetailSpectrumEnabled === 'function'
      && this.adapter.isDigitalDetailSpectrumEnabled()
      && typeof this.adapter.disableDigitalDetailSpectrum === 'function'
    ) {
      this.adapter.disableDigitalDetailSpectrum();
    }
  };

  private readonly engineProfileObserver = () => {
    this.clearStickyIntent();
  };

  constructor(deps: OpenWebRXRuntimeControllerDeps) {
    super();
    this.engineEmitter = deps.engineEmitter;
    this.getCurrentModeName = deps.getCurrentModeName ?? (() => null);
    this.createAdapter = deps.createAdapter ?? ((station) => new OpenWebRXAudioAdapter(station));
    // Track frequency and mode changes continuously so reconnects tune to the latest
    // operating state even if a change arrived while disconnected/retrying.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.engineEmitter.on('frequencyChanged', this.engineFrequencyObserver as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.engineEmitter.on('modeChanged', this.engineModeObserver as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.engineEmitter.on('profileChanged', this.engineProfileObserver as any);
  }

  getAdapter(): OpenWebRXAudioAdapter | null {
    return this.adapter;
  }

  getActiveStation(): OpenWebRXStationConfig | null {
    return this.activeStation;
  }

  isConnected(): boolean {
    return Boolean(this.adapter?.isConnected());
  }

  /**
   * Toggle digital detail (DET) spectrum mode for the active OpenWebRX session
   * and record the explicit user override so transient reconnects preserve it.
   */
  toggleDetailSpectrum(modeName = this.getCurrentModeName()): boolean {
    if (!this.adapter?.isConnected()) {
      return false;
    }

    if (this.adapter.isDigitalDetailSpectrumEnabled()) {
      this.userDetailSpectrumOverride = false;
      this.adapter.disableDigitalDetailSpectrum();
      return false;
    }

    if (modeName === 'FT8' || modeName === 'FT4') {
      this.userDetailSpectrumOverride = true;
      this.adapter.enableDigitalDetailSpectrum(
        modeName === 'FT4' ? 'ft4' : 'ft8',
        OPENWEBRX_DETAIL_OFFSET_HZ,
      );
      return true;
    }

    return false;
  }

  isDesiredDetailSpectrumActive(): boolean {
    return this.resolveDesiredDetailSpectrum() !== null;
  }

  /**
   * Reset sticky session intent on explicit engine stop/destroy so the next
   * session starts fresh. Not called during transient runtime-loss reconnects.
   */
  clearStickyIntent(): void {
    this.lastTargetFrequency = null;
    this.userDetailSpectrumOverride = null;
    this.lastAcquiredStationId = null;
  }

  /**
   * Tear down the controller and detach engine-level listeners.
   */
  dispose(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.engineEmitter.off('frequencyChanged', this.engineFrequencyObserver as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.engineEmitter.off('modeChanged', this.engineModeObserver as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.engineEmitter.off('profileChanged', this.engineProfileObserver as any);
    this.clearStickyIntent();
    this.releaseInput('dispose');
    this.removeAllListeners();
  }

  private resolveDesiredDetailSpectrum(
    modeName = this.getCurrentModeName(),
  ): { mode: 'ft8' | 'ft4'; offsetHz: number } | null {
    if (modeName !== 'FT8' && modeName !== 'FT4') {
      return null;
    }
    if (this.userDetailSpectrumOverride === false) {
      return null;
    }
    return {
      mode: modeName === 'FT4' ? 'ft4' : 'ft8',
      offsetHz: OPENWEBRX_DETAIL_OFFSET_HZ,
    };
  }

  getStatusSnapshot(
    audioConfig: AudioDeviceSettings,
    sidecarContext: {
      sidecarStatus: AudioSidecarStatus;
      classification?: AudioSidecarClassification;
    },
  ): AudioSidecarOpenWebRXStatus | null {
    const configManager = ConfigManager.getInstance();
    const stations = typeof configManager.getOpenWebRXStations === 'function'
      ? configManager.getOpenWebRXStations()
      : [];
    const resolution = resolveConfiguredOpenWebRXStation(audioConfig, stations);
    if (!resolution.configured) {
      return null;
    }

    if (this.adapter) {
      const snapshot = this.adapter.getRuntimeSnapshot();
      let phase: AudioSidecarOpenWebRXPhase = snapshot.phase;
      if (sidecarContext.classification === 'ip-banned') {
        phase = 'banned';
      } else if (sidecarContext.sidecarStatus === AudioSidecarStatus.RETRYING) {
        phase = 'reconnecting';
      } else if (sidecarContext.sidecarStatus === AudioSidecarStatus.CONNECTING && !snapshot.connected) {
        phase = 'connecting';
      }
      return {
        ...snapshot,
        phase,
      };
    }

    let phase: AudioSidecarOpenWebRXPhase;
    if (sidecarContext.classification === 'ip-banned') {
      phase = 'banned';
    } else if (sidecarContext.sidecarStatus === AudioSidecarStatus.DISABLED) {
      phase = 'error';
    } else if (sidecarContext.sidecarStatus === AudioSidecarStatus.RETRYING) {
      phase = 'reconnecting';
    } else if (sidecarContext.sidecarStatus === AudioSidecarStatus.CONNECTING) {
      phase = 'connecting';
    } else {
      phase = 'idle';
    }

    return {
      stationId: resolution.station?.id ?? resolution.requestedStationId,
      stationName: resolution.station?.name ?? resolution.requestedLabel,
      stationUrl: resolution.station?.url ?? null,
      phase,
      connected: false,
      serverVersion: null,
      currentProfileId: null,
      currentProfileName: null,
      centerFreq: null,
      sampleRate: null,
      targetFrequency: this.lastTargetFrequency,
      frequencyCovered: null,
      clientCount: 0,
      cooldownUntilMs: null,
      detailSpectrumActive: false,
      pendingProfileSelect: false,
    };
  }

  async acquireInput(audioConfig: AudioDeviceSettings): Promise<OpenWebRXAudioAdapter> {
    this.releaseInput('reacquire');

    const configManager = ConfigManager.getInstance();
    const resolution = resolveConfiguredOpenWebRXStation(
      audioConfig,
      configManager.getOpenWebRXStations(),
    );
    if (!resolution.station) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_CONFIG,
        message: `OpenWebRX station not found for configured audio input: ${resolution.requestedLabel ?? 'unknown'}`,
        userMessage: `OpenWebRX station not found (${resolution.requestedLabel ?? 'unknown'}). Check OpenWebRX settings and profile audio input.`,
        context: { openwebrxClassification: 'station-missing' },
      });
    }

    if (this.lastAcquiredStationId !== null && this.lastAcquiredStationId !== resolution.station.id) {
      this.clearStickyIntent();
    }
    this.lastAcquiredStationId = resolution.station.id;

    const gen = ++this.generation;
    const adapter = this.createAdapter(resolution.station);
    let startupFatalError: RadioError | null = null;

    const onProfileSelectRequired = (data: {
      requestId: string;
      targetFrequency: number;
      profiles: Array<{ id: string; name: string }>;
      currentProfileId: string | null;
    }) => {
      if (gen !== this.generation) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.engineEmitter.emit('openwebrxProfileSelectRequest' as any, data);
    };

    const onDisconnected = () => {
      if (gen !== this.generation) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: false });
      this.emit('stateChanged');
    };

    const onProfileChanged = (profileId: string) => {
      if (gen !== this.generation) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.engineEmitter.emit('openwebrxProfileChanged' as any, { profileId });
      this.emit('stateChanged');
    };

    const onClientCountChanged = (count: number) => {
      if (gen !== this.generation) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.engineEmitter.emit('openwebrxClientCount' as any, { count });
      this.emit('stateChanged');
    };

    const onCooldownWait = (data: { waitMs: number; profileId: string }) => {
      if (gen !== this.generation) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.engineEmitter.emit('openwebrxCooldownNotice' as any, data);
      this.emit('stateChanged');
    };

    const onStateChanged = () => {
      if (gen !== this.generation) return;
      this.emit('stateChanged');
    };

    const onError = (err: Error) => {
      if (gen !== this.generation) return;
      if (
        err instanceof RadioError
        && (err.context?.openwebrxClassification || err.context?.unrecoverable === true)
      ) {
        startupFatalError = err;
      }
      // Errors are authoritatively projected through AudioSidecarStatusPayload
      // rather than spamming duplicate radioError toasts during reconnects.
      logger.warn('OpenWebRX adapter error', { message: err.message });
      this.emit('stateChanged');
    };

    // Register all listeners before connect() and initial tuning so startup
    // events (e.g. profileSelectRequired or cooldownWait) are never dropped.
    adapter.on('profileSelectRequired', onProfileSelectRequired);
    adapter.on('disconnected', onDisconnected);
    adapter.on('profileChanged', onProfileChanged);
    adapter.on('clientCountChanged', onClientCountChanged);
    adapter.on('cooldownWait', onCooldownWait);
    adapter.on('stateChanged', onStateChanged);
    adapter.on('error', onError);

    this.adapterCleanup = () => {
      adapter.off('profileSelectRequired', onProfileSelectRequired);
      adapter.off('disconnected', onDisconnected);
      adapter.off('profileChanged', onProfileChanged);
      adapter.off('clientCountChanged', onClientCountChanged);
      adapter.off('cooldownWait', onCooldownWait);
      adapter.off('stateChanged', onStateChanged);
      adapter.off('error', onError);
    };

    this.adapter = adapter;
    this.activeStation = resolution.station;

    try {
      await adapter.connect();
      if (gen !== this.generation) {
        adapter.disconnect();
        throw new RadioError({
          code: RadioErrorCode.OPERATION_CANCELLED,
          message: 'OpenWebRX connection cancelled',
        });
      }

      const desiredDetail = this.resolveDesiredDetailSpectrum();
      if (
        desiredDetail
        && typeof adapter.enableDigitalDetailSpectrum === 'function'
      ) {
        adapter.enableDigitalDetailSpectrum(desiredDetail.mode, desiredDetail.offsetHz);
      }

      const initialFrequency = this.lastTargetFrequency
        ?? configManager.getLastSelectedFrequency?.()?.frequency
        ?? null;
      if (initialFrequency && gen === this.generation && adapter.isConnected()) {
        this.lastTargetFrequency = initialFrequency;
        try {
          await adapter.setTargetFrequency(initialFrequency);
        } catch (err) {
          if ((err as Error)?.name === 'ProfileSwitchCancelledError') {
            logger.debug('Initial OpenWebRX profile switch cancelled by newer request');
          } else {
            const fatalError = startupFatalError
              ?? (typeof adapter.getLastFatalError === 'function' ? adapter.getLastFatalError() : null);
            throw fatalError ?? err;
          }
        }
      }

      if (gen !== this.generation) {
        adapter.disconnect();
        throw new RadioError({
          code: RadioErrorCode.OPERATION_CANCELLED,
          message: 'OpenWebRX connection cancelled',
        });
      }

      if (!adapter.isConnected()) {
        const fatalError = startupFatalError
          ?? (typeof adapter.getLastFatalError === 'function' ? adapter.getLastFatalError() : null);
        throw fatalError ?? new RadioError({
          code: RadioErrorCode.CONNECTION_LOST,
          message: 'OpenWebRX disconnected during initialization',
          userMessage: 'OpenWebRX disconnected while initializing',
          context: { openwebrxClassification: 'network-disconnected' },
        });
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: true });
      this.emit('stateChanged');
      logger.info('OpenWebRX input acquired', {
        stationId: resolution.station.id,
        stationName: resolution.station.name,
        generation: gen,
      });
      return adapter;
    } catch (error) {
      if (gen === this.generation) {
        this.detachListeners();
        this.adapter = null;
        this.activeStation = null;
        try {
          adapter.stopReceiving();
          adapter.disconnect();
        } catch (disconnectError) {
          logger.debug('Failed to disconnect OpenWebRX adapter after acquire error', disconnectError);
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: false });
        this.emit('stateChanged');
      } else {
        try {
          adapter.disconnect();
        } catch {
          // ignore cleanup errors from cancelled generation
        }
      }
      throw error instanceof RadioError ? error : RadioError.from(error, RadioErrorCode.CONNECTION_FAILED);
    }
  }

  releaseInput(reason = 'stopped'): void {
    this.generation += 1;
    this.detachListeners();

    if (this.adapter) {
      const prev = this.adapter;
      this.adapter = null;
      this.activeStation = null;
      try {
        prev.stopReceiving();
        prev.disconnect();
      } catch (error) {
        logger.debug('Failed to disconnect OpenWebRX adapter during release', error);
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.engineEmitter.emit('openwebrxConnectionChanged' as any, { connected: false });
      this.emit('stateChanged');
      logger.debug('OpenWebRX input released', { reason });
    }
  }

  private detachListeners(): void {
    if (this.adapterCleanup) {
      this.adapterCleanup();
      this.adapterCleanup = null;
    }
  }
}
