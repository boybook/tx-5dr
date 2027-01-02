import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { createMockContext } from '@tx5dr/plugin-api/testing';
import { FT8MessageParser } from '@tx5dr/plugin-api/ft8';
import { wwaHelperPlugin as plugin } from './index.js';

const { hooks } = plugin;
const now = Date.now();
const day = Math.floor(now / 86400000) * 86400000;
function row(text = 'CQ WWA BA7CK OL62', timestamp = now - 15000) {
  return { rawMessage: text, message: FT8MessageParser.parseMessage(text), timestamp,
    slotId: 'rx', df: 1100, dt: 0, snr: -8 };
}

async function setup(t, records = []) {
  const ctx = createMockContext({ permissions: plugin.permissions, config: { autoCall: true },
    callsign: 'BG5DRB', operator: { automation: { currentState: 'TX6' } } });
  const scope = { operatorId: ctx.operator.id, mode: 'FT8', band: '20m' };
  const tasks = [];
  ctx.lifecycle = { scheduleAfterStartup: (_, task) => tasks.push(task) };
  ctx.logbook.readQsoSnapshot = async ({ timeRange, mode, band }) => ({
    records: records.filter(r => r.startTime >= timeRange.start && r.startTime <= timeRange.end
      && r.band === band && r.mode === mode),
  });
  const load = async () => {
    plugin.onLoad(ctx);
    await tasks.pop()(new AbortController().signal);
  };
  await load();
  t.onTestFinished(() => plugin.onUnload(ctx));
  const propose = (message = row(), startMs = now) =>
    hooks.onAutoCallCandidate({ id: 'tx', mode: 'FT8', startMs }, [message], ctx);
  return { ctx, scope, propose, load };
}

test('exact CQ flag, sender only, recent cache survives reload and remains operator-local', async t => {
  const { ctx, scope, load } = await setup(t);
  const reply = row('JA1AAA BA7CK -05');
  const tags = r => hooks.onDecodeAnnotations([r], scope);
  assert.deepEqual(tags(row('CQ VE9WWAX FN43')), []);
  assert.deepEqual(tags(row('CQ WWAX BA7CK OL62')), []);
  assert.equal(tags(row())[0].worked, false);
  await hooks.onDecode([row()], ctx);
  plugin.onUnload(ctx);
  await load();
  assert.equal(tags(reply)[0].label, 'WWA');
  assert.deepEqual(tags(row('BA7CK JA1AAA -05')), []);
  assert.deepEqual(hooks.onDecodeAnnotations([reply], { ...scope, operatorId: 'other' }), []);
});

test('UTC rollover, exact callsign, band and mode, fresh snapshot before proposing', async t => {
  const qso = { callsign: 'BA7CK', band: '20m', mode: 'FT8', startTime: day };
  const records = [{ ...qso, mode: 'FT4' }, { ...qso, band: '40m' }, { ...qso, callsign: 'BA7CK/P' }];
  const { ctx, scope, propose } = await setup(t, records);
  assert.equal((await propose()).callsign, 'BA7CK');
  records.push(qso);
  assert.equal(await propose(), null);
  await hooks.onQSOComplete(qso, ctx);
  assert.equal(hooks.onDecodeAnnotations([row()], scope)[0].worked, true);
  const midnight = day + 86400000;
  assert.equal((await propose(row(undefined, midnight - 15000), midnight)).callsign, 'BA7CK');
});

test('no proposal from cached, stale, partial, suspect or self calls or unavailable log', async t => {
  const { ctx, propose } = await setup(t);
  assert.equal(plugin.settings.autoCall.default, false);
  await hooks.onDecode([row()], ctx);
  for (const input of [row('CQ BA7CK OL62'), row('CQ WWA BG5DRB OL32'), row(undefined, now - 30000),
    { ...row(), isPartialDecode: true }, { ...row(), reliability: { status: 'pending' } }]) {
    assert.equal(await propose(input), null);
  }
  await ctx.updateConfig({ autoCall: false });
  assert.equal(await propose(), null);
  await ctx.updateConfig({ autoCall: true });
  ctx.logbook.readQsoSnapshot = async () => { throw Error('offline'); };
  assert.equal(await propose(), null);
});

test('FT4 after a mode switch uses the current radio descriptor and 7.5 second slots', async t => {
  const { ctx } = await setup(t);
  const switched = { ...ctx, radio: { ...ctx.radio, mode: { engineMode: 'digital', mode: 'MFSK',
    submode: 'FT4', descriptor: { name: 'FT4', slotMs: 7500 } } } };
  const slot = { id: 'tx', mode: 'FT4', startMs: now };
  const rows = [row('CQ E2WWA NK92', now - 7500)];
  assert.equal((await hooks.onAutoCallCandidate(slot, rows, switched)).callsign, 'E2WWA');
  switched.radio.isConnected = false;
  assert.equal(await hooks.onAutoCallCandidate(slot, rows, switched), null);
});

test('plain CQ suffixes share the daily log with explicit CQ WWA', async t => {
  const records = [
    { callsign: '9M8WWA', band: '20m', mode: 'FT8', startTime: day },
    { callsign: '8A1WWA', band: '40m', mode: 'FT8', startTime: day },
    { callsign: 'E2WWA', band: '20m', mode: 'FT4', startTime: day },
  ];
  const { ctx, scope, propose } = await setup(t, records);
  const rows = ['CQ 8A1WWA OI33', 'CQ 9M8WWA OJ51', 'CQ E2WWA NK92'].map(text => row(text));
  await ctx.updateConfig({ autoCall: false });
  await hooks.onDecode(rows, ctx);
  const tags = hooks.onDecodeAnnotations(rows, scope);
  assert.deepEqual(tags.map(tag => [tag.label, tag.callsign, tag.worked]), [
    ['WWA', '8A1WWA', false], ['WWA', '9M8WWA', true], ['WWA', 'E2WWA', false],
  ]);
  assert.equal(await propose(rows[0]), null);
  await ctx.updateConfig({ autoCall: true });
  assert.equal((await propose(rows[0])).callsign, '8A1WWA');
  assert.equal(await propose(rows[1]), null);
  assert.equal(await propose(row('CQ WWA 9M8WWA OJ51')), null);
  assert.equal((await propose(rows[2])).callsign, 'E2WWA');
  const midnight = day + 86400000;
  vi.useFakeTimers({ now: midnight });
  t.onTestFinished(() => vi.useRealTimers());
  await hooks.onDecode([row(rows[1].rawMessage, midnight - 15000)], ctx);
  assert.equal(hooks.onDecodeAnnotations([rows[1]], scope)[0].worked, false);
  assert.equal((await propose(row(rows[1].rawMessage, midnight - 15000), midnight)).callsign, '9M8WWA');
});

test('suffix tags are sender-only and never authorize directed CQ or replies', async t => {
  const { scope, propose } = await setup(t);
  for (const text of ['CQ EU E2WWA NK92', 'CQ DX E2WWA NK92', 'CQ 123 E2WWA NK92', 'JA1AAA E2WWA -05']) {
    const input = row(text);
    assert.equal(hooks.onDecodeAnnotations([input], scope)[0].callsign, 'E2WWA');
    assert.equal(await propose(input), null);
  }
  for (const input of [row('E2WWA JA1AAA -05'), row('CQ E2WWA/P NK92'),
    { ...row('CQ E2WWA NK92'), isPartialDecode: true },
    { ...row('CQ E2WWA NK92'), reliability: { status: 'pending' } }]) {
    assert.deepEqual(hooks.onDecodeAnnotations([input], scope), []);
    assert.equal(await propose(input), null);
  }
});

test('decorates the CQ modifier and sender suffix while keeping worked tags plain', async t => {
  const { scope } = await setup(t, [{ callsign: '9M8WWA', band: '20m', mode: 'FT8', startTime: day }]);
  const rows = ['CQ 8A1WWA OI33', 'CQ 9M8WWA OJ51', 'CQ WWA BY2AA PN35', 'E2WWA JA1AAA -05', 'CQ WWA E2WWA NK92']
    .map((raw, i) => ({ ...row(raw), messageId: String(i) }));
  const tags = hooks.onDecodeAnnotations(rows, scope);
  assert.equal(tags.length, 4);
  assert.equal(tags[0].messageId, '0');
  assert.equal(tags[0].decorations[0].style.color, 'rainbow');
  const { start, end } = tags[0].decorations[0].target;
  assert.equal(rows[0].rawMessage.slice(start, end), 'WWA');
  assert.equal(tags[1].worked, true);
  assert.equal(tags[1].decorations, undefined);
  assert.equal(tags[2].messageId, '2');
  assert.deepEqual(tags[2].decorations, [{ target: 'modifier', style: { color: 'rainbow', fontWeight: 'bold' } }]);
  assert.deepEqual(tags[3].decorations.map(d => d.target), ['modifier', { start: 9, end: 12 }]);
});

test('display switches are independent of UTC worked status and autocall across reloads', async t => {
  const { ctx, scope, load, propose } = await setup(t, [
    { callsign: '9M8WWA', band: '20m', mode: 'FT8', startTime: day },
  ]);
  const rows = ['CQ 8A1WWA OI33', 'CQ 9M8WWA OJ51', 'CQ WWA BA7CK OL62']
    .map((text, i) => ({ ...row(text), messageId: String(i) }));
  for (const rainbowSuffix of [true, false]) {
    for (const showTag of [true, false]) {
      const settings = { rainbowSuffix, showTag };
      await ctx.updateConfig(settings);
      hooks.onConfigChange(settings, ctx);
      const annotations = hooks.onDecodeAnnotations(rows, scope);
      assert.deepEqual(annotations.map(a => a.worked), [false, true, false]);
      assert.deepEqual(annotations.map(a => !!a.decorations), [rainbowSuffix, false, rainbowSuffix]);
      assert.ok(annotations.every(a => a.label === (showTag ? 'WWA' : undefined)));
      assert.equal((await propose(rows[0])).callsign, '8A1WWA');
      assert.equal(await propose(rows[1]), null);
    }
  }
  plugin.onUnload(ctx);
  await load();
  assert.deepEqual(hooks.onDecodeAnnotations(rows, scope)[0], { callsign: '8A1WWA', worked: false });
  ctx.logbook.readQsoSnapshot = async () => { throw Error('offline'); };
  await hooks.onTimer('refresh', ctx);
  assert.deepEqual(hooks.onDecodeAnnotations(rows, scope), []);
});
