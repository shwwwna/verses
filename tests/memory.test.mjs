// Run from the repo root with: node --test
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const m = await import('../js/memory.js');

test('dates are local calendar days', () => {
  assert.equal(m.dayKey(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(m.addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(m.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(m.daysBetween('2026-03-07', '2026-03-09'), 2); // across a DST change in the US
  assert.equal(m.relativeDay('2026-12-10', '2026-12-10'), 'today');
  assert.equal(m.relativeDay('2026-12-11', '2026-12-10'), 'tomorrow');
  assert.equal(m.relativeDay('2026-12-15', '2026-12-10'), 'in 5 days');
  assert.equal(m.relativeDay('2027-02-01', '2026-12-10'), 'Feb 1, 2027');
});

test('good recitals space reviews out until memorized', () => {
  let item = { interval: 0, ease: 2.5, reps: 0, lapses: 0 };
  const gaps = [];
  for (let i = 0; i < 5; i++) {
    item = { ...item, ...m.schedule(item, 'good', '2026-01-01') };
    gaps.push(item.interval);
  }
  assert.deepEqual(gaps, [1, 3, 8, 20, 50]);
  assert.equal(m.stage({ ...item, last: '2026-01-01' }), 'memorized');
});

test('forgetting resets the gap and counts a lapse only after a success', () => {
  const first = m.schedule({ interval: 0, ease: 2.5, reps: 0, lapses: 0 }, 'again', '2026-01-01');
  assert.equal(first.lapses, 0);
  assert.equal(first.interval, 1);
  const later = m.schedule({ interval: 20, ease: 2.5, reps: 4, lapses: 0 }, 'again', '2026-01-01');
  assert.deepEqual([later.interval, later.reps, later.lapses, later.ease], [1, 0, 1, 2.3]);
  assert.equal(later.due, '2026-01-02');
});

test('easy and hard adjust ease within bounds', () => {
  assert.equal(m.schedule({ interval: 0, reps: 0 }, 'easy', '2026-01-01').interval, 4);
  const hard = m.schedule({ interval: 10, ease: 1.35, reps: 3 }, 'hard', '2026-01-01');
  assert.equal(hard.interval, 12);
  assert.equal(hard.ease, 1.3);
  const easy = m.schedule({ interval: 100, ease: 3, reps: 6 }, 'easy', '2026-01-01');
  assert.equal(easy.interval, 180);
  assert.equal(easy.ease, 3);
});

test('typed scores map to grades; a first recital tops out at good', () => {
  assert.equal(m.gradeForScore(1, false), 'easy');
  assert.equal(m.gradeForScore(1, true), 'good');
  assert.equal(m.gradeForScore(0.92, false), 'good');
  assert.equal(m.gradeForScore(0.75, false), 'hard');
  assert.equal(m.gradeForScore(0.5, false), 'again');
});

test('extra practice never pushes a review out, but forgetting brings it back', () => {
  mem.clear();
  m.addItem('a', '2026-01-01');
  assert.equal(m.stage(m.getItem('a')), 'new');
  assert.equal(m.isDue(m.getItem('a'), '2026-01-01'), false); // new items are learned, not reviewed

  let r = m.recordResult('a', 'good', { today: '2026-01-01', score: 0.95, translation: 'kjv' });
  assert.equal(r.rescheduled, true);
  assert.equal(r.item.due, '2026-01-02');
  assert.equal(r.item.best, 95);
  assert.equal(r.item.t, 'kjv');

  r = m.recordResult('a', 'easy', { today: '2026-01-01', score: 1 });
  assert.equal(r.rescheduled, false);
  assert.equal(r.item.due, '2026-01-02');
  assert.equal(r.item.best, 100);

  r = m.recordResult('a', 'good', { today: '2026-01-02' });
  assert.equal(r.item.due, '2026-01-05');
  assert.equal(m.isDue(r.item, '2026-01-04'), false);
  assert.equal(m.isDue(r.item, '2026-01-05'), true);

  r = m.recordResult('a', 'again', { today: '2026-01-03' });
  assert.equal(r.rescheduled, true);
  assert.equal(r.item.due, '2026-01-04');
  assert.equal(r.item.lapses, 1);
});

test('streak counts back from today, or from yesterday before practicing', () => {
  const log = { '2026-01-01': 2, '2026-01-02': 1, '2026-01-03': 4 };
  assert.deepEqual(m.streak('2026-01-03', log), { days: 3, practicedToday: true });
  assert.deepEqual(m.streak('2026-01-04', log), { days: 3, practicedToday: false });
  assert.deepEqual(m.streak('2026-01-05', log), { days: 0, practicedToday: false });
  assert.deepEqual(m.recentDays(3, '2026-01-04', log).map((d) => d.count), [1, 4, 0]);
});

test('importing a backup keeps the more recently recited copy', () => {
  mem.clear();
  m.recordResult('a', 'good', { today: '2026-02-01' });
  m.recordResult('b', 'good', { today: '2026-01-01' });
  m.importData({
    items: {
      a: { due: '2026-01-10', last: '2026-01-09', interval: 1 }, // older than ours: ignored
      b: { due: '2026-03-01', last: '2026-02-20', interval: 9 }, // newer: taken
      c: { due: '2026-03-01', last: null, interval: 0 },
      bad: 'nope',
    },
    log: { '2026-01-01': 5, nonsense: 3 },
  });
  assert.equal(m.getItem('a').last, '2026-02-01');
  assert.equal(m.getItem('b').interval, 9);
  assert.ok(m.getItem('c'));
  assert.equal(m.getItem('bad'), null);
  assert.equal(m.exportData().log['2026-01-01'], 5);
  assert.equal(m.exportData().log.nonsense, undefined);
  assert.throws(() => m.importData({}), /no memory progress/);
});

test('tokenize splits words from gaps and folds first letters', () => {
  const t = m.tokenize('“The LORD’S burnt-offering—é, 144!”');
  assert.deepEqual(t.filter((x) => x.word).map((x) => [x.word, x.first]),
    [['The', 't'], ['LORD’S', 'l'], ['burnt-offering', 'b'], ['é', 'e'], ['144', '1']]);
  assert.equal(t.map((x) => x.word ?? x.gap).join(''), '“The LORD’S burnt-offering—é, 144!”');
  assert.deepEqual(m.tokenize("Yahweh is my shepherd:\nI shall").filter((x) => x.gap).map((x) => x.gap), [' ', ' ', ' ', ':\n', ' ']);
});

test('shuffled is a permutation', () => {
  let s = 1;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const order = m.shuffled(50, rand);
  assert.equal(order.length, 50);
  assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i));
});
