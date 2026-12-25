import * as React from 'react';
import { Alert, Button, Card, Description, FieldError, Input, InputGroup, Label, ListBox, Modal, Popover, Select, Slider, Spinner, Switch, Tabs, TextField, Tooltip } from "@heroui/react";
import { addToast } from '../../../utils/toast';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCog, faChevronDown, faVolumeUp, faHeadphones, faMicrophone, faRadio, faSlidersH, faTowerBroadcast, faPowerOff, faCircleInfo, faTriangleExclamation, faRightLeft } from '@fortawesome/free-solid-svg-icons';
import { useConnection, useProfiles, useRadioErrors, useCapabilityState, useRadioConnectionState, useRadioModeState, usePTTState, useAudioSidecarState, useRadioActions, useAndroidOperatorAudioState, useSquelchState, useOperators } from '../../../store/radioStore';
import type { AudioSidecarStatusPayload } from '@tx5dr/contracts';
import { AudioSidecarStatus } from '@tx5dr/contracts';
import { RadioErrorHistoryModal } from './RadioErrorHistoryModal';
import { RadioControlPanel } from './RadioControlPanel';
import { RadioSplitStatusRow } from './RadioSplitStatusRow';
import { RadioQuickControls } from '../../../radio-capability/RadioQuickControls';
import { RadioControlPluginToolbar } from './RadioControlPluginToolbar';
import { TunerCapabilitySurface } from '../../../radio-capability/components/TunerCapability';
import { api, ApiError } from '@tx5dr/core';
import type { ModeDescriptor, RealtimeAudioCodecPreference, RealtimeTransportKind, VoiceTxBufferProfile } from '@tx5dr/contracts';
import type { ConnectionState } from '../../../store/radioStore';
import { RadioConnectionStatus, UserRole } from '@tx5dr/contracts';
import { showErrorToast, localizeError } from '../../../utils/errorToast';
import { localizeRadioErrorMessage } from '../../../utils/radioErrorMessage';
import { useAuth, useHasMinRole, useCan, useAbility } from '../../../store/authStore';
import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAudioMonitorPlayback } from '../../../hooks/useAudioMonitorPlayback';
import { useVoiceTxDiagnostics } from '../../../hooks/useVoiceTxDiagnostics';
import { useWSEvent } from '../../../hooks/useWSEvent';
import { createLogger } from '../../../utils/logger';
import { TxVolumeGainControl } from './TxVolumeGainControl';
import {
  canExecuteRadioFrequency,
  canWriteRadioFrequency,
  deriveMonitorActivationCtaState,
  filterDigitalFrequencyOptions,
  resolveFrequencyMode,
  isAudioMonitorAvailableForInputSignal,
  resolveOperatingStateDisplayFrequency,
  shouldShowFakeFrequencyEntry,
  shouldShowAntennaTuneEntry,
  shouldShowRadioControlEntry,
} from '../../../utils/radioControl';
import { computeSliderWheelUpdate } from '../../../utils/sliderWheel';
import type { VoiceCaptureController } from '../../../hooks/useVoiceCaptureController';
import {
  presentRealtimeConnectivityFailure,
} from '../../../realtime/realtimeConnectivity';
import { resetOperatorsForOperatingStateChange } from '../../../utils/operatorReset';
import { setRadioFrequencyWithIntent } from '../../../utils/radioFrequencyIntent';
import { formatFrequencyMHz } from '@tx5dr/core';
import {
  loadRealtimeAudioCodecPreference,
  saveRealtimeAudioCodecPreference,
} from '../../../audio/realtimeAudioCodec';
import {
  MONITOR_PLAYBACK_BUFFER_CUSTOM_MAX_MS,
  MONITOR_PLAYBACK_BUFFER_CUSTOM_MIN_MS,
  MONITOR_PLAYBACK_BUFFER_CUSTOM_STEP_MS,
  clampMonitorPlaybackBufferTarget,
  type MonitorPlaybackBufferProfile,
} from '../../../audio/monitorPlaybackBufferPreference';
import { enumerateVoiceInputDevices, getVoiceInputDeviceId, saveVoiceInputDeviceId, type VoiceInputDevice } from '../../../audio/audioRuntime';
import { holdCaptureAudioSession, releaseCaptureAudioSession } from '../../../utils/webAudioSession';
import {
  SOFTWARE_SQUELCH_PREFERENCES,
  loadSoftwareSquelchPreference,
  saveSoftwareSquelchPreference,
  isSoftwareSquelchEffective,
  type SoftwareSquelchPreference,
} from '../../../audio/softwareSquelchPreference';

const logger = createLogger('RadioControl');

const SELECT_TEXT_MEASURE_CLASS = 'fixed left-0 top-0 invisible pointer-events-none whitespace-nowrap font-bold text-lg';
const SELECT_CHROME_WIDTH_PX = 52;
const FREQUENCY_SELECT_MIN_WIDTH_PX = 132;
const FREQUENCY_SELECT_MAX_WIDTH_PX = 280;
const MODE_SELECT_MIN_WIDTH_PX = 92;
const MODE_SELECT_MAX_WIDTH_PX = 160;
const CUSTOM_FREQUENCY_ACTION_KEY = '__custom__';
const EDIT_FREQUENCY_PRESETS_ACTION_KEY = '__edit_frequency_presets__';
const CURRENT_CUSTOM_FREQUENCY_KEY = '__custom_frequency__';
const CUSTOM_BAND = 'custom';
const VOICE_TX_BUFFER_PROFILES: VoiceTxBufferProfile[] = [
  'auto',
  'custom',
];
const REALTIME_AUDIO_CODEC_PREFERENCES: RealtimeAudioCodecPreference[] = ['auto', 'opus', 'pcm'];
const MONITOR_PLAYBACK_BUFFER_PROFILES: MonitorPlaybackBufferProfile[] = ['auto', 'custom'];
const ANDROID_MIC_GAIN_STORAGE_KEY = 'tx5dr.androidOperatorAudio.micGainDb';

const clampWidth = (value: number, minWidth: number, maxWidth: number): number => (
  Math.min(maxWidth, Math.max(minWidth, value))
);

const isVoiceKeyerLockHolder = (lockHolder: string | null | undefined): boolean => (
  typeof lockHolder === 'string' && lockHolder.startsWith('voice-keyer:')
);

function loadSavedAndroidMicGainDb(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ANDROID_MIC_GAIN_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function saveAndroidMicGainDb(value: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ANDROID_MIC_GAIN_STORAGE_KEY, String(value));
  } catch {
    // ignore storage failures
  }
}

const ToolbarIconTooltip: React.FC<{
  label: string;
  children: React.ReactNode;
}> = ({ label, children }) => (
  <div className="relative flex items-center group/toolbar-tooltip">
    {children}
    <div
      aria-hidden="true"
      className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-surface px-2 py-1 text-[11px] text-foreground shadow-md opacity-0 transition-opacity duration-150 group-hover/toolbar-tooltip:opacity-100"
    >
      {label}
    </div>
  </div>
);

const useMeasuredSelectWidth = (
  text: string,
  minWidth: number,
  maxWidth: number,
) => {
  const measureRef = React.useRef<HTMLSpanElement>(null);
  const [width, setWidth] = React.useState(minWidth);

  React.useLayoutEffect(() => {
    const measure = () => {
      if (!measureRef.current) {
        return;
      }

      const textWidth = Math.ceil(measureRef.current.getBoundingClientRect().width);
      setWidth(clampWidth(textWidth + SELECT_CHROME_WIDTH_PX, minWidth, maxWidth));
    };

    measure();

    if (typeof window === 'undefined') {
      return undefined;
    }

    const rafId = window.requestAnimationFrame(measure);
    return () => window.cancelAnimationFrame(rafId);
  }, [text, minWidth, maxWidth]);

  return { measureRef, width };
};

interface FrequencyOption {
  key: string;
  label: string;
  frequency: number;
  band: string;
  mode: string;
  radioMode?: string; // 电台调制模式，如 USB, LSB
}
const MICROPHONE_PERMISSION_PROBE_SESSION = 'microphone-permission-probe';
const MAIN_SELECT_TRIGGER_CLASS = 'h-10 min-h-10 min-w-0 rounded-lg border-0 bg-transparent font-bold text-lg shadow-none transition-all duration-200 hover:bg-default/40';
const MAIN_SELECT_POPOVER_CLASS = 'w-auto min-w-(--trigger-width)';
// Compact rows for the frequency/mode lists: the HeroUI defaults (36px rows,
// 4px gaps) made a full preset list fill the viewport.
const MAIN_SELECT_LIST_CLASS = '[&>*+*]:mt-0.5';
const MAIN_SELECT_ITEM_CLASS = 'min-h-8 py-1';
/** The frequency list scrolls past this height instead of filling the viewport. */
const FREQUENCY_SELECT_MAX_HEIGHT_PX = 360;

/** Frequency/mode select indicator: never rotates (as before), shows a spinner while loading. */
const MainSelectIndicator: React.FC<{ isLoading: boolean }> = ({ isLoading }) => (
  <Select.Indicator className="rotate-0 data-[open=true]:rotate-0">
    <span>
      {isLoading
        ? <Spinner size="sm" color="current" />
        : <FontAwesomeIcon icon={faChevronDown} className="text-muted/75" />}
    </span>
  </Select.Indicator>
);

/**
 * 连接入口：默认只有"连接"主按钮；若当前 Profile 支持唤醒，
 * 右侧附加一个橙色的电源图标按钮（icon-only），hover 时展示功能文案。
 * 视觉主次分明，不让用户在两个文字按钮间纠结。
 */
const ConnectWithWakeButton: React.FC<{ onConnect: () => void }> = ({ onConnect }) => {
  const { t } = useTranslation('radio');
  const { activeProfileId } = useProfiles();
  const canPower = useCan('execute', 'RadioPower');
  const [support, setSupport] = React.useState<import('@tx5dr/contracts').RadioPowerSupportInfo | null>(null);
  const [waking, setWaking] = React.useState(false);

  React.useEffect(() => {
    if (!activeProfileId || !canPower) {
      setSupport(null);
      return;
    }
    let cancelled = false;
    api.getRadioPowerSupport(activeProfileId)
      .then((info) => { if (!cancelled) setSupport(info); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [activeProfileId, canPower]);

  const canWake = !!support?.canPowerOn && !!activeProfileId;

  const handleWake = async () => {
    if (!activeProfileId || waking) return;
    setWaking(true);
    try {
      await api.setRadioPower({ profileId: activeProfileId, state: 'on', autoEngine: true });
    } catch (error) {
      addToast({
        title: t('power.error.failed'),
        description: localizeError(error),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setWaking(false);
    }
  };

  return (
    <span
      className="flex items-center gap-1"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {canWake && (
        <ToolbarIconTooltip label={t('status.wakeAndConnect')}>
          <Button
            size="sm"
            isIconOnly
            variant="tertiary"
            onPress={handleWake}
            isPending={waking}
            isDisabled={waking}
            className="h-6 min-w-6 w-6 px-0 text-xs bg-warning-soft text-warning-soft-foreground"
            aria-label={t('status.wakeAndConnect')}
          >
            {waking && <Spinner size="sm" color="current" />}
            <FontAwesomeIcon icon={faPowerOff} className="text-xs" />
          </Button>
        </ToolbarIconTooltip>
      )}
      <Button
        size="sm"
        variant="secondary"
        onPress={onConnect}
        isDisabled={waking}
        className="h-6 px-2 text-xs"
      >
        {t('status.connect')}
      </Button>
    </span>
  );
};

// 电台连接状态指示器组件
interface RadioConnectionSnapshot {
  radioConnected: boolean;
  radioConnectionStatus: RadioConnectionStatus;
  radioInfo: { manufacturer: string; model: string } | null;
  radioConfig: RadioConnectionState['radioConfig'];
  reconnectProgress: RadioConnectionState['reconnectProgress'];
  isDecoding: boolean;
}

type RadioConnectionState = ReturnType<typeof useRadioConnectionState>;

const AudioSidecarIndicator: React.FC<{
  sidecar: AudioSidecarStatusPayload;
  radioService: ConnectionState['radioService'];
  canRetryAudio: boolean;
}> = ({ sidecar, radioService, canRetryAudio }) => {
  const { t, i18n } = useTranslation('radio');
  const isRetrying = sidecar.status === AudioSidecarStatus.RETRYING;
  const isDisabled = sidecar.status === AudioSidecarStatus.DISABLED;
  const isConnecting = sidecar.status === AudioSidecarStatus.CONNECTING;
  const openwebrx = sidecar.openwebrx ?? null;
  const isOpenWebRXConnected = Boolean(openwebrx && openwebrx.phase === 'connected' && sidecar.isConnected);
  const isOpenWebRXBusy = Boolean(openwebrx && (openwebrx.phase === 'connecting' || openwebrx.phase === 'reconnecting'));
  const isOpenWebRXDanger = Boolean(
    isDisabled
    || sidecar.classification === 'ip-banned'
    || sidecar.classification === 'station-missing'
    || openwebrx?.phase === 'banned'
    || openwebrx?.phase === 'error',
  );
  const color: 'success' | 'warning' | 'danger' = isOpenWebRXConnected
    ? 'success'
    : isOpenWebRXDanger
      ? 'danger'
      : 'warning';
  const deviceLabel = openwebrx?.stationName || sidecar.affectedDeviceName || sidecar.deviceName || t('audioSidecar.deviceUnknown');
  const fallback = sidecar.fallback;
  const [cooldownNowMs, setCooldownNowMs] = useState(() => Date.now());
  useEffect(() => {
    const target = openwebrx?.cooldownUntilMs;
    const now = Date.now();
    setCooldownNowMs(now);
    if (!target || target <= now) {
      return;
    }
    const timer = setInterval(() => {
      const tickNow = Date.now();
      setCooldownNowMs(tickNow);
      if (tickNow >= target) {
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [openwebrx?.cooldownUntilMs]);
  const effectiveNowMs = Math.max(cooldownNowMs, Date.now());
  const cooldownRemainingSec = openwebrx?.cooldownUntilMs && openwebrx.cooldownUntilMs > effectiveNowMs
    ? Math.ceil((openwebrx.cooldownUntilMs - effectiveNowMs) / 1000)
    : 0;

  const statusLabel = React.useMemo(() => {
    if (sidecar.classification === 'ip-banned' || openwebrx?.phase === 'banned') return t('audioSidecar.statusIpBanned');
    if (sidecar.classification === 'station-missing') return t('audioSidecar.statusStationMissing');
    if (isDisabled) return t('audioSidecar.statusDisabled');
    if (sidecar.classification === 'stream-stalled') return t('audioSidecar.statusStreamStalled');
    if (sidecar.classification === 'server-backoff') return t('audioSidecar.statusServerBackoff');
    if (sidecar.classification === 'network-disconnected') {
      return openwebrx ? t('audioSidecar.statusNetworkDisconnected') : t('audioSidecar.statusRuntimeLoss');
    }
    if (sidecar.classification === 'sample-rate-fallback') return t('audioSidecar.statusFallback');
    if (sidecar.classification === 'sample-rate-fallback-failed') return t('audioSidecar.statusFallbackFailed');
    if (sidecar.classification === 'runtime-loss') return t('audioSidecar.statusRuntimeLoss');
    if (openwebrx) {
      if (openwebrx.phase === 'waiting-profile') return t('audioSidecar.openwebrxPhaseWaitingProfile');
      if (openwebrx.phase === 'cooldown') return t('audioSidecar.openwebrxPhaseCooldown');
      if (openwebrx.phase === 'connected' && sidecar.isConnected) return t('audioSidecar.openwebrxPhaseConnected');
      if (openwebrx.phase === 'reconnecting') return t('audioSidecar.openwebrxPhaseReconnecting');
      if (openwebrx.phase === 'connecting') return t('audioSidecar.openwebrxPhaseConnecting');
      if (openwebrx.phase === 'error') return t('audioSidecar.openwebrxPhaseError');
    }
    if (sidecar.longRunning) return t('audioSidecar.statusRetryingLong');
    if (isRetrying) return t('audioSidecar.statusRetrying');
    return t('audioSidecar.statusConnecting');
  }, [isDisabled, isRetrying, openwebrx, sidecar.classification, sidecar.isConnected, sidecar.longRunning, t]);

  const retryLine = React.useMemo(() => {
    if (!isRetrying) return null;
    if (sidecar.nextRetryMs && sidecar.nextRetryMs > 0) {
      return t('audioSidecar.retryingDetail', {
        attempt: sidecar.retryAttempt,
        seconds: Math.max(1, Math.round(sidecar.nextRetryMs / 1000)),
      });
    }
    return t('audioSidecar.retryingNoDelay', { attempt: sidecar.retryAttempt });
  }, [isRetrying, sidecar.nextRetryMs, sidecar.retryAttempt, t]);

  const errorText = React.useMemo(() => {
    const error = sidecar.lastError;
    if (!error) return null;
    if (error.userMessageKey && i18n.exists(error.userMessageKey)) {
      return t(error.userMessageKey, error.userMessageParams ?? {});
    }
    return error.userMessage || error.message || null;
  }, [i18n, sidecar.lastError, t]);
  const fallbackText = React.useMemo(() => {
    if (!fallback) return null;
    if (sidecar.classification === 'sample-rate-fallback-failed') {
      return t('audioSidecar.fallbackFailedDetail', {
        from: fallback.fromSampleRate ?? 48000,
        to: fallback.toSampleRate ?? 44100,
      });
    }
    if (fallback.active && fallback.fromSampleRate && fallback.toSampleRate) {
      return fallback.persisted
        ? t('audioSidecar.fallbackPersistedDetail', {
            from: fallback.fromSampleRate,
            to: fallback.toSampleRate,
          })
        : t('audioSidecar.fallbackDetail', {
            from: fallback.fromSampleRate,
            to: fallback.toSampleRate,
          });
    }
    return null;
  }, [fallback, sidecar.classification, t]);
  const reasonText = React.useMemo(() => {
    if (sidecar.classification === 'ip-banned') return t('audioSidecar.reasonIpBanned');
    if (sidecar.classification === 'station-missing') return t('audioSidecar.reasonStationMissing');
    if (sidecar.classification === 'stream-stalled') return t('audioSidecar.reasonStreamStalled');
    if (sidecar.classification === 'server-backoff') return t('audioSidecar.reasonServerBackoff');
    if (sidecar.classification === 'network-disconnected') {
      return openwebrx ? t('audioSidecar.reasonNetworkDisconnected') : t('audioSidecar.reasonRuntimeLoss');
    }
    if (sidecar.classification === 'device-unavailable') return t('audioSidecar.reasonDeviceUnavailable');
    if (sidecar.classification === 'runtime-loss') return t('audioSidecar.reasonRuntimeLoss');
    if (sidecar.classification === 'sample-rate-fallback') return t('audioSidecar.reasonFallback');
    if (sidecar.classification === 'sample-rate-fallback-failed') return t('audioSidecar.reasonFallbackFailed');
    if (sidecar.retryReason) return sidecar.retryReason;
    return null;
  }, [openwebrx, sidecar.classification, sidecar.retryReason, t]);
  const popoverTitle = openwebrx ? t('audioSidecar.openwebrxTitle') : t('audioSidecar.popoverTitle');
  const stopPopoverPropagation = React.useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  return (
    // Popover.Content takes no onKeyDown; the wrapper keeps keys inside the popover from reaching the status row.
    <span className="contents" onKeyDown={stopPopoverPropagation}>
    <Popover>
      <Popover.Trigger
        aria-label={statusLabel}
        onClick={(e) => {
          e.stopPropagation();
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className="flex items-center justify-center h-5 min-w-5 px-1 rounded-full hover:bg-default-hover"
      >
        {isOpenWebRXConnected ? (
          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-success">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
            SDR
          </span>
        ) : isConnecting || isOpenWebRXBusy ? (
          <Spinner size="sm" color={color === 'success' ? 'accent' : color} />
        ) : (
          <FontAwesomeIcon icon={faTriangleExclamation} className={color === 'danger' ? 'text-danger text-xs' : 'text-warning text-xs'} />
        )}
      </Popover.Trigger>
      <Popover.Content
        placement="bottom"
        onClick={stopPopoverPropagation}
        onMouseDown={stopPopoverPropagation}
        onPointerDown={stopPopoverPropagation}
        onPointerUp={stopPopoverPropagation}
      >
        <Popover.Dialog
          aria-label={popoverTitle}
          className="px-3 py-2 max-w-xs space-y-1"
        >
        <div className="text-xs font-medium text-foreground">{popoverTitle}</div>
        <div className="text-xs text-muted">
          {statusLabel} · {deviceLabel}
        </div>
        {openwebrx?.currentProfileName && (
          <div className="text-xs text-muted">
            {t('audioSidecar.openwebrxProfileLine', {
              profile: openwebrx.currentProfileName,
              bandwidth: openwebrx.sampleRate ? `${Math.round(openwebrx.sampleRate / 1000)} kHz` : '—',
            })}
          </div>
        )}
        {openwebrx && openwebrx.connected && openwebrx.clientCount > 0 && (
          <div className="text-xs text-muted">
            {t('audioSidecar.openwebrxClientsLine', { count: openwebrx.clientCount })}
          </div>
        )}
        {cooldownRemainingSec > 0 && (
          <div className="text-xs text-warning-soft-foreground">
            {t('audioSidecar.openwebrxCooldownLine', { seconds: cooldownRemainingSec })}
          </div>
        )}
        {openwebrx && (openwebrx.pendingProfileSelect || openwebrx.frequencyCovered === false) && (
          <div className="text-xs text-warning-soft-foreground">
            {t('audioSidecar.openwebrxFrequencyUncovered')}
          </div>
        )}
        {!openwebrx && typeof sidecar.sampleRate === 'number' && (
          <div className="text-xs text-muted">{t('audioSidecar.sampleRateLine', { rate: sidecar.sampleRate })}</div>
        )}
        {fallbackText && (
          <div className="text-xs text-warning-soft-foreground">{fallbackText}</div>
        )}
        {reasonText && (
          <div className="text-xs text-muted break-words">{reasonText}</div>
        )}
        {retryLine && (
          <div className="text-xs text-muted">{retryLine}</div>
        )}
        {errorText && errorText !== reasonText && (
          <div className="text-xs text-danger break-words">{errorText}</div>
        )}
        {isDisabled && sidecar.classification !== 'ip-banned' && sidecar.classification !== 'station-missing' && (
          <div className="text-xs text-muted">{t('audioSidecar.disabledHint')}</div>
        )}
        {canRetryAudio && (isRetrying || isDisabled) && radioService && (
          <div className="pt-1">
            <Button
              size="sm"
              variant={color === 'danger' ? 'danger-soft' : 'tertiary'}
              className={color === 'danger' ? 'h-6 px-2 text-xs' : 'h-6 px-2 text-xs bg-warning-soft text-warning-soft-foreground'}
              onPress={() => radioService.retryAudioNow()}
            >
              {t('audioSidecar.retryAudioNow')}
            </Button>
          </div>
        )}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
    </span>
  );
};

const RadioStatus: React.FC<{ connection: ConnectionState; radioConnection: RadioConnectionSnapshot; profileName?: string | null; onPress?: () => void; canConfigure?: boolean; canOperate?: boolean; canRetryAudio?: boolean }> = ({ connection, radioConnection, profileName, onPress, canConfigure = true, canOperate = true, canRetryAudio }) => {
  const { t } = useTranslation('radio');
  const audioSidecar = useAudioSidecarState();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [supportedRigs, setSupportedRigs] = useState<any[]>([]);

  // 加载支持的电台列表
  useEffect(() => {
    const loadSupportedRigs = async () => {
      if (!connection.isConnected || !canConfigure) {
        setSupportedRigs([]);
        return;
      }

      try {
        const rigsResponse = await api.getSupportedRigs();
        if (rigsResponse.rigs && Array.isArray(rigsResponse.rigs)) {
          setSupportedRigs(rigsResponse.rigs);
        }
      } catch (error) {
        logger.error('Failed to fetch supported rigs list:', error);
      }
    };

    loadSupportedRigs();
  }, [canConfigure, connection.isConnected]);

  // 获取电台型号文本
  const getRadioModelText = () => {
    const config = radioConnection.radioConfig;
    if (radioConnection.radioInfo) {
      return `${radioConnection.radioInfo.manufacturer} ${radioConnection.radioInfo.model}`;
    }
    if (config.type === 'serial' && config.serial?.rigModel) {
      const rigInfo = supportedRigs.find((r: { rigModel: number }) => r.rigModel === config.serial!.rigModel);
      if (rigInfo) return `${rigInfo.mfgName} ${rigInfo.modelName}`;
      return t('status.rigModel', { model: config.serial.rigModel });
    }
    if (config.type === 'network') return 'Network RigCtrl';
    if (config.type === 'scu-lan10') return `Yaesu ${config.scuLan10?.model ?? 'SCU-LAN10'}`;
    if (config.type === 'icom-wlan') return 'ICOM WLAN';
    if (config.type === 'tci') return 'TCI / SunSDR';
    return t('status.radio');
  };

  if (!connection.isConnected) {
    return null;
  }

  const status = radioConnection.radioConnectionStatus;
  const label = profileName || getRadioModelText();
  const isOpenWebRXAudio = audioSidecar?.sourceKind === 'openwebrx';
  const showAudioIndicator = Boolean(
    audioSidecar
    && audioSidecar.status !== AudioSidecarStatus.IDLE
    && (!audioSidecar.isConnected || isOpenWebRXAudio),
  );

  const renderStatus = () => {
    switch (status) {
      case RadioConnectionStatus.NOT_CONFIGURED:
        return <span className="text-sm text-muted">{label} | {t('connection.none')}</span>;

      case RadioConnectionStatus.CONNECTING:
        return (
          <div className="flex items-center gap-2">
            <Spinner size="sm" color="accent" />
            <span className="text-sm text-accent">{label} {t('connection.connecting')}</span>
          </div>
        );

      case RadioConnectionStatus.CONNECTED:
        return (
          <div className="flex items-center gap-2">
            <FontAwesomeIcon icon={faRadio} className="text-success text-ms -mt-0.5" />
            <span className="text-sm text-muted">
              {label} {t('connection.connected')}
            </span>
          </div>
        );

      case RadioConnectionStatus.RECONNECTING: {
        const progress = radioConnection.reconnectProgress;
        return (
          <div className="flex items-center gap-2">
            <Spinner size="sm" color="warning" />
            <span className="text-sm text-warning">
              {label} {t('connection.reconnecting')}{progress ? ` (${progress.maxAttempts > 0 ? `${progress.attempt}/${progress.maxAttempts}` : progress.attempt})` : ''}
            </span>
            {canOperate && (
              <span onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
                <Button
                  size="sm"
                  variant="tertiary"
                  onPress={() => connection.radioService?.stopReconnect()}
                  className="h-6 px-2 text-xs bg-warning-soft text-warning-soft-foreground"
                >
                  {t('status.stop')}
                </Button>
              </span>
            )}
          </div>
        );
      }

      case RadioConnectionStatus.CONNECTION_LOST:
        return (
          <div className="flex items-center gap-2">
            <FontAwesomeIcon icon={faRadio} className="text-danger text-xs" />
            <span className="text-sm text-danger">{label} {t('connection.disconnected')}</span>
            {canOperate && (
              <span onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
                <Button
                  size="sm"
                  variant="danger-soft"
                  onPress={() => connection.radioService?.startDecoding()}
                  className="h-6 px-2 text-xs"
                >
                  {t('status.reconnect')}
                </Button>
              </span>
            )}
          </div>
        );

      case RadioConnectionStatus.DISCONNECTED:
      default:
        return (
          <div className="flex items-center gap-2">
            <FontAwesomeIcon icon={faRadio} className="text-muted/75 text-xs" />
            <span className="text-sm text-muted">{label} {t('status.notConnected')}</span>
            {canOperate && radioConnection.radioConfig?.type && radioConnection.radioConfig.type !== 'none' && !radioConnection.isDecoding && (
              <ConnectWithWakeButton
                onConnect={() => connection.radioService?.startDecoding()}
              />
            )}
          </div>
        );
    }
  };

  const audioIndicator = showAudioIndicator && audioSidecar ? (
    <AudioSidecarIndicator
      sidecar={audioSidecar}
      radioService={connection.radioService}
      canRetryAudio={canRetryAudio ?? canOperate}
    />
  ) : null;

  if (canConfigure) {
    return (
      <div
        role="button"
        tabIndex={0}
        className="flex items-center gap-2 rounded-md px-2 -mx-2 py-1 -my-1 transition-colors hover:bg-default-hover active:bg-default-hover cursor-pointer"
        onClick={onPress}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPress?.(); } }}
      >
        {renderStatus()}
        {audioIndicator}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 px-2 -mx-2 py-1 -my-1">
      {renderStatus()}
      {audioIndicator}
    </div>
  );
};

interface RadioControlProps {
  onOpenRadioSettings?: () => void;
  voiceCaptureController?: VoiceCaptureController;
}

export const RadioControl: React.FC<RadioControlProps> = ({ onOpenRadioSettings, voiceCaptureController }) => {
  const { t, i18n } = useTranslation('radio');
  const connection = useConnection();
  const { operators } = useOperators();
  const radioConnection = useRadioConnectionState();
  const radioMode = useRadioModeState();
  const frequencyMode = resolveFrequencyMode(radioMode.engineMode, radioMode.currentMode?.name);
  const { pttStatus, tuneToneStatus, voicePttLock, txFault } = usePTTState();
  const txFaultShown = txFault.active || (pttStatus.isTransmitting && pttStatus.phase === 'unknown');
  const { dispatch: radioDispatch } = useRadioActions();
  const squelchStatus = useSquelchState();
  const { activeProfile } = useProfiles();
  const { latestError } = useRadioErrors();
  const { state: authState } = useAuth();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const isOperator = useHasMinRole(UserRole.OPERATOR);
  const canUseAuthenticatedRest = !authState.authEnabled || Boolean(authState.jwt);
  const canSetFrequency = useCan('execute', 'RadioFrequency');
  const canManageFrequencyPresets = useCan('update', 'SettingsFrequencyPresets');
  const canSwitchMode = useCan('execute', 'ModeSwitch');
  const canStartStopEngine = useCan('execute', 'Engine');
  const canControlRadio = useCan('execute', 'RadioControl');
  const canWriteFrequency = canWriteRadioFrequency(canSetFrequency, radioConnection.coreCapabilities);
  const canOpenRadioControl = shouldShowRadioControlEntry(
    radioConnection.radioConnected,
    canControlRadio,
  );
  // RadioControlPanel 弹窗状态
  const [isControlPanelOpen, setIsControlPanelOpen] = useState(false);
  const openControlPanel = React.useCallback(() => {
    if (canOpenRadioControl) setIsControlPanelOpen(true);
  }, [canOpenRadioControl]);

  // 天调按钮状态（从能力系统读取，需在顶层调用 Hook）
  const tunerSwitchCapState = useCapabilityState('tuner_switch');
  const showAntennaTuneEntry = shouldShowAntennaTuneEntry(
    radioConnection.radioConnected,
    canControlRadio,
  );
  const showFakeFrequencyEntry = shouldShowFakeFrequencyEntry(
    connection.state.isConnected,
    canControlRadio,
    radioConnection.radioConfig?.type,
    radioMode.engineMode,
    radioMode.currentMode?.name,
  );
  const fakeFrequencyState = React.useMemo(() => {
    const enabled = radioConnection.radioConfig?.fakeFrequency?.enabled;
    const effective = radioConnection.fakeFrequencyEffective;
    const disabledByMultiOp = enabled && !effective;
    const tooltipLabel = disabledByMultiOp
      ? t('fakeFrequency.tooltipDisabledMultiOp')
      : enabled
        ? t('fakeFrequency.tooltipOn')
        : t('fakeFrequency.tooltipOff');
    const buttonClass = disabledByMultiOp
      ? 'text-muted/50'
      : enabled
        ? 'text-success'
        : 'text-muted/75';
    return { enabled, effective, disabledByMultiOp, tooltipLabel, buttonClass };
  }, [radioConnection.radioConfig?.fakeFrequency?.enabled, radioConnection.fakeFrequencyEffective, t]);
  const tunerEnabled = typeof tunerSwitchCapState?.value === 'boolean' ? tunerSwitchCapState.value : false;
  const tunerIsTuning = (tunerSwitchCapState?.meta as { status?: string } | undefined)?.status === 'tuning';
  const tuneToneActive = tuneToneStatus.active;
  const ability = useAbility();
  const canWriteTargetFrequency = React.useCallback((frequency: number) => (
    canWriteFrequency && canExecuteRadioFrequency(ability, frequency)
  ), [ability, canWriteFrequency]);
  const formatBandLabel = React.useCallback((band?: string | null) => (
    !band || band.toLowerCase() === CUSTOM_BAND ? t('frequency.custom') : band
  ), [t]);
  const [isErrorHistoryOpen, setIsErrorHistoryOpen] = useState(false);
  const [availableModes, setAvailableModes] = useState<ModeDescriptor[]>([]);
  const [isLoadingModes, setIsLoadingModes] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);
  const [availableFrequencies, setAvailableFrequencies] = useState<FrequencyOption[]>([]);
  const [isLoadingFrequencies, setIsLoadingFrequencies] = useState(false);
  const [currentFrequency, setCurrentFrequency] = useState<string>(() => (
    radioMode.currentRadioFrequency && radioMode.currentRadioFrequency > 0
      ? String(radioMode.currentRadioFrequency)
      : ''
  ));

  React.useEffect(() => {
    const frequency = resolveOperatingStateDisplayFrequency(
      radioMode.operatingState,
      radioMode.currentRadioFrequency,
    );
    if (frequency !== null) {
      setCurrentFrequency(String(frequency));
    } else {
      setCurrentFrequency('');
    }
  }, [radioMode.currentRadioFrequency, radioMode.operatingState]);

  // 简化的UI状态管理
  const [isTogglingListen, setIsTogglingListen] = useState(false);
  const [isSwitchingMonitorTransport, setIsSwitchingMonitorTransport] = useState(false);
  const [isSwitchingVoiceTransport, setIsSwitchingVoiceTransport] = useState(false);
  const [isSettingAndroidMicGain, setIsSettingAndroidMicGain] = useState(false);
  const [androidMicGainDraftDb, setAndroidMicGainDraftDb] = useState(18);
  const [isVoiceTxPopoverOpen, setIsVoiceTxPopoverOpen] = useState(false);
  const [voiceInputDevices, setVoiceInputDevices] = useState<VoiceInputDevice[]>([]);
  const [voiceInputDeviceId, setVoiceInputDeviceId] = useState<string | null>(() => getVoiceInputDeviceId());
  const [isLoadingVoiceInputDevices, setIsLoadingVoiceInputDevices] = useState(false);
  const [voiceInputDeviceError, setVoiceInputDeviceError] = useState<string | null>(null);
  const hasAutoOpenedVoiceTxUnderrunPopoverRef = React.useRef(false);
  const hasAppliedSavedAndroidMicGainRef = React.useRef(false);

  // 音频监听 (reusable hook)
  const audioMonitor = useAudioMonitorPlayback({ scope: 'radio' });
  const isAudioMonitorDisabledForIf = !isAudioMonitorAvailableForInputSignal(activeProfile?.audio?.inputSignalType);
  const [monitorVolume, setMonitorVolume] = useState(1.0); // 监听音量（线性增益）
  const [softwareSquelchPreference, setSoftwareSquelchPreference] = useState<SoftwareSquelchPreference>(() => loadSoftwareSquelchPreference()); // 软件静噪（仅语音模式监听生效）
  const [hasActivatedMonitorPlayback, setHasActivatedMonitorPlayback] = useState(false);
  const [monitorAudioCodecPreference, setMonitorAudioCodecPreference] = useState<RealtimeAudioCodecPreference>(() => loadRealtimeAudioCodecPreference());
  const monitorWheelPixelRemainderRef = React.useRef(0);

  const refreshVoiceInputDevices = React.useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    setIsLoadingVoiceInputDevices(true);
    setVoiceInputDeviceError(null);
    try {
      let devices = await enumerateVoiceInputDevices();
      // Device labels are hidden until microphone permission has been granted.
      if (devices.length === 0 || devices.every((device) => !device.label)) {
        holdCaptureAudioSession(MICROPHONE_PERMISSION_PROBE_SESSION);
        try {
          const permissionProbe = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          permissionProbe.getTracks().forEach((track) => track.stop());
          devices = await enumerateVoiceInputDevices();
        } catch (error) {
          setVoiceInputDeviceError(error instanceof DOMException && error.name === 'NotAllowedError'
            ? t('voiceTx.microphonePermissionDenied')
            : t('voiceTx.microphoneUnavailable'));
        } finally {
          // The probe's capture must not leave monitor playback on the earpiece.
          releaseCaptureAudioSession(MICROPHONE_PERMISSION_PROBE_SESSION);
        }
      }
      setVoiceInputDevices(devices);
      if (voiceInputDeviceId && !devices.some((d) => d.deviceId === voiceInputDeviceId)) {
        setVoiceInputDeviceId(null);
        saveVoiceInputDeviceId(null);
      }
    } finally { setIsLoadingVoiceInputDevices(false); }
  }, [t, voiceInputDeviceId]);

  useEffect(() => {
    if (!isVoiceTxPopoverOpen) return;
    void refreshVoiceInputDevices();
  }, [isVoiceTxPopoverOpen, refreshVoiceInputDevices]);

  useEffect(() => {
    if (!isAudioMonitorDisabledForIf) {
      return;
    }
    audioMonitor.stop();
    setHasActivatedMonitorPlayback(false);
  }, [audioMonitor.stop, isAudioMonitorDisabledForIf]);

  // OpenWebRX client count (for multi-user confirmation)
  const openwebrxClientCountRef = React.useRef(0);
  const [sdrConfirmPending, setSdrConfirmPending] = React.useState<{
    frequency: string; // selectedFrequencyKey
    count: number;
  } | null>(null);

  useWSEvent(connection.state.radioService, 'openwebrxClientCount', (data: { count: number }) => {
    openwebrxClientCountRef.current = data.count;
  });

  // 自定义频率相关状态
  const [isCustomFrequencyModalOpen, setIsCustomFrequencyModalOpen] = useState(false);
  useEffect(() => {
    setIsCustomFrequencyModalOpen(false);
    setSdrConfirmPending(null);
  }, [frequencyMode, activeProfile?.id]);
  const [customFrequencyInput, setCustomFrequencyInput] = useState('');
  const [customFrequencyError, setCustomFrequencyError] = useState('');
  const [isSettingCustomFrequency, setIsSettingCustomFrequency] = useState(false);
  const [customFrequencyOption, setCustomFrequencyOption] = useState<FrequencyOption | null>(null); // 保存自定义频率选项

  const resetOperatorsAfterOperatingStateChange = React.useCallback(() => {
    resetOperatorsForOperatingStateChange({
      operators,
      radioService: connection.state.radioService,
    });
  }, [connection.state.radioService, operators]);

  useEffect(() => {
    if (!canOpenRadioControl && isControlPanelOpen) {
      setIsControlPanelOpen(false);
    }
  }, [canOpenRadioControl, isControlPanelOpen]);

  const getMonitorTransportLabel = React.useCallback((transport: RealtimeTransportKind | null | undefined): string => {
    if (transport === 'android-native') {
      return t('monitor.androidNativeAudioShort');
    }
    if (transport === 'ws-compat') {
      return t('monitor.transportWsPcm');
    }
    return t('monitor.transportWebrtc');
  }, [t]);

  const getNextMonitorTransport = React.useCallback((): RealtimeTransportKind => (
    audioMonitor.transportKind === 'android-native' ? 'android-native' :
    audioMonitor.transportKind === 'ws-compat' ? 'rtc-data-audio' : 'ws-compat'
  ), [audioMonitor.transportKind]);

  const getVoiceTransportLabel = React.useCallback((transport: RealtimeTransportKind | null | undefined): string => {
    if (transport === 'android-native') {
      return t('voiceTx.androidNativeAudioShort');
    }
    if (transport === 'ws-compat') {
      return t('monitor.transportWsPcm');
    }
    return t('monitor.transportWebrtc');
  }, [t]);

  const getModeDisplayLabel = React.useCallback((modeName: string): string => {
    if (modeName === 'VOICE') {
      return t('mode.voice');
    }
    if (modeName === 'CW') {
      return 'CW';
    }
    return modeName;
  }, [t]);

  const currentVoiceTransport = voiceCaptureController?.activeTransport ?? null;
  const effectiveVoiceTransport = currentVoiceTransport ?? voiceCaptureController?.preferredTransport ?? null;
  const nextVoiceTransport = effectiveVoiceTransport === 'android-native'
    ? 'android-native'
    : effectiveVoiceTransport === 'ws-compat'
      ? 'rtc-data-audio'
      : 'ws-compat';
  const monitorActivationCta = React.useMemo(() => deriveMonitorActivationCtaState(
    radioMode.engineMode === 'voice',
    connection.state.isConnected,
    audioMonitor.isPlaying,
    hasActivatedMonitorPlayback,
  ), [audioMonitor.isPlaying, connection.state.isConnected, hasActivatedMonitorPlayback, radioMode.engineMode]);
  const voiceTxDiagnostics = useVoiceTxDiagnostics(
    voiceCaptureController,
    radioMode.engineMode === 'voice' && Boolean(voiceCaptureController),
  );
  const selectedVoiceTxBufferProfile = voiceCaptureController?.txBufferPreference.profile ?? 'auto';
  const isVoiceTxCustomBufferMode = selectedVoiceTxBufferProfile === 'custom';

  React.useEffect(() => {
    const hasRisingUnderruns = Boolean(voiceTxDiagnostics?.display.underrunIncreasingTrend);
    const isTransmitting = Boolean(voiceCaptureController?.isPTTActive);

    if (!isTransmitting || !hasRisingUnderruns || !isVoiceTxCustomBufferMode) {
      hasAutoOpenedVoiceTxUnderrunPopoverRef.current = false;
      return;
    }

    if (hasAutoOpenedVoiceTxUnderrunPopoverRef.current) {
      return;
    }

    hasAutoOpenedVoiceTxUnderrunPopoverRef.current = true;
    setIsVoiceTxPopoverOpen(true);
  }, [
    isVoiceTxCustomBufferMode,
    voiceCaptureController?.isPTTActive,
    voiceTxDiagnostics?.display.underrunIncreasingTrend,
  ]);
  const voiceTxStatusLabel = React.useMemo(() => {
    if (voiceCaptureController?.isPTTActive) {
      return t('voiceTx.statusTransmitting');
    }
    if (voicePttLock?.locked && !voiceCaptureController?.isPTTActive) {
      return t('voiceTx.statusLockedByOther', { user: voicePttLock.lockedByLabel || '?' });
    }
    switch (voiceCaptureController?.captureState) {
      case 'starting':
        return t('voiceTx.statusStarting');
      case 'capturing':
        return t('voiceTx.statusReady');
      case 'error':
        return t('voiceTx.statusError');
      case 'idle':
      default:
        return t('voiceTx.statusIdle');
    }
  }, [
    t,
    voiceCaptureController?.captureState,
    voiceCaptureController?.isPTTActive,
    voicePttLock?.locked,
    voicePttLock?.lockedByLabel,
  ]);

  const formatLatencyMetric = React.useCallback((value: number | null | undefined): string => {
    if (value == null || Number.isNaN(value)) {
      return '--';
    }
    return `${value.toFixed(0)}ms`;
  }, []);

  const formatIntegerMetric = React.useCallback((value: number | null | undefined): string => {
    if (value == null || Number.isNaN(value)) {
      return '--';
    }
    return `${Math.round(value)}`;
  }, []);

  const formatBitrateMetric = React.useCallback((value: number | null | undefined): string => {
    if (value == null || Number.isNaN(value) || value <= 0) {
      return '--';
    }
    if (value >= 1000) {
      return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)} Mbps`;
    }
    return `${Math.round(value)} kbps`;
  }, []);

  const getVoiceTxBufferProfileLabel = React.useCallback((profile: VoiceTxBufferProfile): string => {
    switch (profile) {
      case 'auto':
        return t('voiceTx.bufferProfileAuto');
      case 'custom':
        return t('voiceTx.bufferProfileCustom');
      default:
        return t('voiceTx.bufferProfileAuto');
    }
  }, [t]);

  const activeVoiceTxBufferPolicy = voiceCaptureController?.activeTxBufferPolicy
    ?? voiceCaptureController?.resolvedTxBufferPolicy
    ?? null;
  const voiceTxBufferPolicySummary = React.useMemo(() => {
    if (!activeVoiceTxBufferPolicy) {
      return '--';
    }
    const profileLabel = getVoiceTxBufferProfileLabel(selectedVoiceTxBufferProfile);
    if (selectedVoiceTxBufferProfile === 'auto') {
      const liveTargetMs = voiceCaptureController?.isPTTActive
        ? voiceTxDiagnostics?.serverIngress.jitterTargetMs
        : null;
      return typeof liveTargetMs === 'number' && liveTargetMs > 0
        ? `${profileLabel} · ${t('voiceTx.bufferAutoLive', { value: formatLatencyMetric(liveTargetMs) })}`
        : profileLabel;
    }
    return `${profileLabel} · ${formatLatencyMetric(activeVoiceTxBufferPolicy.targetMs)}`;
  }, [
    activeVoiceTxBufferPolicy,
    formatLatencyMetric,
    getVoiceTxBufferProfileLabel,
    selectedVoiceTxBufferProfile,
    t,
    voiceCaptureController?.isPTTActive,
    voiceTxDiagnostics?.serverIngress.jitterTargetMs,
  ]);

  const voiceTxAudioPathSummary = React.useMemo(() => {
    if (!voiceCaptureController) {
      return '--';
    }
    if (effectiveVoiceTransport === 'android-native') {
      return getVoiceTransportLabel(effectiveVoiceTransport);
    }
    const codec = voiceCaptureController.activeAudioCodecPolicy?.resolvedCodec === 'opus' ? 'Opus' : 'PCM';
    const transport = currentVoiceTransport
      ? getVoiceTransportLabel(currentVoiceTransport)
      : t('voiceTx.notEstablished');
    return `${codec} · ${transport}`;
  }, [
    currentVoiceTransport,
    effectiveVoiceTransport,
    getVoiceTransportLabel,
    t,
    voiceCaptureController,
  ]);

  const voiceTxBitrateKbps = voiceTxDiagnostics?.client?.bitrateKbps.rolling
    ?? voiceTxDiagnostics?.client?.bitrateKbps.current
    ?? (
      voiceCaptureController?.activeAudioCodecPolicy?.resolvedCodec === 'opus'
        && voiceCaptureController.activeAudioCodecPolicy.bitrateBps
        ? voiceCaptureController.activeAudioCodecPolicy.bitrateBps / 1000
        : null
    );

  const voiceTxStabilityLabel = React.useMemo(() => {
    if (!voiceTxDiagnostics) {
      return t('voiceTx.stabilityIdle');
    }
    if (voiceTxDiagnostics.serverOutput.writeFailures > 0) {
      return t('voiceTx.stabilityOutputProblem');
    }
    if (isVoiceTxCustomBufferMode && voiceTxDiagnostics.display.underrunIncreasingTrend) {
      return t('voiceTx.stabilityNeedMoreDelay');
    }
    return t('voiceTx.stabilityGood');
  }, [
    isVoiceTxCustomBufferMode,
    t,
    voiceTxDiagnostics,
  ]);

  const voiceTxLatencyClassName = React.useMemo(() => {
    const latencyMs = voiceTxDiagnostics?.display.endToEndLatencyMs;
    if (latencyMs == null) {
      return 'text-muted/75';
    }
    if (latencyMs < 150) {
      return 'text-success';
    }
    if (latencyMs <= 300) {
      return 'text-warning';
    }
    return 'text-danger';
  }, [voiceTxDiagnostics?.display.endToEndLatencyMs]);
  const voiceTxCustomBufferMs = voiceCaptureController?.txBufferPreference.customTargetBufferMs
    ?? voiceCaptureController?.resolvedTxBufferPolicy.targetMs
    ?? 90;
  const isVoiceTxBufferControlDisabled = Boolean(
    voiceCaptureController?.isPTTActive || voiceCaptureController?.captureState === 'starting',
  );
  const androidOperatorAudio = useAndroidOperatorAudioState();
  const isAndroidNativeVoiceTransport = effectiveVoiceTransport === 'android-native';

  React.useEffect(() => {
    if (typeof androidOperatorAudio?.micGainDb === 'number') {
      setAndroidMicGainDraftDb(androidOperatorAudio.micGainDb);
    }
  }, [androidOperatorAudio?.micGainDb]);

  React.useEffect(() => {
    if (!canUseAuthenticatedRest || !androidOperatorAudio?.available || hasAppliedSavedAndroidMicGainRef.current) {
      return;
    }
    const savedGainDb = loadSavedAndroidMicGainDb();
    if (savedGainDb == null) {
      hasAppliedSavedAndroidMicGainRef.current = true;
      return;
    }
    const clampedGainDb = Math.max(androidOperatorAudio.micGainMinDb, Math.min(androidOperatorAudio.micGainMaxDb, savedGainDb));
    hasAppliedSavedAndroidMicGainRef.current = true;
    if (Math.abs(clampedGainDb - androidOperatorAudio.micGainDb) < 0.05) {
      setAndroidMicGainDraftDb(androidOperatorAudio.micGainDb);
      return;
    }
    setAndroidMicGainDraftDb(clampedGainDb);
    void api.setAndroidOperatorAudioGain(clampedGainDb)
      .then((response) => {
        radioDispatch({ type: 'androidOperatorAudioStatusChanged', payload: response.status });
        setAndroidMicGainDraftDb(response.status.micGainDb);
      })
      .catch((error) => logger.debug('Failed to restore saved Android microphone gain', error));
  }, [
    androidOperatorAudio?.available,
    androidOperatorAudio?.micGainDb,
    androidOperatorAudio?.micGainMaxDb,
    androidOperatorAudio?.micGainMinDb,
    canUseAuthenticatedRest,
    radioDispatch,
  ]);

  const handleVoiceTxBufferProfileChange = React.useCallback((profile: VoiceTxBufferProfile) => {
    if (!voiceCaptureController || isVoiceTxBufferControlDisabled) {
      return;
    }
    if (profile === 'custom') {
      const target = voiceCaptureController.txBufferPreference.customTargetBufferMs
        ?? voiceCaptureController.resolvedTxBufferPolicy.targetMs;
      voiceCaptureController.setTxBufferPreference({
        profile: 'custom',
        customTargetBufferMs: Math.max(40, Math.min(500, Math.round(target))),
      });
      return;
    }
    voiceCaptureController.setTxBufferPreference({ profile });
  }, [isVoiceTxBufferControlDisabled, voiceCaptureController]);

  const handleVoiceTxCustomBufferChange = React.useCallback((value: string) => {
    if (!voiceCaptureController || isVoiceTxBufferControlDisabled) {
      return;
    }
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) {
      return;
    }
    voiceCaptureController.setTxBufferPreference({
      profile: 'custom',
      customTargetBufferMs: Math.max(40, Math.min(500, parsed)),
    });
  }, [isVoiceTxBufferControlDisabled, voiceCaptureController]);

  const handleSwitchVoiceTransport = React.useCallback(async () => {
    if (!voiceCaptureController || isSwitchingVoiceTransport) {
      return;
    }

    setIsSwitchingVoiceTransport(true);
    try {
      if (voiceCaptureController.activeTransport) {
        await voiceCaptureController.switchTransportFromGesture(nextVoiceTransport);
      } else {
        voiceCaptureController.setPreferredTransport(nextVoiceTransport);
      }
    } catch (error) {
      logger.error('Failed to switch voice transport', error);
    } finally {
      setIsSwitchingVoiceTransport(false);
    }
  }, [isSwitchingVoiceTransport, nextVoiceTransport, voiceCaptureController]);

  const handleAndroidMicGainChange = React.useCallback((value: number | number[]) => {
    const dbValue = Array.isArray(value) ? value[0] : value;
    if (Number.isFinite(dbValue)) {
      setAndroidMicGainDraftDb(dbValue);
    }
  }, []);

  const handleAndroidMicGainCommit = React.useCallback(async (value: number | number[]) => {
    const dbValue = Array.isArray(value) ? value[0] : value;
    if (!Number.isFinite(dbValue) || isSettingAndroidMicGain) {
      return;
    }
    setIsSettingAndroidMicGain(true);
    try {
      const response = await api.setAndroidOperatorAudioGain(dbValue);
      radioDispatch({ type: 'androidOperatorAudioStatusChanged', payload: response.status });
      setAndroidMicGainDraftDb(response.status.micGainDb);
      saveAndroidMicGainDb(response.status.micGainDb);
    } catch (error) {
      logger.warn('Failed to set Android native microphone gain', error);
      addToast({ title: t('voiceTx.androidMicGainFailed'), color: 'danger', timeout: 3000 });
    } finally {
      setIsSettingAndroidMicGain(false);
    }
  }, [isSettingAndroidMicGain, radioDispatch, t]);

  // 加载可用模式列表
  React.useEffect(() => {
    const loadModes = async () => {
      if (!connection.state.isConnected) {
        setAvailableModes([]);
        return;
      }
      if (!canUseAuthenticatedRest) {
        setAvailableModes([]);
        setModeError(null);
        return;
      }

      setIsLoadingModes(true);
      setModeError(null);

      try {
        const response = await api.getAvailableModes();

        if (response.success && Array.isArray(response.data)) {
          if (response.data.length === 0) {
            setModeError(t('mode.noModes'));
          } else {
            setAvailableModes(response.data);
          }
        } else {
          logger.error('Failed to load modes: invalid response format', response);
          setModeError(t('mode.loadFailed'));
        }
      } catch (error) {
        logger.error('Failed to load modes:', error);
        setModeError(t('mode.loadFailedDetail', { detail: error instanceof Error ? error.message : t('error.unknown') }));
      } finally {
        setIsLoadingModes(false);
      }
    };

    loadModes();
  }, [canUseAuthenticatedRest, connection.state.isConnected, t]);

  // 加载预设频率列表
  React.useEffect(() => {
    let cancelled = false;
    const loadFrequencies = async () => {
      if (!connection.state.isConnected) {
        if (!cancelled) setAvailableFrequencies([]);
        return;
      }
      if (!canUseAuthenticatedRest) {
        if (!cancelled) setAvailableFrequencies([]);
        return;
      }

      if (!cancelled) setIsLoadingFrequencies(true);

      try {
        const response = await api.getPresetFrequencies();

        if (cancelled) return;
        if (response.success && Array.isArray(response.presets)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const frequencyOptions: FrequencyOption[] = response.presets.map((preset: any) => ({
            key: String(preset.frequency),
            label: preset.description || `${formatBandLabel(preset.band)} ${formatFrequencyMHz(preset.frequency)} MHz`,
            frequency: preset.frequency,
            band: preset.band,
            mode: preset.mode,
            radioMode: preset.radioMode
          }));

          setAvailableFrequencies(frequencyOptions);
        } else {
          logger.error('Failed to load frequencies: invalid response format', response);
        }
      } catch (error) {
        if (!cancelled) {
          logger.error('Failed to load preset frequencies:', error);
        }
      } finally {
        if (!cancelled) setIsLoadingFrequencies(false);
      }
    };

    void loadFrequencies();
    const handleFrequencyPresetsUpdated = () => {
      void loadFrequencies();
    };
    window.addEventListener('frequencyPresetsUpdated', handleFrequencyPresetsUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('frequencyPresetsUpdated', handleFrequencyPresetsUpdated);
    };
  }, [canUseAuthenticatedRest, connection.state.isConnected, formatBandLabel]);

  // 简化的监听开关控制
  const handleListenToggle = async (isSelected: boolean) => {
    if (!connection.state.radioService) {
      return;
    }

    if (!connection.state.isConnected) {
      return;
    }

    if (isTogglingListen) {
      return;
    }
    
    // 进入loading状态
    setIsTogglingListen(true);
    
    try {
      // 发送命令（RadioService内部已包含状态确认机制）
      if (isSelected) {
        connection.state.radioService.startDecoding();
      } else {
        connection.state.radioService.stopDecoding();
      }
      
    } catch (error) {
      logger.error('Failed to toggle listen state:', error);
    } finally {
      // 2秒后自动清除loading状态
      setTimeout(() => {
        setIsTogglingListen(false);
      }, 2000);
    }
  };

  // 处理模式切换
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handleModeChange = async (keys: any) => {
    if (!connection.state.isConnected) {
      return;
    }

    const selectedModeName = Array.from(keys)[0] as string;

    // Handle VOICE mode switch via WSClient (not REST API, since VOICE is not a ModeDescriptor)
    if (selectedModeName === 'VOICE') {
      try {
        // Use WSClient to send mode switch command
        connection.state.radioService?.wsClientInstance.setMode({ name: 'VOICE' } as ModeDescriptor);
        resetOperatorsAfterOperatingStateChange();
        logger.info('Mode switch requested: VOICE');
      } catch (error) {
        logger.error('Failed to switch to VOICE mode:', error);
      }
      return;
    }

    // Handle keyboard mode (CW, RTTY) switches via WSClient
    if (selectedModeName === 'CW' || selectedModeName === 'RTTY') {
      try {
        connection.state.radioService?.wsClientInstance.setMode({ name: selectedModeName } as ModeDescriptor);
        resetOperatorsAfterOperatingStateChange();
        logger.info(`Mode switch requested: ${selectedModeName}`);
      } catch (error) {
        logger.error(`Failed to switch to ${selectedModeName} mode:`, error);
      }
      return;
    }

    const selectedMode = availableModes.find(mode => mode.name === selectedModeName);

    if (!selectedMode) {
      return;
    }

    try {
      const response = await api.switchMode(selectedMode);
      if (response.success) {
        resetOperatorsAfterOperatingStateChange();
        logger.info(`Mode switched to: ${selectedMode.name}`);
      }
    } catch (error) {
      logger.error('Failed to switch mode:', error);
    }
  };

  // dB到线性增益的转换
  const dbToGain = (db: number): number => {
    return Math.pow(10, db / 20);
  };

  // 线性增益到dB的转换
  const gainToDb = (gain: number): number => {
    return 20 * Math.log10(Math.max(0.001, gain));
  };

  // 格式化dB显示
  const formatDbDisplay = (db: number): string => {
    // 防止无效值
    if (db === null || db === undefined || isNaN(db)) {
      return '0.0dB';
    }
    
    // 格式化显示：正值显示+，负值显示-，保留1位小数
    if (db >= 0) {
      return `+${db.toFixed(1)}dB`;
    } else {
      return `${db.toFixed(1)}dB`;
    }
  };

  // 监听音量变化
  const handleMonitorVolumeChange = React.useCallback((value: number | number[]) => {
    const dbValue = Array.isArray(value) ? value[0] : value;
    if (!isNaN(dbValue) && dbValue >= -60 && dbValue <= 20) {
      const gainValue = dbToGain(dbValue);
      setMonitorVolume(gainValue);
      audioMonitor.setVolume(dbValue);
    }
  }, [audioMonitor]);

  const handleMonitorVolumeWheel = React.useCallback((event: React.WheelEvent<HTMLElement>) => {
    const result = computeSliderWheelUpdate({
      currentValue: gainToDb(monitorVolume),
      min: -60,
      max: 20,
      step: 0.1,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      disabled: false,
      orientation: 'vertical',
      enableWheel: true,
      pixelRemainder: monitorWheelPixelRemainderRef.current,
    });

    monitorWheelPixelRemainderRef.current = result.pixelRemainder;

    if (!result.consumed) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    handleMonitorVolumeChange(result.nextValue);
  }, [handleMonitorVolumeChange, monitorVolume]);

  // 切换监听状态
  const toggleMonitoring = async () => {
    if (isAudioMonitorDisabledForIf) {
      audioMonitor.stop();
      return;
    }
    if (audioMonitor.isPlaying) {
      audioMonitor.stop();
    } else {
      try {
        await audioMonitor.startFromGesture({ audioCodecPreference: monitorAudioCodecPreference });
        setHasActivatedMonitorPlayback(true);
      } catch (error) {
        logger.error('Failed to start audio monitor', error);
        presentRealtimeConnectivityFailure(error, {
          scope: 'radio',
          stage: 'connect',
        });
      }
    }
  };

  const handleSwitchMonitorTransport = async () => {
    if (!audioMonitor.isPlaying || !audioMonitor.transportKind || isSwitchingMonitorTransport) {
      return;
    }

    const nextTransport = getNextMonitorTransport();
    setIsSwitchingMonitorTransport(true);
    try {
      await audioMonitor.switchTransportFromGesture(nextTransport, { audioCodecPreference: monitorAudioCodecPreference });
    } catch (error) {
      logger.error('Failed to switch monitor transport', error);
      presentRealtimeConnectivityFailure(error, {
        scope: 'radio',
        stage: 'connect',
      });
    } finally {
      setIsSwitchingMonitorTransport(false);
    }
  };

  const getAudioCodecPreferenceLabel = React.useCallback((preference: RealtimeAudioCodecPreference): string => {
    switch (preference) {
      case 'opus':
        return 'Opus';
      case 'pcm':
        return 'PCM';
      case 'auto':
      default:
        return t('monitor.codecAuto');
    }
  }, [t]);

  const getMonitorPlaybackBufferProfileLabel = React.useCallback((profile: MonitorPlaybackBufferProfile): string => {
    switch (profile) {
      case 'custom':
        return t('monitor.bufferCustom');
      case 'auto':
      default:
        return t('monitor.bufferAuto');
    }
  }, [t]);

  const getMonitorPlaybackBackendLabel = React.useCallback((backendType: 'audio-worklet' | 'script-processor' | null | undefined): string => {
    switch (backendType) {
      case 'audio-worklet':
        return t('monitor.backendAudioWorklet');
      case 'script-processor':
        return t('monitor.backendScriptProcessor');
      default:
        return '--';
    }
  }, [t]);

  const getSoftwareSquelchPreferenceLabel = React.useCallback((preference: SoftwareSquelchPreference): string => {
    switch (preference) {
      case 'on':
        return t('monitor.softwareSquelchOn');
      case 'off':
        return t('monitor.softwareSquelchOff');
      case 'auto':
      default:
        return t('monitor.softwareSquelchAuto');
    }
  }, [t]);

  const handleSoftwareSquelchPreferenceChange = React.useCallback((preference: SoftwareSquelchPreference) => {
    setSoftwareSquelchPreference(preference);
    saveSoftwareSquelchPreference(preference);
  }, []);

  const selectedMonitorBufferProfile = audioMonitor.playbackBufferPreference.profile;
  const monitorCustomBufferMs = audioMonitor.playbackBufferPreference.profile === 'custom'
    ? audioMonitor.playbackBufferPreference.customTargetBufferMs
    : audioMonitor.resolvedPlaybackBufferPolicy.targetBufferMs;
  const isMonitorBufferControlDisabled = isSwitchingMonitorTransport;

  const handleMonitorBufferProfileChange = React.useCallback((profile: MonitorPlaybackBufferProfile) => {
    if (isMonitorBufferControlDisabled) {
      return;
    }
    if (profile === 'custom') {
      audioMonitor.setPlaybackBufferPreference({
        profile: 'custom',
        customTargetBufferMs: clampMonitorPlaybackBufferTarget(monitorCustomBufferMs),
      });
      return;
    }
    audioMonitor.setPlaybackBufferPreference({ profile: 'auto' });
  }, [audioMonitor, isMonitorBufferControlDisabled, monitorCustomBufferMs]);

  const handleMonitorCustomBufferChange = React.useCallback((value: string) => {
    if (isMonitorBufferControlDisabled) {
      return;
    }
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) {
      return;
    }
    audioMonitor.setPlaybackBufferPreference({
      profile: 'custom',
      customTargetBufferMs: clampMonitorPlaybackBufferTarget(parsed),
    });
  }, [audioMonitor, isMonitorBufferControlDisabled]);

  const handleMonitorCodecPreferenceChange = React.useCallback(async (preference: RealtimeAudioCodecPreference) => {
    setMonitorAudioCodecPreference(preference);
    saveRealtimeAudioCodecPreference(preference);
    voiceCaptureController?.setAudioCodecPreference(preference);
    if (!audioMonitor.isPlaying || isSwitchingMonitorTransport) {
      return;
    }
    setIsSwitchingMonitorTransport(true);
    try {
      audioMonitor.stop();
      await audioMonitor.startFromGesture({ audioCodecPreference: preference });
    } catch (error) {
      logger.error('Failed to switch monitor codec', error);
      presentRealtimeConnectivityFailure(error, {
        scope: 'radio',
        stage: 'connect',
      });
    } finally {
      setIsSwitchingMonitorTransport(false);
    }
  }, [audioMonitor, isSwitchingMonitorTransport, t, voiceCaptureController]);

  const handleVoiceCodecPreferenceChange = React.useCallback((preference: RealtimeAudioCodecPreference) => {
    voiceCaptureController?.setAudioCodecPreference(preference);
    setMonitorAudioCodecPreference(preference);
    saveRealtimeAudioCodecPreference(preference);
  }, [voiceCaptureController]);

  // 频率格式验证和转换
  const parseFrequencyInput = (input: string): { frequency: number; error: string } | null => {
    const trimmed = input.trim();
    if (!trimmed) {
      return { frequency: 0, error: t('frequency.inputRequired') };
    }

    // 尝试解析为数字
    const value = parseFloat(trimmed);
    if (isNaN(value) || value <= 0) {
      return { frequency: 0, error: t('frequency.invalidNumber') };
    }

    let frequencyHz: number;

    // 判断输入格式:包含小数点视为MHz,否则视为Hz
    if (trimmed.includes('.')) {
      // MHz 格式
      if (value < 1 || value > 1000) {
        return { frequency: 0, error: t('frequency.outOfRange') };
      }
      frequencyHz = Math.round(value * 1000000);
    } else {
      // Hz 格式
      if (value < 1000000 || value > 1000000000) {
        return { frequency: 0, error: t('frequency.outOfRange') };
      }
      frequencyHz = Math.round(value);
    }

    return { frequency: frequencyHz, error: '' };
  };

  // 格式化频率显示 (Hz -> MHz)
  const formatFrequencyDisplay = (frequencyHz: number): string => {
    return formatFrequencyMHz(frequencyHz);
  };

  const buildCurrentCustomFrequencyOption = React.useCallback((
    frequency: number,
    mode: string,
    band = '',
    radioMode?: string,
  ): FrequencyOption => ({
    key: CURRENT_CUSTOM_FREQUENCY_KEY,
    label: `${formatFrequencyDisplay(frequency)} MHz`,
    frequency,
    band,
    mode,
    radioMode,
  }), []);

  // 处理自定义频率确认
  const handleCustomFrequencyConfirm = async () => {
    if (!canWriteFrequency || !frequencyMode) return;

    const result = parseFrequencyInput(customFrequencyInput);
    if (!result || result.error) {
      setCustomFrequencyError(result?.error || t('frequency.invalidInput'));
      return;
    }

    const { frequency } = result;
    if (!canWriteTargetFrequency(frequency)) {
      setCustomFrequencyError(t('auth:errors.insufficient_permission'));
      return;
    }
    setIsSettingCustomFrequency(true);

    try {
      const response = await setRadioFrequencyWithIntent({
        frequency: frequency,
        mode: frequencyMode,
        expectedMode: frequencyMode,
        band: t('frequency.custom'),
        description: `${formatFrequencyDisplay(frequency)} MHz (${t('frequency.custom')})`
      });

      if (response.success) {
        // 关闭模态框
        setIsCustomFrequencyModalOpen(false);
        setCustomFrequencyInput('');
        setCustomFrequencyError('');
        resetOperatorsAfterOperatingStateChange();

        // 更新当前频率显示
        setCurrentFrequency(String(frequency));
        setCustomFrequencyOption(buildCurrentCustomFrequencyOption(
          frequency,
          frequencyMode,
          t('frequency.custom'),
        ));

        const successMessage = t('frequency.switched', { freq: formatFrequencyDisplay(frequency) });

        if (response.radioConnected) {
          logger.info(`Custom frequency set: ${formatFrequencyDisplay(frequency)} MHz`);
          addToast({
            title: t('frequency.switchSuccess'),
            description: successMessage,
            color: 'success',
            timeout: 3000
          });
        } else {
          addToast({
            title: t('frequency.recorded'),
            description: t('frequency.recordedDetail', { message: successMessage }),
            timeout: 4000
          });
        }
      } else {
        logger.error('Custom frequency set failed:', response.message);
        setCustomFrequencyError(response.message || t('frequency.setFailed'));
      }
    } catch (error) {
      logger.error('Failed to set custom frequency:', error);
      if (error instanceof ApiError) {
        setCustomFrequencyError(error.userMessage);
        showErrorToast({
          userMessage: error.userMessage,
          suggestions: error.suggestions,
          severity: error.severity,
          code: error.code
        });
      } else {
        setCustomFrequencyError(t('error.networkError'));
      }
    } finally {
      setIsSettingCustomFrequency(false);
    }
  };

  // 处理自定义频率输入变化
  const handleCustomFrequencyInputChange = (value: string) => {
    setCustomFrequencyInput(value);
    // 清除之前的错误
    if (customFrequencyError) {
      setCustomFrequencyError('');
    }
  };

  // 根据当前模式筛选频率
  const filteredFrequencies = React.useMemo(() => {
    let filtered = filterDigitalFrequencyOptions(
      availableFrequencies,
      frequencyMode,
      customFrequencyOption,
    );

    // CASL 条件过滤：如果有频率限制条件，只显示允许的预设
    if (!isAdmin && canSetFrequency) {
      filtered = filtered.filter(freq => {
        // 自定义频率选项始终保留（后端会做最终校验）
        if (freq.key === customFrequencyOption?.key) return true;
        return canExecuteRadioFrequency(ability, freq.frequency);
      });
    }

    return filtered;
  }, [availableFrequencies, frequencyMode, customFrequencyOption, isAdmin, canSetFrequency, ability]);

  const selectedFrequencyOption = React.useMemo(() => {
    const presetOption = filteredFrequencies.find(freq => freq.key === currentFrequency);
    if (presetOption) {
      return presetOption;
    }

    if (customFrequencyOption && String(customFrequencyOption.frequency) === currentFrequency) {
      return customFrequencyOption;
    }

    return null;
  }, [filteredFrequencies, currentFrequency, customFrequencyOption]);

  const selectedFrequencyKey = selectedFrequencyOption?.key ?? null;

  const frequencySelectLabel = selectedFrequencyOption?.label
    || (radioMode.currentMode ? `${radioMode.currentMode.name} ${t('control.frequency')}` : t('control.frequency'));
  const frequencyConfirmation = radioMode.operatingState?.confirmation;
  const frequencyConfirmationWarning = frequencyConfirmation === 'mismatch'
    ? t('frequency.confirmationMismatch')
    : frequencyConfirmation === 'pending' || frequencyConfirmation === 'offline'
      ? t('frequency.confirmationPending')
      : null;

  const modeOptions = React.useMemo(() => {
    const modes = (availableModes || []).filter(mode => mode && mode.name);

    const result = [...modes];
    if (!modes.some(mode => mode.name === 'VOICE')) {
      result.unshift({ name: 'VOICE' } as ModeDescriptor);
    }
    if (!modes.some(mode => mode.name === 'CW')) {
      result.unshift({ name: 'CW' } as ModeDescriptor);
    }
    // The select shows RTTY as selected in RTTY mode, so it must be an item
    // even before (or without) the server's mode list.
    if (!modes.some(mode => mode.name === 'RTTY')) {
      result.push({ name: 'RTTY' } as ModeDescriptor);
    }
    return result;
  }, [availableModes]);

  const modeSelectLabel = radioMode.engineMode === 'voice'
    ? getModeDisplayLabel('VOICE')
    : radioMode.engineMode === 'cw'
      ? getModeDisplayLabel('CW')
      : radioMode.engineMode === 'rtty'
        ? getModeDisplayLabel('RTTY')
        : (radioMode.currentMode?.name ? getModeDisplayLabel(radioMode.currentMode.name) : (modeError || t('mode.placeholder')));

  const { measureRef: frequencyMeasureRef, width: frequencySelectWidth } = useMeasuredSelectWidth(
    frequencySelectLabel,
    FREQUENCY_SELECT_MIN_WIDTH_PX,
    FREQUENCY_SELECT_MAX_WIDTH_PX,
  );

  const { measureRef: modeMeasureRef, width: modeSelectWidth } = useMeasuredSelectWidth(
    modeSelectLabel,
    MODE_SELECT_MIN_WIDTH_PX,
    MODE_SELECT_MAX_WIDTH_PX,
  );

  // 处理频率切换
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handleFrequencyChange = async (keys: any) => {
    if (!connection.state.isConnected) {
      return;
    }
    if (!canWriteFrequency) {
      return;
    }

    const selectedFrequencyKey = Array.from(keys)[0] as string;
    if (!selectedFrequencyKey) return;

    if (selectedFrequencyKey === EDIT_FREQUENCY_PRESETS_ACTION_KEY) {
      if (canManageFrequencyPresets) {
        window.dispatchEvent(new CustomEvent('openSettingsModal', {
          detail: {
            tab: 'frequency_presets',
            ...(frequencyMode ? { frequencyPresetMode: frequencyMode } : {}),
          },
        }));
      }
      return;
    }

    // 检查是否选择了自定义频率选项
    if (selectedFrequencyKey === CUSTOM_FREQUENCY_ACTION_KEY) {
      setIsCustomFrequencyModalOpen(true);
      setCustomFrequencyInput('');
      setCustomFrequencyError('');
      // 不改变当前选中的频率
      return;
    }

    if (selectedFrequencyKey === CURRENT_CUSTOM_FREQUENCY_KEY) {
      return;
    }

    const selectedFrequency = filteredFrequencies.find(freq => freq.key === selectedFrequencyKey);
    if (!selectedFrequency) {
      return;
    }

    // Multi-user SDR confirmation: if OpenWebRX has other users, confirm before switching
    if (openwebrxClientCountRef.current > 1) {
      setSdrConfirmPending({ frequency: selectedFrequencyKey, count: openwebrxClientCountRef.current });
      return;
    }

    await executeFrequencySwitch(selectedFrequencyKey, selectedFrequency);
  };

  const executeFrequencySwitch = async (selectedFrequencyKey: string, selectedFrequency: FrequencyOption) => {
    if (!frequencyMode || selectedFrequency.mode !== frequencyMode) return;
    if (!canWriteTargetFrequency(selectedFrequency.frequency)) return;

    try {
      // 设置频率和电台调制模式
      const params = {
        frequency: selectedFrequency.frequency,
        mode: selectedFrequency.mode,
        expectedMode: frequencyMode,
        radioMode: selectedFrequency.radioMode,
        band: selectedFrequency.band,
        description: selectedFrequency.label
      };

      const response = await setRadioFrequencyWithIntent(params);

      if (response.success) {
        setCurrentFrequency(selectedFrequencyKey);
        setCustomFrequencyOption(null);
        resetOperatorsAfterOperatingStateChange();

        const successMessage = selectedFrequency.radioMode
          ? t('frequency.switchedWithMode', { label: selectedFrequency.label, mode: selectedFrequency.radioMode })
          : t('frequency.switchedLabel', { label: selectedFrequency.label });

        if (response.radioConnected) {
          logger.info(`Frequency switched to: ${selectedFrequency.label}`);
          addToast({
            title: t('frequency.switchSuccess'),
            description: successMessage,
            color: 'success',
            timeout: 3000
          });
        } else {
          addToast({
            title: t('frequency.recorded'),
            description: t('frequency.recordedDetail', { message: successMessage }),
            timeout: 4000
          });
        }
      } else {
        logger.error('Frequency switch failed:', response.message);
        addToast({
          title: t('frequency.switchFailed'),
          description: response.message,
          timeout: 5000
        });
      }
    } catch (error) {
      logger.error('Frequency switch failed:', error);
      if (error instanceof ApiError) {
        showErrorToast({
          userMessage: error.userMessage,
          suggestions: error.suggestions,
          severity: error.severity,
          code: error.code
        });
      } else {
        addToast({
          title: t('frequency.switchFailed'),
          description: t('error.networkError'),
          timeout: 5000
        });
      }
    }
  };

  // Voice monitor mute: TX has priority, then software squelch gates output gain.
  // Software squelch only applies when the preference is effective for the current
  // radio mode (auto = FM-like modes only; SSB DCD is unreliable and would mute
  // monitor audio permanently).
  useEffect(() => {
    const localVoiceTxActive = voiceCaptureController?.isPTTActive ?? false;
    const voiceKeyerTxActive = voicePttLock?.locked && isVoiceKeyerLockHolder(voicePttLock.lockedBy);
    const isTransmitting = pttStatus.isTransmitting || localVoiceTxActive;
    const softwareSquelchEnabled = isSoftwareSquelchEffective(softwareSquelchPreference, radioMode.currentRadioMode);
    const shouldMute = radioMode.engineMode === 'voice'
      && !voiceKeyerTxActive
      && (isTransmitting || (softwareSquelchEnabled && squelchStatus.supported && squelchStatus.open === false));
    const targetDb = shouldMute ? -60 : gainToDb(monitorVolume);
    audioMonitor.setVolume(targetDb);
  }, [audioMonitor, pttStatus.isTransmitting, voiceCaptureController?.isPTTActive, voicePttLock?.locked, voicePttLock?.lockedBy, radioMode.engineMode, radioMode.currentRadioMode, monitorVolume, squelchStatus, softwareSquelchPreference]);

  // The provider owns the WebSocket subscription. Derive the custom option
  // from the canonical operating-state snapshot so layout remounts cannot
  // lose the current physical frequency.
  useEffect(() => {
    const snapshot = radioMode.operatingState;
    const frequency = resolveOperatingStateDisplayFrequency(snapshot, radioMode.currentRadioFrequency);
    if (frequency === null) {
      return;
    }

    const frequencyKey = String(frequency);
    if (!frequencyMode) return;
    const isPreset = availableFrequencies.some(item => item.key === frequencyKey && item.mode === frequencyMode);
    if (!isPreset) {
      setCustomFrequencyOption(buildCurrentCustomFrequencyOption(
        frequency,
        frequencyMode,
        snapshot?.band || '',
        snapshot?.radioMode,
      ));
      return;
    }

    setCustomFrequencyOption(null);
  }, [availableFrequencies, buildCurrentCustomFrequencyOption, frequencyMode, radioMode.currentRadioFrequency, radioMode.operatingState]);

  return (
    <>
    <RadioQuickControls active={!isControlPanelOpen} onOpenPanel={canOpenRadioControl ? openControlPanel : undefined} />
    <Card className="rounded-2xl w-full gap-0 overflow-visible border-none bg-surface-secondary p-0 shadow-none dark:bg-surface">
      <Card.Content className="relative flex flex-col gap-0 overflow-visible px-4 py-2 pt-3 cursor-default select-none">
      <span ref={frequencyMeasureRef} aria-hidden="true" className={SELECT_TEXT_MEASURE_CLASS}>
        {frequencySelectLabel}
      </span>
      <span ref={modeMeasureRef} aria-hidden="true" className={SELECT_TEXT_MEASURE_CLASS}>
        {modeSelectLabel}
      </span>
      {/* 顶部标题栏 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <RadioStatus
            connection={connection.state}
            radioConnection={{
              ...radioConnection,
              isDecoding: radioMode.isDecoding,
            }}
            profileName={activeProfile?.name}
            onPress={radioConnection.radioConnected ? openControlPanel : (isAdmin ? onOpenRadioSettings : undefined)}
            canConfigure={isAdmin}
            canOperate={isOperator}
            canRetryAudio={canStartStopEngine}
          />
          <div className="flex items-center gap-0">
            {canOpenRadioControl && (
              <ToolbarIconTooltip label={t('control.openRadioControl')}>
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  className="text-muted/75 min-w-unit-6 min-w-6 w-6 h-6"
                  aria-label={t('control.openRadioControl')}
                  onPress={openControlPanel}
                >
                  <FontAwesomeIcon icon={faSlidersH} className="text-xs" />
                </Button>
              </ToolbarIconTooltip>
            )}
            {isAdmin && (
              <ToolbarIconTooltip label={t('control.radioSettings')}>
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  className="text-muted/75 min-w-unit-6 min-w-6 w-6 h-6"
                  aria-label={t('control.radioSettings')}
                  onPress={onOpenRadioSettings}
                >
                  <FontAwesomeIcon icon={faCog} className="text-xs" />
                </Button>
              </ToolbarIconTooltip>
            )}
            {isOperator && (
              <ToolbarIconTooltip label={t('control.txVolumeGain')}>
                <Popover>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    className="text-muted/75 min-w-unit-6 min-w-6 w-6 h-6"
                    aria-label={t('control.txVolumeGain')}
                  >
                    <FontAwesomeIcon icon={faVolumeUp} className="text-xs" />
                  </Button>
                  <Popover.Content placement="bottom">
                    <Popover.Dialog aria-label={t('control.txVolumeGain')} className="w-auto min-w-0 px-3 py-2 pt-3">
                    <TxVolumeGainControl
                      orientation="vertical"
                      sliderClassName="w-10"
                      sliderStyle={{ height: '120px' }}
                      ariaLabel={t('control.volumeControl')}
                    />
                    </Popover.Dialog>
                  </Popover.Content>
                </Popover>
              </ToolbarIconTooltip>
            )}
            {monitorActivationCta.shouldShowActivationCta ? (
              <Tooltip delay={0} isDisabled={!isAudioMonitorDisabledForIf}>
                <Tooltip.Trigger<'span'>
                  render={(props) => <span {...props} />}
                  role="presentation"
                  className="inline-flex"
                >
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-6 min-w-0 px-2 text-xs font-medium"
                    onPress={toggleMonitoring}
                    isDisabled={!connection.state.isConnected || isAudioMonitorDisabledForIf}
                    aria-label={t('monitor.activateAudioMonitor')}
                  >
                    <FontAwesomeIcon icon={faHeadphones} className="text-xs" />
                    {t('monitor.activateAudioMonitor')}
                  </Button>
                </Tooltip.Trigger>
                <Tooltip.Content>{t('monitor.disabledForIfInput')}</Tooltip.Content>
              </Tooltip>
            ) : (
              <ToolbarIconTooltip label={isAudioMonitorDisabledForIf ? t('monitor.disabledForIfInput') : t('monitor.audioMonitor')}>
                <Popover>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    className={`min-w-unit-6 min-w-6 w-6 h-6 ${audioMonitor.isPlaying ? 'text-success' : 'text-muted/75'}`}
                    aria-label={t('monitor.audioMonitor')}
                    isDisabled={isAudioMonitorDisabledForIf}
                  >
                    <FontAwesomeIcon icon={faHeadphones} className="text-xs" />
                  </Button>
                  <Popover.Content placement="bottom">
                    <Popover.Dialog aria-label={t('monitor.audioMonitor')} className="w-auto min-w-52 max-w-[calc(100vw-2rem)] px-3 py-3">
                    <div className="w-max max-w-[min(20rem,calc(100vw-4rem))] space-y-3">
                      <div className="font-medium text-sm text-foreground">
                        {t('monitor.audioMonitor')}
                      </div>

                      {/* 监听音量滑块 */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted">{t('monitor.monitorVolume')}</span>
                          <span className="font-mono text-muted/75">
                            {formatDbDisplay(gainToDb(monitorVolume))}
                          </span>
                        </div>
                        <Slider
                          className="w-48 max-w-full"
                          minValue={-60}
                          maxValue={20}
                          step={0.1}
                          value={[gainToDb(monitorVolume)]}
                          onChange={handleMonitorVolumeChange}
                          onWheel={handleMonitorVolumeWheel}
                          aria-label={t('monitor.monitorVolume')}
                        >
                          <Slider.Track>
                            <Slider.Fill />
                            <Slider.Thumb />
                          </Slider.Track>
                        </Slider>
                      </div>

                      {/* 状态指示器 */}
                      {audioMonitor.isPlaying && (
                        <div className="space-y-2 pt-2 border-t border-separator text-xs">
                          {audioMonitor.stats && (
                            <>
                              <div className="grid grid-cols-[auto_auto] gap-x-5 gap-y-1">
                                <span className="text-muted">{t('monitor.latency')}</span>
                                <span
                                  className={`font-mono text-right whitespace-nowrap ${
                                    audioMonitor.stats.endToEndLatencyMs == null ? 'text-muted/75' :
                                    audioMonitor.stats.endToEndLatencyMs < 150 ? 'text-success' :
                                    audioMonitor.stats.endToEndLatencyMs <= 300 ? 'text-warning' :
                                    'text-danger'
                                  }`}
                                  title={
                                    audioMonitor.stats.endToEndLatencyMs == null
                                      ? undefined
                                      : `${t('monitor.sourceToSend')}: ${audioMonitor.stats.sourceToSendMs?.toFixed(0) ?? '-'}ms · ${t('monitor.transport')}: ${audioMonitor.stats.transportMs?.toFixed(0) ?? audioMonitor.stats.networkAgeMs?.toFixed(0) ?? '-'}ms · ${t('monitor.enqueue')}: ${audioMonitor.stats.mainToWorkletMs?.toFixed(0) ?? '-'}ms · ${t('monitor.buffer')}: ${audioMonitor.stats.playbackQueueMs.toFixed(0)}ms · ${t('monitor.output')}: ${audioMonitor.stats.outputDeviceLatencyMs.toFixed(0)}ms · RTT: ${audioMonitor.stats.clockRttMs?.toFixed(0) ?? '-'}ms`
                                  }
                                >
                                  {audioMonitor.stats.endToEndLatencyMs == null
                                    ? t('monitor.estimating')
                                    : `${audioMonitor.stats.endToEndLatencyMs.toFixed(0)}ms`}
                                </span>

                                <span className="text-muted">{t('monitor.buffer')}</span>
                                <span className="font-mono text-muted/75 text-right whitespace-nowrap">
                                  {audioMonitor.stats.playbackQueueMs.toFixed(0)}
                                  /
                                  {audioMonitor.stats.receiver?.targetBufferMs?.toFixed(0) ?? '-'}ms
                                </span>

                                <span className="text-muted">{t('monitor.audioPath')}</span>
                                <span className="font-mono text-muted/75 text-right whitespace-nowrap">
                                  {audioMonitor.stats.receiver?.codec === 'opus' ? 'Opus' : 'PCM'}
                                  {' · '}
                                  {getMonitorTransportLabel(audioMonitor.transportKind)}
                                </span>

                                <span className="text-muted">{t('monitor.bitrate')}</span>
                                <span className="font-mono text-muted/75 text-right whitespace-nowrap">
                                  {formatBitrateMetric(audioMonitor.stats.receiver?.bitrateKbps)}
                                </span>
                              </div>

                              <div className="grid grid-cols-[auto_auto] gap-x-5 gap-y-1 border-t border-separator pt-1 text-[11px]">
                                <span className="text-muted">{t('monitor.playbackBackend')}</span>
                                <span className="inline-flex items-center justify-end gap-1 font-mono text-muted/75 text-right whitespace-nowrap">
                                  {getMonitorPlaybackBackendLabel(audioMonitor.stats.playbackBackendType)}
                                  {audioMonitor.stats.playbackBackendType === 'script-processor' && (
                                    <Tooltip delay={0}>
                                      <Tooltip.Trigger<'span'>
                                        render={(props) => <span {...props} />}
                                        role="img"
                                        className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center text-warning"
                                        aria-label={t('monitor.scriptProcessorBackendHelp')}
                                      >
                                        <FontAwesomeIcon icon={faCircleInfo} className="text-[11px]" />
                                      </Tooltip.Trigger>
                                      <Tooltip.Content className="max-w-56 whitespace-normal text-xs leading-snug" placement="top">{t('monitor.scriptProcessorBackendHelp')}</Tooltip.Content>
                                    </Tooltip>
                                  )}
                                </span>

                                <span className="text-muted">{t('monitor.underruns')}</span>
                                <span
                                  className={`font-mono text-right whitespace-nowrap ${(audioMonitor.stats.receiver?.underrunCount ?? 0) > 0 ? 'text-warning' : 'text-muted/75'}`}
                                  title={t('monitor.underrunsHelp')}
                                >
                                  {formatIntegerMetric(audioMonitor.stats.receiver?.underrunCount)}
                                </span>

                                <span className="text-muted">{t('monitor.jitter')}</span>
                                <span
                                  className="font-mono text-muted/75 text-right whitespace-nowrap"
                                  title={t('monitor.jitterHelp')}
                                >
                                  {formatLatencyMetric(audioMonitor.stats.receiver?.jitterP95Ms)}
                                  {' / '}
                                  {formatLatencyMetric(audioMonitor.stats.receiver?.jitterEwmaMs)}
                                </span>

                                <span className="text-muted">{t('monitor.enqueue')}</span>
                                <span
                                  className="font-mono text-muted/75 text-right whitespace-nowrap"
                                  title={t('monitor.enqueueHelp')}
                                >
                                  {formatLatencyMetric(audioMonitor.stats.mainToWorkletMs)}
                                </span>
                              </div>

                              <div className="space-y-1 pt-1 border-t border-separator">
                                <div className="inline-flex items-center gap-1 text-muted">
                                  {t('monitor.codecPreference')}
                                  <Tooltip delay={0}>
                                    <Tooltip.Trigger<'span'>
                                      render={(props) => <span {...props} />}
                                      role="img"
                                      className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center text-muted/75"
                                      aria-label={t('monitor.codecPreferenceHelp')}
                                    >
                                      <FontAwesomeIcon icon={faCircleInfo} className="text-[11px]" />
                                    </Tooltip.Trigger>
                                    <Tooltip.Content className="max-w-56 whitespace-normal text-xs leading-snug" placement="top">{t('monitor.codecPreferenceHelp')}</Tooltip.Content>
                                  </Tooltip>
                                </div>
                                <Tabs
                                  selectedKey={monitorAudioCodecPreference}
                                  onSelectionChange={(key) => {
                                    void handleMonitorCodecPreferenceChange(key as RealtimeAudioCodecPreference);
                                  }}
                                  isDisabled={isSwitchingMonitorTransport}
                                  className="w-full"
                                >
                                  <Tabs.ListContainer className="w-full">
                                    <Tabs.List aria-label={t('monitor.codecPreference')} className="w-full gap-1 p-0.5">
                                      {REALTIME_AUDIO_CODEC_PREFERENCES.map((preference) => (
                                        <Tabs.Tab key={preference} id={preference} className="h-6 flex-1 px-1 text-[11px]">
                                          {getAudioCodecPreferenceLabel(preference)}
                                          <Tabs.Indicator />
                                        </Tabs.Tab>
                                      ))}
                                    </Tabs.List>
                                  </Tabs.ListContainer>
                                </Tabs>
                                {audioMonitor.stats.receiver?.codecFallbackReason
                                  && audioMonitor.stats.receiver.codecFallbackReason !== 'client-forced-pcm' && (
                                  <div className="text-[11px] text-warning text-center">
                                    {t('monitor.codecFallbackPcm')}
                                  </div>
                                )}
                              </div>

                              <div className="space-y-1 pt-1 border-t border-separator">
                                <div className="flex items-center justify-between gap-2 text-muted">
                                  <span className="inline-flex items-center gap-1">
                                    {t('monitor.bufferPolicy')}
                                    <Tooltip delay={0}>
                                      <Tooltip.Trigger<'span'>
                                        render={(props) => <span {...props} />}
                                        role="img"
                                        className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center text-muted/75"
                                        aria-label={t('monitor.bufferPolicyHelp')}
                                      >
                                        <FontAwesomeIcon icon={faCircleInfo} className="text-[11px]" />
                                      </Tooltip.Trigger>
                                      <Tooltip.Content className="max-w-52 whitespace-normal text-xs leading-snug" placement="top">{t('monitor.bufferPolicyHelp')}</Tooltip.Content>
                                    </Tooltip>
                                  </span>
                                </div>
                                <Tabs
                                  selectedKey={selectedMonitorBufferProfile}
                                  onSelectionChange={(key) => handleMonitorBufferProfileChange(key as MonitorPlaybackBufferProfile)}
                                  isDisabled={isMonitorBufferControlDisabled}
                                  className="w-full"
                                >
                                  <Tabs.ListContainer className="w-full">
                                    <Tabs.List aria-label={t('monitor.bufferPolicy')} className="w-full gap-1 p-0.5">
                                      {MONITOR_PLAYBACK_BUFFER_PROFILES.map((profile) => (
                                        <Tabs.Tab key={profile} id={profile} className="h-6 flex-1 px-1 text-[11px]">
                                          {getMonitorPlaybackBufferProfileLabel(profile)}
                                          <Tabs.Indicator />
                                        </Tabs.Tab>
                                      ))}
                                    </Tabs.List>
                                  </Tabs.ListContainer>
                                </Tabs>
                                {selectedMonitorBufferProfile === 'custom' && (
                                  <TextField
                                    type="number"
                                    value={String(monitorCustomBufferMs)}
                                    onChange={handleMonitorCustomBufferChange}
                                    isDisabled={isMonitorBufferControlDisabled}
                                    className="flex flex-row items-center justify-between gap-2 pt-1"
                                  >
                                    <Label className="shrink-0 text-[11px] font-normal text-muted">{t('monitor.customBufferTarget')}</Label>
                                    <InputGroup variant="secondary" className="h-7 min-h-7 w-24">
                                      <InputGroup.Input
                                        min={MONITOR_PLAYBACK_BUFFER_CUSTOM_MIN_MS}
                                        max={MONITOR_PLAYBACK_BUFFER_CUSTOM_MAX_MS}
                                        step={MONITOR_PLAYBACK_BUFFER_CUSTOM_STEP_MS}
                                        className="min-w-0 text-right font-mono text-xs"
                                      />
                                      <InputGroup.Suffix className="text-[11px] text-muted/75">ms</InputGroup.Suffix>
                                    </InputGroup>
                                  </TextField>
                                )}
                              </div>

                              {radioMode.engineMode === 'voice' && (
                                <div className="space-y-1 pt-1 border-t border-separator">
                                  <div className="inline-flex items-center gap-1 text-muted">
                                    {t('monitor.softwareSquelch')}
                                    <Tooltip delay={0}>
                                      <Tooltip.Trigger<'span'>
                                        render={(props) => <span {...props} />}
                                        role="img"
                                        className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center text-muted/75"
                                        aria-label={t('monitor.softwareSquelchHelp')}
                                      >
                                        <FontAwesomeIcon icon={faCircleInfo} className="text-[11px]" />
                                      </Tooltip.Trigger>
                                      <Tooltip.Content className="max-w-56 whitespace-normal text-xs leading-snug" placement="top">{t('monitor.softwareSquelchHelp')}</Tooltip.Content>
                                    </Tooltip>
                                  </div>
                                  <Tabs
                                    selectedKey={softwareSquelchPreference}
                                    onSelectionChange={(key) => handleSoftwareSquelchPreferenceChange(key as SoftwareSquelchPreference)}
                                    isDisabled={!squelchStatus.supported}
                                    className="w-full"
                                  >
                                    <Tabs.ListContainer className="w-full">
                                      <Tabs.List aria-label={t('monitor.softwareSquelch')} className="w-full gap-1 p-0.5">
                                        {SOFTWARE_SQUELCH_PREFERENCES.map((preference) => (
                                          <Tabs.Tab key={preference} id={preference} className="h-6 flex-1 px-1 text-[11px]">
                                            {getSoftwareSquelchPreferenceLabel(preference)}
                                            <Tabs.Indicator />
                                          </Tabs.Tab>
                                        ))}
                                      </Tabs.List>
                                    </Tabs.ListContainer>
                                  </Tabs>
                                  {!squelchStatus.supported && (
                                    <div className="text-[11px] text-warning text-center">
                                      {t('monitor.softwareSquelchUnsupported')}
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          )}

                          <Button
                            size="sm"
                            className="w-full h-7"
                            onPress={handleSwitchMonitorTransport}
                            isPending={isSwitchingMonitorTransport}
                            isDisabled={isAudioMonitorDisabledForIf || !audioMonitor.transportKind || audioMonitor.transportKind === 'android-native' || isSwitchingMonitorTransport}
                          >
                            {isSwitchingMonitorTransport && <Spinner size="sm" color="current" />}
                            {audioMonitor.transportKind === 'android-native'
                              ? t('monitor.androidNativeAudioShort')
                              : audioMonitor.transportKind === 'ws-compat'
                              ? t('monitor.switchToWebrtc')
                              : t('monitor.switchToWsPcm')}
                          </Button>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-6 pt-2 border-t border-separator text-xs">
                        <span className="text-muted">{t('monitor.monitorSwitch')}</span>
                        <Switch
                          isSelected={audioMonitor.isPlaying}
                          onChange={() => { void toggleMonitoring(); }}
                          isDisabled={isAudioMonitorDisabledForIf}
                          aria-label={t('monitor.monitorSwitch')}
                        >
                          <Switch.Content>
                            <Switch.Control>
                              <Switch.Thumb />
                            </Switch.Control>
                          </Switch.Content>
                        </Switch>
                      </div>
                    </div>
                    </Popover.Dialog>
                  </Popover.Content>
                </Popover>
              </ToolbarIconTooltip>
            )}
            {radioMode.engineMode === 'voice' && isOperator && voiceCaptureController && (
              <ToolbarIconTooltip label={t('voiceTx.audioUplink')}>
                <Popover
                  isOpen={isVoiceTxPopoverOpen}
                  onOpenChange={setIsVoiceTxPopoverOpen}
                >
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    className={`min-w-unit-6 min-w-6 w-6 h-6 ${
                      voiceCaptureController.isPTTActive
                        ? 'text-danger'
                        : currentVoiceTransport
                        ? 'text-success'
                        : 'text-muted/75'
                    }`}
                    aria-label={t('voiceTx.audioUplink')}
                  >
                    <FontAwesomeIcon icon={faMicrophone} className="text-xs" />
                  </Button>
                  <Popover.Content placement="bottom">
                    <Popover.Dialog aria-label={t('voiceTx.audioUplink')} className="w-auto min-w-0 max-w-[calc(100vw-2rem)] px-3 py-3">
                    <div className="w-max max-w-[min(16rem,calc(100vw-4rem))] space-y-3 text-xs">
                      <div className="font-medium text-sm text-foreground">
                        {t('voiceTx.audioUplink')}
                      </div>

                      <div className="space-y-1.5 border-b border-separator pb-2">
                        <div className="font-medium text-foreground">{t('voiceTx.microphone')}</div>
                        <Select
                          value={voiceInputDeviceId ?? 'default'}
                          onOpenChange={(open) => { if (open) void refreshVoiceInputDevices(); }}
                          onChange={(key) => {
                            const next = String(key ?? 'default');
                            const id = next === 'default' ? null : next;
                            setVoiceInputDeviceId(id);
                            saveVoiceInputDeviceId(id);
                            if (voiceCaptureController.isPTTActive) addToast({ title: t('voiceTx.microphoneNextTransmission'), color: 'warning', timeout: 3000 });
                          }}
                          isDisabled={voiceCaptureController.isPTTActive || isLoadingVoiceInputDevices || Boolean(voiceInputDeviceError)}
                          aria-label={t('voiceTx.microphone')}
                          className="min-w-56"
                        >
                          <Select.Trigger className="h-8 min-h-8 text-xs">
                            <Select.Value />
                            <Select.Indicator />
                          </Select.Trigger>
                          <Select.Popover>
                            <ListBox>
                              <ListBox.Item id="default" textValue={t('voiceTx.systemDefaultMicrophone')}>
                                {t('voiceTx.systemDefaultMicrophone')}
                                <ListBox.ItemIndicator />
                              </ListBox.Item>
                              {voiceInputDevices.map((device) => (
                                <ListBox.Item
                                  key={device.deviceId}
                                  id={device.deviceId}
                                  textValue={device.label || t('voiceTx.microphoneUnnamed')}
                                >
                                  {device.label || t('voiceTx.microphoneUnnamed')}
                                  <ListBox.ItemIndicator />
                                </ListBox.Item>
                              ))}
                            </ListBox>
                          </Select.Popover>
                        </Select>
                        {voiceInputDeviceError && (
                          <div className="text-[11px] text-danger">
                            {voiceInputDeviceError}{' '}
                            <button type="button" className="underline" onClick={() => void refreshVoiceInputDevices()}>
                              {t('voiceTx.retryMicrophonePermission')}
                            </button>
                          </div>
                        )}
                        {voiceCaptureController.isPTTActive && <div className="text-[11px] text-warning">{t('voiceTx.microphoneDisabledDuringTx')}</div>}
                      </div>

                      <div className="grid grid-cols-[auto_auto] gap-x-5 gap-y-1">
                        <span className="text-muted">{t('voiceTx.status')}</span>
                        <span className="font-mono text-muted/75 text-right whitespace-nowrap">
                          {voiceTxStatusLabel}
                        </span>

                        <span className="text-muted">{t('voiceTx.audioPath')}</span>
                        <span className="font-mono text-muted/75 text-right whitespace-nowrap">
                          {voiceTxAudioPathSummary}
                        </span>

                        <span className="text-muted">{t('voiceTx.bitrate')}</span>
                        <span className="font-mono text-muted/75 text-right whitespace-nowrap">
                          {formatBitrateMetric(voiceTxBitrateKbps)}
                        </span>

                        <span className="text-muted">{t('voiceTx.endToEndLatency')}</span>
                        <span className={`font-mono text-right whitespace-nowrap ${voiceTxLatencyClassName}`}>
                          {voiceTxDiagnostics?.display.endToEndLatencyMs != null
                            ? formatLatencyMetric(voiceTxDiagnostics.display.endToEndLatencyMs)
                            : t('voiceTx.endToEndLatencyUnavailable')}
                        </span>

                        <span className="text-muted">{t('voiceTx.stability')}</span>
                        <span className={`font-mono text-right whitespace-nowrap ${
                          isVoiceTxCustomBufferMode && voiceTxDiagnostics?.display.underrunIncreasingTrend
                            ? 'text-danger'
                            : 'text-muted/75'
                        }`}>
                          {voiceTxStabilityLabel}
                        </span>
                      </div>

                      <div className="space-y-1.5 border-t border-separator pt-2">
                        <div className="flex justify-between items-center gap-4">
                          <span className="inline-flex items-center gap-1 text-muted">
                            {t('voiceTx.bufferPolicy')}
                            <Tooltip delay={0}>
                              <Tooltip.Trigger<'span'>
                                render={(props) => <span {...props} />}
                                role="img"
                                className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center text-muted/75"
                                aria-label={t('voiceTx.bufferPolicyHelp')}
                              >
                                <FontAwesomeIcon icon={faCircleInfo} className="text-[11px]" />
                              </Tooltip.Trigger>
                              <Tooltip.Content className="max-w-52 whitespace-normal text-xs leading-snug" placement="top">{t('voiceTx.bufferPolicyHelp')}</Tooltip.Content>
                            </Tooltip>
                          </span>
                          <span className="font-mono text-muted/75 text-right whitespace-nowrap">
                            {voiceTxBufferPolicySummary}
                          </span>
                        </div>
                        <Tabs
                          selectedKey={selectedVoiceTxBufferProfile}
                          onSelectionChange={(key) => handleVoiceTxBufferProfileChange(key as VoiceTxBufferProfile)}
                          isDisabled={isVoiceTxBufferControlDisabled}
                          className="w-full"
                        >
                          <Tabs.ListContainer className="w-full">
                            <Tabs.List aria-label={t('voiceTx.bufferPolicy')} className="w-full gap-1 p-0.5">
                              {VOICE_TX_BUFFER_PROFILES.map((profile) => (
                                <Tabs.Tab key={profile} id={profile} className="h-6 flex-1 px-1 text-[11px]">
                                  {getVoiceTxBufferProfileLabel(profile)}
                                  <Tabs.Indicator />
                                </Tabs.Tab>
                              ))}
                            </Tabs.List>
                          </Tabs.ListContainer>
                        </Tabs>
                        {selectedVoiceTxBufferProfile === 'custom' && (
                          <TextField
                            type="number"
                            value={String(voiceTxCustomBufferMs)}
                            onChange={handleVoiceTxCustomBufferChange}
                            isDisabled={isVoiceTxBufferControlDisabled}
                            className="flex flex-row items-center justify-between gap-2 pt-1"
                          >
                            <Label className="shrink-0 text-[11px] font-normal text-muted">{t('voiceTx.customBufferTarget')}</Label>
                            <InputGroup variant="secondary" className="h-7 min-h-7 w-24">
                              <InputGroup.Input
                                min={40}
                                max={500}
                                step={10}
                                className="min-w-0 text-right font-mono text-xs"
                              />
                              <InputGroup.Suffix className="text-[11px] text-muted/75">ms</InputGroup.Suffix>
                            </InputGroup>
                          </TextField>
                        )}
                        {voiceCaptureController.isPTTActive && (
                          <div className="text-[11px] text-warning text-center">
                            {t('voiceTx.bufferPolicyDisabledDuringTx')}
                          </div>
                        )}
                        {isVoiceTxCustomBufferMode && voiceTxDiagnostics?.display.underrunIncreasingTrend && (
                          <div className="w-full min-w-0 max-w-full rounded-md bg-danger/10 px-2 py-1 text-[11px] leading-snug text-danger whitespace-normal break-words">
                            {t('voiceTx.underrunTrendWarning')}
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5 border-t border-separator pt-2">
                        <div className="inline-flex items-center gap-1 text-muted">
                          {t('monitor.codecPreference')}
                          <Tooltip delay={0}>
                            <Tooltip.Trigger<'span'>
                              render={(props) => <span {...props} />}
                              role="img"
                              className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center text-muted/75"
                              aria-label={t('monitor.codecPreferenceHelp')}
                            >
                              <FontAwesomeIcon icon={faCircleInfo} className="text-[11px]" />
                            </Tooltip.Trigger>
                            <Tooltip.Content className="max-w-56 whitespace-normal text-xs leading-snug" placement="top">{t('monitor.codecPreferenceHelp')}</Tooltip.Content>
                          </Tooltip>
                        </div>
                        <Tabs
                          selectedKey={voiceCaptureController.audioCodecPreference}
                          onSelectionChange={(key) => handleVoiceCodecPreferenceChange(key as RealtimeAudioCodecPreference)}
                          isDisabled={voiceCaptureController.isPTTActive || voiceCaptureController.captureState === 'starting'}
                          className="w-full"
                        >
                          <Tabs.ListContainer className="w-full">
                            <Tabs.List aria-label={t('monitor.codecPreference')} className="w-full gap-1 p-0.5">
                              {REALTIME_AUDIO_CODEC_PREFERENCES.map((preference) => (
                                <Tabs.Tab key={preference} id={preference} className="h-6 flex-1 px-1 text-[11px]">
                                  {getAudioCodecPreferenceLabel(preference)}
                                  <Tabs.Indicator />
                                </Tabs.Tab>
                              ))}
                            </Tabs.List>
                          </Tabs.ListContainer>
                        </Tabs>
                        {voiceCaptureController.activeAudioCodecPolicy?.fallbackReason
                          && voiceCaptureController.activeAudioCodecPolicy.fallbackReason !== 'client-forced-pcm' && (
                          <div className="text-[11px] text-warning text-center">
                            {t('monitor.codecFallbackPcm')}
                          </div>
                        )}
                      </div>

                      {(voiceTxDiagnostics?.serverOutput.writeFailures ?? 0) > 0 && (
                        <div className="flex justify-between items-center gap-3 text-[11px] text-warning">
                            <span>{t('voiceTx.writeFailures')}</span>
                            <span className="font-mono">
                              {formatIntegerMetric(voiceTxDiagnostics?.serverOutput.writeFailures ?? 0)}
                            </span>
                          </div>
                      )}

                      {isAndroidNativeVoiceTransport && androidOperatorAudio && (
                        <div className="space-y-1.5 border-t border-separator pt-2">
                          <div className="flex items-center justify-between gap-4 text-xs">
                            <span className="text-muted">{t('voiceTx.androidMicGain')}</span>
                            <span className="font-mono text-muted/75">
                              {formatDbDisplay(androidMicGainDraftDb)}
                            </span>
                          </div>
                          <Slider
                            className="w-48 max-w-full"
                            minValue={androidOperatorAudio.micGainMinDb}
                            maxValue={androidOperatorAudio.micGainMaxDb}
                            step={1}
                            value={[androidMicGainDraftDb]}
                            onChange={handleAndroidMicGainChange}
                            onChangeEnd={handleAndroidMicGainCommit}
                            isDisabled={isSettingAndroidMicGain}
                            aria-label={t('voiceTx.androidMicGain')}
                          >
                            <Slider.Track>
                              <Slider.Fill />
                              <Slider.Thumb />
                            </Slider.Track>
                          </Slider>
                          <div className="text-[11px] leading-snug text-muted/75">
                            {t('voiceTx.androidMicGainHint')}
                          </div>
                        </div>
                      )}

                      <Button
                        size="sm"
                        className="w-full h-7"
                        onPress={handleSwitchVoiceTransport}
                        isPending={isSwitchingVoiceTransport}
                        isDisabled={effectiveVoiceTransport === 'android-native' || isSwitchingVoiceTransport || voiceCaptureController.isPTTActive || voiceCaptureController.captureState === 'starting'}
                      >
                        {isSwitchingVoiceTransport && <Spinner size="sm" color="current" />}
                        {effectiveVoiceTransport === 'android-native'
                          ? t('voiceTx.androidNativeAudioShort')
                          : effectiveVoiceTransport === 'ws-compat'
                          ? t('monitor.switchToWebrtc')
                          : t('monitor.switchToWsPcm')}
                      </Button>

                      {voiceCaptureController.isPTTActive && (
                        <div className="text-[11px] text-warning text-center">
                          {t('voiceTx.switchDisabledDuringTx')}
                        </div>
                      )}
                    </div>
                    </Popover.Dialog>
                  </Popover.Content>
                </Popover>
              </ToolbarIconTooltip>
            )}
            <RadioControlPluginToolbar />
            {/* 天调控制：已连接且具备电台控制权限时统一露出内置/外接天调入口 */}
            {showAntennaTuneEntry && (
              <ToolbarIconTooltip label={t('tuner.control')}>
                <Popover>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    className={`min-w-unit-6 min-w-6 w-6 h-6 ${
                      tuneToneActive
                        ? 'text-danger animate-pulse'
                        : tunerIsTuning
                        ? 'text-warning animate-pulse'
                        : tunerEnabled
                        ? 'text-success'
                        : 'text-muted/75'
                    }`}
                    aria-label={t('tuner.control')}
                  >
                    <FontAwesomeIcon icon={faTowerBroadcast} className="text-xs" />
                  </Button>
                  <Popover.Content placement="bottom">
                    <Popover.Dialog aria-label={t('tuner.control')} className="max-w-[calc(100vw-2rem)]">
                    <TunerCapabilitySurface />
                    </Popover.Dialog>
                  </Popover.Content>
                </Popover>
              </ToolbarIconTooltip>
            )}
            {/* 虚拟频差快捷开关：仅在 FT8/FT4 数字模式下露出 */}
            {showFakeFrequencyEntry && (
              <ToolbarIconTooltip label={fakeFrequencyState.tooltipLabel}>
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  className={`min-w-unit-6 min-w-6 w-6 h-6 ${fakeFrequencyState.buttonClass}`}
                  aria-label={t('fakeFrequency.toggle')}
                  onPress={async () => {
                    const next = !fakeFrequencyState.enabled;
                    try {
                      await api.setFakeFrequency(next);
                    } catch (error) {
                      addToast({ title: t('fakeFrequency.toggleFailed'), color: 'danger', timeout: 3000 });
                    }
                  }}
                >
                  <FontAwesomeIcon icon={faRightLeft} className="text-xs" />
                </Button>
              </ToolbarIconTooltip>
            )}
          </div>
        </div>
      </div>

      {/* 电台错误内联提示；发射故障卡片显示时由卡片代替 */}
      {connection.state.isConnected && latestError && !txFaultShown && [
        RadioConnectionStatus.DISCONNECTED,
        RadioConnectionStatus.CONNECTION_LOST,
        RadioConnectionStatus.RECONNECTING,
      ].includes(radioConnection.radioConnectionStatus) && (
        <Alert status="danger" className="mt-1.5 -mx-1 min-h-0 items-center gap-2 px-2 py-1">
          <Alert.Indicator className="size-5 [&_svg]:size-3" />
          <Alert.Content className="min-h-0">
            <Alert.Description className="text-xs">
              {localizeRadioErrorMessage(latestError, i18n)}
            </Alert.Description>
          </Alert.Content>
          <Button
            size="sm"
            variant="ghost"
            className="h-5 px-2 text-xs min-w-0 shrink-0 text-danger"
            onPress={() => setIsErrorHistoryOpen(true)}
          >
            {t('error.details')}
          </Button>
        </Alert>
      )}
      <RadioErrorHistoryModal
        isOpen={isErrorHistoryOpen}
        onClose={() => setIsErrorHistoryOpen(false)}
      />
      <RadioControlPanel
        isOpen={isControlPanelOpen && canOpenRadioControl}
        onClose={() => setIsControlPanelOpen(false)}
      />

      {/* 主控制区域：放不下时先收起开关的文字，保住频率 */}
      <div className="@container flex items-center">
        {/* 左侧选择器 */}
        <div className="flex gap-1 flex-1 min-w-0 -ml-3">
          {canSetFrequency ? (
            <Select
              className="min-w-0"
              style={{ width: frequencySelectWidth, maxWidth: '100%' }}
              placeholder={radioMode.currentMode ? `${radioMode.currentMode.name} ${t('control.frequency')}` : t('control.frequency')}
              value={selectedFrequencyKey || null}
              aria-label={t('control.selectFrequency')}
              isDisabled={!connection.state.isConnected || isLoadingFrequencies || !canWriteFrequency || !frequencyMode}
              onChange={(key) => {
                if (key != null) void handleFrequencyChange(new Set([key]));
              }}
            >
              <Select.Trigger className={MAIN_SELECT_TRIGGER_CLASS}>
                <Select.Value className="font-bold text-lg">
                  {selectedFrequencyOption ? <span className="font-bold text-lg">{selectedFrequencyOption.label}</span> : undefined}
                </Select.Value>
                <MainSelectIndicator isLoading={isLoadingFrequencies} />
              </Select.Trigger>
              <Select.Popover className={MAIN_SELECT_POPOVER_CLASS} maxHeight={FREQUENCY_SELECT_MAX_HEIGHT_PX}>
                <ListBox className={MAIN_SELECT_LIST_CLASS}>
                  {filteredFrequencies.map((frequency) => (
                    <ListBox.Item key={frequency.key} id={frequency.key} textValue={frequency.label} className={MAIN_SELECT_ITEM_CLASS}>
                      {frequency.label}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                  <ListBox.Item id={CUSTOM_FREQUENCY_ACTION_KEY} textValue={t('frequency.customOption')} className={`${MAIN_SELECT_ITEM_CLASS} text-accent`}>
                    {t('frequency.customOption')}
                  </ListBox.Item>
                  {canManageFrequencyPresets && (
                    <ListBox.Item id={EDIT_FREQUENCY_PRESETS_ACTION_KEY} textValue={t('frequency.editPresetsOption')} className={`${MAIN_SELECT_ITEM_CLASS} text-accent`}>
                      {t('frequency.editPresetsOption')}
                    </ListBox.Item>
                  )}
                </ListBox>
              </Select.Popover>
            </Select>
          ) : (
            <div className="flex items-center pl-3 pr-2 h-10 cursor-not-allowed">
              <span className="font-bold text-lg text-default-foreground truncate">
                {selectedFrequencyOption?.label || ''}
              </span>
            </div>
          )}
          {frequencyConfirmationWarning && (
            <Tooltip delay={0}>
              <Tooltip.Trigger<'span'>
                render={(props) => <span {...props} />}
                className="flex items-center px-1 text-warning-soft-foreground dark:text-warning"
                role="status"
                aria-label={frequencyConfirmationWarning}
              >
                <FontAwesomeIcon icon={faTriangleExclamation} className="text-xs" />
              </Tooltip.Trigger>
              <Tooltip.Content>{frequencyConfirmationWarning}</Tooltip.Content>
            </Tooltip>
          )}
          {canSwitchMode ? (
            <Select
              className="min-w-0"
              style={{ width: modeSelectWidth, maxWidth: '100%' }}
              placeholder={modeError || t('mode.placeholder')}
              value={radioMode.engineMode === 'voice' ? 'VOICE' : (radioMode.currentMode ? radioMode.currentMode.name : null)}
              aria-label={t('control.selectMode')}
              isDisabled={!connection.state.isConnected || isLoadingModes}
              onChange={(key) => {
                if (key != null) void handleModeChange(new Set([key]));
              }}
            >
              <Select.Trigger className={MAIN_SELECT_TRIGGER_CLASS}>
                <Select.Value className="font-bold text-lg">
                  <span className="font-bold text-lg">{modeSelectLabel}</span>
                </Select.Value>
                <MainSelectIndicator isLoading={isLoadingModes} />
              </Select.Trigger>
              <Select.Popover className={MAIN_SELECT_POPOVER_CLASS}>
                <ListBox className={MAIN_SELECT_LIST_CLASS}>
                  {modeOptions.map((mode) => (
                    <ListBox.Item
                      key={mode.name}
                      id={mode.name}
                      textValue={getModeDisplayLabel(mode.name)}
                      className={MAIN_SELECT_ITEM_CLASS}
                    >
                      {getModeDisplayLabel(mode.name)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          ) : (
            <div className="flex items-center px-2 h-10 cursor-not-allowed">
              <span className="font-bold text-lg text-default-foreground">
                {modeSelectLabel}
              </span>
            </div>
          )}
        </div>
        
        {/* 右侧开关 */}
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted hidden sm:@min-[20.5rem]:inline">
              {t('monitor.listen')}
            </span>
            <Switch
              isSelected={radioMode.isDecoding}
              onChange={(isSelected) => { void handleListenToggle(isSelected); }}
              isDisabled={!connection.state.isConnected || isTogglingListen || !canStartStopEngine}
              aria-label={t('monitor.toggleListen')}
              className={isTogglingListen ? 'opacity-50 pointer-events-none' : ''}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          </div>
        </div>
      </div>
      {radioMode.engineMode === 'digital' && <RadioSplitStatusRow />}

      {/* SDR multi-user frequency switch confirmation */}
      <Modal.Backdrop
        isOpen={!!sdrConfirmPending}
        onOpenChange={(open) => { if (!open) setSdrConfirmPending(null); }}
      >
        <Modal.Container placement="center" size="sm" scroll="inside">
          <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('openwebrx.clientConfirm.title')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <p className="text-sm text-muted">
              {t('openwebrx.clientConfirm.message', { count: sdrConfirmPending?.count ?? 0 })}
            </p>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" onPress={() => setSdrConfirmPending(null)}>
              {t('openwebrx.clientConfirm.cancel')}
            </Button>
            <Button
              variant="primary"
              onPress={() => {
              if (sdrConfirmPending) {
                const freq = filteredFrequencies.find(f => f.key === sdrConfirmPending.frequency);
                if (freq) {
                  executeFrequencySwitch(sdrConfirmPending.frequency, freq);
                }
              }
              setSdrConfirmPending(null);
            }}
            >
              {t('openwebrx.clientConfirm.confirm')}
            </Button>
          </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      {/* 自定义频率输入模态框 */}
      <Modal.Backdrop
        isOpen={isCustomFrequencyModalOpen}
        onOpenChange={(open) => {
          if (open) return;
          setIsCustomFrequencyModalOpen(false);
          setCustomFrequencyInput('');
          setCustomFrequencyError('');
        }}
      >
        <Modal.Container placement="center" size="sm" scroll="inside">
          <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading className="text-lg font-semibold">{t('frequency.customTitle')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <TextField
              autoFocus
              value={customFrequencyInput}
              onChange={handleCustomFrequencyInputChange}
              isInvalid={!!customFrequencyError}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isSettingCustomFrequency) {
                  handleCustomFrequencyConfirm();
                } else if (e.key === 'Escape') {
                  setIsCustomFrequencyModalOpen(false);
                  setCustomFrequencyInput('');
                  setCustomFrequencyError('');
                }
              }}
            >
              <Label>{t('control.frequency')}</Label>
              <Input variant="secondary" placeholder={t('frequency.inputPlaceholder')} />
              {customFrequencyError ? (
                <FieldError>{customFrequencyError}</FieldError>
              ) : (
                <Description>
                  {customFrequencyInput && parseFrequencyInput(customFrequencyInput)?.frequency
                    ? t('frequency.willSet', { freq: formatFrequencyDisplay(parseFrequencyInput(customFrequencyInput)!.frequency) })
                    : t('frequency.inputHint')}
                </Description>
              )}
            </TextField>
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="tertiary"
              onPress={() => {
                setIsCustomFrequencyModalOpen(false);
                setCustomFrequencyInput('');
                setCustomFrequencyError('');
              }}
              isDisabled={isSettingCustomFrequency}
            >
              {t('common:button.cancel')}
            </Button>
            <Button
              variant="primary"
              onPress={handleCustomFrequencyConfirm}
              isPending={isSettingCustomFrequency}
              isDisabled={!customFrequencyInput.trim()}
            >
              {isSettingCustomFrequency && <Spinner size="sm" color="current" />}
              {t('frequency.confirm')}
            </Button>
          </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      </Card.Content>
    </Card>
    </>
  );
};
