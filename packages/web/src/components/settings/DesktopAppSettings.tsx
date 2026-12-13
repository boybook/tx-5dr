import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ListBox, Select } from '@heroui/react';
import { createLogger } from '../../utils/logger';
import { isMacOS } from '../../utils/config';
import { hasDesktopCapability } from '../../utils/desktopBridge';
import { openStationManager } from '../../utils/desktopStations';
import { SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import { isElectronRuntime, toSettingsSaveError } from './systemSettingsShared';

const logger = createLogger('DesktopAppSettings');

/**
 * Settings section for the desktop app only (renders nothing elsewhere): what closing the
 * window does, and a shortcut to the station manager.
 */
export const DesktopAppSettings: React.FC = () => {
  const isElectron = isElectronRuntime();
  const showCloseBehavior = isElectron && !isMacOS();
  const showStations = isElectron && hasDesktopCapability('stations');
  const { t } = useTranslation();
  if (!showCloseBehavior && !showStations) return null;
  return (
    <SettingsSection title={t('system.desktopAppTitle')}>
      {showCloseBehavior && <CloseBehaviorRow />}
      {showStations && (
        <SettingsRow
          label={t('system.desktopStations')}
          description={t('system.desktopStationsDesc')}
          control={(
            <Button size="sm" variant="outline" onPress={() => { void openStationManager(); }}>
              {t('system.desktopStationsOpen')}
            </Button>
          )}
        />
      )}
    </SettingsSection>
  );
};

const CloseBehaviorRow: React.FC = () => {
  const { t } = useTranslation();
  const [closeBehavior, setCloseBehavior] = useState('ask');
  const [originalCloseBehavior, setOriginalCloseBehavior] = useState('ask');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const value = await window.electronAPI?.config?.get('closeBehavior');
        if (typeof value === 'string') {
          setCloseBehavior(value);
          setOriginalCloseBehavior(value);
        }
      } catch (err) {
        logger.debug('Close behaviour is not available', err);
      }
    })();
  }, []);

  useSettingsDraft({
    isDirty: closeBehavior !== originalCloseBehavior,
    save: async () => {
      setIsSaving(true);
      try {
        await window.electronAPI?.config?.set('closeBehavior', closeBehavior);
        setOriginalCloseBehavior(closeBehavior);
      } catch (err) {
        logger.error('Failed to save close behaviour:', err);
        throw toSettingsSaveError(err, t('system.saveFailed'));
      } finally {
        setIsSaving(false);
      }
    },
    discard: () => setCloseBehavior(originalCloseBehavior),
  });

  return (
      <SettingsRow
        label={t('system.closeBehavior')}
        description={t('system.closeBehaviorDesc')}
        control={(
          <Select
            aria-label={t('system.closeBehavior')}
            value={closeBehavior}
            onChange={(key) => {
              const value = key as string;
              if (value) setCloseBehavior(value);
            }}
            isDisabled={isSaving}
            className="w-44"
          >
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                <ListBox.Item key="ask" id="ask">{t('system.closeBehaviorAsk')}<ListBox.ItemIndicator /></ListBox.Item>
                <ListBox.Item key="tray" id="tray">{t('system.closeBehaviorTray')}<ListBox.ItemIndicator /></ListBox.Item>
                <ListBox.Item key="quit" id="quit">{t('system.closeBehaviorQuit')}<ListBox.ItemIndicator /></ListBox.Item>
              </ListBox>
            </Select.Popover>
          </Select>
        )}
      />
  );
};
