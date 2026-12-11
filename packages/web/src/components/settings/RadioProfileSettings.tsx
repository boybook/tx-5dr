import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { Reorder } from 'framer-motion';
import { Button, Chip, Spinner, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faGripVertical, faPen, faPlus, faRotate, faTrash } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import { RadioConnectionStatus, UserRole, type RadioProfile } from '@tx5dr/contracts';
import { addToast } from '../../utils/toast';
import { useHasMinRole } from '../../store/authStore';
import { useProfiles, useRadioActions, useRadioConnectionState, useRadioErrors } from '../../store/radioStore';
import { getRadioTypeLabel } from '../radio/profile/radioProfileLabels';
import { PowerControlButton } from '../radio/profile/PowerControlButton';
import { isProfileRedactedForModal } from '../radio/profile/profileDefaults';
import { RadioProfileEditor } from './RadioProfileEditor';
import { SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';

/** Text and dot colour for each connection status. */
const STATUS_TONE: Record<RadioConnectionStatus, { text: string; dot: string }> = {
  [RadioConnectionStatus.CONNECTED]: { text: 'text-success', dot: 'bg-success' },
  [RadioConnectionStatus.CONNECTING]: { text: 'text-warning', dot: 'bg-warning' },
  [RadioConnectionStatus.RECONNECTING]: { text: 'text-warning', dot: 'bg-warning' },
  [RadioConnectionStatus.DISCONNECTED]: { text: 'text-muted', dot: 'bg-default-hover' },
  [RadioConnectionStatus.NOT_CONFIGURED]: { text: 'text-muted', dot: 'bg-default-hover' },
  [RadioConnectionStatus.CONNECTION_LOST]: { text: 'text-danger', dot: 'bg-danger' },
};

/** States where the radio is not working and the user needs a way to connect again. */
const NEEDS_CONNECT = new Set<RadioConnectionStatus>([
  RadioConnectionStatus.DISCONNECTED,
  RadioConnectionStatus.CONNECTION_LOST,
]);

type View = { kind: 'list' } | { kind: 'create' } | { kind: 'edit'; profileId: string };

/**
 * "Radio & audio": the radio profiles of this station. The list shows what the active
 * profile is connected to and lets an admin switch, reconnect, reorder, power, create,
 * edit and delete profiles in place; editing opens the profile's form on this page.
 */
export const RadioProfileSettings: React.FC = () => {
  const { profiles } = useProfiles();
  const canManage = useHasMinRole(UserRole.ADMIN);
  const { dispatch } = useRadioActions();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [hasLoadedAdminProfiles, setHasLoadedAdminProfiles] = useState(false);

  // Fetch the profiles when the page opens, rather than relying on the cached handshake.
  useEffect(() => {
    let cancelled = false;
    api.getProfiles()
      .then((response) => {
        if (cancelled) return;
        if (canManage) setHasLoadedAdminProfiles(true);
        dispatch({ type: 'setProfiles', payload: { profiles: response.profiles, activeProfileId: response.activeProfileId } });
      })
      .catch(() => { /* keep the cached list; actions report their own errors */ });
    return () => { cancelled = true; };
  }, [canManage, dispatch]);

  const isRedacted = useCallback(
    (profile: RadioProfile) => isProfileRedactedForModal(profile, canManage, hasLoadedAdminProfiles),
    [canManage, hasLoadedAdminProfiles],
  );

  // A profile deleted elsewhere while open here falls back to the list.
  const editing = view.kind === 'edit' ? profiles.find((candidate) => candidate.id === view.profileId) : undefined;
  if (view.kind === 'create' || editing) {
    return <RadioProfileEditor key={editing?.id ?? 'new'} profile={editing ?? null} onDone={() => setView({ kind: 'list' })} />;
  }

  return (
    <ProfileList
      canManage={canManage}
      isRedacted={isRedacted}
      onCreate={() => setView({ kind: 'create' })}
      onEdit={(id) => setView({ kind: 'edit', profileId: id })}
    />
  );
};

interface ProfileListProps {
  canManage: boolean;
  isRedacted: (profile: RadioProfile) => boolean;
  onCreate: () => void;
  onEdit: (profileId: string) => void;
}

const ProfileList: React.FC<ProfileListProps> = ({ canManage, isRedacted, onCreate, onEdit }) => {
  const { t } = useTranslation('settings');
  const { t: tRadio } = useTranslation('radio');
  const { profiles, activeProfileId, activeProfile } = useProfiles();
  const { radioConnectionStatus, radioInfo, reconnectProgress } = useRadioConnectionState();
  const { latestError } = useRadioErrors();
  const [ordered, setOrdered] = useState<RadioProfile[]>(profiles);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const reorderTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canReorder = canManage && ordered.length > 1 && ordered.every((profile) => !isRedacted(profile));

  useEffect(() => setOrdered(profiles), [profiles]);
  useEffect(() => () => {
    if (reorderTimeoutRef.current) clearTimeout(reorderTimeoutRef.current);
  }, []);

  // Reorder at once on screen; save the order half a second after the last move.
  const handleReorder = (next: RadioProfile[]) => {
    if (!canReorder) return;
    setOrdered(next);
    if (reorderTimeoutRef.current) clearTimeout(reorderTimeoutRef.current);
    reorderTimeoutRef.current = setTimeout(() => {
      api.reorderProfiles(next.map((profile) => profile.id)).catch((error: unknown) => {
        addToast({
          title: tRadio('profileModal.reorderFailed'),
          description: error instanceof Error ? error.message : tRadio('profileModal.retry'),
          color: 'danger',
          timeout: 3000,
        });
      });
    }, 500);
  };

  /** Switches to a profile, or reconnects the active one; the server starts the engine and connects. */
  const activate = async (profile: RadioProfile) => {
    setActivatingId(profile.id);
    const isActive = profile.id === activeProfileId;
    try {
      const result = await api.activateProfile(profile.id);
      const name = result.profile?.name || profile.name;
      addToast({
        title: isActive ? tRadio('profile.reconnecting', { name }) : tRadio('profile.switched', { name }),
        color: 'success',
        timeout: 3000,
      });
    } catch (error) {
      addToast({
        title: isActive ? tRadio('connection.failed') : tRadio('profile.switchFailed', { name: profile.name }),
        description: error instanceof Error ? error.message : tRadio('error.unknown'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setActivatingId(null);
    }
  };

  const remove = async (profile: RadioProfile) => {
    setDeletingId(profile.id);
    try {
      await api.deleteProfile(profile.id);
      addToast({ title: tRadio('profileModal.deleted', { name: profile.name }), color: 'success', timeout: 3000 });
    } catch (error) {
      addToast({
        title: tRadio('settings.deleteFailed'),
        description: error instanceof Error ? error.message : tRadio('profileModal.retry'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setDeletingId(null);
    }
  };

  /** "Device" when input and output share it, otherwise "Input X · Output Y". */
  const audioSummary = (profile: RadioProfile) => {
    if (profile.audioLockedToRadio) return t('radioProfilePage.audioFromRadio');
    const input = profile.audio.inputDeviceName || t('radioProfilePage.audioDefault');
    const output = profile.audio.outputDeviceName || t('radioProfilePage.audioDefault');
    return input === output
      ? input
      : `${t('radioProfilePage.audioIn', { device: input })} · ${t('radioProfilePage.audioOut', { device: output })}`;
  };

  // Is it working, and if not, why: the status line names the connected radio, the
  // reconnect attempt, or the last error of this profile.
  const statusDetail = (() => {
    if (radioConnectionStatus === RadioConnectionStatus.CONNECTED && radioInfo) {
      return `${radioInfo.manufacturer} ${radioInfo.model}`.trim();
    }
    if (radioConnectionStatus === RadioConnectionStatus.RECONNECTING && reconnectProgress) {
      return reconnectProgress.maxAttempts > 0
        ? `${reconnectProgress.attempt}/${reconnectProgress.maxAttempts}`
        : String(reconnectProgress.attempt);
    }
    return null;
  })();
  const problem = activeProfile && NEEDS_CONNECT.has(radioConnectionStatus)
    && latestError && latestError.profileId === activeProfile.id
    ? (latestError.userMessageKey && i18n.exists(latestError.userMessageKey)
      ? t(latestError.userMessageKey, latestError.userMessageParams ?? {})
      : latestError.userMessage || latestError.message)
    : null;
  const tone = STATUS_TONE[radioConnectionStatus] ?? STATUS_TONE[RadioConnectionStatus.DISCONNECTED];

  return (
    <SettingsPage
      title={t('nav.pages.radio_profile')}
      description={t('radioProfilePage.description')}
      actions={canManage ? (
        <Button variant="primary" onPress={onCreate}>
          <FontAwesomeIcon icon={faPlus} />
          {tRadio('profileModal.newProfile')}
        </Button>
      ) : undefined}
    >
      {/*
        The connection in use. People come here mostly when something is wrong, so the
        card answers "is it working, and if not why" first; the connection and audio
        lines are what they check next. Everything else is in the list or the editor.
      */}
      <SettingsSection title={t('radioProfilePage.current')}>
        {activeProfile ? (
          // The button sits beside the whole block, centred on it, so its height never
          // stretches the status line and the padding stays even with or without it.
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
            <div className="flex min-w-60 flex-1 flex-col gap-1.5">
              <div className="flex min-w-0 items-center gap-3">
                <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${tone.dot}`} />
                <span className="min-w-0 truncate font-medium text-foreground">{activeProfile.name}</span>
                <span className={`min-w-0 truncate text-sm ${tone.text}`}>
                  {t(`radioProfilePage.status.${radioConnectionStatus}`)}
                  {statusDetail && <span className="text-muted"> · {statusDetail}</span>}
                </span>
              </div>
              {problem && <p className="pl-5 text-sm text-danger">{problem}</p>}
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 pl-5 text-sm">
                <dt className="text-muted">{t('radioProfilePage.connection')}</dt>
                <dd className="truncate text-foreground/90" title={getRadioTypeLabel(activeProfile.radio, tRadio)}>
                  {getRadioTypeLabel(activeProfile.radio, tRadio)}
                </dd>
                <dt className="text-muted">{t('radioProfilePage.audio')}</dt>
                <dd className="truncate text-foreground/90" title={audioSummary(activeProfile)}>{audioSummary(activeProfile)}</dd>
              </dl>
            </div>
            {canManage && NEEDS_CONNECT.has(radioConnectionStatus) && (
              <Button
                size="sm"
                variant="secondary"
                className="ml-auto shrink-0"
                isPending={activatingId === activeProfile.id}
                isDisabled={activatingId !== null}
                onPress={() => { void activate(activeProfile); }}
              >
                {activatingId === activeProfile.id
                  ? <Spinner size="sm" color="current" />
                  : <FontAwesomeIcon icon={faRotate} className="text-xs" />}
                {t('radioProfilePage.reconnect')}
              </Button>
            )}
          </div>
        ) : (
          <SettingsRow label={t('radioProfilePage.none')} description={t('radioProfilePage.noneDesc')} />
        )}
      </SettingsSection>

      <SettingsSection
        title={t('radioProfilePage.all', { count: ordered.length })}
        description={canManage ? t('radioProfilePage.allDesc') : undefined}
      >
        {ordered.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-sm text-muted">{tRadio('profileModal.noProfiles')}</p>
            {canManage && (
              <Button variant="secondary" onPress={onCreate}>
                <FontAwesomeIcon icon={faPlus} />
                {tRadio('profileModal.newProfile')}
              </Button>
            )}
          </div>
        ) : (
          <Reorder.Group axis="y" values={ordered} onReorder={handleReorder} as="div" className="divide-y divide-separator">
            {ordered.map((profile) => {
              const isActive = profile.id === activeProfileId;
              const manageable = canManage && !isRedacted(profile);
              return (
                <Reorder.Item key={profile.id} value={profile} as="div" dragListener={canReorder} className="bg-surface first:rounded-t-2xl last:rounded-b-2xl">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                    {canReorder && (
                      <FontAwesomeIcon icon={faGripVertical} className="shrink-0 cursor-grab text-xs text-muted/50 active:cursor-grabbing" aria-hidden="true" />
                    )}
                    <span
                      aria-hidden="true"
                      className={`size-2 shrink-0 rounded-full ${!isActive ? 'bg-default-hover' : radioConnectionStatus === RadioConnectionStatus.CONNECTED ? 'bg-success' : 'bg-accent'}`}
                    />
                    <div className="min-w-40 flex-1">
                      <div className="flex min-w-0 items-center gap-2">
                        {manageable ? (
                          <button
                            type="button"
                            className="min-w-0 truncate rounded-md text-left text-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                            onClick={() => onEdit(profile.id)}
                          >
                            {profile.name}
                          </button>
                        ) : (
                          <span className="min-w-0 truncate text-sm font-medium text-foreground">{profile.name}</span>
                        )}
                        {isActive && <Chip size="sm" variant="soft" color="success"><Chip.Label>{t('radioProfilePage.inUse')}</Chip.Label></Chip>}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted">{getRadioTypeLabel(profile.radio, tRadio)}</p>
                    </div>
                    {manageable && (
                      <div className="ml-auto flex shrink-0 items-center gap-1">
                        <PowerControlButton profileId={profile.id} compact />
                        <Button
                          size="sm"
                          variant={isActive ? 'tertiary' : 'secondary'}
                          isPending={activatingId === profile.id}
                          isDisabled={activatingId !== null}
                          onPress={() => { void activate(profile); }}
                        >
                          {activatingId === profile.id ? <Spinner size="sm" color="current" /> : isActive && <FontAwesomeIcon icon={faRotate} className="text-xs" />}
                          {isActive ? t('radioProfilePage.reconnect') : t('radioProfilePage.use')}
                        </Button>
                        <Tooltip delay={300}>
                          <Button size="sm" variant="ghost" isIconOnly aria-label={tRadio('profileModal.edit')} onPress={() => onEdit(profile.id)}>
                            <FontAwesomeIcon icon={faPen} className="text-xs text-muted" />
                          </Button>
                          <Tooltip.Content>{tRadio('profileModal.edit')}</Tooltip.Content>
                        </Tooltip>
                        {/* The native title also explains the disabled state, which a tooltip on a disabled button cannot. */}
                        <span className="inline-flex" title={isActive ? tRadio('profileModal.cannotDeleteActive') : tRadio('common:button.delete')}>
                          <Button
                            size="sm"
                            variant="ghost"
                            isIconOnly
                            className="text-danger"
                            isDisabled={isActive}
                            isPending={deletingId === profile.id}
                            aria-label={isActive ? tRadio('profileModal.cannotDeleteActive') : tRadio('common:button.delete')}
                            onPress={() => { void remove(profile); }}
                          >
                            {deletingId === profile.id ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faTrash} className="text-xs" />}
                          </Button>
                        </span>
                      </div>
                    )}
                  </div>
                </Reorder.Item>
              );
            })}
          </Reorder.Group>
        )}
      </SettingsSection>
    </SettingsPage>
  );
};
