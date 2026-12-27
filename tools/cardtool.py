#!/usr/bin/env python3
"""cardtool.py — companion tool for Recall (Python 3.8+, standard library only).

  import     Import an Anki deck (.apkg / .colpkg), an Anki "Notes in Plain Text" export, or a CSV/TSV
             file into a Recall data file (created if missing; merged if it exists).
  inspect    Show what is inside an Anki deck / CSV so you can choose which fields become front/back.
  merge      Merge several recall.json files (e.g. from iPhone, iPad and Mac) into one.
  stats      Print a summary of a recall.json file.
  export-csv Write the cards to a CSV file (front, back, deck, tags).

Examples
  python3 cardtool.py inspect "Core 2000.apkg"
  python3 cardtool.py import "Core 2000.apkg" recall.json --keep-schedule
  python3 cardtool.py import vocab.csv recall.json --deck English --tags vocab
  python3 cardtool.py merge recall.json recall_ipad.json -o recall.json
"""
import argparse
import colorsys
import csv
import hashlib
import io
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import zipfile
from datetime import datetime, timedelta
from html.parser import HTMLParser

DAY_MS = 86400000
BGS = ['', 'yellow', 'green', 'blue', 'pink', 'purple']


class ToolError(Exception):
    pass


# --------------------------------------------------------------------------- data model

def now_ms():
    return int(time.time() * 1000)


def b36(n):
    digits = '0123456789abcdefghijklmnopqrstuvwxyz'
    out = ''
    while n:
        n, r = divmod(n, 36)
        out = digits[r] + out
    return out or '0'


def new_id():
    import random
    return b36(now_ms()) + ''.join(random.choice('0123456789abcdefghijklmnopqrstuvwxyz') for _ in range(6))


def parse_tags(value):
    if isinstance(value, (list, tuple)):
        value = ' '.join(value)
    seen, out = set(), []
    for t in re.split(r'[\s,;，；]+', value or ''):
        t = t.lstrip('#').strip()
        if t and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


def norm_front(s):
    return re.sub(r'\s+', ' ', (s or '').lower()).strip()


def make_card(front, back, deck='Default', tags=(), bg='', src='', cid=None, created=None, updated=None, fsrs=None):
    t = now_ms()
    return {
        'id': cid or new_id(), 'front': (front or '').strip(), 'back': (back or '').strip(),
        'tags': parse_tags(tags), 'deck': (deck or 'Default').strip() or 'Default',
        'bg': bg if bg in BGS else '', 'src': src or '',
        'created': created or t, 'updated': updated or created or t, 'fsrs': fsrs,
    }


def load(path):
    try:
        with open(path, encoding='utf-8') as f:
            j = json.load(f)
    except json.JSONDecodeError:
        raise ToolError('%s is not valid JSON.' % path)
    if isinstance(j, list):
        j = {'cards': j}
    if not isinstance(j, dict) or not isinstance(j.get('cards'), list):
        raise ToolError('%s does not contain a "cards" list.' % path)
    cards = []
    for c in j['cards']:
        if not isinstance(c, dict) or not c.get('id') or not isinstance(c.get('front'), str):
            continue
        card = make_card(c['front'], c.get('back', ''), c.get('deck'), c.get('tags', []), c.get('bg', ''),
                         c.get('src', ''), c['id'], c.get('created'), c.get('updated'),
                         c['fsrs'] if isinstance(c.get('fsrs'), dict) and isinstance(c['fsrs'].get('s'), (int, float)) else None)
        card['back'] = (c.get('back') or '').strip()
        if c.get('deleted'):
            card['deleted'] = True
        cards.append(card)
    reviews = [r for r in j.get('reviews', []) if isinstance(r, list) and len(r) >= 3]
    return {'cards': cards, 'reviews': reviews}


def dumps(data, device='cardtool'):
    cards = sorted(data['cards'], key=lambda c: c.get('created') or 0)
    j = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':'))
    head = {'app': 'recall', 'version': 1, 'exported': datetime.utcnow().strftime('%Y-%m-%dT%H:%M:%S.000Z'), 'device': device}
    return ('{' + ','.join(j(k) + ':' + j(v) for k, v in head.items()) + ',\n"cards":[\n' +
            ',\n'.join(j(c) for c in cards) + '\n],\n"reviews":[\n' +
            ',\n'.join(j(r) for r in data['reviews']) + '\n]}\n')


def save(path, data, backup=True):
    folder = os.path.dirname(os.path.abspath(path))
    os.makedirs(folder, exist_ok=True)
    if backup and os.path.exists(path):
        shutil.copy2(path, path + '.bak')
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(dumps(data))
    os.replace(tmp, path)


def merge(local, incoming):
    """Same rules as the app: newer content wins, more recent review wins, reviews are unioned."""
    cards = {c['id']: c for c in local['cards']}
    added = updated = scheduled = 0
    for inc in incoming['cards']:
        cur = cards.get(inc['id'])
        if cur is None:
            cards[inc['id']] = inc
            added += 1
            continue
        nxt = cur
        if (inc.get('updated') or 0) > (cur.get('updated') or 0):
            nxt = dict(cur)
            for k in ('front', 'back', 'tags', 'deck', 'bg', 'src', 'updated'):
                nxt[k] = inc.get(k, nxt.get(k))
            if inc.get('deleted'):
                nxt['deleted'] = True
            else:
                nxt.pop('deleted', None)
            updated += 1
        lf = (cur.get('fsrs') or {}).get('last', 0)
        nf = (inc.get('fsrs') or {}).get('last', 0)
        if nf > lf:
            nxt = dict(nxt)
            nxt['fsrs'] = inc['fsrs']
            scheduled += 1
        if (inc.get('created') or float('inf')) < (nxt.get('created') or float('inf')):
            nxt = dict(nxt)
            nxt['created'] = inc['created']
        cards[inc['id']] = nxt
    reviews = {(r[0], r[1]): r for r in local['reviews']}
    new_reviews = 0
    for r in incoming['reviews']:
        if (r[0], r[1]) not in reviews:
            reviews[(r[0], r[1])] = r
            new_reviews += 1
    return ({'cards': list(cards.values()), 'reviews': sorted(reviews.values(), key=lambda r: r[1])},
            {'added': added, 'updated': updated, 'scheduled': scheduled, 'new_reviews': new_reviews})


# --------------------------------------------------------------------------- HTML -> Recall markdown

NAMED_COLORS = {
    'red': (220, 38, 38), 'crimson': (220, 20, 60), 'orange': (234, 88, 12), 'darkorange': (255, 140, 0),
    'yellow': (234, 179, 8), 'gold': (255, 215, 0), 'green': (22, 163, 74), 'lime': (0, 200, 0), 'darkgreen': (0, 100, 0),
    'blue': (37, 99, 235), 'navy': (0, 0, 128), 'royalblue': (65, 105, 225), 'cyan': (0, 200, 200), 'teal': (0, 128, 128),
    'purple': (147, 51, 234), 'violet': (148, 0, 211), 'magenta': (255, 0, 255), 'pink': (236, 72, 153),
    'brown': (165, 80, 20), 'maroon': (128, 0, 0), 'black': (0, 0, 0), 'white': (255, 255, 255),
    'gray': (128, 128, 128), 'grey': (128, 128, 128),
}


def parse_rgb(value):
    v = value.strip().lower()
    m = re.match(r'#([0-9a-f]{3}|[0-9a-f]{6})$', v)
    if m:
        s = m.group(1)
        if len(s) == 3:
            s = ''.join(c * 2 for c in s)
        return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))
    m = re.match(r'rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)', v)
    if m:
        return tuple(min(255, int(x)) for x in m.groups())
    return NAMED_COLORS.get(v)


def nearest_color(value):
    """Map any CSS color to red/orange/green/blue/purple, or None for black/white/gray."""
    rgb = parse_rgb(value or '')
    if not rgb:
        return None
    h, s, v = colorsys.rgb_to_hsv(*(x / 255 for x in rgb))
    if s < 0.25 or v < 0.25:
        return None
    deg = h * 360
    if deg < 15 or deg >= 340:
        return 'red'
    if deg < 70:
        return 'orange'      # yellow is unreadable as text, so it becomes orange
    if deg < 170:
        return 'green'
    if deg < 255:
        return 'blue'
    return 'purple'


class H2M(HTMLParser):
    VOID = {'br', 'img', 'hr', 'input', 'meta', 'link', 'wbr'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.nl = 2
        self.stack = []      # (tag, opener, closer, start_index, buffer)
        self.lists = []
        self.skip = 0
        self.images = 0
        self.table = None

    # -- output buffer helpers
    def _buf(self):
        if self.table and self.table['cell'] is not None:
            return self.table['cell']
        return self.out

    def _recount(self):
        tail = ''.join(self.out[-4:])
        self.nl = min(2, len(tail) - len(tail.rstrip('\n'))) if tail.strip('\n') or tail == '' else 2
        if not self.out:
            self.nl = 2

    def _w(self, s):
        if not s:
            return
        buf = self._buf()
        buf.append(s)
        if buf is self.out:
            self._recount()

    def _newline(self, n=1):
        if self.table and self.table['cell'] is not None:
            return
        while self.nl < n and self.out:
            self.out.append('\n')
            self._recount()

    # -- parser callbacks
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ('style', 'script'):
            self.skip += 1
            return
        if self.skip:
            return
        if tag == 'br':
            self._w(' ' if self.table and self.table['cell'] is not None else '\n')
            return
        if tag == 'hr':
            self._newline(1)
            self._w('---')
            self._newline(1)
            return
        if tag == 'img':
            self.images += 1
            return
        if tag in self.VOID:
            return
        opener = closer = ''
        if tag in ('b', 'strong'):
            opener = closer = '**'
        elif tag in ('i', 'em'):
            opener = closer = '*'
        elif tag in ('s', 'strike', 'del'):
            opener = closer = '~~'
        elif tag == 'mark':
            opener = closer = '=='
        elif tag in ('font', 'span'):
            style = a.get('style', '')
            m = re.search(r'(?<![-\w])color\s*:\s*([^;]+)', style)
            name = nearest_color(a.get('color') or (m.group(1) if m else ''))
            if name:
                opener, closer = '{%s}' % name, '{/%s}' % name
            if tag == 'span' and re.search(r'font-weight\s*:\s*(bold|[6-9]00)', style) and not name:
                opener = closer = '**'
        elif tag == 'a' and (a.get('href') or '').startswith(('http://', 'https://')):
            opener, closer = '[', '](%s)' % a['href']
        elif tag in ('p', 'div'):
            self._newline(2 if tag == 'p' else 1)
        elif tag in ('ul', 'ol'):
            self._newline(1)
            self.lists.append([tag, 0])
        elif tag == 'li':
            self._newline(1)
            if not self.lists:
                self.lists.append(['ul', 0])
            self.lists[-1][1] += 1
            kind, n = self.lists[-1]
            self._w('  ' * (len(self.lists) - 1) + ('- ' if kind == 'ul' else '%d. ' % n))
        elif tag in ('h1', 'h2', 'h3', 'h4', 'h5', 'h6'):
            self._newline(1)
            self._w('## ')
        elif tag == 'table':
            self._newline(2)
            self.table = {'rows': [], 'row': None, 'cell': None}
        elif tag == 'tr' and self.table is not None:
            self.table['row'] = []
        elif tag in ('td', 'th') and self.table is not None:
            if self.table['row'] is None:
                self.table['row'] = []
            self.table['cell'] = []
        self.stack.append((tag, opener, closer, len(self._buf()), self._buf()))

    def _pop(self):
        tag, opener, closer, start, buf = self.stack.pop()
        if tag in ('p', 'div'):
            self._newline(2 if tag == 'p' else 1)
        elif tag == 'li':
            pass
        elif tag in ('ul', 'ol'):
            if self.lists:
                self.lists.pop()
            self._newline(1)
        elif tag in ('h1', 'h2', 'h3', 'h4', 'h5', 'h6'):
            self._newline(1)
        elif tag in ('td', 'th') and self.table is not None:
            text = re.sub(r'\s*\n\s*', ' ', ''.join(self.table['cell'])).strip().replace('|', '\\|')
            self.table['row'].append(text)
            self.table['cell'] = None
        elif tag == 'tr' and self.table is not None:
            if self.table['row']:
                self.table['rows'].append(self.table['row'])
            self.table['row'] = None
        elif tag == 'table' and self.table is not None:
            self._emit_table()
        if opener:
            seg = ''.join(buf[start:])
            del buf[start:]
            core = seg.strip()
            if core:
                lead = seg[:len(seg) - len(seg.lstrip())]
                trail = seg[len(seg.rstrip()):]
                lines = [(opener + l + closer if l.strip() else l) for l in core.split('\n')]
                buf.append(lead + '\n'.join(lines) + trail)
            else:
                buf.append(seg)
            if buf is self.out:
                self._recount()

    def _emit_table(self):
        rows = self.table['rows']
        self.table = None
        if not rows:
            return
        width = max(len(r) for r in rows)
        rows = [r + [''] * (width - len(r)) for r in rows]
        lines = ['| ' + ' | '.join(rows[0]) + ' |', '|' + '---|' * width]
        lines += ['| ' + ' | '.join(r) + ' |' for r in rows[1:]]
        self._newline(2)
        self._w('\n'.join(lines))
        self._newline(2)

    def handle_endtag(self, tag):
        if tag in ('style', 'script'):
            self.skip = max(0, self.skip - 1)
            return
        if self.skip or tag in self.VOID:
            return
        if not any(s[0] == tag for s in self.stack):
            return
        while self.stack:
            top = self.stack[-1][0]
            self._pop()
            if top == tag:
                break

    def handle_data(self, data):
        if self.skip:
            return
        data = data.replace('\xa0', ' ')
        if not data.strip() and ('\n' in data):
            return          # layout whitespace between tags
        data = re.sub(r'[ \t]*\n[ \t]*', ' ', data)
        if self.nl >= 1 and not (self.table and self.table['cell'] is not None):
            data = data.lstrip()
        self._w(data)

    def result(self):
        while self.stack:
            self._pop()
        text = ''.join(self.out).replace('\xa0', ' ')
        text = '\n'.join(l.rstrip() for l in text.split('\n'))
        return re.sub(r'\n{3,}', '\n\n', text).strip()


def html_to_md(src):
    """Convert Anki field HTML into Recall markdown. Returns (text, images_dropped)."""
    if src is None:
        return '', 0
    src = re.sub(r'\[sound:[^\]]*\]', '', src)
    if not re.search(r'<[a-zA-Z/!]|&[a-z#0-9]+;', src):
        return src.replace('\xa0', ' ').strip(), 0
    p = H2M()
    p.feed(src)
    p.close()
    return p.result(), p.images


CLOZE_RE = re.compile(r'\{\{c\d+::(.*?)(?:::(.*?))?\}\}', re.S)


def cloze_front(text):
    return CLOZE_RE.sub('{blue}[...]{/blue}', text)


def cloze_back(text):
    return CLOZE_RE.sub(lambda m: '{green}%s{/green}' % m.group(1), text)


# --------------------------------------------------------------------------- Anki collection reading

NEW_FORMAT_HELP = (
    'This deck was exported in the newer Anki format (collection.anki21b), which needs zstd to read.\n'
    '  Easiest fix: in Anki choose File > Export, tick "Support older Anki versions", and export again.\n'
    '  Or install a decoder:  pip install zstandard   (or use Python 3.14+, or install the zstd command).')


def zstd_decompress(data):
    try:
        import zstandard
        return zstandard.ZstdDecompressor().decompressobj().decompress(data)
    except ImportError:
        pass
    try:
        from compression import zstd           # Python 3.14+
        return zstd.decompress(data)
    except ImportError:
        pass
    exe = shutil.which('zstd')
    if exe:
        r = subprocess.run([exe, '-d', '-c'], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if r.returncode == 0:
            return r.stdout
    raise ToolError(NEW_FORMAT_HELP)


def extract_collection(path, workdir):
    """Write the sqlite collection from an .apkg/.colpkg into workdir and return its path."""
    if not zipfile.is_zipfile(path):
        raise ToolError('%s is not an Anki package (.apkg / .colpkg).' % path)
    out = os.path.join(workdir, 'collection.sqlite')
    with zipfile.ZipFile(path) as z:
        names = set(z.namelist())
        data = None
        if 'collection.anki21b' in names:
            try:
                data = zstd_decompress(z.read('collection.anki21b'))
            except ToolError:
                # The fallback inside the package is only a stub saying "please update Anki"
                if 'collection.anki2' in names:
                    legacy = z.read('collection.anki2')
                    if b'update to the latest Anki' not in legacy and b'Please update' not in legacy:
                        data = legacy
                if data is None:
                    raise
        if data is None:
            for name in ('collection.anki21', 'collection.anki2'):
                if name in names:
                    data = z.read(name)
                    break
        if data is None:
            raise ToolError('No Anki collection found inside %s.' % path)
    with open(out, 'wb') as f:
        f.write(data)
    return out


def read_schema(con):
    """Return (crt_seconds, notetypes{mid:{name, fields[], cloze}}, decks{did:name})."""
    cur = con.cursor()
    row = cur.execute('select crt, models, decks from col').fetchone()
    crt, models_json, decks_json = row[0], row[1], row[2]
    notetypes, decks = {}, {}
    if models_json and models_json.strip().startswith('{'):
        for mid, m in json.loads(models_json).items():
            fields = [f['name'] for f in sorted(m['flds'], key=lambda f: f['ord'])]
            cloze = m.get('type') == 1 or any('{{cloze:' in t.get('qfmt', '') for t in m.get('tmpls', []))
            notetypes[int(mid)] = {'name': m['name'], 'fields': fields, 'cloze': cloze}
        for did, d in json.loads(decks_json or '{}').items():
            decks[int(did)] = d['name']
    else:   # newer schema: separate tables
        for ntid, name in cur.execute('select id, name from notetypes'):
            notetypes[ntid] = {'name': name, 'fields': [], 'cloze': False}
        for ntid, name in cur.execute('select ntid, name from fields order by ntid, ord'):
            notetypes[ntid]['fields'].append(name)
        for ntid, cfg in cur.execute('select ntid, config from templates'):
            if cfg and b'{{cloze:' in bytes(cfg):
                notetypes[ntid]['cloze'] = True
        for did, name in cur.execute('select id, name from decks'):
            decks[did] = name
    decks = {k: v.replace('\x1f', '::') for k, v in decks.items()}
    return crt, notetypes, decks


def ints(spec):
    return [int(x) - 1 for x in re.split(r'[,\s]+', spec.strip()) if x] if spec else None


def anki_to_fsrs(card_row, crt):
    """Rough conversion of an Anki review card to an FSRS state (the app keeps refining it)."""
    ctype, due, ivl, factor, reps, lapses = card_row
    if ctype != 2 or ivl <= 0:
        return None
    due_ms = int((crt + due * 86400) * 1000) if due < 100000 else int(due * 1000)
    s = float(max(ivl, 1))
    d = max(1.0, min(10.0, 10 - (max(factor, 1300) - 1300) / (2500 - 1300) * 5))
    return {'s': round(s, 3), 'd': round(d, 3), 'last': due_ms - int(ivl * DAY_MS), 'due': due_ms,
            'reps': max(int(reps), 1), 'lapses': int(lapses)}


def read_anki(path, opts):
    workdir = tempfile.mkdtemp(prefix='cardtool_')
    try:
        con = sqlite3.connect(extract_collection(path, workdir))
        try:
            crt, notetypes, decks = read_schema(con)
            cards_by_note = {}
            for row in con.execute('select id, nid, did, ord, type, due, ivl, factor, reps, lapses from cards order by nid, ord, id'):
                cards_by_note.setdefault(row[1], row)
            front_idx, back_idx = ints(opts.get('front')), ints(opts.get('back'))
            result, stats = [], {'notes': 0, 'skipped_empty': 0, 'images': 0, 'reverse_ignored': 0, 'filtered': 0}
            for nid, mid, mod, tags, flds in con.execute('select id, mid, mod, tags, flds from notes order by id'):
                stats['notes'] += 1
                nt = notetypes.get(mid, {'name': '?', 'fields': [], 'cloze': False})
                fields = flds.split('\x1f')
                crow = cards_by_note.get(nid)
                deck = decks.get(crow[2], 'Default') if crow else 'Default'
                if opts.get('only_deck') and opts['only_deck'].lower() not in deck.lower():
                    stats['filtered'] += 1
                    continue
                conv = []
                for f in fields:
                    text, imgs = html_to_md(f)
                    stats['images'] += imgs
                    conv.append(text)
                if nt['cloze']:
                    full = conv[0] if conv else ''
                    extra = '\n\n'.join(x for x in conv[1:] if x)
                    front = cloze_front(full)
                    back = cloze_back(full) + ('\n\n' + extra if extra else '')
                else:
                    fi = front_idx[0] if front_idx and front_idx[0] < len(conv) else 0
                    bi = [i for i in (back_idx or range(len(conv))) if i != fi and i < len(conv)]
                    front = conv[fi] if conv else ''
                    back = '\n\n'.join(conv[i] for i in bi if conv[i])
                if not front.strip() or not back.strip():
                    stats['skipped_empty'] += 1
                    continue
                n_cards = sum(1 for r in con.execute('select 1 from cards where nid=?', (nid,)))
                if n_cards > 1 and not nt['cloze']:
                    stats['reverse_ignored'] += n_cards - 1
                fsrs = anki_to_fsrs(crow[4:] if False else (crow[4], crow[5], crow[6], crow[7], crow[8], crow[9]), crt) if (crow and opts.get('keep_schedule')) else None
                created = nid if 946684800000 < nid <= now_ms() else now_ms()
                updated = mod * 1000 if mod and 946684800000 < mod * 1000 <= now_ms() else created
                result.append(make_card(front, back, opts.get('deck') or deck, list(parse_tags(tags)) + list(parse_tags(opts.get('tags'))),
                                        src='anki:' + os.path.basename(path), cid='anki' + b36(nid), created=created, updated=updated, fsrs=fsrs))
            return result, stats
        finally:
            con.close()
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def inspect_anki(path):
    workdir = tempfile.mkdtemp(prefix='cardtool_')
    try:
        con = sqlite3.connect(extract_collection(path, workdir))
        try:
            crt, notetypes, decks = read_schema(con)
            print('Decks:')
            counts = {}
            for did, n in con.execute('select did, count(distinct nid) from cards group by did'):
                counts[did] = n
            for did, n in sorted(counts.items(), key=lambda kv: decks.get(kv[0], '')):
                print('  %-50s %5d notes' % (decks.get(did, str(did)), n))
            print('\nNote types (fields are numbered for --front / --back):')
            by_type = {}
            for nid, mid, flds in con.execute('select id, mid, flds from notes'):
                by_type.setdefault(mid, []).append(flds)
            for mid, rows in by_type.items():
                nt = notetypes.get(mid, {'name': '?', 'fields': [], 'cloze': False})
                print('\n  "%s"%s — %d notes' % (nt['name'], '  [cloze]' if nt['cloze'] else '', len(rows)))
                for i, name in enumerate(nt['fields'], 1):
                    sample = html_to_md(rows[0].split('\x1f')[i - 1])[0].replace('\n', ' ⏎ ')
                    print('    %d. %-18s e.g. %s' % (i, name, sample[:70]))
        finally:
            con.close()
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


# --------------------------------------------------------------------------- text / CSV import

def read_text_table(path, opts):
    with open(path, encoding='utf-8-sig', newline='') as f:
        raw = f.read()
    lines = raw.split('\n')
    header = {}
    body_start = 0
    for i, line in enumerate(lines):
        if line.startswith('#') and ':' in line:
            k, _, v = line[1:].partition(':')
            header[k.strip().lower()] = v.strip()
            body_start = i + 1
        else:
            break
    body = '\n'.join(lines[body_start:])
    seps = {'tab': '\t', 'comma': ',', 'semicolon': ';', 'pipe': '|', 'space': ' '}
    if header.get('separator') in seps:
        delim = seps[header['separator']]
    else:
        try:
            delim = csv.Sniffer().sniff(body[:4000], delimiters='\t,;|').delimiter
        except csv.Error:
            delim = '\t' if '\t' in body else ','
    rows = [r for r in csv.reader(io.StringIO(body), delimiter=delim, quotechar='"') if any(c.strip() for c in r)]
    is_html = header.get('html', 'false').lower() == 'true' or bool(re.search(r'<(br|div|b|i|span|font)\b', body))
    skip_cols = {}
    for key in ('tags', 'deck', 'notetype', 'guid'):
        if header.get(key + ' column', '').isdigit():
            skip_cols[key] = int(header[key + ' column']) - 1
    if rows and opts.get('header') is None and not header:
        first = [c.strip().lower() for c in rows[0]]
        if first and first[0] in ('front', 'question', 'word', 'term', 'english', 'vocabulary', 'expression'):
            rows = rows[1:]
    elif rows and opts.get('header'):
        rows = rows[1:]
    front_idx, back_idx = ints(opts.get('front')), ints(opts.get('back'))
    out, skipped, images = [], 0, 0
    special = set(skip_cols.values())
    for r in rows:
        cols = [i for i in range(len(r)) if i not in special]
        data = [r[i] for i in cols]
        conv = []
        for c in data:
            text, imgs = html_to_md(c) if is_html else (c.strip(), 0)
            images += imgs
            conv.append(text)
        if not conv:
            skipped += 1
            continue
        fi = front_idx[0] if front_idx and front_idx[0] < len(conv) else 0
        bi = [i for i in (back_idx or range(len(conv))) if i != fi and i < len(conv)]
        front = conv[fi]
        back = '\n\n'.join(conv[i] for i in bi if conv[i])
        if not front or not back:
            skipped += 1
            continue
        deck = opts.get('deck') or (r[skip_cols['deck']].strip() if 'deck' in skip_cols and len(r) > skip_cols['deck'] else '') or 'Default'
        tags = list(parse_tags(opts.get('tags')))
        if 'tags' in skip_cols and len(r) > skip_cols['tags']:
            tags += parse_tags(r[skip_cols['tags']])
        if 'guid' in skip_cols and len(r) > skip_cols['guid'] and r[skip_cols['guid']].strip():
            cid = 'g' + hashlib.sha1(r[skip_cols['guid']].strip().encode()).hexdigest()[:14]
        else:
            cid = 'c' + hashlib.sha1((deck + '\x01' + norm_front(front)).encode()).hexdigest()[:14]
        out.append(make_card(front, back, deck, tags, src='file:' + os.path.basename(path), cid=cid))
    return out, {'rows': len(rows), 'skipped_empty': skipped, 'images': images}


# --------------------------------------------------------------------------- commands

def cmd_import(a):
    src = a.source
    opts = {'front': a.front, 'back': a.back, 'deck': a.deck, 'tags': a.tags, 'keep_schedule': a.keep_schedule,
            'only_deck': a.only_deck, 'header': True if a.header else None}
    ext = os.path.splitext(src)[1].lower()
    if ext in ('.apkg', '.colpkg'):
        cards, stats = read_anki(src, opts)
    elif ext == '.json':
        d = load(src)
        cards, stats = d['cards'], {}
    else:
        cards, stats = read_text_table(src, opts)
    target = load(a.target) if os.path.exists(a.target) else {'cards': [], 'reviews': []}
    reviews = load(src)['reviews'] if ext == '.json' else []

    skipped_dupes = 0
    if not a.allow_duplicates:
        existing = {}
        for c in target['cards']:
            if not c.get('deleted'):
                existing[(c['deck'], norm_front(c['front']))] = c['id']
        kept = []
        for c in cards:
            key = (c['deck'], norm_front(c['front']))
            if key in existing and existing[key] != c['id']:
                skipped_dupes += 1
                continue
            existing[key] = c['id']
            kept.append(c)
        cards = kept

    merged, ms = merge(target, {'cards': cards, 'reviews': reviews})
    print('Read %d card(s) from %s' % (len(cards) + skipped_dupes, os.path.basename(src)))
    for k, label in (('notes', 'notes in deck'), ('skipped_empty', 'skipped (empty front/back)'), ('filtered', 'filtered out by --only-deck'),
                     ('reverse_ignored', 'reverse cards ignored'), ('images', 'images dropped (text only in this version)')):
        if stats.get(k):
            print('  %-42s %d' % (label, stats[k]))
    print('  new cards added:                          %d' % ms['added'])
    print('  existing cards updated (newer content):   %d' % ms['updated'])
    if skipped_dupes:
        print('  duplicates of existing cards skipped:     %d' % skipped_dupes)
    if a.dry_run:
        print('Dry run — nothing written.')
        return
    save(a.target, merged)
    live = sum(1 for c in merged['cards'] if not c.get('deleted'))
    print('Saved %s (%d cards in total).%s' % (a.target, live, ' Previous version kept as .bak' if os.path.exists(a.target + '.bak') else ''))


def cmd_inspect(a):
    ext = os.path.splitext(a.source)[1].lower()
    if ext in ('.apkg', '.colpkg'):
        inspect_anki(a.source)
        return
    cards, stats = read_text_table(a.source, {'front': a.front, 'back': a.back})
    print('%d rows readable (%d skipped). First cards:' % (len(cards), stats['skipped_empty']))
    for c in cards[:5]:
        print('  FRONT:', c['front'].replace('\n', ' ⏎ ')[:70])
        print('  BACK: ', c['back'].replace('\n', ' ⏎ ')[:70])
        print()


def cmd_merge(a):
    if len(a.files) < 2:
        raise ToolError('Give at least two files to merge.')
    out = load(a.files[0])
    total = {'added': 0, 'updated': 0, 'scheduled': 0, 'new_reviews': 0}
    for f in a.files[1:]:
        out, st = merge(out, load(f))
        for k in total:
            total[k] += st[k]
        print('%-30s +%d new cards, %d edited, %d reviewed elsewhere, +%d history' % (os.path.basename(f), st['added'], st['updated'], st['scheduled'], st['new_reviews']))
    save(a.output, out, backup=True)
    print('Saved %s (%d cards, %d reviews).' % (a.output, sum(1 for c in out['cards'] if not c.get('deleted')), len(out['reviews'])))


def cmd_stats(a):
    d = load(a.file)
    live = [c for c in d['cards'] if not c.get('deleted')]
    end = datetime.now().replace(hour=23, minute=59, second=59, microsecond=0)
    end_ms = int(end.timestamp() * 1000)
    new = [c for c in live if not c.get('fsrs')]
    due = [c for c in live if c.get('fsrs') and c['fsrs']['due'] <= end_ms]
    print('%s: %d cards (%d deleted), %d reviews logged' % (a.file, len(live), len(d['cards']) - len(live), len(d['reviews'])))
    print('  new: %d   due today/overdue: %d   learned: %d' % (len(new), len(due), len(live) - len(new)))
    by = {}
    for c in live:
        by[c['deck']] = by.get(c['deck'], 0) + 1
    print('Decks:')
    for k, v in sorted(by.items()):
        print('  %-40s %d' % (k, v))
    print('Due in the next 7 days:')
    for i in range(1, 8):
        lo, hi = end_ms + (i - 1) * DAY_MS, end_ms + i * DAY_MS
        n = sum(1 for c in live if c.get('fsrs') and lo < c['fsrs']['due'] <= hi)
        print('  %s  %s %d' % ((end + timedelta(days=i)).strftime('%a %d %b'), '#' * min(n, 40), n))
    week = now_ms() - 7 * DAY_MS
    print('Reviews in the last 7 days: %d' % sum(1 for r in d['reviews'] if r[1] >= week))


def cmd_export_csv(a):
    d = load(a.file)
    with open(a.output, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['front', 'back', 'deck', 'tags'])
        n = 0
        for c in sorted(d['cards'], key=lambda c: c['created']):
            if c.get('deleted') or (a.deck and c['deck'] != a.deck):
                continue
            w.writerow([c['front'], c['back'], c['deck'], ' '.join(c['tags'])])
            n += 1
    print('Wrote %d cards to %s' % (n, a.output))


def main(argv=None):
    p = argparse.ArgumentParser(description='Companion tool for Recall.', formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    sub = p.add_subparsers(dest='cmd', required=True)

    s = sub.add_parser('import', help='import an Anki deck / text / CSV into a Recall file')
    s.add_argument('source')
    s.add_argument('target', help='recall.json to create or merge into')
    s.add_argument('--deck', help='put every card in this deck (default: the Anki deck names)')
    s.add_argument('--tags', help='extra tags for every card')
    s.add_argument('--front', help='1-based field number used as the front (default 1)')
    s.add_argument('--back', help='1-based field numbers for the back, e.g. "2,3" (default: all other fields)')
    s.add_argument('--keep-schedule', action='store_true', help='convert Anki review progress instead of starting cards as new')
    s.add_argument('--only-deck', help='import only Anki decks whose name contains this text')
    s.add_argument('--header', action='store_true', help='CSV: skip the first row')
    s.add_argument('--allow-duplicates', action='store_true', help='do not skip cards whose front already exists in the same deck')
    s.add_argument('--dry-run', action='store_true')
    s.set_defaults(fn=cmd_import)

    s = sub.add_parser('inspect', help='list decks, note types and fields in a file')
    s.add_argument('source')
    s.add_argument('--front')
    s.add_argument('--back')
    s.set_defaults(fn=cmd_inspect)

    s = sub.add_parser('merge', help='merge several recall.json files')
    s.add_argument('files', nargs='+')
    s.add_argument('-o', '--output', required=True)
    s.set_defaults(fn=cmd_merge)

    s = sub.add_parser('stats', help='summary of a recall.json file')
    s.add_argument('file')
    s.set_defaults(fn=cmd_stats)

    s = sub.add_parser('export-csv', help='write cards to CSV')
    s.add_argument('file')
    s.add_argument('output')
    s.add_argument('--deck')
    s.set_defaults(fn=cmd_export_csv)

    args = p.parse_args(argv)
    try:
        args.fn(args)
    except ToolError as e:
        print('Error: %s' % e, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
