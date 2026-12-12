import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const { options, errors, watchOptions } = ts.parseCommandLine(['--watch', ...process.argv.slice(2)]);
if (errors.length) {
  for (const error of errors) process.stderr.write(`${ts.flattenDiagnosticMessageText(error.messageText, '\n')}\n`);
  process.exit(1);
}
const host = ts.createWatchCompilerHost(resolve('tsconfig.json'), options, ts.sys,
  ts.createEmitAndSemanticDiagnosticsBuilderProgram, undefined, undefined, watchOptions);

// Turbo may already have built or restored dist before the first watch emit.
// Compare the exact bytes (including the optional BOM) before notifying file watchers.
const writeFile = host.writeFile;
host.writeFile = (file, data, bom) => {
  try {
    if (readFileSync(file).equals(Buffer.from(bom ? `\uFEFF${data}` : data))) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  writeFile(file, data, bom);
};

ts.createWatchProgram(host);
