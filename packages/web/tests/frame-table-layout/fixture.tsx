import React from 'react';
import { createRoot } from 'react-dom/client';
import type { StrategyMessagePresentationProjection } from '@tx5dr/contracts';
import i18n from '../../src/i18n';
import '../../src/index.css';
import { FramesTable, type FrameGroup } from '../../src/components/radio/digital/FramesTable';

const language = new URLSearchParams(location.search).get('lang') ?? 'en';
await i18n.changeLanguage(language);

const frames: FrameGroup[] = [{
  time: '120000', startMs: 0, type: 'receive', cycle: 'even',
  messages: [
    {
      utc: '12:00:00', db: -10, dt: 0.1, freq: 1200,
      message: 'CQ JA1AAA PM95', countryEn: 'Japan', countryZh: '日本·关东',
      countryCode: 'JP', locationCallsign: 'JA1AAA', locationGrid: 'PM95',
      logbookAnalysis: { isNewDxccEntity: true },
    },
    {
      utc: '12:00:01', db: -12, dt: -0.1, freq: 1500,
      message: 'CQ DX K1LONG/P FN42', countryEn: 'United States', countryZh: '美国',
      countryCode: 'US', locationCallsign: 'K1LONG/P', locationGrid: 'FN42',
      logbookAnalysis: { isNewGrid: true },
    },
    {
      utc: '12:00:02', db: 'TX', dt: '-', freq: 1600,
      message: 'JA1AAA K1ABC RR73',
    },
  ],
}];

const labels: Record<string, string> = {
  en: 'Long contest classification and additional exchange',
  zh: '超长竞赛状态标签用于验证窄屏自动换行',
  ja: '長いコンテスト分類ラベルの折り返しを確認します',
};

const projection: StrategyMessagePresentationProjection = {
  revision: 1, mode: 'augment', subject: 'sender-callsign', partitionBy: 'none',
  classes: {}, assignments: [],
  tagRules: [{
    id: 'long-label',
    match: { anyTokenIn: ['K1LONG/P'] },
    badge: { label: labels[language] ?? labels.en, tone: 'warning' },
  }],
};

createRoot(document.getElementById('root')!).render(
  <div className="h-[100dvh] w-full p-2">
    <FramesTable groups={frames} className="h-full" strategyMessagePresentation={projection} />
  </div>,
);
