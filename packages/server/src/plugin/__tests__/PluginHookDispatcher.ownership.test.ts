import { describe, expect, it, vi } from 'vitest';
import { OperatorScopedSlotPackProjectionService } from '../../websocket/OperatorScopedSlotPackProjectionService.js';
import { SlotPackSchema, type ParsedFT8Message } from '@tx5dr/contracts';
import type { RuntimePluginContext } from '@tx5dr/plugin-api';
import { PluginHookDispatcher } from '../PluginHookDispatcher.js';
import type { PluginInstance } from '../types.js';

function candidate(callsign: string): ParsedFT8Message {
  return {
    snr: -10,
    dt: 0.1,
    df: 1_200,
    rawMessage: `CQ ${callsign} PM95`,
    message: {
      type: 'cq',
      senderCallsign: callsign,
      grid: 'PM95',
    },
    slotId: 'slot-1',
    timestamp: 1,
    logbookAnalysis: { callsign },
  } as ParsedFT8Message;
}

function pluginInstance(
  name: string,
  onFilterCandidates: NonNullable<NonNullable<PluginInstance['plugin']['definition']['hooks']>['onFilterCandidates']>,
): PluginInstance {
  const context = {} as RuntimePluginContext;
  return {
    plugin: {
      definition: {
        name,
        version: '1.0.0',
        type: 'utility',
        hooks: { onFilterCandidates },
      },
      isBuiltIn: false,
    },
    scope: { kind: 'operator', operatorId: 'operator-1' },
    ctx: context,
    rawCtx: context,
    generation: name === 'first' ? 1 : 2,
    lifecycle: 'active',
    lifecycleTail: Promise.resolve(),
    desiredLifecycle: 'active',
    lifecycleRevision: 1,
    enabled: true,
    errorCounts: new Map(),
    autoDisabled: false,
  };
}

describe('PluginHookDispatcher data ownership', () => {
  it('rejects activity proposals after pause, reload or a change of permitted tokens', async () => {
    const source = pluginInstance('activity', rows => rows);
    const def = source.plugin.definition;
    def.autoCallActivityTokens = ['WWA'];
    def.isAutoCallEnabled = () => true;
    def.hooks!.onAutoCallCandidate = () => ({ callsign: 'JA1AAA' });
    let active = [source];
    const dispatcher = new PluginHookDispatcher(() => active, () => undefined, vi.fn());
    const row = candidate('JA1AAA');
    if (row.message.type !== 'cq') throw Error('Expected CQ');
    row.message.flag = 'WWA';
    const [proposal] = await dispatcher.dispatchAutoCallCandidates('operator-1', {
      id: 'tx', startMs: 15000, phaseMs: 0, driftMs: 0, cycleNumber: 1, utcSeconds: 15, mode: 'FT8',
    }, [row], instance => instance.ctx);
    const current = proposal!.activityCurrent!;
    expect(current(row)).toBe(true);
    active = [];
    expect(current(row)).toBe(false);
    active = [{ ...source, generation: source.generation + 1 }];
    expect(current(row)).toBe(false);
    active = [source];
    def.autoCallActivityTokens = ['POTA'];
    expect(current(row)).toBe(false);
  });

  it('projects only matching RX senders and strips stale tags on replay', async () => {
    const source = pluginInstance('demo', rows => rows);
    source.plugin.definition.hooks!.onDecodeAnnotations = (rows, scope) => {
      if (scope.mode !== 'FT8' || rows.length !== 2) return [];
      return [{ callsign: 'JA1AAA', label: 'DX', worked: false }];
    };
    let active = [source];
    const service = new OperatorScopedSlotPackProjectionService({
      pluginDispatcher: new PluginHookDispatcher(() => active, () => undefined, vi.fn()),
      callsignTracker: { getGrid: () => undefined } as never,
      logManager: { getOperatorLogBook: async () => null } as never,
    });
    const pack = SlotPackSchema.parse({
      slotId: 's', startMs: 0, endMs: 15000, frequencyContext: { band: '20m', mode: 'FT8' },
      frames: ['CQ JA1AAA PM95', 'JA1AAA K1ABC -10', 'CQ JA1AAA PM95']
        .map((message, i) => ({ message, snr: i === 2 ? -999 : -10, dt: 0, freq: 1200 })),
    });
    const result = SlotPackSchema.parse(await service.projectSlotPack(pack, 'operator-1'));
    expect(result.frames.map(row => row.decodeAnnotations)).toEqual([
      [{ callsign: 'JA1AAA', pluginName: 'demo', label: 'DX' }], undefined, undefined,
    ]);
    expect(result.frames[0]!.decodeStyle?.worked).toBe(false);
    expect(pack.frames[0]!.decodeAnnotations).toBeUndefined();
    for (const operator of [null, 'operator-2']) {
      expect((await service.projectSlotPack(result, operator)).frames).toEqual(pack.frames);
    }
    active = [];
    expect((await service.projectSlotPack(result, 'operator-1')).frames).toEqual(pack.frames);
  });

  it('isolates, ranks and bounds annotations by sender and assigns ownership', async () => {
    const first = pluginInstance('first', rows => rows);
    const second = pluginInstance('second', rows => rows);
    first.plugin.definition.hooks!.onDecodeAnnotations = rows => {
      rows[0]!.rawMessage = 'changed';
      return ['low', 'top', 'bad\nlabel'].map(label => ({ callsign: 'ja1aaa', label, pluginName: 'fake' }));
    };
    second.plugin.definition.hooks!.onDecodeAnnotations = () => [
      { callsign: 'JA1AAA', label: ' top ', priority: 5, worked: false },
      { callsign: 'JA1AAA', label: 'next', priority: 1 },
    ];
    const dispatcher = new PluginHookDispatcher(() => [first, second], () => undefined, vi.fn());
    const rows = [{ ...candidate('JA1AAA'), messageId: '0' }];
    const result = await dispatcher.dispatchDecodeAnnotations('operator-1', rows, '20m');
    expect(rows[0]!.rawMessage).toContain('CQ');
    expect(result.get('0')?.decodeStyle?.worked).toBe(false);
    expect(result.get('0')?.decodeAnnotations).toMatchObject([
      { label: 'top', pluginName: 'second' }, { label: 'next' },
    ]);
    expect((await dispatcher.dispatchDecodeAnnotations('other', rows, '20m')).size).toBe(0);
  });

  it('retains the exact failure streak and ignores late successes after automatic disable', async () => {
    let attempt = 0;
    let finishLate!: (value: ParsedFT8Message[]) => void;
    const instance = pluginInstance('first', () => {
      attempt += 1;
      if (attempt === 1) return new Promise((resolve) => { finishLate = resolve; });
      if (attempt === 3) return [];
      throw new Error(`failure-${attempt} token=private-token`);
    });
    const disabled = vi.fn();
    const onError = vi.fn();
    const dispatcher = new PluginHookDispatcher(() => [instance], () => undefined, disabled, undefined, onError);
    const run = () => dispatcher.dispatchFilterCandidates('operator-1', [], () => instance.ctx);
    const late = run();
    // One failure, a successful reset, then a new five-error streak.
    for (let i = 0; i < 7; i += 1) await run();
    const info = instance.autoDisableInfo;
    expect(disabled).toHaveBeenCalledTimes(1);
    expect(info?.reason).toBe('consecutive-errors');
    expect(info?.errors.map((entry) => entry.message)).toEqual([4, 5, 6, 7, 8].map((n) => `failure-${n} token=<redacted>`));
    expect(onError).toHaveBeenCalledTimes(6);
    finishLate([]);
    await late;
    expect(instance.autoDisabled).toBe(true);
    expect(instance.autoDisableInfo).toEqual(info);
    expect(instance.errorCounts.get('onFilterCandidates')).toBe(5);
  });
  it('lets pipeline mutations flow forward without mutating host input', async () => {
    let secondInput: ParsedFT8Message[] | undefined;
    const first = pluginInstance('first', (candidates) => {
      candidates[0]!.logbookAnalysis!.callsign = 'MUTATED';
      return candidates;
    });
    const second = pluginInstance('second', (candidates) => {
      secondInput = candidates;
      return candidates;
    });
    const dispatcher = new PluginHookDispatcher(
      () => [first, second],
      () => undefined,
      () => {},
    );
    const input = [candidate('JA1AAA')];

    const output = await dispatcher.dispatchFilterCandidates(
      'operator-1', input, (instance) => instance.ctx,
    );

    expect(input[0]!.logbookAnalysis!.callsign).toBe('JA1AAA');
    expect(secondInput).not.toBe(output);
    expect(secondInput?.[0]).not.toBe(output[0]);
    expect(output[0]!.logbookAnalysis!.callsign).toBe('MUTATED');
  });

  it('discards mutations when a pipeline plugin returns an invalid value', async () => {
    const invalid = pluginInstance('first', (candidates) => {
      candidates[0]!.logbookAnalysis!.callsign = 'MUTATED';
      return null as unknown as ParsedFT8Message[];
    });
    const dispatcher = new PluginHookDispatcher(
      () => [invalid],
      () => undefined,
      () => {},
    );
    const input = [candidate('JA1AAA')];

    const output = await dispatcher.dispatchFilterCandidates(
      'operator-1', input, (instance) => instance.ctx,
    );

    expect(input[0]!.logbookAnalysis!.callsign).toBe('JA1AAA');
    expect(output[0]!.logbookAnalysis!.callsign).toBe('JA1AAA');
  });
});
