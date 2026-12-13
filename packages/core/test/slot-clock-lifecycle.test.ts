import { test } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'eventemitter3';
import type { DecodeRequest, Ft8Decoder, ModeDescriptor, SlotInfo } from '@tx5dr/contracts';
import { SlotClock } from '../src/clock/SlotClock.js';
import { SlotScheduler, resolveDecodeStage } from '../src/clock/SlotScheduler.js';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createSystemClockSource() {
  return {
    name: 'system-test',
    now: () => Date.now(),
  };
}

test('SlotScheduler removes the old subWindow listener on stop/start', async () => {
  class FakeSlotClock extends EventEmitter<{ subWindow: (slotInfo: SlotInfo, windowIdx: number) => void }> {
    getMode(): ModeDescriptor {
      return {
        name: 'TEST',
        slotMs: 1000,
        toleranceMs: 0,
        windowTiming: [0],
        transmitTiming: 0,
        encodeAdvance: 0,
      };
    }
  }

  const slotClock = new FakeSlotClock();
  const decodeRequests: Array<{ slotId: string; mode: string; windowIdx: number }> = [];
  const scheduler = new SlotScheduler(
    slotClock as unknown as any,
    {
      push: async (request) => {
        decodeRequests.push({ slotId: request.slotId, mode: request.mode, windowIdx: request.windowIdx });
      },
      size: () => 0,
      cancelSession: () => {},
    },
    {
      getBuffer: async () => new ArrayBuffer(32),
      getSampleRate: () => 12000,
    }
  );

  scheduler.start();
  scheduler.stop();
  scheduler.start();

  const slotInfo: SlotInfo = {
    id: 'TEST-1-1000',
    startMs: 1000,
    phaseMs: 0,
    driftMs: 0,
    cycleNumber: 1,
    utcSeconds: 1,
    mode: 'TEST',
  };

  slotClock.emit('subWindow', slotInfo, 0);
  await wait(10);

  assert.deepStrictEqual(decodeRequests, [{ slotId: 'TEST-1-1000', mode: 'FT8', windowIdx: 0 }]);
});

test('resolveDecodeStage maps existing FT8 window timings to WSJT-X stages', () => {
  const mode: ModeDescriptor = {
    name: 'FT8', slotMs: 15000, toleranceMs: 100,
    windowTiming: [-3200, -1500, -800, -300, -150], transmitTiming: 500, encodeAdvance: 0,
  };
  assert.equal(resolveDecodeStage(mode, 11800, 0, 5), 41);
  assert.equal(resolveDecodeStage(mode, 13500, 1, 5), 47);
  assert.equal(resolveDecodeStage(mode, 14200, 2, 5), 49);
  assert.equal(resolveDecodeStage(mode, 14700, 3, 5), 50);
  assert.equal(resolveDecodeStage(mode, 14850, 4, 5), 50);
  assert.equal(resolveDecodeStage(mode, 12400, 0, 1), 41);
});

test('SlotScheduler snapshots depth and emits session stage metadata per slot', async () => {
  class FakeSlotClock extends EventEmitter<{ subWindow: (slotInfo: SlotInfo, windowIdx: number) => void }> {
    getMode(): ModeDescriptor {
      return { name: 'FT8', slotMs: 15000, toleranceMs: 100, windowTiming: [-3200, -1500, -300], transmitTiming: 500, encodeAdvance: 0 };
    }
  }
  const slotClock = new FakeSlotClock();
  const requests: any[] = [];
  const scheduler = new SlotScheduler(
    slotClock as unknown as any,
    { push: async (request) => { requests.push(request); }, size: () => 0, cancelSession: () => {} },
    { getBuffer: async () => new ArrayBuffer(32), getSampleRate: () => 12000 },
    undefined, undefined, undefined, () => 2,
  );
  scheduler.start();
  const slotInfo: SlotInfo = { id: 'FT8-depth-15000', startMs: 15000, phaseMs: 0, driftMs: 0, cycleNumber: 1, utcSeconds: 15, mode: 'FT8' };
  slotClock.emit('subWindow', slotInfo, 0);
  slotClock.emit('subWindow', slotInfo, 1);
  slotClock.emit('subWindow', slotInfo, 2);
  await wait(10);
  scheduler.stop();
  assert.deepStrictEqual(requests.map((request) => [request.decodeDepth, request.decodeStage, request.decodeSessionId, request.decodeFinalWindow]), [
    [2, 41, 'FT8-depth-15000', false],
    [2, 47, 'FT8-depth-15000', false],
    [2, 50, 'FT8-depth-15000', true],
  ]);
});

test('receiver changes take effect on the next slot and only ft8rs collapses N49', async () => {
  class Clock extends EventEmitter {
    getMode() {
      return { name: 'FT8', slotMs: 15000, windowTiming: [-3200, -1500, -800, -300, -150], transmitTiming: 500, encodeAdvance: 0 };
    }
  }
  const clock = new Clock();
  const requests: DecodeRequest[] = [];
  let receiver: Ft8Decoder = { backend: 'ft8rs', profile: 'hybrid' };
  const scheduler = new SlotScheduler(clock as unknown as SlotClock,
    { push: r => { requests.push(r); }, size: () => 0, cancelSession() {} },
    { getBuffer: async () => new ArrayBuffer(32) }, undefined, undefined, undefined, undefined, undefined,
    () => ({ ft8Decoder: receiver, ft8HashHints: [{ myCall: 'W3CCC', dxCall: receiver.backend === 'ft8rs' ? 'K2BBB/13' : 'N1AAA' }] }));
  scheduler.start();
  for (let i = 0; i < 5; i++) {
    clock.emit('subWindow', { id: 'one', startMs: 15000, utcSeconds: 15 }, i);
    receiver = { backend: 'wsjtx-lib' };
  }
  clock.emit('subWindow', { id: 'two', startMs: 30000, utcSeconds: 30 }, 2);
  await wait(5);
  scheduler.stop();
  assert.deepStrictEqual(requests.map(r => r.decodeStage), [41, 47, 47, 50, 50, 49]);
  assert.ok(requests.slice(0, 5).every(r => r.ft8Decoder?.backend === 'ft8rs'));
  assert.ok(requests.slice(0, 5).every(r => r.ft8HashHints?.[0].dxCall === 'K2BBB/13'));
  assert.equal(requests[5].ft8HashHints, undefined);
  assert.equal(requests[5].ft8Decoder?.backend, 'wsjtx-lib');
});

test('SlotScheduler tags FT4 decode requests with FT4 mode', async () => {
  class FakeSlotClock extends EventEmitter<{ subWindow: (slotInfo: SlotInfo, windowIdx: number) => void }> {
    getMode(): ModeDescriptor {
      return {
        name: 'FT4',
        slotMs: 7500,
        toleranceMs: 50,
        windowTiming: [0],
        transmitTiming: 500,
        encodeAdvance: 300,
      };
    }
  }

  const slotClock = new FakeSlotClock();
  const decodeModes: string[] = [];
  const scheduler = new SlotScheduler(
    slotClock as unknown as any,
    {
      push: async (request) => {
        decodeModes.push(request.mode);
      },
      size: () => 0,
      cancelSession: () => {},
    },
    {
      getBuffer: async () => new ArrayBuffer(32),
      getSampleRate: () => 12000,
    }
  );

  scheduler.start();
  slotClock.emit('subWindow', {
    id: 'FT4-1-7500',
    startMs: 7500,
    phaseMs: 0,
    driftMs: 0,
    cycleNumber: 1,
    utcSeconds: 7,
    mode: 'FT4',
  }, 0);
  await wait(10);
  scheduler.stop();

  assert.deepStrictEqual(decodeModes, ['FT4']);
});

test('SlotScheduler attaches AP context only when provider returns one', async () => {
  class FakeSlotClock extends EventEmitter<{ subWindow: (slotInfo: SlotInfo, windowIdx: number) => void }> {
    getMode(): ModeDescriptor {
      return {
        name: 'FT8',
        slotMs: 15000,
        toleranceMs: 50,
        windowTiming: [0, 0],
        transmitTiming: 500,
        encodeAdvance: 0,
      };
    }
  }

  const slotClock = new FakeSlotClock();
  const decodeRequests: any[] = [];
  const scheduler = new SlotScheduler(
    slotClock as unknown as any,
    {
      push: async (request) => {
        decodeRequests.push(request);
      },
      size: () => 0,
      cancelSession: () => {},
    },
    {
      getBuffer: async () => new ArrayBuffer(32),
      getSampleRate: () => 12000,
    },
    undefined,
    undefined,
    (_slotInfo, windowIdx) => windowIdx === 1 ? {
      operatorId: 'op1',
      myCall: 'BG4IAJ',
      dxCall: 'JA1AAA',
      frequencyHz: 1500,
      qsoProgress: 4,
      currentSlot: 'TX4',
    } : undefined
  );

  const slotInfo: SlotInfo = {
    id: 'FT8-1-15000',
    startMs: 15000,
    phaseMs: 0,
    driftMs: 0,
    cycleNumber: 1,
    utcSeconds: 15,
    mode: 'FT8',
  };

  scheduler.start();
  slotClock.emit('subWindow', slotInfo, 0);
  slotClock.emit('subWindow', slotInfo, 1);
  await wait(10);
  scheduler.stop();

  assert.equal(decodeRequests[0].apContext, undefined);
  assert.deepStrictEqual(decodeRequests[1].apContext, {
    operatorId: 'op1',
    myCall: 'BG4IAJ',
    dxCall: 'JA1AAA',
    frequencyHz: 1500,
    qsoProgress: 4,
    currentSlot: 'TX4',
  });
});

test('SlotClock stop clears pending sub-events for the active slot', async () => {
  const mode: ModeDescriptor = {
    name: 'TEST_STOP',
    slotMs: 60,
    toleranceMs: 0,
    windowTiming: [50],
    transmitTiming: 100,
    encodeAdvance: 20,
  };
  const clock = new SlotClock(createSystemClockSource(), mode);
  const fired = {
    encodeStart: 0,
    transmitStart: 0,
    subWindow: 0,
  };

  const slotStarted = new Promise<void>((resolve) => {
    clock.on('slotStart', () => {
      clock.stop();
      resolve();
    });
  });
  clock.on('encodeStart', () => {
    fired.encodeStart++;
  });
  clock.on('transmitStart', () => {
    fired.transmitStart++;
  });
  clock.on('subWindow', () => {
    fired.subWindow++;
  });

  clock.start();
  await slotStarted;
  await wait(180);

  assert.deepStrictEqual(fired, {
    encodeStart: 0,
    transmitStart: 0,
    subWindow: 0,
  });
});

test('SlotClock honors an explicit zero encode advance', async () => {
  const mode: ModeDescriptor = {
    name: 'ZERO_ENCODE_ADVANCE',
    slotMs: 200,
    toleranceMs: 0,
    windowTiming: [],
    transmitTiming: 80,
    encodeAdvance: 0,
  };
  const clock = new SlotClock(createSystemClockSource(), mode);
  let slotStartedAt = 0;
  let encodeStartedAt = 0;

  const timings = new Promise<{ encodeDelay: number; transmitDelay: number }>((resolve) => {
    clock.once('slotStart', () => {
      slotStartedAt = Date.now();
    });
    clock.once('encodeStart', () => {
      encodeStartedAt = Date.now();
    });
    clock.once('transmitStart', () => {
      const transmitStartedAt = Date.now();
      clock.stop();
      resolve({
        encodeDelay: encodeStartedAt - slotStartedAt,
        transmitDelay: transmitStartedAt - slotStartedAt,
      });
    });
  });

  clock.start();
  const result = await timings;

  assert.ok(result.encodeDelay >= 50, `encodeStart fired too early: ${result.encodeDelay}ms`);
  assert.ok(
    Math.abs(result.transmitDelay - result.encodeDelay) <= 30,
    `encodeStart and transmitStart diverged: ${result.encodeDelay}ms vs ${result.transmitDelay}ms`,
  );
});

test('SlotClock drops old mode timers after setMode restart', async () => {
  const modeA: ModeDescriptor = {
    name: 'MODE_A',
    slotMs: 60,
    toleranceMs: 0,
    windowTiming: [50],
    transmitTiming: 100,
    encodeAdvance: 20,
  };
  const modeB: ModeDescriptor = {
    name: 'MODE_B',
    slotMs: 70,
    toleranceMs: 0,
    windowTiming: [40],
    transmitTiming: 90,
    encodeAdvance: 10,
  };
  const clock = new SlotClock(createSystemClockSource(), modeA);
  const seenModes = {
    encodeStart: [] as string[],
    transmitStart: [] as string[],
    subWindow: [] as string[],
  };

  const switched = new Promise<void>((resolve) => {
    clock.on('slotStart', (slotInfo) => {
      if (slotInfo.mode === 'MODE_A') {
        clock.setMode(modeB);
        resolve();
      }
    });
  });
  clock.on('encodeStart', (slotInfo) => {
    seenModes.encodeStart.push(slotInfo.mode);
  });
  clock.on('transmitStart', (slotInfo) => {
    seenModes.transmitStart.push(slotInfo.mode);
  });
  clock.on('subWindow', (slotInfo) => {
    seenModes.subWindow.push(slotInfo.mode);
  });

  clock.start();
  await switched;
  await wait(260);
  clock.stop();

  assert.ok(seenModes.encodeStart.length > 0, 'expected restarted clock to emit encodeStart');
  assert.ok(seenModes.transmitStart.length > 0, 'expected restarted clock to emit transmitStart');
  assert.ok(seenModes.subWindow.length > 0, 'expected restarted clock to emit subWindow');
  assert.ok(seenModes.encodeStart.every((modeName) => modeName === 'MODE_B'));
  assert.ok(seenModes.transmitStart.every((modeName) => modeName === 'MODE_B'));
  assert.ok(seenModes.subWindow.every((modeName) => modeName === 'MODE_B'));
});

test('SlotClock does not re-schedule the same slot when the first trigger is slightly early', async () => {
  const mode: ModeDescriptor = {
    name: 'EARLY_SLOT',
    slotMs: 50,
    toleranceMs: 0,
    windowTiming: [1000],
    transmitTiming: 0,
    encodeAdvance: 0,
  };

  const timestamps = [149.2, 149.7, 149.8, 151.0];
  const clock = new SlotClock(
    {
      name: 'sequenced-test',
      now: () => timestamps.shift() ?? 151.0,
    },
    mode
  );

  const slotStarts: SlotInfo[] = [];
  clock.on('slotStart', (slotInfo) => {
    slotStarts.push(slotInfo);
  });

  clock.start();
  await wait(15);
  clock.stop();

  assert.strictEqual(slotStarts.length, 1);
  assert.strictEqual(slotStarts[0]?.startMs, 150);
  assert.ok(slotStarts[0]?.phaseMs < 0, 'expected first slot trigger to be slightly early');
});
