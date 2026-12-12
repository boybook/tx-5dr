/** Settings dialog pages that plugin UI links to. */
export type PluginSettingsDialogTab = 'plugins_automation' | 'plugins_other' | 'plugins_market';

/**
 * Opens the settings dialog on a page, optionally focused on one plugin's card.
 * The settings dialog listens for the `openSettingsModal` window event.
 */
export function openSettingsPage(tab: PluginSettingsDialogTab, pluginName?: string): void {
  window.dispatchEvent(new CustomEvent('openSettingsModal', { detail: pluginName ? { tab, pluginName } : { tab } }));
}
