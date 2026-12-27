/* data.js — card model, file format, merging and bulk parsing (no DOM, works in Node too).
 *
 * File format (recall.json):
 * { "app":"recall", "version":1, "exported":"ISO", "device":"iPhone",
 *   "cards":[ { id, front, back, tags:[], deck, bg, src, created, updated, deleted?, fsrs:{s,d,last,due,reps,lapses}|null } ],
 *   "reviews":[ [cardId, timeMs, rating 1-4], ... ] }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Data = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BGS = ['', 'yellow', 'green', 'blue', 'pink', 'purple'];

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function parseTags(str) {
    if (Array.isArray(str)) str = str.join(' ');
    const seen = new Set();
    const out = [];
    for (let t of String(str || '').split(/[\s,;，；]+/)) {
      t = t.replace(/^#+/, '').trim();
      if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
    }
    return out;
  }

  function makeCard(o) {
    const now = o.now || Date.now();
    return {
      id: o.id || newId(),
      front: String(o.front || '').trim(),
      back: String(o.back || '').trim(),
      tags: parseTags(o.tags),
      deck: (o.deck || 'Default').trim() || 'Default',
      bg: BGS.includes(o.bg) ? o.bg : '',
      src: o.src || '',
      created: o.created || now,
      updated: o.updated || now,
      fsrs: o.fsrs || null,
    };
  }

  const normFront = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  const isNew = c => !c.fsrs || !c.fsrs.reps;
  const isDue = (c, endOfToday) => !!(c.fsrs && c.fsrs.reps && c.fsrs.due <= endOfToday);

  function endOfDay(now) {
    const d = new Date(now);
    d.setHours(23, 59, 59, 999);
    return d.getTime();
  }
  function startOfDay(now) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /** Merge incoming data into local data. Pure: returns new arrays and counts. */
  function merge(local, incoming) {
    const map = new Map();
    for (const c of local.cards || []) map.set(c.id, c);
    let added = 0, updated = 0, scheduled = 0;
    for (const inc of incoming.cards || []) {
      const cur = map.get(inc.id);
      if (!cur) { map.set(inc.id, inc); added++; continue; }
      let next = cur;
      let changed = false;
      if ((inc.updated || 0) > (cur.updated || 0)) {         // newer content wins
        next = Object.assign({}, cur, {
          front: inc.front, back: inc.back, tags: inc.tags, deck: inc.deck, bg: inc.bg,
          src: inc.src, updated: inc.updated, deleted: inc.deleted || undefined,
        });
        if (!inc.deleted) delete next.deleted;
        changed = true; updated++;
      }
      const lf = cur.fsrs ? cur.fsrs.last : 0;
      const nf = inc.fsrs ? inc.fsrs.last : 0;
      if (nf > lf) {                                          // more recent review wins
        next = Object.assign({}, next, { fsrs: inc.fsrs });
        changed = true; scheduled++;
      }
      if ((inc.created || Infinity) < (next.created || Infinity)) next = Object.assign({}, next, { created: inc.created });
      if (changed) map.set(inc.id, next);
    }
    const rmap = new Map();
    for (const r of local.reviews || []) rmap.set(r[0] + '|' + r[1], r);
    let newReviews = 0;
    for (const r of incoming.reviews || []) {
      const k = r[0] + '|' + r[1];
      if (!rmap.has(k)) { rmap.set(k, r); newReviews++; }
    }
    return {
      cards: Array.from(map.values()),
      reviews: Array.from(rmap.values()).sort((a, b) => a[1] - b[1]),
      stats: { added, updated, scheduled, newReviews },
    };
  }

  function serialize(state, meta) {
    const head = Object.assign({ app: 'recall', version: 1, exported: new Date().toISOString() }, meta || {});
    const cards = state.cards.slice().sort((a, b) => a.created - b.created);
    return '{' + Object.keys(head).map(k => JSON.stringify(k) + ':' + JSON.stringify(head[k])).join(',') +
      ',\n"cards":[\n' + cards.map(c => JSON.stringify(c)).join(',\n') +
      '\n],\n"reviews":[\n' + state.reviews.map(r => JSON.stringify(r)).join(',\n') + '\n]}\n';
  }

  function parse(text) {
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error('This file is not valid JSON.'); }
    if (Array.isArray(j)) j = { cards: j };
    if (!j || !Array.isArray(j.cards)) throw new Error('No cards found in this file.');
    const cards = [];
    for (const c of j.cards) {
      if (!c || !c.id || typeof c.front !== 'string') continue;
      const card = makeCard(c);
      card.updated = c.updated || card.created;
      if (c.deleted) card.deleted = true;
      if (c.fsrs && typeof c.fsrs.s === 'number') card.fsrs = c.fsrs;
      cards.push(card);
    }
    const reviews = (j.reviews || []).filter(r => Array.isArray(r) && r.length >= 3);
    return { cards, reviews, meta: { device: j.device, exported: j.exported } };
  }

  /** Bulk text: one card per line, front and back separated by TAB, "::", " | " or " => ". Use \n for line breaks. */
  function parseBulk(text) {
    const cards = [];
    let skipped = 0;
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      let idx = -1, len = 0;
      for (const sep of ['\t', '::', ' | ', ' => ']) {
        const k = line.indexOf(sep);
        if (k > 0 && (idx < 0 || k < idx)) { idx = k; len = sep.length; }
      }
      if (idx < 0) { skipped++; continue; }
      const f = line.slice(0, idx).trim().replace(/\\n/g, '\n');
      const b = line.slice(idx + len).trim().replace(/\\n/g, '\n');
      if (!f || !b) { skipped++; continue; }
      cards.push({ front: f, back: b });
    }
    return { cards, skipped };
  }

  return { BGS, newId, parseTags, makeCard, normFront, isNew, isDue, endOfDay, startOfDay, merge, serialize, parse, parseBulk };
});
