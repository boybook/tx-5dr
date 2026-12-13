import { useState } from 'react';
import { Button } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import { useCan } from '../../../store/authStore';
import { useCapabilityDescriptor, useCapabilityState, usePTTState, useRadioConnectionState } from '../../../store/radioStore';
import { useCapabilityWriter } from '../../../radio-capability/CapabilityRegistry';
import { isCapabilityInteractive } from '../../../radio-capability/availability';
import { formatFrequencyMHz } from '../../../utils/frequencyMHz';
import { addToast } from '../../../utils/toast';

export function TxReadinessPanel() {
  const { t } = useTranslation('radio');
  const { txReadiness: status } = usePTTState();
  const { radioConfig } = useRadioConnectionState();
  const canControl = useCan('execute', 'RadioControl');
  const split = useCapabilityState('split_enabled');
  const descriptor = useCapabilityDescriptor('split_enabled');
  const write = useCapabilityWriter();
  const [pending, setPending] = useState(false);

  if (status?.state === 'manual' || (radioConfig?.type === 'none' && status?.state !== 'blocked')) {
    return <div className="mb-2 text-xs text-muted">{t('txReadiness.manual')}</div>;
  }
  if (status?.state !== 'blocked' || !status.reason) return null;
  const { rxHz, txHz, confirmationId } = status;
  const canConfirm = canControl && !!confirmationId && !!rxHz && (
    (status.reason === 'unexpected-split' && !!txHz) || (status.reason === 'split-unobservable' && !txHz)
  );
  const canDisable = status.reason === 'unexpected-split' && isCapabilityInteractive(split, canControl, !!descriptor?.writable);

  const confirm = async () => {
    if (!rxHz || !confirmationId || pending) return;
    setPending(true);
    try {
      await api.confirmTxPath({ rxHz, txHz, confirmationId });
    } catch {
      addToast({ title: t('txReadiness.confirmFailed'), color: 'danger' });
    } finally {
      setPending(false);
    }
  };

  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-md bg-warning/10 p-2 text-xs">
      <div className="min-w-0 flex-1 basis-44">
        <strong>{t('txReadiness.blocked')}</strong>{' '}{t(`txReadiness.${status.reason}`)}
        {rxHz && <div className="tabular-nums">RX {formatFrequencyMHz(rxHz)} MHz{txHz ? ` · TX ${formatFrequencyMHz(txHz)} MHz` : ''}</div>}
      </div>
      {canDisable && <Button size="sm" variant="secondary" onPress={() => write('split_enabled', false)}>{t('txReadiness.disable')}</Button>}
      {canConfirm && (
        <Button size="sm" variant="secondary" isPending={pending} onPress={() => void confirm()}>
          {t(txHz ? 'txReadiness.confirm' : 'txReadiness.verify')}
        </Button>
      )}
    </div>
  );
}
