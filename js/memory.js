// Memorization progress: which passages you're learning, when each is next due, and your daily streak.
// Each song is one passage to learn. Everything stays on the device, in localStorage under one key:
// { items: { [songId]: Item }, log: { 'YYYY-MM-DD': recitals } }
//
// Item: { added, due, interval, ease, reps, lapses, last, best, t }
//   due/added/last  local calendar days, 'YYYY-MM-DD' (last is null until the first recital)
//   interval        days until the next review; ease grows it after each good recital (SM-2 style)
//   reps            good recitals in a row; lapses counts the times it was forgotten
//   best            best typed score, 0-100; t is the translation last recited in

const KEY = 'memory';
export const MEMORIZED_DAYS = 21; // memorized once you can recall it after a three-week gap
const MAX_INTERVAL = 180; // review everything at least twice a year
const LOG_DAYS = 400;

// ---------- dates ----------
// Local days, so "due today" follows the user's clock rather than UTC.
export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const parseDay = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (day, n) => { const d = parseDay(day); d.setDate(d.getDate() + n); return dayKey(d); };
export function daysBetween(from, to) {
  const utc = (day) => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((utc(to) - utc(from)) / 86400000);
}

// "today", "tomorrow", "in 5 days", or a date such as "Mar 3".
export function relativeDay(day, today = dayKey()) {
  const n = daysBetween(today, day);
  if (n <= 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n < 14) return `in ${n} days`;
  const d = parseDay(day);
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== parseDay(today).getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en', opts);
}

// ---------- scheduling ----------
// Grades: 'again' (forgot), 'hard', 'good', 'easy'. Returns the item's new schedule fields.
export function schedule(item, grade, today) {
  let { interval = 0, ease = 2.5, reps = 0, lapses = 0 } = item;
  if (grade === 'again') {
    if (reps > 0) lapses += 1; // failing before it was ever recalled isn't forgetting
    reps = 0;
    interval = 1;
    ease = Math.max(1.3, ease - 0.2);
  } else {
    if (reps === 0) interval = grade === 'easy' ? 4 : 1; // first good recital: check again tomorrow
    else {
      const factor = grade === 'hard' ? 1.2 : grade === 'good' ? ease : ease * 1.3;
      interval = Math.max(interval + 1, Math.round(interval * factor));
    }
    if (grade === 'hard') ease = Math.max(1.3, ease - 0.15);
    if (grade === 'easy') ease = Math.min(3, ease + 0.15);
    reps += 1;
  }
  interval = Math.min(interval, MAX_INTERVAL);
  return { interval, ease: Math.round(ease * 100) / 100, reps, lapses, due: addDays(today, interval) };
}

// Typed recital score (0-1) to a grade. A first recital, minutes after reading, can't prove much,
// so it tops out at 'good'.
export function gradeForScore(score, isFirst) {
  if (score >= 1 && !isFirst) return 'easy';
  if (score >= 0.9) return 'good';
  if (score >= 0.7) return 'hard';
  return 'again';
}

export const stage = (item) => (item.last == null ? 'new' : item.interval >= MEMORIZED_DAYS ? 'memorized' : 'learning');
export const isDue = (item, today = dayKey()) => item.last != null && item.due <= today;
export const strength = (item) => Math.min(1, (item.interval || 0) / MEMORIZED_DAYS);

// ---------- storage ----------
function read() {
  let m = null;
  try { m = JSON.parse(localStorage.getItem(KEY)); } catch { /* corrupt: start over */ }
  if (!m || typeof m !== 'object') m = {};
  if (!m.items || typeof m.items !== 'object') m.items = {};
  if (!m.log || typeof m.log !== 'object') m.log = {};
  return m;
}
function write(m) {
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* storage full */ }
}

export const getItem = (id) => read().items[id] || null;
export const allItems = () => Object.entries(read().items).map(([id, item]) => ({ id, ...item }));
export const isEmpty = () => !Object.keys(read().items).length;

export function addItem(id, today = dayKey()) {
  const m = read();
  if (!m.items[id]) {
    m.items[id] = { added: today, due: today, interval: 0, ease: 2.5, reps: 0, lapses: 0, last: null, best: null, t: null };
    write(m);
  }
  return m.items[id];
}

export function removeItem(id) {
  const m = read();
  delete m.items[id];
  write(m);
}

// Records a recital. The schedule only moves when the passage is due (or new), or when it was
// forgotten: extra practice never pushes a review further out. Returns { item, rescheduled }.
export function recordResult(id, grade, { today = dayKey(), score = null, translation = null } = {}) {
  const m = read();
  const item = m.items[id] || { added: today, due: today, interval: 0, ease: 2.5, reps: 0, lapses: 0, last: null, best: null, t: null };
  const rescheduled = item.last == null || item.due <= today || grade === 'again';
  if (rescheduled) Object.assign(item, schedule(item, grade, today));
  item.last = today;
  if (translation) item.t = translation;
  if (score != null) item.best = Math.max(item.best ?? 0, Math.round(score * 100));
  m.items[id] = item;
  m.log[today] = (m.log[today] || 0) + 1;
  const cutoff = addDays(today, -LOG_DAYS);
  for (const day of Object.keys(m.log)) if (day < cutoff) delete m.log[day];
  write(m);
  return { item, rescheduled };
}

// ---------- streaks ----------
// Consecutive days with at least one recital, counting back from today (or from yesterday, so a
// streak isn't lost before you've had a chance to practice today).
export function streak(today = dayKey(), log = read().log) {
  let day = log[today] ? today : addDays(today, -1);
  let days = 0;
  while (log[day]) { days++; day = addDays(day, -1); }
  return { days, practicedToday: !!log[today] };
}

export function recentDays(n = 7, today = dayKey(), log = read().log) {
  return Array.from({ length: n }, (_, i) => {
    const day = addDays(today, i - n + 1);
    return { day, count: log[day] || 0 };
  });
}

// ---------- backup ----------
export const exportData = () => read();

// Merges a backup into what's here: for each passage keep whichever copy was recited more recently.
export function importData(data) {
  if (!data || typeof data.items !== 'object' || data.items === null) throw new Error('no memory progress in this file');
  const m = read();
  for (const [id, item] of Object.entries(data.items)) {
    if (!item || typeof item.due !== 'string') continue;
    const mine = m.items[id];
    if (!mine || (item.last || '') > (mine.last || '')) m.items[id] = item;
  }
  for (const [day, n] of Object.entries(data.log || {})) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(n)) m.log[day] = Math.max(m.log[day] || 0, n);
  }
  write(m);
}

// ---------- words ----------
// Words keep inner apostrophes and hyphens ("LORD'S", "burnt-offering"); everything else is a gap.
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
export const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Splits text into [{ word, first }] and [{ gap }] tokens. `first` is the folded first letter to type.
export function tokenize(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(WORD)) {
    if (m.index > last) out.push({ gap: text.slice(last, m.index) });
    out.push({ word: m[0], first: fold(m[0])[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ gap: text.slice(last) });
  return out;
}

// A random order of 0..n-1, for hiding words a few at a time.
export function shuffled(n, random = Math.random) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
