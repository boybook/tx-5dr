import { useState, useCallback } from 'react';
import { Alert, Button, Label, ListBox, Modal, Select, Spinner } from '@heroui/react';
import { addToast } from '../../../utils/toast';
import { useTranslation } from 'react-i18next';
import type {
  OpenWebRXProfileSelectRequest,
  OpenWebRXProfileVerifyResult,
} from '@tx5dr/contracts';
import { formatFrequencyMHz } from '@tx5dr/core';
import { useWSEvent } from '../../../hooks/useWSEvent';
import { useConnection } from '../../../store/radioStore';
import { useCan } from '../../../store/authStore';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('OpenWebRXProfileSelectModal');

interface VerifyResult {
  success: boolean;
  centerFreq?: number;
  sampRate?: number;
  error?: string;
}

export function OpenWebRXProfileSelectModal() {
  const { t } = useTranslation();
  const { state } = useConnection();
  const radioService = state.radioService;
  const canSetFrequency = useCan('execute', 'RadioFrequency');

  const [isOpen, setIsOpen] = useState(false);
  const [request, setRequest] = useState<OpenWebRXProfileSelectRequest | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);

  // Listen for profile select requests from server
  useWSEvent(
    radioService,
    'openwebrxProfileSelectRequest',
    useCallback((data: OpenWebRXProfileSelectRequest) => {
      logger.info('Profile select request received', {
        requestId: data.requestId,
        targetFrequency: data.targetFrequency,
        profileCount: data.profiles.length,
      });
      setRequest(data);
      setSelectedProfileId(data.currentProfileId ?? '');
      setVerifyResult(null);
      setIsVerifying(false);
      setIsOpen(true);
    }, [])
  );

  // Listen for verify results from server
  useWSEvent(
    radioService,
    'openwebrxProfileVerifyResult',
    useCallback((data: OpenWebRXProfileVerifyResult) => {
      if (!request || data.requestId !== request.requestId) return;

      logger.info('Profile verify result received', {
        requestId: data.requestId,
        success: data.success,
        profileId: data.profileId,
      });

      setIsVerifying(false);

      if (data.success) {
        setVerifyResult({ success: true });
        addToast({
          title: t('settings:openwebrx.profileSelect.verified'),
          description: t('settings:openwebrx.profileSelect.verifySuccess'),
          color: 'success',
          timeout: 3000,
        });
        // Auto-close after a short delay
        setTimeout(() => {
          setIsOpen(false);
          setRequest(null);
        }, 1500);
      } else {
        setVerifyResult({
          success: false,
          centerFreq: data.centerFreq,
          sampRate: data.sampRate,
          error: data.error,
        });
      }
    }, [request, t])
  );

  const handleVerify = useCallback(() => {
    if (!radioService || !request || !selectedProfileId) return;

    setIsVerifying(true);
    setVerifyResult(null);

    radioService.wsClientInstance.send('openwebrxProfileSelectResponse', {
      requestId: request.requestId,
      profileId: selectedProfileId,
      targetFrequency: request.targetFrequency,
    });
  }, [radioService, request, selectedProfileId]);

  const handleClose = useCallback(() => {
    setIsOpen(false);
    setRequest(null);
    setVerifyResult(null);
    setIsVerifying(false);
  }, []);

  // Show toast when profile switch is queued due to cooldown
  useWSEvent(
    radioService,
    'openwebrxCooldownNotice',
    useCallback((data: { waitMs: number }) => {
      const waitSec = Math.ceil(data.waitMs / 1000);
      addToast({
        title: t('settings:openwebrx.cooldown.title'),
        description: t('settings:openwebrx.cooldown.message', { seconds: waitSec }),
        color: 'warning',
        timeout: data.waitMs + 1000,
      });
    }, [t])
  );

  // Only show for users with frequency control permission
  if (!canSetFrequency) return null;

  const targetFreqMHz = request ? formatFrequencyMHz(request.targetFrequency) : '';

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => { if (!open) handleClose(); }}>
      <Modal.Container size="lg" scroll="inside" placement="center">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('settings:openwebrx.profileSelect.title')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <Alert status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>
                  {t('settings:openwebrx.profileSelect.explanation', {
                    frequency: targetFreqMHz,
                  })}
                </Alert.Description>
              </Alert.Content>
            </Alert>

            <Alert status="danger" className="mt-3">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{t('settings:openwebrx.profileSelect.botWarning')}</Alert.Description>
              </Alert.Content>
            </Alert>

            <div className="mt-4">
              <span className="text-sm text-muted">
                {t('settings:openwebrx.profileSelect.targetFrequency')}:
              </span>{' '}
              <span className="font-mono font-semibold">{targetFreqMHz} MHz</span>
            </div>

            <Select
              className="mt-3"
              value={selectedProfileId || null}
              onChange={(key) => {
                // Re-choosing the selected profile never clears it.
                if (key == null || Array.isArray(key)) return;
                setSelectedProfileId(String(key));
                setVerifyResult(null);
              }}
            >
              <Label>{t('settings:openwebrx.profileSelect.selectProfile')}</Label>
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {(request?.profiles ?? []).map((profile) => (
                    <ListBox.Item key={profile.id} id={profile.id} textValue={profile.name}>
                      {profile.name}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>

            {verifyResult && (
              <div className="mt-3">
                {verifyResult.success ? (
                  <Alert status="success">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{t('settings:openwebrx.profileSelect.verifySuccess')}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                ) : (
                  <Alert status="danger">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>
                        {verifyResult.centerFreq != null && verifyResult.sampRate != null
                          ? t('settings:openwebrx.profileSelect.verifyFailed', {
                              centerFreq: formatFrequencyMHz(verifyResult.centerFreq),
                              bandwidth: formatFrequencyMHz(verifyResult.sampRate / 2),
                            })
                          : verifyResult.error ?? t('settings:openwebrx.profileSelect.verifyFailed', {
                              centerFreq: '?',
                              bandwidth: '?',
                            })}
                      </Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}
              </div>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" onPress={handleClose}>
              {t('common:button.cancel')}
            </Button>
            <Button
              variant="primary"
              isPending={isVerifying}
              isDisabled={!selectedProfileId || isVerifying}
              onPress={handleVerify}
            >
              {isVerifying && <Spinner size="sm" color="current" />}
              {isVerifying
                ? t('settings:openwebrx.profileSelect.verifying')
                : t('settings:openwebrx.profileSelect.verify')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
