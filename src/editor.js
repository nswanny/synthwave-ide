/* Lightweight code editor: textarea + highlighted overlay, gutter, autocomplete, find/replace. */
(function (global) {
  'use strict';
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" };
  const CLOSERS = new Set([')', ']', '}']);
  const OPENERS = { ')': '(', ']': '[', '}': '{' };
  const PAD_T = 6, PAD_L = 16;

  const SNIPPETS = [
    { label: 'ifmain', detail: 'if __name__ == "__main__"', body: 'if __name__ == "__main__":\n    ${main()}' },
    { label: 'def', detail: 'function definition', body: 'def ${name}(args):\n    pass' },
    { label: 'class', detail: 'class definition', body: 'class ${Name}:\n    def __init__(self):\n        pass' },
    { label: 'for', detail: 'for loop', body: 'for ${item} in iterable:\n    pass' },
    { label: 'while', detail: 'while loop', body: 'while ${condition}:\n    pass' },
    { label: 'try', detail: 'try / except', body: 'try:\n    ${pass}\nexcept Exception as e:\n    print(e)' },
    { label: 'with', detail: 'with open(...)', body: 'with open(${"file.txt"}, "r", encoding="utf-8") as f:\n    data = f.read()' },
    { label: 'main', detail: 'main() + entry point', body: 'def main():\n    ${pass}\n\n\nif __name__ == "__main__":\n    main()' }
  ];

  let measureEl = null;
  function measure(fontSize, family) {
    if (!measureEl) {
      measureEl = document.createElement('span');
      measureEl.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;left:-9999px;top:-9999px';
      document.body.appendChild(measureEl);
    }
    measureEl.style.fontFamily = family;
    measureEl.style.fontSize = fontSize + 'px';
    measureEl.textContent = 'M'.repeat(200);
    return measureEl.getBoundingClientRect().width / 200 || fontSize * 0.6;
  }

  class CodeEditor {
    constructor(opts = {}) {
      this.opts = opts;
      this.lang = opts.language || 'plain';
      this.markers = new Map();
      this.version = 0;
      this._wordsVer = -1;
      this._words = new Set();
      this.find = { q: '', matches: [], idx: -1, caseSensitive: false };
      this.readOnly = !!opts.readOnly;

      const el = this.el = document.createElement('div');
      el.className = 'editor';
      el.innerHTML = `
        <div class="ed-gutter"><div class="ed-gutter-inner"></div></div>
        <div class="ed-area">
          <div class="ed-layer">
            <div class="ed-curline"></div>
            <div class="ed-overlays"></div>
            <pre class="ed-hl" aria-hidden="true"></pre>
          </div>
          <textarea class="ed-input" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off"></textarea>
          <div class="ed-ac hidden"></div>
          <div class="ed-find hidden">
            <div class="ef-row">
              <button class="ef-toggle" title="Toggle Replace">›</button>
              <input class="ef-q" placeholder="Find" spellcheck="false">
              <button class="ef-btn ef-case" title="Match Case">Aa</button>
              <span class="ef-count">No results</span>
              <button class="ef-btn" data-a="prev" title="Previous (Shift+Enter)">↑</button>
              <button class="ef-btn" data-a="next" title="Next (Enter)">↓</button>
              <button class="ef-btn" data-a="close" title="Close (Esc)">✕</button>
            </div>
            <div class="ef-row ef-rrow hidden">
              <span class="ef-sp"></span>
              <input class="ef-r" placeholder="Replace" spellcheck="false">
              <button class="ef-btn" data-a="rep" title="Replace">⮂</button>
              <button class="ef-btn" data-a="all" title="Replace All">All</button>
            </div>
          </div>
        </div>`;
      this.gutter = el.querySelector('.ed-gutter-inner');
      this.area = el.querySelector('.ed-area');
      this.layer = el.querySelector('.ed-layer');
      this.hl = el.querySelector('.ed-hl');
      this.ta = el.querySelector('.ed-input');
      this.curline = el.querySelector('.ed-curline');
      this.overlays = el.querySelector('.ed-overlays');
      this.ac = el.querySelector('.ed-ac');
      this.findEl = el.querySelector('.ed-find');
      this.ta.value = opts.value || '';
      if (this.readOnly) this.ta.readOnly = true;

      this.setFontSize(opts.fontSize || 14);
      this._bind();
      this._render();
    }

    // ------------------------------------------------------------ public API
    getValue() { return this.ta.value; }
    setValue(v) { this.ta.value = v; this.version++; this._render(); }
    focus() { this.ta.focus({ preventScroll: true }); }
    getSelectedText() { return this.ta.value.slice(this.ta.selectionStart, this.ta.selectionEnd); }
    insertText(text) { this._replace(this.ta.selectionStart, this.ta.selectionEnd, text); }
    replaceAllText(text) { this._replace(0, this.ta.value.length, text, 0); this.ta.scrollTop = 0; }
    setMarkers(list) {
      this.markers = new Map();
      for (const m of list || []) {
        const ln = Math.max(0, (m.line || 1) - 1);
        const cur = this.markers.get(ln);
        if (!cur || (cur.sev !== 'error' && m.sev === 'error')) this.markers.set(ln, { sev: m.sev, msgs: [...(cur ? cur.msgs : []), m.msg] });
        else cur.msgs.push(m.msg);
      }
      this._render();
    }
    setFontSize(px) {
      this.fontSize = px;
      this.lh = Math.round(px * 1.55);
      this.el.style.setProperty('--ed-fs', px + 'px');
      this.el.style.setProperty('--ed-lh', this.lh + 'px');
      this.cw = measure(px, getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace');
      this._render();
    }
    layout() {
      this.cw = measure(this.fontSize, getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace');
      this._sync();
      this._overlays();
    }
    getCursor() {
      const pos = this.ta.selectionStart;
      const before = this.ta.value.slice(0, pos);
      const line = before.split('\n').length;
      const col = pos - (before.lastIndexOf('\n') + 1) + 1;
      return { line, col, sel: this.ta.selectionEnd - this.ta.selectionStart };
    }
    gotoLine(line, col = 1) {
      const lines = this.ta.value.split('\n');
      line = Math.min(Math.max(1, line), lines.length);
      let pos = 0;
      for (let i = 0; i < line - 1; i++) pos += lines[i].length + 1;
      pos += Math.min(Math.max(0, col - 1), lines[line - 1].length);
      this.focus();
      this.ta.setSelectionRange(pos, pos);
      this._scrollToLine(line - 1, true);
      this._cursorChanged();
    }
    openFind(replace) {
      this.findEl.classList.remove('hidden');
      this.findEl.querySelector('.ef-rrow').classList.toggle('hidden', !replace);
      const q = this.findEl.querySelector('.ef-q');
      const sel = this.getSelectedText();
      if (sel && !sel.includes('\n')) q.value = sel;
      q.focus(); q.select();
      this._runFind();
    }
    closeFind() {
      this.findEl.classList.add('hidden');
      this.find.matches = [];
      this._overlays();
      this.focus();
    }

    // ------------------------------------------------------------ internals
    _replace(start, end, text, selStart, selEnd) {
      const ta = this.ta;
      if (this.readOnly) return;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(start, end);
      let ok;
      if (text === '') ok = start === end ? true : document.execCommand('delete');
      else ok = document.execCommand('insertText', false, text);
      if (!ok) {
        ta.setRangeText(text, start, end, 'end');
        this._onInput();
      }
      if (selStart != null) ta.setSelectionRange(selStart, selEnd != null ? selEnd : selStart);
    }
    _lineStart(pos) { return this.ta.value.lastIndexOf('\n', pos - 1) + 1; }
    _lineEnd(pos) { const i = this.ta.value.indexOf('\n', pos); return i < 0 ? this.ta.value.length : i; }
    _selLines() {
      const v = this.ta.value, s = this.ta.selectionStart, e = this.ta.selectionEnd;
      const ls = this._lineStart(s);
      const le = this._lineEnd(e > s && v[e - 1] === '\n' ? e - 1 : e);
      return { s, e, ls, le, v };
    }

    _bind() {
      const ta = this.ta;
      ta.addEventListener('input', () => this._onInput());
      ta.addEventListener('scroll', () => { this._sync(); this._overlays(); this._acHide(); });
      ta.addEventListener('keydown', (e) => this._onKey(e));
      ['keyup', 'mouseup', 'focus', 'select'].forEach((ev) => ta.addEventListener(ev, () => this._cursorChanged()));
      ta.addEventListener('mousedown', () => { this._acHide(); setTimeout(() => this._cursorChanged(), 0); });
      ta.addEventListener('blur', () => setTimeout(() => { if (!this.ac.matches(':hover')) this._acHide(); }, 150));
      ta.addEventListener('contextmenu', (e) => { if (this.opts.onContextMenu) { e.preventDefault(); this.opts.onContextMenu(e); } });
      this.ac.addEventListener('mousedown', (e) => {
        const item = e.target.closest('.ac-item');
        if (item) { e.preventDefault(); this.acIdx = +item.dataset.i; this._acAccept(); }
      });
      // gutter click selects line
      this.el.querySelector('.ed-gutter').addEventListener('mousedown', (e) => {
        const g = e.target.closest('.gl');
        if (!g) return;
        e.preventDefault();
        const line = +g.dataset.l;
        const lines = this.ta.value.split('\n');
        let pos = 0;
        for (let i = 0; i < line; i++) pos += lines[i].length + 1;
        this.focus();
        this.ta.setSelectionRange(pos, Math.min(this.ta.value.length, pos + lines[line].length + 1));
        this._cursorChanged();
      });
      // find widget
      const f = this.findEl;
      const q = f.querySelector('.ef-q'), r = f.querySelector('.ef-r');
      q.addEventListener('input', () => this._runFind());
      q.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this._findStep(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') { e.preventDefault(); this.closeFind(); }
      });
      r.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this._replaceOne(); }
        if (e.key === 'Escape') { e.preventDefault(); this.closeFind(); }
      });
      f.querySelector('.ef-toggle').addEventListener('click', () => f.querySelector('.ef-rrow').classList.toggle('hidden'));
      f.querySelector('.ef-case').addEventListener('click', (e) => {
        this.find.caseSensitive = !this.find.caseSensitive;
        e.currentTarget.classList.toggle('on', this.find.caseSensitive);
        this._runFind();
      });
      f.addEventListener('click', (e) => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        ({ prev: () => this._findStep(-1), next: () => this._findStep(1), close: () => this.closeFind(), rep: () => this._replaceOne(), all: () => this._replaceAll() })[a.dataset.a]();
      });
      this._ro = new ResizeObserver(() => this._overlays());
      this._ro.observe(this.area);
    }

    _onInput() {
      this.version++;
      if (!this._raf) {
        this._raf = requestAnimationFrame(() => { this._raf = null; this._render(); });
      }
      if (this.opts.onChange) this.opts.onChange();
      if (!this.findEl.classList.contains('hidden')) this._runFind(true);
      this._cursorChanged();
    }

    _render() {
      const v = this.ta.value;
      let lines;
      if (this.lang === 'python' && global.PyLexer) lines = global.PyLexer.highlightLines(v);
      else lines = v.split('\n').map(esc);
      for (const [ln, m] of this.markers) {
        if (lines[ln] == null) continue;
        const html = lines[ln];
        const lead = html.match(/^[ \t]*/)[0];
        const rest = html.slice(lead.length) || '&nbsp;';
        lines[ln] = `${lead}<span class="sq sq-${m.sev}">${rest}</span>`;
      }
      this.hl.innerHTML = lines.join('\n') + '\n ';
      this.lineCount = lines.length;
      this._renderGutter();
      this._sync();
      this._overlays();
    }

    _renderGutter() {
      const cur = this._curLine || 0;
      const n = this.lineCount || 1;
      const key = n + ':' + cur + ':' + this.markers.size + ':' + [...this.markers.keys()].join(',');
      if (key === this._gKey) return;
      this._gKey = key;
      const parts = new Array(n);
      for (let i = 0; i < n; i++) {
        const m = this.markers.get(i);
        const cls = (i === cur ? ' active' : '') + (m ? ' g-' + m.sev : '');
        const title = m ? ` title="${esc(m.msgs.join('\n')).replace(/"/g, '&quot;')}"` : '';
        parts[i] = `<div class="gl${cls}" data-l="${i}"${title}>${i + 1}</div>`;
      }
      this.gutter.innerHTML = parts.join('');
      const digits = String(n).length;
      this.el.style.setProperty('--gutter-w', Math.max(48, 26 + digits * this.cw) + 'px');
    }

    _sync() {
      const st = this.ta.scrollTop, sl = this.ta.scrollLeft;
      this.layer.style.transform = `translate(${-sl}px, ${-st}px)`;
      this.gutter.style.transform = `translateY(${-st}px)`;
    }

    _cursorChanged() {
      const c = this.getCursor();
      this._curLine = c.line - 1;
      this.curline.style.top = (PAD_T + this._curLine * this.lh) + 'px';
      this.curline.style.display = c.sel ? 'none' : '';
      this._renderGutter();
      this._overlays();
      if (this.opts.onCursor) this.opts.onCursor(c);
    }

    _scrollToLine(line, center) {
      const ta = this.ta, h = ta.clientHeight;
      const y = PAD_T + line * this.lh;
      if (center) ta.scrollTop = Math.max(0, y - h / 3);
      else if (y < ta.scrollTop) ta.scrollTop = y - PAD_T;
      else if (y + this.lh > ta.scrollTop + h) ta.scrollTop = y + this.lh - h + PAD_T * 2;
      this._sync();
    }

    _posToLC(pos) {
      const v = this.ta.value;
      let line = 0, last = -1;
      for (let i = v.indexOf('\n'); i >= 0 && i < pos; i = v.indexOf('\n', i + 1)) { line++; last = i; }
      return { line, col: pos - last - 1 };
    }

    _box(pos, len, cls) {
      const { line, col } = this._posToLC(pos);
      const b = document.createElement('div');
      b.className = cls;
      b.style.top = (PAD_T + line * this.lh) + 'px';
      b.style.left = (PAD_L + col * this.cw) + 'px';
      b.style.width = Math.max(2, len * this.cw) + 'px';
      b.style.height = this.lh + 'px';
      return b;
    }

    _overlays() {
      const o = this.overlays;
      o.textContent = '';
      const v = this.ta.value;
      const st = this.ta.scrollTop, h = this.ta.clientHeight || 800;
      const firstLine = Math.floor(st / this.lh) - 2, lastLine = Math.ceil((st + h) / this.lh) + 2;
      // find matches
      if (this.find.matches.length && !this.findEl.classList.contains('hidden')) {
        let shown = 0;
        for (let k = 0; k < this.find.matches.length && shown < 400; k++) {
          const p = this.find.matches[k];
          const ln = this._lineOfCached(p);
          if (ln < firstLine || ln > lastLine) continue;
          o.appendChild(this._box(p, this.find.len, 'ov-find' + (k === this.find.idx ? ' cur' : '')));
          shown++;
        }
      }
      // bracket match
      const s = this.ta.selectionStart;
      if (s === this.ta.selectionEnd && document.activeElement === this.ta) {
        let at = -1;
        if ('()[]{}'.includes(v[s - 1] || '#')) at = s - 1;
        else if ('()[]{}'.includes(v[s] || '#')) at = s;
        if (at >= 0) {
          const m = this._matchBracket(at);
          if (m >= 0) {
            o.appendChild(this._box(at, 1, 'ov-bracket'));
            o.appendChild(this._box(m, 1, 'ov-bracket'));
          }
        }
      }
      // indent guides (visible lines)
      const lines = v.split('\n');
      const lo = Math.max(0, firstLine), hi = Math.min(lines.length - 1, lastLine);
      let prevIndent = 0;
      for (let i = lo; i <= hi; i++) {
        let ind = lines[i].match(/^ */)[0].length;
        if (lines[i].trim() === '') ind = prevIndent;
        prevIndent = ind;
        for (let lvl = 4; lvl <= ind; lvl += 4) {
          const g = document.createElement('div');
          g.className = 'ov-guide';
          g.style.top = (PAD_T + i * this.lh) + 'px';
          g.style.left = (PAD_L + (lvl - 4) * this.cw) + 'px';
          g.style.height = this.lh + 'px';
          o.appendChild(g);
        }
      }
    }

    _lineOfCached(pos) {
      if (this._lnVer !== this.version) {
        this._lnVer = this.version;
        this._nlIdx = [];
        const v = this.ta.value;
        for (let i = v.indexOf('\n'); i >= 0; i = v.indexOf('\n', i + 1)) this._nlIdx.push(i);
      }
      let lo = 0, hi = this._nlIdx.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (this._nlIdx[mid] < pos) lo = mid + 1; else hi = mid; }
      return lo;
    }

    _matchBracket(at) {
      const v = this.ta.value, ch = v[at];
      const open = '([{'.includes(ch);
      const mate = open ? PAIRS[ch] : OPENERS[ch];
      let d = 0;
      const limit = 20000;
      if (open) {
        for (let i = at; i < v.length && i < at + limit; i++) {
          if (v[i] === ch) d++; else if (v[i] === mate) { d--; if (!d) return i; }
        }
      } else {
        for (let i = at; i >= 0 && i > at - limit; i--) {
          if (v[i] === ch) d++; else if (v[i] === mate) { d--; if (!d) return i; }
        }
      }
      return -1;
    }

    // ------------------------------------------------------------ keys
    _onKey(e) {
      const ta = this.ta;
      const ctrl = e.ctrlKey || e.metaKey;
      const acOpen = !this.ac.classList.contains('hidden');

      if (acOpen) {
        if (e.key === 'ArrowDown') { e.preventDefault(); this._acMove(1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); this._acMove(-1); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); this._acAccept(); return; }
        if (e.key === 'Escape') { e.preventDefault(); this._acHide(); return; }
      }
      if (this.readOnly) {
        if (ctrl && e.key.toLowerCase() === 'f') { e.preventDefault(); this.openFind(false); }
        return;
      }
      if (ctrl && e.key === ' ') { e.preventDefault(); this._acUpdate(true); return; }
      if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); e.stopPropagation(); this.openFind(false); return; }
      if (ctrl && e.key.toLowerCase() === 'h') { e.preventDefault(); e.stopPropagation(); this.openFind(true); return; }
      if (ctrl && (e.key === '/' || e.code === 'Slash')) { e.preventDefault(); this._toggleComment(); return; }
      if (ctrl && e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); this._deleteLine(); return; }
      if (ctrl && e.key === ']') { e.preventDefault(); this._indent(false, true); return; }
      if (ctrl && e.key === '[') { e.preventDefault(); this._indent(true, true); return; }
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        if (e.shiftKey) this._duplicate(e.key === 'ArrowDown'); else this._moveLines(e.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (e.key === 'Escape' && !this.findEl.classList.contains('hidden')) { this.closeFind(); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        const { s, e: en, v } = this._selLines();
        if (e.shiftKey || (s !== en && v.slice(s, en).includes('\n'))) this._indent(e.shiftKey, true);
        else {
          const col = s - this._lineStart(s);
          this._replace(s, en, ' '.repeat(4 - (col % 4)));
        }
        return;
      }
      if (e.key === 'Enter' && !ctrl && !e.altKey) { e.preventDefault(); this._enter(); return; }
      if (e.key === 'Backspace' && !ctrl && !e.altKey) { if (this._backspace()) e.preventDefault(); return; }
      if (!ctrl && !e.altKey && e.key.length === 1) {
        if (this._typeChar(e.key)) { e.preventDefault(); }
        if (/[\w.]/.test(e.key)) setTimeout(() => this._acUpdate(false), 0);
        else this._acHide();
      }
    }

    _enter() {
      const v = this.ta.value, s = this.ta.selectionStart, en = this.ta.selectionEnd;
      const ls = this._lineStart(s);
      const before = v.slice(ls, s);
      let indent = before.match(/^[ \t]*/)[0];
      const code = before.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '').trimEnd();
      let extra = '';
      if (this.lang === 'python') {
        if (/:$/.test(code)) extra = '    ';
        else if (/^\s*(return|pass|break|continue|raise)\b/.test(before) && s === this._lineEnd(s) && indent.length >= 4) indent = indent.slice(4);
      }
      const p = v[s - 1], nx = v[en];
      if (p && '([{'.includes(p) && nx === PAIRS[p]) {
        const ins = '\n' + indent + '    ' + '\n' + indent;
        this._replace(s, en, ins, s + 1 + indent.length + 4);
        return;
      }
      if (/[([{]$/.test(code)) extra = '    ';
      const ins = '\n' + indent + extra;
      this._replace(s, en, ins, s + ins.length);
    }

    _backspace() {
      const v = this.ta.value, s = this.ta.selectionStart;
      if (s !== this.ta.selectionEnd || s === 0) return false;
      const ls = this._lineStart(s);
      const before = v.slice(ls, s);
      if (before.length >= 2 && /^ +$/.test(before)) {
        const del = ((before.length - 1) % 4) + 1;
        this._replace(s - del, s, '');
        return true;
      }
      const p = v[s - 1], nx = v[s];
      if (PAIRS[p] && PAIRS[p] === nx) { this._replace(s - 1, s + 1, ''); return true; }
      return false;
    }

    _typeChar(ch) {
      const v = this.ta.value, s = this.ta.selectionStart, en = this.ta.selectionEnd;
      const next = v[en] || '', prev = v[s - 1] || '';
      if (CLOSERS.has(ch) && s === en && next === ch) { this.ta.setSelectionRange(s + 1, s + 1); this._cursorChanged(); return true; }
      if (ch === '"' || ch === "'") {
        if (s !== en) { this._replace(s, en, ch + v.slice(s, en) + ch, s + 1, en + 1); return true; }
        if (next === ch) {
          if (v.slice(s - 2, s) === ch + ch) { this._replace(s, en, ch + ch + ch + ch, s + 1); return true; }
          this.ta.setSelectionRange(s + 1, s + 1); this._cursorChanged(); return true;
        }
        if (v.slice(s - 2, s) === ch + ch) { this._replace(s, en, ch + ch + ch + ch, s + 1); return true; }
        const wordBefore = v.slice(this._lineStart(s), s).match(/\w*$/)[0];
        if (wordBefore && !/^[rbfuRBFU]{1,2}$/.test(wordBefore)) return false;
        if (/\w/.test(next)) return false;
        this._replace(s, en, ch + ch, s + 1);
        return true;
      }
      if ('([{'.includes(ch)) {
        if (s !== en) { this._replace(s, en, ch + v.slice(s, en) + PAIRS[ch], s + 1, en + 1); return true; }
        if (!next || /[\s)\]},:;]/.test(next)) { this._replace(s, en, ch + PAIRS[ch], s + 1); return true; }
      }
      return false;
    }

    _indent(dedent) {
      const { s, e, ls, le, v } = this._selLines();
      const lines = v.slice(ls, le).split('\n');
      let first = 0, total = 0;
      const out = lines.map((l, i) => {
        if (dedent) {
          const m = l.match(/^( {1,4}|\t)/);
          const r = m ? m[0].length : 0;
          if (i === 0) first = -r;
          total -= r;
          return l.slice(r);
        }
        if (!l.trim() && lines.length > 1) return l;
        if (i === 0) first = 4;
        total += 4;
        return '    ' + l;
      });
      this._replace(ls, le, out.join('\n'), Math.max(ls, s + first), Math.max(ls, e + total));
    }

    _toggleComment() {
      const { s, e, ls, le, v } = this._selLines();
      const lines = v.slice(ls, le).split('\n');
      const nonblank = lines.filter((l) => l.trim());
      if (!nonblank.length) return;
      const all = nonblank.every((l) => /^\s*#/.test(l));
      const minInd = Math.min(...nonblank.map((l) => l.match(/^\s*/)[0].length));
      let delta = 0, first = 0;
      const out = lines.map((l, i) => {
        if (!l.trim()) return l;
        if (all) {
          const m = l.match(/^(\s*)# ?/);
          const d = m[0].length - m[1].length;
          delta -= d; if (i === 0) first = -d;
          return m[1] + l.slice(m[0].length);
        }
        delta += 2; if (i === 0) first = 2;
        return l.slice(0, minInd) + '# ' + l.slice(minInd);
      });
      this._replace(ls, le, out.join('\n'), Math.max(ls, s + first), e + delta);
    }

    _moveLines(dir) {
      const { s, e, ls, le, v } = this._selLines();
      const block = v.slice(ls, le);
      if (dir < 0) {
        if (ls === 0) return;
        const pls = this._lineStart(ls - 1);
        const prev = v.slice(pls, ls - 1);
        const shift = prev.length + 1;
        this._replace(pls, le, block + '\n' + prev, s - shift, e - shift);
      } else {
        if (le >= v.length) return;
        const nle = this._lineEnd(le + 1);
        const next = v.slice(le + 1, nle);
        const shift = next.length + 1;
        this._replace(ls, nle, next + '\n' + block, s + shift, e + shift);
      }
    }

    _duplicate(down) {
      const { s, e, ls, le, v } = this._selLines();
      const block = v.slice(ls, le);
      this._replace(le, le, '\n' + block, down ? s + block.length + 1 : s, down ? e + block.length + 1 : e);
    }

    _deleteLine() {
      const { ls, le, v } = this._selLines();
      const end = le < v.length ? le + 1 : le;
      const start = le >= v.length && ls > 0 ? ls - 1 : ls;
      this._replace(start, end, '', start);
    }

    // ------------------------------------------------------------ autocomplete
    _docWords() {
      if (this._wordsVer !== this.version) {
        this._wordsVer = this.version;
        this._words = new Set(this.ta.value.match(/[A-Za-z_][\w]{2,}/g) || []);
      }
      return this._words;
    }

    _acUpdate(force) {
      const v = this.ta.value, s = this.ta.selectionStart;
      if (s !== this.ta.selectionEnd) return this._acHide();
      let k = s;
      while (k > 0 && /\w/.test(v[k - 1])) k--;
      const prefix = v.slice(k, s);
      const lineBefore = v.slice(this._lineStart(s), s);
      if (this.lang !== 'python') return this._acHide();
      if (/^\d/.test(prefix) || /#/.test(lineBefore.replace(/(["']).*?\1/g, ''))) return this._acHide();
      const quotes = (lineBefore.match(/["']/g) || []).length;
      if (quotes % 2 === 1) return this._acHide();
      if (!force && prefix.length < 1) return this._acHide();
      const afterDot = v[k - 1] === '.';
      const lp = prefix.toLowerCase();
      const seen = new Set();
      const items = [];
      const push = (label, kind, detail, body) => {
        if (seen.has(label) || label === prefix) return;
        if (lp && !label.toLowerCase().startsWith(lp)) return;
        seen.add(label);
        items.push({ label, kind, detail, body });
      };
      if (!afterDot) {
        for (const sn of SNIPPETS) push(sn.label, 'snippet', sn.detail, sn.body);
        for (const w of global.PyLexer.KW) push(w, 'keyword', 'keyword');
        for (const w of global.PyLexer.CONST) push(w, 'keyword', 'constant');
        for (const w of global.PyLexer.BUILTINS) push(w, 'builtin', 'built-in');
      }
      for (const w of this._docWords()) push(w, /^[A-Z]/.test(w) ? 'class' : 'variable', 'in file');
      items.sort((a, b) => {
        const ap = a.label.startsWith(prefix) ? 0 : 1, bp = b.label.startsWith(prefix) ? 0 : 1;
        if (ap !== bp) return ap - bp;
        const ak = a.kind === 'snippet' ? 1 : 0, bk = b.kind === 'snippet' ? 1 : 0;
        if (prefix.length >= 2 && ak !== bk) return ak - bk;
        return a.label.length - b.label.length || a.label.localeCompare(b.label);
      });
      this.acItems = items.slice(0, 40);
      this.acStart = k;
      if (!this.acItems.length) return this._acHide();
      this.acIdx = 0;
      this._acRender(prefix);
      const { line, col } = this._posToLC(k);
      const top = PAD_T + (line + 1) * this.lh - this.ta.scrollTop + 2;
      const left = Math.max(4, PAD_L + col * this.cw - this.ta.scrollLeft - 24);
      this.ac.classList.remove('hidden');
      const areaH = this.area.clientHeight;
      const h = Math.min(this.acItems.length, 10) * 26 + 8;
      this.ac.style.left = left + 'px';
      this.ac.style.top = (top + h > areaH && top - h - this.lh > 0 ? top - h - this.lh - 4 : top) + 'px';
    }
    _acRender(prefix) {
      const icon = { keyword: 'K', builtin: 'ƒ', variable: 'v', class: 'C', snippet: '⧉' };
      this.ac.innerHTML = this.acItems.map((it, i) => `
        <div class="ac-item${i === this.acIdx ? ' sel' : ''}" data-i="${i}">
          <span class="ac-ic ac-${it.kind}">${icon[it.kind]}</span>
          <span class="ac-label"><b>${esc(it.label.slice(0, prefix.length))}</b>${esc(it.label.slice(prefix.length))}</span>
          <span class="ac-detail">${esc(it.detail || '')}</span>
        </div>`).join('');
    }
    _acMove(d) {
      this.acIdx = (this.acIdx + d + this.acItems.length) % this.acItems.length;
      this.ac.querySelectorAll('.ac-item').forEach((el, i) => el.classList.toggle('sel', i === this.acIdx));
      const sel = this.ac.querySelector('.sel');
      if (sel) sel.scrollIntoView({ block: 'nearest' });
    }
    _acAccept() {
      const it = this.acItems && this.acItems[this.acIdx];
      this._acHide();
      if (!it) return;
      const s = this.ta.selectionStart;
      if (it.body) {
        const ls = this._lineStart(this.acStart);
        const indent = this.ta.value.slice(ls, this.acStart).match(/^\s*/)[0];
        let body = it.body.replace(/\n/g, '\n' + indent);
        const m = body.match(/\$\{([^}]*)\}/);
        let selS = null, selE = null;
        if (m) {
          selS = this.acStart + m.index;
          selE = selS + m[1].length;
          body = body.replace(/\$\{([^}]*)\}/g, '$1');
        }
        this._replace(this.acStart, s, body, selS != null ? selS : this.acStart + body.length, selE);
      } else {
        this._replace(this.acStart, s, it.label, this.acStart + it.label.length);
      }
    }
    _acHide() { this.ac.classList.add('hidden'); this.acItems = []; }

    // ------------------------------------------------------------ find
    _runFind(keepIdx) {
      const q = this.findEl.querySelector('.ef-q').value;
      this.find.q = q;
      this.find.len = q.length;
      this.find.matches = [];
      if (q) {
        const hay = this.find.caseSensitive ? this.ta.value : this.ta.value.toLowerCase();
        const needle = this.find.caseSensitive ? q : q.toLowerCase();
        for (let i = hay.indexOf(needle); i >= 0 && this.find.matches.length < 10000; i = hay.indexOf(needle, i + needle.length)) this.find.matches.push(i);
      }
      if (!keepIdx) {
        const s = this.ta.selectionStart;
        this.find.idx = this.find.matches.findIndex((p) => p >= s);
        if (this.find.idx < 0 && this.find.matches.length) this.find.idx = 0;
        if (this.find.idx >= 0) this._scrollToLine(this._lineOfCached(this.find.matches[this.find.idx]), true);
      } else if (this.find.idx >= this.find.matches.length) this.find.idx = this.find.matches.length - 1;
      this._findCount();
      this._overlays();
    }
    _findCount() {
      const n = this.find.matches.length;
      this.findEl.querySelector('.ef-count').textContent = n ? `${this.find.idx + 1} of ${n}` : 'No results';
      this.findEl.classList.toggle('nores', !n && !!this.find.q);
    }
    _findStep(d) {
      const n = this.find.matches.length;
      if (!n) return;
      this.find.idx = (this.find.idx + d + n) % n;
      const p = this.find.matches[this.find.idx];
      this.ta.setSelectionRange(p, p + this.find.len);
      this._scrollToLine(this._lineOfCached(p), true);
      this._findCount();
      this._overlays();
    }
    _replaceOne() {
      const n = this.find.matches.length;
      if (!n) return;
      if (this.find.idx < 0) this.find.idx = 0;
      const p = this.find.matches[this.find.idx];
      const r = this.findEl.querySelector('.ef-r').value;
      this._replace(p, p + this.find.len, r, p + r.length);
      this._runFind(true);
      if (this.find.matches.length) this._findStep(0);
      this.findEl.querySelector('.ef-r').focus();
    }
    _replaceAll() {
      if (!this.find.matches.length) return;
      const r = this.findEl.querySelector('.ef-r').value;
      const v = this.ta.value;
      let out = '', last = 0;
      for (const p of this.find.matches) { out += v.slice(last, p) + r; last = p + this.find.len; }
      out += v.slice(last);
      const st = this.ta.scrollTop;
      this._replace(0, v.length, out, 0);
      this.ta.scrollTop = st;
      this._runFind(true);
    }

    destroy() { if (this._ro) this._ro.disconnect(); this.el.remove(); }
  }

  global.CodeEditor = CodeEditor;
})(window);
