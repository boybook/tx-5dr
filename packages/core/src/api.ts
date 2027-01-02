import { createLogger } from './utils/logger.js';
import {
  IncompleteQsoListResponseSchema, IncompleteQsoDetailResponseSchema,
  IncompleteQsoPreviewResponseSchema, IncompleteQsoJobResponseSchema,
  IncompleteQsoHealthResponseSchema,
  IncompleteQsoCommitResponseSchema, IncompleteQsoDismissResponseSchema,
  IncompleteQsoRetrySyncResponseSchema,
  SelfShareTokenResponseSchema,
  StationIdentitySchema,
  CallsignAiProviderInfoSchema, CallsignAiResultSchema, CallsignAiSettingsSchema,
} from '@tx5dr/contracts';

const logger = createLogger('API');

import type {
  WriteCapabilityGroupPayload,
  HelloResponse,
  AudioDevicesResponse,
  AudioDeviceSettings,
  AudioDeviceSettingsResponse,
  AudioSettingsResolveRequest,
  AudioSettingsResolveResponse,
  SpectrumSettingsResponse,
  SpectrumSettingsUpdateRequest,
  TciSpectrumSettings,
  TciSpectrumSettingsResponse,
  ModeDescriptor,
  CreateRadioOperatorRequest,
  UpdateRadioOperatorRequest,
  RadioOperatorListResponse,
  RadioOperatorDetailResponse,
  RadioOperatorActionResponse,
  LogBookListResponse,
  LogBookDetailResponse,
  LogBookActionResponse,
  LogBookImportResponse,
  LogbookRecoveryRetryResponse,
  LogbookBackupStatusResponse,
  LogbookRestorePreflightResponse,
  LogbookUnsavedQsoRetryResponse,
  LogbookUnsavedQsoDiscardResponse,
  RestoreLogbookRequest,
  LogbookConditionalMutationHeaders,
  LogbookIdempotentMutationHeaders,
  CreateLogBookRequest,
  LogBookQSOQueryOptions,
  LogBookWorkedGridQuery,
  LogBookWorkedGridResponse,
  LogBookExportOptions,
  QSORecord,
  UpdateQSORequest,
  CreateQSORequest,
  QSOActionResponse,
  IncompleteQsoQuery,
  IncompleteQsoSelection,
  TunerCapabilities,
  TunerStatus,
  RadioConfigResponse,
  UpdateRadioConfigResponse,
  SupportedRigsResponse,
  RigConfigSchemaResponse,
  SerialPortsResponse,
  TestResponse,
  RadioStatusResponse,
  FrequencyListResponse,
  LastFrequencyResponse,
  SetFrequencyResponse,
  SetRadioFrequencyRequest,
  SetDdsFrequencyResponse,
  HamlibConfig,
  PSKReporterConfig,
  PSKReporterReceptionConfig,
  PSKReporterStatus,
  CallsignAiSettings,
  UpdateCallsignAiSettingsRequest,
  ProfileListResponse,
  ProfileActionResponse,
  ActivateProfileResponse,
  CreateProfileRequest,
  UpdateProfileRequest,
  LoginResponse,
  BrowserLoginCodeResponse,
  ExchangeBrowserLoginCodeRequest,
  PasswordLoginRequest,
  AuthStatus,
  AuthMeResponse,
  SelfShareTokenResponse,
  TokenInfo,
  CreateTokenRequest,
  CreateTokenResponse,
  UpdateTokenRequest,
  UpdateSelfLoginCredentialRequest,
  UpdateAuthConfigRequest,
  OAuthConfigResponse,
  OAuthConfigUpdateRequest,
  OAuthProviderListResponse,
  OAuthStartResponse,
  OAuthExchangeRequest,
  OAuthBindLoginRequest,
  OAuthPendingInfoResponse,
  OAuthUnlinkResponse,
  OAuthAdminUnlinkRequest,
  RemoteAccessSecurityStatus,
  UpdateRemoteAccessSecurityRequest,
  NetworkInfo,
  SystemLoggingSettings,
  UpdateSystemLoggingSettingsRequest,
  ObservabilityStatus,
  UpdateObservabilitySettingsRequest,
  DiagnosticLogSourcesResponse,
  CreateDiagnosticUploadRequest,
  DiagnosticUploadReceipt,
  DiagnosticUploadHistoryResponse,
  ClockStatusDetail,
  NtpServerListSettings,
  SetClockAutoApplyRequest,
  SetClockOffsetRequest,
  UpdateNtpServerListRequest,
  PresetFrequency,
  StationInfo,
  StationInfoResponse,
  AnnouncementListResponse,
  AnnouncementResponse,
  CreateAnnouncementRequest,
  UpdateAnnouncementRequest,
  PublishAnnouncementRequest,
  OpenWebRXStationConfig,
  OpenWebRXTestResult,
  OpenWebRXListenStatus,
  OpenWebRXListenStart,
  OpenWebRXListenTune,
  RealtimeSettings,
  RealtimeSettingsResponseData,
  RealtimeSessionRequest,
  RealtimeSessionResponse,
  RealtimeStatsRequest,
  RealtimeStatsResponse,
  ServerCpuProfileStatus,
  RealtimeVoiceTxStatsResponse,
  AndroidOperatorAudioStatus,
  VoiceKeyerPanel,
  VoiceKeyerPanelUpdate,
  VoiceKeyerSlotUpdate,
  PluginMarketCatalogResponse,
  PluginMarketInstallResult,
  PluginRuntimeInfo,
  SystemUpdateStatus,
  BootstrapStatus,
  BootstrapPhaseId,
  StationIdentity,
} from '@tx5dr/contracts';
import { IdleFrequencyResultSchema, sanitizeCallsignInput, sanitizeGridInput } from '@tx5dr/contracts';

// ========== 错误处理 ==========

/**
 * API 错误类
 *
 * 扩展标准 Error，添加用户友好的错误信息和操作建议
 */
export class ApiError extends Error {
  /** 错误代码 */
  code?: string;

  /** 用户友好的错误提示（供UI显示，作为 userMessageKey 兜底） */
  userMessage: string;

  /** 前端 i18n 翻译键（优先） */
  userMessageKey?: string;

  /** i18n 参数 */
  userMessageParams?: Record<string, string | number>;

  /** 操作建议列表 */
  suggestions: string[];

  /** 错误严重程度 */
  severity: 'info' | 'warning' | 'error' | 'critical';

  /** HTTP 状态码 */
  httpStatus: number;

  /** 错误上下文 */
  context?: Record<string, unknown>;

  constructor(
    message: string,
    userMessage: string,
    httpStatus: number,
    options?: {
      code?: string;
      userMessageKey?: string;
      userMessageParams?: Record<string, string | number>;
      suggestions?: string[];
      severity?: 'info' | 'warning' | 'error' | 'critical';
      context?: Record<string, unknown>;
    }
  ) {
    super(message);
    this.name = 'ApiError';
    this.userMessage = userMessage;
    this.userMessageKey = options?.userMessageKey;
    this.userMessageParams = options?.userMessageParams;
    this.httpStatus = httpStatus;
    this.code = options?.code;
    this.suggestions = options?.suggestions || [];
    this.severity = options?.severity || 'error';
    this.context = options?.context;
  }
}

/**
 * 统一处理 API 错误响应
 *
 * 从后端错误响应中提取信息，创建 ApiError 实例
 *
 * @param errorData - 后端返回的错误数据
 * @param httpStatus - HTTP 状态码
 * @returns ApiError 实例
 */
export function handleApiError(errorData: unknown, httpStatus: number): ApiError {
  // 类型守卫：确保 errorData 是对象
  const data = (typeof errorData === 'object' && errorData !== null) ? errorData as Record<string, unknown> : {};

  const message = typeof data.message === 'string' ? data.message : 'Operation failed';
  const userMessage = typeof data.userMessage === 'string' ? data.userMessage : undefined;
  const userMessageKey = typeof data.userMessageKey === 'string' ? data.userMessageKey : undefined;
  const userMessageParams = (typeof data.userMessageParams === 'object' && data.userMessageParams !== null)
    ? data.userMessageParams as Record<string, string | number>
    : undefined;
  const code = typeof data.code === 'string' ? data.code : undefined;
  const suggestions = Array.isArray(data.suggestions) ? data.suggestions.filter((s): s is string => typeof s === 'string') : [];
  const severity = (data.severity === 'info' || data.severity === 'warning' || data.severity === 'error' || data.severity === 'critical')
    ? data.severity
    : 'error';
  const context = (typeof data.context === 'object' && data.context !== null) ? data.context as Record<string, unknown> : undefined;

  // 记录技术日志
  logger.error('API error', {
    httpStatus,
    code,
    message,
    userMessage,
    severity,
    suggestions,
    context
  });

  return new ApiError(
    message,
    userMessage || message || 'Operation failed, please try again later',
    httpStatus,
    { code, userMessageKey, userMessageParams, suggestions, severity, context }
  );
}

function sanitizeRequestUrlForError(value: string): string {
  try {
    const base = typeof location !== 'undefined' ? location.href : undefined;
    const parsed = base ? new URL(value, base) : new URL(value);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname}`;
    }
    return parsed.pathname;
  } catch {
    return value.split(/[?#]/, 1)[0] || '<invalid-url>';
  }
}

function attachRequestContext(error: ApiError, fullUrl: string, options?: globalThis.RequestInit): ApiError {
  error.context = {
    ...error.context,
    clientRequestUrl: sanitizeRequestUrlForError(fullUrl),
    requestMethod: (options?.method || 'GET').toUpperCase(),
  };
  return error;
}

// ========== API 配置 ==========

/**
 * API 全局配置
 */
class ApiConfig {
  private static instance: ApiConfig;
  private apiBase: string = '/api';
  private jwtToken: string | null = null;

  private constructor() {}

  static getInstance(): ApiConfig {
    if (!ApiConfig.instance) {
      ApiConfig.instance = new ApiConfig();
    }
    return ApiConfig.instance;
  }

  /**
   * 设置 API 基础 URL
   */
  setApiBase(apiBase: string): void {
    this.apiBase = apiBase;
    logger.debug(`API base URL set to: ${apiBase}`);
  }

  /**
   * 获取当前的 API 基础 URL
   */
  getApiBase(): string {
    return this.apiBase;
  }

  /**
   * 设置 JWT Token（用于认证请求）
   */
  setJwtToken(token: string | null): void {
    this.jwtToken = token;
  }

  /**
   * 获取当前 JWT Token
   */
  getJwtToken(): string | null {
    return this.jwtToken;
  }
}

/**
 * 配置 API 基础 URL
 * 在应用启动时调用，设置正确的 API 基础 URL
 */
export function configureApi(apiBase: string): void {
  ApiConfig.getInstance().setApiBase(apiBase);
}

/**
 * 设置 API JWT Token（登录成功后调用）
 */
export function configureAuthToken(token: string | null): void {
  ApiConfig.getInstance().setJwtToken(token);
}

/**
 * 获取当前配置的 API 基础 URL
 */
function getConfiguredApiBase(): string {
  return ApiConfig.getInstance().getApiBase();
}

// ========== API 请求辅助函数 ==========

/**
 * 返回带 Authorization 头的对象（如已设置 JWT）
 * 用于那些未走 apiRequest 的裸 fetch 调用
 */
function getAuthHeaders(): Record<string, string> {
  const jwt = ApiConfig.getInstance().getJwtToken();
  return jwt ? { Authorization: `Bearer ${jwt}` } : {};
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value);
}

async function apiBlobRequest(
  url: string,
  options?: globalThis.RequestInit,
  apiBase?: string
): Promise<Blob> {
  const baseUrl = apiBase || getConfiguredApiBase();
  const fullUrl = url.startsWith('http') ? url : `${baseUrl}${url}`;

  const response = await fetch(fullUrl, {
    ...options,
    headers: {
      ...getAuthHeaders(),
      ...(options?.headers as Record<string, string>),
    },
  });

  if (!response.ok) {
    try {
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = await response.json();
        if (data?.error) {
          throw handleApiError(data.error, response.status);
        }
        if (data?.code || data?.message) {
          throw new ApiError(
            data.message || `HTTP ${response.status}`,
            data.message || 'Operation failed, please try again later',
            response.status,
            {
              code: data.code,
              suggestions: data.suggestions,
              severity: 'error',
            }
          );
        }
      }
    } catch (parseError) {
      if (parseError instanceof ApiError) {
        throw parseError;
      }
    }

    throw new ApiError(
      `HTTP ${response.status}: ${response.statusText}`,
      'Operation failed, please try again later',
      response.status,
      {
        code: 'HTTP_ERROR',
        severity: 'error',
      }
    );
  }

  return response.blob();
}


/**
 * 通用 API 请求函数
 *
 * 封装了所有 HTTP 请求的通用逻辑：
 * - 错误处理（增强错误格式）
 * - 网络错误处理
 * - JSON 解析
 * - 统一的响应格式
 *
 * @param url - API 端点（相对路径或绝对路径）
 * @param options - Fetch 选项
 * @param apiBase - 可选的 API 基础 URL
 * @returns 响应数据
 * @throws ApiError - 包含用户友好消息的错误
 */
async function apiRequest<T = unknown>(
  url: string,
  options?: globalThis.RequestInit,
  apiBase?: string
): Promise<T> {
  const baseUrl = apiBase || getConfiguredApiBase();
  const fullUrl = url.startsWith('http') ? url : `${baseUrl}${url}`;

  try {
    // 只在有 body 时才添加 Content-Type header（修复 PTT 测试报错）
    const headers: Record<string, string> = {
      ...(options?.headers as Record<string, string>),
    };

    const isFormDataBody = typeof FormData !== 'undefined' && options?.body instanceof FormData;
    if (options?.body && !isFormDataBody && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    // 自动注入 JWT Token（如果已配置）
    const jwt = ApiConfig.getInstance().getJwtToken();
    if (jwt && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${jwt}`;
    }

    const response = await fetch(fullUrl, {
      ...options,
      headers,
    });

    if (!response.ok) {
      // 尝试解析增强错误格式
      try {
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = await response.json();

          // 检查是否有增强的错误格式
          if (data?.error) {
            throw handleApiError(data.error, response.status);
          }

          // 向后兼容：检查旧的错误格式
          if (data?.code || data?.message) {
            throw new ApiError(
              data.message || `HTTP ${response.status}`,
              data.message || 'Operation failed, please try again later',
              response.status,
              {
                code: data.code,
                suggestions: data.suggestions,
                severity: 'error'
              }
            );
          }
        }
      } catch (parseError) {
        // 如果解析失败，且 parseError 已经是 ApiError，直接抛出
        if (parseError instanceof ApiError) {
          throw parseError;
        }
        // 否则创建通用 HTTP 错误
        throw new ApiError(
          `HTTP ${response.status}: ${response.statusText}`,
          'Operation failed, please check request parameters',
          response.status,
          {
            code: 'HTTP_ERROR',
            severity: 'error'
          }
        );
      }

      // 如果没有抛出任何错误，创建通用错误
      throw new ApiError(
        `HTTP ${response.status}: ${response.statusText}`,
        'Operation failed',
        response.status
      );
    }

    // 解析成功响应
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const result = await response.json();

      // 检查响应中的 success 字段
      if (result.success === false && result.error) {
        throw handleApiError(result.error, response.status);
      }

      return result as T;
    }

    // 非 JSON 响应（如文本）
    return (await response.text()) as T;

  } catch (error) {
    // 网络错误（fetch 失败）
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw attachRequestContext(new ApiError(
        'Network request failed',
        'Unable to connect to server, please check network connection',
        0,
        {
          code: 'NETWORK_ERROR',
          suggestions: ['Check network connection', 'Confirm server is running'],
          severity: 'error'
        }
      ), fullUrl, options);
    }

    // 如果已经是 ApiError，直接抛出
    if (error instanceof ApiError) {
      throw attachRequestContext(error, fullUrl, options);
    }

    // 其他未知错误
    throw attachRequestContext(new ApiError(
      error instanceof Error ? error.message : String(error),
      'An unknown error occurred, please try again later',
      500,
      {
        code: 'UNKNOWN_ERROR',
        severity: 'error'
      }
    ), fullUrl, options);
  }
}

function normalizeOperatorRequest<T extends CreateRadioOperatorRequest | UpdateRadioOperatorRequest>(
  operatorData: T,
): T {
  return {
    ...operatorData,
    ...(operatorData.myCallsign !== undefined
      ? { myCallsign: sanitizeCallsignInput(operatorData.myCallsign) }
      : {}),
    ...(operatorData.myGrid !== undefined
      ? { myGrid: sanitizeGridInput(operatorData.myGrid) }
      : {}),
  };
}

// ========== API 对象 ==========

export const api = {
  /** Applies all scalar members of one host-declared radio parameter group atomically. */
  async writeRadioCapabilityGroup(payload: WriteCapabilityGroupPayload, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>(`/radio/capability-groups/${encodeURIComponent(payload.groupId)}`, {
      method: 'POST', body: JSON.stringify({ values: payload.values, sessionId: payload.sessionId }),
    }, apiBase);
  },
  // ========== 基础API ==========
  
  /**
   * 获取Hello消息
   */
  async getHello(apiBase?: string): Promise<HelloResponse> {
    const baseUrl = apiBase || getConfiguredApiBase();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
      const res = await fetch(`${baseUrl}/hello`, { signal: controller.signal });

      if (!res.ok) {
        // 尝试解析新的增强错误格式
        try {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            const data = await res.json();

            // 检查是否有增强的错误格式
            if (data?.error) {
              throw handleApiError(data.error, res.status);
            }

            // 向后兼容：处理旧的错误格式
            if (data?.code === 'BACKEND_OFFLINE') {
              throw new ApiError(
                'Backend server offline',
                'Backend server not started or unreachable',
                res.status,
                {
                  code: 'BACKEND_OFFLINE',
                  suggestions: ['Check if backend service is running', 'Check console logs'],
                  severity: 'error'
                }
              );
            }

            if (typeof data?.message === 'string' && data.message) {
              throw new ApiError(
                data.message,
                data.message,
                res.status
              );
            }
          }

          // 检查代理错误头
          const proxyHeader = res.headers.get('x-proxy-error');
          if (proxyHeader === 'backend_offline') {
            throw new ApiError(
              'Backend server offline',
              'Backend server not started or unreachable',
              res.status,
              {
                code: 'BACKEND_OFFLINE',
                suggestions: ['Check if backend service is running', 'Check console logs'],
                severity: 'error'
              }
            );
          }
        } catch (parseError) {
          // 如果解析失败，且 parseError 已经是 ApiError，直接抛出
          if (parseError instanceof ApiError) {
            throw parseError;
          }
          // 否则创建通用 HTTP 错误
          throw new ApiError(
            `HTTP ${res.status}: ${res.statusText}`,
            'Failed to connect to server, please check network connection',
            res.status,
            {
              code: 'HTTP_ERROR',
              suggestions: ['Check network connection', 'Confirm server is running'],
              severity: 'error'
            }
          );
        }

        // 如果没有抛出任何错误，创建通用错误
        throw new ApiError(
          `HTTP ${res.status}: ${res.statusText}`,
          'Failed to connect to server',
          res.status
        );
      }

      return (await res.json()) as HelloResponse;
    } catch (error) {
      // 超时错误（AbortController 触发）
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new ApiError(
          'Health check timed out',
          'Server is not responding',
          0,
          {
            code: 'TIMEOUT',
            suggestions: ['Server may be busy or unreachable'],
            severity: 'error'
          }
        );
      }

      // 网络错误（fetch 失败）
      if (error instanceof TypeError && error.message.includes('fetch')) {
        throw new ApiError(
          'Network request failed',
          'Unable to connect to server, please check network connection',
          0,
          {
            code: 'NETWORK_ERROR',
            suggestions: ['Check network connection', 'Confirm server is running'],
            severity: 'error'
          }
        );
      }

      // 如果已经是 ApiError，直接抛出
      if (error instanceof ApiError) {
        throw error;
      }

      // 其他未知错误
      throw new ApiError(
        error instanceof Error ? error.message : String(error),
        'An unknown error occurred, please try again later',
        500,
        {
          code: 'UNKNOWN_ERROR',
          severity: 'error'
        }
      );
    } finally {
      clearTimeout(timeoutId);
    }
  },

  // ========== 认证API ==========

  /**
   * 获取认证状态（是否启用、是否允许公开查看）
   * 无需认证
   */
  async getAuthStatus(apiBase?: string): Promise<AuthStatus> {
    return apiRequest<AuthStatus>('/auth/status', undefined, apiBase);
  },

  /**
   * Token 登录（返回 JWT）
   * 无需认证
   */
  async login(token: string, apiBase?: string): Promise<LoginResponse> {
    return apiRequest<LoginResponse>(
      '/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ token }),
      },
      apiBase
    );
  },

  /**
   * 用户名密码登录（返回 JWT）
   * 无需认证
   */
  async loginWithPassword(credentials: PasswordLoginRequest, apiBase?: string): Promise<LoginResponse> {
    return apiRequest<LoginResponse>(
      '/auth/login-password',
      {
        method: 'POST',
        body: JSON.stringify(credentials),
      },
      apiBase
    );
  },

  /**
   * 创建供 Electron 窗口或系统浏览器使用的一次性登录码（Admin）
   */
  async createBrowserLoginCode(apiBase?: string): Promise<BrowserLoginCodeResponse> {
    return apiRequest<BrowserLoginCodeResponse>(
      '/auth/browser-login-codes',
      { method: 'POST' },
      apiBase
    );
  },

  /**
   * 兑换一次性浏览器登录码
   */
  async exchangeBrowserLoginCode(
    request: ExchangeBrowserLoginCodeRequest,
    apiBase?: string
  ): Promise<LoginResponse> {
    return apiRequest<LoginResponse>(
      '/auth/browser-login-codes/exchange',
      {
        method: 'POST',
        body: JSON.stringify(request),
      },
      apiBase
    );
  },

  /**
   * 获取当前用户信息
   * 需要认证
   */
  async getAuthMe(apiBase?: string): Promise<AuthMeResponse> {
    return apiRequest<AuthMeResponse>('/auth/me', undefined, apiBase);
  },

  /**
   * 获取当前已登录用户自己的访问令牌（用于扫码快捷登录）
   */
  async getSelfShareToken(apiBase?: string): Promise<SelfShareTokenResponse> {
    const data = await apiRequest<unknown>('/auth/me/share-token', undefined, apiBase);
    return SelfShareTokenResponseSchema.parse(data);
  },

  /**
   * 获取所有 Token 列表（Admin）
   */
  async getTokens(apiBase?: string): Promise<TokenInfo[]> {
    return apiRequest<TokenInfo[]>('/auth/tokens', undefined, apiBase);
  },

  /**
   * 创建新 Token（Admin）
   */
  async createToken(req: CreateTokenRequest, apiBase?: string): Promise<CreateTokenResponse> {
    return apiRequest<CreateTokenResponse>(
      '/auth/tokens',
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
      apiBase
    );
  },

  /**
   * 更新 Token（Admin）
   */
  async updateToken(tokenId: string, updates: UpdateTokenRequest, apiBase?: string): Promise<TokenInfo> {
    return apiRequest<TokenInfo>(
      `/auth/tokens/${encodeURIComponent(tokenId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(updates),
      },
      apiBase
    );
  },

  /**
   * 解除指定 Token 的 OAuth 绑定（Admin）
   */
  async unlinkOAuthLink(
    tokenId: string,
    providerId: string,
    request: OAuthAdminUnlinkRequest,
    apiBase?: string,
  ): Promise<OAuthUnlinkResponse> {
    return apiRequest<OAuthUnlinkResponse>(
      `/auth/tokens/${encodeURIComponent(tokenId)}/oauth-links/${encodeURIComponent(providerId)}`,
      { method: 'DELETE', body: JSON.stringify(request) },
      apiBase,
    );
  },

  /**
   * 撤销 Token（Admin）
   */
  async revokeToken(tokenId: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>(
      `/auth/tokens/${encodeURIComponent(tokenId)}`,
      { method: 'DELETE' },
      apiBase
    );
  },

  /**
   * 重新生成系统令牌（Admin）
   */
  async regenerateToken(tokenId: string, apiBase?: string): Promise<CreateTokenResponse> {
    return apiRequest<CreateTokenResponse>(
      `/auth/tokens/${encodeURIComponent(tokenId)}/regenerate`,
      { method: 'POST' },
      apiBase
    );
  },

  /**
   * 更新认证配置（Admin）
   */
  async updateAuthConfig(updates: UpdateAuthConfigRequest, apiBase?: string): Promise<AuthStatus> {
    return apiRequest<AuthStatus>(
      '/auth/config',
      {
        method: 'PATCH',
        body: JSON.stringify(updates),
      },
      apiBase
    );
  },

  async getRemoteAccessSettings(apiBase?: string): Promise<RemoteAccessSecurityStatus> {
    return apiRequest<RemoteAccessSecurityStatus>('/auth/remote-access', undefined, apiBase);
  },

  async updateRemoteAccessSettings(
    updates: UpdateRemoteAccessSecurityRequest,
    apiBase?: string,
  ): Promise<RemoteAccessSecurityStatus> {
    return apiRequest<RemoteAccessSecurityStatus>(
      '/auth/remote-access',
      { method: 'PATCH', body: JSON.stringify(updates) },
      apiBase,
    );
  },

  /**
   * 更新当前用户绑定的账号密码登录方式
   */
  async updateSelfLoginCredential(
    updates: UpdateSelfLoginCredentialRequest,
    apiBase?: string,
  ): Promise<AuthMeResponse> {
    return apiRequest<AuthMeResponse>(
      '/auth/me/login-credential',
      {
        method: 'PUT',
        body: JSON.stringify(updates),
      },
      apiBase,
    );
  },

  // ========== OAuth 登录API ==========

  /**
   * 获取登录页可用的 OAuth 提供商列表（无需认证）
   */
  async getOAuthProviders(apiBase?: string): Promise<OAuthProviderListResponse> {
    return apiRequest<OAuthProviderListResponse>('/auth/oauth/providers', undefined, apiBase);
  },

  /**
   * 构造浏览器跳转到 OAuth 授权入口的 URL
   */
  getOAuthStartUrl(providerId: string, origin?: string, apiBase?: string): string {
    const baseUrl = apiBase || getConfiguredApiBase();
    const url = `${baseUrl}/auth/oauth/${encodeURIComponent(providerId)}/start`;
    return origin ? `${url}?origin=${encodeURIComponent(origin)}` : url;
  },

  /**
   * 兑换 OAuth 登录一次性码（返回 JWT）
   */
  async exchangeOAuthLoginCode(request: OAuthExchangeRequest, apiBase?: string): Promise<LoginResponse> {
    return apiRequest<LoginResponse>(
      '/auth/oauth/exchange',
      {
        method: 'POST',
        body: JSON.stringify(request),
      },
      apiBase,
    );
  },

  /**
   * 未绑定的 OAuth 身份：用现有令牌或用户名密码完成绑定并登录
   */
  async bindOAuthLogin(request: OAuthBindLoginRequest, apiBase?: string): Promise<LoginResponse> {
    return apiRequest<LoginResponse>(
      '/auth/oauth/pending/bind-login',
      {
        method: 'POST',
        body: JSON.stringify(request),
      },
      apiBase,
    );
  },

  /**
   * 获取当前浏览器待绑定的 OAuth 外部账号名称
   */
  async getOAuthPending(apiBase?: string): Promise<OAuthPendingInfoResponse> {
    return apiRequest<OAuthPendingInfoResponse>(
      '/auth/oauth/pending', undefined, apiBase,
    );
  },

  async cancelOAuthPending(pendingId: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest('/auth/oauth/pending', {
      method: 'DELETE',
      body: JSON.stringify({ pendingId }),
    }, apiBase);
  },

  /**
   * 获取 OAuth 配置（Admin）
   */
  async getOAuthConfig(apiBase?: string): Promise<OAuthConfigResponse> {
    return apiRequest<OAuthConfigResponse>('/auth/oauth/config', undefined, apiBase);
  },

  /**
   * 更新 OAuth 配置（Admin）
   */
  async updateOAuthConfig(request: OAuthConfigUpdateRequest, apiBase?: string): Promise<OAuthConfigResponse> {
    return apiRequest<OAuthConfigResponse>(
      '/auth/oauth/config',
      {
        method: 'PATCH',
        body: JSON.stringify(request),
      },
      apiBase,
    );
  },

  /**
   * 获取当前账号绑定 OAuth 提供商的授权地址
   */
  async startOAuthBind(providerId: string, origin?: string, apiBase?: string): Promise<OAuthStartResponse> {
    return apiRequest<OAuthStartResponse>(
      `/auth/oauth/${encodeURIComponent(providerId)}/bind`,
      {
        method: 'POST',
        ...(origin ? { body: JSON.stringify({ origin }) } : {}),
      },
      apiBase,
    );
  },

  /**
   * 解除当前账号绑定的 OAuth 提供商
   */
  async unlinkOAuth(providerId: string, apiBase?: string): Promise<OAuthUnlinkResponse> {
    return apiRequest<OAuthUnlinkResponse>(
      `/auth/oauth/links/${encodeURIComponent(providerId)}`,
      { method: 'DELETE' },
      apiBase,
    );
  },

  // ========== 音频设备API ==========

  /**
   * 获取所有音频设备列表
   */
  async getAudioDevices(apiBase?: string): Promise<AudioDevicesResponse> {
    return apiRequest<AudioDevicesResponse>('/audio/devices', undefined, apiBase);
  },

  /**
   * 获取当前音频设备设置
   */
  async getAudioSettings(apiBase?: string): Promise<AudioDeviceSettingsResponse> {
    return apiRequest<AudioDeviceSettingsResponse>('/audio/settings', undefined, apiBase);
  },

  /**
   * 更新音频设备设置
   */
  async updateAudioSettings(
    settings: AudioDeviceSettings,
    apiBase?: string
  ): Promise<AudioDeviceSettingsResponse> {
    return apiRequest<AudioDeviceSettingsResponse>(
      '/audio/settings',
      {
        method: 'POST',
        body: JSON.stringify(settings),
      },
      apiBase
    );
  },

  async resolveAudioSettings(
    request: AudioSettingsResolveRequest,
    apiBase?: string,
  ): Promise<AudioSettingsResolveResponse> {
    return apiRequest<AudioSettingsResolveResponse>(
      '/audio/resolve',
      {
        method: 'POST',
        body: JSON.stringify(request),
      },
      apiBase,
    );
  },

  async getSpectrumSettings(apiBase?: string): Promise<SpectrumSettingsResponse> {
    return apiRequest<SpectrumSettingsResponse>('/audio/spectrum-settings', undefined, apiBase);
  },

  async updateSpectrumSettings(
    settings: SpectrumSettingsUpdateRequest,
    apiBase?: string,
  ): Promise<SpectrumSettingsResponse> {
    return apiRequest<SpectrumSettingsResponse>('/audio/spectrum-settings', {
      method: 'POST',
      body: JSON.stringify(settings),
    }, apiBase);
  },

  async getTciSpectrumSettings(apiBase?: string): Promise<TciSpectrumSettingsResponse> {
    return apiRequest<TciSpectrumSettingsResponse>('/tci/spectrum-settings', undefined, apiBase);
  },

  async updateTciSpectrumSettings(settings: TciSpectrumSettings, apiBase?: string): Promise<TciSpectrumSettingsResponse> {
    return apiRequest<TciSpectrumSettingsResponse>('/tci/spectrum-settings', {
      method: 'POST',
      body: JSON.stringify(settings),
    }, apiBase);
  },

  // ========== 电台控制API ==========

  async getRadioConfig(apiBase?: string): Promise<RadioConfigResponse> {
    return apiRequest<RadioConfigResponse>('/radio/config', undefined, apiBase);
  },

  async updateRadioConfig(config: HamlibConfig, apiBase?: string): Promise<UpdateRadioConfigResponse> {
    return apiRequest<UpdateRadioConfigResponse>(
      '/radio/config',
      {
        method: 'POST',
        body: JSON.stringify(config),
      },
      apiBase
    );
  },

  async getSupportedRigs(apiBase?: string): Promise<SupportedRigsResponse> {
    return apiRequest<SupportedRigsResponse>('/radio/rigs', undefined, apiBase);
  },

  async getRigConfigSchema(rigModel: number, apiBase?: string): Promise<RigConfigSchemaResponse> {
    return apiRequest<RigConfigSchemaResponse>(`/radio/rigs/${encodeURIComponent(String(rigModel))}/config-schema`, undefined, apiBase);
  },

  async getSerialPorts(apiBase?: string): Promise<SerialPortsResponse> {
    return apiRequest<SerialPortsResponse>('/radio/serial-ports', undefined, apiBase);
  },

  async testRadio(config: HamlibConfig, apiBase?: string): Promise<TestResponse> {
    return apiRequest<TestResponse>(
      '/radio/test',
      {
        method: 'POST',
        body: JSON.stringify(config),
      },
      apiBase
    );
  },

  async testPTT(config: HamlibConfig, apiBase?: string): Promise<TestResponse> {
    return apiRequest<TestResponse>(
      '/radio/test-ptt',
      {
        method: 'POST',
        body: JSON.stringify(config),
      },
      apiBase
    );
  },

  async testCWKeyer(config: HamlibConfig, apiBase?: string): Promise<TestResponse> {
    return apiRequest<TestResponse>(
      '/radio/test-cw-keyer',
      {
        method: 'POST',
        body: JSON.stringify(config),
      },
      apiBase
    );
  },

  async getRadioStatus(apiBase?: string): Promise<RadioStatusResponse> {
    return apiRequest<RadioStatusResponse>('/radio/status', undefined, apiBase);
  },

  async getPresetFrequencies(apiBase?: string): Promise<FrequencyListResponse> {
    return apiRequest<FrequencyListResponse>('/radio/frequencies', undefined, apiBase);
  },

  async getLastFrequency(apiBase?: string): Promise<LastFrequencyResponse> {
    return apiRequest<LastFrequencyResponse>('/radio/last-frequency', undefined, apiBase);
  },

  async getImageRadioStatus(apiBase?: string): Promise<{ success: boolean; status: import('@tx5dr/contracts').ImageRadioStatus | null }> {
    return apiRequest('/image-radio/status', undefined, apiBase);
  },

  async getImageRadioModes(apiBase?: string): Promise<{ success: boolean; modes: import('@tx5dr/contracts').ImageSstvModeInfo[] }> {
    return apiRequest('/image-radio/modes', undefined, apiBase);
  },

  async setImageReceiveProfile(profile: import('@tx5dr/contracts').ImageReceiveProfile, apiBase?: string): Promise<{ success: boolean; status: import('@tx5dr/contracts').ImageRadioStatus }> {
    return apiRequest('/image-radio/receive-profile', {
      method: 'PUT',
      body: JSON.stringify(profile),
    }, apiBase);
  },

  async getImageHistory(query: { family?: 'sstv' | 'fax'; direction?: 'all' | 'rx' | 'tx'; operatorId?: string; limit?: number; cursor?: string } = {}, apiBase?: string): Promise<{ success: boolean; entries: import('@tx5dr/contracts').ImageHistoryEntry[]; nextCursor?: string }> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    return apiRequest(`/image-radio/history${params.size ? `?${params}` : ''}`, undefined, apiBase);
  },

  async updateImageHistoryRecord(id: string, patch: { qsoId: string }, apiBase?: string): Promise<{ success: boolean; record: import('@tx5dr/contracts').ImageHistoryRecord }> {
    return apiRequest(`/image-radio/history/${encodePathSegment(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }, apiBase);
  },

  async deleteImageHistoryRecord(id: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/image-radio/history/${encodePathSegment(id)}`, { method: 'DELETE' }, apiBase);
  },

  async getImageArtifactBlob(id: string, apiBase?: string): Promise<Blob> {
    return apiBlobRequest(`/image-radio/artifacts/${encodePathSegment(id)}/image`, undefined, apiBase);
  },

  async getImagePaperManifest(apiBase?: string): Promise<{ success: boolean; manifest: { session: import('@tx5dr/contracts').ImageSessionSummary; boundaries: import('@tx5dr/contracts').ImagePaperBoundary[]; segments: Array<{ boundaryId: string; startLine: number; endLine: number; width: number; pixelFormat: import('@tx5dr/contracts').ImagePixelFormat; snapshotUrl: string; calibration?: import('@tx5dr/contracts').ImageFaxCalibration }> } }> {
    return apiRequest('/image-radio/paper/current', { cache: 'no-store' }, apiBase);
  },

  async getImagePaperSegmentSnapshot(boundaryId: string, calibrationRevision?: number, apiBase?: string): Promise<Blob> {
    const revision = calibrationRevision === undefined ? '' : `?calibrationRevision=${encodeURIComponent(String(calibrationRevision))}`;
    return apiBlobRequest(`/image-radio/paper/segments/${encodePathSegment(boundaryId)}/snapshot${revision}`, { cache: 'no-store' }, apiBase);
  },

  async saveCurrentImagePaper(command: import('@tx5dr/contracts').ImagePaperSaveCommand, apiBase?: string): Promise<{ success: boolean; artifactId: string }> {
    return apiRequest('/image-radio/paper/save', { method: 'POST', body: JSON.stringify(command) }, apiBase);
  },

  async uploadSstvArtifact(input: { file: Blob; operatorId: string; mode: string; frequency: number | null; radioMode?: string }, apiBase?: string): Promise<{ success: boolean; artifact: import('@tx5dr/contracts').ImageArtifact }> {
    const params = new URLSearchParams({ operatorId: input.operatorId, mode: input.mode, frequency: String(input.frequency) });
    if (input.radioMode) params.set('radioMode', input.radioMode);
    const form = new FormData();
    form.append('file', input.file, 'sstv.png');
    return apiRequest(`/image-radio/artifacts/sstv?${params}`, { method: 'POST', body: form }, apiBase);
  },

  async getImageComposerBackground(operatorId: string, apiBase?: string): Promise<{ success: boolean; background: import('@tx5dr/contracts').ImageComposerBackground | null }> {
    return apiRequest(`/image-radio/composer-backgrounds/${encodePathSegment(operatorId)}`, { cache: 'no-store' }, apiBase);
  },

  async getImageComposerBackgroundBlob(operatorId: string, apiBase?: string): Promise<Blob> {
    return apiBlobRequest(`/image-radio/composer-backgrounds/${encodePathSegment(operatorId)}/image`, { cache: 'no-store' }, apiBase);
  },

  async saveImageComposerBackground(operatorId: string, file: Blob, apiBase?: string): Promise<{ success: boolean; background: import('@tx5dr/contracts').ImageComposerBackground }> {
    const form = new FormData();
    form.append('file', file, 'background.png');
    return apiRequest(`/image-radio/composer-backgrounds/${encodePathSegment(operatorId)}`, { method: 'PUT', body: form }, apiBase);
  },

  async updateImageComposerBackgroundTransform(operatorId: string, transform: import('@tx5dr/contracts').ImageComposerTransform, apiBase?: string): Promise<{ success: boolean; background: import('@tx5dr/contracts').ImageComposerBackground }> {
    return apiRequest(`/image-radio/composer-backgrounds/${encodePathSegment(operatorId)}`, {
      method: 'PATCH',
      body: JSON.stringify(transform),
    }, apiBase);
  },

  async uploadImageComposerAsset(operatorId: string, file: Blob, apiBase?: string): Promise<{ success: boolean; asset: import('@tx5dr/contracts').ImageComposerAsset }> {
    const form = new FormData();
    form.append('file', file, 'composer-image.png');
    return apiRequest(`/image-radio/composer-assets/${encodePathSegment(operatorId)}`, { method: 'POST', body: form }, apiBase);
  },

  async getImageComposerAssetBlob(operatorId: string, assetId: string, apiBase?: string): Promise<Blob> {
    return apiBlobRequest(`/image-radio/composer-assets/${encodePathSegment(operatorId)}/${encodePathSegment(assetId)}/image`, { cache: 'no-store' }, apiBase);
  },

  async getSstvTxPreferences(operatorId: string, apiBase?: string): Promise<{ success: boolean; preferences: import('@tx5dr/contracts').SstvTxPreferences }> {
    return apiRequest(`/image-radio/sstv-tx-preferences/${encodePathSegment(operatorId)}`, { cache: 'no-store' }, apiBase);
  },

  async saveSstvTxPreferences(operatorId: string, selection: import('@tx5dr/contracts').SstvTxEnvelopeSelection, apiBase?: string): Promise<{ success: boolean; preferences: import('@tx5dr/contracts').SstvTxPreferences }> {
    return apiRequest(`/image-radio/sstv-tx-preferences/${encodePathSegment(operatorId)}`, {
      method: 'PUT',
      body: JSON.stringify(selection),
    }, apiBase);
  },

  async getImageTemplates(operatorId?: string, apiBase?: string): Promise<{ success: boolean; templates: import('@tx5dr/contracts').ImageTemplate[] }> {
    return apiRequest(`/image-radio/templates${operatorId ? `?operatorId=${encodePathSegment(operatorId)}` : ''}`, undefined, apiBase);
  },

  async saveImageTemplate(template: import('@tx5dr/contracts').ImageTemplate, apiBase?: string): Promise<{ success: boolean; template: import('@tx5dr/contracts').ImageTemplate }> {
    return apiRequest(`/image-radio/templates/${encodePathSegment(template.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ operatorId: template.operatorId, name: template.name, backgroundArtifactId: template.backgroundArtifactId, backgroundSource: template.backgroundSource, backgroundTransform: template.backgroundTransform, layers: template.layers }),
    }, apiBase);
  },

  async deleteImageTemplate(id: string, operatorId: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/image-radio/templates/${encodePathSegment(id)}?operatorId=${encodePathSegment(operatorId)}`, { method: 'DELETE' }, apiBase);
  },

  async setRadioFrequency(
    params: SetRadioFrequencyRequest,
    apiBase?: string
  ): Promise<SetFrequencyResponse> {
    return apiRequest<SetFrequencyResponse>(
      '/radio/frequency',
      {
        method: 'POST',
        body: JSON.stringify(params),
      },
      apiBase
    );
  },

  async setRadioDdsFrequency(
    params: { frequency: number; receiver?: number },
    apiBase?: string,
  ): Promise<SetDdsFrequencyResponse> {
    return apiRequest<SetDdsFrequencyResponse>(
      '/radio/dds-frequency',
      {
        method: 'POST',
        body: JSON.stringify(params),
      },
      apiBase,
    );
  },

  // ========== 天调控制API ==========

  /**
   * 获取天调能力
   */
  async getTunerCapabilities(apiBase?: string): Promise<{ success: boolean; capabilities: TunerCapabilities }> {
    return apiRequest<{ success: boolean; capabilities: TunerCapabilities }>(
      '/radio/tuner/capabilities',
      undefined,
      apiBase
    );
  },

  /**
   * 获取天调状态
   */
  async getTunerStatus(apiBase?: string): Promise<{ success: boolean; status: TunerStatus }> {
    return apiRequest<{ success: boolean; status: TunerStatus }>(
      '/radio/tuner/status',
      undefined,
      apiBase
    );
  },

  /**
   * 设置天调开关
   */
  async setTuner(enabled: boolean, apiBase?: string): Promise<{ success: boolean; message: string }> {
    return apiRequest<{ success: boolean; message: string }>(
      '/radio/tuner',
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      },
      apiBase
    );
  },

  /**
   * 启动手动调谐
   */
  async startTuning(apiBase?: string): Promise<{ success: boolean; message: string }> {
    return apiRequest<{ success: boolean; message: string }>(
      '/radio/tuner/tune',
      { method: 'POST' },
      apiBase
    );
  },

  /**
   * 设置虚拟频差（Virtual Frequency Offset）开关
   */
  async setFakeFrequency(enabled: boolean, apiBase?: string): Promise<{ success: boolean; enabled: boolean }> {
    return apiRequest<{ success: boolean; enabled: boolean }>(
      '/radio/fake-frequency',
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      },
      apiBase
    );
  },

  /**
   * Resolve a PTT release the server could not confirm: retried when the
   * radio is connected, otherwise cleared on the operator's confirmation.
   */
  async resolveUnconfirmedPttRelease(apiBase?: string): Promise<{ success: boolean; outcome: 'idle' | 'released' | 'acknowledged' }> {
    return apiRequest<{ success: boolean; outcome: 'idle' | 'released' | 'acknowledged' }>(
      '/radio/ptt/resolve-unconfirmed',
      { method: 'POST' },
      apiBase
    );
  },

  /**
   * Acknowledge the current transmit fault and release the transmit hold.
   */
  async acknowledgeTxFault(apiBase?: string): Promise<{ success: boolean; acknowledged: boolean }> {
    return apiRequest<{ success: boolean; acknowledged: boolean }>(
      '/radio/tx-fault/acknowledge',
      { method: 'POST' },
      apiBase
    );
  },

  // ========== 模式管理API ==========

  /**
   * 获取所有可用模式
   */
  async getAvailableModes(apiBase?: string): Promise<{ success: boolean; data: ModeDescriptor[] }> {
    return apiRequest<{ success: boolean; data: ModeDescriptor[] }>('/mode', undefined, apiBase);
  },

  /**
   * 获取当前模式
   */
  async getCurrentMode(apiBase?: string): Promise<{ success: boolean; data: ModeDescriptor }> {
    return apiRequest<{ success: boolean; data: ModeDescriptor }>('/mode/current', undefined, apiBase);
  },

  /**
   * 切换模式
   */
  async switchMode(
    mode: ModeDescriptor,
    apiBase?: string
  ): Promise<{ success: boolean; message: string; data: ModeDescriptor }> {
    return apiRequest<{ success: boolean; message: string; data: ModeDescriptor }>(
      '/mode/switch',
      {
        method: 'POST',
        body: JSON.stringify(mode),
      },
      apiBase
    );
  },

  // ========== 设置管理API ==========

  /**
   * 获取FT8配置
   *
   * 注意：FT8Settings 类型尚未在 contracts 中定义
   */
  async getFT8Settings(apiBase?: string): Promise<{ success: boolean; data: unknown }> {
    return apiRequest<{ success: boolean; data: unknown }>('/settings/ft8', undefined, apiBase);
  },

  /**
   * 更新FT8配置
   *
   * 注意：FT8Settings 类型尚未在 contracts 中定义
   */
  async updateFT8Settings(
    settings: Partial<{
      myCallsign: string;
      myGrid: string;
      frequency: number;
      transmitPower: number;
      autoReply: boolean;
      maxQSOTimeout: number;
      maxSameTransmissionCount: number;
      decodeWhileTransmitting: boolean;
      spectrumWhileTransmitting: boolean;
    }>,
    apiBase?: string
  ): Promise<{ success: boolean; message: string; data: unknown }> {
    return apiRequest<{ success: boolean; message: string; data: unknown }>(
      '/settings/ft8',
      {
        method: 'PUT',
        body: JSON.stringify(settings),
      },
      apiBase
    );
  },

  // ========== 解码窗口设置 ==========

  /**
   * 获取解码窗口设置
   */
  async getDecodeWindowSettings(apiBase?: string): Promise<{
    success: boolean;
    data: {
      settings: Record<string, unknown>;
      resolved: Record<string, number[]>;
    };
  }> {
    return apiRequest('/settings/decode-windows', undefined, apiBase);
  },

  /**
   * 更新解码窗口设置
   */
  async updateDecodeWindowSettings(
    settings: Record<string, unknown>,
    apiBase?: string
  ): Promise<{
    success: boolean;
    message: string;
    data: {
      settings: Record<string, unknown>;
      resolved: Record<string, number[]>;
    };
  }> {
    return apiRequest(
      '/settings/decode-windows',
      {
        method: 'PUT',
        body: JSON.stringify(settings),
      },
      apiBase
    );
  },

  async getRealtimeSettings(apiBase?: string): Promise<{
    success: boolean;
    data: RealtimeSettingsResponseData;
  }> {
    return apiRequest('/settings/realtime', undefined, apiBase);
  },

  async updateRealtimeSettings(
    settings: RealtimeSettings,
    apiBase?: string
  ): Promise<{
    success: boolean;
    message: string;
    data: RealtimeSettingsResponseData;
  }> {
    return apiRequest(
      '/settings/realtime',
      {
        method: 'PUT',
        body: JSON.stringify(settings),
      },
      apiBase
    );
  },

  async getServerCpuProfileStatus(apiBase?: string): Promise<ServerCpuProfileStatus> {
    return apiRequest('/system/cpu-profile', undefined, apiBase);
  },

  async getBootstrapStatus(apiBase?: string): Promise<BootstrapStatus> {
    return apiRequest('/system/bootstrap-status', undefined, apiBase);
  },

  async retryBootstrapStatus(phaseId?: BootstrapPhaseId, apiBase?: string): Promise<BootstrapStatus> {
    return apiRequest('/system/bootstrap-status/retry', {
      method: 'POST',
      body: phaseId ? JSON.stringify({ phaseId }) : JSON.stringify({}),
    }, apiBase);
  },

  async armServerCpuProfile(apiBase?: string): Promise<ServerCpuProfileStatus> {
    return apiRequest('/system/cpu-profile/arm', { method: 'POST' }, apiBase);
  },

  async cancelServerCpuProfile(apiBase?: string): Promise<ServerCpuProfileStatus> {
    return apiRequest('/system/cpu-profile/cancel', { method: 'POST' }, apiBase);
  },

  async dismissServerCpuProfile(apiBase?: string): Promise<ServerCpuProfileStatus> {
    return apiRequest('/system/cpu-profile/dismiss', { method: 'POST' }, apiBase);
  },

  async downloadServerCpuProfile(apiBase?: string): Promise<Blob> {
    return apiBlobRequest('/system/cpu-profile/download', undefined, apiBase);
  },

  // ========== 频率预设管理 ==========

  async getFrequencyPresets(apiBase?: string): Promise<{
    success: boolean;
    presets: PresetFrequency[];
    isCustomized: boolean;
  }> {
    return apiRequest('/settings/frequency-presets', undefined, apiBase);
  },

  async updateFrequencyPresets(
    presets: PresetFrequency[],
    apiBase?: string
  ): Promise<{
    success: boolean;
    message: string;
    presets: PresetFrequency[];
    isCustomized: boolean;
  }> {
    return apiRequest(
      '/settings/frequency-presets',
      {
        method: 'PUT',
        body: JSON.stringify({ presets }),
      },
      apiBase
    );
  },

  async resetFrequencyPresets(apiBase?: string): Promise<{
    success: boolean;
    message: string;
    presets: PresetFrequency[];
    isCustomized: boolean;
  }> {
    return apiRequest(
      '/settings/frequency-presets',
      { method: 'DELETE' },
      apiBase
    );
  },

  // ========== 操作员管理API ==========

  /**
   * 获取所有操作员配置
   */
  async getOperators(apiBase?: string): Promise<RadioOperatorListResponse> {
    return apiRequest<RadioOperatorListResponse>('/operators', undefined, apiBase);
  },

  /**
   * 获取指定操作员配置
   */
  async getOperator(id: string, apiBase?: string): Promise<RadioOperatorDetailResponse> {
    return apiRequest<RadioOperatorDetailResponse>(`/operators/${encodeURIComponent(id)}`, undefined, apiBase);
  },

  async pickIdleFrequency(id: string, apiBase?: string) {
    const result = await apiRequest<unknown>(`/operators/${encodeURIComponent(id)}/idle-frequency`, { method: 'POST' }, apiBase);
    return IdleFrequencyResultSchema.parse(result).frequency;
  },

  /**
   * 创建新操作员
   */
  async createOperator(
    operatorData: CreateRadioOperatorRequest,
    apiBase?: string
  ): Promise<RadioOperatorActionResponse> {
    const normalizedOperatorData = normalizeOperatorRequest(operatorData);
    return apiRequest<RadioOperatorActionResponse>(
      '/operators',
      {
        method: 'POST',
        body: JSON.stringify(normalizedOperatorData),
      },
      apiBase
    );
  },

  /**
   * 更新操作员配置
   */
  async updateOperator(
    id: string,
    updates: UpdateRadioOperatorRequest,
    apiBase?: string
  ): Promise<RadioOperatorActionResponse> {
    const normalizedUpdates = normalizeOperatorRequest(updates);
    return apiRequest<RadioOperatorActionResponse>(
      `/operators/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(normalizedUpdates),
      },
      apiBase
    );
  },

  /**
   * 删除操作员
   */
  async deleteOperator(id: string, apiBase?: string): Promise<{ success: boolean; message: string }> {
    return apiRequest<{ success: boolean; message: string }>(
      `/operators/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      apiBase
    );
  },

  /**
   * 启动操作员发射
   */
  async startOperator(id: string, apiBase?: string): Promise<{ success: boolean; message: string }> {
    return apiRequest<{ success: boolean; message: string }>(
      `/operators/${encodeURIComponent(id)}/start`,
      { method: 'POST' },
      apiBase
    );
  },

  /**
   * 停止操作员发射
   */
  async stopOperator(id: string, apiBase?: string): Promise<{ success: boolean; message: string }> {
    return apiRequest<{ success: boolean; message: string }>(
      `/operators/${encodeURIComponent(id)}/stop`,
      { method: 'POST' },
      apiBase
    );
  },

  // ========== 日志本管理API ==========

  /**
   * 获取所有日志本列表
   */
  async getLogBooks(apiBase?: string): Promise<LogBookListResponse> {
    return apiRequest<LogBookListResponse>('/logbooks', undefined, apiBase);
  },

  /**
   * 获取特定日志本详情
   */
  async getLogBook(id: string, apiBase?: string): Promise<LogBookDetailResponse> {
    return apiRequest<LogBookDetailResponse>(`/logbooks/${encodePathSegment(id)}`, undefined, apiBase);
  },

  async retryOpenLogBook(
    id: string,
    request: LogbookIdempotentMutationHeaders,
    apiBase?: string,
  ): Promise<LogbookRecoveryRetryResponse> {
    return apiRequest<LogbookRecoveryRetryResponse>(
      `/logbooks/${encodePathSegment(id)}/recovery/retry`,
      { method: 'POST', headers: { 'Idempotency-Key': request.idempotencyKey } },
      apiBase,
    );
  },

  async getLogbookBackupStatus(id: string, apiBase?: string): Promise<LogbookBackupStatusResponse> {
    return apiRequest<LogbookBackupStatusResponse>(
      `/logbooks/${encodePathSegment(id)}/backup`,
      undefined,
      apiBase,
    );
  },

  async createLogbookBackup(
    id: string,
    // The request body is empty (CreateLogbookBackupRequest is a strict `{}`); only headers vary.
    request: LogbookIdempotentMutationHeaders,
    apiBase?: string,
  ): Promise<LogbookBackupStatusResponse> {
    return apiRequest<LogbookBackupStatusResponse>(
      `/logbooks/${encodePathSegment(id)}/backup`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': request.idempotencyKey },
        body: JSON.stringify({}),
      },
      apiBase,
    );
  },

  async downloadLogbookBackup(id: string, apiBase?: string): Promise<Blob> {
    return apiBlobRequest(`/logbooks/${encodePathSegment(id)}/backup/download`, undefined, apiBase);
  },

  async prepareLogbookRestore(
    id: string,
    // The request body is empty (PrepareLogbookRestoreRequest is a strict `{}`); only headers vary.
    request: LogbookConditionalMutationHeaders,
    apiBase?: string,
  ): Promise<LogbookRestorePreflightResponse> {
    return apiRequest<LogbookRestorePreflightResponse>(
      `/logbooks/${encodePathSegment(id)}/backup/restore/prepare`,
      {
        method: 'POST',
        headers: { 'If-Match': request.revision, 'Idempotency-Key': request.idempotencyKey },
        body: JSON.stringify({}),
      },
      apiBase,
    );
  },

  async restoreLogbook(
    id: string,
    request: RestoreLogbookRequest & LogbookConditionalMutationHeaders,
    apiBase?: string,
  ): Promise<LogbookBackupStatusResponse> {
    return apiRequest<LogbookBackupStatusResponse>(
      `/logbooks/${encodePathSegment(id)}/backup/restore`,
      {
        method: 'POST',
        headers: { 'If-Match': request.revision, 'Idempotency-Key': request.idempotencyKey },
        body: JSON.stringify({
          preflightToken: request.preflightToken,
          confirmation: request.confirmation,
        }),
      },
      apiBase,
    );
  },

  async downloadPreRestore(id: string, apiBase?: string): Promise<Blob> {
    return apiBlobRequest(
      `/logbooks/${encodePathSegment(id)}/backup/pre-restore/download`,
      undefined,
      apiBase,
    );
  },

  async retryUnsavedQso(
    id: string,
    attemptId: string,
    request: LogbookIdempotentMutationHeaders,
    apiBase?: string,
  ): Promise<LogbookUnsavedQsoRetryResponse> {
    return apiRequest<LogbookUnsavedQsoRetryResponse>(
      `/logbooks/${encodePathSegment(id)}/unsaved-qsos/${encodePathSegment(attemptId)}/retry`,
      { method: 'POST', headers: { 'Idempotency-Key': request.idempotencyKey } },
      apiBase,
    );
  },

  async discardUnsavedQso(
    id: string,
    attemptId: string,
    apiBase?: string,
  ): Promise<LogbookUnsavedQsoDiscardResponse> {
    return apiRequest<LogbookUnsavedQsoDiscardResponse>(
      `/logbooks/${encodePathSegment(id)}/unsaved-qsos/${encodePathSegment(attemptId)}`,
      { method: 'DELETE' },
      apiBase,
    );
  },

  /**
   * 创建新日志本
   */
  async createLogBook(
    logBookData: CreateLogBookRequest,
    apiBase?: string
  ): Promise<LogBookActionResponse> {
    return apiRequest<LogBookActionResponse>(
      '/logbooks',
      {
        method: 'POST',
        body: JSON.stringify(logBookData),
      },
      apiBase
    );
  },

  /**
   * 删除日志本
   */
  async deleteLogBook(id: string, apiBase?: string): Promise<LogBookActionResponse> {
    return apiRequest<LogBookActionResponse>(
      `/logbooks/${encodePathSegment(id)}`,
      { method: 'DELETE' },
      apiBase
    );
  },

  /**
   * 连接操作员到日志本
   */
  async connectOperatorToLogBook(
    logBookId: string,
    operatorId: string,
    apiBase?: string
  ): Promise<LogBookActionResponse> {
    return apiRequest<LogBookActionResponse>(
      `/logbooks/${encodePathSegment(logBookId)}/connect`,
      {
        method: 'POST',
        body: JSON.stringify({ operatorId }),
      },
      apiBase
    );
  },

  /**
   * 断开操作员与日志本的连接
   */
  async disconnectOperatorFromLogBook(operatorId: string, apiBase?: string): Promise<LogBookActionResponse> {
    return apiRequest<LogBookActionResponse>(
      `/logbooks/disconnect/${encodePathSegment(operatorId)}`,
      { method: 'POST' },
      apiBase
    );
  },

  /**
   * 查询日志本中的QSO记录
   */
  async getLogBookQSOs(id: string, options?: LogBookQSOQueryOptions, apiBase?: string): Promise<{ success: boolean; data: QSORecord[]; meta?: { total: number; totalRecords: number; offset: number; limit: number; hasFilters: boolean } }> {
    const baseUrl = apiBase || getConfiguredApiBase();
    const params = new URLSearchParams();
    
    if (options) {
      Object.entries(options).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          params.append(key, String(value));
        }
      });

      logger.debug('Building QSO query params:', {
        options,
        searchParams: params.toString()
      });
    }

    const url = `${baseUrl}/logbooks/${encodePathSegment(id)}/qsos${params.toString() ? '?' + params.toString() : ''}`;
    logger.debug('Request URL:', url);
    const res = await fetch(url, { headers: getAuthHeaders() });
    
    if (!res.ok) {
      throw new Error(`Failed to query QSO records: ${res.status} ${res.statusText}`);
    }
    
    return await res.json();
  },

  async getLogBookWorkedGrids(
    id: string,
    options?: LogBookWorkedGridQuery,
    apiBase?: string,
  ): Promise<LogBookWorkedGridResponse> {
    const baseUrl = apiBase || getConfiguredApiBase();
    const params = new URLSearchParams();

    if (options) {
      Object.entries(options).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          params.append(key, String(value));
        }
      });
    }

    const url = `${baseUrl}/logbooks/${encodePathSegment(id)}/worked-grids${params.toString() ? '?' + params.toString() : ''}`;
    const res = await fetch(url, { headers: getAuthHeaders() });

    if (!res.ok) {
      const errorData = await res.json().catch(() => null);
      if (errorData) {
        throw handleApiError(errorData, res.status);
      }
      throw new Error(`Failed to query worked logbook grids: ${res.status} ${res.statusText}`);
    }

    return await res.json();
  },

  /**
   * 导出日志本数据
   */
  async exportLogBook(id: string, options?: LogBookExportOptions, apiBase?: string): Promise<string> {
    const baseUrl = apiBase || getConfiguredApiBase();
    const params = new URLSearchParams();
    
    if (options) {
      Object.entries(options).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          params.append(key, String(value));
        }
      });
    }
    
    const url = `${baseUrl}/logbooks/${encodePathSegment(id)}/export${params.toString() ? '?' + params.toString() : ''}`;
    const res = await fetch(url, { headers: getAuthHeaders() });
    
    if (!res.ok) {
      throw new Error(`Failed to export logbook: ${res.status} ${res.statusText}`);
    }
    
    return await res.text();
  },

  async importLogBookFile(id: string, file: File, apiBase?: string): Promise<LogBookImportResponse> {
    const formData = new FormData();
    formData.append('file', file);

    return apiRequest<LogBookImportResponse>(
      `/logbooks/${encodePathSegment(id)}/import`,
      { method: 'POST', body: formData },
      apiBase
    );
  },

  /**
   * 手动补录新 QSO 记录
   */
  async createQSO(logbookId: string, data: CreateQSORequest, apiBase?: string): Promise<QSOActionResponse> {
    const baseUrl = apiBase || getConfiguredApiBase();
    const res = await fetch(`${baseUrl}/logbooks/${encodePathSegment(logbookId)}/qsos`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(data),
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.message || `Failed to create QSO record: ${res.status} ${res.statusText}`);
    }

    return await res.json();
  },

  async getIncompleteQsoCandidates(logbookId: string, query: Partial<IncompleteQsoQuery> = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') params.set(key, String(value));
    }
    const suffix = params.size ? `?${params.toString()}` : '';
    return IncompleteQsoListResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates${suffix}`,
    ));
  },

  async getIncompleteQsoHealth(logbookId: string) {
    return IncompleteQsoHealthResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates/health`,
    ));
  },

  async getIncompleteQsoCandidate(logbookId: string, id: string) {
    return IncompleteQsoDetailResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates/${encodePathSegment(id)}`,
    ));
  },

  async previewIncompleteQsos(logbookId: string, selection: IncompleteQsoSelection) {
    return IncompleteQsoPreviewResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates/preview`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection) },
    ));
  },

  async commitIncompleteQsos(logbookId: string, selection: IncompleteQsoSelection) {
    return IncompleteQsoCommitResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates/commit`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection) },
    ));
  },

  async getIncompleteQsoJob(logbookId: string, jobId: string) {
    return IncompleteQsoJobResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates/jobs/${encodePathSegment(jobId)}`,
    ));
  },

  async dismissIncompleteQsos(logbookId: string, selection: IncompleteQsoSelection) {
    return IncompleteQsoDismissResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates/dismiss`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection) },
    ));
  },

  async retryIncompleteQsoSync(logbookId: string, id: string) {
    return IncompleteQsoRetrySyncResponseSchema.parse(await apiRequest(
      `/logbooks/${encodePathSegment(logbookId)}/review-candidates/${encodePathSegment(id)}/retry-sync`,
      { method: 'POST' },
    ));
  },

  /**
   * 更新单条QSO记录
   */
  async updateQSO(logbookId: string, qsoId: string, updates: UpdateQSORequest, apiBase?: string): Promise<QSOActionResponse> {
    const baseUrl = apiBase || getConfiguredApiBase();
    const res = await fetch(`${baseUrl}/logbooks/${encodePathSegment(logbookId)}/qsos/${encodePathSegment(qsoId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(updates),
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.message || `Failed to update QSO record: ${res.status} ${res.statusText}`);
    }

    return await res.json();
  },

  /**
   * 删除单条QSO记录
   */
  async deleteQSO(logbookId: string, qsoId: string, apiBase?: string): Promise<QSOActionResponse> {
    const baseUrl = apiBase || getConfiguredApiBase();
    const res = await fetch(`${baseUrl}/logbooks/${encodePathSegment(logbookId)}/qsos/${encodePathSegment(qsoId)}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(errorData.message || `Failed to delete QSO record: ${res.status} ${res.statusText}`);
    }

    return await res.json();
  },


  /**
   * 获取日志本数据目录路径
   */
  async getLogbookDataPath(apiBase?: string): Promise<{ path: string }> {
    return apiRequest<{ path: string }>('/logbooks/data-path', undefined, apiBase);
  },

  // ========== PSKReporter API ==========

  /**
   * 获取 PSKReporter 配置
   */
  async getPSKReporterConfig(apiBase?: string): Promise<{ success: boolean; data: PSKReporterConfig }> {
    return apiRequest<{ success: boolean; data: PSKReporterConfig }>(
      '/pskreporter/config',
      undefined,
      apiBase
    );
  },

  /**
   * 更新 PSKReporter 配置
   */
  async updatePSKReporterConfig(
    config: Partial<PSKReporterConfig>,
    apiBase?: string
  ): Promise<{ success: boolean; message: string; data: PSKReporterConfig }> {
    return apiRequest<{ success: boolean; message: string; data: PSKReporterConfig }>(
      '/pskreporter/config',
      {
        method: 'PUT',
        body: JSON.stringify(config),
      },
      apiBase
    );
  },

  /**
   * 获取 PSKReporter 运行状态
   */
  async getPSKReporterStatus(apiBase?: string): Promise<{ success: boolean; data: PSKReporterStatus }> {
    return apiRequest<{ success: boolean; data: PSKReporterStatus }>(
      '/pskreporter/status',
      undefined,
      apiBase
    );
  },

  /** Reception feedback setting (reports of other stations hearing this station). */
  async getPSKReporterReceptionConfig(
    apiBase?: string,
  ): Promise<{ success: boolean; data: PSKReporterReceptionConfig }> {
    return apiRequest<{ success: boolean; data: PSKReporterReceptionConfig }>(
      '/pskreporter/reception/config',
      undefined,
      apiBase
    );
  },

  async updatePSKReporterReceptionConfig(
    config: Partial<PSKReporterReceptionConfig>,
    apiBase?: string
  ): Promise<{ success: boolean; data: PSKReporterReceptionConfig }> {
    return apiRequest<{ success: boolean; data: PSKReporterReceptionConfig }>(
      '/pskreporter/reception/config',
      {
        method: 'PUT',
        body: JSON.stringify(config),
      },
      apiBase
    );
  },

  // ========== rigctld 桥接 API ==========

  /** Read the current rigctld bridge status (config + running state + clients). */
  async getRigctldStatus(apiBase?: string): Promise<import('@tx5dr/contracts').RigctldStatus> {
    return apiRequest<import('@tx5dr/contracts').RigctldStatus>(
      '/rigctld/status',
      undefined,
      apiBase,
    );
  },

  /**
   * Update rigctld bridge configuration and reconcile the listener.
   * Requires `execute:RigctldBridge` ability.
   */
  async updateRigctldConfig(
    patch: Partial<import('@tx5dr/contracts').RigctldBridgeConfig>,
    apiBase?: string,
  ): Promise<import('@tx5dr/contracts').RigctldStatus> {
    return apiRequest<import('@tx5dr/contracts').RigctldStatus>(
      '/rigctld/config',
      { method: 'PUT', body: JSON.stringify(patch) },
      apiBase,
    );
  },

  // ========== Profile 管理 API ==========

  async getProfiles(apiBase?: string): Promise<ProfileListResponse> {
    return apiRequest<ProfileListResponse>(
      '/profiles',
      {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      },
      apiBase,
    );
  },

  async createProfile(data: CreateProfileRequest, apiBase?: string): Promise<ProfileActionResponse> {
    return apiRequest<ProfileActionResponse>(
      '/profiles',
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
      apiBase
    );
  },

  async updateProfile(id: string, data: UpdateProfileRequest, apiBase?: string): Promise<ProfileActionResponse> {
    return apiRequest<ProfileActionResponse>(
      `/profiles/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(data),
      },
      apiBase
    );
  },

  async deleteProfile(id: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>(
      `/profiles/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      apiBase
    );
  },

  async reorderProfiles(profileIds: string[], apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>(
      '/profiles/reorder',
      {
        method: 'PUT',
        body: JSON.stringify({ profileIds }),
      },
      apiBase
    );
  },

  async activateProfile(id: string, apiBase?: string): Promise<ActivateProfileResponse> {
    return apiRequest<ActivateProfileResponse>(
      `/profiles/${encodeURIComponent(id)}/activate`,
      { method: 'POST' },
      apiBase
    );
  },

  // ========== Radio Power ==========

  async setRadioPower(
    data: import('@tx5dr/contracts').RadioPowerRequest,
    apiBase?: string
  ): Promise<import('@tx5dr/contracts').RadioPowerResponse> {
    return apiRequest<import('@tx5dr/contracts').RadioPowerResponse>(
      '/radio/power',
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
      apiBase
    );
  },

  async getRadioPowerSupport(
    profileId: string,
    apiBase?: string
  ): Promise<import('@tx5dr/contracts').RadioPowerSupportInfo> {
    return apiRequest<import('@tx5dr/contracts').RadioPowerSupportInfo>(
      `/radio/power/support?profileId=${encodeURIComponent(profileId)}`,
      undefined,
      apiBase
    );
  },

  // ========== 系统信息 ==========

  async getNetworkInfo(apiBase?: string): Promise<NetworkInfo> {
    return apiRequest<NetworkInfo>('/system/network-info', undefined, apiBase);
  },

  async setUpdateChannel(channel: 'release' | 'nightly'): Promise<{ channel: 'release' | 'nightly' }> {
    return apiRequest('/system/update-preferences', { method: 'PUT', body: JSON.stringify({ channel }) });
  },

  async getSystemUpdateStatus(apiBase?: string): Promise<SystemUpdateStatus> {
    return apiRequest<SystemUpdateStatus>('/system/update-status', undefined, apiBase);
  },

  async getSystemLoggingSettings(apiBase?: string): Promise<SystemLoggingSettings> {
    return apiRequest<SystemLoggingSettings>('/system/logging', undefined, apiBase);
  },

  async updateSystemLoggingSettings(
    data: UpdateSystemLoggingSettingsRequest,
    apiBase?: string,
  ): Promise<SystemLoggingSettings> {
    return apiRequest<SystemLoggingSettings>(
      '/system/logging',
      {
        method: 'PUT',
        body: JSON.stringify(data),
      },
      apiBase,
    );
  },

  async getObservabilityStatus(apiBase?: string): Promise<ObservabilityStatus> {
    return apiRequest<ObservabilityStatus>('/settings/observability', undefined, apiBase);
  },

  async updateObservabilitySettings(
    data: UpdateObservabilitySettingsRequest,
    apiBase?: string,
  ): Promise<ObservabilityStatus> {
    return apiRequest<ObservabilityStatus>(
      '/settings/observability',
      { method: 'PUT', body: JSON.stringify(data) },
      apiBase,
    );
  },

  async getDiagnosticLogSources(apiBase?: string): Promise<DiagnosticLogSourcesResponse> {
    return apiRequest<DiagnosticLogSourcesResponse>('/diagnostics/log-sources', undefined, apiBase);
  },

  async uploadDiagnosticLogs(
    data: CreateDiagnosticUploadRequest,
    apiBase?: string,
  ): Promise<DiagnosticUploadReceipt> {
    return apiRequest<DiagnosticUploadReceipt>(
      '/diagnostics/uploads',
      { method: 'POST', body: JSON.stringify(data) },
      apiBase,
    );
  },

  /** Uploads previously submitted from this station, newest first. */
  async getDiagnosticUploadHistory(apiBase?: string): Promise<DiagnosticUploadHistoryResponse> {
    return apiRequest<DiagnosticUploadHistoryResponse>('/diagnostics/uploads', undefined, apiBase);
  },

  async getClockStatus(apiBase?: string): Promise<ClockStatusDetail> {
    return apiRequest<ClockStatusDetail>('/system/clock', undefined, apiBase);
  },

  async getNtpServerListSettings(apiBase?: string): Promise<NtpServerListSettings> {
    return apiRequest<NtpServerListSettings>('/system/clock/settings', undefined, apiBase);
  },

  async updateNtpServerListSettings(
    data: UpdateNtpServerListRequest,
    apiBase?: string,
  ): Promise<NtpServerListSettings> {
    return apiRequest<NtpServerListSettings>(
      '/system/clock/settings',
      {
        method: 'PUT',
        body: JSON.stringify(data),
      },
      apiBase,
    );
  },

  async setClockOffset(data: SetClockOffsetRequest, apiBase?: string): Promise<ClockStatusDetail> {
    return apiRequest<ClockStatusDetail>(
      '/system/clock/offset',
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
      apiBase
    );
  },

  async setClockAutoApply(data: SetClockAutoApplyRequest, apiBase?: string): Promise<ClockStatusDetail> {
    return apiRequest<ClockStatusDetail>(
      '/system/clock/auto-apply',
      {
        method: 'PUT',
        body: JSON.stringify(data),
      },
      apiBase,
    );
  },

  async measureClockOffset(apiBase?: string): Promise<ClockStatusDetail> {
    return apiRequest<ClockStatusDetail>(
      '/system/clock/measure',
      { method: 'POST' },
      apiBase
    );
  },

  // ========== 电台站基础信息 ==========

  /** Public build identity of the connected station (no authentication). */
  async getStationIdentity(apiBase?: string): Promise<StationIdentity> {
    return StationIdentitySchema.parse(await apiRequest<unknown>('/station/identity', undefined, apiBase));
  },

  async getStationInfo(apiBase?: string): Promise<StationInfoResponse> {
    return apiRequest<StationInfoResponse>('/station/info', undefined, apiBase);
  },

  async updateStationInfo(data: StationInfo, apiBase?: string): Promise<StationInfoResponse> {
    return apiRequest<StationInfoResponse>('/station/info', {
      method: 'PUT',
      body: JSON.stringify(data),
    }, apiBase);
  },

  // ========== Announcements ==========

  /** Published announcements the current user may see (works signed out too). */
  async getAnnouncements(apiBase?: string): Promise<AnnouncementListResponse> {
    return apiRequest<AnnouncementListResponse>('/announcements', undefined, apiBase);
  },

  /** Every announcement, drafts included; station editors only. */
  async getManagedAnnouncements(apiBase?: string): Promise<AnnouncementListResponse> {
    return apiRequest<AnnouncementListResponse>('/announcements/manage', undefined, apiBase);
  },

  async createAnnouncement(data: CreateAnnouncementRequest, apiBase?: string): Promise<AnnouncementResponse> {
    return apiRequest<AnnouncementResponse>('/announcements/manage', { method: 'POST', body: JSON.stringify(data) }, apiBase);
  },

  async updateAnnouncement(id: string, data: UpdateAnnouncementRequest, apiBase?: string): Promise<AnnouncementResponse> {
    return apiRequest<AnnouncementResponse>(`/announcements/manage/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }, apiBase);
  },

  async publishAnnouncement(id: string, data: PublishAnnouncementRequest = {}, apiBase?: string): Promise<AnnouncementResponse> {
    return apiRequest<AnnouncementResponse>(`/announcements/manage/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
      body: JSON.stringify(data),
    }, apiBase);
  },

  async withdrawAnnouncement(id: string, apiBase?: string): Promise<AnnouncementResponse> {
    return apiRequest<AnnouncementResponse>(`/announcements/manage/${encodeURIComponent(id)}/withdraw`, {
      method: 'POST',
      body: JSON.stringify({}),
    }, apiBase);
  },

  async deleteAnnouncement(id: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>(`/announcements/manage/${encodeURIComponent(id)}`, { method: 'DELETE' }, apiBase);
  },

  // ===== 呼号追踪 =====

  async getCallsignAiProvider() {
    return CallsignAiProviderInfoSchema.parse(await apiRequest('/callsigns/ai'));
  },

  async checkCallsignAi(callsign: string, expectedProvider?: string | null) {
    const response = await apiRequest('/callsigns/ai', {
      method: 'POST', body: JSON.stringify({ callsign, expectedProvider }),
    });
    return CallsignAiResultSchema.parse(response);
  },

  async getCallsignAiSettings(): Promise<CallsignAiSettings> {
    return CallsignAiSettingsSchema.parse(await apiRequest('/callsigns/ai/settings'));
  },

  async updateCallsignAiSettings(settings: UpdateCallsignAiSettingsRequest): Promise<CallsignAiSettings> {
    const response = await apiRequest('/callsigns/ai/settings', { method: 'PUT', body: JSON.stringify(settings) });
    return CallsignAiSettingsSchema.parse(response);
  },

  async getCallsignTracking(callsign: string, apiBase?: string): Promise<{
    success: boolean;
    data: {
      grid?: string;
      gridSource?: 'cq' | 'call';
      snrHistory: { snr: number; timestamp: number }[];
      lastSeenMs: number;
    } | null;
  }> {
    return apiRequest(`/callsigns/${encodeURIComponent(callsign)}/tracking`, undefined, apiBase);
  },

  // ===== OpenWebRX SDR 站点管理 =====

  async getOpenWebRXStations(apiBase?: string): Promise<{ stations: OpenWebRXStationConfig[] }> {
    return apiRequest<{ stations: OpenWebRXStationConfig[] }>('/openwebrx/stations', undefined, apiBase);
  },

  async addOpenWebRXStation(data: Omit<OpenWebRXStationConfig, 'id'>, apiBase?: string): Promise<{ success: boolean; station: OpenWebRXStationConfig }> {
    return apiRequest<{ success: boolean; station: OpenWebRXStationConfig }>('/openwebrx/stations', {
      method: 'POST',
      body: JSON.stringify(data),
    }, apiBase);
  },

  async updateOpenWebRXStation(id: string, data: Partial<Omit<OpenWebRXStationConfig, 'id'>>, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>(`/openwebrx/stations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }, apiBase);
  },

  async removeOpenWebRXStation(id: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>(`/openwebrx/stations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }, apiBase);
  },

  async testOpenWebRXUrl(url: string, apiBase?: string): Promise<OpenWebRXTestResult> {
    return apiRequest<OpenWebRXTestResult>('/openwebrx/test-url', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }, apiBase);
  },

  async startOpenWebRXListen(options: OpenWebRXListenStart, apiBase?: string): Promise<{ success: boolean; status: OpenWebRXListenStatus }> {
    return apiRequest<{ success: boolean; status: OpenWebRXListenStatus }>('/openwebrx/listen/start', {
      method: 'POST',
      body: JSON.stringify(options),
    }, apiBase);
  },

  async stopOpenWebRXListen(apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>('/openwebrx/listen/stop', {
      method: 'POST',
    }, apiBase);
  },

  async tuneOpenWebRXListen(options: OpenWebRXListenTune, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>('/openwebrx/listen/tune', {
      method: 'POST',
      body: JSON.stringify(options),
    }, apiBase);
  },

  async getOpenWebRXListenStatus(apiBase?: string): Promise<{ status: OpenWebRXListenStatus | null }> {
    return apiRequest<{ status: OpenWebRXListenStatus | null }>('/openwebrx/listen/status', undefined, apiBase);
  },

  async getRealtimeSession(body: RealtimeSessionRequest, apiBase?: string): Promise<RealtimeSessionResponse> {
    return apiRequest<RealtimeSessionResponse>('/realtime/session', {
      method: 'POST',
      body: JSON.stringify(body),
    }, apiBase);
  },

  async getRealtimeStats(query: RealtimeStatsRequest, apiBase?: string): Promise<RealtimeStatsResponse> {
    const params = new URLSearchParams({
      scope: query.scope,
      ...(query.previewSessionId ? { previewSessionId: query.previewSessionId } : {}),
    });
    return apiRequest<RealtimeStatsResponse>(`/realtime/stats?${params.toString()}`, undefined, apiBase);
  },

  async getRealtimeVoiceTxStats(scope: 'radio', apiBase?: string): Promise<RealtimeVoiceTxStatsResponse> {
    const params = new URLSearchParams({ scope });
    return apiRequest<RealtimeVoiceTxStatsResponse>(`/realtime/tx-stats?${params.toString()}`, undefined, apiBase);
  },

  async getAndroidOperatorAudioStatus(apiBase?: string): Promise<{ success: boolean; status: AndroidOperatorAudioStatus }> {
    return apiRequest<{ success: boolean; status: AndroidOperatorAudioStatus }>('/voice/android-audio/status', undefined, apiBase);
  },

  async prepareAndroidOperatorAudio(apiBase?: string): Promise<{ success: boolean; status: AndroidOperatorAudioStatus }> {
    return apiRequest<{ success: boolean; status: AndroidOperatorAudioStatus }>('/voice/android-audio/prepare', {
      method: 'POST',
    }, apiBase);
  },

  async setAndroidOperatorAudioGain(micGainDb: number, apiBase?: string): Promise<{ success: boolean; status: AndroidOperatorAudioStatus }> {
    return apiRequest<{ success: boolean; status: AndroidOperatorAudioStatus }>('/voice/android-audio/gain', {
      method: 'POST',
      body: JSON.stringify({ micGainDb }),
    }, apiBase);
  },

  async setAndroidOperatorAudioMonitorGain(monitorGainDb: number, apiBase?: string): Promise<{ success: boolean; status: AndroidOperatorAudioStatus }> {
    return apiRequest<{ success: boolean; status: AndroidOperatorAudioStatus }>('/voice/android-audio/monitor/gain', {
      method: 'POST',
      body: JSON.stringify({ monitorGainDb }),
    }, apiBase);
  },

  async releaseAndroidOperatorAudio(apiBase?: string): Promise<{ success: boolean; status: AndroidOperatorAudioStatus }> {
    return apiRequest<{ success: boolean; status: AndroidOperatorAudioStatus }>('/voice/android-audio/release', {
      method: 'POST',
    }, apiBase);
  },

  async startAndroidOperatorAudioMonitor(apiBase?: string): Promise<{ success: boolean; status: AndroidOperatorAudioStatus }> {
    return apiRequest<{ success: boolean; status: AndroidOperatorAudioStatus }>('/voice/android-audio/monitor/start', {
      method: 'POST',
    }, apiBase);
  },

  async stopAndroidOperatorAudioMonitor(apiBase?: string): Promise<{ success: boolean; status: AndroidOperatorAudioStatus }> {
    return apiRequest<{ success: boolean; status: AndroidOperatorAudioStatus }>('/voice/android-audio/monitor/stop', {
      method: 'POST',
    }, apiBase);
  },

  async getVoiceKeyerPanel(callsign: string, apiBase?: string): Promise<{ success: boolean; panel: VoiceKeyerPanel }> {
    return apiRequest<{ success: boolean; panel: VoiceKeyerPanel }>(
      `/voice/keyer/${encodeURIComponent(callsign)}`,
      undefined,
      apiBase,
    );
  },

  async updateVoiceKeyerPanel(
    callsign: string,
    body: VoiceKeyerPanelUpdate,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: VoiceKeyerPanel }> {
    return apiRequest<{ success: boolean; panel: VoiceKeyerPanel }>(
      `/voice/keyer/${encodeURIComponent(callsign)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
      apiBase,
    );
  },

  async updateVoiceKeyerSlot(
    callsign: string,
    slotId: string,
    body: VoiceKeyerSlotUpdate,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: VoiceKeyerPanel }> {
    return apiRequest<{ success: boolean; panel: VoiceKeyerPanel }>(
      `/voice/keyer/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
      apiBase,
    );
  },

  async uploadVoiceKeyerSlot(
    callsign: string,
    slotId: string,
    wav: Blob,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: VoiceKeyerPanel }> {
    const formData = new FormData();
    formData.append('audio', wav, `${slotId}.wav`);
    return apiRequest<{ success: boolean; panel: VoiceKeyerPanel }>(
      `/voice/keyer/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}/audio`,
      {
        method: 'POST',
        body: formData,
      },
      apiBase,
    );
  },

  async deleteVoiceKeyerSlot(
    callsign: string,
    slotId: string,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: VoiceKeyerPanel }> {
    return apiRequest<{ success: boolean; panel: VoiceKeyerPanel }>(
      `/voice/keyer/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}/audio`,
      { method: 'DELETE' },
      apiBase,
    );
  },

  async getVoiceKeyerSlotAudio(callsign: string, slotId: string, apiBase?: string): Promise<Blob> {
    return apiBlobRequest(
      `/voice/keyer/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}/audio`,
      undefined,
      apiBase,
    );
  },

  // ===== CW Decoder API =====

  async getCWDecoderBackends(apiBase?: string): Promise<{ success: boolean; backends: import('@tx5dr/contracts').CWDecoderBackendDescriptor[] }> {
    return apiRequest<{ success: boolean; backends: import('@tx5dr/contracts').CWDecoderBackendDescriptor[] }>(
      '/cw/decoder/backends',
      undefined,
      apiBase,
    );
  },

  async getCWDecoderConfig(apiBase?: string): Promise<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }> {
    return apiRequest<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }>(
      '/cw/decoder/config',
      undefined,
      apiBase,
    );
  },

  async updateCWDecoderConfig(
    body: Partial<import('@tx5dr/contracts').CWDecoderConfig>,
    apiBase?: string,
  ): Promise<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }> {
    return apiRequest<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }>(
      '/cw/decoder/config',
      { method: 'PUT', body: JSON.stringify(body) },
      apiBase,
    );
  },

  async updateCWDecoderTuning(
    body: import('@tx5dr/contracts').CWDecoderTuningUpdate,
    apiBase?: string,
  ): Promise<{ success: boolean; status: import('@tx5dr/contracts').CWDecoderStatus }> {
    return apiRequest<{ success: boolean; status: import('@tx5dr/contracts').CWDecoderStatus }>(
      '/cw/decoder/tuning',
      { method: 'PATCH', body: JSON.stringify(body) },
      apiBase,
    );
  },

  async startCWDecoder(
    body: Partial<import('@tx5dr/contracts').CWDecoderConfig> = {},
    apiBase?: string,
  ): Promise<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }> {
    return apiRequest<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }>(
      '/cw/decoder/start',
      { method: 'POST', body: JSON.stringify(body) },
      apiBase,
    );
  },

  async stopCWDecoder(apiBase?: string): Promise<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }> {
    return apiRequest<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }>(
      '/cw/decoder/stop',
      { method: 'POST' },
      apiBase,
    );
  },

  async clearCWDecoderTranscript(apiBase?: string): Promise<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }> {
    return apiRequest<{ success: boolean; config: import('@tx5dr/contracts').CWDecoderConfig; status: import('@tx5dr/contracts').CWDecoderStatus }>(
      '/cw/decoder/clear',
      { method: 'POST' },
      apiBase,
    );
  },

  // ===== CW Keyer API =====

  async getCWKeyerConfig(apiBase?: string): Promise<{ success: boolean; config: import('@tx5dr/contracts').CWKeyerConfig | null }> {
    return apiRequest<{ success: boolean; config: import('@tx5dr/contracts').CWKeyerConfig | null }>(
      '/cw/config',
      undefined,
      apiBase,
    );
  },

  async updateCWKeyerConfig(
    body: { backend?: import('@tx5dr/contracts').CWKeyerBackend; wpm?: number },
    apiBase?: string,
  ): Promise<{ success: boolean; config: import('@tx5dr/contracts').CWKeyerConfig }> {
    return apiRequest<{ success: boolean; config: import('@tx5dr/contracts').CWKeyerConfig }>(
      '/cw/config',
      { method: 'PUT', body: JSON.stringify(body) },
      apiBase,
    );
  },

  async getCWMessagePanel(callsign: string, apiBase?: string): Promise<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }> {
    return apiRequest<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }>(
      `/cw/panel/${encodeURIComponent(callsign)}`,
      undefined,
      apiBase,
    );
  },

  async updateCWMessagePanel(
    callsign: string,
    body: { slotCount: number },
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }> {
    return apiRequest<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }>(
      `/cw/panel/${encodeURIComponent(callsign)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      apiBase,
    );
  },

  async updateCWMessageSlot(
    callsign: string,
    slotId: string,
    body: { label?: string; text?: string; repeatEnabled?: boolean; repeatIntervalSec?: number },
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }> {
    return apiRequest<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }>(
      `/cw/panel/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      apiBase,
    );
  },

  async deleteCWMessageSlot(
    callsign: string,
    slotId: string,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }> {
    return apiRequest<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }>(
      `/cw/panel/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}`,
      { method: 'DELETE' },
      apiBase,
    );
  },

  async swapCWMessageSlots(
    callsign: string,
    slotIdA: string,
    slotIdB: string,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }> {
    return apiRequest<{ success: boolean; panel: import('@tx5dr/contracts').CWMessagePanel }>(
      `/cw/panel/${encodeURIComponent(callsign)}/slots/swap`,
      { method: 'POST', body: JSON.stringify({ slotIdA, slotIdB }) },
      apiBase,
    );
  },

  // ===== RTTY API =====

  async getRttyState(apiBase?: string): Promise<{
    success: boolean;
    config: import('@tx5dr/contracts').RttyConfig;
    txStatus: import('@tx5dr/contracts').RttyTxStatus | null;
    decoderStatus: import('@tx5dr/contracts').RttyDecoderStatus | null;
    scan?: import('@tx5dr/contracts').RttyScanUpdate | null;
    /** Received text of the current transcript, as a `replay` characters event. */
    transcript?: import('@tx5dr/contracts').RttyDecoderEvent | null;
  }> {
    return apiRequest('/rtty/state', undefined, apiBase);
  },

  async updateRttyConfig(
    patch: import('@tx5dr/contracts').RttyConfigPatch,
    apiBase?: string,
  ): Promise<{ success: boolean; config: import('@tx5dr/contracts').RttyConfig }> {
    return apiRequest('/rtty/config', { method: 'PUT', body: JSON.stringify(patch) }, apiBase);
  },

  async previewRttyTuning(centerHz: number, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest('/rtty/tuning', { method: 'PATCH', body: JSON.stringify({ centerHz }) }, apiBase);
  },

  async clearRttyTranscript(apiBase?: string): Promise<{ success: boolean; status: import('@tx5dr/contracts').RttyDecoderStatus | null }> {
    return apiRequest('/rtty/decoder/clear', { method: 'POST' }, apiBase);
  },

  async getRttyMessagePanel(callsign: string, apiBase?: string): Promise<{ success: boolean; panel: import('@tx5dr/contracts').KeyboardMessagePanel }> {
    return apiRequest(`/rtty/panel/${encodeURIComponent(callsign)}`, undefined, apiBase);
  },

  async updateRttyMessagePanel(
    callsign: string,
    body: { slotCount: number },
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').KeyboardMessagePanel }> {
    return apiRequest(`/rtty/panel/${encodeURIComponent(callsign)}`, { method: 'PATCH', body: JSON.stringify(body) }, apiBase);
  },

  async updateRttyMessageSlot(
    callsign: string,
    slotId: string,
    body: import('@tx5dr/contracts').KeyboardMessageSlotUpdate,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').KeyboardMessagePanel }> {
    return apiRequest(
      `/rtty/panel/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      apiBase,
    );
  },

  async deleteRttyMessageSlot(
    callsign: string,
    slotId: string,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').KeyboardMessagePanel }> {
    return apiRequest(
      `/rtty/panel/${encodeURIComponent(callsign)}/slots/${encodeURIComponent(slotId)}`,
      { method: 'DELETE' },
      apiBase,
    );
  },

  async swapRttyMessageSlots(
    callsign: string,
    slotIdA: string,
    slotIdB: string,
    apiBase?: string,
  ): Promise<{ success: boolean; panel: import('@tx5dr/contracts').KeyboardMessagePanel }> {
    return apiRequest(
      `/rtty/panel/${encodeURIComponent(callsign)}/slots/swap`,
      { method: 'POST', body: JSON.stringify({ slotIdA, slotIdB }) },
      apiBase,
    );
  },

  // ===== 插件系统 API =====

  async getPlugins(apiBase?: string): Promise<import('@tx5dr/contracts').PluginSystemSnapshot> {
    return apiRequest('/plugins', undefined, apiBase);
  },

  async getPluginRuntimeInfo(apiBase?: string): Promise<PluginRuntimeInfo> {
    return apiRequest('/plugins/runtime-info', undefined, apiBase);
  },

  /** Marketplace index resolved against this Host's bundled Plugin API. */
  async getPluginMarketCatalog(apiBase?: string): Promise<PluginMarketCatalogResponse> {
    return apiRequest('/plugins/market/catalog', undefined, apiBase);
  },

  /** Installs the newest compatible version, or exactly `version` when the user confirmed one. */
  async installPluginFromMarket(
    name: string,
    version?: string,
    apiBase?: string,
  ): Promise<PluginMarketInstallResult> {
    return apiRequest(`/plugins/market/${encodeURIComponent(name)}/install`, {
      method: 'POST',
      body: JSON.stringify(version ? { version } : {}),
    }, apiBase);
  },

  /** Replaces an installed plugin; a pinned `version` may be lower than the installed one. */
  async updatePluginFromMarket(
    name: string,
    version?: string,
    apiBase?: string,
  ): Promise<PluginMarketInstallResult> {
    return apiRequest(`/plugins/market/${encodeURIComponent(name)}/update`, {
      method: 'POST',
      body: JSON.stringify(version ? { version } : {}),
    }, apiBase);
  },

  async uninstallPluginFromMarket(name: string, apiBase?: string): Promise<PluginMarketInstallResult> {
    return apiRequest(`/plugins/market/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }, apiBase);
  },

  async enablePlugin(name: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/plugins/${name}/enable`, { method: 'POST' }, apiBase);
  },

  async disablePlugin(name: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/plugins/${name}/disable`, { method: 'POST' }, apiBase);
  },

  async reloadPlugin(name: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/plugins/${name}/reload`, { method: 'POST' }, apiBase);
  },

  async rescanPlugins(apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest('/plugins/rescan', { method: 'POST' }, apiBase);
  },

  async getPluginGlobalSettings(name: string, apiBase?: string): Promise<{ settings: Record<string, unknown> }> {
    return apiRequest(`/plugins/${name}/settings`, undefined, apiBase);
  },

  async updatePluginGlobalSettings(name: string, settings: Record<string, unknown>, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/plugins/${name}/settings`, {
      method: 'PUT',
      body: JSON.stringify({ settings }),
    }, apiBase);
  },

  async getPluginOperatorSettings(pluginName: string, operatorId: string, apiBase?: string): Promise<{ settings: Record<string, unknown> }> {
    return apiRequest(`/plugins/${pluginName}/operator/${operatorId}/settings`, undefined, apiBase);
  },

  async updatePluginOperatorSettings(pluginName: string, operatorId: string, settings: Record<string, unknown>, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/plugins/${pluginName}/operator/${operatorId}/settings`, {
      method: 'PUT',
      body: JSON.stringify({ settings }),
    }, apiBase);
  },

  async setOperatorStrategyPlugin(operatorId: string, pluginName: string, apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest(`/plugins/operators/${operatorId}/strategy`, {
      method: 'PUT',
      body: JSON.stringify({ pluginName }),
    }, apiBase);
  },

  async reloadPlugins(apiBase?: string): Promise<{ success: boolean }> {
    return apiRequest('/plugins/reload', { method: 'POST' }, apiBase);
  },
}

// 为了向后兼容,也导出单独的函数
export const {
  // 认证函数
  getAuthStatus,
  login,
  getAuthMe,
  getSelfShareToken,
  getOAuthPending,
  getTokens,
  createToken,
  updateToken: updateAuthToken,
  unlinkOAuthLink,
  revokeToken,
  regenerateToken,
  getHello,
  getBootstrapStatus,
  retryBootstrapStatus,
  getAudioDevices,
  getAudioSettings,
  updateAudioSettings,
  resolveAudioSettings,
  getSpectrumSettings,
  updateSpectrumSettings,
  getTciSpectrumSettings,
  updateTciSpectrumSettings,
  getAvailableModes,
  getCurrentMode,
  switchMode,
  // 设置管理函数
  getFT8Settings,
  updateFT8Settings,
  // 操作员管理函数
  getOperators,
  getOperator,
  createOperator,
  updateOperator,
  deleteOperator,
  startOperator,
  stopOperator,
  // 日志本管理函数
  getLogBooks,
  getLogBook,
  retryOpenLogBook,
  createLogBook,
  deleteLogBook,
  connectOperatorToLogBook,
  disconnectOperatorFromLogBook,
  getLogBookQSOs,
  getLogBookWorkedGrids,
  exportLogBook,
  importLogBookFile,
  createQSO,
  updateQSO,
  deleteQSO,
  // 日志本数据路径
  getLogbookDataPath
  ,getRadioConfig
  ,updateRadioConfig
  ,getSupportedRigs
  ,getSerialPorts
  ,testRadio
  ,testPTT
  ,testCWKeyer
  ,getPresetFrequencies
  ,getLastFrequency
  ,setRadioFrequency
  ,setRadioDdsFrequency
  // 天调控制函数
  ,getTunerCapabilities
  ,getTunerStatus
  ,setTuner
  ,startTuning
  ,setFakeFrequency
  // PSKReporter 函数
  ,getPSKReporterConfig
  ,updatePSKReporterConfig
  ,getPSKReporterStatus
  ,getPSKReporterReceptionConfig
  ,updatePSKReporterReceptionConfig
  // rigctld bridge 函数
  ,getRigctldStatus
  ,updateRigctldConfig
  // Profile 管理函数
  ,getProfiles
  ,createProfile
  ,updateProfile: updateProfile
  ,deleteProfile
  ,reorderProfiles
  ,activateProfile
  // 电台站基础信息函数
  ,getStationInfo
  ,updateStationInfo
  // OpenWebRX SDR 函数
  ,getOpenWebRXStations
  ,addOpenWebRXStation
  ,updateOpenWebRXStation
  ,removeOpenWebRXStation
  ,testOpenWebRXUrl
  ,startOpenWebRXListen
  ,stopOpenWebRXListen
  ,tuneOpenWebRXListen
  ,getOpenWebRXListenStatus
  ,getRealtimeSession
  ,getRealtimeStats
  ,getRealtimeVoiceTxStats
  ,getCWDecoderBackends
  ,getCWDecoderConfig
  ,updateCWDecoderConfig
  ,updateCWDecoderTuning
  ,startCWDecoder
  ,stopCWDecoder
  ,clearCWDecoderTranscript
  // 插件系统函数
  ,getPlugins
  ,getPluginRuntimeInfo
  ,getPluginMarketCatalog
  ,installPluginFromMarket
  ,updatePluginFromMarket
  ,uninstallPluginFromMarket
  ,enablePlugin
  ,disablePlugin
  ,reloadPlugin
  ,rescanPlugins
  ,getPluginGlobalSettings
  ,updatePluginGlobalSettings
  ,getPluginOperatorSettings
  ,updatePluginOperatorSettings
  ,setOperatorStrategyPlugin
  ,reloadPlugins
  ,getSystemLoggingSettings
  ,updateSystemLoggingSettings
  ,getObservabilityStatus
  ,updateObservabilitySettings
  ,getDiagnosticLogSources
  ,uploadDiagnosticLogs
  ,getDiagnosticUploadHistory
  ,getNtpServerListSettings
  ,updateNtpServerListSettings
  ,setClockAutoApply
} = api;
