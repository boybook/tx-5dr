import type { MeterProfile, MeterProfileMatchContext, MeterReadContext, MeterData } from '../types.js';

/**
 * Xiegu (X6100 / X6200 / G90 / X5105) meter profile.
 *
 * ## Why this profile exists
 *
 * Xiegu radios report the ALC meter with the opposite polarity to almost every
 * other rig: the number is *headroom*, not compression.  A high number means the
 * ALC is doing nothing (clean); a low number means the ALC is clamping down on an
 * overdriven signal.
 *
 * Two independent confirmations:
 *
 *  1. Xiegu's own GUI shows that number unchanged, which is why the community
 *     rule for the X6100 is "aim for 90-100", and why "100 ALC" on an X6100 is
 *     the same as "0 ALC" on an Icom or Yaesu.
 *  2. The community GUI (`x6100_gui/src/tx_info.c`) has to invert the value it
 *     receives from the baseband before drawing a conventional ALC bar:
 *
 *         void tx_info_update(float p, float s, float a) {
 *             a = 10.f - a;      // 10 = no ALC action, 0 = full ALC action
 *
 * ## The raw CI-V scale (measured against an X6100 over Hamlib 4.7.2)
 *
 * CI-V `0x15 0x13` ("Get ALC-Meter", Xiegu CI-V reference v1.0) answers with a
 * BCD number in 0000..0255 = 0..100 % *headroom*:
 *
 *  - idle, and while transmitting a clean carrier / clean data-mode drive:
 *    raw `0255` (100 % headroom, ALC not acting)
 *  - the meter only starts to fall once the operator overdrives the radio
 *    (ALC action), i.e. the value drops *below* 0255.
 *
 * Hamlib's `icom_get_level()` feeds that raw value through
 * `icom_default_alc_cal`, which `xiegu.c` does **not** override: raw 0..120 maps
 * linearly to 0..1 and everything above 120 clamps to 1.0.  So the Hamlib level
 * we get here is not the radio's on-screen scale — it saturates at 47 % of it
 * (raw 120) and reports 1.0 for every clean reading.
 *
 * ## What this profile does
 *
 *  - `percent` is reported in the conventional polarity used by the rest of
 *    TX-5DR and by the web meter: `(1 - headroom) * 100`, i.e. 0 = clean,
 *    100 = full ALC action.  The meter UI (amber above 80 %, "reached or
 *    exceeded 100 %. Reduce the master gain") then reads correctly without any
 *    frontend change.
 *  - `alert` fires only when the ALC is acting hard (`ALERT_AT_ACTION`).
 *  - A non-finite level (NaN, ±Infinity) is reported as `null` rather than being
 *    clamped to "full compression", which used to raise a bogus alert.
 *
 * Everything else (S-meter, SWR, power) still comes from the default Hamlib
 * profile: only the ALC polarity differs on these radios.
 *
 * Known limitation: `manufacturer`/`modelName` come from Hamlib's rig metadata,
 * which is only populated in serial mode.  In rigctld/network mode
 * `manufacturer` is `null`, so this profile does not match and those rigs fall
 * back to the default Hamlib profile.
 */

/** Xiegu models this profile has evidence for (X108G is deliberately excluded). */
const XIEGU_MODELS = new Set(['X6100', 'X6200', 'G90', 'X5105']);

/**
 * Fraction of ALC *action* at which the operator is compressing hard enough to
 * be worth a warning: 0.5 means `percent` >= 50 (headroom below 50 % of what
 * Hamlib reports, i.e. raw < 60 on the CI-V scale).  A properly driven Xiegu
 * sits at 0255 / level 1.0, so this stays quiet while clean and still flags a
 * real overdrive.  It is a policy knob, not a protocol constant.
 */
const ALERT_AT_ACTION = 0.5;

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Convert a Xiegu rig's Hamlib ALC level into a conventional reading.
 * Exported for the unit tests.
 *
 * @param level Hamlib `getLevel('ALC')` result, normalised 0..1 where 1 = clean.
 * @returns `percent` is conventional ALC action (0 = clean, 100 = full);
 *          `alert` reports real ALC compression.  Returns `null` when the
 *          level is not a finite number.
 */
export function xieguAlcReading(level: number): {
  raw: number;
  percent: number;
  alert: boolean;
  unit: 'percent';
} | null {
  if (!Number.isFinite(level)) return null;

  const headroom = clamp01(level);     // 1 = no ALC action, 0 = full ALC action
  const action = 1 - headroom;         // conventional ALC action, 0..1
  return {
    raw: Math.round(headroom * 255),
    percent: Math.round(action * 1000) / 10,  // conventional: 0 = clean, 100 = full
    alert: action >= ALERT_AT_ACTION,
    unit: 'percent',
  };
}

/**
 * Per-connection heuristic for serial X6100 with CAT PTT only (#135).
 * OpenX6X00 reports ALC action (CI-V 0..120), zero in RX. Stock reports
 * headroom, saturated at 1 in RX. Neither endpoint identifies a firmware.
 * Run inside the existing serial I/O task; never enqueue a nested PTT poll.
 */
export function createX6100AlcProfile(readPtt: () => Promise<boolean>): MeterProfile {
  let previous: number | null = null;
  let consecutive = 0;
  let remaining = 10;
  let direct = false;

  async function confirmedRx(): Promise<boolean> {
    try {
      return (await readPtt()) === false;
    } catch {
      return false;
    }
  }

  return {
    ...xieguProfile,
    name: 'x6100-auto-alc',
    label: 'X6100 - RX-calibrated ALC polarity',
    async readAlc(ctx: MeterReadContext): Promise<MeterData['alc']> {
      const probing = remaining > 0;
      const rxBefore = probing && await confirmedRx();
      const level = await ctx.getLevel('ALC');

      if (probing) {
        remaining--;
        if (rxBefore && (level === 0 || level === 1) && await confirmedRx()) {
          consecutive = previous === level ? consecutive + 1 : 1;
          previous = level;
          if (consecutive >= 3) {
            direct = level === 0;
            remaining = 0;
          } else if (level === 0 && remaining > 0) {
            // Avoid a spurious full-compression alarm during RX calibration.
            return null;
          }
        } else {
          previous = null;
          consecutive = 0;
        }
      }

      if (level === null || !Number.isFinite(level)) return null;
      if (!direct) return xieguAlcReading(level);
      const action = clamp01(level);
      return {
        raw: Math.round(action * 120),
        percent: Math.round(action * 1000) / 10,
        alert: action >= ALERT_AT_ACTION,
        unit: 'percent',
      };
    },
  };
}

export const xieguProfile: MeterProfile = {
  name: 'xiegu-inverted-alc',
  label: 'Xiegu (X6100/X6200/G90/X5105) - ALC polarity inverted',
  priority: 20,

  matches(ctx: MeterProfileMatchContext): boolean {
    if (!ctx.supportedLevels.has('ALC')) return false;
    // Network/rigctld mode leaves manufacturer null -> no match (known limitation).
    if ((ctx.manufacturer ?? '').trim().toLowerCase() !== 'xiegu') return false;
    return XIEGU_MODELS.has((ctx.modelName ?? '').trim().toUpperCase());
  },

  async readAlc(ctx: MeterReadContext): Promise<MeterData['alc']> {
    const level = await ctx.getLevel('ALC');
    if (level === null) return null;
    return xieguAlcReading(level);
  },
};
