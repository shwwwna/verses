// The 66 books, in canonical order. `slug` names the data file in data/bible/<translation>/.
// `aliases` are extra spellings accepted when parsing a reference like "Ps 23:1".
export const BOOKS = [
  ['Genesis', ['gen', 'ge', 'gn']],
  ['Exodus', ['exod', 'exo', 'ex']],
  ['Leviticus', ['lev', 'le', 'lv']],
  ['Numbers', ['num', 'nu', 'nm']],
  ['Deuteronomy', ['deut', 'deu', 'dt']],
  ['Joshua', ['josh', 'jos']],
  ['Judges', ['judg', 'jdg']],
  ['Ruth', ['rut', 'ru']],
  ['1 Samuel', ['1 sam', '1sam', '1 sa', 'i samuel']],
  ['2 Samuel', ['2 sam', '2sam', '2 sa', 'ii samuel']],
  ['1 Kings', ['1 kgs', '1kgs', '1 ki', 'i kings']],
  ['2 Kings', ['2 kgs', '2kgs', '2 ki', 'ii kings']],
  ['1 Chronicles', ['1 chr', '1chr', '1 chron', 'i chronicles']],
  ['2 Chronicles', ['2 chr', '2chr', '2 chron', 'ii chronicles']],
  ['Ezra', ['ezr']],
  ['Nehemiah', ['neh', 'ne']],
  ['Esther', ['esth', 'est']],
  ['Job', ['jb']],
  ['Psalms', ['psalm', 'ps', 'psa', 'pss']],
  ['Proverbs', ['prov', 'pro', 'prv', 'pr']],
  ['Ecclesiastes', ['eccl', 'ecc', 'qoh']],
  ['Song of Solomon', ['song of songs', 'song', 'sos', 'canticles']],
  ['Isaiah', ['isa', 'is']],
  ['Jeremiah', ['jer', 'je']],
  ['Lamentations', ['lam', 'la']],
  ['Ezekiel', ['ezek', 'eze']],
  ['Daniel', ['dan', 'da', 'dn']],
  ['Hosea', ['hos', 'ho']],
  ['Joel', ['jl']],
  ['Amos', ['am']],
  ['Obadiah', ['obad', 'ob']],
  ['Jonah', ['jon']],
  ['Micah', ['mic', 'mi']],
  ['Nahum', ['nah', 'na']],
  ['Habakkuk', ['hab']],
  ['Zephaniah', ['zeph', 'zep']],
  ['Haggai', ['hag']],
  ['Zechariah', ['zech', 'zec']],
  ['Malachi', ['mal']],
  ['Matthew', ['matt', 'mat', 'mt']],
  ['Mark', ['mrk', 'mk', 'mr']],
  ['Luke', ['luk', 'lk']],
  ['John', ['jhn', 'jn']],
  ['Acts', ['act', 'ac']],
  ['Romans', ['rom', 'ro', 'rm']],
  ['1 Corinthians', ['1 cor', '1cor', 'i corinthians']],
  ['2 Corinthians', ['2 cor', '2cor', 'ii corinthians']],
  ['Galatians', ['gal', 'ga']],
  ['Ephesians', ['eph']],
  ['Philippians', ['phil', 'php']],
  ['Colossians', ['col']],
  ['1 Thessalonians', ['1 thess', '1thess', '1 th', 'i thessalonians']],
  ['2 Thessalonians', ['2 thess', '2thess', '2 th', 'ii thessalonians']],
  ['1 Timothy', ['1 tim', '1tim', '1 ti', 'i timothy']],
  ['2 Timothy', ['2 tim', '2tim', '2 ti', 'ii timothy']],
  ['Titus', ['tit']],
  ['Philemon', ['phlm', 'phm']],
  ['Hebrews', ['heb']],
  ['James', ['jas', 'jm']],
  ['1 Peter', ['1 pet', '1pet', '1 pe', 'i peter']],
  ['2 Peter', ['2 pet', '2pet', '2 pe', 'ii peter']],
  ['1 John', ['1 jn', '1jn', '1 jhn', 'i john']],
  ['2 John', ['2 jn', '2jn', 'ii john']],
  ['3 John', ['3 jn', '3jn', 'iii john']],
  ['Jude', ['jud']],
  ['Revelation', ['rev', 're', 'revelations', 'apocalypse']],
].map(([name, aliases], i) => ({
  index: i + 1,
  name,
  slug: name.toLowerCase().replace(/\s+/g, ''),
  aliases,
}));

const norm = (s) => s.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
const LOOKUP = new Map();
for (const b of BOOKS) {
  LOOKUP.set(norm(b.name), b);
  LOOKUP.set(b.slug, b);
  for (const a of b.aliases) LOOKUP.set(norm(a), b);
}

export function findBook(text) {
  return LOOKUP.get(norm(text)) || LOOKUP.get(norm(text).replace(/ /g, '')) || null;
}

// Parses "Psalm 23", "John 3:16", "Romans 8:28-39", "John 1:1-2:5".
// Returns { book, start: {c, v}, end: {c, v} } with v = null meaning the whole chapter.
export function parseRef(ref) {
  const m = String(ref).trim().match(/^(.+?)\s+(\d+)(?::(\d+))?(?:\s*[-–]\s*(\d+)(?::(\d+))?)?$/);
  if (!m) return null;
  const book = findBook(m[1]);
  if (!book) return null;
  const c1 = +m[2];
  const v1 = m[3] ? +m[3] : null;
  let c2 = c1;
  let v2 = v1;
  if (m[4]) {
    if (m[5]) { c2 = +m[4]; v2 = +m[5]; }
    else if (v1 === null) { c2 = +m[4]; v2 = null; } // "Psalm 1-2"
    else { v2 = +m[4]; }
  }
  return { book, start: { c: c1, v: v1 }, end: { c: c2, v: v2 } };
}

export function formatRef(p) {
  const name = p.book.name === 'Psalms' && p.start.c === p.end.c ? 'Psalm' : p.book.name;
  const s = p.start.v === null ? `${p.start.c}` : `${p.start.c}:${p.start.v}`;
  if (p.start.c === p.end.c && p.start.v === p.end.v) return `${name} ${s}`;
  if (p.start.c === p.end.c) return `${name} ${s}-${p.end.v}`;
  const e = p.end.v === null ? `${p.end.c}` : `${p.end.c}:${p.end.v}`;
  return `${name} ${s}-${e}`;
}
