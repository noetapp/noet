/* noet-desktop — what only the desktop (Tauri) app does. Inert on the web and on the phone.
   Loaded BEFORE noet-platform.js, which reads window.__noetDesktop to set kind 'desktop'.

   The page reaches the system only through the named Noet commands below (desktop/src-tauri:
   build.rs lists them, capabilities/main.json grants them). No general file or shell access. */
'use strict';
(() => {
  const T = window.__TAURI_INTERNALS__;
  if (!T || typeof T.invoke !== 'function' || window.__noetDesktop) return;
  const external = /^(https?|mailto):/i;
  const nap = () => new Promise((r) => setTimeout(r, 20));
  /* Closing a web page fires events the app saves on; closing the desktop window does not. So
     the Rust side holds the window open and calls this: commit what is in the editor (the app
     waits 1 s after the last keystroke), wait for the store to have it, then quit. */
  /* the app backs up 3 s after a change: a quit inside that window still has to put the last
     words in the backup folder */
  const started = Date.now();
  async function backUpLastEdits() {
    const X = window.__noetExtras, app = window.__noetApp;
    if (!X || !X.Backups || !X.FS || X.FS.status !== 'ok' || !app || !app.state) return;
    const since = Math.max(X.Backups.lastAt || 0, started);
    if ((app.state.notes || []).some((n) => (n.updated || 0) >= since)) await X.Backups.run();
  }
  async function saveAndQuit() {
    try {
      const app = window.__noetApp;
      if (app && app.flushEditor) {
        app.flushEditor();
        for (let i = 0; i < 100 && app.state.saveState === 'saving'; i++) await nap();
      }
      const P = window.__noetPlatform, store = P && P.store;
      if (store && store.flush) await store.flush();
      await backUpLastEdits();
    } catch (e) { console.error('noet desktop: saving before quit failed', e); }
    await T.invoke('quit_ready');
  }
  const call = (cmd, args, options) => T.invoke(cmd, args, options);
  /* bytes go as the raw request body, the names in headers */
  async function send_bytes(cmd, data, names) {
    const bytes = new Uint8Array(await new Blob([data]).arrayBuffer());
    const headers = {};
    for (const k of Object.keys(names)) headers['x-' + k] = encodeURIComponent(names[k]);
    return call(cmd, bytes, { headers });
  }

  /* The library: SQLite in the app-data folder, behind the same plugin calls the iPhone app makes
     (noet-platform.js sqlBackend). Rust opens the file and creates the schema. */
  const sqlite = {
    createConnection: async () => {}, open: async () => {}, execute: async () => {},
    query: async (o) => ({ values: await call('db_query', { statement: o.statement, values: o.values || [] }) }),
    executeSet: (o) => call('db_exec', { batch: o.set })
  };

  /* attachment bytes: one plain file each, beside the database */
  const attachments = {
    put: (file, data) => send_bytes('att_put', data, { name: file }),
    get: async (file) => {
      try { return new Blob([await call('att_get', { file })]); }
      catch (e) { if (String(e) === 'missing') return null; throw e; }
    },
    remove: (file) => call('att_remove', { file }),
    keys: () => call('att_keys')
  };

  /* The backup folder, shaped like the browser's directory handle so the app's folder code
     (attachments in files/, dated snapshots in backups/) works on it unchanged. Only the
     system dialog sets which folder it is. */
  function subFolder(dir) {
    /* size: from the listing, so a whole-library check never reads the files. atomic: Rust writes
       beside and renames, so a file is whole or not there */
    const fileHandle = (name, mtime, size) => ({
      kind: 'file', name, size, atomic: true,
      getFile: async () => new File([await call('folder_read', { dir, file: name })], name, { lastModified: mtime || Date.now() }),
      createWritable: async () => {
        const parts = [];
        return { write: async (d) => { parts.push(d); }, close: () => send_bytes('folder_write', new Blob(parts), { dir, name }) };
      }
    });
    const list = () => call('folder_list', { dir });
    return {
      kind: 'directory', name: dir,
      async getFileHandle(name, opts) {
        if (opts && opts.create) return fileHandle(name);
        const found = (await list()).find((e) => e.name === name);
        if (!found) throw new DOMException('No such file: ' + name, 'NotFoundError');
        return fileHandle(name, found.mtime, found.size);
      },
      async *entries() { for (const e of await list()) yield [e.name, fileHandle(e.name, e.mtime, e.size)]; },
      removeEntry: (name) => call('folder_remove', { dir, file: name })
    };
  }
  function folderHandle(info) {
    const permission = async () => {
      const now = await call('folder_current');
      return now && now.available ? 'granted' : 'prompt';
    };
    return {
      kind: 'directory', name: info.name, path: info.path,
      queryPermission: permission, requestPermission: permission,
      getDirectoryHandle: async (name, opts) => { await call('folder_dir', { dir: name, create: !!(opts && opts.create) }); return subFolder(name); }
    };
  }
  const folder = {
    current: () => call('folder_current'),
    pick: () => call('folder_pick')
  };
  window.showDirectoryPicker = async () => {
    const info = await folder.pick();
    if (!info) throw new DOMException('No folder chosen', 'AbortError');
    return folderHandle(info);
  };

  /* The save dialog, shaped like the browser's: Export all writes through it into the file Rust
     opened, a few MB at a time, so a library of gigabytes is never held in the web view. */
  const CHUNK = 4 * 1048576;
  function writable() {
    let held = [], size = 0;
    const flush = async () => {
      if (!size) return;
      const bytes = new Uint8Array(await new Blob(held).arrayBuffer());
      held = []; size = 0;
      await call('export_write', bytes);
    };
    return {
      async write(piece) {
        const blob = new Blob([piece]);
        for (let at = 0; at < blob.size;) {
          const part = blob.slice(at, at + CHUNK - size);
          held.push(part); size += part.size; at += part.size;
          if (size >= CHUNK) await flush();
        }
      },
      async close() { await flush(); await call('export_close'); },
      async abort() { held = []; size = 0; await call('export_abort'); }
    };
  }
  window.showSaveFilePicker = async (options) => {
    const name = await call('export_pick', { name: options.suggestedName });
    if (!name) throw new DOMException('No file chosen', 'AbortError');
    return { kind: 'file', name, createWritable: async () => writable() };
  };

  /* what the app's modules say about "this browser" is not true here */
  const toast = (msg, bad) => { const X = window.__noetExtras; if (X && X.UI) X.UI.toast(msg, bad); };
  function fitExtras() {
    const X = window.__noetExtras;
    if (!X || !X.FS) return;
    // the chosen folder is remembered by Rust, not as a handle in the web view's database
    X.FS.saveHandle = async () => {};
    X.FS.load = async function () {
      try {
        const info = await folder.current();
        if (info) { this.root = folderHandle(info); this.mode = 'native'; this.status = info.available ? 'ok' : 'prompt'; }
      } catch (e) { console.error('noet desktop: could not read the backup folder', e); this.status = 'off'; }
      return this.status;
    };
    if (X.StoreInfo) {
      X.StoreInfo.WARN = 'No backup folder chosen — these notes are only on this computer.';
      X.StoreInfo.line = () => 'Notes are stored in a database on this computer, with attachments as files beside it.';
      X.StoreInfo.paint = async (el) => { if (el) el.textContent = X.StoreInfo.line(); };
    }
  }
  // registered before noet-extras.js's own listener, so this runs before it boots
  document.addEventListener('DOMContentLoaded', fitExtras);

  // a pop-out's "Edit in noet": the app opens the note; only Rust can raise its window
  if (typeof BroadcastChannel === 'function') {
    new BroadcastChannel('noet-pop').addEventListener('message', (e) => {
      if (e.data && e.data.t === 'edit') call('focus_main').catch(() => {});
    });
  }

  const D = {
    info: () => T.invoke('desktop_info'),
    openExternal: (url) => T.invoke('open_external', { url }),
    saved: (name, ok) => toast(ok ? 'Saved to Downloads: ' + name : 'The download failed.', !ok),
    sqlite, attachments, folder, fitExtras,
    saveAndQuit
  };
  window.__noetDesktop = D;
  const send = (url) => D.openExternal(url).catch((e) => console.warn('noet desktop: could not open ' + url, e));

  // a web view has no tabs: web and mail links go to the system browser
  const open = window.open ? window.open.bind(window) : () => null;
  window.open = (url, ...rest) => {
    if (external.test(String(url || ''))) { send(String(url)); return null; }
    return open(url, ...rest);
  };
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented) return;                 // the app's own link handling already ran
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    const href = a && a.getAttribute('href');
    if (!href || !external.test(href) || a.hasAttribute('download') || a.isContentEditable) return;
    e.preventDefault();
    send(href);
  });
})();
