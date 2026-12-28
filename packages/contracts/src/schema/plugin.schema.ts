import { z } from 'zod';
import { FT8MessageTypeSchema } from './ft8.schema.js';

// ===== 核心枚举 =====

/**
 * High-level plugin category.
 *
 * - `strategy`: owns the operator's automation runtime and is mutually
 *   exclusive per operator.
 * - `utility`: composes with other utility plugins to filter, score, monitor or
 *   augment UI.
 */
export const PluginTypeSchema = z.enum(['strategy', 'utility']);

/**
 * High-level plugin category used by manifests and runtime status objects.
 */
export type PluginType = z.infer<typeof PluginTypeSchema>;

export const StrategyFeaturesSchema = z.object({
  targetQueue: z.literal(1).optional(),
  parallelTargetQueue: z.literal(1).optional(),
  queueActivation: z.enum(['immediate', 'operator-toggle']).optional(),
  manualInitiation: z.literal(1).optional(),
  maxConcurrentStreams: z.number().int().min(1).max(5).optional(),
  maxSimultaneousSignals: z.number().int().min(1).max(5).optional(),
}).optional();
export type StrategyFeatures = z.infer<typeof StrategyFeaturesSchema>;

/**
 * Runtime instance scope for a plugin.
 *
 * - `operator`: the host creates one instance per operator.
 * - `global`: the host creates a single shared instance for the whole station.
 */
export const PluginInstanceScopeSchema = z.enum(['operator', 'global']);

/**
 * Runtime instance scope for a plugin.
 */
export type PluginInstanceScope = z.infer<typeof PluginInstanceScopeSchema>;

/**
 * Explicit permission declarations requested by a plugin.
 *
 * Permissions let the host gate sensitive capabilities behind manifest-level
 * intent. Plugins should request the smallest possible set.
 */
export const PluginPermissionSchema = z.enum([
  'network',
  'plugin:event-bus',
  'host:hamlib',
  'operator:transmit-control',
  'radio:read',
  'radio:control',
  'radio:tuner-control',
  'radio:power',
  'logbook:read',
  'logbook:write',
  'logbook:session',
  'logbook:sync',
  'settings:ft8',
  'settings:decode-windows',
  'settings:realtime',
  'settings:frequency-presets',
  'settings:station',
  'settings:psk-reporter',
  'settings:ntp',
]);

/**
 * Explicit permission declarations requested by a plugin.
 */
export type PluginPermission = z.infer<typeof PluginPermissionSchema>;

/**
 * Built-in frontend renderer kinds supported by declarative plugin panels.
 */
export const PluginPanelComponentSchema = z.enum(['table', 'key-value', 'chart', 'log', 'iframe']);

/**
 * Built-in frontend renderer kinds supported by declarative plugin panels.
 */
export type PluginPanelComponent = z.infer<typeof PluginPanelComponentSchema>;

// ===== 设置声明 =====

/**
 * Supported generated-form field types for plugin settings.
 *
 * These values control both validation expectations and default frontend
 * rendering in plugin settings UIs.
 */
export const PluginSettingTypeSchema = z.enum([
  'boolean',
  'number',
  'string',
  'string[]',
  'object[]',
  'keyedStringArrays',
  'keyedObjectArrays',
  'keyedObjects',
  'info',
]);

/**
 * Supported generated-form field types for plugin settings.
 */
export type PluginSettingType = z.infer<typeof PluginSettingTypeSchema>;

/**
 * Label/value pair used by select-like plugin settings.
 */
export const PluginSettingOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
});

/**
 * Label/value pair used by select-like plugin settings.
 */
export type PluginSettingOption = z.infer<typeof PluginSettingOptionSchema>;

/**
 * Field descriptor used for each item in an `object[]` or `keyedObjectArrays`
 * setting editor. `key` becomes the object property; `type` controls the Host
 * input; `required` and `default` are applied per item.
 */
export const PluginObjectArrayFieldSchema = z.object({
  key: z.string(),
  type: z.enum(['string', 'number', 'boolean']).optional().default('string'),
  label: z.string(),
  description: z.string().optional(),
  placeholder: z.string().optional(),
  required: z.boolean().optional(),
  default: z.unknown().optional(),
});
export type PluginObjectArrayField = z.infer<typeof PluginObjectArrayFieldSchema>;

/**
 * Fixed key exposed by keyed setting editors. `key` is persisted in the value;
 * `label` and `description` are literal text or plugin locale keys.
 */
export const PluginKeyedStringArrayKeySchema = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string().optional(),
});
export type PluginKeyedStringArrayKey = z.infer<typeof PluginKeyedStringArrayKeySchema>;

/**
 * Declarative condition evaluated against values in the same settings form.
 * A leaf compares one `setting` with `equals` or `notEquals`; `allOf` requires
 * every nested condition and `anyOf` requires at least one. Nested groups may
 * be combined recursively.
 */
export interface PluginSettingCondition {
  /** Single setting key to compare. Preserves the original condition shape. */
  setting?: string;
  /** Match when the referenced value is strictly equal to this value. */
  equals?: unknown;
  /** Match when the referenced value is not strictly equal to this value. */
  notEquals?: unknown;
  /** All nested conditions must match. */
  allOf?: PluginSettingCondition[];
  /** At least one nested condition must match. */
  anyOf?: PluginSettingCondition[];
}

export const PluginSettingConditionSchema: z.ZodType<PluginSettingCondition> = z.lazy(() => z.object({
  setting: z.string().optional(),
  equals: z.unknown().optional(),
  notEquals: z.unknown().optional(),
  allOf: z.array(PluginSettingConditionSchema).optional(),
  anyOf: z.array(PluginSettingConditionSchema).optional(),
}));

/** Description override selected when its condition matches. */
export const PluginSettingConditionalDescriptionSchema = z.object({
  when: PluginSettingConditionSchema,
  description: z.string(),
});
export type PluginSettingConditionalDescription = z.infer<typeof PluginSettingConditionalDescriptionSchema>;

/**
 * Persistence and UI scope for a plugin setting.
 *
 * - `global`: shared by the whole station and typically edited in plugin
 *   management views.
 * - `operator`: isolated per operator and typically edited in operator-specific
 *   automation settings.
 */
export const PluginSettingScopeSchema = z.enum(['global', 'operator']);

/**
 * Persistence and UI scope for a plugin setting.
 */
export type PluginSettingScope = z.infer<typeof PluginSettingScopeSchema>;

/**
 * Declarative description of a persisted plugin setting.
 *
 * The host uses this schema to generate configuration forms, validate updates
 * and resolve default values before injecting them into `ctx.config`.
 *
 * Collection defaults must match the selected renderer:
 * - `string[]` -> `string[]`
 * - `object[]` -> `Array<Record<string, unknown>>` described by `itemFields`
 * - `keyedStringArrays` -> `Record<string, string[]>`
 * - `keyedObjectArrays` -> `Record<string, Array<Record<string, unknown>>>`
 * - `keyedObjects` -> `Record<string, Record<string, unknown>>`
 *
 * Keyed editors use `keys` for their fixed outer keys; object-based editors use
 * `itemFields` for the nested shape. `info` is display-only and cannot be used
 * by `quickSettings`.
 */
export const PluginSettingDescriptorSchema = z.object({
  type: PluginSettingTypeSchema,
  default: z.unknown(),
  label: z.string(),
  description: z.string().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(PluginSettingOptionSchema).optional(),
  /** Optional native color editor for a string containing a six-digit hex value. */
  format: z.literal('color').optional(),
  /** Field schema used by generated editors for `object[]` settings. */
  itemFields: z.array(PluginObjectArrayFieldSchema).optional(),
  /** Fixed key list used by generated keyed setting editors. */
  keys: z.array(PluginKeyedStringArrayKeySchema).optional(),
  /** Conditionally show the field based on another setting in the same form. */
  visibleWhen: PluginSettingConditionSchema.optional(),
  /** Conditionally override the field description based on another setting. */
  descriptionWhen: z.array(PluginSettingConditionalDescriptionSchema).optional(),
  /** Internal settings are persisted/injected but hidden from generated UIs. */
  hidden: z.boolean().optional(),
  /** 设置作用域：global（所有操作员共享）或 operator（每操作员独立），默认 global */
  scope: PluginSettingScopeSchema.optional().default('global'),
});

/**
 * Declarative description of a persisted plugin setting.
 *
 * `default` is the resolved fallback value, `label`/`description` power the UI,
 * `min` and `max` constrain numeric fields, `options` enumerates valid choices
 * for select-like inputs, and `scope` controls whether the value is shared or
 * operator-specific.
 */
export type PluginSettingDescriptor = z.infer<typeof PluginSettingDescriptorSchema>;

// ===== 快捷操作 =====

/**
 * Declarative quick-action button shown in operator-facing plugin UI.
 *
 * Quick actions are intended for one-shot commands and are dispatched through
 * the plugin user-action channel when clicked.
 */
export const PluginQuickActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  icon: z.string().optional(),
});

/**
 * Declarative quick-action button shown in operator-facing plugin UI.
 */
export type PluginQuickAction = z.infer<typeof PluginQuickActionSchema>;

/**
 * Shortcut reference to an operator-scope setting that should be surfaced in a
 * compact quick-settings panel.
 */
export const PluginQuickSettingSchema = z.object({
  settingKey: z.string(),
});

/**
 * Shortcut reference to an operator-scope setting that should be surfaced in a
 * compact quick-settings panel.
 */
export type PluginQuickSetting = z.infer<typeof PluginQuickSettingSchema>;

/**
 * Pure semantic match for decoded RX messages. All provided constraints must
 * match; an empty matcher never selects every message.
 */
export const MessageHighlightMatchSchema = z.object({
  messageTypes: z.array(FT8MessageTypeSchema).min(1).max(9).optional(),
  senderCallsigns: z.array(z.string().trim().regex(/^[A-Z0-9]+(?:\/[A-Z0-9]+)*$/i).max(32)).min(1).max(256).optional(),
}).refine(value => Boolean(value.messageTypes?.length || value.senderCallsigns?.length), {
  message: 'A highlight must have a semantic match constraint',
});
export type MessageHighlightMatch = z.infer<typeof MessageHighlightMatchSchema>;

/** Host-owned styles; no HTML, CSS, scripts or arbitrary animation are accepted. */
export const MessageHighlightEffectSchema = z.enum(['solid', 'rainbow', 'pulse']);
export type MessageHighlightEffect = z.infer<typeof MessageHighlightEffectSchema>;
export const MessageHighlightColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const MessageHighlightStyleSchema = z.object({
  color: MessageHighlightColorSchema,
  effect: MessageHighlightEffectSchema.optional().default('solid'),
});
export type MessageHighlightStyle = z.infer<typeof MessageHighlightStyleSchema>;

/** Declarative utility contribution. Bindings reference the plugin's own settings. */
export const MessageHighlightRuleSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  label: z.string().trim().min(1).max(80),
  match: MessageHighlightMatchSchema,
  style: MessageHighlightStyleSchema,
  /** Stable priority for the primary plugin decoration; higher wins. */
  priority: z.number().int().min(0).max(1000).optional().default(0),
  enabledSetting: z.string().min(1).max(128).optional(),
  colorSetting: z.string().min(1).max(128).optional(),
  effectSetting: z.string().min(1).max(128).optional(),
});
export type MessageHighlightRule = z.input<typeof MessageHighlightRuleSchema>;
export const MessageHighlightRulesSchema = z.array(MessageHighlightRuleSchema).max(32).refine(
  rules => new Set(rules.map(rule => rule.id)).size === rules.length,
  { message: 'Duplicate message highlight rule id' },
);

/** Resolved, detached display-only rule in a Host plugin status snapshot. */
export const ResolvedMessageHighlightRuleSchema = MessageHighlightRuleSchema.omit({
  enabledSetting: true, colorSetting: true, effectSetting: true,
});
export type ResolvedMessageHighlightRule = z.infer<typeof ResolvedMessageHighlightRuleSchema>;
export const OperatorMessageHighlightsSchema = z.object({
  operatorId: z.string(),
  rules: z.array(ResolvedMessageHighlightRuleSchema).max(32),
});
export type OperatorMessageHighlights = z.infer<typeof OperatorMessageHighlightsSchema>;

// ===== 能力标签 =====

/**
 * Host-derived capability tags exposed to the frontend.
 *
 * These tags are computed from the plugin definition so the UI can reason
 * about plugin roles without hard-coding specific plugin names.
 *
 * - `auto_call_control`: implements `isAutoCallEnabled`.
 * - `auto_call_candidate`: implements `hooks.onAutoCallCandidate`.
 * - `auto_call_execution`: implements `hooks.onConfigureAutoCallExecution`.
 * - `candidate_filter`: implements `hooks.onFilterCandidates`.
 * - `candidate_scoring`: implements `hooks.onScoreCandidates`.
 */
export const PluginCapabilitySchema = z.enum([
  'auto_call_control',
  'auto_call_candidate',
  'auto_call_execution',
  'candidate_filter',
  'candidate_scoring',
  'message_highlight',
]);

/**
 * Host-derived capability tags exposed to the frontend.
 */
export type PluginCapability = z.infer<typeof PluginCapabilitySchema>;

// ===== 面板 =====

/**
 * Rendering slot that determines where a panel appears in the UI.
 *
 * - `operator`: shown in the expanded operator card's live-panel area (default).
 * - `automation`: shown inside the top-right automation quick-action popover.
 * - `operator-action`: shown beside the built-in logbook action on an operator card.
 * - `main-right`: shown in the optional main layout plugin pane on the far right.
 * - `voice-left-top`: shown above the voice frequency control card.
 * - `voice-right-top`: shown in the tabbed top area of the voice right panel.
 * - `cw-left-top`: shown above the CW frequency control card.
 * - `cw-right-top`: shown in the tabbed top area of the CW right panel.
 * - `rtty-left-top`: shown above the RTTY frequency control card.
 * - `rtty-right-top`: shown in the tabbed top area of the RTTY right panel.
 */
export const PluginPanelSlotSchema = z.enum([
  'operator',
  'automation',
  'operator-action',
  'main-right',
  'voice-left-top',
  'voice-right-top',
  'cw-left-top',
  'cw-right-top',
  'rtty-left-top',
  'rtty-right-top',
  'radio-control-toolbar',
]);

/**
 * Rendering slot that determines where a panel appears in the UI.
 */
export type PluginPanelSlot = z.infer<typeof PluginPanelSlotSchema>;

/**
 * Preferred width hint for plugin-owned panels.
 *
 * Hosts may interpret this hint differently per slot. Today the operator-card
 * host treats `full` as "span the full row on desktop", while automation
 * popover hosts may choose to ignore it.
 */
export const PluginPanelWidthSchema = z.enum(['half', 'full']);

/**
 * Preferred width hint for plugin-owned panels.
 */
export type PluginPanelWidth = z.infer<typeof PluginPanelWidthSchema>;

/**
 * How an iframe panel is opened when rendered as an action entry.
 *
 * `page` opens the referenced custom UI in the host's standalone plugin-page
 * route instead of embedding it in the radio workspace.
 */
export const PluginPanelOpenModeSchema = z.enum(['popover', 'modal', 'page']);

/**
 * How an iframe panel is opened when rendered as an action entry.
 */
export type PluginPanelOpenMode = z.infer<typeof PluginPanelOpenModeSchema>;

/**
 * Controlled size hint for iframe panels rendered as popovers or modals.
 */
export const PluginPanelUISizeSchema = z.enum(['sm', 'md', 'lg']);

/**
 * Controlled size hint for iframe panels rendered as popovers or modals.
 */
export type PluginPanelUISize = z.infer<typeof PluginPanelUISizeSchema>;

/**
 * Declarative definition of a plugin-owned panel in the frontend.
 *
 * Panels are passive containers rendered by the host. A plugin sends data into
 * them through `ctx.ui.send(panelId, data)`. When `component` is `'iframe'`,
 * the panel renders a custom UI page inside a sandboxed iframe instead. Static
 * manifest panels and runtime UI contributions use this same descriptor.
 */
export const PluginPanelDescriptorSchema = z.object({
  id: z.string(),
  title: z.string(),
  component: PluginPanelComponentSchema,
  /** Required when `component` is `'iframe'`. References a page id from `ui.pages`. */
  pageId: z.string().optional(),
  /** Optional string params forwarded to iframe panels as URL/init params. */
  params: z.record(z.string(), z.string()).optional(),
  /** Where the panel renders. Defaults to `'operator'` (operator card live-panel area). */
  slot: PluginPanelSlotSchema.optional(),
  /** Preferred width hint. Defaults to `'half'`. */
  width: PluginPanelWidthSchema.optional(),
  /** Optional FontAwesome Free icon name used by toolbar-style hosts. */
  icon: z.string().optional(),
  /** Optional toolbar opening mode. Defaults to host-specific behavior, typically `'popover'`. */
  openMode: PluginPanelOpenModeSchema.optional(),
  /** Optional controlled UI size hint for toolbar popovers/modals. */
  uiSize: PluginPanelUISizeSchema.optional(),
}).superRefine((panel, ctx) => {
  if (panel.slot !== 'radio-control-toolbar' && panel.slot !== 'operator-action') {
    return;
  }
  if (panel.component !== 'iframe') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['component'],
      message: `${panel.slot} panels must use iframe component`,
    });
  }
  if (!panel.pageId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['pageId'],
      message: `${panel.slot} panels must declare pageId`,
    });
  }
  if (panel.slot === 'operator-action' && panel.openMode !== 'page') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['openMode'],
      message: 'operator-action panels must use page openMode',
    });
  }
});

/**
 * Declarative definition of a plugin-owned panel in the frontend.
 */
export type PluginPanelDescriptor = z.infer<typeof PluginPanelDescriptorSchema>;

/**
 * Plugin instance that owns a runtime panel contribution: the single global
 * instance or one explicitly identified operator instance.
 */
export const PluginUIPanelContributionTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('global') }),
  z.object({ kind: z.literal('operator'), operatorId: z.string() }),
]);
export type PluginUIPanelContributionTarget = z.infer<typeof PluginUIPanelContributionTargetSchema>;

/**
 * A normalized group of plugin UI panels.
 *
 * Static `PluginDefinition.panels` are emitted by the host as the reserved
 * `manifest` group. Runtime groups are replaced by
 * `ctx.ui.setPanelContributions(groupId, panels)` and cleared by publishing an
 * empty panel list for the same group.
 */
export const PluginUIPanelContributionGroupSchema = z.object({
  pluginName: z.string(),
  groupId: z.string(),
  source: z.enum(['manifest', 'runtime']),
  instanceTarget: PluginUIPanelContributionTargetSchema.optional(),
  panels: z.array(PluginPanelDescriptorSchema),
});
export type PluginUIPanelContributionGroup = z.infer<typeof PluginUIPanelContributionGroupSchema>;

// ===== 自定义 UI 页面 =====

/**
 * Declarative descriptor for a custom UI page served from a plugin's static
 * file directory and rendered inside an iframe by the host.
 *
 * Pages are registered in `PluginDefinition.ui.pages` and can be consumed by
 * any host component via `<PluginIframeHost pluginName={...} pageId={...} />`.
 */
export const PluginUIPageDescriptorSchema = z.object({
  /** Opt in to the Host's namespaced control styles. Existing pages stay unchanged. */
  styles: z.literal('standard').optional(),
  /** Host modal size; does not affect standalone pages. */
  dialogSize: z.enum(['md', 'lg', '3xl']).optional(),
  /** Unique page identifier within the plugin (e.g. 'settings', 'dashboard'). */
  id: z.string(),
  /** Display title (i18n key or literal text). */
  title: z.string(),
  /** Entry HTML file path relative to the UI directory (e.g. 'settings.html'). */
  entry: z.string(),
  /** Optional icon identifier. */
  icon: z.string().optional(),
  /** Who may access this page through the host iframe bridge. Defaults to admin. */
  accessScope: z.enum(['admin', 'operator']).optional().default('admin'),
  /** Optional resource binding enforced by the host for iframe invoke requests. */
  resourceBinding: z.enum(['none', 'callsign', 'operator']).optional().default('none'),
});

/**
 * Declarative descriptor for a custom UI page served from a plugin's static
 * file directory.
 */
export type PluginUIPageDescriptor = z.infer<typeof PluginUIPageDescriptorSchema>;

/**
 * Declares that a plugin provides custom UI pages hosted in an iframe.
 */
export const PluginUIConfigSchema = z.object({
  /** Static file directory relative to the plugin root (default: 'ui'). */
  dir: z.string().optional().default('ui'),
  /** Registered custom UI pages. */
  pages: z.array(PluginUIPageDescriptorSchema).optional().default([]),
});

/**
 * Declares that a plugin provides custom UI pages hosted in an iframe.
 */
export type PluginUIConfig = z.infer<typeof PluginUIConfigSchema>;

// ===== 存储配置 =====

/**
 * Storage scope requested by a plugin.
 */
export const PluginStorageScopeSchema = z.enum(['global', 'operator']);

/**
 * Storage scope requested by a plugin.
 */
export type PluginStorageScope = z.infer<typeof PluginStorageScopeSchema>;

/**
 * Declares which persistent storage scopes the host should provision.
 */
export const PluginStorageConfigSchema = z.object({
  scopes: z.array(PluginStorageScopeSchema),
});

/**
 * Declares which persistent storage scopes the host should provision.
 */
export type PluginStorageConfig = z.infer<typeof PluginStorageConfigSchema>;

// ===== 插件清单 =====

const SemanticVersionSchema = z.string().regex(
  /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/,
  'must be a semantic version',
);

/**
 * Normalized manifest describing a plugin's static metadata and declarations.
 *
 * This is effectively the serializable subset of a plugin definition that the
 * host can expose to management UI and diagnostics.
 */
export const PluginManifestSchema = z.object({
  apiVersion: z.literal(2).optional(),
  name: z.string(),
  version: z.string(),
  minPluginApiVersion: SemanticVersionSchema.optional(),
  type: PluginTypeSchema,
  strategyFeatures: StrategyFeaturesSchema,
  instanceScope: PluginInstanceScopeSchema.optional().default('operator'),
  description: z.string().optional(),
  permissions: z.array(PluginPermissionSchema).optional(),
  settings: z.record(z.string(), PluginSettingDescriptorSchema).optional(),
  quickActions: z.array(PluginQuickActionSchema).optional(),
  quickSettings: z.array(PluginQuickSettingSchema).optional(),
  messageHighlightRules: MessageHighlightRulesSchema.optional(),
  panels: z.array(PluginPanelDescriptorSchema).optional(),
  storage: PluginStorageConfigSchema.optional(),
  ui: PluginUIConfigSchema.optional(),
});

/**
 * Normalized manifest describing a plugin's static metadata and declarations.
 */
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

// ===== 运行时状态（推送给前端） =====

/**
 * @deprecated Marketplace channels were replaced by Plugin API version
 * resolution. Retained only to decode install records written by older Hosts.
 */
export const PluginMarketChannelSchema = z.enum(['stable', 'nightly']);
/** @deprecated See {@link PluginMarketChannelSchema}. */
export type PluginMarketChannel = z.infer<typeof PluginMarketChannelSchema>;

export const PluginSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('marketplace'),
    version: z.string(),
    /** Legacy channel recorded by older Hosts; ignored by version resolution. */
    channel: PluginMarketChannelSchema.optional(),
    artifactUrl: z.string().url(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    installedAt: z.number().int().nonnegative(),
  }),
]);
export type PluginSource = z.infer<typeof PluginSourceSchema>;

export const PluginLocalesSchema = z.record(z.string(), z.record(z.string(), z.string()));
export type PluginLocales = z.infer<typeof PluginLocalesSchema>;

/** Host-recorded failure; messages use the server's log redaction policy. */
export const PluginErrorRecordSchema = z.object({
  timestamp: z.number(),
  operation: z.string(),
  message: z.string(),
});
export type PluginErrorRecord = z.infer<typeof PluginErrorRecordSchema>;

/** Retained on the disabled instance independently of the rolling log buffer. */
export const PluginAutoDisableInfoSchema = z.object({
  reason: z.enum(['consecutive-errors', 'load-failed', 'abort-timeout', 'runtime-incompatible']),
  timestamp: z.number(),
  operation: z.string(),
  message: z.string(),
  operatorId: z.string().optional(),
  errors: z.array(PluginErrorRecordSchema).max(5),
});
export type PluginAutoDisableInfo = z.infer<typeof PluginAutoDisableInfoSchema>;

/**
 * Runtime-facing plugin status snapshot exposed to the frontend.
 *
 * This extends the static manifest with host state such as whether the plugin
 * is loaded, enabled, auto-disabled or currently assigned to operators.
 */
export const PluginStatusSchema = z.object({
  name: z.string(),
  type: PluginTypeSchema,
  strategyFeatures: StrategyFeaturesSchema,
  instanceScope: PluginInstanceScopeSchema.optional().default('operator'),
  version: z.string(),
  description: z.string().optional(),
  isBuiltIn: z.boolean(),
  loaded: z.boolean().default(true),
  enabled: z.boolean(),
  /** Whether the Host disabled this instance after a runtime failure. */
  autoDisabled: z.boolean().optional().default(false),
  autoDisableInfo: PluginAutoDisableInfoSchema.optional(),
  errorCount: z.number(),
  lastError: z.string().optional(),
  /** 仅对 strategy 插件有意义：当前被哪些 operator 选中 */
  assignedOperatorIds: z.array(z.string()).optional(),
  settings: z.record(z.string(), PluginSettingDescriptorSchema).optional(),
  quickActions: z.array(PluginQuickActionSchema).optional(),
  quickSettings: z.array(PluginQuickSettingSchema).optional(),
  messageHighlights: z.array(OperatorMessageHighlightsSchema).optional(),
  panels: z.array(PluginPanelDescriptorSchema).optional(),
  permissions: z.array(PluginPermissionSchema).optional(),
  capabilities: z.array(PluginCapabilitySchema).optional(),
  autoCallEnabledOperatorIds: z.array(z.string()).optional(),
  pausedOperatorIds: z.array(z.string()).optional(),
  ui: PluginUIConfigSchema.optional(),
  locales: PluginLocalesSchema.optional(),
  source: PluginSourceSchema.optional(),
  /** Declared Plugin API requirement, when the plugin declares one. */
  minPluginApiVersion: SemanticVersionSchema.optional(),
  /**
   * `legacy` when the plugin targets the previous Plugin API major and loads
   * through the Host's legacy window; its author should publish an update.
   */
  pluginApiCompatibility: z.enum(['compatible', 'legacy']).optional(),
});

/**
 * Runtime-facing plugin status snapshot exposed to the frontend.
 */
export type PluginStatus = z.infer<typeof PluginStatusSchema>;

/**
 * A plugin directory the Host found but did not load. Shown to operators so a
 * rejected plugin does not silently disappear.
 */
export const PluginLoadFailureSchema = z.object({
  directoryName: z.string(),
  pluginName: z.string().optional(),
  version: z.string().optional(),
  /**
   * - `plugin-api-requires-newer-host`: update TX-5DR to run this plugin.
   * - `plugin-api-unsupported`: the plugin targets a Plugin API major this Host
   *   no longer loads; the plugin needs an update.
   * - `invalid-plugin`: missing entry, import failure or invalid definition.
   */
  reason: z.enum(['plugin-api-requires-newer-host', 'plugin-api-unsupported', 'invalid-plugin']),
  minPluginApiVersion: z.string().optional(),
  source: PluginSourceSchema.optional(),
  /** Diagnostic detail; projected to administrators only. */
  message: z.string().optional(),
});
export type PluginLoadFailure = z.infer<typeof PluginLoadFailureSchema>;

const PluginMarketInstallRecordInternalSchema = z.object({
  version: z.string(),
  /** Legacy channel kept only so older Hosts can read the record; ignored by resolution. */
  channel: PluginMarketChannelSchema.optional(),
  artifactUrl: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  installedAt: z.number().int().nonnegative(),
});

export const PluginSystemStateSchema = z.enum(['ready', 'reloading', 'error']);
export type PluginSystemState = z.infer<typeof PluginSystemStateSchema>;

/**
 * Dynamic plugin panel metadata pushed by runtime code.
 */
export const PluginPanelMetaSchema = z.object({
  title: z.string().nullable().optional(),
  titleValues: z.record(z.string(), z.unknown()).optional(),
  visible: z.boolean().optional(),
});
export type PluginPanelMeta = z.infer<typeof PluginPanelMetaSchema>;

/**
 * Plugin panel metadata payload for websocket deltas and initial snapshots.
 */
export const PluginPanelMetaPayloadSchema = z.object({
  pluginName: z.string(),
  operatorId: z.string(),
  panelId: z.string(),
  meta: PluginPanelMetaSchema,
});
export type PluginPanelMetaPayload = z.infer<typeof PluginPanelMetaPayloadSchema>;

export const PluginSystemSnapshotSchema = z.object({
  state: PluginSystemStateSchema,
  generation: z.number().int().nonnegative(),
  plugins: z.array(PluginStatusSchema),
  /** Plugin directories found during the last scan that did not load. */
  loadFailures: z.array(PluginLoadFailureSchema).optional().default([]),
  /** Plugin API version bundled by this Host; plugins declare `^` requirements against it. */
  pluginApiVersion: SemanticVersionSchema.optional(),
  panelMeta: z.array(PluginPanelMetaPayloadSchema).optional().default([]),
  panelContributions: z.array(PluginUIPanelContributionGroupSchema).optional().default([]),
  lastError: z.string().optional(),
});
export type PluginSystemSnapshot = z.infer<typeof PluginSystemSnapshotSchema>;

// ===== 插件宿主运行时信息 =====

export const PluginDistributionSchema = z.preprocess(
  (value) => (value === 'electron' ? 'app' : value),
  z.enum([
    'app',
    'docker',
    'android-bridge',
    'linux-service',
    'generic-server',
    'web-dev',
  ]),
);
export type PluginDistribution = z.infer<typeof PluginDistributionSchema>;

export const PluginRuntimeInfoSchema = z.object({
  hostVersion: z.string(),
  pluginApiVersion: SemanticVersionSchema,
  pluginDir: z.string(),
  pluginDataDir: z.string(),
  dataDir: z.string(),
  configDir: z.string(),
  logsDir: z.string(),
  cacheDir: z.string(),
  distribution: PluginDistributionSchema,
  hostPluginDirHint: z.string().optional(),
});
export type PluginRuntimeInfo = z.infer<typeof PluginRuntimeInfoSchema>;

// ===== 持久化配置（存入 config.json） =====

/**
 * 单个插件的持久化配置
 */
export const PluginConfigEntrySchema = z.object({
  enabled: z.boolean(),
  settings: z.record(z.string(), z.unknown()),
});
export type PluginConfigEntry = z.infer<typeof PluginConfigEntrySchema>;

// ===== 插件市场（官方索引） =====

export const PluginMarketScreenshotSchema = z.object({
  src: z.string().url(),
  alt: z.string().optional(),
});
export type PluginMarketScreenshot = z.infer<typeof PluginMarketScreenshotSchema>;

export const PluginArtifactManifestSchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string(),
  version: z.string(),
  minPluginApiVersion: SemanticVersionSchema,
  apiVersion: z.literal(2).optional(),
  type: PluginTypeSchema,
  instanceScope: PluginInstanceScopeSchema.optional().default('operator'),
  permissions: z.array(PluginPermissionSchema).optional().default([]),
  strategyFeatures: StrategyFeaturesSchema,
});
export type PluginArtifactManifest = z.infer<typeof PluginArtifactManifestSchema>;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i);

/**
 * One immutable published plugin version in the marketplace index.
 *
 * A version is installable on a Host when it is not yanked and the Host's
 * bundled Plugin API satisfies `^minPluginApiVersion`.
 */
export const PluginMarketVersionSchema = z.object({
  version: SemanticVersionSchema,
  minPluginApiVersion: SemanticVersionSchema,
  artifactUrl: z.string().url(),
  sha256: Sha256Schema,
  size: z.number().int().nonnegative(),
  publishedAt: z.string(),
  permissions: z.array(PluginPermissionSchema).optional().default([]),
  artifactManifestVersion: z.literal(1),
  /** A yanked version stays downloadable for audit but is never selected. */
  yanked: z.boolean().optional().default(false),
  yankedReason: z.string().optional(),
});
export type PluginMarketVersion = z.infer<typeof PluginMarketVersionSchema>;

const PluginMarketPluginBaseSchema = z.object({
  name: z.string().min(1),
  title: z.string(),
  description: z.string(),
  readmeMarkdown: z.string().max(100 * 1024).optional(),
  readmeSourceUrl: z.string().url().optional(),
  locales: PluginLocalesSchema.optional(),
  author: z.string().optional(),
  license: z.string().optional(),
  repository: z.string().url().optional(),
  homepage: z.string().url().optional(),
  categories: z.array(z.string()).optional().default([]),
  keywords: z.array(z.string()).optional().default([]),
  screenshots: z.array(PluginMarketScreenshotSchema).optional().default([]),
  /** Every published version, including yanked ones. Order is not significant. */
  versions: z.array(PluginMarketVersionSchema).min(1),
});

/** Marketplace plugin with presentation metadata from its newest version. */
export const PluginMarketPluginSchema = PluginMarketPluginBaseSchema.superRefine((value, context) => {
  const seen = new Set<string>();
  value.versions.forEach((entry, index) => {
    if (seen.has(entry.version)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['versions', index, 'version'],
        message: `duplicate plugin version ${entry.version}`,
      });
    }
    seen.add(entry.version);
  });
});
export type PluginMarketPlugin = z.infer<typeof PluginMarketPluginSchema>;

/** Official marketplace index. Schema v3 has no release channel. */
export const PluginMarketIndexSchema = z.object({
  schemaVersion: z.literal(3),
  generatedAt: z.string(),
  plugins: z.array(PluginMarketPluginSchema),
}).superRefine((value, context) => {
  const seen = new Set<string>();
  value.plugins.forEach((plugin, index) => {
    if (seen.has(plugin.name)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['plugins', index, 'name'],
        message: `duplicate plugin ${plugin.name}`,
      });
    }
    seen.add(plugin.name);
  });
});
export type PluginMarketIndex = z.infer<typeof PluginMarketIndexSchema>;

/**
 * Envelope used to read the index entry by entry. A Host must keep working
 * when newer plugin versions use permissions or manifest formats it does not
 * know yet, so unreadable versions or plugins are skipped individually instead
 * of rejecting the whole index.
 */
export const PluginMarketIndexEnvelopeSchema = z.object({
  schemaVersion: z.literal(3),
  generatedAt: z.string(),
  plugins: z.array(z.unknown()),
});

/** One plugin entry with its versions left unparsed; see {@link PluginMarketIndexEnvelopeSchema}. */
export const PluginMarketPluginEnvelopeSchema = PluginMarketPluginBaseSchema.extend({
  versions: z.array(z.unknown()),
});

/**
 * Why a marketplace plugin has no installable version on this Host.
 *
 * - `compatible`: `installable` identifies the version to install.
 * - `host-upgrade-required`: every candidate needs a newer Plugin API.
 * - `plugin-outdated`: candidates target an older Plugin API major; upgrading
 *   the Host cannot help until the plugin publishes a compatible version.
 */
export const PluginMarketAvailabilitySchema = z.enum([
  'compatible',
  'host-upgrade-required',
  'plugin-outdated',
]);
export type PluginMarketAvailability = z.infer<typeof PluginMarketAvailabilitySchema>;

/** Marketplace install record found on disk, independent of whether it loaded. */
export const PluginMarketInstalledVersionSchema = z.object({
  version: z.string(),
  /** Whether this Host can load the installed version; absent when unknown. */
  compatible: z.boolean().optional(),
  /** The installed version loads only through the legacy Plugin API window. */
  legacy: z.boolean().optional(),
});
export type PluginMarketInstalledVersion = z.infer<typeof PluginMarketInstalledVersionSchema>;

/** Marketplace plugin resolved against the running Host's Plugin API. */
export const PluginMarketListingSchema = PluginMarketPluginBaseSchema.extend({
  /** Newest non-yanked version, regardless of compatibility. */
  latest: PluginMarketVersionSchema,
  /** Newest non-yanked version compatible with this Host, if any. */
  installable: PluginMarketVersionSchema.nullable(),
  availability: PluginMarketAvailabilitySchema,
  installed: PluginMarketInstalledVersionSchema.optional(),
});
export type PluginMarketListing = z.infer<typeof PluginMarketListingSchema>;

export const PluginMarketCatalogResponseSchema = z.object({
  sourceUrl: z.string().url(),
  generatedAt: z.string(),
  pluginApiVersion: SemanticVersionSchema,
  plugins: z.array(PluginMarketListingSchema),
});
export type PluginMarketCatalogResponse = z.infer<typeof PluginMarketCatalogResponseSchema>;

export const PluginMarketCatalogEntryResponseSchema = z.object({
  sourceUrl: z.string().url(),
  pluginApiVersion: SemanticVersionSchema,
  plugin: PluginMarketListingSchema,
});
export type PluginMarketCatalogEntryResponse = z.infer<typeof PluginMarketCatalogEntryResponseSchema>;

/** Install/update request. `version` pins the exact version the user confirmed. */
export const PluginMarketInstallRequestSchema = z.object({
  version: SemanticVersionSchema.optional(),
});
export type PluginMarketInstallRequest = z.infer<typeof PluginMarketInstallRequestSchema>;

export const PluginMarketInstallRecordSchema = PluginMarketInstallRecordInternalSchema;
export type PluginMarketInstallRecord = z.infer<typeof PluginMarketInstallRecordSchema>;

export const PluginMarketInstallActionSchema = z.enum(['install', 'update', 'uninstall']);
export type PluginMarketInstallAction = z.infer<typeof PluginMarketInstallActionSchema>;

export const PluginMarketInstallResultSchema = z.object({
  success: z.literal(true),
  action: PluginMarketInstallActionSchema,
  pluginName: z.string(),
  record: PluginMarketInstallRecordSchema.optional(),
});
export type PluginMarketInstallResult = z.infer<typeof PluginMarketInstallResultSchema>;

/**
 * 所有插件的持久化配置
 */
export const PluginsConfigSchema = z.object({
  /** 全局插件配置（enabled 状态 + global scope settings） */
  configs: z.record(z.string(), PluginConfigEntrySchema).optional().default({}),
  /** 每操作员的策略插件选择 */
  operatorStrategies: z.record(z.string(), z.string()).optional().default({}),
  /** 每操作员的 operator scope plugin settings：operatorId → pluginName → settings */
  operatorSettings: z.record(
    z.string(),
    z.record(z.string(), z.record(z.string(), z.unknown()))
  ).optional().default({}),
  /** 每操作员暂停的 transmit-control 插件：operatorId → pluginName[] */
  operatorPluginPauses: z.record(z.string(), z.array(z.string())).optional().default({}),
});
export type PluginsConfig = z.infer<typeof PluginsConfigSchema>;

// ===== WebSocket 数据载荷 =====

/**
 * 插件数据推送载荷（ctx.ui.send() 发送到前端）
 */
export const PluginDataPayloadSchema = z.object({
  pluginName: z.string(),
  operatorId: z.string(),
  panelId: z.string(),
  data: z.unknown(),
});
export type PluginDataPayload = z.infer<typeof PluginDataPayloadSchema>;

/**
 * 插件日志条目
 */
export const PluginLogEntrySchema = z.object({
  pluginName: z.string(),
  level: z.enum(['debug', 'info', 'warn', 'error']),
  message: z.string(),
  data: z.unknown().optional(),
  timestamp: z.number(),
});
export type PluginLogEntry = z.infer<typeof PluginLogEntrySchema>;

export const PluginRuntimeLogStageSchema = z.enum([
  'scan',
  'load',
  'validate',
  'reload',
  'activate',
]);
export type PluginRuntimeLogStage = z.infer<typeof PluginRuntimeLogStageSchema>;

/**
 * 宿主级插件运行日志条目
 */
export const PluginRuntimeLogEntrySchema = z.object({
  source: z.literal('system'),
  stage: PluginRuntimeLogStageSchema,
  level: z.enum(['debug', 'info', 'warn', 'error']),
  message: z.string(),
  timestamp: z.number(),
  pluginName: z.string().optional(),
  directoryName: z.string().optional(),
  details: z.unknown().optional(),
});
export type PluginRuntimeLogEntry = z.infer<typeof PluginRuntimeLogEntrySchema>;

export const PluginLogHistoryEntrySchema = z.union([
  PluginRuntimeLogEntrySchema,
  PluginLogEntrySchema,
]);
export type PluginLogHistoryEntry = z.infer<typeof PluginLogHistoryEntrySchema>;

/**
 * 宿主级插件运行日志历史响应载荷
 */
export const PluginRuntimeLogHistoryPayloadSchema = z.object({
  entries: z.array(PluginLogHistoryEntrySchema),
});
export type PluginRuntimeLogHistoryPayload = z.infer<typeof PluginRuntimeLogHistoryPayloadSchema>;

/**
 * 插件用户操作载荷（前端 → 后端）
 */
export const PluginUserActionPayloadSchema = z.object({
  pluginName: z.string(),
  actionId: z.string(),
  operatorId: z.string().optional(),
  payload: z.unknown().optional(),
});
export type PluginUserActionPayload = z.infer<typeof PluginUserActionPayloadSchema>;

/**
 * 操作员维度的插件设置更新载荷
 */
export const PluginOperatorSettingsPayloadSchema = z.object({
  pluginName: z.string(),
  operatorId: z.string(),
  settings: z.record(z.string(), z.unknown()),
});
export type PluginOperatorSettingsPayload = z.infer<typeof PluginOperatorSettingsPayloadSchema>;
