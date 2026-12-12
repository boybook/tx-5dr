import { useCallback, useEffect, useMemo, useState } from 'react';
import { UserRole, type PluginStatus } from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { usePluginSnapshot } from '../../hooks/usePluginSnapshot';
import { useHasMinRole } from '../../store/authStore';
import { useCurrentOperatorId, useOperators } from '../../store/radio/hooks';
import { createLogger } from '../../utils/logger';
import { pluginApi } from '../../utils/pluginApi';
import { getPluginUsageState, type PluginUsage } from './pluginUsageState';

const logger = createLogger('PluginPageData');

type SettingsByPlugin = Record<string, Record<string, unknown>>;

const hasGlobalSettings = (plugin: PluginStatus) => Object.values(plugin.settings ?? {}).some(
  (descriptor) => (descriptor.scope ?? 'global') === 'global' && descriptor.type !== 'info' && !descriptor.hidden,
);

/**
 * Data shared by the plugin settings pages: the operator the page shows, that operator's
 * saved plugin settings and QSO workflow, global plugin settings (administrators only,
 * the Host does not give them to other roles) and each plugin's usage state.
 *
 * Every write on these pages applies at once; the saved maps are updated in place after
 * a successful write and reloaded when the plugin snapshot changes.
 */
export function usePluginPageData() {
  const snapshot = usePluginSnapshot();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const { operators } = useOperators();
  const { currentOperatorId } = useCurrentOperatorId();
  const [chosenOperatorId, setOperatorId] = useState<string | null>(currentOperatorId ?? null);
  const operatorId = operators.some((operator) => operator.id === chosenOperatorId)
    ? chosenOperatorId
    : (operators.find((operator) => operator.id === currentOperatorId)?.id ?? operators[0]?.id ?? null);
  const operator = operators.find((entry) => entry.id === operatorId) ?? null;

  const [operatorSettings, setOperatorSettings] = useState<{ operatorId: string | null; byPlugin?: SettingsByPlugin }>({ operatorId: null });
  const [stateStrategy, setStateStrategy] = useState<string | null>(null);
  const [globalSettings, setGlobalSettings] = useState<SettingsByPlugin>({});

  useEffect(() => {
    if (!operatorId) return;
    let cancelled = false;
    pluginApi.getOperatorState(operatorId)
      .then((state) => {
        if (cancelled) return;
        setOperatorSettings({ operatorId, byPlugin: state?.operatorSettings ?? {} });
        setStateStrategy(state?.currentStrategy ?? null);
      })
      .catch((err: unknown) => logger.error('Failed to load operator plugin state', err));
    return () => { cancelled = true; };
  }, [operatorId, snapshot.generation]);

  const globalPluginNames = useMemo(
    () => snapshot.plugins.filter(hasGlobalSettings).map((plugin) => plugin.name).join('\n'),
    [snapshot.plugins],
  );

  useEffect(() => {
    if (!isAdmin || !globalPluginNames) return;
    let cancelled = false;
    void Promise.all(globalPluginNames.split('\n').map(async (name) => {
      try {
        const response = await api.getPluginGlobalSettings(name);
        return [name, response?.settings ?? {}] as const;
      } catch (err: unknown) {
        logger.error('Failed to load plugin global settings', err);
        return null;
      }
    })).then((entries) => {
      if (cancelled) return;
      setGlobalSettings(Object.fromEntries(entries.filter((entry): entry is readonly [string, Record<string, unknown>] => entry !== null)));
    });
    return () => { cancelled = true; };
  }, [globalPluginNames, isAdmin, snapshot.generation]);

  const operatorSettingsByPlugin = operatorSettings.operatorId === operatorId ? operatorSettings.byPlugin : undefined;
  const strategyName = operator?.strategy.name ?? stateStrategy ?? undefined;
  const strategy = snapshot.plugins.find((plugin) => plugin.type === 'strategy' && plugin.name === strategyName) ?? null;

  const getUsage = useCallback((plugin: PluginStatus): PluginUsage => getPluginUsageState(plugin, operatorId, {
    strategyFeatures: strategy?.strategyFeatures,
    operatorSettings: operatorSettingsByPlugin?.[plugin.name] ?? (operatorSettingsByPlugin ? {} : undefined),
    globalSettings: isAdmin ? globalSettings[plugin.name] : undefined,
  }), [globalSettings, isAdmin, operatorId, operatorSettingsByPlugin, strategy?.strategyFeatures]);

  const applyOperatorSettings = useCallback((pluginName: string, settings: Record<string, unknown>) => {
    setOperatorSettings((previous) => previous.operatorId === operatorId
      ? { operatorId, byPlugin: { ...(previous.byPlugin ?? {}), [pluginName]: settings } }
      : previous);
  }, [operatorId]);

  const applyGlobalSettings = useCallback((pluginName: string, settings: Record<string, unknown>) => {
    setGlobalSettings((previous) => ({ ...previous, [pluginName]: settings }));
  }, []);

  return {
    snapshot,
    plugins: snapshot.plugins,
    isAdmin,
    operators,
    operator,
    operatorId,
    setOperatorId,
    strategy,
    strategyName,
    setStrategyName: setStateStrategy,
    operatorSettingsByPlugin,
    globalSettings,
    getUsage,
    applyOperatorSettings,
    applyGlobalSettings,
  };
}

export type PluginPageData = ReturnType<typeof usePluginPageData>;
