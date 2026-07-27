import { getBandFromFrequency } from '@tx5dr/core';
import { formatFrequencyMHz } from '@tx5dr/core';

/**
 * The band the station is on, as the live map follows it. Bands are derived
 * from the frequency on this side, so the radio's state and the decodes'
 * slot context compare the same way whatever labels the server used.
 */
export interface StationBand {
  frequency: number;
  /** Amateur band (`20m`), or undefined outside the band plan. */
  band?: string;
  /** What the map tells the user: the band, or the frequency in MHz. */
  label: string;
  /** Equal for two frequencies on the same band. */
  key: string;
}

export function toStationBand(frequency: number): StationBand {
  const resolved = getBandFromFrequency(frequency);
  const band = resolved && resolved !== 'Unknown' ? resolved : undefined;
  const mhz = `${formatFrequencyMHz(frequency)} MHz`;
  return {
    frequency,
    band,
    label: band ?? mhz,
    // Outside the band plan, frequencies within 100 kHz count as the same place.
    key: band ?? `~${Math.round(frequency / 100_000)}`,
  };
}

/** A decode slot heard on another band than the station is on now (both known). */
export function isOtherBand(station: StationBand | null, slotFrequency: number | undefined): boolean {
  if (!station || slotFrequency === undefined || !(slotFrequency > 0)) return false;
  return toStationBand(slotFrequency).key !== station.key;
}
