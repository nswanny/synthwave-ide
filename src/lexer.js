/* Python tokenizer + HTML highlighter (Synthwave token classes). */
(function (global) {
  'use strict';

  const KW = new Set(('and as assert async await break class continue def del elif else except finally for ' +
    'from global if import in is lambda nonlocal not or pass raise return try while with yield').split(' '));
  const SOFT_KW = new Set(['match', 'case', 'type']);
  const CONST = new Set(['True', 'False', 'None', 'NotImplemented', 'Ellipsis', '__debug__']);
  const BUILTINS = new Set(('abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr ' +
    'classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset ' +
    'getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max ' +
    'memoryview min next object oct open ord pow print property range repr reversed round set setattr slice ' +
    'sorted staticmethod str sum super tuple type vars zip __import__ ' +
    'BaseException Exception ArithmeticError AssertionError AttributeError BufferError EOFError ' +
    'FloatingPointError GeneratorExit ImportError ModuleNotFoundError IndexError KeyError KeyboardInterrupt ' +
    'LookupError MemoryError NameError NotImplementedError OSError OverflowError RecursionError ReferenceError ' +
    'RuntimeError StopIteration StopAsyncIteration SyntaxError IndentationError TabError SystemError SystemExit ' +
    'TypeError UnboundLocalError UnicodeError UnicodeDecodeError UnicodeEncodeError ValueError ZeroDivisionError ' +
    'FileNotFoundError FileExistsError PermissionError TimeoutError ConnectionError IsADirectoryError ' +
    'NotADirectoryError Warning UserWarning DeprecationWarning RuntimeWarning').split(' '));

  const STR_RE = /([rRbBuUfFtT]{0,2})('''|"""|'|")/y;
  const NUM_RE = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)[jJ]?/y;
  const ID_RE = /[A-Za-z_À-￿][\wÀ-￿]*/y;
  const OP_RE = /\*\*=?|\/\/=?|<<=?|>>=?|->|:=|\.\.\.|[-+*/%@&|^~<>!=]=?/y;
  const DECO_RE = /@[A-Za-z_][\w.]*/y;

  function tokenize(src) {
    const out = [];
    const n = src.length;
    let i = 0, prev = null, lineStart = true, depth = 0;

    const add = (t, s) => {
      out.push({ t, s });
      if (t === 'nl') { if (depth <= 0) lineStart = true; }
      else if (t !== 'ws') { prev = { t, s }; lineStart = false; }
    };
    const peek = (j) => {
      while (j < n && (src[j] === ' ' || src[j] === '\t')) j++;
      return src[j] || '';
    };

    function emitFString(text, head, tail) {
      out.push({ t: 'str', s: text.slice(0, head) });
      const body = text.slice(head, text.length - tail);
      let k = 0, buf = '';
      while (k < body.length) {
        const ch = body[k];
        if ((ch === '{' || ch === '}') && body[k + 1] === ch) { buf += ch + ch; k += 2; continue; }
        if (ch === '{') {
          if (buf) { out.push({ t: 'str', s: buf }); buf = ''; }
          let d = 1, e = k + 1;
          while (e < body.length && d > 0) {
            if (body[e] === '{') d++;
            else if (body[e] === '}') d--;
            if (d > 0) e++;
          }
          out.push({ t: 'fb', s: '{' });
          const expr = body.slice(k + 1, e);
          for (const tk of tokenize(expr)) out.push(tk);
          if (e < body.length) out.push({ t: 'fb', s: '}' });
          k = e + 1;
          continue;
        }
        buf += ch; k++;
      }
      if (buf) out.push({ t: 'str', s: buf });
      if (tail) out.push({ t: 'str', s: text.slice(text.length - tail) });
      prev = { t: 'str', s: text };
      lineStart = false;
    }

    while (i < n) {
      const c = src[i];
      if (c === '\n') { add('nl', '\n'); i++; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f') {
        let j = i + 1;
        while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\r' || src[j] === '\f')) j++;
        add('ws', src.slice(i, j)); i = j; continue;
      }
      if (c === '#') {
        let j = src.indexOf('\n', i); if (j < 0) j = n;
        add('cmt', src.slice(i, j)); i = j; continue;
      }
      STR_RE.lastIndex = i;
      const sm = STR_RE.exec(src);
      if (sm) {
        const prefix = sm[1], q = sm[2], triple = q.length === 3;
        let j = i + prefix.length + q.length, closed = false;
        while (j < n) {
          const ch = src[j];
          if (ch === '\\') { j += 2; continue; }
          if (src.startsWith(q, j)) { j += q.length; closed = true; break; }
          if (!triple && ch === '\n') break;
          j++;
        }
        if (j > n) j = n;
        const text = src.slice(i, j);
        if (/[fFtT]/.test(prefix)) emitFString(text, prefix.length + q.length, closed ? q.length : 0);
        else add(triple && prev === null || (triple && lineStart) ? 'doc' : 'str', text);
        i = j; continue;
      }
      if ((c >= '0' && c <= '9') || (c === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
        NUM_RE.lastIndex = i;
        const m = NUM_RE.exec(src);
        if (m && m[0]) { add('num', m[0]); i += m[0].length; continue; }
      }
      ID_RE.lastIndex = i;
      const im = ID_RE.exec(src);
      if (im) {
        const w = im[0];
        const j = i + w.length;
        const nx = peek(j);
        let t;
        if (KW.has(w)) t = 'kw';
        else if (SOFT_KW.has(w) && lineStart && nx && !'=.,:)]([+-*/'.includes(nx)) t = 'kw';
        else if (w === 'case' && prev && prev.s === ':') t = 'kw';
        else if (CONST.has(w)) t = 'const';
        else if (w === 'self' || w === 'cls') t = 'self';
        else if (prev && prev.s === 'def') t = 'fndef';
        else if (prev && prev.s === 'class') t = 'clsdef';
        else if (prev && prev.s === '.') t = nx === '(' ? 'call' : 'attr';
        else if (nx === '(') t = BUILTINS.has(w) ? 'builtin' : (/^[A-Z]/.test(w) ? 'cls' : 'call');
        else if (BUILTINS.has(w)) t = 'builtin';
        else if (/^[A-Z][A-Z0-9_]+$/.test(w)) t = 'constant';
        else if (/^[A-Z]/.test(w)) t = 'cls';
        else if (/^__\w+__$/.test(w)) t = 'dunder';
        else if (nx === '=' && src[src.indexOf('=', j) + 1] !== '=' && depth > 0) t = 'param';
        else t = 'id';
        add(t, w); i = j; continue;
      }
      if (c === '@' && lineStart) {
        DECO_RE.lastIndex = i;
        const m = DECO_RE.exec(src);
        if (m) { add('deco', m[0]); i += m[0].length; continue; }
      }
      if ('([{'.includes(c)) { depth++; add('punc', c); i++; continue; }
      if (')]}'.includes(c)) { depth = Math.max(0, depth - 1); add('punc', c); i++; continue; }
      if (',:;.'.includes(c) && !(c === '.' && src.startsWith('...', i))) { add('punc', c); i++; continue; }
      if (c === '\\') { add('op', c); i++; continue; }
      OP_RE.lastIndex = i;
      const om = OP_RE.exec(src);
      if (om) { add('op', om[0]); i += om[0].length; continue; }
      add('text', c); i++;
    }
    return out;
  }

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  /** Returns array of HTML strings, one per line. */
  function highlightLines(src) {
    const lines = [];
    let buf = '';
    for (const tk of tokenize(src)) {
      if (tk.t === 'nl') { lines.push(buf); buf = ''; continue; }
      const parts = tk.s.split('\n');
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) { lines.push(buf); buf = ''; }
        const s = parts[p];
        if (!s) continue;
        buf += (tk.t === 'ws' || tk.t === 'text') ? esc(s) : `<span class="t-${tk.t}">${esc(s)}</span>`;
      }
    }
    lines.push(buf);
    return lines;
  }

  function highlight(src) { return highlightLines(src).join('\n'); }

  global.PyLexer = { tokenize, highlight, highlightLines, KW, BUILTINS, CONST, esc };
})(window);
