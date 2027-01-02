import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

// Uploads use synchronous CLI calls. Do not reuse HTTP sockets whose close
// events cannot be processed while those calls block the Node event loop.
export async function readReleaseResource(url, format = 'sha256', retryDelayMs = 1000) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { connection: 'close' }, signal: AbortSignal.timeout(600000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (attempt < 2 && [408, 429, 500, 502, 503, 504].includes(response.status)) {
          await setTimeout(retryDelayMs * 2 ** attempt);
          continue;
        }
        return { status: response.status };
      }
      if (format === 'json') return { status: response.status, value: await response.json() };
      const hash = crypto.createHash('sha256');
      for await (const chunk of response.body) hash.update(chunk);
      return { status: response.status, sha256: hash.digest('hex') };
    } catch (error) {
      const code = error.cause?.code || error.code || '';
      const transient = /^(UND_ERR_|ECONNRESET|ETIMEDOUT|EAI_AGAIN)/.test(code) || error.name === 'TimeoutError';
      if (!transient || attempt === 2) throw error;
      await setTimeout(retryDelayMs * (attempt + 1));
    }
  }
}

// Keep progress streaming even for very large uploads. Retain only the tail
// for transport error classification and never print the command arguments.
function transfer(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ossutil', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        tail = (tail + chunk).slice(-8192);
        process.stdout.write(chunk);
      });
    }
    child.once('error', reject);
    child.once('close', code => resolve({ code, tail }));
  });
}

export async function uploadOss(args, send = transfer, delayMs = 5000) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { code, tail } = await send(args);
    if (code === 0) return;
    const transient = /timed? ?out|connection reset|unexpected EOF|temporary failure|SlowDown|ServiceUnavailable|RequestTimeout|status(?: code)?:?\s*(408|429|500|502|503|504)\b/i.test(tail);
    if (!transient || attempt === 2) throw new Error(`OSS upload failed (exit ${code}, attempt ${attempt + 1})`);
    process.stderr.write(`Transient OSS error. Retrying upload (${attempt + 2}/3).\n`);
    await setTimeout(delayMs * 2 ** attempt);
  }
}
