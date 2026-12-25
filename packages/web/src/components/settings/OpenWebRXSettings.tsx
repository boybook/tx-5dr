import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Chip,
  Description,
  Input,
  Label,
  ListBox,
  Select,
  Spinner,
  TextArea,
  TextField,
  Tooltip,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faPlus,
  faTrash,
  faPen,
  faCheck,
  faPlay,
  faStop,
  faWifi,
  faSatelliteDish,
} from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import { AudioSidecarStatus, type OpenWebRXStationConfig, type OpenWebRXListenStatus, type OpenWebRXProfile } from '@tx5dr/contracts';
import { formatFrequencyMHz } from '@tx5dr/core';
import { useAudioMonitorPlayback } from '../../hooks/useAudioMonitorPlayback';
import { useWSEvent } from '../../hooks/useWSEvent';
import { useAudioSidecarState, useConnection } from '../../store/radioStore';
import { createLogger } from '../../utils/logger';
import {
  presentRealtimeConnectivityFailure,
} from '../../realtime/realtimeConnectivity';
import { SETTINGS_CARD_CLASS_NAME, SETTINGS_CARD_PROPS } from './settingsCardStyles';
import { SettingsBlock, SettingsPage, SettingsSection } from './SettingsLayout';

const logger = createLogger('OpenWebRXSettings');

/**
 * OpenWebRX SDR station management settings panel.
 * Provides CRUD for stations, connection testing, and live audio listening.
 */
export function OpenWebRXSettings() {
  const { t } = useTranslation('settings');
  const connection = useConnection();
  const audioSidecar = useAudioSidecarState();

  // Station list
  const [stations, setStations] = useState<OpenWebRXStationConfig[]>([]);
  const [loading, setLoading] = useState(true);

  // Add/Edit form
  const [isEditing, setIsEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formDescription, setFormDescription] = useState('');

  // Test connection (per-station)
  const [testingStationId, setTestingStationId] = useState<string | null>(null);
  const [testingFormUrl, setTestingFormUrl] = useState(false);
  const [testResult, setTestResult] = useState<{ stationId?: string; success: boolean; version?: string; profileCount?: number; error?: string } | null>(null);

  // Listen session — bound to a specific station
  const [listenStationId, setListenStationId] = useState<string | null>(null);
  const [listenStatus, setListenStatus] = useState<OpenWebRXListenStatus | null>(null);
  const [listenError, setListenError] = useState<{ stationId: string; message: string } | null>(null);
  const [listenProfileId, setListenProfileId] = useState('');
  const [listenFrequency, setListenFrequency] = useState('14074000');
  const [listenModulation, setListenModulation] = useState('usb');
  const [isStartingListen, setIsStartingListen] = useState(false);
  // Available profiles fetched when opening listen panel (before starting)
  const [listenProfiles, setListenProfiles] = useState<OpenWebRXProfile[]>([]);
  const [isFetchingProfiles, setIsFetchingProfiles] = useState(false);

  // Audio playback via reusable hook
  const audioPlayback = useAudioMonitorPlayback({
    scope: 'openwebrx-preview',
    previewSessionId: listenStatus?.previewSessionId ?? null,
  });
  const audioPlaybackStopRef = useRef(audioPlayback.stop);
  audioPlaybackStopRef.current = audioPlayback.stop;
  const listenStationIdRef = useRef(listenStationId);
  listenStationIdRef.current = listenStationId;
  const listenProfilesCountRef = useRef(listenProfiles.length);
  listenProfilesCountRef.current = listenProfiles.length;

  // Load stations
  const loadStations = useCallback(async () => {
    try {
      const result = await api.getOpenWebRXStations();
      setStations(result.stations);
    } catch (error) {
      logger.error('Failed to load stations', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStations();
  }, [loadStations]);

  // Hydrate any active listen session once on mount, then rely on WS push.
  useEffect(() => {
    let active = true;
    api.getOpenWebRXListenStatus()
      .then((result) => {
        if (!active || !result.status?.isListening) {
          return;
        }
        const status = result.status;
        setListenStatus(status);
        setListenStationId(status.stationId);
        if (status.currentProfileId) setListenProfileId(status.currentProfileId);
        if (typeof status.frequency === 'number' && Number.isFinite(status.frequency)) {
          setListenFrequency(String(status.frequency));
        }
        if (status.modulation) setListenModulation(status.modulation);
      })
      .catch(() => {
        // ignore initial status fetch errors
      });
    return () => {
      active = false;
    };
  }, []);

  useWSEvent(
    connection.state.radioService,
    'openwebrxListenStatus',
    useCallback((status: OpenWebRXListenStatus) => {
      if (status.isListening) {
        const switchingStation = listenStationIdRef.current !== status.stationId;
        setListenStatus(status);
        setListenError(null);
        setListenStationId(status.stationId);
        if (switchingStation) {
          if (status.currentProfileId) setListenProfileId(status.currentProfileId);
          if (typeof status.frequency === 'number' && Number.isFinite(status.frequency)) {
            setListenFrequency(String(status.frequency));
          }
          if (status.modulation) setListenModulation(status.modulation);
        }
        return;
      }

      if (status.error) {
        setListenError({ stationId: status.stationId, message: status.error });
      }
      if (listenStationIdRef.current !== status.stationId) {
        return;
      }

      audioPlaybackStopRef.current();
      setListenStatus(null);
      if (!(status.error && listenProfilesCountRef.current > 0)) {
        setListenStationId(null);
        setListenProfiles([]);
      }
    }, []),
  );

  // ===== Station CRUD =====

  const handleAddStation = async () => {
    if (!formName || !formUrl) return;
    try {
      const result = await api.addOpenWebRXStation({
        name: formName,
        url: formUrl,
        description: formDescription || undefined,
      });
      setStations(prev => [...prev, result.station]);
      resetForm();
    } catch (error) {
      logger.error('Failed to add station', error);
    }
  };

  const handleUpdateStation = async () => {
    if (!editingId || !formName || !formUrl) return;
    try {
      await api.updateOpenWebRXStation(editingId, {
        name: formName,
        url: formUrl,
        description: formDescription || undefined,
      });
      setStations(prev => prev.map(s =>
        s.id === editingId ? { ...s, name: formName, url: formUrl, description: formDescription || undefined } : s
      ));
      resetForm();
    } catch (error) {
      logger.error('Failed to update station', error);
    }
  };

  const handleDeleteStation = async (id: string) => {
    setListenError((prev) => (prev?.stationId === id ? null : prev));
    if (listenStationId === id) {
      await handleStopListen();
    }
    try {
      await api.removeOpenWebRXStation(id);
      setStations(prev => prev.filter(s => s.id !== id));
    } catch (error) {
      logger.error('Failed to delete station', error);
    }
  };

  // ===== Test connection =====

  const handleTestConnection = async (url: string, stationId?: string) => {
    if (stationId) {
      setTestingStationId(stationId);
    } else {
      setTestingFormUrl(true);
    }
    setTestResult(null);
    try {
      const result = await api.testOpenWebRXUrl(url);
      setTestResult({
        stationId,
        success: result.success,
        version: result.serverVersion,
        profileCount: result.profiles?.length,
        error: result.error,
      });
    } catch (error) {
      setTestResult({
        stationId,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setTestingStationId(null);
      setTestingFormUrl(false);
    }
  };

  // ===== Listen session =====

  const handleOpenListen = async (stationId: string) => {
    // If already listening, stop and close
    if (listenStationId === stationId) {
      await handleStopListen();
      return;
    }

    // If listening to another station, stop first
    if (listenStationId) {
      await handleStopListen();
    }

    // Close edit form if open (mutually exclusive with listening)
    if (isEditing) {
      resetForm();
    }

    // Open listen panel — fetch available profiles first
    setListenError(null);
    setListenStationId(stationId);
    setListenProfileId('');
    setListenProfiles([]);
    setIsFetchingProfiles(true);
    try {
      const result = await api.testOpenWebRXUrl(
        stations.find(s => s.id === stationId)!.url
      );
      if (result.success && result.profiles) {
        setListenProfiles(result.profiles);
      }
    } catch (error) {
      logger.error('Failed to fetch profiles', error);
    } finally {
      setIsFetchingProfiles(false);
    }
  };

  const handleStartListen = async () => {
    if (!listenStationId || !listenProfileId) return;
    setListenError(null);
    setIsStartingListen(true);
    try {
      await audioPlayback.preparePlaybackFromGesture();
      const result = await api.startOpenWebRXListen({
        stationId: listenStationId,
        profileId: listenProfileId,
        frequency: listenFrequency ? parseInt(listenFrequency) : undefined,
        modulation: listenModulation || undefined,
      });
      setListenStatus(result.status);
      await audioPlayback.start({
        previewSessionId: result.status.previewSessionId,
        transportOverride: 'ws-compat',
      });
    } catch (error) {
      logger.error('Failed to start listen', error);
      audioPlayback.stop();
      presentRealtimeConnectivityFailure(error, {
        scope: 'openwebrx-preview',
        stage: 'connect',
      });
    } finally {
      setIsStartingListen(false);
    }
  };

  const handleStopListen = async () => {
    audioPlayback.stop();
    try {
      await api.stopOpenWebRXListen();
    } catch (error) {
      logger.error('Failed to stop listen', error);
    }
    setListenError(null);
    setListenStatus(null);
    setListenStationId(null);
    setListenProfiles([]);
  };

  const handleTuneListen = async () => {
    try {
      await api.tuneOpenWebRXListen({
        profileId: listenProfileId || undefined,
        frequency: listenFrequency ? parseInt(listenFrequency) : undefined,
        modulation: listenModulation || undefined,
      });
    } catch (error) {
      logger.error('Failed to tune listen', error);
    }
  };

  // ===== Form helpers =====

  const startEdit = async (station: OpenWebRXStationConfig) => {
    // Close listen panel if open (mutually exclusive with editing)
    if (listenStationId) {
      await handleStopListen();
    }
    setIsEditing(true);
    setEditingId(station.id);
    setFormName(station.name);
    setFormUrl(station.url);
    setFormDescription(station.description || '');
  };

  const resetForm = () => {
    setIsEditing(false);
    setEditingId(null);
    setFormName('');
    setFormUrl('');
    setFormDescription('');
    setTestResult(null);
  };

  // ===== Render =====

  if (loading) {
    return (
      <div className="flex justify-center py-8">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <SettingsPage title={t('openwebrx.introTitle')} description={t('openwebrx.introDescription')}>
      {/* Station list: header styled like a SettingsSection label; stations are separate list cards */}
      <section className="flex flex-col gap-2">
        <div className="flex items-end justify-between gap-4 px-1">
          <h4 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
            <FontAwesomeIcon icon={faSatelliteDish} className="text-muted" />
            {t('openwebrx.stationList')}
          </h4>
          {!isEditing && (
            <Button
              variant="primary"
              size="sm"
              onPress={() => {
                setIsEditing(true);
                setEditingId(null);
              }}
            >
              <FontAwesomeIcon icon={faPlus} />
              {t('openwebrx.addStation')}
            </Button>
          )}
        </div>

        <div className="flex flex-col gap-3">
          {/* Empty state */}
          {stations.length === 0 && !isEditing && (
            <Card {...SETTINGS_CARD_PROPS} className={`${SETTINGS_CARD_CLASS_NAME} gap-0 p-0`}>
              <Card.Content className="px-4 py-8 text-center text-sm text-muted">
                {t('openwebrx.noStations')}
              </Card.Content>
            </Card>
          )}

          {/* Station cards */}
          {stations.map(station => {
            const isListening = listenStationId === station.id;
            const isTesting = testingStationId === station.id;
            const isInUseByEngine = Boolean(
              audioSidecar?.sourceKind === 'openwebrx'
              && audioSidecar.openwebrx?.stationId === station.id
              && audioSidecar.status !== AudioSidecarStatus.IDLE,
            );
            const inUseChipColor: 'success' | 'warning' | 'danger' =
              audioSidecar?.status === AudioSidecarStatus.DISABLED
              || audioSidecar?.classification === 'ip-banned'
              || audioSidecar?.classification === 'station-missing'
              || audioSidecar?.openwebrx?.phase === 'banned'
              || audioSidecar?.openwebrx?.phase === 'error'
                ? 'danger'
                : audioSidecar?.isConnected && audioSidecar?.openwebrx?.phase === 'connected'
                  ? 'success'
                  : 'warning';
            const stationTestResult = testResult?.stationId === station.id ? testResult : null;
            const stationListenError = listenError?.stationId === station.id ? listenError.message : null;

            return (
              <div key={station.id} className="flex flex-col gap-2">
                {/* Station card */}
                <Card {...SETTINGS_CARD_PROPS} className={`${SETTINGS_CARD_CLASS_NAME} gap-0 p-0`}>
                  <Card.Content className="flex flex-row items-center justify-between gap-4 px-4 py-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">{station.name}</span>
                        <Chip size="sm" variant="soft" color="accent"><Chip.Label>SDR</Chip.Label></Chip>
                        {isInUseByEngine && (
                          <Chip size="sm" variant="soft" color={inUseChipColor}>
                            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                            <Chip.Label>{t('openwebrx.inUseByEngine')}</Chip.Label>
                          </Chip>
                        )}
                        {isListening && (
                          <Chip size="sm" variant="soft" color="success"><span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                            <Chip.Label>{t('openwebrx.listening')}</Chip.Label>
                          </Chip>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-xs leading-5 text-muted">{station.url}</p>
                      {station.description && (
                        <p className="mt-0.5 text-xs leading-5 text-muted">{station.description}</p>
                      )}
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <Tooltip delay={300}>
                        <Button
                          size="sm"
                          variant="tertiary"
                          isIconOnly
                          onPress={() => handleTestConnection(station.url, station.id)}
                          isPending={isTesting}
                          aria-label={t('openwebrx.testConnection')}
                        >
                          {isTesting ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faWifi} />}
                        </Button>
                        <Tooltip.Content>{t('openwebrx.testConnection')}</Tooltip.Content>
                      </Tooltip>
                      <Tooltip delay={300}>
                        <Button
                          size="sm"
                          variant={isListening ? 'danger-soft' : 'tertiary'}
                          isIconOnly
                          className={isListening ? undefined : 'text-success'}
                          onPress={() => handleOpenListen(station.id)}
                          isPending={isStartingListen && listenStationId === station.id}
                          aria-label={isListening ? t('openwebrx.stopListen') : t('openwebrx.startListen')}
                        >
                          {isStartingListen && listenStationId === station.id
                            ? <Spinner size="sm" color="current" />
                            : <FontAwesomeIcon icon={isListening ? faStop : faPlay} />}
                        </Button>
                        <Tooltip.Content>{isListening ? t('openwebrx.stopListen') : t('openwebrx.startListen')}</Tooltip.Content>
                      </Tooltip>
                      <Tooltip delay={300}>
                        <Button
                          size="sm"
                          variant="tertiary"
                          isIconOnly
                          onPress={() => startEdit(station)}
                          aria-label={t('openwebrx.editStation')}
                        >
                          <FontAwesomeIcon icon={faPen} />
                        </Button>
                        <Tooltip.Content>{t('openwebrx.editStation')}</Tooltip.Content>
                      </Tooltip>
                      <Tooltip delay={300}>
                        <Button
                          size="sm"
                          variant="danger-soft"
                          isIconOnly
                          onPress={() => handleDeleteStation(station.id)}
                          aria-label={t('common:button.delete')}
                        >
                          <FontAwesomeIcon icon={faTrash} />
                        </Button>
                        <Tooltip.Content>{t('common:button.delete')}</Tooltip.Content>
                      </Tooltip>
                    </div>
                  </Card.Content>
                </Card>

                {/* Test result for this station */}
                {stationListenError && !listenStatus?.isListening && (
                  <Alert status="danger">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{stationListenError}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}

                {stationTestResult && (
                  stationTestResult.success ? (
                    <Alert status="success">
                      <Alert.Indicator />
                      <Alert.Content>
                        <Alert.Description>{t('openwebrx.testSuccess', { version: stationTestResult.version, profiles: stationTestResult.profileCount })}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  ) : (
                    <Alert status="danger">
                      <Alert.Indicator />
                      <Alert.Content>
                        <Alert.Description>{t('openwebrx.testFailed', { error: stationTestResult.error })}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  )
                )}

                {/* Inline listen panel for this station */}
                {isListening && !listenStatus?.isListening && (
                  /* Pre-listen: select profile, frequency, then start */
                  <Card {...SETTINGS_CARD_PROPS} className="border border-separator bg-default-soft/50 gap-0 p-0 shadow-none">
                    <Card.Content className="flex flex-col gap-3 px-4 py-3">
                      {isFetchingProfiles ? (
                        <div className="flex justify-center py-4">
                          <Spinner size="sm" />
                        </div>
                      ) : (
                        <>
                          {/* Profile selector (required) */}
                          <Select
                            fullWidth
                            placeholder={t('openwebrx.selectProfilePlaceholder')}
                            value={listenProfileId ? listenProfileId : null}
                            onChange={(key) => {
                              const id = key as string;
                              setListenProfileId(id || '');
                            }}
                          >
                            <Label>{t('openwebrx.selectProfile')}</Label>
                            <Select.Trigger>
                              <Select.Value />
                              <Select.Indicator />
                            </Select.Trigger>
                            <Select.Popover>
                              <ListBox>
                                {listenProfiles.map((p: OpenWebRXProfile) => (
                                  <ListBox.Item key={p.id} id={p.id}>
                                    {p.name}
                                    <ListBox.ItemIndicator />
                                  </ListBox.Item>
                                ))}
                              </ListBox>
                            </Select.Popover>
                          </Select>

                          {/* Frequency + modulation */}
                          <div className="flex gap-3 items-end">
                            <TextField
                              fullWidth
                              value={listenFrequency}
                              onChange={setListenFrequency}
                              className="flex-1"
                            >
                              <Label>{t('openwebrx.frequency')}</Label>
                              <Input placeholder="14074000" />
                              {listenFrequency && <Description>{`${formatFrequencyMHz(parseInt(listenFrequency))} MHz`}</Description>}
                            </TextField>
                            <Select
                              fullWidth
                              value={listenModulation}
                              onChange={(key) => setListenModulation(key as string)}
                              className="w-28"
                            >
                              <Label>{t('openwebrx.modulation')}</Label>
                              <Select.Trigger>
                                <Select.Value />
                                <Select.Indicator />
                              </Select.Trigger>
                              <Select.Popover>
                                <ListBox>
                                  <ListBox.Item key="usb" id="usb">USB<ListBox.ItemIndicator /></ListBox.Item>
                                  <ListBox.Item key="lsb" id="lsb">LSB<ListBox.ItemIndicator /></ListBox.Item>
                                  <ListBox.Item key="am" id="am">AM<ListBox.ItemIndicator /></ListBox.Item>
                                  <ListBox.Item key="fm" id="fm">FM<ListBox.ItemIndicator /></ListBox.Item>
                                  <ListBox.Item key="cw" id="cw">CW<ListBox.ItemIndicator /></ListBox.Item>
                                </ListBox>
                              </Select.Popover>
                            </Select>
                          </div>

                          {/* Start button */}
                          <div className="flex justify-end">
                            <Button
                              variant="primary"
                              size="sm"
                              isDisabled={!listenProfileId}
                              isPending={isStartingListen}
                              onPress={handleStartListen}
                            >
                              {isStartingListen ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faPlay} />}
                              {t('openwebrx.startListen')}
                            </Button>
                          </div>
                        </>
                      )}
                    </Card.Content>
                  </Card>
                )}

                {/* Active listen panel */}
                {isListening && listenStatus?.isListening && (
                  <Card {...SETTINGS_CARD_PROPS} className="border border-success/30 bg-surface gap-0 p-0 shadow-none">
                    <Card.Content className="flex flex-col gap-3 px-4 py-3">
                      {/* Connection status */}
                      <div className="flex items-center gap-2">
                        <Chip size="sm" color={listenStatus?.connected ? 'success' : 'danger'} variant="soft"><span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                          <Chip.Label>{listenStatus?.connected ? t('openwebrx.connected') : t('openwebrx.disconnected')}</Chip.Label>
                        </Chip>
                        {listenStatus?.serverVersion && (
                          <span className="text-xs text-muted">v{listenStatus.serverVersion}</span>
                        )}
                        {listenStatus?.smeterDb !== undefined && (
                          <span className="ml-auto text-xs text-muted">
                            S-Meter: {listenStatus.smeterDb.toFixed(1)} dBFS
                          </span>
                        )}
                      </div>

                      {/* Frequency, modulation, tune controls */}
                      <div className="flex gap-3 items-end">
                        <TextField
                          fullWidth
                          value={listenFrequency}
                          onChange={setListenFrequency}
                          className="flex-1"
                        >
                          <Label>{t('openwebrx.frequency')}</Label>
                          <Input placeholder="14074000" />
                          {listenFrequency && <Description>{`${formatFrequencyMHz(parseInt(listenFrequency))} MHz`}</Description>}
                        </TextField>
                        <Select
                          fullWidth
                          value={listenModulation}
                          onChange={(key) => setListenModulation(key as string)}
                          className="w-28"
                        >
                          <Label>{t('openwebrx.modulation')}</Label>
                          <Select.Trigger>
                            <Select.Value />
                            <Select.Indicator />
                          </Select.Trigger>
                          <Select.Popover>
                            <ListBox>
                              <ListBox.Item key="usb" id="usb">USB<ListBox.ItemIndicator /></ListBox.Item>
                              <ListBox.Item key="lsb" id="lsb">LSB<ListBox.ItemIndicator /></ListBox.Item>
                              <ListBox.Item key="am" id="am">AM<ListBox.ItemIndicator /></ListBox.Item>
                              <ListBox.Item key="fm" id="fm">FM<ListBox.ItemIndicator /></ListBox.Item>
                              <ListBox.Item key="cw" id="cw">CW<ListBox.ItemIndicator /></ListBox.Item>
                            </ListBox>
                          </Select.Popover>
                        </Select>
                        <Button
                          size="sm"
                          variant="tertiary"
                          onPress={handleTuneListen}
                        >
                          {t('openwebrx.applyTune')}
                        </Button>
                      </div>

                      {/* Stream info */}
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                        {listenStatus?.centerFreq && (
                          <span>
                            {t('openwebrx.centerFreq')}: {formatFrequencyMHz(listenStatus.centerFreq)} MHz
                            {listenStatus.sampleRate && ` (BW: ${(listenStatus.sampleRate / 1000).toFixed(0)} kHz)`}
                          </span>
                        )}
                        {audioPlayback.isPlaying && audioPlayback.stats?.receiver?.codec && (
                          <span>
                            {t('openwebrx.codec')}: <span className="font-mono uppercase">{audioPlayback.stats.receiver.codec}</span>
                          </span>
                        )}
                        {audioPlayback.stats && (
                          <>
                            <span>
                              {t('openwebrx.latency')}: <span className="font-mono">{audioPlayback.stats.latencyMs.toFixed(0)}ms</span>
                            </span>
                            <span>
                              {t('openwebrx.buffer')}: <span className="font-mono">{audioPlayback.stats.bufferFillPercent.toFixed(0)}%</span>
                            </span>
                          </>
                        )}
                      </div>

                      {/* Error */}
                      {listenStatus?.error && (
                        <Alert status="danger">
                          <Alert.Indicator />
                          <Alert.Content>
                            <Alert.Description>{listenStatus.error}</Alert.Description>
                          </Alert.Content>
                        </Alert>
                      )}
                    </Card.Content>
                  </Card>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Add/Edit Form */}
      {isEditing && (
        <SettingsSection title={editingId ? t('openwebrx.editStation') : t('openwebrx.addStation')}>
          <SettingsBlock>
            <div className="flex flex-col gap-3">
              <TextField
                fullWidth
                value={formName}
                onChange={setFormName}
              >
                <Label>{t('openwebrx.stationName')}</Label>
                <Input placeholder={t('openwebrx.stationNamePlaceholder')} />
              </TextField>
              <TextField
                fullWidth
                value={formUrl}
                onChange={setFormUrl}
              >
                <Label>{t('openwebrx.stationUrl')}</Label>
                <Input placeholder="ws://host:8073" />
                <Description>{t('openwebrx.urlDescription')}</Description>
              </TextField>
              <TextField
                fullWidth
                value={formDescription}
                onChange={setFormDescription}
              >
                <Label>{t('openwebrx.stationDescription')}</Label>
                <TextArea placeholder={t('openwebrx.descriptionPlaceholder')} />
              </TextField>
              {/* Form test result */}
              {testResult && !testResult.stationId && (
                testResult.success ? (
                  <Alert status="success">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{t('openwebrx.testSuccess', { version: testResult.version, profiles: testResult.profileCount })}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                ) : (
                  <Alert status="danger">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Description>{t('openwebrx.testFailed', { error: testResult.error })}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )
              )}
              <div className="flex gap-2 justify-end">
                <Button variant="tertiary" onPress={resetForm}>
                  {t('common:button.cancel')}
                </Button>
                <Button
                  variant="tertiary"
                  onPress={() => handleTestConnection(formUrl)}
                  isPending={testingFormUrl}
                  isDisabled={!formUrl}
                >
                  {testingFormUrl && <Spinner size="sm" color="current" />}
                  <FontAwesomeIcon icon={faWifi} className="mr-2" />
                  {t('openwebrx.testConnection')}
                </Button>
                <Button
                  variant="primary"
                  onPress={editingId ? handleUpdateStation : handleAddStation}
                  isDisabled={!formName || !formUrl}
                >
                  <FontAwesomeIcon icon={faCheck} className="mr-2" />
                  {editingId ? t('common:button.save') : t('openwebrx.addStation')}
                </Button>
              </div>
            </div>
          </SettingsBlock>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
