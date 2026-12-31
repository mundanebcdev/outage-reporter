import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, remind, send, toIntervals } from './check.mjs';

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
const kyiv = (time, date = TODAY) => new Date(`${date}T${time}:00+02:00`);
const NOON = kyiv('12:00');
const run = (data, state = null, now = NOON) => check(data, '37.1', state, now);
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
});

test('writes every period of the day on the first run', () => {
  const { message } = run(source({ [TODAY]: hours({ 1: 'no', 7: 'second', 11: 'maybe', 12: 'maybe', 24: 'no' }) }));
  assert.equal(message, [
    'Графік: середа, 30 грудня',
    '',
    '🔴 00:00 – 01:00  (1 год)',
    '🟢 01:00 – 06:30  (5,5 год)',
    '🔴 06:30 – 07:00  (0,5 год)',
    '🟢 07:00 – 10:00  (3 год)',
    '🟡 10:00 – 12:00  (2 год, можливе відключення)',
    '🟢 12:00 – 23:00  (11 год)',
    '🔴 23:00 – 24:00  (1 год)',
    '',
    'Без світла: 2,5 год',
  ].join('\n'));
});

test('says when a day has no outages', () => {
  assert.equal(run(source({ [TODAY]: hours() })).message,
    'Графік: середа, 30 грудня\n\n🟢 Світло є весь день, відключень не заплановано');
});

test('stays silent without a change', () => {
  assert.equal(run(source(two), stateOf(two)).message, null);
});

// Half hours of 04:00 to 07:30.
const morning = { 5: 'no', 6: 'no', 7: 'no', 8: 'first' };
const range = (from, to, value = 'no') =>
  Object.fromEntries(Array.from({ length: to - from }, (_, i) => [from + i + 1, value]));
const changed = (before, after) => {
  const { message } = run(source({ [TODAY]: hours(after) }), stateOf({ [TODAY]: hours(before) }));
  return message.slice(message.indexOf('Що змінилося:'));
};

test('omits the total without a definite outage', () => {
  const { message } = run(source({ [TODAY]: hours(range(18, 20, 'maybe')) }));
  assert.doesNotMatch(message, /Без світла/);
});

// Today ends with light from 23:30, tomorrow starts with light until 06:00.
const late = { ...range(18, 23), 24: 'first' };
const early = range(6, 9);
const lines = (message) => message.split('\n');

test('joins the first period of tomorrow without a repeat of today', () => {
  const { message, state } = run(source({ [TODAY]: hours(late), [TOMORROW]: hours(early) }), stateOf({ [TODAY]: hours(late) }));
  assert.equal(message, [
    'Новий графік: четвер, 31 грудня',
    '',
    '🟢 23:30 – 06:00  (6,5 год)',
    '🔴 06:00 – 09:00  (3 год)',
    '🟢 09:00 – 24:00  (15 год)',
    '',
    'Без світла: 3 год',
  ].join('\n'));
  assert.deepEqual(state.days[TOMORROW], [['06:00', '09:00', 'off']]);
});

test('joins the last period of today and keeps the total per day', () => {
  const { message } = run(source({ [TODAY]: hours({ 1: 'no', 24: 'no' }), [TOMORROW]: hours(range(0, 2)) }));
  assert.match(message, /🔴 23:00 – 02:00  \(3 год\)\n\nБез світла: 2 год\n\nГрафік/);
});

test('does not join different kinds or a full day', () => {
  for (const tomorrow of [range(0, 2), {}, range(0, 24)]) {
    const { message } = run(source({ [TODAY]: hours(range(18, 20)), [TOMORROW]: hours(tomorrow) }));
    const today = message.slice(0, message.indexOf('31 грудня'));
    assert.match(today, /🟢 20:00 – 24:00  \(4 год\)/);
  }
  const { message } = run(source({ [TODAY]: hours(), [TOMORROW]: hours(early) }));
  assert.ok(lines(message).includes('🟢 00:00 – 06:00  (6 год)'));
});

test('does not join days that are not adjacent', () => {
  const state = { group: '37.1', days: { '2027-01-01': [['06:00', '09:00', 'off']] }, attention: null, reminded: [] };
  const { message } = run(source({ [TODAY]: hours(early) }), state);
  assert.ok(lines(message).includes('🟢 09:00 – 24:00  (15 год)'));
});

test('lists the periods and what changed', () => {
  const state = stateOf({ [TOMORROW]: hours({ ...morning, ...range(14, 18) }) });
  const { message } = run(source({ [TOMORROW]: hours({ ...morning, ...range(16, 21) }) }), state);
  assert.equal(message, [
    'Графік змінено: четвер, 31 грудня',
    '',
    '🟢 00:00 – 04:00  (4 год)',
    '🔴 04:00 – 07:30  (3,5 год)',
    '🟢 07:30 – 16:00  (8,5 год)',
    '🔴 16:00 – 21:00  (5 год)',
    '🟢 21:00 – 24:00  (3 год)',
    '',
    'Що змінилося:',
    '🟢 14:00 – 16:00 тепер зі світлом',
    '🔴 18:00 – 21:00 тепер без світла',
    '',
    'Без світла: 8,5 год (було 7,5 год)',
  ].join('\n'));
  assert.equal(message.match(/Без світла:/g).length, 1);
});

test('reports an added, removed and possible outage', () => {
  assert.equal(changed({}, range(18, 21)),
    'Що змінилося:\n🔴 18:00 – 21:00 тепер без світла\n\nБез світла: 3 год (було 0 год)');
  assert.equal(changed({ ...range(1, 3), ...range(18, 21) }, range(1, 3)),
    'Що змінилося:\n🟢 18:00 – 21:00 тепер зі світлом\n\nБез світла: 2 год (було 5 год)');
  assert.equal(changed(range(18, 20), range(18, 20, 'maybe')),
    'Що змінилося:\n🟡 18:00 – 20:00 тепер можливе відключення\n\nБез світла: 0 год (було 2 год)');
});

test('reports a change to a day without outages', () => {
  assert.equal(changed(range(18, 21), {}),
    'Що змінилося:\n🟢 18:00 – 21:00 тепер зі світлом\n\nБез світла: 0 год (було 3 год)');
});

test('reports a new day only', () => {
  const { message } = run(source(two), stateOf(one));
  assert.match(message, /Новий графік: четвер, 31 грудня/);
  assert.doesNotMatch(message, /30 грудня/);
});

test('stays silent at midnight and drops past days', () => {
  const result = run(source(two), stateOf(two), kyiv('00:05', TOMORROW));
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
  assert.throws(() => check(source(one), '1.2', null, NOON), /Group 1\.2 is not in the schedule/);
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

const evening = { [TODAY]: hours(range(18, 24)) };
const night = { ...evening, [TOMORROW]: hours(range(0, 4)) };

test('claims a start inside the window once', () => {
  const data = source(evening);
  assert.equal(run(data, null, kyiv('17:39')).reminder, null);
  assert.equal(run(data, null, kyiv('18:00')).reminder, null);
  const first = run(data, null, kyiv('17:40'));
  assert.equal(first.reminder, `${TODAY} 18:00`);
  assert.deepEqual(first.state.reminded, [`${TODAY} 18:00`]);
  assert.equal(run(data, first.state, kyiv('17:45')).reminder, null);
});

test('claims while no notification is due', () => {
  const result = run(source(evening), stateOf(evening), kyiv('17:45'));
  assert.equal(result.message, null);
  assert.equal(result.reminder, `${TODAY} 18:00`);
});

test('claims two starts one check at a time', () => {
  const data = source({ [TODAY]: hours({ 14: 'no', 15: 'first', 16: 'no' }) });
  const first = run(data, null, kyiv('12:45'));
  assert.equal(first.reminder, `${TODAY} 13:00`);
  const second = run(data, first.state, kyiv('14:45'));
  assert.equal(second.reminder, `${TODAY} 15:00`);
});

test('claims a moved start and drops old claims', () => {
  const state = run(source(evening), null, kyiv('17:45')).state;
  const moved = source({ [TODAY]: hours(range(19, 24)) });
  assert.equal(run(moved, state, kyiv('18:45')).reminder, `${TODAY} 19:00`);
  assert.deepEqual(run(moved, state, kyiv('00:05', TOMORROW)).state.reminded, []);
});

test('claims a definite outage after a possible one, not the reverse', () => {
  const data = source({ [TODAY]: hours({ 18: 'maybe', 19: 'no', 20: 'maybe' }) });
  const first = run(data, null, kyiv('16:45'));
  assert.equal(first.reminder, `${TODAY} 17:00`);
  const second = run(data, first.state, kyiv('17:45'));
  assert.equal(second.reminder, `${TODAY} 18:00`);
  assert.equal(run(data, second.state, kyiv('18:30')).reminder, null);
});

test('does not claim midnight inside a continuing outage', () => {
  const state = { ...stateOf(night), reminded: [] };
  assert.equal(run(source(night), state, kyiv('23:45')).reminder, null);
});

test('claims an outage that starts at midnight', () => {
  const data = source({ [TODAY]: hours(), [TOMORROW]: hours(range(0, 4)) });
  assert.equal(run(data, null, kyiv('23:45')).reminder, `${TOMORROW} 00:00`);
});

// The wait moves the fake clock forward.
async function reminderFor(value, data, at) {
  let clock = at.getTime();
  const waits = [];
  const text = await remind(value, '37.1', {
    load: async () => data,
    now: () => new Date(clock),
    wait: async (ms) => { waits.push(ms / 60_000); clock += ms; },
  });
  return { text, waits };
}
const START = `${TODAY} 18:00`;

test('waits and reminds, merged across midnight', async () => {
  const { text, waits } = await reminderFor(START, source(night), kyiv('17:00'));
  assert.deepEqual(waits, [50]);
  assert.equal(text, '⏰ Через 10 хв вимкнуть світло\n🔴 18:00 – 04:00  (10 год)');
});

test('puts the warning first and accepts a failed update', async () => {
  const { text } = await reminderFor(START, source(evening, { attention: 'A', ok: false }), kyiv('17:00'));
  assert.equal(text, '⚠️ A\n\n⏰ Через 10 хв вимкнуть світло\n🔴 18:00 – 24:00  (6 год)');
});

test('reminds about a possible outage', async () => {
  const data = source({ [TODAY]: hours(range(18, 20, 'maybe')) });
  const { text } = await reminderFor(START, data, kyiv('17:00'));
  assert.equal(text, '⏰ Через 10 хв можливе відключення\n🟡 18:00 – 20:00  (2 год)');
});

test('drops a reminder for a moved or removed start', async () => {
  for (const changes of [range(17, 24), range(19, 24), {}]) {
    const data = source({ [TODAY]: hours(changes) });
    assert.equal((await reminderFor(START, data, kyiv('17:00'))).text, null);
  }
});

test('sends at once with the real minutes', async () => {
  const { text, waits } = await reminderFor(START, source(evening), kyiv('17:56'));
  assert.deepEqual(waits, []);
  assert.match(text, /^⏰ Через 4 хв /u);
});

test('does not remind about a started outage', async () => {
  assert.equal((await reminderFor(START, source(evening), kyiv('18:00'))).text, null);
});

test('rejects an invalid reminder start', async () => {
  for (const value of ['', 'soon', `${TODAY} 18:15`, `${TODAY} 24:00`, '2026-02-30 18:00', `${START}; ls`]) {
    await assert.rejects(reminderFor(value, source(evening), NOON), /Invalid reminder start/);
  }
});

test('ignores a routine notice of the backup data', () => {
  const backup = (emergency) => ({ ...source(one, { attention: 'A' }), meta: { emergency } });
  assert.equal(run(backup(false), stateOf(one)).message, null);
  assert.match(run(backup(true), stateOf(one)).message, /^⚠️ A/);
  assert.match(run(backup(null), stateOf(one)).message, /^⚠️ A/);
});

const EMERGENCY = 'Екстрені відключення. Плановий графік не діє.';
const WORKS = 'Тривають технічні роботи.';
const UNCLEAR = 'Є повідомлення про скасування екстрених відключень, але дані ще розходяться. Графік поки може не діяти.';
const CONFIRMED = '✅ Екстрені відключення скасовано. Графік знову діє.';
const UNCONFIRMED = 'ℹ️ Попередження про екстрені відключення зникло, але скасування не підтверджено. Перевірте графік на сайті ДТЕК.';

const notice = (attention, emergency, bulletin) =>
  ({ ...source(one, { attention }), meta: { emergency, bulletin } });
const active = notice(EMERGENCY, true, 'unknown');
const disputed = notice('Статус екстрених відключень суперечливий. Графік може не діяти.', null, 'cleared');
const restored = notice('Відновлено планові графіки. Резервні дані.', false, 'cleared');
const unknown = notice(null, false, 'unknown');

// Each step starts from the state of the step before, after a round trip through JSON.
function replay(...steps) {
  let state = stateOf(one);
  return steps.map((data) => {
    const result = run(data, state);
    state = JSON.parse(JSON.stringify(result.state));
    return result.message;
  });
}

test('reports a disputed cancellation, then the confirmed one', () => {
  assert.deepEqual(replay(active, disputed, disputed, restored, restored),
    [`⚠️ ${EMERGENCY}`, `⚠️ ${UNCLEAR}`, null, CONFIRMED, null]);
});

test('confirms an unconfirmed cancellation once', () => {
  assert.deepEqual(replay(active, unknown, unknown, restored, restored),
    [`⚠️ ${EMERGENCY}`, UNCONFIRMED, null, CONFIRMED, null]);
});

test('keeps the state field only while a confirmation is due', () => {
  const waiting = run(unknown, run(active, stateOf(one)).state).state;
  assert.equal(waiting.unconfirmed, true);
  assert.equal('unconfirmed' in run(restored, waiting).state, false);
  assert.equal('unconfirmed' in run(active, waiting).state, false);
});

test('drops a pending confirmation on a new emergency', () => {
  assert.deepEqual(replay(active, unknown, active, restored),
    [`⚠️ ${EMERGENCY}`, UNCONFIRMED, `⚠️ ${EMERGENCY}`, CONFIRMED]);
});

test('puts the cancellation before another banner', () => {
  const works = (emergency, bulletin) => notice(WORKS, emergency, bulletin);
  assert.equal(replay(active, works(undefined))[1], `${UNCONFIRMED}\n\n⚠️ ${WORKS}`);
  // A banner that stays does not return with the late confirmation.
  assert.deepEqual(replay(active, works(undefined), works(undefined), restored).slice(2), [null, CONFIRMED]);
});

test('reports a removed banner that is not about an emergency', () => {
  assert.equal(replay(notice(WORKS), unknown)[1], `Попередження знято: «${WORKS}»`);
  assert.equal(replay(active, notice(WORKS), restored)[2], CONFIRMED);
});

test('puts the cancellation before the schedule', () => {
  const { message } = run({ ...restored, ...source(two), meta: restored.meta }, run(active, stateOf(one)).state);
  assert.ok(message.startsWith(`${CONFIRMED}\n\nНовий графік`));
});

test('does not report a cancellation on the first run', () => {
  for (const data of [restored, unknown]) assert.doesNotMatch(run(data).message, /екстрен/i);
});

test('reminds with the disputed warning', async () => {
  const data = { ...source(evening, { attention: 'A' }), meta: { emergency: null, bulletin: 'cleared' } };
  const { text } = await reminderFor(START, data, kyiv('17:00'));
  assert.ok(text.startsWith(`⚠️ ${UNCLEAR}\n\n⏰`));
});
