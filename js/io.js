// io.js: importing another app's data export, exporting CSV, and full backups. Pure functions (strings in, objects out).

/** Minimal RFC 4180 CSV parser (quotes, doubled quotes, CRLF). */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function parseDate(s) { // "15-Jul-2024"
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase()];
  if (mon === undefined) return null;
  if (new Date(+m[3], mon, +m[1]).getMonth() !== mon) return null; // 31-Feb and the like
  return { y: +m[3], mo: mon, d: +m[1] };
}
function parseHm(s) { // "22:41" or "06:35" -> minutes
  const m = /^(\d{1,3}):(\d{2})$/.exec((s || '').trim());
  return m ? +m[1] * 60 + +m[2] : null;
}
function num(s) {
  if (s === undefined || s === null) return null;
  const t = String(s).trim().replace('%', '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null; // plain decimals only: not '0x1F', not '1e300'
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}
function tagList(s) {
  const t = (s || '').trim();
  if (!t || /^none$/i.test(t)) return [];
  return t.split(/[;,|]/).map((x) => x.trim()).filter((x) => x && !/^none$/i.test(x));
}

/**
 * The earliest and latest start a night may have: from 2000 to two days from now. Anything outside is a typo or a
 * crafted file, and a year outside 1000-9999 would break every page that groups nights by day.
 */
export const MIN_MS = new Date(2000, 0, 1).getTime();
export const okStart = (v, now = Date.now()) => typeof v === 'number' && Number.isFinite(v) && v >= MIN_MS && v <= now + 2 * 86400000;
const MAX_SPAN = 48 * 3600000; // the longest a night or nap can be
export const MAX_IMPORT_ROWS = 10000; // 27 years of nights: a bigger file is not a real export

/**
 * Parse another snore app's "Export Data" CSV (a few header lines, then a table starting at "Start Date").
 * Returns { nights, skipped, device }. Each night: id 'im-YYYYMMDD-HHMM', source 'imported', times in local time.
 * The column names below are the file's own.
 */
export function parseImport(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const hi = rows.findIndex((r) => r[0] && r[0].trim() === 'Start Date');
  if (hi < 0) throw new Error('This file isn’t a data export bedside can read (no "Start Date" column).');
  const head = rows[hi].map((h) => h.trim());
  const col = (name) => head.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  const C = {
    date: col('Start Date'), start: col('Start Time'), end: col('End Time'), mon: col('Time monitoring'),
    snore: col('Time Snoring'), pct: col('Snoring Percentage'), score: col('Snore Score'), vol: col('Average volume'),
    rem: col('Remedies'), fac: col('Factors'), weight: col('Weight'), notes: col('Notes'),
    mild: col('mildPercent'), loud: col('loudPercent'), epic: col('epicPercent'),
    bf: col('BreathFlow'), bfPct: col('BREATHFLOW PERCENTAGE EXPORT'), bdi: col('BREATHING DISTURBANCE AVERAGE EXPORT'), rate: col('BREATHING RATE AVERAGE EXPORT'),
  };
  if (C.date < 0 || C.start < 0 || C.mon < 0) throw new Error('The export is missing its date, start or monitoring columns.');
  const device = rows.slice(0, hi).map((r) => (r[0] || '').trim()).filter(Boolean).slice(-1)[0] || '';
  const nights = [];
  let skipped = 0;
  const p2 = (n) => String(n).padStart(2, '0');
  const data = rows.slice(hi + 1).filter((r) => r[C.date] && r[C.date].trim());
  if (data.length > MAX_IMPORT_ROWS) throw new Error(`This file has ${data.length.toLocaleString()} rows; bedside imports up to ${MAX_IMPORT_ROWS.toLocaleString()}.`);
  for (const r of data) {
    const d = parseDate(r[C.date]);
    const st = parseHm(r[C.start]);
    const monMin = parseHm(r[C.mon]);
    if (!d || st === null || st >= 24 * 60 || monMin === null || monMin > 24 * 60) { skipped++; continue; }
    const start = new Date(d.y, d.mo, d.d, Math.floor(st / 60), st % 60).getTime();
    if (!okStart(start)) { skipped++; continue; }
    let end = null;
    const en = parseHm(r[C.end]);
    if (en !== null) {
      end = new Date(d.y, d.mo, d.d, Math.floor(en / 60), en % 60).getTime();
      if (end <= start) end += 24 * 3600 * 1000; // ended after midnight
      // an end equal to the start (seen in real exports) would read as 24 hours: use the monitoring time instead
      if (end - start >= 20 * 3600 * 1000) end = null;
    }
    const snoreMin = parseHm(r[C.snore]);
    const g = (k) => (C[k] >= 0 ? r[C[k]] : undefined);
    nights.push(clampNums({
      id: `im-${d.y}${p2(d.mo + 1)}${p2(d.d)}-${p2(Math.floor(st / 60))}${p2(st % 60)}`,
      source: 'imported',
      start,
      end: end ?? start + monMin * 60000,
      monitoredSec: monMin * 60,
      snoreSec: snoreMin === null ? null : snoreMin * 60,
      snorePct: num(g('pct')),
      appScore: num(g('score')),
      mildFrac: num(g('mild')), loudFrac: num(g('loud')), epicFrac: num(g('epic')),
      breathLabel: (g('bf') || '').trim().slice(0, 40) || null,
      breathPct: num(g('bfPct')),
      bdi: num(g('bdi')),
      breathRate: num(g('rate')) || null,
      // same limits as a restored backup (sanitizeNight), so an odd file can't store oversized text
      tags: cleanTags([...tagList(g('rem')), ...tagList(g('fac'))], 50),
      notes: (g('notes') || '').trim().slice(0, 2000),
      rating: null,
    }));
  }
  return { nights, skipped, device };
}

const esc = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // neutralise spreadsheet formulas (CSV injection) and quote when needed; only real numbers may start with '-'.
  // Apostrophes before a formula character get one more ('=x becomes ''=x), so a spreadsheet that strips one reads it back exactly.
  const safe = typeof v !== 'number' && /^'*[=+\-@\t\r\n]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};

const iso = (ms) => {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const CSV_COLUMNS = ['id', 'source', 'kind', 'by_hand', 'start', 'end', 'bed_start', 'bed_end', 'hours_in_bed', 'hours_monitored', 'snore_minutes', 'snore_pct', 'snore_index', 'mild_min', 'loud_min', 'epic_min', 'imported_score', 'coughs', 'gap_minutes', 'noise_floor_db', 'rating', 'tags', 'notes'];

/** Re-importing a night must not wipe what the user added in bedside: keep their rating, notes, corrected times and nap mark, add their tags. */
export function mergeImported(existing, incoming) {
  if (!existing) return incoming;
  const out = {
    ...incoming,
    tags: [...new Set([...(incoming.tags || []), ...(existing.tags || [])])],
    rating: existing.rating ?? incoming.rating ?? null,
    notes: existing.notes || incoming.notes || '',
  };
  for (const k of ['bedStart', 'bedEnd']) if (Number.isFinite(existing[k])) out[k] = existing[k];
  if (existing.kind === 'nap') out.kind = 'nap';
  return out;
}

/** One row per night, oldest first. */
export function nightsToCsv(nights) {
  const lines = [CSV_COLUMNS.join(',')];
  const sorted = [...nights].sort((a, b) => a.start - b.start);
  for (const n of sorted) {
    const min = (s) => (s === null || s === undefined ? '' : Math.round(s / 6) / 10);
    const bedS = Number.isFinite(n.bedStart) ? n.bedStart : n.start;
    const bedE = Number.isFinite(n.bedEnd) ? n.bedEnd : n.end;
    lines.push([
      n.id, n.source, n.kind === 'nap' ? 'nap' : 'night', n.manual === true ? 'yes' : '', iso(n.start), iso(n.end),
      iso(bedS), iso(bedE), bedE > bedS ? Math.round((bedE - bedS) / 36000) / 100 : '',
      n.monitoredSec ? Math.round(n.monitoredSec / 36) / 100 : '',
      min(n.snoreSec), n.snorePct ?? '', n.index ?? '',
      n.source === 'imported' ? (n.mildFrac ?? '') : min(n.mildSec),
      n.source === 'imported' ? (n.loudFrac ?? '') : min(n.loudSec),
      n.source === 'imported' ? (n.epicFrac ?? '') : min(n.epicSec),
      n.appScore ?? '', n.coughEvents ?? '', min(n.gapSec), n.noiseFloorDb ?? '', n.rating ?? '',
      (n.tags || []).join('; '), n.notes || '',
    ].map(esc).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export const BACKUP_KIND = 'bedside-backup';
const BACKUP_VERSION = 1;

/** frames: the per-moment logs (see FrameLog), so restored nights can still be re-scored. */
export function makeBackup(nights, settings, frames = []) {
  const fr = frames.map((f) => ({ id: f.id, v: 1, n: f.n, sc: toB64(f.sc), db: toB64(f.db), marks: f.marks }));
  return JSON.stringify({ kind: BACKUP_KIND, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), settings, nights, frames: fr }); // no indent: a fifth smaller
}

export function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(str, maxBytes) {
  if (typeof str !== 'string' || str.length > Math.ceil(maxBytes / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(str)) return null;
  let bin;
  try { bin = atob(str); } catch { return null; }
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

// ---------- checking data that comes from a file ----------

/** Allowed range for each numeric setting: [min, max, whole numbers only]. */
export const SETTING_RANGES = {
  threshold: [0.05, 0.95, false],
  minRun: [1, 10, true],
  mildBelow: [1, 60, false],
  epicFrom: [2, 80, false],
  coughThreshold: [0.05, 0.95, false],
  speechThreshold: [0.05, 0.95, false],
  gateDb: [0, 20, false],
  clipsPerNight: [0, 50, true],
  clipDays: [1, 3650, true],
  sleepGoal: [6, 9, false],
};
const MAX_TAG = 40;
const cleanTags = (v, max) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, MAX_TAG)).filter(Boolean))].slice(0, max) : null);

/** Settings from storage or a backup: known keys only, right types, in range; anything else falls back to the default. */
export function sanitizeSettings(raw, defaults) {
  const out = { ...defaults };
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, [lo, hi, int]] of Object.entries(SETTING_RANGES)) {
    const v = raw[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi && (!int || Number.isInteger(v))) out[k] = v;
  }
  if (out.epicFrom <= out.mildBelow) { out.mildBelow = defaults.mildBelow; out.epicFrom = defaults.epicFrom; }
  if (typeof raw.batterySaver === 'boolean') out.batterySaver = raw.batterySaver;
  const tags = cleanTags(raw.tagSet, 100);
  if (tags) out.tagSet = tags;
  return out;
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const SEC = [0, 2e5]; // up to 55 hours
/** Allowed range for each number on a night: wide enough for any real value, so only typos and crafted files fall outside. */
const NUM_RANGES = {
  monitoredSec: SEC, snoreSec: SEC, mildSec: SEC, loudSec: SEC, epicSec: SEC, speechSec: SEC, gapSec: SEC, analysedSec: SEC, soundSec: SEC,
  snorePct: [0, 100], mildFrac: [0, 100], loudFrac: [0, 100], epicFrac: [0, 100], breathPct: [0, 100],
  index: [0, 1000], appScore: [0, 1000], bdi: [0, 1000], breathRate: [0, 200],
  coughEvents: [0, 1e5], sneezes: [0, 1e5], version: [0, 1000],
  noiseFloorDb: [-200, 50], modelBoostDb: [-100, 100],
};
const NUM_FIELDS = Object.keys(NUM_RANGES);
const inRange = (k, v) => (finite(v) && v >= NUM_RANGES[k][0] && v <= NUM_RANGES[k][1] ? v : null);
/** A number outside its range becomes null (unknown), on a night from any file. */
function clampNums(n) {
  for (const k of NUM_FIELDS) if (n[k] !== undefined && n[k] !== null) n[k] = inRange(k, n[k]);
  return n;
}

// imported nights saved before 0.1.4 had another source name and id prefix: 'xx-YYYYMMDD-HHMM' becomes 'im-YYYYMMDD-HHMM'
const importedId = (id) => id.replace(/^(?!im-)[a-z]+-(?=\d{8}-\d{4}$)/, 'im-');

/**
 * One night from a backup: rebuilt field by field, so nothing unexpected reaches storage. Returns null if unusable.
 * A night from an older version comes out in the current form (any source other than bedside is an imported night).
 */
export function sanitizeNight(n) {
  if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id || n.id.length >= 80 || !okStart(n.start)) return null;
  const imported = typeof n.source === 'string' && n.source !== 'bedside';
  const out = {
    id: imported ? importedId(n.id) : n.id,
    source: imported ? 'imported' : 'bedside',
    start: n.start,
    end: finite(n.end) && n.end >= n.start && n.end - n.start <= MAX_SPAN ? n.end : n.start,
    tags: cleanTags(n.tags, 50) || [],
    rating: Number.isInteger(n.rating) && n.rating >= 1 && n.rating <= 5 ? n.rating : null,
    notes: typeof n.notes === 'string' ? n.notes.slice(0, 2000) : '',
  };
  if (n.kind === 'nap') out.kind = 'nap';
  if (n.manual === true && !imported) out.manual = true;
  // corrected bed and wake times: each within 48 hours of the start, and together a span of up to 48 hours
  const near = (v) => (finite(v) && Math.abs(v - out.start) <= MAX_SPAN ? v : null);
  const bs = near(n.bedStart);
  const be = near(n.bedEnd);
  const s = bs ?? out.start, e = be ?? out.end;
  if ((bs !== null || be !== null) && e > s && e - s <= 48 * 3600000) {
    if (bs !== null) out.bedStart = bs;
    if (be !== null) out.bedEnd = be;
  }
  for (const k of NUM_FIELDS) out[k] = inRange(k, n[k]);
  // before 0.1.4 the breathing columns were stored under the export's own names
  if (out.breathPct === null) out.breathPct = inRange('breathPct', n.breathFlowPct);
  const breath = typeof n.breathLabel === 'string' ? n.breathLabel : n.breathFlow;
  if (typeof breath === 'string') out.breathLabel = breath.slice(0, 40);
  if (n.settings && typeof n.settings === 'object') {
    out.settings = {};
    for (const k of ['threshold', 'minRun', 'mildBelow', 'epicFrom']) {
      const [lo, hi] = SETTING_RANGES[k], v = n.settings[k];
      if (finite(v) && v >= lo && v <= hi) out.settings[k] = v;
    }
  }
  if (Array.isArray(n.gaps)) {
    // pauses inside the night only: a pause dated years away would turn into millions of minutes on the night page
    out.gaps = n.gaps.filter((g) => g && near(g.start) !== null && near(g.end) !== null && g.end >= g.start).slice(0, 2000)
      .map((g) => ({ start: g.start, end: g.end, reason: typeof g.reason === 'string' ? g.reason.slice(0, 40) : 'gap' }));
  }
  if (Array.isArray(n.timeline)) {
    out.timeline = n.timeline.slice(0, 2880).map((r) => (Array.isArray(r) ? r.slice(0, 9).map((x) => (finite(x) ? x : 0)) : null)).filter(Boolean);
  }
  return out;
}

/** A stored imported night from an older version, converted; null when the night is already current. */
export function upgradeNight(n) {
  if (!n || typeof n.source !== 'string' || n.source === 'bedside' || n.source === 'imported') return null;
  return sanitizeNight(n);
}

const MAX_FRAMES = 200000; // 26.7 hours of 0.48 s frames
const MAX_MARKS = 20000;

/** One frame log from a backup (scores as base64): checked and rebuilt, or null. */
export function sanitizeFrames(f) {
  if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !f.id || f.id.length >= 80) return null;
  const n = f.n;
  if (!Number.isInteger(n) || n < 1 || n > MAX_FRAMES) return null;
  const sc = fromB64(f.sc, MAX_FRAMES);
  const dbv = fromB64(f.db, MAX_FRAMES);
  if (!sc || !dbv || sc.length !== n || dbv.length !== n) return null;
  for (let i = 0; i < n; i++) if (sc[i] > 200 && sc[i] !== 255) return null; // scores are 0..200, or 255 = not analysed
  if (!Array.isArray(f.marks) || !f.marks.length || f.marks.length > MAX_MARKS) return null;
  const marks = [];
  for (const m of f.marks) {
    if (!Array.isArray(m) || m.length !== 3) return null;
    const [i, off, br] = m;
    if (!Number.isInteger(i) || i < 0 || i >= n || (marks.length && i <= marks[marks.length - 1][0])) return null;
    if (!finite(off) || Math.abs(off) > 2 * 86400000 || (br !== 0 && br !== 1)) return null;
    marks.push([i, Math.round(off), br]);
  }
  if (marks[0][0] !== 0) return null;
  return { id: f.id, v: 1, n, sc, db: dbv, marks };
}

/** Validate a backup file and return its nights and frame logs (and settings, unchecked here: pass them through sanitizeSettings). Throws on anything unexpected. */
/**
 * How long ago the last backup was, in calendar days (so 23:50 yesterday is "yesterday", not "today"):
 * { days, ago: 'today' | 'yesterday' | 'N days ago' }, or null when there is none.
 */
export function backupAge(at, now = Date.now()) {
  if (!Number.isFinite(at)) return null;
  const a = new Date(at), b = new Date(now);
  const days = Math.max(0, Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000));
  return { days, ago: days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days.toLocaleString()} days ago` };
}

export function readBackup(text) {
  let o;
  try { o = JSON.parse(text); } catch { throw new Error('Not a bedside backup (not valid JSON).'); }
  if (!o || o.kind !== BACKUP_KIND || !Array.isArray(o.nights)) throw new Error('Not a bedside backup.');
  // every bedside backup has carried a whole-number version since the first one: anything else isn't ours
  if (!Number.isInteger(o.version) || o.version < 1) throw new Error('Not a bedside backup (no version number).');
  if (o.version > BACKUP_VERSION) throw new Error('This backup was made by a newer version of bedside. Update bedside, then restore it.');
  const nights = o.nights.slice(0, 20000).map(sanitizeNight).filter(Boolean);
  const ids = new Set(nights.filter((n) => n.source === 'bedside').map((n) => n.id));
  const frames = (Array.isArray(o.frames) ? o.frames.slice(0, 20000) : []).map(sanitizeFrames).filter((f) => f && ids.has(f.id));
  return { nights, frames, settings: o.settings && typeof o.settings === 'object' ? o.settings : null, skipped: o.nights.length - nights.length };
}

/** A restored night that replaces one already on the phone keeps the phone's notes, tags and rating where the backup has none. */
export function mergeRestored(existing, incoming) {
  if (!existing) return incoming;
  return {
    ...incoming,
    notes: incoming.notes || existing.notes || '',
    tags: incoming.tags && incoming.tags.length ? incoming.tags : existing.tags || [],
    rating: incoming.rating ?? existing.rating ?? null,
  };
}

/**
 * Settings from a backup (already checked by sanitizeSettings), except that clips are never kept for a shorter time
 * than now: a lower value would delete clips at the next start, and backups don't hold clips, so that can't be undone.
 */
export function mergeRestoredSettings(current, restored) {
  return { ...restored, clipDays: Math.max(current.clipDays, restored.clipDays) };
}
