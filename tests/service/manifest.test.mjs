/* GET /atts/manifest + the lazy background hasher (startup scan and post-PUT). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, seedBlob, call, bytes, sha256, sleep, USER_A, TOK_B } from './helpers.mjs';

let svc;
const SEED = bytes(250000, 21);

before(async () => {
  svc = await startService({ seed: (d) => seedBlob(d, USER_A, 'seeded0001__photo.jpg', SEED) });
});
after(() => svc.stop());

async function manifestUntilHashed(token, file) {
  for (let i = 0; i < 100; i++) {
    const m = await call(svc, 'GET', '/atts/manifest', { token });
    const f = m.json.files.find((x) => x.file === file);
    if (f && f.sha256) return f;
    await sleep(50);
  }
  throw new Error('never hashed: ' + file);
}

test('manifest: startup scan hashes a pre-existing blob', async () => {
  const f = await manifestUntilHashed(undefined, 'seeded0001__photo.jpg');
  assert.equal(f.size, SEED.length);
  assert.equal(f.sha256, sha256(SEED));
  assert.equal(typeof f.mtime, 'number');
});

test('manifest: blob PUT after startup gets hashed', async () => {
  const b = bytes(5000, 22);
  await call(svc, 'PUT', '/att?id=manPut001&name=n.txt', { body: new Uint8Array(b) });
  const f = await manifestUntilHashed(undefined, 'manPut001__n.txt');
  assert.equal(f.sha256, sha256(b));
});

test('manifest: overwrite invalidates the old hash and re-hashes', async () => {
  const b2 = bytes(7000, 23);
  await call(svc, 'PUT', '/att?id=manPut001&name=n.txt', { body: new Uint8Array(b2) });
  const f = await manifestUntilHashed(undefined, 'manPut001__n.txt');
  assert.equal(f.size, 7000);
  assert.equal(f.sha256, sha256(b2));
});

test('manifest: chunked upload lands with its sha immediately', async () => {
  const b = bytes(1000, 24);
  await call(svc, 'PUT', '/att?id=manChk001&name=c.bin&offset=0&total=1000&sha256=' + sha256(b), { body: new Uint8Array(b) });
  const m = await call(svc, 'GET', '/atts/manifest');
  const f = m.json.files.find((x) => x.file === 'manChk001__c.bin');
  assert.equal(f.sha256, sha256(b));
});

test('manifest: scoped to the caller', async () => {
  const m = await call(svc, 'GET', '/atts/manifest', { token: TOK_B });
  assert.equal(m.status, 200);
  assert.deepEqual(m.json.files, []);
});
