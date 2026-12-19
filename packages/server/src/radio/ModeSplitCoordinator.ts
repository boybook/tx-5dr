import type { CapabilityState, EngineMode } from '@tx5dr/contracts';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('ModeSplitCoordinator');

export type UserSplitMode = 'voice' | 'cw' | 'rtty';

export interface LiveSplitState {
  supported: boolean;
  enabled: boolean;
  txFrequency?: number;
}

export interface SavedModeSplitState {
  enabled: boolean;
  txFrequency?: number;
}

export interface ModeSplitCoordinatorDeps {
  getEngineMode: () => EngineMode;
  isRadioConnected: () => boolean;
  isTransmitting: () => boolean;
  getConnectionGeneration: () => number;
  getCachedSplitState: () => CapabilityState | undefined;
  readLiveSplitState: () => Promise<LiveSplitState | null>;
  setSplitEnabled: (enabled: boolean) => Promise<boolean>;
  setSplitFrequency: (txFrequency: number) => Promise<void>;
}

export function isUserSplitMode(mode: EngineMode): mode is UserSplitMode {
  return mode === 'voice' || mode === 'cw' || mode === 'rtty';
}

function readTxFrequencyFromCapability(state: CapabilityState | undefined): number | undefined {
  const raw = state?.meta?.txFrequency;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/**
 * Coordinates hardware Split state across engine mode switches within a single
 * radio connection session:
 * - Snapshots Voice/CW/RTTY Split state in memory (bound to connectionGeneration)
 *   before leaving those modes and restores it when returning during the same session.
 * - Automatically returns the radio to simplex when entering digital mode,
 *   tuning in digital mode, or observing Split enabled while in digital mode
 *   (guarded against write loops on read-only/failing rigs and mid-PTT writes).
 * - Resets all in-memory snapshots on radio disconnect, profile changes, or
 *   connection generation changes so stale Split state never leaks across sessions.
 */
export class ModeSplitCoordinator {
  private savedSplitByMode: Partial<Record<UserSplitMode, SavedModeSplitState>> = {};
  private savedGeneration: number | null = null;
  private transitionDepth = 0;
  private lastObservedSplitEnabled: boolean | null = null;
  private inFlightAutoDisable: Promise<boolean> | null = null;
  private autoDisableAttemptedWhileActive = false;
  private pendingDigitalSimplexAfterTx = false;

  constructor(private readonly deps: ModeSplitCoordinatorDeps) {}

  reset(reason: string): void {
    const hadSaved = Object.keys(this.savedSplitByMode).length > 0;
    this.savedSplitByMode = {};
    this.savedGeneration = null;
    this.lastObservedSplitEnabled = null;
    this.autoDisableAttemptedWhileActive = false;
    this.pendingDigitalSimplexAfterTx = false;
    if (hadSaved) {
      logger.debug('Cleared in-memory mode Split snapshots', { reason });
    }
  }

  getSavedModeSplit(mode: UserSplitMode): SavedModeSplitState | undefined {
    this.syncGeneration();
    const saved = this.savedSplitByMode[mode];
    return saved ? { ...saved } : undefined;
  }

  /**
   * Call before changing the radio's operating state for a mode switch.
   * Captures the outgoing user-split mode's live Split state and disables Split
   * before entering digital mode (so mode writes on rigs like FT-891 succeed).
   */
  async beforeModeSwitch(fromMode: EngineMode, toMode: EngineMode): Promise<void> {
    this.syncGeneration();
    this.transitionDepth += 1;
    if (!this.deps.isRadioConnected()) {
      return;
    }

    const generation = this.deps.getConnectionGeneration();
    if (isUserSplitMode(fromMode) && fromMode !== toMode) {
      const snapshot = await this.captureCurrentSplitSnapshot();
      if (snapshot && this.deps.getConnectionGeneration() === generation) {
        this.savedGeneration = generation;
        this.savedSplitByMode[fromMode] = snapshot;
        if (snapshot.enabled) {
          logger.info('Saved Split state before leaving mode', {
            mode: fromMode,
            txFrequency: snapshot.txFrequency,
          });
        } else {
          logger.debug('Recorded simplex state before leaving mode', { mode: fromMode });
        }
      }
    }

    if (toMode === 'digital') {
      await this.ensureDigitalSimplex('mode-switch-to-digital');
    }
  }

  /**
   * Apply post-switch Split restoration for the target mode while transition
   * protection is still active. Pair with `endModeSwitch()` in a finally block.
   */
  async completeModeSwitch(toMode: EngineMode): Promise<void> {
    this.syncGeneration();
    if (!this.deps.isRadioConnected()) {
      return;
    }

    if (toMode === 'digital') {
      this.autoDisableAttemptedWhileActive = false;
      this.pendingDigitalSimplexAfterTx = false;
      const cached = this.deps.getCachedSplitState();
      if (cached?.supported === true && cached.availability !== 'unavailable' && cached.value === true) {
        await this.ensureDigitalSimplex('mode-switch-to-digital-verify');
      }
      return;
    }

    if (isUserSplitMode(toMode)) {
      await this.restoreModeSplit(toMode);
    }
  }

  /** Release the mode-switch transition guard started by `beforeModeSwitch()`. */
  endModeSwitch(): void {
    this.transitionDepth = Math.max(0, this.transitionDepth - 1);
  }

  /**
   * Convenience wrapper for callers that complete and release a mode switch in one step.
   */
  async afterModeSwitch(toMode: EngineMode, succeeded: boolean): Promise<void> {
    try {
      if (succeeded) {
        await this.completeModeSwitch(toMode);
      }
    } finally {
      this.endModeSwitch();
    }
  }

  /**
   * Restore a previously saved Split state for a user-split mode (also used during rollback).
   */
  async restoreModeSplit(mode: UserSplitMode): Promise<void> {
    this.syncGeneration();
    if (!this.deps.isRadioConnected()) {
      return;
    }
    const saved = this.savedSplitByMode[mode];
    if (!saved) {
      return;
    }

    const generation = this.deps.getConnectionGeneration();
    if (saved.enabled) {
      const enabled = await this.deps.setSplitEnabled(true);
      if (!enabled) {
        logger.warn('Failed to restore Split enabled state for mode', { mode });
        return;
      }
      if (
        saved.txFrequency !== undefined
        && saved.txFrequency > 0
        && this.deps.isRadioConnected()
        && this.deps.getConnectionGeneration() === generation
      ) {
        try {
          await this.deps.setSplitFrequency(saved.txFrequency);
        } catch (error) {
          logger.warn('Restored Split enabled state but failed to restore TX frequency', {
            mode,
            txFrequency: saved.txFrequency,
            error: (error as Error).message,
          });
        }
      }
      logger.info('Restored saved Split state for mode', {
        mode,
        txFrequency: saved.txFrequency,
      });
      return;
    }

    const live = await this.captureCurrentSplitSnapshot();
    if (live?.enabled && this.deps.getConnectionGeneration() === generation) {
      await this.deps.setSplitEnabled(false);
    }
  }

  /**
   * Ensure the radio is in simplex before digital tuning or after deferred TX.
   */
  async ensureDigitalSimplex(reason: string): Promise<boolean> {
    this.syncGeneration();
    if (this.inFlightAutoDisable) {
      return this.inFlightAutoDisable;
    }
    if (!this.deps.isRadioConnected()) {
      return false;
    }
    if (this.deps.isTransmitting()) {
      if (this.deps.getEngineMode() === 'digital') {
        this.pendingDigitalSimplexAfterTx = true;
      }
      return false;
    }

    const generation = this.deps.getConnectionGeneration();
    const snapshot = await this.captureCurrentSplitSnapshot();
    if (!snapshot || !snapshot.enabled) {
      this.lastObservedSplitEnabled = false;
      this.autoDisableAttemptedWhileActive = false;
      this.pendingDigitalSimplexAfterTx = false;
      return true;
    }

    if (
      !this.deps.isRadioConnected()
      || this.deps.getConnectionGeneration() !== generation
      || this.deps.isTransmitting()
    ) {
      return false;
    }

    return this.runDisableSplit(reason, generation, snapshot.txFrequency);
  }

  /**
   * Called whenever a capability snapshot or single capability update arrives.
   * Automatically disables Split in digital mode on a rising edge (or first
   * observation) while guarding against command loops on read-only/failing rigs.
   */
  handleCapabilityState(state: CapabilityState): void {
    this.syncGeneration();
    if (state.id !== 'split_enabled') {
      return;
    }
    if (state.supported !== true || state.availability === 'unavailable') {
      return;
    }
    if (state.value === false) {
      this.lastObservedSplitEnabled = false;
      this.autoDisableAttemptedWhileActive = false;
      this.pendingDigitalSimplexAfterTx = false;
      return;
    }
    if (state.value !== true) {
      return;
    }

    const wasAlreadyActive = this.lastObservedSplitEnabled === true;
    this.lastObservedSplitEnabled = true;

    if (this.deps.getEngineMode() !== 'digital' || this.transitionDepth > 0 || this.inFlightAutoDisable) {
      return;
    }
    if (this.deps.isTransmitting()) {
      this.pendingDigitalSimplexAfterTx = true;
      return;
    }
    if (wasAlreadyActive && this.autoDisableAttemptedWhileActive) {
      return;
    }

    const generation = this.deps.getConnectionGeneration();
    const previousTxFrequency = readTxFrequencyFromCapability(state);
    this.autoDisableAttemptedWhileActive = true;

    void this.runDisableSplit('capability-observed-split', generation, previousTxFrequency, {
      requireDigitalMode: true,
    });
  }

  handleCapabilityList(data: { capabilities?: CapabilityState[] } | null | undefined): void {
    const splitState = data?.capabilities?.find((cap) => cap.id === 'split_enabled');
    if (splitState) {
      this.handleCapabilityState(splitState);
    }
  }

  handlePttStateChanged(isTransmitting: boolean): void {
    this.syncGeneration();
    if (
      !isTransmitting
      && this.pendingDigitalSimplexAfterTx
      && this.deps.getEngineMode() === 'digital'
      && this.transitionDepth === 0
    ) {
      this.pendingDigitalSimplexAfterTx = false;
      void this.ensureDigitalSimplex('post-tx-deferred');
    }
  }

  private runDisableSplit(
    reason: string,
    generation: number,
    previousTxFrequency: number | undefined,
    options?: { requireDigitalMode?: boolean },
  ): Promise<boolean> {
    const task = (async (): Promise<boolean> => {
      if (
        (options?.requireDigitalMode && (this.deps.getEngineMode() !== 'digital' || this.transitionDepth > 0))
        || !this.deps.isRadioConnected()
        || this.deps.isTransmitting()
        || this.deps.getConnectionGeneration() !== generation
      ) {
        this.autoDisableAttemptedWhileActive = false;
        return false;
      }

      const disabled = await this.deps.setSplitEnabled(false);
      if (disabled) {
        this.lastObservedSplitEnabled = false;
        this.autoDisableAttemptedWhileActive = false;
        this.pendingDigitalSimplexAfterTx = false;
        logger.info('Automatically disabled radio Split in digital mode', {
          reason,
          previousTxFrequency,
        });
      } else {
        this.lastObservedSplitEnabled = true;
        this.autoDisableAttemptedWhileActive = true;
        this.pendingDigitalSimplexAfterTx = false;
      }
      return disabled;
    })().finally(() => {
      if (this.inFlightAutoDisable === task) {
        this.inFlightAutoDisable = null;
      }
    });

    this.inFlightAutoDisable = task;
    return task;
  }

  private syncGeneration(): void {
    const currentGeneration = this.deps.getConnectionGeneration();
    if (this.savedGeneration !== null && this.savedGeneration !== currentGeneration) {
      this.reset('connection-generation-changed');
    }
  }

  private async captureCurrentSplitSnapshot(): Promise<SavedModeSplitState | null> {
    const live = await this.deps.readLiveSplitState();
    if (live !== null) {
      if (!live.supported) {
        return null;
      }
      return {
        enabled: live.enabled,
        ...(live.enabled && live.txFrequency !== undefined ? { txFrequency: live.txFrequency } : {}),
      };
    }

    const cached = this.deps.getCachedSplitState();
    if (cached?.supported === true && cached.availability !== 'unavailable' && typeof cached.value === 'boolean') {
      const txFrequency = cached.value ? readTxFrequencyFromCapability(cached) : undefined;
      return {
        enabled: cached.value,
        ...(txFrequency !== undefined ? { txFrequency } : {}),
      };
    }

    return null;
  }
}
