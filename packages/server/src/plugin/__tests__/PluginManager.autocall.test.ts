import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import type { DigitalRadioEngineEvents, LogbookAnalysis, SlotInfo, SlotPack } from '@tx5dr/contracts';
import { MODES } from '@tx5dr/contracts';
import { RadioOperator } from '@tx5dr/core';
import { SlotPackManager } from '../../slot/SlotPackManager.js';
import { ClockCoordinator } from '../../subsystems/ClockCoordinator.js';
import { PluginManager } from '../PluginManager.js';
import { LogManager } from '../../log/LogManager.js';

function installInMemoryLogManager(): void {
  const sessionLogBook = {
    id: 'plugin-session-test',
    name: 'Plugin Session',
    binding: {
      kind: 'plugin-session', pluginName: 'ww-digi', stationCallsign: 'BG4IAJ',
      sessionKey: 'ww-digi:2026', retention: 'durable',
    },
    provider: {
      queryQSOs: vi.fn(async () => []),
      readQsoSnapshot: vi.fn(async () => ({ revision: 'r0', records: [] })),
      applyQsoBatch: vi.fn(async () => ({ revision: 'r0', outcomes: [] })),
      getHealth: vi.fn(() => ({ state: 'healthy', readable: true, writable: true, issues: [], updatedAt: 0 })),
      getStatistics: vi.fn(async () => ({ totalQSOs: 0, uniqueCallsigns: 0 })),
    },
  };
  vi.spyOn(LogManager, 'getInstance').mockReturnValue({
    getOrCreatePluginSessionLogBook: vi.fn(async () => sessionLogBook),
    getPluginSessionLogBook: vi.fn(() => sessionLogBook),
  } as unknown as LogManager);
}

function createSlotInfo(startMs: number): SlotInfo {
  return {
    id: `slot-${startMs}`,
    startMs,
    utcSeconds: Math.floor(startMs / 1000),
    phaseMs: 0,
    driftMs: 0,
    cycleNumber: Math.floor(startMs / MODES.FT8.slotMs) % 2,
    mode: 'FT8',
  };
}

function createSlotPack(
  slotInfo: SlotInfo,
  frames: Array<{ message: string; snr?: number; freq?: number }>,
): SlotPack {
  return {
    slotId: slotInfo.id,
    startMs: slotInfo.startMs,
    endMs: slotInfo.startMs + MODES.FT8.slotMs,
    frames: frames.map((frame) => ({
      message: frame.message,
      snr: frame.snr ?? -10,
      dt: 0,
      freq: frame.freq ?? 1500,
      confidence: 0.9,
    })),
    stats: {
      totalDecodes: frames.length,
      successfulDecodes: frames.length,
      totalFramesBeforeDedup: frames.length,
      totalFramesAfterDedup: frames.length,
      lastUpdated: slotInfo.startMs,
    },
    decodeHistory: [],
  };
}

async function flushAsyncWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('PluginManager autocall arbitration and novelty watch', () => {
  const tempDirs: string[] = [];
  const managers: PluginManager[] = [];

  beforeEach(() => {
    installInMemoryLogManager();
  });

  afterEach(async () => {
    await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function createHarness(options?: {
    manualStrategy?: boolean;
    getSourcePack?: (id: string) => SlotPack | null;
    startOperator?: boolean;
    autoReplyToCQ?: boolean;
    operatorFrequency?: number;
    idleFrequencyRange?: { minHz: number; maxHz: number };
    pluginConfigs?: Record<string, { enabled: boolean; settings: Record<string, unknown> }>;
    operatorPluginSettings?: Record<string, Record<string, unknown>>;
    analyzeCallsign?: (callsign: string, grid?: string) => LogbookAnalysis | null | Promise<LogbookAnalysis | null>;
    findBestTransmitFrequency?: (
      slotId: string,
      minFreq?: number,
      maxFreq?: number,
      guardBandwidth?: number,
      additionalOccupiedFrequenciesHz?: readonly number[],
    ) => number | undefined;
  }) {
    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    eventEmitter.on('checkHasWorkedCallsign' as any, (data: { requestId: string }) => {
      eventEmitter.emit('hasWorkedCallsignResponse' as any, {
        requestId: data.requestId,
        hasWorked: false,
      });
    });

    const operator = new RadioOperator({
      id: 'operator-1',
      mode: MODES.FT8,
      myCallsign: 'BG4IAJ',
      myGrid: 'OM96',
      frequency: options?.operatorFrequency ?? 1000,
      transmitCycles: [0],
      maxQSOTimeoutCycles: 6,
      maxCallAttempts: 5,
      autoReplyToCQ: options?.autoReplyToCQ ?? false,
      autoResumeCQAfterFail: false,
      autoResumeCQAfterSuccess: false,
      replyToWorkedStations: false,
      prioritizeNewCalls: true,
      targetSelectionPriorityMode: 'dxcc_first',
    }, eventEmitter);

    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-autocall-'));
    tempDirs.push(dataDir);
    const strategy = options?.manualStrategy ? 'manual-test' : 'standard-qso';
    if (options?.manualStrategy) {
      const dir = join(dataDir, 'plugins', strategy);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'index.mjs'), `
        import { createStandardQSOPluginRuntime, standardQSOSettings } from '${pathToFileURL(createRequire(import.meta.url).resolve('@tx5dr/plugin-api/ft8')).href}';
        export default {
          apiVersion: 2, version: '1.0.0', name: 'manual-test', type: 'strategy',
          permissions: [], strategyFeatures: { manualInitiation: 1 }, settings: standardQSOSettings,
          createStrategyRuntime: createStandardQSOPluginRuntime,
        };`);
    }

    let pluginManager!: PluginManager;
    pluginManager = new PluginManager({
      eventEmitter,
      getOperators: () => [operator],
      getOperatorById: (id) => (id === operator.config.id ? operator : undefined),
      getCurrentMode: () => operator.config.mode,
      getOperatorAutomationSnapshot: (id) => pluginManager.getOperatorAutomationSnapshot(id),
      requestOperatorCall: (operatorId, callsign, lastMessage) => {
        pluginManager.requestCall(operatorId, callsign, lastMessage);
      },
      getRadioFrequency: async () => operator.config.frequency,
      setRadioFrequency: () => {},
      getRadioBand: () => '40m',
      getRadioConnected: () => true,
      getSourcePack: options?.getSourcePack,
      getLatestSlotPack: () => null,
      findBestTransmitFrequency: options?.findBestTransmitFrequency,
      getIdleFrequencyRange: id => id === operator.config.id ? options?.idleFrequencyRange : undefined,
      setOperatorAudioFrequency: async (operatorId, frequency) => {
        if (operatorId === operator.config.id) {
          operator.config.frequency = frequency;
        }
      },
      interruptOperatorTransmission: async () => {},
      hasWorkedCallsign: async () => false,
      analyzeCallsignForOperator: options?.analyzeCallsign
        ? async (_operatorId, callsign, grid) => options.analyzeCallsign?.(callsign, grid) ?? null
        : undefined,
      resetOperatorRuntime: () => {},
      dataDir,
    });
    managers.push(pluginManager);

    pluginManager.loadConfig({
      configs: { ...options?.pluginConfigs, ...(options?.manualStrategy && { [strategy]: { enabled: true, settings: {} } }) },
      operatorStrategies: {
        [operator.config.id]: strategy,
      },
      operatorSettings: {
        [operator.config.id]: {
          [strategy]: {
            autoReplyToCQ: options?.autoReplyToCQ ?? false,
            autoResumeCQAfterFail: false,
            autoResumeCQAfterSuccess: false,
            replyToWorkedStations: false,
            targetSelectionPriorityMode: 'dxcc_first',
            maxQSOTimeoutCycles: 6,
            maxCallAttempts: 5,
          },
          ...(options?.operatorPluginSettings ?? {}),
        },
      },
    });

    await pluginManager.start();
    if (options?.startOperator) {
      operator.start();
    }

    return { eventEmitter, operator, pluginManager };
  }

  it('updates and removes the opt-in message highlight projection through the utility lifecycle', async () => {
    const { pluginManager, operator } = await createHarness();
    const id = operator.config.id;
    const highlighted = () => pluginManager.getPluginStatuses()
      .find(plugin => plugin.name === 'cq-highlight')?.messageHighlights ?? [];
    expect(highlighted()).toEqual([]);
    pluginManager.setOperatorPluginSettings(id, 'cq-highlight', { enabled: true, color: '#fbbf24', effect: 'rainbow' });
    expect(highlighted()).toMatchObject([{ operatorId: id, rules: [{
      match: { messageTypes: ['cq'] }, style: { color: '#fbbf24', effect: 'rainbow' },
    }] }]);
    pluginManager.setPluginEnabled('cq-highlight', false);
    expect(highlighted()).toEqual([]);
    pluginManager.setPluginEnabled('cq-highlight', true);
    await vi.waitFor(() => expect(highlighted()).toHaveLength(1));
    await pluginManager.reloadPlugin('cq-highlight');
    expect(highlighted()).toHaveLength(1);
    pluginManager.setOperatorPluginSettings(id, 'cq-highlight', { enabled: false });
    expect(highlighted()).toEqual([]);
  });

  async function createMultiOperatorHarness(options?: {
    findBestTransmitFrequency?: (
      slotId: string,
      minFreq?: number,
      maxFreq?: number,
      guardBandwidth?: number,
      additionalOccupiedFrequenciesHz?: readonly number[],
    ) => number | undefined;
  }) {
    const eventEmitter = new EventEmitter<DigitalRadioEngineEvents>();
    eventEmitter.on('checkHasWorkedCallsign' as any, (data: { requestId: string }) => {
      eventEmitter.emit('hasWorkedCallsignResponse' as any, {
        requestId: data.requestId,
        hasWorked: false,
      });
    });

    const operators = [
      new RadioOperator({
        id: 'operator-1',
        mode: MODES.FT8,
        myCallsign: 'BG4IAJ',
        myGrid: 'OM96',
        frequency: 1000,
        transmitCycles: [0],
        maxQSOTimeoutCycles: 6,
        maxCallAttempts: 5,
        autoReplyToCQ: false,
        autoResumeCQAfterFail: false,
        autoResumeCQAfterSuccess: false,
        replyToWorkedStations: false,
        prioritizeNewCalls: true,
        targetSelectionPriorityMode: 'dxcc_first',
      }, eventEmitter),
      new RadioOperator({
        id: 'operator-2',
        mode: MODES.FT8,
        myCallsign: 'BG4IAK',
        myGrid: 'OM96',
        frequency: 1200,
        transmitCycles: [0],
        maxQSOTimeoutCycles: 6,
        maxCallAttempts: 5,
        autoReplyToCQ: false,
        autoResumeCQAfterFail: false,
        autoResumeCQAfterSuccess: false,
        replyToWorkedStations: false,
        prioritizeNewCalls: true,
        targetSelectionPriorityMode: 'dxcc_first',
      }, eventEmitter),
    ];

    const dataDir = await mkdtemp(join(tmpdir(), 'tx5dr-plugin-autocall-'));
    tempDirs.push(dataDir);

    let pluginManager!: PluginManager;
    pluginManager = new PluginManager({
      eventEmitter,
      getOperators: () => operators,
      getOperatorById: (id) => operators.find((operator) => operator.config.id === id),
      getCurrentMode: () => MODES.FT8,
      getOperatorAutomationSnapshot: (id) => pluginManager.getOperatorAutomationSnapshot(id),
      requestOperatorCall: (operatorId, callsign, lastMessage) => {
        pluginManager.requestCall(operatorId, callsign, lastMessage);
      },
      getRadioFrequency: async () => operators[0]?.config.frequency ?? null,
      setRadioFrequency: () => {},
      getRadioBand: () => '40m',
      getRadioConnected: () => true,
      getLatestSlotPack: () => null,
      findBestTransmitFrequency: options?.findBestTransmitFrequency,
      setOperatorAudioFrequency: async (operatorId, frequency) => {
        const operator = operators.find((candidate) => candidate.config.id === operatorId);
        if (operator) {
          operator.config.frequency = frequency;
        }
      },
      interruptOperatorTransmission: async () => {},
      hasWorkedCallsign: async () => false,
      resetOperatorRuntime: () => {},
      dataDir,
    });
    managers.push(pluginManager);

    pluginManager.loadConfig({
      configs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
      },
      operatorStrategies: Object.fromEntries(operators.map((operator) => [
        operator.config.id,
        'standard-qso',
      ])),
      operatorSettings: {
        'operator-1': {
          'standard-qso': {
            autoReplyToCQ: false,
            autoResumeCQAfterFail: false,
            autoResumeCQAfterSuccess: false,
            replyToWorkedStations: false,
            targetSelectionPriorityMode: 'dxcc_first',
            maxQSOTimeoutCycles: 6,
            maxCallAttempts: 5,
          },
          'autocall-idle-frequency': {
            autoSelectIdleFrequency: true,
          },
          'watched-callsign-autocall': {
            watchList: ['JA1AAA'],
            triggerMode: 'cq',
            autocallPriority: 100,
            workedCallsignSkipDays: 0,
          },
        },
        'operator-2': {
          'standard-qso': {
            autoReplyToCQ: false,
            autoResumeCQAfterFail: false,
            autoResumeCQAfterSuccess: false,
            replyToWorkedStations: false,
            targetSelectionPriorityMode: 'dxcc_first',
            maxQSOTimeoutCycles: 6,
            maxCallAttempts: 5,
          },
          'autocall-idle-frequency': {
            autoSelectIdleFrequency: true,
          },
          'watched-callsign-autocall': {
            watchList: ['JA2BBB'],
            triggerMode: 'cq',
            autocallPriority: 100,
            workedCallsignSkipDays: 0,
          },
        },
      },
    });

    await pluginManager.start();

    return { eventEmitter, operators, pluginManager };
  }

  it('keeps highlight settings isolated between operators and out of auto-call capability', async () => {
    const { pluginManager, operators } = await createMultiOperatorHarness();
    const [a, b] = operators.map(operator => operator.config.id);
    pluginManager.setOperatorPluginSettings(a, 'cq-highlight', { enabled: true, color: '#123456', effect: 'solid' });
    pluginManager.setOperatorPluginSettings(b, 'cq-highlight', { enabled: true, color: '#fedcba', effect: 'pulse' });
    const status = pluginManager.getPluginStatuses().find(plugin => plugin.name === 'cq-highlight')!;
    expect(status.capabilities).toEqual(['message_highlight']);
    expect(status.autoCallEnabledOperatorIds).toBeUndefined();
    expect(status.messageHighlights?.find(entry => entry.operatorId === a)?.rules[0].style).toEqual({ color: '#123456', effect: 'solid' });
    expect(status.messageHighlights?.find(entry => entry.operatorId === b)?.rules[0].style).toEqual({ color: '#fedcba', effect: 'pulse' });
    pluginManager.setOperatorPluginSettings(a, 'cq-highlight', { enabled: false });
    expect(pluginManager.getPluginStatuses().find(plugin => plugin.name === 'cq-highlight')?.messageHighlights?.map(entry => entry.operatorId)).toEqual([b]);
  });

  const watchJa1aaa = {
    pluginConfigs: { 'watched-callsign-autocall': { enabled: true, settings: {} } },
    operatorPluginSettings: {
      'watched-callsign-autocall': { watchList: ['JA1AAA'], triggerMode: 'cq', workedCallsignSkipDays: 0 },
    },
  };

  it.each(['watch', 'confirmed', 'active'] as const)(
    'requires explicit initiation for a manual strategy (%s) but still advances its chosen peer', async scenario => {
      const pack = createSlotPack(createSlotInfo(15_000), [{ message: 'CQ JA1AAA PM95' }]);
      pack.frames[0].ft8 = { observationId: 'rx:0' };
      pack.frames[0].reliability = { status: scenario === 'confirmed' ? 'pending' : 'normal' };
      const { operator, pluginManager } = await createHarness({
        ...watchJa1aaa, manualStrategy: true, startOperator: scenario === 'active',
        autoReplyToCQ: true, getSourcePack: () => pack,
      });
      const id = operator.config.id;
      expect(pluginManager.getOperatorRuntimeStatus(id).strategyName).toBe('manual-test');
      const scoring = vi.spyOn(pluginManager.getHookDispatcher(), 'dispatchScoreCandidates');
      const proposals = vi.spyOn(pluginManager.getHookDispatcher(), 'dispatchAutoCallCandidates');
      await (pluginManager as any).handleSlotStart(createSlotInfo(30_000), pack);
      if (scenario === 'confirmed') {
        pack.frames[0].reliability = { status: 'normal' };
        await pluginManager.reDecideOperator(id, pack, { ids: ['rx:0'], isOpen: () => true });
      }
      expect(proposals).not.toHaveBeenCalled();
      expect(operator.isTransmitting).toBe(scenario === 'active');
      expect(pluginManager.getOperatorRuntimeStatus(id).currentSlot).toBe('TX6');
      await pluginManager.requestCall(id, 'JA2BBB');
      const reply = createSlotPack(createSlotInfo(45_000), [
        { message: 'BG4IAJ JA1AAA PM95' }, { message: 'BG4IAJ JA2BBB -10' },
      ]);
      if (scenario !== 'active') reply.frames[1].reliability = { status: 'suspect', reason: 'assisted' };
      await (pluginManager as any).handleSlotStart(createSlotInfo(60_000), reply);
      expect(scoring).not.toHaveBeenCalled();
      expect(pluginManager.getOperatorRuntimeStatus(id)).toMatchObject({
        currentSlot: 'TX3', context: { targetCallsign: 'JA2BBB' },
      });
    },
  );

  it.each(['open', 'analysis', 'scoring', 'decision'] as const)(
    'checks the N50 acquisition deadline in active TX6 (%s)', async expire => {
      let open = true;
      const { operator, pluginManager } = await createHarness({
        startOperator: true, autoReplyToCQ: true,
        analyzeCallsign: async () => { if (expire === 'analysis') open = false; return null; },
      });
      const id = operator.config.id;
      await (pluginManager as any).handleSlotStart(createSlotInfo(30_000), createSlotPack(createSlotInfo(15_000), []));
      const pack = createSlotPack(createSlotInfo(15_000), [{ message: 'CQ JA1AAA PM95' }]);
      pack.frames[0].ft8 = { observationId: 'rx:0' };
      pack.frames[0].reliability = { status: 'normal' };
      if (expire === 'scoring') {
        vi.spyOn(pluginManager.getHookDispatcher(), 'dispatchScoreCandidates').mockImplementationOnce(async (_, rows) => {
          open = false;
          return rows;
        });
      }
      if (expire === 'decision') {
        const runtime = (pluginManager as any).getStrategyRuntime(id);
        const decide = runtime.decide.bind(runtime);
        vi.spyOn(runtime, 'decide').mockImplementationOnce(async (...args) => {
          const result = await decide(...args);
          open = false;
          return result;
        });
      }
      const changed = await pluginManager.reDecideOperator(id, pack, { ids: ['rx:0'], isOpen: () => open });
      expect(changed).toBe(expire === 'open');
      expect(pluginManager.getOperatorRuntimeStatus(id).currentSlot).toBe(expire === 'open' ? 'TX1' : 'TX6');
    },
  );

  it('retains only a live protocol reply if scoring crosses the N50 cutoff', async () => {
    const { operator, pluginManager } = await createHarness({ startOperator: true, autoReplyToCQ: true });
    const id = operator.config.id;
    await pluginManager.requestCall(id, 'JA1AAA');
    const pack = createSlotPack(createSlotInfo(15_000), [
      { message: 'BG4IAJ JA1AAA -12' }, { message: 'CQ JA2BBB PM95' },
    ]);
    pack.frames.forEach((frame, index) => {
      frame.ft8 = { observationId: 'rx:' + index };
      frame.reliability = { status: 'normal' };
    });
    let open = true;
    vi.spyOn(pluginManager.getHookDispatcher(), 'dispatchScoreCandidates').mockImplementationOnce(async (_, rows) => {
      open = false;
      return rows;
    });
    expect(await pluginManager.reDecideOperator(id, pack, {
      ids: ['rx:0', 'rx:1'], isOpen: () => open,
    })).toBe(true);
    expect(pluginManager.getOperatorRuntimeStatus(id)).toMatchObject({
      currentSlot: 'TX3', context: { targetCallsign: 'JA1AAA' },
    });
  });

  it.each(['missing', 'empty', 'pending', 'cleared', 'suspect', 'cancelled', 'teardown'] as const)(
    'hands Hybrid updates during slot opening to the initial decision only (%s)', async initial => {
      const packs = new SlotPackManager();
      packs.setPersistenceEnabled(false);
      packs.setMode({ ...MODES.FT8, windowTiming: [-3200, 0] });
      const { operator, pluginManager, eventEmitter } = await createHarness({
        getSourcePack: id => packs.getSlotPack(id),
        ...watchJa1aaa,
      });
      const slotClock = new EventEmitter();
      const decodeQueue = new EventEmitter();
      const late = vi.fn();
      let release!: () => void;
      const drain = new Promise<void>(resolve => { release = resolve; });
      const coordinator = new ClockCoordinator({
        engineEmitter: eventEmitter, slotClock: slotClock as never, decodeQueue: decodeQueue as never,
        slotPackManager: packs, spectrumScheduler: new EventEmitter() as never,
        operatorManager: { reDecideOnLateDecodes: late, broadcastAllOperatorStatusUpdates: vi.fn() } as never,
        callsignTracker: { updateFromSlotPack: vi.fn() } as never,
        getTransmissionPipeline: () => ({ onSlotStart: () => drain }) as never,
        getRadioBridge: () => ({} as never), getCurrentMode: () => MODES.FT8,
      });
      const rx = { slotId: 'FT8-1-15000', timestamp: 29_900, processingTimeMs: 1, windowIdx: 0, windowOffsetMs: 0, frames: [] };
      const frame = { message: 'CQ JA1AAA PM95', snr: -18, freq: 1500, dt: 0.1,
        ft8: { observationId: 'rx:0' }, reliability: { status: 'pending' as const } };
      if (initial === 'pending') packs.processDecodeResult({ ...rx, frames: [frame] }, 'progress');
      if (initial !== 'missing') packs.processDecodeResult(rx, 'streamed');
      const opened = vi.fn();
      eventEmitter.on('slotStart', opened);
      const proposals = vi.spyOn(pluginManager.getHookDispatcher(), 'dispatchAutoCallCandidates');
      coordinator.setup();
      try {
        slotClock.emit('slotStart', createSlotInfo(30_000));
        if (initial !== 'pending') decodeQueue.emit('decodeProgress', { ...rx, windowIdx: 1, frames: [frame] });
        // A new TX echo must not displace the previous RX even when it was empty.
        packs.addTransmissionFrame('slot-30000', 'other', 'CQ JA2BBB PM95', 1800, 30_000);
        const reliability = initial === 'suspect'
          ? { status: 'suspect', reason: 'assisted' }
          : { status: 'normal' };
        if (initial === 'cancelled') decodeQueue.emit('decodeSessionCancelled', rx.slotId);
        else decodeQueue.emit('decodeComplete', {
          ...rx, windowIdx: 1, decodeStage: 50, ft8Updates: [{ observationId: 'rx:0', reliability }],
        }, true);
        if (initial === 'teardown') coordinator.teardown();
        if (initial === 'cleared') packs.clearInMemory();
        release();
        await flushAsyncWork();
        expect(late).not.toHaveBeenCalled();
        const eligible = ['missing', 'empty', 'pending'].includes(initial);
        expect(operator.isTransmitting).toBe(eligible);
        expect(proposals).toHaveBeenCalledTimes(eligible ? 1 : 0);
        if (initial === 'teardown') {
          expect(opened).not.toHaveBeenCalled();
          return;
        }
        expect(opened).toHaveBeenCalledOnce();
        const received = opened.mock.calls[0][1] as SlotPack | null;
        if (initial === 'cleared') expect(received).toBeNull();
        else expect(received).toMatchObject({
          slotId: rx.slotId,
          frames: [{ message: frame.message, reliability: initial === 'cancelled' ? { status: 'unverified' } : reliability }],
        });
      } finally {
        release();
        coordinator.teardown();
      }
    },
  );

  it('waits for the in-flight slot decision and consumes a repeated N50 notification once', async () => {
    const pack = createSlotPack(createSlotInfo(15_000), [{ message: 'CQ JA1AAA PM95' }]);
    pack.frames[0].ft8 = { observationId: 'rx:0' };
    pack.frames[0].reliability = { status: 'pending' };
    const confirmed = structuredClone(pack);
    confirmed.frames[0].reliability = { status: 'normal' };
    let release!: () => void;
    const analysis = new Promise<null>(resolve => { release = () => resolve(null); });
    const { operator, pluginManager } = await createHarness({
      getSourcePack: () => confirmed,
      analyzeCallsign: () => analysis,
      ...watchJa1aaa,
    });
    const hooks = pluginManager.getHookDispatcher();
    const proposals = vi.spyOn(hooks, 'dispatchAutoCallCandidates');
    const broadcast = vi.spyOn(hooks, 'dispatchBroadcast');
    const opening = (pluginManager as any).handleSlotStart(createSlotInfo(30_000), pack);
    const confirm = () => pluginManager.reDecideOperator(operator.config.id, confirmed, {
      ids: ['rx:0'], isOpen: () => true,
    });
    const first = confirm();
    const second = confirm();
    expect(proposals).not.toHaveBeenCalled();
    release();
    await Promise.all([opening, first, second]);
    expect(operator.isTransmitting).toBe(true);
    expect(proposals).toHaveBeenCalledOnce();
    expect(broadcast.mock.calls.filter(([, hook]) => hook === 'onSlotActivity')).toHaveLength(1);
  });

  it.each(['confirmed', 'expired', 'removed', 'wrong-id', 'wrong-slot'] as const)(
    're-evaluates a newly confirmed standby CQ once (%s)', async scenario => {
      const pack = createSlotPack(createSlotInfo(15000), [{ message: 'CQ JA1AAA PM95' }]);
      pack.frames[0].ft8 = { observationId: 'session:0' };
      pack.frames[0].reliability = { status: 'pending' };
      const { operator, pluginManager } = await createHarness({
        getSourcePack: () => scenario === 'removed' ? null : pack,
        ...watchJa1aaa,
      });
      await (pluginManager as any).handleSlotStart(createSlotInfo(scenario === 'wrong-slot' ? 60000 : 30000), pack);
      expect(operator.isTransmitting).toBe(false);
      pack.frames[0].reliability = { status: 'normal' };
      const confirmation = { ids: [scenario === 'wrong-id' ? 'other:0' : 'session:0'], isOpen: () => scenario !== 'expired' };
      const dispatch = vi.spyOn(pluginManager.getHookDispatcher(), 'dispatchAutoCallCandidates');
      await pluginManager.reDecideOperator(operator.config.id, pack, confirmation);
      expect(operator.isTransmitting).toBe(scenario === 'confirmed');
      await pluginManager.reDecideOperator(operator.config.id, pack, confirmation);
      expect(dispatch.mock.calls.length).toBeLessThanOrEqual(1);
    },
  );

  it.each(['normal', 'wsjtx-lib'] as const)('filters flagged calls and keeps %s eligible for autocall', async allowed => {
    const { operator, pluginManager } = await createHarness({
      pluginConfigs: { 'watched-callsign-autocall': { enabled: true, settings: {} } },
      operatorPluginSettings: {
        'watched-callsign-autocall': { watchList: ['JA1AAA'], triggerMode: 'cq', workedCallsignSkipDays: 0 },
      },
    });
    const pack = createSlotPack(createSlotInfo(15_000), [{ message: 'CQ JA1AAA PM95' }]);
    for (const status of ['suspect', 'pending', 'unverified', allowed] as const) {
      if (status === 'wsjtx-lib') {
        delete pack.frames[0].reliability;
        delete pack.frames[0].confidence;
      } else {
        pack.frames[0].reliability = status === 'suspect' ? { status, reason: 'correction' } : { status };
      }
      await (pluginManager as any).handleSlotStart(createSlotInfo(30_000), pack);
      expect(operator.isTransmitting).toBe(status === allowed);
    }
  });

  it('prefers the higher-priority autocall plugin when multiple plugins match the same slot', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-callsign-autocall': {
          watchList: ['JA1AAA'],
          triggerMode: 'cq',
          autocallPriority: 100,
          workedCallsignSkipDays: 0,
        },
        'watched-novelty-autocall': {
          watchNewDxcc: true,
          triggerMode: 'cq',
          autocallPriority: 80,
        },
      },
      analyzeCallsign: async (callsign) => {
        if (callsign === 'DX1BBB') {
          return {
            callsign,
            isNewDxccEntity: true,
            dxccStatus: 'current',
            dxccEntity: 'Rare DX',
          };
        }
        return {
          callsign,
          isNewDxccEntity: false,
          dxccStatus: 'current',
        };
      },
    });

    const sourceSlotInfo = createSlotInfo(15_000);
    const slotInfo = createSlotInfo(30_000);
    const slotPack = createSlotPack(sourceSlotInfo, [
      { message: 'CQ DX1BBB OO01' },
      { message: 'CQ JA1AAA PM95' },
    ]);

    eventEmitter.emit('slotStart', slotInfo, slotPack);
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(true);
    expect(operator.getTransmitCycles()).toEqual([0]);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBe('JA1AAA');
  });

  it('triggers watched-novelty-autocall for a new DXCC and ignores deleted DXCC entities', async () => {
    const baseOptions = {
      pluginConfigs: {
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-novelty-autocall': {
          watchNewDxcc: true,
          triggerMode: 'cq',
          autocallPriority: 80,
        },
      },
    };

    const active = await createHarness({
      ...baseOptions,
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewDxccEntity: true,
        dxccStatus: 'current',
        dxccEntity: 'Fresh DX',
      }),
    });
    const activeSlot = createSlotInfo(30_000);
    active.eventEmitter.emit('slotStart', activeSlot, createSlotPack(activeSlot, [
      { message: 'CQ DX2CCC OJ11' },
    ]));
    await flushAsyncWork();
    expect(active.operator.isTransmitting).toBe(true);
    expect(active.pluginManager.getOperatorRuntimeStatus(active.operator.config.id).context?.targetCallsign).toBe('DX2CCC');

    const deleted = await createHarness({
      ...baseOptions,
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewDxccEntity: true,
        dxccStatus: 'deleted',
        dxccEntity: 'Deleted DX',
      }),
    });
    const deletedSlot = createSlotInfo(45_000);
    deleted.eventEmitter.emit('slotStart', deletedSlot, createSlotPack(deletedSlot, [
      { message: 'CQ DX3DDD OJ11' },
    ]));
    await flushAsyncWork();
    expect(deleted.operator.isTransmitting).toBe(false);
    expect(deleted.pluginManager.getOperatorRuntimeStatus(deleted.operator.config.id).context?.targetCallsign).toBeUndefined();
  });

  it('applies hard candidate filters before watched novelty autocall proposals', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'snr-filter': {
          enabled: true,
          settings: {
            minSNR: -10,
          },
        },
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-novelty-autocall': {
          watchNewDxcc: true,
          triggerMode: 'cq',
          autocallPriority: 80,
        },
      },
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewDxccEntity: true,
        dxccStatus: 'current',
        dxccEntity: 'Fresh DX',
      }),
    });

    const slotInfo = createSlotInfo(60_000);
    eventEmitter.emit('slotStart', slotInfo, createSlotPack(slotInfo, [
      { message: 'CQ DX4LOW OJ11', snr: -18 },
    ]));
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(false);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBeUndefined();
  });

  it('does not let weak novelty autocall overtake a higher-SNR normal candidate when SNR priority is enabled', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'snr-filter': {
          enabled: true,
          settings: {
            minSNR: -30,
            prioritizeHigherSNR: true,
          },
        },
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-novelty-autocall': {
          watchNewGrid: true,
          triggerMode: 'cq',
          autocallPriority: 80,
        },
      },
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewGrid: callsign === 'DX4LOW',
        dxccStatus: 'current',
      }),
    });

    const slotInfo = createSlotInfo(60_000);
    eventEmitter.emit('slotStart', slotInfo, createSlotPack(slotInfo, [
      { message: 'CQ DX4LOW OJ11', snr: -16 },
      { message: 'CQ JA1AAA PM95', snr: -3 },
    ]));
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(false);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBeUndefined();
  });

  it('allows novelty autocall when the new grid is also the highest-SNR candidate', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'snr-filter': {
          enabled: true,
          settings: {
            minSNR: -30,
            prioritizeHigherSNR: true,
          },
        },
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-novelty-autocall': {
          watchNewGrid: true,
          triggerMode: 'cq',
          autocallPriority: 80,
        },
      },
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewGrid: callsign === 'DX4HIGH',
        dxccStatus: 'current',
      }),
    });

    const slotInfo = createSlotInfo(75_000);
    eventEmitter.emit('slotStart', slotInfo, createSlotPack(slotInfo, [
      { message: 'CQ DX4HIGH OJ11', snr: -3 },
      { message: 'CQ JA1AAA PM95', snr: -16 },
    ]));
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(true);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBe('DX4HIGH');
  });

  it('ranks autocall proposals by source score before plugin priority when SNR priority is enabled', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'snr-filter': {
          enabled: true,
          settings: {
            minSNR: -30,
            prioritizeHigherSNR: true,
          },
        },
        'watched-callsign-autocall': { enabled: true, settings: {} },
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-callsign-autocall': {
          watchList: ['JA1AAA'],
          triggerMode: 'cq',
          autocallPriority: 10,
          workedCallsignSkipDays: 0,
        },
        'watched-novelty-autocall': {
          watchNewDxcc: true,
          triggerMode: 'cq',
          autocallPriority: 100,
        },
      },
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewDxccEntity: callsign === 'DX4LOW',
        dxccStatus: 'current',
      }),
    });

    const slotInfo = createSlotInfo(90_000);
    eventEmitter.emit('slotStart', slotInfo, createSlotPack(slotInfo, [
      { message: 'CQ DX4LOW OJ11', snr: -16 },
      { message: 'CQ JA1AAA PM95', snr: -3 },
    ]));
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(true);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBe('JA1AAA');
  });

  it('applies no-reply memory before watched novelty autocall proposals', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'no-reply-memory-filter': {
          enabled: true,
          settings: {},
        },
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-novelty-autocall': {
          watchNewDxcc: true,
          triggerMode: 'cq',
          autocallPriority: 80,
        },
      },
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewDxccEntity: true,
        dxccStatus: 'current',
        dxccEntity: 'Fresh DX',
      }),
    });

    await pluginManager.notifyQSOFail(operator.config.id, {
      targetCallsign: 'DX5MEM',
      reason: 'tx1_max_call_attempts',
      stage: 'TX1',
      unansweredTransmissions: 8,
      hadTargetReply: false,
    });
    await pluginManager.notifyQSOFail(operator.config.id, {
      targetCallsign: 'DX5MEM',
      reason: 'tx1_max_call_attempts',
      stage: 'TX1',
      unansweredTransmissions: 8,
      hadTargetReply: false,
    });

    const slotInfo = createSlotInfo(75_000);
    eventEmitter.emit('slotStart', slotInfo, createSlotPack(slotInfo, [
      { message: 'CQ DX5MEM OJ11', snr: -5 },
    ]));
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(false);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBeUndefined();
  });

  it('can auto-select an idle transmit frequency before accepting an autocall proposal', async () => {
    const observedCalls: Array<{
      slotId: string;
      minFreq?: number;
      maxFreq?: number;
      guardBandwidth?: number;
      additionalOccupiedFrequenciesHz?: readonly number[];
    }> = [];
    const { eventEmitter, operator } = await createHarness({
      operatorFrequency: 1000,
      pluginConfigs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'autocall-idle-frequency': {
          autoSelectIdleFrequency: true,
        },
        'watched-callsign-autocall': {
          watchList: ['JA1AAA'],
          triggerMode: 'cq',
          autocallPriority: 100,
          workedCallsignSkipDays: 0,
        },
      },
      findBestTransmitFrequency: (slotId, minFreq, maxFreq, guardBandwidth, additionalOccupiedFrequenciesHz) => {
        observedCalls.push({ slotId, minFreq, maxFreq, guardBandwidth, additionalOccupiedFrequenciesHz });
        return 1825;
      },
    });

    const sourceSlotInfo = createSlotInfo(75_000);
    const slotInfo = createSlotInfo(90_000);
    const slotPack = createSlotPack(sourceSlotInfo, [
      { message: 'CQ JA1AAA PM95', freq: 1100 },
      { message: 'CQ DX1BBB OO01', freq: 1500 },
    ]);

    eventEmitter.emit('slotStart', slotInfo, slotPack);
    await flushAsyncWork();

    expect(observedCalls).toEqual([{
      slotId: sourceSlotInfo.id,
      minFreq: 600,
      maxFreq: 2300,
      guardBandwidth: 100,
      additionalOccupiedFrequenciesHz: [],
    }]);
    expect(operator.config.frequency).toBe(1825);
    expect(operator.isTransmitting).toBe(true);
  });

  it('uses configured operator idle-frequency range when auto-selecting before autocall', async () => {
    const observedCalls: Array<{
      slotId: string;
      minFreq?: number;
      maxFreq?: number;
      guardBandwidth?: number;
      additionalOccupiedFrequenciesHz?: readonly number[];
    }> = [];
    const { eventEmitter, operator } = await createHarness({
      operatorFrequency: 1000,
      pluginConfigs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
      },
      idleFrequencyRange: { minHz: 1700, maxHz: 1900 },
      operatorPluginSettings: {
        'autocall-idle-frequency': {
          autoSelectIdleFrequency: true,
        },
        'watched-callsign-autocall': {
          watchList: ['JA1AAA'],
          triggerMode: 'cq',
          autocallPriority: 100,
          workedCallsignSkipDays: 0,
        },
      },
      findBestTransmitFrequency: (slotId, minFreq, maxFreq, guardBandwidth, additionalOccupiedFrequenciesHz) => {
        observedCalls.push({ slotId, minFreq, maxFreq, guardBandwidth, additionalOccupiedFrequenciesHz });
        return 1825;
      },
    });

    const sourceSlotInfo = createSlotInfo(75_000);
    const slotInfo = createSlotInfo(90_000);
    const slotPack = createSlotPack(sourceSlotInfo, [
      { message: 'CQ JA1AAA PM95', freq: 1100 },
      { message: 'CQ DX1BBB OO01', freq: 1500 },
    ]);

    eventEmitter.emit('slotStart', slotInfo, slotPack);
    await flushAsyncWork();

    expect(observedCalls).toEqual([{
      slotId: sourceSlotInfo.id,
      minFreq: 1700,
      maxFreq: 1900,
      guardBandwidth: 100,
      additionalOccupiedFrequenciesHz: [],
    }]);
    expect(operator.config.frequency).toBe(1825);
    expect(operator.isTransmitting).toBe(true);
  });

  it('passes other operator audio offsets as occupied frequencies when auto-selecting', async () => {
    const observedCalls: Array<{
      slotId: string;
      additionalOccupiedFrequenciesHz?: readonly number[];
    }> = [];
    const recommendations = [1825, 2250];
    const { eventEmitter, operators } = await createMultiOperatorHarness({
      findBestTransmitFrequency: (slotId, _minFreq, _maxFreq, _guardBandwidth, additionalOccupiedFrequenciesHz) => {
        observedCalls.push({ slotId, additionalOccupiedFrequenciesHz });
        return recommendations.shift();
      },
    });

    const sourceSlotInfo = createSlotInfo(75_000);
    const slotInfo = createSlotInfo(90_000);
    const slotPack = createSlotPack(sourceSlotInfo, [
      { message: 'CQ JA1AAA PM95', freq: 1100 },
      { message: 'CQ JA2BBB PM96', freq: 1500 },
    ]);

    eventEmitter.emit('slotStart', slotInfo, slotPack);
    await flushAsyncWork();

    expect(observedCalls).toEqual([
      {
        slotId: sourceSlotInfo.id,
        additionalOccupiedFrequenciesHz: [1200],
      },
      {
        slotId: sourceSlotInfo.id,
        additionalOccupiedFrequenciesHz: [1825],
      },
    ]);
    expect(operators.map((operator) => operator.config.frequency)).toEqual([1825, 2250]);
    expect(operators.every((operator) => operator.isTransmitting)).toBe(true);
  });

  it('rejects watched autocall proposals when a directed CQ modifier excludes my station identity', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-callsign-autocall': {
          watchList: ['K1ABC'],
          triggerMode: 'cq',
          autocallPriority: 100,
          workedCallsignSkipDays: 0,
        },
      },
    });

    const slotInfo = createSlotInfo(75_000);
    const slotPack = createSlotPack(slotInfo, [
      { message: 'CQ EU K1ABC FN31', freq: 1100 },
    ]);

    eventEmitter.emit('slotStart', slotInfo, slotPack);
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(false);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBeUndefined();
  });

  it('treats CQ DX as intercontinental-only for watched autocall proposals', async () => {
    const sameContinent = await createHarness({
      pluginConfigs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-callsign-autocall': {
          watchList: ['JA1AAA'],
          triggerMode: 'cq',
          autocallPriority: 100,
          workedCallsignSkipDays: 0,
        },
      },
    });

    const sameSlot = createSlotInfo(75_000);
    sameContinent.eventEmitter.emit('slotStart', sameSlot, createSlotPack(sameSlot, [
      { message: 'CQ DX JA1AAA PM95', freq: 1100 },
    ]));
    await flushAsyncWork();

    expect(sameContinent.operator.isTransmitting).toBe(false);
    expect(sameContinent.pluginManager.getOperatorRuntimeStatus(sameContinent.operator.config.id).context?.targetCallsign).toBeUndefined();

    const intercontinental = await createHarness({
      pluginConfigs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-callsign-autocall': {
          watchList: ['K1ABC'],
          triggerMode: 'cq',
          autocallPriority: 100,
          workedCallsignSkipDays: 0,
        },
      },
    });

    const dxSlot = createSlotInfo(90_000);
    intercontinental.eventEmitter.emit('slotStart', dxSlot, createSlotPack(dxSlot, [
      { message: 'CQ DX K1ABC FN31', freq: 1100 },
    ]));
    await flushAsyncWork();

    expect(intercontinental.operator.isTransmitting).toBe(true);
    expect(intercontinental.pluginManager.getOperatorRuntimeStatus(intercontinental.operator.config.id).context?.targetCallsign).toBe('K1ABC');
  });

  it('conservatively rejects watched novelty autocall on unsupported activity modifiers', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'watched-novelty-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-novelty-autocall': {
          watchNewDxcc: true,
          triggerMode: 'cq',
          autocallPriority: 80,
        },
      },
      analyzeCallsign: async (callsign) => ({
        callsign,
        isNewDxccEntity: true,
        dxccStatus: 'current',
        dxccEntity: 'Fresh DX',
      }),
    });

    const slotInfo = createSlotInfo(105_000);
    eventEmitter.emit('slotStart', slotInfo, createSlotPack(slotInfo, [
      { message: 'CQ POTA DX2CCC OJ11' },
    ]));
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(false);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBeUndefined();
  });

  it('uses the matched decode slot to choose the reply cycle for autocall proposals', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      pluginConfigs: {
        'watched-callsign-autocall': { enabled: true, settings: {} },
      },
      operatorPluginSettings: {
        'watched-callsign-autocall': {
          watchList: ['JA1AAA'],
          triggerMode: 'cq',
          autocallPriority: 100,
          workedCallsignSkipDays: 0,
        },
      },
    });

    const decodeSlot = createSlotInfo(60_000);
    const currentSlot = createSlotInfo(75_000);
    const previousSlotPack = createSlotPack(decodeSlot, [
      { message: 'CQ JA1AAA PM95', freq: 1100 },
    ]);

    eventEmitter.emit('slotStart', currentSlot, previousSlotPack);
    await flushAsyncWork();

    expect(operator.isTransmitting).toBe(true);
    expect(operator.getTransmitCycles()).toEqual([decodeSlot.cycleNumber === 0 ? 1 : 0]);
    expect(pluginManager.getOperatorRuntimeStatus(operator.config.id).context?.targetCallsign).toBe('JA1AAA');
  });

  it('enriches parsed messages with operator-specific logbook analysis before standard-qso selects a target', async () => {
    const { eventEmitter, operator, pluginManager } = await createHarness({
      startOperator: true,
      autoReplyToCQ: true,
      analyzeCallsign: async (callsign) => {
        if (callsign === 'DX9NEW') {
          return {
            callsign,
            isNewDxccEntity: true,
            isNewCallsign: true,
            dxccStatus: 'current',
            dxccEntity: 'Rare DX',
          };
        }
        return {
          callsign,
          isNewDxccEntity: false,
          isNewCallsign: false,
          dxccStatus: 'current',
          dxccEntity: 'Worked DX',
        };
      },
    });

    const slotInfo = createSlotInfo(60_000);
    const slotPack = createSlotPack(slotInfo, [
      { message: 'CQ OLD1AA PM95', snr: -8, freq: 1200 },
      { message: 'CQ DX9NEW QL22', snr: -12, freq: 1300 },
    ]);

    eventEmitter.emit('slotStart', slotInfo, slotPack);
    await flushAsyncWork();

    const runtimeStatus = pluginManager.getOperatorRuntimeStatus(operator.config.id);
    expect(runtimeStatus.currentSlot).toBe('TX1');
    expect(runtimeStatus.context?.targetCallsign).toBe('DX9NEW');
  });
});
