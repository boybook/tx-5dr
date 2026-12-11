import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Chip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faSliders } from '@fortawesome/free-solid-svg-icons';
import { RadioConnectionStatus, type RadioProfile } from '@tx5dr/contracts';
import { useProfiles, useRadioConnectionState } from '../../store/radioStore';
import { getRadioTypeLabel } from '../radio/profile/radioProfileLabels';
import { SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';

const STATUS_COLOR: Record<RadioConnectionStatus, 'success' | 'warning' | 'default' | 'danger'> = {
  [RadioConnectionStatus.CONNECTED]: 'success',
  [RadioConnectionStatus.CONNECTING]: 'warning',
  [RadioConnectionStatus.RECONNECTING]: 'warning',
  [RadioConnectionStatus.DISCONNECTED]: 'default',
  [RadioConnectionStatus.NOT_CONFIGURED]: 'default',
  [RadioConnectionStatus.CONNECTION_LOST]: 'danger',
};

/**
 * "Radio & audio": what the active radio profile connects to, and every profile on this
 * station. Editing, switching and creating profiles stay in the profile dialog, which
 * the button opens; this page has no drafts of its own.
 */
export const RadioProfileSettings: React.FC<{ onOpenProfiles: () => void }> = ({ onOpenProfiles }) => {
  const { t } = useTranslation('settings');
  const { t: tRadio } = useTranslation('radio');
  const { profiles, activeProfile } = useProfiles();
  const { radioConnectionStatus, radioInfo } = useRadioConnectionState();

  const audioLabel = (profile: RadioProfile, direction: 'input' | 'output') => {
    if (profile.audioLockedToRadio) return t('radioProfilePage.audioFromRadio');
    const name = direction === 'input' ? profile.audio.inputDeviceName : profile.audio.outputDeviceName;
    return name || t('radioProfilePage.audioDefault');
  };

  return (
    <SettingsPage
      title={t('nav.pages.radio_profile')}
      description={t('radioProfilePage.description')}
      actions={(
        <Button variant="primary" onPress={onOpenProfiles}>
          <FontAwesomeIcon icon={faSliders} />
          {t('radioProfilePage.manage')}
        </Button>
      )}
    >
      {activeProfile ? (
        <SettingsSection
          title={t('radioProfilePage.current')}
          actions={(
            <Chip size="sm" variant="soft" color={STATUS_COLOR[radioConnectionStatus] ?? 'default'}>
              <Chip.Label>{t(`radioProfilePage.status.${radioConnectionStatus}`)}</Chip.Label>
            </Chip>
          )}
        >
          <SettingsRow label={t('radioProfilePage.profileName')} control={<span className="text-sm text-foreground">{activeProfile.name}</span>} />
          <SettingsRow label={t('radioProfilePage.connection')} control={<span className="text-sm text-muted">{getRadioTypeLabel(activeProfile.radio, tRadio)}</span>} />
          {radioInfo && (
            <SettingsRow
              label={t('radioProfilePage.radio')}
              control={<span className="text-sm text-muted">{`${radioInfo.manufacturer} ${radioInfo.model}`.trim()}</span>}
            />
          )}
          <SettingsRow label={t('radioProfilePage.audioInput')} control={<span className="text-sm text-muted">{audioLabel(activeProfile, 'input')}</span>} />
          <SettingsRow label={t('radioProfilePage.audioOutput')} control={<span className="text-sm text-muted">{audioLabel(activeProfile, 'output')}</span>} />
          {activeProfile.description && (
            <SettingsRow label={t('radioProfilePage.notes')} description={activeProfile.description} />
          )}
        </SettingsSection>
      ) : (
        <SettingsSection title={t('radioProfilePage.current')}>
          <SettingsRow label={t('radioProfilePage.none')} description={t('radioProfilePage.noneDesc')} />
        </SettingsSection>
      )}

      {profiles.length > 0 && (
        <SettingsSection
          title={t('radioProfilePage.all', { count: profiles.length })}
          description={t('radioProfilePage.allDesc')}
        >
          {profiles.map((profile) => (
            <SettingsRow
              key={profile.id}
              label={profile.name}
              description={getRadioTypeLabel(profile.radio, tRadio)}
              control={profile.id === activeProfile?.id ? (
                <Chip size="sm" variant="soft" color="success"><Chip.Label>{t('radioProfilePage.inUse')}</Chip.Label></Chip>
              ) : undefined}
            />
          ))}
        </SettingsSection>
      )}
    </SettingsPage>
  );
};
