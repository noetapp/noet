/* noet-trash — a deleted note is kept here until it is restored or deleted forever, whether or not
   device sync is on. The copies sit in the app's own store, in rows of their own (never in the
   library's notes, so sync, backups and older apps do not see them). With device sync on, the list
   also holds what other devices deleted (devsync keeps the fields of a deleted note). Attachment
   bytes are never removed for a note that is in here. */
'use strict';
(() => {
if (window.NoetTrash) return;

const INDEX = 'trash.ids';          // JSON array of note ids
const ROW = (id) => 'trash.n.' + id; // one {note, deletedAt} per id
const LS = 'noet.trash';            // only for a session without a durable store
const app = () => window.__noetApp;
const devsync = () => { const d = window.__noetDevsync; return d && d.enabled() ? d : null; };
const durable = () => { const P = window.__noetPlatform, s = P && P.store; return s && s.durable && s.kvGet ? s : null; };
const live = () => new Set(((app() && app().state.notes) || []).map((n) => n.id));

let chain = Promise.resolve();
const serial = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

const lsAll = () => JSON.parse(localStorage.getItem(LS) || '{}');
async function readIds(s) { return JSON.parse((await s.kvGet(INDEX)) || '[]'); }
async function readAll() {
  const s = durable();
  const out = new Map(Object.entries(lsAll()));
  if (!s) return out;
  for (const id of await readIds(s)) {
    const row = await s.kvGet(ROW(id));
    if (row) out.set(id, JSON.parse(row));
  }
  return out;
}
/* one transaction: the rows and the index that names them. Rejects when nothing was written. */
async function write(add, remove) {
  const s = durable();
  if (!s) {
    const all = lsAll();
    for (const id of remove) delete all[id];
    for (const e of add) all[e.note.id] = e;
    localStorage.setItem(LS, JSON.stringify(all));
    return;
  }
  const ids = new Set(await readIds(s));
  const ops = [];
  for (const id of remove) if (ids.delete(id)) ops.push({ t: 'kvDel', k: ROW(id) });
  for (const e of add) { ids.add(e.note.id); ops.push({ t: 'kvPut', k: ROW(e.note.id), v: JSON.stringify(e) }); }
  if (ops.length) await s.execSet(ops.concat([{ t: 'kvPut', k: INDEX, v: JSON.stringify([...ids]) }]));
  const stray = lsAll();
  if (remove.some((id) => id in stray)) { for (const id of remove) delete stray[id]; localStorage.setItem(LS, JSON.stringify(stray)); }
}

/* a note with nothing in it is not worth keeping */
const worthKeeping = (n) => !!((n.title || '').trim() || (n.attachments || []).length
  || /<(img|hr|table)\b/i.test(n.html || '') || (n.html || '').replace(/<[^>]*>|&nbsp;/g, '').trim());

/* call BEFORE the notes leave the library, and only remove them once this has resolved */
function put(notes) {
  return serial(() => write(notes.filter(worthKeeping).map((note) => ({ note: JSON.parse(JSON.stringify(note)), deletedAt: Date.now() })), []));
}
/* every note the Trash can restore, this device's copies and the synced ones, for whatever must not
   lose an attachment one of them needs. Reads only (no sync round: a caller may be mid-edit), and
   rejects when either half cannot be read, so the caller keeps the bytes. */
async function notes() {
  const D = devsync();
  const synced = D ? (await D.syncTrash({ settle: false })).notes : [];
  const local = await serial(readAll);
  return [...local.values()].map((e) => e.note).concat(synced);
}

/* may these bytes be needed by something other than note `from`, which is giving them up? A note in
   the Trash lists them, or their synced owner is a note the library does not have (deleted, or back
   again but not applied yet). Never waits for a sync round; rejects when it cannot tell. */
async function holds(attId, from) {
  const D = devsync();
  const owner = D ? await D.ownerOf(attId) : null;
  if (owner && owner !== from && !live().has(owner)) return true;
  return (await notes()).some((n) => (n.attachments || []).some((m) => m.id === attId));
}

const both = (a, b) => { const out = (a || []).slice(), have = new Set(out.map((m) => m.id)); for (const m of b || []) if (!have.has(m.id)) out.push(m); return out; };

/* what the Trash shows: [{ id, note, deletedAt }], newest first. A note that is in the library
   again (restored here or elsewhere) is not listed. */
async function list() {
  const D = devsync();
  const remote = D ? await D.syncTrash() : null;
  const local = await serial(readAll);
  if (remote) {
    /* deleted forever on another device: that one was emptied there. A newer copy of ours stays. */
    const gone = [...local].filter(([id, e]) => remote.emptied.has(id) && (e.note.updated || 0) <= remote.emptied.get(id) && (e.note.title || e.note.html)).map(([id]) => id);
    if (gone.length) { await serial(() => write([], gone)); for (const id of gone) local.delete(id); }
    for (const n of remote.notes) {
      const mine = local.get(n.id);
      if (!mine) local.set(n.id, { note: n, deletedAt: 0 });
      else {
        const newer = (n.updated || 0) > (mine.note.updated || 0) ? n : mine.note;
        local.set(n.id, { note: Object.assign({}, newer, { attachments: both(mine.note.attachments, n.attachments) }), deletedAt: mine.deletedAt });
      }
    }
  }
  const here = live();
  return [...local].filter(([id]) => !here.has(id)).map(([id, e]) => ({ id, note: e.note, deletedAt: e.deletedAt }))
    .sort((a, b) => (b.deletedAt || b.note.updated || 0) - (a.deletedAt || a.note.updated || 0));
}

/* copies of what another device deleted, kept when device sync is turned off */
function keep(found) {
  return serial(async () => {
    const have = await readAll(), here = live();
    await write(found.filter((n) => !here.has(n.id) && (!have.has(n.id) || (have.get(n.id).note.updated || 0) < (n.updated || 0)))
      .map((note) => ({ note, deletedAt: (have.get(note.id) || {}).deletedAt || Date.now() })), []);
  });
}

/* the library write has landed (true), or this session cannot tell (false: keep the copy) */
async function saved() {
  const s = durable();
  if (!s || !s.flush || !s.dirty) return false;
  for (let i = 0; i < 5 && (i === 0 || s.dirty()); i++) await s.flush();
  if (s.dirty()) throw new Error('Could not save to this device. The note is still in the Trash.');
  return true;
}
async function restore(id) {
  const item = (await list()).find((i) => i.id === id), A = app();
  if (!item || !A) return;
  A.flushEditor();
  if (!A.state.notes.some((n) => n.id === id)) {
    const note = Object.assign({}, item.note, { updated: Math.max(Date.now(), (item.note.updated || 0) + 1) });
    if (note.folder && !A.state.folders.some((f) => f.id === note.folder)) note.folder = null;
    A.setState({ notes: A.state.notes.concat([note]) });
    A.persist();
  }
  if (await saved()) await serial(() => write([], [id]));
  const X = window.__noetExtras;
  if (X) X.Attach.hydrateInline();
  const D = devsync();
  if (D) await D.settle();
}
/* delete forever: here, and with device sync on in the synced Trash too */
async function forever(ids) {
  const D = devsync();
  if (D) await D.forget(ids);
  const here = live();
  await serial(() => write([], ids.filter((id) => !here.has(id))));
}
const empty = async () => forever((await list()).map((i) => i.id));

window.NoetTrash = { put, notes, holds, list, keep, restore, forever, empty };
})();
