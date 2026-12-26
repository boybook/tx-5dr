import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Description,
  Input,
  Label,
  Modal,
  ProgressBar,
  Spinner,
  TextField,
} from '@heroui/react';
import type { LogbookBackupStatus, LogbookRestorePreflight } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';

import { canConfirmLogbookRestore } from './logbookRecoveryPolicy';
import { isLogbookRecoveryOperationBusy } from './logbookViewPolicy';
import { saveBlobFile } from '../../utils/fileDownload';

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatDate(timestamp?: number): string {
  if (!timestamp) return '-';
  return new Date(timestamp).toLocaleString();
}

interface LogbookRecoveryModalProps {
  isOpen: boolean;
  logBookId: string;
  status: LogbookBackupStatus | null;
  preflight: LogbookRestorePreflight | null;
  actionError?: string | null;
  localBusy?: boolean;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onCreateBackup: () => Promise<void>;
  onDownloadLatest: () => Promise<Blob>;
  onDownloadPreRestore: () => Promise<Blob>;
  onPrepareRestore: () => Promise<void>;
  onRestore: (preflightToken: string, expectedRevision: string) => Promise<void>;
  onRetryUnsaved: (attemptId: string) => Promise<void>;
  onDiscardUnsaved: (attemptId: string) => Promise<void>;
}

const LogbookRecoveryModal: React.FC<LogbookRecoveryModalProps> = ({
  isOpen,
  logBookId,
  status,
  preflight,
  actionError,
  localBusy = false,
  onClose,
  onRefresh,
  onCreateBackup,
  onDownloadLatest,
  onDownloadPreRestore,
  onPrepareRestore,
  onRestore,
  onRetryUnsaved,
  onDiscardUnsaved,
}) => {
  const { t } = useTranslation('logbook');
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const operationBusy = isLogbookRecoveryOperationBusy(status);
  const busy = localBusy || operationBusy || pendingAction !== null;
  const unsaved = status?.unsaved ?? [];
  const capabilities = status?.capabilities;
  const canRestore = canConfirmLogbookRestore(
    logBookId,
    confirmation,
    riskAccepted,
    Boolean(preflight),
  );

  useEffect(() => {
    if (!isOpen) {
      setRiskAccepted(false);
      setConfirmation('');
      setPendingAction(null);
    }
  }, [isOpen]);

  const progress = useMemo(() => {
    const total = status?.operation?.totalBytes;
    const processed = status?.operation?.processedBytes;
    if (!total || processed === undefined) return undefined;
    return Math.min(100, Math.max(0, (processed / total) * 100));
  }, [status?.operation?.processedBytes, status?.operation?.totalBytes]);

  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setPendingAction(key);
    try {
      await action();
    } catch {
      // The parent records a persistent, user-visible action error.
    } finally {
      setPendingAction(null);
    }
  };

  const download = async (kind: 'latest' | 'pre-restore'): Promise<void> => {
    await run(`download-${kind}`, async () => {
      const blob = kind === 'latest'
        ? await onDownloadLatest()
        : await onDownloadPreRestore();
      await saveBlobFile({
        blob,
        fileName: `${logBookId}-${kind === 'latest' ? 'backup' : 'pre-restore'}.adi`,
        filters: [{ name: 'ADIF', extensions: ['adi', 'adif'] }],
      });
    });
  };

  const discard = async (attemptId: string): Promise<void> => {
    if (!window.confirm(t('recovery.unsaved.discardConfirm'))) return;
    await run(`discard-${attemptId}`, () => onDiscardUnsaved(attemptId));
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
    >
      <Modal.Container placement="center" size="lg" scroll="inside" className="p-0 sm:p-4">
        <Modal.Dialog className="h-[100dvh] max-h-[100dvh] max-w-4xl rounded-none pt-[max(1.5rem,var(--page-inset-top))] pb-[max(1.5rem,var(--page-inset-bottom))] pl-[max(1.5rem,var(--page-inset-left))] pr-[max(1.5rem,var(--page-inset-right))] sm:h-auto sm:max-h-[90dvh] sm:rounded-2xl sm:p-6">
        {!busy && <Modal.CloseTrigger className="top-[calc(var(--page-inset-top)+1rem)] sm:top-4" />}
        <Modal.Header className="flex flex-col items-start gap-1 border-b border-border pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <Modal.Heading>{t('recovery.title')}</Modal.Heading>
            <Chip size="sm" variant="soft" color={status?.mainHealth.writable ? 'success' : 'danger'}>
              <Chip.Label>{status ? t(`health.state.${status.mainHealth.state}`) : t('recovery.loading')}</Chip.Label>
            </Chip>
          </div>
          <span className="font-mono text-xs font-normal text-muted">{logBookId}</span>
        </Modal.Header>

        <Modal.Body className="flex min-h-0 flex-col gap-4 py-4">
          {actionError && (
            <Alert status="danger">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>{t('recovery.actionFailed')}</Alert.Title>
                <Alert.Description>{actionError}</Alert.Description>
              </Alert.Content>
            </Alert>
          )}

          {status?.operation && (
            <div className="rounded-xl border border-accent/20 bg-accent/5 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold">{t(`recovery.operation.kind.${status.operation.kind}`)}</p>
                  <p className="text-xs text-muted">{t('recovery.operation.phase', { phase: status.operation.phase })}</p>
                </div>
                <Chip
                  size="sm"
                  color={status.operation.state === 'failed' ? 'danger' : status.operation.state === 'succeeded' ? 'success' : 'accent'}
                  variant="soft"
                >
                  <Chip.Label>{t(`recovery.operation.state.${status.operation.state}`)}</Chip.Label>
                </Chip>
              </div>
              {progress !== undefined && (
                <ProgressBar
                  className="mt-3"
                  aria-label={t('recovery.operation.progress')}
                  value={progress}
                  size="sm"
                >
                  <ProgressBar.Output />
                  <ProgressBar.Track>
                    <ProgressBar.Fill />
                  </ProgressBar.Track>
                </ProgressBar>
              )}
            </div>
          )}

          {unsaved.length > 0 && (
            <section className="rounded-xl border border-danger/30 bg-danger/5 p-4">
              <h3 className="font-semibold text-danger">{t('recovery.unsaved.title', { count: unsaved.length })}</h3>
              <p className="mt-1 text-sm text-muted">{t('recovery.unsaved.description')}</p>
              <div className="mt-3 space-y-2">
                {unsaved.map((attempt) => (
                  <div key={attempt.attemptId} className="flex flex-col gap-3 rounded-lg bg-surface p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="font-mono text-sm font-semibold">{attempt.callsign}</p>
                      <p className="text-xs text-muted">
                        {attempt.mode} · {formatDate(attempt.createdAt)}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        isPending={pendingAction === `retry-${attempt.attemptId}`}
                        isDisabled={busy || !status?.mainHealth.writable}
                        onPress={() => { void run(`retry-${attempt.attemptId}`, () => onRetryUnsaved(attempt.attemptId)); }}
                      >
                        {pendingAction === `retry-${attempt.attemptId}` && <Spinner size="sm" color="current" />}
                        {t('recovery.unsaved.retry')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        isPending={pendingAction === `discard-${attempt.attemptId}`}
                        isDisabled={busy}
                        onPress={() => { void discard(attempt.attemptId); }}
                      >
                        {pendingAction === `discard-${attempt.attemptId}` && <Spinner size="sm" color="current" />}
                        {t('recovery.unsaved.discard')}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-border p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold">{t('recovery.current.title')}</h3>
                  <p className="mt-1 text-xs text-muted">{t('recovery.revision', { revision: status?.revision ?? '-' })}</p>
                </div>
                {status?.dirty && <Chip size="sm" color="warning" variant="soft"><Chip.Label>{t('recovery.current.dirty')}</Chip.Label></Chip>}
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-muted">{t('recovery.current.pending')}</dt><dd className="font-medium">{status?.pendingMutations ?? '-'}</dd></div>
                <div><dt className="text-muted">{t('recovery.current.state')}</dt><dd className="font-medium">{status ? t(`health.state.${status.mainHealth.state}`) : '-'}</dd></div>
              </dl>
            </section>

            <section className="rounded-xl border border-border p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold">{t('recovery.backup.title')}</h3>
                  <p className="mt-1 text-xs text-muted">{t('recovery.backup.description')}</p>
                </div>
                <Chip size="sm" color={status?.latest ? 'success' : 'default'} variant="soft">
                  <Chip.Label>{status?.latest ? t('recovery.backup.available') : t('recovery.backup.missing')}</Chip.Label>
                </Chip>
              </div>
              {status?.latest && (
                <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  <div><dt className="text-muted">{t('recovery.backup.createdAt')}</dt><dd className="font-medium">{formatDate(status.latest.createdAt)}</dd></div>
                  <div><dt className="text-muted">{t('recovery.backup.size')}</dt><dd className="font-medium">{formatBytes(status.latest.size)}</dd></div>
                  <div><dt className="text-muted">{t('recovery.backup.records')}</dt><dd className="font-medium">{status.latest.recordCount ?? '-'}</dd></div>
                  <div><dt className="text-muted">{t('recovery.backup.opaque')}</dt><dd className="font-medium">{status.latest.opaqueRecordCount ?? '-'}</dd></div>
                </dl>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                {capabilities?.canCreate && (
                  <Button size="sm" variant="secondary" isDisabled={busy} isPending={pendingAction === 'create'} onPress={() => { void run('create', onCreateBackup); }}>
                    {pendingAction === 'create' && <Spinner size="sm" color="current" />}
                    {t('recovery.backup.create')}
                  </Button>
                )}
                {capabilities?.canDownload && (
                  <Button size="sm" variant="tertiary" isDisabled={busy} isPending={pendingAction === 'download-latest'} onPress={() => { void download('latest'); }}>
                    {pendingAction === 'download-latest' && <Spinner size="sm" color="current" />}
                    {t('recovery.backup.download')}
                  </Button>
                )}
                {capabilities?.canDownloadPreRestore && (
                  <Button size="sm" variant="tertiary" isDisabled={busy} isPending={pendingAction === 'download-pre-restore'} onPress={() => { void download('pre-restore'); }}>
                    {pendingAction === 'download-pre-restore' && <Spinner size="sm" color="current" />}
                    {t('recovery.preRestore.download')}
                  </Button>
                )}
              </div>
            </section>
          </div>

          {capabilities?.canRestore && (
            <section className="rounded-xl border border-warning/30 bg-warning/5 p-4">
              <h3 className="font-semibold text-warning-soft-foreground dark:text-warning">{t('recovery.restore.title')}</h3>
              <p className="mt-1 text-sm text-muted">{t('recovery.restore.description')}</p>

              {!preflight ? (
                <Button
                  className="mt-4 bg-warning-soft text-warning-soft-foreground"
                  variant="tertiary"
                  isDisabled={busy || !status}
                  isPending={pendingAction === 'prepare'}
                  onPress={() => { void run('prepare', onPrepareRestore); }}
                >
                  {pendingAction === 'prepare' && <Spinner size="sm" color="current" />}
                  {t('recovery.restore.compare')}
                </Button>
              ) : (
                <div className="mt-4 space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-lg bg-surface p-3">
                      <p className="text-xs font-medium text-muted">{t('recovery.restore.currentFile')}</p>
                      <p className="mt-1 text-sm">{t('recovery.restore.fileSummary', { records: preflight.main.recordCount, size: formatBytes(preflight.main.size) })}</p>
                    </div>
                    <div className="rounded-lg bg-surface p-3">
                      <p className="text-xs font-medium text-muted">{t('recovery.restore.backupFile')}</p>
                      <p className="mt-1 text-sm">{t('recovery.restore.fileSummary', { records: preflight.backup.recordCount, size: formatBytes(preflight.backup.size) })}</p>
                    </div>
                  </div>

                  <Alert status={preflight.highRisk ? 'danger' : 'warning'}>
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Title>{preflight.highRisk ? t('recovery.restore.highRisk') : t('recovery.restore.previewReady')}</Alert.Title>
                      <Alert.Description>
                        {t('recovery.restore.delta', {
                          delta: preflight.recordDelta,
                          loss: preflight.estimatedLoss,
                          expiresAt: formatDate(preflight.expiresAt),
                        })}
                      </Alert.Description>
                    </Alert.Content>
                  </Alert>

                  <Checkbox isSelected={riskAccepted} onChange={setRiskAccepted} isDisabled={busy}>
                    <Checkbox.Content>
                      <Checkbox.Control>
                        <Checkbox.Indicator />
                      </Checkbox.Control>
                      {t('recovery.restore.acceptRisk')}
                    </Checkbox.Content>
                  </Checkbox>
                  <TextField
                    fullWidth
                    value={confirmation}
                    onChange={setConfirmation}
                    isDisabled={busy}
                  >
                    <Label>{t('recovery.restore.confirmLabel')}</Label>
                    <Input autoComplete="off" />
                    <Description>{t('recovery.restore.confirmDescription', { id: logBookId })}</Description>
                  </TextField>
                  <Button
                    variant="danger"
                    isDisabled={busy || !canRestore}
                    isPending={pendingAction === 'restore'}
                    onPress={() => {
                      void run('restore', () => onRestore(preflight.preflightToken, preflight.revision));
                    }}
                  >
                    {pendingAction === 'restore' && <Spinner size="sm" color="current" />}
                    {t('recovery.restore.confirm')}
                  </Button>
                </div>
              )}
            </section>
          )}
        </Modal.Body>

        <Modal.Footer className="border-t border-border pt-4">
          <Button variant="ghost" isDisabled={busy} onPress={() => { void run('refresh', onRefresh); }}>
            {t('recovery.refresh')}
          </Button>
          <Button variant="tertiary" isDisabled={busy} onPress={onClose}>
            {t('common:button.close')}
          </Button>
        </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};

export default LogbookRecoveryModal;
