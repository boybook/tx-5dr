import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '../..');
const temporaryRoot = mkdtempSync(join(tmpdir(), 'tx5dr-plugin-api-pack-'));
const stagingRoot = join(temporaryRoot, 'staging');
const tarballRoot = join(temporaryRoot, 'tarballs');
const consumerRoot = join(temporaryRoot, 'consumer');

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function localVersion(packageDirectory) {
  return JSON.parse(readFileSync(join(repoRoot, packageDirectory, 'package.json'), 'utf8')).version;
}

function stageAndPack(packageDirectory) {
  const source = join(repoRoot, packageDirectory);
  const destination = join(stagingRoot, packageDirectory);
  cpSync(source, destination, {
    recursive: true,
    filter(path) {
      return !path.includes(`${join('', 'node_modules')}`) && !path.endsWith('.tgz');
    },
  });
  const manifestPath = join(destination, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const localPackages = new Map([
    ['@tx5dr/contracts', localVersion('packages/contracts')],
    ['@tx5dr/core', localVersion('packages/core')],
    ['@tx5dr/plugin-api', localVersion('packages/plugin-api')],
  ]);
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    if (!manifest[field]) continue;
    for (const [name, version] of localPackages) {
      if (String(manifest[field][name] ?? '').startsWith('workspace:')) manifest[field][name] = version;
    }
  }
  delete manifest.devDependencies;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const output = execFileSync(
    'npm',
    ['pack', '--json', '--pack-destination', tarballRoot],
    { cwd: destination, encoding: 'utf8' },
  );
  const [{ filename }] = JSON.parse(output);
  return join(tarballRoot, filename);
}

try {
  mkdirSync(stagingRoot, { recursive: true });
  mkdirSync(tarballRoot, { recursive: true });
  mkdirSync(consumerRoot, { recursive: true });
  const contracts = stageAndPack('packages/contracts');
  const core = stageAndPack('packages/core');
  const pluginApi = stageAndPack('packages/plugin-api');
  const archive = execFileSync('tar', ['-tf', pluginApi], { encoding: 'utf8' });
  for (const asset of ['package/dist/ui.css', 'package/dist/contest-logbook-ui/contest-log.html', 'package/dist/contest-logbook-ui/assets/contest-log.js', 'package/dist/contest-logbook-ui/assets/contest-log.css']) {
    if (!archive.split('\n').includes(asset)) throw new Error(`missing packed contest logbook UI asset: ${asset}`);
  }

  writeFileSync(join(consumerRoot, 'package.json'), JSON.stringify({
    private: true,
    type: 'module',
  }, null, 2));
  run('npm', [
    'install',
    '--ignore-scripts', '--include=dev',
    '--no-audit',
    '--no-fund',
    contracts,
    core,
    pluginApi,
  ], consumerRoot);
  writeFileSync(join(consumerRoot, 'smoke.mjs'), `
import * as root from '@tx5dr/plugin-api';
import { readFileSync } from 'node:fs';
const ui = readFileSync(new URL(import.meta.resolve('@tx5dr/plugin-api/ui.css')), 'utf8');
if (!ui.includes('.tx5dr-button') || ui.includes('wavelog')) throw new Error('invalid packed shared UI stylesheet');
import * as toolkit from '@tx5dr/plugin-api/toolkit';
import * as contest from '@tx5dr/plugin-api/contest';
import * as ft8 from '@tx5dr/plugin-api/ft8';
import * as testing from '@tx5dr/plugin-api/testing';

const required = [
  [root.defineFT8Contest, 'root.defineFT8Contest'],
  [root.createContestQsoEnvelopeAdapter, 'root.createContestQsoEnvelopeAdapter'],
  [toolkit.buildCabrilloDocument, 'toolkit.buildCabrilloDocument'],
  [contest.composeFT8ContestPlugin, 'contest.composeFT8ContestPlugin'],
  [contest.createFT8ContestTestKit, 'contest.createFT8ContestTestKit'],
  [contest.standardFT8ContestLogbook, 'contest.standardFT8ContestLogbook'],
  [contest.defaultContestLogbook, 'contest.defaultContestLogbook'],
  [ft8.createStandardQSOPluginRuntime, 'ft8.createStandardQSOPluginRuntime'],
  [ft8.FT8MessageParser, 'ft8.FT8MessageParser'],
  [contest.createContestQsoEnvelopeAdapter, 'contest.createContestQsoEnvelopeAdapter'],
  [testing.createMockContext, 'testing.createMockContext'],
];
for (const [value, name] of required) {
  if (typeof value !== 'function') throw new Error('missing packed export: ' + name);
}
`);
  run(process.execPath, ['smoke.mjs'], consumerRoot);
  writeFileSync(join(consumerRoot, 'smoke.ts'), `
import type { QSOQueryFilter, StrategyRuntime, CapabilityTarget, CapabilityDescriptor, CapabilityValue } from '@tx5dr/plugin-api';
import type { DecodeAnnotation, PluginHooks } from '@tx5dr/plugin-api';
const tag: DecodeAnnotation = { callsign: 'K1ABC', label: 'DX', worked: false };
const hooks: PluginHooks = { onDecodeAnnotations: (_, scope) => scope.band === '20m' ? [tag] : [] };
void hooks;
const decorate: PluginHooks = { onDecodeAnnotations: rows => rows.map(({ messageId }) => ({
  messageId, row: { accentColor: 'secondary' },
  decorations: [{ target: 'sender', style: { color: 'rainbow', fontWeight: 'bold' } }],
  tags: [{ text: 'DX', style: { backgroundColor: { light: '#336699', dark: '#eeeeee' } } }],
})) };
void decorate;
const setup: import('@tx5dr/plugin-api').PluginDefinition['getSetupRequirement'] =
  ({ config }) => config.ready ? null : { messageKey: 'intro.pendingHint' };
void setup;
const category: import('@tx5dr/plugin-api').PluginSettingsCategory = 'assistant';
const placement: Pick<import('@tx5dr/plugin-api').PluginDefinition, 'settingsCategory'> = { settingsCategory: category };
void placement;
const targetedRecords: QSOQueryFilter = { ids: ['one'], mode: 'FT8' };
void targetedRecords;
const capabilityTarget: CapabilityTarget = { scope: 'channel', receiver: 0, channel: 0 };
const capabilityValue: CapabilityValue = 0.5;
const capabilityDescriptor: CapabilityDescriptor = {
  id: 'af_gain', category: 'audio', valueType: 'number', readable: true, writable: true,
  updateMode: 'event', hasSurfaceControl: false, labelI18nKey: 'radio:capability.af_gain.label',
  sessionId: 'session', target: capabilityTarget,
  display: { mode: 'value', unit: 'dB', transform: { scale: 60, offset: -60 } },
};
// @ts-expect-error Existing capability consumers continue to receive scalar values.
const nonScalarCapabilityValue: CapabilityValue = { lowHz: 30, highHz: 2700 };
void capabilityValue;
void capabilityDescriptor;
void nonScalarCapabilityValue;
import {
  cabrilloSubmission,
  defaultContestLogbook,
  CONTEST_SESSION_PERMISSIONS,
  composeFT8ContestPlugin,
  createContestQsoEnvelopeAdapter,
  createFT8ContestTestKit,
  defaultContestSession,
  defineFT8Contest,
  distancePoints,
  fixedWeekendEdition,
  gridExchange,
  requireExchangeAndFinalAck,
  type ContestWorkbenchViewModel,
} from '@tx5dr/plugin-api/contest';
import { buildCabrilloDocument } from '@tx5dr/plugin-api/toolkit';
import { createMockContext } from '@tx5dr/plugin-api/testing';

const sharedStateScope: NonNullable<Parameters<typeof defaultContestLogbook>[0]['stateScope']> = 'global';
void sharedStateScope;

const contest = defineFT8Contest({
  id: 'packed-consumer',
  rulesetVersion: '2026.1',
  edition: fixedWeekendEdition({
    id: '2026',
    startAt: '2026-01-03T00:00:00Z',
    endAt: '2026-01-04T00:00:00Z',
  }),
  bands: ['20M'],
  exchange: gridExchange(),
  completion: requireExchangeAndFinalAck(),
  scoring: distancePoints({ stepKm: 3000 }),
  submission: cabrilloSubmission({
    headers: () => [['CONTEST', 'PACKED-CONSUMER']],
    qsoLine: (qso) => 'QSO: ' + qso.callsign,
  }),
});
const plugin = composeFT8ContestPlugin({
  name: 'packed-consumer',
  version: '1.0.0',
  permissions: CONTEST_SESSION_PERMISSIONS,
  contest,
  session: defaultContestSession({
    create: () => ({ schemaVersion: 1, revision: 0 }),
  }),
  runtime: () => ({}) as StrategyRuntime,
});
const envelopeAdapter = createContestQsoEnvelopeAdapter(contest);
const envelope = envelopeAdapter.create({
  sent: { grid: 'PL04' },
  received: { grid: 'FN31' },
});
const viewModel: ContestWorkbenchViewModel = {
  schemaVersion: 1,
  contest: { id: contest.id, editionId: contest.edition.id, rulesetVersion: contest.rulesetVersion },
  health: { state: 'healthy', readable: true, writable: true, updatedAt: 1 },
  settings: { value: {}, valid: true, issues: [] },
  score: { claimedScore: 0, qsoPoints: 0, multiplierCount: 0 },
  qsos: [],
  review: { pendingCount: 0, issues: [] },
  import: { state: 'idle' },
  export: { formats: [] },
};
createFT8ContestTestKit(contest);
createMockContext();
buildCabrilloDocument({ headers: [], qsoLines: [] });
void plugin;
void viewModel;
void envelope;
`);
  writeFileSync(join(consumerRoot, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      allowSyntheticDefaultImports: true,
      esModuleInterop: true,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    },
    include: ['smoke.ts'],
  }, null, 2));
  run(process.execPath, [
    join(repoRoot, 'node_modules/typescript/bin/tsc'),
    '--project',
    join(consumerRoot, 'tsconfig.json'),
  ], consumerRoot);
  if (process.argv.includes('--ui-scaffolds')) {
    const cli = join(repoRoot, 'packages/create-tx5dr-plugin/dist/index.js');
    for (const template of ['ui-vanilla', 'ui-react', 'ui-vue']) {
      run(process.execPath, [cli, `smoke-${template}`, '--template', template, '--type', 'utility', '--lang', 'ts'], temporaryRoot);
      const project = join(temporaryRoot, `smoke-${template}`);
      run('npm', ['install', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund', contracts, core, pluginApi], project);
      run('npm', ['run', 'build'], project);
      run('npm', ['test', '--', '--pool=forks', '--maxWorkers=1'], project);
      const entry = readFileSync(join(project, 'src/index.ts'), 'utf8');
      if (!entry.includes("styles: 'standard'")) throw new Error(`missing standard styles in ${template}`);
      const stylesheet = readFileSync(join(project, template === 'ui-vanilla' ? 'ui/settings.css' : 'ui/src/App.css'), 'utf8');
      if (stylesheet.includes('.tx5dr-button {')) throw new Error(`duplicated control styles in ${template}`);
    }
    console.log('Packed SDK React, Vue and vanilla scaffold consumers passed.');
  }
  console.log('Packed @tx5dr/plugin-api consumer smoke passed.');
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}
