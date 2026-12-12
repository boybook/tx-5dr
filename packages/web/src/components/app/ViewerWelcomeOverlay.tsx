import React, { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEye } from '@fortawesome/free-solid-svg-icons';
import { useStationInfo } from '../../store/radioStore';
import { StationInfoCard } from '../station/StationInfoCard';
import { AuthLoginForm } from '../auth/AuthLoginForm';

interface ViewerWelcomeOverlayProps {
  isOpen: boolean;
  /** The visitor chose to look around without signing in. */
  onDismiss?: () => void;
}

export function ViewerWelcomeOverlay({ isOpen, onDismiss }: ViewerWelcomeOverlayProps) {
  const { t } = useTranslation();
  const stationInfo = useStationInfo();
  const [dismissed, setDismissed] = useState(false);

  const handleDismiss = useCallback(() => {
    setDismissed(true);
    onDismiss?.();
  }, [onDismiss]);

  if (dismissed) return null;

  return (
    // Blocking first-run overlay: no backdrop click, no Escape, no close button.
    <Modal.Backdrop
      isOpen={isOpen}
      isDismissable={false}
      isKeyboardDismissDisabled
      variant="blur"
    >
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog aria-label={t('settings:profileSetup.welcome')} className="p-0">
          <Modal.Header className="px-6 pt-6 pb-2">
            <div className="w-full text-center">
              <h2 className="text-xl font-bold">{t('settings:profileSetup.welcome')}</h2>
            </div>
          </Modal.Header>

          <Modal.Body className="px-6 pt-2 pb-4 text-foreground">
            <div className="flex flex-col items-center gap-4">
              {stationInfo && (
                <div className="w-full flex justify-center">
                  <StationInfoCard stationInfo={stationInfo} />
                </div>
              )}

              <p className="text-muted text-sm text-center">
                {t('settings:profileSetup.viewerWelcomeDesc')}
              </p>

              <div className="w-full max-w-sm space-y-3">
                <AuthLoginForm autoFocus />
              </div>
            </div>
          </Modal.Body>

          <Modal.Footer className="border-t border-separator px-6 py-3">
            <div className="w-full flex justify-center">
              <Button
                variant="ghost"
                size="sm"
                className="text-muted/75"
                onPress={handleDismiss}
              >
                <FontAwesomeIcon icon={faEye} className="text-xs" />
                {t('settings:profileSetup.viewerContinue')}
              </Button>
            </div>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
