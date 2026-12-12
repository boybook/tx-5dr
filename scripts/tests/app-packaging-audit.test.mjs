import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RUNTIME_ARTIFACTS,
  auditPackagedApp,
  resolveSpecifierStrictlyInApp,
} from '../app-packaging-audit.mjs';

function makeMinimalAppTree(baseDir) {
  const appRoot = path.join(baseDir, 'app');
  const write = (rel, content) => {
    const abs = path.join(appRoot, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  };

  write('package.json', JSON.stringify({ name: 'tx5dr', private: true }));
  write('packages/server/package.json', JSON.stringify({ name: '@tx5dr/server', type: 'module' }));
  write('packages/server/dist/index.js', "import 'node:fs';\nimport 'present-pkg';\nexport const ok = true;\n");
  write('packages/server/dist/generated/buildInfo.json', JSON.stringify({ version: '1.0.3' }));
  write('packages/server/dist/scripts/check-native-modules.js', 'export const NATIVE_MODULES = [];\n');
  write('packages/server/dist/scripts/server-launcher.js', "import 'node:child_process';\n");
  write('packages/server/dist/scripts/update-cli.js', "import '@tx5dr/core';\n");
  write('packages/desktop-supervisor/package.json', JSON.stringify({ name: '@tx5dr/desktop-supervisor', type: 'commonjs' }));
  write('packages/desktop-supervisor/dist/index.js', "const path = require('node:path');\nmodule.exports = { path };\n");
  write('packages/desktop-supervisor/dist/nativeRuntime.js', 'module.exports = {};\n');
  write('packages/client-tools/package.json', JSON.stringify({ name: '@tx5dr/client-tools', type: 'module' }));
  write('packages/client-tools/src/proxy.js', 'export const proxy = true;\n');
  write('packages/client-tools/src/remote-gateway.js', 'export const gw = true;\n');
  write('packages/web/dist/index.html', '<html></html>');
  write('node_modules/@tx5dr/contracts/package.json', JSON.stringify({ name: '@tx5dr/contracts', type: 'module', main: 'dist/index.js' }));
  write('node_modules/@tx5dr/contracts/dist/index.js', 'export const v = 1;\n');
  write('node_modules/@tx5dr/core/package.json', JSON.stringify({ name: '@tx5dr/core', type: 'module', main: 'dist/index.js' }));
  write('node_modules/@tx5dr/core/dist/index.js', "import '@tx5dr/contracts';\nexport const core = 1;\n");
  write('node_modules/@tx5dr/plugin-api/package.json', JSON.stringify({ name: '@tx5dr/plugin-api', type: 'module', main: 'dist/index.js', exports: { '.': './dist/index.js', './ui.css': './dist/ui.css' } }));
  write('node_modules/@tx5dr/plugin-api/dist/index.js', 'export const api = 1;\n');
  write('node_modules/@tx5dr/plugin-api/dist/ui.css', 'body {}\n');
  write('node_modules/@tx5dr/builtin-plugins/package.json', JSON.stringify({ name: '@tx5dr/builtin-plugins', type: 'module', main: 'dist/index.js' }));
  write('node_modules/@tx5dr/builtin-plugins/dist/index.js', 'export const BUILTIN_PLUGINS = [];\n');
  write('node_modules/present-pkg/package.json', JSON.stringify({ name: 'present-pkg', main: 'index.js' }));
  write('node_modules/present-pkg/index.js', 'module.exports = {};\n');

  return appRoot;
}

test('auditPackagedApp passes when all specifiers resolve strictly inside appRoot', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tx5dr-audit-pass-'));
  try {
    const appRoot = makeMinimalAppTree(tmp);
    const result = await auditPackagedApp(appRoot);
    assert.ok(result.checkedFiles > 0);
    assert.ok(result.checkedSpecifiers > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveSpecifierStrictlyInApp blocks ancestor node_modules fallback', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tx5dr-audit-ancestor-'));
  try {
    // Plant a package in the ANCESTOR directory (simulating monorepo root node_modules)
    const ancestorPkg = path.join(tmp, 'node_modules', 'leaked-ancestor-pkg');
    fs.mkdirSync(ancestorPkg, { recursive: true });
    fs.writeFileSync(path.join(ancestorPkg, 'package.json'), JSON.stringify({ name: 'leaked-ancestor-pkg', main: 'index.js' }));
    fs.writeFileSync(path.join(ancestorPkg, 'index.js'), 'module.exports = {};\n');

    const appRoot = makeMinimalAppTree(path.join(tmp, 'nested'));
    const serverIndex = path.join(appRoot, 'packages', 'server', 'dist', 'index.js');

    const res = resolveSpecifierStrictlyInApp('leaked-ancestor-pkg', serverIndex, appRoot);
    assert.equal(res.ok, false);
    assert.match(res.reason, /missing from packaged app\/node_modules/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('auditPackagedApp fails when server bundle imports a missing package or references a missing worker', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tx5dr-audit-fail-'));
  try {
    const appRoot = makeMinimalAppTree(tmp);
    fs.writeFileSync(
      path.join(appRoot, 'packages', 'server', 'dist', 'index.js'),
      "import 'totally-missing-dep';\nconst w = './ghost-worker-entry.js';\nexport { w };\n",
    );

    await assert.rejects(
      () => auditPackagedApp(appRoot),
      (error) => {
        assert.match(error.message, /totally-missing-dep/);
        assert.match(error.message, /ghost-worker-entry\.js/);
        return true;
      },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** Rearranges the Tauri-shaped minimal tree into another artifact's layout. */
function makeArtifactAppTree(baseDir, artifact) {
  const appRoot = makeMinimalAppTree(baseDir);
  const layout = RUNTIME_ARTIFACTS[artifact];
  for (const component of ['client-tools', 'desktop-supervisor']) {
    if (!layout.components.includes(component)) {
      fs.rmSync(path.join(appRoot, 'packages', component), { recursive: true, force: true });
    }
  }
  if (layout.webDir !== 'packages/web/dist') {
    fs.renameSync(path.join(appRoot, 'packages/web/dist'), path.join(appRoot, layout.webDir));
    fs.rmSync(path.join(appRoot, 'packages/web'), { recursive: true, force: true });
  }
  for (const model of ['model.onnx', 'model.onnx.json']) {
    const abs = path.join(appRoot, layout.resourcesDir, 'models', 'deepcw', model);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, '');
  }
  fs.writeFileSync(
    path.join(appRoot, 'bundle-manifest.json'),
    JSON.stringify({ layout: 'bundled', artifact, ...layout }),
  );
  return appRoot;
}

for (const artifact of ['linux', 'android', 'docker']) {
  test(`auditPackagedApp checks the ${artifact} layout named by bundle-manifest.json`, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `tx5dr-audit-${artifact}-`));
    try {
      const appRoot = makeArtifactAppTree(tmp, artifact);
      const result = await auditPackagedApp(appRoot);
      assert.equal(result.artifact, artifact);

      // The same tree is not valid Tauri resources: desktop-supervisor is required there.
      await assert.rejects(
        () => auditPackagedApp(appRoot, { layout: { artifact: 'tauri', ...RUNTIME_ARTIFACTS.tauri } }),
        /packages\/desktop-supervisor\/dist\/index\.js/,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

test('auditPackagedApp requires the launcher, web bundle, models and components of the layout', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tx5dr-audit-missing-'));
  try {
    const linuxRoot = makeArtifactAppTree(path.join(tmp, 'linux'), 'linux');
    fs.rmSync(path.join(linuxRoot, 'packages/server/dist/scripts/server-launcher.js'));
    fs.rmSync(path.join(linuxRoot, 'web/index.html'));
    fs.rmSync(path.join(linuxRoot, 'resources/models/deepcw/model.onnx'));
    await assert.rejects(
      () => auditPackagedApp(linuxRoot),
      (error) => {
        assert.match(error.message, /packages\/server\/dist\/scripts\/server-launcher\.js/);
        assert.match(error.message, /web\/index\.html/);
        assert.match(error.message, /resources\/models\/deepcw\/model\.onnx/);
        return true;
      },
    );

    const androidRoot = makeArtifactAppTree(path.join(tmp, 'android'), 'android');
    fs.rmSync(path.join(androidRoot, 'packages/client-tools/src/proxy.js'));
    await assert.rejects(() => auditPackagedApp(androidRoot), /packages\/client-tools\/src\/proxy\.js/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
