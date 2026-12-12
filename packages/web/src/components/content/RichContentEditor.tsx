import React, { useEffect, useState } from 'react';
import { Tabs, TextArea, TextField } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import type { StationDescriptionFormat } from '@tx5dr/contracts';
import { RichContent } from './RichContent';

/** An HTML preview reloads its frame, so it waits for a pause in typing. */
const HTML_PREVIEW_DELAY_MS = 400;

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (delay <= 0) {
      setDebounced(value);
      return;
    }
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return delay <= 0 ? value : debounced;
}

interface RichContentEditorProps {
  value: string;
  format: StationDescriptionFormat;
  maxLength: number;
  isDisabled?: boolean;
  onChange: (value: string, format: StationDescriptionFormat) => void;
  /** Accessible names of the source field and the preview frame. */
  sourceLabel: string;
  previewTitle: string;
  /** Overrides the station-introduction example in the empty source field. */
  placeholder?: string;
  /** Shown in the preview while the source is empty, e.g. templates to start from. */
  emptyPreview?: React.ReactNode;
  /** Panel height side by side; stacked, the preview fits its content up to a limit. */
  tall?: boolean;
}

/**
 * Writing text for visitors, in Markdown or HTML: the format switch and length, the
 * source and, beside it (below it when narrow), what visitors will see. Used for the
 * station introduction and announcements.
 */
export const RichContentEditor: React.FC<RichContentEditorProps> = ({
  value,
  format,
  maxLength,
  isDisabled,
  onChange,
  sourceLabel,
  previewTitle,
  placeholder,
  emptyPreview,
  tall = true,
}) => {
  const { t } = useTranslation('settings');
  const preview = useDebounced(value, format === 'html' ? HTML_PREVIEW_DELAY_MS : 0);
  const tooLong = value.length > maxLength;
  const isEmpty = value.trim() === '';
  // Side by side both panels share one height. Stacked, the preview is only as tall as
  // what it shows, up to a limit, so an empty state does not sit in a tall empty box.
  const editorHeight = tall ? 'h-80 @3xl:h-[34rem]' : 'h-56 @3xl:h-80';
  const previewHeight = tall ? 'max-h-96 @3xl:h-[34rem] @3xl:max-h-none' : 'max-h-80 @3xl:h-80 @3xl:max-h-none';

  return (
    <div className="@container flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          selectedKey={format}
          onSelectionChange={(key) => onChange(value, key as StationDescriptionFormat)}
          isDisabled={isDisabled}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t('stationInfo.descriptionEditor.format')}>
              <Tabs.Tab id="markdown" className="w-auto px-3">
                Markdown
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="html" className="w-auto px-3">
                HTML
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <span className={`font-mono text-xs tabular-nums ${tooLong ? 'text-danger' : 'text-muted'}`}>
          {t('stationInfo.descriptionEditor.length', {
            count: value.length.toLocaleString(),
            max: maxLength.toLocaleString(),
          })}
        </span>
      </div>

      <div className="grid gap-3 @3xl:grid-cols-2">
        <TextField
          fullWidth
          aria-label={sourceLabel}
          value={value}
          onChange={(next) => onChange(next, format)}
          isDisabled={isDisabled}
          isInvalid={tooLong}
          className={editorHeight}
        >
          <TextArea
            spellCheck={false}
            // Source reads better with its lines as written; long ones scroll sideways.
            wrap="off"
            placeholder={placeholder ?? t(format === 'html'
              ? 'stationInfo.descriptionEditor.placeholderHtml'
              : 'stationInfo.descriptionEditor.placeholderMarkdown')}
            className="h-full resize-none font-mono text-xs leading-5"
          />
        </TextField>

        <section
          aria-label={t('stationInfo.descriptionEditor.preview')}
          className={`${previewHeight} overflow-auto rounded-2xl border border-separator bg-surface p-4`}
        >
          {isEmpty ? (
            emptyPreview ?? <p className="text-xs text-muted">{t('stationInfo.descriptionEditor.previewEmptyPlain')}</p>
          ) : (
            <RichContent source={preview} format={format} title={previewTitle} />
          )}
        </section>
      </div>

      <p className="px-1 text-xs leading-5 text-muted">
        {tooLong
          ? <span className="text-danger">{t('stationInfo.descriptionEditor.tooLong', { max: maxLength.toLocaleString() })}</span>
          : t(format === 'html' ? 'stationInfo.descriptionEditor.hintHtml' : 'stationInfo.descriptionEditor.hintMarkdown')}
      </p>
    </div>
  );
};
