import { parseRef, formatRef } from './books.js';
import { ESV_PROXY_URL } from './config.js';

export const TRANSLATIONS = {
  kjv: { label: 'KJV', name: 'King James Version' },
  web: { label: 'WEB', name: 'World English Bible' },
  esv: { label: 'ESV', name: 'English Standard Version' },
};

// KJV and WEB are bundled as one JSON file per book.
const books = new Map();

function loadBook(translation, slug) {
  const key = `${translation}/${slug}`;
  if (!books.has(key)) {
    books.set(
      key,
      fetch(`data/bible/${key}.json`).then((r) => {
        if (!r.ok) throw new Error(`Could not load ${key}`);
        return r.json();
      }).catch((e) => { books.delete(key); throw e; }),
    );
  }
  return books.get(key);
}

async function bundledVerses(translation, p) {
  const book = await loadBook(translation, p.book.slug);
  if (p.start.c > book.chapters.length) throw new Error(`${p.book.name} has ${book.chapters.length} chapters`);
  const verses = [];
  const lastC = Math.min(p.end.c, book.chapters.length);
  for (let c = p.start.c; c <= lastC; c++) {
    const chap = book.chapters[c - 1];
    const from = c === p.start.c && p.start.v ? p.start.v : 1;
    const to = c === p.end.c && p.end.v ? Math.min(p.end.v, chap.length) : chap.length;
    for (let v = from; v <= to; v++) {
      const heading = book.headings?.[`${c}:${v}`]; // KJV psalm titles, printed above the verse
      verses.push(heading ? { c, v, text: chap[v - 1] ?? '', heading } : { c, v, text: chap[v - 1] ?? '' });
    }
  }
  if (!verses.length) throw new Error(`No verses found for "${formatRef(p)}"`);
  return verses;
}

// ESV passages come from Crossway's API (api.esv.org), only when a song is opened. Recent ones are
// kept in localStorage so they read offline; Crossway's terms cap stored text at 500 verses.
const API = 'https://api.esv.org/v3/passage/text/';
const PARAMS = {
  'include-passage-references': false,
  'include-verse-numbers': true,
  'include-first-verse-numbers': true,
  'include-footnotes': false,
  'include-footnote-body': false,
  'include-headings': false,
  'include-short-copyright': false,
  'indent-paragraphs': 0,
  'indent-poetry': false,
  'line-length': 0,
};
const STORE_KEY = 'esvPassages';
const MAX_SAVED_VERSES = 500;
const inflight = new Map();

// Splits ESV text with [v] or [c:v] markers into { c, v, text } verses.
function splitVerses(text, startC) {
  const verses = [];
  let c = startC;
  let lastV = 0;
  const parts = text.split(/\[(\d+)(?::(\d+))?\]/);
  for (let i = 1; i < parts.length; i += 3) {
    let v = +parts[i];
    if (parts[i + 1]) { c = +parts[i]; v = +parts[i + 1]; }
    else if (v < lastV) c++; // verse numbers restarted: new chapter
    lastV = v;
    const body = parts[i + 2].split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    verses.push({ c, v, text: body });
  }
  return verses;
}

// With a proxy configured the key stays on the server; without one, use the local-only key file.
async function request(qs) {
  if (ESV_PROXY_URL) return fetch(`${ESV_PROXY_URL}?${qs}`);
  const key = await import('./config.local.js').then((m) => m.ESV_API_KEY, () => null);
  if (!key) throw new Error('ESV isn’t set up yet. Choose KJV or WEB.');
  return fetch(`${API}?${qs}`, { headers: { Authorization: `Token ${key}` } });
}

async function fetchPassage(label, startC) {
  const qs = new URLSearchParams({ q: label, ...PARAMS });
  let res = await request(qs);
  if (res.status === 429) { // shared key is rate-limited: wait briefly and try once more
    await new Promise((r) => setTimeout(r, 3000));
    res = await request(qs);
  }
  if (res.status === 429) throw new Error('ESV is busy right now. Try again in a minute, or choose KJV or WEB.');
  if (!res.ok) throw new Error(`Couldn't load ${label} (ESV API ${res.status})`);
  const json = await res.json();
  const verses = splitVerses((json.passages || []).join('\n'), startC);
  if (!verses.length) throw new Error(`No verses found for "${label}"`);
  return verses;
}

// Saved passages as [label, verses] pairs, least recently used first.
function readSaved() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { return []; }
}

function save(label, verses) {
  const saved = [...readSaved().filter(([l]) => l !== label), [label, verses]];
  let total = saved.reduce((n, [, v]) => n + v.length, 0);
  while (total > MAX_SAVED_VERSES) total -= saved.shift()[1].length;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(saved)); } catch { /* storage full */ }
}

// Earlier versions saved one key per passage with no limit.
Object.keys(globalThis.localStorage || {}).filter((k) => k.startsWith('esv:')).forEach((k) => localStorage.removeItem(k));

async function esvVerses(p, savedOnly) {
  const label = formatRef(p);
  let verses = readSaved().find(([l]) => l === label)?.[1];
  if (savedOnly) {
    if (!verses) throw new Error(`${label} isn't saved yet`);
    return verses;
  }
  if (!verses) {
    if (!inflight.has(label)) {
      inflight.set(label, fetchPassage(label, p.start.c).finally(() => inflight.delete(label)));
    }
    verses = await inflight.get(label);
  }
  save(label, verses);
  return verses;
}

// Returns { label, multiChapter, verses: [{ c, v, text, heading? }] } or throws on a bad reference.
// savedOnly never calls the ESV API: it returns what's already on the device or throws.
export async function getPassage(translation, ref, { savedOnly = false } = {}) {
  const p = parseRef(ref);
  if (!p) throw new Error(`Can't read the reference "${ref}"`);
  const verses = translation === 'esv' ? await esvVerses(p, savedOnly) : await bundledVerses(translation, p);
  return { label: formatRef(p), multiChapter: new Set(verses.map((v) => v.c)).size > 1, verses };
}

export function validateRef(ref) {
  const p = parseRef(ref);
  return p ? formatRef(p) : null;
}
