import { useEffect, useState } from 'react';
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

/**
 * Advisory, non-blocking reminder shown only when the radio explicitly reports
 * Split is active so the operator can verify TX frequency or turn Split off.
 */
export function TxReadinessPanel() {
  const { t } = useTranslation('radio');
  const { radioConnected } = useRadioConnectionState();
  const { currentRadioFrequency, operatingState } = useRadioModeState();
  const canControl = useCan('execute', 'RadioControl');
  const split = useCapabilityState('split_enabled');
  const descriptor = useCapabilityDescriptor('split_enabled');
  const write = useCapabilityWriter();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  const isSplitActive = radioConnected
    && split?.supported === true
    && split.availability !== 'unavailable'
    && split.value === true;

  useEffect(() => {
    if (!isSplitActive) {
      setDismissedKey(null);
    }
  }, [isSplitActive]);

  if (!isSplitActive) return null;

  const rxHz = operatingState?.observedFrequency ?? currentRadioFrequency ?? undefined;
  const rawTxHz = split.meta?.txFrequency;
  const txHz = typeof rawTxHz === 'number' && Number.isFinite(rawTxHz) && rawTxHz > 0 ? rawTxHz : undefined;
  const rxBand = rxHz !== undefined ? getBandFromFrequency(rxHz) : null;
  const txBand = txHz !== undefined ? getBandFromFrequency(txHz) : null;
  const crossBand = Boolean(rxBand && txBand && rxBand !== txBand);

  const noticeKey = `${rxHz ?? ''}:${txHz ?? ''}:${crossBand ? 'cross' : 'split'}`;
  if (dismissedKey === noticeKey) return null;

  const canDisable = isCapabilityInteractive(split, canControl, !!descriptor?.writable);

  return (
    <div
      role="status"
      className={`mb-2 flex flex-wrap items-center gap-2 rounded-md p-2 text-xs ${crossBand ? 'bg-warning/20' : 'bg-warning/10'}`}
    >
      <div className="min-w-0 flex-1 basis-44">
        <strong>{t(crossBand ? 'txReadiness.splitCrossBandTitle' : 'txReadiness.splitActiveTitle')}</strong>{' '}
        {t(crossBand ? 'txReadiness.splitCrossBandHint' : 'txReadiness.splitActiveHint')}
        {rxHz !== undefined && (
          <div className="tabular-nums">
            RX {formatFrequencyMHz(rxHz)} MHz{txHz !== undefined ? ` · TX ${formatFrequencyMHz(txHz)} MHz` : ''}
          </div>
        )}
      </div>
      {canDisable && (
        <Button size="sm" variant="secondary" onPress={() => write('split_enabled', false)}>
          {t('txReadiness.disable')}
        </Button>
      )}
      <Button size="sm" variant="ghost" onPress={() => setDismissedKey(noticeKey)}>
        {t('txReadiness.dismiss')}
      </Button>
    </div>
  );
}
