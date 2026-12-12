import { z } from 'zod';
import { USER_ROLE_LEVEL, UserRole } from './auth.schema.js';
import { STATION_DESCRIPTION_MAX_LENGTH, StationDescriptionFormatSchema } from './station-info.schema.js';

/**
 * Announcements: notices the station's administrator publishes to the people who use
 * it. The body is written like the station introduction (Markdown or a sandboxed HTML
 * page). Clients remember which ones a person has seen by `id@revision`, so fixing a
 * typo does not show an announcement again, while publishing it again does.
 */

export const ANNOUNCEMENT_TITLE_MAX_LENGTH = 120;
export const ANNOUNCEMENT_BODY_MAX_LENGTH = STATION_DESCRIPTION_MAX_LENGTH;

/**
 * Who may see an announcement: everyone who opens the station, including visitors
 * who are not signed in; anyone signed in; or operators and administrators.
 */
export const AnnouncementAudienceSchema = z.enum(['everyone', 'signedIn', 'operators']);
export type AnnouncementAudience = z.infer<typeof AnnouncementAudienceSchema>;

/** Important ones must be acknowledged before they can be closed. */
export const AnnouncementImportanceSchema = z.enum(['normal', 'important']);
export type AnnouncementImportance = z.infer<typeof AnnouncementImportanceSchema>;

export const AnnouncementStatusSchema = z.enum(['draft', 'published']);
export type AnnouncementStatus = z.infer<typeof AnnouncementStatusSchema>;

export const AnnouncementSchema = z.object({
  id: z.string().min(1),
  /**
   * Bumped each time the announcement is published or published again on purpose;
   * 0 while it has never been published. Edits in between keep it.
   */
  revision: z.number().int().nonnegative(),
  title: z.string().max(ANNOUNCEMENT_TITLE_MAX_LENGTH),
  body: z.string().max(ANNOUNCEMENT_BODY_MAX_LENGTH),
  bodyFormat: StationDescriptionFormatSchema,
  audience: AnnouncementAudienceSchema,
  importance: AnnouncementImportanceSchema,
  status: AnnouncementStatusSchema,
  /** Epoch milliseconds of the latest publication. */
  publishedAt: z.number().optional(),
  /** Epoch milliseconds after which it is no longer shown. */
  expiresAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Announcement = z.infer<typeof AnnouncementSchema>;

/** What an editor writes; the server keeps the id, revision, status and times. */
export const AnnouncementInputSchema = z.object({
  title: z.string().trim().min(1).max(ANNOUNCEMENT_TITLE_MAX_LENGTH),
  body: z.string().max(ANNOUNCEMENT_BODY_MAX_LENGTH),
  bodyFormat: StationDescriptionFormatSchema.default('markdown'),
  audience: AnnouncementAudienceSchema.default('everyone'),
  importance: AnnouncementImportanceSchema.default('normal'),
  /** Null clears it. */
  expiresAt: z.number().nullable().optional(),
});
export type AnnouncementInput = z.input<typeof AnnouncementInputSchema>;

export const CreateAnnouncementRequestSchema = AnnouncementInputSchema.extend({
  /** Publish at once instead of keeping a draft. */
  publish: z.boolean().optional(),
});
export type CreateAnnouncementRequest = z.input<typeof CreateAnnouncementRequestSchema>;

export const UpdateAnnouncementRequestSchema = AnnouncementInputSchema.extend({
  /** On a published announcement: show it again to everyone who has seen it. */
  notifyAgain: z.boolean().optional(),
});
export type UpdateAnnouncementRequest = z.input<typeof UpdateAnnouncementRequestSchema>;

export const PublishAnnouncementRequestSchema = z.object({
  notifyAgain: z.boolean().optional(),
});
export type PublishAnnouncementRequest = z.input<typeof PublishAnnouncementRequestSchema>;

export const AnnouncementListResponseSchema = z.object({
  success: z.boolean(),
  data: z.array(AnnouncementSchema),
});
export type AnnouncementListResponse = z.infer<typeof AnnouncementListResponseSchema>;

export const AnnouncementResponseSchema = z.object({
  success: z.boolean(),
  data: AnnouncementSchema,
});
export type AnnouncementResponse = z.infer<typeof AnnouncementResponseSchema>;

/** Sent to every client when announcements change; each fetches what it may see. */
export interface AnnouncementsChangedEvent {
  reason: 'published' | 'updated' | 'withdrawn' | 'deleted';
  id: string;
}

/** Who is looking: signed in or not, and with which role. */
export interface AnnouncementViewer {
  signedIn: boolean;
  role: UserRole | null;
}

export function isAnnouncementLive(announcement: Announcement, now: number = Date.now()): boolean {
  return announcement.status === 'published'
    && (announcement.expiresAt === undefined || announcement.expiresAt > now);
}

export function isAnnouncementExpired(announcement: Announcement, now: number = Date.now()): boolean {
  return announcement.expiresAt !== undefined && announcement.expiresAt <= now;
}

export function canViewerSeeAnnouncement(announcement: Announcement, viewer: AnnouncementViewer): boolean {
  switch (announcement.audience) {
    case 'everyone':
      return true;
    case 'signedIn':
      return viewer.signedIn;
    case 'operators':
      return viewer.role !== null && USER_ROLE_LEVEL[viewer.role] >= USER_ROLE_LEVEL[UserRole.OPERATOR];
  }
}

/** The key a client stores once a person has seen this version of the announcement. */
export function announcementSeenKey(announcement: Pick<Announcement, 'id' | 'revision'>): string {
  return `${announcement.id}@${announcement.revision}`;
}
