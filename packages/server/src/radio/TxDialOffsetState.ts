/**
 * Owns the virtual frequency ("Fake It" split) dial shift of one transmission.
 *
 * While a transmission shifts the physical dial to `rxDialHz + offsetHz`, the
 * logical operating frequency stays `rxDialHz`. Every physical dial
 * observation is classified here, so no observation path (frequency polling,
 * pushed adapter events, public reads, bootstrap) can publish the shifted dial
 * as a user frequency change.
 */
export type TxDialObservation = 'passthrough' | 'offset-echo';

interface EngagedShift {
  rxDialHz: number;
  offsetHz: number;
  applied: boolean;
}

interface ReleasedShift {
  txDialHz: number;
  until: number;
}

export class TxDialOffsetState {
  private engaged: EngagedShift | null = null;
  private released: ReleasedShift | null = null;

  constructor(
    private readonly settleMs: number,
    private readonly toleranceHz: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** True from the moment the shift is committed until the RX dial restore is confirmed. */
  isEngaged(): boolean {
    return this.engaged !== null;
  }

  /** Committed offset of the current transmission, or 0 when idle. */
  getOffsetHz(): number {
    return this.engaged?.offsetHz ?? 0;
  }

  /** RX dial that the logical frequency stays on while engaged, or null when idle. */
  getRxDialHz(): number | null {
    return this.engaged?.rxDialHz ?? null;
  }

  isApplied(): boolean {
    return this.engaged?.applied === true;
  }

  engage(rxDialHz: number, offsetHz: number): EngagedShift {
    this.engaged = { rxDialHz, offsetHz, applied: false };
    this.released = null;
    return this.engaged;
  }

  markApplied(shift: EngagedShift): boolean {
    if (shift !== this.engaged) return false;
    shift.applied = true;
    return true;
  }

  beginRestore(): void {
    if (this.engaged) this.engaged.applied = false;
  }

  /**
   * The RX dial restore was confirmed. Late echoes of the shifted dial (pushed
   * events or reads that were already in flight) are still recognised for one
   * settle window.
   */
  release(): void {
    if (this.engaged) {
      this.released = {
        txDialHz: this.engaged.rxDialHz + this.engaged.offsetHz,
        until: this.now() + this.settleMs,
      };
    }
    this.engaged = null;
  }

  /** Drop all state without a settle window (shift never applied, or the CAT session ended). */
  reset(): void {
    this.engaged = null;
    this.released = null;
  }

  classify(observedHz: number): TxDialObservation {
    if (this.engaged) {
      // The dial is locked for the transmission: any reading in this window is
      // the shifted dial or a transient of the shift, never a user retune.
      return 'offset-echo';
    }
    const released = this.released;
    if (released) {
      if (this.now() >= released.until) {
        this.released = null;
      } else if (Math.abs(observedHz - released.txDialHz) <= this.toleranceHz) {
        return 'offset-echo';
      }
    }
    return 'passthrough';
  }
}
