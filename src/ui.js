/* Shared UI primitives: toasts, dialogs, quick pick, context menus, markdown. */
(function (global) {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const root = () => document.getElementById('overlay-root');

  function h(tag, cls, html) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (html != null) el.innerHTML = html;
    return el;
  }

  // ---------------------------------------------------------------- toasts
  let toastHost = null;
  function toast(message, type = 'info', opts = {}) {
    if (!toastHost) { toastHost = h('div', 'toasts'); document.body.appendChild(toastHost); }
    const t = h('div', `toast toast-${type}`);
    const icon = { info: 'ℹ', success: '✓', error: '⨯', warn: '!' }[type] || 'ℹ';
    t.innerHTML = `<span class="toast-ic">${icon}</span><div class="toast-body"><div class="toast-msg">${esc(message)}</div><div class="toast-actions"></div></div><button class="toast-x" title="Dismiss">✕</button>`;
    const acts = t.querySelector('.toast-actions');
    for (const a of opts.actions || []) {
      const b = h('button', 'btn btn-sm' + (a.primary ? ' btn-primary' : ''), esc(a.label));
      b.onclick = () => { close(); a.run(); };
      acts.appendChild(b);
    }
    const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 200); };
    t.querySelector('.toast-x').onclick = close;
    toastHost.appendChild(t);
    const ms = opts.sticky ? 0 : (opts.ms || (type === 'error' ? 8000 : 4000));
    if (ms) setTimeout(close, ms);
    return { close, el: t };
  }

  // ---------------------------------------------------------------- modal base
  function modal(inner, { onClose, wide } = {}) {
    const back = h('div', 'modal-back');
    const box = h('div', 'modal' + (wide ? ' wide' : ''));
    box.appendChild(inner);
    back.appendChild(box);
    root().appendChild(back);
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); if (onClose) onClose(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); } };
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
    return { close, box };
  }

  function input({ title, placeholder = '', value = '', password = false, hint = '' } = {}) {
    return new Promise((resolve) => {
      const wrap = h('div', 'qp');
      wrap.innerHTML = `${title ? `<div class="qp-title">${esc(title)}</div>` : ''}
        <input class="qp-input" type="${password ? 'password' : 'text'}" spellcheck="false" placeholder="${esc(placeholder)}">
        ${hint ? `<div class="qp-hint">${esc(hint)}</div>` : ''}`;
      const m = modal(wrap, { onClose: (v) => resolve(v) });
      const inp = wrap.querySelector('input');
      inp.value = value;
      setTimeout(() => { inp.focus(); inp.select(); }, 0);
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); m.close(inp.value); }
      });
    });
  }

  function dialog({ title, message, detail, buttons = [{ label: 'OK', value: true, primary: true }] }) {
    return new Promise((resolve) => {
      const wrap = h('div', 'dlg');
      wrap.innerHTML = `<div class="dlg-title">${esc(title || '')}</div>
        ${message ? `<div class="dlg-msg">${esc(message)}</div>` : ''}
        ${detail ? `<pre class="dlg-detail">${esc(detail)}</pre>` : ''}
        <div class="dlg-btns"></div>`;
      const m = modal(wrap, { onClose: (v) => resolve(v ?? null) });
      const btns = wrap.querySelector('.dlg-btns');
      buttons.forEach((b) => {
        const el = h('button', 'btn' + (b.primary ? ' btn-primary' : '') + (b.danger ? ' btn-danger' : ''), esc(b.label));
        el.onclick = () => m.close(b.value);
        btns.appendChild(el);
      });
      setTimeout(() => { const p = btns.querySelector('.btn-primary') || btns.querySelector('.btn'); if (p) p.focus(); }, 0);
    });
  }
  const confirm = (title, message, okLabel = 'OK', danger = false) => dialog({
    title, message, buttons: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, primary: !danger, danger }]
  }).then((v) => !!v);

  /** items: [{label, detail, description, icon, value}] or async () => items */
  function pick({ title, placeholder = 'Type to filter…', items, matchDetail = true }) {
    return new Promise(async (resolve) => {
      const wrap = h('div', 'qp');
      wrap.innerHTML = `${title ? `<div class="qp-title">${esc(title)}</div>` : ''}
        <input class="qp-input" spellcheck="false" placeholder="${esc(placeholder)}">
        <div class="qp-list"><div class="qp-empty">Loading…</div></div>`;
      let all = [], shown = [], idx = 0;
      const m = modal(wrap, { onClose: (v) => resolve(v) });
      const inp = wrap.querySelector('input'), list = wrap.querySelector('.qp-list');
      const render = () => {
        const q = inp.value.trim().toLowerCase();
        shown = !q ? all : all.filter((it) => (it.label + ' ' + (matchDetail ? (it.detail || '') + ' ' + (it.description || '') : '')).toLowerCase().includes(q));
        shown = shown.slice(0, 300);
        idx = Math.min(idx, Math.max(0, shown.length - 1));
        list.innerHTML = shown.length ? shown.map((it, i) => `
          <div class="qp-item${i === idx ? ' sel' : ''}" data-i="${i}">
            ${it.icon ? `<span class="qp-ic">${it.icon}</span>` : ''}
            <span class="qp-label">${esc(it.label)}</span>
            ${it.description ? `<span class="qp-desc">${esc(it.description)}</span>` : ''}
            ${it.detail ? `<span class="qp-detail">${esc(it.detail)}</span>` : ''}
          </div>`).join('') : '<div class="qp-empty">No matching results</div>';
      };
      inp.addEventListener('input', () => { idx = 0; render(); });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); idx = Math.min(shown.length - 1, idx + 1); render(); list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }
        if (e.key === 'ArrowUp') { e.preventDefault(); idx = Math.max(0, idx - 1); render(); list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }
        if (e.key === 'Enter') { e.preventDefault(); if (shown[idx]) m.close(shown[idx]); }
      });
      list.addEventListener('mousedown', (e) => {
        const it = e.target.closest('.qp-item');
        if (it) { e.preventDefault(); m.close(shown[+it.dataset.i]); }
      });
      setTimeout(() => inp.focus(), 0);
      try { all = typeof items === 'function' ? await items() : items; } catch (e) { all = []; list.innerHTML = `<div class="qp-empty">${esc(e.message)}</div>`; return; }
      render();
    });
  }

  // ---------------------------------------------------------------- context menu
  let openMenu = null;
  function menu(x, y, items) {
    closeMenu();
    const el = h('div', 'ctx');
    for (const it of items) {
      if (!it) continue;
      if (it.sep) { el.appendChild(h('div', 'ctx-sep')); continue; }
      const row = h('div', 'ctx-item' + (it.disabled ? ' disabled' : ''), `<span>${esc(it.label)}</span><span class="ctx-key">${esc(it.key || '')}</span>`);
      row.onmousedown = (e) => e.preventDefault();
      row.onclick = () => { if (it.disabled) return; closeMenu(); it.run && it.run(); };
      el.appendChild(row);
    }
    document.body.appendChild(el);
    const r = el.getBoundingClientRect();
    el.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
    el.style.top = Math.min(y, innerHeight - r.height - 6) + 'px';
    openMenu = el;
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
    return el;
  }
  function outside(e) { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }
  function closeMenu() {
    if (openMenu) { openMenu.remove(); openMenu = null; }
    document.removeEventListener('mousedown', outside, true);
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  window.addEventListener('blur', closeMenu);

  // ---------------------------------------------------------------- markdown
  function inline(s) {
    let out = esc(s);
    const codes = [];
    out = out.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="#" data-href="$2">$1</a>');
    out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
    return out;
  }
  /** Renders markdown; code blocks are collected into `codes` (array of {lang, code}). */
  function markdown(text, codes) {
    const parts = text.split(/^```/m);
    let html = '';
    parts.forEach((part, i) => {
      if (i % 2 === 1) {
        const nl = part.indexOf('\n');
        const lang = (nl < 0 ? part : part.slice(0, nl)).trim().toLowerCase();
        let code = nl < 0 ? '' : part.slice(nl + 1);
        code = code.replace(/\n$/, '');
        const idx = codes.length;
        codes.push({ lang, code });
        const isPy = !lang || lang === 'python' || lang === 'py';
        const body = isPy && global.PyLexer ? global.PyLexer.highlight(code) : esc(code);
        html += `<div class="md-code" data-ci="${idx}">
          <div class="md-code-h"><span>${esc(lang || 'code')}</span>
            <span class="md-code-acts">
              <button data-act="copy" title="Copy">Copy</button>
              <button data-act="insert" title="Insert at cursor">Insert</button>
              <button data-act="apply" title="Replace the whole current file">Apply</button>
              ${isPy ? '<button data-act="run" title="Run this snippet">Run ▶</button>' : ''}
            </span></div>
          <pre>${body}</pre></div>`;
        return;
      }
      const lines = part.split('\n');
      let list = null, para = [];
      const flushPara = () => { if (para.length) { html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
      const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
      for (const raw of lines) {
        const line = raw.replace(/\s+$/, '');
        let m;
        if (!line.trim()) { flushPara(); closeList(); continue; }
        if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { flushPara(); closeList(); html += `<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`; continue; }
        if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) { flushPara(); if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; continue; }
        if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { flushPara(); if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; continue; }
        if ((m = line.match(/^>\s?(.*)$/))) { flushPara(); closeList(); html += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
        if (/^(-{3,}|\*{3,})$/.test(line.trim())) { flushPara(); closeList(); html += '<hr>'; continue; }
        closeList();
        para.push(line);
      }
      flushPara(); closeList();
    });
    return html;
  }

  global.UI = { h, esc, toast, input, dialog, confirm, pick, menu, closeMenu, markdown };
})(window);
