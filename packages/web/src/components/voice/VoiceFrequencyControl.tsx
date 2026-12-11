import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Button,
  ButtonGroup,
  Card,
  Header,
  Label,
  ListBox,
  Separator,
  Tooltip,
} from '@heroui/react';
import { addToast } from '../../utils/toast';
import { api, ApiError } from '@tx5dr/core';
import { useCapabilityDescriptor, useCapabilityState, useConnection, useOperators, useProfiles, useRadioConnectionState, useRadioModeState, useSplitState } from '../../store/radioStore';
import { useAuth, useHasMinRole, useCan, useAbility } from '../../store/authStore';
import { UserRole, type PresetFrequency } from '@tx5dr/contracts';
import { showErrorToast } from '../../utils/errorToast';
import { useTranslation } from 'react-i18next';
import { createLogger } from '../../utils/logger';
import { canExecuteRadioFrequency, canWriteRadioFrequency, isCoreCapabilityAvailable } from '../../utils/radioControl';
import { resetOperatorsForOperatingStateChange } from '../../utils/operatorReset';
import { FrequencyPresetAddModal } from '../settings/FrequencyPresetAddModal';
import { formatToneSquelch } from '../../utils/toneSquelch';
import { setRadioFrequencyWithIntent } from '../../utils/radioFrequencyIntent';
import { FrequencyDigit } from '../radio/frequency/FrequencyDigit';
import { SPLIT_FREQUENCY_ROW_CLASS, SplitFrequencyLayout } from '../radio/frequency/SplitFrequencyLayout';
import { SplitSettingsPopover } from '../radio/frequency/SplitSettingsPopover';
import { deriveVoiceRadioModeOptions } from '../../utils/voiceRadioModeOptions';
import { formatFrequencyMHz } from '../../utils/frequencyMHz';
import { TooltipRegion } from '../../radio-capability/TooltipRegion';

const logger = createLogger('VoiceFrequencyControl');
const CURRENT_CUSTOM_FREQUENCY_KEY = '__current_custom_analog_frequency__';
const CUSTOM_BAND = 'custom';

interface FrequencyPreset {
  key: string;
  label: string;
  frequency: number;
  band: string;
  mode: string;
  radioMode?: string;
  repeaterShift?: 'none' | 'minus' | 'plus';
  repeaterOffsetHz?: number;
  toneMode?: 'none' | 'ctcss' | 'dcs';
  ctcssToneTenthsHz?: number;
  dcsCode?: number;
  region?: 'global' | 'iaru1' | 'iaru2' | 'iaru3';
  imagePurpose?: 'activity' | 'iss' | 'weatherfax';
  audioCenterHz?: number;
  assignedFrequency?: number;
  faxEmission?: 'J3C' | 'F3C' | 'F1C';
  carrierFrequency?: number;
}

/**
 * Voice Frequency Control Component
 *
 * Large frequency display, radio mode selector (USB/LSB/FM/AM),
 * scrollable preset frequency list with band grouping.
 */
export interface VoiceFrequencyControlProps {
  presetMode?: 'VOICE' | 'SSTV' | 'FAX';
  compact?: boolean;
  hideTitle?: boolean;
}

export const VoiceFrequencyControl: React.FC<VoiceFrequencyControlProps> = ({ presetMode = 'VOICE', compact = false, hideTitle = false }) => {
  const { t } = useTranslation('voice');
  const connection = useConnection();
  const { operators } = useOperators();
  const { activeProfileId } = useProfiles();
  const radioConnection = useRadioConnectionState();
  const radio = useRadioModeState();
  const radioModeDescriptor = useCapabilityDescriptor('radio_mode');
  const radioModeCapabilityState = useCapabilityState('radio_mode');
  const { state: authState } = useAuth();
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const canUseAuthenticatedRest = !authState.authEnabled || Boolean(authState.jwt);
  const canSetFrequency = useCan('execute', 'RadioFrequency');
  const canManageFrequencyPresets = useCan('update', 'SettingsFrequencyPresets');
  const ability = useAbility();
  const canWriteFrequency = canWriteRadioFrequency(canSetFrequency, radioConnection.coreCapabilities);
  const canWriteTargetFrequency = useCallback((frequency: number) => (
    canWriteFrequency && canExecuteRadioFrequency(ability, frequency)
  ), [ability, canWriteFrequency]);
  const writeRadioModeAvailable = isCoreCapabilityAvailable(radioConnection.coreCapabilities, 'writeRadioMode');
  // The radio_mode capability poll calls conn.getMode() directly, so a poll failure marks
  // the capability unavailable (value=null) but does NOT touch the core readRadioMode
  // capability. Use the capability's availability/value as the accurate "can read mode"
  // signal instead of the core capability.
  const readRadioModeAvailable = radioModeCapabilityState?.supported !== false
    && radioModeCapabilityState?.availability !== 'unavailable';
  const actualRadioMode = radioModeCapabilityState?.value ?? null;
  // When the radio rejects a mode write (e.g. mode not supported on the current band),
  // the backend marks writeRadioMode unsupported. We surface this as a warning state
  // (yellow border) instead of disabling the buttons, so the user can retry.
  const modeWriteWarning = !writeRadioModeAvailable;

  const [presets, setPresets] = useState<FrequencyPreset[]>([]);
  const [isLoadingPresets, setIsLoadingPresets] = useState(false);
  const [currentFrequency, setCurrentFrequency] = useState<number>(14270000);
  const currentFrequencyRef = React.useRef(currentFrequency);
  currentFrequencyRef.current = currentFrequency;
  const [currentRadioMode, setCurrentRadioMode] = useState<string>('USB');
  const [isAddPresetModalOpen, setIsAddPresetModalOpen] = useState(false);

  // Split state
  const { splitEnabled, splitTxFrequency, splitTxFrequencyWritable } = useSplitState();
  const showSplitFrequencyControls = splitEnabled;
  const [currentTxFrequency, setCurrentTxFrequency] = useState<number>(
    splitTxFrequency && splitTxFrequency > 0 ? splitTxFrequency : 0,
  );
  const currentTxFrequencyRef = React.useRef(currentTxFrequency);
  currentTxFrequencyRef.current = currentTxFrequency;
  const canEditSplitTxFrequency = currentTxFrequency > 0;

  // Sync TX frequency from store when split state changes
  useEffect(() => {
    if (!splitEnabled) {
      return;
    }
    if (splitTxFrequency && splitTxFrequency > 0) {
      setCurrentTxFrequency(splitTxFrequency);
    }
  }, [splitEnabled, splitTxFrequency]);

  // TX frequency echo suppression
  const pendingTxFreqRef = React.useRef<{ intendedFrequency: number; sentAt: number } | null>(null);
  const txFreqDebounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyTxFrequency = useCallback((newFreq: number) => {
    if (!canWriteFrequency || !splitTxFrequencyWritable || !connection.state.isConnected) {
      pendingTxFreqRef.current = null;
      return;
    }

    setCurrentTxFrequency(newFreq);
    pendingTxFreqRef.current = { intendedFrequency: newFreq, sentAt: Date.now() };
    if (txFreqDebounceTimerRef.current) {
      clearTimeout(txFreqDebounceTimerRef.current);
    }
    txFreqDebounceTimerRef.current = setTimeout(() => {
      txFreqDebounceTimerRef.current = null;
      const pending = pendingTxFreqRef.current;
      if (!pending) return;
      pendingTxFreqRef.current = { intendedFrequency: pending.intendedFrequency, sentAt: Date.now() };
      const wsClient = connection.state.radioService?.wsClientInstance;
      if (wsClient) {
        wsClient.setSplitFrequency(pending.intendedFrequency);
      }
    }, FREQ_DEBOUNCE_MS);
  }, [canWriteFrequency, connection.state.isConnected, connection.state.radioService, splitTxFrequencyWritable]);

  // Pending frequency tracking: suppresses stale server echo (e.g. from 5s radio polling)
  // overwriting user's just-typed value. Also used as a trailing-debounce buffer so that
  // rapid consecutive digit edits (▲/▼ clicks, arrow keys, 0-9 direct entry) coalesce into
  // a single setRadioFrequency call.
  const pendingFreqRef = React.useRef<{ intendedFrequency: number; sentAt: number } | null>(null);
  const freqDebounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const FREQ_PENDING_TIMEOUT_MS = 1500;
  const FREQ_MATCH_TOLERANCE_HZ = 10;
  const FREQ_DEBOUNCE_MS = 50;

  const resetOperatorsAfterOperatingStateChange = useCallback(() => {
    resetOperatorsForOperatingStateChange({
      operators,
      radioService: connection.state.radioService,
    });
  }, [connection.state.radioService, operators]);

  // Accept a server-pushed frequency, honoring any pending local intent.
  // Server echoes (via WS frequencyChanged OR global radio store sync) can lag behind
  // rapid user edits — if a pending intent exists and the echo doesn't match it within
  // the tolerance window, ignore the echo to keep UI stable. Pending auto-releases
  // after FREQ_PENDING_TIMEOUT_MS so a stuck hardware won't leave UI permanently out of sync.
  const acceptServerFrequency = useCallback((incoming: number | null | undefined) => {
    if (typeof incoming !== 'number' || incoming <= 0) return;
    const pending = pendingFreqRef.current;
    if (pending) {
      const withinWindow = Date.now() - pending.sentAt < FREQ_PENDING_TIMEOUT_MS;
      const matched = Math.abs(incoming - pending.intendedFrequency) < FREQ_MATCH_TOLERANCE_HZ;
      if (withinWindow && !matched) return;
      if (matched) pendingFreqRef.current = null;
    }
    setCurrentFrequency(incoming);
  }, []);

  // Send the most recent pending frequency to the server. Reused by both the debounced
  // digit-edit path and the preset-select path (which bypasses debounce for snappy feel).
  const flushPendingFrequency = useCallback(async (
    overrides?: { band?: string; description?: string; radioMode?: string },
  ) => {
    const pending = pendingFreqRef.current;
    if (!pending) return;

    if (!canWriteTargetFrequency(pending.intendedFrequency) || !connection.state.isConnected) {
      pendingFreqRef.current = null;
      return;
    }

    const freq = pending.intendedFrequency;
    pendingFreqRef.current = { intendedFrequency: freq, sentAt: Date.now() };
    try {
      const request: Parameters<typeof setRadioFrequencyWithIntent>[0] = {
        frequency: freq,
        mode: presetMode,
        band: overrides?.band ?? 'Custom',
        description: overrides?.description ?? `${formatFrequencyMHz(freq)} MHz`,
      };
      if (typeof overrides?.radioMode === 'string' && overrides.radioMode.trim().length > 0) {
        request.radioMode = overrides.radioMode;
      }

      const response = await setRadioFrequencyWithIntent(request);
      if (response.success) {
        resetOperatorsAfterOperatingStateChange();
      }
    } catch (error) {
      logger.error('Failed to set frequency:', error);
    }
  }, [canWriteTargetFrequency, connection.state.isConnected, presetMode, resetOperatorsAfterOperatingStateChange]);

  // Apply a new frequency from digit edits. Updates UI immediately, marks pending,
  // and coalesces rapid consecutive edits via a 50ms trailing debounce.
  const applyFrequency = useCallback((newFreq: number) => {
    if (!canWriteTargetFrequency(newFreq) || !connection.state.isConnected) {
      pendingFreqRef.current = null;
      return;
    }

    setCurrentFrequency(newFreq);
    pendingFreqRef.current = { intendedFrequency: newFreq, sentAt: Date.now() };
    if (freqDebounceTimerRef.current) {
      clearTimeout(freqDebounceTimerRef.current);
    }
    freqDebounceTimerRef.current = setTimeout(() => {
      freqDebounceTimerRef.current = null;
      void flushPendingFrequency();
    }, FREQ_DEBOUNCE_MS);
  }, [canWriteTargetFrequency, connection.state.isConnected, flushPendingFrequency]);

  // Cleanup debounce timers on unmount
  useEffect(() => () => {
    if (freqDebounceTimerRef.current) {
      clearTimeout(freqDebounceTimerRef.current);
      freqDebounceTimerRef.current = null;
    }
    if (txFreqDebounceTimerRef.current) {
      clearTimeout(txFreqDebounceTimerRef.current);
      txFreqDebounceTimerRef.current = null;
    }
  }, []);

  const radioModeOptions = useMemo(
    () => deriveVoiceRadioModeOptions(radioModeDescriptor, radioModeCapabilityState),
    [radioModeDescriptor, radioModeCapabilityState],
  );

  // Which mode is highlighted:
  // - writeRadioMode available: follow the (optimistic, event-synced) local selection.
  // - writeRadioMode unavailable + can still read mode: revert to the radio's actual mode.
  // - writeRadioMode unavailable + cannot read mode: deselect everything.
  const selectedRadioMode = writeRadioModeAvailable
    ? currentRadioMode
    : (readRadioModeAvailable && actualRadioMode ? actualRadioMode : null);

  const modeWarningTooltip = readRadioModeAvailable
    ? t('radioMode.warningReverted')
    : t('radioMode.warningUnknown');
  const formatFrequencyLabel = useCallback((frequency: number) => `${formatFrequencyMHz(frequency)} MHz`, []);
  const formatBandLabel = useCallback((band?: string | null) => {
    if (!band || band.toLowerCase() === CUSTOM_BAND) {
      return t('frequency.customBand');
    }
    return band;
  }, [t]);
  const formatRepeaterDuplex = useCallback((preset: Pick<FrequencyPreset, 'repeaterShift' | 'repeaterOffsetHz'>) => {
    const shift = preset.repeaterShift ?? 'none';
    if (shift === 'none' || !preset.repeaterOffsetHz) {
      return '';
    }
    return `${shift === 'plus' ? '+' : '-'}${preset.repeaterOffsetHz / 1_000} kHz`;
  }, []);
  const loadVoicePresets = useCallback(async () => {
    if (!connection.state.isConnected) return;
    if (!canUseAuthenticatedRest) {
      setPresets([]);
      return;
    }

    setIsLoadingPresets(true);
    try {
      const [presetsResponse, lastFreqResponse] = await Promise.all([
        api.getPresetFrequencies(),
        api.getLastFrequency(),
      ]);

      if (presetsResponse.success && Array.isArray(presetsResponse.presets)) {
        // Filter for VOICE mode presets and always present them in ascending frequency order.
        // The settings editor still preserves manual ordering for editing, but the operator-facing
        // voice control list should remain predictable and frequency-centric.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const voicePresets: FrequencyPreset[] = presetsResponse.presets
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .filter((p: any) => p.mode === presetMode)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .map((p: any) => ({
            key: String(p.frequency),
            label: p.description || `${formatBandLabel(p.band)} ${formatFrequencyMHz(p.frequency)} MHz`,
            frequency: p.frequency,
            band: p.band,
            mode: p.mode,
            radioMode: p.radioMode,
            repeaterShift: p.repeaterShift,
            repeaterOffsetHz: p.repeaterOffsetHz,
            toneMode: p.toneMode,
            ctcssToneTenthsHz: p.ctcssToneTenthsHz,
            dcsCode: p.dcsCode,
            region: p.region,
            imagePurpose: p.imagePurpose,
            audioCenterHz: p.audioCenterHz,
            assignedFrequency: p.assignedFrequency,
            faxEmission: p.faxEmission,
            carrierFrequency: p.carrierFrequency,
          }))
          .sort((a, b) => a.frequency - b.frequency);
        setPresets(voicePresets);
      }

      // Restore last voice frequency (separate from digital mode frequency)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const lastVoice = presetMode === 'VOICE'
          ? lastFreqResponse.lastVoiceFrequency
          : (lastFreqResponse.lastImageFrequency?.mode === presetMode ? lastFreqResponse.lastImageFrequency : null);
      if (lastVoice && lastVoice.frequency) {
        setCurrentFrequency(lastVoice.frequency);
        if (lastVoice.radioMode) setCurrentRadioMode(lastVoice.radioMode);
        logger.info('Restored last voice frequency', {
          frequency: lastVoice.frequency,
          radioMode: lastVoice.radioMode,
          repeaterShift: lastVoice.repeaterShift,
          repeaterOffsetHz: lastVoice.repeaterOffsetHz,
          toneMode: lastVoice.toneMode,
          ctcssToneTenthsHz: lastVoice.ctcssToneTenthsHz,
          dcsCode: lastVoice.dcsCode,
        });
      }
    } catch (error) {
      logger.error('Failed to load voice presets:', error);
    } finally {
      setIsLoadingPresets(false);
    }
  }, [canUseAuthenticatedRest, connection.state.isConnected, formatBandLabel, activeProfileId, presetMode]);

  // Load voice frequency presets + restore last frequency
  useEffect(() => {
    void loadVoicePresets();
  }, [loadVoicePresets]);

  useEffect(() => {
    const handleFrequencyPresetsUpdated = () => {
      void loadVoicePresets();
    };

    window.addEventListener('frequencyPresetsUpdated', handleFrequencyPresetsUpdated);
    return () => {
      window.removeEventListener('frequencyPresetsUpdated', handleFrequencyPresetsUpdated);
    };
  }, [loadVoicePresets]);

  // Sync current frequency from radio state (via global store). Goes through
  // acceptServerFrequency to honor pending local intent and avoid echo-triggered flicker.
  useEffect(() => {
    acceptServerFrequency(radio.currentRadioFrequency);
  }, [radio.currentRadioFrequency, acceptServerFrequency]);

  useEffect(() => {
    if (radio.currentRadioMode) {
      setCurrentRadioMode(radio.currentRadioMode);
    }
  }, [radio.currentRadioMode]);

  // Group presets by band (with CASL frequency condition filtering)
  const groupedPresets = useMemo(() => {
    let filtered = presets;
    // CASL 条件过滤：非 admin 用户只显示被允许的频率预设
    if (!isAdmin && canSetFrequency) {
      filtered = presets.filter(preset =>
        canExecuteRadioFrequency(ability, preset.frequency),
      );
    }
    const groups: Record<string, FrequencyPreset[]> = {};
    for (const preset of filtered) {
      const band = formatBandLabel(preset.band);
      if (!groups[band]) groups[band] = [];
      groups[band].push(preset);
    }
    return groups;
  }, [presets, isAdmin, canSetFrequency, ability, formatBandLabel]);

  const currentPresetSelection = useMemo(() => {
    const preset = presets.find(item => item.frequency === currentFrequency);
    if (preset) {
      return preset;
    }

    return {
      key: CURRENT_CUSTOM_FREQUENCY_KEY,
      label: formatFrequencyLabel(currentFrequency),
      frequency: currentFrequency,
      band: CUSTOM_BAND,
      mode: presetMode,
      radioMode: currentRadioMode,
      repeaterShift: 'none',
      toneMode: 'none',
    } satisfies FrequencyPreset;
  }, [currentFrequency, currentRadioMode, formatFrequencyLabel, presetMode, presets]);

  const currentPresetForEdit = useMemo<PresetFrequency | null>(() => {
    const preset = presets.find(item => item.frequency === currentFrequency);
    if (!preset) return null;
    const supportsFmOptions = (preset.radioMode ?? currentRadioMode) === 'FM';

    return {
      band: preset.band,
      mode: presetMode,
      radioMode: preset.radioMode ?? currentRadioMode,
      frequency: preset.frequency,
      description: preset.label,
      ...(preset.region ? { region: preset.region } : {}),
      ...(preset.imagePurpose ? { imagePurpose: preset.imagePurpose } : {}),
      ...(preset.audioCenterHz ? { audioCenterHz: preset.audioCenterHz } : {}),
      ...(preset.assignedFrequency ? { assignedFrequency: preset.assignedFrequency } : {}),
      ...(preset.faxEmission ? { faxEmission: preset.faxEmission } : {}),
      ...(preset.carrierFrequency ? { carrierFrequency: preset.carrierFrequency } : {}),
      ...(supportsFmOptions && preset.repeaterShift && preset.repeaterShift !== 'none'
        ? { repeaterShift: preset.repeaterShift, repeaterOffsetHz: preset.repeaterOffsetHz }
        : {}),
      ...(supportsFmOptions && preset.toneMode === 'ctcss'
        ? { toneMode: 'ctcss' as const, ctcssToneTenthsHz: preset.ctcssToneTenthsHz }
        : {}),
      ...(supportsFmOptions && preset.toneMode === 'dcs'
        ? { toneMode: 'dcs' as const, dcsCode: preset.dcsCode }
        : {}),
    };
  }, [currentFrequency, currentRadioMode, presetMode, presets]);

  const listboxSections = useMemo(() => {
    const entries = Object.entries(groupedPresets);

    if (currentPresetSelection.key !== CURRENT_CUSTOM_FREQUENCY_KEY) {
      return entries;
    }

    const currentBand = formatBandLabel(currentPresetSelection.band);
    const merged = entries.map(([band, bandPresets]) => (
      band === currentBand
        ? [band, [currentPresetSelection, ...bandPresets]]
        : [band, bandPresets]
    )) as [string, FrequencyPreset[]][];

    if (merged.some(([band]) => band === currentBand)) {
      return merged;
    }

    return [[currentBand, [currentPresetSelection]], ...entries] as [string, FrequencyPreset[]][];
  }, [currentPresetSelection, formatBandLabel, groupedPresets]);

  // Break frequency into individual digits with their place values
  // Fixed format: XXX.XXX.XXX (3+3+3 digits, leading zeros shown dimmed)
  const frequencyDigits = useMemo(() => {
    const freq = Math.round(currentFrequency);
    const mhzWhole = Math.floor(freq / 1000000);
    const remainder = freq % 1000000;
    const khzPart = Math.floor(remainder / 1000);
    const hzPart = remainder % 1000;

    // Always 3 digits for each group
    const mhzStr = String(mhzWhole).padStart(3, '0');
    const khzStr = String(khzPart).padStart(3, '0');
    const hzStr = String(hzPart).padStart(3, '0');

    type DigitEntry = { char: string; placeValue: number; isSeparator: false; index: number; isLeadingZero: boolean }
      | { char: string; isSeparator: true };
    const result: DigitEntry[] = [];

    // MHz digits (fixed 3 digits: 000-999)
    const mhzPlaces = [100000000, 10000000, 1000000];
    let seenNonZero = false;
    for (let i = 0; i < 3; i++) {
      const isLeadingZero = !seenNonZero && mhzStr[i] === '0';
      if (mhzStr[i] !== '0') seenNonZero = true;
      result.push({ char: mhzStr[i], placeValue: mhzPlaces[i], isSeparator: false, index: result.length, isLeadingZero });
    }
    result.push({ char: '.', isSeparator: true });

    // kHz digits (always 3)
    const khzPlaces = [100000, 10000, 1000];
    for (let i = 0; i < 3; i++) {
      result.push({ char: khzStr[i], placeValue: khzPlaces[i], isSeparator: false, index: result.length, isLeadingZero: false });
    }
    result.push({ char: '.', isSeparator: true });

    // Hz digits (always 3)
    const hzPlaces = [100, 10, 1];
    for (let i = 0; i < 3; i++) {
      result.push({ char: hzStr[i], placeValue: hzPlaces[i], isSeparator: false, index: result.length, isLeadingZero: false });
    }

    return result;
  }, [currentFrequency]);

  const txFrequencyDigits = useMemo(() => {
    const freq = Math.round(currentTxFrequency);
    const mhzWhole = Math.floor(freq / 1000000);
    const remainder = freq % 1000000;
    const khzPart = Math.floor(remainder / 1000);
    const hzPart = remainder % 1000;

    const mhzStr = String(mhzWhole).padStart(3, '0');
    const khzStr = String(khzPart).padStart(3, '0');
    const hzStr = String(hzPart).padStart(3, '0');

    type DigitEntry = { char: string; placeValue: number; isSeparator: false; index: number; isLeadingZero: boolean }
      | { char: string; isSeparator: true };
    const result: DigitEntry[] = [];

    const mhzPlaces = [100000000, 10000000, 1000000];
    let seenNonZero = false;
    for (let i = 0; i < 3; i++) {
      const isLeadingZero = !seenNonZero && mhzStr[i] === '0';
      if (mhzStr[i] !== '0') seenNonZero = true;
      result.push({ char: mhzStr[i], placeValue: mhzPlaces[i], isSeparator: false, index: result.length, isLeadingZero });
    }
    result.push({ char: '.', isSeparator: true });

    const khzPlaces = [100000, 10000, 1000];
    for (let i = 0; i < 3; i++) {
      result.push({ char: khzStr[i], placeValue: khzPlaces[i], isSeparator: false, index: result.length, isLeadingZero: false });
    }
    result.push({ char: '.', isSeparator: true });

    const hzPlaces = [100, 10, 1];
    for (let i = 0; i < 3; i++) {
      result.push({ char: hzStr[i], placeValue: hzPlaces[i], isSeparator: false, index: result.length, isLeadingZero: false });
    }

    return result;
  }, [currentTxFrequency]);

  const changeTxDigitAtPlace = useCallback((placeValue: number, delta: number) => {
    const freq = currentTxFrequencyRef.current;
    const newFreq = Math.max(0, freq + delta * placeValue);
    if (newFreq < 1000000 || newFreq > 1000000000) return;
    applyTxFrequency(newFreq);
  }, [applyTxFrequency]);

  const setTxDigitAtPlace = useCallback((placeValue: number, newDigitValue: number) => {
    const freq = Math.round(currentTxFrequencyRef.current);
    const currentDigit = Math.floor(freq / placeValue) % 10;
    const delta = newDigitValue - currentDigit;
    if (delta === 0) return;
    const newFreq = freq + delta * placeValue;
    if (newFreq < 1000000 || newFreq > 1000000000) return;
    applyTxFrequency(newFreq);
  }, [applyTxFrequency]);

  // Change a single digit at a given place value (stable - reads from ref)
  const changeDigitAtPlace = useCallback((placeValue: number, delta: number) => {
    const freq = currentFrequencyRef.current;
    const newFreq = Math.max(0, freq + delta * placeValue);
    if (newFreq < 1000000 || newFreq > 1000000000) return;
    applyFrequency(newFreq);
  }, [applyFrequency]);

  // Set a specific digit value at a given place value (stable - reads from ref)
  const setDigitAtPlace = useCallback((placeValue: number, newDigitValue: number) => {
    const freq = Math.round(currentFrequencyRef.current);
    const currentDigit = Math.floor(freq / placeValue) % 10;
    const delta = newDigitValue - currentDigit;
    if (delta === 0) return;
    const newFreq = freq + delta * placeValue;
    if (newFreq < 1000000 || newFreq > 1000000000) return;
    applyFrequency(newFreq);
  }, [applyFrequency]);

  // Handle frequency preset selection
  const handlePresetSelect = async (key: string) => {
    if (!canWriteFrequency || !connection.state.isConnected) return;

    const preset = presets.find(p => p.key === key);
    if (!preset) return;
    if (!canWriteTargetFrequency(preset.frequency)) return;

    // Immediately update UI + register pending intent so any stale server echo
    // (incl. in-flight debounced digit edits) is suppressed until preset confirms.
    setCurrentFrequency(preset.frequency);
    const previousRadioMode = currentRadioMode;
    if (preset.radioMode) setCurrentRadioMode(preset.radioMode);
    pendingFreqRef.current = { intendedFrequency: preset.frequency, sentAt: Date.now() };
    if (freqDebounceTimerRef.current) {
      clearTimeout(freqDebounceTimerRef.current);
      freqDebounceTimerRef.current = null;
    }

    try {
      const supportsFmOptions = preset.radioMode === 'FM';
      const request: Parameters<typeof setRadioFrequencyWithIntent>[0] = {
        frequency: preset.frequency,
        mode: presetMode,
        band: preset.band,
        description: preset.label,
        radioMode: preset.radioMode,
      };

      if (supportsFmOptions) {
        request.repeaterShift = preset.repeaterShift ?? 'none';
        request.repeaterOffsetHz = preset.repeaterOffsetHz;
        request.toneMode = preset.toneMode ?? 'none';
        request.ctcssToneTenthsHz = preset.ctcssToneTenthsHz;
        request.dcsCode = preset.dcsCode;
      }

      const response = await setRadioFrequencyWithIntent(request);

      if (response.success) {
        if (pendingFreqRef.current) {
          pendingFreqRef.current = { intendedFrequency: preset.frequency, sentAt: Date.now() };
        }
        if (response.radioMode) {
          setCurrentRadioMode(response.radioMode);
        } else {
          setCurrentRadioMode(previousRadioMode);
        }
        resetOperatorsAfterOperatingStateChange();
        addToast({
          title: t('frequency.switchSuccess'),
          description: t('frequency.switched', { freq: formatFrequencyMHz(preset.frequency) }),
          color: 'success',
          timeout: 3000,
        });
      }
    } catch (error) {
      logger.error('Failed to set voice frequency:', error);
      if (error instanceof ApiError) {
        showErrorToast({ userMessage: error.userMessage, suggestions: error.suggestions, severity: error.severity, code: error.code });
      }
    }
  };

  // Handle radio mode change
  const handleRadioModeChange = async (mode: string) => {
    if (!canSetFrequency) return;
    const previousRadioMode = currentRadioMode;
    setCurrentRadioMode(mode);
    if (presetMode === 'VOICE' && !modeWriteWarning) {
      connection.state.radioService?.setVoiceRadioMode(mode);
    } else {
      try {
        const response = await setRadioFrequencyWithIntent({
          frequency: currentFrequency,
          mode: presetMode,
          band: currentPresetSelection.band,
          description: currentPresetSelection.label,
          radioMode: mode,
        });
        setCurrentRadioMode(response.radioMode || previousRadioMode);
      } catch (error) {
        setCurrentRadioMode(previousRadioMode);
        logger.error('Failed to set voice radio mode:', error);
        if (error instanceof ApiError) {
          showErrorToast({ userMessage: error.userMessage, suggestions: error.suggestions, severity: error.severity, code: error.code });
        }
      }
    }
  };

  const handleOpenVoicePresetSettings = useCallback(() => {
    window.dispatchEvent(new CustomEvent('openSettingsModal', {
      detail: {
        tab: 'frequency_presets',
        frequencyPresetMode: presetMode,
      },
    }));
  }, [presetMode]);

  const handleSaveCurrentFrequencyPreset = useCallback(async (
    preset: PresetFrequency,
    previousPreset?: PresetFrequency | null,
  ) => {
    try {
      const currentPresetsResponse = await api.getFrequencyPresets();
      if (!currentPresetsResponse.success) {
        throw new Error('Failed to load frequency presets');
      }

      const nextPresets = [...currentPresetsResponse.presets];
      if (previousPreset) {
        const existingIndex = nextPresets.findIndex(item =>
          item.mode === previousPreset.mode && item.frequency === previousPreset.frequency,
        );
        if (existingIndex >= 0) {
          nextPresets[existingIndex] = preset;
        } else {
          nextPresets.push(preset);
        }
      } else {
        nextPresets.push(preset);
      }

      const updateResponse = await api.updateFrequencyPresets(nextPresets);
      if (!updateResponse.success) {
        throw new Error('Failed to save frequency preset');
      }

      window.dispatchEvent(new CustomEvent('frequencyPresetsUpdated'));
      addToast({
        title: previousPreset ? t('frequency.editPresetSuccess') : t('frequency.addPresetSuccess'),
        description: preset.description || formatFrequencyLabel(preset.frequency),
        color: 'success',
        timeout: 3000,
      });
      void loadVoicePresets();
    } catch (error) {
      logger.error('Failed to save current voice frequency preset:', error);
      if (error instanceof ApiError) {
        showErrorToast({ userMessage: error.userMessage, suggestions: error.suggestions, severity: error.severity, code: error.code });
        throw error;
      }
      showErrorToast({ userMessage: t('common:freqPresets.saveFailed'), severity: 'error' });
      throw error;
    }
  }, [formatFrequencyLabel, loadVoicePresets, t]);

  const handleDeleteCurrentFrequencyPreset = useCallback(async (preset: PresetFrequency) => {
    try {
      const currentPresetsResponse = await api.getFrequencyPresets();
      if (!currentPresetsResponse.success) {
        throw new Error('Failed to load frequency presets');
      }

      const nextPresets = currentPresetsResponse.presets.filter(item =>
        !(item.mode === preset.mode && item.frequency === preset.frequency),
      );
      if (nextPresets.length === currentPresetsResponse.presets.length || nextPresets.length === 0) {
        throw new Error('Failed to delete frequency preset');
      }

      const updateResponse = await api.updateFrequencyPresets(nextPresets);
      if (!updateResponse.success) {
        throw new Error('Failed to delete frequency preset');
      }

      window.dispatchEvent(new CustomEvent('frequencyPresetsUpdated'));
      addToast({
        title: t('frequency.deletePresetSuccess'),
        description: preset.description || formatFrequencyLabel(preset.frequency),
        color: 'success',
        timeout: 3000,
      });
      void loadVoicePresets();
    } catch (error) {
      logger.error('Failed to delete current voice frequency preset:', error);
      if (error instanceof ApiError) {
        showErrorToast({ userMessage: error.userMessage, suggestions: error.suggestions, severity: error.severity, code: error.code });
        throw error;
      }
      showErrorToast({ userMessage: t('common:freqPresets.deleteFailed'), severity: 'error' });
      throw error;
    }
  }, [formatFrequencyLabel, loadVoicePresets, t]);

  return (
    <Card className={`rounded-2xl relative w-full h-full gap-0 p-0 shadow-none bg-default-soft dark:bg-default/50 border border-border dark:border-separator${compact ? ' text-sm' : ''}`}>
      <Card.Header className={hideTitle ? 'absolute right-1 top-1 z-20 w-auto flex-row items-center p-1' : 'flex-row items-center p-3 pb-1 shrink-0'}>
        <div className={hideTitle ? 'flex items-center' : 'flex w-full items-center justify-between'}>
          {!hideTitle ? <span className="text-sm font-semibold">{t('frequency.title')}</span> : null}
          <SplitSettingsPopover />
        </div>
      </Card.Header>
      <Card.Content className={`min-h-0 p-3 pt-1 overflow-hidden ${compact ? 'gap-1' : 'gap-3'}`}>
        {/* Interactive frequency display */}
        <div className={`shrink-0 text-center ${compact ? 'py-0' : 'py-2'}`}>
          {showSplitFrequencyControls ? (
            /* Split mode: show RX and TX rows */
            <SplitFrequencyLayout>
              {/* RX row */}
              <div className={SPLIT_FREQUENCY_ROW_CLASS}>
                <span className="mr-2 text-xs font-semibold text-success">{t('frequency.rxLabel')}</span>
                <div className="flex flex-none items-center justify-center">
                  {frequencyDigits.map((entry, i) => {
                    if (entry.isSeparator) {
                        return <span key={`rx-sep-${i}`} className={`${compact ? 'text-2xl' : 'text-3xl'} mx-0.5 text-muted/75 select-none`}>.</span>;
                    }
                    return (
                      <FrequencyDigit
                        key={`rx-d-${i}`}
                        digit={entry.char}
                        placeValue={entry.placeValue}
                        disabled={!canWriteFrequency}
                        isLeadingZero={entry.isLeadingZero}
                        digitClassName={compact ? 'text-2xl' : undefined}
                        arrowClassName={compact ? 'h-3 text-[10px]' : undefined}
                        onIncrement={() => changeDigitAtPlace(entry.placeValue, 1)}
                        onDecrement={() => changeDigitAtPlace(entry.placeValue, -1)}
                        onSetDigit={(v) => setDigitAtPlace(entry.placeValue, v)}
                      />
                    );
                  })}
                </div>
                <span className="ml-2 flex-none self-center text-xs font-semibold text-muted/75">{t('frequency.mhz')}</span>
              </div>
              {/* TX row */}
              <div className={SPLIT_FREQUENCY_ROW_CLASS}>
                <span className="mr-2 text-xs font-semibold text-danger">{t('frequency.txLabel')}</span>
                <div className="flex flex-none items-center justify-center">
                  {canEditSplitTxFrequency ? txFrequencyDigits.map((entry, i) => {
                    if (entry.isSeparator) {
                      return <span key={`tx-sep-${i}`} className={`${compact ? 'text-2xl' : 'text-3xl'} mx-0.5 text-muted/75 select-none`}>.</span>;
                    }
                    return (
                      <FrequencyDigit
                        key={`tx-d-${i}`}
                        digit={entry.char}
                        placeValue={entry.placeValue}
                        disabled={!canWriteFrequency || !splitTxFrequencyWritable || !connection.state.isConnected}
                        isLeadingZero={entry.isLeadingZero}
                        digitClassName={compact ? 'text-2xl' : undefined}
                        arrowClassName={compact ? 'h-3 text-[10px]' : undefined}
                        onIncrement={() => changeTxDigitAtPlace(entry.placeValue, 1)}
                        onDecrement={() => changeTxDigitAtPlace(entry.placeValue, -1)}
                        onSetDigit={(v) => setTxDigitAtPlace(entry.placeValue, v)}
                      />
                    );
                  }) : (
                    <span className="font-mono text-2xl font-semibold tracking-wide text-muted/75 select-none">
                      {t('frequency.txPending')}
                    </span>
                  )}
                </div>
                <span className="ml-2 flex-none self-center text-xs font-semibold text-muted/75">{t('frequency.mhz')}</span>
              </div>
            </SplitFrequencyLayout>
          ) : (
            /* Normal mode: single frequency row */
            <div className="flex items-center justify-center font-mono font-bold text-foreground">
              <div className="min-w-0 shrink overflow-hidden flex justify-end" aria-hidden="true">
                <span className="mr-3 translate-y-1.5 text-xs font-semibold text-muted/75 invisible">{t('frequency.mhz')}</span>
              </div>
              <div className="flex flex-none items-center justify-center">
                {frequencyDigits.map((entry, i) => {
                  if (entry.isSeparator) {
                    return <span key={`sep-${i}`} className={`${compact ? 'text-2xl' : 'text-3xl'} mx-0.5 text-muted/75 select-none`}>.</span>;
                  }
                  return (
                    <FrequencyDigit
                      key={`d-${i}`}
                      digit={entry.char}
                      placeValue={entry.placeValue}
                      disabled={!canWriteFrequency}
                      isLeadingZero={entry.isLeadingZero}
                      digitClassName={compact ? 'text-2xl' : undefined}
                      arrowClassName={compact ? 'h-3 text-[10px]' : undefined}
                      onIncrement={() => changeDigitAtPlace(entry.placeValue, 1)}
                      onDecrement={() => changeDigitAtPlace(entry.placeValue, -1)}
                      onSetDigit={(v) => setDigitAtPlace(entry.placeValue, v)}
                    />
                  );
                })}
              </div>
              <span className="ml-3 flex-none self-center translate-y-1.5 text-xs font-semibold text-muted/75">{t('frequency.mhz')}</span>
            </div>
          )}
        </div>

        {/* Radio mode buttons */}
        <div className="shrink-0 flex justify-center">
          <Tooltip delay={0} isDisabled={!modeWriteWarning}>
            <TooltipRegion className="inline-flex">
              <ButtonGroup
                size="sm"
                className={modeWriteWarning ? 'border-2 border-warning rounded-[calc(var(--radius-3xl)_+_2px)]' : undefined}
              >
                {radioModeOptions.map((mode) => {
                  const isSelected = selectedRadioMode === mode;
                  return (
                    <Button
                      key={mode}
                      variant={isSelected ? 'primary' : 'tertiary'}
                      onPress={async () => await handleRadioModeChange(mode)}
                      isDisabled={!canSetFrequency}
                      className="min-w-12"
                    >
                      {mode}
                    </Button>
                  );
                })}
              </ButtonGroup>
            </TooltipRegion>
            <Tooltip.Content placement="top">{modeWarningTooltip}</Tooltip.Content>
          </Tooltip>
        </div>

        {/* Preset frequency list - fills remaining space */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {isLoadingPresets ? (
            <div className="text-center text-muted/75 py-4 text-sm">{t('frequency.noPresets')}</div>
          ) : (
            <ListBox
              aria-label={t('frequency.presets')}
              selectionMode="single"
              selectedKeys={new Set([currentPresetSelection.key])}
              onSelectionChange={(keys) => {
                if (!canWriteFrequency) return;
                if (keys === 'all') return;
                const key = Array.from(keys)[0] as string;
                if (key === CURRENT_CUSTOM_FREQUENCY_KEY) return;
                if (key) handlePresetSelect(key);
              }}
              className={`p-0${!canWriteFrequency ? ' opacity-50 pointer-events-none' : ''}`}
            >
              {listboxSections.map(([band, bandPresets], sectionIndex) => (
                <React.Fragment key={`voice-frequency-section-${sectionIndex}-${band}`}>
                  {sectionIndex > 0 ? <Separator /> : null}
                  <ListBox.Section>
                    <Header>{band}</Header>
                    {bandPresets.map((preset) => (
                      <ListBox.Item
                        key={preset.key}
                        id={preset.key}
                        textValue={preset.label}
                        className="text-sm"
                      >
                        <Label>{preset.label}</Label>
                        <span className="ms-auto text-xs text-muted/75 text-right">
                          {[preset.radioMode, preset.radioMode === 'FM' ? formatRepeaterDuplex(preset) : '', preset.radioMode === 'FM' ? formatToneSquelch(preset as PresetFrequency, t, { showNone: false }) : ''].filter(Boolean).join(' ')}
                        </span>
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox.Section>
                </React.Fragment>
              ))}
            </ListBox>
          )}
        </div>

        {/* Voice frequency actions */}
        {canManageFrequencyPresets && !compact && (
          <div className="shrink-0">
            {/* The card is default-soft, the same grey as v3's secondary/tertiary buttons: tint them like v2's flat buttons. */}
            <div className="grid gap-2 grid-cols-2">
              <Button
                size="sm"
                variant="secondary"
                onPress={() => setIsAddPresetModalOpen(true)}
                className="w-full h-auto min-h-8 whitespace-normal leading-tight [--button-bg:var(--accent-soft)] [--button-bg-hover:var(--accent-soft-hover)] [--button-bg-pressed:var(--accent-soft-hover)]"
              >
                {currentPresetForEdit ? t('frequency.editCurrentPreset') : t('frequency.addCurrentPreset')}
              </Button>
              <Button
                size="sm"
                variant="tertiary"
                onPress={handleOpenVoicePresetSettings}
                className="w-full h-auto min-h-8 whitespace-normal leading-tight [--button-bg:color-mix(in_oklab,var(--default-foreground)_8%,transparent)] [--button-bg-hover:color-mix(in_oklab,var(--default-foreground)_12%,transparent)] [--button-bg-pressed:color-mix(in_oklab,var(--default-foreground)_12%,transparent)]"
              >
                {t('frequency.managePresets')}
              </Button>
            </div>
          </div>
        )}
      </Card.Content>

      <FrequencyPresetAddModal
        isOpen={isAddPresetModalOpen}
        presets={presets}
        initialMode={presetMode}
        initialRadioMode={currentRadioMode}
        voiceRadioModeOptions={radioModeOptions}
        initialFrequencyHz={currentFrequency}
        editingPreset={currentPresetForEdit}
        onClose={() => setIsAddPresetModalOpen(false)}
        onAdd={handleSaveCurrentFrequencyPreset}
        onDelete={handleDeleteCurrentFrequencyPreset}
      />
    </Card>
  );
};
