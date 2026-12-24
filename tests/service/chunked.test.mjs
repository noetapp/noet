/* Resumable chunked upload: offset/total/sha256, 409 {offset}, status, caps. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { startService, call, bytes, sha256, abortedPut, sleep, TOK_A, USER_A } from './helpers.mjs';

let svc;
before(async () => { svc = await startService(); });
after(() => svc.stop());

const base = (id, name = 'big.bin') => '/att?id=' + id + '&name=' + encodeURIComponent(name);
const chunk = (id, off, total, buf, sha) =>
  call(svc, 'PUT', base(id) + '&offset=' + off + '&total=' + total + (sha ? '&sha256=' + sha : ''), { body: new Uint8Array(buf) });

test('chunked: three chunks assemble, sha verified, blob served identically', async () => {
  const data = bytes(300000, 11);
  const sha = sha256(data);
  let r = await chunk('chunkOk01', 0, data.length, data.subarray(0, 100000));
  assert.equal(r.status, 200); assert.equal(r.json.offset, 100000);
  r = await chunk('chunkOk01', 100000, data.length, data.subarray(100000, 200000));
  assert.equal(r.status, 200); assert.equal(r.json.offset, 200000);
  r = await chunk('chunkOk01', 200000, data.length, data.subarray(200000), sha);
  assert.equal(r.status, 200);
  assert.equal(r.json.sha256, sha);
  assert.ok(r.json.rev > 0);
  const g = await call(svc, 'GET', base('chunkOk01'));
  assert.equal(g.status, 200);
  assert.equal(sha256(g.buf), sha);
  const st = await call(svc, 'GET', '/att/status?id=chunkOk01&name=big.bin');
  assert.deepEqual(st.json, { ok: true, exists: true, size: 300000, partial: 0 });
});

test('chunked: offset mismatch -> 409 carrying the server offset', async () => {
  const data = bytes(50000, 12);
  assert.equal((await chunk('chunkOff1', 0, 50000, data.subarray(0, 20000))).status, 200);
  const ahead = await chunk('chunkOff1', 30000, 50000, data.subarray(30000));
  assert.equal(ahead.status, 409);
  assert.equal(ahead.json.offset, 20000);
  const replay = await chunk('chunkOff1', 0, 50000, data.subarray(0, 20000));   // duplicate of chunk 1
  assert.equal(replay.status, 409);
  assert.equal(replay.json.offset, 20000);
  // resume from the reported offset completes cleanly
  const done = await chunk('chunkOff1', 20000, 50000, data.subarray(20000), sha256(data));
  assert.equal(done.status, 200);
  assert.equal(done.json.sha256, sha256(data));
});

test('chunked: status reports partial progress before completion', async () => {
  const data = bytes(40000, 13);
  await chunk('chunkSta1', 0, 40000, data.subarray(0, 15000));
  const st = await call(svc, 'GET', '/att/status?id=chunkSta1&name=big.bin');
  assert.deepEqual(st.json, { ok: true, exists: false, size: null, partial: 15000 });
});

test('chunked: sha mismatch -> 422, nothing published, part discarded', async () => {
  const data = bytes(30000, 14);
  await chunk('chunkSha1', 0, 30000, data.subarray(0, 10000));
  const r = await chunk('chunkSha1', 10000, 30000, data.subarray(10000), 'f'.repeat(64));
  assert.equal(r.status, 422);
  assert.equal(r.json.sha256, sha256(data));
  assert.equal((await call(svc, 'GET', base('chunkSha1'))).status, 404);
  const st = await call(svc, 'GET', '/att/status?id=chunkSha1&name=big.bin');
  assert.deepEqual(st.json, { ok: true, exists: false, size: null, partial: 0 });
});

test('chunked: interrupted chunk appends nothing; resume at the reported offset', async () => {
  const data = bytes(60000, 15);
  await chunk('chunkCut1', 0, 60000, data.subarray(0, 20000));
  await abortedPut(svc.url + base('chunkCut1') + '&offset=20000&total=60000', { Authorization: 'Bearer ' + TOK_A }, 40000, data.subarray(20000, 30000));
  await sleep(100);
  const st = await call(svc, 'GET', '/att/status?id=chunkCut1&name=big.bin');
  assert.equal(st.json.partial, 20000);
  const done = await chunk('chunkCut1', 20000, 60000, data.subarray(20000), sha256(data));
  assert.equal(done.status, 200);
  assert.equal(sha256((await call(svc, 'GET', base('chunkCut1'))).buf), sha256(data));
});

test('chunked: chunk running past total -> 400', async () => {
  const r = await chunk('chunkPast', 0, 10, bytes(20, 1));
  assert.equal(r.status, 400);
});

test('chunked: total over 512MB cap -> 413', async () => {
  const r = await chunk('chunkCap1', 0, 512 * 1048576 + 1, bytes(10, 1));
  assert.equal(r.status, 413);
});

test('chunked: total exactly at 512MB cap is accepted (first chunk)', async () => {
  const r = await chunk('chunkCap2', 0, 512 * 1048576, bytes(10, 1));
  assert.equal(r.status, 200);
  assert.equal(r.json.offset, 10);
});

test('chunked: chunk body over 8MB -> 413', async () => {
  const r = await chunk('chunkBig1', 0, 20 * 1048576, Buffer.alloc(8 * 1048576 + 1));
  assert.equal(r.status, 413);
});

test('chunked: a >20MB blob (beyond the legacy cap) uploads in chunks', async () => {
  const data = bytes(21 * 1048576, 16);
  const sha = sha256(data);
  const step = 8 * 1048576;
  let r;
  for (let off = 0; off < data.length; off += step) {
    r = await chunk('chunkHuge', off, data.length, data.subarray(off, off + step), off + step >= data.length ? sha : '');
    assert.equal(r.status, 200);
  }
  assert.equal(r.json.sha256, sha);
  const h = await call(svc, 'HEAD', base('chunkHuge'));
  assert.equal(h.headers.get('content-length'), String(data.length));
  // no leftovers in the parts dir
  const partsDir = path.join(svc.dataDir, 'att_parts');
  const left = readdirSync(partsDir, { recursive: true }).filter((f) => String(f).includes('chunkHuge'));
  assert.deepEqual(left, []);
});
