/* Row-store core (storage plan §2.2) against memBackend — the same op planner the IndexedDB
 * backend uses (planOps), so these pin the web store's semantics without a browser:
 * diff, ord moves, delete-with-outbox, rollback restore, guardRebase, atomic commit,
 * the engine-removed path, and the one-time localStorage move (§2.5).
 * Real-engine behaviour (transactions, quota, WebKit) is tests/web/store-idb.mjs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPlatform, fakeLocalStorage, NOW } from './helpers.mjs';

// vm-realm objects: compare as plain JSON (deepStrictEqual checks prototypes)
const eq = (a, b, m) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
const note = (id, o = {}) => Object.assign({ id, title: 'T ' + id, html: '<p>' + id + '</p>', folder: null, updated: 1000, attachments: [] }, o);
const S = (notes, folders = [], ui = {}) => Object.assign({ activeId: notes[0] && notes[0].id, tabs: [] }, ui, { notes, folders });

function mk() {
  const { P, ctx } = loadPlatform({ engine: true });
  const { makeRowStore, memBackend } = P.internals;
  const B = memBackend();
  const calls = [];
  const exec0 = B.exec;
  B.exec = (ops) => { calls.push(ops.map((o) => Object.assign({}, o, { obj: undefined }))); return exec0(ops); };
  const fails = [];
  let oks = 0;
  const store = makeRowStore(B, { onFail: (e) => fails.push(e), onOk: () => { oks++; } });
  return { P, ctx, B, store, calls, fails, oks: () => oks };
}
const rows = (B, t) => Array.from(B.data[t].values());
const outbox = (B) => rows(B, 'outbox').map((r) => r.kind + ':' + r.target + '@' + r.base_rev);

test('core: first save writes rows, positions and ui; a no-op save writes nothing', async () => {
  const { B, store, calls } = mk();
  assert.equal(await store.load(), null, 'empty store loads as null');
  const st = S([note('a'), note('b')], [{ id: 'f1', name: 'F' }], { flavor: 'latte' });
  store.save(st); await store.flush();
  eq(rows(B, 'notes').map((r) => r.id), ['a', 'b']);
  eq(rows(B, 'note_meta').map((r) => [r.id, r.ord]), [['a', 0], ['b', 1]]);
  assert.equal(B.data.ui.get('flavor').v, '"latte"');
  const n = calls.length;
  store.save(st); await store.flush();
  assert.equal(calls.length, n, 'unchanged state issues no transaction');
  const re = await store.load();
  eq(re.notes, st.notes);
  assert.equal(re.flavor, 'latte');
});

test('core: a new note at the top MOVES rows (setOrd) instead of rewriting them', async () => {
  const { B, store, calls } = mk();
  const a = note('a'), b = note('b');
  store.save(S([a, b])); await store.flush();
  calls.length = 0;
  store.save(S([note('c'), a, b])); await store.flush();
  const ops = calls[0];
  eq(ops.filter((o) => o.t === 'upsertRow').map((o) => o.id), ['c']);
  eq(ops.filter((o) => o.t === 'setOrd').map((o) => o.id + '@' + o.ord), ['a@1', 'b@2']);
  eq((await store.load()).notes.map((n) => n.id), ['c', 'a', 'b']);
});

test('core: in-place mutation without an updated bump is still written (tuple check)', async () => {
  const { B, store } = mk();
  const a = note('a');
  store.save(S([a])); await store.flush();
  a.archived = true;
  store.save(S([a])); await store.flush();
  assert.equal(B.data.notes.get('a').obj.archived, true);
});

test('core: delete-with-outbox — deleting a synced row queues its delete op in the same transaction; an unsynced row does not', async () => {
  const { B, store, calls } = mk();
  store.save(S([note('a'), note('b'), note('c')], [{ id: 'f1', name: 'F' }])); await store.flush();
  const m = await store.readMeta();
  m.notes = { a: { rev: 7, updated: 1000 } };
  m.folders = { f1: { rev: 9, sig: 'F||0' } };
  await store.commit(null, m);
  calls.length = 0;
  store.save(S([note('c')], [])); await store.flush();
  assert.equal(calls.length, 1, 'one transaction');
  eq(outbox(B).sort(), ['deleteFolder:f1@9', 'deleteNote:a@7'], 'synced rows queue delete ops (b had no shadow: none)');
  eq(rows(B, 'notes').map((r) => r.id), ['c']);
  eq(rows(B, 'note_meta').map((r) => r.id), ['c'], 'the shadow went with its row');
  const m2 = await store.readMeta();
  eq(m2.outbox.map((o) => o.target).sort(), ['a', 'f1']);
  assert.equal(m2.notes.a, undefined, 'no shadow outlives its row');
});

test('core: an engine-removed row (clean remote delete) drops its shadow instead of queuing a delete', async () => {
  const { B, store } = mk();
  store.save(S([note('a'), note('b')])); await store.flush();
  const m = await store.readMeta();
  m.notes = { a: { rev: 3, updated: 1000 }, b: { rev: 4, updated: 1000 } };
  await store.commit(null, m);
  const m2 = await store.readMeta();
  delete m2.notes.a;                       // the engine applied the server's delete
  await store.commit(S([note('b')]), m2, { touched: ['a'] });
  eq(outbox(B), [], 'no delete op for a row the server already deleted');
  eq(rows(B, 'notes').map((r) => r.id), ['b']);
});

test('core: rollback restore — a failed transaction changes nothing, is reported, and the retry re-derives the same upserts AND deletes', async () => {
  const { B, store, fails, calls } = mk();
  store.save(S([note('a'), note('b')])); await store.flush();
  const m = await store.readMeta();
  m.notes = { b: { rev: 5, updated: 1000 } };
  await store.commit(null, m);
  B.failNext = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
  store.save(S([note('c'), note('a', { html: '<p>A2</p>', updated: 2000 })])); await store.flush();
  assert.equal(fails.length, 1, 'the failure was reported (StoreHealth)');
  assert.equal(fails[0].name, 'QuotaExceededError');
  eq(rows(B, 'notes').map((r) => r.id).sort(), ['a', 'b'], 'nothing applied');
  eq(outbox(B), []);
  calls.length = 0;
  await store.flush();                     // the retry (normally on the backoff timer)
  assert.equal(calls.length, 1);
  eq(rows(B, 'notes').map((r) => r.id).sort(), ['a', 'c']);
  assert.equal(B.data.notes.get('a').obj.html, '<p>A2</p>');
  eq(outbox(B), ['deleteNote:b@5'], 'the retry still deletes b and queues its op');
});

test('core: atomic commit — a failed commit leaves neither rows nor cursor changed', async () => {
  const { B, store } = mk();
  store.save(S([note('a')])); await store.flush();
  const m = await store.readMeta();
  m.cursor = 10; m.notes = { a: { rev: 10, updated: 1000 } };
  await store.commit(null, m);
  const m2 = await store.readMeta();
  m2.cursor = 20; m2.notes.x = { rev: 20, updated: 5 };
  B.failNext = new Error('aborted');
  await assert.rejects(store.commit(S([note('x', { updated: 5 }), note('a')]), m2, { touched: ['x'] }));
  assert.equal(B.data.kv.get('cursor').v, '10', 'cursor unchanged');
  eq(rows(B, 'notes').map((r) => r.id), ['a'], 'rows unchanged');
  // and the store is not wedged: the same commit succeeds afterwards
  const m3 = await store.readMeta();
  m3.cursor = 20; m3.notes.x = { rev: 20, updated: 5 };
  await store.commit(S([note('x', { updated: 5 }), note('a')]), m3, { touched: ['x'] });
  assert.equal(B.data.kv.get('cursor').v, '20');
  assert.equal(B.data.note_meta.get('x').s.rev, 20);
});

test('core: beforeCommit test hook throwing aborts the commit cleanly (and is reported)', async () => {
  const { B, store, fails } = mk();
  store.save(S([note('a')])); await store.flush();
  store.testHooks.beforeCommit = () => { throw new Error('kill'); };
  const m = await store.readMeta(); m.cursor = 99;
  await assert.rejects(store.commit(null, m));
  store.testHooks.beforeCommit = null;
  assert.equal(B.data.kv.get('cursor'), undefined);
  assert.equal(fails.length, 1);
  const again = await store.readMeta(); again.cursor = 99;
  await store.commit(null, again);
  assert.equal(B.data.kv.get('cursor').v, '99');
});

test('core: guardRebase — a queued save older than the merge keeps the merged note; a newer edit wins', async () => {
  const { B, store } = mk();
  store.save(S([note('a'), note('b')])); await store.flush();
  const m = await store.readMeta();
  const merged = note('a', { html: '<p>remote</p>', updated: 5000 });
  await store.commit(S([merged, note('b')]), m, { touched: ['a'] });
  store.save(S([note('a'), note('b', { updated: 6000 })])); await store.flush();   // built before the merge
  assert.equal(B.data.notes.get('a').obj.html, '<p>remote</p>', 'pre-merge copy did not revert the merge');
  store.save(S([note('a', { html: '<p>typed</p>', updated: 7000 }), note('b', { updated: 6000 })])); await store.flush();
  assert.equal(B.data.notes.get('a').obj.html, '<p>typed</p>', 'a newer local edit wins');
});

test('core: meta round-trip — pending rows, shadow_x, conflicts and outbox survive a reload', async () => {
  const { store } = mk();
  store.save(S([note('a')])); await store.flush();
  const m = await store.readMeta();
  m.notes = { a: { rev: 1, updated: 1000 }, ghost: { rev: 2, updated: 3 } };
  m.pending = { a: { id: 'a', rev: 4 } };
  m.conflicts = [{ noteId: 'a', forkId: 'a2', at: 5, seen: 0 }];
  m.outbox = [{ kind: 'deleteNote', target: 'z', baseRev: 3, at: 9 }];
  m.cursor = 4;
  await store.commit(null, m);
  const r = await store.readMeta();
  eq(r.notes, { a: { rev: 1, updated: 1000 }, ghost: { rev: 2, updated: 3 } });
  eq(r.pending, { a: { id: 'a', rev: 4 } });
  eq(r.conflicts, [{ noteId: 'a', forkId: 'a2', at: 5, seen: 0 }]);
  eq(r.outbox, [{ kind: 'deleteNote', target: 'z', baseRev: 3, at: 9 }]);
  assert.equal(r.cursor, 4);
});

test('core: read-only store (second tab) never writes', async () => {
  const { B, store } = mk();
  store.save(S([note('a')])); await store.flush();
  store.readOnly = true;
  store.save(S([note('b')])); await store.flush();
  eq(rows(B, 'notes').map((r) => r.id), ['a']);
  await assert.rejects(store.commit(null, await (async () => { store.readOnly = false; const m = await store.readMeta(); store.readOnly = true; return m; })()));
});

/* ---------------------------------------------- one-time localStorage move ---- */
function legacyLib() {
  const notes = [
    note('clean1', { updated: 100 }), note('clean2', { updated: 200 }),
    note('dirty', { updated: 999 }),        // edited since its last push
    note('fresh', { updated: 50 }),         // never pushed (no shadow)
    note('clean3', { updated: 300 }),
    note('clipboard', { updated: 400 })     // clean, but always carried (lww; see migrate)
  ];
  const folders = [{ id: 'fc', name: 'Clean' }, { id: 'fd', name: 'Renamed' }];
  const lib = { notes, folders, activeId: 'dirty', tabs: ['dirty'], flavor: 'latte' };
  const shadow = {
    n: { clean1: { rev: 11, updated: 100 }, clean2: { rev: 12, updated: 200 }, dirty: { rev: 13, updated: 500 }, clean3: { rev: 14, updated: 300 }, clipboard: { rev: 16, updated: 400 }, deleted: { rev: 15, updated: 1 } },
    f: { fc: { rev: 21, sig: 'Clean||0' }, fd: { rev: 22, sig: 'Old||0' } }, p: {}, c: []
  };
  const outboxOps = [{ kind: 'deleteNote', target: 'deleted', baseRev: 15, at: 1 }];
  return {
    'catnotes.v1': JSON.stringify(lib),
    'noet.cloud.shadow': JSON.stringify(shadow), 'noet.cloud.outbox': JSON.stringify(outboxOps),
    'noet.cloud.rev2': '70370', 'noet.cloud.pushed': '{}', 'noet.cloud.pushedF': '{}', 'noet.cloud.on': '1',
    'noet.cloud.atts2': '{"x":1}'
  };
}
function mkMove(init) {
  const ls = fakeLocalStorage(init);
  const { P, ctx } = loadPlatform({ engine: true, localStorage: ls });
  const { makeRowStore, memBackend, migrate } = P.internals;
  const B = memBackend();
  return { ls, B, store: makeRowStore(B, {}), migrate, E: ctx.NoetSyncEngine };
}

test('move (personal): carry ONLY unsynced notes/folders with their own shadows, the outbox, cursor 0 — never foreign shadows', async () => {
  const { ls, B, store, migrate } = mkMove(legacyLib());
  const moved = await migrate(store, { signedIn: true });
  assert.equal(moved.path, 'personal');
  eq(moved.carried, { notes: 3, folders: 1, ops: 1 });
  eq(rows(B, 'notes').map((r) => r.id).sort(), ['clipboard', 'dirty', 'fresh']);
  eq(rows(B, 'folders').map((r) => r.id), ['fd']);
  const m = await store.readMeta();
  assert.equal(m.cursor, 0, 'cursor reset: the engine rebuilds from server');
  eq(Object.keys(m.notes).sort(), ['clipboard', 'dirty'], 'only carried notes keep a shadow (clean1/2/3 and the deleted note: none)');
  eq(m.notes.dirty, { rev: 13, updated: 500 }, 'the carried note keeps its OWN shadow (real baseRev)');
  eq(Object.keys(m.folders), ['fd']);
  eq(m.outbox.map((o) => o.target + '@' + o.baseRev), ['deleted@15']);
  assert.equal(B.data.ui.get('flavor').v, '"latte"', 'ui prefs carried');
  assert.ok(B.data.kv.get('ls_moved'), 'kv.ls_moved written');
  for (const k of ['catnotes.v1', 'catnotes.v1z', 'bearlike.notes.v2', 'noet.cloud.shadow', 'noet.cloud.outbox', 'noet.cloud.rev2', 'noet.cloud.pushed', 'noet.cloud.pushedF']) assert.equal(ls.getItem(k), null, k + ' removed');
  assert.equal(ls.getItem('noet.cloud.on'), '1', 'prefs stay');
  assert.equal(ls.getItem('noet.cloud.atts2'), '{"x":1}', 'atts2 stays in localStorage');
});

test('move (copy): signed out / work copy — the whole library, meta exactly as it was', async () => {
  const { ls, B, store, migrate } = mkMove(legacyLib());
  const moved = await migrate(store, { signedIn: false });
  assert.equal(moved.path, 'copy');
  assert.equal(rows(B, 'notes').length, 6);
  eq((await store.load()).notes.map((n) => n.id), ['clean1', 'clean2', 'dirty', 'fresh', 'clean3', 'clipboard'], 'order kept');
  const m = await store.readMeta();
  assert.equal(m.cursor, 70370, 'cursor carried with the rows it covers');
  eq(m.notes.clean1, { rev: 11, updated: 100 });
  eq(m.notes.deleted, { rev: 15, updated: 1 }, 'a shadow without a row rides shadow_x, as before');
  assert.equal(ls.getItem('catnotes.v1'), null);
});

test('move (copy): a compressed catnotes.v1z library is read', async () => {
  const lib = { notes: [note('z1'), note('z2')], folders: [] };
  const cs = new CompressionStream('deflate-raw');
  const buf = new Uint8Array(await new Response(new Blob([JSON.stringify(lib)]).stream().pipeThrough(cs)).arrayBuffer());
  const { ls, B, store, migrate } = mkMove({ 'catnotes.v1z': 'Z1' + Buffer.from(buf).toString('base64'), 'catnotes.v1': JSON.stringify({ notes: [note('stale')] }) });
  await migrate(store, { signedIn: false });
  eq(rows(B, 'notes').map((r) => r.id), ['z1', 'z2'], 'v1z is the truth over a stale v1');
  assert.equal(ls.getItem('catnotes.v1z'), null);
});

test('move: a failure leaves localStorage untouched and sets no ls_moved', async () => {
  const init = legacyLib();
  init['catnotes.v1'] = '{not json';
  const { ls, B, store, migrate } = mkMove(init);
  await assert.rejects(migrate(store, { signedIn: true }));
  assert.equal(ls.getItem('catnotes.v1'), '{not json');
  assert.ok(ls.getItem('noet.cloud.shadow'));
  assert.equal(B.data.kv.get('ls_moved'), undefined);
  // and a failed TRANSACTION too
  const ok = mkMove(legacyLib());
  ok.B.failNext = new Error('QuotaExceededError');
  await assert.rejects(ok.migrate(ok.store, { signedIn: true }));
  assert.ok(ok.ls.getItem('catnotes.v1'), 'keys kept when the IDB transaction failed');
  assert.equal(ok.B.data.kv.get('ls_moved'), undefined);
  assert.equal(ok.B.data.notes.size, 0);
});

test('move: carried notes push with their real baseRev; the rest rebuild from the server (engine run)', async () => {
  const { store, migrate, E } = mkMove(legacyLib());
  await migrate(store, { signedIn: true });
  // a tiny in-memory server holding the library as server has it
  const server = { rev: 100, notes: new Map(), folders: new Map() };
  const lib = JSON.parse(legacyLib()['catnotes.v1']);
  let r = 10;
  for (const n of lib.notes) if (n.id !== 'fresh') server.notes.set(n.id, Object.assign({}, n, { rev: ++r, updated: n.id === 'dirty' ? 500 : n.updated, html: n.id === 'dirty' ? '<p>server</p>' : n.html }));
  server.notes.get('dirty').rev = 13;
  server.notes.set('deleted', Object.assign(note('deleted', { updated: 1 }), { rev: 15 }));
  for (const f of lib.folders) server.folders.set(f.id, Object.assign({}, f, { rev: 21, name: f.id === 'fd' ? 'Old' : f.name }));
  const reqs = [];
  const transport = async (method, p, body) => {
    reqs.push(method + ' ' + p.split('?')[0] + (body ? ' ' + body.id + '@' + body.baseRev : ''));
    if (method === 'GET') return { status: 200, json: { ok: true, rev: server.rev, more: false, notes: Array.from(server.notes.values()), folders: Array.from(server.folders.values()) } };
    if (method === 'PUT' && p === '/note') { const cur = server.notes.get(body.id); if ((cur ? cur.rev : 0) !== body.baseRev) return { status: 409, json: { ok: false, note: cur } }; server.notes.set(body.id, Object.assign({}, body, { rev: ++server.rev })); return { status: 200, json: { ok: true, rev: server.rev } }; }
    if (method === 'PUT' && p === '/folder') { server.folders.set(body.id, Object.assign({}, body, { rev: ++server.rev })); return { status: 200, json: { ok: true, rev: server.rev } }; }
    if (method === 'DELETE') { const id = decodeURIComponent(/id=([^&]+)/.exec(p)[1]); if (p.startsWith('/note')) server.notes.set(id, { id, deleted: 1, rev: ++server.rev }); return { status: 200, json: { ok: true, rev: server.rev } }; }
    return { status: 404, json: { ok: false } };
  };
  let app = await store.load();
  const eng = E.create({
    transport,
    store: { readState: async () => ({ notes: app.notes, folders: app.folders }), readMeta: () => store.readMeta(), commit: async (st, m) => { if (st) app = Object.assign({}, app, st); await store.commit(st ? app : null, m); } },
    now: () => NOW
  });
  await eng.sync();
  const puts = reqs.filter((x) => x.startsWith('PUT /note')).sort();
  eq(puts, ['PUT /note dirty@13', 'PUT /note fresh@0'], 'exactly the unsynced notes push, each with its own baseRev');
  eq(reqs.filter((x) => x.startsWith('DELETE')), ['DELETE /note'], 'the carried delete op flushes');
  eq(reqs.filter((x) => x.startsWith('PUT /folder')), ['PUT /folder fd@undefined']);
  const held = (await store.load()).notes.map((n) => n.id).sort();
  eq(held, ['clean1', 'clean2', 'clean3', 'clipboard', 'dirty', 'fresh'], 'clean notes rebuilt from the server; the deleted note stays deleted');
  assert.equal(server.notes.get('dirty').html, '<p>dirty</p>', 'the local edit reached the server');
  assert.equal(server.notes.get('deleted').deleted, 1);
});

test('core: saveDurable rejects when the write did not land (the clipboard apply must not advance its markers)', async () => {
  const { B, store } = mk();
  await store.saveDurable(S([note('a')]));
  assert.equal(B.data.notes.size, 1);
  B.failNext = new Error('disk full');
  await assert.rejects(store.saveDurable(S([note('a'), note('b')])), /disk full/);
  store.readOnly = true;
  await assert.rejects(store.saveDurable(S([note('c')])), /read-only/);
});

test('move (personal): a local delete the engine has not queued yet (shadow, no row, no outbox op) is carried as a delete — never resurrected (QA D1)', async () => {
  const init = legacyLib();
  const sh = JSON.parse(init['noet.cloud.shadow']);
  sh.n.goneN = { rev: 31, updated: 7 };                 // synced, then deleted locally before the engine ran
  sh.n.srvDel = { rev: 32, updated: null, deleted: 1 }; // server-deleted marker: not a local delete
  sh.f.goneF = { rev: 33, sig: 'Gone||0' };
  init['noet.cloud.shadow'] = JSON.stringify(sh);
  const { store, migrate } = mkMove(init);
  const moved = await migrate(store, { signedIn: true });
  const m = await store.readMeta();
  eq(m.outbox.map((o) => o.kind + ':' + o.target + '@' + o.baseRev).sort(), ['deleteFolder:goneF@33', 'deleteNote:deleted@15', 'deleteNote:goneN@31']);
  eq(moved.carried.ops, 3);
});
