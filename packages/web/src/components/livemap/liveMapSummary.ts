import { calculateGridDistance, FT8MessageParser } from '@tx5dr/core';
import type { OperatorStatus, SlotPack } from '@tx5dr/contracts';

/** What the main window already knows of what the live map shows, for its button's card. */
export interface LatestSlotSummary {
  startMs: number;
  /** Stations decoded: distinct callsigns, plus each decode whose sender is unknown. */
  stations: number;
  /** Farthest station with a grid, when the station's own grid is known. */
  farthest: { callsign: string; km: number } | null;
  /** Stations in a DXCC entity not worked before. */
  newDxcc: number;
}

export interface QsoInProgress {
  operatorId: string;
  myCall: string;
  targetCall: string;
  /** Current step, such as TX3. */
  step: string | null;
  transmitting: boolean;
}

/** TX echoes carry the sentinel SNR or the operator that sent them. */
function isReceived(frame: SlotPack['frames'][number]): boolean {
  return frame.snr !== -999 && !frame.operatorId;
}

/** The most recent slot with anything heard in it. */
export function summarizeLatestSlot(slotPacks: readonly SlotPack[], myGrid: string | null | undefined): LatestSlotSummary | null {
  let latest: SlotPack | null = null;
  for (const pack of slotPacks) {
    if (!pack.frames.some(isReceived)) continue;
    if (!latest || pack.startMs > latest.startMs) latest = pack;
  }
  if (!latest) return null;

  const callsigns = new Set<string>();
  let unknownSenders = 0;
  const newDxcc = new Set<string>();
  let farthest: LatestSlotSummary['farthest'] = null;
  for (const frame of latest.frames) {
    if (!isReceived(frame)) continue;
    const analysis = frame.logbookAnalysis;
    // The logbook analysis names the sender; without it, only a reliably decoded one counts.
    const callsign = analysis?.callsign ?? FT8MessageParser.parseDecodedSenderCallsign(frame.message);
    if (!callsign) {
      unknownSenders += 1;
      continue;
    }
    callsigns.add(callsign);
    if (analysis?.isNewDxccEntity) newDxcc.add(callsign);
    if (myGrid && analysis?.grid) {
      const km = calculateGridDistance(myGrid, analysis.grid);
      if (km !== null && (!farthest || km > farthest.km)) farthest = { callsign, km: Math.round(km) };
    }
  }
  return { startMs: latest.startMs, stations: callsigns.size + unknownSenders, farthest, newDxcc: newDxcc.size };
}

/** Operators working someone right now, each with its target and step. */
export function listQsosInProgress(operators: readonly OperatorStatus[]): QsoInProgress[] {
  return operators
    .filter((operator) => operator.isActive && operator.context.targetCall)
    .map((operator) => ({
      operatorId: operator.id,
      myCall: operator.context.myCall,
      targetCall: operator.context.targetCall,
      step: operator.currentSlot ?? operator.strategy.state ?? null,
      transmitting: Boolean(operator.isInActivePTT),
    }));
}
