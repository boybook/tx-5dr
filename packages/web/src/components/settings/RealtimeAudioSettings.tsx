import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Chip,
  Input,
  Label,
  ListBox,
  Select,
  TextField,
} from '@heroui/react';
import { api } from '@tx5dr/core';
import type { RealtimeSettingsResponseData, RealtimeTransportPolicy } from '@tx5dr/contracts';
import { createLogger } from '../../utils/logger';
import { useConnection } from '../../store/radioStore';
import { useWSEvent } from '../../hooks/useWSEvent';
import { SettingsAdvancedDisclosure } from './SettingsAdvancedDisclosure';
import { SettingsBlock, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout';
import { useSettingsDraft } from './settingsDraft';
import {
  SETTINGS_METRIC_CLASS,
  SETTINGS_MUTED_CLASS,
  SETTINGS_PANEL_CLASS,
  SETTINGS_SUBDESC_CLASS,
  SETTINGS_SUBTITLE_CLASS,
  toSettingsSaveError,
} from './systemSettingsShared';

const logger = createLogger('RealtimeAudioSettings');

/** How often the runtime path and UDP endpoint are refreshed while the page is open. */
const REALTIME_STATUS_POLL_MS = 15000;
const DEFAULT_RTC_DATA_AUDIO_UDP_PORT = 50110;

type RealtimeRuntimeView = NonNullable<RealtimeSettingsResponseData['runtime']>;

function getRealtimeTransportLabel(
  transport: 'rtc-data-audio' | 'ws-compat' | 'android-native' | null | undefined,
  t: (key: string) => string,
): string {
  if (transport === 'android-native') {
    return t('radio:monitor.androidNativeAudioShort');
  }
  if (transport === 'rtc-data-audio') {
    return t('system.realtimePathRtcDataAudio');
  }
  if (transport === 'ws-compat') {
    return t('system.realtimePathCompat');
  }
  return t('system.realtimeUnknown');
}

/** Settings page: how browsers receive and send realtime audio (monitor / voice). */
export const RealtimeAudioSettings: React.FC = () => {
  const { t } = useTranslation();
  const connection = useConnection();
  const [isSaving, setIsSaving] = useState(false);
  const [realtimeTransportPolicy, setRealtimeTransportPolicy] = useState<RealtimeTransportPolicy>('auto');
  const [originalRealtimeTransportPolicy, setOriginalRealtimeTransportPolicy] = useState<RealtimeTransportPolicy>('auto');
  const [rtcDataAudioPublicHost, setRtcDataAudioPublicHost] = useState('');
  const [originalRtcDataAudioPublicHost, setOriginalRtcDataAudioPublicHost] = useState('');
  const [rtcDataAudioPublicUdpPort, setRtcDataAudioPublicUdpPort] = useState('');
  const [originalRtcDataAudioPublicUdpPort, setOriginalRtcDataAudioPublicUdpPort] = useState('');
  const [realtimeRuntime, setRealtimeRuntime] = useState<RealtimeRuntimeView | null>(null);

  const hasLocalDraft = realtimeTransportPolicy !== originalRealtimeTransportPolicy
    || rtcDataAudioPublicHost !== originalRtcDataAudioPublicHost
    || rtcDataAudioPublicUdpPort !== originalRtcDataAudioPublicUdpPort;

  /** Takes the server's values; with `preserveDraft`, unsaved edits on the page are kept. */
  const applyRealtimeSettingsSnapshot = useCallback((
    data: RealtimeSettingsResponseData,
    options?: { preserveDraft?: boolean },
  ) => {
    const nextPolicy = data.transportPolicy ?? 'auto';
    const nextRtcPublicHost = data.rtcDataAudioPublicHost ?? '';
    const nextRtcPublicUdpPort = data.rtcDataAudioPublicUdpPort ? String(data.rtcDataAudioPublicUdpPort) : '';

    if (options?.preserveDraft !== true || !hasLocalDraft) {
      setRealtimeTransportPolicy(nextPolicy);
      setRtcDataAudioPublicHost(nextRtcPublicHost);
      setRtcDataAudioPublicUdpPort(nextRtcPublicUdpPort);
    }

    setOriginalRealtimeTransportPolicy(nextPolicy);
    setOriginalRtcDataAudioPublicHost(nextRtcPublicHost);
    setOriginalRtcDataAudioPublicUdpPort(nextRtcPublicUdpPort);
    setRealtimeRuntime(data.runtime ?? null);
  }, [hasLocalDraft]);

  const loadRealtimeSettings = useCallback(async () => {
    try {
      const result = await api.getRealtimeSettings();
      applyRealtimeSettingsSnapshot(result.data, { preserveDraft: true });
    } catch (err) {
      logger.error('Failed to load realtime settings:', err);
    }
  }, [applyRealtimeSettingsSnapshot]);

  useEffect(() => {
    void loadRealtimeSettings();
    // Load once on mount; the interval below keeps it fresh.
  }, []);

  useWSEvent(
    connection.state.radioService,
    'realtimeSettingsChanged',
    (data) => {
      logger.debug('Realtime settings changed via WebSocket', data);
      applyRealtimeSettingsSnapshot(data, { preserveDraft: true });
    },
    [applyRealtimeSettingsSnapshot],
  );

  useEffect(() => {
    const interval = window.setInterval(() => {
      void loadRealtimeSettings();
    }, REALTIME_STATUS_POLL_MS);
    return () => window.clearInterval(interval);
  }, [loadRealtimeSettings]);

  useSettingsDraft({
    isDirty: hasLocalDraft,
    save: async () => {
      setIsSaving(true);
      try {
        const normalizedRtcPublicHost = rtcDataAudioPublicHost.trim();
        const normalizedRtcPublicUdpPort = rtcDataAudioPublicUdpPort.trim();
        const parsedRtcPublicUdpPort = normalizedRtcPublicUdpPort
          ? Number.parseInt(normalizedRtcPublicUdpPort, 10)
          : null;
        const result = await api.updateRealtimeSettings({
          transportPolicy: realtimeTransportPolicy,
          rtcDataAudioPublicHost: normalizedRtcPublicHost || null,
          rtcDataAudioPublicUdpPort: Number.isFinite(parsedRtcPublicUdpPort) ? parsedRtcPublicUdpPort : null,
        });
        applyRealtimeSettingsSnapshot(result.data);
      } catch (err) {
        logger.error('Failed to save realtime settings:', err);
        throw toSettingsSaveError(err, t('system.saveFailed'));
      } finally {
        setIsSaving(false);
      }
    },
    discard: () => {
      setRealtimeTransportPolicy(originalRealtimeTransportPolicy);
      setRtcDataAudioPublicHost(originalRtcDataAudioPublicHost);
      setRtcDataAudioPublicUdpPort(originalRtcDataAudioPublicUdpPort);
    },
  });

  const runtimeHints = realtimeRuntime?.connectivityHints ?? null;
  const rtcDataAudioRuntime = realtimeRuntime?.rtcDataAudio ?? null;
  const localUdpPort = rtcDataAudioRuntime?.localUdpPort ?? DEFAULT_RTC_DATA_AUDIO_UDP_PORT;
  const rtcPublicEndpointLabel = rtcDataAudioRuntime?.publicEndpoint
    ? `${rtcDataAudioRuntime.publicEndpoint.host}:${rtcDataAudioRuntime.publicEndpoint.port}`
    : t('system.rtcDataAudioPublicCandidateDisabled');
  const signalingUrl = runtimeHints?.signalingUrl || '';
  const currentTransport = realtimeRuntime?.radioReceiveTransport ?? null;

  return (
    <SettingsPage title={t('system.pages.realtimeAudio.title')} description={t('system.pages.realtimeAudio.description')}>
      <SettingsSection title={t('system.runningStatus')}>
        <SettingsRow
          label={t('system.realtimeCurrentPathLabel')}
          description={t('system.realtimeCurrentPathHint')}
          control={(
            <Chip size="sm" color={(currentTransport ?? 'ws-compat') === 'rtc-data-audio' ? 'accent' : 'warning'} variant="soft">
              <Chip.Label>{getRealtimeTransportLabel(currentTransport, t)}</Chip.Label>
            </Chip>
          )}
        />
        <SettingsRow
          label={t('system.realtimeBrowserEntryTitle')}
          description={t('system.realtimeBrowserEntryDesc')}
          control={(
            <>
              <Chip size="sm" color="accent" variant="soft"><Chip.Label>rtc-data-audio</Chip.Label></Chip>
              <Chip size="sm" color={signalingUrl.startsWith('wss:') ? 'success' : 'default'} variant="soft">
                <Chip.Label>{signalingUrl.startsWith('wss:') ? 'WSS' : 'WS'}</Chip.Label>
              </Chip>
              <Chip size="sm" color="default" variant="soft"><Chip.Label>fallback: ws-compat</Chip.Label></Chip>
            </>
          )}
        >
          <p className={SETTINGS_SUBDESC_CLASS}>{t('system.realtimeBrowserEntryCurrentLabel')}</p>
          <code className="mt-1 block break-all text-xs leading-5 text-muted">
            {signalingUrl || t('system.realtimeUrlPending')}
          </code>
          <p className={`mt-2 ${SETTINGS_MUTED_CLASS}`}>{t('system.realtimeBrowserEntryRtcHint')}</p>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('system.realtimeTransportPolicy')} description={t('system.realtimeTransportPolicyDesc')}>
        <SettingsBlock>
          <div className="space-y-3">
            <Alert status="default" className="text-xs">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{t('system.realtimeSettingsSimpleGuide')}</Alert.Description>
              </Alert.Content>
            </Alert>
            <Alert status="accent" className="text-xs">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description className="block">
                  <p>{t('system.realtimeRtcDataAudioBenefitsTitle')}</p>
                  <p className="mt-1">{t('system.realtimeRtcDataAudioBenefitsDesc')}</p>
                </Alert.Description>
              </Alert.Content>
            </Alert>
          </div>
        </SettingsBlock>

        <SettingsRow
          label={t('system.realtimeTransportPolicy')}
          description={realtimeTransportPolicy === 'force-compat'
            ? t('system.realtimeTransportPolicyCompatHint')
            : t('system.realtimeTransportPolicyAutoHint')}
          control={(
            <Select
              aria-label={t('system.realtimeTransportPolicy')}
              value={realtimeTransportPolicy}
              onChange={(key) => {
                const value = key as RealtimeTransportPolicy | undefined;
                if (value) {
                  setRealtimeTransportPolicy(value);
                }
              }}
              isDisabled={isSaving}
              className="w-56"
            >
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  <ListBox.Item key="auto" id="auto">{t('system.realtimeTransportPolicyAuto')}<ListBox.ItemIndicator /></ListBox.Item>
                  <ListBox.Item key="force-compat" id="force-compat">{t('system.realtimeTransportPolicyCompat')}<ListBox.ItemIndicator /></ListBox.Item>
                </ListBox>
              </Select.Popover>
            </Select>
          )}
        />

        <SettingsAdvancedDisclosure description={t('system.realtimeAdvancedDesc')}>
          <SettingsBlock>
            <div className="space-y-3">
              <div>
                <h5 className={SETTINGS_SUBTITLE_CLASS}>{t('system.rtcDataAudioPublicUdpTitle')}</h5>
                <p className={`mt-0.5 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.rtcDataAudioPublicUdpDesc')}</p>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_180px]">
                <TextField
                  fullWidth
                  value={rtcDataAudioPublicHost}
                  onChange={setRtcDataAudioPublicHost}
                  isDisabled={isSaving}
                >
                  <Label>{t('system.rtcDataAudioPublicHostLabel')}</Label>
                  <Input placeholder={t('system.rtcDataAudioPublicHostPlaceholder')} />
                </TextField>
                <TextField
                  fullWidth
                  value={rtcDataAudioPublicUdpPort}
                  onChange={setRtcDataAudioPublicUdpPort}
                  isDisabled={isSaving}
                  type="number"
                >
                  <Label>{t('system.rtcDataAudioPublicUdpPortLabel')}</Label>
                  <Input placeholder={String(localUdpPort)} min={1} max={65535} />
                </TextField>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Chip size="sm" color={rtcDataAudioRuntime?.publicCandidateEnabled ? 'success' : 'default'} variant="soft">
                  <Chip.Label>{rtcDataAudioRuntime?.publicCandidateEnabled
                    ? t('system.rtcDataAudioPublicCandidateEnabled')
                    : t('system.rtcDataAudioPublicCandidateDisabled')}</Chip.Label>
                </Chip>
                <Chip size="sm" color="accent" variant="soft">
                  <Chip.Label>{t('system.rtcDataAudioLocalUdpPort', { port: localUdpPort })}</Chip.Label>
                </Chip>
                <Chip size="sm" color="default" variant="soft">
                  <Chip.Label>{t('system.rtcDataAudioPublicEndpoint', { endpoint: rtcPublicEndpointLabel })}</Chip.Label>
                </Chip>
              </div>
              <p className={SETTINGS_MUTED_CLASS}>
                {rtcDataAudioRuntime?.publicEndpoint
                  ? t('system.rtcDataAudioPublicEndpointActive', {
                      host: rtcDataAudioRuntime.publicEndpoint.host,
                      port: rtcDataAudioRuntime.publicEndpoint.port,
                    })
                  : t('system.rtcDataAudioPublicUdpHint')}
              </p>
            </div>
          </SettingsBlock>

          <SettingsBlock>
            <div className="space-y-3">
              <Alert status="warning" className="text-xs">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description className="block">
                    <p>{t('system.realtimeFrpHintTitle')}</p>
                    <p className="mt-1">{t('system.realtimeFrpHintDesc')}</p>
                  </Alert.Description>
                </Alert.Content>
              </Alert>
              <Alert status="default" className="text-xs">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{t('system.realtimeRtcDataAudioApplyHint')}</Alert.Description>
                </Alert.Content>
              </Alert>
            </div>
          </SettingsBlock>

          <SettingsBlock>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h5 className={SETTINGS_SUBTITLE_CLASS}>{t('system.realtimeAdminGuideTitle')}</h5>
                <p className={`mt-0.5 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.realtimeAdminGuideDesc')}</p>
              </div>
              <Chip size="sm" color="default" variant="soft"><Chip.Label>{t('system.realtimeAdminOnly')}</Chip.Label></Chip>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-3">
              <div className={`${SETTINGS_PANEL_CLASS} py-2`}>
                <p className={SETTINGS_SUBDESC_CLASS}>{t('system.realtimeCurrentPolicyLabel')}</p>
                <div className="mt-2">
                  <Chip size="sm" color={realtimeTransportPolicy === 'force-compat' ? 'warning' : 'accent'} variant="soft">
                    <Chip.Label>{realtimeTransportPolicy === 'force-compat'
                      ? t('system.realtimeTransportPolicyCompat')
                      : t('system.realtimeTransportPolicyAuto')}</Chip.Label>
                  </Chip>
                </div>
              </div>
              <div className={`${SETTINGS_PANEL_CLASS} py-2`}>
                <p className={SETTINGS_SUBDESC_CLASS}>{t('system.realtimeCurrentPathLabel')}</p>
                <div className="mt-2">
                  <Chip size="sm" color={(currentTransport ?? 'ws-compat') === 'rtc-data-audio' ? 'accent' : 'warning'} variant="soft">
                    <Chip.Label>{getRealtimeTransportLabel(currentTransport, t)}</Chip.Label>
                  </Chip>
                </div>
              </div>
              <div className={`${SETTINGS_PANEL_CLASS} py-2`}>
                <p className={SETTINGS_SUBDESC_CLASS}>{t('system.rtcDataAudioPublicUdpTitle')}</p>
                <div className="mt-2">
                  <Chip size="sm" color={rtcDataAudioRuntime?.publicCandidateEnabled ? 'success' : 'default'} variant="soft">
                    <Chip.Label>{rtcDataAudioRuntime?.publicCandidateEnabled
                      ? t('system.rtcDataAudioPublicCandidateEnabled')
                      : t('system.rtcDataAudioPublicCandidateDisabled')}</Chip.Label>
                  </Chip>
                </div>
                <p className={`mt-2 ${SETTINGS_MUTED_CLASS}`}>{rtcPublicEndpointLabel}</p>
              </div>
            </div>

            <div className={`mt-3 ${SETTINGS_PANEL_CLASS}`}>
              <h6 className={SETTINGS_SUBTITLE_CLASS}>{t('system.realtimePortRequirementsTitle')}</h6>
              <p className={`mt-1 ${SETTINGS_SUBDESC_CLASS}`}>{t('system.realtimePortRequirementsDesc')}</p>

              <div className="mt-3 grid grid-cols-1 gap-2 lg:grid-cols-2">
                <div className={`flex items-center justify-between gap-3 ${SETTINGS_METRIC_CLASS}`}>
                  <span className="text-foreground">{t('system.realtimePortSignaling')}</span>
                  <code className={SETTINGS_SUBDESC_CLASS}>/api/realtime/rtc-data-audio</code>
                </div>
                <div className={`flex items-center justify-between gap-3 ${SETTINGS_METRIC_CLASS}`}>
                  <span className="text-foreground">{t('system.realtimePortUdp')}</span>
                  <code className={SETTINGS_SUBDESC_CLASS}>{localUdpPort}/udp</code>
                </div>
                <div className={`flex items-center justify-between gap-3 ${SETTINGS_METRIC_CLASS}`}>
                  <span className="text-foreground">{t('system.rtcDataAudioPublicEndpointLabel')}</span>
                  <code className={SETTINGS_SUBDESC_CLASS}>{rtcPublicEndpointLabel}</code>
                </div>
                <div className={`flex items-center justify-between gap-3 ${SETTINGS_METRIC_CLASS}`}>
                  <span className="text-foreground">{t('system.realtimePortCompat')}</span>
                  <code className={SETTINGS_SUBDESC_CLASS}>{t('system.realtimeCompatEndpointValue')}</code>
                </div>
                <div className={`${SETTINGS_METRIC_CLASS} lg:col-span-2`}>
                  <p className={SETTINGS_SUBDESC_CLASS}>{t('system.realtimeEffectiveUrlLabel')}</p>
                  <code className="mt-1 block break-all text-xs leading-5 text-muted">
                    {signalingUrl || t('system.realtimeUrlPending')}
                  </code>
                </div>
              </div>

              <div className={`mt-3 space-y-1 ${SETTINGS_SUBDESC_CLASS}`}>
                <p>{t('system.realtimePortHintRtcDataAudio')}</p>
                <p>{t('system.realtimePortHintCompat')}</p>
                <p>{t('system.realtimePortHintFallback')}</p>
              </div>
            </div>
          </SettingsBlock>
        </SettingsAdvancedDisclosure>
      </SettingsSection>
    </SettingsPage>
  );
};
