import React, { useMemo } from 'react';
import type { WSSelectedFrame } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';
import { FramesTable, type FrameDisplayMessage, type FrameGroup } from './FramesTable';
import { resolveFrameCallsign } from './frameCallsign';
import {
  useConnection,
  useCurrentOperatorId,
  useMyRelatedTimeline,
  useOperators,
} from '../../../store/radioStore';
import { hasEnabledAutoCallCandidate } from '../../plugins/pluginUsageState';
import { usePluginSnapshot } from '../../../hooks/usePluginSnapshot';
import { getOperatorMessageHighlights } from './pluginMessageHighlights';
import { resolveOperatorTargetCallsigns } from '../../../utils/operatorTargets';
import {
  buildQueueCallsignOrder,
  isQueueTargetAction,
  resolveOperatorTargetAction,
  submitOperatorTarget,
} from '../operators/operatorQueuePresentation';

interface MyRelatedFT8TableProps {
  className?: string;
}

function getFrequencySegmentKey(group: FrameGroup): string {
  if (group.headerContextKey) {
    return group.headerContextKey;
  }

  const context = group.frequencyContext;
  return [
    context?.band ?? context?.frequency ?? '',
    context?.mode ?? '',
    context?.radioMode ?? '',
  ].join(':');
}

function shouldShowFrequencySegmentHeader(group: FrameGroup, index: number, groups: FrameGroup[]): boolean {
  if (index <= 0) {
    return true;
  }
  return getFrequencySegmentKey(group) !== getFrequencySegmentKey(groups[index - 1]!);
}

export const MyRelatedFramesTable: React.FC<MyRelatedFT8TableProps> = ({ className = '' }) => {
  const { t } = useTranslation('common');
  const connection = useConnection();
  const { operators } = useOperators();
  const { currentOperatorId } = useCurrentOperatorId();
  const timeline = useMyRelatedTimeline();
  const pluginSnapshot = usePluginSnapshot();
  const pluginMessageHighlights = useMemo(
    () => getOperatorMessageHighlights(pluginSnapshot.plugins, currentOperatorId),
    [pluginSnapshot.plugins, currentOperatorId],
  );
  const groups = timeline.groups;
  const selectedOperator = useMemo(
    () => operators.find((operator) => operator.id === currentOperatorId),
    [currentOperatorId, operators],
  );
  const targetAction = useMemo(
    () => resolveOperatorTargetAction(selectedOperator, pluginSnapshot.plugins),
    [pluginSnapshot.plugins, selectedOperator],
  );
  const queueCallsignOrder = useMemo(
    () => isQueueTargetAction(targetAction)
      ? buildQueueCallsignOrder(selectedOperator?.runtime?.queue)
      : {},
    [selectedOperator?.runtime?.queue, targetAction],
  );

  const activeOperatorCallsigns = useMemo(
    () => operators
      .filter(operator => operator.isActive)
      .map(operator => operator.context?.myCall || '')
      .filter(callsign => callsign.trim() !== ''),
    [operators],
  );

  const selectedOperatorCallsigns = useMemo(() => {
    if (!currentOperatorId) {
      return [];
    }

    const operator = operators.find(item => item.id === currentOperatorId);
    const callsign = operator?.context?.myCall?.trim() || '';
    return callsign ? [callsign] : [];
  }, [currentOperatorId, operators]);

  const targetCallsigns = useMemo(
    () => resolveOperatorTargetCallsigns(selectedOperator),
    [selectedOperator],
  );

  const buildSelectedFrame = (message: FrameDisplayMessage, group: FrameGroup): WSSelectedFrame | undefined => {
    if (typeof message.db !== 'number' || typeof message.dt !== 'number') {
      return undefined;
    }
    return {
      message: message.message,
      snr: message.db,
      dt: message.dt,
      freq: message.freq,
      slotStartMs: group.startMs,
    };
  };

  const handleRowDoubleClick = (message: FrameDisplayMessage, group: FrameGroup) => {
    const callsign = resolveFrameCallsign(message);
    const ownCallsigns = new Set(activeOperatorCallsigns.map((call) => call.toUpperCase()));
    if (!currentOperatorId || !callsign || ownCallsigns.has(callsign.toUpperCase())) {
      return;
    }

    timeline.seedSelectedRx({
      message,
      group,
    });

    if (connection.state.radioService) {
      submitOperatorTarget(
        connection.state.radioService,
        targetAction,
        currentOperatorId,
        callsign,
        buildSelectedFrame(message, group),
      );
    }
  };

  return (
    <div className={className}>
      {groups.length === 0 ? (
        <div className="text-center py-12 cursor-default select-none">
          <div className="text-muted/75 mb-2 text-4xl">📞</div>
          <p className="text-muted mb-1">{t('myFrames.noRecords')}</p>
          <p className="text-muted/75 text-sm">{t('myFrames.hint')}</p>
        </div>
      ) : (
        <FramesTable
          showAutoCallImpact={hasEnabledAutoCallCandidate(pluginSnapshot.plugins)}
          groups={groups}
          className="h-full"
          myCallsigns={selectedOperatorCallsigns}
          targetCallsigns={targetCallsigns}
          queueCallsignOrder={queueCallsignOrder}
          strategyName={selectedOperator?.strategy.name}
          strategyMessagePresentation={selectedOperator?.runtime?.messagePresentation}
          pluginMessageHighlights={pluginMessageHighlights}
          showLogbookAnalysisVisuals={false}
          onRowDoubleClick={handleRowDoubleClick}
          showGroupHeader
          shouldShowGroupHeader={shouldShowFrequencySegmentHeader}
        />
      )}
    </div>
  );
};
