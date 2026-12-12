import { describe, expect, it } from 'vitest';
import {
  buildSpectrumThemeColorLut,
  DEFAULT_SPECTRUM_THEME_ID,
  getSafeSpectrumThemeCurve,
  getSpectrumTheme,
  getSpectrumThemePreviewGradient,
  normalizeSpectrumThemeId,
  SPECTRUM_THEME_IDS,
} from './spectrumThemes';

describe('spectrumThemes', () => {
  it('keeps noise subdued and weak traces visible in each audio palette', () => {
    for (const id of SPECTRUM_THEME_IDS) {
      const lut = buildSpectrumThemeColorLut(id, true);
      const luma = (level: number) => {
        const i = level * 4;
        return 0.2126 * lut[i] + 0.7152 * lut[i + 1] + 0.0722 * lut[i + 2];
      };
      // Keep a visible gradient through the noise floor, without letting
      // ordinary variations compete with a weak trace.
      expect(luma(24) - luma(0), id).toBeGreaterThan(1.5);
      expect(luma(56) - luma(24), id).toBeGreaterThan(1.5);
      expect(luma(56), id).toBeLessThan(35);
      expect(luma(88) - luma(56), id).toBeGreaterThan(100);
      expect(luma(112), id).toBeGreaterThan(150);
      expect(lut.slice(208 * 4, 208 * 4 + 3), id).not.toEqual(lut.slice(-4, -1));
    }
  });

  it('uses the same calibrated scale for both Turbo themes', () => {
    expect(buildSpectrumThemeColorLut('openwebrx-turbo', true)).toEqual(buildSpectrumThemeColorLut('sdrpp-turbo', true));
  });

  it('interpolates every gray level and both sides of interior color stops', () => {
    const gray = buildSpectrumThemeColorLut('gray-hot');
    for (let i = 0; i < 256; i++) {
      expect(Array.from(gray.subarray(i * 4, i * 4 + 4))).toEqual([i, i, i, 255]);
    }
    const amber = buildSpectrumThemeColorLut('amber');
    expect(Array.from(amber.subarray(32 * 4, 32 * 4 + 3))).toEqual([30, 13, 0]);
    expect(Array.from(amber.subarray(96 * 4, 96 * 4 + 3))).toEqual([109, 50, 4]);
  });

  it('preserves palettes already sampled at 256 positions', () => {
    for (const id of SPECTRUM_THEME_IDS) {
      const { stops } = getSpectrumTheme(id);
      if (stops.length === 256) {
        expect(Array.from(buildSpectrumThemeColorLut(id))).toEqual(stops.flatMap(s => [...s.color, 255]));
      }
    }
  });

  it('builds a 256-step RGBA lookup table for every theme', () => {
    for (const themeId of SPECTRUM_THEME_IDS) {
      const lut = buildSpectrumThemeColorLut(themeId);
      expect(lut).toHaveLength(256 * 4);

      for (let index = 3; index < lut.length; index += 4) {
        expect(lut[index]).toBe(255);
      }
    }
  });

  it('keeps the classic endpoints compatible with the previous hard-coded palette', () => {
    const lut = buildSpectrumThemeColorLut('classic');

    expect(Array.from(lut.slice(0, 4))).toEqual([0, 0, 0x20, 255]);
    expect(Array.from(lut.slice(lut.length - 4))).toEqual([0x4a, 0, 0, 255]);
  });

  it('matches WSJT-X source palette endpoints', () => {
    expect(Array.from(buildSpectrumThemeColorLut('wsjtx-default').slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(buildSpectrumThemeColorLut('wsjtx-default').slice(-4))).toEqual([255, 51, 0, 255]);
    expect(Array.from(buildSpectrumThemeColorLut('wsjtx-sunburst').slice(-4))).toEqual([255, 255, 255, 255]);
  });

  it('uses Google Turbo endpoints for OpenWebRX and SDR++ Turbo themes', () => {
    expect(Array.from(buildSpectrumThemeColorLut('openwebrx-turbo').slice(0, 4))).toEqual([0x30, 0x12, 0x3b, 255]);
    expect(Array.from(buildSpectrumThemeColorLut('openwebrx-turbo').slice(-4))).toEqual([0x7a, 0x04, 0x03, 255]);
    expect(Array.from(buildSpectrumThemeColorLut('sdrpp-turbo'))).toEqual(
      Array.from(buildSpectrumThemeColorLut('openwebrx-turbo'))
    );
  });

  it('falls back to the classic theme for unknown ids', () => {
    const fallback = getSpectrumTheme('not-a-theme');

    expect(fallback.id).toBe(DEFAULT_SPECTRUM_THEME_ID);
    expect(Array.from(buildSpectrumThemeColorLut('not-a-theme'))).toEqual(
      Array.from(buildSpectrumThemeColorLut(DEFAULT_SPECTRUM_THEME_ID))
    );
  });

  it('maps legacy theme ids to their renamed themes', () => {
    expect(normalizeSpectrumThemeId('openwebrx')).toBe('openwebrx-turbo');
    expect(normalizeSpectrumThemeId('sdrpp-rainbow')).toBe('sdrpp-turbo');
  });

  it('creates non-empty preview gradients for all themes', () => {
    for (const themeId of SPECTRUM_THEME_IDS) {
      const gradient = getSpectrumThemePreviewGradient(themeId);

      expect(gradient).toContain('linear-gradient');
      expect(gradient).toContain('rgb(');
    }
  });

  it('keeps tone curve parameters inside shader-safe ranges', () => {
    for (const themeId of SPECTRUM_THEME_IDS) {
      const curve = getSafeSpectrumThemeCurve(themeId);

      expect(curve.gamma).toBeGreaterThanOrEqual(0.2);
      expect(curve.gamma).toBeLessThanOrEqual(3);
      expect(curve.contrast).toBeGreaterThanOrEqual(0.25);
      expect(curve.contrast).toBeLessThanOrEqual(3);
      expect(curve.bias).toBeGreaterThanOrEqual(-0.5);
      expect(curve.bias).toBeLessThanOrEqual(0.5);
    }
  });
});
