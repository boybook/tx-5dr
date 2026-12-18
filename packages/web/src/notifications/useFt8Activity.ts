import { useMemo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { QSORecord } from '@tx5dr/contracts';
import { useConnection, useCurrentOperatorId, useOperators, usePTTState, useRadioModeState, useSlotPacks } from '../store/radioStore';
import { getHiddenOperatorIds } from '../utils/operatorPreferences';
import { useClientNotifications } from './ClientNotificationProvider';
import { countSlotDecodes, projectFt8, type Notice } from './ft8Activity';

export function useFt8Activity() {
  const { t } = useTranslation('settings');
  const { state: connection } = useConnection();
  const { currentOperatorId } = useCurrentOperatorId();
  const { operators } = useOperators();
  const { pttStatus, txFault } = usePTTState();
  const { state: slots } = useSlotPacks();
  const radio = useRadioModeState();
  const { preferences, activity } = useClientNotifications();
  const send = window.electronAPI?.app?.ft8Activity;
  const supported = activity.code !== 0 && activity.code !== 2;
  const enabled = send && supported && preferences.ft8Activity && connection.isReady && radio.currentMode?.name === 'FT8'
    && radio.engineMode === 'digital' && radio.isEngineRunning !== false && !slots.isSyncing;
  const op = enabled && currentOperatorId && !getHiddenOperatorIds().includes(currentOperatorId)
    ? operators.find(item => item.id === currentOperatorId && item.isActive) : undefined;
  const client = connection.radioService?.wsClientInstance;
  const [notice, setNotice] = useState<Notice>();
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = op?.id;
  const active = useRef(op);
  active.current = op;
  useEffect(() => {
    setNotice(undefined);
    return () => clearTimeout(timeout.current);
  }, [client, id]);

  const events = useMemo(() => {
    function flash(value: Notice) {
      clearTimeout(timeout.current);
      setNotice(value);
      timeout.current = setTimeout(() => setNotice(undefined), 5000);
    }
    return {
      reply(pair: string, message: string) {
        const operator = active.current;
        const [mine, call] = pair.split(':');
        if (!operator?.isTransmitting || operator.context.myCall.toUpperCase() !== mine) return;
        const target = operator.context.targetCall;
        if (!target || target.toUpperCase() === call) flash({ operatorId: operator.id, phase: 'reply', call, message });
      },
      logged(operatorId: string, record: QSORecord) {
        const operator = active.current;
        if (operator?.id === operatorId && record.mode.toUpperCase() === 'FT8') {
          flash({ operatorId, phase: 'logged', call: record.callsign, message: operator.context.myCall });
        }
      },
    };
  }, []);

  const snapshot = op && !txFault.active ? projectFt8(op, pttStatus, radio.currentRadioFrequency, radio.currentSlotInfo?.startMs, notice) : null;
  if (snapshot?.phase === 'listen' || snapshot?.phase === 'wait') {
    const start = radio.currentSlotInfo?.startMs;
    snapshot.decoded = start == null ? t('ft8Activity.waitingSlot')
      : t('ft8Activity.decoded', { count: countSlotDecodes(slots.slotPacks, start) });
  }
  const key = JSON.stringify(snapshot);
  const last = useRef('');
  const generation = useRef(0);
  const ref = useRef(snapshot);
  ref.current = snapshot;
  const applied = useRef('');
  const { setCode, revision } = activity;
  useEffect(() => {
    if (!send || !supported || last.current === key) return;
    const snapshot = ref.current;
    const transmit = () => {
      const request = ++generation.current;
      last.current = key;
      void send(snapshot ? 'update' : 'stop', snapshot ?? undefined).then(code => {
        if (request !== generation.current) return;
        if (code < 0) last.current = '';
        setCode(code);
      }).catch(() => { if (request === generation.current) { last.current = ''; setCode(-1); } });
    };
    const phaseKey = JSON.stringify(snapshot && { ...snapshot, decoded: undefined });
    if (snapshot && applied.current === phaseKey) {
      const timer = setTimeout(transmit, 300);
      return () => clearTimeout(timer);
    }
    applied.current = phaseKey;
    transmit();
  }, [key, send, supported, setCode, revision]);
  useEffect(() => {
    if (!supported || !send) return;
    return () => { generation.current++; last.current = ''; applied.current = '';  void send('stop').catch(() => {}); };
  }, [send, supported]);
  return events;
}
