import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Label,
  ListBox,
  Modal,
  Select,
  Spinner,
  Tooltip,
  type Key,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faGear, faMicrochip, faSatelliteDish } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { CW_MAX_RX_CHANNELS, CW_RX_CHANNEL_WIDTH_HZ, CW_SSB_TARGET_MAX_HZ } from '@tx5dr/contracts';
import { useCWDecoder } from '../../hooks/useCWDecoder';
import { deriveCWChannelConfirmedText } from '../../hooks/cwDecoderTranscript';
import { setCWQSOHisCallsign } from '../../store/cwQsoDraftStore';
import { useCan } from '../../store/authStore';
import { useCWState } from '../../store/radioStore';
import { openExternal } from '../../utils/openExternal';
import {
  getCWDecoderErrorMessageKey,
  getCWDecoderRuntimeDescription,
  getCWDecoderRuntimeLabel,
  normalizeCWDecoderRuntimeBackends,
  normalizeSelectedCWDecoderRuntimeBackend,
} from '../../utils/cwDecoderRuntimeOptions';
import {
  CW_DECODER_FILTER_WIDTH_OPTIONS,
  CW_DECODER_TARGET_MIN_HZ,
  clampCWDecoderFilterWidth,
  clampCWDecoderTargetFreq,
} from '../../utils/cwDecoderTuning';
import { DecoderHeader } from '../keyboard-mode/DecoderHeader';
import { DecoderTranscriptView, type DecoderTranscriptLabels } from '../keyboard-mode/DecoderTranscriptView';

const DEFAULT_MODEL_SIZES = ['tiny', 'small'] as const;

interface DecoderSettingsDraft {
  backend: string;
  modelSize: string;
  runtimeBackend: string;
}

interface BackendAttribution {
  name: string;
  sourceUrl: string;
  license: string;
}

const BACKEND_ATTRIBUTIONS: Record<string, BackendAttribution> = {
  'deepcw-onnx': {
    name: 'DeepCW / deepcw-engine',
    sourceUrl: 'https://github.com/e04/deepcw-engine',
    license: 'AGPL-3.0-only',
  },
};

function stringList(value: unknown, fallback: readonly string[]): string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : [...fallback];
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function getBackendLabel(backend: { id?: string; label?: string; name?: unknown } | null | undefined): string {
  return backend?.label ?? (typeof backend?.name === 'string' ? backend.name : undefined) ?? backend?.id ?? '';
}

function getBackendAttribution(backendId: string, backend: Record<string, unknown> | null | undefined): BackendAttribution | null {
  const descriptorUrl = readString(backend?.sourceUrl) ?? readString(backend?.projectUrl);
  if (descriptorUrl) {
    return {
      name: readString(backend?.attributionName) ?? getBackendLabel(backend) ?? backendId,
      sourceUrl: descriptorUrl,
      license: readString(backend?.license) ?? 'Open source',
    };
  }
  return BACKEND_ATTRIBUTIONS[backendId] ?? null;
}

/** Trigger shows the item's text value, not its rich list content. */
function selectedTextOnly({ isPlaceholder, selectedText, defaultChildren }: {
  isPlaceholder: boolean;
  selectedText: string;
  defaultChildren: React.ReactNode;
}): React.ReactNode {
  return isPlaceholder ? defaultChildren : selectedText;
}

function makeSettingsDraft(backend: string, modelSize: string, runtimeBackend: string): DecoderSettingsDraft {
  return { backend, modelSize, runtimeBackend };
}

export function CWDecoderPanel() {
  const { t } = useTranslation('radio');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<DecoderSettingsDraft | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingFilterWidth, setSavingFilterWidth] = useState<number | null>(null);
  const [savingChannels, setSavingChannels] = useState(false);
  const [selectedChannel, setSelectedChannel] = useState(1);
  const canControlDecoder = useCan('execute', 'CWDecoder');
  const canConfigureDecoder = useCan('update', 'CWDecoderConfig');
  const { cwKeyerStatus } = useCWState();
  const {
    config,
    txTuningPending,
    backends,
    effectiveBackend,
    status,
    channelCount,
    channelTranscripts,
    pendingText,
    confirmedText,
    confirmedSegments,
    loading,
    error,
    start,
    stop,
    updateConfig,
    tuneRuntime,
    clearTranscript,
  } = useCWDecoder();

  const backendId = status.backend ?? config?.backend ?? effectiveBackend?.id ?? '';
  const modelSize = String(config?.modelSize ?? config?.model ?? status.model ?? effectiveBackend?.model ?? 'tiny');
  const runtimeBackend = String(config?.runtimeBackend ?? config?.runtime ?? status.runtime ?? effectiveBackend?.runtime ?? 'cpu');
  const targetFreqHz = clampCWDecoderTargetFreq(config?.targetFreqHz ?? 800, config?.rxSideband);
  const ssb = config?.rxSideband === 'USB' || config?.rxSideband === 'LSB';
  const multi = channelCount > 1;
  const channelMode = config?.channelMode ?? 'auto';
  const activeChannel = selectedChannel <= channelCount ? selectedChannel : 1;
  const activeTranscript = channelTranscripts[activeChannel];
  const fixedFrequencies = useMemo(() => Array.from(
    { length: Math.max(channelCount, config?.channelFrequenciesHz?.length ?? 0) },
    (_, index) => config?.channelFrequenciesHz?.[index] ?? Math.round((index + 0.5) * CW_RX_CHANNEL_WIDTH_HZ),
  ), [channelCount, config?.channelFrequenciesHz]);
  const activeFrequency = fixedFrequencies[activeChannel - 1];
  const activeText = useMemo(() => deriveCWChannelConfirmedText(activeTranscript?.segments ?? []),
    [activeTranscript?.segments]);
  const hasChannelText = Object.values(channelTranscripts).some(row => row?.segments.length || row?.pending?.text);
  const configuredWidth = clampCWDecoderFilterWidth(typeof config?.filterWidthHz === 'number' ? config.filterWidthHz : 800);
  const filterWidthHz = multi ? Math.min(configuredWidth, CW_RX_CHANNEL_WIDTH_HZ) : configuredWidth;
  const model = (status.model ?? modelSize) || t('cw.decoder.modelUnknown', 'default');
  const hasModel = !Array.isArray(effectiveBackend?.modelSizes) || effectiveBackend.modelSizes.length > 0;
  const runtime = getCWDecoderRuntimeLabel(
    (hasModel ? status.runtime : effectiveBackend?.runtime) || runtimeBackend || t('cw.decoder.runtimeUnknown', 'auto'),
  );
  const isEnabled = status.enabled || status.running || status.state === 'starting';
  const showDecoderDetails = isEnabled || status.state === 'stopping';
  const decoderErrorKey = error ? null : getCWDecoderErrorMessageKey(status.lastErrorCode);
  const decoderErrorText = error ?? (decoderErrorKey ? t(decoderErrorKey) : status.lastError);
  const statusColor = status.state === 'error'
    ? 'danger'
    : status.running
      ? 'success'
      : status.state === 'starting' || status.state === 'stopping'
        ? 'warning'
        : 'default';
  const transcriptLabels = useMemo<DecoderTranscriptLabels>(() => ({
    title: multi ? `CW ${activeChannel} · ${t('cw.decoder.transcript', 'Transcript')}` : t('cw.decoder.transcript', 'Transcript'),
    empty: t('cw.decoder.pendingEmpty', 'Listening for decoded Morse...'),
    useCallsign: (callsign) => t('cw.decoder.useCallsign', 'Use callsign {{callsign}}', { callsign }),
    noCallsign: t('cw.decoder.noCallsign', 'No callsign found'),
    clear: multi ? t('cw.decoder.clearAllChannels', 'Clear all channels') : t('cw.decoder.clear', 'Clear'),
  }), [t, multi, activeChannel]);
  const draft = settingsDraft ?? makeSettingsDraft(backendId, modelSize, runtimeBackend);
  const draftBackend = backends.find(item => item.id === draft.backend) ?? effectiveBackend;
  const draftBackendLabel = getBackendLabel(draftBackend) || draft.backend || t('cw.decoder.backendUnknown', 'backend');
  const draftAttribution = getBackendAttribution(draft.backend, draftBackend);
  const draftHasModel = !Array.isArray(draftBackend?.modelSizes) || draftBackend.modelSizes.length > 0;
  const modelSizeOptions = stringList(draftBackend?.modelSizes, DEFAULT_MODEL_SIZES);
  const normalizedDraftModelSize = modelSizeOptions.includes(draft.modelSize) ? draft.modelSize : modelSizeOptions[0] ?? draft.modelSize;
  const runtimeBackendOptions = normalizeCWDecoderRuntimeBackends(draftBackend?.runtimeBackends);
  const normalizedDraftRuntimeBackend = normalizeSelectedCWDecoderRuntimeBackend(draft.runtimeBackend, runtimeBackendOptions);
  const filterWidthOptions = useMemo(() => (
    Array.from(new Set<number>([...CW_DECODER_FILTER_WIDTH_OPTIONS, filterWidthHz]))
      .filter(width => !multi || width <= CW_RX_CHANNEL_WIDTH_HZ)
      .sort((left, right) => left - right)
  ), [filterWidthHz, multi]);
  const settingsChanged = draft.backend !== backendId
    || (draftHasModel && normalizedDraftModelSize !== modelSize)
    || (runtimeBackendOptions.length > 1 && normalizedDraftRuntimeBackend !== runtimeBackend);

  useEffect(() => {
    if (!settingsOpen) return;
    setSettingsDraft(makeSettingsDraft(backendId, modelSize, runtimeBackend));
  }, [backendId, modelSize, runtimeBackend, settingsOpen]);

  const handleEnabledChange = (enabled: boolean) => {
    if (!canControlDecoder) return;
    if (enabled) {
      if (loading || savingChannels) return;
      void start();
    } else {
      void stop();
    }
  };

  const handleBackendChange = (key: Key) => {
    if (!canConfigureDecoder) return;
    const nextBackendId = String(key);
    const nextBackend = backends.find(item => item.id === nextBackendId);
    const nextModelSizes = stringList(nextBackend?.modelSizes, DEFAULT_MODEL_SIZES);
    setSettingsDraft(prev => {
      const current = prev ?? makeSettingsDraft(backendId, modelSize, runtimeBackend);
      return {
        ...current,
        backend: nextBackendId,
        modelSize: nextModelSizes.includes(current.modelSize) ? current.modelSize : nextModelSizes[0] ?? current.modelSize,
      };
    });
  };

  const handleModelSizeChange = (key: Key) => {
    if (!canConfigureDecoder) return;
    setSettingsDraft(prev => ({
      ...(prev ?? makeSettingsDraft(backendId, modelSize, runtimeBackend)),
      modelSize: String(key),
    }));
  };

  const handleRuntimeBackendChange = (key: Key) => {
    if (!canConfigureDecoder) return;
    setSettingsDraft(prev => ({
      ...(prev ?? makeSettingsDraft(backendId, modelSize, runtimeBackend)),
      runtimeBackend: String(key),
    }));
  };

  const channelControlsDisabled = !canConfigureDecoder || loading || savingChannels || savingFilterWidth !== null
    || status.state === 'starting' || status.state === 'stopping';

  const selectChannel = (id: number, frequency: number | null | undefined) => {
    setSelectedChannel(id);
    // Snapshot the displayed tone on click; scanner updates must not retune TX.
    if (!ssb || channelControlsDisabled || txTuningPending || cwKeyerStatus?.active
      || frequency == null || !Number.isFinite(frequency)) return;
    const hz = Math.round(frequency);
    if (hz < CW_DECODER_TARGET_MIN_HZ || hz > CW_SSB_TARGET_MAX_HZ || hz === config?.targetFreqHz) return;
    void updateConfig({ targetFreqHz: hz });
  };

  const changeChannels = async (patch: { channelCount: number } | { channelMode: 'auto' | 'fixed' } | { channelFrequenciesHz: number[] }) => {
    if (!ssb || channelControlsDisabled) return;
    setSavingChannels(true);
    try {
      await updateConfig(patch);
    } finally {
      setSavingChannels(false);
    }
  };

  const handleFilterWidthChange = async (width: number) => {
    if (!canConfigureDecoder || savingFilterWidth !== null || width === filterWidthHz) return;
    const nextWidth = clampCWDecoderFilterWidth(width);
    setSavingFilterWidth(nextWidth);
    try {
      await tuneRuntime({ filterWidthHz: nextWidth });
      await updateConfig({ filterWidthHz: nextWidth });
    } finally {
      setSavingFilterWidth(null);
    }
  };

  const openSettings = () => {
    if (!canConfigureDecoder) return;
    setSettingsDraft(makeSettingsDraft(backendId, modelSize, runtimeBackend));
    setSettingsOpen(true);
  };

  const closeSettings = () => {
    setSettingsOpen(false);
    setSettingsDraft(null);
    setSavingSettings(false);
  };

  const saveSettings = async () => {
    if (!canConfigureDecoder || !settingsChanged || savingSettings) return;
    setSavingSettings(true);
    try {
      await updateConfig({
        backend: draft.backend,
        ...(draftHasModel ? { modelSize: normalizedDraftModelSize, runtimeBackend: normalizedDraftRuntimeBackend } : {}),
      });
      closeSettings();
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <>
      <div className="shrink-0 rounded-2xl bg-surface/80 p-3 shadow-xs ring-1 ring-border/60">
        <DecoderHeader
          icon={faSatelliteDish}
          title={t('cw.decoder.title', 'CW Decoder')}
          statusLabel={t(`cw.decoder.state.${status.state}`, status.state)}
          statusColor={statusColor}
          enabled={isEnabled}
          switchDisabled={!canControlDecoder || loading || status.state === 'starting' || status.state === 'stopping'}
          onEnabledChange={handleEnabledChange}
          switchAriaLabel={canControlDecoder ? t('cw.decoder.enable', 'Enable CW decoder') : t('cw.decoder.controlPermissionRequired', 'No permission to control CW decoder')}
          details={(
            <>
              <FontAwesomeIcon icon={faMicrochip} className="text-[10px]" />
              <span className="truncate">{backendId || t('cw.decoder.backendUnknown', 'backend')}</span>
              {hasModel && <><span>·</span><span className="truncate">{model}</span></>}
              <span>·</span>
              <span className="truncate">{runtime}</span>
              <Tooltip delay={0}>
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  className="ml-0.5 h-5 w-5 min-w-5 text-muted"
                  aria-label={t('cw.decoder.settings', 'Decoder settings')}
                  isDisabled={!canConfigureDecoder}
                  onPress={openSettings}
                >
                  <FontAwesomeIcon icon={faGear} className="text-[10px]" />
                </Button>
                <Tooltip.Content>
                  {canConfigureDecoder ? t('cw.decoder.settings', 'Decoder settings') : t('cw.decoder.configPermissionRequired', 'No permission to change decoder settings')}
                </Tooltip.Content>
              </Tooltip>
              {/* The native title hint sits on a wrapper: RAC Select and its trigger drop `title`. */}
              <span
                className="w-[76px] shrink-0"
                title={multi ? t('cw.decoder.channelWidth', '{{width}} Hz per channel', { width: filterWidthHz })
                  : t('cw.decoder.filterSummary', '{{target}} Hz tone · {{width}} Hz width', {
                  target: targetFreqHz,
                  width: filterWidthHz,
                })}
              >
                <Select
                  fullWidth
                  variant="secondary"
                  aria-label={t('cw.decoder.filter', 'Audio filter')}
                  value={String(filterWidthHz)}
                  isDisabled={channelControlsDisabled}
                  onChange={(key) => {
                    // Re-selecting the current width keeps it.
                    if (key == null || Array.isArray(key)) return;
                    const width = Number(key);
                    if (Number.isFinite(width)) {
                      void handleFilterWidthChange(width);
                    }
                  }}
                >
                  <Select.Trigger className="h-5 min-h-5 rounded-md bg-surface-secondary px-1.5">
                    <Select.Value className="text-[10px] text-muted" />
                    <Select.Indicator className="h-3 w-3 text-muted/75" />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {filterWidthOptions.map(width => (
                        <ListBox.Item key={String(width)} id={String(width)} textValue={`${width} Hz`}>
                          {width} Hz
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              </span>
            </>
          )}
        />

        {ssb && (
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5">
              {t('cw.decoder.channelCount', 'RX channels')}
              <select
                className="rounded-md bg-surface-secondary px-2 py-1 text-foreground"
                value={channelCount}
                disabled={channelControlsDisabled}
                onChange={event => void changeChannels({ channelCount: Number(event.currentTarget.value) })}
              >
                {Array.from({ length: CW_MAX_RX_CHANNELS }, (_, i) => (
                  <option key={i + 1} value={i + 1}>{i + 1}</option>
                ))}
              </select>
            </label>
            {multi && (
              <label className="flex items-center gap-1.5">
                {t('cw.decoder.channelMode', 'Tuning')}
                <select
                  className="rounded-md bg-surface-secondary px-2 py-1 text-foreground"
                  value={channelMode}
                  disabled={channelControlsDisabled}
                  onChange={event => void changeChannels({ channelMode: event.currentTarget.value === 'fixed' ? 'fixed' : 'auto' })}
                >
                  <option value="auto">{t('cw.decoder.channelAuto', 'Auto scan')}</option>
                  <option value="fixed">{t('cw.decoder.channelFixed', 'Fixed frequencies')}</option>
                </select>
              </label>
            )}
            {multi && channelMode === 'fixed' && (
              <label className="flex items-center gap-1.5">
                CW {activeChannel}
                <input
                  key={`${activeChannel}-${activeFrequency}`}
                  className="w-20 rounded-md bg-surface-secondary px-2 py-1 text-foreground"
                  type="number"
                  min={100}
                  max={CW_SSB_TARGET_MAX_HZ}
                  step={1}
                  required
                  defaultValue={activeFrequency}
                  disabled={channelControlsDisabled}
                  onKeyDown={event => {
                    if (event.key !== 'Enter' && event.key !== 'Escape') return;
                    event.preventDefault();
                    if (event.key === 'Escape') event.currentTarget.value = String(activeFrequency);
                    if (event.currentTarget.reportValidity()) event.currentTarget.blur();
                  }}
                  onBlur={event => {
                    const input = event.currentTarget;
                    const frequency = input.valueAsNumber;
                    input.value = String(activeFrequency);
                    if (!Number.isInteger(frequency) || frequency < 100 || frequency > CW_SSB_TARGET_MAX_HZ
                      || frequency === activeFrequency) return;
                    const channelFrequenciesHz = [...fixedFrequencies];
                    channelFrequenciesHz[activeChannel - 1] = frequency;
                    void changeChannels({ channelFrequenciesHz });
                  }}
                />
                Hz
              </label>
            )}
            {savingChannels && <Spinner size="sm" />}
          </div>
        )}

        {(showDecoderDetails || error) && decoderErrorText && (
          <div
            className="mt-3 break-words rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-xs leading-5 text-danger-soft-foreground"
            title={decoderErrorKey ? status.lastError ?? undefined : undefined}
          >
            {decoderErrorText}
          </div>
        )}

        {multi && (showDecoderDetails || channelMode === 'fixed') && (
          <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-border/60">
            {Array.from({ length: channelCount }, (_, index) => {
              const id = index + 1;
              const frequency = channelMode === 'fixed'
                ? fixedFrequencies[index]
                : status.channels?.find(channel => channel.channelId === id)?.targetFreqHz;
              const row = channelTranscripts[id];
              const preview = deriveCWChannelConfirmedText(row?.segments.slice(-12) ?? []).slice(-48);
              const pending = row?.pending?.text ?? '';
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={activeChannel === id}
                  disabled={ssb && txTuningPending}
                  onClick={() => selectChannel(id, frequency)}
                  className={`flex w-full items-center gap-2 px-2 py-1 text-left font-mono text-xs hover:bg-surface-secondary ${
                    activeChannel === id ? 'bg-accent/10 text-accent' : 'text-foreground'
                  }`}
                >
                  <span className="w-5 shrink-0 text-right">{id}</span>
                  <span className="w-16 shrink-0 text-right text-muted">
                    {frequency != null ? `${Math.round(frequency)} Hz`
                      : channelMode === 'auto' && status.running ? t('cw.decoder.scanning', 'Scanning') : '—'}
                  </span>
                  <span className="min-w-0 flex-1 truncate" dir="rtl">
                    <bdi dir="ltr">{preview}{pending && <span className="text-muted"> {pending}</span>}</bdi>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <DecoderTranscriptView
          key={multi ? activeChannel : 0}
          visible={showDecoderDetails}
          confirmedText={multi ? activeText : confirmedText}
          pendingText={multi ? activeTranscript?.pending?.text ?? '' : pendingText}
          labels={transcriptLabels}
          onUseCallsign={setCWQSOHisCallsign}
          onClear={clearTranscript}
          clearDisabled={!canControlDecoder || (multi ? !hasChannelText : confirmedSegments.length === 0 && !pendingText)}
        />
      </div>

      <Modal.Backdrop isOpen={settingsOpen} onOpenChange={(open) => { if (!open) closeSettings(); }}>
        <Modal.Container size="sm" placement="center" scroll="inside">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header className="flex flex-col items-start gap-1">
              <Modal.Heading>{t('cw.decoder.settings', 'Decoder settings')}</Modal.Heading>
              <span className="text-xs font-normal text-muted">
                {draftBackendLabel} · {draftHasModel && <>{normalizedDraftModelSize} · </>} {getCWDecoderRuntimeLabel(normalizedDraftRuntimeBackend)}
              </span>
            </Modal.Header>
            <Modal.Body className="flex flex-col gap-4 text-foreground">
              <div className="space-y-1.5">
                <Select
                  fullWidth
                  value={draft.backend || null}
                  isDisabled={!canConfigureDecoder || backends.length === 0 || savingSettings}
                  onChange={(key) => {
                    if (key == null || Array.isArray(key)) return;
                    handleBackendChange(key);
                  }}
                >
                  <Label>{t('cw.decoder.backend', 'Backend')}</Label>
                  <Select.Trigger>
                    <Select.Value>{selectedTextOnly}</Select.Value>
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {backends.map(backend => (
                        <ListBox.Item key={backend.id} id={backend.id} textValue={getBackendLabel(backend) || backend.id}>
                          <div className="flex flex-1 items-center justify-between gap-2">
                            <span>{getBackendLabel(backend) || backend.id}</span>
                            {backend.available === false && <span className="text-[10px] text-warning">{t('cw.decoder.unavailable', 'Unavailable')}</span>}
                          </div>
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
                {draftAttribution && (
                  <div className="px-1 text-xs font-normal leading-5 text-muted/75">
                    {t('cw.decoder.backendSourceLicenseNotice', '{{name}} is {{license}} open-source software. Original project:', {
                      name: draftAttribution.name,
                      license: draftAttribution.license,
                    })}
                    {' '}
                    <button
                      type="button"
                      className="text-left text-accent underline-offset-2 hover:underline"
                      onClick={() => openExternal(draftAttribution.sourceUrl)}
                    >
                      {draftAttribution.sourceUrl}
                    </button>
                  </div>
                )}
              </div>

              {draftHasModel && (
                <Select
                  fullWidth
                  value={normalizedDraftModelSize || null}
                  isDisabled={!canConfigureDecoder || savingSettings}
                  onChange={(key) => {
                    if (key == null || Array.isArray(key)) return;
                    handleModelSizeChange(key);
                  }}
                >
                  <Label>{t('cw.decoder.modelSize', 'Model size')}</Label>
                  <Select.Trigger>
                    <Select.Value>{selectedTextOnly}</Select.Value>
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {modelSizeOptions.map(size => (
                        <ListBox.Item key={size} id={size} textValue={size}>
                          {t(`cw.decoder.modelSizes.${size}`, size)}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              )}

              <Select
                fullWidth
                value={normalizedDraftRuntimeBackend || null}
                isDisabled={!canConfigureDecoder || savingSettings}
                onChange={(key) => {
                  if (key == null || Array.isArray(key)) return;
                  handleRuntimeBackendChange(key);
                }}
              >
                <Label>{t('cw.decoder.runtimeMode', 'Runtime mode')}</Label>
                <Select.Trigger>
                  <Select.Value>{selectedTextOnly}</Select.Value>
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {runtimeBackendOptions.map(runtimeOption => {
                      const description = getCWDecoderRuntimeDescription(runtimeOption);
                      return (
                        <ListBox.Item key={runtimeOption} id={runtimeOption} textValue={getCWDecoderRuntimeLabel(runtimeOption)}>
                          <div className="flex flex-1 flex-col gap-0.5">
                            <span>{t(`cw.decoder.runtimeBackends.${runtimeOption}.label`, getCWDecoderRuntimeLabel(runtimeOption))}</span>
                            {description && (
                              <span className="text-[11px] leading-4 text-muted/75">
                                {t(`cw.decoder.runtimeBackends.${runtimeOption}.description`, description)}
                              </span>
                            )}
                          </div>
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      );
                    })}
                  </ListBox>
                </Select.Popover>
              </Select>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={closeSettings} isDisabled={savingSettings}>
                {t('cw.decoder.cancel', 'Cancel')}
              </Button>
              <Button
                variant="primary"
                onPress={saveSettings}
                isPending={savingSettings}
                isDisabled={!canConfigureDecoder || !settingsChanged}
              >
                {savingSettings && <Spinner size="sm" color="current" />}
                {t('cw.decoder.save', 'Save')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
