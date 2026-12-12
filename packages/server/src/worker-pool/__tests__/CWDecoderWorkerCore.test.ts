import { describe, expect, it } from 'vitest';
import {
  decodeDeepCWOutput,
  describeDeepCWRuntimeInitializationFailure,
  getDeepCWErrorCode,
  getDeepCWExecutionProviders,
} from '../CWDecoderWorkerCore.js';

const EN_CLASSES = 42;
const A = 14;
const B = 15;
const SPACE = 40;
const BLANK = 41;

function logits(indices: number[]): Float32Array {
  const output = new Float32Array(indices.length * EN_CLASSES).fill(-10);
  indices.forEach((index, frame) => {
    output[frame * EN_CLASSES + index] = 0;
  });
  return output;
}

describe('decodeDeepCWOutput', () => {
  it('returns plain text and detailed spans using the DeepCW CTC rules', () => {
    const decoded = decodeDeepCWOutput(logits([A, A, BLANK, SPACE, SPACE, B, B]), [1, 7, EN_CLASSES], 'en');

    expect(decoded.text).toBe('A B');
    expect(decoded.plainText).toBe('A B');
    expect(decoded.wordSpaceSpans).toEqual([{ startFrame: 3, endFrame: 4 }]);
    expect(decoded.characterSpans).toEqual([
      { char: 'A', startFrame: 0, endFrame: 1 },
      { char: ' ', startFrame: 3, endFrame: 4 },
      { char: 'B', startFrame: 5, endFrame: 6 },
    ]);
    expect(decoded.confidence).toBe(1);
  });
});

describe('DeepCW runtime provider selection', () => {
  it('uses only the selected provider to avoid silent GPU-to-CPU fallback', () => {
    expect(getDeepCWExecutionProviders('cpu')).toEqual(['cpu']);
    expect(getDeepCWExecutionProviders('cuda')).toEqual(['cuda']);
    expect(getDeepCWExecutionProviders('webgpu')).toEqual(['webgpu']);
    expect(getDeepCWExecutionProviders('coreml')).toEqual(['coreml']);
    expect(getDeepCWExecutionProviders('directml')).toEqual(['dml']);
  });

  it('explains how to install missing CUDA components on supported packages', () => {
    const message = describeDeepCWRuntimeInitializationFailure('cuda', new Error('provider not found'), () => false);

    expect(message).toContain('CUDA components are not installed');
    expect(message).toContain('deb/rpm');
    expect(message).toContain('sudo tx5dr cuda install');
    expect(message).toContain('Desktop App and Docker builds do not support CUDA');
    expect(message).toContain('provider not found');
  });

  it('keeps dependency guidance when the installed CUDA provider fails to initialize', () => {
    const message = describeDeepCWRuntimeInitializationFailure('cuda', new Error('driver error'), () => true);

    expect(message).toContain('CUDA 13');
    expect(message).toContain('switch the CW decoder runtime to CPU');
    expect(message).toContain('driver error');
    expect(message).not.toContain('sudo tx5dr cuda install');
  });

  it('maps CUDA failures to the stable codes the web app localizes', () => {
    const missing = describeDeepCWRuntimeInitializationFailure('cuda', new Error('x'), () => false);
    const initFailed = describeDeepCWRuntimeInitializationFailure('cuda', new Error('x'), () => true);

    expect(getDeepCWErrorCode(missing)).toBe('cuda_components_missing');
    expect(getDeepCWErrorCode(initFailed)).toBe('cuda_init_failed');
    expect(getDeepCWErrorCode(`CW decoder worker 1 failed to start: ${missing}`)).toBe('cuda_components_missing');
    expect(getDeepCWErrorCode(describeDeepCWRuntimeInitializationFailure('webgpu', new Error('x')))).toBeNull();
    expect(getDeepCWErrorCode(null)).toBeNull();
  });
});
