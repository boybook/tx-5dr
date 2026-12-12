import React, { useState } from 'react';
import { Alert, Button, Card, Checkbox, Separator, Spinner } from '@heroui/react';
import { AnimatePresence, motion } from 'framer-motion';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCheck, faShieldHalved, faTowerBroadcast } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { DesktopRemoteStationView, DesktopStationConnectState } from '@tx5dr/contracts';
import { CertificateDetails } from './CertificateDetails';
import { describeConnectError, displayHost } from './stationText';

const ease = [0.16, 1, 0.3, 1] as const;

const STEPS = [
  { phase: 'probing', labelKey: 'connect.stepProbe' },
  { phase: 'gateway', labelKey: 'connect.stepGateway' },
  { phase: 'loading', labelKey: 'connect.stepLoad' },
] as const;

function activeStepIndex(phase: DesktopStationConnectState['phase'] | undefined): number {
  if (!phase || phase === 'probing') return 0;
  if (phase === 'gateway') return 1;
  if (phase === 'loading') return 2;
  return STEPS.length;
}

const ConnectSteps: React.FC<{ phase: DesktopStationConnectState['phase'] | undefined }> = ({ phase }) => {
  const { t } = useTranslation('stations');
  const current = activeStepIndex(phase);
  return (
    <ol className="flex flex-col gap-3" aria-live="polite">
      {STEPS.map((step, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={step.phase} className="flex items-center gap-3">
            <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
              <AnimatePresence mode="wait" initial={false}>
                {done ? (
                  <motion.span
                    key="done"
                    initial={{ scale: 0.4, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.4, opacity: 0 }}
                    transition={{ type: 'spring', stiffness: 520, damping: 30 }}
                    className="flex h-6 w-6 items-center justify-center rounded-full bg-success text-success-foreground"
                  >
                    <FontAwesomeIcon icon={faCheck} className="text-[11px]" />
                  </motion.span>
                ) : active ? (
                  <motion.span key="active" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                    <Spinner size="sm" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="pending"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="h-2 w-2 rounded-full bg-default-hover"
                  />
                )}
              </AnimatePresence>
            </span>
            <span className={`text-sm transition-colors duration-200 ${active ? 'font-medium text-foreground' : done ? 'text-muted' : 'text-muted/75'}`}>
              {t(step.labelKey)}
            </span>
          </li>
        );
      })}
    </ol>
  );
};

export interface StationConnectFlowProps {
  station: DesktopRemoteStationView;
  connection: DesktopStationConnectState | null;
  onRetry: () => void;
  onTrust: (fingerprint256: string) => void;
  onOpenEmbedded: () => void;
  onManage: () => void;
  busy?: boolean;
}

/** Connection progress, certificate decisions and failures for one remote station. */
export const StationConnectFlow: React.FC<StationConnectFlowProps> = ({
  station,
  connection,
  onRetry,
  onTrust,
  onOpenEmbedded,
  onManage,
  busy = false,
}) => {
  const { t } = useTranslation('stations');
  const [confirmedChange, setConfirmedChange] = useState(false);
  const phase = connection?.phase;
  const view = phase === 'needs-trust' ? 'trust' : phase === 'failed' ? 'failed' : 'progress';
  const changed = connection?.error?.kind === 'certificate-changed' ? connection.changed ?? null : null;
  const certificateIssue = view === 'trust' || changed !== null;

  const secondaryActions = (
    <>
      <Button variant="tertiary" onPress={onOpenEmbedded} isDisabled={busy}>{t('actions.openEmbedded')}</Button>
      <Button variant="ghost" onPress={onManage} isDisabled={busy}>{t('actions.manage')}</Button>
    </>
  );

  return (
    <Card className="w-full max-w-[480px] gap-0 p-0">
      <Card.Header className="flex flex-row items-center gap-3 px-6 pb-3 pt-5">
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl transition-colors duration-200 ${certificateIssue ? 'bg-warning/15 text-warning' : view === 'failed' ? 'bg-danger/10 text-danger' : 'bg-accent/10 text-accent'}`}>
          <FontAwesomeIcon icon={certificateIssue ? faShieldHalved : faTowerBroadcast} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-foreground">{station.label}</p>
          <p className="truncate font-mono text-xs text-muted">{displayHost(station.url)}</p>
        </div>
      </Card.Header>
      <Separator />
      <Card.Content className="px-6 py-5">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={view}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22, ease }}
            className="flex flex-col gap-5"
          >
            {view === 'progress' && (
              <>
                <p className="text-sm text-muted">{t('connect.title')}</p>
                <ConnectSteps phase={phase} />
                {connection?.notice === 'portReassigned' && (
                  <Alert status="warning">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{t('connect.portReassigned')}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}
              </>
            )}

            {view === 'trust' && connection?.certificate && (
              <>
                <Alert status="warning">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>{t('cert.untrustedTitle')}</Alert.Title>
                    <Alert.Description>{t('cert.untrustedBody')}</Alert.Description>
                  </Alert.Content>
                </Alert>
                <CertificateDetails fingerprint256={connection.certificate.fingerprint256} certificate={connection.certificate} />
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    isPending={busy}
                    onPress={() => onTrust(connection.certificate!.fingerprint256)}
                  >
                    {busy && <Spinner size="sm" color="current" />}
                    {t('actions.trustAndConnect')}
                  </Button>
                  {secondaryActions}
                </div>
              </>
            )}

            {view === 'failed' && (
              <>
                <Alert status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>{changed ? t('cert.changedTitle') : t('connect.failedTitle')}</Alert.Title>
                    <Alert.Description>{describeConnectError(t, connection?.error)}</Alert.Description>
                  </Alert.Content>
                </Alert>
                {changed && (
                  <>
                    <CertificateDetails
                      fingerprint256={changed.actual ?? ''}
                      previousFingerprint256={changed.expected}
                    />
                    <Checkbox
                      isSelected={confirmedChange}
                      onChange={setConfirmedChange}
                      isDisabled={!changed.actual}
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        <span className="text-sm">{t('cert.changedConfirm')}</span>
                      </Checkbox.Content>
                    </Checkbox>
                  </>
                )}
                <div className="flex flex-wrap gap-2">
                  {changed && (
                    <Button
                      variant="danger"
                      isDisabled={!confirmedChange || !changed.actual}
                      isPending={busy}
                      onPress={() => changed.actual && onTrust(changed.actual)}
                    >
                      {busy && <Spinner size="sm" color="current" />}
                      {t('actions.trustNewAndConnect')}
                    </Button>
                  )}
                  <Button variant={changed ? 'tertiary' : 'primary'} onPress={onRetry} isPending={busy && !changed}>
                    {busy && !changed && <Spinner size="sm" color="current" />}
                    {t('actions.retry')}
                  </Button>
                  {secondaryActions}
                </div>
              </>
            )}
          </motion.div>
        </AnimatePresence>
      </Card.Content>
    </Card>
  );
};
