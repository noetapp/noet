/* Input validation + race guards found by P1 QA (2026-09-23):
 * garbage baseRev / since must be 400 (never an unconditional delete or a silent
 * skip-ahead), the chunk re-check after the body await, and 413 (not a reset) for an
 * oversized chunk sent without Content-Length. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startService, call, bytes, sleep, TOK_A } from './helpers.mjs';

let svc;
before(async () => { svc = await startService(); });
after(() => svc.stop());

const put = (body) => call(svc, 'PUT', '/note', { body: Object.assign({ title: 't', html: 'h', updated: 1 }, body) });

test('DELETE /note with a non-integer baseRev is 400 and deletes nothing', async () => {
  assert.equal((await put({ id: 'v-del', updated: 5 })).status, 200);
  for (const bad of ['abc', '-1', '1.5', '', '1e3']) {
    const r = await call(svc, 'DELETE', '/note?id=v-del&baseRev=' + encodeURIComponent(bad));
    assert.equal(r.status, 400, 'baseRev=' + JSON.stringify(bad));
  }
  const s = await call(svc, 'GET', '/note?id=v-del');
  assert.equal(s.json.deleted, 0, 'still live');
  // a valid stale baseRev is still the 409 edit-beats-delete path
  assert.equal((await call(svc, 'DELETE', '/note?id=v-del&baseRev=0')).status, 409);
});

test('PUT /note with a present-but-garbage baseRev is 400; null keeps legacy LWW', async () => {
  for (const bad of ['abc', -1, 1.5, '7x', true, {}]) {
    const r = await put({ id: 'v-put', baseRev: bad });
    assert.equal(r.status, 400, 'baseRev=' + JSON.stringify(bad));
  }
  const legacy = await put({ id: 'v-put', baseRev: null, updated: 9 });
  assert.equal(legacy.status, 200);
  assert.equal((await put({ id: 'v-put', baseRev: String(legacy.json.rev), updated: 10, html: 'x' })).status, 200, 'decimal string accepted');
});

test('GET /sync with a non-integer since is 400 (no silent skip to the current rev)', async () => {
  for (const bad of ['abc', '-3', '2.5']) {
    assert.equal((await call(svc, 'GET', '/sync?since=' + bad)).status, 400, 'since=' + bad);
    assert.equal((await call(svc, 'GET', '/sync?since=' + bad + '&limit=5')).status, 400);
  }
  assert.equal((await call(svc, 'GET', '/sync')).status, 200, 'absent since = 0, legacy shape');
});

/* raw PUT whose body arrives in two parts with a gap — lets a second request land
 * between the handler's first offset check and its append */
function slowPut(p, partA, partB, gapMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(svc.url + p);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'PUT',
      headers: { Authorization: 'Bearer ' + TOK_A, 'Content-Length': partA.length + partB.length } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b) }));
    });
    req.on('error', reject);
    req.write(partA);
    setTimeout(() => req.end(partB), gapMs);
  });
}

test('chunked: a concurrent append during the body read is caught by the re-check (409, no double append)', async () => {
  const data = bytes(40000, 21);
  const p = '/att?id=vRace01&name=r.bin&offset=0&total=80000';
  const slow = slowPut(p, data.subarray(0, 20000), data.subarray(20000), 400);
  await sleep(120);                                         // slow request is past its first check
  const fast = await call(svc, 'PUT', p, { body: new Uint8Array(data) });
  assert.equal(fast.status, 200);
  const r = await slow;
  assert.equal(r.status, 409, 'stale offset after the await');
  assert.equal(r.json.offset, 40000);
  const st = await call(svc, 'GET', '/att/status?id=vRace01&name=r.bin');
  assert.equal(st.json.partial, 40000, 'part file holds exactly one chunk');
});

test('chunked: oversized chunk with NO Content-Length gets a 413 response, not a reset', async () => {
  const big = Buffer.alloc(8 * 1048576 + 65536, 7);
  const r = await new Promise((resolve) => {
    const u = new URL(svc.url + '/att?id=vBig01&name=b.bin&offset=0&total=' + (20 * 1048576));
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'PUT',
      headers: { Authorization: 'Bearer ' + TOK_A, 'Transfer-Encoding': 'chunked' } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
      res.on('error', (e) => resolve({ error: e.code }));
    });
    req.on('error', (e) => resolve({ error: e.code }));
    for (let i = 0; i < big.length; i += 65536) req.write(big.subarray(i, i + 65536));
    req.end();
  });
  assert.equal(r.status, 413, 'got ' + JSON.stringify(r).slice(0, 120));
});
