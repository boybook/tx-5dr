import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ConfigManager } from '../config-manager.js';
import { RuntimeStateManager } from '../RuntimeStateManager.js';

it.each([
  { backend: 'deepcw-onnx', rxSideband: 'LSB', channelCount: 4, channelMode: 'auto', targetFreqHz: 1535 },
  { backend: 'vail', rxSideband: 'USB', channelCount: 7, channelMode: 'fixed', targetFreqHz: 2400 },
] as const)('restores $rxSideband $channelMode CW settings after restart without enabling decoding', async settings => {
  const dir = await mkdtemp(join(tmpdir(), 'tx5dr-cw-'));
  vi.stubEnv('TX5DR_CONFIG_DIR', dir);
  const reset = () => {
    RuntimeStateManager.getInstance().disposeForTests();
    Reflect.set(RuntimeStateManager, 'instance', null);
    Reflect.set(ConfigManager, 'instance', null);
  };

  try {
    const manager = ConfigManager.getInstance();
    await manager.initialize();
    expect(manager.getCWDecoderConfig().backend).toBe('vail');
    const channelFrequenciesHz = [150, 457, 750, 1050, 1535, 1650, 1950, 2250, 2550, 2850];
    await manager.updateCWDecoderConfig({ ...settings, enabled: true, channelFrequenciesHz });
    // A subsequent tuning-only save must preserve the channel configuration,
    // including custom frequencies for channels not currently in use.
    await manager.updateCWDecoderConfig({ filterWidthHz: 250 });
    await RuntimeStateManager.getInstance().flush();
    reset();

    const restarted = ConfigManager.getInstance();
    await restarted.initialize();
    expect(restarted.getCWDecoderConfig()).toMatchObject({
      ...settings,
      channelFrequenciesHz,
      filterWidthHz: 250,
      enabled: false,
    });
  } finally {
    try {
      await RuntimeStateManager.getInstance().flush();
    } finally {
      reset();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  }
});