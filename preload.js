'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const inv = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);
const EVENTS = new Set(['proc:data', 'proc:exit', 'ai:chunk', 'ai:done', 'win:maximized', 'app:before-close']);

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  info: inv('app:info'),
  win: {
    minimize: inv('win:minimize'), maximize: inv('win:maximize'), close: inv('win:close'),
    forceClose: inv('win:forceClose'), devtools: inv('win:devtools'), reload: inv('win:reload'),
    isMaximized: inv('win:isMaximized')
  },
  dialog: { openFolder: inv('dialog:openFolder'), openFile: inv('dialog:openFile'), saveAs: inv('dialog:saveAs') },
  fs: {
    readDir: inv('fs:readDir'), readFile: inv('fs:readFile'), writeFile: inv('fs:writeFile'),
    create: inv('fs:create'), rename: inv('fs:rename'), trash: inv('fs:trash'),
    exists: inv('fs:exists'), isDir: inv('fs:isDir'), listFiles: inv('fs:listFiles'), search: inv('fs:search')
  },
  proc: { start: inv('proc:start'), write: inv('proc:write'), kill: inv('proc:kill'), cd: inv('proc:cd') },
  py: { detect: inv('py:detect'), check: inv('py:check') },
  git: { run: inv('git:run') },
  gh: { api: inv('gh:api') },
  ai: { providers: inv('ai:providers'), models: inv('ai:models'), chat: inv('ai:chat'), abort: inv('ai:abort') },
  secrets: { set: inv('secrets:set'), has: inv('secrets:has') },
  settings: { get: inv('settings:get'), set: inv('settings:set') },
  pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  openExternal: inv('open:external'),
  openPath: inv('open:path'),
  reveal: inv('open:reveal'),
  on(channel, fn) {
    if (!EVENTS.has(channel)) return () => {};
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  }
});
