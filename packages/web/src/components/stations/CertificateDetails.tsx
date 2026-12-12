import React, { useState } from 'react';
import { Button } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCheck, faCopy } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import type { DesktopCertificateSummary } from '@tx5dr/contracts';

interface CertificateDetailsProps {
  fingerprint256: string;
  certificate?: DesktopCertificateSummary | null;
  previousFingerprint256?: string | null;
}

/** Fingerprint and certificate facts the operator compares with the station. */
export const CertificateDetails: React.FC<CertificateDetailsProps> = ({ fingerprint256, certificate, previousFingerprint256 }) => {
  const { t } = useTranslation('stations');
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(fingerprint256).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  const rows: Array<[string, string]> = [];
  if (certificate?.subject) rows.push([t('cert.subject'), certificate.subject]);
  if (certificate?.validTo) rows.push([t('cert.validTo'), certificate.validTo]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted">{t('cert.fingerprint')}</span>
        <div className="flex w-full items-start gap-1 rounded-xl bg-default py-1.5 pl-3 pr-1">
          <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all py-0.5 font-mono text-xs leading-5 text-foreground">
            {fingerprint256}
          </pre>
          <Button isIconOnly size="sm" variant="ghost" aria-label={t('cert.copy')} onPress={copy}>
            <FontAwesomeIcon icon={copied ? faCheck : faCopy} className="text-xs text-muted" />
          </Button>
        </div>
      </div>
      {previousFingerprint256 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted">{t('cert.previous')}</span>
          <p className="break-all rounded-xl bg-default px-3 py-2 font-mono text-xs leading-5 text-muted/75 line-through decoration-muted/50">
            {previousFingerprint256}
          </p>
        </div>
      )}
      {rows.length > 0 && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          {rows.map(([label, value]) => (
            <React.Fragment key={label}>
              <dt className="text-muted">{label}</dt>
              <dd className="min-w-0 break-words text-foreground">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
    </div>
  );
};
