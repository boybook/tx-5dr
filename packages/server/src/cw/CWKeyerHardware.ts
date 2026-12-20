import type { CWKeyActiveLevel } from '@tx5dr/contracts';
import { createLogger } from '../utils/logger.js';
import { RadioError } from '../utils/errors/RadioError.js';
import { openSerialControlLines, type SerialControlLines } from '../radio/serialControlLines.js';

const logger = createLogger('CWKeyerHardware');

/**
 * CW 键控硬件层 — 直接通过串口 DTR/RTS 引脚控制电台 CW KEY 输入。
 *
 * 不走 Hamlib PTT 路径，直接操作引脚电平，确保莫尔斯时序精度
 * （20 WPM 时点长约 60ms，要求毫秒级响应）。桌面端用 node-serialport，
 * Android 桥接串口经 App 的线控通道（见 serialControlLines）。
 */
export class CWKeyerHardware {
  private port: SerialControlLines | null = null;
  private readonly portPath: string;
  private readonly method: 'dtr' | 'rts';
  private readonly activeLevel: CWKeyActiveLevel;
  private _isKeyDown = false;
  private _open = false;

  constructor(portPath: string, method: 'dtr' | 'rts', activeLevel: CWKeyActiveLevel = 'high') {
    this.portPath = portPath;
    this.method = method;
    this.activeLevel = activeLevel;
  }

  get isOpen(): boolean {
    return this._open;
  }

  get isKeyDown(): boolean {
    return this._isKeyDown;
  }

  /**
   * 打开串口（仅用于引脚控制，不进行数据收发）
   */
  async open(): Promise<void> {
    if (this._open) {
      return;
    }

    try {
      this.port = await openSerialControlLines(this.portPath, { feature: 'cwKey' });
    } catch (error) {
      if (error instanceof RadioError) throw error;
      throw new Error(`Failed to open CW key port ${this.portPath}: ${this.formatError(error)}`);
    }

    try {
      await this.resetControlLines();
    } catch (error) {
      await this.closePortBestEffort(this.port);
      throw new Error(`Failed to reset CW key port ${this.portPath}: ${this.formatError(error)}`);
    }

    this._open = true;
    logger.info(`CW keyer hardware opened on ${this.portPath} (${this.method}, active ${this.activeLevel})`);
  }

  /**
   * 键控按下（按配置的有效电平驱动引脚）
   */
  async keyDown(): Promise<void> {
    if (!this._open || this._isKeyDown) {
      return;
    }
    // A failed write may still have asserted the line. Allow the owner to
    // compensate with an explicit key-up even on an unconfirmed key-down.
    this._isKeyDown = true;
    await this.setPin(true);
  }

  /**
   * 键控释放（按配置的空闲电平驱动引脚）
   */
  async keyUp(): Promise<void> {
    if (!this._open || !this._isKeyDown) {
      return;
    }
    await this.setPin(false);
    this._isKeyDown = false;
  }

  /**
   * 关闭串口
   */
  async close(): Promise<void> {
    if (!this._open || !this.port) {
      return;
    }

    // 确保所有控制线释放，覆盖 Linux open() 后默认拉高 DTR/RTS 的情况。
    try {
      await this.resetControlLines();
    } catch (error) {
      logger.warn(`Failed to reset CW keyer control lines before close on ${this.portPath}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    this._isKeyDown = false;

    const port = this.port;
    this.port = null;
    this._open = false;

    await port.close();

    logger.info(`CW keyer hardware closed on ${this.portPath}`);
  }

  private async resetControlLines(): Promise<void> {
    try {
      await this.writeControlLines(false);
      return;
    } catch (firstError) {
      logger.warn(`Failed to reset CW keyer control lines on ${this.portPath}; retrying once`, {
        error: this.formatError(firstError),
        method: this.method,
        activeLevel: this.activeLevel,
      });
      try {
        await this.writeControlLines(false);
      } catch (retryError) {
        throw new Error(
          `Failed to release ${this.method.toUpperCase()} line after retry: `
          + `${this.formatError(retryError)} (first attempt: ${this.formatError(firstError)})`,
        );
      }
    }
  }

  private async setPin(keyDown: boolean): Promise<void> {
    await this.writeControlLines(keyDown);
  }

  private activePinState(): boolean {
    return this.activeLevel !== 'low';
  }

  private inactivePinState(): boolean {
    return !this.activePinState();
  }

  /**
   * Write DTR and RTS together. node-serialport's set() drives every modem
   * line on each call and fills omitted ones with defaults (DTR/RTS high), so
   * a partial write would assert the unused line and can hold some keying
   * interfaces in TX. The unused line always stays at the idle level, on every
   * platform.
   */
  private async writeControlLines(keyDown: boolean): Promise<void> {
    if (!this.port) {
      return;
    }
    const idle = this.inactivePinState();
    const signal = {
      dtr: this.method === 'dtr' && keyDown ? this.activePinState() : idle,
      rts: this.method === 'rts' && keyDown ? this.activePinState() : idle,
    };
    await this.port.set(signal);
  }

  private async closePortBestEffort(port: SerialControlLines | null): Promise<void> {
    if (!port) {
      return;
    }
    await port.close();
    if (this.port === port) {
      this.port = null;
    }
    this._open = false;
    this._isKeyDown = false;
  }

  private formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
