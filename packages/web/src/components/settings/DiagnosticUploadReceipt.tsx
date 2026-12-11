import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Chip, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowRotateRight, faCheck, faCopy } from '@fortawesome/free-solid-svg-icons';
import type { DiagnosticUploadHistoryEntry } from '@tx5dr/contracts';
import { copyText } from '../../utils/clipboard';

/** Full receipt ID with a copy button; the ID is what a maintainer needs to find the upload. */
export const ReceiptIdField: React.FC<{ uploadId: string; size?: 'sm' | 'md' }> = ({ uploadId, size = 'md' }) => {
  const { t } = useTranslation('settings');
  const [copied, setCopied] = useState<boolean | null>(null);

  useEffect(() => {
    if (copied === null) return undefined;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = useCallback(async () => {
    setCopied(await copyText(uploadId));
  }, [uploadId]);

  return (
    <div className="flex min-w-0 items-center gap-2">
      <code
        className={`min-w-0 select-all break-all rounded-sm bg-default-100 px-2 py-1 font-mono text-default-800 ${size === 'sm' ? 'text-xs' : 'text-sm'}`}
      >
        {uploadId}
      </code>
      <Button
        size="sm"
        variant="flat"
        color={copied ? 'success' : copied === false ? 'danger' : 'default'}
        isIconOnly={size === 'sm'}
        aria-label={t('helpImprove.receiptCopy')}
        startContent={size === 'sm' ? undefined : <FontAwesomeIcon icon={copied ? faCheck : faCopy} />}
        onPress={() => void handleCopy()}
      >
        {size === 'sm'
          ? <FontAwesomeIcon icon={copied ? faCheck : faCopy} />
          : copied
            ? t('helpImprove.receiptCopied')
            : copied === false
              ? t('helpImprove.receiptCopyFailed')
              : t('helpImprove.receiptCopy')}
      </Button>
    </div>
  );
};

interface DiagnosticUploadHistoryListProps {
  uploads: DiagnosticUploadHistoryEntry[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  sourceLabel: (entry: DiagnosticUploadHistoryEntry) => string;
}

export const DiagnosticUploadHistoryList: React.FC<DiagnosticUploadHistoryListProps> = ({
  uploads,
  loading,
  failed,
  onRetry,
  sourceLabel,
}) => {
  const { t } = useTranslation('settings');

  if (loading) {
    return <div className="flex justify-center py-2"><Spinner size="sm" /></div>;
  }
  if (failed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-danger">
        <span>{t('helpImprove.history.loadFailed')}</span>
        <Button size="sm" variant="flat" color="danger" startContent={<FontAwesomeIcon icon={faArrowRotateRight} />} onPress={onRetry}>
          {t('helpImprove.retry')}
        </Button>
      </div>
    );
  }
  if (uploads.length === 0) {
    return <p className="text-sm text-default-500">{t('helpImprove.history.empty')}</p>;
  }

  const now = Date.now();
  return (
    <ul className="flex flex-col divide-y divide-default-200 dark:divide-default-100">
      {uploads.map((entry) => {
        const expired = Date.parse(entry.retainedUntil) <= now;
        return (
          <li key={entry.uploadId} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="font-medium text-default-900">{new Date(entry.acceptedAt).toLocaleString()}</span>
              <span className="text-default-500">
                {t('helpImprove.history.summary', { source: sourceLabel(entry), lines: entry.lineCount })}
              </span>
              <Chip size="sm" variant="flat" color={expired ? 'default' : 'success'}>
                {expired
                  ? t('helpImprove.history.expired')
                  : t('helpImprove.history.retainedUntil', { until: new Date(entry.retainedUntil).toLocaleDateString() })}
              </Chip>
            </div>
            {entry.feedback && (
              <p className="line-clamp-2 whitespace-pre-line text-xs leading-5 text-default-600">{entry.feedback}</p>
            )}
            <ReceiptIdField uploadId={entry.uploadId} size="sm" />
          </li>
        );
      })}
    </ul>
  );
};
