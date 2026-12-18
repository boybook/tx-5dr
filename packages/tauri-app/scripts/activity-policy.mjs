export function includeActivity(mode, armMac, sdk) {
  if (mode === 'disabled' || mode === '0') return false;
  if (!['auto', 'required'].includes(mode)) throw Error(`Unknown TX5DR_FT8_ACTIVITY: ${mode}`);
  const [major, minor] = (sdk || '').split('.').map(Number);
  const enabled = armMac && (major > 27 || (major === 27 && minor >= 3));
  if (!enabled && mode === 'required') throw Error('FT8 requires an arm64 macOS build and macOS SDK 27.3+');
  return enabled;
}

// Numeric CFBundleVersion. The same value is passed to Tauri and the extension.
export function buildNumber(now = Date.now()) {
  const seconds = Math.floor((now - Date.UTC(2026, 0, 1)) / 1000);
  if (seconds < 0) throw Error('Invalid build timestamp');
  // Four digits, then two and two. Local iterations never share a build across days.
  const day = Math.floor(seconds / 86400);
  const tick = Math.floor((seconds % 86400) / 9);
  return `${day + 1}.${Math.floor(tick / 100)}.${tick % 100}`;
}
