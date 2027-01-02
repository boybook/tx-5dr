import type { DecodeAnnotation, DecodeDecoration, ParsedFT8Message, PluginContextFor, PluginDefinition } from '@tx5dr/plugin-api';

import zh from './locales/zh.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };
import ja from './locales/ja.json' with { type: 'json' };

export const wwaHelperLocales = { zh, en, ja };

type Permissions = readonly ['logbook:read', 'operator:transmit-control'];
type Context = PluginContextFor<Permissions>;
const PRIORITY = 100;
const DAY = 86_400_000;
const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
const normalize = (call: string) => call.trim().toUpperCase();
const digital = (mode?: string) => mode === 'FT8' || mode === 'FT4';

function displaySettings(config: Context['config']) {
  return { rainbowSuffix: config.rainbowSuffix !== false, showTag: config.showTag !== false };
}

interface State {
  display: ReturnType<typeof displaySettings>;
  seen: Map<string, number>;
  worked?: { day: number; band: string; mode: string; calls: Set<string> };
  revision: number;
}
const states = new Map<string, State>();

function sender(row: ParsedFT8Message) {
  if (row.isPartialDecode || (row.reliability && row.reliability.status !== 'normal')) return;
  const call = 'senderCallsign' in row.message && row.message.senderCallsign;
  if (call && /[0-9]/.test(call)) return normalize(call);
}

function activityCQ(row: ParsedFT8Message) {
  if (row.message.type !== 'cq') return;
  const call = sender(row);
  // A suffix identifies the sender, but never overrides a directed CQ.
  if (row.message.flag === 'WWA' || (row.message.flag === undefined && call?.endsWith('WWA'))) return call;
}

// The display hook is synchronous. RF proposals always check a fresh Host snapshot.
async function refresh(ctx: Context, now = Date.now()) {
  const state = states.get(ctx.operator.id);
  if (!state) return;
  const revision = ++state.revision;
  const station = ctx.operator.callsign.trim();
  const band = ctx.radio.band;
  const mode = ctx.radio.mode.descriptor.name;
  const day = dayStart(now);
  if (!digital(mode) || !band || band === 'Unknown' || !station) return;
  try {
    const { records } = await ctx.logbook.readQsoSnapshot({
      band, mode, timeRange: { start: day, end: day + DAY - 1 },
    });
    if (revision !== state.revision || ctx.operator.callsign.trim() !== station
        || ctx.radio.band !== band || ctx.radio.mode.descriptor.name !== mode) return;
    state.worked = { day, band, mode, calls: new Set(records.map(qso => normalize(qso.callsign))) };
    return state.worked;
  } catch {
    if (revision === state.revision) state.worked = undefined;
    ctx.log.debug('Daily logbook snapshot unavailable');
  }
}

export const wwaHelperPlugin: PluginDefinition<Permissions> = {
  apiVersion: 2, name: 'wwa-helper', version: '1.0.0', minPluginApiVersion: '3.5.0',
  type: 'utility', instanceScope: 'operator', settingsCategory: 'assistant',
  description: 'Highlight WWA stations and mark daily FT8 and FT4 contacts by band and mode.',
  permissions: ['logbook:read', 'operator:transmit-control'],
  storage: { scopes: ['operator'] },
  settings: {
    autocallPriority: { type: 'number', default: PRIORITY, scope: 'operator', hidden: true, label: 'autocallPriority' },
    rainbowSuffix: { type: 'boolean', default: true, scope: 'operator', label: 'rainbowSuffix', description: 'rainbowSuffixDesc' },
    showTag: { type: 'boolean', default: true, scope: 'operator', label: 'showTag', description: 'showTagDesc' },
    autoCall: { type: 'boolean', default: false, scope: 'operator', label: 'autoCall', description: 'autoCallDesc' },
  },
  quickSettings: [{ settingKey: 'rainbowSuffix' }, { settingKey: 'showTag' }],
  autoCallActivityTokens: ['WWA'],
  isAutoCallEnabled: ({ config }) => config.autoCall === true,

  onLoad(ctx) {
    const recent = ctx.store.operator.get<unknown>('recent', []);
    const seen = new Map<string, number>();
    if (Array.isArray(recent)) for (const entry of recent.slice(-512)) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1])
          && entry[1] > Date.now() - DAY && entry[1] <= Date.now()) seen.set(entry[0], entry[1]);
    }
    states.set(ctx.operator.id, { seen, revision: 0, display: displaySettings(ctx.config) });
    ctx.timers.set('refresh', 60_000);
    ctx.lifecycle.scheduleAfterStartup('initial-log', async signal => {
      if (!signal.aborted) await refresh(ctx);
    });
  },
  onUnload(ctx) { states.delete(ctx.operator.id); },

  hooks: {
    onConfigChange(_, ctx) {
      const state = states.get(ctx.operator.id);
      if (state) state.display = displaySettings(ctx.config);
    },
    async onDecode(rows, ctx) {
      const state = states.get(ctx.operator.id);
      if (!state || !digital(ctx.radio.mode.descriptor.name)) return;
      let changed = false;
      let hasSuffix = false;
      for (const row of rows) {
        const call = sender(row);
        if (!call) continue;
        // Suffixes identify themselves without a persistent cache entry.
        if (call.endsWith('WWA')) {
          hasSuffix = true;
          continue;
        }
        if (row.message.type !== 'cq' || row.message.flag !== 'WWA'
            || row.timestamp <= (state.seen.get(call) ?? 0)) continue;
        state.seen.delete(call);
        state.seen.set(call, row.timestamp);
        changed = true;
      }
      if (changed) {
        state.seen = new Map([...state.seen].filter(([, time]) => time > Date.now() - DAY).slice(-512));
        ctx.store.operator.set('recent', [...state.seen]);
      }
      const log = state.worked;
      if ((state.seen.size || hasSuffix) && (!log || log.day !== dayStart(Date.now())
          || log.band !== ctx.radio.band || log.mode !== ctx.radio.mode.descriptor.name)) await refresh(ctx);
    },
    async onFrequencyChange(_, ctx) { await refresh(ctx); },
    async onTimer(_, ctx) { await refresh(ctx); },
    async onQSOComplete(_, ctx) { await refresh(ctx); },

    onDecodeAnnotations(rows, { operatorId, band, mode }) {
      const state = states.get(operatorId);
      if (!state || !digital(mode)) return [];
      const now = Date.now();
      const log = state.worked;
      const today = log && log.mode === mode && log.band === band && log.day === dayStart(now)
        ? log.calls : undefined;
      return rows.flatMap<DecodeAnnotation>(row => {
        const call = sender(row);
        if (!call || (!call.endsWith('WWA') && !activityCQ(row) && (state.seen.get(call) ?? 0) <= now - DAY)) return [];
        const worked = today?.has(call);
        const tag = state.display.showTag ? { label: 'WWA', tone: 'secondary' as const } : undefined;
        if (state.display.rainbowSuffix && worked === false && row.messageId) {
          const style = { color: 'rainbow', fontWeight: 'bold' } as const;
          const decorations: DecodeDecoration[] = [];
          if (row.message.type === 'cq' && row.message.flag === 'WWA') decorations.push({ target: 'modifier', style });
          if (call.endsWith('WWA')) {
            const index = row.message.type === 'cq' && row.message.flag ? 2 : 1;
            const token = Array.from(row.rawMessage.matchAll(/\S+/g))[index];
            if (token?.[0].toUpperCase() === call) {
              const end = token.index! + call.length;
              decorations.push({ target: { start: end - 3, end }, style });
            }
          }
          if (decorations.length) return [{ ...tag, worked, messageId: row.messageId, decorations }];
        }
        return tag || worked !== undefined ? [{ ...tag, worked, callsign: call }] : [];
      });
    },

    async onAutoCallCandidate(slot, rows, ctx) {
      const op = ctx.operator;
      const idle = () => ctx.config.autoCall === true && ctx.radio.isConnected && !op.isTransmitting
        && op.automation?.currentState === 'TX6' && !op.automation.context?.targetCallsign;
      if (!idle() || !digital(slot.mode) || slot.mode !== ctx.radio.mode.descriptor.name || !Number.isFinite(slot.startMs)) return null;
      const targets = rows.filter(row => activityCQ(row) && row.timestamp + ctx.radio.mode.descriptor.slotMs === slot.startMs);
      if (!targets.length) return null;
      const log = await refresh(ctx, slot.startMs);
      if (!log || !idle()) return null;
      const own = new Set([normalize(op.callsign), ...op.getOtherOperators().map(o => normalize(o.callsign))]);
      for (const row of targets) {
        const callsign = activityCQ(row)!;
        if (own.has(callsign) || log.calls.has(callsign) || op.isTargetBeingWorkedByOthers(callsign)) continue;
        return {
          callsign, priority: PRIORITY,
          lastMessage: { slotInfo: slot, message: { message: row.rawMessage, freq: row.df, dt: row.dt, snr: row.snr } },
        };
      }
      return null;
    },
  },
};
