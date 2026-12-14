// sleep.js: sleep length from saved records (nights and naps). Pure functions.
//
// A record is a night unless kind === 'nap'. manual === true marks one entered by hand (times only, no sound data).
// Bed and wake times can be corrected after the fact (bedStart / bedEnd); start / end stay the recording's own,
// because re-scoring a recording depends on them.
//
// The day rule: a night counts toward the day it ends (the morning after its "night of" date); a nap counts
// toward its own date. So a day = the night that ended that morning + that day's naps.

import { nightOf, mean, WEEKDAYS } from './stats.js';

export const isNap = (n) => n?.kind === 'nap';
export const isManual = (n) => n?.manual === true;
/** Records that belong in snoring numbers: recorded or imported nights, not naps or hand entries. */
export const isSnoreNight = (n) => !isNap(n) && !isManual(n);

/** In bed → up: the corrected times when set, otherwise the recording's own. */
export function bedTimes(n) {
  const start = Number.isFinite(n.bedStart) ? n.bedStart : n.start;
  const end = Number.isFinite(n.bedEnd) ? n.bedEnd : n.end;
  return { start, end: Number.isFinite(end) && end > start ? end : start };
}
export function inBedSec(n) {
  const t = bedTimes(n);
  return (t.end - t.start) / 1000;
}
export const timesEdited = (n) => Number.isFinite(n.bedStart) || Number.isFinite(n.bedEnd);

const p2 = (v) => String(v).padStart(2, '0');
/** A local date as 'YYYY-MM-DD'. */
export const dateKey = (d) => `${String(d.getFullYear()).padStart(4, '0')}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
/** 'YYYY-MM-DD' → local midnight (a Date), or null. */
export function parseKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || '');
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 ? d : null;
}

/** The day a record counts toward (local midnight). */
export function dayOf(n) {
  const s = bedTimes(n).start;
  if (isNap(n)) { const d = new Date(s); d.setHours(0, 0, 0, 0); return d; }
  const d = nightOf(s);
  d.setDate(d.getDate() + 1);
  return d;
}
export const dayKeyOf = (n) => dateKey(dayOf(n));

/** Total length of a set of [start, end] intervals, overlaps counted once (seconds). */
export function unionSec(intervals) {
  const xs = intervals.filter((t) => t.end > t.start).sort((a, b) => a.start - b.start);
  let total = 0, s = null, e = null;
  for (const t of xs) {
    if (e === null || t.start > e) { if (e !== null) total += e - s; s = t.start; e = t.end; }
    else if (t.end > e) e = t.end;
  }
  if (e !== null) total += e - s;
  return total / 1000;
}

/**
 * One entry per day that has any sleep, oldest first:
 * { key, date (ms, local midnight), records, totalSec, nightSec, napSec, naps, hasNight, byHand }.
 * Overlapping records (a bedside night and an imported one for the same night, or a split recording) count once.
 * napSec is the nap time outside any night.
 */
export function sleepDays(records) {
  const map = new Map();
  for (const n of records) {
    const t = bedTimes(n);
    if (!(t.end > t.start)) continue;
    const key = dayKeyOf(n);
    let d = map.get(key);
    if (!d) map.set(key, (d = { key, date: dayOf(n).getTime(), records: [] })); // not parseKey(key): an odd year must not throw
    d.records.push(n);
  }
  for (const d of map.values()) {
    d.records.sort((a, b) => bedTimes(a).start - bedTimes(b).start);
    const nights = d.records.filter((r) => !isNap(r));
    d.totalSec = unionSec(d.records.map(bedTimes));
    d.nightSec = unionSec(nights.map(bedTimes));
    d.napSec = Math.max(0, d.totalSec - d.nightSec);
    d.naps = d.records.length - nights.length;
    d.hasNight = nights.length > 0;
    d.byHand = d.records.some(isManual);
  }
  return [...map.values()].sort((a, b) => a.date - b.date);
}

/** The longest night record of a day, or null. */
export function mainNight(day) {
  let best = null;
  for (const r of day.records) if (!isNap(r) && (!best || inBedSec(r) > inBedSec(best))) best = r;
  return best;
}

/** Start of the diary row for a day: 18:00 the evening before. */
export function rowStart(dayMs) {
  const d = new Date(dayMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 18).getTime();
}

/**
 * Sleep-diary rows, newest first: one per day from `toDay` back `count` days, each a 24-hour window from 18:00 the
 * evening before. Every record is drawn where it really happened, cut at the row edges:
 * { key, date, segs: [{ a, b (minutes from the row start, 0..1440), nap, manual, id }] }.
 */
export function diaryRows(records, toDay, count) {
  const rows = [];
  const end = new Date(toDay);
  for (let i = 0; i < count; i++) {
    const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - i);
    rows.push({ key: dateKey(d), date: d.getTime(), w0: rowStart(d.getTime()), segs: [] });
  }
  const first = rows.length ? rows[rows.length - 1].w0 : 0;
  const last = rows.length ? rows[0].w0 + 86400000 : 0;
  for (const n of records) {
    const t = bedTimes(n);
    if (!(t.end > t.start) || t.end <= first || t.start >= last) continue;
    for (const r of rows) {
      const a = Math.max(0, (t.start - r.w0) / 60000);
      const b = Math.min(1440, (t.end - r.w0) / 60000);
      if (b > a) r.segs.push({ a, b, nap: isNap(n), manual: isManual(n), id: n.id });
    }
  }
  return rows.map(({ w0, ...r }) => r);
}

function sd(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/** The q-th quantile (0..1) of a set of numbers, read between the two nearest (as a spreadsheet's PERCENTILE.INC). */
export function quantile(xs, q) {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * q, a = Math.floor(i), b = Math.ceil(i);
  return v[a] + (v[b] - v[a]) * (i - a);
}

/** "Most days" needs at least this many: below it only the earliest and latest are given. */
export const MOST_FROM = 5;

/**
 * How a set of clock times spreads (any one unit, e.g. minutes after 18:00): the earliest, the latest, and the band
 * that holds the middle 8 in 10 (lo, hi: the earliest and latest tenth left out, so one odd night doesn't move it).
 */
export function timeSpread(xs) {
  const v = xs.filter(Number.isFinite);
  if (!v.length) return { n: 0, min: null, max: null, lo: null, hi: null };
  let min = v[0], max = v[0];
  for (const x of v) { if (x < min) min = x; if (x > max) max = x; }
  const most = v.length >= MOST_FROM;
  return { n: v.length, min, max, lo: most ? quantile(v, 0.1) : null, hi: most ? quantile(v, 0.9) : null };
}

/**
 * Each day's longest night as a bedtime and a wake time, in minutes after 18:00 the evening before (as the diary):
 * { bed: [{ x, y }], wake: [{ x, y }] }, x = the day (local midnight, ms).
 */
export function bedWakePoints(days) {
  const bed = [], wake = [];
  for (const d of days) {
    const m = mainNight(d);
    if (!m) continue;
    const t = bedTimes(m);
    const w0 = rowStart(d.date);
    bed.push({ x: d.date, y: (t.start - w0) / 60000 });
    wake.push({ x: d.date, y: (t.end - w0) / 60000 });
  }
  return { bed, wake };
}

/**
 * Regularity over a set of days (each day's longest night): average bedtime and wake time as minutes after 18:00
 * the evening before, how far they spread (standard deviation, minutes), and each one's timeSpread (bed, wake).
 */
export function regularity(days) {
  const pts = bedWakePoints(days);
  const bed = pts.bed.map((p) => p.y), wake = pts.wake.map((p) => p.y);
  return { n: bed.length, bedMin: mean(bed), wakeMin: mean(wake), bedSd: sd(bed), wakeSd: sd(wake), bed: timeSpread(bed), wake: timeSpread(wake) };
}

/**
 * Every nap, oldest first: x = its day (local midnight, ms), y = when it started (minutes after midnight, read off
 * the clock), sec = how long it lasted, manual = entered by hand.
 */
export function napPoints(records) {
  const out = [];
  for (const n of records) {
    if (!isNap(n)) continue;
    const t = bedTimes(n);
    if (!(t.end > t.start)) continue;
    const s = new Date(t.start);
    out.push({ x: dayOf(n).getTime(), y: s.getHours() * 60 + s.getMinutes() + s.getSeconds() / 60, sec: (t.end - t.start) / 1000, manual: isManual(n), id: n.id });
  }
  return out.sort((a, b) => a.x - b.x || a.y - b.y);
}

/** Local midnight of the Monday that starts the week of ms (a Date). */
function mondayOf(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/**
 * Naps a week, Monday to Sunday, from the later of the first nap's week and fromMs's week, to toMs's week:
 * [{ start (ms, the Monday), count, tracked, open }]. days: sleepDays() of every record, so a week at the edge of a
 * range is counted whole. tracked: something was recorded that week (a week with nothing is a gap, not 0 naps);
 * open: the week isn't over yet.
 */
export function napWeeks(days, fromMs, toMs, now = Date.now()) {
  const first = days.find((d) => d.naps);
  if (!first || !Number.isFinite(toMs)) return [];
  const weeks = [];
  const byStart = new Map();
  const end = mondayOf(toMs).getTime();
  for (let d = mondayOf(Math.max(first.date, fromMs || 0)); d.getTime() <= end && weeks.length < 1100; d.setDate(d.getDate() + 7)) {
    const next = new Date(d); next.setDate(next.getDate() + 7);
    const w = { start: d.getTime(), count: 0, tracked: false, open: next.getTime() > now };
    weeks.push(w);
    byStart.set(w.start, w);
  }
  for (const d of days) {
    const w = byStart.get(mondayOf(d.date).getTime());
    if (!w) continue;
    w.tracked = true;
    w.count += d.naps;
  }
  return weeks;
}

/** Average naps a week over the weeks that are over and had anything recorded (the open week only if it's all). */
export function napWeekAverage(weeks) {
  const done = weeks.filter((w) => w.tracked && !w.open);
  const use = done.length ? done : weeks.filter((w) => w.tracked);
  return { avg: mean(use.map((w) => w.count)), n: use.length };
}

/** Minutes after 18:00 → a clock time like "22:40". */
export function clockFrom6pm(min) {
  if (!Number.isFinite(min)) return '–';
  const m = (((Math.round(min) + 18 * 60) % 1440) + 1440) % 1440;
  return `${p2(Math.floor(m / 60))}:${p2(m % 60)}`;
}

/**
 * Sleep a day with and without each tag. A day carries a tag when any of its records (the night or a nap) does,
 * and its sleep is the whole day's (night + naps, as everywhere else). Averages in hours; most-used tags first:
 * [{ tag, nWith, avgWith, nWithout, avgWithout }].
 */
export function tagSleep(days) {
  const tagged = days.map((d) => ({ h: d.totalSec / 3600, tags: new Set(d.records.flatMap((r) => r.tags || [])) }));
  const names = new Set(tagged.flatMap((x) => [...x.tags]));
  const rows = [];
  for (const tag of names) {
    const w = tagged.filter((x) => x.tags.has(tag)).map((x) => x.h);
    const wo = tagged.filter((x) => !x.tags.has(tag)).map((x) => x.h);
    rows.push({ tag, nWith: w.length, avgWith: mean(w), nWithout: wo.length, avgWithout: mean(wo) });
  }
  return rows.sort((a, b) => b.nWith - a.nWith || a.tag.localeCompare(b.tag));
}

/** Average sleep per day (hours) by weekday of the day (the morning the night ended). */
export function byWeekdaySleep(days) {
  const buckets = WEEKDAYS.map(() => []);
  for (const d of days) buckets[new Date(d.date).getDay()].push(d.totalSec / 3600);
  return buckets.map((b, i) => ({ day: WEEKDAYS[i], avg: mean(b), n: b.length }));
}

/** Weekend days (Sat, Sun: the mornings after Friday and Saturday nights) against Mon–Fri. Hours. */
export function weekendSplit(days) {
  const we = [], wd = [];
  for (const d of days) {
    const wday = new Date(d.date).getDay();
    (wday === 0 || wday === 6 ? we : wd).push(d.totalSec / 3600);
  }
  return { weekend: { avg: mean(we), n: we.length }, weekdays: { avg: mean(wd), n: wd.length } };
}

/** Average sleep per day (hours) and how many days had any; null average when none. */
export function sleepSummary(days) {
  const nights = days.filter((d) => d.hasNight);
  return {
    days: days.length,
    avgHours: mean(days.map((d) => d.totalSec / 3600)),
    avgNightHours: mean(nights.map((d) => d.nightSec / 3600)),
    napDays: days.filter((d) => d.naps).length,
    avgNapMin: mean(days.filter((d) => d.napSec > 0).map((d) => d.napSec / 60)),
  };
}

/** A new id for a hand-entered record: 'm-YYYYMMDD-HHMM', with '-2', '-3'… if taken. */
export function manualId(startMs, taken) {
  const d = new Date(startMs);
  const base = `m-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/** A hand-entered night or nap (times only). */
export function manualRecord({ kind, start, end, id }) {
  return {
    id, source: 'bedside', manual: true, ...(kind === 'nap' ? { kind: 'nap' } : {}),
    start, end, monitoredSec: null, snoreSec: null, snorePct: null, tags: [], rating: null, notes: '',
  };
}

/** Checks a pair of times for a night or nap; returns an error message or null. */
export function checkTimes(start, end, kind, now = Date.now()) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'Enter both times.';
  if (end <= start) return 'The end must be after the start.';
  if (new Date(start).getFullYear() < 2000) return 'Check the year.';
  if (end > now + 5 * 60000) return 'The end is in the future.';
  const h = (end - start) / 3600000;
  if (kind === 'nap' && h > 6) return 'A nap over 6 hours: save it as a night instead.';
  if (h > 20) return 'Over 20 hours: check the dates.';
  return null;
}
