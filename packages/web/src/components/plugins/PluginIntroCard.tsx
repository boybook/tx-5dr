import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Chip, Disclosure, Spinner, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircle, faPause, faPlay } from '@fortawesome/free-solid-svg-icons';
import type { PluginStatus } from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { createLogger } from '../../utils/logger';
import { pluginApi } from '../../utils/pluginApi';
import { resolvePluginDescription, resolvePluginName } from '../../utils/pluginLocales';
import { isTransmitControlPlugin } from '../radio/operators/radioOperatorAutomation';
import { SETTINGS_CARD_CLASS_NAME } from '../settings/settingsCardStyles';
import { PluginCardSettingsForm, hasEditableScopeSettings } from './PluginCardSettingsForm';
import { resolvePluginActiveSummary, resolvePluginIntro } from './pluginIntro';
import { PluginUsageChip, usePluginUsageExplanation } from './PluginUsageChip';
import type { PluginPageData } from './usePluginPageData';

const logger = createLogger('PluginIntroCard');

export function pluginCardElementId(pluginName: string): string {
  return `plugin-card-${pluginName}`;
}

/** Whether a plugin is configured for the whole station rather than per operator. */
export function isSiteLevelPlugin(plugin: PluginStatus): boolean {
  return plugin.instanceScope === 'global' || !hasEditableScopeSettings(plugin, 'operator');
}

interface PluginCardGroupProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

/** A titled group of plugin cards on the plugin pages. */
export const PluginCardGroup: React.FC<PluginCardGroupProps> = ({ title, description, actions, children }) => (
  <section className="flex flex-col gap-2">
    <div className="flex items-end justify-between gap-4 px-1">
      <div className="min-w-0">
        <h4 className="text-sm font-semibold text-foreground">{title}</h4>
        {description && <p className="mt-0.5 text-xs leading-5 text-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
    <div className="flex flex-col gap-3">{children}</div>
  </section>
);

interface PluginIntroCardProps {
  plugin: PluginStatus;
  data: PluginPageData;
  /** Scrolls into view, highlights briefly and opens "how to use". */
  focused?: boolean;
  /** Extra buttons shown while the plugin is enabled, e.g. "Configure sync". */
  extraActions?: React.ReactNode;
}

/**
 * One plugin as a card: what it is for, its status for the shown operator, and its
 * settings in place. Every action applies at once.
 */
export const PluginIntroCard: React.FC<PluginIntroCardProps> = ({ plugin, data, focused = false, extraActions }) => {
  const { t } = useTranslation('settings');
  const { isAdmin, operatorId, operator, strategyName } = data;
  const usage = data.getUsage(plugin);
  const intro = useMemo(() => resolvePluginIntro(plugin.name), [plugin.name, plugin.locales]);
  const explanation = usePluginUsageExplanation(plugin, usage, strategyName);
  const [configOpen, setConfigOpen] = useState(false);
  const [howtoOpen, setHowtoOpen] = useState(focused);
  const [busy, setBusy] = useState<'enable' | 'disable' | 'pause' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (focused) setHowtoOpen(true);
  }, [focused]);

  const title = resolvePluginName(plugin.name, plugin.name);
  const description = resolvePluginDescription(plugin.name, plugin.description);
  const hasOperatorSettings = hasEditableScopeSettings(plugin, 'operator');
  const hasGlobalSettings = hasEditableScopeSettings(plugin, 'global');
  // Admins can always open the panel, since turning the plugin off lives there.
  const canConfigure = plugin.enabled && !plugin.autoDisabled && (hasOperatorSettings || hasGlobalSettings || isAdmin);
  const canPause = Boolean(operatorId) && isTransmitControlPlugin(plugin) && plugin.instanceScope !== 'global'
    && plugin.enabled && usage.state !== 'blocked' && usage.state !== 'off';
  const savedOperatorSettings = data.operatorSettingsByPlugin?.[plugin.name];
  const savedGlobalSettings = data.globalSettings[plugin.name];

  const activeSummary = useMemo(() => {
    if (usage.state !== 'active') return undefined;
    const values: Record<string, unknown> = {};
    for (const [key, descriptor] of Object.entries(plugin.settings ?? {})) {
      if (descriptor.type !== 'info') values[key] = descriptor.default;
    }
    Object.assign(values, savedGlobalSettings ?? {}, savedOperatorSettings ?? {});
    return resolvePluginActiveSummary(plugin.name, values);
  }, [plugin.name, plugin.settings, savedGlobalSettings, savedOperatorSettings, usage.state]);

  const run = async (kind: 'enable' | 'disable' | 'pause', action: () => Promise<unknown>) => {
    setBusy(kind);
    setError('');
    try {
      await action();
      return true;
    } catch (err: unknown) {
      logger.error(`Plugin ${kind} failed`, err);
      setError(err instanceof Error ? err.message : t('plugins.cards.actionFailed'));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const handleEnable = async () => {
    if (await run('enable', () => api.enablePlugin(plugin.name))) setConfigOpen(true);
  };
  const handleDisable = async () => {
    if (await run('disable', () => api.disablePlugin(plugin.name))) setConfigOpen(false);
  };
  const isPaused = Boolean(operatorId && plugin.pausedOperatorIds?.includes(operatorId));
  const handlePause = () => {
    if (!operatorId) return;
    void run('pause', () => pluginApi.setOperatorPluginPaused(plugin.name, operatorId, !isPaused));
  };

  const enableButton = isAdmin ? (
    <Button size="sm" variant="primary" isPending={busy === 'enable'} onPress={() => { void handleEnable(); }}>
      {busy === 'enable' && <Spinner size="sm" color="current" />}
      {t('plugins.cards.enable')}
    </Button>
  ) : (
    <Tooltip delay={0}>
      <Tooltip.Trigger aria-label={t('plugins.cards.adminRequiredHint')} className="inline-flex">
        <Button size="sm" variant="tertiary" isDisabled>{t('plugins.cards.adminRequired')}</Button>
      </Tooltip.Trigger>
      <Tooltip.Content className="max-w-64">{t('plugins.cards.adminRequiredHint')}</Tooltip.Content>
    </Tooltip>
  );

  return (
    <Card
      id={pluginCardElementId(plugin.name)}
      className={`${SETTINGS_CARD_CLASS_NAME} scroll-mt-4 gap-3 rounded-2xl p-4 transition-shadow duration-500 ${focused ? 'ring-2 ring-accent' : ''}`}
    >
      <Card.Header className="flex-row flex-wrap items-start justify-between gap-x-4 gap-y-2 p-0">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Card.Title className="text-sm font-semibold text-foreground">{title}</Card.Title>
            <Chip size="sm" variant="soft" color={plugin.isBuiltIn ? 'default' : 'accent'} className="text-xs">
              {plugin.isBuiltIn ? t('plugins.cards.builtIn') : t('plugins.cards.community')}
            </Chip>
            <Chip size="sm" variant="soft" className="text-xs">
              {isSiteLevelPlugin(plugin) ? t('plugins.cards.siteLevel') : t('plugins.cards.perOperator')}
            </Chip>
            <PluginUsageChip plugin={plugin} usage={usage} />
            {plugin.pluginApiCompatibility === 'legacy' && (
              <Chip size="sm" variant="soft" color="warning" className="text-xs">{t('plugins.legacyPluginApi')}</Chip>
            )}
          </div>
          {description && <Card.Description className="mt-1 text-xs leading-5 text-muted">{description}</Card.Description>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {usage.state === 'off' && enableButton}
          {canPause && (
            <Button
              size="sm"
              variant={isPaused ? 'primary' : 'tertiary'}
              isPending={busy === 'pause'}
              onPress={handlePause}
            >
              {busy === 'pause' ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={isPaused ? faPlay : faPause} className="text-xs" />}
              {isPaused ? t('automation.resumePlugin') : t('automation.pausePlugin')}
            </Button>
          )}
          {plugin.enabled && !plugin.autoDisabled && extraActions}
          {canConfigure && (
            <Button
              size="sm"
              variant={usage.state === 'pending' && !configOpen ? 'primary' : 'secondary'}
              aria-expanded={configOpen}
              onPress={() => setConfigOpen((open) => !open)}
            >
              {configOpen
                ? t('plugins.cards.collapse')
                : usage.state === 'pending' ? t('plugins.cards.goSetup') : t('plugins.cards.settings')}
            </Button>
          )}
        </div>
      </Card.Header>

      <Card.Content className="gap-3 p-0">
        {(intro.scene || intro.limits) && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs leading-5">
            {intro.scene && (
              <>
                <dt className="font-medium text-foreground">{t('plugins.cards.scene')}</dt>
                <dd className="text-muted">{intro.scene}</dd>
              </>
            )}
            {intro.limits && (
              <>
                <dt className="font-medium text-foreground">{t('plugins.cards.limits')}</dt>
                <dd className="text-muted">{intro.limits}</dd>
              </>
            )}
          </dl>
        )}

        {explanation && (
          <Alert status={usage.state === 'pending' ? 'warning' : 'danger'} className="py-2">
            <Alert.Indicator />
            {/* The indicator is 24px tall and the alert aligns to the top: pad the 16px line to centre it. */}
            <Alert.Content className="py-1">
              <Alert.Description className="text-xs">{explanation}</Alert.Description>
            </Alert.Content>
          </Alert>
        )}
        {usage.state === 'paused' && (
          <p className="text-xs text-muted">{t('automation.pluginPausedHint')}</p>
        )}
        {activeSummary && (
          <p className="flex items-center gap-1.5 text-xs text-success">
            <FontAwesomeIcon icon={faCircle} className="text-[6px]" />
            {activeSummary}
          </p>
        )}
        {plugin.lastError && plugin.enabled && (
          <p className="truncate text-xs text-danger" title={plugin.lastError}>
            {t('plugins.errorCount', { count: plugin.errorCount })}: {plugin.lastError}
          </p>
        )}
        {error && <p className="text-xs text-danger">{error}</p>}

        {(intro.steps.length > 0 || intro.relations.length > 0) && (
          <Disclosure isExpanded={howtoOpen} onExpandedChange={setHowtoOpen}>
            <Disclosure.Heading>
              <Disclosure.Trigger className="flex items-center gap-1.5 text-xs font-medium text-accent">
                {t('plugins.cards.howTo')}
                <Disclosure.Indicator className="size-3" />
              </Disclosure.Trigger>
            </Disclosure.Heading>
            <Disclosure.Content>
              <div className="mt-2 space-y-2 rounded-xl bg-surface-secondary px-3 py-2.5 text-xs leading-5 text-muted">
                {intro.steps.length > 0 && (
                  <ol className="list-decimal space-y-0.5 pl-4">
                    {intro.steps.map((step) => <li key={step}>{step}</li>)}
                  </ol>
                )}
                {intro.relations.length > 0 && (
                  <div>
                    <div className="font-medium text-foreground">{t('plugins.cards.relations')}</div>
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                      {intro.relations.map((line) => <li key={line}>{line}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            </Disclosure.Content>
          </Disclosure>
        )}

        {configOpen && canConfigure && (
          <div className="flex flex-col gap-4 border-t border-separator pt-3">
            {hasOperatorSettings && (
              !operatorId || !operator ? (
                <p className="text-xs text-muted">{t('plugins.cards.noOperator')}</p>
              ) : savedOperatorSettings === undefined && !data.operatorSettingsByPlugin ? (
                <Spinner size="sm" />
              ) : (
                <PluginCardSettingsForm
                  key={`${plugin.name}:${operatorId}`}
                  plugin={plugin}
                  scope="operator"
                  title={t('plugins.cards.operatorSettingsTitle', { callsign: operator.context.myCall || operatorId })}
                  savedSettings={savedOperatorSettings ?? {}}
                  showInfo={!intro.scene}
                  onSave={async (settings) => {
                    await api.updatePluginOperatorSettings(plugin.name, operatorId, settings);
                    data.applyOperatorSettings(plugin.name, settings);
                  }}
                />
              )
            )}
            {hasGlobalSettings && (
              isAdmin ? (
                savedGlobalSettings === undefined ? <Spinner size="sm" /> : (
                  <PluginCardSettingsForm
                    plugin={plugin}
                    scope="global"
                    title={t('plugins.cards.globalSettingsTitle')}
                    savedSettings={savedGlobalSettings}
                    showInfo={!intro.scene}
                    onSave={async (settings) => {
                      await api.updatePluginGlobalSettings(plugin.name, settings);
                      data.applyGlobalSettings(plugin.name, settings);
                    }}
                  />
                )
              ) : (
                <p className="rounded-xl bg-surface-secondary px-3 py-2 text-xs text-muted">
                  {t('plugins.cards.globalSettingsReadOnly')}
                </p>
              )
            )}
            {isAdmin && plugin.type === 'utility' && (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-danger"
                  isPending={busy === 'disable'}
                  onPress={() => { void handleDisable(); }}
                >
                  {busy === 'disable' && <Spinner size="sm" color="current" />}
                  {t('plugins.cards.disable')}
                </Button>
              </div>
            )}
          </div>
        )}
      </Card.Content>
    </Card>
  );
};
