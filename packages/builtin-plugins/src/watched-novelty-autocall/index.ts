import {
  type AutoCallProposal,
  type LastMessageInfo,
  type ParsedFT8Message,
  type PluginContext,
  type SlotInfo,
  definePlugin,
} from '@tx5dr/plugin-api';
import {
  getSenderCallsign,
  getTriggerMode,
  getAutocallPriority as getAutocallPriorityBase,
  compareByScoreThenSnr,
  isPureStandby,
  shouldTriggerMessage,
  toFrameMessage,
} from '../_shared/autocall-utils.js';
import { isUndecodedCallsignPlaceholder } from '@tx5dr/core';
import zhLocale from './locales/zh.json' with { type: 'json' };
import enLocale from './locales/en.json' with { type: 'json' };
import jaLocale from './locales/ja.json' with { type: 'json' };

function getAutocallPriority(ctx: PluginContext): number {
  return getAutocallPriorityBase(ctx, 80);
}

function isWatchedNoveltyAutoCallEnabled(ctx: Pick<PluginContext, 'config'>): boolean {
  return ctx.config.watchNewDxcc === true
    || ctx.config.watchNewGrid === true
    || ctx.config.watchNewCallsign === true;
}

function getMatchedNoveltyKinds(parsedMessage: ParsedFT8Message, ctx: PluginContext): string[] {
  const analysis = parsedMessage.logbookAnalysis;
  if (!analysis) {
    return [];
  }

  const matchedKinds: string[] = [];
  if (ctx.config.watchNewDxcc === true && analysis.isNewDxccEntity && analysis.dxccStatus !== 'deleted') {
    matchedKinds.push('newDxcc');
  }
  if (ctx.config.watchNewGrid === true && analysis.isNewGrid) {
    matchedKinds.push('newGrid');
  }
  if (ctx.config.watchNewCallsign === true && analysis.isNewCallsign) {
    matchedKinds.push('newCallsign');
  }
  return matchedKinds;
}

function findMatchedTarget(
  messages: ParsedFT8Message[],
  ctx: PluginContext,
): { callsign: string; message: ParsedFT8Message; matchedKinds: string[] } | null {
  if (ctx.config.watchNewDxcc !== true && ctx.config.watchNewGrid !== true && ctx.config.watchNewCallsign !== true) {
    return null;
  }

  const triggerMode = getTriggerMode(ctx);
  const matches: Array<{ callsign: string; message: ParsedFT8Message; matchedKinds: string[]; order: number }> = [];
  for (const [order, parsedMessage] of messages.entries()) {
    const callsign = getSenderCallsign(parsedMessage.message);
    if (!callsign || isUndecodedCallsignPlaceholder(callsign) || !shouldTriggerMessage(parsedMessage, ctx, triggerMode)) {
      continue;
    }

    const matchedKinds = getMatchedNoveltyKinds(parsedMessage, ctx);
    if (matchedKinds.length > 0) {
      matches.push({
        callsign,
        message: parsedMessage,
        matchedKinds,
        order,
      });
    }
  }

  matches.sort((left, right) =>
    compareByScoreThenSnr(left.message, right.message) || left.order - right.order
  );

  return matches[0] ?? null;
}

export const watchedNoveltyAutocallPlugin = definePlugin({
  apiVersion: 2,
  name: 'watched-novelty-autocall',
  version: '1.0.0',
  type: 'utility',
  description: 'Automatically call newly needed DXCC, grids, or callsigns while the operator is idle',
  permissions: ['operator:transmit-control'],

  settings: {
    noveltyOverview: {
      type: 'info',
      default: '',
      label: 'noveltyOverview',
      description: 'noveltyOverviewDesc',
      scope: 'operator',
    },
    watchNewDxcc: {
      type: 'boolean',
      default: false,
      label: 'watchNewDxcc',
      description: 'watchNewDxccDesc',
      scope: 'operator',
    },
    watchNewGrid: {
      type: 'boolean',
      default: false,
      label: 'watchNewGrid',
      description: 'watchNewGridDesc',
      scope: 'operator',
    },
    watchNewCallsign: {
      type: 'boolean',
      default: false,
      label: 'watchNewCallsign',
      description: 'watchNewCallsignDesc',
      scope: 'operator',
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
      default: 80,
      label: 'autocallPriority',
      description: 'autocallPriorityDesc',
      scope: 'operator',
      min: 0,
      max: 1000,
    },
  },

  quickSettings: [
    { settingKey: 'watchNewDxcc' },
    { settingKey: 'watchNewGrid' },
    { settingKey: 'watchNewCallsign' },
    { settingKey: 'triggerMode' },
  ],

  isAutoCallEnabled: isWatchedNoveltyAutoCallEnabled,
  getSetupRequirement: ctx => isWatchedNoveltyAutoCallEnabled(ctx) ? null : { messageKey: 'intro.pendingHint' },

  hooks: {
    onAutoCallCandidate(slotInfo: SlotInfo, messages: ParsedFT8Message[], ctx: PluginContext): AutoCallProposal | null {
      if (!isPureStandby(ctx)) {
        return null;
      }

      const matched = findMatchedTarget(messages, ctx);
      if (!matched) {
        return null;
      }

      if (ctx.operator.isTargetBeingWorkedByOthers(matched.callsign)) {
        ctx.log.debug('Novelty autocall skipped because another operator is already working it', {
          callsign: matched.callsign,
        });
        return null;
      }

      const lastMessage: LastMessageInfo = {
        message: toFrameMessage(matched.message),
        slotInfo,
      };

      ctx.log.debug('Novelty autocall proposed target', {
        callsign: matched.callsign,
        matchedKinds: matched.matchedKinds,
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

export const watchedNoveltyAutocallLocales: Record<string, Record<string, string>> = {
  zh: zhLocale,
  en: enLocale,
  ja: jaLocale,
};

export const watchedNoveltyAutocallTestables = {
  isWatchedNoveltyAutoCallEnabled,
};
