/* noet-restore — the lossless half of "Export all", and Restore from an export or a backup
   (the design notes, "Mode 1: Basic").

   THE RULES
     - Restore only ADDS. A note that is already here is left alone; one that is here with other
       text comes back beside it as a "(from backup)" copy. Ids are derived, so restoring the same
       backup again finds them and adds nothing. Stored files are only written where none exist.
       (The one exception is the app's own EMPTY ⇄ Clipboard placeholder, which takes the
       backup's: there is nothing in it to lose, and there can be only one.)
     - All or nothing. The whole backup is read and checked, and every file it needs is in hand,
       BEFORE anything is written; a failed write takes back what this restore wrote.
     - Backup html is untrusted: it goes through the app's sanitiser (env.sanitize).

   Sources: an Export all .zip (noet-backup.json + files/<id>__<name>), a dated snapshot .json
   (notes only), or a backup folder (snapshots in backups/, files in files/).

   The DOM-free parts take plain values, so tests can call them directly. */
'use strict';
(function (root) {
if (root.NoetRestore) return;

const SNAPS = [/^noet-notes-\d{8}-\d{6}\.json$/,
];
const SNAP = { test: (name) => SNAPS.some((r) => r.test(name)) };
const BACKUP_TYPES = ['noet-backup',
];
const ATT_NS = [
  'data-noet-',
];
/* a snapshot of the old app sorts by its date among the new ones */
function sortName(name) {
  let n = name;
  return n;
}
const LIVE = 'noet-notes-live.json';
const MANIFEST = 'noet-backup.json';
const CLIP_ID = 'clipboard';
const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];

class Damaged extends Error {
  constructor(why) { super('This backup is damaged (' + why + '). Nothing was changed.'); this.damaged = true; }
}

const crc = (bytes) => root.NoetZip.crc32(bytes);
const utf8 = (s) => new TextEncoder().encode(s);
const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
const hash = (s) => hex(crc(utf8(s)));
const uuidFrom = (s) => { const h = [1, 2, 3, 4].map((i) => hash(i + ':' + s)).join(''); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20); };
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isId = (x) => typeof x === 'string' && x.length > 0 && x.length <= 200;
const own = (o) => { const out = {}; Object.keys(o).forEach((k) => { if (!FORBIDDEN.includes(k)) out[k] = o[k]; }); return out; };

/* ---------- reading ---------- */

/* the wrapper both Backups and Export all write. `value` is the state as a string; its checksum
   travels with it (older snapshots have none) */
function wrap(state, captured, extra) {
  const value = JSON.stringify(state);
  return JSON.stringify(Object.assign({
    type: 'noet-backup', key: 'catnotes.v1', captured, notesCount: state.notes.length, crc: crc(utf8(value))
  }, extra || {}, { value }));
}

function checkState(state) {
  if (!isObj(state) || !Array.isArray(state.notes)) throw new Damaged('it holds no list of notes');
  const seen = new Set();
  for (const n of state.notes) {
    if (!isObj(n) || !isId(n.id) || seen.has(n.id)) throw new Damaged('a note has no usable id');
    seen.add(n.id);
    if ((n.html != null && typeof n.html !== 'string') || (n.title != null && typeof n.title !== 'string')) throw new Damaged('a note is not readable');
    if (n.attachments != null && !Array.isArray(n.attachments)) throw new Damaged('a note\'s attachment list is not readable');
    for (const a of n.attachments || []) {
      if (!isObj(a) || !/^[\w.-]{1,120}$/.test(String(a.id)) || typeof a.name !== 'string') throw new Damaged('an attachment entry is not readable');
    }
  }
  if (state.folders != null && !Array.isArray(state.folders)) throw new Damaged('the folder list is not readable');
  for (const f of state.folders || []) if (!isObj(f) || !isId(f.id) || typeof f.name !== 'string') throw new Damaged('a folder is not readable');
  return state;
}

function parseSnapshot(text) {
  let w, state;
  try { w = JSON.parse(text); } catch (e) { throw new Damaged('it is cut short or not a backup file'); }
  if (!isObj(w) || !BACKUP_TYPES.includes(w.type) || typeof w.value !== 'string') throw new Error('That file is not a Noet backup. Nothing was changed.');
  if (w.crc != null && crc(utf8(w.value)) !== w.crc) throw new Damaged('its checksum does not match');
  try { state = JSON.parse(w.value); } catch (e) { throw new Damaged('its notes cannot be read'); }
  checkState(state);
  if (w.notesCount != null && w.notesCount !== state.notes.length) throw new Damaged('notes are missing from it');
  return { wrapper: w, state };
}

/* an Export all zip, checked whole: the archive's own checksums, then every file its manifest
   lists. The zip may have been unpacked and re-zipped with a top folder. */
async function loadZip(bytes, name) {
  const Z = root.NoetZip;
  let end = -1;
  for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 0xFFFF; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 5 && bytes[i + 3] === 6) { end = i; break; }
  }
  if (end < 0) throw new Damaged('the zip is cut short or not a zip');
  let got;
  try { got = await Z.readAll(bytes); } catch (e) { throw new Damaged(e && e.message || 'unreadable zip'); }
  if (got.failed.length) throw new Damaged(got.failed[0].name + ': ' + got.failed[0].why);
  const man = got.files.find((f) => f.name === MANIFEST || f.name.endsWith('/' + MANIFEST));
  if (!man) throw new Error('This zip has no Noet backup inside. To bring in Markdown files, use Import. Nothing was changed.');
  const top = man.name.slice(0, -MANIFEST.length);
  const { wrapper, state } = parseSnapshot(new TextDecoder().decode(man.data));
  const byName = new Map(got.files.map((f) => [f.name, f.data]));
  const files = new Map();
  for (const f of wrapper.files || []) {
    const data = byName.get(top + 'files/' + f.key);
    if (!data || data.length !== f.size || crc(data) !== f.crc) throw new Damaged('the file ' + String(f.key).replace(/^.*?__/, '') + ' is missing or altered');
    files.set(f.key, data);
  }
  return { label: name || 'export', state, getFile: async (key) => (files.has(key) ? new Blob([files.get(key)]) : null) };
}

/* a snapshot .json; its files come from `getFile` (a folder), else from what is already here */
function loadJson(text, name, getFile) {
  const { state } = parseSnapshot(text);
  return { label: name || 'backup', state, getFile: getFile || (async () => null) };
}

/* ---------- planning (pure) ---------- */

function cleanNote(b, sanitize, safeName) {
  const n = own(b);
  n.title = String(b.title || '');
  n.html = String(sanitize(String(b.html || '')));
  n.folder = isId(b.folder) ? b.folder : null;
  n.updated = Number(b.updated) || 0;
  n.attachments = (b.attachments || []).map((a) => Object.assign(own(a), {
    id: String(a.id), name: safeName(a.name), type: String(a.type || 'application/octet-stream'), size: Number(a.size) || 0, local: false
  }));
  return n;
}

/* what makes two notes "the same note": the words and the files. Folder, favourite, archived and
   dates may have changed here since, and that is not a reason for a second copy. */
const print = (n, sanitize) => JSON.stringify([n.title || '', String(sanitize(n.html || '')), (n.attachments || []).map((a) => [a.id, a.name]).sort()]);

const isBlank = (n) => !(n.attachments || []).length && !/<(img|hr|table)\b/i.test(n.html || '') &&
  !String(n.html || '').replace(/<[^>]*>|&nbsp;|\s/g, '');

/* attachments whose id another note here already uses get an id of their own (removing an
   attachment deletes its bytes, so two notes must not share one) */
function reId(note, noteId, taken) {
  const map = {};
  note.attachments.forEach((a) => { if (taken.has(a.id)) map[a.id] = uuidFrom(noteId + '|' + a.id); });
  let html = note.html;
  Object.keys(map).forEach((from) => {
    ATT_NS.flatMap((p) => [p + 'att="', p + 'att-link="']).concat('href="#att-').forEach((pre) => { html = html.split(pre + from + '"').join(pre + map[from] + '"'); });
  });
  return Object.assign({}, note, { id: noteId, html, attachments: note.attachments.map((a) => Object.assign({}, a, { id: map[a.id] || a.id })) });
}

/* what restoring `backup` into `current` ({notes, folders, favOrder}) would do. Writes nothing.
   -> { notes (to add), fill (the empty Clipboard's content, or null), folders (to add), favOrder
        (keys to add), files [{ from: key in the backup, meta, noteId }], added, copies, same } */
function plan(backup, current, sanitize, safeName) {
  const curNotes = new Map(current.notes.map((n) => [n.id, n]));
  const curFolders = new Map((current.folders || []).map((f) => [f.id, f]));
  const backFolders = new Map((backup.folders || []).map((f) => [f.id, f]));
  const taken = new Set();
  current.notes.forEach((n) => (n.attachments || []).forEach((a) => taken.add(a.id)));
  const out = { notes: [], fill: null, folders: [], favOrder: [], files: [], added: 0, copies: 0, same: 0 };

  const folderMap = new Map(), claimed = new Set();
  const folder = (id, trail) => {
    if (!backFolders.has(id)) return null;
    if (folderMap.has(id)) return folderMap.get(id);
    const bf = backFolders.get(id), seen = trail || new Set();
    seen.add(id);
    const parent = bf.parent && !seen.has(bf.parent) ? folder(bf.parent, seen) : null;
    const derived = id + '-r' + hash(bf.name);
    let to;
    if (curFolders.has(id) && curFolders.get(id).name === bf.name) to = id;
    else if (curFolders.has(derived)) to = derived;
    else {
      const twin = (current.folders || []).find((f) => f.name === bf.name && (f.parent || null) === parent && !claimed.has(f.id) && !backFolders.has(f.id));
      if (twin) to = twin.id;
      else { to = curFolders.has(id) ? derived : id; out.folders.push(Object.assign(own(bf), { id: to, parent })); }
    }
    claimed.add(to);
    folderMap.set(id, to);
    return to;
  };
  /* folders holding no note at all still come back; one that holds notes comes back with them */
  const used = new Set();
  backup.notes.forEach((n) => { let f = backFolders.get(n.folder), g = 0; while (f && g++ < 100) { used.add(f.id); f = backFolders.get(f.parent); } });
  backFolders.forEach((f, id) => { if (!used.has(id)) folder(id); });

  const noteMap = new Map();
  const want = (from, to) => (from.attachments || []).forEach((a, i) => {
    const meta = to.attachments[i];
    if (meta) out.files.push({ from: a.id + '__' + a.name, meta, noteId: to.id });
  });
  /* `have` already is the backup's note `b`: only its missing files are wanted */
  const already = (b, have) => {
    out.same++;
    noteMap.set(b.id, have.id);
    const fresh = reId(b, have.id, taken);   // the ids it would have been given here
    (b.attachments || []).forEach((a, i) => {
      const meta = (have.attachments || []).find((x) => x.id === a.id) || (have.attachments || []).find((x) => x.id === fresh.attachments[i].id);
      if (meta) out.files.push({ from: a.id + '__' + a.name, meta, noteId: have.id });
    });
  };
  const add = (b, id, title) => {
    const n = reId(b, id, taken);
    if (title !== undefined) n.title = title;
    n.folder = folder(b.folder);
    out.notes.push(n);
    noteMap.set(b.id, id);
    want(b, n);
  };

  for (const raw of backup.notes) {
    const b = cleanNote(raw, sanitize, safeName);
    const have = curNotes.get(b.id);
    if (!have) { add(b, b.id); out.added++; continue; }
    const theirs = print(have, sanitize);
    if (theirs === print(b, sanitize) || theirs === print(reId(b, b.id, taken), sanitize)) { already(b, have); continue; }
    if (b.id === CLIP_ID) {
      if (isBlank(b)) { out.same++; continue; }
      if (isBlank(have)) { out.fill = Object.assign({}, have, { html: b.html, attachments: b.attachments, updated: b.updated }); out.added++; want(b, out.fill); continue; }
    }
    const copyId = (b.id === CLIP_ID ? CLIP_ID : b.id) + '-r' + hash(print(b, sanitize));
    const copy = curNotes.get(copyId);
    if (copy) { out.same++; noteMap.set(b.id, copyId); const fresh = reId(b, copyId, taken); b.attachments.forEach((a, i) => { const meta = (copy.attachments || []).find((x) => x.id === fresh.attachments[i].id || x.id === a.id); if (meta) out.files.push({ from: a.id + '__' + a.name, meta, noteId: copyId }); }); continue; }
    add(b, copyId, (b.title || 'Untitled') + ' (from backup)');
    out.added++; out.copies++;
  }

  const newIds = new Set(out.notes.map((n) => 'n:' + n.id).concat(out.folders.map((f) => 'f:' + f.id)));
  (backup.favOrder || []).forEach((k) => {
    const [kind, ...rest] = String(k).split(':'), id = rest.join(':');
    const to = kind + ':' + ((kind === 'n' ? noteMap.get(id) : folderMap.get(id)) || id);
    if (newIds.has(to) && !(current.favOrder || []).includes(to)) out.favOrder.push(to);
  });
  return out;
}

/* ---------- applying ---------- */

/* env: state() -> {notes, folders, favOrder}; sanitize(html); safeName(name);
        hasLocal(meta) -> bool; keep(meta, blob) -> 'local' | 'held' | 'mirror' | false;
        drop(meta); commit(plan, localIds) -> Promise (adds; resolves once it is stored)
   -> { added, copies, same, files (written), missing (not in the backup) } */
async function apply(source, env) {
  const p = plan(source.state, env.state(), env.sanitize, env.safeName);
  // 1. every file in hand and checked before the first write
  const todo = [], done = new Set(), local = new Set();
  let missing = 0;
  for (const f of p.files) {
    const key = f.meta.id + '__' + f.meta.name;
    if (done.has(key)) continue;
    done.add(key);
    if (await env.hasLocal(f.meta)) { local.add(f.meta.id); continue; }
    const blob = await source.getFile(f.from);
    if (!blob) { missing++; continue; }
    if (f.meta.size > 0 && blob.size !== f.meta.size) throw new Damaged('the file ' + f.meta.name + ' is the wrong size');
    todo.push({ meta: f.meta, blob });
  }
  // 2. the files (only where there were none, so taking them back harms nothing)
  const written = [];
  try {
    for (const t of todo) {
      const kept = await env.keep(t.meta, new Blob([await t.blob.arrayBuffer()], { type: t.meta.type || '' }));
      if (!kept) throw new Error('"' + t.meta.name + '" could not be stored on this device. Nothing was restored.');
      written.push(t.meta);
      if (kept === 'local') local.add(t.meta.id);
    }
  } catch (e) {
    for (const meta of written) await env.drop(meta);
    throw e;
  }
  // 3. the notes
  await env.commit(p, local);
  return { added: p.added, copies: p.copies, same: p.same, files: written.length, missing };
}

/* the new state: what is here now, plus the plan. Nothing here is replaced or removed. */
function merge(state, p, local) {
  const mark = (n) => (n.attachments || []).some((a) => local.has(a.id) && !a.local)
    ? Object.assign({}, n, { attachments: n.attachments.map((a) => (local.has(a.id) ? Object.assign({}, a, { local: true }) : a)) }) : n;
  const notes = state.notes.map((n) => (p.fill && n.id === p.fill.id && isBlank(n) ? p.fill : n));
  const have = new Set(notes.map((n) => n.id)), haveF = new Set((state.folders || []).map((f) => f.id));
  return {
    notes: notes.concat(p.notes.filter((n) => !have.has(n.id))).map(mark),
    folders: (state.folders || []).concat(p.folders.filter((f) => !haveF.has(f.id))),
    favOrder: (state.favOrder || []).concat(p.favOrder)
  };
}

/* ---------- writing: Export all ---------- */

/* stored (uncompressed) zip; entries [{ name, data: Uint8Array | Blob, size, crc }] */
function zip(entries) {
  const chunks = [], central = [];
  let offset = 0;
  const u16 = (v) => [v & 255, (v >> 8) & 255];
  const u32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  for (const e of entries) {
    const name = utf8(e.name);
    const head = [].concat(u16(20), u16(0x800), u16(0), u16(0), u16(0x21), u32(e.crc), u32(e.size), u32(e.size), u16(name.length), u16(0));
    const local = new Uint8Array(u32(0x04034b50).concat(head));
    chunks.push(local, name, e.data);
    central.push(new Uint8Array(u32(0x02014b50).concat(u16(20), head, u16(0), u16(0), u16(0), u32(0), u32(offset))), name);
    offset += local.length + name.length + e.size;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  if (entries.length >= 0xFFFF || offset + cdSize >= 0xFFFFFFFF) throw new Error('This library is too large for one zip (4 GB or 65,000 files).');
  const end = new Uint8Array(u32(0x06054b50).concat(u16(0), u16(0), u16(entries.length), u16(entries.length), u32(cdSize), u32(offset), u16(0)));
  return new Blob(chunks.concat(central, [end]), { type: 'application/zip' });
}

/* state: {notes, folders, ...}; docs: [{name, data: Uint8Array}] (the readable .md files);
   bytesFor(meta, note) -> Blob | null. -> { blob, files, missing: [names] } */
async function build(state, docs, bytesFor, captured) {
  const entry = (name, data) => ({ name, data, size: data.length, crc: crc(data) });
  const files = [], list = [], missing = [], seen = new Set();
  for (const n of state.notes) {
    for (const a of n.attachments || []) {
      const key = a.id + '__' + a.name;
      if (seen.has(key)) continue;
      seen.add(key);
      let blob = null;
      try { blob = await bytesFor(a, n); } catch (e) { console.error('noet export: ' + a.name, e); }
      if (!blob) { missing.push(a.name); continue; }
      const data = new Uint8Array(await blob.arrayBuffer());
      // the Blob itself goes into the zip, so the bytes are not held twice
      const e = { name: 'files/' + key, data: blob, size: data.length, crc: crc(data) };
      files.push(e);
      list.push({ key, size: e.size, crc: e.crc });
    }
  }
  const manifest = entry(MANIFEST, utf8(wrap(state, captured, { files: list, missing })));
  return { blob: zip([manifest].concat(docs.map((d) => entry(d.name, d.data)), files)), files: files.length, missing };
}

/* ---------- the panel ---------- */

/* a chosen folder (the whole backup folder, or just backups/): its snapshots and its files */
function folderSource(list) {
  const files = new Map(), snaps = [];
  for (const f of list) {
    const parts = String(f.webkitRelativePath || f.name).split('/');
    if (SNAP.test(f.name) || f.name === LIVE) snaps.push(f);
    else if (parts[parts.length - 2] === 'files') files.set(f.name, f);
  }
  const dated = snaps.filter((f) => SNAP.test(f.name));
  return {
    snapshots: (dated.length ? dated : snaps).map((f) => ({ name: f.name, read: () => f.text() })),
    getFile: async (key) => files.get(key) || null
  };
}

const stampOf = (name) => { const m = /(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(name); return m ? m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] + ':' + m[6] : name; };
const count = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');

function preview(source, env) {
  const p = plan(source.state, env.state(), env.sanitize, env.safeName);
  const bits = [count(source.state.notes.filter((n) => n.id !== CLIP_ID).length, 'note') + ' in this backup.'];
  bits.push(p.added ? 'Restoring adds ' + count(p.added, 'note') + (p.copies ? ' (' + p.copies + ' as "from backup" copies, because yours have changed)' : '') + '.'
    : 'Every note in it is already here.');
  return { plan: p, text: bits.join(' ') };
}

const said = (r) => (r.added || r.files
  ? 'Restored ' + count(r.added, 'note') + ' and ' + count(r.files, 'file') + '.'
  : 'Nothing to restore: everything in this backup is already here.') +
  (r.missing ? ' ' + count(r.missing, 'attachment') + ' not found in this backup. An Export all zip or the whole backup folder includes them.' : '');

/* env adds to apply()'s: folderPicker (bool), connected() -> { snapshots:[{name, read}], getFile }
   | null, done(result). `file` (optional) is preselected (Import of an export lands here). */
function mountPanel(card, env, file) {
  card.insertAdjacentHTML('beforeend',
    '<div class="hint">Restore adds what is missing. It never replaces or deletes a note you already have.</div>' +
    '<div class="row"><button type="button" class="b" id="__x-rfile">Choose a backup file…</button>' +
    (env.folderPicker ? '<button type="button" class="b" id="__x-rdir">Choose a backup folder…</button>' : '') + '</div>' +
    '<input type="file" id="__x-rfile-in" accept=".zip,.json,application/zip,application/json" hidden>' +
    '<input type="file" id="__x-rdir-in" webkitdirectory hidden>' +
    '<div class="row" id="__x-rsnaps" hidden><label for="__x-rsnap">Backup from</label><select id="__x-rsnap" style="flex:1;min-width:0;font:inherit;padding:6px;"></select></div>' +
    '<div class="st" id="__x-rst" role="status"></div>' +
    '<div class="row"><button type="button" class="b p" id="__x-rgo" disabled>Restore</button></div>');
  const $ = (id) => card.querySelector('#' + id);
  const st = $('__x-rst'), go = $('__x-rgo'), sel = $('__x-rsnap');
  let source = null, folder = null, turn = 0;
  const fail = (e) => { source = null; go.disabled = true; st.textContent = (e && e.message) || 'That backup could not be read. Nothing was changed.'; };
  const show = (src) => { source = src; st.textContent = preview(src, env).text; go.disabled = false; };

  const openSnap = async (snap) => {
    const t = ++turn;
    source = null; go.disabled = true; st.textContent = 'Reading…';
    try {
      const src = loadJson(await snap.read(), snap.name, folder.getFile);
      if (t === turn) show(src);
    } catch (e) { if (t === turn) fail(e); }
  };
  /* newest first; the one preselected is the newest that would add something (a folder just
     connected already holds a fresh snapshot of this library) */
  const list = async (f) => {
    folder = f;
    const snaps = f.snapshots.slice().sort((a, b) => (sortName(a.name) < sortName(b.name) ? 1 : -1));
    $('__x-rsnaps').hidden = !snaps.length;
    if (!snaps.length) { fail(new Error('No Noet backups in that folder.')); return; }
    sel.textContent = '';
    snaps.forEach((s, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = stampOf(s.name); sel.appendChild(o); });
    sel.onchange = () => openSnap(snaps[Number(sel.value)]);
    st.textContent = 'Reading…';
    const t = ++turn;
    for (let i = 0; i < snaps.length; i++) {
      let adds = false;
      try { adds = preview(loadJson(await snaps[i].read(), snaps[i].name), env).plan.added > 0; } catch (e) {}
      if (t !== turn) return;
      if (adds) { sel.value = String(i); break; }
    }
    openSnap(snaps[Number(sel.value)]);
  };
  const openFile = async (f) => {
    turn++;
    folder = null; source = null; go.disabled = true; $('__x-rsnaps').hidden = true; st.textContent = 'Reading…';
    try {
      const head = new Uint8Array(await f.slice(0, 2).arrayBuffer());
      const isZip = /\.zip$/i.test(f.name) || (head[0] === 0x50 && head[1] === 0x4b);
      const here = env.connected();
      show(isZip ? await loadZip(new Uint8Array(await f.arrayBuffer()), f.name) : loadJson(await f.text(), f.name, here && here.getFile));
    } catch (e) { fail(e); }
  };

  $('__x-rfile').onclick = () => $('__x-rfile-in').click();
  $('__x-rfile-in').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f); };
  const dirBtn = $('__x-rdir');
  if (dirBtn) dirBtn.onclick = () => $('__x-rdir-in').click();
  $('__x-rdir-in').onchange = (e) => { const fs = Array.from(e.target.files || []); e.target.value = ''; if (fs.length) list(folderSource(fs)); };
  go.onclick = async () => {
    if (!source) return;
    go.disabled = true;
    st.textContent = 'Restoring…';
    try {
      const r = await apply(source, env);
      st.textContent = said(r);
      env.done(r, said(r));
    } catch (e) { fail(e); }
  };

  if (file) openFile(file);
  else { const c = env.connected(); if (c) c.snapshots().then((snapshots) => { if (snapshots.length && !source && !turn) list({ snapshots, getFile: c.getFile }); }); }
}

root.NoetRestore = { SNAP, MANIFEST, Damaged, wrap, parseSnapshot, loadZip, loadJson, folderSource, plan, apply, merge, zip, build, mountPanel };
})(typeof self !== 'undefined' ? self : globalThis);
