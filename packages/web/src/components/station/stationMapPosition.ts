import { getGridBounds, type StationQth } from '@tx5dr/contracts';

export interface StationMapPosition {
  lat: number;
  lng: number;
  /** True when only the grid is known and the point is its centre. */
  approximate: boolean;
}

/**
 * Where to put the station on a map: its coordinates when the viewer may see them,
 * otherwise the centre of its grid (visitors get a 6-character grid at most, see
 * toPublicStationInfo).
 */
export function getStationMapPosition(qth: StationQth | undefined | null): StationMapPosition | null {
  if (qth?.latitude != null && qth.longitude != null) {
    return { lat: qth.latitude, lng: qth.longitude, approximate: false };
  }
  const bounds = getGridBounds(qth?.grid);
  if (!bounds) return null;
  return { lat: bounds.centerLat, lng: bounds.centerLon, approximate: true };
}
