/**
 * Test helper: logger records are single lines (`[Module] message {"json"}`).
 * Split a captured console call back into `[message, context]` so tests can
 * keep asserting on structured context.
 */
export function parseLogLine(line: unknown): [string, unknown?] {
  const text = String(line);
  for (let index = text.indexOf(' '); index >= 0; index = text.indexOf(' ', index + 1)) {
    const rest = text.slice(index + 1);
    if (!rest.startsWith('{') && !rest.startsWith('[')) continue;
    try {
      return [text.slice(0, index), JSON.parse(rest)];
    } catch {
      // Not the context suffix; keep scanning.
    }
  }
  return [text];
}

export function logCalls(spy: { mock: { calls: unknown[][] } }): Array<[string, unknown?]> {
  return spy.mock.calls.map(([line]) => parseLogLine(line));
}
