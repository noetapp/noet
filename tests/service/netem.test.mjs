/* Real-network faults through tests/netem-proxy.mjs: interrupted download
 * resumed with Range/If-Range, 503, stall timeouts, throttled transfer,
 * and a chunked upload that survives a stalled chunk. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, call, bytes, sha256, TOK_A, PROXY_PORT } from './helpers.mjs';
import { startProxy } from '../netem-proxy.mjs';

let svc, px;
const BLOB = bytes(2 * 1048576, 41);
const Q = '/att?id=netemAtt1&name=big.bin';

before(async () => {
  svc = await startService();
  px = await startProxy({ port: PROXY_PORT, target: svc.url });
  assert.equal((await call(svc, 'PUT', Q, { body: new Uint8Array(BLOB) })).status, 200);
});
after(async () => { await px.stop(); await svc.stop(); });

async function readUntilCut(url, headers) {
  const r = await fetch(url, { headers });
  const chunks = [];
  try { for await (const c of r.body) chunks.push(Buffer.from(c)); } catch (e) { /* connection cut */ }
  return { status: r.status, etag: r.headers.get('etag'), buf: Buffer.concat(chunks) };
}

test('netem: download cut at 50% resumes with Range + If-Range, sha matches, bytes <= 110%', async () => {
  px.set({ mode: 'cut', cutAfter: BLOB.length / 2, once: true });
  const a = await readUntilCut(px.url + Q, { Authorization: 'Bearer ' + TOK_A });
  assert.equal(a.status, 200);
  assert.ok(a.buf.length > 0 && a.buf.length < BLOB.length, 'first leg truncated: ' + a.buf.length);
  const b = await call(svc, 'GET', Q, { base: px.url, headers: { Range: 'bytes=' + a.buf.length + '-', 'If-Range': a.etag } });
  assert.equal(b.status, 206);
  const whole = Buffer.concat([a.buf, b.buf]);
  assert.equal(sha256(whole), sha256(BLOB));
  assert.ok(a.buf.length + b.buf.length <= BLOB.length * 1.1);
  assert.ok(px.log.some((l) => l.range && l.range.startsWith('bytes=')), 'proxy saw the Range request');
});

test('netem: 503 is surfaced to the client', async () => {
  px.set({ mode: '503', once: true });
  const r = await call(svc, 'GET', '/sync?since=0', { base: px.url });
  assert.equal(r.status, 503);
  assert.equal((await call(svc, 'GET', '/sync?since=0', { base: px.url })).status, 200);   // once: back to pass
});

test('netem: stall -> client timeout fires', async () => {
  px.set({ mode: 'stall', once: true });
  await assert.rejects(fetch(px.url + '/sync?since=0', { headers: { Authorization: 'Bearer ' + TOK_A }, signal: AbortSignal.timeout(400) }),
    (e) => e.name === 'TimeoutError' || e.name === 'AbortError');
});

test('netem: throttled download is slow but byte-exact', async () => {
  px.set({ mode: 'throttle', bps: 400000, once: true });
  const t0 = Date.now();
  const r = await call(svc, 'GET', '/att?id=netemAtt1&name=big.bin', { base: px.url, headers: { Range: 'bytes=0-199999' } });
  const ms = Date.now() - t0;
  assert.equal(r.status, 206);
  assert.ok(r.buf.equals(BLOB.subarray(0, 200000)));
  assert.ok(ms >= 300, 'throttle took ' + ms + 'ms');
});

test('netem: chunked upload survives a stalled chunk via /att/status + resume', async () => {
  const data = bytes(3 * 1048576, 42);
  const step = 1048576;
  const put = (off, base) => call(svc, 'PUT', '/att?id=netemUp01&name=u.bin&offset=' + off + '&total=' + data.length +
    (off + step >= data.length ? '&sha256=' + sha256(data) : ''), { base, body: new Uint8Array(data.subarray(off, off + step)) });
  assert.equal((await put(0, px.url)).status, 200);
  px.set({ mode: 'stall', once: true });
  await assert.rejects(fetch(px.url + '/att?id=netemUp01&name=u.bin&offset=' + step + '&total=' + data.length, {
    method: 'PUT', headers: { Authorization: 'Bearer ' + TOK_A }, body: data.subarray(step, 2 * step), signal: AbortSignal.timeout(300) }));
  const st = await call(svc, 'GET', '/att/status?id=netemUp01&name=u.bin', { base: px.url });
  assert.equal(st.json.partial, step);          // stalled chunk never reached the service
  let off = st.json.partial, r;
  while (off < data.length) { r = await put(off, px.url); assert.equal(r.status, 200); off += step; }
  assert.equal(r.json.sha256, sha256(data));
});
