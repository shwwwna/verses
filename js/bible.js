import { parseRef, formatRef } from './books.js';

export const TRANSLATIONS = {
  kjv: { label: 'KJV', name: 'King James Version' },
  web: { label: 'WEB', name: 'World English Bible' },
};

const cache = new Map();

export function loadBook(translation, slug) {
  const key = `${translation}/${slug}`;
  if (!cache.has(key)) {
    cache.set(
      key,
      fetch(`data/bible/${key}.json`).then((r) => {
        if (!r.ok) throw new Error(`Could not load ${key}`);
        return r.json();
      }).catch((e) => { cache.delete(key); throw e; }),
    );
  }
  return cache.get(key);
}

// Returns { label, verses: [{ c, v, text }] } or throws on a bad reference.
export async function getPassage(translation, ref) {
  const p = parseRef(ref);
  if (!p) throw new Error(`Can't read the reference "${ref}"`);
  const book = await loadBook(translation, p.book.slug);
  const verses = [];
  const lastC = Math.min(p.end.c, book.chapters.length);
  if (p.start.c > book.chapters.length) throw new Error(`${p.book.name} has ${book.chapters.length} chapters`);
  for (let c = p.start.c; c <= lastC; c++) {
    const chap = book.chapters[c - 1];
    const from = c === p.start.c && p.start.v ? p.start.v : 1;
    const to = c === p.end.c && p.end.v ? Math.min(p.end.v, chap.length) : chap.length;
    for (let v = from; v <= to; v++) verses.push({ c, v, text: chap[v - 1] ?? '' });
  }
  if (!verses.length) throw new Error(`No verses found for "${ref}"`);
  return { label: formatRef(p), multiChapter: p.start.c !== lastC, verses };
}

export function refSlugs(refs) {
  return [...new Set(refs.map(parseRef).filter(Boolean).map((p) => p.book.slug))];
}

export function validateRef(ref) {
  const p = parseRef(ref);
  return p ? formatRef(p) : null;
}
