# Recall — the spaced-repetition flashcards

A small web app (PWA) for iPhone / iPad / Mac plus a Python helper. Scheduling uses **FSRS-5**.
All data is one file, `recall.json`, that users can keep in iCloud Drive or OneDrive.

## 1. Put the app online
Upload the whole folder (everything except `tests/`, `tools/`, `sample/` is needed). It must be served over **https**.

On iPhone / iPad: open the URL in Safari → Share → **Add to Home Screen**. It then works offline.

## 2. Daily use
| Where | What |
|---|---|
| iPhone / iPad | **Review** tab daily/weekly; **Add** tab for new cards (one card, or paste many) |
| Mac | Same app in Safari/Chrome (bigger screen for typing), or `cardtool.py` for bulk work |

Rating buttons show the next interval. Keyboard on Mac: `Space` = show answer, `1–4` = rate, `z` = undo, `e` = edit.

### Card formatting (Markdown + colors)
```
{red}mitigate{/red}  {orange}..{/orange}  {green}..{/green}  {blue}..{/blue}  {purple}..{/purple}
==highlight==   **bold**   *italic*   `code`   - list item   # heading   > quote
| Term | Meaning |
|---|---|
| {red}hawkish{/red} | tight policy |
```
In the editor, select text and tap a colored dot to wrap it. Tables render without borders, with soft row shading.
Each card can also get a background color (yellow / green / blue / pink / purple).

## 3. Syncing between devices (option A: one file)
1. **Sync** tab → **Export file…** → *Save to Files* → iCloud Drive/Recall → replace `recall.json`.
2. On another device: **Sync** tab → **Import file…** → pick `recall.json`.
   Import is a **merge**: new cards are added, the newer edit of a card wins, the most recent review
   of a card wins, and review history from both sides is combined. Importing the same file twice changes nothing.
3. Rule of thumb: *Import before you start, Export when you finish.* The Sync tab reminds you if your last export is over 7 days old.

Merging files from several devices on the Mac:
`python3 tools/cardtool.py merge recall.json recall_ipad.json recall_iphone.json -o recall.json`
(the old file is kept as `recall.json.bak`).

Deleted cards stay in the file marked `deleted` so a deletion also propagates when you merge.

## 4. Importing Anki decks (on the Mac)
```
python3 tools/cardtool.py inspect "Core 2000.apkg"                    # see decks, note types, fields
python3 tools/cardtool.py import  "Core 2000.apkg" recall.json        # cards start as NEW
python3 tools/cardtool.py import  "My deck.apkg"   recall.json --keep-schedule   # keep your review progress
python3 tools/cardtool.py import  vocab.csv recall.json --deck English --tags vocab
```
Options: `--front 1 --back 2,3` choose fields · `--deck X` force a deck · `--only-deck text` · `--dry-run` to preview.
- Bold/italic/lists/tables/links and **font colors are converted** (any color snaps to red/orange/green/blue/purple; black/white/gray are dropped).
- Cloze notes become a front with `[...]` and a back with the answer in green.
- "Reversed" cards are ignored (one card per note). Images and audio are dropped (text only in v1).
- Re-importing the same deck is safe: cards are matched by Anki's note id.
- **Newer Anki exports (`.apkg` with zstd)**: in Anki use *File → Export*, tick **Support older Anki versions**, or `pip install zstandard`.
- Also works with Anki's *Notes in Plain Text (.txt)* export and with plain CSV/TSV.

Other commands: `stats recall.json`, `export-csv recall.json cards.csv`.

## 5. Tests
```
node --test tests/test_core.js          # scheduler, markdown, merge
python3 -m unittest discover -s tests   # importer
```

## Files
`index.html style.css app.js` UI · `fsrs.js md.js data.js db.js` engine · `sw.js manifest.webmanifest icons/` offline/install ·
`tools/cardtool.py` Anki/CSV import, merge, stats · `sample/sample_cards.json` demo data (Import it to try the app).
