/* PUT /note baseRev/baseUpdated compare-and-set, DELETE /note baseRev, DELETE /folder. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, call, TOK_B } from './helpers.mjs';

let svc;
before(async () => { svc = await startService(); });
after(() => svc.stop());

const put = (body, token) => call(svc, 'PUT', '/note', { body, token });
const note = (id, extra) => Object.assign({ id, title: 'T', html: '<p>v1</p>', folder: null, attachments: [], updated: 1000 }, extra);
const health = async () => (await call(svc, 'GET', '/health')).json.rev;

test('cas: baseRev on a brand-new id is accepted', async () => {
  const r = await put(note('casNew', { baseRev: 0 }));
  assert.equal(r.status, 200);
  assert.ok(r.json.rev > 0);
});

test('cas: matching baseRev accepted; stale baseRev -> 409 with the server row', async () => {
  const r1 = await put(note('casA'));
  const r2 = await put(note('casA', { html: '<p>v2</p>', updated: 2000, baseRev: r1.json.rev }));
  assert.equal(r2.status, 200);
  assert.ok(r2.json.rev > r1.json.rev);
  const stale = await put(note('casA', { html: '<p>phone</p>', updated: 3000, baseRev: r1.json.rev }));
  assert.equal(stale.status, 409);
  assert.equal(stale.json.ok, false);
  assert.equal(stale.json.conflict, true);
  assert.equal(stale.json.note.id, 'casA');
  assert.equal(stale.json.note.rev, r2.json.rev);
  assert.equal(stale.json.note.html, '<p>v2</p>');
  // the losing write did not land
  const s = await call(svc, 'GET', '/sync?since=' + r1.json.rev);
  assert.equal(s.json.notes.find((n) => n.id === 'casA').html, '<p>v2</p>');
});

test('cas: stale baseRev loses even with a NEWER updated (no silent LWW)', async () => {
  const r1 = await put(note('casLww', { updated: 5000 }));
  await put(note('casLww', { html: '<p>b</p>', updated: 5001, baseRev: r1.json.rev }));
  const r = await put(note('casLww', { html: '<p>c</p>', updated: 999999, baseRev: r1.json.rev }));
  assert.equal(r.status, 409);
});

test('cas: idempotent retry (same updated+html) -> 200, no rev bump', async () => {
  const r1 = await put(note('casIdem', { updated: 7000 }));
  const before = await health();
  const r2 = await put(note('casIdem', { updated: 7000, baseRev: r1.json.rev - 5 }));   // stale base, but already landed
  assert.equal(r2.status, 200);
  assert.equal(r2.json.rev, r1.json.rev);
  assert.equal(await health(), before);
});

test('cas: edit beats delete - baseRev PUT onto a tombstone revives the note', async () => {
  const r1 = await put(note('casRev'));
  const d = await call(svc, 'DELETE', '/note?id=casRev');
  assert.equal(d.status, 200);
  const r = await put(note('casRev', { html: '<p>offline edit</p>', updated: 1500, baseRev: r1.json.rev }));
  assert.equal(r.status, 200);
  const s = await call(svc, 'GET', '/sync?since=' + d.json.rev);
  const row = s.json.notes.find((n) => n.id === 'casRev');
  assert.equal(row.deleted, 0);
  assert.equal(row.html, '<p>offline edit</p>');
});

test('cas: baseUpdated precondition - match accepted, mismatch 409', async () => {
  await put(note('casBU', { updated: 100 }));
  const ok = await put(note('casBU', { html: '<p>2</p>', updated: 200, baseUpdated: 100 }));
  assert.equal(ok.status, 200);
  const bad = await put(note('casBU', { html: '<p>3</p>', updated: 300, baseUpdated: 100 }));
  assert.equal(bad.status, 409);
  assert.equal(bad.json.note.updated, 200);
});

test('cas: users are isolated (bob\'s baseRev write never sees alice\'s row)', async () => {
  const r = await put(note('casA', { baseRev: 0 }), TOK_B);
  assert.equal(r.status, 200);
});

test('delete: baseRev behind a live edit -> 409 (edit beats delete), row stays live', async () => {
  const r1 = await put(note('delA'));
  const r2 = await put(note('delA', { html: '<p>edited</p>', updated: 2000 }));
  const d = await call(svc, 'DELETE', '/note?id=delA&baseRev=' + r1.json.rev);
  assert.equal(d.status, 409);
  assert.equal(d.json.note.rev, r2.json.rev);
  assert.equal(d.json.note.deleted, 0);
  const g = await call(svc, 'GET', '/note?id=delA');
  assert.equal(g.json.deleted, 0);
});

test('delete: baseRev current -> tombstoned; repeat is idempotent with no rev bump', async () => {
  const r1 = await put(note('delB'));
  const d = await call(svc, 'DELETE', '/note?id=delB&baseRev=' + r1.json.rev);
  assert.equal(d.status, 200);
  assert.ok(d.json.rev > r1.json.rev);
  const before = await health();
  const again = await call(svc, 'DELETE', '/note?id=delB&baseRev=' + r1.json.rev);
  assert.equal(again.status, 200);
  assert.equal(again.json.rev, d.json.rev);
  assert.equal(await health(), before);
  assert.equal((await call(svc, 'GET', '/note?id=delB')).json.deleted, 1);
});

test('folder delete: tombstones, bumps rev, propagates via /sync, idempotent', async () => {
  const p = await call(svc, 'PUT', '/folder', { body: { id: 'fldX', name: 'X', parent: null, updated: 1 } });
  const d = await call(svc, 'DELETE', '/folder?id=fldX');
  assert.equal(d.status, 200);
  assert.ok(d.json.rev > p.json.rev);
  const s = await call(svc, 'GET', '/sync?since=' + p.json.rev);
  const f = s.json.folders.find((x) => x.id === 'fldX');
  assert.equal(f.deleted, 1);
  assert.equal(f.rev, d.json.rev);
  const before = await health();
  const again = await call(svc, 'DELETE', '/folder?id=fldX');
  assert.equal(again.status, 200);
  assert.equal(await health(), before);
});

test('folder delete: unknown id -> 200, no rev bump; missing id -> 400', async () => {
  const before = await health();
  assert.equal((await call(svc, 'DELETE', '/folder?id=nope')).status, 200);
  assert.equal(await health(), before);
  assert.equal((await call(svc, 'DELETE', '/folder')).status, 400);
});

test('folder: PUT after delete revives (legacy semantics)', async () => {
  await call(svc, 'PUT', '/folder', { body: { id: 'fldY', name: 'Y', parent: null, updated: 1 } });
  const d = await call(svc, 'DELETE', '/folder?id=fldY');
  await call(svc, 'PUT', '/folder', { body: { id: 'fldY', name: 'Y2', parent: null, updated: 2 } });
  const s = await call(svc, 'GET', '/sync?since=' + d.json.rev);
  assert.equal(s.json.folders.find((x) => x.id === 'fldY').deleted, 0);
});
