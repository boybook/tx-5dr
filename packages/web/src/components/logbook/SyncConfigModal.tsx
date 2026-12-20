import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@heroui/react';
import { LogbookSyncSettings } from './LogbookSyncSettings';

interface SyncConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  callsign: string;
  initialTab?: string;
  /**
   * Invoked after the modal closes (either by user action or by the
   * plugin iframe requesting close via `tx5dr.requestClose()`). Use this
   * to refresh any "configured" state derived from plugin storage.
   */
  onAfterClose?: () => void;
}

export function SyncConfigModal({ isOpen, onClose, callsign, initialTab, onAfterClose }: SyncConfigModalProps) {
  const { t } = useTranslation(['settings', 'logbook']);
  // Callback ref: the dialog content mounts in a portal when the modal opens,
  // so re-run the listener effect whenever the body node itself appears.
  const [bodyNode, setBodyNode] = useState<HTMLDivElement | null>(null);

  const handleClose = useCallback(() => {
    onClose();
    onAfterClose?.();
  }, [onClose, onAfterClose]);

  // Iframe plugins bubble a custom DOM `plugin-request-close` event from
  // PluginIframeHost when they want the host modal to close (e.g. after a
  // successful save). React does not support custom-event props directly,
  // so attach a native listener to the body wrapper.
  useEffect(() => {
    const node = bodyNode;
    if (!node || !isOpen) return;
    const listener = () => handleClose();
    node.addEventListener('plugin-request-close', listener);
    return () => node.removeEventListener('plugin-request-close', listener);
  }, [bodyNode, isOpen, handleClose]);

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && handleClose()}
      variant="blur"
    >
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog className="max-w-3xl">
          <Modal.CloseTrigger />
          <Modal.Header className="border-b border-separator pb-4">
            <Modal.Heading className="text-xl font-bold">{t('logbook:logbookSyncSettings.title')}</Modal.Heading>
          </Modal.Header>

          {/* Stable scrollbar gutter: the auto-sized plugin iframe keeps one
              width whether or not the body scrolls. */}
          <Modal.Body className="[scrollbar-gutter:stable]">
            {/* `plugin-request-close` is a custom DOM event bubbled from
                PluginIframeHost when the iframe calls `tx5dr.requestClose()`. */}
            <div ref={setBodyNode}>
              <LogbookSyncSettings
                key={`${callsign}:${initialTab || ''}:${isOpen ? 'open' : 'closed'}`}
                callsign={callsign}
                initialTab={initialTab}
              />
            </div>
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
