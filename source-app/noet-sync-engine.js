/* noet-sync-engine — platform-neutral note + folder sync (noet iOS plan §8).

   No DOM, no localStorage, no fetch in the engine: everything platform-shaped is
   injected (timedFetch at the bottom is a helper for the adapters), so
   the same file runs in the web app, the iOS shell (P5) and the Node tests.

     const eng = NoetSyncEngine.create({
       transport: async (method, path, body) => ({ status, json }),   // throws on network failure
       store: {
         readState: async () => ({ notes, folders }) | null,   // null = local state not ready
         readMeta:  async () => meta | null,                   // null = fresh (engine starts empty)
         commit:    async (state|null, meta) => void           // durable; state BEFORE meta
       },
       device: 'web' | 'iPhone',
       lww:    (id) => bool,          // last-writer-wins notes (the clipboard note), never forked/deleted
       isEditing: (id) => bool,       // note under the caret: remote changes are deferred, not dropped
       onEvent: (ev) => void,         // {type:'conflict'|'restored'|'status'|'applied', ...}
       triggers: { onReconnect(cb), foreground() }   // optional (start() wires them)
     });

   Correctness rules (each is a named test in tests/engine):
   - per-note shadow S = {rev, updated} of the server version this device last agreed
     with; a note is dirty when it has no shadow or L.updated !== S.updated;
   - pushes carry baseRev = S.rev (compare-and-set); a 409 is a CONFLICT, never success;
   - the pull cursor is committed in the same store write as the page it covers, and
     only after the page's rows were applied;
   - a remote delete never removes a dirty note (edits beat deletes), and a local delete
     whose target was edited elsewhere is dropped and the note restored;
   - edit-edit conflicts: the server copy keeps the note, the local edit is saved beside
     it as "<title> (conflict · <device> · yyyy-mm-dd hh:mm)";
   - identical document content with different metadata merges by `updated`, never forks;
   - deletes (notes and folders) ride a durable outbox, retried until acknowledged;
   - folder signature is ONE function for pull and push, so pulled folders never re-push. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NoetSyncEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const PAGE = 300;
const PUSH_CONCURRENCY = 4;
const DEBOUNCE_MS = 1200;
const POLL_MS = 10000;
const BACKOFF_BASE = 2000, BACKOFF_CAP = 300000;
/* after this many consecutive failed cycles the engine STOPS retrying on its own and
   reports a terminal error (status.gaveUp) — retrying forever behind a green UI is the
   iPad quota incident. An explicit kick('manual'|'online'|'resume') re-arms it. */
const MAX_FAILURES = 10;

/* the ONE folder signature — used when recording a pulled folder AND when deciding
   whether a local folder needs pushing (defect 6: these used to differ) */
function folderSig(f) { return String(f.name || '') + '|' + (f.parent || '') + '|' + (f.favorite ? 1 : 0); }

function emptyMeta() { return { cursor: 0, notes: {}, folders: {}, outbox: [], pending: {}, conflicts: [] }; }
function normMeta(m) {
  const e = emptyMeta();
  if (!m || typeof m !== 'object') return e;
  return {
    cursor: Number(m.cursor) || 0,
    notes: m.notes || {}, folders: m.folders || {},
    outbox: Array.isArray(m.outbox) ? m.outbox : [],
    pending: m.pending || {}, conflicts: Array.isArray(m.conflicts) ? m.conflicts : []
  };
}
const clone = (x) => JSON.parse(JSON.stringify(x));

/* server row -> app note (server-only columns rev/deleted/user dropped) */
function fromRemote(rn) {
  let atts = rn.attachments;
  if (typeof atts === 'string') { try { atts = JSON.parse(atts || '[]'); } catch (e) { atts = []; } }
  return {
    id: rn.id, title: rn.title || '', html: rn.html || '', folder: rn.folder == null ? null : rn.folder,
    updated: Number(rn.updated) || 0, attachments: Array.isArray(atts) ? atts : [],
    fontSize: rn.fontSize == null ? null : rn.fontSize, archived: !!rn.archived,
    icon: rn.icon == null ? null : rn.icon, favorite: !!rn.favorite
  };
}
/* app note -> PUT /note body (same field set the pre-engine client sent) */
function toBody(n) {
  return {
    id: n.id, updated: n.updated || 0, title: n.title || '', html: n.html || '',
    folder: n.folder || null, fontSize: n.fontSize || null, archived: !!n.archived,
    icon: typeof n.icon === 'string' ? n.icon.slice(0, 64) : null, favorite: !!n.favorite,
    attachments: (n.attachments || []).map((a) => ({ id: a.id, name: a.name, type: a.type, size: a.size, added: a.added }))
  };
}

/* equal in every pushed field except the `updated` stamp */
function sameContent(a, b) {
  const x = toBody(a), y = toBody(b);
  x.updated = y.updated = 0;
  return JSON.stringify(x) === JSON.stringify(y);
}

/* Metadata (archive, favourite, folder, icon, font size) is LWW; only changes to
   the document need a fork. Compare attachments as sent, without local fields. */
function sameDocumentContent(a, b) {
  const x = toBody(a), y = toBody(b);
  return x.title === y.title && x.html === y.html && JSON.stringify(x.attachments) === JSON.stringify(y.attachments);
}

function stamp(t) {
  const d = new Date(t), p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function conflictTitle(title, device, t) { return (title || 'Untitled') + ' (conflict · ' + device + ' · ' + stamp(t) + ')'; }

/* working copy of local state for one merge: ordered arrays + id index */
function Ctx(st) {
  const notes = (st.notes || []).slice(), folders = (st.folders || []).slice();
  const c = {
    notes, folders, changed: false, touched: new Set(),
    getN: (id) => notes.find((n) => n.id === id) || null,
    getF: (id) => folders.find((f) => f.id === id) || null,
    putN(n) { notes.unshift(n); c.changed = true; c.touched.add(n.id); },          // new notes lead, as in the app
    replaceN(id, n) { const i = notes.findIndex((x) => x.id === id); if (i >= 0) notes[i] = Object.assign({}, notes[i], n); else notes.unshift(n); c.changed = true; c.touched.add(id); },
    insertAfterN(id, n) { const i = notes.findIndex((x) => x.id === id); notes.splice(i >= 0 ? i + 1 : 0, 0, n); c.changed = true; c.touched.add(n.id); },
    removeN(id) { const i = notes.findIndex((x) => x.id === id); if (i >= 0) { notes.splice(i, 1); c.changed = true; c.touched.add(id); } },
    putF(f) { folders.push(f); c.changed = true; },
    replaceF(id, f) { const i = folders.findIndex((x) => x.id === id); folders[i] = Object.assign({}, folders[i], f); c.changed = true; },
    removeF(id) { const i = folders.findIndex((x) => x.id === id); if (i >= 0) { folders.splice(i, 1); c.changed = true; } },
    state() { return { notes, folders }; }
  };
  return c;
}

function create(opts) {
  const store = opts.store;
  // pullOnly: a guard at the wire, not just a skipped step — any non-GET throws
  const transport = opts.pullOnly && typeof opts.transport === 'function'
    ? (method, path, body) => { if (method !== 'GET') throw new Error('pull-only: refusing ' + method + ' ' + path); return opts.transport(method, path, body); }
    : opts.transport;
  if (typeof transport !== 'function' || !store) throw new Error('NoetSyncEngine: transport and store are required');
  const device = opts.device || 'web';
  const lww = opts.lww || (() => false);
  const isEditing = opts.isEditing || (() => false);
  const emit = (ev) => { try { opts.onEvent && opts.onEvent(ev); } catch (e) {} };
  const now = opts.now || (() => Date.now());
  const newId = opts.newId || (() => 'n' + now() + 'c' + Math.random().toString(36).slice(2, 7));
  const pageSize = opts.pageSize || PAGE;
  // wrapped, not method-borrowed: browsers throw "Illegal invocation" when a timer
  // function is called with `this` = some other object (Node does not — the web E2E caught it)
  const T = opts.timers || {
    setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h),
    setInterval: (f, ms) => setInterval(f, ms), clearInterval: (h) => clearInterval(h)
  };
  const random = opts.random || Math.random;

  // ids this engine instance has HELD (local at first read, pulled, pushed, forked).
  // Only those may become delete ops: a shadow surviving a storage reset must never
  // tombstone live server rows (the 2026-09-07 incident that tombstoned 15 notes).
  let seenN = null, seenF = null;

  let running = null, again = false, stopped = true, wired = false;
  let failures = 0, retryTimer = null, debounceTimer = null, pollTimer = null;
  const maxFailures = opts.maxFailures || MAX_FAILURES;
  const status = { state: 'idle', err: '', lastOk: 0, gaveUp: false, failures: 0 };

  /* ---------------------------------------------------------------- io ---- */
  async function call(method, path, body) {
    const r = await transport(method, path, body);
    if (r.status === 409 && r.json && r.json.note) return { conflict: r.json.note };
    if (r.status < 200 || r.status >= 300 || !r.json || r.json.ok === false) {
      const e = new Error((r.json && r.json.error) || ('HTTP ' + r.status)); e.status = r.status; throw e;
    }
    return r.json;
  }
  async function loadMeta() { return normMeta(clone((await store.readMeta()) || null)); }
  async function readState() {
    const st = await store.readState();
    if (!st || !Array.isArray(st.notes)) { const e = new Error('local state not ready'); e.notReady = true; throw e; }
    if (!seenN) {
      seenN = new Set(st.notes.map((n) => n.id));
      seenF = new Set((st.folders || []).map((f) => f.id));
    }
    return st;
  }
  async function commit(ctx, meta, why) {
    // info.touched = note ids this merge changed: a live UI re-bases every OTHER note
    // on its own newer copy, so a keystroke landing mid-cycle is never overwritten
    await store.commit(ctx && ctx.changed ? ctx.state() : null, meta, { touched: ctx ? Array.from(ctx.touched) : [] });
    if (ctx && ctx.changed) emit({ type: 'applied', why, ids: Array.from(ctx.touched) });
  }

  const dirtyN = (n, S) => !S || S.updated == null || (n.updated || 0) !== S.updated;
  const dirtyF = (f, S) => !S || S.sig == null || folderSig(f) !== S.sig;
  const opIndex = (meta, kind, id) => meta.outbox.findIndex((o) => o.kind === kind && o.target === id);

  /* ------------------------------------------------------------ merging ---- */
  /* one incoming server note row, from a /sync page, a PUT 409, a DELETE 409, or a
     deferred (typing) apply. Returns nothing; mutates ctx + meta. */
  function mergeNote(ctx, meta, rn) {
    const id = rn.id, rev = Number(rn.rev) || 0;
    const S = meta.notes[id];
    if (S && rev <= S.rev) return;                                  // echo or older
    const L = ctx.getN(id);
    const inc = rn.deleted ? null : fromRemote(rn);

    if (L && isEditing(id)) { meta.pending[id] = rn; return; }       // under the caret: defer, never drop (defect 4)
    delete meta.pending[id];

    if (lww(id)) {                                                   // clipboard note: LWW, never deleted
      if (!inc) { meta.notes[id] = { rev, updated: S ? S.updated : null }; return; }
      if (!L) { ctx.putN(inc); meta.notes[id] = { rev, updated: inc.updated }; seenN.add(id); return; }
      if (inc.updated > (L.updated || 0)) { ctx.replaceN(id, inc); meta.notes[id] = { rev, updated: inc.updated }; }
      else if (inc.updated === (L.updated || 0)) meta.notes[id] = { rev, updated: inc.updated };
      else meta.notes[id] = { rev, updated: S ? S.updated : null };  // local newer: stays dirty, base advances
      return;
    }

    if (!L) {
      const oi = opIndex(meta, 'deleteNote', id);
      if (oi >= 0) {
        if (rev <= meta.outbox[oi].baseRev) return;                  // not newer than what we deleted
        meta.outbox.splice(oi, 1);
        if (!inc) { delete meta.notes[id]; return; }                 // both deleted
        ctx.putN(inc); meta.notes[id] = { rev, updated: inc.updated }; seenN.add(id);   // edit beats delete
        emit({ type: 'restored', id, title: inc.title });
        return;
      }
      if (!inc) { delete meta.notes[id]; return; }
      if (!(inc.updated > 0)) return;                                // never materialise empty stubs
      ctx.putN(inc); meta.notes[id] = { rev, updated: inc.updated }; seenN.add(id);
      return;
    }

    const dirty = dirtyN(L, S);
    if (!inc) {
      if (!dirty) { ctx.removeN(id); delete meta.notes[id]; return; }
      meta.notes[id] = { rev, updated: null, deleted: 1 };           // keep local; the push revives it
      return;
    }
    if (!dirty) { ctx.replaceN(id, inc); meta.notes[id] = { rev, updated: inc.updated }; return; }
    // same content, different stamp (e.g. two devices reparenting after one folder delete):
    // nothing to fork — take the server row
    if (sameContent(L, inc)) { ctx.replaceN(id, inc); meta.notes[id] = { rev, updated: inc.updated }; return; }

    if (sameDocumentContent(L, inc)) {
      // A stale/missing shadow can 409 on metadata alone. Advance the base while
      // keeping a newer local stamp dirty so the existing push passes retry it.
      if ((L.updated || 0) <= inc.updated) ctx.replaceN(id, inc);
      meta.notes[id] = { rev, updated: inc.updated };
      return;
    }
    if (inc.updated === (L.updated || 0)) { meta.notes[id] = { rev, updated: inc.updated }; return; }   // our lost-response echo

    // edit-edit conflict: server copy keeps the id, the local edit forks beside it
    const diagnostics = { baseRev: S ? S.rev : null, serverRev: rev, hadShadow: !!S };
    const t = now();
    const forkId = newId();
    const fork = Object.assign({}, L, { id: forkId, title: conflictTitle(L.title, device, t), updated: t });
    ctx.replaceN(id, inc);
    ctx.insertAfterN(id, fork);
    seenN.add(forkId);
    meta.notes[id] = { rev, updated: inc.updated };
    meta.conflicts.push(Object.assign({ noteId: id, forkId, at: t, seen: 0 }, diagnostics));
    if (meta.conflicts.length > 200) meta.conflicts.splice(0, meta.conflicts.length - 200);
    emit(Object.assign({ type: 'conflict', id, forkId, title: inc.title, forkTitle: fork.title }, diagnostics));
  }

  function mergeFolder(ctx, meta, rf) {
    const id = rf.id, rev = Number(rf.rev) || 0;
    const S = meta.folders[id];
    if (S && rev <= S.rev) return;
    const L = ctx.getF(id);
    const inc = rf.deleted ? null : { id, name: rf.name || '', parent: rf.parent || null, favorite: !!rf.favorite };
    if (!L) {
      const oi = opIndex(meta, 'deleteFolder', id);
      if (oi >= 0) {
        if (rev <= (meta.outbox[oi].baseRev || 0)) return;
        meta.outbox.splice(oi, 1);
        if (!inc) { delete meta.folders[id]; return; }
        ctx.putF(inc); meta.folders[id] = { rev, sig: folderSig(inc) }; seenF.add(id);   // edit beats delete
        emit({ type: 'restored', folder: true, id, title: inc.name });
        return;
      }
      if (!inc) { delete meta.folders[id]; return; }
      ctx.putF(inc); meta.folders[id] = { rev, sig: folderSig(inc) }; seenF.add(id);
      return;
    }
    const dirty = dirtyF(L, S);
    if (!inc) {
      if (dirty) { meta.folders[id] = { rev, sig: null }; return; }  // local edit wins; push revives
      // mirror the app's deleteFolder: children and notes move up, nothing orphans
      // The moves are LOCAL CHANGES and must be pushed (QA M2): the server rows still point
      // at the deleted folder, and every other device (plus the MCP/web readers) would
      // keep seeing that. A moved note gets a bumped `updated` (dirty -> PUT); a moved
      // child folder keeps its old sig (dirty -> PUT). Two devices doing the same move
      // push identical content, which mergeNote accepts without a conflict copy.
      const parent = L.parent || null;
      for (const f of ctx.folders.slice()) if (f.parent === id) ctx.replaceF(f.id, { parent });
      for (const n of ctx.notes) if (n.folder === id) ctx.replaceN(n.id, { folder: parent, updated: Math.max(now(), (n.updated || 0) + 1) });
      ctx.removeF(id); delete meta.folders[id];
      return;
    }
    const sig = folderSig(inc);
    if (!dirty || folderSig(L) === sig) { ctx.replaceF(id, inc); meta.folders[id] = { rev, sig }; return; }
    meta.folders[id] = { rev, sig: S ? S.sig : null };               // both changed: local wins, re-push
  }

  /* --------------------------------------------------------- local scan ---- */
  /* local deletions -> durable outbox ops; deferred remote rows -> apply when the
     caret has left the note. Local-only: runs (and commits) even when offline. */
  async function prepare(meta) {
    const st = await readState();
    const ctx = Ctx(st);
    const haveN = new Set(ctx.notes.map((n) => n.id));
    const haveF = new Set(ctx.folders.map((f) => f.id));
    let dirtyMeta = false;
    /* a delete still queued for a note that is here again (restored from the Trash) is cancelled,
       and the note goes back to the revision it was deleted at, so its push is an ordinary update */
    for (const op of meta.outbox.slice()) {
      if (op.kind !== 'deleteNote' || !haveN.has(op.target)) continue;
      meta.outbox.splice(meta.outbox.indexOf(op), 1);
      if (!meta.notes[op.target]) meta.notes[op.target] = { rev: op.baseRev || 0, updated: null };
      dirtyMeta = true;
    }
    for (const id of Object.keys(meta.notes)) {
      if (haveN.has(id) || lww(id)) continue;
      const S = meta.notes[id];
      if (!S.deleted && seenN.has(id) && opIndex(meta, 'deleteNote', id) < 0) {
        meta.outbox.push({ kind: 'deleteNote', target: id, baseRev: S.rev, at: now() });
      }
      if (seenN.has(id)) { delete meta.notes[id]; dirtyMeta = true; }
    }
    for (const id of Object.keys(meta.folders)) {
      if (haveF.has(id)) continue;
      const S = meta.folders[id];
      if (S.sig != null && seenF.has(id) && opIndex(meta, 'deleteFolder', id) < 0) {
        meta.outbox.push({ kind: 'deleteFolder', target: id, baseRev: S.rev, at: now() });
      }
      if (seenF.has(id)) { delete meta.folders[id]; dirtyMeta = true; }
    }
    for (const id of Object.keys(meta.pending)) {
      if (isEditing(id)) continue;
      const rn = meta.pending[id];
      delete meta.pending[id]; dirtyMeta = true;
      mergeNote(ctx, meta, rn);
    }
    if (dirtyMeta || ctx.changed) await commit(ctx, meta, 'prepare');
  }

  /* --------------------------------------------------------------- pull ---- */
  async function pull(meta) {
    for (let guard = 0; guard < 1e6; guard++) {
      const j = await call('GET', '/sync?since=' + meta.cursor + '&limit=' + pageSize);
      const st = await readState();
      const ctx = Ctx(st);
      for (const rf of (j.folders || [])) mergeFolder(ctx, meta, rf);
      for (const rn of (j.notes || [])) mergeNote(ctx, meta, rn);
      // the cursor rides the SAME commit as the rows it covers — never ahead of them
      // (store.commit writes state first, meta second: a crash between the two
      // leaves applied rows under the OLD cursor, and the replay is idempotent)
      meta.cursor = Math.max(meta.cursor, Number(j.rev) || 0);
      await commit(ctx, meta, 'pull');
      emit({ type: 'progress', dir: 'down', n: (j.notes || []).length + (j.folders || []).length, cursor: meta.cursor, more: !!j.more });
      if (!j.more) return;
    }
  }

  /* --------------------------------------------------------------- push ---- */
  async function pushFolders(meta) {
    const st = await readState();
    let n = 0;
    for (const f of (st.folders || [])) {
      const S = meta.folders[f.id];
      if (!dirtyF(f, S)) continue;
      const sig = folderSig(f);
      const r = await call('PUT', '/folder', { id: f.id, name: f.name, parent: f.parent || null, favorite: !!f.favorite, updated: now() });
      meta.folders[f.id] = { rev: Number(r.rev) || 0, sig };
      seenF.add(f.id);
      await commit(null, meta);
      n++;
    }
    return n;
  }

  async function pushNotes(meta) {
    const st = await readState();
    const todo = st.notes.filter((n) => !meta.pending[n.id] && dirtyN(n, meta.notes[n.id]));
    const conflicts = [];
    let n = 0, i = 0, err = null;
    async function worker() {
      while (i < todo.length && !err) {
        const note = todo[i++];
        const body = toBody(note);
        const S = meta.notes[note.id];
        body.baseRev = S ? S.rev : 0;
        try {
          const r = await call('PUT', '/note', body);
          if (r.conflict) { conflicts.push(r.conflict); continue; }
          meta.notes[note.id] = { rev: Number(r.rev) || 0, updated: body.updated };
          seenN.add(note.id);
          n++;
          emit({ type: 'progress', dir: 'up', n: 1 });
        } catch (e) { err = e; }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PUSH_CONCURRENCY, todo.length) }, worker));
    if (n) await commit(null, meta);
    if (conflicts.length) {
      const ctx = Ctx(await readState());
      for (const row of conflicts) mergeNote(ctx, meta, row);
      await commit(ctx, meta, 'conflict');
      n += conflicts.length;
    }
    if (err) throw err;
    return { n, conflicts: conflicts.length };
  }

  async function flushOutbox(meta) {
    let n = 0;
    const ops = meta.outbox.slice().sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'deleteNote' ? -1 : 1));
    for (const op of ops) {
      if (meta.outbox.indexOf(op) < 0) continue;
      if (op.kind === 'deleteNote') {
        /* restored during this cycle: the next one's prepare() cancels the delete */
        if (!lww(op.target) && (await readState()).notes.some((n) => n.id === op.target)) continue;
        const r = await call('DELETE', '/note?id=' + encodeURIComponent(op.target) + '&baseRev=' + (op.baseRev || 0));
        if (r.conflict) {
          const ctx = Ctx(await readState());
          mergeNote(ctx, meta, r.conflict);                          // drops the op, restores the note
          const oi = meta.outbox.indexOf(op); if (oi >= 0) meta.outbox.splice(oi, 1);
          await commit(ctx, meta, 'restored');
        } else {
          meta.outbox.splice(meta.outbox.indexOf(op), 1);
          await commit(null, meta);
        }
      } else if (op.kind === 'deleteFolder') {
        await call('DELETE', '/folder?id=' + encodeURIComponent(op.target));
        meta.outbox.splice(meta.outbox.indexOf(op), 1);
        await commit(null, meta);
      } else {
        meta.outbox.splice(meta.outbox.indexOf(op), 1);              // unknown op kind: drop, never wedge
        await commit(null, meta);
      }
      n++;
    }
    return n;
  }

  async function uploads() { if (opts.uploads) return (await opts.uploads()) || 0; return 0; }

  /* ------------------------------------------------------------- cycle ---- */
  async function runCycle() {
    const meta = await loadMeta();
    await prepare(meta);
    await pull(meta);
    // read-only mode (test builds pointed at prod): pull, never write to the service
    if (opts.pullOnly) return 0;
    await uploads();
    let pushed = await pushFolders(meta);
    // a 409 turns into a conflict copy (a NEW dirty note): push again so the copy
    // lands in this cycle too; bounded so a pathological server cannot spin us
    for (let pass = 0; pass < 3; pass++) {
      const r = await pushNotes(meta);
      pushed += r.n;
      if (!r.conflicts) break;
    }
    pushed += await flushOutbox(meta);
    if (pushed) await pull(meta);                                    // "push pulls first", then settle
    return pushed;
  }

  function setStatus(state, err) {
    status.state = state; status.err = err || '';
    if (state === 'ok') status.lastOk = now();
    emit({ type: 'status', state, err: status.err });
  }

  /* single-flight: concurrent requests coalesce into one follow-up cycle */
  function sync() {
    if (running) { again = true; return running; }
    running = (async () => {
      let result;
      try {
        do {
          again = false;
          setStatus('syncing');
          result = await runCycle();
        } while (again);
        failures = 0; status.failures = 0; status.gaveUp = false;
        setStatus('ok');
      } catch (e) {
        if (!e.notReady) failures++;
        status.failures = failures;
        const msg = e.message || String(e);
        if (!e.notReady && failures >= maxFailures) {
          status.gaveUp = true;
          T.clearTimeout(retryTimer); retryTimer = null;
          // a local edit's debounce armed before this failure would run one more cycle (and
          // toast again): giving up disarms it too
          T.clearTimeout(debounceTimer); debounceTimer = null;
          setStatus('err', 'stopped retrying after ' + failures + ' failed attempts — ' + msg);
        } else {
          setStatus(e.notReady ? 'waiting' : 'err', msg);
          scheduleRetry(e.notReady);
        }
        throw e;
      } finally {
        running = null;
      }
      return result;
    })();
    return running;
  }
  const kickSilently = () => sync().catch(() => {});

  function backoffDelay() {
    const base = Math.min(BACKOFF_BASE * Math.pow(2, Math.max(0, failures - 1)), BACKOFF_CAP);
    return Math.round(base * (0.8 + 0.4 * random()));
  }
  function scheduleRetry(short) {
    if (stopped || status.gaveUp) return;
    T.clearTimeout(retryTimer);
    retryTimer = T.setTimeout(() => { retryTimer = null; kickSilently(); }, short ? 1000 : backoffDelay());
  }

  /* reconnect triggers (§8): network back / app resume reset the backoff */
  function kick(reason) {
    if (stopped) return Promise.resolve();
    if (reason === 'online' || reason === 'resume' || reason === 'manual') { failures = 0; status.gaveUp = false; T.clearTimeout(retryTimer); retryTimer = null; }
    // gave up: any other kick ('blur', 'local') is a no-op. Running a cycle here counted a
    // failure and re-toasted "stopped retrying" on every editor blur (phase 8, iOS sim)
    else if (status.gaveUp) return Promise.resolve();
    return sync().catch(() => {});
  }
  /* a local edit: debounce, then cycle (the cycle's first step records deletes
     durably even when the network is down) */
  function localChange() {
    if (stopped || status.gaveUp) return;   // gave up: only an explicit kick re-arms
    T.clearTimeout(debounceTimer);
    debounceTimer = T.setTimeout(() => { debounceTimer = null; kickSilently(); }, opts.debounceMs || DEBOUNCE_MS);
  }

  function start() {
    if (!stopped) return;
    stopped = false;
    const tr = opts.triggers;
    if (tr && tr.onReconnect && !wired) { wired = true; tr.onReconnect((why) => kick(why || 'online')); }
    pollTimer = T.setInterval(() => {
      // poll while foreground and green; a failing engine is on its backoff timer instead
      if (retryTimer || status.gaveUp) return;
      if (tr && tr.foreground && !tr.foreground()) return;
      kickSilently();
    }, opts.pollMs || POLL_MS);
    kickSilently();
  }
  function stop() {
    stopped = true;
    T.clearInterval(pollTimer); T.clearTimeout(retryTimer); T.clearTimeout(debounceTimer);
    pollTimer = retryTimer = debounceTimer = null;
  }

  return {
    sync, kick, localChange, start, stop, status,
    idle: () => (running || Promise.resolve()).catch(() => {}),
    async meta() { return loadMeta(); }
  };
}

/* One-time seed from the pre-engine web keys (plan §8 migration): lastPushed[id]
   seeds S.updated with S.rev = 0, so an old-dirty note's first push takes the
   server's conflict-check path (a fork if the content truly differs — safe).
   Old merge() recorded folder sigs as "name|parent" while push compared
   "name|parent|fav" (defect 6); a 2-part sig that still matches the local folder is
   upgraded so the migration itself does not re-push every folder. */
function migrateLegacy(o) {
  const m = emptyMeta();
  m.cursor = Number(o.cursor) || 0;
  for (const id of Object.keys(o.pushed || {})) m.notes[id] = { rev: 0, updated: Number(o.pushed[id]) || 0 };
  const local = {};
  for (const f of (o.folders || [])) local[f.id] = f;
  for (const id of Object.keys(o.pushedF || {})) {
    let sig = String(o.pushedF[id]);
    const f = local[id];
    // (only for non-favourites: a 2-part sig says nothing about the flag, so a
    // favourite pushes once rather than risk the server missing it)
    if (f && !f.favorite && sig.split('|').length === 2 && sig ===String(f.name || '') + '|' + (f.parent || '')) sig = folderSig(f);
    m.folders[id] = { rev: 0, sig };
  }
  return m;
}

/* fetch with a NO-PROGRESS timeout (QA 2026-09-23 D1). A plain fetch() has no timeout:
   one stalled request (tailnet flap, proxy that accepts and never answers) left the
   engine's single-flight cycle awaiting forever — "syncing", nothing moving, until an
   app restart. Here the response HEAD must arrive within `headMs` (which also covers
   sending the request body: fetch exposes no upload progress, so size headMs to the
   largest body — one 8 MB chunk), and after that every body chunk must arrive within
   `idleMs` of the previous one, so a long download that keeps moving never times out.
   A timeout rejects with err.timeout = true, shaped like any network error: callers
   retry with backoff and never treat it as an answer. Returns a fully-read Response. */
const TIMEOUT = { headMs: 30000, idleMs: 30000, uploadHeadMs: 120000 };
async function timedFetch(url, init, o) {
  o = o || {};
  const f = o.fetch || (typeof fetch === 'function' ? fetch : null);
  const headMs = o.headMs || TIMEOUT.headMs, idleMs = o.idleMs || TIMEOUT.idleMs;
  const ac = new AbortController();
  const outer = init && init.signal;
  if (outer) { if (outer.aborted) ac.abort(); else outer.addEventListener('abort', () => ac.abort(), { once: true }); }
  let timer = null, timedOut = 0, reader = null;
  const arm = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = ms; ac.abort();
      if (reader) { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (e) {} }   // some engines ignore abort once the head is in
    }, ms);
  };
  const timeoutErr = () => {
    const e = new Error('network timeout (no progress for ' + Math.round(timedOut / 1000) + ' s)');
    e.name = 'TimeoutError'; e.timeout = true; return e;
  };
  arm(headMs);
  let r;
  try { r = await f(url, Object.assign({}, init, { signal: ac.signal })); }
  catch (e) { clearTimeout(timer); throw timedOut ? timeoutErr() : e; }
  if (!r.body || typeof r.body.getReader !== 'function' || [101, 204, 205, 304].indexOf(r.status) >= 0) { clearTimeout(timer); return r; }
  const parts = [];
  try {
    reader = r.body.getReader();
    for (;;) {
      arm(idleMs);
      const x = await reader.read();
      if (timedOut) throw timeoutErr();   // cancel() resolves the pending read as done: never a short body
      if (x.done) break;
      parts.push(x.value);
    }
  } catch (e) { throw timedOut ? timeoutErr() : e; }
  finally { clearTimeout(timer); }
  return new Response(new Blob(parts), { status: r.status, statusText: r.statusText, headers: r.headers });
}

/* ------------------------------------------------ local store writes (web) ----
   Plain JSON under `key` (catnotes.v1); when that no longer fits, the deflated copy
   `compressed` ('Z1…', produced by the caller) under key+'z'. The compressed write
   used to run while the old plain copy still held its ~quota of bytes, so it could
   never fit: now, if it does not, the plain copy is freed and the write retried — and
   if it STILL does not fit the plain copy is put back, so a failure never leaves zero
   copies. Throws the storage error on failure; callers must surface it. */
function writeCompressed(ls, key, compressed) {
  try { ls.setItem(key + 'z', compressed); }
  catch (e1) {
    const old = ls.getItem(key);
    if (old == null) throw e1;
    ls.removeItem(key);
    try { ls.setItem(key + 'z', compressed); }
    catch (e2) { try { ls.setItem(key, old); } catch (e3) {} throw e2; }
  }
  ls.removeItem(key);   // the compressed copy landed — the stale plain copy must go
}
const isQuotaError = (e) => !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
  e.code === 22 || e.code === 1014 || /quota|exceeded the quota/i.test(String(e.message || e)));
/* the reason a local write failed, in words the owner can act on */
function describeStoreError(e) {
  if (isQuotaError(e)) return 'This browser is out of storage for noet — changes are not being saved locally. Keep this tab open, use Export all to save a copy, then free up browser storage.';
  return 'Saving on this device failed (' + ((e && e.message) || e) + ') — changes are not being saved locally. Keep this tab open, use Export all to save a copy, then reload.';
}
/* the one-line cloud status. "up to date" ONLY when the last cycle (pull included)
   completed, nothing is queued in the outbox, and the last local store write succeeded. */
function statusLine(s) {
  if (s.storeErr) return 'error: ' + s.storeErr;
  if (s.state === 'err') return 'error: ' + s.err + (s.gaveUp ? ' — use "Retry sync" to try again' : ' — retrying');
  if (!s.lastOk) return 'starting…';
  if (s.state === 'syncing' || s.state === 'waiting') return 'syncing…';
  if (s.outbox > 0) return s.outbox + ' change' + (s.outbox === 1 ? '' : 's') + ' waiting to upload';
  return 'up to date';
}

return { create, folderSig, conflictTitle, fromRemote, toBody, emptyMeta, migrateLegacy, timedFetch, TIMEOUT,
  writeCompressed, isQuotaError, describeStoreError, statusLine, MAX_FAILURES };
});
