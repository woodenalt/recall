/* md.js — tiny, safe Markdown renderer for flashcards.
 *
 * Supported: # headings, **bold**, *italic*, ~~strike~~, ==highlight==, `code`, ``` fences,
 * - / 1. lists (nested by indent), > quotes, --- rules, | tables |, [links](https://…),
 * and simple colors:  {red}text{/red}  (also {r}text{/r} or {red}text{/}).
 * Colors: red, orange, green, blue, purple, gray.   Everything else is HTML-escaped.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MD = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const COLORS = { red: 'red', orange: 'orange', green: 'green', blue: 'blue', purple: 'purple',
    gray: 'gray', grey: 'gray', r: 'red', o: 'orange', g: 'green', b: 'blue', p: 'purple' };
  const COLOR_RE = '(red|orange|green|blue|purple|gray|grey|r|o|g|b|p)';
  const OPEN = '\\{' + COLOR_RE + '\\}';

  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function fmt(s, stash) {
    const hold = html => { stash.push(html); return '\u0000' + (stash.length - 1) + '\u0000'; };
    s = s.replace(/`([^`\n]+)`/g, (m, c) => hold('<code>' + c + '</code>'));
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      (m, t, u) => hold('<a href="' + u + '" target="_blank" rel="noopener">' + fmt(t, stash) + '</a>'));
    let prev;
    const colorRe = new RegExp(OPEN + '([\\s\\S]*?)\\{\\/(?:\\1)?\\}', 'g');
    do {
      prev = s;
      s = s.replace(colorRe, (m, c, t) => '<span class="c-' + COLORS[c] + '">' + t + '</span>');
    } while (s !== prev);
    s = s.replace(/==([^\s=](?:[^=]*?[^\s=])?)==/g, '<mark>$1</mark>');
    s = s.replace(/\*\*(?=\S)((?:(?!\*\*)[\s\S])+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*(?=[^\s*])([^*\n]+?)\*/g, '<em>$1</em>');
    s = s.replace(/~~(?=\S)([^~\n]+?)~~/g, '<del>$1</del>');
    return s;
  }

  function inline(src) {
    const stash = [];
    let s = fmt(esc(src), stash);
    let guard = 0;
    while (s.indexOf('\u0000') >= 0 && guard++ < 5) {
      s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => stash[+i]);
    }
    return s;
  }

  const reFence = /^\s*```/;
  const reHeading = /^(#{1,4})\s+(.*)$/;
  const reHr = /^\s*([-*_])(\s*\1){2,}\s*$/;
  const reQuote = /^\s*>\s?/;
  const reList = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const reTableSep = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

  function cells(line) {
    let l = line.trim();
    if (l[0] === '|') l = l.slice(1);
    if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1);
    return l.replace(/\\\|/g, '\u0001').split('|').map(c => c.replace(/\u0001/g, '|').trim());
  }

  function isTableStart(lines, i) {
    return i + 1 < lines.length && lines[i].indexOf('|') >= 0 &&
      lines[i + 1].indexOf('-') >= 0 && reTableSep.test(lines[i + 1]) &&
      (lines[i + 1].indexOf('|') >= 0 || lines[i].trim()[0] === '|');
  }

  function isBlockStart(lines, i) {
    const l = lines[i];
    return reFence.test(l) || reHeading.test(l) || reHr.test(l) || reQuote.test(l) ||
      reList.test(l) || isTableStart(lines, i);
  }

  function buildList(items) {
    let html = '';
    const stack = [];
    for (const it of items) {
      while (stack.length && it.indent < stack[stack.length - 1].indent) {
        html += '</li></' + stack.pop().tag + '>';
      }
      if (!stack.length || it.indent > stack[stack.length - 1].indent) {
        html += '<' + it.tag + '>';
        stack.push({ indent: it.indent, tag: it.tag });
        html += '<li>' + inline(it.text);
      } else {
        html += '</li><li>' + inline(it.text);
      }
    }
    while (stack.length) html += '</li></' + stack.pop().tag + '>';
    return html;
  }

  function render(md) {
    if (md == null || md === '') return '';
    const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*$/.test(line)) { i++; continue; }

      if (reFence.test(line)) {
        const buf = [];
        i++;
        while (i < lines.length && !reFence.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }
      let m = line.match(reHeading);
      if (m) { out.push('<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'); i++; continue; }
      if (reHr.test(line)) { out.push('<hr>'); i++; continue; }

      if (reQuote.test(line)) {
        const buf = [];
        while (i < lines.length && reQuote.test(lines[i])) buf.push(lines[i++].replace(reQuote, ''));
        out.push('<blockquote>' + buf.map(inline).join('<br>') + '</blockquote>');
        continue;
      }
      if (isTableStart(lines, i)) {
        const head = cells(lines[i]);
        const aligns = cells(lines[i + 1]).map(c => (c[0] === ':' && c.endsWith(':')) ? 'center' : c.endsWith(':') ? 'right' : '');
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].indexOf('|') >= 0 && !/^\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        const td = (tag, c, k) => '<' + tag + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : '') + '>' + inline(c || '') + '</' + tag + '>';
        let html = '<table><thead><tr>' + head.map((c, k) => td('th', c, k)).join('') + '</tr></thead><tbody>';
        for (const r of rows) {
          html += '<tr>' + head.map((_, k) => td('td', r[k], k)).join('') + '</tr>';
        }
        out.push(html + '</tbody></table>');
        continue;
      }
      if (reList.test(line)) {
        const items = [];
        while (i < lines.length && (m = lines[i].match(reList))) {
          items.push({ indent: m[1].replace(/\t/g, '    ').length, tag: /\d/.test(m[2]) ? 'ol' : 'ul', text: m[3] });
          i++;
        }
        out.push(buildList(items));
        continue;
      }
      const buf = [];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && (buf.length === 0 || !isBlockStart(lines, i))) buf.push(lines[i++]);
      out.push('<p>' + buf.map(inline).join('<br>') + '</p>');
    }
    return out.join('');
  }

  /** Strip markup for list previews / search. */
  function plain(md) {
    return String(md || '')
      .replace(/```/g, '')
      .replace(/^\s*\|?[\s:|-]*-{2,}[\s:|-]*\|?\s*$/gm, '')
      .replace(/\{(?:red|orange|green|blue|purple|gray|grey|r|o|g|b|p)\}|\{\/(?:red|orange|green|blue|purple|gray|grey|r|o|g|b|p)?\}/g, '')
      .replace(/\*\*|==|~~/g, '')
      .replace(/^#{1,4}\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '• ')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return { render, inline, plain, esc, COLORS: ['red', 'orange', 'green', 'blue', 'purple', 'gray'] };
});
