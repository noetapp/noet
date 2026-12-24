/* Atomic single-shot PUT /att: a client dying mid-body must never leave a
 * truncated blob under the real name (defect 9), and must not damage the
 * previous version. Also: 20MB legacy cap, no temp-file debris. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { startService, call, abortedPut, bytes, sleep, TOK_A, USER_A, userDirKey } from './helpers.mjs';

let svc;
before(async () => { svc = await startService(); });
after(() => svc.stop());

const dirA = () => path.join(svc.dataDir, 'atts', userDirKey(USER_A));

test('atomic: aborted first upload leaves NO blob and no temp debris', async () => {
  await abortedPut(svc.url + '/att?id=atomNew01&name=f.bin', { Authorization: 'Bearer ' + TOK_A }, 200000, bytes(50000, 3));
  await sleep(150);
  assert.equal(existsSync(svc.attPath(USER_A, 'atomNew01__f.bin')), false);
  assert.equal((await call(svc, 'GET', '/att?id=atomNew01&name=f.bin')).status, 404);
  const debris = existsSync(dirA()) ? readdirSync(dirA()).filter((f) => f.startsWith('.tmp-')) : [];
  assert.deepEqual(debris, []);
});

test('atomic: aborted overwrite keeps the previous version intact', async () => {
  const v1 = bytes(30000, 4);
  assert.equal((await call(svc, 'PUT', '/att?id=atomOld01&name=f.bin', { body: new Uint8Array(v1) })).status, 200);
  await abortedPut(svc.url + '/att?id=atomOld01&name=f.bin', { Authorization: 'Bearer ' + TOK_A }, 90000, bytes(20000, 5));
  await sleep(150);
  assert.ok(readFileSync(svc.attPath(USER_A, 'atomOld01__f.bin')).equals(v1));
  const g = await call(svc, 'GET', '/att?id=atomOld01&name=f.bin');
  assert.ok(g.buf.equals(v1));
});

test('atomic: completed overwrite replaces content', async () => {
  const v2 = bytes(12345, 6);
  assert.equal((await call(svc, 'PUT', '/att?id=atomOld01&name=f.bin', { body: new Uint8Array(v2) })).status, 200);
  assert.ok((await call(svc, 'GET', '/att?id=atomOld01&name=f.bin')).buf.equals(v2));
  assert.deepEqual(readdirSync(dirA()).filter((f) => f.startsWith('.tmp-')), []);
});

test('atomic: legacy 20MB cap still -> 413, nothing stored', async () => {
  const r = await call(svc, 'PUT', '/att?id=atomCap01&name=f.bin', { body: new Uint8Array(20 * 1048576 + 1) });
  assert.equal(r.status, 413);
  assert.equal(existsSync(svc.attPath(USER_A, 'atomCap01__f.bin')), false);
});

test('atomic: exactly 20MB is accepted', async () => {
  const r = await call(svc, 'PUT', '/att?id=atomCap02&name=f.bin', { body: new Uint8Array(20 * 1048576) });
  assert.equal(r.status, 200);
});
