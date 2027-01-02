import { useTranslation } from 'react-i18next';
import { SettingsPage } from '../settings/SettingsLayout';
import { PluginIntroCard } from './PluginIntroCard';
import { PluginOperatorSelector } from './PluginOperatorSelector';
import { getPluginSettingsPage } from './pluginSettingsPage';
import { usePluginCardFocus } from './usePluginCardFocus';
import { usePluginPageData } from './usePluginPageData';

export function PluginAssistantPage({ focusPluginName }: { focusPluginName?: string }) {
  const { t } = useTranslation('settings');
  const data = usePluginPageData();
  const plugins = data.plugins.filter(plugin => getPluginSettingsPage(plugin) === 'plugins_assistant');
  const highlighted = usePluginCardFocus(focusPluginName, plugins.some(plugin => plugin.name === focusPluginName));

  return (
    <SettingsPage
      title={t('nav.pages.plugins_assistant')}
      description={t('plugins.assistantPage.description')}
      actions={<PluginOperatorSelector data={data} />}
    >
      {plugins.map(plugin => (
        <PluginIntroCard key={plugin.name} plugin={plugin} data={data} focused={highlighted === plugin.name} />
      ))}
      {!plugins.length && <p className="text-sm text-muted">{t('plugins.assistantPage.empty')}</p>}
    </SettingsPage>
  );
}
