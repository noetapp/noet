/* Report a problem or idea (report intake).

   A build with report settings (noet-report-config.js, written at stage time) opens the shared
   reporter (noet-report-kit.min.js): a screenshot the user sees and can black out, notes, and the list
   of everything attached; nothing leaves until Send. A source build has no settings: it never contacts
   a server, and offers the report as text to copy.

   Note content: only the screenshot can hold it, and the dialog shows that picture before Send. The
   attached context is versions, sizes and settings; recent errors are kept as their type and source
   line only, because an error message can quote a note. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.NoetReport = factory(); root.NoetReport.start(root); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const APP = 'noet';
  const CATEGORIES = [
    { id: 'editor', label: 'Writing and editing' },
    { id: 'files', label: 'Attachments, import and export' },
    { id: 'sync', label: 'Sync' },
    { id: 'backup', label: 'Backups and restore' },
    { id: 'ai', label: 'AI cleanup' },
    { id: 'look', label: 'Layout and appearance' },
    { id: 'other', label: 'Something else' }
  ];
  const MAX_ERRORS = 10;

  /* the four upload settings, or null (the same rule as the reporter's uploadConfig) */
  function settings(c) {
    if (!c || !c.endpoint || !c.publicKey || !/^[0-9a-fA-F]{64}$/.test(c.signingKey || '')) return null;
    const keyId = Number(c.keyId);
    if (!Number.isInteger(keyId) || keyId < 1 || keyId > 255) return null;
    return { endpoint: c.endpoint, publicKey: c.publicKey, keyId, signingKey: c.signingKey };
  }

  /* "TypeError at noet-extras.js:12:3": never the message */
  function errorLine(err, file, line, col) {
    const name = err && typeof err.name === 'string' && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
    let at = String(file || '');
    if (!at && err && typeof err.stack === 'string') {
      const m = /([A-Za-z0-9._-]+\.js)(?:\?[^:\s)]*)?:(\d+):(\d+)/.exec(err.stack);
      if (m) { at = m[1]; line = m[2]; col = m[3]; }
    }
    at = at.split(/[?#]/)[0].split('/').pop();
    return /^[A-Za-z0-9._-]+\.(js|html)$/.test(at) ? name + ' at ' + at + ':' + (Number(line) || 0) + ':' + (Number(col) || 0) : name;
  }

  function reportText(r) {
    const cat = CATEGORIES.find((c) => c.id === r.category);
    return [
      'noet ' + (r.kind === 'feature' ? 'feature request' : 'bug report'),
      'Category: ' + (cat ? cat.label : r.category),
      'Version: ' + r.version + ' (' + r.build + ')',
      'Platform: ' + r.platform,
      '',
      String(r.notes || '').trim()
    ].join('\n');
  }

  let win = null, version = 'unknown', build = 'source', src = './noet-report-kit.min.js';
  let kit = null, reporter = null, copyBox = null;
  const errors = [];

  const upload = () => settings(win && win.__NOET_REPORT_CONFIG);
  const kind = () => (win.__noetPlatform && win.__noetPlatform.kind) || 'web';

  function context() {
    const app = win.__noetApp, s = (app && app.state) || {};
    return {
      platform: kind(),
      window: win.innerWidth + 'x' + win.innerHeight,
      theme: String(s.flavor || ''),
      installedAsApp: !!(win.matchMedia && win.matchMedia('(display-mode: standalone)').matches),
      recentErrors: errors.slice()
    };
  }

  function loadKit() {
    if (kit) return kit;
    kit = new Promise((resolve, reject) => {
      if (win.NoetReportKit) return resolve(win.NoetReportKit);
      const s = win.document.createElement('script');
      s.src = src;
      s.onload = () => (win.NoetReportKit ? resolve(win.NoetReportKit) : reject(new Error('the reporter did not load')));
      s.onerror = () => { s.remove(); reject(new Error('the reporter did not load')); };
      win.document.head.appendChild(s);
    });
    kit.catch(() => { kit = null; });
    return kit;
  }

  async function theReporter() {
    const K = await loadKit();
    if (!reporter) {
      reporter = K.createReporter(Object.assign({ app: APP, appVersion: version, commit: build, categories: CATEGORIES, collectContext: context }, upload()));
      reporter.installShortcut();   // resends what is queued; the keys themselves are handled here first
    }
    return reporter;
  }

  /* -> a promise of the open dialog's root element */
  async function open() {
    const app = win.__noetApp;
    /* Settings would be the picture: close it and let it go off screen first */
    if (app && app.state && app.state.settingsOpen) {
      await new Promise((r) => app.setState({ settingsOpen: false }, r));
      await new Promise((r) => setTimeout(r, 60));
    }
    if (!upload()) return openCopy();
    try {
      const d = await (await theReporter()).open();
      return d && d.root;
    } catch (e) {
      console.warn('noet: the reporter did not open', e);
      return openCopy('The report service could not be loaded.');
    }
  }

  const CSS = '.tk-report-back{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box;background:var(--scrim,rgba(8,8,14,.7));}'
    + '.tk-report{box-sizing:border-box;width:min(560px,100%);max-height:100%;overflow:auto;display:grid;gap:10px;padding:20px 22px;background:var(--sheet-bg,#1e1e2e);color:var(--text,#cdd6f4);border:1px solid var(--line-2,#45475a);border-radius:16px;font-size:13.5px;font-family:var(--appfont,-apple-system,BlinkMacSystemFont,system-ui,sans-serif);}'
    + '.tk-report h2{margin:0;font-size:18px;}.tk-report p{margin:0;line-height:1.5;}.tk-report label{display:grid;gap:4px;}'
    + '.tk-report select,.tk-report textarea{box-sizing:border-box;width:100%;font:inherit;padding:7px;border-radius:8px;border:1px solid var(--line-2,#45475a);background:var(--bg,#181825);color:inherit;}'
    + '.tk-report textarea{min-height:90px;resize:vertical;}.tk-report-row{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;}'
    + '.tk-report button{font:inherit;padding:7px 14px;border-radius:8px;border:1px solid var(--line-2,#45475a);background:transparent;color:inherit;cursor:pointer;}';

  function el(tag, props, kids) {
    const e = win.document.createElement(tag);
    Object.assign(e, props || {});
    for (const k of kids || []) e.append(k);
    return e;
  }

  /* a source build (or an official one whose reporter failed to load): write it, copy it */
  function openCopy(why) {
    if (copyBox) return copyBox;
    const doc = win.document, opener = doc.activeElement;
    const type = el('select', { name: 'kind' }, [el('option', { value: 'bug', textContent: 'Bug' }), el('option', { value: 'feature', textContent: 'Feature request' })]);
    const cat = el('select', { name: 'category' }, CATEGORIES.map((c) => el('option', { value: c.id, textContent: c.label })));
    const notes = el('textarea', { name: 'notes', placeholder: 'What happened, or what would you like?' });
    const text = el('textarea', { name: 'text', readOnly: true });
    const status = el('p', {});
    status.setAttribute('role', 'status');
    const refresh = () => { text.value = reportText({ kind: type.value, category: cat.value, notes: notes.value, version, build, platform: win.navigator.userAgent }); };
    for (const f of [type, cat, notes]) f.addEventListener('input', () => { refresh(); status.textContent = ''; });
    refresh();
    const copy = el('button', { type: 'button', textContent: 'Copy report text' });
    const close = el('button', { type: 'button', textContent: 'Close' });
    const box = el('div', { className: 'tk-report' }, [
      el('h2', { textContent: 'Report a problem or idea' }),
      el('p', { textContent: (why || 'This copy of noet was built without the report service, so it sends nothing.') + ' Write your report, copy the text and pass it on, for example to noet.support@gmail.com. For a security problem, follow SECURITY.md instead.' }),
      el('label', {}, ['Type', type]), el('label', {}, ['Category', cat]), el('label', {}, ['Notes', notes]), el('label', {}, ['Report text', text]),
      status,
      el('div', { className: 'tk-report-row' }, [close, copy])
    ]);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Report a problem or idea');
    const back = el('div', { className: 'tk-report-back' }, [el('style', { textContent: CSS }), box]);
    /* nothing typed here may reach the note or the app's shortcuts underneath */
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done(); return; }
      if (!back.contains(e.target)) { e.preventDefault(); notes.focus(); }
      e.stopImmediatePropagation();
    };
    function done() {
      back.remove();
      copyBox = null;
      win.removeEventListener('keydown', onKey, true);
      if (opener && opener.isConnected && opener.focus) opener.focus();
    }
    copy.addEventListener('click', async () => {
      try { await win.navigator.clipboard.writeText(text.value); status.textContent = 'Copied.'; }
      catch (e) {
        text.select();
        status.textContent = doc.execCommand('copy') ? 'Copied.' : 'Could not copy. The text is selected: copy it by hand.';
      }
    });
    close.addEventListener('click', done);
    win.addEventListener('keydown', onKey, true);
    doc.body.appendChild(back);
    notes.focus();
    copyBox = box;
    return box;
  }

  function start(w) {
    win = w;
    const me = w.document.currentScript;
    const at = me && me.src ? new URL(me.src) : null;
    if (at) {
      build = at.searchParams.get('v') || 'source';
      src = new URL('noet-report-kit.min.js' + at.search, at).href;
    }
    const keep = (line) => { errors.push(line); errors.splice(0, errors.length - MAX_ERRORS); };
    w.addEventListener('error', (e) => { if (e && e.message) keep(errorLine(e.error, e.filename, e.lineno, e.colno)); });
    w.addEventListener('unhandledrejection', (e) => keep(errorLine(e && e.reason)));
    const mac = /Mac|iPhone|iPad/.test(w.navigator.platform || w.navigator.userAgent);
    /* Cmd+Ctrl+B on a Mac, Ctrl+Alt+B elsewhere */
    w.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyB' || e.shiftKey) return;
      if (!(mac ? e.metaKey && e.ctrlKey && !e.altKey : e.ctrlKey && e.altKey && !e.metaKey)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) open();
    }, true);
    w.addEventListener('DOMContentLoaded', () => {
      const N = w.NoetNews;
      if (N) N.load().then((r) => { if (r && r[0]) version = r[0].version; });
      /* an official build: load the reporter once the app is up, so queued reports go out */
      if (upload()) setTimeout(() => theReporter().catch(() => {}), 4000);
    });
  }

  return { APP, CATEGORIES, settings, errorLine, reportText, open, start };
});
