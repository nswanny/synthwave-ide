/* Synthwave IDE — main renderer: layout, explorer, tabs, run, terminal, panels, settings. */
(function () {
  'use strict';
  const api = window.api;
  const { h, esc, toast } = UI;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const IS_WIN = api.platform === 'win32';
  const SEP = IS_WIN ? '\\' : '/';
  const cleanErr = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  const P = {
    base: (p) => (p || '').split(/[\\/]/).filter(Boolean).pop() || p,
    dir: (p) => { const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); return i <= 0 ? p.slice(0, i + 1) || p : (i === 2 && p[1] === ':' ? p.slice(0, 3) : p.slice(0, i)); },
    join: (a, ...b) => [a.replace(/[\\/]+$/, ''), ...b].join(SEP),
    ext: (p) => { const b = P.base(p); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i + 1).toLowerCase() : ''; },
    rel: (root, p) => (root && norm(p).startsWith(norm(root) + norm(SEP)) ? p.slice(root.length + 1) : p),
    same: (a, b) => !!a && !!b && norm(a) === norm(b)
  };
  function norm(p) { p = (p || '').replace(/[\\/]+$/, ''); return IS_WIN ? p.replace(/\//g, '\\').toLowerCase() : p; }
  const isPy = (p) => /\.(py|pyw|pyi)$/i.test(p || '');

  const S = {
    info: {}, settings: {}, root: null, tabs: [], active: null, python: null, linter: null,
    expanded: new Set(), problems: new Map(), untitled: 0, gitDeco: new Map()
  };

  // =====================================================================
  // Init
  // =====================================================================
  async function init() {
    S.info = await api.info();
    S.settings = Object.assign({
      fontSize: 14, glow: true, shell: 'powershell', pythonPath: '', sidebarW: 270, aiW: 380, panelH: 260,
      recent: [], showAI: true, panelOpen: true, sidebarOpen: true
    }, await api.settings.get());
    applyAppearance();
    buildChrome();
    buildMenus();
    Terminals.init();
    Panel.init();
    Sash.init();
    renderSettings();
    renderWelcome();
    renderTabs();
    Status.render();

    api.on('win:maximized', (m) => { $('#w-max').innerHTML = m ? I.winRestore : I.winMax; });
    api.win.isMaximized().then((m) => { $('#w-max').innerHTML = m ? I.winRestore : I.winMax; });
    api.on('app:before-close', () => requestClose());

    detectPython();
    if (S.settings.lastFolder && await api.fs.isDir(S.settings.lastFolder)) await openFolder(S.settings.lastFolder, true);
    for (const f of S.settings.openFiles || []) { if (await api.fs.exists(f)) await openFile(f, null, null, true); }
    const act = S.settings.activeFile && S.tabs.find((t) => P.same(t.path, S.settings.activeFile));
    if (act) activate(act); else if (S.tabs.length) activate(S.tabs[S.tabs.length - 1]);
    if (window.Git) Git.init();
    if (window.AI) AI.init();
    setPanelOpen(S.settings.panelOpen !== false);
    setAIOpen(S.settings.showAI !== false);
    window.addEventListener('focus', debounce(() => { refreshTree(); if (window.Git) Git.refresh(); }, 400));
  }

  function save(patch) {
    Object.assign(S.settings, patch);
    return api.settings.set(patch);
  }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  function applyAppearance() {
    document.body.classList.toggle('glow', !!S.settings.glow);
    document.documentElement.style.setProperty('--ed-font', S.settings.fontSize + 'px');
    for (const t of S.tabs) if (t.editor) t.editor.setFontSize(S.settings.fontSize);
    Terminals && Terminals.list && Terminals.list.forEach((t) => (t.el.style.fontSize = (S.settings.fontSize - 1) + 'px'));
  }

  // =====================================================================
  // Chrome: titlebar, activity bar
  // =====================================================================
  function buildChrome() {
    $('#w-min').innerHTML = I.winMin;
    $('#w-max').innerHTML = I.winMax;
    $('#w-close').innerHTML = I.winClose;
    $('#w-min').onclick = () => api.win.minimize();
    $('#w-max').onclick = () => api.win.maximize();
    $('#w-close').onclick = () => requestClose();
    $('#tb-ai').innerHTML = I.sparkle + '<span>AI Agents</span>';
    $('#tb-ai').onclick = () => setAIOpen(!S.aiOpen);

    const ab = $('#activitybar');
    const views = [['explorer', I.files, 'Explorer (Ctrl+Shift+E)'], ['search', I.search, 'Search (Ctrl+Shift+F)'], ['git', I.git, 'Source Control (Ctrl+Shift+G)'], ['ai', I.bot, 'AI Agents (Ctrl+Shift+A)']];
    ab.innerHTML = views.map(([v, ic, t]) => `<button class="ab-btn" data-view="${v}" title="${t}">${ic}${v === 'git' ? '<span class="ab-badge hidden" id="git-badge"></span>' : ''}</button>`).join('') +
      `<div class="ab-spacer"></div><button class="ab-btn" data-view="settings" title="Settings (Ctrl+,)">${I.settings}</button>`;
    ab.addEventListener('click', (e) => {
      const b = e.target.closest('.ab-btn');
      if (!b) return;
      if (b.dataset.view === 'ai') return setAIOpen(!S.aiOpen);
      showView(b.dataset.view, true);
    });
    showView('explorer');
    $('#sidebar').style.width = S.settings.sidebarW + 'px';
    $('#aipanel').style.width = S.settings.aiW + 'px';
    $('#panel').style.height = S.settings.panelH + 'px';
  }

  function showView(v, toggle) {
    const sb = $('#sidebar');
    if (toggle && S.view === v && !sb.classList.contains('hidden')) { sb.classList.add('hidden'); $('#sash-left').classList.add('hidden'); $$('.ab-btn').forEach((b) => b.dataset.view !== 'ai' && b.classList.remove('active')); return; }
    S.view = v;
    sb.classList.remove('hidden');
    $('#sash-left').classList.remove('hidden');
    $$('.ab-btn').forEach((b) => { if (b.dataset.view !== 'ai') b.classList.toggle('active', b.dataset.view === v); });
    $$('#sidebar .view').forEach((el) => el.classList.toggle('active', el.id === 'view-' + v));
    if (v === 'search') setTimeout(() => $('#search-q') && $('#search-q').focus(), 0);
    if (v === 'git' && window.Git) Git.refresh();
  }

  function setAIOpen(open) {
    S.aiOpen = open;
    $('#aipanel').classList.toggle('hidden', !open);
    $('#sash-right').classList.toggle('hidden', !open);
    $('.ab-btn[data-view="ai"]').classList.toggle('active', open);
    $('#tb-ai').classList.toggle('on', open);
    save({ showAI: open });
    if (open && window.AI) AI.focus();
    relayout();
  }
  function setPanelOpen(open) {
    S.panelOpen = open;
    $('#panel').classList.toggle('hidden', !open);
    $('#sash-panel').classList.toggle('hidden', !open);
    save({ panelOpen: open });
    relayout();
  }
  function relayout() { const t = S.active; if (t && t.editor) requestAnimationFrame(() => t.editor.layout()); }

  // =====================================================================
  // Menus
  // =====================================================================
  const MENUS = [
    ['File', [
      ['New Python File', 'Ctrl+N', () => newFile()],
      ['Open File…', 'Ctrl+O', () => openFileDialog()],
      ['Open Folder…', 'Ctrl+K O', () => openFolderDialog()],
      ['Open Recent…', '', () => openRecent()],
      null,
      ['Save', 'Ctrl+S', () => saveTab()],
      ['Save As…', 'Ctrl+Shift+S', () => saveTab(null, true)],
      ['Save All', 'Ctrl+Alt+S', () => saveAll()],
      null,
      ['Close Editor', 'Ctrl+W', () => closeTab()],
      ['Close Folder', '', () => closeFolder()],
      null,
      ['Settings', 'Ctrl+,', () => showView('settings')],
      ['Exit', 'Alt+F4', () => requestClose()]
    ]],
    ['Edit', [
      ['Undo', 'Ctrl+Z', () => document.execCommand('undo')],
      ['Redo', 'Ctrl+Y', () => document.execCommand('redo')],
      null,
      ['Cut', 'Ctrl+X', () => document.execCommand('cut')],
      ['Copy', 'Ctrl+C', () => document.execCommand('copy')],
      ['Paste', 'Ctrl+V', () => pasteIntoEditor()],
      null,
      ['Find', 'Ctrl+F', () => S.active && S.active.editor && S.active.editor.openFind(false)],
      ['Replace', 'Ctrl+H', () => S.active && S.active.editor && S.active.editor.openFind(true)],
      ['Find in Files', 'Ctrl+Shift+F', () => showView('search')],
      null,
      ['Toggle Line Comment', 'Ctrl+/', () => S.active && S.active.editor && S.active.editor._toggleComment()],
      ['Go to Line…', 'Ctrl+G', () => goToLine()]
    ]],
    ['View', [
      ['Command Palette…', 'Ctrl+Shift+P', () => palette()],
      ['Quick Open File…', 'Ctrl+P', () => quickOpen()],
      null,
      ['Explorer', 'Ctrl+Shift+E', () => showView('explorer')],
      ['Search', 'Ctrl+Shift+F', () => showView('search')],
      ['Source Control', 'Ctrl+Shift+G', () => showView('git')],
      ['AI Agents', 'Ctrl+Shift+A', () => setAIOpen(!S.aiOpen)],
      null,
      ['Toggle Sidebar', 'Ctrl+B', () => toggleSidebar()],
      ['Toggle Panel', 'Ctrl+J', () => setPanelOpen(!S.panelOpen)],
      ['Toggle Neon Glow', '', () => { save({ glow: !S.settings.glow }); applyAppearance(); renderSettings(); }],
      ['Zoom In (font)', 'Ctrl+=', () => zoom(1)],
      ['Zoom Out (font)', 'Ctrl+-', () => zoom(-1)]
    ]],
    ['Run', [
      ['Run Python File', 'F5', () => runFile()],
      ['Run Selection / Line', 'Shift+Enter', () => runSelection()],
      ['Stop', 'Shift+F5', () => Terminals.stopRun()],
      null,
      ['Check Syntax', 'Ctrl+Shift+L', () => checkActive(true)],
      ['Compile to Bytecode (.pyc)', 'Ctrl+Shift+B', () => compileActive()],
      ['Build Standalone .exe (PyInstaller)', '', () => buildExe()],
      null,
      ['Select Python Interpreter…', '', () => selectInterpreter()],
      ['Install Package (pip)…', '', () => pipInstall()]
    ]],
    ['Terminal', [
      ['New Terminal', 'Ctrl+Shift+`', () => { setPanelOpen(true); Panel.show('terminal'); Terminals.create(); }],
      ['Toggle Terminal', 'Ctrl+`', () => toggleTerminal()],
      ['Clear Terminal', '', () => Terminals.active && Terminals.active.clear()],
      ['Kill Running Process', 'Ctrl+C', () => Terminals.active && Terminals.active.kill()]
    ]],
    ['Git', [
      ['Source Control', 'Ctrl+Shift+G', () => showView('git')],
      ['Clone Repository…', '', () => window.Git && Git.clone()],
      ['Initialize Repository', '', () => window.Git && Git.initRepo()],
      ['Publish to GitHub…', '', () => window.Git && Git.publish()],
      null,
      ['Commit…', 'Ctrl+Enter', () => { showView('git'); setTimeout(() => $('#git-msg') && $('#git-msg').focus(), 50); }],
      ['Pull', '', () => window.Git && Git.pull()],
      ['Push', '', () => window.Git && Git.push()],
      ['Switch Branch…', '', () => window.Git && Git.switchBranch()],
      ['Create Branch…', '', () => window.Git && Git.createBranch()],
      null,
      ['Sign in to GitHub…', '', () => window.Git && Git.signIn()]
    ]],
    ['Help', [
      ['Keyboard Shortcuts', '', () => showShortcuts()],
      ['Get Free AI API Keys', '', () => window.AI && AI.showKeyGuide()],
      ['Toggle Developer Tools', 'Ctrl+Shift+I', () => api.win.devtools()],
      ['Reload Window', 'Ctrl+R', () => api.win.reload()],
      null,
      ['About Synthwave IDE', '', () => UI.dialog({ title: 'Synthwave IDE', message: `Version ${S.info.version} · Electron ${S.info.electron}\nA neon Python IDE with terminal, Git/GitHub and free AI agents.` })]
    ]]
  ];

  function buildMenus() {
    const bar = $('#menubar');
    bar.innerHTML = MENUS.map(([name], i) => `<button class="mb-item" data-i="${i}">${name}</button>`).join('');
    let openIdx = -1;
    const openAt = (i) => {
      const btn = bar.children[i];
      const r = btn.getBoundingClientRect();
      const items = MENUS[i][1].map((it) => (it ? { label: it[0], key: it[1], run: it[2] } : { sep: true }));
      $$('.mb-item', bar).forEach((b) => b.classList.remove('open'));
      btn.classList.add('open');
      const m = UI.menu(r.left, r.bottom + 2, items);
      m.classList.add('menu-drop');
      openIdx = i;
      const obs = new MutationObserver(() => { if (!m.isConnected) { btn.classList.remove('open'); openIdx = -1; obs.disconnect(); } });
      obs.observe(document.body, { childList: true });
    };
    bar.addEventListener('mousedown', (e) => {
      const b = e.target.closest('.mb-item');
      if (!b) return;
      e.stopPropagation();
      if (openIdx === +b.dataset.i) { UI.closeMenu(); return; }
      openAt(+b.dataset.i);
    });
    bar.addEventListener('mouseover', (e) => {
      const b = e.target.closest('.mb-item');
      if (b && openIdx >= 0 && openIdx !== +b.dataset.i) openAt(+b.dataset.i);
    });
  }

  // =====================================================================
  // Folders & explorer
  // =====================================================================
  async function openFolderDialog() {
    const p = await api.dialog.openFolder();
    if (p) openFolder(p);
  }
  async function openFolder(p, silent) {
    S.root = p;
    S.expanded = new Set(S.settings.expanded && S.settings.lastFolder === p ? S.settings.expanded : []);
    const recent = [p, ...(S.settings.recent || []).filter((r) => !P.same(r, p))].slice(0, 10);
    save({ lastFolder: p, recent });
    $('#tb-title').textContent = P.base(p) + ' — Synthwave IDE';
    document.title = P.base(p) + ' — Synthwave IDE';
    await refreshTree();
    Terminals.list.forEach((t) => { if (!t.proc) t.setCwd(p); });
    if (window.Git) Git.refresh();
    renderWelcome();
    if (!silent) showView('explorer');
  }
  function closeFolder() {
    S.root = null;
    save({ lastFolder: null });
    $('#tb-title').textContent = 'Synthwave IDE';
    refreshTree();
    if (window.Git) Git.refresh();
    renderWelcome();
  }
  async function openRecent() {
    const items = (S.settings.recent || []).map((r) => ({ label: P.base(r), detail: r, value: r, icon: I.folder }));
    if (!items.length) return toast('No recent folders yet.');
    const it = await UI.pick({ title: 'Open Recent', items });
    if (it) openFolder(it.value);
  }

  function fileIcon(name, isDir, open) {
    if (isDir) return `<span class="fi fi-dir${open ? ' open' : ''}">${open ? I.folderOpen : I.folder}</span>`;
    const ext = P.ext(name);
    const map = {
      py: ['py', ''], pyw: ['py', ''], pyi: ['py', ''], ipynb: ['nb', 'NB'], js: ['js', 'JS'], ts: ['ts', 'TS'], json: ['json', '{}'],
      md: ['md', 'M↓'], txt: ['txt', '≡'], html: ['html', '<>'], css: ['css', '#'], toml: ['cfg', '⚙'], cfg: ['cfg', '⚙'],
      ini: ['cfg', '⚙'], yml: ['cfg', 'Y'], yaml: ['cfg', 'Y'], csv: ['csv', '▦'], gitignore: ['git', '◆'], exe: ['bin', '▣'],
      png: ['img', '◩'], jpg: ['img', '◩'], svg: ['img', '◩'], gif: ['img', '◩']
    };
    const n = name.toLowerCase();
    let m = map[ext] || (n === '.gitignore' ? map.gitignore : null) || (n === 'requirements.txt' ? ['cfg', '⚙'] : null) || ['txt', '•'];
    if (m[0] === 'py') return `<span class="fi fi-py">${I.python}</span>`;
    return `<span class="fi fi-${m[0]}">${m[1]}</span>`;
  }

  async function refreshTree() {
    const host = $('#tree');
    const head = $('#explorer-title');
    if (!S.root) {
      head.textContent = 'NO FOLDER OPENED';
      host.innerHTML = `<div class="empty-state">
        <p>You have not yet opened a folder.</p>
        <button class="btn btn-primary btn-block" id="ex-open">Open Folder</button>
        <button class="btn btn-block" id="ex-clone">${I.github}<span>Clone Repository</span></button>
        <p class="muted small">Opening a folder enables the terminal working directory, Git and project-wide search.</p></div>`;
      $('#ex-open').onclick = openFolderDialog;
      $('#ex-clone').onclick = () => window.Git && Git.clone();
      return;
    }
    head.textContent = P.base(S.root).toUpperCase();
    head.title = S.root;
    const frag = document.createDocumentFragment();
    await renderDir(S.root, frag, 0);
    host.innerHTML = '';
    host.appendChild(frag);
    markActiveInTree();
  }

  async function renderDir(dir, host, depth) {
    let items;
    try { items = await api.fs.readDir(dir); } catch { return; }
    for (const it of items) {
      const row = h('div', 'tree-row');
      row.style.paddingLeft = (10 + depth * 14) + 'px';
      row.dataset.path = it.path;
      row.dataset.dir = it.dir ? '1' : '';
      const open = it.dir && S.expanded.has(it.path);
      const deco = gitDecoFor(it.path, it.dir);
      row.innerHTML = `<span class="tw">${it.dir ? (open ? I.chevD : I.chevR) : ''}</span>${fileIcon(it.name, it.dir, open)}<span class="tn ${deco ? 'deco-' + deco : ''}">${esc(it.name)}</span>${deco && !it.dir ? `<span class="tdeco deco-${deco}">${deco}</span>` : (deco ? '<span class="tdot"></span>' : '')}`;
      host.appendChild(row);
      if (it.dir) {
        const kids = h('div', 'tree-kids');
        host.appendChild(kids);
        if (open) await renderDir(it.path, kids, depth + 1);
      }
    }
  }

  function gitDecoFor(p, isDir) {
    if (!S.gitDeco.size) return '';
    const k = norm(p);
    if (!isDir) return S.gitDeco.get(k) || '';
    for (const [f, code] of S.gitDeco) if (f.startsWith(k + norm(SEP))) return code === 'D' ? 'M' : code;
    return '';
  }

  function markActiveInTree() {
    $$('#tree .tree-row.active').forEach((r) => r.classList.remove('active'));
    if (!S.active || !S.active.path) return;
    const row = $$('#tree .tree-row').find((r) => P.same(r.dataset.path, S.active.path));
    if (row) row.classList.add('active');
  }

  function setupTreeEvents() {
    const tree = $('#tree');
    tree.addEventListener('click', async (e) => {
      const row = e.target.closest('.tree-row');
      if (!row) return;
      $$('#tree .tree-row.sel').forEach((r) => r.classList.remove('sel'));
      row.classList.add('sel');
      S.treeSel = row.dataset.path;
      if (row.dataset.dir) {
        const p = row.dataset.path;
        if (S.expanded.has(p)) S.expanded.delete(p); else S.expanded.add(p);
        save({ expanded: [...S.expanded] });
        const kids = row.nextElementSibling;
        const open = S.expanded.has(p);
        row.querySelector('.tw').innerHTML = open ? I.chevD : I.chevR;
        row.querySelector('.fi').outerHTML = fileIcon('', true, open);
        kids.innerHTML = '';
        if (open) {
          const depth = Math.round((parseInt(row.style.paddingLeft, 10) - 10) / 14) + 1;
          await renderDir(p, kids, depth);
          markActiveInTree();
        }
      } else openFile(row.dataset.path);
    });
    tree.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const row = e.target.closest('.tree-row');
      const p = row ? row.dataset.path : S.root;
      if (!p) return;
      const isDir = row ? !!row.dataset.dir : true;
      const base = isDir ? p : P.dir(p);
      UI.menu(e.clientX, e.clientY, [
        { label: 'New File…', run: () => createEntry(base, false) },
        { label: 'New Folder…', run: () => createEntry(base, true) },
        { sep: true },
        !isDir && isPy(p) ? { label: 'Run Python File', key: 'F5', run: async () => { await openFile(p); runFile(); } } : null,
        { label: 'Open in Integrated Terminal', run: () => { setPanelOpen(true); Panel.show('terminal'); Terminals.create(null, base); } },
        { label: IS_WIN ? 'Reveal in File Explorer' : 'Reveal in File Manager', run: () => api.reveal(p) },
        { sep: true },
        { label: 'Copy Path', run: () => navigator.clipboard.writeText(p) },
        { label: 'Copy Relative Path', run: () => navigator.clipboard.writeText(P.rel(S.root, p)) },
        row ? { sep: true } : null,
        row ? { label: 'Rename…', key: 'F2', run: () => renameEntry(p) } : null,
        row ? { label: 'Delete', key: 'Del', run: () => deleteEntry(p) } : null
      ]);
    });
    tree.addEventListener('keydown', (e) => {
      if (!S.treeSel) return;
      if (e.key === 'F2') renameEntry(S.treeSel);
      if (e.key === 'Delete') deleteEntry(S.treeSel);
    });
    $('#ex-newfile').onclick = () => S.root && createEntry(selectedDir(), false);
    $('#ex-newfolder').onclick = () => S.root && createEntry(selectedDir(), true);
    $('#ex-refresh').onclick = () => refreshTree();
    $('#ex-collapse').onclick = () => { S.expanded.clear(); save({ expanded: [] }); refreshTree(); };
  }
  function selectedDir() {
    const row = S.treeSel && $$('#tree .tree-row').find((r) => r.dataset.path === S.treeSel);
    if (!row) return S.root;
    return row.dataset.dir ? row.dataset.path : P.dir(row.dataset.path);
  }

  async function createEntry(dir, isDir) {
    const name = await UI.input({ title: isDir ? 'New Folder' : 'New File', placeholder: isDir ? 'folder name' : 'main.py', hint: `in ${P.rel(S.root, dir) || P.base(dir)}` });
    if (!name) return;
    const target = P.join(dir, ...name.split(/[\\/]/).filter(Boolean));
    try {
      await api.fs.create(target, isDir);
      S.expanded.add(dir);
      await refreshTree();
      if (!isDir) openFile(target);
      if (window.Git) Git.refresh();
    } catch (e) { toast(cleanErr(e), 'error'); }
  }
  async function renameEntry(p) {
    const name = await UI.input({ title: 'Rename', value: P.base(p) });
    if (!name || name === P.base(p)) return;
    const target = P.join(P.dir(p), name);
    try {
      await api.fs.rename(p, target);
      for (const t of S.tabs) if (t.path && (P.same(t.path, p) || norm(t.path).startsWith(norm(p) + norm(SEP)))) { t.path = target + t.path.slice(p.length); t.title = P.base(t.path); }
      renderTabs();
      await refreshTree();
      if (window.Git) Git.refresh();
    } catch (e) { toast(cleanErr(e), 'error'); }
  }
  async function deleteEntry(p) {
    if (!await UI.confirm('Delete', `Move "${P.base(p)}" to the ${IS_WIN ? 'Recycle Bin' : 'Trash'}?`, 'Move to ' + (IS_WIN ? 'Recycle Bin' : 'Trash'), true)) return;
    try {
      await api.fs.trash(p);
      for (const t of [...S.tabs]) if (t.path && (P.same(t.path, p) || norm(t.path).startsWith(norm(p) + norm(SEP)))) { t.dirty = false; closeTab(t, true); }
      await refreshTree();
      if (window.Git) Git.refresh();
    } catch (e) { toast(cleanErr(e), 'error'); }
  }

  // =====================================================================
  // Search
  // =====================================================================
  function setupSearch() {
    const q = $('#search-q'), out = $('#search-results');
    let opts = { caseSensitive: false, regex: false };
    $$('.search-opt').forEach((b) => b.onclick = () => { opts[b.dataset.o] = !opts[b.dataset.o]; b.classList.toggle('on', opts[b.dataset.o]); run(); });
    const run = debounce(async () => {
      const query = q.value;
      if (!S.root) { out.innerHTML = '<div class="empty-state muted">Open a folder to search across files.</div>'; return; }
      if (!query) { out.innerHTML = ''; return; }
      out.innerHTML = '<div class="muted small pad">Searching…</div>';
      let r;
      try { r = await api.fs.search(S.root, query, opts); } catch (e) { out.innerHTML = `<div class="pad err">${esc(cleanErr(e))}</div>`; return; }
      if (!r.results.length) { out.innerHTML = '<div class="muted small pad">No results found.</div>'; return; }
      let html = `<div class="muted small pad">${r.total} result${r.total === 1 ? '' : 's'} in ${r.results.length} file${r.results.length === 1 ? '' : 's'}</div>`;
      for (const f of r.results) {
        html += `<div class="sr-file">${fileIcon(f.file, false)}<span>${esc(P.base(f.file))}</span><span class="muted small">${esc(P.rel(S.root, P.dir(f.file)))}</span><span class="pill">${f.matches.length}</span></div>`;
        for (const m of f.matches.slice(0, 50)) {
          const t = m.text;
          const start = Math.max(0, m.col - 1 - 30);
          const pre = esc(t.slice(start, m.col - 1)), hit = esc(t.substr(m.col - 1, m.len)), post = esc(t.slice(m.col - 1 + m.len, m.col - 1 + m.len + 80));
          html += `<div class="sr-hit" data-f="${esc(f.file)}" data-l="${m.line}" data-c="${m.col}"><span class="muted">${m.line}</span> ${start ? '…' : ''}${pre}<mark>${hit}</mark>${post}</div>`;
        }
      }
      out.innerHTML = html;
    }, 300);
    q.addEventListener('input', run);
    out.addEventListener('click', (e) => {
      const hit = e.target.closest('.sr-hit');
      if (hit) openFile(hit.dataset.f, +hit.dataset.l, +hit.dataset.c);
    });
  }

  // =====================================================================
  // Tabs & editors
  // =====================================================================
  let tabSeq = 0;
  function createTab({ path, content = '', title, kind = 'code', readOnly = false, html }) {
    const tab = { id: 't' + (++tabSeq), path: path || null, title: title || (path ? P.base(path) : 'Untitled-' + (++S.untitled)), kind, dirty: false, saved: content };
    const lang = kind === 'code' && (isPy(path || tab.title) || (!path && !title)) ? 'python' : 'plain';
    tab.lang = lang;
    if (kind === 'code') {
      tab.editor = new CodeEditor({
        value: content, language: lang, fontSize: S.settings.fontSize, readOnly,
        onChange: () => {
          const d = tab.editor.getValue() !== tab.saved;
          if (d !== tab.dirty) { tab.dirty = d; renderTabs(); }
          scheduleCheck(tab);
        },
        onCursor: (c) => Status.cursor(c),
        onContextMenu: (e) => editorMenu(e, tab)
      });
      tab.el = tab.editor.el;
    } else {
      tab.el = h('div', 'doc-view', html || '');
    }
    tab.el.classList.add('tab-pane');
    $('#editors').appendChild(tab.el);
    S.tabs.push(tab);
    if (lang === 'python') scheduleCheck(tab, 50);
    return tab;
  }

  function activate(tab) {
    if (!tab) return;
    S.active = tab;
    for (const t of S.tabs) t.el.classList.toggle('active', t === tab);
    renderTabs();
    renderWelcome();
    renderBreadcrumbs();
    markActiveInTree();
    if (tab.editor) { tab.editor.layout(); tab.editor.focus(); Status.cursor(tab.editor.getCursor()); }
    Status.render();
    persistTabs();
    const t = $(`#tabs .tab[data-id="${tab.id}"]`);
    if (t) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  async function openFile(path, line, col, quiet) {
    let tab = S.tabs.find((t) => P.same(t.path, path) && t.kind === 'code');
    if (!tab) {
      let content;
      try { content = await api.fs.readFile(path); } catch (e) { if (!quiet) toast(cleanErr(e), 'error'); return null; }
      tab = createTab({ path, content });
    }
    if (!quiet) activate(tab);
    else { S.active = S.active || tab; }
    if (line) setTimeout(() => tab.editor.gotoLine(line, col || 1), 0);
    return tab;
  }
  async function openFileDialog() {
    const files = await api.dialog.openFile();
    for (const f of files) await openFile(f);
  }
  function newFile(content = '', title) {
    const tab = createTab({ content, title });
    activate(tab);
    return tab;
  }
  function openDocTab(title, html, key) {
    let tab = key && S.tabs.find((t) => t.key === key);
    if (tab) { tab.el.innerHTML = html; activate(tab); return tab; }
    tab = createTab({ title, kind: 'doc', html });
    tab.key = key;
    activate(tab);
    return tab;
  }

  async function saveTab(tab = S.active, saveAs = false) {
    if (!tab || tab.kind !== 'code') return false;
    let p = tab.path;
    if (!p || saveAs) {
      p = await api.dialog.saveAs(tab.path || (S.root ? P.join(S.root, tab.title.endsWith('.py') ? tab.title : tab.title.replace(/^Untitled-\d+$/, 'untitled') + '.py') : undefined));
      if (!p) return false;
    }
    const content = tab.editor.getValue();
    try { await api.fs.writeFile(p, content); } catch (e) { toast('Could not save: ' + cleanErr(e), 'error'); return false; }
    const wasPy = tab.lang;
    tab.path = p;
    tab.title = P.base(p);
    tab.saved = content;
    tab.dirty = false;
    const nl = isPy(p) ? 'python' : 'plain';
    if (nl !== wasPy) { tab.lang = nl; tab.editor.lang = nl; tab.editor._render(); }
    renderTabs();
    renderBreadcrumbs();
    persistTabs();
    if (S.root && norm(p).startsWith(norm(S.root))) refreshTree();
    if (window.Git) Git.refresh();
    if (nl === 'python') scheduleCheck(tab, 0);
    return true;
  }
  async function saveAll() { for (const t of S.tabs) if (t.dirty) await saveTab(t); }

  async function closeTab(tab = S.active, force) {
    if (!tab) return;
    if (tab.dirty && !force) {
      const r = await UI.dialog({
        title: `Save changes to ${tab.title}?`, message: 'Your changes will be lost if you don\'t save them.',
        buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't Save", value: 'discard' }, { label: 'Save', value: 'save', primary: true }]
      });
      if (!r || r === 'cancel') return;
      if (r === 'save' && !(await saveTab(tab))) return;
    }
    const i = S.tabs.indexOf(tab);
    S.tabs.splice(i, 1);
    if (tab.editor) tab.editor.destroy(); else tab.el.remove();
    S.problems.delete(tab.id);
    Panel.renderProblems();
    if (S.active === tab) {
      S.active = null;
      const next = S.tabs[i] || S.tabs[i - 1];
      if (next) activate(next);
    }
    renderTabs();
    renderWelcome();
    renderBreadcrumbs();
    Status.render();
    persistTabs();
  }

  function persistTabs() {
    save({ openFiles: S.tabs.filter((t) => t.path && t.kind === 'code').map((t) => t.path), activeFile: S.active && S.active.path });
  }

  function renderTabs() {
    const host = $('#tabs');
    host.innerHTML = S.tabs.map((t) => `
      <div class="tab${t === S.active ? ' active' : ''}${t.dirty ? ' dirty' : ''}" data-id="${t.id}" title="${esc(t.path || t.title)}">
        ${t.kind === 'code' ? fileIcon(t.title, false) : `<span class="fi fi-doc">${t.icon || '◈'}</span>`}
        <span class="tab-title">${esc(t.title)}</span>
        <button class="tab-x" title="Close (Ctrl+W)">${I.close}</button>
      </div>`).join('');
    const act = $('#tab-actions');
    const py = S.active && S.active.kind === 'code' && S.active.lang === 'python';
    act.innerHTML = py ? `<button class="run-btn" id="run-main" title="Run Python File (F5)">${I.play}<span>Run</span></button><button class="icon-btn" id="run-more" title="More run options">${I.chevD}</button>` : '';
    if (py) {
      $('#run-main').onclick = () => runFile();
      $('#run-more').onclick = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        UI.menu(r.left - 180, r.bottom + 4, [
          { label: 'Run Python File', key: 'F5', run: runFile },
          { label: 'Run Selection / Line', key: 'Shift+Enter', run: runSelection },
          { label: 'Run in New Terminal', run: () => runFile(true) },
          { sep: true },
          { label: 'Check Syntax', key: 'Ctrl+Shift+L', run: () => checkActive(true) },
          { label: 'Compile to .pyc', key: 'Ctrl+Shift+B', run: compileActive },
          { label: 'Build Standalone .exe', run: buildExe },
          { sep: true },
          { label: '✨ Explain File with AI', run: () => window.AI && AI.quick('explain') },
          { label: '✨ Find Bugs with AI', run: () => window.AI && AI.quick('bugs') }
        ]);
      };
    }
  }
  function setupTabEvents() {
    const host = $('#tabs');
    host.addEventListener('mousedown', (e) => {
      const el = e.target.closest('.tab');
      if (!el) return;
      const tab = S.tabs.find((t) => t.id === el.dataset.id);
      if (e.button === 1) { e.preventDefault(); closeTab(tab); return; }
      if (e.target.closest('.tab-x')) return;
      if (e.button === 0) activate(tab);
    });
    host.addEventListener('click', (e) => {
      if (!e.target.closest('.tab-x')) return;
      const el = e.target.closest('.tab');
      closeTab(S.tabs.find((t) => t.id === el.dataset.id));
    });
    host.addEventListener('contextmenu', (e) => {
      const el = e.target.closest('.tab');
      if (!el) return;
      e.preventDefault();
      const tab = S.tabs.find((t) => t.id === el.dataset.id);
      UI.menu(e.clientX, e.clientY, [
        { label: 'Close', key: 'Ctrl+W', run: () => closeTab(tab) },
        { label: 'Close Others', run: async () => { for (const t of S.tabs.filter((x) => x !== tab)) await closeTab(t); } },
        { label: 'Close All', run: async () => { for (const t of [...S.tabs]) await closeTab(t); } },
        { sep: true },
        tab.path ? { label: 'Copy Path', run: () => navigator.clipboard.writeText(tab.path) } : null,
        tab.path ? { label: 'Reveal in Explorer', run: () => api.reveal(tab.path) } : null
      ]);
    });
    host.addEventListener('wheel', (e) => { if (e.deltaY) { host.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  }

  function renderBreadcrumbs() {
    const bc = $('#breadcrumbs');
    const t = S.active;
    if (!t) { bc.innerHTML = ''; bc.classList.add('hidden'); return; }
    bc.classList.remove('hidden');
    const rel = t.path ? P.rel(S.root, t.path) : t.title;
    const parts = rel.split(/[\\/]/);
    bc.innerHTML = parts.map((p, i) => `<span class="${i === parts.length - 1 ? 'bc-last' : ''}">${i === parts.length - 1 && t.kind === 'code' ? fileIcon(p, false) : ''}${esc(p)}</span>`).join(`<span class="bc-sep">${I.chevR}</span>`);
  }

  function renderWelcome() {
    const w = $('#welcome');
    w.classList.toggle('hidden', S.tabs.length > 0);
    if (S.tabs.length) return;
    const recent = (S.settings.recent || []).slice(0, 5);
    w.innerHTML = `
      <div class="wl-sun"></div><div class="wl-grid"></div>
      <div class="wl-inner">
        <div class="wl-logo">SYNTHWAVE<span>IDE</span></div>
        <div class="wl-tag">Python · Terminal · Git · AI Agents</div>
        <div class="wl-cols">
          <div class="wl-col">
            <h3>Start</h3>
            <a data-a="new">${I.newFile}<span>New Python File</span></a>
            <a data-a="open">${I.files}<span>Open File…</span></a>
            <a data-a="folder">${I.folder}<span>Open Folder…</span></a>
            <a data-a="clone">${I.github}<span>Clone Git Repository…</span></a>
            <a data-a="ai">${I.sparkle}<span>Set Up AI Agents</span></a>
          </div>
          <div class="wl-col">
            <h3>Recent</h3>
            ${recent.length ? recent.map((r) => `<a data-r="${esc(r)}">${I.folder}<span>${esc(P.base(r))}</span><em>${esc(P.dir(r))}</em></a>`).join('') : '<p class="muted small">No recent folders</p>'}
          </div>
        </div>
        <div class="wl-keys">
          <span><kbd>F5</kbd> Run</span><span><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>P</kbd> Commands</span><span><kbd>Ctrl</kbd><kbd>P</kbd> Go to File</span><span><kbd>Ctrl</kbd><kbd>\`</kbd> Terminal</span>
        </div>
      </div>`;
    w.onclick = (e) => {
      const a = e.target.closest('a');
      if (!a) return;
      if (a.dataset.r) return openFolder(a.dataset.r);
      ({ new: () => newFile(), open: openFileDialog, folder: openFolderDialog, clone: () => window.Git && Git.clone(), ai: () => { setAIOpen(true); if (window.AI) AI.showKeyGuide(); } })[a.dataset.a]();
    };
  }

  function editorMenu(e, tab) {
    const ed = tab.editor;
    const sel = ed.getSelectedText();
    UI.menu(e.clientX, e.clientY, [
      tab.lang === 'python' ? { label: 'Run Python File', key: 'F5', run: runFile } : null,
      tab.lang === 'python' ? { label: sel ? 'Run Selection' : 'Run Current Line', key: 'Shift+Enter', run: runSelection } : null,
      tab.lang === 'python' ? { sep: true } : null,
      { label: '✨ Explain with AI', run: () => window.AI && AI.quick('explain', sel) },
      { label: '✨ Fix / Improve with AI', run: () => window.AI && AI.quick('fix', sel) },
      { label: '✨ Add Docstrings with AI', run: () => window.AI && AI.quick('docs', sel) },
      { label: '✨ Write Tests with AI', run: () => window.AI && AI.quick('tests', sel) },
      { sep: true },
      { label: 'Cut', key: 'Ctrl+X', run: () => { ed.focus(); document.execCommand('cut'); } },
      { label: 'Copy', key: 'Ctrl+C', run: () => { ed.focus(); document.execCommand('copy'); } },
      { label: 'Paste', key: 'Ctrl+V', run: () => pasteIntoEditor() },
      { sep: true },
      { label: 'Toggle Line Comment', key: 'Ctrl+/', run: () => ed._toggleComment() },
      { label: 'Find', key: 'Ctrl+F', run: () => ed.openFind(false) },
      { label: 'Replace', key: 'Ctrl+H', run: () => ed.openFind(true) }
    ]);
  }
  async function pasteIntoEditor() {
    const t = S.active;
    if (!t || !t.editor) return;
    try { const text = await navigator.clipboard.readText(); t.editor.insertText(text); } catch { t.editor.focus(); document.execCommand('paste'); }
  }
  async function goToLine() {
    const t = S.active;
    if (!t || !t.editor) return;
    const v = await UI.input({ title: 'Go to Line', placeholder: `line[:column]  (1 – ${t.editor.lineCount})` });
    if (!v) return;
    const [l, c] = v.split(':').map((x) => parseInt(x, 10));
    if (l) t.editor.gotoLine(l, c || 1);
  }
  function zoom(d) {
    const fs = Math.min(28, Math.max(10, (S.settings.fontSize || 14) + d));
    save({ fontSize: fs });
    applyAppearance();
    renderSettings();
  }
  function toggleSidebar() {
    const sb = $('#sidebar');
    const hide = !sb.classList.contains('hidden');
    sb.classList.toggle('hidden', hide);
    $('#sash-left').classList.toggle('hidden', hide);
    relayout();
  }
  function toggleTerminal() {
    if (S.panelOpen && Panel.current === 'terminal') { setPanelOpen(false); return; }
    setPanelOpen(true);
    Panel.show('terminal');
    if (!Terminals.list.length) Terminals.create();
    Terminals.active && Terminals.active.focus();
  }

  // =====================================================================
  // Python: detection, checking, running, compiling
  // =====================================================================
  async function detectPython() {
    S.python = await api.py.detect(S.settings.pythonPath || null);
    Status.render();
    renderSettings();
    if (!S.python) {
      toast('Python 3 was not found. Install it from python.org (tick "Add python.exe to PATH") or set the interpreter path in Settings.', 'warn', {
        sticky: true,
        actions: [{ label: 'Download Python', primary: true, run: () => api.openExternal('https://www.python.org/downloads/') }, { label: 'Settings', run: () => showView('settings') }]
      });
    }
    for (const t of S.tabs) if (t.lang === 'python') scheduleCheck(t, 0);
  }
  async function selectInterpreter() {
    const it = await UI.pick({
      title: 'Select Python Interpreter',
      items: [
        { label: 'Auto-detect', detail: IS_WIN ? 'py -3 / python on PATH' : 'python3 on PATH', value: '' },
        { label: 'Enter interpreter path…', detail: 'e.g. C:\\Python312\\python.exe or .venv\\Scripts\\python.exe', value: '__enter' },
        ...(S.root ? [{ label: 'Use project virtual environment (.venv)', detail: P.join(S.root, '.venv', IS_WIN ? 'Scripts\\python.exe' : 'bin/python'), value: P.join(S.root, '.venv', IS_WIN ? 'Scripts\\python.exe' : 'bin/python') }] : [])
      ]
    });
    if (!it) return;
    let v = it.value;
    if (v === '__enter') { v = await UI.input({ title: 'Python interpreter path', value: S.settings.pythonPath || '' }); if (v == null) return; }
    await save({ pythonPath: v.trim() });
    await detectPython();
    if (S.python) toast(`Using Python ${S.python.version}`, 'success');
  }

  const checkTimers = new Map();
  function scheduleCheck(tab, ms = 700) {
    if (tab.lang !== 'python') return;
    clearTimeout(checkTimers.get(tab.id));
    checkTimers.set(tab.id, setTimeout(() => checkTab(tab), ms));
  }
  async function checkTab(tab, announce) {
    if (!S.python || !tab.editor || !S.tabs.includes(tab)) return null;
    const r = await api.py.check({ content: tab.editor.getValue(), python: S.python });
    if (!r.ok) return null;
    S.linter = r.linter;
    tab.editor.setMarkers(r.markers);
    S.problems.set(tab.id, { tab, markers: r.markers });
    Panel.renderProblems();
    Status.render();
    if (announce) {
      const errs = r.markers.filter((m) => m.sev === 'error');
      if (!errs.length) toast(r.markers.length ? `No syntax errors · ${r.markers.length} warning(s)` : 'No problems found ✓', 'success');
      else { toast(errs[0].msg + ` (line ${errs[0].line})`, 'error'); Panel.show('problems'); setPanelOpen(true); }
    }
    return r.markers;
  }
  function checkActive(announce) { if (S.active && S.active.lang === 'python') return checkTab(S.active, announce); }

  async function ensureRunnable() {
    const tab = S.active;
    if (!tab || tab.kind !== 'code') { toast('Open a Python file to run it.', 'warn'); return null; }
    if (!S.python) { await detectPython(); if (!S.python) return null; }
    if (tab.dirty || !tab.path) { if (!(await saveTab(tab))) return null; }
    return tab;
  }
  async function runFile(newTerm) {
    const tab = await ensureRunnable();
    if (!tab) return;
    setPanelOpen(true);
    Panel.show('terminal');
    const term = Terminals.forRun(newTerm);
    term.run(S.python.command, [...S.python.args, '-u', tab.path], P.dir(tab.path), { label: `${P.base(tab.path)}`, file: tab.path });
  }
  async function runSelection() {
    const tab = S.active;
    if (!tab || !tab.editor) return;
    if (!S.python) { await detectPython(); if (!S.python) return; }
    let code = tab.editor.getSelectedText();
    if (!code.trim()) {
      const c = tab.editor.getCursor();
      code = tab.editor.getValue().split('\n')[c.line - 1] || '';
    }
    code = dedent(code);
    if (!code.trim()) return;
    setPanelOpen(true);
    Panel.show('terminal');
    const term = Terminals.forRun();
    term.run(S.python.command, [...S.python.args, '-u', '-c', code], tab.path ? P.dir(tab.path) : (S.root || S.info.home), { label: 'selection' });
  }
  function runCode(code) {
    if (!S.python) return toast('Python not found.', 'error');
    setPanelOpen(true);
    Panel.show('terminal');
    Terminals.forRun().run(S.python.command, [...S.python.args, '-u', '-c', code], S.root || S.info.home, { label: 'AI snippet' });
  }
  function dedent(code) {
    const lines = code.replace(/\r/g, '').split('\n');
    const ind = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
    return lines.map((l) => l.slice(Number.isFinite(ind) ? ind : 0)).join('\n');
  }
  async function compileActive() {
    const tab = await ensureRunnable();
    if (!tab) return;
    const markers = await checkTab(tab);
    if (markers && markers.some((m) => m.sev === 'error')) { toast('Fix syntax errors before compiling.', 'error'); Panel.show('problems'); setPanelOpen(true); return; }
    setPanelOpen(true); Panel.show('terminal');
    const script = 'import py_compile,sys\np=py_compile.compile(sys.argv[1],doraise=True)\nprint("Compiled successfully ->",p)';
    Terminals.forRun().run(S.python.command, [...S.python.args, '-c', script, tab.path], P.dir(tab.path), { label: 'py_compile ' + P.base(tab.path) });
  }
  async function buildExe() {
    const tab = await ensureRunnable();
    if (!tab) return;
    const ok = await UI.dialog({
      title: 'Build standalone .exe',
      message: `Package ${P.base(tab.path)} into a single executable with PyInstaller. The result will be placed in a "dist" folder next to your script.\n\nPyInstaller must be installed (pip install pyinstaller).`,
      buttons: [{ label: 'Cancel', value: false }, { label: 'Install PyInstaller', value: 'install' }, { label: 'Build', value: true, primary: true }]
    });
    if (!ok) return;
    setPanelOpen(true); Panel.show('terminal');
    const term = Terminals.forRun();
    if (ok === 'install') return term.run(S.python.command, [...S.python.args, '-m', 'pip', 'install', '--upgrade', 'pyinstaller'], P.dir(tab.path), { label: 'pip install pyinstaller' });
    term.run(S.python.command, [...S.python.args, '-m', 'PyInstaller', '--onefile', '--noconfirm', '--clean', tab.path], P.dir(tab.path), { label: 'PyInstaller ' + P.base(tab.path) });
  }
  async function pipInstall(pkg) {
    if (!S.python) return toast('Python not found.', 'error');
    pkg = pkg || await UI.input({ title: 'Install Python package', placeholder: 'e.g. requests numpy', hint: 'Runs: python -m pip install <packages>' });
    if (!pkg) return;
    setPanelOpen(true); Panel.show('terminal');
    Terminals.forRun().run(S.python.command, [...S.python.args, '-m', 'pip', 'install', ...pkg.split(/\s+/).filter(Boolean)], S.root || S.info.home, { label: 'pip install ' + pkg });
  }

  // =====================================================================
  // Terminal
  // =====================================================================
  const ANSI = ['#1b2650', '#fe4450', '#72f1b8', '#fede5d', '#5ea1ff', '#ff7edb', '#36f9f6', '#d6defc'];
  const ANSI_BRIGHT = ['#5b6699', '#ff6b81', '#9effd1', '#fff0a0', '#8cc0ff', '#ffa6e9', '#8dfffd', '#ffffff'];
  let termSeq = 0;

  class Term {
    constructor(name, cwd) {
      this.id = 'term' + (++termSeq);
      this.name = name || (IS_WIN ? (S.settings.shell === 'cmd' ? 'cmd' : S.settings.shell === 'bash' ? 'bash' : 'powershell') : 'bash');
      this.cwd = cwd || S.root || S.info.home;
      this.hist = []; this.hi = -1;
      this.proc = null;
      this.style = {};
      this.el = h('div', 'term');
      this.el.style.fontSize = (S.settings.fontSize - 1) + 'px';
      this.out = h('div', 'term-out');
      this.lineEl = h('div', 'term-inputline');
      this.promptEl = h('span', 'term-prompt');
      this.input = h('input', 'term-input');
      this.input.spellcheck = false;
      this.input.autocomplete = 'off';
      this.lineEl.append(this.promptEl, this.input);
      this.out.appendChild(this.lineEl);
      this.el.appendChild(this.out);
      this.cur = null;
      this._bind();
      this.updatePrompt();
      this.write(`\x1b[95mSynthwave IDE Terminal\x1b[0m — \x1b[90mtype commands below. Use \x1b[96mpython -i\x1b[90m for an interactive REPL. Ctrl+C stops a running program.\x1b[0m\n`);
    }
    _bind() {
      this.el.addEventListener('mouseup', () => { if (!String(window.getSelection())) this.focus(); });
      this.input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const v = this.input.value;
          this.input.value = '';
          if (this.proc) {
            this.write(v + '\n', 'echo');
            api.proc.write(this.proc, v + '\n');
          } else this.exec(v);
        } else if (e.key === 'ArrowUp') {
          if (!this.hist.length) return;
          e.preventDefault();
          this.hi = this.hi < 0 ? this.hist.length - 1 : Math.max(0, this.hi - 1);
          this.input.value = this.hist[this.hi];
        } else if (e.key === 'ArrowDown') {
          if (this.hi < 0) return;
          e.preventDefault();
          this.hi++;
          if (this.hi >= this.hist.length) { this.hi = -1; this.input.value = ''; } else this.input.value = this.hist[this.hi];
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && this.input.selectionEnd === this.input.selectionStart && !String(window.getSelection())) {
          e.preventDefault();
          if (this.proc) { this.write('^C\n', 'echo'); this.kill(); } else { this.write(this.promptText() + ' ' + this.input.value + '^C\n', 'echo'); this.input.value = ''; }
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
          e.preventDefault(); this.clear();
        } else if (e.key === 'Tab') {
          e.preventDefault(); this.complete();
        }
      });
    }
    promptText() { return IS_WIN && this.name !== 'bash' ? (this.name === 'cmd' ? `${this.cwd}>` : `PS ${this.cwd}>`) : `${P.base(this.cwd) || '/'} $`; }
    updatePrompt() {
      this.promptEl.textContent = this.proc ? '' : this.promptText();
      this.lineEl.classList.toggle('running', !!this.proc);
      this.input.placeholder = this.proc ? 'program input…' : '';
    }
    setCwd(p) { this.cwd = p; this.updatePrompt(); }
    focus() { this.input.focus({ preventScroll: true }); }
    clear() {
      this.out.innerHTML = '';
      this.out.appendChild(this.lineEl);
      this.cur = null;
      this.focus();
    }
    atBottom() { return this.out.scrollHeight - this.out.scrollTop - this.out.clientHeight < 30; }
    newLine() {
      this.cur = h('div', 'tl');
      this.out.insertBefore(this.cur, this.lineEl);
      return this.cur;
    }
    finishLine() {
      if (!this.cur) return;
      const txt = this.cur.textContent;
      const m = txt.match(/File "([^"]+)", line (\d+)/);
      if (m && !/^<|frozen|site-packages|lib[\\/]python/i.test(m[1])) {
        this.cur.classList.add('tl-link');
        this.cur.title = 'Click to open';
        this.cur.onclick = () => openFile(m[1], +m[2]);
      }
      if (/^\w*(Error|Exception)\b.*:|^Traceback \(most recent call last\)/.test(txt)) this.sawError = true;
      this.cur = null;
    }
    write(text, cls) {
      const stick = this.atBottom();
      text = text.replace(/\r\n/g, '\n');
      const re = /\x1b\[([\d;?]*)([A-Za-z])|\x1b\][^\x07]*\x07|\n|\r/g;
      let last = 0, m;
      const emit = (s) => {
        if (!s) return;
        const line = this.cur || this.newLine();
        const span = document.createElement('span');
        span.textContent = s;
        if (cls) span.className = 't-' + cls;
        const st = this.style;
        if (st.fg) span.style.color = st.fg;
        if (st.bold) span.style.fontWeight = '700';
        if (st.dim) span.style.opacity = '.65';
        if (st.italic) span.style.fontStyle = 'italic';
        line.appendChild(span);
      };
      while ((m = re.exec(text))) {
        emit(text.slice(last, m.index));
        last = re.lastIndex;
        if (m[0] === '\n') { if (!this.cur) this.newLine(); this.finishLine(); }
        else if (m[0] === '\r') { if (this.cur) this.cur.textContent = ''; }
        else if (m[2] === 'm') this.sgr(m[1]);
        else if (m[2] === 'J' && m[1] === '2') this.clear();
      }
      emit(text.slice(last));
      const lines = this.out.children;
      while (lines.length > 6000) this.out.removeChild(lines[0]);
      if (stick) this.out.scrollTop = this.out.scrollHeight;
    }
    sgr(codes) {
      const parts = (codes || '0').split(';').map(Number);
      for (let i = 0; i < parts.length; i++) {
        const c = parts[i];
        if (c === 0) this.style = {};
        else if (c === 1) this.style.bold = true;
        else if (c === 2) this.style.dim = true;
        else if (c === 3) this.style.italic = true;
        else if (c === 22) { this.style.bold = false; this.style.dim = false; }
        else if (c >= 30 && c <= 37) this.style.fg = ANSI[c - 30];
        else if (c >= 90 && c <= 97) this.style.fg = ANSI_BRIGHT[c - 90];
        else if (c === 39) this.style.fg = null;
        else if (c === 38 && parts[i + 1] === 2) { this.style.fg = `rgb(${parts[i + 2]},${parts[i + 3]},${parts[i + 4]})`; i += 4; }
        else if (c === 38 && parts[i + 1] === 5) { i += 2; }
      }
    }
    async exec(cmdRaw) {
      const cmd = cmdRaw.trim();
      this.write(this.promptText() + ' ', 'prompt');
      this.write(cmdRaw + '\n', 'cmd');
      if (!cmd) return;
      if (this.hist[this.hist.length - 1] !== cmd) this.hist.push(cmd);
      this.hi = -1;
      if (/^(cls|clear)$/i.test(cmd)) return this.clear();
      const cd = cmd.match(/^(cd|chdir|Set-Location|sl)(?:\s+(.*))?$/i) || cmd.match(/^(cd)(\.\.)$/i);
      if (cd) {
        try { this.setCwd(await api.proc.cd(this.cwd, cd[2] || '')); } catch (e) { this.write(cleanErr(e) + '\n', 'err'); }
        return;
      }
      if (/^exit$/i.test(cmd)) { Terminals.remove(this); return; }
      let shellCmd = cmd;
      if (/^(python3?|py)(\s+-3)?$/i.test(cmd)) { shellCmd = cmd + ' -i -u'; this.write('(starting interactive Python — type exit() to quit)\n', 'dim'); }
      this.start({ shellCmd, cwd: this.cwd });
    }
    async start(opts, meta = {}) {
      const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      this.proc = id;
      this.meta = meta;
      this.sawError = false;
      this.started = Date.now();
      Terminals.byProc.set(id, this);
      this.updatePrompt();
      Terminals.renderList();
      const r = await api.proc.start({ id, ...opts });
      if (!r.ok) { this.write((r.error || 'Failed to start process') + '\n', 'err'); this.onExit(-1); }
    }
    run(command, args, cwd, meta = {}) {
      if (this.proc) { toast('A program is already running in this terminal.', 'warn'); return; }
      this.cwd = cwd || this.cwd;
      this.runMark = this.out.querySelectorAll('.tl').length;
      const shown = [command, ...args.map((a) => (/\s/.test(a) ? `"${a.length > 60 ? a.slice(0, 57) + '…' : a}"` : a))].join(' ').replace(/\n/g, '⏎');
      this.write(`\x1b[95m▶\x1b[0m \x1b[96m${meta.label || 'run'}\x1b[0m  \x1b[90m${shown}\x1b[0m\n`);
      this.start({ command, args, cwd: this.cwd }, meta);
      Status.render();
    }
    onData(data, err) { this.write(data, err ? 'stderr' : null); }
    onExit(code) {
      if (this.cur) this.finishLine();
      Terminals.byProc.delete(this.proc);
      const meta = this.meta || {};
      this.proc = null;
      this.style = {};
      const secs = ((Date.now() - this.started) / 1000).toFixed(2);
      if (meta.label) {
        const ok = code === 0;
        this.write(`\x1b[${ok ? '92' : '91'}m${ok ? '✔' : '✖'} Process exited with code ${code}\x1b[90m  (${secs}s)\x1b[0m\n`);
        if (!ok && this.sawError && window.AI) {
          const line = this.newLine();
          const b = h('button', 'btn btn-sm btn-ai', `${I.sparkle}<span>Fix this error with AI</span>`);
          const outText = [...this.out.querySelectorAll('.tl')].slice((this.runMark || 0) + 1, -1).slice(-60).map((l) => l.textContent).join('\n');
          b.onclick = () => AI.fixError(meta.file, outText);
          line.appendChild(b);
          this.finishLine();
        }
      }
      this.updatePrompt();
      Terminals.renderList();
      Status.render();
      if (this.out.scrollHeight - this.out.scrollTop - this.out.clientHeight < 200) this.out.scrollTop = this.out.scrollHeight;
    }
    kill() { if (this.proc) api.proc.kill(this.proc); }
    async complete() {
      const v = this.input.value;
      const m = v.match(/(\S*)$/);
      const frag = m[1].replace(/^["']/, '');
      const dirPart = frag.includes('/') || frag.includes('\\') ? frag.slice(0, Math.max(frag.lastIndexOf('/'), frag.lastIndexOf('\\')) + 1) : '';
      const base = frag.slice(dirPart.length).toLowerCase();
      let dir;
      try { dir = await api.proc.cd(this.cwd, dirPart || '.'); } catch { return; }
      let items;
      try { items = await api.fs.readDir(dir); } catch { return; }
      const hits = items.filter((i) => i.name.toLowerCase().startsWith(base));
      if (hits.length === 1) {
        const name = hits[0].name + (hits[0].dir ? SEP : '');
        const rep = dirPart + (/\s/.test(name) ? `"${name}"` : name);
        this.input.value = v.slice(0, v.length - m[1].length) + rep;
      } else if (hits.length > 1) {
        this.write(this.promptText() + ' ' + v + '\n', 'echo');
        this.write(hits.map((x) => x.name + (x.dir ? SEP : '')).join('   ') + '\n', 'dim');
      }
    }
  }

  const Terminals = {
    list: [], active: null, byProc: new Map(),
    init() {
      api.on('proc:data', ({ id, data, err }) => { const t = this.byProc.get(id); if (t) t.onData(data, err); });
      api.on('proc:exit', ({ id, code }) => { const t = this.byProc.get(id); if (t) t.onExit(code); });
    },
    create(name, cwd) {
      const t = new Term(name, cwd);
      this.list.push(t);
      $('#term-host').appendChild(t.el);
      this.select(t);
      return t;
    },
    select(t) {
      this.active = t;
      for (const x of this.list) x.el.classList.toggle('active', x === t);
      this.renderList();
      setTimeout(() => t.focus(), 0);
    },
    remove(t) {
      t.kill();
      t.el.remove();
      this.list = this.list.filter((x) => x !== t);
      if (this.active === t) this.active = this.list[this.list.length - 1] || null;
      if (this.active) this.select(this.active); else this.renderList();
    },
    forRun(forceNew) {
      if (!forceNew && this.active && !this.active.proc) { this.select(this.active); return this.active; }
      const idle = !forceNew && this.list.find((t) => !t.proc);
      if (idle) { this.select(idle); return idle; }
      return this.create('python');
    },
    stopRun() {
      const t = this.list.find((x) => x.proc && x.meta && x.meta.label) || this.list.find((x) => x.proc);
      if (t) t.kill(); else toast('Nothing is running.');
    },
    renderList() {
      const host = $('#term-list');
      host.classList.toggle('hidden', this.list.length < 2);
      host.innerHTML = this.list.map((t, i) => `<div class="tlist-item${t === this.active ? ' active' : ''}" data-i="${i}">${I.terminal}<span>${esc(t.name)}${t.proc ? ' <i class="dot-run"></i>' : ''}</span><button class="tlist-x" title="Kill Terminal">${I.trash}</button></div>`).join('');
      host.onclick = (e) => {
        const it = e.target.closest('.tlist-item');
        if (!it) return;
        const t = this.list[+it.dataset.i];
        if (e.target.closest('.tlist-x')) this.remove(t); else this.select(t);
      };
      Panel.renderActions();
    }
  };

  // =====================================================================
  // Panel: problems / output / terminal
  // =====================================================================
  const Panel = {
    current: 'terminal',
    init() {
      $('#panel .panel-tabs').addEventListener('click', (e) => {
        const b = e.target.closest('[data-ptab]');
        if (b) this.show(b.dataset.ptab);
      });
      $('#p-problems').addEventListener('click', (e) => {
        const r = e.target.closest('.prob');
        if (!r) return;
        const entry = [...S.problems.values()].find((x) => x.tab.id === r.dataset.t);
        if (entry) { activate(entry.tab); entry.tab.editor.gotoLine(+r.dataset.l, +r.dataset.c); }
      });
      this.show('terminal');
    },
    show(name) {
      this.current = name;
      $$('#panel [data-ptab]').forEach((b) => b.classList.toggle('active', b.dataset.ptab === name));
      $$('#panel .pview').forEach((v) => v.classList.toggle('active', v.id === 'p-' + name));
      if (name === 'terminal') { if (!Terminals.list.length) Terminals.create(); Terminals.active && Terminals.active.focus(); }
      this.renderActions();
    },
    renderActions() {
      const a = $('#panel-actions');
      const btn = (id, ic, title) => `<button class="icon-btn" id="${id}" title="${title}">${ic}</button>`;
      let html = '';
      if (this.current === 'terminal') {
        const running = Terminals.active && Terminals.active.proc;
        html += running ? btn('pa-stop', I.stop, 'Stop running process (Ctrl+C)') : '';
        html += btn('pa-new', I.plus, 'New Terminal') + btn('pa-clear', I.trash, 'Clear Terminal');
      }
      if (this.current === 'output') html += btn('pa-clear-out', I.trash, 'Clear Output');
      html += btn('pa-max', I.chevUp, 'Maximize Panel') + btn('pa-close', I.close, 'Close Panel (Ctrl+J)');
      a.innerHTML = html;
      const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
      on('pa-stop', () => Terminals.active.kill());
      on('pa-new', () => Terminals.create());
      on('pa-clear', () => Terminals.active && Terminals.active.clear());
      on('pa-clear-out', () => { $('#p-output').innerHTML = ''; });
      on('pa-max', () => { const p = $('#panel'); const max = !p.classList.contains('max'); p.classList.toggle('max', max); relayout(); });
      on('pa-close', () => setPanelOpen(false));
    },
    renderProblems() {
      const host = $('#p-problems');
      let total = 0, errs = 0, warns = 0, html = '';
      for (const { tab, markers } of S.problems.values()) {
        if (!markers.length) continue;
        total += markers.length;
        html += `<div class="prob-file">${fileIcon(tab.title, false)}<span>${esc(tab.title)}</span><span class="muted small">${esc(tab.path ? P.rel(S.root, P.dir(tab.path)) : '')}</span><span class="pill">${markers.length}</span></div>`;
        for (const m of markers) {
          if (m.sev === 'error') errs++; else warns++;
          html += `<div class="prob" data-t="${tab.id}" data-l="${m.line}" data-c="${m.col}"><span class="prob-ic ${m.sev}">${m.sev === 'error' ? '⨯' : '!'}</span><span>${esc(m.msg)}</span><span class="muted small">[Ln ${m.line}, Col ${m.col}]</span></div>`;
        }
      }
      if (!total) html = `<div class="muted pad">No problems have been detected in open files.${S.python && !S.linter ? ' <a href="#" id="install-pyflakes">Install pyflakes</a> to also get warnings for unused imports and undefined names.' : ''}</div>`;
      host.innerHTML = html;
      const lnk = $('#install-pyflakes');
      if (lnk) lnk.onclick = (e) => { e.preventDefault(); pipInstall('pyflakes'); };
      const c = $('#prob-count');
      c.textContent = total;
      c.classList.toggle('hidden', !total);
      S.problemCounts = { errs, warns };
    },
    log(text, kind) {
      const host = $('#p-output');
      const t = new Date().toLocaleTimeString();
      const div = h('div', 'out-line' + (kind ? ' out-' + kind : ''));
      div.innerHTML = `<span class="muted">[${t}]</span> ${esc(text)}`;
      host.appendChild(div);
      while (host.children.length > 3000) host.removeChild(host.firstChild);
      host.scrollTop = host.scrollHeight;
    }
  };

  // =====================================================================
  // Status bar
  // =====================================================================
  const Status = {
    c: { line: 1, col: 1, sel: 0 },
    cursor(c) { this.c = c; const el = $('#sb-cursor'); if (el) el.textContent = `Ln ${c.line}, Col ${c.col}${c.sel ? ` (${c.sel} selected)` : ''}`; },
    render() {
      const sb = $('#statusbar');
      const g = window.Git && Git.state;
      const pc = S.problemCounts || { errs: 0, warns: 0 };
      const running = Terminals.list.some((t) => t.proc);
      const t = S.active;
      const ai = window.AI && AI.statusText ? AI.statusText() : '';
      sb.innerHTML = `
        <div class="sb-left">
          <span class="sb-item sb-remote" id="sb-remote" title="GitHub">${I.github}</span>
          ${g && g.repo ? `<span class="sb-item" id="sb-branch" title="Switch branch">${I.branch}<span>${esc(g.branch || 'HEAD')}${g.changes && g.changes.length ? '*' : ''}</span></span>
          <span class="sb-item" id="sb-sync" title="Synchronize changes">${I.sync}<span>${g.behind || 0}↓ ${g.ahead || 0}↑</span></span>` : ''}
          <span class="sb-item" id="sb-problems" title="Problems"><span class="sb-err">⨯ ${pc.errs}</span><span class="sb-warn">⚠ ${pc.warns}</span></span>
          ${running ? `<span class="sb-item sb-running" id="sb-running" title="Stop (Shift+F5)"><i class="dot-run"></i>Running…</span>` : ''}
        </div>
        <div class="sb-right">
          ${t && t.editor ? `<span class="sb-item" id="sb-cursor" title="Go to Line">Ln ${this.c.line}, Col ${this.c.col}</span><span class="sb-item">Spaces: 4</span><span class="sb-item">UTF-8</span><span class="sb-item">${t.lang === 'python' ? 'Python' : 'Plain Text'}</span>` : ''}
          <span class="sb-item" id="sb-python" title="Select Python Interpreter">${I.python}<span>${S.python ? S.python.version : 'Python not found'}</span></span>
          ${ai ? `<span class="sb-item" id="sb-ai" title="AI provider">${I.sparkle}<span>${esc(ai)}</span></span>` : ''}
        </div>`;
      const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
      on('sb-branch', () => Git.switchBranch());
      on('sb-sync', () => Git.sync());
      on('sb-problems', () => { setPanelOpen(true); Panel.show('problems'); });
      on('sb-python', selectInterpreter);
      on('sb-cursor', goToLine);
      on('sb-running', () => Terminals.stopRun());
      on('sb-ai', () => setAIOpen(true));
      on('sb-remote', () => { showView('git'); });
    }
  };

  // =====================================================================
  // Settings view
  // =====================================================================
  async function renderSettings() {
    const host = $('#settings-body');
    if (!host) return;
    const st = S.settings;
    const hasGh = await api.secrets.has('github');
    host.innerHTML = `
      <div class="set-sec">
        <h4>Appearance</h4>
        <label class="set-row"><span>Editor font size</span><input type="number" id="set-fs" min="10" max="28" value="${st.fontSize}"></label>
        <label class="set-row chk"><input type="checkbox" id="set-glow" ${st.glow ? 'checked' : ''}><span>Neon glow on keywords &amp; functions</span></label>
      </div>
      <div class="set-sec">
        <h4>Python</h4>
        <div class="set-status ${S.python ? 'ok' : 'bad'}">${S.python ? `✓ Python ${esc(S.python.version)} <span class="muted small">${esc(S.python.executable || S.python.command)}</span>` : '✗ Python 3 not found'}</div>
        <label class="set-col"><span>Interpreter path <em class="muted">(blank = auto-detect)</em></span><input id="set-py" spellcheck="false" placeholder="${IS_WIN ? 'C:\\Python312\\python.exe' : '/usr/bin/python3'}" value="${esc(st.pythonPath || '')}"></label>
        <div class="set-btns"><button class="btn btn-sm" id="set-py-detect">Apply &amp; Detect</button>
        <button class="btn btn-sm" id="set-py-flakes">Install pyflakes (lint)</button>
        <button class="btn btn-sm" id="set-py-dl">Get Python</button></div>
      </div>
      <div class="set-sec">
        <h4>Terminal</h4>
        <label class="set-row"><span>Shell</span><select id="set-shell">
          ${IS_WIN ? `<option value="powershell">PowerShell</option><option value="cmd">Command Prompt</option><option value="bash">Git Bash (bash on PATH)</option>` : `<option value="bash">$SHELL</option>`}
        </select></label>
      </div>
      <div class="set-sec">
        <h4>${I.github} GitHub</h4>
        <div class="set-status ${hasGh ? 'ok' : ''}">${hasGh ? `✓ Token saved${window.Git && Git.user ? ` — signed in as <b>@${esc(Git.user.login)}</b>` : ''}` : 'Not signed in'}</div>
        <label class="set-col"><span>Personal access token</span><input id="set-gh" type="password" spellcheck="false" placeholder="${hasGh ? '•••••••• (saved — paste to replace)' : 'ghp_… or github_pat_…'}"></label>
        <div class="set-btns"><button class="btn btn-sm btn-primary" id="set-gh-save">Save Token</button>
        ${hasGh ? '<button class="btn btn-sm" id="set-gh-clear">Sign out</button>' : ''}
        <button class="btn btn-sm" id="set-gh-new">Create token ↗</button></div>
        <p class="muted small">Use a classic token with <b>repo</b> scope (push, pull, clone private repos, publish). Stored encrypted on this PC.</p>
      </div>
      <div class="set-sec" id="set-ai"><h4>${I.sparkle} AI Providers</h4><div id="set-ai-list" class="muted small">Loading…</div></div>`;
    $('#set-shell').value = st.shell || (IS_WIN ? 'powershell' : 'bash');
    $('#set-fs').onchange = (e) => { save({ fontSize: Math.min(28, Math.max(10, +e.target.value || 14)) }); applyAppearance(); };
    $('#set-glow').onchange = (e) => { save({ glow: e.target.checked }); applyAppearance(); };
    $('#set-shell').onchange = (e) => { save({ shell: e.target.value }); Terminals.list.forEach((t) => { t.name = e.target.value === 'cmd' ? 'cmd' : e.target.value; t.updatePrompt(); }); Terminals.renderList(); };
    $('#set-py-detect').onclick = async () => { await save({ pythonPath: $('#set-py').value.trim() }); await detectPython(); toast(S.python ? `Using Python ${S.python.version}` : 'Python not found at that path', S.python ? 'success' : 'error'); };
    $('#set-py-flakes').onclick = () => pipInstall('pyflakes');
    $('#set-py-dl').onclick = () => api.openExternal('https://www.python.org/downloads/');
    $('#set-gh-save').onclick = async () => {
      const v = $('#set-gh').value.trim();
      if (!v) return toast('Paste a token first.', 'warn');
      await api.secrets.set('github', v);
      if (window.Git) await Git.loadUser(true);
      renderSettings();
    };
    const clr = $('#set-gh-clear');
    if (clr) clr.onclick = async () => { await api.secrets.set('github', ''); if (window.Git) { Git.user = null; Git.render(); } renderSettings(); toast('Signed out of GitHub.'); };
    $('#set-gh-new').onclick = () => api.openExternal('https://github.com/settings/tokens/new?scopes=repo,read:user,workflow&description=Synthwave%20IDE');
    if (window.AI) AI.renderSettings($('#set-ai-list'));
  }

  function showShortcuts() {
    const rows = [
      ['F5', 'Run Python file'], ['Shift+Enter', 'Run selection / current line'], ['Shift+F5', 'Stop running program'],
      ['Ctrl+Shift+B', 'Compile to bytecode'], ['Ctrl+Shift+L', 'Check syntax'], ['Ctrl+S', 'Save'], ['Ctrl+N', 'New file'],
      ['Ctrl+O', 'Open file'], ['Ctrl+K O', 'Open folder'], ['Ctrl+P', 'Quick open file'], ['Ctrl+Shift+P', 'Command palette'],
      ['Ctrl+W', 'Close editor'], ['Ctrl+Tab', 'Next editor'], ['Ctrl+F / Ctrl+H', 'Find / Replace'], ['Ctrl+G', 'Go to line'],
      ['Ctrl+/', 'Toggle comment'], ['Alt+↑/↓', 'Move line'], ['Shift+Alt+↑/↓', 'Duplicate line'], ['Ctrl+Shift+K', 'Delete line'],
      ['Ctrl+Space', 'Trigger suggestions'], ['Ctrl+`', 'Toggle terminal'], ['Ctrl+B', 'Toggle sidebar'], ['Ctrl+J', 'Toggle panel'],
      ['Ctrl+Shift+A', 'Toggle AI agents'], ['Ctrl+Shift+G', 'Source control'], ['Ctrl+= / Ctrl+-', 'Font size']
    ];
    openDocTab('Keyboard Shortcuts', `<div class="doc"><h1>Keyboard Shortcuts</h1><table class="kb">${rows.map(([k, d]) => `<tr><td>${k.split(' / ').map((x) => x.split('+').map((p) => `<kbd>${esc(p)}</kbd>`).join('+')).join(' / ')}</td><td>${esc(d)}</td></tr>`).join('')}</table></div>`, 'shortcuts');
  }

  // =====================================================================
  // Command palette / quick open
  // =====================================================================
  function commands() {
    const out = [];
    for (const [menu, items] of MENUS) for (const it of items) if (it) out.push({ label: `${menu}: ${it[0]}`, description: it[1], run: it[2] });
    return out;
  }
  async function palette() {
    const it = await UI.pick({ title: 'Command Palette', placeholder: 'Type a command…', items: commands() });
    if (it) it.run();
  }
  async function quickOpen() {
    if (!S.root) { const it = await UI.pick({ title: 'Open editors', items: S.tabs.map((t) => ({ label: t.title, detail: t.path || '', value: t })) }); if (it) activate(it.value); return; }
    const it = await UI.pick({
      title: 'Go to File', placeholder: 'Search files by name…', matchDetail: true,
      items: async () => (await api.fs.listFiles(S.root)).map((f) => ({ label: P.base(f), detail: P.rel(S.root, P.dir(f)), value: f, icon: fileIcon(f, false) }))
    });
    if (it) openFile(it.value);
  }

  // =====================================================================
  // Keybindings
  // =====================================================================
  let chord = null;
  function onKey(e) {
    const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (document.querySelector('.modal-back')) return;
    if (chord) {
      chord = null;
      if (k === 'o') { e.preventDefault(); return openFolderDialog(); }
    }
    const inEditor = e.target.classList && e.target.classList.contains('ed-input');
    const combos = [
      [ctrl && !e.shiftKey && k === 'k', () => { chord = 'k'; setTimeout(() => (chord = null), 1500); }],
      [ctrl && !e.shiftKey && !e.altKey && k === 's', () => saveTab()],
      [ctrl && e.shiftKey && k === 's', () => saveTab(null, true)],
      [ctrl && e.altKey && k === 's', () => saveAll()],
      [ctrl && !e.shiftKey && k === 'n', () => newFile()],
      [ctrl && !e.shiftKey && k === 'o', () => openFileDialog()],
      [ctrl && !e.shiftKey && k === 'w', () => closeTab()],
      [ctrl && !e.shiftKey && k === 'p', () => quickOpen()],
      [ctrl && e.shiftKey && k === 'p', () => palette()],
      [ctrl && !e.shiftKey && k === 'g', () => goToLine()],
      [ctrl && e.key === 'Tab', () => { if (S.tabs.length > 1) { const i = S.tabs.indexOf(S.active); activate(S.tabs[(i + (e.shiftKey ? -1 : 1) + S.tabs.length) % S.tabs.length]); } }],
      [ctrl && !e.shiftKey && (e.key === '`' || e.code === 'Backquote'), () => toggleTerminal()],
      [ctrl && e.shiftKey && (e.key === '~' || e.code === 'Backquote'), () => { setPanelOpen(true); Panel.show('terminal'); Terminals.create(); }],
      [ctrl && !e.shiftKey && k === 'b', () => toggleSidebar()],
      [ctrl && !e.shiftKey && k === 'j', () => setPanelOpen(!S.panelOpen)],
      [ctrl && e.shiftKey && k === 'e', () => showView('explorer')],
      [ctrl && e.shiftKey && k === 'f', () => showView('search')],
      [ctrl && e.shiftKey && k === 'g', () => showView('git')],
      [ctrl && e.shiftKey && k === 'a', () => setAIOpen(!S.aiOpen)],
      [ctrl && e.shiftKey && k === 'b', () => compileActive()],
      [ctrl && e.shiftKey && k === 'l', () => checkActive(true)],
      [ctrl && e.shiftKey && k === 'i', () => api.win.devtools()],
      [ctrl && !e.shiftKey && k === 'r' && !inEditor, () => api.win.reload()],
      [ctrl && (e.key === '=' || e.key === '+'), () => zoom(1)],
      [ctrl && e.key === '-', () => zoom(-1)],
      [ctrl && e.key === ',', () => showView('settings')],
      [e.key === 'F5' && !e.shiftKey, () => runFile()],
      [e.key === 'F5' && e.shiftKey, () => Terminals.stopRun()],
      [e.shiftKey && e.key === 'Enter' && inEditor && !ctrl, () => runSelection()]
    ];
    for (const [cond, fn] of combos) {
      if (cond) { e.preventDefault(); e.stopPropagation(); fn(); return; }
    }
  }

  // =====================================================================
  // Resizable sashes
  // =====================================================================
  const Sash = {
    init() {
      this.drag('#sash-left', 'x', (dx, s) => { const w = Math.max(170, Math.min(600, s.w + dx)); $('#sidebar').style.width = w + 'px'; return { sidebarW: w }; }, () => ({ w: $('#sidebar').offsetWidth }));
      this.drag('#sash-right', 'x', (dx, s) => { const w = Math.max(280, Math.min(800, s.w - dx)); $('#aipanel').style.width = w + 'px'; return { aiW: w }; }, () => ({ w: $('#aipanel').offsetWidth }));
      this.drag('#sash-panel', 'y', (dy, s) => { const hh = Math.max(90, Math.min(innerHeight - 200, s.h - dy)); $('#panel').style.height = hh + 'px'; return { panelH: hh }; }, () => ({ h: $('#panel').offsetHeight }));
    },
    drag(sel, axis, apply, start) {
      const el = $(sel);
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const s0 = start(), p0 = axis === 'x' ? e.clientX : e.clientY;
        let patch = null;
        document.body.classList.add('dragging-' + axis);
        el.classList.add('drag');
        const mv = (ev) => { patch = apply((axis === 'x' ? ev.clientX : ev.clientY) - p0, s0); relayout(); };
        const up = () => {
          document.removeEventListener('mousemove', mv);
          document.removeEventListener('mouseup', up);
          document.body.classList.remove('dragging-' + axis);
          el.classList.remove('drag');
          if (patch) save(patch);
        };
        document.addEventListener('mousemove', mv);
        document.addEventListener('mouseup', up);
      });
    }
  };

  // =====================================================================
  // Close handling
  // =====================================================================
  async function requestClose() {
    const dirty = S.tabs.filter((t) => t.dirty);
    if (dirty.length) {
      const r = await UI.dialog({
        title: `Save changes to ${dirty.length} file${dirty.length > 1 ? 's' : ''}?`,
        message: dirty.map((t) => t.title).join(', '),
        buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't Save", value: 'discard', danger: true }, { label: 'Save All', value: 'save', primary: true }]
      });
      if (!r || r === 'cancel') return;
      if (r === 'save') { for (const t of dirty) if (!(await saveTab(t))) return; }
    }
    persistTabs();
    api.win.forceClose();
  }

  // =====================================================================
  // Boot
  // =====================================================================
  window.App = {
    S, P, $, $$, Panel, Terminals, Status, api, IS_WIN, SEP, cleanErr, norm,
    openFile, openFolder, openFolderDialog, newFile, saveTab, activate, openDocTab, refreshTree, showView, setAIOpen,
    runCode, runFile, pipInstall, renderSettings, fileIcon, setPanelOpen, debounce, save
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('DOMContentLoaded', () => {
    setupTreeEvents();
    setupTabEvents();
    setupSearch();
    init().catch((e) => { console.error(e); toast('Startup error: ' + cleanErr(e), 'error'); });
  });
})();
