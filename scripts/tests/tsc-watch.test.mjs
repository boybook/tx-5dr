import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const watcher = fileURLToPath(new URL('../tsc-watch.mjs', import.meta.url));

test('watch preserves restored outputs and emits real changes after diagnostics', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'tx5dr-tsc-watch-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const source = join(cwd, 'index.ts');
  const js = join(cwd, 'dist/index.js');
  const declaration = join(cwd, 'dist/index.d.ts');
  writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      outDir: 'dist', declaration: true, declarationMap: true, sourceMap: true, emitBOM: true,
      noEmitOnError: true, skipLibCheck: true, types: [],
    },
  }));
  writeFileSync(source, 'export type Key = string;\nexport const value = 1;');
  execFileSync(process.execPath, [tsc], { cwd });
  const missingMap = `${declaration}.map`;
  const expectedMap = readFileSync(missingMap);
  rmSync(missingMap);
  const outputs = [js, declaration, `${js}.map`];
  for (const file of outputs) utimesSync(file, 1000000000, 1000000000);
  const mtimes = () => outputs.map(file => statSync(file).mtimeMs);
  const restored = mtimes();

  const child = spawn(process.execPath, [watcher, '--preserveWatchOutput'], {
    cwd, stdio: ['ignore', 'pipe', 'inherit'], timeout: 30000,
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function nextBuild() {
    let output = '';
    while (true) {
      const { value, done } = await lines.next();
      assert.ok(!done, `Watcher exited before compilation completed: ${output}`);
      output += `${value}\n`;
      if (value.includes('Watching for file changes.')) return output;
    }
  }

  assert.match(await nextBuild(), /Found 0 errors/);
  assert.deepEqual(mtimes(), restored);
  assert.deepEqual(readFileSync(missingMap), expectedMap);
  writeFileSync(source, 'export type Key = number;\nexport const value = 1;');
  assert.match(await nextBuild(), /Found 0 errors/);
  assert.match(readFileSync(declaration, 'utf8'), /Key = number/);
  assert.equal(statSync(js).mtimeMs, restored[0]);

  writeFileSync(source, 'export const value: string = 2;');
  assert.match(await nextBuild(), /TS2322/);
  assert.equal(statSync(js).mtimeMs, restored[0]);
  writeFileSync(source, 'export const value = 2;');
  assert.match(await nextBuild(), /Found 0 errors/);
  assert.match(readFileSync(js, 'utf8'), /^\uFEFF[\s\S]*value = 2/);
});
