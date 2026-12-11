import React from 'react';
import { Button, Modal } from '@heroui/react';
import { useTranslation } from 'react-i18next';

export function SstvCaptureConfirmModal({
  isOpen,
  onCancel,
  onConfirm,
}: {
  isOpen: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation('image');
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <Modal.Container size="sm" placement="center">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('interruptReceiveTitle')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <p className="text-sm text-muted">{t('interruptReceiveConfirm')}</p>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" onPress={onCancel}>{t('common:button.cancel')}</Button>
            <Button variant="danger" onPress={onConfirm}>{t('interruptAndSend')}</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
