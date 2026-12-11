import * as React from 'react';
import {
  Button,
  Modal,
  Popover,
} from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import type {
  PluginPanelDescriptor,
  PluginPanelMetaPayload,
  PluginStatus,
  PluginSystemSnapshot,
  PluginUIPanelContributionGroup,
  PluginUIPageDescriptor,
} from '@tx5dr/contracts';
import { UserRole } from '@tx5dr/contracts';
import { usePluginSnapshot } from '../../../hooks/usePluginSnapshot';
import { usePluginPanelMeta, type PanelMeta } from '../../../hooks/usePluginPanelMeta';
import { useHasMinRole } from '../../../store/authStore';
import { resolvePluginLabel, resolvePluginLabelWithValues, resolvePluginName } from '../../../utils/pluginLocales';
import { openPluginPageWindow } from '../../../utils/windowManager';
import { PluginIframeHost } from '../../plugins/PluginIframeHost';
import { resolvePluginIcon, usePluginIconPacks } from '../../plugins/pluginIcons';

const GLOBAL_PLUGIN_OPERATOR_ID = '__global__';
const RADIO_CONTROL_TOOLBAR_SLOT = 'radio-control-toolbar';

const TOOLBAR_BUTTON_CLASS = 'text-muted/75 min-w-unit-6 min-w-6 w-6 h-6';
const TOOLBAR_ICON_CLASS = 'text-xs';

const POPOVER_SIZE_CLASS: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'w-64',
  md: 'w-80',
  lg: 'w-[28rem]',
};

const POPOVER_SCROLL_CLASS = 'max-h-[calc(100vh-5rem)] overflow-x-hidden overflow-y-auto overscroll-contain';

const POPOVER_MIN_HEIGHT: Record<'sm' | 'md' | 'lg', number> = {
  sm: 180,
  md: 260,
  lg: 360,
};

/** Plugin-declared modal sizes (v2 sm / 2xl / 4xl); v3 stops at "lg", so wider ones widen the dialog. */
const MODAL_SIZE: Record<'sm' | 'md' | 'lg', { container: 'sm' | 'lg'; dialogClassName: string }> = {
  sm: { container: 'sm', dialogClassName: '' },
  md: { container: 'lg', dialogClassName: 'max-w-2xl' },
  lg: { container: 'lg', dialogClassName: 'max-w-4xl' },
};

const MODAL_MIN_HEIGHT: Record<'sm' | 'md' | 'lg', number> = {
  sm: 260,
  md: 420,
  lg: 560,
};

interface ToolbarIconTooltipProps {
  label: string;
  children: React.ReactNode;
}

const ToolbarIconTooltip: React.FC<ToolbarIconTooltipProps> = ({ label, children }) => (
  <div className="relative flex items-center group/toolbar-tooltip">
    {children}
    <div
      aria-hidden="true"
      className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-surface px-2 py-1 text-[11px] text-foreground shadow-md opacity-0 transition-opacity duration-150 group-hover/toolbar-tooltip:opacity-100"
    >
      {label}
    </div>
  </div>
);

export interface RadioControlToolbarEntry {
  key: string;
  pluginName: string;
  pluginDisplayName: string;
  panel: PluginPanelDescriptor;
  page: PluginUIPageDescriptor;
  panelId: string;
  pageId: string;
  resolvedTitle: string;
  icon: string | undefined;
  openMode: 'popover' | 'modal' | 'page';
  uiSize: 'sm' | 'md' | 'lg';
  pluginGeneration: number;
  initialPanelMeta: PluginPanelMetaPayload[];
  meta: PanelMeta;
}

export function resolveRadioToolbarIcon(rawIcon: string | undefined): IconDefinition {
  return resolvePluginIcon(rawIcon);
}

function pluginMatchesToolbar(plugin: PluginStatus): boolean {
  return plugin.loaded !== false
    && plugin.enabled
    && plugin.type === 'utility'
    && (plugin.instanceScope ?? 'operator') === 'global';
}

function contributionGroupMatchesGlobal(group: PluginUIPanelContributionGroup): boolean {
  if (group.source === 'manifest') {
    return true;
  }
  return group.instanceTarget?.kind === 'global';
}

function getContributionGroupsForPlugin(
  plugin: PluginStatus,
  contributionGroups: PluginUIPanelContributionGroup[],
): PluginUIPanelContributionGroup[] {
  const matchingGroups = contributionGroups.filter((group) =>
    group.pluginName === plugin.name && contributionGroupMatchesGlobal(group)
  );
  const hasManifestGroup = matchingGroups.some((group) => group.source === 'manifest' || group.groupId === 'manifest');
  if (hasManifestGroup || (plugin.panels ?? []).length === 0) {
    return matchingGroups;
  }
  return [
    {
      pluginName: plugin.name,
      groupId: 'manifest',
      source: 'manifest',
      panels: plugin.panels ?? [],
    },
    ...matchingGroups,
  ];
}

function canAccessPage(page: PluginUIPageDescriptor, canAccessOperator: boolean, canAccessAdmin: boolean): boolean {
  return (page.accessScope ?? 'admin') === 'operator'
    ? canAccessOperator
    : canAccessAdmin;
}

export function getRadioControlToolbarEntries(params: {
  plugins: PluginStatus[];
  panelContributions?: PluginSystemSnapshot['panelContributions'];
  getMeta: (pluginName: string, operatorId: string, panelId: string) => PanelMeta;
  canAccessOperator: boolean;
  canAccessAdmin: boolean;
  pluginGeneration: number;
  initialPanelMeta: PluginPanelMetaPayload[];
}): RadioControlToolbarEntry[] {
  const {
    plugins,
    panelContributions = [],
    getMeta,
    canAccessOperator,
    canAccessAdmin,
    pluginGeneration,
    initialPanelMeta,
  } = params;

  return plugins.flatMap((plugin) => {
    if (!pluginMatchesToolbar(plugin)) {
      return [];
    }
    const pageById = new Map((plugin.ui?.pages ?? []).map((page) => [page.id, page]));
    const groups = getContributionGroupsForPlugin(plugin, panelContributions ?? []);
    return groups.flatMap((group) => group.panels.flatMap((panel) => {
      if (
        panel.slot !== RADIO_CONTROL_TOOLBAR_SLOT
        || panel.component !== 'iframe'
        || !panel.pageId
      ) {
        return [];
      }
      const page = pageById.get(panel.pageId);
      if (!page || !canAccessPage(page, canAccessOperator, canAccessAdmin)) {
        return [];
      }

      const meta = getMeta(plugin.name, GLOBAL_PLUGIN_OPERATOR_ID, panel.id);
      if (meta.visible === false) {
        return [];
      }

      const staticTitle = resolvePluginLabel(panel.title, plugin.name);
      const resolvedTitle = meta.title !== undefined && meta.title !== null
        ? resolvePluginLabelWithValues(meta.title, plugin.name, meta.titleValues)
        : staticTitle;
      const pluginDisplayName = resolvePluginName(plugin.name, plugin.name);

      return [{
        key: `${plugin.name}:${group.groupId}:${panel.id}`,
        pluginName: plugin.name,
        pluginDisplayName,
        panel,
        page,
        panelId: panel.id,
        pageId: panel.pageId,
        resolvedTitle: resolvedTitle.trim().length > 0 ? resolvedTitle : pluginDisplayName,
        icon: panel.icon,
        openMode: panel.openMode ?? 'popover',
        uiSize: panel.uiSize ?? 'md',
        pluginGeneration,
        initialPanelMeta,
        meta,
      }];
    }));
  });
}

const RadioControlToolbarButton: React.FC<{ entry: RadioControlToolbarEntry }> = ({ entry }) => {
  const [isModalOpen, setIsModalOpen] = React.useState(false);
  usePluginIconPacks();
  const icon = resolveRadioToolbarIcon(entry.icon);
  const commonButton = (
    <Button
      isIconOnly
      variant="ghost"
      size="sm"
      className={TOOLBAR_BUTTON_CLASS}
      aria-label={entry.resolvedTitle}
      onPress={entry.openMode === 'modal'
        ? () => setIsModalOpen(true)
        : entry.openMode === 'page'
          ? () => openPluginPageWindow({
            pluginName: entry.pluginName,
            pageId: entry.pageId,
            params: { panelId: entry.panelId, ...(entry.panel.params ?? {}) },
          })
          : undefined}
    >
      <FontAwesomeIcon icon={icon} className={TOOLBAR_ICON_CLASS} />
    </Button>
  );

  if (entry.openMode === 'page') {
    return (
      <ToolbarIconTooltip label={entry.resolvedTitle}>
        {commonButton}
      </ToolbarIconTooltip>
    );
  }

  if (entry.openMode === 'modal') {
    return (
      <>
        <ToolbarIconTooltip label={entry.resolvedTitle}>
          {commonButton}
        </ToolbarIconTooltip>
        <Modal.Backdrop isOpen={isModalOpen} onOpenChange={(open) => { if (!open) setIsModalOpen(false); }}>
          <Modal.Container size={MODAL_SIZE[entry.uiSize].container} scroll="inside" placement="center">
          <Modal.Dialog className={MODAL_SIZE[entry.uiSize].dialogClassName}>
            <Modal.CloseTrigger />
            <Modal.Header className="flex flex-col gap-0.5">
              <Modal.Heading>{entry.resolvedTitle}</Modal.Heading>
              <span className="text-xs font-normal text-muted/75">{entry.pluginDisplayName}</span>
            </Modal.Header>
            {/* Keep the iframe's corners inside the dialog's rounded bottom while it scrolls. */}
            <Modal.Body className="p-0 overflow-hidden rounded-b-2xl">
              <PluginIframeHost
                key={`${entry.pluginName}:${entry.pageId}:${entry.pluginGeneration}:modal`}
                pluginName={entry.pluginName}
                pageId={entry.pageId}
                params={{ panelId: entry.panelId, ...(entry.panel.params ?? {}) }}
                minHeight={MODAL_MIN_HEIGHT[entry.uiSize]}
                className="w-full"
              />
            </Modal.Body>
          </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </>
    );
  }

  return (
    <ToolbarIconTooltip label={entry.resolvedTitle}>
      <Popover>
        {commonButton}
        <Popover.Content
          placement="bottom start"
          className={`max-w-[calc(100vw-2rem)] p-0 ${POPOVER_SCROLL_CLASS} ${POPOVER_SIZE_CLASS[entry.uiSize]}`}
        >
          <Popover.Dialog aria-label={entry.resolvedTitle} className="p-0">
          <PluginIframeHost
            key={`${entry.pluginName}:${entry.pageId}:${entry.pluginGeneration}:popover`}
            pluginName={entry.pluginName}
            pageId={entry.pageId}
            params={{ panelId: entry.panelId, ...(entry.panel.params ?? {}) }}
            minHeight={POPOVER_MIN_HEIGHT[entry.uiSize]}
            className="w-full"
          />
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
    </ToolbarIconTooltip>
  );
};

export const RadioControlPluginToolbar: React.FC = () => {
  const pluginSnapshot = usePluginSnapshot();
  const getMeta = usePluginPanelMeta(pluginSnapshot.panelMeta);
  const canAccessOperator = useHasMinRole(UserRole.OPERATOR);
  const canAccessAdmin = useHasMinRole(UserRole.ADMIN);

  const entries = React.useMemo(() => getRadioControlToolbarEntries({
    plugins: pluginSnapshot.plugins,
    panelContributions: pluginSnapshot.panelContributions,
    getMeta,
    canAccessOperator,
    canAccessAdmin,
    pluginGeneration: pluginSnapshot.generation,
    initialPanelMeta: pluginSnapshot.panelMeta ?? [],
  }), [
    canAccessAdmin,
    canAccessOperator,
    getMeta,
    pluginSnapshot.generation,
    pluginSnapshot.panelContributions,
    pluginSnapshot.panelMeta,
    pluginSnapshot.plugins,
  ]);

  if (entries.length === 0) {
    return null;
  }

  return (
    <>
      {entries.map((entry) => (
        <RadioControlToolbarButton key={entry.key} entry={entry} />
      ))}
    </>
  );
};
