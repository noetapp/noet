/* noet-devsync — sync through devsync (our relay, or your own server). Off until the user turns it
   on, and never beside the cloud sync: a library uses one or the other. Every device keeps the whole
   library; the relay only passes encrypted changes and files along.

   The app's own store stays the truth for the screen. devsync's state sits beside it (IndexedDB
   'noet-devsync'), with a "shadow": a hash of every field as the two last agreed. reconcile() is a
   three-way merge of app, shadow and devsync state:
     app differs from shadow only      -> a local edit: written through devsync's applyLocalWrite
     devsync differs from shadow only  -> a remote edit: applied to the app, durably, then shadowed
     all three differ                  -> note text: ours is kept as a conflict copy; else ours wins
   Each step is safe to repeat, so a crash between the two stores loses nothing.

   Deleted notes stay in devsync's state (their fields survive the delete): that is the synced half of
   the Trash (noet-trash.js). */
'use strict';
(() => {
if (window.__noetDevsync) return;
const ds = window.devsync;

const CFG = 'noet.devsync.cfg';
const DB = 'noet-devsync';
const CLIP_ID = 'clipboard';
const RELAY = 'https://relay.noet.online';
/* Payment for Plus. '' = not on yet ("coming soon"). The page it names receives the sign-in address
   as #user_email= and, once the buyer confirms it, hands it to Paddle as custom_data.email (host/site/checkout.html). */
const CHECKOUT_URL = '';
const PLANS_URL = 'https://noet.online/plans.html';
const SCHEMA = { collections: { notes: { fork: ['html'], editRevives: true, titleField: 'title' }, folders: {}, atts: { editRevives: true }, devices: {}, clip: {}, echoes: {} } };
/* field -> value when unset */
const FIELDS = {
  notes: { title: '', html: '', folder: null, updated: 0, archived: false, icon: null, favorite: false, fontSize: null },
  folders: { name: '', parent: null, favorite: false },
  atts: { note: '', name: 'file', type: '', size: 0, added: 0 },
  clip: { html: '', updated: 0 }
};

const syncConfig = () => window.__NOET_SYNC_CONFIG || {};
const defaults = () => {
  const d = syncConfig().devsync || {};
  return { relayUrl: d.relayUrl || RELAY, gateUrl: d.gateUrl || '' };
};
const readCfg = () => { try { return JSON.parse(localStorage.getItem(CFG) || 'null'); } catch (e) { return null; } };
const writeCfg = (c) => { if (c) localStorage.setItem(CFG, JSON.stringify(c)); else localStorage.removeItem(CFG); };
/* 'on' | 'off' | 'unknown' (the phone, still finding out). The web marks account sync '1'. The phone
   also runs it with no flag once signed in, so there a session that is slow, expired or unreadable is
   not "off": the account pinned to this library (kv user_id, written at first sign-in) says so until
   an explicit sign-out or pause ('' in the flag). */
let pinned;   // undefined = not read yet
function account() {
  const C = (window.__noetExtras || {}).Cloud, P = window.__noetPlatform;
  if (C && C.on()) return 'on';
  let flag = null;
  try { flag = localStorage.getItem('noet.cloud.on'); } catch (e) {}
  if (flag === '1') return 'on';
  if (!(P && P.native) || flag === '') return 'off';
  if (C && C.session) return 'on';
  if (!C || (C.native && !C.authSettled) || pinned === undefined) return 'unknown';
  return pinned ? 'on' : 'off';
}
async function readPin() {
  const P = window.__noetPlatform;
  if (!(P && P.native)) return;
  try { const r = await P.store.query('SELECT v FROM kv WHERE k=?', ['user_id']); pinned = (r[0] && r[0].v) || ''; }
  catch (e) { console.warn('noet-devsync: the account could not be read', e); }   // stays unknown
}
const platform = () => window.__noetPlatform;
const extras = () => window.__noetExtras;
/* why this copy cannot offer it; '' = it can */
function unavailable() {
  const P = platform();
  if (!ds || !window.indexedDB || !navigator.locks || !window.crypto || !crypto.subtle) return 'This browser cannot run sync.';
  if (syncConfig().profile || syncConfig().workCopy) return 'Not available in this copy.';
  const a = account();
  if (a === 'on') return 'This library already syncs with your noet account, so it cannot also use device sync.';
  if (a === 'unknown') return 'Still checking your noet account. Try again in a moment.';
  return '';
}
function deviceGuess() {
  const u = navigator.userAgent;
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows PC' : /Linux/.test(u) ? 'Linux PC' : 'Computer';
  const br = platform() && platform().desktop ? '' : /Edg\//.test(u) ? 'Edge' : /Chrome\//.test(u) ? 'Chrome' : /Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : '';
  return br ? br + ' on ' + os : os;
}

/* ---------- storage ---------- */
let dbp = null;
const openDb = () => dbp || (dbp = new Promise((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => { dbp = null; rej(r.error); };
}));
async function idb(mode, fn) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', mode);
    const rq = fn(tx.objectStore('kv'));
    tx.oncomplete = () => res(rq && rq.result);
    tx.onabort = tx.onerror = () => rej(tx.error);
  });
}
const get = (k) => idb('readonly', (s) => s.get(k));
/* a parsed copy for the file store, which asks once per attachment; dropped on every write */
let peeked = null;
const putAll = (o) => { peeked = null; return idb('readwrite', (s) => { for (const k of Object.keys(o)) s.put(o[k], k); }); };
const wipe = () => { peeked = null; return idb('readwrite', (s) => s.clear()); };
const txLock = (fn) => navigator.locks.request('noet-devsync-tx', fn);
const cycleLock = (fn) => navigator.locks.request('noet-devsync-cycle', fn);
const store = {
  async load() { const s = await get('p'); return s ? JSON.parse(s) : null; },
  async commit(p) { await putAll({ p: JSON.stringify(p) }); }
};

/* ---------- records ---------- */
function hash(v) {   // cyrb53 of the JSON: equality only, never security
  const s = JSON.stringify(v === undefined ? null : v);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36) + ':' + s.length;
}
const wellFormed = (s) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
function fieldsOf(coll, o) {
  const out = {};
  for (const [f, unset] of Object.entries(FIELDS[coll])) {
    let v = o[f] === undefined || o[f] === null ? unset : o[f];
    if (typeof unset === 'boolean') v = !!v;
    if (typeof v === 'string') v = wellFormed(v);
    out[f] = v;
  }
  return out;
}
/* put a remote value on an app object, leaving unset optional fields off it */
function setField(o, f, v) {
  if (v === null && f !== 'folder' && f !== 'parent') delete o[f];
  else if (v === false && !(f in o)) return;
  else o[f] = v;
}
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const recOf = (p, coll, id) => (has(p.state.colls, coll) && has(p.state.colls[coll], id) ? p.state.colls[coll][id] : undefined);
const viewOf = (coll, rec) => fieldsOf(coll, ds.recordValues(rec, SCHEMA.collections[coll]));
const shadowOf = (fields) => Object.fromEntries(Object.entries(fields).map(([f, v]) => [f, hash(v)]));

/* The pinned Clipboard's text travels in its own collection, never as a note record: a released app
   keeps the Clipboard out of its note list, so it would take such a record for a second Clipboard
   and then delete it. A collection it does not know it only stores. Its files are ordinary `atts`
   records of note 'clipboard', which a released app leaves alone (it has no such note to sync).
   Each device writes only its own record, and the newest `updated` wins: never a fork, never a
   delete, and a device that pairs cannot overwrite a newer text just by writing after it. */
const blankHtml = (s) => !s.replace(/<\/?(br|div|p|span)\b[^>]*>/gi, '').replace(/&nbsp;/g, ' ').trim();
const bestClip = (p) => {
  let best = null;
  for (const id of Object.keys((has(p.state.colls, 'clip') && p.state.colls.clip) || {}).sort()) {
    const rec = recOf(p, 'clip', id);
    if (!ds.isVisible(rec)) continue;
    const v = viewOf('clip', rec);
    if (v.updated > 0 && (!best || v.updated > best.updated)) best = Object.assign({ id }, v);
  }
  return best;
};
/* this device's Clipboard, or a blank one when only the other devices have something for it */
function clipOf(state, p) {
  const here = state.notes.find((n) => n.id === CLIP_ID);
  if (here) return here;
  const files = Object.values((has(p.state.colls, 'atts') && p.state.colls.atts) || {}).some((r) => ds.isVisible(r) && viewOf('atts', r).note === CLIP_ID);
  return files || bestClip(p) ? { id: CLIP_ID, title: '⇄ Clipboard', html: '', folder: null, updated: 0, attachments: [] } : null;
}
/* Never touched here (a new install, or a store that lost it): nothing about it is an edit */
const untouched = (n) => !n.updated && !n.html && !(n.attachments || []).length;
/* `shadow.clip` is the hash of the text the app and devsync last agreed on */
function mergeClipText(n, p, shadow, ops) {
  let best = bestClip(p), out = n;
  const mine = wellFormed(n.html || ''), seen = shadow.clip;
  /* before the two ever agreed, an empty Clipboard is not an edit: pairing must not wipe the others */
  const local = seen === undefined ? !blankHtml(mine) : hash(mine) !== seen;
  const remote = !!best && best.html !== mine && hash(best.html) !== seen;
  if (local && (!remote || (n.updated || 0) > best.updated)) {
    if (!best || best.html !== mine) {
      /* made after seeing `best`, so it stays newer than it even when that clock runs ahead */
      const updated = Math.max(n.updated || 0, best ? best.updated + 1 : 1);
      ops.push({ type: recOf(p, 'clip', p.device) ? 'edit' : 'create', coll: 'clip', id: p.device, fields: { html: mine, updated } });
      if (updated !== n.updated) out = Object.assign({}, n, { updated });
      best = { id: p.device, html: mine, updated };
    }
    shadow.clip = hash(mine);
  } else if (best) {
    if (best.html !== mine) out = Object.assign({}, n, { html: best.html, updated: Math.max(n.updated || 0, best.updated) });
    shadow.clip = hash(best.html);
  }
  /* an overtaken text is not kept: a Clear must not leave it behind in this device's own record */
  const own = recOf(p, 'clip', p.device);
  if (own && best && best.id !== p.device && viewOf('clip', own).updated) ops.push({ type: 'edit', coll: 'clip', id: p.device, fields: { html: '', updated: 0 } });
  return out;
}

/* Three-way merge of the app's notes/folders against devsync's state. Pure but for `p` and `shadow`,
   which the caller commits together. Returns the app's next notes and folders, and the ops to write. */
/* The engine makes a "(conflict · …)" copy of any note written on two devices apart, even when both
   say the same: joining a library this device already holds (turned off and on again, or restored
   from a backup) would copy every note. Such a copy, with no files, is dropped, but only while this
   device holds the note itself with that very text, so dropping it can lose nothing (which is also
   why it is not counted by the mass-delete guard: every one has its note right here). Delete only:
   two devices editing it at once would fork the copy too. `echoes` records what was dropped, so the
   Trash leaves out those and nothing else. */
const ECHO = / \(conflict · [A-Za-z0-9_-]+ · \d{4}-\d\d-\d\d \d\d:\d\d\)$/;
const echoSig = (v) => hash([v.title, v.html]);
/* `held`: the notes of this library as this merge leaves them, each already agreed (shadowed) */
function echoCopy(p, id, v, held) {
  const base = v.title.replace(ECHO, '');
  if (base === v.title) return false;
  if (Object.values((has(p.state.colls, 'atts') && p.state.colls.atts) || {}).some((r) => ds.isVisible(r) && viewOf('atts', r).note === id)) return false;
  return held.some((n) => { if (String(n.id) === id) return false; const f = fieldsOf('notes', n); return (f.title || 'Untitled') === base && f.html === v.html; });
}
/* the mark of a copy this library dropped, and it still says what it said then */
function droppedEcho(p, id, v) {
  const m = recOf(p, 'echoes', id);
  return !!m && ds.isVisible(m) && ds.recordValues(m).sig === echoSig(v);
}
function merge(state, p, shadow, label) {
  const ops = [], touched = new Set(), newAtts = [];
  let changed = false, noteDeletes = 0, noteCount = Object.keys(shadow.notes || {}).length;

  function pass(coll, list, parentOk) {
    const S = shadow[coll] || (shadow[coll] = {});
    const apps = new Map(list.map((o) => [String(o.id), o]));
    const ids = new Set([...apps.keys(), ...Object.keys(S), ...Object.keys((has(p.state.colls, coll) && p.state.colls[coll]) || {})]);
    const gone = new Set(), added = [], next = new Map(apps);
    for (const id of ids) {
      const o = apps.get(id), rec = recOf(p, coll, id), s = has(S, id) ? S[id] : undefined;
      const alive = !!rec && ds.isVisible(rec);
      const a = o && fieldsOf(coll, o), e = alive ? viewOf(coll, rec) : undefined;
      /* alive again (restored by an older app): it is an ordinary note from here on */
      const mark = coll === 'notes' && alive ? recOf(p, 'echoes', id) : undefined;
      let unmark = !!mark && ds.isVisible(mark);
      if (coll === 'atts') {
        /* an attachment follows its note: with the note gone here, it is neither deleted nor added */
        const parent = a ? a.note : rec ? viewOf(coll, rec).note : '';
        if (!parentOk.has(parent)) { delete S[id]; continue; }
        /* its owner dropped it but another note here lists it: no delete until the last one has */
        if (!a && alive && s && s.note === hash(e.note) && listers.has(id)) continue;
      }
      if (a && !rec) {
        ops.push({ type: 'create', coll, id, fields: a }); S[id] = shadowOf(a);
        if (coll === 'atts') newAtts.push(id);
      } else if (a && alive) {
        const edit = {}, mine = shadowOf(a), theirs = shadowOf(e), seen = s || {};
        let copy = false, obj = null;
        for (const f of Object.keys(FIELDS[coll])) {
          if (mine[f] === theirs[f]) continue;
          const localChanged = mine[f] !== seen[f], remoteChanged = theirs[f] !== seen[f];
          if (localChanged && remoteChanged && coll === 'notes' && f === 'html') copy = true;
          if (remoteChanged && (!localChanged || (coll === 'notes' && f === 'html'))) {
            obj = obj || Object.assign({}, o);
            setField(obj, f, e[f]); mine[f] = theirs[f];
          } else edit[f] = a[f];
        }
        if (copy) {
          const cid = id + '-c' + hash(a.html).split(':')[0];
          if (!apps.has(cid) && !recOf(p, coll, cid)) {
            const dup = Object.assign({}, o, { id: cid, title: (a.title || 'Untitled') + ' (conflict · ' + label + ')', attachments: [] });
            added.push(dup);
            const df = fieldsOf(coll, dup);
            ops.push({ type: 'create', coll, id: cid, fields: df }); S[cid] = shadowOf(df);
          }
        }
        if (obj) { next.set(id, obj); touched.add(coll === 'atts' ? a.note : id); changed = true; }
        if (Object.keys(edit).length) ops.push({ type: 'edit', coll, id, fields: edit });
        S[id] = mine;
      } else if (a) {   // deleted elsewhere
        const mine = shadowOf(a);
        if (s && Object.keys(mine).every((f) => mine[f] === s[f])) { gone.add(id); touched.add(coll === 'atts' ? a.note : id); changed = true; delete S[id]; }
        else { ops.push({ type: 'restore', coll, id }, { type: 'edit', coll, id, fields: a }); S[id] = mine; }
      } else if (alive) {
        /* absent here, but its note changed since the two last agreed: that move is news, not a delete */
        if (s && !(coll === 'atts' && s.note !== hash(e.note))) { ops.push({ type: 'delete', coll, id }); delete S[id]; if (coll === 'notes') noteDeletes++; }
        else if (coll === 'notes' && echoCopy(p, id, e, [...apps.keys()].filter((k) => has(S, k) && !gone.has(k)).map((k) => next.get(k)))) {
          ops.push({ type: 'delete', coll, id }, { type: 'create', coll: 'echoes', id, fields: { sig: echoSig(e) } });
          unmark = false;
        } else {
          const obj = { id };
          for (const [f, v] of Object.entries(e)) setField(obj, f, v);
          added.push(obj); S[id] = shadowOf(e); touched.add(coll === 'atts' ? e.note : id); changed = true;
        }
      } else delete S[id];
      if (unmark) ops.push({ type: 'delete', coll: 'echoes', id });
    }
    if (added.length) changed = true;
    return list.filter((o) => !gone.has(String(o.id))).map((o) => next.get(String(o.id))).concat(added);
  }

  let clip = clipOf(state, p);
  if (clip && untouched(clip)) {
    delete shadow.clip;
    for (const [id, s] of Object.entries(shadow.atts || {})) if (s.note === hash(CLIP_ID)) delete shadow.atts[id];
  }
  const folders = pass('folders', state.folders || []);
  const notes = pass('notes', state.notes.filter((n) => n.id !== CLIP_ID));
  /* Several notes can list one attachment (a cleanup archives a copy of the note), but a record has one
     owner, and only the owner's entry is synced; the others stay on this device as they are.
     A record's note is NEVER moved to another lister: an older app that receives the move together with
     the old note's deletion deletes the file everywhere. So the owner is the note the record names, or
     nothing (the record is then left as it is, and deleted once no note here lists the file, or waits in
     the Trash with its deleted note). A new record takes the first unarchived lister, else the first. */
  const listers = new Map(), owner = new Map(), flat = [];
  const holders = clip ? [clip].concat(notes) : notes;   // the Clipboard's files travel like a note's
  for (const n of holders) {
    for (const m of n.attachments || []) {
      const id = String(m.id), list = listers.get(id) || listers.set(id, []).get(id);
      if (!list.length || list[list.length - 1].n !== n) list.push({ n, m });
    }
  }
  for (const [id, list] of listers) {
    const rec = recOf(p, 'atts', id);
    let o;
    if (!rec) o = list.find((x) => !x.n.archived) || list[0];
    else {
      const named = viewOf('atts', rec).note, seen = shadow.atts && has(shadow.atts, id) ? shadow.atts[id] : undefined;
      /* a move made elsewhere and not applied here yet starts from the note we last agreed on */
      o = list.find((x) => x.n.id === named) || (seen && seen.note !== hash(named) ? list.find((x) => hash(x.n.id) === seen.note) : undefined);
    }
    if (!o) continue;
    owner.set(id, o.n.id);
    flat.push(Object.assign({}, o.m, { note: o.n.id }));
  }
  const atts = pass('atts', flat, new Set(holders.map((n) => n.id)));
  const synced = new Map(atts.map((m) => [String(m.id), m]));
  const entry = (m) => { const meta = Object.assign({}, m); delete meta.note; return meta; };
  const outNotes = holders.map((n) => {
    const old = n.attachments || [], list = [], seen = new Set();
    for (const m of old) {
      const id = String(m.id);
      if (seen.has(id)) continue;   // never the same attachment twice on one note
      seen.add(id);
      const s = synced.get(id);
      if (s && s.note === n.id) list.push(entry(s));
      else if (owner.get(id) !== n.id) list.push(m);
    }
    for (const s of atts) if (s.note === n.id && !seen.has(String(s.id))) list.push(entry(s));
    if (JSON.stringify(list) === JSON.stringify(old)) return n;
    changed = true; touched.add(n.id);
    return Object.assign({}, n, { attachments: list });
  });
  /* a wiped or half-loaded store must never empty the other devices */
  const massDelete = noteDeletes > 0 && ((noteDeletes > 10 && noteDeletes > noteCount / 2) || (noteCount >= 3 && noteDeletes === noteCount)) ? noteDeletes : 0;
  const dropped = [];
  if (clip) {
    const at = holders.indexOf(clip), before = clip.attachments || [];
    let next = outNotes[at];
    if (next !== clip) {
      const kept = new Set((next.attachments || []).map((m) => m.id));
      dropped.push(...before.filter((m) => !kept.has(m.id)));
      next = Object.assign({}, next, { updated: Date.now() });   // its files changed here
    }
    outNotes[at] = mergeClipText(next, p, shadow, ops);
    if (outNotes[at].html !== next.html) touched.add(CLIP_ID);   // only new text reloads the editor
    if (outNotes[at] !== clip || !state.notes.includes(clip)) changed = true;
  }
  return { notes: outNotes, folders, ops, changed, touched, newAtts, massDelete, dropped };
}

/* ---------- files ---------- */
const fidCache = new Map();
async function fileIdOf(attId) {
  if (!fidCache.has(attId)) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('noet-att|' + attId)));
    fidCache.set(attId, ds.b64urlEncode(d.slice(0, 16)));
  }
  return fidCache.get(attId);
}
async function peek() {
  if (peeked) return peeked;
  const p = await store.load();
  if (!p) return null;
  p.state = ds.reviveState(p.state);
  const byFid = new Map();
  for (const id of Object.keys(p.state.colls.atts || {})) byFid.set(await fileIdOf(id), id);
  return (peeked = { p, byFid });
}
async function attFor(fid) {
  const k = await peek(), id = k && k.byFid.get(fid);
  if (!id) return null;
  const rec = k.p.state.colls.atts[id], v = viewOf('atts', rec);
  return { alive: ds.isVisible(rec), meta: { id, name: v.name, type: v.type, size: v.size, local: true } };
}
async function localBytes(meta) {
  const X = extras();
  const file = X && await X.Attach.readLocal(meta);
  return file ? new Uint8Array(await file.arrayBuffer()) : null;
}
const files = {
  async state(fid) {
    const a = await attFor(fid);
    if (!a) return 'unknown';
    if (!a.alive) return 'skip';
    return (await localBytes(a.meta)) ? 'have' : 'want';
  },
  async read(fid) { const a = await attFor(fid); return a ? localBytes(a.meta) : null; },
  async write(fid, bytes) {
    const a = await attFor(fid), X = extras();
    if (!a || !X) throw new Error('unknown attachment');
    const ok = await X.Attach.writeLocal(a.meta.id, a.meta.name, new File([bytes], a.meta.name, { type: a.meta.type }));
    if (!ok) throw new Error('could not store the attachment');
    markLocal(a.meta.id);
  },
  async referenced() {
    const k = await peek();
    return k ? [...k.byFid].filter(([, id]) => ds.isVisible(k.p.state.colls.atts[id])).map(([fid]) => fid) : [];
  }
};
/* bytes arrived: let the app show them */
function markLocal(attId) {
  const app = window.__noetApp, X = extras();
  if (!app || !app.state) return;
  let found = false;
  for (const n of app.state.notes) for (const m of n.attachments || []) if (m.id === attId) { m.local = true; found = true; }
  if (!found) return;
  X.Attach._thumbWait.delete(attId);
  app.setState({ notes: app.state.notes.slice() }, () => { app.persist(); X.Attach.hydrateInline(); });
}

/* The phone's attachment bytes, given up by the app's notes, go only once devsync's state agrees:
   it can be ahead of the app (a record that arrived and is not applied yet). Kept in devsync's
   database until then; losing that list leaves a file behind, never takes one. */
async function dropLater(meta) {
  await txLock(async () => {
    const list = JSON.parse((await get('drops')) || '[]');
    if (!list.some((m) => m.id === meta.id)) await putAll({ drops: JSON.stringify(list.concat([{ id: meta.id, name: meta.name }])) });
  });
  schedule();
}
async function sweep() {
  await txLock(async () => {
    const list = JSON.parse((await get('drops')) || '[]');
    if (!list.length) return;
    const p = await store.load(), app = appReady(), M = window.NoetMirror;
    if (!p || !app || !M || !M.on) return;
    p.state = ds.reviveState(p.state);
    const keep = [];
    for (const m of list) {
      if (app.state.notes.some((n) => (n.attachments || []).some((x) => x.id === m.id))) continue;   // listed again
      const rec = recOf(p, 'atts', m.id);
      if ((rec && ds.isVisible(rec)) || (await window.NoetTrash.holds(m.id).catch(() => true))) keep.push(m);
      else await M.removeLocal(m).catch((e) => { console.warn('noet-devsync: attachment not removed', e); keep.push(m); });
    }
    if (keep.length !== list.length) await putAll({ drops: JSON.stringify(keep) });
  });
}

/* ---------- the engine ---------- */
let engine = null, starting = null, timer = null, running = Promise.resolve();
const st = { error: '', full: '', gone: false, offline: false, massDelete: 0, tooLarge: new Set(), bigFiles: new Set(), syncedAt: 0 };
const toQueue = new Set();

function appReady() {
  const app = window.__noetApp, P = platform(), s = P && P.store;
  if (!app || !app.state || !Array.isArray(app.state.notes) || app.state.bootError) return null;
  if (!s || !s.durable || s.readOnly || (P.web && (P.web.readOnly || P.web.mode === 'pending'))) return null;
  if (!app.booted) return null;   // before boot() the list is empty, which must not read as "all deleted"
  return app;
}
function onEvent(e) {
  if (e.type === 'applied' && e.source === 'remote') schedule(0);
  if (e.type === 'devices') schedule(0);
  if (e.type === 'status') {
    if (e.state === 'idle') { st.error = ''; st.offline = false; st.syncedAt = Date.now(); }
    if (e.state === 'backoff') st.offline = true;
  }
  if (e.type === 'error') { st.error = e.error; if (e.error === 'gate' || e.error === 'device_limit') warn('Sync stopped. Your notes are safe on this device. Click to see what to do.'); }
  /* a full server pauses uploads and keeps cycling, so 'idle' clears st.error: kept until nothing waits */
  if (e.type === 'error' && e.status === 507 && refusal(e.error) && ours((readCfg() || {}).relayUrl || '')) { st.full = e.error; warn(refusal(e.error).split(':')[0] + '. Your notes are safe on this device. Click to see what to do.'); }
  if (e.type === 'mailboxGone') { st.gone = true; warn('Sync stopped: the key was changed on another device. Your notes are safe here. Click to enter the new code.'); }
  if (e.type === 'tooLarge') st.tooLarge.add(e.id);
  if (e.type === 'fileTooLarge') st.bigFiles.add(e.file);
  if (e.type === 'fileError') console.warn('noet-devsync: attachment ' + e.error + ' problem', e.file);
  refresh();
}
/* an engine or browser error in plain words, with what to do */
function syncError(code) {
  const m = String(code || '');
  if (/could not save to this device|quota|disk/i.test(m)) return 'this device could not save the changes that arrived. Free up space, then press Try again.';
  if (/failed to fetch|NetworkError|load failed|network|timed out|timeout/i.test(m)) return 'the sync server cannot be reached. Check your connection, then press Try again.';
  if (/auth|401|403/i.test(m)) return 'the server did not accept this device. Check the date and time are right, then press Try again. If it persists, pair this device again.';
  if (m === 'unsupported_delivery') return 'this server is too old or too new for this copy of noet. Update noet, then press Try again.';
  return 'something went wrong (' + m + '). Press Try again; if it happens again, reload noet.';
}
/* a stopped or paused sync must not be something only the sync screen knows */
let warned = '';
function warn(text) {
  const X = extras();
  if (!X || !X.UI || warned === text) return;
  warned = text;
  X.UI.toast(text, true, 15000).addEventListener('click', () => open('status'));
}
/* ---------- our server's plans ---------- */
/* Limits, plans and their messages belong to OUR relay only: never to a server someone runs. */
const ours = (relayUrl) => baseOf(relayUrl) === baseOf(RELAY) || (!!(syncConfig().devsync || {}).hosted && isDefault(relayUrl));
const checkoutUrl = () => (syncConfig().devsync || {}).checkoutUrl || CHECKOUT_URL;
/* the address the emailed code went to: only the device that typed it holds the token */
function tokenEmail(cfg) {
  const t = gateFor(cfg, cfg.relayUrl);
  if (!t) return '';
  try { return new TextDecoder().decode(ds.b64urlDecode(t.split('.')[0])); } catch (e) { return ''; }
}
/* 1 MB = 1048576 bytes, as the limits are set. The Plus file limit (95 MiB) is 99.6 million bytes,
   which is published as 100 MB. */
function size(n) {
  if (n >= 99e6 && n < 1e8) return '100 MB';
  const [unit, name] = n >= 1073741824 ? [1073741824, ' GB'] : n >= 1048576 ? [1048576, ' MB'] : n >= 1024 ? [1024, ' KB'] : [1, ' bytes'];
  return Math.round(n / unit * 10) / 10 + name;
}
/* /v1/info of the server in use: the device limit, and the file limit until a page has stated ours */
let info = null;
function readInfo(relayUrl) {
  if (info && info.url === relayUrl) return info.data;
  const mine = info = { url: relayUrl, data: null };
  relayInfo(relayUrl).then((data) => { mine.data = data; refresh(); }, () => { if (info === mine) info = null; });
  return null;
}
/* every refusal our server can give for lack of room, in words; '' = not one of them */
function refusal(code, plan) {
  const waiting = plan && plan.limits && plan.limits.waitingMaxBytes;
  return {
    person_quota: 'Sync is waiting: your ' + (waiting ? size(waiting) + ' ' : '') + 'of room for changes that have not reached all your devices is full. Open noet on your other devices so they can catch up. Your notes are safe on this device.',
    domain_quota: 'Sync is waiting: people with addresses at your company or domain share about 1 GB on the free plan, and it is full. It frees up as their devices catch up; there is nothing you need to do, and your notes are safe on this device.',
    relay_full: 'Sync is waiting: our server is full for now. Your notes are safe on this device and will be sent when there is room.',
    /* the per-library cap is as large as the per-email one and is checked first, so this is the usual "full" */
    quota: 'Sync is waiting: our server cannot take more from this library for now. ' + (waiting ? 'Up to ' + size(waiting) + ' can wait for your other devices; open noet on them so they can catch up. Your notes are safe on this device.' : 'Your notes are safe on this device. Open noet on your other devices so they can catch up.'),
    person_mailboxes: 'Sync could not start: your email already has as many libraries as it can. To use one of them, choose “Enter the pairing code” with a code from a device that has it.',
    domain_mailboxes: 'Sync could not start: people with addresses at your company or domain already have as many free libraries as they can have together. Your notes are safe on this device: join one with its pairing code, or use your own server.'
  }[code] || '';
}
/* The emailed-code token is a bearer credential of the server that issued it. It is stored with that
   server's full base address and sent nowhere else: a pasted code may name any server, and one host
   can serve several. */
const baseOf = (url) => ds.normaliseEndpoint(url) || '';
const gateFor = (cfg, relayUrl) => (cfg && cfg.gate && cfg.gateBase && cfg.gateBase === baseOf(relayUrl) ? cfg.gate : undefined);
const isDefault = (relayUrl) => baseOf(relayUrl) === baseOf(defaults().relayUrl);
function client(keys, cfg) {
  return new ds.RelayClient({ baseUrl: cfg.relayUrl, keys, gateToken: () => gateFor(readCfg(), cfg.relayUrl), mayBeAway: true });
}
async function start() {
  if (engine) return engine;
  if (starting) return starting;
  starting = (async () => {
    const cfg = readCfg();
    if (!cfg || unavailable()) return null;
    const keys = await ds.deriveKeys(ds.b64urlDecode(cfg.key));
    const e = await ds.Engine.create({ keys, transport: client(keys, cfg), store, files, schema: SCHEMA, lock: cycleLock, txLock, onEvent });
    engine = e;
    await reconcile();
    e.start().catch((err) => console.warn('noet-devsync: sync failed', err));
    return e;
  })().finally(() => { starting = null; });
  return starting;
}
function stop() { clearTimeout(timer); if (engine) engine.stop(); engine = null; st.full = ''; warned = ''; }

function schedule(ms) {
  if (!engine) return;
  clearTimeout(timer);
  timer = setTimeout(() => reconcile(), ms === undefined ? 700 : ms);
}
function reconcile() { return (running = running.then(reconcileNow).catch((e) => { console.error('noet-devsync:', e); st.error = String((e && e.message) || e); refresh(); })); }
async function reconcileNow() {
  const e = engine, cfg = readCfg();
  if (!e || !cfg || account() !== 'off' || !appReady()) return;
  let wrote = false, atts = [], dropped = [];
  await txLock(async () => {
    const p = await store.load();
    const app = appReady();
    if (!p || !app || engine !== e) return;
    p.state = ds.reviveState(p.state);
    const shadow = JSON.parse((await get('shadow')) || '{}');
    /* from here to setState there is no await: a keystroke cannot land in between */
    app.flushEditor();
    const label = (cfg.name || 'this device') + ' · ' + new Date().toISOString().slice(0, 10);
    const res = merge(app.state, p, shadow, label);
    if (res.massDelete && !st.allowDelete) { st.massDelete = res.massDelete; warn('Sync is paused: many notes disappeared from this device. Click to choose.'); return; }
    st.massDelete = 0; st.allowDelete = false;
    const me = recOf(p, 'devices', p.device);
    /* the sign-in address travels (encrypted) with the library, so any paired device can upgrade it */
    const mail = ours(cfg.relayUrl) ? tokenEmail(cfg) : '';
    const was = me ? ds.recordValues(me) : {};
    if (!me || was.name !== cfg.name || (mail && was.email !== mail)) res.ops.push({ type: me ? 'edit' : 'create', coll: 'devices', id: p.device, fields: Object.assign({ name: cfg.name || deviceGuess() }, mail ? { email: mail } : {}) });
    if (res.ops.length) { ds.applyLocalWrite(p, SCHEMA, res.ops, Date.now()); wrote = true; }
    atts = res.newAtts;
    dropped = res.dropped;
    if (res.changed) {
      const ids = new Set(res.notes.map((n) => n.id));
      const tabs = app.state.tabs.filter((t) => ids.has(t));
      const active = app.state.activeId;
      const activeId = ids.has(active) ? active : tabs[tabs.length - 1] || (res.notes[0] && res.notes[0].id) || null;
      const reload = res.touched.has(active) || active !== activeId;
      app.setState({ notes: res.notes, folders: res.folders, tabs, activeId }, () => {
        if (reload) { app._loaded = null; app.loadEditor(true); }
        else if (extras()) extras().Attach.hydrateInline();
        app.persist();
      });
      app.persist();
      const s = platform().store;
      /* a newer save may queue behind this one: it carries these changes too */
      for (let i = 0; i < 5 && (i === 0 || s.dirty()); i++) await s.flush();
      if (s.dirty()) throw new Error('could not save to this device');
    }
    await putAll({ p: JSON.stringify(p), shadow: JSON.stringify(shadow) });
  });
  if (engine !== e) return;
  /* a file removed from the Clipboard elsewhere goes from here too (not under the lock: it reads devsync) */
  for (const m of dropped) await extras().Attach.dropBytes(CLIP_ID, m);
  for (const id of atts) toQueue.add(id);
  for (const id of [...toQueue]) {
    const fid = await fileIdOf(id);
    if (!(await files.read(fid))) continue;   // bytes not here (yet): the other device will ask for them
    await e.addFile(fid);
    toQueue.delete(id);
  }
  if (wrote) e.notifyLocalWrite();
  await sweep();
  refresh();
}

/* ---------- the emailed code (our relay only) ---------- */
const gateUrl = (relayUrl) => (isDefault(relayUrl) && defaults().gateUrl) || relayUrl.replace(/\/+$/, '') + '/pin-login.php';
async function relayInfo(relayUrl) {
  if (!ds.isSecureBase(relayUrl)) throw new Error('The server address must start with https://');
  let r;
  try { r = await fetch(relayUrl.replace(/\/+$/, '') + '/v1/info', { cache: 'no-store' }); } catch (e) { throw new Error('Could not reach the sync server. Check your connection and try again.'); }
  const j = r.ok ? await r.json().catch(() => null) : null;
  if (!j || j.v !== 1) throw new Error('That address is not a sync server.');
  return j;
}
async function pin(relayUrl, fields) {
  let r, j;
  try {
    r = await fetch(gateUrl(relayUrl), { method: 'POST', headers: { 'X-Noet-Pin': '1' }, body: new URLSearchParams(fields) });
    j = await r.json();
  } catch (e) { throw new Error('Could not reach the sign-in service. Your notes are safe on this device. Check your connection and try again.'); }
  if (!j.ok) throw new Error(j.error || 'That did not work. Check what you typed, or go Back and ask for a new code.');
  return j;
}

/* ---------- turning it on and off ---------- */
/* the sample notes of a new install are not the user's: they must not become duplicates */
function dropSamples() {
  const app = window.__noetApp, seed = window.NoetSeed || [];
  const sample = (n) => { const i = Number((/^n(\d)$/.exec(n.id) || [])[1]) - 1; return !!seed[i] && n.title === seed[i].t && n.html === seed[i].h && !(n.attachments || []).length; };
  const notes = app.state.notes.filter((n) => !sample(n));
  if (notes.length === app.state.notes.length) return;
  const used = new Set();
  for (const n of notes) for (let f = n.folder; f && !used.has(f); f = (app.state.folders.find((x) => x.id === f) || {}).parent) used.add(f);
  const folders = app.state.folders.filter((f) => !/^f[123]$/.test(f.id) || used.has(f.id));
  const activeId = notes[0] ? notes[0].id : null;
  app.setState({ notes, folders, activeId, tabs: activeId ? [activeId] : [] }, () => { app._loaded = null; app.loadEditor(true); app.persist(); });
}
async function save(cfg) {
  stop();
  writeCfg(cfg);
  Object.assign(st, { error: '', gone: false, offline: false, massDelete: 0 });
  await start();
}
async function createLibrary({ relayUrl, gate, own, name }) {
  const why = unavailable(); if (why) throw new Error(why);
  if (!appReady()) throw new Error('noet is still loading. Try again in a moment.');
  await txLock(wipe);
  const key = ds.b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  await save({ key, relayUrl: relayUrl.replace(/\/+$/, ''), gate, gateBase: gate ? baseOf(relayUrl) : undefined, own: !!own, name: name || deviceGuess() });
}
/* what a code would connect to, without contacting it */
async function inspect(code) {
  let pay;
  try { pay = await ds.decodePairing(code); }
  catch (e) { throw new Error(e.reason === 'checksum' || e.reason === 'alphabet' ? 'That code has a typo. Check it and try again.' : 'That is not a complete pairing code.'); }
  if (!pay.relayUrl) throw new Error('That code does not say which server to use.');
  return { pay, host: baseOf(pay.relayUrl).replace(/^[a-z]+:\/\//, ''), custom: !isDefault(pay.relayUrl) };
}
/* `confirmHost`: the server the user was shown and agreed to share this device's notes through */
async function join(code, name, { confirmHost } = {}) {
  const why = unavailable(); if (why) throw new Error(why);
  if (!appReady()) throw new Error('noet is still loading. Try again in a moment.');
  const { pay, host } = await inspect(code);
  if (confirmHost !== host) throw new Error('Not connected: confirm the server ' + host + ' first.');
  await relayInfo(pay.relayUrl);
  const old = readCfg();
  stop();
  await txLock(async () => {
    const p = await store.load();
    if (p) { ds.reset(p); await store.commit(p); }   // a changed key: same records, new mailbox
    else await wipe();
  });
  const fresh = !old;
  if (fresh) dropSamples();
  const gate = gateFor(old, pay.relayUrl);
  await save({ key: ds.b64urlEncode(pay.key), relayUrl: pay.relayUrl, gate, gateBase: gate ? baseOf(pay.relayUrl) : undefined, own: !isDefault(pay.relayUrl), name: name || (old && old.name) || deviceGuess() });
}
async function turnOff() {
  /* the synced Trash goes with devsync's state: keep a copy here first */
  await window.NoetTrash.keep((await syncTrash()).notes);
  stop();
  writeCfg(null);
  await txLock(wipe);
  refresh();
}
async function changeKey() {
  const e = await start(), cfg = readCfg();
  const key = ds.b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const keys = await ds.deriveKeys(ds.b64urlDecode(key));
  await e.rotate({ keys, transports: [{ id: 'relay', transport: client(keys, cfg) }], persistKeys: async () => writeCfg(Object.assign({}, readCfg(), { key })) });
  stop();
  await start();
}
async function code() {
  const cfg = readCfg();
  return ds.encodePairing({ key: ds.b64urlDecode(cfg.key), relayUrl: cfg.relayUrl });
}

/* ---------- Trash ---------- */
/* the synced half of the Trash (noet-trash.js lists it with this device's own copies): the deleted
   notes devsync still holds the fields of, and the ones emptied by Delete forever */
async function syncTrash({ settle = true } = {}) {
  if (settle && engine) await reconcile();   // a delete made here is in devsync before its state is read
  const out = { notes: [], emptied: new Map() };
  const p = await store.load();
  if (!p) return out;
  p.state = ds.reviveState(p.state);
  const files = new Map();
  for (const [id, rec] of Object.entries(p.state.colls.atts || {})) {
    if (!ds.isVisible(rec)) continue;
    const { note, ...meta } = viewOf('atts', rec);
    (files.get(note) || files.set(note, []).get(note)).push(Object.assign({ id, local: true }, meta));
  }
  for (const [id, rec] of Object.entries(p.state.colls.notes || {})) {
    if (ds.isVisible(rec)) continue;
    const v = viewOf('notes', rec);
    if (!v.title && !v.html) { if (engine) out.emptied.set(id, v.updated); continue; }
    if (droppedEcho(p, id, v)) continue;
    const n = { id };
    for (const [f, x] of Object.entries(v)) setField(n, f, x);
    n.attachments = files.get(id) || [];
    out.notes.push(n);
  }
  return out;
}
/* the note a synced attachment record belongs to. devsync's state can be ahead of the app (a note
   restored elsewhere and not applied here yet), so a reader of bytes asks this, not only the app */
async function ownerOf(attId) {
  const p = await store.load();
  if (!p) return null;
  p.state = ds.reviveState(p.state);
  const rec = recOf(p, 'atts', attId);
  return rec && ds.isVisible(rec) ? viewOf('atts', rec).note : null;
}
/* local edits made to devsync's state have been written: tell the engine */
async function settle() {
  await reconcile();
  if (engine) engine.notifyLocalWrite();
}
/* blank the text first: a delete alone keeps the fields */
async function forget(ids) {
  if (engine) await reconcile();
  await txLock(async () => {
    const p = await store.load();
    if (!p) return;
    p.state = ds.reviveState(p.state);
    const app = window.__noetApp, here = new Set(((app && app.state.notes) || []).map((n) => n.id));
    const ops = [];
    for (const id of ids) {
      if (here.has(id) || !recOf(p, 'notes', id)) continue;
      ops.push({ type: 'edit', coll: 'notes', id, fields: { title: '', html: '' } }, { type: 'delete', coll: 'notes', id });
    }
    if (!ops.length) return;
    ds.applyLocalWrite(p, SCHEMA, ops, Date.now());
    await store.commit(p);
  });
  await settle();
}
const trash = async () => (await window.NoetTrash.list()).map((i) => Object.assign({}, i.note, { id: i.id }));
const restore = (id) => window.NoetTrash.restore(id);
const deleteForever = (id) => window.NoetTrash.forever([id]);

/* ---------- status ---------- */
async function status() {
  const cfg = readCfg();
  if (!cfg) return { on: false, why: unavailable() };
  const p = await store.load();
  const names = {};
  let email = tokenEmail(cfg);
  if (p) { p.state = ds.reviveState(p.state); for (const [id, r] of Object.entries(p.state.colls.devices || {})) { const v = ds.recordValues(r); names[id] = v.name; email = email || v.email || ''; } }
  let plan = null;
  if (ours(cfg.relayUrl)) {
    const server = readInfo(cfg.relayUrl);
    plan = { limits: (engine && engine.limits('relay')) || null, fileMaxBytes: 0, maxDevices: (server && server.maxDevices) || 0, email };
    plan.fileMaxBytes = (plan.limits || server || {}).fileMaxBytes || 0;
  }
  let listed = engine ? engine.devicesOf('relay') : [];
  /* a device refused for being one too many may still see the list, and make room */
  if (st.error === 'device_limit' && engine && !listed.length) listed = await engine.listDevices().catch(() => []);
  const others = listed.filter((d) => !p || d.device !== p.device).map((d) => ({ id: d.device, name: names[d.device] || 'New device', pending: d.pending, seenAt: d.seenAt }));
  /* a server that keeps the library (your own) has no device list: the library itself says who has joined */
  if (!listed.length && p) for (const id of Object.keys(names)) if (id !== p.device && names[id]) others.push({ id, name: names[id], unlisted: true });
  const unlisted = others.some((d) => d.unlisted);
  const unsent = engine ? engine.pending.changes + engine.pendingFor('relay') : 0;
  const waiting = others.filter((d) => d.pending > 0);
  if (st.full && engine && !engine.pending.changes && !unsent && !engine.pendingFiles('relay').length) { st.full = ''; warned = ''; }
  const full = plan ? refusal(st.full || st.error, plan) : '';
  let line, tone = 'busy';
  if (st.massDelete) { line = 'Paused: ' + st.massDelete + ' notes disappeared from this device. Nothing has been deleted elsewhere. Choose what to do.'; tone = 'err'; }
  else if (account() === 'on') { line = 'Paused: this library now syncs with your noet account. Your notes are safe. Press Turn off to end device sync here.'; tone = 'err'; }
  else if (st.gone) { line = 'The key was changed on another device. Your notes are safe here. Enter the new code.'; tone = 'err'; }
  else if (st.error === 'gate') { line = 'Sign in again with your email. Your notes are safe on this device.'; tone = 'err'; }
  else if (st.error === 'device_limit') { line = 'This library already has ' + (plan && plan.maxDevices ? plan.maxDevices + ' devices, the most it can have.' : 'as many devices as it allows.') + ' Your notes are safe here. Remove a device you no longer use.'; tone = 'err'; }
  else if (full) { line = full; tone = 'err'; }
  else if (st.error) { line = 'Sync stopped. Your notes are safe on this device, but ' + syncError(st.error); tone = 'err'; }
  else if (st.offline) line = 'Saved here. Will send when the server can be reached.';
  else if (!others.length) line = 'Saved here. Add a device to start syncing.';
  else if (unsent) line = 'Saved here. Sending…';
  else if (waiting.length) line = 'Sent. Waiting for ' + waiting.map((d) => d.name).join(', ') + '.';
  else { line = unlisted ? 'Sent to your server.' : 'On all devices.'; tone = 'ok'; }
  const titles = (ids) => [...ids].map((id) => { if (p && recOf(p, 'clip', id)) return 'the Clipboard'; const r = p && recOf(p, 'notes', id); return (r && viewOf('notes', r).title) || 'Untitled'; });
  return { on: true, line, tone, others, device: p && p.device, name: cfg.name, gone: st.gone, error: st.error, massDelete: st.massDelete, tooLarge: titles(st.tooLarge), tooLargeNotes: [...st.tooLarge].map((id) => ({ id, title: titles([id])[0] })), bigFiles: st.bigFiles.size, plan, refused: full, syncedAt: st.syncedAt };
}

/* ---------- screens ---------- */
const view = { el: null, name: '', data: {}, busy: false, stream: null, scan: null };
const h = (tag, props, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) { if (k.startsWith('on')) e[k] = v; else e.setAttribute(k, v); }
  for (const k of kids) if (k) e.append(k);
  return e;
};
function css() {
  if (document.getElementById('__dv-css')) return;
  document.head.append(h('style', { id: '__dv-css' },
    '#__dv{position:fixed;inset:0;z-index:115;display:flex;overflow-y:auto;padding:24px 16px;box-sizing:border-box;background:var(--scrim,rgba(8,8,14,.7));}' +
    '#__dv *{box-sizing:border-box}#__dv .card{margin:auto;width:min(460px,100%);padding:24px;border-radius:18px;background:var(--sheet-bg,#1e1e2e);color:var(--text,#cdd6f4);border:1px solid var(--line-2,rgba(205,214,244,.11));font:14px/1.5 var(--appfont,system-ui,sans-serif)}' +
    '#__dv h3{margin:0 0 8px;font-size:21px;font-family:var(--serif,Georgia,serif)}#__dv p{margin:8px 0;color:var(--mute,#82869e)}' +
    '#__dv input,#__dv textarea{width:100%;margin:6px 0;padding:10px 12px;border-radius:10px;border:1px solid var(--line-2,rgba(205,214,244,.2));background:transparent;color:inherit;font:inherit;font-size:16px}' +
    '#__dv button{min-height:40px;margin:6px 8px 0 0;padding:8px 14px;border-radius:10px;border:1px solid var(--line-2,rgba(205,214,244,.2));background:transparent;color:inherit;font:inherit;cursor:pointer}' +
    '#__dv button.go{background:var(--primary-bg,#cba6f7);border-color:transparent;color:var(--primary-fg,#1e1e2e);font-weight:600}#__dv button[disabled]{opacity:.5}' +
    '#__dv .qr{display:block;width:240px;max-width:100%;margin:10px auto;background:#fff;border-radius:8px}#__dv .code{font:12px/1.7 ui-monospace,Menlo,monospace;word-break:break-all;user-select:all}' +
    '#__dv .row{display:flex;align-items:center;gap:8px;border-top:1px solid var(--line-2,rgba(205,214,244,.11));padding:6px 0}#__dv .row span{flex:1;min-width:0;overflow-wrap:anywhere}' +
    '#__dv a{color:inherit;text-decoration:underline}#__dv .plan{margin-top:12px;border-top:1px solid var(--line-2,rgba(205,214,244,.11))}' +
    '#__dv .err{color:var(--err,#f38ba8)}#__dv video{width:100%;border-radius:10px;margin-top:8px}#__dv details{margin-top:12px}'));
}
function stopScan() {
  clearTimeout(view.scan);
  if (view.stream) view.stream.getTracks().forEach((t) => t.stop());
  view.stream = null;
}
function close() { stopScan(); if (view.el) view.el.remove(); view.el = null; view.name = ''; }
function open(name) {
  css();
  if (!view.el) {
    view.el = h('div', { id: '__dv', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Device sync' });
    view.el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    document.body.append(view.el);
  }
  view.el.setAttribute('aria-label', name === 'trash' ? 'Trash' : 'Device sync');
  go(name || (readCfg() ? 'status' : 'intro'));
}
function go(name, data) { stopScan(); view.name = name; view.data = data || {}; render(); }
function refresh() {
  if (view.el && (view.name === 'status' || view.name === 'show')) render();
  clearTimeout(summaryTimer);
  summaryTimer = setTimeout(summarize, 200);
}
/* what the Clipboard card says while device sync is on: it draws at once, so this is kept ready */
let summed = null, summaryTimer = null;
async function summarize() {
  try { summed = readCfg() ? await status() : null; } catch (e) { console.warn('noet-devsync: status', e); }
  const X = extras();
  if (X && X.UI) X.UI.render();
}
function summary() {
  if (!readCfg() || unavailable()) return { on: false };
  return { on: true, tone: (summed && summed.on && summed.tone) || 'busy', line: (summed && summed.line) || '', others: summed && summed.others ? summed.others.length : 0 };
}
function loadScript(src) {
  return new Promise((res, rej) => document.head.append(h('script', { src, onload: res, onerror: () => rej(new Error('Could not load the scanner. Paste or type the code instead.')) })));
}
async function scan(video, done) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('No camera here. Paste or type the code instead.');
  if (!window.jsQR) await loadScript('./noet-qr-read.js');
  try { view.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
  catch (e) { throw new Error('The camera is not available. Paste or type the code instead.'); }
  video.srcObject = view.stream; video.hidden = false;
  await video.play();
  const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true });
  const tick = () => {
    if (!view.stream) return;
    if (video.videoWidth) {
      c.width = video.videoWidth; c.height = video.videoHeight;
      g.drawImage(video, 0, 0);
      const hit = window.jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      if (hit && hit.data) { stopScan(); video.hidden = true; done(hit.data); return; }
    }
    view.scan = setTimeout(tick, 200);
  };
  tick();
}
let renderSeq = 0;
async function render() {
  const seq = ++renderSeq, name = view.name, d = view.data;
  const card = h('div', { class: 'card' });
  const err = h('p', { class: 'err', role: 'alert' }, d.error || '');
  const btn = (label, fn, cls, id) => h('button', Object.assign({ type: 'button', onclick: async (ev) => {
    const b = ev.currentTarget; b.disabled = true; err.textContent = '';
    try { await fn(); } catch (e) { const m = (e && e.message) || String(e); err.textContent = /failed to fetch|NetworkError|load failed/i.test(m) ? 'Could not reach the server. Your notes are safe on this device. Check your connection and try again.' : m; }
    b.disabled = false;
  } }, cls ? { class: cls } : {}, id ? { 'data-dv': id } : {}), label);
  const input = (id, props) => h('input', Object.assign({ 'data-dv': id, autocomplete: 'off' }, props));
  const add = (...k) => card.append(...k.filter(Boolean));
  const title = (t) => add(h('h3', {}, t));
  const para = (t) => add(h('p', {}, t));

  const why = unavailable();
  if (why && !readCfg() && name !== 'trash') { title('Sync with my other devices'); para(why); add(btn('Close', close)); }
  else if (name === 'intro') {
    title('Sync with my other devices');
    /* what the server keeps, and for how long, is ours to promise only for our own */
    const passedOn = (mine) => 'Every device keeps its own copy of your notes, so noet works with no connection. Changes are encrypted on your device and passed on by '
      + (mine ? 'your server, which cannot read them. How long it keeps them is set on that server.'
        : 'our server, which cannot read them and keeps them 30 days at most. If you use your own server instead (under Advanced below), they go there, and that server sets how long it keeps them.');
    /* with nothing typed the server is this copy's default, which on a self-hosted copy is not ours */
    const how = h('p', { 'data-dv': 'how' }, passedOn(!ours(defaults().relayUrl)));
    add(how);
    para('If you lose every device, we cannot bring your notes back. Keep backups.');
    const own = input('server', { type: 'url', placeholder: 'https://my-server.example' });
    own.oninput = () => { how.textContent = passedOn(!ours(own.value.trim() || defaults().relayUrl)); };
    add(btn('Turn on sync', async () => {
      const url = own.value.trim() || defaults().relayUrl;
      const info = await relayInfo(url);
      if (info.requireGate) go('email', { relayUrl: url, own: !!own.value.trim() });
      else { await createLibrary({ relayUrl: url, own: !!own.value.trim() }); go('show'); }
    }, 'go', 'on'), btn('I already use noet', () => go('join'), '', 'join'), btn('Not now', close));
    add(h('details', {}, h('summary', {}, 'Advanced: use my own server'), own), err);
  } else if (name === 'email') {
    title('Your email');
    para('We send one 6-digit code to create your library. Your other devices will not need it.');
    const mail = input('email', { type: 'email', placeholder: 'you@example.com' });
    add(mail, btn('Send code', async () => {
      await pin(d.relayUrl, { action: 'request', email: mail.value.trim() });
      go('code', Object.assign({}, d, { email: mail.value.trim() }));
    }, 'go', 'send'), btn('Back', () => go(readCfg() ? 'status' : 'intro')), err);
  } else if (name === 'code') {
    title('Enter the code');
    para('Sent to ' + d.email + '.');
    const num = input('pin', { inputmode: 'numeric', maxlength: '8', placeholder: '123456' });
    add(num, btn('Continue', async () => {
      const j = await pin(d.relayUrl, { action: 'verify', email: d.email, pin: num.value.trim() });
      if (readCfg()) { await save(Object.assign({}, readCfg(), { gate: j.token, gateBase: baseOf(d.relayUrl) })); go('status'); }
      else { await createLibrary({ relayUrl: d.relayUrl, gate: j.token, own: d.own }); go('show'); }
    }, 'go', 'verify'), btn('Back', () => go('email', d)), err);
  } else if (name === 'join') {
    title('Enter the pairing code');
    para('On your other device open Settings, then Sync with my other devices, and choose Add a device. Scan the square, or paste or type the code.');
    const box = h('textarea', { 'data-dv': 'paircode', rows: '4', spellcheck: 'false', autocapitalize: 'characters' });
    const video = h('video', { playsinline: '', muted: '' }); video.hidden = true;
    const connect = async () => { const to = await inspect(box.value); go('confirm', { code: box.value, host: to.host, custom: to.custom }); };
    add(box, btn('Connect', connect, 'go', 'connect'),
      btn('Scan with camera', () => scan(video, async (text) => { box.value = text; try { await connect(); } catch (e) { err.textContent = e.message; } }), '', 'scan'),
      btn('Back', () => go(readCfg() ? 'status' : 'intro')), video, err);
  } else if (name === 'confirm') {
    title('Share notes with this library?');
    add(h('p', { 'data-dv': 'host' }, 'Server: ' + d.host));
    if (d.custom) add(h('p', { class: 'err', 'data-dv': 'custom' }, 'Warning: this is not the usual noet sync server. Continue only if it is yours, or you trust whoever gave you the code.'));
    para('Only use a code from your own device. Whoever made this code can read what you put in that library, including the notes already here.');
    add(btn('Share and connect', async () => { await join(d.code, '', { confirmHost: d.host }); go('status'); }, 'go', 'agree'), btn('Cancel', () => go('join')), err);
  } else if (name === 'show') {
    const text = await code();
    const s = await status();
    title('Add a device');
    if (s.refused) add(h('p', { class: 'err', 'data-dv': 'refused' }, s.refused));
    para('On the other device, install or open noet, choose “I already use noet”, and scan this. Both devices need to stay open until your notes arrive. Anyone with this code can read your notes, so keep it private.');
    if (window.qrcode) {
      const q = window.qrcode(0, 'M'); q.addData(text, 'Alphanumeric'); q.make();
      add(h('img', { class: 'qr', alt: 'Pairing code as a QR square', src: q.createDataURL(6, 24) }));
    }
    const shown = h('p', { class: 'code', 'data-dv': 'thecode' }, text);
    add(shown, btn(d.copied ? 'Copied' : 'Copy code', async () => {
      try { await navigator.clipboard.writeText(text); }
      catch (e) {
        getSelection().selectAllChildren(shown);
        if (!document.execCommand('copy')) throw new Error('Could not copy. The code is selected: copy it from the keyboard.');
      }
      go('show', { copied: true });
    }, '', 'copycode'));
    para(s.others.length ? 'Connected: ' + s.others.map((o) => o.name).join(', ') : 'Waiting for the other device…');
    add(btn('Done', () => go('status'), 'go', 'done'), err);
  } else if (name === 'trash') {
    title('Trash');
    const list = await window.NoetTrash.list();
    para(list.length ? 'Deleted notes stay here, with their files, until you delete them forever.' : 'Nothing here.');
    for (const { id, note } of list) {
      const files = (note.attachments || []).length;
      add(h('div', { class: 'row' }, h('span', {}, (note.title || 'Untitled') + (files ? ' · ' + files + (files === 1 ? ' file' : ' files') : '')),
        btn('Restore', async () => { await window.NoetTrash.restore(id); render(); }, '', 'restore'),
        btn(d.sure === id ? 'Really delete' : 'Delete forever', async () => { if (d.sure !== id) return go('trash', { sure: id }); await window.NoetTrash.forever([id]); go('trash'); }, '', 'forever')));
    }
    if (list.length) add(btn(d.sure === '*' ? 'Really delete all' : 'Empty Trash', async () => { if (d.sure !== '*') return go('trash', { sure: '*' }); await window.NoetTrash.empty(); go('trash'); }, '', 'empty'));
    add(readCfg() ? btn('Back', () => go('status')) : btn('Close', close, '', 'close'), err);
  } else {
    const s = await status();
    if (!s.on) return go('intro');
    title('Device sync');
    add(h('p', { 'data-dv': 'line', 'data-tone': s.tone }, s.line));
    if (s.massDelete) add(btn('Bring them back', async () => { await txLock(() => putAll({ shadow: '{}' })); st.massDelete = 0; await reconcile(); render(); }, 'go'),
      btn('Delete them on every device', async () => { st.allowDelete = true; await reconcile(); render(); }));
    if (s.gone) add(btn('Enter the new code', () => go('join'), 'go'));
    if (s.error === 'gate') add(btn('Sign in', () => go('email', { relayUrl: readCfg().relayUrl }), 'go'));
    else if (s.error && !s.gone && !s.massDelete && !s.refused && s.error !== 'device_limit') add(btn('Try again', async () => { st.error = ''; await reconcile(); if (engine) await engine.kick(); else await start(); render(); }, 'go', 'retry'));
    for (const o of s.others) {
      add(h('div', { class: 'row' }, h('span', {}, o.name + (o.unlisted ? '' : o.pending ? ' · waiting' : ' · up to date')),
        !o.unlisted && btn('Remove', () => go('status', { sure: 'rm:' + o.id }), '', 'remove')));
      if (d.sure === 'rm:' + o.id) {
        const drop = async () => { const en = await start(); await en.removeDevice(o.id); await en.kick(); };
        /* removal is bookkeeping: the device still holds the library key */
        add(h('p', { class: 'err', 'data-dv': 'rmwarn' }, 'Removing ' + o.name + ' only frees its slot. It still has the key to your library and can join again. If it is lost or stolen, change the key as well; your other devices will then need the new code.'),
          btn('Just remove it', async () => { await drop(); go('status'); }, '', 'remove-only'),
          btn('Remove and change the key', async () => { await drop(); await changeKey(); go('show'); }, 'go', 'remove-rotate'),
          btn('Cancel', () => go('status'), '', 'remove-cancel'));
      }
    }
    if (s.tooLarge.length) {
      para('Too large to sync. These are safe on this device; split them into smaller notes to sync them:');
      for (const t of s.tooLargeNotes) add(h('div', { class: 'row' }, h('span', {}, t.title), btn('Open note', () => { close(); window.__noetApp.openNote(t.id); }, '', 'open-note')));
    }
    if (s.bigFiles) para(s.bigFiles + ' file(s) over the ' + (s.plan && s.plan.fileMaxBytes ? size(s.plan.fileMaxBytes) : 'size') + ' limit stay on this device only. They are safe here; copy them to your other devices another way.');
    const nm = input('name', { value: s.name || '', 'aria-label': 'Name of this device' });
    nm.onchange = () => { writeCfg(Object.assign({}, readCfg(), { name: nm.value.trim() || deviceGuess() })); schedule(0); };
    add(h('p', {}, 'This device is called'), nm,
      btn('Add a device', () => go('show'), 'go', 'add'),
      btn('Sync now', async () => { await reconcile(); if (engine) await engine.kick(); else await start(); render(); }, '', 'syncnow'),
      btn('Trash', () => go('trash'), '', 'trash'),
      btn(d.sure === 'key' ? 'Really change the key' : 'Change key', async () => {
        if (d.sure !== 'key') return go('status', { sure: 'key' });
        await changeKey(); go('show');
      }, '', 'rotate'),
      btn(d.sure === 'off' ? 'Really turn off' : 'Turn off', async () => { if (d.sure !== 'off') return go('status', { sure: 'off' }); await turnOff(); close(); }, '', 'off'),
      btn('Close', close, '', 'close'));
    if (s.plan && s.plan.limits) add(planBlock(s.plan, btn));
    if (d.sure === 'key') para('Every other device stops syncing until it is given the new code. Use this if a device is lost.');
    if (d.sure === 'off') para('Your notes stay on this device.');
    add(err);
  }
  if (seq !== renderSeq || !view.el) return;
  /* a redraw must not take away what is being typed */
  const typing = document.activeElement;
  if (view.shown === name && typing && view.el.contains(typing) && /^(INPUT|TEXTAREA)$/.test(typing.tagName)) return;
  view.shown = name;
  view.el.replaceChildren(card);
}

function planBlock(plan, btn) {
  const l = plan.limits, plus = l.plan === 'plus';
  const have = ['files up to ' + size(l.fileMaxBytes), l.waitingMaxBytes ? size(l.waitingMaxBytes) + ' waiting to sync' : '', plan.maxDevices ? plan.maxDevices + ' devices' : ''].filter(Boolean);
  const box = h('div', { class: 'plan', 'data-dv': 'limits' },
    h('p', {}, 'Your plan: ' + (plus ? 'Plus' : 'Free') + ' — ' + have.join(', ') + '.'),
    !plus && h('p', {}, 'People with addresses at the same company or own domain share about 1 GB on Free. Public mail services like Gmail are not shared.'),
    h('p', {}, 'Files leave our server once all your devices have them, after 30 days at most. Syncing through your own server has none of these limits.'));
  if (!plus) {
    const offer = 'Plus, $15 a year: files up to 100 MB, 2 GB waiting to sync.';
    if (!checkoutUrl()) box.append(h('p', { 'data-dv': 'plus' }, offer + ' Coming soon.'));
    else if (!plan.email) box.append(h('p', { 'data-dv': 'plus' }, offer + ' To upgrade, open this window on the device where you entered your email.'));
    else box.append(h('p', { 'data-dv': 'plus' }, offer), btn('Upgrade', () => {
      const to = new URL(checkoutUrl(), location.href);
      to.hash = 'user_email=' + encodeURIComponent(plan.email);
      window.open(to.href, '_blank', 'noopener');
    }, 'go', 'upgrade'));
  }
  box.append(h('p', {}, h('a', { href: PLANS_URL, target: '_blank', rel: 'noopener', 'data-dv': 'plans' }, 'Plans and terms')));
  return box;
}

/* ---------- wiring ---------- */
function boot() {
  if (!readCfg()) {
    /* nothing to start, but the screens ask about the account */
    const P = window.__noetPlatform;
    if (P && P.native && P.ready) P.ready.then(readPin);
    return;
  }
  let tries = 0;
  const wait = setInterval(() => {
    if (appReady() && extras() && pinned === undefined) readPin();
    if (appReady() && extras() && account() !== 'unknown') { clearInterval(wait); start().catch((e) => { console.error('noet-devsync:', e); st.error = String(e.message || e); }); }
    else if (++tries > 600) clearInterval(wait);
  }, 100);
}
document.addEventListener('visibilitychange', () => {
  if (!engine) return;
  engine.setVisible(!document.hidden);
  if (document.hidden) reconcile(); else engine.kick();
});
window.addEventListener('online', () => { if (engine) engine.kick(); });

window.__noetDevsync = {
  open, close, unavailable, status, code, inspect, join, createLibrary, turnOff, changeKey, trash, restore, deleteForever, syncTrash, forget, settle, ownerOf,
  enabled: () => !!readCfg(),
  summary,
  dropLater,
  onPersist: () => schedule(),
  syncNow: async () => { await start(); await reconcile(); if (engine) await engine.kick(); await reconcile(); },
  merge   // test hook
};
boot();
})();
