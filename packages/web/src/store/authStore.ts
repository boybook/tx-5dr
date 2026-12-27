import React, { createContext, useContext, useReducer, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react';
import { createMongoAbility, type MongoAbility, type RawRuleOf } from '@casl/ability';
import { api, configureAuthToken } from '@tx5dr/core';
import { hasDesktopCapability } from '../utils/desktopBridge';
import { StationSessionReplySchema, type StationSessionEvent, buildAbilityRules, type PermissionGrant, type AppAction, type AppSubject } from '@tx5dr/contracts';
import type { UserRole, AuthStatus, AuthMeResponse, LoginResponse, OAuthPendingInfoResponse, LoginRequest, PasswordLoginRequest } from '@tx5dr/contracts';
import i18n from '../i18n/index';
import { addToast } from '../utils/toast';
import { createLogger } from '../utils/logger';

const logger = createLogger('AuthStore');

// ===== 认证状态 =====

export interface AuthState {
  /** 是否已完成初始化检查 */
  initialized: boolean;
  /** 当前会话身份是否已收敛，可安全建立业务 WebSocket */
  sessionResolved: boolean;
  /** 服务端是否启用认证 */
  authEnabled: boolean;
  /** 是否允许公开查看 */
  allowPublicViewing: boolean;
  /** JWT Token */
  jwt: string | null;
  /** 当前用户角色（null = 未认证） */
  role: UserRole | null;
  /** Token 标签 */
  label: string | null;
  /** 被授权的操作员 ID */
  operatorIds: string[];
  /** 操作员数量上限 */
  maxOperators?: number;
  /** CASL permission grants */
  permissionGrants?: PermissionGrant[];
  /** 是否为未认证的公开观察者 */
  isPublicViewer: boolean;
  /** 登录错误信息 */
  loginError: string | null;
  /** 登录中 */
  loginLoading: boolean;
  /** 等待绑定到现有账号的 OAuth 身份（浏览器 cookie + 提供商显示名） */
  oauthPending: OAuthPendingInfoResponse | null;
  /** OAuth 回调返回的错误码 */
  oauthError: string | null;
}

export type AuthAction =
  | { type: 'INIT_NO_AUTH' }
  | { type: 'AUTH_STATUS_LOADED'; payload: { allowPublicViewing: boolean } }
  | { type: 'LOGIN_START' }
  | { type: 'LOGIN_SUCCESS'; payload: { jwt: string; role: UserRole; label: string; operatorIds: string[]; maxOperators?: number; permissionGrants?: PermissionGrant[] } }
  | { type: 'LOGIN_FAIL'; payload: string }
  | { type: 'SET_PUBLIC_VIEWER' }
  | { type: 'RESTORE_SESSION'; payload: { jwt: string; role: UserRole; label: string; operatorIds: string[]; maxOperators?: number; permissionGrants?: PermissionGrant[] } }
  | { type: 'RESOLVE_UNAUTHENTICATED' }
  | { type: 'LOGOUT' }
  | { type: 'CLEAR_LOGIN_ERROR' }
  | { type: 'SET_OAUTH_PENDING'; payload: OAuthPendingInfoResponse }
  | { type: 'CLEAR_OAUTH_PENDING' }
  | { type: 'SET_OAUTH_ERROR'; payload: string }
  | { type: 'CLEAR_OAUTH_ERROR' };

const initialAuthState: AuthState = {
  initialized: false,
  sessionResolved: false,
  authEnabled: false,
  allowPublicViewing: true,
  jwt: null,
  role: null,
  label: null,
  operatorIds: [],
  isPublicViewer: false,
  loginError: null,
  loginLoading: false,
  oauthPending: null,
  oauthError: null,
};

function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'INIT_NO_AUTH':
      // 认证未启用 — 等同于 Admin（向后兼容）
      return {
        ...state,
        initialized: true,
        sessionResolved: true,
        authEnabled: false,
        role: 'admin' as UserRole,
        isPublicViewer: false,
      };

    case 'AUTH_STATUS_LOADED':
      return {
        ...state,
        initialized: true,
        sessionResolved: false,
        authEnabled: true,
        allowPublicViewing: action.payload.allowPublicViewing,
      };

    case 'LOGIN_START':
      return { ...state, loginLoading: true, loginError: null, oauthError: null };

    case 'LOGIN_SUCCESS':
      return {
        ...state,
        initialized: true,
        sessionResolved: true,
        authEnabled: true,
        jwt: action.payload.jwt,
        role: action.payload.role,
        label: action.payload.label,
        operatorIds: action.payload.operatorIds,
        maxOperators: action.payload.maxOperators,
        permissionGrants: action.payload.permissionGrants,
        isPublicViewer: false,
        loginLoading: false,
        loginError: null,
        oauthPending: null,
        oauthError: null,
      };

    case 'LOGIN_FAIL':
      return { ...state, loginLoading: false, loginError: action.payload };

    case 'SET_PUBLIC_VIEWER':
      return {
        ...state,
        initialized: true,
        sessionResolved: true,
        isPublicViewer: true,
        role: 'viewer' as UserRole,
        jwt: null,
        label: null,
        operatorIds: [],
        maxOperators: undefined,
        permissionGrants: undefined,
      };

    case 'RESTORE_SESSION':
      return {
        ...state,
        loginLoading: false,
        initialized: true,
        sessionResolved: true,
        jwt: action.payload.jwt,
        role: action.payload.role,
        label: action.payload.label,
        operatorIds: action.payload.operatorIds,
        maxOperators: action.payload.maxOperators,
        permissionGrants: action.payload.permissionGrants,
        isPublicViewer: false,
      };

    case 'RESOLVE_UNAUTHENTICATED':
      return {
        ...state,
        initialized: true,
        sessionResolved: true,
      };

    case 'LOGOUT':
      return {
        ...state,
        loginLoading: false,
        sessionResolved: true,
        jwt: null,
        role: state.authEnabled ? null : ('admin' as UserRole),
        label: null,
        operatorIds: [],
        maxOperators: undefined,
        permissionGrants: undefined,
        isPublicViewer: false,
        loginError: null,
        oauthPending: null,
        oauthError: null,
      };

    case 'CLEAR_LOGIN_ERROR':
      return { ...state, loginError: null };

    case 'SET_OAUTH_PENDING':
      return {
        ...state,
        oauthPending: action.payload,
        loginError: null,
        oauthError: null,
      };

    case 'CLEAR_OAUTH_PENDING':
      return { ...state, oauthPending: null, loginLoading: false, loginError: null };

    case 'SET_OAUTH_ERROR':
      return { ...state, oauthError: action.payload, loginError: null };

    case 'CLEAR_OAUTH_ERROR':
      return { ...state, oauthError: null };

    default:
      return state;
  }
}

export function getHashParam(hash: string, key: string): string | null {
  if (!hash.startsWith('#')) return null;
  return new URLSearchParams(hash.slice(1)).get(key);
}

export function getBrowserLoginCode(hash: string): string | null {
  return getHashParam(hash, 'browser_login_code');
}

const AUTH_HASH_PARAMS = [
  'browser_login_code',
  'oauth_login_code',
  'oauth_pending',
  'oauth_provider',
  'oauth_error',
  'oauth_bind',
] as const;

export function buildUrlWithoutAuthCredentials(location: Pick<Location, 'pathname' | 'search' | 'hash'>): string {
  const params = new URLSearchParams(location.search);
  params.delete('auth_token');
  const query = params.toString();

  let hash = location.hash;
  if (hash.startsWith('#')) {
    const hashParams = new URLSearchParams(hash.slice(1));
    let changed = false;
    for (const key of AUTH_HASH_PARAMS) {
      if (hashParams.has(key)) {
        hashParams.delete(key);
        changed = true;
      }
    }
    if (changed) {
      const cleanHash = hashParams.toString();
      hash = cleanHash ? `#${cleanHash}` : '';
    }
  }

  return `${location.pathname}${query ? `?${query}` : ''}${hash}`;
}

export function buildUrlWithoutAuthToken(location: Pick<Location, 'pathname' | 'search' | 'hash'>): string {
  return buildUrlWithoutAuthCredentials(location);
}

interface UrlCredentialClient {
  exchangeBrowserLoginCode: (request: { code: string }) => Promise<LoginResponse>;
  login: (token: string) => Promise<LoginResponse>;
}

export async function authenticateUrlCredentials(
  credentials: { browserLoginCode: string | null; legacyToken: string | null },
  client: UrlCredentialClient = api,
): Promise<LoginResponse | null> {
  if (credentials.browserLoginCode) {
    try {
      return await client.exchangeBrowserLoginCode({ code: credentials.browserLoginCode });
    } catch {
      // A captured legacy sharing token remains the explicit compatibility fallback.
    }
  }

  if (credentials.legacyToken) {
    try {
      return await client.login(credentials.legacyToken);
    } catch {
      // Continue into the normal login/public-view initialization flow.
    }
  }
  return null;
}

/**
 * Whether a resolved session grants exactly the identity this page already holds.
 */
export function hasSameAuthIdentity(
  state: Pick<AuthState, 'role' | 'label' | 'operatorIds' | 'maxOperators' | 'permissionGrants'>,
  me: Pick<AuthMeResponse, 'role' | 'label' | 'operatorIds' | 'maxOperators' | 'permissionGrants'>,
): boolean {
  return state.role === me.role
    && state.label === me.label
    && state.maxOperators === me.maxOperators
    && JSON.stringify(state.operatorIds) === JSON.stringify(me.operatorIds)
    && JSON.stringify(state.permissionGrants ?? null) === JSON.stringify(me.permissionGrants ?? null);
}

// ===== JWT 本地存储 =====

const JWT_STORAGE_KEY = 'tx5dr_jwt';

// Session synchronization is opt-in. Older shells keep their own sign-in
// policy, and a storage event in another tab is never a user logout.
function sessionBridge() {
  return hasDesktopCapability('stationSession') ? window.electronAPI?.stations?.sessionChanged : undefined;
}

async function notifySession(event: StationSessionEvent): Promise<void> {
  const notify = sessionBridge();
  if (!notify) return;
  try {
    const reply = StationSessionReplySchema.parse(await notify(event));
    if (event === 'signedOut' && reply.automaticSignIn) throw new Error('Sign-out incomplete');
    if (event === 'signedIn' && reply.automaticSignIn) {
      addToast({ title: i18n.t('common:auth.savedSignInUnchanged'), color: 'warning' });
    }
  } catch {
    if (event === 'signedOut') {
      addToast({ title: i18n.t('common:auth.hostSignOutFailed'), color: 'danger' });
    }
  }
}

function saveJwt(jwt: string): void {
  try {
    localStorage.setItem(JWT_STORAGE_KEY, jwt);
    void notifySession('signedIn');
  } catch {
    // localStorage 不可用时静默失败
  }
}

function loadJwt(): string | null {
  try {
    return localStorage.getItem(JWT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function clearJwt(): void {
  try {
    localStorage.removeItem(JWT_STORAGE_KEY);
  } catch {
    // 静默
  }
}

// ===== Context =====

interface AuthContextValue {
  state: AuthState;
  dispatch: React.Dispatch<AuthAction>;
  login: (token: string) => Promise<boolean>;
  loginWithPassword: (username: string, password: string) => Promise<boolean>;
  /** 用令牌或用户名密码把待绑定的 OAuth 身份绑定到现有账号并登录 */
  bindPendingOAuth: (credential: LoginRequest | PasswordLoginRequest) => Promise<boolean>;
  /** 放弃待绑定的 OAuth 身份 */
  cancelOAuthPending: () => Promise<void>;
  logout: () => void;
  /** 已认证（含公开观察者） */
  isAuthenticated: boolean;
  /** 是否需要显示登录页（认证启用 + 不允许公开查看 + 未登录） */
  requiresLogin: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// ===== Provider =====

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [state, dispatch] = useReducer(authReducer, initialAuthState);
  // A logout or a different login supersedes an outstanding credential request.
  const loginGeneration = useRef(0);

  const getAuthErrorMessage = useCallback((err: unknown): string => {
    if (typeof err === 'object' && err !== null && 'userMessage' in err && typeof err.userMessage === 'string') {
      return err.userMessage;
    }
    return err instanceof Error ? err.message : i18n.t('auth:login.failed');
  }, []);

  // 同步 JWT 到 API 层
  useEffect(() => {
    configureAuthToken(state.jwt);
  }, [state.jwt]);

  // 初始化：检查认证状态
  useEffect(() => {
    let cancelled = false;

    async function initialize() {
      try {
        // 1. Capture and remove URL credentials before making any network request.
        const urlParams = new URLSearchParams(window.location.search);
        const urlToken = urlParams.get('auth_token');
        const hash = window.location.hash;
        const browserLoginCode = getBrowserLoginCode(hash);
        const oauthLoginCode = getHashParam(hash, 'oauth_login_code');
        const oauthPending = getHashParam(hash, 'oauth_pending');
        const oauthProvider = getHashParam(hash, 'oauth_provider');
        const oauthError = getHashParam(hash, 'oauth_error');
        const oauthBindResult = getHashParam(hash, 'oauth_bind');
        logger.info('Initializing auth, URL credentials present:', {
          browserLoginCode: browserLoginCode ? 'yes' : 'no',
          oauthLoginCode: oauthLoginCode ? 'yes' : 'no',
          oauthPending: oauthPending ? 'yes' : 'no',
          oauthBindResult: oauthBindResult ? 'yes' : 'no',
          legacyToken: urlToken ? 'yes' : 'no',
        });

        if (
          browserLoginCode
          || oauthLoginCode
          || oauthPending
          || oauthProvider
          || oauthError
          || oauthBindResult
          || urlToken
        ) {
          const cleanUrl = buildUrlWithoutAuthCredentials(window.location);
          window.history.replaceState({}, '', cleanUrl);
        }

        if (oauthError && !cancelled) {
          dispatch({ type: 'SET_OAUTH_ERROR', payload: oauthError });
        }
        if (oauthPending === '1' && !cancelled) {
          try {
            const info = await api.getOAuthPending();
            if (!cancelled) dispatch({ type: 'SET_OAUTH_PENDING', payload: info });
          } catch {
            if (!cancelled) dispatch({ type: 'SET_OAUTH_ERROR', payload: 'state_expired' });
          }
        }
        if (oauthBindResult) {
          const bindToastKey = oauthBindResult === 'success'
            ? 'auth:accountSecurity.bindResult.success'
            : oauthBindResult === 'already_bound'
              ? 'auth:accountSecurity.bindResult.alreadyBound'
              : 'auth:accountSecurity.bindResult.failed';
          addToast({
            title: i18n.t(bindToastKey),
            color: oauthBindResult === 'success' ? 'success' : 'danger',
            timeout: 4000,
          });
        }

        const acceptLoginResponse = (resp: Awaited<ReturnType<typeof api.login>>) => {
          saveJwt(resp.jwt);
          configureAuthToken(resp.jwt);
          dispatch({
            type: 'LOGIN_SUCCESS',
            payload: {
              jwt: resp.jwt,
              role: resp.role,
              label: resp.label,
              operatorIds: resp.operatorIds,
              maxOperators: resp.maxOperators,
              permissionGrants: resp.permissionGrants,
            },
          });
        };

        if (oauthLoginCode) {
          try {
            const oauthLogin = await api.exchangeOAuthLoginCode({ code: oauthLoginCode });
            logger.info('OAuth login code exchange succeeded', { role: oauthLogin.role, label: oauthLogin.label });
            if (!cancelled) acceptLoginResponse(oauthLogin);
            return;
          } catch (err) {
            logger.warn('OAuth login code exchange failed', err);
            if (!cancelled) dispatch({ type: 'SET_OAUTH_ERROR', payload: 'exchange_failed' });
          }
        }

        const urlLogin = await authenticateUrlCredentials({ browserLoginCode, legacyToken: urlToken });
        if (urlLogin) {
          logger.info('URL credential login succeeded', { role: urlLogin.role, label: urlLogin.label });
          if (!cancelled) acceptLoginResponse(urlLogin);
          return;
        }

        // 2. 获取服务器认证状态
        let authStatus: AuthStatus;
        try {
          authStatus = await api.getAuthStatus();
          logger.info('Server auth status:', authStatus);
        } catch (err) {
          logger.error('Failed to fetch auth status:', err);
          // 服务器不可达 — 默认认证未启用（向后兼容旧服务器）
          if (!cancelled) {
            dispatch({ type: 'INIT_NO_AUTH' });
          }
          return;
        }

        if (!authStatus.enabled) {
          // 认证未启用
          if (!cancelled) {
            dispatch({ type: 'INIT_NO_AUTH' });
          }
          return;
        }

        // 认证已启用
        if (!cancelled) {
          dispatch({ type: 'AUTH_STATUS_LOADED', payload: { allowPublicViewing: authStatus.allowPublicViewing } });
        }

        // 4. 尝试恢复 localStorage 中的 JWT
        const savedJwt = loadJwt();
        if (savedJwt) {
          try {
            configureAuthToken(savedJwt);
            const me: AuthMeResponse = await api.getAuthMe();
            if (!cancelled && savedJwt === loadJwt()) {
              dispatch({
                type: 'RESTORE_SESSION',
                payload: {
                  jwt: savedJwt,
                  role: me.role,
                  label: me.label,
                  operatorIds: me.operatorIds,
                  maxOperators: me.maxOperators,
                  permissionGrants: me.permissionGrants,
                },
              });
            }
            return;
          } catch (error) {
            if (cancelled || savedJwt !== loadJwt()) return;
            // A transport failure doesn't revoke a persisted session.
            const status = (error as { httpStatus?: number } | null)?.httpStatus;
            if (status === 401 || status === 403) {
              clearJwt();
              void notifySession('invalidated');
            }
            configureAuthToken(null);
          }
        }

        // 5. 未认证：如果允许公开查看，自动设为公开观察者
        // 待绑定的 OAuth 身份或 OAuth 错误必须留在登录页处理，不能直接落到公开观察者
        if (authStatus.allowPublicViewing && !cancelled && !oauthPending && !oauthError) {
          dispatch({ type: 'SET_PUBLIC_VIEWER' });
        } else if (!cancelled) {
          dispatch({ type: 'RESOLVE_UNAUTHENTICATED' });
        }
        // 否则保持未认证状态，显示登录页
      } catch (err) {
        logger.error('Auth initialization failed:', err);
        if (!cancelled) {
          dispatch({ type: 'INIT_NO_AUTH' });
        }
      }
    }

    initialize();
    return () => { cancelled = true; loginGeneration.current += 1; };
  }, []);

  const signIn = useCallback(async (request: () => Promise<LoginResponse>, binding = false): Promise<boolean> => {
    const generation = ++loginGeneration.current;
    dispatch({ type: 'LOGIN_START' });
    try {
      const resp = await request();
      if (generation !== loginGeneration.current) return false;
      saveJwt(resp.jwt);
      configureAuthToken(resp.jwt);
      dispatch({
        type: 'LOGIN_SUCCESS',
        payload: {
          jwt: resp.jwt,
          role: resp.role,
          label: resp.label,
          operatorIds: resp.operatorIds,
          maxOperators: resp.maxOperators,
          permissionGrants: resp.permissionGrants,
        },
      });
      return true;
    } catch (err: unknown) {
      if (generation !== loginGeneration.current) return false;
      const code = binding && err && typeof err === 'object' && 'code' in err ? err.code : undefined;
      if (code === 'OAUTH_PENDING_INVALID') {
        dispatch({ type: 'CLEAR_OAUTH_PENDING' });
        dispatch({ type: 'LOGIN_FAIL', payload: i18n.t('auth:oauth.errors.state_expired') });
      } else if (code === 'SELF_SERVICE_DISABLED') {
        dispatch({ type: 'LOGIN_FAIL', payload: i18n.t('auth:accountSecurity.oauthBindingDisabled') });
      } else {
        dispatch({ type: 'LOGIN_FAIL', payload: getAuthErrorMessage(err) });
      }
      return false;
    }
  }, [getAuthErrorMessage]);

  const login = useCallback((token: string) => signIn(() => api.login(token)), [signIn]);
  const loginWithPassword = useCallback((username: string, password: string) =>
    signIn(() => api.loginWithPassword({ username, password })), [signIn]);
  const bindPendingOAuth = useCallback(async (credential: LoginRequest | PasswordLoginRequest) => {
    const pending = state.oauthPending;
    if (!pending) return false;
    return signIn(() => api.bindOAuthLogin({ ...credential, pendingId: pending.pendingId }), true);
  }, [signIn, state.oauthPending]);

  const cancelOAuthPending = useCallback(async () => {
    if (!state.oauthPending || state.loginLoading) return;
    dispatch({ type: 'LOGIN_START' });
    try {
      await api.cancelOAuthPending(state.oauthPending.pendingId);
    } catch (err) {
      if (!(err && typeof err === 'object' && 'code' in err && err.code === 'OAUTH_PENDING_INVALID')) {
        dispatch({ type: 'LOGIN_FAIL', payload: i18n.t('auth:oauth.errors.cancel_failed') });
        return;
      }
    }
    dispatch({ type: 'CLEAR_OAUTH_PENDING' });
  }, [state.oauthPending, state.loginLoading]);

  // 登出方法
  const logout = useCallback(() => {
    const sync = sessionBridge();
    if (sync) {
      const current = loadJwt();
      if (!window.confirm(i18n.t('common:auth.confirmHostSignOut'))) return;
      if (current !== loadJwt()) return;
    }
    loginGeneration.current += 1;
    clearJwt();
    if (sync) {
      if (loadJwt() !== null) {
        addToast({ title: i18n.t('common:auth.hostSignOutFailed'), color: 'danger' });
      } else {
        void notifySession('signedOut');
      }
    }
    configureAuthToken(null);
    dispatch({ type: 'LOGOUT' });

    // 如果允许公开查看，回到公开观察者模式
    if (state.allowPublicViewing) {
      dispatch({ type: 'SET_PUBLIC_VIEWER' });
    }
  }, [state.allowPublicViewing]);

  // Same-origin pages (workspace, standalone spectrum, logbook, plugin pages)
  // share one stored session. A login or logout in another tab replaces this
  // page's in-memory JWT so it never keeps operating on a session the user ended.
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    let generation = 0;

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== JWT_STORAGE_KEY && event.key !== null) return;
      const current = stateRef.current;
      if (!current.initialized || !current.authEnabled) return;

      const nextJwt = loadJwt();
      const syncGeneration = ++generation;
      if (nextJwt === current.jwt && current.sessionResolved) return;
      loginGeneration.current += 1;

      const endSession = () => {
        configureAuthToken(null);
        dispatch({ type: 'LOGOUT' });
        if (current.allowPublicViewing) {
          dispatch({ type: 'SET_PUBLIC_VIEWER' });
        }
      };

      if (!nextJwt) {
        logger.info('Session ended in another tab');
        endSession();
        return;
      }

      // The stored session is the shared source of truth; stop using the
      // replaced JWT before resolving the new identity.
      configureAuthToken(nextJwt);
      void (async () => {
        try {
          const me: AuthMeResponse = await api.getAuthMe();
          if (syncGeneration !== generation || nextJwt !== loadJwt()) return;
          const latest = stateRef.current;
          if (!latest.loginLoading && latest.jwt && hasSameAuthIdentity(latest, me)) {
            // Another page re-authenticated as the same identity (for example an
            // Electron window opened with a browser login code). Keep this
            // page's still-valid session instead of reconnecting it.
            configureAuthToken(latest.jwt);
            return;
          }
          logger.info('Session changed in another tab', { role: me.role, label: me.label });
          dispatch({
            type: 'RESTORE_SESSION',
            payload: {
              jwt: nextJwt,
              role: me.role,
              label: me.label,
              operatorIds: me.operatorIds,
              maxOperators: me.maxOperators,
              permissionGrants: me.permissionGrants,
            },
          });
        } catch (err) {
          if (syncGeneration !== generation || nextJwt !== loadJwt()) return;
          logger.warn('Session from another tab is invalid; ending this session', err);
          endSession();
        }
      })();
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      generation += 1;
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const isAuthenticated = state.role !== null;
  const requiresLogin = state.initialized
    && state.authEnabled
    && !isAuthenticated
    && (!state.allowPublicViewing || Boolean(state.oauthPending) || Boolean(state.oauthError));

  const value: AuthContextValue = {
    state,
    dispatch,
    login,
    loginWithPassword,
    bindPendingOAuth,
    cancelOAuthPending,
    logout,
    isAuthenticated,
    requiresLogin,
  };

  return React.createElement(AuthContext.Provider, { value }, children);
}

// ===== Hooks =====

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}

/**
 * 检查当前用户是否至少拥有指定角色
 */
export function useHasMinRole(minRole: UserRole): boolean {
  const { state } = useAuth();
  if (!state.role) return false;
  const levels: Record<string, number> = { viewer: 0, operator: 1, admin: 2 };
  return (levels[state.role] ?? 0) >= (levels[minRole] ?? 0);
}
// ===== CASL Ability Hooks =====

type AppAbility = MongoAbility<[string, string]>;

function createAbilityFromState(state: AuthState): AppAbility {
  if (!state.role) return createMongoAbility([]);
  return createMongoAbility(buildAbilityRules({
    role: state.role as import('@tx5dr/contracts').UserRole,
    operatorIds: state.operatorIds,
    permissionGrants: state.permissionGrants,
  }) as RawRuleOf<AppAbility>[]);
}

/**
 * Returns a CASL Ability instance that auto-updates with auth state.
 */
export function useAbility(): AppAbility {
  const { state } = useAuth();
  return useMemo(
    () => createAbilityFromState(state),
    [state.role, state.operatorIds, state.permissionGrants],
  );
}

/**
 * Convenience hook: check if current user can perform an action on a subject.
 */
export function useCan(action: AppAction, subject: AppSubject): boolean {
  const ability = useAbility();
  return ability.can(action as string, subject as string);
}
