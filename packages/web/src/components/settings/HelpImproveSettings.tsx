import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Description,
  Input,
  Label,
  ListBox,
  Select,
  Spinner,
  Switch,
  TextArea,
  TextField,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faArrowRotateRight,
  faArrowUpRightFromSquare,
  faChartSimple,
  faCheckCircle,
  faCloudArrowUp,
  faClockRotateLeft,
  faShieldHalved,
} from '@fortawesome/free-solid-svg-icons';
import { api, ApiError } from '@tx5dr/core';
import {
  OBSERVABILITY_NOTICE_VERSION,
  type DiagnosticLogSource,
  type DiagnosticLogSourceId,
  type DiagnosticUploadHistoryEntry,
  type DiagnosticUploadReceipt,
  type ObservabilityStatus,
} from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { openExternal } from '../../utils/openExternal';
import { DiagnosticUploadHistoryList, ReceiptIdField } from './DiagnosticUploadReceipt';
import {
  canSubmitDiagnosticUpload,
  chooseDefaultDiagnosticSource,
  DEFAULT_DIAGNOSTIC_TIME_PRESET,
  diagnosticRangeOverlapsSource,
  resolveDiagnosticRange,
  type DiagnosticTimePreset,
} from './helpImprovePolicy';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';

const logger = createLogger('HelpImproveSettings');
const ISSUES_URL = 'https://github.com/boybook/tx-5dr/issues';

type UploadState =
  | { kind: 'success'; receipt: DiagnosticUploadReceipt }
  | {
      kind: 'error';
      message: string;
      details?: {
        code?: string;
        errorId?: string;
        stage?: string;
        httpStatus?: number;
        upstreamStatus?: number;
        localErrorCode?: string;
        localErrno?: number;
        localErrorOperation?: string;
        clientRequestUrl?: string;
        localRequestUrl?: string;
        downstreamRequestUrl?: string;
        technicalMessage?: string;
      };
    }
  | null;

export interface HelpImproveSettingsRef {
  hasUnsavedChanges: () => boolean;
  save: () => Promise<void>;
}

interface HelpImproveSettingsProps {
  onUnsavedChanges?: (hasChanges: boolean) => void;
}

function toLocalInputValue(value: Date): string {
  const offset = value.getTimezoneOffset() * 60 * 1000;
  return new Date(value.getTime() - offset).toISOString().slice(0, 16);
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatRangeBoundary(value: number): string {
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function contextString(context: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = context?.[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function contextNumber(context: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = context?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export const HelpImproveSettings = forwardRef<HelpImproveSettingsRef, HelpImproveSettingsProps>(
  ({ onUnsavedChanges }, ref) => {
    const { t } = useTranslation(['settings', 'common']);
    const [observabilityStatus, setObservabilityStatus] = useState<ObservabilityStatus | null>(null);
    const [observabilityEnabled, setObservabilityEnabled] = useState(true);
    const [originalObservabilityEnabled, setOriginalObservabilityEnabled] = useState(true);
    const [observabilityError, setObservabilityError] = useState(false);
    const [sources, setSources] = useState<DiagnosticLogSource[]>([]);
    const [sourcesLoading, setSourcesLoading] = useState(true);
    const [sourcesError, setSourcesError] = useState(false);
    const [sourceId, setSourceId] = useState<DiagnosticLogSourceId | null>(null);
    const [timePreset, setTimePreset] = useState<DiagnosticTimePreset>(DEFAULT_DIAGNOSTIC_TIME_PRESET);
    const [customFrom, setCustomFrom] = useState(() => toLocalInputValue(new Date(Date.now() - 60 * 60 * 1000)));
    const [customTo, setCustomTo] = useState(() => toLocalInputValue(new Date()));
    const [feedback, setFeedback] = useState('');
    const [uploading, setUploading] = useState(false);
    const [uploadState, setUploadState] = useState<UploadState>(null);
    const [history, setHistory] = useState<DiagnosticUploadHistoryEntry[]>([]);
    const [historyLoading, setHistoryLoading] = useState(true);
    const [historyError, setHistoryError] = useState(false);

    const loadHistory = useCallback(async () => {
      setHistoryLoading(true);
      setHistoryError(false);
      try {
        const result = await api.getDiagnosticUploadHistory();
        setHistory(result.uploads);
      } catch (error) {
        logger.error('Failed to load diagnostic upload history', error);
        setHistoryError(true);
      } finally {
        setHistoryLoading(false);
      }
    }, []);

    useEffect(() => {
      void loadHistory();
    }, [loadHistory]);

    useEffect(() => {
      let active = true;
      void Promise.allSettled([api.getObservabilityStatus(), api.getDiagnosticLogSources()]).then((results) => {
        if (!active) return;
        const [observabilityResult, sourcesResult] = results;
        if (observabilityResult.status === 'fulfilled') {
          const status = observabilityResult.value;
          setObservabilityStatus(status);
          setObservabilityEnabled(status.settings.enabled);
          setOriginalObservabilityEnabled(status.settings.enabled);
          setObservabilityError(false);
        } else {
          logger.error('Failed to load anonymous runtime settings', observabilityResult.reason);
          setObservabilityError(true);
        }
        if (sourcesResult.status === 'fulfilled') {
          const availableSources = sourcesResult.value.sources;
          setSources(availableSources);
          setSourceId(chooseDefaultDiagnosticSource(availableSources));
          setSourcesError(false);
        } else {
          logger.error('Failed to load diagnostic log sources', sourcesResult.reason);
          setSourcesError(true);
        }
        setSourcesLoading(false);
      });
      return () => { active = false; };
    }, []);

    const retrySources = useCallback(async () => {
      setSourcesLoading(true);
      setSourcesError(false);
      setUploadState(null);
      try {
        const result = await api.getDiagnosticLogSources();
        setSources(result.sources);
        setSourceId(chooseDefaultDiagnosticSource(result.sources));
      } catch (error) {
        logger.error('Failed to reload diagnostic log sources', error);
        setSourcesError(true);
      } finally {
        setSourcesLoading(false);
      }
    }, []);

    const hasUnsavedChanges = useCallback(
      () => observabilityEnabled !== originalObservabilityEnabled,
      [observabilityEnabled, originalObservabilityEnabled],
    );

    const save = useCallback(async () => {
      if (!hasUnsavedChanges()) return;
      const status = await api.updateObservabilitySettings({
        enabled: observabilityEnabled,
        noticeVersion: OBSERVABILITY_NOTICE_VERSION,
      });
      setObservabilityStatus(status);
      setObservabilityEnabled(status.settings.enabled);
      setOriginalObservabilityEnabled(status.settings.enabled);
      onUnsavedChanges?.(false);
    }, [hasUnsavedChanges, observabilityEnabled, onUnsavedChanges]);

    useImperativeHandle(ref, () => ({ hasUnsavedChanges, save }), [hasUnsavedChanges, save]);

    useEffect(() => {
      onUnsavedChanges?.(hasUnsavedChanges());
    }, [hasUnsavedChanges, onUnsavedChanges]);

    const selectedSource = useMemo(
      () => sources.find((source) => source.id === sourceId) ?? null,
      [sourceId, sources],
    );

    const sourceLabel = useCallback((id: DiagnosticLogSourceId) => (
      t(`helpImprove.sources.${id}`)
    ), [t]);

    const sourceDescription = useCallback((id: DiagnosticLogSourceId) => (
      t(`helpImprove.sourceDescriptions.${id}`)
    ), [t]);

    const presetLabel = useCallback((preset: DiagnosticTimePreset) => (
      t(`helpImprove.time.${preset}`)
    ), [t]);

    const resolveRange = useCallback((): { fromMs: number; toMs: number } | null => {
      return resolveDiagnosticRange(timePreset, Date.now(), customFrom, customTo);
    }, [customFrom, customTo, timePreset]);

    const selectedRange = useMemo(
      () => resolveDiagnosticRange(timePreset, Date.now(), customFrom, customTo),
      [customFrom, customTo, timePreset],
    );
    const rangeOverlapsAvailableLogs = useMemo(
      () => diagnosticRangeOverlapsSource(selectedRange, selectedSource),
      [selectedRange, selectedSource],
    );

    const handleUpload = useCallback(async () => {
      const range = resolveRange();
      if (!sourceId || !range) {
        setUploadState({ kind: 'error', message: t('helpImprove.status.invalidRange') });
        return;
      }
      setUploading(true);
      setUploadState(null);
      try {
        const receipt = await api.uploadDiagnosticLogs({
          sourceId,
          fromMs: range.fromMs,
          toMs: range.toMs,
          ...(feedback.trim() ? { feedback: feedback.trim() } : {}),
        });
        setUploadState({ kind: 'success', receipt });
        const trimmedFeedback = feedback.trim();
        setHistory((current) => [
          { ...receipt, ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}) },
          ...current.filter((entry) => entry.uploadId !== receipt.uploadId),
        ]);
      } catch (error) {
        logger.error('Diagnostic upload failed', error);
        const translated = error instanceof ApiError && error.userMessageKey
          ? t(error.userMessageKey, error.userMessageParams)
          : error instanceof ApiError
            ? error.userMessage
            : t('helpImprove.status.networkFailed');
        const context = error instanceof ApiError ? error.context : undefined;
        setUploadState({
          kind: 'error',
          message: translated,
          ...(error instanceof ApiError ? {
            details: {
              code: error.code,
              errorId: contextString(context, 'errorId'),
              stage: contextString(context, 'stage'),
              httpStatus: error.httpStatus,
              upstreamStatus: contextNumber(context, 'upstreamStatus'),
              localErrorCode: contextString(context, 'localErrorCode'),
              localErrno: contextNumber(context, 'localErrno'),
              localErrorOperation: contextString(context, 'localErrorOperation'),
              clientRequestUrl: contextString(context, 'clientRequestUrl'),
              localRequestUrl: contextString(context, 'localRequestUrl'),
              downstreamRequestUrl: contextString(context, 'downstreamRequestUrl'),
              technicalMessage: contextString(context, 'technicalMessage') ?? error.message,
            },
          } : {}),
        });
      } finally {
        setUploading(false);
      }
    }, [feedback, resolveRange, sourceId, t]);

    const coverageText = selectedSource?.availableFromMs != null && selectedSource.availableToMs != null
      ? t('helpImprove.coverageValue', {
          from: new Date(selectedSource.availableFromMs).toLocaleString(),
          to: new Date(selectedSource.availableToMs).toLocaleString(),
          files: selectedSource.fileCount,
          size: formatBytes(selectedSource.totalBytes),
        })
      : t('helpImprove.coverageUnknown');

    const selectionText = selectedRange && sourceId
      ? timePreset === 'custom'
        ? t('helpImprove.selectionSummary', {
            source: sourceLabel(sourceId),
            from: formatRangeBoundary(selectedRange.fromMs),
            to: formatRangeBoundary(selectedRange.toMs),
          })
        : t('helpImprove.selectionPresetSummary', {
            source: sourceLabel(sourceId),
            range: presetLabel(timePreset),
          })
      : t('helpImprove.selectionUnavailable');

    return (
      <SettingsPage title={t('helpImprove.title')} description={t('helpImprove.description')}>
        <SettingsSection
          title={(
            <span className="flex items-center gap-2">
              <FontAwesomeIcon icon={faChartSimple} className="text-accent" />
              {t('helpImprove.telemetryTitle')}
            </span>
          )}
          description={t('helpImprove.telemetryDescription')}
        >
          <SettingsRow
            label={observabilityEnabled
              ? t('common:system.anonymousTelemetryEnabled')
              : t('common:system.anonymousTelemetryDisabled')}
            control={(
              <Switch
                size="sm"
                isSelected={observabilityEnabled}
                onChange={setObservabilityEnabled}
                isDisabled={!observabilityStatus}
                aria-label={t('helpImprove.telemetryTitle')}
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            )}
          />
          {(observabilityStatus?.noticeRequired || observabilityError) && (
            <SettingsBlock>
              <div className="flex flex-col gap-2">
                {observabilityStatus?.noticeRequired && (
                  <Alert status="warning">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{t('common:system.anonymousTelemetryConsent')}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}
                {observabilityError && (
                  <Alert status="danger">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{t('common:system.loadFailed')}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}
              </div>
            </SettingsBlock>
          )}
          <SettingsBlock>
            <div className="grid gap-3 lg:grid-cols-2">
              <div>
                <p className="text-sm font-medium text-foreground">{t('common:system.anonymousTelemetryCollectedTitle')}</p>
                <p className="mt-0.5 text-xs leading-5 text-muted">{t('common:system.anonymousTelemetryCollected')}</p>
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">{t('common:system.anonymousTelemetryNeverCollectedTitle')}</p>
                <p className="mt-0.5 text-xs leading-5 text-muted">{t('common:system.anonymousTelemetryNeverCollected')}</p>
              </div>
            </div>
            {observabilityStatus && !observabilityStatus.endpointConfigured && (
              <p className="mt-3 text-xs leading-5 text-muted">{t('common:system.anonymousTelemetryUnavailable')}</p>
            )}
          </SettingsBlock>
        </SettingsSection>

        <SettingsSection
          title={(
            <span className="flex items-center gap-2">
              <FontAwesomeIcon icon={faCloudArrowUp} className="text-accent" />
              {t('helpImprove.uploadTitle')}
            </span>
          )}
          description={t('helpImprove.uploadDescription')}
        >
          <SettingsBlock>
            <div className="flex flex-col gap-2">
              <Alert status="warning">
                <Alert.Indicator>
                  <FontAwesomeIcon icon={faShieldHalved} />
                </Alert.Indicator>
                <Alert.Content>
                  <Alert.Description>{t('helpImprove.privacyNotice')}</Alert.Description>
                </Alert.Content>
              </Alert>

              {sourcesError && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{t('helpImprove.status.sourcesUnavailable')}</Alert.Description>
                  </Alert.Content>
                  <Button
                    size="sm"
                    variant="danger-soft"
                    className="shrink-0"
                    onPress={() => void retrySources()}
                  >
                    <FontAwesomeIcon icon={faArrowRotateRight} />
                    {t('helpImprove.retry')}
                  </Button>
                </Alert>
              )}
              {!sourcesLoading && !sourcesError && sources.length === 0 && (
                <Alert status="warning">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{t('helpImprove.status.noSources')}</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
            </div>
          </SettingsBlock>

          <SettingsBlock>
            <div className="flex flex-col gap-3">
              <div className="grid gap-3 md:grid-cols-2">
                <Select
                  fullWidth
                  value={sourceId}
                  onChange={(key) => {
                    setSourceId(typeof key === 'string' ? key as DiagnosticLogSourceId : null);
                    setUploadState(null);
                  }}
                  isDisabled={sourcesLoading || sources.length === 0 || uploading}
                >
                  <Label>{t('helpImprove.logSource')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    {sourcesLoading ? <Spinner size="sm" /> : <Select.Indicator />}
                  </Select.Trigger>
                  {sourceId && <Description>{sourceDescription(sourceId)}</Description>}
                  <Select.Popover>
                    <ListBox>
                      {sources.map((source) => (
                        <ListBox.Item key={source.id} id={source.id} textValue={sourceLabel(source.id)}>
                          <div className="flex flex-col">
                            <Label>{sourceLabel(source.id)}</Label>
                            <Description>{source.fileName}</Description>
                          </div>
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>

                <Select
                  fullWidth
                  value={timePreset}
                  onChange={(key) => {
                    if (typeof key === 'string') setTimePreset(key as DiagnosticTimePreset);
                    setUploadState(null);
                  }}
                  isDisabled={uploading}
                >
                  <Label>{t('helpImprove.timeRange')}</Label>
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {(['15m', '1h', '6h', '24h', 'custom'] as DiagnosticTimePreset[]).map((preset) => (
                        <ListBox.Item key={preset} id={preset} textValue={presetLabel(preset)}>
                          {presetLabel(preset)}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              </div>

              {timePreset === 'custom' && (
                <div className="grid gap-3 md:grid-cols-2">
                  <TextField
                    fullWidth
                    type="datetime-local"
                    value={customFrom}
                    onChange={(value) => { setCustomFrom(value); setUploadState(null); }}
                    isDisabled={uploading}
                    isInvalid={!selectedRange}
                  >
                    <Label>{t('helpImprove.customFrom')}</Label>
                    <Input />
                  </TextField>
                  <TextField
                    fullWidth
                    type="datetime-local"
                    value={customTo}
                    onChange={(value) => { setCustomTo(value); setUploadState(null); }}
                    isDisabled={uploading}
                    isInvalid={!selectedRange}
                  >
                    <Label>{t('helpImprove.customTo')}</Label>
                    <Input />
                  </TextField>
                </div>
              )}

              {timePreset === 'custom' && !selectedRange && (
                <p className="text-xs text-danger">{t('helpImprove.status.invalidRange')}</p>
              )}
            </div>
          </SettingsBlock>

          <SettingsBlock>
            <p className="text-sm font-medium text-foreground">{t('helpImprove.selectionTitle')}</p>
            <p className="mt-0.5 text-sm text-foreground">{selectionText}</p>
            <p className="mt-2 text-xs leading-5 text-muted">
              <span className="font-medium text-muted">{t('helpImprove.coverageTitle')}: </span>
              {coverageText}
            </p>
            {selectedRange && !rangeOverlapsAvailableLogs && (
              <p className="mt-2 text-xs leading-5 text-warning-soft-foreground dark:text-warning">
                {t('helpImprove.selectionOutsideCoverage')}
              </p>
            )}
          </SettingsBlock>

          <SettingsBlock>
            <div className="flex flex-col gap-3">
              <TextField
                fullWidth
                value={feedback}
                onChange={(value) => { setFeedback(value); setUploadState(null); }}
                maxLength={2000}
                isDisabled={uploading}
              >
                <Label>{t('helpImprove.feedbackLabel')}</Label>
                <TextArea rows={3} placeholder={t('helpImprove.feedbackPlaceholder')} />
                <Description>{t('helpImprove.feedbackCount', { count: feedback.length })}</Description>
              </TextField>

              {uploadState?.kind === 'error' && (
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content className="min-w-0">
                    <Alert.Description>{uploadState.message}</Alert.Description>
                    {uploadState.details && (
                      <div className="mt-3 border-t border-danger/60 pt-3 text-xs leading-5 dark:border-danger/50">
                        <p className="font-semibold">{t('helpImprove.status.errorDetailsTitle')}</p>
                        <dl className="mt-1 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
                          {uploadState.details.errorId && <><dt>{t('helpImprove.status.errorId')}</dt><dd className="font-mono break-all">{uploadState.details.errorId}</dd></>}
                          {uploadState.details.code && <><dt>{t('helpImprove.status.errorCode')}</dt><dd className="font-mono break-all">{uploadState.details.code}</dd></>}
                          {uploadState.details.stage && <><dt>{t('helpImprove.status.errorStage')}</dt><dd className="font-mono break-all">{uploadState.details.stage}</dd></>}
                          {uploadState.details.httpStatus !== undefined && <><dt>{t('helpImprove.status.httpStatus')}</dt><dd className="font-mono">{uploadState.details.httpStatus}</dd></>}
                          {uploadState.details.upstreamStatus !== undefined && <><dt>{t('helpImprove.status.upstreamStatus')}</dt><dd className="font-mono">{uploadState.details.upstreamStatus}</dd></>}
                          {uploadState.details.localErrorCode && <><dt>{t('helpImprove.status.localErrorCode')}</dt><dd className="font-mono break-all">{uploadState.details.localErrorCode}</dd></>}
                          {uploadState.details.localErrno !== undefined && <><dt>{t('helpImprove.status.localErrno')}</dt><dd className="font-mono">{uploadState.details.localErrno}</dd></>}
                          {uploadState.details.localErrorOperation && <><dt>{t('helpImprove.status.localErrorOperation')}</dt><dd className="font-mono break-all">{uploadState.details.localErrorOperation}</dd></>}
                          {uploadState.details.clientRequestUrl && <><dt>{t('helpImprove.status.clientRequestUrl')}</dt><dd className="font-mono break-all">{uploadState.details.clientRequestUrl}</dd></>}
                          {uploadState.details.localRequestUrl && <><dt>{t('helpImprove.status.localRequestUrl')}</dt><dd className="font-mono break-all">{uploadState.details.localRequestUrl}</dd></>}
                          {uploadState.details.downstreamRequestUrl && <><dt>{t('helpImprove.status.downstreamRequestUrl')}</dt><dd className="font-mono break-all">{uploadState.details.downstreamRequestUrl}</dd></>}
                          {uploadState.details.technicalMessage && <><dt>{t('helpImprove.status.technicalMessage')}</dt><dd className="font-mono break-words">{uploadState.details.technicalMessage}</dd></>}
                        </dl>
                      </div>
                    )}
                  </Alert.Content>
                </Alert>
              )}
              {uploadState?.kind === 'success' && (
                <>
                  <Alert status="success">
                    <Alert.Indicator>
                      <FontAwesomeIcon icon={faCheckCircle} />
                    </Alert.Indicator>
                    <Alert.Content className="min-w-0 gap-1">
                      <Alert.Title>{t('helpImprove.status.success')}</Alert.Title>
                      <p className="mt-1 text-xs text-muted">{t('helpImprove.status.receiptLabel')}</p>
                      <ReceiptIdField uploadId={uploadState.receipt.uploadId} />
                      <p className="text-xs text-muted">
                        {t('helpImprove.status.receipt', {
                          lines: uploadState.receipt.lineCount,
                          until: new Date(uploadState.receipt.retainedUntil).toLocaleString(),
                        })}
                      </p>
                    </Alert.Content>
                  </Alert>
                  <Alert status="warning">
                    <Alert.Indicator>
                      <FontAwesomeIcon icon={faShieldHalved} />
                    </Alert.Indicator>
                    <Alert.Content>
                      <Alert.Title>{t('helpImprove.status.anonymousTitle')}</Alert.Title>
                      <Alert.Description>{t('helpImprove.status.anonymousNotice')}</Alert.Description>
                    </Alert.Content>
                    <Button
                      size="sm"
                      variant="tertiary"
                      className="shrink-0 text-warning"
                      onPress={() => openExternal(ISSUES_URL)}
                    >
                      {t('helpImprove.status.reportIssue')}
                      <FontAwesomeIcon icon={faArrowUpRightFromSquare} />
                    </Button>
                  </Alert>
                </>
              )}

              <div className="flex justify-end">
                <Button
                  variant="primary"
                  isPending={uploading}
                  isDisabled={!canSubmitDiagnosticUpload({
                    sourceId,
                    sourcesLoading,
                    uploading,
                    sourceCount: sources.length,
                    rangeIsValid: selectedRange !== null,
                    rangeOverlapsAvailableLogs,
                  })}
                  onPress={() => void handleUpload()}
                >
                  {uploading ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faCloudArrowUp} />}
                  {uploading ? t('helpImprove.uploading') : t('helpImprove.uploadButton')}
                </Button>
              </div>
            </div>
          </SettingsBlock>
        </SettingsSection>

        <SettingsSection
          title={(
            <span className="flex items-center gap-2">
              <FontAwesomeIcon icon={faClockRotateLeft} className="text-accent" />
              {t('helpImprove.history.title')}
            </span>
          )}
          description={t('helpImprove.history.description')}
        >
          <SettingsBlock>
            <DiagnosticUploadHistoryList
              uploads={history}
              loading={historyLoading}
              failed={historyError}
              onRetry={() => void loadHistory()}
              sourceLabel={(entry) => sourceLabel(entry.sourceId)}
            />
          </SettingsBlock>
        </SettingsSection>
      </SettingsPage>
    );
  },
);

HelpImproveSettings.displayName = 'HelpImproveSettings';
