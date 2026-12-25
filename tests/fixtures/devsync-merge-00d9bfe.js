/* merge() of noet-devsync.js exactly as at 00d9bfe: what an installed older app does with what we send.
 * Copied verbatim for tests/engine/devsync-owner.test.mjs; do not update it. */
'use strict';
(() => {
const ds = window.devsync;
const CLIP_ID = 'clipboard';
const SCHEMA = { collections: { notes: { fork: ['html'], editRevives: true, titleField: 'title' }, folders: {}, atts: { editRevives: true }, devices: {} } };
/* field -> value when unset */
const FIELDS = {
  notes: { title: '', html: '', folder: null, updated: 0, archived: false, icon: null, favorite: false, fontSize: null },
  folders: { name: '', parent: null, favorite: false },
  atts: { note: '', name: 'file', type: '', size: 0, added: 0 }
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

/* Three-way merge of the app's notes/folders against devsync's state. Pure but for `p` and `shadow`,
   which the caller commits together. Returns the app's next notes and folders, and the ops to write. */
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
      if (coll === 'atts') {
        /* an attachment follows its note: with the note gone here, it is neither deleted nor added */
        const parent = a ? a.note : rec ? viewOf(coll, rec).note : '';
        if (!parentOk.has(parent)) { delete S[id]; continue; }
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
        if (s) { ops.push({ type: 'delete', coll, id }); delete S[id]; if (coll === 'notes') noteDeletes++; }
        else {
          const obj = { id };
          for (const [f, v] of Object.entries(e)) setField(obj, f, v);
          added.push(obj); S[id] = shadowOf(e); touched.add(coll === 'atts' ? e.note : id); changed = true;
        }
      } else delete S[id];
    }
    if (added.length) changed = true;
    return list.filter((o) => !gone.has(String(o.id))).map((o) => next.get(String(o.id))).concat(added);
  }

  const clip = state.notes.filter((n) => n.id === CLIP_ID);
  const folders = pass('folders', state.folders || []);
  const notes = pass('notes', state.notes.filter((n) => n.id !== CLIP_ID));
  const flat = [];
  for (const n of notes) for (const m of n.attachments || []) flat.push(Object.assign({}, m, { note: n.id }));
  const atts = pass('atts', flat, new Set(notes.map((n) => n.id)));
  const byNote = new Map();
  for (const m of atts) {
    const meta = Object.assign({}, m); delete meta.note;
    (byNote.get(m.note) || byNote.set(m.note, []).get(m.note)).push(meta);
  }
  const outNotes = notes.map((n) => {
    const list = byNote.get(n.id) || [], old = n.attachments || [];
    if (JSON.stringify(list) === JSON.stringify(old)) return n;
    changed = true; touched.add(n.id);
    return Object.assign({}, n, { attachments: list });
  });
  /* a wiped or half-loaded store must never empty the other devices */
  const massDelete = noteDeletes > 0 && ((noteDeletes > 10 && noteDeletes > noteCount / 2) || (noteCount >= 3 && noteDeletes === noteCount)) ? noteDeletes : 0;
  return { notes: clip.concat(outNotes), folders, ops, changed, touched, newAtts, massDelete };
}

window.__noetDevsync = { merge };
})();
