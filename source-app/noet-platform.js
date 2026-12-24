/* noet-platform — one interface over the runtimes (noet iOS plan §4/§5/§7,
   storage redesign stage 2).

   window.__noetPlatform = { kind:'web'|'ios'|'desktop', native, desktop, caps, store, syncMeta, net, ready, web }

   `native` means the PHONE. The desktop (Tauri) app is its own kind: native false, desktop true,
   detected by window.__noetDesktop (noet-desktop.js, loaded before this file). It keeps its
   library in SQLite in the app-data folder (the iPhone schema and statements) and attachment
   bytes as files beside it; __noetPlatform.folder is its backup folder (null elsewhere).

   ONE row-store core (makeRowStore) with three backends:
     sqlite — iOS (Capacitor, capacitor://localhost), @capacitor-community/sqlite. The core
              emits abstract ops and sqlBackend translates them into EXACTLY the statements
              the pre-refactor native store issued (tests/store/sql-golden.test.mjs pins that).
     idb    — web, IndexedDB 'noet-store' (NOET_STORE_IDB_V1). Rows AND sync meta commit in
              ONE readwrite transaction, like the iOS store. Hand-rolled: every op of a write is
              issued inside one transaction by request-callback chaining, never an `await`
              (an await on a non-IDB promise auto-commits the transaction half-way).
     mem    — tests (and, from stage 3, the "keep nothing offline" mode).
   store.load() returns the exact object shape persist() produces and store.save(obj) takes
   that same object, so the app's persist()/boot field lists stay the single source of truth
   for WHICH fields exist.

   Flags: store.durable — the app state lives in this store (all three backends);
          store.native  — iOS SQLite ONLY (it still means "this is the phone");
          store.kind    — 'sqlite' | 'idb' | 'mem' | 'ls' (legacy localStorage fallback).

   WEB BOOT (stage 2): the web store starts on IndexedDB once extras calls web.boot({signedIn})
   (the app's boot awaits `ready`). The first boot of a browser that still holds the old
   localStorage library moves it over once (web.migrate below). If IndexedDB is unusable or
   that move fails, THIS session runs on the legacy localStorage path exactly as before
   (store.kind 'ls', durable false) and the move is retried next boot. */
'use strict';
(() => {
if (window.__noetPlatform) return;
const STORE_MARKER = 'NOET_STORE_IDB_V1';   // scripts/stage-bundle.sh refuses a bundle without it


const Cap = window.Capacitor;
const native = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
const desktop = !native && !!window.__noetDesktop;
const kind = native ? (Cap.getPlatform ? Cap.getPlatform() : 'ios') : desktop ? 'desktop' : 'web';
const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

const caps = {
  fsFolder: !native,      // FSA "connect folder" — web only
  swOffline: !native && !desktop,   // service worker — web only; the desktop app's files are already local
  linkHandoff: !native && !desktop,
  nativeViewer: native,
  mirror: native
};

/* ------------------------------------------------ web legacy (localStorage) ---- */
/* The pre-stage-2 web store. Kept compiled in for two reasons: it is the READER for the
   one-time move into IndexedDB, and it is the fallback for a session in which IndexedDB is
   unusable or the move failed (then the app keeps its old localStorage path, unchanged). */
const legacyStore = { native: false, durable: false, kind: 'ls' };

/* sync engine metadata (noet-sync-engine.js, plan §8) — legacy web: localStorage.
   noet.cloud.shadow = {n: note shadows, f: folder shadows, p: deferred remote rows,
   c: conflict log}; noet.cloud.outbox = delete ops; noet.cloud.rev2 = cursor.
   save() writes shadows/outbox FIRST and the cursor LAST, so a crash between keys
   leaves the cursor behind its rows (replay is idempotent), never ahead.
   Rollback (plan §14): noet.cloud.pushed / pushedF stay readable — they are
   mirrored from the shadows on every save, in the format the pre-engine build
   reads, so reverting noet-extras.js keeps working. */
const LS = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); }   // throws on quota — the engine reports it
};
const webSyncMeta = {
  load() {
    const sh = LS.get('noet.cloud.shadow');
    if (!sh) return null;                       // never ran the engine here: caller migrates
    return {
      cursor: Number(localStorage.getItem('noet.cloud.rev2') || 0),
      notes: sh.n || {}, folders: sh.f || {}, pending: sh.p || {}, conflicts: sh.c || [],
      outbox: LS.get('noet.cloud.outbox') || []
    };
  },
  save(m) {
    LS.set('noet.cloud.shadow', { n: m.notes, f: m.folders, p: m.pending, c: m.conflicts });
    LS.set('noet.cloud.outbox', m.outbox);
    const pushed = {}, pushedF = {};
    for (const id of Object.keys(m.notes)) if (m.notes[id].updated != null) pushed[id] = m.notes[id].updated;
    for (const id of Object.keys(m.folders)) if (m.folders[id].sig != null) pushedF[id] = m.folders[id].sig;
    try { LS.set('noet.cloud.pushed', pushed); LS.set('noet.cloud.pushedF', pushedF); } catch (e) {}
    localStorage.setItem('noet.cloud.rev2', String(m.cursor));
  },
  legacy() {
    return {
      cursor: Number(localStorage.getItem('noet.cloud.rev2') || 0),
      pushed: LS.get('noet.cloud.pushed') || {}, pushedF: LS.get('noet.cloud.pushedF') || {}
    };
  }
};

/* reconnect triggers for the sync engine (plan §5.3 net.onChange) */
const webNet = {
  onReconnect(cb) {
    window.addEventListener('online', () => cb('online'));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cb('resume'); });
    window.addEventListener('pageshow', (e) => { if (e.persisted) cb('resume'); });
  },
  foreground: () => document.visibilityState === 'visible'
};
const nativeNet = {
  onReconnect(cb) {
    try { const N = Cap.Plugins.Network; if (N && N.addListener) N.addListener('networkStatusChange', (s) => { if (s && s.connected) cb('online'); }); } catch (e) {}
    try { const A = Cap.Plugins.App; if (A && A.addListener) A.addListener('resume', () => cb('resume')); } catch (e) {}
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cb('resume'); });
  },
  foreground: () => document.visibilityState === 'visible'
};

/* ------------------------------------------------------------- sqlite ---- */
const DB = 'noet';
// Known note columns. Anything else on a note object rides in `extra` (json) so a
// future app field round-trips without a schema change.
const NOTE_COLS = ['updated', 'title', 'html', 'folder', 'attachments', 'fontSize', 'archived', 'icon', 'favorite'];
const FOLDER_COLS = ['name', 'parent', 'favorite'];
const COLS = { notes: NOTE_COLS, folders: FOLDER_COLS };
const JSON_COLS = { attachments: 1 };
const BOOL_COLS = { archived: 1, favorite: 1 };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, ord INTEGER, updated INTEGER, title TEXT, html TEXT,
     folder TEXT, attachments TEXT, fontSize REAL, archived INT, icon TEXT, favorite INT, extra TEXT,
     s_rev INTEGER, s_updated INTEGER, s_deleted INT DEFAULT 0, pending_remote TEXT);`,
  `CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY, ord INTEGER, name TEXT, parent TEXT, favorite INT,
     extra TEXT, s_sig TEXT, s_rev INTEGER);`,
  `CREATE TABLE IF NOT EXISTS ui(k TEXT PRIMARY KEY, v TEXT);`,
  `CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`,
  `CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, target TEXT, base_rev INTEGER,
     created INTEGER, attempts INT DEFAULT 0, next_at INTEGER, last_error TEXT);`,
  `CREATE TABLE IF NOT EXISTS att_local(file TEXT PRIMARY KEY, id TEXT, name TEXT, size INTEGER, sha256 TEXT,
     origin TEXT, state TEXT, uploaded INT, bytes INTEGER, attempts INT, last_error TEXT, unref_since INTEGER);`,
  `CREATE TABLE IF NOT EXISTS conflicts(id INTEGER PRIMARY KEY, note_id TEXT, fork_id TEXT, at INTEGER, seen INT DEFAULT 0);`,
  `INSERT OR IGNORE INTO kv(k,v) VALUES('schema_version','1');`
].join('\n');

function rowToObj(row, cols) {
  let o = {};
  if (row.extra) { try { o = JSON.parse(row.extra) || {}; } catch (e) { o = {}; } }
  o.id = row.id;
  for (const c of cols) {
    let v = row[c];
    if (v === null || v === undefined) continue;          // absent stays absent
    if (JSON_COLS[c]) { try { v = JSON.parse(v); } catch (e) { continue; } }
    else if (BOOL_COLS[c]) v = !!v;
    o[c] = v;
  }
  return o;
}
function objToVals(o, ord, cols) {
  const extra = {};
  for (const k of Object.keys(o)) if (k !== 'id' && !cols.includes(k)) extra[k] = o[k];
  const vals = [o.id, ord];
  for (const c of cols) {
    let v = o[c];
    if (v === undefined || v === null) v = null;
    else if (JSON_COLS[c]) v = JSON.stringify(v);
    else if (BOOL_COLS[c]) v = v ? 1 : 0;
    vals.push(v);
  }
  vals.push(Object.keys(extra).length ? JSON.stringify(extra) : null);
  return vals;
}

/* Abstract store ops (storage plan §2.2). The core emits these; each backend applies them.
     upsertRow   {table, id, ord, obj}          row data + position (shadow/pending untouched)
     setOrd      {table, id, ord}
     deleteRow   {table, id, enqueue, at}       enqueue (deleteNote|deleteFolder) ONLY if the row
                                                carries a shadow — decided INSIDE the transaction
     setShadow   {table, id, s|null}            notes {rev,updated,deleted}; folders {rev,sig}
     dropShadow  {table, id}                    engine-removed row: its delete is not a user delete
     setPending  {id, json|null}
     kvPut       {k, v} | kvDel {k}
     uiReplace   {map}
     outboxAdd   {kind, target, baseRev, at} | outboxDel {kind, target}
     conflictsReplace {list}
   web-only (execSet): attPut {file, blob, size, type, at} | attDel {file}
   Row ops on a row that does not exist are no-ops (SQL UPDATE … WHERE id=? semantics). */
function sqlStatements(ops) {
  const set = [];
  for (const op of ops) {
    const table = op.table;
    switch (op.t) {
      case 'setOrd': set.push({ statement: `UPDATE ${table} SET ord=? WHERE id=?`, values: [op.ord, op.id] }); break;
      case 'upsertRow': {
        const cols = COLS[table], placeholders = cols.map(() => '?').join(',');
        set.push({
          statement: `INSERT INTO ${table}(id,ord,${cols.join(',')},extra) VALUES(?,?,${placeholders},?)` + '\n          ' +
            `ON CONFLICT(id) DO UPDATE SET ord=excluded.ord,${cols.map((c) => `${c}=excluded.${c}`).join(',')},extra=excluded.extra`,
          values: objToVals(op.obj, op.ord, cols)
        });
        break;
      }
      case 'deleteRow':
        set.push({
          statement: `INSERT INTO outbox(kind,target,base_rev,created,attempts) SELECT ?,id,s_rev,?,0 FROM ${table} WHERE id=? AND s_rev IS NOT NULL`,
          values: [op.enqueue, op.at, op.id]
        });
        set.push({ statement: `DELETE FROM ${table} WHERE id=?`, values: [op.id] });
        break;
      case 'uiReplace':
        set.push({ statement: 'DELETE FROM ui', values: [] });
        for (const k of Object.keys(op.map)) set.push({ statement: 'INSERT INTO ui(k,v) VALUES(?,?)', values: [k, JSON.stringify(op.map[k])] });
        break;
      case 'dropShadow': set.push({ statement: `UPDATE ${table} SET s_rev=NULL WHERE id=?`, values: [op.id] }); break;
      case 'setShadow':
        if (table === 'notes') {
          if (op.s) set.push({ statement: 'UPDATE notes SET s_rev=?,s_updated=?,s_deleted=? WHERE id=?', values: [op.s.rev, op.s.updated, op.s.deleted, op.id] });
          else set.push({ statement: 'UPDATE notes SET s_rev=NULL,s_updated=NULL,s_deleted=0 WHERE id=?', values: [op.id] });
        } else {
          if (op.s) set.push({ statement: 'UPDATE folders SET s_rev=?,s_sig=? WHERE id=?', values: [op.s.rev, op.s.sig, op.id] });
          else set.push({ statement: 'UPDATE folders SET s_rev=NULL,s_sig=NULL WHERE id=?', values: [op.id] });
        }
        break;
      case 'setPending':
        if (op.json != null) set.push({ statement: 'UPDATE notes SET pending_remote=? WHERE id=?', values: [op.json, op.id] });
        else set.push({ statement: 'UPDATE notes SET pending_remote=NULL WHERE id=?', values: [op.id] });
        break;
      case 'kvPut':
        if (op.k === 'shadow_x' || op.k === 'cursor') set.push({ statement: `INSERT OR REPLACE INTO kv(k,v) VALUES('${op.k}',?)`, values: [op.v] });
        else set.push({ statement: 'INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)', values: [op.k, op.v] });
        break;
      case 'kvDel': set.push({ statement: 'DELETE FROM kv WHERE k=?', values: [op.k] }); break;
      case 'outboxAdd':
        set.push({ statement: 'INSERT INTO outbox(kind,target,base_rev,created,attempts) SELECT ?,?,?,?,0 WHERE NOT EXISTS (SELECT 1 FROM outbox WHERE kind=? AND target=?)', values: [op.kind, op.target, op.baseRev, op.at, op.kind, op.target] });
        break;
      case 'outboxDel': set.push({ statement: 'DELETE FROM outbox WHERE kind=? AND target=?', values: [op.kind, op.target] }); break;
      case 'conflictsReplace':
        set.push({ statement: 'DELETE FROM conflicts', values: [] });
        for (const c of op.list) set.push({ statement: 'INSERT INTO conflicts(note_id,fork_id,at,seen) VALUES(?,?,?,?)', values: [c.noteId, c.forkId, Number(c.at) || 0, c.seen ? 1 : 0] });
        break;
      default: throw new Error('sqlite store: unsupported op ' + op.t);
    }
  }
  return set;
}

function sqlBackend(P) {
  async function q(statement, values) {
    const r = await P.query({ database: DB, statement, values: values || [] });
    return (r.values || []).filter((x) => !x.ios_columns);   // the plugin's {ios_columns} row is never a record
  }
  return {
    kind: 'sqlite',
    async open() {
      try { await P.createConnection({ database: DB, version: 1, encrypted: false, mode: 'no-encryption', readonly: false }); }
      catch (e) { if (!/already exists/i.test(String(e && e.message || e))) throw e; }
      await P.open({ database: DB, readonly: false });
      await P.execute({ database: DB, statements: 'PRAGMA journal_mode=WAL;', transaction: false }).catch(() => {});
      await P.execute({ database: DB, statements: SCHEMA, transaction: true });
    },
    async loadRows() {
      const [n, f, u] = await Promise.all([
        P.query({ database: DB, statement: 'SELECT id,updated,title,html,folder,attachments,fontSize,archived,icon,favorite,extra FROM notes ORDER BY ord', values: [] }),
        P.query({ database: DB, statement: 'SELECT id,name,parent,favorite,extra FROM folders ORDER BY ord', values: [] }),
        P.query({ database: DB, statement: 'SELECT k,v FROM ui', values: [] })
      ]);
      const rows = (x) => (x.values || []).filter((r) => !r.ios_columns);
      return { notes: rows(n).map((r) => rowToObj(r, NOTE_COLS)), folders: rows(f).map((r) => rowToObj(r, FOLDER_COLS)), ui: rows(u) };
    },
    readMetaRows() {
      return Promise.all([
        q('SELECT id,s_rev,s_updated,s_deleted,pending_remote FROM notes WHERE s_rev IS NOT NULL OR pending_remote IS NOT NULL'),
        q('SELECT id,s_rev,s_sig FROM folders WHERE s_rev IS NOT NULL'),
        q('SELECT seq,kind,target,base_rev,created FROM outbox ORDER BY seq'),
        q("SELECT k,v FROM kv WHERE k IN ('cursor','shadow_x')"),
        q('SELECT note_id,fork_id,at,seen FROM conflicts ORDER BY id')
      ]).then(([n, f, o, k, c]) => ({ n, f, o, k, c }));
    },
    prepare: sqlStatements,               // ops -> the exact statements, built synchronously
    exec(set) { return P.executeSet({ database: DB, set, transaction: true }); },
    /* side tables (att_local, kv) for noet-mirror.js / noet-auth.js: raw SQL, as before */
    execSet(set) { return P.executeSet({ database: DB, set, transaction: true }).then(() => set.length); },
    query: q
  };
}

/* ------------------------------------------------- op planner (idb + mem) ---- */
/* Applies ops, in order, to a working copy of the touched meta records (row positions,
   shadows, pending) and outbox entries, and returns the final writes. Row data (obj) and
   the side stores are "blind" writes, kept in op order. getMeta/getOb read the store's
   state as of the start of the transaction. Pure: no I/O. */
const SEP = '\u0000';
function planOps(ops, getMeta, getOb) {
  const metas = new Map(), obs = new Map(), blind = [], obAdds = [];
  const M = (table, id) => {
    const k = table + SEP + id;
    let e = metas.get(k);
    if (!e) { const r = getMeta(table, id); e = { table, id, rec: r ? Object.assign({}, r) : null, dirty: false }; metas.set(k, e); }
    return e;
  };
  const O = (kd, target) => {
    const k = kd + SEP + target;
    let e = obs.get(k);
    if (!e) { const r = getOb(kd, target); e = { orig: r || null, rec: r || null }; obs.set(k, e); }
    return e;
  };
  const obAdd = (kd, target, baseRev, at) => {
    const e = O(kd, target);
    if (e.rec) return;                              // one op per (kind, target)
    e.rec = { kind: kd, target, base_rev: baseRev, created: at, attempts: 0 };
    obAdds.push(e);
  };
  for (const op of ops) {
    switch (op.t) {
      case 'upsertRow': {
        const e = M(op.table, op.id);
        if (!e.rec) e.rec = op.table === 'notes' ? { id: op.id, ord: op.ord, s: null, pr: null } : { id: op.id, ord: op.ord, s: null };
        e.rec.ord = op.ord; e.dirty = true;
        blind.push({ w: 'put', store: op.table, val: { id: op.id, obj: op.obj } });
        break;
      }
      case 'setOrd': { const e = M(op.table, op.id); if (e.rec) { e.rec.ord = op.ord; e.dirty = true; } break; }
      case 'deleteRow': {
        const e = M(op.table, op.id);
        if (e.rec) {
          if (e.rec.s && op.enqueue) obAdd(op.enqueue, op.id, Number(e.rec.s.rev) || 0, op.at);
          e.rec = null; e.dirty = true;
        }
        blind.push({ w: 'del', store: op.table, key: op.id });
        break;
      }
      case 'setShadow': { const e = M(op.table, op.id); if (e.rec) { e.rec.s = op.s ? Object.assign({}, op.s) : null; e.dirty = true; } break; }
      case 'dropShadow': { const e = M(op.table, op.id); if (e.rec) { e.rec.s = null; e.dirty = true; } break; }
      case 'setPending': { const e = M('notes', op.id); if (e.rec) { e.rec.pr = op.json == null ? null : op.json; e.dirty = true; } break; }
      case 'outboxAdd': obAdd(op.kind, op.target, op.baseRev, op.at); break;
      case 'outboxDel': { const e = O(op.kind, op.target); e.rec = null; break; }
      case 'kvPut': blind.push({ w: 'put', store: 'kv', val: { k: op.k, v: op.v } }); break;
      case 'kvDel': blind.push({ w: 'del', store: 'kv', key: op.k }); break;
      case 'uiReplace':
        blind.push({ w: 'clear', store: 'ui' });
        for (const k of Object.keys(op.map)) blind.push({ w: 'put', store: 'ui', val: { k, v: JSON.stringify(op.map[k]) } });
        break;
      case 'conflictsReplace':
        blind.push({ w: 'clear', store: 'conflicts' });
        for (const c of op.list) blind.push({ w: 'add', store: 'conflicts', val: { note_id: c.noteId, fork_id: c.forkId, at: Number(c.at) || 0, seen: c.seen ? 1 : 0 } });
        break;
      case 'attPut': blind.push({ w: 'put', store: 'att_blobs', val: { file: op.file, blob: op.blob, size: op.size, type: op.type || '', at: op.at || Date.now() } }); break;
      case 'attDel': blind.push({ w: 'del', store: 'att_blobs', key: op.file }); break;
      default: throw new Error('store: unsupported op ' + op.t);
    }
  }
  const plan = { meta: [], obDel: [], obAdd: [], blind };
  for (const e of metas.values()) if (e.dirty) plan.meta.push({ store: e.table === 'notes' ? 'note_meta' : 'folder_meta', id: e.id, rec: e.rec });
  for (const e of obs.values()) if (e.orig && e.rec !== e.orig) plan.obDel.push(e.orig.seq);
  const added = new Set();
  for (const e of obAdds) if (!added.has(e) && e.rec && e.rec !== e.orig) { added.add(e); plan.obAdd.push(e.rec); }
  return plan;
}
/* which object stores a set of ops touches (the transaction's scope) */
function storesOf(ops) {
  const s = new Set();
  for (const op of ops) {
    switch (op.t) {
      case 'upsertRow': case 'setOrd': case 'setShadow': case 'dropShadow':
        s.add(op.table); s.add(op.table === 'notes' ? 'note_meta' : 'folder_meta'); break;
      case 'deleteRow': s.add(op.table); s.add(op.table === 'notes' ? 'note_meta' : 'folder_meta'); s.add('outbox'); break;
      case 'setPending': s.add('note_meta'); break;
      case 'outboxAdd': case 'outboxDel': s.add('outbox'); break;
      case 'kvPut': case 'kvDel': s.add('kv'); break;
      case 'uiReplace': s.add('ui'); break;
      case 'conflictsReplace': s.add('conflicts'); break;
      case 'attPut': case 'attDel': s.add('att_blobs'); break;
      default: throw new Error('store: unsupported op ' + op.t);
    }
  }
  return Array.from(s);
}
/* meta records -> the row shapes readMetaRows() returns on every backend (SQL columns) */
function metaRowsFrom(nm, fm, ob, kvs, conf) {
  const n = [], f = [];
  for (const r of nm) {
    if (!r.s && r.pr == null) continue;
    n.push({ id: r.id, s_rev: r.s ? r.s.rev : null, s_updated: r.s ? (r.s.updated == null ? null : r.s.updated) : null, s_deleted: r.s && r.s.deleted ? 1 : 0, pending_remote: r.pr == null ? null : r.pr });
  }
  for (const r of fm) if (r.s) f.push({ id: r.id, s_rev: r.s.rev, s_sig: r.s.sig == null ? null : r.s.sig });
  const o = ob.slice().sort((a, b) => a.seq - b.seq).map((r) => ({ seq: r.seq, kind: r.kind, target: r.target, base_rev: r.base_rev, created: r.created }));
  const k = kvs.filter((r) => r && (r.k === 'cursor' || r.k === 'shadow_x'));
  const c = conf.map((r) => ({ note_id: r.note_id, fork_id: r.fork_id, at: r.at, seen: r.seen }));
  return { n, f, o, k, c };
}
function sortedRows(data, meta) {
  const ord = new Map(meta.map((m) => [m.id, m.ord]));
  return data.slice().sort((a, b) => (ord.get(a.id) || 0) - (ord.get(b.id) || 0)).map((r) => r.obj);
}

/* ---------------------------------------------------------------- idb ---- */
/* Layout (version 1). Row DATA and row META live in separate stores so that a position
   move or a shadow update rewrites a few bytes, not the whole note (IndexedDB has no
   partial UPDATE): notes {id,obj} + note_meta {id,ord,s,pr}; folders {id,obj} +
   folder_meta {id,ord,s}. A meta record exists iff its row exists (same transaction). */
const IDB_NAME = 'noet-store', IDB_VERSION = 1;
const IDB_STORES = ['notes', 'note_meta', 'folders', 'folder_meta', 'ui', 'kv', 'outbox', 'conflicts', 'att_local', 'att_blobs'];
function idbBackend(opts) {
  const o = opts || {};
  const idb = o.indexedDB || window.indexedDB;
  let db = null;
  const b = {
    kind: 'idb',
    hooks: o.hooks || {},     // tests: hooks.inTx(tx, ops) runs inside the write transaction
    get db() { return db; },
    open() {
      return new Promise((res, rej) => {
        let rq;
        try { rq = idb.open(o.name || IDB_NAME, IDB_VERSION); } catch (e) { rej(e); return; }
        rq.onupgradeneeded = () => {
          const d = rq.result;
          const mk = (n, o2) => { if (!d.objectStoreNames.contains(n)) return d.createObjectStore(n, o2); return null; };
          mk('notes', { keyPath: 'id' }); mk('note_meta', { keyPath: 'id' });
          mk('folders', { keyPath: 'id' }); mk('folder_meta', { keyPath: 'id' });
          mk('ui', { keyPath: 'k' }); mk('kv', { keyPath: 'k' });
          const ob = mk('outbox', { keyPath: 'seq', autoIncrement: true });
          if (ob) ob.createIndex('kt', ['kind', 'target'], { unique: true });
          mk('conflicts', { autoIncrement: true });
          mk('att_local', { keyPath: 'file' }); mk('att_blobs', { keyPath: 'file' });
        };
        rq.onsuccess = () => {
          db = rq.result;
          // another (newer) build wants to upgrade: let it, and stop writing here
          db.onversionchange = () => { try { db.close(); } catch (e) {} db = null; };
          res();
        };
        rq.onerror = () => rej(rq.error || new Error('indexedDB open failed'));
        rq.onblocked = () => rej(new Error('indexedDB open blocked by another tab'));
      });
    },
    need() { if (!db) throw new Error('noet store: IndexedDB is not open'); return db; },
    read(stores, fn) {
      return new Promise((res, rej) => {
        let tx; try { tx = b.need().transaction(stores, 'readonly'); } catch (e) { rej(e); return; }
        const out = {};
        fn(tx, out);
        tx.oncomplete = () => res(out);
        tx.onabort = tx.onerror = () => rej(tx.error || new Error('read aborted'));
      });
    },
    loadRows() {
      return b.read(['notes', 'note_meta', 'folders', 'folder_meta', 'ui'], (tx, out) => {
        for (const n of ['notes', 'note_meta', 'folders', 'folder_meta', 'ui']) { const r = tx.objectStore(n).getAll(); r.onsuccess = () => { out[n] = r.result; }; }
      }).then((x) => ({ notes: sortedRows(x.notes, x.note_meta), folders: sortedRows(x.folders, x.folder_meta), ui: x.ui }));
    },
    readMetaRows() {
      return b.read(['note_meta', 'folder_meta', 'outbox', 'kv', 'conflicts'], (tx, out) => {
        for (const n of ['note_meta', 'folder_meta', 'outbox', 'conflicts']) { const r = tx.objectStore(n).getAll(); r.onsuccess = () => { out[n] = r.result; }; }
        const k = tx.objectStore('kv'); out.kv = [];
        for (const key of ['cursor', 'shadow_x']) { const r = k.get(key); r.onsuccess = () => { if (r.result) out.kv.push(r.result); }; }
      }).then((x) => metaRowsFrom(x.note_meta, x.folder_meta, x.outbox, x.kv, x.conflicts));
    },
    prepare: (ops) => ops,
    /* ONE readwrite transaction. Phase 1 reads the meta/outbox records the ops touch;
       phase 2 (in the last read's callback — the transaction is still active) plans and
       issues every write. Resolves on complete, rejects on abort with the real error
       (QuotaExceededError arrives here as tx.error). No await anywhere inside. */
    exec(ops) {
      return new Promise((resolve, reject) => {
        let tx;
        try { tx = b.need().transaction(storesOf(ops), 'readwrite', { durability: 'strict' }); } catch (e) { reject(e); return; }
        let failed = null;
        const fail = (e) => { if (!failed) failed = e || new Error('transaction failed'); try { tx.abort(); } catch (x) {} };
        tx.oncomplete = () => { if (failed) reject(failed); else resolve(ops.length); };
        tx.onabort = () => reject(failed || tx.error || new Error('transaction aborted'));
        tx.onerror = (ev) => { if (!failed) failed = (ev && ev.target && ev.target.error) || tx.error; };
        const metaCache = new Map(), obCache = new Map();
        const want = [];
        for (const op of ops) {
          if (op.table && (op.t !== 'setPending')) want.push(['m', op.table === 'notes' ? 'note_meta' : 'folder_meta', op.id]);
          if (op.t === 'setPending') want.push(['m', 'note_meta', op.id]);
          if (op.t === 'deleteRow' && op.enqueue) want.push(['o', op.enqueue, op.id]);
          if (op.t === 'outboxAdd' || op.t === 'outboxDel') want.push(['o', op.kind, op.target]);
        }
        let waiting = 0;
        const phase2 = () => {
          try {
            const plan = planOps(ops,
              (table, id) => metaCache.get((table === 'notes' ? 'note_meta' : 'folder_meta') + SEP + id) || null,
              (kd, target) => obCache.get(kd + SEP + target) || null);
            for (const w of plan.blind) {
              const s = tx.objectStore(w.store);
              if (w.w === 'put') s.put(w.val); else if (w.w === 'add') s.add(w.val); else if (w.w === 'del') s.delete(w.key); else s.clear();
            }
            for (const m of plan.meta) { const s = tx.objectStore(m.store); if (m.rec) s.put(m.rec); else s.delete(m.id); }
            if (plan.obDel.length || plan.obAdd.length) {
              const s = tx.objectStore('outbox');
              for (const seq of plan.obDel) s.delete(seq);
              for (const r of plan.obAdd) s.add(r);
            }
            if (b.hooks.inTx) b.hooks.inTx(tx, ops);
          } catch (e) { fail(e); }
        };
        const seen = new Set();
        for (const [t, a, c] of want) {
          const key = a + SEP + c;
          if (seen.has(t + key)) continue;
          seen.add(t + key);
          waiting++;
          let rq;
          try { rq = t === 'm' ? tx.objectStore(a).get(c) : tx.objectStore('outbox').index('kt').get([a, c]); }
          catch (e) { fail(e); return; }
          rq.onsuccess = () => {
            if (rq.result) (t === 'm' ? metaCache : obCache).set(key, rq.result);
            if (--waiting === 0 && !failed) phase2();
          };
        }
        if (waiting === 0) phase2();
      });
    },
    /* web side tables (att_blobs, kv): typed ops on the same serialised chain */
    execSet(ops) { return b.exec(ops); },
    get(store, key) { return b.read([store], (tx, out) => { const r = tx.objectStore(store).get(key); r.onsuccess = () => { out.v = r.result; }; }).then((x) => x.v); },
    keys(store) { return b.read([store], (tx, out) => { const r = tx.objectStore(store).getAllKeys(); r.onsuccess = () => { out.v = r.result; }; }).then((x) => x.v || []); },
    count(store) { return b.read([store], (tx, out) => { const r = tx.objectStore(store).count(); r.onsuccess = () => { out.v = r.result; }; }).then((x) => x.v || 0); }
  };
  return b;
}

/* ---------------------------------------------------------------- mem ---- */
function memBackend() {
  const S = {};
  for (const n of IDB_STORES) S[n] = new Map();
  let seq = 0, cseq = 0;
  const b = {
    kind: 'mem', data: S,
    failNext: null,      // tests: an Error makes the next exec reject with nothing applied
    open: () => Promise.resolve(),
    loadRows() {
      return Promise.resolve({
        notes: sortedRows(Array.from(S.notes.values()), Array.from(S.note_meta.values())).map(clone),
        folders: sortedRows(Array.from(S.folders.values()), Array.from(S.folder_meta.values())).map(clone),
        ui: Array.from(S.ui.values())
      });
    },
    readMetaRows() {
      const kv = ['cursor', 'shadow_x'].map((k) => S.kv.get(k)).filter(Boolean);
      return Promise.resolve(metaRowsFrom(Array.from(S.note_meta.values()), Array.from(S.folder_meta.values()), Array.from(S.outbox.values()), kv, Array.from(S.conflicts.values())));
    },
    prepare: (ops) => ops,
    exec(ops) {
      return Promise.resolve().then(() => {
        if (b.failNext) { const e = b.failNext; b.failNext = null; throw e; }
        const findOb = (kd, target) => { for (const r of S.outbox.values()) if (r.kind === kd && r.target === target) return r; return null; };
        const plan = planOps(ops, (table, id) => S[table === 'notes' ? 'note_meta' : 'folder_meta'].get(id) || null, findOb);
        for (const w of plan.blind) {
          const m = S[w.store];
          if (w.w === 'put') m.set(w.store === 'kv' || w.store === 'ui' ? w.val.k : w.store === 'att_blobs' ? w.val.file : w.val.id, clone(w.val));
          else if (w.w === 'add') m.set(++cseq, clone(w.val));
          else if (w.w === 'del') m.delete(w.key);
          else m.clear();
        }
        for (const m of plan.meta) { if (m.rec) S[m.store].set(m.id, clone(m.rec)); else S[m.store].delete(m.id); }
        for (const s of plan.obDel) S.outbox.delete(s);
        for (const r of plan.obAdd) { const x = clone(r); x.seq = ++seq; S.outbox.set(x.seq, x); }
        return ops.length;
      });
    },
    execSet(ops) { return b.exec(ops); },
    get: (store, key) => Promise.resolve(S[store].has(key) ? S[store].get(key) : undefined),
    keys: (store) => Promise.resolve(Array.from(S[store].keys())),
    count: (store) => Promise.resolve(S[store].size)
  };
  return b;
}
function clone(x) {
  if (x === null || typeof x !== 'object') return x;
  if (typeof Blob !== 'undefined' && x instanceof Blob) return x;
  if (Array.isArray(x)) return x.map(clone);
  const o = {};
  for (const k of Object.keys(x)) o[k] = clone(x[k]);
  return o;
}

/* ------------------------------------------------------- row-store core ---- */
/* Backend-agnostic: diff against what was last written, one transaction per save/commit,
   rollback of the in-memory view on failure, retry with backoff, engine commit with meta.
   env: { onFail(err), onOk(), onReadOnly() } — store-failure reporting (stage-1 StoreHealth). */
function makeRowStore(B, env) {
  env = env || {};
  let opened = null;          // Promise<void>
  let mirror = null;          // last loaded/saved state object (readState())
  const written = { notes: new Map(), folders: new Map() };   // id -> json last written
  const ords = { notes: new Map(), folders: new Map() };
  let lastUi = '';
  let idents = new WeakMap();     // object -> field tuple at last diff
  let pending = null, timer = null, flushing = Promise.resolve();

  function open() {
    if (opened) return opened;
    opened = (async () => {
      const t0 = perfNow();
      await B.open();
      store.timings.open = Math.round(perfNow() - t0);
    })();
    return opened;
  }

  async function load() {
    await open();
    const t0 = perfNow();
    const r = await B.loadRows();
    store.timings.query = Math.round(perfNow() - t0);
    const notes = r.notes, folders = r.folders;
    const out = { notes, folders };
    for (const u of r.ui) { try { out[u.k] = JSON.parse(u.v); } catch (e) {} }
    written.notes.clear(); written.folders.clear(); ords.notes.clear(); ords.folders.clear();
    const prime = (tbl) => (o, i) => {
      written[tbl].set(o.id, JSON.stringify(o)); ords[tbl].set(o.id, i);
      idents.set(o, tuple(o));
    };
    notes.forEach(prime('notes'));
    folders.forEach(prime('folders'));
    lastUi = uiJson(out);
    mirror = out;
    store.timings.load = Math.round(perfNow() - t0);
    return notes.length || folders.length ? out : null;   // null = empty store (no-seed first run)
  }

  /* field tuple: [key, value, …] over sorted own keys; object values (attachments)
     as JSON. Strings compare by === (O(1) when the reference is unchanged). */
  function tuple(o) {
    const t = [];
    for (const k of Object.keys(o).sort()) { const v = o[k]; t.push(k, v !== null && typeof v === 'object' ? JSON.stringify(v) : v); }
    return t;
  }
  function sameTuple(a, b) {
    if (!a || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function uiJson(obj) {
    const u = {};
    for (const k of Object.keys(obj)) if (k !== 'notes' && k !== 'folders') u[k] = obj[k];
    return JSON.stringify(u);
  }

  /* Diff one collection against what was last written. Deleted rows that carry a
     sync shadow get an outbox op IN THE SAME TRANSACTION as the delete, so a
     shadow can never outlive its row (plan §7). */
  function diff(table, list, ops) {
    const seen = new Set();
    const cmap = written[table], omap = ords[table];
    list.forEach((o, i) => {
      if (!o || !o.id) return;
      seen.add(o.id);
      // cheap check first: the SAME object with every persisted field unchanged.
      // The tuple covers ALL own fields (title, html, folder, archived, favorite, icon,
      // fontSize, attachments, updated, extras), so an in-place mutation that does not
      // bump updated (toggleArchive did exactly that — archive was lost on iOS) is caught.
      const fp = tuple(o);
      let same = sameTuple(idents.get(o), fp) && cmap.has(o.id);
      let j = null;
      if (!same) { idents.set(o, fp); j = JSON.stringify(o); same = cmap.get(o.id) === j; }
      if (same) {
        // a new note at the top shifts every position — move rows, don't rewrite them
        if (omap.get(o.id) !== i) { ops.push({ t: 'setOrd', table, id: o.id, ord: i }); omap.set(o.id, i); }
        return;
      }
      ops.push({ t: 'upsertRow', table, id: o.id, ord: i, obj: o });
      cmap.set(o.id, j); omap.set(o.id, i);
    });
    const kindName = table === 'notes' ? 'deleteNote' : 'deleteFolder';
    const gone = Array.from(cmap.keys()).filter((id) => !seen.has(id));
    if (gone.length > 1) console.warn('noet store: save removes ' + gone.length + ' ' + table + ' rows (list=' + list.length + ') ' + String(new Error().stack).split('\n').slice(1, 6).join(' | '));
    for (const id of Array.from(cmap.keys())) {
      if (seen.has(id)) continue;
      ops.push({ t: 'deleteRow', table, id, enqueue: kindName, at: Date.now() });
      cmap.delete(id); omap.delete(id);
    }
  }

  /* undo snapshot for a rolled-back transaction: what-was-written AND the meta view */
  function snapshot() {
    return { wn: new Map(written.notes), wf: new Map(written.folders), on: new Map(ords.notes), of: new Map(ords.folders), ui: lastUi, ms: metaSeen };
  }
  function restore(snap) {
    written.notes = snap.wn; written.folders = snap.wf; ords.notes = snap.on; ords.folders = snap.of; lastUi = snap.ui;
    metaSeen = snap.ms;
    // drop the per-object fast path (idents) so every row is re-compared against that view
    idents = new WeakMap();
  }
  function stateOps(obj, ops) {
    diff('notes', obj.notes || [], ops);
    diff('folders', obj.folders || [], ops);
    const u = uiJson(obj);
    if (u !== lastUi) {
      ops.push({ t: 'uiReplace', map: JSON.parse(u) });
      lastUi = u;
    }
  }
  /* one transaction. `pre` (test hook) runs before it; a failure of either restores the
     pre-transaction view of the DB so the retry re-derives the same upserts AND deletes,
     and is reported (stage-1 StoreHealth: never a silent store failure) */
  async function exec(ops, snap, pre) {
    if (!ops.length) return 0;
    try {
      const payload = B.prepare(ops);
      if (pre) await pre(payload);
      await B.exec(payload);
    } catch (e) {
      restore(snap);
      console.error('noet store: save failed', e && e.message || e);
      if (env.onFail) env.onFail(e);
      throw e;
    }
    if (env.onOk) env.onOk();
    return ops.length;
  }
  async function writeNow(obj) {
    await open();
    // snapshot what-was-written so a rolled-back transaction restores it exactly
    // (clearing it instead would forget pending DELETES: the retry would resurrect rows)
    const snap = snapshot();
    const ops = [];
    stateOps(guardRebase(obj), ops);
    return exec(ops, snap);
  }

  /* ---- sync metadata (plan §7/§8): the engine's meta lives IN the rows ----
     note shadow S={rev,updated,deleted}; folder shadow {rev,sig}; deferred remote row
     (typing) -> pending; delete ops -> outbox(kind,target,base_rev,created);
     conflict log -> conflicts;  cursor -> kv.cursor
     shadows/pending whose row does not exist (the lww note when not held, a note the
     user deleted while a cycle was in flight) -> kv.shadow_x (json).
     A shadow living on its row is what makes a local delete atomic with its outbox op
     (diff() above): the two can never disagree after a crash. */
  let metaSeen = null;     // what the DB holds, as of the last readMeta/commit
  const obKey = (o) => o.kind + SEP + o.target;
  async function readMetaNow() {
    const { n, f, o, k, c } = await B.readMetaRows();
    const kv = {}; for (const r of k) kv[r.k] = r.v;
    let x = {}; try { x = JSON.parse(kv.shadow_x || '{}') || {}; } catch (e) { x = {}; }
    const m = { cursor: Number(kv.cursor) || 0, notes: Object.assign({}, x.n || {}), folders: Object.assign({}, x.f || {}),
      pending: Object.assign({}, x.p || {}), outbox: [], conflicts: [] };
    const seen = { n: new Map(), f: new Map(), p: new Map(), ob: new Set(), conf: '', x: kv.shadow_x || '', cursor: m.cursor };
    for (const r of n) {
      if (r.s_rev !== null && r.s_rev !== undefined) {
        const S = { rev: Number(r.s_rev), updated: r.s_updated == null ? null : Number(r.s_updated) };
        if (r.s_deleted) S.deleted = 1;
        m.notes[r.id] = S; seen.n.set(r.id, shadowJson(S));
      }
      if (r.pending_remote) { try { m.pending[r.id] = JSON.parse(r.pending_remote); seen.p.set(r.id, r.pending_remote); } catch (e) {} }
    }
    for (const r of f) {
      const S = { rev: Number(r.s_rev), sig: r.s_sig == null ? null : r.s_sig };
      m.folders[r.id] = S; seen.f.set(r.id, JSON.stringify(S));
    }
    for (const r of o) { const op = { kind: r.kind, target: r.target, baseRev: Number(r.base_rev) || 0, at: Number(r.created) || 0 }; m.outbox.push(op); seen.ob.add(obKey(op)); }
    for (const r of c) m.conflicts.push({ noteId: r.note_id, forkId: r.fork_id, at: Number(r.at) || 0, seen: r.seen ? 1 : 0 });
    seen.conf = JSON.stringify(m.conflicts);
    metaSeen = seen;
    return m;
  }
  const shadowJson = (S) => JSON.stringify({ rev: Number(S.rev) || 0, updated: S.updated == null ? null : S.updated, deleted: S.deleted ? 1 : 0 });

  /* meta -> ops, diffed against metaSeen (only what changed is written).
     Runs AFTER stateOps: `written` then lists the rows that exist once this
     transaction commits. */
  function metaOps(meta, ops) {
    const seen = metaSeen || { n: new Map(), f: new Map(), p: new Map(), ob: new Set(), conf: '[]', x: '', cursor: 0 };
    const rowsN = written.notes, rowsF = written.folders;
    const x = { n: {}, f: {}, p: {} };
    const nextN = new Map(), nextF = new Map(), nextP = new Map();
    for (const id of Object.keys(meta.notes || {})) {
      const S = meta.notes[id];
      if (!rowsN.has(id)) { x.n[id] = S; continue; }
      const j = shadowJson(S);
      nextN.set(id, j);
      if (seen.n.get(id) !== j) ops.push({ t: 'setShadow', table: 'notes', id, s: { rev: Number(S.rev) || 0, updated: S.updated == null ? null : S.updated, deleted: S.deleted ? 1 : 0 } });
    }
    for (const id of seen.n.keys()) if (!nextN.has(id) && rowsN.has(id)) ops.push({ t: 'setShadow', table: 'notes', id, s: null });
    for (const id of Object.keys(meta.pending || {})) {
      if (!rowsN.has(id)) { x.p[id] = meta.pending[id]; continue; }
      const j = JSON.stringify(meta.pending[id]);
      nextP.set(id, j);
      if (seen.p.get(id) !== j) ops.push({ t: 'setPending', id, json: j });
    }
    for (const id of seen.p.keys()) if (!nextP.has(id) && rowsN.has(id)) ops.push({ t: 'setPending', id, json: null });
    for (const id of Object.keys(meta.folders || {})) {
      const S = meta.folders[id];
      if (!rowsF.has(id)) { x.f[id] = S; continue; }
      const j = JSON.stringify({ rev: Number(S.rev) || 0, sig: S.sig == null ? null : S.sig });
      nextF.set(id, j);
      if (seen.f.get(id) !== j) ops.push({ t: 'setShadow', table: 'folders', id, s: { rev: Number(S.rev) || 0, sig: S.sig == null ? null : S.sig } });
    }
    for (const id of seen.f.keys()) if (!nextF.has(id) && rowsF.has(id)) ops.push({ t: 'setShadow', table: 'folders', id, s: null });
    const xj = JSON.stringify(x);
    if (xj !== seen.x) ops.push({ t: 'kvPut', k: 'shadow_x', v: xj });
    // outbox keyed by (kind,target): ops the store's own delete path inserted since the
    // engine read its meta are not in seen.ob, so they are never removed here
    const nextOb = new Set();
    for (const op of (meta.outbox || [])) {
      const k = obKey(op); nextOb.add(k);
      if (!seen.ob.has(k)) ops.push({ t: 'outboxAdd', kind: op.kind, target: op.target, baseRev: Number(op.baseRev) || 0, at: Number(op.at) || Date.now() });
    }
    for (const k of seen.ob) if (!nextOb.has(k)) { const i = k.indexOf(SEP); ops.push({ t: 'outboxDel', kind: k.slice(0, i), target: k.slice(i + 1) }); }
    const cj = JSON.stringify(meta.conflicts || []);
    if (cj !== seen.conf) ops.push({ t: 'conflictsReplace', list: meta.conflicts || [] });
    const cursor = Number(meta.cursor) || 0;
    if (cursor !== seen.cursor) ops.push({ t: 'kvPut', k: 'cursor', v: String(cursor) });
    metaSeen = { n: nextN, f: nextF, p: nextP, ob: nextOb, conf: cj, x: xj, cursor };
  }

  /* engine commit (plan §7/§8): merged state AND sync meta in ONE transaction —
     the cursor is never durable without the rows it covers, nor a shadow without its
     note. obj=null: meta only. Serialised after any queued app save.
     info.extraOps (idb/mem only): side ops that must land in the same transaction
     (the one-time localStorage move writes kv.ls_moved this way). */
  const testHooks = {};
  function commit(obj, meta, info) {
    if (store.readOnly) return Promise.reject(new Error('this tab is read-only (noet is open in another tab)'));
    const run = async () => {
      await open();
      const snap = snapshot();
      const ops = [];
      if (obj) {
        // a note/folder the ENGINE removed (clean remote delete) must not become a delete
        // op: clear its shadow before diff() deletes the row (diff enqueues on the shadow)
        const keepN = new Set((obj.notes || []).map((n) => n.id)), keepF = new Set((obj.folders || []).map((f) => f.id));
        for (const id of written.notes.keys()) if (!keepN.has(id) && !(meta.notes || {})[id]) ops.push({ t: 'dropShadow', table: 'notes', id });
        for (const id of written.folders.keys()) if (!keepF.has(id) && !(meta.folders || {})[id]) ops.push({ t: 'dropShadow', table: 'folders', id });
        stateOps(obj, ops);
      }
      metaOps(meta, ops);
      if (info && info.extraOps) for (const x of info.extraOps) ops.push(x);
      await exec(ops, snap, testHooks.beforeCommit ? (payload) => testHooks.beforeCommit(payload, obj, meta) : null);
      if (obj) {
        mirror = obj;
        // obj was built from live app state: a queued save that predates the merge must
        // not re-write pre-merge copies of the notes it touched (guardRebase)
        const byId = new Map((obj.notes || []).map((n) => [n.id, n]));
        for (const id of ((info && info.touched) || [])) if (byId.has(id)) rebase.set(id, byId.get(id));
      }
    };
    clearTimeout(timer); timer = null;
    const p = flushing.then(async () => {
      if (pending) { const o = pending; await writeNow(o); if (pending === o) pending = null; }
    }).then(run);
    flushing = p.catch(() => {});
    return p;
  }
  /* notes the engine just merged: a save built from app state older than the merge
     keeps the merged copy instead of reverting it; a newer local edit wins */
  const rebase = new Map();
  function guardRebase(obj) {
    if (!rebase.size || !obj || !Array.isArray(obj.notes)) return obj;
    let notes = null;
    obj.notes.forEach((n, i) => {
      const r = n && rebase.get(n.id);
      if (!r) return;
      if (n === r || (n.updated || 0) > (r.updated || 0) || (n.updated === r.updated && n.html === r.html && n.title === r.title)) { rebase.delete(n.id); return; }
      if (!notes) notes = obj.notes.slice();
      notes[i] = r;
    });
    return notes ? Object.assign({}, obj, { notes }) : obj;
  }

  /* The pending object is dropped ONLY after its transaction commits. A failed write
     keeps it (unless a newer save replaced it) and retries with backoff; every failure is
     reported (env.onFail -> StoreHealth: Cloud.state 'err' + the reason, once per episode).
     Without a reporter it still tells the user after 3 consecutive failures. */
  let failures = 0, lastErr = null;
  function flush() {
    clearTimeout(timer); timer = null;
    flushing = flushing.then(async () => {
      if (!pending) return;
      const obj = pending;
      try {
        await writeNow(obj);
        if (pending === obj) pending = null;      // a newer save stays queued
        failures = 0;
      } catch (e) {
        failures++; lastErr = e;
        if (failures === 3 && !env.onFail) {
          try { window.__noetExtras && window.__noetExtras.UI.toast('Could not save to device storage (' + (e && e.message || e) + ') — retrying. Keep the app open.', true, 12000); } catch (x) {}
        }
        timer = setTimeout(flush, Math.min(30000, 500 * Math.pow(2, failures)));
      }
    });
    return flushing;
  }

  const store = {
    native: B.kind === 'sqlite',
    durable: true,
    kind: B.kind,
    readOnly: false,
    timings: {},
    backend: B,
    load,
    /* coalesce 300 ms; the latest object wins. Returns a promise for the flush. */
    save(obj) {
      if (store.readOnly) { if (env.onReadOnly) env.onReadOnly(); return Promise.resolve(); }
      mirror = obj;
      pending = obj;
      clearTimeout(timer);
      timer = setTimeout(flush, 300);
      return flushing;
    },
    flush,
    /* true while a save is queued or failed and not yet in the database (the "Saved" label waits on it) */
    dirty() { return !!pending; },
    /* save + flush, REJECTING when the write did not land (callers that advance a marker
       only after a durable write — the clipboard apply — must see the failure) */
    async saveDurable(obj) {
      if (store.readOnly) throw new Error('this tab is read-only (noet is open in another tab)');
      store.save(obj);
      await flush();
      if (pending === obj) throw lastErr || new Error('store write failed');
    },
    readState() { return mirror; },
    async readStateFull() { await flush(); return mirror || load(); },
    commit,
    async readMeta() { await flush(); await open(); return readMetaNow(); },
    /* side tables, serialised on the same chain as app saves and engine commits.
       iOS: raw SQL for att_local/kv (the plugin has ONE connection; two concurrent
       transactions on it fail). Web: typed ops (kvPut, kvDel, attPut, attDel). */
    execSet(set) {
      if (!set || !set.length) return Promise.resolve(0);
      if (store.readOnly && B.kind !== 'sqlite') return Promise.reject(new Error('this tab is read-only'));
      const p = flushing.then(() => open()).then(() => B.execSet(set));
      flushing = p.catch(() => {});
      return p;
    },
    testHooks
  };
  if (B.query) store.query = async (statement, values) => { await open(); return B.query(statement, values); };
  if (B.get) {
    store.kvGet = async (k) => { await open(); const r = await B.get('kv', k); return r ? r.v : null; };
    store.attGet = async (file) => { await open(); return (await B.get('att_blobs', file)) || null; };
    store.attKeys = async () => { await open(); return B.keys('att_blobs'); };
    store.isEmpty = async () => { await open(); return (await B.count('notes')) === 0 && (await B.count('folders')) === 0; };
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    // flush on background — iOS may suspend (and later kill) us right after this
    if (B.kind === 'sqlite') {
      try {
        const App = Cap.Plugins.App;
        if (App && App.addListener) App.addListener('appStateChange', (s) => { if (s && !s.isActive) flush(); });
      } catch (e) {}
    }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
    window.addEventListener('pagehide', flush);
  }
  return store;
}

/* store-failure reporting: stage 1's StoreHealth (extras), looked up at call time */
const report = {
  onFail(e) { try { const X = window.__noetExtras; if (X && X.storeFailed) X.storeFailed(e); } catch (x) {} },
  onOk() { try { const X = window.__noetExtras; if (X && X.storeOk) X.storeOk(); } catch (x) {} },
  onReadOnly() { try { const X = window.__noetExtras; if (X && X.readOnlyWrite) X.readOnlyWrite(); } catch (x) {} }
};
const atomicMeta = (s) => ({
  atomic: true,
  load: () => s.readMeta(),
  save: (m) => s.commit(null, m),
  commit: (obj, m, info) => s.commit(obj, m, info)
});

/* ------------------------------------------------------------ web boot ---- */
const LEGACY_STATE_KEYS = ['catnotes.v1', 'catnotes.v1z', 'bearlike.notes.v2'];
const LEGACY_META_KEYS = ['noet.cloud.shadow', 'noet.cloud.outbox', 'noet.cloud.rev2', 'noet.cloud.pushed', 'noet.cloud.pushedF'];
/* A kept legacy snapshot (work profiles) must migrate ONCE. The marker lives in localStorage, beside the
   snapshot and NOT in the store, so wiping or resetting the store cannot make a stale snapshot look new:
   it would push deleted or older notes back. A different snapshot (the legacy app saved again) has a new hash. */
const SNAP_MARK = 'noet.ls_moved_snap';
function snapshotHash() {
  let h = 5381, n = 0;
  for (const k of LEGACY_STATE_KEYS) {
    let v = null; try { v = localStorage.getItem(k); } catch (e) {}
    if (v == null) continue;
    n += v.length;
    for (let i = 0; i < v.length; i++) h = ((h * 33) ^ v.charCodeAt(i)) >>> 0;
  }
  return n + ':' + h.toString(36);
}
const snapshotMoved = () => { try { return localStorage.getItem(SNAP_MARK) === snapshotHash(); } catch (e) { return false; } };
const lsHas = (k) => { try { return localStorage.getItem(k) !== null; } catch (e) { return false; } };

/* the legacy web state, compression-aware (a catnotes.v1z, when present, IS the truth) */
async function legacyReadState() {
  const z = localStorage.getItem('catnotes.v1z');
  if (z && z.slice(0, 2) === 'Z1') {
    try {
      const bin = Uint8Array.from(atob(z.slice(2)), (c) => c.charCodeAt(0));
      const txt = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      return JSON.parse(txt);
    } catch (e) { console.error('noet-store: catnotes.v1z unreadable, trying the plain copy', e); }
  }
  const raw = localStorage.getItem('catnotes.v1') || localStorage.getItem('bearlike.notes.v2');
  return raw ? JSON.parse(raw) : null;      // a corrupt plain copy throws: the move fails, nothing is deleted
}

/* One-time move off localStorage (storage plan §2.5, the owner's rule R1: only the GitHub-synced
   library on server is precious; browser copies are caches, EXCEPT unsynced edits).
   personal (signed in, cloud on, the engine has run here): carry ONLY what is unsynced —
     dirty notes/folders WITH their own shadows, the outbox, conflicts, ui prefs — and
     cursor 0; the engine then rebuilds the rest from server. Shadows of notes that were not
     carried are never written: with cursor 0 a stale shadow would make the pull skip the
     row and the note would never come back.
   otherwise (work copy, or signed out): a plain copy of the whole local library, with the
     engine meta exactly as it was when there is any (so nothing re-pushes or re-forks).
   Everything lands in ONE transaction together with kv.ls_moved; the old keys are removed
   only after it completed. Any failure throws with localStorage untouched. */
async function migrate(store, opts) {
  const E = window.NoetSyncEngine;
  const signedIn = !!(opts && opts.signedIn);
  const st = (await legacyReadState()) || { notes: [], folders: [] };
  if (!Array.isArray(st.notes)) throw new Error('legacy library has no notes array');
  const lm = webSyncMeta.load();
  const cloudOn = localStorage.getItem('noet.cloud.on') === '1';
  const ui = {};
  for (const k of Object.keys(st)) if (k !== 'notes' && k !== 'folders') ui[k] = st[k];
  let obj, meta, path;
  if (signedIn && cloudOn && lm) {
    if (!E || !E.folderSig) throw new Error('sync engine not loaded');
    path = 'personal';
    const dirtyN = (n, S) => !S || S.updated == null || (n.updated || 0) !== S.updated;    // = engine dirtyN
    const dirtyF = (f, S) => !S || S.sig == null || E.folderSig(f) !== S.sig;           // = engine dirtyF
    // the clipboard note always rides along (with its shadow): it is last-writer-wins and
    // tiny, and without it extras would recreate it EMPTY before the first pull and push that
    const notes = st.notes.filter((n) => n && n.id && (n.id === 'clipboard' || dirtyN(n, lm.notes[n.id])));
    const folders = (st.folders || []).filter((f) => f && f.id && dirtyF(f, lm.folders[f.id]));
    meta = { cursor: 0, notes: {}, folders: {}, pending: {}, conflicts: lm.conflicts || [], outbox: lm.outbox || [] };
    for (const n of notes) if (lm.notes[n.id]) meta.notes[n.id] = lm.notes[n.id];
    for (const f of folders) if (lm.folders[f.id]) meta.folders[f.id] = lm.folders[f.id];
    // a local delete the engine has not queued yet (shadow, row gone, no outbox op) is an
    // UNSYNCED delete: queue it now, as the engine's prepare() would — with cursor 0 the pull
    // would otherwise bring the note back (QA D1). Server-deleted markers and the lww
    // clipboard note are not local deletes.
    const outbox = meta.outbox = meta.outbox.slice();
    const queued = (kd, id) => outbox.some((o) => o.kind === kd && o.target === id);
    const haveN = new Set(st.notes.map((n) => n && n.id)), haveF = new Set((st.folders || []).map((f) => f && f.id));
    for (const id of Object.keys(lm.notes || {})) {
      const S = lm.notes[id];
      if (haveN.has(id) || id === 'clipboard' || !S || S.deleted || queued('deleteNote', id)) continue;
      outbox.push({ kind: 'deleteNote', target: id, baseRev: Number(S.rev) || 0, at: Date.now() });
    }
    for (const id of Object.keys(lm.folders || {})) {
      const S = lm.folders[id];
      if (haveF.has(id) || !S || S.sig == null || queued('deleteFolder', id)) continue;
      outbox.push({ kind: 'deleteFolder', target: id, baseRev: Number(S.rev) || 0, at: Date.now() });
    }
    obj = Object.assign({}, ui, { notes, folders });
  } else {
    path = 'copy';
    obj = Object.assign({}, ui, { notes: st.notes, folders: st.folders || [] });
    // work profiles (freshMeta): a shadow left by some OTHER server says nothing about the local service's
    // empty DB, so carrying it would mark every note clean and nothing would push (plan section 6: no shadow, every note dirty)
    if (opts && opts.freshMeta) meta = { cursor: 0, notes: {}, folders: {}, pending: {}, conflicts: [], outbox: [] };
    else if (lm) meta = lm;
    else if (E && E.migrateLegacy && (lsHas('noet.cloud.pushed') || lsHas('noet.cloud.pushedF'))) meta = E.migrateLegacy(Object.assign(webSyncMeta.legacy(), { folders: obj.folders }));
    else meta = { cursor: 0, notes: {}, folders: {}, pending: {}, conflicts: [], outbox: [] };
  }
  const carried = { notes: obj.notes.length, folders: obj.folders.length, ops: (meta.outbox || []).length };
  const moved = { at: Date.now(), path, carried };
  await store.load();          // prime the (empty) written-view
  await store.readMeta();
  await store.commit(obj, meta, { extraOps: [{ t: 'kvPut', k: 'ls_moved', v: JSON.stringify(moved) }] });
  // work profiles keep the old keys (plan section 6: the legacy app still reads them on a step-down);
  // ls_moved in the store stops a second move, so a leftover key is inert
  if (opts && opts.keepLegacy) { try { localStorage.setItem(SNAP_MARK, snapshotHash()); } catch (e) {} }
  else for (const k of LEGACY_STATE_KEYS.concat(LEGACY_META_KEYS)) { try { localStorage.removeItem(k); } catch (e) {} }
  console.info('noet-store: moved the library off localStorage', moved);
  return moved;
}

/* a failed move/open, for StoreHealth: its wording says nothing was lost */
function moveErr(e) {
  const w = new Error((e && e.message) || String(e));
  w.name = (e && e.name) || 'Error'; w.noetMove = true; w.cause = e;
  return w;
}

/* single writer: a second tab of the same origin opens READ-ONLY. With a row store two
   writers would silently interleave (the localStorage path had the same race).
   The page holds every lock in LOCKS for its whole life.
   Resolves 'ok' | the `busy` word of the first lock another tab holds | null (no Web Locks). */
const LOCKS = [
  { name: 'noet-store', busy: 'noet' },
];
function takeLocks() {
  const L = typeof navigator !== 'undefined' && navigator.locks;
  if (!L || !L.request) return Promise.resolve(null);
  return new Promise((res) => {
    const take = (i) => L.request(LOCKS[i].name, { ifAvailable: true }, (lock) => {
      if (!lock) { res(LOCKS[i].busy); return false; }   // false: the earlier locks are given back
      if (i + 1 < LOCKS.length) return take(i + 1).then((held) => held && new Promise(() => {}));
      res('ok');
      return new Promise(() => {});   // held for the page's lifetime
    });
    take(0).catch(() => res(null));
  });
}

/* The desktop app's store: the SQLite row store, plus the side calls the web store offers for
   attachment bytes (files beside the database). kind 'idb' is what noet-extras reads as "this
   store holds attachment bytes"; native stays false because that means "this is the phone". */
function desktopStore(D) {
  const s = makeRowStore(sqlBackend(D.sqlite), report);
  const A = D.attachments, sql = s.execSet, flush = s.flush;
  let files = Promise.resolve();   // attachment writes in flight: a quit waits for them
  s.native = false;
  s.kind = 'idb';
  s.kvGet = async (k) => { const r = await s.query('SELECT v FROM kv WHERE k=?', [k]); return r.length ? r[0].v : null; };
  s.attGet = async (file) => { const blob = await A.get(file); return blob ? { file, blob, size: blob.size, type: '' } : null; };
  s.attKeys = () => A.keys();
  s.execSet = async (ops) => {
    const rest = [];
    for (const op of ops || []) {
      if (op.t === 'attPut' || op.t === 'attDel') {
        const done = files.then(() => (op.t === 'attPut' ? A.put(op.file, op.blob) : A.remove(op.file)));
        files = done.catch(() => {});
        await done;
      } else rest.push(op.t ? sqlStatements([op])[0] : op);
    }
    if (rest.length) await sql(rest);
    return (ops || []).length;
  };
  s.flush = () => Promise.all([flush(), files]);
  return s;
}

let store = legacyStore, syncMeta = webSyncMeta;
const web = native || desktop ? null : {
  mode: 'pending', readOnly: false, blocked: null, renamed: null, persisted: null, reason: '', migration: null, lastEstimate: null, error: null,
  marker: STORE_MARKER,
  boot: null, estimate: null, idb: null, legacyDiff: null, legacyCopyAtts: null, legacySeen: null
};
let readyResolve;
const ready = new Promise((r) => { readyResolve = r; });

if (native) {
  try {
    if (!Cap.Plugins || !Cap.Plugins.CapacitorSQLite) throw new Error('CapacitorSQLite plugin missing');
    store = makeRowStore(sqlBackend(Cap.Plugins.CapacitorSQLite), report);
  } catch (e) {
    // fail LOUD: silently falling back to WebView storage is exactly the loss the
    // native store exists to prevent (iOS may purge localStorage under pressure)
    console.error('noet-platform: native store unavailable —', e && e.message || e);
    store = { native: true, durable: true, kind: 'sqlite', broken: String(e && e.message || e), load: async () => { throw e; }, save: () => Promise.reject(e), flush: () => Promise.resolve(), readState: () => null, readStateFull: async () => null, timings: {} };
  }
  // native sync meta lives in the SQLite rows (store.readMeta / store.commit), atomic with
  // the state it describes. A broken store has none, so the engine refuses to start.
  syncMeta = store.commit ? atomicMeta(store) : null;
  readyResolve();
} else if (desktop) {
  // no fallback to web-view storage: if the database cannot be opened, loading fails loudly
  store = desktopStore(window.__noetDesktop);
  syncMeta = atomicMeta(store);
  readyResolve();
} else {
  const idbOk = typeof indexedDB !== 'undefined' && !!indexedDB;
  const idbStore = idbOk ? makeRowStore(idbBackend({ hooks: {} }), report) : null;
  if (idbStore) idbStore.backend.hooks = idbStore.testHooks;   // one hook object: beforeCommit + inTx
  web.idb = idbStore;
  const useLegacy = (why, err) => {
    store = legacyStore; syncMeta = webSyncMeta;
    web.mode = 'legacy'; web.reason = why; web.error = err || null;
    legacyStore.readOnly = web.readOnly;
    P.store = store; P.syncMeta = syncMeta;
  };
  const useIdb = () => {
    store = idbStore; syncMeta = atomicMeta(idbStore);
    web.mode = 'idb'; idbStore.readOnly = web.readOnly;
    P.store = store; P.syncMeta = syncMeta;
  };
  web.estimate = async () => {
    const S = navigator.storage;
    const e = { usage: null, quota: null, persisted: web.persisted, at: Date.now() };
    try { if (S && S.estimate) { const x = await S.estimate(); e.usage = x.usage; e.quota = x.quota; } } catch (x) {}
    try { if (S && S.persisted) { e.persisted = await S.persisted(); web.persisted = e.persisted; } } catch (x) {}
    web.lastEstimate = e;
    if (store) store.lastEstimate = e;
    return e;
  };
  web.legacySeen = async (sig) => { if (sig === undefined) return idbStore.kvGet('moved_from_seen'); await idbStore.execSet([{ t: 'kvPut', k: 'moved_from_seen', v: String(sig) }]); return sig; };
  /* called once by extras (after it knows whether this browser is signed in); the app's
     boot awaits `ready`. Idempotent. */
  let booting = null;
  web.boot = (opts) => {
    if (booting) return booting;
    booting = (async () => {
      try {
        const lock = await takeLocks();
        web.readOnly = lock === 'noet' || lock === 'legacy';
        web.blocked = web.readOnly ? lock : null;
        if (!idbStore) throw new Error('IndexedDB is not available in this browser');
        try { if (navigator.storage && navigator.storage.persist) web.persisted = await navigator.storage.persist(); } catch (e) {}
        let empty = await idbStore.isEmpty();
        const moved = await idbStore.kvGet('ls_moved');
        const legacy = LEGACY_STATE_KEYS.concat(LEGACY_META_KEYS).some(lsHas);
        if (empty && !moved && legacy && !snapshotMoved()) {
          if (web.readOnly) { useLegacy('read-only tab: the other tab moves the library'); }
          else {
            try { useIdb(); web.migration = await migrate(idbStore, opts); }
            catch (e) {
              console.error('noet-store: moving the library off localStorage failed — this session keeps localStorage; retried next start', e);
              useLegacy('move failed', e);
              report.onFail(moveErr(e));
            }
          }
        } else useIdb();
      } catch (e) {
        console.error('noet-store: IndexedDB unavailable — this session keeps localStorage', e);
        useLegacy('indexedDB unavailable', e);
        report.onFail(moveErr(e));
      }
      readyResolve();
      web.estimate().then((e) => { try { console.info('noet-store', web.mode, 'persisted=' + e.persisted, 'usage=' + e.usage, web.readOnly ? 'READ-ONLY' : ''); } catch (x) {} });
      return web.mode;
    })();
    return booting;
  };
  // extras normally boots the store within a few seconds; if it never does (a broken
  // bundle), boot anyway as "not signed in" (the safe full-copy path)
  setTimeout(() => { if (!booting) web.boot({ signedIn: false }); }, 15000);
}

const P = { kind, native, desktop, folder: desktop ? window.__noetDesktop.folder : null, caps, store, net: native ? nativeNet : webNet, syncMeta, ready, web,
  internals: { makeRowStore, sqlBackend, idbBackend, memBackend, planOps, sqlStatements, migrate, legacyReadState, STORE_MARKER } };
window.__noetPlatform = P;
})();
