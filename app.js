/* app.js — Recall: UI and app logic. */
(function () {
  'use strict';

  const DAY = FSRS.DAY;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const h = MD.esc;
  const VERSION = '1.0';

  function guessDevice() {
    const ua = navigator.userAgent || '';
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/Mac/.test(ua)) return 'Mac';
    return 'Device';
  }

  const DEFAULTS = { newPerSession: 20, maxReviews: 100, retention: 0.9, fontScale: 1.15, defaultDeck: 'Default', device: guessDevice() };

  const S = {
    cards: [], map: new Map(), reviews: [], settings: Object.assign({}, DEFAULTS),
    tab: 'review', deck: '', queue: [], revealed: false, undo: null, ahead: false,
    browse: { q: '', deck: '', limit: 60 },
    add: { mode: 'one', deck: '', tags: '', front: '', back: '', bg: '', bulk: '' },
    lastExport: 0, lastTa: null, searchCache: new Map(),
  };
  window.RecallDebug = { S };

  /* ---------------- helpers ---------------- */
  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms || 2200);
  }
  const fail = e => { console.error(e); toast('Something went wrong: ' + (e && e.message || e), 4000); };

  const live = () => S.cards.filter(c => !c.deleted);
  function reindex() {
    S.map = new Map(S.cards.map(c => [c.id, c]));
    S.searchCache.clear();
    refreshDeckList();
  }
  function decks() {
    const m = new Map();
    for (const c of live()) m.set(c.deck, (m.get(c.deck) || 0) + 1);
    return Array.from(m, ([name, n]) => ({ name, n })).sort((a, b) => a.name.localeCompare(b.name));
  }
  function refreshDeckList() {
    let dl = $('#deckList');
    if (!dl) { dl = document.createElement('datalist'); dl.id = 'deckList'; document.body.appendChild(dl); }
    dl.innerHTML = decks().map(d => '<option value="' + h(d.name) + '">').join('');
  }
  const fsOpts = () => ({ retention: S.settings.retention, maxIvl: 365 });
  function ago(ms) {
    if (!ms) return 'never';
    const d = Math.round((Data.startOfDay(Date.now()) - Data.startOfDay(ms)) / DAY);
    return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago';
  }
  function applySettings() {
    document.documentElement.style.setProperty('--scale', S.settings.fontScale);
  }
  const saveSettings = () => DB.setMeta('settings', S.settings).catch(fail);

  /* ---------------- session queue ---------------- */
  function buildQueue() {
    const now = Date.now(), end = Data.endOfDay(now);
    const pool = live().filter(c => !S.deck || c.deck === S.deck);
    let ids;
    if (S.ahead) {
      ids = pool.filter(c => !Data.isNew(c) && !Data.isDue(c, end))
        .sort((a, b) => a.fsrs.due - b.fsrs.due).slice(0, 20).map(c => c.id);
    } else {
      const due = pool.filter(c => Data.isDue(c, end)).sort((a, b) => a.fsrs.due - b.fsrs.due).slice(0, S.settings.maxReviews);
      const fresh = pool.filter(Data.isNew).sort((a, b) => a.created - b.created).slice(0, S.settings.newPerSession);
      ids = due.concat(fresh).map(c => c.id);
    }
    S.queue = ids;
    S.revealed = false;
    S.undo = null;
  }
  function curCard() {
    while (S.queue.length) {
      const c = S.map.get(S.queue[0]);
      if (c && !c.deleted) return c;
      S.queue.shift();
    }
    return null;
  }

  /* ---------------- card rendering ---------------- */
  function cardHTML(c, o) {
    o = o || {};
    const front = String(c.front || '');
    const center = !/\n/.test(front) && front.length < 48 && !/^\s*([#>|]|[-*+]\s|\d+[.)]\s)/.test(front);
    let html = '<article class="card' + (c.bg ? ' bg-' + c.bg : '') + '"' + (o.flip ? ' data-act="reveal"' : '') + '>' +
      '<div class="face front rich' + (center ? ' center' : '') + '">' + (MD.render(front) || '<p class="muted">(empty)</p>') + '</div>';
    if (o.reveal) {
      html += '<hr class="split"><div class="face back rich">' + (MD.render(c.back) || '<p class="muted">(empty)</p>') + '</div>';
      if (o.meta) {
        html += '<div class="meta"><span class="chip">' + h(c.deck) + '</span>' +
          (c.tags || []).map(t => '<span>#' + h(t) + '</span>').join(' ') + '</div>';
      }
    }
    return html + '</article>';
  }

  /* ---------------- views ---------------- */
  function viewReview() {
    const total = live().length;
    const deckOpts = '<option value="">All decks (' + total + ')</option>' +
      decks().map(d => '<option value="' + h(d.name) + '"' + (S.deck === d.name ? ' selected' : '') + '>' + h(d.name) + ' (' + d.n + ')</option>').join('');
    const c = curCard();
    const uniq = new Set(S.queue);
    let nNew = 0;
    uniq.forEach(id => { const k = S.map.get(id); if (k && Data.isNew(k)) nNew++; });
    const counts = '<span class="counts"><b class="n">' + nNew + '</b> new · <b class="d">' + (uniq.size - nNew) + '</b> ' + (S.ahead ? 'ahead' : 'due') + '</span>';
    let html = '<div class="bar"><select id="deckSel" aria-label="Deck">' + deckOpts + '</select>' + counts + '</div>';

    if (!c) {
      const now = Date.now();
      const future = live().filter(x => !Data.isNew(x) && x.fsrs.due > Data.endOfDay(now)).sort((a, b) => a.fsrs.due - b.fsrs.due);
      if (!total) {
        return html + '<div class="empty"><div class="big">📚</div><h2>No cards yet</h2><p class="muted">Add your first card, or import a file on the Sync tab.</p>' +
          '<button class="btn" data-tab="add">Add a card</button></div>';
      }
      html += '<div class="empty"><div class="big">🎉</div><h2>' + (S.ahead ? 'Extra practice done' : 'All caught up') + '</h2>';
      if (future.length) html += '<p class="muted">Next card is due in ' + FSRS.label(future[0].fsrs.due - now) + '.</p>';
      html += '<div class="row-btns" style="max-width:340px;margin:18px auto 0">';
      if (future.length) html += '<button class="btn ghost" data-act="ahead">Study ahead</button>';
      html += '<button class="btn" data-tab="add">Add cards</button></div></div>';
      return html;
    }

    html += cardHTML(c, { reveal: S.revealed, flip: !S.revealed, meta: true });
    html += '<div class="actions">';
    if (!S.revealed) {
      html += '<button class="btn block" data-act="reveal">Show answer</button>';
    } else {
      const p = FSRS.preview(c.fsrs, Date.now(), fsOpts());
      const names = ['', 'Again', 'Hard', 'Good', 'Easy'];
      html += '<div class="rates">' + [1, 2, 3, 4].map(g =>
        '<button class="rate r' + g + '" data-rate="' + g + '"><b>' + names[g] + '</b><small>' + p[g].label + '</small></button>').join('') + '</div>';
    }
    html += '<div class="mini"><button data-act="edit">✎ Edit</button>' +
      '<button data-act="undo"' + (S.undo ? '' : ' disabled style="opacity:.35"') + '>↶ Undo</button></div></div>';
    return html;
  }

  function editorHTML(p, v) {
    const colorBtns = MD.COLORS.slice(0, 5).map(c =>
      '<button type="button" class="tool" data-wrap="{' + c + '}|{/' + c + '}" aria-label="' + c + ' text"><span class="dot ' + c + '"></span></button>').join('');
    const bgs = Data.BGS.map(b =>
      '<button type="button" class="bgdot ' + (b || 'none') + (v.bg === b ? ' on' : '') + '" data-bg="' + b + '" aria-label="' + (b || 'no') + ' background"></button>').join('');
    return '<div class="two">' +
      '<div><label class="f" for="' + p + '-deck">Deck</label><input type="text" id="' + p + '-deck" list="deckList" value="' + h(v.deck) + '" autocapitalize="off" autocomplete="off"></div>' +
      '<div><label class="f" for="' + p + '-tags">Tags</label><input type="text" id="' + p + '-tags" value="' + h(v.tags) + '" placeholder="work finance" autocapitalize="off" autocomplete="off"></div></div>' +
      '<div class="tools" data-editor="' + p + '">' + colorBtns + '<span class="sep"></span>' +
      '<button type="button" class="tool" data-wrap="**|**" aria-label="bold"><b>B</b></button>' +
      '<button type="button" class="tool" data-wrap="==|==" aria-label="highlight"><mark>H</mark></button>' +
      '<button type="button" class="tool" data-lines="- " aria-label="bullet list">•</button>' +
      '<button type="button" class="tool" data-snip="table" aria-label="table">▦</button></div>' +
      '<label class="f" for="' + p + '-front">Front</label><textarea id="' + p + '-front" rows="3" autocapitalize="sentences">' + h(v.front) + '</textarea>' +
      '<label class="f" for="' + p + '-back">Back</label><textarea id="' + p + '-back" rows="6" autocapitalize="sentences">' + h(v.back) + '</textarea>' +
      '<div class="bgpick" id="' + p + '-bgs" data-value="' + h(v.bg || '') + '"><span class="small muted">Card color</span>' + bgs + '</div>' +
      '<div class="preview" id="' + p + '-preview"></div>';
  }

  function readEditor(p) {
    return {
      deck: $('#' + p + '-deck').value.trim() || S.settings.defaultDeck,
      tags: $('#' + p + '-tags').value,
      front: $('#' + p + '-front').value.trim(),
      back: $('#' + p + '-back').value.trim(),
      bg: $('#' + p + '-bgs').dataset.value || '',
    };
  }
  function updatePreview(p) {
    const box = $('#' + p + '-preview');
    if (!box || !$('#' + p + '-front')) return;
    const v = readEditor(p);
    box.innerHTML = (v.front || v.back) ? '<label class="f">Preview</label>' + cardHTML(v, { reveal: true }) : '';
  }

  const HELP = '<details class="hint"><summary>Formatting help</summary>' +
    '<p>Color: <code>{red}word{/red}</code> — red, orange, green, blue, purple (tap a dot to wrap the selected text).<br>' +
    'Highlight <code>==word==</code> · Bold <code>**word**</code> · Italic <code>*word*</code> · List <code>- item</code> · Heading <code># Title</code><br>' +
    'Table: tap ▦, then fill in the cells. Tables show without borders.</p></details>';

  function viewAdd() {
    const d = S.add;
    const seg = '<div class="seg"><button data-mode="one" class="' + (d.mode === 'one' ? 'on' : '') + '">One card</button>' +
      '<button data-mode="bulk" class="' + (d.mode === 'bulk' ? 'on' : '') + '">Paste many</button></div>';
    if (d.mode === 'one') {
      return '<h2>New card</h2>' + seg + editorHTML('add', d) +
        '<button class="btn block" data-act="saveNew" style="margin-top:14px">Save card</button>' + HELP;
    }
    return '<h2>Paste many cards</h2>' + seg +
      '<div class="hint">One card per line: <code>front :: back</code> (a Tab or <code> | </code> also works). ' +
      'Use <code>\\n</code> for a line break. Colors work too, e.g. <code>{red}mitigate{/red} :: reduce the severity</code>.</div>' +
      '<div class="two"><div><label class="f" for="bulk-deck">Deck</label><input type="text" id="bulk-deck" list="deckList" value="' + h(d.deck) + '" autocapitalize="off"></div>' +
      '<div><label class="f" for="bulk-tags">Tags</label><input type="text" id="bulk-tags" value="' + h(d.tags) + '" autocapitalize="off"></div></div>' +
      '<label class="f" for="bulk-text">Cards</label><textarea id="bulk-text" rows="10" placeholder="headwind :: a force that slows progress\nhawkish :: favoring tighter monetary policy">' + h(d.bulk) + '</textarea>' +
      '<div id="bulk-count" class="small muted" style="margin:6px 0 12px"></div>' +
      '<button class="btn block" data-act="saveBulk">Add cards</button>';
  }

  function searchText(c) {
    let e = S.searchCache.get(c.id);
    if (!e || e.u !== c.updated) {
      e = { u: c.updated, s: (MD.plain(c.front) + ' ' + MD.plain(c.back) + ' ' + (c.tags || []).join(' ') + ' ' + c.deck).toLowerCase() };
      S.searchCache.set(c.id, e);
    }
    return e.s;
  }

  function browseListHTML() {
    const b = S.browse, q = b.q.trim().toLowerCase();
    const terms = q ? q.split(/\s+/) : [];
    const now = Date.now(), end = Data.endOfDay(now);
    const rows = live().filter(c => (!b.deck || c.deck === b.deck) && terms.every(t => searchText(c).indexOf(t) >= 0))
      .sort((a, b2) => b2.created - a.created);
    const shown = rows.slice(0, b.limit);
    let html = '<div class="small muted" style="margin-top:10px">' + rows.length + ' card' + (rows.length === 1 ? '' : 's') + '</div><div class="list">';
    for (const c of shown) {
      const status = Data.isNew(c) ? '<span class="chip">New</span>' :
        Data.isDue(c, end) ? '<span class="chip" style="background:var(--r-good);color:var(--r-good-ink)">Due</span>' :
          '<span>due in ' + FSRS.label(c.fsrs.due - now) + '</span>';
      html += '<button class="item' + (c.bg ? ' bg-' + c.bg : '') + '" data-edit="' + h(c.id) + '">' +
        '<div class="t">' + h(MD.plain(c.front) || '(empty)') + '</div><div class="b">' + h(MD.plain(c.back)) + '</div>' +
        '<div class="s">' + status + '<span>' + h(c.deck) + '</span>' + (c.tags || []).map(t => '<span class="tag">#' + h(t) + '</span>').join('') + '</div></button>';
    }
    html += '</div>';
    if (rows.length > shown.length) html += '<button class="btn ghost block" style="margin-top:12px" data-act="more">Show more</button>';
    return html;
  }
  function viewBrowse() {
    const b = S.browse;
    const opts = '<option value="">All decks</option>' + decks().map(d => '<option value="' + h(d.name) + '"' + (b.deck === d.name ? ' selected' : '') + '>' + h(d.name) + ' (' + d.n + ')</option>').join('');
    return '<h2>Cards</h2><div class="two"><input type="search" id="bq" placeholder="Search cards…" value="' + h(b.q) + '" autocapitalize="off">' +
      '<select id="bdeck" aria-label="Deck">' + opts + '</select></div><div id="browseList">' + browseListHTML() + '</div>';
  }

  function viewMore() {
    const L = live(), now = Date.now(), end = Data.endOfDay(now), sod = Data.startOfDay(now);
    const nNew = L.filter(Data.isNew).length;
    const nDue = L.filter(c => Data.isDue(c, end)).length;
    const mature = L.filter(c => c.fsrs && c.fsrs.s >= 21).length;
    const today = S.reviews.filter(r => r[1] >= sod).length;
    const bins = new Array(14).fill(0);
    let okN = 0, allN = 0;
    for (const r of S.reviews) {
      const d = Math.round((sod - Data.startOfDay(r[1])) / DAY);
      if (d >= 0 && d < 14) bins[13 - d]++;
      if (d >= 0 && d < 30) { allN++; if (r[2] >= 2) okN++; }
    }
    const max = Math.max(1, ...bins);
    const spark = bins.map((n, i) => '<i style="height:' + Math.round(n / max * 100) + '%" title="' + n + ' reviews"></i>').join('');
    const stale = S.cards.length && (!S.lastExport || now - S.lastExport > 7 * DAY);
    const s = S.settings;
    const sel = (key, opts) => '<select data-set="' + key + '">' + opts.map(o => '<option value="' + o[0] + '"' + (String(s[key]) === String(o[0]) ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>';

    return '<h2>Sync & settings</h2>' +
      '<div class="stats"><div class="stat"><b>' + L.length + '</b><span>cards</span></div><div class="stat"><b>' + nDue + '</b><span>due today</span></div><div class="stat"><b>' + nNew + '</b><span>new</span></div>' +
      '<div class="stat"><b>' + mature + '</b><span>mature (21d+)</span></div><div class="stat"><b>' + today + '</b><span>reviews today</span></div><div class="stat"><b>' + (allN >= 10 ? Math.round(okN / allN * 100) + '%' : '–') + '</b><span>recalled (30d)</span></div></div>' +
      '<div class="panel" style="margin-top:8px"><span class="small muted">Reviews, last 14 days</span><div class="spark">' + spark + '</div></div>' +

      '<h3>Your data file</h3><div class="panel">' +
      '<p style="margin:0 0 10px">Last export: <b class="' + (stale ? 'warn' : '') + '">' + ago(S.lastExport) + '</b>' + (stale ? ' — export a backup soon' : '') + '</p>' +
      '<div class="row-btns"><button class="btn" data-act="import">Import file…</button><button class="btn ghost" data-act="export">Export file…</button></div>' +
      '<ol class="steps small muted"><li><b>Import</b> <code>recall.json</code> from iCloud Drive / OneDrive (merges, nothing is lost)</li>' +
      '<li>Review and add cards</li><li><b>Export</b> → Save to Files → replace <code>recall.json</code></li></ol></div>' +

      '<h3>Settings</h3><div class="panel">' +
      '<label class="f">New cards per session</label>' + sel('newPerSession', [5, 10, 20, 30, 50].map(n => [n, n])) +
      '<label class="f">Max reviews per session</label>' + sel('maxReviews', [30, 50, 100, 200, 500].map(n => [n, n])) +
      '<label class="f">Target recall (higher = more reviews)</label>' + sel('retention', [[0.8, '80%'], [0.85, '85%'], [0.9, '90% (default)'], [0.95, '95%']]) +
      '<label class="f">Card text size</label>' + sel('fontScale', [[1, 'Normal'], [1.15, 'Large'], [1.3, 'Extra large']]) +
      '<label class="f">Default deck</label><input type="text" data-set="defaultDeck" value="' + h(s.defaultDeck) + '" autocapitalize="off">' +
      '<label class="f">This device’s name</label><input type="text" data-set="device" value="' + h(s.device) + '" autocapitalize="off"></div>' +

      '<h3>About</h3><div class="panel small muted">Recall ' + VERSION + ' · FSRS-5 scheduling · data lives only on your devices and in the file you export.<br>' +
      'Install: Safari → Share → <b>Add to Home Screen</b>.' +
      '<div style="margin-top:12px"><button class="btn danger small" data-act="wipe">Delete all data on this device</button></div></div>';
  }

  /* ---------------- render ---------------- */
  function render(keepScroll) {
    $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
    const v = $('#view');
    const top = v.scrollTop;
    v.innerHTML = { review: viewReview, add: viewAdd, browse: viewBrowse, more: viewMore }[S.tab]();
    v.scrollTop = keepScroll ? top : 0;
    if (S.tab === 'add') {
      if (S.add.mode === 'one') updatePreview('add'); else updateBulkCount();
    }
  }
  function setTab(tab) {
    if (tab === 'review' && S.tab !== 'review') { S.ahead = false; buildQueue(); }
    S.tab = tab;
    render();
  }

  /* ---------------- review actions ---------------- */
  function reveal() { if (!S.revealed && curCard()) { S.revealed = true; render(); } }
  function rate(g) {
    const c = curCard();
    if (!c || !S.revealed) return;
    const now = Date.now();
    const prev = c.fsrs ? Object.assign({}, c.fsrs) : null;
    c.fsrs = FSRS.preview(prev, now, fsOpts())[g].fsrs;
    const key = c.id + '|' + now;
    S.reviews.push([c.id, now, g]);
    S.queue.shift();
    if (g === 1) S.queue.splice(Math.min(3, S.queue.length), 0, c.id);
    S.undo = { id: c.id, prev, key };
    S.revealed = false;
    render();
    Promise.all([DB.put('cards', c), DB.put('reviews', { k: key, c: c.id, t: now, r: g })]).catch(fail);
  }
  function undo() {
    const u = S.undo;
    if (!u) return;
    const c = S.map.get(u.id);
    if (!c) return;
    c.fsrs = u.prev;
    S.reviews = S.reviews.filter(r => r[0] + '|' + r[1] !== u.key);
    S.queue = S.queue.filter(id => id !== u.id);
    S.queue.unshift(u.id);
    S.undo = null;
    S.revealed = false;
    render();
    Promise.all([DB.put('cards', c), DB.del('reviews', u.key)]).catch(fail);
  }

  /* ---------------- editor actions ---------------- */
  function textareaFor(p) {
    if (S.lastTa && S.lastTa.id.indexOf(p + '-') === 0 && document.contains(S.lastTa)) return S.lastTa;
    return $('#' + p + '-back');
  }
  function afterEdit(ta) { ta.dispatchEvent(new Event('input', { bubbles: true })); }
  function wrapSel(ta, pre, post) {
    const a = ta.selectionStart, b = ta.selectionEnd, v = ta.value, sel = v.slice(a, b);
    ta.value = v.slice(0, a) + pre + sel + post + v.slice(b);
    const pos = sel ? a + pre.length + sel.length + post.length : a + pre.length;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    afterEdit(ta);
  }
  function prefixLines(ta, prefix) {
    const v = ta.value;
    const a = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let b = v.indexOf('\n', ta.selectionEnd);
    if (b < 0) b = v.length;
    const block = v.slice(a, b).split('\n').map(l => prefix + l).join('\n');
    ta.value = v.slice(0, a) + block + v.slice(b);
    ta.focus();
    ta.setSelectionRange(a + block.length, a + block.length);
    afterEdit(ta);
  }
  function insertSnippet(ta, text) {
    const a = ta.selectionStart, v = ta.value;
    const lead = a > 0 && v[a - 1] !== '\n' ? '\n' : '';
    ta.value = v.slice(0, a) + lead + text + v.slice(ta.selectionEnd);
    const pos = a + lead.length + text.length;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    afterEdit(ta);
  }

  async function saveNew() {
    const v = readEditor('add');
    if (!v.front || !v.back) return toast('Both the front and the back are needed');
    const dup = live().find(c => Data.normFront(c.front) === Data.normFront(v.front));
    if (dup && !confirm('A card with this front already exists in “' + dup.deck + '”. Add anyway?')) return;
    const card = Data.makeCard(v);
    S.cards.push(card);
    S.map.set(card.id, card);
    S.searchCache.delete(card.id);
    Object.assign(S.add, { deck: card.deck, tags: v.tags, bg: v.bg, front: '', back: '' });
    refreshDeckList();
    render();
    const f = $('#add-front');
    if (f) f.focus();
    toast('Saved ✓');
    DB.put('cards', card).catch(fail);
  }

  function updateBulkCount() {
    const el = $('#bulk-count');
    if (!el) return;
    const r = Data.parseBulk(S.add.bulk);
    el.textContent = S.add.bulk.trim() ? r.cards.length + ' card' + (r.cards.length === 1 ? '' : 's') + ' ready' + (r.skipped ? ' · ' + r.skipped + ' line(s) without a separator will be skipped' : '') : '';
  }
  async function saveBulk() {
    const r = Data.parseBulk(S.add.bulk);
    if (!r.cards.length) return toast('No cards found — check the separator');
    const deck = S.add.deck.trim() || S.settings.defaultDeck;
    const existing = new Set(live().map(c => deck + '\u0001' + Data.normFront(c.front)));
    let dupes = 0;
    const made = [];
    r.cards.forEach((x, i) => {
      const key = deck + '\u0001' + Data.normFront(x.front);
      if (existing.has(key)) { dupes++; return; }
      existing.add(key);
      made.push(Data.makeCard({ front: x.front, back: x.back, deck, tags: S.add.tags, now: Date.now() + i }));
    });
    if (!made.length) return toast('All of these cards already exist');
    made.forEach(c => { S.cards.push(c); S.map.set(c.id, c); });
    S.add.bulk = '';
    refreshDeckList();
    render();
    toast('Added ' + made.length + ' card' + (made.length === 1 ? '' : 's') + (dupes ? ' · ' + dupes + ' duplicate(s) skipped' : ''), 3200);
    DB.putMany('cards', made).catch(fail);
  }

  /* ---------------- modal editor ---------------- */
  function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }
  function openEditor(id) {
    const c = S.map.get(id);
    if (!c) return;
    const m = $('#modal');
    m.dataset.id = id;
    m.innerHTML = '<div class="sheet"><div class="head"><h2>Edit card</h2><button class="btn ghost small" data-act="closeModal">Cancel</button></div>' +
      editorHTML('ed', { deck: c.deck, tags: (c.tags || []).join(' '), front: c.front, back: c.back, bg: c.bg || '' }) +
      '<div class="row-btns" style="margin-top:14px"><button class="btn" data-act="saveEdit">Save</button></div>' +
      '<div class="row-btns" style="margin-top:10px">' + (c.fsrs ? '<button class="btn ghost small" data-act="resetCard">Reset schedule</button>' : '') +
      '<button class="btn danger small" data-act="deleteCard">Delete</button></div></div>';
    m.hidden = false;
    updatePreview('ed');
  }
  function saveEdit() {
    const c = S.map.get($('#modal').dataset.id);
    if (!c) return closeModal();
    const v = readEditor('ed');
    if (!v.front || !v.back) return toast('Both the front and the back are needed');
    Object.assign(c, { front: v.front, back: v.back, deck: v.deck, bg: v.bg, tags: Data.parseTags(v.tags), updated: Date.now() });
    S.searchCache.delete(c.id);
    closeModal();
    refreshDeckList();
    render(true);
    toast('Saved ✓');
    DB.put('cards', c).catch(fail);
  }
  function deleteCard() {
    const c = S.map.get($('#modal').dataset.id);
    if (!c || !confirm('Delete this card?')) return;
    c.deleted = true;
    c.updated = Date.now();
    S.queue = S.queue.filter(id => id !== c.id);
    closeModal();
    refreshDeckList();
    render(true);
    toast('Deleted');
    DB.put('cards', c).catch(fail);
  }
  function resetCard() {
    const c = S.map.get($('#modal').dataset.id);
    if (!c || !confirm('Forget this card’s review history and treat it as new?')) return;
    c.fsrs = null;
    c.updated = Date.now();
    closeModal();
    render(true);
    toast('Schedule reset');
    DB.put('cards', c).catch(fail);
  }

  /* ---------------- import / export ---------------- */
  async function exportFile() {
    const text = Data.serialize({ cards: S.cards, reviews: S.reviews }, { device: S.settings.device });
    const file = new File([text], 'recall.json', { type: 'application/json' });
    const done = () => { S.lastExport = Date.now(); DB.setMeta('lastExport', S.lastExport).catch(fail); if (S.tab === 'more') render(true); };
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Recall data' });
        return done();
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = 'recall.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    done();
  }

  async function importText(text) {
    const inc = Data.parse(text);
    const res = Data.merge({ cards: S.cards, reviews: S.reviews }, inc);
    S.cards = res.cards;
    S.reviews = res.reviews;
    reindex();
    await DB.putMany('cards', S.cards);
    await DB.putMany('reviews', S.reviews.map(r => ({ k: r[0] + '|' + r[1], c: r[0], t: r[1], r: r[2] })));
    buildQueue();
    render(true);
    const st = res.stats;
    toast('Merged: ' + st.added + ' new, ' + st.updated + ' edited, ' + st.scheduled + ' reviewed elsewhere, ' + st.newReviews + ' history entries', 5000);
  }

  async function wipe() {
    if (!confirm('Delete ALL cards and history on this device? (Your exported file is not affected.)')) return;
    if (!confirm('Really delete everything on this device?')) return;
    await Promise.all([DB.clear('cards'), DB.clear('reviews')]);
    S.cards = []; S.reviews = [];
    reindex(); buildQueue(); render();
    toast('All data deleted');
  }

  /* ---------------- events ---------------- */
  document.addEventListener('pointerdown', e => {
    if (e.target.closest('.tool, .bgdot')) e.preventDefault(); // keep the textarea focused / selection intact
  });
  document.addEventListener('focusin', e => {
    if (e.target.tagName === 'TEXTAREA') S.lastTa = e.target;
  });

  document.addEventListener('click', e => {
    const t = e.target;
    if (t.closest('a')) return;
    let el;
    if ((el = t.closest('[data-tab]'))) return setTab(el.dataset.tab);
    if ((el = t.closest('[data-rate]'))) return rate(+el.dataset.rate);
    if ((el = t.closest('[data-wrap]'))) {
      const p = el.closest('[data-editor]').dataset.editor, parts = el.dataset.wrap.split('|');
      return wrapSel(textareaFor(p), parts[0], parts[1]);
    }
    if ((el = t.closest('[data-lines]'))) return prefixLines(textareaFor(el.closest('[data-editor]').dataset.editor), el.dataset.lines);
    if ((el = t.closest('[data-snip]'))) {
      return insertSnippet(textareaFor(el.closest('[data-editor]').dataset.editor), '| Term | Meaning |\n|---|---|\n|  |  |\n');
    }
    if ((el = t.closest('[data-bg]'))) {
      const box = el.parentElement;
      box.dataset.value = el.dataset.bg;
      $$('.bgdot', box).forEach(b => b.classList.toggle('on', b === el));
      const p = box.id.replace('-bgs', '');
      if (p === 'add') S.add.bg = el.dataset.bg;
      return updatePreview(p);
    }
    if ((el = t.closest('[data-mode]'))) { S.add.mode = el.dataset.mode; return render(); }
    if ((el = t.closest('[data-edit]'))) return openEditor(el.dataset.edit);
    if (t.id === 'modal') return closeModal();
    if ((el = t.closest('[data-act]'))) {
      switch (el.dataset.act) {
        case 'reveal': return reveal();
        case 'undo': return undo();
        case 'edit': { const c = curCard(); return c && openEditor(c.id); }
        case 'ahead': S.ahead = true; buildQueue(); return render();
        case 'saveNew': return saveNew();
        case 'saveBulk': return saveBulk();
        case 'saveEdit': return saveEdit();
        case 'deleteCard': return deleteCard();
        case 'resetCard': return resetCard();
        case 'closeModal': return closeModal();
        case 'more': S.browse.limit += 60; return render(true);
        case 'export': return exportFile();
        case 'import': return $('#filePick').click();
        case 'wipe': return wipe().catch(fail);
      }
    }
  });

  let searchTimer = 0;
  document.addEventListener('input', e => {
    const t = e.target, id = t.id || '';
    if (id === 'bq') {
      S.browse.q = t.value; S.browse.limit = 60;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { $('#browseList').innerHTML = browseListHTML(); }, 150);
      return;
    }
    const m = id.match(/^(add|ed)-(front|back|deck|tags)$/);
    if (m) {
      if (m[1] === 'add') S.add[m[2]] = t.value;
      return updatePreview(m[1]);
    }
    if (id === 'bulk-text') { S.add.bulk = t.value; return updateBulkCount(); }
    if (id === 'bulk-deck') S.add.deck = t.value;
    if (id === 'bulk-tags') S.add.tags = t.value;
  });

  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'deckSel') { S.deck = t.value; S.ahead = false; buildQueue(); return render(); }
    if (t.id === 'bdeck') { S.browse.deck = t.value; S.browse.limit = 60; $('#browseList').innerHTML = browseListHTML(); return; }
    if (t.dataset && t.dataset.set) {
      const k = t.dataset.set;
      const numeric = ['newPerSession', 'maxReviews', 'retention', 'fontScale'].includes(k);
      S.settings[k] = numeric ? parseFloat(t.value) : (t.value.trim() || DEFAULTS[k]);
      applySettings();
      saveSettings();
      if (k !== 'fontScale') toast('Saved ✓', 1200);
    }
  });

  $('#filePick').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await importText(await f.text()); } catch (err) { toast(err.message || 'Could not read that file', 4500); }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#modal').hidden) return closeModal();
    if (S.tab !== 'review' || !$('#modal').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); S.revealed ? rate(3) : reveal(); }
    else if (S.revealed && '1234'.indexOf(e.key) >= 0 && e.key) rate(+e.key);
    else if (e.key === 'z') undo();
    else if (e.key === 'e') { const c = curCard(); if (c) openEditor(c.id); }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.tab === 'review' && !S.revealed && $('#modal').hidden) { buildQueue(); render(); }
  });

  /* ---------------- boot ---------------- */
  async function boot() {
    try {
      await DB.open();
      S.cards = await DB.all('cards');
      S.reviews = (await DB.all('reviews')).map(r => [r.c, r.t, r.r]).sort((a, b) => a[1] - b[1]);
      Object.assign(S.settings, (await DB.getMeta('settings')) || {});
      S.lastExport = (await DB.getMeta('lastExport')) || 0;
    } catch (e) {
      $('#view').innerHTML = '<div class="empty"><div class="big">⚠️</div><h2>Storage unavailable</h2><p class="muted">This browser blocked local storage (private mode?). Open Recall in a normal tab or add it to the Home Screen.</p></div>';
      return;
    }
    S.add.deck = S.settings.defaultDeck;
    applySettings();
    reindex();
    buildQueue();
    render();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  boot();
})();
