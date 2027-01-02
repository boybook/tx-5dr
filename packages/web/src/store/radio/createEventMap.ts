import type React from 'react';
import { addToast } from '../../utils/toast';
import type {
  CoreCapabilityDiagnostics,
  CoreRadioCapabilities,

  MeterCapabilities,
  MeterData,
  ModeDescriptor,
  OperatorStatus,
  ProfileChangedEvent,
  RadioErrorEventData,
  RadioProfile,
  SlotPack,
  SlotInfo,
  SpectrumCapabilities,
  SpectrumFrame,
  SpectrumSessionState,
  SystemStatus,
  TunerCapabilities,
  VoicePTTLock,
  CapabilityList,
  CapabilityState,
  HamlibConfig,
  RadioInfo,
  ReconnectProgress,
  ClockStatusSummary,
  AudioSidecarStatusPayload,
  AndroidOperatorAudioStatus,
  BootstrapStatus,
  FrequencyState,
} from '@tx5dr/contracts';
import { FrameMessageSchema, RadioConnectionStatus, SLOT_PACKS_RESET_ON_CLEAR_FEATURE, TxFaultStatusSchema, UserRole } from '@tx5dr/contracts';
import type { RadioService } from '../../services/radioService';
import {
  getHandshakeOperatorIds,
  getHandshakeSelectedOperatorId,
  getHiddenOperatorIds,
  getSelectedOperatorId,
  setSelectedOperatorId,
} from '../../utils/operatorPreferences';
import {
  showErrorToast,
  createRetryAction,
  createRefreshStatusAction,
  isRetryableError,
} from '../../utils/errorToast';
import {
  getServerToastDedupeKey,
  handleServerToastAggregation,
  type ServerTextToastMessage,
} from '../../utils/qsoToastAggregator';
import { isSpectrumSubscriptionPaused } from '../../utils/spectrumSubscriptionPause';
import i18n from '../../i18n/index';
import type { AuthState } from '../authStore';
import type {
  ConnectionAction,
  ConnectionHealthInfo,
  DecodeErrorData,
  ErrorEventData,
  RadioAction,
  RadioErrorRecord,
  RadioState,
  SlotPacksAction,
} from './types';

let lastDecodeWorkerUnavailableToastAt = 0;
const DECODE_WORKER_UNAVAILABLE_TOAST_COOLDOWN_MS = 60_000;
const MAX_VALID_DATE_MS = 8_640_000_000_000_000;

function isValidTimestampMs(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value >= 0
    && value <= MAX_VALID_DATE_MS;
}

function isValidSlotMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidSlotInfoPayload(data: unknown): data is SlotInfo {
  return typeof data === 'object'
    && data !== null
    && isValidTimestampMs((data as { startMs?: unknown }).startMs);
}

function isValidSlotPackPayload(data: unknown): data is SlotPack {
  if (typeof data !== 'object' || data === null) {
    return false;
  }

  const slotPack = data as { startMs?: unknown; endMs?: unknown };
  return isValidTimestampMs(slotPack.startMs)
    && isValidTimestampMs(slotPack.endMs)
    && slotPack.endMs >= slotPack.startMs;
}

/** Decode optional plugin visuals independently so bad styles never discard a reception. */
function validateDecodeVisuals(pack: SlotPack): SlotPack {
  if (!Array.isArray(pack.frames) || !pack.frames.some(f => f?.decodeStyle !== undefined || f?.decodeAnnotations !== undefined)) return pack;
  const { decodeAnnotations, decodeStyle } = FrameMessageSchema.shape;
  return {
    ...pack,
    frames: pack.frames.map(frame => {
      if (frame.decodeStyle === undefined && frame.decodeAnnotations === undefined) return frame;
      return {
        ...frame,
        decodeStyle: decodeStyle.safeParse(frame.decodeStyle).data,
        decodeAnnotations: decodeAnnotations.safeParse(frame.decodeAnnotations).data,
      };
    }),
  };
}

function getSplitStatePayload(capability: CapabilityState): { enabled: boolean; txFrequency: number | null; txFrequencyWritable: boolean } {
  const enabled = typeof capability.value === 'boolean' ? capability.value : false;
  const meta = capability.meta as { txFrequency?: unknown; txFrequencyWritable?: unknown } | undefined;
  const txFrequency = typeof meta?.txFrequency === 'number' && Number.isFinite(meta.txFrequency) && meta.txFrequency > 0
    ? meta.txFrequency
    : null;
  const txFrequencyWritable = meta?.txFrequencyWritable === undefined
    ? txFrequency !== null
    : meta.txFrequencyWritable === true;
  return { enabled, txFrequency, txFrequencyWritable };
}

interface SpectrumNegotiationBridge {
  applySpectrumSelection: (capabilities: SpectrumCapabilities) => void;
  applyProfileDrivenSpectrumNegotiation: (profileId: string | null, clearSpectrumState: boolean) => void;
  applyModeDrivenSpectrumNegotiation: () => void;
  onSpectrumFrame: (frame: SpectrumFrame) => void;
  onSpectrumSessionStateChanged: (sessionState: SpectrumSessionState) => void;
  shouldAcceptSpectrumProfile: (profileId: string | null | undefined) => boolean;
}

interface CreateRadioEventMapDeps {
  connectionDispatch: React.Dispatch<ConnectionAction>;
  radioDispatch: React.Dispatch<RadioAction>;
  slotPacksDispatch: React.Dispatch<SlotPacksAction>;
  authStateRef: React.MutableRefObject<AuthState>;
  radioService: RadioService;
  radioServiceRef: React.MutableRefObject<RadioService | null>;
  clientInstanceId: string;
  radioStateRef: React.MutableRefObject<RadioState>;
  capabilitiesRef: React.MutableRefObject<SpectrumCapabilities | null>;
  activeProfileIdRef: React.MutableRefObject<string | null>;
  spectrumNegotiation: SpectrumNegotiationBridge;
  logger: {
    debug: (message: string, ...args: unknown[]) => void;
    info: (message: string, ...args: unknown[]) => void;
    warn: (message: string, ...args: unknown[]) => void;
    error: (message: string, ...args: unknown[]) => void;
  };
}

export function createRadioEventMap({
  connectionDispatch,
  radioDispatch,
  slotPacksDispatch,
  authStateRef,
  radioService,
  radioServiceRef,
  clientInstanceId,
  radioStateRef,
  capabilitiesRef,
  activeProfileIdRef,
  spectrumNegotiation,
  logger,
}: CreateRadioEventMapDeps): Record<string, (data?: unknown) => void> {
  const pendingOperatorStatuses = new Map<string, OperatorStatus>();
  let operatorStatusFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let handshakeCompleted = false;
  // Compatibility with servers that predate SLOT_PACKS_RESET_ON_CLEAR_FEATURE:
  // only those still need the client to clear its slot history on a
  // frequency change. Remove once such servers are no longer supported.
  let serverAnnouncesSlotPackClears = false;
  let pendingEnabledOperatorIds: string[] | null = null;

  const flushPendingOperatorStatuses = () => {
    if (operatorStatusFlushTimer) {
      clearTimeout(operatorStatusFlushTimer);
      operatorStatusFlushTimer = null;
    }

    if (pendingOperatorStatuses.size === 0) {
      return;
    }

    for (const status of pendingOperatorStatuses.values()) {
      radioDispatch({ type: 'operatorStatusUpdate', payload: status });
    }
    pendingOperatorStatuses.clear();
  };

  const refreshRealtimeState = (options: { replaySpectrum?: boolean } = {}) => {
    radioService.getSystemStatus();

    const subscribedKind = radioStateRef.current.subscribedSpectrumKind;
    if (options.replaySpectrum && subscribedKind && !isSpectrumSubscriptionPaused()) {
      radioService.subscribeSpectrum(subscribedKind);
    }
  };

  const syncEnabledOperatorsAfterHandshake = (enabledIds: string[]): void => {
    if (!handshakeCompleted) {
      pendingEnabledOperatorIds = enabledIds;
      return;
    }
    radioService.setClientEnabledOperators(enabledIds);
  };

  const syncCurrentOperatorSelection = (visibleOperatorIds: string[]): void => {
    const currentOperatorId = radioStateRef.current.currentOperatorId;
    const storedSelectedOperatorId = getSelectedOperatorId();
    const nextOperatorId = currentOperatorId && visibleOperatorIds.includes(currentOperatorId)
      ? currentOperatorId
      : storedSelectedOperatorId && visibleOperatorIds.includes(storedSelectedOperatorId)
        ? storedSelectedOperatorId
        : visibleOperatorIds[0] ?? null;

    if (nextOperatorId !== currentOperatorId) {
      setSelectedOperatorId(nextOperatorId);
      radioDispatch({ type: 'setCurrentOperator', payload: nextOperatorId });
    }
  };

  return {
    connected: () => {
      handshakeCompleted = false;
      serverAnnouncesSlotPackClears = false;
      pendingEnabledOperatorIds = null;
      connectionDispatch({ type: 'connected' });
      const authState = authStateRef.current;
      const canUseNoAuthHandshake = authState.initialized
        && authState.sessionResolved
        && !authState.authEnabled
        && !authState.jwt;
      if (canUseNoAuthHandshake) {
        const handshakeOperatorIds = getHandshakeOperatorIds();
        const handshakeSelectedOperatorId = getHandshakeSelectedOperatorId();
        logger.info('Auth disabled, sending handshake directly:', {
          enabledOperatorIds: handshakeOperatorIds,
          selectedOperatorId: handshakeSelectedOperatorId,
          clientInstanceId,
        });
        radioService.sendHandshake(handshakeOperatorIds, handshakeSelectedOperatorId, clientInstanceId);
      }
    },
    accessDenied: (data: unknown) => {
      connectionDispatch({ type: 'disconnected', payload: data as import('@tx5dr/contracts').WSAccessDeniedData });
    },
    reconnecting: (data: unknown) => {
      handshakeCompleted = false;
      serverAnnouncesSlotPackClears = false;
      pendingEnabledOperatorIds = null;
      const reconnectData = data as { attempt: number; delayMs: number };
      logger.info('WebSocket reconnecting', reconnectData);
      connectionDispatch({ type: 'reconnecting' });
    },
    authRequired: (data: unknown) => {
      const authData = data as { allowPublicViewing: boolean };
      logger.info('Received AUTH_REQUIRED:', authData);
      const wsClient = radioService.wsClientInstance;
      const jwt = authStateRef.current.jwt;
      if (jwt) {
        logger.info('Sending JWT for authentication');
        wsClient.sendAuthToken(jwt);
      } else if (authData.allowPublicViewing) {
        logger.info('Joining as public viewer');
        wsClient.sendAuthPublicViewer();
      } else {
        logger.warn('Auth required but no JWT available');
      }
    },
    authResult: (data: unknown) => {
      const result = data as { success: boolean; role?: UserRole; label?: string; operatorIds?: string[]; error?: string };
      if (result.success) {
        logger.info('Auth succeeded, role:', result.role);
        const handshakeOperatorIds = getHandshakeOperatorIds();
        const handshakeSelectedOperatorId = getHandshakeSelectedOperatorId();
        radioService.sendHandshake(handshakeOperatorIds, handshakeSelectedOperatorId, clientInstanceId);
      } else {
        const errorCode = result.error;
        const localizedError = errorCode
          ? i18n.t(`auth:errors.${errorCode}`, { defaultValue: errorCode })
          : i18n.t('auth:login.failed');
        logger.error('Auth failed', { errorCode, localizedError });
      }
    },
    authExpired: (data: unknown) => {
      const expData = data as { reason?: string };
      logger.warn('JWT expired:', expData.reason);
      addToast({
        title: i18n.t('auth:expired.title'),
        description: i18n.t('auth:expired.description'),
        color: 'warning',
        timeout: 5000,
      });
    },
    disconnected: () => {
      handshakeCompleted = false;
      serverAnnouncesSlotPackClears = false;
      pendingEnabledOperatorIds = null;
      connectionDispatch({ type: 'disconnected' });
    },
    modeChanged: (data: unknown) => {
      const nextMode = data as ModeDescriptor;
      const previousModeName = radioStateRef.current.currentMode?.name ?? null;
      radioDispatch({ type: 'modeChanged', payload: nextMode });
      if (nextMode.name !== previousModeName) {
        spectrumNegotiation.applyModeDrivenSpectrumNegotiation();
      }
    },
    slotStart: (data: unknown) => {
      flushPendingOperatorStatuses();
      if (!isValidSlotInfoPayload(data)) {
        logger.warn('Ignoring invalid slotStart payload', {
          startMs: (data as { startMs?: unknown } | null | undefined)?.startMs,
        });
        return;
      }
      radioDispatch({ type: 'slotStart', payload: data });
    },
    systemStatus: (data: unknown) => {
      const status = data as SystemStatus;
      radioDispatch({ type: 'systemStatus', payload: status });
    },
    bootstrapStatusChanged: (data: unknown) => {
      radioDispatch({ type: 'bootstrapStatusChanged', payload: data as BootstrapStatus });
    },
    clockStatusChanged: (data: unknown) => {
      radioDispatch({ type: 'clockStatusChanged', payload: data as ClockStatusSummary });
    },
    spectrumCapabilities: (data: unknown) => {
      spectrumNegotiation.applySpectrumSelection(data as SpectrumCapabilities);
    },
    spectrumFrame: (data: unknown) => {
      const frame = data as SpectrumFrame;
      const profileId = frame.meta.profileId;
      if (!spectrumNegotiation.shouldAcceptSpectrumProfile(profileId)) {
        return;
      }
      spectrumNegotiation.onSpectrumFrame(frame);
    },
    spectrumSessionStateChanged: (data: unknown) => {
      spectrumNegotiation.onSpectrumSessionStateChanged(data as SpectrumSessionState);
    },
    decodeError: (data: unknown) => {
      radioDispatch({ type: 'decodeError', payload: data as DecodeErrorData });
    },
    error: (data: unknown) => {
      const errorData = data as ErrorEventData;
      const {
        message,
        userMessage,
        userMessageKey,
        userMessageParams,
        suggestions = [],
        severity = 'error',
        code,
        timestamp: _timestamp,
        context,
      } = errorData;
      // 优先使用后端提供的 i18n 翻译键本地化 userMessage
      const localizedUserMessage =
        userMessageKey && i18n.exists(userMessageKey)
          ? i18n.t(userMessageKey, userMessageParams ?? {})
          : (userMessage ?? message);

      let action: { label: string; handler: () => void } | undefined;

      if (code === 'CONNECTION_FAILED' || code === 'RADIO_CONNECTION_FAILED' || code === 'CONNECTION_TIMEOUT') {
        action = createRetryAction(() => {
          logger.debug('User clicked retry start');
          if (radioServiceRef.current) {
            radioServiceRef.current.startDecoding();
          }
        });
      } else if (code === 'ENGINE_START_FAILED') {
        action = createRetryAction(() => {
          logger.debug('User clicked retry start engine');
          if (radioServiceRef.current) {
            radioServiceRef.current.startDecoding();
          }
        });
      } else if (code === 'DEVICE_NOT_FOUND' || code === 'INVALID_CONFIG') {
        action = {
          label: i18n.t('common:action.openSettings'),
          handler: () => {
            window.dispatchEvent(new CustomEvent('openProfileModal'));
          },
        };
      } else if (code === 'TIMEOUT') {
        action = createRetryAction(() => {
          logger.debug('User clicked retry operation');
          addToast({
            title: i18n.t('toast:severity.info'),
            description: i18n.t('toast:hint.retryManually'),
            color: 'primary',
            timeout: 3000,
          });
        });
      } else if (code === 'STATE_CONFLICT') {
        action = createRefreshStatusAction(() => {
          logger.debug('User clicked refresh status');
          if (radioServiceRef.current) {
            radioServiceRef.current.getSystemStatus();
          }
        });
      } else if (code === 'RESOURCE_BUSY') {
        action = createRetryAction(() => {
          logger.debug('User clicked retry (resource busy)');
          addToast({
            title: i18n.t('toast:severity.info'),
            description: i18n.t('toast:hint.tryLater'),
            color: 'primary',
            timeout: 2000,
          });
        });
      } else if (isRetryableError(code)) {
        action = createRetryAction(() => {
          logger.debug(`User clicked retry (error code: ${code})`);
          addToast({
            title: i18n.t('toast:severity.info'),
            description: i18n.t('toast:hint.retryManually'),
            color: 'primary',
            timeout: 3000,
          });
        });
      }

      if (code === 'DECODE_WORKER_UNAVAILABLE') {
        const now = Date.now();
        if (now - lastDecodeWorkerUnavailableToastAt < DECODE_WORKER_UNAVAILABLE_TOAST_COOLDOWN_MS) {
          radioDispatch({
            type: 'error',
            payload: new Error(localizedUserMessage || message),
          });
          return;
        }
        lastDecodeWorkerUnavailableToastAt = now;
      }

      showErrorToast({
        userMessage: localizedUserMessage || message || i18n.t('errors:code.UNKNOWN_ERROR.userMessage'),
        suggestions,
        severity,
        code,
        technicalDetails: message,
        context,
        action,
      });

      radioDispatch({
        type: 'error',
        payload: new Error(message || i18n.t('errors:code.UNKNOWN_ERROR.userMessage')),
      });
    },
    slotPackUpdated: (data: unknown) => {
      const currentSlotMs = radioStateRef.current.currentMode?.slotMs;
      if (!isValidSlotPackPayload(data) || (currentSlotMs !== undefined && !isValidSlotMs(currentSlotMs))) {
        logger.warn('Ignoring invalid slotPackUpdated payload', {
          slotId: (data as { slotId?: unknown } | null | undefined)?.slotId,
          startMs: (data as { startMs?: unknown } | null | undefined)?.startMs,
          endMs: (data as { endMs?: unknown } | null | undefined)?.endMs,
          slotMs: currentSlotMs,
        });
        return;
      }
      slotPacksDispatch({ type: 'slotPackUpdated', payload: validateDecodeVisuals(data) });
    },
    slotPacksReset: (data: unknown) => {
      const resetData = data as { phase?: 'start' | 'complete' } | undefined;
      if (resetData?.phase === 'start') {
        logger.debug('Received slotPacksReset:start, buffering replacement slot history');
        slotPacksDispatch({ type: 'beginSync' });
        return;
      }

      if (resetData?.phase === 'complete') {
        logger.debug('Received slotPacksReset:complete, swapping in buffered slot history');
        slotPacksDispatch({ type: 'commitSync' });
        return;
      }

      logger.debug('Received legacy slotPacksReset, clearing local slot history');
      slotPacksDispatch({ type: 'CLEAR_DATA' });
    },
    logbookHealthChanged: (data: unknown) => {
      logger.warn('Logbook health changed:', data);
    },
    logbookWriteFailed: (data: unknown) => {
      const failure = data as {
        logBookId?: string;
        error?: { code?: string; message?: string };
      };
      const message = failure.error?.message || i18n.t('logbook:health.description.read_only');
      showErrorToast({
        userMessage: message,
        severity: 'error',
        code: failure.error?.code || 'LOGBOOK_WRITE_FAILED',
        suggestions: [i18n.t('logbook:health.retry')],
        context: failure.logBookId ? { logBookId: failure.logBookId } : undefined,
      });
      radioDispatch({ type: 'error', payload: new Error(message) });
    },
    operatorsList: (data: unknown) => {
      const operatorsData = data as { operators: OperatorStatus[] };
      radioDispatch({ type: 'operatorsList', payload: operatorsData.operators });
      syncCurrentOperatorSelection(operatorsData.operators.map((op) => op.id));

      const hiddenIds = getHiddenOperatorIds();
      if (hiddenIds.length > 0) {
        const allIds = operatorsData.operators.map((op) => op.id);
        const hiddenSet = new Set(hiddenIds);
        // Only sync if the received list actually contains operators that should be hidden.
        // This prevents infinite loops: server responds to setClientEnabledOperators with
        // a filtered operatorsList, and if no hidden operators remain, we stop re-sending.
        if (allIds.some((id) => hiddenSet.has(id))) {
          const enabledIds = allIds.filter((id) => !hiddenSet.has(id));
          logger.debug('Syncing enabled operators after receiving list:', enabledIds);
          syncEnabledOperatorsAfterHandshake(enabledIds);
        }
      }
    },
    operatorStatusUpdate: (() => {
      return (data: unknown) => {
        const status = data as OperatorStatus;

        const current = radioStateRef.current.operators.find((op) => op.id === status.id);
        const isHighPriority = !current ||
          current.isTransmitting !== status.isTransmitting ||
          current.isInActivePTT !== status.isInActivePTT ||
          current.strategy.name !== status.strategy.name;

        if (isHighPriority) {
          pendingOperatorStatuses.delete(status.id);
          radioDispatch({ type: 'operatorStatusUpdate', payload: status });
          return;
        }

        pendingOperatorStatuses.set(status.id, status);
        if (!operatorStatusFlushTimer) {
          operatorStatusFlushTimer = setTimeout(() => {
            for (const s of pendingOperatorStatuses.values()) {
              radioDispatch({ type: 'operatorStatusUpdate', payload: s });
            }
            pendingOperatorStatuses.clear();
            operatorStatusFlushTimer = null;
          }, 200);
        }
      };
    })(),
    frequencyChanged: (data: unknown) => {
      const freqData = data as FrequencyState;
      radioDispatch({ type: 'frequencyStateChanged', payload: freqData });
      if (typeof freqData.radioMode === 'string' && freqData.radioMode.trim()) {
        radioDispatch({ type: 'voiceRadioModeChanged', payload: freqData.radioMode });
      }
      // The server owns the decode history and announces every clear with
      // slotPacksReset; a frequency event alone never discards it.
      if (!serverAnnouncesSlotPackClears) {
        logger.debug('Frequency changed on a legacy server, clearing local slot history', { frequency: freqData.frequency });
        slotPacksDispatch({ type: 'CLEAR_DATA' });
      }
    },
    pttStatusChanged: (data: unknown) => {
      const pttData = data as { isTransmitting: boolean; operatorIds: string[] };
      logger.debug(`PTT status changed: ${pttData.isTransmitting ? 'transmitting' : 'idle'}, operators=[${pttData.operatorIds?.join(', ') || ''}]`);
      radioDispatch({ type: 'pttStatusChanged', payload: pttData });
    },
    txFaultChanged: (data: unknown) => {
      const parsed = TxFaultStatusSchema.safeParse(data);
      if (!parsed.success) {
        logger.warn('Ignoring invalid transmit fault status', { error: parsed.error.message });
        return;
      }
      radioDispatch({ type: 'txFaultChanged', payload: parsed.data });
    },
    tuneToneStatusChanged: (data: unknown) => {
      radioDispatch({ type: 'tuneToneStatusChanged', payload: data as import('@tx5dr/contracts').TuneToneStatus });
    },
    squelchStatusChanged: (data: unknown) => {
      radioDispatch({ type: 'squelchStatusChanged', payload: data as import('@tx5dr/contracts').SquelchStatus });
    },
    meterData: (() => {
      let lastDispatchTime = 0;
      let pendingData: MeterData | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      return (data: unknown) => {
        const now = Date.now();
        pendingData = data as MeterData;
        if (now - lastDispatchTime >= 100) {
          lastDispatchTime = now;
          radioDispatch({ type: 'meterData', payload: pendingData });
          pendingData = null;
        } else if (!timer) {
          timer = setTimeout(() => {
            if (pendingData) {
              lastDispatchTime = Date.now();
              radioDispatch({ type: 'meterData', payload: pendingData });
              pendingData = null;
            }
            timer = null;
          }, 100 - (now - lastDispatchTime));
        }
      };
    })(),
    handshakeComplete: async (data: unknown) => {
      const handshakeData = data as {
        finalSelectedOperatorId?: string | null;
        supportedFeatures?: unknown;
      };
      logger.info('Handshake complete', handshakeData);
      handshakeCompleted = true;
      serverAnnouncesSlotPackClears = Array.isArray(handshakeData.supportedFeatures)
        && handshakeData.supportedFeatures.includes(SLOT_PACKS_RESET_ON_CLEAR_FEATURE);
      connectionDispatch({ type: 'handshakeComplete' });
      if (Object.prototype.hasOwnProperty.call(handshakeData, 'finalSelectedOperatorId')) {
        const finalSelectedOperatorId = handshakeData.finalSelectedOperatorId ?? null;
        setSelectedOperatorId(finalSelectedOperatorId);
        radioDispatch({ type: 'setCurrentOperator', payload: finalSelectedOperatorId });
      }
      if (pendingEnabledOperatorIds) {
        const enabledIds = pendingEnabledOperatorIds;
        pendingEnabledOperatorIds = null;
        radioService.setClientEnabledOperators(enabledIds);
      }
      logger.info('Handshake complete, requesting profile list');
      try {
        const { api } = await import('@tx5dr/core');
        const profilesResponse = await api.getProfiles();
        logger.info('Profile list synced', { count: profilesResponse.profiles.length });
        radioDispatch({
          type: 'setProfiles',
          payload: {
            profiles: profilesResponse.profiles,
            activeProfileId: profilesResponse.activeProfileId,
            hasConfiguredProfiles: profilesResponse.hasConfiguredProfiles,
          },
        });
        spectrumNegotiation.applyProfileDrivenSpectrumNegotiation(
          profilesResponse.activeProfileId,
          capabilitiesRef.current?.profileId !== profilesResponse.activeProfileId,
        );
      } catch (error) {
        logger.error('Failed to fetch profile list:', error);
        radioDispatch({
          type: 'setProfiles',
          payload: { profiles: [], activeProfileId: null },
        });
        spectrumNegotiation.applyProfileDrivenSpectrumNegotiation(null, false);
      }

      try {
        const { api: stationApi } = await import('@tx5dr/core');
        const stationInfoResp = await stationApi.getStationInfo();
        radioDispatch({ type: 'setStationInfo', payload: stationInfoResp.data });
        logger.info('Station info loaded', { callsign: stationInfoResp.data.callsign ?? '(empty)' });
      } catch (error) {
        logger.warn('Failed to fetch station info', error);
      }

      refreshRealtimeState({ replaySpectrum: true });
    },
    radioStatusChanged: (data: unknown) => {
      const radioData = data as {
        connected: boolean;
        status: RadioConnectionStatus;
        radioInfo: RadioInfo | null;
        radioConfig?: HamlibConfig;
        connectionHealth?: ConnectionHealthInfo;
        reconnectProgress?: ReconnectProgress | null;
        coreCapabilities?: CoreRadioCapabilities;
        coreCapabilityDiagnostics?: CoreCapabilityDiagnostics;
        meterCapabilities?: MeterCapabilities;
        tunerCapabilities?: TunerCapabilities;
        reason?: string;
        message?: string;
        fakeFrequencyEffective?: boolean;
      };
      logger.debug('Radio status changed', { status: radioData.status || (radioData.connected ? 'connected' : 'disconnected'), reason: radioData.reason });

      radioDispatch({
        type: 'radioStatusUpdate',
        payload: {
          radioConnected: radioData.connected,
          status: radioData.status,
          radioInfo: radioData.radioInfo,
          radioConfig: radioData.radioConfig,
          radioConnectionHealth: radioData.connectionHealth,
          reconnectProgress: radioData.reconnectProgress ?? null,
          coreCapabilities: radioData.coreCapabilities,
          coreCapabilityDiagnostics: radioData.coreCapabilityDiagnostics,
          meterCapabilities: radioData.meterCapabilities,
          tunerCapabilities: radioData.tunerCapabilities,
          fakeFrequencyEffective: radioData.fakeFrequencyEffective,
        },
      });
    },
    radioError: (data: unknown) => {
      const errorData = data as RadioErrorEventData;
      logger.warn('Radio error received:', errorData);

      const record: RadioErrorRecord = {
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        message: errorData.message,
        userMessage: errorData.userMessage || errorData.message,
        userMessageKey: errorData.userMessageKey,
        userMessageParams: errorData.userMessageParams,
        suggestions: errorData.suggestions || [],
        severity: (errorData.severity as RadioErrorRecord['severity']) || 'error',
        code: errorData.code,
        timestamp: errorData.timestamp || new Date().toISOString(),
        context: errorData.context as Record<string, unknown> | undefined,
        stack: errorData.stack,
        connectionHealth: errorData.connectionHealth,
        profileId: errorData.profileId ?? null,
        profileName: errorData.profileName ?? null,
      };

      radioDispatch({ type: 'radioError', payload: record });
    },
    radioDisconnectedDuringTransmission: (data: unknown) => {
      logger.warn('Radio disconnected during transmission:', data);
    },
    textMessage: (data: unknown) => {
      const msgData = data as { title: string; text: string; color?: string; timeout?: number | null; key?: string; params?: Record<string, string>; createdAtMs?: number };
      logger.debug('Text message received:', msgData);
      const title = msgData.key
        ? i18n.t(`toast:serverMessage.${msgData.key}.title`, msgData.params || {})
        : msgData.title;
      const description = msgData.key
        ? i18n.t(`toast:serverMessage.${msgData.key}.description`, { ...msgData.params, defaultValue: msgData.text })
        : msgData.text;
      const toast: ServerTextToastMessage = {
        title,
        description,
        color: (msgData.color as 'default' | 'foreground' | 'primary' | 'secondary' | 'success' | 'warning' | 'danger' | undefined) || 'default',
        timeout: msgData.timeout === null ? undefined : (msgData.timeout || 3000),
        key: msgData.key,
        params: msgData.params,
        createdAtMs: msgData.createdAtMs,
      };
      if (handleServerToastAggregation(toast, addToast)) {
        return;
      }
      addToast({
        title: toast.title,
        description: toast.description,
        color: toast.color,
        timeout: toast.timeout,
        dedupeKey: getServerToastDedupeKey(toast),
      });
    },
    profileChanged: (data: unknown) => {
      const profileData = data as ProfileChangedEvent;
      logger.info('Profile switched', { profileId: profileData.profileId, name: profileData.profile.name });
      radioDispatch({ type: 'profileChanged', payload: profileData });
      spectrumNegotiation.applyProfileDrivenSpectrumNegotiation(profileData.profileId, true);
    },
    profileListUpdated: (data: unknown) => {
      const listData = data as { profiles: RadioProfile[]; activeProfileId: string | null; hasConfiguredProfiles?: boolean };
      logger.info('Profile list updated', { count: listData.profiles.length });
      radioDispatch({ type: 'profileListUpdated', payload: listData });
      if (listData.activeProfileId !== activeProfileIdRef.current) {
        spectrumNegotiation.applyProfileDrivenSpectrumNegotiation(
          listData.activeProfileId,
          capabilitiesRef.current?.profileId !== listData.activeProfileId,
        );
      }
    },
    voicePttLockChanged: (data: unknown) => {
      const lockData = data as VoicePTTLock;
      logger.debug('Voice PTT lock changed:', lockData);
      radioDispatch({ type: 'voicePttLockChanged', payload: lockData });
    },
    androidOperatorAudioStatusChanged: (data: unknown) => {
      radioDispatch({ type: 'androidOperatorAudioStatusChanged', payload: data as AndroidOperatorAudioStatus });
    },
    voiceRadioModeChanged: (data: unknown) => {
      const modeData = data as { radioMode: string };
      logger.debug('Voice radio mode changed:', modeData.radioMode);
      radioDispatch({ type: 'voiceRadioModeChanged', payload: modeData.radioMode });
    },
    radioCapabilityList: (data: unknown) => {
      const listData = data as CapabilityList;
      logger.debug('Radio capability list received', {
        descriptorCount: listData.descriptors.length,
        stateCount: listData.capabilities.length,
      });
      radioDispatch({ type: 'setCapabilityList', payload: listData });

      // Sync split state from capability snapshot
      const splitCap = listData.capabilities.find(c => c.id === 'split_enabled');
      if (splitCap) {
        radioDispatch({ type: 'splitStateChanged', payload: getSplitStatePayload(splitCap) });
      }
    },
    radioCapabilityChanged: (data: unknown) => {
      const state = data as CapabilityState;
      logger.debug('Radio capability changed', { id: state.id, value: state.value });
      radioDispatch({ type: 'updateCapabilityState', payload: state });

      // Sync split state to dedicated radio state fields
      if (state.id === 'split_enabled') {
        radioDispatch({ type: 'splitStateChanged', payload: getSplitStatePayload(state) });
      }
    },
    audioSidecarStatusChanged: (data: unknown) => {
      const payload = data as AudioSidecarStatusPayload;
      logger.debug('Audio sidecar status changed', { status: payload.status, retryAttempt: payload.retryAttempt });
      radioDispatch({ type: 'audioSidecarStatusChanged', payload });
    },
    cwKeyerStatusChanged: (data: unknown) => {
      radioDispatch({ type: 'UPDATE_CW_KEYER_STATUS', payload: data as import('@tx5dr/contracts').CWKeyerStatus });
    },
    cwConfigChanged: (data: unknown) => {
      radioDispatch({ type: 'UPDATE_CW_CONFIG', payload: data as import('@tx5dr/contracts').CWKeyerConfig });
    },
  };
}
