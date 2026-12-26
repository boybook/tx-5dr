import { useState, useEffect, useCallback, useMemo, type ReactElement } from 'react';
import { createLogger } from '../../utils/logger';

const logger = createLogger('TokenManagement');
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Chip,
  Description,
  Input,
  Label,
  ListBox,
  Modal,
  Radio,
  RadioGroup,
  Checkbox,
  CheckboxGroup,
  Spinner,
  Select,
  TextField,
  Tooltip,
} from '@heroui/react';
import { addToast } from '../../utils/toast';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus, faTrash, faCopy, faCheck, faRotate, faLock, faChevronDown, faShareNodes, faEye, faEyeSlash, faPen } from '@fortawesome/free-solid-svg-icons';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '@tx5dr/core';
import {
  buildRadioFrequencyPermissionGrants,
  FREQUENCY_PERMISSION_BAND_RANGES,
  getPresetFrequenciesFromFrequencyGrants,
  getRangesFromFrequencyGrants,
  UserRole,
  Permission,
  PERMISSION_GROUPS,
} from '@tx5dr/contracts';
import type { TokenInfo, CreateTokenRequest, NetworkInfo, PermissionGrant, PresetFrequency, UpdateTokenRequest, OAuthIdentity, OAuthProviderAdmin } from '@tx5dr/contracts';
import { useOperators } from '../../store/radioStore';
import { SettingsPage } from '../settings/SettingsLayout';
import { OAuthSettings } from '../settings/OAuthSettings';
import { SETTINGS_CARD_CLASS_NAME, SETTINGS_CARD_PROPS } from '../settings/settingsCardStyles';
import { formatFrequencyMHz } from '@tx5dr/core';

const ROLE_COLORS: Record<string, 'default' | 'accent' | 'warning'> = {
  viewer: 'default',
  operator: 'accent',
  admin: 'warning',
};
const CUSTOM_BAND = 'custom';
const CUSTOM_RANGE_BAND = 'custom';
const FREQUENCY_RANGE_BAND_OPTIONS = Object.entries(FREQUENCY_PERMISSION_BAND_RANGES).map(([key, range]) => ({
  key,
  label: `${key} ${formatFrequencyMHz(range.minFrequency)}-${formatFrequencyMHz(range.maxFrequency)} MHz`,
  range,
}));

type CreateLoginCredentialInitMode = 'none' | 'admin' | 'self-service';
type LoginCredentialStatusKind = 'token-only' | 'configured' | 'self-service-pending' | 'admin-draft' | 'clearing';
const LOGIN_CREDENTIAL_STATUS_I18N_KEYS: Record<LoginCredentialStatusKind, string> = {
  'token-only': 'tokenOnly',
  configured: 'configured',
  'self-service-pending': 'selfServicePending',
  'admin-draft': 'adminDraft',
  clearing: 'clearing',
};

interface FrequencyRangeDraft {
  id: string;
  bandKey: string;
  minMHz: string;
  maxMHz: string;
}

interface LoginCredentialUiState {
  kind: LoginCredentialStatusKind;
  configured: boolean;
  editorOpen: boolean;
  passwordRequired: boolean;
  selfServiceAllowed: boolean;
}

function getLoginCredentialUiState(
  token: TokenInfo | null,
  draft: {
    initMode: CreateLoginCredentialInitMode;
    editorOpen: boolean;
    clearing: boolean;
    selfServiceAllowed: boolean;
  },
): LoginCredentialUiState {
  const configured = Boolean(token?.loginCredential) && !draft.clearing;
  const selfServiceAllowed = token
    ? draft.selfServiceAllowed
    : draft.initMode === 'self-service' || (draft.initMode === 'admin' && draft.selfServiceAllowed);
  const editorOpen = token ? draft.editorOpen && !draft.clearing : draft.initMode === 'admin';

  return {
    kind: draft.clearing
      ? 'clearing'
      : configured
        ? 'configured'
        : !token && draft.initMode === 'admin'
          ? 'admin-draft'
          : selfServiceAllowed
          ? 'self-service-pending'
          : 'token-only',
    configured,
    editorOpen,
    passwordRequired: token ? editorOpen && !token.loginCredential : draft.initMode === 'admin',
    selfServiceAllowed,
  };
}

function expiryKeyToTimestamp(key: string): number | undefined {
  if (key === 'never') return undefined;
  const days = parseInt(key);
  return Date.now() + days * 24 * 60 * 60 * 1000;
}

function formatMHzValue(frequencyHz: number): string {
  return Number((frequencyHz / 1_000_000).toFixed(6)).toString();
}

function createFrequencyRangeDraft(range?: { band?: string; minFrequency: number; maxFrequency: number }): FrequencyRangeDraft {
  const id = `range-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (range) {
    return {
      id,
      bandKey: range.band ?? CUSTOM_RANGE_BAND,
      minMHz: formatMHzValue(range.minFrequency),
      maxMHz: formatMHzValue(range.maxFrequency),
    };
  }

  const defaultRange = FREQUENCY_PERMISSION_BAND_RANGES['20m'];
  return {
    id,
    bandKey: '20m',
    minMHz: formatMHzValue(defaultRange.minFrequency),
    maxMHz: formatMHzValue(defaultRange.maxFrequency),
  };
}

function parseFrequencyRangeDraft(draft: FrequencyRangeDraft): { band?: string; minFrequency: number; maxFrequency: number } | null {
  const minMHz = Number(draft.minMHz);
  const maxMHz = Number(draft.maxMHz);
  if (!Number.isFinite(minMHz) || !Number.isFinite(maxMHz) || minMHz <= 0 || maxMHz <= 0 || minMHz > maxMHz) {
    return null;
  }
  return {
    band: draft.bandKey === CUSTOM_RANGE_BAND ? undefined : draft.bandKey,
    minFrequency: Math.round(minMHz * 1_000_000),
    maxFrequency: Math.round(maxMHz * 1_000_000),
  };
}

function hasUnconditionalFrequencyGrant(grants: PermissionGrant[] | undefined): boolean {
  return (grants ?? []).some((grant) => (
    grant.permission === Permission.RADIO_SET_FREQUENCY && grant.conditions === undefined
  ));
}

function oauthIdentityName(identity: { displayName?: string; email?: string; subject: string }): string {
  return identity.displayName || identity.email || identity.subject;
}

function oauthBindingKey(tokenId: string, { providerId, issuer, subject }: OAuthIdentity): string {
  return JSON.stringify([tokenId, providerId, issuer, subject]);
}

interface OAuthBindingsProps {
  token: TokenInfo;
  providerNames: Record<string, string>;
  unlinkingKey: string | null;
  onUnlink: (tokenId: string, identity: OAuthIdentity) => void;
}

function OAuthBindings({ token, providerNames, unlinkingKey, onUnlink }: OAuthBindingsProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5 border-t border-separator pt-3">
      <p className="text-xs font-medium text-muted">{t('auth:oauth.adminBindingsTitle')}</p>
      {token.oauthIdentities?.length ? token.oauthIdentities.map((identity) => {
        const bindingKey = oauthBindingKey(token.id, identity);
        const accountName = oauthIdentityName(identity);
        return (
          <div key={bindingKey} role="group" aria-label={accountName} className="flex items-center justify-between gap-3 rounded-(--field-radius) bg-default px-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-xs text-foreground">{accountName}</p>
              <p className="truncate text-xs text-muted">
                {providerNames[identity.providerId] ?? identity.providerId}{identity.email && identity.email !== accountName ? ` · ${identity.email}` : ''}
              </p>
              <p className="break-all text-xs text-muted">{identity.issuer} · {identity.subject}</p>
            </div>
            <Button
              size="sm"
              variant="danger-soft"
              isPending={unlinkingKey === bindingKey}
              isDisabled={unlinkingKey !== null}
              onPress={() => onUnlink(token.id, identity)}
            >
              {t('auth:oauth.adminUnlink')}
            </Button>
          </div>
        );
      }) : (
        <p className="text-xs text-muted">{t('auth:oauth.adminBindingsEmpty')}</p>
      )}
    </div>
  );
}

interface TokenCardProps {
  token: TokenInfo;
  revokedBindings?: ReactElement;
  operators: { id: string; context: { myCall: string; frequency?: number } }[];
  onRevoke: (id: string) => void;
  onRegenerate: (id: string) => void;
  onShare: (token: TokenInfo) => void;
  onEdit: (token: TokenInfo) => void;
}

function TokenCard({ token, revokedBindings, operators, onRevoke, onRegenerate, onShare, onEdit }: TokenCardProps) {
  const { t } = useTranslation();
  const [showBindings, setShowBindings] = useState(false);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [tokenVisible, setTokenVisible] = useState(false);
  const roleLabels: Record<string, string> = {
    viewer: t('common:role.viewer'),
    operator: t('common:role.operator'),
    admin: t('common:role.admin'),
  };
  const handleCopyToken = useCallback(async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 2000);
    } catch { /* ignore */ }
  }, []);
  return (
    <Card {...SETTINGS_CARD_PROPS} className={`gap-0 p-0 ${SETTINGS_CARD_CLASS_NAME} ${token.revoked && !revokedBindings ? 'opacity-50' : ''}`}>
      <Card.Content className="gap-2 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className={`w-2 h-2 rounded-full ${token.revoked ? 'bg-danger' : 'bg-success'}`} />
            <span className="text-sm font-medium text-foreground">
              {token.label === 'Initial admin token' ? t('auth:token.initialAdminToken') : token.label}
            </span>
            <Chip size="sm" variant="soft" color={ROLE_COLORS[token.role]}>
              <Chip.Label>{roleLabels[token.role]}</Chip.Label>
            </Chip>
            {token.system && (
              <Chip size="sm" variant="soft" color="default">
                <FontAwesomeIcon icon={faLock} className="text-[10px]" />
                <Chip.Label>{t('auth:token.system')}</Chip.Label>
              </Chip>
            )}
            {token.operatorIds.length > 0 && (
              <span className="text-xs text-muted">
                {t('auth:token.operatorCount', { count: token.operatorIds.length })}
              </span>
            )}
            {token.maxOperators !== undefined && token.role !== 'admin' && (
              <span className="text-xs text-muted">
                {t('auth:token.maxOperators', { max: token.maxOperators === 0 ? t('auth:token.unlimited') : token.maxOperators })}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {revokedBindings && (
              <Button
                size="sm"
                variant="secondary"
                aria-expanded={showBindings}
                onPress={() => setShowBindings(open => !open)}
              >
                {t('auth:oauth.manageBindings')}
                <FontAwesomeIcon icon={faChevronDown} className={`transition-transform ${showBindings ? '' : '-rotate-90'}`} />
              </Button>
            )}
            {token.token && !token.revoked && (
              <Tooltip>
                <Button
                  size="sm"
                  variant="secondary"
                  isIconOnly
                  onPress={() => onShare(token)}
                  aria-label={t('auth:token.share')}
                >
                  <FontAwesomeIcon icon={faShareNodes} />
                </Button>
                <Tooltip.Content>{t('auth:token.share')}</Tooltip.Content>
              </Tooltip>
            )}
            {token.system && !token.revoked && (
              <Tooltip>
                <Button
                  size="sm"
                  variant="tertiary"
                  className="text-warning"
                  isIconOnly
                  onPress={() => onRegenerate(token.id)}
                  aria-label={t('auth:token.regenerate')}
                >
                  <FontAwesomeIcon icon={faRotate} />
                </Button>
                <Tooltip.Content>{t('auth:token.regenerate')}</Tooltip.Content>
              </Tooltip>
            )}
            {!token.revoked && (
              <Tooltip>
                <Button
                  size="sm"
                  variant="tertiary"
                  isIconOnly
                  onPress={() => onEdit(token)}
                  aria-label={t('auth:token.edit')}
                >
                  <FontAwesomeIcon icon={faPen} />
                </Button>
                <Tooltip.Content>{t('auth:token.edit')}</Tooltip.Content>
              </Tooltip>
            )}
            {!token.revoked && !token.system && (
              <Tooltip>
                <Button
                  size="sm"
                  variant="danger-soft"
                  isIconOnly
                  onPress={() => onRevoke(token.id)}
                  aria-label={t('auth:token.revoke')}
                >
                  <FontAwesomeIcon icon={faTrash} />
                </Button>
                <Tooltip.Content>{t('auth:token.revoke')}</Tooltip.Content>
              </Tooltip>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          <span>{t('auth:token.createdAt', { date: new Date(token.createdAt).toLocaleDateString() })}</span>
          {token.lastUsedAt && (
            <span>{t('auth:token.lastUsed', { date: new Date(token.lastUsedAt).toLocaleDateString() })}</span>
          )}
          {token.expiresAt && (
            <span>{t('auth:token.expiresAt', { date: new Date(token.expiresAt).toLocaleDateString() })}</span>
          )}
          {token.revoked && <span className="text-danger">{t('auth:token.revoked')}</span>}
        </div>
        {token.operatorIds.length > 0 && (
          <div className="text-xs text-muted">
            {t('auth:token.operators')}: {token.operatorIds.map((id) => {
              const op = operators.find((o) => o.id === id);
              return op ? `${op.context.myCall}(${op.context.frequency}Hz)` : id;
            }).join(', ')}
          </div>
        )}
        {token.permissionGrants && token.permissionGrants.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {token.permissionGrants.map((grant, index) => (
              <Chip key={`${grant.permission}-${index}`} size="sm" variant="soft" color="default" className="h-5 text-xs">
                <Chip.Label>{t(`auth:permissions.${grant.permission.replace(':', '.')}`)}</Chip.Label>
              </Chip>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {token.loginCredential ? (
            <Chip size="sm" variant="soft" color="success" className="h-5 text-xs">
              <Chip.Label>{t('auth:token.loginCredential.cardConfigured', { username: token.loginCredential.username })}</Chip.Label>
            </Chip>
          ) : (
            <Chip size="sm" variant="soft" color="default" className="h-5 text-xs">
              <Chip.Label>{t('auth:token.loginCredential.cardNotConfigured')}</Chip.Label>
            </Chip>
          )}
          {token.allowSelfLoginCredential && (
            <Chip size="sm" variant="soft" color="accent" className="h-5 text-xs">
              <Chip.Label>{t('auth:token.loginCredential.cardSelfService')}</Chip.Label>
            </Chip>
          )}
          {token.oauthIdentities && token.oauthIdentities.length > 0 && (
            <Chip size="sm" variant="soft" color="success" className="h-5 text-xs">
              <Chip.Label>
                {token.oauthIdentities.length > 1
                  ? t('auth:oauth.cardBoundMore', {
                    name: oauthIdentityName(token.oauthIdentities[0]),
                    count: token.oauthIdentities.length,
                  })
                  : t('auth:oauth.cardBound', { name: oauthIdentityName(token.oauthIdentities[0]) })}
              </Chip.Label>
            </Chip>
          )}
        </div>
        {showBindings && revokedBindings}
        {token.token && !token.revoked && (
          <div className="flex items-center gap-1 rounded-(--field-radius) bg-default px-3 py-1.5">
            <code className="flex-1 text-xs break-all text-muted select-all">
              {tokenVisible ? token.token : '•'.repeat(Math.min(token.token.length, 32))}
            </code>
            <Tooltip>
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                className="min-w-6 w-6 h-6 shrink-0"
                onPress={() => setTokenVisible(v => !v)}
                aria-label={tokenVisible ? t('auth:token.hide') : t('auth:token.show')}
              >
                <FontAwesomeIcon
                  icon={tokenVisible ? faEyeSlash : faEye}
                  className="text-muted/75 text-xs"
                />
              </Button>
              <Tooltip.Content>{tokenVisible ? t('auth:token.hide') : t('auth:token.show')}</Tooltip.Content>
            </Tooltip>
            <Tooltip>
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                className="min-w-6 w-6 h-6 shrink-0"
                onPress={() => handleCopyToken(token.token!)}
                aria-label={t('auth:token.copy')}
              >
                <FontAwesomeIcon
                  icon={tokenCopied ? faCheck : faCopy}
                  className={tokenCopied ? 'text-success text-xs' : 'text-muted/75 text-xs'}
                />
              </Button>
              <Tooltip.Content>{t('auth:token.copy')}</Tooltip.Content>
            </Tooltip>
          </div>
        )}
      </Card.Content>
    </Card>
  );
}

export function TokenManagement() {
  const { t } = useTranslation();
  const ROLE_LABELS = useMemo(() => ({
    viewer: t('common:role.viewer'),
    operator: t('common:role.operator'),
    admin: t('common:role.admin'),
  }), [t]);
  const EXPIRY_OPTIONS = useMemo(() => [
    { key: 'never', label: t('auth:token.expiryOptions.never') },
    { key: '1d', label: t('auth:token.expiryOptions.1d') },
    { key: '7d', label: t('auth:token.expiryOptions.7d') },
    { key: '30d', label: t('auth:token.expiryOptions.30d') },
    { key: '90d', label: t('auth:token.expiryOptions.90d') },
  ], [t]);
  const { operators } = useOperators();
  const formatBandLabel = useCallback((band?: string | null): string => (
    !band || band.toLowerCase() === CUSTOM_BAND ? t('common:freqPresets.customBand') : band
  ), [t]);
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editingToken, setEditingToken] = useState<TokenInfo | null>(null);
  const editingTokenLive = editingToken ? (tokens.find(token => token.id === editingToken.id) ?? editingToken) : null;
  const [copied, setCopied] = useState(false);
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  // 分享弹窗状态（创建成功 + 列表分享 共用）
  const [sharingToken, setSharingToken] = useState<TokenInfo | null>(null);
  const [justCreatedTokenValue, setJustCreatedTokenValue] = useState<string | null>(null);
  const [selectedAddressIndex, setSelectedAddressIndex] = useState(0);
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [oauthUnlinkingKey, setOauthUnlinkingKey] = useState<string | null>(null);
  const [oauthProviderNames, setOAuthProviderNames] = useState<Record<string, string>>({});
  const handleOAuthProvidersChange = useCallback((providers: OAuthProviderAdmin[]) => {
    setOAuthProviderNames(Object.fromEntries(providers.map(provider => [provider.id, provider.displayName])));
  }, []);

  // 创建表单状态
  const [newLabel, setNewLabel] = useState('');
  const [newRole, setNewRole] = useState<UserRole>(UserRole.OPERATOR);
  const [newOperatorIds, setNewOperatorIds] = useState<string[]>([]);
  const [newExpiry, setNewExpiry] = useState('never');
  const [newMaxOperators, setNewMaxOperators] = useState('1');
  const [loginCredentialInitMode, setLoginCredentialInitMode] = useState<CreateLoginCredentialInitMode>('none');
  const [loginCredentialUsername, setLoginCredentialUsername] = useState('');
  const [loginCredentialPassword, setLoginCredentialPassword] = useState('');
  const [allowSelfLoginCredential, setAllowSelfLoginCredential] = useState(false);
  const [showCredentialEditor, setShowCredentialEditor] = useState(false);
  const [clearExistingCredential, setClearExistingCredential] = useState(false);
  const [creating, setCreating] = useState(false);

  // 权限授予状态
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
  const [frequencyPresets, setFrequencyPresets] = useState<PresetFrequency[]>([]);
  const [selectedPresetFrequencies, setSelectedPresetFrequencies] = useState<string[]>([]);
  const [frequencyRangeDrafts, setFrequencyRangeDrafts] = useState<FrequencyRangeDraft[]>([]);
  const [presetsLoading, setPresetsLoading] = useState(false);

  // 加载 Token 列表
  const loadTokens = useCallback(async () => {
    try {
      const list = await api.getTokens();
      setTokens(list);
    } catch (err) {
      logger.error('Failed to load token list:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTokens();
    api.getNetworkInfo().then(setNetworkInfo).catch(() => {});
  }, [loadTokens]);

  // 当弹窗打开且选中了频率权限时，加载频率预设
  useEffect(() => {
    if (!createModalOpen || !selectedPermissions.includes(Permission.RADIO_SET_FREQUENCY)) return;
    if (frequencyPresets.length > 0) return; // already loaded
    setPresetsLoading(true);
    api.getPresetFrequencies()
      .then((resp) => setFrequencyPresets(resp.presets))
      .catch(() => {})
      .finally(() => setPresetsLoading(false));
  }, [createModalOpen, selectedPermissions, frequencyPresets.length]);

  // 构建 permissionGrants
  const buildPermissionGrants = useCallback((): PermissionGrant[] | undefined => {
    if (selectedPermissions.length === 0) return undefined;
    const grants: PermissionGrant[] = [];

    for (const permission of selectedPermissions) {
      if (permission !== Permission.RADIO_SET_FREQUENCY) {
        grants.push({ permission: permission as Permission });
      }
    }

    if (selectedPermissions.includes(Permission.RADIO_SET_FREQUENCY)) {
      const ranges = frequencyRangeDrafts.map((draft, index) => {
        const range = parseFrequencyRangeDraft(draft);
        if (range === null) {
          throw new Error(`Invalid frequency range at index ${index}`);
        }
        return range;
      });
      grants.push(...buildRadioFrequencyPermissionGrants(
        selectedPresetFrequencies.map(Number),
        ranges,
      ));
    }

    return grants;
  }, [frequencyRangeDrafts, selectedPermissions, selectedPresetFrequencies]);

  const hasInvalidFrequencyRanges = useMemo(() => (
    selectedPermissions.includes(Permission.RADIO_SET_FREQUENCY)
    && frequencyRangeDrafts.some((draft) => parseFrequencyRangeDraft(draft) === null)
  ), [frequencyRangeDrafts, selectedPermissions]);

  const loginCredentialUiState = useMemo(() => getLoginCredentialUiState(editingToken, {
    initMode: loginCredentialInitMode,
    editorOpen: showCredentialEditor,
    clearing: clearExistingCredential,
    selfServiceAllowed: allowSelfLoginCredential,
  }), [allowSelfLoginCredential, clearExistingCredential, editingToken, loginCredentialInitMode, showCredentialEditor]);
  const shouldShowCredentialInputs = loginCredentialUiState.editorOpen;
  const isCredentialUsernameValid = loginCredentialUsername.trim().length >= 3;
  const isCredentialPasswordValid = loginCredentialPassword.length === 0 || loginCredentialPassword.length >= 8;
  const isCredentialFormValid = !shouldShowCredentialInputs
    || (isCredentialUsernameValid
      && isCredentialPasswordValid
      && (!loginCredentialUiState.passwordRequired || loginCredentialPassword.length >= 8));

  // 关闭创建/编辑 Modal 并重置表单
  const closeFormModal = useCallback(() => {
    setCreateModalOpen(false);
    setEditingToken(null);
    setNewLabel('');
    setNewRole(UserRole.OPERATOR);
    setNewOperatorIds([]);
    setNewExpiry('never');
    setNewMaxOperators('1');
    setLoginCredentialInitMode('none');
    setLoginCredentialUsername('');
    setLoginCredentialPassword('');
    setAllowSelfLoginCredential(false);
    setShowCredentialEditor(false);
    setClearExistingCredential(false);
    setSelectedPermissions([]);
    setSelectedPresetFrequencies([]);
    setFrequencyRangeDrafts([]);
  }, []);

  // 创建 Token
  const handleCreate = useCallback(async () => {
    if (!newLabel.trim()) return;
    if (loginCredentialInitMode === 'admin' && (!loginCredentialUsername.trim() || loginCredentialPassword.length < 8)) {
      addToast({
        title: t('auth:token.loginCredential.validationFailed'),
        description: t('auth:token.loginCredential.passwordRequiredForCreate'),
        color: 'danger',
        timeout: 4000,
      });
      return;
    }
    if (hasInvalidFrequencyRanges) {
      addToast({
        title: t('auth:permissions.frequencyRangeInvalid'),
        color: 'danger',
        timeout: 4000,
      });
      return;
    }
    setCreating(true);
    try {
      const permissionGrants = newRole === UserRole.OPERATOR ? buildPermissionGrants() : undefined;
      const req: CreateTokenRequest = {
        label: newLabel.trim(),
        role: newRole,
        operatorIds: newRole === UserRole.ADMIN ? [] : newOperatorIds,
        expiresAt: expiryKeyToTimestamp(newExpiry),
        maxOperators: parseInt(newMaxOperators) || 1,
        allowSelfLoginCredential: loginCredentialInitMode === 'self-service'
          ? true
          : loginCredentialInitMode === 'admin'
            ? allowSelfLoginCredential
            : false,
        ...(permissionGrants ? { permissionGrants } : {}),
        ...(loginCredentialInitMode === 'admin' ? {
          loginCredential: {
            username: loginCredentialUsername.trim(),
            password: loginCredentialPassword,
          },
        } : {}),
      };
      const resp = await api.createToken(req);
      closeFormModal();
      await loadTokens();
      // 打开分享弹窗，附带刚创建的 token 明文
      setSharingToken({
        id: resp.id,
        token: resp.token,
        label: resp.label,
        role: resp.role,
        operatorIds: resp.operatorIds,
        maxOperators: resp.maxOperators,
        permissionGrants: resp.permissionGrants,
        allowSelfLoginCredential: resp.allowSelfLoginCredential,
        loginCredential: resp.loginCredential,
        createdBy: null,
        createdAt: Date.now(),
        revoked: false,
      });
      setJustCreatedTokenValue(resp.token);
      setSelectedAddressIndex(0);
      setShareLinkCopied(false);
    } catch (err) {
      addToast({
        title: t('auth:token.createFailed'),
        description: typeof err === 'object' && err !== null && 'userMessage' in err && typeof err.userMessage === 'string'
          ? err.userMessage
          : err instanceof Error ? err.message : t('errors:code.UNKNOWN_ERROR.userMessage'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setCreating(false);
    }
  }, [allowSelfLoginCredential, buildPermissionGrants, closeFormModal, hasInvalidFrequencyRanges, loadTokens, loginCredentialInitMode, loginCredentialPassword, loginCredentialUsername, newExpiry, newLabel, newMaxOperators, newOperatorIds, newRole, t]);

  // 打开编辑 Modal（复用创建 Modal 的表单状态）
  const handleEdit = useCallback((token: TokenInfo) => {
    setEditingToken(token);
    setNewLabel(token.label);
    setNewRole(token.role as UserRole);
    setNewOperatorIds(token.operatorIds);
    setNewMaxOperators(String(token.maxOperators ?? 1));
    setLoginCredentialInitMode('none');
    setLoginCredentialUsername(token.loginCredential?.username ?? '');
    setLoginCredentialPassword('');
    setAllowSelfLoginCredential(token.allowSelfLoginCredential ?? false);
    setShowCredentialEditor(false);
    setClearExistingCredential(false);
    // 从现有 permissionGrants 恢复选中的权限和频率条件
    const presetFrequencies = getPresetFrequenciesFromFrequencyGrants(token.permissionGrants);
    const frequencyRanges = getRangesFromFrequencyGrants(token.permissionGrants);
    const recoverFrequencyPermission = hasUnconditionalFrequencyGrant(token.permissionGrants)
      || presetFrequencies.length > 0
      || frequencyRanges.length > 0;
    const perms = [
      ...new Set([
        ...(token.permissionGrants ?? [])
          .filter((grant) => grant.permission !== Permission.RADIO_SET_FREQUENCY)
          .map(g => g.permission),
        ...(recoverFrequencyPermission ? [Permission.RADIO_SET_FREQUENCY] : []),
      ]),
    ];
    setSelectedPermissions(perms);
    setSelectedPresetFrequencies(presetFrequencies.map(String));
    setFrequencyRangeDrafts(frequencyRanges.map(createFrequencyRangeDraft));
    // expiry: 编辑时不改变已有过期时间，显示为 "never"（保持不变）
    setNewExpiry('never');
    setCreateModalOpen(true);
  }, []);

  // 更新 Token
  const handleUpdate = useCallback(async () => {
    if (!editingToken || !newLabel.trim()) return;
    if (shouldShowCredentialInputs && !loginCredentialUsername.trim()) {
      addToast({
        title: t('auth:token.loginCredential.validationFailed'),
        description: t('auth:token.loginCredential.usernameRequired'),
        color: 'danger',
        timeout: 4000,
      });
      return;
    }
    if (loginCredentialUiState.passwordRequired && loginCredentialPassword.length < 8) {
      addToast({
        title: t('auth:token.loginCredential.validationFailed'),
        description: t('auth:token.loginCredential.passwordRequiredForCreate'),
        color: 'danger',
        timeout: 4000,
      });
      return;
    }
    if (shouldShowCredentialInputs && loginCredentialPassword.length > 0 && loginCredentialPassword.length < 8) {
      addToast({
        title: t('auth:token.loginCredential.validationFailed'),
        description: t('auth:token.loginCredential.passwordTooShort'),
        color: 'danger',
        timeout: 4000,
      });
      return;
    }
    if (hasInvalidFrequencyRanges) {
      addToast({
        title: t('auth:permissions.frequencyRangeInvalid'),
        color: 'danger',
        timeout: 4000,
      });
      return;
    }
    setCreating(true);
    try {
      const permissionGrants = newRole === UserRole.OPERATOR ? (buildPermissionGrants() ?? null) : null;
      const req: UpdateTokenRequest = {
        label: newLabel.trim(),
        role: newRole,
        operatorIds: newRole === UserRole.ADMIN ? [] : newOperatorIds,
        maxOperators: parseInt(newMaxOperators) || 1,
        allowSelfLoginCredential,
        permissionGrants,
        ...(clearExistingCredential
          ? { loginCredential: null }
          : shouldShowCredentialInputs
            ? {
              loginCredential: {
                username: loginCredentialUsername.trim(),
                ...(loginCredentialPassword ? { password: loginCredentialPassword } : {}),
              },
            }
            : {}),
      };
      const updatedToken = await api.updateToken(editingToken.id, req);
      const title = clearExistingCredential
        ? t('auth:token.loginCredential.disabledSuccess')
        : shouldShowCredentialInputs && updatedToken.loginCredential
          ? t(editingToken.loginCredential
            ? 'auth:token.loginCredential.updatedSuccess'
            : 'auth:token.loginCredential.enabledSuccess')
          : !updatedToken.loginCredential && allowSelfLoginCredential
            ? t('auth:token.loginCredential.selfServiceOnlySuccess')
            : t('auth:token.loginCredential.permissionUpdateSuccess');
      addToast({ title, color: 'success', timeout: 3000 });
      closeFormModal();
      await loadTokens();
    } catch (err) {
      addToast({
        title: t('auth:token.updateFailed'),
        description: typeof err === 'object' && err !== null && 'userMessage' in err && typeof err.userMessage === 'string'
          ? err.userMessage
          : err instanceof Error ? err.message : t('errors:code.UNKNOWN_ERROR.userMessage'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setCreating(false);
    }
  }, [allowSelfLoginCredential, buildPermissionGrants, clearExistingCredential, closeFormModal, editingToken, hasInvalidFrequencyRanges, loadTokens, loginCredentialPassword, loginCredentialUiState.passwordRequired, loginCredentialUsername, newLabel, newMaxOperators, newOperatorIds, newRole, shouldShowCredentialInputs, t]);

  // 撤销 Token
  const handleRevoke = useCallback(async (tokenId: string) => {
    try {
      await api.revokeToken(tokenId);
      addToast({ title: t('auth:token.revokeSuccess'), color: 'success', timeout: 3000 });
      await loadTokens();
    } catch (err) {
      addToast({
        title: t('auth:token.revokeFailed'),
        description: err instanceof Error ? err.message : t('errors:code.UNKNOWN_ERROR.userMessage'),
        color: 'danger',
        timeout: 5000,
      });
    }
  }, [loadTokens, t]);

  const handleUnlinkOAuth = useCallback(async (tokenId: string, identity: OAuthIdentity) => {
    const { providerId, issuer, subject } = identity;
    try {
      setOauthUnlinkingKey(oauthBindingKey(tokenId, identity));
      await api.unlinkOAuthLink(tokenId, providerId, { issuer, subject });
      addToast({ title: t('auth:oauth.adminUnlinkSuccess'), color: 'success', timeout: 3000 });
      await loadTokens();
    } catch (err) {
      addToast({
        title: t('auth:oauth.adminUnlinkFailed'),
        description: err instanceof Error ? err.message : t('errors:code.UNKNOWN_ERROR.userMessage'),
        color: 'danger',
        timeout: 5000,
      });
    } finally {
      setOauthUnlinkingKey(null);
    }
  }, [loadTokens, t]);

  // 重新生成系统令牌
  const handleRegenerate = useCallback(async (tokenId: string) => {
    try {
      const resp = await api.regenerateToken(tokenId);
      addToast({ title: t('auth:token.regenerated'), color: 'success', timeout: 3000 });
      await loadTokens();
      // 打开分享弹窗，显示新生成的令牌
      setSharingToken({
        id: resp.id,
        token: resp.token,
        label: resp.label,
        role: resp.role,
        operatorIds: resp.operatorIds,
        maxOperators: resp.maxOperators,
        permissionGrants: resp.permissionGrants,
        allowSelfLoginCredential: resp.allowSelfLoginCredential,
        loginCredential: resp.loginCredential,
        createdBy: null,
        createdAt: Date.now(),
        revoked: false,
      });
      setJustCreatedTokenValue(resp.token);
      setSelectedAddressIndex(0);
      setShareLinkCopied(false);
    } catch (err) {
      addToast({
        title: t('auth:token.regenerateFailed'),
        description: err instanceof Error ? err.message : t('errors:code.UNKNOWN_ERROR.userMessage'),
        color: 'danger',
        timeout: 5000,
      });
    }
  }, [loadTokens]);

  // 分享 token
  const handleShare = useCallback((token: TokenInfo) => {
    setSharingToken(token);
    setJustCreatedTokenValue(null);
    setSelectedAddressIndex(0);
    setShareLinkCopied(false);
  }, []);

  const shareUrl = useMemo(() => {
    if (!sharingToken?.token || !networkInfo || networkInfo.addresses.length === 0) return '';
    const base = networkInfo.addresses[selectedAddressIndex]?.url ?? networkInfo.addresses[0].url;
    return `${base}?auth_token=${encodeURIComponent(sharingToken.token)}`;
  }, [sharingToken, networkInfo, selectedAddressIndex]);

  const closeShareModal = useCallback(() => {
    setSharingToken(null);
    setJustCreatedTokenValue(null);
  }, []);

  const handleCopyShareLink = useCallback(async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareLinkCopied(true);
      setTimeout(() => setShareLinkCopied(false), 2000);
    } catch {
      addToast({ title: t('auth:token.copyFailed'), color: 'danger', timeout: 2000 });
    }
  }, [shareUrl, t]);

  // 复制到剪贴板
  const handleCopy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      addToast({ title: t('auth:token.copyFailed'), color: 'danger', timeout: 2000 });
    }
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Spinner size="lg" />
      </div>
    );
  }

  const bindingProps = {
    providerNames: oauthProviderNames,
    unlinkingKey: oauthUnlinkingKey,
    onUnlink: handleUnlinkOAuth,
  };

  return (
    <SettingsPage
      title={t('auth:token.title')}
      actions={(
        <Button
          size="sm"
          variant="primary"
          onPress={() => setCreateModalOpen(true)}
        >
          <FontAwesomeIcon icon={faPlus} />
          {t('auth:token.createNew')}
        </Button>
      )}
    >

      {/* Token 列表 */}
      {(() => {
        const activeTokens = tokens.filter(t => !t.revoked);
        const revokedTokens = tokens.filter(t => t.revoked);

        return (
          <div className="space-y-2">
            {tokens.length === 0 && (
              <p className="rounded-2xl border border-separator bg-surface px-4 py-8 text-center text-sm text-muted">{t('auth:token.noTokens')}</p>
            )}
            {activeTokens.map((token) => (
              <TokenCard
                key={token.id}
                token={token}
                operators={operators}
                onRevoke={handleRevoke}
                onRegenerate={handleRegenerate}
                onShare={handleShare}
                onEdit={handleEdit}
              />
            ))}
            {revokedTokens.length > 0 && (
              <>
                <button
                  type="button"
                  className="flex cursor-pointer items-center gap-2 px-1 py-1 text-xs text-muted transition-colors hover:text-foreground"
                  onClick={() => setShowRevoked(!showRevoked)}
                >
                  <FontAwesomeIcon
                    icon={faChevronDown}
                    className={`transition-transform text-[10px] ${showRevoked ? '' : '-rotate-90'}`}
                  />
                  <span>{t('auth:token.revokedList', { count: revokedTokens.length })}</span>
                </button>
                {showRevoked && revokedTokens.map((token) => (
                  <TokenCard
                    key={token.id}
                    token={token}
                    revokedBindings={token.oauthIdentities?.length ? <OAuthBindings token={token} {...bindingProps} /> : undefined}
                    operators={operators}
                    onRevoke={handleRevoke}
                    onRegenerate={handleRegenerate}
                    onShare={handleShare}
                    onEdit={handleEdit}
                  />
                ))}
              </>
            )}
          </div>
        );
      })()}

      <OAuthSettings onProvidersChange={handleOAuthProvidersChange} />

      {/* 创建 Token 弹窗 */}
      <Modal.Backdrop isOpen={createModalOpen} onOpenChange={(open) => !open && closeFormModal()}>
        <Modal.Container placement="center" size="lg" scroll="inside">
          <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{editingToken ? t('auth:token.editModal.title') : t('auth:token.createModal.title')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <TextField fullWidth value={newLabel} onChange={setNewLabel} isRequired>
              <Label>{t('auth:token.createModal.labelName')}</Label>
              <Input placeholder={t('auth:token.createModal.labelPlaceholder')} />
            </TextField>
            {/* 角色 */}
            <RadioGroup
                  value={newRole}
                  onChange={(v) => setNewRole(v as UserRole)}
                  isDisabled={!!editingToken?.system}
                >
                  <Label>{t('auth:token.createModal.roleLabel')}</Label>
                  <Description>{t('auth:token.createModal.roleDesc')}</Description>
                  {([
                    [UserRole.VIEWER, t('auth:token.createModal.roleViewer'), t('auth:token.createModal.roleViewerDesc')],
                    [UserRole.OPERATOR, t('auth:token.createModal.roleOperator'), t('auth:token.createModal.roleOperatorDesc')],
                    [UserRole.ADMIN, t('auth:token.createModal.roleAdmin'), t('auth:token.createModal.roleAdminDesc')],
                  ] as const).map(([value, label, description]) => (
                    <Radio key={value} value={value}>
                      <Radio.Content className="text-sm">
                        <Radio.Control>
                          <Radio.Indicator />
                        </Radio.Control>
                        {label}
                      </Radio.Content>
                      <Description>{description}</Description>
                    </Radio>
                  ))}
            </RadioGroup>

            {/* 授权操作员 */}
            {newRole !== UserRole.ADMIN && operators.length > 0 && (
              <CheckboxGroup
                    value={newOperatorIds}
                    onChange={setNewOperatorIds}
                  >
                    <Label>{t('auth:token.createModal.authorizedOperators')}</Label>
                    <Description>{t('auth:token.createModal.authorizedOperatorsDesc')}</Description>
                    {operators.map((op) => (
                      <Checkbox key={op.id} value={op.id}>
                        <Checkbox.Content className="text-sm">
                          <Checkbox.Control>
                            <Checkbox.Indicator />
                          </Checkbox.Control>
                          {op.context.myCall} ({op.context.frequency} Hz)
                        </Checkbox.Content>
                      </Checkbox>
                    ))}
              </CheckboxGroup>
            )}

            <div>
              <p className="text-sm font-medium text-foreground">{t('auth:token.loginCredential.sectionTitle')}</p>
              <p className="text-xs text-muted mb-2">{t('auth:token.loginCredential.sectionDesc')}</p>
              <Card variant="secondary">
                <Card.Header>
                  <Card.Title>
                    {t(`auth:token.loginCredential.status.${LOGIN_CREDENTIAL_STATUS_I18N_KEYS[loginCredentialUiState.kind]}.title`, {
                      username: editingToken?.loginCredential?.username ?? loginCredentialUsername.trim(),
                    })}
                  </Card.Title>
                  <Card.Description className="text-xs">
                    {t(`auth:token.loginCredential.status.${LOGIN_CREDENTIAL_STATUS_I18N_KEYS[loginCredentialUiState.kind]}.description`)}
                  </Card.Description>
                  {loginCredentialUiState.selfServiceAllowed && (
                    <Card.Description className="text-xs">
                      {t('auth:token.loginCredential.selfServicePermissionHint')}
                    </Card.Description>
                  )}
                </Card.Header>
                <Card.Content className="gap-3">

                {!editingToken ? (
                  <>
                    <RadioGroup
                      aria-label={t('auth:token.loginCredential.sectionTitle')}
                      value={loginCredentialInitMode}
                      onChange={(value) => setLoginCredentialInitMode(value as CreateLoginCredentialInitMode)}
                    >
                      {([
                        ['none', t('auth:token.loginCredential.initNone'), t('auth:token.loginCredential.initNoneDesc')],
                        ['admin', t('auth:token.loginCredential.initAdmin'), t('auth:token.loginCredential.initAdminDesc')],
                        ['self-service', t('auth:token.loginCredential.initSelfService'), t('auth:token.loginCredential.initSelfServiceDesc')],
                      ] as const).map(([value, label, description]) => (
                        <Radio key={value} value={value}>
                          <Radio.Content className="text-sm">
                            <Radio.Control>
                              <Radio.Indicator />
                            </Radio.Control>
                            {label}
                          </Radio.Content>
                          <Description>{description}</Description>
                        </Radio>
                      ))}
                    </RadioGroup>

                    {loginCredentialInitMode === 'admin' && (
                      <>
                        <TextField fullWidth value={loginCredentialUsername} onChange={setLoginCredentialUsername}>
                          <Label>{t('auth:token.loginCredential.usernameLabel')}</Label>
                          <Input placeholder={t('auth:token.loginCredential.usernamePlaceholder')} />
                        </TextField>
                        <TextField fullWidth type="password" value={loginCredentialPassword} onChange={setLoginCredentialPassword}>
                          <Label>{t('auth:token.loginCredential.passwordLabel')}</Label>
                          <Input placeholder={t('auth:token.loginCredential.passwordPlaceholderRequired')} />
                          <Description>{t('auth:token.loginCredential.passwordDescriptionRequired')}</Description>
                        </TextField>
                        <Checkbox
                          isSelected={allowSelfLoginCredential}
                          onChange={setAllowSelfLoginCredential}
                        >
                          <Checkbox.Content className="text-sm">
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                            {t('auth:token.loginCredential.allowSelfService')}
                          </Checkbox.Content>
                        </Checkbox>
                      </>
                    )}

                    {loginCredentialInitMode === 'self-service' && (
                      <p className="text-xs text-muted">
                        {t('auth:token.loginCredential.selfServiceInitHint')}
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <Checkbox
                      isSelected={allowSelfLoginCredential}
                      onChange={setAllowSelfLoginCredential}
                    >
                      <Checkbox.Content className="text-sm">
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        {t('auth:token.loginCredential.allowSelfService')}
                      </Checkbox.Content>
                    </Checkbox>

                    {shouldShowCredentialInputs ? (
                      <>
                        <TextField fullWidth value={loginCredentialUsername} onChange={setLoginCredentialUsername}>
                          <Label>{t('auth:token.loginCredential.usernameLabel')}</Label>
                          <Input placeholder={t('auth:token.loginCredential.usernamePlaceholder')} />
                        </TextField>
                        <TextField fullWidth type="password" value={loginCredentialPassword} onChange={setLoginCredentialPassword}>
                          <Label>{t('auth:token.loginCredential.passwordLabel')}</Label>
                          <Input
                            placeholder={editingToken.loginCredential
                              ? t('auth:token.loginCredential.passwordPlaceholderOptional')
                              : t('auth:token.loginCredential.passwordPlaceholderRequired')}
                          />
                          <Description>
                            {editingToken.loginCredential
                              ? t('auth:token.loginCredential.passwordDescriptionOptional')
                              : t('auth:token.loginCredential.passwordDescriptionRequired')}
                          </Description>
                        </TextField>
                        {editingToken.loginCredential && !clearExistingCredential && (
                          <Button
                            size="sm"
                            variant="danger-soft"
                            onPress={() => {
                              setClearExistingCredential(true);
                              setShowCredentialEditor(false);
                              setLoginCredentialUsername('');
                              setLoginCredentialPassword('');
                            }}
                          >
                            {t('auth:token.loginCredential.clearAction')}
                          </Button>
                        )}
                      </>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant={editingToken.loginCredential ? 'tertiary' : 'secondary'}
                          onPress={() => {
                            setShowCredentialEditor(true);
                            setClearExistingCredential(false);
                            setLoginCredentialUsername(editingToken.loginCredential?.username ?? loginCredentialUsername);
                            setLoginCredentialPassword('');
                          }}
                        >
                          {editingToken.loginCredential
                            ? t('auth:token.loginCredential.changeAction')
                            : t('auth:token.loginCredential.setNowAction')}
                        </Button>
                        {editingToken.loginCredential && (
                          <Button
                            size="sm"
                            variant="danger-soft"
                            onPress={() => {
                              setClearExistingCredential(true);
                              setShowCredentialEditor(false);
                              setLoginCredentialUsername('');
                              setLoginCredentialPassword('');
                            }}
                          >
                            {t('auth:token.loginCredential.clearAction')}
                          </Button>
                        )}
                      </div>
                    )}

                    {clearExistingCredential && (
                      <p className="text-xs text-warning">
                        {t('auth:token.loginCredential.clearHint')}
                      </p>
                    )}
                  </>
                )}
                {editingToken && editingTokenLive && (
                  <OAuthBindings token={editingTokenLive} {...bindingProps} />
                )}
                </Card.Content>
              </Card>
            </div>

            {/* 额外权限（仅 OPERATOR 角色显示） */}
            {newRole === UserRole.OPERATOR && (
              <div>
                <p className="text-sm font-medium text-foreground">{t('auth:permissions.title')}</p>
                <p className="text-xs text-muted mb-2">{t('auth:permissions.description')}</p>
                <Card variant="secondary" className="gap-3">
                  {PERMISSION_GROUPS.map((group) => (
                    <div key={group.key}>
                      <p className="text-xs text-muted font-medium mb-1.5">{t(`auth:permissions.group.${group.key}`)}</p>
                      <div className="flex flex-col gap-1 pl-1">
                        {group.permissions.map((perm) => (
                          <div key={perm}>
                            <Checkbox
                              isSelected={selectedPermissions.includes(perm)}
                              onChange={(checked) => {
                                if (checked) {
                                  setSelectedPermissions((prev) => [...prev, perm]);
                                } else {
                                  setSelectedPermissions((prev) => prev.filter((p) => p !== perm));
                                  if (perm === Permission.RADIO_SET_FREQUENCY) {
                                    setSelectedPresetFrequencies([]);
                                    setFrequencyRangeDrafts([]);
                                  }
                                }
                              }}
                            >
                              <Checkbox.Content>
                                <Checkbox.Control>
                                  <Checkbox.Indicator />
                                </Checkbox.Control>
                                <span className="text-sm">{t(`auth:permissions.${perm.replace(':', '.')}`)}</span>
                              </Checkbox.Content>
                            </Checkbox>
                            {/* 频率限制条件编辑器 */}
                            {perm === Permission.RADIO_SET_FREQUENCY && selectedPermissions.includes(perm) && (
                              <div className="pl-7 pt-1 pb-1 space-y-3">
                                <div>
                                  <p className="text-xs text-muted/75 mb-1.5">{t('auth:permissions.frequencyPresetRestriction')}</p>
                                {presetsLoading ? (
                                  <Spinner size="sm" />
                                ) : frequencyPresets.length > 0 ? (
                                  <CheckboxGroup
                                    aria-label={t('auth:permissions.frequencyPresetRestriction')}
                                    value={selectedPresetFrequencies}
                                    onChange={setSelectedPresetFrequencies}
                                  >
                                    {frequencyPresets.map((preset) => (
                                      <Checkbox key={String(preset.frequency)} value={String(preset.frequency)}>
                                        <Checkbox.Content>
                                          <Checkbox.Control>
                                            <Checkbox.Indicator />
                                          </Checkbox.Control>
                                          <span className="text-xs">{preset.description || `${formatFrequencyMHz(preset.frequency)} MHz`} — {formatBandLabel(preset.band)} {preset.mode}</span>
                                        </Checkbox.Content>
                                      </Checkbox>
                                    ))}
                                  </CheckboxGroup>
                                ) : null}
                                </div>

                                <div className="space-y-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <p className="text-xs text-muted/75">{t('auth:permissions.frequencyRangeRestriction')}</p>
                                    <Button
                                      size="sm"
                                      variant="tertiary"
                                      onPress={() => setFrequencyRangeDrafts((prev) => [...prev, createFrequencyRangeDraft()])}
                                    >
                                      {t('auth:permissions.frequencyRangeAdd')}
                                    </Button>
                                  </div>
                                  {frequencyRangeDrafts.map((range) => (
                                    <div key={range.id} className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-end">
                                      <Select
                                        fullWidth
                                        value={range.bandKey}
                                        onChange={(value) => {
                                          if (value == null || Array.isArray(value)) return;
                                          const key = String(value);
                                          setFrequencyRangeDrafts((prev) => prev.map((item) => {
                                            if (item.id !== range.id) return item;
                                            const presetRange = FREQUENCY_PERMISSION_BAND_RANGES[key];
                                            return {
                                              ...item,
                                              bandKey: key,
                                              ...(presetRange ? {
                                                minMHz: formatMHzValue(presetRange.minFrequency),
                                                maxMHz: formatMHzValue(presetRange.maxFrequency),
                                              } : {}),
                                            };
                                          }));
                                        }}
                                      >
                                        <Label>{t('auth:permissions.frequencyRangeBand')}</Label>
                                        <Select.Trigger>
                                          <Select.Value />
                                          <Select.Indicator />
                                        </Select.Trigger>
                                        <Select.Popover>
                                          <ListBox>
                                            {FREQUENCY_RANGE_BAND_OPTIONS.map((option) => (
                                              <ListBox.Item key={option.key} id={option.key} textValue={option.label}>
                                                {option.label}
                                                <ListBox.ItemIndicator />
                                              </ListBox.Item>
                                            ))}
                                            <ListBox.Item id={CUSTOM_RANGE_BAND} textValue={t('auth:permissions.frequencyRangeCustom')}>
                                              {t('auth:permissions.frequencyRangeCustom')}
                                              <ListBox.ItemIndicator />
                                            </ListBox.Item>
                                          </ListBox>
                                        </Select.Popover>
                                      </Select>
                                      <TextField
                                        fullWidth
                                        type="number"
                                        value={range.minMHz}
                                        onChange={(value) => setFrequencyRangeDrafts((prev) => prev.map((item) => (
                                          item.id === range.id ? { ...item, bandKey: CUSTOM_RANGE_BAND, minMHz: value } : item
                                        )))}
                                      >
                                        <Label>{t('auth:permissions.frequencyRangeMin')}</Label>
                                        <Input step="any" inputMode="decimal" />
                                      </TextField>
                                      <TextField
                                        fullWidth
                                        type="number"
                                        value={range.maxMHz}
                                        onChange={(value) => setFrequencyRangeDrafts((prev) => prev.map((item) => (
                                          item.id === range.id ? { ...item, bandKey: CUSTOM_RANGE_BAND, maxMHz: value } : item
                                        )))}
                                      >
                                        <Label>{t('auth:permissions.frequencyRangeMax')}</Label>
                                        <Input step="any" inputMode="decimal" />
                                      </TextField>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="text-danger"
                                        isIconOnly
                                        onPress={() => setFrequencyRangeDrafts((prev) => prev.filter((item) => item.id !== range.id))}
                                        aria-label={t('common:button.delete')}
                                      >
                                        <FontAwesomeIcon icon={faTrash} />
                                      </Button>
                                    </div>
                                  ))}
                                </div>
                                <p className={`text-xs mt-1 ${hasInvalidFrequencyRanges ? 'text-danger' : 'text-muted/50'}`}>
                                  {hasInvalidFrequencyRanges
                                    ? t('auth:permissions.frequencyRangeInvalid')
                                    : selectedPresetFrequencies.length === 0 && frequencyRangeDrafts.length === 0
                                      ? t('auth:permissions.frequencyRestrictionAllowAll')
                                      : t('auth:permissions.frequencyRestrictionSummary', {
                                        presetCount: selectedPresetFrequencies.length,
                                        rangeCount: frequencyRangeDrafts.length,
                                      })}
                                </p>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </Card>
              </div>
            )}

            {!editingToken && (
              <Select
                fullWidth
                value={newExpiry}
                onChange={(value) => {
                  if (value != null && !Array.isArray(value)) setNewExpiry(String(value));
                }}
              >
                <Label>{t('auth:token.createModal.expiryLabel')}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {EXPIRY_OPTIONS.map((opt) => (
                      <ListBox.Item key={opt.key} id={opt.key} textValue={opt.label}>
                        {opt.label}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            )}

            {newRole !== UserRole.ADMIN && (
              <TextField fullWidth type="number" value={newMaxOperators} onChange={setNewMaxOperators}>
                <Label>{t('auth:token.createModal.maxOperatorsLabel')}</Label>
                <Input min={0} />
                <Description>{t('auth:token.createModal.maxOperatorsDesc')}</Description>
              </TextField>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="tertiary" onPress={closeFormModal}>{t('common:button.cancel')}</Button>
            <Button
              variant="primary"
              onPress={editingToken ? handleUpdate : handleCreate}
              isPending={creating}
              isDisabled={!newLabel.trim() || !isCredentialFormValid || hasInvalidFrequencyRanges}
            >
              {creating && <Spinner size="sm" color="current" />}
              {editingToken ? t('common:button.save') : t('auth:token.create')}
            </Button>
          </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      {/* 分享 / 创建成功 弹窗（合并） */}
      <Modal.Backdrop isOpen={!!sharingToken} onOpenChange={(open) => !open && closeShareModal()}>
        <Modal.Container placement="center" size="md" scroll="inside">
          <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{justCreatedTokenValue ? t('auth:token.created.title') : t('auth:token.shareModal.title')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            {/* 创建成功时显示令牌明文 */}
            {justCreatedTokenValue && (
              <>
                <p className="text-sm text-muted">{t('auth:token.created.warning')}</p>
                <div className="flex items-center gap-2 bg-default rounded-field p-3">
                  <code className="flex-1 text-sm break-all">{justCreatedTokenValue}</code>
                  <Tooltip>
                    <Button
                      size="sm"
                      variant="tertiary"
                      isIconOnly
                      onPress={() => handleCopy(justCreatedTokenValue)}
                      aria-label={t('auth:token.copy')}
                    >
                      <FontAwesomeIcon icon={copied ? faCheck : faCopy} />
                    </Button>
                    <Tooltip.Content>{t('auth:token.copy')}</Tooltip.Content>
                  </Tooltip>
                </div>
                <div className="text-xs text-muted/75">
                  <p>{t('auth:token.created.labelInfo', { label: sharingToken?.label })}</p>
                  <p>{t('auth:token.created.roleInfo', { role: sharingToken?.role ? ROLE_LABELS[sharingToken.role] : '' })}</p>
                  {sharingToken?.operatorIds && sharingToken.operatorIds.length > 0 && (
                    <p>{t('auth:token.created.operatorsInfo', { ids: sharingToken.operatorIds.join(', ') })}</p>
                  )}
                </div>
              </>
            )}

            {!justCreatedTokenValue && (
              <p className="text-sm text-muted">{t('auth:token.shareModal.desc')}</p>
            )}

            {/* 地址选择（多网卡时显示） */}
            {networkInfo && networkInfo.addresses.length > 1 && (
              <Select
                fullWidth
                value={String(selectedAddressIndex)}
                onChange={(value) => {
                  if (value != null && !Array.isArray(value)) setSelectedAddressIndex(Number(value));
                }}
              >
                <Label>{t('auth:token.shareModal.selectAddress')}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {networkInfo.addresses.map((addr, i) => (
                      <ListBox.Item key={String(i)} id={String(i)} textValue={addr.url}>
                        {addr.url}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            )}

            {/* QR 码 + 分享链接 */}
            {shareUrl ? (
              <div className="flex flex-col items-center gap-3">
                <div className="bg-white p-4 rounded-xl shadow-xs">
                  <QRCodeSVG value={shareUrl} size={200} />
                </div>
                <div className="flex items-center gap-2 w-full bg-default rounded-field px-3 py-2">
                  <code className="flex-1 text-xs break-all text-muted">{shareUrl}</code>
                  <Tooltip>
                    <Button
                      size="sm"
                      variant="ghost"
                      isIconOnly
                      className="min-w-6 w-6 h-6 shrink-0"
                      onPress={handleCopyShareLink}
                      aria-label={t('auth:token.shareModal.copyLink')}
                    >
                      <FontAwesomeIcon
                        icon={shareLinkCopied ? faCheck : faCopy}
                        className={shareLinkCopied ? 'text-success text-xs' : 'text-muted/75 text-xs'}
                      />
                    </Button>
                    <Tooltip.Content>{t('auth:token.shareModal.copyLink')}</Tooltip.Content>
                  </Tooltip>
                </div>
              </div>
            ) : (
              <p className="text-sm text-warning-soft-foreground text-center py-4">{t('auth:token.shareModal.noToken')}</p>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="secondary"
              onPress={handleCopyShareLink}
              isDisabled={!shareUrl}
            >
              <FontAwesomeIcon icon={shareLinkCopied ? faCheck : faCopy} />
              {shareLinkCopied ? t('auth:token.shareModal.linkCopied') : t('auth:token.shareModal.copyLink')}
            </Button>
            <Button variant="primary" onPress={closeShareModal}>{t('auth:token.created.done')}</Button>
          </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </SettingsPage>
  );
}
