/* Source control view: git status/stage/commit/push/pull/branches + GitHub clone & publish. */
(function () {
  'use strict';
  const { h, esc, toast } = UI;
  const A = () => window.App;

  const Git = {
    state: { repo: false, branch: '', upstream: '', ahead: 0, behind: 0, changes: [], top: null },
    available: null,
    user: null,
    busy: false,

    async init() {
      this.render();
      await this.loadUser(false);
    },

    async run(args, opts = {}) {
      const { S, api, Panel } = A();
      const cwd = opts.cwd || S.root;
      const r = await api.git.run({ cwd, args, auth: !!opts.auth });
      if (!opts.quiet) {
        Panel.log('git ' + args.join(' '), r.ok ? null : 'err');
        const out = (r.stdout + '\n' + r.stderr).trim();
        if (out && !opts.silentOutput) Panel.log(out.slice(0, 4000), r.ok ? 'dim' : 'err');
      }
      return r;
    },

    async loadUser(announce) {
      const { api } = A();
      if (!(await api.secrets.has('github'))) { this.user = null; this.render(); return; }
      const r = await api.gh.api({ path: '/user' });
      if (r.ok) {
        this.user = r.data;
        if (announce) toast(`Signed in to GitHub as @${r.data.login}`, 'success');
      } else {
        this.user = null;
        if (announce) toast('GitHub token rejected: ' + ((r.data && r.data.message) || r.status), 'error');
      }
      this.render();
      A().Status.render();
    },

    async signIn() {
      const { api } = A();
      const tok = await UI.input({
        title: 'Sign in to GitHub', password: true, placeholder: 'Paste a personal access token (classic, "repo" scope)',
        hint: 'Create one at github.com → Settings → Developer settings → Personal access tokens. Press Enter to save.'
      });
      if (tok == null) return;
      if (!tok.trim()) { api.openExternal('https://github.com/settings/tokens/new?scopes=repo,read:user,workflow&description=Synthwave%20IDE'); return; }
      await api.secrets.set('github', tok.trim());
      await this.loadUser(true);
      A().renderSettings();
    },

    async refresh() {
      const { S } = A();
      if (this._refreshing) { this._again = true; return; }
      this._refreshing = true;
      try {
        if (this.available === null) {
          const v = await A().api.git.run({ cwd: S.root || undefined, args: ['--version'] });
          this.available = v.ok;
        }
        const st = this.state = { repo: false, branch: '', upstream: '', ahead: 0, behind: 0, changes: [], top: null };
        S.gitDeco = new Map();
        if (S.root && this.available) {
          const top = await this.run(['rev-parse', '--show-toplevel'], { quiet: true });
          if (top.ok) {
            st.repo = true;
            st.top = top.stdout.trim().replace(/\//g, A().IS_WIN ? '\\' : '/');
            const r = await this.run(['status', '--porcelain=v1', '-b', '-z', '-uall'], { quiet: true });
            if (r.ok) this.parse(r.stdout);
            const rem = await this.run(['remote', '-v'], { quiet: true });
            st.remotes = rem.stdout.split('\n').filter(Boolean).map((l) => l.split(/\s+/)).filter((p) => p[2] === '(fetch)').map((p) => ({ name: p[0], url: p[1] }));
            const log = await this.run(['log', '-n', '15', '--pretty=format:%h%x1f%s%x1f%an%x1f%cr'], { quiet: true });
            st.log = log.ok ? log.stdout.split('\n').filter(Boolean).map((l) => { const [hash, msg, author, when] = l.split('\x1f'); return { hash, msg, author, when }; }) : [];
            for (const c of st.changes) {
              const code = c.untracked ? 'U' : (c.x === 'A' ? 'A' : (c.x === 'D' || c.y === 'D') ? 'D' : 'M');
              S.gitDeco.set(A().norm(c.abs), code);
            }
          }
        }
      } finally {
        this._refreshing = false;
      }
      this.render();
      A().Status.render();
      A().refreshTree();
      if (this._again) { this._again = false; this.refresh(); }
    },

    parse(out) {
      const st = this.state;
      const parts = out.split('\0');
      const head = parts[0] || '';
      if (head.startsWith('## ')) {
        let hd = head.slice(3);
        const br = hd.match(/\[(.*)\]$/);
        if (br) {
          const a = br[1].match(/ahead (\d+)/), b = br[1].match(/behind (\d+)/);
          st.ahead = a ? +a[1] : 0; st.behind = b ? +b[1] : 0;
          hd = hd.slice(0, br.index).trim();
        }
        hd = hd.replace(/^No commits yet on /, '').replace(/^Initial commit on /, '');
        const [branch, upstream] = hd.split('...');
        st.branch = branch === 'HEAD (no branch)' ? 'detached' : branch;
        st.upstream = upstream || '';
      }
      const sep = A().IS_WIN ? '\\' : '/';
      for (let i = 1; i < parts.length; i++) {
        const e = parts[i];
        if (!e || e.length < 4) continue;
        const x = e[0], y = e[1], file = e.slice(3);
        if (x === 'R' || x === 'C') i++;
        const abs = st.top + sep + file.replace(/\//g, sep);
        st.changes.push({
          x, y, file, abs,
          untracked: x === '?',
          staged: x !== ' ' && x !== '?',
          unstaged: y !== ' ' || x === '?'
        });
      }
    },

    render() {
      const host = document.getElementById('git-body');
      if (!host) return;
      const { S, IS_WIN } = A();
      const st = this.state;
      const badge = document.getElementById('git-badge');
      if (badge) { badge.textContent = st.changes.length > 99 ? '99+' : st.changes.length; badge.classList.toggle('hidden', !st.changes.length); }
      const userHtml = this.user
        ? `<div class="gh-user"><img src="${esc(this.user.avatar_url)}" alt=""><div><b>${esc(this.user.name || this.user.login)}</b><span class="muted small">@${esc(this.user.login)}</span></div><button class="btn btn-sm" data-a="publish">Publish</button></div>`
        : `<div class="gh-signin"><button class="btn btn-block" data-a="signin">${I.github}<span>Sign in to GitHub</span></button></div>`;

      if (this.available === false) {
        host.innerHTML = `<div class="empty-state"><p><b>Git is not installed</b> or not on your PATH.</p><p class="muted small">Install Git for Windows, then restart Synthwave IDE.</p><button class="btn btn-primary btn-block" data-a="dlgit">Download Git</button></div>`;
        return this.bind(host);
      }
      if (!S.root) {
        host.innerHTML = `<div class="empty-state"><p>Open a folder that contains a Git repository, or clone one from GitHub.</p>
          <button class="btn btn-primary btn-block" data-a="open">Open Folder</button>
          <button class="btn btn-block" data-a="clone">${I.github}<span>Clone Repository</span></button></div>${userHtml}`;
        return this.bind(host);
      }
      if (!st.repo) {
        host.innerHTML = `<div class="empty-state"><p>The folder currently open doesn't have a Git repository.</p>
          <button class="btn btn-primary btn-block" data-a="init">Initialize Repository</button>
          <button class="btn btn-block" data-a="publish">${I.github}<span>Publish to GitHub</span></button>
          <button class="btn btn-block" data-a="clone">Clone Repository</button></div>${userHtml}`;
        return this.bind(host);
      }
      const staged = st.changes.filter((c) => c.staged);
      const unstaged = st.changes.filter((c) => c.unstaged);
      const row = (c, kind) => {
        const code = kind === 'staged' ? (c.x === 'A' ? 'A' : c.x === 'D' ? 'D' : c.x === 'R' ? 'R' : 'M') : (c.untracked ? 'U' : c.y === 'D' ? 'D' : 'M');
        const name = c.file.split('/').pop();
        const dir = c.file.split('/').slice(0, -1).join('/');
        return `<div class="gc-row" data-f="${esc(c.file)}" data-k="${kind}" title="${esc(c.file)}">
          ${A().fileIcon(name, false)}<span class="gc-name deco-${code}${code === 'D' ? ' strike' : ''}">${esc(name)}</span><span class="gc-dir">${esc(dir)}</span>
          <span class="gc-acts">
            <button class="icon-btn" data-a="openfile" title="Open File">${I.files}</button>
            ${kind === 'staged' ? `<button class="icon-btn" data-a="unstage" title="Unstage Changes">${I.minus}</button>`
              : `<button class="icon-btn" data-a="discard" title="Discard Changes">${I.discard}</button><button class="icon-btn" data-a="stage" title="Stage Changes">${I.plus}</button>`}
          </span><span class="gc-code deco-${code}">${code}</span></div>`;
      };
      const origin = (st.remotes || []).find((r) => r.name === 'origin') || (st.remotes || [])[0];
      host.innerHTML = `
        <div class="git-branchbar">
          <button class="git-branch" data-a="branch" title="Switch branch">${I.branch}<span>${esc(st.branch || 'HEAD')}</span>${I.chevD}</button>
          <div class="git-sync">
            <button class="icon-btn" data-a="pull" title="Pull${st.behind ? ` (${st.behind} behind)` : ''}">${I.pull}${st.behind ? `<i>${st.behind}</i>` : ''}</button>
            <button class="icon-btn" data-a="push" title="Push${st.ahead ? ` (${st.ahead} ahead)` : ''}">${I.push}${st.ahead ? `<i>${st.ahead}</i>` : ''}</button>
            <button class="icon-btn" data-a="refresh" title="Refresh">${I.refresh}</button>
            <button class="icon-btn" data-a="more" title="More Actions">${I.more}</button>
          </div>
        </div>
        <div class="git-commit">
          <textarea id="git-msg" rows="2" placeholder="Message (Ctrl+Enter to commit on '${esc(st.branch)}')">${esc(this._draft || '')}</textarea>
          <div class="git-commit-btns">
            <button class="btn btn-primary btn-grow" data-a="commit">${I.check}<span>Commit${!staged.length && unstaged.length ? ' All' : ''}</span></button>
            <button class="btn" data-a="sync" title="Commit, pull and push">${I.sync}<span>Sync</span></button>
          </div>
          ${!origin ? `<button class="btn btn-block btn-gh" data-a="publish">${I.github}<span>Publish Branch to GitHub</span></button>` : ''}
        </div>
        ${staged.length ? `<div class="gc-head"><span>${I.chevD} Staged Changes</span><span class="gc-head-acts"><button class="icon-btn" data-a="unstageall" title="Unstage All">${I.minus}</button></span><span class="pill">${staged.length}</span></div>${staged.map((c) => row(c, 'staged')).join('')}` : ''}
        <div class="gc-head"><span>${I.chevD} Changes</span><span class="gc-head-acts">${unstaged.length ? `<button class="icon-btn" data-a="discardall" title="Discard All Changes">${I.discard}</button><button class="icon-btn" data-a="stageall" title="Stage All Changes">${I.plus}</button>` : ''}</span><span class="pill">${unstaged.length}</span></div>
        ${unstaged.length ? unstaged.map((c) => row(c, 'unstaged')).join('') : '<div class="muted small pad">No changes — working tree clean ✨</div>'}
        ${(st.log || []).length ? `<div class="gc-head"><span>${I.chevD} Recent Commits</span></div><div class="git-log">${st.log.map((l) => `<div class="gl-row" title="${esc(l.hash)} · ${esc(l.author)}"><i class="gl-dot"></i><span class="gl-msg">${esc(l.msg)}</span><span class="muted small">${esc(l.when.replace(' ago', ''))}</span></div>`).join('')}</div>` : ''}
        ${origin ? `<div class="git-remote muted small">${I.github}<span>${esc(origin.url.replace(/^https:\/\/[^@]+@/, 'https://'))}</span><a href="#" data-a="openweb">Open ↗</a></div>` : ''}
        ${userHtml}`;
      this.bind(host);
      const msg = host.querySelector('#git-msg');
      msg.addEventListener('input', () => { this._draft = msg.value; });
      msg.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); this.commit(); } });
    },

    bind(host) {
      host.onclick = async (e) => {
        const b = e.target.closest('[data-a]');
        const rowEl = e.target.closest('.gc-row');
        if (!b && rowEl) return this.diff(rowEl.dataset.f, rowEl.dataset.k === 'staged');
        if (!b) return;
        e.preventDefault();
        const f = rowEl && rowEl.dataset.f;
        const { S, api } = A();
        const act = b.dataset.a;
        const acts = {
          dlgit: () => api.openExternal('https://git-scm.com/download/win'),
          open: () => A().openFolderDialog(),
          clone: () => this.clone(),
          init: () => this.initRepo(),
          publish: () => this.publish(),
          signin: () => this.signIn(),
          branch: () => this.switchBranch(),
          pull: () => this.pull(),
          push: () => this.push(),
          sync: () => this.sync(),
          refresh: () => this.refresh(),
          more: () => this.moreMenu(b),
          commit: () => this.commit(),
          stage: () => this.op(['add', '--', f]),
          unstage: () => this.op(['restore', '--staged', '--', f]),
          stageall: () => this.op(['add', '-A']),
          unstageall: () => this.op(['restore', '--staged', '--', '.']),
          discard: () => this.discard([f]),
          discardall: () => this.discard(this.state.changes.filter((c) => c.unstaged).map((c) => c.file)),
          openfile: () => A().openFile(this.state.top + A().SEP + f.replace(/\//g, A().SEP)),
          openweb: () => { const o = (this.state.remotes || [])[0]; if (o) api.openExternal(this.webUrl(o.url)); }
        };
        if (acts[act]) await acts[act]();
        void S;
      };
    },

    webUrl(url) {
      let u = url.replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, '').replace(/^https:\/\/[^@/]+@/, 'https://');
      return u;
    },

    async op(args) {
      const r = await this.run(args, { cwd: this.state.top });
      if (!r.ok) toast(this.firstErr(r), 'error');
      await this.refresh();
      return r;
    },

    firstErr(r) {
      const lines = (r.stderr || r.stdout || 'Git command failed').split('\n').map((l) => l.trim()).filter(Boolean);
      return (lines.find((l) => /^(fatal|error|hint: Updates were rejected|!)/i.test(l)) || lines[0] || 'Git command failed').slice(0, 300);
    },

    async discard(files) {
      if (!files.length) return;
      if (!(await UI.confirm('Discard changes', files.length === 1 ? `Discard changes in ${files[0]}? This cannot be undone.` : `Discard changes in ${files.length} files? This cannot be undone.`, 'Discard', true))) return;
      const st = this.state;
      const untracked = files.filter((f) => st.changes.find((c) => c.file === f && c.untracked));
      const tracked = files.filter((f) => !untracked.includes(f));
      if (tracked.length) await this.run(['restore', '--', ...tracked], { cwd: st.top });
      for (const f of untracked) { try { await A().api.fs.trash(st.top + A().SEP + f.replace(/\//g, A().SEP)); } catch { /* ignore */ } }
      for (const t of A().S.tabs) {
        if (t.path && !t.dirty && files.some((f) => A().P.same(t.path, st.top + A().SEP + f.replace(/\//g, A().SEP)))) {
          try { const c = await A().api.fs.readFile(t.path); t.editor.replaceAllText(c); t.saved = c; t.dirty = false; } catch { /* deleted */ }
        }
      }
      await this.refresh();
    },

    async ensureIdentity() {
      const n = await this.run(['config', 'user.name'], { quiet: true, cwd: this.state.top });
      const m = await this.run(['config', 'user.email'], { quiet: true, cwd: this.state.top });
      if (n.stdout.trim() && m.stdout.trim()) return true;
      const name = await UI.input({ title: 'Git needs your name for commits', value: (this.user && (this.user.name || this.user.login)) || '', placeholder: 'Your Name' });
      if (!name) return false;
      const defEmail = this.user ? `${this.user.id}+${this.user.login}@users.noreply.github.com` : '';
      const email = await UI.input({ title: 'Git needs your email for commits', value: defEmail, placeholder: 'you@example.com', hint: this.user ? 'Pre-filled with your private GitHub no-reply address.' : '' });
      if (!email) return false;
      await this.run(['config', '--global', 'user.name', name]);
      await this.run(['config', '--global', 'user.email', email]);
      return true;
    },

    async commit(silent) {
      const st = this.state;
      const msgEl = document.getElementById('git-msg');
      const msg = (msgEl ? msgEl.value : this._draft || '').trim();
      if (!st.changes.length) { if (!silent) toast('There are no changes to commit.'); return true; }
      if (!msg) { toast('Please enter a commit message.', 'warn'); msgEl && msgEl.focus(); return false; }
      if (!(await this.ensureIdentity())) return false;
      if (!st.changes.some((c) => c.staged)) await this.run(['add', '-A'], { cwd: st.top });
      const r = await this.run(['commit', '-m', msg], { cwd: st.top });
      if (!r.ok) { toast(this.firstErr(r), 'error'); await this.refresh(); return false; }
      this._draft = '';
      toast('Committed: ' + msg.split('\n')[0], 'success');
      await this.refresh();
      return true;
    },

    async hasOrigin() {
      const st = this.state;
      return (st.remotes || []).length > 0;
    },

    async push() {
      const st = this.state;
      if (!st.repo) return toast('Not a Git repository.', 'warn');
      if (!(await this.hasOrigin())) {
        const go = await UI.confirm('No remote', 'This repository has no remote yet. Publish it to GitHub?', 'Publish');
        if (go) return this.publish();
        return;
      }
      const t = toast('Pushing…', 'info', { sticky: true });
      const args = st.upstream ? ['push'] : ['push', '-u', (st.remotes[0] || { name: 'origin' }).name, 'HEAD'];
      const r = await this.run(args, { auth: true, cwd: st.top });
      t.close();
      if (r.ok) toast('Pushed to ' + (st.upstream || st.remotes[0].name), 'success');
      else this.authHint(r);
      await this.refresh();
      return r.ok;
    },

    async pull() {
      const st = this.state;
      if (!st.repo) return toast('Not a Git repository.', 'warn');
      const t = toast('Pulling…', 'info', { sticky: true });
      const r = await this.run(st.upstream ? ['pull', '--no-rebase'] : ['pull', '--no-rebase', (st.remotes && st.remotes[0] ? st.remotes[0].name : 'origin'), st.branch], { auth: true, cwd: st.top });
      t.close();
      if (r.ok) toast(/Already up to date/i.test(r.stdout) ? 'Already up to date.' : 'Pulled latest changes.', 'success');
      else this.authHint(r);
      await this.reloadCleanTabs();
      await this.refresh();
      return r.ok;
    },

    async sync() {
      const st = this.state;
      if (!st.repo) return;
      if (st.changes.length) {
        const msgEl = document.getElementById('git-msg');
        if (!(msgEl && msgEl.value.trim())) {
          const m = await UI.input({ title: 'Commit message for sync', placeholder: 'Describe your changes' });
          if (!m) return;
          this._draft = m;
          if (msgEl) msgEl.value = m;
        }
        if (!(await this.commit(true))) return;
      }
      if (!(await this.hasOrigin())) return this.publish();
      if (this.state.upstream && !(await this.pull())) return;
      await this.push();
    },

    authHint(r) {
      const msg = this.firstErr(r);
      const authFail = /Authentication failed|could not read Username|403|401|Permission denied|terminal prompts disabled/i.test(r.stderr);
      toast(msg, 'error', authFail ? { actions: [{ label: 'Sign in to GitHub', primary: true, run: () => this.signIn() }] } : {});
    },

    async reloadCleanTabs() {
      for (const t of A().S.tabs) {
        if (!t.path || t.dirty || t.kind !== 'code') continue;
        try { const c = await A().api.fs.readFile(t.path); if (c !== t.saved) { t.editor.replaceAllText(c); t.saved = c; t.dirty = false; } } catch { /* ignore */ }
      }
    },

    async diff(file, staged) {
      const st = this.state;
      const c = st.changes.find((x) => x.file === file);
      let text;
      if (c && c.untracked) {
        try { text = (await A().api.fs.readFile(c.abs)).split('\n').map((l) => '+' + l).join('\n'); } catch (e) { text = A().cleanErr(e); }
        text = `new file: ${file}\n@@ untracked @@\n` + text;
      } else {
        const r = await this.run(['diff', '--no-color', ...(staged ? ['--cached'] : []), '--', file], { cwd: st.top, quiet: true });
        text = r.stdout || r.stderr || '(no textual changes)';
      }
      const lines = text.split('\n').map((l) => {
        let cls = '';
        if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file)/.test(l)) cls = 'd-meta';
        else if (l.startsWith('@@')) cls = 'd-hunk';
        else if (l.startsWith('+')) cls = 'd-add';
        else if (l.startsWith('-')) cls = 'd-del';
        return `<div class="${cls}">${esc(l) || ' '}</div>`;
      }).join('');
      const tab = A().openDocTab(`${file.split('/').pop()} (${staged ? 'staged' : 'working tree'})`,
        `<div class="diff-head">${I.git}<b>${esc(file)}</b><span class="muted small">${staged ? 'Staged changes (index ↔ HEAD)' : 'Working tree ↔ index'}</span><button class="btn btn-sm" data-open>Open File</button></div><pre class="diff">${lines}</pre>`,
        'diff:' + file + (staged ? ':s' : ''));
      tab.icon = '±';
      const btn = tab.el.querySelector('[data-open]');
      if (btn) btn.onclick = () => A().openFile(c ? c.abs : st.top + A().SEP + file);
    },

    async switchBranch() {
      const st = this.state;
      if (!st.repo) return toast('Not a Git repository.', 'warn');
      const r = await this.run(['branch', '-a', '--format=%(refname:short)'], { quiet: true, cwd: st.top });
      const names = r.stdout.split('\n').map((s) => s.trim()).filter((s) => s && !/HEAD$|^origin$/.test(s));
      const local = names.filter((n) => !n.includes('/') || !names.includes(n.split('/').slice(1).join('/')));
      const items = [
        { label: '+ Create new branch…', value: '__new' },
        ...local.map((n) => ({ label: n, description: n === st.branch ? 'current' : (n.includes('/') ? 'remote' : ''), value: n }))
      ];
      const it = await UI.pick({ title: 'Switch Branch', placeholder: 'Select a branch to checkout', items });
      if (!it) return;
      if (it.value === '__new') return this.createBranch();
      const name = it.value.replace(/^origin\//, '');
      const res = await this.run(it.value.startsWith('origin/') && !names.includes(name) ? ['checkout', '-b', name, '--track', it.value] : ['checkout', name], { cwd: st.top });
      if (!res.ok) toast(this.firstErr(res), 'error'); else toast('Switched to ' + name, 'success');
      await this.reloadCleanTabs();
      await this.refresh();
    },

    async createBranch() {
      const st = this.state;
      if (!st.repo) return toast('Not a Git repository.', 'warn');
      const name = await UI.input({ title: 'Create Branch', placeholder: 'feature/my-change' });
      if (!name) return;
      const res = await this.run(['checkout', '-b', name.trim().replace(/\s+/g, '-')], { cwd: st.top });
      if (!res.ok) toast(this.firstErr(res), 'error'); else toast('Created and switched to ' + name, 'success');
      await this.refresh();
    },

    moreMenu(btn) {
      const r = btn.getBoundingClientRect();
      UI.menu(r.left - 150, r.bottom + 4, [
        { label: 'Pull', run: () => this.pull() },
        { label: 'Push', run: () => this.push() },
        { label: 'Fetch', run: async () => { const x = await this.run(['fetch', '--all', '--prune'], { auth: true, cwd: this.state.top }); if (!x.ok) this.authHint(x); else toast('Fetched.', 'success'); this.refresh(); } },
        { sep: true },
        { label: 'Switch Branch…', run: () => this.switchBranch() },
        { label: 'Create Branch…', run: () => this.createBranch() },
        { label: 'Merge Branch…', run: () => this.merge() },
        { sep: true },
        { label: 'Stash Changes', run: () => this.op(['stash', 'push', '-u']) },
        { label: 'Pop Stash', run: async () => { await this.op(['stash', 'pop']); this.reloadCleanTabs(); } },
        { label: 'Undo Last Commit (keep changes)', run: async () => { if (await UI.confirm('Undo last commit', 'The commit will be removed but its changes stay staged.', 'Undo')) this.op(['reset', '--soft', 'HEAD~1']); } },
        { sep: true },
        { label: 'Add Remote…', run: () => this.addRemote() },
        { label: 'Publish to GitHub…', run: () => this.publish() },
        { label: 'Clone Repository…', run: () => this.clone() },
        { label: 'Open on GitHub', run: () => { const o = (this.state.remotes || [])[0]; if (o) A().api.openExternal(this.webUrl(o.url)); else toast('No remote configured.'); } },
        { label: 'Show Git Output', run: () => { A().setPanelOpen(true); A().Panel.show('output'); } }
      ]);
    },

    async merge() {
      const st = this.state;
      const r = await this.run(['branch', '--format=%(refname:short)'], { quiet: true, cwd: st.top });
      const items = r.stdout.split('\n').map((s) => s.trim()).filter((s) => s && s !== st.branch).map((n) => ({ label: n, value: n }));
      if (!items.length) return toast('No other branches to merge.');
      const it = await UI.pick({ title: `Merge into ${st.branch}`, items });
      if (!it) return;
      const res = await this.run(['merge', '--no-edit', it.value], { cwd: st.top });
      if (!res.ok) toast(this.firstErr(res) + ' — resolve conflicts, then commit.', 'error'); else toast(`Merged ${it.value} into ${st.branch}`, 'success');
      await this.reloadCleanTabs();
      await this.refresh();
    },

    async addRemote() {
      const url = await UI.input({ title: 'Add Remote', placeholder: 'https://github.com/user/repo.git' });
      if (!url) return;
      const name = await UI.input({ title: 'Remote name', value: 'origin' });
      if (!name) return;
      await this.op(['remote', 'add', name, url]);
    },

    async initRepo() {
      const { S } = A();
      if (!S.root) { toast('Open a folder first.', 'warn'); return false; }
      const r = await this.run(['init', '-b', 'main']);
      if (!r.ok) {
        const r2 = await this.run(['init']);
        if (!r2.ok) { toast(this.firstErr(r2), 'error'); return false; }
      }
      const gi = A().P.join(S.root, '.gitignore');
      if (!(await A().api.fs.exists(gi))) {
        await A().api.fs.writeFile(gi, '__pycache__/\n*.py[cod]\n.venv/\nvenv/\nenv/\nbuild/\ndist/\n*.spec\n.env\n.DS_Store\nThumbs.db\n');
      }
      toast('Initialized empty Git repository.', 'success');
      await this.refresh();
      return true;
    },

    async clone() {
      const { api } = A();
      const hasTok = await api.secrets.has('github');
      let url;
      const items = async () => {
        const base = [{ label: 'Enter repository URL…', detail: 'https://github.com/owner/repo.git', value: '__url', icon: I.github }];
        if (!hasTok) return [...base, { label: 'Sign in to GitHub to list your repositories', value: '__signin', icon: I.key }];
        const r = await api.gh.api({ path: '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member' });
        if (!r.ok) return [...base, { label: 'Could not list repositories: ' + ((r.data && r.data.message) || r.status), value: '__url' }];
        return [...base, ...r.data.map((repo) => ({ label: repo.full_name, description: repo.private ? '🔒 private' : '', detail: repo.description || '', value: repo.clone_url }))];
      };
      const it = await UI.pick({ title: 'Clone Repository', placeholder: 'Pick a repository or paste a URL', items });
      if (!it) return;
      if (it.value === '__signin') return this.signIn();
      if (it.value === '__url') {
        url = await UI.input({ title: 'Repository URL', placeholder: 'https://github.com/owner/repo.git' });
        if (!url) return;
      } else url = it.value;
      url = url.trim();
      if (/^[\w.-]+\/[\w.-]+$/.test(url)) url = `https://github.com/${url}.git`;
      const parent = await api.dialog.openFolder();
      if (!parent) return;
      const name = url.replace(/\.git$/, '').split(/[/:]/).pop();
      const target = A().P.join(parent, name);
      if (await api.fs.exists(target)) return toast(`"${name}" already exists in that folder.`, 'error');
      const t = toast(`Cloning ${name}…`, 'info', { sticky: true });
      const r = await this.run(['clone', '--progress', url, target], { auth: true, cwd: parent });
      t.close();
      if (!r.ok) return this.authHint(r);
      toast(`Cloned ${name}`, 'success');
      await A().openFolder(target);
    },

    async publish() {
      const { S, api, P } = A();
      if (!S.root) { toast('Open a folder first.', 'warn'); return; }
      if (!(await api.secrets.has('github'))) {
        await this.signIn();
        if (!(await api.secrets.has('github'))) return;
      }
      if (!this.user) await this.loadUser(false);
      if (!this.user) return toast('GitHub sign-in failed — check your token.', 'error');
      const name = await UI.input({ title: 'Publish to GitHub — repository name', value: P.base(S.root).replace(/[^\w.-]+/g, '-') });
      if (!name) return;
      const vis = await UI.pick({ title: 'Visibility', items: [{ label: 'Private', detail: 'Only you and collaborators can see it', value: true, icon: '🔒' }, { label: 'Public', detail: 'Anyone on the internet can see it', value: false, icon: '🌐' }] });
      if (!vis) return;
      const t = toast('Publishing to GitHub…', 'info', { sticky: true });
      try {
        if (!this.state.repo && !(await this.initRepo())) return;
        if (!(await this.ensureIdentity())) return;
        const head = await this.run(['rev-parse', '--verify', 'HEAD'], { quiet: true, cwd: this.state.top });
        if (!head.ok) {
          await this.run(['add', '-A'], { cwd: this.state.top });
          const c = await this.run(['commit', '-m', 'Initial commit'], { cwd: this.state.top });
          if (!c.ok) { toast(this.firstErr(c), 'error'); return; }
        }
        const res = await api.gh.api({ method: 'POST', path: '/user/repos', body: { name, private: vis.value, auto_init: false } });
        if (!res.ok) { toast('GitHub: ' + ((res.data && (res.data.errors ? res.data.errors.map((e) => e.message).join(', ') : res.data.message)) || res.status), 'error'); return; }
        const remotes = await this.run(['remote'], { quiet: true, cwd: this.state.top });
        const remoteName = remotes.stdout.split('\n').includes('origin') ? 'github' : 'origin';
        await this.run(['remote', 'add', remoteName, res.data.clone_url], { cwd: this.state.top });
        const br = (await this.run(['rev-parse', '--abbrev-ref', 'HEAD'], { quiet: true, cwd: this.state.top })).stdout.trim() || 'main';
        const p = await this.run(['push', '-u', remoteName, br], { auth: true, cwd: this.state.top });
        if (!p.ok) { this.authHint(p); return; }
        toast(`Published to ${res.data.full_name}`, 'success', { actions: [{ label: 'Open on GitHub', primary: true, run: () => api.openExternal(res.data.html_url) }] });
      } finally {
        t.close();
        await this.refresh();
      }
    }
  };

  window.Git = Git;
})();
