import { test } from 'node:test';
import assert from 'node:assert';
import { FT8MessageType } from '@tx5dr/contracts';
import {
  calculateGridBearing,
  calculateGridDistance,
  calculateGridPath,
  gridToCoordinates,
} from '../src/callsign/callsign';
import { FT8MessageParser } from '../src/parser/ft8-message-parser';

test('FT8 grid transmission normalization', async (t) => {
  await t.test('CQ messages only include grids for WSJT-X-compatible callsigns', () => {
    const cases = [
      { senderCallsign: 'BG5DRB', grid: 'PL09AA', expected: 'CQ BG5DRB PL09' },
      { senderCallsign: 'BG7KEO/QRP', grid: 'OL62', expected: 'CQ BG7KEO/QRP' },
      { senderCallsign: 'WB9XYZ/A', grid: 'EN34', expected: 'CQ WB9XYZ/A' },
      { senderCallsign: 'G4ABC/P', grid: 'IO91', expected: 'CQ G4ABC/P IO91' },
      { senderCallsign: 'LZ370TL', grid: 'OL32', expected: 'CQ LZ370TL' },
    ];

    for (const { senderCallsign, grid, expected } of cases) {
      const message = FT8MessageParser.generateMessage({
        type: FT8MessageType.CQ,
        senderCallsign,
        grid,
      });

      assert.strictEqual(message, expected);
    }
  });

  await t.test('CALL messages always use a four-character grid', () => {
    const message = FT8MessageParser.generateMessage({
      type: FT8MessageType.CALL,
      senderCallsign: 'BG5DRB',
      targetCallsign: 'BA1ABC',
      grid: 'PL09AA',
    });

    assert.strictEqual(message, 'BA1ABC BG5DRB PL09');
  });
});

function assertCoordinates(
  actual: { lat: number; lon: number } | null,
  expected: { lat: number; lon: number },
): void {
  assert.ok(actual !== null);
  assert.ok(Math.abs(actual.lat - expected.lat) < 1e-9, `lat ${actual.lat} != ${expected.lat}`);
  assert.ok(Math.abs(actual.lon - expected.lon) < 1e-9, `lon ${actual.lon} != ${expected.lon}`);
}

test('grid to coordinates returns the center of the grid cell', async (t) => {
  await t.test('four-character grids return the square center', () => {
    assertCoordinates(gridToCoordinates('OM89'), { lat: 39.5, lon: 117 });
    assertCoordinates(gridToCoordinates('FN31'), { lat: 41.5, lon: -73 });
    assertCoordinates(gridToCoordinates('AA00'), { lat: -89.5, lon: -179 });
    assertCoordinates(gridToCoordinates('RR99'), { lat: 89.5, lon: 179 });
  });

  await t.test('six-character grids return the subsquare center', () => {
    // OM89EV: square origin 116°E 39°N, subsquare E/V at +20′/+52.5′, center +2.5′/+1.25′.
    assertCoordinates(gridToCoordinates('OM89EV'), { lat: 39 + 53.75 / 60, lon: 116 + 22.5 / 60 });
    assertCoordinates(gridToCoordinates('om89ev'), { lat: 39 + 53.75 / 60, lon: 116 + 22.5 / 60 });
    assertCoordinates(gridToCoordinates('PL09AA'), { lat: 29 + 1.25 / 60, lon: 120 + 2.5 / 60 });
    assertCoordinates(gridToCoordinates('PL09XX'), { lat: 30 - 1.25 / 60, lon: 122 - 2.5 / 60 });
  });

  await t.test('eight-character grids return the extended square center', () => {
    // OM89EV45: subsquare origin + 4 × 30″ lon / 5 × 15″ lat, center +15″/+7.5″.
    assertCoordinates(gridToCoordinates('OM89EV45'), {
      lat: 39 + 52.5 / 60 + (5 * 15 + 7.5) / 3600,
      lon: 116 + 20 / 60 + (4 * 30 + 15) / 3600,
    });
  });

  await t.test('finer grids stay inside their coarser grid', () => {
    const cases: Array<[string, string]> = [['OM89', 'OM89EV'], ['PL09', 'PL09XX'], ['OM89EV', 'OM89EV99']];
    for (const [coarse, fine] of cases) {
      const outer = gridToCoordinates(coarse)!;
      const inner = gridToCoordinates(fine)!;
      const lonHalf = coarse.length === 4 ? 1 : 1 / 24;
      const latHalf = coarse.length === 4 ? 0.5 : 1 / 48;
      assert.ok(Math.abs(inner.lon - outer.lon) < lonHalf, `${fine} lon outside ${coarse}`);
      assert.ok(Math.abs(inner.lat - outer.lat) < latHalf, `${fine} lat outside ${coarse}`);
    }
  });

  await t.test('ignores a dangling odd character', () => {
    assert.deepStrictEqual(gridToCoordinates('OM89E'), gridToCoordinates('OM89'));
    assert.deepStrictEqual(gridToCoordinates('OM89EV4'), gridToCoordinates('OM89EV'));
  });

  await t.test('rejects short or invalid grids', () => {
    assert.strictEqual(gridToCoordinates(''), null);
    assert.strictEqual(gridToCoordinates('OM'), null);
    assert.strictEqual(gridToCoordinates('SM89'), null);
    assert.strictEqual(gridToCoordinates('OM8X'), null);
    assert.strictEqual(gridToCoordinates('OM89EZ'), null);
    assert.strictEqual(gridToCoordinates('OM89EVAB'), null);
  });
});

test('grid distance and bearing calculations', async (t) => {
  await t.test('returns a zero-distance path for the same grid', () => {
    const distance = calculateGridDistance('FN31', 'FN31');
    const bearing = calculateGridBearing('FN31', 'FN31');
    const path = calculateGridPath('FN31', 'FN31');

    assert.ok(distance !== null);
    assert.ok(distance < 1);
    assert.strictEqual(bearing, 0);
    assert.ok(path !== null);
    assert.ok(path.distanceKm < 1);
    assert.strictEqual(path.bearingDegrees, 0);
  });

  await t.test('calculates initial true bearing between known grids', () => {
    const eastChinaToJapan = calculateGridBearing('PL09', 'PM95');
    const newYorkToLondon = calculateGridBearing('FN31', 'IO91');

    assert.ok(eastChinaToJapan !== null);
    assert.ok(eastChinaToJapan >= 60 && eastChinaToJapan <= 68);
    assert.ok(newYorkToLondon !== null);
    assert.ok(newYorkToLondon >= 48 && newYorkToLondon <= 56);
  });

  await t.test('uses subsquare centers for six-character grids', () => {
    // Neighbouring subsquares are one subsquare width apart: 5′ of longitude at ~40°N.
    const distance = calculateGridDistance('OM89EV', 'OM89FV');
    assert.ok(distance !== null);
    assert.ok(Math.abs(distance - 7.1) < 0.1, `distance ${distance}`);
    const bearing = calculateGridBearing('OM89EV', 'OM89FV');
    assert.ok(bearing !== null);
    assert.ok(Math.abs(bearing - 90) < 0.1, `bearing ${bearing}`);
  });

  await t.test('returns null for invalid or empty grids', () => {
    assert.strictEqual(calculateGridBearing('', 'PM95'), null);
    assert.strictEqual(calculateGridBearing('ZZ99', 'PM95'), null);
    assert.strictEqual(calculateGridPath('PL09', 'PM9X'), null);
  });

  await t.test('normalizes bearing to 0-359 degrees', () => {
    const bearing = calculateGridBearing('PM95', 'PL09');

    assert.ok(bearing !== null);
    assert.ok(bearing >= 0 && bearing < 360);
  });
});
