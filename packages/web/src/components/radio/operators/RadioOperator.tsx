import * as React from 'react';
import { Button, Input, InputGroup, Popover, Spinner, Switch, TextField, Tooltip, type Selection } from "@heroui/react";
import { useOutsidePressDismiss } from "../digital/useOutsidePressDismiss";
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChevronRight, faWandMagicSparkles, faRepeat, faBook, faRotateLeft, faPause, faPlay } from '@fortawesome/free-solid-svg-icons';
import { useConnection, useCurrentOperatorId, useOperators, useRadioModeState, useSlotPacks } from '../../../store/radioStore';
import type { OperatorRuntimeSlot, OperatorStatus, PluginStatus, WSSetOperatorContextMessage } from '@tx5dr/contracts';
import { CycleUtils } from '@tx5dr/core';
import { openLogbookWindow, openPluginPageWindow } from '../../../utils/windowManager';
import { addToast } from '../../../utils/toast';
import { useTranslation } from 'react-i18next';
import { createLogger } from '../../../utils/logger';
import { operatorColorCss, useOperatorColors } from '../../../utils/operatorColors';
import { OperatorPluginPanels } from '../../plugins/OperatorPluginPanels';
import { AutomationSettingsPanel } from '../automation/AutomationSettingsPanel';
import { resolvePluginLabel, resolvePluginLabelWithValues, resolvePluginName } from '../../../utils/pluginLocales';
import {
  getRadioOperatorProgressAnimation,
  shouldRadioOperatorPropsBeEqual,
} from './radioOperatorProgress';
import { applyOperatorContextDraft } from './operatorContextDraft';
import {
  resolveRadioOperatorCurrentTransmissions,
  resolveRadioOperatorCyclePresentation,
  resolveRadioOperatorStateContent,
  resolveSingleControllableStream,
  resolveRadioOperatorStreamPresentations,
  shouldUseParallelQsoPresentation,
} from './radioOperatorPresentation';
import {
  OPERATOR_FORCE_STOP_REQUESTED_EVENT,
  type OperatorForceStopRequestedDetail,
} from '../../../utils/operatorForceStopEvents';
import {
  OPERATOR_SLOT_SHORTCUT_FEEDBACK_EVENT,
  type OperatorSlotShortcutFeedbackDetail,
} from '../../../utils/operatorSlotShortcutFeedbackEvents';
import { pickManualIdleFrequency } from './radioOperatorIdleFrequency';
import { getActiveTransmitControlPlugins, getPausedTransmitControlPlugins } from './radioOperatorAutomation';
import { pluginApi } from '../../../utils/pluginApi';
import { OperatorQueueTable } from './OperatorQueueTable';
import { shouldRenderOperatorQueue } from './operatorQueuePresentation';
import {
  OperatorStateList,
  OperatorStateSelect,
  type OperatorStateChoice,
} from './OperatorStateControl';
import {
  OperatorActionButton,
  OperatorPluginPageActions,
  type OperatorPluginPageActionEntry,
} from './OperatorPluginPageActions';
import { OperatorStrategyActions } from './OperatorStrategyActions';
import { OperatorStrategyAttention, resolveStandaloneActions } from './OperatorStrategyAttention';
import { requestStrategyFrequencyPick } from '../../../utils/strategyFrequencyPick';
import { OperatorTransmissionStack } from './OperatorTransmissionStack';
import { OperatorTransmitIssueIndicator } from './OperatorTransmitIssueIndicator';

const logger = createLogger('RadioOperator');

interface RadioOperatorProps {
  operatorStatus: OperatorStatus;
  pluginStatuses: PluginStatus[];
  pluginPageActions: OperatorPluginPageActionEntry[];
}

type RuntimeSlotContents = Partial<Record<OperatorRuntimeSlot, string>>;

const SLOT_CONTENT_DEBOUNCE_MS = 400;
const SLOT_CONTENT_COOLDOWN_MS = 500;
const AUTO_CALL_LONG_PRESS_MS = 450;
const AUTO_CALL_POPOVER_CLOSE_DELAY_MS = 160;
const OPERATOR_INPUT_GROUP_CLASS = 'h-8 min-h-8 w-full';
const OPERATOR_INPUT_CLASS = 'min-w-0 py-0 text-sm sm:text-sm';

function createRuntimeSlotContents(slots: OperatorStatus['slots']): RuntimeSlotContents {
  if (!slots) {
    return {};
  }

  return {
    TX1: slots.TX1 || '',
    TX2: slots.TX2 || '',
    TX3: slots.TX3 || '',
    TX4: slots.TX4 || '',
    TX5: slots.TX5 || '',
    TX6: slots.TX6 || '',
  };
}

export const RadioOperator: React.FC<RadioOperatorProps> = React.memo(({
  operatorStatus,
  pluginStatuses,
  pluginPageActions,
}) => {
  const { t } = useTranslation('radio');
  const connection = useConnection();
  const radio = useRadioModeState();
  const slotPacks = useSlotPacks();
  const { operators } = useOperators();
  const { currentOperatorId, setCurrentOperatorId } = useCurrentOperatorId();
  const operatorCallsign = operatorStatus.context.myCall || 'N0CALL';
  const operatorColors = useOperatorColors(React.useMemo(() => operators.map(op => op.id), [operators]));
  const operatorColor = operatorColors.get(operatorStatus.id);
  const currentSlotInfo = radio.currentSlotInfo;
  const currentSlotMs = radio.currentMode?.slotMs ?? null;
  const isCurrentTransmitCycle = React.useMemo(() => {
    if (!currentSlotInfo || !currentSlotMs) {
      return false;
    }
    return CycleUtils.isOperatorTransmitCycleFromMs(
      operatorStatus.transmitCycles || [],
      currentSlotInfo.startMs,
      currentSlotMs,
    );
  }, [
    currentSlotInfo?.startMs,
    currentSlotMs,
    JSON.stringify(operatorStatus.transmitCycles || []),
  ]);

  // 判断当前卡片是否被选中
  const isSelected = currentOperatorId === operatorStatus.id;
  const activeTransmitControlPlugins = React.useMemo(
    () => getActiveTransmitControlPlugins(pluginStatuses, operatorStatus.id),
    [operatorStatus.id, pluginStatuses],
  );
  const pausedTransmitControlPlugins = React.useMemo(
    () => getPausedTransmitControlPlugins(pluginStatuses, operatorStatus.id),
    [operatorStatus.id, pluginStatuses],
  );
  const isAutoCallControlActive = activeTransmitControlPlugins.length > 0;
  const isAutoCallControlPaused = !isAutoCallControlActive && pausedTransmitControlPlugins.length > 0;
  const hasAutoCallControlStatus = isAutoCallControlActive || isAutoCallControlPaused;

  // 调试：渲染计数器
  const renderCountRef = React.useRef(0);
  renderCountRef.current++;
  
  // 调试：记录props变化
  const prevOperatorStatusRef = React.useRef(operatorStatus);
  React.useEffect(() => {
    if (prevOperatorStatusRef.current.id === operatorStatus.id) {
      const contextChanged = JSON.stringify(prevOperatorStatusRef.current.context) !== JSON.stringify(operatorStatus.context);
      
      if (contextChanged) {
        logger.debug(`Operator ${operatorStatus.id} render #${renderCountRef.current}`, {
          contextChanged,
          focusedFields: Array.from(focusedFields),
        });
      }
    }
    prevOperatorStatusRef.current = operatorStatus;
  });

  // 本地状态管理
  const [localContext, setLocalContext] = React.useState(() => {
    // 初始化时直接使用operatorStatus的值，不使用默认值
    return {
      myCall: operatorStatus.context.myCall || '',
      myGrid: operatorStatus.context.myGrid || '',
      targetCall: operatorStatus.context.targetCall || '',
      targetGrid: operatorStatus.context.targetGrid || '',
      frequency: operatorStatus.context.frequency, // 频率可选，用于无电台模式设置完整的无线电频率（Hz）
      // Keep unset reports as undefined. FT8 SNR of 0 is valid; defaulting to 0
      // caused QSO logs to record a sentinel "0" (issue #70).
      reportSent: operatorStatus.context.reportSent,
      reportReceived: operatorStatus.context.reportReceived,
    };
  });

  // 报告字段的原始字符串（支持 ""、"-" 等中间态；未设置时显示空而非哨兵 0）
  const [reportSentRaw, setReportSentRaw] = React.useState(() =>
    operatorStatus.context.reportSent === undefined || operatorStatus.context.reportSent === null
      ? ''
      : operatorStatus.context.reportSent.toString()
  );

  // 频率字段的原始字符串（支持编辑中间态，失焦时 clamp）
  const [frequencyRaw, setFrequencyRaw] = React.useState(() =>
    (operatorStatus.context.frequency ?? 1500).toString()
  );

  // 时隙内容的本地草稿。展开区 Input 编辑时，服务端推送会先进入缓冲，避免覆盖光标与中间态。
  const [localSlotContents, setLocalSlotContents] = React.useState<RuntimeSlotContents>(() =>
    createRuntimeSlotContents(operatorStatus.slots)
  );

  // 展开/收起时隙内容的状态
  const [isSlotContentExpanded, setIsSlotContentExpanded] = React.useState(false);
  const [expandedStreamId, setExpandedStreamId] = React.useState<string | null>(null);
  const [shortcutSelectHighlightToken, setShortcutSelectHighlightToken] = React.useState<number | null>(null);
  const shortcutHighlightTokenRef = React.useRef(0);
  const expandedContentRef = React.useRef<HTMLDivElement | null>(null);
  const pttAnchorRef = React.useRef<HTMLDivElement | null>(null);
  const pttPopoverDialogRef = React.useRef<HTMLElement | null>(null);
  const [expandedContentHeight, setExpandedContentHeight] = React.useState(0);
  
  // 本地发射周期状态（用于乐观更新）
  const [localTransmitCycles, setLocalTransmitCycles] = React.useState<number[]>(() => {
    return operatorStatus.transmitCycles || [0];
  });
  
  // 防抖定时器ref
  const debounceTimerRef = React.useRef<NodeJS.Timeout | null>(null);
  const slotDebounceTimersRef = React.useRef<Partial<Record<OperatorRuntimeSlot, ReturnType<typeof setTimeout>>>>({});
  const slotCooldownTimersRef = React.useRef<Partial<Record<OperatorRuntimeSlot, ReturnType<typeof setTimeout>>>>({});

  // 正在聚焦编辑的字段集合 — 聚焦期间服务端推送不会覆盖这些字段
  const [focusedFields, setFocusedFields] = React.useState<Set<string>>(new Set());
  const [focusedSlotFields, setFocusedSlotFields] = React.useState<Set<OperatorRuntimeSlot>>(new Set());

  // 冷却中的字段集合 — 失焦后短暂保护期，期间缓冲服务端推送
  const [cooldownFields, setCooldownFields] = React.useState<Set<string>>(new Set());
  const [cooldownSlotFields, setCooldownSlotFields] = React.useState<Set<OperatorRuntimeSlot>>(new Set());

  // 冷却期缓冲区：存储冷却期间服务端推送的最新值
  const cooldownBufferRef = React.useRef<Record<string, string | number | undefined>>({});
  const cooldownSlotBufferRef = React.useRef<RuntimeSlotContents>({});

  // localContext ref，供回调函数读取最新值
  const localContextRef = React.useRef(localContext);
  localContextRef.current = localContext;
  const localSlotContentsRef = React.useRef(localSlotContents);
  localSlotContentsRef.current = localSlotContents;

  // 立即停止发射Popover状态
  const [isForceStopPopoverOpen, setIsForceStopPopoverOpen] = React.useState(false);
  const [isAutoCallPopoverOpen, setIsAutoCallPopoverOpen] = React.useState(false);
  const [isAutoCallPopoverExpanded, setIsAutoCallPopoverExpanded] = React.useState(false);
  const [isUpdatingAutoCallPause, setIsUpdatingAutoCallPause] = React.useState(false);
  // 用户已点击"立即停止"后，防止 Popover 被自动重新打开（等待服务端确认）
  const hasRequestedForceStopRef = React.useRef(false);
  const autoCallLongPressTimerRef = React.useRef<number | null>(null);
  const autoCallPopoverCloseTimerRef = React.useRef<number | null>(null);
  const suppressNextPttToggleRef = React.useRef(false);

  // 清除强制停止请求标记：
  // - isInActivePTT 变 false（服务端确认停止）
  // - isTransmitting 变 true（用户重新开启发射开关）
  React.useEffect(() => {
    if (!operatorStatus.isInActivePTT || operatorStatus.isTransmitting) {
      hasRequestedForceStopRef.current = false;
    }
  }, [operatorStatus.isInActivePTT, operatorStatus.isTransmitting]);

  React.useEffect(() => {
    const handleShortcutForceStop = (event: Event) => {
      const detail = (event as CustomEvent<OperatorForceStopRequestedDetail>).detail;
      if (detail?.operatorId !== operatorStatus.id) return;
      hasRequestedForceStopRef.current = true;
      setIsForceStopPopoverOpen(false);
    };

    window.addEventListener(OPERATOR_FORCE_STOP_REQUESTED_EVENT, handleShortcutForceStop);
    return () => window.removeEventListener(OPERATOR_FORCE_STOP_REQUESTED_EVENT, handleShortcutForceStop);
  }, [operatorStatus.id]);

  React.useEffect(() => {
    const handleShortcutSlotFeedback = (event: Event) => {
      const detail = (event as CustomEvent<OperatorSlotShortcutFeedbackDetail>).detail;
      if (detail?.operatorId !== operatorStatus.id) return;
      shortcutHighlightTokenRef.current += 1;
      setShortcutSelectHighlightToken(shortcutHighlightTokenRef.current);
    };

    window.addEventListener(OPERATOR_SLOT_SHORTCUT_FEEDBACK_EVENT, handleShortcutSlotFeedback);
    return () => window.removeEventListener(OPERATOR_SLOT_SHORTCUT_FEEDBACK_EVENT, handleShortcutSlotFeedback);
  }, [operatorStatus.id]);

  React.useLayoutEffect(() => {
    const element = expandedContentRef.current;
    if (!element) {
      return;
    }

    const syncExpandedHeight = () => {
      setExpandedContentHeight(element.scrollHeight);
    };

    syncExpandedHeight();

    const observer = new ResizeObserver(() => {
      syncExpandedHeight();
    });
    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  // 判断是否显示立即停止发射Popover
  // 条件：当前操作员已关闭发射开关，但其音频仍在被实际播放
  const shouldShowForceStopPopover = React.useCallback(() => {
    // 已请求停止，等待服务端确认
    if (hasRequestedForceStopRef.current) {
      return false;
    }

    // 1. 当前操作员已关闭发射开关
    if (operatorStatus.isTransmitting) {
      return false;
    }

    // 2. 该操作员的音频正在被实际播放（PTT中）
    if (!operatorStatus.isInActivePTT) {
      return false;
    }

    return true;
  }, [
    operatorStatus.isTransmitting,
    operatorStatus.isInActivePTT,
  ]);

  // 监听状态变化，自动打开/关闭Popover
  React.useEffect(() => {
    const shouldShow = shouldShowForceStopPopover();
    if (shouldShow && !isForceStopPopoverOpen) {
      logger.debug('Auto-opening force stop popover');
      setIsAutoCallPopoverOpen(false);
      setIsForceStopPopoverOpen(true);
    } else if (!shouldShow && isForceStopPopoverOpen) {
      logger.debug('Auto-closing force stop popover');
      setIsForceStopPopoverOpen(false);
    }
  }, [shouldShowForceStopPopover, isForceStopPopoverOpen]);

  const clearAutoCallLongPressTimer = React.useCallback(() => {
    if (autoCallLongPressTimerRef.current) {
      window.clearTimeout(autoCallLongPressTimerRef.current);
      autoCallLongPressTimerRef.current = null;
    }
  }, []);

  const cancelAutoCallPopoverClose = React.useCallback(() => {
    if (autoCallPopoverCloseTimerRef.current) {
      window.clearTimeout(autoCallPopoverCloseTimerRef.current);
      autoCallPopoverCloseTimerRef.current = null;
    }
  }, []);

  const openAutoCallPopover = React.useCallback((expanded = false) => {
    if (!hasAutoCallControlStatus || shouldShowForceStopPopover()) {
      return;
    }
    cancelAutoCallPopoverClose();
    setIsAutoCallPopoverExpanded(expanded);
    setIsAutoCallPopoverOpen(true);
  }, [cancelAutoCallPopoverClose, hasAutoCallControlStatus, shouldShowForceStopPopover]);

  const scheduleAutoCallPopoverClose = React.useCallback(() => {
    cancelAutoCallPopoverClose();
    autoCallPopoverCloseTimerRef.current = window.setTimeout(() => {
      setIsAutoCallPopoverOpen(false);
      setIsAutoCallPopoverExpanded(false);
      autoCallPopoverCloseTimerRef.current = null;
    }, AUTO_CALL_POPOVER_CLOSE_DELAY_MS);
  }, [cancelAutoCallPopoverClose]);

  React.useEffect(() => () => {
    clearAutoCallLongPressTimer();
    cancelAutoCallPopoverClose();
  }, [cancelAutoCallPopoverClose, clearAutoCallLongPressTimer]);

  React.useEffect(() => {
    if (!hasAutoCallControlStatus) {
      setIsAutoCallPopoverOpen(false);
      setIsAutoCallPopoverExpanded(false);
    }
  }, [hasAutoCallControlStatus]);

  // 同步服务端状态到本地
  // - 聚焦中的字段：保留本地值（用户正在输入）
  // - 冷却中的字段：写入缓冲区（不直接更新 UI，等冷却结束再应用）
  // - 其他字段：直接用服务端值
  React.useEffect(() => {
    if (operatorStatus.context && operatorStatus.context.myCall) {
      const serverCtx = operatorStatus.context;
      const fields = ['myCall', 'myGrid', 'targetCall', 'targetGrid', 'frequency', 'reportSent'] as const;
      const serverMap: Record<string, string | number | undefined> = {
        myCall: serverCtx.myCall || '',
        myGrid: serverCtx.myGrid || '',
        targetCall: serverCtx.targetCall || '',
        targetGrid: serverCtx.targetGrid || '',
        frequency: serverCtx.frequency ?? 0,
        reportSent: serverCtx.reportSent,
      };

      // 冷却中的字段：更新缓冲区
      for (const field of fields) {
        if (cooldownFields.has(field)) {
          cooldownBufferRef.current[field] = serverMap[field];
        }
      }

      setLocalContext(prevContext => {
        const newContext = { ...prevContext };
        for (const field of fields) {
          if (focusedFields.has(field) || cooldownFields.has(field)) {
            // 聚焦或冷却中 → 保留本地值
            continue;
          }
          (newContext as Record<string, string | number | undefined>)[field] = serverMap[field];
        }

        const hasChanged = fields.some(f =>
          (prevContext as Record<string, unknown>)[f] !== (newContext as Record<string, unknown>)[f]
        );

        // 同步原始字符串显示（仅非聚焦/冷却时）
        if (!focusedFields.has('reportSent') && !cooldownFields.has('reportSent')) {
          const newVal = newContext.reportSent === undefined || newContext.reportSent === null
            ? ''
            : newContext.reportSent.toString();
          if (reportSentRaw !== newVal) {
            setReportSentRaw(newVal);
          }
        }
        if (!focusedFields.has('frequency') && !cooldownFields.has('frequency')) {
          const newVal = (newContext.frequency ?? 1500).toString();
          if (frequencyRaw !== newVal) {
            setFrequencyRaw(newVal);
          }
        }

        return hasChanged ? newContext : prevContext;
      });
    }
  }, [operatorStatus.context, focusedFields, cooldownFields, reportSentRaw, frequencyRaw]);

  // 同步服务端时隙内容到本地草稿
  // - 聚焦中的 slot：保留用户正在输入的内容
  // - 冷却中的 slot：只缓冲服务端最新值，等冷却结束再应用
  // - 其他 slot：直接跟随服务端
  React.useEffect(() => {
    const serverSlots = createRuntimeSlotContents(operatorStatus.slots);
    const slotKeys = new Set<OperatorRuntimeSlot>([
      ...(Object.keys(serverSlots) as OperatorRuntimeSlot[]),
      ...(Object.keys(localSlotContentsRef.current) as OperatorRuntimeSlot[]),
    ]);

    for (const slot of slotKeys) {
      if (cooldownSlotFields.has(slot)) {
        cooldownSlotBufferRef.current[slot] = serverSlots[slot] || '';
      }
    }

    setLocalSlotContents(prevSlots => {
      const nextSlots = { ...prevSlots };
      let hasChanged = false;

      for (const slot of slotKeys) {
        if (focusedSlotFields.has(slot) || cooldownSlotFields.has(slot)) {
          continue;
        }

        const nextContent = serverSlots[slot] || '';
        if (nextSlots[slot] !== nextContent) {
          nextSlots[slot] = nextContent;
          hasChanged = true;
        }
      }

      return hasChanged ? nextSlots : prevSlots;
    });
  }, [operatorStatus.slots, focusedSlotFields, cooldownSlotFields]);

  // 同步服务端transmitCycles到本地状态
  React.useEffect(() => {
    if (operatorStatus.transmitCycles) {
      setLocalTransmitCycles(operatorStatus.transmitCycles);
    }
  }, [operatorStatus.transmitCycles]);

  // 组件卸载时清理定时器
  React.useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      for (const timer of Object.values(slotDebounceTimersRef.current)) {
        if (timer) {
          clearTimeout(timer);
        }
      }
      for (const timer of Object.values(slotCooldownTimersRef.current)) {
        if (timer) {
          clearTimeout(timer);
        }
      }
    };
  }, []);

  const setOperatorContext = React.useCallback((context: WSSetOperatorContextMessage['data']['context']) => {
    connection.state.radioService?.setOperatorContext(operatorStatus.id, context);
  }, [connection.state.radioService, operatorStatus.id]);

  const setOperatorRuntimeState = React.useCallback((state: OperatorRuntimeSlot) => {
    connection.state.radioService?.setOperatorRuntimeState(operatorStatus.id, state);
  }, [connection.state.radioService, operatorStatus.id]);

  const setOperatorStreamState = React.useCallback((
    streamId: string,
    stateId: string,
    expectedLifecycleEpoch: number,
  ) => {
    connection.state.radioService?.setOperatorStreamState(
      operatorStatus.id,
      streamId,
      stateId,
      expectedLifecycleEpoch,
    );
  }, [connection.state.radioService, operatorStatus.id]);

  const setOperatorRuntimeSlotContent = React.useCallback((slot: OperatorRuntimeSlot, content: string) => {
    connection.state.radioService?.setOperatorRuntimeSlotContent(operatorStatus.id, slot, content);
  }, [connection.state.radioService, operatorStatus.id]);

  const setOperatorTransmitCycles = React.useCallback((transmitCycles: number[]) => {
    connection.state.radioService?.setOperatorTransmitCycles(operatorStatus.id, transmitCycles);
  }, [connection.state.radioService, operatorStatus.id]);

  // 发送 localContext 到服务端
  const doSendContext = React.useCallback((ctx: typeof localContext) => {
    setOperatorContext({
      myCall: ctx.myCall,
      myGrid: ctx.myGrid,
      targetCallsign: ctx.targetCall,
      targetGrid: ctx.targetGrid,
      frequency: ctx.frequency,
      // Only send reportSent when explicitly set. Never echo a UI default for
      // reportReceived — that field is driven by FT8 exchanges on the server.
      ...(typeof ctx.reportSent === 'number' && Number.isFinite(ctx.reportSent)
        ? { reportSent: ctx.reportSent }
        : ctx.reportSent === null
          ? { reportSent: null }
          : {}),
    });
  }, [setOperatorContext]);

  // 处理上下文更新（用户每次击键）
  const handleContextUpdate = (field: string, value: string | number | null) => {
    const newContext = applyOperatorContextDraft(
      localContextRef,
      setLocalContext,
      { [field]: value },
    );

    // 重置防抖
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      doSendContext(newContext);
    }, 400);
  };

  // 输入框聚焦：标记字段为受保护状态
  const handleInputFocus = React.useCallback((field: string) => {
    setFocusedFields(prev => {
      if (prev.has(field)) return prev;
      const next = new Set(prev);
      next.add(field);
      return next;
    });
  }, []);

  // 输入框失焦：立即提交，进入冷却期
  const handleInputBlur = React.useCallback((field: string) => {
    // 取消防抖，立即发送
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    doSendContext(localContextRef.current);

    // 从聚焦集合移出，转入冷却集合
    setFocusedFields(prev => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
    setCooldownFields(prev => {
      const next = new Set(prev);
      next.add(field);
      return next;
    });

    // 500ms 冷却结束：将缓冲区数据应用到 UI
    setTimeout(() => {
      setCooldownFields(prev => {
        if (!prev.has(field)) return prev;
        const next = new Set(prev);
        next.delete(field);
        return next;
      });
      // 应用缓冲区中该字段的值（如果有）
      const bufferedValue = cooldownBufferRef.current[field];
      if (bufferedValue !== undefined) {
        setLocalContext(prev => {
          if ((prev as Record<string, unknown>)[field] === bufferedValue) return prev;
          return { ...prev, [field]: bufferedValue };
        });
        // 同步原始字符串显示
        if (field === 'reportSent') {
          setReportSentRaw(
            typeof bufferedValue === 'number' ? bufferedValue.toString() : '',
          );
        } else if (field === 'frequency') {
          setFrequencyRaw(bufferedValue.toString());
        }
        delete cooldownBufferRef.current[field];
      }
    }, 500);
  }, [doSendContext]);

  // Enter 键：触发 blur → 自动走 handleInputBlur 逻辑
  const handleInputKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    }
  }, []);

  // 处理时隙内容变化
  const handleSlotContentChange = React.useCallback((slot: OperatorRuntimeSlot, content: string) => {
    setLocalSlotContents(prevSlots => (
      prevSlots[slot] === content ? prevSlots : { ...prevSlots, [slot]: content }
    ));

    const existingTimer = slotDebounceTimersRef.current[slot];
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    slotDebounceTimersRef.current[slot] = setTimeout(() => {
      setOperatorRuntimeSlotContent(slot, content);
      delete slotDebounceTimersRef.current[slot];
    }, SLOT_CONTENT_DEBOUNCE_MS);
  }, [setOperatorRuntimeSlotContent]);

  const handleSlotContentFocus = React.useCallback((slot: OperatorRuntimeSlot) => {
    const cooldownTimer = slotCooldownTimersRef.current[slot];
    if (cooldownTimer) {
      clearTimeout(cooldownTimer);
      delete slotCooldownTimersRef.current[slot];
    }
    delete cooldownSlotBufferRef.current[slot];

    setCooldownSlotFields(prev => {
      if (!prev.has(slot)) return prev;
      const next = new Set(prev);
      next.delete(slot);
      return next;
    });
    setFocusedSlotFields(prev => {
      if (prev.has(slot)) return prev;
      const next = new Set(prev);
      next.add(slot);
      return next;
    });
  }, []);

  const handleSlotContentBlur = React.useCallback((slot: OperatorRuntimeSlot) => {
    const pendingTimer = slotDebounceTimersRef.current[slot];
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      delete slotDebounceTimersRef.current[slot];
    }

    const content = localSlotContentsRef.current[slot] || '';
    setOperatorRuntimeSlotContent(slot, content);

    setFocusedSlotFields(prev => {
      if (!prev.has(slot)) return prev;
      const next = new Set(prev);
      next.delete(slot);
      return next;
    });
    setCooldownSlotFields(prev => {
      const next = new Set(prev);
      next.add(slot);
      return next;
    });

    const existingCooldownTimer = slotCooldownTimersRef.current[slot];
    if (existingCooldownTimer) {
      clearTimeout(existingCooldownTimer);
    }

    slotCooldownTimersRef.current[slot] = setTimeout(() => {
      setCooldownSlotFields(prev => {
        if (!prev.has(slot)) return prev;
        const next = new Set(prev);
        next.delete(slot);
        return next;
      });

      const bufferedContent = cooldownSlotBufferRef.current[slot];
      if (bufferedContent !== undefined) {
        setLocalSlotContents(prevSlots => (
          prevSlots[slot] === bufferedContent ? prevSlots : { ...prevSlots, [slot]: bufferedContent }
        ));
        delete cooldownSlotBufferRef.current[slot];
      }
      delete slotCooldownTimersRef.current[slot];
    }, SLOT_CONTENT_COOLDOWN_MS);
  }, [setOperatorRuntimeSlotContent]);

  // 处理快速状态切换
  const handleQuickStateChange = (slot: OperatorRuntimeSlot) => {
    setOperatorRuntimeState(slot);
  };

  // 获取当前发射周期设置
  const _getCurrentTransmitCycle = () => {
    const transmitCycles = operatorStatus.transmitCycles || [0];
    
    if (transmitCycles.length === 0) {
      return 'none';
    } else if (transmitCycles.length === 2 && transmitCycles.includes(0) && transmitCycles.includes(1)) {
      return 'both';
    } else if (transmitCycles.includes(0) && transmitCycles.includes(1)) {
      return 'both';
    } else if (transmitCycles.includes(0)) {
      return '0';
    } else if (transmitCycles.includes(1)) {
      return '1';
    } else {
      return 'none';
    }
  };

  // 处理发射周期变化
  const _handleTransmitCycleChange = (keys: Selection) => {
    const selectedKey = Array.from(keys as Set<string>)[0];
    let transmitCycles: number[] = [];
    
    switch (selectedKey) {
      case 'none':
        transmitCycles = [];
        break;
      case '0':
        transmitCycles = [0];
        break;
      case '1':
        transmitCycles = [1];
        break;
      case 'both':
        transmitCycles = [0, 1];
        break;
      default:
        transmitCycles = [0];
    }
    
    setOperatorTransmitCycles(transmitCycles);
  };

  const cyclePresentation = resolveRadioOperatorCyclePresentation(
    operatorStatus,
    currentSlotInfo,
    isCurrentTransmitCycle,
  );
  const currentTransmissions = resolveRadioOperatorCurrentTransmissions(operatorStatus);
  const streamPresentations = resolveRadioOperatorStreamPresentations(operatorStatus);
  const runtimeActions = operatorStatus.runtime?.actions ?? [];
  const runtimeAttentions = operatorStatus.runtime?.attentions ?? [];
  const standaloneRuntimeActions = resolveStandaloneActions(runtimeAttentions, runtimeActions);
  const currentTransmissionLineCount = currentTransmissions.filter((transmission) => Boolean(transmission.text)).length;
  const usesStackedHeaderLayout = cyclePresentation.isTransmit && currentTransmissionLineCount > 1;
  const activeStrategyStatus = pluginStatuses.find((plugin) => plugin.name === operatorStatus.strategy.name);
  const transmitGate = operatorStatus.runtime?.transmitGate;
  const configuredStreamCount = operatorStatus.runtime?.queue?.maxActiveStreams;
  const usesParallelQsoPresentation = shouldUseParallelQsoPresentation(
    configuredStreamCount,
    activeStrategyStatus?.strategyFeatures?.parallelTargetQueue === 1,
  );
  const streamStateChoices = React.useCallback((stream: typeof streamPresentations[number]): OperatorStateChoice[] => (
    (stream.stateOptions ?? []).map((option) => ({
      id: option.id,
      label: resolvePluginLabel(option.label ?? option.id, operatorStatus.strategy.name),
      content: option.transmitText,
    }))
  ), [operatorStatus.strategy.name]);
  const strategyLabel = React.useCallback(
    (value: string) => resolvePluginLabel(value, operatorStatus.strategy.name),
    [operatorStatus.strategy.name],
  );
  const strategyText = React.useCallback(
    (value: string, params?: Record<string, string | number>) => (
      resolvePluginLabelWithValues(value, operatorStatus.strategy.name, params)
    ),
    [operatorStatus.strategy.name],
  );
  const notifiedAttentionIdsRef = React.useRef(new Set<string>());
  React.useEffect(() => {
    const current = new Set((operatorStatus.runtime?.attentions ?? []).map((attention) => attention.id));
    for (const attention of operatorStatus.runtime?.attentions ?? []) {
      if (!attention.notify || notifiedAttentionIdsRef.current.has(attention.id)) continue;
      addToast({
        title: strategyText(attention.title, attention.params),
        description: attention.description ? strategyText(attention.description, attention.params) : undefined,
        color: attention.tone === 'danger' ? 'danger'
          : attention.tone === 'warning' ? 'warning'
            : attention.tone === 'success' ? 'success' : 'primary',
      });
    }
    notifiedAttentionIdsRef.current = current;
  }, [operatorStatus.runtime?.attentions, strategyText]);
  const invokeStrategyAction = React.useCallback((
    target: import('@tx5dr/contracts').StrategyActionTarget,
    action: import('@tx5dr/contracts').StrategyActionDescriptor,
    payload?: unknown,
  ) => {
    connection.state.radioService?.invokeOperatorStrategyAction(
      operatorStatus.id,
      target,
      action.id,
      payload,
    );
  }, [connection.state.radioService, operatorStatus.id]);
  const navigateStrategyAction = React.useCallback((
    action: import('@tx5dr/contracts').StrategyActionDescriptor,
  ) => {
    const pageId = action.navigation?.kind === 'plugin-page' ? action.navigation.pageId : undefined;
    const page = pageId ? activeStrategyStatus?.ui?.pages?.find((candidate) => candidate.id === pageId) : undefined;
    if (!page || page.resourceBinding !== 'operator') return;
    openPluginPageWindow({
      pluginName: operatorStatus.strategy.name,
      pageId: page.id,
      operatorId: operatorStatus.id,
    });
  }, [activeStrategyStatus?.ui?.pages, operatorStatus.id, operatorStatus.strategy.name]);
  const singleStateStream = resolveSingleControllableStream(streamPresentations, configuredStreamCount);
  const singleStateCanResetToCQ = singleStateStream?.stateOptions?.some((option) => option.id === 'TX6') === true;
  const legacyStateChoices: OperatorStateChoice[] = operatorStatus.strategy.availableSlots.map((slot) => ({
    id: slot,
    label: slot,
    content: resolveRadioOperatorStateContent(
      operatorStatus,
      slot,
      localSlotContents[slot as OperatorRuntimeSlot] ?? operatorStatus.slots?.[slot as OperatorRuntimeSlot],
    ),
  }));
  const resetLegacyStateToCQ = React.useCallback(() => {
    setOperatorContext({
      targetCallsign: '',
      targetGrid: '',
      reportSent: null,
      reportReceived: null,
    });
    setOperatorRuntimeState('TX6');
  }, [setOperatorContext, setOperatorRuntimeState]);
  const resetSingleStreamToCQ = React.useCallback(() => {
    if (!singleStateStream || singleStateStream.qsoLifecycleEpoch === undefined) return;
    setOperatorStreamState(
      singleStateStream.streamId,
      'TX6',
      singleStateStream.qsoLifecycleEpoch,
    );
  }, [
    setOperatorStreamState,
    singleStateStream,
  ]);
  const resetToCqButton = (onReset: () => void) => (
    <Tooltip delay={0}>
      <Button
        size="sm"
        variant="ghost"
        isIconOnly
        onPress={onReset}
        className="h-auto p-2 min-w-0 w-auto"
        aria-label={t('operator.resetToCQ')}
        isDisabled={!connection.state.isConnected}
      >
        <FontAwesomeIcon icon={faRotateLeft} className="text-muted/75" />
      </Button>
      <Tooltip.Content placement="top" offset={6}>{t('operator.resetToCQ')}</Tooltip.Content>
    </Tooltip>
  );
  const singleStreamDetailPanel = singleStateStream?.currentState
      && singleStateStream.qsoLifecycleEpoch !== undefined ? (
    <div className="overflow-hidden rounded-lg bg-surface-secondary text-xs">
      <OperatorStateList
        choices={streamStateChoices(singleStateStream)}
        currentState={singleStateStream.currentState}
        onSelect={(stateId) => setOperatorStreamState(
          singleStateStream.streamId,
          stateId,
          singleStateStream.qsoLifecycleEpoch!,
        )}
        disabled={!connection.state.isConnected}
        selectLabel={(choice) => t('operator.switchToState', { state: choice.label })}
      />
      {(singleStateStream.attentions ?? []).map((attention) => (
        <OperatorStrategyAttention
          key={attention.id}
          attention={attention}
          actions={singleStateStream.actions ?? []}
          resolveText={strategyText}
          className="mx-2 mb-1"
          onInvoke={(action, payload) => invokeStrategyAction({
            kind: 'stream',
            streamId: singleStateStream.streamId,
            lifecycleEpoch: singleStateStream.qsoLifecycleEpoch!,
          }, action, payload)}
          onNavigate={navigateStrategyAction}
          onRequestSpectrumPick={(action) => requestStrategyFrequencyPick({
            operatorId: operatorStatus.id,
            target: {
              kind: 'stream',
              streamId: singleStateStream.streamId,
              lifecycleEpoch: singleStateStream.qsoLifecycleEpoch!,
            },
            actionId: action.id,
          })}
        />
      ))}
      {resolveStandaloneActions(
        singleStateStream.attentions ?? [],
        singleStateStream.actions ?? [],
      ).length > 0 && (
        <div className="border-t border-separator px-2 py-1.5">
          <OperatorStrategyActions
            actions={resolveStandaloneActions(
              singleStateStream.attentions ?? [],
              singleStateStream.actions ?? [],
            )}
            resolveLabel={strategyLabel}
            onInvoke={(action, payload) => invokeStrategyAction({
              kind: 'stream',
              streamId: singleStateStream.streamId,
              lifecycleEpoch: singleStateStream.qsoLifecycleEpoch!,
            }, action, payload)}
            onNavigate={navigateStrategyAction}
            onRequestSpectrumPick={(action) => requestStrategyFrequencyPick({
              operatorId: operatorStatus.id,
              target: {
                kind: 'stream',
                streamId: singleStateStream.streamId,
                lifecycleEpoch: singleStateStream.qsoLifecycleEpoch!,
              },
              actionId: action.id,
            })}
          />
        </div>
      )}
    </div>
  ) : null;

  React.useEffect(() => {
    if (singleStateStream || !expandedStreamId
        || !streamPresentations.some((stream) => stream.streamId === expandedStreamId)) {
      setExpandedStreamId(null);
    }
  }, [expandedStreamId, singleStateStream?.streamId, streamPresentations]);

  // 处理立即停止发射：移除当前操作员的音频并重混音
  const handleForceStop = () => {
    if (connection.state.radioService) {
      hasRequestedForceStopRef.current = true;
      connection.state.radioService.removeOperatorFromTransmission(operatorStatus.id);
      setIsForceStopPopoverOpen(false);
    }
  };

  // 进度条动画由全局 slotStart 驱动，operatorStatusUpdate 不会重置周期进度。
  const progressAnimation = React.useMemo((): React.CSSProperties => {
    return getRadioOperatorProgressAnimation(
      currentSlotInfo,
      currentSlotMs,
    );
  }, [
    currentSlotInfo?.id,
    currentSlotMs,
  ]);

  // 选择空闲频率
  const pickIdleFrequency = () => {
    const mode = radio.currentMode;
    if (!mode) {
      addToast({
        title: t('operator.cannotPickFreq'),
        description: t('operator.cannotPickFreqDesc'),
        color: 'warning'
      });
      return;
    }

    const transmitCycles = localTransmitCycles && localTransmitCycles.length > 0 ? localTransmitCycles : [0];

    const candidates = [...(slotPacks.state.slotPacks || [])]
      .filter(sp => {
        const cycleMatch = CycleUtils.isOperatorTransmitCycleFromMs(transmitCycles, sp.startMs, mode.slotMs);
        return cycleMatch && sp.frames && sp.frames.length > 0;
      })
      .sort((a, b) => b.endMs - a.endMs);

    if (candidates.length === 0) {
      addToast({
        title: t('operator.noSlot'),
        description: t('operator.noSlotDesc'),
        color: 'warning'
      });
      return;
    }

    const midFreq = pickManualIdleFrequency({
      slotPacks: slotPacks.state.slotPacks || [],
      operators,
      operatorId: operatorStatus.id,
      transmitCycles,
      slotMs: mode.slotMs,
    });

    if (typeof midFreq !== 'number' || !Number.isFinite(midFreq)) {
      addToast({
        title: t('operator.calcFailed'),
        description: t('operator.calcFailedDesc'),
        color: 'danger'
      });
      return;
    }

    // 按钮触发：立即更新本地 + 立即发送 + 冷却保护
    const clampedFreq = Math.max(1, Math.min(3000, midFreq));
    setFrequencyRaw(clampedFreq.toString());
    const newContext = { ...localContext, frequency: clampedFreq };
    setLocalContext(newContext);
    // 取消防抖，立即发送
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    doSendContext(newContext);
    // 进入冷却保护，防止服务端旧值覆盖
    delete cooldownBufferRef.current['frequency'];
    setCooldownFields(prev => {
      const next = new Set(prev);
      next.add('frequency');
      return next;
    });
    setTimeout(() => {
      setCooldownFields(prev => {
        if (!prev.has('frequency')) return prev;
        const next = new Set(prev);
        next.delete('frequency');
        return next;
      });
      const buffered = cooldownBufferRef.current['frequency'];
      if (buffered !== undefined) {
        setLocalContext(prev => {
          if (prev.frequency === buffered) return prev;
          return { ...prev, frequency: buffered as number };
        });
        setFrequencyRaw(buffered.toString());
        delete cooldownBufferRef.current['frequency'];
      }
    }, 500);
    addToast({
      title: t('operator.freqSelected'),
      description: `${midFreq} Hz`,
      color: 'success'
    });
  };

  const activeAutoCallPluginNames = activeTransmitControlPlugins
    .slice(0, 3)
    .map((plugin) => resolvePluginName(plugin.name, plugin.name));
  const activeAutoCallExtraCount = Math.max(0, activeTransmitControlPlugins.length - activeAutoCallPluginNames.length);
  const pausedAutoCallPluginNames = pausedTransmitControlPlugins
    .slice(0, 3)
    .map((plugin) => resolvePluginName(plugin.name, plugin.name));
  const pausedAutoCallExtraCount = Math.max(0, pausedTransmitControlPlugins.length - pausedAutoCallPluginNames.length);
  const autoCallPauseActionLabel = isAutoCallControlPaused
    ? t('operator.resumeAllAutoCall', 'Resume all auto-call')
    : t('operator.pauseAllAutoCall', 'Pause all auto-call');
  const isPttPopoverOpen = isForceStopPopoverOpen || isAutoCallPopoverOpen;
  const pttStatusWrapperClassName = 'inline-flex rounded-full';
  const pttSwitchControlClassName = hasAutoCallControlStatus
    ? (isAutoCallControlActive ? 'auto-call-ptt-breath' : 'auto-call-ptt-paused')
    : undefined;

  const handlePauseAllAutoCall = React.useCallback(async () => {
    setIsUpdatingAutoCallPause(true);
    try {
      await pluginApi.pauseOperatorTransmitControlPlugins(operatorStatus.id);
    } catch (err) {
      logger.error('Failed to pause operator auto-call plugins', err);
      addToast({
        title: t('operator.autoCallPauseFailed', 'Failed to pause auto-call'),
        description: err instanceof Error ? err.message : undefined,
        color: 'danger',
      });
    } finally {
      setIsUpdatingAutoCallPause(false);
    }
  }, [operatorStatus.id, t]);

  const handleResumeAllAutoCall = React.useCallback(async () => {
    setIsUpdatingAutoCallPause(true);
    try {
      await pluginApi.resumeOperatorTransmitControlPlugins(operatorStatus.id);
    } catch (err) {
      logger.error('Failed to resume operator auto-call plugins', err);
      addToast({
        title: t('operator.autoCallResumeFailed', 'Failed to resume auto-call'),
        description: err instanceof Error ? err.message : undefined,
        color: 'danger',
      });
    } finally {
      setIsUpdatingAutoCallPause(false);
    }
  }, [operatorStatus.id, t]);

  const handlePttPopoverOpenChange = (open: boolean) => {
    if (open) {
      return;
    }

    setIsForceStopPopoverOpen(false);
    setIsAutoCallPopoverOpen(false);
    setIsAutoCallPopoverExpanded(false);
  };

  // The PTT popover is non-modal (hover-driven); restore v2's "press outside closes".
  useOutsidePressDismiss(isPttPopoverOpen, [pttAnchorRef, pttPopoverDialogRef], () => {
    setIsForceStopPopoverOpen(false);
    setIsAutoCallPopoverOpen(false);
    setIsAutoCallPopoverExpanded(false);
  });

  const handlePttPointerDown = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse' || !hasAutoCallControlStatus || shouldShowForceStopPopover()) {
      return;
    }

    clearAutoCallLongPressTimer();
    autoCallLongPressTimerRef.current = window.setTimeout(() => {
      suppressNextPttToggleRef.current = true;
      openAutoCallPopover(false);
      autoCallLongPressTimerRef.current = null;
    }, AUTO_CALL_LONG_PRESS_MS);
  };

  const handlePttPointerEnd = () => {
    clearAutoCallLongPressTimer();
  };

  const handlePttValueChange = (isSelected: boolean) => {
    if (suppressNextPttToggleRef.current) {
      suppressNextPttToggleRef.current = false;
      return;
    }

    logger.debug('Switch value changed:', { isSelected, operatorId: operatorStatus.id });
    if (connection.state.radioService) {
      if (isSelected) {
        connection.state.radioService.startOperator(operatorStatus.id);
      } else {
        logger.debug('Switch off, checking if force stop popover needed');
        connection.state.radioService.stopOperator(operatorStatus.id);
      }
    }
  };

  return (
    <div 
      className="radio-operator-card relative border border-border dark:border-border/60 rounded-2xl overflow-hidden transition-all duration-300 ease-in-out cursor-default select-none"
      style={{
        transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
        boxShadow: `0 0 0 2px ${operators.length > 1 && currentOperatorId === operatorStatus.id ? 'rgba(255, 166, 0, 0.5)' : 'transparent'}, var(--radio-operator-shadow)`
      }}
      onClick={() => {
        setCurrentOperatorId(operatorStatus.id);
      }}
    >
      {/* 上半部分 - 进度条背景 */}
      <div
        className={`relative px-4 ${usesStackedHeaderLayout ? 'py-2' : 'h-12 py-4'}`}
        style={usesStackedHeaderLayout
          ? { minHeight: `${Math.max(48, currentTransmissionLineCount * 14 + 16)}px` }
          : undefined}
      >
        {/* 进度条颜色层 - 仅在解码时显示 */}
        {radio.isDecoding && (
          <div
            className="absolute inset-0 transition-colors duration-200"
            style={{ backgroundColor: cyclePresentation.progressColor }}
          />
        )}
        {/* 进度条遮罩层 - 仅在解码时显示 */}
        {radio.isDecoding && (
          <div
            key={currentSlotInfo?.id ?? 'idle'}
            className="absolute inset-0 progress-bar-mask"
            style={progressAnimation}
          />
        )}
        <div className="relative flex items-center justify-between h-full">
          {/* The operator's colour on the live map; only shown with several operators. */}
          {operatorColor && (
            <span
              aria-hidden="true"
              className="mr-2 h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: operatorColorCss(operatorColor) }}
            />
          )}
          {/* 左侧 - 发射内容或监听状态 */}
          <div className="min-w-0 flex-1">
            {(() => {
              // 未在解码时，显示操作员呼号
              if (!radio.isDecoding) {
                return (
                  <div className="text-foreground opacity-65 font-bold text-lg">
                    {operatorCallsign}
                  </div>
                );
              }

              // 解码中但无全局周期信息
              if (!currentSlotInfo) {
                return (
                  <div className="text-foreground opacity-65 font-bold text-lg">
                    {t('operator.listening', { callsign: operatorCallsign })}
                  </div>
                );
              }

              if (cyclePresentation.isTransmit && cyclePresentation.transmitIssue) {
                return (
                  <div className="flex min-w-0 items-center gap-1.5">
                    <OperatorTransmitIssueIndicator issue={cyclePresentation.transmitIssue} />
                    <div className="min-w-0 flex-1">
                      <OperatorTransmissionStack
                        transmissions={currentTransmissions}
                        fallbackText={cyclePresentation.transmitContent || t('operator.preparingTx')}
                        variant="header"
                        tone="warning"
                      />
                    </div>
                  </div>
                );
              }

              return cyclePresentation.isTransmit ? (
                <OperatorTransmissionStack
                  transmissions={currentTransmissions}
                  fallbackText={cyclePresentation.transmitContent || t('operator.preparingTx')}
                  variant="header"
                />
              ) : (
                <div className="text-foreground opacity-65 font-bold font-mono text-lg">
                  {t('operator.listening', { callsign: operatorCallsign })}
                </div>
              );
            })()}
          </div>
          
          {/* 右侧 - 操作员页面入口和发射开关 */}
          {operatorStatus.qsoPersistence && operatorStatus.qsoPersistence.state !== 'idle' && (
            <div role="status" className="max-w-64 text-xs text-warning-soft-foreground dark:text-warning">
              {t(`operator.qsoPersistence.${operatorStatus.qsoPersistence.state}`, {
                count: operatorStatus.qsoPersistence.pendingCount,
              })}
            </div>
          )}
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex min-w-0 max-w-[52vw] items-center gap-1 overflow-x-auto sm:max-w-md">
              <OperatorActionButton
                icon={faBook}
                label={t('operator.log')}
                onPress={() => openLogbookWindow({
                  operatorId: operatorStatus.id,
                  logBookId: operatorStatus.context.myCall,
                })}
              />
              <OperatorPluginPageActions
                entries={pluginPageActions}
                operatorId={operatorStatus.id}
              />
            </div>
            <span className="text-sm text-muted">{t('control.ptt')}</span>
          {/*
            The PTT wrapper only anchors the popover below: it opens on hover,
            long press or server state, never on a press. It stays outside the
            Popover root so the Switch does not pick up the trigger's press
            handlers, and is passed to Popover.Content as `triggerRef`.
          */}
            <div
              ref={pttAnchorRef}
              className={pttStatusWrapperClassName}
              onMouseEnter={() => openAutoCallPopover(false)}
              onMouseLeave={scheduleAutoCallPopoverClose}
              onFocus={() => openAutoCallPopover(false)}
              onPointerDown={handlePttPointerDown}
              onPointerUp={handlePttPointerEnd}
              onPointerCancel={handlePttPointerEnd}
              onPointerLeave={handlePttPointerEnd}
              onContextMenu={(event) => {
                if (hasAutoCallControlStatus) {
                  event.preventDefault();
                }
              }}
              title={hasAutoCallControlStatus
                ? (isAutoCallControlPaused
                  ? t('operator.autoCallPausedTitle', 'Auto-call is paused')
                  : t('operator.autoCallStatus', 'Auto-call enabled'))
                : undefined}
            >
              <Switch
                isSelected={operatorStatus.isTransmitting}
                onChange={handlePttValueChange}
                size="sm"
                className="[--switch-control-bg-checked:var(--danger)] [--switch-control-bg-checked-hover:var(--danger-hover)]"
                isDisabled={!connection.state.isConnected || (!operatorStatus.isTransmitting && Boolean(transmitGate))}
                aria-label={t('operator.toggleTx')}
              >
                <Switch.Content>
                  <Switch.Control
                    className={pttSwitchControlClassName}
                    title={transmitGate ? strategyLabel(transmitGate.reason) : undefined}
                  >
                    <Switch.Thumb />
                  </Switch.Control>
                </Switch.Content>
              </Switch>
            </div>
            <Popover
              isOpen={isPttPopoverOpen}
              onOpenChange={handlePttPopoverOpenChange}
            >
              <Popover.Content
                triggerRef={pttAnchorRef}
                placement="top"
                offset={10}
                // Hover-driven: keep the page interactive and do not trap focus.
                isNonModal
                className="overflow-hidden p-0"
                onMouseEnter={cancelAutoCallPopoverClose}
                onMouseLeave={scheduleAutoCallPopoverClose}
              >
                <Popover.Dialog ref={pttPopoverDialogRef} aria-label={t('operator.toggleTx')} className="p-0 outline-none">
                {isForceStopPopoverOpen ? (
                  <div className="px-3 py-2">
                    <Button
                      size="sm"
                      variant="danger"
                      onPress={handleForceStop}
                      fullWidth
                    >
                      {t('operator.forceStop')}
                    </Button>
                  </div>
                ) : (
                  <div className="w-[260px] p-2">
                    <div className={isAutoCallControlPaused
                      ? 'relative rounded-lg border border-warning/70 bg-warning-soft/70 px-3 py-2 pr-11 text-warning-soft-foreground dark:border-[#f7b34d]/70 dark:bg-[#241b10] dark:text-[#ffe4b5]'
                      : 'relative rounded-lg border border-danger/60 bg-danger-soft/70 px-3 py-2 pr-11 text-danger-soft-foreground dark:border-[#ff6f9f]/70 dark:bg-[#21151b] dark:text-[#ffd6e2]'
                    }>
                      <Tooltip delay={0}>
                        <Button
                          isIconOnly
                          size="sm"
                          variant={isAutoCallControlPaused ? 'tertiary' : 'danger-soft'}
                          className={`absolute right-2 top-2 h-7 w-7 min-w-7 rounded-full ${
                            isAutoCallControlPaused ? 'bg-warning-soft text-warning-soft-foreground' : ''
                          }`}
                          isPending={isUpdatingAutoCallPause}
                          aria-label={autoCallPauseActionLabel}
                          onPress={() => {
                            void (isAutoCallControlPaused ? handleResumeAllAutoCall() : handlePauseAllAutoCall());
                          }}
                        >
                          {isUpdatingAutoCallPause ? (
                            <Spinner size="sm" color="current" />
                          ) : (
                            <FontAwesomeIcon
                              icon={isAutoCallControlPaused ? faPlay : faPause}
                              className="text-[11px]"
                            />
                          )}
                        </Button>
                        <Tooltip.Content placement="left" offset={6}>{autoCallPauseActionLabel}</Tooltip.Content>
                      </Tooltip>
                      <div className={isAutoCallControlPaused
                        ? 'text-xs font-semibold dark:!text-[#ffbd59]'
                        : 'text-xs font-semibold dark:!text-[#ff8fb2]'
                      }>
                        {isAutoCallControlPaused
                          ? t('operator.autoCallPausedTitle', 'Auto-call is paused')
                          : t('operator.autoCallEnabledTitle', 'Auto-call is enabled')}
                      </div>
                      <div className={isAutoCallControlPaused
                        ? 'mt-1 whitespace-nowrap text-[11px] leading-4 text-warning-soft-foreground/80 dark:!text-[#ffe4b5]'
                        : 'mt-1 whitespace-nowrap text-[11px] leading-4 text-danger-soft-foreground/80 dark:!text-[#ffd6e2]'
                      }>
                        {isAutoCallControlPaused
                          ? t('operator.autoCallPausedDesc', {
                            count: pausedTransmitControlPlugins.length,
                            defaultValue: `${pausedTransmitControlPlugins.length} auto-call plugin(s) paused.`,
                          })
                          : t('operator.autoCallEnabledDesc', {
                            count: activeTransmitControlPlugins.length,
                            defaultValue: `${activeTransmitControlPlugins.length} auto-call plugin(s) can control PTT.`,
                          })}
                      </div>
                      {(isAutoCallControlPaused ? pausedAutoCallPluginNames : activeAutoCallPluginNames).length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {(isAutoCallControlPaused ? pausedAutoCallPluginNames : activeAutoCallPluginNames).map((name) => (
                            <span key={name} className={isAutoCallControlPaused
                              ? 'rounded-full bg-warning/10 px-2 py-0.5 text-[10px] font-medium text-warning-soft-foreground dark:bg-[#f7b34d]/18 dark:!text-[#ffd186]'
                              : 'rounded-full bg-danger/10 px-2 py-0.5 text-[10px] font-medium text-danger-soft-foreground dark:bg-[#ff6f9f]/20 dark:!text-[#ffb8cd]'
                            }>
                              {name}
                            </span>
                          ))}
                          {(isAutoCallControlPaused ? pausedAutoCallExtraCount : activeAutoCallExtraCount) > 0 && (
                            <span className={isAutoCallControlPaused
                              ? 'rounded-full bg-warning/10 px-2 py-0.5 text-[10px] font-medium text-warning-soft-foreground dark:bg-[#f7b34d]/18 dark:!text-[#ffd186]'
                              : 'rounded-full bg-danger/10 px-2 py-0.5 text-[10px] font-medium text-danger-soft-foreground dark:bg-[#ff6f9f]/20 dark:!text-[#ffb8cd]'
                            }>
                              +{isAutoCallControlPaused ? pausedAutoCallExtraCount : activeAutoCallExtraCount}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    {!isAutoCallPopoverExpanded ? (
                      <Button
                        size="sm"
                        variant={isAutoCallControlPaused ? 'tertiary' : 'danger-soft'}
                        className={`mt-2 h-8 w-full justify-center text-xs ${
                          isAutoCallControlPaused ? 'bg-warning-soft text-warning-soft-foreground' : ''
                        }`}
                        onPress={() => setIsAutoCallPopoverExpanded(true)}
                      >
                        {t('operator.expandAutoCallControls', 'Expand auto-call controls')}
                      </Button>
                    ) : (
                      <div className="mt-2 max-h-[min(72vh,calc(100vh-5rem))] overflow-y-auto overflow-x-hidden overscroll-contain">
                        <AutomationSettingsPanel
                          operatorId={operatorStatus.id}
                          filter="transmit-control"
                          className="w-full"
                          paddingClassName="p-0"
                        />
                      </div>
                    )}
                  </div>
                )}
                </Popover.Dialog>
              </Popover.Content>
            </Popover>
          </div>
        </div>
      </div>
      
      {/* 分割线 - 随下半部分一起显示/隐藏 */}
      <div
        className={`border-border dark:border-border/60 transition-opacity duration-[250ms] ${
          isSelected ? 'border-t opacity-100' : 'border-t-0 opacity-0'
        }`}
        style={{
          transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)'
        }}
      ></div>

      {/* 下半部分 - 带展开/收起动画 */}
      <div
        className={`overflow-hidden transition-all duration-[250ms] ${
          isSelected ? 'opacity-100' : 'opacity-0'
        }`}
        style={{
          maxHeight: isSelected ? `${Math.max(expandedContentHeight, 1)}px` : '0px',
          transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
        }}
      >
        <div ref={expandedContentRef} className="flex flex-col gap-2 p-4">
        {/* 第一行 - 发射周期和发射槽位选择 */}
        <div className="flex min-w-0 gap-2 -my-1">
          <div className="flex shrink-0 items-center gap-0">
            <span className="hidden text-muted text-sm sm:inline">
              <span>{t('operator.txCycle')}:</span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="h-auto p-1 min-w-0 bg-transparent hover:bg-surface-secondary px-2 rounded-md"
              isDisabled={!connection.state.isConnected}
              aria-label={t('operator.toggleTxCycle')}
              onPress={() => {
                // 获取当前本地设置的发射周期
                const currentTransmitCycles = localTransmitCycles;
                let newTransmitCycles: number[] = [];
                
                // 根据当前设置切换到另一种周期
                if (currentTransmitCycles.includes(0) && !currentTransmitCycles.includes(1)) {
                  // 当前设置为偶数周期，切换到奇数周期
                  newTransmitCycles = [1];
                } else {
                  // 当前设置为奇数周期或其他情况，切换到偶数周期
                  newTransmitCycles = [0];
                }
                
                // 立即更新本地状态（乐观更新）
                setLocalTransmitCycles(newTransmitCycles);
                
                // 发送到服务端
                setOperatorTransmitCycles(newTransmitCycles);
              }}
            >
              <div className="flex items-center gap-1">
                {(() => {
                  // 使用本地发射周期状态
                  const transmitCycles = localTransmitCycles;
                  const mode = radio.currentMode;
                  let displayText = "";
                  let dotColor = "#9CA3AF";
                  
                  // 根据用户设置的发射周期决定显示内容
                  if (transmitCycles.includes(0) && !transmitCycles.includes(1)) {
                    // 只在偶数周期发射
                    if (mode?.name === 'FT8') {
                      displayText = "00/30";
                    } else {
                      displayText = t('operator.evenCycle');
                    }
                    dotColor = "#5EC56F"; // 绿色
                  } else if (transmitCycles.includes(1) && !transmitCycles.includes(0)) {
                    // 只在奇数周期发射
                    if (mode?.name === 'FT8') {
                      displayText = "15/45";
                    } else {
                      displayText = t('operator.oddCycle');
                    }
                    dotColor = "#FFCD94"; // 黄色
                  } else {
                    // 默认显示偶数周期
                    if (mode?.name === 'FT8') {
                      displayText = "00/30";
                    } else {
                      displayText = t('operator.evenCycle');
                    }
                    dotColor = "#5EC56F";
                  }
                  
                  return (
                    <>
                      <div 
                        className="w-2 h-2 rounded-full" 
                        style={{ backgroundColor: dotColor }}
                      ></div>
                      <span className="text-sm font-mono text-foreground">{displayText}</span>
                      <FontAwesomeIcon icon={faRepeat} className="ml-1 text-muted/75 text-xs" />
                    </>
                  );
                })()}
              </div>
            </Button>
          </div>
          
          {usesParallelQsoPresentation ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-2 px-2 text-sm"
              aria-label={t('operator.transmitStreams')}
            >
              <span className="shrink-0 text-muted">
                {t('operator.transmitStreamsCount', { count: streamPresentations.length })}
              </span>
              <OperatorTransmissionStack
                transmissions={currentTransmissions}
                fallbackText={t('operator.noCurrentTransmission')}
                variant="detail"
              />
            </div>
          ) : singleStateStream && singleStateStream.currentState
              && singleStateStream.qsoLifecycleEpoch !== undefined ? (
              <div className="flex min-w-0 flex-1 items-center gap-0 px-2">
                <OperatorStateSelect
                  choices={streamStateChoices(singleStateStream)}
                  currentState={singleStateStream.currentState}
                  onSelect={(stateId) => setOperatorStreamState(
                    singleStateStream.streamId,
                    stateId,
                    singleStateStream.qsoLifecycleEpoch!,
                  )}
                  disabled={!connection.state.isConnected}
                  ariaLabel={t('operator.selectStreamState', { callsign: singleStateStream.targetCallsign ?? '' })}
                  standardSingleQso
                />
                {singleStateStream.currentState !== 'TX6'
                  && singleStateCanResetToCQ
                  && resetToCqButton(resetSingleStreamToCQ)}
              </div>
          ) : (
          <div className="flex items-center gap-0">
            <OperatorStateSelect
              key={`slot-select-${shortcutSelectHighlightToken ?? 'idle'}`}
              choices={legacyStateChoices}
              currentState={operatorStatus.currentSlot || 'TX6'}
              onSelect={(stateId) => setOperatorRuntimeState(stateId as OperatorRuntimeSlot)}
              disabled={!connection.state.isConnected}
              ariaLabel={t('operator.selectSlot')}
              standardSingleQso
              highlighted={Boolean(shortcutSelectHighlightToken)}
            />

            {/* 重置按钮 - 仅在非TX6状态下显示 */}
            {operatorStatus.currentSlot !== 'TX6' && resetToCqButton(resetLegacyStateToCQ)}
          </div>
          )}
        </div>
        
        {/* 第二行 - Context输入和展开按钮 */}
        <div className="flex gap-3 items-end">
          <TextField
            value={localContext.targetCall}
            onChange={(value) => handleContextUpdate('targetCall', value)}
            onFocus={() => handleInputFocus('targetCall')}
            onBlur={() => handleInputBlur('targetCall')}
            onKeyDown={handleInputKeyDown}
            isDisabled={!connection.state.isConnected}
            className="min-w-0 flex-1"
            aria-label={t('operator.targetCallsign')}
          >
            <InputGroup variant="secondary" className={OPERATOR_INPUT_GROUP_CLASS}>
              <InputGroup.Prefix className="hidden pl-2.5 pr-0 sm:flex">
                <span className="text-sm text-muted whitespace-nowrap">{t('operator.target')}</span>
                <div className="w-px h-4 bg-separator mx-2"></div>
              </InputGroup.Prefix>
              <InputGroup.Input className={OPERATOR_INPUT_CLASS} placeholder={t('operator.target')} />
            </InputGroup>
          </TextField>
          <TextField
            value={reportSentRaw}
            onChange={(raw) => {
              // 只允许可选负号 + 数字
              if (raw !== '' && raw !== '-' && !/^-?\d+$/.test(raw)) return;
              setReportSentRaw(raw);
              // 中间态（空或单独负号）只更新显示，不触发防抖上报
              const num = parseInt(raw);
              if (!isNaN(num)) {
                handleContextUpdate('reportSent', num);
              }
            }}
            onFocus={() => handleInputFocus('reportSent')}
            onBlur={() => {
              // 失焦时修正中间态：空输入表示清除，不再写入哨兵 0
              const num = parseInt(reportSentRaw);
              if (isNaN(num)) {
                setReportSentRaw('');
                handleContextUpdate('reportSent', null);
              }
              handleInputBlur('reportSent');
            }}
            onKeyDown={handleInputKeyDown}
            isDisabled={!connection.state.isConnected}
            className="min-w-0 flex-1"
            aria-label={t('operator.txReport')}
          >
            <InputGroup variant="secondary" className={OPERATOR_INPUT_GROUP_CLASS}>
              <InputGroup.Prefix className="hidden pl-2.5 pr-0 sm:flex">
                <span className="text-sm text-muted whitespace-nowrap">{t('operator.report')}</span>
                <div className="w-px h-4 bg-separator mx-2"></div>
              </InputGroup.Prefix>
              <InputGroup.Input className={OPERATOR_INPUT_CLASS} placeholder={t('operator.report')} />
            </InputGroup>
          </TextField>
          <TextField
            value={frequencyRaw}
            onChange={(raw) => {
              // 只允许正整数
              if (raw !== '' && !/^\d+$/.test(raw)) return;
              setFrequencyRaw(raw);
              const num = parseInt(raw);
              if (!isNaN(num) && num > 0) {
                handleContextUpdate('frequency', num);
              }
            }}
            onFocus={() => handleInputFocus('frequency')}
            onBlur={() => {
              // 失焦时校验并 clamp
              let num = parseInt(frequencyRaw);
              if (isNaN(num) || num < 1) num = 1;
              if (num > 3000) num = 3000;
              setFrequencyRaw(num.toString());
              handleContextUpdate('frequency', num);
              handleInputBlur('frequency');
            }}
            onKeyDown={handleInputKeyDown}
            isDisabled={!connection.state.isConnected}
            className="min-w-0 flex-1"
            aria-label={t('control.frequency')}
          >
            <InputGroup variant="secondary" className={OPERATOR_INPUT_GROUP_CLASS}>
              <InputGroup.Prefix className="hidden pl-2.5 pr-0 sm:flex">
                <span className="text-sm text-muted whitespace-nowrap">{t('control.frequency')}</span>
                <div className="w-px h-4 bg-separator mx-2"></div>
              </InputGroup.Prefix>
              <InputGroup.Input className={OPERATOR_INPUT_CLASS} placeholder={t('control.frequency')} />
              <InputGroup.Suffix className="pl-0 pr-1">
                <Tooltip delay={0}>
                  <Button
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    className="min-w-0 h-6 w-6 rounded-sm text-muted/75 hover:text-foreground"
                    onPress={pickIdleFrequency}
                    isDisabled={!connection.state.isConnected}
                    aria-label={t('operator.autoFrequency')}
                  >
                    <FontAwesomeIcon icon={faWandMagicSparkles} />
                  </Button>
                  <Tooltip.Content placement="top" offset={6}>{t('operator.autoPickFreq')}</Tooltip.Content>
                </Tooltip>
              </InputGroup.Suffix>
            </InputGroup>
          </TextField>
          
          {/* 展开/收起按钮 */}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => setIsSlotContentExpanded(!isSlotContentExpanded)}
            className="text-muted/75 text-sm min-w-0 px-1 sm:px-3 transition-all duration-200 hover:bg-surface-secondary"
            style={{
              transitionTimingFunction: 'cubic-bezier(0.4, 0, 0.2, 1)'
            }}
            aria-label={isSlotContentExpanded ? t('operator.collapse') : t('operator.expand')}
          >
            <span 
              className={`transition-transform duration-300 ${isSlotContentExpanded ? 'rotate-180' : 'rotate-0'}`}
              style={{
                transitionTimingFunction: 'cubic-bezier(0.34, 1.56, 0.64, 1)'
              }}
            >
              ▼
            </span>
            <span className="hidden sm:inline">
              {isSlotContentExpanded ? t('operator.collapse') : t('operator.expand')}
            </span>
          </Button>
        </div>

        {standaloneRuntimeActions.length > 0 && (
          <div className="rounded-md bg-default px-2 py-1.5">
            <OperatorStrategyActions
              actions={standaloneRuntimeActions}
              resolveLabel={strategyLabel}
              onInvoke={(action, payload) => invokeStrategyAction({ kind: 'runtime' }, action, payload)}
              onNavigate={navigateStrategyAction}
            />
          </div>
        )}

        {runtimeAttentions.length > 0 && (
          <div className="space-y-1">
            {runtimeAttentions.map((attention) => (
              <OperatorStrategyAttention
                key={attention.id}
                attention={attention}
                actions={runtimeActions}
                resolveText={strategyText}
                onInvoke={(action, payload) => invokeStrategyAction({ kind: 'runtime' }, action, payload)}
                onNavigate={navigateStrategyAction}
              />
            ))}
          </div>
        )}

        {shouldRenderOperatorQueue(operatorStatus, pluginStatuses) && (
          <OperatorQueueTable operatorId={operatorStatus.id} queue={operatorStatus.runtime.queue} />
        )}
        
        {/* 时隙内容（展开时显示） */}
        <div 
          className={`overflow-y-auto overflow-x-hidden transition-all duration-[400ms] ${
            isSlotContentExpanded ? 'max-h-[min(420px,55vh)] opacity-100' : 'max-h-0 opacity-0 -mb-3'
          }`}
          style={{
            transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)'
          }}
        >
          {usesParallelQsoPresentation ? (
            <div
              role="list"
              aria-label={t('operator.transmitStreams')}
              className="overflow-hidden rounded-lg bg-surface-secondary text-xs"
            >
              <div className="flex h-6 items-center justify-between bg-default-hover/70 px-3 text-[10px] font-medium text-muted">
                <span>{t('operator.transmitStreams')}</span>
                <span>{t('operator.transmitStreamsCount', { count: streamPresentations.length })}</span>
              </div>
              {streamPresentations.length === 0 ? (
                <div className="flex h-16 items-center justify-center px-3 text-center text-muted/75">
                  {t('operator.noTransmitStreams')}
                </div>
              ) : streamPresentations.map((stream, streamIndex) => {
                const metadata = [
                  stream.targetCallsign,
                  stream.audioFrequencyHz === undefined ? undefined : `${Math.round(stream.audioFrequencyHz)} Hz`,
                ].filter((value): value is string => Boolean(value));
                const stateChoices = streamStateChoices(stream);
                const canControlState = stateChoices.length > 0
                  && stream.currentState !== undefined
                  && stream.qsoLifecycleEpoch !== undefined;
                const isStreamExpanded = canControlState && expandedStreamId === stream.streamId;
                const currentStateLabel = stateChoices.find((choice) => choice.id === stream.currentState)?.label
                  ?? (stream.currentState ? strategyLabel(stream.currentState) : undefined);
                return (
                  <div
                    key={stream.streamId}
                    role="listitem"
                    className="border-b border-separator last:border-b-0"
                  >
                    <div className="px-3 py-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="shrink-0 font-medium text-muted"
                          title={stream.streamId}
                        >
                          {t('operator.transmitStreamLabel', { index: streamIndex + 1 })}
                        </span>
                        {currentStateLabel && (
                          <span className="min-w-0 truncate text-muted" title={currentStateLabel}>
                            {currentStateLabel}
                          </span>
                        )}
                        {metadata.length > 0 && (
                          <span className="ml-auto min-w-0 truncate text-right text-[10px] text-muted/75" title={metadata.join(' · ')}>
                            {metadata.join(' · ')}
                          </span>
                        )}
                        {canControlState && (
                          <Tooltip delay={0}>
                            <Button
                              isIconOnly
                              size="sm"
                              variant="ghost"
                              className="h-6 w-6 min-w-6 text-muted/75"
                              onPress={() => setExpandedStreamId(isStreamExpanded ? null : stream.streamId)}
                              aria-label={isStreamExpanded ? t('operator.collapseStreamStates') : t('operator.expandStreamStates')}
                            >
                              <FontAwesomeIcon
                                icon={faChevronRight}
                                className={`text-[9px] transition-transform duration-200 ${isStreamExpanded ? 'rotate-90' : ''}`}
                              />
                            </Button>
                            <Tooltip.Content placement="top" offset={4}>
                              {isStreamExpanded ? t('operator.collapseStreamStates') : t('operator.expandStreamStates')}
                            </Tooltip.Content>
                          </Tooltip>
                        )}
                      </div>
                      <div
                        className={`mt-1 truncate font-mono text-sm ${
                          stream.text ? 'text-foreground' : 'text-muted/75'
                        }`}
                        title={stream.text || t('operator.noCurrentTransmission')}
                      >
                        {stream.text || t('operator.noCurrentTransmission')}
                      </div>
                      {stream.completion && (
                        <div className="mt-1 text-[10px] text-muted">
                          {stream.completion.label ? strategyLabel(stream.completion.label) : stream.completion.state}
                        </div>
                      )}
                      {(stream.attentions ?? []).map((attention) => (
                        <OperatorStrategyAttention
                          key={attention.id}
                          attention={attention}
                          actions={stream.actions ?? []}
                          resolveText={strategyText}
                          className="mt-1"
                          onInvoke={(action, payload) => invokeStrategyAction({
                            kind: 'stream',
                            streamId: stream.streamId,
                            lifecycleEpoch: stream.qsoLifecycleEpoch!,
                          }, action, payload)}
                          onNavigate={navigateStrategyAction}
                          onRequestSpectrumPick={(action) => requestStrategyFrequencyPick({
                            operatorId: operatorStatus.id,
                            target: {
                              kind: 'stream',
                              streamId: stream.streamId,
                              lifecycleEpoch: stream.qsoLifecycleEpoch!,
                            },
                            actionId: action.id,
                          })}
                        />
                      ))}
                      {resolveStandaloneActions(stream.attentions ?? [], stream.actions ?? []).length > 0
                          && stream.qsoLifecycleEpoch !== undefined && (
                        <div className="mt-1.5">
                          <OperatorStrategyActions
                            compact
                            actions={resolveStandaloneActions(stream.attentions ?? [], stream.actions ?? [])}
                            resolveLabel={strategyLabel}
                            onInvoke={(action, payload) => invokeStrategyAction({
                              kind: 'stream',
                              streamId: stream.streamId,
                              lifecycleEpoch: stream.qsoLifecycleEpoch!,
                            }, action, payload)}
                            onNavigate={navigateStrategyAction}
                            onRequestSpectrumPick={(action) => requestStrategyFrequencyPick({
                              operatorId: operatorStatus.id,
                              target: {
                                kind: 'stream',
                                streamId: stream.streamId,
                                lifecycleEpoch: stream.qsoLifecycleEpoch!,
                              },
                              actionId: action.id,
                            })}
                          />
                        </div>
                      )}
                    </div>
                    {isStreamExpanded && stream.currentState && stream.qsoLifecycleEpoch !== undefined && (
                      <div className="border-t border-separator bg-default/70">
                        <OperatorStateList
                          compact
                          choices={stateChoices}
                          currentState={stream.currentState}
                          onSelect={(stateId) => setOperatorStreamState(
                            stream.streamId,
                            stateId,
                            stream.qsoLifecycleEpoch!,
                          )}
                          disabled={!connection.state.isConnected}
                          selectLabel={(choice) => t('operator.switchToState', { state: choice.label })}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : singleStreamDetailPanel ? singleStreamDetailPanel : operatorStatus.slots ? (
            <div className="overflow-hidden rounded-lg bg-surface-secondary text-xs">
              <OperatorStateList
                choices={legacyStateChoices}
                currentState={operatorStatus.currentSlot ?? 'TX6'}
                onSelect={(stateId) => handleQuickStateChange(stateId as OperatorRuntimeSlot)}
                disabled={!connection.state.isConnected}
                selectLabel={(choice) => t('operator.switchToSlot', { slot: choice.label })}
                renderContent={(choice) => {
                  const runtimeSlot = choice.id as OperatorRuntimeSlot;
                  return (
                    <TextField
                      value={localSlotContents[runtimeSlot] ?? choice.content ?? ''}
                      onFocus={() => handleSlotContentFocus(runtimeSlot)}
                      onBlur={() => handleSlotContentBlur(runtimeSlot)}
                      onKeyDown={handleInputKeyDown}
                      onChange={(value) => handleSlotContentChange(runtimeSlot, value)}
                      className="text-sm"
                      isDisabled={!connection.state.isConnected}
                      aria-label={t('operator.slotContent', { slot: runtimeSlot })}
                    >
                      <Input
                        className="h-7 min-h-7 w-full py-0 font-mono text-sm shadow-none sm:text-sm"
                        placeholder={t('operator.emptySlot')}
                      />
                    </TextField>
                  );
                }}
              />
            </div>
          ) : null}
        </div>

        {isSelected && <OperatorPluginPanels operatorId={operatorStatus.id} />}
        </div>
      </div>
    </div>
  );
}, (prevProps, nextProps) => (
  shouldRadioOperatorPropsBeEqual(prevProps.operatorStatus, nextProps.operatorStatus)
  && prevProps.pluginStatuses === nextProps.pluginStatuses
  && prevProps.pluginPageActions === nextProps.pluginPageActions
)); 
