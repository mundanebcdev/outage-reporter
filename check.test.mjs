import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, send, toIntervals } from './check.mjs';

const TODAY = '2026-12-30';
const TOMORROW = '2026-12-31';
// Kyiv midnight in unix seconds.
const MIDNIGHT = { [TODAY]: 1798581600, [TOMORROW]: 1798668000 };

const hours = (changes = {}) =>
  Object.fromEntries(Array.from({ length: 24 }, (_, i) => [i + 1, changes[i + 1] ?? 'yes']));

const source = (days, { attention = null, ok = true } = {}) => ({
  fact: {
    data: Object.fromEntries(Object.entries(days).map(([date, h]) => [MIDNIGHT[date], { 'GPV37.1': h }])),
  },
  lastUpdateStatus: { ok },
  attention: attention && { text: attention },
});

const one = { [TODAY]: hours({ 1: 'no' }) };
const two = { ...one, [TOMORROW]: hours({ 24: 'no' }) };
const run = (data, state = null, today = TODAY) => check(data, '37.1', state, today);
const stateOf = (days, options) => run(source(days, options)).state;

test('merges half hours', () => {
  assert.deepEqual(toIntervals(hours({ 7: 'second', 8: 'no', 9: 'first' })), [['06:30', '08:30', 'off']]);
});

test('ends at 24:00', () => {
  assert.deepEqual(toIntervals(hours({ 23: 'no', 24: 'no' })), [['22:00', '24:00', 'off']]);
});

test('keeps possible outages apart', () => {
  assert.deepEqual(toIntervals(hours({ 1: 'no', 2: 'maybe', 3: 'mfirst', 5: 'msecond' })), [
    ['00:00', '01:00', 'off'],
    ['01:00', '02:30', 'maybe'],
    ['04:30', '05:00', 'maybe'],
  ]);
  const { message } = run(source({ [TODAY]: hours({ 1: 'no', 2: 'maybe' }) }));
  assert.match(message, /🟥🟥🟨🟨🟩🟩🟩🟩🟩🟩🟩🟩 00–06/u);
  assert.match(message, /🟨 01:00–02:00 можливе відключення/u);
  assert.match(message, /Разом: 🟩 22 год, 🟥 1 год, 🟨 1 год/u);
});

test('draws the whole day on the first run', () => {
  const { message } = run(source({ [TODAY]: hours({ 1: 'no', 7: 'second', 24: 'no' }) }));
  assert.equal(message, [
    'Графік: середа, 30 грудня',
    '',
    '🟥🟥🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 00–06',
    '🟩🟥🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 06–12',
    '🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 12–18',
    '🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟥🟥 18–24',
    '',
    '🟥 00:00–01:00 світла немає',
    '🟩 01:00–06:30 світло є',
    '🟥 06:30–07:00 світла немає',
    '🟩 07:00–23:00 світло є',
    '🟥 23:00–24:00 світла немає',
    '',
    'Разом: 🟩 21,5 год, 🟥 2,5 год',
    '',
    'Група 37.1',
  ].join('\n'));
});

test('says when a day has no outages', () => {
  assert.match(run(source({ [TODAY]: hours() })).message, /відключень не заплановано/);
});

test('stays silent without a change', () => {
  assert.equal(run(source(two), stateOf(two)).message, null);
});

test('reports a changed day with the previous intervals', () => {
  const { message } = run(source({ [TODAY]: hours({ 2: 'no' }) }), stateOf(one));
  assert.match(message, /Графік змінено[^]*01:00–02:00[^]*Було: 🟥 00:00–01:00/u);
});

test('reports a new day only', () => {
  const { message } = run(source(two), stateOf(one));
  assert.match(message, /Новий графік: четвер, 31 грудня/);
  assert.doesNotMatch(message, /30 грудня/);
});

test('stays silent at midnight and drops past days', () => {
  const result = run(source(two), stateOf(two), TOMORROW);
  assert.equal(result.message, null);
  assert.deepEqual(Object.keys(result.state.days), [TOMORROW]);
});

test('keeps a vanished day', () => {
  const state = stateOf(two);
  const result = run(source(one), state);
  assert.equal(result.message, null);
  assert.deepEqual(result.state, state);
});

test('reports a warning that appears, changes and goes away', () => {
  const on = run(source(one, { attention: 'A' }), stateOf(one));
  assert.match(on.message, /^⚠️ A/);
  assert.equal(run(source(one, { attention: 'A' }), on.state).message, null);
  assert.match(run(source(one, { attention: 'B' }), on.state).message, /^⚠️ B/);
  assert.match(run(source(one), on.state).message, /^Попередження знято: «A»/);
  assert.match(run(source(two, { attention: 'A' }), on.state).message, /^⚠️ A[^]*Новий графік/);
});

test('ignores a failed update', () => {
  assert.equal(run(source(two, { ok: false }), stateOf(one)), null);
});

test('fails on a missing group', () => {
  assert.throws(() => check(source(one), '1.2', null, TODAY), /Group 1\.2 is not in the schedule/);
});

test('fails on an unknown or missing value', () => {
  assert.throws(() => toIntervals(hours({ 5: 'later' })), /hour 5/);
  const short = hours();
  delete short[24];
  assert.throws(() => toIntervals(short), /hour 24/);
});

test('treats another group as a first run', () => {
  const { message, state } = run(source(one), { ...stateOf(one), group: '1.1' });
  assert.match(message, /^Графік: /);
  assert.equal(state.group, '37.1');
});

test('reports a Telegram rejection without the token', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: false, description: 'chat not found' }));
  await assert.rejects(send('secret', '1', 'x'), { message: 'Telegram rejected the message: chat not found' });
  globalThis.fetch.mock.mockImplementation(async (url) => { throw new TypeError(`bad URL ${url}`); });
  await assert.rejects(send('secret', '1', 'x'), { message: 'Telegram request failed: TypeError' });
});
