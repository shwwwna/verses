// Practice steps for learning a passage by heart: read it, say it with words missing, say it from first
// letters, then recite it from memory. The learn page shows every step; the review session only Recite.
import { tokenize, shuffled, fold } from './memory.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pref = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};

export const STEPS = [
  { id: 'read', label: 'Read', tip: 'Read it aloud two or three times, noticing how each phrase leads to the next.' },
  { id: 'blanks', label: 'Blanks', tip: 'Say the whole passage, filling in the missing words. Tap a blank to peek.' },
  { id: 'letters', label: 'Letters', tip: 'Only first letters are left. Say each word as you go. Tap a letter to peek.' },
  { id: 'recite', label: 'Recite', tip: 'Now from memory.' },
];

// The passages' words, numbered in reading order (t.i), grouped the way they're shown.
export function buildText(passages) {
  const words = [];
  const blocks = passages.filter((p) => !p.error).map((p) => ({
    label: p.label,
    multiChapter: p.multiChapter,
    poetic: p.verses.some((v) => v.text.includes('\n')),
    verses: p.verses.filter((v) => v.text).map((v) => ({
      c: v.c, v: v.v, text: v.text,
      tokens: tokenize(v.text).map((t) => (t.word ? (words.push(t), Object.assign(t, { i: words.length - 1 })) : t)),
    })),
  })).filter((b) => b.verses.length);
  return { blocks, words };
}

// Passage text with each word drawn by `word(t)`. Verse paragraphs carry data-verse="block-verse".
function textHTML(model, tLabel, word) {
  return model.blocks.map((b, bi) => {
    let lastC = null;
    const body = b.verses.map((v, vi) => {
      const chap = b.multiChapter && v.c !== lastC ? `<div class="chap">Chapter ${v.c}</div>` : '';
      lastC = v.c;
      return `${chap}<p class="${b.poetic ? 'poem' : ''}" data-verse="${bi}-${vi}"><span class="vn">${v.v}</span>${v.tokens.map((t) => (t.word ? word(t) : esc(t.gap))).join('')}</p>`;
    }).join('');
    return `<section class="passage"><h2>${esc(b.label)}<small>${esc(tLabel)}</small></h2><div class="scripture practice-text">${body}</div></section>`;
  }).join('');
}

const width = (t) => `--w:${Math.min(t.word.length, 12)}`;
const hole = (t) => `<span class="w hole" data-i="${t.i}" style="${width(t)}"></span>`;
const peek = (t) => `<span class="w peek">${esc(t.word)}</span>`;
const nextButton = (id) => {
  const s = STEPS[STEPS.findIndex((x) => x.id === id) + 1];
  return s ? `<div class="actions"><button class="btn primary" type="button" data-step="${s.id}">Next: ${s.label} ›</button></div>` : '';
};

// Renders one step into `el` and returns a cleanup function.
// ctx: { passages, tLabel, onStep(id), onResult(result) -> message, next?: { label, run }, autoFocus? }
export function renderStep(el, step, ctx) {
  const model = buildText(ctx.passages);
  if (!model.words.length) {
    const why = ctx.passages.find((p) => p.error)?.error;
    el.innerHTML = `<p class="empty">These verses couldn’t be loaded, so there’s nothing to practice yet.${why ? `<br>${esc(why)}` : ''}</p>`;
    return () => {};
  }
  el.onclick = (e) => {
    const b = e.target.closest('[data-step]');
    if (b) ctx.onStep(b.dataset.step);
  };
  const steps = { read, blanks, letters, recite };
  return (steps[step] || read)(el, model, ctx) || (() => {});
}

// ---------- Read ----------
const synth = globalThis.speechSynthesis;

// Spoken forms: "1 Corinthians 13:4-8" -> "First Corinthians 13, verses 4 to 8"; KJV's "LORD" -> "Lord".
const ORD = { 1: 'First', 2: 'Second', 3: 'Third' };
const spokenRef = (label) => label
  .replace(/^([123]) /, (_, n) => `${ORD[n]} `)
  .replace(/(\d+):(\d+)-(\d+)$/, '$1, verses $2 to $3')
  .replace(/(\d+):(\d+)$/, '$1, verse $2')
  .replace(/-/g, ' to ');
const spokenText = (s) => s.replace(/\n/g, ' ').replace(/\b([A-Z])([A-Z]+)\b/g, (_, a, b) => a + b.toLowerCase());

function pickVoice() {
  const voices = synth.getVoices().filter((v) => /^en(-|_|$)/i.test(v.lang));
  return voices.find((v) => v.default) || voices.find((v) => v.localService) || voices[0] || null;
}

function read(el, model, ctx) {
  const canSpeak = !!synth && typeof SpeechSynthesisUtterance === 'function';
  el.innerHTML = `
    <p class="tip">${STEPS[0].tip}</p>
    ${canSpeak ? `<div class="practice-bar">
      <button class="btn" type="button" data-listen aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg><span>Listen</span></button>
      <label class="check"><input type="checkbox" data-repeat> Repeat</label>
    </div>` : ''}
    ${textHTML(model, ctx.tLabel, (t) => esc(t.word))}
    ${nextButton('read')}`;
  if (!canSpeak) return;

  const btn = el.querySelector('[data-listen]');
  const repeat = el.querySelector('[data-repeat]');
  let playing = false;
  let timer = null;
  let run = 0; // cancel() can fire a stale 'end' after a new run has started; ignore those
  const mark = (key) => el.querySelectorAll('[data-verse]').forEach((p) => p.classList.toggle('speaking', p.dataset.verse === key));
  const setPlaying = (on) => {
    playing = on;
    btn.setAttribute('aria-pressed', String(on));
    btn.querySelector('span').textContent = on ? 'Stop' : 'Listen';
    if (!on) mark(null);
  };
  const stop = () => { run++; clearTimeout(timer); synth.cancel(); setPlaying(false); };
  const play = () => {
    const mine = ++run;
    synth.cancel();
    const voice = pickVoice();
    const parts = model.blocks.flatMap((b, bi) => [
      { text: spokenRef(b.label), key: null },
      ...b.verses.map((v, vi) => ({ text: spokenText(v.text), key: `${bi}-${vi}` })),
    ]);
    parts.forEach((part, k) => {
      const u = new SpeechSynthesisUtterance(part.text);
      if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'en-US';
      u.rate = 0.9;
      u.onstart = () => { if (mine === run) mark(part.key); };
      if (k === parts.length - 1) {
        u.onend = () => {
          if (mine !== run || !playing) return;
          if (repeat.checked) { mark(null); timer = setTimeout(play, 1200); } else setPlaying(false);
        };
      }
      synth.speak(u);
    });
    setPlaying(true);
  };
  btn.onclick = () => (playing ? stop() : play());
  return stop;
}

// ---------- Blanks ----------
const LEVELS = 4; // 25%, 50%, 75%, 100% of words hidden

function blanks(el, model, ctx) {
  const order = shuffled(model.words.length);
  let level = 1;
  const draw = () => {
    const hidden = new Set(order.slice(0, Math.ceil((model.words.length * level) / LEVELS)));
    el.innerHTML = `
      <p class="tip">${STEPS[1].tip}</p>
      <div class="practice-bar">
        <button class="btn" type="button" data-level="-1" ${level === 1 ? 'disabled' : ''}>Fewer</button>
        <span class="level" aria-live="polite">${Math.round((100 * level) / LEVELS)}% hidden</span>
        <button class="btn" type="button" data-level="1" ${level === LEVELS ? 'disabled' : ''}>More</button>
      </div>
      ${textHTML(model, ctx.tLabel, (t) => (hidden.has(t.i)
        ? `<button type="button" class="w blank" data-i="${t.i}" style="${width(t)}"><span class="skip">Show word</span></button>`
        : esc(t.word)))}
      ${nextButton('blanks')}`;
  };
  draw();
  const onclick = el.onclick;
  el.onclick = (e) => {
    const lv = e.target.closest('[data-level]');
    if (lv) { level = Math.min(LEVELS, Math.max(1, level + +lv.dataset.level)); draw(); el.querySelector(`[data-level="${lv.dataset.level}"]:not(:disabled)`)?.focus(); return; }
    const b = e.target.closest('.blank');
    if (b) { b.outerHTML = peek(model.words[+b.dataset.i]); return; }
    onclick(e);
  };
}

// ---------- Letters ----------
function letters(el, model, ctx) {
  el.innerHTML = `
    <p class="tip">${STEPS[2].tip}</p>
    ${textHTML(model, ctx.tLabel, (t) => `<button type="button" class="w letter" data-i="${t.i}" aria-label="${esc(t.word[0])}, show word">${esc(t.word[0])}</button>`)}
    ${nextButton('letters')}`;
  const onclick = el.onclick;
  el.onclick = (e) => {
    const b = e.target.closest('.letter');
    if (b) { b.outerHTML = peek(model.words[+b.dataset.i]); return; }
    onclick(e);
  };
}

// ---------- Recite ----------
function recite(el, model, ctx) {
  let mode = pref.get('reciteMode', 'type') === 'say' ? 'say' : 'type';
  el.innerHTML = `
    <p class="tip"></p>
    <div class="seg recite-mode" role="radiogroup" aria-label="How to recite">
      <button type="button" role="radio" data-mode="type">Type it</button>
      <button type="button" role="radio" data-mode="say">Say it</button>
    </div>
    <div data-recite></div>`;
  const box = el.querySelector('[data-recite]');
  const start = (focus) => {
    el.querySelector('.tip').textContent = `${STEPS[3].tip} ${mode === 'type' ? 'Type the first letter of each word.' : 'Say it out loud, then check yourself.'}`;
    el.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
    box.onclick = null;
    (mode === 'type' ? reciteType : reciteSay)(box, model, { ...ctx, autoFocus: focus });
  };
  start(ctx.autoFocus);
  const onclick = el.onclick;
  el.onclick = (e) => {
    const m = e.target.closest('[data-mode]');
    if (m) {
      if (m.dataset.mode !== mode) { mode = m.dataset.mode; pref.set('reciteMode', mode); start(true); }
      return;
    }
    onclick(e);
  };
}

function resultHTML({ score, right, total }, message, ctx) {
  return `<div class="result" role="status">
    ${score == null ? '' : `<p class="result-score">${Math.round(score * 100)}%</p><p>${right} of ${total} words right the first time.</p>
      ${right < total ? '<p class="fine">Words to work on are underlined above.</p>' : ''}`}
    ${message ? `<p class="fine">${message}</p>` : ''}
    <div class="actions">
      <button class="btn" type="button" data-again>Try again</button>
      ${ctx.next ? `<button class="btn primary" type="button" data-next>${esc(ctx.next.label)}</button>` : ''}
    </div>
  </div>`;
}

function bindResult(box, ctx, restart) {
  box.querySelector('[data-again]').onclick = restart;
  const n = box.querySelector('[data-next]');
  if (n) n.onclick = ctx.next.run;
  box.querySelector('.result').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  (n || box.querySelector('[data-again]')).focus({ preventScroll: true });
}

// Type the first letter of each word. A wrong letter gets one more try; a second miss, or Hint, shows it.
function reciteType(box, model, ctx) {
  const total = model.words.length;
  box.innerHTML = `
    <div class="type-bar">
      <input class="type-in" type="text" aria-label="Type the first letter of each word" placeholder="Type first letters" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done">
      <button class="btn" type="button" data-hint>Hint</button>
    </div>
    <p class="fine center progress" aria-live="polite"></p>
    ${textHTML(model, ctx.tLabel, hole)}
    <p class="center"><button class="link" type="button" data-rest>Show the rest</button></p>
    <div data-result></div>`;
  const input = box.querySelector('.type-in');
  const progress = box.querySelector('.progress');
  const nodes = [];
  box.querySelectorAll('.w[data-i]').forEach((n) => { nodes[+n.dataset.i] = n; });
  const tries = new Uint8Array(total);
  let pos = 0;
  let right = 0;

  const show = () => {
    progress.textContent = pos < total ? `Word ${pos + 1} of ${total}` : '';
    if (pos >= total) return;
    nodes[pos].classList.add('cur');
    const r = nodes[pos].getBoundingClientRect();
    const vh = globalThis.visualViewport?.height || innerHeight;
    if (r.bottom > vh - 24 || r.top < 120) nodes[pos].scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  const settle = (kind) => {
    const n = nodes[pos];
    n.className = `w ${kind}`;
    n.removeAttribute('style');
    n.textContent = model.words[pos].word;
    if (kind === 'ok') right++;
    pos++;
    if (pos < total) show(); else finish();
  };
  const press = (ch) => {
    if (pos >= total) return;
    const f = fold(ch);
    if (!/[\p{L}\p{N}]/u.test(f)) return;
    if (f === model.words[pos].first) return settle(tries[pos] ? 'slip' : 'ok');
    if (++tries[pos] >= 2) return settle('miss');
    const n = nodes[pos];
    n.classList.remove('wrong');
    void n.offsetWidth; // restart the shake
    n.classList.add('wrong');
  };
  const finish = () => {
    progress.textContent = '';
    input.disabled = true;
    input.blur();
    box.querySelector('[data-hint]').disabled = true;
    box.querySelector('[data-rest]').hidden = true;
    const result = { mode: 'type', score: right / total, right, total };
    const message = ctx.onResult(result);
    const slot = box.querySelector('[data-result]');
    slot.innerHTML = resultHTML(result, message, ctx);
    bindResult(slot, ctx, () => reciteType(box, model, { ...ctx, autoFocus: true }));
  };

  // Mobile keyboards may compose several letters before committing them, so read what's new in the
  // field rather than single keys, and only clear it once nothing is being composed.
  let seen = '';
  input.addEventListener('input', (e) => {
    const v = input.value;
    const fresh = v.startsWith(seen) ? v.slice(seen.length) : v.slice(-1);
    for (const ch of fresh) press(ch);
    seen = v;
    if (!e.isComposing) { input.value = ''; seen = ''; }
  });
  input.addEventListener('compositionend', () => { input.value = ''; seen = ''; });
  box.querySelector('[data-hint]').onclick = () => { settle('miss'); input.focus(); };
  box.querySelector('[data-rest]').onclick = () => { while (pos < total) settle('miss'); };
  box.onclick = (e) => { if (e.target.closest('.scripture') && !input.disabled) input.focus(); };
  show();
  if (ctx.autoFocus) input.focus({ preventScroll: true });
}

// Say it from memory, then reveal the passage and grade yourself.
const GRADES = [
  ['again', 'Forgot', 'Missed a lot'],
  ['hard', 'Hard', 'A few slips'],
  ['good', 'Good', 'Got it'],
  ['easy', 'Easy', 'Word perfect'],
];

function reciteSay(box, model, ctx) {
  box.innerHTML = `
    ${textHTML(model, ctx.tLabel, hole)}
    <div class="actions"><button class="btn primary" type="button" data-check>Check</button></div>
    <div data-result></div>`;
  box.querySelector('[data-check]').onclick = (e) => {
    box.querySelectorAll('.w.hole').forEach((n) => { n.outerHTML = esc(model.words[+n.dataset.i].word); });
    e.currentTarget.parentElement.outerHTML = `<p class="center">How did it go?</p>
      <div class="grades">${GRADES.map(([g, label, hint]) => `<button type="button" class="grade" data-grade="${g}"><strong>${label}</strong><span>${hint}</span></button>`).join('')}</div>`;
    box.querySelector('.grade[data-grade="good"]').focus({ preventScroll: true });
    box.querySelector('.grades').onclick = (ev) => {
      const g = ev.target.closest('[data-grade]');
      if (!g) return;
      const message = ctx.onResult({ mode: 'say', grade: g.dataset.grade });
      box.querySelector('.grades').previousElementSibling.remove();
      box.querySelector('.grades').remove();
      const slot = box.querySelector('[data-result]');
      slot.innerHTML = resultHTML({}, message, ctx);
      bindResult(slot, ctx, () => reciteSay(box, model, ctx));
    };
  };
}
