// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Announcement } from '@tx5dr/contracts';
import { isUnread, loadSeen, saveSeen, sortForReading, withSeen } from '../announcementReadState';

const announcement = (id: string, overrides: Partial<Announcement> = {}): Announcement => ({
  id,
  revision: 1,
  title: id,
  body: '',
  bodyFormat: 'markdown',
  audience: 'everyone',
  importance: 'normal',
  status: 'published',
  publishedAt: 1000,
  createdAt: 0,
  updatedAt: 0,
  ...overrides,
});

describe('announcement read state', () => {
  it('remembers what was seen per station', () => {
    saveSeen('station-a', withSeen(new Set(), [announcement('one')]));
    expect(isUnread(loadSeen('station-a'), announcement('one'))).toBe(false);
    expect(isUnread(loadSeen('station-b'), announcement('one'))).toBe(true);
  });

  it('shows an announcement again once it has a new revision', () => {
    const seen = withSeen(new Set(), [announcement('one')]);
    expect(isUnread(seen, announcement('one', { revision: 2 }))).toBe(true);
  });

  it('survives storage it cannot read', () => {
    localStorage.setItem('tx5dr-announcements-seen:broken', '{not json');
    expect(loadSeen('broken').size).toBe(0);
  });

  it('puts important announcements first, then the newest', () => {
    const order = sortForReading([
      announcement('old', { publishedAt: 1 }),
      announcement('new', { publishedAt: 3 }),
      announcement('important', { importance: 'important', publishedAt: 2 }),
    ]).map((item) => item.id);
    expect(order).toEqual(['important', 'new', 'old']);
  });
});
