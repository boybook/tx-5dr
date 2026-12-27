import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Table,
  Button,
  Chip,
  CloseButton,
  DateField,
  Description,
  FieldError,
  Label,
  Pagination,
  RangeCalendar,
  SearchField,
  Spinner,
  Dropdown,
  Alert,
  Modal,
  Radio,
  RadioGroup,
  DateRangePicker,
  Switch,
  Tooltip,
} from '@heroui/react';
import type { DateValue, RangeValue, Selection } from 'react-aria-components';
import QSOFormModal from './QSOFormModal';
import IncompleteQsoReview from './IncompleteQsoReview';
import AnimatedLogbookGlobe from './AnimatedLogbookGlobe';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChevronDown, faMagnifyingGlass, faSync, faDownload, faUpload, faEdit, faTrash, faFolderOpen, faCog, faPlus, faTableCells, faListCheck } from '@fortawesome/free-solid-svg-icons';
import type {
  QSORecord,
  LogBookStatistics,
  CreateQSORequest,
  LogBookImportResult,
  LogBookExportOptions,
  LogbookHealth,
  LogbookBackupStatus,
  LogbookRestorePreflight,
  DigitalRadioEngineEvents,
} from '@tx5dr/contracts';
import { UserRole } from '@tx5dr/contracts';
import { api, WSClient, ApiError, getDisplayMode } from '@tx5dr/core';
import { getLogbookWebSocketUrl } from '../../utils/config';
import { hasDesktopCapability } from '../../utils/desktopBridge';
import { saveBlobFile } from '../../utils/fileDownload';
import { showErrorToast } from '../../utils/errorToast';
import { SyncConfigModal } from './SyncConfigModal';
import { createSyncPresentation } from './syncPresentation';
import { addToast } from '../../utils/toast';
import { useSyncProviderStatuses } from './useSyncProviderStatuses';
import { PluginIframeHost } from '../plugins/PluginIframeHost';
import { useTranslation } from 'react-i18next';
import { createLogger } from '../../utils/logger';
import LogbookLiveGlobe from './LogbookLiveGlobe';
import { LOGBOOK_BAND_OPTIONS } from './logbookBands';
import LogbookRecoveryModal from './LogbookRecoveryModal';
import { getAuthHeaders, getStoredJwt } from '../../utils/authHeaders';
import { QrzCallsignLink } from '../common/QrzCallsignLink';
import { useHasMinRole } from '../../store/authStore';
import { createPrefixedClientId } from '../../utils/clientId';
import { CLIENT_BUILD_VERSION } from '../../utils/clientBuildVersion';
import { LiveFeedProvider } from '../livemap/feed/LiveFeedProvider';
import LiveMapConnectionNotice from '../livemap/LiveMapConnectionNotice';
import LiveMapBandNotice from '../livemap/LiveMapBandNotice';
import {
  isLogbookHealthOperationError,
  resolveLogbookViewPolicy,
} from './logbookViewPolicy';
import {
  resolvePersistentWriteFailure,
  shouldOpenLogbookRecovery,
  type PersistentLogbookWriteFailure,
} from './logbookRecoveryPolicy';

const presentationIsActive = (state: string) => ['running', 'waiting', 'pausing'].includes(state);

const logger = createLogger('LogbookViewer');

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
const MODE_FILTER_OPTIONS = ['FT8', 'FT4', 'SSB', 'USB', 'LSB', 'AM', 'FM', 'CW', 'RTTY', 'PSK31', 'JS8', 'MSK144'] as const;

function createIdempotencyKey(prefix: string): string {
  return createPrefixedClientId(prefix);
}

interface LogbookViewerProps {
  operatorId: string;
  logBookId?: string;
  operatorCallsign?: string;
  /** The operator's grid; the globe's station point when nothing else gives one. */
  operatorGrid?: string;
}

interface QSOFilters {
  callsign?: string;
  grid?: string;
  band?: string;
  mode?: string;
  startDate?: string;
  endDate?: string;
  qslStatus?: 'none' | 'confirmed' | 'uploaded';
  dxccStatus?: 'deleted';
  dxccNeedsReview?: true;
  qslFlow?: 'two_way_confirmed' | 'not_two_way_confirmed';
}

type DxccViewMode = 'mixed' | 'band' | 'mode';
type ExportFormat = 'adif' | 'csv';
const EXPORT_FILE_EXTENSIONS: Record<ExportFormat, string> = {
  adif: 'adi',
  csv: 'csv',
};
type ExportRangeMode = 'all' | 'range';
type ExportDateRange = RangeValue<DateValue>;
type ExportDateValue = ExportDateRange['start'];

function normalizeGridFilterValue(value: string): string {
  return value.toUpperCase().replace(/\s+/g, '').slice(0, 8);
}

function resolveEditableComment(qso: Pick<QSORecord, 'comment' | 'notes' | 'messageHistory'>): string {
  return qso.comment ?? qso.notes ?? qso.messageHistory.join(' | ');
}

function createDefaultAddQSOFormData(): Partial<QSORecord> {
  return {
    callsign: '',
    mode: 'FT8',
    frequency: 14.074 * 1e6,
    startTime: Date.now(),
    messageHistory: [],
  };
}

function formatDateValueForUtcExport(value: ExportDateValue): string {
  return [
    String(value.year).padStart(4, '0'),
    String(value.month).padStart(2, '0'),
    String(value.day).padStart(2, '0'),
  ].join('-');
}

/** Plugins name a colour for their sync button; outline buttons take it as text colour. */
const SYNC_PROVIDER_COLOR_CLASS: Record<string, string> = {
  primary: 'text-accent',
  secondary: 'text-accent',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

/**
 * Page numbers for the compact pager: the first and last page, the current page with one
 * neighbour on each side, and an ellipsis for the gaps (seven slots at most).
 */
function getCompactPageItems(page: number, total: number): Array<number | 'ellipsis-left' | 'ellipsis-right'> {
  const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);
  if (total <= 7) return range(1, total);
  const left = Math.max(page - 1, 1);
  const right = Math.min(page + 1, total);
  const showLeftEllipsis = left > 3;
  const showRightEllipsis = right < total - 2;
  if (!showLeftEllipsis) return [...range(1, 5), 'ellipsis-right', total];
  if (!showRightEllipsis) return [1, 'ellipsis-left', ...range(total - 4, total)];
  return [1, 'ellipsis-left', ...range(left, right), 'ellipsis-right', total];
}

/** Menu item id for the "all" entry of a filter menu: it clears the filter. */
const FILTER_ALL_KEY = '__all__';
/** For content that starts below the page's top edge, where nothing covers it any more. */
const BELOW_TOP_EDGE_STYLE = {
  '--page-inset-top': '0px',
  '--window-corner-width': '0px',
  '--window-corner-height': '0px',
} as React.CSSProperties;

/** The chosen filter value of a single-selection filter menu, or undefined to clear it. */
function selectedFilterKey(keys: Selection): string | undefined {
  const key = keys === 'all' ? undefined : Array.from(keys)[0];
  return key === undefined || key === FILTER_ALL_KEY ? undefined : String(key);
}

const LogbookViewer: React.FC<LogbookViewerProps> = ({ operatorId, logBookId, operatorCallsign, operatorGrid }) => {
  const { t } = useTranslation('logbook');
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const refreshLogbookDataRef = useRef<() => Promise<void>>(async () => {});
  const [qsos, setQsos] = useState<QSORecord[]>([]);
  const [logbookView, setLogbookView] = useState<'qsos' | 'review'>('qsos');
  const [statistics, setStatistics] = useState<LogBookStatistics | null>(null);
  const [health, setHealth] = useState<LogbookHealth | null>(null);
  const [backupStatus, setBackupStatus] = useState<LogbookBackupStatus | null>(null);
  const [restorePreflight, setRestorePreflight] = useState<LogbookRestorePreflight | null>(null);
  const [isRecoveryOpen, setIsRecoveryOpen] = useState(false);
  const [isRecoveryActionBusy, setIsRecoveryActionBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [persistentWriteFailure, setPersistentWriteFailure] = useState<PersistentLogbookWriteFailure | null>(null);
  const [isRetryingHealth, setIsRetryingHealth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<QSOFilters>({});
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState<number>(50);
  const [totalRecords, setTotalRecords] = useState(0);
  const [actualTotalRecords, setActualTotalRecords] = useState(0);
  const [hasFilters, setHasFilters] = useState(false);
  const [sortDescriptor, setSortDescriptor] = useState<{
    column: string;
    direction: 'ascending' | 'descending';
  }>({ column: 'startTime', direction: 'descending' });
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [isGridSearchExpanded, setIsGridSearchExpanded] = useState(false);
  const [dxccViewMode, setDxccViewMode] = useState<DxccViewMode>('mixed');
  const [liveMapEnabled, setLiveMapEnabled] = useState(false);
  const liveMapActive = liveMapEnabled && logbookView === 'qsos';

  // 编辑 Modal 状态
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingQSO, setEditingQSO] = useState<QSORecord | null>(null);
  const [editFormData, setEditFormData] = useState<Partial<QSORecord>>({});
  const [isEditSaving, setIsEditSaving] = useState(false);

  // 删除确认 Modal 状态
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deletingQSO, setDeletingQSO] = useState<QSORecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // 补录 Modal 状态
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addFormData, setAddFormData] = useState<Partial<QSORecord>>(createDefaultAddQSOFormData);
  const [isAddSaving, setIsAddSaving] = useState(false);

  // 获取操作员连接的日志本
  // 日志本ID就是呼号，如果没有指定则使用操作员ID作为后备
  const effectiveLogBookId = logBookId || operatorId;
  const recoveryViewState = isRecoveryActionBusy
    ? { capabilities: backupStatus?.capabilities, operation: { state: 'running' } }
    : backupStatus;
  const viewPolicy = resolveLogbookViewPolicy(health, error, recoveryViewState);

  const getRecoveryErrorMessage = (recoveryActionError: unknown): string => (
    recoveryActionError instanceof ApiError
      ? recoveryActionError.userMessage
      : recoveryActionError instanceof Error
        ? recoveryActionError.message
        : t('recovery.actionFailed')
  );

  const loadBackupStatus = async (): Promise<LogbookBackupStatus | null> => {
    try {
      const response = await api.getLogbookBackupStatus(effectiveLogBookId);
      setBackupStatus(response.data);
      setHealth(response.data.mainHealth);
      setPersistentWriteFailure((current) => resolvePersistentWriteFailure(
        current,
        response.data,
        t('recovery.writeFailure.description'),
      ));
      return response.data;
    } catch (backupError) {
      if (backupError instanceof ApiError && backupError.httpStatus === 403) {
        setBackupStatus(null);
        return null;
      }
      logger.warn('Failed to load logbook recovery status', backupError);
      setRecoveryError(getRecoveryErrorMessage(backupError));
      return null;
    }
  };

  const runRecoveryAction = async <T,>(action: () => Promise<T>): Promise<T> => {
    setIsRecoveryActionBusy(true);
    setRecoveryError(null);
    try {
      return await action();
    } catch (recoveryActionError) {
      setRecoveryError(getRecoveryErrorMessage(recoveryActionError));
      throw recoveryActionError;
    } finally {
      setIsRecoveryActionBusy(false);
    }
  };

  const createBackup = async (): Promise<void> => {
    const status = backupStatus ?? await loadBackupStatus();
    if (!status) return;
    const response = await runRecoveryAction(() => api.createLogbookBackup(effectiveLogBookId, {
      idempotencyKey: createIdempotencyKey('backup'),
    }));
    setBackupStatus(response.data);
  };

  const prepareRestore = async (): Promise<void> => {
    const status = backupStatus ?? await loadBackupStatus();
    if (!status) return;
    const response = await runRecoveryAction(() => api.prepareLogbookRestore(effectiveLogBookId, {
      revision: status.revision,
      idempotencyKey: createIdempotencyKey('restore-preview'),
    }));
    setRestorePreflight(response.data);
    await loadBackupStatus();
  };

  const restoreBackup = async (preflightToken: string, expectedRevision: string): Promise<void> => {
    const response = await runRecoveryAction(() => api.restoreLogbook(effectiveLogBookId, {
      preflightToken,
      confirmation: effectiveLogBookId,
      revision: expectedRevision,
      idempotencyKey: createIdempotencyKey('restore'),
    }));
    setBackupStatus(response.data);
    setHealth(response.data.mainHealth);
    setRestorePreflight(null);
    await refreshLogbookDataRef.current();
  };

  const retryUnsavedQso = async (attemptId: string): Promise<void> => {
    await runRecoveryAction(() => api.retryUnsavedQso(effectiveLogBookId, attemptId, {
      idempotencyKey: createIdempotencyKey('unsaved-retry'),
    }));
    await Promise.all([loadBackupStatus(), refreshLogbookDataRef.current()]);
  };

  const discardUnsavedQso = async (attemptId: string): Promise<void> => {
    await runRecoveryAction(() => api.discardUnsavedQso(effectiveLogBookId, attemptId));
    await loadBackupStatus();
  };

  // 日志本专用WebSocket：只接收轻量通知，然后主动刷新
  useEffect(() => {
    // Include both requested identifiers. The server projects canonical
    // logbook-only health changes back onto the associated operatorId.
    // 浏览器 WebSocket 不支持自定义请求头，通过 token 参数传递 JWT
    const wsJwt = getStoredJwt() || undefined;
    const url = getLogbookWebSocketUrl({ operatorId, logBookId: effectiveLogBookId, token: wsJwt });
    const client = new WSClient({
      url,
      heartbeatInterval: 30000,
      clientVersion: CLIENT_BUILD_VERSION,
    });

    // 类型断言：logbookChangeNotice 是日志本专用事件
    const handleLogbookChange = (payload: unknown) => {
      const data = payload as { logBookId?: string; operatorId?: string };
      if (!data) return;
      // 以 operatorId 为主进行匹配；其次尝试 logBookId
      if (data.operatorId === operatorId || (data.logBookId && data.logBookId === effectiveLogBookId)) {
        logger.debug('Received logbook change notification, refreshing data');
        Promise.all([
          refreshLogbookDataRef.current(),
          loadBackupStatus(),
        ]).catch(() => {});
      }
    };

    const handleLogbookWriteFailed = (
      data: Parameters<DigitalRadioEngineEvents['logbookWriteFailed']>[0],
    ) => {
      if (data.logBookId && data.logBookId !== effectiveLogBookId) return;
      setPersistentWriteFailure({
        message: data.error?.message ?? t('recovery.writeFailure.description'),
        occurredAt: data.error?.occurredAt ?? Date.now(),
        unsavedCount: data.unsavedCount,
      });
      setIsRecoveryOpen(true);
      loadBackupStatus().catch(() => {});
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client.onWSEvent('logbookChangeNotice' as any, handleLogbookChange);
    // Newer servers emit the detailed failure; older logbook sockets still
    // cause a status refresh through logbookChangeNotice.
    client.onWSEvent('logbookWriteFailed', handleLogbookWriteFailed);
    client.connect().catch(() => {});

    return () => {
      client.disconnect();
    };
  }, [operatorId, effectiveLogBookId, t]);

  // 加载QSO记录
  const loadQSOs = async () => {
    try {
      setLoading(true);
      setError(null);
      const queryOptions = {
        ...filters,
        limit: itemsPerPage,
        offset: (currentPage - 1) * itemsPerPage,
      };

      const response = await api.getLogBookQSOs(effectiveLogBookId, queryOptions);
      setQsos(response.data);
      // 使用筛选后的总数来计算分页
      setTotalRecords(response.meta?.total || response.data.length);
      // 保存实际总记录数用于显示
      setActualTotalRecords(response.meta?.totalRecords || response.data.length);
      setHasFilters(response.meta?.hasFilters || false);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('error.loadQSOFailed');
      logger.error('Failed to load QSO records:', error);
      setError(isLogbookHealthOperationError(error) ? null : errorMessage);
      setQsos([]); // 清空数据
    } finally {
      setLoading(false);
    }
  };

  // 加载统计信息
  const loadStatistics = async () => {
    try {
      const response = await api.getLogBook(effectiveLogBookId);
      setStatistics(response.data.statistics);
      setHealth(response.data.health);
    } catch (error) {
      logger.error('Failed to load statistics:', error);
      // 统计信息加载失败不影响QSO记录的显示
      setStatistics(null);
    }
  };

  const refreshLogbookData = async () => {
    await loadQSOs();
    await loadStatistics();
  };
  // Keep the socket connection stable while making notifications use the
  // latest filters, page and page size from this render.
  refreshLogbookDataRef.current = refreshLogbookData;

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      await loadBackupStatus();
      if (cancelled) return;
    };
    void refresh();
    return () => { cancelled = true; };
  }, [effectiveLogBookId]);

  useEffect(() => {
    const syncHash = () => {
      if (shouldOpenLogbookRecovery(window.location.hash)) {
        setIsRecoveryOpen(true);
        void loadBackupStatus();
      }
    };
    syncHash();
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, [effectiveLogBookId]);

  useEffect(() => {
    if (!isRecoveryOpen || (!viewPolicy.operationBusy && !isRecoveryActionBusy)) return;
    const timer = window.setInterval(() => {
      void loadBackupStatus();
    }, 1250);
    return () => window.clearInterval(timer);
  }, [isRecoveryOpen, viewPolicy.operationBusy, isRecoveryActionBusy, effectiveLogBookId]);

  const reportMutationError = async (mutationError: unknown, fallbackMessage: string) => {
    if (isLogbookHealthOperationError(mutationError)) {
      await loadStatistics();
    }

    showErrorToast({
      userMessage: mutationError instanceof ApiError
        ? mutationError.userMessage
        : mutationError instanceof Error ? mutationError.message : fallbackMessage,
      suggestions: mutationError instanceof ApiError ? mutationError.suggestions : [],
      severity: mutationError instanceof ApiError ? mutationError.severity : 'error',
      code: mutationError instanceof ApiError ? mutationError.code : 'LOGBOOK_WRITE_FAILED',
    });
  };

  const retryLogbookOpen = async () => {
    try {
      setIsRetryingHealth(true);
      const response = await api.retryOpenLogBook(effectiveLogBookId, {
        idempotencyKey: createIdempotencyKey('recovery-retry'),
      });
      setHealth(response.data.health);
      await refreshLogbookData();
    } catch (retryError) {
      showErrorToast({
        userMessage: retryError instanceof ApiError
          ? retryError.userMessage
          : retryError instanceof Error ? retryError.message : t('health.retryFailed'),
        severity: 'error',
        code: retryError instanceof ApiError ? retryError.code : 'LOGBOOK_UNAVAILABLE',
        suggestions: retryError instanceof ApiError ? retryError.suggestions : [],
      });
    } finally {
      setIsRetryingHealth(false);
    }
  };

  // 初始加载与筛选/分页变化时加载
  useEffect(() => {
    loadQSOs();
  }, [effectiveLogBookId, filters, currentPage, itemsPerPage]);

  // Logbook-wide statistics are independent of the current page and filters.
  // Mutation/change-notice refreshes still reload records and statistics together.
  useEffect(() => {
    loadStatistics();
  }, [effectiveLogBookId]);

  // 加载呼号的同步配置���要
  useEffect(() => {
    if (operatorCallsign) {
      refreshSyncProviders(operatorCallsign).catch(() => {});
    }
  }, [operatorCallsign]);

  // 总页数计算 - 基于筛选后的记录数
  const totalPages = useMemo(() => {
    const pages = Math.ceil(totalRecords / itemsPerPage);
    return pages || 1;
  }, [totalRecords, itemsPerPage]);

  const handleItemsPerPageChange = (nextPageSize: number) => {
    if (!PAGE_SIZE_OPTIONS.includes(nextPageSize as typeof PAGE_SIZE_OPTIONS[number]) || nextPageSize === itemsPerPage) {
      return;
    }

    setItemsPerPage(nextPageSize);
    setCurrentPage(1);
  };

  const dxccBucketItems = useMemo(() => {
    if (!statistics?.dxcc) {
      return [];
    }

    const source = dxccViewMode === 'band' ? statistics.dxcc.byBand : statistics.dxcc.byMode;
    return [...source]
      .sort((left, right) => {
        if (right.worked !== left.worked) {
          return right.worked - left.worked;
        }
        if (right.confirmed !== left.confirmed) {
          return right.confirmed - left.confirmed;
        }
        return left.key.localeCompare(right.key);
      })
      .slice(0, 6);
  }, [dxccViewMode, statistics]);

  // 导出功能（增强错误处理）
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);
  const [pendingExportFormat, setPendingExportFormat] = useState<ExportFormat | null>(null);
  const [exportRangeMode, setExportRangeMode] = useState<ExportRangeMode>('all');
  const [exportDateRange, setExportDateRange] = useState<ExportDateRange | null>(null);
  const [exportIncludeFilters, setExportIncludeFilters] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isImportGuideOpen, setIsImportGuideOpen] = useState(false);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // Plugin-based sync providers (dynamic)
  interface SyncAction {
    id: string;
    label: string;
    description?: string;
    icon?: 'download' | 'upload' | 'sync';
    pageId?: string;
    pageParams?: Record<string, string>;
    operation?: 'upload' | 'download' | 'full_sync';
  }
  interface SyncProviderInfo {
    id: string;
    pluginName: string;
    displayName: string;
    color?: string;
    settingsPageId: string;
    actions?: SyncAction[];
    statusSupported?: boolean;
    pageDialogSizes?: Record<string, 'md' | 'lg' | '3xl'>;
  }
  interface SyncPreflightIssue {
    code: string;
    severity: 'info' | 'warning' | 'error';
    message: string;
    detail?: string;
    qsoId?: string;
    qsoCallsign?: string;
  }
  interface SyncUploadPreflightResult {
    ready: boolean;
    pendingCount: number;
    uploadableCount: number;
    blockedCount: number;
    issues?: SyncPreflightIssue[];
    canSkipBlocked?: boolean;
    guidance?: string[];
  }
  interface SyncFailure {
    code: string;
    message: string;
    source?: 'provider' | 'host' | 'remote' | 'network' | 'logbook';
    operation?: 'upload' | 'download' | 'full_sync' | 'preflight' | 'test_connection';
    providerId?: string;
    qsoId?: string;
    qsoCallsign?: string;
    httpStatus?: number;
    retryable?: boolean;
    detail?: string;
  }
  interface SyncFailureResponse {
    failures?: SyncFailure[];
  }
  const [syncProviders, setSyncProviders] = useState<SyncProviderInfo[]>([]);
  const [syncConfigured, setSyncConfigured] = useState<Record<string, boolean>>({});
  const [syncingProviders, setSyncingProviders] = useState<Record<string, boolean>>({});
  const [syncMessages, setSyncMessages] = useState<Record<string, { type: 'success' | 'error'; text: string }>>({});
  const syncStatus = useSyncProviderStatuses(operatorCallsign || '');
  const syncPresentation = useMemo(() => createSyncPresentation(operatorCallsign || ''), [operatorCallsign]);
  const [, refreshPresentation] = useState(0);
  useEffect(() => {
    if (syncStatus.unavailable) { syncPresentation.connectionLost(); return; }
    if (!syncStatus.updatedAt) return;
    for (const notice of syncPresentation.observe(syncStatus.providers)) {
      const provider = syncProviders.find(item => item.id === notice.providerId);
      addToast({ title: `${provider?.displayName ?? notice.providerId} · ${t(`sync.providerStatus.${notice.status.state}`)}`,
        color: notice.status.state === 'completed' ? 'success' : 'warning', timeout: 5000 });
    }
  }, [syncStatus.providers, syncStatus.unavailable, syncStatus.updatedAt, syncPresentation, syncProviders, t]);

  // 同步配置
  const [isSyncConfigOpen, setIsSyncConfigOpen] = useState(false);
  const [syncConfigInitialTab, setSyncConfigInitialTab] = useState<string>('wavelog');

  // Sync action iframe modal (for actions with pageId)
  const [actionModal, setActionModal] = useState<{
    pluginName: string;
    pageId: string;
    title: string;
    params: Record<string, string>;
    size: 'md' | 'lg' | '3xl';
  } | null>(null);
  const openSyncPage = (provider: SyncProviderInfo, pageId: string, title: string, pageParams: Record<string, string> = {}) => {
    const launchId = createPrefixedClientId('sync');
    if (pageParams.intent === 'start' || pageParams.intent === 'resume') syncPresentation.launched(provider.id, launchId);
    setActionModal({ pluginName: provider.pluginName, pageId, title, size: provider.pageDialogSizes?.[pageId] ?? 'lg',
      params: { ...pageParams, launchId, callsign: operatorCallsign || '' } });
  };
  useEffect(() => { syncStatus.refresh(); }, [actionModal, isSyncConfigOpen, syncStatus.refresh]);
  // Callback ref: the dialog body mounts in a portal when the modal opens.
  const [actionBodyNode, setActionBodyNode] = useState<HTMLDivElement | null>(null);
  const closeSyncPage = React.useCallback(() => {
    setActionModal(null);
    void refreshLogbookDataRef.current();
  }, []);
  useEffect(() => {
    const body = actionBodyNode;
    if (!body || !actionModal) return;
    body.addEventListener('plugin-request-close', closeSyncPage);
    return () => body.removeEventListener('plugin-request-close', closeSyncPage);
  }, [actionBodyNode, actionModal, closeSyncPage]);


  const refreshSyncProviders = async (callsign: string) => {
    try {
      const [providers, configuredRes] = await Promise.all([
        fetch('/api/plugins/sync-providers', { headers: getAuthHeaders() }).then(r => r.json()) as Promise<SyncProviderInfo[]>,
        fetch(`/api/plugins/sync-providers/configured?callsign=${encodeURIComponent(callsign)}`, {
          headers: getAuthHeaders(),
        }).then(r => r.json()) as Promise<{ providers: Record<string, boolean> }>,
      ]);
      setSyncProviders(providers);
      setSyncConfigured(configuredRes.providers ?? {});
    } catch (err) {
      logger.warn('Failed to load sync providers', err);
    }
  };

  const openSyncConfig = (tab: string = 'wavelog') => {
    setSyncConfigInitialTab(tab);
    setIsSyncConfigOpen(true);
  };

  const handleExport = React.useCallback((format: ExportFormat) => {
    if (isExporting) return;

    setPendingExportFormat(format);
    setExportRangeMode('all');
    setExportDateRange(null);
    setExportIncludeFilters(false);
    setExportError(null);
    setIsExportDialogOpen(true);
  }, [isExporting]);

  const handleExportDialogClose = () => {
    if (isExporting) {
      return;
    }
    setIsExportDialogOpen(false);
  };

  const handleExportConfirm = async () => {
    if (isExporting || !pendingExportFormat) return;

    if (exportRangeMode === 'range' && (!exportDateRange?.start || !exportDateRange.end)) {
      setExportError(t('export.dateRangeRequired'));
      return;
    }

    try {
      setIsExporting(true);
      setExportError(null);

      const exportOptions: LogBookExportOptions = {
        format: pendingExportFormat,
        ...(exportIncludeFilters && hasActiveExportFilters ? filters : {}),
      };

      if (exportRangeMode === 'range' && exportDateRange?.start && exportDateRange.end) {
        exportOptions.startDate = formatDateValueForUtcExport(exportDateRange.start);
        exportOptions.endDate = formatDateValueForUtcExport(exportDateRange.end);
      }

      const exportData = await api.exportLogBook(effectiveLogBookId, {
        ...exportOptions,
      });

      const blob = new Blob([exportData], {
        type: pendingExportFormat === 'adif' ? 'text/plain' : 'text/csv'
      });
      const fileName = `logbook_${operatorId}_${new Date().toISOString().split('T')[0]}.${EXPORT_FILE_EXTENSIONS[pendingExportFormat]}`;
      const fileFilters = pendingExportFormat === 'adif'
        ? [{ name: 'ADIF', extensions: ['adi', 'adif'] }]
        : [{ name: 'CSV', extensions: ['csv'] }];
      const result = await saveBlobFile({
        blob,
        fileName,
        title: t('export.modalTitle', { format: pendingExportFormatLabel }),
        filters: fileFilters,
      });

      if (!result.canceled) {
        logger.debug(`Successfully exported ${pendingExportFormat.toUpperCase()} format log`);
        setIsExportDialogOpen(false);
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : t('error.exportFailed');
      logger.error('Export failed:', error);
      setExportError(errorMessage);
    } finally {
      setIsExporting(false);
    }
  };

  const buildImportSuccessMessage = (result: LogBookImportResult) => {
    const formatLabel = result.detectedFormat === 'csv'
      ? t('import.csv')
      : t('import.adif');

    return t('import.summary', {
      format: formatLabel,
      totalRead: result.totalRead,
      imported: result.imported,
      merged: result.merged,
      skipped: result.skipped,
    });
  };

  const triggerImportPicker = () => {
    if (isImporting || !viewPolicy.writable) {
      return;
    }
    setIsImportGuideOpen(true);
  };

  const handleImportGuideConfirm = () => {
    setIsImportGuideOpen(false);
    importFileInputRef.current?.click();
  };

  const handleImportFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file || isImporting || !viewPolicy.writable) {
      return;
    }

    try {
      setIsImporting(true);
      setImportError(null);
      setImportSuccess(null);

      const result = await api.importLogBookFile(effectiveLogBookId, file);
      const successMessage = buildImportSuccessMessage(result.data);
      setImportSuccess(successMessage);

      await refreshLogbookData();

      logger.info('Logbook import completed', {
        logBookId: effectiveLogBookId,
        detectedFormat: result.data.detectedFormat,
        imported: result.data.imported,
        merged: result.data.merged,
        skipped: result.data.skipped,
      });
    } catch (error) {
      logger.error('Logbook import failed:', error);
      if (error instanceof ApiError) {
        setImportError(error.userMessage);
        showErrorToast({
          userMessage: error.userMessage,
          suggestions: error.suggestions,
          severity: error.severity,
          code: error.code,
        });
      } else {
        setImportError(error instanceof Error ? error.message : t('import.errorFallback'));
      }
    } finally {
      setIsImporting(false);
    }
  };

  // Plugin-based sync provider handler (generic for all providers)
  const handleProviderSync = async (providerId: string, operation: 'download' | 'upload' | 'full_sync') => {
    if (syncingProviders[providerId] || !viewPolicy.writable) return;
    const provider = syncProviders.find(p => p.id === providerId);
    const name = provider?.displayName ?? providerId;

    setSyncingProviders(prev => ({ ...prev, [providerId]: true }));
    setSyncMessages(prev => { const next = { ...prev }; delete next[providerId]; return next; });

    // Format upload result: "uploaded 3, skipped 1, failed 0"
    const fmtUpload = (res: Record<string, unknown>): string => {
      const parts: string[] = [];
      if (res.submitted) parts.push(t('sync.provider.resultSubmitted', { count: res.submitted }));
      if (res.verified) parts.push(t('sync.provider.resultVerified', { count: res.verified }));
      if (res.uploaded) parts.push(t('sync.provider.resultUploaded', { count: res.uploaded }));
      if (res.skipped) parts.push(t('sync.provider.resultSkipped', { count: res.skipped }));
      if (res.failed) parts.push(t('sync.provider.resultFailed', { count: res.failed }));
      if (parts.length === 0) parts.push(t('sync.provider.resultUploaded', { count: 0 }));
      return parts.join(t('sync.provider.resultSeparator'));
    };

    // Format download result: "downloaded 5, matched 3, updated 2"
    const fmtDownload = (res: Record<string, unknown>): string => {
      const parts: string[] = [];
      if (res.downloaded) parts.push(t('sync.provider.resultDownloaded', { count: res.downloaded }));
      if (res.matched) parts.push(t('sync.provider.resultMatched', { count: res.matched }));
      if (res.updated) parts.push(t('sync.provider.resultUpdated', { count: res.updated }));
      if (res.imported) parts.push(t('sync.provider.resultImported', { count: res.imported }));
      if (res.windowCount) parts.push(t('sync.provider.resultWindows', { count: res.windowCount }));
      if (parts.length === 0) parts.push(t('sync.provider.resultDownloaded', { count: 0 }));
      return parts.join(t('sync.provider.resultSeparator'));
    };

    const fmtFailures = (failures?: SyncFailure[], stage?: string): string => {
      if (!failures || failures.length === 0) return '';
      const lines = failures.map((failure) => {
        const parts: string[] = [];
        if (stage) parts.push(`${stage}:`);
        if (failure.qsoCallsign) parts.push(`${failure.qsoCallsign}:`);
        parts.push(failure.message || failure.code);
        if (failure.httpStatus) parts.push(`(HTTP ${failure.httpStatus})`);
        if (failure.retryable) parts.push(`[${t('sync.provider.retryable')}]`);
        if (failure.detail && failure.detail !== failure.message) parts.push(`— ${failure.detail}`);
        return parts.join(' ');
      });
      return '\n' + lines.join('\n');
    };

    const getFailures = (res: Record<string, unknown> | null | undefined): SyncFailure[] => {
      return Array.isArray(res?.failures) ? res.failures as SyncFailure[] : [];
    };

    const hasFailure = (res: Record<string, unknown>): boolean => {
      return ((res.failed as number | undefined) ?? 0) > 0 || getFailures(res).length > 0;
    };

    const fmtPreflight = (result: SyncUploadPreflightResult): string => {
      const lines = [
        t('sync.provider.preflightSummary', {
          pending: result.pendingCount,
          uploadable: result.uploadableCount,
          blocked: result.blockedCount,
        }),
      ];
      if (result.issues?.length) {
        lines.push(...result.issues.map((issue) => {
          const details = [
            issue.qsoCallsign ? `QSO=${issue.qsoCallsign}` : '',
            issue.qsoId ? `id=${issue.qsoId}` : '',
            issue.detail && issue.detail !== issue.message ? issue.detail : '',
          ].filter(Boolean);
          return details.length > 0 ? `${issue.message} (${details.join('; ')})` : issue.message;
        }));
      }
      return lines.join('\n');
    };

    try {
      const callsign = operatorCallsign || '';
      const base = `/api/plugins/sync-providers/${encodeURIComponent(providerId)}`;

      const doPost = async <T,>(endpoint: string, body: unknown): Promise<T> => {
        const response = await fetch(`${base}/${endpoint}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getAuthHeaders(),
          },
          body: JSON.stringify(body),
        });
        const json = await response.json().catch(() => null) as (T & SyncFailureResponse) | null;
        if (!response.ok) {
          const message = fmtFailures(json?.failures)
            || `${t('sync.provider.syncError', { name })} (HTTP ${response.status})`;
          throw new Error(message.trim());
        }
        return json as T;
      };

      if (operation !== 'download') {
        const preflight = await doPost<SyncUploadPreflightResult | null>('upload-preflight', { callsign });
        if (preflight && !preflight.ready) {
          setSyncMessages(prev => ({
            ...prev,
            [providerId]: { type: 'error', text: fmtPreflight(preflight) },
          }));
          return;
        }
      }

      if (operation === 'full_sync') {
        const dlRes = await doPost<Record<string, unknown>>('download', { callsign });
        const ulRes = await doPost<Record<string, unknown>>('upload', { callsign });
        const resultHasFailure = hasFailure(dlRes) || hasFailure(ulRes);
        const summary = `↓ ${fmtDownload(dlRes)}  ↑ ${fmtUpload(ulRes)}`
          + fmtFailures(getFailures(dlRes), t('sync.provider.download'))
          + fmtFailures(getFailures(ulRes), t('sync.provider.upload'));
        setSyncMessages(prev => ({
          ...prev,
          [providerId]: { type: resultHasFailure ? 'error' : 'success', text: summary },
        }));
        await refreshLogbookData();
      } else if (operation === 'download') {
        const res = await doPost<Record<string, unknown>>('download', { callsign });
        const text = fmtDownload(res) + fmtFailures(getFailures(res));
        setSyncMessages(prev => ({ ...prev, [providerId]: { type: hasFailure(res) ? 'error' : 'success', text } }));
        await refreshLogbookData();
      } else {
        const res = await doPost<Record<string, unknown>>('upload', { callsign });
        const text = fmtUpload(res) + fmtFailures(getFailures(res));
        setSyncMessages(prev => ({ ...prev, [providerId]: { type: hasFailure(res) ? 'error' : 'success', text } }));
        await refreshLogbookData();
      }
    } catch (error) {
      logger.error(`Sync failed: provider=${providerId}`, error);
      const msg = error instanceof Error ? error.message : t('sync.provider.syncError', { name });
      setSyncMessages(prev => ({ ...prev, [providerId]: { type: 'error', text: msg } }));
    } finally {
      setSyncingProviders(prev => ({ ...prev, [providerId]: false }));
      setTimeout(() => {
        setSyncMessages(prev => {
          if (prev[providerId]?.type === 'success') {
            const next = { ...prev }; delete next[providerId]; return next;
          }
          return prev;
        });
      }, 8000);
    }
  };


  // 打开日志文件目录（仅Electron）
  const handleOpenDataDir = async () => {
    try {
      const result = await api.getLogbookDataPath();
      if (window.electronAPI?.shell?.openPath) {
        await window.electronAPI.shell.openPath(result.path);
      }
    } catch (error) {
      logger.error('Failed to open log directory:', error);
    }
  };

  // 自动清除成功/错误消息
  useEffect(() => {
    if (importSuccess) {
      const timer = setTimeout(() => setImportSuccess(null), 7000);
      return () => clearTimeout(timer);
    }
  }, [importSuccess]);

  useEffect(() => {
    if (importError) {
      const timer = setTimeout(() => setImportError(null), 10000);
      return () => clearTimeout(timer);
    }
  }, [importError]);

  // 筛选控制
  const handleFilterChange = <K extends keyof QSOFilters>(key: K, value: QSOFilters[K]) => {
    setFilters((prev) => {
      const next = { ...prev };
      if (!value) {
        delete next[key];
      } else {
        next[key] = value;
      }
      return next;
    });
    setCurrentPage(1); // 重置到第一页
  };

  const clearFilters = () => {
    setFilters({});
    setCurrentPage(1);
  };

  const applyDxccPresetFilters = React.useCallback((nextFilters?: QSOFilters) => {
    setFilters(nextFilters ?? {});
    setCurrentPage(1);
  }, []);

  const isAllFiltersCleared = Object.keys(filters).length === 0;
  const isWorkedFilterActive = isAllFiltersCleared;
  const isConfirmedFilterActive = filters.qslFlow === 'two_way_confirmed';
  const isDeletedFilterActive = filters.dxccStatus === 'deleted';
  const isReviewFilterActive = filters.dxccNeedsReview === true;
  const isDxccBandBucketActive = (key: string) => filters.band === key;
  const isDxccModeBucketActive = (key: string) => filters.mode === key;

  // 打开编辑 Modal
  const handleEditClick = (qso: QSORecord) => {
    if (!viewPolicy.writable) return;

    setEditingQSO(qso);
    setEditFormData({
      callsign: qso.callsign,
      grid: qso.grid,
      myGrid: qso.myGrid,
      myCallsign: qso.myCallsign,
      frequency: qso.frequency,
      mode: getDisplayMode(qso),
      startTime: qso.startTime,
      endTime: qso.endTime,
      reportSent: qso.reportSent,
      reportReceived: qso.reportReceived,
      messageHistory: qso.messageHistory,
      comment: resolveEditableComment(qso),
      notes: qso.notes,
      lotwQslSent: qso.lotwQslSent,
      lotwQslReceived: qso.lotwQslReceived,
      qrzQslSent: qso.qrzQslSent,
      qrzQslReceived: qso.qrzQslReceived,
    });
    setIsEditModalOpen(true);
  };

  // 保存编辑
  const handleEditSave = async () => {
    if (!editingQSO || !viewPolicy.writable) return;

    try {
      setIsEditSaving(true);
      await api.updateQSO(effectiveLogBookId, editingQSO.id, editFormData);

      // 重新加载数据
      await refreshLogbookData();

      // 关闭 Modal
      setIsEditModalOpen(false);
      setEditingQSO(null);
      setEditFormData({});

      logger.debug('QSO record updated successfully');
    } catch (error) {
      logger.error('Failed to update QSO record:', error);
      await reportMutationError(error, t('error.updateQSOFailed'));
    } finally {
      setIsEditSaving(false);
    }
  };

  // 打开删除确认 Modal
  const handleDeleteClick = (qso: QSORecord) => {
    if (!viewPolicy.writable) return;

    setDeletingQSO(qso);
    setIsDeleteModalOpen(true);
  };

  // 确认删除
  const handleDeleteConfirm = async () => {
    if (!deletingQSO || !viewPolicy.writable) return;

    try {
      setIsDeleting(true);
      await api.deleteQSO(effectiveLogBookId, deletingQSO.id);

      // 重新加载数据
      await refreshLogbookData();

      // 关闭 Modal
      setIsDeleteModalOpen(false);
      setDeletingQSO(null);

      logger.debug('QSO record deleted successfully');
    } catch (error) {
      logger.error('Failed to delete QSO record:', error);
      await reportMutationError(error, t('error.deleteQSOFailed'));
    } finally {
      setIsDeleting(false);
    }
  };

  // 补录：保存新 QSO 记录
  const handleAddSave = async () => {
    if (!viewPolicy.writable) return;

    const { callsign, frequency, mode: qsoMode, startTime } = addFormData;
    if (!callsign?.trim() || !frequency || !qsoMode || !startTime) return;

    const payload: CreateQSORequest = {
      callsign: callsign.trim(),
      frequency,
      mode: qsoMode,
      startTime,
      grid: addFormData.grid,
      reportSent: addFormData.reportSent,
      reportReceived: addFormData.reportReceived,
      messageHistory: addFormData.messageHistory ?? [],
      comment: addFormData.comment,
      notes: addFormData.notes,
    };

    try {
      setIsAddSaving(true);
      await api.createQSO(effectiveLogBookId, payload);
      await refreshLogbookData();
      setIsAddModalOpen(false);
      setAddFormData(createDefaultAddQSOFormData());
      logger.debug('QSO record created manually');
    } catch (error) {
      logger.error('Failed to create QSO record:', error);
      await reportMutationError(error, t('error.createQSOFailed'));
    } finally {
      setIsAddSaving(false);
    }
  };

  // 格式化日期显示
  const formatDateTime = (timestamp: number, compact = false) => {
    if (compact) {
      // 移动端紧凑格式
      return new Date(timestamp).toLocaleString(undefined, {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC'
      });
    }
    // 桌面端完整格式
    return new Date(timestamp).toLocaleString(undefined, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC'
    }) + ' UTC';
  };

  // 格式化频率显示
  const formatFrequency = (frequencyHz: number) => {
    if (frequencyHz >= 1_000_000_000) {
      // 大于等于1GHz - 保留6位小数，去除尾随零
      const ghz = frequencyHz / 1_000_000_000;
      return `${parseFloat(ghz.toFixed(6))} GHz`;
    } else if (frequencyHz >= 1_000_000) {
      // 大于等于1MHz - 保留6位小数，去除尾随零
      const mhz = frequencyHz / 1_000_000;
      return `${parseFloat(mhz.toFixed(6))} MHz`;
    } else if (frequencyHz >= 1_000) {
      // 大于等于1KHz - 保留3位小数，去除尾随零
      const khz = frequencyHz / 1_000;
      return `${parseFloat(khz.toFixed(3))} KHz`;
    } else {
      // 小于1KHz，显示Hz
      return `${frequencyHz} Hz`;
    }
  };

  // 表格列定义（响应式）
  const columns = useMemo(() => [
    { key: 'startTime', label: t('column.timeUtc'), sortable: true, hideOnMobile: false },
    { key: 'callsign', label: t('column.callsign'), sortable: true, hideOnMobile: false },
    { key: 'grid', label: t('column.grid'), sortable: true, hideOnMobile: true },
    { key: 'myGrid', label: t('column.myGrid'), sortable: true, hideOnMobile: true },
    { key: 'frequency', label: t('column.frequency'), sortable: true, hideOnMobile: false },
    { key: 'mode', label: t('column.mode'), sortable: true, hideOnMobile: true },
    { key: 'reportSent', label: t('column.reportSent'), sortable: false, hideOnMobile: true },
    { key: 'reportReceived', label: t('column.reportReceived'), sortable: false, hideOnMobile: true },
    { key: 'qslStatus', label: t('column.qslStatus'), sortable: false, hideOnMobile: true },
    { key: 'actions', label: t('column.actions'), sortable: false, hideOnMobile: false },
  ], [t]);

  // 渲染单元格内容
  const renderCell = (qso: QSORecord, columnKey: React.Key) => {
    const cellValue = qso[columnKey as keyof QSORecord];

    switch (columnKey) {
      case "startTime":
        return (
          <div className="flex flex-col">
            <span className="hidden md:inline">{formatDateTime(qso.startTime)}</span>
            <span className="md:hidden text-xs">{formatDateTime(qso.startTime, true)}</span>
          </div>
        );
      case "callsign":
        return (
          <div className="flex flex-col gap-1">
            <div className="font-semibold flex items-center gap-1 md:gap-2">
              <span className="text-sm md:text-base">{qso.callsign}</span>
              <QrzCallsignLink
                callsign={qso.callsign}
                size="sm"
                ariaLabel={t('qso.callsignInfo', { callsign: qso.callsign })}
              />
              {qso.dxccNeedsReview && (
                <Chip size="sm" variant="soft" color="danger" className="h-4">
                  <Chip.Label>{t('editQso.reviewBadge')}</Chip.Label>
                </Chip>
              )}
            </div>
            {(qso.dxccEntity || qso.dxccId) && (
              <div className="flex flex-wrap items-center gap-1 text-xs text-muted">
                {qso.dxccEntity && <span>{qso.dxccEntity}</span>}
                {qso.dxccId && <span>· DXCC {qso.dxccId}</span>}
                {qso.dxccStatus === 'deleted' && (
                  <Chip size="sm" variant="soft" color="warning" className="h-4">
                    <Chip.Label>{t('editQso.statusValue.deleted')}</Chip.Label>
                  </Chip>
                )}
              </div>
            )}
          </div>
        );
      case "grid":
        return qso.grid ? (
          <Chip size="sm" variant="soft" color="accent">
            <Chip.Label>{qso.grid}</Chip.Label>
          </Chip>
        ) : '-';
      case "myGrid":
        return qso.myGrid ? (
          <Chip size="sm" variant="soft" color="default">
            <Chip.Label>{qso.myGrid}</Chip.Label>
          </Chip>
        ) : '-';
      case "frequency":
        return qso.frequency ? (
          <span className="text-xs md:text-sm whitespace-nowrap">
            {formatFrequency(qso.frequency)}
          </span>
        ) : '-';
      case "mode":
        return (
          <Chip size="sm" variant="soft" color="default">
            <Chip.Label>{getDisplayMode(qso)}</Chip.Label>
          </Chip>
        );
      case "reportSent":
        return qso.reportSent != null && qso.reportSent !== '' ? qso.reportSent : '-';
      case "reportReceived":
        return qso.reportReceived != null && qso.reportReceived !== '' ? qso.reportReceived : '-';
      case "qslStatus": {
        const isLotwConfirmed = qso.lotwQslReceived === 'Y' || qso.lotwQslReceived === 'V';
        const isQrzConfirmed = qso.qrzQslReceived === 'Y';
        const isLotwSent = qso.lotwQslSent === 'Y';
        const isQrzSent = qso.qrzQslSent === 'Y';
        const isConfirmed = isLotwConfirmed || isQrzConfirmed;
        const isUploaded = isLotwSent || isQrzSent;

        if (!isConfirmed && !isUploaded) {
          return <span className="text-muted/50">-</span>;
        }

        // Build tooltip details
        const details: string[] = [];
        if (isLotwConfirmed) {
          details.push(qso.lotwQslReceivedDate
            ? t('qso.lotwConfirmedDate', { date: new Date(qso.lotwQslReceivedDate).toLocaleDateString(undefined, { timeZone: 'UTC' }) })
            : t('qso.lotwConfirmed'));
        } else if (isLotwSent) {
          details.push(qso.lotwQslSentDate
            ? t('qso.lotwUploadedDate', { date: new Date(qso.lotwQslSentDate).toLocaleDateString(undefined, { timeZone: 'UTC' }) })
            : t('qso.lotwUploaded'));
        }
        if (isQrzConfirmed) {
          details.push(qso.qrzQslReceivedDate
            ? t('qso.qrzConfirmedDate', { date: new Date(qso.qrzQslReceivedDate).toLocaleDateString(undefined, { timeZone: 'UTC' }) })
            : t('qso.qrzConfirmed'));
        } else if (isQrzSent) {
          details.push(qso.qrzQslSentDate
            ? t('qso.qrzUploadedDate', { date: new Date(qso.qrzQslSentDate).toLocaleDateString(undefined, { timeZone: 'UTC' }) })
            : t('qso.qrzUploaded'));
        }

        return (
          <Tooltip>
            {/* Plain inline trigger: the chip is not a button. */}
            <Tooltip.Trigger<'span'> render={(props) => <span {...props} role={undefined} />}>
              <Chip
                size="sm"
                variant="soft"
                color={isConfirmed ? 'success' : 'accent'}
              >
                <Chip.Label>{isConfirmed ? t('qslStatus.confirmed') : t('qslStatus.uploaded')}</Chip.Label>
              </Chip>
            </Tooltip.Trigger>
            <Tooltip.Content>{details.join(', ')}</Tooltip.Content>
          </Tooltip>
        );
      }
      case "actions":
        return (
          <div className="flex items-center gap-1 md:gap-2">
            <Tooltip>
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                aria-label={t('action.edit')}
                isDisabled={!viewPolicy.writable}
                onPress={() => handleEditClick(qso)}
                className="h-8 w-8 min-w-8"
              >
                <FontAwesomeIcon icon={faEdit} className="text-accent text-sm" />
              </Button>
              <Tooltip.Content>{t('action.edit')}</Tooltip.Content>
            </Tooltip>
            <Tooltip>
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                aria-label={t('action.delete')}
                isDisabled={!viewPolicy.writable}
                onPress={() => handleDeleteClick(qso)}
                className="h-8 w-8 min-w-8 text-danger"
              >
                <FontAwesomeIcon icon={faTrash} className="text-sm" />
              </Button>
              <Tooltip.Content>{t('action.delete')}</Tooltip.Content>
            </Tooltip>
          </div>
        );
      default:
        // Remaining columns (band) are plain text; never render structured fields.
        return typeof cellValue === 'string' || typeof cellValue === 'number' ? cellValue : null;
    }
  };

  const titleSection = React.useMemo(() => (
    <div className="flex items-center gap-3">
      <h1 className="text-xl md:text-2xl font-bold text-foreground">
        {t('title')}
      </h1>
      {operatorCallsign && (
        <div className="flex items-center gap-2">
          <span className="text-muted hidden md:inline">-</span>
          <div className="bg-accent-soft dark:bg-accent-soft/20 text-accent-soft-foreground dark:text-accent px-2 md:px-3 py-1 md:py-1.5 rounded-full text-xs md:text-sm font-mono font-medium">
            {operatorCallsign}
          </div>
        </div>
      )}
    </div>
  ), [operatorCallsign, t]);

  const desktopGlobeTitleOverlay = React.useMemo(() => (
    <div className="max-w-sm text-white">
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-2xl font-semibold tracking-tight text-white">
            {t('title')}
          </p>
          {operatorCallsign && (
            <span className="font-mono text-sm text-sky-100/90">
              {operatorCallsign}
            </span>
          )}
        </div>
        <p className="text-sm text-slate-200/82">
          {hasFilters
            ? t('stats.filtered', { filtered: totalRecords, total: actualTotalRecords })
            : t('stats.total', { total: actualTotalRecords })}
        </p>
        {statistics && (
          <p className="text-sm text-slate-300/74">
            {t('stats.uniqueCallsigns', { count: statistics.uniqueCallsigns })}
          </p>
        )}
      </div>
    </div>
  ), [actualTotalRecords, hasFilters, operatorCallsign, statistics, t, totalRecords]);

  const desktopDxccOverlay = React.useMemo(() => {
    if (!statistics?.dxcc) {
      return null;
    }

    const viewOptions: Array<{ key: DxccViewMode; label: string }> = [
      { key: 'mixed', label: t('stats.dxccViewMixed') },
      { key: 'band', label: t('stats.dxccViewBand') },
      { key: 'mode', label: t('stats.dxccViewMode') },
    ];

    const currentWorked = statistics.dxcc.worked.current;
    const totalWorked = statistics.dxcc.worked.total;
    const deletedWorked = statistics.dxcc.worked.deleted;
    const currentConfirmed = statistics.dxcc.confirmed.current;
    const totalConfirmed = statistics.dxcc.confirmed.total;
    const deletedConfirmed = statistics.dxcc.confirmed.deleted;
    const getMetricCardClassName = (active: boolean) => `w-full rounded-2xl border px-3 py-3 text-left transition-colors ${
      active
        ? 'border-[rgba(148,163,184,0.12)] bg-[rgba(96,165,250,0.18)] text-sky-100'
        : 'border-[rgba(148,163,184,0.08)] bg-[rgba(15,23,42,0.18)] hover:border-[rgba(148,163,184,0.14)] hover:bg-[rgba(15,23,42,0.24)]'
    }`;
    const getBucketClassName = (active: boolean) => `flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors ${
      active
        ? 'border-[rgba(148,163,184,0.12)] bg-[rgba(96,165,250,0.18)] text-sky-100'
        : 'border-[rgba(148,163,184,0.06)] bg-[rgba(255,255,255,0.02)] hover:border-[rgba(148,163,184,0.12)] hover:bg-[rgba(255,255,255,0.04)]'
    }`;

    return (
      <div className="pointer-events-auto flex h-auto max-h-full w-full max-w-[280px] min-w-[280px] self-end flex-col overflow-hidden rounded-3xl border border-[rgba(148,163,184,0.12)] bg-[rgba(15,23,42,0.28)] px-4 py-4 text-white backdrop-blur-md">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs uppercase tracking-[0.22em] text-slate-300/70">{t('stats.dxccOverview')}</p>
          <div className="inline-flex rounded-full border border-[rgba(148,163,184,0.12)] bg-[rgba(15,23,42,0.2)] p-1">
            {viewOptions.map((option) => {
              const active = dxccViewMode === option.key;
              return (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => setDxccViewMode(option.key)}
                  className={`rounded-full px-3 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-[rgba(96,165,250,0.18)] text-sky-100'
                      : 'text-slate-300/72 hover:text-white'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto pr-1">
          <div className="space-y-3">
            {dxccViewMode === 'mixed' ? (
              <>
                <button
                  type="button"
                  onClick={() => applyDxccPresetFilters(undefined)}
                  className={getMetricCardClassName(isWorkedFilterActive)}
                >
                  <p className="text-[11px] uppercase tracking-[0.18em] text-slate-300/70">{t('stats.dxccWorked')}</p>
                  <div className="mt-2 flex items-baseline gap-2">
                    <p className="text-3xl font-semibold text-sky-200">{currentWorked}</p>
                    {deletedWorked > 0 && (
                      <Tooltip delay={150}>
                        <Tooltip.Trigger<'p'>
                          render={(props) => <p {...props} role={undefined} />}
                          className="cursor-help text-[11px] text-[rgba(203,213,225,0.45)]"
                        >
                          {t('stats.dxccTotalOnly', { total: totalWorked })}
                        </Tooltip.Trigger>
                        <Tooltip.Content placement="top">{t('stats.dxccDeletedHelp', { count: deletedWorked })}</Tooltip.Content>
                      </Tooltip>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => applyDxccPresetFilters({ qslFlow: 'two_way_confirmed' })}
                  className={getMetricCardClassName(isConfirmedFilterActive)}
                >
                  <p className="text-[11px] uppercase tracking-[0.18em] text-slate-300/70">{t('stats.dxccConfirmed')}</p>
                  <div className="mt-2 flex items-baseline gap-2">
                    <p className="text-3xl font-semibold text-emerald-200">{currentConfirmed}</p>
                    {deletedConfirmed > 0 && (
                      <Tooltip delay={150}>
                        <Tooltip.Trigger<'p'>
                          render={(props) => <p {...props} role={undefined} />}
                          className="cursor-help text-[11px] text-[rgba(203,213,225,0.45)]"
                        >
                          {t('stats.dxccTotalOnly', { total: totalConfirmed })}
                        </Tooltip.Trigger>
                        <Tooltip.Content placement="top">{t('stats.dxccDeletedHelp', { count: deletedConfirmed })}</Tooltip.Content>
                      </Tooltip>
                    )}
                  </div>
                </button>
              </>
            ) : (
              <div className="rounded-2xl border border-[rgba(148,163,184,0.08)] bg-[rgba(15,23,42,0.18)] px-3 py-3">
                <div className="mb-2 flex items-center justify-between text-[11px] uppercase tracking-[0.18em] text-slate-300/62">
                  <span>{dxccViewMode === 'band' ? t('stats.dxccByBand') : t('stats.dxccByMode')}</span>
                  <span>{t('stats.dxccTopBuckets')}</span>
                </div>
                <div className="space-y-2">
                  {dxccBucketItems.length > 0 ? (
                    dxccBucketItems.map((bucket) => (
                      <button
                        key={bucket.key}
                        type="button"
                        onClick={() => applyDxccPresetFilters(dxccViewMode === 'band' ? { band: bucket.key } : { mode: bucket.key })}
                        className={getBucketClassName(dxccViewMode === 'band' ? isDxccBandBucketActive(bucket.key) : isDxccModeBucketActive(bucket.key))}
                      >
                        <span className="min-w-0 truncate text-sm font-medium text-slate-100">{bucket.key}</span>
                        <span className="shrink-0 text-[11px] text-slate-300/78">
                          {t('stats.dxccBucketCompact', { worked: bucket.worked, confirmed: bucket.confirmed })}
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="rounded-xl border border-[rgba(148,163,184,0.06)] bg-[rgba(255,255,255,0.02)] px-3 py-3 text-sm text-slate-300/72">
                      {t('stats.dxccNoBucketData')}
                    </div>
                  )}
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => applyDxccPresetFilters({ dxccStatus: 'deleted' })}
                className={getMetricCardClassName(isDeletedFilterActive)}
              >
                <p className="text-[11px] uppercase tracking-[0.18em] text-slate-300/70">{t('stats.dxccDeleted')}</p>
                <p className="mt-2 text-xl font-semibold text-amber-200">{statistics.dxcc.worked.deleted}</p>
              </button>
              <button
                type="button"
                onClick={() => applyDxccPresetFilters({ dxccNeedsReview: true })}
                className={getMetricCardClassName(isReviewFilterActive)}
              >
                <p className="text-[11px] uppercase tracking-[0.18em] text-slate-300/70">{t('stats.dxccReview')}</p>
                <p className="mt-2 text-xl font-semibold text-fuchsia-200">{statistics.dxcc.reviewCount}</p>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }, [applyDxccPresetFilters, dxccBucketItems, dxccViewMode, isConfirmedFilterActive, isDeletedFilterActive, isDxccBandBucketActive, isDxccModeBucketActive, isReviewFilterActive, isWorkedFilterActive, statistics, t]);

  const mobileDxccSummary = React.useMemo(() => {
    if (!statistics?.dxcc) {
      return null;
    }

    const viewOptions: Array<{ key: DxccViewMode; label: string }> = [
      { key: 'mixed', label: t('stats.dxccViewMixed') },
      { key: 'band', label: t('stats.dxccViewBand') },
      { key: 'mode', label: t('stats.dxccViewMode') },
    ];

    return (
      <div className="rounded-xl border border-border bg-default-soft/60 lg:hidden">
        <div className="space-y-3 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-foreground">{t('stats.dxccOverview')}</p>
            <div className="inline-flex rounded-full border border-border bg-white/70 p-1 dark:bg-default/10">
              {viewOptions.map((option) => {
                const active = dxccViewMode === option.key;
                return (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => setDxccViewMode(option.key)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-accent/12 text-accent'
                        : 'text-muted'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
          {dxccViewMode === 'mixed' ? (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => applyDxccPresetFilters(undefined)}
                className={`w-full rounded-xl border px-3 py-3 text-left transition-colors ${isWorkedFilterActive ? 'border-accent/20 bg-accent/12 text-accent' : 'border-border bg-white/70 dark:bg-default/10'}`}
              >
                <p className="text-xs text-muted">{t('stats.dxccWorked')}</p>
                <p className="mt-1 text-lg font-semibold text-accent">{statistics.dxcc.worked.current}</p>
                <p className="mt-1 text-[11px] text-muted">
                  {t('stats.dxccTotalWithDeleted', {
                    total: statistics.dxcc.worked.total,
                    deleted: statistics.dxcc.worked.deleted,
                  })}
                </p>
              </button>
              <button
                type="button"
                onClick={() => applyDxccPresetFilters({ qslFlow: 'two_way_confirmed' })}
                className={`w-full rounded-xl border px-3 py-3 text-left transition-colors ${isConfirmedFilterActive ? 'border-accent/20 bg-accent/12 text-accent' : 'border-border bg-white/70 dark:bg-default/10'}`}
              >
                <p className="text-xs text-muted">{t('stats.dxccConfirmed')}</p>
                <p className="mt-1 text-lg font-semibold text-success">{statistics.dxcc.confirmed.current}</p>
                <p className="mt-1 text-[11px] text-muted">
                  {t('stats.dxccTotalWithDeleted', {
                    total: statistics.dxcc.confirmed.total,
                    deleted: statistics.dxcc.confirmed.deleted,
                  })}
                </p>
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {dxccBucketItems.length > 0 ? (
                dxccBucketItems.map((bucket) => (
                  <button
                    key={bucket.key}
                    type="button"
                    onClick={() => applyDxccPresetFilters(dxccViewMode === 'band' ? { band: bucket.key } : { mode: bucket.key })}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors ${
                      (dxccViewMode === 'band' ? isDxccBandBucketActive(bucket.key) : isDxccModeBucketActive(bucket.key))
                        ? 'border-accent/20 bg-accent/12 text-accent'
                        : 'border-border bg-white/70 dark:bg-default/10'
                    }`}
                  >
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">{bucket.key}</span>
                    <span className="shrink-0 text-[11px] text-muted">
                      {t('stats.dxccBucketCompact', { worked: bucket.worked, confirmed: bucket.confirmed })}
                    </span>
                  </button>
                ))
              ) : (
                <div className="rounded-xl border border-border bg-white/70 px-3 py-3 text-sm text-muted dark:bg-default/10">
                  {t('stats.dxccNoBucketData')}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => applyDxccPresetFilters({ dxccStatus: 'deleted' })}
              className={`rounded-xl border px-3 py-3 text-left transition-colors ${isDeletedFilterActive ? 'border-accent/20 bg-accent/12 text-accent' : 'border-border bg-white/70 dark:bg-default/10'}`}
            >
              <p className="text-xs text-muted">{t('stats.dxccDeleted')}</p>
              <p className="text-lg font-semibold text-warning">{statistics.dxcc.worked.deleted}</p>
            </button>
            <button
              type="button"
              onClick={() => applyDxccPresetFilters({ dxccNeedsReview: true })}
              className={`rounded-xl border px-3 py-3 text-left transition-colors ${isReviewFilterActive ? 'border-accent/20 bg-accent/12 text-accent' : 'border-border bg-white/70 dark:bg-default/10'}`}
            >
              <p className="text-xs text-muted">{t('stats.dxccReview')}</p>
              <p className="text-lg font-semibold text-violet-500">{statistics.dxcc.reviewCount}</p>
            </button>
          </div>
        </div>
      </div>
    );
  }, [applyDxccPresetFilters, dxccBucketItems, dxccViewMode, isConfirmedFilterActive, isDeletedFilterActive, isDxccBandBucketActive, isDxccModeBucketActive, isReviewFilterActive, isWorkedFilterActive, statistics, t]);

  // 顶部内容：标题和操作工具
  const topContent = React.useMemo(() => {
    const searchAndFilterControls = (
      <>
        {isSearchExpanded ? (
          <SearchField
            autoFocus
            aria-label={t('action.search')}
            className="w-40 md:w-64 transition-all duration-200"
            value={filters.callsign || ''}
            onClear={() => handleFilterChange('callsign', undefined)}
            onChange={(value) => handleFilterChange('callsign', value)}
            onBlur={() => {
              if (!filters.callsign) {
                setIsSearchExpanded(false);
              }
            }}
          >
            <SearchField.Group>
              <SearchField.SearchIcon>
                <FontAwesomeIcon icon={faMagnifyingGlass} className="text-xs" />
              </SearchField.SearchIcon>
              <SearchField.Input placeholder={t('filter.searchPlaceholder')} />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        ) : (
          <Button
            variant="tertiary"
            size="sm"
            aria-label={t('action.search')}
            onPress={() => setIsSearchExpanded(true)}
            className="transition-all duration-200 min-w-0"
          >
            <FontAwesomeIcon icon={faMagnifyingGlass} className="text-xs" />
            <span className="hidden md:inline">{t('action.search')}</span>
          </Button>
        )}

        {isGridSearchExpanded ? (
          <SearchField
            autoFocus
            aria-label={t('filter.grid')}
            className="w-36 md:w-32 transition-all duration-200"
            value={filters.grid || ''}
            onClear={() => handleFilterChange('grid', undefined)}
            onChange={(value) => handleFilterChange('grid', normalizeGridFilterValue(value))}
            onBlur={() => {
              if (!filters.grid) {
                setIsGridSearchExpanded(false);
              }
            }}
          >
            <SearchField.Group>
              <SearchField.SearchIcon>
                <FontAwesomeIcon icon={faTableCells} className="text-muted/75 text-xs" />
              </SearchField.SearchIcon>
              <SearchField.Input placeholder={t('filter.gridPlaceholder')} />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        ) : (
          <Button
            variant={filters.grid ? 'secondary' : 'tertiary'}
            size="sm"
            aria-label={t('filter.grid')}
            onPress={() => setIsGridSearchExpanded(true)}
            className="transition-all duration-200 min-w-0"
          >
            <FontAwesomeIcon icon={faTableCells} className="text-xs" />
            <span className="hidden md:inline">{t('filter.grid')}</span>
          </Button>
        )}

        <Dropdown>
          <Button
            variant={filters.band ? 'secondary' : 'tertiary'}
            size="sm"
            className="min-w-0"
          >
            <span className="hidden md:inline">{t('filter.band')}{filters.band ? `: ${filters.band}` : ''}</span>
            <span className="md:hidden">{filters.band || t('filter.band')}</span>
            <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-xs hidden md:inline" />
          </Button>
          <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t('filter.bandFilter')}
            selectedKeys={filters.band ? [filters.band] : []}
            selectionMode="single"
            onSelectionChange={(keys) => {
              handleFilterChange('band', selectedFilterKey(keys));
            }}
          >
            {[
              <Dropdown.Item key={FILTER_ALL_KEY} id={FILTER_ALL_KEY} textValue={t('filter.allBands')}><Dropdown.ItemIndicator /><Label>{t('filter.allBands')}</Label></Dropdown.Item>,
              ...LOGBOOK_BAND_OPTIONS.map(option => (
                <Dropdown.Item key={option.key} id={option.key} textValue={option.label}><Dropdown.ItemIndicator /><Label>{option.label}</Label></Dropdown.Item>
              )),
            ]}
          </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>

        <Dropdown>
          <Button
            variant={filters.mode ? 'secondary' : 'tertiary'}
            size="sm"
            className="min-w-0"
          >
            <span className="hidden md:inline">{t('filter.mode')}{filters.mode ? `: ${filters.mode}` : ''}</span>
            <span className="md:hidden">{filters.mode || t('filter.mode')}</span>
            <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-xs hidden md:inline" />
          </Button>
          <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t('filter.modeFilter')}
            selectedKeys={filters.mode ? [filters.mode] : []}
            selectionMode="single"
            onSelectionChange={(keys) => {
              handleFilterChange('mode', selectedFilterKey(keys));
            }}
          >
            {[
              <Dropdown.Item key={FILTER_ALL_KEY} id={FILTER_ALL_KEY} textValue={t('filter.allModes')}><Dropdown.ItemIndicator /><Label>{t('filter.allModes')}</Label></Dropdown.Item>,
              ...MODE_FILTER_OPTIONS.map((mode) => (
                <Dropdown.Item key={mode} id={mode} textValue={mode}><Dropdown.ItemIndicator /><Label>{mode}</Label></Dropdown.Item>
              )),
            ]}
          </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>

        <Dropdown>
          <Button
            variant={filters.dxccStatus || filters.dxccNeedsReview ? 'secondary' : 'tertiary'}
            size="sm"
            className="min-w-0"
          >
            <span className="hidden md:inline">
              {filters.dxccNeedsReview
                ? t('filter.dxccNeedsReview')
                : filters.dxccStatus === 'deleted' ? t('filter.dxccDeleted') : t('filter.dxccStatus')}
            </span>
            <span className="md:hidden">
              {filters.dxccNeedsReview
                ? t('filter.dxccNeedsReview')
                : filters.dxccStatus === 'deleted' ? t('filter.dxccDeleted') : t('filter.dxccStatus')}
            </span>
            <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-xs hidden md:inline" />
          </Button>
          <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t('filter.dxccStatusFilter')}
            selectedKeys={
              filters.dxccNeedsReview
                ? ['needs-review']
                : filters.dxccStatus ? [filters.dxccStatus] : []
            }
            selectionMode="single"
            onSelectionChange={(keys) => {
              const value = selectedFilterKey(keys);
              setFilters((prev) => {
                const next = { ...prev };
                delete next.dxccStatus;
                delete next.dxccNeedsReview;
                if (value === 'needs-review') {
                  next.dxccNeedsReview = true;
                } else if (value === 'deleted') {
                  next.dxccStatus = 'deleted';
                }
                return next;
              });
              setCurrentPage(1);
            }}
          >
            <Dropdown.Item key={FILTER_ALL_KEY} id={FILTER_ALL_KEY} textValue={t('filter.allDxccStatus')}><Dropdown.ItemIndicator /><Label>{t('filter.allDxccStatus')}</Label></Dropdown.Item>
            <Dropdown.Item id="deleted" textValue={t('filter.dxccDeleted')}><Dropdown.ItemIndicator /><Label>{t('filter.dxccDeleted')}</Label></Dropdown.Item>
            <Dropdown.Item id="needs-review" textValue={t('filter.dxccNeedsReview')}><Dropdown.ItemIndicator /><Label>{t('filter.dxccNeedsReview')}</Label></Dropdown.Item>
          </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>

        <Dropdown>
          <Button
            variant={filters.qslFlow ? 'secondary' : 'tertiary'}
            size="sm"
            className="min-w-0"
          >
            <span className="hidden md:inline">
              {filters.qslFlow === 'two_way_confirmed'
                ? t('filter.qslFlowTwoWayConfirmed')
                : filters.qslFlow === 'not_two_way_confirmed'
                  ? t('filter.qslFlowNotTwoWayConfirmed')
                  : t('filter.qslFlow')}
            </span>
            <span className="md:hidden">
              {filters.qslFlow === 'two_way_confirmed'
                ? t('filter.qslFlowTwoWayConfirmed')
                : filters.qslFlow === 'not_two_way_confirmed'
                  ? t('filter.qslFlowNotTwoWayConfirmed')
                  : t('filter.qslFlow')}
            </span>
            <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-xs hidden md:inline" />
          </Button>
          <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t('filter.qslFlowFilter')}
            selectedKeys={filters.qslFlow ? [filters.qslFlow] : []}
            selectionMode="single"
            onSelectionChange={(keys) => {
              const value = selectedFilterKey(keys);
              handleFilterChange('qslFlow', value as QSOFilters['qslFlow']);
            }}
          >
            <Dropdown.Item key={FILTER_ALL_KEY} id={FILTER_ALL_KEY} textValue={t('filter.allQslFlow')}><Dropdown.ItemIndicator /><Label>{t('filter.allQslFlow')}</Label></Dropdown.Item>
            <Dropdown.Item id="two_way_confirmed" textValue={t('filter.qslFlowTwoWayConfirmed')}><Dropdown.ItemIndicator /><Label>{t('filter.qslFlowTwoWayConfirmed')}</Label></Dropdown.Item>
            <Dropdown.Item id="not_two_way_confirmed" textValue={t('filter.qslFlowNotTwoWayConfirmed')}><Dropdown.ItemIndicator /><Label>{t('filter.qslFlowNotTwoWayConfirmed')}</Label></Dropdown.Item>
          </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>

        <Dropdown>
          <Button
            variant={filters.qslStatus ? 'secondary' : 'tertiary'}
            size="sm"
            className="min-w-0 hidden md:flex"
          >
            {filters.qslStatus === 'confirmed' ? t('qslStatus.confirmed') : filters.qslStatus === 'uploaded' ? t('qslStatus.uploaded') : filters.qslStatus === 'none' ? t('qslStatus.notUploaded') : t('qslStatus.confirmStatus')}
            <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-xs hidden md:inline" />
          </Button>
          <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t('filter.confirmFilter')}
            selectedKeys={filters.qslStatus ? [filters.qslStatus] : []}
            selectionMode="single"
            onSelectionChange={(keys) => {
              const value = selectedFilterKey(keys);
              handleFilterChange('qslStatus', value as QSOFilters['qslStatus']);
            }}
          >
            <Dropdown.Item key={FILTER_ALL_KEY} id={FILTER_ALL_KEY} textValue={t('qslStatus.allStatus')}><Dropdown.ItemIndicator /><Label>{t('qslStatus.allStatus')}</Label></Dropdown.Item>
            <Dropdown.Item id="confirmed" textValue={t('qslStatus.confirmed')}><Dropdown.ItemIndicator /><Label>{t('qslStatus.confirmed')}</Label></Dropdown.Item>
            <Dropdown.Item id="uploaded" textValue={t('qslStatus.uploadedNotConfirmed')}><Dropdown.ItemIndicator /><Label>{t('qslStatus.uploadedNotConfirmed')}</Label></Dropdown.Item>
            <Dropdown.Item id="none" textValue={t('qslStatus.notUploaded')}><Dropdown.ItemIndicator /><Label>{t('qslStatus.notUploaded')}</Label></Dropdown.Item>
          </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>

        {Object.keys(filters).length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onPress={clearFilters}
            className="text-danger min-w-0 whitespace-nowrap"
          >
            <span className="hidden md:inline">{t('action.clearFilter')}</span>
            <span className="md:hidden">{t('action.clear')}</span>
          </Button>
        )}
      </>
    );

    const actionControls = (
      <>
        {/* Plugin-based sync provider buttons (dynamic) */}
        {syncProviders.map((provider) => {
          const isConfigured = syncConfigured[provider.id] ?? false;
          const projected = syncStatus.providers[provider.id];
          const status = projected?.status;
          const presentation = syncPresentation.view(provider.id, projected, syncStatus.unavailable);
          const isBusy = (projected?.supported ?? provider.statusSupported)
            ? presentation.active
            : syncingProviders[provider.id] ?? false;
          const name = provider.displayName;

          // Resolve action icon
          const actionIcon = (icon?: string) => {
            if (icon === 'download') return faDownload;
            if (icon === 'upload') return faUpload;
            return faSync;
          };

          // i18n for well-known action ids; external plugins fall back to raw label
          const ACTION_I18N: Record<string, { label: string; desc: string }> = {
            download: { label: t('sync.provider.download'), desc: t('sync.provider.downloadDesc', { name }) },
            upload: { label: t('sync.provider.upload'), desc: t('sync.provider.uploadDesc', { name }) },
            full_sync: { label: t('sync.provider.fullSync'), desc: t('sync.provider.fullSyncDesc') },
          };
          const resolveLabel = (a: SyncAction) => ACTION_I18N[a.id]?.label ?? a.label;
          const resolveDesc = (a: SyncAction) => ACTION_I18N[a.id]?.desc ?? a.description;

          // Use provider-defined actions or default set
          const defaultActions: SyncAction[] = [
            { id: 'download', label: 'Download', icon: 'download', operation: 'download' },
            { id: 'upload', label: 'Upload', icon: 'upload', operation: 'upload' },
            { id: 'full_sync', label: 'Full Sync', icon: 'sync', operation: 'full_sync' },
          ];
          const providerActions = provider.actions ?? defaultActions;

          return (
            <Dropdown key={provider.id}>
              <Button
                variant="outline"
                size="sm"
                isPending={isBusy}
                className={`min-w-0 ${SYNC_PROVIDER_COLOR_CLASS[provider.color ?? 'default'] ?? ''}`}
              >
                {isBusy ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faSync} />}
                <span className="hidden lg:inline">{name}{status?.resumable && !presentationIsActive(status.state) ? ` · ${t('sync.providerStatus.paused')}` : ''}</span>{presentation.badge && <span className="text-warning text-xs font-bold" aria-label={t('sync.providerStatus.details')}>!</span>}
                <span className="lg:hidden hidden md:inline">{t('sync.sync')}</span>
              </Button>
              <Dropdown.Popover>
              <Dropdown.Menu
                aria-label={t('sync.provider.ariaLabel', { name })}
                onAction={(key) => {
                  if (key === 'sync-details') return;
                  if (key === 'settings') {
                    openSyncConfig(provider.id);
                  } else if (viewPolicy.writable) {
                    const action = providerActions.find(a => a.id === String(key));
                    if (action?.pageId) {
                      // Open iframe modal for this action
                      openSyncPage(provider, action.pageId, `${name} — ${resolveLabel(action)}`, action.pageParams);
                    } else if (action?.operation) {
                      void handleProviderSync(provider.id, action.operation);
                    }
                  }
                }}
              >
                {isConfigured ? [
                  ...providerActions.map((action) => (
                    <Dropdown.Item
                      key={action.id}
                      id={action.id}
                      textValue={resolveLabel(action)}
                      isDisabled={!viewPolicy.writable}
                    >
                      <FontAwesomeIcon icon={actionIcon(action.icon)} className={`mt-0.5 shrink-0 self-start ${action.icon === 'download' ? 'text-accent' : action.icon === 'upload' ? 'text-violet-500' : 'text-warning'}`} />
                      <div className="flex flex-col">
                        <Label>{resolveLabel(action)}</Label>
                        {resolveDesc(action) && <Description>{resolveDesc(action)}</Description>}
                      </div>
                    </Dropdown.Item>
                  )),
                  ...(status && status.state !== 'idle' && provider.actions?.some(action => action.pageId) ? [
                    <Dropdown.Item
                      key="sync-details"
                      id="sync-details"
                      textValue={t(status.resumable && !presentationIsActive(status.state) ? 'sync.providerStatus.resume' : 'sync.providerStatus.details')}
                      onAction={() => {
                        const page = provider.actions?.find(action => action.pageId)?.pageId;
                        if (page) openSyncPage(provider, page, name, { intent: status.resumable && !presentationIsActive(status.state) ? 'resume' : 'inspect', operation: status.operation });
                      }}
                    >
                      <Label>{t(status.resumable && !presentationIsActive(status.state) ? 'sync.providerStatus.resume' : 'sync.providerStatus.details')}</Label>
                    </Dropdown.Item>,
                  ] : []),
                  <Dropdown.Item key="settings" id="settings" textValue={t('sync.provider.settings')}>
                    <FontAwesomeIcon icon={faCog} className="mt-0.5 shrink-0 self-start text-muted/75" />
                    <div className="flex flex-col">
                      <Label>{t('sync.provider.settings')}</Label>
                      <Description>{t('sync.provider.settingsDesc', { name })}</Description>
                    </div>
                  </Dropdown.Item>,
                ] : [
                  <Dropdown.Item key="settings" id="settings" textValue={t('sync.provider.settings')}>
                    <FontAwesomeIcon icon={faCog} className="mt-0.5 shrink-0 self-start" />
                    <div className="flex flex-col">
                      <Label>{t('sync.provider.settings')}</Label>
                      <Description>{t('sync.provider.notConfigured')}</Description>
                    </div>
                  </Dropdown.Item>,
                ]}
              </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          );
        })}


        <Dropdown>
          <Button
            variant="outline"
            size="sm"
            isPending={isExporting}
            isDisabled={actualTotalRecords === 0}
            className="min-w-0"
          >
            {isExporting && <Spinner size="sm" color="current" />}
            {!isExporting && <FontAwesomeIcon icon={faDownload} className="md:hidden" />}
            <span className="hidden md:inline">{t('export.button')}</span>
          </Button>
          <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t('export.ariaLabel')}
            onAction={(key) => handleExport(key as 'adif' | 'csv')}
          >
            <Dropdown.Item id="adif" textValue={t('export.adif')}><Label>{t('export.adif')}</Label></Dropdown.Item>
            <Dropdown.Item id="csv" textValue={t('export.csv')}><Label>{t('export.csv')}</Label></Dropdown.Item>
          </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>

        <Button
          variant="outline"
          size="sm"
          isPending={isImporting}
          isDisabled={!viewPolicy.writable}
          onPress={triggerImportPicker}
          className="min-w-0"
        >
          {isImporting && <Spinner size="sm" color="current" />}
          {!isImporting && <FontAwesomeIcon icon={faUpload} className="md:hidden" />}
          <span className="hidden md:inline">{t('import.button')}</span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          isDisabled={!viewPolicy.writable}
          onPress={() => {
            setAddFormData(createDefaultAddQSOFormData());
            setIsAddModalOpen(true);
          }}
          className="min-w-0"
        >
          <FontAwesomeIcon icon={faPlus} />
          <span className="hidden md:inline">{t('addQso.button')}</span>
        </Button>

        <Tooltip>
          <Button
            variant="tertiary"
            size="sm"
            isIconOnly
            aria-label={t('review.title')}
            onPress={() => setLogbookView('review')}
            className="h-8 w-8 min-w-8"
          >
            <FontAwesomeIcon icon={faListCheck} />
          </Button>
          <Tooltip.Content>{t('review.title')}</Tooltip.Content>
        </Tooltip>

        {viewPolicy.canOpenRecovery && (
          <Button
            variant={backupStatus?.unsaved?.length ? 'danger-soft' : 'tertiary'}
            size="sm"
            onPress={() => setIsRecoveryOpen(true)}
            className={`min-w-0 ${backupStatus?.unsaved?.length ? '' : 'bg-warning-soft text-warning-soft-foreground'}`}
          >
            {t('recovery.open')}
          </Button>
        )}

        {isAdmin && hasDesktopCapability('openAppDirectory') && (
          <Tooltip>
            <Button
              variant="tertiary"
              size="sm"
              isIconOnly
              aria-label={t('action.openDataDir')}
              onPress={handleOpenDataDir}
              className="min-w-0"
            >
              <FontAwesomeIcon icon={faFolderOpen} />
            </Button>
            <Tooltip.Content>{t('action.openDataDir')}</Tooltip.Content>
          </Tooltip>
        )}

        {operatorCallsign && (
          <Tooltip>
            <Button
              variant="tertiary"
              size="sm"
              isIconOnly
              aria-label={t('action.configSync')}
              onPress={() => openSyncConfig('wavelog')}
              className="min-w-0"
            >
              <FontAwesomeIcon icon={faCog} />
            </Button>
            <Tooltip.Content>{t('action.configSync')}</Tooltip.Content>
          </Tooltip>
        )}
      </>
    );

    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-4">
          <div className="lg:hidden">
            {titleSection}
          </div>
          <div className="flex flex-col gap-2 md:gap-3">
            <input
              ref={importFileInputRef}
              type="file"
              accept=".adi,.ADI,.adif,.ADIF,.csv,.CSV"
              className="hidden"
              onChange={handleImportFileSelected}
            />
            <div className="flex flex-wrap items-center gap-2 md:hidden">
              {searchAndFilterControls}
            </div>

            <div className="flex flex-wrap items-center gap-2 md:hidden">
              {actionControls}
            </div>

            <div className="hidden md:flex md:items-start md:justify-between md:gap-4">
              <div className="flex flex-wrap items-center gap-2">
                {searchAndFilterControls}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {actionControls}
              </div>
            </div>
          </div>
        </div>

        {/* 统计信息 */}
        <div className="flex flex-col md:flex-row md:justify-between md:items-center gap-2 text-xs md:text-sm text-muted">
          <span>
            {hasFilters
              ? t('stats.filtered', { filtered: totalRecords, total: actualTotalRecords })
              : t('stats.total', { total: actualTotalRecords })
            }
          </span>
          {statistics && (
            <span className="flex flex-wrap gap-2 md:gap-0">
              <span>{t('stats.uniqueCallsigns', { count: statistics.uniqueCallsigns })}</span>
              {statistics.firstQSO && (
                <span className="hidden md:inline"> | {t('stats.firstQSO', { date: new Date(statistics.firstQSO).toLocaleDateString(undefined, { timeZone: 'UTC' }) })}</span>
              )}
              {statistics.lastQSO && (
                <span className="hidden md:inline"> | {t('stats.lastQSO', { date: new Date(statistics.lastQSO).toLocaleDateString(undefined, { timeZone: 'UTC' }) })}</span>
              )}
            </span>
          )}
        </div>

        {mobileDxccSummary}
      </div>
    );
  }, [
    t,
    titleSection,
    isSearchExpanded,
    isGridSearchExpanded,
    filters.callsign,
    filters.grid,
    filters.band,
    filters.mode,
    filters.qslStatus,
    filters.dxccStatus,
    filters.dxccNeedsReview,
    filters.qslFlow,
    totalRecords,
    actualTotalRecords,
    hasFilters,
    statistics,
    isExporting,
    actualTotalRecords,
    handleFilterChange,
    clearFilters,
    handleExport,
    openSyncConfig,
    mobileDxccSummary,
    backupStatus,
    isAdmin,
    viewPolicy.canOpenRecovery,
    viewPolicy.writable,
  ]);

  // 底部内容：分页
  const bottomContent = React.useMemo(() => {
    return (
      <div className="py-2 px-2 flex flex-col md:flex-row justify-between items-center gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted">{t('pagination.pageSize')}</span>
          <Dropdown>
            <Button
              size="sm"
              variant="tertiary"
              className="min-w-0 text-xs md:text-sm"
            >
              {t('pagination.pageSizeOption', { count: itemsPerPage })}
              <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-xs" />
            </Button>
            <Dropdown.Popover>
            <Dropdown.Menu
              aria-label={t('pagination.pageSize')}
              selectedKeys={[String(itemsPerPage)]}
              selectionMode="single"
              onSelectionChange={(keys) => {
                const value = Number(selectedFilterKey(keys));
                if (Number.isFinite(value) && value > 0) handleItemsPerPageChange(value);
              }}
            >
              {PAGE_SIZE_OPTIONS.map((option) => (
                <Dropdown.Item key={String(option)} id={String(option)} textValue={t('pagination.pageSizeOption', { count: option })}>
                  <Dropdown.ItemIndicator />
                  <Label>{t('pagination.pageSizeOption', { count: option })}</Label>
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        </div>
        <div className="flex items-center gap-2">
          {totalPages > 1 && (
            <Pagination size="sm" aria-label={t('pagination.label')}>
              <Pagination.Content className="gap-0">
                <Pagination.Item>
                  <Pagination.Previous
                    aria-label={t('pagination.previous')}
                    isDisabled={currentPage <= 1}
                    onPress={() => setCurrentPage(currentPage - 1)}
                  >
                    <Pagination.PreviousIcon />
                  </Pagination.Previous>
                </Pagination.Item>
                {getCompactPageItems(currentPage, totalPages).map((item) => (
                  typeof item === 'number' ? (
                    <Pagination.Item key={item}>
                      <Pagination.Link
                        className="h-8 w-8 min-w-8 text-xs"
                        isActive={item === currentPage}
                        onPress={() => setCurrentPage(item)}
                      >
                        {item}
                      </Pagination.Link>
                    </Pagination.Item>
                  ) : (
                    <Pagination.Item key={item}>
                      <Pagination.Ellipsis />
                    </Pagination.Item>
                  )
                ))}
                <Pagination.Item>
                  <Pagination.Next
                    aria-label={t('pagination.next')}
                    isDisabled={currentPage >= totalPages}
                    onPress={() => setCurrentPage(currentPage + 1)}
                  >
                    <Pagination.NextIcon />
                  </Pagination.Next>
                </Pagination.Item>
              </Pagination.Content>
            </Pagination>
          )}
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => {
              setCurrentPage(1);
            }}
            isDisabled={currentPage === 1 || totalPages <= 1}
            className="min-w-0 text-xs md:text-sm"
          >
            <span className="hidden md:inline">{t('pagination.firstPage')}</span>
            <span className="md:hidden">{t('pagination.firstPageShort')}</span>
          </Button>
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => {
              setCurrentPage(totalPages);
            }}
            isDisabled={currentPage === totalPages || totalPages <= 1}
            className="min-w-0 text-xs md:text-sm"
          >
            <span className="hidden md:inline">{t('pagination.lastPage')}</span>
            <span className="md:hidden">{t('pagination.lastPageShort')}</span>
          </Button>
        </div>
      </div>
    );
  }, [t, currentPage, totalPages, itemsPerPage]);

  // 计算加载状态的内容
  const loadingState = loading ? "loading" : "idle";
  const hasActiveExportFilters = Object.keys(filters).length > 0;
  const isExportRangeIncomplete = exportRangeMode === 'range' && (!exportDateRange?.start || !exportDateRange.end);
  const pendingExportFormatLabel = pendingExportFormat === 'csv' ? t('export.csv') : t('export.adif');

  // The globe fills the page's top edge. Anything else that comes first starts below it.
  const globeAtTop = viewPolicy.showLogbookContent && logbookView === 'qsos'
    && !(viewPolicy.showHealthBanner && health) && !(viewPolicy.showLoadError && error) && !persistentWriteFailure;

  return (
    <div
      className={`w-full transition-[padding] duration-[420ms] ease-in-out motion-reduce:transition-none ${globeAtTop ? '' : 'pt-[max(var(--page-inset-top),var(--window-corner-height))]'}`}
    >
    <div style={globeAtTop ? undefined : BELOW_TOP_EDGE_STYLE}>
      {viewPolicy.showHealthBanner && health && (
        <div className="p-2 md:px-4 lg:px-6 max-w-7xl mx-auto">
          <Alert status={health.state === 'loading' ? 'accent' : health.state === 'degraded' ? 'warning' : 'danger'}>
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{t(`health.state.${health.state}`)}</Alert.Title>
              <div className="space-y-1 text-sm">
                <p>{t(`health.description.${health.state}`)}</p>
                {health.issues.map((issue, index) => (
                  <p key={`${issue.code}-${issue.occurredAt}-${index}`} className="text-xs">
                    {issue.message}
                    {issue.affectedRecords !== undefined
                      ? ` ${t('health.affectedRecords', { count: issue.affectedRecords })}`
                      : ''}
                    {issue.recoveryFileName
                      ? ` ${t('health.recoveryFile', { name: issue.recoveryFileName })}`
                      : ''}
                  </p>
                ))}
              </div>
            </Alert.Content>
            {health.state !== 'loading' && (
              <Button
                variant="ghost"
                className={health.state === 'degraded' ? 'text-warning' : 'text-danger'}
                isPending={isRetryingHealth}
                isDisabled={viewPolicy.operationBusy}
                onPress={() => { void retryLogbookOpen(); }}
              >
                {isRetryingHealth && <Spinner size="sm" color="current" />}
                {t('health.retry')}
              </Button>
            )}
          </Alert>
        </div>
      )}
      {viewPolicy.showLoadError && error && (
        <div className="p-2 md:px-4 lg:px-6 max-w-7xl mx-auto">
          <Alert status="danger">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{t('error.loadFailed')}</Alert.Title>
              <Alert.Description>{error}</Alert.Description>
            </Alert.Content>
            <Button
              variant="ghost"
              className="text-danger"
              onPress={() => {
                setError(null);
                refreshLogbookDataRef.current().catch(() => {});
              }}
            >
              {t('error.retry')}
            </Button>
          </Alert>
        </div>
      )}

      {persistentWriteFailure && (
        <div className="p-2 md:px-4 lg:px-6 max-w-7xl mx-auto">
          {/* Alert has no solid variant; a danger border keeps this one prominent. */}
          <Alert status="danger" className="border border-danger">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{t('recovery.writeFailure.title')}</Alert.Title>
              <div className="space-y-1 text-sm">
                <p>{persistentWriteFailure.message}</p>
                <p className="text-xs opacity-85">
                  {t('recovery.writeFailure.meta', {
                    count: persistentWriteFailure.unsavedCount ?? backupStatus?.unsaved?.length ?? 0,
                    time: new Date(persistentWriteFailure.occurredAt).toLocaleString(),
                  })}
                </p>
              </div>
            </Alert.Content>
            {viewPolicy.canOpenRecovery && (
              <Button variant="danger" onPress={() => setIsRecoveryOpen(true)}>
                {t('recovery.writeFailure.resolve')}
              </Button>
            )}
          </Alert>
        </div>
      )}

      {viewPolicy.showUnavailableRecovery && (
        <div className="mx-auto max-w-3xl p-4 md:p-8">
          <div className="rounded-3xl border border-danger/25 bg-gradient-to-br from-danger/10 via-surface to-warning/5 p-6 shadow-lg md:p-10">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-danger">{t('health.state.unavailable')}</p>
            <h2 className="mt-3 text-2xl font-bold text-foreground">{t('recovery.unavailable.title')}</h2>
            <p className="mt-3 text-muted">{t('recovery.unavailable.description')}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button
                variant="danger"
                isPending={isRetryingHealth}
                isDisabled={viewPolicy.operationBusy}
                onPress={() => { void retryLogbookOpen(); }}
              >
                {isRetryingHealth && <Spinner size="sm" color="current" />}
                {t('health.retry')}
              </Button>
              {viewPolicy.canOpenRecovery && (
                <Button variant="tertiary" onPress={() => setIsRecoveryOpen(true)} className="bg-warning-soft text-warning-soft-foreground">
                  {t('recovery.open')}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {viewPolicy.showLogbookContent && (
        <LiveFeedProvider enabled={liveMapActive}>
          <div className="relative">
            <AnimatedLogbookGlobe visible={logbookView === 'qsos'}>
              {drawingActive => <LogbookLiveGlobe
                liveEnabled={liveMapActive}
                initialOperatorId={operatorId || undefined}
                active={drawingActive}
                onLiveMapEnabledChange={setLiveMapEnabled}
                logBookId={effectiveLogBookId}
                operatorGrid={operatorGrid}
                qsos={qsos}
                loading={loading}
                bandFilter={filters.band}
                modeFilter={filters.mode}
                onBandFilterChange={(band) => handleFilterChange('band', band)}
                pageSize={itemsPerPage}
                pageSizeOptions={[...PAGE_SIZE_OPTIONS]}
                onPageSizeChange={handleItemsPerPageChange}
                desktopLeftOverlay={desktopGlobeTitleOverlay}
                desktopRightOverlay={desktopDxccOverlay}
              />}
            </AnimatedLogbookGlobe>
            {liveMapActive && <>
              <LiveMapBandNotice />
              <LiveMapConnectionNotice blocking={false} onDisable={() => setLiveMapEnabled(false)} />
            </>}
          </div>
        </LiveFeedProvider>
      )}

      {viewPolicy.showLogbookContent && logbookView === 'review' && (
        <IncompleteQsoReview logBookId={effectiveLogBookId} writable={viewPolicy.writable}
          onBack={() => setLogbookView('qsos')}
          onRecorded={() => { void refreshLogbookData(); }}
          onOpenQso={callsign => {
            setFilters({ callsign });
            setCurrentPage(1);
            setLogbookView('qsos');
          }} />
      )}

      {viewPolicy.showLogbookContent && logbookView === 'qsos' && (
      <div className="p-2 md:p-4 lg:p-6 max-w-7xl mx-auto">
      <div className="pl-[max(0px,calc(var(--page-inset-left)-1rem))] pr-[max(0px,calc(var(--page-inset-right)-1rem))]">
      {/* 通知区域 */}
      {/* Plugin-based sync provider messages */}
      {syncProviders.filter(provider => syncConfigured[provider.id] && (syncStatus.providers[provider.id]?.supported ?? provider.statusSupported)).map(provider => {
        const projection = syncStatus.providers[provider.id];
        const status = projection?.status;
        const unavailable = syncStatus.unavailable || !projection?.available;
        const page = provider.actions?.find(action => action.pageId)?.pageId;
        if (!syncPresentation.view(provider.id, projection, syncStatus.unavailable).showStrip || !status) return null;
        return <div key={`status-${provider.id}`} role="status" className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2">
          <div className="min-w-0 flex-1">
            <span className="text-sm font-medium">{provider.displayName} · {t(`sync.providerStatus.${unavailable ? 'unavailable' : status.state}`)}</span>
            <p className="text-xs text-muted">{unavailable
              ? `${t('sync.providerStatus.updatedAt')}: ${new Date(status.updatedAt).toLocaleString()}`
              : `${t(`sync.providerStatus.${status.stage}`)} · ${t('sync.providerStatus.processed')}: ${status.processed}${status.total === undefined ? '' : ` / ${status.total}`}`}</p>
          </div>
          {page && <Button size="sm" variant="ghost" onPress={() => openSyncPage(provider, page, provider.displayName, { operation: status.operation, intent: status.resumable && !presentationIsActive(status.state) ? 'resume' : 'inspect' })}>
            {t(status.resumable && !presentationIsActive(status.state) ? 'sync.providerStatus.resume' : 'sync.providerStatus.details')}
          </Button>}
          <Button size="sm" isIconOnly variant="ghost" aria-label={t('common:button.close')} onPress={() => { syncPresentation.dismiss(provider.id, status); refreshPresentation(value => value + 1); }}>×</Button>
        </div>;
      })}
      {Object.entries(syncMessages).map(([providerId, msg]) => {
        const providerName = syncProviders.find(p => p.id === providerId)?.displayName ?? providerId;
        const title = msg.type === 'success'
          ? t('sync.provider.syncSuccess', { name: providerName })
          : t('sync.provider.syncError', { name: providerName });
        return (
          <Alert key={providerId} status={msg.type === 'success' ? 'success' : 'danger'} className="w-full mb-4">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{title}</Alert.Title>
              <Alert.Description>{msg.text}</Alert.Description>
            </Alert.Content>
            <CloseButton
              aria-label={t('common:button.close')}
              onPress={() => setSyncMessages(prev => { const next = { ...prev }; delete next[providerId]; return next; })}
            />
          </Alert>
        );
      })}


      {exportError && (
        <Alert status="danger" className="w-full mb-4">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('export.errorTitle')}</Alert.Title>
            <Alert.Description>{exportError}</Alert.Description>
          </Alert.Content>
          <CloseButton aria-label={t('common:button.close')} onPress={() => setExportError(null)} />
        </Alert>
      )}

      {importSuccess && (
        <Alert status="success" className="w-full mb-4">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('import.successTitle')}</Alert.Title>
            <Alert.Description>{importSuccess}</Alert.Description>
          </Alert.Content>
          <CloseButton aria-label={t('common:button.close')} onPress={() => setImportSuccess(null)} />
        </Alert>
      )}

      {importError && (
        <Alert status="danger" className="w-full mb-4">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('import.errorTitle')}</Alert.Title>
            <Alert.Description>{importError}</Alert.Description>
          </Alert.Content>
          <CloseButton aria-label={t('common:button.close')} onPress={() => setImportError(null)} />
        </Alert>
      )}

      {/* 表格 */}
      <div className="flex flex-col gap-4">
      {topContent}
      <div className="relative">
      <Table>
        <Table.ScrollContainer>
          <Table.Content
            aria-label={t('qso.tableAriaLabel')}
            className="min-w-full"
            sortDescriptor={sortDescriptor}
            onSortChange={(descriptor) => setSortDescriptor(descriptor as { column: string; direction: 'ascending' | 'descending' })}
          >
            <Table.Header>
              {columns.map((column) => (
                <Table.Column
                  key={column.key}
                  id={column.key}
                  allowsSorting={column.sortable}
                  isRowHeader={column.key === 'callsign'}
                  className={column.hideOnMobile ? 'hidden md:table-cell' : ''}
                >
                  {({ sortDirection }) => column.sortable ? (
                    <Table.SortableColumnHeader sortDirection={sortDirection}>
                      {column.label}
                    </Table.SortableColumnHeader>
                  ) : column.label}
                </Table.Column>
              ))}
            </Table.Header>
            {/* Static rows rather than an `items` render function: React Aria caches the rows
                of a dynamic collection, which would keep stale cells when permissions change. */}
            <Table.Body
              renderEmptyState={() => (
                <div className="flex justify-center py-6 text-sm text-muted">
                  {loadingState === 'loading' ? <Spinner /> : t('empty')}
                </div>
              )}
            >
              {qsos.map((qso) => (
                <Table.Row key={qso.id} id={qso.id}>
                  {columns.map((column) => (
                    <Table.Cell key={column.key} className={column.hideOnMobile ? 'hidden md:table-cell' : ''}>
                      {renderCell(qso, column.key)}
                    </Table.Cell>
                  ))}
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
      {loadingState === 'loading' && qsos.length > 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Spinner />
        </div>
      )}
      </div>
      {bottomContent}
      </div>

      {/* 编辑 Modal */}
      <QSOFormModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
          setEditingQSO(null);
          setEditFormData({});
        }}
        title={t('editQso.title')}
        formData={editFormData}
        onChange={setEditFormData}
        onSave={handleEditSave}
        isSaving={isEditSaving}
        isSaveDisabled={!viewPolicy.writable}
        mode="edit"
      />

      {/* 删除确认 Modal */}
      <Modal.Backdrop
        isOpen={isDeleteModalOpen}
        onOpenChange={(open) => {
          if (open) return;
          setIsDeleteModalOpen(false);
          setDeletingQSO(null);
        }}
      >
        <Modal.Container placement="center" size="sm" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading className="text-lg font-semibold text-danger">{t('deleteQso.title')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            {deletingQSO && (
              <div className="space-y-3">
                <p className="text-muted">
                  {t('deleteQso.confirm', { callsign: deletingQSO.callsign })}
                </p>
                <div className="p-3 bg-default rounded-lg space-y-1">
                  <p className="text-sm"><span className="font-medium">{t('deleteQso.time')}</span> {formatDateTime(deletingQSO.startTime)}</p>
                  <p className="text-sm"><span className="font-medium">{t('deleteQso.frequency')}</span> {formatFrequency(deletingQSO.frequency)}</p>
                  <p className="text-sm"><span className="font-medium">{t('deleteQso.mode')}</span> {getDisplayMode(deletingQSO)}</p>
                </div>
                <div className="p-3 bg-danger-soft dark:bg-danger-soft/20 border border-danger/30 rounded-lg">
                  <p className="text-danger-soft-foreground dark:text-danger text-sm">
                    {t('deleteQso.warning')}
                  </p>
                </div>
              </div>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="tertiary"
              onPress={() => {
                setIsDeleteModalOpen(false);
                setDeletingQSO(null);
              }}
            >
              {t('common:button.cancel')}
            </Button>
            <Button
              variant="danger"
              onPress={handleDeleteConfirm}
              isPending={isDeleting}
              isDisabled={!viewPolicy.writable}
            >
              {isDeleting && <Spinner size="sm" color="current" />}
              {t('deleteQso.confirmDelete')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      {/* 补录 QSO Modal */}
      <QSOFormModal
        isOpen={isAddModalOpen}
        onClose={() => {
          setIsAddModalOpen(false);
          setAddFormData(createDefaultAddQSOFormData());
        }}
        title={t('addQso.title')}
        formData={addFormData}
        onChange={setAddFormData}
        onSave={handleAddSave}
        isSaving={isAddSaving}
        isSaveDisabled={!viewPolicy.writable}
        mode="add"
      />

      {/* 导出范围 Modal */}
      <Modal.Backdrop
        isOpen={isExportDialogOpen}
        onOpenChange={(open) => { if (!open) handleExportDialogClose(); }}
        isDismissable={!isExporting}
      >
        <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('export.modalTitle', { format: pendingExportFormatLabel })}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <RadioGroup
              value={exportRangeMode}
              onChange={(value) => setExportRangeMode(value as ExportRangeMode)}
              isDisabled={isExporting}
            >
              <Label>{t('export.scopeLabel')}</Label>
              <Radio value="all">
                <Radio.Content className="text-sm">
                  <Radio.Control>
                    <Radio.Indicator />
                  </Radio.Control>
                  {t('export.all')}
                </Radio.Content>
                <Description>{t('export.allDesc')}</Description>
              </Radio>
              <Radio value="range">
                <Radio.Content className="text-sm">
                  <Radio.Control>
                    <Radio.Indicator />
                  </Radio.Control>
                  {t('export.range')}
                </Radio.Content>
                <Description>{t('export.rangeDesc')}</Description>
              </Radio>
            </RadioGroup>

            {exportRangeMode === 'range' && (
              <DateRangePicker
                value={exportDateRange}
                onChange={setExportDateRange}
                granularity="day"
                isRequired
                isDisabled={isExporting}
                isInvalid={isExportRangeIncomplete}
              >
                <Label>{t('export.dateRangeLabel')}</Label>
                <DateField.Group fullWidth>
                  <DateField.Input slot="start">
                    {(segment) => <DateField.Segment segment={segment} />}
                  </DateField.Input>
                  <DateRangePicker.RangeSeparator />
                  <DateField.Input slot="end">
                    {(segment) => <DateField.Segment segment={segment} />}
                  </DateField.Input>
                  <DateField.Suffix>
                    <DateRangePicker.Trigger>
                      <DateRangePicker.TriggerIndicator />
                    </DateRangePicker.Trigger>
                  </DateField.Suffix>
                </DateField.Group>
                {isExportRangeIncomplete
                  ? <FieldError>{t('export.dateRangeRequired')}</FieldError>
                  : <Description>{t('export.dateRangeDesc')}</Description>}
                <DateRangePicker.Popover>
                  <RangeCalendar aria-label={t('export.dateRangeLabel')}>
                    <RangeCalendar.Header>
                      <RangeCalendar.YearPickerTrigger>
                        <RangeCalendar.YearPickerTriggerHeading />
                        <RangeCalendar.YearPickerTriggerIndicator />
                      </RangeCalendar.YearPickerTrigger>
                      <RangeCalendar.NavButton slot="previous" />
                      <RangeCalendar.NavButton slot="next" />
                    </RangeCalendar.Header>
                    <RangeCalendar.Grid>
                      <RangeCalendar.GridHeader>
                        {(day) => <RangeCalendar.HeaderCell>{day}</RangeCalendar.HeaderCell>}
                      </RangeCalendar.GridHeader>
                      <RangeCalendar.GridBody>
                        {(date) => <RangeCalendar.Cell date={date} />}
                      </RangeCalendar.GridBody>
                    </RangeCalendar.Grid>
                    <RangeCalendar.YearPickerGrid>
                      <RangeCalendar.YearPickerGridBody>
                        {({ year }) => <RangeCalendar.YearPickerCell year={year} />}
                      </RangeCalendar.YearPickerGridBody>
                    </RangeCalendar.YearPickerGrid>
                  </RangeCalendar>
                </DateRangePicker.Popover>
              </DateRangePicker>
            )}

            <div className="rounded-2xl border border-border bg-default-soft px-4 py-3 dark:border-separator/20 dark:bg-default/10">
              <Switch
                isSelected={exportIncludeFilters && hasActiveExportFilters}
                onChange={setExportIncludeFilters}
                isDisabled={isExporting || !hasActiveExportFilters}
              >
                <Switch.Content>
                  <Switch.Control>
                    <Switch.Thumb />
                  </Switch.Control>
                  <Label className="text-sm font-medium">{t('export.includeFilters')}</Label>
                </Switch.Content>
              </Switch>
              <p className="mt-2 text-xs text-muted">
                {hasActiveExportFilters ? t('export.includeFiltersDesc') : t('export.noFiltersDesc')}
              </p>
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="tertiary"
              onPress={handleExportDialogClose}
              isDisabled={isExporting}
            >
              {t('common:button.cancel')}
            </Button>
            <Button
              variant="primary"
              onPress={handleExportConfirm}
              isPending={isExporting}
              isDisabled={!pendingExportFormat || isExportRangeIncomplete}
            >
              {isExporting && <Spinner size="sm" color="current" />}
              {!isExporting && <FontAwesomeIcon icon={faDownload} />}
              {t('export.confirm')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <Modal.Backdrop isOpen={isImportGuideOpen} onOpenChange={setIsImportGuideOpen}>
        <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t('import.guideTitle')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-4">
            <p className="text-sm text-muted">
              {t('import.guideDesc')}
            </p>

            <Alert status="accent">
              <Alert.Indicator />
              <Alert.Content className="space-y-2 text-sm">
                <p className="font-medium">{t('import.supportedFormatsTitle')}</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>
                    <span className="font-medium">{t('import.adif')}</span>
                    {' - '}
                    {t('import.adifDesc')}
                  </li>
                  <li>
                    <span className="font-medium">{t('import.csv')}</span>
                    {' - '}
                    {t('import.csvDesc')}
                  </li>
                </ul>
              </Alert.Content>
            </Alert>

            <div className="space-y-2 text-sm text-foreground">
              <p className="font-medium text-foreground">{t('import.requirementsTitle')}</p>
              <ul className="list-disc pl-5 space-y-1">
                <li>{t('import.requirementAdifFields')}</li>
                <li>{t('import.requirementCsvHeaders')}</li>
                <li>{t('import.requirementMerge')}</li>
              </ul>
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="tertiary"
              onPress={() => setIsImportGuideOpen(false)}
            >
              {t('common:button.cancel')}
            </Button>
            <Button
              variant="primary"
              onPress={handleImportGuideConfirm}
            >
              {t('import.pickFile')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>


      {/* 同步配置弹窗 */}
      {operatorCallsign && (
        <SyncConfigModal
          isOpen={isSyncConfigOpen}
          onClose={() => setIsSyncConfigOpen(false)}
          callsign={operatorCallsign}
          initialTab={syncConfigInitialTab}
          onAfterClose={() => {
            refreshSyncProviders(operatorCallsign).catch(() => {});
          }}
        />
      )}

      {/* Sync action iframe modal (for pageId-based actions) */}
      <Modal.Backdrop isOpen={!!actionModal} onOpenChange={(open) => { if (!open) closeSyncPage(); }}>
        <Modal.Container
          placement="center"
          scroll="inside"
          size={actionModal?.size === 'md' ? 'md' : 'lg'}
        >
          <Modal.Dialog className={`max-h-[85vh] overflow-hidden ${actionModal?.size === '3xl' ? 'max-w-3xl' : ''}`}>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>{actionModal?.title}</Modal.Heading>
            </Modal.Header>
            {/* Reserve the scrollbar's width so the auto-sized iframe keeps one width
                whether or not the body scrolls; otherwise its content rewraps,
                changes height and toggles the scrollbar again. */}
            <Modal.Body className="min-h-0 overflow-y-auto p-0 [scrollbar-gutter:stable]">
              {/* `plugin-request-close` bubbles from PluginIframeHost when the iframe calls `tx5dr.requestClose()`. */}
              <div ref={setActionBodyNode}>{actionModal && (
                <PluginIframeHost
                  pluginName={actionModal.pluginName}
                  pageId={actionModal.pageId}
                  params={actionModal.params}
                  minHeight={0}
                />
              )}</div>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      </div>
      </div>
      )}

      <LogbookRecoveryModal
        isOpen={isRecoveryOpen}
        logBookId={effectiveLogBookId}
        status={backupStatus}
        preflight={restorePreflight}
        actionError={recoveryError}
        localBusy={isRecoveryActionBusy}
        onClose={() => {
          setIsRecoveryOpen(false);
          setRestorePreflight(null);
          setRecoveryError(null);
          if (shouldOpenLogbookRecovery(window.location.hash)) {
            window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
          }
        }}
        onRefresh={async () => { await loadBackupStatus(); }}
        onCreateBackup={createBackup}
        onDownloadLatest={() => runRecoveryAction(() => api.downloadLogbookBackup(effectiveLogBookId))}
        onDownloadPreRestore={() => runRecoveryAction(() => api.downloadPreRestore(effectiveLogBookId))}
        onPrepareRestore={prepareRestore}
        onRestore={restoreBackup}
        onRetryUnsaved={retryUnsavedQso}
        onDiscardUnsaved={discardUnsavedQso}
      />
    </div>
    </div>
  );
};

export default LogbookViewer;
