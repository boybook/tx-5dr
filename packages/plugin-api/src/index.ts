/**
 * Stable public development surface for TX-5DR plugins.
 *
 * Plugin authors should import from this package instead of reaching into
 * internal monorepo packages. The package intentionally combines:
 * - plugin-specific contracts such as {@link PluginDefinition};
 * - runtime helper interfaces such as {@link PluginContext};
 * - a curated subset of shared radio/message types re-exported from
 *   `@tx5dr/contracts`.
 *
 * Typical usage:
 *
 * ```ts
 * import type { PluginDefinition, PluginContext } from '@tx5dr/plugin-api';
 * ```
 *
 * ```js
 * /** @type {import('@tx5dr/plugin-api').PluginDefinition} *\/
 * export default { ... };
 * ```
 */

/** Core plugin definition and lifecycle interfaces. */
export { definePlugin } from './definition.js';
export {
  assertPluginApiCompatible,
  comparePluginApiVersions,
  getPluginApiCompatibility,
  isPluginApiCompatible,
  PluginApiCompatibilityError,
  PLUGIN_API_LEGACY_MAJOR_WINDOW,
} from './compatibility.js';
export type { PluginApiCompatibility } from './compatibility.js';
export {
  PLUGIN_COMMAND_CAPABILITY_PERMISSIONS,
  PLUGIN_CONTEXT_CAPABILITY_KEYS,
  getPluginContextCapabilityKeys,
} from './capabilities.js';
export type {
  PluginContextCapabilityKey,
  PluginContextCapabilityPermission,
} from './capabilities.js';
export type { PluginDefinition, AnyPluginDefinition } from './definition.js';
export type { MessageHighlightRule, MessageHighlightMatch, MessageHighlightStyle, MessageHighlightEffect, ResolvedMessageHighlightRule } from '@tx5dr/contracts';
export { matchesMessageHighlight } from './message-highlight.js';
export type { MessageHighlightFacts } from './message-highlight.js';
export type {
  SimulationMode,
  SimulationPeerIdentity,
  SimulationScenarioChoice,
  SimulationScenarioRule,
  SimulationScenarioTimeoutRule,
  SimulationScenarioState,
  SimulationAddressedRestartPolicy,
  SimulationScenarioDescriptor,
} from './simulation.js';
export type {
  PluginContext,
  PluginContextBase,
  PluginCleanupContext,
  PluginContextFor,
  RuntimePluginContext,
  StrategyPluginContext,
  PluginEligibilityContext,
} from './context.js';
export type { PluginAfterStartupTask, PluginLifecyclePort } from './context.js';
export type {
  HostDependencies,
  HamlibHostDependency,
  HamlibRotator,
  HamlibRotatorConstructor,
  HamlibSupportedRotatorInfo,
  HamlibRotatorConnectionInfo,
  HamlibRotatorPosition,
  HamlibRotatorStatus,
  HamlibRotatorDirection,
  HamlibRotatorResetType,
  HamlibConfigFieldDescriptor,
  HamlibPortCaps,
  HamlibRotatorCaps,
} from './host-dependencies.js';
export type {
  PluginHooks,
  AutoCallProposal,
  AutoCallExecutionRequest,
  AutoCallExecutionPlan,
  SlotActivityEvent,
  FrequencyChangeState,
  ScoredCandidate,
  StrategyDecision,
  StrategyDecisionMeta,
  LastMessageInfo,
  QSOFailureInfo,
} from './hooks.js';
export type {
  StrategyRuntime,
  StrategyRuntimeContext,
  StrategyRuntimeSnapshot,
  StrategyMessagePresentationTone,
  StrategyMessagePresentationBadge,
  StrategyMessagePresentationClass,
  StrategyMessagePresentationProjection,
  StrategyMessagePresentationNoveltyRule,
  StrategyMessagePresentationTagRule,
  StrategyTransmitGate,
  StrategyStateOption,
  StrategyActionDescriptor,
  StrategyActionInput,
  StrategyActionTone,
  StrategyActionPresentation,
  StrategyAttention,
  StrategyCompletionProjection,
  StrategyActionTarget,
  StrategyActionInvocation,
  StrategyActionResult,
  StrategyLogbookSessionEffect,
  StrategyStreamSnapshot,
  StrategyStreamStateUpdate,
  StrategyTransmission,
  StreamPhysicalReceipt,
  StrategyRuntimeSlot,
  StrategyRuntimeSlotContentUpdate,
  StrategyRuntimeCheckpoint,
  StrategyOperatorTransmitCyclesChanged,
  StrategyDecisionMetaV2,
  StrategyDecisionResult,
  StrategyDecisionSource,
  StrategyQSOCompletionEffect,
  StrategyQSOCompletionSettlement,
  AssistedQueueDisplayState,
  AssistedQueuePauseReason,
  AssistedQueueTone,
  AssistedQueueIcon,
  AssistedQueueRow,
  AssistedQueueSnapshot,
  QueuedStrategyObservationMeta,
  QueuedStrategyTargetRequest,
  QueuedStrategyMutationResult,
  QueuedStrategyRuntime,
} from './runtime.js';
export { isQueuedStrategyRuntime } from './runtime.js';
export type {
  HostSettingsControl,
  HostSettingsNamespace,
  HostFrequencyPresetsSettingsNamespace,
  HostFT8Settings,
  HostFT8SettingsPatch,
  HostFrequencyPresetsSettings,
  HostStationInfoPatch,
  HostPSKReporterSettingsPatch,
} from './settings.js';

/** Host-provided helper interfaces available through {@link PluginContext}. */
export type {
  KVStore,
  DigitalMessagePreflight,
  DigitalMessagePreflightRequest,
  DigitalMessagePreflightResult,
  PluginLogger,
  PluginTimers,
  OtherOperatorSnapshot,
  OperatorSnapshot,
  OperatorCommandPort,
  PluginOperatorCommand,
  PluginOperatorCommandResult,
  RadioView,
  RadioOperatingMode,
  RadioCapabilitiesView,
  RadioCommandPort,
  PluginRadioCommand,
  RadioTunerCommandPort,
  PluginRadioTunerCommand,
  RadioPowerView,
  RadioPowerCommandPort,
  PluginRadioPowerCommand,
  RadioPowerSetOptions,
  LogbookAccess,
  LogbookReadAccess,
  LogbookCommandPort,
  CallsignLogbookAccess,
  CallsignLogbookReadAccess,
  CallsignLogbookCommandPort,
  PluginLogbookSessionDescriptor,
  PluginLogbookSessionAccess,
  PluginLogbookSessions,
  QSOQueryFilter,
  BandAccess,
  IdleTransmitFrequencyOptions,
  AutoTargetEligibilityReason,
  AutoTargetEligibilityDecision,
  UIBridge,
  PanelMeta,
  PluginUIHandler,
  PluginUIHandlerRegistration,
  PluginUIRequestContext,
  PluginUIRequestUser,
  PluginUIBoundResource,
  PluginUIInstanceTarget,
  PluginUIPageSessionInfo,
  PluginUIPageContext,
  PluginFileStore,
  PluginNetworkControl,
  PluginEventBus,
  ReadonlyKVStore,
  PluginEventBusMessage,
  PluginUdpControl,
  PluginUdpSocket,
  PluginUdpSocketOptions,
  PluginUdpBindOptions,
  PluginUdpRemoteInfo,
} from './helpers.js';

export type {
  LogbookBatchMutation,
  LogbookBatchOptions,
  LogbookBatchOutcome,
  LogbookBatchResult,
  LogbookQsoSnapshot,
} from '@tx5dr/core';

/** Atomic contest-QSO contract and its durable private-field codec. */
export {
  CONTEST_QSO_ENVELOPE_MAX_BYTES,
  ContestQsoEnvelopeSchema,
  parseContestQsoEnvelope,
  serializeContestQsoEnvelope,
} from '@tx5dr/contracts';


/** Callsign and DXCC helpers available to plugins. */
export {
  getCallsignInfo,
  listDXCCEntities,
  resolveDXCCEntity,
} from '@tx5dr/core';
export type {
  CallsignInfo,
  DXCCEntity,
  DXCCResolutionResult,
} from '@tx5dr/core';

/** Common radio/message/settings types re-exported for plugin author convenience. */
export type {
  FT8Message,
  FT8MessageBase,
  FT8MessageCQ,
  FT8MessageCall,
  FT8MessageSignalReport,
  FT8MessageRogerReport,
  FT8MessageRRR,
  FT8MessageSeventyThree,
  FT8MessageFoxRR73,
  FT8MessageCustom,
  FT8MessageUnknown,
  ParsedFT8Message,
  LogbookAnalysis,
  SlotInfo,
  SlotPack,
  FrequencyState,
  QSORecord,
  ContestQsoEnvelope,
  FrameMessage,
  ModeDescriptor,
  OperatorSlots,
  DxccStatus,
  TargetSelectionPriorityMode,
  PluginType,
  PluginInstanceScope,
  PluginPermission,
  PluginSettingType,
  PluginSettingDescriptor,
  PluginSettingScope,
  PluginQuickAction,
  PluginQuickSetting,
  PluginCapability,
  PluginPanelDescriptor,
  PluginPanelComponent,
  PluginPanelWidth,
  PluginPanelOpenMode,
  PluginPanelUISize,
  PluginUIPanelContributionGroup,
  PluginUIPanelContributionTarget,
  PluginObjectArrayField,
  PluginKeyedStringArrayKey,
  PluginSettingCondition,
  PluginSettingConditionalDescription,
  PluginSettingOption,
  PluginStorageScope,
  PluginStorageConfig,
  PluginManifest,
  PluginStatus,
  PluginUIPageDescriptor,
  PluginUIConfig,
  CapabilityList,
  CapabilityState,
  CapabilityDescriptor,
  CapabilityTarget,
  CapabilityValue,
  WriteCapabilityPayload,
  RadioPowerRequest,
  RadioPowerResponse,
  RadioPowerState,
  RadioPowerStateEvent,
  RadioPowerSupportInfo,
  RadioPowerTarget,
  DecodeWindowSettings,
  RealtimeSettings,
  RealtimeSettingsResponseData,
  PresetFrequency,
  StationInfo,
  PSKReporterConfig,
  NtpServerListSettings,
  UpdateNtpServerListRequest,
} from '@tx5dr/contracts';

/** Logbook sync provider interfaces. */
export type {
  LogbookSyncProvider,
  LogbookSyncRegistrar,
  SyncAction,
  SyncFailure,
  SyncFailureInput,
  SyncFailureOperation,
  SyncFailureSource,
  SyncTestResult,
  SyncUploadProgress,
  SyncUploadOptions,
  SyncUploadPreflightOptions,
  SyncUploadResult,
  SyncPreflightIssue,
  SyncUploadPreflightResult,
  SyncDownloadProgress,
  SyncDownloadResult,
  SyncDownloadOptions,
} from './sync.js';

export {
  createSyncFailure,
  errorToSyncFailure,
  failureMessage,
  sanitizeSyncFailureText,
} from './sync.js';

export { SyncStatusSchema, SyncStatusProjectionSchema, SyncStatusesResponseSchema, SyncActionSchema, SyncPageParamsSchema } from '@tx5dr/contracts';
export type { SyncStatus, SyncStatusProjection, SyncStatusesResponse } from '@tx5dr/contracts';

/** Stable runtime enum values commonly referenced by plugin implementations. */
export { FT8MessageType } from './ft8-message-type.js';

/** Utility functions for plugin authors. */
export { normalizeCallsign } from './utils/callsign.js';

/** ADIF (Amateur Data Interchange Format) utilities. */
export {
  parseADIFContent,
  parseADIFRecord,
  parseADIFFields,
  convertQSOToADIF,
  generateADIFFile,
  formatADIFDate,
  formatADIFTime,
  parseADIFDateTime,
} from './utils/adif.js';

/** Plugin page scope path utilities. */
export {
  getPluginPageFileScopePath,
  getPluginPageScopePath,
  getPluginPageScopeSegments,
  getPluginPageStorePath,
} from './utils/page-scope.js';
export type { PluginPageBoundResource } from './utils/page-scope.js';

/** Composable FT8/FT4 contest rules, assembler and framework-neutral test kit. */
export * from './toolkit/contest/index.js';

/** Reusable standard FT8/FT4 QSO runtime for external strategy plugins. */
export * from './ft8/index.js';

/** QSO text field utilities. */
export {
  buildSignalReportComment,
  parseQsoTextFields,
  parseLegacyComment,
  parseMessageHistoryText,
  resolveQsoComment,
  buildCommentFromMessageHistory,
  normalizeMessageHistory,
  sanitizeAdifFieldValue,
} from './utils/qso-text-fields.js';

/** Shared iframe theme source used by the Host and local previews. */
export { getPluginThemeCss, getPluginThemeTokens } from './ui/theme.js';
