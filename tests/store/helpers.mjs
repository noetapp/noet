/* Loads source-app/noet-platform.js (or any revision of it) in a vm context, the way a
 * browser / the iOS WebView would, with fakes for exactly what it touches:
 *   - a CapacitorSQLite plugin backed by a REAL SQLite (node:sqlite, in memory) that
 *     records every executeSet() set — the iOS store's whole write surface;
 *   - a Map-backed localStorage;
 *   - no indexedDB (the IDB backend is covered in real WebKit/Chromium: tests/web/store-idb.mjs).
 * Date.now() is pinned so statement values are deterministic. */
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PLATFORM = path.join(ROOT, 'source-app', 'noet-platform.js');
export const ENGINE = path.join(ROOT, 'source-app', 'noet-sync-engine.js');
export const NOW = 1_760_000_000_000;

export const gitShow = (rev, file) => execFileSync('git', ['-C', ROOT, 'show', rev + ':' + file], { encoding: 'utf8', maxBuffer: 1 << 26 });

export function fakeSQLite() {
  const db = new DatabaseSync(':memory:');
  const plugin = {
    sets: [], failNext: null,
    async createConnection() {},
    async open() {},
    async execute({ statements, transaction }) {
      if (transaction) { db.exec('BEGIN'); try { db.exec(statements); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } }
      else db.exec(statements);
    },
    async executeSet({ set, transaction }) {
      plugin.sets.push(JSON.parse(JSON.stringify(set)));
      if (plugin.failNext) { const e = plugin.failNext; plugin.failNext = null; throw e; }
      if (transaction) db.exec('BEGIN');
      try {
        for (const s of set) db.prepare(s.statement).run(...s.values);
        if (transaction) db.exec('COMMIT');
      } catch (e) { if (transaction) db.exec('ROLLBACK'); throw e; }
    },
    async query({ statement, values }) {
      const rows = db.prepare(statement).all(...(values || [])).map((r) => Object.assign({}, r));
      return { values: [{ ios_columns: Object.keys(rows[0] || {}) }].concat(rows) };   // the iOS plugin's header row
    },
    dump() {
      const out = {};
      for (const t of ['notes', 'folders', 'ui', 'kv', 'outbox', 'conflicts', 'att_local']) out[t] = db.prepare('SELECT * FROM ' + t + ' ORDER BY 1').all().map((r) => Object.assign({}, r));
      return out;
    }
  };
  return plugin;
}

export function fakeLocalStorage(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    map: m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    key: (i) => Array.from(m.keys())[i] ?? null,
    get length() { return m.size; }
  };
}

/* opts: { src, sqlite (fakeSQLite()), localStorage, engine:true } -> { P, ctx } */
export function loadPlatform(opts = {}) {
  const src = opts.src || readFileSync(PLATFORM, 'utf8');
  const RealDate = Date;
  class FixedDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } }
  const ctx = {
    console, performance, Promise, JSON, Math, Map, Set, WeakMap, Error, Array, Object, String, Number, Uint8Array,
    Date: FixedDate,
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; },
    clearTimeout: (t) => clearTimeout(t),
    document: { addEventListener() {}, visibilityState: 'visible' },
    addEventListener() {},
    localStorage: opts.localStorage || fakeLocalStorage(),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'), btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    Blob, Response, DecompressionStream, CompressionStream
  };
  ctx.window = ctx; ctx.self = ctx;
  if (opts.sqlite) ctx.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { CapacitorSQLite: opts.sqlite } };
  vm.createContext(ctx);
  if (opts.engine) vm.runInContext(readFileSync(ENGINE, 'utf8'), ctx, { filename: 'noet-sync-engine.js' });
  vm.runInContext(src, ctx, { filename: 'noet-platform.js' });
  let P = ctx.__noetPlatform;
  return { P, ctx };
}
