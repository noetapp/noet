// source-app/noet-ai-crypt.js envelope primitives (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Crypt, newKey } from './helpers.mjs';

test('seal/open round trip', async () => {
  const k = await Crypt.importKey(newKey());
  const obj = { v: 1, mode: 'chat', note: 'héllo ✨', n: [1, 2, 3] };
  const env = await Crypt.seal(k, obj, 'aad-1');
  assert.deepEqual(Object.keys(env).sort(), ['ct', 'iv', 'v']);
  assert.deepEqual(await Crypt.open(k, env, 'aad-1'), obj);
});

test('fresh 96-bit IV per seal', async () => {
  const k = await Crypt.importKey(newKey());
  const a = await Crypt.seal(k, { x: 1 }, 'a'), b = await Crypt.seal(k, { x: 1 }, 'a');
  assert.equal(Crypt.unb64u(a.iv).length, 12);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
});

test('wrong key, wrong AAD and tampered ciphertext all fail to open', async () => {
  const k = await Crypt.importKey(newKey());
  const env = await Crypt.seal(k, { x: 1 }, 'a');
  await assert.rejects(Crypt.open(await Crypt.importKey(newKey()), env, 'a'), /could not decrypt/);
  await assert.rejects(Crypt.open(k, env, 'b'), /could not decrypt/);
  const ct = Crypt.unb64u(env.ct); ct[0] ^= 1;
  await assert.rejects(Crypt.open(k, { v: 1, iv: env.iv, ct: Crypt.b64u(ct) }, 'a'), /could not decrypt/);
  await assert.rejects(Crypt.open(k, { iv: env.iv, ct: env.ct }, 'a'), /not an encrypted envelope/);
});

test('importKey: 32 bytes only; base64url and standard base64 both accepted', async () => {
  const raw = crypto.randomBytes(32);
  await Crypt.importKey(raw.toString('base64url'));
  await Crypt.importKey(raw.toString('base64'));
  await assert.rejects(Crypt.importKey(crypto.randomBytes(16).toString('base64url')), /32 bytes \(got 16\)/);
  await assert.rejects(Crypt.importKey('not base64 at all!'), /not valid base64/);
});

test('ciphertext is interoperable with node:crypto aes-256-gcm (ct||tag layout, same as PHP)', async () => {
  const raw = crypto.randomBytes(32);
  const k = await Crypt.importKey(raw.toString('base64url'));
  const env = await Crypt.seal(k, { hello: 'world' }, 'noet-ai/v1/req');
  const ct = Buffer.from(Crypt.unb64u(env.ct));
  const d = crypto.createDecipheriv('aes-256-gcm', raw, Buffer.from(Crypt.unb64u(env.iv)));
  d.setAAD(Buffer.from('noet-ai/v1/req'));
  d.setAuthTag(ct.subarray(-16));
  const pt = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).toString();
  assert.deepEqual(JSON.parse(pt), { hello: 'world' });
});

test('request() refuses to call without an AI proxy key', async () => {
  let called = 0;
  await assert.rejects(Crypt.request({ fetch: async () => { called++; }, url: 'x', aiKey: '', mode: 'chat', upstreamKey: 'k', payload: {} }),
    /No AI proxy key set/);
  assert.equal(called, 0);
});

test('request() sends only Content-Type and a {v,iv,ct} body', async () => {
  let seen;
  const k = newKey();
  await assert.rejects(Crypt.request({
    fetch: async (u, o) => { seen = o; return new Response('{"ok":false,"error":"x"}', { status: 400 }); },
    url: 'u', aiKey: k, mode: 'search', upstreamKey: 'BRAVE', payload: { q: 'secret query' }
  }), /AI proxy HTTP 400: x/);
  assert.deepEqual(Object.keys(seen.headers), ['Content-Type']);
  assert.deepEqual(Object.keys(JSON.parse(seen.body)).sort(), ['ct', 'iv', 'v']);
  const inner = await Crypt.open(await Crypt.importKey(k), JSON.parse(seen.body), Crypt.AAD_REQ);
  assert.equal(inner.mode, 'search');
  assert.equal(inner.key, 'BRAVE');
  assert.equal(inner.payload.q, 'secret query');
  assert.ok(Math.abs(inner.ts - Date.now()) < 5000);
  assert.match(inner.nonce, /^[A-Za-z0-9_-]{16,64}$/);
});

test('crypt: chat-url seals the url; request() refuses chat-url without one', async () => {
  const aiKey = newKey(), key = await Crypt.importKey(aiKey);
  const upstreamUrl = 'https://chosen.example/v1/chat/completions?tenant=private';
  const upstreamKey = 'upstream-secret', model = 'chosen-model';
  const payload = { model, messages: [{ role: 'user', content: 'private note' }] };
  let called = 0, seen;
  const fetch = async (url, opts) => {
    called++;
    seen = { url, opts };
    const inner = await Crypt.open(key, JSON.parse(opts.body), Crypt.AAD_REQ);
    assert.equal(inner.mode, 'chat-url');
    assert.equal(inner.url, upstreamUrl);
    assert.equal(inner.key, upstreamKey);
    assert.deepEqual(inner.payload, payload);
    assert.ok(Math.abs(inner.ts - Date.now()) < 5000);
    assert.match(inner.nonce, /^[A-Za-z0-9_-]{16,64}$/);
    const reply = await Crypt.seal(key, { status: 200, body: '{"choices":[{"message":{"content":"OK"}}]}' }, Crypt.AAD_RESP + inner.nonce);
    return new Response(JSON.stringify(reply), { status: 200 });
  };
  const opts = { fetch, url: 'https://relay.example/ai-proxy.php', aiKey, mode: 'chat-url', upstreamKey, payload };
  const result = await Crypt.request({ ...opts, upstreamUrl });
  assert.deepEqual(result, { status: 200, body: '{"choices":[{"message":{"content":"OK"}}]}' });
  assert.equal(called, 1);
  assert.equal(seen.url, 'https://relay.example/ai-proxy.php');
  assert.deepEqual(seen.opts.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(Object.keys(JSON.parse(seen.opts.body)).sort(), ['ct', 'iv', 'v']);
  const wire = JSON.stringify(seen);
  for (const secret of [upstreamUrl, upstreamKey, model, 'private note', 'chat-url']) assert.ok(!wire.includes(secret), secret);
  for (const upstreamUrl of [undefined, null, '', ' \t ', 42]) {
    await assert.rejects(Crypt.request({ ...opts, upstreamUrl }), /chat-url requires an upstream URL/);
  }
  assert.equal(called, 1, 'missing endpoint must fail before fetch');

  // Legacy modes never gain an endpoint field, even when the caller supplies one.
  for (const mode of ['chat', 'search']) {
    let inner;
    await assert.rejects(Crypt.request({ ...opts, mode, upstreamUrl, fetch: async (u, o) => {
      inner = await Crypt.open(key, JSON.parse(o.body), Crypt.AAD_REQ);
      return new Response('{"error":"stub refusal"}', { status: 400 });
    } }), /AI proxy HTTP 400/);
    assert.equal(inner.mode, mode);
    assert.ok(!('url' in inner));
  }
});
