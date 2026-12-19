import { ServerMessageKey } from '@tx5dr/contracts';
import i18n from '../i18n/index';
import { consumeLocallyLoggedQso, resetLocallyLoggedQsosForTests } from './localQsoLog';
import type { ToastColor } from './toast';

export interface ServerTextToastMessage {
  title: string;
  description: string;
  color?: ToastColor;
  timeout?: number;
  key?: string;
  params?: Record<string, string>;
  createdAtMs?: number;
}

export type ToastPresenter = (toast: {
  title: string;
  description?: string;
  color?: ToastColor;
  timeout?: number;
  dedupeKey?: string;
}) => void;

interface PendingQsoToastSummary {
  logged: number;
  updated: number;
  latestSummary: string;
}

interface PendingServerAlertGroup {
  key: string;
  count: number;
  latest: ServerTextToastMessage;
}

export const QSO_TOAST_DRAIN_WINDOW_MS = 800;
export const QSO_TOAST_SUMMARY_TIMEOUT_MS = 5000;
const QSO_TOAST_CREATED_AT_BACKLOG_WINDOW_MS = 10_000;

let initialized = false;
let wasBackgrounded = false;
let lastVisibleAtMs = 0;
let drainUntilMs = 0;
let pendingSummary: PendingQsoToastSummary | null = null;
const pendingAlerts = new Map<string, PendingServerAlertGroup>();
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let lastPresenter: ToastPresenter | null = null;

/** The server summary starts with the callsign (`CALL • grid • freq • mode • rst`). */
function summaryCallsign(message: ServerTextToastMessage): string {
  const summary = message.params?.summary || message.description || '';
  return summary.split(/\s+[•-]\s+/)[0]?.trim().toUpperCase() ?? '';
}

function isQsoToastKey(key: string | undefined): key is ServerMessageKey.QSO_LOGGED | ServerMessageKey.QSO_UPDATED {
  return key === ServerMessageKey.QSO_LOGGED || key === ServerMessageKey.QSO_UPDATED;
}

function isDocumentInBackground(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }

  const isVisible = document.visibilityState === 'visible';
  const hasFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  return !isVisible || !hasFocus;
}

function clearPendingTimer(): void {
  if (pendingTimer === null) {
    return;
  }

  clearTimeout(pendingTimer);
  pendingTimer = null;
}

function getMessageCreatedAtMs(message: ServerTextToastMessage): number | undefined {
  return typeof message.createdAtMs === 'number' && Number.isFinite(message.createdAtMs)
    ? message.createdAtMs
    : undefined;
}

function createSummaryDescription(summary: PendingQsoToastSummary): string {
  const params = {
    logged: String(summary.logged),
    updated: String(summary.updated),
    latestSummary: summary.latestSummary,
  };

  if (summary.logged > 0 && summary.updated > 0) {
    return i18n.t('toast:serverMessage.qsoSummary.descriptionMixed', params);
  }

  if (summary.logged > 0) {
    return i18n.t('toast:serverMessage.qsoSummary.descriptionLogged', params);
  }

  return i18n.t('toast:serverMessage.qsoSummary.descriptionUpdated', params);
}

function hasPendingBackgroundToasts(): boolean {
  return pendingSummary !== null || pendingAlerts.size > 0;
}

export function getServerToastDedupeKey(message: ServerTextToastMessage): string | undefined {
  if (!message.key || isQsoToastKey(message.key)) {
    return undefined;
  }
  if (message.key === ServerMessageKey.SAME_TRANSMISSION_LIMIT && message.params?.operatorId) {
    return `server:${message.key}:${message.params.operatorId}`;
  }
  return `server:${message.key}`;
}

function flushPendingSummary(): void {
  clearPendingTimer();

  if (!hasPendingBackgroundToasts() || isDocumentInBackground()) {
    return;
  }

  const summary = pendingSummary;
  pendingSummary = null;
  const alerts = Array.from(pendingAlerts.values());
  pendingAlerts.clear();
  drainUntilMs = 0;

  if (summary) {
    lastPresenter?.({
      title: i18n.t('toast:serverMessage.qsoSummary.title'),
      description: createSummaryDescription(summary),
      color: 'success',
      timeout: QSO_TOAST_SUMMARY_TIMEOUT_MS,
      dedupeKey: 'server:qsoSummary',
    });
  }

  for (const group of alerts) {
    if (group.count <= 1) {
      lastPresenter?.({
        title: group.latest.title,
        description: group.latest.description,
        color: group.latest.color,
        timeout: group.latest.timeout,
        dedupeKey: getServerToastDedupeKey(group.latest),
      });
      continue;
    }

    lastPresenter?.({
      title: i18n.t('toast:serverMessage.backgroundSummary.title', {
        title: group.latest.title,
        count: String(group.count),
      }),
      description: i18n.t('toast:serverMessage.backgroundSummary.description', {
        count: String(group.count),
        latestDescription: group.latest.description,
      }),
      color: group.latest.color,
      timeout: group.latest.timeout,
      dedupeKey: `server:${group.key}`,
    });
  }
}

function scheduleSummaryFlush(): void {
  clearPendingTimer();

  if (isDocumentInBackground() || !lastPresenter) {
    return;
  }

  const delayMs = Math.max(0, drainUntilMs - Date.now());
  pendingTimer = setTimeout(flushPendingSummary, delayMs);
}

function handleVisibilityChange(): void {
  if (isDocumentInBackground()) {
    wasBackgrounded = true;
    clearPendingTimer();
    return;
  }

  if (!wasBackgrounded) {
    return;
  }

  wasBackgrounded = false;
  lastVisibleAtMs = Date.now();
  drainUntilMs = lastVisibleAtMs + QSO_TOAST_DRAIN_WINDOW_MS;
  scheduleSummaryFlush();
}

function ensureVisibilityTracking(): void {
  if (initialized) {
    return;
  }

  initialized = true;
  wasBackgrounded = isDocumentInBackground();
  lastVisibleAtMs = wasBackgrounded ? 0 : Date.now();

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('focus', handleVisibilityChange);
  window.addEventListener('pageshow', handleVisibilityChange);
  window.addEventListener('blur', handleVisibilityChange);
}

function addPendingQsoToast(message: ServerTextToastMessage): void {
  const latestSummary = message.params?.summary || message.description || message.title;

  if (!pendingSummary) {
    pendingSummary = {
      logged: 0,
      updated: 0,
      latestSummary,
    };
  }

  if (message.key === ServerMessageKey.QSO_UPDATED) {
    pendingSummary.updated += 1;
  } else {
    pendingSummary.logged += 1;
  }

  pendingSummary.latestSummary = latestSummary;
}

function shouldBufferMessage(
  message: ServerTextToastMessage,
  hasExistingPending: boolean,
): { shouldBuffer: boolean; isRecoveringFromBackground: boolean; isBackloggedByTimestamp: boolean; now: number } {
  const now = Date.now();
  const createdAtMs = getMessageCreatedAtMs(message);
  // Server and browser clocks can differ, so only use createdAtMs as a stale
  // packet hint shortly after a foreground transition.
  const isBackloggedByTimestamp = createdAtMs !== undefined
    && lastVisibleAtMs > 0
    && createdAtMs < lastVisibleAtMs
    && now - lastVisibleAtMs <= QSO_TOAST_CREATED_AT_BACKLOG_WINDOW_MS;
  const isRecoveringFromBackground = drainUntilMs > now;
  const shouldBuffer = isDocumentInBackground()
    || isRecoveringFromBackground
    || isBackloggedByTimestamp
    || hasExistingPending;
  return { shouldBuffer, isRecoveringFromBackground, isBackloggedByTimestamp, now };
}

function scheduleDrainIfForeground(
  state: { isRecoveringFromBackground: boolean; isBackloggedByTimestamp: boolean; now: number },
): void {
  if (!isDocumentInBackground()) {
    if (!state.isRecoveringFromBackground && state.isBackloggedByTimestamp) {
      drainUntilMs = state.now + QSO_TOAST_DRAIN_WINDOW_MS;
    }
    scheduleSummaryFlush();
  }
}

export function handleQsoToastAggregation(
  message: ServerTextToastMessage,
  showToast: ToastPresenter,
): boolean {
  ensureVisibilityTracking();
  lastPresenter = showToast;

  if (!isQsoToastKey(message.key)) {
    return false;
  }

  // This client already confirmed the QSO it just logged: drop the echo.
  if (consumeLocallyLoggedQso(summaryCallsign(message))) {
    return true;
  }

  const state = shouldBufferMessage(message, pendingSummary !== null);
  if (!state.shouldBuffer) {
    return false;
  }

  addPendingQsoToast(message);
  scheduleDrainIfForeground(state);

  return true;
}

export function handleServerToastAggregation(
  message: ServerTextToastMessage,
  showToast: ToastPresenter,
): boolean {
  if (isQsoToastKey(message.key)) {
    return handleQsoToastAggregation(message, showToast);
  }

  ensureVisibilityTracking();
  lastPresenter = showToast;

  if (!message.key) {
    return false;
  }

  const state = shouldBufferMessage(message, pendingAlerts.has(message.key));
  if (!state.shouldBuffer) {
    return false;
  }

  const existing = pendingAlerts.get(message.key);
  if (existing) {
    existing.count += 1;
    existing.latest = message;
  } else {
    pendingAlerts.set(message.key, {
      key: message.key,
      count: 1,
      latest: message,
    });
  }

  scheduleDrainIfForeground(state);
  return true;
}

export function resetQsoToastAggregatorForTests(): void {
  clearPendingTimer();
  pendingSummary = null;
  pendingAlerts.clear();
  drainUntilMs = 0;
  lastVisibleAtMs = 0;
  wasBackgrounded = false;
  lastPresenter = null;
  resetLocallyLoggedQsosForTests();

  if (initialized && typeof window !== 'undefined' && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('focus', handleVisibilityChange);
    window.removeEventListener('pageshow', handleVisibilityChange);
    window.removeEventListener('blur', handleVisibilityChange);
  }

  initialized = false;
}
