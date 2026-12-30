import { readFileSync, writeFileSync } from 'node:fs';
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

function describe(intervals) {
  if (!intervals.length) return ['відключень не заплановано'];
  const list = (kind) => intervals.filter((i) => i[2] === kind);
  const text = (items) => items.map(([from, to]) => `${from}–${to}`).join(', ');
  const off = list('off');
  const maybe = list('maybe');
  const hours = off.reduce((sum, [from, to]) => sum + minutes(to) - minutes(from), 0) / 60;
  const lines = [];
  if (off.length) lines.push(`Без світла: ${text(off)}`);
  if (maybe.length) lines.push(`Можливі відключення: ${text(maybe)}`);
  lines.push(`Разом без світла: ${hours.toLocaleString('uk-UA')} год`);
  return lines;
}

const dayName = (date) =>
  new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
    .format(new Date(`${date}T00:00:00Z`));

// Returns null when the source is not reliable, so the caller keeps the state.
export function check(data, group, previous, today) {
  if (data.lastUpdateStatus?.ok !== true) return null;
  const old = previous?.group === group ? previous : null;
  const attention = data.attention ? data.attention.text : null;
  if (attention !== null && typeof attention !== 'string') throw new Error('attention has no text');
  const current = readDays(data, group, today);

  const kept = Object.entries(old?.days ?? {}).filter(([date]) => date >= today);
  const days = Object.fromEntries(Object.entries({ ...Object.fromEntries(kept), ...current }).sort());

  const blocks = [];
  if (attention && attention !== old?.attention) blocks.push(`⚠️ ${attention}`);
  else if (!attention && old?.attention) blocks.push(`Попередження знято: «${old.attention}»`);

  for (const date of Object.keys(current).sort()) {
    const before = old?.days[date];
    if (before && JSON.stringify(before) === JSON.stringify(current[date])) continue;
    const title = !old ? 'Графік' : before ? 'Графік змінено' : 'Новий графік';
    const lines = [`${title}: ${dayName(date)}`, ...describe(current[date])];
    if (before) lines.push('', 'Було:', ...describe(before));
    blocks.push(lines.join('\n'));
  }
  if (!old && !Object.keys(current).length) blocks.push('Графік ще не опубліковано.');

  // An unchanged warning still leads a message about a schedule change.
  if (blocks.length && attention && attention === old?.attention) blocks.unshift(`⚠️ ${attention}`);

  return {
    message: blocks.length ? [...blocks, `Група ${group}`].join('\n\n') : null,
    state: { group, days, attention },
  };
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

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const group = env('OUTAGE_GROUP');
  const token = dryRun ? null : env('TELEGRAM_BOT_TOKEN');
  const chatId = dryRun ? null : env('TELEGRAM_CHAT_ID');

  const stateFile = new URL('state.json', import.meta.url);
  let previous = null;
  if (!dryRun) {
    try {
      previous = JSON.parse(readFileSync(stateFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`The source returned HTTP ${response.status}`);
  const result = check(await response.json(), group, previous, kyivDate(new Date()));

  if (!result) return console.warn('::warning::The source reports a failed update. Nothing changed.');
  if (dryRun) return console.log(result.message);
  if (result.message) await send(token, chatId, result.message);
  writeFileSync(stateFile, `${JSON.stringify(result.state, null, 2)}\n`);
  console.log(result.message ? 'Notification sent.' : 'No changes.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
