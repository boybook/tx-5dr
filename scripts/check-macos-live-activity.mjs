import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const doctor = args.includes('--doctor');
const id = args.includes('--dev') ? 'com.tx5dr.app.dev' : 'com.tx5dr.app';
const run = (cmd, ...argv) => execFileSync(cmd, argv, { encoding: 'utf8' }).trim();
const registration = () => run('pluginkit', '-m', '-A', '-D', '-v', '-i', `${id}.RadioWidget`);
if (doctor) {
  console.log('Hardware', run('sysctl', '-n', 'hw.model'), 'macOS', run('sw_vers', '-productVersion'));
  console.log('SDK', run('xcrun', '--sdk', 'macosx', '--show-sdk-version'));
  const all = registration();
  console.log('Registered extensions', all);
  if ((all.match(/RadioWidget\.appex/g) || []).length > 1) console.warn('Multiple FT8 extensions registered. Compare the selected path below.');
}
const registered = doctor && run('pluginkit','-m','-v','-i',`${id}.RadioWidget`).match(/(\/.*\.app)\/Contents\/PlugIns\//)?.[1];
if (doctor && !registered) console.warn('No active FT8 registration. Checking the on-disk build only.');
const app = resolve(args.find(a => !a.startsWith('--')) || registered || fileURLToPath(new URL('../packages/tauri-app/src-tauri/target/release/bundle/macos/TX-5DR.app',import.meta.url)));
const extension = `${app}/Contents/PlugIns/RadioWidget.appex`;
const bridge = `${app}/Contents/Frameworks/libFT8.dylib`;
const read = (bundle, key) => run('plutil', '-extract', key, 'raw', `${bundle}/Contents/Info.plist`);
assert.ok(existsSync(bridge) && existsSync(extension), `Missing native components in ${app}`);
assert.equal(read(app,'CFBundleIdentifier'), id);
assert.equal(read(extension,'CFBundleIdentifier'), `${id}.RadioWidget`);
assert.equal(read(extension,'NSExtension.NSExtensionPointIdentifier'), 'com.apple.widgetkit-extension');
assert.equal(read(app,'NSSupportsLiveActivities'), 'true');
assert.equal(read(extension,'CFBundleVersion'), read(app,'CFBundleVersion'));
assert.equal(read(extension,'CFBundleShortVersionString'), read(app,'CFBundleShortVersionString').split(/[-+]/)[0]);
for (const file of [bridge, `${extension}/Contents/MacOS/RadioWidget`]) run('lipo', file, '-verify_arch', 'arm64');
assert.match(run('nm','-gU',bridge), /_tx5dr_live_activity_async$/m);
run('codesign','--verify','--deep','--strict',app);
const entitlements = execFileSync('codesign',['-d','--entitlements',':-',extension],{stdio:['ignore','pipe','pipe']});
const permissions = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: entitlements, encoding: 'utf8' }));
assert.equal(permissions['com.apple.security.app-sandbox'], true);
if (process.env.REQUIRE_DEVELOPER_ID === 'true') {
  const teams = [app, extension, bridge].map(file => {
    const signature = spawnSync('codesign',['-dvv',file],{encoding:'utf8'}).stderr;
    assert.match(signature,/Authority=Developer ID Application:/);
    assert.match(signature,/flags=.*runtime/);
    const team = signature.match(/TeamIdentifier=([A-Z0-9]{10})\b/)?.[1];
    assert.ok(team);
    return team;
  });
  assert.equal(new Set(teams).size,1);
}
console.log('FT8 verified',app,read(app,'CFBundleVersion'));
