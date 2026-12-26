import { describe, expect, it } from 'vitest';
import { hasEnabledAutoCallCandidate } from '../../plugins/pluginUsageState';
import type { PluginStatus } from '@tx5dr/contracts';
import {
  getActiveTransmitControlPlugins,
  getPausedTransmitControlPlugins,
  hasActiveTransmitControlPlugin,
  hasAutoCallEntry,
} from './radioOperatorAutomation';

function createPlugin(overrides: Partial<PluginStatus>): PluginStatus {
  return {
    name: 'test-plugin',
    type: 'utility',
    version: '1.0.0',
    isBuiltIn: false,
    loaded: true,
    enabled: true,
    instanceScope: 'operator',
    autoDisabled: false,
    errorCount: 0,
    permissions: [],
    ...overrides,
  };
}

describe('RadioOperator auto-call indicator', () => {
  it('keeps the decode warning for enabled candidate plugins even when paused', () => {
    const candidate = createPlugin({
      permissions: ['operator:transmit-control'],
      capabilities: ['auto_call_control', 'auto_call_candidate'],
      autoCallEnabledOperatorIds: ['op1'],
    });
    expect(hasEnabledAutoCallCandidate([])).toBe(false);
    expect(hasEnabledAutoCallCandidate([candidate])).toBe(true);
    expect(hasEnabledAutoCallCandidate([
      { ...candidate, pausedOperatorIds: ['op1'], autoCallEnabledOperatorIds: [] },
    ])).toBe(true);
    expect(hasEnabledAutoCallCandidate([
      { ...candidate, loaded: false }, { ...candidate, enabled: false }, { ...candidate, autoDisabled: true },
      { ...candidate, capabilities: ['auto_call_execution'] },
    ])).toBe(false);
  });

  it('hides unavailable plugins but keeps settings reachable before auto-call starts', () => {
    const plugin = createPlugin({
      permissions: ['operator:transmit-control'],
      capabilities: ['auto_call_control'],
    });
    expect(hasAutoCallEntry([], 'op1')).toBe(false);
    expect(hasAutoCallEntry([
      { ...plugin, enabled: false },
      { ...plugin, loaded: false },
      { ...plugin, autoDisabled: true },
      { ...plugin, type: 'strategy', assignedOperatorIds: ['op2'] },
      createPlugin({}),
    ], 'op1')).toBe(false);
    expect(hasAutoCallEntry([plugin], 'op1')).toBe(true);
  });

  it('turns on only for transmit-control plugins enabled for the operator', () => {
    expect(hasActiveTransmitControlPlugin([
      createPlugin({
        permissions: ['operator:transmit-control'],
        capabilities: ['auto_call_control'],
        autoCallEnabledOperatorIds: ['operator-1'],
      }),
    ], 'operator-1')).toBe(true);

    expect(hasActiveTransmitControlPlugin([
      createPlugin({
        permissions: ['operator:transmit-control'],
        capabilities: ['auto_call_control'],
        autoCallEnabledOperatorIds: ['operator-2'],
      }),
    ], 'operator-1')).toBe(false);

    expect(hasActiveTransmitControlPlugin([
      createPlugin({
        permissions: ['network'],
        autoCallEnabledOperatorIds: ['operator-1'],
      }),
    ], 'operator-1')).toBe(false);
  });

  it('returns active transmit-control plugin list for summaries', () => {
    const activePlugin = createPlugin({
      name: 'active-autocall',
      permissions: ['operator:transmit-control'],
      capabilities: ['auto_call_control'],
      autoCallEnabledOperatorIds: ['operator-1'],
    });
    const plugins = [
      activePlugin,
      createPlugin({
        name: 'other-operator',
        permissions: ['operator:transmit-control'],
        capabilities: ['auto_call_control'],
        autoCallEnabledOperatorIds: ['operator-2'],
      }),
      createPlugin({
        name: 'no-permission',
        permissions: ['network'],
        autoCallEnabledOperatorIds: ['operator-1'],
      }),
    ];

    expect(getActiveTransmitControlPlugins(plugins, 'operator-1')).toEqual([activePlugin]);
  });

  it('excludes paused transmit-control plugins from active summaries', () => {
    const pausedPlugin = createPlugin({
      name: 'paused-autocall',
      permissions: ['operator:transmit-control'],
      capabilities: ['auto_call_control'],
      autoCallEnabledOperatorIds: ['operator-1'],
      pausedOperatorIds: ['operator-1'],
    });

    expect(getActiveTransmitControlPlugins([pausedPlugin], 'operator-1')).toEqual([]);
    expect(hasActiveTransmitControlPlugin([pausedPlugin], 'operator-1')).toBe(false);
    expect(getPausedTransmitControlPlugins([pausedPlugin], 'operator-1')).toEqual([pausedPlugin]);
  });

  it('does not classify an integration with operator commands as an auto-call plugin', () => {
    const udpIntegration = createPlugin({
      name: 'qso-udp-broadcast',
      permissions: ['network', 'operator:transmit-control'],
      autoCallEnabledOperatorIds: ['operator-1'],
      pausedOperatorIds: ['operator-1'],
    });

    expect(getActiveTransmitControlPlugins([udpIntegration], 'operator-1')).toEqual([]);
    expect(getPausedTransmitControlPlugins([udpIntegration], 'operator-1')).toEqual([]);
  });
});
