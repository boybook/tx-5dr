import type {
  DecodeAnnotation, DecodeBadge, DecodeFrameStyle, DecodeRowStyle, DecodeTarget, FrameMessage,
} from '@tx5dr/contracts';
import type { AnnotatableDecode } from '@tx5dr/plugin-api';

type Span = NonNullable<DecodeFrameStyle['spans']>[number];
export type Projection = Pick<FrameMessage, 'decodeStyle' | 'decodeAnnotations'>;

/** Resolve only tokens actually present in this frame, never a cached grid or inferred identity. */
function fields({ rawMessage, message }: AnnotatableDecode) {
  const tokens = Array.from(rawMessage.matchAll(/\S+/g));
  const ranges = new Map<string, Span['range']>();
  function mark(name: string, index: number, expected?: string) {
    const token = tokens[index];
    if (!token || !expected || token[0].replace(/^<|>$/g, '').toUpperCase() !== expected.toUpperCase()) return;
    ranges.set(name, { start: token.index!, end: token.index! + token[0].length });
  }
  const cq = message.type === 'cq';
  const from = cq && message.flag ? 2 : 1;
  if (cq) {
    mark('cq', 0, 'CQ');
    mark('modifier', 1, message.flag);
  } else if ('targetCallsign' in message) mark('target', 0, message.targetCallsign);
  if ('senderCallsign' in message) mark('sender', from, message.senderCallsign);
  if ('grid' in message) mark('grid', from + 1, message.grid);
  const report = tokens[from + 1]?.[0];
  if ('report' in message && report && /^R?[+-]?\d{1,2}$/i.test(report)
      && Number(report.replace(/^R/i, '')) === message.report) mark('report', from + 1, report);
  ranges.set('message', { start: 0, end: rawMessage.length });
  return ranges;
}

function resolveRow(input: AnnotatableDecode, callsign: string, rules: DecodeAnnotation[]): Projection {
  const tags: DecodeBadge[] = [];
  let row: DecodeRowStyle | undefined;
  const spans: Span[] = [];
  const cuts = new Set([0, input.rawMessage.length]);
  let positions: ReturnType<typeof fields> | undefined;
  let worked: boolean | undefined;
  function locate(target: DecodeTarget) {
    if (typeof target === 'string') return (positions ??= fields(input)).get(target);
    if (target.end > input.rawMessage.length) return;
    // UTF-16 boundaries must not split a surrogate pair.
    if ([target.start, target.end].some(i => /[\uDC00-\uDFFF]/.test(input.rawMessage.charAt(i)))) return;
    return target;
  }

  // Strongest first. Each property has its own winner, including explicit false.
  for (const rule of rules) {
    worked ??= rule.worked;
    if (rule.row) row = { ...rule.row, ...row };
    const labels = rule.tags ?? (rule.label ? [{ text: rule.label, tone: rule.tone }] : []);
    for (const { text, ...tag } of labels) {
      if (tags.length === 2 || tags.some(t => t.label === text)) continue;
      tags.push({ ...tag, label: text, callsign, pluginName: rule.pluginName, priority: rule.priority });
    }
    for (const { target, style } of rule.decorations ?? []) {
      const range = locate(target);
      if (!range || range.end <= range.start || spans.length >= 32) continue;
      const size = cuts.size + Number(!cuts.has(range.start)) + Number(!cuts.has(range.end));
      if (size > 33) continue;
      cuts.add(range.start);
      cuts.add(range.end);
      spans.push({ range, style });
    }
  }
  const result: Projection = {};
  if (tags.length) result.decodeAnnotations = tags;
  if (worked !== undefined || spans.length || row) {
    result.decodeStyle = { worked, row, spans: spans.length ? spans : undefined };
  }
  return result;
}

export function projectDecodeAnnotations(messages: AnnotatableDecode[], rules: DecodeAnnotation[]) {
  const result = new Map<string, Projection>();
  if (!rules.length) return result;
  rules.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)
    || (a.pluginName! < b.pluginName! ? -1 : a.pluginName! > b.pluginName! ? 1 : 0));
  for (const input of messages) {
    const msg = input.message;
    const call = 'senderCallsign' in msg && msg.senderCallsign?.trim().toUpperCase();
    if (!call) continue;
    const matching = rules.filter(r => r.messageId === input.messageId || r.callsign === call);
    if (matching.length) result.set(input.messageId, resolveRow(input, call, matching));
  }
  return result;
}
