import { test } from 'node:test';
import assert from 'node:assert';
import { formatFrequencyMHz, parseFrequencyMHzToHz } from '../src/utils/frequencyMHz.js';

test('frequency formatting', async (t) => {
  await t.test('formatFrequencyMHz pads to three decimals when fewer', () => {
    assert.strictEqual(formatFrequencyMHz(145_000_000), '145.000');
    assert.strictEqual(formatFrequencyMHz(7_000_000), '7.000');
    assert.strictEqual(formatFrequencyMHz(146_520_000), '146.520');
    assert.strictEqual(formatFrequencyMHz(1_000_000), '1.000');
  });

  await t.test('formatFrequencyMHz keeps exactly three decimals at 1 kHz granularity', () => {
    assert.strictEqual(formatFrequencyMHz(145_895_000), '145.895');
    assert.strictEqual(formatFrequencyMHz(14_074_000), '14.074');
  });

  await t.test('formatFrequencyMHz preserves all significant digits beyond three', () => {
    // 145.89525 MHz — would be truncated to 145.895 by toFixed(3)
    assert.strictEqual(formatFrequencyMHz(145_895_250), '145.89525');
    // 50.125625 MHz
    assert.strictEqual(formatFrequencyMHz(50_125_625), '50.125625');
    // 10.000005 MHz (5 Hz)
    assert.strictEqual(formatFrequencyMHz(10_000_005), '10.000005');
  });

  await t.test('formatFrequencyMHz handles sub-MHz frequencies', () => {
    assert.strictEqual(formatFrequencyMHz(1_000), '0.001');
    assert.strictEqual(formatFrequencyMHz(1_500_000), '1.500');
  });

  await t.test('formatFrequencyMHz handles zero and non-finite values', () => {
    assert.strictEqual(formatFrequencyMHz(0), '0.000');
    assert.strictEqual(formatFrequencyMHz(NaN), '');
    assert.strictEqual(formatFrequencyMHz(Infinity), '');
  });

  await t.test('parseFrequencyMHzToHz preserves FAX dial frequencies below 1 kHz precision', () => {
    assert.strictEqual(formatFrequencyMHz(4_233_100), '4.2331');
    assert.strictEqual(parseFrequencyMHzToHz('4.2331'), 4_233_100);
  });

  await t.test('parseFrequencyMHzToHz supports six decimal places for 1 Hz resolution', () => {
    assert.strictEqual(formatFrequencyMHz(14_230_001), '14.230001');
    assert.strictEqual(parseFrequencyMHzToHz('14.230001'), 14_230_001);
  });

  await t.test('parseFrequencyMHzToHz keeps three-decimal formatting when no extra precision is needed', () => {
    assert.strictEqual(formatFrequencyMHz(14_230_000), '14.230');
    assert.strictEqual(formatFrequencyMHz(14_230_000, 0), '14.23');
  });

  await t.test('parseFrequencyMHzToHz rounds input to canonical integer Hz', () => {
    assert.strictEqual(parseFrequencyMHzToHz('14.2300006'), 14_230_001);
    assert.strictEqual(formatFrequencyMHz(14_230_000.6), '14.230001');
  });

  await t.test('parseFrequencyMHzToHz rejects empty, non-numeric, and non-positive values', () => {
    assert.strictEqual(parseFrequencyMHzToHz(''), null);
    assert.strictEqual(parseFrequencyMHzToHz('14.23 MHz'), null);
    assert.strictEqual(parseFrequencyMHzToHz('0'), null);
    assert.strictEqual(parseFrequencyMHzToHz('-1'), null);
  });
});
