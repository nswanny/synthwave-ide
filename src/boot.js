/* Static icon fill-ins for markup defined in index.html. */
(function () {
  const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  set('ex-newfile', I.newFile);
  set('ex-newfolder', I.newFolder);
  set('ex-refresh', I.refresh);
  set('ex-collapse', '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8 12h8"/></svg>');
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files : [])];
    files.forEach(async (f) => {
      const p = window.api.pathForFile(f);
      if (!p || !window.App) return;
      if (await window.api.fs.isDir(p)) window.App.openFolder(p); else window.App.openFile(p);
    });
  });
})();
