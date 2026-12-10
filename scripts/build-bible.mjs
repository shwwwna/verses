// Regenerates data/bible/{kjv,web}/<slug>.json from the npm packages `bible-kjv` and
// `world-english-bible`. Both texts are public domain. Run once; the output is committed.
//
//   npm install --no-save bible-kjv world-english-bible
//   node scripts/build-bible.mjs
//
// Output per book: { "name": "Psalms", "chapters": [["verse 1", "verse 2", ...], ...] }
// WEB poetry keeps its line breaks as "\n" inside a verse.
// KJV Psalms also gets "headings": { "23:1": "A Psalm of David.", "119:1": "ALEPH", ... }, shown above that verse.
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

// Printed KJV Bibles set psalm titles ("A Psalm of David.") and Psalm 119's acrostic letters ("ALEPH.")
// above the verse, but the source merges them into the verse text. Move them out, so verse 1 reads
// (and is memorized) as printed. The WEB source already leaves titles out.
const PSALM_TITLE = /^(To the chief Musician|A Psalm|A Song|A Prayer|Shiggaion|Michtam|Maschil|David's Psalm)\b/;
const TITLE_ENDS = { 18: 'And he said,', 54: 'with us?' }; // titles that run past their first full stop

function splitPsalmHeadings(chapters) {
  const headings = {};
  chapters.forEach((verses, i) => {
    const c = i + 1;
    if (PSALM_TITLE.test(verses[0])) {
      const end = TITLE_ENDS[c] ? verses[0].indexOf(TITLE_ENDS[c]) + TITLE_ENDS[c].length : verses[0].indexOf('. ') + 1;
      if (end <= 0) throw new Error(`Can't find the end of the title of Psalm ${c}`);
      headings[`${c}:1`] = verses[0].slice(0, end).trim();
      verses[0] = verses[0].slice(end).trim();
    }
    if (c === 119) {
      for (let v = 0; v < verses.length; v += 8) {
        const m = verses[v].match(/^([A-Z]+)\. /);
        if (!m) throw new Error(`Missing acrostic letter at Psalm 119:${v + 1}`);
        headings[`119:${v + 1}`] = m[1];
        verses[v] = verses[v].slice(m[0].length);
      }
    }
  });
  return headings;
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

  const kjvOut = { name: book.name, chapters: kjv };
  if (book.name === 'Psalms') kjvOut.headings = splitPsalmHeadings(kjv);
  fs.writeFileSync(path.join(root, 'data/bible/kjv', `${book.slug}.json`), JSON.stringify(kjvOut));
  fs.writeFileSync(path.join(root, 'data/bible/web', `${book.slug}.json`), JSON.stringify({ name: book.name, chapters: webClean }));
}
console.log(`Wrote 66 books. KJV verses: ${verseCount.kjv}, WEB verses: ${verseCount.web}`);
