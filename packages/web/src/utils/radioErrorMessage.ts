import type { TFunction } from 'i18next';

export interface RadioErrorMessageSource {
  userMessage: string;
  userMessageKey?: string;
  userMessageParams?: Record<string, string | number>;
  code?: string;
}

interface Translator {
  t: TFunction;
  exists: (key: string) => boolean;
}

const MAX_SUMMARY_LENGTH = 160;

/**
 * Short, localized text for a radio error. Native diagnostics (for example a
 * multi-line Hamlib trace) can reach `userMessage` when no curated message
 * exists; those belong in the technical details, never in a status line.
 */
export function localizeRadioErrorMessage(error: RadioErrorMessageSource, i18n: Translator): string {
  if (error.userMessageKey && i18n.exists(error.userMessageKey)) {
    return i18n.t(error.userMessageKey, error.userMessageParams ?? {});
  }
  const text = error.userMessage ?? '';
  if (!text.includes('\n') && text.length <= MAX_SUMMARY_LENGTH) {
    return text;
  }
  const codeKey = error.code && error.code !== 'UNKNOWN_ERROR' ? `errors:code.${error.code}.userMessage` : null;
  if (codeKey && i18n.exists(codeKey)) {
    return i18n.t(codeKey);
  }
  const firstLine = text.split('\n').map(line => line.trim()).find(Boolean) ?? text;
  return firstLine.length > MAX_SUMMARY_LENGTH
    ? `${firstLine.slice(0, MAX_SUMMARY_LENGTH - 1)}…`
    : firstLine;
}
