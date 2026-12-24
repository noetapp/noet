'use strict';
/* The MCP program as a devsync device (NOET_AUTH=device): it pairs with a code like any other
 * device, keeps a readable copy of the library in NOET_MCP_DATA (default ~/.noet/mcp) and syncs it
 * through the relay. request() answers the same paths the noet-notes service does, so the tools in
 * index.js are the same in every mode.
 *
 *   device.json  the library key and server (0600)
 *   state.json   devsync's state: every note, folder and attachment record, in plain text
 *   files/       attachment bytes, named by devsync file id
 *
 * Several processes may share the folder (one per agent session, plus `daemon`): lock files
 * serialise the sync cycle and every change to state.json.
 */
const INLINE_NS = [
  'data-noet-',
];
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const ds = require('../source-app/noet-devsync-engine.js');

/* these three must say what source-app/noet-devsync.js says */
const SCHEMA = { collections: { notes: { fork: ['html'], editRevives: true, titleField: 'title' }, folders: {}, atts: { editRevives: true }, devices: {} } };
const FIELDS = {
  notes: { title: '', html: '', folder: null, updated: 0, archived: false, icon: null, favorite: false, fontSize: null },
  folders: { name: '', parent: null, favorite: false },
  atts: { note: '', name: 'file', type: '', size: 0, added: 0 }
};
const CLIP_ID = 'clipboard';
const fileIdOf = (attId) => ds.b64urlEncode(crypto.createHash('sha256').update('noet-att|' + attId).digest().subarray(0, 16));

const wellFormed = (s) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
function normal(coll, f, v) {
  const unset = FIELDS[coll][f];
  if (v === undefined || v === null) v = unset;
  if (typeof unset === 'boolean') return !!v;
  return typeof v === 'string' ? wellFormed(v) : v;
}
const fieldsOf = (coll, o) => Object.fromEntries(Object.keys(FIELDS[coll]).map((f) => [f, normal(coll, f, o[f])]));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const collOf = (p, coll) => (has(p.state.colls, coll) ? p.state.colls[coll] : {});
const recOf = (p, coll, id) => (has(collOf(p, coll), id) ? collOf(p, coll)[id] : undefined);
const viewOf = (coll, rec) => fieldsOf(coll, ds.recordValues(rec, SCHEMA.collections[coll]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (promise, ms) => { let t; return Promise.race([promise, new Promise((r) => { t = setTimeout(r, ms); })]).finally(() => clearTimeout(t)); };
const fail = (status, message) => Object.assign(new Error(message), { status });

/* ---------- lock files ---------- */
const held = new Set();
process.on('exit', () => { for (const f of held) fs.rmSync(f, { force: true }); });
function abandoned(file) {
  let age, owner = null;
  try { age = Date.now() - fs.statSync(file).mtimeMs; owner = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (age === undefined) return false; }
  if (age > 30000) return true;
  if (!owner || owner.host !== os.hostname()) return false;
  try { process.kill(owner.pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}
async function withLock(file, fn) {
  for (;;) {
    try { fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname() }), { flag: 'wx', mode: 0o600 }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (abandoned(file)) {
        const aside = file + '.' + process.pid;
        try { fs.renameSync(file, aside); fs.rmSync(aside, { force: true }); } catch (x) {}
      } else await sleep(20 + Math.random() * 30);
    }
  }
  held.add(file);
  const beat = setInterval(() => { try { const now = new Date(); fs.utimesSync(file, now, now); } catch (e) {} }, 5000);
  try { return await fn(); }
  finally { clearInterval(beat); held.delete(file); fs.rmSync(file, { force: true }); }
}

function writeAtomic(file, data) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

function createDevice(opts) {
  const env = (opts && opts.env) || process.env;
  const dir = env.NOET_MCP_DATA || path.join(os.homedir(), '.noet', 'mcp');
  /* where to reach the relay, when it is not the address in the pairing code (same host, a container) */
  const override = (env.NOET_RELAY_URL || '').replace(/\/+$/, '');
  const CFG = path.join(dir, 'device.json'), STATE = path.join(dir, 'state.json'), FILES = path.join(dir, 'files');
  const txLock = (fn) => withLock(path.join(dir, 'tx.lock'), fn);
  const cycleLock = (fn) => withLock(path.join(dir, 'cycle.lock'), fn);
  const readCfg = () => readJson(CFG);
  const served = new Map();   // note id -> what this process last showed the tools
  const st = { error: '', gone: false, offline: false, tooLarge: new Set() };
  let engine = null, running = null;   // running = the key + server the engine was built for
  const stamp = (cfg) => cfg.key + ' ' + (override || cfg.relayUrl);

  const init = () => { fs.mkdirSync(FILES, { recursive: true, mode: 0o700 }); };
  const load = () => { const p = readJson(STATE); if (p) p.state = ds.reviveState(p.state); return p; };
  const store = {
    async load() { return readJson(STATE); },
    async commit(p) { writeAtomic(STATE, JSON.stringify(p)); }
  };

  /* ---------- attachment files ---------- */
  function attFor(fid) {
    const p = load();
    const id = p && Object.keys(collOf(p, 'atts')).find((x) => fileIdOf(x) === fid);
    return id ? { alive: ds.isVisible(recOf(p, 'atts', id)) } : null;
  }
  /* a file id can come from another device: only devsync's own shape ever becomes a file name */
  const bytesAt = (fid) => {
    if (!/^[A-Za-z0-9_-]{22}$/.test(fid)) throw new Error('not a file id: ' + JSON.stringify(fid));
    return path.join(FILES, fid);
  };
  const files = {
    async state(fid) { const a = attFor(fid); return !a ? 'unknown' : !a.alive ? 'skip' : fs.existsSync(bytesAt(fid)) ? 'have' : 'want'; },
    async read(fid) { return attFor(fid) && fs.existsSync(bytesAt(fid)) ? new Uint8Array(fs.readFileSync(bytesAt(fid))) : null; },
    async write(fid, bytes) { writeAtomic(bytesAt(fid), bytes); },
    async referenced() {
      const p = load();
      return p ? Object.entries(collOf(p, 'atts')).filter(([, r]) => ds.isVisible(r)).map(([id]) => fileIdOf(id)) : [];
    }
  };

  /* ---------- the engine ---------- */
  function onEvent(e) {
    if (e.type === 'status' && e.state === 'idle') st.offline = false;
    if (e.type === 'status' && e.state === 'backoff') st.offline = true;
    if (e.type === 'error') { st.error = e.error; console.error('noet-mcp: sync error: ' + e.error); }
    if (e.type === 'mailboxGone') st.gone = true;
    if (e.type === 'tooLarge') st.tooLarge.add(e.id);
    if (e.type === 'fileTooLarge') console.error('noet-mcp: an attachment is too large for the sync server');
    if (e.type === 'fileError') console.error('noet-mcp: attachment ' + e.error + ' problem');
  }
  const transport = (relayUrl, keys, gate) => new ds.RelayClient({
    baseUrl: relayUrl, keys, gateToken: () => gate, mayBeAway: true,
    fetch: (u, i) => globalThis.fetch(u, Object.assign({}, i, { redirect: 'error' }))
  });
  function stop() { if (engine) engine.stop(); engine = null; running = null; }
  async function start() {
    const cfg = readCfg();
    if (!cfg) { stop(); throw fail(401, 'not paired yet: run `node index.js pair` and give it a pairing code from noet'); }
    if (engine && running === stamp(cfg)) return engine;
    stop();
    init();
    Object.assign(st, { error: '', gone: false, offline: false });
    const relayUrl = override || cfg.relayUrl;
    if (!ds.isSecureBase(relayUrl)) throw new Error('the sync server address must start with https:// (got ' + relayUrl + ')');
    const keys = await ds.deriveKeys(ds.b64urlDecode(cfg.key));
    const mine = stamp(cfg);
    let e = null;
    /* another process may have synced since, or paired with another key: then this cycle does nothing */
    const lock = (fn) => cycleLock(async () => {
      const now = readCfg();
      if (!now || stamp(now) !== mine) return;
      if (e) await e.reload();
      return fn();
    });
    e = await ds.Engine.create({ keys, transport: transport(relayUrl, keys, cfg.gate), store, files, schema: SCHEMA, lock, txLock, onEvent });
    engine = e; running = mine;
    await write((p) => {
      const rec = recOf(p, 'devices', p.device);
      return rec && ds.recordValues(rec).name === cfg.name ? [] : [{ type: rec ? 'edit' : 'create', coll: 'devices', id: p.device, fields: { name: cfg.name } }];
    });
    e.start().catch((err) => console.error('noet-mcp: sync failed: ' + err.message));
    return e;
  }
  let starting = null;
  const ready = () => starting || (starting = start().finally(() => { starting = null; }));

  /* one round with the server; bounded, so an unreachable server never hangs a tool call */
  async function sync() {
    const e = await ready();
    await within((async () => { await e.whenIdle(); st.error = ''; await e.kick(); await e.whenIdle(); })(), 10000);
  }
  function stopped() {
    if (st.gone) return 'the library key was changed on another device: pair again with the new code';
    if (st.error === 'device_limit') return 'the sync server already has as many devices as it allows: remove one in noet, then retry';
    return '';
  }

  /* ops(p) sees the latest state; what it returns is written, committed and queued for sending */
  async function write(ops) {
    let n = 0;
    await txLock(async () => {
      const p = load();
      const list = ops(p);
      n = list.length;
      if (!n) return;
      ds.applyLocalWrite(p, SCHEMA, list, Date.now());
      await store.commit(p);
    });
    if (n && engine) { await engine.reload(); engine.notifyLocalWrite(); }
    return n;
  }

  /* ---------- the service's paths ---------- */
  function snapshot() {
    const p = load();
    const atts = new Map();
    for (const [id, rec] of Object.entries(collOf(p, 'atts'))) {
      if (!ds.isVisible(rec)) continue;
      const v = viewOf('atts', rec);
      (atts.get(v.note) || atts.set(v.note, []).get(v.note)).push({ id, name: v.name, type: v.type, size: v.size, added: v.added });
    }
    served.clear();
    const notes = Object.entries(collOf(p, 'notes')).filter(([id]) => id !== CLIP_ID).map(([id, rec]) => {
      if (!ds.isVisible(rec)) return { id, deleted: true };
      const v = viewOf('notes', rec);
      const list = (atts.get(id) || []).sort((a, b) => a.added - b.added || (a.id < b.id ? -1 : 1));
      served.set(id, { fields: v, atts: list.map((a) => a.id) });
      /* "shown in the body" is not a synced field: the body says it */
      return Object.assign({ id }, v, { attachments: list.map((a) => (INLINE_NS.some((p) => v.html.includes(p + 'att="' + a.id + '"')) ? Object.assign({ inline: true }, a) : a)) });
    });
    const folders = Object.entries(collOf(p, 'folders')).map(([id, rec]) =>
      (ds.isVisible(rec) ? Object.assign({ id }, viewOf('folders', rec)) : { id, deleted: true }));
    return { ok: true, rev: 1, notes, folders };
  }

  async function putNote(body) {
    const id = String(body.id);
    const given = Object.keys(FIELDS.notes).filter((f) => body[f] !== undefined);
    const added = [];
    let seen;
    await write((p) => {
      const ops = [], rec = recOf(p, 'notes', id);
      const incoming = Object.fromEntries(given.map((f) => [f, normal('notes', f, body[f])]));
      if (!rec) ops.push({ type: 'create', coll: 'notes', id, fields: fieldsOf('notes', body) });
      else {
        if (!ds.isVisible(rec)) throw fail(409, 'that note was deleted on another device');
        /* write only what this call changed, and never over a change it has not seen */
        const now = viewOf('notes', rec), base = served.has(id) ? served.get(id).fields : now;
        const edit = {};
        for (const f of given) {
          if (f === 'updated' || incoming[f] === base[f] || incoming[f] === now[f]) continue;
          if (now[f] !== base[f]) throw fail(409, 'that note was edited on another device since you read it: read it again and retry');
          edit[f] = incoming[f];
        }
        if (Object.keys(edit).length) {
          if (incoming.updated !== undefined) edit.updated = Math.max(incoming.updated, now.updated + 1);
          ops.push({ type: 'edit', coll: 'notes', id, fields: edit });
        }
      }
      const listed = new Set();
      for (const m of body.attachments || []) {
        listed.add(String(m.id));
        const a = recOf(p, 'atts', String(m.id));
        if (!a) { ops.push({ type: 'create', coll: 'atts', id: String(m.id), fields: fieldsOf('atts', Object.assign({}, m, { note: id })) }); added.push(String(m.id)); }
      }
      /* only what this process showed and the call then dropped: one added elsewhere stays */
      if (body.attachments && served.has(id)) for (const a of served.get(id).atts) if (!listed.has(a)) ops.push({ type: 'delete', coll: 'atts', id: a });
      seen = { fields: Object.assign({}, rec ? viewOf('notes', rec) : fieldsOf('notes', body), incoming), atts: [...listed] };
      return ops;
    });
    served.set(id, seen);
    for (const a of added) if (fs.existsSync(bytesAt(fileIdOf(a)))) await engine.addFile(fileIdOf(a));
    await sync();
    if (st.tooLarge.has(id)) throw new Error('saved in this copy, but the note is too large to sync to other devices');
    return { ok: true };
  }

  async function putFolder(body) {
    const id = String(body.id);
    await write((p) => {
      const rec = recOf(p, 'folders', id);
      if (!rec) return [{ type: 'create', coll: 'folders', id, fields: fieldsOf('folders', body) }];
      const now = viewOf('folders', rec), edit = {};
      for (const f of Object.keys(FIELDS.folders)) if (body[f] !== undefined && normal('folders', f, body[f]) !== now[f]) edit[f] = normal('folders', f, body[f]);
      const ops = ds.isVisible(rec) ? [] : [{ type: 'restore', coll: 'folders', id }];
      if (Object.keys(edit).length) ops.push({ type: 'edit', coll: 'folders', id, fields: edit });
      return ops;
    });
    await sync();
    return { ok: true };
  }

  async function request(pathname, o) {
    const method = (o && o.method) || 'GET';
    const u = new URL(pathname, 'http://device');
    await ready();
    if (method === 'GET' && u.pathname === '/sync') {
      await sync();
      if (stopped()) throw new Error(stopped());
      return snapshot();
    }
    if (stopped()) throw new Error(stopped());
    if (method === 'PUT' && u.pathname === '/note') return putNote(o.body);
    if (method === 'PUT' && u.pathname === '/folder') return putFolder(o.body);
    throw new Error('not available when the MCP program is a paired device: ' + method + ' ' + u.pathname);
  }
  /* bytes first, like the service; the note that lists the attachment follows */
  async function putFile(pathname, buf) {
    await ready();
    if (stopped()) throw new Error(stopped());
    const id = new URL(pathname, 'http://device').searchParams.get('id');
    writeAtomic(bytesAt(fileIdOf(id)), buf);
    return { ok: true };
  }

  /* ---------- pairing ---------- */
  function counts() {
    const p = load();
    const live = (coll) => (p ? Object.entries(collOf(p, coll)).filter(([id, r]) => id !== CLIP_ID && ds.isVisible(r)).length : 0);
    return { notes: live('notes'), folders: live('folders'), attachments: live('atts') };
  }
  const PREVIOUS = path.join(dir, 'previous');
  async function pair(code, name) {
    let setAside = false;
    let pay;
    try { pay = await ds.decodePairing(String(code).trim()); }
    catch (e) { throw new Error('that is not a complete pairing code (check it for typos)'); }
    const relayUrl = override || String(pay.relayUrl || '').replace(/\/+$/, '');
    if (!relayUrl) throw new Error('that code does not say which server to use: set NOET_RELAY_URL');
    if (!ds.isSecureBase(relayUrl)) throw new Error('the sync server address must start with https:// (got ' + relayUrl + ')');
    let info = null;
    try { const r = await fetch(relayUrl + '/v1/info', { redirect: 'error', signal: AbortSignal.timeout(10000) }); info = r.ok ? await r.json() : null; }
    catch (e) { throw new Error('could not reach the sync server at ' + relayUrl); }
    if (!info || info.v !== 1) throw new Error(relayUrl + ' is not a sync server');
    init();
    stop();
    await cycleLock(() => txLock(async () => {
      const p = load(), key = ds.b64urlEncode(pay.key), old = readCfg();
      if (p && old && old.key === key) { ds.reset(p); await store.commit(p); }   // same library, new server
      else if (p) {
        /* another key may be another library, maybe someone else's: the copy is never sent there.
         * The new one is fetched from its devices; the old copy stays on this machine. */
        fs.rmSync(PREVIOUS, { recursive: true, force: true });
        fs.mkdirSync(PREVIOUS, { mode: 0o700 });
        fs.renameSync(STATE, path.join(PREVIOUS, 'state.json'));
        fs.renameSync(FILES, path.join(PREVIOUS, 'files'));
        fs.mkdirSync(FILES, { mode: 0o700 });
        setAside = true;
      }
      writeAtomic(CFG, JSON.stringify({ key, relayUrl: pay.relayUrl || relayUrl, name: name || 'Agents (MCP) on ' + os.hostname() }));
    }));
    await sync();
    if (stopped()) throw new Error(stopped());
    if (st.offline) throw new Error('paired, but the sync server at ' + relayUrl + ' did not answer; it will retry');
    return { relayUrl, previous: setAside ? PREVIOUS : '' };
  }
  async function unpair() {
    stop();
    if (!fs.existsSync(dir)) return;
    await cycleLock(() => txLock(async () => {
      for (const f of [CFG, STATE]) fs.rmSync(f, { force: true });
      for (const d of [FILES, PREVIOUS]) fs.rmSync(d, { recursive: true, force: true });
    }));
  }

  return {
    dir, files, request, putFile, pair, unpair, sync, counts,
    start: ready,
    paired: () => !!readCfg(),
    problem: () => stopped() || (st.offline ? 'the sync server cannot be reached' : st.error),
    async close() { const e = engine; if (!e) return; await within(e.whenIdle(), 5000); stop(); }
  };
}

module.exports = { createDevice };
