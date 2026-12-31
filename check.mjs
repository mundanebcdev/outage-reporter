import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const SOURCE = 'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data/kyiv.json';

// Each hour value gives the states of its two half hours.
const HALVES = {
  yes: ['on', 'on'],
  no: ['off', 'off'],
  first: ['off', 'on'],
  second: ['on', 'off'],
  maybe: ['maybe', 'maybe'],
  mfirst: ['maybe', 'on'],
  msecond: ['on', 'maybe'],
};

const time = (slot) => `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`;

export const kyivDate = (date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);

export function toIntervals(hours) {
  const slots = [];
  for (let hour = 1; hour <= 24; hour++) {
    const value = hours[hour];
    if (!Object.hasOwn(HALVES, value)) throw new Error(`Missing or unknown value for hour ${hour}: ${value}`);
    slots.push(...HALVES[value]);
  }
  const intervals = [];
  let start = 0;
  for (let i = 1; i <= slots.length; i++) {
    if (slots[i] === slots[start]) continue;
    if (slots[start] !== 'on') intervals.push([time(start), time(i), slots[start]]);
    start = i;
  }
  return intervals;
}

function readDays(data, group, today) {
  if (!data.fact?.data) throw new Error('The source has no fact.data');
  const days = {};
  for (const [seconds, groups] of Object.entries(data.fact.data)) {
    const date = kyivDate(new Date(Number(seconds) * 1000));
    if (date < today) continue;
    const hours = groups[`GPV${group}`];
    if (!hours) throw new Error(`Group ${group} is not in the schedule for ${date}`);
    days[date] = toIntervals(hours);
  }
  return days;
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

const MARKS = { on: '🟢', off: '🔴', maybe: '🟡' };
const CHANGES = { on: 'тепер зі світлом', off: 'тепер без світла', maybe: 'тепер можливе відключення' };

// The state holds only outages, so the time between them is time with power.
function wholeDay(intervals) {
  const parts = [];
  let at = '00:00';
  for (const [from, to, kind] of intervals) {
    if (from !== at) parts.push([at, from, 'on']);
    parts.push([from, to, kind]);
    at = to;
  }
  if (at !== '24:00') parts.push([at, '24:00', 'on']);
  return parts;
}

const slotsOf = (intervals) =>
  wholeDay(intervals).flatMap(([from, to, kind]) => Array((minutes(to) - minutes(from)) / 30).fill(kind));

const amount = (halfHours) => `${(halfHours / 2).toLocaleString('uk-UA')} год`;

const period = (kind, from, to, halfHours, note = '') =>
  `${MARKS[kind]} ${from} – ${to}  (${amount(halfHours)}${note})`;

// The parts of a neighbor day, unless it is unknown or has one kind for all 24 hours.
function neighbor(days, date, shift) {
  const intervals = days[new Date(Date.parse(`${date}T00:00:00Z`) + shift * 86_400_000).toISOString().slice(0, 10)];
  const parts = intervals && wholeDay(intervals);
  return parts?.length > 1 ? parts : null;
}

function describe(days, date) {
  if (!days[date].length) return ['🟢 Світло є весь день, відключень не заплановано'];
  const parts = wholeDay(days[date]).map(([from, to, kind]) =>
    ({ from, to, kind, halfHours: (minutes(to) - minutes(from)) / 30 }));
  // A period that continues across midnight shows its real start, end and length.
  if (parts.length > 1) {
    const first = parts[0];
    const last = parts.at(-1);
    const [from, , before] = neighbor(days, date, -1)?.at(-1) ?? [];
    const [, to, after] = neighbor(days, date, 1)?.[0] ?? [];
    if (before === first.kind) {
      first.from = from;
      first.halfHours += (minutes('24:00') - minutes(from)) / 30;
    }
    if (after === last.kind) {
      last.to = to;
      last.halfHours += minutes(to) / 30;
    }
  }
  return parts.map(({ from, to, kind, halfHours }) =>
    period(kind, from, to, halfHours, kind === 'maybe' ? ', можливе відключення' : ''));
}

const offTotal = (intervals) =>
  amount(slotsOf(intervals).filter((kind) => kind === 'off').length);

function changes(before, after) {
  const old = slotsOf(before);
  const now = slotsOf(after);
  const lines = [];
  let start = null;
  for (let i = 0; i <= now.length; i++) {
    const changed = i < now.length && now[i] !== old[i];
    if (start !== null && (!changed || now[i] !== now[start])) {
      lines.push(`${MARKS[now[start]]} ${time(start)} – ${time(i)} ${CHANGES[now[start]]}`);
      start = null;
    }
    if (changed) start ??= i;
  }
  return ['Що змінилося:', ...lines, '', `Без світла: ${offTotal(after)} (було ${offTotal(before)})`];
}

const dayName = (date) =>
  new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
    .format(new Date(`${date}T00:00:00Z`));

const MINUTE = 60_000;
const SLOT = 30 * MINUTE;
const LEAD = 10 * MINUTE;
const WINDOW = 20 * MINUTE;

// Kyiv wall-clock time as if it were UTC, so that it compares with schedule times.
// shortcut: off by one hour on the two clock-change nights, use real time zone math if that matters.
const wallClock = (date) =>
  Date.parse(`${kyivDate(date)}T${date.toLocaleTimeString('en-GB', { timeZone: 'Europe/Kyiv' })}Z`);

const stamp = (wall) => new Date(wall).toISOString().slice(0, 16).replace('T', ' ');

// An outage can continue past midnight, so all days form one timeline.
function findStarts(days) {
  const slots = new Map();
  for (const [date, intervals] of Object.entries(days)) {
    slotsOf(intervals).forEach((kind, i) => slots.set(Date.parse(`${date}T00:00:00Z`) + i * SLOT, kind));
  }
  const starts = [];
  for (const [at, kind] of slots) {
    const before = slots.get(at - SLOT) ?? 'on';
    if (kind === 'on' || (kind === 'off' ? before === 'off' : before !== 'on')) continue;
    let end = at + SLOT;
    while (slots.get(end) === kind) end += SLOT;
    starts.push({ at, end, kind });
  }
  return starts;
}

const UNCLEAR = 'Є повідомлення про скасування екстрених відключень, але дані ще розходяться. Графік поки може не діяти.';
const CONFIRMED = '✅ Екстрені відключення скасовано. Графік знову діє.';
const UNCONFIRMED = 'ℹ️ Попередження про екстрені відключення зникло, але скасування не підтверджено. Перевірте графік на сайті ДТЕК.';

const isEmergency = (text) => /екстрен/i.test(text ?? '');

function readAttention(data) {
  // Backup data always carries a notice. The flag is false when it reports no emergency.
  const attention = data.attention && data.meta?.emergency !== false ? data.attention.text : null;
  if (attention !== null && typeof attention !== 'string') throw new Error('attention has no text');
  // The backup sources disagree: a bulletin cancels the emergency, but the flag is still unknown.
  return attention !== null && data.meta?.emergency === null && data.meta.bulletin === 'cleared' ? UNCLEAR : attention;
}

// Returns null when the source is not reliable, so the caller keeps the state.
export function check(data, group, previous, now) {
  if (data.lastUpdateStatus?.ok !== true) return null;
  const old = previous?.group === group ? previous : null;
  const attention = readAttention(data);
  const today = kyivDate(now);
  const current = readDays(data, group, today);

  const kept = Object.entries(old?.days ?? {}).filter(([date]) => date >= today);
  const days = Object.fromEntries(Object.entries({ ...Object.fromEntries(kept), ...current }).sort());

  const blocks = [];
  for (const date of Object.keys(current).sort()) {
    const before = old?.days[date];
    if (before && JSON.stringify(before) === JSON.stringify(current[date])) continue;
    const title = !old ? 'Графік' : before ? 'Графік змінено' : 'Новий графік';
    const lines = [`${title}: ${dayName(date)}`, '', ...describe(days, date)];
    if (before) lines.push('', ...changes(before, current[date]));
    else if (current[date].some(([, , kind]) => kind === 'off')) {
      lines.push('', `Без світла: ${offTotal(current[date])}`);
    }
    blocks.push(lines.join('\n'));
  }
  if (!old && !Object.keys(current).length) blocks.push('Графік ще не опубліковано.');

  const emergency = isEmergency(attention);
  const cancelled = !emergency && isEmergency(old?.attention);
  const waiting = !emergency && (cancelled || old?.unconfirmed === true);
  const confirmed = waiting && data.meta?.emergency === false && data.meta.bulletin === 'cleared';

  const status = [];
  if (confirmed) status.push(CONFIRMED);
  else if (cancelled) status.push(UNCONFIRMED);
  // An unchanged warning still leads a message about a schedule change.
  if (attention && (attention !== old?.attention || blocks.length)) status.push(`⚠️ ${attention}`);
  else if (!attention && old?.attention && !cancelled && !confirmed) status.push(`Попередження знято: «${old.attention}»`);
  blocks.unshift(...status);

  const reminded = (old ? old.reminded : []).filter((start) => start.slice(0, 10) >= today);
  const wall = wallClock(now);
  const next = findStarts(days).find(({ at }) =>
    at > wall && at - wall <= WINDOW && !reminded.includes(stamp(at)));
  const reminder = next ? stamp(next.at) : null;
  if (reminder) reminded.push(reminder);

  return {
    message: blocks.length ? blocks.join('\n\n') : null,
    state: { group, days, attention, reminded, ...(waiting && !confirmed && { unconfirmed: true }) },
    reminder,
  };
}

// Waits until 10 minutes before the start. Returns null if there is nothing to send.
export async function remind(value, group, { load, now = () => new Date(), wait = sleep }) {
  const at = /^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[03]0$/.test(value) ? Date.parse(`${value.replace(' ', 'T')}:00Z`) : NaN;
  if (Number.isNaN(at) || stamp(at) !== value) throw new Error(`Invalid reminder start: ${value}`);

  const delay = at - LEAD - wallClock(now());
  if (delay > 0) await wait(delay);

  // A failed update is accepted here: the source still holds the last schedule.
  const data = await load();
  const wall = wallClock(now());
  const start = findStarts(readDays(data, group, kyivDate(now()))).find((found) => found.at === at);
  if (!start || at <= wall) return null;

  const left = Math.max(1, Math.round((at - wall) / MINUTE));
  const attention = readAttention(data);
  const title = start.kind === 'off' ? 'вимкнуть світло' : 'можливе відключення';
  const to = stamp(start.end).slice(11);
  return [
    ...(attention ? [`⚠️ ${attention}`, ''] : []),
    `⏰ Через ${left} хв ${title}`,
    period(start.kind, value.slice(11), to === '00:00' ? '24:00' : to, (start.end - start.at) / SLOT),
  ].join('\n');
}

// The request URL holds the token, so no error from fetch reaches the log as is.
export async function send(token, chatId, text) {
  let result;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(15000),
    });
    result = await response.json();
  } catch (error) {
    throw new Error(`Telegram request failed: ${error.cause?.code ?? error.name}`);
  }
  if (result.ok !== true) throw new Error(`Telegram rejected the message: ${result.description}`);
}

function env(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set the environment variable ${name}`);
  return value;
}

async function load() {
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`The source returned HTTP ${response.status}`);
  return response.json();
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const reminding = process.argv.includes('--remind');
  const group = env('OUTAGE_GROUP');
  const token = dryRun ? null : env('TELEGRAM_BOT_TOKEN');
  const chatId = dryRun ? null : env('TELEGRAM_CHAT_ID');

  if (reminding) {
    const text = await remind(env('REMIND_START'), group, { load });
    if (!text) return console.log('No reminder: the outage moved, was removed or has started.');
    if (!dryRun) await send(token, chatId, text);
    return console.log(dryRun ? text : 'Reminder sent.');
  }

  const output = dryRun ? null : env('GITHUB_OUTPUT');
  const stateFile = new URL('state.json', import.meta.url);
  let previous = null;
  if (!dryRun) {
    try {
      previous = JSON.parse(readFileSync(stateFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const result = check(await load(), group, previous, new Date());

  if (!result) return console.warn('::warning::The source reports a failed update. Nothing changed.');
  if (dryRun) return console.log(result.message);
  if (result.message) await send(token, chatId, result.message);
  writeFileSync(stateFile, `${JSON.stringify(result.state, null, 2)}\n`);
  if (result.reminder) appendFileSync(output, `start=${result.reminder}\n`);
  console.log(result.message ? 'Notification sent.' : 'No changes.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
