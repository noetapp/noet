/* GET/HEAD /att: streaming, Range/206/416, If-Range, ETag, CORS expose. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, call, bytes, sha256 } from './helpers.mjs';

let svc;
const BLOB = bytes(100000, 7);
const Q = '/att?id=rangeAtt01&name=' + encodeURIComponent('clip.bin');

before(async () => {
  svc = await startService();
  const r = await call(svc, 'PUT', Q, { body: new Uint8Array(BLOB) });
  assert.equal(r.status, 200);
});
after(() => svc.stop());

test('range: no Range header -> 200 full body with Accept-Ranges/ETag/Last-Modified', async () => {
  const r = await call(svc, 'GET', Q);
  assert.equal(r.status, 200);
  assert.equal(r.buf.length, 100000);
  assert.equal(sha256(r.buf), sha256(BLOB));
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  assert.match(r.headers.get('etag'), /^"100000-\d+"$/);
  assert.ok(r.headers.get('last-modified'));
  assert.equal(r.headers.get('content-length'), '100000');
});

test('range: bytes=a-b -> 206 with exact slice and Content-Range', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=1000-1999' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 1000-1999/100000');
  assert.equal(r.headers.get('content-length'), '1000');
  assert.equal(r.buf.length, 1000);
  assert.ok(r.buf.equals(BLOB.subarray(1000, 2000)));
});

test('range: bytes=a- (open end) -> 206 to EOF', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=99990-' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 99990-99999/100000');
  assert.ok(r.buf.equals(BLOB.subarray(99990)));
});

test('range: last byte exactly (bytes=99999-99999) -> 1 byte', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=99999-99999' } });
  assert.equal(r.status, 206);
  assert.equal(r.buf.length, 1);
  assert.equal(r.buf[0], BLOB[99999]);
});

test('range: end past EOF is clamped', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=99000-500000' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 99000-99999/100000');
  assert.ok(r.buf.equals(BLOB.subarray(99000)));
});

test('range: suffix bytes=-500 -> last 500 bytes', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=-500' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 99500-99999/100000');
  assert.ok(r.buf.equals(BLOB.subarray(99500)));
});

test('range: start at EOF -> 416 with bytes */size', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=100000-' } });
  assert.equal(r.status, 416);
  assert.equal(r.headers.get('content-range'), 'bytes */100000');
});

test('range: malformed header is ignored -> 200 full', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=5-2' } });
  assert.equal(r.status, 200);
  assert.equal(r.buf.length, 100000);
});

test('range: If-Range with current ETag honours the range', async () => {
  const etag = (await call(svc, 'HEAD', Q)).headers.get('etag');
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=0-9', 'If-Range': etag } });
  assert.equal(r.status, 206);
  assert.ok(r.buf.equals(BLOB.subarray(0, 10)));
});

test('range: If-Range with stale ETag -> 200 full body', async () => {
  const r = await call(svc, 'GET', Q, { headers: { Range: 'bytes=0-9', 'If-Range': '"1-1"' } });
  assert.equal(r.status, 200);
  assert.equal(r.buf.length, 100000);
});

test('range: HEAD -> headers only, size in Content-Length', async () => {
  const r = await call(svc, 'HEAD', Q);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-length'), '100000');
  assert.equal(r.buf.length, 0);
  assert.match(r.headers.get('etag'), /^"100000-/);
});

test('range: HEAD on missing blob -> 404', async () => {
  const r = await call(svc, 'HEAD', '/att?id=nosuchatt1&name=x');
  assert.equal(r.status, 404);
});

test('cors: capacitor origin allowed; range headers allowed; expose headers present', async () => {
  const pre = await fetch(svc.url + Q, { method: 'OPTIONS', headers: { Origin: 'capacitor://localhost' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  const ah = pre.headers.get('access-control-allow-headers');
  for (const h of ['authorization', 'content-type', 'range', 'if-range', 'content-range']) assert.ok(ah.includes(h), h);
  const r = await call(svc, 'GET', Q, { headers: { Origin: 'capacitor://localhost', Range: 'bytes=0-0' } });
  assert.equal(r.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  const ex = r.headers.get('access-control-expose-headers');
  for (const h of ['ETag', 'Content-Range', 'Accept-Ranges']) assert.ok(ex.includes(h), h);
});
