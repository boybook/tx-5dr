import React, { useMemo, useState } from 'react';
import { Alert, Button, Input, Label, ListBox, Modal, Select, Switch, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faEye } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import {
  ANNOUNCEMENT_BODY_MAX_LENGTH,
  ANNOUNCEMENT_TITLE_MAX_LENGTH,
  isAnnouncementExpired,
  type Announcement,
  type AnnouncementAudience,
  type AnnouncementImportance,
  type StationDescriptionFormat,
} from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { RichContentEditor } from '../content/RichContentEditor';
import { AnnouncementModal } from '../announcements/AnnouncementModal';
import { useAnnouncements } from '../announcements/AnnouncementsProvider';
import { formatAnnouncementTime } from '../announcements/announcementText';
import { SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';

const logger = createLogger('AnnouncementEditor');

const AUDIENCES: AnnouncementAudience[] = ['everyone', 'signedIn', 'operators'];
const DEFAULT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

interface Draft {
  title: string;
  body: string;
  bodyFormat: StationDescriptionFormat;
  audience: AnnouncementAudience;
  importance: AnnouncementImportance;
  expiresAt?: number;
}

function toDraft(announcement: Announcement | null): Draft {
  return announcement
    ? {
      title: announcement.title,
      body: announcement.body,
      bodyFormat: announcement.bodyFormat,
      audience: announcement.audience,
      importance: announcement.importance,
      expiresAt: announcement.expiresAt,
    }
    : { title: '', body: '', bodyFormat: 'markdown', audience: 'everyone', importance: 'normal' };
}

/** `datetime-local` works in the browser's time zone, without seconds. */
function toLocalInput(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): number | undefined {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

type Action = 'saveDraft' | 'save' | 'publish' | 'notifyAgain' | 'withdraw' | 'delete';

interface AnnouncementEditorProps {
  /** Null for a new announcement. */
  announcement: Announcement | null;
  onSaved: (announcement: Announcement) => void;
  onDeleted: (id: string) => void;
  onBack: () => void;
}

/**
 * One announcement: its text (with what readers will see beside it), who sees it,
 * whether it must be acknowledged and when it stops showing. Which buttons appear
 * depends on whether it is new, a draft or published.
 */
export const AnnouncementEditor: React.FC<AnnouncementEditorProps> = ({ announcement, onSaved, onDeleted, onBack }) => {
  const { t, i18n } = useTranslation('settings');
  const [draft, setDraft] = useState<Draft>(() => toDraft(announcement));
  const [pending, setPending] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const { markSeen } = useAnnouncements();

  const saved = useMemo(() => toDraft(announcement), [announcement]);
  const isDirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const isPublished = announcement?.status === 'published';
  const titleMissing = draft.title.trim() === '';
  const tooLong = draft.body.length > ANNOUNCEMENT_BODY_MAX_LENGTH;
  const isInvalid = titleMissing || tooLong;
  const expiryInPast = draft.expiresAt !== undefined && draft.expiresAt <= Date.now();

  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };

  const input = () => ({
    title: draft.title.trim(),
    body: draft.body,
    bodyFormat: draft.bodyFormat,
    audience: draft.audience,
    importance: draft.importance,
    expiresAt: draft.expiresAt ?? null,
  });

  /** Sends one action to the server and reports the result; throws on failure. */
  const perform = async (action: Exclude<Action, 'delete'>) => {
    let result: Announcement;
    if (!announcement) {
      result = (await api.createAnnouncement({ ...input(), publish: action === 'publish' })).data;
    } else if (action === 'withdraw') {
      result = (await api.withdrawAnnouncement(announcement.id)).data;
    } else if (action === 'publish') {
      // Save the text first, then publish it as a new revision.
      if (isDirty) await api.updateAnnouncement(announcement.id, input());
      result = (await api.publishAnnouncement(announcement.id)).data;
    } else {
      result = (await api.updateAnnouncement(announcement.id, { ...input(), notifyAgain: action === 'notifyAgain' })).data;
    }
    setDraft(toDraft(result));
    // The author has read what they just published; it does not pop up for them.
    if (result.status === 'published') markSeen([result]);
    onSaved(result);
  };

  const run = async (action: Action) => {
    setPending(action);
    setError(null);
    try {
      if (action === 'delete') {
        await api.deleteAnnouncement(announcement!.id);
        onDeleted(announcement!.id);
        return;
      }
      await perform(action);
    } catch (caught) {
      logger.error(`Announcement ${action} failed`, caught);
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(null);
    }
  };

  // Closing the dialog or leaving the page with edits asks first; its "Save" keeps the
  // edit without publishing (a new one becomes a draft, a published one changes quietly).
  useSettingsDraft({
    isDirty,
    validate: () => (titleMissing
      ? t('announcements.fields.titleRequired')
      : tooLong ? t('stationInfo.descriptionEditor.tooLong', { max: ANNOUNCEMENT_BODY_MAX_LENGTH.toLocaleString() }) : null),
    save: () => perform('save'),
    discard: () => setDraft(saved),
  });

  const busy = pending !== null;
  const previewAnnouncement: Announcement = {
    id: announcement?.id ?? 'preview',
    revision: announcement?.revision ?? 0,
    status: 'published',
    createdAt: announcement?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    publishedAt: announcement?.publishedAt ?? Date.now(),
    ...draft,
    title: draft.title.trim() || t('announcements.untitled'),
  };

  const statusLine = !announcement
    ? t('announcements.status.new')
    : isPublished
      ? (isAnnouncementExpired(announcement)
        ? t('announcements.status.expired')
        : t('announcements.status.published', { time: formatAnnouncementTime(announcement.publishedAt ?? announcement.updatedAt, i18n.language) }))
      : t('announcements.status.draft');

  return (
    <SettingsPage
      title={(
        <span className="flex items-center gap-2">
          <Button isIconOnly size="sm" variant="ghost" aria-label={t('announcements.back')} onPress={onBack}>
            <FontAwesomeIcon icon={faArrowLeft} />
          </Button>
          {announcement ? t('announcements.edit') : t('announcements.new')}
        </span>
      )}
      description={statusLine}
      actions={(
        <Button size="sm" variant="tertiary" onPress={() => setIsPreviewOpen(true)}>
          <FontAwesomeIcon icon={faEye} className="text-xs" />
          {t('announcements.previewPopup')}
        </Button>
      )}
    >
      <TextField
        fullWidth
        value={draft.title}
        onChange={(title) => update({ title })}
        maxLength={ANNOUNCEMENT_TITLE_MAX_LENGTH}
        isDisabled={busy}
        isInvalid={titleMissing && draft.body !== ''}
      >
        <Label>{t('announcements.fields.title')}</Label>
        <Input placeholder={t('announcements.fields.titlePlaceholder')} />
      </TextField>

      <RichContentEditor
        value={draft.body}
        format={draft.bodyFormat}
        maxLength={ANNOUNCEMENT_BODY_MAX_LENGTH}
        isDisabled={busy}
        onChange={(body, bodyFormat) => update({ body, bodyFormat })}
        sourceLabel={t('announcements.fields.body')}
        previewTitle={draft.title || t('announcements.untitled')}
        placeholder={t('announcements.fields.bodyPlaceholder')}
        tall={false}
      />

      <SettingsSection title={t('announcements.fields.delivery')}>
        <SettingsRow
          label={t('announcements.fields.audience')}
          description={t(`announcements.audienceDesc.${draft.audience}`)}
          control={(
            <Select
              aria-label={t('announcements.fields.audience')}
              className="w-44"
              value={draft.audience}
              onChange={(key) => { if (key) update({ audience: key as AnnouncementAudience }); }}
              isDisabled={busy}
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {AUDIENCES.map((audience) => (
                    <ListBox.Item key={audience} id={audience} textValue={t(`announcements.audience.${audience}`)}>
                      {t(`announcements.audience.${audience}`)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        />
        <SettingsRow
          label={t('announcements.fields.important')}
          description={t('announcements.fields.importantDesc')}
          control={(
            <Switch
              aria-label={t('announcements.fields.important')}
              isSelected={draft.importance === 'important'}
              onChange={(selected) => update({ importance: selected ? 'important' : 'normal' })}
              isDisabled={busy}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />
        <SettingsRow
          label={t('announcements.fields.expires')}
          description={t('announcements.fields.expiresDesc')}
          control={(
            <Switch
              aria-label={t('announcements.fields.expires')}
              isSelected={draft.expiresAt !== undefined}
              onChange={(selected) => update({ expiresAt: selected ? Date.now() + DEFAULT_EXPIRY_MS : undefined })}
              isDisabled={busy}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        >
          {draft.expiresAt !== undefined && (
            <>
              <TextField
                type="datetime-local"
                aria-label={t('announcements.fields.expiresAt')}
                value={toLocalInput(draft.expiresAt)}
                onChange={(value) => {
                  const ms = fromLocalInput(value);
                  if (ms !== undefined) update({ expiresAt: ms });
                }}
                isDisabled={busy}
                isInvalid={expiryInPast}
                className="w-full sm:w-64"
              >
                <Input />
              </TextField>
              {expiryInPast && <p className="mt-1.5 text-xs text-danger">{t('announcements.fields.expiresPast')}</p>}
            </>
          )}
        </SettingsRow>
      </SettingsSection>

      {error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('announcements.saveFailed')}</Alert.Title>
            <Alert.Description className="text-xs">{error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}

      <div className="flex flex-col gap-3 border-t border-separator pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-2">
          {announcement && (
            <Button variant="danger-soft" isDisabled={busy} isPending={pending === 'delete'} onPress={() => setIsDeleteOpen(true)}>
              {t('announcements.actions.delete')}
            </Button>
          )}
          {isPublished && (
            <Button variant="tertiary" isDisabled={busy} isPending={pending === 'withdraw'} onPress={() => void run('withdraw')}>
              {t('announcements.actions.withdraw')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {!announcement && (
            <Button variant="tertiary" isDisabled={busy || isInvalid} isPending={pending === 'saveDraft'} onPress={() => void run('saveDraft')}>
              {t('announcements.actions.saveDraft')}
            </Button>
          )}
          {announcement && !isPublished && (
            <Button variant="tertiary" isDisabled={busy || isInvalid || !isDirty} isPending={pending === 'save'} onPress={() => void run('save')}>
              {t('announcements.actions.save')}
            </Button>
          )}
          {!isPublished && (
            <Button isDisabled={busy || isInvalid} isPending={pending === 'publish'} onPress={() => void run('publish')}>
              {t('announcements.actions.publish')}
            </Button>
          )}
          {isPublished && (
            <>
              <Button variant="tertiary" isDisabled={busy || isInvalid || !isDirty} isPending={pending === 'save'} onPress={() => void run('save')}>
                {t('announcements.actions.saveQuietly')}
              </Button>
              <Button isDisabled={busy || isInvalid} isPending={pending === 'notifyAgain'} onPress={() => void run('notifyAgain')}>
                {t('announcements.actions.notifyAgain')}
              </Button>
            </>
          )}
        </div>
      </div>
      {isPublished && <p className="-mt-3 text-right text-xs text-muted">{t('announcements.actions.publishedHint')}</p>}

      <AnnouncementModal
        preview
        announcements={[previewAnnouncement]}
        isOpen={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
      />

      <Modal.Backdrop isOpen={isDeleteOpen} onOpenChange={setIsDeleteOpen}>
        <Modal.Container size="sm" placement="center">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading className="text-lg font-semibold text-danger">{t('announcements.deleteTitle')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="text-sm text-muted">{t('announcements.deleteConfirm', { title: announcement?.title ?? '' })}</p>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={() => setIsDeleteOpen(false)}>{t('common:button.cancel')}</Button>
              <Button
                variant="danger"
                onPress={() => {
                  setIsDeleteOpen(false);
                  void run('delete');
                }}
              >
                {t('announcements.actions.delete')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </SettingsPage>
  );
};
