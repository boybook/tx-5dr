import React from 'react';
import { Card } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faRadio, faLocationDot } from '@fortawesome/free-solid-svg-icons';
import type { StationInfo } from '@tx5dr/contracts';
import { summarizeContent } from '../content/contentSummary';

interface StationInfoCardProps {
  stationInfo: StationInfo;
}

export const StationInfoCard: React.FC<StationInfoCardProps> = ({ stationInfo }) => {
  const { name, callsign, description, descriptionFormat, qth } = stationInfo;

  const hasContent = callsign || name || description || qth?.grid || qth?.location;
  if (!hasContent) return null;

  const descPreview = description ? summarizeContent(description, descriptionFormat, 120) : null;

  return (
    <Card className="w-full max-w-md mx-4 mb-3 gap-0 p-0 border border-border bg-surface">
      <Card.Content className="flex flex-col gap-2 px-6 py-4">
        <div className="flex items-center gap-2">
          <FontAwesomeIcon icon={faRadio} className="text-accent text-sm shrink-0" />
          <div className="min-w-0">
            {callsign && (
              <span className="font-bold text-foreground text-base mr-2">{callsign}</span>
            )}
            {name && (
              <span className="text-muted text-sm">{name}</span>
            )}
          </div>
        </div>

        {(qth?.location || qth?.grid) && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <FontAwesomeIcon icon={faLocationDot} className="text-xs shrink-0" />
            <span>
              {qth.location}
              {qth.location && qth.grid && ' · '}
              {qth.grid && (
                <a
                  href={`https://www.qrz.com/gridmapper?grid=${qth.grid}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent hover:underline"
                >
                  {qth.grid}
                </a>
              )}
            </span>
          </div>
        )}

        {descPreview && (
          <p className="text-xs text-muted/75 leading-relaxed mt-1">
            {descPreview}
          </p>
        )}
      </Card.Content>
    </Card>
  );
};
