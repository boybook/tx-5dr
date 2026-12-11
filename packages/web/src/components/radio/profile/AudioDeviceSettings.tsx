import React, { useState, useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { createLogger } from '../../../utils/logger';
import { useTranslation } from 'react-i18next';
import { SettingsBlock, SettingsSection } from '../../settings/SettingsLayout';
import { AdvancedItem } from './RadioSettingsParts';
import { Alert, Button, Label, ListBox, Select, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faRotateRight } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type {
  AudioDevice,
  AudioDeviceResolution,
  AudioDeviceSettings as AudioDeviceSettingsType,
  AudioOutputChannelMode,
  AudioOutputSampleFormat,
  HamlibConfig,
} from '@tx5dr/contracts';
import {
  deriveBufferSizeOptions,
  deriveSampleRateOptions,
  FALLBACK_BUFFER_SIZE_OPTIONS,
  getFixedAudioDeviceNumber,
  isAudioDeviceControlConfigurable,
  isVirtualAudioDevice,
  resolveAudioSettingNumber,
} from './audioDeviceOptions';
import {
  formatChannelText,
  formatDeviceDetail,
  formatDeviceText,
  getAudioDeviceCategory,
  getAudioDeviceStatusBadges,
  getResolutionDescription,
  getResolutionTone,
} from './audioDeviceDisplay';

const logger = createLogger('AudioDeviceSettings');

interface AudioDeviceSettingsProps {
  onUnsavedChanges?: (hasChanges: boolean) => void;
  /** 受控模式：传入初始配置时不从 API 加载设置 */
  initialConfig?: AudioDeviceSettingsType;
  /** 受控模式：配置变更回调 */
  onChange?: (config: AudioDeviceSettingsType) => void;
  /**
   * Inside the radio profile editor: one settings section with the two devices up front
   * and their sample rate, buffer and output format folded away.
   */
  embedded?: boolean;
  /** Shown at the top of the embedded section, e.g. that the radio supplies the audio. */
  notice?: React.ReactNode;
  /** 受控模式下用于解析 ICOM WLAN 等虚拟音频设备 */
  radioType?: HamlibConfig['type'];
}

export interface AudioDeviceSettingsRef {
  hasUnsavedChanges: () => boolean;
  getSettings: () => AudioDeviceSettingsType;
  save: () => Promise<void>;
}

export type Direction = 'input' | 'output';

const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_BUFFER_SIZE = 1024;
const DEFAULT_OUTPUT_SAMPLE_FORMAT: AudioOutputSampleFormat = 'float32';
const DEFAULT_OUTPUT_CHANNEL_MODE: AudioOutputChannelMode = 'mono';
const OUTPUT_SAMPLE_FORMAT_OPTIONS: AudioOutputSampleFormat[] = ['float32', 'int16'];
const OUTPUT_CHANNEL_MODE_OPTIONS: AudioOutputChannelMode[] = ['mono', 'left', 'right', 'both'];

export function makeAudioDeviceSelectKey(direction: Direction, identity: string): string {
  return `${direction}::${identity}`;
}

export function getDeviceNameFromSelectKey(direction: Direction, key: string): string {
  const prefix = `${direction}::`;
  return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

export interface AudioDeviceSelectOption {
  key: string;
  deviceName: string;
  routeKey?: string;
  device: AudioDevice | null;
  isMissing: boolean;
}

export function buildAudioDeviceSelectOptions(
  direction: Direction,
  devices: AudioDevice[],
  selectedName: string,
  resolution?: AudioDeviceResolution | null,
  selectedRouteKey?: string,
): AudioDeviceSelectOption[] {
  const options: AudioDeviceSelectOption[] = devices.map((device) => ({
    key: makeAudioDeviceSelectKey(
      direction,
      device.routeKey ?? device.hardwareId ?? device.id ?? device.name,
    ),
    deviceName: device.name,
    routeKey: device.routeKey,
    device,
    isMissing: isUnavailableAudioDevice(device),
  }));

  const selectedDeviceExists = selectedRouteKey
    ? devices.some((device) => device.routeKey === selectedRouteKey)
    : selectedName
      ? devices.some((device) => device.name === selectedName)
      : true;
  const resolutionMatchesSelection = selectedRouteKey
    ? resolution?.configuredRouteKey === selectedRouteKey
    : !resolution?.configuredDeviceName || resolution.configuredDeviceName === selectedName;

  if ((selectedName || selectedRouteKey) && !selectedDeviceExists) {
    const resolvedOptionDevice = resolutionMatchesSelection && resolution?.status !== 'missing'
      ? resolution?.effectiveDevice ?? null
      : null;
    const displayName = selectedName || resolvedOptionDevice?.name || selectedRouteKey || '';
    options.push({
      key: makeAudioDeviceSelectKey(direction, selectedRouteKey || displayName),
      deviceName: displayName,
      routeKey: selectedRouteKey,
      device: resolvedOptionDevice,
      isMissing: !resolvedOptionDevice || isUnavailableAudioDevice(resolvedOptionDevice),
    });
  }

  return options;
}

function isUnavailableAudioDevice(device: AudioDevice): boolean {
  return device.availability === 'cached'
    || device.routeState === 'lost'
    || device.routeState === 'unavailable'
    || device.routeState === 'failed';
}

export function getSelectedAudioDeviceKey(
  direction: Direction,
  deviceName: string,
  routeKey?: string,
): string {
  return deviceName || routeKey
    ? makeAudioDeviceSelectKey(direction, routeKey || deviceName)
    : '';
}

export function findSelectedAudioDeviceOption(
  options: AudioDeviceSelectOption[],
  selection: {
    routeKey?: string;
    hardwareId?: string;
    deviceId?: string;
    deviceName?: string;
  },
): AudioDeviceSelectOption | undefined {
  if (selection.routeKey) {
    return options.find((option) => option.routeKey === selection.routeKey);
  }
  if (selection.hardwareId) {
    const byHardwareId = options.find((option) => option.device?.hardwareId === selection.hardwareId);
    if (byHardwareId) return byHardwareId;
  }
  if (selection.deviceId) {
    const byId = options.find((option) => option.device?.id === selection.deviceId);
    // Numeric IDs can be reassigned after device re-enumeration.
    if (byId && (!selection.deviceName || byId.deviceName === selection.deviceName)) {
      return byId;
    }
  }
  if (selection.deviceName) {
    const byName = options.filter((option) => option.deviceName === selection.deviceName);
    // Without a matching identity, never guess between same-named endpoints.
    if (byName.length === 1) return byName[0];
  }
  return undefined;
}

export function resolveUniqueRouteKey(devices: AudioDevice[], deviceName: string): string {
  const matchingRouteKeys = devices
    .filter((device) => device.name === deviceName && device.routeKey)
    .map((device) => device.routeKey as string);
  return matchingRouteKeys.length === 1 ? matchingRouteKeys[0] : '';
}

/** Device lists re-enumerate while open; skipping the popover keyframes avoids a flash. */
const NO_ANIMATION_CLASS = 'data-[entering=true]:animate-none data-[exiting=true]:animate-none';

export const AudioDeviceSettings = forwardRef<AudioDeviceSettingsRef, AudioDeviceSettingsProps>(({ onUnsavedChanges, initialConfig, onChange, radioType, embedded = false, notice }, ref) => {
  const { t } = useTranslation('settings');
  const isControlled = initialConfig !== undefined;
  const [inputDevices, setInputDevices] = useState<AudioDevice[]>([]);
  const [outputDevices, setOutputDevices] = useState<AudioDevice[]>([]);
  const [inputBufferSizes, setInputBufferSizes] = useState<number[]>(FALLBACK_BUFFER_SIZE_OPTIONS);
  const [outputBufferSizes, setOutputBufferSizes] = useState<number[]>(FALLBACK_BUFFER_SIZE_OPTIONS);
  const [currentSettings, setCurrentSettings] = useState<AudioDeviceSettingsType>(initialConfig ?? {});
  const [selectedInputDeviceName, setSelectedInputDeviceName] = useState<string>(initialConfig?.inputDeviceName || '');
  const [selectedOutputDeviceName, setSelectedOutputDeviceName] = useState<string>(initialConfig?.outputDeviceName || '');
  const [selectedInputRouteKey, setSelectedInputRouteKey] = useState<string>(initialConfig?.inputRouteKey || '');
  const [selectedOutputRouteKey, setSelectedOutputRouteKey] = useState<string>(initialConfig?.outputRouteKey || '');
  const [selectedInputDeviceId, setSelectedInputDeviceId] = useState<string>(initialConfig?.inputDeviceId || '');
  const [selectedOutputDeviceId, setSelectedOutputDeviceId] = useState<string>(initialConfig?.outputDeviceId || '');
  const [selectedInputHardwareId, setSelectedInputHardwareId] = useState<string>(initialConfig?.inputHardwareId || '');
  const [selectedOutputHardwareId, setSelectedOutputHardwareId] = useState<string>(initialConfig?.outputHardwareId || '');
  const [inputSampleRate, setInputSampleRate] = useState<number>(resolveAudioSettingNumber(initialConfig, 'inputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE));
  const [outputSampleRate, setOutputSampleRate] = useState<number>(resolveAudioSettingNumber(initialConfig, 'outputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE));
  const [inputBufferSize, setInputBufferSize] = useState<number>(resolveAudioSettingNumber(initialConfig, 'inputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE));
  const [outputBufferSize, setOutputBufferSize] = useState<number>(resolveAudioSettingNumber(initialConfig, 'outputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE));
  const [outputSampleFormat, setOutputSampleFormat] = useState<AudioOutputSampleFormat>(resolveOutputSampleFormat(initialConfig));
  const [outputChannelMode, setOutputChannelMode] = useState<AudioOutputChannelMode>(resolveOutputChannelMode(initialConfig));
  const [deviceResolution, setDeviceResolution] = useState<{
    input: AudioDeviceResolution;
    output: AudioDeviceResolution;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refreshingDevices, setRefreshingDevices] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Sync internal state when initialConfig changes externally (e.g. auto-match from parent).
  // The ref suppresses the echo onChange until local state has caught up with props.
  const initialLoadDoneRef = useRef(false);
  const syncingFromParentRef = useRef(false);
  useEffect(() => {
    if (loading) return;
    if (!initialLoadDoneRef.current) {
      initialLoadDoneRef.current = true;
      return;
    }
    if (!isControlled || !initialConfig) return;
    syncingFromParentRef.current = true;
    setSelectedInputDeviceName(initialConfig.inputDeviceName || '');
    setSelectedOutputDeviceName(initialConfig.outputDeviceName || '');
    setSelectedInputRouteKey(initialConfig.inputRouteKey || '');
    setSelectedOutputRouteKey(initialConfig.outputRouteKey || '');
    setSelectedInputDeviceId(initialConfig.inputDeviceId || '');
    setSelectedOutputDeviceId(initialConfig.outputDeviceId || '');
    setSelectedInputHardwareId(initialConfig.inputHardwareId || '');
    setSelectedOutputHardwareId(initialConfig.outputHardwareId || '');
    setInputSampleRate(resolveAudioSettingNumber(initialConfig, 'inputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE));
    setOutputSampleRate(resolveAudioSettingNumber(initialConfig, 'outputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE));
    setInputBufferSize(resolveAudioSettingNumber(initialConfig, 'inputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE));
    setOutputBufferSize(resolveAudioSettingNumber(initialConfig, 'outputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE));
    setOutputSampleFormat(resolveOutputSampleFormat(initialConfig));
    setOutputChannelMode(resolveOutputChannelMode(initialConfig));
    return () => { syncingFromParentRef.current = false; };
  }, [initialConfig, loading, isControlled]);

  const buildSettings = (): AudioDeviceSettingsType => ({
    inputDeviceName: resolveSelectedDeviceName('input') || undefined,
    outputDeviceName: resolveSelectedDeviceName('output') || undefined,
    inputRouteKey: resolveSelectedRouteKey('input') || null,
    outputRouteKey: resolveSelectedRouteKey('output') || null,
    inputDeviceId: selectedInputDeviceId || undefined,
    outputDeviceId: selectedOutputDeviceId || undefined,
    inputHardwareId: selectedInputHardwareId || undefined,
    outputHardwareId: selectedOutputHardwareId || undefined,
    inputSampleRate,
    outputSampleRate,
    inputBufferSize,
    outputBufferSize,
    outputSampleFormat,
    outputChannelMode,
  });

  const hasUnsavedChanges = () => {
    return (
      resolveSelectedDeviceName('input') !== (currentSettings.inputDeviceName || '') ||
      resolveSelectedDeviceName('output') !== (currentSettings.outputDeviceName || '') ||
      resolveSelectedRouteKey('input') !== (currentSettings.inputRouteKey || '') ||
      resolveSelectedRouteKey('output') !== (currentSettings.outputRouteKey || '') ||
      selectedInputDeviceId !== (currentSettings.inputDeviceId || '') ||
      selectedOutputDeviceId !== (currentSettings.outputDeviceId || '') ||
      selectedInputHardwareId !== (currentSettings.inputHardwareId || '') ||
      selectedOutputHardwareId !== (currentSettings.outputHardwareId || '') ||
      inputSampleRate !== resolveAudioSettingNumber(currentSettings, 'inputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE) ||
      outputSampleRate !== resolveAudioSettingNumber(currentSettings, 'outputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE) ||
      inputBufferSize !== resolveAudioSettingNumber(currentSettings, 'inputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE) ||
      outputBufferSize !== resolveAudioSettingNumber(currentSettings, 'outputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE) ||
      outputSampleFormat !== resolveOutputSampleFormat(currentSettings) ||
      outputChannelMode !== resolveOutputChannelMode(currentSettings)
    );
  };

  useImperativeHandle(ref, () => ({
    hasUnsavedChanges,
    getSettings: buildSettings,
    save: handleSubmit
  }), [selectedInputDeviceName, selectedOutputDeviceName, selectedInputRouteKey, selectedOutputRouteKey, selectedInputDeviceId, selectedOutputDeviceId, selectedInputHardwareId, selectedOutputHardwareId, inputDevices, outputDevices, inputSampleRate, outputSampleRate, inputBufferSize, outputBufferSize, outputSampleFormat, outputChannelMode, currentSettings]);

  useEffect(() => {
    onUnsavedChanges?.(hasUnsavedChanges());
  }, [selectedInputDeviceName, selectedOutputDeviceName, selectedInputRouteKey, selectedOutputRouteKey, selectedInputDeviceId, selectedOutputDeviceId, selectedInputHardwareId, selectedOutputHardwareId, inputDevices, outputDevices, inputSampleRate, outputSampleRate, inputBufferSize, outputBufferSize, outputSampleFormat, outputChannelMode, currentSettings, onUnsavedChanges]);

  useEffect(() => {
    if (!isControlled || loading) return;
    const settings = buildSettings();
    if (syncingFromParentRef.current) {
      if (audioSettingsEqual(settings, initialConfig)) {
        syncingFromParentRef.current = false;
      }
      return;
    }
    if (audioSettingsEqual(settings, initialConfig)) {
      return;
    }
    onChange?.(settings);
  }, [selectedInputDeviceName, selectedOutputDeviceName, selectedInputRouteKey, selectedOutputRouteKey, selectedInputDeviceId, selectedOutputDeviceId, selectedInputHardwareId, selectedOutputHardwareId, inputDevices, outputDevices, inputSampleRate, outputSampleRate, inputBufferSize, outputBufferSize, outputSampleFormat, outputChannelMode, initialConfig]);

  useEffect(() => {
    loadAudioData();
  }, []);

  useEffect(() => {
    if (loading) return;
    let active = true;

    api.resolveAudioSettings({ audio: buildSettings(), radioType })
      .then((response) => {
        if (active) {
          setDeviceResolution(response.deviceResolution);
        }
      })
      .catch((err) => {
        logger.debug('Failed to resolve audio device status:', err);
      });

    return () => {
      active = false;
    };
  }, [selectedInputDeviceName, selectedOutputDeviceName, selectedInputRouteKey, selectedOutputRouteKey, selectedInputDeviceId, selectedOutputDeviceId, selectedInputHardwareId, selectedOutputHardwareId, inputSampleRate, outputSampleRate, inputBufferSize, outputBufferSize, outputSampleFormat, outputChannelMode, radioType, loading]);

  const inputEffectiveDevice = getEffectiveDevice('input');
  const outputEffectiveDevice = getEffectiveDevice('output');

  useEffect(() => {
    if (inputEffectiveDevice && isVirtualAudioDevice(inputEffectiveDevice) && inputEffectiveDevice.sampleRate > 0 && inputSampleRate !== inputEffectiveDevice.sampleRate) {
      setInputSampleRate(inputEffectiveDevice.sampleRate);
    }
  }, [inputEffectiveDevice?.id, inputEffectiveDevice?.sampleRate, inputSampleRate]);

  useEffect(() => {
    if (outputEffectiveDevice && isVirtualAudioDevice(outputEffectiveDevice) && outputEffectiveDevice.sampleRate > 0 && outputSampleRate !== outputEffectiveDevice.sampleRate) {
      setOutputSampleRate(outputEffectiveDevice.sampleRate);
    }
  }, [outputEffectiveDevice?.id, outputEffectiveDevice?.sampleRate, outputSampleRate]);

  useEffect(() => {
    const fixedSampleRate = getFixedAudioDeviceNumber(inputEffectiveDevice, 'sampleRate');
    const fixedBufferSize = getFixedAudioDeviceNumber(inputEffectiveDevice, 'bufferSize');
    if (fixedSampleRate && inputSampleRate !== fixedSampleRate) setInputSampleRate(fixedSampleRate);
    if (fixedBufferSize && inputBufferSize !== fixedBufferSize) setInputBufferSize(fixedBufferSize);
  }, [inputEffectiveDevice?.routeKey, inputEffectiveDevice?.capabilities, inputSampleRate, inputBufferSize]);

  useEffect(() => {
    const fixedSampleRate = getFixedAudioDeviceNumber(outputEffectiveDevice, 'sampleRate');
    const fixedBufferSize = getFixedAudioDeviceNumber(outputEffectiveDevice, 'bufferSize');
    const capabilities = outputEffectiveDevice?.capabilities;
    if (fixedSampleRate && outputSampleRate !== fixedSampleRate) setOutputSampleRate(fixedSampleRate);
    if (fixedBufferSize && outputBufferSize !== fixedBufferSize) setOutputBufferSize(fixedBufferSize);
    if (capabilities?.sampleFormatConfigurable === false && capabilities.sampleFormats?.length === 1) {
      setOutputSampleFormat(capabilities.sampleFormats[0]);
    }
    if ((capabilities?.channelModeConfigurable === false || capabilities?.fixedChannelCount === 1)
      && capabilities.channelModes?.length === 1) {
      setOutputChannelMode(capabilities.channelModes[0]);
    } else if (capabilities?.fixedChannelCount === 1) {
      setOutputChannelMode('mono');
    }
  }, [outputEffectiveDevice?.routeKey, outputEffectiveDevice?.capabilities, outputSampleRate, outputBufferSize]);

  const loadAudioData = async () => {
    try {
      setLoading(true);
      setError(null);

      if (isControlled) {
        const [devicesResponse, resolutionResponse] = await Promise.all([
          api.getAudioDevices(),
          api.resolveAudioSettings({ audio: initialConfig ?? {}, radioType }),
        ]);
        applyDeviceResponse(devicesResponse);
        setDeviceResolution(resolutionResponse.deviceResolution);
      } else {
        const [devicesResponse, settingsResponse] = await Promise.all([
          api.getAudioDevices(),
          api.getAudioSettings()
        ]);

        applyDeviceResponse(devicesResponse);

        const settings = settingsResponse.currentSettings;
        setCurrentSettings(settings);
        setSelectedInputDeviceName(settings.inputDeviceName || '');
        setSelectedOutputDeviceName(settings.outputDeviceName || '');
        setSelectedInputRouteKey(settings.inputRouteKey || '');
        setSelectedOutputRouteKey(settings.outputRouteKey || '');
        setSelectedInputDeviceId(settings.inputDeviceId || '');
        setSelectedOutputDeviceId(settings.outputDeviceId || '');
        setSelectedInputHardwareId(settings.inputHardwareId || '');
        setSelectedOutputHardwareId(settings.outputHardwareId || '');
        setInputSampleRate(resolveAudioSettingNumber(settings, 'inputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE));
        setOutputSampleRate(resolveAudioSettingNumber(settings, 'outputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE));
        setInputBufferSize(resolveAudioSettingNumber(settings, 'inputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE));
        setOutputBufferSize(resolveAudioSettingNumber(settings, 'outputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE));
        setOutputSampleFormat(resolveOutputSampleFormat(settings));
        setOutputChannelMode(resolveOutputChannelMode(settings));
        setDeviceResolution(settingsResponse.deviceResolution);
      }

    } catch (err) {
      setError(err instanceof Error ? err.message : t('audio.loadFailed'));
      logger.error('Failed to load audio devices:', err);
    } finally {
      setLoading(false);
    }
  };

  const refreshDevices = async () => {
    try {
      setRefreshingDevices(true);
      setError(null);

      const devicesResponse = await api.getAudioDevices();
      applyDeviceResponse(devicesResponse);
      const resolutionResponse = await api.resolveAudioSettings({
        audio: buildSettings(),
        radioType,
      });
      setDeviceResolution(resolutionResponse.deviceResolution);

      logger.debug('Audio device list refreshed');

    } catch (err) {
      setError(err instanceof Error ? err.message : t('audio.refreshFailed'));
      logger.error('Failed to refresh audio devices:', err);
    } finally {
      setRefreshingDevices(false);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) {
      e.preventDefault();
    }

    try {
      setSaving(true);
      setError(null);
      setSuccessMessage(null);

      const response = await api.updateAudioSettings(buildSettings());

      if (response.success) {
        setCurrentSettings(response.currentSettings);
        setDeviceResolution(response.deviceResolution);
        setSuccessMessage(response.message || t('audio.updateSuccess'));
      } else {
        setError(t('audio.updateFailedGeneric'));
      }

    } catch (err) {
      setError(err instanceof Error ? err.message : t('audio.updateFailed'));
      logger.error('Failed to update audio device settings:', err);
    } finally {
      setSaving(false);
    }
  };

  function applyDeviceResponse(devicesResponse: Awaited<ReturnType<typeof api.getAudioDevices>>) {
    setInputDevices(devicesResponse.inputDevices);
    setOutputDevices(devicesResponse.outputDevices);
    setInputBufferSizes(devicesResponse.inputBufferSizes?.length ? devicesResponse.inputBufferSizes : FALLBACK_BUFFER_SIZE_OPTIONS);
    setOutputBufferSizes(devicesResponse.outputBufferSizes?.length ? devicesResponse.outputBufferSizes : FALLBACK_BUFFER_SIZE_OPTIONS);
  }

  function resolveSelectedRouteKey(direction: Direction): string {
    const selectedRouteKey = direction === 'input' ? selectedInputRouteKey : selectedOutputRouteKey;
    if (selectedRouteKey) return selectedRouteKey;
    const selectedName = direction === 'input' ? selectedInputDeviceName : selectedOutputDeviceName;
    const devices = direction === 'input' ? inputDevices : outputDevices;
    return resolveUniqueRouteKey(devices, selectedName);
  }

  function resolveSelectedDeviceName(direction: Direction): string {
    const selectedName = direction === 'input' ? selectedInputDeviceName : selectedOutputDeviceName;
    const selectedRouteKey = direction === 'input' ? selectedInputRouteKey : selectedOutputRouteKey;
    const devices = direction === 'input' ? inputDevices : outputDevices;
    return (selectedRouteKey
      ? devices.find((device) => device.routeKey === selectedRouteKey)?.name
      : undefined) ?? selectedName;
  }

  function getEffectiveDevice(direction: Direction): AudioDevice | null {
    const selectedName = direction === 'input' ? selectedInputDeviceName : selectedOutputDeviceName;
    const selectedRouteKey = direction === 'input' ? selectedInputRouteKey : selectedOutputRouteKey;
    const selectedDeviceId = direction === 'input' ? selectedInputDeviceId : selectedOutputDeviceId;
    const selectedHardwareId = direction === 'input' ? selectedInputHardwareId : selectedOutputHardwareId;
    const devices = direction === 'input' ? inputDevices : outputDevices;
    const resolution = direction === 'input' ? deviceResolution?.input : deviceResolution?.output;
    const resolutionMatchesSelection = selectedRouteKey
      ? resolution?.configuredRouteKey === selectedRouteKey
      : selectedHardwareId
        ? resolution?.configuredHardwareId === selectedHardwareId
        : selectedDeviceId
          ? resolution?.configuredDeviceId === selectedDeviceId
          : (resolution?.configuredDeviceName ?? '') === selectedName;
    if (resolutionMatchesSelection && resolution?.status === 'missing') {
      return null;
    }
    return (resolutionMatchesSelection ? resolution?.effectiveDevice : undefined)
      ?? findSelectedAudioDeviceOption(
        buildAudioDeviceSelectOptions(direction, devices, selectedName, undefined, selectedRouteKey),
        {
          routeKey: selectedRouteKey,
          hardwareId: selectedHardwareId,
          deviceId: selectedDeviceId,
          deviceName: selectedName,
        },
      )?.device
      ?? null;
  }

  const renderDeviceItems = (options: AudioDeviceSelectOption[]) => options.map((option) => {
    const deviceDetail = formatDeviceDetail(option.device);
    return (
      <ListBox.Item
        key={option.key}
        id={option.key}
        textValue={option.device ? formatDeviceText(t, option.device) : `${option.deviceName} (${t('audio.deviceUnavailableShort')})`}
      >
        <div className="flex flex-col">
          <span className="flex items-center gap-2">
            {option.device ? formatDeviceText(t, option.device) : option.deviceName}
            {option.device && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded-sm text-[10px] font-medium bg-default text-muted dark:bg-foreground dark:text-muted/50">
                {t(`audio.deviceCategory.${getAudioDeviceCategory(option.device)}`)}
              </span>
            )}
            {option.isMissing && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded-sm text-[10px] font-medium bg-warning-soft text-warning-soft-foreground dark:text-warning">
                {t('audio.deviceUnavailableShort')}
              </span>
            )}
            {option.device && getAudioDeviceStatusBadges(option.device).map((badge) => (
              <span key={badge.key} className={getStatusBadgeClassName(badge.tone)}>
                {t(`audio.deviceStatus.${badge.key}`)}
              </span>
            ))}
          </span>
          <span className="text-xs text-muted/75">
            {option.device
              ? `${formatChannelText(t, option.device.channels)}, ${formatHertz(option.device.sampleRate)}`
              : t('audio.deviceMissingPreservedShort')}
          </span>
          {deviceDetail && (
            <span className="text-xs text-muted/75">{deviceDetail}</span>
          )}
          {option.device?.failureReason && (
            <span className="text-xs text-danger">{option.device.failureReason}</span>
          )}
        </div>
        <ListBox.ItemIndicator />
      </ListBox.Item>
    );
  });

  const renderDirectionSection = (direction: Direction, part: 'all' | 'device' | 'params' = 'all') => {
    const isInput = direction === 'input';
    const selectedName = isInput ? selectedInputDeviceName : selectedOutputDeviceName;
    const setSelectedName = isInput ? setSelectedInputDeviceName : setSelectedOutputDeviceName;
    const selectedRouteKey = isInput ? selectedInputRouteKey : selectedOutputRouteKey;
    const setSelectedRouteKey = isInput ? setSelectedInputRouteKey : setSelectedOutputRouteKey;
    const setSelectedDeviceId = isInput ? setSelectedInputDeviceId : setSelectedOutputDeviceId;
    const setSelectedHardwareId = isInput ? setSelectedInputHardwareId : setSelectedOutputHardwareId;
    const devices = isInput ? inputDevices : outputDevices;
    const resolution = isInput ? deviceResolution?.input : deviceResolution?.output;
    const effectiveDevice = isInput ? inputEffectiveDevice : outputEffectiveDevice;
    const sampleRate = isInput ? inputSampleRate : outputSampleRate;
    const setSampleRate = isInput ? setInputSampleRate : setOutputSampleRate;
    const bufferSize = isInput ? inputBufferSize : outputBufferSize;
    const setBufferSize = isInput ? setInputBufferSize : setOutputBufferSize;
    const bufferSizes = isInput ? inputBufferSizes : outputBufferSizes;
    const selectedDeviceId = isInput ? selectedInputDeviceId : selectedOutputDeviceId;
    const selectedHardwareId = isInput ? selectedInputHardwareId : selectedOutputHardwareId;
    const displayOptions = buildAudioDeviceSelectOptions(direction, devices, selectedName, resolution, selectedRouteKey);
    const selectedOption = findSelectedAudioDeviceOption(displayOptions, {
      routeKey: selectedRouteKey,
      hardwareId: selectedHardwareId,
      deviceId: selectedDeviceId,
      deviceName: selectedName,
    });
    const sampleOptions = deriveSampleRateOptions(effectiveDevice, sampleRate);
    const bufferOptions = deriveBufferSizeOptions(effectiveDevice?.capabilities?.bufferSizes ?? bufferSizes, bufferSize);
    const sampleRateConfigurable = effectiveDevice
      ? isAudioDeviceControlConfigurable(effectiveDevice, 'sampleRate')
      : true;
    const bufferSizeConfigurable = effectiveDevice
      ? isAudioDeviceControlConfigurable(effectiveDevice, 'bufferSize')
      : true;
    const sampleFormatConfigurable = effectiveDevice
      ? isAudioDeviceControlConfigurable(effectiveDevice, 'sampleFormat')
      : true;
    const channelModeConfigurable = effectiveDevice
      ? isAudioDeviceControlConfigurable(effectiveDevice, 'channelMode')
      : true;
    const sampleFormatOptions = effectiveDevice?.capabilities?.sampleFormats?.length
      ? effectiveDevice.capabilities.sampleFormats
      : OUTPUT_SAMPLE_FORMAT_OPTIONS;
    const channelModeOptions = effectiveDevice?.capabilities?.channelModes?.length
      ? effectiveDevice.capabilities.channelModes
      : OUTPUT_CHANNEL_MODE_OPTIONS;
    const resolutionMatchesSelection = selectedRouteKey
      ? resolution?.configuredRouteKey === selectedRouteKey
      : (resolution?.configuredDeviceName ?? '') === selectedName;
    const currentResolution = resolutionMatchesSelection ? resolution : null;
    const isVirtual = currentResolution?.status === 'virtual-selected' || isVirtualAudioDevice(effectiveDevice);
    const selectedStatusDevice = currentResolution?.configuredDevice ?? effectiveDevice;
    const resolutionDescription = getResolutionDescription(t, currentResolution);
    const routeFailureReason = currentResolution?.configuredDevice?.failureReason
      ?? effectiveDevice?.failureReason
      ?? (currentResolution?.configuredDevice?.routeState === 'lost'
        || currentResolution?.configuredDevice?.routeState === 'failed'
        || currentResolution?.configuredDevice?.routeState === 'unavailable'
        ? t('audio.deviceRouteLostDescription')
        : null);
    const resolutionTone = getResolutionTone(currentResolution);
    const resolutionClassName = resolutionTone === 'warning'
      ? 'text-warning-soft-foreground'
      : resolutionTone === 'virtual'
        ? 'text-accent'
        : 'text-muted/75';

    const devicePicker = (
      <>
        <Select
          fullWidth
          placeholder={isInput ? t('audio.inputDevicePlaceholder') : t('audio.outputDevicePlaceholder')}
          value={selectedName || selectedRouteKey
            ? selectedOption?.key ?? getSelectedAudioDeviceKey(direction, selectedName, selectedRouteKey)
            : null}
          onChange={(key) => {
            // Choosing the selected device again must not clear the selection.
            if (key == null || Array.isArray(key)) return;
            const selected = String(key);
            const option = displayOptions.find((item) => item.key === selected);
            setSelectedName(option?.deviceName ?? '');
            setSelectedRouteKey(option?.routeKey ?? '');
            setSelectedDeviceId(option?.device?.id ?? '');
            setSelectedHardwareId(option?.device?.hardwareId ?? '');
          }}
          isDisabled={saving}
          aria-label={isInput ? t('audio.selectInput') : t('audio.selectOutput')}
        >
          <Label>{isInput ? t('audio.inputDevice') : t('audio.outputDevice')}</Label>
          <Select.Trigger>
            {/* The trigger shows the device's one-line text, not the multi-line option layout. */}
            <Select.Value>
              {({ defaultChildren, isPlaceholder, selectedText }) => isPlaceholder ? defaultChildren : selectedText}
            </Select.Value>
            <Select.Indicator />
          </Select.Trigger>
          {/* No popover animation: re-enumerating devices while open must not flash the list. */}
          <Select.Popover className={NO_ANIMATION_CLASS}>
            <ListBox>
              {renderDeviceItems(displayOptions)}
            </ListBox>
          </Select.Popover>
        </Select>
        {selectedStatusDevice && (
          <div className="flex flex-wrap items-center gap-1.5" aria-label={t('audio.selectedDeviceStatus')}>
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-sm text-[10px] font-medium bg-default text-muted dark:bg-foreground dark:text-muted/50">
              {t(`audio.deviceCategory.${getAudioDeviceCategory(selectedStatusDevice)}`)}
            </span>
            {getAudioDeviceStatusBadges(selectedStatusDevice).map((badge) => (
              <span key={badge.key} className={getStatusBadgeClassName(badge.tone)}>
                {t(`audio.deviceStatus.${badge.key}`)}
              </span>
            ))}
          </div>
        )}
        {resolutionDescription && (
          <p className={`text-xs ${resolutionClassName}`}>
            {resolutionDescription}
          </p>
        )}
        {routeFailureReason && currentResolution?.status !== 'missing' && (
          <p className="text-xs text-danger">{routeFailureReason}</p>
        )}
      </>
    );

    const parameters = (
      <>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1">
            {sampleRateConfigurable ? (
              <>
                <Select
                  fullWidth
                  value={sampleRate.toString()}
                  onChange={(key) => {
                    if (key == null || Array.isArray(key)) return;
                    setSampleRate(parseInt(String(key), 10));
                  }}
                  isDisabled={saving}
                  aria-label={isInput ? t('audio.selectInputSampleRate') : t('audio.selectOutputSampleRate')}
                >
                  <Label>{t('audio.sampleRate')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {sampleOptions.values.map((value) => (
                        <ListBox.Item key={value.toString()} id={value.toString()} textValue={formatHertz(value)}>
                          {formatHertz(value)}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
                {renderOptionHint(sampleOptions.isFallback, sampleOptions.isCurrentUnsupported, false, 'sampleRate')}
              </>
            ) : renderFixedControl(t('audio.sampleRate'), formatHertz(sampleRate), isVirtual)}
          </div>

          <div className="space-y-1">
            {bufferSizeConfigurable ? (
              <>
                <Select
                  fullWidth
                  value={bufferSize.toString()}
                  onChange={(key) => {
                    if (key == null || Array.isArray(key)) return;
                    setBufferSize(parseInt(String(key), 10));
                  }}
                  isDisabled={saving}
                  aria-label={isInput ? t('audio.selectInputBufferSize') : t('audio.selectOutputBufferSize')}
                >
                  <Label>{t('audio.bufferSize')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {bufferOptions.values.map((value) => (
                        <ListBox.Item key={value.toString()} id={value.toString()} textValue={formatNumber(value)}>
                          {formatNumber(value)}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
                {renderOptionHint(bufferOptions.isFallback, bufferOptions.isCurrentUnsupported, false, 'bufferSize')}
              </>
            ) : renderFixedControl(t('audio.bufferSize'), formatNumber(bufferSize), isVirtual)}
          </div>
        </div>

        {!isInput && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              {sampleFormatConfigurable ? (
                <>
                  <Select
                    fullWidth
                    value={outputSampleFormat}
                    onChange={(key) => {
                      if (key == null || Array.isArray(key)) return;
                      setOutputSampleFormat(resolveOutputSampleFormat({ outputSampleFormat: key as AudioOutputSampleFormat }));
                    }}
                    isDisabled={saving}
                    aria-label={t('audio.selectOutputSampleFormat')}
                  >
                    <Label>{t('audio.outputSampleFormat')}</Label>
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {sampleFormatOptions.map((value) => (
                          <ListBox.Item key={value} id={value} textValue={t(`audio.outputSampleFormatOptions.${value}`)}>
                            {t(`audio.outputSampleFormatOptions.${value}`)}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                  <p className="text-xs text-muted/75">{t('audio.outputSampleFormatHint')}</p>
                </>
              ) : renderFixedControl(
                t('audio.outputSampleFormat'),
                t(`audio.outputSampleFormatOptions.${outputSampleFormat}`),
                isVirtual,
              )}
            </div>

            <div className="space-y-1">
              {channelModeConfigurable ? (
                <>
                  <Select
                    fullWidth
                    value={outputChannelMode}
                    onChange={(key) => {
                      if (key == null || Array.isArray(key)) return;
                      setOutputChannelMode(resolveOutputChannelMode({ outputChannelMode: key as AudioOutputChannelMode }));
                    }}
                    isDisabled={saving}
                    aria-label={t('audio.selectOutputChannelMode')}
                  >
                    <Label>{t('audio.outputChannelMode')}</Label>
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {channelModeOptions.map((value) => (
                          <ListBox.Item key={value} id={value} textValue={t(`audio.outputChannelModeOptions.${value}`)}>
                            {t(`audio.outputChannelModeOptions.${value}`)}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                  <p className="text-xs text-muted/75">{t('audio.outputChannelModeHint')}</p>
                </>
              ) : renderFixedControl(
                t('audio.outputChannelMode'),
                t(`audio.outputChannelModeOptions.${outputChannelMode}`),
                isVirtual,
              )}
            </div>
          </div>
        )}
      </>
    );

    if (part === 'device') return <div className="space-y-2">{devicePicker}</div>;
    if (part === 'params') {
      return (
        <div className="space-y-3">
          <h5 className="text-xs font-medium text-muted">
            {isInput ? t('audio.inputSectionTitle') : t('audio.outputSectionTitle')}
          </h5>
          {parameters}
        </div>
      );
    }
    return (
      <div className="space-y-3 rounded-xl border border-separator bg-surface p-4">
        <h4 className="text-sm font-semibold text-foreground">
          {isInput ? t('audio.inputSectionTitle') : t('audio.outputSectionTitle')}
        </h4>
        {devicePicker}
        {parameters}
      </div>
    );
  };

  const renderOptionHint = (
    isFallback: boolean,
    isCurrentUnsupported: boolean,
    isVirtual: boolean,
    kind: 'sampleRate' | 'bufferSize',
  ) => {
    if (isVirtual) {
      return <p className="text-xs text-accent">{t('audio.virtualAudioFixed')}</p>;
    }
    if (isCurrentUnsupported) {
      return <p className="text-xs text-warning">{t(kind === 'sampleRate' ? 'audio.sampleRateUnsupported' : 'audio.bufferSizeUnsupported')}</p>;
    }
    if (isFallback) {
      return <p className="text-xs text-muted/75">{t(kind === 'sampleRate' ? 'audio.sampleRateFallback' : 'audio.bufferSizeFallback')}</p>;
    }
    return <p className="text-xs text-muted/75">{t(kind === 'sampleRate' ? 'audio.sampleRateFromDevice' : 'audio.bufferSizeFromBackend')}</p>;
  };

  function renderFixedControl(label: string, value: string, isVirtual: boolean) {
    return (
      <div className="rounded-xl border border-separator bg-default-soft px-3 py-2.5">
        <div className="text-xs text-muted">{label}</div>
        <div className="mt-0.5 text-sm font-medium text-foreground">{value}</div>
        <div className="mt-1 text-xs text-muted/75">
          {isVirtual ? t('audio.virtualAudioFixed') : t('audio.deviceManagedFixed')}
        </div>
      </div>
    );
  }

  if (embedded) {
    const uniqueJoin = (values: string[]) => Array.from(new Set(values)).join(' / ');
    const parameterSummary = [
      uniqueJoin([formatHertz(inputSampleRate), formatHertz(outputSampleRate)]),
      `${t('audio.bufferShort')} ${uniqueJoin([formatNumber(inputBufferSize), formatNumber(outputBufferSize)])}`,
      t(`audio.outputChannelModeOptions.${outputChannelMode}`),
    ].join(' · ');
    return (
      <SettingsSection
        title={t('radioProfilePage.editor.audio')}
        description={t('radioProfilePage.editor.audioDesc')}
        actions={(
          <Button variant="ghost" size="sm" onPress={refreshDevices} isPending={refreshingDevices} isDisabled={saving || loading}>
            {refreshingDevices ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faRotateRight} />}
            {refreshingDevices ? t('audio.refreshing') : t('audio.refreshDevices')}
          </Button>
        )}
      >
        {(notice || error) && (
          <SettingsBlock>
            <div className="flex flex-col gap-2">
              {notice}
              {error && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content className="py-1">
                    <Alert.Description className="text-xs">{error}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
            </div>
          </SettingsBlock>
        )}
        {loading ? (
          <SettingsBlock>
            <div className="flex items-center gap-2 py-2 text-sm text-muted">
              <Spinner size="sm" />
              {t('audio.loading')}
            </div>
          </SettingsBlock>
        ) : (
          <>
            <SettingsBlock>
              <div className="grid items-start gap-4 md:grid-cols-2">
                {renderDirectionSection('input', 'device')}
                {renderDirectionSection('output', 'device')}
              </div>
            </SettingsBlock>
            <AdvancedItem title={t('audio.parametersTitle')} summary={parameterSummary}>
              {renderDirectionSection('input', 'params')}
              {renderDirectionSection('output', 'params')}
            </AdvancedItem>
          </>
        )}
      </SettingsSection>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <Spinner size="lg" />
          <p className="mt-4 text-muted">{t('audio.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('common.error')}</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {successMessage && (
        <Alert status="success">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('common.success')}</Alert.Title>
            <Alert.Description>{successMessage}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold">{t('audio.deviceConfig')}</h3>
          <Button
            variant="secondary"
            size="sm"
            onPress={refreshDevices}
            isPending={refreshingDevices}
            isDisabled={saving}
          >
            {refreshingDevices ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faRotateRight} />}
            {refreshingDevices ? t('audio.refreshing') : t('audio.refreshDevices')}
          </Button>
        </div>

        {renderDirectionSection('input')}
        {renderDirectionSection('output')}

        <div className="mt-6 p-4 bg-default-soft rounded-lg">
          <h4 className="text-sm font-medium text-foreground mb-2">{t('audio.settingsNote')}</h4>
          <ul className="text-xs text-muted space-y-1">
            <li>• {t('audio.noteInput')}</li>
            <li>• {t('audio.noteOutput')}</li>
            <li>• {t('audio.noteSampleRate')}</li>
            <li>• {t('audio.noteBuffer')}</li>
          </ul>
        </div>
      </div>
    </div>
  );
});

export function audioSettingsEqual(
  a: AudioDeviceSettingsType,
  b: AudioDeviceSettingsType | undefined,
): boolean {
  return (a.inputDeviceName || '') === (b?.inputDeviceName || '')
    && (a.outputDeviceName || '') === (b?.outputDeviceName || '')
    && (a.inputRouteKey || '') === (b?.inputRouteKey || '')
    && (a.outputRouteKey || '') === (b?.outputRouteKey || '')
    && (a.inputDeviceId || '') === (b?.inputDeviceId || '')
    && (a.outputDeviceId || '') === (b?.outputDeviceId || '')
    && (a.inputHardwareId || '') === (b?.inputHardwareId || '')
    && (a.outputHardwareId || '') === (b?.outputHardwareId || '')
    && a.inputSampleRate === resolveAudioSettingNumber(b, 'inputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE)
    && a.outputSampleRate === resolveAudioSettingNumber(b, 'outputSampleRate', 'sampleRate', DEFAULT_SAMPLE_RATE)
    && a.inputBufferSize === resolveAudioSettingNumber(b, 'inputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE)
    && a.outputBufferSize === resolveAudioSettingNumber(b, 'outputBufferSize', 'bufferSize', DEFAULT_BUFFER_SIZE)
    && resolveOutputSampleFormat(a) === resolveOutputSampleFormat(b)
    && resolveOutputChannelMode(a) === resolveOutputChannelMode(b);
}

function getStatusBadgeClassName(tone: 'default' | 'primary' | 'success' | 'warning' | 'danger'): string {
  const colorClass = {
    default: 'bg-default text-muted dark:bg-foreground dark:text-muted/50',
    primary: 'bg-accent-soft text-accent-soft-foreground dark:text-accent',
    success: 'bg-success-soft text-success-soft-foreground dark:text-success',
    warning: 'bg-warning-soft text-warning-soft-foreground dark:text-warning',
    danger: 'bg-danger-soft text-danger-soft-foreground dark:text-danger',
  }[tone];
  return `inline-flex items-center px-1.5 py-0.5 rounded-sm text-[10px] font-medium ${colorClass}`;
}

export function resolveOutputSampleFormat(settings: AudioDeviceSettingsType | undefined): AudioOutputSampleFormat {
  return settings?.outputSampleFormat === 'int16' ? 'int16' : DEFAULT_OUTPUT_SAMPLE_FORMAT;
}

export function resolveOutputChannelMode(settings: AudioDeviceSettingsType | undefined): AudioOutputChannelMode {
  const value = settings?.outputChannelMode;
  return value === 'left' || value === 'right' || value === 'both'
    ? value
    : DEFAULT_OUTPUT_CHANNEL_MODE;
}

function formatHertz(value: number): string {
  return `${formatNumber(value)} Hz`;
}

function formatNumber(value: number): string {
  return value.toLocaleString('en-US');
}
