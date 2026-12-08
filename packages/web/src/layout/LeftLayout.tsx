import React, { useState, useEffect } from 'react';
import {
  Button,
  Card,
  CardBody,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from '@heroui/react';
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
import { StationInfoPopover, useStationTagVisible } from '../components/station/StationInfoPopover';
import { LiveMapButton } from '../components/livemap/LiveMapButton';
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
        className="flex-shrink-0 flex justify-between items-center gap-2 p-1 px-2 md:p-2 md:px-3 cursor-default select-none"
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
              <Button
                onPress={() => window.open('https://github.com/boybook/tx-5dr', '_blank')}
                isIconOnly
                variant="light"
                size="sm"
                title="Github"
                aria-label="Github"
                className="hidden md:inline-flex"
              >
                <FontAwesomeIcon icon={faGithub} className="text-default-400 text-sm" />
              </Button>
            </div>
          )}
          <div
            className={`min-w-0 ${stationInfoOffsetClassName}`}
            data-tauri-drag-region="false"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties & { WebkitAppRegion: string }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <StationInfoPopover />
              <LiveMapButton />
            </div>
          </div>
        </div>
        <div
          className="flex flex-shrink-0 items-center gap-0.5 md:gap-1 whitespace-nowrap"
          data-tauri-drag-region="false"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties & { WebkitAppRegion: string }}
        >
          <Dropdown
            placement="bottom-end"
            classNames={{
              content: 'min-w-0 w-auto p-0',
            }}
          >
            <DropdownTrigger>
              <Button
                title={t('action.clearData')}
                aria-label={t('action.clearData')}
                variant="light"
                size="sm"
                className="min-w-0 px-2"
                startContent={<FontAwesomeIcon icon={faTrashCan} className="text-default-400" />}
                endContent={<FontAwesomeIcon icon={faChevronDown} className="text-default-400 text-[10px]" />}
              />
            </DropdownTrigger>
            <DropdownMenu
              aria-label={t('action.clearData')}
              onAction={handleClearMenuAction}
              classNames={{
                base: 'w-[120px]',
                list: 'p-1',
              }}
              itemClasses={{
                base: 'px-2 py-1.5 min-h-0 gap-2',
                title: 'text-sm',
              }}
            >
              <DropdownItem key="all" startContent={<FontAwesomeIcon icon={faTrashCan} className="w-4 text-center text-default-400" />}>
                {t('action.clearAllData')}
              </DropdownItem>
              <DropdownItem key="left" startContent={<FontAwesomeIcon icon={faRectangleList} className="w-4 text-center text-default-400" />}>
                {t('action.clearLeftData')}
              </DropdownItem>
              <DropdownItem key="right" startContent={<FontAwesomeIcon icon={faTableColumns} className="w-4 text-center text-default-400" />}>
                {t('action.clearRightData')}
              </DropdownItem>
            </DropdownMenu>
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
          <Card shadow="sm" className="overflow-hidden">
            <CardBody className="p-0 overflow-hidden">
              <SpectrumDisplay
                height={isMobile ? 80 : 128}
                hoverFrequency={hoveredMessageFreq}
                onPopOutChange={setIsSpectrumPopedOut}
              />
            </CardBody>
          </Card>
        )}

        {/* 电台数值表（无电台模式下隐藏，不支持时由组件内部返回 null） */}
        <RadioMetersPanel />
      </div>
    </div>
  );
});
