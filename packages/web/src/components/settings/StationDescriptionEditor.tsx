import React from 'react';
import { Button } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faCode, faListUl } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { STATION_DESCRIPTION_MAX_LENGTH, type StationDescriptionFormat } from '@tx5dr/contracts';
import { RichContentEditor } from '../content/RichContentEditor';
import { SettingsPage } from './SettingsLayout';
import { STATION_DESCRIPTION_TEMPLATES } from './stationDescriptionTemplates';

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
 * right (stacked when narrow), with templates to start from while it is empty.
 * Changes stay in the settings draft until saved.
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

  const templates = (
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
  );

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
      <RichContentEditor
        value={description}
        format={format}
        maxLength={STATION_DESCRIPTION_MAX_LENGTH}
        isDisabled={isDisabled}
        onChange={onChange}
        sourceLabel={t('stationInfo.descriptionEditor.source')}
        previewTitle={t('stationInfo.description')}
        emptyPreview={templates}
      />
    </SettingsPage>
  );
};
