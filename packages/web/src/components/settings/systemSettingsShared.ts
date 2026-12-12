/**
 * Helpers shared by the settings pages that came out of the old "System" tab
 * (remote access, realtime audio, decode & time, data sharing, diagnostics,
 * desktop app).
 */
import { ApiError } from '@tx5dr/core';
import { showErrorToast } from '../../utils/errorToast';

/** Sub-heading inside a settings block. */
export const SETTINGS_SUBTITLE_CLASS = 'text-sm font-medium text-foreground';
/** Description under a sub-heading. */
export const SETTINGS_SUBDESC_CLASS = 'text-xs leading-5 text-muted';
/** Secondary hint text. */
export const SETTINGS_MUTED_CLASS = 'text-xs leading-5 text-muted/75';
/** Sub-panels inside a section card are tinted, never bordered (no nested cards). */
export const SETTINGS_PANEL_CLASS = 'rounded-xl bg-default-soft px-3 py-3 dark:bg-default/5';
/** A single figure (count, time, endpoint) inside a tinted panel. */
export const SETTINGS_METRIC_CLASS = 'rounded-xl bg-surface px-3 py-2 text-sm';

export function isElectronRuntime(): boolean {
  return typeof window !== 'undefined' && !!window.electronAPI;
}

export function areStringArraysEqual(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Shows an API error as a toast with its suggestions. */
export function showApiErrorToast(err: ApiError): void {
  showErrorToast({
    userMessage: err.userMessage,
    suggestions: err.suggestions,
    severity: err.severity,
    code: err.code,
  });
}

/**
 * Turns a failed save into the error a draft throws: an API error is shown as a
 * toast and becomes its user-facing message, so the settings dialog footer shows
 * that message rather than a technical one.
 */
export function toSettingsSaveError(err: unknown, fallbackMessage: string): Error {
  if (err instanceof ApiError) {
    showApiErrorToast(err);
    return new Error(err.userMessage);
  }
  return err instanceof Error ? err : new Error(fallbackMessage);
}
