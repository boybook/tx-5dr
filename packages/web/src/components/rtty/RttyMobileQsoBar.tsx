import React, { useState } from 'react';
import { Button, InputGroup, Spinner, TextField } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBook } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { rttyQsoDraftStore, useRttyQSODraft } from '../../store/rttyQsoDraftStore';
import { useWorkedStatus } from './useWorkedCallsigns';
import { logRttyQso } from './rttyQsoActions';
import { isRttyCallsign } from './rttyText';

function DupeBadge({ callsign }: { callsign: string }) {
  const { t } = useTranslation('radio');
  const status = useWorkedStatus(callsign);
  if (status !== 'dupe') return null;
  return (
    <span className="shrink-0 rounded-sm bg-warning-soft px-1 text-[10px] font-semibold text-warning-soft-foreground dark:bg-warning/20 dark:text-warning">
      {t('rtty.mobile.dupe', 'DUPE')}
    </span>
  );
}

/**
 * Phone-sized QSO strip above the RTTY terminal: the other station's call
 * and the received report from the shared draft, and a Log button that logs
 * through the QSO log card on the other tab, so a QSO can be completed
 * without switching tabs.
 */
export const RttyMobileQsoBar: React.FC = () => {
  const { t } = useTranslation('radio');
  const { hisCallsign, rrst } = useRttyQSODraft();
  const [logging, setLogging] = useState(false);
  const showStatus = isRttyCallsign(hisCallsign);

  const handleLog = async () => {
    setLogging(true);
    try {
      await logRttyQso();
    } finally {
      setLogging(false);
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5 rounded-2xl bg-surface/80 p-1.5 shadow-xs ring-1 ring-border/60" data-testid="rtty-mobile-qso-bar">
      <TextField
        aria-label={t('rtty.qso.callsign', 'Callsign')}
        value={hisCallsign}
        onChange={(value) => rttyQsoDraftStore.setHisCallsign(value)}
        className="min-w-0 flex-1"
      >
        <InputGroup variant="secondary" fullWidth className="h-9 min-h-9">
          <InputGroup.Input
            placeholder={t('rtty.qso.callsignPlaceholder', 'Station callsign')}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck="false"
            className="font-mono font-bold uppercase"
          />
          {showStatus && (
            <InputGroup.Suffix>
              <DupeBadge callsign={hisCallsign} />
            </InputGroup.Suffix>
          )}
        </InputGroup>
      </TextField>
      <TextField
        aria-label={t('rtty.qso.rstReceived', 'RST Received')}
        value={rrst}
        onChange={(value) => rttyQsoDraftStore.setRrst(value.slice(0, 3))}
        className="w-[4.5rem] shrink-0"
      >
        <InputGroup variant="secondary" fullWidth className="h-9 min-h-9">
          <InputGroup.Prefix className="pl-2 pr-0">
            <span className="text-[10px] text-muted/75">R</span>
          </InputGroup.Prefix>
          <InputGroup.Input maxLength={3} className="min-w-0 px-1 font-mono uppercase" />
        </InputGroup>
      </TextField>
      <Button
        size="sm"
        variant="primary"
        className="h-9 shrink-0 gap-1.5 px-3"
        isDisabled={!hisCallsign}
        isPending={logging}
        onPress={() => { void handleLog(); }}
      >
        {logging ? <Spinner size="sm" color="current" /> : <FontAwesomeIcon icon={faBook} className="text-xs" />}
        {t('rtty.mobile.log', 'Log')}
      </Button>
    </div>
  );
};
