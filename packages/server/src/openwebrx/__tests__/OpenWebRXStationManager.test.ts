import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenWebRXListenStatus } from '@tx5dr/contracts';

const { clientInstances, mockConfigManager, mockProfileService, mockPreviewDestroy } = vi.hoisted(() => {
  const instances: Array<any> = [];
  return {
    clientInstances: instances,
    mockConfigManager: {
      getOpenWebRXStations: vi.fn(() => []),
      getOpenWebRXStationById: vi.fn(() => ({
        id: 'st-1',
        name: 'Test SDR',
        url: 'ws://example:8073',
      })),
      addOpenWebRXStation: vi.fn(),
      updateOpenWebRXStation: vi.fn(),
      removeOpenWebRXStation: vi.fn(),
    },
    mockProfileService: {
      switchProfile: vi.fn(async () => ({ centerFreq: 14_100_000, sampRate: 200_000 })),
      cacheConfig: vi.fn(),
    },
    mockPreviewDestroy: vi.fn(),
  };
});

vi.mock('@openwebrx-js/api', async () => {
  const { EventEmitter: EE } = await import('eventemitter3');
  class MockOpenWebRXClient extends EE {
    connect = vi.fn(async () => '1.2.2');
    waitForProfiles = vi.fn(async () => [{ id: 'sdr|20m', name: '20m' }]);
    getProfiles = vi.fn(() => [{ id: 'sdr|20m', name: '20m' }]);
    getConfig = vi.fn(() => ({ center_freq: 14_100_000, samp_rate: 200_000 }));
    setModulation = vi.fn();
    setFrequency = vi.fn();
    setBandpass = vi.fn();
    startDsp = vi.fn();
    disconnect = vi.fn();
    isConnected = vi.fn(() => true);
    constructor() {
      super();
      clientInstances.push(this);
    }
  }
  return { OpenWebRXClient: MockOpenWebRXClient };
});

vi.mock('../../config/config-manager.js', () => ({
  ConfigManager: {
    getInstance: () => mockConfigManager,
  },
}));

vi.mock('../OpenWebRXProfileService.js', () => ({
  OpenWebRXProfileService: {
    getInstance: () => mockProfileService,
  },
}));

vi.mock('../../audio/BufferedPreviewAudioService.js', () => ({
  BufferedPreviewAudioService: class {
    destroy = mockPreviewDestroy;
  },
}));

import { OpenWebRXStationManager } from '../OpenWebRXStationManager.js';

describe('OpenWebRXStationManager listenStatusChanged broadcasts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clientInstances.length = 0;
    mockPreviewDestroy.mockClear();
    mockProfileService.switchProfile.mockClear();
  });

  afterEach(async () => {
    const manager = OpenWebRXStationManager.getInstance();
    manager.removeAllListeners();
    await manager.stopListen();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('emits listenStatusChanged with isListening: false on stopListen() and clears smeterInterval on disconnect', async () => {
    const manager = OpenWebRXStationManager.getInstance();
    const events: OpenWebRXListenStatus[] = [];
    manager.on('listenStatusChanged', (status) => events.push(status));

    await manager.startListen({ stationId: 'st-1', profileId: 'sdr|20m' });
    const client = clientInstances.at(-1)!;
    events.length = 0;

    // Remote disconnect clears smeterInterval so no further 1s polls fire.
    client.emit('disconnected', 1006, 'remote drop');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ stationId: 'st-1', isListening: false, connected: false });

    await vi.advanceTimersByTimeAsync(5000);
    expect(events).toHaveLength(1);

    // Explicit stopListen also broadcasts isListening: false.
    events.length = 0;
    await manager.stopListen();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ stationId: 'st-1', isListening: false, connected: false });
  });

  it('emits listenStatusChanged with isListening: false and error when startListen() fails', async () => {
    mockProfileService.switchProfile.mockRejectedValueOnce(new Error('profile switch failed'));
    const manager = OpenWebRXStationManager.getInstance();
    const events: OpenWebRXListenStatus[] = [];
    manager.on('listenStatusChanged', (status) => events.push(status));

    await expect(manager.startListen({ stationId: 'st-1', profileId: 'sdr|20m' }))
      .rejects.toThrow('profile switch failed');

    expect(events.at(-1)).toMatchObject({
      stationId: 'st-1',
      isListening: false,
      connected: false,
      error: 'profile switch failed',
    });
  });

  it('emits listenStatusChanged once on stopListen() and ignores delayed disconnects from old clients', async () => {
    const manager = OpenWebRXStationManager.getInstance();
    const events: OpenWebRXListenStatus[] = [];
    manager.on('listenStatusChanged', (status) => events.push(status));

    await manager.startListen({ stationId: 'st-1', profileId: 'sdr|20m' });
    const oldClient = clientInstances.at(-1)!;
    oldClient.disconnect.mockImplementationOnce(() => {
      oldClient.emit('disconnected', 1000, 'closing');
    });

    events.length = 0;
    await manager.stopListen();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ stationId: 'st-1', isListening: false, connected: false });

    // Start a new session; late disconnect from oldClient must not emit or disturb it.
    await manager.startListen({ stationId: 'st-1', profileId: 'sdr|20m' });
    events.length = 0;
    oldClient.emit('disconnected', 1006, 'stale close');
    expect(events).toHaveLength(0);
    expect(manager.getListenStatus()?.isListening).toBe(true);
  });
});
