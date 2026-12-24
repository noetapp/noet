/* Conflict matrix (noet iOS plan §3 B1-B5) with two real engine instances,
 * "iPhone" and "web", against a real throwaway service. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService } from '../service/helpers.mjs';
import { device, server, memStore } from './helpers.mjs';

let svc;
before(async () => { svc = await startService(); });
after(() => svc.stop());

/* both devices hold note `id` in sync */
async function pair(id, html = 'base') {
  const phone = device(svc, 'iPhone'), web = device(svc, 'web');
  phone.add({ id, title: 'T-' + id, html });
  await phone.sync();
  await web.sync();
  assert.equal(web.note(id).html, html, 'setup: web pulled the note');
  return { phone, web };
}

test('baseline: a note created on one device arrives on the other, both clean', async () => {
  const { phone, web } = await pair('m-base');
  assert.equal(phone.events.filter((e) => e.type === 'conflict').length, 0);
  const pm = await phone.eng.meta(), wm = await web.eng.meta();
  assert.equal(pm.notes['m-base'].rev, wm.notes['m-base'].rev, 'both shadows agree on the server rev');
  const puts = web.count('PUT', '/note');
  await web.sync();
  assert.equal(web.count('PUT', '/note'), puts, 'a pulled note is never re-pushed');
});

test('B1 edit-edit: server copy keeps the id, the local edit is forked beside it as "(conflict · iPhone · …)"', async () => {
  const { phone, web } = await pair('m-b1');
  phone.online = false;
  phone.edit('m-b1', { html: 'phone text' });
  web.edit('m-b1', { html: 'web text' });
  await web.sync();
  phone.online = true;
  await phone.sync();
  assert.equal(phone.note('m-b1').html, 'web text', 'original id holds the server version');
  const forks = phone.byTitle(/^T-m-b1 \(conflict · iPhone · \d{4}-\d\d-\d\d \d\d:\d\d\)$/);
  assert.equal(forks.length, 1, 'exactly one conflict copy');
  assert.equal(forks[0].html, 'phone text', 'the local edit survives in the copy');
  assert.equal(phone.events.filter((e) => e.type === 'conflict').length, 1, 'user is told');
  const s = await server(svc);
  assert.equal(s.note('m-b1').html, 'web text');
  assert.equal(s.note(forks[0].id).html, 'phone text', 'the copy reached the server');
  await web.sync();
  assert.equal(web.note(forks[0].id).html, 'phone text', 'and the other device');
});

test('B1 via PUT 409: a remote edit landing between pull and push forks instead of being overwritten', async () => {
  const { phone, web } = await pair('m-409');
  phone.edit('m-409', { html: 'phone 409' });
  web.edit('m-409', { html: 'web 409' });
  let raced = false;
  phone.hooks.before = async (m, p) => {
    if (!raced && m === 'PUT' && p === '/note') { raced = true; await web.sync(); }   // web wins the race
  };
  await phone.sync();
  phone.hooks.before = null;
  assert.ok(raced, 'race was injected');
  assert.equal(phone.note('m-409').html, 'web 409');
  const forks = phone.byTitle(/^T-m-409 \(conflict · iPhone/);
  assert.equal(forks.length, 1);
  assert.equal(forks[0].html, 'phone 409');
  const s = await server(svc);
  assert.equal(s.note('m-409').html, 'web 409', 'server never took the stale-base write (defect 1)');
  assert.equal(s.note(forks[0].id).html, 'phone 409');
});

test('B2 local delete vs remote edit: the note survives with the remote content and the delete op is dropped', async () => {
  const { phone, web } = await pair('m-b2');
  phone.online = false;
  phone.del('m-b2');
  await phone.sync().catch(() => {});          // offline: records the delete durably, then fails
  assert.equal((await phone.eng.meta()).outbox.length, 1, 'delete op queued durably while offline');
  web.edit('m-b2', { html: 'edited elsewhere' });
  await web.sync();
  phone.online = true;
  await phone.sync();
  assert.equal(phone.note('m-b2').html, 'edited elsewhere', 'restored with the remote content');
  assert.equal((await phone.eng.meta()).outbox.length, 0, 'op dropped');
  assert.ok(phone.events.some((e) => e.type === 'restored' && e.id === 'm-b2'));
  assert.equal((await server(svc)).note('m-b2').deleted, 0);
});

test('B2 via DELETE 409: a remote edit landing between pull and delete restores the note', async () => {
  const { phone, web } = await pair('m-b2r');
  phone.del('m-b2r');
  web.edit('m-b2r', { html: 'raced edit' });
  let raced = false;
  phone.hooks.before = async (m, p) => { if (!raced && m === 'DELETE' && p.startsWith('/note')) { raced = true; await web.sync(); } };
  await phone.sync();
  phone.hooks.before = null;
  assert.ok(raced);
  assert.equal(phone.note('m-b2r') && phone.note('m-b2r').html, 'raced edit');
  assert.equal((await phone.eng.meta()).outbox.length, 0);
  assert.equal((await server(svc)).note('m-b2r').deleted, 0, 'edit beat delete on the server too');
});

test('B3 remote delete vs unpushed local edit: the note survives and is re-created on the server', async () => {
  const { phone, web } = await pair('m-b3');
  phone.online = false;
  phone.edit('m-b3', { html: 'offline edit' });
  web.del('m-b3');
  await web.sync();
  assert.equal((await server(svc)).note('m-b3').deleted, 1, 'setup: server tombstoned it');
  phone.online = true;
  await phone.sync();
  assert.equal(phone.note('m-b3').html, 'offline edit', 'kept locally (defect 2)');
  const s = await server(svc);
  assert.equal(s.note('m-b3').deleted, 0, 'revived on the server');
  assert.equal(s.note('m-b3').html, 'offline edit');
  await web.sync();
  assert.equal(web.note('m-b3') && web.note('m-b3').html, 'offline edit', 'and back on the deleting device');
});

test('B3 order 2: remote delete of a CLEAN note removes it locally', async () => {
  const { phone, web } = await pair('m-b3c');
  web.del('m-b3c');
  await web.sync();
  await phone.sync();
  assert.equal(phone.note('m-b3c'), null);
  assert.equal((await phone.eng.meta()).outbox.length, 0, 'no echo delete');
});

test('B4 lost PUT response then retry: no spurious conflict, no extra rev', async () => {
  const phone = device(svc, 'iPhone');
  phone.add({ id: 'm-b4', title: 'lost', html: 'v1' });
  let lose = true;
  phone.hooks.loseResponse = (m, p) => { if (lose && m === 'PUT' && p === '/note') { lose = false; return true; } return false; };
  await assert.rejects(phone.sync(), /response lost/);
  const landed = (await server(svc)).note('m-b4');
  assert.equal(landed.html, 'v1', 'the write landed even though the response was lost');
  await phone.sync();
  assert.equal(phone.byTitle(/conflict/).filter((n) => n.title.startsWith('lost')).length, 0, 'no fork');
  assert.equal(phone.events.filter((e) => e.type === 'conflict').length, 0);
  assert.equal((await server(svc)).note('m-b4').rev, landed.rev, 'retry did not bump the rev');
  assert.equal((await phone.eng.meta()).notes['m-b4'].rev, landed.rev, 'shadow caught up');
});

test('B4 idempotent re-push after a crash between PUT and shadow commit', async () => {
  const store = memStore();
  const phone = device(svc, 'iPhone', { store });
  phone.add({ id: 'm-b4c', title: 'crashy', html: 'once' });
  // crash on the commit that records the pushed shadow (first commit with a shadow for it)
  store.s.crashAt = (state, meta) => !!(meta && meta.notes && meta.notes['m-b4c']);
  await assert.rejects(phone.sync(), /injected crash/);
  const r1 = (await server(svc)).note('m-b4c');
  assert.equal(r1.html, 'once');
  assert.ok(!(store.s.meta && store.s.meta.notes['m-b4c']), 'shadow was NOT committed');
  phone.relaunch();
  // the relaunched engine must re-push with the same content (or recognise the echo)
  await phone.sync();
  assert.equal((await server(svc)).note('m-b4c').rev, r1.rev, 'no second rev: idempotent');
  assert.equal(phone.events.filter((e) => e.type === 'conflict').length, 0);
  assert.equal(phone.notes().filter((n) => /^crashy/.test(n.title)).length, 1);
});

test('B5 cursor never passes unapplied rows: crash between page apply and cursor commit, relaunch converges', async () => {
  const seedDev = device(svc, 'web');
  for (let i = 0; i < 23; i++) seedDev.add({ id: 'm-b5-' + i, title: 'p' + i, html: 'h' + i });
  await seedDev.sync();
  const store = memStore();
  const phone = device(svc, 'iPhone', { store, pageSize: 5 });
  let pages = 0;
  store.s.crashAt = (state, meta) => { if (!state) return false; pages++; return pages === 3; };   // die on page 3
  await assert.rejects(phone.sync(), /injected crash/);
  const cursorAtCrash = store.s.meta.cursor;
  const s = await server(svc);
  assert.ok(cursorAtCrash < s.rev, 'cursor did not run ahead of the crashed page');
  phone.relaunch();
  await phone.sync();
  const want = s.live.map((n) => n.id + '=' + n.html).sort();
  const have = phone.notes().map((n) => n.id + '=' + n.html).sort();
  assert.deepEqual(have, want, 'final local state equals server state');
  assert.equal((await phone.eng.meta()).cursor, (await server(svc)).rev);
  assert.equal(phone.events.filter((e) => e.type === 'conflict').length, 0, 'replay is idempotent');
});

test('B5 cursor never passes unapplied rows: the page\'s state write dies, the cursor must not have moved', async () => {
  const seedDev = device(svc, 'web');
  for (let i = 0; i < 12; i++) seedDev.add({ id: 'm-b5s-' + i, title: 's' + i, html: 'k' + i });
  await seedDev.sync();
  const store = memStore();
  const phone = device(svc, 'iPhone', { store, pageSize: 5 });
  let pages = 0;
  store.s.failState = () => ++pages === 2;       // second page never lands
  await assert.rejects(phone.sync(), /before state write/);
  const landed = new Set(phone.notes().map((n) => n.id));
  const s = await server(svc);
  const missing = s.live.filter((n) => !landed.has(n.id));
  assert.ok(missing.length > 0, 'setup: some rows were not applied');
  const cur = store.s.meta ? store.s.meta.cursor : 0;
  assert.ok(missing.every((n) => n.rev > cur), 'every unapplied row is still ahead of the durable cursor');
  phone.relaunch();
  await phone.sync();
  assert.deepEqual(phone.notes().map((n) => n.id).sort(), s.live.map((n) => n.id).sort(), 'relaunch converges');
});
