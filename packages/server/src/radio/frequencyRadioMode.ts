import type { DigitalModeRadioModePreference, EngineMode } from '@tx5dr/contracts';
import type { ApplyOperatingStateRequest, ApplyOperatingStateResult, SetRadioModeOptions } from './connections/IRadioConnection.js';

export function resolveModeConfirmation(
  result: Pick<ApplyOperatingStateResult, 'modeApplied' | 'modeConfirmed' | 'modeError'> | null | undefined,
  requestedMode?: string,
): 'confirmed' | 'unconfirmed' | 'unknown' {
  if (!requestedMode || !result) return 'unknown';
  if (result.modeError || !result.modeApplied || result.modeConfirmed === false) return 'unconfirmed';
  return result.modeConfirmed === true ? 'confirmed' : 'unknown';
}

export function resolveCWRadioMode(...candidates: unknown[]): 'CW' | 'CW-R' {
  for (const value of candidates) {
    if (typeof value !== 'string') continue;
    switch (value.trim().toUpperCase()) {
      case 'CW': return 'CW';
      case 'CWR':
      case 'CW-R': return 'CW-R';
    }
  }
  return 'CW';
}

export interface FrequencyRadioModeResolution {
  displayRadioMode?: string;
  writeRadioMode?: string;
  modeOptions?: SetRadioModeOptions;
}

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isDigitalAppMode(mode: string | undefined): boolean {
  const normalized = mode?.trim().toUpperCase();
  return normalized === 'FT8' || normalized === 'FT4';
}

export function normalizeDigitalModeRadioModePreference(
  value: unknown,
): DigitalModeRadioModePreference {
  if (value === undefined || value === null) {
    return 'none';
  }
  return value === 'usb' || value === 'usb-data' ? value : 'none';
}

export function inferModeOptions(
  appMode: string | undefined,
  engineMode: EngineMode,
): SetRadioModeOptions {
  const normalizedAppMode = appMode?.trim().toUpperCase();

  if (normalizedAppMode === 'VOICE') {
    return { intent: 'voice' };
  }

  if (normalizedAppMode === 'FT8' || normalizedAppMode === 'FT4') {
    return { intent: 'digital' };
  }

  return { intent: engineMode === 'voice' || engineMode === 'image' ? 'voice' : engineMode === 'cw' ? 'cw' : 'digital' };
}

export function resolveFrequencyRadioMode({
  effectiveMode,
  requestedRadioMode,
  observedRadioMode,
  savedRadioMode,
  engineMode,
  digitalModeRadioMode,
}: {
  effectiveMode?: string;
  requestedRadioMode?: string;
  observedRadioMode?: unknown;
  savedRadioMode?: string;
  engineMode: EngineMode;
  digitalModeRadioMode?: DigitalModeRadioModePreference | null;
}): FrequencyRadioModeResolution {
  if (engineMode === 'cw') {
    const mode = resolveCWRadioMode(requestedRadioMode, observedRadioMode, savedRadioMode);
    return { displayRadioMode: mode, writeRadioMode: mode, modeOptions: { intent: 'cw' } };
  }
  if (isDigitalAppMode(effectiveMode)) {
    switch (normalizeDigitalModeRadioModePreference(digitalModeRadioMode)) {
      case 'usb':
        return {
          displayRadioMode: 'USB',
          writeRadioMode: 'USB',
          modeOptions: { intent: 'voice' },
        };
      case 'usb-data':
        return {
          displayRadioMode: 'USB-DATA',
          writeRadioMode: 'USB',
          modeOptions: { intent: 'digital' },
        };
      case 'none':
      default:
        return {};
    }
  }

  if (!hasNonEmptyString(requestedRadioMode)) {
    return {};
  }

  const normalizedRadioMode = requestedRadioMode.trim();
  return {
    displayRadioMode: normalizedRadioMode,
    writeRadioMode: normalizedRadioMode,
    modeOptions: inferModeOptions(effectiveMode, engineMode),
  };
}

export function buildFrequencyOperatingStateRequest({
  frequency,
  radioMode,
  observedRadioMode,
  savedRadioMode,
  effectiveMode,
  engineMode,
  digitalModeRadioMode,
}: {
  frequency: number;
  radioMode?: string;
  observedRadioMode?: unknown;
  savedRadioMode?: string;
  effectiveMode?: string;
  engineMode: EngineMode;
  digitalModeRadioMode?: DigitalModeRadioModePreference | null;
}): ApplyOperatingStateRequest {
  const resolution = resolveFrequencyRadioMode({
    effectiveMode,
    requestedRadioMode: radioMode,
    observedRadioMode,
    savedRadioMode,
    engineMode,
    digitalModeRadioMode,
  });

  return frequencyRequestFromResolution(frequency, resolution);
}

export function frequencyRequestFromResolution(frequency: number, resolution: FrequencyRadioModeResolution): ApplyOperatingStateRequest {
  const request: ApplyOperatingStateRequest = { frequency, tolerateModeFailure: true };
  if (resolution.writeRadioMode) {
    request.mode = resolution.writeRadioMode;
    request.bandwidth = 'nochange';
    request.options = resolution.modeOptions;
  }

  return request;
}
