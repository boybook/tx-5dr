import { describe, expect, it } from 'vitest';
import type { PluginStatus } from '@tx5dr/contracts';
import {
  getAutoCallPriorityOrder,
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

  it('keeps passive functionality active with optional calling off, even under restricted strategies', () => {
    const passive = watchPlugin({ autoCallEnabledOperatorIds: undefined });
    for (const strategyFeatures of [undefined, { targetQueue: 1 as const }, { manualInitiation: 1 as const }]) {
      expect(getPluginUsageState(passive, 'op-1', { strategyFeatures })).toEqual({ state: 'active', reason: 'running' });
    }
    expect(getPluginUsageState(switchPlugin(), 'op-1').state).toBe('active');
    expect(getPluginUsageState(watchPlugin(), null).state).toBe('unassigned');
  });

  it('honors explicit hints only for their own operator or global scope', () => {
    const hint = { messageKey: 'intro.pendingHint' };
    const watch = watchPlugin({ setupRequirements: [{ ...hint, operatorId: 'op-2' }] });
    expect(getPluginUsageState(watch, 'op-1').state).toBe('active');
    expect(getPluginUsageState(watch, 'op-2')).toEqual({ state: 'pending', reason: 'setup-required', ...hint });
    expect(getPluginUsageState(plugin({ instanceScope: 'global', setupRequirements: [hint] }), null).state).toBe('pending');
    expect(getPluginUsageState({ ...watch, pausedOperatorIds: ['op-2'] }, 'op-2').state).toBe('paused');
    expect(getPluginUsageState({ ...watch, enabled: false }, 'op-2').state).toBe('off');
  });

  it('reports only the affected automatic calling capability', () => {
    const context = { strategyFeatures: { targetQueue: 1 as const } };
    expect(getPluginUsageState(watchPlugin(), 'op-1', context).state).toBe('limited');
    expect(getPluginUsageState(switchPlugin(), 'op-1', context).state).toBe('limited');
    const scheduler = watchPlugin({ capabilities: ['auto_call_control'] });
    expect(getPluginUsageState(scheduler, 'op-1', context).state).toBe('active');
    expect(getPluginUsageState(scheduler, 'op-1', { strategyFeatures: { manualInitiation: 1 } }))
      .toEqual({ state: 'limited', reason: 'manual-initiation-strategy' });
  });
});

describe('getAutoCallPriorityOrder', () => {
  it('orders enabled candidate plugins by their priority setting', () => {
    const order = getAutoCallPriorityOrder([
      watchPlugin({ name: 'grid' }),
      watchPlugin({ name: 'callsign' }),
      watchPlugin({ name: 'off', enabled: false }),
      watchPlugin({ name: 'passive', autoCallEnabledOperatorIds: ['op-2'] }),
      watchPlugin({ name: 'paused', pausedOperatorIds: ['op-1'] }),
      watchPlugin({ name: 'fixed', settings: {
        autocallPriority: { type: 'number', label: 'priority', default: 95, hidden: true, scope: 'operator' },
      } }),
      watchPlugin({ name: 'opaque', settings: {} }),
      switchPlugin(),
    ], 'op-1', { grid: { autocallPriority: 90 }, fixed: { autocallPriority: 1 } });
    expect(order.map((entry) => [entry.plugin.name, entry.priority])).toEqual([
      ['callsign', 100],
      ['fixed', 95],
      ['grid', 90],
      ['opaque', null],
    ]);
  });
});

describe('plugin settings page', () => {
  it('uses declared utility placement independently from active calling and pause controls', () => {
    const helper = watchPlugin({ settingsCategory: 'assistant', isBuiltIn: false });
    expect(getPluginSettingsPage(helper)).toBe('plugins_assistant');
    expect(getPluginSettingsPage({ ...helper, isBuiltIn: true })).toBe('plugins_assistant');
    expect(getPluginSettingsPage({ ...helper, type: 'strategy' })).toBe('plugins_automation');
    expect(getPluginSettingsPage({ ...helper, settingsCategory: 'integration' })).toBe('plugins_other');
    expect(getPluginSettingsPage(plugin({ settingsCategory: 'automation' }))).toBe('plugins_automation');
    expect(getAutoCallPriorityOrder([helper], 'op-1', {})).toHaveLength(1);
    expect(getPluginUsageState({ ...helper, pausedOperatorIds: ['op-1'] }, 'op-1').state).toBe('paused');
  });

  it('places plugins by type, capabilities and permissions', () => {
    expect(getPluginSettingsPage(plugin({ type: 'strategy' }))).toBe('plugins_automation');
    expect(getPluginSettingsPage(watchPlugin())).toBe('plugins_automation');
    expect(getPluginSettingsPage(plugin({ capabilities: ['candidate_filter'] }))).toBe('plugins_automation');
    expect(getPluginSettingsPage(plugin({ permissions: ['radio:read', 'radio:control'] }))).toBe('plugins_automation');
    // Transmit-control permission alone (e.g. remote control from other software) is not automation.
    expect(getPluginSettingsPage(plugin({ permissions: ['network', 'operator:transmit-control'] }))).toBe('plugins_other');
    expect(getPluginSettingsPage(plugin({ permissions: ['logbook:sync'] }))).toBe('plugins_other');
  });

  it('groups plugins within each page', () => {
    expect(getPluginAutomationGroup(watchPlugin())).toBe('autocall');
    expect(getPluginAutomationGroup(switchPlugin())).toBe('autocall');
    expect(getPluginAutomationGroup(plugin({ capabilities: ['candidate_scoring'] }))).toBe('selection');
    expect(getPluginAutomationGroup(plugin({ permissions: ['radio:control'] }))).toBe('radio');
    expect(getPluginAutomationGroup(watchPlugin({ isBuiltIn: false }))).toBe('community');
    expect(getPluginOtherGroup(plugin({ permissions: ['network', 'logbook:sync'] }))).toBe('logSync');
    expect(getPluginOtherGroup(plugin({ permissions: ['network'] }))).toBe('integration');
    expect(getPluginOtherGroup(plugin())).toBe('other');
  });
});
