import React from 'react';
import { useTranslation } from 'react-i18next';
import type { OperatorStatus } from '@tx5dr/contracts';
import { operatorColorCss } from '../../utils/operatorColors';
import type { LensSelection } from './useOperatorLens';

interface OperatorLensBarProps {
  operators: readonly OperatorStatus[];
  colors: ReadonlyMap<string, string>;
  value: LensSelection;
  onChange(value: LensSelection): void;
}

/**
 * Whose view the live map shows: every operator together, or one of them
 * (its logbook decides what is new, its callsign's reception, its QSO).
 * Hidden with a single operator, where there is nothing to choose.
 */
const OperatorLensBar: React.FC<OperatorLensBarProps> = ({ operators, colors, value, onChange }) => {
  const { t } = useTranslation('logbook');
  if (operators.length < 2) return null;

  const options: Array<{ key: LensSelection; label: string; color?: string; busy?: boolean }> = [
    { key: 'all', label: t('liveMap.lensAll') },
    ...operators.map(op => ({
      key: op.id,
      label: op.context?.myCall?.trim() || op.id,
      color: colors.get(op.id),
      busy: op.currentSlot !== undefined && op.currentSlot !== 'TX6',
    })),
  ];

  return (
    <div
      role="radiogroup"
      aria-label={t('liveMap.lensLabel')}
      className="flex h-10 max-w-full items-center gap-0.5 overflow-x-auto rounded-full border border-white/10 bg-[rgba(15,23,42,0.6)] p-1 shadow-[0_10px_30px_rgba(2,6,23,0.28)] backdrop-blur-md"
    >
      {options.map((option) => {
        const selected = value === option.key;
        return (
          <button
            key={option.key}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.key)}
            title={option.busy ? t('liveMap.lensBusy') : undefined}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all duration-300 ${selected
              ? 'bg-[rgba(30,58,95,0.75)] text-[rgba(224,242,254,0.95)] shadow-[inset_0_0_0_1px_rgba(125,211,252,0.3)]'
              : 'text-[rgba(226,232,240,0.6)] hover:text-[rgba(226,232,240,0.9)]'}`}
            style={selected && option.color ? { boxShadow: `inset 0 0 0 1px ${operatorColorCss(option.color, 0.6)}` } : undefined}
          >
            {option.color && (
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${option.busy ? 'animate-pulse' : ''}`}
                style={{ background: operatorColorCss(option.color) }}
              />
            )}
            <span className={option.key === 'all' ? '' : 'font-mono'}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
};

export default OperatorLensBar;
