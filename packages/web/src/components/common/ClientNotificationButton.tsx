import { useState } from 'react';
import { Button, Popover, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBell, faBellSlash } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useClientNotifications } from '../../notifications/ClientNotificationProvider';
import { ClientNotificationSettings } from '../settings/ClientNotificationSettings';

export function ClientNotificationButton() {
  const { t } = useTranslation('settings');
  const { preferences, qso, soundStatus } = useClientNotifications();
  const [open, setOpen] = useState(false);
  const enabled = preferences.qsoEnabled || preferences.replyEnabled;
  const warning = (preferences.qsoEnabled && !qso.state.isEffectivelyEnabled)
    || (preferences.replyEnabled && soundStatus !== 'ready');
  const active = qso.state.isEffectivelyEnabled || (preferences.replyEnabled && soundStatus === 'ready');
  const color = warning ? 'text-warning-soft-foreground' : active ? 'text-success-soft-foreground' : 'text-muted/75';
  const title = t('clientNotifications.title');

  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      {/* The tooltip and the popover share the button; the tooltip is off while the popover is open. */}
      <Tooltip delay={300} isDisabled={open}>
        <Button isIconOnly variant="ghost" size="sm" aria-label={title} className={color}>
          <FontAwesomeIcon icon={enabled ? faBell : faBellSlash} className="text-sm" />
        </Button>
        <Tooltip.Content>{title}</Tooltip.Content>
      </Tooltip>
      <Popover.Content placement="bottom end" className="w-80 max-w-[calc(100vw-24px)] rounded-lg">
        <Popover.Dialog aria-label={title}>
          <div
            className="flex w-full min-w-0 flex-col gap-4"
            onKeyDownCapture={event => {
              if (event.key === 'Escape' && !event.currentTarget.querySelector('[aria-haspopup="listbox"][aria-expanded="true"]')) {
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
              }
            }}
          >
            <h3 className="text-sm font-semibold">{title}</h3>
            {open && <ClientNotificationSettings />}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
