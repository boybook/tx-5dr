import { announcementSeenKey, type Announcement } from '@tx5dr/contracts';

/**
 * Which announcements this browser has shown, per station: `id@revision` keys in
 * localStorage. A new revision (published again on purpose) is a new key, so it shows
 * again; an edit that keeps the revision does not.
 */

const STORAGE_PREFIX = 'tx5dr-announcements-seen:';
/** Enough for years of announcements; the oldest keys are dropped past it. */
const MAX_KEYS = 300;

export function readStorageKey(stationKey: string): string {
  return `${STORAGE_PREFIX}${stationKey}`;
}

export function loadSeen(stationKey: string, storage: Storage | undefined = globalThis.localStorage): Set<string> {
  try {
    const raw = storage?.getItem(readStorageKey(stationKey));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveSeen(stationKey: string, seen: Set<string>, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(readStorageKey(stationKey), JSON.stringify([...seen].slice(-MAX_KEYS)));
  } catch {
    // Private mode or a full quota: announcements will show again next time.
  }
}

/** Adds keys, keeping insertion order so the oldest are the ones dropped. */
export function withSeen(seen: Set<string>, announcements: Pick<Announcement, 'id' | 'revision'>[]): Set<string> {
  const next = new Set(seen);
  for (const announcement of announcements) {
    const key = announcementSeenKey(announcement);
    next.delete(key);
    next.add(key);
  }
  return next;
}

export function isUnread(seen: Set<string>, announcement: Pick<Announcement, 'id' | 'revision'>): boolean {
  return !seen.has(announcementSeenKey(announcement));
}

/** Important ones first, then the newest. */
export function sortForReading(announcements: Announcement[]): Announcement[] {
  return [...announcements].sort((a, b) => {
    if (a.importance !== b.importance) return a.importance === 'important' ? -1 : 1;
    return (b.publishedAt ?? 0) - (a.publishedAt ?? 0);
  });
}
