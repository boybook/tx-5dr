import { describe, expect, it } from 'vitest';
import { DdsFrequencyRequestSchema, DigitalModeRadioModePreferenceSchema, HamlibConfigSchema, PresetFrequencySchema, RadioInfoSchema } from '../radio.schema.js';

describe('Hamlib execution mode', () => {
  it('accepts legacy profiles and preserves both explicit modes', () => {
    expect(HamlibConfigSchema.parse({ type: 'serial' }).hamlibExecutionMode).toBeUndefined();
    for (const hamlibExecutionMode of ['process', 'in-process']) {
      expect(HamlibConfigSchema.parse({ type: 'serial', hamlibExecutionMode }).hamlibExecutionMode).toBe(hamlibExecutionMode);
    }
    expect(() => HamlibConfigSchema.parse({ type: 'serial', hamlibExecutionMode: 'thread' })).toThrow();
  });
});

describe('HamlibConfigSchema digital mode radio mode preference', () => {
  it('accepts legacy configs without a digital mode radio mode preference', () => {
    const parsed = HamlibConfigSchema.parse({ type: 'none' });

    expect(parsed.digitalModeRadioMode).toBeUndefined();
  });

  it('accepts supported FT8/FT4 radio mode preferences', () => {
    expect(DigitalModeRadioModePreferenceSchema.parse('none')).toBe('none');
    expect(DigitalModeRadioModePreferenceSchema.parse('usb')).toBe('usb');
    expect(DigitalModeRadioModePreferenceSchema.parse('usb-data')).toBe('usb-data');
    expect(HamlibConfigSchema.parse({ type: 'serial', digitalModeRadioMode: 'usb-data' }).digitalModeRadioMode).toBe('usb-data');
  });

  it('rejects invalid FT8/FT4 radio mode preferences', () => {
    expect(() => HamlibConfigSchema.parse({ type: 'none', digitalModeRadioMode: 'lsb-data' })).toThrow();
  });
});

describe('HamlibConfigSchema TCI connection', () => {
  it('accepts TCI configs and applies SunSDR defaults', () => {
    const parsed = HamlibConfigSchema.parse({
      type: 'tci',
      tci: {},
    });

    expect(parsed.tci).toMatchObject({
      host: '127.0.0.1',
      port: 40001,
      receiver: 0,
      trx: 0,
      vfo: 0,
      audioEnabled: true,
      audioSampleRate: 12000,
    });
  });

  it('accepts only credential-free WebSocket URLs for TCI', () => {
    expect(() => HamlibConfigSchema.parse({ type: 'tci', tci: { url: 'wss://radio.example/tci' } })).not.toThrow();
    expect(() => HamlibConfigSchema.parse({ type: 'tci', tci: { url: 'https://radio.example/tci' } })).toThrow();
    expect(() => HamlibConfigSchema.parse({ type: 'tci', tci: { url: 'ws://user:secret@radio.example/tci' } })).toThrow();
  });

  it('accepts TCI as a reported radio connection type', () => {
    const parsed = RadioInfoSchema.parse({
      manufacturer: 'Expert Electronics',
      model: 'SunSDR',
      connectionType: 'tci',
    });

    expect(parsed.connectionType).toBe('tci');
  });
});

describe('DdsFrequencyRequestSchema', () => {
  it('accepts non-negative center frequency and receiver values', () => {
    expect(DdsFrequencyRequestSchema.parse({ frequency: 14_075_000, receiver: 0 })).toEqual({ frequency: 14_075_000, receiver: 0 });
  });

  it('rejects invalid center frequency and receiver values', () => {
    expect(() => DdsFrequencyRequestSchema.parse({ frequency: -1 })).toThrow();
    expect(() => DdsFrequencyRequestSchema.parse({ frequency: 14_075_000, receiver: 0.5 })).toThrow();
  });
});

describe('PresetFrequencySchema repeater DUP fields', () => {
  it('accepts existing presets without repeater DUP fields', () => {
    const parsed = PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      description: '145.000 MHz 2m FM',
    });

    expect(parsed.repeaterShift).toBeUndefined();
    expect(parsed.repeaterOffsetHz).toBeUndefined();
  });

  it('accepts plus or minus DUP presets with positive Hz offsets', () => {
    const parsed = PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      repeaterShift: 'plus',
      repeaterOffsetHz: 600000,
    });

    expect(parsed.repeaterShift).toBe('plus');
    expect(parsed.repeaterOffsetHz).toBe(600000);
  });

  it('rejects DUP direction without a positive offset', () => {
    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      repeaterShift: 'minus',
    })).toThrow();

    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      repeaterShift: 'minus',
      repeaterOffsetHz: 0,
    })).toThrow();
  });

  it('rejects invalid DUP directions', () => {
    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      repeaterShift: 'up',
      repeaterOffsetHz: 600000,
    })).toThrow();
  });

  it('rejects DUP presets outside VOICE FM', () => {
    expect(() => PresetFrequencySchema.parse({
      band: '20m',
      mode: 'VOICE',
      radioMode: 'USB',
      frequency: 14270000,
      repeaterShift: 'plus',
      repeaterOffsetHz: 600000,
    })).toThrow();
  });
});

describe('PresetFrequencySchema dial frequency precision', () => {
  it('accepts integer-Hz presets represented by up to six MHz decimal places', () => {
    const parsed = PresetFrequencySchema.parse({
      band: '4MHz',
      mode: 'FAX',
      radioMode: 'USB',
      frequency: 4_233_100,
    });

    expect(parsed.frequency).toBe(4_233_100);
  });

  it('accepts the 23 cm FT8 dial frequency', () => {
    expect(PresetFrequencySchema.safeParse({
      band: '23cm',
      mode: 'FT8',
      radioMode: 'USB',
      frequency: 1_296_174_000,
    }).success).toBe(true);
  });

  it('accepts marine FAX assigned-frequency and emission metadata', () => {
    const parsed = PresetFrequencySchema.parse({
      band: '4MHz',
      mode: 'FAX',
      radioMode: 'USB',
      frequency: 4_197_850,
      assignedFrequency: 4_199_750,
      audioCenterHz: 1_900,
      faxEmission: 'F3C',
      imagePurpose: 'weatherfax',
    });

    expect(parsed.assignedFrequency).toBe(4_199_750);
    expect(parsed.faxEmission).toBe('F3C');
  });

  it('rejects fractional-Hz and out-of-range preset frequencies', () => {
    expect(() => PresetFrequencySchema.parse({
      band: '20m',
      mode: 'SSTV',
      frequency: 14_230_000.5,
    })).toThrow();
    expect(() => PresetFrequencySchema.parse({
      band: 'custom',
      mode: 'VOICE',
      frequency: 1_300_000_001,
    })).toThrow();
  });
});

describe('PresetFrequencySchema tone squelch fields', () => {
  it('accepts CTCSS tone presets with positive 0.1 Hz values', () => {
    const parsed = PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      toneMode: 'ctcss',
      ctcssToneTenthsHz: 885,
    });

    expect(parsed.toneMode).toBe('ctcss');
    expect(parsed.ctcssToneTenthsHz).toBe(885);
  });

  it('accepts DCS presets with positive codes', () => {
    const parsed = PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      toneMode: 'dcs',
      dcsCode: 23,
    });

    expect(parsed.toneMode).toBe('dcs');
    expect(parsed.dcsCode).toBe(23);
  });

  it('rejects tone squelch modes without required values', () => {
    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      toneMode: 'ctcss',
    })).toThrow();

    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      toneMode: 'dcs',
    })).toThrow();
  });

  it('rejects invalid tone squelch values and modes', () => {
    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      toneMode: 'ctcss',
      ctcssToneTenthsHz: 0,
    })).toThrow();

    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      toneMode: 'dcs',
      dcsCode: -1,
    })).toThrow();

    expect(() => PresetFrequencySchema.parse({
      band: '2m',
      mode: 'VOICE',
      radioMode: 'FM',
      frequency: 145000000,
      toneMode: 'tone',
      ctcssToneTenthsHz: 885,
    })).toThrow();
  });

  it('rejects tone squelch presets outside VOICE FM', () => {
    expect(() => PresetFrequencySchema.parse({
      band: '20m',
      mode: 'VOICE',
      radioMode: 'USB',
      frequency: 14270000,
      toneMode: 'ctcss',
      ctcssToneTenthsHz: 885,
    })).toThrow();
  });
});
