import { describe, expect, it } from 'vitest';
import { formatCoordinates, parseCoordinates } from '../parseCoordinates';

const BEIJING = { latitude: 39.9042, longitude: 116.4074 };

describe('parseCoordinates', () => {
  it.each([
    '39.9042, 116.4074',
    '39.9042 116.4074',
    '  39.9042,116.4074  ',
    '39.9042N 116.4074E',
    'N39.9042 E116.4074',
    'E116.4074 N39.9042',
    '\u5317\u7eac39.9042 \u4e1c\u7ecf116.4074', // 北纬 … 东经 …
  ])('reads decimal degrees from %s', (text) => {
    expect(parseCoordinates(text)).toEqual(BEIJING);
  });

  it('reads signed decimal degrees', () => {
    expect(parseCoordinates('-33.8688, -70.6693')).toEqual({ latitude: -33.8688, longitude: -70.6693 });
    expect(parseCoordinates('33.8688S 70.6693W')).toEqual({ latitude: -33.8688, longitude: -70.6693 });
  });

  it('reads degrees, minutes and seconds', () => {
    const parsed = parseCoordinates(`39°54'15.1"N 116°24'26.6"E`);
    expect(parsed?.latitude).toBeCloseTo(39.904194, 5);
    expect(parsed?.longitude).toBeCloseTo(116.407389, 5);
    // 北纬39度54分15.1秒 东经116度24分26.6秒
    expect(parseCoordinates('\u5317\u7eac39\u5ea654\u520615.1\u79d2 \u4e1c\u7ecf116\u5ea624\u520626.6\u79d2')).toEqual(parsed);
    expect(parseCoordinates(`41° 42′ 53″ N, 72° 43′ 38″ W`)?.longitude).toBeCloseTo(-72.727222, 5);
  });

  it.each([
    'https://www.google.com/maps/place/Beijing/@39.9042,116.4074,12z/data=x',
    'https://maps.apple.com/?ll=39.9042,116.4074&q=Pin',
    'https://www.openstreetmap.org/?mlat=39.9042&mlon=116.4074#map=12/39.9/116.4',
    'https://www.openstreetmap.org/#map=12/39.9042/116.4074',
    'https://www.google.com/maps?q=39.9042%2C116.4074',
    'geo:39.9042,116.4074?z=12',
  ])('reads map link %s', (link) => {
    expect(parseCoordinates(link)).toEqual(BEIJING);
  });

  it.each(['', 'Beijing', '39.9042', '95, 10', '10, 190', '1, 2, 3', 'N39 N40', 'https://example.com/'])(
    'rejects %s',
    (text) => {
      expect(parseCoordinates(text)).toBeNull();
    },
  );
});

describe('formatCoordinates', () => {
  it('writes six decimals', () => {
    expect(formatCoordinates(39.9042, 116.4074)).toBe('39.904200, 116.407400');
  });
});
