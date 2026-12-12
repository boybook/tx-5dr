import React, { useState } from 'react';
import { Chip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChevronDown } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { RichContent } from '../content/RichContent';
import { useAnnouncements } from './AnnouncementsProvider';
import { formatAnnouncementTime } from './announcementText';

/**
 * The station's current announcements, newest first, for the station page. Unread ones
 * carry a dot; opening one marks it read.
 */
export const AnnouncementHistory: React.FC = () => {
  const { t, i18n } = useTranslation('stations');
  const { announcements, isUnread, markSeen } = useAnnouncements();
  const [expanded, setExpanded] = useState<string | null>(null);

  if (announcements.length === 0) return null;

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{t('announcements.heading')}</h3>
      <ul className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
        {announcements.map((announcement) => {
          const isOpen = expanded === announcement.id;
          const unread = isUnread(announcement);
          return (
            <li key={announcement.id}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => {
                  setExpanded(isOpen ? null : announcement.id);
                  if (!isOpen) markSeen([announcement]);
                }}
                className="flex w-full items-center gap-2 px-4 py-2.5 text-left transition-colors hover:bg-default/60"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className={`truncate text-sm text-foreground ${unread ? 'font-semibold' : ''}`}>
                      {announcement.title}
                    </span>
                    {unread && (
                      <span aria-label={t('announcements.unread')} className="size-1.5 shrink-0 rounded-full bg-accent" />
                    )}
                  </span>
                  {announcement.publishedAt !== undefined && (
                    <span className="block text-xs text-muted">{formatAnnouncementTime(announcement.publishedAt, i18n.language)}</span>
                  )}
                </span>
                {announcement.importance === 'important' && (
                  <Chip size="sm" variant="soft" color="danger"><Chip.Label>{t('announcements.important')}</Chip.Label></Chip>
                )}
                <FontAwesomeIcon
                  icon={faChevronDown}
                  className={`shrink-0 text-xs text-muted transition-transform ${isOpen ? 'rotate-180' : ''}`}
                />
              </button>
              {isOpen && announcement.body.trim() && (
                <div className="border-t border-separator px-4 py-3">
                  <RichContent source={announcement.body} format={announcement.bodyFormat} title={announcement.title} size="sm" />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
