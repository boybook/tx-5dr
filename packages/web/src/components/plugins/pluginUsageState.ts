import type {
  PluginSettingCondition,
  PluginSettingDescriptor,
  PluginStatus,
  StrategyFeatures,
} from '@tx5dr/contracts';
import { isTransmitControlPlugin } from '../radio/operators/radioOperatorAutomation';

/**
 * Whether a plugin is actually doing something for one operator, derived only from data
 * the Host publishes (plugin status, the operator's strategy, saved setting values).
 *
 * - `off`: not enabled (or auto-disabled by the Host); for a QSO workflow, not chosen.
 * - `paused`: an auto-call plugin the operator paused.
 * - `blocked`: enabled, but the operator's QSO workflow never lets it act.
 * - `pending`: enabled, but its own settings leave it with nothing to do.
 * - `active`: none of the above.
 *
 * "pending" has two sources:
 * - Auto-call plugins (`operator:transmit-control` + `auto_call_control`): the Host evaluates
 *   the plugin's own `isAutoCallEnabled(ctx)` and publishes the result per operator in
 *   `autoCallEnabledOperatorIds`; an operator missing from it is pending.
 * - Other plugins: the "activation switch" convention, see {@link getPluginActivationSwitch}.
 *   When the setting values are unknown (e.g. global settings for a non-admin) the plugin
 *   counts as active.
 */
export type PluginUsageState = 'off' | 'pending' | 'active' | 'paused' | 'blocked';

export type PluginUsageReason =
  | 'not-enabled'
  | 'auto-disabled'
  | 'strategy-selected'
  | 'strategy-not-selected'
  | 'paused'
  | 'target-queue-strategy'
  | 'manual-initiation-strategy'
  | 'auto-call-not-armed'
  | 'no-operator'
  | 'switch-off'
  | 'running';

export interface PluginUsage {
  state: PluginUsageState;
  reason: PluginUsageReason;
  /** For `switch-off`: the setting that has to be turned on. */
  settingKey?: string;
}

export interface PluginUsageContext {
  /** Features of the QSO workflow (strategy plugin) the operator currently uses. */
  strategyFeatures?: StrategyFeatures | null;
  /** Saved operator-scope values of this plugin for the operator; undefined when not known. */
  operatorSettings?: Record<string, unknown>;
  /** Saved global values of this plugin; undefined when not known. */
  globalSettings?: Record<string, unknown>;
}

export interface PluginActivationSwitch {
  key: string;
  scope: 'operator' | 'global';
  descriptor: PluginSettingDescriptor;
}

const settingScope = (descriptor: PluginSettingDescriptor) => descriptor.scope ?? 'global';

const isEditableSetting = (descriptor: PluginSettingDescriptor) => descriptor.type !== 'info' && !descriptor.hidden;

function conditionReferences(condition: PluginSettingCondition | undefined, key: string): boolean {
  if (!condition) return false;
  if (condition.setting === key) return true;
  return [...(condition.allOf ?? []), ...(condition.anyOf ?? [])].some((entry) => conditionReferences(entry, key));
}

/**
 * The setting that switches a plugin's behaviour on, by convention: the first editable
 * setting of the plugin's main scope (operator scope when it has operator settings,
 * otherwise global) is a boolean that defaults to `false` and no other setting is shown
 * or hidden by it. A switch that reveals other fields is a mode choice, not an on/off
 * switch. While the switch is off the plugin is `pending`.
 */
export function getPluginActivationSwitch(plugin: PluginStatus): PluginActivationSwitch | null {
  const entries = Object.entries(plugin.settings ?? {}).filter(([, descriptor]) => isEditableSetting(descriptor));
  const scope = entries.some(([, descriptor]) => settingScope(descriptor) === 'operator') ? 'operator' : 'global';
  const first = entries.find(([, descriptor]) => settingScope(descriptor) === scope);
  if (!first) return null;
  const [key, descriptor] = first;
  if (descriptor.type !== 'boolean' || descriptor.default !== false) return null;
  const controlsOtherFields = Object.values(plugin.settings ?? {}).some((other) => (
    conditionReferences(other.visibleWhen, key)
    || (other.descriptionWhen ?? []).some((entry) => conditionReferences(entry.when, key))
  ));
  return controlsOtherFields ? null : { key, scope, descriptor };
}

export function getPluginUsageState(
  plugin: PluginStatus,
  operatorId: string | null | undefined,
  context: PluginUsageContext = {},
): PluginUsage {
  if (plugin.type === 'strategy') {
    return operatorId && plugin.assignedOperatorIds?.includes(operatorId)
      ? { state: 'active', reason: 'strategy-selected' }
      : { state: 'off', reason: 'strategy-not-selected' };
  }
  if (plugin.autoDisabled) return { state: 'off', reason: 'auto-disabled' };
  if (!plugin.enabled) return { state: 'off', reason: 'not-enabled' };

  const capabilities = plugin.capabilities ?? [];
  const transmitControl = isTransmitControlPlugin(plugin) && plugin.instanceScope !== 'global';
  const features = context.strategyFeatures ?? undefined;

  // A plugin that works per operator does nothing until there is an operator to work for.
  if (!operatorId && plugin.instanceScope !== 'global') {
    return { state: 'pending', reason: 'no-operator' };
  }

  if (operatorId) {
    if (transmitControl && plugin.pausedOperatorIds?.includes(operatorId)) {
      return { state: 'paused', reason: 'paused' };
    }
    if (transmitControl && features?.manualInitiation === 1) {
      return { state: 'blocked', reason: 'manual-initiation-strategy' };
    }
    // A target-queue workflow never asks plugins for auto-call candidates (and so never
    // runs an auto-call execution plan either).
    if (features?.targetQueue === 1
      && (capabilities.includes('auto_call_candidate') || capabilities.includes('auto_call_execution'))) {
      return { state: 'blocked', reason: 'target-queue-strategy' };
    }
    if (transmitControl && !(plugin.autoCallEnabledOperatorIds?.includes(operatorId) ?? false)) {
      return { state: 'pending', reason: 'auto-call-not-armed' };
    }
  }

  if (!transmitControl) {
    const activation = getPluginActivationSwitch(plugin);
    const values = activation?.scope === 'operator'
      ? (operatorId ? context.operatorSettings : undefined)
      : context.globalSettings;
    if (activation && values) {
      const value = activation.key in values ? values[activation.key] : activation.descriptor.default;
      if (value !== true) {
        return { state: 'pending', reason: 'switch-off', settingKey: activation.key };
      }
    }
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
 * plugin name. Plugins whose priority is not a visible setting come last.
 */
export function getAutoCallPriorityOrder(
  plugins: PluginStatus[],
  operatorSettingsByPlugin: Record<string, Record<string, unknown> | undefined>,
): AutoCallPriorityEntry[] {
  return plugins
    .filter((plugin) => plugin.enabled && !plugin.autoDisabled
      && (plugin.capabilities?.includes('auto_call_candidate') ?? false))
    .map((plugin) => {
      const descriptor = plugin.settings?.[AUTO_CALL_PRIORITY_SETTING];
      if (!descriptor || descriptor.type !== 'number' || descriptor.scope !== 'operator') {
        return { plugin, priority: null };
      }
      const saved = operatorSettingsByPlugin[plugin.name]?.[AUTO_CALL_PRIORITY_SETTING];
      const value = typeof saved === 'number' ? saved : descriptor.default;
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
