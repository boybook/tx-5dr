import { z } from 'zod';
import { coordinatesToGrid, sanitizeGridInput } from '../utils/grid.js';

export const StationQthSchema = z.object({
  /** Maidenhead grid locator, e.g. "PM01" or "PM01RP" */
  grid: z
    .string()
    .regex(/^[A-Ra-r]{2}[0-9]{2}([A-Xa-x]{2}([0-9]{2})?)?$/, 'Invalid Maidenhead grid locator')
    .transform((s) => s.toUpperCase())
    .optional()
    .or(z.literal('')),
  /** Human-readable location name, e.g. "Haidian, Beijing" */
  location: z.string().max(100).optional(),
  /** Precise latitude (overrides the grid-derived center); only editors see it unless `publicPrecise` */
  latitude: z.number().min(-90).max(90).optional(),
  /** Precise longitude (overrides the grid-derived center); only editors see it unless `publicPrecise` */
  longitude: z.number().min(-180).max(180).optional(),
  /** Where the coordinates came from: this device's position fix, the map, or typed/pasted text */
  source: z.enum(['device', 'map', 'manual']).optional(),
  /** Radius of the position fix in metres, when the source reported one */
  accuracy: z.number().nonnegative().optional(),
  /**
   * Show the precise position to everyone. Off by default: people who cannot edit the
   * station profile then see no coordinates and at most a 6-character grid.
   */
  publicPrecise: z.boolean().optional(),
});

/** Longest description accepted, in characters: room for a styled HTML page. */
export const STATION_DESCRIPTION_MAX_LENGTH = 65536;

export const StationDescriptionFormatSchema = z.enum(['markdown', 'html']);
export type StationDescriptionFormat = z.infer<typeof StationDescriptionFormatSchema>;

/**
 * Public station profile shown to clients and exposed through plugin settings.
 * It contains optional display identity, callsign, description (Markdown or HTML) and QTH
 * coordinates/grid; it never contains authentication or radio credentials.
 */
export const StationInfoSchema = z.object({
  /** Station display name, e.g. "BG7XXX Remote Station" */
  name: z.string().max(100).optional(),
  /** Owner callsign, e.g. "BG7XXX" */
  callsign: z.string().max(20).optional(),
  /** Introduction of the station (antenna, power, radio model, etc.), in `descriptionFormat`. */
  description: z.string().max(STATION_DESCRIPTION_MAX_LENGTH).optional(),
  /**
   * How `description` is written; Markdown when absent. HTML is a whole page, scripts
   * included, and clients show it only inside a sandboxed frame with no origin.
   */
  descriptionFormat: StationDescriptionFormatSchema.optional(),
  /** Station QTH location */
  qth: StationQthSchema.optional(),
});

export type StationQth = z.infer<typeof StationQthSchema>;
export type StationInfo = z.infer<typeof StationInfoSchema>;

/** Grid length shown to people who may not see the precise position (about 9 km × 4.6 km). */
export const PUBLIC_STATION_GRID_LENGTH = 6;

/**
 * The station profile for someone who cannot edit it. Unless the administrator made the
 * position public, the coordinates and how they were found are left out and the grid is
 * cut to 6 characters; a grid is derived from the coordinates when none was entered, so
 * the map still has an area to show. The place name is always shown: it is free text the
 * administrator wrote for visitors.
 */
export function toPublicStationInfo(info: StationInfo): StationInfo {
  const qth = info.qth;
  if (!qth || qth.publicPrecise) return info;

  const { latitude, longitude, source: _source, accuracy: _accuracy, ...rest } = qth;
  let grid = sanitizeGridInput(rest.grid);
  if (!grid && latitude != null && longitude != null) {
    grid = coordinatesToGrid(latitude, longitude, PUBLIC_STATION_GRID_LENGTH) ?? '';
  }
  return {
    ...info,
    qth: {
      ...rest,
      grid: grid ? grid.slice(0, PUBLIC_STATION_GRID_LENGTH) : rest.grid,
    },
  };
}

export const UpdateStationInfoRequestSchema = StationInfoSchema;
export type UpdateStationInfoRequest = StationInfo;

export const StationInfoResponseSchema = z.object({
  success: z.boolean(),
  data: StationInfoSchema,
});
export type StationInfoResponse = z.infer<typeof StationInfoResponseSchema>;
