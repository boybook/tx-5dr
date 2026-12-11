import React from 'react';
import { useTranslation } from 'react-i18next';
import { ToggleButton, ToggleButtonGroup } from '@heroui/react';
import type { PluginPageData } from './usePluginPageData';

/** Chooses which operator the plugin pages show; hidden with a single operator. */
export const PluginOperatorSelector: React.FC<{ data: PluginPageData }> = ({ data }) => {
  const { t } = useTranslation('settings');
  if (data.operators.length <= 1) return null;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-xs text-muted">{t('plugins.pages.operator')}</span>
      <ToggleButtonGroup
        size="sm"
        aria-label={t('plugins.pages.operator')}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={data.operatorId ? [data.operatorId] : []}
        onSelectionChange={(keys) => {
          const [key] = [...keys];
          if (key !== undefined) data.setOperatorId(String(key));
        }}
        className="max-w-full overflow-x-auto"
      >
        {data.operators.map((operator) => (
          <ToggleButton key={operator.id} id={operator.id} className="min-w-12 font-mono">
            {operator.context.myCall || operator.id}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </div>
  );
};
