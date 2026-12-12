import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@heroui/react';
import { getAuthHeaders } from '../../utils/authHeaders';
import { createLogger } from '../../utils/logger';
import { SyncConfigModal } from '../logbook/SyncConfigModal';
import { SettingsPage } from '../settings/SettingsLayout';
import { PluginCardGroup, PluginIntroCard } from './PluginIntroCard';
import { PluginOperatorSelector } from './PluginOperatorSelector';
import { getPluginOtherGroup, getPluginSettingsPage, type PluginOtherGroup } from './pluginSettingsPage';
import { usePluginCardFocus } from './usePluginCardFocus';
import { usePluginPageData } from './usePluginPageData';

const logger = createLogger('PluginOtherPage');

const GROUPS: PluginOtherGroup[] = ['logSync', 'integration', 'other'];

interface SyncProviderInfo {
  id: string;
  pluginName: string;
}

interface PluginOtherPageProps {
  /** Scroll to, briefly highlight and explain this plugin's card. */
  focusPluginName?: string;
}

/**
 * Settings › Plugins › Other: plugins that never transmit on their own, such as logbook
 * sync and links to other software. Same cards as the automation page.
 */
export const PluginOtherPage: React.FC<PluginOtherPageProps> = ({ focusPluginName }) => {
  const { t } = useTranslation('settings');
  const data = usePluginPageData();
  const plugins = useMemo(
    () => data.plugins.filter((plugin) => getPluginSettingsPage(plugin) === 'plugins_other'),
    [data.plugins],
  );
  const highlighted = usePluginCardFocus(focusPluginName, plugins.some((plugin) => plugin.name === focusPluginName));
  const [syncProviders, setSyncProviders] = useState<SyncProviderInfo[]>([]);
  const [syncTab, setSyncTab] = useState<string | null>(null);
  const callsign = data.operator?.context.myCall ?? '';

  useEffect(() => {
    let cancelled = false;
    fetch('/api/plugins/sync-providers', { headers: getAuthHeaders() })
      .then((response) => (response.ok ? response.json() : []))
      .then((providers: SyncProviderInfo[]) => {
        if (!cancelled && Array.isArray(providers)) setSyncProviders(providers);
      })
      .catch((err: unknown) => logger.error('Failed to load sync providers', err));
    return () => { cancelled = true; };
  }, [data.snapshot.generation]);

  return (
    <SettingsPage
      title={t('plugins.otherPage.title')}
      description={t('plugins.otherPage.description')}
      actions={<PluginOperatorSelector data={data} />}
    >
      {GROUPS.map((group) => {
        const groupPlugins = plugins.filter((plugin) => getPluginOtherGroup(plugin) === group);
        if (groupPlugins.length === 0) return null;
        return (
          <PluginCardGroup
            key={group}
            title={t(`plugins.otherPage.groups.${group}.title`)}
            description={t(`plugins.otherPage.groups.${group}.description`)}
          >
            {groupPlugins.map((plugin) => {
              const provider = syncProviders.find((entry) => entry.pluginName === plugin.name);
              return (
                <PluginIntroCard
                  key={plugin.name}
                  plugin={plugin}
                  data={data}
                  focused={highlighted === plugin.name}
                  extraActions={provider ? (
                    <Button size="sm" variant="secondary" isDisabled={!callsign} onPress={() => setSyncTab(provider.id)}>
                      {t('plugins.otherPage.configureSync')}
                    </Button>
                  ) : undefined}
                />
              );
            })}
          </PluginCardGroup>
        );
      })}
      {plugins.length === 0 && (
        <p className="rounded-2xl border border-dashed border-separator px-4 py-5 text-center text-xs text-muted">
          {t('plugins.otherPage.empty')}
        </p>
      )}
      <SyncConfigModal
        isOpen={syncTab !== null}
        onClose={() => setSyncTab(null)}
        callsign={callsign}
        initialTab={syncTab ?? undefined}
      />
    </SettingsPage>
  );
};
