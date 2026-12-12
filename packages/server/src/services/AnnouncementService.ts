import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import {
  AnnouncementSchema,
  canViewerSeeAnnouncement,
  CreateAnnouncementRequestSchema,
  isAnnouncementLive,
  PublishAnnouncementRequestSchema,
  UpdateAnnouncementRequestSchema,
  type Announcement,
  type AnnouncementsChangedEvent,
  type AnnouncementViewer,
  type CreateAnnouncementRequest,
  type PublishAnnouncementRequest,
  type UpdateAnnouncementRequest,
} from '@tx5dr/contracts';
import { getConfigFilePath } from '../utils/app-paths.js';
import { JsonFileStore, PersistenceCoordinator } from '../utils/persistence/index.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('AnnouncementService');

interface AnnouncementFile {
  version: 1;
  announcements: Announcement[];
}

const emptyFile = (): AnnouncementFile => ({ version: 1, announcements: [] });

/** Keeps every announcement that still parses; one broken entry does not lose the rest. */
function validateFile(value: unknown): AnnouncementFile {
  const list = (value as { announcements?: unknown } | null)?.announcements;
  if (!Array.isArray(list)) return emptyFile();
  const announcements: Announcement[] = [];
  for (const entry of list) {
    const parsed = AnnouncementSchema.safeParse(entry);
    if (parsed.success) announcements.push(parsed.data);
    else logger.warn('Dropping an announcement that does not parse', { issues: parsed.error.issues.length });
  }
  return { version: 1, announcements };
}

export class AnnouncementNotFoundError extends Error {
  constructor(id: string) {
    super(`Announcement not found: ${id}`);
    this.name = 'AnnouncementNotFoundError';
  }
}

interface AnnouncementServiceEvents {
  changed: [AnnouncementsChangedEvent];
}

/**
 * The station's announcements, kept in announcements.json next to the config. Editors
 * see all of them; everyone else only the published, unexpired ones meant for them.
 * Every change is announced with `changed` so connected clients can fetch again.
 */
export class AnnouncementService extends EventEmitter<AnnouncementServiceEvents> {
  private static instance: AnnouncementService | null = null;
  private store: JsonFileStore<AnnouncementFile> | null = null;
  private unregister: (() => void) | null = null;

  static getInstance(): AnnouncementService {
    AnnouncementService.instance ??= new AnnouncementService();
    return AnnouncementService.instance;
  }

  /** Loads the file; tests pass their own path. */
  async initialize(filePath?: string): Promise<void> {
    if (this.store) return;
    const path = filePath ?? await getConfigFilePath('announcements.json');
    this.store = new JsonFileStore<AnnouncementFile>(path, {
      defaultValue: emptyFile,
      validate: validateFile,
      backups: 3,
    });
    await this.store.load();
    this.unregister = PersistenceCoordinator.getInstance().register({
      name: 'announcements',
      flush: async () => this.store?.flush(),
    });
    logger.info('Announcements loaded', { path, count: this.store.get().announcements.length });
  }

  dispose(): void {
    this.unregister?.();
    this.unregister = null;
    this.store = null;
  }

  /** Every announcement, drafts and expired ones too, most recently changed first. */
  listAll(): Announcement[] {
    return [...this.file().announcements].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** What this viewer may see now, most recently published first. */
  listFor(viewer: AnnouncementViewer, now: number = Date.now()): Announcement[] {
    return this.file().announcements
      .filter((announcement) => isAnnouncementLive(announcement, now) && canViewerSeeAnnouncement(announcement, viewer))
      .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  }

  get(id: string): Announcement {
    const found = this.file().announcements.find((announcement) => announcement.id === id);
    if (!found) throw new AnnouncementNotFoundError(id);
    return found;
  }

  async create(request: CreateAnnouncementRequest): Promise<Announcement> {
    const { publish, ...input } = CreateAnnouncementRequestSchema.parse(request);
    const now = Date.now();
    const announcement: Announcement = {
      id: randomUUID(),
      revision: publish ? 1 : 0,
      title: input.title,
      body: input.body,
      bodyFormat: input.bodyFormat,
      audience: input.audience,
      importance: input.importance,
      status: publish ? 'published' : 'draft',
      publishedAt: publish ? now : undefined,
      expiresAt: input.expiresAt ?? undefined,
      createdAt: now,
      updatedAt: now,
    };
    await this.save((announcements) => [...announcements, announcement]);
    this.emit('changed', { reason: publish ? 'published' : 'updated', id: announcement.id });
    return announcement;
  }

  /**
   * Changes the text and settings. A published one keeps its revision, so people who
   * have read it are not shown it again, unless `notifyAgain`.
   */
  async update(id: string, request: UpdateAnnouncementRequest): Promise<Announcement> {
    const { notifyAgain, ...input } = UpdateAnnouncementRequestSchema.parse(request);
    const current = this.get(id);
    const now = Date.now();
    const renotify = notifyAgain === true && current.status === 'published';
    const next: Announcement = {
      ...current,
      title: input.title,
      body: input.body,
      bodyFormat: input.bodyFormat,
      audience: input.audience,
      importance: input.importance,
      expiresAt: input.expiresAt === null ? undefined : input.expiresAt ?? current.expiresAt,
      revision: renotify ? current.revision + 1 : current.revision,
      publishedAt: renotify ? now : current.publishedAt,
      updatedAt: now,
    };
    await this.replace(next);
    this.emit('changed', { reason: renotify ? 'published' : 'updated', id });
    return next;
  }

  /** Publishes a draft (or a withdrawn one) as a new revision; on a published one, only with `notifyAgain`. */
  async publish(id: string, request: PublishAnnouncementRequest = {}): Promise<Announcement> {
    const { notifyAgain } = PublishAnnouncementRequestSchema.parse(request);
    const current = this.get(id);
    if (current.status === 'published' && !notifyAgain) return current;
    const now = Date.now();
    const next: Announcement = {
      ...current,
      status: 'published',
      revision: current.revision + 1,
      publishedAt: now,
      updatedAt: now,
    };
    await this.replace(next);
    this.emit('changed', { reason: 'published', id });
    return next;
  }

  /** Back to a draft: nobody but editors sees it until it is published again. */
  async withdraw(id: string): Promise<Announcement> {
    const current = this.get(id);
    if (current.status === 'draft') return current;
    const next: Announcement = { ...current, status: 'draft', updatedAt: Date.now() };
    await this.replace(next);
    this.emit('changed', { reason: 'withdrawn', id });
    return next;
  }

  async remove(id: string): Promise<void> {
    this.get(id);
    await this.save((announcements) => announcements.filter((announcement) => announcement.id !== id));
    this.emit('changed', { reason: 'deleted', id });
  }

  private file(): AnnouncementFile {
    if (!this.store) throw new Error('AnnouncementService is not initialized');
    return this.store.get();
  }

  private replace(next: Announcement): Promise<void> {
    return this.save((announcements) => announcements.map((announcement) => (announcement.id === next.id ? next : announcement)));
  }

  private save(change: (announcements: Announcement[]) => Announcement[]): Promise<void> {
    const store = this.store;
    if (!store) throw new Error('AnnouncementService is not initialized');
    return store.set({ version: 1, announcements: change(store.get().announcements) });
  }
}
