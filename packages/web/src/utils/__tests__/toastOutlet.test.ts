/**
 * Toasts are only queued while a toast region is mounted: HeroUI's queue would keep a
 * toast nobody renders forever, since its timer starts only when it is shown.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => Object.assign(vi.fn(() => 'toast-1'), { close: vi.fn() }));
vi.mock('@heroui/react', () => ({ toast }));

import { addToast, registerToastOutlet } from '../toast';

afterEach(() => toast.mockClear());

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
});
