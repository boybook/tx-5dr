import React, { useEffect, useState } from 'react';
import { Button, Checkbox, Chip, Modal } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBullhorn, faChevronLeft, faChevronRight, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { Announcement } from '@tx5dr/contracts';
import { RichContent } from '../content/RichContent';
import { formatAnnouncementTime } from './announcementText';

interface AnnouncementModalProps {
  announcements: Announcement[];
  isOpen: boolean;
  /** Called once the person closes it, with what it showed. */
  onClose: (shown: Announcement[]) => void;
  /** An editor checking how it will look: nothing is remembered and it always closes. */
  preview?: boolean;
}

/**
 * Announcements one page at a time. An important one has to be acknowledged before
 * the person can move on, and the dialog cannot be dismissed while one is waiting.
 */
export const AnnouncementModal: React.FC<AnnouncementModalProps> = ({ announcements, isOpen, onClose, preview = false }) => {
  const { t, i18n } = useTranslation('stations');
  const [index, setIndex] = useState(0);
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set());

  // A new set starts from its first page with nothing acknowledged.
  const setKey = announcements.map((announcement) => `${announcement.id}@${announcement.revision}`).join(',');
  useEffect(() => {
    setIndex(0);
    setAcknowledged(new Set());
  }, [setKey]);

  const count = announcements.length;
  const current = announcements[Math.min(index, count - 1)];
  if (!current) return null;

  const needsAck = (announcement: Announcement) => announcement.importance === 'important' && !acknowledged.has(announcement.id);
  const currentBlocked = !preview && needsAck(current);
  const canDismiss = preview || !announcements.some(needsAck);
  const isLast = index >= count - 1;
  const close = () => onClose(announcements);
  const important = current.importance === 'important';

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      isDismissable={canDismiss}
      isKeyboardDismissDisabled={!canDismiss}
      onOpenChange={(open) => { if (!open && canDismiss) close(); }}
    >
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog aria-label={current.title}>
          {canDismiss && <Modal.CloseTrigger />}
          <Modal.Header className="flex flex-col items-start gap-2">
            <div className="flex items-center gap-2 text-xs text-muted">
              <span className={`flex size-6 items-center justify-center rounded-lg ${important ? 'bg-danger/10 text-danger' : 'bg-accent/10 text-accent'}`}>
                <FontAwesomeIcon icon={important ? faTriangleExclamation : faBullhorn} className="text-[11px]" />
              </span>
              <span>{preview ? t('announcements.preview') : t('announcements.heading')}</span>
              {count > 1 && <span className="tabular-nums">{t('announcements.page', { current: index + 1, total: count })}</span>}
            </div>
            <Modal.Heading className="pr-8 text-lg font-semibold leading-snug text-foreground">{current.title}</Modal.Heading>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              {important && (
                <Chip size="sm" variant="soft" color="danger"><Chip.Label>{t('announcements.important')}</Chip.Label></Chip>
              )}
              {current.publishedAt !== undefined && <span>{formatAnnouncementTime(current.publishedAt, i18n.language)}</span>}
            </div>
          </Modal.Header>

          <Modal.Body className="text-foreground">
            {current.body.trim() ? (
              <RichContent key={`${current.id}@${current.revision}`} source={current.body} format={current.bodyFormat} title={current.title} />
            ) : null}
          </Modal.Body>

          <Modal.Footer className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-h-5">
              {important && (
                <Checkbox
                  isSelected={acknowledged.has(current.id)}
                  onChange={(selected) => setAcknowledged((previous) => {
                    const next = new Set(previous);
                    if (selected) next.add(current.id);
                    else next.delete(current.id);
                    return next;
                  })}
                >
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <span className="text-sm">{t('announcements.acknowledge')}</span>
                  </Checkbox.Content>
                </Checkbox>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              {index > 0 && (
                <Button variant="tertiary" onPress={() => setIndex(index - 1)}>
                  <FontAwesomeIcon icon={faChevronLeft} className="text-xs" />
                  {t('announcements.previous')}
                </Button>
              )}
              {isLast ? (
                <Button isDisabled={currentBlocked || !canDismiss} onPress={close}>
                  {t('announcements.done')}
                </Button>
              ) : (
                <Button isDisabled={currentBlocked} onPress={() => setIndex(index + 1)}>
                  {t('announcements.next')}
                  <FontAwesomeIcon icon={faChevronRight} className="text-xs" />
                </Button>
              )}
            </div>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
