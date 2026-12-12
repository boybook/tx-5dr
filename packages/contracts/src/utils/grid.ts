const GRID_WHITESPACE_REGEX = /\s+/g;
const FOUR_CHARACTER_GRID_REGEX = /^[A-R]{2}[0-9]{2}$/;
const TWO_CHARACTER_GRID_REGEX = /^[A-R]{2}$/;

export function sanitizeGridInput(grid?: string | null): string {
  if (!grid) {
    return '';
  }

  return grid.toUpperCase().replace(GRID_WHITESPACE_REGEX, '');
}

export function getFourCharacterGrid(grid?: string | null): string | undefined {
  const normalized = sanitizeGridInput(grid);
  if (normalized.length < 4) {
    return undefined;
  }

  const fourCharacterGrid = normalized.slice(0, 4);
  return FOUR_CHARACTER_GRID_REGEX.test(fourCharacterGrid) ? fourCharacterGrid : undefined;
}

export function getTwoCharacterGrid(grid?: string | null): string | undefined {
  const normalized = sanitizeGridInput(grid);
  if (normalized.length < 2) {
    return undefined;
  }

  const twoCharacterGrid = normalized.slice(0, 2);
  return TWO_CHARACTER_GRID_REGEX.test(twoCharacterGrid) ? twoCharacterGrid : undefined;
}

export interface GridBounds {
  lonMin: number;
  lonMax: number;
  latMin: number;
  latMax: number;
  centerLon: number;
  centerLat: number;
}

export function getGridBounds(grid?: string | null): GridBounds | null {
  const normalized = sanitizeGridInput(grid);
  if (normalized.length < 2) {
    return null;
  }

  const lonField = normalized.charCodeAt(0) - 65;
  const latField = normalized.charCodeAt(1) - 65;

  if (lonField < 0 || lonField > 17 || latField < 0 || latField > 17) {
    return null;
  }

  let lonMin = lonField * 20 - 180;
  let lonMax = lonMin + 20;
  let latMin = latField * 10 - 90;
  let latMax = latMin + 10;

  if (normalized.length >= 4) {
    const lonSquare = Number.parseInt(normalized[2], 10);
    const latSquare = Number.parseInt(normalized[3], 10);
    if (!Number.isFinite(lonSquare) || !Number.isFinite(latSquare)) {
      return null;
    }

    lonMin += lonSquare * 2;
    lonMax = lonMin + 2;
    latMin += latSquare;
    latMax = latMin + 1;
  }

  if (normalized.length >= 6) {
    const lonSub = normalized.charCodeAt(4) - 65;
    const latSub = normalized.charCodeAt(5) - 65;
    if (lonSub < 0 || lonSub > 23 || latSub < 0 || latSub > 23) {
      return null;
    }

    lonMin += lonSub * (2 / 24);
    lonMax = lonMin + (2 / 24);
    latMin += latSub * (1 / 24);
    latMax = latMin + (1 / 24);
  }

  if (normalized.length >= 8) {
    // Extended square: 10 × 10 digits inside a subsquare (30″ × 15″).
    const lonExt = Number.parseInt(normalized[6], 10);
    const latExt = Number.parseInt(normalized[7], 10);
    if (!Number.isFinite(lonExt) || !Number.isFinite(latExt)) {
      return null;
    }

    lonMin += lonExt * (2 / 240);
    lonMax = lonMin + (2 / 240);
    latMin += latExt * (1 / 240);
    latMax = latMin + (1 / 240);
  }

  return {
    lonMin,
    lonMax,
    latMin,
    latMax,
    centerLon: (lonMin + lonMax) / 2,
    centerLat: (latMin + latMax) / 2,
  };
}

export type GridLength = 4 | 6 | 8;

const LETTERS_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWX';

/**
 * Encodes a position as a Maidenhead locator of 4, 6 or 8 characters: field (20° × 10°),
 * square (2° × 1°), subsquare (5′ × 2.5′) and extended square (30″ × 15″).
 * Returns undefined for coordinates out of range.
 */
export function coordinatesToGrid(latitude: number, longitude: number, length: GridLength = 6): string | undefined {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return undefined;

  // The north pole and the antimeridian belong to the last cell, not one past it.
  const lon = Math.min(longitude + 180, 360 - 1e-9);
  const lat = Math.min(latitude + 90, 180 - 1e-9);

  const lonField = Math.floor(lon / 20);
  const latField = Math.floor(lat / 10);
  const lonSquare = Math.floor((lon % 20) / 2);
  const latSquare = Math.floor(lat % 10);
  let grid = LETTERS_UPPER[lonField] + LETTERS_UPPER[latField] + lonSquare + latSquare;
  if (length === 4) return grid;

  const lonSubFraction = ((lon % 2) / 2) * 24;
  const latSubFraction = (lat % 1) * 24;
  const lonSub = Math.floor(lonSubFraction);
  const latSub = Math.floor(latSubFraction);
  grid += LETTERS_UPPER[lonSub] + LETTERS_UPPER[latSub];
  if (length === 6) return grid;

  grid += String(Math.floor((lonSubFraction - lonSub) * 10)) + String(Math.floor((latSubFraction - latSub) * 10));
  return grid;
}

/**
 * The locator length that does not claim more than a position fix knows: an extended
 * square is about 900 m × 460 m at the equator, a subsquare about 9 km × 4.6 km.
 */
export function gridLengthForAccuracy(accuracyMeters?: number | null): GridLength {
  if (accuracyMeters == null || !Number.isFinite(accuracyMeters)) return 6;
  if (accuracyMeters <= 500) return 8;
  if (accuracyMeters <= 5000) return 6;
  return 4;
}

/** Whether the locator's cell contains the position (edges included). */
export function gridContainsCoordinates(grid: string | null | undefined, latitude: number, longitude: number): boolean {
  const bounds = getGridBounds(grid);
  if (!bounds) return false;
  const epsilon = 1e-9;
  return latitude >= bounds.latMin - epsilon && latitude <= bounds.latMax + epsilon
    && longitude >= bounds.lonMin - epsilon && longitude <= bounds.lonMax + epsilon;
}
