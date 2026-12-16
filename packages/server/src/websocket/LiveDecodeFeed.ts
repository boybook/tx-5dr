import { FT8MessageParser, gridToCoordinates, resolveDXCCEntity } from '@tx5dr/core';
import type {
  LiveDecode,
  LiveDecodesUpdate,
  LiveLocation,
  LogbookAnalysis,
  SlotPack,
} from '@tx5dr/contracts';

/** Receive slots kept for a newly opened map: two FT8/FT4 cycles. */
export const LIVE_RECENT_SLOTS = 4;

export interface LiveDecodeFeedDeps {
  /** Frames analysed against an operator's logbook (worked before, new DXCC, ...). */
  projectSlotPack(slotPack: SlotPack, operatorId: string): Promise<SlotPack>;
  /** The logbook an operator writes to; operators sharing one are analysed once. */
  getOperatorLogBookId(operatorId: string): string | null;
  /** Every operator callsign of the station: their own transmissions are not "heard". */
  getStationCallsigns(): string[];
  getActiveSlotPacks(): SlotPack[];
  /** The last locator a station sent (CQ or call) in recent slots, to place it when it is only addressed. */
  resolveGrid?(callsign: string): string | undefined;
}

/**
 * Where a station is drawn: its locator when known, otherwise the centre of
 * its DXCC entity, marked approximate.
 */
export function locateLiveStation(callsign: string, grid?: string): LiveLocation | undefined {
  const gridCoordinates = grid ? gridToCoordinates(grid) : null;
  if (gridCoordinates) {
    return { lat: gridCoordinates.lat, lng: gridCoordinates.lon, precision: 'grid' };
  }
  const entity = resolveDXCCEntity(callsign).entity;
  if (entity && Number.isFinite(entity.latitude) && Number.isFinite(entity.longitude)) {
    // CTY data gives longitude positive to the west.
    return { lat: entity.latitude as number, lng: -(entity.longitude as number), precision: 'entity' };
  }
  return undefined;
}

/** A heard station with the analysis of the slot pack it was read from. */
export interface HeardStation {
  decode: LiveDecode;
  analysis?: LogbookAnalysis;
}

/**
 * Heard stations of one slot; own transmissions and unparsable frames are left
 * out. An addressed station is placed by the locator it last sent
 * (`resolveGrid`), else by its callsign.
 */
export function buildHeardStations(
  slotPack: SlotPack,
  ownCallsigns: ReadonlySet<string>,
  resolveGrid?: (callsign: string) => string | undefined,
): HeardStation[] {
  const byCallsign = new Map<string, HeardStation>();
  // A pile-up calls one station many times in a slot: place it once.
  const targetLocations = new Map<string, LiveLocation | undefined>();
  const locateTarget = (target: string): LiveLocation | undefined => {
    if (!targetLocations.has(target)) targetLocations.set(target, locateLiveStation(target, resolveGrid?.(target)));
    return targetLocations.get(target);
  };
  for (const frame of slotPack.frames) {
    // -999 marks this station's own transmitted frames.
    if (frame.snr === -999) continue;
    let parsed: ReturnType<typeof FT8MessageParser.parseMessage>;
    try {
      parsed = FT8MessageParser.parseMessage(frame.message);
    } catch {
      continue;
    }
    const callsign = 'senderCallsign' in parsed && typeof parsed.senderCallsign === 'string'
      ? parsed.senderCallsign.toUpperCase()
      : undefined;
    if (!callsign || ownCallsigns.has(callsign)) continue;

    const messageGrid = 'grid' in parsed && typeof parsed.grid === 'string' ? parsed.grid : undefined;
    const grid = frame.logbookAnalysis?.grid ?? messageGrid;
    const targetCallsign = 'targetCallsign' in parsed && typeof parsed.targetCallsign === 'string'
      ? parsed.targetCallsign.toUpperCase()
      : undefined;
    // One entry per station and slot; a later decode window wins.
    byCallsign.set(callsign, {
      decode: {
        callsign,
        message: frame.message,
        messageType: parsed.type,
        targetCallsign,
        // The grid in a message is the sender's, never the addressed station's.
        targetLocation: targetCallsign ? locateTarget(targetCallsign) : undefined,
        snr: frame.snr,
        dt: frame.dt,
        freq: frame.freq,
        location: locateLiveStation(callsign, grid),
      },
      analysis: frame.logbookAnalysis,
    });
  }
  return Array.from(byCallsign.values());
}

/** Turns receive slots into live map updates. */
export class LiveDecodeFeed {
  constructor(private readonly deps: LiveDecodeFeedDeps) {}

  /**
   * One slot for a set of operators: heard stations once, each with its
   * analysis against every given operator's logbook. Operators sharing a
   * logbook are analysed once; without operators the stations still show.
   */
  async buildUpdate(slotPack: SlotPack, operatorIds: readonly string[]): Promise<LiveDecodesUpdate> {
    const groups = new Map<string, string[]>();
    for (const operatorId of operatorIds) {
      const key = this.deps.getOperatorLogBookId(operatorId) ?? `operator:${operatorId}`;
      const group = groups.get(key) ?? [];
      group.push(operatorId);
      groups.set(key, group);
    }
    const ownCallsigns = new Set(this.deps.getStationCallsigns().map(call => call.toUpperCase()));

    const analysed = await Promise.all(Array.from(groups.values(), async (group) => ({
      operatorIds: group,
      stations: buildHeardStations(await this.deps.projectSlotPack(slotPack, group[0]), ownCallsigns, this.deps.resolveGrid),
    })));
    // Without an operator, use only received frames and on-air locators, never
    // logbook enrichment or the station's private callsign tracker.
    const stations = analysed[0]?.stations ?? buildHeardStations({
      ...slotPack,
      frames: slotPack.frames.filter(frame => !frame.operatorId).map(frame => ({ ...frame, logbookAnalysis: undefined })),
    }, ownCallsigns);
    const decodes = stations.map(station => ({ ...station.decode }));
    const byCallsign = new Map(decodes.map(decode => [decode.callsign, decode]));
    for (const group of analysed) {
      for (const { decode, analysis } of group.stations) {
        const target = byCallsign.get(decode.callsign);
        if (!target || !analysis) continue;
        target.analysisByOperator ??= {};
        for (const operatorId of group.operatorIds) {
          target.analysisByOperator[operatorId] = analysis;
        }
        // An analysed grid may place a station the raw frame could not.
        if (target.location?.precision !== 'grid' && decode.location?.precision === 'grid') {
          target.location = decode.location;
        }
      }
    }
    return {
      slotId: slotPack.slotId,
      slotStartMs: slotPack.startMs,
      slotMs: Math.max(1, slotPack.endMs - slotPack.startMs),
      mode: slotPack.frequencyContext?.mode,
      band: slotPack.frequencyContext?.band,
      frequency: slotPack.frequencyContext?.frequency,
      decodes,
    };
  }

  /** The latest receive slots with decodes, oldest first, for a map that just connected. */
  getRecentSlotPacks(): SlotPack[] {
    return this.deps.getActiveSlotPacks()
      .filter(slotPack => slotPack.frames.some(frame => frame.snr !== -999))
      .sort((left, right) => left.startMs - right.startMs)
      .slice(-LIVE_RECENT_SLOTS);
  }
}
