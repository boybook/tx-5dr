import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ConfigManager } from '../config-manager.js';
import { RuntimeStateManager } from '../RuntimeStateManager.js';

it('preserves lifetime spots across migration, restart and local midnight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tx5dr-pskr-'));
  vi.stubEnv('TX5DR_CONFIG_DIR', dir);
  const reset = () => {
    RuntimeStateManager.getInstance().disposeForTests();
    Reflect.set(RuntimeStateManager, 'instance', null);
    Reflect.set(ConfigManager, 'instance', null);
  };
  try {
    const before = new Date(2026, 11, 31, 23, 59).getTime();
    const after = new Date(2027, 0, 1).getTime();
    const manager = ConfigManager.getInstance();
    await manager.initialize();
    await RuntimeStateManager.getInstance().set('pskreporterStats', {
      todayReportCount: 100, totalReportCount: 100, lastReportTime: before,
    });
    expect(manager.getPSKReporterConfig(before).stats.todayReportCount).toBe(0);
    await manager.recordPSKReporterSuccess(3, before);
    await RuntimeStateManager.getInstance().flush();
    reset();
    const restarted = ConfigManager.getInstance();
    await restarted.initialize();
    await restarted.recordPSKReporterSuccess(2, before + 1000);
    expect(restarted.getPSKReporterConfig(before + 1000).stats).toMatchObject({
      todayReportCount: 5, totalReportCount: 105,
    });
    expect(restarted.getPSKReporterConfig(after).stats.todayReportCount).toBe(0);
    await restarted.recordPSKReporterSuccess(4, after);
    expect(restarted.getPSKReporterConfig(after).stats).toMatchObject({
      reportDate: '2027-01-01', todayReportCount: 4, totalReportCount: 109,
    });
  } finally {
    await RuntimeStateManager.getInstance().flush();
    reset();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
