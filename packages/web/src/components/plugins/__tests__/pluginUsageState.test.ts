import { describe, expect, it } from 'vitest';
import type { PluginStatus } from '@tx5dr/contracts';
import {
  getAutoCallPriorityOrder,
  getPluginActivationSwitch,
  getPluginUsageState,
} from '../pluginUsageState';
import {
  getPluginAutomationGroup,
  getPluginOtherGroup,
  getPluginSettingsPage,
} from '../pluginSettingsPage';

function plugin(overrides: Partial<PluginStatus> = {}): PluginStatus {
  return {
    name: 'probe',
    type: 'utility',
    version: '1.0.0',
    isBuiltIn: true,
    loaded: true,
    enabled: true,
    instanceScope: 'operator',
    autoDisabled: false,
    errorCount: 0,
    ...overrides,
  };
}

const watchPlugin = (overrides: Partial<PluginStatus> = {}) => plugin({
  name: 'watch',
  permissions: ['operator:transmit-control'],
  capabilities: ['auto_call_control', 'auto_call_candidate'],
  autoCallEnabledOperatorIds: ['op-1'],
  settings: {
    watchList: { type: 'string[]', default: [], label: 'watchList', scope: 'operator' },
    autocallPriority: { type: 'number', default: 100, label: 'autocallPriority', scope: 'operator' },
  },
  ...overrides,
});

const switchPlugin = (overrides: Partial<PluginStatus> = {}) => plugin({
  name: 'idle-frequency',
  capabilities: ['auto_call_execution'],
  settings: {
    autoSelect: { type: 'boolean', default: false, label: 'autoSelect', scope: 'operator' },
    minHz: { type: 'number', default: 300, label: 'minHz', scope: 'operator' },
  },
  ...overrides,
});

describe('getPluginUsageState', () => {
  it('reports a disabled or auto-disabled plugin as off', () => {
    expect(getPluginUsageState(watchPlugin({ enabled: false }), 'op-1')).toEqual({ state: 'off', reason: 'not-enabled' });
    expect(getPluginUsageState(watchPlugin({ autoDisabled: true }), 'op-1')).toEqual({ state: 'off', reason: 'auto-disabled' });
  });

  it('uses the strategy assignment for QSO workflows', () => {
    const strategy = plugin({ type: 'strategy', enabled: true, assignedOperatorIds: ['op-1'] });
    expect(getPluginUsageState(strategy, 'op-1').state).toBe('active');
    expect(getPluginUsageState(strategy, 'op-2').state).toBe('off');
  });

  it('follows the Host-published armed state of auto-call plugins', () => {
    expect(getPluginUsageState(watchPlugin(), 'op-1')).toEqual({ state: 'active', reason: 'running' });
    expect(getPluginUsageState(watchPlugin(), 'op-2')).toEqual({ state: 'pending', reason: 'auto-call-not-armed' });
    expect(getPluginUsageState(watchPlugin({ autoCallEnabledOperatorIds: undefined }), 'op-1').state).toBe('pending');
    // With no operator yet, a per-operator plugin has no one to work for.
    expect(getPluginUsageState(watchPlugin(), null)).toEqual({ state: 'pending', reason: 'no-operator' });
  });

  it('puts paused before the strategy and armed checks', () => {
    const paused = watchPlugin({ pausedOperatorIds: ['op-1'], autoCallEnabledOperatorIds: undefined });
    expect(getPluginUsageState(paused, 'op-1', { strategyFeatures: { targetQueue: 1 } }))
      .toEqual({ state: 'paused', reason: 'paused' });
  });

  it('blocks candidate and execution plugins under a target-queue workflow', () => {
    const context = { strategyFeatures: { targetQueue: 1 as const } };
    expect(getPluginUsageState(watchPlugin(), 'op-1', context)).toEqual({ state: 'blocked', reason: 'target-queue-strategy' });
    expect(getPluginUsageState(switchPlugin(), 'op-1', { ...context, operatorSettings: { autoSelect: true } }).state)
      .toBe('blocked');
    // A transmit-control plugin that only starts the operator's own automation is not a candidate source.
    const scheduler = watchPlugin({ capabilities: ['auto_call_control'] });
    expect(getPluginUsageState(scheduler, 'op-1', context).state).toBe('active');
  });

  it('blocks transmit-control plugins under a manual-initiation workflow', () => {
    const scheduler = watchPlugin({ capabilities: ['auto_call_control'] });
    expect(getPluginUsageState(scheduler, 'op-1', { strategyFeatures: { manualInitiation: 1 } }))
      .toEqual({ state: 'blocked', reason: 'manual-initiation-strategy' });
  });

  it('reports a plugin with its activation switch off as pending', () => {
    expect(getPluginUsageState(switchPlugin(), 'op-1', { operatorSettings: {} }))
      .toEqual({ state: 'pending', reason: 'switch-off', settingKey: 'autoSelect' });
    expect(getPluginUsageState(switchPlugin(), 'op-1', { operatorSettings: { autoSelect: true } }).state).toBe('active');
  });

  it('treats unknown setting values as active', () => {
    expect(getPluginUsageState(switchPlugin(), 'op-1').state).toBe('active');
    const globalSwitch = plugin({
      instanceScope: 'global',
      settings: { enabled: { type: 'boolean', default: false, label: 'enabled', scope: 'global' } },
    });
    expect(getPluginUsageState(globalSwitch, null).state).toBe('active');
    expect(getPluginUsageState(globalSwitch, null, { globalSettings: {} }).state).toBe('pending');
  });
});

describe('getPluginActivationSwitch', () => {
  it('ignores a boolean that reveals other fields', () => {
    const modeToggle = plugin({
      settings: {
        perBand: { type: 'boolean', default: false, label: 'perBand', scope: 'operator' },
        rules: { type: 'string[]', default: [], label: 'rules', scope: 'operator', visibleWhen: { setting: 'perBand', notEquals: true } },
      },
    });
    expect(getPluginActivationSwitch(modeToggle)).toBeNull();
  });

  it('needs the first editable setting to be a boolean defaulting to false', () => {
    const threshold = plugin({
      settings: {
        overview: { type: 'info', default: '', label: 'overview', scope: 'global' },
        minSnr: { type: 'number', default: -15, label: 'minSnr', scope: 'global' },
        prioritize: { type: 'boolean', default: false, label: 'prioritize', scope: 'global' },
      },
    });
    expect(getPluginActivationSwitch(threshold)).toBeNull();
    expect(getPluginActivationSwitch(switchPlugin())?.key).toBe('autoSelect');
  });
});

describe('getAutoCallPriorityOrder', () => {
  it('orders enabled candidate plugins by their priority setting', () => {
    const order = getAutoCallPriorityOrder([
      watchPlugin({ name: 'grid' }),
      watchPlugin({ name: 'callsign' }),
      watchPlugin({ name: 'off', enabled: false }),
      plugin({ name: 'opaque', capabilities: ['auto_call_candidate'] }),
      switchPlugin(),
    ], { grid: { autocallPriority: 90 } });
    expect(order.map((entry) => [entry.plugin.name, entry.priority])).toEqual([
      ['callsign', 100],
      ['grid', 90],
      ['opaque', null],
    ]);
  });
});

describe('plugin settings page', () => {
  it('places plugins by type, capabilities and permissions', () => {
    expect(getPluginSettingsPage(plugin({ type: 'strategy' }))).toBe('plugins_automation');
    expect(getPluginSettingsPage(watchPlugin())).toBe('plugins_automation');
    expect(getPluginSettingsPage(plugin({ capabilities: ['candidate_filter'] }))).toBe('plugins_automation');
    expect(getPluginSettingsPage(plugin({ capabilities: ['message_highlight'] }))).toBe('plugins_automation');
    expect(getPluginSettingsPage(plugin({ permissions: ['radio:read', 'radio:control'] }))).toBe('plugins_automation');
    // Transmit-control permission alone (e.g. remote control from other software) is not automation.
    expect(getPluginSettingsPage(plugin({ permissions: ['network', 'operator:transmit-control'] }))).toBe('plugins_other');
    expect(getPluginSettingsPage(plugin({ permissions: ['logbook:sync'] }))).toBe('plugins_other');
  });

  it('groups plugins within each page', () => {
    expect(getPluginAutomationGroup(watchPlugin())).toBe('autocall');
    expect(getPluginAutomationGroup(switchPlugin())).toBe('autocall');
    expect(getPluginAutomationGroup(plugin({ capabilities: ['candidate_scoring'] }))).toBe('selection');
    expect(getPluginAutomationGroup(plugin({ capabilities: ['message_highlight'] }))).toBe('display');
    expect(getPluginAutomationGroup(plugin({ permissions: ['radio:control'] }))).toBe('radio');
    expect(getPluginAutomationGroup(watchPlugin({ isBuiltIn: false }))).toBe('community');
    expect(getPluginOtherGroup(plugin({ permissions: ['network', 'logbook:sync'] }))).toBe('logSync');
    expect(getPluginOtherGroup(plugin({ permissions: ['network'] }))).toBe('integration');
    expect(getPluginOtherGroup(plugin())).toBe('other');
  });
});
