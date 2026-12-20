import { createLogger } from '../utils/logger.js';
import { RadioError } from '../utils/errors/RadioError.js';
import { openSerialControlLines, type SerialControlLines } from './serialControlLines.js';

const logger = createLogger('PttHardware');

/** 独立 PTT 硬件。用于无 CAT 电台 profile 的 DTR/RTS 控制。 */
export class PttHardware {
  private lines: SerialControlLines | null = null;
  private active = false;

  constructor(
    private readonly path: string,
    private readonly method: 'dtr' | 'rts',
  ) {}

  async open(): Promise<void> {
    if (this.lines) return;
    let lines: SerialControlLines;
    try {
      lines = await openSerialControlLines(this.path, { feature: 'ptt' });
    } catch (error) {
      if (error instanceof RadioError) throw error;
      throw new Error(`Failed to open PTT port ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      await this.write(lines, false);
    } catch (error) {
      await lines.close();
      throw new Error(`Failed to open PTT port ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.lines = lines;
    logger.info(`PTT hardware opened on ${this.path} (${this.method.toUpperCase()})`);
  }

  async set(enabled: boolean): Promise<void> {
    if (!this.lines) return;
    await this.write(this.lines, enabled);
    this.active = enabled;
  }

  async close(): Promise<void> {
    const lines = this.lines;
    if (!lines) return;
    try { await this.write(lines, false); } catch (error) {
      logger.warn(`Failed to release PTT ${this.method.toUpperCase()} on ${this.path}`, { error: error instanceof Error ? error.message : String(error) });
    }
    await lines.close();
    this.lines = null;
    this.active = false;
  }

  /** The unused line always stays low. */
  private async write(lines: SerialControlLines, enabled: boolean): Promise<void> {
    await lines.set({
      dtr: this.method === 'dtr' && enabled,
      rts: this.method === 'rts' && enabled,
    });
  }
}
