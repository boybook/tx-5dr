import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Chip,
  Description,
  FieldError,
  Input,
  InputGroup,
  Label,
  ListBox,
  Select,
  Switch,
  TextField,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faGripVertical, faPlus, faTrash } from '@fortawesome/free-solid-svg-icons';
import { Reorder, useDragControls } from 'framer-motion';
import { api, ApiError } from '@tx5dr/core';
import type { DecodeWindowSettings } from '@tx5dr/contracts';
import { DEFAULT_DECODE_WINDOW_SETTINGS, FT4_WINDOW_PRESETS, FT8_WINDOW_PRESETS, isValidNtpServerHost } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { SettingsAdvancedDisclosure } from './SettingsAdvancedDisclosure';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import {
  areStringArraysEqual,
  SETTINGS_MUTED_CLASS,
  SETTINGS_SUBDESC_CLASS,
  SETTINGS_SUBTITLE_CLASS,
  showApiErrorToast,
  toSettingsSaveError,
} from './systemSettingsShared';

const logger = createLogger('DecodeTimeSettings');

// ===== NTP server list =====

interface NtpServerDraftItem {
  id: string;
  value: string;
}

function createNtpServerDraftItem(value = ''): NtpServerDraftItem {
  return {
    id: `ntp-server-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    value,
  };
}

function toNtpServerDraftItems(servers: string[]): NtpServerDraftItem[] {
  return servers.map((server) => createNtpServerDraftItem(server));
}

function getNtpServerValues(items: NtpServerDraftItem[]): string[] {
  return items.map((item) => item.value.trim());
}

interface NtpServerReorderItemProps {
  item: NtpServerDraftItem;
  total: number;
  isSaving: boolean;
  onValueChange: (id: string, value: string) => void;
  onRemove: (id: string) => void;
}

function NtpServerReorderItem({ item, total, isSaving, onValueChange, onRemove }: NtpServerReorderItemProps) {
  const { t } = useTranslation();
  const dragControls = useDragControls();
  const trimmedValue = item.value.trim();
  const isInvalid = trimmedValue.length > 0 && !isValidNtpServerHost(trimmedValue);

  return (
    <Reorder.Item
      value={item}
      as="div"
      dragListener={false}
      dragControls={dragControls}
      className="flex w-full items-start gap-2"
    >
      <button
        type="button"
        className="flex h-8 w-4 shrink-0 cursor-grab items-center justify-center text-muted/50 transition-colors hover:text-muted active:cursor-grabbing"
        onPointerDown={(event) => dragControls.start(event)}
        aria-label={t('system.ntpDragHandle')}
      >
        <FontAwesomeIcon icon={faGripVertical} className="text-xs leading-none" />
      </button>
      <TextField
        fullWidth
        aria-label={t('system.ntpTitle')}
        value={item.value}
        onChange={(value) => onValueChange(item.id, value)}
        isDisabled={isSaving}
        isInvalid={isInvalid}
        className="flex-1"
      >
        <Input className="font-mono text-sm" placeholder={t('system.ntpServerPlaceholder')} />
        <FieldError>{t('system.ntpServerInvalid')}</FieldError>
      </TextField>
      <Button
        size="sm"
        variant="danger-soft"
        isIconOnly
        isDisabled={isSaving || total <= 1}
        onPress={() => onRemove(item.id)}
        aria-label={t('system.ntpRemove')}
      >
        <FontAwesomeIcon icon={faTrash} className="text-xs" />
      </Button>
    </Reorder.Item>
  );
}

// ===== FT8 transmit settings =====

const DEFAULT_MAX_SAME_TRANSMISSION_COUNT = 20;
const MIN_MAX_SAME_TRANSMISSION_COUNT = 1;
const MAX_MAX_SAME_TRANSMISSION_COUNT = 200;

function normalizeMaxSameTransmissionCount(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return DEFAULT_MAX_SAME_TRANSMISSION_COUNT;
  }
  return Math.max(
    MIN_MAX_SAME_TRANSMISSION_COUNT,
    Math.min(MAX_MAX_SAME_TRANSMISSION_COUNT, Math.trunc(numeric)),
  );
}

// ===== Decode windows =====

interface DecodeWindowState {
  decodeDepth: number;
  ft8Preset: string;
  ft8CustomWindows: number[];
  ft4Preset: string;
  ft4CustomWindows: number[];
}

const MAX_CUSTOM_WINDOWS = 8;

const DEFAULT_DECODE_WINDOW_STATE: DecodeWindowState = {
  decodeDepth: DEFAULT_DECODE_WINDOW_SETTINGS.decodeDepth ?? 3,
  ft8Preset: DEFAULT_DECODE_WINDOW_SETTINGS.ft8?.preset ?? 'balanced',
  ft8CustomWindows: [...FT8_WINDOW_PRESETS[DEFAULT_DECODE_WINDOW_SETTINGS.ft8?.preset ?? 'balanced']],
  ft4Preset: DEFAULT_DECODE_WINDOW_SETTINGS.ft4?.preset ?? 'balanced',
  ft4CustomWindows: [...FT4_WINDOW_PRESETS[DEFAULT_DECODE_WINDOW_SETTINGS.ft4?.preset ?? 'balanced']],
};

function buildDecodeWindowState(settings?: DecodeWindowSettings): DecodeWindowState {
  const resolvedSettings = settings ?? DEFAULT_DECODE_WINDOW_SETTINGS;
  const ft8Preset = resolvedSettings.ft8?.preset ?? DEFAULT_DECODE_WINDOW_STATE.ft8Preset;
  const ft4Preset = resolvedSettings.ft4?.preset ?? DEFAULT_DECODE_WINDOW_STATE.ft4Preset;

  return {
    decodeDepth: resolvedSettings.decodeDepth ?? DEFAULT_DECODE_WINDOW_STATE.decodeDepth,
    ft8Preset,
    ft8CustomWindows: resolvedSettings.ft8?.customWindowTiming ?? [...(FT8_WINDOW_PRESETS[ft8Preset] ?? DEFAULT_DECODE_WINDOW_STATE.ft8CustomWindows)],
    ft4Preset,
    ft4CustomWindows: resolvedSettings.ft4?.customWindowTiming ?? [...(FT4_WINDOW_PRESETS[ft4Preset] ?? DEFAULT_DECODE_WINDOW_STATE.ft4CustomWindows)],
  };
}

function decodeWindowStatesEqual(left: DecodeWindowState, right: DecodeWindowState): boolean {
  return left.ft8Preset === right.ft8Preset
    && left.decodeDepth === right.decodeDepth
    && left.ft4Preset === right.ft4Preset
    && JSON.stringify(left.ft8CustomWindows) === JSON.stringify(right.ft8CustomWindows)
    && JSON.stringify(left.ft4CustomWindows) === JSON.stringify(right.ft4CustomWindows);
}

function getWindowCount(preset: string, customWindows: number[], presets: Record<string, number[]>): number {
  if (preset === 'custom') return customWindows.length;
  return presets[preset]?.length ?? 1;
}

function getCpuLoadInfo(count: number, t: (key: string) => string): { label: string; color: 'success' | 'accent' | 'warning' | 'danger' } {
  if (count <= 1) return { label: t('system.cpuVeryLow'), color: 'success' };
  if (count <= 2) return { label: t('system.cpuLow'), color: 'success' };
  if (count <= 3) return { label: t('system.cpuMedium'), color: 'accent' };
  if (count <= 5) return { label: t('system.cpuHigh'), color: 'warning' };
  return { label: t('system.cpuVeryHigh'), color: 'danger' };
}

interface DecodeWindowPresetFieldProps {
  label: string;
  preset: string;
  customWindows: number[];
  presets: Record<string, number[]>;
  /** Preset ids offered, in display order; 'custom' is always last. */
  presetIds: string[];
  isDisabled: boolean;
  onPresetChange: (preset: string) => void;
}

function DecodeWindowPresetField({ label, preset, customWindows, presets, presetIds, isDisabled, onPresetChange }: DecodeWindowPresetFieldProps) {
  const { t } = useTranslation();
  const presetLabel = (id: string) => {
    switch (id) {
      case 'maximum': return t('system.presetMaximum');
      case 'balanced': return `${t('system.presetBalanced')}${t('system.presetDefault')}`;
      case 'lightweight': return t('system.presetLightweight');
      case 'minimum': return t('system.presetMinimum');
      default: return t('system.presetCustom');
    }
  };
  const count = getWindowCount(preset, customWindows, presets);
  const cpuInfo = getCpuLoadInfo(count, t);

  return (
    <div className="space-y-2">
      <Select
        fullWidth
        value={preset}
        onChange={(key) => {
          const value = key as string;
          if (value) onPresetChange(value);
        }}
        isDisabled={isDisabled}
      >
        <Label>{label}</Label>
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            {[...presetIds, 'custom'].map((id) => (
              <ListBox.Item key={id} id={id} textValue={presetLabel(id)}>
                {presetLabel(id)}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
      <div className="flex items-center gap-2 text-xs text-muted">
        <span>{t('system.decodesPerSlot', { count })}</span>
        <Chip size="sm" color={cpuInfo.color} variant="soft"><Chip.Label>{cpuInfo.label}</Chip.Label></Chip>
      </div>
    </div>
  );
}

interface CustomWindowEditorProps {
  mode: 'FT8' | 'FT4';
  windows: number[];
  defaultWindows: number[];
  isDisabled: boolean;
  onChange: (windows: number[]) => void;
}

function CustomWindowEditor({ mode, windows, defaultWindows, isDisabled, onChange }: CustomWindowEditorProps) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <p className={SETTINGS_SUBTITLE_CLASS}>{mode} {t('system.presetCustom')}</p>
      {windows.map((offset, idx) => (
        <div key={idx} className="flex items-center gap-2">
          <TextField
            fullWidth
            type="number"
            value={String(offset)}
            onChange={(v) => {
              const val = parseInt(v) || 0;
              const next = [...windows];
              next[idx] = Math.max(-2000, Math.min(1000, val));
              onChange(next);
            }}
            isDisabled={isDisabled}
            className="flex-1"
          >
            <Label>{t('system.windowOffset', { idx: idx + 1 })}</Label>
            <InputGroup>
              <InputGroup.Input />
              <InputGroup.Suffix><span className="text-xs text-muted/75">{t('system.offsetUnit')}</span></InputGroup.Suffix>
            </InputGroup>
          </TextField>
          <Button
            size="sm"
            variant="danger-soft"
            isIconOnly
            isDisabled={isDisabled || windows.length <= 1}
            onPress={() => onChange(windows.filter((_, i) => i !== idx))}
            aria-label={t('system.removeWindow')}
          >
            ×
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="tertiary"
          isDisabled={isDisabled || windows.length >= MAX_CUSTOM_WINDOWS}
          onPress={() => onChange([...windows, 0])}
        >
          {t('system.addWindow')}
        </Button>
        <Button
          size="sm"
          variant="tertiary"
          isDisabled={isDisabled}
          onPress={() => onChange([...defaultWindows])}
        >
          {t('system.resetDefault')}
        </Button>
      </div>
      {windows.length >= MAX_CUSTOM_WINDOWS && (
        <p className="text-xs text-warning-soft-foreground">{t('system.windowLimitReached', { max: MAX_CUSTOM_WINDOWS })}</p>
      )}
    </div>
  );
}

/**
 * Settings page "Decode & time": the NTP servers that keep the clock right (FT8 needs
 * under a second of error), how hard and when to decode, and the repeat-transmission guard.
 */
export const DecodeTimeSettings: React.FC = () => {
  const { t } = useTranslation();
  const [error, setError] = useState('');

  // ===== NTP draft state =====
  const [ntpServers, setNtpServers] = useState<NtpServerDraftItem[]>([]);
  const [originalNtpServers, setOriginalNtpServers] = useState<string[]>([]);
  const [defaultNtpServers, setDefaultNtpServers] = useState<string[]>([]);
  const [isSavingNtp, setIsSavingNtp] = useState(false);

  // ===== FT8 settings draft state =====
  const [decodeWhileTransmitting, setDecodeWhileTransmitting] = useState(false);
  const [originalDecodeValue, setOriginalDecodeValue] = useState(false);
  const [spectrumWhileTransmitting, setSpectrumWhileTransmitting] = useState(true);
  const [originalSpectrumValue, setOriginalSpectrumValue] = useState(true);
  const [maxSameTransmissionCount, setMaxSameTransmissionCount] = useState(DEFAULT_MAX_SAME_TRANSMISSION_COUNT);
  const [maxSameTransmissionCountDraft, setMaxSameTransmissionCountDraft] = useState(String(DEFAULT_MAX_SAME_TRANSMISSION_COUNT));
  const [originalMaxSameTransmissionCount, setOriginalMaxSameTransmissionCount] = useState(DEFAULT_MAX_SAME_TRANSMISSION_COUNT);
  const [isSavingFt8, setIsSavingFt8] = useState(false);

  // ===== Decode window draft state =====
  const [decodeWindowState, setDecodeWindowState] = useState<DecodeWindowState>({ ...DEFAULT_DECODE_WINDOW_STATE });
  const [originalDecodeWindowState, setOriginalDecodeWindowState] = useState<DecodeWindowState>({ ...DEFAULT_DECODE_WINDOW_STATE });
  const [isSavingDecodeWindows, setIsSavingDecodeWindows] = useState(false);

  const loadFt8Settings = async () => {
    try {
      const result = await api.getFT8Settings();
      const ft8Data = result.data as {
        decodeWhileTransmitting?: boolean;
        spectrumWhileTransmitting?: boolean;
        maxSameTransmissionCount?: number;
      } | undefined;
      const decodeValue = ft8Data?.decodeWhileTransmitting ?? false;
      const spectrumValue = ft8Data?.spectrumWhileTransmitting ?? true;
      const maxSameCountValue = normalizeMaxSameTransmissionCount(ft8Data?.maxSameTransmissionCount);

      setDecodeWhileTransmitting(decodeValue);
      setOriginalDecodeValue(decodeValue);
      setSpectrumWhileTransmitting(spectrumValue);
      setOriginalSpectrumValue(spectrumValue);
      setMaxSameTransmissionCount(maxSameCountValue);
      setMaxSameTransmissionCountDraft(String(maxSameCountValue));
      setOriginalMaxSameTransmissionCount(maxSameCountValue);
    } catch (err) {
      logger.error('Failed to load FT8 settings:', err);
      if (err instanceof ApiError) {
        setError(err.userMessage);
        showApiErrorToast(err);
      } else {
        setError(t('system.loadFailed'));
      }
    }
  };

  const loadDecodeWindowSettings = async () => {
    try {
      const result = await api.getDecodeWindowSettings();
      if (result.success && result.data) {
        const state = buildDecodeWindowState(result.data.settings as DecodeWindowSettings | undefined);
        setDecodeWindowState(state);
        setOriginalDecodeWindowState({ ...state });
      }
    } catch (err) {
      logger.error('Failed to load decode window settings:', err);
    }
  };

  const loadNtpServerListSettings = async () => {
    try {
      const settings = await api.getNtpServerListSettings();
      setNtpServers(toNtpServerDraftItems(settings.servers));
      setOriginalNtpServers([...settings.servers]);
      setDefaultNtpServers([...settings.defaultServers]);
    } catch (err) {
      logger.error('Failed to load NTP server list settings:', err);
    }
  };

  useEffect(() => {
    void loadNtpServerListSettings();
    void loadFt8Settings();
    void loadDecodeWindowSettings();
    // Load once on mount.
  }, []);

  // ===== Draft: NTP servers =====
  const handleNtpServerValueChange = useCallback((id: string, value: string) => {
    setNtpServers((current) => current.map((item) => (item.id === id ? { ...item, value } : item)));
  }, []);

  const handleRemoveNtpServer = useCallback((id: string) => {
    setNtpServers((current) => (current.length <= 1 ? current : current.filter((item) => item.id !== id)));
  }, []);

  const ntpServerValues = getNtpServerValues(ntpServers);
  const ntpCanRestoreDefaults = !areStringArraysEqual(ntpServerValues, defaultNtpServers);

  useSettingsDraft({
    isDirty: !areStringArraysEqual(ntpServerValues, originalNtpServers),
    save: async () => {
      setIsSavingNtp(true);
      try {
        const result = await api.updateNtpServerListSettings({ servers: getNtpServerValues(ntpServers) });
        setNtpServers(toNtpServerDraftItems(result.servers));
        setOriginalNtpServers([...result.servers]);
        setDefaultNtpServers([...result.defaultServers]);
      } catch (err) {
        logger.error('Failed to save NTP server list:', err);
        throw toSettingsSaveError(err, t('system.saveFailed'));
      } finally {
        setIsSavingNtp(false);
      }
    },
    discard: () => setNtpServers(toNtpServerDraftItems(originalNtpServers)),
  });

  // ===== Draft: FT8 settings (transmit decode, spectrum, repeat guard) =====
  const handleMaxSameTransmissionCountChange = useCallback((value: string) => {
    if (value === '') {
      setMaxSameTransmissionCountDraft('');
      return;
    }
    if (!/^\d+$/.test(value)) {
      return;
    }
    setMaxSameTransmissionCountDraft(value);
    setMaxSameTransmissionCount(normalizeMaxSameTransmissionCount(value));
  }, []);

  /** Normalizes the typed count (empty falls back to the last valid value) and returns it. */
  const commitMaxSameTransmissionCountDraft = useCallback(() => {
    if (maxSameTransmissionCountDraft.trim() === '') {
      setMaxSameTransmissionCountDraft(String(maxSameTransmissionCount));
      return maxSameTransmissionCount;
    }
    const normalized = normalizeMaxSameTransmissionCount(maxSameTransmissionCountDraft);
    setMaxSameTransmissionCount(normalized);
    setMaxSameTransmissionCountDraft(String(normalized));
    return normalized;
  }, [maxSameTransmissionCount, maxSameTransmissionCountDraft]);

  useSettingsDraft({
    isDirty: decodeWhileTransmitting !== originalDecodeValue
      || spectrumWhileTransmitting !== originalSpectrumValue
      || maxSameTransmissionCount !== originalMaxSameTransmissionCount,
    save: async () => {
      setIsSavingFt8(true);
      setError('');
      try {
        const committedMaxSameTransmissionCount = commitMaxSameTransmissionCountDraft();
        const ft8Updates: Parameters<typeof api.updateFT8Settings>[0] = {
          decodeWhileTransmitting,
          spectrumWhileTransmitting,
        };
        if (committedMaxSameTransmissionCount !== originalMaxSameTransmissionCount) {
          ft8Updates.maxSameTransmissionCount = committedMaxSameTransmissionCount;
        }
        const result = await api.updateFT8Settings(ft8Updates);
        if (!result.success) {
          throw new Error(result.message || t('system.saveFailed'));
        }
        setOriginalDecodeValue(decodeWhileTransmitting);
        setOriginalSpectrumValue(spectrumWhileTransmitting);
        setOriginalMaxSameTransmissionCount(committedMaxSameTransmissionCount);
      } catch (err) {
        logger.error('Failed to save FT8 settings:', err);
        const saveError = toSettingsSaveError(err, t('system.saveFailed'));
        setError(saveError.message);
        throw saveError;
      } finally {
        setIsSavingFt8(false);
      }
    },
    discard: () => {
      setDecodeWhileTransmitting(originalDecodeValue);
      setSpectrumWhileTransmitting(originalSpectrumValue);
      setMaxSameTransmissionCount(originalMaxSameTransmissionCount);
      setMaxSameTransmissionCountDraft(String(originalMaxSameTransmissionCount));
      setError('');
    },
  });

  // ===== Draft: decode windows and depth =====
  useSettingsDraft({
    isDirty: !decodeWindowStatesEqual(decodeWindowState, originalDecodeWindowState),
    save: async () => {
      setIsSavingDecodeWindows(true);
      try {
        await api.updateDecodeWindowSettings({
          decodeDepth: decodeWindowState.decodeDepth,
          ft8: {
            preset: decodeWindowState.ft8Preset,
            ...(decodeWindowState.ft8Preset === 'custom' ? { customWindowTiming: decodeWindowState.ft8CustomWindows } : {}),
          },
          ft4: {
            preset: decodeWindowState.ft4Preset,
            ...(decodeWindowState.ft4Preset === 'custom' ? { customWindowTiming: decodeWindowState.ft4CustomWindows } : {}),
          },
        } as Record<string, unknown>);
        setOriginalDecodeWindowState({ ...decodeWindowState });
      } catch (err) {
        logger.error('Failed to save decode window settings:', err);
        throw toSettingsSaveError(err, t('system.saveFailed'));
      } finally {
        setIsSavingDecodeWindows(false);
      }
    },
    discard: () => setDecodeWindowState({ ...originalDecodeWindowState }),
  });

  return (
    <SettingsPage title={t('system.pages.decodeTime.title')} description={t('system.pages.decodeTime.description')}>
      {error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      {/* Time sync first: FT8 decoding needs the clock within about a second. */}
      <SettingsSection
        title={t('system.ntpTitle')}
        description={t('system.ntpDesc')}
        actions={(
          <>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => setNtpServers(toNtpServerDraftItems(defaultNtpServers))}
              isDisabled={isSavingNtp || defaultNtpServers.length === 0 || !ntpCanRestoreDefaults}
            >
              {t('system.ntpRestoreDefaults')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => setNtpServers((current) => [createNtpServerDraftItem(''), ...current])}
              isDisabled={isSavingNtp}
            >
              <FontAwesomeIcon icon={faPlus} />
              {t('system.ntpAddServer')}
            </Button>
          </>
        )}
      >
        <SettingsBlock>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.ntpPriorityTitle')}</p>
            <p className={SETTINGS_SUBDESC_CLASS}>{t('system.ntpPriorityDesc')}</p>
          </div>
          <p className={`mt-1 ${SETTINGS_MUTED_CLASS}`}>{t('system.ntpPortHint')}</p>

          <Reorder.Group
            axis="y"
            values={ntpServers}
            onReorder={setNtpServers}
            className="mt-3 space-y-2"
            as="div"
          >
            {ntpServers.map((item) => (
              <NtpServerReorderItem
                key={item.id}
                item={item}
                total={ntpServers.length}
                isSaving={isSavingNtp}
                onValueChange={handleNtpServerValueChange}
                onRemove={handleRemoveNtpServer}
              />
            ))}
          </Reorder.Group>
        </SettingsBlock>
      </SettingsSection>

      <SettingsSection title={t('system.decodeSectionTitle')} description={t('system.decodeWindowDesc')}>
        <SettingsRow
          label={t('system.decodeDepth')}
          control={(
            <Select
              aria-label={t('system.decodeDepth')}
              value={String(decodeWindowState.decodeDepth)}
              onChange={(key) => {
                const value = Number(key);
                if (Number.isInteger(value) && value >= 1 && value <= 3) {
                  setDecodeWindowState((prev) => ({ ...prev, decodeDepth: value }));
                }
              }}
              isDisabled={isSavingDecodeWindows}
              className="w-40"
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  <ListBox.Item key="1" id="1" textValue={t('system.decodeDepthFast')}>{t('system.decodeDepthFast')}<ListBox.ItemIndicator /></ListBox.Item>
                  <ListBox.Item key="2" id="2" textValue={t('system.decodeDepthNormal')}>{t('system.decodeDepthNormal')}<ListBox.ItemIndicator /></ListBox.Item>
                  <ListBox.Item key="3" id="3" textValue={t('system.decodeDepthDeep')}>{t('system.decodeDepthDeep')}<ListBox.ItemIndicator /></ListBox.Item>
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        />

        <SettingsAdvancedDisclosure description={t('system.decodeAdvancedDesc')}>
          <SettingsBlock>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <DecodeWindowPresetField
                label={t('system.ft8DecodeWindow')}
                preset={decodeWindowState.ft8Preset}
                customWindows={decodeWindowState.ft8CustomWindows}
                presets={FT8_WINDOW_PRESETS}
                presetIds={['maximum', 'balanced', 'lightweight', 'minimum']}
                isDisabled={isSavingDecodeWindows}
                onPresetChange={(value) => setDecodeWindowState((prev) => ({
                  ...prev,
                  ft8Preset: value,
                  ft8CustomWindows: value === 'custom'
                    ? prev.ft8CustomWindows
                    : FT8_WINDOW_PRESETS[value] ?? prev.ft8CustomWindows,
                }))}
              />
              <DecodeWindowPresetField
                label={t('system.ft4DecodeWindow')}
                preset={decodeWindowState.ft4Preset}
                customWindows={decodeWindowState.ft4CustomWindows}
                presets={FT4_WINDOW_PRESETS}
                presetIds={['maximum', 'balanced']}
                isDisabled={isSavingDecodeWindows}
                onPresetChange={(value) => setDecodeWindowState((prev) => ({
                  ...prev,
                  ft4Preset: value,
                  ft4CustomWindows: value === 'custom'
                    ? prev.ft4CustomWindows
                    : FT4_WINDOW_PRESETS[value] ?? prev.ft4CustomWindows,
                }))}
              />
            </div>
          </SettingsBlock>

          {decodeWindowState.ft8Preset === 'custom' && (
            <SettingsBlock>
              <CustomWindowEditor
                mode="FT8"
                windows={decodeWindowState.ft8CustomWindows}
                defaultWindows={FT8_WINDOW_PRESETS['balanced']}
                isDisabled={isSavingDecodeWindows}
                onChange={(windows) => setDecodeWindowState((prev) => ({ ...prev, ft8CustomWindows: windows }))}
              />
            </SettingsBlock>
          )}

          {decodeWindowState.ft4Preset === 'custom' && (
            <SettingsBlock>
              <CustomWindowEditor
                mode="FT4"
                windows={decodeWindowState.ft4CustomWindows}
                defaultWindows={FT4_WINDOW_PRESETS['balanced']}
                isDisabled={isSavingDecodeWindows}
                onChange={(windows) => setDecodeWindowState((prev) => ({ ...prev, ft4CustomWindows: windows }))}
              />
            </SettingsBlock>
          )}

          <SettingsRow
            label={t('system.decodeWhileTransmitting')}
            description={(
              <>
                <span className="block">
                  <strong className="font-medium text-foreground">{t('system.off')} ({t('system.recommended')})</strong>: {t('system.decodeWhileTransmittingOffDesc')}
                </span>
                <span className="mt-1 block">
                  <strong className="font-medium text-foreground">{t('system.on')} ({t('system.advanced')})</strong>: {t('system.decodeWhileTransmittingOnDesc')}
                </span>
              </>
            )}
            control={(
              <Switch
                aria-label={t('system.decodeWhileTransmitting')}
                isSelected={decodeWhileTransmitting}
                onChange={setDecodeWhileTransmitting}
                isDisabled={isSavingFt8}
              >
                <Switch.Content>
                  <Switch.Control className={decodeWhileTransmitting ? 'bg-warning' : undefined}>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            )}
          />

          <SettingsRow
            label={t('system.spectrumWhileTransmitting')}
            description={(
              <>
                <span className="block">
                  <strong className="font-medium text-foreground">{t('system.on')} ({t('system.recommended')})</strong>: {t('system.spectrumWhileTransmittingOnDesc')}
                </span>
                <span className="mt-1 block">
                  <strong className="font-medium text-foreground">{t('system.off')}</strong>: {t('system.spectrumWhileTransmittingOffDesc')}
                </span>
              </>
            )}
            control={(
              <Switch
                aria-label={t('system.spectrumWhileTransmitting')}
                isSelected={spectrumWhileTransmitting}
                onChange={setSpectrumWhileTransmitting}
                isDisabled={isSavingFt8}
              >
                <Switch.Content>
                  <Switch.Control className={spectrumWhileTransmitting ? 'bg-success' : undefined}>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            )}
          />
        </SettingsAdvancedDisclosure>
      </SettingsSection>

      <SettingsSection title={t('system.transmitProtectionTitle')}>
        <SettingsBlock>
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div className="min-w-0 flex-1">
              <p className={SETTINGS_SUBTITLE_CLASS}>{t('system.maxSameTransmissionCount')}</p>
              <p className={`mt-0.5 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.maxSameTransmissionCountDesc')}</p>
            </div>
            <TextField
              fullWidth
              type="number"
              value={maxSameTransmissionCountDraft}
              onChange={handleMaxSameTransmissionCountChange}
              onBlur={commitMaxSameTransmissionCountDraft}
              isDisabled={isSavingFt8}
              className="w-full md:w-72"
            >
              <Label>{t('system.maxSameTransmissionCountField')}</Label>
              <Input min={MIN_MAX_SAME_TRANSMISSION_COUNT} max={MAX_MAX_SAME_TRANSMISSION_COUNT} step={1} />
              <Description>{t('system.maxSameTransmissionCountHint')}</Description>
            </TextField>
          </div>
        </SettingsBlock>
      </SettingsSection>
    </SettingsPage>
  );
};
