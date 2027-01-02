import type { PluginStatus, StrategyFeatures } from '@tx5dr/contracts';
import { isTransmitControlPlugin } from '../radio/operators/radioOperatorAutomation';

/** Host setup hints describe the whole plugin. Strategy limits only affect automatic calling. */
export type PluginUsage = {
  state: 'off' | 'active' | 'paused' | 'limited' | 'unassigned';
  reason: 'not-enabled' | 'auto-disabled' | 'strategy-selected' | 'strategy-not-selected'
    | 'paused' | 'target-queue-strategy' | 'manual-initiation-strategy' | 'no-operator' | 'running';
} | {
  state: 'pending';
  reason: 'setup-required';
  messageKey: string;
};

export type PluginUsageState = PluginUsage['state'];

export function getPluginUsageState(
  plugin: PluginStatus,
  operatorId: string | null | undefined,
  context: { strategyFeatures?: StrategyFeatures | null } = {},
): PluginUsage {
  if (plugin.type === 'strategy') {
    return operatorId && plugin.assignedOperatorIds?.includes(operatorId)
      ? { state: 'active', reason: 'strategy-selected' }
      : { state: 'off', reason: 'strategy-not-selected' };
  }
  if (plugin.autoDisabled) return { state: 'off', reason: 'auto-disabled' };
  if (!plugin.loaded || !plugin.enabled) return { state: 'off', reason: 'not-enabled' };

  const capabilities = plugin.capabilities ?? [];
  const transmitControl = isTransmitControlPlugin(plugin) && plugin.instanceScope !== 'global';
  const features = context.strategyFeatures ?? undefined;

  const scope = plugin.instanceScope === 'global' ? undefined : operatorId;
  if (!scope && plugin.instanceScope !== 'global') return { state: 'unassigned', reason: 'no-operator' };
  if (scope && plugin.pausedOperatorIds?.includes(scope)) return { state: 'paused', reason: 'paused' };

  const hint = plugin.setupRequirements?.find(entry => entry.operatorId === scope);
  if (hint) return { state: 'pending', reason: 'setup-required', messageKey: hint.messageKey };

  const armed = transmitControl && scope && plugin.autoCallEnabledOperatorIds?.includes(scope);
  if (armed && features?.manualInitiation === 1) {
    return { state: 'limited', reason: 'manual-initiation-strategy' };
  }
  if (features?.targetQueue === 1 && (capabilities.includes('auto_call_execution')
      || (armed && capabilities.includes('auto_call_candidate')))) {
    return { state: 'limited', reason: 'target-queue-strategy' };
  }
  return { state: 'active', reason: 'running' };
}

/** The warning describes a plugin rule even while automatic calling is paused. */
export function hasEnabledAutoCallCandidate(plugins: PluginStatus[]): boolean {
  return plugins.some(plugin => plugin.loaded && plugin.enabled && !plugin.autoDisabled
    && plugin.type === 'utility' && plugin.capabilities?.includes('auto_call_candidate'));
}

/** Operator-scope number setting an auto-call plugin may expose for its proposal priority. */
export const AUTO_CALL_PRIORITY_SETTING = 'autocallPriority';

export interface AutoCallPriorityEntry {
  plugin: PluginStatus;
  /** Null when the plugin does not expose its priority as a setting. */
  priority: number | null;
}

/**
 * The order the Host uses when several enabled auto-call candidate plugins match in the
 * same slot: higher proposal priority first, then (Host tie-break after message order)
 * plugin name. Plugins without a declared priority come last.
 */
export function getAutoCallPriorityOrder(
  plugins: PluginStatus[],
  operatorId: string | null | undefined,
  operatorSettingsByPlugin: Record<string, Record<string, unknown> | undefined>,
): AutoCallPriorityEntry[] {
  return plugins
    .filter((plugin) => operatorId && plugin.loaded && plugin.enabled && !plugin.autoDisabled
      && plugin.autoCallEnabledOperatorIds?.includes(operatorId)
      && !plugin.pausedOperatorIds?.includes(operatorId)
      && (plugin.capabilities?.includes('auto_call_candidate') ?? false))
    .map((plugin) => {
      const descriptor = plugin.settings?.[AUTO_CALL_PRIORITY_SETTING];
      if (!descriptor || descriptor.type !== 'number' || descriptor.scope !== 'operator') {
        return { plugin, priority: null };
      }
      const saved = operatorSettingsByPlugin[plugin.name]?.[AUTO_CALL_PRIORITY_SETTING];
      const value = !descriptor.hidden && typeof saved === 'number' ? saved : descriptor.default;
      return { plugin, priority: typeof value === 'number' ? value : null };
    })
    .sort((left, right) => {
      if (left.priority === null || right.priority === null) {
        if (left.priority !== right.priority) return left.priority === null ? 1 : -1;
      } else if (left.priority !== right.priority) {
        return right.priority - left.priority;
      }
      return left.plugin.name.localeCompare(right.plugin.name);
    });
}
