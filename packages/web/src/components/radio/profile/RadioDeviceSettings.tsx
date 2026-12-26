import React, { useContext, useState, useEffect, forwardRef, useImperativeHandle, useRef } from 'react';
import { createLogger } from '../../../utils/logger';
import { localizeHamlibConfigText } from '../../../utils/hamlibConfigTextMap';

const logger = createLogger('RadioDeviceSettings');
import { useTranslation } from 'react-i18next';
import {
  Button,
  ComboBox,
  Description,
  Input,
  Label,
  ListBox,
  ListLayout,
  Select,
  Spinner,
  Switch,
  TextField,
  Virtualizer,
} from '@heroui/react';
import { ComboBoxStateContext } from 'react-aria-components/ComboBox';
import { api, ApiError } from '@tx5dr/core';
import { SCU_LAN10_MODELS, ScuLan10ConfigSchema, type ScuLan10Config } from '@tx5dr/contracts';
import type { CWKeyActiveLevel, DigitalModeRadioModePreference, HamlibConfig, HamlibConfigField, PttMethod, RigConfigSchemaResponse } from '@tx5dr/contracts';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircleCheck, faCircleExclamation, faRotateRight } from '@fortawesome/free-solid-svg-icons';
import { buildRadioTypeSelectionPatch, DEFAULT_DIGITAL_MODE_RADIO_MODE, DEFAULT_SCU_LAN10_CONFIG } from './profileDefaults';
import { AdvancedItem, ConnectionTypePicker, ConnectionTypeSummary, PresetChips, TxCompensationField } from './RadioSettingsParts';
import { SettingsBlock, SettingsSection } from '../../settings/SettingsLayout';

interface RigInfo {
  rigModel: number;
  mfgName: string;
  modelName: string;
}

interface PortInfo {
  path: string;
  friendlyName?: string;
  manufacturer?: string;
  serialNumber?: string;
  pnpId?: string;
  locationId?: string;
  vendorId?: string;
  productId?: string;
}

const HIDDEN_BACKEND_FIELD_NAMES = new Set([
  'async',
  'rig_pathname',
  'ptt_type',
  'ptt_pathname',
  'ptt_bitnum',
  'dcd_type',
  'dcd_pathname',
]);

const CONNECTION_FIELD_ORDER = [
  'serial_speed',
  'serial_data_bits',
  'serial_stop_bits',
  'serial_parity',
  'serial_handshake',
  'timeout',
] as const;

const CONNECTION_CONTROL_FIELD_ORDER = [
  'rts_state',
  'dtr_state',
] as const;

const ADVANCED_PRIORITY_FIELD_ORDER = [
  'retry',
  'write_delay',
  'post_write_delay',
  'post_ptt_delay',
  'poll_interval',
  'client',
] as const;

const MULTICAST_FIELD_ORDER = [
  'multicast_data_addr',
  'multicast_data_port',
  'multicast_cmd_addr',
  'multicast_cmd_port',
] as const;

const DIGITAL_MODE_RADIO_MODE_OPTIONS: DigitalModeRadioModePreference[] = ['none', 'usb', 'usb-data'];

// Keep picker popovers inside the field and narrow viewports. The radio model
// list is virtualized and otherwise grows to the available viewport width.
const PICKER_POPOVER_CLASS = 'w-(--trigger-width) max-w-[calc(100vw-1rem)]';

/** Open suggestions on click/tap without the focus-triggered open that lets a touch tap hit an option. */
function PickerInput(props: React.ComponentProps<typeof Input>) {
  const state = useContext(ComboBoxStateContext);

  return (
    <Input
      {...props}
      onClick={event => {
        props.onClick?.(event);
        if (!event.defaultPrevented) state?.open(null, 'manual');
      }}
    />
  );
}

const CONNECTION_FIELD_NAME_SET: ReadonlySet<string> = new Set([
  ...CONNECTION_FIELD_ORDER,
  ...CONNECTION_CONTROL_FIELD_ORDER,
] as const);
const MULTICAST_FIELD_NAME_SET: ReadonlySet<string> = new Set(MULTICAST_FIELD_ORDER);
const FIELD_ORDER = [
  ...CONNECTION_FIELD_ORDER,
  ...CONNECTION_CONTROL_FIELD_ORDER,
  ...ADVANCED_PRIORITY_FIELD_ORDER,
  ...MULTICAST_FIELD_ORDER,
] as const;

function formatApiErrorForSettings(
  error: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
  fallbackKey: string,
): string {
  if (error instanceof ApiError) {
    if (error.userMessageKey) {
      return t(error.userMessageKey, { ...(error.userMessageParams ?? {}), defaultValue: error.userMessage });
    }

    return t(`radio.testError.${error.code}`, { defaultValue: error.userMessage });
  }

  return error instanceof Error ? error.message : t(fallbackKey);
}

function normalizePortMetadata(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

function formatPnpIdForDisplay(pnpId: string | undefined): string | undefined {
  const normalized = normalizePortMetadata(pnpId);
  if (!normalized) return undefined;

  const basename = normalized.split(/[\\/]/).filter(Boolean).pop() ?? normalized;
  return basename
    .replace(/^usb-/i, '')
    .replace(/-if\d+-port\d+$/i, '')
    .replace(/-port\d+$/i, '')
    .replace(/_/g, ' ')
    .trim() || normalized;
}

function pushUniquePortDetail(details: string[], value: string | undefined): void {
  const normalized = normalizePortMetadata(value);
  if (!normalized) return;

  const alreadyIncluded = details.some((detail) => detail.toLowerCase() === normalized.toLowerCase());
  if (!alreadyIncluded) {
    details.push(normalized);
  }
}

function formatSerialPortDisplay(port: PortInfo): { title: string; details: string; searchText: string } {
  const friendlyName = normalizePortMetadata(port.friendlyName);
  const manufacturer = normalizePortMetadata(port.manufacturer);
  const pnpLabel = formatPnpIdForDisplay(port.pnpId);
  const title = port.path;

  const details: string[] = [];
  pushUniquePortDetail(details, friendlyName);
  pushUniquePortDetail(details, manufacturer);
  pushUniquePortDetail(details, pnpLabel);
  if (port.vendorId && port.productId) {
    pushUniquePortDetail(details, `VID:PID ${port.vendorId}:${port.productId}`);
  } else {
    pushUniquePortDetail(details, port.vendorId ? `VID ${port.vendorId}` : undefined);
    pushUniquePortDetail(details, port.productId ? `PID ${port.productId}` : undefined);
  }
  pushUniquePortDetail(details, port.serialNumber ? `SN ${port.serialNumber}` : undefined);
  pushUniquePortDetail(details, port.pnpId);

  const searchFields = [
    port.path,
    friendlyName,
    manufacturer,
    pnpLabel,
    port.pnpId,
    port.vendorId,
    port.productId,
    port.serialNumber,
    port.locationId,
  ];

  return {
    title,
    details: details.join(' · '),
    searchText: searchFields.filter(Boolean).join(' '),
  };
}

function serialPortMatchesInput(port: PortInfo | undefined, textValue: string, inputValue: string): boolean {
  const query = inputValue.trim().toLowerCase();
  if (!query) return true;

  const searchText = port
    ? formatSerialPortDisplay(port).searchText
    : textValue;

  return searchText.toLowerCase().includes(query);
}

function orderHamlibFields(fields: HamlibConfigField[]): HamlibConfigField[] {
  return [...fields].sort((left, right) => {
    const leftIndex = FIELD_ORDER.indexOf(left.name as typeof FIELD_ORDER[number]);
    const rightIndex = FIELD_ORDER.indexOf(right.name as typeof FIELD_ORDER[number]);

    const normalizedLeft = leftIndex === -1 ? Number.MAX_SAFE_INTEGER : leftIndex;
    const normalizedRight = rightIndex === -1 ? Number.MAX_SAFE_INTEGER : rightIndex;

    if (normalizedLeft !== normalizedRight) {
      return normalizedLeft - normalizedRight;
    }

    return left.name.localeCompare(right.name);
  });
}

function getFieldEffectiveDefaultValue(field: HamlibConfigField): string | undefined {
  return field.effectiveDefaultValue || field.defaultValue || undefined;
}

function formatFieldDefaultLabel(t: (key: string, options?: Record<string, unknown>) => string, field: HamlibConfigField): string | undefined {
  const effectiveDefaultValue = getFieldEffectiveDefaultValue(field);
  if (!effectiveDefaultValue) {
    return undefined;
  }

  if (field.type === 'checkbutton') {
    const normalized = effectiveDefaultValue.toLowerCase();
    const label = normalized === '1' || normalized === 'true'
      ? t('radio.toggleOn')
      : t('radio.toggleOff');
    return t('radio.defaultOption', { value: label });
  }

  return t('radio.defaultOption', { value: effectiveDefaultValue });
}

function buildFieldDescription(
  _t: (key: string, options?: Record<string, unknown>) => string,
  field: HamlibConfigField,
  tooltip: string | undefined,
): string | undefined {
  return tooltip || undefined;
}

export interface RadioDeviceSettingsRef {
  hasUnsavedChanges: () => boolean;
  save: () => Promise<void>;
}

interface RadioDeviceSettingsProps {
  onUnsavedChanges?: (hasChanges: boolean) => void;
  /** 受控模式：传入初始配置时不从 API 加载 */
  initialConfig?: HamlibConfig;
  /** 受控模式：配置变更回调 */
  onChange?: (config: HamlibConfig) => void;
  /** Inside a settings section that has its own title: drop the heading. */
  embedded?: boolean;
  /** The connection type was chosen before this form (the setup wizard): show it, do not offer it again. */
  typeLocked?: boolean;
  /** Rendered after transmit control and before the connection check, e.g. the audio devices. */
  afterTransmit?: React.ReactNode;
}

export const RadioDeviceSettings = forwardRef<RadioDeviceSettingsRef, RadioDeviceSettingsProps>(
  ({ onUnsavedChanges, initialConfig, onChange, embedded = false, typeLocked = false, afterTransmit }, ref) => {
  const { t, i18n } = useTranslation('settings');
  const isControlled = initialConfig !== undefined;
  const [config, setConfig] = useState<HamlibConfig>(initialConfig ?? { type: 'none' } as HamlibConfig);
  const [originalConfig, setOriginalConfig] = useState<HamlibConfig>(initialConfig ?? { type: 'none' } as HamlibConfig);
  const [rigs, setRigs] = useState<RigInfo[]>([]);
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [rigConfigSchema, setRigConfigSchema] = useState<RigConfigSchemaResponse | null>(null);
  const [_isSaving, setIsSaving] = useState(false);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  const [isTestingPTT, setIsTestingPTT] = useState(false);
  const [isTestingCW, setIsTestingCW] = useState(false);
  const [isRefreshingPorts, setIsRefreshingPorts] = useState(false);
  const [isLoadingRigConfigSchema, setIsLoadingRigConfigSchema] = useState(false);
  const [testResult, setTestResult] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const pendingEndpointKindResetRef = useRef<{
    previousEndpointKind: RigConfigSchemaResponse['endpointKind'] | null;
    rigModel: number;
  } | null>(null);

  const selectedRig = rigs.find((item) => item.rigModel === config.serial?.rigModel);
  const rigConfigFields = rigConfigSchema?.fields || [];
  const visibleRigConfigFields = orderHamlibFields(
    rigConfigFields.filter((field) => (
      field.type !== 'button' &&
      field.type !== 'binary' &&
      !HIDDEN_BACKEND_FIELD_NAMES.has(field.name)
    ))
  );
  const connectionRigConfigFields = visibleRigConfigFields.filter((field) => CONNECTION_FIELD_NAME_SET.has(field.name));
  const multicastRigConfigFields = visibleRigConfigFields.filter((field) => MULTICAST_FIELD_NAME_SET.has(field.name));
  const advancedRigConfigFields = visibleRigConfigFields.filter((field) => !CONNECTION_FIELD_NAME_SET.has(field.name) && !MULTICAST_FIELD_NAME_SET.has(field.name));
  const endpointKind = rigConfigSchema?.endpointKind;
  const usesNetworkEndpoint = endpointKind === 'network-address';
  const usesDevicePathEndpoint = endpointKind === 'device-path';
  const effectiveRigPath = config.serial?.backendConfig?.rig_pathname ?? config.serial?.path ?? '';
  const selectedSerialPort = ports.find((item) => item.path === effectiveRigPath);
  const selectedSerialPortDisplay = selectedSerialPort ? formatSerialPortDisplay(selectedSerialPort) : null;

    useEffect(() => {
      loadData();
    }, []);

    useEffect(() => {
      const rigModel = config.type === 'serial' ? config.serial?.rigModel : undefined;
      if (!rigModel) {
        setRigConfigSchema(null);
        return;
      }

      let cancelled = false;
      setIsLoadingRigConfigSchema(true);
      setRigConfigSchema(null);

      api.getRigConfigSchema(rigModel)
        .then((response) => {
          if (!cancelled) {
            setRigConfigSchema(response);

            const pendingReset = pendingEndpointKindResetRef.current;
            if (pendingReset && pendingReset.rigModel === rigModel) {
              pendingEndpointKindResetRef.current = null;

              if (pendingReset.previousEndpointKind && pendingReset.previousEndpointKind !== response.endpointKind) {
                setConfig((prev) => {
                  if (prev.type !== 'serial' || prev.serial?.rigModel !== rigModel) {
                    return prev;
                  }

                  const currentBackendConfig = prev.serial.backendConfig || {};
                  if (!prev.serial.path && !currentBackendConfig.rig_pathname) {
                    return prev;
                  }

                  const nextBackendConfig = { ...currentBackendConfig };
                  delete nextBackendConfig.rig_pathname;

                  const next = {
                    ...prev,
                    serial: {
                      ...prev.serial,
                      path: '',
                      serialNumber: undefined,
                      backendConfig: nextBackendConfig,
                    },
                  };
                  onChange?.(next);
                  return next;
                });
              }
            }
          }
        })
        .catch((error) => {
          logger.error('Failed to load rig config schema:', error);
          if (!cancelled) {
            setRigConfigSchema(null);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setIsLoadingRigConfigSchema(false);
          }
        });

      return () => {
        cancelled = true;
      };
    }, [config.type, config.serial?.rigModel, onChange]);

    const loadData = async () => {
      if (isControlled) {
        // 受控模式：只加载 rigs 和 ports 列表，不加载配置
        const [rigList, portList] = await Promise.all([
          api.getSupportedRigs(),
          api.getSerialPorts(),
        ]);
        setRigs(rigList.rigs || []);
        setPorts(portList.ports || []);
      } else {
        const [cfg, rigList, portList] = await Promise.all([
          api.getRadioConfig(),
          api.getSupportedRigs(),
          api.getSerialPorts(),
        ]);
        setConfig(cfg.config);
        setOriginalConfig(cfg.config);
        setRigs(rigList.rigs || []);
        setPorts(portList.ports || []);
      }
    };

    // 刷新串口列表
    const refreshPorts = async () => {
      setIsRefreshingPorts(true);
      try {
        const portList = await api.getSerialPorts();
        setPorts(portList.ports || []);
      } catch (error) {
        logger.error('Failed to refresh serial port list:', error);
      } finally {
        setIsRefreshingPorts(false);
      }
    };

    // 检查是否有未保存的更改
    const hasUnsavedChanges = () => {
      return JSON.stringify(config) !== JSON.stringify(originalConfig);
    };

    // 暴露方法给父组件
    useImperativeHandle(ref, () => ({
      hasUnsavedChanges,
      save: async () => {
        setIsSaving(true);
        try {
          await api.updateRadioConfig(config);
          setOriginalConfig({ ...config });
          onUnsavedChanges?.(false);
        } finally {
          setIsSaving(false);
        }
      },
    }), [config, originalConfig, onUnsavedChanges]);

    // 监听设置变化
    useEffect(() => {
      const hasChanges = hasUnsavedChanges();
      onUnsavedChanges?.(hasChanges);
    }, [config, originalConfig, onUnsavedChanges]);


      // 更新配置
  const updateConfig = (updates: Partial<HamlibConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...updates };
      onChange?.(next);
      return next;
    });
    // 清除之前的测试结果
    setTestResult(null);
  };

  const updateTciConfig = (updates: Partial<NonNullable<HamlibConfig['tci']>>) => {
    updateConfig({
      tci: {
        host: '127.0.0.1',
        port: 40001,
        dialect: 'auto',
        autoDiscoverPorts: true,
        receiver: 0,
        trx: 0,
        vfo: 0,
        audioEnabled: true,
        audioSampleRate: 12000,
        ...config.tci,
        ...updates,
      },
    });
  };

  const updateSpectrumConfig = (speed?: number) => {
    setConfig((prev) => {
      const nextSpectrum = speed === undefined ? undefined : { ...(prev.spectrum || {}), speed };
      const next = {
        ...prev,
        spectrum: nextSpectrum,
      };
      onChange?.(next);
      return next;
    });
    setTestResult(null);
  };

  // 更新 Hamlib backend 配置
  const updateBackendConfig = (name: string, value?: string) => {
    setConfig((prev) => {
      const prevSerial = prev.serial;
      const backendConfig = { ...(prevSerial?.backendConfig || {}) };

      if (!value) {
        delete backendConfig[name];
      } else {
        backendConfig[name] = value;
      }

      const path = name === 'rig_pathname'
        ? (value || '')
        : (prevSerial?.path ?? backendConfig.rig_pathname ?? '');

      // rig_pathname 被改为非枚举端口的值时清除 serialNumber，
      // 避免陈旧序列号在连接时被解析到其他 USB 设备
      const serialNumber = name === 'rig_pathname'
        ? ports.find((port) => port.path === path)?.serialNumber
        : prevSerial?.serialNumber;

      const next = {
        ...prev,
        serial: {
          path,
          serialNumber,
          rigModel: prevSerial?.rigModel ?? 0,
          serialConfig: prevSerial?.serialConfig,
          backendConfig,
        }
      };
      onChange?.(next);
      return next;
    });
    // 清除之前的测试结果
    setTestResult(null);
  };

  const getBackendValue = (name: string): string => {
    if (name === 'rig_pathname') {
      return config.serial?.backendConfig?.rig_pathname ?? config.serial?.path ?? '';
    }
    return config.serial?.backendConfig?.[name] ?? '';
  };

  const renderHamlibConfigField = (field: HamlibConfigField) => {
    const currentValue = getBackendValue(field.name);
    const effectiveDefaultValue = getFieldEffectiveDefaultValue(field);
    const defaultLabel = formatFieldDefaultLabel(t, field);
    const localizedTooltip = localizeHamlibConfigText(field.tooltip, 'tooltip', i18n.language);
    const description = buildFieldDescription(t, field, localizedTooltip);
    const label = localizeHamlibConfigText(field.label, 'label', i18n.language) || field.name;

    if (field.name.endsWith('pathname')) {
      return (
        // Device paths accept free text: ports are suggestions, not the only valid values.
        <ComboBox
          key={field.name}
          fullWidth
          variant="secondary"
          menuTrigger="input"
          allowsCustomValue
          inputValue={currentValue}
          selectedKey={currentValue || null}
          onInputChange={value => updateBackendConfig(field.name, value || undefined)}
          onSelectionChange={selectedKey => {
            if (selectedKey !== null) {
              updateBackendConfig(field.name, String(selectedKey) || undefined);
            }
          }}
          defaultItems={ports}
        >
          <Label>{label}</Label>
          <ComboBox.InputGroup>
            <PickerInput placeholder={effectiveDefaultValue || undefined} />
            <ComboBox.Trigger />
          </ComboBox.InputGroup>
          {description && <Description>{description}</Description>}
          <ComboBox.Popover className={PICKER_POPOVER_CLASS}>
            <ListBox>
              {(item: PortInfo) => (
                <ListBox.Item id={item.path} textValue={item.path} className="min-w-0">
                  <span className="min-w-0 break-words">{item.path}</span>
                </ListBox.Item>
              )}
            </ListBox>
          </ComboBox.Popover>
        </ComboBox>
      );
    }

    if (field.type === 'combo' && field.options?.length) {
      const items = [
        ...(defaultLabel ? [{ key: '__default__', label: defaultLabel }] : []),
        ...field.options.map((option) => ({ key: option, label: option })),
      ];
      return (
        <Select
          key={field.name}
          fullWidth
          variant="secondary"
          value={currentValue || null}
          onChange={key => {
            if (key == null || Array.isArray(key)) return;
            const value = String(key);
            updateBackendConfig(field.name, value === '__default__' ? undefined : (value || undefined));
          }}
          placeholder={defaultLabel}
        >
          <Label>{label}</Label>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          {description && <Description>{description}</Description>}
          <Select.Popover>
            <ListBox items={items}>
              {(item) => (
                <ListBox.Item id={item.key} textValue={item.label}>
                  {item.label}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              )}
            </ListBox>
          </Select.Popover>
        </Select>
      );
    }

    if (field.type === 'checkbutton') {
      const items = [
        ...(defaultLabel ? [{ key: '__default__', label: defaultLabel }] : []),
        { key: '1', label: t('radio.toggleOn') },
        { key: '0', label: t('radio.toggleOff') },
      ];
      return (
        <Select
          key={field.name}
          fullWidth
          variant="secondary"
          value={currentValue || null}
          onChange={key => {
            if (key == null || Array.isArray(key)) return;
            const value = String(key);
            if (value === '__default__' || !value) {
              updateBackendConfig(field.name, undefined);
              return;
            }
            updateBackendConfig(field.name, value === '1' ? '1' : '0');
          }}
          placeholder={defaultLabel}
        >
          <Label>{label}</Label>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          {description && <Description>{description}</Description>}
          <Select.Popover>
            <ListBox items={items}>
              {(item) => (
                <ListBox.Item id={item.key} textValue={item.label}>
                  {item.label}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              )}
            </ListBox>
          </Select.Popover>
        </Select>
      );
    }

    const isNumeric = field.type === 'numeric' || field.type === 'int';

    return (
      <TextField
        key={field.name}
        type={isNumeric ? 'number' : field.name.toLowerCase().includes('password') ? 'password' : 'text'}
        value={currentValue}
        onChange={value => updateBackendConfig(field.name, value || undefined)}
      >
        <Label>{label}</Label>
        <Input
          min={field.numeric?.min !== undefined ? String(field.numeric.min) : undefined}
          max={field.numeric?.max !== undefined ? String(field.numeric.max) : undefined}
          step={field.numeric?.step !== undefined ? String(field.numeric.step) : undefined}
          placeholder={effectiveDefaultValue || undefined}
        />
        {description && <Description>{description}</Description>}
      </TextField>
    );
  };

  // 测试连接
  const handleTestConnection = async () => {
    if (config.type === 'none') {
      setTestResult({ type: 'error', message: t('radio.noRadioNoTest') });
      return;
    }

    setIsTestingConnection(true);
    setTestResult(null);

    try {
      const response = await api.testRadio(config);
      if (response.success) {
        const details = response.details;
        const identity = details?.dialect
          ? [details.device, details.protocolName, details.protocolVersion, details.dialect, details.endpoint]
              .filter(value => typeof value === 'string' && value.trim())
              .join(' / ')
          : '';
        const success = t('radio.testConnectionSuccess');
        setTestResult({ type: 'success', message: identity ? `${success} ${identity}` : success });
      } else {
        setTestResult({ type: 'error', message: response.message || t('radio.testConnectionFailed') });
      }
    } catch (error) {
      setTestResult({
        type: 'error',
        message: formatApiErrorForSettings(error, t, 'radio.testConnectionFailedCheck'),
      });
    } finally {
      setIsTestingConnection(false);
    }
  };

  // 测试PTT
  const handleTestPTT = async () => {
    setIsTestingPTT(true);
    setTestResult(null);

    try {
      const response = await api.testPTT(config);
      if (response.success) {
        setTestResult({ type: 'success', message: t('radio.testPTTSuccess') });
      } else {
        setTestResult({ type: 'error', message: response.message || t('radio.testPTTFailed') });
      }
    } catch (error) {
      setTestResult({
        type: 'error',
        message: error instanceof Error ? error.message : t('radio.testPTTFailedCheck')
      });
    } finally {
      setIsTestingPTT(false);
    }
  };

  // 测试 CW 键控端口
  const handleTestCWKeyer = async () => {
    if (!config.cwKeyPort?.trim()) {
      setTestResult({ type: 'error', message: t('radio.cwKeyPortRequired') });
      return;
    }

    setIsTestingCW(true);
    setTestResult(null);

    try {
      const response = await api.testCWKeyer(config);
      if (response.success) {
        setTestResult({ type: 'success', message: t('radio.testCWSuccess') });
      } else {
        setTestResult({ type: 'error', message: response.message || t('radio.testCWFailed') });
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const messageKey = error.userMessageKey?.startsWith('settings:')
          ? error.userMessageKey.slice('settings:'.length)
          : error.userMessageKey;
        setTestResult({
          type: 'error',
          message: messageKey
            ? t(messageKey, { ...(error.userMessageParams ?? {}), defaultValue: error.userMessage })
            : error.userMessage,
        });
        return;
      }
      setTestResult({
        type: 'error',
        message: error instanceof Error ? error.message : t('radio.testCWFailedCheck')
      });
    } finally {
      setIsTestingCW(false);
    }
  };

    const isBusy = isTestingConnection || isTestingPTT || isTestingCW;

    /** A serial port picker that also accepts a typed path: the list only suggests ports. */
    const renderPortComboBox = (props: {
      label: string;
      value: string | undefined;
      placeholder: string;
      description?: string;
      onChange: (value: string | undefined) => void;
    }) => (
      <ComboBox
        fullWidth
        className="min-w-0"
        variant="secondary"
        menuTrigger="input"
        allowsCustomValue
        inputValue={props.value || ''}
        selectedKey={props.value || null}
        onInputChange={value => props.onChange(value || undefined)}
        onSelectionChange={key => {
          if (key !== null) props.onChange(String(key) || undefined);
        }}
        defaultItems={ports}
      >
        <Label>{props.label}</Label>
        <ComboBox.InputGroup>
          <PickerInput placeholder={props.placeholder} />
          <ComboBox.Trigger />
        </ComboBox.InputGroup>
        {props.description && <Description>{props.description}</Description>}
        <ComboBox.Popover className={PICKER_POPOVER_CLASS}>
          <ListBox>
            {(item: PortInfo) => (
              <ListBox.Item id={item.path} textValue={item.path} className="min-w-0">
                <span className="min-w-0 break-words">{item.path}</span>
              </ListBox.Item>
            )}
          </ListBox>
        </ComboBox.Popover>
      </ComboBox>
    );

    const renderSwitchRow = (props: { label: string; description?: string; isSelected: boolean; isDisabled?: boolean; onChange: (value: boolean) => void }) => (
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{props.label}</p>
          {props.description && <p className="mt-0.5 text-xs leading-5 text-muted">{props.description}</p>}
        </div>
        <Switch isSelected={props.isSelected} isDisabled={props.isDisabled} onChange={props.onChange} aria-label={props.label}>
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
      </div>
    );

    const updateSerialPath = (path: string) => {
      updateConfig({
        serial: {
          path,
          serialNumber: ports.find((port) => port.path === path)?.serialNumber,
          rigModel: config.serial?.rigModel ?? 0,
          serialConfig: config.serial?.serialConfig,
          backendConfig: {
            ...(config.serial?.backendConfig || {}),
            rig_pathname: path,
          },
        },
      });
    };

    const scu = config.scuLan10 ?? DEFAULT_SCU_LAN10_CONFIG;
    const updateScu = (patch: Partial<ScuLan10Config>) => updateConfig({ scuLan10: { ...scu, ...patch } });
    const validScu = config.type !== 'scu-lan10' || ScuLan10ConfigSchema.safeParse(scu).success;

    const updateIcomWlan = (updates: Partial<NonNullable<HamlibConfig['icomWlan']>>) => {
      updateConfig({
        icomWlan: {
          ip: config.icomWlan?.ip ?? '',
          port: config.icomWlan?.port ?? 50001,
          dataMode: config.icomWlan?.dataMode ?? false,
          userName: config.icomWlan?.userName,
          password: config.icomWlan?.password,
          ...updates,
        },
      });
    };

    // ---- Connection: the fields a connection type cannot do without ----

    const renderRigModelField = () => (
      <ComboBox
        fullWidth
        className="min-w-0"
        variant="secondary"
        menuTrigger="input"
        selectedKey={config.serial?.rigModel ? String(config.serial.rigModel) : null}
        onSelectionChange={selectedKey => {
          if (!selectedKey) return;
          logger.debug('Radio model selected:', selectedKey);
          const nextRigModel = Number(selectedKey);
          const currentRigModel = config.serial?.rigModel;
          const rigPath = config.serial?.backendConfig?.rig_pathname ?? config.serial?.path ?? '';

          if (currentRigModel && currentRigModel !== nextRigModel) {
            pendingEndpointKindResetRef.current = {
              previousEndpointKind: endpointKind ?? null,
              rigModel: nextRigModel,
            };
          }

          updateConfig({
            serial: {
              path: rigPath,
              serialNumber: ports.find((port) => port.path === rigPath)?.serialNumber,
              rigModel: nextRigModel,
              serialConfig: config.serial?.serialConfig,
              backendConfig: rigPath ? { rig_pathname: rigPath } : {},
            },
          });
        }}
        defaultItems={rigs}
      >
        <Label>{t('radio.rigModel')}</Label>
        <ComboBox.InputGroup>
          <PickerInput placeholder={t('radio.rigModelPlaceholder')} />
          <ComboBox.Trigger />
        </ComboBox.InputGroup>
        <ComboBox.Popover className={PICKER_POPOVER_CLASS}>
          {/* Hamlib lists hundreds of models: render only the visible rows. */}
          <Virtualizer layout={ListLayout} layoutOptions={{ rowHeight: 36 }}>
            <ListBox className="max-h-80 overflow-y-auto">
              {(item: RigInfo) => (
                <ListBox.Item id={String(item.rigModel)} textValue={`${item.mfgName} ${item.modelName}`} className="min-w-0">
                  <div className="flex w-full min-w-0 items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm">{item.mfgName} {item.modelName}</span>
                    <span className="shrink-0 text-xs text-muted/75">ID: {item.rigModel}</span>
                  </div>
                </ListBox.Item>
              )}
            </ListBox>
          </Virtualizer>
        </ComboBox.Popover>
      </ComboBox>
    );

    const renderSerialEndpointField = () => {
      if (!config.serial?.rigModel || (isLoadingRigConfigSchema && !rigConfigSchema)) {
        return (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium text-muted">{t('radio.serialPort')}</span>
            <p className="flex min-h-9 items-center rounded-xl bg-default-soft px-3 text-xs text-muted">
              {config.serial?.rigModel ? t('radio.loadingRigConfigSchema') : t('radio.selectRigModelBeforeEndpoint')}
            </p>
          </div>
        );
      }

      if (usesNetworkEndpoint || usesDevicePathEndpoint) {
        return (
          <TextField className="min-w-0" value={effectiveRigPath} onChange={updateSerialPath}>
            <Label>{usesNetworkEndpoint ? t('radio.backendEndpoint') : t('radio.deviceEndpoint')}</Label>
            <Input placeholder={usesNetworkEndpoint ? t('radio.backendEndpointPlaceholder') : t('radio.deviceEndpointPlaceholder')} />
            <Description>
              {usesNetworkEndpoint
                ? (selectedRig ? t('radio.backendEndpointDesc', { model: `${selectedRig.mfgName} ${selectedRig.modelName}` }) : t('radio.backendEndpointDescGeneric'))
                : t('radio.deviceEndpointDesc')}
            </Description>
          </TextField>
        );
      }

      return (
        <ComboBox
          fullWidth
          className="min-w-0"
          variant="secondary"
          menuTrigger="input"
          allowsCustomValue
          inputValue={effectiveRigPath}
          selectedKey={effectiveRigPath || null}
          onInputChange={updateSerialPath}
          onSelectionChange={selectedKey => {
            if (selectedKey !== null) updateSerialPath(String(selectedKey));
          }}
          defaultItems={ports}
          defaultFilter={(textValue, inputValue) => (
            serialPortMatchesInput(ports.find((port) => port.path === textValue), textValue, inputValue)
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <Label>{t('radio.serialPort')}</Label>
            {/* A plain button: inside the combo box a HeroUI Button would act as its trigger. */}
            <button
              type="button"
              onClick={() => { void refreshPorts(); }}
              disabled={isRefreshingPorts}
              className="inline-flex items-center gap-1 rounded-md text-xs text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
            >
              <FontAwesomeIcon icon={faRotateRight} className={isRefreshingPorts ? 'animate-spin' : undefined} aria-hidden="true" />
              {t('radio.refreshPortsTooltip')}
            </button>
          </div>
          <ComboBox.InputGroup>
            <PickerInput placeholder={t('radio.serialPortPlaceholder')} />
            <ComboBox.Trigger />
          </ComboBox.InputGroup>
          {selectedSerialPortDisplay?.details && <Description>{selectedSerialPortDisplay.details}</Description>}
          <ComboBox.Popover className={PICKER_POPOVER_CLASS}>
            <ListBox>
              {(item: PortInfo) => {
                const display = formatSerialPortDisplay(item);
                return (
                  <ListBox.Item id={item.path} textValue={item.path} className="min-w-0">
                    <div className="flex min-w-0 flex-col gap-0.5 py-0.5">
                      <span className="break-words text-sm">{display.title}</span>
                      {display.details && <span className="break-words text-xs text-muted/75">{display.details}</span>}
                    </div>
                  </ListBox.Item>
                );
              }}
            </ListBox>
          </ComboBox.Popover>
        </ComboBox>
      );
    };

    const renderRequiredFields = () => {
      switch (config.type) {
        case 'serial':
          return (
            <SettingsBlock>
              <div className="grid grid-cols-1 items-start gap-4 [&>*]:min-w-0 md:grid-cols-2">
                {renderRigModelField()}
                {renderSerialEndpointField()}
              </div>
            </SettingsBlock>
          );
        case 'network':
          return (
            <SettingsBlock>
              <div className="grid grid-cols-1 items-start gap-4 [&>*]:min-w-0 sm:grid-cols-[1fr_10rem]">
                <TextField
                  value={config.network?.host || ''}
                  onChange={value => updateConfig({ network: { host: value, port: config.network?.port ?? 4532 } })}
                >
                  <Label>{t('radio.host')}</Label>
                  <Input placeholder="localhost" />
                </TextField>
                <TextField
                  type="number"
                  value={String(config.network?.port ?? '')}
                  onChange={value => updateConfig({ network: { host: config.network?.host ?? 'localhost', port: Number(value) } })}
                >
                  <Label>{t('radio.port')}</Label>
                  <Input placeholder="4532" />
                </TextField>
              </div>
            </SettingsBlock>
          );
        case 'scu-lan10':
          return (
            <SettingsBlock>
              <div className="grid items-start gap-4 sm:grid-cols-2">
                <TextField value={scu.ip} onChange={ip => updateScu({ ip: ip.trim() })}>
                  <Label>{t('radio.scuIp')}</Label>
                  <Input placeholder="192.168.1.100" />
                </TextField>
                <Select fullWidth variant="secondary" value={scu.model} onChange={key => {
                  const model = SCU_LAN10_MODELS.find(value => key === value);
                  if (model) updateScu({ model });
                }}>
                  <Label>{t('radio.scuModel')}</Label>
                  <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {SCU_LAN10_MODELS.map(model => (
                        <ListBox.Item key={model} id={model} textValue={model}>{model}<ListBox.ItemIndicator /></ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
                <TextField value={scu.userName} onChange={userName => updateScu({ userName })}>
                  <Label>{t('radio.username')}</Label>
                  <Input maxLength={32} autoComplete="off" />
                </TextField>
                <TextField type="password" value={scu.password} onChange={password => updateScu({ password })}>
                  <Label>{t('radio.password')}</Label>
                  <Input maxLength={32} autoComplete="new-password" />
                </TextField>
              </div>
              <p className="mt-2 text-xs text-muted">{t('radio.scuHint')}</p>
              {!validScu && <p className="mt-1 text-xs text-muted">{t('radio.scuInvalid')}</p>}
            </SettingsBlock>
          );
        case 'icom-wlan':
          return (
            <SettingsBlock>
              <div className="grid grid-cols-1 items-start gap-4 [&>*]:min-w-0 sm:grid-cols-[1fr_10rem]">
                <TextField value={config.icomWlan?.ip || ''} onChange={value => updateIcomWlan({ ip: value })}>
                  <Label>{t('radio.ipAddress')}</Label>
                  <Input placeholder="192.168.1.100" />
                </TextField>
                <TextField type="number" value={String(config.icomWlan?.port ?? '')} onChange={value => updateIcomWlan({ port: Number(value) })}>
                  <Label>{t('radio.port')}</Label>
                  <Input placeholder="50001" />
                </TextField>
                <TextField value={config.icomWlan?.userName || ''} onChange={value => updateIcomWlan({ userName: value })}>
                  <Label>{t('radio.username')}</Label>
                  <Input placeholder="admin" />
                </TextField>
                <TextField type="password" value={config.icomWlan?.password || ''} onChange={value => updateIcomWlan({ password: value })}>
                  <Label>{t('radio.password')}</Label>
                  <Input placeholder={t('radio.password')} />
                </TextField>
              </div>
            </SettingsBlock>
          );
        case 'tci':
          return (
            <SettingsBlock>
              <div className="grid grid-cols-1 items-start gap-4 [&>*]:min-w-0 sm:grid-cols-[1fr_10rem]">
                <TextField value={config.tci?.host || ''} onChange={value => updateTciConfig({ host: value })}>
                  <Label>{t('radio.host')}</Label>
                  <Input placeholder="127.0.0.1" />
                </TextField>
                <TextField type="number" value={String(config.tci?.port ?? '')} onChange={value => updateTciConfig({ port: Number(value) })}>
                  <Label>{t('radio.port')}</Label>
                  <Input placeholder="40001" />
                </TextField>
              </div>
              <p className="mt-2 text-xs leading-5 text-muted">{t('radio.tipTci')}</p>
            </SettingsBlock>
          );
        case 'none':
        default:
          return null;
      }
    };

    // ---- Connection: optional details, folded ----

    const backendValueSummary = (fields: HamlibConfigField[]) => {
      const set = fields.filter((field) => getBackendValue(field.name));
      return set.length > 0
        ? set.map((field) => getBackendValue(field.name)).join(' · ')
        : t('radio.modelDefaults');
    };

    const renderHamlibConnectionParams = () => {
      if (config.type !== 'serial' || !config.serial?.rigModel || connectionRigConfigFields.length === 0) return null;
      return (
        <AdvancedItem
          title={t('radio.connectionParamsTitle')}
          summary={backendValueSummary(connectionRigConfigFields)}
          modified={connectionRigConfigFields.some((field) => getBackendValue(field.name))}
        >
          <p className="text-xs leading-5 text-muted">{t('radio.connectionParamsDesc')}</p>
          <div className="grid grid-cols-1 gap-3 [&>*]:min-w-0 md:grid-cols-2">
            {connectionRigConfigFields.map((field) => renderHamlibConfigField(field))}
          </div>
        </AdvancedItem>
      );
    };

    const TCI_DIALECTS: ReadonlyArray<readonly [string, string]> = [
      ['auto', t('radio.tciDialectAuto')],
      ['expertsdr-1.4', 'ExpertSDR / TCI 1.4'],
      ['expertsdr-1.5-1.8', 'ExpertSDR / TCI 1.5-1.8'],
      ['expertsdr3-1.9-2.0', 'ExpertSDR3 / TCI 1.9-2.0'],
      ['aethersdr-1.5', 'AetherSDR'],
      ['thetis-2.0', 'Thetis'],
      ['generic-observed', 'Generic observed'],
    ];

    const renderTciOptions = () => {
      if (config.type !== 'tci') return null;
      const dialect = config.tci?.dialect === 'expertsdr-1.9-2.0' ? 'expertsdr3-1.9-2.0' : config.tci?.dialect ?? 'auto';
      const dialectLabel = TCI_DIALECTS.find(([key]) => key === dialect)?.[1] ?? dialect;
      const audioEnabled = config.tci?.audioEnabled ?? true;
      const modified = dialect !== 'auto'
        || Boolean(config.tci?.url)
        || (config.tci?.autoDiscoverPorts ?? true) === false
        || Boolean(config.tci?.receiver || config.tci?.trx || config.tci?.vfo)
        || !audioEnabled
        || (config.tci?.audioSampleRate ?? 12000) !== 12000;
      return (
        <AdvancedItem
          title={t('radio.tciOptions')}
          summary={`${dialectLabel} · ${audioEnabled ? t('radio.tciAudioOn') : t('radio.tciAudioOff')}`}
          modified={modified}
        >
          <div className="grid grid-cols-1 items-start gap-4 [&>*]:min-w-0 sm:grid-cols-2">
            <Select
              fullWidth
              variant="secondary"
              value={dialect}
              onChange={key => {
                if (key == null || Array.isArray(key)) return;
                updateTciConfig({ dialect: String(key) as NonNullable<HamlibConfig['tci']>['dialect'] });
              }}
            >
              <Label>{t('radio.tciDialect')}</Label>
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {TCI_DIALECTS.map(([key, label]) => (
                    <ListBox.Item key={key} id={key} textValue={label}>{label}<ListBox.ItemIndicator /></ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
            <TextField value={config.tci?.url ?? ''} onChange={value => updateTciConfig({ url: value.trim() || undefined })}>
              <Label>{t('radio.tciUrl')}</Label>
              <Input placeholder="ws://127.0.0.1:50001/" />
            </TextField>
          </div>
          {renderSwitchRow({
            label: t('radio.tciAutoDiscoverPorts'),
            description: t('radio.tciAutoDiscoverPortsDesc'),
            isSelected: config.tci?.autoDiscoverPorts ?? true,
            isDisabled: Boolean(config.tci?.url),
            onChange: autoDiscoverPorts => updateTciConfig({ autoDiscoverPorts }),
          })}
          <div className="grid grid-cols-3 gap-3">
            <TextField type="number" value={String(config.tci?.receiver ?? 0)} onChange={value => updateTciConfig({ receiver: Number(value) })}>
              <Label>{t('radio.tciReceiver')}</Label>
              <Input min="0" />
            </TextField>
            <TextField type="number" value={String(config.tci?.trx ?? 0)} onChange={value => updateTciConfig({ trx: Number(value) })}>
              <Label>{t('radio.tciTrx')}</Label>
              <Input min="0" />
            </TextField>
            <TextField type="number" value={String(config.tci?.vfo ?? 0)} onChange={value => updateTciConfig({ vfo: Number(value) })}>
              <Label>{t('radio.tciVfo')}</Label>
              <Input min="0" />
            </TextField>
          </div>
          {renderSwitchRow({
            label: t('radio.tciAudioEnabled'),
            description: t('radio.tciAudioEnabledDesc'),
            isSelected: audioEnabled,
            onChange: enabled => updateTciConfig({ audioEnabled: enabled }),
          })}
          <Select
            fullWidth
            variant="secondary"
            className="sm:max-w-xs"
            value={String(config.tci?.audioSampleRate ?? 12000)}
            onChange={key => {
              if (key == null || Array.isArray(key)) return;
              updateTciConfig({ audioSampleRate: Number(key) });
            }}
          >
            <Label>{t('radio.tciAudioSampleRate')}</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {[8000, 12000, 24000, 48000].map(rate => (
                  <ListBox.Item key={String(rate)} id={String(rate)} textValue={`${rate.toLocaleString()} Hz`}>
                    {rate.toLocaleString()} Hz
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
        </AdvancedItem>
      );
    };

    // ---- Transmit control ----

    const usesPtt = config.type === 'serial' || config.type === 'network' || config.type === 'none';

    const renderPttConfig = () => {
      const currentMethod = config.pttMethod || (config.type === 'none' ? 'none' : 'cat');
      const isNetwork = config.type === 'network';
      const isNoRadio = config.type === 'none';
      const options: Array<{ id: PttMethod; label: string; description: string; disabled?: boolean }> = [
        ...(isNoRadio ? [] : [{ id: 'cat' as const, label: t('radio.pttCat'), description: t('radio.pttCatDesc') }]),
        { id: 'vox', label: t('radio.pttVox'), description: t('radio.pttVoxDesc') },
        { id: 'dtr', label: isNetwork ? t('radio.pttDtrDisabled') : t('radio.pttDtr'), description: t('radio.pttDtrRtsDesc'), disabled: isNetwork },
        { id: 'rts', label: isNetwork ? t('radio.pttRtsDisabled') : t('radio.pttRts'), description: t('radio.pttDtrRtsDesc'), disabled: isNetwork },
        { id: 'none', label: t('radio.pttNone'), description: t('radio.pttNoneDesc') },
      ];

      return (
        <SettingsBlock>
          <div className="grid grid-cols-1 items-start gap-4 [&>*]:min-w-0 md:grid-cols-2">
            <Select
              fullWidth
              variant="secondary"
              value={currentMethod}
              onChange={key => {
                if (key == null || Array.isArray(key)) return;
                const method = key as PttMethod;
                if (method === 'none' || method === 'cat' || method === 'vox') {
                  updateConfig({ pttMethod: method, pttPort: undefined });
                } else {
                  updateConfig({ pttMethod: method });
                }
              }}
            >
              <Label>{t('radio.pttMethod')}</Label>
              <Select.Trigger>
                {/* The selected option's name only; its description is for the list. */}
                <Select.Value>{({ selectedText }) => selectedText}</Select.Value>
                <Select.Indicator />
              </Select.Trigger>
              <Description>{options.find((option) => option.id === currentMethod)?.description}</Description>
              <Select.Popover>
                <ListBox>
                  {options.map((option) => (
                    <ListBox.Item key={option.id} id={option.id} textValue={option.label} isDisabled={option.disabled}>
                      <div className="flex min-w-0 flex-col py-0.5">
                        <span className="text-sm">{option.label}</span>
                        <span className="text-xs text-muted">{option.description}</span>
                      </div>
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
            {(currentMethod === 'dtr' || currentMethod === 'rts') && renderPortComboBox({
              label: t('radio.pttPort'),
              value: config.pttPort,
              placeholder: t('radio.pttPortPlaceholder'),
              description: t('radio.pttPortDesc'),
              onChange: value => updateConfig({ pttPort: value }),
            })}
          </div>
        </SettingsBlock>
      );
    };

    // ---- Check: does this configuration reach the radio and key it? ----

    const canTestConnection = (() => {
      switch (config.type) {
        case 'serial': return Boolean(effectiveRigPath && config.serial?.rigModel);
        case 'network': return Boolean(config.network?.host && config.network?.port);
        case 'scu-lan10': return validScu;
        case 'icom-wlan': return Boolean(config.icomWlan?.ip && config.icomWlan?.port && config.icomWlan?.userName && config.icomWlan?.password);
        case 'tci': return Boolean(config.tci?.host && config.tci?.port);
        default: return false;
      }
    })();
    const pttIsVox = (config.type === 'serial' || config.type === 'network') && config.pttMethod === 'vox';

    const renderCheck = () => {
      if (config.type === 'none') return null;
      return (
        <SettingsSection title={t('radio.checkSection')} description={t('radio.checkSectionDesc')}>
          <SettingsBlock>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onPress={handleTestConnection} isPending={isTestingConnection} isDisabled={!canTestConnection || isBusy}>
                {isTestingConnection && <Spinner size="sm" color="current" />}
                {isTestingConnection ? t('radio.testingConnection') : t('radio.testConnection')}
              </Button>
              <Button size="sm" variant="tertiary" onPress={handleTestPTT} isPending={isTestingPTT} isDisabled={!canTestConnection || pttIsVox || isBusy}>
                {isTestingPTT && <Spinner size="sm" color="current" />}
                {pttIsVox ? t('radio.voxNoTest') : isTestingPTT ? t('radio.testingPTT') : t('radio.testPTT')}
              </Button>
              {!canTestConnection && <span className="text-xs text-muted">{t('radio.checkNeedsFields')}</span>}
            </div>
            {testResult && (
              <p className={`mt-3 flex items-start gap-2 text-sm ${testResult.type === 'success' ? 'text-success' : 'text-danger'}`}>
                <FontAwesomeIcon icon={testResult.type === 'success' ? faCircleCheck : faCircleExclamation} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{testResult.message}</span>
              </p>
            )}
          </SettingsBlock>
        </SettingsSection>
      );
    };

    // ---- Advanced: every item has a working default ----

    const compensationPresets = (() => {
      switch (config.type) {
        case 'serial':
          return [
            { value: 0, label: '0 ms' },
            { value: 10, label: `10 ms · ${t('radio.fast')}` },
            { value: 20, label: `20 ms · ${t('radio.recommended')}` },
            { value: 50, label: `50 ms · ${t('radio.legacy')}` },
          ];
        case 'network':
        case 'scu-lan10':
        case 'icom-wlan':
          return [
            { value: 0, label: '0 ms' },
            { value: 50, label: `50 ms · ${t('radio.wired')}` },
            { value: 100, label: `100 ms · ${t('radio.recommended')}` },
            { value: 200, label: `200 ms · ${t('radio.wireless')}` },
          ];
        default:
          return [{ value: 0, label: '0 ms' }];
      }
    })();

    const hamlibExecutionLabel = (config.hamlibExecutionMode ?? 'process') === 'process'
      ? t('radio.hamlibExecutionProcess')
      : t('radio.hamlibExecutionInProcess');
    const hamlibExtraFields = [...advancedRigConfigFields, ...multicastRigConfigFields];

    const renderAdvanced = () => {
      const compensation = config.transmitCompensationMs || 0;
      const digitalMode = config.digitalModeRadioMode ?? 'none';
      const fakeFrequency = Boolean(config.fakeFrequency?.enabled);
      const usesCompensation = config.type !== 'tci';
      const usesHamlib = config.type === 'serial' || config.type === 'network';

      return (
        <SettingsSection title={t('radio.advancedSection')} description={t('radio.advancedSectionDesc')}>
          {config.type === 'scu-lan10' && (
            <AdvancedItem title={t('radio.scuOptions')} summary={`${scu.controlPort} / ${scu.catPort} / ${scu.audioPort} / ${scu.scopePort}`}>
              <div className="grid gap-3 sm:grid-cols-3">
                {([['controlPort', 'scuControlPort'], ['catPort', 'scuCatPort'], ['audioPort', 'scuAudioPort'], ['scopePort', 'scuScopePort']] as const).map(([field, label]) => (
                  <TextField key={field} type="number" value={String(scu[field] || '')}
                    onChange={value => updateScu({ [field]: Number(value) })}>
                    <Label>{t(`radio.${label}`)}</Label>
                    <Input min="49990" max="50009" />
                  </TextField>
                ))}
              </div>
              <TextField type="number" value={String(scu.sendBufferMs || '')}
                onChange={value => updateScu({ sendBufferMs: Number(value) })}>
                <Label>{t('radio.scuBuffer')}</Label>
                <Input min="100" max="1000" step="100" />
              </TextField>
              {renderSwitchRow({
                label: t('radio.scuRedundancy'), description: t('radio.scuRedundancyHint'),
                isSelected: scu.redundantAudio, onChange: redundantAudio => updateScu({ redundantAudio }),
              })}
            </AdvancedItem>
          )}
          {usesCompensation && (
            <AdvancedItem title={t('radio.txCompensation')} summary={`${compensation} ms`} modified={compensation !== 0}>
              <TxCompensationField
                value={compensation}
                presets={compensationPresets}
                onChange={ms => updateConfig({ transmitCompensationMs: ms })}
              />
            </AdvancedItem>
          )}

          {config.type !== 'none' && (
          <AdvancedItem
            title={t('radio.digitalModeRadioModeTitle')}
            summary={t(`radio.digitalModeRadioModeOptions.${digitalMode}`)}
            modified={digitalMode !== DEFAULT_DIGITAL_MODE_RADIO_MODE[config.type]}
          >
            <Select
              fullWidth
              variant="secondary"
              className="sm:max-w-xs"
              value={digitalMode}
              onChange={(key) => {
                if (key == null || Array.isArray(key)) return;
                updateConfig({ digitalModeRadioMode: key as DigitalModeRadioModePreference });
              }}
            >
              <Label>{t('radio.digitalModeRadioModeLabel')}</Label>
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Description>{t('radio.digitalModeRadioModeDesc')}</Description>
              <Select.Popover>
                <ListBox>
                  {DIGITAL_MODE_RADIO_MODE_OPTIONS.map((option) => (
                    <ListBox.Item key={option} id={option} textValue={t(`radio.digitalModeRadioModeOptions.${option}`)}>
                      {t(`radio.digitalModeRadioModeOptions.${option}`)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          </AdvancedItem>
          )}

          {config.type !== 'none' && (
            <AdvancedItem
              title={t('radio.fakeFrequencyTitle')}
              summary={fakeFrequency ? t('radio.toggleOn') : t('radio.toggleOff')}
              modified={fakeFrequency}
            >
              {renderSwitchRow({
                label: t('radio.fakeFrequencyTitle'),
                description: t('radio.fakeFrequencyDesc'),
                isSelected: fakeFrequency,
                onChange: enabled => updateConfig({ fakeFrequency: { enabled } }),
              })}
            </AdvancedItem>
          )}

          {usesPtt && (
            <AdvancedItem
              title={t('radio.cwKeyerSection')}
              summary={config.cwKeyPort || t('radio.notSet')}
              modified={Boolean(config.cwKeyPort)}
            >
              <p className="text-xs leading-5 text-muted">{t('radio.cwKeyerSectionDesc')}</p>
              {renderPortComboBox({
                label: t('radio.cwKeyPort'),
                value: config.cwKeyPort,
                placeholder: t('radio.cwKeyPortPlaceholder'),
                description: t('radio.cwKeyPortDesc'),
                onChange: value => updateConfig({ cwKeyPort: value }),
              })}
              <div className="grid grid-cols-1 items-start gap-4 [&>*]:min-w-0 sm:grid-cols-2">
                <Select
                  fullWidth
                  variant="secondary"
                  value={config.cwKeyMethod || 'dtr'}
                  onChange={key => {
                    if (key !== 'dtr' && key !== 'rts') return;
                    updateConfig({ cwKeyMethod: key });
                  }}
                >
                  <Label>{t('radio.cwKeyMethod')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Description>{t('radio.cwKeyMethodDesc')}</Description>
                  <Select.Popover>
                    <ListBox>
                      <ListBox.Item id="dtr" textValue="DTR">DTR<ListBox.ItemIndicator /></ListBox.Item>
                      <ListBox.Item id="rts" textValue="RTS">RTS<ListBox.ItemIndicator /></ListBox.Item>
                    </ListBox>
                  </Select.Popover>
                </Select>
                <Select
                  fullWidth
                  variant="secondary"
                  value={config.cwKeyActiveLevel || 'high'}
                  onChange={key => {
                    if (key !== 'high' && key !== 'low') return;
                    updateConfig({ cwKeyActiveLevel: key as CWKeyActiveLevel });
                  }}
                >
                  <Label>{t('radio.cwKeyActiveLevel')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Description>{t('radio.cwKeyActiveLevelDesc')}</Description>
                  <Select.Popover>
                    <ListBox>
                      <ListBox.Item id="high" textValue={t('radio.cwKeyActiveHigh')}>{t('radio.cwKeyActiveHigh')}<ListBox.ItemIndicator /></ListBox.Item>
                      <ListBox.Item id="low" textValue={t('radio.cwKeyActiveLow')}>{t('radio.cwKeyActiveLow')}<ListBox.ItemIndicator /></ListBox.Item>
                    </ListBox>
                  </Select.Popover>
                </Select>
              </div>
              <div>
                <Button
                  size="sm"
                  variant="tertiary"
                  onPress={handleTestCWKeyer}
                  isPending={isTestingCW}
                  isDisabled={!config.cwKeyPort?.trim() || isBusy}
                >
                  {isTestingCW && <Spinner size="sm" color="current" />}
                  {isTestingCW ? t('radio.testingCW') : t('radio.testCW')}
                </Button>
              </div>
            </AdvancedItem>
          )}

          {config.type === 'serial' && (
            <AdvancedItem
              title={t('radio.spectrumSpeed')}
              summary={config.spectrum?.speed !== undefined ? String(config.spectrum.speed) : t('radio.defaultValueShort')}
              modified={config.spectrum?.speed !== undefined}
            >
              <p className="text-xs leading-5 text-muted">{t('radio.spectrumSpeedHint', { value: 10 })}</p>
              <TextField
                type="number"
                value={config.spectrum?.speed?.toString() ?? ''}
                onChange={value => {
                  const rawValue = value.trim();
                  if (rawValue === '') {
                    updateSpectrumConfig(undefined);
                    return;
                  }
                  const speed = Number.parseInt(rawValue, 10);
                  updateSpectrumConfig(Number.isFinite(speed) ? speed : undefined);
                }}
                className="w-40"
              >
                <Label>{t('radio.spectrumSpeedValue')}</Label>
                <Input min="0" max="255" placeholder={t('radio.spectrumSpeedPlaceholder')} />
              </TextField>
              <PresetChips
                presets={[
                  { value: undefined, label: t('radio.spectrumSpeedUseDefault') },
                  { value: 5, label: '5' },
                  { value: 10, label: `10 · ${t('radio.recommended')}` },
                  { value: 20, label: '20' },
                ]}
                current={config.spectrum?.speed}
                onSelect={updateSpectrumConfig}
              />
            </AdvancedItem>
          )}

          {config.type === 'serial' && hamlibExtraFields.length > 0 && (
            <AdvancedItem
              title={t('radio.hamlibParamsTitle')}
              summary={hamlibExtraFields.some((field) => getBackendValue(field.name)) ? backendValueSummary(hamlibExtraFields) : t('radio.modelDefaults')}
              modified={hamlibExtraFields.some((field) => getBackendValue(field.name))}
            >
              <p className="text-xs leading-5 text-muted">{t('radio.backendAdvancedDesc')}</p>
              {advancedRigConfigFields.length > 0 && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {advancedRigConfigFields.map((field) => renderHamlibConfigField(field))}
                </div>
              )}
              {multicastRigConfigFields.length > 0 && (
                <>
                  <p className="pt-2 text-xs font-medium text-foreground">{t('radio.multicastParamsTitle')}</p>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {multicastRigConfigFields.map((field) => renderHamlibConfigField(field))}
                  </div>
                </>
              )}
            </AdvancedItem>
          )}

          {usesHamlib && (
            <AdvancedItem
              title={t('radio.hamlibExecutionMode')}
              summary={hamlibExecutionLabel}
              modified={(config.hamlibExecutionMode ?? 'process') !== 'process'}
            >
              <Select
                fullWidth
                variant="secondary"
                className="sm:max-w-xs"
                isDisabled={isBusy}
                value={config.hamlibExecutionMode ?? 'process'}
                onChange={key => {
                  if (key === 'process' || key === 'in-process') updateConfig({ hamlibExecutionMode: key });
                }}
                aria-label={t('radio.hamlibExecutionMode')}
              >
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Description>{t('radio.hamlibExecutionModeDesc')}</Description>
                <Select.Popover>
                  <ListBox>
                    <ListBox.Item id="process" textValue={t('radio.hamlibExecutionProcess')}>
                      {t('radio.hamlibExecutionProcess')}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                    <ListBox.Item id="in-process" textValue={t('radio.hamlibExecutionInProcess')}>
                      {t('radio.hamlibExecutionInProcess')}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  </ListBox>
                </Select.Popover>
              </Select>
            </AdvancedItem>
          )}
        </SettingsSection>
      );
    };

    const selectRadioType = (type: HamlibConfig['type']) => {
      const patch = buildRadioTypeSelectionPatch(config, type);
      if (config.type === 'scu-lan10' && type !== config.type && !validScu) patch.scuLan10 = undefined;
      updateConfig(patch);
    };

    // Order follows the task: connect, then transmit, then sound, then check, then fine-tune.
    return (
      <div className="flex flex-col gap-6">
        {!embedded && (
          <div>
            <h3 className="mb-2 text-xl font-bold text-foreground">{t('radio.pageTitle')}</h3>
            <p className="text-muted">{t('radio.pageDescription')}</p>
          </div>
        )}

        <SettingsSection title={t('radio.connectionSection')}>
          <SettingsBlock>
            {typeLocked
              ? <ConnectionTypeSummary value={config.type} />
              : <ConnectionTypePicker value={config.type} onChange={selectRadioType} />}
          </SettingsBlock>
          {renderRequiredFields()}
          {renderHamlibConnectionParams()}
          {renderTciOptions()}
        </SettingsSection>

        {usesPtt && (
          <SettingsSection
            title={t('radio.transmitSection')}
            description={config.type === 'none' ? t('radio.noneDesc') : undefined}
          >
            {renderPttConfig()}
          </SettingsSection>
        )}

        {afterTransmit}

        {renderCheck()}

        {renderAdvanced()}
      </div>
    );
  }
);

RadioDeviceSettings.displayName = 'RadioDeviceSettings';
