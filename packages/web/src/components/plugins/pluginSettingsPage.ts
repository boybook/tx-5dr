import type { PluginCapability, PluginStatus } from '@tx5dr/contracts';

/**
 * Where a plugin's card lives in the settings dialog, and which group it joins there.
 *
 * Every rule reads only what the Host publishes about a plugin (type, Host-derived
 * capabilities, declared permissions, built-in flag), never a plugin name, so a
 * community plugin lands in the same place as a built-in one that does the same job.
 *
 * - Automation page: QSO workflows (strategy plugins), plugins that take part in
 *   automatic calling or automatic target selection, and plugins that control the radio.
 * - Other page: everything else (logbook sync, links to other software, ...).
 */
export type PluginSettingsPage = 'plugins_automation' | 'plugins_other';

export type PluginAutomationGroup = 'strategy' | 'autocall' | 'selection' | 'display' | 'radio' | 'community';
export type PluginOtherGroup = 'logSync' | 'integration' | 'other';

const AUTO_CALL_CAPABILITIES: PluginCapability[] = ['auto_call_control', 'auto_call_candidate', 'auto_call_execution'];
const SELECTION_CAPABILITIES: PluginCapability[] = ['candidate_filter', 'candidate_scoring'];

const hasCapability = (plugin: PluginStatus, capabilities: PluginCapability[]) => (
  plugin.capabilities?.some((capability) => capabilities.includes(capability)) ?? false
);

export function isAutoCallPlugin(plugin: PluginStatus): boolean {
  return hasCapability(plugin, AUTO_CALL_CAPABILITIES);
}

export function getPluginSettingsPage(plugin: PluginStatus): PluginSettingsPage {
  if (plugin.type === 'strategy'
    || isAutoCallPlugin(plugin)
    || hasCapability(plugin, SELECTION_CAPABILITIES)
    || hasCapability(plugin, ['message_highlight'])
    || (plugin.permissions?.includes('radio:control') ?? false)) {
    return 'plugins_automation';
  }
  return 'plugins_other';
}

/** The automation page's section for a plugin; community automation plugins have their own section. */
export function getPluginAutomationGroup(plugin: PluginStatus): PluginAutomationGroup {
  if (plugin.type === 'strategy') return 'strategy';
  if (!plugin.isBuiltIn) return 'community';
  if (isAutoCallPlugin(plugin)) return 'autocall';
  if (hasCapability(plugin, SELECTION_CAPABILITIES)) return 'selection';
  if (hasCapability(plugin, ['message_highlight'])) return 'display';
  return 'radio';
}

export function getPluginOtherGroup(plugin: PluginStatus): PluginOtherGroup {
  if (plugin.permissions?.includes('logbook:sync')) return 'logSync';
  if (plugin.permissions?.includes('network')) return 'integration';
  return 'other';
}
