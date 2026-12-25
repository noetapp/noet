/* Engine behaviour beyond the conflict matrix: offline/reconnect triggers, paging,
 * folders (create/rename/delete, no re-push after pull), deferred remote edits under
 * the caret, the clipboard note's LWW, the tombstone guard, legacy migration. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService } from '../service/helpers.mjs';
import { device, server, memStore, Engine } from './helpers.mjs';
import { call } from '../service/helpers.mjs';

let svc;
before(async () => { svc = await startService(); });
after(() => svc.stop());

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('offline: creates, edits and deletes queue durably and all reach the server after reconnect', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.add({ id: 's-off-a', title: 'a', html: 'a0' });
  phone.add({ id: 's-off-b', title: 'b', html: 'b0' });
  await phone.sync();
  phone.online = false;
  phone.add({ id: 's-off-new', title: 'new', html: 'made offline' });
  phone.edit('s-off-a', { html: 'a1 offline' });
  phone.del('s-off-b');
  await assert.rejects(phone.sync(), /offline/);
  assert.equal(phone.eng.status.state, 'err');
  // a relaunch while still offline must not forget the delete (defect 3)
  phone.relaunch();
  await assert.rejects(phone.sync(), /offline/);
  assert.deepEqual((await phone.eng.meta()).outbox.map((o) => o.target), ['s-off-b']);
  phone.online = true;
  await phone.sync();
  const s = await server(svc);
  assert.equal(s.note('s-off-new').html, 'made offline');
  assert.equal(s.note('s-off-a').html, 'a1 offline');
  assert.equal(s.note('s-off-b').deleted, 1);
  assert.equal((await phone.eng.meta()).outbox.length, 0);
  await web.sync();
  assert.equal(web.note('s-off-b'), null);
  assert.equal(web.note('s-off-new').html, 'made offline');
});

test('reconnect trigger: an online event pushes the offline edit with no further local change', async () => {
  const phone = device(svc, 'iPhone');
  let reconnect = null;
  const timers = {   // inert timers: only the trigger can drive a cycle here
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}
  };
  phone.relaunch({ timers, triggers: { onReconnect: (cb) => { reconnect = cb; }, foreground: () => true } });
  phone.add({ id: 's-trig', title: 'trig', html: 'before' });
  phone.eng.start();
  await phone.eng.idle();
  assert.equal((await server(svc)).note('s-trig').html, 'before');
  phone.online = false;
  phone.edit('s-trig', { html: 'typed offline' });
  phone.eng.localChange();                        // debounce timer is inert; force the failing attempt
  await phone.eng.sync().catch(() => {});
  assert.equal((await server(svc)).note('s-trig').html, 'before', 'offline: nothing landed');
  phone.online = true;
  assert.equal(typeof reconnect, 'function', 'engine subscribed to reconnect');
  reconnect('online');
  await settle(); await phone.eng.idle();
  assert.equal((await server(svc)).note('s-trig').html, 'typed offline', 'reconnect alone pushed it');
  phone.eng.stop();
});

test('paging: a 23-row backlog arrives through limit=4 pages, every row exactly once', async () => {
  const web = device(svc, 'web');
  for (let i = 0; i < 23; i++) web.add({ id: 's-page-' + i, title: 'pg' + i, html: String(i) });
  await web.sync();
  const phone = device(svc, 'iPhone', { pageSize: 4 });
  await phone.sync();
  const s = await server(svc);
  assert.deepEqual(phone.notes().map((n) => n.id).sort(), s.live.map((n) => n.id).sort());
  assert.ok(phone.count('GET', '/sync?since=') >= Math.ceil(s.rows.length / 4), 'really paged');
  assert.ok(phone.log.every(([m, p]) => m !== 'GET' || /limit=4$/.test(p)));
});

test('folders: create, rename and delete propagate; notes and subfolders move up on remote delete', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.addFolder({ id: 's-f-top', name: 'Top' });
  phone.addFolder({ id: 's-f-mid', name: 'Mid', parent: 's-f-top' });
  phone.addFolder({ id: 's-f-leaf', name: 'Leaf', parent: 's-f-mid' });
  phone.add({ id: 's-f-note', title: 'in mid', html: 'x', folder: 's-f-mid' });
  await phone.sync();
  await web.sync();
  assert.equal(web.folders().find((f) => f.id === 's-f-leaf').parent, 's-f-mid');
  web.editFolder('s-f-top', { name: 'Top renamed' });
  await web.sync();
  await phone.sync();
  assert.equal(phone.folders().find((f) => f.id === 's-f-top').name, 'Top renamed');
  phone.delFolder('s-f-mid');
  await phone.sync();
  const s = await server(svc);
  assert.equal(s.folderRows.find((f) => f.id === 's-f-mid').deleted, 1, 'DELETE /folder tombstoned it (defect 5)');
  await web.sync();
  assert.equal(web.folders().find((f) => f.id === 's-f-mid'), undefined, 'gone on the other device');
  assert.equal(web.folders().find((f) => f.id === 's-f-leaf').parent, 's-f-top', 'child moved up');
  assert.equal(web.note('s-f-note').folder, 's-f-top', 'note moved up, nothing orphaned');
});

test('folders: a folder deleted ELSEWHERE — the local moves are pushed, no row left pointing at it, no conflict copies (QA M2)', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.addFolder({ id: 'm2-top', name: 'Top' });
  phone.addFolder({ id: 'm2-gone', name: 'Gone', parent: 'm2-top' });
  phone.addFolder({ id: 'm2-kid', name: 'Kid', parent: 'm2-gone' });
  phone.add({ id: 'm2-note', title: 'untouched', html: 'x', folder: 'm2-gone' });
  await phone.sync(); await web.sync();
  // a third client (MCP / HTTP) deletes the folder; nobody touches the note
  const del = await call(svc, 'DELETE', '/folder?id=m2-gone');
  assert.equal(del.status, 200);
  await phone.sync();
  assert.equal(phone.note('m2-note').folder, 'm2-top', 'moved up locally');
  let s = await server(svc);
  assert.equal(s.note('m2-note').folder, 'm2-top', 'the move reached the server');
  assert.equal(s.folderRows.find((f) => f.id === 'm2-kid').parent, 'm2-top', 'child folder move reached the server');
  // the other device does the same move from the same tombstone: identical content, no fork
  await web.sync(); await web.sync();
  assert.equal(web.note('m2-note').folder, 'm2-top');
  assert.equal(web.byTitle(/conflict/).length, 0, 'no conflict copy on web');
  await phone.sync();
  assert.equal(phone.byTitle(/conflict/).length, 0, 'no conflict copy on the phone');
  s = await server(svc);
  assert.equal(s.live.filter((n) => n.folder === 'm2-gone').length, 0, 'no live note points at the deleted folder');
  assert.equal(s.liveFolders.filter((f) => f.parent === 'm2-gone').length, 0, 'no live folder points at it');
  assert.equal(s.live.filter((n) => /conflict/.test(n.title)).length, 0);
});

test('folders: a local rename beats a remote delete (edits beat deletes)', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.addFolder({ id: 's-f-keep', name: 'Keep' });
  await phone.sync(); await web.sync();
  phone.online = false;
  phone.editFolder('s-f-keep', { name: 'Keep (renamed offline)' });
  web.delFolder('s-f-keep');
  await web.sync();
  phone.online = true;
  await phone.sync();
  assert.equal(phone.folders().find((f) => f.id === 's-f-keep').name, 'Keep (renamed offline)');
  const s = await server(svc);
  const row = s.folderRows.find((f) => f.id === 's-f-keep');
  assert.equal(row.deleted, 0); assert.equal(row.name, 'Keep (renamed offline)');
});

test('no folder re-push after pull (defect 6): pulling 8 folders then syncing twice sends zero PUT /folder', async () => {
  const web = device(svc, 'web');
  for (let i = 0; i < 8; i++) web.addFolder({ id: 's-nr-' + i, name: 'F' + i, parent: i ? 's-nr-0' : null, favorite: i % 2 === 1 });
  await web.sync();
  const revBefore = (await server(svc)).rev;
  const phone = device(svc, 'iPhone');
  await phone.sync();
  assert.equal(phone.folders().filter((f) => f.id.startsWith('s-nr-')).length, 8);
  await phone.sync();
  await phone.sync();
  assert.equal(phone.count('PUT', '/folder'), 0, 'pulled folders are not dirty');
  assert.equal((await server(svc)).rev, revBefore, 'rev counter did not move (no churn burst)');
  // a flag-only change (favorite) still pushes
  phone.editFolder('s-nr-0', { favorite: true });
  await phone.sync();
  assert.equal(phone.count('PUT', '/folder'), 1);
});

test('typing: a remote edit to the note under the caret is deferred, not dropped, then applied (defect 4)', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.add({ id: 's-type', title: 'typing', html: 'orig' });
  await phone.sync(); await web.sync();
  phone.editing = 's-type';
  web.edit('s-type', { html: 'remote while typing' });
  await web.sync();
  await phone.sync();
  assert.equal(phone.note('s-type').html, 'orig', 'not clobbered under the caret');
  const m = await phone.eng.meta();
  assert.ok(m.pending['s-type'], 'deferred durably');
  assert.equal(m.cursor, (await server(svc)).rev, 'cursor was not blocked');
  phone.editing = null;
  await phone.sync();
  assert.equal(phone.note('s-type').html, 'remote while typing', 'applied once the caret left');
  assert.equal(phone.events.filter((e) => e.type === 'conflict').length, 0);
});

test('typing + local edit: the deferred remote edit becomes a conflict copy when the caret leaves', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.add({ id: 's-type2', title: 'typing2', html: 'orig' });
  await phone.sync(); await web.sync();
  web.edit('s-type2', { html: 'remote' });
  await web.sync();
  phone.editing = 's-type2';
  phone.edit('s-type2', { html: 'local keystrokes' });
  await phone.sync();
  assert.equal((await server(svc)).note('s-type2').html, 'remote', 'the unresolved note was not pushed over the remote edit');
  phone.editing = null;
  await phone.sync();
  assert.equal(phone.note('s-type2').html, 'remote');
  const forks = phone.byTitle(/^typing2 \(conflict · iPhone/);
  assert.equal(forks.length, 1); assert.equal(forks[0].html, 'local keystrokes');
});

test('clipboard note keeps its LWW behaviour: newest wins, never forked, never deleted by a tombstone', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.add({ id: 'clipboard', title: '⇄ Clipboard', html: 'c1' });
  await phone.sync(); await web.sync();
  phone.edit('clipboard', { html: 'phone clip' });
  web.edit('clipboard', { html: 'web clip (newer)' });
  await phone.sync(); await web.sync(); await phone.sync();
  assert.equal(phone.note('clipboard').html, 'web clip (newer)');
  assert.equal((await server(svc)).note('clipboard').html, 'web clip (newer)');
  assert.equal(phone.byTitle(/Clipboard \(conflict/).length + web.byTitle(/Clipboard \(conflict/).length, 0);
  web.del('clipboard');                            // not propagated as a delete
  await web.sync();
  assert.equal((await server(svc)).note('clipboard').deleted, 0);
});

test('tombstone guard: shadows for notes this session never held never become deletes', async () => {
  const web = device(svc, 'web');
  web.add({ id: 's-guard', title: 'guarded', html: 'live' });
  await web.sync();
  // storage reset: meta survives, the notes do not
  const store = memStore({ notes: [], folders: [] });
  store.s.meta = web.store.s.meta;
  const reset = device(svc, 'web', { store });
  await reset.sync();
  assert.equal(reset.count('DELETE', '/note'), 0);
  assert.equal((await server(svc)).note('s-guard').deleted, 0);
});

test('legacy migration: noet.cloud.pushed seeds shadows at rev 0; old 2-part folder sigs do not cause a re-push burst', () => {
  const m = Engine.migrateLegacy({
    cursor: 42,
    pushed: { a: 100, b: 200 },
    pushedF: { f1: 'Work|', f2: 'Sub|f1|1', f3: 'Stale|' },
    folders: [{ id: 'f1', name: 'Work', parent: null, favorite: false }, { id: 'f2', name: 'Sub', parent: 'f1', favorite: true }, { id: 'f3', name: 'Renamed', parent: null }]
  });
  assert.equal(m.cursor, 42);
  assert.deepEqual(m.notes.a, { rev: 0, updated: 100 });
  assert.equal(m.folders.f1.sig, Engine.folderSig({ name: 'Work', parent: null, favorite: false }), 'pull-shaped sig upgraded');
  assert.equal(m.folders.f2.sig, 'Sub|f1|1');
  assert.notEqual(m.folders.f3.sig, Engine.folderSig({ name: 'Renamed' }), 'a genuinely changed folder stays dirty');
});

test('restored from the Trash before its delete was sent: the delete is cancelled, nothing is lost', async () => {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.add({ id: 's-restore', title: 'keep', html: 'first' });
  await phone.sync();
  phone.online = false;
  const copy = Object.assign({}, phone.note('s-restore'));
  phone.del('s-restore');
  await assert.rejects(phone.sync(), /offline/);
  assert.deepEqual((await phone.eng.meta()).outbox.map((o) => o.target), ['s-restore'], 'the delete is queued');
  phone.add(Object.assign(copy, { updated: copy.updated + 1 }));   // restore
  phone.online = true;
  await phone.sync();
  await phone.sync();
  assert.equal(phone.note('s-restore').html, 'first', 'still here after two cycles');
  assert.equal((await phone.eng.meta()).outbox.length, 0);
  const s = await server(svc);
  assert.equal(s.note('s-restore').deleted, 0, 'and live on the server');
  assert.deepEqual(s.live.filter((n) => n.id.startsWith('s-restore')).length, 1, 'once, with no conflict copy');
  await web.sync();
  assert.equal(web.note('s-restore').html, 'first');
});
