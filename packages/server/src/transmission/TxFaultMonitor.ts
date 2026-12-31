import { EventEmitter } from 'eventemitter3';
import { AudioSidecarStatus, type TxFaultSignal, type TxFaultStatus } from '@tx5dr/contracts';
import type { RtAudioRuntimeIssue } from '../audio/AudioStreamManager.js';
import type { PhysicalTxSnapshot } from './TransmissionIntent.js';
import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../utils/errors/RadioError.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('TxFaultMonitor');

/** A link lost this soon after unkeying is still attributed to the transmission. */
export const TX_FAULT_POST_TX_WINDOW_MS = 5_000;
/** Faults within this window count as repeats of the same station problem. */
export const TX_FAULT_RECENT_WINDOW_MS = 30 * 60_000;
const TRANSMIT_HOLD_REASON = 'unacknowledged transmit fault';

export interface TxFaultCoordinator {
  getSnapshot(): PhysicalTxSnapshot;
  setTransmitHold(reason: string | null): void;
  on(event: 'phaseChanged', listener: (snapshot: PhysicalTxSnapshot) => void): unknown;
  off(event: 'phaseChanged', listener: (snapshot: PhysicalTxSnapshot) => void): unknown;
}

export interface TxFaultMonitorDeps {
  coordinator: TxFaultCoordinator;
  /** Stops automation for faults that are unsafe to recover automatically. */
  stopTransmitAutomation: () => void;
  canReleaseAudioHold: (deviceName: string, failedGeneration: number) => boolean;
  now?: () => number;
}

interface TxFaultMonitorEvents {
  changed: (status: TxFaultStatus) => void;
}

/**
 * Owns the transmit-fault state. It correlates link failures with the
 * physical transmit window: a CAT connection or the TX audio device lost while
 * keyed (or just after) usually means RF is getting back into the station's
 * USB wiring, and transmitting again repeats the fault. A detected fault holds
 * every transmit path. The CAT bridge owns its reconnect recovery, while an
 * uncertain PTT release stops automation. An isolated audio loss keeps an
 * already active operator armed and can self-clear; receiving and reconnecting continue.
 */
export class TxFaultMonitor extends EventEmitter<TxFaultMonitorEvents> {
  private readonly now: () => number;
  private active = false;
  private recovered = false;
  private automationStopRequested = false;
  private failedOutputGeneration: number | null = null;
  private radioConnectionLost = false;
  private pttReleaseUnconfirmed = false;
  private lastPublishedAcknowledgementReady = false;
  private detectedAt: number | null = null;
  private signals: TxFaultSignal[] = [];
  private audioDeviceName: string | null = null;
  private faultHistory: number[] = [];
  private keyed = false;
  private lastUnkeyedAt: number | null = null;
  private readonly handlePhaseChanged = (snapshot: PhysicalTxSnapshot) => this.onPhaseChanged(snapshot);

  constructor(private readonly deps: TxFaultMonitorDeps) {
    super();
    this.now = deps.now ?? Date.now;
    this.keyed = deps.coordinator.getSnapshot().phase !== 'idle';
    deps.coordinator.on('phaseChanged', this.handlePhaseChanged);
  }

  dispose(): void {
    this.deps.coordinator.off('phaseChanged', this.handlePhaseChanged);
    this.removeAllListeners();
  }

  getStatus(): TxFaultStatus {
    const now = this.now();
    return {
      active: this.active,
      recovered: this.recovered,
      detectedAt: this.detectedAt,
      signals: [...this.signals],
      recentOccurrences: this.faultHistory.filter(at => now - at <= TX_FAULT_RECENT_WINDOW_MS).length,
      audioDeviceName: this.audioDeviceName,
      acknowledgementReady: this.acknowledgementReady(),
    };
  }

  /** The radio CAT connection was lost without the operator asking for it. */
  reportRadioConnectionLost(): void {
    if (!this.active && !this.isWithinTransmitWindow()) return;
    this.radioConnectionLost = true;
    this.addSignal('radio-connection-lost');
    this.publishEligibilityChange();
  }

  reportRadioConnectionRestored(): void {
    this.radioConnectionLost = false;
    this.tryAutoRecover();
    this.publishEligibilityChange();
  }

  /** An audio device needs a restart (device loss or driver failure). */
  reportAudioDeviceLost(issue: Pick<RtAudioRuntimeIssue, 'direction' | 'deviceName' | 'streamGeneration'>): void {
    if (issue.direction !== 'output' || !this.isWithinTransmitWindow()) return;
    if (!this.active) {
      this.failedOutputGeneration = issue.streamGeneration;
    } else if (this.failedOutputGeneration !== null) {
      this.failedOutputGeneration = issue.deviceName === this.audioDeviceName ? issue.streamGeneration : null;
    }
    if (issue.deviceName) this.audioDeviceName = issue.deviceName;
    this.addSignal('audio-output-lost');
  }

  reportAudioStatus(status: AudioSidecarStatus): void {
    // Engine restart is part of the CAT/PTT recovery path. Keep the failed
    // output generation across the sidecar's IDLE transition so the new output
    // stream can complete the same incident after the radio becomes safe.
    if (status === AudioSidecarStatus.DISABLED) this.failedOutputGeneration = null;
    if (status === AudioSidecarStatus.CONNECTED) this.tryAutoRecover();
  }

  private tryAutoRecover(): void {
    if (!this.active || this.radioConnectionLost || this.pttReleaseUnconfirmed) return;
    if (this.deps.coordinator.getSnapshot().phase !== 'idle') return;
    if (this.signals.includes('audio-output-lost')) {
      if (this.failedOutputGeneration === null || !this.audioDeviceName
        || !this.deps.canReleaseAudioHold(this.audioDeviceName, this.failedOutputGeneration)) return;
    }
    if (!this.signals.includes('radio-connection-lost') && !this.signals.includes('audio-output-lost')) return;
    this.releaseHold('auto-recovered');
  }

  private acknowledgementReady(): boolean {
    return this.active && !this.pttReleaseUnconfirmed && !this.radioConnectionLost
      && this.deps.coordinator.getSnapshot().phase === 'idle';
  }

  private emitChanged(): void {
    const status = this.getStatus();
    this.lastPublishedAcknowledgementReady = status.acknowledgementReady === true;
    this.emit('changed', status);
  }

  private publishEligibilityChange(): void {
    if (this.acknowledgementReady() !== this.lastPublishedAcknowledgementReady) this.emitChanged();
  }

  /**
   * Releases the transmit hold. Refused while PTT-off is still unconfirmed:
   * that block has its own resolution and must not be skipped through here.
   */
  acknowledge(): boolean {
    if (!this.active) return false;
    if (!this.acknowledgementReady()) {
      throw new RadioError({
        code: RadioErrorCode.INVALID_STATE,
        message: 'Transmit fault cannot be acknowledged while PTT release is unconfirmed',
        userMessageKey: 'radio:txFault.ackRequiresPttRelease',
        severity: RadioErrorSeverity.WARNING,
      });
    }
    this.releaseHold('acknowledged');
    return true;
  }

  private releaseHold(reason: 'acknowledged' | 'auto-recovered'): void {
    this.active = false;
    this.recovered = reason === 'auto-recovered';
    this.automationStopRequested = false;
    this.failedOutputGeneration = null;
    this.radioConnectionLost = false;
    this.pttReleaseUnconfirmed = false;
    if (!this.recovered) {
      this.detectedAt = null;
      this.signals = [];
      this.audioDeviceName = null;
    }
    this.deps.coordinator.setTransmitHold(null);
    logger.info('Transmit hold released', { reason });
    this.emitChanged();
  }

  private onPhaseChanged(snapshot: PhysicalTxSnapshot): void {
    if (snapshot.phase === 'idle') {
      if (this.keyed) this.lastUnkeyedAt = this.now();
      this.keyed = false;
      this.pttReleaseUnconfirmed = false;
      this.tryAutoRecover();
      this.publishEligibilityChange();
      return;
    }
    this.keyed = true;
    this.pttReleaseUnconfirmed = snapshot.phase === 'unknown';
    if (this.pttReleaseUnconfirmed) this.addSignal('ptt-release-unconfirmed');
    this.publishEligibilityChange();
  }

  private isWithinTransmitWindow(): boolean {
    if (this.keyed || this.deps.coordinator.getSnapshot().phase !== 'idle') return true;
    return this.lastUnkeyedAt !== null && this.now() - this.lastUnkeyedAt <= TX_FAULT_POST_TX_WINDOW_MS;
  }

  private addSignal(signal: TxFaultSignal): void {
    if (!this.active) {
      const now = this.now();
      this.active = true;
      this.recovered = false;
      this.detectedAt = now;
      this.signals = [];
      this.faultHistory = [...this.faultHistory.filter(at => now - at <= TX_FAULT_RECENT_WINDOW_MS), now];
      this.deps.coordinator.setTransmitHold(TRANSMIT_HOLD_REASON);
      this.stopAutomationForHardFault(signal);
      logger.warn('Transmit fault detected; transmit held', {
        signal,
        recentOccurrences: this.faultHistory.length,
      });
    } else if (this.signals.includes(signal)) {
      return;
    } else {
      this.stopAutomationForHardFault(signal);
      logger.info('Transmit fault signal added', { signal });
    }
    this.signals.push(signal);
    this.emitChanged();
  }

  private stopAutomationForHardFault(signal: TxFaultSignal): void {
    if (signal !== 'ptt-release-unconfirmed' || this.automationStopRequested) return;
    this.automationStopRequested = true;
    this.deps.stopTransmitAutomation();
  }
}
