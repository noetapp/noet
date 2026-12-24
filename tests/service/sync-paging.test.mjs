/* GET /sync?since&limit paging over interleaved notes + folders. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, call } from './helpers.mjs';

let svc;
const revs = [];     // [rev, kind, id] in write order
before(async () => {
  svc = await startService();
  // interleave: n0 f0 n1 n2 f1 n3 f2 f3 n4 (9 rows)
  const plan = ['n0', 'f0', 'n1', 'n2', 'f1', 'n3', 'f2', 'f3', 'n4'];
  for (const id of plan) {
    const r = id[0] === 'n'
      ? await call(svc, 'PUT', '/note', { body: { id, title: id, html: '', updated: 1 } })
      : await call(svc, 'PUT', '/folder', { body: { id, name: id, parent: null, updated: 1 } });
    revs.push([r.json.rev, id]);
  }
});
after(() => svc.stop());

async function pageAll(limit) {
  let since = 0; const seen = []; const pages = [];
  for (let i = 0; i < 50; i++) {
    const r = await call(svc, 'GET', '/sync?since=' + since + '&limit=' + limit);
    assert.equal(r.status, 200);
    const rows = [...r.json.notes, ...r.json.folders];
    pages.push({ rev: r.json.rev, more: r.json.more, n: rows.length });
    for (const x of rows) { assert.ok(x.rev > since && x.rev <= r.json.rev, 'row within (since, rev]'); seen.push(x.id); }
    since = r.json.rev;
    if (!r.json.more) break;
  }
  return { seen, pages };
}

test('paging: limit=2 walks all 9 interleaved rows exactly once, in rev order', async () => {
  const { seen, pages } = await pageAll(2);
  assert.equal(seen.length, 9);
  assert.deepEqual([...seen].sort(), revs.map((x) => x[1]).sort());
  assert.deepEqual(pages.map((p) => p.n), [2, 2, 2, 2, 1]);
  assert.equal(pages.at(-1).more, false);
});

test('paging: page boundary is the L-th smallest rev across both tables', async () => {
  const r = await call(svc, 'GET', '/sync?since=0&limit=3');
  assert.equal(r.json.rev, revs[2][0]);
  assert.equal(r.json.more, true);
  assert.deepEqual(r.json.notes.map((n) => n.id), ['n0', 'n1']);
  assert.deepEqual(r.json.folders.map((f) => f.id), ['f0']);
});

test('paging: limit equal to the remaining count -> more:false and rev = current', async () => {
  const r = await call(svc, 'GET', '/sync?since=0&limit=9');
  assert.equal(r.json.more, false);
  assert.equal(r.json.rev, (await call(svc, 'GET', '/health')).json.rev);
  assert.equal(r.json.notes.length + r.json.folders.length, 9);
});

test('paging: limit larger than remaining -> everything, more:false', async () => {
  const r = await call(svc, 'GET', '/sync?since=' + revs[6][0] + '&limit=100');
  assert.equal(r.json.more, false);
  assert.deepEqual([...r.json.notes, ...r.json.folders].map((x) => x.id).sort(), ['f3', 'n4']);
});

test('paging: nothing new -> empty, more:false', async () => {
  const cur = (await call(svc, 'GET', '/health')).json.rev;
  const r = await call(svc, 'GET', '/sync?since=' + cur + '&limit=5');
  assert.deepEqual([r.json.notes.length, r.json.folders.length, r.json.more, r.json.rev], [0, 0, false, cur]);
});

test('paging: bad limit -> 400', async () => {
  for (const l of ['0', '-1', 'abc', '1.5']) assert.equal((await call(svc, 'GET', '/sync?since=0&limit=' + l)).status, 400, l);
});

test('paging: no limit -> legacy shape (no "more" key)', async () => {
  const r = await call(svc, 'GET', '/sync?since=0');
  assert.deepEqual(Object.keys(r.json).sort(), ['folders', 'notes', 'ok', 'rev']);
});
