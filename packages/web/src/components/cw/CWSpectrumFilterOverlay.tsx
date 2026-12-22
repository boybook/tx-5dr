import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { CW_RX_CHANNEL_WIDTH_HZ, cwTargetMaxHz, type CWDecoderConfig } from '@tx5dr/contracts';
import { SpectrumDisplay } from '../radio/spectrum/SpectrumDisplay';
import type { FrequencyBandOverlayChange } from '../radio/spectrum/WebGLWaterfall';
import { useCWDecoderTuning } from '../../hooks/useCWDecoder';
import { useCan } from '../../store/authStore';
import {
  CW_DECODER_FILTER_MAX_WIDTH_HZ,
  CW_DECODER_FILTER_MIN_WIDTH_HZ,
  CW_DECODER_FILTER_WIDTH_TUNING_STEP_HZ,
  CW_DECODER_TARGET_MIN_HZ,
  CW_DECODER_TARGET_TUNING_STEP_HZ,
  clampCWDecoderFilterWidth,
  clampCWDecoderTargetFreq,
} from '../../utils/cwDecoderTuning';

interface CWSpectrumFilterOverlayProps {
  height: number;
  showMarkers?: boolean;
}

const CW_FILTER_OVERLAY_ID = 'cw-decoder-filter';
const RUNTIME_TUNING_THROTTLE_MS = 120;

type TuningPatch = {
  targetFreqHz: number;
  filterWidthHz: number;
};

function normalizeChange(change: FrequencyBandOverlayChange, sideband?: CWDecoderConfig['rxSideband']): TuningPatch {
  return {
    targetFreqHz: clampCWDecoderTargetFreq(change.centerFrequency, sideband),
    filterWidthHz: clampCWDecoderFilterWidth(change.widthHz),
  };
}

export const CWSpectrumFilterOverlay: React.FC<CWSpectrumFilterOverlayProps> = ({
  height,
  showMarkers = true,
}) => {
  const { t } = useTranslation('radio');
  const {
    rxSideband, targetFreqHz: configuredTarget, filterWidthHz: configuredWidth,
    decoderVisible, tuneRuntime, updateConfig, channelCount, channels, channelMode, channelFrequenciesHz,
  } = useCWDecoderTuning();
  const canUpdate = useCan('update', 'CWDecoderConfig');
  const canConfigureDecoder = canUpdate && channelCount === 1;
  const canDragFixed = canUpdate && channelCount > 1 && channelMode === 'fixed';
  const fixedFrequencies = useMemo(() => Array.from(
    { length: Math.max(channelCount, channelFrequenciesHz?.length ?? 0) },
    (_, index) => channelFrequenciesHz?.[index] ?? Math.round((index + 0.5) * CW_RX_CHANNEL_WIDTH_HZ),
  ), [channelCount, channelFrequenciesHz]);
  const pendingRuntimePatchRef = useRef<TuningPatch | null>(null);
  const runtimeTuningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const targetFreqHz = clampCWDecoderTargetFreq(configuredTarget ?? 800, rxSideband);
  const filterWidthHz = clampCWDecoderFilterWidth(typeof configuredWidth === 'number' ? configuredWidth : 800);

  useEffect(() => () => {
    if (runtimeTuningTimerRef.current) {
      clearTimeout(runtimeTuningTimerRef.current);
      runtimeTuningTimerRef.current = null;
    }
    pendingRuntimePatchRef.current = null;
  }, [channelCount, rxSideband, decoderVisible, canConfigureDecoder]);

  const flushRuntimeTuning = useCallback(() => {
    if (runtimeTuningTimerRef.current) {
      clearTimeout(runtimeTuningTimerRef.current);
      runtimeTuningTimerRef.current = null;
    }
    const patch = pendingRuntimePatchRef.current;
    pendingRuntimePatchRef.current = null;
    if (patch) {
      void tuneRuntime(patch);
    }
  }, [tuneRuntime]);

  const scheduleRuntimeTuning = useCallback((patch: TuningPatch) => {
    if (!canConfigureDecoder) return;
    pendingRuntimePatchRef.current = patch;
    if (runtimeTuningTimerRef.current) return;
    runtimeTuningTimerRef.current = setTimeout(flushRuntimeTuning, RUNTIME_TUNING_THROTTLE_MS);
  }, [canConfigureDecoder, flushRuntimeTuning]);

  const handlePreview = useCallback((_id: string, change: FrequencyBandOverlayChange) => {
    scheduleRuntimeTuning(normalizeChange(change, rxSideband));
  }, [scheduleRuntimeTuning, rxSideband]);

  const handleCommit = useCallback((id: string, change: FrequencyBandOverlayChange) => {
    if (canDragFixed) {
      const index = fixedFrequencies.findIndex((_, i) => id === `${CW_FILTER_OVERLAY_ID}-${i + 1}`);
      if (index < 0 || index >= channelCount || !Number.isFinite(change.centerFrequency)) return;
      const frequency = Math.max(CW_DECODER_TARGET_MIN_HZ,
        Math.min(cwTargetMaxHz(rxSideband), Math.round(change.centerFrequency)));
      if (frequency === fixedFrequencies[index]) return;
      const next = [...fixedFrequencies];
      next[index] = frequency;
      void updateConfig({ channelFrequenciesHz: next });
      return;
    }
    if (!canConfigureDecoder || id !== CW_FILTER_OVERLAY_ID) return;
    const patch = normalizeChange(change, rxSideband);
    pendingRuntimePatchRef.current = patch;
    flushRuntimeTuning();
    void updateConfig(patch);
  }, [canConfigureDecoder, canDragFixed, channelCount, fixedFrequencies, flushRuntimeTuning, updateConfig, rxSideband]);

  const frequencyBandOverlays = useMemo(() => {
    if (!decoderVisible) return [];
    if (channelCount > 1) {
      const width = Math.min(filterWidthHz, CW_RX_CHANNEL_WIDTH_HZ);
      const visibleChannels = channelMode === 'fixed'
        ? fixedFrequencies.slice(0, channelCount).map((hz, index) => ({ channelId: index + 1, targetFreqHz: hz }))
        : channels ?? [];
      return visibleChannels.flatMap(({ channelId, targetFreqHz: center }) => {
        if (center == null || channelId > channelCount) return [];
        return [{
          id: `${CW_FILTER_OVERLAY_ID}-${channelId}`,
          label: `CW ${channelId}`,
          compactLabel: true,
          centerFrequency: center,
          rangeStartFrequency: center - width / 2,
          rangeEndFrequency: center + width / 2,
          draggable: canDragFixed,
          resizable: false,
          minCenterFrequency: CW_DECODER_TARGET_MIN_HZ,
          maxCenterFrequency: cwTargetMaxHz(rxSideband),
          centerStepHz: 1,
          description: t('cw.decoder.filterOverlayDescription', '{{target}} Hz · {{width}} Hz audio filter', {
            target: Math.round(center),
            width,
          }),
        }];
      });
    }
    const start = targetFreqHz - filterWidthHz / 2;
    const end = targetFreqHz + filterWidthHz / 2;
    return [{
      id: CW_FILTER_OVERLAY_ID,
      label: t('cw.decoder.filterOverlayLabel', 'CW filter'),
      centerFrequency: targetFreqHz,
      rangeStartFrequency: start,
      rangeEndFrequency: end,
      draggable: canConfigureDecoder,
      resizable: canConfigureDecoder,
      minCenterFrequency: CW_DECODER_TARGET_MIN_HZ,
      maxCenterFrequency: cwTargetMaxHz(rxSideband),
      minWidthHz: CW_DECODER_FILTER_MIN_WIDTH_HZ,
      maxWidthHz: CW_DECODER_FILTER_MAX_WIDTH_HZ,
      centerStepHz: CW_DECODER_TARGET_TUNING_STEP_HZ,
      widthStepHz: CW_DECODER_FILTER_WIDTH_TUNING_STEP_HZ,
      description: t('cw.decoder.filterOverlayDescription', '{{target}} Hz · {{width}} Hz audio filter', {
        target: targetFreqHz,
        width: filterWidthHz,
      }),
    }];
  }, [canConfigureDecoder, canDragFixed, decoderVisible, filterWidthHz, t, targetFreqHz, rxSideband,
    channelCount, channelMode, channels, fixedFrequencies]);

  return (
    <SpectrumDisplay
      height={height}
      showMarkers={showMarkers}
      frequencyBandOverlays={frequencyBandOverlays}
      onFrequencyBandOverlayPreviewChange={canConfigureDecoder ? handlePreview : undefined}
      onFrequencyBandOverlayCommit={canConfigureDecoder || canDragFixed ? handleCommit : undefined}
    />
  );
};
