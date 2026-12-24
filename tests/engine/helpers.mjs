/* Engine harness: real noet-sync-engine.js instances ("phone", "web") talking to a
 * REAL throwaway service (tests/service/helpers.mjs startService). The store is an
 * in-memory stand-in for the platform store with the same contract: commit(state,
 * meta) writes state FIRST, then meta — and a crash can be injected between the two. */
import { createRequire } from 'node:module';
import { TOK_A, call } from '../service/helpers.mjs';

const require = createRequire(import.meta.url);
export const Engine = require('../../source-app/noet-sync-engine.js');

const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
let clock = Date.now();
export const tick = () => ++clock;          // strictly increasing `updated` stamps

export function memStore(initial) {
  const s = { state: clone(initial || { notes: [], folders: [] }), meta: null, commits: 0, crashAt: null };
  return {
    s,
    async readState() { return clone(s.state); },
    async readMeta() { return clone(s.meta); },
    async commit(state, meta) {
      s.commits++;
      if (state && s.failState && s.failState(state, meta)) { s.failState = null; throw new Error('injected crash before state write'); }
      if (state) s.state = clone(state);
      if (s.crashAt && s.crashAt(state, meta)) { s.crashAt = null; throw new Error('injected crash between state and meta'); }
      s.meta = clone(meta);
    }
  };
}

/* one client. opts: { store, pageSize, before(method, path, body), loseResponse(method, path) } */
export function device(svc, name, opts = {}) {
  const store = opts.store || memStore();
  const events = [];
  const log = [];                           // [method, path] actually sent
  const d = {
    name, store, events, log, online: true, editing: null,
    hooks: { before: opts.before || null, loseResponse: opts.loseResponse || null }
  };
  const transport = async (method, path, body) => {
    if (!d.online) throw new TypeError('fetch failed (offline)');
    if (d.hooks.before) await d.hooks.before(method, path, body);
    log.push([method, path]);
    const r = await fetch(svc.url + path, {
      method,
      headers: Object.assign({ Authorization: 'Bearer ' + (opts.token || TOK_A) }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    let json = null;
    try { json = await r.json(); } catch (e) {}
    if (d.hooks.loseResponse && d.hooks.loseResponse(method, path)) throw new TypeError('response lost');
    return { status: r.status, json };
  };
  d.make = (extra = {}) => Engine.create(Object.assign({
    transport, store, device: name,
    lww: (id) => id === 'clipboard',
    isEditing: (id) => d.editing === id,
    onEvent: (e) => events.push(e),
    pageSize: opts.pageSize
  }, extra));
  d.eng = d.make();
  d.relaunch = (extra) => { d.eng = d.make(extra); return d.eng; };   // same durable store, fresh process
  d.sync = () => d.eng.sync();
  d.notes = () => store.s.state.notes;
  d.folders = () => store.s.state.folders;
  d.note = (id) => store.s.state.notes.find((n) => n.id === id) || null;
  d.byTitle = (re) => store.s.state.notes.filter((n) => re.test(n.title));
  d.add = (n) => { store.s.state.notes.unshift(Object.assign({ title: '', html: '', folder: null, attachments: [] }, n, { updated: tick() })); };
  d.edit = (id, patch) => {
    const n = d.note(id); if (!n) throw new Error(name + ': no note ' + id);
    Object.assign(n, patch, { updated: tick() });
  };
  d.del = (id) => { store.s.state.notes = store.s.state.notes.filter((n) => n.id !== id); };
  d.addFolder = (f) => { store.s.state.folders.push(Object.assign({ parent: null, favorite: false }, f)); };
  d.editFolder = (id, patch) => { Object.assign(store.s.state.folders.find((f) => f.id === id), patch); };
  d.delFolder = (id) => {       // same semantics as the app's deleteFolder
    const f = store.s.state.folders.find((x) => x.id === id); const parent = f.parent || null;
    store.s.state.folders = store.s.state.folders.filter((x) => x.id !== id).map((x) => (x.parent === id ? Object.assign({}, x, { parent }) : x));
    store.s.state.notes = store.s.state.notes.map((x) => (x.folder === id ? Object.assign({}, x, { folder: parent, updated: tick() }) : x));
  };
  d.count = (method, prefix) => log.filter(([m, p]) => m === method && p.startsWith(prefix)).length;
  return d;
}

/* server truth for one user: live notes/folders + raw rows */
export async function server(svc) {
  const r = await call(svc, 'GET', '/sync?since=0');
  const rows = r.json.notes;
  return {
    rev: r.json.rev,
    rows, folderRows: r.json.folders,
    note: (id) => rows.find((n) => n.id === id) || null,
    live: rows.filter((n) => !n.deleted),
    liveFolders: r.json.folders.filter((f) => !f.deleted)
  };
}

export async function put(svc, n) {
  const r = await call(svc, 'PUT', '/note', { body: Object.assign({ title: '', html: '', folder: null, attachments: [] }, n) });
  if (r.status !== 200) throw new Error('seed PUT failed ' + r.status);
  return r.json.rev;
}
