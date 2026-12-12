import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Chip, Spinner } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBullhorn, faPlus } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import { isAnnouncementExpired, type Announcement } from '@tx5dr/contracts';
import { useConnection } from '../../store/radioStore';
import { useWSEvent } from '../../hooks/useWSEvent';
import { createLogger } from '../../utils/logger';
import { formatAnnouncementTime } from '../announcements/announcementText';
import { SettingsPage, SettingsSection } from './SettingsLayout';
import { AnnouncementEditor } from './AnnouncementEditor';

const logger = createLogger('AnnouncementSettings');

type Editing = { kind: 'new' } | { kind: 'existing'; id: string };

const AnnouncementRow: React.FC<{ announcement: Announcement; onOpen: () => void }> = ({ announcement, onOpen }) => {
  const { t, i18n } = useTranslation('settings');
  const expired = isAnnouncementExpired(announcement);
  const time = announcement.status === 'published' && announcement.publishedAt !== undefined
    ? t('announcements.publishedAt', { time: formatAnnouncementTime(announcement.publishedAt, i18n.language) })
    : t('announcements.editedAt', { time: formatAnnouncementTime(announcement.updatedAt, i18n.language) });

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors first:rounded-t-2xl last:rounded-b-2xl hover:bg-default/60"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">
          {announcement.title || t('announcements.untitled')}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted">
          {t(`announcements.audience.${announcement.audience}`)} · {time}
          {announcement.expiresAt !== undefined && !expired && (
            <> · {t('announcements.expiresAt', { time: formatAnnouncementTime(announcement.expiresAt, i18n.language) })}</>
          )}
        </span>
      </span>
      {announcement.importance === 'important' && (
        <Chip size="sm" variant="soft" color="danger"><Chip.Label>{t('announcements.importance.important')}</Chip.Label></Chip>
      )}
    </button>
  );
};

/**
 * The station's announcements: drafts, what is published now and what has expired.
 * Opening one, or making a new one, shows the editor in place of the list.
 */
export const AnnouncementSettings: React.FC = () => {
  const { t } = useTranslation('settings');
  const { state: connection } = useConnection();
  const [announcements, setAnnouncements] = useState<Announcement[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api.getManagedAnnouncements();
      setAnnouncements(response.data);
      setLoadFailed(false);
    } catch (error) {
      logger.error('Failed to load announcements', error);
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // Another editor, or another tab, may change them too.
  useWSEvent(connection.radioService, 'announcementsChanged', () => { void load(); }, [load]);

  const groups = useMemo(() => {
    const now = Date.now();
    const list = announcements ?? [];
    return {
      drafts: list.filter((announcement) => announcement.status === 'draft'),
      live: list.filter((announcement) => announcement.status === 'published' && !isAnnouncementExpired(announcement, now)),
      expired: list.filter((announcement) => announcement.status === 'published' && isAnnouncementExpired(announcement, now)),
    };
  }, [announcements]);

  if (editing) {
    const existing = editing.kind === 'existing'
      ? announcements?.find((announcement) => announcement.id === editing.id) ?? null
      : null;
    return (
      <AnnouncementEditor
        key={editing.kind === 'existing' ? editing.id : 'new'}
        announcement={existing}
        onSaved={(saved) => {
          setAnnouncements((current) => {
            const list = current ?? [];
            return list.some((item) => item.id === saved.id)
              ? list.map((item) => (item.id === saved.id ? saved : item))
              : [saved, ...list];
          });
          setEditing({ kind: 'existing', id: saved.id });
        }}
        onDeleted={(id) => {
          setAnnouncements((current) => current?.filter((item) => item.id !== id) ?? null);
          setEditing(null);
        }}
        onBack={() => setEditing(null)}
      />
    );
  }

  const section = (key: 'live' | 'drafts' | 'expired', list: Announcement[]) => list.length > 0 && (
    <SettingsSection title={t(`announcements.groups.${key}`)}>
      {list.map((announcement) => (
        <AnnouncementRow
          key={announcement.id}
          announcement={announcement}
          onOpen={() => setEditing({ kind: 'existing', id: announcement.id })}
        />
      ))}
    </SettingsSection>
  );

  return (
    <SettingsPage
      title={t('announcements.title')}
      description={t('announcements.description')}
      actions={(
        <Button size="sm" onPress={() => setEditing({ kind: 'new' })}>
          <FontAwesomeIcon icon={faPlus} className="text-xs" />
          {t('announcements.new')}
        </Button>
      )}
    >
      {loadFailed && <Alert status="danger"><Alert.Content><Alert.Title>{t('announcements.loadFailed')}</Alert.Title></Alert.Content></Alert>}
      {announcements === null && !loadFailed && (
        <div className="flex justify-center py-12"><Spinner aria-label={t('common:status.loading')} /></div>
      )}
      {announcements !== null && announcements.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-separator px-6 py-12 text-center">
          <span className="flex size-10 items-center justify-center rounded-xl bg-accent/10 text-accent">
            <FontAwesomeIcon icon={faBullhorn} />
          </span>
          <div className="flex max-w-sm flex-col gap-1">
            <p className="text-sm font-medium text-foreground">{t('announcements.empty')}</p>
            <p className="text-xs text-balance break-keep text-muted">{t('announcements.emptyHint')}</p>
          </div>
          <Button size="sm" variant="tertiary" onPress={() => setEditing({ kind: 'new' })}>
            <FontAwesomeIcon icon={faPlus} className="text-xs" />
            {t('announcements.new')}
          </Button>
        </div>
      )}
      {section('live', groups.live)}
      {section('drafts', groups.drafts)}
      {section('expired', groups.expired)}
    </SettingsPage>
  );
};
