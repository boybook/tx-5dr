import React from 'react';
import type { StationDescriptionFormat } from '@tx5dr/contracts';
import { MarkdownContent } from './MarkdownContent';
import { SandboxedHtmlFrame } from './SandboxedHtmlFrame';

interface RichContentProps {
  source: string;
  /** Markdown when absent. */
  format?: StationDescriptionFormat;
  /** Accessible name of the frame an HTML page is shown in. */
  title: string;
  /** HTML only: taller pages scroll inside their frame. */
  maxHeight?: number;
  /** Markdown type size; `sm` for cards and popovers. */
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Text written by the station's administrator for everyone who visits: Markdown in the
 * page, an HTML page in a sandboxed frame. Station descriptions and announcements use it.
 */
export const RichContent: React.FC<RichContentProps> = ({ source, format, title, maxHeight, size, className }) => (
  format === 'html'
    ? <SandboxedHtmlFrame html={source} title={title} maxHeight={maxHeight} className={className} />
    : <MarkdownContent markdown={source} size={size} className={className} />
);
