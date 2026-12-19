import { Button } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { getBandFromFrequency } from '@tx5dr/core';
import { useCan } from '../../../store/authStore';
import {
  useCapabilityDescriptor,
  useCapabilityState,
  useRadioConnectionState,
  useRadioModeState,
} from '../../../store/radioStore';
import { useCapabilityWriter } from '../../../radio-capability/CapabilityRegistry';
import { isCapabilityInteractive } from '../../../radio-capability/availability';
import { formatFrequencyMHz } from '../../../utils/frequencyMHz';

function resolveBand(frequencyHz?: number): string | null {
  if (frequencyHz === undefined) return null;
  const band = getBandFromFrequency(frequencyHz);
  return band === 'Unknown' ? null : band;
}

/**
 * Compact inline split status row rendered inside RadioControl in digital mode
 * whenever the radio reports hardware Split is active. Presents TX frequency as
 * factual operating state (with a subtle cross-band tint) and offers a quick
 * action to return to simplex without blocking any controls.
 */
export function RadioSplitStatusRow() {
  const { t } = useTranslation('radio');
  const { radioConnected } = useRadioConnectionState();
  const { currentRadioFrequency, operatingState } = useRadioModeState();
  const canControl = useCan('execute', 'RadioControl');
  const split = useCapabilityState('split_enabled');
  const descriptor = useCapabilityDescriptor('split_enabled');
  const write = useCapabilityWriter();

  const isSplitActive = radioConnected
    && split?.supported === true
    && split.availability !== 'unavailable'
    && split.value === true;

  if (!isSplitActive) return null;

  const rxHz = operatingState?.observedFrequency ?? currentRadioFrequency ?? undefined;
  const rawTxHz = split.meta?.txFrequency;
  const txHz = typeof rawTxHz === 'number' && Number.isFinite(rawTxHz) && rawTxHz > 0 ? rawTxHz : undefined;
  const rxBand = resolveBand(rxHz);
  const txBand = resolveBand(txHz);
  const crossBand = Boolean(rxBand && txBand && rxBand !== txBand);

  const canDisable = isCapabilityInteractive(split, canControl, !!descriptor?.writable);

  return (
    <div
      role="status"
      className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-separator/50 pt-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {txHz !== undefined ? (
          <>
            <span className="text-muted">{t('splitStatus.label')}</span>
            <span className="text-muted/60" aria-hidden="true">·</span>
            <span
              className={`font-mono tabular-nums ${
                crossBand ? 'font-medium text-warning-soft-foreground dark:text-warning' : 'text-foreground/85'
              }`}
            >
              <span
                className={`mr-1 font-sans font-semibold ${
                  crossBand ? 'text-warning-soft-foreground dark:text-warning' : 'text-danger/80'
                }`}
              >
                {t('splitStatus.txLabel')}
              </span>
              {formatFrequencyMHz(txHz)} MHz{txBand ? ` ${txBand}` : ''}
            </span>
            {crossBand && (
              <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[11px] font-medium leading-none text-warning-soft-foreground dark:bg-warning/15 dark:text-warning">
                {t('splitStatus.crossBand')}
              </span>
            )}
          </>
        ) : (
          <span className="text-muted">{t('splitStatus.active')}</span>
        )}
      </div>
      {canDisable && (
        <Button
          size="sm"
          variant="tertiary"
          className="h-6 min-h-6 shrink-0 px-2.5 text-xs"
          onPress={() => write('split_enabled', false)}
        >
          {t('splitStatus.returnToSimplex')}
        </Button>
      )}
    </div>
  );
}
