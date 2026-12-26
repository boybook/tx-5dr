import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { buildNumber, includeActivity } from './activity-policy.mjs';

const args = process.argv.slice(2);
const require = createRequire(import.meta.url);
const dev = args[0] === 'dev' && process.env.TX5DR_ACTIVITY_DEV === '1';
const nativeOnly = args[0] === 'activity-build';
const armMac = process.platform === 'darwin' && process.arch === 'arm64' && !args.some(a => /x86_64|universal-apple/.test(a));
const mode = dev || nativeOnly ? 'required' : process.env.TX5DR_FT8_ACTIVITY || 'auto';
const run = (cmd, ...argv) => execFileSync(cmd, argv, { stdio: 'inherit' });
function prepareActivity() {
  const sdk = armMac && !['disabled','0'].includes(mode) ? execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], { encoding: 'utf8' }).trim() : '';
  if (!includeActivity(mode, armMac, sdk)) return;
  const out = resolve('src-tauri/target', dev ? 'ft8-dev' : 'ft8');
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  const identifier = config.identifier + (dev ? '.dev' : '');
  const version = config.version.split(/[-+]/)[0];
  const minimum = config.bundle.macOS.minimumSystemVersion;
  const bundleVersion = buildNumber();
  console.log(`Building ${identifier}.RadioWidget ${version} (${bundleVersion}) with SDK ${sdk}`);
  run('xcodebuild', '-quiet', '-project', 'macos/FT8.xcodeproj', '-scheme', 'RadioWidget',
    '-configuration', 'Release', '-destination', 'generic/platform=macOS', '-derivedDataPath', out,
    'ARCHS=arm64', 'CODE_SIGNING_ALLOWED=NO', `PRODUCT_BUNDLE_IDENTIFIER=${identifier}.RadioWidget`,
    `MARKETING_VERSION=${version}`, `CURRENT_PROJECT_VERSION=${bundleVersion}`, `MACOSX_DEPLOYMENT_TARGET=${minimum}`, 'build');
  const widget = `${out}/Build/Products/Release/RadioWidget.appex`;
  const dylib = `${out}/libFT8.dylib`;
  run('xcrun', 'swiftc', '-O', '-target', `arm64-apple-macosx${minimum}`, '-emit-library', '-module-name', 'RadioWidget',
    'macos/Shared.swift', 'macos/Bridge.swift', '-Xlinker', '-install_name', '-Xlinker', '@rpath/libFT8.dylib', '-o', dylib);
  const identity = dev || nativeOnly ? '-' : process.env.APPLE_SIGNING_IDENTITY || process.env.TX5DR_CODESIGN_IDENTITY_FULL || '-';
  const signing = ['--force', '--options', 'runtime', '--sign', identity];
  if (identity !== '-') signing.push('--timestamp');
  run('codesign', ...signing, '--entitlements', 'macos/Sandbox.plist', widget);
  run('codesign', ...signing, dylib);
  args.push('--config', JSON.stringify({ identifier, ...(dev ? { productName: 'TX-5DR Dev' } : {}), bundle: { macOS: { bundleVersion, signingIdentity: identity, files: {
    'PlugIns/RadioWidget.appex': widget, 'Frameworks/libFT8.dylib': dylib,
  } } } }));
}
if (dev) args.splice(0, 1, 'build', '--debug', '--bundles', 'app');
if (nativeOnly || (args[0] === 'build' && !args.includes('--no-bundle'))) prepareActivity();
if (nativeOnly) process.exit(0);
const result = spawnSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), ...args], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

if (dev && result.status === 0) {
  const app = resolve('src-tauri/target/debug/bundle/macos/TX-5DR Dev.app');
  run('node', '../../scripts/check-macos-live-activity.mjs', app, '--dev');
  if (!process.env.TX5DR_ACTIVITY_BUILD_ONLY) {
    const keys = ['TX5DR_DEV_NODE_PATH', 'TX5DR_SERVER_READY_FILE', 'TX5DR_APP_GATEWAY_PORT',
      'TX5DR_WEB_DEV_PORT', 'TX5DR_BACKEND_TARGET', 'WEB_PORT', 'PORT', 'TX5DR_RUNTIME_MANAGEMENT', 'EMBEDDED',
      'TX5DR_NETWORK_ACCESS_FILE', 'TX5DR_INTERNAL_SHUTDOWN_TOKEN'];
    const env = keys.filter(k => process.env[k]).flatMap(k => ['--env', `${k}=${process.env[k]}`]);
    run('open', '-W', '-n', ...env, '--env', `TX5DR_PROJECT_ROOT=${resolve('../..')}`, app);
  }
}
