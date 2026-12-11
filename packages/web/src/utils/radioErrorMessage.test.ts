import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { localizeRadioErrorMessage } from './radioErrorMessage';

const translations: Record<string, string> = {
  'radio:error.pttReleaseFailed': 'PTT release unconfirmed',
  'errors:code.DEVICE_ERROR.userMessage': 'Device error',
};

const i18n = {
  t: ((key: string) => translations[key] ?? key) as unknown as TFunction,
  exists: (key: string) => key in translations,
};

const hamlibTrace = 'PTT release failed: \nIO error\n\n****4:frame.c(144):icom_one_transaction entered\nwrite_block():1134 failed -1 - Device not configured';

describe('localizeRadioErrorMessage', () => {
  it('prefers the server-provided i18n key', () => {
    expect(localizeRadioErrorMessage({ userMessage: hamlibTrace, userMessageKey: 'radio:error.pttReleaseFailed' }, i18n))
      .toBe('PTT release unconfirmed');
  });

  it('keeps a short curated user message', () => {
    expect(localizeRadioErrorMessage({ userMessage: 'Radio connection failed', code: 'DEVICE_ERROR' }, i18n))
      .toBe('Radio connection failed');
  });

  it('never shows a multi-line native trace as the summary', () => {
    expect(localizeRadioErrorMessage({ userMessage: hamlibTrace, code: 'DEVICE_ERROR' }, i18n)).toBe('Device error');
    expect(localizeRadioErrorMessage({ userMessage: hamlibTrace, code: 'UNKNOWN_ERROR' }, i18n)).toBe('PTT release failed:');
  });
});
