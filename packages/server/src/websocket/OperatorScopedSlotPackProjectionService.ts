import type { AnnotatableDecode } from '@tx5dr/plugin-api';
import { FT8MessageParser, LogbookOperationError, getBandFromFrequency } from '@tx5dr/core';
import type { FrameMessage, LogbookAnalysis, SlotPack } from '@tx5dr/contracts';
import { ConfigManager } from '../config/config-manager.js';
import type { LogManager } from '../log/LogManager.js';
import type { CallsignContextTracker } from '../slot/CallsignContextTracker.js';
import { createLogger } from '../utils/logger.js';
import type { PluginHookDispatcher } from '../plugin/PluginHookDispatcher.js';

type Sender = NonNullable<ReturnType<typeof FT8MessageParser.parseDecodedSender>>;

const logger = createLogger('OperatorScopedSlotPackProjectionService');

interface OperatorScopedSlotPackProjectionServiceDeps {
  callsignTracker: CallsignContextTracker;
  logManager: LogManager;
  pluginDispatcher?: Pick<PluginHookDispatcher, 'dispatchDecodeAnnotations'>;
}

interface FrameAnalysisFailure {
  message: string;
  error: unknown;
}

/**
 * One line per slot pack. A logbook that is unavailable or loading fails every
 * frame the same expected way, so it is summarized without stacks; only an
 * unexpected error keeps its stack, once.
 */
function logFrameAnalysisFailures(slotId: string, operatorId: string, failures: readonly FrameAnalysisFailure[]): void {
  const unexpected = failures.find(failure => !(failure.error instanceof LogbookOperationError));
  const codes = [...new Set(failures.map(failure => failure.error instanceof LogbookOperationError ? failure.error.code : 'UNEXPECTED'))];
  const summary = {
    slotId,
    operatorId,
    failedFrames: failures.length,
    codes,
    firstFrame: failures[0]?.message,
  };
  if (unexpected) {
    logger.warn(`frame logbook analysis failed ${JSON.stringify(summary)}`, unexpected.error);
  } else {
    const first = failures[0]?.error;
    logger.warn('frame logbook analysis skipped: logbook not readable', {
      ...summary,
      reason: first instanceof Error ? first.message : String(first),
    });
  }
}

export class OperatorScopedSlotPackProjectionService {
  constructor(private readonly deps: OperatorScopedSlotPackProjectionServiceDeps) {}

  async projectSlotPack(slotPack: SlotPack, operatorId: string | null): Promise<SlotPack> {
    const band = this.getSlotPackBand(slotPack);
    const failures: FrameAnalysisFailure[] = [];
    const frames: FrameMessage[] = slotPack.frames.map(({
      logbookAnalysis: _analysis, decodeAnnotations: _tags, decodeStyle: _style, ...frame
    }) => frame);
    const messages: AnnotatableDecode[] = [];
    if (operatorId) {
      await Promise.all(frames.map(async (frame, index) => {
        if (frame.snr === -999 || frame.operatorId) return;
        try {
          const sender = FT8MessageParser.parseDecodedSender(frame.message);
          if (!sender) return;
          const message: AnnotatableDecode | undefined = this.deps.pluginDispatcher ? {
            messageId: String(index), message: sender.parsed, rawMessage: frame.message,
            snr: frame.snr, dt: frame.dt, df: frame.freq, reliability: frame.reliability,
            slotId: slotPack.slotId, timestamp: slotPack.startMs,
            isPartialDecode: FT8MessageParser.rawContainsUndecodedCallsign(frame.message),
          } : undefined;
          if (message) messages.push(message);
          const analysis = await this.analyzeFrameForOperator(sender, operatorId, band);
          if (analysis) frame.logbookAnalysis = analysis;
          if (message) message.logbookAnalysis = analysis;
        } catch (error) {
          failures.push({ message: frame.message, error });
        }
      }));
      if (failures.length) logFrameAnalysisFailures(slotPack.slotId, operatorId, failures);
      if (this.deps.pluginDispatcher && messages.length) {
        const annotations = await this.deps.pluginDispatcher.dispatchDecodeAnnotations(
          operatorId, messages, band, slotPack.frequencyContext?.mode,
        );
        for (const [id, effects] of annotations) Object.assign(frames[Number(id)], effects);
      }
    }
    return {
      ...slotPack, frames, stats: { ...slotPack.stats },
      decodeHistory: slotPack.decodeHistory.map(entry => ({ ...entry })),
    };
  }

  private async analyzeFrameForOperator(
    sender: Sender,
    operatorId: string,
    band: string,
  ): Promise<LogbookAnalysis | undefined> {
    const { callsign } = sender;
    const grid = sender.grid || this.deps.callsignTracker.getGrid(callsign);
    const logBook = await this.deps.logManager.getOperatorLogBook(operatorId);
    if (!logBook) {
      return undefined;
    }

    const canAnalyzeGridByBand = Boolean(grid && band && band !== 'Unknown');
    const analysis = await logBook.provider.analyzeCallsign(callsign, grid, { band });

    return {
      isNewCallsign: analysis.isNewCallsign,
      isNewDxccEntity: analysis.isNewDxccEntity,
      isNewBandDxccEntity: analysis.isNewBandDxccEntity,
      isConfirmedDxcc: analysis.isConfirmedDxcc,
      isNewGrid: canAnalyzeGridByBand ? analysis.isNewGrid : undefined,
      callsign,
      grid,
      prefix: analysis.prefix,
      state: analysis.state,
      stateConfidence: analysis.stateConfidence,
      dxccId: analysis.dxccId,
      dxccEntity: analysis.dxccEntity,
      dxccStatus: analysis.dxccStatus,
    };
  }

  private getCurrentBand(): string {
    try {
      const last = ConfigManager.getInstance().getLastSelectedFrequency();
      if (last?.frequency && last.frequency > 1_000_000) {
        return getBandFromFrequency(last.frequency);
      }
    } catch (error) {
      logger.debug('Failed to resolve current band for slot pack projection', error);
    }

    return 'Unknown';
  }

  private getSlotPackBand(slotPack: SlotPack): string {
    const capturedBand = slotPack.frequencyContext?.band?.trim();
    if (capturedBand) return capturedBand;
    const capturedFrequency = slotPack.frequencyContext?.frequency;
    if (capturedFrequency && capturedFrequency > 1_000_000) {
      return getBandFromFrequency(capturedFrequency);
    }
    return this.getCurrentBand();
  }
}
