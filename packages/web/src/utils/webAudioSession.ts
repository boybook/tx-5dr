import { createLogger } from './logger';

const logger = createLogger('webAudioSession');

/**
 * Audio Session API (WebKit, iOS/iPadOS Safari 16.4+). Without an explicit
 * type, WebKit keeps the page in play-and-record after any microphone
 * capture, including a short permission probe, which on iPhone routes
 * playback to the earpiece. Browsers without the API are left alone.
 */
type WebAudioSessionType = 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';

interface WebAudioSession {
  type: WebAudioSessionType;
}

const playbackHolds = new Set<string>();
const captureHolds = new Set<string>();

function audioSession(): WebAudioSession | null {
  if (typeof navigator === 'undefined') return null;
  const session = (navigator as Navigator & { audioSession?: WebAudioSession }).audioSession;
  return session && typeof session === 'object' && 'type' in session ? session : null;
}

/**
 * Capture leaves the type to WebKit ('auto' selects play-and-record), as
 * before. Playback alone requests 'playback', which uses the speaker and
 * replaces the play-and-record state a finished capture leaves behind.
 */
export function resolveAudioSessionType(hasPlayback: boolean, hasCapture: boolean): WebAudioSessionType {
  if (hasCapture) return 'auto';
  return hasPlayback ? 'playback' : 'auto';
}

function applyAudioSessionType(): void {
  const session = audioSession();
  if (!session) return;
  const next = resolveAudioSessionType(playbackHolds.size > 0, captureHolds.size > 0);
  if (session.type === next) return;
  try {
    session.type = next;
    logger.debug('Audio session type applied', { type: next });
  } catch (error) {
    logger.debug('Failed to apply audio session type', error);
  }
}

/** Monitor playback is active for `reason`. */
export function holdPlaybackAudioSession(reason: string): void {
  playbackHolds.add(reason);
  applyAudioSessionType();
}

export function releasePlaybackAudioSession(reason: string): void {
  if (!playbackHolds.delete(reason)) return;
  applyAudioSessionType();
}

/** Call before requesting the microphone for `reason`. */
export function holdCaptureAudioSession(reason: string): void {
  captureHolds.add(reason);
  applyAudioSessionType();
}

/** Call after the capture's tracks have stopped. */
export function releaseCaptureAudioSession(reason: string): void {
  if (!captureHolds.delete(reason)) return;
  applyAudioSessionType();
}

export function resetAudioSessionHoldsForTests(): void {
  playbackHolds.clear();
  captureHolds.clear();
}
