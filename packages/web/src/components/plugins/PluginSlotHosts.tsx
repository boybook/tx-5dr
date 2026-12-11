import * as React from 'react';
import { Card } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { PersistentTabs, type PersistentTabItem } from '../common/PersistentTabs';
import type { VisiblePluginPanelEntry } from './pluginPanelSlots';
import { PluginPanelRenderer } from './PluginPanelRenderer';

interface PluginCardSlotStackProps {
  entries: VisiblePluginPanelEntry[];
  operatorId: string;
  className?: string;
}

export const PluginCardSlotStack: React.FC<PluginCardSlotStackProps> = ({
  entries,
  operatorId,
  className = '',
}) => {
  const { t } = useTranslation('settings');

  if (entries.length === 0) {
    return null;
  }

  return (
    <div className={`space-y-2 ${className}`.trim()}>
      {entries.map((entry) => (
        <Card key={entry.key} className="rounded-2xl gap-0 overflow-hidden p-0">
          {entry.resolvedTitle.trim().length > 0 && (
            <Card.Header className="flex-row items-center px-3 pb-0 pt-2">
              <span className="text-xs font-medium text-muted">{entry.resolvedTitle}</span>
            </Card.Header>
          )}
          <Card.Content className="gap-0 overflow-hidden p-0">
            <PluginPanelRenderer
              pluginName={entry.pluginName}
              operatorId={operatorId}
              panelId={entry.panel.id}
              pluginGeneration={entry.pluginGeneration}
              title={entry.resolvedTitle}
              component={entry.panel.component}
              pageId={entry.panel.pageId}
              params={entry.panel.params}
              variant="pane"
              minHeight={200}
              className="h-full"
              initialPanelMeta={entry.initialPanelMeta}
            />
          </Card.Content>
        </Card>
      ))}
      {entries.length === 0 && (
        <div className="text-xs text-muted/75">{t('plugins.noData', 'No data yet')}</div>
      )}
    </div>
  );
};

interface PluginTabbedPaneHostProps {
  entries: VisiblePluginPanelEntry[];
  operatorId: string;
  className?: string;
  tabBarClassName?: string;
  panelClassName?: string;
  minPaneHeight?: number;
}

export const PluginTabbedPaneHost: React.FC<PluginTabbedPaneHostProps> = ({
  entries,
  operatorId,
  className = '',
  tabBarClassName = '',
  panelClassName = '',
  minPaneHeight = 320,
}) => {
  const items = React.useMemo<PersistentTabItem[]>(() => entries.map((entry) => ({
    key: entry.key,
    label: entry.tabLabel,
    content: (
      <PluginPanelRenderer
        pluginName={entry.pluginName}
        operatorId={operatorId}
        panelId={entry.panel.id}
        pluginGeneration={entry.pluginGeneration}
        title={entry.resolvedTitle}
        component={entry.panel.component}
        pageId={entry.panel.pageId}
        params={entry.panel.params}
        variant="pane"
        minHeight={minPaneHeight}
        fillHeight
        className="h-full min-h-0 flex-1"
        initialPanelMeta={entry.initialPanelMeta}
      />
    ),
  })), [entries, minPaneHeight, operatorId]);

  if (items.length === 0) {
    return null;
  }

  return (
    <PersistentTabs
      items={items}
      hideSingleTabBar
      className={className}
      tabBarClassName={tabBarClassName}
      panelClassName={panelClassName}
    />
  );
};
