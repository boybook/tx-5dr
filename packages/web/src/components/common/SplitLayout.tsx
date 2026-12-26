import React, { useState, useRef, useCallback, useEffect, createContext, useContext } from 'react';
import { Tabs } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faListUl, faMicrophone, faPuzzlePiece } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import { usePageInset } from '../../hooks/usePageInset';

interface SplitLayoutContextType {
  switchToRight: () => void;
  selectedTab: string;
}

const SplitLayoutContext = createContext<SplitLayoutContextType | null>(null);

export const useSplitLayoutActions = () => {
  return useContext(SplitLayoutContext);
};

interface SplitLayoutProps {
  leftContent: React.ReactNode;
  rightContent: React.ReactNode;
  extraContent?: React.ReactNode;
  extraEnabled?: boolean;
  defaultLeftWidth?: number;
  minLeftWidth?: number;
  maxLeftWidth?: number;
  defaultExtraWidth?: number;
  minExtraWidth?: number;
  maxExtraWidth?: number;
  leftLabel?: string;
  rightLabel?: string;
  extraLabel?: string;
  leftIcon?: IconDefinition;
  rightIcon?: IconDefinition;
  className?: string;
}

type DragTarget = 'left' | 'extra' | null;

const MIN_CENTER_WIDTH = 18;

function Divider({ isDragging, onMouseDown }: { isDragging: boolean; onMouseDown: (event: React.MouseEvent) => void }) {
  return (
    <div
      className={[
        'w-1 cursor-col-resize shrink-0 group transition-all duration-200',
        isDragging ? 'bg-accent' : 'bg-transparent hover:bg-accent-soft-hover',
      ].join(' ')}
      onMouseDown={onMouseDown}
    >
      <div className="relative h-full w-full">
        <div
          className={[
            'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transform transition-opacity duration-200',
            isDragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          ].join(' ')}
        >
          <div className="flex flex-col space-y-1">
            <div className="h-4 w-0.5 rounded-full bg-muted"></div>
            <div className="h-4 w-0.5 rounded-full bg-muted"></div>
            <div className="h-4 w-0.5 rounded-full bg-muted"></div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const SplitLayout: React.FC<SplitLayoutProps> = ({
  leftContent,
  rightContent,
  extraContent,
  extraEnabled = false,
  defaultLeftWidth = 50,
  minLeftWidth = 20,
  maxLeftWidth = 80,
  defaultExtraWidth = 26,
  minExtraWidth = 18,
  maxExtraWidth = 38,
  leftLabel,
  rightLabel,
  extraLabel,
  leftIcon = faListUl,
  rightIcon = faMicrophone,
  className = '',
}) => {
  const { t } = useTranslation('common');
  const resolvedLeftLabel = leftLabel ?? t('splitLayout.decode');
  const resolvedRightLabel = rightLabel ?? t('splitLayout.call');
  const resolvedExtraLabel = extraLabel ?? t('splitLayout.plugin');
  const [leftWidth, setLeftWidth] = useState(defaultLeftWidth);
  const [extraWidth, setExtraWidth] = useState(defaultExtraWidth);
  const prevDefaultLeftRef = useRef(defaultLeftWidth);
  const prevDefaultExtraRef = useRef(defaultExtraWidth);
  const [dragTarget, setDragTarget] = useState<DragTarget>(null);
  const [isMobile, setIsMobile] = useState(false);
  const sideInsets = usePageInset('left') + usePageInset('right');
  const [selectedTab, setSelectedTab] = useState<string>('left');
  const containerRef = useRef<HTMLDivElement>(null);
  const dragStartX = useRef<number>(0);
  const dragStartWidth = useRef<number>(0);

  const hasExtraPane = extraEnabled && extraContent !== undefined && extraContent !== null;

  const switchToRight = useCallback(() => {
    if (isMobile) {
      setSelectedTab('right');
    }
  }, [isMobile]);

  const handleMouseDown = useCallback((target: Exclude<DragTarget, null>) => (e: React.MouseEvent) => {
    e.preventDefault();
    setDragTarget(target);
    dragStartX.current = e.clientX;
    dragStartWidth.current = target === 'left' ? leftWidth : extraWidth;
  }, [extraWidth, leftWidth]);

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!dragTarget || !containerRef.current) return;

    const containerRect = containerRef.current.getBoundingClientRect();
    const deltaX = e.clientX - dragStartX.current;
    const deltaPercent = (deltaX / containerRect.width) * 100;

    if (dragTarget === 'left') {
      const maxLeftByCenter = hasExtraPane
        ? 100 - extraWidth - MIN_CENTER_WIDTH
        : 100 - MIN_CENTER_WIDTH;
      const nextLeft = Math.max(
        minLeftWidth,
        Math.min(Math.min(maxLeftWidth, maxLeftByCenter), dragStartWidth.current + deltaPercent),
      );
      setLeftWidth(nextLeft);
      return;
    }

    const maxExtraByCenter = 100 - leftWidth - MIN_CENTER_WIDTH;
    const nextExtra = Math.max(
      minExtraWidth,
      Math.min(Math.min(maxExtraWidth, maxExtraByCenter), dragStartWidth.current - deltaPercent),
    );
    setExtraWidth(nextExtra);
  }, [dragTarget, extraWidth, hasExtraPane, leftWidth, maxExtraWidth, maxLeftWidth, minExtraWidth, minLeftWidth]);

  const handleMouseUp = useCallback(() => {
    setDragTarget(null);
  }, []);

  useEffect(() => {
    if (dragTarget) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
    }
  }, [dragTarget, handleMouseMove, handleMouseUp]);

  useEffect(() => {
    if (defaultLeftWidth !== prevDefaultLeftRef.current) {
      prevDefaultLeftRef.current = defaultLeftWidth;
      setLeftWidth(defaultLeftWidth);
    }
  }, [defaultLeftWidth]);

  useEffect(() => {
    if (defaultExtraWidth !== prevDefaultExtraRef.current) {
      prevDefaultExtraRef.current = defaultExtraWidth;
      setExtraWidth(defaultExtraWidth);
    }
  }, [defaultExtraWidth]);

  useEffect(() => {
    if (!hasExtraPane && selectedTab === 'extra') {
      setSelectedTab('left');
    }
  }, [hasExtraPane, selectedTab]);

  useEffect(() => {
    // A phone on its side loses width to the safe area, which the panes cannot use.
    const mediaQuery = window.matchMedia(`(max-width: ${767 + sideInsets}px)`);
    setIsMobile(mediaQuery.matches);
    const handleChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => {
      mediaQuery.removeEventListener('change', handleChange);
    };
  }, [sideInsets]);

  // The panes run to the edges of the window; their content keeps clear of the status bar and,
  // where a pane has nothing to spare in the top left corner, of the window controls.
  if (isMobile) {
    return (
      <SplitLayoutContext.Provider value={{ switchToRight, selectedTab }}>
        <div
          ref={containerRef}
          className={`app-viewport-height flex flex-col w-full ${className}`}
        >
          <div className="relative flex-1 overflow-hidden">
            <div
              className={`absolute inset-0 overflow-hidden transition-opacity duration-150 ${
                selectedTab === 'left' ? 'visible z-10 opacity-100' : 'invisible z-0 opacity-0 pointer-events-none'
              }`}
              aria-hidden={selectedTab !== 'left'}
            >
              <div className="h-full overflow-auto bg-surface-secondary dark:bg-surface pt-[var(--page-inset-top)] pl-[var(--page-inset-left)] pr-[var(--page-inset-right)]">
                {leftContent}
              </div>
            </div>
            <div
              className={`absolute inset-0 overflow-hidden transition-opacity duration-150 ${
                selectedTab === 'right' ? 'visible z-10 opacity-100' : 'invisible z-0 opacity-0 pointer-events-none'
              }`}
              aria-hidden={selectedTab !== 'right'}
            >
              <div className="h-full overflow-auto bg-background pt-[max(var(--page-inset-top),var(--window-corner-height))] pl-[var(--page-inset-left)] pr-[var(--page-inset-right)]">
                {rightContent}
              </div>
            </div>
            {hasExtraPane && (
              <div
                className={`absolute inset-0 overflow-hidden transition-opacity duration-150 ${
                  selectedTab === 'extra' ? 'visible z-10 opacity-100' : 'invisible z-0 opacity-0 pointer-events-none'
                }`}
                aria-hidden={selectedTab !== 'extra'}
              >
                <div className="h-full overflow-auto bg-surface pt-[max(var(--page-inset-top),var(--window-corner-height))] pl-[var(--page-inset-left)] pr-[var(--page-inset-right)]">
                  {extraContent}
                </div>
              </div>
            )}
          </div>

          <div className="pb-[max(var(--page-inset-bottom),var(--page-corner-gap))] shrink-0 border-t border-separator bg-surface-secondary pl-[max(var(--page-inset-left),var(--page-corner-gap))] pr-[max(var(--page-inset-right),var(--page-corner-gap))]">
            {/* Navigation only: the panes above stay mounted, so no Tabs.Panel is rendered here. */}
            <Tabs
              selectedKey={selectedTab}
              onSelectionChange={(key) => setSelectedTab(String(key))}
              className="w-full"
            >
              <Tabs.ListContainer className="bg-transparent">
                <Tabs.List aria-label={t('splitLayout.pageSwitch')} className="w-full">
                  <Tabs.Tab id="left" className="h-10">
                    <div className="flex items-center gap-2">
                      <FontAwesomeIcon icon={leftIcon} className="text-sm" />
                      <span>{resolvedLeftLabel}</span>
                    </div>
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="right" className="h-10">
                    <div className="flex items-center gap-2">
                      <FontAwesomeIcon icon={rightIcon} className="text-sm" />
                      <span>{resolvedRightLabel}</span>
                    </div>
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  {hasExtraPane && (
                    <Tabs.Tab id="extra" className="h-10">
                      <div className="flex items-center gap-2">
                        <FontAwesomeIcon icon={faPuzzlePiece} className="text-sm" />
                        <span>{resolvedExtraLabel}</span>
                      </div>
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  )}
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          </div>
        </div>
      </SplitLayoutContext.Provider>
    );
  }

  if (!hasExtraPane) {
    return (
      <>
        {dragTarget && (
          <div className="fixed inset-0 z-[9999] cursor-col-resize bg-transparent" />
        )}
        <div
          ref={containerRef}
          className={`app-viewport-height flex w-full ${className}`}
        >
          <div
            className="shrink-0 overflow-hidden"
            style={{ width: `${leftWidth}%` }}
          >
            <div className="h-full overflow-auto bg-surface-secondary dark:bg-surface pt-[var(--page-inset-top)] pl-[var(--page-inset-left)]">
              {leftContent}
            </div>
          </div>

          <Divider isDragging={dragTarget === 'left'} onMouseDown={handleMouseDown('left')} />

          <div className="flex-1 overflow-hidden">
            <div className="h-full overflow-auto bg-background pt-[var(--page-inset-top)] pr-[var(--page-inset-right)]">
              {rightContent}
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {dragTarget && (
        <div className="fixed inset-0 z-[9999] cursor-col-resize bg-transparent" />
      )}
      <div
        ref={containerRef}
        className={`app-viewport-height flex w-full ${className}`}
      >
        <div
          className="shrink-0 overflow-hidden"
          style={{ width: `${leftWidth}%` }}
        >
          <div className="h-full overflow-auto bg-surface-secondary dark:bg-surface pt-[var(--page-inset-top)] pl-[var(--page-inset-left)]">
            {leftContent}
          </div>
        </div>

        <Divider isDragging={dragTarget === 'left'} onMouseDown={handleMouseDown('left')} />

        <div
          className="min-w-0 flex-1 overflow-hidden"
          style={{ width: `${Math.max(100 - leftWidth - extraWidth, MIN_CENTER_WIDTH)}%` }}
        >
          <div className="h-full overflow-auto bg-background pt-[var(--page-inset-top)]">
            {rightContent}
          </div>
        </div>

        <Divider isDragging={dragTarget === 'extra'} onMouseDown={handleMouseDown('extra')} />

        <div
          className="shrink-0 overflow-hidden"
          style={{ width: `${extraWidth}%` }}
        >
          <div className="h-full overflow-auto bg-surface pt-[var(--page-inset-top)] pr-[var(--page-inset-right)]">
            {extraContent}
          </div>
        </div>
      </div>
    </>
  );
};
