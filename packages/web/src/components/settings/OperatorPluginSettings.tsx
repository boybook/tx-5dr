import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginStatus } from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { createLogger } from '../../utils/logger';
import { pluginApi } from '../../utils/pluginApi';
import { usePluginSnapshot } from '../../hooks/usePluginSnapshot';
import { PluginStrategySelector } from '../plugins/PluginStrategySelector';
import { isTransmitControlPlugin, isTransmitControlPluginPaused } from '../radio/operators/radioOperatorAutomation';
import {
  arePluginSettingValuesEqual,
  getPluginSettingValidationIssue,
  isPluginSettingVisible,
  normalizePluginSettingsForSave,
} from '../../utils/pluginSettings';
import { PluginOperatorSettingsForm, getDefaultOperatorPluginSettings } from '../plugins/PluginOperatorSettingsForm';
import { useSettingsDraft } from './settingsDraft';
import { SettingsList, SettingsRow } from './SettingsLayout';
import { resolvePluginName } from '../../utils/pluginLocales';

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
 * Operator-scope plugin settings, shown inside an operator card.
 *
 * Field changes are a settings draft (see settingsDraft.tsx): the settings dialog's save button saves them.
 * Choosing a strategy and pausing automation are actions, so they still apply at once.
 * Data: GET /api/plugins/operators/:operatorId; saved with PUT /api/plugins/:name/operator/:id/settings.
 */
export const OperatorPluginSettings: React.FC<OperatorPluginSettingsProps> = ({ operatorId, onInvalid, leadingRows }) => {
  const { t } = useTranslation('settings');
  const pluginSnapshot = usePluginSnapshot();
  const plugins = pluginSnapshot.plugins;
  const [settingsMap, setSettingsMap] = useState<SettingsMap>({});
  const [originalSettingsMap, setOriginalSettingsMap] = useState<SettingsMap>({});
  const [pausingMap, setPausingMap] = useState<Record<string, boolean>>({});
  const [pauseErrorMap, setPauseErrorMap] = useState<Record<string, string>>({});
  const [currentStrategy, setCurrentStrategy] = useState('standard-qso');

  // Enabled plugins with operator-scope settings
  const relevantPlugins = useMemo(() => plugins.filter(p =>
    (
      (p.type === 'strategy'
        ? (p.assignedOperatorIds?.includes(operatorId) ?? false)
        : p.enabled)
    ) && Object.values(p.settings ?? {}).some(d => d.scope === 'operator' && !d.hidden)
  ), [plugins, operatorId]);
  const settingsRef = useRef(settingsMap);
  settingsRef.current = settingsMap;
  const originalRef = useRef(originalSettingsMap);
  originalRef.current = originalSettingsMap;
  const hasStrategyChoice = plugins.filter((plugin) => plugin.type === 'strategy').length > 1;

  const dirtyPlugins = relevantPlugins.filter(plugin => (
    isPluginDirty(plugin, settingsMap[plugin.name], originalSettingsMap[plugin.name])
  ));
  const isDirty = dirtyPlugins.length > 0;

  useEffect(() => {
    pluginApi.getOperatorState(operatorId)
      .then((res) => {
        const remoteMap = res?.operatorSettings ?? {};
        setCurrentStrategy(res?.currentStrategy ?? 'standard-qso');
        const nextOriginal: SettingsMap = {};

        relevantPlugins.forEach((plugin) => {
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
        relevantPlugins.forEach((plugin) => {
          if (isPluginDirty(plugin, prevSettings[plugin.name], prevOriginal[plugin.name])) {
            nextSettings[plugin.name] = prevSettings[plugin.name];
          }
        });
        setOriginalSettingsMap(nextOriginal);
        setSettingsMap(nextSettings);
      })
      .catch((err: unknown) => logger.error('Failed to load operator plugin settings', err));
  }, [operatorId, pluginSnapshot.generation, relevantPlugins]);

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

  const handleTogglePause = useCallback(async (pluginName: string) => {
    const plugin = relevantPlugins.find((entry) => entry.name === pluginName);
    if (!plugin) {
      return;
    }
    const nextPaused = !isTransmitControlPluginPaused(plugin, operatorId);
    setPausingMap(prev => ({ ...prev, [pluginName]: true }));
    setPauseErrorMap(prev => {
      const next = { ...prev };
      delete next[pluginName];
      return next;
    });
    try {
      await pluginApi.setOperatorPluginPaused(pluginName, operatorId, nextPaused);
    } catch (err: unknown) {
      logger.error('Failed to update automation pause state', err);
      setPauseErrorMap(prev => ({
        ...prev,
        [pluginName]: err instanceof Error
          ? err.message
          : t('automation.pauseUpdateFailed', 'Failed to update automation pause state.'),
      }));
    } finally {
      setPausingMap(prev => ({ ...prev, [pluginName]: false }));
    }
  }, [operatorId, relevantPlugins, t]);

  const renderForm = (plugin: PluginStatus) => (
    <PluginOperatorSettingsForm
      key={plugin.name}
      layout="rows"
      plugin={plugin}
      settings={settingsMap[plugin.name] ?? {}}
      originalSettings={originalSettingsMap[plugin.name] ?? {}}
      onChange={(key, value) => handleChange(plugin.name, key, value)}
      canToggleAutomationPause={isTransmitControlPlugin(plugin)}
      isAutomationPaused={isTransmitControlPluginPaused(plugin, operatorId)}
      isAutomationPauseUpdating={pausingMap[plugin.name]}
      onToggleAutomationPause={() => { void handleTogglePause(plugin.name); }}
      automationPauseError={pauseErrorMap[plugin.name]}
    />
  );
  const strategyPlugins = relevantPlugins.filter(plugin => plugin.type === 'strategy');
  const otherPlugins = relevantPlugins.filter(plugin => plugin.type !== 'strategy');

  // The QSO group: the owner's rows, the workflow choice, then the chosen workflow's own settings.
  // Each other plugin gets a group of its own, headed by its name.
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
        {strategyPlugins.map(renderForm)}
      </SettingsList>
      {otherPlugins.map(plugin => (
        <SettingsList key={plugin.name} title={resolvePluginName(plugin.name, plugin.name)}>
          {renderForm(plugin)}
        </SettingsList>
      ))}
    </>
  );
};
