import { TxFaultPanel } from '../components/radio/control/TxFaultPanel';
import { TxReadinessPanel } from '../components/radio/control/TxReadinessPanel';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Button, Popover } from '@heroui/react';
import { useCurrentOperatorId, useOperators } from '../store/radioStore';
import { useAuth } from '../store/authStore';
import { AuthLoginForm } from '../components/auth/AuthLoginForm';
import { RadioControl } from '../components/radio/control/RadioControl';
import { RadioOperatorList } from '../components/radio/operators/RadioOperatorList';
import { MyRelatedFramesTable } from '../components/radio/digital/MyRelatedFramesTable';
import { HorizontalPaneDivider } from '../components/common/HorizontalPaneDivider';
import { ThemeToggle } from '../components/common/ThemeToggle';
import { HEADER_CHIP_CLASS } from '../components/common/headerButton';
import { ClientNotificationButton } from '../components/common/ClientNotificationButton';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChevronDown, faKey, faLock, faRightFromBracket, faUser } from '@fortawesome/free-solid-svg-icons';
import { AutomationSettingsPanel } from '../components/radio/automation/AutomationSettingsPanel';
import { ServerHealthButton } from '../components/system/ServerHealthButton';
import { SettingsButton } from '../components/common/SettingsButton';
import { useTranslation } from 'react-i18next';
import { OPEN_ACCOUNT_SECURITY_MODAL_EVENT } from '../components/app/GlobalModalHost';
import {
  clampRightLayoutSplitPercent,
  clearRightLayoutSplitPercent,
  DEFAULT_RIGHT_LAYOUT_SPLIT_PERCENT,
  getStoredRightLayoutSplitPercent,
  hasStoredRightLayoutSplit,
  isActiveRightLayoutSplitPointer,
  getRightLayoutPaneHeights,
  RIGHT_LAYOUT_SPLIT_DIVIDER_HEIGHT_PX,
  saveRightLayoutSplitPercent,
  shouldPersistRightLayoutSplit,
  shouldStartRightLayoutSplitPointerDrag,
} from './rightLayoutSplitPreferences';

/** The QSO workflow button in auto mode: tints the Button's own colours, so it keeps its hover. */
const AUTO_MODE_BUTTON_CLASS = '[--button-bg:var(--success-soft)] [--button-bg-hover:var(--success-soft-hover)] [--button-bg-pressed:var(--success-soft-hover)]';

export const RightLayout: React.FC = () => {
  const { t } = useTranslation('common');
  const ROLE_LABELS: Record<string, string> = {
    viewer: t('common:role.viewer'),
    operator: t('common:role.operator'),
    admin: t('common:role.admin'),
  };
  const { operators } = useOperators();
  const { currentOperatorId } = useCurrentOperatorId();
  const { state: authState, logout } = useAuth();
  const [selectedMode, setSelectedMode] = useState<string>('auto5');
  const [loginPopoverOpen, setLoginPopoverOpen] = useState(false);
  const [splitPercent, setSplitPercent] = useState(() => getStoredRightLayoutSplitPercent());
  // 用户未拖拽过分割条时保持 main 的经典布局（表格占据剩余空间、操作员区内容自然高度），
  // 仅在用户手动拖拽后切换到固定比例分割模式。
  const [hasCustomSplit, setHasCustomSplit] = useState(() => hasStoredRightLayoutSplit());
  const [workspaceHeight, setWorkspaceHeight] = useState(0);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const splitWorkspaceRef = useRef<HTMLDivElement | null>(null);
  const topPaneRef = useRef<HTMLDivElement | null>(null);
  const pendingAutoConvertRef = useRef<number | null>(null);
  const activeSplitPointerIdRef = useRef<number | null>(null);
  const dragStartYRef = useRef(0);
  const dragStartSplitPercentRef = useRef(DEFAULT_RIGHT_LAYOUT_SPLIT_PERCENT);
  const wasDraggingSplitRef = useRef(false);
  const showAuthenticatedIdentity = Boolean(authState.role) && (Boolean(authState.jwt) || !authState.authEnabled);
  const showLoginEntry = authState.authEnabled && !authState.jwt && authState.isPublicViewer;
  const automationOperatorId = currentOperatorId || operators[0]?.id;

  // 判断是否为自动模式
  const isAutoMode = selectedMode.startsWith('auto');

  // 处理模式选择变化
  const _handleModeChange = (keys: Set<string> | 'all') => {
    if (keys === 'all') return;
    const selectedKey = Array.from(keys)[0] as string;
    setSelectedMode(selectedKey);
  };


  // 处理创建操作员
  const handleCreateOperator = () => {
    window.dispatchEvent(new CustomEvent('openSettingsModal', { detail: { tab: 'operator' } }));
  };

  // 处理打开电台设置（Profile Modal）
  const handleOpenRadioSettings = () => {
    window.dispatchEvent(new Event('openProfileModal'));
  };

  const handleOpenAccountSecurity = useCallback(() => {
    window.dispatchEvent(new Event(OPEN_ACCOUNT_SECURITY_MODAL_EVENT));
  }, []);

  useEffect(() => {
    const measureWorkspace = () => {
      const nextHeight = splitWorkspaceRef.current?.clientHeight ?? 0;
      setWorkspaceHeight((currentHeight) => currentHeight === nextHeight ? currentHeight : nextHeight);
    };

    measureWorkspace();

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
        measureWorkspace();
      });

    if (resizeObserver && splitWorkspaceRef.current) {
      resizeObserver.observe(splitWorkspaceRef.current);
    }

    window.addEventListener('resize', measureWorkspace);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', measureWorkspace);
    };
  }, []);

  useEffect(() => {
    if (!hasCustomSplit) {
      return;
    }

    setSplitPercent((currentSplitPercent) => {
      if (workspaceHeight <= 0) {
        return currentSplitPercent;
      }

      return clampRightLayoutSplitPercent({
        splitPercent: currentSplitPercent,
        containerHeight: workspaceHeight,
      });
    });
  }, [hasCustomSplit, workspaceHeight]);

  const handleSplitPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!shouldStartRightLayoutSplitPointerDrag({
      hasActivePointer: activeSplitPointerIdRef.current !== null,
      isPrimary: event.isPrimary,
      pointerType: event.pointerType,
      button: event.button,
    })) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    activeSplitPointerIdRef.current = event.pointerId;
    dragStartYRef.current = event.clientY;

    // 首次从自适应布局开始拖拽时，按当前实际像素高度换算起始比例；
    // 仅当指针真正移动后才切换为手动模式（pendingAutoConvertRef 在 move 中消费），
    // 避免单击分割条（零位移）就退出自适应并写入 localStorage
    let startSplitPercent = splitPercent;
    if (!hasCustomSplit) {
      const containerHeight = splitWorkspaceRef.current?.clientHeight ?? 0;
      const topPaneHeight = topPaneRef.current?.clientHeight ?? 0;
      // 与 getRightLayoutPaneHeights 保持一致：以扣除分割条后的可用高度为基准换算
      const usableHeight = containerHeight - RIGHT_LAYOUT_SPLIT_DIVIDER_HEIGHT_PX;
      if (usableHeight > 0 && topPaneHeight > 0) {
        startSplitPercent = clampRightLayoutSplitPercent({
          splitPercent: (topPaneHeight / usableHeight) * 100,
          containerHeight,
        });
      }
      pendingAutoConvertRef.current = startSplitPercent;
    }

    dragStartSplitPercentRef.current = startSplitPercent;
    setIsDraggingSplit(true);
  }, [hasCustomSplit, splitPercent]);

  const handleSplitPointerEnd = useCallback((event: PointerEvent) => {
    if (!isActiveRightLayoutSplitPointer(activeSplitPointerIdRef.current, event.pointerId)) {
      return;
    }
    activeSplitPointerIdRef.current = null;
    pendingAutoConvertRef.current = null;
    setIsDraggingSplit(false);
  }, []);

  // 双击分割条：清除持久化的分割比例，恢复自适应（经典）布局
  const handleSplitDividerDoubleClick = useCallback(() => {
    clearRightLayoutSplitPercent();
    setSplitPercent(DEFAULT_RIGHT_LAYOUT_SPLIT_PERCENT);
    setHasCustomSplit(false);
  }, []);

  const handleSplitPointerMove = useCallback((event: PointerEvent) => {
    if (!isActiveRightLayoutSplitPointer(activeSplitPointerIdRef.current, event.pointerId)) {
      return;
    }
    if (event.buttons === 0) {
      handleSplitPointerEnd(event);
      return;
    }
    if (!splitWorkspaceRef.current) {
      return;
    }

    const containerHeight = splitWorkspaceRef.current.clientHeight;
    if (containerHeight <= 0) {
      return;
    }

    // 指针真正移动时才从自适应切换为手动模式（单击不切换）
    if (pendingAutoConvertRef.current !== null) {
      setSplitPercent(pendingAutoConvertRef.current);
      setHasCustomSplit(true);
      pendingAutoConvertRef.current = null;
    }

    const deltaPercent = ((event.clientY - dragStartYRef.current) / containerHeight) * 100;
    setSplitPercent(clampRightLayoutSplitPercent({
      splitPercent: dragStartSplitPercentRef.current + deltaPercent,
      containerHeight,
    }));
  }, [handleSplitPointerEnd]);

  useEffect(() => {
    if (!isDraggingSplit) {
      return;
    }

    document.addEventListener('pointermove', handleSplitPointerMove);
    document.addEventListener('pointerup', handleSplitPointerEnd);
    document.addEventListener('pointercancel', handleSplitPointerEnd);
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';

    return () => {
      document.removeEventListener('pointermove', handleSplitPointerMove);
      document.removeEventListener('pointerup', handleSplitPointerEnd);
      document.removeEventListener('pointercancel', handleSplitPointerEnd);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [handleSplitPointerEnd, handleSplitPointerMove, isDraggingSplit]);

  useEffect(() => {
    const wasDraggingSplit = wasDraggingSplitRef.current;
    wasDraggingSplitRef.current = isDraggingSplit;

    if (!shouldPersistRightLayoutSplit({
      wasDraggingSplit,
      isDraggingSplit,
    })) {
      return;
    }

    // 单击未拖动（未切换手动模式）时不落盘
    if (!hasCustomSplit) {
      return;
    }

    saveRightLayoutSplitPercent(splitPercent);
  }, [isDraggingSplit, hasCustomSplit, splitPercent]);

  const desktopPaneHeights = getRightLayoutPaneHeights({
    splitPercent,
    containerHeight: workspaceHeight,
  });

  return (
    <>
      {isDraggingSplit && (
        <div className="fixed inset-0 z-[9999] cursor-row-resize bg-transparent" />
      )}
      <div className="h-full min-h-0 overflow-hidden flex flex-col">
      {/* 顶部工具栏 */}
      <div
        className="shrink-0 flex justify-between items-center p-1 px-2 md:p-2 md:px-3"
        data-tauri-drag-region="deep"
        style={{
          WebkitAppRegion: 'drag',
        } as React.CSSProperties & { WebkitAppRegion: string }}
      >
        <div></div>
        <div
          className="flex items-center gap-2"
          data-tauri-drag-region="false"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties & { WebkitAppRegion: string }}
        >
          <div className="flex items-center gap-1">
            {/* 通联机制（有操作员时才显示） */}
            {operators.length > 0 && automationOperatorId && (
              <Popover>
                  <Button
                    variant="tertiary"
                    size="sm"
                    className={`${isAutoMode ? AUTO_MODE_BUTTON_CLASS : ''} ${HEADER_CHIP_CLASS} font-mono text-muted`}
                  >
                    <div className="flex items-center gap-1">
                      <div className="w-2 h-2 bg-success rounded-full shrink-0"></div>
                      <span className="truncate">{t('automation.title')}</span>
                      <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-xs -mr-1" />
                    </div>
                  </Button>
                <Popover.Content placement="bottom start" className="overflow-hidden">
                  <Popover.Dialog aria-label={t('automation.title')} className="flex flex-col items-center p-0">
                    <div className="max-h-[min(72vh,calc(100vh-5rem))] overflow-y-auto overscroll-contain px-1 py-1">
                      <AutomationSettingsPanel operatorId={automationOperatorId} />
                    </div>
                  </Popover.Dialog>
                </Popover.Content>
              </Popover>
            )}

            {/* 认证状态 UI */}
            {showAuthenticatedIdentity ? (
                // 已认证：显示用户信息 + 登出
                <Popover>
                    <Button
                      variant="tertiary"
                      size="sm"
                      className={`${HEADER_CHIP_CLASS} text-muted`}
                    >
                      <FontAwesomeIcon icon={faUser} className="text-muted/75 text-xs" />
                      {authState.role === 'admin' ? t('role.admin') : (authState.label || ROLE_LABELS[authState.role || ''] || t('auth.user'))}
                    </Button>
                  <Popover.Content placement="bottom end">
                    <Popover.Dialog
                      aria-label={authState.label || ROLE_LABELS[authState.role || ''] || t('auth.user')}
                      className="flex flex-col items-center p-3 gap-2"
                    >
                      <div className="text-sm font-medium">
                        {authState.label || ROLE_LABELS[authState.role || ''] || t('auth.user')}
                      </div>
                      <div className="text-xs text-muted">{t('auth.role')}: {ROLE_LABELS[authState.role || ''] || authState.role}</div>
                      {authState.authEnabled && authState.jwt && (
                        <>
                          <Button
                            size="sm"
                            variant="tertiary"
                            onPress={handleOpenAccountSecurity}
                          >
                            <FontAwesomeIcon icon={faLock} />
                            {t('auth:accountSecurity.trigger')}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger-soft"
                            onPress={logout}
                            className="mt-1"
                          >
                            <FontAwesomeIcon icon={faRightFromBracket} />
                            {t('auth.logout')}
                          </Button>
                        </>
                      )}
                    </Popover.Dialog>
                  </Popover.Content>
                </Popover>
              ) : showLoginEntry ? (
                // 公开观察者：显示登录入口
                <Popover
                  isOpen={loginPopoverOpen}
                  onOpenChange={setLoginPopoverOpen}
                    >
                      <Button variant="tertiary" size="sm" className={`${HEADER_CHIP_CLASS} text-muted`}>
                      <FontAwesomeIcon icon={faKey} className="text-muted/75 text-xs" />
                      {t('auth.login')}
                    </Button>
                  <Popover.Content placement="bottom end" className="w-80">
                    <Popover.Dialog aria-label={t('auth.login')} className="flex flex-col items-center p-3">
                      <AuthLoginForm
                        compact
                        autoFocus
                        onSuccess={() => setLoginPopoverOpen(false)}
                      />
                    </Popover.Dialog>
                  </Popover.Content>
                </Popover>
              ) : null}
          </div>
          <div className="flex items-center gap-0">
            <ServerHealthButton />
            <ClientNotificationButton />
            <ThemeToggle variant="dropdown" size="sm" />
            <SettingsButton />
          </div>
        </div>
      </div>
      
      {/* 主内容区域（移动端与桌面端统一：自适应默认 + 可拖拽手动分割 + 双击恢复） */}
      <div className="flex-1 p-2 pt-0 md:p-5 md:pt-0 flex flex-col gap-2 md:gap-4 min-h-0 overflow-hidden">
        {/* Reserve space for operator shadows and selection outlines in the shared gutter, keeping card edges aligned. */}
        <div ref={splitWorkspaceRef} className="-mx-2 md:-mx-4 flex-1 min-h-0 overflow-hidden">
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            {hasCustomSplit ? (
              <>
                {/* 手动模式：分割比例即顶栏精确高度；底部容器（操作员区 + RadioControl）占据剩余空间 */}
                {/* 拖拽可整体调整底部容器大小，卡片与 RadioControl 间距由拖拽决定，单个操作员时也可消除 */}
                <div
                  ref={topPaneRef}
                  className="relative z-0 min-h-0 overflow-hidden px-2 md:px-4"
                  style={workspaceHeight > 0 ? { height: `${desktopPaneHeights.topPaneHeightPx}px` } : { height: `${splitPercent}%` }}
                >
                  <MyRelatedFramesTable className="h-full" />
                </div>
                <HorizontalPaneDivider
                  heightPx={RIGHT_LAYOUT_SPLIT_DIVIDER_HEIGHT_PX}
                  isDragging={isDraggingSplit}
                  onPointerDown={handleSplitPointerDown}
                  onDoubleClick={handleSplitDividerDoubleClick}
                  resetHint={t('rightLayout.resetSplitToAuto')}
                />
                <div className="relative z-10 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 md:px-4 pt-2 pb-4 [scrollbar-gutter:stable]">
                  <RadioOperatorList onCreateOperator={handleCreateOperator} />
                </div>
                <div className="relative z-10 shrink-0 px-2 md:px-4">
                  <TxFaultPanel className="mb-2" />
                  <TxReadinessPanel />
                  <RadioControl onOpenRadioSettings={handleOpenRadioSettings} />
                </div>
              </>
            ) : (
              <>
                {/* 默认自适应布局：表格占据剩余空间，底部容器（操作员区 + RadioControl）跟随内容自然高度（上限 70%），同 main 经典行为 */}
                <div ref={topPaneRef} className="relative z-0 flex-1 min-h-0 overflow-hidden px-2 md:px-4">
                  <MyRelatedFramesTable className="h-full" />
                </div>
                <HorizontalPaneDivider
                  heightPx={RIGHT_LAYOUT_SPLIT_DIVIDER_HEIGHT_PX}
                  isDragging={isDraggingSplit}
                  onPointerDown={handleSplitPointerDown}
                  onDoubleClick={handleSplitDividerDoubleClick}
                  resetHint={t('rightLayout.resetSplitToAuto')}
                />
                <div className="relative z-10 shrink-0 min-h-0 max-h-[70%] flex flex-col overflow-hidden">
                  {/* 间距与 main 对齐：分割条 8px + pt-2 8px = 16px（原 gap-4）；pb-4 16px 同理 */}
                  <div className="min-h-0 overflow-y-auto overscroll-contain px-2 md:px-4 pt-2 pb-4 [scrollbar-gutter:stable]">
                    <RadioOperatorList onCreateOperator={handleCreateOperator} />
                  </div>
                  <div className="relative z-10 shrink-0 px-2 md:px-4">
                    <TxFaultPanel className="mb-2" />
                    <TxReadinessPanel />
                    <RadioControl onOpenRadioSettings={handleOpenRadioSettings} />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      </div>
    </>
  );
};
