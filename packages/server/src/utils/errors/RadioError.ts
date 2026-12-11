/**
 * RadioError - 统一错误类型
 *
 * 提供分类的错误代码和用户友好的错误消息
 * 用于在整个系统中统一错误处理
 */

/**
 * 错误代码枚举
 */
export enum RadioErrorCode {
  // 连接错误 (1xxx)
  CONNECTION_FAILED = 'CONNECTION_FAILED',
  CONNECTION_TIMEOUT = 'CONNECTION_TIMEOUT',
  CONNECTION_LOST = 'CONNECTION_LOST',
  RECONNECT_FAILED = 'RECONNECT_FAILED',
  RECONNECT_MAX_ATTEMPTS = 'RECONNECT_MAX_ATTEMPTS',

  // 配置错误 (2xxx)
  INVALID_CONFIG = 'INVALID_CONFIG',
  MISSING_CONFIG = 'MISSING_CONFIG',
  UNSUPPORTED_MODE = 'UNSUPPORTED_MODE',
  AUTH_FAILED = 'AUTH_FAILED',

  // 硬件错误 (3xxx)
  DEVICE_NOT_FOUND = 'DEVICE_NOT_FOUND',
  DEVICE_BUSY = 'DEVICE_BUSY',
  DEVICE_ERROR = 'DEVICE_ERROR',
  AUDIO_DEVICE_ERROR = 'AUDIO_DEVICE_ERROR',

  // 操作错误 (4xxx)
  INVALID_OPERATION = 'INVALID_OPERATION',
  OPERATION_TIMEOUT = 'OPERATION_TIMEOUT',
  OPERATION_CANCELLED = 'OPERATION_CANCELLED',
  PTT_ACTIVATION_FAILED = 'PTT_ACTIVATION_FAILED',
  PTT_RELEASE_FAILED = 'PTT_RELEASE_FAILED',

  // 状态错误 (5xxx)
  INVALID_STATE = 'INVALID_STATE',
  NOT_INITIALIZED = 'NOT_INITIALIZED',
  ALREADY_RUNNING = 'ALREADY_RUNNING',
  NOT_RUNNING = 'NOT_RUNNING',

  // 资源错误 (6xxx)
  RESOURCE_UNAVAILABLE = 'RESOURCE_UNAVAILABLE',
  RESOURCE_CLEANUP_FAILED = 'RESOURCE_CLEANUP_FAILED',

  // Logbook persistence errors
  LOGBOOK_LOADING = 'LOGBOOK_LOADING',
  LOGBOOK_READ_ONLY = 'LOGBOOK_READ_ONLY',
  LOGBOOK_UNAVAILABLE = 'LOGBOOK_UNAVAILABLE',
  LOGBOOK_WRITE_FAILED = 'LOGBOOK_WRITE_FAILED',
  LOGBOOK_WRITE_STATE_UNCERTAIN = 'LOGBOOK_WRITE_STATE_UNCERTAIN',
  LOGBOOK_UNSAVED_QSO_NOT_FOUND = 'LOGBOOK_UNSAVED_QSO_NOT_FOUND',
  LOGBOOK_BACKUP_FAILED = 'LOGBOOK_BACKUP_FAILED',
  LOGBOOK_BACKUP_UNAVAILABLE = 'LOGBOOK_BACKUP_UNAVAILABLE',
  LOGBOOK_BACKUP_CHANGED = 'LOGBOOK_BACKUP_CHANGED',
  LOGBOOK_MAINTENANCE = 'LOGBOOK_MAINTENANCE',
  LOGBOOK_REVISION_CONFLICT = 'LOGBOOK_REVISION_CONFLICT',
  LOGBOOK_REVISION_MISMATCH = 'LOGBOOK_REVISION_MISMATCH',
  LOGBOOK_RESTORE_PRECONDITION_FAILED = 'LOGBOOK_RESTORE_PRECONDITION_FAILED',
  LOGBOOK_PRECONDITION_REQUIRED = 'LOGBOOK_PRECONDITION_REQUIRED',
  LOGBOOK_IDEMPOTENCY_CONFLICT = 'LOGBOOK_IDEMPOTENCY_CONFLICT',

  // 网络错误 (7xxx)
  NETWORK_ERROR = 'NETWORK_ERROR',
  UDP_ERROR = 'UDP_ERROR',
  WEBSOCKET_ERROR = 'WEBSOCKET_ERROR',

  // 未知错误
  UNKNOWN_ERROR = 'UNKNOWN_ERROR',
}

/**
 * 错误级别
 */
export enum RadioErrorSeverity {
  /**
   * 致命错误 - 系统无法继续运行
   */
  CRITICAL = 'critical',

  /**
   * 错误 - 操作失败但系统可恢复
   */
  ERROR = 'error',

  /**
   * 警告 - 操作部分失败或使用降级方案
   */
  WARNING = 'warning',

  /**
   * 信息 - 仅供参考
   */
  INFO = 'info',
}

/**
 * RadioError 类
 */
export class RadioError extends Error {
  /**
   * 错误代码
   */
  public readonly code: RadioErrorCode;

  /**
   * 错误级别
   */
  public readonly severity: RadioErrorSeverity;

  /**
   * 用户友好的错误消息（英文，作为 userMessageKey 缺失时的兜底）
   */
  public readonly userMessage: string;

  /**
   * 前端 i18n 翻译键（可选）
   * 若提供，前端应优先用 t(userMessageKey, userMessageParams) 展示；否则回退 userMessage。
   * 格式示例：'radio:error.serialDeviceNotFound'
   */
  public readonly userMessageKey?: string;

  /**
   * i18n 参数（可选，与 userMessageKey 配合使用）
   */
  public readonly userMessageParams?: Record<string, string | number>;

  /**
   * 解决建议
   */
  public readonly suggestions: string[];

  /**
   * 原始错误
   */
  public readonly cause?: unknown;

  /**
   * 错误上下文（额外信息）
   */
  public readonly context?: Record<string, unknown>;

  /**
   * 时间戳
   */
  public readonly timestamp: number;

  constructor(options: {
    code: RadioErrorCode;
    message: string;
    userMessage?: string;
    userMessageKey?: string;
    userMessageParams?: Record<string, string | number>;
    severity?: RadioErrorSeverity;
    suggestions?: string[];
    cause?: unknown;
    context?: Record<string, unknown>;
  }) {
    super(options.message);

    this.name = 'RadioError';
    this.code = options.code;
    this.severity = options.severity || RadioErrorSeverity.ERROR;
    this.userMessage = options.userMessage || options.message;
    this.userMessageKey = options.userMessageKey;
    this.userMessageParams = options.userMessageParams;
    this.suggestions = options.suggestions || [];
    this.cause = options.cause;
    this.context = options.context;
    this.timestamp = Date.now();

    // 保持正确的原型链
    Object.setPrototypeOf(this, RadioError.prototype);
  }

  /**
   * 将普通错误转换为 RadioError
   */
  static from(error: unknown, code?: RadioErrorCode): RadioError {
    if (error instanceof RadioError) {
      return error;
    }

    if (error instanceof Error) {
      return new RadioError({
        code: code || RadioErrorCode.UNKNOWN_ERROR,
        message: error.message,
        cause: error,
      });
    }

    return new RadioError({
      code: code || RadioErrorCode.UNKNOWN_ERROR,
      message: String(error),
      cause: error,
    });
  }

  /**
   * 创建连接失败错误
   */
  static connectionFailed(message: string, cause?: unknown): RadioError {
    return new RadioError({
      code: RadioErrorCode.CONNECTION_FAILED,
      message: `Connection failed: ${message}`,
      userMessage: 'Unable to connect to radio',
      severity: RadioErrorSeverity.ERROR,
      suggestions: [
        'Check if the radio is powered on',
        'Check network connection',
        'Check if configuration is correct',
        'Try restarting the radio',
      ],
      cause,
    });
  }

  /**
   * 创建设备未找到错误
   */
  static deviceNotFound(deviceName: string): RadioError {
    return new RadioError({
      code: RadioErrorCode.DEVICE_NOT_FOUND,
      message: `Device not found: ${deviceName}`,
      userMessage: `Audio device "${deviceName}" not found`,
      severity: RadioErrorSeverity.ERROR,
      suggestions: [
        'Check if the device is connected',
        'Refresh the device list',
        'Select another available device',
      ],
      context: { deviceName },
    });
  }

  /**
   * 创建状态无效错误
   */
  static invalidState(
    operation: string,
    currentState: string,
    expectedState: string
  ): RadioError {
    return new RadioError({
      code: RadioErrorCode.INVALID_STATE,
      message: `Invalid state: expected ${expectedState} when executing ${operation}, current state is ${currentState}`,
      userMessage: `The current state does not allow this operation`,
      severity: RadioErrorSeverity.WARNING,
      context: { operation, currentState, expectedState },
    });
  }

  /**
   * 创建重连达到最大次数错误
   */
  static reconnectMaxAttempts(maxAttempts: number): RadioError {
    return new RadioError({
      code: RadioErrorCode.RECONNECT_MAX_ATTEMPTS,
      message: `Reconnect failed: maximum retry attempts reached (${maxAttempts})`,
      userMessage: `Unable to reconnect to radio (tried ${maxAttempts} times)`,
      severity: RadioErrorSeverity.CRITICAL,
      suggestions: [
        'Check if the radio is working normally',
        'Check network connection',
        'Try manually restarting the system',
        'Contact technical support',
      ],
      context: { maxAttempts },
    });
  }

  /**
   * 创建音频设备错误
   */
  static audioDeviceError(message: string, cause?: unknown): RadioError {
    return new RadioError({
      code: RadioErrorCode.AUDIO_DEVICE_ERROR,
      message: `Audio device error: ${message}`,
      userMessage: 'Audio device operation failed',
      severity: RadioErrorSeverity.ERROR,
      suggestions: [
        'Check if the audio device is available',
        'Try selecting another device',
        'Restart the application',
      ],
      cause,
    });
  }

  /**
   * 创建 PTT 激活失败错误
   */
  static pttActivationFailed(reason: string, cause?: unknown): RadioError {
    return new RadioError({
      code: RadioErrorCode.PTT_ACTIVATION_FAILED,
      message: `PTT activation failed: ${reason}`,
      userMessage: 'Unable to activate transmission (PTT)',
      userMessageKey: 'radio:error.pttActivationFailed',
      severity: RadioErrorSeverity.ERROR,
      suggestions: [
        'Check radio connection',
        'Confirm the radio is not occupied by another program',
        'Check PTT configuration',
      ],
      cause,
    });
  }

  /**
   * Transmission is held by a fault that an operator has not acknowledged yet.
   */
  static transmitHeld(reason: string): RadioError {
    return new RadioError({
      code: RadioErrorCode.INVALID_STATE,
      message: `Transmission is held: ${reason}`,
      userMessage: 'Transmission is locked after a transmit fault. Review and acknowledge it in the radio panel first.',
      userMessageKey: 'radio:txFault.transmitHeld',
      severity: RadioErrorSeverity.WARNING,
      context: { transmitHeld: true },
    });
  }

  /**
   * The PTT-off command did not complete, so the software can no longer
   * confirm that the radio has stopped transmitting.
   */
  static pttReleaseFailed(reason: string, cause?: unknown): RadioError {
    return new RadioError({
      code: RadioErrorCode.PTT_RELEASE_FAILED,
      message: `PTT release failed: ${reason}`,
      userMessage: 'Could not confirm that the radio stopped transmitting (PTT release failed)',
      userMessageKey: 'radio:error.pttReleaseFailed',
      severity: RadioErrorSeverity.CRITICAL,
      suggestions: [
        'radio:error.suggestion.checkRadioStillTransmitting',
        'radio:error.suggestion.checkRfFeedback',
        'radio:error.suggestion.reconnectUsb',
      ],
      cause,
    });
  }

  /**
   * 转换为 JSON
   */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      userMessage: this.userMessage,
      userMessageKey: this.userMessageKey,
      userMessageParams: this.userMessageParams,
      severity: this.severity,
      suggestions: this.suggestions,
      context: this.context,
      timestamp: this.timestamp,
      cause: this.cause instanceof Error
        ? {
            name: this.cause.name,
            message: this.cause.message,
          }
        : this.cause,
    };
  }

  /**
   * 转换为字符串
   */
  toString(): string {
    return `[${this.code}] ${this.message}`;
  }
}
