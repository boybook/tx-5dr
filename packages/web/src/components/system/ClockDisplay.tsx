import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, InputGroup, Label, Popover, Spinner, Switch, TextField, Tooltip } from '@heroui/react';
import type { ClockStatusDetail, ClockStatusSummary } from '@tx5dr/contracts';
import { UserRole } from '@tx5dr/contracts';
import { ApiError, api } from '@tx5dr/core';
import { useTranslation } from 'react-i18next';
import { useConnection, useClockStatus } from '../../store/radioStore';
import { useHasMinRole } from '../../store/authStore';
import { getApiBaseUrl } from '../../utils/config';

const formatUTCTime = (date: Date) => date.toISOString().slice(11, 19);

function formatOffset(ms: number): string {
  return `${ms > 0 ? '+' : ''}${ms.toFixed(1)}`;
}

function getIndicatorDotColor(status: ClockStatusSummary | null): string {
  switch (status?.indicatorState) {
    case 'ok':
      return 'bg-success';
    case 'warn':
    case 'stale':
      return 'bg-warning';
    case 'alert':
      return 'bg-danger';
    default:
      return 'bg-default-hover';
  }
}

function getIndicatorTooltip(
  t: (key: string, options?: Record<string, unknown>) => string,
  status: ClockStatusSummary | null,
): string {
  if (!status) {
    return t('clock.never');
  }

  const parts: string[] = [];
  switch (status.indicatorState) {
    case 'ok':
      parts.push(t('clock.synced'));
      break;
    case 'warn':
      parts.push(t('clock.warn'));
      break;
    case 'alert':
      parts.push(t('clock.alert'));
      break;
    case 'stale':
      parts.push(t('clock.stale'));
      break;
    case 'failed':
      parts.push(t('clock.failed'));
      break;
    case 'never':
    default:
      parts.push(t('clock.never'));
      break;
  }

  if (status.appliedOffsetMs !== 0) {
    parts.push(`${t('clock.appliedOffset')}: ${formatOffset(status.appliedOffsetMs)}ms`);
  }

  return parts.join(' | ');
}

type FeedbackState = { type: 'success' | 'error'; message: string } | null;

function getFeedbackMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.userMessage;
  }
  return error instanceof Error ? error.message : fallback;
}

export const ClockDisplay: React.FC = () => {
  const { t } = useTranslation('common');
  const summary = useClockStatus();
  const { state: connectionState } = useConnection();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const [currentTime, setCurrentTime] = useState(() => formatUTCTime(new Date()));
  const [isOpen, setIsOpen] = useState(false);
  const [detail, setDetail] = useState<ClockStatusDetail | null>(null);
  const [manualOffset, setManualOffset] = useState('0');
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isMeasuring, setIsMeasuring] = useState(false);
  const [isUpdatingAutoApply, setIsUpdatingAutoApply] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const appliedOffset = summary?.appliedOffsetMs ?? 0;

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(formatUTCTime(new Date(Date.now() + appliedOffset)));
    }, 200);
    return () => clearInterval(timer);
  }, [appliedOffset]);

  useEffect(() => {
    return () => {
      clearTimeout(feedbackTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setFeedback(null);
      setDetail(null);
      return;
    }

    setManualOffset(appliedOffset.toString());
  }, [appliedOffset, isOpen]);

  const showFeedback = useCallback((type: 'success' | 'error', message: string) => {
    setFeedback({ type, message });
    clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setFeedback(null), 3000);
  }, []);

  const loadDetail = useCallback(async () => {
    setIsLoadingDetail(true);
    try {
      const nextDetail = await api.getClockStatus(getApiBaseUrl());
      setDetail(nextDetail);
      setManualOffset(nextDetail.appliedOffsetMs.toString());
    } catch (error) {
      showFeedback('error', getFeedbackMessage(error, t('clock.loadFailed')));
    } finally {
      setIsLoadingDetail(false);
    }
  }, [showFeedback, t]);

  useEffect(() => {
    if (!isAdmin || !isOpen || !connectionState.isConnected) {
      return;
    }

    void loadDetail();
  }, [connectionState.isConnected, isAdmin, isOpen, loadDetail]);

  const submitOffset = useCallback(async (offsetMs: number) => {
    setIsSaving(true);
    try {
      const nextDetail = await api.setClockOffset({ offsetMs }, getApiBaseUrl());
      setDetail(nextDetail);
      setManualOffset(nextDetail.appliedOffsetMs.toString());
      showFeedback('success', t('clock.applySuccess', { offset: formatOffset(nextDetail.appliedOffsetMs) }));
    } catch (error) {
      showFeedback('error', getFeedbackMessage(error, t('clock.saveFailed')));
    } finally {
      setIsSaving(false);
    }
  }, [showFeedback, t]);

  const handleSetManual = useCallback(async () => {
    const value = parseFloat(manualOffset);
    if (!Number.isFinite(value)) {
      showFeedback('error', t('clock.invalidOffset'));
      return;
    }
    await submitOffset(value);
  }, [manualOffset, showFeedback, submitOffset, t]);

  const handleMeasure = useCallback(async () => {
    setIsMeasuring(true);
    try {
      const nextDetail = await api.measureClockOffset(getApiBaseUrl());
      setDetail(nextDetail);
    } catch (error) {
      showFeedback('error', getFeedbackMessage(error, t('clock.measureFailed')));
    } finally {
      setIsMeasuring(false);
    }
  }, [showFeedback, t]);

  const handleApplyMeasured = useCallback(async () => {
    if (!detail || (detail.syncState !== 'synced' && detail.syncState !== 'stale')) {
      return;
    }
    await submitOffset(detail.measuredOffsetMs);
  }, [detail, submitOffset]);

  const handleAutoApplyChange = useCallback(async (enabled: boolean) => {
    const previousDetail = detail;
    if (previousDetail) {
      setDetail({ ...previousDetail, autoApplyOffset: enabled });
    }

    setIsUpdatingAutoApply(true);
    try {
      const nextDetail = await api.setClockAutoApply({ enabled }, getApiBaseUrl());
      setDetail(nextDetail);
      setManualOffset(nextDetail.appliedOffsetMs.toString());
      showFeedback('success', enabled ? t('clock.autoApplyEnabled') : t('clock.autoApplyDisabled'));
    } catch (error) {
      if (previousDetail) {
        setDetail(previousDetail);
      }
      showFeedback('error', getFeedbackMessage(error, t('clock.autoApplySaveFailed')));
    } finally {
      setIsUpdatingAutoApply(false);
    }
  }, [detail, showFeedback, t]);

  const tooltipContent = useMemo(() => getIndicatorTooltip(t, summary), [summary, t]);
  const syncDotColor = useMemo(() => getIndicatorDotColor(summary), [summary]);

  if (!isAdmin) {
    return (
      <div className="flex h-7 items-center bg-surface dark:bg-surface-secondary rounded-md px-2 md:px-3 cursor-default whitespace-nowrap">
        <div className="text-xs font-mono text-muted whitespace-nowrap">
          <span className="hidden md:inline">UTC </span>{currentTime}
        </div>
      </div>
    );
  }

  const clockElement = (
    <div className="bg-surface dark:bg-surface-secondary rounded-md h-7 px-2 md:px-3 flex items-center gap-1 md:gap-1.5 cursor-pointer whitespace-nowrap">
      <div className="text-xs font-mono text-muted whitespace-nowrap">
        <span className="hidden md:inline">UTC </span>{currentTime}
      </div>
      <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${syncDotColor}`} />
    </div>
  );

  const measuredOffsetLabel = detail && (detail.syncState === 'synced' || detail.syncState === 'stale')
    ? `${formatOffset(detail.measuredOffsetMs)}ms`
    : t('clock.never');
  const lastSyncLabel = detail?.lastSyncTime
    ? new Date(detail.lastSyncTime).toLocaleString()
    : null;
  const autoApplyEnabled = detail?.autoApplyOffset ?? false;

  return (
    <Popover isOpen={isOpen} onOpenChange={setIsOpen}>
      {/*
        The tooltip sits on a wrapper around the popover trigger instead of sharing
        one element with it, and is off while the popover is open.
      */}
      <Tooltip delay={300} isDisabled={isOpen}>
        {/* Flex, not the default block and inline-block: a line box would push the card down. */}
        <Tooltip.Trigger role="presentation" tabIndex={-1} className="flex">
          <Popover.Trigger tabIndex={0} className="flex">{clockElement}</Popover.Trigger>
        </Tooltip.Trigger>
        <Tooltip.Content placement="bottom">{tooltipContent}</Tooltip.Content>
      </Tooltip>
      <Popover.Content placement="bottom end" className="w-80">
        <Popover.Dialog aria-label={t('clock.title')} className="p-3">
          <div className="flex flex-col gap-3">
            <div className="text-sm font-medium">{t('clock.title')}</div>

            {feedback && (
              <div className={`text-xs px-2 py-1.5 rounded-md ${
                feedback.type === 'success'
                  ? 'bg-success-soft text-success-soft-foreground dark:bg-success-soft/10 dark:text-success'
                  : 'bg-danger-soft text-danger-soft-foreground dark:bg-danger-soft/10 dark:text-danger'
              }`}>
                {feedback.message}
              </div>
            )}

            <div className="flex flex-col gap-1 text-xs text-muted">
              {!connectionState.isConnected && (
                <div className="text-warning-soft-foreground dark:text-warning">{t('clock.unavailable')}</div>
              )}
              <div className="flex justify-between gap-2">
                <span>{t('clock.measuredOffset')}</span>
                <span className="font-mono">{measuredOffsetLabel}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>{t('clock.appliedOffset')}</span>
                <span className="font-mono">{formatOffset(appliedOffset)}ms</span>
              </div>
              {lastSyncLabel && (
                <div className="flex justify-between gap-2">
                  <span>{t('clock.lastSync')}</span>
                  <span className="text-right">{lastSyncLabel}</span>
                </div>
              )}
              {detail?.errorMessage && (
                <div className="text-danger">{t('clock.error', { message: detail.errorMessage })}</div>
              )}
            </div>

            <div className="rounded-lg border border-separator px-3 py-2">
              <Switch
                isSelected={autoApplyEnabled}
                onChange={handleAutoApplyChange}
                isDisabled={isLoadingDetail || isSaving || isMeasuring || isUpdatingAutoApply || !connectionState.isConnected}
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  <Label className="text-xs font-medium">{t('clock.autoApplyNtp')}</Label>
                </Switch.Content>
              </Switch>
            </div>

            <div className="flex gap-1.5">
              <Button
                size="sm"
                variant="tertiary"
                onPress={handleMeasure}
                isPending={isMeasuring}
                isDisabled={!connectionState.isConnected || isLoadingDetail || isSaving}
                className="flex-1"
              >
                {isMeasuring && <Spinner size="sm" color="current" />}
                {t('clock.measure')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onPress={handleApplyMeasured}
                isDisabled={
                  isLoadingDetail
                  || isSaving
                  || isMeasuring
                  || !detail
                  || (detail.syncState !== 'synced' && detail.syncState !== 'stale')
                }
                className="flex-1"
              >
                {t('clock.applyNtp')}
              </Button>
            </div>

            <div className="flex gap-1.5 items-end">
              <TextField
                type="number"
                className="min-w-0 flex-1"
                value={manualOffset}
                onChange={setManualOffset}
                isDisabled={isLoadingDetail || isSaving || isMeasuring || !connectionState.isConnected}
              >
                <Label className="text-xs">{t('clock.manualOffset')}</Label>
                <InputGroup>
                  <InputGroup.Input className="text-right font-mono" />
                  <InputGroup.Suffix>
                    <span className="text-xs text-muted/75">ms</span>
                  </InputGroup.Suffix>
                </InputGroup>
              </TextField>
              <Button
                size="sm"
                variant="tertiary"
                onPress={handleSetManual}
                isDisabled={isLoadingDetail || isSaving || isMeasuring || !connectionState.isConnected}
                className="shrink-0"
              >
                {t('clock.apply')}
              </Button>
            </div>

            {isLoadingDetail && (
              <div className="text-xs text-muted/75">{t('clock.loading')}</div>
            )}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
};
