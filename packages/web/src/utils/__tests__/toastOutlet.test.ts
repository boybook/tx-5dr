/**
 * Toasts are only queued while a toast region is mounted: HeroUI's queue would keep a
 * toast nobody renders forever, since its timer starts only when it is shown.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

let nextToastId = 0;
const onCloseHandlers = new Map<string, () => void>();
const toast = vi.hoisted(() => Object.assign(
  vi.fn((_title: unknown, options?: { onClose?: () => void }) => {
    const id = `toast-${++nextToastId}`;
    if (options?.onClose) {
      onCloseHandlers.set(id, options.onClose);
    }
    return id;
  }),
  {
    close: vi.fn((id: string) => {
      const handler = onCloseHandlers.get(id);
      onCloseHandlers.delete(id);
      handler?.();
    }),
  },
));
vi.mock('@heroui/react', () => ({ toast }));

import {
  MAX_ACTIVE_TRANSIENT_TOASTS,
  addToast,
  registerToastOutlet,
  resetToastStateForTests,
} from '../toast';

afterEach(() => {
  toast.mockClear();
  toast.close.mockClear();
  onCloseHandlers.clear();
  nextToastId = 0;
  resetToastStateForTests();
});

describe('addToast', () => {
  it('drops a toast when no toast region is mounted', () => {
    expect(addToast({ title: 'Hello' })).toBe('');
    expect(toast).not.toHaveBeenCalled();
  });

  it('queues toasts while a region is mounted, and stops once it unmounts', () => {
    const unregister = registerToastOutlet();
    expect(addToast({ title: 'Hello', color: 'danger' })).toBe('toast-1');
    expect(toast).toHaveBeenCalledWith('Hello', expect.objectContaining({ variant: 'danger' }));

    unregister();
    addToast({ title: 'Again' });
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('replaces an active toast with the same dedupeKey instead of stacking duplicates', () => {
    const unregister = registerToastOutlet();
    try {
      const firstId = addToast({ title: 'Repeat 1', dedupeKey: 'server:sameTransmissionLimit:op1' });
      const secondId = addToast({ title: 'Repeat 2', dedupeKey: 'server:sameTransmissionLimit:op1' });

      expect(firstId).toBe('toast-1');
      expect(secondId).toBe('toast-2');
      expect(toast.close).toHaveBeenCalledTimes(1);
      expect(toast.close).toHaveBeenCalledWith('toast-1');

      // Once HeroUI closes a toast naturally, a later toast with the same key does not re-close it.
      onCloseHandlers.get(secondId)?.();
      toast.close.mockClear();
      addToast({ title: 'Repeat 3', dedupeKey: 'server:sameTransmissionLimit:op1' });
      expect(toast.close).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it('caps active transient toasts while keeping persistent toasts intact', () => {
    const unregister = registerToastOutlet();
    try {
      const persistentId = addToast({ title: 'Critical', color: 'danger', persistent: true });
      const transientIds: string[] = [];
      for (let i = 0; i < MAX_ACTIVE_TRANSIENT_TOASTS + 2; i += 1) {
        transientIds.push(addToast({ title: `Notice ${i}`, timeout: 5000 }));
      }

      expect(toast.close).toHaveBeenCalledTimes(2);
      expect(toast.close).toHaveBeenNthCalledWith(1, transientIds[0]);
      expect(toast.close).toHaveBeenNthCalledWith(2, transientIds[1]);
      expect(toast.close).not.toHaveBeenCalledWith(persistentId);
    } finally {
      unregister();
    }
  });
});
