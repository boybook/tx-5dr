import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { AudioSidecarStatus } from '@tx5dr/contracts';
import { TxFaultMonitor, TX_FAULT_POST_TX_WINDOW_MS, TX_FAULT_RECENT_WINDOW_MS } from '../TxFaultMonitor.js';
import type { PhysicalTxSnapshot } from '../TransmissionIntent.js';

function createHarness() {
  let now = 1_000_000;
  let snapshot: PhysicalTxSnapshot = {
    leaseId: null, operatorIds: [], phase: 'idle', epoch: 0, playbackGeneration: 0, pttConfirmed: false,
  };
  const coordinator = Object.assign(new EventEmitter(), {
    getSnapshot: () => snapshot,
    setTransmitHold: vi.fn(),
  });
  const stopTransmitAutomation = vi.fn();
  const canReleaseAudioHold = vi.fn(() => false);
  const monitor = new TxFaultMonitor({ coordinator, stopTransmitAutomation, canReleaseAudioHold, now: () => now });
  const reconnect = () => {
    canReleaseAudioHold.mockReturnValue(true);
    monitor.reportAudioStatus(AudioSidecarStatus.CONNECTED);
  };
  const changes: unknown[] = [];
  monitor.on('changed', (status) => changes.push(status));
  const setPhase = (phase: PhysicalTxSnapshot['phase']) => {
    snapshot = { ...snapshot, phase, leaseId: phase === 'idle' ? null : 'lease-1' };
    coordinator.emit('phaseChanged', snapshot);
  };
  return {
    monitor, coordinator, stopTransmitAutomation, changes, setPhase, canReleaseAudioHold, reconnect,
    advance: (ms: number) => { now += ms; },
    now: () => now,
  };
}

describe('TxFaultMonitor', () => {
  const output = { direction: 'output', deviceName: 'USB', streamGeneration: 1 } as const;

  it.each(['audio', 'ptt'])('clears isolated output loss when %s recovers first', first => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost(output);
    if (first === 'audio') h.reconnect();
    else h.setPhase('idle');
    expect(h.monitor.getStatus().active).toBe(true);
    if (first === 'audio') h.setPhase('idle');
    else h.reconnect();
    expect(h.canReleaseAudioHold).toHaveBeenCalledWith('USB', 1);
    expect(h.stopTransmitAutomation).not.toHaveBeenCalled();
    expect(h.coordinator.setTransmitHold).toHaveBeenLastCalledWith(null);
    expect(h.changes.at(-1)).toMatchObject({ active: false, recovered: true, recentOccurrences: 1, signals: ['audio-output-lost'] });
  });

  it.each(['radio', 'unknown', 'unready'])('keeps the hold on %s', reason => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost(output);
    h.reconnect();
    if (reason === 'radio') h.monitor.reportRadioConnectionLost();
    if (reason === 'unknown') h.setPhase('unknown');
    if (reason === 'unready') h.canReleaseAudioHold.mockReturnValue(false);
    if (reason !== 'unknown') h.setPhase('idle');
    expect(h.monitor.getStatus().active).toBe(true);
    expect(h.coordinator.setTransmitHold).not.toHaveBeenCalledWith(null);
  });

  it('keeps audio recovery evidence across an engine-sidecar IDLE transition', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost(output);
    h.monitor.reportAudioStatus(AudioSidecarStatus.IDLE);
    h.setPhase('idle');
    h.reconnect();
    expect(h.monitor.getStatus()).toMatchObject({ active: false, recovered: true });
    expect(h.coordinator.setTransmitHold).toHaveBeenLastCalledWith(null);
  });

  it('checks the latest failed stream when output drops again before PTT release', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost(output);
    h.reconnect();
    h.monitor.reportAudioDeviceLost({ ...output, streamGeneration: 3 });
    h.canReleaseAudioHold.mockReturnValue(false);
    h.setPhase('idle');
    expect(h.canReleaseAudioHold).toHaveBeenLastCalledWith('USB', 3);
    expect(h.monitor.getStatus().active).toBe(true);
  });

  it('keeps a pending audio hold if CAT drops after the post-TX window', () => {
    const h = createHarness();
    h.setPhase('active');
    h.setPhase('idle');
    h.monitor.reportAudioDeviceLost(output);
    h.advance(TX_FAULT_POST_TX_WINDOW_MS + 1);
    h.monitor.reportRadioConnectionLost();
    h.reconnect();
    expect(h.monitor.getStatus().signals).toEqual(['audio-output-lost', 'radio-connection-lost']);
  });

  it('holds transmit when the radio link drops while keyed', () => {
    const h = createHarness();
    h.setPhase('active');

    h.monitor.reportRadioConnectionLost();

    expect(h.monitor.getStatus()).toEqual({
      active: true,
      recovered: false,
      detectedAt: h.now(),
      signals: ['radio-connection-lost'],
      recentOccurrences: 1,
      audioDeviceName: null,
      acknowledgementReady: false,
    });
    expect(h.coordinator.setTransmitHold).toHaveBeenCalledWith('unacknowledged transmit fault');
    expect(h.stopTransmitAutomation).not.toHaveBeenCalled();
    expect(h.changes).toHaveLength(1);
  });

  it('stops an active operator if PTT becomes unconfirmed after an audio fault', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost(output);
    h.monitor.reportRadioConnectionLost();
    h.setPhase('unknown');
    expect(h.stopTransmitAutomation).toHaveBeenCalledOnce();
  });

  it('auto-recovers a radio fault after reconnect and confirmed PTT release', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportRadioConnectionLost();
    h.setPhase('idle');
    h.monitor.reportRadioConnectionRestored();
    expect(h.coordinator.setTransmitHold).toHaveBeenLastCalledWith(null);
    expect(h.monitor.getStatus()).toMatchObject({ active: false, recovered: true, signals: ['radio-connection-lost'] });
    expect(h.stopTransmitAutomation).not.toHaveBeenCalled();
  });

  it('attributes a loss just after unkeying to the transmission, but not a later one', () => {
    const h = createHarness();
    h.setPhase('active');
    h.setPhase('idle');
    h.advance(TX_FAULT_POST_TX_WINDOW_MS + 1);
    h.monitor.reportRadioConnectionLost();
    expect(h.monitor.getStatus().active).toBe(false);

    h.setPhase('active');
    h.setPhase('idle');
    h.advance(TX_FAULT_POST_TX_WINDOW_MS - 1);
    h.monitor.reportRadioConnectionLost();
    expect(h.monitor.getStatus().active).toBe(true);
  });

  it('ignores link losses with no transmission involved', () => {
    const h = createHarness();
    h.monitor.reportRadioConnectionLost();
    h.monitor.reportAudioDeviceLost(output);
    expect(h.monitor.getStatus().active).toBe(false);
    expect(h.coordinator.setTransmitHold).not.toHaveBeenCalled();
  });

  it('records the TX audio device and accumulates signals in order without duplicates', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost({ ...output, direction: 'input' });
    expect(h.monitor.getStatus().active).toBe(false);

    h.monitor.reportAudioDeviceLost({ ...output, deviceName: 'USB Audio CODEC' });
    h.monitor.reportRadioConnectionLost();
    h.monitor.reportRadioConnectionLost();
    h.setPhase('unknown');

    expect(h.monitor.getStatus()).toMatchObject({
      signals: ['audio-output-lost', 'radio-connection-lost', 'ptt-release-unconfirmed'],
      audioDeviceName: 'USB Audio CODEC',
    });
    expect(h.stopTransmitAutomation).toHaveBeenCalledOnce();
    expect(h.changes).toHaveLength(3);
  });

  it('refuses acknowledgement until PTT release is resolved, then releases the hold', () => {
    const h = createHarness();
    h.setPhase('active');
    h.setPhase('unknown');

    expect(() => h.monitor.acknowledge()).toThrow('PTT release is unconfirmed');
    expect(h.coordinator.setTransmitHold).not.toHaveBeenCalledWith(null);

    h.setPhase('idle');
    expect(h.monitor.acknowledge()).toBe(true);
    expect(h.coordinator.setTransmitHold).toHaveBeenLastCalledWith(null);
    expect(h.monitor.getStatus()).toMatchObject({ active: false, signals: [], recentOccurrences: 1 });
    expect(h.monitor.acknowledge()).toBe(false);
  });

  it('reports current acknowledgement readiness independently of retained CAT history', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost(output);
    h.monitor.reportRadioConnectionLost();
    h.setPhase('idle');
    expect(h.monitor.getStatus().acknowledgementReady).toBe(false);
    h.monitor.reportRadioConnectionRestored();
    expect(h.changes.at(-1)).toMatchObject({
      active: true, acknowledgementReady: true, signals: ['audio-output-lost', 'radio-connection-lost'],
    });
    expect(h.coordinator.setTransmitHold).not.toHaveBeenCalledWith(null);

    // A second loss of the same kind must still publish the live state change.
    h.monitor.reportRadioConnectionLost();
    expect(h.changes.at(-1)).toMatchObject({ active: true, acknowledgementReady: false });
    expect(() => h.monitor.acknowledge()).toThrow();
    h.monitor.reportRadioConnectionRestored();
    h.setPhase('unknown');
    expect(h.changes.at(-1)).toMatchObject({ active: true, acknowledgementReady: false });
    expect(() => h.monitor.acknowledge()).toThrow();
    h.setPhase('idle');
    expect(h.changes.at(-1)).toMatchObject({ active: true, acknowledgementReady: true });
    h.setPhase('active');
    expect(h.changes.at(-1)).toMatchObject({ active: true, acknowledgementReady: false });
    expect(() => h.monitor.acknowledge()).toThrow();
    h.setPhase('idle');
    expect(h.monitor.acknowledge()).toBe(true);
  });

  it('counts repeated faults within the recent window', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportRadioConnectionLost();
    h.setPhase('idle');
    h.monitor.reportRadioConnectionRestored();

    h.advance(60_000);
    h.setPhase('active');
    h.monitor.reportRadioConnectionLost();
    expect(h.monitor.getStatus().recentOccurrences).toBe(2);

    h.setPhase('idle');
    h.monitor.reportRadioConnectionRestored();
    h.advance(TX_FAULT_RECENT_WINDOW_MS + 1);
    h.setPhase('active');
    h.monitor.reportRadioConnectionLost();
    expect(h.monitor.getStatus().recentOccurrences).toBe(1);
  });
});
