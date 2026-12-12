import { describe, expect, it } from 'vitest';
import type { AnyPluginDefinition } from '@tx5dr/plugin-api';
import { PluginStatusSchema } from '@tx5dr/contracts';
import { BUILTIN_PLUGINS } from '@tx5dr/builtin-plugins';
import { toPluginStatus, type LoadedPlugin } from '../types.js';

function loaded(definition: Partial<AnyPluginDefinition>): LoadedPlugin {
  return {
    definition: {
      apiVersion: 2,
      name: 'capability-probe',
      version: '1.0.0',
      type: 'utility',
      ...definition,
    } as AnyPluginDefinition,
    isBuiltIn: false,
  };
}

describe('toPluginStatus capabilities', () => {
  it('derives candidate filter and scoring tags from the declared hooks', () => {
    const status = toPluginStatus(loaded({
      hooks: {
        onFilterCandidates: (candidates) => candidates,
        onScoreCandidates: (candidates) => candidates,
      },
    }));

    expect(status.capabilities).toEqual(['candidate_filter', 'candidate_scoring']);
    expect(PluginStatusSchema.parse(status).capabilities).toEqual(['candidate_filter', 'candidate_scoring']);
  });

  it('omits capabilities for a plugin that declares none of the tagged hooks', () => {
    const status = toPluginStatus(loaded({ hooks: { onDecode: () => undefined } }));
    expect(status.capabilities).toBeUndefined();
  });

  it('tags the built-in selection plugins without naming them', () => {
    const byName = new Map(BUILTIN_PLUGINS.map((entry) => [
      entry.definition.name,
      toPluginStatus({ definition: entry.definition, isBuiltIn: true }).capabilities ?? [],
    ]));

    expect(byName.get('snr-filter')).toEqual(expect.arrayContaining(['candidate_filter', 'candidate_scoring']));
    expect(byName.get('callsign-filter')).toContain('candidate_filter');
    expect(byName.get('no-reply-memory-filter')).toContain('candidate_filter');
    expect(byName.get('worked-station-bias')).toContain('candidate_scoring');
    expect(byName.get('qso-udp-broadcast')).toEqual([]);
  });
});
