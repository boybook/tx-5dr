import React, { useCallback, useMemo } from 'react';
import { Button, Popover, Switch, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircleInfo, faGear } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useCan } from '../../../store/authStore';
import { useCapabilityDescriptor, useCapabilityState } from '../../../store/radioStore';
import { useCapabilityWriter } from '../../../radio-capability/CapabilityRegistry';
import { getCapabilityUnavailableText, isCapabilityInteractive } from '../../../radio-capability/availability';
import { TooltipRegion } from '../../../radio-capability/TooltipRegion';

const SPLIT_CAPABILITY_ID = 'split_enabled';

export const SplitSettingsPopover: React.FC<{ className?: string }> = ({ className }) => {
  const { t } = useTranslation();
  const descriptor = useCapabilityDescriptor(SPLIT_CAPABILITY_ID);
  const state = useCapabilityState(SPLIT_CAPABILITY_ID);
  const canControl = useCan('execute', 'RadioControl');
  const writeCapability = useCapabilityWriter();

  const canWrite = descriptor?.writable ?? false;
  const isInteractive = isCapabilityInteractive(state, canControl, canWrite);
  const enabled = state?.value === true;
  const label = descriptor ? t(descriptor.labelI18nKey) : t('radio:frequency.splitLabelFallback');
  const unavailableText = getCapabilityUnavailableText(state, t, SPLIT_CAPABILITY_ID);

  const disabledReason = useMemo(() => {
    if (state?.supported === false) {
      return t('radio:frequency.splitUnsupported');
    }
    if (!descriptor || !state) {
      return t('radio:frequency.splitDetecting');
    }
    if (unavailableText) {
      return unavailableText;
    }
    if (!canWrite) {
      return t('radio:frequency.splitReadOnly');
    }
    if (!canControl) {
      return t('radio:frequency.splitPermissionRequired');
    }
    return null;
  }, [canControl, canWrite, descriptor, state, t, unavailableText]);

  const handleToggle = useCallback((value: boolean) => {
    if (!isInteractive) return;
    writeCapability(SPLIT_CAPABILITY_ID, value);
  }, [isInteractive, writeCapability]);

  const splitRow = (
    <div className={`flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 ${!isInteractive ? 'text-muted/75' : ''}`}>
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <span className="truncate text-sm font-medium">{label}</span>
          {descriptor?.descriptionI18nKey && (
            <Tooltip>
              <Tooltip.Trigger aria-label={t(descriptor.descriptionI18nKey)} className="inline-flex shrink-0">
                <FontAwesomeIcon icon={faCircleInfo} className="cursor-help text-xs text-muted/50" />
              </Tooltip.Trigger>
              <Tooltip.Content placement="top" className="max-w-[240px] text-xs">
                {t(descriptor.descriptionI18nKey)}
              </Tooltip.Content>
            </Tooltip>
          )}
        </div>
        {disabledReason && (
          <div className="truncate text-[11px] text-muted/75">{disabledReason}</div>
        )}
      </div>
      <Switch
        size="sm"
        isSelected={enabled}
        isDisabled={!isInteractive}
        onChange={handleToggle}
        aria-label={label}
      >
        <Switch.Content>
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
      </Switch>
    </div>
  );

  return (
    <Popover>
      <Button
        isIconOnly
        size="sm"
        variant="ghost"
        aria-label={t('radio:frequency.splitSettingsAria')}
        className={`rounded-md text-muted/75 ${className ?? 'h-7 min-w-7'}`}
      >
        <FontAwesomeIcon icon={faGear} className="text-xs" />
      </Button>
      <Popover.Content placement="bottom end" className="w-60">
        <Popover.Dialog className="flex w-full flex-col gap-2 p-3">
          <div className="text-sm font-semibold text-foreground">{t('radio:frequency.splitSettingsTitle')}</div>
          {disabledReason ? (
            <Tooltip>
              <TooltipRegion className="block">{splitRow}</TooltipRegion>
              <Tooltip.Content placement="top" className="max-w-[240px] text-xs">{disabledReason}</Tooltip.Content>
            </Tooltip>
          ) : splitRow}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
};
