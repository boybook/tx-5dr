import type { ReactNode } from 'react';
import { toast } from '@heroui/react';

/**
 * The app's one way to show a toast.
 *
 * Wraps HeroUI's `toast()` so that call sites name a color, as the rest of the
 * UI does, and so that toasts raised outside React (store event maps, the
 * realtime connection) go through the same queue. A toast only shows in a
 * React root that mounts `<Toast.Provider>` (the main window and the logbook
 * page); elsewhere it is queued and never seen.
 */
/** Color names as the server's text messages send them; mapped onto HeroUI's toast variants. */
export type ToastColor = 'default' | 'foreground' | 'primary' | 'secondary' | 'success' | 'warning' | 'danger';

export interface ToastAction {
  label: string;
  onPress: () => void;
}

export interface AddToastOptions {
  title: ReactNode;
  description?: ReactNode;
  color?: ToastColor;
  /** Milliseconds before the toast closes; 0 or Infinity keeps it open. */
  timeout?: number;
  action?: ToastAction;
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

export function addToast({ title, description, color = 'default', timeout, action }: AddToastOptions): string {
  const id: string = toast(title, {
    description,
    variant: VARIANTS[color],
    timeout: timeout === undefined || Number.isFinite(timeout) ? timeout : 0,
    actionProps: action
      ? {
          children: action.label,
          onPress: () => {
            action.onPress();
            toast.close(id);
          },
        }
      : undefined,
  });
  return id;
}
