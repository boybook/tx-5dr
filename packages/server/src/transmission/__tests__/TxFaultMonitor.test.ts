import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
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
  const monitor = new TxFaultMonitor({ coordinator: coordinator as any, stopTransmitAutomation, now: () => now });
  const changes: unknown[] = [];
  monitor.on('changed', (status) => changes.push(status));
  const setPhase = (phase: PhysicalTxSnapshot['phase']) => {
    snapshot = { ...snapshot, phase, leaseId: phase === 'idle' ? null : 'lease-1' };
    coordinator.emit('phaseChanged', snapshot);
  };
  return {
    monitor, coordinator, stopTransmitAutomation, changes, setPhase,
    advance: (ms: number) => { now += ms; },
    now: () => now,
  };
}

describe('TxFaultMonitor', () => {
  it('holds transmit and stops automation when the radio link drops while keyed', () => {
    const h = createHarness();
    h.setPhase('active');

    h.monitor.reportRadioConnectionLost();

    expect(h.monitor.getStatus()).toEqual({
      active: true,
      detectedAt: h.now(),
      signals: ['radio-connection-lost'],
      recentOccurrences: 1,
      audioDeviceName: null,
    });
    expect(h.coordinator.setTransmitHold).toHaveBeenCalledWith('unacknowledged transmit fault');
    expect(h.stopTransmitAutomation).toHaveBeenCalledOnce();
    expect(h.changes).toHaveLength(1);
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
    h.monitor.reportAudioDeviceLost({ direction: 'output', deviceName: 'USB Audio CODEC' });
    expect(h.monitor.getStatus().active).toBe(false);
    expect(h.coordinator.setTransmitHold).not.toHaveBeenCalled();
  });

  it('records the TX audio device and accumulates signals in order without duplicates', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportAudioDeviceLost({ direction: 'input', deviceName: 'USB Audio CODEC' });
    expect(h.monitor.getStatus().active).toBe(false);

    h.monitor.reportAudioDeviceLost({ direction: 'output', deviceName: 'USB Audio CODEC' });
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
    h.monitor.reportRadioConnectionLost();
    h.setPhase('unknown');

    expect(() => h.monitor.acknowledge()).toThrow('PTT release is unconfirmed');
    expect(h.coordinator.setTransmitHold).not.toHaveBeenCalledWith(null);

    h.setPhase('idle');
    expect(h.monitor.acknowledge()).toBe(true);
    expect(h.coordinator.setTransmitHold).toHaveBeenLastCalledWith(null);
    expect(h.monitor.getStatus()).toMatchObject({ active: false, signals: [], recentOccurrences: 1 });
    expect(h.monitor.acknowledge()).toBe(false);
  });

  it('counts repeated faults within the recent window', () => {
    const h = createHarness();
    h.setPhase('active');
    h.monitor.reportRadioConnectionLost();
    h.setPhase('idle');
    h.monitor.acknowledge();

    h.advance(60_000);
    h.setPhase('active');
    h.monitor.reportRadioConnectionLost();
    expect(h.monitor.getStatus().recentOccurrences).toBe(2);

    h.setPhase('idle');
    h.monitor.acknowledge();
    h.advance(TX_FAULT_RECENT_WINDOW_MS + 1);
    h.setPhase('active');
    h.monitor.reportRadioConnectionLost();
    expect(h.monitor.getStatus().recentOccurrences).toBe(1);
  });
});
