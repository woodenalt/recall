// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const FSRS = require('../fsrs.js');
const MD = require('../md.js');
const Data = require('../data.js');

const DAY = FSRS.DAY;
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);

test('FSRS-5 initial values match the reference parameters', () => {
  const p = FSRS.preview(null, 0, {});
  near(p[1].fsrs.s, 0.40255);
  near(p[2].fsrs.s, 1.18385);
  near(p[3].fsrs.s, 3.173);
  near(p[4].fsrs.s, 15.69105);
  near(p[3].fsrs.d, 5.2824, 1e-3);   // D0(3)
  near(p[1].fsrs.d, 7.1949, 1e-3);   // D0(1) = w4
  assert.deepEqual([p[2].label, p[3].label, p[4].label], ['1d', '3d', '16d']);
  assert.equal(p[1].label, '10m');
});

test('retrievability is 0.9 at t = S and the interval inverts it', () => {
  near(FSRS.retrievability(10, 10), 0.9, 1e-9);
  near(FSRS.intervalFor(10, 0.9), 10, 1e-9);
  near(FSRS.intervalFor(10, 0.8), 10 * (Math.pow(0.8, -2) - 1) / (19 / 81), 1e-9);
});

test('intervals are ordered and stability grows on success, shrinks on lapse', () => {
  let f = FSRS.preview(null, 0, {})[3].fsrs;            // first Good, due in 3 days
  let now = 3 * DAY;
  for (let i = 0; i < 4; i++) {
    const p = FSRS.preview(f, now, {});
    const [a, h, g, e] = [p[1], p[2], p[3], p[4]];
    assert.ok(h.ivlMs <= g.ivlMs && g.ivlMs < e.ivlMs, 'hard <= good < easy');
    assert.ok(g.fsrs.s > f.s, 'Good increases stability');
    assert.ok(a.fsrs.s < f.s, 'Again lowers stability');
    assert.equal(a.fsrs.lapses, f.lapses + 1);
    assert.ok(a.fsrs.d >= f.d && e.fsrs.d <= f.d, 'difficulty moves with rating');
    f = g.fsrs;
    now += g.ivlMs;
  }
  assert.ok(f.s > 20);
});

test('reviewing late gives a bigger stability gain than on time', () => {
  const f = FSRS.preview(null, 0, {})[3].fsrs;
  const onTime = FSRS.preview(f, 3 * DAY, {})[3].fsrs.s;
  const late = FSRS.preview(f, 10 * DAY, {})[3].fsrs.s;
  assert.ok(late > onTime);
});

test('same-day relearning after Again does not count a second lapse', () => {
  const f1 = FSRS.preview(null, 0, {})[3].fsrs;
  const lapsed = FSRS.preview(f1, 4 * DAY, {})[1].fsrs;
  assert.equal(lapsed.lapses, 1);
  const again = FSRS.preview(lapsed, 4 * DAY + 600000, {})[1].fsrs;
  assert.equal(again.lapses, 1);
  const good = FSRS.preview(lapsed, 4 * DAY + 600000, {})[3];
  assert.ok(good.fsrs.s >= lapsed.s);
  assert.ok(good.ivlMs >= DAY);
});

test('max interval is respected', () => {
  let f = FSRS.preview(null, 0, { maxIvl: 30 })[4].fsrs;
  let now = 0;
  for (let i = 0; i < 8; i++) {
    now += 30 * DAY;
    const p = FSRS.preview(f, now, { maxIvl: 30 });
    assert.ok(p[4].ivlMs <= 30 * DAY);
    f = p[4].fsrs;
  }
});

test('markdown: inline formatting and colors', () => {
  assert.equal(MD.inline('a **b** and *c* and ==d== and ~~e~~'),
    'a <strong>b</strong> and <em>c</em> and <mark>d</mark> and <del>e</del>');
  assert.equal(MD.inline('{red}hot{/red} {b}cool{/b} {green}ok{/}'),
    '<span class="c-red">hot</span> <span class="c-blue">cool</span> <span class="c-green">ok</span>');
  assert.equal(MD.inline('{red}a **b {blue}c{/blue}** d{/red}'),
    '<span class="c-red">a <strong>b <span class="c-blue">c</span></strong> d</span>');
  assert.equal(MD.inline('5 * 3 * 2'), '5 * 3 * 2');
  assert.equal(MD.inline('use `a<b` here'), 'use <code>a&lt;b</code> here');
  assert.equal(MD.inline('{unknown}x{/unknown}'), '{unknown}x{/unknown}');
});

test('markdown: HTML is escaped and only http(s) links are allowed', () => {
  const h = MD.render('<script>alert(1)</script> [x](javascript:alert(1)) [ok](https://a.com/b?c=1)');
  assert.ok(!h.includes('<script'));
  assert.ok(!h.includes('href="javascript'));
  assert.ok(h.includes('<a href="https://a.com/b?c=1" target="_blank" rel="noopener">ok</a>'));
});

test('markdown: blocks', () => {
  assert.equal(MD.render('# Title\ntext line 1\ntext line 2'), '<h1>Title</h1><p>text line 1<br>text line 2</p>');
  assert.equal(MD.render('- a\n- b\n  - c\n- d'), '<ul><li>a</li><li>b<ul><li>c</li></ul></li><li>d</li></ul>');
  assert.equal(MD.render('1. one\n2. two'), '<ol><li>one</li><li>two</li></ol>');
  assert.equal(MD.render('> quote\n> more'), '<blockquote>quote<br>more</blockquote>');
  assert.equal(MD.render('a\n\n---\n\nb'), '<p>a</p><hr><p>b</p>');
  assert.equal(MD.render('```\n<b>x</b>\n```'), '<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>');
  const t = MD.render('| Term | Meaning |\n|---|:-:|\n| {red}hawkish{/red} | tight policy |\n| dovish | loose |');
  assert.ok(t.startsWith('<table><thead><tr><th>Term</th><th style="text-align:center">Meaning</th></tr></thead>'));
  assert.ok(t.includes('<td><span class="c-red">hawkish</span></td>'));
  assert.equal((t.match(/<tr>/g) || []).length, 3);
});

test('markdown: plain() strips markup', () => {
  assert.equal(MD.plain('# Hi\n**bold** {red}red{/red} ==hl==\n- item\n| a | b |\n|---|---|\n| 1 | 2 |'),
    'Hi bold red hl • item a b 1 2');
});

test('data: tags, bulk parsing, due logic', () => {
  assert.deepEqual(Data.parseTags('#fin, Work  fin;bank'), ['fin', 'Work', 'bank']);
  const b = Data.parseBulk('mitigate :: reduce the severity\nheadwind\ttrend that slows growth\nbad line\nx | line one\\nline two\n:: nofront');
  assert.equal(b.cards.length, 3);
  assert.equal(b.skipped, 2);
  assert.equal(b.cards[2].back, 'line one\nline two');
  const c = Data.makeCard({ front: 'a', back: 'b' });
  assert.ok(Data.isNew(c) && !Data.isDue(c, Date.now()));
  c.fsrs = { s: 1, d: 5, last: 0, due: 1000, reps: 1, lapses: 0 };
  assert.ok(Data.isDue(c, 2000) && !Data.isDue(c, 500));
});

test('data: merge picks newest content, most recent review, unions reviews', () => {
  const mk = (id, front, updated, fsrsLast) => ({
    id, front, back: 'b', tags: [], deck: 'D', bg: '', src: '', created: 1, updated,
    fsrs: fsrsLast ? { s: 2, d: 5, last: fsrsLast, due: fsrsLast + DAY, reps: 1, lapses: 0 } : null,
  });
  const A = { cards: [mk('1', 'old', 10, 100), mk('2', 'only-A', 5, 0)], reviews: [['1', 100, 3]] };
  const B = { cards: [mk('1', 'new', 20, 50), mk('3', 'only-B', 7, 0)], reviews: [['1', 50, 3], ['1', 100, 3]] };
  const m = Data.merge(A, B);
  const byId = Object.fromEntries(m.cards.map(c => [c.id, c]));
  assert.equal(byId['1'].front, 'new');           // newer edit wins
  assert.equal(byId['1'].fsrs.last, 100);         // later review wins
  assert.ok(byId['2'] && byId['3']);
  assert.equal(m.reviews.length, 2);
  assert.deepEqual(m.stats, { added: 1, updated: 1, scheduled: 0, newReviews: 1 });
  // idempotent
  const again = Data.merge(m, B);
  assert.equal(again.cards.length, 3);
  assert.deepEqual(again.stats, { added: 0, updated: 0, scheduled: 0, newReviews: 0 });
  // deletion propagates when newer
  const del = Object.assign({}, mk('2', 'only-A', 99, 0), { deleted: true });
  const m2 = Data.merge(m, { cards: [del], reviews: [] });
  assert.equal(m2.cards.find(c => c.id === '2').deleted, true);
  // ...and can be undone by a still-newer edit
  const undel = mk('2', 'back again', 150, 0);
  const m3 = Data.merge(m2, { cards: [undel], reviews: [] });
  assert.equal(m3.cards.find(c => c.id === '2').deleted, undefined);
});

test('data: serialize/parse round trip', () => {
  const c = Data.makeCard({ front: 'x', back: '{red}y{/red}', tags: 'a b', deck: 'English', bg: 'blue' });
  c.fsrs = FSRS.preview(null, 1000, {})[3].fsrs;
  const text = Data.serialize({ cards: [c], reviews: [[c.id, 1000, 3]] }, { device: 'Mac' });
  const back = Data.parse(text);
  assert.deepEqual(back.cards[0], c);
  assert.deepEqual(back.reviews, [[c.id, 1000, 3]]);
  assert.equal(back.meta.device, 'Mac');
  assert.throws(() => Data.parse('nope'), /not valid JSON/);
  assert.throws(() => Data.parse('{"a":1}'), /No cards/);
});
