import { z } from 'zod';
import { SpectrumPresetDefinitionSchema, SpectrumRenderConfigSchema } from './spectrum-config.schema.js';

export const SpectrumKindSchema = z.enum(['audio', 'radio-sdr', 'openwebrx-sdr']);
export type SpectrumKind = z.infer<typeof SpectrumKindSchema>;

export const SpectrumDisplayModeSchema = z.enum(['center', 'fixed', 'scroll-center', 'scroll-fixed', 'unknown']);
export type SpectrumDisplayMode = z.infer<typeof SpectrumDisplayModeSchema>;

export const SpectrumSessionSourceModeSchema = z.enum([
  'baseband',
  'center',
  'fixed',
  'scroll-center',
  'scroll-fixed',
  'full',
  'detail',
  'unknown',
]);
export type SpectrumSessionSourceMode = z.infer<typeof SpectrumSessionSourceModeSchema>;

export const SpectrumSessionFrequencyRangeModeSchema = z.enum([
  'baseband',
  'absolute-center',
  'absolute-fixed',
  'absolute-windowed',
]);
export type SpectrumSessionFrequencyRangeMode = z.infer<typeof SpectrumSessionFrequencyRangeModeSchema>;

export const SpectrumSessionViewModeSchema = z.enum(['wide', 'radio-center']);
export type SpectrumSessionViewMode = z.infer<typeof SpectrumSessionViewModeSchema>;

export const SpectrumFrequencyRangeSchema = z.object({
  min: z.number(),
  max: z.number(),
});
export const SpectrumViewportSchema = z.object({
  min: z.number().finite(),
  max: z.number().finite(),
  displayBinCount: z.number().int().positive().max(16384),
}).refine((range) => range.max > range.min, {
  message: 'Spectrum viewport maximum must be greater than minimum',
  path: ['max'],
});
export type SpectrumViewport = z.infer<typeof SpectrumViewportSchema>;

export const SpectrumSessionViewportInteractionSchema = z.object({
  enabled: z.boolean(),
  canZoom: z.boolean(),
  canPan: z.boolean(),
  canTuneAtEdge: z.boolean(),
  bounds: SpectrumFrequencyRangeSchema.nullable(),
});
export type SpectrumSessionViewportInteraction = z.infer<typeof SpectrumSessionViewportInteractionSchema>;

export const SpectrumBinaryFormatSchema = z.object({
  type: z.literal('int16'),
  length: z.number().int().positive(),
  scale: z.number().optional(),
  offset: z.number().optional(),
});

export const SpectrumBinaryDataSchema = z.object({
  data: z.string(),
  format: SpectrumBinaryFormatSchema,
});

export const SpectrumLevelDomainSchema = z.enum(['dbfs', 'calibrated-db', 'raw']);
export type SpectrumLevelDomain = z.infer<typeof SpectrumLevelDomainSchema>;

export const SpectrumLevelUnitSchema = z.enum(['dBFS', 'dB', 'Level']);
export type SpectrumLevelUnit = z.infer<typeof SpectrumLevelUnitSchema>;

export const SpectrumLevelReferenceSchema = z.enum(['full-scale', 'device', 'none']);
export type SpectrumLevelReference = z.infer<typeof SpectrumLevelReferenceSchema>;

export const SpectrumLevelDescriptorSchema = z.object({
  domain: SpectrumLevelDomainSchema,
  unit: SpectrumLevelUnitSchema,
  reference: SpectrumLevelReferenceSchema,
  calibrated: z.boolean(),
  min: z.number().finite(),
  max: z.number().finite(),
}).refine((level) => level.max > level.min, {
  message: 'Spectrum level maximum must be greater than minimum',
  path: ['max'],
});
export type SpectrumLevelDescriptor = z.infer<typeof SpectrumLevelDescriptorSchema>;

/** A lower-resolution, wider-range representation derived from the same FFT. */
export const SpectrumFrameSupplementSchema = z.object({
  frequencyRange: SpectrumFrequencyRangeSchema,
  binaryData: SpectrumBinaryDataSchema,
  meta: z.object({
    sourceBinCount: z.number().int().positive(),
    displayBinCount: z.number().int().positive(),
    centerFrequency: z.number().optional(),
    spanHz: z.number().optional(),
    level: SpectrumLevelDescriptorSchema.optional(),
  }),
});
export type SpectrumFrameSupplement = z.infer<typeof SpectrumFrameSupplementSchema>;

export const SpectrumFrameMetaSchema = z.object({
  sourceBinCount: z.number().int().positive(),
  displayBinCount: z.number().int().positive(),
  /** Original source range before a per-client server-side projection. */
  nativeFrequencyRange: SpectrumFrequencyRangeSchema.optional(),
  centerFrequency: z.number().optional(),
  spanHz: z.number().optional(),
  profileId: z.string().nullable().optional(),
  radioModel: z.string().optional(),
  level: SpectrumLevelDescriptorSchema.optional(),
  spectrumConfigRevision: z.number().int().nonnegative().optional(),
});

export const SpectrumFrameSchema = z.object({
  timestamp: z.number(),
  kind: SpectrumKindSchema,
  frequencyRange: SpectrumFrequencyRangeSchema,
  binaryData: SpectrumBinaryDataSchema,
  meta: SpectrumFrameMetaSchema,
  supplement: SpectrumFrameSupplementSchema.optional(),
});

export const SpectrumSourceAvailabilitySchema = z.object({
  kind: SpectrumKindSchema,
  manualSelection: z.boolean().optional(),
  supported: z.boolean(),
  available: z.boolean(),
  defaultSelected: z.boolean(),
  reason: z.string().optional(),
  sourceBinCount: z.number().int().positive().nullable().optional(),
  displayBinCount: z.number().int().positive(),
  supportsWaterfall: z.boolean(),
  frequencyRangeMode: z.enum(['absolute', 'baseband']),
});

export const SpectrumCapabilitiesSchema = z.object({
  profileId: z.string().nullable(),
  defaultKind: SpectrumKindSchema,
  sources: z.array(SpectrumSourceAvailabilitySchema),
  renderConfig: SpectrumRenderConfigSchema,
  presets: z.array(SpectrumPresetDefinitionSchema),
});

export const SpectrumSessionControlIdSchema = z.enum([
  'scope-span',
  'zoom-step',
  'digital-window-toggle',
  'openwebrx-detail-toggle',
  'viewport-zoom',
]);
export type SpectrumSessionControlId = z.infer<typeof SpectrumSessionControlIdSchema>;

export const SpectrumSessionControlActionSchema = z.enum(['in', 'out', 'toggle', 'select']);
export type SpectrumSessionControlAction = z.infer<typeof SpectrumSessionControlActionSchema>;

export const SpectrumSessionControlKindSchema = z.enum(['server', 'local']);
export type SpectrumSessionControlKind = z.infer<typeof SpectrumSessionControlKindSchema>;

export const SpectrumSessionControlSchema = z.object({
  id: SpectrumSessionControlIdSchema,
  action: SpectrumSessionControlActionSchema,
  kind: SpectrumSessionControlKindSchema,
  visible: z.boolean(),
  enabled: z.boolean(),
  active: z.boolean(),
  pending: z.boolean(),
});
export type SpectrumSessionControl = z.infer<typeof SpectrumSessionControlSchema>;

export const SpectrumSessionVoiceStateSchema = z.object({
  radioMode: z.string().nullable(),
  bandwidthLabel: z.string().nullable(),
  occupiedBandwidthHz: z.number().nullable(),
  offsetModel: z.enum(['upper', 'lower', 'symmetric']).nullable(),
});
export type SpectrumSessionVoiceState = z.infer<typeof SpectrumSessionVoiceStateSchema>;

export const SpectrumSessionPresetMarkerSchema = z.object({
  id: z.string(),
  frequency: z.number(),
  label: z.string(),
  description: z.string().nullable(),
  clickable: z.boolean(),
});
export type SpectrumSessionPresetMarker = z.infer<typeof SpectrumSessionPresetMarkerSchema>;

export const SpectrumSessionFrequencyOverlaySchema = z.object({
  id: z.string(),
  label: z.string(),
  lineFrequency: z.number().finite(),
  rangeStartFrequency: z.number().finite(),
  rangeEndFrequency: z.number().finite(),
  variant: z.enum(['tx', 'rx', 'window']),
  draggable: z.boolean(),
  frequencyTarget: z.enum(['radio-frequency', 'operator-tx', 'split-frequency']).nullable(),
}).refine((overlay) => overlay.rangeEndFrequency >= overlay.rangeStartFrequency, {
  message: 'Spectrum frequency overlay range is invalid',
  path: ['rangeEndFrequency'],
});
export type SpectrumSessionFrequencyOverlay = z.infer<typeof SpectrumSessionFrequencyOverlaySchema>;

export const SpectrumSessionInteractionStateSchema = z.object({
  viewMode: SpectrumSessionViewModeSchema.default('radio-center'),
  viewport: SpectrumSessionViewportInteractionSchema.default({
    enabled: false,
    canZoom: false,
    canPan: false,
    canTuneAtEdge: false,
    bounds: null,
  }),
  showTxMarkers: z.boolean(),
  showRxMarkers: z.boolean(),
  canDragTx: z.boolean(),
  canRightClickSetFrequency: z.boolean(),
  canDoubleClickSetFrequency: z.boolean(),
  canDragFrequency: z.boolean(),
  frequencyGestureTarget: z.enum(['operator-tx', 'radio-frequency']).nullable(),
  frequencyStepHz: z.number().int().positive().nullable(),
  presetMarkers: z.array(SpectrumSessionPresetMarkerSchema),
  frequencyOverlays: z.array(SpectrumSessionFrequencyOverlaySchema),
  canDragVoiceOverlay: z.boolean(),
  showVoiceOverlay: z.boolean(),
  canLocalViewportZoom: z.boolean(),
  canLocalViewportPan: z.boolean(),
  supportsManualRange: z.boolean(),
  supportsAutoRange: z.boolean(),
  defaultRangeMode: z.enum(['auto', 'manual']).nullable(),
});
export type SpectrumSessionInteractionState = z.infer<typeof SpectrumSessionInteractionStateSchema>;

export const SpectrumSessionStateSchema = z.object({
  scope: z.object({
    spans: z.array(z.number().int().positive()),
  }).optional(),
  kind: SpectrumKindSchema.nullable(),
  sourceMode: SpectrumSessionSourceModeSchema,
  frequencyRangeMode: SpectrumSessionFrequencyRangeModeSchema,
  displayRange: SpectrumFrequencyRangeSchema.nullable(),
  centerFrequency: z.number().nullable(),
  currentRadioFrequency: z.number().nullable(),
  standardFrequencyHz: z.number().nullable(),
  edgeLowHz: z.number().nullable(),
  edgeHighHz: z.number().nullable(),
  spanHz: z.number().nullable(),
  voice: SpectrumSessionVoiceStateSchema,
  interaction: SpectrumSessionInteractionStateSchema,
  controls: z.array(SpectrumSessionControlSchema),
});
export type SpectrumSessionState = z.infer<typeof SpectrumSessionStateSchema>;

export type SpectrumFrequencyRange = z.infer<typeof SpectrumFrequencyRangeSchema>;
export type SpectrumBinaryFormat = z.infer<typeof SpectrumBinaryFormatSchema>;
export type SpectrumBinaryData = z.infer<typeof SpectrumBinaryDataSchema>;
export type SpectrumFrameMeta = z.infer<typeof SpectrumFrameMetaSchema>;
export type SpectrumFrame = z.infer<typeof SpectrumFrameSchema>;
export type SpectrumSourceAvailability = z.infer<typeof SpectrumSourceAvailabilitySchema>;
export type SpectrumCapabilities = z.infer<typeof SpectrumCapabilitiesSchema>;
