import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@heroui/react';
import type { PluginStatus } from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { createLogger } from '../../utils/logger';
import { pluginApi } from '../../utils/pluginApi';
import { usePluginSnapshot } from '../../hooks/usePluginSnapshot';
import { PluginStrategySelector } from '../plugins/PluginStrategySelector';
import { openSettingsPage } from '../plugins/openSettingsPage';
import { getPluginSettingsPage } from '../plugins/pluginSettingsPage';
import {
  arePluginSettingValuesEqual,
  getPluginSettingValidationIssue,
  isPluginSettingVisible,
  normalizePluginSettingsForSave,
} from '../../utils/pluginSettings';
import { PluginOperatorSettingsForm, getDefaultOperatorPluginSettings } from '../plugins/PluginOperatorSettingsForm';
import { useSettingsDraft } from './settingsDraft';
import { SettingsList, SettingsRow } from './SettingsLayout';

const logger = createLogger('OperatorPluginSettings');

type SettingsMap = Record<string, Record<string, unknown>>;

interface OperatorPluginSettingsProps {
  operatorId: string;
  /** Called when a save is blocked by an invalid plugin setting, so the owner can reveal this section. */
  onInvalid?: () => void;
  /** The owner's own QSO rows, shown first in the QSO group, above the workflow choice. */
  leadingRows?: React.ReactNode;
}

const operatorKeys = (plugin: PluginStatus): string[] => Object.entries(plugin.settings ?? {})
  .filter(([, descriptor]) => descriptor.scope === 'operator' && descriptor.type !== 'info')
  .map(([key]) => key);

const isPluginDirty = (plugin: PluginStatus, current: Record<string, unknown> = {}, original: Record<string, unknown> = {}) => {
  const defaults = getDefaultOperatorPluginSettings(plugin);
  const currentWithDefaults = { ...defaults, ...current };
  const originalWithDefaults = { ...defaults, ...original };
  return operatorKeys(plugin).some((key) => {
    const descriptor = plugin.settings![key];
    return !arePluginSettingValuesEqual(descriptor, currentWithDefaults[key], originalWithDefaults[key], plugin.name, key);
  });
};

const hasValidationIssue = (plugin: PluginStatus, current: Record<string, unknown> = {}) => {
  const currentWithDefaults = { ...getDefaultOperatorPluginSettings(plugin), ...current };
  return operatorKeys(plugin).some((key) => {
    const descriptor = plugin.settings![key];
    return !descriptor.hidden
      && isPluginSettingVisible(descriptor, currentWithDefaults)
      && Boolean(getPluginSettingValidationIssue(plugin.name, key, descriptor, currentWithDefaults[key], currentWithDefaults));
  });
};

/**
 * An operator's QSO settings inside its operator card: the owner's rows, the QSO workflow
 * and the chosen workflow's own settings, plus one row that points to the automation
 * plugins page, where every other plugin is set up.
 *
 * Workflow field changes are a settings draft (see settingsDraft.tsx): the settings
 * dialog's save button saves them. Choosing a workflow applies at once.
 * Data: GET /api/plugins/operators/:operatorId; saved with PUT /api/plugins/:name/operator/:id/settings.
 */
export const OperatorPluginSettings: React.FC<OperatorPluginSettingsProps> = ({ operatorId, onInvalid, leadingRows }) => {
  const { t } = useTranslation('settings');
  const pluginSnapshot = usePluginSnapshot();
  const plugins = pluginSnapshot.plugins;
  const [settingsMap, setSettingsMap] = useState<SettingsMap>({});
  const [originalSettingsMap, setOriginalSettingsMap] = useState<SettingsMap>({});
  const [currentStrategy, setCurrentStrategy] = useState('standard-qso');

  // The workflow assigned to this operator, when it has operator-scope settings.
  const strategyPlugins = useMemo(() => plugins.filter(p =>
    p.type === 'strategy'
    && (p.assignedOperatorIds?.includes(operatorId) ?? false)
    && Object.values(p.settings ?? {}).some(d => d.scope === 'operator' && !d.hidden)
  ), [plugins, operatorId]);
  const enabledAutomationPluginCount = plugins.filter((plugin) => (
    plugin.type === 'utility'
    && plugin.enabled
    && !plugin.autoDisabled
    && getPluginSettingsPage(plugin) === 'plugins_automation'
  )).length;
  const settingsRef = useRef(settingsMap);
  settingsRef.current = settingsMap;
  const originalRef = useRef(originalSettingsMap);
  originalRef.current = originalSettingsMap;
  const hasStrategyChoice = plugins.filter((plugin) => plugin.type === 'strategy').length > 1;

  const dirtyPlugins = strategyPlugins.filter(plugin => (
    isPluginDirty(plugin, settingsMap[plugin.name], originalSettingsMap[plugin.name])
  ));
  const isDirty = dirtyPlugins.length > 0;

  useEffect(() => {
    pluginApi.getOperatorState(operatorId)
      .then((res) => {
        const remoteMap = res?.operatorSettings ?? {};
        setCurrentStrategy(res?.currentStrategy ?? 'standard-qso');
        const nextOriginal: SettingsMap = {};

        strategyPlugins.forEach((plugin) => {
          const remote = remoteMap[plugin.name] ?? {};
          const withDefaults: Record<string, unknown> = {};
          for (const [key, descriptor] of Object.entries(plugin.settings ?? {})) {
            if (descriptor.scope === 'operator' && descriptor.type !== 'info') {
              withDefaults[key] = key in remote ? remote[key] : descriptor.default;
            }
          }
          nextOriginal[plugin.name] = withDefaults;
        });

        // A plugin snapshot refresh must not throw away settings the user is still editing.
        const prevSettings = settingsRef.current;
        const prevOriginal = originalRef.current;
        const nextSettings: SettingsMap = { ...nextOriginal };
        strategyPlugins.forEach((plugin) => {
          if (isPluginDirty(plugin, prevSettings[plugin.name], prevOriginal[plugin.name])) {
            nextSettings[plugin.name] = prevSettings[plugin.name];
          }
        });
        setOriginalSettingsMap(nextOriginal);
        setSettingsMap(nextSettings);
      })
      .catch((err: unknown) => logger.error('Failed to load operator plugin settings', err));
  }, [operatorId, pluginSnapshot.generation, strategyPlugins]);

  const handleChange = useCallback((pluginName: string, key: string, value: unknown) => {
    setSettingsMap(prev => ({
      ...prev,
      [pluginName]: { ...(prev[pluginName] ?? {}), [key]: value },
    }));
  }, []);

  useSettingsDraft({
    isDirty,
    validate: () => {
      if (!dirtyPlugins.some(plugin => hasValidationIssue(plugin, settingsMap[plugin.name]))) return null;
      onInvalid?.();
      return t('plugins.operatorSettingsInvalid', 'Fix the highlighted plugin settings before saving.');
    },
    save: async () => {
      for (const plugin of dirtyPlugins) {
        const nextSettings = normalizePluginSettingsForSave(plugin, settingsMap[plugin.name] ?? {}, 'operator');
        await api.updatePluginOperatorSettings(plugin.name, operatorId, nextSettings);
        setSettingsMap(prev => ({ ...prev, [plugin.name]: nextSettings }));
        setOriginalSettingsMap(prev => ({ ...prev, [plugin.name]: nextSettings }));
      }
    },
    discard: () => setSettingsMap(originalSettingsMap),
  });

  return (
    <>
      <SettingsList title={t('plugins.operatorQsoGroup', 'QSO')}>
        {leadingRows}
        {hasStrategyChoice && (
          <SettingsRow
            label={t('plugins.automationStrategy', 'QSO Workflow')}
            control={(
              <div className="w-48">
                <PluginStrategySelector
                  hideLabel
                  operatorId={operatorId}
                  currentStrategy={currentStrategy}
                  onStrategyChange={setCurrentStrategy}
                />
              </div>
            )}
          />
        )}
        {strategyPlugins.map((plugin) => (
          <PluginOperatorSettingsForm
            key={plugin.name}
            layout="rows"
            plugin={plugin}
            settings={settingsMap[plugin.name] ?? {}}
            originalSettings={originalSettingsMap[plugin.name] ?? {}}
            onChange={(key, value) => handleChange(plugin.name, key, value)}
          />
        ))}
      </SettingsList>
      <SettingsList>
        <SettingsRow
          label={t('plugins.operatorPluginsRow.label')}
          description={t('plugins.operatorPluginsRow.description', { count: enabledAutomationPluginCount })}
          control={(
            <Button size="sm" variant="secondary" onPress={() => openSettingsPage('plugins_automation')}>
              {t('plugins.operatorPluginsRow.open')}
            </Button>
          )}
        />
      </SettingsList>
    </>
  );
};
