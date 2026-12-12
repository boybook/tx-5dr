import React, { useState, useEffect } from 'react';
import {
  Tabs,
  Card,
  Spinner,
} from '@heroui/react';
import { PluginIframeHost } from '../plugins/PluginIframeHost';
import { useTranslation } from 'react-i18next';
import { getAuthHeaders } from '../../utils/authHeaders';

interface SyncProviderInfo {
  id: string;
  pluginName: string;
  displayName: string;
  settingsPageId: string;
}

interface LogbookSyncSettingsProps {
  callsign: string;
  initialTab?: string;
}

export function LogbookSyncSettings({ callsign, initialTab }: LogbookSyncSettingsProps) {
  const { t } = useTranslation('logbook');
  const [providers, setProviders] = useState<SyncProviderInfo[]>([]);
  const [activeTab, setActiveTab] = useState<string>(initialTab || '');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/plugins/sync-providers', { headers: getAuthHeaders() })
      .then(r => r.json())
      .then((data: SyncProviderInfo[]) => {
        setProviders(data);
        if (!activeTab && data.length > 0) {
          setActiveTab(initialTab || data[0].id);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab, callsign]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Spinner size="md" />
      </div>
    );
  }

  if (providers.length === 0) {
    return (
      <div className="text-center py-12 text-muted">
        {t('logbookSyncSettings.noProviders', 'No sync providers available')}
      </div>
    );
  }

  const activeProvider = providers.find(p => p.id === activeTab);

  return (
    <Card className="gap-0 p-0">
      <Card.Content className="p-0">
        <Tabs
          variant="secondary"
          className="w-full"
          selectedKey={activeTab}
          onSelectionChange={(key) => setActiveTab(key as string)}
        >
          <Tabs.ListContainer>
            <Tabs.List
              aria-label={t('logbookSyncSettings.title')}
              className="w-full justify-start border-b border-separator"
            >
              {providers.map((provider) => (
                <Tabs.Tab key={provider.id} id={provider.id} className="h-12 max-w-fit px-6">
                  <span className="text-sm font-medium">{provider.displayName}</span>
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
          {providers.map((provider) => (
            <Tabs.Panel key={provider.id} id={provider.id} className="p-6">
              {activeProvider?.id === provider.id && (
                <PluginIframeHost
                  pluginName={provider.pluginName}
                  pageId={provider.settingsPageId}
                  params={{ callsign }}
                  minHeight={400}
                />
              )}
            </Tabs.Panel>
          ))}
        </Tabs>
      </Card.Content>
    </Card>
  );
}
