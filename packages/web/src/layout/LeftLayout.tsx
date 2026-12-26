import React, { useState, useEffect } from 'react';
import { Button, Card, Dropdown, Label, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faChevronDown,
  faRectangleList,
  faTableColumns,
  faTrashCan,
} from '@fortawesome/free-solid-svg-icons';
import { faGithub } from '@fortawesome/free-brands-svg-icons';
import { SpectrumDisplay } from '../components/radio/spectrum/SpectrumDisplay';
import { SlotPacksMessageDisplay } from '../components/radio/digital/SlotPacksMessageDisplay';
import { RadioMetersPanel } from '../components/radio/control/RadioMetersPanel';
import { RemoteAccessPopover } from '../components/system/RemoteAccessPopover';
import { ClockDisplay } from '../components/system/ClockDisplay';
import { useStationTagVisible } from '../components/station/StationInfoPopover';
import { StationHeaderGroup } from '../components/station/StationHeaderGroup';
import { AppBrandAboutLink } from '../components/common/AppBrandAboutLink';
import { useRadioActions, useConnection } from '../store/radioStore';
import { useHasMinRole } from '../store/authStore';
import { UserRole } from '@tx5dr/contracts';
import { isElectron } from '../utils/config';
import { useMacTitlebarLeftInset } from '../hooks/useMacTitlebarInset';
import { useTranslation } from 'react-i18next';

export const LeftLayout: React.FC = React.memo(() => {
  const { t } = useTranslation('common');
  const isAdmin = useHasMinRole(UserRole.ADMIN);
  const { slotPacksDispatch, clearMyRelatedTimeline } = useRadioActions();
  const connection = useConnection();
  const hasStationContent = useStationTagVisible();
  const [isMobile, setIsMobile] = useState(false);
  const [hoveredMessageFreq, setHoveredMessageFreq] = useState<number | null>(null);
  const [clientCount, setClientCount] = useState(0);
  const [isSpectrumPopedOut, setIsSpectrumPopedOut] = useState(false);

  const titlebarLeftInset = useMacTitlebarLeftInset();
  const stationInfoOffsetClassName = titlebarLeftInset !== null
    ? ''
    : (isMobile && hasStationContent ? 'pl-0' : 'pl-2');

  // 监听频谱独立窗口关闭，恢复主窗口内的频谱显示
  // 注意：SpectrumDisplay 弹出后会被卸载，只有 LeftLayout 始终存活，因此监听必须在此处
  useEffect(() => {
    if (!isElectron() || !isSpectrumPopedOut) return;
    return window.electronAPI?.window?.onSpectrumWindowClosed?.(() => setIsSpectrumPopedOut(false));
  }, [isSpectrumPopedOut]);

  // 监听屏幕宽度变化
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 767px)');

    setIsMobile(mediaQuery.matches);

    const handleChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
    };

    mediaQuery.addEventListener('change', handleChange);

    return () => {
      mediaQuery.removeEventListener('change', handleChange);
    };
  }, []);

  // 订阅客户端数量变化事件
  useEffect(() => {
    const radioService = connection.state.radioService;
    if (!radioService) return;

    const wsClient = radioService.wsClientInstance;

    const handleClientCountChanged = (data: { count: number; timestamp: number }) => {
      setClientCount(data.count);
    };

    wsClient.onWSEvent('clientCountChanged', handleClientCountChanged);

    return () => {
      wsClient.offWSEvent('clientCountChanged', handleClientCountChanged);
    };
  }, [connection.state.radioService]);

  const handleClearLeft = () => {
    slotPacksDispatch({ type: 'CLEAR_DATA' });
  };

  const handleClearRight = () => {
    clearMyRelatedTimeline();
  };

  const handleClearAll = () => {
    handleClearLeft();
    handleClearRight();
  };

  const handleClearMenuAction = (key: React.Key) => {
    if (key === 'left') {
      handleClearLeft();
    } else if (key === 'right') {
      handleClearRight();
    } else {
      handleClearAll();
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* 顶部空隙和UTC时间/清空按钮 */}
      <div
        className="shrink-0 flex justify-between items-center gap-2 p-1 px-2 md:p-2 md:px-3 pl-[max(0.5rem,calc(var(--window-corner-width)-var(--page-inset-left)))] md:pl-[max(0.75rem,calc(var(--window-corner-width)-var(--page-inset-left)))] cursor-default select-none @container"
        data-tauri-drag-region="deep"
        style={{
          WebkitAppRegion: 'drag',
          ...(titlebarLeftInset !== null ? { paddingLeft: titlebarLeftInset } : {}),
        } as React.CSSProperties & { WebkitAppRegion: string }}
      >
        {/* 左侧：非Electron环境下显示软件名称 */}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {!isElectron() && (
            <div className="text-lg font-bold text-foreground cursor-default select-none pl-1 md:pl-2 flex shrink-0 items-center gap-1 whitespace-nowrap">
              <AppBrandAboutLink />
              <Tooltip delay={300}>
                <Button
                  onPress={() => window.open('https://github.com/boybook/tx-5dr', '_blank')}
                  isIconOnly
                  variant="ghost"
                  size="sm"
                  aria-label="Github"
                  className="hidden @lg:inline-flex"
                >
                  <FontAwesomeIcon icon={faGithub} className="text-muted/75 text-sm" />
                </Button>
                <Tooltip.Content>Github</Tooltip.Content>
              </Tooltip>
            </div>
          )}
          <div
            className={`min-w-0 ${stationInfoOffsetClassName}`}
            data-tauri-drag-region="false"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties & { WebkitAppRegion: string }}
          >
            <StationHeaderGroup />
          </div>
        </div>
        <div
          className="flex shrink-0 items-center gap-0.5 md:gap-1 whitespace-nowrap"
          data-tauri-drag-region="false"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties & { WebkitAppRegion: string }}
        >
          <Dropdown>
            <Tooltip delay={300}>
              <Button
                aria-label={t('action.clearData')}
                variant="ghost"
                size="sm"
                className="min-w-0 px-2"
              >
                <FontAwesomeIcon icon={faTrashCan} className="text-muted/75" />
                <FontAwesomeIcon icon={faChevronDown} className="text-muted/75 text-[10px]" />
              </Button>
              <Tooltip.Content>{t('action.clearData')}</Tooltip.Content>
            </Tooltip>
            <Dropdown.Popover placement="bottom end" className="w-auto min-w-0 p-0">
              <Dropdown.Menu
                aria-label={t('action.clearData')}
                onAction={handleClearMenuAction}
                className="w-[120px] p-1"
              >
                <Dropdown.Item id="all" textValue={t('action.clearAllData')} className="min-h-0 gap-2 px-2 py-1.5">
                  <FontAwesomeIcon icon={faTrashCan} className="w-4 text-center text-muted/75" />
                  <Label className="text-sm">{t('action.clearAllData')}</Label>
                </Dropdown.Item>
                <Dropdown.Item id="left" textValue={t('action.clearLeftData')} className="min-h-0 gap-2 px-2 py-1.5">
                  <FontAwesomeIcon icon={faRectangleList} className="w-4 text-center text-muted/75" />
                  <Label className="text-sm">{t('action.clearLeftData')}</Label>
                </Dropdown.Item>
                <Dropdown.Item id="right" textValue={t('action.clearRightData')} className="min-h-0 gap-2 px-2 py-1.5">
                  <FontAwesomeIcon icon={faTableColumns} className="w-4 text-center text-muted/75" />
                  <Label className="text-sm">{t('action.clearRightData')}</Label>
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
          {/* 网络访问入口（Admin 可点击查看远程访问信息） */}
          {isAdmin && (
            <RemoteAccessPopover clientCount={clientCount} />
          )}
          {/* UTC时间显示 + 时钟校准 */}
          <ClockDisplay />
        </div>
      </div>

      {/* 主要内容区域 */}
      <div className="flex-1 px-2 pb-2 md:px-5 md:pb-5 min-h-0 flex flex-col gap-2 md:gap-4">
        {/* FT8解码消息表格 */}
        <div className="flex-1 min-h-0">
          <SlotPacksMessageDisplay
            className="h-full"
            onMessageHover={setHoveredMessageFreq}
          />
        </div>

        {/* 频谱显示：弹出到独立窗口后整体隐藏 */}
        {!isSpectrumPopedOut && (
          <Card className="rounded-2xl gap-0 p-0 overflow-hidden">
            <Card.Content className="p-0 overflow-hidden">
              <SpectrumDisplay
                height={isMobile ? 80 : 128}
                hoverFrequency={hoveredMessageFreq}
                onPopOutChange={setIsSpectrumPopedOut}
              />
            </Card.Content>
          </Card>
        )}

        {/* 电台数值表（无电台模式下隐藏，不支持时由组件内部返回 null） */}
        <RadioMetersPanel />
      </div>
    </div>
  );
});
