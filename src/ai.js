/* AI Agents side panel: multi-provider chat with code-aware agents. */
(function () {
  'use strict';
  const { h, esc, toast } = UI;
  const A = () => window.App;
  const $ = (s, r = document) => r.querySelector(s);

  const BASE = 'You are an expert Python developer embedded in "Synthwave IDE", a desktop code editor. ' +
    'Be concise and practical. Use Markdown. Put code in fenced blocks with a language tag (```python). ' +
    'When you change a file, return the COMPLETE updated file in a single python block so the user can apply it with one click. ' +
    'Target Python 3 and follow PEP 8.';

  const AGENTS = [
    { id: 'chat', name: 'Chat', icon: 'chat', color: '#36f9f6', desc: 'General coding assistant',
      prompt: 'Answer questions, write new code, and help with anything programming-related.',
      starters: ['Write a Python script that renames all files in a folder by date', 'Explain list comprehensions with examples', 'How do I read a CSV file and plot it?'] },
    { id: 'bugs', name: 'Bug Fixer', icon: 'bug', color: '#fe4450', desc: 'Finds & fixes bugs and errors',
      prompt: 'You are a debugging specialist. Identify the root cause of bugs or errors, explain them briefly as a bulleted list, then provide the full corrected code.',
      starters: ['Find and fix the bugs in this file', 'Why might this code crash?', 'Check this file for edge cases'] },
    { id: 'explain', name: 'Explainer', icon: 'book', color: '#fede5d', desc: 'Explains code step by step',
      prompt: 'You are a patient teacher. Explain code clearly for someone learning Python: overall purpose first, then a walkthrough of the important parts. Do not rewrite the code unless asked.',
      starters: ['Explain this file', 'What does the selected code do?', 'Explain this like I\'m a beginner'] },
    { id: 'tests', name: 'Test Writer', icon: 'flask', color: '#72f1b8', desc: 'Generates pytest unit tests',
      prompt: 'You write thorough pytest test suites. Cover normal cases, edge cases and error cases. Output a complete test file named test_<module>.py in one python block, then one line on how to run it (python -m pytest).',
      starters: ['Write pytest tests for this file', 'Add edge-case tests for the selected function'] },
    { id: 'refactor', name: 'Refactorer', icon: 'wand', color: '#b893ff', desc: 'Cleans up & modernizes code',
      prompt: 'You refactor code for readability, structure and performance WITHOUT changing behavior. Add type hints, improve naming, remove duplication. List the key changes briefly, then give the full refactored file.',
      starters: ['Refactor this file to be cleaner', 'Add type hints to this file', 'Make this code faster'] },
    { id: 'docs', name: 'Doc Writer', icon: 'doc', color: '#ff8b39', desc: 'Adds docstrings & comments',
      prompt: 'You document code. Add concise Google-style docstrings to modules, classes and functions and helpful inline comments where logic is non-obvious. Do not change behavior. Return the full documented file.',
      starters: ['Add docstrings to this file', 'Write a README for this project'] }
  ];

  const AI = {
    providers: [], provider: null, model: null, agent: AGENTS[0], convos: {}, req: null, modelCache: {},
    includeFile: true,

    async init() {
      const { S, api } = A();
      this.includeFile = S.settings.aiIncludeFile !== false;
      const host = $('#aipanel');
      host.innerHTML = `
        <div class="ai-head">
          <div class="ai-title">${I.sparkle}<span>AI AGENTS</span></div>
          <div class="ai-head-acts">
            <button class="icon-btn" id="ai-new" title="New conversation">${I.plus}</button>
            <button class="icon-btn" id="ai-keys" title="API keys & providers">${I.key}</button>
            <button class="icon-btn" id="ai-close" title="Close (Ctrl+Shift+A)">${I.close}</button>
          </div>
        </div>
        <div class="ai-agents" id="ai-agents"></div>
        <div class="ai-model">
          <select id="ai-provider" title="Provider"></select>
          <select id="ai-modelsel" title="Model"></select>
          <button class="icon-btn" id="ai-refresh" title="Refresh model list">${I.refresh}</button>
        </div>
        <div id="ai-keybanner"></div>
        <div class="ai-msgs" id="ai-msgs"></div>
        <div class="ai-compose">
          <div class="ai-ctx">
            <label class="ai-chip"><input type="checkbox" id="ai-incfile" ${this.includeFile ? 'checked' : ''}><span id="ai-ctxlabel">Include current file</span></label>
            <span class="muted small" id="ai-hint">Enter to send · Shift+Enter newline</span>
          </div>
          <div class="ai-inputwrap">
            <textarea id="ai-input" rows="1" placeholder="Ask Chat…"></textarea>
            <button class="ai-send" id="ai-send" title="Send (Enter)">${I.send}</button>
          </div>
        </div>`;
      this.renderAgents();
      $('#ai-close').onclick = () => A().setAIOpen(false);
      $('#ai-new').onclick = () => { this.convos[this.agent.id] = []; this.renderMsgs(); };
      $('#ai-keys').onclick = () => { A().showView('settings'); setTimeout(() => { const el = document.getElementById('set-ai'); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 50); };
      $('#ai-refresh').onclick = () => this.loadModels(true);
      $('#ai-provider').onchange = (e) => this.setProvider(e.target.value);
      $('#ai-modelsel').onchange = (e) => this.setModel(e.target.value);
      $('#ai-incfile').onchange = (e) => { this.includeFile = e.target.checked; A().save({ aiIncludeFile: this.includeFile }); };
      const inp = $('#ai-input');
      inp.addEventListener('input', () => this.autosize());
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(inp.value); }
      });
      $('#ai-send').onclick = () => (this.req ? this.stop() : this.send(inp.value));
      $('#ai-msgs').addEventListener('click', (e) => this.onMsgClick(e));

      api.on('ai:chunk', ({ reqId, text }) => {
        if (!this.req || this.req.reqId !== reqId) return;
        this.req.msg.content += text;
        this.scheduleUpdate();
      });
      api.on('ai:done', ({ reqId, error, aborted }) => {
        if (!this.req || this.req.reqId !== reqId) return;
        const m = this.req.msg;
        m.streaming = false;
        if (error) m.error = error;
        if (aborted) m.content += m.content ? '\n\n_— stopped —_' : '_Stopped._';
        this.req = null;
        this.updateLast(true);
        this.updateSendBtn();
      });
      await this.loadProviders();
      this.renderMsgs();
      this.renderSettings(document.getElementById('set-ai-list'));
      setInterval(() => this.updateCtxLabel(), 1200);
    },

    async loadProviders() {
      const { S, api } = A();
      this.providers = await api.ai.providers();
      const sel = $('#ai-provider');
      sel.innerHTML = this.providers.map((p) => `<option value="${p.id}">${p.hasKey ? '● ' : '○ '}${esc(p.name)}</option>`).join('');
      const saved = S.settings.aiProvider;
      const first = this.providers.find((p) => p.id === saved) || this.providers.find((p) => p.hasKey && !p.noKey) || this.providers[0];
      await this.setProvider(first.id, true);
    },

    async setProvider(id, initial) {
      const { S } = A();
      this.provider = this.providers.find((p) => p.id === id);
      $('#ai-provider').value = id;
      if (!initial) A().save({ aiProvider: id });
      const models = S.settings.aiModels || {};
      this.model = models[id] || this.provider.model;
      this.fillModels([this.model]);
      this.renderKeyBanner();
      A().Status.render();
      if (this.provider.hasKey) this.loadModels(false);
    },

    setModel(m) {
      if (m === '__custom') {
        UI.input({ title: 'Custom model id', value: this.model, placeholder: 'e.g. llama-3.1-8b-instant' }).then((v) => {
          if (v && v.trim()) this.setModel(v.trim()); else $('#ai-modelsel').value = this.model;
        });
        return;
      }
      this.model = m;
      const models = { ...(A().S.settings.aiModels || {}) };
      models[this.provider.id] = m;
      A().save({ aiModels: models });
      if (![...$('#ai-modelsel').options].some((o) => o.value === m)) this.fillModels([m, ...(this.modelCache[this.provider.id] || [])]);
      $('#ai-modelsel').value = m;
      A().Status.render();
    },

    fillModels(list) {
      const sel = $('#ai-modelsel');
      const uniq = [...new Set([this.model, ...list].filter(Boolean))];
      sel.innerHTML = uniq.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('') + '<option value="__custom">✎ Custom model id…</option>';
      sel.value = this.model;
    },

    async loadModels(announce) {
      const p = this.provider;
      if (!p || !p.hasKey) { if (announce) toast('Save an API key first.', 'warn'); return; }
      if (this.modelCache[p.id] && !announce) { this.fillModels(this.modelCache[p.id]); return; }
      const btn = $('#ai-refresh');
      btn.classList.add('spin');
      try {
        const list = await A().api.ai.models(p.id);
        this.modelCache[p.id] = list;
        if (list.length && !list.includes(this.model)) {
          const pref = list.find((m) => m === p.model) || list.find((m) => /coder|code/i.test(m)) || list.find((m) => /70b|flash|mini|small|large/i.test(m)) || list[0];
          if (!(A().S.settings.aiModels || {})[p.id]) this.model = pref;
        }
        this.fillModels(list);
        if (announce) toast(`${list.length} models available on ${p.name}`, 'success');
      } catch (e) {
        if (announce) toast(A().cleanErr(e), 'error');
      } finally {
        btn.classList.remove('spin');
      }
    },

    renderKeyBanner() {
      const host = $('#ai-keybanner');
      const p = this.provider;
      if (!p || p.hasKey) { host.innerHTML = ''; return; }
      host.innerHTML = `
        <div class="ai-keycard">
          <div class="ai-keycard-t">${I.key}<b>Connect ${esc(p.name)}</b></div>
          <p class="muted small">${esc(p.note)}</p>
          <div class="ai-keyrow"><input type="password" id="ai-keyinput" spellcheck="false" placeholder="Paste your API key"><button class="btn btn-primary btn-sm" id="ai-keysave">Save</button></div>
          <a href="#" id="ai-getkey">Get a free key ↗</a>
        </div>`;
      $('#ai-getkey').onclick = (e) => { e.preventDefault(); A().api.openExternal(p.keyUrl); };
      const saveKey = async () => {
        const v = $('#ai-keyinput').value.trim();
        if (!v) return;
        await this.saveKey(p.id, v);
      };
      $('#ai-keysave').onclick = saveKey;
      $('#ai-keyinput').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(); });
    },

    async saveKey(id, value) {
      await A().api.secrets.set('ai:' + id, value);
      const cur = this.provider && this.provider.id;
      await this.reloadProviders(cur);
      toast(value ? `${this.providers.find((p) => p.id === id).name} key saved — ready to go!` : 'Key removed.', 'success');
    },

    async reloadProviders(keepId) {
      const { api } = A();
      this.providers = await api.ai.providers();
      const sel = $('#ai-provider');
      sel.innerHTML = this.providers.map((p) => `<option value="${p.id}">${p.hasKey ? '● ' : '○ '}${esc(p.name)}</option>`).join('');
      delete this.modelCache[keepId];
      await this.setProvider(keepId || this.provider.id, true);
      this.renderSettings(document.getElementById('set-ai-list'));
    },

    renderSettings(host) {
      if (!host) return;
      if (!this.providers.length) { host.textContent = 'Loading…'; return; }
      host.className = 'ai-set-list';
      host.innerHTML = this.providers.map((p) => `
        <div class="ai-set" data-id="${p.id}">
          <div class="ai-set-h"><b>${esc(p.name)}</b><span class="${p.hasKey ? 'ok' : 'muted'}">${p.noKey ? 'no key needed' : p.hasKey ? '✓ key saved' : 'not set'}</span></div>
          <p class="muted small">${esc(p.note)}</p>
          ${p.noKey ? '' : `<div class="ai-keyrow"><input type="password" spellcheck="false" placeholder="${p.hasKey ? '•••••••• (saved)' : 'Paste API key'}"><button class="btn btn-sm btn-primary" data-a="save">Save</button>${p.hasKey ? '<button class="btn btn-sm" data-a="clear">Remove</button>' : ''}</div>`}
          <a href="#" data-a="get">${p.noKey ? 'Download Ollama ↗' : 'Get a free key ↗'}</a>
        </div>`).join('');
      host.onclick = async (e) => {
        const b = e.target.closest('[data-a]');
        if (!b) return;
        e.preventDefault();
        const row = b.closest('.ai-set');
        const p = this.providers.find((x) => x.id === row.dataset.id);
        if (b.dataset.a === 'get') A().api.openExternal(p.keyUrl);
        if (b.dataset.a === 'save') { const v = row.querySelector('input').value.trim(); if (v) await this.saveKey(p.id, v); }
        if (b.dataset.a === 'clear') await this.saveKey(p.id, '');
      };
    },

    showKeyGuide() {
      const rows = this.providers.map((p) => `<tr><td><b>${esc(p.name)}</b></td><td>${esc(p.note)}</td><td><a href="#" data-href="${esc(p.keyUrl)}">${p.noKey ? 'Download' : 'Get key'} ↗</a></td><td>${p.hasKey ? '<span class="ok">✓ ready</span>' : '<span class="muted">—</span>'}</td></tr>`).join('');
      const tab = A().openDocTab('AI Setup', `<div class="doc"><h1>${I.sparkle} Set up free AI agents</h1>
        <p>Every provider below offers a <b>free tier</b>. Pick one, create a key on their site, then paste it into the AI panel (or Settings → AI Providers). Keys are encrypted and stored only on this computer.</p>
        <ol><li>Click <b>Get key</b> for a provider and sign up (free).</li><li>Copy the API key it gives you.</li><li>Open the AI panel (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd>), choose that provider, paste the key and press <b>Save</b>.</li><li>Pick an agent — Chat, Bug Fixer, Explainer, Test Writer, Refactorer or Doc Writer — and start asking.</li></ol>
        <table class="kb wide">${rows}</table>
        <p class="muted">Tip: <b>Groq</b> and <b>Google Gemini</b> are the quickest to set up. Click ⟳ next to the model picker to load the latest models your key can use. Free tiers have rate limits; if you hit one, switch provider.</p></div>`, 'ai-guide');
      tab.el.onclick = (e) => { const a = e.target.closest('[data-href]'); if (a) { e.preventDefault(); A().api.openExternal(a.dataset.href); } };
    },

    statusText() {
      if (!this.provider) return '';
      return `${this.provider.name.replace(/ \(.*\)$/, '')}${this.provider.hasKey ? '' : ' (no key)'}`;
    },

    renderAgents() {
      const host = $('#ai-agents');
      host.innerHTML = AGENTS.map((a) => `<button class="ai-agent${a === this.agent ? ' active' : ''}" data-id="${a.id}" style="--ac:${a.color}" title="${esc(a.desc)}">${I[a.icon]}<span>${esc(a.name)}</span></button>`).join('');
      host.onclick = (e) => {
        const b = e.target.closest('.ai-agent');
        if (!b) return;
        this.selectAgent(b.dataset.id);
      };
    },
    selectAgent(id) {
      this.agent = AGENTS.find((a) => a.id === id) || AGENTS[0];
      this.renderAgents();
      $('#ai-input').placeholder = `Ask ${this.agent.name}…`;
      this.renderMsgs();
    },
    focus() { setTimeout(() => { const i = $('#ai-input'); if (i) i.focus(); }, 30); },
    autosize() { const i = $('#ai-input'); i.style.height = 'auto'; i.style.height = Math.min(200, i.scrollHeight) + 'px'; },
    convo() { return (this.convos[this.agent.id] = this.convos[this.agent.id] || []); },

    updateCtxLabel() {
      const t = A().S.active;
      const el = $('#ai-ctxlabel');
      if (!el) return;
      const sel = t && t.editor ? t.editor.getSelectedText() : '';
      el.textContent = t && t.kind === 'code' ? (sel ? `Include selection (${sel.split('\n').length} lines) from ${t.title}` : `Include ${t.title}`) : 'Include current file';
    },

    buildContext() {
      const t = A().S.active;
      if (!this.includeFile || !t || t.kind !== 'code') return { text: '', label: '' };
      const content = t.editor.getValue();
      const sel = t.editor.getSelectedText();
      const lang = t.lang === 'python' ? 'python' : '';
      const MAX = 40000;
      let text = `Current file: \`${t.title}\`${t.path ? ` (${A().P.rel(A().S.root, t.path)})` : ''}\n\`\`\`${lang}\n${content.length > MAX ? content.slice(0, MAX) + '\n# … (truncated)' : content}\n\`\`\`\n`;
      let label = t.title;
      if (sel.trim()) {
        const before = content.slice(0, t.editor.ta.selectionStart).split('\n').length;
        text += `\nSelected code (lines ${before}–${before + sel.split('\n').length - 1}):\n\`\`\`${lang}\n${sel}\n\`\`\`\n`;
        label = `selection in ${t.title}`;
      }
      return { text: text + '\n', label };
    },

    async send(text, opts = {}) {
      text = (text || '').trim();
      if (!text || this.req) return;
      const p = this.provider;
      if (!p.hasKey) {
        toast(`Add your ${p.name} API key first.`, 'warn');
        const k = $('#ai-keyinput'); if (k) k.focus();
        return;
      }
      const inp = $('#ai-input');
      inp.value = '';
      this.autosize();
      const convo = this.convo();
      const ctx = opts.noContext ? { text: '', label: '' } : this.buildContext();
      convo.push({ role: 'user', content: text, ctx: ctx.label });
      const history = convo.filter((m) => !m.error && m.content).slice(-14);
      const messages = [{ role: 'system', content: BASE + '\n\n' + this.agent.prompt }];
      history.forEach((m, i) => {
        const last = i === history.length - 1;
        messages.push({ role: m.role, content: last && m.role === 'user' ? ctx.text + m.content : m.content });
      });
      const msg = { role: 'assistant', content: '', agent: this.agent.id, model: this.model, provider: p.name, streaming: true, codes: [] };
      convo.push(msg);
      this.renderMsgs();
      const reqId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      this.req = { reqId, msg };
      this.updateSendBtn();
      A().api.ai.chat({ reqId, provider: p.id, model: this.model, messages }).catch((e) => {
        if (this.req && this.req.reqId === reqId) { msg.streaming = false; msg.error = A().cleanErr(e); this.req = null; this.updateLast(true); this.updateSendBtn(); }
      });
    },

    stop() { if (this.req) A().api.ai.abort(this.req.reqId); },
    updateSendBtn() {
      const b = $('#ai-send');
      b.innerHTML = this.req ? I.stopCircle : I.send;
      b.classList.toggle('stop', !!this.req);
      b.title = this.req ? 'Stop generating' : 'Send (Enter)';
    },

    scheduleUpdate() {
      if (this._raf) return;
      this._raf = setTimeout(() => { this._raf = null; this.updateLast(); }, 60);
    },

    msgHtml(m, i) {
      if (m.role === 'user') {
        return `<div class="ai-msg user" data-mi="${i}"><div class="ai-bubble md">${UI.markdown(m.content, [])}</div>${m.ctx ? `<div class="ai-ctxtag">📎 ${esc(m.ctx)}</div>` : ''}</div>`;
      }
      const ag = AGENTS.find((a) => a.id === m.agent) || AGENTS[0];
      m.codes = [];
      let body = m.content ? UI.markdown(m.content, m.codes) : '';
      if (m.streaming && !m.content) body = '<div class="ai-typing"><i></i><i></i><i></i></div>';
      if (m.error) body += `<div class="ai-error"><b>Request failed</b><pre>${esc(m.error)}</pre></div>`;
      return `<div class="ai-msg bot${m.streaming ? ' streaming' : ''}" data-mi="${i}" style="--ac:${ag.color}">
        <div class="ai-who"><span class="ai-av">${I[ag.icon]}</span><b>${esc(ag.name)}</b><span class="muted small">${esc(m.model || '')}</span>
        ${!m.streaming && m.content ? `<button class="icon-btn ai-copyall" data-act="copyall" title="Copy response">${I.copy}</button>` : ''}</div>
        <div class="ai-body md">${body}</div></div>`;
    },

    renderMsgs() {
      const host = $('#ai-msgs');
      const convo = this.convo();
      if (!convo.length) {
        const a = this.agent;
        host.innerHTML = `<div class="ai-empty" style="--ac:${a.color}">
          <div class="ai-empty-ic">${I[a.icon]}</div>
          <h3>${esc(a.name)}</h3><p class="muted">${esc(a.desc)}${this.provider ? ` · via ${esc(this.provider.name)}` : ''}</p>
          <div class="ai-starters">${a.starters.map((s) => `<button class="ai-starter" data-starter="${esc(s)}">${esc(s)}</button>`).join('')}</div>
        </div>`;
        return;
      }
      host.innerHTML = convo.map((m, i) => this.msgHtml(m, i)).join('');
      host.scrollTop = host.scrollHeight;
    },

    updateLast(force) {
      const host = $('#ai-msgs');
      const convo = this.convo();
      const i = convo.length - 1;
      const el = host.querySelector(`.ai-msg[data-mi="${i}"]`);
      if (!el || (!this.req && !force)) return this.renderMsgs();
      const stick = host.scrollHeight - host.scrollTop - host.clientHeight < 80;
      const tmp = h('div', '', this.msgHtml(convo[i], i));
      el.replaceWith(tmp.firstElementChild);
      if (stick) host.scrollTop = host.scrollHeight;
    },

    async onMsgClick(e) {
      const st = e.target.closest('[data-starter]');
      if (st) return this.send(st.dataset.starter);
      const link = e.target.closest('a[data-href]');
      if (link) { e.preventDefault(); return A().api.openExternal(link.dataset.href); }
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const msgEl = btn.closest('.ai-msg');
      const m = this.convo()[+msgEl.dataset.mi];
      if (btn.dataset.act === 'copyall') { await navigator.clipboard.writeText(m.content); return toast('Copied response.', 'success', { ms: 1500 }); }
      const block = btn.closest('.md-code');
      const code = m.codes[+block.dataset.ci].code;
      const { S } = A();
      const t = S.active && S.active.kind === 'code' ? S.active : null;
      switch (btn.dataset.act) {
        case 'copy':
          await navigator.clipboard.writeText(code);
          btn.textContent = 'Copied ✓'; setTimeout(() => (btn.textContent = 'Copy'), 1200);
          break;
        case 'insert':
          if (!t) { A().newFile(code); break; }
          t.editor.insertText(code);
          t.editor.focus();
          break;
        case 'apply': {
          if (!t) { A().newFile(code); break; }
          const cur = t.editor.getValue();
          if (cur.trim() && code.length < cur.length * 0.4) {
            const ok = await UI.dialog({
              title: 'Replace entire file?', message: `This code block is much shorter than ${t.title}. It may be a snippet rather than the full file.`,
              buttons: [{ label: 'Cancel', value: false }, { label: 'Insert at Cursor', value: 'insert' }, { label: 'Replace File', value: true, danger: true }]
            });
            if (!ok) break;
            if (ok === 'insert') { t.editor.insertText(code); break; }
          }
          t.editor.replaceAllText(code.endsWith('\n') ? code : code + '\n');
          toast(`Applied to ${t.title} — Ctrl+Z to undo, Ctrl+S to save.`, 'success');
          break;
        }
        case 'run':
          A().runCode(code);
          break;
      }
    },

    open() { if (!A().S.aiOpen) A().setAIOpen(true); },

    quick(kind, sel) {
      this.open();
      const map = {
        explain: ['explain', sel ? 'Explain the selected code.' : 'Explain this file.'],
        bugs: ['bugs', 'Find and fix any bugs in this file.'],
        fix: ['bugs', sel ? 'Find problems in the selected code and give a fixed version.' : 'Find and fix any bugs in this file.'],
        docs: ['docs', sel ? 'Add docstrings and comments to the selected code.' : 'Add docstrings and comments to this file.'],
        tests: ['tests', sel ? 'Write pytest tests for the selected code.' : 'Write pytest tests for this file.']
      };
      const [agent, prompt] = map[kind] || map.explain;
      this.selectAgent(agent);
      if (!this.includeFile) { this.includeFile = true; $('#ai-incfile').checked = true; }
      this.send(prompt);
    },

    fixError(file, output) {
      this.open();
      this.selectAgent('bugs');
      if (file) {
        const tab = A().S.tabs.find((t) => A().P.same(t.path, file));
        if (tab) A().activate(tab);
      }
      if (!this.includeFile) { this.includeFile = true; $('#ai-incfile').checked = true; }
      this.send(`I ran ${file ? '`' + A().P.base(file) + '`' : 'my code'} and got this error:\n\n\`\`\`text\n${output.slice(-6000)}\n\`\`\`\n\nExplain the cause and give me the fixed code.`);
    }
  };

  window.AI = AI;
})();
