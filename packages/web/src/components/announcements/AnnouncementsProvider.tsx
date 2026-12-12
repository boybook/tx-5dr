import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import { announcementSeenKey, type Announcement } from '@tx5dr/contracts';
import { useConnection } from '../../store/radioStore';
import { useWSEvent } from '../../hooks/useWSEvent';
import { addToast } from '../../utils/toast';
import { createLogger } from '../../utils/logger';
import { AnnouncementModal } from './AnnouncementModal';
import { isUnread, loadSeen, saveSeen, sortForReading, withSeen } from './announcementReadState';

const logger = createLogger('Announcements');

/** setTimeout fires at once for delays past 2^31 - 1 ms (about 24.8 days). */
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const EXPIRY_RETRY_MS = 30_000;

interface AnnouncementsContextValue {
  /** What this person may see now, newest first. */
  announcements: Announcement[];
  unreadCount: number;
  isUnread: (announcement: Announcement) => boolean;
  markSeen: (announcements: Announcement[]) => void;
  /** Opens the announcement dialog on these (or on the unread ones, else all). */
  open: (announcements?: Announcement[]) => void;
}

const AnnouncementsContext = createContext<AnnouncementsContextValue | null>(null);

const EMPTY: AnnouncementsContextValue = {
  announcements: [],
  unreadCount: 0,
  isUnread: () => false,
  markSeen: () => undefined,
  open: () => undefined,
};

export function useAnnouncements(): AnnouncementsContextValue {
  return useContext(AnnouncementsContext) ?? EMPTY;
}

/** Read state is kept per station, so one browser used with several stations keeps them apart. */
function useStationKey(): string | null {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.getStationIdentity()
      .then((identity) => { if (!cancelled) setKey(identity.instanceId); })
      .catch(() => { if (!cancelled) setKey(window.location.host || 'local'); });
    return () => { cancelled = true; };
  }, []);
  return key;
}

interface AnnouncementsProviderProps {
  /**
   * Another first-run dialog (welcome, sign-in, station setup) is up, or the
   * station is transmitting: unread announcements wait until that is over.
   */
  isPopupBlocked: boolean;
  children: React.ReactNode;
}

/**
 * Fetches the announcements this person may see and keeps them current from the
 * WebSocket. Unread ones open in a dialog once nothing else is in the way; one that
 * arrives while the page is open opens at once if it is important, and otherwise
 * shows a notification and the unread marker on the station tag.
 */
export const AnnouncementsProvider: React.FC<AnnouncementsProviderProps> = ({ isPopupBlocked, children }) => {
  const { t } = useTranslation('stations');
  const { state: connection } = useConnection();
  const stationKey = useStationKey();
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Announcement[]>([]);
  const [dialog, setDialog] = useState<Announcement[] | null>(null);
  /** Keys from the previous fetch; null until the first one, whose unread go to `pending`. */
  const knownKeys = useRef<Set<string> | null>(null);
  const seenRef = useRef(seen);
  seenRef.current = seen;

  const open = useCallback((list?: Announcement[]) => {
    const unread = announcements.filter((announcement) => isUnread(seenRef.current, announcement));
    const chosen = list ?? (unread.length > 0 ? unread : announcements);
    if (chosen.length > 0) setDialog(sortForReading(chosen));
  }, [announcements]);

  const refresh = useCallback(async () => {
    try {
      const response = await api.getAnnouncements();
      const list = response.data;
      const previous = knownKeys.current;
      knownKeys.current = new Set(list.map(announcementSeenKey));
      setAnnouncements(list);
      const fresh = list.filter((announcement) => isUnread(seenRef.current, announcement)
        && (previous === null || !previous.has(announcementSeenKey(announcement))));
      if (fresh.length === 0) return;
      if (previous === null) {
        setPending(fresh);
        return;
      }
      // Published while the page was open.
      const important = fresh.filter((announcement) => announcement.importance === 'important');
      if (important.length > 0) setPending((current) => [...current, ...important]);
      for (const announcement of fresh.filter((item) => item.importance !== 'important')) {
        addToast({
          title: t('announcements.newToast'),
          description: announcement.title,
          color: 'primary',
          action: { label: t('announcements.view'), onPress: () => setDialog([announcement]) },
        });
      }
    } catch (error) {
      logger.warn('Failed to load announcements', error);
    }
  }, [t]);

  // Read state is loaded before the first fetch decides what is new; once per station,
  // later fetches come from events.
  useEffect(() => {
    if (!stationKey) return;
    const loaded = loadSeen(stationKey);
    seenRef.current = loaded;
    setSeen(loaded);
    void refresh();
  }, [stationKey]);

  // The server drops an announcement from the list once it expires, but sends no event
  // for that: fetch again when the next one expires. If the server's clock is behind,
  // try again a little later rather than at once.
  useEffect(() => {
    if (!stationKey) return;
    const next = Math.min(...announcements.map((announcement) => announcement.expiresAt ?? Infinity));
    if (!Number.isFinite(next)) return;
    const untilExpiry = next - Date.now();
    const delay = untilExpiry > 0 ? Math.min(untilExpiry + 1_000, MAX_TIMER_DELAY_MS) : EXPIRY_RETRY_MS;
    const timer = window.setTimeout(() => void refresh(), delay);
    return () => window.clearTimeout(timer);
  }, [announcements, stationKey, refresh]);

  // Changes made while disconnected were not pushed; fetch again on reconnect.
  const wasConnected = useRef(connection.isConnected);
  useEffect(() => {
    if (connection.isConnected && !wasConnected.current && stationKey) void refresh();
    wasConnected.current = connection.isConnected;
  }, [connection.isConnected, stationKey, refresh]);

  useWSEvent(connection.radioService, 'announcementsChanged', () => {
    if (stationKey) void refresh();
  }, [stationKey, refresh]);

  // Show what is waiting once nothing else is in the way.
  useEffect(() => {
    if (isPopupBlocked || dialog || pending.length === 0) return;
    const live = new Set(announcements.map(announcementSeenKey));
    const waiting = pending.filter((announcement) => live.has(announcementSeenKey(announcement))
      && isUnread(seen, announcement));
    setPending([]);
    if (waiting.length > 0) setDialog(sortForReading(waiting));
  }, [isPopupBlocked, dialog, pending, announcements, seen]);

  const markSeen = useCallback((list: Announcement[]) => {
    if (!stationKey || list.length === 0) return;
    setSeen((current) => {
      const next = withSeen(current, list);
      saveSeen(stationKey, next);
      return next;
    });
  }, [stationKey]);

  const value = useMemo<AnnouncementsContextValue>(() => ({
    announcements,
    unreadCount: stationKey ? announcements.filter((announcement) => isUnread(seen, announcement)).length : 0,
    isUnread: (announcement) => Boolean(stationKey) && isUnread(seen, announcement),
    markSeen,
    open,
  }), [announcements, seen, stationKey, markSeen, open]);

  return (
    <AnnouncementsContext.Provider value={value}>
      {children}
      <AnnouncementModal
        announcements={dialog ?? []}
        isOpen={dialog !== null && dialog.length > 0}
        onClose={(shown) => {
          markSeen(shown);
          setDialog(null);
        }}
      />
    </AnnouncementsContext.Provider>
  );
};
