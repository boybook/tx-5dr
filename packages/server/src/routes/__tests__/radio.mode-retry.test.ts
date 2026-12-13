import Fastify, { type FastifyRequest } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@tx5dr/contracts';
import { buildAbility } from '../../auth/ability.js';

const mocks = vi.hoisted(() => ({
  apply: vi.fn(), persist: vi.fn(), publish: vi.fn(), mode: 'VOICE', switching: false,
}));
vi.mock('../../config/config-manager.js', () => ({ ConfigManager: { getInstance: () => ({
  getRadioConfig: () => ({ type: 'serial' }),
  getActiveProfileId: () => 'profile',
  getLastCWFrequency: () => ({ frequency: 14020000, radioMode: 'USB', band: '20m' }),
  getLastSelectedFrequency: () => ({ frequency: 14080000, mode: 'FT4', band: '20m' }),
  updateLastSelectedFrequency: mocks.persist,
  updateLastCWFrequency: mocks.persist,
  getLastVoiceFrequency: () => ({ frequency: 14270000, radioMode: 'USB', band: '20m' }),
  updateLastVoiceFrequency: mocks.persist,
}) } }));
vi.mock('../../config/ProfileManager.js', () => ({ ProfileManager: { getInstance: () => ({}) } }));
vi.mock('../../DigitalRadioEngine.js', () => ({ DigitalRadioEngine: { getInstance: () => ({
  getEngineMode: () => mocks.mode === 'FT4' ? 'digital' : mocks.mode.toLowerCase(),
  getCurrentMode: () => ({ name: mocks.mode }),
  isModeSwitchPending: () => mocks.switching,
  getSlotPackManager: () => ({ clearInMemory: vi.fn() }),
  getRadioManager: () => ({
    isConnected: () => true, applyOperatingState: mocks.apply, getConnectionGeneration: () => 4,
    getCapabilityState: () => ({ value: 'CW-R', supported: true }), publishOperatingStateSnapshot: mocks.publish,
  }),
}) } }));
import { radioRoutes } from '../radio.js';

describe('mode retry response', () => {
  let app: ReturnType<typeof Fastify>;
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.mode = 'VOICE';
    mocks.switching = false;
    app = Fastify();
    app.decorateRequest('authUser', null);
    app.decorateRequest('ability', null);
    app.addHook('onRequest', async (req: FastifyRequest) => {
      req.ability = buildAbility({ role: UserRole.ADMIN });
      req.authUser = { tokenId: 'test', role: UserRole.ADMIN, operatorIds: [], iat: 0, exp: 0 };
    });
    await app.register(radioRoutes);
  });
  afterEach(async () => { await app.close(); });

  it.each([true, false])('reports the retained mode only when mode writing fails: %s', async failed => {
    mocks.apply.mockResolvedValue({ frequencyApplied: true, frequencyConfirmed: true, modeApplied: !failed,
      ...(failed ? { modeError: new Error('Feature not available') } : {}),
    });
    const response = await app.inject({ method: 'POST', url: '/frequency', payload: {
      frequency: 14270000, mode: 'VOICE', radioMode: 'AM', band: '20m',
    } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, radioMode: failed ? 'USB' : 'AM',
      message: failed ? 'Frequency set successfully' : 'Frequency and mode set successfully (AM)',
    });
    expect(mocks.apply).toHaveBeenCalledWith(expect.objectContaining({ frequency: 14270000, mode: 'AM', tolerateModeFailure: true }), { expectedConnectionGeneration: 4 });
  });

  it.each([{ mode: 'FT8' }, { expectedMode: 'FT4' }, { mode: 'CW', expectedMode: 'FT8' }])('rejects stale CW request %o before CAT', async precondition => {
    mocks.mode = 'CW';
    const response = await app.inject({ method: 'POST', url: '/frequency', payload: { frequency: 14020000, ...precondition } });
    expect(response.statusCode).toBe(409);
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('rejects tuning during an in-flight mode switch even without a client precondition', async () => {
    mocks.switching = true;
    const response = await app.inject({ method: 'POST', url: '/frequency', payload: { frequency: 14020000 } });
    expect(response.statusCode).toBe(409);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('preserves observed CW-R over an invalid memory for a manual dial change', async () => {
    mocks.mode = 'CW';
    mocks.apply.mockResolvedValue({ frequencyApplied: true, frequencyConfirmed: true, modeApplied: true, modeConfirmed: true });
    const response = await app.inject({ method: 'POST', url: '/frequency', payload: { frequency: 7020000, expectedMode: 'CW', band: '40m' } });
    expect(response.statusCode).toBe(200);
    expect(mocks.apply).toHaveBeenCalledWith(expect.objectContaining({ mode: 'CW-R', options: { intent: 'cw' } }), { expectedConnectionGeneration: 4 });
    expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({ radioMode: 'CW-R' }));
  });

  it('does not fall back to FT8 when tuning FT4 without a mode hint', async () => {
    mocks.mode = 'FT4';
    mocks.apply.mockResolvedValue({ frequencyApplied: true, frequencyConfirmed: true, modeApplied: false });
    const response = await app.inject({ method: 'POST', url: '/frequency', payload: { frequency: 7047500, band: '40m' } });
    expect(response.statusCode).toBe(200);
    expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({ mode: 'FT4' }));
    expect(mocks.publish).toHaveBeenCalledWith(7047500, expect.objectContaining({ modeConfirmation: 'unknown' }));
  });

  it.each([
    [true, 'confirmed'], [false, 'unconfirmed'], [undefined, 'unknown'],
  ] as const)('publishes the same mode evidence for HTTP and WS when modeConfirmed=%s', async (confirmed, expected) => {
    mocks.apply.mockResolvedValue({ frequencyApplied: true, frequencyConfirmed: true, modeApplied: true,
      modeConfirmed: confirmed, observedMode: confirmed === false ? 'USB' : undefined });
    const response = await app.inject({ method: 'POST', url: '/frequency', payload: {
      frequency: 14270000, expectedMode: 'VOICE', radioMode: 'AM', band: '20m',
    } });
    const radioMode = confirmed === false ? 'USB' : 'AM';
    expect(response.json()).toMatchObject({ modeConfirmation: expected, radioMode });
    expect(mocks.publish).toHaveBeenCalledWith(14270000, expect.objectContaining({
      modeConfirmation: expected, logicalState: expect.objectContaining({ radioMode }),
    }));
  });
});
