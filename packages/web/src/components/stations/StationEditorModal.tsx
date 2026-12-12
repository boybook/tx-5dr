import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Description,
  FieldError,
  InputGroup,
  Label,
  Modal,
  Spinner,
  TextField,
} from '@heroui/react';
import { AnimatePresence, motion } from 'framer-motion';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faLink, faTag } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { DesktopStationProbeResult } from '@tx5dr/contracts';
import { describeBridgeError, probeStationAddress, saveStation } from '../../utils/desktopStations';
import { CertificateDetails } from './CertificateDetails';
import { describeProbeFailure } from './stationText';

export interface StationEditorValue {
  id?: string;
  label: string;
  url: string;
}

interface StationEditorModalProps {
  isOpen: boolean;
  initial: StationEditorValue | null;
  onClose: () => void;
  onSaved?: (id: string) => void;
}

const reveal = {
  initial: { opacity: 0, height: 0 },
  animate: { opacity: 1, height: 'auto' },
  exit: { opacity: 0, height: 0 },
  transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] as const },
};

export const StationEditorModal: React.FC<StationEditorModalProps> = ({ isOpen, initial, onClose, onSaved }) => {
  const { t } = useTranslation('stations');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [probe, setProbe] = useState<DesktopStationProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLabel(initial?.label ?? '');
    setUrl(initial?.url ?? '');
    setProbe(null);
    setTrust(false);
    setError(null);
  }, [isOpen, initial]);

  const runProbe = async () => {
    setProbing(true);
    setError(null);
    try {
      setProbe(await probeStationAddress(url));
      setTrust(false);
    } catch (probeError) {
      setError(describeBridgeError(probeError));
    } finally {
      setProbing(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const trustFingerprint256 = trust && probe?.kind === 'certificate-untrusted' ? probe.certificate.fingerprint256 : null;
      const id = await saveStation({ id: initial?.id, label, url, trustFingerprint256 });
      onSaved?.(id);
      onClose();
    } catch (saveError) {
      const message = describeBridgeError(saveError);
      setError(message.startsWith('invalid_station_url') ? t('errors.invalidUrl') : t('errors.unknown', { message }));
    } finally {
      setSaving(false);
    }
  };

  const urlInvalid = probe?.kind === 'invalid-url';
  const probeFailure = probe && probe.kind !== 'ok' && probe.kind !== 'certificate-untrusted' && probe.kind !== 'invalid-url'
    ? describeProbeFailure(t, probe)
    : null;

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} variant="blur">
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Modal.Header>
              <Modal.Heading>{initial?.id ? t('editor.editTitle') : t('editor.addTitle')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="flex flex-col gap-5">
              <TextField autoFocus={!initial?.id} value={label} maxLength={80} onChange={setLabel}>
                <Label>{t('editor.label')}</Label>
                <InputGroup>
                  <InputGroup.Prefix>
                    <FontAwesomeIcon icon={faTag} className="text-sm text-muted/75" />
                  </InputGroup.Prefix>
                  <InputGroup.Input placeholder={t('editor.labelPlaceholder')} />
                </InputGroup>
              </TextField>
              <div className="flex items-start gap-2">
                <TextField
                  isRequired
                  className="min-w-0 flex-1"
                  value={url}
                  isInvalid={urlInvalid}
                  onChange={(next: string) => {
                    setUrl(next);
                    setProbe(null);
                    setTrust(false);
                  }}
                >
                  <Label>{t('editor.url')}</Label>
                  <InputGroup>
                    <InputGroup.Prefix>
                      <FontAwesomeIcon icon={faLink} className="text-sm text-muted/75" />
                    </InputGroup.Prefix>
                    <InputGroup.Input
                      className="font-mono text-sm"
                      placeholder={t('editor.urlPlaceholder')}
                      spellCheck="false"
                      autoCapitalize="off"
                      autoCorrect="off"
                    />
                  </InputGroup>
                  {urlInvalid ? <FieldError>{t('errors.invalidUrl')}</FieldError> : <Description>{t('editor.urlDescription')}</Description>}
                </TextField>
                <Button
                  variant="tertiary"
                  className="mt-6 shrink-0"
                  isPending={probing}
                  isDisabled={!url.trim()}
                  onPress={() => void runProbe()}
                >
                  {probing && <Spinner size="sm" color="current" />}
                  {t('actions.test')}
                </Button>
              </div>

              <AnimatePresence initial={false}>
                {probe?.kind === 'ok' && (
                  <motion.div key="ok" {...reveal} className="overflow-hidden">
                    <Alert status="success">
                      <Alert.Indicator />
                      <Alert.Content>
                        <Alert.Title>{t('probe.okTitle')}</Alert.Title>
                        <Alert.Description>{t('probe.okDescription', { version: probe.identity.hostVersion })}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  </motion.div>
                )}
                {probe?.kind === 'certificate-untrusted' && (
                  <motion.div key="cert" {...reveal} className="overflow-hidden">
                    <div className="flex flex-col gap-4">
                      <Alert status="warning">
                        <Alert.Indicator />
                        <Alert.Content>
                          <Alert.Title>{t('cert.untrustedTitle')}</Alert.Title>
                          <Alert.Description>{t('cert.untrustedBody')}</Alert.Description>
                        </Alert.Content>
                      </Alert>
                      <CertificateDetails fingerprint256={probe.certificate.fingerprint256} certificate={probe.certificate} />
                      <Checkbox isSelected={trust} onChange={setTrust}>
                        <Checkbox.Content>
                          <Checkbox.Control>
                            <Checkbox.Indicator />
                          </Checkbox.Control>
                          <span className="text-sm">{t('editor.trust')}</span>
                        </Checkbox.Content>
                      </Checkbox>
                    </div>
                  </motion.div>
                )}
                {probeFailure && (
                  <motion.div key="failure" {...reveal} className="overflow-hidden">
                    <Alert status="danger">
                      <Alert.Indicator />
                      <Alert.Content>
                        <Alert.Description>{probeFailure}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  </motion.div>
                )}
                {error && (
                  <motion.div key="error" {...reveal} className="overflow-hidden">
                    <Alert status="danger">
                      <Alert.Indicator />
                      <Alert.Content>
                        <Alert.Description>{error}</Alert.Description>
                      </Alert.Content>
                    </Alert>
                  </motion.div>
                )}
              </AnimatePresence>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="ghost" onPress={onClose}>{t('actions.cancel')}</Button>
              <Button variant="primary" type="submit" isPending={saving} isDisabled={!url.trim()}>
                {saving && <Spinner size="sm" color="current" />}
                {t('actions.save')}
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
};
