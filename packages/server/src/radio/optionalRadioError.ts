import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../utils/errors/RadioError.js';

const RECOVERABLE_OPTIONAL_ERROR_PATTERNS = [
  'not supported by this radio',
  'unsupported command',
  'not enabled for active profile',
  'feature not available',
  'invalid parameter',
  'protocol error',
];

const EXPLICIT_UNSUPPORTED_FEATURE_PATTERNS = [
  'feature not implemented',
  'feature not available',
  'not supported by this radio',
  'unsupported command',
  'not enabled for active profile',
];

function collectErrorMessages(error: unknown, messages: string[] = []): string[] {
  if (error instanceof RadioError) {
    messages.push(error.message, error.userMessage);
    if (error.cause && error.cause !== error) {
      collectErrorMessages(error.cause, messages);
    }
    return messages;
  }

  if (error instanceof Error) {
    messages.push(error.message);
    return messages;
  }

  messages.push(String(error));
  return messages;
}

export function isRecoverableOptionalRadioError(error: unknown): boolean {
  if (
    error instanceof RadioError
    && error.code === RadioErrorCode.INVALID_OPERATION
    && error.severity === RadioErrorSeverity.WARNING
    && error.context?.recoverable === true
  ) {
    return true;
  }

  return collectErrorMessages(error).some((message) => {
    const lowerMessage = message.toLowerCase();
    return RECOVERABLE_OPTIONAL_ERROR_PATTERNS.some((pattern) => lowerMessage.includes(pattern));
  });
}

/**
 * Narrower than `isRecoverableOptionalRadioError`: excludes protocol, parameter,
 * timeout, IO, and rejection errors so a transient failure is never classified
 * as an unsupported/unobservable radio feature.
 */
export function isExplicitUnsupportedRadioFeatureError(error: unknown): boolean {
  return collectErrorMessages(error).some((message) => {
    const lowerMessage = message.toLowerCase();
    return EXPLICIT_UNSUPPORTED_FEATURE_PATTERNS.some((pattern) => lowerMessage.includes(pattern));
  });
}
