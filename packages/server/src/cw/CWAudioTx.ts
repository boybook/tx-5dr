import { randomUUID } from 'node:crypto';
import type { PhysicalRadioManager } from '../radio/PhysicalRadioManager.js';
import type { PhysicalTxCoordinator } from '../transmission/PhysicalTxCoordinator.js';
import { renderCWAudio } from './CWAudio.js';

export interface CWAudioSettings {
  rxSideband?: 'native' | 'USB' | 'LSB';
  cwDataMode?: boolean;
  targetFreqHz: number;
}

/** One text or macro session, including any repeat intervals. */
export class CWAudioTx {
  private frameId?: string;
  private stopped = false;
  private readonly generation: number;
  private readonly sideband: 'USB' | 'LSB';
  private readonly dataMode: boolean;
  private readonly toneHz: number;

  constructor(
    private readonly tx: PhysicalTxCoordinator,
    private readonly radio: Pick<PhysicalRadioManager, 'getConnectionGeneration' | 'getMode' | 'isConnected'>,
    private readonly readSettings: () => CWAudioSettings,
    private readonly canTransmit: () => boolean,
  ) {
    const { rxSideband, targetFreqHz, cwDataMode } = readSettings();
    if (rxSideband !== 'USB' && rxSideband !== 'LSB') throw new Error('SSB mode required');
    this.sideband = rxSideband;
    this.dataMode = cwDataMode === true;
    this.toneHz = targetFreqHz;
    this.generation = radio.getConnectionGeneration();
    this.checkState();
  }

  private checkState() {
    const settings = this.readSettings();
    if (this.stopped || !this.canTransmit() || !this.radio.isConnected()
      || this.radio.getConnectionGeneration() !== this.generation
      || (settings.cwDataMode === true) !== this.dataMode
      || settings.rxSideband !== this.sideband || settings.targetFreqHz !== this.toneHz) {
      throw new Error('CW transmission cancelled: radio or tuning changed');
    }
  }

  async send(text: string, wpm: number) {
    this.checkState();
    const waveform = renderCWAudio(text, wpm, this.toneHz);
    const frameId = randomUUID();
    this.frameId = frameId;
    try {
      const result = await this.tx.transmitAudio({
        ...waveform,
        source: 'cw',
        frameId,
        reason: 'SSB audio CW',
        playbackKind: 'cw',
        assertPtt: true,
        validateStart: async () => {
          this.checkState();
          const { mode } = await this.radio.getMode();
          this.checkState();
          const actual = mode.trim().toUpperCase();
          const expected = this.dataMode ? `${this.sideband}-D` : this.sideband;
          const dataModes = this.sideband === 'USB'
            ? ['USB-D', 'PKTUSB', 'USB-DATA', 'DIGU', 'DATA-U']
            : ['LSB-D', 'PKTLSB', 'LSB-DATA', 'DIGL', 'DATA-L'];
          const matches = this.dataMode
            ? dataModes.includes(actual)
            : actual === expected;
          if (!matches) throw new Error(`CW TX cancelled: expected ${expected}, got ${mode}`);
        },
      });
      if (!result.success) throw new Error(result.error || result.reason);
    } finally {
      this.frameId = undefined;
    }
  }

  async stop(reason: string) {
    this.stopped = true;
    const lease = this.tx.getSnapshot();
    if (this.frameId && lease.source === 'cw' && lease.frameId === this.frameId && lease.leaseId) {
      await this.tx.forceInterruptLease(lease.leaseId, reason);
    }
  }
}