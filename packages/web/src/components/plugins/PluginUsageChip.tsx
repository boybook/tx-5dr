import React from 'react';
import { useTranslation } from 'react-i18next';
import { Chip } from '@heroui/react';
import type { PluginStatus } from '@tx5dr/contracts';
import { resolvePluginLabel, resolvePluginName } from '../../utils/pluginLocales';
import { PluginAutoDisableDetails } from './PluginAutoDisableDetails';
import { resolvePluginIntro } from './pluginIntro';
import type { PluginUsage, PluginUsageState } from './pluginUsageState';

export const PLUGIN_USAGE_CHIP_COLOR: Record<PluginUsageState, 'default' | 'warning' | 'success' | 'accent' | 'danger'> = {
  off: 'default',
  pending: 'warning',
  active: 'success',
  paused: 'accent',
  blocked: 'danger',
};

/** The sentence that explains a pending or blocked status, or null when there is none. */
export function usePluginUsageExplanation(plugin: PluginStatus, usage: PluginUsage, strategyName?: string): string | null {
  const { t } = useTranslation('settings');
  const strategy = strategyName ? resolvePluginName(strategyName, strategyName) : '';
  switch (usage.reason) {
    case 'auto-call-not-armed':
      return resolvePluginIntro(plugin.name).pendingHint ?? t('plugins.cards.pendingAutoCall');
    case 'switch-off': {
      const descriptor = usage.settingKey ? plugin.settings?.[usage.settingKey] : undefined;
      return resolvePluginIntro(plugin.name).pendingHint ?? t('plugins.cards.pendingSwitch', {
        setting: descriptor ? resolvePluginLabel(descriptor.label, plugin.name) : usage.settingKey,
      });
    }
    case 'no-operator':
      return t('plugins.cards.pendingNoOperator');
    case 'target-queue-strategy':
      return t('plugins.cards.blockedTargetQueue', { strategy });
    case 'manual-initiation-strategy':
      return t('plugins.cards.blockedManualInitiation', { strategy });
    default:
      return null;
  }
}

/** A plugin's usage state for one operator; an auto-disabled plugin shows its failure details. */
export const PluginUsageChip: React.FC<{ plugin: PluginStatus; usage: PluginUsage; className?: string }> = ({ plugin, usage, className }) => {
  const { t } = useTranslation('settings');
  if (plugin.autoDisabled) return <PluginAutoDisableDetails plugin={plugin} />;
  return (
    <Chip size="sm" variant="soft" color={PLUGIN_USAGE_CHIP_COLOR[usage.state]} className={`shrink-0 text-xs ${className ?? ''}`}>
      <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
      <Chip.Label>{t(`plugins.usage.${usage.state}`)}</Chip.Label>
    </Chip>
  );
};
