import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@heroui/react';
import { addToast } from '../../utils/toast';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faWaveSquare } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { WSMessageType, type TuneMethod, type TuneToneErrorStage, type TuneToneStatus } from '@tx5dr/contracts';
import { CapabilityControl } from '../CapabilityRegistry';
import type { CapabilityComponentProps } from '../control-types';
import { BooleanCapability } from './BooleanCapability';
import { ActionCapability } from './ActionCapability';
import { useCapabilityDescriptor, useCapabilityState, useConnection, useCurrentOperatorId, usePTTState } from '../../store/radioStore';
import { useCan } from '../../store/authStore';
import { isCapabilityAvailable } from '../availability';

/** Tuner prerequisites wrap the same scalar controls used by every other capability. */
export function TunerCapabilityControl(props: CapabilityComponentProps) {
  const { t } = useTranslation();
  const switchState = useCapabilityState('tuner_switch');
  const tuneState = useCapabilityState('tuner_tune');
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tuning = switchState?.meta?.status === 'tuning';
  useEffect(() => {
    pendingRef.current = false; setPending(false);
    if (timer.current) clearTimeout(timer.current);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [props.scope, props.interactive, props.state?.updatedAt, props.state?.lastError]);
  const available = props.interactive && !pending && !tuning && (props.capabilityId === 'tuner_switch'
    || (switchState?.value === true && isCapabilityAvailable(switchState) && isCapabilityAvailable(tuneState)));
  const onWrite = useCallback<CapabilityComponentProps['onWrite']>((id, value, action) => {
    if (!available || pendingRef.current) return;
    pendingRef.current = true; setPending(true); props.onWrite(id, value, action);
    timer.current = setTimeout(() => { pendingRef.current = false; setPending(false); }, 2000);
  }, [available, props.onWrite]);
  const controlProps = { ...props, interactive: available, onWrite };
  const swr = props.state?.meta?.swr;
  return <span className="cap-item">
    {props.capabilityId === 'tuner_switch' ? <BooleanCapability {...controlProps} /> : <ActionCapability {...controlProps} />}
    {(pending || tuning) && <span className="text-[11px] text-warning-soft-foreground" role="status">{t('radio:tuner.tuning')}</span>}
    {props.capabilityId === 'tuner_switch' && typeof swr === 'number' && Number.isFinite(swr) && <span className="cap-number-label">SWR {swr.toFixed(2)}</span>}
  </span>;
}

/** Method and power controls follow the server's carrier selection. */
const TUNE_TEXT: Record<TuneMethod, { title: string; description: string; start: string; stop: string }> = {
  'audio-tone': {
    title: 'radio:tuner.externalTitle',
    description: 'radio:tuner.externalDescription',
    start: 'radio:tuner.startToneTune',
    stop: 'radio:tuner.stopToneTune',
  },
  'radio-tune': {
    title: 'radio:tuner.radioTuneTitle',
    description: 'radio:tuner.radioTuneDescription',
    start: 'radio:tuner.startRadioTune',
    stop: 'radio:tuner.stopRadioTune',
  },
  'cw-key': {
    title: 'radio:tuner.cwTitle',
    description: 'radio:tuner.cwDescription',
    start: 'radio:tuner.startCW',
    stop: 'radio:tuner.stopCW',
  },
  'cw-morse': {
    title: 'radio:tuner.cwMorseTitle',
    description: 'radio:tuner.cwMorseWarning',
    start: 'radio:tuner.startCWMorse',
    stop: 'radio:tuner.stopCWMorse',
  },
};

const TUNE_ERROR_TITLE: Record<TuneToneErrorStage, string> = {
  start: 'radio:tuner.errorTitle.start',
  run: 'radio:tuner.errorTitle.run',
  stop: 'radio:tuner.errorTitle.stop',
};

/** Server tune errors that have a localized explanation; others are shown as sent. */
const TUNE_ERROR_TEXT: Record<string, string> = {
  'radio not connected': 'radio:tuner.error.radioNotConnected',
  'transmitter is busy': 'radio:tuner.error.transmitterBusy',
  'PTT release unconfirmed': 'radio:tuner.error.pttReleaseUnconfirmed',
  'CW key release unconfirmed': 'radio:tuner.error.cwReleaseUnconfirmed',
  'CW Morse stop unconfirmed': 'radio:tuner.error.cwMorseStopUnconfirmed',
  'CW Morse tune unavailable': 'radio:tuner.error.cwMorseUnavailable',
  'CW serial key port is not configured': 'radio:tuner.error.cwPortRequired',
  'playback interrupted': 'radio:tuner.error.playbackInterrupted',
};

/** The manual tune workflow remains a dedicated operation beside the shared capability controls. */
export function TunerCapabilitySurface() {
  const { t } = useTranslation();
  const canControl = useCan('execute', 'RadioControl');
  const connection = useConnection();
  const { currentOperatorId } = useCurrentOperatorId();
  const { pttStatus, tuneToneStatus } = usePTTState();
  const switchState = useCapabilityState('tuner_switch');
  const tuneState = useCapabilityState('tuner_tune');
  const switchDescriptor = useCapabilityDescriptor('tuner_switch');
  const tuneDescriptor = useCapabilityDescriptor('tuner_tune');
  const tunePowerState = useCapabilityState('tune_power');
  const tunePowerDescriptor = useCapabilityDescriptor('tune_power');
  const method = tuneToneStatus.method;
  const text = TUNE_TEXT[method];
  const [now, setNow] = useState(Date.now());
  const active = tuneToneStatus.active;
  // A stop whose PTT release was not confirmed can be retried from here.
  const releasePending = !active && tuneToneStatus.releasePending === true;
  const busy = pttStatus.isTransmitting && !active && !releasePending;
  const elapsed = tuneToneStatus.startedAt ? Math.max(0, Math.floor((now - tuneToneStatus.startedAt) / 1000)) : 0;
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [active]);
  // Each status message is a new object, so a repeated failure toasts again.
  const lastToastedStatus = useRef<TuneToneStatus | null>(null);
  useEffect(() => {
    if (!tuneToneStatus.error || lastToastedStatus.current === tuneToneStatus) return;
    lastToastedStatus.current = tuneToneStatus;
    const textKey = TUNE_ERROR_TEXT[tuneToneStatus.error];
    addToast({
      title: t(TUNE_ERROR_TITLE[tuneToneStatus.errorStage ?? 'run']),
      description: textKey ? t(textKey) : tuneToneStatus.error,
      color: 'danger',
      timeout: 5000,
    });
  }, [t, tuneToneStatus]);
  if (!canControl) return null;
  const handleTone = () => {
    const wsClient = connection.state.radioService?.wsClientInstance;
    if (!wsClient || busy) return;
    if (active || releasePending) wsClient.send(WSMessageType.STOP_TUNE_TONE, {});
    else wsClient.send(WSMessageType.START_TUNE_TONE, currentOperatorId ? { operatorId: currentOperatorId } : {});
  };
  const showSwitch = Boolean(switchDescriptor && switchState?.supported);
  const showTune = Boolean(tuneDescriptor && tuneState?.supported);
  return <div className="radio-capability-controls w-64 max-w-[calc(100vw-3rem)] space-y-3">
    <section className="space-y-2">
      <div className="text-sm font-medium">{t('radio:tuner.builtInTitle')}</div>
      <p className="text-xs text-muted">
        {showSwitch || showTune ? t('radio:tuner.builtInDescription') : t('radio:tuner.builtInUnsupported')}
      </p>
      {(showSwitch || showTune) && <div className="cap-item">
        {switchDescriptor && switchState?.supported && <CapabilityControl descriptor={switchDescriptor} state={switchState} />}
        {tuneDescriptor && tuneState?.supported && <CapabilityControl descriptor={tuneDescriptor} state={tuneState} />}
      </div>}
    </section>
    <section className="space-y-2 border-t border-separator pt-3">
      <div className="text-sm font-medium">{t(text.title)}</div>
      <p className={method === 'cw-morse' ? 'text-xs text-warning-soft-foreground' : 'text-xs text-muted'}>{t(text.description)}</p>
      {method === 'radio-tune' && tunePowerDescriptor && tunePowerState?.supported && (
        <div className="cap-item"><CapabilityControl descriptor={tunePowerDescriptor} state={tunePowerState} /></div>
      )}
      <Button size="sm" variant={active || releasePending ? 'danger' : 'danger-soft'} onPress={handleTone}
        isDisabled={!connection.state.isConnected || busy} fullWidth className="font-medium">
        <FontAwesomeIcon icon={faWaveSquare} className="text-xs" />
        {active
          ? t(text.stop, { seconds: elapsed })
          : releasePending ? t('radio:tuner.retryStop') : t(text.start)}
      </Button>
      {busy && <p className="text-xs text-warning-soft-foreground">{t('radio:tuner.tuneBusy')}</p>}
      {releasePending && <p className="text-xs text-danger-soft-foreground">{t('radio:tuner.releasePendingHint')}</p>}
    </section>
  </div>;
}
