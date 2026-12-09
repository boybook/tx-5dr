import { afterEach, describe, expect, it, vi } from 'vitest';
import { WSMessageType, type OperatorStatus } from '@tx5dr/contracts';
import { LiveFeedClient, type LiveSocketClient } from '../feed/LiveFeedClient';
import type { LiveStation } from '../../../utils/liveDecodes';

function createFakeSocket() {
  const listeners = new Map<string, (data?: unknown) => void>();
  const socket = {
    onWSEvent: vi.fn((event: string, listener: (data?: unknown) => void) => { listeners.set(event, listener); }),
    send: vi.fn(),
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(),
    emit: (event: string, data?: unknown) => listeners.get(event)?.(data),
  };
  return socket;
}

function setup() {
  const sockets: Array<ReturnType<typeof createFakeSocket>> = [];
  const client = new LiveFeedClient(() => {
    const socket = createFakeSocket();
    sockets.push(socket);
    return socket as unknown as LiveSocketClient;
  });
  return { client, sockets, state: () => client.store.getState() };
}

const station = {
  callsign: 'JA1ABC',
  slotStartMs: 1_700_000_010_000,
  decode: { message: 'CQ JA1ABC PM95', snr: -8, dt: 0.1, freq: 1200 },
} as LiveStation;

const update = {
  slotId: 's1', slotStartMs: 1_700_000_000_000, slotMs: 15_000, band: '20m',
  decodes: [{ callsign: 'JA1ABC', message: 'CQ JA1ABC PM95', messageType: 'cq', snr: -8, dt: 0, freq: 1200 }],
};

afterEach(() => vi.useRealTimers());

describe('LiveFeedClient', () => {
  it('goes live on the handshake and keeps validated data only', () => {
    const { client, sockets, state } = setup();
    client.start();
    client.start();
    expect(sockets).toHaveLength(1);
    expect(state().status).toBe('connecting');

    const socket = sockets[0];
    socket.emit('handshakeComplete', { supportedFeatures: ['liveSelectTarget'] });
    expect(state()).toMatchObject({ status: 'live', targetingSupported: true });

    socket.emit('operatorsList', { operators: [{ id: 'op-1' } as OperatorStatus] });
    socket.emit('operatorStatusUpdate', { id: 'op-2' } as OperatorStatus);
    expect(state().operators.map(op => op.id)).toEqual(['op-1', 'op-2']);

    socket.emit('liveDecodes', update);
    socket.emit('liveDecodes', { ...update, slotMs: 'bad' });
    socket.emit('pskreporterReceptionUpdate', { kind: 'nope' });
    expect(state().liveDecodes?.slots).toHaveLength(1);
    expect(state().reception).toBeNull();
  });

  it('follows the station band: a change clears the stations and is announced once', () => {
    const { client, sockets, state } = setup();
    client.start();
    const socket = sockets[0];
    socket.emit('frequencyChanged', { frequency: 14_074_000, band: '20m' });
    socket.emit('liveDecodes', { ...update, frequency: 14_074_000 });
    expect(state()).toMatchObject({ station: { band: '20m', label: '20m' }, bandChange: null });
    expect(state().liveDecodes?.slots).toHaveLength(1);

    // Another frequency on the same band keeps everything.
    socket.emit('frequencyChanged', { frequency: 14_080_000, band: '20m' });
    expect(state().liveDecodes?.slots).toHaveLength(1);
    expect(state().bandChange).toBeNull();

    socket.emit('frequencyChanged', { frequency: 7_074_000, band: '40m' });
    expect(state()).toMatchObject({ liveDecodes: null, bandChange: { label: '40m', seq: 1 } });

    // A 20m slot decoded before the switch arrives late: dropped.
    socket.emit('liveDecodes', { ...update, slotId: 's2', frequency: 14_074_000 });
    expect(state().liveDecodes).toBeNull();
    socket.emit('liveDecodes', { ...update, slotId: 's3', band: '40m', frequency: 7_074_000 });
    expect(state().liveDecodes?.slots).toHaveLength(1);

    socket.emit('frequencyChanged', { frequency: 14_074_000, band: '20m' });
    expect(state().bandChange).toEqual({ label: '20m', seq: 2 });
    socket.emit('frequencyChanged', { frequency: 'bad' });
    expect(state().station?.band).toBe('20m');
  });

  it('keeps the station\'s calibrated slot and forgets it when the connection drops', () => {
    const { client, sockets, state } = setup();
    client.start();
    const socket = sockets[0];
    const slot = { id: 's1', startMs: 1_700_000_000_000, phaseMs: 0, driftMs: 0, cycleNumber: 1, utcSeconds: 1_700_000_000, mode: 'FT4' };
    socket.emit('slotStart', slot);
    expect(state().slot).toEqual({ startMs: 1_700_000_000_000, slotMs: 7_500 });
    socket.emit('slotStart', { ...slot, startMs: 'bad' });
    expect(state().slot?.startMs).toBe(1_700_000_000_000);
    // Modes without slots (voice, CW) have no transmit cycles.
    socket.emit('slotStart', { ...slot, mode: 'VOICE' });
    expect(state().slot).toBeNull();
    socket.emit('slotStart', slot);
    socket.emit('reconnecting', { attempt: 1, delayMs: 1000 });
    expect(state().slot).toBeNull();
  });

  it('reports why the server refused the map', () => {
    const cases = [
      [{ reason: 'unauthenticated' }, 'unauthenticated'],
      [{ reason: 'forbidden' }, 'forbidden'],
      [{ reason: 'capacity_reached', current: 16, limit: 16 }, 'capacity'],
      [undefined, 'closed'],
    ] as const;
    for (const [denied, status] of cases) {
      const { client, sockets, state } = setup();
      client.start();
      sockets[0].emit('handshakeComplete', { supportedFeatures: ['liveSelectTarget'] });
      sockets[0].emit('disconnected', denied);
      expect(state()).toMatchObject({ status, targetingSupported: false });
    }
  });

  it('sends a selection and settles it with the matching result', async () => {
    const { client, sockets } = setup();
    client.start();
    const socket = sockets[0];
    socket.emit('handshakeComplete', { supportedFeatures: ['liveSelectTarget'] });

    const pending = client.selectTarget('op-1', station);
    expect(socket.send).toHaveBeenCalledWith(WSMessageType.LIVE_SELECT_TARGET, expect.objectContaining({
      operatorId: 'op-1',
      callsign: 'JA1ABC',
      selectedFrame: { message: 'CQ JA1ABC PM95', snr: -8, dt: 0.1, freq: 1200, slotStartMs: 1_700_000_010_000 },
    }));
    const { requestId } = socket.send.mock.calls[0][1] as { requestId: string };
    socket.emit('liveSelectTargetResult', { requestId: 'someone-else', operatorId: 'op-1', callsign: 'JA1ABC', status: 'called' });
    socket.emit('liveSelectTargetResult', { requestId, operatorId: 'op-1', callsign: 'JA1ABC', status: 'queued' });
    await expect(pending).resolves.toMatchObject({ status: 'queued' });
  });

  it('fails selections at once when not connected or when the connection drops', async () => {
    const { client, sockets } = setup();
    client.start();
    const socket = sockets[0];
    await expect(client.selectTarget('op-1', station)).resolves.toMatchObject({ status: 'rejected', reason: 'disconnected' });
    expect(socket.send).not.toHaveBeenCalled();

    socket.emit('handshakeComplete', { supportedFeatures: ['liveSelectTarget'] });
    const pending = client.selectTarget('op-1', station);
    socket.emit('reconnecting', { attempt: 1, delayMs: 1000 });
    await expect(pending).resolves.toMatchObject({ status: 'rejected', reason: 'disconnected' });
  });

  it('forgets everything on stop and ignores a stopped socket', () => {
    const { client, sockets, state } = setup();
    client.start();
    const first = sockets[0];
    first.emit('handshakeComplete', { supportedFeatures: [] });
    first.emit('operatorsList', { operators: [{ id: 'op-1' }] });
    client.stop();
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(state().operators).toEqual([]);

    client.start();
    first.emit('operatorsList', { operators: [{ id: 'stale' }] });
    first.emit('disconnected');
    expect(state()).toMatchObject({ status: 'connecting', operators: [] });
  });
});
