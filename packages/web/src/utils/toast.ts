import type { ReactNode } from 'react';
import { toast } from '@heroui/react';

/**
 * The app's one way to show a toast.
 *
 * Wraps HeroUI's `toast()` so that call sites name a color, as the rest of the
 * UI does, and so that toasts raised outside React (store event maps, the
 * realtime connection) go through the same queue. A toast only shows in a
 * React root that mounts `<AppToastProvider>` (the main window and the logbook
 * page). Other windows (spectrum, live map, plugin pages) have none, so a toast
 * there is dropped: HeroUI's queue would keep it forever, since a toast's
 * timer only starts once it is rendered.
 */
/** Color names as the server's text messages send them; mapped onto HeroUI's toast variants. */
export type ToastColor = 'default' | 'foreground' | 'primary' | 'secondary' | 'success' | 'warning' | 'danger';

export interface ToastAction {
  label: string;
  onPress: () => void;
}

/** Maximum number of non-persistent toasts kept active at once. */
export const MAX_ACTIVE_TRANSIENT_TOASTS = 5;

export interface AddToastOptions {
  title: ReactNode;
  description?: ReactNode;
  color?: ToastColor;
  /** Milliseconds before the toast closes; 0 or Infinity keeps it open. */
  timeout?: number;
  action?: ToastAction;
  /** Replaces any active toast sharing this key instead of stacking duplicates. */
  dedupeKey?: string;
  /** Exempts a toast from the transient queue eviction cap. */
  persistent?: boolean;
}

interface ActiveToastEntry {
  id: string;
  dedupeKey?: string;
  persistent: boolean;
}

const VARIANTS = {
  default: 'default',
  foreground: 'default',
  primary: 'accent',
  secondary: 'accent',
  success: 'success',
  warning: 'warning',
  danger: 'danger',
} as const;

let mountedOutlets = 0;
const activeToasts: ActiveToastEntry[] = [];

function removeActiveEntry(entry: ActiveToastEntry): void {
  const index = activeToasts.indexOf(entry);
  if (index !== -1) {
    activeToasts.splice(index, 1);
  }
}

function countTransientToasts(): number {
  let count = 0;
  for (const entry of activeToasts) {
    if (!entry.persistent) count += 1;
  }
  return count;
}

function evictDuplicate(dedupeKey: string): void {
  for (let i = activeToasts.length - 1; i >= 0; i -= 1) {
    if (activeToasts[i].dedupeKey === dedupeKey) {
      const [existing] = activeToasts.splice(i, 1);
      if (existing.id) {
        toast.close(existing.id);
      }
    }
  }
}

function evictOldestTransientOverflow(): void {
  while (countTransientToasts() >= MAX_ACTIVE_TRANSIENT_TOASTS) {
    const oldestIndex = activeToasts.findIndex((entry) => !entry.persistent);
    if (oldestIndex === -1) break;
    const [oldest] = activeToasts.splice(oldestIndex, 1);
    if (oldest.id) {
      toast.close(oldest.id);
    }
  }
}

/** Called by `AppToastProvider` while it is mounted; returns the unregister. */
export function registerToastOutlet(): () => void {
  mountedOutlets += 1;
  return () => {
    mountedOutlets = Math.max(0, mountedOutlets - 1);
    if (mountedOutlets === 0) {
      activeToasts.length = 0;
    }
  };
}

export function resetToastStateForTests(): void {
  activeToasts.length = 0;
}

export function addToast({
  title,
  description,
  color = 'default',
  timeout,
  action,
  dedupeKey,
  persistent,
}: AddToastOptions): string {
  if (mountedOutlets === 0) return '';

  const resolvedTimeout = timeout === undefined || Number.isFinite(timeout) ? timeout : 0;
  const isPersistent = persistent ?? resolvedTimeout === 0;

  if (dedupeKey) {
    evictDuplicate(dedupeKey);
  }
  if (!isPersistent) {
    evictOldestTransientOverflow();
  }

  let closed = false;
  const entry: ActiveToastEntry = {
    id: '',
    dedupeKey,
    persistent: isPersistent,
  };
  const untrack = () => {
    closed = true;
    removeActiveEntry(entry);
  };

  const id: string = toast(title, {
    description,
    variant: VARIANTS[color],
    timeout: resolvedTimeout,
    onClose: untrack,
    actionProps: action
      ? {
          children: action.label,
          onPress: () => {
            action.onPress();
            untrack();
            toast.close(id);
          },
        }
      : undefined,
  });

  if (!closed && id) {
    entry.id = id;
    activeToasts.push(entry);
  }
  return id;
}
