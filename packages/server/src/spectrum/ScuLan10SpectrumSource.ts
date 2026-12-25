import type { SpectrumFrame, SpectrumSourceAvailability } from '@tx5dr/contracts';
import { ScuLan10Connection } from '../radio/connections/ScuLan10Connection.js';
import { SCU_BINS, SCU_SPANS, readScopeRange } from '../radio/connections/scu-lan10/scope.js';
import { normalizeSpectrumFrame, RAW_SPECTRUM_LEVEL } from './spectrumUtils.js';
import type { RadioSpectrumSource, RadioSpectrumSourceProvider, RadioSpectrumSourceProviderContext } from './RadioSpectrumSource.js';

function availability(available: boolean): SpectrumSourceAvailability {
  return {
    kind: 'radio-sdr', supported: true, available, defaultSelected: false, manualSelection: true,
    sourceBinCount: SCU_BINS, displayBinCount: SCU_BINS, supportsWaterfall: true,
    frequencyRangeMode: 'absolute',
  };
}

export class ScuLan10SpectrumSource implements RadioSpectrumSource {
  readonly scope = { spans: SCU_SPANS };
  readonly spanController = {
    frameSpanScale: 1, preferFrameSpan: true,
    getSupportedSpans: async () => SCU_SPANS,
    getCurrentSpan: async () => null,
    setSpan: (spanHz: number) => this.key.setSpectrumSpan(spanHz),
  };
  private readonly pixels = new Int16Array(SCU_BINS);
  private listener?: (frame: SpectrumFrame) => void;

  constructor(readonly key: ScuLan10Connection) {}

  async getAvailability(): Promise<SpectrumSourceAvailability> { return availability(true); }

  async start(listener: (frame: SpectrumFrame) => void): Promise<void> {
    if (this.listener) return;
    this.listener = listener;
    // Select Center once per stream. Span and dial are in every scope frame.
    await this.key.configureSpectrumDisplay({ mode: 'center' });
    if (this.listener !== listener) return;
    let nextFrameAt = 0;
    this.key.subscribeScope(payload => {
      const now = performance.now();
      if (now < nextFrameAt || this.listener !== listener) return;
      const frequencyRange = readScopeRange(payload);
      if (!frequencyRange) return;
      nextFrameAt = now + 50;
      for (let i = 0; i < SCU_BINS; i++) this.pixels[i] = 255 - payload[i];
      listener(normalizeSpectrumFrame({
        kind: 'radio-sdr', timestamp: Date.now(), frequencyRange,
        binaryData: { data: this.pixels, scale: 1, offset: 0 },
        meta: {
          radioModel: 'Yaesu SCU-LAN10', level: RAW_SPECTRUM_LEVEL,
          sourceBinCount: SCU_BINS, displayBinCount: SCU_BINS,
          centerFrequency: (frequencyRange.max + frequencyRange.min) / 2,
          spanHz: frequencyRange.max - frequencyRange.min,
        },
      }));
    });
  }

  async stop(): Promise<void> {
    this.listener = undefined;
    this.key.unsubscribeScope();
  }
}

export class ScuLan10SpectrumSourceProvider implements RadioSpectrumSourceProvider {
  private readonly sources = new WeakMap<ScuLan10Connection, ScuLan10SpectrumSource>();

  async resolve(context: RadioSpectrumSourceProviderContext) {
    if (context.config.type !== 'scu-lan10') return null;
    const connection = context.activeConnection;
    if (!context.connected || !(connection instanceof ScuLan10Connection)) {
      return { source: null, availability: availability(false) };
    }
    let source = this.sources.get(connection);
    if (!source) {
      source = new ScuLan10SpectrumSource(connection);
      this.sources.set(connection, source);
    }
    return { source, availability: await source.getAvailability() };
  }
}
