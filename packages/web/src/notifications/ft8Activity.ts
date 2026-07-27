import type { OperatorStatus, PTTStatus, SlotPack } from '@tx5dr/contracts';
import { getBandFromFrequency } from '@tx5dr/core';
import { formatFrequencyMHz } from '@tx5dr/core';

export interface Snapshot {
  phase: 'cq' | 'listen' | 'call' | 'wait' | 'reply' | 'report' | 'closing' | 'logged' | 'failed' | 'unknown';
  tx: boolean;
  call: string;
  label: string;
  message: string;
  frequency: string;
  deadline: number;
  decoded?: string;
}
export interface Notice { operatorId: string; phase: 'reply' | 'logged'; call: string; message: string }

// SlotPack frames are already deduplicated. Later passes replace the same pack.
export function countSlotDecodes(packs: readonly SlotPack[], startMs: number): number {
  for (let i = packs.length - 1; i >= 0; i--) {
    const pack = packs[i];
    if (pack.startMs === startMs) {
      return pack.frames.filter(frame => frame.snr !== -999 && !frame.operatorId && frame.message.trim()).length;
    }
  }
  return 0;
}

export function projectFt8(op: OperatorStatus, ptt: PTTStatus, hz: number | null, slotStart: number | undefined,
  notice?: Notice): Snapshot | null {
  const target = op.context.targetCall.trim().toUpperCase();
  const band = hz ? getBandFromFrequency(hz) : 'Unknown';
  const call = target || (band === 'Unknown' ? op.context.myCall : band);
  const frequency = hz ? `${formatFrequencyMHz(hz)} MHz` : '';
  const deadline = slotStart ? slotStart + 15000 : 0;
  const base = { call, frequency, deadline, tx: false, message: op.context.myCall };
  const owns = ptt.operatorIds.includes(op.id) || (!ptt.operatorIds.length && op.isInActivePTT === true);
  const tx = ptt.isTransmitting && owns && (!ptt.source || ptt.source === 'digital')
    && (!ptt.phase || ptt.phase === 'on_air' || ptt.phase === 'draining');
  const line = op.currentTransmissions?.[0]?.text.trim() || op.slots?.[op.currentSlot as keyof NonNullable<OperatorStatus['slots']>]?.trim() || '';
  const token = line.split(/\s+/).pop() || '';
  if (tx) {
    const active = { ...base, tx, message: line || op.context.myCall };
    if (/^CQ\b/.test(line) || (!line && op.currentSlot === 'TX6')) return { ...active, phase: 'cq', label: 'CQ' };
    if (/^(RR73|RRR|73)$/.test(token)) return { ...active, phase: 'closing', label: token };
    if (/^R?[+-]\d{2}$/.test(token)) return { ...active, phase: 'report', label: token };
    return { ...active, phase: 'call', label: 'TX' };
  }
  if (['failed', 'uncertain'].includes(op.qsoPersistence?.state ?? '')) {
    return { ...base, phase: 'failed', label: 'LOG?', deadline: 0 };
  }
  if (ptt.phase === 'unknown' || ptt.isTransmitting) {
    return op.isTransmitting ? { ...base, phase: 'unknown', label: 'PTT?', deadline: 0 } : null;
  }
  if (notice?.operatorId === op.id && (notice.phase === 'logged' || (op.isTransmitting && (!target || target === notice.call)))) {
    return { ...base, phase: notice.phase, label: notice.phase === 'logged' ? 'LOG' : 'RX',
      call: notice.call, message: notice.message, deadline: notice.phase === 'logged' ? 0 : deadline };
  }
  if (!op.isTransmitting) return null;
  return target ? { ...base, phase: 'wait', label: 'RX' } : { ...base, phase: 'listen', label: 'CQ' };
}
