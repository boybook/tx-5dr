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
import { api, ApiError } from '@tx5dr/core';
import type { DecodeWindowSettings, Ft8Decoder } from '@tx5dr/contracts';
import { DEFAULT_DECODE_WINDOW_SETTINGS, FT4_WINDOW_PRESETS, FT8_WINDOW_PRESETS, FT8RS_PROFILES, Ft8DxCallSchema } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { openExternal } from '../../utils/openExternal';
import { SettingsAdvancedDisclosure } from './SettingsAdvancedDisclosure';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import {
  SETTINGS_SUBDESC_CLASS,
  SETTINGS_SUBTITLE_CLASS,
  showApiErrorToast,
  toSettingsSaveError,
} from './systemSettingsShared';

const logger = createLogger('DecodeSettings');
const FT8RS_URL = 'https://github.com/boybook/ft8rs';

function WsjtxSelector({ label }: { label: string }) {
  return (
    <SettingsRow label={label} control={(
      <Select aria-label={label} value="wsjtx-lib" className="w-40">
        <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
        <Select.Popover>
          <ListBox>
            <ListBox.Item id="wsjtx-lib" textValue="wsjtx-lib">wsjtx-lib<ListBox.ItemIndicator /></ListBox.Item>
          </ListBox>
        </Select.Popover>
      </Select>
    )} />
  );
}

function Ft8rsLabel() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      ft8rs
      <Chip size="sm" color="warning" variant="soft" title={t('system.ft8rsExperimental')}>
        <Chip.Label>beta</Chip.Label>
      </Chip>
    </span>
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

const profileNames = { wsjtx: 'WSJT-X', 'wsjtx-plus': 'WSJT-X+', jtdx: 'JTDX', hybrid: 'Hybrid', dx: 'DX' };

interface DecodeWindowState {
  backend: Ft8Decoder['backend'];
  profile: typeof FT8RS_PROFILES[number];
  dxCall: string;
  decodeDepth: number;
  ft8Preset: string;
  ft8CustomWindows: number[];
  ft4Preset: string;
  ft4CustomWindows: number[];
}

const MAX_CUSTOM_WINDOWS = 8;

const DEFAULT_DECODE_WINDOW_STATE: DecodeWindowState = {
  backend: 'wsjtx-lib', profile: 'wsjtx-plus', dxCall: '',
  decodeDepth: DEFAULT_DECODE_WINDOW_SETTINGS.decodeDepth ?? 3,
  ft8Preset: DEFAULT_DECODE_WINDOW_SETTINGS.ft8?.preset ?? 'balanced',
  ft8CustomWindows: [...FT8_WINDOW_PRESETS[DEFAULT_DECODE_WINDOW_SETTINGS.ft8?.preset ?? 'balanced']],
  ft4Preset: DEFAULT_DECODE_WINDOW_SETTINGS.ft4?.preset ?? 'balanced',
  ft4CustomWindows: [...FT4_WINDOW_PRESETS[DEFAULT_DECODE_WINDOW_SETTINGS.ft4?.preset ?? 'balanced']],
};

function buildDecodeWindowState(settings?: DecodeWindowSettings): DecodeWindowState {
  const resolvedSettings = settings ?? DEFAULT_DECODE_WINDOW_SETTINGS;
  const decoder = resolvedSettings.ft8Decoder;
  const ft8Preset = resolvedSettings.ft8?.preset ?? DEFAULT_DECODE_WINDOW_STATE.ft8Preset;
  const ft4Preset = resolvedSettings.ft4?.preset ?? DEFAULT_DECODE_WINDOW_STATE.ft4Preset;

  return {
    backend: decoder?.backend ?? 'wsjtx-lib',
    profile: decoder?.backend === 'ft8rs' ? decoder.profile : 'wsjtx-plus',
    dxCall: decoder?.backend === 'ft8rs' && decoder.profile === 'dx' ? decoder.dxCall : '',
    decodeDepth: resolvedSettings.decodeDepth ?? DEFAULT_DECODE_WINDOW_STATE.decodeDepth,
    ft8Preset,
    ft8CustomWindows: resolvedSettings.ft8?.customWindowTiming ?? [...(FT8_WINDOW_PRESETS[ft8Preset] ?? DEFAULT_DECODE_WINDOW_STATE.ft8CustomWindows)],
    ft4Preset,
    ft4CustomWindows: resolvedSettings.ft4?.customWindowTiming ?? [...(FT4_WINDOW_PRESETS[ft4Preset] ?? DEFAULT_DECODE_WINDOW_STATE.ft4CustomWindows)],
  };
}

function decodeWindowStatesEqual(left: DecodeWindowState, right: DecodeWindowState): boolean {
  return left.ft8Preset === right.ft8Preset
    && left.backend === right.backend
    && (left.backend !== 'ft8rs' || (left.profile === right.profile && (left.profile !== 'dx' || left.dxCall === right.dxCall)))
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

export const DecodeSettings: React.FC = () => {
  const { t } = useTranslation();
  const [error, setError] = useState('');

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

  useEffect(() => {
    void loadFt8Settings();
    void loadDecodeWindowSettings();
    // Load once on mount.
  }, []);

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
  const { backend, profile, dxCall } = decodeWindowState;
  const invalidTarget = backend === 'ft8rs' && profile === 'dx' && !Ft8DxCallSchema.safeParse(dxCall).success;
  useSettingsDraft({
    isDirty: !decodeWindowStatesEqual(decodeWindowState, originalDecodeWindowState),
    validate: () => invalidTarget ? t('system.dxCallInvalid') : null,
    save: async () => {
      setIsSavingDecodeWindows(true);
      try {
        await api.updateDecodeWindowSettings({
          ft8Decoder: backend === 'wsjtx-lib' ? { backend } : { backend, profile, ...(profile === 'dx' && { dxCall }) },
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
    <SettingsPage title={t('system.pages.decode.title')} description={t('system.pages.decode.description')}>
      {error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <Alert status="accent" className="text-xs">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title><Ft8rsLabel /></Alert.Title>
          <Alert.Description>
            {t('system.ft8rsIntro')}{' '}
            <a href={FT8RS_URL} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2"
              onClick={event => { event.preventDefault(); openExternal(FT8RS_URL); }}>GitHub</a>
          </Alert.Description>
        </Alert.Content>
      </Alert>

      <SettingsSection title="FT8">
        <SettingsRow
          label={t('system.ft8Decoder')}
          description={t('system.ft8DecoderHint')}
          control={(
            <Select aria-label={t('system.ft8Decoder')} value={backend} className="w-40" isDisabled={isSavingDecodeWindows}
              onChange={key => {
                if (key === 'wsjtx-lib' || key === 'ft8rs') setDecodeWindowState(prev => ({ ...prev, backend: key }));
              }}>
              <Select.Trigger>
                <Select.Value>{() => backend === 'ft8rs' ? <Ft8rsLabel /> : 'wsjtx-lib'}</Select.Value>
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  <ListBox.Item id="wsjtx-lib" textValue="wsjtx-lib">wsjtx-lib<ListBox.ItemIndicator /></ListBox.Item>
                  <ListBox.Item id="ft8rs" textValue="ft8rs beta"><Ft8rsLabel /><ListBox.ItemIndicator /></ListBox.Item>
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        />
        {backend === 'ft8rs' && (
          <SettingsRow
            label={t('system.ft8Profile')}
            description={t(`system.ft8Profiles.${profile}`)}
            control={(
              <Select aria-label={t('system.ft8Profile')} value={profile} className="w-40" isDisabled={isSavingDecodeWindows}
                onChange={key => {
                  const selected = FT8RS_PROFILES.find(id => id === key);
                  if (selected) setDecodeWindowState(prev => ({ ...prev, profile: selected }));
                }}>
                <Select.Trigger><Select.Value>{() => profileNames[profile]}</Select.Value><Select.Indicator /></Select.Trigger>
                <Select.Popover placement="bottom end" className="w-80 max-w-[calc(100vw-2rem)]">
                  <ListBox>
                    {FT8RS_PROFILES.map(id => (
                      <ListBox.Item key={id} id={id} textValue={profileNames[id]}>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <Label className="text-sm font-medium">{profileNames[id]}</Label>
                          <Description className="block whitespace-normal text-xs leading-5 text-muted">{t(`system.ft8Profiles.${id}`)}</Description>
                        </div>
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            )}
          />
        )}
        {backend === 'ft8rs' && profile === 'dx' && (
          <SettingsRow label={t('system.dxCall')} control={(
            <TextField className="w-40" aria-label={t('system.dxCall')} isDisabled={isSavingDecodeWindows}
              value={dxCall} isInvalid={invalidTarget} isRequired
              onChange={value => setDecodeWindowState(prev => ({ ...prev, dxCall: value.trim().toUpperCase() }))}>
              <Input className="font-mono text-sm" placeholder="UA3QNA" />
              <FieldError>{t('system.dxCallInvalid')}</FieldError>
            </TextField>
          )} />
        )}
        <WsjtxSelector label={t('system.ft8Encoder')} />
        <SettingsAdvancedDisclosure description={t('system.ft8DecodeWindow')}>
          <SettingsBlock>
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
                ft8CustomWindows: value === 'custom' ? prev.ft8CustomWindows : FT8_WINDOW_PRESETS[value] ?? prev.ft8CustomWindows,
              }))}
            />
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
        </SettingsAdvancedDisclosure>
      </SettingsSection>

      <SettingsSection title="FT4">
        <WsjtxSelector label={t('system.ft4Decoder')} />
        <WsjtxSelector label={t('system.ft4Encoder')} />
        <SettingsAdvancedDisclosure description={t('system.ft4DecodeWindow')}>
          <SettingsBlock>
            <DecodeWindowPresetField
              label={t('system.ft4DecodeWindow')}
              preset={decodeWindowState.ft4Preset}
              customWindows={decodeWindowState.ft4CustomWindows}
              presets={FT4_WINDOW_PRESETS}
              presetIds={['maximum', 'balanced', 'lightweight']}
              isDisabled={isSavingDecodeWindows}
              onPresetChange={(value) => setDecodeWindowState((prev) => ({
                ...prev,
                ft4Preset: value,
                ft4CustomWindows: value === 'custom' ? prev.ft4CustomWindows : FT4_WINDOW_PRESETS[value] ?? prev.ft4CustomWindows,
              }))}
            />
          </SettingsBlock>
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
        </SettingsAdvancedDisclosure>
      </SettingsSection>

      <SettingsSection title={t('system.decodeSectionTitle')}>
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
