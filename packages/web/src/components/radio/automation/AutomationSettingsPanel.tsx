import * as React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Disclosure,
  FieldError,
  Input,
  ListBox,
  OverlayTriggerStateContext,
  Select,
  Spinner,
  TextArea,
  TextField,
  Tooltip,
} from '@heroui/react';
import { useConnection, useOperators } from '../../../store/radioStore';
import { api } from '@tx5dr/core';
import type {
  PluginQuickAction,
  PluginQuickSetting,
  PluginSettingDescriptor,
  PluginStatus,
} from '@tx5dr/contracts';
import { createLogger } from '../../../utils/logger';
import { pluginApi } from '../../../utils/pluginApi';
import { resolvePluginDescription, resolvePluginLabel, resolvePluginName } from '../../../utils/pluginLocales';
import { openSettingsPage } from '../../plugins/openSettingsPage';
import { getPluginSettingsPage } from '../../plugins/pluginSettingsPage';
import { getPluginUsageState } from '../../plugins/pluginUsageState';
import { PluginUsageChip, usePluginUsageExplanation } from '../../plugins/PluginUsageChip';
import { usePluginSnapshot } from '../../../hooks/usePluginSnapshot';
import { usePluginPanelMeta } from '../../../hooks/usePluginPanelMeta';
import {
  arePluginSettingValuesEqual,
  getPluginSettingDescriptionKey,
  getPluginSettingValidationIssue,
  isPluginSettingVisible,
  normalizePluginSettingsForSave,
} from '../../../utils/pluginSettings';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCheck, faPause, faPlay } from '@fortawesome/free-solid-svg-icons';
import { PluginPanelRenderer } from '../../plugins/PluginPanelRenderer';
import {
  getVisiblePluginPanelsForSlot,
  type VisiblePluginPanelEntry,
} from '../../plugins/pluginPanelSlots';
import { pluginMatchesAutomationFilter, type AutomationPanelFilter } from './automationFilters';
import { PluginSettingField } from '../../settings/PluginSettingField';
import { PluginSettingLabelWithHelp } from '../../settings/PluginSettingHelp';
import { PluginStrategySelector } from '../../plugins/PluginStrategySelector';
import { isTransmitControlPlugin, isTransmitControlPluginPaused } from '../operators/radioOperatorAutomation';

const logger = createLogger('AutomationSettingsPanel');

interface AutomationSettingsPanelProps {
  operatorId: string;
  filter?: AutomationPanelFilter;
  className?: string;
  paddingClassName?: string;
}

interface PluginQuickGroup {
  plugin: PluginStatus;
  actions: PluginQuickAction[];
  settings: PluginQuickSetting[];
  panels: VisiblePluginPanelEntry[];
}

const QUICK_ACTION_SPINNER = (
  <Spinner
    size="sm"
    color="current"
    className="shrink-0"
  />
);

export function getOperatorQuickSettings(
  plugin: PluginStatus,
): PluginQuickSetting[] {
  return (plugin.quickSettings ?? []).filter((quickSetting) => {
    const descriptor = plugin.settings?.[quickSetting.settingKey];
    return Boolean(descriptor && descriptor.scope === 'operator' && descriptor.type !== 'info');
  });
}

function getQuickGroupRank(plugin: PluginStatus): number {
  if (plugin.type === 'strategy') {
    return 0;
  }

  if (plugin.capabilities?.includes('auto_call_candidate')) {
    return 1;
  }

  if (plugin.capabilities?.includes('auto_call_execution')) {
    return 2;
  }

  return 3;
}

export function shouldShowAutomationStrategySelector(
  plugins: PluginStatus[],
  filter: AutomationPanelFilter,
): boolean {
  return filter === 'all' && plugins.filter((plugin) => plugin.type === 'strategy').length > 1;
}

/**
 * Automation plugins that are installed but not turned on, listed (collapsed) at the
 * bottom of the popover so they can be discovered. Turning one on happens in settings.
 */
export function getAvailableAutomationPlugins(
  plugins: PluginStatus[],
  filter: AutomationPanelFilter,
): PluginStatus[] {
  return plugins.filter((plugin) => plugin.type === 'utility'
    && (!plugin.enabled || plugin.autoDisabled)
    && getPluginSettingsPage(plugin) === 'plugins_automation'
    && pluginMatchesAutomationFilter(plugin, filter));
}

function usesGeneratedSettingEditor(descriptor: PluginSettingDescriptor): boolean {
  return descriptor.type === 'object[]'
    || descriptor.type === 'keyedStringArrays'
    || descriptor.type === 'keyedObjectArrays'
    || descriptor.type === 'keyedObjects';
}

function useDelayedBusyKey(busyKey: string | null, delayMs = 500): string | null {
  const [visibleBusyKey, setVisibleBusyKey] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!busyKey) {
      setVisibleBusyKey(null);
      return;
    }

    const timer = window.setTimeout(() => {
      setVisibleBusyKey(busyKey);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [busyKey, delayMs]);

  return visibleBusyKey === busyKey ? visibleBusyKey : null;
}

function AutomationSettingsPanelSkeleton({
  className = 'w-[260px]',
  paddingClassName = 'p-1',
}: {
  className?: string;
  paddingClassName?: string;
} = {}): React.JSX.Element {
  return (
    <div className={`${className} max-w-full min-w-0 space-y-1.5 ${paddingClassName}`}>
      <div className="h-2 w-16 animate-pulse rounded-full bg-default-hover/80" />
      <div className="h-8 w-full animate-pulse rounded-md bg-default/90" />
    </div>
  );
}

export const AutomationSettingsPanel: React.FC<AutomationSettingsPanelProps> = ({
  operatorId,
  filter = 'all',
  className = 'w-[260px]',
  paddingClassName = 'p-1',
}) => {
  const { t } = useTranslation('settings');
  const connection = useConnection();
  const { operators } = useOperators();
  const pluginSnapshot = usePluginSnapshot();
  const getMeta = usePluginPanelMeta(pluginSnapshot.panelMeta);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string>('');
  const [draftSettingsMap, setDraftSettingsMap] = React.useState<Record<string, Record<string, unknown>>>({});
  const [savedSettingsMap, setSavedSettingsMap] = React.useState<Record<string, Record<string, unknown>>>({});
  const [savingSettingKey, setSavingSettingKey] = React.useState<string | null>(null);
  const [runningButtonKey, setRunningButtonKey] = React.useState<string | null>(null);
  const [pausingPluginName, setPausingPluginName] = React.useState<string | null>(null);
  const [currentStrategy, setCurrentStrategy] = React.useState('standard-qso');
  const visibleSavingSettingKey = useDelayedBusyKey(savingSettingKey);
  const visibleRunningButtonKey = useDelayedBusyKey(runningButtonKey);

  const operatorSettingsSchemaSignature = React.useMemo(() => (
    pluginSnapshot.plugins
      .map((plugin) => {
        const settingsSignature = Object.entries(plugin.settings ?? {})
          .filter(([, descriptor]) => descriptor.scope === 'operator' && descriptor.type !== 'info')
          .map(([key, descriptor]) => [
            key,
            descriptor.type,
            JSON.stringify(descriptor.default ?? null),
            JSON.stringify(descriptor.options ?? []),
          ].join(':'))
          .sort()
          .join('|');
        const quickSettingsSignature = (plugin.quickSettings ?? [])
          .map((entry) => entry.settingKey)
          .sort()
          .join('|');
        return [plugin.name, settingsSignature, quickSettingsSignature].join('::');
      })
      .sort()
      .join('||')
  ), [pluginSnapshot.plugins]);

  const schemaPlugins = React.useMemo(
    () => pluginSnapshot.plugins,
    [operatorSettingsSchemaSignature],
  );
  const liveStrategy = operators
    .find((operator) => operator.id === operatorId)?.strategy.name;
  const showStrategySelector = shouldShowAutomationStrategySelector(pluginSnapshot.plugins, filter);

  React.useEffect(() => {
    if (liveStrategy) setCurrentStrategy(liveStrategy);
  }, [liveStrategy]);

  const buildSettingsWithDefaults = React.useCallback((
    remoteMap: Record<string, Record<string, unknown>>,
  ): Record<string, Record<string, unknown>> => {
    const nextMap: Record<string, Record<string, unknown>> = {};

    for (const plugin of schemaPlugins) {
      const current = remoteMap[plugin.name] ?? {};
      const nextSettings: Record<string, unknown> = {};
      for (const [key, descriptor] of Object.entries(plugin.settings ?? {})) {
        if (descriptor.scope === 'operator' && descriptor.type !== 'info') {
          nextSettings[key] = key in current ? current[key] : descriptor.default;
        }
      }

      if (Object.keys(nextSettings).length > 0 || plugin.name in remoteMap) {
        nextMap[plugin.name] = nextSettings;
      }
    }

    return nextMap;
  }, [schemaPlugins]);

  const activeGroups = React.useMemo<PluginQuickGroup[]>(() => {
    const automationPanels = getVisiblePluginPanelsForSlot({
      plugins: pluginSnapshot.plugins,
      panelContributions: pluginSnapshot.panelContributions,
      getMeta,
      operatorId,
      slot: 'automation',
      pluginGeneration: pluginSnapshot.generation,
      initialPanelMeta: pluginSnapshot.panelMeta,
    });
    const panelsByPlugin = new Map<string, VisiblePluginPanelEntry[]>();
    for (const panel of automationPanels) {
      const existing = panelsByPlugin.get(panel.pluginName) ?? [];
      existing.push(panel);
      panelsByPlugin.set(panel.pluginName, existing);
    }

    return pluginSnapshot.plugins
      .map((plugin, index) => ({ plugin, index }))
      .filter(({ plugin }) => pluginMatchesAutomationFilter(plugin, filter))
      .filter((plugin) => {
        const settings = getOperatorQuickSettings(plugin.plugin);
        const actions = plugin.plugin.quickActions ?? [];
        const panels = panelsByPlugin.get(plugin.plugin.name) ?? [];
        if (settings.length === 0 && actions.length === 0 && panels.length === 0) {
          return false;
        }
        if (plugin.plugin.type === 'strategy') {
          return plugin.plugin.assignedOperatorIds?.includes(operatorId) ?? false;
        }
        return plugin.plugin.enabled;
      })
      .sort((left, right) => {
        const rankDiff = getQuickGroupRank(left.plugin) - getQuickGroupRank(right.plugin);
        if (rankDiff !== 0) {
          return rankDiff;
        }

        return left.index - right.index;
      })
      .map((plugin) => ({
        plugin: plugin.plugin,
        settings: getOperatorQuickSettings(plugin.plugin),
        actions: plugin.plugin.quickActions ?? [],
        panels: panelsByPlugin.get(plugin.plugin.name) ?? [],
      }));
  }, [
    getMeta,
    operatorId,
    pluginSnapshot.generation,
    pluginSnapshot.panelContributions,
    pluginSnapshot.panelMeta,
    pluginSnapshot.plugins,
    filter,
  ]);

  React.useEffect(() => {
    let cancelled = false;

    setLoading(true);
    setError('');
    pluginApi.getOperatorState(operatorId)
      .then((res) => {
        if (cancelled) {
          return;
        }
        const remoteMap = res?.operatorSettings ?? {};
        setCurrentStrategy(res?.currentStrategy ?? 'standard-qso');
        const nextMap = buildSettingsWithDefaults(remoteMap);
        setDraftSettingsMap(nextMap);
        setSavedSettingsMap(nextMap);
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        logger.error('Failed to load operator plugin settings', err);
        setError(err instanceof Error ? err.message : t('automation.updateFailed'));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [buildSettingsWithDefaults, operatorId, t]);

  const getEffectiveValue = React.useCallback((
    plugin: PluginStatus,
    descriptor: PluginSettingDescriptor,
    key: string,
    source: Record<string, Record<string, unknown>>,
  ): unknown => {
    const settings = source[plugin.name] ?? {};
    return key in settings ? settings[key] : descriptor.default;
  }, []);

  const persistPluginSettings = React.useCallback(async (
    plugin: PluginStatus,
    nextPluginSettings: Record<string, unknown>,
    settingKey: string,
  ) => {
    const actionKey = `${plugin.name}:${settingKey}`;
    setSavingSettingKey(actionKey);
    setError('');

    try {
      const normalizedSettings = normalizePluginSettingsForSave(plugin, nextPluginSettings, 'operator');
      await api.updatePluginOperatorSettings(plugin.name, operatorId, normalizedSettings);
      setDraftSettingsMap((prev) => ({
        ...prev,
        [plugin.name]: normalizedSettings,
      }));
      setSavedSettingsMap((prev) => ({
        ...prev,
        [plugin.name]: normalizedSettings,
      }));
    } catch (err) {
      logger.error('Failed to update automation quick setting', err);
      setError(err instanceof Error ? err.message : t('automation.updateFailed'));
      setDraftSettingsMap((prev) => ({
        ...prev,
        [plugin.name]: savedSettingsMap[plugin.name] ?? {},
      }));
    } finally {
      setSavingSettingKey(null);
    }
  }, [operatorId, savedSettingsMap, t]);

  const handleSettingDraftChange = React.useCallback((
    pluginName: string,
    key: string,
    value: unknown,
  ) => {
    setDraftSettingsMap((prev) => ({
      ...prev,
      [pluginName]: {
        ...(prev[pluginName] ?? {}),
        [key]: value,
      },
    }));
  }, []);

  const handleBooleanToggle = React.useCallback(async (
    plugin: PluginStatus,
    key: string,
    nextValue: boolean,
  ) => {
    const nextSettings = {
      ...(draftSettingsMap[plugin.name] ?? {}),
      [key]: nextValue,
    };
    setDraftSettingsMap((prev) => ({
      ...prev,
      [plugin.name]: nextSettings,
    }));
    await persistPluginSettings(plugin, nextSettings, key);
  }, [draftSettingsMap, persistPluginSettings]);

  const handleImmediateValueChange = React.useCallback(async (
    plugin: PluginStatus,
    key: string,
    nextValue: string,
  ) => {
    const nextSettings = {
      ...(draftSettingsMap[plugin.name] ?? {}),
      [key]: nextValue,
    };
    setDraftSettingsMap((prev) => ({
      ...prev,
      [plugin.name]: nextSettings,
    }));
    await persistPluginSettings(plugin, nextSettings, key);
  }, [draftSettingsMap, persistPluginSettings]);

  const handleSaveDraftSetting = React.useCallback(async (
    plugin: PluginStatus,
    key: string,
  ) => {
    const descriptor = plugin.settings?.[key];
    if (!descriptor) {
      return;
    }

    const currentSettings = {
      ...(savedSettingsMap[plugin.name] ?? {}),
      ...(draftSettingsMap[plugin.name] ?? {}),
    };
    const currentValue = getEffectiveValue(plugin, descriptor, key, draftSettingsMap);
    const validationIssue = getPluginSettingValidationIssue(plugin.name, key, descriptor, currentValue, currentSettings);
    if (validationIssue) {
      return;
    }

    await persistPluginSettings(plugin, draftSettingsMap[plugin.name] ?? {}, key);
  }, [draftSettingsMap, getEffectiveValue, persistPluginSettings, savedSettingsMap]);

  const handleButtonAction = React.useCallback(async (plugin: PluginStatus, action: PluginQuickAction) => {
    if (isTransmitControlPluginPaused(plugin, operatorId)) {
      return;
    }
    const actionKey = `${plugin.name}:${action.id}`;
    setRunningButtonKey(actionKey);
    setError('');

    try {
      connection.state.radioService?.sendPluginUserAction(plugin.name, action.id, operatorId);
    } catch (err) {
      logger.error('Failed to run plugin quick action', err);
      setError(err instanceof Error ? err.message : t('automation.updateFailed'));
    } finally {
      window.setTimeout(() => {
        setRunningButtonKey((current) => current === actionKey ? null : current);
      }, 250);
    }
  }, [connection.state.radioService, operatorId, t]);

  const handleTogglePluginPause = React.useCallback(async (plugin: PluginStatus) => {
    const nextPaused = !isTransmitControlPluginPaused(plugin, operatorId);
    setPausingPluginName(plugin.name);
    setError('');

    try {
      await pluginApi.setOperatorPluginPaused(plugin.name, operatorId, nextPaused);
    } catch (err) {
      logger.error('Failed to update automation pause state', err);
      setError(err instanceof Error ? err.message : t('automation.pauseUpdateFailed', 'Failed to update automation pause state.'));
    } finally {
      setPausingPluginName(null);
    }
  }, [operatorId, t]);

  const strategyFeatures = pluginSnapshot.plugins
    .find((plugin) => plugin.type === 'strategy' && plugin.name === currentStrategy)?.strategyFeatures;
  const availablePlugins = getAvailableAutomationPlugins(pluginSnapshot.plugins, filter);
  const availableSection = availablePlugins.length > 0 ? (
    <AvailableAutomationPlugins plugins={availablePlugins} />
  ) : null;

  if (loading) {
    return <AutomationSettingsPanelSkeleton className={className} paddingClassName={paddingClassName} />;
  }

  if (!showStrategySelector && activeGroups.length === 0) {
    return (
      <div className={`${className} max-w-full min-w-0 space-y-2.5 ${paddingClassName}`}>
        <div className="py-2 text-xs text-muted/75">
          {t('automation.empty', 'No quick automation actions are available for this operator.')}
        </div>
        {availableSection}
      </div>
    );
  }

  return (
    <div className={`${className} max-w-full min-w-0 space-y-2.5 ${paddingClassName}`}>
      {error && (
        <div className="rounded-md border border-danger/30 bg-danger-soft px-2.5 py-2 text-[11px] leading-5 text-danger-soft-foreground">
          {error}
        </div>
      )}

      {showStrategySelector && (
        <section className="space-y-1.5">
          <div className="px-1 text-[10px] uppercase tracking-[0.12em] text-muted/75">
            {t('plugins.automationStrategy', 'QSO Workflow')}
          </div>
          <PluginStrategySelector
            operatorId={operatorId}
            currentStrategy={currentStrategy}
            onStrategyChange={setCurrentStrategy}
            compact
          />
        </section>
      )}

      {activeGroups.map(({ plugin, settings, actions, panels }) => {
        const canPausePlugin = isTransmitControlPlugin(plugin);
        const isPluginPaused = isTransmitControlPluginPaused(plugin, operatorId);
        const pauseActionLabel = isPluginPaused
          ? t('automation.resumePlugin', 'Resume')
          : t('automation.pausePlugin', 'Pause');
        const usage = plugin.type === 'strategy' ? null : getPluginUsageState(plugin, operatorId, {
          strategyFeatures,
          operatorSettings: savedSettingsMap[plugin.name] ?? {},
        });
        return (
        <section key={plugin.name} className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="min-w-0 truncate text-[10px] uppercase tracking-[0.12em] text-muted/75">
              {resolvePluginName(plugin.name, plugin.name)}
            </div>
            {usage && <PluginUsageChip plugin={plugin} usage={usage} className="ml-auto h-5" />}
            {canPausePlugin && (
              <Tooltip>
                <Button
                  isIconOnly
                  size="sm"
                  variant={isPluginPaused ? 'tertiary' : 'ghost'}
                  className={`h-6 w-6 min-w-6 shrink-0 rounded-full text-[10px] ${
                    isPluginPaused ? 'bg-warning-soft text-warning-soft-foreground' : ''
                  }`}
                  isPending={pausingPluginName === plugin.name}
                  aria-label={pauseActionLabel}
                  onPress={() => void handleTogglePluginPause(plugin)}
                >
                  {pausingPluginName === plugin.name
                    ? QUICK_ACTION_SPINNER
                    : <FontAwesomeIcon icon={isPluginPaused ? faPlay : faPause} />}
                </Button>
                <Tooltip.Content placement="left" offset={6}>{pauseActionLabel}</Tooltip.Content>
              </Tooltip>
            )}
          </div>

          {isPluginPaused && (
            <div className="rounded-md border border-warning/70 bg-warning-soft/70 px-2.5 py-1.5 text-[11px] leading-4 text-warning-soft-foreground dark:border-warning/40 dark:bg-warning/10 dark:text-warning">
              {t('automation.pluginPausedHint', 'Automation is paused for this operator.')}
            </div>
          )}
          {usage && (usage.state === 'pending' || usage.state === 'blocked') && (
            <AutomationUsageHint plugin={plugin} usage={usage} strategyName={currentStrategy} />
          )}

          {settings.length > 0 && (
            <div className="space-y-1.5">
              {settings.map((entry) => {
                const descriptor = plugin.settings?.[entry.settingKey];
                if (!descriptor || descriptor.type === 'info') {
                  return null;
                }

                const currentSettings = {
                  ...(savedSettingsMap[plugin.name] ?? {}),
                  ...(draftSettingsMap[plugin.name] ?? {}),
                };
                if (!isPluginSettingVisible(descriptor, currentSettings)) {
                  return null;
                }
                const currentValue = getEffectiveValue(plugin, descriptor, entry.settingKey, draftSettingsMap);
                const savedValue = getEffectiveValue(plugin, descriptor, entry.settingKey, savedSettingsMap);
                const dirty = !arePluginSettingValuesEqual(
                  descriptor,
                  currentValue,
                  savedValue,
                  plugin.name,
                  entry.settingKey,
                );
                const validationIssue = getPluginSettingValidationIssue(
                  plugin.name,
                  entry.settingKey,
                  descriptor,
                  currentValue,
                  currentSettings,
                );
                const validationMessage = validationIssue
                  ? resolvePluginLabel(validationIssue.key, plugin.name).replace('{{line}}', String(validationIssue.params?.line ?? ''))
                    .replace('{{band}}', String(validationIssue.params?.band ?? ''))
                  : '';
                const fieldId = `${plugin.name}:${entry.settingKey}`;
                const label = resolvePluginLabel(descriptor.label, plugin.name);
                const descriptionKey = getPluginSettingDescriptionKey(
                  plugin.name,
                  entry.settingKey,
                  descriptor,
                  currentSettings,
                );
                const description = descriptionKey ? resolvePluginLabel(descriptionKey, plugin.name) : '';
                const renderQuickLabel = (className = 'flex-1 text-[11px] text-muted') => (
                  <PluginSettingLabelWithHelp
                    label={label}
                    description={description}
                    helpLabel={description ? `${label}: ${description}` : undefined}
                    className={className}
                    textClassName="truncate"
                    stopPropagation
                  />
                );

                if (descriptor.type === 'boolean') {
                  const isEnabled = currentValue === true;
                  return (
                    <Button
                      key={fieldId}
                      size="sm"
                      variant="ghost"
                      className={`h-8 w-full min-w-0 justify-between rounded-md border border-border/70 px-2.5 ${
                        isEnabled ? 'bg-accent-soft text-accent-soft-foreground' : 'bg-surface text-foreground'
                      }`}
                      isDisabled={savingSettingKey === fieldId}
                      isPending={visibleSavingSettingKey === fieldId}
                      onPress={() => {
                        void handleBooleanToggle(plugin, entry.settingKey, !isEnabled);
                      }}
                    >
                      {renderQuickLabel('flex-1 text-xs')}
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                        {visibleSavingSettingKey === fieldId ? QUICK_ACTION_SPINNER : (
                          <FontAwesomeIcon
                            icon={faCheck}
                            className={isEnabled ? 'text-accent-soft-foreground' : 'opacity-0'}
                          />
                        )}
                      </span>
                    </Button>
                  );
                }

                if (descriptor.type === 'string' && descriptor.options?.length) {
                  const selectedValue = String(currentValue ?? descriptor.default ?? '');
                  const hasSelectedOption = descriptor.options.some((option) => option.value === selectedValue);
                  return (
                    <div
                      key={fieldId}
                      className="rounded-md border border-border/70 bg-surface px-2.5 py-2"
                    >
                      <div className="mb-1">{renderQuickLabel()}</div>
                      <Select
                        fullWidth
                        aria-label={label}
                        value={hasSelectedOption ? selectedValue : null}
                        isDisabled={savingSettingKey === fieldId}
                        onChange={(key) => {
                          // Choosing the selected option again never clears it.
                          if (key == null || Array.isArray(key)) return;
                          void handleImmediateValueChange(plugin, entry.settingKey, String(key));
                        }}
                      >
                        <Select.Trigger className="min-h-8 h-8 px-2 rounded-md">
                          <Select.Value className="text-xs" />
                          <Select.Indicator />
                        </Select.Trigger>
                        <Select.Popover className="min-w-[180px]">
                          <ListBox>
                            {(descriptor.options ?? []).map((option) => (
                              <ListBox.Item
                                key={option.value}
                                id={option.value}
                                textValue={resolvePluginLabel(option.label, plugin.name)}
                              >
                                {resolvePluginLabel(option.label, plugin.name)}
                                <ListBox.ItemIndicator />
                              </ListBox.Item>
                            ))}
                          </ListBox>
                        </Select.Popover>
                      </Select>
                    </div>
                  );
                }

                if (descriptor.type === 'string[]') {
                  if (descriptor.options?.length) {
                    const selectedValues = typeof currentValue === 'string'
                      ? currentValue.split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean)
                      : Array.isArray(currentValue)
                        ? currentValue.filter((item): item is string => typeof item === 'string')
                        : [];
                    return (
                      <div
                        key={fieldId}
                        className="rounded-md border border-border/70 bg-surface px-2.5 py-2"
                      >
                        <div className="mb-1 flex items-center justify-between gap-2">
                          {renderQuickLabel()}
                          {dirty && (
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-6 min-w-0 rounded-md px-2 text-[11px]"
                              isDisabled={Boolean(validationIssue) || savingSettingKey === fieldId}
                              isPending={visibleSavingSettingKey === fieldId}
                              onPress={() => void handleSaveDraftSetting(plugin, entry.settingKey)}
                              >
                              {t('common:button.save')}
                              {visibleSavingSettingKey === fieldId && QUICK_ACTION_SPINNER}
                              </Button>
                          )}
                        </div>
                        <Select
                          fullWidth
                          aria-label={label}
                          selectionMode="multiple"
                          value={selectedValues}
                          isDisabled={savingSettingKey === fieldId}
                          onChange={(keys) => {
                            handleSettingDraftChange(
                              plugin.name,
                              entry.settingKey,
                              (Array.isArray(keys) ? keys : keys == null ? [] : [keys]).map(String),
                            );
                          }}
                        >
                          <Select.Trigger className="min-h-8 px-2 rounded-md">
                            <Select.Value className="whitespace-normal text-xs" />
                            <Select.Indicator />
                          </Select.Trigger>
                          <Select.Popover className="min-w-[220px]">
                            <ListBox>
                              {(descriptor.options ?? []).map((option) => (
                                <ListBox.Item
                                  key={option.value}
                                  id={option.value}
                                  textValue={resolvePluginLabel(option.label, plugin.name)}
                                >
                                  {resolvePluginLabel(option.label, plugin.name)}
                                  <ListBox.ItemIndicator />
                                </ListBox.Item>
                              ))}
                            </ListBox>
                          </Select.Popover>
                        </Select>
                      </div>
                    );
                  }

                  const textValue = typeof currentValue === 'string'
                    ? currentValue
                    : Array.isArray(currentValue)
                      ? currentValue.filter((item): item is string => typeof item === 'string').join('\n')
                      : '';
                  return (
                    <div
                      key={fieldId}
                      className="rounded-md border border-border/70 bg-surface px-2.5 py-2"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        {renderQuickLabel()}
                        {dirty && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-6 min-w-0 rounded-md px-2 text-[11px]"
                            isDisabled={Boolean(validationIssue) || savingSettingKey === fieldId}
                            isPending={visibleSavingSettingKey === fieldId}
                            onPress={() => void handleSaveDraftSetting(plugin, entry.settingKey)}
                            >
                            {t('common:button.save')}
                            {visibleSavingSettingKey === fieldId && QUICK_ACTION_SPINNER}
                            </Button>
                        )}
                      </div>
                      <TextField
                        fullWidth
                        aria-label={label}
                        value={textValue}
                        onChange={(value) => handleSettingDraftChange(plugin.name, entry.settingKey, value)}
                        isInvalid={Boolean(validationIssue)}
                      >
                        {/* Two to six lines, growing with the text where the browser supports field sizing. */}
                        <TextArea
                          rows={2}
                          className="text-xs leading-5 rounded-md px-2 py-1 shadow-none resize-none [field-sizing:content] min-h-[3.25rem] max-h-[8.25rem]"
                        />
                        {validationMessage && <FieldError className="text-[11px]">{validationMessage}</FieldError>}
                      </TextField>
                    </div>
                  );
                }

                if (usesGeneratedSettingEditor(descriptor)) {
                  return (
                    <div key={fieldId} className="space-y-1.5">
                      {dirty && (
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-6 min-w-0 rounded-md px-2 text-[11px]"
                            isDisabled={Boolean(validationIssue) || savingSettingKey === fieldId}
                            isPending={visibleSavingSettingKey === fieldId}
                            onPress={() => void handleSaveDraftSetting(plugin, entry.settingKey)}
                            >
                            {t('common:button.save')}
                            {visibleSavingSettingKey === fieldId && QUICK_ACTION_SPINNER}
                            </Button>
                        </div>
                      )}
                      <PluginSettingField
                        fieldKey={entry.settingKey}
                        descriptor={descriptor}
                        value={currentValue}
                        onChange={(value) => handleSettingDraftChange(plugin.name, entry.settingKey, value)}
                        pluginName={plugin.name}
                        settings={currentSettings}
                      />
                    </div>
                  );
                }

                if (descriptor.type === 'number') {
                  return (
                    <div
                      key={fieldId}
                      className="rounded-md border border-border/70 bg-surface px-2.5 py-2"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        {renderQuickLabel()}
                        {dirty && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-6 min-w-0 rounded-md px-2 text-[11px]"
                            isDisabled={Boolean(validationIssue) || savingSettingKey === fieldId}
                            isPending={visibleSavingSettingKey === fieldId}
                            onPress={() => void handleSaveDraftSetting(plugin, entry.settingKey)}
                            >
                            {t('common:button.save')}
                            {visibleSavingSettingKey === fieldId && QUICK_ACTION_SPINNER}
                            </Button>
                        )}
                      </div>
                      <TextField
                        fullWidth
                        type="number"
                        aria-label={label}
                        value={String(currentValue ?? descriptor.default ?? '')}
                        onChange={(value) => {
                          handleSettingDraftChange(
                            plugin.name,
                            entry.settingKey,
                            value === '' ? '' : Number(value),
                          );
                        }}
                      >
                        <Input
                          min={descriptor.min}
                          max={descriptor.max}
                          className="text-xs min-h-8 h-8 rounded-md px-2 shadow-none"
                        />
                      </TextField>
                    </div>
                  );
                }

                return (
                  <div
                    key={fieldId}
                    className="rounded-md border border-border/70 bg-surface px-2.5 py-2"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      {renderQuickLabel()}
                      {dirty && (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-6 min-w-0 rounded-md px-2 text-[11px]"
                          isDisabled={Boolean(validationIssue) || savingSettingKey === fieldId}
                          isPending={visibleSavingSettingKey === fieldId}
                          onPress={() => void handleSaveDraftSetting(plugin, entry.settingKey)}
                          >
                          {t('common:button.save')}
                          {visibleSavingSettingKey === fieldId && QUICK_ACTION_SPINNER}
                          </Button>
                      )}
                    </div>
                    <TextField
                      fullWidth
                      aria-label={label}
                      value={String(currentValue ?? '')}
                      onChange={(value) => handleSettingDraftChange(plugin.name, entry.settingKey, value)}
                      isInvalid={Boolean(validationIssue)}
                    >
                      <Input className="text-xs min-h-8 h-8 rounded-md px-2 shadow-none" />
                      {validationMessage && <FieldError className="text-[11px]">{validationMessage}</FieldError>}
                    </TextField>
                  </div>
                );
              })}
            </div>
          )}

          {panels.length > 0 && (
            <div className={`space-y-1.5 ${isPluginPaused ? 'pointer-events-none opacity-55 grayscale-[0.2]' : ''}`}>
              {panels
                .map((entry) => (
                  <PluginPanelRenderer
                    key={entry.key}
                    pluginName={entry.pluginName}
                    operatorId={operatorId}
                    panelId={entry.panel.id}
                    pluginGeneration={entry.pluginGeneration}
                    title={entry.resolvedTitle}
                    component={entry.panel.component}
                    pageId={entry.panel.pageId}
                    params={entry.panel.params}
                    variant="inline"
                    initialPanelMeta={entry.initialPanelMeta}
                  />
                ))}
            </div>
          )}

          {actions.length > 0 && (
            <div className="space-y-1">
              {actions.map((action) => {
                const actionKey = `${plugin.name}:${action.id}`;
                return (
                  <Button
                    key={actionKey}
                    size="sm"
                    variant="tertiary"
                    className="h-8 w-full min-w-0 justify-start rounded-md px-2.5 text-xs"
                    isPending={visibleRunningButtonKey === actionKey}
                    isDisabled={isPluginPaused}
                    onPress={() => void handleButtonAction(plugin, action)}
                  >
                    {resolvePluginLabel(action.label, plugin.name)}
                    {visibleRunningButtonKey === actionKey && QUICK_ACTION_SPINNER}
                  </Button>
                );
              })}
            </div>
          )}
        </section>
        );
      })}
      {availableSection}
    </div>
  );
};

const AutomationUsageHint: React.FC<{
  plugin: PluginStatus;
  usage: ReturnType<typeof getPluginUsageState>;
  strategyName?: string;
}> = ({ plugin, usage, strategyName }) => {
  const explanation = usePluginUsageExplanation(plugin, usage, strategyName);
  if (!explanation) return null;
  return (
    <div className={`rounded-md px-2.5 py-1.5 text-[11px] leading-4 ${
      usage.state === 'blocked'
        ? 'bg-danger-soft/70 text-danger-soft-foreground'
        : 'bg-warning-soft/70 text-warning-soft-foreground'
    }`}
    >
      {explanation}
    </div>
  );
};

/**
 * Installed automation plugins that are not on, collapsed by default. Each links to its
 * card in settings; nothing is turned on from here.
 */
const AvailableAutomationPlugins: React.FC<{ plugins: PluginStatus[] }> = ({ plugins }) => {
  const { t } = useTranslation('settings');
  const overlayState = React.useContext(OverlayTriggerStateContext);
  const learnMore = (pluginName: string) => {
    overlayState?.close();
    openSettingsPage('plugins_automation', pluginName);
  };
  return (
    <Disclosure className="border-t border-separator/70 pt-1.5">
      <Disclosure.Heading>
        <Disclosure.Trigger className="flex w-full items-center justify-between gap-2 px-1 py-1 text-[10px] uppercase tracking-[0.12em] text-muted/75">
          {t('automation.availablePlugins', { count: plugins.length })}
          <Disclosure.Indicator className="size-3" />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <ul className="space-y-1 pt-1">
          {plugins.map((plugin) => (
            <li key={plugin.name} className="flex items-start gap-2 rounded-md bg-surface-secondary px-2.5 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-foreground">{resolvePluginName(plugin.name, plugin.name)}</div>
                <div className="line-clamp-2 text-[11px] leading-4 text-muted">
                  {resolvePluginDescription(plugin.name, plugin.description)}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 shrink-0 px-1.5 text-[11px] text-accent"
                onPress={() => learnMore(plugin.name)}
              >
                {t('automation.learnMore')}
              </Button>
            </li>
          ))}
        </ul>
      </Disclosure.Content>
    </Disclosure>
  );
};
