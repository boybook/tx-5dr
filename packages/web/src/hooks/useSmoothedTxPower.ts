import { useLayoutEffect, useState } from 'react';
import type { MeterData } from '@tx5dr/contracts';
import type { TxPowerSmoothingStrength } from '../utils/displayNotificationSettings';

type Power = NonNullable<MeterData['power']>;
const TIME_CONSTANT_MS: Record<TxPowerSmoothingStrength, number> = {
  weak: 750,
  medium: 1200,
  strong: 2400,
};

// Use elapsed time rather than a fixed sample count across radio backends.
export function useSmoothedTxPower(
  power: Power | null,
  enabled: boolean,
  strength: TxPowerSmoothingStrength,
): Power | null {
  const [history, setHistory] = useState<{ at: number; value: Power } | null>(null);

  useLayoutEffect(() => {
    if (!enabled || !power) {
      setHistory(null);
      return;
    }

    const at = performance.now();
    setHistory(previous => {
      if (!previous || previous.value.maxWatts !== power.maxWatts
        || (previous.value.watts === null) !== (power.watts === null)
        || (previous.value.percent === null) !== (power.percent === null)) {
        return { at, value: power };
      }

      const weight = 1 - Math.exp(-(at - previous.at) / TIME_CONSTANT_MS[strength]);
      const blend = (from: number | null, to: number | null) =>
        from === null || to === null ? to : from + weight * (to - from);
      return {
        at,
        value: {
          ...power,
          watts: blend(previous.value.watts, power.watts),
          percent: blend(previous.value.percent, power.percent),
        },
      };
    });
  }, [enabled, power, strength]);

  return enabled && power && history ? history.value : power;
}