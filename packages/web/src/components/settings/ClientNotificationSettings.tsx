import { useState } from 'react';
import { Button, Label, ListBox, Select, Slider, Spinner, Switch, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlay, faSliders, faVolumeHigh } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { activityStates } from '../../notifications/useActivitySupport';
import { useClientNotifications } from '../../notifications/ClientNotificationProvider';
import { NOTIFICATION_SOUND_IDS, type NotificationSoundId } from '../../notifications/clientNotificationPreferences';
import { openSystemNotificationSettings } from '../../notifications/notificationDriver';

export function ClientNotificationSettings() {
  const { t } = useTranslation('settings');
  const { activity, preferences, qso, player, soundStatus, update, setReplyEnabled } = useClientNotifications();
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const qsoState = qso.state;

  const saveResult = (saved: boolean) => setError(saved ? null : t('clientNotifications.storageError'));
  const toggleQso = async (enabled: boolean) => {
    setError(null);
    if (!enabled) { saveResult(qso.disable()); return; }
    setPending(true);
    try {
      const result = await qso.enable();
      if (!result.ok) {
        const key = result.reason === 'storage' ? 'clientNotifications.storageError'
          : result.reason === 'denied' ? 'qsoNotifications.blockedDescription'
            : result.reason === 'unsupported' ? 'qsoNotifications.unsupportedDescription'
              : 'qsoNotifications.permissionPendingDescription';
        setError(t(key));
      }
    } finally { setPending(false); }
  };
  const preview = async () => {
    setPreviewing(true);
    try { await player.preview(preferences.replySound); }
    finally { setPreviewing(false); }
  };
  const needsAudio = preferences.replyEnabled && soundStatus !== 'ready';

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">{t('qsoNotifications.title')}</div>
          <div className={`text-xs ${qsoState.preferenceEnabled && !qsoState.isEffectivelyEnabled ? 'text-warning-soft-foreground' : 'text-muted'}`}>
            {t(`qsoNotifications.status.${qsoState.status === 'needs-permission' ? 'needsPermission' : qsoState.status}`)}
          </div>
        </div>
        <Switch
          className="shrink-0"
          isSelected={qsoState.preferenceEnabled}
          isDisabled={pending || (qsoState.status === 'unsupported' && !qsoState.preferenceEnabled)}
          onChange={(enabled) => void toggleQso(enabled)}
          aria-label={t('qsoNotifications.title')}
        >
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
      </div>
      {activity?.code !== undefined && activity.code !== 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">{t('ft8Activity.title')}</div>
              <p className="text-xs text-muted">{t('ft8Activity.description')}</p>
            </div>
            <Switch className="shrink-0" aria-label={t('ft8Activity.title')} isSelected={!!preferences.ft8Activity}
              isDisabled={activity.code === 2 && !preferences.ft8Activity}
              onChange={enabled => saveResult(update({ ft8Activity: enabled }))}>
              <Switch.Content><Switch.Control><Switch.Thumb /></Switch.Control></Switch.Content>
            </Switch>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span role="status" className="text-xs text-muted">
              {t(`ft8Activity.${activityStates[activity.code] ?? 'failed'}`)}
            </span>
            <Button size="sm" variant="tertiary" isDisabled={activity.code > 1} onPress={() => void activity.preview()}>
              {t('ft8Activity.test')}
            </Button>
          </div>
        </div>
      )}
      {qsoState.status === 'needs-permission' && (
        <Button size="sm" variant="tertiary" onPress={() => void toggleQso(true)} isPending={pending}>
          {pending && <Spinner size="sm" color="current" />}
          {t('qsoNotifications.requestPermission')}
        </Button>
      )}
      {qsoState.status === 'blocked' && (
        <div className="space-y-2 text-xs text-warning-soft-foreground">
          <p>{t('qsoNotifications.blockedDescription')}</p>
          {typeof window !== 'undefined' && window.Tx5drAndroidNotifications?.openSettings && (
            <Button size="sm" variant="tertiary" onPress={() => { openSystemNotificationSettings(); }}>
              {t('qsoNotifications.openSettings')}
            </Button>
          )}
        </div>
      )}
      {qsoState.status === 'unsupported' && (
        <p className="text-xs text-muted">{t('qsoNotifications.unsupportedDescription')}</p>
      )}
      <div className="border-t border-separator pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 flex-1 text-sm font-medium">{t('clientNotifications.replyTitle')}</span>
          <Tooltip delay={300}>
            <Button
              isIconOnly size="sm" variant="ghost" className="h-8 w-8 min-w-8 shrink-0 text-muted"
              aria-label={t('clientNotifications.soundSettings')} aria-expanded={expanded}
              onPress={() => setExpanded(value => !value)}
            ><FontAwesomeIcon icon={faSliders} /></Button>
            <Tooltip.Content>{t('clientNotifications.soundSettings')}</Tooltip.Content>
          </Tooltip>
          <Switch className="shrink-0" isSelected={preferences.replyEnabled}
            isDisabled={soundStatus === 'unsupported' && !preferences.replyEnabled}
            onChange={value => saveResult(setReplyEnabled(value))}
            aria-label={t('clientNotifications.replyTitle')}
          >
            <Switch.Content>
              <Switch.Control>
                <Switch.Thumb />
              </Switch.Control>
            </Switch.Content>
          </Switch>
        </div>
      </div>
      {(needsAudio || soundStatus === 'error' || soundStatus === 'unsupported') && (
        <div className="flex items-center justify-between gap-2 text-xs text-warning-soft-foreground" role="status">
          <span>{t(`clientNotifications.audioStatus.${soundStatus}`)}</span>
          {soundStatus !== 'unsupported' && (
            <Tooltip delay={300}>
              <Button isIconOnly size="sm" variant="tertiary" aria-label={t('clientNotifications.activateAudio')}
                onPress={() => { void player.unlock().then(() => player.prepare(preferences.replySound)); }}>
                <FontAwesomeIcon icon={faVolumeHigh} />
              </Button>
              <Tooltip.Content>{t('clientNotifications.activateAudio')}</Tooltip.Content>
            </Tooltip>
          )}
        </div>
      )}
      {expanded && (
        <div className="flex flex-col gap-3 border-t border-separator pt-3">
          <div className="flex items-end gap-2">
            <Select
              fullWidth
              className="min-w-0 flex-1"
              value={preferences.replySound}
              onChange={key => {
                const sound = key as NotificationSoundId | null;
                if (sound) saveResult(update({ replySound: sound }));
              }}
            >
              <Label>{t('clientNotifications.sound')}</Label>
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {NOTIFICATION_SOUND_IDS.map(sound => (
                    <ListBox.Item key={sound} id={sound} textValue={t(`clientNotifications.sounds.${sound}`)}>
                      {t(`clientNotifications.sounds.${sound}`)}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
            <Tooltip delay={300}>
              <Button isIconOnly size="sm" variant="tertiary" className="h-8 w-8 min-w-8"
                aria-busy={previewing} isDisabled={soundStatus === 'unsupported'}
                aria-label={t('clientNotifications.preview')} onPress={() => void preview()}>
                <FontAwesomeIcon icon={faPlay} className={previewing ? 'animate-pulse' : ''} />
              </Button>
              <Tooltip.Content>{t('clientNotifications.preview')}</Tooltip.Content>
            </Tooltip>
          </div>
          <Slider
            minValue={0} maxValue={100} step={1}
            value={Math.round(preferences.replyVolume * 100)}
            onChange={value => saveResult(update({ replyVolume: (Array.isArray(value) ? value[0] : value) / 100 }))}
          >
            <Label>{t('clientNotifications.volume')}</Label>
            <Slider.Output />
            <Slider.Track>
              <Slider.Fill />
              <Slider.Thumb />
            </Slider.Track>
          </Slider>
        </div>
      )}
      {error && <p className="text-xs text-danger-soft-foreground" role="alert">{error}</p>}
    </div>
  );
}
