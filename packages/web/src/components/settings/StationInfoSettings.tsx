import React, { useState, useEffect, useCallback } from 'react';
import { Button, Input, Switch, TextField } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import {
  PUBLIC_STATION_GRID_LENGTH,
  STATION_DESCRIPTION_MAX_LENGTH,
  sanitizeCallsignInput,
  type StationInfo,
} from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { formatCoordinates } from '../../utils/parseCoordinates';
import { useRadioActions } from '../../store/radioStore';
import { SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import { StationLocationModal, type StationPosition } from './StationLocationModal';
import { StationDescriptionEditor } from './StationDescriptionEditor';

const logger = createLogger('StationInfoSettings');

const INPUT_CLASS = 'w-44 sm:w-64';

export const StationInfoSettings: React.FC = () => {
  const { t } = useTranslation('settings');
  const { dispatch } = useRadioActions();
  const [localInfo, setLocalInfo] = useState<StationInfo>({});
  const [savedInfo, setSavedInfo] = useState<StationInfo>({});
  const [isSaving, setIsSaving] = useState(false);
  const [isLocationOpen, setIsLocationOpen] = useState(false);
  const [isEditingDescription, setIsEditingDescription] = useState(false);

  useEffect(() => {
    api.getStationInfo().then(resp => {
      setLocalInfo(resp.data);
      setSavedInfo(resp.data);
    }).catch(err => {
      logger.error('Failed to load station info', err);
    });
  }, []);

  const save = useCallback(async () => {
    setIsSaving(true);
    try {
      const resp = await api.updateStationInfo(localInfo);
      setSavedInfo(resp.data);
      setLocalInfo(resp.data);
      dispatch({ type: 'setStationInfo', payload: resp.data });
      logger.info('Station info saved');
    } catch (err) {
      logger.error('Failed to save station info', err);
      throw err;
    } finally {
      setIsSaving(false);
    }
  }, [localInfo, dispatch]);

  useSettingsDraft({
    isDirty: JSON.stringify(localInfo) !== JSON.stringify(savedInfo),
    save,
    discard: () => setLocalInfo(savedInfo),
  });

  const qth = localInfo.qth ?? {};
  const hasCoordinates = qth.latitude != null && qth.longitude != null;
  // Without coordinates the only detail visitors could miss is an 8-character grid.
  const hasPrivateDetail = hasCoordinates || (qth.grid?.length ?? 0) > PUBLIC_STATION_GRID_LENGTH;

  const setPosition = (position: StationPosition) => {
    setLocalInfo(prev => ({
      ...prev,
      qth: {
        location: prev.qth?.location,
        publicPrecise: prev.qth?.publicPrecise,
        ...position,
      },
    }));
  };

  const sourceLabel = qth.source === 'device'
    ? t('stationInfo.locationSourceDevice')
    : qth.source === 'map'
      ? t('stationInfo.locationSourceMap')
      : t('stationInfo.locationSourceManual');

  const positionSummary = hasCoordinates ? (
    <>
      <span className="font-mono text-foreground">{qth.grid}</span>
      {' · '}
      <span className="font-mono">{formatCoordinates(qth.latitude!, qth.longitude!)}</span>
      {' · '}
      {qth.accuracy != null
        ? t('stationInfo.locationSourceWithAccuracy', { source: sourceLabel, meters: qth.accuracy })
        : sourceLabel}
    </>
  ) : qth.grid ? (
    <>
      <span className="font-mono text-foreground">{qth.grid}</span>
      {' · '}
      {t('stationInfo.locationGridOnly')}
    </>
  ) : t('stationInfo.locationNotSet');

  const description = localInfo.description ?? '';
  const descriptionFormat = localInfo.descriptionFormat ?? 'markdown';

  if (isEditingDescription) {
    return (
      <StationDescriptionEditor
        description={description}
        format={descriptionFormat}
        callsign={localInfo.callsign || localInfo.name || ''}
        isDisabled={isSaving}
        onChange={(next, format) => setLocalInfo(prev => ({
          ...prev,
          // Written out even when empty or Markdown: the server merges updates, so a
          // field left out would keep its old value.
          description: next,
          descriptionFormat: format,
        }))}
        onBack={() => setIsEditingDescription(false)}
      />
    );
  }

  const descriptionSummary = description.trim() === ''
    ? t('stationInfo.descriptionEmpty')
    : (
      <span className={description.length > STATION_DESCRIPTION_MAX_LENGTH ? 'text-danger' : undefined}>
        {t('stationInfo.descriptionSummary', {
          format: descriptionFormat === 'html' ? 'HTML' : 'Markdown',
          count: description.length.toLocaleString(),
        })}
      </span>
    );

  return (
    <SettingsPage
      title={t('tab.stationInfo')}
      description={t('stationInfo.pageDescription', 'Callsign, location and introduction of this station.')}
    >
      <SettingsSection title={t('stationInfo.identitySection')}>
        <SettingsRow
          label={t('stationInfo.callsign')}
          control={(
            <TextField
              aria-label={t('stationInfo.callsign')}
              value={localInfo.callsign ?? ''}
              onChange={v => setLocalInfo(prev => ({ ...prev, callsign: sanitizeCallsignInput(v) }))}
              isDisabled={isSaving}
              className={INPUT_CLASS}
            >
              <Input placeholder={t('stationInfo.callsignPlaceholder')} autoCapitalize="characters" className="font-mono" />
            </TextField>
          )}
        />
        <SettingsRow
          label={t('stationInfo.name')}
          control={(
            <TextField
              aria-label={t('stationInfo.name')}
              value={localInfo.name ?? ''}
              onChange={v => setLocalInfo(prev => ({ ...prev, name: v }))}
              isDisabled={isSaving}
              className={INPUT_CLASS}
            >
              <Input placeholder={t('stationInfo.namePlaceholder')} />
            </TextField>
          )}
        />
      </SettingsSection>

      <SettingsSection title={t('stationInfo.locationSection')} description={t('stationInfo.locationSectionDesc')}>
        <SettingsRow
          label={t('stationInfo.location')}
          description={positionSummary}
          control={(
            <Button size="sm" variant="outline" onPress={() => setIsLocationOpen(true)} isDisabled={isSaving}>
              {t('stationInfo.locationEdit')}
            </Button>
          )}
        />
        <SettingsRow
          label={t('stationInfo.qthLocation')}
          description={t('stationInfo.qthLocationDesc')}
          control={(
            <TextField
              aria-label={t('stationInfo.qthLocation')}
              value={qth.location ?? ''}
              onChange={v => setLocalInfo(prev => ({ ...prev, qth: { ...prev.qth, location: v } }))}
              isDisabled={isSaving}
              className={INPUT_CLASS}
            >
              <Input placeholder={t('stationInfo.qthLocationPlaceholder')} />
            </TextField>
          )}
        />
        <SettingsRow
          label={t('stationInfo.publicPrecise')}
          description={t('stationInfo.publicPreciseDesc')}
          control={(
            <Switch
              aria-label={t('stationInfo.publicPrecise')}
              isSelected={qth.publicPrecise === true}
              onChange={enabled => setLocalInfo(prev => ({
                ...prev,
                qth: { ...prev.qth, publicPrecise: enabled || undefined },
              }))}
              isDisabled={isSaving || (!hasPrivateDetail && qth.publicPrecise !== true)}
            >
              <Switch.Content>
                <Switch.Control>
                  <Switch.Thumb />
                </Switch.Control>
              </Switch.Content>
            </Switch>
          )}
        />
      </SettingsSection>

      <SettingsSection title={t('stationInfo.descriptionSection')}>
        <SettingsRow
          label={t('stationInfo.description')}
          description={descriptionSummary}
          control={(
            <Button size="sm" variant="outline" onPress={() => setIsEditingDescription(true)} isDisabled={isSaving}>
              {t('stationInfo.descriptionEdit')}
            </Button>
          )}
        />
      </SettingsSection>

      <StationLocationModal
        isOpen={isLocationOpen}
        position={qth}
        onClose={() => setIsLocationOpen(false)}
        onApply={setPosition}
      />
    </SettingsPage>
  );
};
