import React from 'react';
import { Button, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCog } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useUpdateNotification } from '../app/UpdateNotificationProvider';

export function SettingsButton() {
  const { t } = useTranslation('common');
  const { isUnreadUpdateAvailable, markCurrentAsRead } = useUpdateNotification();

  const handleOpenSettings = () => {
    if (isUnreadUpdateAvailable) {
      markCurrentAsRead();
      window.dispatchEvent(new CustomEvent('openSettingsModal', {
        detail: { tab: 'about' },
      }));
      return;
    }

    window.dispatchEvent(new CustomEvent('openSettingsModal', { detail: { tab: 'radio' } }));
  };

  return (
    <Tooltip delay={300}>
      <Button
        onPress={handleOpenSettings}
        isIconOnly
        variant="ghost"
        size="sm"
        aria-label={t('action.openSettings')}
        className="relative"
      >
        <FontAwesomeIcon icon={faCog} className="text-muted/75 text-sm" />
        {isUnreadUpdateAvailable && (
          <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-danger ring-2 ring-surface" />
        )}
      </Button>
      <Tooltip.Content>{t('action.openSettings')}</Tooltip.Content>
    </Tooltip>
  );
}
