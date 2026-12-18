import { useState } from 'react';
import { Button, Popover, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBell, faBellSlash } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useClientNotifications } from '../../notifications/ClientNotificationProvider';
import { ClientNotificationSettings } from '../settings/ClientNotificationSettings';

export function ClientNotificationButton() {
  const { t } = useTranslation('settings');
  const { preferences, qso, soundStatus, activity } = useClientNotifications();
  const [open, setOpen] = useState(false);
  const island = !!preferences.ft8Activity && (activity?.code === 1 || activity?.code === 3);
  const enabled = island || preferences.qsoEnabled || preferences.replyEnabled;
  // Audio stays 'locked' until the first click or key press on the page, which
  // unlocks it. That is not a fault, so the bell shows the reply sound as on;
  // the settings popover still explains it and offers to unlock at once.
  const replySoundOk = soundStatus === 'ready' || soundStatus === 'locked';
  const warning = (preferences.qsoEnabled && !qso.state.isEffectivelyEnabled)
    || (preferences.replyEnabled && !replySoundOk);
  const active = island || qso.state.isEffectivelyEnabled || (preferences.replyEnabled && replySoundOk);
  const color = warning ? 'text-warning-soft-foreground' : active ? 'text-success' : 'text-muted/75';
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
