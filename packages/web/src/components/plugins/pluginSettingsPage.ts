import type { PluginCapability, PluginStatus } from '@tx5dr/contracts';

// Settings placement is independent of the Host's automation and permission gates.
export type PluginSettingsPage = 'plugins_assistant' | 'plugins_automation' | 'plugins_other';

export type PluginAutomationGroup = 'strategy' | 'autocall' | 'selection' | 'radio' | 'community';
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
  if (plugin.type === 'strategy') return 'plugins_automation';
  switch (plugin.settingsCategory) {
    case 'assistant': return 'plugins_assistant';
    case 'integration': return 'plugins_other';
    case 'automation': return 'plugins_automation';
  }
  if (isAutoCallPlugin(plugin)
    || hasCapability(plugin, SELECTION_CAPABILITIES)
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
  return 'radio';
}

export function getPluginOtherGroup(plugin: PluginStatus): PluginOtherGroup {
  if (plugin.permissions?.includes('logbook:sync')) return 'logSync';
  if (plugin.permissions?.includes('network')) return 'integration';
  return 'other';
}
