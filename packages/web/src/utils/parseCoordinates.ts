/**
 * Reads a position out of what people paste: decimal degrees ("39.9042, 116.4074"),
 * degrees-minutes-seconds with hemisphere letters (39°54'15"N 116°24'27"E, also with
 * 北纬/东经), a geo: URI, or a map link from Google, Apple or OpenStreetMap. Latitude
 * comes first unless hemisphere letters say otherwise.
 */
export interface ParsedCoordinates {
  latitude: number;
  longitude: number;
}

const URL_PATTERNS: RegExp[] = [
  /[?&]mlat=(-?\d+(?:\.\d+)?)&mlon=(-?\d+(?:\.\d+)?)/i,
  /#map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/i,
  /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
  /[?&](?:q|ll|sll|query|center|daddr|coordinate)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i,
  /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i,
];

const NUMBER = String.raw`(\d{1,3}(?:\.\d+)?)`;
const DMS_TAIL = String.raw`(?:\s*°\s*(?:(\d{1,2}(?:\.\d+)?)\s*'\s*)?(?:(\d{1,2}(?:\.\d+)?)\s*"\s*)?)?`;
const LEADING = new RegExp(String.raw`([NSEW])\s*${NUMBER}${DMS_TAIL}`, 'gi');
const TRAILING = new RegExp(String.raw`${NUMBER}${DMS_TAIL}\s*([NSEW])(?![A-Z])`, 'gi');
const SIGNED = new RegExp(String.raw`(-?\d{1,3}(?:\.\d+)?)${DMS_TAIL}`, 'g');

interface Part {
  value: number;
  hemisphere?: string;
}

// Chinese and Japanese hemisphere words and degree/minute/second marks, escaped because
// they are input to read, not text to show: 北纬 北緯 南纬 南緯 东经 東経 東經 西经 西経 西經 度 分 秒.
const HEMISPHERE_WORDS: Array<[RegExp, string]> = [
  [/\u5317[\u7eac\u7def]/g, 'N'],
  [/\u5357[\u7eac\u7def]/g, 'S'],
  [/[\u4e1c\u6771][\u7ecf\u7d4c\u7d93]/g, 'E'],
  [/\u897f[\u7ecf\u7d4c\u7d93]/g, 'W'],
];

function normalize(text: string): string {
  let normalized = text.trim();
  for (const [pattern, letter] of HEMISPHERE_WORDS) normalized = normalized.replace(pattern, letter);
  return normalized
    .replace(/[º˚\u5ea6]/g, '°')
    .replace(/[′’‘\u5206]/g, "'")
    .replace(/[″”“\u79d2]|''/g, '"');
}

function toDegrees(degrees: string, minutes?: string, seconds?: string): number {
  const sign = degrees.startsWith('-') ? -1 : 1;
  const magnitude = Math.abs(Number(degrees)) + Number(minutes ?? 0) / 60 + Number(seconds ?? 0) / 3600;
  return sign * magnitude;
}

function collect(pattern: RegExp, text: string, hemisphereGroup: 'first' | 'last' | 'none'): Part[] {
  const parts: Part[] = [];
  for (const match of text.matchAll(pattern)) {
    if (hemisphereGroup === 'first') {
      parts.push({ hemisphere: match[1].toUpperCase(), value: toDegrees(match[2], match[3], match[4]) });
    } else if (hemisphereGroup === 'last') {
      parts.push({ hemisphere: match[4].toUpperCase(), value: toDegrees(match[1], match[2], match[3]) });
    } else {
      parts.push({ value: toDegrees(match[1], match[2], match[3]) });
    }
  }
  return parts;
}

function fromParts(parts: Part[]): ParsedCoordinates | null {
  if (parts.length !== 2) return null;
  let latitude: number | undefined;
  let longitude: number | undefined;

  if (parts.every(part => part.hemisphere)) {
    for (const { hemisphere, value } of parts) {
      if (hemisphere === 'N' || hemisphere === 'S') {
        if (latitude !== undefined) return null;
        latitude = hemisphere === 'S' ? -value : value;
      } else {
        if (longitude !== undefined) return null;
        longitude = hemisphere === 'W' ? -value : value;
      }
    }
  } else {
    [latitude, longitude] = [parts[0].value, parts[1].value];
  }

  return validated(latitude, longitude);
}

function validated(latitude?: number, longitude?: number): ParsedCoordinates | null {
  if (latitude === undefined || longitude === undefined) return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude: roundCoordinate(latitude), longitude: roundCoordinate(longitude) };
}

/** Six decimals: about 0.1 m, finer than any position fix. */
export function roundCoordinate(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export function parseCoordinates(input: string): ParsedCoordinates | null {
  const text = normalize(input);
  if (!text) return null;

  if (/^(?:https?:\/\/|geo:)/i.test(text)) {
    for (const pattern of URL_PATTERNS) {
      const match = text.match(pattern);
      if (match) return validated(Number(match[1]), Number(match[2]));
    }
    return null;
  }

  if (/[NSEW]/i.test(text)) {
    return fromParts(collect(LEADING, text, 'first')) ?? fromParts(collect(TRAILING, text, 'last'));
  }
  return fromParts(collect(SIGNED, text, 'none'));
}

export function formatCoordinates(latitude: number, longitude: number): string {
  return `${roundCoordinate(latitude).toFixed(6)}, ${roundCoordinate(longitude).toFixed(6)}`;
}
