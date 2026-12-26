/* noet-extras — attachments, in-folder backups, and the encrypted clipboard note,
   layered onto the original noet app without touching its logic.
   Interop: the app exposes itself as window.__noetApp and calls
   window.__noetExtras.onPersist() from its own persist() (one line each in its
   source); extras drives app state back through app.setState when remote
   clipboard updates arrive. */
'use strict';
(() => {
if (window.__noetExtras) return; // double-load guard (SW cache races)
try { console.info('noet-extras build:', (document.currentScript && document.currentScript.src) || 'inline'); } catch (e) {}   // mixed-bundle incidents: one-glance build provenance

const KEY = 'catnotes.v1';
const CLIP_ID = 'clipboard';
/* every sync / auth-wrapped / attachment request goes through this: a no-progress
   timeout (noet-sync-engine.js timedFetch, QA D1) so one stalled request can never
   wedge a sync cycle. `up` = the request carries a big body (chunk / blob PUT). */
const tfetch = (url, init, up) => (window.NoetSyncEngine && window.NoetSyncEngine.timedFetch)
  ? window.NoetSyncEngine.timedFetch(url, init, up ? { headMs: window.NoetSyncEngine.TIMEOUT.uploadHeadMs } : null)
  : fetch(url, init);
const CFG_KEY = 'noet.sync.cfg';
/* The WORK copy (sync config workCopy: true, config/sync/work-*.js) never signs in with personal
   credentials (2026-10-07), so it offers no GitHub sign-in and never shows the work
   gate's sign-in code. Every other copy keeps both. */
const workCopy = () => workProfile() || !!(window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.workCopy);
/* host name of the work copy, for prose only (sync config workCopyHost) */
const workCopyHost = () => (window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.workCopyHost) || '';
/* Work-Mac profiles (the design notes), keyed on the installer-written
   sync-config.js `profile`. Unset (home, the work copy, the iOS shell) -> every guard below is a no-op.
     work-browser : notes stay in this browser, no sync service, no sign-in
     work-agents  : syncs with this Mac's own loopback service (same-origin /api, local token)
   Both: no favicon or CDN-library fetches. Clipboard sync and AI cleanup (incl. the proxy route) stay
   available but unconfigured, exactly as today; the user opts in. */
const profileName = () => { const c = window.__NOET_SYNC_CONFIG; return (c && typeof c.profile === 'string') ? c.profile : ''; };
const workProfile = () => /^work-/.test(profileName());
const workAgents = () => profileName() === 'work-agents';
const KEEP_DAYS = 30;
/* the desktop app (noet-desktop.js) is not "this browser" */
const isDesktop = () => !!(window.__noetPlatform && window.__noetPlatform.desktop);
const here = () => (isDesktop() ? 'this computer' : 'this browser');
const Here = () => (isDesktop() ? 'This computer' : 'This browser');
const fromHere = () => (isDesktop() ? 'from this app' : 'from this browser');
let OLD_SCHEMES = '';   // link schemes an older build's notes may carry, as regex alternatives
const FINAL_URL_HEADERS = ['x-noet-final-url',
];
const finalUrlHeader = (r) => FINAL_URL_HEADERS.map((h) => r.headers.get(h)).find(Boolean);
const SNAP_NAMES = [/^noet-notes-\d{8}-\d{6}\.json$/,
];
const isSnapName = (name) => SNAP_NAMES.some((r) => r.test(name));
/* The attributes of an inline attachment in a note's html: data-noet-att, -att-link, -size. Every
   writer writes each namespace of ATT_NS, and the first one an element carries is the one read. */
const ATT_NS = [
  'data-noet-',
];
const Att = {
  ns(el) { return ATT_NS.find((p) => el.hasAttribute(p + 'att') || el.hasAttribute(p + 'att-link')) || 'data-noet-'; },
  id(el) { return el.getAttribute(this.ns(el) + 'att'); },
  sel(tag, tail) { return ATT_NS.map((p) => tag + '[' + p + 'att]' + (tail || '')).join(','); },
  marks(id) { return ATT_NS.map((p) => p + 'att="' + id + '"'); },
  within(html, id) { return this.marks(id).some((m) => String(html || '').indexOf(m) >= 0); },
  attrs(id) { return ATT_NS.map((p) => p + 'att="' + id + '"').join(' '); },
  set(el, id) { ATT_NS.forEach((p) => el.setAttribute(p + 'att', id)); },
  setLink(el, id) { ATT_NS.forEach((p) => el.setAttribute(p + 'att-link', id)); },
  isLarge(el) { return /^large$/i.test(el.getAttribute(this.ns(el) + 'size') || ''); },
  setLarge(el, on) { ATT_NS.forEach((p) => { if (on && el.hasAttribute(p + 'att')) el.setAttribute(p + 'size', 'large'); else el.removeAttribute(p + 'size'); }); },
  /* an older app changes the size of only the attribute it knows: bring the others in line */
  settle(el) { const on = this.isLarge(el); if (ATT_NS.some((p) => el.hasAttribute(p + 'att') && el.hasAttribute(p + 'size') !== on)) this.setLarge(el, on); }
};
const stampIn = (name) => { const m = /(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(name); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0; };

const $fmt = {
  size(n) { if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(0) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; },
  hm(d) { d = d || new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); },
  stamp(d) {
    d = d || new Date();
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  },
  captured(d) {
    d = d || new Date();
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
};

// noet-platform: the app state lives in the platform store — native SQLite on iOS,
// IndexedDB on the web (storage redesign stage 2). durableStore() = "state lives in a
// store" (both); nativeStore() still means "this is the iOS app" and nothing else.
const mirror = () => (window.NoetMirror && window.NoetMirror.on ? window.NoetMirror : null);
const nativeStore = () => { const P = window.__noetPlatform; return P && P.store && P.store.native ? P.store : null; };
const durableStore = () => { const P = window.__noetPlatform; return P && P.store && P.store.durable ? P.store : null; };
/* the web store is chosen at boot (IndexedDB, or the legacy localStorage path for a session
   in which IndexedDB is unusable): state readers/writers wait for that decision */
const storeReady = () => { const P = window.__noetPlatform; return P && P.ready ? P.ready : Promise.resolve(); };
const storePending = () => { const P = window.__noetPlatform; return !!(P && P.web && P.web.mode === 'pending'); };
/* the web IndexedDB store, when this tab may write it (attachment bytes live there too) */
const idbStore = () => { const s = durableStore(); return s && s.kind === 'idb' && !s.readOnly ? s : null; };

function readState() {
  const ns = durableStore(); if (ns) return ns.readState();
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; }
}

/* State beyond the localStorage quota: a full corpus (837 noet notes ≈ 6MB) does
   not fit the ~5MB per-origin cap, and persist()'s silent catch meant the state
   on disk quietly went stale — the exact recipe behind the 09:09 tombstone
   incident. When a plain write no longer fits, the deflate-compressed copy
   lives in catnotes.v1z and IS the truth: v1 is only written (and v1z removed)
   once a plain write succeeds again. Readers prefer v1z whenever it exists —
   a stale tab of an older build may still drop small v1 snapshots beside it. */
async function readStateFull() {
  await storeReady();
  const ns = durableStore(); if (ns) return ns.readStateFull();
  try {
    const z = localStorage.getItem(KEY + 'z');
    if (z && z.slice(0, 2) === 'Z1') {
      const bin = Uint8Array.from(atob(z.slice(2)), (c) => c.charCodeAt(0));
      const ds = new DecompressionStream('deflate-raw');
      const txt = await new Response(new Blob([bin]).stream().pipeThrough(ds)).text();
      return JSON.parse(txt);
    }
  } catch (e) {}
  return readState();
}
async function storeStateCompressed(payload) {
  const cs = new CompressionStream('deflate-raw');
  const buf = new Uint8Array(await new Response(new Blob([payload]).stream().pipeThrough(cs)).arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
  // frees the plain copy to make room if needed; never leaves zero copies; throws on failure
  window.NoetSyncEngine.writeCompressed(localStorage, KEY, 'Z1' + btoa(s));
}

/* Health of the LOCAL store (catnotes.v1/v1z + sync meta). A failed write used to be
   swallowed, so the cloud line kept saying "up to date" while nothing was saved and the
   engine retried forever (iPad Safari, ~5 MB cap, 2026-09-25). Any failure now turns the
   cloud state to 'err' with the reason in plain words and toasts it once per episode. */
const StoreHealth = {
  err: '',
  describe(e) {
    // the one-time move into IndexedDB failed: nothing is lost, the old storage keeps working
    if (e && e.noetMove) return 'Could not move your notes into this browser\'s database (' + (e.message || e) + ') — they are still saved in the old storage; noet retries at the next start.';
    const E = window.NoetSyncEngine; return E && E.describeStoreError ? E.describeStoreError(e) : 'Saving on this device failed — changes are not being saved locally.'; },
  fail(e) {
    const msg = this.describe(e);
    const fresh = this.err !== msg;
    this.err = msg;
    try { console.error('noet: local store write failed', e); } catch (x) {}
    Cloud.state = 'err'; Cloud.err = msg;
    if (fresh) problem('store', 'Changes are not being saved', msg, [
      { label: 'Export all', run: () => window.__noetApp && window.__noetApp.exportAll() },
      { label: 'Try saving again', run: () => { this.err = ''; Cloud.retry(); } }]);
    if (SyncStatus.shown()) SyncStatus.set('error', msg);
    UI.render();
  },
  ok() {
    if (!this.err) return;
    const was = this.err;
    this.err = '';
    clearProblem('store');
    if (Cloud.err === was) { Cloud.err = ''; Cloud.state = Cloud.enabled ? 'ok' : 'off'; }
    UI.render();
  }
};
/* writeStateObj, but resolves only once the write is DURABLE (compressed fallback
   awaited; native store flushed) — the sync engine commits its cursor after this */
async function writeStateDurable(obj) {
  await storeReady();
  const ns = durableStore();
  if (ns) { if (ns.saveDurable) await ns.saveDurable(obj); else { ns.save(obj); await ns.flush(); } return; }
  const payload = JSON.stringify(obj);
  try { localStorage.setItem(KEY, payload); localStorage.removeItem(KEY + 'z'); }
  catch (e) {
    try { await storeStateCompressed(payload); }
    catch (e2) { StoreHealth.fail(e2); throw e2; }   // the engine must not commit its cursor
  }
  StoreHealth.ok();
}
function writeStateObj(obj) {
  if (storePending()) { storeReady().then(() => writeStateObj(obj)); return; }
  const ns = durableStore(); if (ns) { ns.save(obj); return; }
  const payload = JSON.stringify(obj);
  try { localStorage.setItem(KEY, payload); localStorage.removeItem(KEY + 'z'); StoreHealth.ok(); }
  catch (e) { storeStateCompressed(payload).then(() => StoreHealth.ok(), (e2) => StoreHealth.fail(e2)); }
}

/* =============== crypto =============== */

const Crypt = {
  key: null, keySalt: null, keyPass: null,
  b64(buf) { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); },
  // chunked twin of b64() for multi-MB payloads (attachment uploads) — the
  // per-byte loop works but costs 20M charCodeAt calls at the wire cap; 32KB
  // apply() chunks are far under every engine's argument limit
  b64Big(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); },
  unb64(s) { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; },
  async derive(pass, salt) {
    if (this.key && this.keyPass === pass && this.keySalt === salt) return this.key;
    const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    this.key = key; this.keyPass = pass; this.keySalt = salt;
    return key;
  },
  async encJSON(obj, pass, salt) {
    const key = await this.derive(pass, salt);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
    return { iv: this.b64(iv), ct: this.b64(ct) };
  },
  async decJSON(env, pass) {
    const key = await this.derive(pass, this.unb64(env.salt));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: this.unb64(env.iv) }, key, this.unb64(env.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  },
  async encBytes(bytes, pass, salt) {
    const key = await this.derive(pass, salt);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    const out = new Uint8Array(12 + ct.byteLength);
    out.set(iv, 0); out.set(new Uint8Array(ct), 12);
    return out;
  },
  async decBytes(buf, pass, salt) {
    const key = await this.derive(pass, salt);
    const d = new Uint8Array(buf);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.slice(0, 12) }, key, d.slice(12));
    return new Blob([pt]);
  }
};

/* =============== folder (File System Access) =============== */

const FS = {
  root: null, status: 'off', mode: 'native',   // mode: 'native' (real folder) | 'fallback' (browser storage)
  _dbp: null,
  _db() {
    if (!this._dbp) this._dbp = this._open().catch((e) => { this._dbp = null; throw e; });
    return this._dbp;
  },
  async _open() {
    const db = await new Promise((res, rej) => {
      const rq = indexedDB.open('noet-handles', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('dirs');
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    });
    return db;
  },
  async load() {
    try {
      const db = await this._db();
      const h = await new Promise((res, rej) => {
        const tx = db.transaction('dirs', 'readonly');
        const rq = tx.objectStore('dirs').get('root');
        rq.onsuccess = () => res(rq.result || null);
        rq.onerror = () => rej(rq.error);
      });
      if (h) {
        this.root = h;
        let perm = 'prompt';
        try { perm = await h.queryPermission({ mode: 'readwrite' }); } catch (e) {}
        this.status = perm === 'granted' ? 'ok' : 'prompt';
      }
    } catch (e) { this.status = 'off'; }
    // Browsers without the folder picker (Brave ships neither picker) get the
    // fallback automatically: browser storage laid out as .noet/files + .noet/backups.
    if (this.status === 'off' && !window.showDirectoryPicker) await this.engageFallback();
    return this.status;
  },
  /* The Brave-mode folder: .noet/ in the browser's own storage. */
  async opfsRoot(opfs) {
    let root = await opfs.getDirectoryHandle('.noet', { create: true });
    return root;
  },
  async engageFallback() {
    try {
      const opfs = await navigator.storage.getDirectory();
      this.root = await this.opfsRoot(opfs);
      this.status = 'ok';
      this.mode = 'fallback';
      try { await navigator.storage.persist(); } catch (e) {}
      Attach.hydrateInline();
      return true;
    } catch (e) { return false; }
  },
  async saveHandle(h) {
    try {
      const db = await this._db();
      await new Promise((res, rej) => {
        const tx = db.transaction('dirs', 'readwrite');
        tx.objectStore('dirs').put(h, 'root');
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
    } catch (e) {}
  },
  async pick() {
    if (!window.showDirectoryPicker) {
      if (!(await this.engageFallback())) UI.toast('This browser will not let noet keep a backup. ' + safe() + ' Use Export all to save a copy.', true, 12000);
      else {
        UI.render(); Backups.run();
        UI.toast('This browser cannot open folders, so attachments and backups stay in browser storage. Use Export all or "Download backup" for a copy on this computer.');
      }
      return;
    }
    try {
      const h = await window.showDirectoryPicker({ mode: 'readwrite', id: 'noet-root' });
      await this.saveHandle(h);
      this.root = h; this.status = 'ok'; this.mode = 'native';
      const earlier = await this.newestBackup();   // before this library's first snapshot lands
      UI.render(); Backups.run(); Attach.hydrateInline(); Attach.importFolder();
      if (earlier) UI.toast('Folder connected. It already holds backups — click to restore from one.', false, 15000).addEventListener('click', () => UI.panel('restore'));
      else UI.toast('Folder connected — attachments in files/, backups in backups/.');
    } catch (e) {
      if (e && e.name === 'AbortError') return;   // the dialog was closed
      console.warn('noet: folder not connected', e);
      problem('folder', 'That folder could not be connected', 'noet could not use that folder (' + ((e && e.message) || e) + '). ' + safe() + ' Choose it again, or pick another folder such as one inside Documents.',
        [{ label: 'Choose folder…', run: () => this.pick() }]);
    }
  },
  async reconnect() {
    if (this.mode === 'fallback') { this.status = 'ok'; UI.render(); Backups.run(); return; }
    if (!this.root) return this.pick();
    try {
      const p = await this.root.requestPermission({ mode: 'readwrite' });
      this.status = p === 'granted' ? 'ok' : 'prompt';
      UI.render();
      if (this.status === 'ok') { clearProblem('folder'); Backups.run(true); }
      else problem('folder', 'Backups are paused', 'noet was not given permission to use the folder. ' + safe() + ' Press Reconnect folder and choose Allow, or pick another folder.',
        [{ label: 'Reconnect folder', run: () => this.reconnect() }, { label: 'Choose folder…', run: () => this.pick() }]);
    } catch (e) {
      console.warn('noet: folder not reconnected', e);
      problem('folder', 'Backups are paused', 'The folder could not be reconnected (' + ((e && e.message) || e) + '). ' + safe() + ' ' + window.NoetRestore.ADVICE.folder,
        [{ label: 'Choose folder…', run: () => this.pick() }]);
    }
  },
  async dir(name, create) {
    if (!this.root || this.status !== 'ok') return null;
    try { return await this.root.getDirectoryHandle(name, { create: !!create }); } catch (e) { return null; }
  },
  async newestBackup() {
    try {
      const dir = await this.dir('backups', false);
      if (!dir) return null;
      let best = null;
      for await (const [name, h] of dir.entries()) {
        if (isSnapName(name)) {
          const t = stampIn(name);
          if (!best || t > best.t) best = { name, t, h };
        }
      }
      return best;
    } catch (e) { return null; }
  },
  async downloadNewestBackup() {
    const best = await this.newestBackup();
    if (!best) { UI.toast('No backup written yet — edit a note first.', true); return; }
    let f;
    try { f = await best.h.getFile(); }
    catch (e) {
      problem('download', 'The backup could not be downloaded', 'Reading it failed (' + ((e && e.message) || e) + '). ' + safe() + ' Try again, or use Export all.',
        [{ label: 'Try again', run: () => this.downloadNewestBackup() }]);
      return;
    }
    const a = document.createElement('a');
    const u = URL.createObjectURL(f);
    a.href = u; a.download = best.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
  }
};

/* =============== backups (same wrapper as the old nightly job) =============== */

const Backups = {
  lastAt: 0, running: false, timer: null,
  trouble: '', said: '',   // why the last run wrote nothing; the cause already announced
  failed(e, manual) {
    const cause = window.NoetRestore.errorCause(e), why = (e && e.message) || String(e);
    const advice = cause === 'offline' || cause === 'other' ? 'Try again. If it keeps failing, choose another folder, or use Export all.' : window.NoetRestore.ADVICE[cause];
    this.trouble = 'The backup could not be written (' + why + '). ' + safe() + ' ' + advice;
    console.error('noet: backup failed', e);
    if (!manual && this.said === cause) return;   // an automatic run does not repeat itself
    this.said = cause;
    const retry = { label: 'Try again', run: () => this.run(true) };
    const fix = fixFor(cause, retry.run);
    problem('backup', 'Backup failed', this.trouble, fix && fix.label !== retry.label ? [fix, retry] : [retry]);
  },
  wrote() { this.trouble = ''; this.said = ''; clearProblem('backup'); clearProblem('folder'); },
  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 3000); },
  // the snapshot body — identical on web and iOS (restore.html reads either)
  async wrapper() {
    // compression-aware: with a big corpus the truth lives in catnotes.v1z
    const full = await readStateFull();
    if (!full || !full.notes || !full.notes.length) return null;
    return window.NoetRestore.wrap(full, $fmt.captured());   // the state + a checksum
  },
  async run(manual) {
    if (NativeDocs.on()) return this.runNative(manual);
    if (FS.status !== 'ok') {
      this.trouble = FS.status === 'prompt' ? 'noet needs permission to use the folder again, so no backup was written. ' + safe() + ' Press Reconnect folder.'
        : 'No backup folder is connected. ' + safe() + ' Choose a folder to start backups.';
      if (manual) problem('backup', 'No backup written', this.trouble, [FS.status === 'prompt' ? { label: 'Reconnect folder', run: () => FS.reconnect() } : { label: 'Choose folder…', run: () => FS.pick() }]);
      UI.render(); return false;
    }
    if (this.running) { this.schedule(); return true; }
    this.running = true;
    try {
      const dir = await FS.root.getDirectoryHandle('backups', { create: true });
      const wrapper = await this.wrapper();
      if (!wrapper) { this.trouble = 'There are no notes to back up yet.'; return false; }
      const name = 'noet-notes-' + $fmt.stamp() + '.json';
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(wrapper); await w.close();
      const lw = await (await dir.getFileHandle('noet-notes-live.json', { create: true })).createWritable();
      await lw.write(wrapper); await lw.close();
      await this.prune(dir);
      this.copyFiles(manual);   // not awaited: gigabytes of attachments must never hold up the next snapshot
      this.lastAt = Date.now();
      this.wrote();
      UI.render();
      if (manual) UI.toast('Backup written: ' + name);
      return true;
    } catch (e) {
      if (e && e.name === 'NotAllowedError') FS.status = 'prompt';   // Reconnect asks again
      this.failed(e, manual);
      UI.render(true);
      return false;
    } finally { this.running = false; }
  },
  async prune(dir) {
    try {
      const keep = [];
      for await (const [name] of dir.entries()) {
        if (isSnapName(name)) {
          keep.push({ name, t: stampIn(name) });
        }
      }
      for (const f of this.expired(keep)) { try { await dir.removeEntry(f.name); } catch (e) {} }
    } catch (e) {}
  },
  /* which of [{ name, t }] may go. Kept: the 30 newest, and the last one of each of the 30 latest
     days that have any. So a burst of edits (or a new computer pointed at an old folder, which
     writes at once) cannot rotate out the days someone would restore from. */
  expired(files) {
    const sorted = files.slice().sort((a, b) => b.t - a.t);
    const days = new Set(), keep = new Set(sorted.slice(0, KEEP_DAYS));
    for (const f of sorted) {
      const day = (/(\d{8})-\d{6}/.exec(f.name) || [])[1] || $fmt.stamp(new Date(f.t)).slice(0, 8);
      if (days.size < KEEP_DAYS && !days.has(day)) { days.add(day); keep.add(f); }
    }
    return sorted.filter((f) => !keep.has(f));
  },
  /* a backup folder holds the attachments too, every one of them: see AttBackup */
  copyFiles(manual) { return AttBackup.start(manual); },
  // iOS (plan §12): same wrapper + names + retention, written to
  // Documents/noet-backups/ so they show in the Files app ("On My iPhone › noet").
  async runNative(manual) {
    if (this.running) { this.schedule(); return true; }
    this.running = true;
    try {
      const wrapper = await this.wrapper();
      if (!wrapper) { this.trouble = 'There are no notes to back up yet.'; return false; }
      const name = 'noet-notes-' + $fmt.stamp() + '.json';
      await NativeDocs.write(name, wrapper);
      await NativeDocs.write('noet-notes-live.json', wrapper);
      await NativeDocs.prune();
      this.lastAt = Date.now();
      this.wrote();
      if (manual) UI.toast('Backup written: Files › noet › ' + NativeDocs.DIR + '/' + name);
      return true;
    } catch (e) {
      this.failed(e, manual);
      return false;
    } finally { this.running = false; }
  }
};

/* The backup folder's files/: EVERY attachment, fetched from the server when this device does
   not hold it (cloud sync downloads lazily, so most are not here). One run at a time, across
   windows too; it says where it is, and what it could not copy and why. A run that is cut off
   (tab closed, Stop, no network) is finished by the next: a file counts only at its full size.
   Never deletes from the folder. */
const RETRY_AFTER = 10 * 60 * 1000;   // an automatic run does not re-ask for what just failed
/* files with no copy anywhere that the person has already been told about: they stay in the
   backup's status, and do not raise the alarm again */
const MISSING_KEY = 'noet.backup.missing';
const toldMissing = () => { try { return new Set(JSON.parse(localStorage.getItem(MISSING_KEY) || '[]')); } catch (e) { return new Set(); } };
const AttBackup = {
  missing: [],   // keys with no copy anywhere, as of the last run
  running: null, again: false, manual: false, paused: false, ctl: null, card: null,
  root: null, ok: new Set(), failed: new Map(), line: '', said: '',
  /* signed in (again): what failed for want of the server is worth asking for now */
  wake() { this.failed.clear(); if (FS.status === 'ok') Backups.schedule(); },
  start(manual) {
    // the browser-storage fallback is not a second copy of anything
    if (FS.mode !== 'native' || FS.status !== 'ok') return Promise.resolve(null);
    if (manual) { this.manual = true; this.paused = false; }
    if (this.paused) return Promise.resolve(null);
    if (this.running) { this.again = true; return this.running; }
    this.running = this.loop().finally(() => { this.running = null; });
    return this.running;
  },
  async loop() {
    let r = null;
    do {
      this.again = false;
      const manual = this.manual;
      this.manual = false;
      try { r = await this.locked(manual); }
      catch (e) {
        console.error('noet: attachment backup failed', e);
        const cause = window.NoetRestore.errorCause(e);
        this.say('Attachments could not be copied to the backup folder (' + ((e && e.message) || e) + '). ' + safe() + ' ' + (cause === 'other' ? 'Try again. If it keeps failing, choose the folder again.' : window.NoetRestore.ADVICE[cause]));
        const actions = fixes([cause], () => this.start(true));
        if (this.card) this.card.finish(this.line, { bad: true, actions }); else problem('attbackup', 'Attachments not backed up', this.line, actions);
        this.card = null;
        return null;
      }
    } while (this.again && !this.paused);
    return r;
  },
  locked(manual) {
    if (!navigator.locks) return this.pass(manual);
    return navigator.locks.request('noet-attachment-backup', { ifAvailable: true }, (lock) => {
      if (lock) return this.pass(manual);
      if (manual) UI.toast('Another noet window is already copying the attachments.');
      return null;
    });
  },
  say(line) { this.line = line; this.paint(); },
  paint() {
    const el = document.getElementById('__x-fatt');
    if (!el) return;
    /* before this session's first run, what is known to be missing is still shown */
    const notes = liveNotes() || [], keys = this.missing.length ? this.missing : this.line ? [] : Array.from(toldMissing());
    const list = keys.length ? noteList(notes, keys) : null;
    el.textContent = this.line || (list ? 'Some files have no copy anywhere, so they are not in the backup. ' + window.NoetRestore.ADVICE.gone : '');
    if (list) el.appendChild(list);
  },
  async pass(manual) {
    await storeReady();
    await Attach.importFolder();   // first, or it would copy what this run writes into browser storage
    for (let i = 0; i < 100 && cloudConfigured() && !Cloud.settled; i++) await new Promise((r) => setTimeout(r, 100));
    if (this.root !== FS.root || manual) { this.root = FS.root; this.ok.clear(); this.failed.clear(); }
    const R = window.NoetRestore, all = R.attachmentList(liveNotes() || []), now = Date.now();
    const todo = all.filter((it) => !this.ok.has(it.key) && !(this.failed.has(it.key) && now - this.failed.get(it.key).at < RETRY_AFTER));
    let stopped = '';
    if (todo.length) {
      const dir = await FS.dir('files', true);
      if (!dir) throw new Error('the folder has no files/ sub-folder and one cannot be made');
      let manifest = null;   // the server's sizes: what "complete" is measured against
      if (Cloud.on()) {
        try { manifest = new Map(((await Cloud.api('/atts/manifest')).files || []).map((f) => [f.file, f])); }
        catch (e) { console.warn('noet: no attachment list from the server', e); }
      }
      const ctl = this.ctl = new AbortController();
      if (!this.card && (manual || todo.length > 20)) {
        this.card = Job.open('Copying attachments to the backup folder', { label: 'Stop', run: () => { this.paused = true; this.ctl.abort(); } }, 'attbackup');
      }
      const base = all.length - todo.length;
      const r = await R.copyAttachments({
        items: todo, dir, manifest, signal: ctl.signal,
        local: async (meta) => (await Attach.readLocal(meta, { noFolder: true })) || Cloud.held[meta.id] || null,
        fetch: (meta, note) => fetchBytes(meta, note, ctl.signal),
        onProgress: (p) => {
          const text = (base + p.done).toLocaleString('en-US') + ' of ' + all.length.toLocaleString('en-US') + ' attachments';
          this.say('Copying: ' + text);
          if (this.card) this.card.line(text, base + p.done, all.length);
        }
      });
      for (const key of r.ok) { this.ok.add(key); this.failed.delete(key); }
      for (const f of r.failed) this.failed.set(f.key, { name: f.name, why: f.why, at: Date.now() });
      stopped = r.stopped;
    }
    this.report(all, stopped, manual);
    return { total: all.length, there: all.filter((it) => this.ok.has(it.key)).length, failed: all.filter((it) => this.failed.has(it.key)).length, stopped };
  },
  report(all, stopped, manual) {
    const R = window.NoetRestore, n = (x) => x.toLocaleString('en-US');
    const there = all.filter((it) => this.ok.has(it.key)).length;
    const bad = all.filter((it) => this.failed.has(it.key)).map((it) => Object.assign({ key: it.key }, this.failed.get(it.key)));
    const gone = bad.filter((f) => R.causeOf(f.why) === 'gone'), other = bad.filter((f) => R.causeOf(f.why) !== 'gone');
    const told = toldMissing(), fresh = gone.filter((f) => !told.has(f.key));
    this.missing = gone.map((f) => f.key);
    const keep = all.filter((it) => !this.ok.has(it.key) && (told.has(it.key) || this.missing.includes(it.key))).map((it) => it.key);
    try { if (keep.length) localStorage.setItem(MISSING_KEY, JSON.stringify(keep)); else localStorage.removeItem(MISSING_KEY); } catch (e) {}
    const halted = !!(stopped && stopped !== 'stopped');
    const trouble = !!(other.length || fresh.length || halted);
    let text = !all.length ? '' : there === all.length ? 'All ' + n(all.length) + ' attachments are in the backup folder.'
      : n(there) + ' of ' + n(all.length) + ' attachments are in the backup folder.';
    if (bad.length || halted) text += ' Your notes are backed up.';
    for (const g of R.explainFailed(bad)) text += ' ' + g.text;
    const causes = R.explainFailed(other).map((g) => g.cause);
    if (halted) {
      const cause = R.causeOf(stopped);
      causes.push(cause);
      text += ' Copying stopped: ' + stopped + '. ' + R.ADVICE[cause];
    } else if (stopped) text += ' You stopped the copy. "Back up now" carries on.';
    this.say(text);
    const sign = trouble ? stopped + '|' + other.map((f) => f.name + f.why).sort().join('|') : '';
    const actions = fixes(causes, () => this.start(true)), list = gone.length ? noteList(liveNotes() || [], this.missing) : null;
    const title = halted || other.length ? 'Some attachments were not backed up' : gone.length ? 'Some files are missing' : '';
    const opts = { bad: trouble, autoClose: !trouble && !(manual && bad.length), title, actions, list };
    if (this.card) this.card.finish(text, opts);
    else if (trouble && (manual || fresh.length || sign !== this.said)) Job.open(title, null, 'attbackup').finish(text, opts);
    if (!bad.length && !halted) clearProblem('attbackup');
    this.card = null;
    this.said = sign;
  }
};

/* Every backup, export, restore and sync error says what happened, whether the notes are safe,
   and what to do, with a button where noet can do it. The wording by cause is noet-restore.js's. */
/* never claim the notes are safe while this device is failing to save them */
const safe = () => StoreHealth.err ? 'Changes are not being saved on this device. Keep this tab open and use Export all.' : 'Your notes are safe on this device.';
/* a raw error of the sync server or the browser, short and in plain words (the status line) */
function plainError(msg) {
  const R = window.NoetRestore, m = String(msg || '');
  if (!R) return m;
  const stopped = /stopped retrying/.test(m) ? 'stopped after repeated failures: ' : '';
  const http = (/HTTP \d{3}/.exec(m) || [])[0];
  const short = { offline: 'cannot reach the sync server', signin: 'your sign-in has expired', server: 'the sync server had a problem' + (http ? ' (' + http + ')' : '') }[R.causeOf(m)];
  return short ? stopped + short : m;
}

/* what kind of trouble a sync error is. The server's words about its own quota or permissions are
   not this device's disk or folder */
const cloudCause = (msg) => { const c = window.NoetRestore.causeOf(msg); return c === 'signin' || c === 'offline' || c === 'server' ? c : 'other'; };

function openNote(id) {
  const app = window.__noetApp;
  if (!app || !app.openNote) return;
  UI.closePanel();
  app.openNote(id);
}
/* the notes short of a file, each once, each with a way to it */
function noteList(notes, keys, ids) {
  const rows = ids || window.NoetRestore.affected(notes, keys);
  if (!rows.length) return null;
  const box = document.createElement('ul');
  box.className = 'x-files';
  for (const row of rows) {
    const li = document.createElement('li'), text = document.createElement('span'), title = document.createElement('b'), files = document.createElement('small'), open = document.createElement('button');
    title.textContent = row.title;
    files.textContent = row.files.join(', ');
    text.append(title, files);
    open.type = 'button'; open.className = 'b'; open.textContent = 'Open note';
    open.setAttribute('aria-label', 'Open note ' + row.title);
    open.onclick = () => openNote(row.id);
    li.append(text, open);
    box.appendChild(li);
  }
  return box;
}

/* a failure that stays until it is dealt with or closed; one per `key` */
function problem(key, title, text, actions, list) {
  const card = Job.open(title, null, key);
  card.finish(text, { bad: true, actions, list });
  return card;
}
const clearProblem = (key) => { const el = document.querySelector('#__x-jobs [data-key="' + key + '"]'); if (el) el.remove(); };

/* the button that goes with a cause, if noet can do something about it */
function fixFor(cause, retry) {
  if (cause === 'signin') return { label: 'Sign in', run: () => Cloud.signIn() };
  if (cause === 'paused') return { label: 'Sync settings', run: () => UI.panel('sync') };
  if (cause === 'permission') return { label: 'Reconnect folder', run: () => FS.reconnect() };
  if (cause === 'folder') return { label: 'Choose folder…', run: () => FS.pick() };
  if (cause === 'gone') return null;
  return { label: 'Try again', run: retry };
}
const fixes = (causes, retry) => {
  const out = new Map();
  for (const c of causes) { const a = fixFor(c, retry); if (a) out.set(a.label, a); }
  return Array.from(out.values());
};

/* a long job's card: what it is doing, how far it is, and a way to stop it */
const Job = {
  open(title, cancel, key) {
    let box = document.getElementById('__x-jobs');
    if (!box) { box = document.createElement('div'); box.id = '__x-jobs'; document.body.appendChild(box); }
    if (key) clearProblem(key);
    const el = document.createElement('div');
    el.className = 'job';
    if (key) el.dataset.key = key;
    el.setAttribute('role', 'status');
    el.innerHTML = '<div class="t"></div><div class="d"></div><progress></progress><div class="row"></div>';
    el.querySelector('.t').textContent = title;
    box.appendChild(el);
    const row = el.querySelector('.row'), bar = el.querySelector('progress'), d = el.querySelector('.d');
    let closed = null, timer = null;
    const button = (label, run) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label; b.onclick = run; row.appendChild(b);
      return b;
    };
    const close = () => { clearTimeout(timer); el.remove(); if (closed) { const f = closed; closed = null; f(); } };
    if (cancel) button(cancel.label, cancel.run);
    return {
      el, close,
      line(text, done, total) { d.textContent = text; if (total) { bar.max = total; bar.value = done; } else bar.removeAttribute('value'); },
      finish(text, o) {
        const opt = o || {};
        d.textContent = text; bar.remove(); row.textContent = '';
        el.classList.add('done'); if (opt.bad) el.classList.add('bad');
        if (opt.title) el.querySelector('.t').textContent = opt.title;
        if (opt.list) el.insertBefore(opt.list, row);
        closed = opt.onClose || null;
        for (const a of opt.actions || []) {
          if (!a.href) { button(a.label, () => { close(); a.run(); }); continue; }
          const link = document.createElement('a');
          link.href = a.href; link.download = a.download; link.textContent = a.label; row.appendChild(link);
        }
        button('Close', close);
        if (opt.autoClose) timer = setTimeout(close, 8000);
      }
    };
  }
};

/* iOS Documents/noet-backups via @capacitor/filesystem (+ @capacitor/share for
   "Share backup"). Web never enters this: on() is false without the native platform. */
const NativeDocs = {
  DIR: 'noet-backups',
  RX: { test: (name) => isSnapName(name) },
  fs() { const C = window.Capacitor; return C && C.Plugins && C.Plugins.Filesystem; },
  on() { const P = window.__noetPlatform; return !!(P && P.native && this.fs()); },
  write(name, data) {
    return this.fs().writeFile({ path: this.DIR + '/' + name, data, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
  },
  async list() {
    try {
      const r = await this.fs().readdir({ path: this.DIR, directory: 'DOCUMENTS' });
      return (r.files || []).filter((f) => f.type !== 'directory');
    } catch (e) { return []; }   // dir not created yet
  },
  async snapshots() {
    return (await this.list()).filter((f) => this.RX.test(f.name)).sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  },
  async prune() {
    for (const f of Backups.expired((await this.snapshots()).map((x) => ({ name: x.name, t: x.mtime || Date.now() })))) {
      try { await this.fs().deleteFile({ path: this.DIR + '/' + f.name, directory: 'DOCUMENTS' }); } catch (e) {}
    }
  },
  // "Download backup" on iOS = the share sheet (Save to Files, AirDrop, Mail…)
  async shareNewest() {
    const best = (await this.snapshots())[0];
    if (!best) { UI.toast('No backup written yet — edit a note first.', true); return false; }
    const C = window.Capacitor, Share = C.Plugins.Share;
    if (!Share) { UI.toast('Share is unavailable in this build.', true); return false; }
    const uri = best.uri || (await this.fs().getUri({ path: this.DIR + '/' + best.name, directory: 'DOCUMENTS' })).uri;
    try { await Share.share({ title: best.name, files: [uri] }); }
    catch (e) { if (!/cancel/i.test(String(e && e.message))) UI.toast('Sharing failed (' + ((e && e.message) || e) + '). The backup is still in Files › noet. Try again, or share it from the Files app.', true, 10000); }
    return true;
  },
  // Settings summary: what built-in storage holds on this phone
  async stats() {
    const notes = liveNotes() || [];
    let attN = 0, attBytes = 0;
    for (const n of notes) for (const a of (n.attachments || [])) { attN++; attBytes += a.size || 0; }
    const snaps = await this.snapshots();
    const bkBytes = (await this.list()).reduce((s, f) => s + (f.size || 0), 0);
    let dbBytes = null;
    try { dbBytes = (await this.fs().stat({ path: 'CapacitorDatabase/noetSQLite.db', directory: 'LIBRARY' })).size; } catch (e) {}
    return { notes: notes.length, attN, attBytes, snaps: snaps.length, bkBytes, newest: snaps[0] || null, dbBytes };
  }
};

/* =============== clipboard sync =============== */

/* device sync (noet-devsync.js) carries the Clipboard too; this relay may run beside it */
const deviceSync = () => { const D = window.__noetDevsync; return !!(D && D.summary && D.summary().on); };

/* state: 'off' (no token + passphrase on this copy) | 'connecting' (configured, the relay has not
   answered yet) | 'ok' | 'err' (errMsg says why). pending: an edit is waiting for its push (the
   1.5s debounce and the PUT) — the Clipboard card says "Syncing…", never "Synced", meanwhile.
   Both reach the app through UI.render() → Status.notify() (status().clip). */
/* the relay's and the browser's errors in plain words; a known word of the relay stays as it is */
const clipError = (e) => {
  const m = String((e && e.message) || e);
  if (/passphrase|decrypt/i.test(m) || (e && e.name === 'OperationError')) return 'wrong passphrase';
  if (/failed to fetch|NetworkError|load failed|timed out|timeout/i.test(m)) return 'cannot reach the clipboard relay';
  if (/^HTTP 5\d\d/.test(m)) return 'the clipboard relay had a problem (' + m + ')';
  return m;
};
const clipAdvice = (why) => (/passphrase/.test(why) ? 'Enter the same passphrase as on your other machines.'
  : /token/i.test(why) ? 'Check the sync token in the Clipboard settings.'
  : /reach/.test(why) ? 'Check your connection.'
  : 'Wait a few minutes.');
const Sync = {
  state: 'off', pending: false, maxAtt: 20 * 1048576, salt: null, lastSeen: 0, lastDecrypted: 0, clearTs: 0,
  lastEdit: 0, pushTimer: null, pollTimer: null,
  cfg: { token: '', pass: '' },
  on() { return !!(this.cfg.token && this.cfg.pass); },
  loadCfg() {
    try { this.cfg = Object.assign({ token: '', pass: '' }, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (e) { this.cfg = { token: '', pass: '' }; }
  },
  saveCfg(token, pass) {
    this.cfg = { token: token || '', pass: pass || '' };
    localStorage.setItem(CFG_KEY, JSON.stringify(this.cfg));
    this.salt = null; this.lastDecrypted = 0;
    this.restart();
  },
  touchEditing() { this.lastEdit = Date.now(); },
  schedulePush() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.push(), 1500);
    if (this.on() && !this.pending) { this.pending = true; UI.render(); }
  },
  restart() {
    clearInterval(this.pollTimer);
    clearTimeout(this.pushTimer);
    if (this._visHandler) { document.removeEventListener('visibilitychange', this._visHandler); this._visHandler = null; }
    this.pending = false;
    if (!this.on()) { this.state = 'off'; UI.render(); return; }
    // not 'ok' yet: nothing has been heard from the relay (the first pull decides)
    this.state = 'connecting'; UI.render();
    // occlusion/hidden windows report visibilityState 'hidden' and would otherwise
    // get zero polls until the next boot — refocus now pulls immediately
    this._visHandler = () => { if (document.visibilityState === 'visible') this.pull(); };
    document.addEventListener('visibilitychange', this._visHandler);
    this.pull(true);
    this.pollTimer = setInterval(() => { if (document.visibilityState === 'visible') this.pull(); }, 8000);
  },
  tokenHeaders: ['X-Noet-Token',
  ],
  async api(action, opts) {
    const o = opts || {};
    const relay = (window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.relayUrl) || 'clipboard.php';
    const send = (header) => tfetch(relay + '?action=' + encodeURIComponent(action) + (o.id ? '&id=' + encodeURIComponent(o.id) : ''), {
      method: o.method || 'GET',
      headers: Object.assign({ [header]: this.cfg.token }, o.body ? { 'Content-Type': 'application/octet-stream' } : {}),
      body: o.body || undefined,
      cache: 'no-store'
    }, !!o.body);
    /* the first name the relay accepts is remembered; an older relay refuses the new one (its CORS
       list, so the request throws, or a 401) before it does anything */
    let r = null, failed = null;
    for (const header of this.tokenHeaders.slice()) {
      try { r = await send(header); failed = null; } catch (e) { failed = e; continue; }
      if (r.status !== 401) { this.tokenHeaders = [header].concat(this.tokenHeaders.filter((h) => h !== header)); break; }
    }
    if (failed) throw failed;
    let j = null;
    try { j = await r.json(); } catch (e) {}
    if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || 'HTTP ' + r.status);
    if (j.maxAtt) this.maxAtt = Math.min(20 * 1048576, j.maxAtt);
    return j;
  },
  async saltFor() {
    if (this.salt) return this.salt;
    try {
      const j = await this.api('meta');
      if (!j.empty && j.meta && j.meta.salt) this.salt = j.meta.salt;
    } catch (e) { /* 401 or empty — first push mints the salt */ }
    if (!this.salt) this.salt = Crypt.b64(crypto.getRandomValues(new Uint8Array(16)));
    return this.salt;
  },
  async push() {
    if (!this.on()) return;
    try {
      // PUSH PULLS FIRST (2026-09-15 clear-resurrection root fix): a machine
      // that pushes while never having pulled the latest relay state can
      // resurrect content over a Clear (blind last-PUT-wins). Sync to the
      // newest envelope BEFORE reading local state — a stale machine applies
      // the clear and then pushes the cleared (empty) state instead of its
      // stale content. One extra GET per push; races shrink to milliseconds.
      const j = await this.api('meta');
      // same edit-guard as pull(): never apply over active typing — if the user
      // IS editing, skip the pre-apply and let the receiver's clear-mark reject
      // handle any truly stale push
      const userEditing = (Date.now() - this.lastEdit < 5000) && document.activeElement && document.activeElement.id === 'ed';
      if (!userEditing && !j.empty && Number(j.meta.updated) > this.lastSeen) await this.apply(j.meta);
    } catch (e) { /* pre-pull failure is non-fatal — proceed to push */ }
    const s = await readStateFull();   // v1z machines keep truth compressed — plain-only reads silently no-op'd push — read AFTER the pre-pull so it reflects any applied update
    const n = s && s.notes.find((x) => x.id === CLIP_ID);
    if (!n) { console.warn('noet clipboard: nothing to push — local state unreadable or no clipboard note'); this.pending = false; UI.render(); return; }
    try {
      const salt = await this.saltFor();
      const meta = {
        v: 1, updated: Date.now(), title: n.title || 'Clipboard', html: n.html || '',
        clear: this.clearTs,   // the newest Clear this machine has seen — receivers reject pushes from machines that haven't
        atts: (n.attachments || []).map((a) => ({ id: a.id, name: a.name, type: a.type, size: a.size, added: a.added }))
      };
      const env = await Crypt.encJSON(meta, this.cfg.pass, Crypt.unb64(salt));
      const payload = JSON.stringify({ v: 1, salt, iv: env.iv, ct: env.ct, updated: meta.updated });
      await this.api('meta', { method: 'PUT', body: new TextEncoder().encode(payload) });
      this.lastSeen = meta.updated;
      this.pending = false; this.state = 'ok'; UI.render();
    } catch (e) {
      this.pending = false; this.state = 'err'; this.errMsg = clipError(e); UI.render();
    }
  },
  async pull(first) {
    if (!this.on()) return;
    try {
      const j = await this.api('meta');
      if (j.empty) { this.state = 'ok'; this.msg = 'clipboard empty on relay'; UI.render(); return; }
      const m = j.meta;
      this.salt = m.salt;
      if (Number(m.updated) <= this.lastSeen && Number(m.updated) <= this.lastDecrypted) { this.state = 'ok'; this.msg = ''; UI.render(); return; }
      const userEditing = (Date.now() - this.lastEdit < 5000) && document.activeElement && document.activeElement.id === 'ed';
      if (userEditing && !first) {
        if (!this._pendingToast) {
          this._pendingToast = true;
          const t = UI.toast('Clipboard changed on another machine — click to apply', false, 8000);
          t.addEventListener('click', () => { this._pendingToast = false; this.apply(m); });
        }
        return;
      }
      await this.apply(m);
    } catch (e) {
      const msg = clipError(e);
      // surface the error once as a toast (a failure nobody saw cost hours twice); it also
      // stays on the Clipboard card and in its gutter ("Sync error — …") until a pull works
      if (this.state !== 'err' || this.errMsg !== msg) UI.toast('Clipboard sync problem — ' + msg + '. ' + safe() + ' ' + clipAdvice(msg) + ' It retries by itself. (Click for settings.)', true, 10000).addEventListener('click', () => UI.panel('sync'));
      this.state = 'err';
      this.errMsg = msg;
      console.warn('noet clipboard sync error:', msg);
      UI.render();
    }
  },
  async apply(m) {
    let meta;
    try { meta = await Crypt.decJSON(m, this.cfg.pass); }
    catch (e) {
      if (this.state !== 'err' || this.errMsg !== 'wrong passphrase') UI.toast('Clipboard sync problem — wrong passphrase. ' + safe() + ' Enter the same passphrase as on your other machines. (Click for settings.)', true, 10000).addEventListener('click', () => UI.panel('sync'));
      this.state = 'err'; this.errMsg = 'wrong passphrase';
      console.warn('noet clipboard sync: wrong passphrase');
      UI.render(); return;
    }
    const app = window.__noetApp;
    let s = await readStateFull();   // v1z machines keep truth compressed — the v1-only read here silently DROPPED every update (2026-09-15 home incident)
    if (!s) { console.warn('noet clipboard: local state not ready yet — will retry next poll'); return; }   // markers NOT advanced: 8s poll retries instead of poisoning the session
    /* beside device sync the app's state is the newer one (storage lags it), and an envelope older
       than the Clipboard here must not take its place: device sync would pass that on to every device */
    const paired = deviceSync() && !!(app && app.state && app.booted);
    if (paired) {
      if (app.flushEditor) app.flushEditor();
      s = Object.assign({}, s, { folders: app.state.folders, notes: app.state.notes.map((x) => (x.id === CLIP_ID ? Object.assign({}, x) : x)) });
      const here = s.notes.find((x) => x.id === CLIP_ID);
      if (here && Number(meta.updated || 0) < (here.updated || 0)) {
        this.clearTs = Math.max(this.clearTs, Number(meta.clear || 0));
        this.lastDecrypted = Math.max(this.lastDecrypted, meta.updated || 0);
        this.lastSeen = Number(m.updated);
        this.state = 'ok'; UI.render();
        return;
      }
    }
    // CLEAR BEATS CONTENT: a push carrying an older clear-mark than one we have
    // seen was made by a machine that hasn't pulled the newest Clear yet — its
    // content predates that Clear and must NOT resurrect anything (2026-09-15:
    // stale machine re-pushed the full note right after a Clear, everything
    // "came back"). Reject it and mark it seen — the stale machine heals itself
    // via push-pulls-first; no re-assert from here (it risked a push/pull loop).
    const incomingClear = Number(meta.clear || 0);
    if (incomingClear < this.clearTs) {
      this.lastDecrypted = Math.max(this.lastDecrypted, meta.updated || 0);
      this.lastSeen = Number(m.updated);
      this.state = 'ok'; UI.render();
      return;
    }
    if (incomingClear > this.clearTs) {
      // a Clear newer than anything we knew — adopt the mark before applying,
      // and drop local copies of files that vanished with it
      this.clearTs = incomingClear;
      const idx0 = s.notes.findIndex((x) => x.id === CLIP_ID);
      if (idx0 >= 0) {
        for (const a of (s.notes[idx0].attachments || [])) {
          if (a.local && !(meta.atts || []).some((x) => x.id === a.id)) {
            await Attach.dropBytes(CLIP_ID, a);
          }
        }
      }
    }
    let notes = s.notes;
    let idx = notes.findIndex((x) => x.id === CLIP_ID);
    const byId = {}; (idx >= 0 ? notes[idx].attachments || [] : []).forEach((a) => byId[a.id] = a);
    const clip = idx >= 0 ? notes[idx] : { id: CLIP_ID, title: '⇄ Clipboard', html: '', folder: null, updated: 0 };
    if (!meta.updated || meta.updated < (clip.remoteUpdated || 0)) {
      // relay holds an older item than we already applied — safe to mark seen
      this.lastDecrypted = Math.max(this.lastDecrypted, meta.updated || 0);
      this.lastSeen = Number(m.updated);
      this.state = 'ok'; UI.render(); return;
    }
    clip.html = meta.html || '';
    clip.title = '⇄ Clipboard';
    clip.attachments = (meta.atts || []).map((a) => Object.assign({}, a, { local: !!(byId[a.id] && byId[a.id].local) }));
    clip.remoteUpdated = meta.updated;
    clip.updated = paired ? meta.updated : Date.now();   // paired: when it was written, to compare with the other devices'
    if (idx >= 0) notes[idx] = clip; else notes = [clip].concat(notes);
    // persisted write with the compressed fallback AWAITED — on failure we return
    // WITHOUT advancing the seen markers so the next poll retries (self-healing)
    // writeStateDurable: localStorage (+ compressed fallback) on web, one SQLite
    // transaction on iOS — a direct localStorage write here bypassed the native store
    try {
      await writeStateDurable(Object.assign({}, s, { notes }));
    } catch (e) {
      this.state = 'err'; this.errMsg = 'the new clipboard could not be saved here (' + ((e && e.message) || e) + '); free up space and it retries';
      console.warn('noet clipboard apply: state write failed — will retry next poll');
      UI.render(); return;
    }
    this.lastDecrypted = Math.max(this.lastDecrypted, meta.updated || 0);
    this.lastSeen = Number(m.updated);
    if (app && app.state && app.setState) {
      const wasActive = app.state.activeId === CLIP_ID;
      /* paired: only the Clipboard is replaced, so a change device sync applied meanwhile stays */
      const next = !paired ? notes.slice() : app.state.notes.some((x) => x.id === CLIP_ID) ? app.state.notes.map((x) => (x.id === CLIP_ID ? clip : x)) : [clip].concat(app.state.notes);
      app.setState({ notes: next }, () => {
        if (paired && app.persist) app.persist();
        if (wasActive) { app._loaded = null; app.loadEditor(true); }
      });
    }
    this.state = 'ok'; this.msg = 'synced ' + $fmt.hm(); UI.render();
  },
  async uploadAttachment(meta, file) {
    if (!this.on()) return;
    // the wire body is base64 of the encrypted bytes (see clipboard.php: the
    // host's WAF 403s any body with raw binary bytes before PHP runs — text
    // sync only ever worked because its envelope was already printable). The
    // 4/3 expansion under the relay's 20MB body cap puts the file ceiling at
    // ~14MB; checked up front so the failure is instant and named, not a
    // mystery 413 after the encrypt
    if (file.size > 14 * 1048576) throw new Error('file too large for the clipboard shuttle (max ~14MB)');
    const salt = await this.saltFor();
    const enc = await Crypt.encBytes(new Uint8Array(await file.arrayBuffer()), this.cfg.pass, Crypt.unb64(salt));
    await this.api('att', { method: 'PUT', id: meta.id, body: Crypt.b64Big(enc) });
    this.push();
  },
  async deleteAttachment(meta) {
    // remove the encrypted blob from the relay too — without this a deleted file
    // lingered server-side until the 48h TTL swept it
    await this.api('att', { method: 'DELETE', id: meta.id });
  },
  async fetchAttachment(meta) {
    const j = await this.api('att', { id: meta.id });
    if (!j.data) throw new Error('attachment missing on relay (it may have expired)');
    const bin = atob(j.data);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    const salt = this.salt || (await this.saltFor());
    const blob = await Crypt.decBytes(buf, this.cfg.pass, Crypt.unb64(salt));
    return new File([blob], meta.name, { type: meta.type });
  },
  async clearRemote() {
    await this.api('clear');
    this.salt = null; this.lastSeen = 0; this.lastDecrypted = 0;
    UI.toast('Remote clipboard wiped.');
  },
  async test() {
    try {
      if (!this.cfg.token) throw new Error('no token set');
      const j = await this.api('meta');
      return j.empty ? 'reachable — clipboard empty' : 'reachable — clipboard present';
    } catch (e) {
      throw e;
    }
  }
};

/* =============== attachments =============== */

const Attach = {
  safeName(name) { return (name || 'file').replace(/[\/\\?%*:|"<>\x00-\x1f]/g, '_').slice(-120) || 'file'; },
  activeNote() {
    const notes = liveNotes();
    const id = liveActiveId();
    return notes ? notes.find((n) => n.id === id) : null;
  },
  async addFiles(files) {
    const app = window.__noetApp;
    const n = this.activeNote();
    if (!n || !app) { UI.toast('Open a note first.', true); return; }
    for (const f of files) {
      const id = crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      if (!(await this.storeFile(n, f, id))) return;
    }
    this.commitFiles(n);
    UI.toast(files.length > 1 ? files.length + ' files attached' : 'Attached ' + (files[0] || {}).name);
  },
  /* keep one file's bytes and list it on note `n`; false (and said) when there is nowhere to keep it */
  async storeFile(n, f, id) {
    const isClip = n.id === CLIP_ID;
    const meta = { id, name: this.safeName(f.name), type: f.type || 'application/octet-stream', size: f.size, added: Date.now(), local: false };
    let wrote = false;
    const M = mirror();
    if (M) {
      // iOS: the bytes go into the app's own attachment store (plan §10); the engine
      // uploads them as chunked PUTs. meta.local stays false — it means "in this
      // machine's storage folder" to the web copies that receive this note.
      try { wrote = await M.addLocal(meta, f); } catch (e) { UI.toast('Could not store file: ' + e.message, true); return false; }
    } else if (this.canStore()) wrote = await this.writeLocal(meta.id, meta.name, f);
    if (!wrote && !(isClip && Sync.on()) && !Cloud.on()) {
      UI.toast('No storage folder connected — Settings ▸ Attachments & backups first.', true, 6000);
      return false;
    }
    if (wrote && !M) meta.local = true;
    // the note may have been replaced (cleanup, sync) while the bytes were written
    const now = (liveNotes() || []).find((x) => x.id === n.id) || n;
    now.attachments = now.attachments || [];
    now.attachments.push(meta);
    // no storage folder but cloud sync on (plan defect 7): the upload IS the storage —
    // it used to refuse the file outright here
    if (!wrote && Cloud.on() && !isClip) Cloud.holdAtt(meta, f);
    // upload to the relay regardless of a local write — an FS-less machine (no
    // storage folder connected) can attach to the clipboard note by design, but
    // the old `&& wrote` here skipped the relay upload entirely: the chip synced,
    // the blob never did, and the receiving machine got "attachment missing"
    if (isClip && Sync.on()) {
      const send = () => Sync.uploadAttachment(meta, f).catch((e) => problem('clipup', 'File not sent to your other machines',
        '"' + meta.name + '" was not uploaded: ' + clipError(e) + '. It is still in the Clipboard here.' + (/too large/.test(e.message) ? ' Send large files another way.' : ' Try again.'),
        /too large/.test(e.message) ? [] : [{ label: 'Try again', run: send }]));
      send();
    }
    return true;
  },
  commitFiles(n) {
    const app = window.__noetApp;
    ((liveNotes() || []).find((x) => x.id === n.id) || n).updated = Date.now();
    // write through the app's own state so its UI + persist cycle stay authoritative
    app.setState({ notes: liveNotes().slice() }, () => app.persist && app.persist());
    Backups.schedule();
    if (Cloud.on()) Cloud.pushDirty();     // the cycle uploads the blob BEFORE it pushes the note
    UI.render();
  },
  /* a file for note `noteId`, open or not (transcripts) */
  async saveToNote(noteId, file, id) {
    const app = window.__noetApp;
    if (!app) return false;
    if (app.flushEditor) app.flushEditor();
    const n = (liveNotes() || []).find((x) => x.id === noteId);
    if (!n || !(await this.storeFile(n, file, id))) return false;
    this.commitFiles(n);
    return true;
  },
  /* "this machine holds the bytes" (meta.local): the web IndexedDB store FIRST (it works
     without a connected folder), then the storage folder's files/ when one is connected —
     the folder copy stays the human-visible backup (storage plan §2.4) */
  canStore() { return FS.status === 'ok' || !!idbStore(); },
  async writeLocal(id, name, file) {
    // iOS: bytes live in the app's attachment store, not IndexedDB or a folder
    const M = mirror();
    if (M) {
      try { return await M.addLocal({ id, name }, file); }
      catch (e) { console.error('noet: attachment not stored on this phone', e); return false; }
    }
    let ok = false;
    const st = idbStore();
    if (st) {
      try { await st.execSet([{ t: 'attPut', file: id + '__' + name, blob: file, size: file.size, type: file.type || '', at: Date.now() }]); ok = true; }
      catch (e) { console.error('noet: attachment not stored in IndexedDB', e); StoreHealth.fail(e); }
    }
    try {
      const dir = await FS.dir('files', true);
      if (dir) {
        const w = await (await dir.getFileHandle(id + '__' + name, { create: true })).createWritable();
        await w.write(file); await w.close();
        ok = true;
      }
    } catch (e) { if (!ok) UI.toast('Could not write file: ' + e.message, true); }
    return ok;
  },
  /* noFolder: only what this browser holds, not the backup folder's copy. noCache: do not copy a
     folder hit into IndexedDB (a whole-library job would copy gigabytes) */
  async readLocal(meta, o) {
    if (mirror()) return mirror().read(meta);
    const key = meta.id + '__' + meta.name;
    const st = durableStore();
    if (st && st.attGet) {
      try {
        const r = await st.attGet(key);
        if (r && r.blob) return new File([r.blob], meta.name, { type: r.type || meta.type || '' });
      } catch (e) { console.error('noet: attachment read from IndexedDB failed', e); }
    }
    if (o && o.noFolder) return null;
    try {
      const dir = await FS.dir('files', false);
      if (!dir) return null;
      const f = await (await dir.getFileHandle(window.NoetRestore.fitName(meta.id + '__' + Attach.safeName(meta.name)))).getFile();
      if (o && o.noCache) return f;
      // a folder hit is copied into IndexedDB lazily (then it renders without the folder)
      const w = idbStore();
      if (w) w.execSet([{ t: 'attPut', file: key, blob: f, size: f.size, type: f.type || '', at: Date.now() }]).catch((e) => console.error('noet: lazy attachment copy failed', e));
      return f;
    } catch (e) { return null; }
  },
  /* meta.local lives only in this device's notes: sync never carries it, so a note rebuilt from
     synced state (restored from the Trash elsewhere, taken from the account service) lists files
     whose bytes are here but unmarked. Mark them again; also what heals a library left that way. */
  _marked: '',
  _markTimer: null,
  markHeldSoon(tries = 120) {
    clearTimeout(this._markTimer);
    this._markTimer = setTimeout(() => this.markHeld().then((ready) => { if (ready === false && tries > 0) this.markHeldSoon(tries - 1); },
      (e) => console.error('noet: attachments on this device could not be checked', e)), 500);
  },
  async markHeld() {
    const app = () => { const a = window.__noetApp; return a && a.booted && a.state && !a.state.bootError ? a : null; };
    const lacking = () => app().state.notes.flatMap((n) => (n.attachments || []).filter((a) => !a.local));
    if (!app()) return false;   // still opening
    const wanted = lacking(), sig = wanted.map((a) => a.id + '__' + a.name).sort().join('\n');
    if (sig === this._marked) return;   // already looked for exactly these
    if (!wanted.length) { this._marked = sig; return; }
    let has;
    const M = mirror();
    if (M) {
      const D = window.__noetDevsync;
      if (!D || !D.enabled()) return;   // account sync: the phone's own files stay unmarked
      await M.start();
      has = (a) => M.done.has(M.fileOf(a));
    } else {
      const st = durableStore();
      if (!st || !st.attKeys) return false;   // the store is not open yet
      const keys = new Set(await st.attKeys()), folder = new Set();
      try {
        const dir = await FS.dir('files', false);
        if (dir) for await (const [name, h] of dir.entries()) if (h.kind === 'file') folder.add(name);
      } catch (e) { /* no files/ folder */ }
      has = (a) => keys.has(a.id + '__' + a.name) || folder.has(window.NoetRestore.fitName(a.id + '__' + this.safeName(a.name)));
    }
    if (!app()) return;
    let found = false;
    for (const a of lacking()) if (has(a)) { a.local = true; found = true; this._thumbWait.delete(a.id); }
    this._marked = sig;
    if (!found) return;
    const A = app();
    A.setState({ notes: A.state.notes.slice() }, () => { A.persist(); this.hydrateInline(); });
  },
  /* both local copies of an attachment's bytes (folder + IndexedDB) */
  /* notes can share a file (a cleanup archives a copy of the note): its bytes go only with the last one */
  async dropBytes(noteId, a) {
    const lists = (n) => (n.attachments || []).some((x) => x.id === a.id);
    const inUse = () => (liveNotes() || []).some((n) => n.id !== noteId && lists(n));
    if (inUse()) return;
    /* a note in the Trash still needs its files; when that cannot be told, keep them */
    if (window.NoetTrash && (await window.NoetTrash.holds(a.id, noteId).catch(() => true))) return;
    if (inUse()) return;   // a note can come back from the Trash while it is being read
    await this.removeLocal(a);
  },
  async removeLocal(a) {
    // iOS: account sync keeps the mirror's own 7-day grace. With device sync there is no such pass,
    // and noet-devsync removes the file once its own state agrees
    if (mirror()) { const D = window.__noetDevsync; if (D && D.enabled()) await D.dropLater(a).catch((e) => console.error('noet: attachment kept on this phone', e)); return; }
    const key = a.id + '__' + a.name;
    try { const dir = await FS.dir('files', false); if (dir) await dir.removeEntry(key); } catch (e) {}
    const st = idbStore();
    if (st) { try { await st.execSet([{ t: 'attDel', file: key }]); } catch (e) { console.error('noet: attachment delete from IndexedDB failed', e); } }
  },
  /* one-time, resumable: copy the connected folder's files/* into IndexedDB so attachments
     render even when the folder is later disconnected. Best-effort; kv.att_import_done. */
  importFolder() {
    if (!this._importing) this._importing = this.runImport().finally(() => { this._importing = null; });
    return this._importing;
  },
  async runImport() {
    const st = idbStore();
    if (!st || FS.status !== 'ok') return;
    try {
      if (await st.kvGet('att_import_done')) return;
      const dir = await FS.dir('files', false);
      /* no files/ yet: nothing to bring in, ever. Left open, the next start would copy the whole
         backup the folder is about to receive back into browser storage */
      const have = new Set(await st.attKeys());
      let n = 0;
      for await (const [name, h] of dir ? dir.entries() : []) {
        if (h.kind !== 'file' || have.has(name)) continue;
        const f = await h.getFile();
        if (!f.size) continue;   // what a cut-off write leaves
        await st.execSet([{ t: 'attPut', file: name, blob: f, size: f.size, type: f.type || '', at: Date.now() }]);
        n++;
      }
      await st.execSet([{ t: 'kvPut', k: 'att_import_done', v: JSON.stringify({ at: Date.now(), n }) }]);
      if (n) console.info('noet: copied ' + n + ' attachment(s) from the folder into browser storage');
    } catch (e) { console.error('noet: attachment import paused (resumes next start)', e); }
  },
  async open(meta) {
    const M = mirror();
    if (M && await M.open(meta, { toast: (m, e) => UI.toast(m, e), viewer: (a, f) => Viewer.show(a, f) })) return;
    let file = await this.readLocal(meta);
    if (!file && Cloud.held[meta.id]) file = Cloud.held[meta.id];
    if (!file && Cloud.on()) {
      try { file = await Cloud.fetchAtt(meta); }
      catch (e) { /* fall through to relay */ }
    }
    if (!file && Sync.on() && (this.activeNote() || {}).id === CLIP_ID) {
      try { file = await Sync.fetchAttachment(meta); }
      catch (e) { UI.toast('"' + meta.name + '" could not be fetched: ' + clipError(e) + '. Open it again to retry, or add it to the Clipboard again on the machine that has it.', true, 10000); return; }
    }
    if (!file) { UI.toast('File not found in the noet folder.', true); return; }
    Viewer.show(meta, file);
  },
  async keep(meta) {
    try {
      const file = await Sync.fetchAttachment(meta);
      if (!(await this.writeLocal(meta.id, meta.name, file))) throw new Error('write failed');
      // flip the flag on the LIVE note object, then write through the app's own cycle
      const n = liveNotes().find((x) => x.id === CLIP_ID);
      const m = n && n.attachments ? n.attachments.find((a) => a.id === meta.id) : null;
      if (m) m.local = true;
      const app = window.__noetApp;
      if (app) app.setState({ notes: liveNotes().slice() }, () => app.persist && app.persist());
      UI.toast('Kept — permanent copy in your noet folder.');
      UI.render();
    } catch (e) { UI.toast('"' + meta.name + '" was not kept: ' + clipError(e) + '. Check the folder is connected and try again; files on the relay expire after 48h.', true, 10000); }
  },
  async clearAll() {
    // one click, everything gone, everywhere: note text + every attachment,
    // local files AND relay blobs, then an immediate push so the other machine
    // drops it all on its next pull. Intentionally unconfirmed — this note is
    // a shuttle, not a archive (2026-09-15: "immediately")
    const app = window.__noetApp;
    const n = this.activeNote();
    if (!n) return;
    const isClip = n.id === CLIP_ID;
    for (const a of (n.attachments || [])) {
      if (a.local) await this.dropBytes(n.id, a);
      if (isClip && Sync.on()) Sync.deleteAttachment(a).catch((e) => UI.toast('Relay delete failed: ' + e.message, true));
    }
    n.attachments = [];
    n.html = '';
    n.updated = Date.now();
    if (app) app.setState({ notes: liveNotes().slice() }, () => {
      app.persist && app.persist();
      if (app.state.activeId === n.id) { app._loaded = null; app.loadEditor(true); }
    });
    Backups.schedule();
    if (isClip && Sync.on()) {
      // the clear-mark rides the next envelope and outlives it: any machine that
      // has seen this mark rejects content pushed by one that hasn't
      Sync.clearTs = Math.max(Date.now(), (Sync.clearTs || 0) + 1);
      Sync.push();
    }
    UI.render();
    // "everywhere" only when the relay is set up: with no relay the Clear stays on this device
    UI.toast(isClip ? (Sync.on() ? 'Cleared everywhere — text and all files removed.' : deviceSync() ? 'Clipboard cleared, here and on your paired devices.' : 'Clipboard cleared — text and all files removed.') : 'Note cleared.');
  },
  async remove(meta) {
    const app = window.__noetApp;
    if (app && app.flushEditor) app.flushEditor();
    const n = this.activeNote();
    if (!n || !n.attachments) return;
    n.attachments = n.attachments.filter((a) => a.id !== meta.id);
    for (const u of [this._objUrls[meta.id], this._thumbs.get(meta.id)]) if (u) URL.revokeObjectURL(u);
    delete this._objUrls[meta.id]; delete this._objFiles[meta.id]; this._thumbs.delete(meta.id);
    // an inline image leaves the text with its file (the panel lists inline images since
    // 2026-11-05, so × reaches them): the placeholder would render nothing
    if (Att.within(n.html, meta.id)) {
      const ed = document.getElementById('ed');
      if (ed && ed.dataset.tkNote === n.id) { this.dropRefs(ed, meta.id); n.html = this.stripObjUrls(ed.innerHTML); }
      else { const tp = document.createElement('template'); tp.innerHTML = '<div>' + n.html + '</div>'; this.dropRefs(tp.content.firstChild, meta.id); n.html = tp.content.firstChild.innerHTML; }
    }
    n.updated = Date.now();   // a change sync can see: dirty = updated differs from the shadow
    if (meta.local) await this.dropBytes(n.id, meta);
    if (app) app.setState({ notes: liveNotes().slice() }, () => app.persist && app.persist());
    if ((n.id === CLIP_ID) && Sync.on()) {
      Sync.deleteAttachment(meta).catch((e) => UI.toast('Relay delete failed: ' + e.message, true));
      Sync.push();
    }
    UI.render();
  },
  /* Attach (the eyebrow, the phone's 📎, /attach, Settings, the panel): every chosen file is an
     ATTACHMENT, images included (2026-11-05, the owner: "images need to be able to be inline or as
     attachments"). Images go into the text by pasting or dropping them on it, or with Insert
     image (pickImages); either way they can be switched later (place()). */
  pickFiles() {
    const inp = document.getElementById('__x-file');
    if (!inp) {
      const i = document.createElement('input');
      i.id = '__x-file'; i.type = 'file'; i.multiple = true; i.style.display = 'none';
      i.addEventListener('change', () => { const f = Array.from(i.files || []); i.value = ''; if (f.length) Attach.addFiles(f); });
      document.body.appendChild(i);
    }
    document.getElementById('__x-file').click();
  },
  /* Insert image: images only, inline in the text at the cursor (the last place the caret stood
     in this note), or at the end of the note when it never stood in it */
  pickImages() {
    if (!document.getElementById('__x-img')) {
      const i = document.createElement('input');
      i.id = '__x-img'; i.type = 'file'; i.multiple = true; i.accept = 'image/*'; i.style.display = 'none';
      i.addEventListener('change', () => { const f = Array.from(i.files || []); i.value = ''; if (f.length) Attach.insertImages(f); });
      document.body.appendChild(i);
    }
    document.getElementById('__x-img').click();
  },
  async insertImages(files) {
    const n = this.activeNote();
    const ed = document.getElementById('ed');
    if (n && ed && ed.dataset.tkNote === n.id && !ed.contains(document.activeElement)) {
      // the picker took the focus: put the caret back where it stood, or at the end
      const c = this._caret;
      const r = document.createRange();
      if (c && c.note === n.id && ed.contains(c.range.startContainer)) { r.setStart(c.range.startContainer, c.range.startOffset); r.setEnd(c.range.endContainer, c.range.endOffset); }
      else { r.selectNodeContents(ed); r.collapse(false); }
      ed.focus({ preventScroll: true });
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    }
    // the picker's accept= is advice: a non-image that gets through is attached, as a drop would
    const rest = files.filter((f) => !this.isImage({ type: f.type, name: f.name }));
    if (rest.length) await this.addFiles(rest);
    for (const f of files) if (rest.indexOf(f) < 0) await this.insertInline(f);
  },
  /* ---- inline or attachment (2026-11-05) ----
     An image attachment is INLINE when the note's body holds its <img data-noet-att="ID">, and an
     ATTACHMENT (a chip under the note) when it does not. The body decides, never meta.inline: the
     sync engine's toBody() never carried that flag, so on the synced library 5,402 of 5,879 images
     had lost it (read-only audit of the service DB, 2026-11-05) and every synced copy showed them
     twice, in the text AND as chips. place() still writes the flag to match (the MCP's
     set_attachment_inline does the same), for the readers that only see the metadata.
     Documents are always attachments. Notes.dc.html keeps a copy of inBody (attInBody) for the
     row it renders before this file loads: change both. */
  isImage(meta) {
    return /^image\//.test((meta && meta.type) || '') || /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test((meta && meta.name) || '');
  },
  inBody(note, meta) {
    return !!(note && meta) && this.isImage(meta) && Att.within(note.html, meta.id);
  },
  /* the caret's last place in the note, as the user put it (a click, tap or key in #ed:
     hookEditorTransfers): where Insert image and "Inline" put an image when the focus has gone
     to a picker, the viewer or a panel */
  _caret: null,
  noteCaret() {
    const ed = document.getElementById('ed');
    const s = window.getSelection && window.getSelection();
    if (!ed || !s || !s.rangeCount || !ed.contains(s.anchorNode)) return;
    this._caret = { note: ed.dataset.tkNote || '', range: s.getRangeAt(0).cloneRange() };
  },
  /* where an image moved into the text goes: on a line of its own after the block holding the
     caret (into that block if it is an empty line), else at the end of the note (into a trailing
     empty line if there is one). It never splits a sentence: the user is in the viewer or a panel,
     not typing. `root` is #ed or a parsed copy of the html. */
  placeImg(root, meta, noteId) {
    const doc = root.ownerDocument || document;
    const img = doc.createElement('img');
    Att.set(img, meta.id);
    img.setAttribute('alt', meta.name || 'image');
    img.setAttribute('style', 'max-width:100%;border-radius:8px;margin:4px 0;');
    const emptyLine = (el) => !!el && el.nodeType === 1 && /^(DIV|P)$/.test(el.tagName) && !el.textContent.trim() && !el.querySelector('img,hr,table,iframe,video,a');
    const c = this._caret;
    let block = null;
    if (c && c.note === noteId && root.contains(c.range.startContainer) && c.range.startContainer !== root) {
      block = c.range.startContainer;
      while (block && block.parentNode !== root) block = block.parentNode;
    } else if (c && c.note === noteId && c.range.startContainer === root) {
      block = root.childNodes[Math.max(0, c.range.startOffset - 1)] || null;
    }
    if (!block) {
      let last = root.lastChild;
      while (last && last.nodeType === 3 && !last.textContent.trim()) last = last.previousSibling;
      if (emptyLine(last)) { last.textContent = ''; last.appendChild(img); return img; }
      const d = doc.createElement('div'); d.appendChild(img); root.appendChild(d); return img;
    }
    if (emptyLine(block)) { block.textContent = ''; block.appendChild(img); return img; }
    const d = doc.createElement('div'); d.appendChild(img);
    root.insertBefore(d, block.nextSibling);
    return img;
  },
  /* every inline copy of an attachment leaves the text; a line that held nothing else goes too */
  dropRefs(root, id) {
    root.querySelectorAll('[data-noet-live="' + id + '"]').forEach((el) => el.remove());
    root.querySelectorAll(Att.sel('img') + ',a[href^="#att-"]').forEach((img) => {
      if (Att.id(img) !== id && img.getAttribute('href') !== '#att-' + id) return;
      const p = img.parentNode;
      img.remove();
      if (p && p !== root && p.nodeType === 1 && /^(DIV|P)$/.test(p.tagName) && !p.textContent.trim() && !p.querySelector('img,hr,table,iframe,video,a')) p.remove();
    });
  },
  /* switch an image of the open note between inline and attachment. Same attachment id, same
     stored bytes (nothing is uploaded, copied or renamed: AGENTS "blob names are part of the
     storage path"); only the note's html and the flag change, so it saves, backs up and syncs as
     any edit does (cloud: the dirty note is pushed; the Clipboard: the relay envelope). */
  place(id, inline) {
    const app = window.__noetApp;
    if (!app || !app.state) return false;
    if (app.flushEditor) app.flushEditor();   // typing waiting for its 1s save is committed first
    const n = this.activeNote();
    const meta = n && (n.attachments || []).find((a) => a.id === id);
    if (!meta || !this.isImage(meta)) return false;
    if (this.inBody(n, meta) === !!inline) return true;   // already there
    const ed = document.getElementById('ed');
    let html, placed = null;
    if (ed && ed.dataset.tkNote === n.id) {
      // the open editor: change its DOM (what the user sees), then store that
      if (inline) placed = this.placeImg(ed, meta, n.id); else this.dropRefs(ed, id);
      html = this.stripObjUrls(ed.innerHTML);
    } else {
      const tp = document.createElement('template');
      tp.innerHTML = '<div>' + (n.html || '') + '</div>';
      const root = tp.content.firstChild;
      if (inline) this.placeImg(root, meta, n.id); else this.dropRefs(root, id);
      html = root.innerHTML;
    }
    this.storeEdit(n, html, id, { inline: !!inline });
    if (placed) {
      this.hydrateInline();
      try { placed.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
    UI.render();
    return true;
  },
  /* one image edit of a note (place, size), stored as any edit is: a newer `updated`, the app's
     own setState + persist, a backup, a push (the Clipboard's relay; the cloud's dirty note) */
  storeEdit(n, html, id, patch) {
    const app = window.__noetApp;
    const now = Math.max(Date.now(), (n.updated || 0) + 1);
    const notes = app.state.notes.map((x) => x.id !== n.id ? x : Object.assign({}, x, {
      html, updated: now,
      attachments: patch ? (x.attachments || []).map((a) => a.id === id ? Object.assign({}, a, patch) : a) : (x.attachments || [])
    }));
    app.setState({ notes }, () => app.persist && app.persist());
    Backups.schedule();
    if (n.id === CLIP_ID && Sync.on()) Sync.push();
    if (Cloud.on()) Cloud.pushDirty();
  },
  /* ---- Thumbnail or Large (2026-11-05, the owner: "The images must be large enough to allow the
     person to follow along and understand") ----
     An inline image is a THUMBNAIL (the default, as every image was before) or LARGE: the full
     width of the note's text, its own aspect ratio, never past its natural size, following the
     window. Large is `data-noet-size="large"` on the img IN THE TEXT, never a metadata flag: the
     sync engine's toBody() carries only id/name/type/size/added of an attachment (the lesson of
     meta.inline above), while the text reaches every copy, backup, the mirror and the MCP. An
     image that is an attachment (a chip) has no size. */
  sizeOf(note, id) {
    const h = String((note && note.html) || '');
    const i = Att.marks(id).findIndex((m) => h.indexOf(m) >= 0);
    if (i < 0) return '';
    const at = h.indexOf(Att.marks(id)[i]), s = h.lastIndexOf('<img', at), e = h.indexOf('>', at);
    return new RegExp('\\s' + ATT_NS[i] + 'size="large"', 'i').test(h.slice(s, e + 1)) ? 'large' : 'thumb';
  },
  isLarge(img) { return Att.isLarge(img); },
  /* every inline copy of an image takes the size; the open editor's DOM is changed in place (the
     user sees it at once) and stored, like place() */
  setSize(id, size) {
    const app = window.__noetApp;
    if (!app || !app.state) return false;
    if (app.flushEditor) app.flushEditor();
    const n = this.activeNote();
    const meta = n && (n.attachments || []).find((a) => a.id === id);
    if (!meta || !this.isImage(meta) || !this.inBody(n, meta)) return false;
    const large = size === 'large';
    if ((this.sizeOf(n, id) === 'large') === large) return true;   // already that size
    const resize = (root) => root.querySelectorAll(Att.sel('img')).forEach((img) => {
      if (Att.id(img) !== id) return;
      Att.setLarge(img, large);
      img.style.cssText = this.SIZE_STYLE[large ? 'large' : 'thumb'];
    });
    const ed = document.getElementById('ed');
    let html;
    if (ed && ed.dataset.tkNote === n.id) { resize(ed); html = this.stripObjUrls(ed.innerHTML); }
    else {
      const tp = document.createElement('template');
      tp.innerHTML = '<div>' + (n.html || '') + '</div>';
      resize(tp.content.firstChild);
      html = tp.content.firstChild.innerHTML;
    }
    this.storeEdit(n, html, id, null);
    UI.render();
    return true;
  },
  /* AI cleanup rebuilds a note's html from Markdown, which has no size: an image that was Large
     before stays Large after */
  carrySizes(oldHtml, newHtml) {
    const large = new Set();
    for (const tag of String(oldHtml || '').match(/<img\b[^>]*>/gi) || []) {
      for (const p of ATT_NS) {
        const id = (new RegExp('\\s' + p + 'att="([^"]+)"').exec(tag) || [])[1];
        if (!id) continue;
        if (new RegExp('\\s' + p + 'size="large"', 'i').test(tag)) large.add(id);
        break;   // the first namespace the tag carries is the authoritative one
      }
    }
    return String(newHtml || '').replace(/<img\b[^>]*>/gi, (tag) => {
      if (![...large].some((id) => Att.within(tag, id))) return tag;
      const add = ATT_NS.filter((p) => tag.indexOf(p + 'att="') >= 0 && tag.indexOf(p + 'size=') < 0).map((p) => ' ' + p + 'size="large"').join('');
      return tag.replace(/^<img\b/i, (m) => m + add);
    });
  },
  /* a small picture of an image attachment for its chip (the row under the note, the panel). ''
     until the bytes are at hand; then the app renders again and the chip shows it. */
  _thumbs: new Map(),
  _thumbWait: new Map(),
  thumbUrl(meta) {
    if (!meta || !this.isImage(meta)) return '';
    const M = mirror();
    const u0 = M ? M.urlFor(meta) : this._thumbs.get(meta.id);
    if (u0) return u0;
    const w = this._thumbWait.get(meta.id);
    if (w && (w === 1 || Date.now() < w)) return '';   // loading, or failed: try again in a minute
    this._thumbWait.set(meta.id, 1);
    if (M) {
      // iOS: the mirror fetches it (want() resolves when it is on disk); asked once, not per render
      M.want(meta, 120000).then((ok) => {
        if (ok) { this._thumbWait.delete(meta.id); this.renderSoon(); } else this._thumbWait.set(meta.id, Date.now() + 60000);
      }, () => this._thumbWait.set(meta.id, Date.now() + 60000));
      return '';
    }
    this.fileFor(meta).then(async (file) => {
      const url = file && await viewUrl(meta, file);
      if (!file) { this._thumbWait.set(meta.id, Date.now() + 60000); return; }
      this._thumbWait.delete(meta.id);
      this._thumbs.set(meta.id, url);
      if (this._thumbs.size > 80) { const k = this._thumbs.keys().next().value; URL.revokeObjectURL(this._thumbs.get(k)); this._thumbs.delete(k); }
      this.renderSoon();
    }, () => this._thumbWait.set(meta.id, Date.now() + 60000));
    return '';
  },
  /* an attachment's bytes on the web, from wherever this copy has them (Attach.open's order) */
  async fileFor(meta) {
    let file = await this.readLocal(meta);
    if (!file && Cloud.held[meta.id]) file = Cloud.held[meta.id];
    if (!file && Cloud.on()) { try { file = await Cloud.fetchAtt(meta); } catch (e) {} }
    if (!file && Sync.on() && (this.activeNote() || {}).id === CLIP_ID) { try { file = await Sync.fetchAttachment(meta); } catch (e) {} }
    return file || null;
  },
  _renderTimer: null,
  renderSoon() {
    if (this._renderTimer) return;
    this._renderTimer = setTimeout(() => {
      this._renderTimer = null;
      const app = window.__noetApp;
      if (app && typeof app.setState === 'function') { try { app.setState({}); } catch (e) {} }
    }, 0);
  },
  /* images pasted or dropped into the note body go INLINE at the caret;
     everything else becomes a regular attachment chip */
  async addOrInline(files) {
    const imgs = files.filter((f) => /^image\//.test(f.type || ''));
    const rest = files.filter((f) => !/^image\//.test(f.type || ''));
    if (rest.length) await Attach.addFiles(rest);
    for (const img of imgs) await Attach.insertInline(img);
  },
  async insertInline(file) {
    const app = window.__noetApp;
    const n = this.activeNote();
    if (!n || !app) { UI.toast('Open a note first.', true); return; }
    const meta = {
      id: (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2)),
      name: this.safeName(file.name || 'image.png'), type: file.type || 'image/png',
      size: file.size, added: Date.now(), local: false, inline: true
    };
    let wrote = false;
    const M = mirror();
    if (M) { try { wrote = await M.addLocal(meta, file); } catch (e) { UI.toast('Could not store image: ' + e.message, true); return; } }
    else if (this.canStore()) wrote = await this.writeLocal(meta.id, meta.name, file);
    if (wrote && !M) meta.local = true;
    // FS-less web device with cloud sync (plan defect 7): hold the bytes for the upload
    // step instead of dropping them — `Cloud.on() && wrote` below never uploaded these
    if (!wrote && Cloud.on() && n.id !== CLIP_ID) Cloud.holdAtt(meta, file);
    n.attachments = (n.attachments || []).concat([meta]);
    // place the inline image at the caret
    const ed = document.getElementById('ed');
    if (ed) {
      ed.focus();
      document.execCommand('insertHTML', false,
        '<img ' + Att.attrs(meta.id) + ' alt="' + escHtml(meta.name) + '" style="max-width:100%;border-radius:8px;margin:4px 0;">');
    }
    n.updated = Date.now();
    app.setState({ notes: liveNotes().slice() }, () => app.persist && app.persist());
    Backups.schedule();
    if (n.id === CLIP_ID && Sync.on()) Sync.uploadAttachment(meta, file).catch(() => {});
    // markCloudAtt used to run here, writing the SAME key uploadPending reads as "already
    // uploaded" — so every inline image from a storage-folder device was marked done and
    // never sent (plan defect 7; the ~24 referenced-but-missing blobs on server)
    if (Cloud.on()) Cloud.pushDirty();
    this.hydrateInline();
    UI.render();
  },
  /* an imported attachment's bytes (Import's zip __migration/ payloads), kept where this copy
     keeps bytes: the iOS mirror, else IndexedDB / the storage folder ('local'), else held for the
     cloud upload ('held'). false = nowhere: the importer says so. */
  async keepBytes(meta, blob) {
    if (!meta || !blob) return false;
    const file = new File([blob], meta.name, { type: meta.type || blob.type || '' });
    const M = mirror();
    if (M) { try { return (await M.addLocal(meta, file)) ? 'mirror' : false; } catch (e) { return false; } }
    if (this.canStore() && await this.writeLocal(meta.id, meta.name, file)) return 'local';
    if (Cloud.on()) { Cloud.holdAtt(meta, file); return 'held'; }
    return false;
  },
  _objUrls: {},
  _objFiles: {},
  _hydrateTimer: null,
  scheduleHydrate() {
    clearTimeout(this._hydrateTimer);
    this._hydrateTimer = setTimeout(() => this.hydrateInline(), 150);
  },
  markCloudAtt(id) {
    try {
      const m = JSON.parse(localStorage.getItem('noet.cloud.atts') || '{}');
      m[id] = 1;
      localStorage.setItem('noet.cloud.atts', JSON.stringify(m));
    } catch (e) {}
  },
  /* give <img data-noet-att> elements real srcs from disk/cloud; runs after
     renders and note switches */
  hydrateInline() {
    const ed = document.getElementById('ed');
    if (!ed) return;
    ed.querySelectorAll(Att.sel('img')).forEach((img) => Att.settle(img));
    ed.querySelectorAll(Att.sel('img', ':not([src])')).forEach(async (img) => {
      const id = Att.id(img);
      const n = this.activeNote();
      const meta = n && (n.attachments || []).find((a) => a.id === id);
      if (!meta) { img.remove(); return; }  // attachment gone
      // PDFs/STLs/etc. can't render as images — become an inline attachment link
      if (!/^image\//.test(meta.type || '') && !/\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(meta.name || '')) {
        const a = document.createElement('a');
        Att.setLink(a, id);
        a.href = '#att-' + id;
        a.textContent = '📎 ' + meta.name;
        // accent-INK: link text in the accent's text colour (raw accent was 2:1 on light paper)
        a.style.cssText = 'color:var(--accent-ink,#cba6f7);text-decoration:none;border:1px solid var(--line-2,#313244);border-radius:8px;padding:2px 8px;font-size:12.5px;cursor:pointer;';
        img.replaceWith(a);
        return;
      }
      const M = mirror();
      if (M) {
        // iOS: straight from the mirror (convertFileSrc — no bytes over the bridge);
        // not there yet -> fetch it first and re-hydrate when it lands
        const u = M.urlFor(meta);
        if (!u) { M.want(meta); return; }
        img.src = u;
        this.thumb(img, meta, () => Attach.open(meta));
        return;
      }
      // ONE object URL per attachment id for the session, reused (an id's bytes never change).
      // It used to be re-made and the old one revoked on every hydrate: boot hydrates twice and
      // loadEditor rewrites #ed, so an img still loading the first URL failed (WebKit logged it).
      const show = (u, f) => { img.src = u; this.thumb(img, meta, () => Viewer.show(meta, f)); };
      if (this._objUrls[id] && this._objFiles[id]) { show(this._objUrls[id], this._objFiles[id]); return; }
      let file = await this.readLocal(meta);
      if (!file && Cloud.held[meta.id]) file = Cloud.held[meta.id];
      if (!file && Cloud.on()) { try { file = await Cloud.fetchAtt(meta); } catch (e) {} }
      if (!file && Sync.on() && n.id === CLIP_ID) { try { file = await Sync.fetchAttachment(meta); } catch (e) {} }
      if (!file) return;   // leave unsourced; retried on next hydrate
      const url = await viewUrl(meta, file);
      if (!this._objUrls[id] || !this._objFiles[id]) { this._objUrls[id] = url; this._objFiles[id] = file; }
      show(this._objUrls[id], this._objFiles[id]);
    });
    this.hydrateVideos(ed);
  },
  // thumbnail treatment (2026-09-11): inline images render compact —
  // several renders per hardware note at max-width ate the whole editor —
  // and a click opens the full-size image in the viewer. max-height caps
  // without upscaling small images; style is applied here, on hydration,
  // so it holds regardless of the style string the persisted html carries.
  // LARGE (2026-11-05, data-noet-size="large"): a block as wide as the note's text at most,
  // width:auto so a small screenshot is never blown up past its own pixels, height:auto so
  // it keeps its shape, and the max-width follows the window.
  SIZE_STYLE: {
    thumb: 'max-width:100%;max-height:132px;width:auto;height:auto;' +
      'border-radius:8px;border:1px solid var(--line-2,#313244);margin:4px 6px 4px 0;cursor:zoom-in;',
    large: 'display:block;box-sizing:border-box;max-width:100%;max-height:none;width:auto;height:auto;' +
      'border-radius:8px;border:1px solid var(--line-2,#313244);margin:12px 0 14px;cursor:zoom-in;'
  },
  /* a video attachment linked in the text plays in place. The player is view-only
     furniture: data-noet-live elements never reach the stored note. */
  isVideo(meta) { return !!meta && /^video\/[\w.-]+$/i.test(meta.type || ''); },
  hydrateVideos(ed) {
    ed.querySelectorAll('a[href^="#att-"]').forEach((link) => {
      const after = link.nextElementSibling;
      if (after && after.hasAttribute('data-noet-live')) return;
      const id = link.getAttribute('href').slice(5);
      const n = this.activeNote();
      const meta = n && (n.attachments || []).find((a) => a.id === id);
      if (!this.isVideo(meta)) return;
      const box = document.createElement('span');
      box.setAttribute('data-noet-live', id);
      box.setAttribute('contenteditable', 'false');
      box.style.cssText = 'display:block;margin:6px 0 10px;';
      link.after(box);
      const load = async () => {
        const M = mirror();
        let url = M ? M.urlFor(meta) : this._objUrls[id];
        if (!url && M) { M.want(meta); box.remove(); return; }   // re-hydrated when it lands
        if (!url) {
          let file = await this.readLocal(meta);
          if (!file && Cloud.held[id]) file = Cloud.held[id];
          if (!file && Cloud.on()) { try { file = await Cloud.fetchAtt(meta); } catch (e) {} }
          if (!file) { box.remove(); return; }     // the link still opens it
          url = this._objUrls[id] || await viewUrl(meta, file);
          this._objUrls[id] = url; this._objFiles[id] = file;
        }
        const v = document.createElement('video');
        v.controls = true; v.preload = 'metadata'; v.setAttribute('playsinline', '');
        v.style.cssText = 'display:block;max-width:100%;max-height:420px;border-radius:8px;background:#000;';
        v.src = url;
        box.replaceChildren(v);
      };
      if (meta.size <= 20 * 1048576) { load(); return; }
      const b = document.createElement('button');    // a big file is fetched when asked for
      b.type = 'button'; b.className = 'b';
      b.textContent = '▶ Play here (' + $fmt.size(meta.size) + ')';
      b.onclick = () => { b.disabled = true; b.textContent = 'Loading…'; load(); };
      box.appendChild(b);
    });
  },
  thumb(img, meta, onOpen) {
    img.style.cssText = this.SIZE_STYLE[this.isLarge(img) ? 'large' : 'thumb'];
    img.title = meta.name;
    img.onclick = (ev) => { ev.preventDefault(); onOpen(); };
  },
  stripObjUrls(html) {
    if (String(html || '').includes('data-noet-live')) {
      const tp = document.createElement('template'); tp.innerHTML = html;
      tp.content.querySelectorAll('[data-noet-live]').forEach((el) => el.remove());
      html = tp.innerHTML;
    }
    // persisted note html keeps data-noet-att placeholders, never blob: urls
    // (an SVG attachment is shown from a data: URL; only an attachment's img loses that one)
    return String(html || '').replace(/(<img[^>]*?)\ssrc="blob:[^"]*"/g, '$1')
      .replace(new RegExp('<img\\b[^>]*\\s(?:' + ATT_NS.join('|') + ')att=[^>]*>', 'g'), (tag) => tag.replace(/\ssrc="data:image\/svg\+xml[^"]*"/, ''));
  }
};

/* =============== pop-out: a note in its own window (2026-11-05) ===============
   the owner: "should we also allow notes to pop out and then they can resize to whatever is good for
   the person reading it and allow images to resize with it?" A note opens in its own resizable
   window (pop.html) to read beside the thing you are doing; its Large images follow that window.

   READ-ONLY BY CONSTRUCTION. pop.html loads no app script: no store, no Web Lock, no sync, so it
   cannot write the library or race this window for it (a second app tab would take the store's
   lock the moment this one reloaded). It shows what THIS window sends over BroadcastChannel
   'noet-pop': the stored note (title, html, text size, theme tokens) and the bytes of its
   images, sent once per window. It follows every save (a 700 ms check while a pop-out is open,
   and right after a save); Edit in noet brings this window forward on the note. A reload of
   either side reconnects: pop.html asks again ('want'), a booting app says 'hello'.
     pop -> app   want {id, have:[att ids it holds]} · beat {id} · bye {id} · edit {id}
     app -> pop   note {id, title, html, updated, size, css, files:{attId: Blob}} · gone {id} · hello
   Desk web only: never on the phone layout or in the iOS app (no windows there). */
const PopOut = {
  ch: null,
  watch: new Map(),   // note id -> { sig, have: Set of att ids the window holds, at: last word from it }
  timer: null,
  /* a web copy that can open windows: never the iOS app (iPad included). The phone LAYOUT is the
     app's own rule (popOutOk in Notes.dc.html: no button, no menu item while compact). */
  available() {
    return typeof BroadcastChannel === 'function' && !nativeStore() && !(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  },
  start() {
    if (this.ch || typeof BroadcastChannel !== 'function') return;
    this.ch = new BroadcastChannel('noet-pop');
    this.ch.onmessage = (e) => this.onMsg(e.data || {});
    this.whenReady(() => this.ch.postMessage({ t: 'hello' }));   // a window left open across a reload asks again
  },
  /* nothing is sent before the app has read the library: a booting app answering at once said
     "deleted" to a window that asked during the reload (its notes were still []) */
  ready() { const app = window.__noetApp; return !!(app && app.booted && app.state); },
  _waiting: [],
  whenReady(fn) {
    if (this.ready()) { fn(); return; }
    this._waiting.push(fn);
    if (this._readyIv) return;
    this._readyIv = setInterval(() => {
      if (!this.ready()) return;
      clearInterval(this._readyIv); this._readyIv = null;
      const q = this._waiting.splice(0); q.forEach((f) => { try { f(); } catch (e) {} });
    }, 250);
  },
  open(id) {
    const app = window.__noetApp;
    if (!id || !this.available() || (app && app.state && app.state.compact)) return false;
    if (app && app.flushEditor) app.flushEditor();   // the window shows the stored note: store the typing first
    this.start();
    const S = window.screen || {}, aw = S.availWidth || 1440, ah = S.availHeight || 900;
    const w = Math.round(Math.min(880, Math.max(520, aw * 0.42))), h = Math.round(Math.max(480, Math.min(1040, ah - 64)));
    const left = Math.round((S.availLeft || 0) + aw - w - 24), top = Math.round((S.availTop || 0) + 32);
    const win = window.open('./pop.html#' + encodeURIComponent(id), 'noet-pop-' + id,
      'popup=yes,width=' + w + ',height=' + h + ',left=' + left + ',top=' + top);
    if (!win) { UI.toast('The window was blocked. Allow pop-ups for this site, then try again.', true, 8000); return false; }
    try { win.focus(); } catch (e) {}
    return true;
  },
  onMsg(m) {
    if (!m || typeof m.id !== 'string') return;
    const w = this.watch.get(m.id);
    if (m.t === 'want') {
      this.watch.set(m.id, { sig: '', have: new Set(Array.isArray(m.have) ? m.have : []), at: Date.now() });
      this.whenReady(() => { this.send(m.id); this.arm(); });
    } else if (m.t === 'beat') {
      if (this.ch) this.ch.postMessage({ t: 'here', id: m.id });   // the window knows this one is still here
      if (w) w.at = Date.now(); else { this.watch.set(m.id, { sig: '', have: new Set(), at: Date.now() }); this.whenReady(() => { this.send(m.id); this.arm(); }); }
    } else if (m.t === 'bye') {
      this.watch.delete(m.id);
    } else if (m.t === 'edit') {
      const app = window.__noetApp, P = window.__noetPlatform;
      if (!app || (P && P.web && P.web.readOnly)) return;   // the window that can edit opens it
      if (app.state.notes.some((n) => n.id === m.id)) { if (app.state.compact === false && app.state.activeId !== m.id) app.openNote(m.id); try { window.focus(); } catch (e) {} }
    }
  },
  arm() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 700);
  },
  /* what the window shows changed: the note (a save advances `updated`), or the theme */
  sigOf(n) { return n ? n.updated + '|' + (n.title || '') + '|' + (n.fontSize || 1) + '|' + document.documentElement.style.cssText : 'gone'; },
  tick() {
    const app = window.__noetApp;
    if (!this.ready()) return;
    const now = Date.now();
    for (const [id, w] of this.watch) {
      if (now - w.at > 75000) { this.watch.delete(id); continue; }   // its window stopped beating: closed
      const n = app.state.notes.find((x) => x.id === id);
      if (this.sigOf(n) !== w.sig) this.send(id);
    }
    if (!this.watch.size) { clearInterval(this.timer); this.timer = null; }
  },
  changed() { if (this.watch.size) setTimeout(() => this.tick(), 0); },
  async send(id) {
    const app = window.__noetApp, w = this.watch.get(id);
    if (!this.ready() || !w || !this.ch) return;
    const n = app.state.notes.find((x) => x.id === id);
    w.sig = this.sigOf(n);
    if (!n) { this.ch.postMessage({ t: 'gone', id }); return; }
    // the note's own text size: the root's --edsize is the OPEN note's (size setting × its zoom)
    const root = document.documentElement, active = app.state.notes.find((x) => x.id === app.state.activeId);
    const base = parseFloat(getComputedStyle(root).getPropertyValue('--edsize')) / ((active && active.fontSize) || 1);
    const size = Math.round((base || 17) * (n.fontSize || 1) * 100) / 100;
    // the bytes of each image in the text that window does not hold yet
    const files = {};
    for (const a of (n.attachments || [])) {
      if (w.have.has(a.id) || !Attach.inBody(n, a)) continue;
      let f = Attach._objFiles[a.id] || null;
      if (!f) { try { f = await Attach.fileFor(a); } catch (e) { f = null; } }
      if (f) { files[a.id] = new Blob([f], { type: viewType(a, f) }); w.have.add(a.id); }
    }
    const P = window.__noetPlatform;
    this.ch.postMessage({ t: 'note', v: 1, id, title: n.title || '', html: n.html || '', updated: n.updated || 0, archived: !!n.archived,
      size, css: root.style.cssText, files, ro: !!(P && P.web && P.web.readOnly) });
  }
};

/* =============== native file hand-off (iOS) =============== */

/* A file the in-app viewer holds -> a real path for QuickLook / the share sheet. The
   mirrored copy is used when there is one; otherwise the bytes go to Caches/noet-view. */
const NativeFiles = {
  async pathFor(meta, file) {
    const M = mirror();
    if (M) { const u = M.urlFor(meta); if (u) return M.viewPath(meta, M.abs(M.fileOf(meta))); }
    const FS2 = window.Capacitor.Plugins.Filesystem;
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
    const w = await FS2.writeFile({ path: 'noet-view/' + (meta.id || 'x') + '__' + Attach.safeName(meta.name), data: b64, directory: 'CACHE', recursive: true });
    const p = decodeURIComponent(String(w.uri).replace(/^file:\/\//, ''));
    // QuickLook / the share sheet show the file's NAME: link it under the display name
    return M ? M.viewPath(meta, p) : p;
  },
  async quickLook(meta, file) {
    try { await window.Capacitor.Plugins.FileViewer.openDocumentFromLocalPath({ path: await this.pathFor(meta, file) }); }
    catch (e) { UI.toast('Could not open: ' + ((e && e.message) || e), true); }
  },
  async share(meta, file) {
    try { await window.Capacitor.Plugins.Share.share({ title: meta.name, url: 'file://' + encodeURI(await this.pathFor(meta, file)) }); }
    catch (e) { if (!/cancel/i.test(String(e && e.message))) UI.toast('Could not share: ' + ((e && e.message) || e), true); }
  }
};

/* =============== viewer =============== */

/* lazy loader for the Office-preview libraries — fetched from a CDN only at
   the moment an Office file is first previewed, so the app itself stays
   fully self-hosted and nothing loads until it's needed */
const _libCache = {};
function loadLib(file, pick) {
  /* work profiles: only the bundled same-origin copy (./<file>), never the CDN */
  if (workProfile()) file = './' + String(file).split('/').pop();
  if (!_libCache[file]) {
    _libCache[file] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = file;
      s.onload = () => {
        const lib = pick();
        lib ? res(lib) : rej(new Error('library loaded but did not expose its API'));
      };
      s.onerror = () => rej(new Error('could not load ' + file));
      document.head.appendChild(s);
    });
  }
  return _libCache[file];
}
function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* An attachment's name and type come from anywhere (sync, MCP, a shared file), and a blob: URL
   runs on the app's own origin. So bytes are only ever shown under a type from this list, never
   under one the browser would run. An SVG runs its script when opened as a document, so it gets
   a data: URL instead (no origin). */
function viewType(meta, file) {
  const type = String((meta && meta.type) || (file && file.type) || '').toLowerCase().split(';')[0].trim();
  const ext = ((/\.([a-z0-9]+)$/i.exec((meta && meta.name) || '') || [])[1] || '').toLowerCase();
  if (ext === 'svg' || /svg/.test(type)) return 'image/svg+xml';
  if (ext === 'pdf' || type === 'application/pdf') return 'application/pdf';
  // no "+" in audio/video subtypes: "video/x+xml" is an XML document to a browser
  if (/^(image\/(png|jpe?g|gif|webp|avif|bmp|tiff|heic|heif|x-icon|vnd\.microsoft\.icon)|(audio|video)\/[\w.-]+)$/.test(type)) return type;
  if (/^text\/|[\/+](xml|json|javascript)$/.test(type) || /^(txt|md|csv|json|log|html?|xhtml|xml|js|css)$/.test(ext)) return 'text/plain;charset=utf-8';
  return 'application/octet-stream';
}
/* the URL an <img> or the viewer shows an attachment from */
function viewUrl(meta, file) {
  const type = viewType(meta, file), blob = new Blob([file], { type });
  if (type !== 'image/svg+xml') return Promise.resolve(URL.createObjectURL(blob));
  // every byte as %XX: the URL also goes into style strings, where ";", "'" or "(" would cut it short
  return blob.arrayBuffer().then((b) => 'data:image/svg+xml,' + Array.from(new Uint8Array(b), (c) => '%' + (c < 16 ? '0' : '') + c.toString(16)).join(''));
}
/* A rendered office document (docx, pptx) is live DOM on the app's origin. Its hyperlinks come from
   the file's own relationships, so a javascript: target would run when clicked. Only web and mail
   links keep an href; anything else is dropped, and the rest of the markup has no handlers. */
function scrubPreview(root) {
  root.querySelectorAll('*').forEach((el) => {
    Array.from(el.attributes).forEach((a) => { if (/^on/i.test(a.name) || a.name.toLowerCase() === 'srcdoc') el.removeAttribute(a.name); });
  });
  /* every href, namespaced ones too (an SVG <a xlink:href> is a live link) */
  root.querySelectorAll('*').forEach((el) => {
    const link = el.localName.toLowerCase() === 'a';
    Array.from(el.attributes).forEach((at) => {
      const name = at.localName.toLowerCase();
      if (name === 'action' || name === 'formaction' || name === 'ping') { el.removeAttributeNode(at); return; }
      if (name !== 'href') return;
      let proto = '';
      try { proto = new URL(at.value, 'https://x.invalid/').protocol; } catch (e) {}
      /* links leave the app; pictures and shapes may also point inside the document */
      const ok = proto === 'http:' || proto === 'https:' || (link ? proto === 'mailto:' : proto === 'blob:' || /^\s*data:(image|font)\//i.test(at.value));
      if (!ok) el.removeAttributeNode(at);
      else if (link) { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
    });
  });
  /* animate and set can write an href after the scrub has run */
  root.querySelectorAll('script, iframe, object, embed, frame, frameset, link, meta, base, animate, set').forEach((el) => el.remove());
  return root;
}
const Viewer = {
  url: null,
  /* a message on the desk (loading, no preview, an error): a small card of paper */
  note(stage, msg, isErr) {
    const d = document.createElement('div');
    d.className = 'xv-note';
    if (isErr) d.dataset.err = '1';
    d.textContent = msg;
    stage.appendChild(d);
    return d;
  },
  /* The viewer (Option D phase 7): the dialog's paper, a head of chips (the name, Open, Remove,
     Save to Downloads / Share…, ×), the file on the desk colour. The DOM shape is what the iOS
     probe reads (the private iOS test probe viewerGeom): #__x-viewer > box > [head, stage], the name span is
     the head's first child, and the buttons' texts are "Open", "Remove", "Save to Downloads" /
     "Share…". The look is the .xv-* rules in UI.css(). (A mammoth-era docHtml() / styleDoc()
     pair that nothing called any more was removed with the inline styles.) */
  show: async function (meta, file) {
    this.close();
    // the switches below read where and how big the image is from the stored text: an image put in
    // the text a moment ago is only in #ed until its 1 s save, so store that first
    { const app = window.__noetApp; if (app && app.flushEditor) app.flushEditor(); }
    const dlg = document.createElement('div');
    dlg.id = '__x-viewer';
    dlg.addEventListener('click', (e) => { if (e.target === dlg) this.close(); });
    const box = document.createElement('div');
    box.className = 'xv-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', meta.name);
    const head = document.createElement('div');
    head.className = 'xv-head';
    const nm = document.createElement('span');
    nm.className = 'xv-name';
    nm.title = meta.name;
    const fnm = document.createElement('span'), fsz = document.createElement('span');
    fnm.className = 'xv-fn'; fsz.className = 'xv-sz';
    fnm.textContent = meta.name; fsz.textContent = ' · ' + $fmt.size(meta.size);
    nm.appendChild(fnm); nm.appendChild(fsz);
    const chip = (label) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'b'; b.textContent = label; return b; };
    const op = chip('Open');
    op.title = 'Open in a full browser tab (native PDF/image previewer, print, download)';
    op.onclick = () => {
      const type = viewType(meta, file);
      let blob = new Blob([file], { type });
      if (type === 'image/svg+xml') {
        // the picture inside a page that may run nothing; as source text when there is no preview
        blob = /^data:image\/svg\+xml,/.test(this.url || '')
          ? new Blob(['<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">' +
              '<title>' + escHtml(meta.name) + '</title><img src="' + this.url + '">'], { type: 'text/html' })
          : new Blob([file], { type: 'text/plain;charset=utf-8' });
      }
      window.open(URL.createObjectURL(blob), '_blank');
    };
    const rm = chip('Remove');
    rm.title = 'Delete this file from the note (and from the relay)';
    rm.onclick = () => { this.close(); Attach.remove(meta); setTimeout(() => UI.panel('atts'), 50); };
    const dl = chip('Save to Downloads');
    dl.classList.add('p');
    dl.onclick = () => {
      const a = document.createElement('a');
      // saved, never shown: a browser that ignored `download` must still not run it
      const u = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }));
      a.href = u; a.download = meta.name;
      document.body.appendChild(a); a.click(); a.remove();
    };
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'xv-x';
    x.setAttribute('aria-label', 'Close'); x.title = 'Close (Esc)';
    x.innerHTML = XI.x;
    x.onclick = () => this.close();
    const nativeUi = !!(window.__noetPlatform && window.__noetPlatform.native);
    const stage = document.createElement('div');
    stage.className = 'xv-stage';
    if (nativeUi) {
      // iOS: full screen, clear of the status bar / Dynamic Island and the home indicator
      // (the bar used to sit under the clock, with a grey band below the box)
      dlg.style.padding = '0';
      box.style.cssText = 'width:100vw;min-width:0;height:100%;border:0;border-radius:0;';
      head.style.padding = 'calc(env(safe-area-inset-top) + 8px) calc(env(safe-area-inset-right) + 10px) 8px calc(env(safe-area-inset-left) + 12px)';
      head.style.gap = '8px';
      stage.style.paddingBottom = 'env(safe-area-inset-bottom)';
      // "Open" = QuickLook (zoom, markup), "Save to Downloads" = the share sheet, and the
      // destructive Remove sits apart from them and asks first
      op.title = 'Open in QuickLook';
      op.onclick = () => NativeFiles.quickLook(meta, file);
      dl.textContent = 'Share…';
      dl.onclick = () => NativeFiles.share(meta, file);
      rm.style.marginLeft = '14px';
      rm.classList.add('xv-rm');
      rm.onclick = () => {
        if (!window.confirm('Remove "' + meta.name + '" from this note?')) return;
        this.close(); Attach.remove(meta); setTimeout(() => UI.panel('atts'), 50);
      };
      head.appendChild(nm); head.appendChild(op); head.appendChild(dl); head.appendChild(rm); head.appendChild(x);
    } else {
      head.appendChild(nm); head.appendChild(op); head.appendChild(rm); head.appendChild(dl); head.appendChild(x);
    }
    const t = (meta.type || '').split('/')[0];
    const ext = (meta.name.match(/\.([a-z0-9]+)$/i) || [])[1] || '';
    const docStage = () => {   // scrollable document pane for converted Office files (pages on the desk)
      stage.style.alignItems = 'stretch';
      stage.style.justifyContent = 'stretch';
      const wrap = document.createElement('div');
      wrap.className = 'xv-doc';
      stage.style.display = 'block';
      return wrap;
    };
    if (t === 'image' && nativeUi) {
      // phone: fit-to-WIDTH (a tall screenshot used to shrink to a sliver under
      // fit-to-box), scroll vertically, pinch (WebKit gesture events) or double-tap
      // to zoom up to 6x; "Open" hands it to QuickLook for the full native viewer
      const img = document.createElement('img');
      this.url = await viewUrl(meta, file);
      img.src = this.url;
      stage.style.alignItems = 'flex-start';
      stage.style.justifyContent = 'flex-start';
      stage.style.touchAction = 'pan-x pan-y';
      let sc = 1, base = 1;
      const apply = () => { img.style.width = (sc * 100) + '%'; };
      img.style.cssText = 'display:block;flex:none;width:100%;max-width:none;height:auto;margin:0 auto;';
      stage.addEventListener('gesturestart', (e) => { e.preventDefault(); base = sc; });
      stage.addEventListener('gesturechange', (e) => { e.preventDefault(); sc = Math.min(6, Math.max(1, base * (e.scale || 1))); apply(); });
      stage.addEventListener('gestureend', (e) => { e.preventDefault(); });
      img.addEventListener('dblclick', (e) => { e.preventDefault(); sc = sc > 1 ? 1 : 2.5; apply(); });
      img.dataset.zoom = '1';
      this.zoom = (v) => { sc = v; apply(); return img.getBoundingClientRect().width; };
      stage.appendChild(img);
    } else if (Attach.isVideo(meta)) {
      const v = document.createElement('video');
      this.url = await viewUrl(meta, file);
      v.controls = true; v.setAttribute('playsinline', '');
      v.src = this.url;
      v.style.cssText = 'max-width:100%;max-height:100%;';
      stage.appendChild(v);
    } else if (t === 'image') {
      const img = document.createElement('img');
      this.url = await viewUrl(meta, file);
      img.src = this.url;
      img.style.cssText = 'max-width:100%;max-height:100%;object-fit:contain;';
      stage.appendChild(img);
    } else if (meta.type === 'application/pdf' || ext === 'pdf') {
      const fr = document.createElement('iframe');
      this.url = await viewUrl(meta, file);
      fr.src = this.url;
      fr.style.cssText = 'width:100%;height:100%;border:none;background:#fff;';
      stage.appendChild(fr);
    } else if (ext === 'docx' || meta.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      // docx-preview renders true formatting (fonts, images, headers, page breaks) —
      // the same library Noet uses; mammoth only produced flattened text
      const loading = this.note(stage, 'Rendering document…');
      // sequential: docx-preview's UMD factory reads window.JSZip at script-exec
      // time, so jszip must be fully loaded FIRST (a race here yields a zipless
      // docx-preview that dies on loadAsync)
      loadLib('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js', () => window.JSZip)
        .then(() => loadLib('https://cdn.jsdelivr.net/npm/docx-preview@0.3.5/dist/docx-preview.min.js', () => window.docx))
        .then(async (docx) => {
        const wrap = docStage();   // the pages lie on the desk colour (.xv-doc)
        const page = document.createElement('div');
        page.style.cssText = 'display:flex;justify-content:center;';
        wrap.appendChild(page);
        await docx.renderAsync(file, page, null, {
          inWrapper: true, ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
          breakPages: true, ignoreLastRenderedPageBreak: true, experimental: false,
          renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true
        });
        loading.remove();
        stage.appendChild(scrubPreview(wrap));
        // docx-preview emits page-shaped blocks on a white sheet — retheme lightly
        wrap.querySelectorAll('.docx-wrapper').forEach((w) => {
          w.style.background = 'transparent';
          w.style.padding = '0';
          w.style.gap = '18px';
          w.style.columnCount = '1';
        });
        wrap.querySelectorAll('section.docx').forEach((sec) => {
          sec.style.boxShadow = '0 2px 14px rgba(0,0,0,.4)';
          sec.style.margin = '0 0 18px';
          sec.style.background = '#fff';
        });
      }).catch((e) => { loading.remove(); this.note(stage, 'Could not render this document: ' + e.message, true); });
    } else if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' ||
               /spreadsheet/.test(meta.type) || meta.type === 'text/csv') {
      const loading = this.note(stage, 'Reading spreadsheet…');
      loadLib('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', () => window.XLSX).then(async (XLSX) => {
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const sheets = wb.SheetNames.map((n) => ({
          name: n,
          rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' })
        }));
        loading.remove();
        const wrap = docStage();
        wrap.style.padding = '0';
        wrap.style.display = 'flex';
        wrap.style.flexDirection = 'column';
        // spreadsheets are paper documents: white sheet, dark text, light grid —
        // regardless of theme (in Letterpress the dark rail made them unreadable)
        stage.style.background = '#ffffff';
        wrap.style.background = '#ffffff';
        wrap.style.color = '#1e293b';
        // Excel-style sheet tabs (Noet's model): click to switch sheets. They are the app's tabs
        // standing on the index colour; the open one is the sheet's white paper (.xv-sheets)
        if (sheets.length > 1) {
          const bar = document.createElement('div');
          bar.className = 'xv-sheets';
          bar.setAttribute('role', 'tablist');
          sheets.forEach((sh, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.setAttribute('role', 'tab');
            b.textContent = sh.name;
            const activate = () => {
              bar.querySelectorAll('button').forEach((x) => { x.dataset.on = '0'; x.setAttribute('aria-selected', 'false'); });
              b.dataset.on = '1'; b.setAttribute('aria-selected', 'true');
              pane.innerHTML = '';
              renderSheet(sh);
            };
            b.onclick = activate;
            bar.appendChild(b);
            if (i === 0) setTimeout(activate, 0);
          });
          wrap.appendChild(bar);
        }
        const pane = document.createElement('div');
        pane.className = 'xv-sheetpane';
        wrap.appendChild(pane);
        const renderSheet = (sh) => {
          if (!sh.rows.length) {
            pane.innerHTML = '<div class="xv-empty">No data in this sheet</div>';
            return;
          }
          const tbl = document.createElement('table');
          tbl.style.cssText = 'border-collapse:collapse;font-size:12.5px;color:#1e293b;background:#fff;';
          sh.rows.forEach((row, ri) => {
            const tr = document.createElement('tr');
            row.forEach((cell) => {
              const td = document.createElement(ri === 0 ? 'th' : 'td');
              td.textContent = cell == null ? '' : String(cell);
              td.style.cssText = 'border:1px solid #d0d7de;padding:4px 10px;white-space:nowrap;' +
                (ri === 0 ? 'background:#f1f3f5;font-weight:600;color:#111827;' : '');
              tr.appendChild(td);
            });
            tbl.appendChild(tr);
          });
          pane.appendChild(tbl);
        };
        if (sheets.length === 1) renderSheet(sheets[0]);
        stage.appendChild(wrap);
      }).catch((e) => { loading.remove(); this.note(stage, 'Could not read this spreadsheet: ' + e.message, true); });
    } else if (ext === 'pptx' || meta.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
      const loading = this.note(stage, 'Rendering slides…');
      loadLib('https://cdn.jsdelivr.net/npm/pptx-preview@1.0.7/dist/pptx-preview.umd.min.js', () => (window.pptxPreview || window.PptxPreview || window['pptx-preview'])).then(async (mod) => {
        const Ctor = mod && (mod.default || mod.Preview || mod.init ? mod : (window.pptxPreview ? window.pptxPreview : mod));
        const wrap = docStage();   // the slides lie on the desk colour (.xv-doc)
        try {
          const inst = new (Ctor.Preview || Ctor)({ wrapper: wrap });
          await (inst.preview ? inst.preview(await file.arrayBuffer()) : Ctor.preview(wrap, await file.arrayBuffer()));
          loading.remove();
          stage.appendChild(scrubPreview(wrap));
        } catch (e) {
          wrap.remove();
          loading.remove();
          this.note(stage, 'This slideshow could not be rendered in-app (' + e.message + ') — use Save to Downloads.', true);
        }
      }).catch(() => { loading.remove(); this.note(stage, 'No in-app renderer for slideshows — use Save to Downloads.', true); });
    } else if (ext === 'txt' || ext === 'md' || t === 'text') {
      const txt = await file.text();
      const pre = document.createElement('pre');
      pre.className = 'xv-pre';   // plain text on the sheet's paper, in the mono face
      pre.textContent = txt.slice(0, 400000);
      stage.style.display = 'block';
      stage.appendChild(pre);
    } else if (ext === 'doc' || ext === 'ppt') {
      this.note(stage, 'Legacy ' + ext.toUpperCase() + ' format — no in-app renderer for pre-2007 Office files. Use Save to Downloads; re-saving as .' + ext + 'x in Office/Preview enables in-app preview.', true);
    } else {
      this.note(stage, 'No in-app preview for this type — use Save to Downloads.');
    }
    box.appendChild(head); box.appendChild(stage);
    /* an image of the open note: where it shows, Inline or Attachment (2026-11-05). A foot of its
       own, AFTER the stage: the iOS probe reads box > [head, stage] and the head's buttons. */
    const owner = Attach.activeNote();
    if (Attach.isImage(meta) && owner && (owner.attachments || []).some((a) => a.id === meta.id)) {
      const foot = document.createElement('div');
      foot.className = 'xv-foot';
      const said = document.createElement('span');
      said.className = 'xv-said';
      said.setAttribute('aria-live', 'polite');
      /* two labelled groups: where it is (Show as) and, while it is in the text, how big (Size) */
      const grp = (kind, words, seg) => {
        const d = document.createElement('div');
        d.className = 'xv-grp'; d.dataset.grp = kind;
        const lab = document.createElement('span');
        lab.className = 'xv-fl'; lab.textContent = words;
        d.appendChild(lab); d.appendChild(seg);
        return d;
      };
      const sizeSeg = sizeSwitch(meta, (v, msg) => { said.textContent = msg; });
      const sizeGrp = grp('size', 'Size', sizeSeg);
      const showSize = () => { sizeGrp.hidden = !Attach.inBody(Attach.activeNote(), meta); sizeSeg.sync(); };
      foot.appendChild(grp('place', 'Show as', placeSwitch(meta, (v, msg) => { said.textContent = msg; showSize(); })));
      foot.appendChild(sizeGrp);
      foot.appendChild(said);
      showSize();
      if (nativeUi) { stage.style.paddingBottom = '0'; foot.style.paddingBottom = 'calc(env(safe-area-inset-bottom) + 10px)'; }
      box.appendChild(foot);
    }
    dlg.appendChild(box);
    document.body.appendChild(dlg);
    this.onKey = (e) => { if (e.key === 'Escape') this.close(); };
    window.addEventListener('keydown', this.onKey);
  },
  close() {
    const el = document.getElementById('__x-viewer');
    if (el) el.remove();
    if (this.url) { URL.revokeObjectURL(this.url); this.url = null; }
    if (this.onKey) { window.removeEventListener('keydown', this.onKey); this.onKey = null; }
  }
};

/* The Inline / Attachment switch for one image of the open note (the viewer's foot, the attachments
   panel's rows): two options in Settings' option language (.dk-opt tokens), a radio group. Its
   state is read from the note's body every time (Attach.inBody), never remembered. */
function placeSwitch(meta, after) {
  return segSwitch('place', 'Show ' + meta.name + ' inline or as an attachment',
    [['inline', 'Inline', XI.img], ['attached', 'Attachment', XI.clip]],
    () => Attach.inBody(Attach.activeNote(), meta) ? 'inline' : 'attached',
    (v) => {
      if (!Attach.place(meta.id, v === 'inline')) { UI.toast('Could not move ' + meta.name + '.', true); return false; }
      // say what happened: by the caller (the viewer's foot says it in place), else a toast
      const said = v === 'inline' ? meta.name + ' is now inline in the note.' : meta.name + ' is now an attachment.';
      if (after) after(v, said); else UI.toast(said);
      return true;
    });
}
/* Thumbnail / Large for one INLINE image of the open note (2026-11-05): the same control, next to
   Inline / Attachment wherever that one is (the viewer's foot, the attachments panel's rows), and
   shown only while the image is in the text. Read from the text every time (Attach.sizeOf). */
function sizeSwitch(meta, after) {
  return segSwitch('size', 'Size of ' + meta.name + ' in the note',
    [['thumb', 'Thumbnail', XI.thumb], ['large', 'Large', XI.large]],
    () => Attach.sizeOf(Attach.activeNote(), meta.id) === 'large' ? 'large' : 'thumb',
    (v) => {
      if (!Attach.setSize(meta.id, v)) { UI.toast('Could not resize ' + meta.name + '.', true); return false; }
      const said = v === 'large' ? meta.name + ' now shows large in the note.' : meta.name + ' now shows as a thumbnail.';
      if (after) after(v, said); else UI.toast(said);
      return true;
    });
}
/* a two-option radio group in Settings' option language: div.xseg[data-seg] > button.xopt[data-<key>]
   (data-place / data-size), each an icon and a word. `read` says which is on, `choose` makes one so
   (false = it did not happen). g.sync() re-reads it. */
function segSwitch(key, label, opts, read, choose) {
  const g = document.createElement('div');
  g.className = 'xseg';
  g.dataset.seg = key;
  g.setAttribute('role', 'radiogroup');
  g.setAttribute('aria-label', label);
  const sync = () => {
    const on = read();
    g.querySelectorAll('button').forEach((b) => {
      const v = b.dataset[key] === on;
      b.dataset.on = v ? '1' : '0'; b.setAttribute('aria-checked', String(v)); b.tabIndex = v ? 0 : -1;
    });
  };
  const pick = (v) => {
    const b = g.querySelector('[data-' + key + '="' + v + '"]');
    if (!b || b.dataset.on === '1') return;
    if (choose(v)) sync();
  };
  for (const [v, word, ic] of opts) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'xopt'; b.dataset[key] = v; b.setAttribute('role', 'radio');
    b.innerHTML = ic + '<span></span>';
    b.lastChild.textContent = word;
    b.addEventListener('click', (e) => { e.stopPropagation(); pick(v); });
    g.appendChild(b);
  }
  // a radio group's keys: ← → (↑ ↓) move AND choose
  g.addEventListener('keydown', (e) => {
    if (!/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const cur = g.querySelector('[data-on="1"]');
    const to = cur && cur.dataset[key] === opts[0][0] ? opts[1][0] : opts[0][0];
    pick(to);
    const nb = g.querySelector('[data-' + key + '="' + to + '"]'); if (nb) nb.focus();
  });
  sync();
  g.sync = sync;
  return g;
}

/* =============== UI: panels + toasts, in the app's Option D language =============== */

/* Line icons for the extras layer (24-unit grid, drawn with the current colour; class xi). */
const XI = (() => {
  const s = (d) => '<svg class="xi" viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>';
  return {
    x: s('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
    clip: s('<path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7l-7.8 7.8a1.7 1.7 0 0 1-2.4-2.4L14.8 7.3"/>'),
    relay: s('<path d="M4 8.5h15M15.5 5l3.5 3.5-3.5 3.5M20 15.5H5M8.5 12 5 15.5 8.5 19"/>'),
    warn: s('<path d="M12 4.5l8.5 15h-17z"/><path d="M12 10v4.2M12 17h.01"/>'),
    lock: s('<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>'),
    img: s('<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 15.5l-4.5-4.5-8.5 8"/>'),
    /* Thumbnail: a small picture beside lines of text; Large: a picture the width of the text */
    thumb: s('<rect x="3.5" y="5.5" width="8" height="7" rx="1.5"/><path d="M15 7h5.5M15 11h4M3.5 16h17M3.5 19.5h11"/>'),
    large: s('<rect x="3.5" y="4" width="17" height="11.5" rx="2"/><path d="M3.5 19.5h17"/>'),
    /* open in its own window: a window with an arrow leaving it */
    popout: s('<path d="M13.5 4.5h6v6M19.5 4.5l-8 8"/><path d="M17.5 13.5v4.5a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5V8A1.5 1.5 0 0 1 6 6.5h4.5"/>')
  };
})();

const UI = {
  els: {},
  css() {
    const st = document.createElement('style');
    st.id = '__x-css';
    /* Tokens are the app's role tokens (noet-theme.js, written on <html> by applyVars); each
       carries its Mocha value as the fallback. Panels and the viewer are the dialog's paper
       (OptionD-Settings), their rows are option cards, their buttons the eyebrow's chips with an
       ink / accent primary; toasts are the selection bubble's ink. Words are set in the chrome's
       own face (--appfont: Letterpress's serif; the sans elsewhere), as the menus. Under 700px (the phone, the
       app's compact width) a panel is a bottom sheet and the viewer fills the screen, with 44px
       targets. Every #__x-* id and every string is unchanged. */
    st.textContent = [
      /* ---- the panel: a scrim that scrolls, a dialog centred on it (as Settings) ---- */
      '#__x-panel{position:fixed;inset:0;z-index:110;display:flex;align-items:flex-start;justify-content:center;padding:32px 24px;box-sizing:border-box;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;background:var(--scrim,rgba(8,8,14,.7));-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);}',
      '#__x-panel::-webkit-scrollbar{display:none;}',
      '#__x-panel,#__x-panel *{box-sizing:border-box;}',
      '#__x-panel .card{position:relative;flex:none;width:min(560px,100%);margin:auto;padding:24px 28px 28px;overflow-x:hidden;background:var(--sheet-bg,#1e1e2e);color:var(--text,#cdd6f4);border:1px solid var(--line-2,rgba(205,214,244,.11));border-radius:18px;box-shadow:var(--dialog-shadow,0 60px 120px -30px rgba(0,0,0,.85));font:14px/1.5 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));animation:x-pop .16s ease-out;}',
      '#__x-panel[data-kind=ai] .card{max-height:calc(100dvh - 240px);overflow-y:auto;scrollbar-width:none;}',
      'html.tk-compact #__x-panel[data-kind=ai] .card{max-height:100dvh;}',
      '#__x-panel .hd{display:flex;align-items:flex-start;gap:12px;margin-bottom:4px;}',
      '#__x-panel .hdt{flex:1 1 auto;min-width:0;}',
      '#__x-panel h3{margin:0;font-family:var(--serif,Georgia,serif);font-size:23px;font-weight:600;line-height:1.2;letter-spacing:-.01em;color:var(--text,#cdd6f4);overflow-wrap:anywhere;}',
      '#__x-panel .sub{margin-top:5px;font-size:12.5px;line-height:1.5;color:var(--mute,#82869e);}',
      '#__x-panel .esc{flex:none;margin-top:6px;font:500 11px/1 var(--kbd-family,system-ui,sans-serif);color:var(--esc-fg,#8c90a6);padding:3px 5px;border-radius:5px;background:var(--set-esc-bg,rgba(205,214,244,.05));border:1px solid var(--set-esc-line,rgba(205,214,244,.07));}',
      '#__x-panel button.x{flex:none;display:inline-grid;place-items:center;width:30px;height:30px;padding:0;border:0;border-radius:8px;background:var(--set-tile,rgba(205,214,244,.05));color:var(--set-x-fg,#82869e);cursor:pointer;}',
      '#__x-panel button.x:hover{background:var(--fill-2,rgba(205,214,244,.07));color:var(--text,#cdd6f4);}',
      '.xi{width:16px;height:16px;flex:none;display:block;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;}',
      /* labels, fields, small-caps heads, sections */
      '#__x-panel label{display:block;margin:18px 0 6px;font-size:12.5px;font-weight:500;line-height:1.4;color:var(--set-label,#a6adc8);}',
      '#__x-panel .lnote{font-weight:400;color:var(--mute,#82869e);}',
      '#__x-panel .cap{display:block;margin:20px 0 8px;font-size:var(--label-size,11px);font-weight:600;letter-spacing:var(--label-track,.09em);text-transform:uppercase;color:var(--mute,#82869e);}',
      '#__x-panel input[type=text],#__x-panel input[type=password]{display:block;width:100%;max-width:100%;height:38px;margin:0;padding:0 12px;border-radius:9px;border:1px solid var(--line-2,rgba(205,214,244,.11));background:var(--field,rgba(205,214,244,.05));color:var(--text,#cdd6f4);font:13.5px var(--appfont,var(--sans,system-ui,sans-serif));outline:none;-webkit-appearance:none;appearance:none;}',
      '#__x-panel input[type=text]:focus,#__x-panel input[type=password]:focus{border-color:var(--accent-deep,#cba6f7);box-shadow:0 0 0 1px var(--accent-deep,#cba6f7);}',
      '#__x-panel input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:var(--accent-deep,#cba6f7);}',
      '#__x-panel .sech{margin:26px 0 0;padding-top:22px;border-top:1px solid var(--line,rgba(205,214,244,.07));font-family:var(--serif,Georgia,serif);font-size:18px;font-weight:600;line-height:1.3;color:var(--text,#cdd6f4);}',
      '#__x-panel .grp + .grp{margin-top:22px;padding-top:4px;border-top:1px solid var(--line,rgba(205,214,244,.07));}',
      '#__x-panel .box{margin-top:2px;padding:13px 15px 14px;border-radius:12px;border:1px solid var(--opt-line,rgba(205,214,244,.11));background:var(--opt-bg,rgba(205,214,244,.02));}',
      '#__x-panel .box > .st:first-child,#__x-panel .box > .hint:first-child{margin-top:0;}',
      '#__x-panel .box .hint{color:var(--opt-mute,#82869e);}',
      /* the chips (the eyebrow's Attach / Clear) and the primary action (ink on paper, the accent on dark) */
      '#__x-panel .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:14px 0 0;}',
      '#__x-panel .row > *{max-width:100%;min-width:0;}',
      '#__x-panel .row[hidden]{display:none;}',   // .row's own display beats [hidden]
      '#__x-panel button.b{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;margin:0;padding:0 13px;border-radius:8px;border:1px solid var(--chip-line,rgba(205,214,244,.07));background:var(--chip-bg,rgba(205,214,244,.05));color:var(--text-2,#bac2de);font:var(--chip-weight,400) 12.5px/1 var(--appfont,var(--sans,system-ui,sans-serif));white-space:nowrap;cursor:pointer;-webkit-appearance:none;appearance:none;}',
      '#__x-panel button.b:hover{background:var(--fill-2,rgba(205,214,244,.07));color:var(--text,#cdd6f4);}',
      '#__x-panel button.b.p{border-color:transparent;background:var(--primary-bg,#cba6f7);color:var(--primary-fg,#1e1e2e);font-weight:600;}',
      '#__x-panel button.b[aria-pressed=true]{border-color:transparent;background:var(--primary-bg,#cba6f7);color:var(--primary-fg,#1e1e2e);}',
      '#__x-panel button.b.p:hover{background:var(--primary-bg,#cba6f7);color:var(--primary-fg,#1e1e2e);filter:brightness(1.08);}',
      '#__x-panel button:focus-visible{outline:2px solid var(--accent-deep,#cba6f7);outline-offset:2px;}',
      /* words: status lines (what is true now) and hints (what a thing does) */
      '#__x-panel .st{margin:12px 0 0;font-size:13px;line-height:1.5;color:var(--text-2,#bac2de);overflow-wrap:anywhere;}',
      '#__x-panel .hint{margin:8px 0 0;font-size:12px;line-height:1.55;color:var(--mute,#82869e);overflow-wrap:anywhere;}',
      '#__x-panel .wc-code{margin:18px 0 0;font:500 34px/1.1 var(--mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;letter-spacing:.08em;color:var(--text,#cdd6f4);user-select:all;-webkit-user-select:all;}',
      '#__x-panel .st:empty,#__x-panel .hint:empty{display:none;}',
      /* AI cleanup: Model + Browse models, and the provider's searchable model list */
      '#__x-panel .mrow{display:flex;gap:8px;align-items:center;}',
      '#__x-panel .mrow input[type=text]{flex:1 1 auto;min-width:0;}',
      '#__x-panel .mrow button.b{flex:none;height:38px;}',
      '#__x-panel .mlist{margin-top:10px;}',
      '#__x-panel .mlist[hidden]{display:none;}',
      '#__x-panel .mrows{margin-top:8px;max-height:240px;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px;border-radius:12px;border:1px solid var(--opt-line,rgba(205,214,244,.11));background:var(--opt-bg,rgba(205,214,244,.02));}',
      '#__x-panel .mrows button.mi{display:flex;align-items:baseline;gap:10px;width:100%;min-height:34px;margin:0;padding:7px 10px;border:0;border-radius:8px;background:none;color:var(--text,#cdd6f4);font:13px/1.35 var(--appfont,var(--sans,system-ui,sans-serif));text-align:left;cursor:pointer;}',
      '#__x-panel .mrows button.mi:hover{background:var(--fill-2,rgba(205,214,244,.07));}',
      '#__x-panel .mrows button.mi[aria-selected=true]{background:var(--primary-bg,#cba6f7);color:var(--primary-fg,#1e1e2e);}',
      '#__x-panel .mrows .mid{flex:0 1 auto;min-width:0;overflow-wrap:anywhere;}',
      '#__x-panel .mrows .mnm{flex:1 1 auto;min-width:0;text-align:right;font-size:12px;color:var(--mute,#82869e);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#__x-panel .mrows button.mi[aria-selected=true] .mnm{color:inherit;}',
      '#__x-panel .mrows .mnone{padding:10px;font-size:12.5px;line-height:1.5;color:var(--mute,#82869e);}',
      '#__x-panel .warn{display:flex;align-items:flex-start;gap:8px;margin:10px 0 0;font-size:12.5px;line-height:1.5;color:var(--warn-ink,#fab387);}',
      '#__x-panel .warn .xi{width:15px;height:15px;margin-top:1px;}',
      '#__x-panel .chk{display:flex;align-items:center;gap:9px;margin:12px 0 0;font-size:13px;font-weight:400;color:var(--text-2,#bac2de);cursor:pointer;}',
      /* attachments: option-card rows (the paperclip = a file kept here, the ⇄ = a relay copy) */
      '#__x-panel .att{display:flex;align-items:center;gap:10px;min-height:44px;margin:0 0 6px;padding:4px 6px 4px 12px;border:1px solid var(--opt-line,rgba(205,214,244,.11));border-radius:10px;background:var(--opt-bg,rgba(205,214,244,.02));cursor:pointer;font-size:13.5px;}',
      '#__x-panel .hd + .att{margin-top:16px;}',
      '#__x-panel .att:hover{border-color:var(--line-2,rgba(205,214,244,.11));background:var(--fill-1,rgba(205,214,244,.05));}',
      '#__x-panel .att .ai{flex:none;display:grid;place-items:center;width:18px;color:var(--chip-icon,#9399b2);}',
      /* an image row: its picture (painted when the bytes are at hand; the picture glyph until then) */
      '#__x-panel .att .th{flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:6px;background:var(--fill-1,rgba(205,214,244,.05)) center / cover no-repeat;box-shadow:var(--thumb-ring,inset 0 0 0 1px rgba(205,214,244,.1));color:var(--chip-icon,#9399b2);}',
      '#__x-panel .att[data-img="1"]{padding-left:6px;}',
      '#__x-panel .att .ai[data-relay="1"]{color:var(--accent-ink,#cba6f7);}',
      '#__x-panel .att .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text,#cdd6f4);}',
      '#__x-panel .att .sz{flex:none;font-size:11.5px;white-space:nowrap;color:var(--opt-mute,#82869e);font-variant-numeric:tabular-nums;}',
      '#__x-panel .att[data-srch="1"]{flex-wrap:wrap;padding-bottom:7px;}',
      '#__x-panel .att .srch{order:8;flex:1 1 calc(100% - 40px);margin:-6px 0 0 28px;font-size:11.5px;line-height:1.35;color:var(--opt-mute,#82869e);}',
      '#__x-panel .att button{flex:none;display:inline-grid;place-items:center;min-width:30px;height:30px;margin:0;padding:0 8px;border:0;border-radius:7px;background:none;color:var(--icon,#7f849c);font:500 12px/1 var(--appfont,var(--sans,system-ui,sans-serif));cursor:pointer;}',
      '#__x-panel .att button:hover{background:var(--fill-2,rgba(205,214,244,.07));color:var(--text,#cdd6f4);}',
      '#__x-panel .att button[data-k="keep"]{border:1px solid var(--chip-line,rgba(205,214,244,.07));background:var(--chip-bg,rgba(205,214,244,.05));color:var(--text-2,#bac2de);font-weight:var(--chip-weight,400);}',
      '#__x-panel .empty{display:flex;flex-direction:column;align-items:center;gap:8px;margin-top:16px;padding:22px 18px;border:1px dashed var(--line-2,rgba(205,214,244,.11));border-radius:12px;text-align:center;font-size:12.5px;line-height:1.5;color:var(--mute,#82869e);}',
      '#__x-panel .empty .xi{width:20px;height:20px;color:var(--chip-icon,#9399b2);}',
      '@keyframes x-pop{from{opacity:0;transform:scale(.98);}to{opacity:1;transform:none;}}',
      '@keyframes x-sheetin{from{transform:translateY(16px);opacity:0;}to{transform:none;opacity:1;}}',
      /* ---- toasts: the bubble's ink, centred on the sheet on the desk (--tk-toast-x, written by
         the app) and above the gutter and the docked bar (--tk-toast-bottom); on the window's
         centre while a dialog, a panel or the viewer is open, and on the phone ---- */
      '#__x-jobs{position:fixed;right:16px;bottom:calc(env(safe-area-inset-bottom,0px) + 16px);z-index:140;display:flex;flex-direction:column;gap:8px;width:min(360px,calc(100vw - 32px));}',
      '#__x-jobs:empty{display:none;}',
      '#__x-jobs .job{box-sizing:border-box;padding:12px 14px;border-radius:11px;background:var(--bubble-bg,#11111b);color:var(--bubble-fg,#bac2de);border:1px solid var(--bubble-line,rgba(205,214,244,.13));box-shadow:var(--bubble-shadow,0 20px 40px -12px rgba(0,0,0,.75));font:13px/1.45 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));}',
      '#__x-jobs .job.bad{border-color:var(--toast-err,#f38ba8);}',
      '#__x-jobs .t{font-weight:600;margin-bottom:2px;}',
      '#__x-jobs .d{overflow-wrap:anywhere;}',
      '#__x-jobs .job{max-height:calc(100vh - 48px);overflow:auto;}',
      '.x-files{list-style:none;margin:8px 0 0;padding:0;max-height:min(220px,30vh);overflow:auto;}',
      '.x-files li{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:6px 0;border-top:1px solid var(--bubble-line,rgba(127,132,156,.3));}',
      '.x-files li > span{min-width:0;overflow-wrap:anywhere;}',
      '.x-files b,.x-files small{display:block;}',
      '.x-files small{font-size:11.5px;opacity:.75;}',
      '.x-files button{flex:none;white-space:nowrap;}',
      '#__x-jobs progress{width:100%;height:6px;margin-top:8px;}',
      '#__x-jobs .row{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:8px;}',
      '#__x-jobs button,#__x-jobs a{font:inherit;color:inherit;background:transparent;border:1px solid var(--bubble-line,rgba(205,214,244,.3));border-radius:8px;padding:4px 12px;cursor:pointer;text-decoration:none;}',
      '#__x-toasts{position:fixed;bottom:var(--tk-toast-bottom,52px);left:var(--tk-toast-x,50%);transform:translateX(-50%);z-index:130;display:flex;flex-direction:column;gap:8px;align-items:center;width:max-content;max-width:min(560px,calc(100vw - 32px));pointer-events:none;}',
      'html.tk-compact #__x-toasts,body:has(#__x-panel) #__x-toasts,body:has(#__x-viewer) #__x-toasts,body:has(.dk-setscrim) #__x-toasts{left:50%;}',
      /* over a dialog a toast drops to the window's foot (at 120px it covered a panel's chips: an
         error toast hid "Sign in with GitHub"); over a phone's bottom sheet it goes to the top */
      'body:has(#__x-panel) #__x-toasts,body:has(#__x-viewer) #__x-toasts,body:has(.dk-setscrim) #__x-toasts{bottom:16px;}',
      'html.tk-compact body:has(#__x-panel) #__x-toasts,html.tk-compact body:has(.dk-setscrim) #__x-toasts{top:calc(env(safe-area-inset-top,0px) + 12px);bottom:auto;}',
      /* What's New (a dialog whose button is at its foot, a bottom sheet on the phone): the top */
      'body:has(.dk-newsscrim) #__x-toasts{left:50%;top:calc(env(safe-area-inset-top,0px) + 12px);bottom:auto;}',
      /* the phone's open note has its formatting bar at the foot (63px + the home indicator; above
         the keyboard while typing): a toast stands 12px above it, not on it */
      'html.tk-compact[data-tk-pane="editor"] #__x-toasts{bottom:calc(75px + env(safe-area-inset-bottom,0px));}',
      'html.tk-compact.tk-kb[data-tk-pane="editor"] #__x-toasts{bottom:75px;}',
      '#__x-toasts .t{pointer-events:auto;display:flex;align-items:flex-start;gap:9px;box-sizing:border-box;max-width:100%;padding:10px 16px;border-radius:11px;background:var(--bubble-bg,#11111b);color:var(--bubble-fg,#bac2de);border:1px solid var(--bubble-line,rgba(205,214,244,.13));box-shadow:var(--bubble-shadow,0 20px 40px -12px rgba(0,0,0,.75));font:13px/1.45 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));cursor:pointer;animation:x-toastin .16s ease-out;}',
      '#__x-toasts .t.err{border-color:var(--toast-err,#f38ba8);}',
      '#__x-toasts .t.err::before{content:"";flex:none;width:7px;height:7px;margin-top:6px;border-radius:50%;background:var(--toast-err,#f38ba8);}',
      '@keyframes x-toastin{from{opacity:0;transform:translateY(6px);}to{opacity:1;transform:none;}}',
      /* ---- the read-only band (a second tab): a warm tint across the top of the window ---- */
      '#__x-rotab,#__x-driftband{position:fixed;top:0;left:0;right:0;z-index:140;display:flex;align-items:center;justify-content:center;gap:8px;min-height:32px;padding:6px 14px;box-sizing:border-box;background:var(--band-bg,#362b2c);color:var(--band-fg,#cdd6f4);border-bottom:1px solid var(--line-2,rgba(205,214,244,.11));font:500 13px/1.4 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));text-align:center;}',
      '#__x-driftband{top:auto;bottom:0;border-top:1px solid var(--line-2,rgba(205,214,244,.11));border-bottom:0;}',
      '#__x-rotab .xi{width:15px;height:15px;color:var(--band-icon,#fab387);}',
      /* ---- inline attachment links and thumbnails in a note (hydrated by extras). A link saved
         before phase 7 carries the raw accent inline; the role token wins over it here ---- */
      '#ed a[data-noet-att-link]{color:var(--accent-ink,#cba6f7) !important;border-color:var(--line-2,rgba(205,214,244,.11)) !important;}',
      /* ---- the attachment viewer: the dialog's paper, a head of chips, the file on the desk ---- */
      '#__x-viewer{position:fixed;inset:0;z-index:120;display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;background:var(--scrim,rgba(8,8,14,.7));-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);}',
      '#__x-viewer *{box-sizing:border-box;}',
      '#__x-viewer .xv-box{width:64vw;min-width:520px;max-width:100%;height:94vh;display:flex;flex-direction:column;overflow:hidden;background:var(--sheet-bg,#1e1e2e);border:1px solid var(--line-2,rgba(205,214,244,.11));border-radius:16px;box-shadow:var(--dialog-shadow,0 60px 120px -30px rgba(0,0,0,.85));animation:x-pop .16s ease-out;}',
      '#__x-viewer .xv-head{flex:none;display:flex;align-items:center;gap:8px;min-height:54px;padding:10px 12px 10px 20px;border-bottom:1px solid var(--line,rgba(205,214,244,.07));font:13px/1.3 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));color:var(--text,#cdd6f4);}',
      '#__x-viewer .xv-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#__x-viewer .xv-fn{font-weight:600;color:var(--text,#cdd6f4);}',
      '#__x-viewer .xv-sz{color:var(--mute,#82869e);font-variant-numeric:tabular-nums;}',
      '#__x-viewer button.b{flex:none;display:inline-flex;align-items:center;justify-content:center;height:32px;margin:0;padding:0 13px;border-radius:8px;border:1px solid var(--chip-line,rgba(205,214,244,.07));background:var(--chip-bg,rgba(205,214,244,.05));color:var(--text-2,#bac2de);font:var(--chip-weight,400) 12.5px/1 var(--appfont,var(--sans,system-ui,sans-serif));white-space:nowrap;cursor:pointer;-webkit-appearance:none;appearance:none;}',
      '#__x-viewer button.b:hover{background:var(--fill-2,rgba(205,214,244,.07));color:var(--text,#cdd6f4);}',
      '#__x-viewer button.b.p{border-color:transparent;background:var(--primary-bg,#cba6f7);color:var(--primary-fg,#1e1e2e);font-weight:600;}',
      '#__x-viewer button.b.p:hover{filter:brightness(1.08);}',
      '#__x-viewer button.xv-rm{color:var(--err-ink,#f38ba8);}',
      '#__x-viewer button.xv-x{flex:none;display:inline-grid;place-items:center;width:30px;height:30px;margin:0 0 0 4px;padding:0;border:0;border-radius:8px;background:var(--set-tile,rgba(205,214,244,.05));color:var(--set-x-fg,#82869e);cursor:pointer;}',
      '#__x-viewer button.xv-x:hover{background:var(--fill-2,rgba(205,214,244,.07));color:var(--text,#cdd6f4);}',
      '#__x-viewer button:focus-visible{outline:2px solid var(--accent-deep,#cba6f7);outline-offset:2px;}',
      '#__x-viewer .xv-stage{flex:1;min-height:0;overflow:auto;display:flex;align-items:center;justify-content:center;background:var(--stage,#181825);}',
      '#__x-viewer .xv-stage > img{box-shadow:0 18px 40px -18px rgba(0,0,0,.45);}',
      /* ---- Inline / Attachment (2026-11-05): an image's place, in Settings' option language
         (.dk-opt: opt-* tokens, contrast-tested on the dialog's paper). The viewer's foot holds it;
         so does each image row of the attachments panel. Selectors outrank the panel's row reset. ---- */
      '#__x-viewer .xv-foot{flex:none;display:flex;align-items:center;gap:12px;min-height:54px;padding:10px 20px;border-top:1px solid var(--line,rgba(205,214,244,.07));font:13px/1.3 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));color:var(--opt-mute,#82869e);}',
      '#__x-viewer .xv-said{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;}',
      /* Show as | Size (2026-11-05): two labelled groups parted by a hairline; Size only while the image is in the text */
      '#__x-viewer .xv-grp{flex:none;display:flex;align-items:center;gap:12px;}',
      '#__x-viewer .xv-grp + .xv-grp{margin-left:4px;padding-left:16px;border-left:1px solid var(--line-2,rgba(205,214,244,.11));}',
      '#__x-viewer .xv-grp[hidden],.xsegs .xseg[hidden]{display:none;}',
      /* the attachments panel: an image row's switches on a second line, under the name */
      '#__x-panel .att[data-img="1"]{flex-wrap:wrap;row-gap:2px;padding-bottom:8px;}',
      '#__x-panel .att .xsegs{order:9;flex:1 1 calc(100% - 52px);display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;margin-left:42px;cursor:default;}',
      '#__x-panel .att .xsegs .xseg + .xseg{padding-left:10px;border-left:1px solid var(--line-2,rgba(205,214,244,.11));}',
      '.xseg{flex:none;display:inline-flex;align-items:center;gap:6px;}',
      '#__x-viewer .xseg button.xopt,#__x-panel .xseg button.xopt{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:0;height:30px;margin:0;padding:0 12px 0 10px;border:1px solid var(--opt-line,rgba(205,214,244,.11));border-radius:8px;background:var(--opt-bg,rgba(205,214,244,.02));color:var(--opt-mute,#82869e);font:400 12.5px/1 var(--appfont,var(--sans,system-ui,sans-serif));white-space:nowrap;cursor:pointer;-webkit-appearance:none;appearance:none;}',
      '#__x-viewer .xseg button.xopt:not([data-on="1"]):hover,#__x-panel .xseg button.xopt:not([data-on="1"]):hover{background:var(--fill-1,rgba(205,214,244,.05));color:var(--text,#cdd6f4);}',
      '#__x-viewer .xseg button.xopt[data-on="1"],#__x-panel .xseg button.xopt[data-on="1"]{border-color:var(--opt-on-line,#cba6f7);background:var(--opt-on-bg,rgba(203,166,247,.08));color:var(--opt-on-fg,#cba6f7);font-weight:var(--on-weight,600);cursor:default;}',
      '.xseg button.xopt:focus-visible{outline:2px solid var(--accent-deep,#cba6f7);outline-offset:1px;}',
      '.xseg .xi{width:14px;height:14px;}',
      '#__x-viewer .xv-note{max-width:440px;margin:24px;padding:16px 20px;border-radius:12px;border:1px solid var(--line,rgba(205,214,244,.07));background:var(--sheet-bg,#1e1e2e);color:var(--mute,#82869e);font:13px/1.5 var(--appfont,var(--sans,system-ui,sans-serif));text-align:center;}',
      '#__x-viewer .xv-note[data-err="1"]{color:var(--err-ink,#f38ba8);}',
      '#__x-viewer .xv-doc{flex:1;overflow:auto;padding:18px;background:var(--stage,#181825);}',
      '#__x-viewer .xv-pre{min-height:100%;margin:0;padding:28px 36px;background:var(--sheet-bg,#1e1e2e);color:var(--text-2,#bac2de);font:13px/1.6 var(--mono,ui-monospace,Menlo,monospace);white-space:pre-wrap;}',
      /* a spreadsheet is a paper document (white, dark ink, a light grid) in every theme; its sheet
         tabs are the app's tabs, standing on the index colour */
      '#__x-viewer .xv-sheets{flex:none;display:flex;align-items:flex-end;gap:2px;padding:8px 12px 0;overflow-x:auto;background:var(--index-bg,#181825);border-bottom:1px solid var(--line-2,rgba(205,214,244,.11));}',
      '#__x-viewer .xv-sheets button{flex:none;height:31px;margin:0 0 -1px;padding:0 14px;border:1px solid transparent;border-bottom:0;border-radius:9px 9px 0 0;background:none;color:var(--text-3,#9399b2);font:12.5px/1 var(--appfont,var(--sans,system-ui,sans-serif));white-space:nowrap;cursor:pointer;}',
      '#__x-viewer .xv-sheets button:hover{color:var(--text,#cdd6f4);background:var(--fill-1,rgba(205,214,244,.05));}',
      '#__x-viewer .xv-sheets button[data-on="1"]{background:#ffffff;border-color:var(--line-2,rgba(205,214,244,.11));color:#1e293b;font-weight:600;}',
      '#__x-viewer .xv-sheetpane{flex:1;overflow:auto;padding:14px 16px;background:#ffffff;}',
      '#__x-viewer .xv-empty{padding:24px;text-align:center;font:13px var(--appfont,var(--sans,system-ui,sans-serif));color:#64748b;}',
      /* the phone (and any window under 700px): a bottom sheet, a full-screen viewer, 44px targets */
      '@media (max-width:700px){',
      '  #__x-panel{padding:0;}',
      '  #__x-panel .card{width:100%;margin:auto 0 0;padding:16px 16px calc(env(safe-area-inset-bottom,0px) + 24px);border-width:1px 0 0;border-radius:18px 18px 0 0;animation:x-sheetin .2s ease-out;}',
      '  #__x-panel .esc{display:none;}',
      '  #__x-panel .hd{align-items:center;}',
      '  #__x-panel h3{font-size:21px;}',
      '  #__x-panel button.x{width:44px;height:44px;border-radius:12px;}',
      '  #__x-panel input[type=text],#__x-panel input[type=password]{height:44px;font-size:16px;}',
      '  #__x-panel button.b{min-height:44px;padding:0 16px;font-size:14px;}',
      '  #__x-panel .att{min-height:52px;}',
      '  #__x-panel .att button{min-width:44px;height:44px;}',
      /* an image row wraps: picture, name, size and × on the first line, the switch under the name */
      '  #__x-panel .att[data-img="1"]{flex-wrap:wrap;row-gap:4px;padding-bottom:8px;}',
      '  #__x-panel .att .xsegs{flex-direction:column;align-items:stretch;gap:6px;}',
      '  #__x-panel .att .xsegs .xseg:not([hidden]){display:flex;}',
      '  #__x-panel .att .xsegs .xseg + .xseg{padding-left:0;border-left:0;}',
      '  #__x-panel .xseg button.xopt,#__x-viewer .xseg button.xopt{flex:1 1 0;height:44px;font-size:14px;}',
      '  #__x-viewer .xv-foot{gap:12px;padding:8px 12px 10px 16px;}',
      '  #__x-viewer .xv-foot{flex-wrap:wrap;row-gap:6px;}',
      '  #__x-viewer .xv-foot .xseg{flex:1 1 auto;}',
      '  #__x-viewer .xv-grp{flex:1 1 100%;}',
      '  #__x-viewer .xv-grp + .xv-grp{margin-left:0;padding-left:0;border-left:0;}',
      '  #__x-viewer .xv-fl{flex:none;width:58px;}',
      '  #__x-viewer .xv-said{flex:1 1 100%;order:3;text-align:left;white-space:normal;}',
      '  #__x-viewer .xv-said:empty{display:none;}',
      '  #__x-panel .chk{min-height:44px;margin-top:4px;}',
      '  #__x-panel .mrows button.mi{min-height:44px;align-items:center;}',
      '  #__x-viewer{padding:0;}',
      '  #__x-viewer .xv-box{width:100vw;min-width:0;height:100%;border:0;border-radius:0;}',
      /* the head wraps: the name and × on the first row, the chips sharing the second */
      '  #__x-viewer .xv-head{flex-wrap:wrap;gap:8px 6px;padding:calc(env(safe-area-inset-top,0px) + 6px) 8px 8px 14px;}',
      '  #__x-viewer .xv-name{order:0;flex:1 1 calc(100% - 64px);}',
      '  #__x-viewer button.xv-x{order:1;width:44px;height:44px;}',
      '  #__x-viewer button.b{order:2;flex:1 1 0;min-height:44px;padding:0 10px;}',
      '  #__x-toasts .t{min-height:44px;align-items:center;}',
      '  #__x-toasts .t.err::before{margin-top:0;}',
      '  #__x-toasts .tk-undo{min-height:44px;margin:-12px -8px -12px 4px !important;padding:0 10px !important;}',
      '}',
      /* new version available (the owner: "a notification in the bottom right to click to update"):
         the bubble's ink, bottom-right above the gutter and docked bar on the desk; on the phone
         full width at the toasts' height, above the bottom bars and clear of the home indicator.
         It stays until Update or \u00d7. */
      '#__x-update{position:fixed;right:16px;bottom:var(--tk-toast-bottom,52px);z-index:135;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 32px);box-sizing:border-box;padding:6px 6px 6px 16px;border-radius:12px;background:var(--bubble-bg,#11111b);color:var(--bubble-fg,#bac2de);border:1px solid var(--bubble-line,rgba(205,214,244,.13));box-shadow:var(--bubble-shadow,0 20px 40px -12px rgba(0,0,0,.75));font:13px/1.4 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));animation:x-updin .16s ease-out;}',
      '@keyframes x-updin{from{opacity:0;transform:translateY(6px);}to{opacity:1;transform:none;}}',
      '#__x-update .msg{min-width:0;font-weight:500;}',
      '#__x-update button{flex:none;display:inline-flex;align-items:center;justify-content:center;height:30px;margin:0;border-radius:8px;cursor:pointer;font:600 12.5px/1 var(--appfont,var(--sans,system-ui,sans-serif));}',
      '#__x-update .go{padding:0 12px;border:0;background:var(--primary-bg,#cba6f7);color:var(--primary-fg,#1e1e2e);}',
      '#__x-update .go:disabled{opacity:.6;cursor:default;}',
      '#__x-update .no{width:30px;padding:0;border:0;background:none;color:inherit;}',
      '#__x-update .no .xi{width:14px;height:14px;}',
      '#__x-offer{position:fixed;right:16px;bottom:var(--tk-toast-bottom,52px);z-index:90;width:300px;max-width:calc(100vw - 32px);box-sizing:border-box;padding:14px 16px;border-radius:12px;background:var(--bubble-bg,#11111b);color:var(--bubble-fg,#bac2de);border:1px solid var(--bubble-line,rgba(205,214,244,.13));box-shadow:var(--bubble-shadow,0 20px 40px -12px rgba(0,0,0,.75));font:13px/1.45 var(--appfont,var(--sans,-apple-system,system-ui,sans-serif));}',
      '#__x-offer .t{font-weight:600;margin-bottom:4px;}',
      '#__x-offer .row{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;}',
      '#__x-offer button{height:30px;padding:0 11px;border-radius:8px;cursor:pointer;border:1px solid var(--bubble-line,rgba(205,214,244,.2));background:none;color:inherit;font:600 12.5px/1 var(--appfont,var(--sans,system-ui,sans-serif));}',
      '#__x-offer .go{border:0;background:var(--primary-bg,#cba6f7);color:var(--primary-fg,#1e1e2e);}',
      '#__x-offer .no{border:0;}',
      'html.tk-compact #__x-offer{left:12px;right:12px;width:auto;max-width:none;bottom:calc(var(--tk-toast-bottom,52px) + env(safe-area-inset-bottom,0px));}',
      'html.tk-compact[data-tk-pane="editor"] #__x-offer,body:has(#__x-panel) #__x-offer,body:has(.dk-setscrim) #__x-offer,body:has(.dk-newsscrim) #__x-offer{display:none;}',
      'html.tk-compact #__x-update{left:12px;right:12px;max-width:none;bottom:calc(var(--tk-toast-bottom,52px) + env(safe-area-inset-bottom,0px));}',
      'html.tk-compact[data-tk-pane="editor"] #__x-update{bottom:calc(75px + env(safe-area-inset-bottom,0px));}',
      'html.tk-compact #__x-update .msg{flex:1;}',
      'html.tk-compact #__x-update button{height:44px;}',
      'html.tk-compact #__x-update .no{width:44px;}',
      '@media (prefers-reduced-motion:reduce){#__x-panel .card,#__x-viewer .xv-box,#__x-toasts .t,#__x-update{animation:none;}}'
    ].join('\n');
    document.head.appendChild(st);
  },
  mount() {
    this.css();
    // The #__x-chip (📎 n / ⌫ Clear on the Clipboard note) was RETIRED in Option D phase 5: its
    // actions live in the app now — Attach and Clear on the Clipboard sheet's eyebrow (the phone
    // shows that eyebrow too), the attachments panel under ⋯ More › Attachments…, and the relay
    // state on the Clipboard card and the gutter (status().clip).
    const toasts = document.createElement('div');
    toasts.id = '__x-toasts';
    document.body.appendChild(toasts);
    this.els.toasts = toasts;
    this.render();
  },
  /* every Sync / FS / Cloud / StoreHealth state change ends here: it tells the app (the
     Clipboard card, the ledger, the gutter read status()) and nothing else */
  render() {
    Status.notify();
  },
  closePanel() {
    const p = document.getElementById('__x-panel'); if (p) p.remove();
    if (this._panelEsc) { window.removeEventListener('keydown', this._panelEsc); this._panelEsc = null; }
    if (this._wcTick) { clearInterval(this._wcTick); this._wcTick = null; }   // the work code never fetches while closed
  },
  /* A panel (Option D phase 7): a dialog of the sheet's paper over the scrim, a serif head with
     esc and ×, then its fields, status lines and chips (UI.css()). Closed by Esc, × and a click
     on the scrim; a press that started inside the card (a text drag that ends on the scrim) does
     not close it. Every #__x-* id the probes and tests read is kept, with its text. */
  panel(kind) {
    this.closePanel();
    const p = document.createElement('div');
    p.id = '__x-panel';
    p.dataset.kind = kind;
    let downInCard = false;
    p.addEventListener('pointerdown', (e) => { downInCard = e.target !== p; }, true);
    p.addEventListener('click', (e) => { const inCard = downInCard; downInCard = false; if (e.target === p && !inCard) this.closePanel(); });
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    p.appendChild(card);
    document.body.appendChild(p);
    const esc = (e) => { if (e.key === 'Escape') this.closePanel(); };
    this._panelEsc = esc;
    window.addEventListener('keydown', esc);

    const head = (title, sub) => {
      card.innerHTML = '<div class="hd"><div class="hdt"><h3></h3><div class="sub"></div></div>' +
        '<span class="esc" aria-hidden="true">esc</span>' +
        '<button type="button" class="x" aria-label="Close" title="Close (Esc)">' + XI.x + '</button></div>';
      card.querySelector('h3').textContent = title;
      card.querySelector('.sub').textContent = sub || '';
      card.setAttribute('aria-label', title);
      card.querySelector('.x').onclick = () => this.closePanel();
    };

    // iOS: no folder picker / Brave OPFS mode (plan §12) — built-in storage summary instead
    const fsFolder = !(window.__noetPlatform && window.__noetPlatform.caps && window.__noetPlatform.caps.fsFolder === false);
    if (kind === 'folder' && !fsFolder) {
      head('Storage & backups', 'Built into the app on this iPhone — nothing to connect');
      card.insertAdjacentHTML('beforeend',
        '<span class="cap">On this iPhone</span>' +
        '<div class="box"><div class="st" id="__x-nstat">Reading storage…</div></div>' +
        '<div class="row"><button class="b p" id="__x-fbk">Back up now</button>' +
        '<button class="b" id="__x-fdl">Share backup…</button>' +
        '<button class="b" id="__x-frestore">Restore a backup…</button></div>' +
        '<div class="st" id="__x-fbkst"></div>' +
        '<div class="hint">Backups are dated snapshots of your notes, kept for ' + KEEP_DAYS + ' days in Files › On My iPhone › noet › ' + NativeDocs.DIR + '. They hold no attachments: Export all does.</div>');
      card.querySelector('#__x-frestore').onclick = () => this.panel('restore');
      const paint = async () => {
        const s = await NativeDocs.stats();
        const ms = mirror() ? await mirror().summary().catch(() => null) : null;
        const lines = [
          s.notes + ' notes' + (s.dbBytes != null ? ' · database ' + $fmt.size(s.dbBytes) : ''),
          s.attN + ' attachments · ' + $fmt.size(s.attBytes),
          s.snaps + ' backups · ' + $fmt.size(s.bkBytes) + (s.newest && s.newest.mtime ? ' · newest ' + new Date(s.newest.mtime).toLocaleString() : '')
        ];
        if (ms) {
          const nv = ms.native || {};
          lines.push('On this iPhone: ' + (Number(ms.done) || 0) + ' files · ' + $fmt.size(Number(ms.bytes) || 0) +
            (nv.queued || nv.active ? ' · ' + ((nv.queued || 0) + (nv.active || 0)) + ' still downloading' : ''));
          if (nv.pausedReason === 'disk') lines.push('Download paused — less than ' + $fmt.size(nv.reserve || 0) + ' free on the iPhone. Free some space and it resumes by itself.');
          if (Number(ms.missing)) lines.push(ms.missing + ' attachment' + (ms.missing == 1 ? ' is' : 's are') + ' missing on the server. Your notes are safe. Add the file again from a device that has it, or remove it from the note.');
          if (Number(ms.failed)) lines.push(ms.failed + ' attachment' + (ms.failed == 1 ? '' : 's') + ' did not download correctly. Your notes are safe. Close and reopen noet to try again.');
          if (Number(ms.local)) lines.push(ms.local + ' new file' + (ms.local == 1 ? '' : 's') + ' waiting to upload');
        }
        const el = card.querySelector('#__x-nstat');
        if (el) el.innerHTML = lines.map((l) => '<div>' + escHtml(l) + '</div>').join('') +
          (ms ? '<label class="chk"><input type="checkbox" id="__x-mcell"' + (ms.cellular ? ' checked' : '') + '> Download attachments over cellular too</label>' : '');
        const cb = card.querySelector('#__x-mcell');
        if (cb) cb.onchange = () => mirror().setCellular(cb.checked);
      };
      paint();
      card.querySelector('#__x-fbk').onclick = async () => {
        const ok = await Backups.run(true);
        card.querySelector('#__x-fbkst').textContent = ok ? 'Backup written ' + $fmt.hm() : Backups.trouble || 'Backup failed. ' + safe() + ' Press Back up now to try again.';
        paint();
      };
      card.querySelector('#__x-fdl').onclick = () => NativeDocs.shareNewest();
    }

    if (kind === 'folder' && fsFolder) {
      head('Attachments & backups', FS.mode === 'fallback'
        ? 'Browser storage — this browser cannot open folders'
        : 'Real files on this computer, dated snapshots — one folder, e.g. Documents/noet');
      let status = '';
      if (FS.mode === 'fallback' && FS.status === 'ok') status = 'Storage lives inside the browser, so it is not a copy you can find on this computer. Use Export all (Settings) or "Download backup" for one; Chrome and Edge can back up to a real folder.';
      else if (FS.status === 'ok') status = 'Linked to "' + (FS.root ? FS.root.name : 'folder') + '" — attachments in files/, backups in backups/.';
      else if (FS.status === 'prompt') status = 'noet needs permission to use the folder again, so backups are paused. Your notes are safe. Press Reconnect.';
      else status = 'No folder yet. Attachments are kept ' + (isDesktop() ? 'with your notes on this computer' : 'in this browser\'s storage') + '; backups stay off until you pick one.';
      /* two boxes: the folder (its state, the no-folder risk, its actions) and this browser's own
         store; the one action that moves things forward is the primary (pick a folder, give the
         permission back, or back up) */
      const prim = FS.status === 'ok' ? 'fbk' : FS.status === 'prompt' ? 'fre' : 'fpick';
      const cls = (k) => 'b' + (k === prim ? ' p' : '');
      card.insertAdjacentHTML('beforeend',
        '<span class="cap">Folder</span>' +
        '<div class="box"><div class="st" id="__x-fstat"></div>' +
        (StoreInfo.noFolderRisk() ? '<div class="warn" id="__x-fwarn">' + XI.warn + '<span>' + escHtml(StoreInfo.WARN) + '</span></div>' : '') +
        '<div class="row">' +
        '<button class="' + cls('fpick') + '" id="__x-fpick">Choose folder…</button>' +
        '<button class="' + cls('fre') + '" id="__x-fre" style="display:none">Reconnect</button>' +
        '<button class="' + cls('fbk') + '" id="__x-fbk">Back up now</button>' +
        (FS.mode === 'fallback' ? '<button class="b" id="__x-fdl">Download backup</button>' : '') +
        '<button class="b" id="__x-frestore">Restore a backup…</button>' +
        '</div><div class="st" id="__x-fbkst"></div>' +
        (FS.mode === 'fallback' ? '' : '<div class="st" id="__x-fatt" role="status"></div>') + '</div>' +
        '<span class="cap">' + Here() + '</span>' +
        '<div class="box"><div class="st" id="__x-fstore"></div></div>');
      card.querySelector('#__x-fstat').textContent = status;
      AttBackup.paint();
      if (FS.status === 'prompt') card.querySelector('#__x-fre').style.display = '';
      card.querySelector('#__x-fpick').onclick = () => FS.pick();
      card.querySelector('#__x-frestore').onclick = () => this.panel('restore');
      card.querySelector('#__x-fre').onclick = () => FS.reconnect();
      card.querySelector('#__x-fbk').onclick = async () => {
        const ok = await Backups.run(true);
        card.querySelector('#__x-fbkst').textContent = ok ? 'Backup written ' + $fmt.hm() : Backups.trouble || 'No backup written. ' + safe() + ' Press Back up now to try again.';
      };
      const dl = card.querySelector('#__x-fdl');
      if (dl) dl.onclick = () => FS.downloadNewestBackup();
      StoreInfo.paint(card.querySelector('#__x-fstore'));
    }

    if (kind === 'restore') {
      head('Restore a backup', 'From an Export all zip, a backup folder, or one dated snapshot');
      window.NoetRestore.mountPanel(card, restoreEnv(), this._restoreFile);
      this._restoreFile = null;
    }

    if (kind === 'sync') {
      head('Clipboard sync', 'One note — ⇄ Clipboard — syncs your machines, encrypted before it leaves the browser');
      card.insertAdjacentHTML('beforeend',
        '<label for="__x-tok">Sync token</label><input type="text" id="__x-tok" autocomplete="off" spellcheck="false">' +
        '<label for="__x-pass">Passphrase <span class="lnote">(same on every machine)</span></label><input type="password" id="__x-pass" autocomplete="off">' +
        '<div class="row"><button class="b p" id="__x-stest">Test connection</button><button class="b" id="__x-sclear">Clear remote clipboard</button></div>' +
        '<div class="st" id="__x-sstat"></div>' +
        '<div class="hint">The relay stores only ciphertext; items expire after 48h. Files arriving on another machine are temporary — “keep” stores a permanent copy there.</div>');
      const D = window.__noetDevsync;
      if (D && (D.enabled() || !D.unavailable())) {
        /* this copy can sync the Clipboard with no token: say so, without making the sheet taller */
        card.querySelector('#__x-stest').parentNode.insertAdjacentHTML('beforeend', '<button class="b" id="__x-sdev">Device sync…</button>');
        card.querySelector('#__x-sdev').onclick = () => { UI.closePanel(); D.open(); };
        card.querySelector('.hint').textContent = 'Only for a clipboard relay you run: device sync needs no token. The relay stores ciphertext for 48h; “keep” saves a file for good.';
      }
      card.querySelector('#__x-tok').value = Sync.cfg.token;
      card.querySelector('#__x-pass').value = Sync.cfg.pass;
      card.querySelector('#__x-stest').onclick = async () => {
        Sync.saveCfg(card.querySelector('#__x-tok').value.trim(), card.querySelector('#__x-pass').value);
        const st = card.querySelector('#__x-sstat');
        st.textContent = 'testing…';
        try { st.textContent = await Sync.test(); } catch (e) { st.textContent = 'failed: ' + clipError(e) + '. ' + clipAdvice(clipError(e)) + ' Then press Test connection again.'; }
      };
      card.querySelector('#__x-sclear').onclick = async () => {
        try { await Sync.clearRemote(); } catch (e) { UI.toast('The remote clipboard was not cleared: ' + clipError(e) + '. ' + clipAdvice(clipError(e)) + ' Then press Clear again.', true, 10000); }
      };
      // cloud sync (personal devices)
      const acc = Cloud.account();
      const work = workCopy();
      // the primary: sign in while signed out; switch sync on while signed in with it off
      if (workProfile()) {
        // a work Mac profile: no personal sign-in, no sign-out. work-agents syncs with this Mac's own service.
        card.insertAdjacentHTML('beforeend',
          '<h4 class="sech">' + (workAgents() ? 'Sync with agents' : 'Sync') + '</h4>' +
          '<div class="hint" id="__x-cwork">' + (workAgents()
            ? 'Syncing with this Mac\'s local noet service. Agents can edit. Your notes only leave this computer if you turn on AI cleanup or clipboard sync.'
            : 'Notes stay in this browser on this Mac. There is no sync service in this setup.') + '</div>' +
          (workAgents() ? '<div class="st" id="__x-cstat"></div>' : ''));
        const wst = card.querySelector('#__x-cstat');
        if (wst) {
          wst.textContent = Cloud.session
            ? (Cloud.enabled ? ('Syncing - ' + Cloud.statusLine()) : 'Sync is paused on this device' + (StoreHealth.err ? ' - ' + StoreHealth.err : ''))
            : (Cloud.localErr || 'Local noet service is not connected.');
          if (!Cloud.session || Cloud.state === 'err' || StoreHealth.err) {
            wst.insertAdjacentHTML('afterend', '<div class="row"><button class="b p" id="__x-cretry">Retry sync</button></div>');
            card.querySelector('#__x-cretry').onclick = async () => {
              if (!Cloud.session) { Cloud.init(); await new Promise((r) => setTimeout(r, 600)); }
              else await Cloud.retry();
              this.closePanel(); this.panel('sync');
            };
          }
        }
      } else if (work && !Cloud.session) {
        // the work copy: no personal sign-in is ever offered here
        card.insertAdjacentHTML('beforeend',
          '<h4 class="sech">Cloud sync — personal devices</h4>' +
          '<div class="hint" id="__x-cwork">This is the work copy' + (workCopyHost() ? ' (' + workCopyHost() + ')' : '') + '. Personal sign-in is not offered here; cloud sync runs on your personal devices.</div>');
      } else if (cloudConfigured() || Cloud.session) {
        card.insertAdjacentHTML('beforeend',
          '<h4 class="sech">Cloud sync — personal devices</h4>' +
          '<div class="hint">Sign in with GitHub. Every note then syncs through your own sync server; attachments follow. This is for personal computers — a work computer stays local and keeps the clipboard shuttle.</div>' +
          '<div class="st" id="__x-cstat"></div>' +
          '<div class="row">' +
          '<button class="b' + (Cloud.session ? '' : ' p') + '" id="__x-csign">' + (Cloud.session ? 'Sign out' + (acc ? ' (' + acc + ')' : '') : 'Sign in with GitHub') + '</button>' +
          '<button class="b' + (Cloud.session && !Cloud.enabled ? ' p' : '') + '" id="__x-ctoggle" style="display:none">' + (Cloud.enabled ? 'Pause cloud sync' : 'Sync all notes') + '</button>' +
          '</div>');
        // iOS: the live sync state lives HERE (no floating pill) — SyncStatus.render keeps
        // these two lines current while the panel is open
        if (SyncStatus.shown()) {
          card.querySelector('#__x-cstat').insertAdjacentHTML('afterend',
            '<div class="st"><b>Status:</b> <span id="__x-synclive"></span></div>' +
            '<div class="hint" id="__x-syncatts"></div>' +
            '<div class="row"><button class="b" id="__x-syncnow">Sync now</button></div>');
          card.querySelector('#__x-syncnow').onclick = () => {
            if (SyncStatus.state === 'auth-needed' || !Cloud.session) Cloud.signIn();
            else if (Cloud.engine) Cloud.engine.kick('manual');
          };
          SyncStatus.render();
        }
        const cstat = card.querySelector('#__x-cstat');
        cstat.textContent = Cloud.session
          ? (Cloud.enabled ? ('Syncing — ' + Cloud.statusLine()) : 'Signed in — sync is off on this device' + (StoreHealth.err ? ' — ' + StoreHealth.err : ''))
          : 'Not signed in on this device.' + (Cloud.authMsg ? ' ' + Cloud.authMsg : '') + (StoreHealth.err ? ' ' + StoreHealth.err : '');
        if (Cloud.enabled && Cloud.state === 'err' && !StoreHealth.err) cstat.textContent += '. ' + safe() + ' ' + window.NoetRestore.ADVICE[cloudCause(Cloud.err)];
        // manual retry path: the engine stops retrying on its own after MAX_FAILURES
        if (!SyncStatus.shown() && (Cloud.state === 'err' || StoreHealth.err)) {
          cstat.insertAdjacentHTML('afterend', '<div class="row"><button class="b p" id="__x-cretry">Retry sync</button></div>');   // the one thing to do now
          card.querySelector('#__x-cretry').onclick = async () => {
            await Cloud.retry();
            this.closePanel(); this.panel('sync');
          };
        }
        // one-click session handoff to the tailnet-served copy (personal devices)
        // (never on iOS: the app IS the synced copy — QA M4)
        if (Cloud.session && Cloud.linkUrl() && !nativeStore() && location.origin !== window.__NOET_SYNC_CONFIG.appUrl) {
          const lb = document.createElement('button');
          lb.className = 'b';
          lb.textContent = 'Open synced copy, signed in';
          lb.title = 'Opens the copy of this app served by your sync server, already signed in — use that copy on personal computers';
          lb.onclick = () => { window.open(Cloud.linkUrl(), '_blank'); };
          card.querySelector('#__x-csign').parentElement.appendChild(lb);
        }
        card.querySelector('#__x-csign').onclick = async () => {
          if (Cloud.session) { await Cloud.signOut(); this.closePanel(); this.panel('sync'); }
          else Cloud.signIn();
        };
        const ct = card.querySelector('#__x-ctoggle');
        if (Cloud.session) ct.style.display = '';
        ct.onclick = async () => {
          Cloud.setEnabled(!Cloud.enabled);
          await new Promise((r) => setTimeout(r, 300));
          this.closePanel();
          this.panel('sync');
        };
      }
    }

    if (kind === 'workcode') {
      head('Work sign-in code', 'For ' + (workCopyHost() || 'the work copy') + ' on the work computer');
      card.insertAdjacentHTML('beforeend',
        '<div class="wc-code" id="__x-wccode" aria-live="polite">— — —</div>' +
        '<div class="st" id="__x-wcstat">Fetching…</div>' +
        '<div class="hint">Type it with the gate password. Each code works once; the next one appears every 30 s.</div>');
      const codeEl = card.querySelector('#__x-wccode'), statEl = card.querySelector('#__x-wcstat');
      let deadline = 0, inflight = false;
      const left = () => Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      const fetchCode = async () => {
        if (inflight) return;
        inflight = true;
        try {
          const j = await Cloud.gateCode();
          // the service's own clock decides the period; the local clock only counts it down
          deadline = Date.now() + Math.max(1, Number(j.periodEnds) - Number(j.now)) * 1000;
          codeEl.textContent = j.code.slice(0, 3) + ' ' + j.code.slice(3);
          statEl.textContent = 'Valid for ' + left() + ' s';
        } catch (e) {
          deadline = Date.now() + 15000;   // try again in a while, not in a tight loop
          codeEl.textContent = '— — —';
          statEl.textContent = e.status === 403 ? 'This account cannot issue work codes.'
            : e.status === 503 ? 'Not configured on the sync server.'
            : e.status === 0 ? 'Can\'t reach the sync server from this network.'
            : 'Could not get a code (' + e.message + ').';
        } finally { inflight = false; }
      };
      // one 1 s tick: the countdown, and a fresh code when the period rolls over. closePanel()
      // clears it, so nothing runs while the panel is closed.
      this._wcTick = setInterval(() => {
        if (Date.now() >= deadline) { fetchCode(); return; }
        if (/^\d{3} \d{3}$/.test(codeEl.textContent)) statEl.textContent = 'Valid for ' + left() + ' s';
      }, 1000);
      fetchCode();
    }

    if (kind === 'ai') {
      head('AI cleanup', 'Your AI provider and keys, stored only on ' + here() + ', never on any server');
      const E = window.NoetAiEndpoint;
      card.insertAdjacentHTML('beforeend',
        (isDesktop() ? '<div class="grp"><label>Run cleanup with</label><div class="row"><button class="b" id="__x-aiengine-api">A model by API</button>' +
        '<button class="b" id="__x-aiengine-claude">claude</button><button class="b" id="__x-aiengine-codex">codex</button></div>' +
        '<div class="row" id="__x-aiprogram" style="display:none"><button class="b" id="__x-aipick">Choose the program…</button></div><div class="hint" id="__x-aienginehint"></div></div>' : '') +
      '<div class="grp"><label>Provider</label><div class="row" id="__x-aipresets"></div><div class="hint" id="__x-ailocalhint"></div>' +
        '<label for="__x-aiurl">API URL</label><input type="text" id="__x-aiurl" placeholder="https://…/v1" spellcheck="false">' +
        '<div class="st" id="__x-aiurlstat"></div>' +
        '<label for="__x-aimodel">Model</label><div class="mrow"><input type="text" id="__x-aimodel" spellcheck="false">' +
        '<button type="button" class="b" id="__x-aibrowse">Browse models</button></div><div class="st" id="__x-aimodelstat" aria-live="polite"></div>' +
        '<div class="mlist" id="__x-aimodels" hidden><input type="text" id="__x-aimodelq" spellcheck="false" autocomplete="off" aria-label="Search models" aria-controls="__x-aimodellist">' +
        '<div class="mrows" id="__x-aimodellist" role="listbox" aria-label="Models"></div></div>' +
        '<label for="__x-aikey">API key</label><input type="password" id="__x-aikey" autocomplete="off" spellcheck="false">' +
        (isDesktop() ? '<div class="hint" id="__x-aikeyhint"></div><div class="row"><button class="b" id="__x-aikeyforget">Forget the saved key</button></div>' : '') +
        '<label>Route</label><div class="row"><button class="b" id="__x-airoute-proxy">Relay (sealed)</button>' +
        (AI.directAllowed() ? '<button class="b" id="__x-airoute-direct">Direct ' + fromHere() + '</button>' : '') + '</div>' +
        '<div class="hint" id="__x-airoutehint"></div>' +
        '<div class="row"><button class="b p" id="__x-aitest">Test</button></div><div class="st" id="__x-aistat"></div></div>' +
        '<div class="grp"><label for="__x-aiproxykey">AI proxy key <span class="lnote">(NOET_AI_KEY)</span></label><input type="password" id="__x-aiproxykey" autocomplete="off" spellcheck="false">' +
        '<div class="st" id="__x-aiproxystat"></div>' +
        '<div class="hint">Needed for the relay route and for web search. Encrypts calls end to end (AES-GCM). Separate from the clipboard passphrase.</div></div>' +
        '<div class="grp"><label for="__x-bravekey">Brave Search key <span class="lnote">(optional — enables web enrichment)</span></label><input type="password" id="__x-bravekey" autocomplete="off" spellcheck="false">' +
        '<div class="row"><button class="b" id="__x-bravetest">Test search key</button></div><div class="st" id="__x-bravestat"></div></div>');
      const field = (id) => card.querySelector('#__x-' + id);
      const url = field('aiurl'), model = field('aimodel'), key = field('aikey');
      const pk = field('aiproxykey'), pst = field('aiproxystat'), st = field('aistat');
      url.value = AI.url(); model.value = AI.model(); key.value = isDesktop() ? '' : AI.key(); pk.value = AI.proxyKey();
      field('bravekey').value = AI.braveKey();
      const refresh = () => {
        const preset = E.presetFor(AI.url());
        card.querySelectorAll('[data-ai-preset]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.aiPreset === preset.id)));
        model.placeholder = preset.model;
      if (isDesktop()) {
        const at = AI.keyOrigin();
        field('aikeyhint').textContent = !at ? 'Saved in the system keychain and sent only to the provider it was entered for.'
          : AI.key() ? 'A key for this provider is saved in the keychain. Type to replace it.'
            : 'The saved key belongs to ' + at + ' and is not sent here. Enter this provider\u2019s key to use one.';
        field('aikeyforget').style.display = at ? '' : 'none';
      }
      field('ailocalhint').textContent = /^(ollama-local|lmstudio)$/.test(preset.id)
        ? 'Recommended: Qwen 3.8 27B (needs about 27 GB of memory). On a smaller computer: Ornith 1.5 9B (about 7 GB), slower and less reliable. Ollama reads only 4,000 tokens by default on most computers: set OLLAMA_CONTEXT_LENGTH=32768 before starting it.' + (isDesktop() ? '' : ' It must also allow this page: OLLAMA_ORIGINS=' + location.origin + '.')
        : '';
        for (const r of ['proxy', 'direct']) { const b = field('airoute-' + r); if (b) b.setAttribute('aria-pressed', String(AI.route() === r)); }
        field('airoutehint').textContent = AI.route() === 'proxy'
          ? 'Sealed with the AI proxy key and relayed through ' + (AI.relayHost() || 'no relay configured') + ', which stores and logs nothing. Works with providers that block browser calls. It cannot reach private or tailnet addresses.'
          : (isDesktop() ? 'This app' : 'This browser') + ' calls the endpoint itself: for providers that allow browser calls, or an endpoint on your own network that no relay should see. Not sealed: a network that inspects HTTPS can read the key and the note.';
        const app = window.__noetApp; if (app) app.setState({});
      };
      const saveUrl = () => {
        const n = E.normalizeUrl(url.value, AI.route());
        field('aiurlstat').textContent = n.ok ? 'Calls ' + n.url : 'not saved: ' + n.why;
        if (!n.ok) return false;
        AI.setUrl(n.url); url.value = n.url; refresh(); return true;
      };
      const saveModel = () => {
        const v = model.value.trim();
        if (!v || v.length > 200 || /[^\x20-\x7e]/.test(v)) { st.textContent = 'not saved: Model must be 1–200 printable characters'; return false; }
        AI.setModel(v); refresh(); return true;
      };
      const saveKey = () => {
        const v = key.value.trim();
        if (v.length > 512 || /\s/.test(v)) { st.textContent = 'not saved: API key must have no whitespace and at most 512 characters'; return false; }
        // desktop: the field is never filled in, so empty means "keep what is saved"
      if (isDesktop()) { if (v) AI.setKey(v).then(() => { key.value = ''; refresh(); }); return true; }
      AI.setKey(v); refresh(); return true;
      };
      const savePk = async () => {
        const v = pk.value.trim();
        if (!v) { AI.setProxyKey(''); pst.textContent = 'No AI proxy key set — the relay route and web search need it.'; refresh(); return true; }
        try { await window.NoetAiCrypt.importKey(v); } catch (e) { pst.textContent = 'not saved: ' + e.message; return false; }
        AI.setProxyKey(v); pst.textContent = 'AI proxy key saved.'; refresh(); return true;
      };
      /* Browse models: the provider's own list (AI.listModels), searchable, click to pick.
         Free text in Model stays the fallback. Every provider string is set with textContent. */
      const mbox = field('aimodels'), mq = field('aimodelq'), mlist = field('aimodellist'), mst = field('aimodelstat'), browse = field('aibrowse');
      let models = [], browseSeq = 0;
      const closeModels = () => { browseSeq++; models = []; mbox.hidden = true; mlist.textContent = ''; mq.value = ''; mst.textContent = ''; browse.disabled = false; };
      const drawModels = () => {
        const q = mq.value.trim().toLowerCase(), cur = AI.model(), frag = document.createDocumentFragment();
        let shown = 0;
        for (const m of models) {
          if (q && !m.id.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) continue;
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'mi'; b.setAttribute('role', 'option'); b.dataset.modelId = m.id;
          b.setAttribute('aria-selected', String(m.id === cur));
          const id = document.createElement('span'); id.className = 'mid'; id.textContent = m.id; b.appendChild(id);
          if (m.name) { const nm = document.createElement('span'); nm.className = 'mnm'; nm.textContent = m.name; b.appendChild(nm); }
          frag.appendChild(b); shown++;
        }
        mlist.textContent = '';
        if (!shown) { const none = document.createElement('div'); none.className = 'mnone'; none.textContent = 'No model matches \u201c' + mq.value.trim() + '\u201d — or type any id in Model.'; frag.appendChild(none); }
        mlist.appendChild(frag);
      };
      mq.oninput = drawModels;
      mlist.onclick = (e) => {
        const b = e.target.closest && e.target.closest('[data-model-id]');
        if (!b) return;
        const id = b.dataset.modelId;
        model.value = id; AI.setModel(id);
        mlist.querySelectorAll('[aria-selected="true"]').forEach((x) => x.setAttribute('aria-selected', 'false'));
        b.setAttribute('aria-selected', 'true');
        st.textContent = ''; mst.textContent = 'Model set: ' + id;
        refresh();
      };
      browse.onclick = async () => {
        // As Test: invalid drafts must never query the old saved endpoint/key by accident.
        if (!saveUrl() || !saveKey() || !(await savePk())) return;
        const seq = ++browseSeq;
        mbox.hidden = true; mlist.textContent = ''; browse.disabled = true;
        mst.textContent = 'Loading models from ' + new URL(AI.url()).host + '…';
        try {
          const list = await AI.listModels();
          if (seq !== browseSeq) return;   // the provider changed while this was loading
          models = list; mq.value = '';
          mq.placeholder = 'Search ' + list.length + (list.length === 1 ? ' model…' : ' models…');
          drawModels(); mbox.hidden = false;
          mst.textContent = list.length + (list.length === 1 ? ' model' : ' models') + ' from ' + new URL(AI.url()).host + ' — pick one, or type any id in Model.';
        } catch (e) { if (seq === browseSeq) mst.textContent = 'failed: ' + e.message; }
        finally { if (seq === browseSeq) browse.disabled = false; }
      };
      E.PRESETS.filter((p) => AI.directAllowed() || !/^(claude|ollama-local|lmstudio)$/.test(p.id)).forEach((preset) => {
        const b = document.createElement('button'); b.className = 'b'; b.textContent = preset.label; b.dataset.aiPreset = preset.id;
        b.onclick = () => {
          closeModels();   // a list belongs to the provider it came from
          const previous = E.presetFor(AI.url());
          if (preset.base) {
            url.value = preset.base;
            if (!model.value.trim() || model.value.trim() === previous.model) { model.value = preset.model; AI.setModel(preset.model); }
            // the relay speaks only Bearer chat calls and cannot reach this computer; the rest stay proxy
            AI.setRoute(/^(claude|ollama-local|lmstudio)$/.test(preset.id) ? 'direct' : 'proxy'); saveUrl();
          } else { url.focus(); }
          refresh();
        };
        field('aipresets').appendChild(b);
      });
      for (const r of ['proxy', 'direct']) {
        const b = field('airoute-' + r);
        if (b) b.onclick = () => { closeModels(); AI.setRoute(r); saveUrl(); refresh(); };
      }
      url.onchange = () => { closeModels(); saveUrl(); }; model.onchange = saveModel; key.onchange = saveKey; pk.onchange = savePk;
      field('bravekey').onchange = () => AI.setBraveKey(field('bravekey').value.trim());
      field('aiurlstat').textContent = 'Calls ' + AI.url();
      if (isDesktop()) {
        AI.ready().then(refresh);
      field('aikeyforget').onclick = () => AI.setKey('').then(refresh);
        const engines = async () => {
          const on = AI.engine();
          for (const v of ['api', 'claude', 'codex']) field('aiengine-' + v).setAttribute('aria-pressed', String(on === v));
          field('aiprogram').style.display = on === 'api' ? 'none' : '';   // .row's own display beats [hidden]
          if (on === 'api') { field('aienginehint').textContent = 'Uses the provider below.'; return; }
          const found = await AI.invoke('ai_find', { tool: on });
          if (AI.engine() === on) field('aienginehint').textContent = found
            ? 'Runs ' + found + ' with your own sign-in. The note is sent as input; the program gets no tools. The provider settings below are not used.'
            : on + ' was not found. Install it and sign in, or choose the program.';
        };
        for (const v of ['api', 'claude', 'codex']) field('aiengine-' + v).onclick = () => { AI.setEngine(v); engines(); };
        field('aipick').onclick = async () => {
          try { await AI.invoke('ai_pick', { tool: AI.engine() }); } catch (e) { field('aienginehint').textContent = String(e); return; }
          engines();
        };
        engines();
      }
      if (!AI.proxyKey()) pst.textContent = 'No AI proxy key set — the relay route and web search need it.';
      refresh();
      field('aitest').onclick = async () => {
        // Invalid drafts must never test the old saved endpoint/key by accident.
        if (AI.engine() === 'api' && (!saveUrl() || !saveModel() || !saveKey() || !(await savePk()))) return;
        AI.setBraveKey(field('bravekey').value.trim());
        st.textContent = 'testing…'; field('aitest').disabled = true;
        const start = Date.now();
        try { const answer = await AI.testKey(); const ep = AI.endpoint(); st.textContent = 'OK: ' + (AI.engine() === 'api' ? new URL(ep.url).host + ' · ' + ep.model : AI.engine()) + ' · ' + (Date.now() - start) + ' ms · model says: ' + answer; }
        catch (e) { st.textContent = 'failed: ' + e.message; }
        finally { field('aitest').disabled = false; refresh(); }
      };
      this.transcriptSettings(card);
      field('bravetest').onclick = async () => {
        if (!(await savePk())) return;
        AI.setBraveKey(field('bravekey').value.trim());
        const bst = field('bravestat'); bst.textContent = 'testing…';
        try { bst.textContent = 'search returned ' + (await AI.testBraveKey()); } catch (e) { bst.textContent = 'failed: ' + e.message; }
      };
    }

    if (kind === 'atts') {
      { const app = window.__noetApp; if (app && app.flushEditor) app.flushEditor(); }   // the rows read the stored text (Viewer.show)
      const active = liveNotes() ? liveNotes().find((n) => n.id === liveActiveId()) : null;
      head('Attachments — ' + ((active || {}).title || 'note'), 'Click to preview. An image can be inline in the text or attached.');
      // every file of the note, inline images too (2026-11-05): each image row carries the
      // Inline / Attachment switch. The rows stay where they are when one is switched.
      const chips = (active && active.attachments) || [];
      if (!chips.length) {
        card.insertAdjacentHTML('beforeend', '<div class="empty">' + XI.clip + '<span>No attachments on this note. Images pasted into the text live inline.</span></div>');
      } else {
        for (const a of chips) {
          // a row: the image's picture, or the paperclip (a file kept here) or ⇄ (a temporary relay
          // copy), the name, the size, the image's switch, "keep" for a relay copy, and × to remove.
          // A click anywhere else previews it.
          const img = Attach.isImage(a);
          const row = document.createElement('div');
          row.className = 'att';
          if (img) row.dataset.img = '1';
          row.setAttribute('role', 'button');
          row.tabIndex = 0;
          const relayCopy = !a.local && !(active.id === CLIP_ID && !Sync.on() && deviceSync());
          row.innerHTML = (img ? '<span class="th" aria-hidden="true"></span>'
              : '<span class="ai"' + (relayCopy ? ' data-relay="1"' : '') + ' title="' + (relayCopy ? 'A temporary copy from the clipboard relay' : 'Kept in this note') + '">' + (relayCopy ? XI.relay : XI.clip) + '</span>') +
            '<span class="nm"></span><span class="sz"></span>' +
            (window.NoetTranscribe && active.id !== CLIP_ID && window.NoetTranscribe.isRecording(a) && !window.NoetTranscribe.hasTranscript(liveNotes(), a.id)
              ? '<button type="button" data-k="tr" title="Save the words in this recording as a text file">Transcribe</button>' : '') +
            (relayCopy && (!img || active.id === CLIP_ID) ? '<button type="button" data-k="keep" title="Keep a permanent copy in the noet folder">keep</button>' : '') +
            '<button type="button" data-k="x" title="Remove" aria-label="Remove ' + escHtml(a.name) + '">' + XI.x + '</button>';
          row.querySelector('.nm').textContent = a.name;
          row.querySelector('.sz').textContent = $fmt.size(a.size);
          // PDF, Word and text files: whether search can see inside this one
          const found = window.NoetAttSearch ? window.NoetAttSearch.status(a) : '';
          if (found) {
            const line = document.createElement('span');
            line.className = 'srch';
            Object.assign(line.dataset, { id: a.id, name: a.name, type: a.type || '', size: a.size || 0 });
            line.textContent = found;
            row.dataset.srch = '1';
            row.appendChild(line);
          }
          if (img) {
            const th = row.querySelector('.th');
            const paint = () => { const u = Attach.thumbUrl(a); if (u) { th.style.backgroundImage = 'url("' + u + '")'; th.dataset.on = '1'; return true; } return false; };
            if (!paint()) { th.innerHTML = XI.img; let k = 0; const iv = setInterval(() => { if (paint() || ++k > 40 || !th.isConnected) { clearInterval(iv); if (th.dataset.on === '1') th.innerHTML = ''; } }, 250); }
            // the row's second line: Inline / Attachment, and Thumbnail / Large while it is in the text
            const segs = document.createElement('div');
            segs.className = 'xsegs';
            segs.addEventListener('click', (e) => e.stopPropagation());   // its gaps never open the preview
            const sz = sizeSwitch(a);
            const showSize = () => { sz.hidden = !Attach.inBody(Attach.activeNote(), a); sz.sync(); };
            segs.appendChild(placeSwitch(a, (v, said) => { UI.toast(said); showSize(); }));
            segs.appendChild(sz);
            showSize();
            row.appendChild(segs);
          }
          // the × is a line icon now: read the button the press landed in, not the event target
          row.addEventListener('click', (e) => {
            const kb = e.target.closest && e.target.closest('[data-k]');
            const k = kb && kb.dataset.k;
            if (k === 'x') { Attach.remove(a); setTimeout(() => this.panel('atts'), 50); }
            else if (k === 'keep') { Attach.keep(a); }
            else if (k === 'tr') { this.transcribe(active, a, kb); }
            else Attach.open(a);
          });
          row.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); Attach.open(a); } });
          card.appendChild(row);
        }
      }
      card.insertAdjacentHTML('beforeend', '<div class="row"><button class="b p" id="__x-aadd">Attach files…</button></div>');
      card.querySelector('#__x-aadd').onclick = () => { this.closePanel(); Attach.pickFiles(); };
    }
  },
  async transcribe(note, att, button) {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = 'Transcribing…';
    await AI.ready();
    const T = window.NoetTranscribe, r = await T.run([{ note, att }]);
    saidAbout({ said: T.summary(r), setup: r.failed.some((f) => f.kind === 'setup') }, T.summary(r) || 'This recording already has its transcript.', r.failed.length > 0);
    if (button.isConnected) this.panel('atts');
  },
  /* AI settings ▸ Transcripts */
  transcriptSettings(card) {
    const T = window.NoetTranscribe;
    if (!T) return;
    card.insertAdjacentHTML('beforeend', '<div class="grp" id="__x-tr"><label>Transcripts</label>' +
      '<label class="chk"><input type="checkbox" id="__x-trauto"> Transcribe recordings during cleanup</label>' +
      '<div class="hint" id="__x-trwith"></div>' +
      '<div id="__x-trsetup"><label for="__x-trurl">Transcription API URL <span class="lnote">(OpenAI-compatible; optional)</span></label><input type="text" id="__x-trurl" placeholder="https://…/v1" spellcheck="false">' +
      '<label for="__x-trmodel">Model</label><input type="text" id="__x-trmodel" spellcheck="false">' +
      '<label for="__x-trkey">API key</label><input type="password" id="__x-trkey" autocomplete="off" spellcheck="false"></div>' +
      '<div class="row"><button class="b" id="__x-trall"></button><button class="b" id="__x-trstop" style="display:none">Stop</button></div><div class="st" id="__x-trstat" aria-live="polite"></div></div>');
    const field = (id) => card.querySelector('#__x-tr' + id);
    const s = T.settings, url = field('url'), model = field('model'), key = field('key'), all = field('all'), stop = field('stop'), st = field('stat');
    field('auto').checked = s.auto();
    field('auto').onchange = () => s.setAuto(field('auto').checked);
    url.value = s.url(); model.value = s.model(); key.value = isDesktop() ? '' : s.key(T.endpointUrl(s.url()) || T.OPENAI);
    const show = async () => {
      await AI.ready();
      const to = await T.engine(), n = T.missing(liveNotes()).length;
      if (!field('with') || !card.isConnected) return;
      field('setup').style.display = to.kind === 'work' ? 'none' : '';
      field('with').textContent = to.kind === 'work' ? 'Transcripts aren’t available in this copy.'
        : to.kind === 'device' ? 'Made on this device by Apple’s speech recognition; nothing is sent. An address below is used instead.'
          : to.kind === 'endpoint' ? 'Recordings are sent to ' + T.hostOf(to.url) + ' (model ' + to.model + ').' + (isDesktop() && /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(T.hostOf(to.url)) ? '' : ' You are asked the first time.')
            : to.kind === 'badurl' ? 'The address must start with https:// (http:// only for this computer).'
              : 'Set the address of a transcription service to make transcripts.';
      model.placeholder = to.kind === 'endpoint' ? to.model : T.MODEL;
      all.textContent = 'Transcribe all recordings (' + n + ')' + (to.kind === 'endpoint' ? ' with ' + T.hostOf(to.url) : '');
      all.disabled = !n || !!this._trRun || (to.kind !== 'device' && to.kind !== 'endpoint');
      stop.style.display = this._trRun ? '' : 'none';
    };
    const saveKey = () => {
      const v = key.value.trim(), at = T.endpointUrl(url.value) || T.OPENAI;
      if (!isDesktop()) { s.setKey(v, at); return show(); }
      if (!v) return show();
      return AI.invoke('ai_key_set', { key: v, url: at, slot: 'transcribe' })
        .then(() => { key.value = ''; key.placeholder = 'Saved in the system keychain'; })
        .catch((e) => { st.textContent = 'The key was not saved to the keychain: ' + e; }).then(show);
    };
    url.onchange = () => { s.setUrl(url.value.trim()); show(); };
    model.onchange = () => { s.setModel(model.value.trim()); show(); };
    key.onchange = saveKey;
    stop.onclick = () => { if (this._trRun) { this._trRun.stop = true; st.textContent = 'Stopping after this recording…'; } };
    all.onclick = async () => {
      if (this._trRun) return;
      const mine = this._trRun = { stop: false };
      st.textContent = 'Starting…';
      await show();
      try {
        const r = await T.run(T.missing(liveNotes()), { stage: (m) => { st.textContent = m; }, stopped: () => mine.stop });
        st.textContent = T.summary(r) || 'Every recording has a transcript.';
        if (!card.isConnected) UI.toast(st.textContent, r.failed.length > 0, 8000);
      } finally { this._trRun = null; show(); }
    };
    show();
  },
  toast(msg, isErr, ms) {
    const wrap = this.els.toasts;
    if (!wrap) return document.createElement('span');
    const t = document.createElement('div');
    t.className = 't' + (isErr ? ' err' : '');
    t.textContent = msg;
    t.addEventListener('click', () => t.remove());
    wrap.appendChild(t);
    // ms === 0 keeps the toast until the caller removes it (or the user clicks it)
    if (ms !== 0) setTimeout(() => t.remove(), ms || 4000);
    return t;
  }
};

/* =============== cloud sync (personal devices, server backend) =============== */

/* Sync status (plan §11) — iOS shell only; web keeps its current UI untouched.
   Shown in Settings › Sync (#__x-synclive + #__x-syncatts), not on screen: the floating
   pill (#__x-syncpill) was removed 2026-09-23 (the owner: polish #5). States:
   offline             navigator reports no network path
   tailnet-unreachable network up, but GET <service>/health fails within 4 s
                       ("server not reachable — is Tailscale on?"); probed every 5 s
                       until it answers, then the engine is kicked (backoff reset)
   auth-needed         noet-auth says the refresh token is dead / wrong account
   syncing             ↑pushed ↓pulled this run
   synced              last good sync time
   Editing is never blocked in any state: this only reports. */
const SyncStatus = {
  state: 'off', detail: '', up: 0, down: 0, lastOk: 0, pendingLocal: 0, probeTimer: null, probing: false,
  shown() { const P = window.__noetPlatform; return !!(P && P.native); },
  set(state, detail) {
    if (state === 'syncing' && this.state !== 'syncing') { this.up = 0; this.down = 0; }
    this.state = state; if (detail !== undefined) this.detail = detail;
    if (state !== 'tailnet-unreachable' && state !== 'offline') this.stopProbe();
    this.render();
  },
  // enter 'syncing' BEFORE counting: set() zeroes the counters on entry, which used to
  // swallow the first page of every run (found by m5-syncpanel.sh)
  progress(ev) { if (this.state !== 'syncing') this.set('syncing'); if (ev.dir === 'up') this.up += ev.n || 0; else this.down += ev.n || 0; this.render(); },
  engineStatus(ev) {
    if (ev.state === 'syncing') { if (this.state !== 'tailnet-unreachable' && this.state !== 'offline') this.set('syncing'); return; }
    if (ev.state === 'ok') { this.lastOk = Date.now(); if (StoreHealth.err) this.set('error', StoreHealth.err); else this.set('synced', ''); return; }
    if (ev.state === 'err') this.diagnose(ev.err);
  },
  async diagnose(err) {
    if (Cloud.authState === 'auth-needed' || Cloud.authState === 'blocked') { this.set('auth-needed', Cloud.authMsg || err); return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { await this.countPending(); this.set('offline'); this.startProbe(); return; }
    if (await this.probe()) { this.set('error', err); return; }
    await this.countPending();
    this.set('tailnet-unreachable');
    this.startProbe();
  },
  async probe() {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 4000);
    try { const r = await fetch(Cloud.svc() + '/health', { cache: 'no-store', signal: ac.signal }); return r.ok; }
    catch (e) { return false; }
    finally { clearTimeout(t); }
  },
  startProbe() {
    if (this.probeTimer) return;
    this.probeTimer = setInterval(async () => {
      if (this.probing) return;
      this.probing = true;
      try {
        if (navigator.onLine !== false && await this.probe()) {
          this.stopProbe();
          if (Cloud.engine) { this.set('syncing'); Cloud.engine.kick('online'); }
        }
      } finally { this.probing = false; }
    }, 5000);
  },
  stopProbe() { if (this.probeTimer) { clearInterval(this.probeTimer); this.probeTimer = null; } },
  /* local changes waiting for the server: dirty notes + queued deletes */
  async countPending() {
    try {
      const P = window.__noetPlatform;
      const m = P && P.syncMeta && await P.syncMeta.load();
      const s = await readStateFull();
      if (!m || !s) return;
      let n = (m.outbox || []).length;
      for (const x of (s.notes || [])) { const S = m.notes[x.id]; if (x.id !== CLIP_ID && (!S || S.updated == null || (x.updated || 0) !== S.updated)) n++; }
      this.pendingLocal = n;
    } catch (e) {}
  },
  /* attachment mirror progress / pause reason ('' when idle and complete) */
  attText() { return mirror() ? mirror().text() : ''; },
  att() { const t = this.attText(); return t ? ' · ' + t : ''; },
  /* the sync line alone (no mirror suffix) — Settings shows the mirror on its own line */
  statusText() {
    const pend = this.pendingLocal ? ' · ' + this.pendingLocal + ' change' + (this.pendingLocal === 1 ? '' : 's') + ' saved on this phone' : '';
    switch (this.state) {
      case 'offline': return 'offline' + pend;
      case 'tailnet-unreachable': return 'sync server not reachable — is your VPN on?' + pend;
      case 'auth-needed': return 'sign in again to sync';
      case 'syncing': return 'syncing ↑' + this.up + ' ↓' + this.down;
      case 'synced': return 'synced ' + $fmt.hm(new Date(this.lastOk));
      case 'error': return 'sync error — ' + (this.detail ? plainError(this.detail) : 'retrying') + '. Your notes are safe here; tap Sync now to try again.';
      default: return '';
    }
  },
  text() {
    const s = this.statusText();
    return s && (this.state === 'syncing' || this.state === 'synced') ? s + this.att() : s;
  },
  warn() { return this.state === 'offline' || this.state === 'tailnet-unreachable' || this.state === 'auth-needed' || this.state === 'error'; },
  /* Settings › Sync is the only place the state is shown (polish #5: the floating pill is
     gone). The panel's live lines are refreshed on every state/mirror change while open.
     The two states that need the owner to act are announced ONCE per episode as a toast: an
     episode ends when the condition clears (synced again / mirror unpaused). */
  toasted: { auth: false, disk: false },
  render() {
    Status.notify();
    if (!this.shown() || typeof document === 'undefined' || !document.body) return;
    const line = document.getElementById('__x-synclive');
    if (line) {
      line.textContent = this.statusText() || (Cloud.on() ? 'starting…' : 'cloud sync is off');
      line.dataset.state = this.state;
      line.style.color = this.warn() ? 'var(--warn-ink,#d97706)' : '';   // warn-ink: the raw peach is 3:1 on light paper
    }
    const at = document.getElementById('__x-syncatts');
    if (at) {
      const t = this.attText();
      at.textContent = t ? t : (mirror() && mirror().on ? 'attachments: all on this phone' : '');
      at.dataset.paused = mirror() && mirror().stat && mirror().stat.pausedReason === 'disk' ? 'disk' : '';
    }
    this.announce();
  },
  announce() {
    const openSync = (t) => { t.addEventListener('click', () => UI.panel('sync')); return t; };
    if (this.state === 'auth-needed') {
      if (!this.toasted.auth) { this.toasted.auth = true; openSync(UI.toast((Cloud.authMsg || 'Cloud sync stopped — sign in again.') + ' (Tap for Settings.)', true, 12000)).dataset.syncToast = 'auth'; }
    } else if (this.state === 'synced') this.toasted.auth = false;
    const st = mirror() && mirror().stat;
    const disk = !!(st && st.pausedReason === 'disk');
    if (disk && !this.toasted.disk) { this.toasted.disk = true; openSync(UI.toast('Attachments paused — storage almost full on this phone (tap for Settings).', true, 10000)).dataset.syncToast = 'disk'; }
    else if (!disk && st) this.toasted.disk = false;
  }
};
if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => { if (Cloud.on() && SyncStatus.shown()) { SyncStatus.countPending().then(() => SyncStatus.set('offline')); SyncStatus.startProbe(); } });
  window.addEventListener('online', () => { if (Cloud.on() && Cloud.engine) Cloud.engine.kick('online'); });
}

/* =============== export all + restore (noet-restore.js does the work) =============== */

const cloudConfigured = () => { const c = window.__NOET_SYNC_CONFIG || {}; return !!(c.supabaseUrl || c.serviceUrl); };

/* an attachment's bytes from anywhere this copy can get them: here first, then the server.
   Throws what is wrong (.network: the server was not reached). */
async function fetchBytes(meta, note, signal) {
  const M = mirror();
  if (M) { const u = M.urlFor(meta); if (u) return (await fetch(u, { signal })).blob(); }
  /* a copy of the wrong size (a write that was cut off) is used only when there is no other */
  const fits = (f) => !!f && (!meta.size || f.size === meta.size);
  const here = M ? Cloud.held[meta.id] : (await Attach.readLocal(meta, { noFolder: true })) || Cloud.held[meta.id];
  if (fits(here)) return here;
  const kept = M ? null : await Attach.readLocal(meta, { noCache: true });   // the backup folder's
  if (fits(kept)) return kept;
  const odd = here || kept;
  let file = null;
  /* sync never used on this copy: there is nowhere else the file could be */
  const synced = cloudConfigured() && (Cloud.session || localStorage.getItem('noet.cloud.on') !== null);
  let why = synced && !Cloud.on() ? (Cloud.session ? 'not on this device, and sync is turned off' : 'not on this device, and sync is signed out')
    : deviceSync() ? 'not on this device yet (another of your devices may have it)' : 'not on this device', network = false;
  if (Cloud.on()) {
    for (let attempt = 1; ; attempt++) {
      try { return await Cloud.fetchAtt(meta, signal); }
      catch (e) {
        if (signal && signal.aborted) throw e;
        network = !e.status;
        if (e.status === 404) { if (odd) return odd; why = 'not on this device or the server'; break; }
        why = 'could not be downloaded (' + (e.status ? 'server error ' + e.status : 'no connection') + ')';
        if (attempt >= 3) break;
        await new Promise((r) => setTimeout(r, attempt * 700));
      }
    }
  } else if (odd) return odd;   // no server to ask: the only copy there is
  if (Sync.on() && note.id === CLIP_ID) { try { file = await Sync.fetchAttachment(meta); if (file) return file; } catch (e) {} }
  const err = new Error(why);
  err.network = network;
  throw err;
}
const bytesFor = (meta, note) => fetchBytes(meta, note).catch(() => null);

/* where Export all writes: a file the person picks (written as it goes, so 3 GB never sits in
   memory), the Files app on the iPhone, else the browser's downloads. null = they backed out.
   -> { write(piece), close() -> { text, actions, onClose }, abort() } */
async function exportSink(name) {
  const native = NativeDocs.on();
  if (!native && window.showSaveFilePicker) {
    try {
      // first thing after the click: the picker needs it
      const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Zip archive', accept: { 'application/zip': ['.zip'] } }] });
      const w = await h.createWritable();
      return {
        write: (p) => w.write(p),
        close: async () => { await w.close(); return { text: 'Saved as ' + h.name + ', where you chose.' }; },
        // never delete the picked file: it may have been there before (an empty leftover is harmless)
        abort: () => w.abort().catch(() => {})
      };
    } catch (e) {
      if (e && e.name === 'AbortError') return null;
      console.warn('noet: no save dialog, using a download', e);
    }
  }
  if (native) return nativeSink(name);
  const parts = [];
  return {
    write: async (p) => { parts.push(p); },
    close: async () => {
      const url = URL.createObjectURL(new Blob(parts, { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      // the URL lives until the card is closed: revoking it early can cut a large download short
      return {
        text: name + (isDesktop() ? ' is going to your Downloads folder.' : ' is going to this browser\'s downloads.'),
        actions: [{ label: 'Download again', href: url, download: name }],
        onClose: () => setTimeout(() => URL.revokeObjectURL(url), 60000)
      };
    },
    abort: async () => {}
  };
}

/* iPhone: a web view cannot download a file, so it is written into the app's Files folder */
function nativeSink(name) {
  /* written as .part and renamed to a name not in use, so a cancelled or failed export never
     truncates or removes an earlier good one */
  const fsx = NativeDocs.fs(), path = 'noet-exports/' + name + '.part', SLICE = 3 * 1048576;   // a multiple of 3: whole base64 quads
  let pending = [], size = 0, started = false;
  const flush = async (all) => {
    while (size >= SLICE || (all && size)) {
      const joined = new Blob(pending), rest = joined.slice(SLICE);
      const data = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ''));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(joined.slice(0, SLICE));
      });
      if (started) await fsx.appendFile({ path, data, directory: 'DOCUMENTS' });
      else await fsx.writeFile({ path, data, directory: 'DOCUMENTS', recursive: true });
      started = true;
      pending = [rest]; size = rest.size;
    }
  };
  return {
    write: async (p) => { pending.push(p); size += p.size === undefined ? p.length : p.size; await flush(false); },
    close: async () => {
      await flush(true);
      const taken = async (p) => { try { await fsx.stat({ path: p, directory: 'DOCUMENTS' }); return true; } catch (e) { return false; } };
      let as = name;
      for (let i = 2; await taken('noet-exports/' + as); i++) as = name.replace(/(\.zip)?$/, ' (' + i + ')$1');
      const to = 'noet-exports/' + as;
      await fsx.rename({ from: path, to, directory: 'DOCUMENTS', toDirectory: 'DOCUMENTS' });
      const uri = (await fsx.getUri({ path: to, directory: 'DOCUMENTS' })).uri, Share = window.Capacitor.Plugins.Share;
      return {
        text: 'Saved in Files › On My iPhone › noet › ' + to + '.',
        actions: Share ? [{ label: 'Share…', run: () => Share.share({ title: as, files: [uri] }).catch(() => {}) }] : []
      };
    },
    abort: async () => { if (started) await fsx.deleteFile({ path, directory: 'DOCUMENTS' }).catch(() => {}); }
  };
}

let exporting = false;
const stayOpen = (e) => { e.preventDefault(); e.returnValue = ''; };
/* docs: the readable .md files, or a function making them (after the save dialog) */
async function exportAll(docs) {
  const app = window.__noetApp;
  if (!app) return;
  if (exporting) { UI.toast('An export is already running.'); return; }
  exporting = true;
  const name = 'notes-' + new Date().toISOString().slice(0, 10) + '.zip';
  const ctl = new AbortController();
  const card = Job.open('Export all', { label: 'Cancel', run: () => ctl.abort() });
  card.line('Preparing…');
  let sink = null;
  try {
    sink = await exportSink(name);
    if (!sink) { card.close(); return; }
    window.addEventListener('beforeunload', stayOpen);
    app.flushEditor();
    await new Promise((r) => app.setState({}, r));
    await new Promise((r) => setTimeout(r, 30));   // let the card paint first
    const s = app.state;
    const r = await window.NoetRestore.build({ notes: s.notes, folders: s.folders, favOrder: s.favOrder || [] },
      typeof docs === 'function' ? docs() : docs, (meta, note) => fetchBytes(meta, note, ctl.signal), $fmt.captured(), {
        write: (p) => sink.write(p), signal: ctl.signal,
        onNotes: (p) => card.line(p.done.toLocaleString('en-US') + ' of ' + p.total.toLocaleString('en-US') + (p.total === 1 ? ' note' : ' notes'), p.done, p.total),
        onProgress: (p) => card.line(p.total ? p.done.toLocaleString('en-US') + ' of ' + p.total.toLocaleString('en-US') + ' attachments' : 'Writing…', p.done, p.total)
      });
    card.line('Finishing the file…');
    const end = await sink.close();
    let missing = '', title, list, actions = end.actions;
    if (r.gaps.length) {
      const R = window.NoetRestore, groups = R.explainFailed(r.gaps, 'exported');
      title = 'Export all: saved, with files missing';
      missing = ' ' + r.gaps.length.toLocaleString('en-US') + ' attachment' + (r.gaps.length === 1 ? ' is' : 's are') + ' NOT in it. All your notes are.' +
        groups.map((g) => ' ' + g.text).join('');
      const lost = r.gaps.filter((g) => R.causeOf(g.why) === 'gone').map((g) => g.key);
      list = lost.length ? noteList(s.notes, lost) : null;
      actions = (actions || []).concat(fixes(groups.map((g) => g.cause), () => exportAll(docs)).map((a) => (a.label === 'Try again' ? { label: 'Export again', run: a.run } : a)));
    }
    card.finish(end.text + missing, { bad: !!missing, title, list, actions, onClose: end.onClose });
  } catch (e) {
    if (sink) await sink.abort().catch(() => {});
    if (ctl.signal.aborted) card.finish('Export cancelled. No file was written.', { autoClose: true });
    else {
      console.error('noet: export failed', e);
      const cause = window.NoetRestore.errorCause(e);
      card.finish('Export failed (' + ((e && e.message) || e) + '). No file was saved. Your notes are unchanged. ' +
        (cause === 'disk' ? window.NoetRestore.ADVICE.disk : 'Try again, and choose another place to save it.'), { bad: true, actions: [{ label: 'Try again', run: () => exportAll(docs) }] });
    }
  } finally {
    exporting = false;
    window.removeEventListener('beforeunload', stayOpen);
  }
}

function restoreEnv() {
  const app = window.__noetApp;
  return {
    state: () => {
      const P = window.__noetPlatform;
      if (!app || !app.booted || app.state.bootError || storePending()) throw new Error('Your notes are still opening. Try again in a moment. Nothing was changed.');
      if (P && P.web && P.web.readOnly) throw new Error('noet is open in another tab, so this one cannot save. Close the other tab and reload. Nothing was changed.');
      return { notes: app.state.notes, folders: app.state.folders, favOrder: app.state.favOrder || [] };
    },
    sanitize: (html) => app.safeHtml(html),
    safeName: (name) => Attach.safeName(name),
    hasLocal: async (meta) => { const M = mirror(); return M ? !!M.urlFor(meta) : !!(await Attach.readLocal(meta)); },
    keep: (meta, blob) => Attach.keepBytes(meta, blob),
    drop: (meta) => (mirror() ? null : Attach.removeLocal(meta)),
    async commit(plan, local) {
      app.flushEditor();
      await new Promise((r) => app.setState({}, r));
      await new Promise((r) => app.setState(window.NoetRestore.merge(app.state, plan, local), r));
      app.persist();
      const ps = window.__noetPlatform && window.__noetPlatform.store;
      if (ps && ps.durable && ps.flush) await ps.flush();
      if (StoreHealth.err) throw new Error('Restored on screen, but saving failed: ' + StoreHealth.err);
      if (plan.fill && app.state.activeId === plan.fill.id) app.loadEditor(true);
    },
    showGaps(where, gaps) {
      const rows = window.NoetRestore.affected(app.state.notes, gaps.map((g) => g.key));
      /* a note's own ids may differ from the backup's: fall back to the ids restore reported */
      const list = noteList(app.state.notes, null, rows.length ? rows : Array.from(new Set(gaps.map((g) => g.noteId))).map((id) => {
        const note = app.state.notes.find((x) => x.id === id);
        return note && { id, title: note.title || 'Untitled', files: Array.from(new Set(gaps.filter((g) => g.noteId === id).map((g) => g.name))) };
      }).filter(Boolean));
      if (list) where.appendChild(list);
    },
    folderPicker: !nativeStore(),
    connected: () => (FS.status !== 'ok' || FS.mode !== 'native' ? null : {
      snapshots: async () => {
        const dir = await FS.dir('backups', false), out = [];
        if (dir) for await (const [name, h] of dir.entries()) if (window.NoetRestore.SNAP.test(name)) out.push({ name, read: async () => (await h.getFile()).text() });
        return out;
      },
      getFile: async (key) => { try { return await (await (await FS.dir('files', false)).getFileHandle(window.NoetRestore.fitName(key))).getFile(); } catch (e) { return null; } }
    }),
    done: (r, text) => {
      UI.toast(text, r.missing > 0, 8000);
      Attach.hydrateInline();
      Backups.schedule();
      if (Cloud.on()) Cloud.pushDirty();
      UI.render();
    }
  };
}

/* first run (and once for an existing library with nowhere to back up to): a small card in the
   corner, never a warning over the notes. "Not now" is remembered. */
const BackupOffer = {
  KEY: 'noet.backup.offer', el: null,
  wanted() {
    const P = window.__noetPlatform;
    let seen = false;
    try { seen = !!localStorage.getItem(this.KEY); } catch (e) {}
    return !!(P && (P.web ? !P.web.readOnly : P.desktop) && !Cloud.on() && !seen && (FS.status === 'off' || FS.mode !== 'native'));
  },
  maybe() {
    if (this.el || !this.wanted()) return;
    const picker = !!window.showDirectoryPicker;
    const el = document.createElement('div');
    el.id = '__x-offer';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Backups');
    el.innerHTML = '<div class="t"></div><div class="d"></div><div class="row">' +
      '<button type="button" class="go"></button><button type="button" class="re">Restore a backup…</button>' +
      '<button type="button" class="no">Not now</button></div>';
    const DV = window.__noetDevsync;
    if (DV && !DV.enabled() && !DV.unavailable()) {
      const sy = document.createElement('button');
      sy.type = 'button'; sy.className = 'sy'; sy.textContent = 'Sync with my other devices';
      sy.onclick = () => { this.dismiss(); DV.open(); };
      el.querySelector('.row').insertBefore(sy, el.querySelector('.no'));
    }
    el.querySelector('.t').textContent = 'Keep a backup on this computer';
    el.querySelector('.d').textContent = picker
      ? 'Your notes live ' + (isDesktop() ? 'on this computer' : 'in this browser') + '. Choose a folder and noet saves dated copies of them, with attachments, there.'
      : 'Your notes live in this browser, which cannot save to a folder. Export all now and then to keep a copy.';
    const go = el.querySelector('.go');
    go.textContent = picker ? 'Choose folder…' : 'Export all';
    go.onclick = async () => {
      if (!picker) { this.dismiss(); window.__noetApp.exportAll(); return; }
      await FS.pick();
      if (FS.status === 'ok') this.dismiss();
    };
    el.querySelector('.re').onclick = () => UI.panel('restore');
    el.querySelector('.no').onclick = () => this.dismiss();
    document.body.appendChild(el);
    this.el = el;
  },
  dismiss() {
    try { localStorage.setItem(this.KEY, '1'); } catch (e) {}
    if (this.el) this.el.remove();
    this.el = null;
  }
};

/* =============== web store (IndexedDB) info, single-writer tab, boot =============== */

const StoreInfo = {
  WARN: 'No folder connected — if the browser\'s site data is cleared, these notes are gone.',
  /* the work copy (cloud off: this browser holds the only copy) with no storage folder */
  noFolderRisk() { const P = window.__noetPlatform; return !!(P && (P.web || P.desktop) && !Cloud.on() && FS.status !== 'ok'); },
  line(e) {
    const P = window.__noetPlatform;
    if (!P || !P.web) return '';
    if (P.web.mode !== 'idb') return 'Notes are stored in this browser (localStorage — the IndexedDB store is unavailable in this session' + (P.web.reason ? ': ' + P.web.reason : '') + ').';
    const used = e && e.usage != null ? $fmt.size(e.usage) + (e.quota ? ' of ' + $fmt.size(e.quota) : '') + ' used' : 'usage unknown';
    return 'Notes are stored in this browser (IndexedDB) · ' + used + ' · ' + (e && e.persisted ? 'persistent storage granted' : 'storage NOT marked persistent — the browser may evict it under pressure');
  },
  async paint(el) {
    const P = window.__noetPlatform;
    if (!el || !P || !P.web) return;
    el.textContent = 'Reading storage…';
    let e = null;
    try { e = await P.web.estimate(); } catch (x) {}
    el.textContent = this.line(e);
    const app = window.__noetApp;
    if (app && app.setState) { app.setState({}); Status.mark(); }   // the footer byte count reads the fresh estimate
  }
};

const ReadOnly = {
  get msg() {
    const P = window.__noetPlatform, why = P && P.web && P.web.blocked;
    if (why === 'legacy') return 'An older version of this app is open in another tab — this tab is read-only while it is, so nothing is copied under it. Close that tab, then reload.';
    if (why === 'copy-failed') return 'Your notes could not be carried over to the new storage (' + (((P.web.error && P.web.error.message) || 'unknown error')) + '). Nothing was changed or lost. Reload to try again.';
    return 'noet is open in another tab — this tab is read-only. Close it, or close the other tab and reload.';
  },
  last: 0,
  /* a save attempt in the read-only tab: the edit cannot be kept, so say so (throttled) */
  write() {
    const now = Date.now();
    if (now - this.last > 8000) { this.last = now; UI.toast(this.msg, true, 8000); }
    this.lock();
  },
  lock() {
    for (const id of ['ed', 'title']) { const el = document.getElementById(id); if (el && el.getAttribute('contenteditable') !== 'false') el.setAttribute('contenteditable', 'false'); }
  },
  show() {
    let b = document.getElementById('__x-rotab');
    if (!b) {
      b = document.createElement('div');
      b.id = '__x-rotab';   // its look: the band-* tokens (UI.css())
      b.setAttribute('role', 'status');
      document.body.appendChild(b);
    }
    b.innerHTML = XI.lock + '<span></span>';
    b.lastChild.textContent = this.msg;   // the band's text is the message, verbatim
    this.lock();
    setInterval(() => this.lock(), 1500);   // the editor remounts on note switches
  }
};

/* Web: start the platform store once we know whether this browser is signed in (that only
   matters for the one-time move off localStorage — signed in: rebuild from server, carrying
   only unsynced edits; otherwise a full local copy). Waits at most 5 s for the answer. */
const StoreBoot = {
  async run() {
    const P = window.__noetPlatform;
    if (!P || !P.web || !P.web.boot) return;
    const legacy = ['catnotes.v1', 'catnotes.v1z', 'bearlike.notes.v2', 'noet.cloud.shadow'].some((k) => { try { return localStorage.getItem(k) !== null; } catch (e) { return false; } });
    if (legacy) for (let i = 0; i < 50 && !Cloud.settled; i++) await new Promise((r) => setTimeout(r, 100));
    /* Work profiles ALWAYS boot signedIn:false. A local token makes Cloud.session truthy, and
       signedIn:true means "rebuild this library from the server" - which on a first step-up is an
       EMPTY database. false = a full local copy (copy-not-move), then the first sync pushes. */
    /* keepLegacy: the work Mac's light mode (the legacy app) still reads these keys on a step-down. */
    await P.web.boot({ signedIn: workProfile() ? false : !!Cloud.session, keepLegacy: workProfile(), freshMeta: workProfile() });
    if (P.web.readOnly) ReadOnly.show();
    UI.render();
  }
};


const Cloud = {
  client: null, session: null, enabled: false, state: 'off', err: '',

  /* settled = the first "is there a session?" answer arrived (the web store's one-time move
     needs it: signed in -> rebuild from server, otherwise a full local copy) */
  settled: false,
  init() {
    const cfg = window.__NOET_SYNC_CONFIG;
    // TEST BUILDS ONLY: a static bearer for the NODE_ENV=test service (NOET_TEST_TOKENS).
    // Honoured on loopback origins only, and scripts/stage-bundle.sh refuses to deploy a
    // sync-config.js that carries one — so it cannot reach either live copy.
    if (cfg && cfg.testToken) {
      if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
        this.client = { auth: { signOut: async () => {} } };
        this.session = { access_token: cfg.testToken, refresh_token: '', user: { user_metadata: { user_name: 'test-token' } } };
        this.applyEnabled();
        return;
      }
      console.error('noet: testToken ignored off-loopback');
    }
    // work-browser (light): no service, no sign-in, never a Supabase client
    if (profileName() === 'work-browser') { this.settled = true; return; }
    // work-agents: the token comes from the same-origin local service, never from sync-config.js
    if (workAgents()) { this.initLocal(cfg); return; }
    // no Supabase in the config (the clean-install default) = sync off: no client, no sign-in
    if (!cfg || !cfg.supabaseUrl || !window.supabase || !window.supabase.createClient) { this.settled = true; return; }
    // iOS shell: PKCE + ASWebAuthenticationSession + Keychain (noet-auth.js, plan §9).
    // No #link= handoff and no redirect bridge on native.
    if (window.NoetAuth && window.NoetAuth.isNative()) {
      // the auth-needed toast is SyncStatus.announce's (once per episode, polish #5); the
      // state itself lands in Settings › Sync, which is the only place sync is shown on iOS
      this.native = window.NoetAuth.attachCloud(this, {
        toast: () => {},
        render: () => {
          if (Cloud.authState === 'auth-needed' || Cloud.authState === 'blocked') SyncStatus.set('auth-needed', Cloud.authMsg);
          UI.render();
        }
      });
      return;
    }
    try {
      this.client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
        auth: { persistSession: true, detectSessionInUrl: true }
      });
    } catch (e) { this.settled = true; return; }
    // session handoff from another copy of the app (e.g. the public copy signs
    // in, then links this one): #link=<refresh token> mints a local session
    const lm = /[?&#]link=([^&]+)/.exec(location.hash);
    if (lm) {
      const rt = decodeURIComponent(lm[1]);
      history.replaceState(null, '', location.pathname);
      this.client.auth.refreshSession({ refresh_token: rt })
        .then(({ data }) => {
          this.session = data && data.session;
          // a link-handoff targets a personal device — sync is the point, so
          // it switches itself on rather than leaving a signed-out-of-sync app
          if (this.session) localStorage.setItem('noet.cloud.on', '1');
          this.applyEnabled();
        })
        .catch((e) => {
          // one-time links die after ~1h (refresh-token TTL) — say so instead of
          // silently booting unsigned-in, which reads as "sync is broken"
          this.session = null; this.applyEnabled();
          UI.toast('Sign-in link failed (' + ((e && e.message) || 'expired') + ') — ask for a fresh one.', true, 12000);
        });
      return;
    }
    this.client.auth.getSession().then(({ data }) => { this.session = data && data.session; this.applyEnabled(); }).catch(() => { this.settled = true; });
    this.client.auth.onAuthStateChange((_ev, s) => { this.session = s; this.applyEnabled(); });
  },
  /* work-agents: GET <localSession> (same-origin) -> {ok, token}. The token lives in memory only
     and is fetched again at every boot. A failed fetch is a visible sync error, not a silent off. */
  async initLocal(cfg) {
    this.client = { auth: { signOut: async () => {} } };
    try {
      if (localStorage.getItem('noet.cloud.on') === null) localStorage.setItem('noet.cloud.on', '1');
      const r = await fetch(cfg.localSession || '/api/local-session', { cache: 'no-store', credentials: 'same-origin' });
      let j = null; try { j = await r.json(); } catch (e) {}
      if (!r.ok || !j || !j.ok || !j.token) throw new Error((j && j.error) || ('HTTP ' + r.status));
      this.session = { access_token: j.token, refresh_token: '', user: { user_metadata: { user_name: 'this Mac' } } };
      this.localErr = '';
    } catch (e) {
      this.session = null;
      this.localErr = 'Local noet service did not answer (' + ((e && e.message) || e) + ')';
      try { SyncStatus.set('error', this.localErr); } catch (e2) {}
    }
    this.applyEnabled();
    if (this.localErr) { this.state = 'err'; this.err = this.localErr; UI.render(); }
  },
  linkUrl() {
    // a URL for another copy of this app (typically the tailnet-served one)
    // that signs it in using this session's refresh token (rotated on use)
    if (!this.session || this.native) return null;
    const app = window.__NOET_SYNC_CONFIG.appUrl;   // the personal web copy's origin (config/sync/)
    if (!app) return null;
    return app + '/Notes.dc.html#link=' + encodeURIComponent(this.session.refresh_token);
  },
  on() { return !!(this.enabled && this.session && this.client); },
  token() { return this.session && this.session.access_token; },
  async signIn() {
    if (workCopy()) { UI.toast('Personal sign-in is not offered on the work copy.', true); return; }
    if (!this.client) { UI.toast('This copy of noet has no cloud sync, so there is nothing to sign in to. ' + safe(), true, 8000); return; }
    const failed = (e) => problem('signin', 'Sign-in failed', 'noet could not sign you in (' + ((e && e.message) || e) + '). ' + safe() + ' Check your connection, then try again.',
      [{ label: 'Try again', run: () => this.signIn() }]);
    if (this.native) {
      try { await this.native.signIn(); }
      catch (e) { if (!/cancel/i.test(String(e && (e.code || e.message)))) failed(e); }
      return;
    }
    try {
      // Sign-ins route through the allowlisted host's bridge page, which hands
      // the token hash back to whatever copy of the app started the flow.
      const here = btoa(location.origin + location.pathname).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const bridge = (window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.authBridge) || (location.origin + '/app/auth-bridge.html');
      await this.client.auth.signInWithOAuth({
        provider: 'github',
        options: { redirectTo: bridge + '?b=' + here }
      });
    } catch (e) { failed(e); }
  },
  async signOut() {
    if (this.native) await this.native.signOut();
    else { try { await this.client.auth.signOut(); } catch (e) {} }
    this.enabled = false;
    localStorage.setItem('noet.cloud.on', '');
    this.applyEnabled();
  },
  setEnabled(v) {
    if (v && !this.session) { this.signIn(); return; }
    this.enabled = !!v;
    localStorage.setItem('noet.cloud.on', this.enabled ? '1' : '');
    this.applyEnabled();
  },
  engine: null,
  applyEnabled() {
    this.settled = true;
    if (this.engine) { this.engine.stop(); this.engine = null; }
    // the web store is chosen at boot: an engine made before that would sync against the
    // wrong store (and race the one-time localStorage move) — start once it is ready
    const P = window.__noetPlatform;
    if (P && P.web && P.web.mode === 'pending') {
      if (!this._awaitStore) this._awaitStore = storeReady().then(() => { this._awaitStore = null; this.applyEnabled(); });
      return;
    }
    const on = localStorage.getItem('noet.cloud.on');
    // iOS: sync is the point of the app, and WebView localStorage may be purged — an
    // absent flag means ON there; only an explicit '' (paused / signed out) is off
    const want = on === '1' || (on === null && !!nativeStore());
    this.enabled = want && !!this.session;
    // a second tab of the same browser is read-only (noet-platform web lock): never sync there
    if (this.enabled && P && P.web && P.web.readOnly) {
      this.state = 'err'; this.err = ReadOnly.msg;
      SyncStatus.set('error', ReadOnly.msg);
      UI.render();
      return;
    }
    SyncStatus.set(this.enabled ? 'syncing' : 'off');
    if (this.enabled) {
      this.state = 'ok'; this.err = '';
      try { this.engine = this.makeEngine(); this.engine.start(); }
      catch (e) { this.state = 'err'; this.err = e.message; }
      AttBackup.wake();   // attachments that waited for a sign-in
    } else {
      this.state = 'off';
    }
    UI.render();
  },
  svc() { return window.__NOET_SYNC_CONFIG.serviceUrl; },
  async api(path, opts) {
    const o = opts || {};
    const r = await tfetch(this.svc() + path, {
      method: o.method || 'GET',
      headers: Object.assign({ Authorization: 'Bearer ' + this.token() },
        o.body ? { 'Content-Type': 'application/json' } : {}),
      body: o.body || undefined
    }, !!o.body);
    let j = null;
    try { j = await r.json(); } catch (e) {}
    if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || 'HTTP ' + r.status);
    return j;
  },
  /* ---- sync engine adapter (noet-sync-engine.js, plan §8) ----
     The engine owns push/pull/merge; this is its web store + transport + UI hooks.
     Defects 1-7 of the plan are fixed in the engine (CAS 409 = conflict, edits beat
     deletes, durable delete outbox, deferred-not-dropped edits under the caret,
     folder deletes, one folder signature). */
  deviceName() {
    const P = window.__noetPlatform;
    if (P && P.native) return 'iPhone';
    if (workAgents()) return 'web · this Mac';
    const h = location.hostname;
    return window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.workCopy ? 'web · work' : /ts\.net$/.test(h) ? 'web · personal' : 'web';
  },
  isEditing(id) {
    const app = window.__noetApp;
    const ae = document.activeElement;
    return !!(app && app.state && app.state.activeId === id && ae && (ae.id === 'ed' || ae.id === 'title'));
  },
  makeEngine() {
    const E = window.NoetSyncEngine;
    const P = window.__noetPlatform || {};
    if (!E) throw new Error('sync engine not loaded');
    if (!P.syncMeta) throw new Error('sync metadata store unavailable on this platform');
    const meta = P.syncMeta;
    return E.create({
      transport: this.transport(),
      store: {
        // readStateFull (never readState): the truth may live only in catnotes.v1z
        readState: async () => {
          const s = await readStateFull();
          const app = window.__noetApp;
          if (!s || !Array.isArray(s.notes) || !app || !app.state) return null;   // not ready: cursor must not move
          return { notes: s.notes, folders: s.folders || [] };
        },
        readMeta: async () => {
          const m = await meta.load();
          if (m) return m;
          const s = await readStateFull();
          return E.migrateLegacy(Object.assign(meta.legacy(), { folders: (s && s.folders) || [] }));
        },
        commit: async (state, m, info) => {
          const touched = new Set((info && info.touched) || []);
          // iOS: state + meta in ONE SQLite transaction (noet-platform store.commit)
          if (meta.atomic) {
            if (state) await this.applyState(state, touched, m);
            else await meta.save(m);
            this.outbox = (m.outbox || []).length; Status.notify();
            return;
          }
          if (state) await this.applyState(state, touched);
          try { meta.save(m); }   // AFTER the state is durable: the cursor never runs ahead of its rows
          catch (e) { StoreHealth.fail(e); throw e; }
          this.outbox = (m.outbox || []).length; Status.notify();
        }
      },
      pullOnly: !!(window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.pullOnly),
      pollMs: (window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.pollMs) || undefined,
      device: this.deviceName(),
      lww: (id) => id === CLIP_ID,           // the clipboard note keeps its last-writer-wins behaviour
      isEditing: (id) => this.isEditing(id),
      onEvent: (ev) => this.onEngineEvent(ev),
      triggers: P.net,
      uploads: () => this.uploadPending()
    });
  },
  /* The service transport: (method, path, body) -> { status, json }. On iOS it goes through
     NoetAuth's wrapTransport, which refreshes the native session (plain api() does not). */
  transport() {
    const t = async (method, path, body) => {
      const r = await tfetch(this.svc() + path, {
        method, cache: 'no-store',   // a cached /sync page is a stale "nothing new"
        headers: Object.assign({ Authorization: 'Bearer ' + this.token() }, workAgents() ? { 'X-Noet-Client': 'web' } : {}, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined
      });
      let json = null;
      try { json = await r.json(); } catch (e) {}
      return { status: r.status, json };
    };
    return this.native ? this.native.wrapTransport(t) : t;
  },
  /* the work gate's current work sign-in code (server POST /gate/code). Throws an
     Error whose .status is the HTTP status (0 = no answer: off the personal network). */
  async gateCode() {
    let r;
    try { r = await this.transport()('POST', '/gate/code'); }
    catch (e) { const err = new Error('network'); err.status = 0; throw err; }
    const j = r && r.json;
    if (!r || r.status !== 200 || !j || !/^\d{6}$/.test(String(j.code))) {
      const err = new Error((j && j.error) || ('HTTP ' + (r ? r.status : 0))); err.status = r ? r.status : 0; throw err;
    }
    return j;
  },
  /* write the merged state durably, then hand it to the app. Every note the merge
     did NOT touch is re-based on the app's live copy, so keystrokes that landed
     while the cycle was on the network are never overwritten. */
  async applyState(state, touched, syncMeta) {
    const app = window.__noetApp;
    // native: read the base FIRST, then snapshot live state and commit with no await in
    // between — a keystroke can't land between the snapshot and the transaction
    const base0 = syncMeta ? ((await readStateFull()) || {}) : null;
    const live = (app && app.state && app.state.notes) || [];
    const liveById = new Map(live.map((n) => [n.id, n]));
    const mergedIds = new Set(state.notes.map((n) => n.id));
    const notes = [];
    for (const n of live) if (!mergedIds.has(n.id) && !touched.has(n.id)) notes.push(n);   // created since the read
    for (const n of state.notes) {
      if (touched.has(n.id)) notes.push(n);
      else if (liveById.has(n.id)) notes.push(liveById.get(n.id));
      // else: deleted locally since the read — stays deleted
    }
    const folders = state.folders.slice();
    if (syncMeta) {
      const obj = Object.assign({}, base0, app && app.state ? { activeId: app.state.activeId, tabs: app.state.tabs } : {}, { notes, folders });
      const committing = window.__noetPlatform.syncMeta.commit(obj, syncMeta, { touched: Array.from(touched) });
      // hand the merge to the app in the SAME tick (logic.state updates synchronously):
      // an app persist() landing while the transaction is in flight must already carry
      // the merged notes — a pre-merge snapshot saved then would read as "user deleted
      // every note of this page" and queue delete ops (seen on the sim: 300 notes)
      let setP = Promise.resolve();
      if (app) setP = new Promise((res) => app.setState({ notes: notes.slice(), folders }, res));
      await committing;
      if (!app) return;
      await setP;
      if (touched.has(app.state.activeId)) app.loadEditor(true);
      Attach.hydrateInline();
      UI.render();
      return;
    } else {
      const base = (await readStateFull()) || {};
      await writeStateDurable(Object.assign({}, base, app && app.state ? { activeId: app.state.activeId, tabs: app.state.tabs } : {}, { notes, folders }));
    }
    if (!app) return;
    const activeTouched = touched.has(app.state.activeId);
    await new Promise((res) => app.setState({ notes: notes.slice(), folders }, res));
    if (activeTouched) app.loadEditor(true);
    Attach.hydrateInline();
    UI.render();
  },
  onEngineEvent(ev) {
    if (ev.type === 'progress') { SyncStatus.progress(ev); return; }
    // iOS: a finished sync cycle refreshes the attachment mirror (manifest diff, GC)
    if (ev.type === 'status' && ev.state === 'ok' && mirror()) mirror().cycle('sync');
    if (ev.type === 'status') {
      if (ev.state === 'err') {
        this.state = 'err';
        // only a genuine LOCAL store failure (StoreHealth saw it) gets the out-of-storage
        // wording; an engine error text that merely mentions "quota" (e.g. a server-side
        // quota) is shown as-is, never relabelled as this browser's storage
        this.err = StoreHealth.err || ev.err;
        if (this.engine && this.engine.status && this.engine.status.gaveUp) this.stopped();
      } else if (ev.state === 'ok') {
        // a green cycle never masks a failed local write
        if (StoreHealth.err) { this.state = 'err'; this.err = StoreHealth.err; }
        else { this.state = 'ok'; this.err = ''; clearProblem('cloudsync'); }
      }
      SyncStatus.engineStatus(ev);
      UI.render();
    } else if (ev.type === 'conflict') {
      UI.toast('"' + (ev.title || 'Untitled') + '" was edited on two devices — the other copy kept the note; yours is saved beside it as "' + ev.forkTitle + '".', true, 12000);
    } else if (ev.type === 'restored') {
      UI.toast((ev.folder ? 'Folder "' : '"') + (ev.title || 'Untitled') + '" was edited elsewhere — restored instead of deleted.', false, 8000);
    }
  },
  stopped() {
    const cause = cloudCause(this.err);
    problem('cloudsync', 'Cloud sync has stopped', 'noet stopped trying after repeated failures (' + plainError(String(this.err).replace(/^stopped retrying after \d+ failed attempts — /, '')) + '). ' +
      safe() + ' Changes will upload once sync works again. ' + window.NoetRestore.ADVICE[cause],
      cause === 'signin' ? [{ label: 'Sign in', run: () => this.signIn() }] : [{ label: 'Try again', run: () => this.retry() }]);
  },
  onLocalChange() {
    if (this.on() && this.engine) this.engine.localChange();
  },
  pushDirty() { if (this.on() && this.engine) return this.engine.kick('local'); },
  /* the status line: "up to date" only after a completed pull, an empty outbox AND a
     successful last local write (noet-sync-engine.js statusLine) */
  outbox: 0,
  statusLine() {
    const st = (this.engine && this.engine.status) || {};
    return window.NoetSyncEngine.statusLine({
      storeErr: StoreHealth.err, state: this.state === 'err' ? 'err' : st.state, err: plainError(this.err || st.err),
      gaveUp: !!st.gaveUp, lastOk: st.lastOk || 0, outbox: this.outbox
    });
  },
  /* "Retry sync": re-attempt the local save first (it may be the thing failing), then an
     explicit kick, which re-arms an engine that gave up */
  async retry() {
    const app = window.__noetApp;
    if (app && app.persist) { try { app.persist(); } catch (e) {} }
    await new Promise((r) => setTimeout(r, 50));
    if (this.on() && this.engine) { this.state = 'ok'; this.err = ''; await this.engine.kick('manual'); }
    UI.render();
  },
  pull() { if (this.on() && this.engine) return this.engine.kick('manual'); },
  /* "this blob is on the server" — noet.cloud.atts2. The old key noet.cloud.atts is
     kept write-only for rollback and never read: markCloudAtt (inline inserts) wrote
     it BEFORE any upload, so on storage-folder devices it claims uploads that never
     happened. Everything local is re-verified once against GET /att/status. */
  uploadedAtt(id) {
    try { return !!JSON.parse(localStorage.getItem('noet.cloud.atts2') || '{}')[id]; } catch (e) { return false; }
  },
  markAttUploaded(id) {
    for (const k of ['noet.cloud.atts2', 'noet.cloud.atts']) {
      let m = {};
      try { m = JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) {}
      m[id] = 1;
      try { localStorage.setItem(k, JSON.stringify(m)); } catch (e) {}
    }
  },
  /* bytes of an attachment this device has NO storage folder for (plan defect 7): held
     in memory until the upload step sends them; hydrate/open read them meanwhile */
  held: {}, heldMeta: {},
  holdAtt(meta, file) { this.held[meta.id] = file; this.heldMeta[meta.id] = meta; },
  /* engine step 2: every locally-held attachment not yet uploaded, retried from the
     durable uploaded-set on every cycle (not only when its note is next edited —
     plan defect 7). One failure never fails the cycle. iOS: the mirror's chunked path. */
  attTries: {},
  async uploadPending() {
    if (mirror()) return mirror().uploadPending();
    const s = await readStateFull();
    let n = 0;
    const live = new Set();
    for (const note of ((s && s.notes) || [])) {
      for (const a of (note.attachments || [])) {
        live.add(a.id);
        const held = this.held[a.id];
        if ((!a.local && !held) || this.uploadedAtt(a.id) || (this.attTries[a.id] || 0) >= 3) continue;
        try {
          if (await this.uploadAtt(a, held)) { n++; delete this.held[a.id]; }
          else this.attTries[a.id] = (this.attTries[a.id] || 0) + 1;
        } catch (e) { this.attTries[a.id] = (this.attTries[a.id] || 0) + 1; }
      }
    }
    for (const id of Object.keys(this.held)) if (!live.has(id)) delete this.held[id];   // chip removed before upload
    return n;
  },
  /* one attachment -> the service. Already there (same size) = done without bytes;
     > 20 MB (the single-PUT cap) goes as 8 MB chunks resuming from /att/status. */
  async uploadAtt(a, fileIn) {
    const file = fileIn || await Attach.readLocal(a);
    if (!file) return false;
    const q = '?id=' + encodeURIComponent(a.id) + '&name=' + encodeURIComponent(a.name);
    const H = { Authorization: 'Bearer ' + this.token() };
    let st = null;
    try { const r = await tfetch(this.svc() + '/att/status' + q, { headers: H, cache: 'no-store' }); if (r.ok) st = await r.json(); } catch (e) {}
    if (st && st.exists && st.size === file.size) { this.markAttUploaded(a.id); return true; }
    if (file.size <= 20 * 1048576) {
      const r = await tfetch(this.svc() + '/att' + q, { method: 'PUT', headers: H, body: new Uint8Array(await file.arrayBuffer()) }, true);
      if (r.ok) this.markAttUploaded(a.id);
      return r.ok;
    }
    const CH = 8 * 1048576;
    let off = (st && st.partial) || 0;
    for (let guard = 0; guard < Math.ceil(file.size / CH) * 3 + 4; guard++) {
      const r = await tfetch(this.svc() + '/att' + q + '&offset=' + off + '&total=' + file.size, { method: 'PUT', headers: H, body: new Uint8Array(await file.slice(off, off + CH).arrayBuffer()) }, true);
      let j = null; try { j = await r.json(); } catch (e) {}
      if (r.ok && j && j.sha256) { this.markAttUploaded(a.id); return true; }
      if ((r.ok || r.status === 409) && j && typeof j.offset === 'number') { off = j.offset; continue; }
      return false;
    }
    return false;
  },
  async fetchAtt(a, signal) {
    const r = await tfetch(this.svc() + '/att?id=' + encodeURIComponent(a.id) + '&name=' + encodeURIComponent(a.name), {
      headers: { Authorization: 'Bearer ' + this.token() }, signal
    });
    if (!r.ok) throw Object.assign(new Error('cloud fetch failed (' + r.status + ')'), { status: r.status });
    const blob = await r.blob();
    return new File([blob], a.name, { type: a.type || 'application/octet-stream' });
  },
  account() {
    const u = this.session && this.session.user;
    if (!u) return '';
    const meta = (u.user_metadata || {});
    return meta.user_name || meta.email || (u.email || '') || 'signed in';
  }
};



/* compact md→html + html→text for the AI module (JS ports of the sweep's) */
function html2textShim(html) { return window.NoetAiEndpoint.html2text(html); }
function md2htmlShim(md, opts) {
  const images = (opts && opts.images) || new Set();   // web pictures the note already had
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  let out = [], list = null, fence = false, buf = [], inTable = false;
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const FAV = (dom, px) => workProfile()
    ? '<span aria-hidden="true" style="display:inline-block;width:' + (px || 15) + 'px;height:' + (px || 15) + 'px;line-height:' + (px || 15) + 'px;border-radius:3px;background:rgba(128,128,128,.25);font-size:10px;text-align:center;vertical-align:-2px;margin-right:4px;">' + esc(String(dom || '?').replace(/^www\./, '').charAt(0).toUpperCase()) + '</span>'
    : '<img src="https://www.google.com/s2/favicons?domain=' + encodeURIComponent(dom) + '&sz=64" alt="" style="width:' + (px || 15) + 'px;height:' + (px || 15) + 'px;border-radius:3px;vertical-align:-2px;margin-right:4px;">';
  const inl = (t) => esc(t).replace(/"(?=[^\s)]*\))/g, '%22')   // a quote in a target must not end the attribute
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(new RegExp('(!?)\\[([^\\]]+)\\]\\((attachment:\\/\\/[A-Za-z0-9_-]{6,64}|favicon:\\/\\/[A-Za-z0-9.-]+|(?:https?|mailto|tel|noet' + OLD_SCHEMES + '):[^)\\s]+|#[^)\\s]+)\\)', 'g'),
      (m, bang, txt, url) => {
        if (url.startsWith('favicon://')) return FAV(url.slice(10), bang ? 18 : 15) + (bang ? esc(txt) : '<a href="https://' + url.slice(10) + '">' + txt + '</a>');
        if (url.startsWith('attachment://')) {
          // EVERY attachment:// ref renders an img — bang or not. The model
          // writes banners as bare refs when it feels like it (the owner's live
          // PlugClaw run, 2026-09-12: "PlugClaw hero — device + adapter"
          // degraded to a text link because the caption had no image-y
          // words). The attachment's OWN type is the arbiter: hydrateInline
          // swaps non-image atts (PDFs, STLs…) to 📎 links at render time,
          // so caption vocabulary is never load-bearing here. Quotes are
          // escaped too: model captions land in an alt=" attribute.
          return '<img ' + Att.attrs(url.slice(13)) + ' alt="' + txt.replace(/"/g, '&quot;') + '" style="max-width:100%;border-radius:8px;margin:4px 0;">';
        }
        if (bang && images.has(url.replace(/&amp;/g, '&'))) return '<img src="' + url + '" alt="' + txt.replace(/"/g, '&quot;') + '" style="max-width:100%;">';
        let host = ''; try { if (url.startsWith('http')) host = new URL(url).hostname; } catch (e) {}
        return (host ? FAV(host, 15) : '') + '<a href="' + url + '">' + txt + '</a>';
      });
  const closeList = () => { if (list) { out.push(list === 'check' ? '</ul>' : '</' + list + '>'); list = null; } };
  const closeTable = () => { if (inTable) { out.push('</tbody></table>'); inTable = false; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    if (l.trim().startsWith('```')) {
      if (fence) { out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>'); buf = []; fence = false; }
      else { closeList(); closeTable(); fence = true; }
      continue;
    }
    if (fence) { buf.push(l); continue; }
    let m;
    if (m = /^(#{1,6})\s+(.*)$/.exec(l)) {
      closeList(); closeTable();
      const lv = Math.min(3, Math.max(2, m[1].length));
      out.push('<h' + lv + '>' + inl(m[2]) + '</h' + lv + '>');
    } else if (/^\|.*\|$/.test(l)) {
      closeList();
      const cells = l.slice(1, -1).split('|');
      if (/^\s*:?-{2,}/.test(cells[0] || '')) continue; // separator row
      if (!inTable) { out.push('<table><thead>'); inTable = 'head'; }
      const tag = inTable === 'head' ? 'th' : 'td';
      out.push('<tr>' + cells.map((c) => '<' + tag + '>' + inl(c.trim()) + '</' + tag + '>').join('') + '</tr>');
      if (inTable === 'head') { out.push('</thead><tbody>'); inTable = true; }
    } else if (m = /^\s*[-*]\s+\[([ xX])\](?:\s+(.*))?$/.exec(l)) {
      closeTable();
      if (list !== 'check') { closeList(); out.push('<ul data-checklist="1">'); list = 'check'; }
      out.push('<li data-check="' + (m[1] === ' ' ? '0' : '1') + '">' + (inl(m[2] || '') || '<br>') + '</li>');
    } else if (m = /^[-*]\s+(.*)$/.exec(l)) {
      closeTable();
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push('<li>' + inl(m[1]) + '</li>');
    } else if (m = /^\d+\.\s+(.*)$/.exec(l)) {
      closeTable();
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push('<li>' + inl(m[1]) + '</li>');
    } else if (m = /^>\s?(.*)$/.exec(l)) {
      closeList(); closeTable();
      out.push('<blockquote>' + inl(m[1]) + '</blockquote>');
    } else if (!l.trim()) {
      closeList(); closeTable();
      if (out[out.length - 1] !== '<div><br></div>') out.push('<div><br></div>');
    } else {
      closeList(); closeTable();
      out.push('<div>' + inl(l) + '</div>');
    }
  }
  closeList(); closeTable();
  if (fence && buf.length) out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
  return out.join('\n');
}

/* =============== AI cleanup (client-side; work copy safe) =============== */
/* Provider settings and keys live ONLY in this browser's localStorage. Calls
   use the sealed island proxy, or an explicitly selected direct route outside
   the work origin. Search always uses the sealed proxy. Flow: clean the
   note with the proven prompt, then APPLY it — the cleaned note replaces
   the live one and the original archives itself. No preview step (the owner,
   2026-09-13: the results are solid, always apply and archive the old). */

const AIPROMPT = `You reformat personal notes. The note below lost its structure to copy-paste. Your job is NOT to summarize it — it is to reorganize the SAME content into a clean, highly readable format. Every piece of information in the note must still be present after you are done: either in its place in the clean layout, or below the divider (rule 6).

Hard rules — violating any of these makes the output worthless:
1. Never invent facts, and never summarize away detail. Reorganize and format only. If a fact, number, link, or phrase existed in the original, it must exist in your output somewhere.
2. Preserve every link, price, number, rating, name, and date exactly as written.
3. Keep the owner's own first-person statements (decisions, plans, opinions) VERBATIM, at the top under a "My take" heading — they are the point of the note. If none exists, skip this section.
4. Never delete attachments or images, including favicons and logos. An image you are confident belongs to a section goes inline there (emit ![description](attachment://ID) using the attached-files ids below); every other image goes below the divider with its reference intact. If the note centers on a physical product or gear, the note OPENS with a photo banner: ONE block of its 1-3 best attached product photos inline at the very top, one per line, before the first heading — then the note begins. The banner is never split around the title heading and never appears twice: if the incoming note already opens with product images, carry THAT banner over as the one banner (you may re-pick which photos, but emit one block, once, with each photo appearing exactly once).
5. Delete only unambiguous paste garbage: raw base64 or hash blobs, empty or duplicated link shells, stray separator characters, fragments that start mid-word. If unsure, it goes below the divider.
6. THE DIVIDER: after the clean note, add a horizontal rule and "## Unsorted — kept for safety" holding everything you were unsure about. Never silently drop anything.
7. Documents (PDFs, STLs, etc.) are linked, not embedded: emit [file name](attachment://ID).

Formatting — the core of the job: headers per topic; list-runs become bullets; quote blocks for verbatim source text; fenced code for commands/config/IDs/URLs-as-data; tables when things share attributes (facts verbatim in cells); bold fact labels; short paragraphs; shallow hierarchy.

8. ICON LINE: the very first line of your output must be 'ICON: <choice>' — one small mark that identifies the note at a glance in a list. Prefer an emoji when a fitting one exists (Linux, Rust, Python, synth, camera...); otherwise '@domain' of the site or vendor the note centers on (e.g. '@github.com'). Nothing else on that line.
9. Inline icons aid scanning: where a product, tool, brand, or vendor is introduced, prefix it with ![name](favicon://domain) — for example ![GitHub](favicon://github.com) — one icon per distinct entity, at its first or most prominent mention (section leads, table rows, key bullets). Do not icon ordinary words or every mention, and do NOT put favicon:// next to a markdown link — links get their favicon automatically.

Output: the ICON line, then ONLY the reformatted note in Markdown. No preamble. Two tool-consumed sections may follow the note (never shown to the owner):
A. '## Queries for enrichment' — when web lookups would genuinely improve the note (official docs, canonical links, current facts): 0-4 lines of exactly 'query: <3-8 word search query>'.
B. '## Photos' — when the note centers on a physical product or gear AND a link in the note points at a page whose main image shows it (product page, official site, store listing): 1-3 lines of exactly 'photo: <url> | <caption>', with <url> copied EXACTLY from a link already in the note (never invented) and <caption> 2-6 words naming what the page's image shows. Omit section B for non-product notes or when no such link exists.

`;

const ENRICHPROMPT = `You are finishing a personal note. Below are (1) your first pass at the cleaned note and (2) SOURCE lines fetched from the web just now. Produce the FINAL note:

- Weave the fetched material directly into the note where it belongs: canonical/official links INLINE as markdown links, copying each URL exactly from its SOURCE line (for example, write [MQTT Sensor docs](https://www.home-assistant.io/integrations/sensor.mqtt/) at the spot it belongs). Identifications go in their sections, confirmed specs and details in their places.
- PRODUCT PHOTO BANNER: if the note centers on a physical product or gear, its final form OPENS with ONE block of 1-3 product photos inline at the very top, one per line, before the first heading — attached images the note already owns come first, the block is never split around the title heading, and each photo appears exactly once. If the incoming note already opens with product images, carry THAT banner over (you may re-pick, but one block, once). Only end with a '## Photos' section when the note's OWN attachments do not already cover the banner: 0-3 lines of exactly 'photo: <url> | <caption>', where <url> is copied EXACTLY from a SOURCE line (or a link already in the note) whose main image actually shows the product — official stores, product pages, hands-on reviews — and <caption> is 2-6 words naming what it shows. Prefer fewer, better photos. Omit the section for non-product notes or when the note's own photos suffice. It is consumed by tooling, never shown to the owner.
- Include a markdown link for every genuinely useful SOURCE (usually 2-5 of the most authoritative); skip weak or duplicative ones rather than padding.
- All original content preserved: the owner's "My take" and verbatim first-person statements untouched, every link, number, and fact from the first pass still present, the "Unsorted — kept for safety" divider and its contents at the bottom.
- No invented facts — use ONLY what the SOURCE lines say. No marketing copy.
- Start your output with the ICON line, exactly as in the first pass. Drop the "Queries for enrichment" section — it was search tooling, not note content.

Output: the ICON line, then ONLY the final note in Markdown. No preamble.
`

const AI = {
  /* desktop: the key is saved in the system keychain together with the provider's origin, and
     Rust attaches it. The page writes it and can ask where it belongs; it cannot read it back. */
  _keyOrigin: null, _ready: null,
  invoke(cmd, args) { return window.__TAURI_INTERNALS__.invoke(cmd, args); },
  ready() {
    if (!isDesktop()) return Promise.resolve();
    if (!this._ready) this._ready = (async () => {
      const old = localStorage.getItem('noet.ai.key');
      if (old) { await this.invoke('ai_key_set', { key: old, url: this.url() }); localStorage.removeItem('noet.ai.key'); }
      this._keyOrigin = ((await this.invoke('ai_key_status')) || {}).origin || null;
    })().catch((e) => { this._ready = null; console.warn('noet: keychain unavailable', e); });
    return this._ready;
  },
  keyOrigin() { return this._keyOrigin; },
  /* desktop: a marker, never the key, when one is saved for the configured provider */
  key() {
    if (isDesktop()) { try { return this._keyOrigin === new URL(this.url()).origin ? 'keychain' : ''; } catch (e) { return ''; } }
    try { return localStorage.getItem('noet.ai.key') || ''; } catch (e) { return ''; }
  },
  setKey(k) {
    if (isDesktop()) {
      const url = this.url();
      this._ready = this.ready().then(() => this.invoke('ai_key_set', { key: k || '', url }))
        .then((s) => { this._keyOrigin = (s && s.origin) || null; })
        .catch((e) => UI.toast('The key was not saved to the keychain: ' + e, true, 8000));
      return this._ready;
    }
    try { localStorage.setItem('noet.ai.key', k || ''); } catch (e) {}
  },
  /* 'api', or (desktop only) the user's own 'claude' or 'codex' program */
  engine() { try { const v = localStorage.getItem('noet.ai.engine'); return isDesktop() && (v === 'claude' || v === 'codex') ? v : 'api'; } catch (e) { return 'api'; } },
  setEngine(v) { try { localStorage.setItem('noet.ai.engine', v); } catch (e) {} },
  braveKey() { try { return localStorage.getItem('noet.ai.bravekey') || ''; } catch (e) { return ''; } },
  setBraveKey(k) { try { localStorage.setItem('noet.ai.bravekey', k || ''); } catch (e) {} },
  url() { try { return localStorage.getItem('noet.ai.url') || window.NoetAiEndpoint.DEFAULTS.url; } catch (e) { return window.NoetAiEndpoint.DEFAULTS.url; } },
  setUrl(v) { try { localStorage.setItem('noet.ai.url', v); } catch (e) {} },
  model() { try { const v = localStorage.getItem('noet.ai.model'); return v === null ? window.NoetAiEndpoint.DEFAULTS.model : v; } catch (e) { return window.NoetAiEndpoint.DEFAULTS.model; } },
  setModel(v) { try { localStorage.setItem('noet.ai.model', v); } catch (e) {} },
  directAllowed() { return !(window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.workCopy); },
  /* unset: the proxy route, or direct when this copy has no relay configured */
  route() { try { const v = localStorage.getItem('noet.ai.route'); if (!this.directAllowed()) return 'proxy'; if (isDesktop() && !this.relayUrl()) return 'direct'; return v === 'direct' || (v === null && !this.relayUrl()) ? 'direct' : 'proxy'; } catch (e) { return 'proxy'; } },
  setRoute(v) { try { localStorage.setItem('noet.ai.route', v === 'direct' && this.directAllowed() ? 'direct' : 'proxy'); } catch (e) {} },
  endpoint() { return { url: this.url(), model: this.model(), route: this.route() }; },
  /* the island relay (sync config aiRelayUrl, e.g. https://<host>/app/ai-proxy.php); absent = the proxy route is unavailable */
  relayUrl() { return (window.__NOET_SYNC_CONFIG && window.__NOET_SYNC_CONFIG.aiRelayUrl) || null; },
  relayHost() { try { return new URL(this.relayUrl()).hostname; } catch (e) { return ''; } },
  html2text: html2textShim,
  md2html: md2htmlShim,
  /* the dedicated AI proxy key (NOET_AI_KEY): seals proxy calls end to end, so a
     network HTTPS-inspection proxy sees only ciphertext (noet-ai-crypt.js). Not the
     clipboard passphrase, not the sync token. */
  proxyKey() { try { return localStorage.getItem('noet.ai.proxykey') || ''; } catch (e) { return ''; } },
  setProxyKey(k) { try { localStorage.setItem('noet.ai.proxykey', k || ''); } catch (e) {} },
  /* One encrypted relay call → upstream body and parsed JSON. Proxy-route chat
     and all Brave searches go through the island relay; the request (keys,
     note text, mode) and the answer are AES-GCM sealed with the AI proxy key. */
  async relay(mode, upstreamKey, payload, upstreamUrl) {
    if (!this.relayUrl()) throw new Error('No AI relay configured for this copy (aiRelayUrl in sync config)');
    if (!this.proxyKey()) throw new Error('No AI proxy key set — Settings ▸ AI cleanup');
    if (!window.NoetAiCrypt) throw new Error('AI encryption module missing — reload the app');
    const res = await window.NoetAiCrypt.request({
      fetch: (u, o) => fetch(u, o), url: this.relayUrl(), aiKey: this.proxyKey(), mode, upstreamKey, payload, upstreamUrl
    });
    let j = {};
    try { j = JSON.parse(res.body); } catch (e) {}
    return { ok: res.status >= 200 && res.status < 300, status: res.status, body: res.body, j: j || {} };
  },
  /* one direct request: from the page on the web, through Rust on the desktop (the app's
     content policy lets the page reach nothing but itself) */
  async direct(method, url, key, payload, timeoutMs) {
    const headers = Object.assign(method === 'POST' ? { 'Content-Type': 'application/json' } : { Accept: 'application/json' }, window.NoetAiEndpoint.headersFor(url, key));
    const body = payload ? JSON.stringify(payload) : undefined;
    if (isDesktop()) {
      delete headers.Authorization; delete headers['x-api-key'];   // Rust attaches the saved key
      try { return await this.invoke('ai_http', { method, url, headers, body: body || null, timeoutMs }); }
      catch (e) { throw new Error(String(e)); }
    }
    try {
      const res = await fetch(url, { method, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(timeoutMs), headers, body });
      return { status: res.status, body: await res.text() };
    } catch (e) {
      if (e && e.name === 'TimeoutError') throw new Error(new URL(url).host + ' did not answer within ' + Math.round(timeoutMs / 1000) + ' s');
      if (e instanceof TypeError) throw new Error("Couldn't reach " + new URL(url).host + ' ' + fromHere() + '. Either it is offline or it does not allow browser calls (CORS); for the latter, switch Route to the island proxy.');
      throw e;
    }
  },
  async call(messages) {
    if (this.engine() !== 'api') {
      let out;
      try { out = await this.invoke('ai_run', { tool: this.engine(), prompt: messages.map((m) => m.content).join('\n\n') }); }
      catch (e) { throw new Error(String(e)); }
      return String(out).trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/i, '$1');
    }
    await this.ready();
    const E = window.NoetAiEndpoint, ep = this.endpoint(), key = this.key();
    const n = E.normalizeUrl(ep.url, ep.route);
    if (!n.ok) throw new Error('endpoint refused: ' + n.why);
    if (!ep.model) throw new Error('No model set — Settings ▸ AI cleanup');
    if (ep.route === 'proxy' && !key) throw new Error('No API key set — Settings ▸ AI cleanup');
    const send = async (payload) => {
    let r;
      if (ep.route === 'direct') {
        r = await this.direct('POST', n.url, key, payload, E.timeoutFor(n.url));
      } else {
        try { r = await this.relay('chat-url', key, payload, n.url); }
        catch (e) {
          if (/AI proxy HTTP 400: bad envelope contents/.test(e.message)) throw new Error('The AI relay is older than this app — update the relay.');
          throw e;
        }
      }
    return r;
    };
    let r = await send(E.chatBody(n.url, ep.model, messages));
    let parsed = E.parseChat(r.status, r.body);
    // a provider that refuses the thinking-off field itself: ask again once without it
    if (!parsed.ok && r.status >= 400 && r.status < 500 && E.thinkingRefused(parsed.why)) {
      r = await send(E.chatBody(n.url, ep.model, messages, { plain: true }));
      parsed = E.parseChat(r.status, r.body);
    }
    if (!parsed.ok) throw new Error(parsed.why);
    return parsed.content;
  },
  /* The provider's model list: GET <prefix>/models beside the saved chat URL, on the saved
     route with the saved key (Settings ▸ AI cleanup ▸ Browse models). → [{id, name}] */
  async listModels() {
    await this.ready();
    const E = window.NoetAiEndpoint, ep = this.endpoint(), key = this.key();
    const n = E.normalizeUrl(ep.url, ep.route);
    if (!n.ok) throw new Error('endpoint refused: ' + n.why);
    const listUrl = E.modelsUrl(n.url);
    if (!listUrl) throw new Error('endpoint refused: not a chat completions url');
    if (ep.route === 'proxy' && !key) throw new Error('No API key set — Settings ▸ AI cleanup');
    let r;
    if (ep.route === 'direct') {
      r = await this.direct('GET', listUrl, key, null, 20000);
    } else {
      try { r = await this.relay('models-url', key, {}, n.url); }
      catch (e) {
        if (/AI proxy HTTP 400: bad envelope contents/.test(e.message)) throw new Error('The AI relay is older than this app — update the relay.');
        throw e;
      }
    }
    const parsed = E.parseModels(r.status, r.body);
    if (!parsed.ok) throw new Error(parsed.why);
    return parsed.models;
  },
  async testKey() {
    const out = await this.call([{ role: 'user', content: 'Reply with exactly: OK' }]);
    return out.trim().slice(0, 40);
  },
  async search(q) {
    const r = await this.relay('search', this.braveKey(), { q: q.slice(0, 200), count: 5, extra_snippets: 'true' });
    const j = r.j;
    if (!r.ok) throw new Error('search HTTP ' + r.status + ((j && j.error && j.error.message) || ''));
    return ((j.web || {}).results || []).map((x) => {
      const snips = [x.description].concat(x.extra_snippets || []).map((t) => String(t || '').replace(/<[^>]+>/g, '').trim()).filter(Boolean);
      return {
        title: String(x.title || '').replace(/<[^>]+>/g, '').slice(0, 120),
        url: x.url || '',
        desc: snips.join(' · ').slice(0, 700)
      };
    }).filter((x) => x.url);
  },
  async testBraveKey() {
    const rs = await this.search('example');
    return rs.length + ' results';
  },
  parseIcon(md) {
    const m = /^ICON:\s*(\S.*)$/m.exec(md);
    if (!m) return { icon: '', rest: md };
    return { icon: m[1].trim().slice(0, 32), rest: md.replace(m[0], '').replace(/^\s+/, '') };
  },
  parseQueries(md) {
    const m = /^##\s*Queries for enrichment\s*$/m.exec(md);
    if (!m) return { queries: [], rest: md };
    const tail = md.slice(m.index + m[0].length);
    const end = tail.search(/^##\s/m);
    const block = end === -1 ? tail : tail.slice(0, end);
    const rest = end === -1 ? md.slice(0, m.index) : md.slice(0, m.index) + tail.slice(end);
    const queries = [];
    let mm; const re = /^query:\s*(.+)$/gm;
    while ((mm = re.exec(block)) && queries.length < 4) queries.push(mm[1].trim());
    return { queries, rest: rest.trim() };
  },
  parsePhotos(md) {
    const m = /^##\s*Photos\s*$/m.exec(md);
    if (!m) return { photos: [], rest: md };
    const tail = md.slice(m.index + m[0].length);
    const end = tail.search(/^##\s/m);
    const block = end === -1 ? tail : tail.slice(0, end);
    const rest = end === -1 ? md.slice(0, m.index) : md.slice(0, m.index) + tail.slice(end);
    const photos = [];
    let mm; const re = /^photo:\s*(https?:\/\/\S+)\s*\|\s*(.+)$/gm;
    while ((mm = re.exec(block)) && photos.length < 3) photos.push({ url: mm[1], caption: mm[2].trim().slice(0, 60) });
    return { photos, rest: rest.trim() };
  },
  /* ONE banner block at the very top, enforced in code so model variance
     cannot split it (the owner's live run 2, 2026-09-12: img / # Title / img —
     "it doubled the top section"). Hoists full-line attachment image refs
     from the zone before the first heading AND the image-only run directly
     after it into one block above that heading, deduping by attachment id.
     Section images deeper in the note are untouched. */
  consolidateBanner(md) {
    const IMG = /^!?\[([^\]]*)\]\(attachment:\/\/([A-Za-z0-9_-]{6,64})\)\s*$/;
    const lines = md.split('\n');
    const isBlank = (l) => !l.trim();
    const isImg = (l) => IMG.test(l);
    // first real heading, ignoring fenced blocks
    let fence = false, H = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim().startsWith('```')) { fence = !fence; continue; }
      if (!fence && /^#{1,6}\s/.test(lines[i])) { H = i; break; }
    }
    if (H === -1) return md;
    let end = H + 1;
    while (end < lines.length && (isBlank(lines[end]) || isImg(lines[end]))) end++;
    const picks = [];
    const seen = new Set();
    let took = 0;
    const extract = (arr) => arr.filter((l) => {
      if (!isImg(l)) return true;
      const m = IMG.exec(l);
      took++;
      if (seen.has(m[2])) return false;                      // same photo twice — keep the first
      seen.add(m[2]);
      picks.push('![' + m[1] + '](attachment://' + m[2] + ')');
      return false;
    });
    const before = extract(lines.slice(0, H));
    const after = extract(lines.slice(H + 1, end));
    if (!took) return md;
    const strip = (arr) => { while (arr.length && isBlank(arr[0])) arr.shift(); while (arr.length && isBlank(arr[arr.length - 1])) arr.pop(); return arr; };
    const pre = picks.concat(strip(before).length ? [''].concat(strip(before)) : []);
    const body = [lines[H]].concat(strip(after).length ? [''].concat(strip(after)) : []).concat(lines.slice(end));
    const out = pre.concat([''], body);
    return out.filter((l, i) => !(isBlank(l) && (i === 0 || isBlank(out[i - 1])))).join('\n');
  },
  async cleanNoteText(text, attLine) {
    // never cut: what the model does not see would vanish from the note
    const max = window.NoetAiEndpoint.MAX_NOTE_CHARS;
    if (text.length > max) throw new Error('This note is too long to clean (' + text.length + ' characters, the limit is ' + max + '). Nothing was changed.');
    return this.call([{ role: 'user', content: AIPROMPT + attLine + text }]);
  },
  /* pull one nominated page's og:image through the sync service (the browser
     cannot fetch it cross-origin); returns {meta, file, caption} or null */
  async fetchPhoto(n, p) {
    try {
      const r = await tfetch(Cloud.svc() + '/fetchimg?page=' + encodeURIComponent(p.url), {
        headers: { Authorization: 'Bearer ' + Cloud.token() }
      });
      if (!r.ok) return null;
      const type = (r.headers.get('content-type') || '').split(';')[0].trim();
      if (!/^image\//i.test(type) || !/^image\/(png|jpeg|gif|webp|svg\+xml)$/i.test(type)) return null;
      const buf = await r.arrayBuffer();
      if (!buf.byteLength) return null;
      let name = '';
      try { name = decodeURIComponent((new URL(finalUrlHeader(r) || p.url).pathname.split('/').pop() || '')); } catch (e) {}
      name = Attach.safeName(name).replace(/^(thumbnail|og|share|cover|default)[._-]?\d*\.(png|jpe?g|gif|webp)$/i, 'product-photo') || 'product-photo';
      if (!/\.(png|jpe?g|gif|webp|svg)$/i.test(name))
        name += type === 'image/png' ? '.png' : type === 'image/webp' ? '.webp' : type === 'image/gif' ? '.gif' : type === 'image/svg+xml' ? '.svg' : '.jpg';
      const id = (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2));
      return {
        meta: { id: id, name: name, type: type, size: buf.byteLength, added: Date.now(), local: false, inline: true },
        file: new File([buf], name, { type: type }),
        caption: p.caption
      };
    } catch (e) { return null; }
  },
  /* clean + auto-apply, driven from the app's toolbar button */
  busy: null,
  async cleanupCurrent() {
    const app = window.__noetApp;
    let n = Attach.activeNote();
    if (!n) { UI.toast('Open a note first.', true); return; }
    if (this.busy) return;
    this.busy = true;
    /* the running notice stays up until the run ends: later stages rewrite its text, and it is
       removed in finally, just after the outcome toast (applied / failed) is shown */
    const running = UI.toast('Cleaning "' + (n.title || 'Untitled') + '"…', false, 0);
    const stage = (m) => { running.textContent = m; };
    let heard = { said: '', setup: false, recordings: false };
    try {
      /* transcripts first, each saved as it is made: a failed cleanup keeps them */
      heard = await transcribeForCleanup(n.id, stage);
      stage('Cleaning "' + (n.title || 'Untitled') + '"…');
      if (app.flushEditor) app.flushEditor();
      n = app.state.notes.find((x) => x.id === n.id) || n;
      if (heard.recordings && !this.html2text(n.html || '').trim()) {
        saidAbout(heard, heard.said || 'This note already has its transcript.');
        return;
      }
      await this.ready();
      const api = this.engine() === 'api';
      if (api && this.route() === 'proxy' && (!this.key() || !this.proxyKey())) {
        if (heard.said) saidAbout(heard, heard.said);
        if (this.key()) UI.toast('No AI proxy key set — add it in Settings ▸ AI cleanup', true, 6000);
        UI.panel('ai');
        return;
      }
      const before = (app.state.notes.find((x) => x.id === n.id) || n).html || '';
      const sent = this.html2text(before);
      const atts = (n.attachments || []).filter((a) => !(window.NoetTranscribe && window.NoetTranscribe.isTranscript(a))).map((a) => a.id + ' = ' + a.name + ' (' + a.type + (Attach.inBody(n, a) ? ', shown inline' : '') + ')').join(', ');
      const attLine = 'ATTACHED FILES ON THIS NOTE (emit inline image refs as ![alt](attachment://ID) using these ids): ' + (atts || 'none') + '\n\n';
      const md1 = await this.cleanNoteText(sent, attLine);
      if (!md1 || md1.trim().length < 40) throw new Error('model returned nothing usable');
      let pc = this.parseQueries(this.parseIcon(md1).rest);
      let icon = this.parseIcon(md1).icon, finalMd = pc.rest;
      if (this.braveKey() && !this.proxyKey()) UI.toast('Web enrichment needs the AI proxy key', true, 6000);
      if (this.braveKey() && this.proxyKey() && pc.queries.length) {
        stage('Searching the web (' + pc.queries.length + ' lookups)…');
        const seen = new Set();
        const results = (await Promise.all(pc.queries.map((q) => this.search(q).catch(() => []))))
          .flat().filter((r) => r.url && !seen.has(r.url) && seen.add(r.url)).slice(0, 12);
        if (results.length) {
          stage('Writing the final enriched note…');
          const ctx = results.map((r, i) => 'SOURCE ' + (i + 1) + ': ' + r.title + ' | ' + r.url + ' | ' + r.desc).join('\n');
          let md2 = await this.call([{ role: 'user', content: ENRICHPROMPT + '\n\nFIRST PASS:\n' + finalMd + '\n\nSEARCH RESULTS:\n' + ctx }]);
          md2 = this.parseQueries(md2).rest;
          const i2 = this.parseIcon(md2);
          icon = i2.icon || icon;
          finalMd = i2.rest.length > 40 ? i2.rest : finalMd;
        }
      }
      /* product-photo banner (2026-09-12): the model nominates pages,
         the sync service pulls each page's og:image, and the photos become
         cloud-only attachments rendered inline at the top — an agent's
         layout without hotlinked bytes that rot. The run applies itself
         (2026-09-13): fetched blobs upload right before the note references
         them, and a failed run leaves the note untouched. */
      const pp = this.parsePhotos(finalMd);
      finalMd = pp.rest;
      let fetched = [];
      if (pp.photos.length && Cloud.on()) {
        stage('Fetching ' + pp.photos.length + ' product photo' + (pp.photos.length > 1 ? 's' : '') + '…');
        fetched = (await Promise.all(pp.photos.map((p) => this.fetchPhoto(n, p)))).filter(Boolean).slice(0, 3);
        // never two attachments with the same name on one note (the Flipper
        // lesson) — sequential and deterministic after the parallel fetches
        const taken = new Set((n.attachments || []).map((a) => a.name));
        for (const f of fetched) {
          if (!taken.has(f.meta.name)) { taken.add(f.meta.name); continue; }
          const dot = f.meta.name.lastIndexOf('.');
          const stem = dot > 0 ? f.meta.name.slice(0, dot) : f.meta.name;
          const ext = dot > 0 ? f.meta.name.slice(dot) : '';
          let k = 2;
          while (taken.has(stem + '-' + k + ext)) k++;
          f.meta.name = stem + '-' + k + ext;
          taken.add(f.meta.name);
        }
      }
      if (fetched.length) {
        const lines = fetched.map((f) => '![' + f.caption.replace(/[\[\]\n]/g, '') + '](attachment://' + f.meta.id + ')');
        finalMd = lines.join('\n') + '\n\n' + finalMd;
      }
      // one banner block at the very top, whatever the model did — fetched
      // photos and the model's own picks merge, dedupe, and land above the
      // first heading together (never split around the title)
      finalMd = this.consolidateBanner(finalMd);
      const E = window.NoetAiEndpoint;
      const known = (n.attachments || []).map((a) => a.id).concat(fetched.map((f) => f.meta.id));
      const check = E.checkCleanup(sent, finalMd, known);
      if (check.unknown.length) throw new Error('the reply refers to files this note does not have (' + check.unknown.slice(0, 3).join(', ') + '). Nothing was changed.');
      const images = new Set(Array.from(sent.matchAll(/!\[[^\]]*\]\((https?:[^)\s]+)\)/g), (m) => m[1]));
      const newHtml = this.md2html(finalMd, { images });
      const replace = () => this.apply(n, newHtml, icon, fetched, before, heard);
      if (!check.missing.length) await replace();
      else {
        /* something is gone: the note stays as it is unless the owner says otherwise */
        const shown = check.missing.slice(0, 6).join(', ') + (check.missing.length > 6 ? ' and ' + (check.missing.length - 6) + ' more' : '');
        /* a button, not the notice itself: tapping a notice dismisses it */
        const warn = UI.toast('Not replaced: the cleaned version of "' + (n.title || 'Untitled') + '" is missing ' + shown + '. ', true, 60000);
        const anyway = document.createElement('button');
        anyway.type = 'button';
        anyway.textContent = 'Replace anyway (the original is archived)';
        anyway.style.cssText = 'display:block;margin-top:8px;padding:6px 10px;border:1px solid currentColor;border-radius:8px;background:none;color:inherit;font:inherit;cursor:pointer;';
        anyway.onclick = () => { warn.remove(); replace(); };
        warn.appendChild(anyway);
        if (heard.said) saidAbout(heard, heard.said);
      }
    } catch (e) {
      saidAbout(heard, 'AI cleanup failed: ' + e.message + (heard.said ? (/[.!?]$/.test(e.message) ? ' ' : '. ') + heard.said : ''), true);
    } finally { running.remove(); this.busy = null; }
  },
  async apply(n, newHtml, icon, fetched, before, heard) {
    const app = window.__noetApp;
    /* a slow model leaves time to keep typing: never replace a note that changed meanwhile */
    const current = () => {
      if (app.flushEditor) app.flushEditor();
      const now = app.state.notes.find((x) => x.id === n.id);
      return now && (before === undefined || (now.html || '') === before) ? now : null;
    };
    const stale = () => UI.toast('The note changed while it was being cleaned, so nothing was replaced. Run cleanup again.', true, 10000);
    if (!current()) { stale(); return; }
    // upload fetched banner blobs BEFORE the note references them (the MCP
    // lesson: a note must never point at bytes the service lacks). They are
    // cloud-only, exactly like MCP-attached images — no local folder needed.
    if (fetched && fetched.length && Cloud.on()) {
      for (const f of fetched) {
        try {
          const r = await tfetch(Cloud.svc() + '/att?id=' + encodeURIComponent(f.meta.id) + '&name=' + encodeURIComponent(f.meta.name), {
            method: 'PUT', headers: { Authorization: 'Bearer ' + Cloud.token() }, body: f.file
          }, true);
          if (r.ok) Cloud.markAttUploaded(f.meta.id);
        } catch (e) { /* att upload failed — keep going; the note still holds
                        the meta and a later pushDirty retry covers local atts;
                        a missing cloud blob re-hydrates as empty on other
                        devices, which beats dropping the photo silently */ }
      }
    }
    n = current();   // again: the uploads above take time
    if (!n) { stale(); return; }
    const orig = JSON.parse(JSON.stringify(n));
    let oid = ('orig-' + n.id).slice(0, 120), k = 2;
    const ids = new Set(app.state.notes.map((x) => x.id));
    while (ids.has(oid)) oid = ('orig-' + n.id + '-' + (k++)).slice(0, 128);
    orig.id = oid;
    orig.title = (n.title || 'Untitled').slice(0, 180) + ' — original';
    orig.archived = true;
    const cleaned = Object.assign({}, n, { html: Attach.carrySizes(n.html, newHtml), icon: icon || n.icon || null, updated: Math.max(Date.now(), (n.updated || 0) + 1) });
    if (fetched && fetched.length)
      cleaned.attachments = (cleaned.attachments || []).concat(fetched.map((f) => f.meta));
    const notes = app.state.notes
      .filter((x) => x.id !== orig.id)
      .map((x) => x.id === n.id ? cleaned : x)
      .concat([orig]);
    app.setState({ notes }, () => { app.persist(); if (app.loadEditor) app.loadEditor(true); else Attach.hydrateInline(); });
    const done = 'Cleaned — original archived ("' + orig.title + '").';
    if (heard && heard.said) saidAbout(heard, done + ' ' + heard.said);
    else UI.toast(done);
  }
};

/* =============== app bridge + storage hook =============== */

/* The app's in-memory state is authoritative until its first persist — on a fresh
   install localStorage is still empty. Always read notes through the live app. */
function liveNotes() {
  const app = window.__noetApp;
  if (app && app.state && app.state.notes && app.state.notes.length) return app.state.notes;
  const s = readState();
  return s ? s.notes : null;
}
function liveActiveId() {
  const app = window.__noetApp;
  if (app && app.state) return app.state.activeId;
  const s = readState();
  return s ? s.activeId : null;
}

function ensureClipboardNote() {
  const app = window.__noetApp;
  const notes = liveNotes();
  if (!app || !notes) return;
  if (!notes.find((n) => n.id === CLIP_ID)) {
    app.setState({ notes: [{ id: CLIP_ID, title: '⇄ Clipboard', html: '', folder: null, updated: 0, attachments: [] }].concat(notes) }, () => app.persist && app.persist());
  }
}

function onPersist() {
  Backups.schedule();
  Attach.markHeldSoon();
  if (window.__noetDevsync) window.__noetDevsync.onPersist();
  UI.render();   // status() follows every save (the ledger, the Clipboard card and the gutter read it)
  // push only after REAL local editing of the clipboard note — cloud-merge persists
  // (and sync applies) also fire onPersist, and re-pushing those could clobber a
  // fresher relay item with stale local content (relay is blind last-PUT-wins)
  if (liveActiveId() === CLIP_ID && (Date.now() - Sync.lastEdit) < 10000) Sync.schedulePush();
  Cloud.onLocalChange();
  PopOut.changed();   // an open pop-out window follows the save
}

/* iOS shell: pasted FILES arrive from native, never as a DOM paste event (WebKit drops
   PDFs/HEIC photos: empty clipboardData, and no Paste item in the edit menu). The
   WKContentView patch in NoetBridgeViewController takes those pastes over, writes each
   item to a temp file and emits NoetNative 'paste' {items:[{name,type,path,size}]}.
   Same routing as a web paste: images inline at the caret, other files as chips. */
function hookNativePaste() {
  const C = window.Capacitor;
  const P = window.__noetPlatform;
  if (!C || !P || !P.native) return;
  const N = (C.Plugins && C.Plugins.NoetNative) || (C.registerPlugin ? C.registerPlugin('NoetNative') : null);
  if (!N || !N.addListener) return;
  N.addListener('paste', async (ev) => {
    const items = (ev && ev.items) || [];
    const ed = document.getElementById('ed');
    // only the note body takes files; a paste into the title/search field has nowhere to go
    if (!items.length || !ed || !ed.contains(document.activeElement)) {
      if (items.length) UI.toast('Put the cursor in the note to paste ' + (items.length === 1 ? 'this file' : 'these files') + '.', true);
      return;
    }
    const files = [];
    for (const it of items) {
      try {
        const b = await (await fetch(C.convertFileSrc(it.path))).blob();
        files.push(new File([b], it.name, { type: it.type || b.type || 'application/octet-stream' }));
      } catch (e) { UI.toast('Could not paste ' + it.name + ': ' + (e.message || e), true); }
    }
    if (files.length) Attach.addOrInline(files);
  });
}

function hookEditorTransfers() {
  hookNativePaste();
  // where the user last put the caret in the note (Insert image, and an image moved inline from
  // the viewer or the attachments panel, go there). Only a click, a tap or a key in the note
  // counts: opening a note puts a caret at its start, and that is nobody's choice of place.
  const caretAfter = (e) => { const ed = document.getElementById('ed'); if (ed && e.target && ed.contains(e.target)) setTimeout(() => Attach.noteCaret(), 0); };
  document.addEventListener('pointerup', caretAfter, true);
  document.addEventListener('keyup', caretAfter, true);
  document.addEventListener('paste', (e) => {
    const ed = document.getElementById('ed');
    if (!ed || !ed.contains(e.target)) return;
    const files = [];
    for (const it of (e.clipboardData || {}).items || []) {
      if (it.kind === 'file') { const f = it.getAsFile(); if (f) files.push(f); }
    }
    if (files.length) {
      e.preventDefault();
      Attach.addOrInline(files);
    }
  });
  // window-wide: a dropped file must NEVER navigate the tab away (the browser
  // default). Files land on the active note; images go inline when the drop
  // targets the note body.
  document.addEventListener('dragover', (e) => { if (e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const ed = document.getElementById('ed');
    const overEditor = !!(ed && ed.contains(e.target));
    if (overEditor) Attach.addOrInline(Array.from(e.dataTransfer.files));
    else Attach.addFiles(Array.from(e.dataTransfer.files));
  });
  // the caret left the editor: a remote edit deferred while typing can apply now
  document.addEventListener('focusout', (e) => {
    const t = e.target;
    if (t && (t.id === 'ed' || t.id === 'title') && Cloud.on() && Cloud.engine) setTimeout(() => Cloud.engine && Cloud.engine.kick('blur'), 50);
  }, true);
  // mark clipboard-note typing for the conflict guard
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t && t.id === 'ed') {
      const app = window.__noetApp;
      if (app && app.state && app.state.activeId === CLIP_ID) Sync.touchEditing();
      Attach.scheduleHydrate();
    }
  }, true);
}

/* =============== new version available (2026-10-06) ===============
   Notes.dc.html raises `noet:update-ready` (and sets __noetUpdateReady) when a NEW service
   worker build takes over this open page. Offer a reload; never reload by itself. Reload
   settles the editor and waits for the durable write first, so typing is never lost. The
   iOS shell ships its code in the bundle (no service worker): nothing to offer there. */
const UpdatePrompt = {
  el: null,
  init() {
    if (nativeStore()) return;
    window.addEventListener('noet:update-ready', () => this.show());
    if (window.__noetUpdateReady) this.show();
  },
  show() {
    if (this.el && this.el.isConnected) return;
    const el = document.createElement('div');
    el.id = '__x-update'; el.setAttribute('role', 'status');
    el.innerHTML = '<span class="msg">Update available</span>' +
      '<button type="button" class="go">Update</button><button type="button" class="no" aria-label="Not now">' + XI.x + '</button>';
    el.querySelector('.go').onclick = (e) => { e.currentTarget.disabled = true; this.reload(); };
    el.querySelector('.no').onclick = () => el.remove();
    document.body.appendChild(el);
    this.el = el;
  },
  async reload() {
    try {
      const app = window.__noetApp;
      if (app) {
        app.flushEditor();                                   // pending typing -> state (commit)
        await new Promise((r) => app.setState({}, r));       // commit's setState + persist have run
        app.persist();
      }
      const P = window.__noetPlatform, ps = P && P.store;
      if (ps && ps.durable && !ps.readOnly && ps.saveDurable && ps.readState()) await ps.saveDurable(ps.readState());
    } catch (e) {
      if (this.el) this.el.querySelector('.go').disabled = false;
      UI.toast('Not reloading: your last edit could not be saved (' + (e && e.message || e) + ')', true, 8000);
      return;
    }
    location.reload();
  }
};

function boot() {
  Sync.loadCfg();
  // if sync was on but the session died, say so — images won't load silently otherwise
  setTimeout(() => {
    try {
      if (!workProfile() && localStorage.getItem('noet.cloud.on') === '1' && !(Cloud && Cloud.session)) {
        const t = UI.toast('Signed out — cloud images will not load. Click to sign in.', true, 12000);
        t.addEventListener('click', () => UI.panel('sync'));
      }
    } catch (e) {}
  }, 4000);
  hookEditorTransfers();
  UI.mount();
  if (!nativeStore()) PopOut.start();   // a pop-out window left open across a reload asks again
  UpdatePrompt.init();
  Attach.markHeldSoon();   // a library opened with unmarked files heals without an edit
  // iOS: load the mirror's on-disk index first — inline images render offline from it
  if (mirror()) mirror().start().catch((e) => console.error('noet mirror start failed', e));
  FS.load().then(() => {
    storeReady().then(() => setTimeout(() => BackupOffer.maybe(), 1500));
    Status.notify();
    if (FS.status === 'ok') { Backups.run(); Attach.hydrateInline(); storeReady().then(() => setTimeout(() => Attach.importFolder(), 10000)); }
    else UI.render();
  });
  Sync.restart();
  Cloud.init();
  StoreBoot.run().catch((e) => { console.error('noet: store boot failed', e); StoreHealth.fail(e); });
  const waitForApp = setInterval(() => {
    if (window.__noetApp && window.__noetApp.state && window.__noetApp.state.notes.length) {
      clearInterval(waitForApp);
      ensureClipboardNote();
      UI.render();
    }
  }, 400);
  setTimeout(() => clearInterval(waitForApp), 20000);
}

/* =============== status bridge (Option D plan §4.6) ===============
   ONE truthful snapshot of save / sync / storage state. Every status string the app shows
   (ledger, gutter, Clipboard card, settings map) is built from this in renderVals(), so the
   local-only copy, the cloud copy and iOS each say what is actually true for them.
   snapshot() is cheap and free of side effects: no store write, no network, no DOM write.
   notify() asks the app to re-render only when the snapshot CHANGED, so calling it from
   every render path cannot start a loop. */
const Status = {
  last: null, timer: null,
  snapshot() {
    const P = window.__noetPlatform || null;
    const web = (P && P.web) || null;
    const durable = !!(P && P.store && P.store.durable);
    let bytes = 0;   // same number as the app's storage line (Notes.dc.html renderVals)
    if (web && durable) { const e = web.lastEstimate; bytes = (e && e.usage) || 0; }
    else { try { bytes = (localStorage.getItem(KEY) || '').length + (localStorage.getItem(KEY + 'z') || '').length; } catch (e) { bytes = 0; } }
    let line = '';
    try { line = window.NoetSyncEngine ? Cloud.statusLine() : ''; } catch (e) { line = ''; }
    // the live app only — never a store read here (liveNotes() falls back to one)
    const app = window.__noetApp;
    const notes = app && app.state && Array.isArray(app.state.notes) ? app.state.notes : null;
    const clipNote = notes ? notes.find((n) => n.id === CLIP_ID) : null;
    return {
      copy: Cloud.on() ? 'cloud' : 'local',
      store: {
        ok: !StoreHealth.err,
        err: StoreHealth.err || '',
        readOnly: !!(web && web.readOnly),
        bytes: Number(bytes) || 0,
        mode: P && P.native ? 'sqlite' : (web ? String(web.mode) : 'localStorage')   // sqlite | pending | idb | legacy | localStorage
      },
      cloud: { signedIn: !!Cloud.session, account: Cloud.account() || '', line: String(line == null ? '' : line) },
      clip: {
        on: Sync.on(),
        state: Sync.state,                 // off | connecting | ok | err
        pending: !!Sync.pending,           // an edit is waiting for its push
        msg: (Sync.state === 'err' ? Sync.errMsg : Sync.msg) || '',
        updated: (clipNote && Number(clipNote.updated)) || 0
      },
      devsync: window.__noetDevsync && window.__noetDevsync.summary ? window.__noetDevsync.summary() : { on: false },
      folder: { status: FS.status, mode: FS.mode, native: !!(P && P.native) }
    };
  },
  /* what notify() compares. clip.updated is left out on purpose: it is a copy of app state,
     the app already re-renders when it changes, and counting it would add a second render
     to every save of the Clipboard note. */
  sig() { const s = this.snapshot(); s.clip.updated = 0; return JSON.stringify(s); },
  mark() { try { this.last = this.sig(); } catch (e) {} },
  notify() {
    let sig;
    try { sig = this.sig(); } catch (e) { return; }
    if (sig === this.last) return;
    this.last = sig;
    if (this.timer) return;
    // deferred and coalesced: notify() can be reached from inside an app render/commit
    this.timer = setTimeout(() => {
      this.timer = null;
      const app = window.__noetApp;
      if (!app || typeof app.setState !== 'function') return;   // not mounted yet: its first render reads status() itself
      try { app.setState({}); } catch (e) {}
    }, 0);
  }
};

/* search inside files: what noet-attsearch.js needs of the app. It only reads. */
function startFileSearch() {
  const S = window.NoetAttSearch;
  if (!S) return;
  const phone = isPhone;
  S.start({
    ready: () => { const app = window.__noetApp; return !!(app && app.booted && app.state); },
    notes: () => window.__noetApp.state.notes,
    activeId: () => window.__noetApp.state.activeId,
    phone,
    // iPhone: only what the mirror has downloaded (the indexer never starts a download there).
    // No note id is passed on, so the Clipboard's relay copies are never fetched for this.
    bytes: (meta) => { const M = mirror(); return M && !M.urlFor(meta) ? null : bytesFor(meta, {}); },
    changed: () => {
      const app = window.__noetApp;
      if (app && app.state && app.state.query) app.setState({});
      document.querySelectorAll('#__x-panel .att .srch').forEach((el) => { el.textContent = S.status({ id: el.dataset.id, name: el.dataset.name, type: el.dataset.type, size: Number(el.dataset.size) }); });
    },
    say: (text) => {
      try { if (localStorage.getItem('noet.attsearch.said') === text) return; localStorage.setItem('noet.attsearch.said', text); } catch (e) {}
      UI.toast(text, false, 8000);
    }
  });
}

/* ---- transcripts: what noet-transcribe.js needs of the app ---- */
const isPhone = () => !!mirror() || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
const speechPlugin = () => { const C = window.Capacitor; return (C && C.Plugins && C.Plugins.NoetSpeech) || null; };
const tauri = (cmd, args, options) => window.__TAURI_INTERNALS__.invoke(cmd, args, options);
let deviceSpeech = null;
function startTranscripts() {
  const T = window.NoetTranscribe;
  if (!T) return;
  T.start({
    notes: () => liveNotes() || [],
    desktop: isDesktop,
    phone: isPhone,
    workCopy: () => !AI.directAllowed(),
    cleanup: () => ({ engine: AI.engine(), url: AI.url(), key: AI.key() }),
    confirm: (text) => window.confirm(text),
    bytes: (att, note) => bytesFor(att, note),
    save: (noteId, file, id) => Attach.saveToNote(noteId, file, id),
    /* Apple's engine, on the Mac app and the iPhone */
    async deviceAvailable() {
      if (deviceSpeech === null) {
        try {
          if (isDesktop()) deviceSpeech = !!(await tauri('speech_status'));
          else deviceSpeech = !!(mirror() && speechPlugin() && (await speechPlugin().status()).available);
        } catch (e) { console.warn('noet: on-device speech unavailable', e); return false; }
      }
      return deviceSpeech;
    },
    async deviceTranscribe(att, note) {
      const M = mirror();
      if (M) { const path = M.pathFor(att); return path ? speechPlugin().transcribe({ path }) : null; }
      const file = await bytesFor(att, note);
      if (!file) return null;
      const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(att.name) || [])[1] || (/quicktime/.test(att.type) ? 'mov' : /^video/.test(att.type) ? 'mp4' : 'm4a');
      return tauri('speech_run', new Uint8Array(await file.arrayBuffer()), { headers: { ext } });
    },
    async post(url, model, part, key) {
      if (isDesktop()) {
        const headers = { url, model, name: part.name, type: part.blob.type || 'application/octet-stream' };
        for (const k of Object.keys(headers)) headers[k] = encodeURIComponent(headers[k]);
        return tauri('ai_transcribe', new Uint8Array(await part.blob.arrayBuffer()), { headers });
      }
      const form = new FormData();
      form.append('model', model);
      form.append('file', part.blob, part.name);
      const res = await fetch(url, { method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(window.NoetAiEndpoint.isLocal(url) ? 1800000 : 600000), headers: key ? { Authorization: 'Bearer ' + key } : {}, body: form });
      return { status: res.status, body: await res.text() };
    },
    /* seconds, or 0 when the engine cannot say without decoding */
    duration: (file, att) => new Promise((resolve) => {
      const el = document.createElement(/^video/.test(att.type) || /\.(mp4|m4v|mov|webm)$/i.test(att.name) ? 'video' : 'audio');
      const url = URL.createObjectURL(new Blob([file], { type: /^(audio|video)\//.test(att.type) ? att.type : 'audio/mp4' }));
      const done = (v) => { clearTimeout(timer); el.removeAttribute('src'); URL.revokeObjectURL(url); resolve(v); };
      const timer = setTimeout(() => done(0), 10000);
      el.preload = 'metadata';
      el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : 0);
      el.onerror = () => done(0);
      el.src = url;
    }),
    /* mono samples at `rate` */
    async decode(buffer, rate) {
      const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(buffer.slice(0));
      const mono = audio.getChannelData(0).slice();
      for (let c = 1; c < audio.numberOfChannels; c++) { const d = audio.getChannelData(c); for (let i = 0; i < mono.length; i++) mono[i] += d[i]; }
      if (audio.numberOfChannels > 1) for (let i = 0; i < mono.length; i++) mono[i] /= audio.numberOfChannels;
      return mono;
    }
  });
}

/* a notice about transcripts, with "Set up" when nothing can transcribe */
function saidAbout(heard, text, isErr) {
  const t = UI.toast(text, !!isErr, heard.said ? 12000 : 8000);
  if (!heard.setup) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = 'Set up';
  b.style.cssText = 'display:block;margin-top:8px;padding:6px 10px;border:1px solid currentColor;border-radius:8px;background:none;color:inherit;font:inherit;cursor:pointer;';
  b.onclick = () => { t.remove(); UI.panel('ai'); };
  t.appendChild(b);
}

async function transcribeForCleanup(noteId, stage) {
  const none = { said: '', setup: false, recordings: false };
  const T = window.NoetTranscribe;
  if (!T || !T.settings.auto() || noteId === CLIP_ID) return none;
  const note = (liveNotes() || []).find((x) => x.id === noteId);
  const recordings = ((note && note.attachments) || []).filter(T.isRecording);
  if (!recordings.length) return none;
  await AI.ready();
  /* this note's recordings, saved to this note (one that has a transcript is skipped) */
  const r = await T.run(recordings.map((att) => ({ note, att })), { stage });
  return { said: T.summary(r), setup: r.failed.some((f) => f.kind === 'setup'), recordings: true };
}

window.__noetExtras = {
  scrubPreview,
  FS, Backups, AttBackup, Sync, Attach, Viewer, UI, Cloud, AI, SyncStatus,
  exportAll, exportSink,
  /* Import was given an Export all zip: restoring it is the lossless way in */
  restoreFile: (file) => { UI._restoreFile = file; UI.panel('restore'); },
  readStateFull, storeStateCompressed, StoreHealth,
  storeOk: () => StoreHealth.ok(),
  storeFailed: (e) => StoreHealth.fail(e),
  readOnlyWrite: () => ReadOnly.write(),
  StoreInfo,
  status: () => Status.snapshot(),
  notifyStatus: () => Status.notify(),
  attachFiles: (files) => Attach.addFiles(files),
  pickFiles: () => Attach.pickFiles(),
  pickImages: () => Attach.pickImages(),
  /* an image of the open note: inline (true) in the text or an attachment (false) */
  placeAtt: (id, inline) => Attach.place(id, inline),
  /* an inline image of the open note: 'thumb' or 'large' (the full width of the text) */
  sizeAtt: (id, size) => Attach.setSize(id, size),
  /* the open note in its own window (desk web only) */
  popOut: (id) => PopOut.open(id),
  popOutAvailable: () => PopOut.available(),
  backupNow: () => Backups.run(true),
  openPanel: (k) => UI.panel(k),
  /* Settings › Work sign-in code: a signed-in copy that is NOT the work copy */
  gateCodeAvailable: () => !!Cloud.session && !workCopy(),
  onPersist,
  loadLib,   // test hook: the Office-preview library loader (work profiles must stay same-origin)
  openAtt: (id) => {
    const notes = liveNotes();
    if (!notes) return;
    for (const n of notes) {
      const m = (n.attachments || []).find((a) => a.id === id);
      if (m) { Attach.open(m); return; }
    }
  },
  useOpfsFolder: async () => {   // test hook: mirror the Brave fallback exactly
    const opfs = await navigator.storage.getDirectory();
    FS.root = await FS.opfsRoot(opfs);
    FS.status = 'ok'; FS.mode = 'fallback'; FS.saveHandle = async () => {};
    UI.render();
    return true;
  },
  boot
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
startFileSearch();
startTranscripts();

})();
