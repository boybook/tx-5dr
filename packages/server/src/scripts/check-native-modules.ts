import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Native module diagnostic script — runs as an isolated child process.
 *
 * Sequentially attempts to import each native module used by the server.
 * The parent process (electron-main) reads stdout line-by-line to determine
 * which modules loaded and which failed or crashed the process.
 *
 * Protocol (one line per event, flushed immediately):
 *   CHECKING:<module>   — about to load <module>
 *   OK:<module>         — import succeeded
 *   FAIL:<module>:<msg> — import threw a JS error (process still alive)
 *   DONE               — all checks finished
 *
 * If the process dies between CHECKING:X and the corresponding OK/FAIL,
 * module X caused a fatal crash (e.g. native binding segfault).
 */

export const NATIVE_MODULES = [
  'audify',
  'serialport',
  'bcrypt',
  'node-datachannel',
  'rubato-fft-node',
  'rasterwave-node',
  'hamlib',
  'icom-wlan-node',
  'node-wav',
  'onnxruntime-node',
  'wsjtx-lib',
  '@boybook/ft8rs-node',
];

export const DEGRADABLE_NATIVE_MODULES = new Set([
  '@boybook/ft8rs-node',
  'node-datachannel',
  'rasterwave-node',
]);

/**
 * onnxruntime-node >= 1.24 dropped upstream Intel macOS (darwin-x64) prebuilts.
 * Keep onnxruntime-node required on all other platforms (including Windows, where
 * loading it catches missing MSVC CRT DLLs at startup), while allowing Intel Mac
 * builds to start with DeepCW gracefully degraded.
 */
export function isDegradableNativeModule(
  moduleName: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean {
  if (DEGRADABLE_NATIVE_MODULES.has(moduleName)) {
    return true;
  }
  return moduleName === 'onnxruntime-node' && platform === 'darwin' && arch === 'x64';
}

export type NativeModuleImporter = (moduleName: string) => Promise<unknown>;
export type NativeModuleLineWriter = (line: string) => void;

function defaultWriteLine(line: string): void {
  process.stdout.write(line + '\n');
}

export async function runNativeModulePreflight({
  importer = (moduleName: string) => import(moduleName),
  writeLine = defaultWriteLine,
  platform = process.platform,
  arch = process.arch,
}: {
  importer?: NativeModuleImporter;
  writeLine?: NativeModuleLineWriter;
  platform?: NodeJS.Platform;
  arch?: string;
} = {}): Promise<boolean> {
  let blockingFailure = false;

  for (const mod of NATIVE_MODULES) {
    writeLine(`CHECKING:${mod}`);
    try {
      await importer(mod);
      writeLine(`OK:${mod}`);
    } catch (err: unknown) {
      if (!isDegradableNativeModule(mod, platform, arch)) {
        blockingFailure = true;
      }
      const msg = err instanceof Error ? err.message : String(err);
      // Keep message on a single line so the parent parser stays simple
      writeLine(`FAIL:${mod}:${msg.replace(/\n/g, ' ')}`);
    }
  }
  writeLine('DONE');
  return !blockingFailure;
}

export async function main(): Promise<number> {
  const allOk = await runNativeModulePreflight();
  return allOk ? 0 : 1;
}

function isDirectEntryRun(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isDirectEntryRun()) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  }).catch((err) => {
    defaultWriteLine(`ERROR:${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
