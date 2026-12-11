import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Label, ListBox, Select } from '@heroui/react';
import type { PluginStatus } from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { createLogger } from '../../utils/logger';
import { usePluginSnapshot } from '../../hooks/usePluginSnapshot';
import { resolvePluginName } from '../../utils/pluginLocales';

const logger = createLogger('PluginStrategySelector');

interface PluginStrategySelectorProps {
  operatorId: string;
  currentStrategy?: string;
  onStrategyChange?: (pluginName: string) => void;
  compact?: boolean;
  /** Leave out the visible label, for a row that labels the control itself. */
  hideLabel?: boolean;
}

/**
 * The operator's QSO workflow choice: applies at once through the Host and rolls back
 * the shown choice when the Host refuses it.
 */
export function useOperatorStrategyChoice(
  operatorId: string | null | undefined,
  currentStrategy: string,
  onStrategyChange?: (pluginName: string) => void,
) {
  const [selected, setSelected] = useState(currentStrategy);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSelected(currentStrategy);
  }, [operatorId, currentStrategy]);

  const choose = async (pluginName: string) => {
    if (!operatorId || pluginName === selected) return;
    const previous = selected;
    setSelected(pluginName);
    setSaving(true);
    try {
      await api.setOperatorStrategyPlugin(operatorId, pluginName);
      onStrategyChange?.(pluginName);
    } catch (err: unknown) {
      logger.error('Failed to set operator strategy', err);
      setSelected(previous);
    } finally {
      setSaving(false);
    }
  };

  return { selected, saving, choose };
}

export const PluginStrategySelector: React.FC<PluginStrategySelectorProps> = ({
  operatorId,
  currentStrategy = 'standard-qso',
  onStrategyChange,
  compact = false,
  hideLabel = false,
}) => {
  const { t } = useTranslation('settings');
  const snapshot = usePluginSnapshot();
  const { selected, saving, choose: handleChange } = useOperatorStrategyChoice(operatorId, currentStrategy, onStrategyChange);
  const strategies = snapshot.plugins.filter((plugin: PluginStatus) => plugin.type === 'strategy');

  if (strategies.length <= 1) return null;

  return (
    <Select
      aria-label={t('plugins.automationStrategy', 'QSO Workflow')}
      value={selected}
      isDisabled={saving}
      onChange={(key) => {
        if (key == null || Array.isArray(key)) return;
        const val = String(key);
        if (val) void handleChange(val);
      }}
      variant={compact ? 'secondary' : 'primary'}
      fullWidth
    >
      {!compact && !hideLabel && <Label>{t('plugins.automationStrategy', 'QSO Workflow')}</Label>}
      <Select.Trigger className={compact ? 'min-h-8 h-8 rounded-md px-2.5' : undefined}>
        <Select.Value className={compact ? 'text-xs' : undefined} />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover className={compact ? 'min-w-[180px]' : undefined}>
        <ListBox>
          {strategies.map((strategy) => {
            const label = resolvePluginName(strategy.name, strategy.description ?? strategy.name);
            return (
              <ListBox.Item key={strategy.name} id={strategy.name} textValue={label}>
                {label}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            );
          })}
        </ListBox>
      </Select.Popover>
    </Select>
  );
};
