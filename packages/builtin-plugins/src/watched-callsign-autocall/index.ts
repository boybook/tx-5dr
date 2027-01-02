import {
  type AutoCallProposal,
  type LastMessageInfo,
  type ParsedFT8Message,
  type PluginContextFor,
  type SlotInfo,
  definePlugin,
  normalizeCallsign,
} from '@tx5dr/plugin-api';

type PluginContext = PluginContextFor<readonly ['operator:transmit-control', 'logbook:read']>;
import type { QSORecord } from '@tx5dr/contracts';
import {
  compileLegacyAutoRegexTextMatchRules,
  compileTextMatchRules,
  matchTextValue,
  normalizeTextMatchMode,
  isUndecodedCallsignPlaceholder,
  type TextMatchMode,
  type TextMatchRule,
} from '@tx5dr/core';
import {
  getSenderCallsign,
  getTriggerMode,
  getAutocallPriority as getAutocallPriorityBase,
  compareByScoreThenSnr,
  isPureStandby,
  shouldTriggerMessage,
  toFrameMessage,
} from '../_shared/autocall-utils.js';
import zhLocale from './locales/zh.json' with { type: 'json' };
import enLocale from './locales/en.json' with { type: 'json' };
import jaLocale from './locales/ja.json' with { type: 'json' };

type WatchRule = TextMatchRule;
const LEGACY_AUTO_REGEX_CONFIG_KEY = '__legacyAutoRegexWatchList';

function looksLikeRegexWatchRule(entry: string): boolean {
  return /[\\^$.*+?()[\]{}|]/.test(entry);
}

function getWatchMatchMode(ctx: PluginContext): TextMatchMode {
  return normalizeTextMatchMode(ctx.config.watchMatchMode ?? ctx.config.matchMode);
}

function shouldUseLegacyAutoRegex(ctx: PluginContext): boolean {
  return ctx.config[LEGACY_AUTO_REGEX_CONFIG_KEY] === true;
}

function getAutocallPriority(ctx: PluginContext): number {
  return getAutocallPriorityBase(ctx, 100);
}

function normalizeWatchCallsign(value: string): string {
  return normalizeCallsign(value.trim().toUpperCase());
}

function hasActiveWatchEntries(value: unknown): boolean {
  return Array.isArray(value)
    && value.some((entry) => typeof entry === 'string' && entry.trim() !== '' && !entry.trim().startsWith('#'));
}

function isWatchedCallsignAutoCallEnabled(ctx: Pick<PluginContext, 'config'>): boolean {
  return hasActiveWatchEntries(ctx.config.watchList);
}

function isLogbookTemporarilyUnreadable(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'LOGBOOK_LOADING' || code === 'LOGBOOK_UNAVAILABLE';
}

function buildWatchRules(ctx: PluginContext): WatchRule[] {
  const matchMode = getWatchMatchMode(ctx);
  const onInvalidRegex = (entry: string, error: unknown) => {
    ctx.log.warn('Watched callsign regex is invalid and will be ignored', { entry, error });
  };

  if (matchMode === 'regex') {
    return compileTextMatchRules(ctx.config.watchList, 'regex', { onInvalidRegex });
  }

  if (shouldUseLegacyAutoRegex(ctx) && (matchMode === 'exact' || matchMode === 'prefix')) {
    return compileLegacyAutoRegexTextMatchRules(ctx.config.watchList, matchMode, {
      normalize: normalizeWatchCallsign,
      onInvalidRegex,
    });
  }

  return compileTextMatchRules(ctx.config.watchList, matchMode, {
    normalize: normalizeWatchCallsign,
    onInvalidRegex,
  });
}

function findMatchedTarget(
  messages: ParsedFT8Message[],
  ctx: PluginContext,
): { callsign: string; message: ParsedFT8Message; rule: WatchRule } | null {
  const watchRules = buildWatchRules(ctx);
  if (watchRules.length === 0) {
    return null;
  }

  const triggerMode = getTriggerMode(ctx);
  const matches: Array<{
    callsign: string;
    message: ParsedFT8Message;
    rule: WatchRule;
    ruleOrder: number;
    messageOrder: number;
  }> = [];

  for (const [ruleOrder, watchRule] of watchRules.entries()) {
    for (const [messageOrder, parsedMessage] of messages.entries()) {
      const senderCallsign = getSenderCallsign(parsedMessage.message);
      if (!senderCallsign || isUndecodedCallsignPlaceholder(senderCallsign) || !matchTextValue(senderCallsign, [watchRule])) {
        continue;
      }
      if (!shouldTriggerMessage(parsedMessage, ctx, triggerMode)) {
        continue;
      }
      matches.push({
        callsign: senderCallsign,
        message: parsedMessage,
        rule: watchRule,
        ruleOrder,
        messageOrder,
      });
    }
  }

  matches.sort((left, right) =>
    compareByScoreThenSnr(left.message, right.message)
      || left.ruleOrder - right.ruleOrder
      || left.messageOrder - right.messageOrder
  );

  return matches[0] ?? null;
}

export const watchedCallsignAutocallPlugin = definePlugin({
  apiVersion: 2,
  name: 'watched-callsign-autocall',
  version: '1.0.0',
  type: 'utility',
  description: 'Automatically start calling watched callsigns when they appear while the operator is idle',
  permissions: ['operator:transmit-control', 'logbook:read'],

  settings: {
    watchOverview: {
      type: 'info',
      default: '',
      label: 'watchOverview',
      description: 'watchOverviewDesc',
      scope: 'operator',
    },
    watchList: {
      type: 'string[]',
      default: [],
      label: 'watchList',
      description: 'watchListDesc',
      scope: 'operator',
    },
    watchMatchMode: {
      type: 'string',
      default: 'exact',
      label: 'watchMatchMode',
      description: 'watchMatchModeDesc',
      scope: 'operator',
      options: [
        { label: 'matchModeExact', value: 'exact' },
        { label: 'matchModePrefix', value: 'prefix' },
        { label: 'matchModeFuzzy', value: 'fuzzy' },
        { label: 'matchModeRegex', value: 'regex' },
      ],
    },
    triggerMode: {
      type: 'string',
      default: 'cq',
      label: 'triggerMode',
      description: 'triggerModeDesc',
      scope: 'operator',
      options: [
        { label: 'triggerCqOnly', value: 'cq' },
        { label: 'triggerCqOrSignoff', value: 'cq-or-signoff' },
        { label: 'triggerAny', value: 'any' },
      ],
    },
    autocallPriority: {
      type: 'number',
      default: 100,
      label: 'autocallPriority',
      description: 'autocallPriorityDesc',
      scope: 'operator',
      min: 0,
      max: 1000,
    },
    workedCallsignSkipDays: {
      type: 'number',
      default: 365,
      label: 'workedCallsignSkipDays',
      description: 'workedCallsignSkipDaysDesc',
      scope: 'operator',
      min: 0,
      max: 3650,
    },
    removeExactMatchAfterQSO: {
      type: 'boolean',
      default: false,
      label: 'removeExactMatchAfterQSO',
      description: 'removeExactMatchAfterQSODesc',
      scope: 'operator',
    },
  },

  quickSettings: [
    { settingKey: 'triggerMode' },
    { settingKey: 'watchMatchMode' },
    { settingKey: 'watchList' },
  ],

  isAutoCallEnabled: isWatchedCallsignAutoCallEnabled,
  getSetupRequirement: ctx => isWatchedCallsignAutoCallEnabled(ctx) ? null : { messageKey: 'intro.pendingHint' },

  hooks: {
    onQSOComplete(record: QSORecord, ctx: PluginContext): void {
      if (!ctx.config.removeExactMatchAfterQSO) return;

      const completedCallsign = record.callsign?.trim().toUpperCase();
      if (!completedCallsign) return;

      const rawWatchList = Array.isArray(ctx.config.watchList)
        ? [...(ctx.config.watchList as string[])]
        : [];

      const matchIndex = rawWatchList.findIndex((entry) => {
        if (typeof entry !== 'string') return false;
        const trimmed = entry.trim();
        if (!trimmed || trimmed.startsWith('#')) return false;
        if (looksLikeRegexWatchRule(trimmed)) return false;
        return trimmed.toUpperCase() === completedCallsign;
      });

      if (matchIndex === -1) return;

      const removedEntry = rawWatchList[matchIndex];
      rawWatchList.splice(matchIndex, 1);

      ctx.updateConfig({ watchList: rawWatchList }).catch((err) => {
        ctx.log.error('Failed to remove completed callsign from watch list', err);
      });

      ctx.log.info('Removed exact-match callsign from watch list after QSO completion', {
        callsign: completedCallsign,
        removedEntry,
      });
    },

    async onAutoCallCandidate(slotInfo: SlotInfo, messages: ParsedFT8Message[], ctx: PluginContext): Promise<AutoCallProposal | null> {
      if (!isPureStandby(ctx)) {
        return null;
      }

      const matched = findMatchedTarget(messages, ctx);
      if (!matched) {
        return null;
      }

      if (ctx.operator.isTargetBeingWorkedByOthers(matched.callsign)) {
        ctx.log.debug('Watched callsign skipped because another operator is already working it', {
          callsign: matched.callsign,
        });
        return null;
      }

      const skipDays = Number(ctx.config.workedCallsignSkipDays) || 0;
      if (skipDays > 0) {
        const cutoff = Date.now() - skipDays * 24 * 60 * 60 * 1000;
        let count: number;
        try {
          count = await ctx.logbook.countQSOs({
            callsign: matched.callsign,
            band: ctx.radio.band,
            mode: ctx.operator.mode.name,
            timeRange: { start: cutoff, end: Date.now() },
          });
        } catch (error) {
          if (!isLogbookTemporarilyUnreadable(error)) throw error;
          ctx.log.debug('Watched callsign deferred until the logbook becomes readable', {
            callsign: matched.callsign,
            code: (error as { code: string }).code,
          });
          return null;
        }
        if (count > 0) {
          ctx.log.debug('Watched callsign skipped because already worked within time range', {
            callsign: matched.callsign,
            skipDays,
            foundQSOs: count,
          });
          return null;
        }
      }

      const lastMessage: LastMessageInfo = {
        message: toFrameMessage(matched.message),
        slotInfo,
      };

      ctx.log.debug('Watched callsign proposed for automatic call', {
        callsign: matched.callsign,
        matchedBy: matched.rule.mode,
        watchEntry: matched.rule.raw,
        triggerMode: getTriggerMode(ctx),
        priority: getAutocallPriority(ctx),
      });

      return {
        callsign: matched.callsign,
        priority: getAutocallPriority(ctx),
        lastMessage,
      };
    },
  },
});

export const watchedCallsignAutocallLocales: Record<string, Record<string, string>> = {
  zh: zhLocale,
  en: enLocale,
  ja: jaLocale,
};

export const watchedCallsignAutocallTestables = {
  isWatchedCallsignAutoCallEnabled,
  isLogbookTemporarilyUnreadable,
};
