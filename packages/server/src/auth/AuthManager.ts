import { promises as fs } from 'fs';
import { randomBytes } from 'crypto';
import bcrypt from 'bcrypt';
import {
  type AuthConfig,
  type AuthToken,
  type TokenInfo,
  type CreateTokenRequest,
  type CreateTokenResponse,
  type LoginCredentialSummary,
  type AuthMeLoginCredential,
  type UpdateSelfLoginCredentialRequest,
  type UpdateTokenRequest,
  type UpdateAuthConfigRequest,
  type UpdateRemoteAccessSecurityRequest,
  type PermissionGrant,
  type OAuthConfig,
  type OAuthConfigResponse,
  type OAuthConfigUpdateRequest,
  type OAuthIdentity,
  type OAuthProviderConfig,
  UserRole,
  USER_ROLE_LEVEL,
  AuthConfigSchema,
  OAuthConfigSchema,
  OAuthProviderConfigSchema,
  normalizeRemoteAccessOrigin,
  RemoteAccessSecurityConfigSchema,
} from '@tx5dr/contracts';
import { getConfigFilePath } from '../utils/app-paths.js';
import { createLogger } from '../utils/logger.js';
import { JsonFileStore, PersistenceCoordinator, safeWriteFile } from '../utils/persistence/index.js';
import { RuntimeStateManager } from '../config/RuntimeStateManager.js';
import {
  BrowserLoginCodeStore,
  type CreatedBrowserLoginCode,
} from './BrowserLoginCodeStore.js';
import { registerSensitiveLogValue } from '../utils/sensitive-log.js';

const logger = createLogger('AuthManager');

const BCRYPT_ROUNDS = 10;
const TOKEN_PREFIX = 'txdr_';
const TOKEN_BYTES = 32;
const RESERVED_OAUTH_PROVIDER_IDS = new Set(['pending', 'providers', 'exchange', 'config', 'links']);
const DUMMY_PASSWORD_HASH = '$2b$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi';

export interface BrowserLoginIdentity {
  tokenId: string;
  role: UserRole;
  label: string;
  operatorIds: string[];
  maxOperators?: number;
  permissionGrants?: PermissionGrant[];
}

export class AuthManagerError extends Error {
  constructor(public readonly code: string, message?: string) {
    super(message ?? code);
    this.name = 'AuthManagerError';
  }
}

function validatePublicRemoteAccess(config: AuthConfig): AuthConfig {
  if (config.remoteAccess.preset !== 'public') return config;
  if (config.remoteAccess.allowedOrigins.length === 0) {
    throw new AuthManagerError('PUBLIC_ORIGIN_REQUIRED', 'Managed public deployment requires at least one allowed web origin');
  }
  return config;
}

function normalizeOAuthConfigInput(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const oauth = record.oauth;
  if (!oauth || typeof oauth !== 'object') return value;
  const oauthRecord = oauth as Record<string, unknown>;
  if (!Array.isArray(oauthRecord.providers)) return value;
  let changed = false;
  const providers = oauthRecord.providers.map((provider) => {
    if (!provider || typeof provider !== 'object') return provider;
    const providerRecord = provider as Record<string, unknown>;
    if (Array.isArray(providerRecord.redirectOrigins) || typeof providerRecord.redirectUri !== 'string') return provider;
    let origin: string | null = null;
    try {
      const parsed = new URL(providerRecord.redirectUri);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origin = parsed.origin;
    } catch {
      origin = null;
    }
    if (!origin) return provider;
    changed = true;
    const { redirectUri: _legacy, ...rest } = providerRecord;
    return { ...rest, redirectOrigins: [origin] };
  });
  return changed ? { ...record, oauth: { ...oauthRecord, providers } } : value;
}

function parseAuthConfig(value: unknown): AuthConfig {
  return validatePublicRemoteAccess(AuthConfigSchema.parse(normalizeOAuthConfigInput(value)));
}

export class AuthManager {
  private static instance: AuthManager;
  private config!: AuthConfig;
  private configPath!: string;
  private jwtSecret!: string;
  private configStore: JsonFileStore<AuthConfig> | null = null;
  private runtimeState = RuntimeStateManager.getInstance();
  private browserLoginCodes = new BrowserLoginCodeStore();
  private unregisterPersistence: (() => void) | null = null;
  private readonly remoteAccessListeners = new Set<() => void>();

  private constructor() {}

  /** Notifies after remote access settings were saved; returns the unsubscribe function. */
  onRemoteAccessChanged(listener: () => void): () => void {
    this.remoteAccessListeners.add(listener);
    return () => this.remoteAccessListeners.delete(listener);
  }

  static getInstance(): AuthManager {
    if (!AuthManager.instance) {
      AuthManager.instance = new AuthManager();
    }
    return AuthManager.instance;
  }

  private adminTokenFilePath!: string;

  async initialize(): Promise<void> {
    this.configPath = await getConfigFilePath('auth.json');
    this.adminTokenFilePath = await getConfigFilePath('.admin-token');
    if (!this.runtimeState.isInitialized()) {
      await this.runtimeState.initialize();
    }
    await this.loadConfig();
    await this.ensureJwtSecret();
    this.browserLoginCodes.clear();
    await this.ensureInitialAdminToken();
    this.unregisterPersistence?.();
    this.unregisterPersistence = PersistenceCoordinator.getInstance().register({
      name: 'auth',
      flush: async () => this.flush(),
    });
  }

  // ===== 配置持久化 =====

  private async loadConfig(): Promise<void> {
    let legacyConfigWithoutPublicViewerField = false;
    let isNewDesktopInstallation = false;
    try {
      const raw = JSON.parse(await fs.readFile(this.configPath, 'utf-8')) as Record<string, unknown>;
      // Only migrate a structurally valid legacy file. A corrupt file must not
      // turn public viewing on while JsonFileStore falls back to safe defaults.
      parseAuthConfig(raw);
      legacyConfigWithoutPublicViewerField = !Object.prototype.hasOwnProperty.call(raw, 'allowPublicViewing');
    } catch (error) {
      // A missing file is a new installation and must use the secure default.
      isNewDesktopInstallation = (error as NodeJS.ErrnoException).code === 'ENOENT'
        && (process.env.TX5DR_RUNTIME_MANAGEMENT === 'app' || process.env.TX5DR_RUNTIME_MANAGEMENT === 'electron');
    }
    this.configStore = new JsonFileStore<AuthConfig>(this.configPath, {
      defaultValue: () => AuthConfigSchema.parse({}),
      validate: parseAuthConfig,
      backups: 3,
    });
    this.config = await this.configStore.load();
    if (isNewDesktopInstallation) {
      this.config.remoteAccess = RemoteAccessSecurityConfigSchema.parse({
        preset: 'local',
        maxConnections: 8,
        maxConnectionsPerIp: 8,
        maxPendingAuth: 8,
      });
      await this.saveConfig({ internal: true });
    }
    // Server deployments are always reachable through an external web entrypoint.
    // A persisted local preset from an older build cannot make nginx, Docker, or
    // the Android bridge loopback-only, so migrate it to the honest LAN preset.
    if (process.env.TX5DR_RUNTIME_MANAGEMENT !== 'app' && process.env.TX5DR_RUNTIME_MANAGEMENT !== 'electron' && this.config.remoteAccess.preset === 'local') {
      this.config.remoteAccess = RemoteAccessSecurityConfigSchema.parse({
        ...this.config.remoteAccess,
        preset: 'lan',
        maxConnections: 32,
        maxConnectionsPerIp: 16,
        maxPendingAuth: 32,
      });
      await this.saveConfig({ internal: true });
    }
    if (legacyConfigWithoutPublicViewerField) {
      this.config.allowPublicViewing = true;
      await this.saveConfig({ internal: true });
      logger.info('Migrated legacy public viewer default without changing effective access');
    }
  }

  private async saveConfig(options: { defer?: boolean; internal?: boolean } = {}): Promise<void> {
    if (!this.configStore) {
      throw new Error('AuthManager not initialized');
    }
    if (!options.internal) {
      PersistenceCoordinator.getInstance().assertMutationsAllowed('auth');
    }
    await this.configStore.set(this.config, options);
  }

  private async ensureJwtSecret(): Promise<void> {
    if (!this.config.jwtSecret) {
      this.config.jwtSecret = randomBytes(64).toString('hex');
      await this.saveConfig({ internal: true });
    }
    this.jwtSecret = this.config.jwtSecret;
  }

  async flush(): Promise<void> {
    await this.configStore?.flush();
  }

  // ===== 初始 Admin Token =====

  private async ensureInitialAdminToken(): Promise<void> {
    // 尝试从 .admin-token 文件读取明文 token
    let plainToken: string | null = null;
    try {
      const content = await fs.readFile(this.adminTokenFilePath, 'utf-8');
      const trimmed = content.trim();
      if (trimmed) plainToken = trimmed;
    } catch {
      // 文件不存在，稍后生成
    }

    if (plainToken) {
      registerSensitiveLogValue(plainToken);
      if (process.platform !== 'win32') {
        try {
          await fs.chmod(this.adminTokenFilePath, 0o600);
        } catch (error) {
          logger.warn('Failed to restrict .admin-token permissions', error);
        }
      }
      // 文件中有 token，检查是否已注册到 auth.json
      const existing = await this.findTokenByPlainText(plainToken);
      if (!existing) {
        await this.createTokenInternal({
          label: 'Initial admin token',
          role: UserRole.ADMIN,
          operatorIds: [],
          maxOperators: 0,
        }, null, plainToken, true);
        logger.info('Admin token registered from .admin-token file');
      } else {
        let changed = false;
        if (!existing.system) {
          // 迁移：给已有的初始令牌补上 system 标记
          existing.system = true;
          changed = true;
        }
        if (!existing.tokenPlain && plainToken) {
          // 迁移：补充明文 token（之前版本未存储）
          existing.tokenPlain = plainToken;
          changed = true;
        }
        if (changed) await this.saveConfig({ internal: true });
      }
    } else {
      // 没有 .admin-token 文件，生成新 token
      const result = await this.createTokenInternal({
        label: 'Initial admin token',
        role: UserRole.ADMIN,
        operatorIds: [],
        maxOperators: 0,
      }, null, undefined, true);
      plainToken = result.token;
      registerSensitiveLogValue(plainToken);
      // 写入 .admin-token 文件供 Electron 等外部进程读取
      await safeWriteFile(this.adminTokenFilePath, plainToken, { backups: 1, mode: 0o600 });
      logger.info('Admin token generated and written to .admin-token file');
    }

    logger.info('Admin token file is ready');
  }

  // ===== Token CRUD =====

  private generateToken(): string {
    return TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString('base64url');
  }

  private normalizeUsername(username: string): string {
    return username.trim().toLowerCase();
  }

  private findTokenByUsernameNormalized(usernameNormalized: string): AuthToken | null {
    return this.config.tokens.find(token => token.loginCredential?.usernameNormalized === usernameNormalized) ?? null;
  }

  private ensureUsernameAvailable(username: string, excludeTokenId?: string): void {
    const usernameNormalized = this.normalizeUsername(username);
    const existing = this.findTokenByUsernameNormalized(usernameNormalized);
    if (existing && existing.id !== excludeTokenId) {
      throw new AuthManagerError('USERNAME_TAKEN', 'Username is already in use');
    }
  }

  private buildLoginCredentialSummary(token: AuthToken): LoginCredentialSummary | undefined {
    if (!token.loginCredential) return undefined;
    return {
      username: token.loginCredential.username,
      allowSelfService: token.allowSelfLoginCredential ?? false,
    };
  }

  getAuthMeLoginCredential(tokenId: string): AuthMeLoginCredential {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token?.loginCredential) {
      return {
        configured: false,
        username: null,
        allowSelfService: token?.allowSelfLoginCredential ?? false,
      };
    }

    return {
      configured: true,
      username: token.loginCredential.username,
      allowSelfService: token.allowSelfLoginCredential ?? false,
    };
  }

  private async assignLoginCredential(
    token: AuthToken,
    credential: NonNullable<CreateTokenRequest['loginCredential']> | NonNullable<UpdateTokenRequest['loginCredential']>,
    options?: { excludeTokenId?: string },
  ): Promise<void> {
    const username = credential.username.trim();
    this.ensureUsernameAvailable(username, options?.excludeTokenId);

    const existingPasswordHash = token.loginCredential?.passwordHash;
    let passwordHash = existingPasswordHash;
    if ('password' in credential && credential.password) {
      passwordHash = await bcrypt.hash(credential.password, BCRYPT_ROUNDS);
    }

    if (!passwordHash) {
      throw new AuthManagerError('PASSWORD_REQUIRED', 'Password is required');
    }

    token.loginCredential = {
      username,
      usernameNormalized: this.normalizeUsername(username),
      passwordHash,
      updatedAt: Date.now(),
    };
  }

  private async createTokenInternal(
    req: Omit<CreateTokenRequest, 'expiresAt'> & { expiresAt?: number },
    createdBy: string | null,
    plainToken?: string,
    system?: boolean,
  ): Promise<CreateTokenResponse> {
    const token = plainToken || this.generateToken();
    const tokenHash = await bcrypt.hash(token, BCRYPT_ROUNDS);
    const id = `token-${Date.now()}-${randomBytes(4).toString('hex')}`;

    const authToken: AuthToken = {
      id,
      tokenHash,
      tokenPlain: token,
      label: req.label,
      role: req.role,
      operatorIds: req.operatorIds,
      createdBy,
      createdAt: Date.now(),
      expiresAt: req.expiresAt,
      revoked: false,
      ...(system ? { system: true } : {}),
      ...(req.maxOperators !== undefined ? { maxOperators: req.maxOperators } : {}),
      ...('permissionGrants' in req && req.permissionGrants ? { permissionGrants: req.permissionGrants } : {}),
      ...(req.allowSelfLoginCredential !== undefined ? { allowSelfLoginCredential: req.allowSelfLoginCredential } : {}),
      ...(req.allowSelfOAuthBinding !== undefined ? { allowSelfOAuthBinding: req.allowSelfOAuthBinding } : {}),
    };

    if (req.loginCredential) {
      await this.assignLoginCredential(authToken, req.loginCredential, { excludeTokenId: id });
    }

    this.config.tokens.push(authToken);
    await this.saveConfig();

    return {
      id,
      token,
      label: req.label,
      role: req.role,
      operatorIds: req.operatorIds,
      maxOperators: authToken.maxOperators,
      permissionGrants: authToken.permissionGrants,
      allowSelfLoginCredential: authToken.allowSelfLoginCredential,
      allowSelfOAuthBinding: authToken.allowSelfOAuthBinding,
      loginCredential: this.buildLoginCredentialSummary(authToken),
    };
  }

  async createToken(req: CreateTokenRequest, createdBy: string | null): Promise<CreateTokenResponse> {
    return this.createTokenInternal(req, createdBy);
  }

  async validateToken(plainToken: string): Promise<AuthToken | null> {
    for (const token of this.config.tokens) {
      if (token.revoked) continue;
      if (token.expiresAt && token.expiresAt < Date.now()) continue;

      const match = await bcrypt.compare(plainToken, token.tokenHash);
      if (match) {
        const lastUsedAt = Date.now();
        if (PersistenceCoordinator.getInstance().areMutationsBlocked()) {
          logger.debug('auth lastUsedAt update skipped during shutdown', { tokenId: token.id });
        } else {
          this.runtimeState.set('authLastUsedAt', {
            ...(this.runtimeState.get('authLastUsedAt') ?? {}),
            [token.id]: lastUsedAt,
          }, { defer: true }).catch(() => {});
        }
        return { ...token, lastUsedAt };
      }
    }
    return null;
  }

  async validatePasswordLogin(username: string, password: string): Promise<AuthToken | null> {
    const token = this.findTokenByUsernameNormalized(this.normalizeUsername(username));
    const usableToken = token?.loginCredential
      && !token.revoked
      && (!token.expiresAt || token.expiresAt >= Date.now())
      ? token
      : null;
    const match = await bcrypt.compare(password, usableToken?.loginCredential?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!usableToken || !match) return null;

    const lastUsedAt = Date.now();
    if (PersistenceCoordinator.getInstance().areMutationsBlocked()) {
      logger.debug('auth lastUsedAt update skipped during shutdown', { tokenId: usableToken.id });
    } else {
      this.runtimeState.set('authLastUsedAt', {
        ...(this.runtimeState.get('authLastUsedAt') ?? {}),
        [usableToken.id]: lastUsedAt,
      }, { defer: true }).catch(() => {});
    }
    return { ...usableToken, lastUsedAt };
  }

  private async findTokenByPlainText(plainToken: string): Promise<AuthToken | null> {
    for (const token of this.config.tokens) {
      const match = await bcrypt.compare(plainToken, token.tokenHash);
      if (match) return token;
    }
    return null;
  }

  async revokeToken(tokenId: string): Promise<{ success: boolean; error?: string }> {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token) return { success: false, error: 'NOT_FOUND' };
    if (token.system) return { success: false, error: 'SYSTEM_TOKEN' };
    token.revoked = true;
    await this.saveConfig();
    return { success: true };
  }

  /**
   * 重新生成系统令牌：生成新 token 值，替换旧 hash，更新 .admin-token 文件
   */
  async regenerateSystemToken(tokenId: string): Promise<CreateTokenResponse | null> {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token || !token.system) return null;

    const newPlainToken = this.generateToken();
    registerSensitiveLogValue(newPlainToken);
    const newHash = await bcrypt.hash(newPlainToken, BCRYPT_ROUNDS);

    token.tokenHash = newHash;
    token.tokenPlain = newPlainToken;
    token.lastUsedAt = undefined;
    await this.saveConfig();

    // 同步更新 .admin-token 文件
    await safeWriteFile(this.adminTokenFilePath, newPlainToken, { backups: 1, mode: 0o600 });
    logger.info('System token regenerated');

    return {
      id: token.id,
      token: newPlainToken,
      label: token.label,
      role: token.role,
      operatorIds: token.operatorIds,
      maxOperators: token.maxOperators,
      permissionGrants: token.permissionGrants,
      allowSelfLoginCredential: token.allowSelfLoginCredential,
      allowSelfOAuthBinding: token.allowSelfOAuthBinding,
      loginCredential: this.buildLoginCredentialSummary(token),
    };
  }

  async updateToken(tokenId: string, updates: UpdateTokenRequest): Promise<TokenInfo | null> {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token) return null;

    if (updates.label !== undefined) token.label = updates.label;
    if (updates.role !== undefined) token.role = updates.role;
    if (updates.operatorIds !== undefined) token.operatorIds = updates.operatorIds;
    if (updates.expiresAt !== undefined) {
      token.expiresAt = updates.expiresAt ?? undefined;
    }
    if (updates.maxOperators !== undefined) {
      token.maxOperators = updates.maxOperators ?? undefined; // null → 移除限制
    }
    if (updates.permissionGrants !== undefined) {
      token.permissionGrants = updates.permissionGrants ?? undefined; // null → clear grants
    }
    if (updates.allowSelfLoginCredential !== undefined) {
      token.allowSelfLoginCredential = updates.allowSelfLoginCredential;
    }
    if (updates.allowSelfOAuthBinding !== undefined) {
      token.allowSelfOAuthBinding = updates.allowSelfOAuthBinding;
    }
    if (updates.loginCredential !== undefined) {
      if (updates.loginCredential === null) {
        token.loginCredential = undefined;
      } else {
        await this.assignLoginCredential(token, updates.loginCredential, { excludeTokenId: token.id });
      }
    }

    await this.saveConfig();
    return this.toTokenInfo(token);
  }

  async updateSelfLoginCredential(
    tokenId: string,
    updates: UpdateSelfLoginCredentialRequest,
  ): Promise<{ tokenInfo?: TokenInfo; error?: string }> {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token) return { error: 'NOT_FOUND' };
    if (!token.allowSelfLoginCredential) return { error: 'SELF_SERVICE_DISABLED' };

    try {
      await this.assignLoginCredential(token, {
        username: updates.username,
        password: updates.password,
      }, { excludeTokenId: token.id });
    } catch (error) {
      if (error instanceof AuthManagerError) {
        return { error: error.code };
      }
      throw error;
    }

    await this.saveConfig();
    return { tokenInfo: this.toTokenInfo(token) };
  }

  listTokens(): TokenInfo[] {
    return this.config.tokens.map(t => this.toTokenInfo(t));
  }

  getTokenById(tokenId: string): TokenInfo | null {
    const token = this.config.tokens.find(t => t.id === tokenId);
    return token ? this.toTokenInfo(token) : null;
  }

  private toTokenInfo(token: AuthToken): TokenInfo {
    const runtimeLastUsedAt = this.runtimeState.get('authLastUsedAt')?.[token.id];
    return {
      id: token.id,
      token: token.tokenPlain,
      label: token.label,
      role: token.role,
      operatorIds: token.operatorIds,
      createdBy: token.createdBy,
      createdAt: token.createdAt,
      expiresAt: token.expiresAt,
      lastUsedAt: runtimeLastUsedAt ?? token.lastUsedAt,
      revoked: token.revoked,
      system: token.system,
      maxOperators: token.maxOperators,
      permissionGrants: token.permissionGrants,
      allowSelfLoginCredential: token.allowSelfLoginCredential,
      allowSelfOAuthBinding: token.allowSelfOAuthBinding,
      loginCredential: this.buildLoginCredentialSummary(token),
      ...(token.oauthIdentities?.length ? { oauthIdentities: token.oauthIdentities.map(identity => ({ ...identity })) } : {}),
    };
  }

  // ===== JWT =====

  getJwtSecret(): string {
    return this.jwtSecret;
  }

  getJwtExpiresIn(): number {
    return this.config.jwtExpiresInSeconds;
  }

  /**
   * 验证 JWT payload 中引用的 token 是否仍然有效
   */
  isTokenStillValid(tokenId: string): boolean {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token) return false;
    if (token.revoked) return false;
    if (token.expiresAt && token.expiresAt < Date.now()) return false;
    return true;
  }

  /**
   * 获取 token 的最新权限（token 可能被更新过）
   */
  getTokenCurrentPermissions(tokenId: string): { role: UserRole; operatorIds: string[]; maxOperators?: number; permissionGrants?: PermissionGrant[] } | null {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token || token.revoked) return null;
    return { role: token.role, operatorIds: token.operatorIds, maxOperators: token.maxOperators, permissionGrants: token.permissionGrants };
  }

  createBrowserLoginCode(tokenId: string): CreatedBrowserLoginCode {
    if (!this.isAuthEnabled()) {
      throw new AuthManagerError('AUTH_DISABLED', 'Authentication is disabled');
    }

    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token || !this.isTokenStillValid(tokenId) || token.role !== UserRole.ADMIN) {
      throw new AuthManagerError('FORBIDDEN', 'Administrator authentication is required');
    }

    return this.browserLoginCodes.create(tokenId);
  }

  consumeBrowserLoginCode(code: string): BrowserLoginIdentity | null {
    const record = this.browserLoginCodes.consume(code);
    if (!record || !this.isAuthEnabled() || !this.isTokenStillValid(record.issuerTokenId)) {
      return null;
    }

    const token = this.config.tokens.find(t => t.id === record.issuerTokenId);
    if (!token || token.role !== UserRole.ADMIN) return null;
    return {
      tokenId: token.id,
      role: token.role,
      label: token.label,
      operatorIds: [...token.operatorIds],
      maxOperators: token.maxOperators,
      permissionGrants: token.permissionGrants,
    };
  }

  // ===== 认证配置 =====

  isAuthEnabled(): boolean {
    return this.config.enabled;
  }

  isPublicViewingAllowed(): boolean {
    return this.config.allowPublicViewing;
  }

  getAuthConfig() {
    return {
      enabled: this.isAuthEnabled(),
      allowPublicViewing: this.config.allowPublicViewing,
    };
  }

  getRemoteAccessConfig() {
    return this.config?.remoteAccess ?? RemoteAccessSecurityConfigSchema.parse({});
  }

  async updateRemoteAccessConfig(updates: UpdateRemoteAccessSecurityRequest) {
    const { allowPublicViewing, ...securityUpdates } = updates;
    const requestedPreset = securityUpdates.preset === 'local'
      && process.env.TX5DR_RUNTIME_MANAGEMENT !== 'app'
      && process.env.TX5DR_RUNTIME_MANAGEMENT !== 'electron'
      ? 'lan'
      : securityUpdates.preset;
    const effectiveSecurityUpdates = requestedPreset
      ? { ...securityUpdates, preset: requestedPreset }
      : securityUpdates;
    const presetDefaults = effectiveSecurityUpdates.preset
      ? {
          local: { maxConnections: 8, maxConnectionsPerIp: 8, maxPendingAuth: 8 },
          lan: { maxConnections: 32, maxConnectionsPerIp: 16, maxPendingAuth: 32 },
          public: { maxConnections: 128, maxConnectionsPerIp: 32, maxPendingAuth: 32 },
        }[effectiveSecurityUpdates.preset]
      : {};
    const nextRemoteAccess = RemoteAccessSecurityConfigSchema.parse({
      ...this.config.remoteAccess,
      ...presetDefaults,
      ...effectiveSecurityUpdates,
    });
    const validatedRemoteAccess = validatePublicRemoteAccess({
      ...this.config,
      remoteAccess: nextRemoteAccess,
    }).remoteAccess;
    if (validatedRemoteAccess.preset === 'public') {
      const normalizedOrigins = [...new Set(nextRemoteAccess.allowedOrigins.flatMap(value => {
        const normalized = normalizeRemoteAccessOrigin(value);
        return normalized ? [normalized] : [];
      }))];
      nextRemoteAccess.allowedOrigins = normalizedOrigins;
    }
    this.config.remoteAccess = nextRemoteAccess;
    if (allowPublicViewing !== undefined) {
      this.config.allowPublicViewing = allowPublicViewing;
    }
    await this.saveConfig();
    for (const listener of this.remoteAccessListeners) {
      try {
        listener();
      } catch (error) {
        logger.warn('remote access listener failed', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return {
      ...this.config.remoteAccess,
      allowPublicViewing: this.config.allowPublicViewing,
    };
  }

  async updateAuthConfig(updates: UpdateAuthConfigRequest): Promise<{ enabled: boolean; allowPublicViewing: boolean }> {
    if (updates.allowPublicViewing !== undefined) {
      this.config.allowPublicViewing = updates.allowPublicViewing;
    }
    await this.saveConfig();
    logger.info('Auth config updated:', this.getAuthConfig());
    return this.getAuthConfig();
  }

  // ===== OAuth =====

  getOAuthConfig(): OAuthConfig {
    return this.config.oauth;
  }

  getOAuthProvider(providerId: string): OAuthProviderConfig | null {
    return this.config.oauth.providers.find(provider => provider.id === providerId) ?? null;
  }

  listPublicOAuthProviders(): Array<{ id: string; type: OAuthProviderConfig['type']; displayName: string }> {
    return this.config.oauth.providers
      .filter(provider => provider.enabled)
      .map(provider => ({ id: provider.id, type: provider.type, displayName: provider.displayName }));
  }

  getOAuthConfigForAdmin(): OAuthConfigResponse {
    return {
      providers: this.config.oauth.providers.map(({ clientSecret: _clientSecret, ...provider }) => ({
        ...provider,
        hasClientSecret: Boolean(_clientSecret),
      })),
    };
  }

  async updateOAuthConfig(request: OAuthConfigUpdateRequest): Promise<OAuthConfigResponse> {
    const existingById = new Map(this.config.oauth.providers.map(provider => [provider.id, provider]));
    const seen = new Set<string>();
    const providers: OAuthProviderConfig[] = request.providers.map((update) => {
      if (seen.has(update.id)) {
        throw new AuthManagerError('DUPLICATE_PROVIDER_ID', 'OAuth provider ids must be unique');
      }
      if (RESERVED_OAUTH_PROVIDER_IDS.has(update.id)) {
        throw new AuthManagerError('RESERVED_PROVIDER_ID', 'OAuth provider id is reserved');
      }
      seen.add(update.id);
      const existing = existingById.get(update.id);
      const clientSecret = update.clientSecret?.trim() ? update.clientSecret : existing?.clientSecret;
      if (!clientSecret) {
        throw new AuthManagerError('CLIENT_SECRET_REQUIRED', 'A client secret is required for a new OAuth provider');
      }
      return OAuthProviderConfigSchema.parse({ ...update, clientSecret });
    });

    this.config.oauth = OAuthConfigSchema.parse({ providers });
    await this.saveConfig();
    logger.info('OAuth configuration updated', { providerCount: providers.length });
    return this.getOAuthConfigForAdmin();
  }

  findTokenByOAuthIdentity(providerId: string, subject: string): AuthToken | null {
    return this.config.tokens.find(token => token.oauthIdentities?.some(identity => (
      identity.providerId === providerId && identity.subject === subject
    ))) ?? null;
  }

  getOAuthLinks(tokenId: string): OAuthIdentity[] {
    const token = this.config.tokens.find(candidate => candidate.id === tokenId);
    return (token?.oauthIdentities ?? []).map(identity => ({ ...identity }));
  }

  async linkOAuthIdentity(
    tokenId: string,
    input: { providerId: string; subject: string; displayName?: string; email?: string },
  ): Promise<{ success: boolean; error?: 'NOT_FOUND' | 'OAUTH_ALREADY_BOUND' }> {
    const token = this.config.tokens.find(candidate => candidate.id === tokenId);
    if (!token) return { success: false, error: 'NOT_FOUND' };

    const existingOnOther = this.config.tokens.find(candidate => (
      candidate.id !== tokenId
      && candidate.oauthIdentities?.some(identity => identity.providerId === input.providerId && identity.subject === input.subject)
    ));
    if (existingOnOther) return { success: false, error: 'OAUTH_ALREADY_BOUND' };

    const identities = token.oauthIdentities ?? (token.oauthIdentities = []);
    const existing = identities.find(identity => identity.providerId === input.providerId && identity.subject === input.subject);
    if (existing) {
      if (input.displayName) existing.displayName = input.displayName;
      if (input.email) existing.email = input.email;
    } else {
      identities.push({
        providerId: input.providerId,
        subject: input.subject,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.email ? { email: input.email } : {}),
        boundAt: Date.now(),
      });
    }

    await this.saveConfig();
    logger.info('OAuth identity linked', { tokenId, providerId: input.providerId });
    return { success: true };
  }

  async unlinkOAuthIdentity(
    tokenId: string,
    providerId: string,
    subject?: string,
  ): Promise<{ success: boolean; error?: 'NOT_FOUND' | 'OAUTH_LINK_NOT_FOUND'; oauthLinks?: OAuthIdentity[] }> {
    const token = this.config.tokens.find(candidate => candidate.id === tokenId);
    if (!token) return { success: false, error: 'NOT_FOUND' };

    const before = token.oauthIdentities?.length ?? 0;
    if (token.oauthIdentities) {
      token.oauthIdentities = token.oauthIdentities.filter(identity => (
        !(identity.providerId === providerId && (subject === undefined || identity.subject === subject))
      ));
      if (token.oauthIdentities.length === 0) delete token.oauthIdentities;
    }
    if ((token.oauthIdentities?.length ?? 0) === before) {
      return { success: false, error: 'OAUTH_LINK_NOT_FOUND' };
    }

    await this.saveConfig();
    logger.info('OAuth identity unlinked', { tokenId, providerId });
    return { success: true, oauthLinks: this.getOAuthLinks(tokenId) };
  }

  /**
   * Return the token bound to this OAuth identity, or create a viewer token when
   * the provider allows automatic registration. The identity check and push are
   * not separated by an await, so concurrent callbacks cannot register twice.
   */
  async createOrGetOAuthUserToken(
    provider: OAuthProviderConfig,
    input: { providerId: string; subject: string; displayName?: string; email?: string },
  ): Promise<AuthToken> {
    const tokenPlain = this.generateToken();
    const tokenHash = await bcrypt.hash(tokenPlain, BCRYPT_ROUNDS);

    const existing = this.findTokenByOAuthIdentity(input.providerId, input.subject);
    if (existing) return existing;

    const label = (input.displayName?.trim() || `${provider.displayName} user`).slice(0, 100);
    const token: AuthToken = {
      id: `token-${Date.now()}-${randomBytes(4).toString('hex')}`,
      tokenHash,
      tokenPlain,
      label,
      role: UserRole.VIEWER,
      operatorIds: [],
      createdBy: null,
      createdAt: Date.now(),
      revoked: false,
      maxOperators: 0,
      oauthIdentities: [{
        providerId: input.providerId,
        subject: input.subject,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.email ? { email: input.email } : {}),
        boundAt: Date.now(),
      }],
    };
    registerSensitiveLogValue(tokenPlain);
    this.config.tokens.push(token);
    await this.saveConfig();
    logger.info('OAuth user auto-registered', { providerId: input.providerId, tokenId: token.id });
    return token;
  }

  createOAuthLoginCode(tokenId: string): CreatedBrowserLoginCode {
    if (!this.isAuthEnabled()) {
      throw new AuthManagerError('AUTH_DISABLED', 'Authentication is disabled');
    }
    if (!this.isTokenStillValid(tokenId)) {
      throw new AuthManagerError('INVALID_TOKEN', 'Token is invalid or expired');
    }
    return this.browserLoginCodes.create(tokenId);
  }

  consumeOAuthLoginCode(code: string): BrowserLoginIdentity | null {
    const record = this.browserLoginCodes.consume(code);
    if (!record || !this.isAuthEnabled() || !this.isTokenStillValid(record.issuerTokenId)) {
      return null;
    }
    const token = this.config.tokens.find(candidate => candidate.id === record.issuerTokenId);
    if (!token) return null;
    return {
      tokenId: token.id,
      role: token.role,
      label: token.label,
      operatorIds: [...token.operatorIds],
      maxOperators: token.maxOperators,
      permissionGrants: token.permissionGrants,
    };
  }

  // ===== 操作员自动分配 =====

  /**
   * 将操作员 ID 加入指定 token 的 operatorIds
   * 用于：用户创建操作员后自动绑定到自己的 token
   */
  async addOperatorToToken(tokenId: string, operatorId: string): Promise<void> {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token) return;
    if (!token.operatorIds.includes(operatorId)) {
      token.operatorIds.push(operatorId);
      await this.saveConfig();
    }
  }

  /**
   * 从所有 token 的 operatorIds 中移除指定操作员 ID
   * 用于：操作员被删除后清理引用
   */
  async removeOperatorFromAllTokens(operatorId: string): Promise<void> {
    let changed = false;
    for (const token of this.config.tokens) {
      const idx = token.operatorIds.indexOf(operatorId);
      if (idx !== -1) {
        token.operatorIds.splice(idx, 1);
        changed = true;
      }
    }
    if (changed) {
      await this.saveConfig();
    }
  }

  /**
   * 检查 token 是否还能添加更多操作员
   * @returns true 表示可以创建，false 表示已达上限
   */
  canAddOperator(tokenId: string): boolean {
    const token = this.config.tokens.find(t => t.id === tokenId);
    if (!token) return false;
    if (token.role === UserRole.ADMIN) return true; // Admin 无限制
    if (token.maxOperators === undefined || token.maxOperators === 0) return true; // 0 或未设置表示不限制
    return token.operatorIds.length < token.maxOperators;
  }

  /**
   * 获取 token 的 maxOperators 限制
   */
  getTokenMaxOperators(tokenId: string): number | undefined {
    const token = this.config.tokens.find(t => t.id === tokenId);
    return token?.maxOperators;
  }

  // ===== 角色权限检查工具 =====

  static hasMinRole(userRole: UserRole, requiredRole: UserRole): boolean {
    return USER_ROLE_LEVEL[userRole] >= USER_ROLE_LEVEL[requiredRole];
  }

  static hasOperatorAccess(userRole: UserRole, operatorIds: string[], operatorId: string): boolean {
    if (userRole === UserRole.ADMIN) return true;
    return operatorIds.includes(operatorId);
  }
}
