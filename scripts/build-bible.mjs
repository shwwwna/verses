// Regenerates data/bible/{kjv,web}/<slug>.json from the npm packages `bible-kjv` and
// `world-english-bible`. Both texts are public domain. Run once; the output is committed.
//
//   npm install --no-save bible-kjv world-english-bible
//   node scripts/build-bible.mjs
//
// Output per book: { "name": "Psalms", "chapters": [["verse 1", "verse 2", ...], ...] }
// WEB poetry keeps its line breaks as "\n" inside a verse.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { BOOKS } from '../js/books.js';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const kjvDir = path.join(path.dirname(require.resolve('bible-kjv/package.json')), 'dist/resources');
const webDir = path.join(path.dirname(require.resolve('world-english-bible/package.json')), 'json');

const tidy = (s) => s.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();

function kjvVerse(raw) {
  return tidy(
    raw
      .replace(/<RF>.*?<Rf>/g, '') // translators' footnotes
      .replace(/<CM>/g, '') // paragraph marks
      .replace(/<\/?[A-Za-z]{1,3}>/g, ''), // italics, red letter, OT-quote markers
  );
}

for (const t of ['kjv', 'web']) fs.mkdirSync(path.join(root, 'data/bible', t), { recursive: true });

let verseCount = { kjv: 0, web: 0 };
for (const book of BOOKS) {
  // KJV: resources/<bookIndex>/<chapter>.json, each an array of verse strings
  const kjvBookDir = path.join(kjvDir, String(book.index));
  const nChapters = fs.readdirSync(kjvBookDir).filter((f) => f.endsWith('.json')).length;
  const kjv = [];
  for (let c = 1; c <= nChapters; c++) {
    const verses = JSON.parse(fs.readFileSync(path.join(kjvBookDir, `${c}.json`), 'utf8')).map(kjvVerse);
    kjv.push(verses);
    verseCount.kjv += verses.length;
  }

  // WEB: flat array of typed chunks; join chunks by chapter/verse, line breaks become "\n"
  const chunks = JSON.parse(fs.readFileSync(path.join(webDir, `${book.slug}.json`), 'utf8'));
  const web = [];
  let last = null;
  for (const ch of chunks) {
    if (ch.type === 'line break' && last) { last.text += '\n'; continue; }
    if (ch.type !== 'line text' && ch.type !== 'paragraph text') continue;
    const c = ch.chapterNumber - 1;
    const v = ch.verseNumber - 1;
    web[c] ??= [];
    web[c][v] = (web[c][v] ?? '') + ch.value;
    last = { get text() { return web[c][v]; }, set text(x) { web[c][v] = x; } };
  }
  const webClean = web.map((chap) => Array.from(chap ?? [], (v) => tidy(v ?? '')));
  webClean.forEach((chap) => (verseCount.web += chap.length));

  fs.writeFileSync(path.join(root, 'data/bible/kjv', `${book.slug}.json`), JSON.stringify({ name: book.name, chapters: kjv }));
  fs.writeFileSync(path.join(root, 'data/bible/web', `${book.slug}.json`), JSON.stringify({ name: book.name, chapters: webClean }));
}
console.log(`Wrote 66 books. KJV verses: ${verseCount.kjv}, WEB verses: ${verseCount.web}`);
