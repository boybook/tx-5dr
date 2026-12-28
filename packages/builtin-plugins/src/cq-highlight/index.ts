import { definePlugin, FT8MessageType } from '@tx5dr/plugin-api';
import zh from './locales/zh.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };
import ja from './locales/ja.json' with { type: 'json' };

export const cqHighlightPlugin = definePlugin({
  apiVersion: 2,
  name: 'cq-highlight',
  version: '1.0.0',
  minPluginApiVersion: '3.2.0',
  type: 'utility',
  description: 'Spot CQ callers at a glance without changing QSO selection.',
  permissions: [],
  settings: {
    enabled: {
      type: 'boolean', scope: 'operator', default: false,
      label: 'enabled', description: 'enabledDesc',
    },
    color: {
      type: 'string', format: 'color', scope: 'operator', default: '#0ea5e9',
      label: 'color', description: 'colorDesc',
    },
    effect: {
      type: 'string', scope: 'operator', default: 'solid',
      label: 'effect', description: 'effectDesc',
      options: [
        { label: 'solid', value: 'solid' },
        { label: 'rainbow', value: 'rainbow' },
        { label: 'pulse', value: 'pulse' },
      ],
    },
  },
  quickSettings: [{ settingKey: 'enabled' }, { settingKey: 'color' }, { settingKey: 'effect' }],
  messageHighlightRules: [{
    id: 'cq',
    label: 'cqBadge',
    match: { messageTypes: [FT8MessageType.CQ] },
    style: { color: '#0ea5e9', effect: 'solid' },
    enabledSetting: 'enabled',
    colorSetting: 'color',
    effectSetting: 'effect',
  }],
});

export const cqHighlightLocales = { zh, en, ja };
