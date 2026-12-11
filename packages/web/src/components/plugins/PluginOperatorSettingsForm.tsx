import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Spinner, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPause, faPlay } from '@fortawesome/free-solid-svg-icons';
import type { PluginStatus } from '@tx5dr/contracts';
import { PluginSettingField } from '../settings/PluginSettingField';
import { SettingsBlock, SettingsRow } from '../settings/SettingsLayout';
import { resolvePluginName } from '../../utils/pluginLocales';
import {
  arePluginSettingValuesEqual,
  getPluginSettingValidationIssue,
  isPluginSettingVisible,
} from '../../utils/pluginSettings';

interface PluginOperatorSettingsFormProps {
  plugin: PluginStatus;
  settings: Record<string, unknown>;
  originalSettings: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  /** Leave out when a surrounding form saves these settings; the form then shows no save button. */
  onSave?: () => void;
  isSaving?: boolean;
  description?: string;
  className?: string;
  canToggleAutomationPause?: boolean;
  isAutomationPaused?: boolean;
  isAutomationPauseUpdating?: boolean;
  onToggleAutomationPause?: () => void;
  automationPauseError?: string;
  /**
   * `card` (default): a bordered section with the plugin's name as its heading.
   * `rows`: only the rows, for a SettingsList whose owner gives the heading.
   */
  layout?: 'card' | 'rows';
}

export function getDefaultOperatorPluginSettings(plugin: PluginStatus): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const [key, descriptor] of Object.entries(plugin.settings ?? {})) {
    if (descriptor.scope === 'operator' && descriptor.type !== 'info') {
      defaults[key] = descriptor.default;
    }
  }
  return defaults;
}

export function hasOperatorPluginSettings(plugin: PluginStatus): boolean {
  return Object.values(plugin.settings ?? {}).some((descriptor) => descriptor.scope === 'operator' && !descriptor.hidden);
}

export function canConfigurePluginForOperator(plugin: PluginStatus, operatorId: string): boolean {
  return plugin.type !== 'strategy' || (plugin.assignedOperatorIds?.includes(operatorId) ?? false);
}

export const PluginOperatorSettingsForm: React.FC<PluginOperatorSettingsFormProps> = ({
  plugin,
  settings,
  originalSettings,
  onChange,
  onSave,
  isSaving = false,
  description,
  className,
  canToggleAutomationPause = false,
  isAutomationPaused = false,
  isAutomationPauseUpdating = false,
  onToggleAutomationPause,
  automationPauseError = '',
  layout = 'card',
}) => {
  const { t } = useTranslation('settings');
  const currentSettings = useMemo(
    () => ({ ...getDefaultOperatorPluginSettings(plugin), ...settings }),
    [plugin, settings],
  );
  const operatorEntries = useMemo(() => Object.entries(plugin.settings ?? {}).filter(
    ([, descriptor]) => descriptor.scope === 'operator' && isPluginSettingVisible(descriptor, currentSettings)
  ), [currentSettings, plugin.settings]);
  const originalWithDefaults = useMemo(
    () => ({ ...getDefaultOperatorPluginSettings(plugin), ...originalSettings }),
    [plugin, originalSettings],
  );
  const persistableKeys = operatorEntries
    .filter(([, descriptor]) => descriptor.type !== 'info')
    .map(([key]) => key);
  const hasValidationIssues = persistableKeys.some((key) => {
    const descriptor = plugin.settings?.[key];
    return descriptor
      && isPluginSettingVisible(descriptor, currentSettings)
      ? Boolean(getPluginSettingValidationIssue(plugin.name, key, descriptor, currentSettings[key], currentSettings))
      : false;
  });
  const hasChanges = persistableKeys.some((key) => {
    const descriptor = plugin.settings?.[key];
    return descriptor
      ? !arePluginSettingValuesEqual(
        descriptor,
        currentSettings[key],
        originalWithDefaults[key],
        plugin.name,
        key,
      )
      : currentSettings[key] !== originalWithDefaults[key];
  });
  const pauseActionLabel = isAutomationPaused
    ? t('automation.resumePlugin', 'Resume')
    : t('automation.pausePlugin', 'Pause');

  if (layout === 'rows') {
    return (
      <>
        {canToggleAutomationPause && onToggleAutomationPause && (
          <SettingsRow
            label={t('automation.pluginRunState', 'Automation')}
            description={isAutomationPaused ? t('automation.pluginPausedHint', 'Automation is paused for this operator.') : undefined}
            control={(
              <Button
                size="sm"
                variant={isAutomationPaused ? 'primary' : 'tertiary'}
                isPending={isAutomationPauseUpdating}
                onPress={onToggleAutomationPause}
              >
                {isAutomationPauseUpdating && <Spinner size="sm" color="current" />}
                <FontAwesomeIcon icon={isAutomationPaused ? faPlay : faPause} className="text-xs" />
                {pauseActionLabel}
              </Button>
            )}
          />
        )}
        {automationPauseError && (
          <SettingsBlock>
            <p className="text-xs text-danger">{automationPauseError}</p>
          </SettingsBlock>
        )}
        {operatorEntries.map(([key, descriptor]) => (
          <PluginSettingField
            key={key}
            layout="row"
            fieldKey={key}
            descriptor={descriptor}
            value={currentSettings[key] ?? descriptor.default}
            onChange={(val) => onChange(key, val)}
            pluginName={plugin.name}
            settings={currentSettings}
          />
        ))}
      </>
    );
  }

  if (operatorEntries.length === 0) {
    return (
      <div className="rounded-xl border border-border/70 bg-default-soft/40 px-4 py-3 text-xs text-muted/75">
        {t('plugins.noOperatorSettings', 'This plugin has no operator settings.')}
      </div>
    );
  }

  return (
    <section className={className ?? 'rounded-xl border border-border/70 bg-default-soft/40 px-4 py-3'}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h5 className="text-sm font-medium text-foreground">
            {resolvePluginName(plugin.name, plugin.name)}
          </h5>
          <p className="mt-1 text-xs text-muted/75">
            {description ?? t('plugins.operatorPluginSettingsHint', 'Operator-specific plugin settings.')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canToggleAutomationPause && onToggleAutomationPause && (
            <Tooltip>
              <Button
                isIconOnly
                size="sm"
                variant={isAutomationPaused ? 'tertiary' : 'ghost'}
                className={`h-8 w-8 min-w-8 rounded-full ${
                  isAutomationPaused ? 'bg-warning-soft text-warning-soft-foreground' : ''
                }`}
                isPending={isAutomationPauseUpdating}
                aria-label={pauseActionLabel}
                onPress={onToggleAutomationPause}
              >
                {isAutomationPauseUpdating ? (
                  <Spinner size="sm" color="current" />
                ) : (
                  <FontAwesomeIcon icon={isAutomationPaused ? faPlay : faPause} className="text-xs" />
                )}
              </Button>
              <Tooltip.Content placement="left" offset={6}>{pauseActionLabel}</Tooltip.Content>
            </Tooltip>
          )}
          {onSave && hasChanges && (
            <Button
              size="sm"
              variant="secondary"
              isPending={isSaving}
              isDisabled={hasValidationIssues}
              onPress={onSave}
              className="shrink-0"
            >
              {isSaving && <Spinner size="sm" color="current" />}
              {t('common:button.save')}
            </Button>
          )}
        </div>
      </div>

      {isAutomationPaused && (
        <div className="mb-3 rounded-md border border-warning/70 bg-warning-soft/70 px-2.5 py-1.5 text-xs leading-5 text-warning-soft-foreground dark:border-warning/40 dark:bg-warning/10 dark:text-warning">
          {t('automation.pluginPausedHint', 'Automation is paused for this operator.')}
        </div>
      )}
      {automationPauseError && (
        <div className="mb-3 rounded-md border border-danger/70 bg-danger-soft px-2.5 py-1.5 text-xs leading-5 text-danger-soft-foreground dark:border-danger/40 dark:bg-danger/10 dark:text-danger">
          {automationPauseError}
        </div>
      )}

      <div className="space-y-2">
        {operatorEntries.map(([key, descriptor]) => (
          <PluginSettingField
            key={key}
            fieldKey={key}
            descriptor={descriptor}
            value={currentSettings[key] ?? descriptor.default}
            onChange={(val) => onChange(key, val)}
            pluginName={plugin.name}
            settings={currentSettings}
          />
        ))}
      </div>
    </section>
  );
};
