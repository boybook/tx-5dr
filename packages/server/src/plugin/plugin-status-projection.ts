import type { PluginStatus, PluginSystemSnapshot } from '@tx5dr/contracts';

/** Diagnostic text can contain station-wide details; only administrators receive it. */
export function projectPluginStatus(status: PluginStatus, includeDiagnostics: boolean, canAccess?: (id: string) => boolean): PluginStatus {
  if (includeDiagnostics) return status;
  const { autoDisableInfo: _info, lastError: _error, ...metadata } = status;
  if (metadata.setupRequirements) {
    const visible = metadata.setupRequirements.filter(hint => hint.operatorId === undefined || canAccess?.(hint.operatorId));
    metadata.setupRequirements = visible.length ? visible : undefined;
  }
  return metadata;
}

export function projectPluginSnapshot(snapshot: PluginSystemSnapshot, includeDiagnostics: boolean, canAccess?: (id: string) => boolean): PluginSystemSnapshot {
  const projected = {
    ...snapshot,
    plugins: snapshot.plugins.map((plugin) => projectPluginStatus(plugin, includeDiagnostics, canAccess)),
  };
  if (!includeDiagnostics && snapshot.loadFailures) {
    projected.loadFailures = snapshot.loadFailures.map(({ message: _message, ...summary }) => summary);
  }
  return projected;
}
