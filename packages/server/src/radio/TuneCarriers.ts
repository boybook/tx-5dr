import { estimateCWMessageDurationMs, type TuneMethod } from '@tx5dr/contracts';
import type { CWMorseTunePort, CWTuneKey } from '../cw/CWKeyerManager.js';
import type { PhysicalTxCoordinator, PhysicalTxLeaseRequest } from '../transmission/PhysicalTxCoordinator.js';
import type { IRadioConnection } from './connections/IRadioConnection.js';

const TONE_SAMPLE_RATE = 12000;
// WSJT-X encodes FT8/FT4 at full scale (peak 1.0, RMS ~0.707). The tune tone
// must use the same source amplitude so the shared user volume gain produces
// the same RF drive as a digital transmission instead of being ~9 dB weaker.
const TONE_GAIN = 1.0;
const RAMP_MS = 20;

/** A carrier that is on the air under a physical TX lease. */
export interface TuneCarrierRun {
  /**
   * Settles when the carrier ends without a stop request: its duration elapsed,
   * playback failed, or the radio switched it off. Resolves to an error message.
   */
  readonly ended: Promise<string | undefined>;
  /** Detaches observers; switching the carrier off is the lease interrupt's job. */
  dispose(): void;
}

/**
 * One way of producing a tune carrier. The controller owns the lease and the
 * lifecycle; a carrier only declares how the lease keys and interrupts it and
 * puts the carrier on the air once the lease is held.
 */
export interface TuneCarrier {
  readonly method: TuneMethod;
  readonly toneHz: number | null;
  readonly leaseOptions: Pick<PhysicalTxLeaseRequest, 'playbackKind' | 'assertPtt' | 'interrupt'>;
  start(leaseId: string, durationMs: number): Promise<TuneCarrierRun>;
}

/** The radio connection surface needed for a radio-owned tune carrier. */
export interface RadioTunePort {
  setRadioTune(enabled: boolean): Promise<void>;
  on(event: 'radioTuneChanged', listener: (active: boolean) => void): unknown;
  off(event: 'radioTuneChanged', listener: (active: boolean) => void): unknown;
}

export function getRadioTunePort(connection: IRadioConnection | null): RadioTunePort | null {
  if (!connection?.setRadioTune || connection.supportsRadioTune?.() !== true) return null;
  return connection as RadioTunePort;
}

/** PTT plus a generated sine tone: RF power follows the normal drive and audio gain. */
export class AudioToneCarrier implements TuneCarrier {
  readonly method = 'audio-tone' as const;
  readonly leaseOptions = { playbackKind: 'tune-tone' as const };

  constructor(
    private readonly coordinator: PhysicalTxCoordinator,
    readonly toneHz: number,
  ) {}

  async start(leaseId: string, durationMs: number): Promise<TuneCarrierRun> {
    const completion = this.coordinator.playAudioOnLease(leaseId, {
      audioData: generateTone(this.toneHz, durationMs, TONE_SAMPLE_RATE),
      sampleRate: TONE_SAMPLE_RATE,
      playbackKind: 'tune-tone',
      playbackOptions: { injectIntoMonitor: true },
    });
    return {
      ended: completion.then(
        (result) => result.error,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
      dispose: () => undefined,
    };
  }
}

/** Hold the CW key under the tune lease, including while key-down is pending. */
export class CWKeyCarrier implements TuneCarrier {
  readonly method = 'cw-key' as const;
  readonly toneHz = null;
  readonly leaseOptions = { assertPtt: false, interrupt: () => this.release() };
  private stopped = false;
  private key: CWTuneKey | null = null;
  private starting?: Promise<void>;

  constructor(
    private readonly coordinator: PhysicalTxCoordinator,
    private readonly openKey: (leaseId: string) => Promise<CWTuneKey>,
  ) {}

  async start(leaseId: string, durationMs: number): Promise<TuneCarrierRun> {
    this.starting = this.openKey(leaseId).then(async (key) => {
      this.key = key;
      if (!this.stopped) await key.keyDown();
    });
    await this.starting;
    this.coordinator.markSelfKeyedLeaseActive(leaseId);
    let timer: NodeJS.Timeout;
    const ended = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), durationMs); });
    return { ended, dispose: () => clearTimeout(timer) };
  }

  private async release(): Promise<void> {
    this.stopped = true;
    // Do not let a delayed key-down overtake key-up, even on startup failure.
    await this.starting?.catch(() => undefined);
    await this.key?.keyUp();
  }
}

/** Hamlib text keying approximates a carrier with spaced dashes. */
export class CWMorseCarrier implements TuneCarrier {
  readonly method = 'cw-morse' as const;
  readonly toneHz = null;
  readonly leaseOptions = { assertPtt: false, interrupt: () => this.stop() };
  private port?: CWMorseTunePort;
  private stopped = false;
  private repeat?: NodeJS.Timeout;

  constructor(
    private readonly coordinator: PhysicalTxCoordinator,
    private readonly open: (leaseId: string) => Promise<CWMorseTunePort>,
  ) {}

  async start(leaseId: string, durationMs: number): Promise<TuneCarrierRun> {
    const deadline = Date.now() + durationMs;
    const port = await this.open(leaseId);
    // Keep roughly one second queued. A T and its character gap are both three dits.
    const periodMs = 2 * estimateCWMessageDurationMs('T', port.wpm);
    const batchSize = Math.max(1, Math.floor(1000 / periodMs));
    if (this.stopped || Date.now() + periodMs / 2 > deadline) throw new Error('CW Morse tune unavailable');
    this.port = port;
    let finish!: (error: string) => void;
    const ended = new Promise<string>((resolve) => { finish = resolve; });
    const send = async (): Promise<void> => {
      if (this.stopped) return;
      const count = Math.min(batchSize, Math.floor((deadline - Date.now() + periodMs / 2) / periodMs));
      if (count < 1) return;
      await port.send('T'.repeat(count));
      if (this.stopped || Date.now() >= deadline) return;
      this.repeat = setTimeout(() => {
        void send().catch((error) => finish(error instanceof Error ? error.message : String(error)));
      }, count * periodMs);
    };
    // The controller enforces the deadline even if the first CAT write stalls.
    await send();
    this.coordinator.markSelfKeyedLeaseActive(leaseId);
    return { ended, dispose: () => this.cancelTimers() };
  }

  private cancelTimers(): void {
    this.stopped = true;
    clearTimeout(this.repeat);
  }

  private async stop(): Promise<void> {
    this.cancelTimers();
    // Hamlib serializes this behind any in-flight send on the original connection.
    await this.port?.stop();
  }
}

/**
 * The radio software's own TUNE function: it generates the carrier and applies
 * its tune power. The lease is self-keyed, so no PTT or TX audio is involved.
 */
export class RadioTuneCarrier implements TuneCarrier {
  readonly method = 'radio-tune' as const;
  readonly toneHz = null;
  readonly leaseOptions: TuneCarrier['leaseOptions'];

  constructor(
    private readonly coordinator: PhysicalTxCoordinator,
    private readonly radio: RadioTunePort,
  ) {
    this.leaseOptions = { assertPtt: false, interrupt: () => this.radio.setRadioTune(false) };
  }

  async start(leaseId: string, durationMs: number): Promise<TuneCarrierRun> {
    let finish!: (error: string | undefined) => void;
    const ended = new Promise<string | undefined>((resolve) => { finish = resolve; });
    const onRadioTuneChanged = (active: boolean) => {
      if (!active) finish(undefined);
    };
    let timer: NodeJS.Timeout | null = null;
    const dispose = () => {
      this.radio.off('radioTuneChanged', onRadioTuneChanged);
      if (timer) clearTimeout(timer);
      timer = null;
    };

    this.radio.on('radioTuneChanged', onRadioTuneChanged);
    try {
      await this.radio.setRadioTune(true);
      this.coordinator.markSelfKeyedLeaseActive(leaseId);
    } catch (error) {
      dispose();
      throw error;
    }
    // Same duration contract as the audio tone, whose waveform ends by itself.
    timer = setTimeout(() => finish(undefined), durationMs);
    return { ended, dispose };
  }
}

function generateTone(toneHz: number, durationMs: number, sampleRate: number): Float32Array {
  const samples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const rampSamples = Math.max(1, Math.round((RAMP_MS / 1000) * sampleRate));
  const output = new Float32Array(samples);
  const step = (Math.PI * 2 * toneHz) / sampleRate;

  for (let i = 0; i < samples; i++) {
    const fadeIn = Math.min(1, i / rampSamples);
    const fadeOut = Math.min(1, (samples - i - 1) / rampSamples);
    const gain = TONE_GAIN * Math.max(0, Math.min(fadeIn, fadeOut));
    output[i] = Math.sin(i * step) * gain;
  }

  return output;
}
