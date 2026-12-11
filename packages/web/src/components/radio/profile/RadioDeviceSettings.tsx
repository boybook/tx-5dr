import React, { useState, useEffect, forwardRef, useImperativeHandle, useRef } from 'react';
import { createLogger } from '../../../utils/logger';
import { localizeHamlibConfigText } from '../../../utils/hamlibConfigTextMap';

const logger = createLogger('RadioDeviceSettings');
import { useTranslation } from 'react-i18next';
import {
  Accordion,
  Button,
  Card,
  Chip,
  ComboBox,
  Description,
  Input,
  InputGroup,
  Label,
  ListBox,
  ListLayout,
  Select,
  Separator,
  Spinner,
  Switch,
  Tabs,
  TextField,
  Tooltip,
  Virtualizer,
} from '@heroui/react';
import { api, ApiError } from '@tx5dr/core';
import type { CWKeyActiveLevel, DigitalModeRadioModePreference, HamlibConfig, HamlibConfigField, PttMethod, RigConfigSchemaResponse } from '@tx5dr/contracts';
import { buildRadioTypeSelectionPatch } from './profileDefaults';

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
  /** Inside a settings section that has its own title: drop the heading and the unsaved-changes note. */
  embedded?: boolean;
}

export const RadioDeviceSettings = forwardRef<RadioDeviceSettingsRef, RadioDeviceSettingsProps>(
  ({ onUnsavedChanges, initialConfig, onChange, embedded = false }, ref) => {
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
  const usesSerialPortEndpoint = endpointKind === 'serial-port';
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

  const renderDigitalModeRadioModePreference = () => (
    <Card className="p-0 gap-0 shadow-none border border-separator bg-surface">
      <Card.Content className="space-y-3 p-4">
        <div>
          <h4 className="font-semibold text-foreground">{t('radio.digitalModeRadioModeTitle')}</h4>
          <p className="text-sm text-muted">{t('radio.digitalModeRadioModeDesc')}</p>
        </div>
        <Select
          fullWidth
          variant="secondary"
          value={config.digitalModeRadioMode ?? 'none'}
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
      </Card.Content>
    </Card>
  );

  const renderFakeFrequencyToggle = () => (
    <Card className="p-0 gap-0 shadow-none border border-separator bg-surface">
      <Card.Content className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1">
            <h4 className="font-semibold text-foreground">{t('radio.fakeFrequencyTitle')}</h4>
            <p className="text-sm text-muted">{t('radio.fakeFrequencyDesc')}</p>
          </div>
          <Switch
            isSelected={!!config.fakeFrequency?.enabled}
            onChange={(enabled) => updateConfig({ fakeFrequency: { enabled } })}
            aria-label={t('radio.fakeFrequencyTitle')}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
        </div>
      </Card.Content>
    </Card>
  );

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
            <Input placeholder={effectiveDefaultValue || undefined} />
            <ComboBox.Trigger />
          </ComboBox.InputGroup>
          {description && <Description>{description}</Description>}
          <ComboBox.Popover>
            <ListBox>
              {(item: PortInfo) => (
                <ListBox.Item id={item.path} textValue={item.path}>
                  {item.path}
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
        setTestResult({ type: 'success', message: response.message || t('radio.testConnectionSuccess') });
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

    const renderHamlibExecutionMode = () => (
      <Select
        fullWidth
        variant="secondary"
        isDisabled={isTestingConnection || isTestingPTT || isTestingCW}
        value={config.hamlibExecutionMode ?? 'process'}
        onChange={key => {
          if (key === 'process' || key === 'in-process') updateConfig({ hamlibExecutionMode: key });
        }}
      >
        <Label>{t('radio.hamlibExecutionMode')}</Label>
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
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
    );

    // 渲染 PTT 配置区块
    const renderPttConfig = () => {
      const currentMethod = config.pttMethod || (config.type === 'none' ? 'none' : 'cat');
      const isNetwork = config.type === 'network';
      const isNoRadio = config.type === 'none';

      return (
        <div className="space-y-3">
          <h5 className="text-sm font-medium text-foreground">{t('radio.pttSection')}</h5>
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
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item id="none" textValue={t('radio.pttNone')}>{t('radio.pttNone')}<ListBox.ItemIndicator /></ListBox.Item>
                {/* Ternaries keep a flat item list: the collection rejects a bare `false` child. */}
                {isNoRadio ? null : <ListBox.Item id="cat" textValue={t('radio.pttCat')}>{t('radio.pttCat')}<ListBox.ItemIndicator /></ListBox.Item>}
                <ListBox.Item id="vox" textValue={t('radio.pttVox')}>{t('radio.pttVox')}<ListBox.ItemIndicator /></ListBox.Item>
                {isNetwork ? (
                  <ListBox.Item id="dtr" textValue={t('radio.pttDtrDisabled')} isDisabled>{t('radio.pttDtrDisabled')}</ListBox.Item>
                ) : (
                  <ListBox.Item id="dtr" textValue={t('radio.pttDtr')}>{t('radio.pttDtr')}<ListBox.ItemIndicator /></ListBox.Item>
                )}
                {isNetwork ? (
                  <ListBox.Item id="rts" textValue={t('radio.pttRtsDisabled')} isDisabled>{t('radio.pttRtsDisabled')}</ListBox.Item>
                ) : (
                  <ListBox.Item id="rts" textValue={t('radio.pttRts')}>{t('radio.pttRts')}<ListBox.ItemIndicator /></ListBox.Item>
                )}
              </ListBox>
            </Select.Popover>
          </Select>

          {/* 仅 DTR/RTS 时显示独立 PTT 串口选择（支持手动输入） */}
          {(currentMethod === 'dtr' || currentMethod === 'rts') && (
            <ComboBox
              fullWidth
              variant="secondary"
              allowsCustomValue
              inputValue={config.pttPort || ''}
              selectedKey={config.pttPort || null}
              onInputChange={value => {
                updateConfig({ pttPort: value || undefined });
              }}
              onSelectionChange={key => {
                if (key !== null) {
                  updateConfig({ pttPort: String(key) || undefined });
                }
              }}
              defaultItems={ports}
            >
              <Label>{t('radio.pttPort')}</Label>
              <ComboBox.InputGroup>
                <Input placeholder={t('radio.pttPortPlaceholder')} />
                <ComboBox.Trigger />
              </ComboBox.InputGroup>
              <Description>{t('radio.pttPortDesc')}</Description>
              <ComboBox.Popover>
                <ListBox>
                  {(item: PortInfo) => (
                    <ListBox.Item id={item.path} textValue={item.path}>
                      {item.path}
                    </ListBox.Item>
                  )}
                </ListBox>
              </ComboBox.Popover>
            </ComboBox>
          )}

          <div className="text-xs text-muted/75 space-y-1 bg-default-soft p-3 rounded-lg">
            <p className="font-medium">{t('radio.pttMethodNote')}</p>
            <p>• <strong>{t('radio.pttNone')}</strong>：{t('radio.pttNoneDesc')}</p>
            {!isNoRadio && <p>• <strong>CAT</strong>：{t('radio.pttCatDesc')}</p>}
            <p>• <strong>VOX</strong>：{t('radio.pttVoxDesc')}</p>
            <p>• <strong>DTR/RTS</strong>：{t('radio.pttDtrRtsDesc')}</p>
          </div>
        </div>
      );
    };

    // 渲染 CW 键控端口配置区块（串口、网络及无电台独立键控模式）
    const renderCWKeyerPortConfig = () => {
      const cwKeyMethod = config.cwKeyMethod || 'dtr';
      const cwKeyActiveLevel: CWKeyActiveLevel = config.cwKeyActiveLevel || 'high';

      return (
        <div className="space-y-3">
          <h5 className="text-sm font-medium text-foreground">{t('radio.cwKeyerSection')}</h5>
          <p className="text-xs text-muted">{t('radio.cwKeyerSectionDesc')}</p>

          <ComboBox
            fullWidth
            variant="secondary"
            allowsCustomValue
            inputValue={config.cwKeyPort || ''}
            selectedKey={config.cwKeyPort || null}
            onInputChange={value => {
              updateConfig({ cwKeyPort: value || undefined });
            }}
            onSelectionChange={key => {
              if (key !== null) {
                updateConfig({ cwKeyPort: String(key) || undefined });
              }
            }}
            defaultItems={ports}
          >
            <Label>{t('radio.cwKeyPort')}</Label>
            <ComboBox.InputGroup>
              <Input placeholder={t('radio.cwKeyPortPlaceholder')} />
              <ComboBox.Trigger />
            </ComboBox.InputGroup>
            <Description>{t('radio.cwKeyPortDesc')}</Description>
            <ComboBox.Popover>
              <ListBox>
                {(item: PortInfo) => (
                  <ListBox.Item id={item.path} textValue={item.path}>
                    {item.path}
                  </ListBox.Item>
                )}
              </ListBox>
            </ComboBox.Popover>
          </ComboBox>

          <Select
            fullWidth
            variant="secondary"
            value={cwKeyMethod}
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
            value={cwKeyActiveLevel}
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

          <Button
            size="sm"
            variant="tertiary"
            onPress={handleTestCWKeyer}
            isPending={isTestingCW}
            isDisabled={!config.cwKeyPort?.trim() || isTestingConnection || isTestingPTT}
          >
            {isTestingCW && <Spinner size="sm" color="current" />}
            {isTestingCW ? t('radio.testingCW') : t('radio.testCW')}
          </Button>
        </div>
      );
    };

    const selectRadioType = (type: HamlibConfig['type']) => {
      updateConfig(buildRadioTypeSelectionPatch(config, type));
    };

    // 渲染配置内容
    const renderConfigContent = () => {
      switch (config.type) {
        case 'network':
          return (
            <Card className="p-0 gap-0 shadow-none border border-separator bg-surface">
              <Card.Content className="space-y-4 p-4">
                {renderHamlibExecutionMode()}
                <h4 className="font-semibold text-foreground">{t('radio.networkTitle')}</h4>
                <p className="text-sm text-muted">{t('radio.networkDesc')}</p>
                <Separator />
                <div className="space-y-4">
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
                  <Separator />
                  {renderPttConfig()}
                  <Separator />
                  {renderCWKeyerPortConfig()}
                  <Separator />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={handleTestConnection}
                      isPending={isTestingConnection}
                      isDisabled={!config.network?.host || !config.network?.port || isTestingPTT}
                    >
                      {isTestingConnection && <Spinner size="sm" color="current" />}
                      {isTestingConnection ? t('radio.testingConnection') : t('radio.testConnection')}
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={handleTestPTT}
                      isPending={isTestingPTT}
                      isDisabled={!config.network?.host || !config.network?.port || config.pttMethod === 'vox' || isTestingConnection}
                    >
                      {isTestingPTT && <Spinner size="sm" color="current" />}
                      {config.pttMethod === 'vox' ? t('radio.voxNoTest') : isTestingPTT ? t('radio.testingPTT') : t('radio.testPTT')}
                    </Button>
                  </div>
                  {testResult && (
                    <Chip
                      color={testResult.type === 'success' ? 'success' : 'danger'}
                      variant="soft"
                      className="w-full"
                    >
                      <Chip.Label>{testResult.message}</Chip.Label>
                    </Chip>
                  )}

                <div className="space-y-3">
                    <h5 className="text-sm font-medium text-foreground">
                      ⏱️ {t('radio.txCompensation')}
                    </h5>
                    <p className="text-xs text-muted">
                      {t('radio.txCompensationNetworkDesc')}
                    </p>

                    <div className="flex items-center gap-3">
                      <TextField
                        type="number"
                        value={(config.transmitCompensationMs || 0).toString()}
                        onChange={value => {
                          const ms = parseInt(value) || 0;
                          updateConfig({ transmitCompensationMs: ms });
                        }}
                        className="w-40"
                      >
                        <Label>{t('radio.compensationValue')}</Label>
                        <InputGroup>
                          <InputGroup.Input min="-1000" max="1000" />
                          <InputGroup.Suffix>ms</InputGroup.Suffix>
                        </InputGroup>
                      </TextField>
                    </div>

                    <div className="flex gap-2 flex-wrap">
                      <Chip
                        size="sm"
                        variant="soft"
                        color="default"
                        onClick={() => updateConfig({ transmitCompensationMs: 0 })}
                        className="cursor-pointer hover:bg-default-hover"
                      >
                        <Chip.Label>0ms</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="accent"
                        onClick={() => updateConfig({ transmitCompensationMs: 50 })}
                        className="cursor-pointer hover:bg-accent-soft"
                      >
                        <Chip.Label>50ms（{t('radio.wired')}）</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="accent"
                        onClick={() => updateConfig({ transmitCompensationMs: 100 })}
                        className="cursor-pointer hover:bg-accent-soft"
                      >
                        <Chip.Label>100ms（{t('radio.recommended')}）</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="accent"
                        onClick={() => updateConfig({ transmitCompensationMs: 200 })}
                        className="cursor-pointer hover:bg-accent-soft"
                      >
                        <Chip.Label>200ms（{t('radio.wireless')}）</Chip.Label>
                      </Chip>
                    </div>

                    <div className="text-xs text-muted/75 space-y-1 bg-default-soft p-3 rounded-lg">
                      <p className="font-medium">💡 {t('radio.usageTips')}</p>
                      <p>• {t('radio.tipWiredNetwork')}</p>
                      <p>• {t('radio.tipWirelessNetwork')}</p>
                      <p>• {t('radio.tipRemoteControl')}</p>
                      <p className="text-danger-soft-foreground font-semibold">⚠️ {t('radio.tipLargeWarning')}</p>
                      <p>• {t('radio.tipAdjustByStats')}</p>
                    </div>
                  </div>
                </div>
              </Card.Content>
            </Card>
          );
        case 'serial':
          return (
            <Card className="p-0 gap-0 shadow-none border border-separator bg-surface">
              <Card.Content className="space-y-4 p-4">
                {renderHamlibExecutionMode()}
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-foreground">{t('radio.serialTitle')}</h4>
                  {usesSerialPortEndpoint && (
                    <Tooltip>
                      <Button
                        size="sm"
                        variant="ghost"
                        isIconOnly
                        onPress={refreshPorts}
                        isPending={isRefreshingPorts}
                        aria-label={t('radio.refreshPortsTooltip')}
                      >
                        {isRefreshingPorts ? <Spinner size="sm" color="current" /> : '↻'}
                      </Button>
                      <Tooltip.Content placement="left">{t('radio.refreshPortsTooltip')}</Tooltip.Content>
                    </Tooltip>
                  )}
                </div>
                <p className="text-sm text-muted">
                  {usesNetworkEndpoint
                    ? t('radio.backendEndpointModeDesc')
                    : usesDevicePathEndpoint
                      ? t('radio.deviceEndpointModeDesc')
                      : t('radio.serialDesc')}
                </p>
                <Separator />
                <div className="space-y-4">
                  <ComboBox
                    fullWidth
                    variant="secondary"
                    selectedKey={config.serial?.rigModel ? String(config.serial.rigModel) : null}
                    onSelectionChange={selectedKey => {
                      if (selectedKey) {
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
                          }
                        });
                      }
                    }}
                    defaultItems={rigs}
                  >
                    <Label>{t('radio.rigModel')}</Label>
                    <ComboBox.InputGroup>
                      <Input placeholder={t('radio.rigModelPlaceholder')} />
                      <ComboBox.Trigger />
                    </ComboBox.InputGroup>
                    <ComboBox.Popover>
                      {/* Hamlib lists hundreds of models: render only the visible rows. */}
                      <Virtualizer layout={ListLayout} layoutOptions={{ rowHeight: 36 }}>
                        <ListBox className="max-h-80 overflow-y-auto">
                          {(item: RigInfo) => (
                            <ListBox.Item id={String(item.rigModel)} textValue={`${item.mfgName} ${item.modelName}`}>
                              <div className="flex w-full justify-between items-center gap-2">
                                <span className="text-sm">{item.mfgName} {item.modelName}</span>
                                <span className="text-xs text-muted/75">ID: {item.rigModel}</span>
                              </div>
                            </ListBox.Item>
                          )}
                        </ListBox>
                      </Virtualizer>
                    </ComboBox.Popover>
                  </ComboBox>
                  {!config.serial?.rigModel ? (
                    <div className="text-xs text-muted/75 bg-default-soft p-3 rounded-lg">
                      {t('radio.selectRigModelBeforeEndpoint')}
                    </div>
                  ) : isLoadingRigConfigSchema && !rigConfigSchema ? (
                    <div className="text-xs text-muted/75 bg-default-soft p-3 rounded-lg">
                      {t('radio.loadingRigConfigSchema')}
                    </div>
                  ) : usesNetworkEndpoint ? (
                    <TextField
                      value={effectiveRigPath}
                      onChange={value => {
                        updateConfig({
                          serial: {
                            path: value,
                            serialNumber: ports.find((port) => port.path === value)?.serialNumber,
                            rigModel: config.serial?.rigModel ?? 0,
                            serialConfig: config.serial?.serialConfig,
                            backendConfig: {
                              ...(config.serial?.backendConfig || {}),
                              rig_pathname: value,
                            },
                          }
                        });
                      }}
                    >
                      <Label>{t('radio.backendEndpoint')}</Label>
                      <Input placeholder={t('radio.backendEndpointPlaceholder')} />
                      <Description>{selectedRig ? t('radio.backendEndpointDesc', { model: `${selectedRig.mfgName} ${selectedRig.modelName}` }) : t('radio.backendEndpointDescGeneric')}</Description>
                    </TextField>
                  ) : usesDevicePathEndpoint ? (
                    <TextField
                      value={effectiveRigPath}
                      onChange={value => {
                        updateConfig({
                          serial: {
                            path: value,
                            serialNumber: ports.find((port) => port.path === value)?.serialNumber,
                            rigModel: config.serial?.rigModel ?? 0,
                            serialConfig: config.serial?.serialConfig,
                            backendConfig: {
                              ...(config.serial?.backendConfig || {}),
                              rig_pathname: value,
                            },
                          }
                        });
                      }}
                    >
                      <Label>{t('radio.deviceEndpoint')}</Label>
                      <Input placeholder={t('radio.deviceEndpointPlaceholder')} />
                      <Description>{t('radio.deviceEndpointDesc')}</Description>
                    </TextField>
                  ) : (
                    // Free input is required: the port list only suggests paths.
                    <ComboBox
                      fullWidth
                      variant="secondary"
                      allowsCustomValue
                      inputValue={effectiveRigPath}
                      selectedKey={effectiveRigPath || null}
                      onInputChange={value => {
                        updateConfig({
                          serial: {
                            path: value,
                            serialNumber: ports.find((port) => port.path === value)?.serialNumber,
                            rigModel: config.serial?.rigModel ?? 0,
                            serialConfig: config.serial?.serialConfig,
                            backendConfig: {
                              ...(config.serial?.backendConfig || {}),
                              rig_pathname: value,
                            },
                          }
                        });
                      }}
                      onSelectionChange={selectedKey => {
                        if (selectedKey !== null) {
                          const selectedPath = String(selectedKey);
                          const selectedPort = ports.find((port) => port.path === selectedPath);
                          updateConfig({
                            serial: {
                              path: selectedPath,
                              serialNumber: selectedPort?.serialNumber,
                              rigModel: config.serial?.rigModel ?? 0,
                              serialConfig: config.serial?.serialConfig,
                              backendConfig: {
                                ...(config.serial?.backendConfig || {}),
                                rig_pathname: selectedPath,
                              },
                            }
                          });
                        }
                      }}
                      defaultItems={ports}
                      defaultFilter={(textValue, inputValue) => (
                        serialPortMatchesInput(
                          ports.find((port) => port.path === textValue),
                          textValue,
                          inputValue
                        )
                      )}
                    >
                      <Label>{t('radio.serialPort')}</Label>
                      <ComboBox.InputGroup>
                        <Input placeholder={t('radio.serialPortPlaceholder')} />
                        <ComboBox.Trigger />
                      </ComboBox.InputGroup>
                      {selectedSerialPortDisplay?.details && (
                        <span className="hidden truncate text-xs text-muted/75 md:block">
                          ({selectedSerialPortDisplay.details})
                        </span>
                      )}
                      <Description>{t('radio.serialPortDesc')}</Description>
                      <ComboBox.Popover>
                        <ListBox>
                          {(item: PortInfo) => {
                            const display = formatSerialPortDisplay(item);
                            return (
                              <ListBox.Item id={item.path} textValue={item.path}>
                                <div className="flex min-w-0 flex-col gap-0.5 py-0.5">
                                  <span className="text-sm truncate">{display.title}</span>
                                  {display.details && (
                                    <span className="text-xs text-muted/75 truncate">{display.details}</span>
                                  )}
                                </div>
                              </ListBox.Item>
                            );
                          }}
                        </ListBox>
                      </ComboBox.Popover>
                    </ComboBox>
                  )}
                  <Separator />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={handleTestConnection}
                      isPending={isTestingConnection}
                      isDisabled={!effectiveRigPath || !config.serial?.rigModel || isTestingPTT}
                    >
                      {isTestingConnection && <Spinner size="sm" color="current" />}
                      {isTestingConnection ? t('radio.testingConnection') : t('radio.testConnection')}
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={handleTestPTT}
                      isPending={isTestingPTT}
                      isDisabled={!effectiveRigPath || !config.serial?.rigModel || config.pttMethod === 'vox' || isTestingConnection}
                    >
                      {isTestingPTT && <Spinner size="sm" color="current" />}
                      {config.pttMethod === 'vox' ? t('radio.voxNoTest') : isTestingPTT ? t('radio.testingPTT') : t('radio.testPTT')}
                    </Button>
                  </div>
                  {testResult && (
                    <Chip
                      color={testResult.type === 'success' ? 'success' : 'danger'}
                      variant="soft"
                      className="w-full"
                    >
                      <Chip.Label>{testResult.message}</Chip.Label>
                    </Chip>
                  )}

                  <Separator />
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h5 className="font-medium text-foreground">{t('radio.hamlibBackendConfigTitle')}</h5>
                        <p className="text-xs text-muted">{t('radio.hamlibBackendConfigDesc')}</p>
                      </div>
                      {isLoadingRigConfigSchema && (
                        <Chip size="sm" variant="soft" color="accent">
                          <Chip.Label>{t('radio.loadingRigConfigSchema')}</Chip.Label>
                        </Chip>
                      )}
                    </div>

                    {!config.serial?.rigModel ? (
                      <div className="text-xs text-muted/75 bg-default-soft p-3 rounded-lg">
                        {t('radio.selectRigModelFirst')}
                      </div>
                    ) : visibleRigConfigFields.length === 0 ? (
                      <div className="text-xs text-muted/75 bg-default-soft p-3 rounded-lg">
                        {t('radio.noRigConfigSchema')}
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {connectionRigConfigFields.length > 0 && (
                          <div className="space-y-3">
                            <div>
                              <h6 className="text-sm font-medium text-foreground">{t('radio.connectionParamsTitle')}</h6>
                              <p className="text-xs text-muted">{t('radio.connectionParamsDesc')}</p>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              {connectionRigConfigFields.map((field) => renderHamlibConfigField(field))}
                            </div>
                          </div>
                        )}

                        {(advancedRigConfigFields.length > 0 || multicastRigConfigFields.length > 0) && (
                          <div className="space-y-1">
                            {advancedRigConfigFields.length > 0 && (
                              <Accordion hideSeparator className="px-0">
                                <Accordion.Item id="advanced">
                                  <Accordion.Heading>
                                    <Accordion.Trigger className="px-0">
                                      <span className="flex flex-1 items-center justify-between gap-3 text-left">
                                        <span>
                                          <span className="block text-sm font-medium text-foreground">{t('radio.backendAdvancedTitle')}</span>
                                          <span className="block text-xs text-muted font-normal">{t('radio.backendAdvancedDesc')}</span>
                                        </span>
                                        <Chip size="sm" variant="soft">
                                          <Chip.Label>{advancedRigConfigFields.length}</Chip.Label>
                                        </Chip>
                                      </span>
                                      <Accordion.Indicator />
                                    </Accordion.Trigger>
                                  </Accordion.Heading>
                                  <Accordion.Panel>
                                    <Accordion.Body className="px-0">
                                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                                        {advancedRigConfigFields.map((field) => renderHamlibConfigField(field))}
                                      </div>
                                    </Accordion.Body>
                                  </Accordion.Panel>
                                </Accordion.Item>
                              </Accordion>
                            )}

                            {multicastRigConfigFields.length > 0 && (
                              <Accordion hideSeparator className="px-0">
                                <Accordion.Item id="multicast">
                                  <Accordion.Heading>
                                    <Accordion.Trigger className="px-0">
                                      <span className="flex flex-1 items-center justify-between gap-3 text-left">
                                        <span>
                                          <span className="block text-sm font-medium text-foreground">{t('radio.multicastParamsTitle')}</span>
                                          <span className="block text-xs text-muted font-normal">{t('radio.multicastParamsDesc')}</span>
                                        </span>
                                        <Chip size="sm" variant="soft">
                                          <Chip.Label>{multicastRigConfigFields.length}</Chip.Label>
                                        </Chip>
                                      </span>
                                      <Accordion.Indicator />
                                    </Accordion.Trigger>
                                  </Accordion.Heading>
                                  <Accordion.Panel>
                                    <Accordion.Body className="px-0">
                                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                                        {multicastRigConfigFields.map((field) => renderHamlibConfigField(field))}
                                      </div>
                                    </Accordion.Body>
                                  </Accordion.Panel>
                                </Accordion.Item>
                              </Accordion>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <Separator />
                  {renderPttConfig()}
                  <Separator />
                  {renderCWKeyerPortConfig()}

                  <Separator />

                  <div className="space-y-3">
                    <h5 className="text-sm font-medium text-foreground">
                      ⏱️ {t('radio.txCompensation')}
                    </h5>
                    <p className="text-xs text-muted">
                      {t('radio.txCompensationSerialDesc')}
                    </p>

                    <div className="flex items-center gap-3">
                      <TextField
                        type="number"
                        value={(config.transmitCompensationMs || 0).toString()}
                        onChange={value => {
                          const ms = parseInt(value) || 0;
                          updateConfig({ transmitCompensationMs: ms });
                        }}
                        className="w-40"
                      >
                        <Label>{t('radio.compensationValue')}</Label>
                        <InputGroup>
                          <InputGroup.Input min="-1000" max="1000" />
                          <InputGroup.Suffix>ms</InputGroup.Suffix>
                        </InputGroup>
                      </TextField>
                    </div>

                    <div className="flex gap-2 flex-wrap">
                      <Chip
                        size="sm"
                        variant="soft"
                        color="default"
                        onClick={() => updateConfig({ transmitCompensationMs: 0 })}
                        className="cursor-pointer hover:bg-default-hover"
                      >
                        <Chip.Label>0ms</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="success"
                        onClick={() => updateConfig({ transmitCompensationMs: 10 })}
                        className="cursor-pointer hover:bg-success-soft"
                      >
                        <Chip.Label>10ms（{t('radio.fast')}）</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="success"
                        onClick={() => updateConfig({ transmitCompensationMs: 20 })}
                        className="cursor-pointer hover:bg-success-soft"
                      >
                        <Chip.Label>20ms（{t('radio.recommended')}）</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="success"
                        onClick={() => updateConfig({ transmitCompensationMs: 50 })}
                        className="cursor-pointer hover:bg-success-soft"
                      >
                        <Chip.Label>50ms（{t('radio.legacy')}）</Chip.Label>
                      </Chip>
                    </div>

                    <div className="text-xs text-muted/75 space-y-1 bg-default-soft p-3 rounded-lg">
                      <p className="font-medium">💡 {t('radio.usageTips')}</p>
                      <p>• {t('radio.tipModernSerialRadio')}</p>
                      <p>• {t('radio.tipOldSerialRadio')}</p>
                      <p>• {t('radio.tipUsbSerial')}</p>
                      <p className="text-danger-soft-foreground font-semibold">⚠️ {t('radio.tipLargeWarning')}</p>
                      <p>• {t('radio.tipAdjustByStats')}</p>
                    </div>
                  </div>

                  <Separator />

                  <div className="space-y-3">
                    <h5 className="text-sm font-medium text-foreground">
                      📈 {t('radio.spectrumSpeed')}
                    </h5>
                    <p className="text-xs text-muted">
                      {t('radio.spectrumSpeedDesc')}
                    </p>

                    <div className="flex items-center gap-3">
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
                    </div>

                    <div className="flex gap-2 flex-wrap">
                      <Chip
                        size="sm"
                        variant="soft"
                        color="default"
                        onClick={() => updateSpectrumConfig(undefined)}
                        className="cursor-pointer hover:bg-default-hover"
                      >
                        <Chip.Label>{t('radio.spectrumSpeedUseDefault')}</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="success"
                        onClick={() => updateSpectrumConfig(5)}
                        className="cursor-pointer hover:bg-success-soft"
                      >
                        <Chip.Label>5</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="accent"
                        onClick={() => updateSpectrumConfig(10)}
                        className="cursor-pointer hover:bg-accent-soft"
                      >
                        <Chip.Label>10（{t('radio.recommended')}）</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="warning"
                        onClick={() => updateSpectrumConfig(20)}
                        className="cursor-pointer hover:bg-warning-soft"
                      >
                        <Chip.Label>20</Chip.Label>
                      </Chip>
                    </div>

                    <div className="text-xs text-muted/75 space-y-1 bg-default-soft p-3 rounded-lg">
                      <p>{t('radio.spectrumSpeedDefaultDesc', { value: 10 })}</p>
                      <p>{t('radio.spectrumSpeedSupportDesc')}</p>
                      <p>{t('radio.spectrumSpeedHotUpdateDesc')}</p>
                    </div>
                  </div>
                </div>
              </Card.Content>
            </Card>
          );
        case 'tci':
          return (
            <Card className="p-0 gap-0 shadow-none border border-separator bg-surface">
              <Card.Content className="space-y-4 p-4">
                <h4 className="font-semibold text-foreground">{t('radio.tciTitle')}</h4>
                <p className="text-sm text-muted">{t('radio.tciDesc')}</p>
                <Separator />
                <div className="space-y-4">
                  <TextField
                    value={config.tci?.host || ''}
                    onChange={value => updateTciConfig({ host: value })}
                  >
                    <Label>{t('radio.host')}</Label>
                    <Input placeholder="127.0.0.1" />
                  </TextField>
                  <TextField
                    type="number"
                    value={String(config.tci?.port ?? '')}
                    onChange={value => updateTciConfig({ port: Number(value) })}
                  >
                    <Label>{t('radio.port')}</Label>
                    <Input placeholder="40001" />
                  </TextField>
                  <Select
                    fullWidth
                    variant="secondary"
                    value={config.tci?.dialect === 'expertsdr-1.9-2.0'
                      ? 'expertsdr3-1.9-2.0'
                      : config.tci?.dialect ?? 'auto'}
                    onChange={key => {
                      if (key == null || Array.isArray(key)) return;
                      const dialect = String(key) as NonNullable<HamlibConfig['tci']>['dialect'];
                      updateTciConfig({ dialect });
                    }}
                  >
                    <Label>{t('radio.tciDialect')}</Label>
                    <Select.Trigger>
                      <Select.Value />
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                    {[
                      ['auto', 'Auto'],
                      ['expertsdr-1.4', 'ExpertSDR / TCI 1.4'],
                      ['expertsdr-1.5-1.8', 'ExpertSDR / TCI 1.5-1.8'],
                      ['expertsdr3-1.9-2.0', 'ExpertSDR3 / TCI 1.9-2.0'],
                      ['aethersdr-1.5', 'AetherSDR'],
                      ['thetis-2.0', 'Thetis'],
                      ['generic-observed', 'Generic observed'],
                    ].map(([key, label]) => (
                      <ListBox.Item key={key} id={key} textValue={label}>{label}<ListBox.ItemIndicator /></ListBox.Item>
                    ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                  <TextField
                    value={config.tci?.url ?? ''}
                    onChange={value => updateTciConfig({ url: value.trim() || undefined })}
                  >
                    <Label>{t('radio.tciUrl')}</Label>
                    <Input placeholder="ws://127.0.0.1:50001/" />
                  </TextField>
                  <div className="flex items-start justify-between gap-4 rounded-lg bg-default-soft p-3">
                    <div>
                      <p className="text-sm font-medium text-foreground">{t('radio.tciAutoDiscoverPorts')}</p>
                      <p className="text-xs text-muted">{t('radio.tciAutoDiscoverPortsDesc')}</p>
                    </div>
                    <Switch
                      isSelected={config.tci?.autoDiscoverPorts ?? true}
                      onChange={autoDiscoverPorts => updateTciConfig({ autoDiscoverPorts })}
                      isDisabled={Boolean(config.tci?.url)}
                      aria-label={t('radio.tciAutoDiscoverPorts')}
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                      </Switch.Content>
                    </Switch>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <TextField
                      type="number"
                      value={String(config.tci?.receiver ?? 0)}
                      onChange={value => updateTciConfig({ receiver: Number(value) })}
                    >
                      <Label>{t('radio.tciReceiver')}</Label>
                      <Input min="0" />
                    </TextField>
                    <TextField
                      type="number"
                      value={String(config.tci?.trx ?? 0)}
                      onChange={value => updateTciConfig({ trx: Number(value) })}
                    >
                      <Label>{t('radio.tciTrx')}</Label>
                      <Input min="0" />
                    </TextField>
                    <TextField
                      type="number"
                      value={String(config.tci?.vfo ?? 0)}
                      onChange={value => updateTciConfig({ vfo: Number(value) })}
                    >
                      <Label>{t('radio.tciVfo')}</Label>
                      <Input min="0" />
                    </TextField>
                  </div>
                  <div className="flex items-start justify-between gap-4 rounded-lg bg-default-soft p-3">
                    <div>
                      <p className="text-sm font-medium text-foreground">{t('radio.tciAudioEnabled')}</p>
                      <p className="text-xs text-muted">{t('radio.tciAudioEnabledDesc')}</p>
                    </div>
                    <Switch
                      isSelected={config.tci?.audioEnabled ?? true}
                      onChange={audioEnabled => updateTciConfig({ audioEnabled })}
                      aria-label={t('radio.tciAudioEnabled')}
                    >
                      <Switch.Content>
                        <Switch.Control>
                          <Switch.Thumb />
                        </Switch.Control>
                      </Switch.Content>
                    </Switch>
                  </div>
                  <Select
                    fullWidth
                    variant="secondary"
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
                          <ListBox.Item key={String(rate)} id={String(rate)} textValue={`${rate} Hz`}>
                            {rate.toLocaleString()} Hz
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                  <Separator />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={handleTestConnection}
                      isPending={isTestingConnection}
                      isDisabled={!config.tci?.host || !config.tci?.port || isTestingPTT}
                    >
                      {isTestingConnection && <Spinner size="sm" color="current" />}
                      {isTestingConnection ? t('radio.testingConnection') : t('radio.testConnection')}
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={handleTestPTT}
                      isPending={isTestingPTT}
                      isDisabled={!config.tci?.host || !config.tci?.port || isTestingConnection}
                    >
                      {isTestingPTT && <Spinner size="sm" color="current" />}
                      {isTestingPTT ? t('radio.testingPTT') : t('radio.testPTT')}
                    </Button>
                  </div>
                  {testResult && (
                    <Chip
                      color={testResult.type === 'success' ? 'success' : 'danger'}
                      variant="soft"
                      className="w-full"
                    >
                      <Chip.Label>{testResult.message}</Chip.Label>
                    </Chip>
                  )}
                  <div className="text-xs text-muted/75 space-y-1 bg-default-soft p-3 rounded-lg">
                    <p className="font-medium">💡 {t('radio.usageTips')}</p>
                    <p>• {t('radio.tipTci')}</p>
                    <p>• {t('radio.tipTciAudio')}</p>
                  </div>
                </div>
              </Card.Content>
            </Card>
          );
        case 'icom-wlan':
          return (
            <Card className="p-0 gap-0 shadow-none border border-separator bg-surface">
              <Card.Content className="space-y-4 p-4">
                <h4 className="font-semibold text-foreground">{t('radio.icomWlanTitle')}</h4>
                <p className="text-sm text-muted">{t('radio.icomWlanDesc')}</p>
                <Separator />
                <div className="space-y-4">
                  <TextField
                    value={config.icomWlan?.ip || ''}
                    onChange={value => updateConfig({ icomWlan: { ip: value, port: config.icomWlan?.port ?? 50001, dataMode: config.icomWlan?.dataMode ?? false, userName: config.icomWlan?.userName, password: config.icomWlan?.password } })}
                  >
                    <Label>{t('radio.ipAddress')}</Label>
                    <Input placeholder="192.168.1.100" />
                  </TextField>
                  <TextField
                    type="number"
                    value={String(config.icomWlan?.port ?? '')}
                    onChange={value => updateConfig({ icomWlan: { ip: config.icomWlan?.ip ?? '', port: Number(value), dataMode: config.icomWlan?.dataMode ?? false, userName: config.icomWlan?.userName, password: config.icomWlan?.password } })}
                  >
                    <Label>{t('radio.port')}</Label>
                    <Input placeholder="50001" />
                  </TextField>
                  <TextField
                    value={config.icomWlan?.userName || ''}
                    onChange={value => updateConfig({ icomWlan: { ip: config.icomWlan?.ip ?? '', port: config.icomWlan?.port ?? 50001, dataMode: config.icomWlan?.dataMode ?? false, userName: value, password: config.icomWlan?.password } })}
                  >
                    <Label>{t('radio.username')}</Label>
                    <Input placeholder="admin" />
                  </TextField>
                  <TextField
                    type="password"
                    value={config.icomWlan?.password || ''}
                    onChange={value => updateConfig({ icomWlan: { ip: config.icomWlan?.ip ?? '', port: config.icomWlan?.port ?? 50001, dataMode: config.icomWlan?.dataMode ?? false, userName: config.icomWlan?.userName, password: value } })}
                  >
                    <Label>{t('radio.password')}</Label>
                    <Input placeholder={t('radio.password')} />
                  </TextField>
                  <Separator />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={handleTestConnection}
                      isPending={isTestingConnection}
                      isDisabled={!config.icomWlan?.ip || !config.icomWlan?.port || !config.icomWlan?.userName || !config.icomWlan?.password || isTestingPTT}
                    >
                      {isTestingConnection && <Spinner size="sm" color="current" />}
                      {isTestingConnection ? t('radio.testingConnection') : t('radio.testConnection')}
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={handleTestPTT}
                      isPending={isTestingPTT}
                      isDisabled={!config.icomWlan?.ip || !config.icomWlan?.port || isTestingConnection}
                    >
                      {isTestingPTT && <Spinner size="sm" color="current" />}
                      {isTestingPTT ? t('radio.testingPTT') : t('radio.testPTT')}
                    </Button>
                  </div>
                  {testResult && (
                    <Chip
                      color={testResult.type === 'success' ? 'success' : 'danger'}
                      variant="soft"
                      className="w-full"
                    >
                      <Chip.Label>{testResult.message}</Chip.Label>
                    </Chip>
                  )}

                  <Separator />

                  <div className="space-y-3">
                    <h5 className="text-sm font-medium text-foreground">
                      ⏱️ {t('radio.txCompensation')}
                    </h5>
                    <p className="text-xs text-muted">
                      {t('radio.txCompensationNetworkDesc')}
                    </p>

                    <div className="flex items-center gap-3">
                      <TextField
                        type="number"
                        value={(config.transmitCompensationMs || 0).toString()}
                        onChange={value => {
                          const ms = parseInt(value) || 0;
                          updateConfig({ transmitCompensationMs: ms });
                        }}
                        className="w-40"
                      >
                        <Label>{t('radio.compensationValue')}</Label>
                        <InputGroup>
                          <InputGroup.Input min="-1000" max="1000" />
                          <InputGroup.Suffix>ms</InputGroup.Suffix>
                        </InputGroup>
                      </TextField>
                    </div>

                    <div className="flex gap-2 flex-wrap">
                      <Chip
                        size="sm"
                        variant="soft"
                        color="default"
                        onClick={() => updateConfig({ transmitCompensationMs: 0 })}
                        className="cursor-pointer hover:bg-default-hover"
                      >
                        <Chip.Label>0ms</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="accent"
                        onClick={() => updateConfig({ transmitCompensationMs: 50 })}
                        className="cursor-pointer hover:bg-accent-soft"
                      >
                        <Chip.Label>50ms（{t('radio.wired')}）</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="accent"
                        onClick={() => updateConfig({ transmitCompensationMs: 100 })}
                        className="cursor-pointer hover:bg-accent-soft"
                      >
                        <Chip.Label>100ms（{t('radio.recommended')}）</Chip.Label>
                      </Chip>
                      <Chip
                        size="sm"
                        variant="soft"
                        color="accent"
                        onClick={() => updateConfig({ transmitCompensationMs: 200 })}
                        className="cursor-pointer hover:bg-accent-soft"
                      >
                        <Chip.Label>200ms（{t('radio.wireless')}）</Chip.Label>
                      </Chip>
                    </div>

                    <div className="text-xs text-muted/75 space-y-1 bg-default-soft p-3 rounded-lg">
                      <p className="font-medium">💡 {t('radio.usageTips')}</p>
                      <p>• {t('radio.tipIcomWlan')}</p>
                      <p>• {t('radio.tipLocalNetwork')}</p>
                      <p>• {t('radio.tipRemoteNetwork')}</p>
                      <p className="text-danger-soft-foreground font-semibold">⚠️ {t('radio.tipLargeWarning')}</p>
                      <p>• {t('radio.tipIcomAudio')}</p>
                    </div>
                  </div>
                </div>
              </Card.Content>
            </Card>
          );
        case 'none':
        default:
          return (
            <Card className="p-0 gap-0 shadow-none border border-separator bg-surface">
              <Card.Content className="space-y-4 p-4">
                <h4 className="font-semibold text-foreground">{t('radio.noneTitle')}</h4>
                <p className="text-sm text-muted">{t('radio.noneDesc')}</p>

                <Separator />
                {renderPttConfig()}

                <Separator />
                {renderCWKeyerPortConfig()}

                <Separator />

                <div className="space-y-3">
                  <h5 className="text-sm font-medium text-foreground">
                    ⏱️ {t('radio.txCompensation')}
                  </h5>
                  <p className="text-xs text-muted">
                    {t('radio.txCompensationNoneDesc')}
                  </p>

                  <div className="flex items-center gap-3">
                    <TextField
                      type="number"
                      value={(config.transmitCompensationMs || 0).toString()}
                      onChange={value => {
                        const ms = parseInt(value) || 0;
                        updateConfig({ transmitCompensationMs: ms });
                      }}
                      className="w-40"
                    >
                      <Label>{t('radio.compensationValue')}</Label>
                      <InputGroup>
                        <InputGroup.Input min="-1000" max="1000" />
                        <InputGroup.Suffix>ms</InputGroup.Suffix>
                      </InputGroup>
                    </TextField>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={() => updateConfig({ transmitCompensationMs: 0 })}
                    >
                      {t('radio.resetToZero')}
                    </Button>
                  </div>

                  <div className="text-xs text-muted/75 space-y-1 bg-default-soft p-3 rounded-lg">
                    <p className="font-medium">💡 {t('radio.usageTips')}</p>
                    <p>• {t('radio.tipNoneMode')}</p>
                    <p className="text-danger-soft-foreground font-semibold">⚠️ {t('radio.tipLargeWarning')}</p>
                    <p>• {t('radio.tipAdjustByStats')}</p>
                  </div>
                </div>
              </Card.Content>
            </Card>
          );
      }
    };

    return (
      <div className="space-y-6">
        {/* 页面标题和描述 */}
        {!embedded && (
          <div>
            <h3 className="text-xl font-bold text-foreground mb-2">{t('radio.pageTitle')}</h3>
            <p className="text-muted">
              {t('radio.pageDescription')}
            </p>
          </div>
        )}

        {/* 模式选择 */}
        <div className="inline-block max-w-full overflow-x-auto align-top sm:max-w-none sm:overflow-visible">
          {/* Navigation only: the selected type's settings render below, outside the tabs. */}
          <Tabs
            selectedKey={config.type}
            onSelectionChange={(key) => selectRadioType(key as HamlibConfig['type'])}
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label={t('radio.pageTitle')} className="w-auto flex-nowrap">
                {([
                  ['none', `📻 ${t('radio.modeNone')}`],
                  ['serial', `🔌 ${t('radio.modeSerial')}`],
                  ['network', `🌐 ${t('radio.modeNetwork')}`],
                  ['icom-wlan', `📡 ${t('radio.modeIcomWlan')}`],
                  ['tci', `🛰️ ${t('radio.modeTci')}`],
                ] as const).map(([id, title]) => (
                  <Tabs.Tab key={id} id={id} className="w-auto min-w-max flex-none whitespace-nowrap">
                    {title}
                    <Tabs.Indicator />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
        </div>

        {/* 配置内容 */}
        <div>
          {renderConfigContent()}
        </div>

        {renderDigitalModeRadioModePreference()}

        {config.type !== 'none' && renderFakeFrequencyToggle()}

        {/* 状态提示 */}
        {!embedded && (
          <div className="flex justify-end">
            <div className="text-sm text-muted">
              {hasUnsavedChanges() && t('unsavedChanges')}
            </div>
          </div>
        )}
      </div>
    );
  }
);

RadioDeviceSettings.displayName = 'RadioDeviceSettings';
