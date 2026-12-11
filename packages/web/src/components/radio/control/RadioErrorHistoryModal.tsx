import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatTime, formatDateTime } from '../../../utils/dateFormatting';
import {
  Modal,
  Button,
  Chip,
  Accordion,
} from '@heroui/react';
import { useRadioErrors, type RadioErrorRecord } from '../../../store/radioStore';

interface RadioErrorHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const severityColorMap: Record<string, 'danger' | 'warning' | 'accent' | 'default'> = {
  critical: 'danger',
  error: 'danger',
  warning: 'warning',
  info: 'accent',
};


/**
 * 优先使用后端提供的 i18n key 本地化，否则回退 userMessage。
 */
function useLocalizedUserMessage(error: RadioErrorRecord): string {
  const { t, i18n } = useTranslation();
  if (error.userMessageKey && i18n.exists(error.userMessageKey)) {
    return t(error.userMessageKey, error.userMessageParams ?? {});
  }
  return error.userMessage;
}

function ErrorItemTitle({ error }: { error: RadioErrorRecord }) {
  const userMessage = useLocalizedUserMessage(error);
  return (
    <div className="flex items-center gap-2 min-w-0 w-full py-0.5">
      <Chip
        size="sm"
        color={severityColorMap[error.severity] || 'default'}
        variant="soft"
        className="shrink-0"
      >
        <Chip.Label>{error.severity}</Chip.Label>
      </Chip>
      {error.profileName && (
        <Chip size="sm" variant="secondary" className="shrink-0">
          <Chip.Label>{error.profileName}</Chip.Label>
        </Chip>
      )}
      <span className="text-sm text-left whitespace-normal break-words leading-snug flex-1 min-w-0">
        {userMessage}
      </span>
      <span className="text-xs text-muted/75 shrink-0">
        {formatTime(error.timestamp)}
      </span>
    </div>
  );
}

function ErrorItemDetail({ error }: { error: RadioErrorRecord }) {
  const { t, i18n } = useTranslation('radio');
  const userMessage = useLocalizedUserMessage(error);
  const localizeSuggestion = (s: string): string =>
    i18n.exists(s) ? t(s) : s;
  const rawHamlibTrace =
    typeof error.context?.rawHamlibTrace === 'string'
      ? (error.context.rawHamlibTrace as string)
      : null;
  const showTechnicalSection = error.message && error.message !== userMessage;

  return (
    <div className="space-y-2 text-sm">
      <p><span className="text-muted">{t('errorHistory.time')}：</span>{formatDateTime(error.timestamp)}</p>
      <p className="whitespace-pre-wrap break-words">{userMessage}</p>
      {error.code && (
        <p><span className="text-muted">{t('errorHistory.code')}：</span><code className="text-xs">{error.code}</code></p>
      )}
      {error.suggestions.length > 0 && (
        <div>
          <span className="text-muted">{t('errorHistory.suggestions')}：</span>
          <ul className="list-disc list-inside ml-2 mt-1 space-y-0.5">
            {error.suggestions.map((s, i) => (
              <li key={i}>{localizeSuggestion(s)}</li>
            ))}
          </ul>
        </div>
      )}
      {(showTechnicalSection || rawHamlibTrace) && (
        <details>
          <summary className="text-muted/75 cursor-pointer text-xs">
            {t('error.technicalDetails')}
          </summary>
          <pre className="text-xs bg-default p-2 rounded-sm overflow-auto max-h-48 mt-1 whitespace-pre-wrap break-words">
            {rawHamlibTrace || error.message}
          </pre>
        </details>
      )}
      {error.stack && (
        <details>
          <summary className="text-muted/75 cursor-pointer text-xs">{t('errorHistory.stack')}</summary>
          <pre className="text-xs bg-default p-2 rounded-sm overflow-auto max-h-32 mt-1 whitespace-pre-wrap break-words">
            {error.stack}
          </pre>
        </details>
      )}
    </div>
  );
}

export const RadioErrorHistoryModal: React.FC<RadioErrorHistoryModalProps> = ({ isOpen, onClose }) => {
  const { errors, clearErrors } = useRadioErrors();
  const { t } = useTranslation('radio');

  const handleClear = () => {
    clearErrors();
  };

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Container placement="center" size="lg" scroll="inside">
        {/* v2 size="2xl" */}
        <Modal.Dialog className="max-w-2xl">
          <Modal.CloseTrigger />
          <Modal.Header className="flex flex-col gap-1">
            <Modal.Heading>{t('errorHistory.title')}</Modal.Heading>
            {errors.length > 0 && (
              <span className="text-xs text-muted/75 font-normal">
                {t('errorHistory.count', { count: errors.length })}
              </span>
            )}
          </Modal.Header>
          <Modal.Body>
            {errors.length === 0 ? (
              <p className="text-muted text-center py-8">{t('errorHistory.empty')}</p>
            ) : (
              <Accordion variant="surface" allowsMultipleExpanded>
                {errors.map((error) => (
                  <Accordion.Item key={error.id} id={error.id}>
                    <Accordion.Heading>
                      <Accordion.Trigger aria-label={error.userMessage}>
                        <ErrorItemTitle error={error} />
                        <Accordion.Indicator />
                      </Accordion.Trigger>
                    </Accordion.Heading>
                    <Accordion.Panel>
                      <Accordion.Body>
                        <ErrorItemDetail error={error} />
                      </Accordion.Body>
                    </Accordion.Panel>
                  </Accordion.Item>
                ))}
              </Accordion>
            )}
          </Modal.Body>
          <Modal.Footer>
            {errors.length > 0 && (
              <Button variant="danger-soft" size="sm" onPress={handleClear}>
                {t('errorHistory.clear')}
              </Button>
            )}
            <Button variant="tertiary" onPress={onClose} size="sm">{t('common:button.close')}</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
