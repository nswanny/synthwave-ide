'use strict';
/*
 * Synthwave IDE — Electron main process.
 * Handles: window, file system, terminal processes, Python tooling,
 * git / GitHub, AI provider calls and encrypted key storage.
 */
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');

const IS_WIN = process.platform === 'win32';
let win = null;
let forceClose = false;

// ---------------------------------------------------------------------------
// AI providers — every one has a free tier and speaks the OpenAI chat format.
// ---------------------------------------------------------------------------
const PROVIDERS = {
  gemini: {
    name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash', keyUrl: 'https://aistudio.google.com/apikey',
    note: 'Generous free tier. Create a key in Google AI Studio.'
  },
  groq: {
    name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile', keyUrl: 'https://console.groq.com/keys',
    note: 'Very fast free inference for open models.'
  },
  openrouter: {
    name: 'OpenRouter (free models)', baseUrl: 'https://openrouter.ai/api/v1',
    model: 'meta-llama/llama-3.3-70b-instruct:free', keyUrl: 'https://openrouter.ai/keys',
    note: 'Pick any model ending in ":free".', freeFilter: ':free',
    headers: { 'HTTP-Referer': 'https://github.com/synthwave-ide', 'X-Title': 'Synthwave IDE' }
  },
  mistral: {
    name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1',
    model: 'mistral-small-latest', keyUrl: 'https://console.mistral.ai/api-keys',
    note: 'Free "Experiment" plan includes Codestral & Mistral models.'
  },
  cerebras: {
    name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1',
    model: 'llama-3.3-70b', keyUrl: 'https://cloud.cerebras.ai/',
    note: 'Free tier with extremely fast generation.'
  },
  github: {
    name: 'GitHub Models', baseUrl: 'https://models.github.ai/inference',
    model: 'openai/gpt-4.1-mini', keyUrl: 'https://github.com/settings/personal-access-tokens/new',
    note: 'Free with a GitHub fine-grained token that has "Models: read" permission.',
    modelsUrl: 'https://models.github.ai/catalog/models'
  },
  huggingface: {
    name: 'Hugging Face', baseUrl: 'https://router.huggingface.co/v1',
    model: 'Qwen/Qwen2.5-Coder-32B-Instruct', keyUrl: 'https://huggingface.co/settings/tokens',
    note: 'Free monthly credits with a Hugging Face access token.'
  },
  ollama: {
    name: 'Ollama (local, no key)', baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5-coder', keyUrl: 'https://ollama.com/download', noKey: true,
    note: 'Runs models on your own PC. Install Ollama, then `ollama pull qwen2.5-coder`.'
  }
};

// ---------------------------------------------------------------------------
// Settings & encrypted secrets
// ---------------------------------------------------------------------------
const userDir = () => app.getPath('userData');
const settingsFile = () => path.join(userDir(), 'settings.json');
const secretsFile = () => path.join(userDir(), 'secrets.json');

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}
function getSecret(name) {
  const all = readJSON(secretsFile(), {});
  const v = all[name];
  if (!v) return '';
  try {
    const buf = Buffer.from(v.data, 'base64');
    if (v.enc) return safeStorage.decryptString(buf);
    return buf.toString('utf8');
  } catch { return ''; }
}
function setSecret(name, value) {
  const all = readJSON(secretsFile(), {});
  if (!value) delete all[name];
  else {
    const enc = safeStorage.isEncryptionAvailable();
    all[name] = { enc, data: (enc ? safeStorage.encryptString(value) : Buffer.from(value, 'utf8')).toString('base64') };
  }
  writeJSON(secretsFile(), all);
}
const SECRET_NAME = /^(github|ai:[a-z0-9_-]+)$/;

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  const s = readJSON(settingsFile(), {});
  const b = s.windowBounds || {};
  win = new BrowserWindow({
    width: b.width || 1440, height: b.height || 900, x: b.x, y: b.y,
    minWidth: 960, minHeight: 600,
    frame: false,
    backgroundColor: '#0b1026',
    title: 'Synthwave IDE',
    icon: path.join(__dirname, 'build', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => { if (b.maximized) win.maximize(); win.show(); });
  win.on('maximize', () => send('win:maximized', true));
  win.on('unmaximize', () => send('win:maximized', false));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    const st = readJSON(settingsFile(), {});
    st.windowBounds = { ...win.getNormalBounds(), maximized: win.isMaximized() };
    writeJSON(settingsFile(), st);
    if (!forceClose && !win.webContents.isCrashed() && !win.webContents.isLoading()) { e.preventDefault(); send('app:before-close'); }
  });
  win.on('closed', () => { win = null; });
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  for (const c of procs.values()) killTree(c);
  app.quit();
});

ipcMain.handle('win:minimize', () => win && win.minimize());
ipcMain.handle('win:maximize', () => { if (!win) return; win.isMaximized() ? win.unmaximize() : win.maximize(); });
ipcMain.handle('win:close', () => win && win.close());
ipcMain.handle('win:forceClose', () => { forceClose = true; if (win) win.close(); });
ipcMain.handle('win:devtools', () => win && win.webContents.toggleDevTools());
ipcMain.handle('win:reload', () => win && win.webContents.reload());
ipcMain.handle('win:isMaximized', () => !!(win && win.isMaximized()));
ipcMain.handle('app:info', () => ({
  version: app.getVersion(), platform: process.platform, home: os.homedir(),
  electron: process.versions.electron, sep: path.sep, tmp: os.tmpdir()
}));

// ---------------------------------------------------------------------------
// Settings IPC
// ---------------------------------------------------------------------------
ipcMain.handle('settings:get', () => readJSON(settingsFile(), {}));
ipcMain.handle('settings:set', (_, patch) => {
  const s = readJSON(settingsFile(), {});
  Object.assign(s, patch || {});
  writeJSON(settingsFile(), s);
  return s;
});
ipcMain.handle('secrets:set', (_, name, value) => {
  if (!SECRET_NAME.test(name)) throw new Error('Invalid secret name');
  setSecret(name, (value || '').trim());
  return true;
});
ipcMain.handle('secrets:has', (_, name) => !!getSecret(name));
ipcMain.handle('open:external', (_, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});
ipcMain.handle('open:path', (_, p) => shell.openPath(p));
ipcMain.handle('open:reveal', (_, p) => shell.showItemInFolder(p));

// ---------------------------------------------------------------------------
// File system
// ---------------------------------------------------------------------------
const HIDDEN = new Set(['.git', '__pycache__', '.DS_Store', 'Thumbs.db']);
const SKIP_WALK = new Set(['.git', '__pycache__', 'node_modules', '.venv', 'venv', 'env', '.mypy_cache', '.pytest_cache', 'dist', 'build', '.idea', '.vscode', '.tox']);

ipcMain.handle('dialog:openFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:openFile', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Python', extensions: ['py', 'pyw', 'pyi'] }, { name: 'All Files', extensions: ['*'] }]
  });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('dialog:saveAs', async (_, defaultPath) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: defaultPath || path.join(os.homedir(), 'untitled.py'),
    filters: [{ name: 'Python', extensions: ['py'] }, { name: 'All Files', extensions: ['*'] }]
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('fs:readDir', async (_, dir) => {
  const ents = await fsp.readdir(dir, { withFileTypes: true });
  return ents
    .filter((e) => !HIDDEN.has(e.name))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name), dir: e.isDirectory() }))
    .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
});

ipcMain.handle('fs:readFile', async (_, file) => {
  const st = await fsp.stat(file);
  if (st.size > 8 * 1024 * 1024) throw new Error('File is larger than 8 MB and cannot be opened in the editor.');
  const buf = await fsp.readFile(file);
  if (buf.subarray(0, 8000).includes(0)) throw new Error('This looks like a binary file and cannot be opened as text.');
  return buf.toString('utf8');
});
ipcMain.handle('fs:writeFile', async (_, file, content) => {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content, 'utf8');
  return true;
});
ipcMain.handle('fs:create', async (_, target, isDir) => {
  if (fs.existsSync(target)) throw new Error(`"${path.basename(target)}" already exists.`);
  if (isDir) await fsp.mkdir(target, { recursive: true });
  else { await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.writeFile(target, ''); }
  return target;
});
ipcMain.handle('fs:rename', async (_, from, to) => {
  if (fs.existsSync(to)) throw new Error(`"${path.basename(to)}" already exists.`);
  await fsp.rename(from, to);
  return to;
});
ipcMain.handle('fs:trash', async (_, target) => { await shell.trashItem(target); return true; });
ipcMain.handle('fs:exists', (_, p) => fs.existsSync(p));
ipcMain.handle('fs:isDir', (_, p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });

async function walk(root, onFile, limit) {
  let count = 0;
  const stack = [root];
  while (stack.length && count < limit) {
    const dir = stack.pop();
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (SKIP_WALK.has(e.name) || e.name.startsWith('.git')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { count++; if ((await onFile(p)) === false || count >= limit) return; }
    }
  }
}
ipcMain.handle('fs:listFiles', async (_, root) => {
  const out = [];
  await walk(root, (p) => { out.push(p); }, 8000);
  return out;
});
const TEXT_EXT = /\.(py|pyw|pyi|txt|md|json|toml|cfg|ini|yml|yaml|csv|html|htm|css|js|ts|jsx|tsx|xml|sh|bat|ps1|rst|sql|env|gitignore)$/i;
ipcMain.handle('fs:search', async (_, root, query, opts = {}) => {
  const results = [];
  let total = 0;
  if (!query) return { results, total };
  let re;
  try {
    re = new RegExp(opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), opts.caseSensitive ? 'g' : 'gi');
  } catch (e) { throw new Error('Invalid regular expression: ' + e.message); }
  await walk(root, async (file) => {
    if (!TEXT_EXT.test(file) && path.extname(file)) return;
    let text;
    try {
      const st = await fsp.stat(file);
      if (st.size > 1024 * 1024) return;
      text = await fsp.readFile(file, 'utf8');
    } catch { return; }
    const lines = text.split(/\r?\n/);
    const matches = [];
    for (let i = 0; i < lines.length; i++) {
      re.lastIndex = 0;
      const m = re.exec(lines[i]);
      if (m) { matches.push({ line: i + 1, col: m.index + 1, len: m[0].length || 1, text: lines[i].slice(0, 300) }); total++; }
      if (total >= 2000) break;
    }
    if (matches.length) results.push({ file, matches });
    if (total >= 2000) return false;
  }, 20000);
  return { results, total };
});

// ---------------------------------------------------------------------------
// Processes (terminal + running Python)
// ---------------------------------------------------------------------------
const procs = new Map();

function shellFor(cmd, pref) {
  if (IS_WIN) {
    if (pref === 'cmd') return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${cmd}"`], verbatim: true };
    if (pref === 'bash') return { file: 'bash.exe', args: ['-lc', cmd] };
    return {
      file: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${cmd}`]
    };
  }
  return { file: process.env.SHELL || '/bin/bash', args: ['-lc', cmd] };
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else child.kill('SIGTERM');
  } catch { /* ignore */ }
}

ipcMain.handle('proc:start', (_, opts) => {
  const { id, command, args = [], cwd, shellCmd, env } = opts || {};
  const settings = readJSON(settingsFile(), {});
  let workdir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  const spawnOpts = {
    cwd: workdir,
    env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...(env || {}) },
    windowsHide: true
  };
  let child;
  try {
    if (shellCmd != null) {
      const sh = shellFor(shellCmd, settings.shell);
      child = spawn(sh.file, sh.args, { ...spawnOpts, windowsVerbatimArguments: !!sh.verbatim });
    } else {
      child = spawn(command, args, spawnOpts);
    }
  } catch (err) {
    return { ok: false, error: err.message };
  }
  procs.set(id, child);
  let finished = false;
  const done = (code) => {
    if (finished) return;
    finished = true;
    procs.delete(id);
    send('proc:exit', { id, code });
  };
  const outDec = new StringDecoder('utf8');
  const errDec = new StringDecoder('utf8');
  child.stdout.on('data', (d) => send('proc:data', { id, data: outDec.write(d) }));
  child.stderr.on('data', (d) => send('proc:data', { id, data: errDec.write(d), err: true }));
  child.on('error', (err) => {
    const msg = err.code === 'ENOENT'
      ? `Command not found: ${command || shellCmd}\n`
      : `${err.message}\n`;
    send('proc:data', { id, data: msg, err: true });
    done(-1);
  });
  child.on('close', (code) => done(code));
  return { ok: true, pid: child.pid };
});
ipcMain.handle('proc:write', (_, id, data) => {
  const c = procs.get(id);
  if (c && c.stdin && !c.stdin.destroyed) { c.stdin.write(data); return true; }
  return false;
});
ipcMain.handle('proc:kill', (_, id) => { killTree(procs.get(id)); return true; });
ipcMain.handle('proc:cd', async (_, cwd, target) => {
  let t = (target || '').trim().replace(/^["']|["']$/g, '');
  if (!t || t === '~') t = os.homedir();
  else if (t.startsWith('~/') || t.startsWith('~\\')) t = path.join(os.homedir(), t.slice(2));
  const resolved = path.resolve(cwd || os.homedir(), t);
  try {
    if (!(await fsp.stat(resolved)).isDirectory()) throw new Error();
  } catch {
    throw new Error(`Cannot find path '${resolved}' because it does not exist.`);
  }
  return resolved;
});

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------
function execP(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: opts.timeout || 15000, windowsHide: true, maxBuffer: 20 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '', stderr: stderr || (err ? err.message : '') });
    });
  });
}

ipcMain.handle('py:detect', async (_, preferred) => {
  const cands = [];
  if (preferred) cands.push([preferred, []]);
  if (IS_WIN) cands.push(['py', ['-3']], ['python', []], ['python3', []]);
  else cands.push(['python3', []], ['python', []]);
  for (const [command, args] of cands) {
    const r = await execP(command, [...args, '--version'], { timeout: 6000 });
    const out = (r.stdout + r.stderr).trim();
    const m = out.match(/Python\s+(3\.[\w.+-]+)/);
    if (m) {
      const exe = await execP(command, [...args, '-c', 'import sys;print(sys.executable)'], { timeout: 6000 });
      return { command, args, version: m[1], executable: exe.stdout.trim() };
    }
  }
  return null;
});

const CHECK_SCRIPT = `
import sys, json, ast
src = sys.stdin.read()
out = []
try:
    compile(src, '<editor>', 'exec')
except SyntaxError as e:
    out.append({'line': e.lineno or 1, 'col': e.offset or 1, 'msg': type(e).__name__ + ': ' + str(e.msg), 'sev': 'error'})
except Exception as e:
    out.append({'line': 1, 'col': 1, 'msg': type(e).__name__ + ': ' + str(e), 'sev': 'error'})
else:
    try:
        import pyflakes.checker as pc
        w = pc.Checker(ast.parse(src), filename='<editor>')
        for m in sorted(w.messages, key=lambda m: m.lineno):
            out.append({'line': m.lineno, 'col': (getattr(m, 'col', 0) or 0) + 1, 'msg': m.message % m.message_args, 'sev': 'warning'})
        out.insert(0, {'linter': 'pyflakes'})
    except ImportError:
        pass
print(json.dumps(out))
`;

ipcMain.handle('py:check', (_, { content, python }) => new Promise((resolve) => {
  if (!python) return resolve({ ok: false, markers: [] });
  let child;
  try {
    child = spawn(python.command, [...(python.args || []), '-c', CHECK_SCRIPT], {
      windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
    });
  } catch { return resolve({ ok: false, markers: [] }); }
  let out = '';
  const timer = setTimeout(() => killTree(child), 10000);
  child.stdout.on('data', (d) => { out += d.toString('utf8'); });
  child.on('error', () => { clearTimeout(timer); resolve({ ok: false, markers: [] }); });
  child.on('close', () => {
    clearTimeout(timer);
    try {
      const arr = JSON.parse(out.trim().split('\n').pop());
      const linter = arr.length && arr[0].linter ? arr.shift().linter : null;
      resolve({ ok: true, linter, markers: arr });
    } catch { resolve({ ok: false, markers: [] }); }
  });
  child.stdin.on('error', () => {});
  child.stdin.end(content, 'utf8');
}));

// ---------------------------------------------------------------------------
// Git & GitHub
// ---------------------------------------------------------------------------
ipcMain.handle('git:run', async (_, { cwd, args, auth }) => {
  const full = [];
  const token = auth ? getSecret('github') : '';
  if (token) {
    const b64 = Buffer.from(`x-access-token:${token}`).toString('base64');
    full.push('-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${b64}`);
  }
  full.push('-c', 'core.quotepath=false', ...args);
  const r = await execP('git', full, {
    cwd: cwd || os.homedir(), timeout: 5 * 60 * 1000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  });
  if (token) {
    const scrub = (s) => s.split(token).join('***');
    r.stdout = scrub(r.stdout); r.stderr = scrub(r.stderr);
  }
  return r;
});

ipcMain.handle('gh:api', async (_, { method = 'GET', path: p, body }) => {
  const token = getSecret('github');
  if (!token) return { ok: false, status: 401, data: { message: 'No GitHub token saved. Add one in Settings → GitHub.' } };
  try {
    const res = await fetch('https://api.github.com' + p, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Synthwave-IDE',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: { message: e.message } };
  }
});

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------
const aiRequests = new Map();

function providerKey(id) {
  return PROVIDERS[id] && PROVIDERS[id].noKey ? 'ollama' : getSecret('ai:' + id);
}

ipcMain.handle('ai:providers', () => Object.entries(PROVIDERS).map(([id, p]) => ({
  id, name: p.name, model: p.model, keyUrl: p.keyUrl, note: p.note, noKey: !!p.noKey,
  hasKey: !!p.noKey || !!getSecret('ai:' + id)
})));

ipcMain.handle('ai:models', async (_, id) => {
  const p = PROVIDERS[id];
  if (!p) throw new Error('Unknown provider');
  const key = providerKey(id);
  if (!key) throw new Error('No API key saved for ' + p.name);
  const url = p.modelsUrl || p.baseUrl + '/models';
  const res = await fetch(url, { headers: { Authorization: `Bearer ${key}`, ...(p.headers || {}) } });
  if (!res.ok) throw new Error(`${p.name}: ${res.status} ${res.statusText}`);
  const json = await res.json();
  const list = Array.isArray(json) ? json : (json.data || json.models || []);
  let ids = list.map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean);
  ids = ids.filter((m) => !/(embed|whisper|tts|guard|moderation|image|imagen|veo|audio|transcribe|rerank|vision-only)/i.test(m));
  if (p.freeFilter) {
    const free = ids.filter((m) => m.endsWith(p.freeFilter));
    if (free.length) ids = free;
  }
  return [...new Set(ids)].sort();
});

ipcMain.handle('ai:chat', async (_, { reqId, provider, model, messages, temperature }) => {
  const p = PROVIDERS[provider];
  if (!p) { send('ai:done', { reqId, error: 'Unknown provider' }); return; }
  const key = providerKey(provider);
  if (!key) { send('ai:done', { reqId, error: `No API key saved for ${p.name}. Paste one above to get started.` }); return; }
  const ctrl = new AbortController();
  aiRequests.set(reqId, ctrl);
  try {
    const res = await fetch(p.baseUrl + '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, ...(p.headers || {}) },
      body: JSON.stringify({ model: model || p.model, messages, stream: true, temperature: temperature ?? 0.3 })
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        const t = await res.text();
        try {
          const j = JSON.parse(t);
          const e = Array.isArray(j) ? j[0] : j;
          msg = (e.error && (e.error.message || e.error)) || e.message || e.detail || t || msg;
        } catch { msg = t || msg; }
      } catch { /* ignore */ }
      if (res.status === 401 || res.status === 403) msg += '\n\nCheck that your API key is correct.';
      if (res.status === 404) msg += '\n\nThe model may not exist for this provider — click ⟳ to refresh the model list.';
      if (res.status === 429) msg += '\n\nFree-tier rate limit reached. Wait a moment or switch provider/model.';
      send('ai:done', { reqId, error: typeof msg === 'string' ? msg : JSON.stringify(msg) });
      return;
    }
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const j = JSON.parse(data);
          if (j.error) { send('ai:chunk', { reqId, text: `\n\n**Error:** ${j.error.message || j.error}` }); continue; }
          const delta = j.choices && j.choices[0] && (j.choices[0].delta || j.choices[0].message);
          if (delta && delta.content) send('ai:chunk', { reqId, text: delta.content });
        } catch { /* partial line */ }
      }
    }
    send('ai:done', { reqId });
  } catch (e) {
    let msg = e.name === 'AbortError' ? null : e.message;
    if (msg && provider === 'ollama' && /fetch failed|ECONNREFUSED/i.test(msg + (e.cause ? e.cause.code : ''))) {
      msg = 'Could not reach Ollama at localhost:11434. Install it from ollama.com and make sure it is running.';
    }
    send('ai:done', { reqId, error: msg, aborted: e.name === 'AbortError' });
  } finally {
    aiRequests.delete(reqId);
  }
});
ipcMain.handle('ai:abort', (_, reqId) => { const c = aiRequests.get(reqId); if (c) c.abort(); });
