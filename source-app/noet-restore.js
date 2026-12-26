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
  constructor(why) { super('This backup is damaged (' + why + '). Nothing was changed. Try an earlier backup, or a different export file.'); this.damaged = true; }
}

const crc = (bytes) => root.NoetZip.crc32(bytes);
const utf8 = (s) => new TextEncoder().encode(s);
const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
const hash = (s) => hex(crc(utf8(s)));
const uuidFrom = (s) => { const h = [1, 2, 3, 4].map((i) => hash(i + ':' + s)).join(''); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20); };
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isId = (x) => typeof x === 'string' && x.length > 0 && x.length <= 200;
/* a file name the folder and the service accept (Attach.safeName and the service's safeName) */
const safeFile = (name) => String(name || 'file').replace(/[\/\\?%*:|"<>\x00-\x1f]/g, '_').slice(-120) || 'file';
/* a file system takes 255 BYTES of name and the browser adds ".crswap" while it writes: a long
   non-Latin name loses its front, keeping the extension */
function fitName(key) {
  if (utf8(key).length <= 240) return key;
  const cut = key.indexOf('__') + 2, head = key.slice(0, cut), rest = Array.from(key.slice(cut));
  while (rest.length && utf8(head + rest.join('')).length > 240) rest.shift();
  return head + rest.join('');
}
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
  if (!isObj(w) || !BACKUP_TYPES.includes(w.type) || typeof w.value !== 'string') throw new Error('That file is not a Noet backup. Nothing was changed. Choose an Export all .zip or a backup .json from a backups folder.');
  if (w.crc != null && crc(utf8(w.value)) !== w.crc) throw new Damaged('its checksum does not match');
  try { state = JSON.parse(w.value); } catch (e) { throw new Damaged('its notes cannot be read'); }
  checkState(state);
  if (w.notesCount != null && w.notesCount !== state.notes.length) throw new Damaged('notes are missing from it');
  return { wrapper: w, state };
}

/* an Export all zip (a File/Blob, or bytes), checked whole: every file its manifest lists, by
   size and checksum, a piece at a time, so an archive bigger than memory restores too. The zip
   may have been unpacked and re-zipped with a top folder. */
async function loadZip(input, name, onProgress) {
  const Z = root.NoetZip;
  const file = input instanceof Blob ? input : new Blob([input]);
  let entries;
  try { entries = await Z.openBlob(file); }
  catch (e) { throw new Damaged(e && e.message === 'not a zip' ? 'the zip is cut short or not a zip' : (e && e.message) || 'unreadable zip'); }
  const man = entries.find((f) => f.name === MANIFEST || f.name.endsWith('/' + MANIFEST));
  if (!man) throw new Error('This zip has no Noet backup inside. To bring in Markdown files, use Import. Nothing was changed.');
  const top = man.name.slice(0, -MANIFEST.length);
  const bytes = async (e) => {
    let data;
    try { data = await e.blob(); } catch (err) { throw new Damaged(err.message); }
    return data;
  };
  const text = await bytes(man);
  if ((await Z.crcOfBlob(text)).crc !== man.crc) throw new Damaged('its checksum does not match');
  const { wrapper, state } = parseSnapshot(await text.text());
  const byName = new Map(entries.map((f) => [f.name, f]));
  const files = new Map(), list = wrapper.files || [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i], entry = byName.get(top + 'files/' + f.key);
    const data = entry && await bytes(entry);
    const sum = data && data.size === f.size && await Z.crcOfBlob(data);
    if (!sum || sum.crc !== f.crc) throw new Damaged('the file ' + String(f.key).replace(/^.*?__/, '') + ' is missing or altered');
    files.set(f.key, data);
    if (onProgress) onProgress({ done: i + 1, total: list.length });
  }
  return { label: name || 'export', state, getFile: async (key) => files.get(key) || null };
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

/* attachments whose id another note here already uses get an id of their own, so that the
   restored note does not share a file with it */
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
  const gaps = [];
  let missing = 0;
  for (const f of p.files) {
    const key = f.meta.id + '__' + f.meta.name;
    if (done.has(key)) { if (gaps.some((g) => g.key === key)) gaps.push({ key, name: f.meta.name, noteId: f.noteId }); continue; }
    done.add(key);
    if (await env.hasLocal(f.meta)) { local.add(f.meta.id); continue; }
    const blob = await source.getFile(f.from);
    if (!blob) { missing++; gaps.push({ key, name: f.meta.name, noteId: f.noteId }); continue; }
    if (f.meta.size > 0 && blob.size !== f.meta.size) throw new Damaged('the file ' + f.meta.name + ' is the wrong size');
    todo.push({ meta: f.meta, blob });
  }
  // 2. the files (only where there were none, so taking them back harms nothing)
  const written = [];
  try {
    for (const t of todo) {
      const kept = await env.keep(t.meta, new Blob([await t.blob.arrayBuffer()], { type: t.meta.type || '' }));
      if (!kept) throw new Error('"' + t.meta.name + '" could not be stored on this device. Nothing was restored. Free some space on this device, then press Restore again.');
      written.push(t.meta);
      if (kept === 'local') local.add(t.meta.id);
    }
  } catch (e) {
    for (const meta of written) await env.drop(meta);
    throw e;
  }
  // 3. the notes
  await env.commit(p, local);
  return { added: p.added, copies: p.copies, same: p.same, files: written.length, missing, gaps };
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

/* a stored (uncompressed) zip, written as it is made: `write` takes Uint8Array and Blob pieces in
   order. ZIP64 records appear only past 4 GB or 65,535 entries (`limits` lets a test see them). */
function zipWriter(write, limits) {
  const max32 = (limits && limits.max32) || 0xFFFFFFFF, max16 = (limits && limits.max16) || 0xFFFF;
  const central = [];
  let offset = 0;
  const u16 = (v) => [v & 255, (v >>> 8) & 255];
  const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  const u64 = (v) => u32(v % 0x100000000).concat(u32(Math.floor(v / 0x100000000)));
  const fixed = (version, big, sum, size, nameLen, extraLen) => [].concat(u16(version), u16(0x800), u16(0), u16(0), u16(0x21), u32(sum),
    u32(big ? 0xFFFFFFFF : size), u32(big ? 0xFFFFFFFF : size), u16(nameLen), u16(extraLen));
  const extra = (values) => (values.length ? [].concat(u16(1), u16(8 * values.length), ...values.map(u64)) : []);
  return {
    async add(entryName, data, size, sum) {
      const name = utf8(entryName), big = size >= max32, far = offset >= max32;
      const x = extra(big ? [size, size] : []);
      const local = new Uint8Array(u32(0x04034b50).concat(fixed(big ? 45 : 20, big, sum, size, name.length, x.length)));
      const cx = extra((big ? [size, size] : []).concat(far ? [offset] : []));
      const version = big || far ? 45 : 20;
      central.push(new Uint8Array(u32(0x02014b50).concat(u16(version), fixed(version, big, sum, size, name.length, cx.length),
        u16(0), u16(0), u16(0), u32(0), u32(far ? 0xFFFFFFFF : offset))), name, new Uint8Array(cx));
      await write(local); await write(name); if (x.length) await write(new Uint8Array(x)); await write(data);
      offset += local.length + name.length + x.length + size;
    },
    async finish() {
      const count = central.length / 3, cdSize = central.reduce((a, b) => a + b.length, 0);
      for (const part of central) if (part.length) await write(part);
      const big = count >= max16 || cdSize >= max32 || offset >= max32;
      if (big) {
        await write(new Uint8Array([].concat(u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count), u64(cdSize), u64(offset))));
        await write(new Uint8Array([].concat(u32(0x07064b50), u32(0), u64(offset + cdSize), u32(1))));
      }
      await write(new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(big ? 0xFFFF : count), u16(big ? 0xFFFF : count),
        u32(big ? 0xFFFFFFFF : cdSize), u32(big ? 0xFFFFFFFF : offset), u16(0))));
    }
  };
}

/* every attachment of these notes once: [{ key, meta, note }] */
function attachmentList(notes) {
  const out = new Map();
  for (const note of notes || []) {
    for (const meta of note.attachments || []) {
      const key = meta.id + '__' + safeFile(meta.name);
      if (!out.has(key)) out.set(key, { key, meta, note });
    }
  }
  return Array.from(out.values());
}

const cancelled = () => { const e = new Error('cancelled'); e.name = 'AbortError'; return e; };
const stopIf = (signal) => { if (signal && signal.aborted) throw cancelled(); };

/* a turn for the page to paint the count and hear Cancel; a hidden tab has nothing to paint and
   would be throttled to a turn a second */
const breathe = () => (root.document && root.document.hidden ? null : new Promise((r) => setTimeout(r, 0)));

/* state: {notes, folders, ...}; docs: [{name, data: Uint8Array, clip?}] (the readable .md files;
   `data` may be a getter, read once, so each is made as it is written);
   bytesFor(meta, note) -> Blob | null (or throws why). opts: write(piece) streams the zip out
   (else it is returned as `blob`), signal, onNotes({done, total}) over the .md files (the Clipboard's
   is not a note), onProgress({done, total}) over the attachments, concurrency, limits.
   -> { blob, files, missing: [names], why: [{name, why}] }. The manifest goes last: it lists
   the checksums of the files as they were written. */
async function build(state, docs, bytesFor, captured, opts) {
  const o = opts || {};
  const Z = root.NoetZip, parts = [];
  const zip = zipWriter(o.write || (async (p) => { parts.push(p); }), o.limits);
  const notesTotal = docs.filter((d) => !d.clip).length;
  let notesDone = 0, shown = 0;
  const count = async () => {
    if (!o.onNotes || !notesTotal) return;
    o.onNotes({ done: notesDone, total: notesTotal });
    await breathe();
    shown = Date.now();
  };
  await count();
  for (const d of docs) {
    stopIf(o.signal);
    const data = d.data;
    await zip.add(d.name, data, data.length, crc(data));
    if (!d.clip) notesDone++;
    if (Date.now() - shown >= 50) await count();
  }
  await count();
  const items = attachmentList(state.notes), list = [], missing = [], why = [], gaps = [];
  const get = async (it) => {
    try {
      const blob = await bytesFor(it.meta, it.note);
      return blob ? { blob, sum: await Z.crcOfBlob(blob) } : { why: 'not on this device' };
    } catch (e) { return { why: (e && e.message) || 'could not be read' }; }
  };
  /* several fetches at once, written in order */
  const ahead = [], width = o.concurrency || 4;
  for (let i = 0, next = 0; i < items.length; i++) {
    if (o.onProgress) o.onProgress({ done: i, total: items.length });
    while (next < items.length && ahead.length < width) ahead.push(get(items[next++]));
    const got = await ahead.shift();
    stopIf(o.signal);
    const { key, meta } = items[i];
    if (!got.blob) { missing.push(meta.name); why.push({ name: meta.name, why: got.why }); gaps.push({ key, name: meta.name, why: got.why }); continue; }
    await zip.add('files/' + key, got.blob, got.sum.size, got.sum.crc);
    list.push({ key, size: got.sum.size, crc: got.sum.crc });
  }
  if (o.onProgress) o.onProgress({ done: items.length, total: items.length });
  const manifest = utf8(wrap(state, captured, { files: list, missing }));
  await zip.add(MANIFEST, manifest, manifest.length, crc(manifest));
  await zip.finish();
  return { blob: o.write ? null : new Blob(parts, { type: 'application/zip' }), files: list.length, missing, why, gaps };
}

/* ---------- writing: the backup folder's files/ ---------- */

/* what stops every further copy, as opposed to one file's trouble */
function fatal(e) {
  const n = e && e.name, m = String((e && e.message) || e);
  if (n === 'QuotaExceededError' || /no space left|disk full/i.test(m)) return 'the disk is full';
  if (n === 'NotAllowedError') return 'noet no longer has permission to write to the folder';
  if (/backup folder is not available/i.test(m)) return 'the backup folder is not available';
  return '';
}

/* put every attachment in `items` (attachmentList) into the folder handle `dir`.
   A file counts as there only when it has the right size: the server's (`manifest`, Map key ->
   {size}), else the note's. So a run that was cut off is finished by the next one.
   local(meta) -> Blob|null; fetch(meta, note) -> Blob, or throws why (.network: no server).
   -> { total, present (were there), copied, ok: [keys there now], failed: [{key, name, why}], stopped: ''|why } */
async function copyAttachments({ items, dir, manifest, local, fetch, signal, onProgress, concurrency }) {
  const have = new Map();
  for await (const [name, h] of dir.entries()) if (h.kind !== 'directory') have.set(name, h);
  const out = { total: items.length, present: 0, copied: 0, ok: [], failed: [], stopped: '' };
  let done = 0, next = 0, noNet = 0;
  const tell = () => { if (onProgress) onProgress({ done, total: items.length, copied: out.copied, failed: out.failed.length }); };
  const sizeOf = async (h) => (typeof h.size === 'number' ? h.size : (await h.getFile()).size);
  const one = async (it) => {
    const file = fitName(it.key), old = have.get(file);
    const known = manifest && manifest.get(it.key);
    const want = known ? known.size : Number(it.meta.size) || 0;
    const size = old ? await sizeOf(old).catch(() => -1) : -1;
    if (size >= 0 && (known ? size === want : size > 0 && (!want || size === want))) { out.present++; return; }
    let src = await local(it.meta, it.note);
    if (src && want && src.size !== want) src = null;   // half a file on this device: ask the server
    if (!src) src = await fetch(it.meta, it.note);
    if (!src) throw new Error('not on this device or the server');
    if (known && src.size !== want) throw new Error('arrived incomplete');
    if (size === src.size) { out.present++; return; }   // the note's size was the wrong one
    let writable = null;
    try {
      const h = await dir.getFileHandle(file, { create: true });
      writable = await h.createWritable();
      await writable.write(src);
      await writable.close();
      writable = null;
      if (!h.atomic && (await h.getFile()).size !== src.size) throw new Error('was not written completely');
    } catch (e) {
      if (writable && writable.abort) await writable.abort().catch(() => {});
      if (!old) await dir.removeEntry(file).catch(() => {});
      const err = typeof e === 'string' ? new Error(e) : e;   // the desktop app's commands reject with text
      err.writing = true;
      throw err;
    }
    out.copied++;
  };
  const worker = async () => {
    while (next < items.length && !out.stopped && !(signal && signal.aborted)) {
      const it = items[next++];
      try { await one(it); out.ok.push(it.key); noNet = 0; }
      catch (e) {
        if (signal && signal.aborted) return;
        let why = String((e && e.message) || e);
        if (e && e.writing) { out.stopped = fatal(e); why = 'could not be written: ' + why; }
        out.failed.push({ key: it.key, name: it.meta.name, why });
        if (e && e.network && ++noNet >= 8) out.stopped = 'the sync server cannot be reached';
      }
      done++; tell();
    }
  };
  tell();
  await Promise.all(Array.from({ length: concurrency || 4 }, worker));
  if (signal && signal.aborted) out.stopped = 'stopped';
  return out;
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
    getFile: async (key) => files.get(key) || files.get(fitName(key)) || null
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
  (r.missing ? ' ' + count(r.missing, 'attachment') + ' not found in this backup. Your notes are restored without ' + (r.missing === 1 ? 'it' : 'them') +
    '. An Export all zip or the whole backup folder includes attachments: restore from one of those, or add the files to the notes again.' : '');

/* ---------- saying what went wrong ---------- */

/* why an attachment or a run failed -> what kind of trouble it is. The strings are the app's own
   (fetchBytes, copyAttachments, fatal) and the browser's */
function causeOf(why) {
  const m = String(why || '');
  if (/signed out|sign.?in|unauthori[sz]ed|HTTP 40[13]|server error 40[13]|jwt|token (has )?expired/i.test(m)) return 'signin';
  if (/sync is turned off/i.test(m)) return 'paused';
  if (/another of your devices/i.test(m)) return 'elsewhere';
  if (/disk is full|no space|quota/i.test(m)) return 'disk';
  if (/permission|NotAllowedError|not allowed/i.test(m)) return 'permission';
  if (/backup folder is not available|no files\/ sub-folder|no backups dir|NotFoundError|could not be found/i.test(m)) return 'folder';
  if (/^could not be written|not written completely/i.test(m)) return 'write';
  if (/no connection|cannot be reached|failed to fetch|NetworkError|load failed|network|timed out|timeout|offline/i.test(m)) return 'offline';
  if (/server error|HTTP 5\d\d|HTTP 429/i.test(m)) return 'server';
  if (/incomplete/i.test(m)) return 'incomplete';
  if (/^not on this device/i.test(m)) return 'gone';
  return 'other';
}
const errorCause = (e) => causeOf(e ? (e.name === 'QuotaExceededError' ? 'disk is full' : (e.name || '') + ' ' + (e.message || e)) : '');

/* what to do about it */
const ADVICE = {
  signin: 'Your sign-in has expired or you are signed out. Sign in, then try again.',
  paused: 'Sync is turned off on this device. Turn it on, then try again.',
  elsewhere: 'If another of your devices has them, open noet there, let it finish syncing, then try again. If none has them, add the files again or remove them from the notes.',
  disk: 'The disk is full. Free some space, then try again.',
  permission: 'noet no longer has permission to use the folder. Reconnect the folder and choose Allow.',
  folder: 'The folder cannot be found: it may have been moved or renamed, or its drive unplugged. Put it back, or choose the folder again.',
  write: 'Check that the folder is still there and can be written to, then try again.',
  offline: 'There is no connection to the sync server. Check your internet (or VPN), then try again.',
  server: 'The sync server had a problem. Wait a few minutes, then try again.',
  incomplete: 'The download was cut off. Try again.',
  gone: 'Trying again will not bring them back. If you have the original file, add it to the note again; if not, remove it from the note.',
  other: 'Try again. If it keeps happening, reload the page.'
};

function restoreError(e, lead) {
  if (!e) return lead + '. Nothing was changed. Choose the file again.';
  /* our own refusals already say what happened and what to do */
  if (e.damaged || (e.name === 'Error' && /Nothing was|Try again|press Restore/i.test(e.message))) return e.message;
  if (/^Restored on screen/.test(e.message || '')) return e.message + ' Keep this tab open, free up space, then press Try again.';
  const cause = errorCause(e);
  return lead + ' (' + (e.message || e) + '). Nothing was changed. ' +
    (cause === 'disk' ? ADVICE.disk : 'Choose the file or folder again.');
}

/* failed [{why}] grouped by kind, one sentence each. `gone` comes first: it is the one that
   needs the person to do something to a note */
function explainFailed(failed, verb) {
  const by = new Map();
  for (const f of failed) { const c = causeOf(f.why); by.set(c, (by.get(c) || []).concat(f)); }
  return Array.from(by).sort((a, b) => (b[0] === 'gone') - (a[0] === 'gone')).map(([cause, list]) => ({
    cause, count: list.length,
    text: (cause === 'gone' ? 'There is no copy of ' + count(list.length, 'file') + ' on this device' + (/server/.test(list[0].why) ? ' or the server' : '')
      : count(list.length, 'file') + ' could not be ' + (verb || 'copied') + ': ' + list[0].why) + '. ' + ADVICE[cause]
  }));
}

/* the notes that list any of these attachment keys, each once, with each file name once
   ("photo.png ×3" when three different files share it) -> [{ id, title, files: [] }] */
function affected(notes, keys) {
  const want = new Set(keys), out = [];
  for (const note of notes || []) {
    const names = new Map(), seen = new Set();
    for (const meta of note.attachments || []) {
      const key = meta.id + '__' + safeFile(meta.name);
      if (!want.has(key) || seen.has(key)) continue;
      seen.add(key);
      names.set(meta.name, (names.get(meta.name) || 0) + 1);
    }
    if (names.size) out.push({ id: note.id, title: String(note.title || '').trim() || 'Untitled', files: Array.from(names, ([name, n]) => (n > 1 ? name + ' ×' + n : name)) });
  }
  return out;
}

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
  const fail = (e) => { source = null; go.disabled = true; st.textContent = restoreError(e, 'That backup could not be read'); };
  const show = (src) => { go.textContent = 'Restore'; source = src; st.textContent = preview(src, env).text; go.disabled = false; };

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
    if (!snaps.length) { fail(new Error('No Noet backups in that folder. Choose your backup folder (the one that holds backups/), or backups/ itself. Nothing was changed.')); return; }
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
      const t = turn;
      const progress = (p) => { if (t === turn) st.textContent = 'Checking file ' + p.done.toLocaleString('en-US') + ' of ' + p.total.toLocaleString('en-US') + '…'; };
      show(isZip ? await loadZip(f, f.name, progress) : loadJson(await f.text(), f.name, here && here.getFile));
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
      if (env.showGaps) env.showGaps(st, r.gaps);
      go.textContent = 'Restore';
      env.done(r, said(r));
    } catch (e) {
      st.textContent = restoreError(e, 'The backup could not be restored');
      /* a damaged backup will fail again; anything else (space, another tab) can be tried again */
      if (e && e.damaged) source = null;
      else { go.disabled = false; go.textContent = 'Try again'; }
    }
  };

  if (file) openFile(file);
  else { const c = env.connected(); if (c) c.snapshots().then((snapshots) => { if (snapshots.length && !source && !turn) list({ snapshots, getFile: c.getFile }); }); }
}

root.NoetRestore = { SNAP, MANIFEST, Damaged, wrap, parseSnapshot, loadZip, loadJson, folderSource, plan, apply, merge, zipWriter, build, attachmentList, copyAttachments, fitName, mountPanel, causeOf, errorCause, ADVICE, explainFailed, affected };
})(typeof self !== 'undefined' ? self : globalThis);
