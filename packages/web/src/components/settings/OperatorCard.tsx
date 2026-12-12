import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Chip,
  Description,
  FieldError,
  Input,
  Label,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faChevronRight, faRotateLeft, faTrash, faUser } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type { RadioOperatorConfig, UpdateRadioOperatorRequest } from '@tx5dr/contracts';
import { sanitizeCallsignInput, sanitizeGridInput } from '@tx5dr/contracts';
import { useConnection } from '../../store/radioStore';
import { isOperatorEnabled, setOperatorEnabled } from '../../utils/operatorPreferences';
import { OperatorPluginSettings } from './OperatorPluginSettings';
import { SETTINGS_CARD_CLASS_NAME, SETTINGS_CARD_PROPS } from './settingsCardStyles';
import { SettingsDraftProvider, useSettingsDraft, useSettingsDraftScope } from './settingsDraft';
import { SettingsList, SettingsRow } from './SettingsLayout';

export const CALLSIGN_MAX_LENGTH = 10;
export const DEFAULT_MAX_CONCURRENT_STREAMS = 3;
const MAX_CONCURRENT_STREAM_CHOICES = [1, 2, 3, 4, 5];

interface OperatorFields {
  myCallsign: string;
  myGrid: string;
  maxConcurrentStreams: number;
}

const fieldsOf = (operator: RadioOperatorConfig): OperatorFields => ({
  myCallsign: operator.myCallsign,
  myGrid: operator.myGrid ?? '',
  maxConcurrentStreams: operator.maxConcurrentStreams ?? DEFAULT_MAX_CONCURRENT_STREAMS,
});

/** The fields of a draft that differ from the saved values, as an update request. */
const changedFields = (saved: OperatorFields, draft: OperatorFields): UpdateRadioOperatorRequest => {
  const changes: UpdateRadioOperatorRequest = {};
  if (draft.myCallsign !== saved.myCallsign) changes.myCallsign = draft.myCallsign;
  if (draft.myGrid !== saved.myGrid) changes.myGrid = draft.myGrid;
  if (draft.maxConcurrentStreams !== saved.maxConcurrentStreams) changes.maxConcurrentStreams = draft.maxConcurrentStreams;
  return changes;
};

interface OperatorCardProps {
  operator: RadioOperatorConfig;
  /** Every operator's id, to tell the server which ones this client shows. */
  allOperatorIds: string[];
  syncProviderNames: string[];
  onOpenSync: (callsign: string) => void;
  onDelete: (operator: RadioOperatorConfig) => void;
  /** Called after this card's edits are saved, so the list can reload. */
  onSaved: () => void;
}

/**
 * One operator. The card is its own settings-draft scope, so its "unsaved" mark and
 * discard button cover the fields, "show on this client" and the plugin settings alike.
 */
export const OperatorCard: React.FC<OperatorCardProps> = (props) => (
  <SettingsDraftProvider>
    <OperatorCardContent {...props} />
  </SettingsDraftProvider>
);

const OperatorCardContent: React.FC<OperatorCardProps> = ({
  operator,
  allOperatorIds,
  syncProviderNames,
  onOpenSync,
  onDelete,
  onSaved,
}) => {
  const { t } = useTranslation('radio');
  const connection = useConnection();
  const scope = useSettingsDraftScope();

  const [saved, setSaved] = useState(() => fieldsOf(operator));
  const [draft, setDraft] = useState(saved);
  const [savedEnabled, setSavedEnabled] = useState(() => isOperatorEnabled(operator.id));
  const [enabled, setEnabled] = useState(savedEnabled);
  const [showErrors, setShowErrors] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(false);

  // When the list reloads, take the server's values, but keep a draft the user is still editing.
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(() => {
    const next = fieldsOf(operator);
    const previous = savedRef.current;
    setSaved(next);
    setDraft(current => (Object.keys(changedFields(previous, current)).length === 0 ? next : current));
  }, [operator]);

  const fieldChanges = changedFields(saved, draft);
  const fieldsDirty = Object.keys(fieldChanges).length > 0;
  const enabledDirty = enabled !== savedEnabled;

  useSettingsDraft({
    isDirty: fieldsDirty || enabledDirty,
    validate: () => {
      if (draft.myCallsign) return null;
      setShowErrors(true);
      return t('settings.callsignRequired');
    },
    save: async () => {
      if (fieldsDirty) {
        await api.updateOperator(operator.id, fieldChanges);
        setSaved(draft);
      }
      if (enabledDirty) {
        setOperatorEnabled(operator.id, enabled);
        setSavedEnabled(enabled);
        if (connection.state.isReady && connection.state.radioService) {
          connection.state.radioService.setClientEnabledOperators(allOperatorIds.filter(id => isOperatorEnabled(id)));
        }
      }
      setShowErrors(false);
      onSaved();
    },
    discard: () => {
      setDraft(saved);
      setEnabled(savedEnabled);
      setShowErrors(false);
    },
  });

  const dirty = Boolean(scope?.hasChanges);
  const callsignInvalid = showErrors && !draft.myCallsign;
  const summary = [draft.myGrid, enabled ? null : t('settings.hiddenOnThisClient')].filter(Boolean).join(' · ');

  return (
    <Card
      {...SETTINGS_CARD_PROPS}
      className={`${SETTINGS_CARD_CLASS_NAME} w-full gap-4 p-4 ${dirty ? 'border-warning/60' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-soft-foreground">
          <FontAwesomeIcon icon={faUser} className="text-sm" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h4 className="truncate text-base font-semibold text-foreground">
              {draft.myCallsign || t('settings.notSet')}
            </h4>
            {dirty && (
              <Chip size="sm" variant="soft" color="warning">
                <Chip.Label>{t('settings.unsaved')}</Chip.Label>
              </Chip>
            )}
          </div>
          {summary && <p className="truncate text-xs text-muted">{summary}</p>}
        </div>
        {dirty && (
          <Button size="sm" variant="ghost" onPress={() => scope?.discardAll()}>
            <FontAwesomeIcon icon={faRotateLeft} />
            {t('settings.discardChanges')}
          </Button>
        )}
        <Switch isSelected={enabled} onChange={setEnabled}>
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
            <Label className="text-sm text-muted">{t('settings.showOnThisClient')}</Label>
          </Switch.Content>
        </Switch>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <TextField
          fullWidth
          value={draft.myCallsign}
          onChange={(value) => setDraft(prev => ({ ...prev, myCallsign: sanitizeCallsignInput(value) }))}
          maxLength={CALLSIGN_MAX_LENGTH}
          isInvalid={callsignInvalid}
        >
          <Label>{t('settings.callsign')}</Label>
          <Input placeholder={t('settings.callsignPlaceholder')} autoCapitalize="characters" />
          {callsignInvalid && <FieldError>{t('settings.callsignRequired')}</FieldError>}
        </TextField>
        <TextField
          fullWidth
          value={draft.myGrid}
          onChange={(value) => setDraft(prev => ({ ...prev, myGrid: sanitizeGridInput(value) }))}
          maxLength={8}
        >
          <Label>{t('settings.grid')}</Label>
          <Input placeholder={t('settings.gridPlaceholder')} />
          <Description>{t('settings.gridDesc')}</Description>
        </TextField>
      </div>

      {syncProviderNames.length > 0 && (
        <button
          type="button"
          className="flex w-full items-center justify-between gap-3 rounded-xl border border-separator px-3 py-2.5 text-left transition-colors hover:bg-default-soft"
          onClick={() => onOpenSync(operator.myCallsign)}
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium">{t('settings.logSync')}</span>
            <span className="block truncate text-xs text-muted">{syncProviderNames.join(' / ')}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2 text-sm text-muted">
            {t('settings.configure')}
            <FontAwesomeIcon icon={faChevronRight} className="text-xs" />
          </span>
        </button>
      )}

      <div className="border-t border-separator pt-3">
        <button
          type="button"
          className="flex items-center gap-2 text-sm text-muted transition-colors hover:text-foreground"
          aria-expanded={isMoreOpen}
          onClick={() => setIsMoreOpen(open => !open)}
        >
          <FontAwesomeIcon
            icon={faChevronRight}
            className={`text-xs transition-transform duration-200 ${isMoreOpen ? 'rotate-90' : ''}`}
          />
          {t('settings.moreSettings')}
        </button>

        {/* Kept mounted while folded, so its drafts stay registered and are saved with the rest. */}
        <div className={isMoreOpen ? 'mt-3 flex flex-col gap-5' : 'hidden'}>
          <OperatorPluginSettings
            operatorId={operator.id}
            onInvalid={() => setIsMoreOpen(true)}
            leadingRows={(
              <SettingsRow
                label={t('settings.maxConcurrentStreams')}
                description={t('settings.maxConcurrentStreamsDesc')}
                control={(
                  <ToggleButtonGroup
                    size="sm"
                    aria-label={t('settings.maxConcurrentStreams')}
                    selectionMode="single"
                    disallowEmptySelection
                    selectedKeys={[String(draft.maxConcurrentStreams)]}
                    onSelectionChange={(keys) => {
                      const [key] = [...keys];
                      if (key !== undefined) setDraft(prev => ({ ...prev, maxConcurrentStreams: Number(key) }));
                    }}
                  >
                    {MAX_CONCURRENT_STREAM_CHOICES.map(count => (
                      <ToggleButton key={count} id={String(count)} className="min-w-9">{count}</ToggleButton>
                    ))}
                  </ToggleButtonGroup>
                )}
              />
            )}
          />

          <SettingsList>
            <SettingsRow
              label={t('settings.deleteOperator')}
              description={t('settings.deleteOperatorDesc')}
              control={(
                <Button size="sm" variant="danger-soft" onPress={() => onDelete(operator)}>
                  <FontAwesomeIcon icon={faTrash} />
                  {t('common:button.delete')}
                </Button>
              )}
            />
          </SettingsList>
        </div>
      </div>
    </Card>
  );
};
