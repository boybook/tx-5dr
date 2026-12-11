import React, { useEffect, useState } from 'react';
import { Button, Tabs, TextArea, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faCode, faListUl } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { STATION_DESCRIPTION_MAX_LENGTH, type StationDescriptionFormat } from '@tx5dr/contracts';
import { RichContent } from '../content/RichContent';
import { SettingsPage } from './SettingsLayout';
import { STATION_DESCRIPTION_TEMPLATES } from './stationDescriptionTemplates';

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

interface StationDescriptionEditorProps {
  description: string;
  format: StationDescriptionFormat;
  /** Fills the templates' heading. */
  callsign: string;
  isDisabled?: boolean;
  onChange: (description: string, format: StationDescriptionFormat) => void;
  onBack: () => void;
}

/**
 * The station introduction: source on the left, the page visitors will see on the
 * right (stacked when narrow). Changes stay in the settings draft until saved.
 */
export const StationDescriptionEditor: React.FC<StationDescriptionEditorProps> = ({
  description,
  format,
  callsign,
  isDisabled,
  onChange,
  onBack,
}) => {
  const { t } = useTranslation('settings');
  const preview = useDebounced(description, format === 'html' ? HTML_PREVIEW_DELAY_MS : 0);
  const tooLong = description.length > STATION_DESCRIPTION_MAX_LENGTH;
  const isEmpty = description.trim() === '';
  // Side by side both panels share one height. Stacked, the preview is only as tall as
  // what it shows, up to a limit, so the templates do not sit in a tall empty box.
  const editorHeight = 'h-80 @3xl:h-[34rem]';
  const previewHeight = 'max-h-96 @3xl:h-[34rem] @3xl:max-h-none';

  return (
    <SettingsPage
      title={(
        <span className="flex items-center gap-2">
          <Button isIconOnly size="sm" variant="ghost" aria-label={t('stationInfo.descriptionEditor.back')} onPress={onBack}>
            <FontAwesomeIcon icon={faArrowLeft} />
          </Button>
          {t('stationInfo.description')}
        </span>
      )}
      description={t('stationInfo.descriptionDesc')}
    >
      <div className="@container flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            selectedKey={format}
            onSelectionChange={(key) => onChange(description, key as StationDescriptionFormat)}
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
              count: description.length.toLocaleString(),
              max: STATION_DESCRIPTION_MAX_LENGTH.toLocaleString(),
            })}
          </span>
        </div>

        <div className="grid gap-3 @3xl:grid-cols-2">
          <TextField
            fullWidth
            aria-label={t('stationInfo.descriptionEditor.source')}
            value={description}
            onChange={(value) => onChange(value, format)}
            isDisabled={isDisabled}
            isInvalid={tooLong}
            className={editorHeight}
          >
            <TextArea
              spellCheck={false}
              // Source reads better with its lines as written; long ones scroll sideways.
              wrap="off"
              placeholder={t(format === 'html'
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
              <div className="flex flex-col gap-3 @3xl:h-full @3xl:justify-center">
                <p className="text-sm font-medium text-foreground">{t('stationInfo.descriptionEditor.templates')}</p>
                <div className="grid gap-2 sm:grid-cols-2 @3xl:grid-cols-1 @5xl:grid-cols-2">
                  {STATION_DESCRIPTION_TEMPLATES.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => onChange(template.build(t, callsign || 'TX-5DR'), template.format)}
                      className="flex items-start gap-3 rounded-xl border border-separator bg-background p-3 text-left transition-colors hover:border-accent hover:bg-accent/5 disabled:opacity-50"
                    >
                      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-xs text-accent">
                        <FontAwesomeIcon icon={template.format === 'html' ? faCode : faListUl} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-foreground">
                          {t(`stationInfo.descriptionEditor.template.${template.id}Name`)}
                        </span>
                        <span className="block text-xs text-muted">
                          {t(`stationInfo.descriptionEditor.template.${template.id}Desc`)}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted">{t('stationInfo.descriptionEditor.previewEmpty')}</p>
              </div>
            ) : (
              <RichContent source={preview} format={format} title={t('stationInfo.description')} />
            )}
          </section>
        </div>

        <p className="px-1 text-xs leading-5 text-muted">
          {tooLong
            ? <span className="text-danger">{t('stationInfo.descriptionEditor.tooLong', { max: STATION_DESCRIPTION_MAX_LENGTH.toLocaleString() })}</span>
            : t(format === 'html' ? 'stationInfo.descriptionEditor.hintHtml' : 'stationInfo.descriptionEditor.hintMarkdown')}
        </p>
      </div>
    </SettingsPage>
  );
};
