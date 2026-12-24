/* Metadata-only disagreements must not fork, even after a stale/missing shadow
 * causes a real service 409. Document edits still preserve both versions. */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startService } from '../service/helpers.mjs';
import { device, server } from './helpers.mjs';

let svc;
beforeEach(async () => { svc = await startService(); });
afterEach(async () => { if (svc) await svc.stop(); });

async function pair(id) {
  const web = device(svc, 'web · personal'), phone = device(svc, 'iPhone');
  web.add({ id, title: 'Archive regression', html: '<p>Unchanged content</p>',
    attachments: [{ id: 'att-1', name: 'photo.png', type: 'image/png', size: 10, added: 1 }] });
  await web.sync(); await phone.sync();
  assert.equal(phone.note(id).html, web.note(id).html, 'second device pulled the seed');
  return { web, phone };
}

function noConflict(d) {
  assert.equal(d.byTitle(/conflict/).length, 0, 'no conflict title');
  assert.equal(d.events.filter((e) => e.type === 'conflict').length, 0, 'no conflict event');
  assert.equal(d.store.s.meta.conflicts.length, 0, 'no conflict record');
}

for (const shadow of ['stale', 'missing']) {
  test(`archive with ${shadow} shadow: retries the original note and reaches the second device without a conflict`, async () => {
    const id = 'archive-' + shadow;
    const { web, phone } = await pair(id);
    const serverRev = web.store.s.meta.notes[id].rev;
    assert.ok(serverRev > 0, 'seed has a real server revision');
    if (shadow === 'stale') web.store.s.meta.notes[id].rev = serverRev - 1;
    else delete web.store.s.meta.notes[id];
    const sent = [];
    web.hooks.before = (m, p, body) => { if (m === 'PUT' && p === '/note') sent.push(body); };
    web.edit(id, { archived: true });
    const updated = web.note(id).updated;
    await web.sync();

    const truth = await server(svc);
    assert.equal(truth.note(id).archived, 1, 'original server note is archived');
    assert.equal(truth.live.length, 1, 'no extra server note');
    assert.equal(truth.live.filter((n) => /conflict/.test(n.title)).length, 0);
    assert.equal(web.note(id).archived, true);
    assert.equal(web.note(id).updated, updated, 'local metadata timestamp survives');
    noConflict(web);
    assert.deepEqual(sent.map((n) => [n.id, n.baseRev]), [[id, shadow === 'stale' ? serverRev - 1 : 0], [id, serverRev]],
      '409 advances the base and retries the original id in the same cycle');
    assert.deepEqual(web.store.s.meta.notes[id], { rev: truth.note(id).rev, updated });
    await phone.sync();
    assert.equal(phone.note(id).archived, true, 'second device pulls the archive');
    noConflict(phone);
    const puts = web.count('PUT', '/note');
    await web.sync();
    assert.equal(web.count('PUT', '/note'), puts, 'settled metadata is clean');
  });
}

for (const winner of ['local', 'server']) {
  test(`metadata LWW: ${winner} newer keeps all metadata without a fork`, async () => {
    const id = 'metadata-' + winner;
    const { web, phone } = await pair(id);
    const local = { archived: true, favorite: true, folder: 'local-folder', icon: 'local-icon', fontSize: 1.2 };
    const remote = { archived: false, favorite: false, folder: 'server-folder', icon: 'server-icon', fontSize: 1.4 };
    if (winner === 'local') { phone.edit(id, remote); web.edit(id, local); }
    else { web.edit(id, local); phone.edit(id, remote); }
    const expected = winner === 'local' ? local : remote;
    await phone.sync();
    const remoteRow = (await server(svc)).note(id);
    assert.equal(web.note(id).updated > remoteRow.updated, winner === 'local', 'timestamps select the stated winner');
    await web.sync(); await phone.sync();
    const truth = await server(svc);
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(web.note(id)[key], value, 'web ' + key);
      assert.equal(phone.note(id)[key], value, 'phone ' + key);
      assert.equal(truth.note(id)[key], typeof value === 'boolean' ? Number(value) : value, 'server ' + key);
    }
    noConflict(web); noConflict(phone);
    assert.equal(truth.live.length, 1);
  });
}

test('metadata LWW: equal timestamps take server metadata without a fork', async () => {
  const id = 'metadata-tie';
  const { web, phone } = await pair(id);
  web.edit(id, { archived: true });
  phone.edit(id, { favorite: true });
  phone.note(id).updated = web.note(id).updated;
  await phone.sync();
  const remoteRow = (await server(svc)).note(id);
  assert.equal(web.note(id).updated, remoteRow.updated, 'timestamps really tie');
  const puts = web.count('PUT', '/note');
  await web.sync();
  assert.equal(web.note(id).archived, false, 'server archive flag wins the tie');
  assert.equal(web.note(id).favorite, true, 'server favourite flag wins the tie');
  assert.equal(web.count('PUT', '/note'), puts, 'server winner stays clean');
  assert.deepEqual(web.store.s.meta.notes[id], { rev: remoteRow.rev, updated: remoteRow.updated });
  noConflict(web);
  assert.equal((await server(svc)).live.length, 1);
});

test('metadata content comparison uses serialized attachments, ignoring device-local attachment fields', async () => {
  const id = 'metadata-atts';
  const { web, phone } = await pair(id);
  delete web.store.s.meta.notes[id];
  web.note(id).attachments[0].localPath = '/device-only/photo.png';
  web.edit(id, { archived: true });
  await web.sync(); await phone.sync();
  assert.equal((await server(svc)).note(id).archived, 1);
  assert.equal(phone.note(id).archived, true);
  noConflict(web); noConflict(phone);
});

test('all pushed fields equal: existing sameContent path takes the server stamp without repushing', async () => {
  const id = 'metadata-equal';
  const { web, phone } = await pair(id);
  phone.edit(id, { favorite: true });
  web.edit(id, { favorite: true });
  await phone.sync();
  const remoteRow = (await server(svc)).note(id);
  assert.ok(web.note(id).updated > remoteRow.updated);
  const puts = web.count('PUT', '/note');
  await web.sync();
  assert.equal(web.note(id).updated, remoteRow.updated, 'server stamp is adopted even with a newer local stamp');
  assert.equal(web.count('PUT', '/note'), puts);
  noConflict(web);
});

for (const field of ['title', 'html', 'attachments']) {
  test(`genuine ${field} conflict: preserves the local fork and records revision diagnostics`, async () => {
    const id = 'content-' + field;
    const { web, phone } = await pair(id);
    const baseRev = web.store.s.meta.notes[id].rev;
    const local = field === 'attachments' ? [] : field === 'html' ? '<p>Local edit</p>' : 'Local title';
    const remote = field === 'attachments' ? [{ id: 'att-2', name: 'other.png', type: 'image/png', size: 12, added: 2 }]
      : field === 'html' ? '<p>Remote edit</p>' : 'Remote title';
    web.edit(id, { [field]: local }); phone.edit(id, { [field]: remote });
    await phone.sync();
    const serverRev = (await server(svc)).note(id).rev;
    await web.sync();
    const forks = web.byTitle(/\(conflict · web · personal ·/);
    assert.equal(forks.length, 1, 'exactly one local fork');
    if (field === 'title') assert.match(forks[0].title, /^Local title \(conflict · web · personal ·/);
    else assert.deepEqual(forks[0][field], local);
    assert.deepEqual(web.note(id)[field], remote, 'original id holds server content');
    const events = web.events.filter((e) => e.type === 'conflict');
    assert.equal(events.length, 1);
    const records = web.store.s.meta.conflicts;
    assert.equal(records.length, 1);
    for (const entry of [events[0], records[0]]) {
      assert.equal(entry.baseRev, baseRev);
      assert.equal(entry.serverRev, serverRev);
      assert.equal(entry.hadShadow, true);
      assert.equal(entry.forkId, forks[0].id);
    }
    const truth = await server(svc);
    assert.equal(truth.live.length, 2);
    assert.equal(truth.note(forks[0].id).html, forks[0].html, 'fork reaches the server');
    await phone.sync();
    assert.equal(phone.note(forks[0].id).html, forks[0].html, 'fork reaches the second device');
  });
}

for (const shadow of ['stale', 'missing']) {
  test(`genuine content PUT 409 with ${shadow} shadow: diagnostics distinguish no shadow from revision zero`, async () => {
    const id = 'content-' + shadow + '-shadow';
    const { web } = await pair(id);
    const serverRev = (await server(svc)).note(id).rev;
    assert.equal(serverRev, 1, 'isolated seed pins the expected stale revision at zero');
    if (shadow === 'stale') web.store.s.meta.notes[id].rev = 0;
    else delete web.store.s.meta.notes[id];
    web.edit(id, { html: '<p>Local content edit</p>' });
    const sent = [];
    web.hooks.before = (m, p, body) => { if (m === 'PUT' && p === '/note') sent.push(body); };
    await web.sync();
    assert.equal(sent[0].baseRev, 0, 'real PUT used revision zero');
    assert.equal(web.byTitle(/conflict/).length, 1);
    const events = web.events.filter((e) => e.type === 'conflict');
    assert.equal(events.length, 1);
    assert.equal(web.store.s.meta.conflicts.length, 1);
    for (const entry of [events[0], web.store.s.meta.conflicts[0]]) {
      assert.equal(entry.baseRev, shadow === 'stale' ? 0 : null);
      assert.equal(entry.serverRev, serverRev);
      assert.equal(entry.hadShadow, shadow === 'stale');
    }
  });
}
