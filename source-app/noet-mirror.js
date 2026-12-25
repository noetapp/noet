/* noet-mirror — the iOS attachment mirror (noet iOS plan §10). INERT ON WEB.

   window.NoetMirror = { on, urlFor(meta), want(meta), open(meta), addLocal(meta, file),
                          uploadPending(), cycle(reason), gc(), text(), status }

   Every attachment referenced by a live note is mirrored into
   Library/Application Support/noet/atts/<id>__<safe(name)> by the native NoetTransfer
   plugin (background URLSession, segment resume, sha256 verify, disk reserve). This file
   decides WHAT to fetch and keeps att_local in step:

   want      = unique id__safe(name) over live notes' attachments (all folders, archived too)
   manifest  = GET /atts/manifest (server blobs + sha256|null)
   enqueue   = want ∩ manifest, prioritised: 0 inline images of the 50 most recently
               updated notes, 1 other images, 2 other files ≤ 50 MB, 3 files > 50 MB
               (-1: the user just asked to open it)
   missing   = want − manifest − phone-only originals -> att_local.state='missing' (shown in
               Settings, never enqueued, re-checked on every manifest diff — no retry loop)
   GC        = att_local rows no longer wanted get unref_since=now; after the grace
               (7 days; test builds may set kv.mirror_gc_grace_ms) the file and row go.
               This covers every way a reference disappears — a clean remote delete, a
               local delete, a removed chip — because it diffs the want-set itself.

   New phone attachments (camera / photos / files picker) are written into atts/ by the
   plugin in 3 MB base64 slices and recorded as att_local(origin='local', uploaded=0); the
   engine's upload step (Cloud.uploadPending -> uploadPending here) sends them as chunked
   PUTs that resume from GET /att/status. They leave the iCloud backup only once uploaded.

   Web never touches any of this: `on` is false and every method is a no-op. */
'use strict';
(() => {
const Cap = window.Capacitor;
const native = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
const T = native && Cap.Plugins ? Cap.Plugins.NoetTransfer : null;

const MB = 1048576;
const GRACE_MS = 7 * 24 * 3600 * 1000;
const CYCLE_MIN_MS = 60 * 1000;          // manifest diffs at most once a minute unless forced
const ATT_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
// the SERVICE's sanitiser (noet-notes-service.mjs safeName) — the blob path is built from it
const svcSafe = (name) => String(name).replace(/[\/\\?%*:|"<>\x00-\x1f]/g, '_').slice(-120);
const nameOf = (a) => (a.name === undefined || a.name === null || a.name === '' ? 'file' : String(a.name));
const isImage = (a) => /^image\//.test(a.type || '') || /\.(png|jpe?g|gif|webp|svg|bmp|heic)$/i.test(a.name || '');

const M = {
  on: !!T,
  dir: null,
  done: new Set(),          // files verified on disk (mirror) or written here (local)
  stat: null,               // last native status
  missing: 0, local: 0,
  lastCycle: 0, cycling: null, ticketExp: 0,
  waiters: new Map(),       // file -> [resolve]
  started: false,

  fileOf(a) { return a && ATT_ID_RE.test(a.id || '') ? a.id + '__' + svcSafe(nameOf(a)) : null; },
  pathOf(a) { return '/att?id=' + encodeURIComponent(a.id) + '&name=' + encodeURIComponent(nameOf(a)); },
  statusPathOf(a) { return '/att/status?id=' + encodeURIComponent(a.id) + '&name=' + encodeURIComponent(nameOf(a)); },
  abs(file) { return this.dir + '/' + file; },
  /* the path to hand QuickLook / the share sheet: a hard link named with the attachment's
     display name (they title the file by its name, and the blob is `<id>__<safe>`). The blob
     keeps its name — it is the mirror index key. Falls back to the given path. */
  async viewPath(a, p) {
    if (!T || !T.viewCopy) return p;
    try { return (await T.viewCopy({ path: p, name: nameOf(a), type: (a && a.type) || '' })).path || p; }
    catch (e) { return p; }
  },

  /* offline-safe URL for an attachment on disk, or null. No bytes cross the bridge:
     the WKWebView fetches it through Capacitor's file handler. */
  urlFor(a) {
    const f = this.fileOf(a);
    if (!this.on || !f || !this.dir || !this.done.has(f)) return null;
    const enc = this.abs(f).split('/').map(encodeURIComponent).join('/');
    return Cap.convertFileSrc(enc);
  },

  /* the attachment's file on this phone, or null while it is not here (native code reads it) */
  pathFor(a) {
    const f = this.fileOf(a);
    return this.on && f && this.dir && this.done.has(f) ? this.abs(f) : null;
  },

  store() { const P = window.__noetPlatform; return P && P.store && P.store.execSet ? P.store : null; },
  cloud() { return window.__noetExtras && window.__noetExtras.Cloud; },
  cfg() { return window.__NOET_SYNC_CONFIG || {}; },
  async kv(k) { const s = this.store(); if (!s) return null; const r = await s.query('SELECT v FROM kv WHERE k=?', [k]); return r[0] ? r[0].v : null; },

  /* ------------------------------------------------------------ start ---- */
  start() {
    if (!this.on) return Promise.resolve();
    if (!this.started) this.started = this.startNow().catch((e) => { this.started = null; throw e; });
    return this.started;
  },
  async startNow() {
    T.addListener('completed', (e) => this.onCompleted(e));
    T.addListener('failed', (e) => { if (e.final) this.rowUpdate(e.file, "state='failed',attempts=?,last_error=?", [e.attempts || 3, e.error || '']); });
    T.addListener('missing', (e) => this.rowUpdate(e.file, "state='missing',last_error='HTTP 404'", []));
    T.addListener('authExpired', () => { this.ticketExp = 0; this.configure().catch(() => {}); });
    T.addListener('progress', (e) => { this.stat = e; this.paint(); });
    T.addListener('paused', (e) => { this.stat = e; this.paint(); });
    const st = await T.status({ detail: true });
    this.dir = st.atts;
    this.stat = st;
    for (const it of (st.items || [])) if (it.state === 'done') this.done.add(it.file);
    const s = this.store();
    if (s) {
      const loc = await s.query("SELECT file FROM att_local WHERE origin='local'");
      for (const r of loc) this.done.add(r.file);
      const c = await s.query("SELECT sum(state='missing') AS m, sum(origin='local' AND uploaded=0) AS l FROM att_local");
      this.missing = Number((c[0] || {}).m) || 0; this.local = Number((c[0] || {}).l) || 0;
    }
    console.log('NOETMIRROR start ' + JSON.stringify({ items: (st.items || []).length, done: this.done.size, dir: this.dir }));
    try { window.__noetExtras && window.__noetExtras.Attach.hydrateInline(); } catch (e) {}
  },

  /* base url + auth for the native queue. Normal builds use a 24 h download ticket
     (POST /att/ticket) so background tasks outlive the 1 h access token; pull-only test
     builds never POST, so they carry the bearer instead. */
  async configure() {
    const C = this.cloud();
    if (!C || !C.on()) return false;
    const cfg = this.cfg();
    const o = { base: C.svc(), pullOnly: !!cfg.pullOnly, cellular: (await this.kv('mirror_cellular')) !== '0' };
    const rs = await this.kv('mirror_reserve_bytes');       // test override (C3)
    o.reserveBytes = rs !== null && rs !== '' ? Number(rs) : null;
    const now = Date.now() / 1000;
    if (cfg.pullOnly) {
      o.headers = { Authorization: 'Bearer ' + C.token() };
    } else if (this.ticketExp - now < 3600) {
      try {
        const j = await C.api('/att/ticket', { method: 'POST' });
        o.ticket = j.ticket; o.headers = {}; this.ticketExp = j.exp;
      } catch (e) {
        o.headers = { Authorization: 'Bearer ' + C.token() };   // tickets not configured: bearer
      }
    }
    this.stat = await T.configure(o);
    return true;
  },

  /* GET /atts/manifest -> Map(file -> {size, sha256}); cached for on-screen fetches */
  man: null, manAt: 0, manP: null,
  manifest(fresh) {
    if (!fresh && this.man && Date.now() - this.manAt < 10 * 60 * 1000) return Promise.resolve(this.man);
    if (this.manP) return this.manP;
    const C = this.cloud();
    this.manP = C.api('/atts/manifest').then((j) => {
      this.man = new Map((j.files || []).map((x) => [x.file, x])); this.manAt = Date.now(); return this.man;
    }).catch(() => this.man).finally(() => { this.manP = null; });
    return this.manP;
  },

  /* ---------------------------------------------- manifest diff (cycle) ---- */
  cycle(reason) {
    if (!this.on) return Promise.resolve(null);
    if (this.cycling) return this.cycling;
    if (reason !== 'force' && Date.now() - this.lastCycle < CYCLE_MIN_MS) return Promise.resolve(null);
    this.cycling = this.runCycle(reason).catch((e) => { console.log('NOETMIRROR cycle error ' + (e && e.message || e)); return null; })
      .finally(() => { this.cycling = null; });
    return this.cycling;
  },

  /* files of notes in the Trash are still wanted (a restore must find them) */
  async withTrash(state) {
    if (!window.NoetTrash) return state;
    return Object.assign({}, state, { notes: ((state && state.notes) || []).concat(await window.NoetTrash.notes()) });
  },

  wantSet(state) {
    const notes = ((state && state.notes) || []).filter((n) => n && !n.deleted);
    const recent = new Set(notes.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 50).map((n) => n.id));
    const want = new Map();
    for (const n of notes) {
      for (const a of (n.attachments || [])) {
        const f = this.fileOf(a);
        if (!f) continue;
        const img = isImage(a);
        const inline = img && (a.inline || String(n.html || '').indexOf(a.id) >= 0);
        const pr = inline && recent.has(n.id) ? 0 : img ? 1 : (a.size || 0) > 50 * MB ? 3 : 2;
        const cur = want.get(f);
        if (!cur || pr < cur.pr) want.set(f, { a, pr });
      }
    }
    return want;
  },

  async runCycle(reason) {
    const C = this.cloud(), s = this.store();
    if (!C || !C.on() || !s) return null;
    await this.start();
    const state = await window.__noetExtras.readStateFull();
    // never diff against an unloaded/empty library: that would mark every file unreferenced
    if (!state || !Array.isArray(state.notes) || !state.notes.length) return null;
    this.lastCycle = Date.now();
    await this.configure();
    const want = this.wantSet(await this.withTrash(state));
    const mf = await this.manifest(true);
    if (!mf) return null;
    const rows = await s.query('SELECT file,origin,uploaded,state,unref_since FROM att_local');
    const byFile = new Map(rows.map((r) => [r.file, r]));
    const now = Date.now();
    const set = [], items = [];
    let missing = 0;
    for (const [f, w] of want) {
      const r = byFile.get(f), m = mf.get(f);
      const phoneOnly = r && r.origin === 'local' && !Number(r.uploaded);
      if (m) {
        items.push({ file: f, path: this.pathOf(w.a), size: m.size, sha256: m.sha256 || null, priority: w.pr });
        if (!r) set.push({ statement: "INSERT INTO att_local(file,id,name,size,sha256,origin,state,uploaded,bytes,attempts) VALUES(?,?,?,?,?,'mirror','pending',1,0,0)", values: [f, w.a.id, nameOf(w.a), m.size, m.sha256 || null] });
        else if (r.state === 'missing' || r.unref_since !== null && r.unref_since !== undefined)
          set.push({ statement: "UPDATE att_local SET state=CASE WHEN state='missing' THEN 'pending' ELSE state END, unref_since=NULL, size=?, sha256=COALESCE(?,sha256) WHERE file=?", values: [m.size, m.sha256 || null, f] });
      } else if (!phoneOnly) {
        missing++;
        if (!r) set.push({ statement: "INSERT INTO att_local(file,id,name,size,origin,state,uploaded,bytes,attempts,last_error) VALUES(?,?,?,?,'mirror','missing',0,0,0,'not on server')", values: [f, w.a.id, nameOf(w.a), w.a.size || null] });
        else if (r.state !== 'missing' || r.unref_since !== null) set.push({ statement: "UPDATE att_local SET state='missing',unref_since=NULL,last_error='not on server' WHERE file=?", values: [f] });
      } else if (r.unref_since !== null && r.unref_since !== undefined) {
        set.push({ statement: 'UPDATE att_local SET unref_since=NULL WHERE file=?', values: [f] });
      }
    }
    // GC: unreferenced rows start their grace now; expired ones are deleted
    const graceKv = await this.kv('mirror_gc_grace_ms');
    const grace = graceKv !== null && graceKv !== '' ? Number(graceKv) : GRACE_MS;
    const gone = [];
    for (const r of rows) {
      if (want.has(r.file)) continue;
      if (r.unref_since === null || r.unref_since === undefined) set.push({ statement: 'UPDATE att_local SET unref_since=? WHERE file=?', values: [now, r.file] });
      else if (now - Number(r.unref_since) >= grace) gone.push(r.file);
    }
    if (set.length) await s.execSet(set);
    let removed = 0;
    if (gone.length) {
      removed = (await T.remove({ files: gone })).removed;
      await s.execSet(gone.map((f) => ({ statement: 'DELETE FROM att_local WHERE file=?', values: [f] })));
      for (const f of gone) this.done.delete(f);
    }
    const r = items.length ? await T.enqueue({ items }) : null;
    this.missing = missing;
    const out = { reason, want: want.size, manifest: mf.size, enqueue: items.length, missing, gc: gone.length, removed, native: r };
    console.log('NOETMIRROR cycle ' + JSON.stringify(out));
    this.paint();
    return out;
  },

  /* ------------------------------------------------------------ events ---- */
  pendingRows: [], rowTimer: null,
  rowUpdate(file, setSql, vals) {
    this.pendingRows.push({ statement: 'UPDATE att_local SET ' + setSql + ' WHERE file=?', values: vals.concat([file]) });
    clearTimeout(this.rowTimer);
    this.rowTimer = setTimeout(() => {
      const s = this.store(), set = this.pendingRows; this.pendingRows = [];
      if (s && set.length) s.execSet(set).catch((e) => console.log('NOETMIRROR row write failed ' + (e && e.message || e)));
    }, 1500);
  },
  onCompleted(e) {
    this.done.add(e.file);
    this.rowUpdate(e.file, "state='done',bytes=?,sha256=?,last_error=NULL", [e.size || 0, e.sha256 || null]);
    const w = this.waiters.get(e.file);
    if (w) { this.waiters.delete(e.file); w.forEach((fn) => fn(true)); }
    const X = window.__noetExtras;
    if (X && X.Attach) X.Attach.scheduleHydrate();
  },
  paint() {
    const X = window.__noetExtras;
    clearTimeout(this.paintT);
    this.paintT = setTimeout(() => { try { X && X.SyncStatus && X.SyncStatus.render(); } catch (e) {} }, 200);
  },
  /* the pill suffix: mirror progress / pause reason, '' when idle and complete */
  text() {
    const st = this.stat;
    if (!this.on || !st) return '';
    if (st.pausedReason === 'disk') return 'attachments paused — storage almost full';
    const left = (st.queued || 0) + (st.active || 0);
    if (!left) return '';
    const gb = (n) => (n / 1073741824).toFixed(n > 1073741824 ? 1 : 2);
    return 'attachments ' + (st.done || 0) + '/' + ((st.total || 0) - (st.missing || 0)) + ' · ' + gb(st.bytesDone || 0) + '/' + gb(st.bytesTotal || 0) + ' GB';
  },

  /* priority fetch for something on screen; resolves true when it is on disk */
  want(a, timeoutMs) {
    const f = this.fileOf(a);
    if (!this.on || !f) return Promise.resolve(false);
    if (this.done.has(f)) return Promise.resolve(true);
    const C = this.cloud();
    if (C && C.on() && this.dir) {
      (async () => {
        const man = await this.manifest();
        const m = man && man.get(f);
        if (!m) return;                     // not on the server: the cycle lists it as missing
        const size = m.size, sha = m.sha256 || null;
        await this.configure();
        await T.enqueue({ items: [{ file: f, path: this.pathOf(a), size, sha256: sha, priority: -1 }] });
      })().catch(() => {});
    }
    return new Promise((res) => {
      const list = this.waiters.get(f) || [];
      list.push(res); this.waiters.set(f, list);
      if (timeoutMs) setTimeout(() => res(this.done.has(f)), timeoutMs);
    });
  },

  /* open an attachment on the phone: images in the in-page viewer (from local bytes),
     everything else in QuickLook via @capacitor/file-viewer — offline, never the CDN */
  /* QuickLook for EVERY type on the phone, images included: pinch-zoom, markup and the
     share button come with it (2026-09-23: a tall screenshot rendered tiny and
     unzoomable in the in-app overlay). Returns false when the mirror cannot serve this
     attachment (not on the service, e.g. clipboard-relay files) so the caller falls back. */
  async open(a, ui) {
    const f = this.fileOf(a);
    if (!f) return false;
    if (!this.done.has(f)) {
      const man = await this.manifest();
      if (!man || !man.has(f)) return false;
      ui.toast('Downloading ' + nameOf(a) + '…');
      if (!(await this.want(a, 120000))) { ui.toast('Not available offline yet — it will open once mirrored.', true); return true; }
    }
    const FV = Cap.Plugins.FileViewer;
    if (!FV) { ui.toast('Viewer unavailable in this build.', true); return true; }
    try { await FV.openDocumentFromLocalPath({ path: await this.viewPath(a, this.abs(f)) }); }
    catch (e) { ui.toast('Could not open: ' + ((e && e.message) || e), true); }
    return true;
  },

  /* ------------------------------------------------- local attachments ---- */
  async addLocal(a, file) {
    const f = this.fileOf(a);
    if (!this.on || !f) return false;
    await this.start();
    const SLICE = 3 * MB;      // a multiple of 3: every slice encodes to whole base64 quads
    for (let off = 0, i = 0; off < file.size || i === 0; off += SLICE, i++) {
      const b64 = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ''));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(file.slice(off, off + SLICE));
      });
      await T.writeChunk({ file: f, data: b64, append: i > 0 });
    }
    const s = this.store();
    if (s) await s.execSet([{ statement: "INSERT INTO att_local(file,id,name,size,origin,state,uploaded,bytes,attempts) VALUES(?,?,?,?,'local','local',0,?,0) ON CONFLICT(file) DO UPDATE SET origin='local',state='local',uploaded=0,size=excluded.size,bytes=excluded.bytes,unref_since=NULL", values: [f, a.id, nameOf(a), file.size, file.size] }]);
    this.done.add(f);
    this.local++;
    return true;
  },

  /* the bytes of an attachment on this phone as a File, or null */
  async read(a) {
    if (!this.on) return null;
    await this.start();
    const u = this.urlFor(a);
    if (!u) return null;
    try {
      const r = await fetch(u);
      return r.ok ? new File([await r.blob()], nameOf(a), { type: (a && a.type) || '' }) : null;
    } catch (e) { return null; }
  },

  /* its file and row go now (no grace): for a caller that has checked nothing lists it */
  async removeLocal(a) {
    const f = this.fileOf(a), s = this.store();
    if (!this.on || !f) return;
    await this.start();
    await T.remove({ files: [f] });
    this.done.delete(f);
    if (s) await s.execSet([{ statement: 'DELETE FROM att_local WHERE file=?', values: [f] }]);
  },

  /* engine step 2 on iOS: phone-only originals still referenced -> chunked PUT */
  async uploadPending() {
    const C = this.cloud(), s = this.store();
    if (!this.on || !C || !C.on() || !s) return 0;
    await this.start();
    const rows = await s.query("SELECT file,id,name FROM att_local WHERE origin='local' AND uploaded=0");
    if (!rows.length) return 0;
    await this.configure();
    const state = await window.__noetExtras.readStateFull();
    const want = this.wantSet(await this.withTrash(state));
    let n = 0;
    for (const r of rows) {
      if (!want.has(r.file)) continue;              // removed before it ever uploaded: GC handles it
      const a = want.get(r.file).a;
      try {
        const res = await T.upload({ file: r.file, path: this.pathOf(a), statusPath: this.statusPathOf(a), chunk: 8 * MB, headers: { Authorization: 'Bearer ' + C.token() } });
        await s.execSet([{ statement: "UPDATE att_local SET uploaded=1,state='done',sha256=?,last_error=NULL WHERE file=?", values: [res.sha256, r.file] }]);
        console.log('NOETMIRROR uploaded ' + JSON.stringify({ file: r.file, size: res.size, resumedFrom: res.resumedFrom || 0, puts: res.puts, already: !!res.already }));
        this.local = Math.max(0, this.local - 1);
        n++;
      } catch (e) {
        console.log('NOETMIRROR upload failed ' + r.file + ' ' + (e && e.message || e));
        s.execSet([{ statement: 'UPDATE att_local SET attempts=attempts+1,last_error=? WHERE file=?', values: [String(e && e.message || e), r.file] }]).catch(() => {});
      }
    }
    return n;
  },

  async summary() {
    const s = this.store();
    if (!this.on || !s) return null;
    const r = await s.query("SELECT count(*) AS n, sum(state='done') AS done, sum(state='missing') AS missing, sum(state='failed') AS failed, sum(origin='local' AND uploaded=0) AS local, sum(CASE WHEN state='done' THEN size ELSE 0 END) AS bytes FROM att_local");
    return Object.assign({}, r[0] || {}, { native: this.stat, cellular: (await this.kv('mirror_cellular')) !== '0' });
  },
  async setCellular(on) {
    const s = this.store();
    if (s) await s.execSet([{ statement: "INSERT OR REPLACE INTO kv(k,v) VALUES('mirror_cellular',?)", values: [on ? '1' : '0'] }]);
    if (this.on) await this.configure().catch(() => {});
  }
};

window.NoetMirror = M;
})();
