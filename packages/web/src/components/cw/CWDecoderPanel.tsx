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
import { useCWDecoder } from '../../hooks/useCWDecoder';
import { setCWQSOHisCallsign } from '../../store/cwQsoDraftStore';
import { useCan } from '../../store/authStore';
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
  const canControlDecoder = useCan('execute', 'CWDecoder');
  const canConfigureDecoder = useCan('update', 'CWDecoderConfig');
  const {
    config,
    backends,
    effectiveBackend,
    status,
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
  const targetFreqHz = clampCWDecoderTargetFreq(typeof config?.targetFreqHz === 'number' ? config.targetFreqHz : 800);
  const filterWidthHz = clampCWDecoderFilterWidth(typeof config?.filterWidthHz === 'number' ? config.filterWidthHz : 800);
  const model = (status.model ?? modelSize) || t('cw.decoder.modelUnknown', 'default');
  const runtime = getCWDecoderRuntimeLabel((status.runtime ?? runtimeBackend) || t('cw.decoder.runtimeUnknown', 'auto'));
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
    title: t('cw.decoder.transcript', 'Transcript'),
    empty: t('cw.decoder.pendingEmpty', 'Listening for decoded Morse...'),
    useCallsign: (callsign) => t('cw.decoder.useCallsign', 'Use callsign {{callsign}}', { callsign }),
    noCallsign: t('cw.decoder.noCallsign', 'No callsign found'),
    clear: t('cw.decoder.clear', 'Clear'),
  }), [t]);
  const draft = settingsDraft ?? makeSettingsDraft(backendId, modelSize, runtimeBackend);
  const draftBackend = backends.find(item => item.id === draft.backend) ?? effectiveBackend;
  const draftBackendLabel = getBackendLabel(draftBackend) || draft.backend || t('cw.decoder.backendUnknown', 'backend');
  const draftAttribution = getBackendAttribution(draft.backend, draftBackend);
  const modelSizeOptions = stringList(draftBackend?.modelSizes, DEFAULT_MODEL_SIZES);
  const normalizedDraftModelSize = modelSizeOptions.includes(draft.modelSize) ? draft.modelSize : modelSizeOptions[0] ?? draft.modelSize;
  const runtimeBackendOptions = normalizeCWDecoderRuntimeBackends(draftBackend?.runtimeBackends);
  const normalizedDraftRuntimeBackend = normalizeSelectedCWDecoderRuntimeBackend(draft.runtimeBackend, runtimeBackendOptions);
  const filterWidthOptions = useMemo(() => (
    Array.from(new Set<number>([...CW_DECODER_FILTER_WIDTH_OPTIONS, filterWidthHz])).sort((left, right) => left - right)
  ), [filterWidthHz]);
  const settingsChanged = draft.backend !== backendId
    || normalizedDraftModelSize !== modelSize
    || normalizedDraftRuntimeBackend !== runtimeBackend;

  useEffect(() => {
    if (!settingsOpen) return;
    setSettingsDraft(makeSettingsDraft(backendId, modelSize, runtimeBackend));
  }, [backendId, modelSize, runtimeBackend, settingsOpen]);

  const handleEnabledChange = (enabled: boolean) => {
    if (!canControlDecoder) return;
    if (enabled) {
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

  const handleFilterWidthChange = async (width: number) => {
    if (!canConfigureDecoder || savingFilterWidth !== null || width === filterWidthHz) return;
    const nextWidth = clampCWDecoderFilterWidth(width);
    setSavingFilterWidth(nextWidth);
    try {
      await tuneRuntime({ targetFreqHz, filterWidthHz: nextWidth });
      await updateConfig({ targetFreqHz, filterWidthHz: nextWidth });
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
        modelSize: normalizedDraftModelSize,
        runtimeBackend: normalizedDraftRuntimeBackend,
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
              <span>·</span>
              <span className="truncate">{model}</span>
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
                title={t('cw.decoder.filterSummary', '{{target}} Hz tone · {{width}} Hz width', {
                  target: targetFreqHz,
                  width: filterWidthHz,
                })}
              >
                <Select
                  fullWidth
                  variant="secondary"
                  aria-label={t('cw.decoder.filter', 'Audio filter')}
                  value={String(filterWidthHz)}
                  isDisabled={!canConfigureDecoder || savingFilterWidth !== null}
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

        {showDecoderDetails && decoderErrorText && (
          <div
            className="mt-3 break-words rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-xs leading-5 text-danger-soft-foreground"
            title={decoderErrorKey ? status.lastError ?? undefined : undefined}
          >
            {decoderErrorText}
          </div>
        )}

        <DecoderTranscriptView
          visible={showDecoderDetails}
          confirmedText={confirmedText}
          pendingText={pendingText}
          labels={transcriptLabels}
          onUseCallsign={setCWQSOHisCallsign}
          onClear={clearTranscript}
          clearDisabled={!canControlDecoder || (confirmedSegments.length === 0 && !pendingText)}
        />
      </div>

      <Modal.Backdrop isOpen={settingsOpen} onOpenChange={(open) => { if (!open) closeSettings(); }}>
        <Modal.Container size="sm" placement="center" scroll="inside">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header className="flex flex-col items-start gap-1">
              <Modal.Heading>{t('cw.decoder.settings', 'Decoder settings')}</Modal.Heading>
              <span className="text-xs font-normal text-muted">
                {draftBackendLabel} · {normalizedDraftModelSize} · {getCWDecoderRuntimeLabel(normalizedDraftRuntimeBackend)}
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
