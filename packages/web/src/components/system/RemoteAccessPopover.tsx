import React, { useState, useEffect, useCallback } from 'react';
import { Popover, Button, Chip, InputGroup, Separator, TextField, Tooltip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faLink, faCopy, faCheck, faHouseLaptop, faShieldHalved } from '@fortawesome/free-solid-svg-icons';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '@tx5dr/core';
import type { NetworkInfo, RemoteAccessPreset, RemoteAccessSecurityStatus } from '@tx5dr/contracts';
import { useTranslation } from 'react-i18next';

interface RemoteAccessPopoverProps {
  clientCount: number;
}

export const RemoteAccessPopover: React.FC<RemoteAccessPopoverProps> = ({ clientCount }) => {
  const { t } = useTranslation();
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [settings, setSettings] = useState<RemoteAccessSecurityStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getNetworkInfo().then(info => { if (!cancelled) setNetworkInfo(info); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // 仅在 Popover 打开时加载网络信息
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    api.getNetworkInfo().then((info) => {
      if (!cancelled) setNetworkInfo(info);
    }).catch(() => {
      // 静默失败（可能没有权限）
    });
    api.getRemoteAccessSettings().then(value => {
      if (!cancelled) setSettings(value);
    }).catch(() => {});

    return () => { cancelled = true; };
  }, [isOpen]);

  const handleCopy = useCallback(async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      // 剪贴板 API 不可用时静默失败
    }
  }, []);

  const primaryUrl = networkInfo?.addresses?.[0]?.url;
  const supportedPresets = networkInfo?.supportedPresets ?? ['lan', 'public'];
  // External deployments cannot become loopback-only from this web UI.
  const rawPreset = settings?.preset ?? networkInfo?.exposure;
  const preset = rawPreset && supportedPresets.includes(rawPreset) ? rawPreset : 'lan';
  const isLocal = preset === 'local' && networkInfo?.supportsLocalOnly === true;

  const openAccessSettings = (remoteAccessPreset?: RemoteAccessPreset) => {
    setIsOpen(false);
    window.dispatchEvent(new CustomEvent('openSettingsModal', {
      detail: { tab: 'system', remoteAccessPreset },
    }));
  };

  return (
    <Popover
      isOpen={isOpen}
      onOpenChange={setIsOpen}
    >
      {/* The tooltip and the popover share the button; the tooltip is off while the popover is open. */}
      <Tooltip delay={300} isDisabled={isOpen}>
        <Button
          variant="ghost"
          size="sm"
          isIconOnly={clientCount <= 1}
          className={clientCount > 1 ? 'gap-1 px-2.5' : undefined}
          aria-label={t('common:remoteAccess.title')}
        >
          {/* A link: this page is what remote users open. The globe belongs to the live map. */}
          <FontAwesomeIcon icon={faLink} className="text-muted/75 text-sm" />
          {clientCount > 1 && (
            <span className="text-xs font-mono text-muted">
              {clientCount}
            </span>
          )}
        </Button>
        <Tooltip.Content>{t('common:remoteAccess.title')}</Tooltip.Content>
      </Tooltip>
      <Popover.Content placement="bottom end">
        <Popover.Dialog aria-label={t('common:remoteAccess.title')} className="p-0">
          <div className="w-72 p-3">
            <div className="mb-2 flex items-center justify-between gap-3">
              <h4 className="text-sm font-semibold text-foreground">
                {t('common:remoteAccess.title')}
              </h4>
              {preset && (
                <Chip size="sm" variant="soft" color={isLocal ? 'default' : preset === 'lan' ? 'accent' : 'warning'}>
                  <Chip.Label>
                    {t(`system.remoteAccessPreset.${preset}.title`)}
                  </Chip.Label>
                </Chip>
              )}
            </div>

            {isLocal ? (
              <div className="space-y-3">
                <div className="rounded-xl bg-default-soft px-3 py-3">
                  <p className="text-sm font-medium text-foreground">{t('common:remoteAccess.localTitle')}</p>
                  <p className="mt-1 text-xs leading-5 text-muted">{t('common:remoteAccess.localDescription')}</p>
                </div>

                <div className="grid gap-2">
                  <button
                    type="button"
                    className="rounded-xl border border-accent/30 bg-accent-soft/70 p-3 text-left transition hover:border-accent/60 dark:bg-accent/10"
                    onClick={() => openAccessSettings('lan')}
                  >
                    <div className="flex items-center gap-2 text-sm font-medium text-accent-soft-foreground dark:text-accent">
                      <FontAwesomeIcon icon={faHouseLaptop} />
                      {t('common:remoteAccess.enableLan')}
                    </div>
                    <p className="mt-1 text-xs leading-5 text-muted">{t('common:remoteAccess.enableLanDesc')}</p>
                  </button>
                  <button
                    type="button"
                    className="rounded-xl border border-separator bg-surface p-3 text-left transition hover:border-warning/60"
                    onClick={() => openAccessSettings('public')}
                  >
                    <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                      <FontAwesomeIcon icon={faShieldHalved} className="text-warning" />
                      {t('common:remoteAccess.configurePublic')}
                    </div>
                    <p className="mt-1 text-xs leading-5 text-muted">{t('common:remoteAccess.configurePublicDesc')}</p>
                  </button>
                </div>

                <p className="text-[11px] leading-4 text-muted/75">{t('common:remoteAccess.saveInSettingsHint')}</p>
              </div>
            ) : networkInfo && networkInfo.addresses.length > 0 ? (
              <>
                <p className="text-xs text-muted mb-2">
                  {t('common:remoteAccess.description')}
                </p>

                {/* 地址列表 */}
                <div className="space-y-1.5 mb-3">
                  {networkInfo.addresses.map((addr) => (
                    <TextField key={addr.ip} isReadOnly value={addr.url} aria-label={addr.url}>
                      <InputGroup variant="secondary" fullWidth>
                        <InputGroup.Input className="font-mono text-xs" />
                        <InputGroup.Suffix className="pr-1">
                          <Tooltip delay={300}>
                            <Button
                              size="sm"
                              variant="ghost"
                              isIconOnly
                              className="min-w-6 w-6 h-6"
                              onPress={() => handleCopy(addr.url)}
                              aria-label={t('common:remoteAccess.copyLink')}
                            >
                              <FontAwesomeIcon
                                icon={copiedUrl === addr.url ? faCheck : faCopy}
                                className={copiedUrl === addr.url ? 'text-success text-xs' : 'text-muted/75 text-xs'}
                              />
                            </Button>
                            <Tooltip.Content>{t('common:remoteAccess.copyLink')}</Tooltip.Content>
                          </Tooltip>
                        </InputGroup.Suffix>
                      </InputGroup>
                    </TextField>
                  ))}
                </div>

                {/* QR 码 */}
                {primaryUrl && (
                  <div className="flex flex-col items-center gap-1.5">
                    <div className="bg-white p-2 rounded-xl">
                      <QRCodeSVG value={primaryUrl} size={120} />
                    </div>
                    <span className="text-xs text-muted/75">
                      {t('common:remoteAccess.scanToAccess')}
                    </span>
                  </div>
                )}

                {/* 客户端数量 */}
                {clientCount > 1 && (
                  <>
                    <Separator className="my-2" />
                    <p className="text-xs text-muted/75 text-center">
                      {t('common:remoteAccess.clientCount', { count: clientCount })}
                    </p>
                  </>
                )}
                {settings && (
                  <>
                    <Separator className="my-3" />
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-medium text-foreground">{t('common:remoteAccess.publicViewer')}</p>
                        <p className="text-[11px] text-muted/75">{settings.allowPublicViewing ? t('common:remoteAccess.publicOn') : t('common:remoteAccess.loginRequired')}</p>
                      </div>
                      <Chip size="sm" variant="soft" color={settings.allowPublicViewing ? 'warning' : 'success'}>
                        <Chip.Label>
                          {settings.allowPublicViewing ? t('common:remoteAccess.enabled') : t('common:remoteAccess.disabled')}
                        </Chip.Label>
                      </Chip>
                    </div>
                  </>
                )}
                <Button fullWidth size="sm" variant="tertiary" className="mt-3" onPress={() => openAccessSettings()}>
                  {t('common:remoteAccess.manageSettings')}
                </Button>
              </>
            ) : networkInfo ? (
              <div className="space-y-3">
                <p className="text-xs text-muted/75">{t('common:remoteAccess.sameNetworkHint')}</p>
                <Button fullWidth size="sm" variant="tertiary" onPress={() => openAccessSettings()}>
                  {t('common:remoteAccess.manageSettings')}
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted/75">
                {t('common:status.loading')}
              </p>
            )}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
};
