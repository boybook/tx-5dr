import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChartLine } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import {
  OBSERVABILITY_NOTICE_VERSION,
  type ObservabilityStatus,
} from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { shouldRequestObservabilityConsent } from './observabilityConsent';

const logger = createLogger('ObservabilityConsentBanner');

interface ObservabilityConsentBannerProps {
  enabled: boolean;
}

type PendingChoice = 'accept' | 'decline' | null;

export function ObservabilityConsentBanner({ enabled }: ObservabilityConsentBannerProps) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<ObservabilityStatus | null>(null);
  const [pendingChoice, setPendingChoice] = useState<PendingChoice>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    api.getObservabilityStatus()
      .then((nextStatus) => {
        if (!cancelled) setStatus(nextStatus);
      })
      .catch((error) => {
        logger.error('Failed to load anonymous usage statistics consent status', error);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const saveChoice = useCallback(async (accepted: boolean) => {
    const choice: PendingChoice = accepted ? 'accept' : 'decline';
    setPendingChoice(choice);
    setSaveFailed(false);
    try {
      const nextStatus = await api.updateObservabilitySettings({
        enabled: accepted,
        noticeVersion: OBSERVABILITY_NOTICE_VERSION,
      });
      setStatus(nextStatus);
    } catch (error) {
      logger.error('Failed to save anonymous usage statistics consent', error);
      setSaveFailed(true);
    } finally {
      setPendingChoice(null);
    }
  }, []);

  if (!shouldRequestObservabilityConsent(enabled, status)) return null;

  const isSaving = pendingChoice !== null;

  return (
    <section
      aria-labelledby="observability-consent-title"
      className="app-bottom-banner app-safe-area-pb relative pl-[var(--page-inset-left)] pr-[var(--page-inset-right)] z-20 shrink-0 overflow-hidden border-t border-accent/80 bg-accent-soft dark:border-accent/20 dark:bg-accent-soft/10"
    >
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 py-3 sm:px-6 lg:flex-row lg:items-center lg:gap-6">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <FontAwesomeIcon
            icon={faChartLine}
            className="mt-1 shrink-0 text-base text-accent"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 id="observability-consent-title" className="text-sm font-semibold text-foreground sm:text-base">
                {t('system.anonymousTelemetryConsentTitle')}
              </h2>
              <p className="text-sm leading-5 text-foreground">
                {t('system.anonymousTelemetryBannerSummary')}
              </p>
            </div>
            <p className="mt-1 text-xs leading-5 text-muted">
              {t('system.anonymousTelemetryBannerPrivacy')}
            </p>
            {saveFailed && (
              <p role="alert" className="mt-1 text-sm leading-5 text-danger">
                {t('system.anonymousTelemetryConsentSaveFailed')}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-row justify-end gap-2 self-end lg:self-auto">
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => void saveChoice(false)}
            isDisabled={isSaving}
            isPending={pendingChoice === 'decline'}
          >
            {pendingChoice === 'decline' && <Spinner size="sm" color="current" />}
            {t('system.anonymousTelemetryDecline')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onPress={() => void saveChoice(true)}
            isDisabled={isSaving}
            isPending={pendingChoice === 'accept'}
          >
            {pendingChoice === 'accept' && <Spinner size="sm" color="current" />}
            {t('system.anonymousTelemetryAccept')}
          </Button>
        </div>
      </div>
    </section>
  );
}
