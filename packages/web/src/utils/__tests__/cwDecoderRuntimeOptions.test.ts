import { describe, expect, it } from 'vitest';
import {
  getCWDecoderErrorMessageKey,
  getCWDecoderRuntimeDescription,
  getCWDecoderRuntimeLabel,
  normalizeCWDecoderRuntimeBackends,
  normalizeSelectedCWDecoderRuntimeBackend,
} from '../cwDecoderRuntimeOptions';

describe('CW decoder runtime options', () => {
  it('normalizes backend descriptor runtime lists for the settings select', () => {
    expect(normalizeCWDecoderRuntimeBackends(['cpu', 'cuda', 'webgpu'])).toEqual(['cpu', 'cuda', 'webgpu']);
    expect(normalizeCWDecoderRuntimeBackends(undefined)).toEqual(['cpu']);
  });

  it('keeps CUDA/WebGPU selections when the backend advertises them', () => {
    const options = normalizeCWDecoderRuntimeBackends(['cpu', 'cuda', 'webgpu']);

    expect(normalizeSelectedCWDecoderRuntimeBackend('cuda', options)).toBe('cuda');
    expect(normalizeSelectedCWDecoderRuntimeBackend('webgpu', options)).toBe('webgpu');
    expect(normalizeSelectedCWDecoderRuntimeBackend('coreml', options)).toBe('cpu');
  });

  it('labels GPU runtimes and provides dependency hints', () => {
    expect(getCWDecoderRuntimeLabel('cuda')).toBe('CUDA');
    expect(getCWDecoderRuntimeLabel('webgpu')).toBe('WebGPU');
    expect(getCWDecoderRuntimeDescription('cuda')).toContain('NVIDIA driver and CUDA 13');
    expect(getCWDecoderRuntimeDescription('cuda')).toContain('sudo tx5dr cuda install');
    expect(getCWDecoderRuntimeDescription('webgpu')).toContain('Experimental');
  });

  it('maps only known decoder error codes to i18n keys', () => {
    expect(getCWDecoderErrorMessageKey('cuda_components_missing')).toBe('cw.decoder.errors.cuda_components_missing');
    expect(getCWDecoderErrorMessageKey('cuda_init_failed')).toBe('cw.decoder.errors.cuda_init_failed');
    expect(getCWDecoderErrorMessageKey('something_else')).toBeNull();
    expect(getCWDecoderErrorMessageKey(null)).toBeNull();
  });
});
