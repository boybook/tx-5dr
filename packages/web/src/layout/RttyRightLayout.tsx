import { TxFaultPanel } from '../components/radio/control/TxFaultPanel';
import React, { useState, useCallback } from 'react';
import type { QSORecord } from '@tx5dr/contracts';
import { Button, Popover } from '@heroui/react';
import { useAuth } from '../store/authStore';
import { AuthLoginForm } from '../components/auth/AuthLoginForm';
import { RadioControl } from '../components/radio/control/RadioControl';
import { RttyQSOLogCard } from '../components/rtty/RttyQSOLogCard';
import { RttyRecentQSOList } from '../components/rtty/RttyRecentQSOList';
import { RttyRightTopTabs } from '../components/rtty/RttyRightTopTabs';
import { ThemeToggle } from '../components/common/ThemeToggle';
import { ClientNotificationButton } from '../components/common/ClientNotificationButton';
import { ServerHealthButton } from '../components/system/ServerHealthButton';
import { SettingsButton } from '../components/common/SettingsButton';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faKey, faLock, faRightFromBracket, faUser } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { OPEN_ACCOUNT_SECURITY_MODAL_EVENT } from '../components/app/GlobalModalHost';
import { useCurrentOperatorId, useOperators } from '../store/radioStore';

/**
 * RttyRightLayout
 *
 * Right panel layout for RTTY mode, mirroring the CW layout:
 * - Top toolbar (auth, theme, settings) — inside tabs
 * - RttyRightTopTabs containing RttyRecentQSOList + RttyQSOLogCard
 * - RadioControl fixed at the bottom
 */
export const RttyRightLayout: React.FC = () => {
  const { t } = useTranslation('common');
  const ROLE_LABELS: Record<string, string> = {
    viewer: t('common:role.viewer'),
    operator: t('common:role.operator'),
    admin: t('common:role.admin'),
  };
  const { state: authState, logout } = useAuth();
  const [loginPopoverOpen, setLoginPopoverOpen] = useState(false);
  const showAuthenticatedIdentity = Boolean(authState.role) && (Boolean(authState.jwt) || !authState.authEnabled);
  const showLoginEntry = authState.authEnabled && !authState.jwt && authState.isPublicViewer;

  // QSO log state management
  const [selectedQSO, setSelectedQSO] = useState<QSORecord | null>(null);
  const [lastUpdatedQSO, setLastUpdatedQSO] = useState<QSORecord | null>(null);
  const [lastDeletedId, setLastDeletedId] = useState<string | null>(null);

  const { currentOperatorId } = useCurrentOperatorId();
  const { operators } = useOperators();
  const activeOperatorId = currentOperatorId || operators[0]?.id || null;

  const handleOpenRadioSettings = () => {
    window.dispatchEvent(new Event('openProfileModal'));
  };

  const handleOpenAccountSecurity = useCallback(() => {
    window.dispatchEvent(new Event(OPEN_ACCOUNT_SECURITY_MODAL_EVENT));
  }, []);

  const handleEditComplete = useCallback((updated: QSORecord) => {
    setLastUpdatedQSO(updated);
    setSelectedQSO(null);
  }, []);

  const handleDeleteComplete = useCallback((deletedId: string) => {
    setLastDeletedId(deletedId);
    setSelectedQSO(null);
  }, []);

  return (
    <div className="h-full min-h-0 overflow-hidden flex flex-col">
      {/* Top area: QSO log + recent list */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <RttyRightTopTabs
          operatorId={activeOperatorId}
          toolbarRight={(
            <>
              <div className="flex items-center gap-1">
                {showAuthenticatedIdentity ? (
                    <Popover>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="bg-surface-secondary rounded-md px-3 h-6 text-xs text-muted leading-none"
                        >
                          <FontAwesomeIcon icon={faUser} className="text-muted/75 text-xs" />
                          {authState.role === 'admin' ? t('role.admin') : (authState.label || ROLE_LABELS[authState.role || ''] || t('auth.user'))}
                        </Button>
                      <Popover.Content placement="bottom end">
                        <Popover.Dialog
                          aria-label={authState.label || ROLE_LABELS[authState.role || ''] || t('auth.user')}
                          className="flex flex-col items-center p-3 gap-2"
                        >
                          <div className="text-sm font-medium">
                            {authState.label || ROLE_LABELS[authState.role || ''] || t('auth.user')}
                          </div>
                          <div className="text-xs text-muted">{t('auth.role')}: {ROLE_LABELS[authState.role || ''] || authState.role}</div>
                          {authState.authEnabled && authState.jwt && (
                            <>
                              <Button
                                size="sm"
                                variant="tertiary"
                                onPress={handleOpenAccountSecurity}
                              >
                                <FontAwesomeIcon icon={faLock} />
                                {t('auth:accountSecurity.trigger')}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger-soft"
                                onPress={logout}
                                className="mt-1"
                              >
                                <FontAwesomeIcon icon={faRightFromBracket} />
                                {t('auth.logout')}
                              </Button>
                            </>
                          )}
                        </Popover.Dialog>
                      </Popover.Content>
                    </Popover>
                  ) : showLoginEntry ? (
                    <Popover
                      isOpen={loginPopoverOpen}
                      onOpenChange={setLoginPopoverOpen}
                    >
                          <Button variant="ghost" size="sm" className="bg-surface-secondary rounded-md px-3 h-6 text-xs text-muted leading-none">
                          <FontAwesomeIcon icon={faKey} className="text-muted/75 text-xs" />
                          {t('auth.login')}
                        </Button>
                      <Popover.Content placement="bottom end" className="w-80">
                        <Popover.Dialog aria-label={t('auth.login')} className="flex flex-col items-center p-3">
                          <AuthLoginForm
                            compact
                            autoFocus
                            onSuccess={() => setLoginPopoverOpen(false)}
                          />
                        </Popover.Dialog>
                      </Popover.Content>
                    </Popover>
                  ) : null}
              </div>
              <div className="flex items-center gap-0">
                <ServerHealthButton />
                <ClientNotificationButton />
                <ThemeToggle variant="dropdown" size="sm" />
                <SettingsButton />
              </div>
            </>
          )}
          nativeContent={(
            <>
              <div className="flex-1 min-h-0">
                <RttyRecentQSOList
                  selectedQSOId={selectedQSO?.id ?? null}
                  onSelectQSO={setSelectedQSO}
                  onDeselectQSO={() => setSelectedQSO(null)}
                  lastUpdatedQSO={lastUpdatedQSO}
                  lastDeletedId={lastDeletedId}
                />
              </div>
              <div className="shrink-0">
                <RttyQSOLogCard
                  editingQSO={selectedQSO}
                  onEditComplete={handleEditComplete}
                  onDeleteComplete={handleDeleteComplete}
                  onCancelEdit={() => setSelectedQSO(null)}
                />
              </div>
            </>
          )}
        />
      </div>

      {/* Bottom area: Radio Control (fixed) */}
      <div className="shrink-0 p-2 pt-0 md:px-5 md:pb-5">
        <TxFaultPanel className="mb-2" />
        <RadioControl onOpenRadioSettings={handleOpenRadioSettings} />
      </div>
    </div>
  );
};
