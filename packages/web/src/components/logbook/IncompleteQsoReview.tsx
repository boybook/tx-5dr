import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Button, Checkbox, Input, Label, ListBox, Modal, Select, Spinner, TextField, Tooltip,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faArrowRight, faRotate, faList, faCloudArrowUp, faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type {
  IncompleteQsoCandidate, IncompleteQsoJob, IncompleteQsoPreviewItem,
  IncompleteQsoQuery, IncompleteQsoSummary,
} from '@tx5dr/contracts';
import { api } from '@tx5dr/core';
import { isElectron, isMacOS } from '../../utils/config';

type Status = IncompleteQsoQuery['status'];

export default function IncompleteQsoReview({ logBookId, writable, onBack, onRecorded, onOpenQso }: {
  logBookId: string;
  writable: boolean;
  onBack: () => void;
  onRecorded: () => void;
  onOpenQso: (callsign: string) => void;
}) {
  const { t } = useTranslation('logbook');
  const macElectron = isElectron() && isMacOS();
  const [status, setStatus] = useState<Status>('pending');
  const [callsign, setCallsign] = useState('');
  const [callsignDraft, setCallsignDraft] = useState('');
  const [mode, setMode] = useState<'all' | 'FT8' | 'FT4'>('all');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [cursor, setCursor] = useState<string | undefined>();
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [items, setItems] = useState<IncompleteQsoSummary[]>([]);
  const [selected, setSelected] = useState<Map<string, number>>(new Map());
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<{ state: string; dropped: number } | null>(null);
  const [detail, setDetail] = useState<IncompleteQsoCandidate | null>(null);
  const [preview, setPreview] = useState<IncompleteQsoPreviewItem[] | null>(null);
  const [job, setJob] = useState<IncompleteQsoJob | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const query: Partial<IncompleteQsoQuery> = {
        status, callsign: callsign || undefined, mode: mode === 'all' ? undefined : mode,
        from: from ? Date.parse(`${from}T00:00:00Z`) : undefined,
        until: until ? Date.parse(`${until}T23:59:59Z`) : undefined,
        cursor, limit: 50,
      };
      const [list, currentHealth] = await Promise.all([
        api.getIncompleteQsoCandidates(logBookId, query), api.getIncompleteQsoHealth(logBookId),
      ]);
      setItems(list.data.items);
      setNextCursor(list.data.nextCursor);
      setHealth(currentHealth.data);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('review.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [logBookId, status, callsign, mode, from, until, cursor, t]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (callsignDraft === callsign) return;
    const timer = window.setTimeout(() => {
      setCallsign(callsignDraft);
      setCursor(undefined);
      setCursorStack([]);
      setSelected(new Map());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [callsignDraft, callsign]);

  useEffect(() => {
    if (!job || job.state === 'finished') return;
    const timer = window.setTimeout(() => {
      void api.getIncompleteQsoJob(logBookId, job.id).then(response => {
        if (response.data) {
          setJob(response.data);
          if (response.data.state === 'finished') {
            setSelected(new Map());
            void refresh();
            onRecorded();
          }
        }
      }).catch(cause => setError(cause instanceof Error ? cause.message : t('review.loadFailed')));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [job, logBookId, refresh, onRecorded, t]);

  const resetPage = () => { setCursor(undefined); setCursorStack([]); setSelected(new Map()); };
  const selection = { items: [...selected].map(([id, revision]) => ({ id, revision })) };

  const openPreview = async () => {
    if (selected.size === 0) return;
    setBusy(true);
    try {
      setPreview((await api.previewIncompleteQsos(logBookId, selection)).data.items);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('review.previewFailed'));
    } finally { setBusy(false); }
  };

  const commit = async () => {
    setBusy(true);
    try {
      const response = await api.commitIncompleteQsos(logBookId, selection);
      setJob({ id: response.data.jobId, state: 'running', items: [] });
      setPreview(null);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('review.commitFailed'));
    } finally { setBusy(false); }
  };

  const dismiss = async () => {
    if (selected.size === 0) return;
    setBusy(true);
    try {
      await api.dismissIncompleteQsos(logBookId, selection);
      setSelected(new Map());
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('review.commitFailed'));
    } finally { setBusy(false); }
  };

  const viewDetail = async (id: string) => {
    try {
      setDetail((await api.getIncompleteQsoCandidate(logBookId, id)).data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('review.loadFailed'));
    }
  };

  const iconAction = (label: string, icon: React.ComponentProps<typeof FontAwesomeIcon>['icon'], onPress: () => void,
    options: { variant?: 'ghost' | 'tertiary'; isDisabled?: boolean } = {}) => (
    <Tooltip>
      <Button size="sm" isIconOnly variant={options.variant ?? 'ghost'} aria-label={label}
        isDisabled={options.isDisabled} onPress={onPress}><FontAwesomeIcon icon={icon} /></Button>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  );

  const selectField = <T extends string>(className: string, label: string, value: T, onChange: (value: T) => void,
    options: Array<[T, string]>) => (
    <Select className={className} value={value}
      onChange={next => { if (next != null && !Array.isArray(next)) onChange(String(next) as T); }}>
      <Label>{label}</Label>
      <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
      <Select.Popover>
        <ListBox>
          {options.map(([id, text]) => <ListBox.Item key={id} id={id} textValue={text}>
            {text}<ListBox.ItemIndicator />
          </ListBox.Item>)}
        </ListBox>
      </Select.Popover>
    </Select>
  );

  const rowCheckbox = (label: string, isSelected: boolean, onChange: (checked: boolean) => void, isDisabled?: boolean) => (
    <Checkbox aria-label={label} isSelected={isSelected} isDisabled={isDisabled} onChange={onChange}>
      <Checkbox.Content><Checkbox.Control><Checkbox.Indicator /></Checkbox.Control></Checkbox.Content>
    </Checkbox>
  );

  return (
    <section className={`mx-auto max-w-7xl space-y-4 px-3 pb-5 md:px-6 ${macElectron ? 'pt-11 md:pt-12' : 'pt-5'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onPress={onBack}>
            <FontAwesomeIcon icon={faArrowLeft} />{t('review.qsoView')}
          </Button>
          <h2 className="text-lg font-semibold">{t('review.title')}</h2>
        </div>
        {iconAction(t('review.refresh'), faRotate, () => { void refresh(); })}
      </div>
      {health && (health.state !== 'ready' || health.dropped > 0) && (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('review.captureWarning')}</Alert.Title>
            <Alert.Description>{t('review.captureWarningDetail', { count: health.dropped })}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      {error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('review.error')}</Alert.Title>
            <Alert.Description>{error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2 items-end">
        {selectField<Status>('w-40', t('review.status'), status, value => { setStatus(value); resetPage(); }, [
          ['pending', t('review.pending')], ['recorded', t('review.recorded')], ['dismissed', t('review.dismissed')],
        ])}
        <TextField className="w-40" value={callsignDraft} onChange={value => setCallsignDraft(value.toUpperCase())}>
          <Label>{t('review.callsign')}</Label><Input />
        </TextField>
        {selectField<typeof mode>('w-32', t('review.mode'), mode, value => { setMode(value); resetPage(); }, [
          ['all', t('review.all')], ['FT8', 'FT8'], ['FT4', 'FT4'],
        ])}
        <TextField className="w-40" type="date" value={from} onChange={value => { setFrom(value); resetPage(); }}>
          <Label>{t('review.from')}</Label><Input />
        </TextField>
        <TextField className="w-40" type="date" value={until} onChange={value => { setUntil(value); resetPage(); }}>
          <Label>{t('review.until')}</Label><Input />
        </TextField>
      </div>
      {status === 'pending' && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">{t('review.selected', { count: selected.size })}</span>
          <Button size="sm" variant="primary" isDisabled={!writable || selected.size === 0 || busy}
            onPress={() => { void openPreview(); }}>{t('review.preview')}</Button>
          <Button size="sm" variant="tertiary" isDisabled={!writable || selected.size === 0 || busy}
            onPress={() => { void dismiss(); }}>{t('review.dismiss')}</Button>
        </div>
      )}
      <div className="overflow-x-auto border border-border rounded-md">
        <table className="w-full text-sm text-left min-w-[660px]">
          <thead className="bg-default text-muted"><tr>
            <th className="p-3 w-10">{status === 'pending' && rowCheckbox(t('review.selectPage'),
              items.length > 0 && items.every(item => selected.has(item.id)),
              checked => {
                const next = new Map(selected);
                for (const item of items) {
                  if (checked && next.size < 100) next.set(item.id, item.revision);
                  if (!checked) next.delete(item.id);
                }
                setSelected(next);
              })}</th>
            <th className="p-3">{t('review.time')}</th><th className="p-3">{t('review.callsign')}</th>
            <th className="p-3">{t('review.mode')}</th><th className="p-3">{t('review.frequency')}</th>
            <th className="p-3">{t('review.status')}</th><th className="p-3">{t('review.actions')}</th>
          </tr></thead>
          <tbody>
            {items.map(item => <tr key={item.id} className="border-t border-border hover:bg-default-soft">
              <td className="p-3">{status === 'pending' && rowCheckbox(item.callsign, selected.has(item.id),
                checked => {
                  const next = new Map(selected);
                  if (checked) next.set(item.id, item.revision); else next.delete(item.id);
                  setSelected(next);
                }, !selected.has(item.id) && selected.size >= 100)}</td>
              <td className="p-3 whitespace-nowrap font-mono">{new Date(item.startTime).toISOString().replace('T', ' ').slice(0, 16)}Z</td>
              <td className="p-3 font-mono font-medium">{item.callsign}</td>
              <td className="p-3">{item.mode}</td>
              <td className="p-3 font-mono">{(item.frequency / 1e6).toFixed(6)}</td>
              <td className="p-3">{t(`review.${item.status}`)}</td>
              <td className="p-3 flex gap-1">
                {iconAction(t('review.messages'), faList, () => { void viewDetail(item.id); })}
                {item.linkedQsoId && iconAction(t('review.openQso'), faArrowUpRightFromSquare, () => onOpenQso(item.callsign))}
                {item.status === 'recorded' && !item.syncQueued && iconAction(t('review.retrySync'), faCloudArrowUp, () => {
                  void api.retryIncompleteQsoSync(logBookId, item.id).then(refresh).catch(cause => setError(String(cause)));
                })}
              </td>
            </tr>)}
          </tbody>
        </table>
        {loading && <div className="p-6 flex justify-center"><Spinner size="sm" /></div>}
        {!loading && items.length === 0 && <p className="p-6 text-center text-muted">{t('review.empty')}</p>}
      </div>
      <div className="flex items-center justify-end gap-2">
        {iconAction(t('review.previous'), faArrowLeft, () => {
          const stack = [...cursorStack]; setCursor(stack.pop()); setCursorStack(stack);
        }, { variant: 'tertiary', isDisabled: cursorStack.length === 0 })}
        {iconAction(t('review.next'), faArrowRight, () => { setCursorStack([...cursorStack, cursor]); setCursor(nextCursor); },
          { variant: 'tertiary', isDisabled: !nextCursor })}
      </div>
      {job && (
        <Alert status={job.state === 'running' ? 'accent' : 'success'}>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{job.state === 'running' ? t('review.running') : t('review.finished')}</Alert.Title>
            <Alert.Description>
              {job.items.map(item => `${item.id.slice(0, 8)}: ${t(`review.result.${item.disposition}`)}${item.error ? ` (${item.error})` : ''}`).join(' | ')}
            </Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      <Modal.Backdrop isOpen={!!detail} onOpenChange={open => { if (!open) setDetail(null); }}>
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog className="max-w-2xl">
            <Modal.CloseTrigger />
            <Modal.Header><Modal.Heading>{detail?.callsign} | {t('review.messages')}</Modal.Heading></Modal.Header>
            <Modal.Body>
              <div className="space-y-1 text-sm font-mono">
                {detail?.messages.map((message, index) => <div key={`${message.slotStartMs}-${index}`}
                  className="grid grid-cols-[6rem_2rem_minmax(0,1fr)] gap-2 border-b border-separator py-2">
                  <span>{new Date(message.slotStartMs).toISOString().slice(11, 19)}</span>
                  <span className={message.direction === 'tx' ? 'text-accent' : 'text-success'}>{message.direction.toUpperCase()}</span>
                  <span className="min-w-0"><span className="break-all">{message.text}</span>
                    <span className="block text-xs text-muted">{t('review.audioOffset')}: {message.audioOffsetHz} Hz
                      {message.snr !== undefined ? ` | ${t('review.snr')}: ${message.snr} dB` : ''}</span>
                  </span>
                </div>)}
              </div>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      <Modal.Backdrop isOpen={!!preview} onOpenChange={open => { if (!open) setPreview(null); }}>
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog className="max-w-3xl">
            <Modal.CloseTrigger />
            <Modal.Header><Modal.Heading>{t('review.previewTitle')}</Modal.Heading></Modal.Header>
            <Modal.Body>
              <div className="space-y-2 text-sm">
                {preview?.map(item => <div key={item.id} className="grid grid-cols-[1fr_auto] gap-2 border-b border-separator py-2">
                  <div><span className="font-mono font-medium">{item.candidate?.callsign ?? item.id}</span>
                    {item.candidate && <span className="ml-2 text-muted">{new Date(item.candidate.startTime).toISOString().slice(0, 16)}Z | {item.candidate.mode} | {(item.candidate.frequency / 1e6).toFixed(6)} MHz | {item.candidate.reportSent}/{item.candidate.reportReceived}</span>}
                  </div><span className={item.disposition === 'ready' ? 'text-success' : 'text-warning'}>
                    {t(`review.result.${item.disposition}`)}</span>
                </div>)}
              </div>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={() => setPreview(null)}>{t('review.cancel')}</Button>
              <Button variant="primary" isPending={busy} isDisabled={!preview?.some(item => item.disposition === 'ready')}
                onPress={() => { void commit(); }}>
                {busy && <Spinner size="sm" color="current" />}
                {t('review.confirm')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </section>
  );
}
