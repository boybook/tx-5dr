import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, Chip, Radio, RadioGroup } from '@heroui/react';
import type { PluginStatus } from '@tx5dr/contracts';
import { resolvePluginDescription, resolvePluginName } from '../../utils/pluginLocales';
import { SettingsPage } from '../settings/SettingsLayout';
import { SETTINGS_CARD_CLASS_NAME } from '../settings/settingsCardStyles';
import { PluginCardGroup, PluginIntroCard } from './PluginIntroCard';
import { PluginOperatorSelector } from './PluginOperatorSelector';
import { useOperatorStrategyChoice } from './PluginStrategySelector';
import { resolvePluginIntro } from './pluginIntro';
import { getPluginAutomationGroup, getPluginSettingsPage, type PluginAutomationGroup } from './pluginSettingsPage';
import { getAutoCallPriorityOrder } from './pluginUsageState';
import { usePluginCardFocus } from './usePluginCardFocus';
import { usePluginPageData, type PluginPageData } from './usePluginPageData';
import { openSettingsPage } from './openSettingsPage';

interface PluginAutomationPageProps {
  /** Scroll to, briefly highlight and explain this plugin's card. */
  focusPluginName?: string;
  /** Opens the plugin marketplace page; defaults to the `openSettingsModal` event. */
  onOpenMarket?: () => void;
}

const UTILITY_GROUPS: Array<Exclude<PluginAutomationGroup, 'strategy' | 'community'>> = ['autocall', 'selection', 'display', 'radio'];

/**
 * Settings › Plugins › Automation: QSO workflows and every plugin that calls, picks
 * targets or controls the radio on its own. Each capability is a plugin the user turns on.
 */
export const PluginAutomationPage: React.FC<PluginAutomationPageProps> = ({ focusPluginName, onOpenMarket }) => {
  const { t } = useTranslation('settings');
  const data = usePluginPageData();
  const plugins = useMemo(
    () => data.plugins.filter((plugin) => getPluginSettingsPage(plugin) === 'plugins_automation'),
    [data.plugins],
  );
  const byGroup = (group: PluginAutomationGroup) => plugins.filter((plugin) => getPluginAutomationGroup(plugin) === group);
  const highlighted = usePluginCardFocus(focusPluginName, plugins.some((plugin) => plugin.name === focusPluginName));
  const openMarket = onOpenMarket ?? (() => openSettingsPage('plugins_market'));
  const community = byGroup('community');

  return (
    <SettingsPage
      title={t('plugins.automationPage.title')}
      description={t('plugins.automationPage.description')}
      actions={<PluginOperatorSelector data={data} />}
    >
      <StrategySection data={data} strategies={byGroup('strategy')} />

      {UTILITY_GROUPS.map((group) => {
        const groupPlugins = byGroup(group);
        if (groupPlugins.length === 0) return null;
        return (
          <PluginCardGroup
            key={group}
            title={t(`plugins.automationPage.groups.${group}.title`)}
            description={t(`plugins.automationPage.groups.${group}.description`)}
          >
            {groupPlugins.map((plugin) => (
              <PluginIntroCard key={plugin.name} plugin={plugin} data={data} focused={highlighted === plugin.name} />
            ))}
            {group === 'autocall' && <AutoCallOrder data={data} plugins={plugins} />}
          </PluginCardGroup>
        );
      })}

      <PluginCardGroup
        title={t('plugins.automationPage.groups.community.title')}
        description={t('plugins.automationPage.groups.community.description')}
        actions={data.isAdmin ? (
          <Button size="sm" variant="ghost" className="text-accent" onPress={openMarket}>
            {t('plugins.automationPage.openMarket')}
          </Button>
        ) : undefined}
      >
        {community.length > 0 ? community.map((plugin) => (
          <PluginIntroCard key={plugin.name} plugin={plugin} data={data} focused={highlighted === plugin.name} />
        )) : (
          <p className="rounded-2xl border border-dashed border-separator px-4 py-5 text-center text-xs text-muted">
            {t('plugins.automationPage.communityEmpty')}
          </p>
        )}
      </PluginCardGroup>
    </SettingsPage>
  );
};

const StrategySection: React.FC<{ data: PluginPageData; strategies: PluginStatus[] }> = ({ data, strategies }) => {
  const { t } = useTranslation('settings');
  const current = data.strategyName ?? strategies[0]?.name ?? '';
  const { selected, saving, choose } = useOperatorStrategyChoice(data.operatorId, current, data.setStrategyName);
  if (strategies.length === 0) return null;
  const selectedIntro = resolvePluginIntro(selected);

  return (
    <PluginCardGroup
      title={t('plugins.automationPage.groups.strategy.title')}
      description={t('plugins.automationPage.groups.strategy.description')}
    >
      {!data.operatorId ? (
        <p className="text-xs text-muted">{t('plugins.cards.noOperator')}</p>
      ) : (
        <RadioGroup
          aria-label={t('plugins.automationPage.groups.strategy.title')}
          value={selected}
          isDisabled={saving}
          onChange={(value) => { void choose(value); }}
          className="grid gap-3 sm:grid-cols-2"
        >
          {strategies.map((strategy) => {
            const isSelected = strategy.name === selected;
            return (
              <Radio
                key={strategy.name}
                value={strategy.name}
                className={`${SETTINGS_CARD_CLASS_NAME} m-0 max-w-none cursor-pointer items-start rounded-2xl p-4 transition-colors data-[selected=true]:border-accent data-[selected=true]:bg-accent-soft/40`}
              >
                <Radio.Content className="flex-1 items-start">
                  <Radio.Control className="mt-0.5">
                    <Radio.Indicator />
                  </Radio.Control>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">{resolvePluginName(strategy.name, strategy.name)}</span>
                      <Chip size="sm" variant="soft" color={strategy.isBuiltIn ? 'default' : 'accent'} className="text-xs">
                        {strategy.isBuiltIn ? t('plugins.cards.builtIn') : t('plugins.cards.community')}
                      </Chip>
                      {isSelected && (
                        <Chip size="sm" variant="soft" color="success" className="text-xs">{t('plugins.automationPage.strategyInUse')}</Chip>
                      )}
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-muted">
                      {resolvePluginDescription(strategy.name, strategy.description)}
                    </span>
                  </span>
                </Radio.Content>
              </Radio>
            );
          })}
        </RadioGroup>
      )}
      {(selectedIntro.scene || selectedIntro.limits) && (
        <div className="space-y-1 px-1 text-xs leading-5 text-muted">
          {selectedIntro.scene && <p><span className="font-medium text-foreground">{t('plugins.cards.scene')}</span> {selectedIntro.scene}</p>}
          {selectedIntro.limits && <p><span className="font-medium text-foreground">{t('plugins.cards.limits')}</span> {selectedIntro.limits}</p>}
        </div>
      )}
      <p className="px-1 text-xs text-muted">{t('plugins.automationPage.strategySettingsHint')}</p>
    </PluginCardGroup>
  );
};

/** "Who is called first" when two or more auto-call candidate plugins are enabled. */
const AutoCallOrder: React.FC<{ data: PluginPageData; plugins: PluginStatus[] }> = ({ data, plugins }) => {
  const { t } = useTranslation('settings');
  const order = getAutoCallPriorityOrder(plugins, data.operatorSettingsByPlugin ?? {});
  if (order.length < 2) return null;
  return (
    <Card className="gap-2 rounded-2xl border border-separator bg-surface-secondary p-4 shadow-none">
      <Card.Title className="text-sm font-semibold text-foreground">{t('plugins.automationPage.order.title')}</Card.Title>
      <Card.Description className="text-xs leading-5 text-muted">{t('plugins.automationPage.order.description')}</Card.Description>
      <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-foreground">
        {order.map(({ plugin, priority }) => (
          <li key={plugin.name}>
            <span className="inline-flex flex-wrap items-center gap-2">
              {resolvePluginName(plugin.name, plugin.name)}
              <Chip size="sm" variant="soft" className="text-xs">
                {priority === null
                  ? t('plugins.automationPage.order.priorityUnknown')
                  : t('plugins.automationPage.order.priority', { value: priority })}
              </Chip>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
};
