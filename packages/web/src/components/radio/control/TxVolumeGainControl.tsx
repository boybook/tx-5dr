import * as React from 'react';
import { Slider } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { useConnection, useRadioConnectionState } from '../../../store/radioStore';
import { useCan } from '../../../store/authStore';
import { createLogger } from '../../../utils/logger';
import { computeSliderWheelUpdate } from '../../../utils/sliderWheel';

const logger = createLogger('TxVolumeGainControl');

interface TxVolumeGainControlProps {
  orientation?: 'horizontal' | 'vertical';
  enableWheel?: boolean;
  onInteracted?: () => void;
  ariaLabel?: string;
  className?: string;
  sliderClassName?: string;
  sliderStyle?: React.CSSProperties;
  valueClassName?: string;
}

const MIN_DB = -60;
const MAX_DB = 20;
const DEFAULT_GAIN_DB = -10;
const TCI_DEFAULT_GAIN_DB = 0;

const dbToGain = (db: number): number => Math.pow(10, db / 20);

const gainToDb = (gain: number): number => 20 * Math.log10(Math.max(0.001, gain));

const formatDbDisplay = (db: number): string => {
  if (Number.isNaN(db)) {
    return '0.0dB';
  }

  return db >= 0 ? `+${db.toFixed(1)}dB` : `${db.toFixed(1)}dB`;
};

const parseVolumeGain = (data: unknown): number | null => {
  if (data && typeof data === 'object' && 'gain' in data) {
    const gainValue = (data as { gain?: unknown }).gain;
    if (typeof gainValue === 'number' && !Number.isNaN(gainValue) && gainValue >= 0) {
      return gainValue;
    }
    return null;
  }

  if (typeof data === 'number' && !Number.isNaN(data) && data >= 0) {
    return data;
  }

  return null;
};

export const TxVolumeGainControl: React.FC<TxVolumeGainControlProps> = ({
  orientation = 'vertical',
  enableWheel,
  onInteracted,
  ariaLabel,
  className = '',
  sliderClassName = '',
  sliderStyle,
  valueClassName = '',
}) => {
  const { t } = useTranslation('radio');
  const connection = useConnection();
  const { radioConfig } = useRadioConnectionState();
  const canControl = useCan('execute', 'RadioControl');
  const isTciProfile = radioConfig?.type === 'tci';
  const [volumeGain, setVolumeGain] = React.useState(() => dbToGain(isTciProfile ? TCI_DEFAULT_GAIN_DB : DEFAULT_GAIN_DB));
  const pixelRemainderRef = React.useRef(0);
  const wheelEnabled = enableWheel ?? orientation === 'vertical';

  // Before the first systemStatus frame arrives, reflect the active Profile's
  // neutral TCI baseline instead of briefly showing the legacy -10 dB value.
  React.useEffect(() => {
    if (!connection.state.isReady) {
      setVolumeGain(dbToGain(isTciProfile ? TCI_DEFAULT_GAIN_DB : DEFAULT_GAIN_DB));
    }
  }, [connection.state.isReady, isTciProfile]);

  const handleVolumeChange = React.useCallback((value: number | number[]) => {
    const dbValue = Array.isArray(value) ? value[0] : value;
    if (Number.isNaN(dbValue) || dbValue < MIN_DB || dbValue > MAX_DB) {
      return;
    }

    onInteracted?.();
    setVolumeGain(dbToGain(dbValue));
    connection.state.radioService?.setVolumeGainDb(dbValue);
  }, [connection.state.radioService, onInteracted]);

  React.useEffect(() => {
    if (!connection.state.radioService) {
      return;
    }

    const wsClient = connection.state.radioService.wsClientInstance;

    const handleVolumeGainChanged = (data: unknown) => {
      const gain = parseVolumeGain(data);
      if (gain !== null) {
        setVolumeGain(gain);
        return;
      }

      logger.debug('Received invalid volume gain payload', data);
    };

    const handleSystemStatus = (status: unknown) => {
      if (!status || typeof status !== 'object') {
        return;
      }

      const systemStatus = status as { volumeGain?: unknown; volumeGainDb?: unknown };
      if (typeof systemStatus.volumeGain === 'number' && !Number.isNaN(systemStatus.volumeGain) && systemStatus.volumeGain >= 0) {
        setVolumeGain(systemStatus.volumeGain);
        return;
      }

      if (typeof systemStatus.volumeGainDb === 'number' && !Number.isNaN(systemStatus.volumeGainDb) && systemStatus.volumeGainDb >= MIN_DB && systemStatus.volumeGainDb <= MAX_DB) {
        setVolumeGain(dbToGain(systemStatus.volumeGainDb));
      }
    };

    wsClient.onWSEvent('volumeGainChanged', handleVolumeGainChanged);
    wsClient.onWSEvent('systemStatus', handleSystemStatus);

    return () => {
      wsClient.offWSEvent('volumeGainChanged', handleVolumeGainChanged);
      wsClient.offWSEvent('systemStatus', handleSystemStatus);
    };
  }, [connection.state.radioService]);

  React.useEffect(() => {
    if (connection.state.isReady && connection.state.radioService) {
      connection.state.radioService.getSystemStatus();
    }
  }, [connection.state.isReady, connection.state.radioService]);

  const currentDbValue = gainToDb(volumeGain);
  const handleWheel = React.useCallback((event: React.WheelEvent<HTMLElement>) => {
    const result = computeSliderWheelUpdate({
      currentValue: currentDbValue,
      min: MIN_DB,
      max: MAX_DB,
      step: 0.1,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      disabled: !canControl,
      orientation,
      enableWheel: wheelEnabled,
      pixelRemainder: pixelRemainderRef.current,
    });

    pixelRemainderRef.current = result.pixelRemainder;

    if (!result.consumed) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    handleVolumeChange(result.nextValue);
  }, [canControl, currentDbValue, handleVolumeChange, orientation, wheelEnabled]);
  const wrapperClassName = orientation === 'horizontal'
    ? `w-full space-y-2 ${className}`.trim()
    : `flex flex-col items-center ${className}`.trim();

  return (
    <div className={wrapperClassName}>
      <Slider
        orientation={orientation}
        minValue={MIN_DB}
        maxValue={MAX_DB}
        step={0.1}
        value={[currentDbValue]}
        onChange={handleVolumeChange}
        onWheel={wheelEnabled ? handleWheel : undefined}
        isDisabled={!canControl}
        className={sliderClassName}
        style={sliderStyle}
        aria-label={ariaLabel || t('control.txVolumeGain')}
      >
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb />
        </Slider.Track>
      </Slider>
      <div
        className={[
          'text-sm text-muted/75 font-mono',
          orientation === 'horizontal' ? 'text-right' : 'text-center',
          valueClassName,
        ].filter(Boolean).join(' ')}
      >
        {formatDbDisplay(currentDbValue)}
      </div>
    </div>
  );
};
