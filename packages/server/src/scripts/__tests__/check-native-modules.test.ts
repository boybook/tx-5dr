import { describe, expect, it } from 'vitest';

import { DEGRADABLE_NATIVE_MODULES, NATIVE_MODULES, runNativeModulePreflight } from '../check-native-modules.js';

describe('native module preflight list', () => {
  it('includes onnxruntime-node so Windows VC runtime issues surface at startup', () => {
    expect(NATIVE_MODULES).toContain('onnxruntime-node');
  });

  it('preflights rasterwave as a degradable image-radio feature', () => {
    expect(NATIVE_MODULES).toContain('rasterwave-node');
    expect(DEGRADABLE_NATIVE_MODULES.has('rasterwave-node')).toBe(true);
  });

  it('returns success when all modules import', async () => {
    const lines: string[] = [];
    const ok = await runNativeModulePreflight({
      importer: async () => ({}),
      writeLine: (line) => lines.push(line),
    });

    expect(ok).toBe(true);
    expect(lines).toContain('DONE');
    expect(lines.some((line) => line.startsWith('FAIL:'))).toBe(false);
  });

  it('returns failure when a required module import fails', async () => {
    const lines: string[] = [];
    const ok = await runNativeModulePreflight({
      importer: async (moduleName) => {
        if (moduleName === 'audify') {
          throw new Error('GLIBCXX_3.4.32 not found');
        }
        return {};
      },
      writeLine: (line) => lines.push(line),
    });

    expect(ok).toBe(false);
    expect(lines).toContain('FAIL:audify:GLIBCXX_3.4.32 not found');
    expect(lines).toContain('DONE');
  });

  it('returns success when only a degradable module import fails', async () => {
    const lines: string[] = [];
    const ok = await runNativeModulePreflight({
      importer: async (moduleName) => {
        if (moduleName === 'node-datachannel') {
          throw new Error('optional realtime transport failed');
        }
        return {};
      },
      writeLine: (line) => lines.push(line),
    });

    expect(ok).toBe(true);
    expect(lines).toContain('FAIL:node-datachannel:optional realtime transport failed');
    expect(lines).toContain('DONE');
  });

  it('allows onnxruntime-node to degrade only on Intel macOS (darwin-x64)', async () => {
    const failOnnx = async (moduleName: string) => {
      if (moduleName === 'onnxruntime-node') {
        throw new Error("Cannot find module '../bin/napi-v6/darwin/x64/onnxruntime_binding.node'");
      }
      return {};
    };

    const darwinX64Lines: string[] = [];
    const darwinX64Ok = await runNativeModulePreflight({
      importer: failOnnx,
      writeLine: (line) => darwinX64Lines.push(line),
      platform: 'darwin',
      arch: 'x64',
    });
    expect(darwinX64Ok).toBe(true);
    expect(darwinX64Lines.some((line) => line.startsWith('FAIL:onnxruntime-node:'))).toBe(true);

    const winX64Ok = await runNativeModulePreflight({
      importer: failOnnx,
      writeLine: () => {},
      platform: 'win32',
      arch: 'x64',
    });
    expect(winX64Ok).toBe(false);

    const darwinArm64Ok = await runNativeModulePreflight({
      importer: failOnnx,
      writeLine: () => {},
      platform: 'darwin',
      arch: 'arm64',
    });
    expect(darwinArm64Ok).toBe(false);
  });
});
