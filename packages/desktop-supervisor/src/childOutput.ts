import type { Readable } from 'node:stream';

/**
 * Consumes a supervised child's stdout/stderr for its whole life.
 *
 * Node writes to stdout/stderr pipes synchronously on Windows, so a pipe that
 * nobody reads blocks the child's event loop forever once the OS and stream
 * buffers fill. Every `stdio: 'pipe'` child of the supervisor must therefore be
 * drained. Children keep leveled logs in their own files, so output is only
 * forwarded at debug level; the stderr tail is kept to explain an exit.
 */
export interface ChildOutputSource {
  stdout?: Readable | null;
  stderr?: Readable | null;
}

export interface ChildOutputOptions {
  onLine?: (stream: 'stdout' | 'stderr', line: string) => void;
  tailLines?: number;
  maxLineLength?: number;
}

export interface ChildOutputDrain {
  /** Most recent stderr lines, oldest first. */
  recentStderr(): string[];
}

const DEFAULT_TAIL_LINES = 20;
const DEFAULT_MAX_LINE_LENGTH = 2000;

export function drainChildOutput(child: ChildOutputSource, options: ChildOutputOptions = {}): ChildOutputDrain {
  const tailLines = options.tailLines ?? DEFAULT_TAIL_LINES;
  const maxLineLength = options.maxLineLength ?? DEFAULT_MAX_LINE_LENGTH;
  const tail: string[] = [];

  const consume = (name: 'stdout' | 'stderr', stream: Readable | null | undefined) => {
    if (!stream) return;
    let pending = '';
    const emit = (raw: string) => {
      const line = raw.replace(/\r$/, '');
      if (!line) return;
      const bounded = line.length > maxLineLength ? `${line.slice(0, maxLineLength)}...` : line;
      if (name === 'stderr') {
        tail.push(bounded);
        if (tail.length > tailLines) tail.shift();
      }
      options.onLine?.(name, bounded);
    };
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) emit(line);
      // A child that never prints a newline must not grow this buffer unbounded.
      if (pending.length > maxLineLength) {
        emit(pending);
        pending = '';
      }
    });
    stream.on('end', () => {
      if (pending) emit(pending);
      pending = '';
    });
    // A broken pipe after the child exits is not actionable here.
    stream.on('error', () => undefined);
  };

  consume('stdout', child.stdout);
  consume('stderr', child.stderr);
  return { recentStderr: () => [...tail] };
}
