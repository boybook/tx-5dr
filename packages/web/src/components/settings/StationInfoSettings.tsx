import React, { useState, useEffect, forwardRef, useImperativeHandle, useCallback } from 'react';
import { Description, Input, Label, TextArea, TextField } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { api } from '@tx5dr/core';
import { sanitizeGridInput, type StationInfo } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { useRadioActions } from '../../store/radioStore';
import { SettingsBlock, SettingsPage, SettingsSection } from './SettingsLayout';

const logger = createLogger('StationInfoSettings');

export interface StationInfoSettingsRef {
  hasUnsavedChanges: () => boolean;
  save: () => Promise<void>;
}

interface StationInfoSettingsProps {
  onUnsavedChanges?: (hasChanges: boolean) => void;
}

export const StationInfoSettings = forwardRef<StationInfoSettingsRef, StationInfoSettingsProps>(({ onUnsavedChanges }, ref) => {
  const { t } = useTranslation('settings');
  const { dispatch } = useRadioActions();
  const [localInfo, setLocalInfo] = useState<StationInfo>({});
  const [savedInfo, setSavedInfo] = useState<StationInfo>({});
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    api.getStationInfo().then(resp => {
      setLocalInfo(resp.data);
      setSavedInfo(resp.data);
    }).catch(err => {
      logger.error('Failed to load station info', err);
    });
  }, []);

  const hasUnsavedChanges = useCallback(
    () => JSON.stringify(localInfo) !== JSON.stringify(savedInfo),
    [localInfo, savedInfo]
  );

  useEffect(() => {
    onUnsavedChanges?.(hasUnsavedChanges());
  }, [localInfo, savedInfo, hasUnsavedChanges, onUnsavedChanges]);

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

  useImperativeHandle(ref, () => ({ hasUnsavedChanges, save }));

  const updateQth = (field: 'grid' | 'location' | 'latitude' | 'longitude', value: string) => {
    if (field === 'latitude' || field === 'longitude') {
      const num = value === '' ? undefined : parseFloat(value);
      setLocalInfo(prev => ({ ...prev, qth: { ...prev.qth, [field]: isNaN(num as number) ? undefined : num } }));
    } else if (field === 'grid') {
      setLocalInfo(prev => ({ ...prev, qth: { ...prev.qth, grid: sanitizeGridInput(value) } }));
    } else {
      setLocalInfo(prev => ({ ...prev, qth: { ...prev.qth, [field]: value } }));
    }
  };

  return (
    <SettingsPage
      title={t('tab.stationInfo')}
      description={t('stationInfo.pageDescription', 'Callsign, location and introduction of this station.')}
    >
      <SettingsSection>
        <SettingsBlock>
          <div className="flex flex-col gap-3">
            <TextField
              fullWidth
              value={localInfo.callsign ?? ''}
              onChange={v => setLocalInfo(prev => ({ ...prev, callsign: v }))}
              isDisabled={isSaving}
            >
              <Label>{t('stationInfo.callsign')}</Label>
              <Input placeholder={t('stationInfo.callsignPlaceholder')} />
            </TextField>
            <TextField
              fullWidth
              value={localInfo.name ?? ''}
              onChange={v => setLocalInfo(prev => ({ ...prev, name: v }))}
              isDisabled={isSaving}
            >
              <Label>{t('stationInfo.name')}</Label>
              <Input placeholder={t('stationInfo.namePlaceholder')} />
            </TextField>
          </div>
        </SettingsBlock>
        <SettingsBlock>
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <TextField
                fullWidth
                value={localInfo.qth?.grid ?? ''}
                onChange={v => updateQth('grid', v)}
                isDisabled={isSaving}
                maxLength={8}
              >
                <Label>{t('stationInfo.qthGrid')}</Label>
                <Input placeholder="FN31" />
                <Description>{t('stationInfo.qthGridDesc')}</Description>
              </TextField>
              <TextField
                fullWidth
                value={localInfo.qth?.location ?? ''}
                onChange={v => updateQth('location', v)}
                isDisabled={isSaving}
              >
                <Label>{t('stationInfo.qthLocation')}</Label>
                <Input placeholder={t('stationInfo.qthLocationPlaceholder')} />
              </TextField>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <TextField
                fullWidth
                type="number"
                value={localInfo.qth?.latitude != null ? String(localInfo.qth.latitude) : ''}
                onChange={v => updateQth('latitude', v)}
                isDisabled={isSaving}
              >
                <Label>{t('stationInfo.qthLatitude')}</Label>
                <Input placeholder="39.9042" step="any" />
                <Description>{t('stationInfo.qthLatitudeDesc')}</Description>
              </TextField>
              <TextField
                fullWidth
                type="number"
                value={localInfo.qth?.longitude != null ? String(localInfo.qth.longitude) : ''}
                onChange={v => updateQth('longitude', v)}
                isDisabled={isSaving}
              >
                <Label>{t('stationInfo.qthLongitude')}</Label>
                <Input placeholder="116.4074" step="any" />
                <Description>{t('stationInfo.qthLongitudeDesc')}</Description>
              </TextField>
            </div>
          </div>
        </SettingsBlock>
        <SettingsBlock>
          <TextField
            fullWidth
            value={localInfo.description ?? ''}
            onChange={v => setLocalInfo(prev => ({ ...prev, description: v }))}
            isDisabled={isSaving}
          >
            <Label>{t('stationInfo.description')}</Label>
            <TextArea placeholder={t('stationInfo.descriptionPlaceholder')} rows={4} />
            <Description>{t('stationInfo.descriptionDesc')}</Description>
          </TextField>
        </SettingsBlock>
      </SettingsSection>
    </SettingsPage>
  );
});

StationInfoSettings.displayName = 'StationInfoSettings';
