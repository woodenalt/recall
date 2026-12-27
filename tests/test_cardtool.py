"""Run: python3 -m unittest discover -s tests -v   (from the project folder)"""
import json
import os
import sqlite3
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'tools'))
import cardtool as ct  # noqa: E402


def build_apkg(path, modern_stub=False):
    """Create a minimal legacy-format (collection.anki2) Anki package."""
    d = tempfile.mkdtemp()
    db = os.path.join(d, 'collection.anki2')
    con = sqlite3.connect(db)
    con.executescript('''
      create table col (id integer, crt integer, mod integer, scm integer, ver integer, dty integer, usn integer,
                        ls integer, conf text, models text, decks text, dconf text, tags text);
      create table notes (id integer primary key, guid text, mid integer, mod integer, usn integer, tags text,
                          flds text, sfld text, csum integer, flags integer, data text);
      create table cards (id integer primary key, nid integer, did integer, ord integer, mod integer, usn integer,
                          type integer, queue integer, due integer, ivl integer, factor integer, reps integer,
                          lapses integer, left integer, odue integer, odid integer, flags integer, data text);
    ''')
    models = {
        '1001': {'name': 'Basic (and reversed card)', 'type': 0, 'tmpls': [{'qfmt': '{{Front}}'}, {'qfmt': '{{Back}}'}],
                 'flds': [{'name': 'Front', 'ord': 0}, {'name': 'Back', 'ord': 1}, {'name': 'Example', 'ord': 2}]},
        '1002': {'name': 'Cloze', 'type': 1, 'tmpls': [{'qfmt': '{{cloze:Text}}'}],
                 'flds': [{'name': 'Text', 'ord': 0}, {'name': 'Extra', 'ord': 1}]},
    }
    decks = {'1': {'name': 'Default'}, '5': {'name': 'English\x1fVocab'}}
    crt = 1700000000
    con.execute('insert into col values (1,?,0,0,11,0,0,0,"{}",?,?,"{}","")', (crt, json.dumps(models), json.dumps(decks)))
    notes = [
        (1700000000111, 1001, 1700000500, ' vocab hard ',
         '<div><b>mitigate</b></div>\x1f<font color="#ff0000">reduce</font> the <i>severity</i><br>of&nbsp;something'
         '\x1f<ul><li>mitigate risk</li><li>mitigate loss</li></ul>[sound:a.mp3]'),
        (1700000000222, 1002, 1700000600, '',
         'The bank {{c1::mitigated}} the {{c2::risk::noun}}.\x1f<span style="color: rgb(0, 0, 255)">Extra info</span>'),
        (1700000000333, 1001, 1700000700, 'tbl',
         '<table><tr><th>Term</th><th>Meaning</th></tr><tr><td>hawkish</td><td>tight | policy</td></tr></table>\x1f<img src="x.jpg">\x1ftable back'),
        (1700000000444, 1001, 1700000800, '', '\x1fno front\x1f'),
    ]
    for i, (nid, mid, mod, tags, flds) in enumerate(notes):
        con.execute('insert into notes values (?,?,?,?,0,?,?,?,0,0,"")', (nid, 'g%d' % i, mid, mod, tags, flds, flds.split('\x1f')[0]))
    # note 1: reversed card pair, review card with interval 20 and due 30 days after crt; others new
    cards = [
        (1, 1700000000111, 5, 0, 2, 30, 20, 2500, 7, 1),
        (2, 1700000000111, 5, 1, 2, 30, 20, 2500, 7, 1),
        (3, 1700000000222, 5, 0, 0, 1, 0, 2500, 0, 0),
        (4, 1700000000333, 1, 0, 0, 2, 0, 2500, 0, 0),
        (5, 1700000000444, 1, 0, 0, 3, 0, 2500, 0, 0),
    ]
    for cid, nid, did, o, typ, due, ivl, fac, reps, lapses in cards:
        con.execute('insert into cards values (?,?,?,?,0,0,?,?,?,?,?,?,?,0,0,0,0,"")', (cid, nid, did, o, typ, typ, due, ivl, fac, reps, lapses))
    con.commit()
    con.close()
    with zipfile.ZipFile(path, 'w') as z:
        if modern_stub:
            z.writestr('collection.anki21b', b'\x28\xb5\x2f\xfd-not-really-zstd')
            z.writestr('collection.anki2', b'Please update to the latest Anki version')
        else:
            z.write(db, 'collection.anki2')
        z.writestr('media', '{}')
    return path


class HtmlTests(unittest.TestCase):
    def md(self, s):
        return ct.html_to_md(s)[0]

    def test_basic_inline(self):
        self.assertEqual(self.md('<b>bold</b> and <i>it</i> and <u>u</u>'), '**bold** and *it* and u')
        self.assertEqual(self.md('plain text, no tags'), 'plain text, no tags')
        self.assertEqual(self.md('a<br>b<br/>c'), 'a\nb\nc')
        self.assertEqual(self.md('A&nbsp;B &amp; C'), 'A B & C')

    def test_colors_are_snapped(self):
        self.assertEqual(self.md('<font color="#ff0000">x</font>'), '{red}x{/red}')
        self.assertEqual(self.md('<span style="color:rgb(0, 0, 255)">x</span>'), '{blue}x{/blue}')
        self.assertEqual(self.md('<font color="green">x</font>'), '{green}x{/green}')
        self.assertEqual(self.md('<font color="#000000">x</font>'), 'x')          # black/white/gray dropped
        self.assertEqual(self.md('<span style="background-color:red">x</span>'), 'x')

    def test_bold_wrapping_keeps_spaces_outside(self):
        self.assertEqual(self.md('a<b> bold </b>b'), 'a **bold** b')

    def test_lists_and_blocks(self):
        self.assertEqual(self.md('<ul><li>a</li><li>b</li></ul>'), '- a\n- b')
        self.assertEqual(self.md('<ol><li>a</li><li>b</li></ol>'), '1. a\n2. b')
        self.assertEqual(self.md('<div>one</div><div>two</div>'), 'one\ntwo')
        self.assertEqual(self.md('<p>one</p><p>two</p>'), 'one\n\ntwo')

    def test_table(self):
        self.assertEqual(self.md('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>x|y</td></tr></table>'),
                         '| A | B |\n|---|---|\n| 1 | x\\|y |')

    def test_links_sound_images(self):
        self.assertEqual(self.md('<a href="https://x.com/a">site</a> <a href="javascript:1">bad</a>'), '[site](https://x.com/a) bad')
        self.assertEqual(self.md('hi [sound:abc.mp3]'), 'hi')
        text, imgs = ct.html_to_md('a <img src="x.png"> b')
        self.assertEqual((text, imgs), ('a  b', 1))

    def test_cloze(self):
        t = 'The {{c1::bank}} {{c2::mitigated::verb}} risk'
        self.assertEqual(ct.cloze_front(t), 'The {blue}[...]{/blue} {blue}[...]{/blue} risk')
        self.assertEqual(ct.cloze_back(t), 'The {green}bank{/green} {green}mitigated{/green} risk')


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.apkg = build_apkg(os.path.join(self.dir, 'test.apkg'))
        self.out = os.path.join(self.dir, 'recall.json')

    def run_cli(self, *args):
        return ct.main(list(args))

    def test_import_apkg(self):
        self.assertEqual(self.run_cli('import', self.apkg, self.out), 0)
        d = ct.load(self.out)
        by = {c['front']: c for c in d['cards']}
        self.assertEqual(len(d['cards']), 3)                      # empty-front note skipped
        m = by['**mitigate**']
        self.assertEqual(m['deck'], 'English::Vocab')
        self.assertEqual(m['tags'], ['vocab', 'hard'])
        self.assertEqual(m['back'], '{red}reduce{/red} the *severity*\nof something\n\n- mitigate risk\n- mitigate loss')
        self.assertIsNone(m['fsrs'])                              # not kept by default
        self.assertEqual(m['id'], 'anki' + ct.b36(1700000000111))
        cloze = [c for c in d['cards'] if '[...]' in c['front']][0]
        self.assertEqual(cloze['front'], 'The bank {blue}[...]{/blue} the {blue}[...]{/blue}.')
        self.assertIn('{green}mitigated{/green}', cloze['back'])
        self.assertIn('{blue}Extra info{/blue}', cloze['back'])
        tbl = [c for c in d['cards'] if c['front'].startswith('| Term')][0]
        self.assertIn('| hawkish | tight \\| policy |', tbl['front'])
        self.assertEqual(tbl['back'], 'table back')

    def test_keep_schedule(self):
        self.run_cli('import', self.apkg, self.out, '--keep-schedule')
        d = ct.load(self.out)
        m = [c for c in d['cards'] if c['id'] == 'anki' + ct.b36(1700000000111)][0]
        f = m['fsrs']
        self.assertAlmostEqual(f['s'], 20)
        self.assertEqual(f['due'], (1700000000 + 30 * 86400) * 1000)
        self.assertEqual(f['reps'], 7)
        self.assertEqual(f['lapses'], 1)
        self.assertEqual(f['last'], f['due'] - 20 * 86400000)
        self.assertTrue(1 <= f['d'] <= 10)

    def test_field_mapping_and_options(self):
        self.run_cli('import', self.apkg, self.out, '--front', '1', '--back', '3', '--deck', 'Mine', '--tags', 'x y', '--only-deck', 'English')
        d = ct.load(self.out)
        self.assertTrue(all(c['deck'] == 'Mine' for c in d['cards']))
        self.assertEqual(len(d['cards']), 2)                       # only the English::Vocab deck's notes
        m = [c for c in d['cards'] if c['front'] == '**mitigate**'][0]
        self.assertEqual(m['back'], '- mitigate risk\n- mitigate loss')
        self.assertEqual(m['tags'], ['vocab', 'hard', 'x', 'y'])

    def test_reimport_is_idempotent_and_keeps_edits(self):
        self.run_cli('import', self.apkg, self.out)
        d = ct.load(self.out)
        for c in d['cards']:
            c['back'] = c['back'] + ' EDITED'
            c['updated'] = ct.now_ms() + 1000
        ct.save(self.out, d)
        self.run_cli('import', self.apkg, self.out)
        d2 = ct.load(self.out)
        self.assertEqual(len(d2['cards']), 3)
        self.assertTrue(all(c['back'].endswith('EDITED') for c in d2['cards']))
        self.assertTrue(os.path.exists(self.out + '.bak'))

    def test_dry_run_writes_nothing(self):
        self.run_cli('import', self.apkg, self.out, '--dry-run')
        self.assertFalse(os.path.exists(self.out))

    def test_new_format_gives_helpful_error(self):
        bad = build_apkg(os.path.join(self.dir, 'new.apkg'), modern_stub=True)
        import io
        import contextlib
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rc = self.run_cli('import', bad, self.out)
        self.assertEqual(rc, 1)
        self.assertIn('Support older Anki versions', err.getvalue())

    def test_not_a_package(self):
        p = os.path.join(self.dir, 'x.apkg')
        open(p, 'w').write('hi')
        self.assertEqual(self.run_cli('import', p, self.out), 1)

    def test_inspect_runs(self):
        import io
        import contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(self.run_cli('inspect', self.apkg), 0)
        out = buf.getvalue()
        self.assertIn('English::Vocab', out)
        self.assertIn('1. Front', out)
        self.assertIn('[cloze]', out)


class TextImportTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.out = os.path.join(self.dir, 'recall.json')

    def write(self, name, text):
        p = os.path.join(self.dir, name)
        with open(p, 'w', encoding='utf-8') as f:
            f.write(text)
        return p

    def test_csv_with_header_and_chinese(self):
        p = self.write('v.csv', 'front,back\n"hawkish","favoring, tight policy"\n缓解,"to mitigate"\n,empty front\n')
        self.assertEqual(ct.main(['import', p, self.out, '--deck', 'English', '--tags', 'vocab']), 0)
        d = ct.load(self.out)
        self.assertEqual([c['front'] for c in d['cards']], ['hawkish', '缓解'])
        self.assertEqual(d['cards'][0]['back'], 'favoring, tight policy')
        self.assertEqual(d['cards'][0]['tags'], ['vocab'])

    def test_anki_text_export_with_headers_and_html(self):
        txt = ('#separator:tab\n#html:true\n#guid column:1\n#tags column:4\n'
               'abc123\t<b>ubiquitous</b>\t<font color="#0000ff">everywhere</font><br>seen widely\tfun adj\n')
        p = self.write('notes.txt', txt)
        ct.main(['import', p, self.out])
        d = ct.load(self.out)
        self.assertEqual(len(d['cards']), 1)
        c = d['cards'][0]
        self.assertEqual(c['front'], '**ubiquitous**')
        self.assertEqual(c['back'], '{blue}everywhere{/blue}\nseen widely')
        self.assertEqual(c['tags'], ['fun', 'adj'])
        again = ct.main(['import', p, self.out])
        self.assertEqual(len(ct.load(self.out)['cards']), 1)

    def test_duplicates_skipped(self):
        p = self.write('a.csv', 'a,1\nA ,2\nb,3\n')
        ct.main(['import', p, self.out])
        self.assertEqual(len(ct.load(self.out)['cards']), 2)


class MergeAndStatsTests(unittest.TestCase):
    def test_merge_files_and_stats_and_csv(self):
        d = tempfile.mkdtemp()
        now = ct.now_ms()
        a = {'cards': [ct.make_card('x', 'y', cid='1', created=1, updated=10),
                       ct.make_card('p', 'q', cid='2', created=1, updated=10)], 'reviews': [['1', 100, 3]]}
        a['cards'][0]['fsrs'] = {'s': 3, 'd': 5, 'last': now - 86400000 * 4, 'due': now - 1000, 'reps': 1, 'lapses': 0}
        b = {'cards': [ct.make_card('x2', 'y', cid='1', created=1, updated=20), ct.make_card('n', 'm', cid='3')],
             'reviews': [['1', 100, 3], ['1', 200, 4]]}
        pa, pb, po = (os.path.join(d, n) for n in ('a.json', 'b.json', 'o.json'))
        ct.save(pa, a)
        ct.save(pb, b)
        self.assertEqual(ct.main(['merge', pa, pb, '-o', po]), 0)
        m = ct.load(po)
        by = {c['id']: c for c in m['cards']}
        self.assertEqual(len(by), 3)
        self.assertEqual(by['1']['front'], 'x2')
        self.assertIsNotNone(by['1']['fsrs'])
        self.assertEqual(len(m['reviews']), 2)
        self.assertEqual(ct.main(['stats', po]), 0)
        csvp = os.path.join(d, 'o.csv')
        self.assertEqual(ct.main(['export-csv', po, csvp]), 0)
        self.assertEqual(open(csvp, encoding='utf-8-sig').read().count('\n'), 4)

    def test_file_format_matches_js(self):
        """The JSON written here must be loadable by data.js (checked separately in the node test)."""
        d = tempfile.mkdtemp()
        p = os.path.join(d, 'x.json')
        ct.save(p, {'cards': [ct.make_card('å', '{red}b{/red}', 'D', 'a b', cid='z')], 'reviews': []})
        j = json.load(open(p, encoding='utf-8'))
        self.assertEqual(j['app'], 'recall')
        self.assertEqual(set(j['cards'][0]), {'id', 'front', 'back', 'tags', 'deck', 'bg', 'src', 'created', 'updated', 'fsrs'})


if __name__ == '__main__':
    unittest.main()
