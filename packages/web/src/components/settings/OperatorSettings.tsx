import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Description,
  Input,
  Label,
  Modal,
  Spinner,
  TextField,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlus } from '@fortawesome/free-solid-svg-icons';
import { api } from '@tx5dr/core';
import type { RadioOperatorConfig, CreateRadioOperatorRequest } from '@tx5dr/contracts';
import { SyncConfigModal } from '../logbook/SyncConfigModal';
import { MODES, getFourCharacterGrid, sanitizeCallsignInput, sanitizeGridInput } from '@tx5dr/contracts';
import { useConnection, useStationInfo } from '../../store/radioStore';
import { getHiddenOperatorIds } from '../../utils/operatorPreferences';
import { createLogger } from '../../utils/logger';
import { CALLSIGN_MAX_LENGTH, DEFAULT_MAX_CONCURRENT_STREAMS, OperatorCard } from './OperatorCard';
import { getAuthHeaders } from '../../utils/authHeaders';
import { SETTINGS_CARD_CLASS_NAME, SETTINGS_CARD_PROPS } from './settingsCardStyles';
import { SettingsPage } from './SettingsLayout';

const logger = createLogger('OperatorSettings');
const normalizeOperatorConfig = (operator: RadioOperatorConfig): RadioOperatorConfig => ({
  ...operator,
  myCallsign: sanitizeCallsignInput(operator.myCallsign),
  myGrid: operator.myGrid ? sanitizeGridInput(operator.myGrid) : operator.myGrid,
});

const createEmptyOperator = (grid: string): Partial<CreateRadioOperatorRequest> => ({
  myCallsign: '',
  myGrid: grid,
  frequency: undefined, // Optional: the full radio frequency (Hz) for no-radio mode
  maxConcurrentStreams: DEFAULT_MAX_CONCURRENT_STREAMS,
  transmitCycles: [0],
  mode: MODES.FT8,
});

/**
 * Operator settings. Each operator card declares its edits as settings drafts (see
 * settingsDraft.tsx), so the settings dialog's save button saves them; creating and
 * deleting an operator are actions and apply at once.
 */
export const OperatorSettings: React.FC = () => {
  const { t } = useTranslation('radio');
  const [operators, setOperators] = useState<RadioOperatorConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');

  const connection = useConnection();
  const stationInfo = useStationInfo();
  const stationGrid = stationInfo?.qth?.grid ?? '';
  const defaultOperatorGrid = getFourCharacterGrid(stationGrid) ?? '';

  // New operator
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isCreatingRequest, setIsCreatingRequest] = useState(false);
  const [newOperatorData, setNewOperatorData] = useState<Partial<CreateRadioOperatorRequest>>(
    () => createEmptyOperator(defaultOperatorGrid),
  );

  // Once the station grid loads (async), use it unless the user already typed one
  useEffect(() => {
    if (defaultOperatorGrid && !newOperatorData.myGrid) {
      setNewOperatorData(prev => ({ ...prev, myGrid: defaultOperatorGrid }));
    }
  }, [defaultOperatorGrid, newOperatorData.myGrid]);

  // Delete confirmation
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [operatorToDelete, setOperatorToDelete] = useState<RadioOperatorConfig | null>(null);

  // Log sync
  const [syncProviderNames, setSyncProviderNames] = useState<string[]>([]);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [syncModalCallsign, setSyncModalCallsign] = useState('');

  useEffect(() => {
    fetch('/api/sync/providers', { headers: getAuthHeaders() })
      .then(r => r.json())
      .then((data: { displayName: string }[]) => setSyncProviderNames(data.map(p => p.displayName)))
      .catch(() => {});
  }, []);

  const loadOperators = async () => {
    try {
      setLoading(true);
      const response = await api.getOperators();
      setOperators(response.data.map(normalizeOperatorConfig));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.loadFailed'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOperators();
  }, []);

  const createNewOperator = async () => {
    if (!newOperatorData.myCallsign) return;
    setIsCreatingRequest(true);
    try {
      const response = await api.createOperator({
        ...newOperatorData,
        myCallsign: sanitizeCallsignInput(newOperatorData.myCallsign),
        myGrid: sanitizeGridInput(newOperatorData.myGrid),
      } as CreateRadioOperatorRequest);

      // A new operator is shown by default (not in the hidden list); tell the server.
      if (response.data) {
        logger.info('New operator auto-enabled', { id: response.data.id, callsign: response.data.myCallsign });
        if (connection.state.isReady && connection.state.radioService) {
          const hiddenSet = new Set(getHiddenOperatorIds());
          const allIds = [...operators.map(op => op.id), response.data.id];
          connection.state.radioService.setClientEnabledOperators(allIds.filter(id => !hiddenSet.has(id)));
        }
      }
      await loadOperators();
      setIsCreateOpen(false);
      setNewOperatorData(createEmptyOperator(defaultOperatorGrid));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.createFailed'));
    } finally {
      setIsCreatingRequest(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteOperator(id);
      await loadOperators();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.deleteFailed'));
    } finally {
      setDeleteConfirmOpen(false);
      setOperatorToDelete(null);
    }
  };

  const renderNewOperatorFields = () => (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <TextField
        fullWidth
        value={newOperatorData.myCallsign || ''}
        onChange={(value) => setNewOperatorData(prev => ({ ...prev, myCallsign: sanitizeCallsignInput(value) }))}
        maxLength={CALLSIGN_MAX_LENGTH}
        isRequired
      >
        <Label>{t('settings.callsign')}</Label>
        <Input placeholder={t('settings.callsignPlaceholder')} autoCapitalize="characters" />
      </TextField>
      <TextField
        fullWidth
        value={newOperatorData.myGrid || ''}
        onChange={(value) => setNewOperatorData(prev => ({ ...prev, myGrid: sanitizeGridInput(value) }))}
        maxLength={8}
      >
        <Label>{t('settings.grid')}</Label>
        <Input placeholder={t('settings.gridPlaceholder')} />
        <Description>{t('settings.gridDesc')}</Description>
      </TextField>
    </div>
  );

  const renderCreateButton = () => (
    <Button
      variant="primary"
      onPress={() => { void createNewOperator(); }}
      isDisabled={!newOperatorData.myCallsign}
      isPending={isCreatingRequest}
    >
      {isCreatingRequest && <Spinner size="sm" color="current" />}
      {t('common:button.create')}
    </Button>
  );

  const renderLoading = () => (
    <div className="flex justify-center py-8">
      <div className="text-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent mx-auto"></div>
        <p className="text-xs text-muted mt-2">{t('common:status.loading')}</p>
      </div>
    </div>
  );

  const hasOperators = operators.length > 0;

  return (
    <>
    <SettingsPage
      title={t('settings.title')}
      description={t('settings.subtitle')}
    >
      {error && (
        <div className="rounded-2xl border border-danger/30 bg-danger-soft px-4 py-3">
          <p className="text-danger-soft-foreground text-sm">{error}</p>
        </div>
      )}

      <section className="flex flex-col gap-3">
        <div className="flex items-end justify-between gap-4 px-1">
          <div className="min-w-0">
            <h4 className="text-sm font-semibold text-foreground">{t('settings.operatorConfig')}</h4>
            <p className="mt-0.5 text-xs leading-5 text-muted">{t('settings.operatorConfigDesc')}</p>
          </div>
          {hasOperators && (
            <Button variant="secondary" onPress={() => setIsCreateOpen(true)}>
              <FontAwesomeIcon icon={faPlus} />
              {t('settings.newOperator')}
            </Button>
          )}
        </div>

        {loading && !hasOperators ? renderLoading() : hasOperators ? (
          operators.map(operator => (
            <OperatorCard
              key={operator.id}
              operator={operator}
              allOperatorIds={operators.map(op => op.id)}
              syncProviderNames={syncProviderNames}
              onOpenSync={(callsign) => {
                setSyncModalCallsign(callsign);
                setIsSyncModalOpen(true);
              }}
              onDelete={(target) => {
                setOperatorToDelete(target);
                setDeleteConfirmOpen(true);
              }}
              onSaved={() => { void loadOperators(); }}
            />
          ))
        ) : (
          // With no operator yet, the first one is created right here; there is nothing to cancel back to.
          <Card {...SETTINGS_CARD_PROPS} className={`${SETTINGS_CARD_CLASS_NAME} w-full gap-4 p-4 border-dashed`}>
            <h4 className="text-sm font-semibold text-foreground">{t('settings.newOperator')}</h4>
            {renderNewOperatorFields()}
            <div className="flex justify-end">{renderCreateButton()}</div>
          </Card>
        )}
      </section>
    </SettingsPage>

      {/* New operator */}
      <Modal.Backdrop isOpen={isCreateOpen} onOpenChange={setIsCreateOpen}>
        <Modal.Container size="md" placement="center" scroll="inside">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>{t('settings.newOperator')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>{renderNewOperatorFields()}</Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={() => setIsCreateOpen(false)}>
                {t('common:button.cancel')}
              </Button>
              {renderCreateButton()}
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      {/* Delete confirmation */}
      <Modal.Backdrop
        isOpen={deleteConfirmOpen}
        onOpenChange={(open) => {
          if (open) return;
          setDeleteConfirmOpen(false);
          setOperatorToDelete(null);
        }}
      >
        <Modal.Container size="sm" placement="center" scroll="inside">
        <Modal.Dialog>
          <Modal.CloseTrigger />
          <Modal.Header className="gap-1">
            <Modal.Heading className="text-lg font-semibold text-danger">{t('settings.deleteOperator')}</Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            {operatorToDelete && (
              <div className="space-y-3">
                <p className="text-muted">
                  {t('settings.deleteConfirm', { callsign: operatorToDelete.myCallsign })}
                </p>
                <div className="p-3 bg-warning-soft border border-warning/30 rounded-lg">
                  <p className="text-warning-soft-foreground text-sm">
                    {t('settings.deleteWarning')}
                  </p>
                </div>
              </div>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button
              variant="tertiary"
              onPress={() => {
                setDeleteConfirmOpen(false);
                setOperatorToDelete(null);
              }}
            >
              {t('common:button.cancel')}
            </Button>
            <Button
              variant="danger"
              onPress={() => {
                if (operatorToDelete) {
                  void handleDelete(operatorToDelete.id);
                }
              }}
            >
              {t('settings.confirmDelete')}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      {/* Log sync configuration */}
      <SyncConfigModal
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
        callsign={syncModalCallsign}
      />
    </>
  );
};
