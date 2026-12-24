// host/ai-proxy.php end to end: the shipped client (source-app/noet-ai-crypt.js)
// against the real PHP under `php -S`, with a stub upstream. Run:
//   node --test tests/aiproxy/*.test.mjs (or tests/run.sh)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRig, sealRequest, newKey, Crypt } from './helpers.mjs';

const GLM_KEY = 'glmKEY-5f3a9c1e77d04b2a.SECRETsecret';
const BRAVE_KEY = 'BSAbraveKEY-9d8c7b6a5f4e3d2c1b0a';
const NOTE = 'Pick up the Flipper Zero from Dave on Thursday';
const QUERY = 'flipper zero sub-ghz antenna';

let rig;
before(async () => { rig = await startRig({ dns: {
  'mixed.provider.com': ['8.8.8.8', '10.0.0.1'], 'private.provider.com': ['100.64.0.1'],
  'mapped.provider.com': ['::ffff:8.8.8.8'],
  'private.noet-test.invalid': ['10.0.0.1'], 'mixed.noet-test.invalid': ['8.8.8.8', '10.0.0.1']
} }); });
after(async () => { await rig.close(); });

const chatPayload = (text) => ({ model: 'glm-5.3-flash', max_tokens: 16000, thinking: { type: 'disabled' }, messages: [{ role: 'user', content: text }] });

test('round trip: chat request decrypts, reaches the upstream with the GLM key, answer comes back sealed', async () => {
  const before = rig.seen.length;
  const res = await rig.call('chat', GLM_KEY, chatPayload(NOTE));
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).choices[0].message.content, 'stub says OK');
  const hit = rig.seen[before];
  assert.ok(hit, 'upstream was called');
  assert.equal(hit.url, '/chat');
  assert.equal(hit.headers.authorization, 'Bearer ' + GLM_KEY);
  const fwd = JSON.parse(hit.body);
  assert.equal(fwd.messages[0].content, NOTE);
  assert.equal(fwd.model, 'glm-5.3-flash');
});

test('round trip: search request reaches the upstream with the Brave key and whitelisted params', async () => {
  const before = rig.seen.length;
  const res = await rig.call('search', BRAVE_KEY, { q: QUERY, count: 5, extra_snippets: 'true', evil: 'x' });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).web.results[0].url, 'https://www.iana.org/');
  const hit = rig.seen[before];
  assert.equal(hit.method, 'GET');
  assert.equal(hit.headers['x-subscription-token'], BRAVE_KEY);
  assert.equal(hit.url, '/search?q=' + encodeURIComponent(QUERY) + '&count=5&extra_snippets=true');
});

test('the response on the wire is sealed: raw proxy answer is only {v,iv,ct}', async () => {
  const { env } = await sealRequest(rig.aiKey, { key: GLM_KEY });
  const r = await rig.post(JSON.stringify(env));
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['ct', 'iv', 'v']);
  assert.ok(!r.text.includes('stub says OK'), 'upstream answer must not be visible');
});

test('response is bound to the request nonce (cannot be opened as another request\'s answer)', async () => {
  const { env, key } = await sealRequest(rig.aiKey, { key: GLM_KEY });
  const r = await rig.post(JSON.stringify(env));
  assert.equal(r.status, 200);
  await assert.rejects(Crypt.open(key, r.json, Crypt.AAD_RESP + Crypt.newNonce()), /could not decrypt/);
});

test('tampered ciphertext is rejected (GCM tag check)', async () => {
  const { env } = await sealRequest(rig.aiKey, { key: GLM_KEY });
  const ct = Crypt.unb64u(env.ct);
  ct[3] ^= 0x01;   // flip one bit of the ciphertext body
  const before = rig.seen.length;
  const r = await rig.post(JSON.stringify({ v: 1, iv: env.iv, ct: Crypt.b64u(ct) }));
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'decrypt failed');
  assert.equal(rig.seen.length, before, 'nothing reached the upstream');
});

test('tampered tag is rejected', async () => {
  const { env } = await sealRequest(rig.aiKey, { key: GLM_KEY });
  const ct = Crypt.unb64u(env.ct);
  ct[ct.length - 1] ^= 0x80;
  const r = await rig.post(JSON.stringify({ v: 1, iv: env.iv, ct: Crypt.b64u(ct) }));
  assert.equal(r.status, 401);
});

test('wrong key is rejected, and the refusal echoes nothing from the request', async () => {
  const before = rig.seen.length;
  await assert.rejects(rig.call('chat', GLM_KEY, chatPayload(NOTE), { aiKey: newKey() }), /AI proxy HTTP 401: decrypt failed/);
  const { env } = await sealRequest(newKey(), { key: GLM_KEY });
  const r = await rig.post(JSON.stringify(env));
  assert.equal(r.status, 401);
  assert.ok(!r.text.includes(GLM_KEY) && !r.text.includes(env.ct));
  assert.equal(rig.seen.length, before);
});

test('stale ts (outside ±5 min) is rejected, both directions', async () => {
  const before = rig.seen.length;
  for (const skew of [-6 * 60 * 1000, 6 * 60 * 1000]) {
    const { env } = await sealRequest(rig.aiKey, { key: GLM_KEY, ts: Date.now() + skew });
    const r = await rig.post(JSON.stringify(env));
    assert.equal(r.status, 401, 'skew ' + skew);
    assert.match(r.json.error, /stale request/);
  }
  // inside the window is fine
  const { env } = await sealRequest(rig.aiKey, { key: GLM_KEY, ts: Date.now() - 4 * 60 * 1000 });
  assert.equal((await rig.post(JSON.stringify(env))).status, 200);
  assert.equal(rig.seen.length, before + 1);
});

test('replayed nonce is rejected (byte-identical resend)', async () => {
  const { env } = await sealRequest(rig.aiKey, { key: GLM_KEY });
  const body = JSON.stringify(env);
  const before = rig.seen.length;
  assert.equal((await rig.post(body)).status, 200);
  const again = await rig.post(body);
  assert.equal(again.status, 409);
  assert.equal(again.json.error, 'replayed request');
  assert.equal(rig.seen.length, before + 1, 'upstream called exactly once');
});

test('replayed nonce under a fresh IV/ts is rejected too', async () => {
  const nonce = Crypt.newNonce();
  assert.equal((await rig.post(JSON.stringify((await sealRequest(rig.aiKey, { nonce })).env))).status, 200);
  assert.equal((await rig.post(JSON.stringify((await sealRequest(rig.aiKey, { nonce })).env))).status, 409);
});

test('plaintext (legacy) requests are refused with 400 and never forwarded', async () => {
  const before = rig.seen.length;
  const legacy = await rig.post(JSON.stringify(chatPayload(NOTE)), { Authorization: 'Bearer ' + GLM_KEY });
  assert.equal(legacy.status, 400);
  assert.equal(legacy.json.error, 'encrypted envelope required');
  assert.ok(!legacy.text.includes(GLM_KEY) && !legacy.text.includes(NOTE));
  const r = await rig.originFetch(rig.direct + '?q=x&count=5', { headers: { 'X-Noet-Upstream': 'search', 'X-Subscription-Token': BRAVE_KEY } });
  assert.equal(r.status, 400);
  const extra = await rig.post(JSON.stringify({ v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAA', model: 'x' }));
  assert.equal(extra.status, 400);
  assert.equal(rig.seen.length, before);
});

test('CORS: allowed origins get the preflight with content-type only; others are refused', async () => {
  for (const o of ['https://noet.online', 'https://server.example-tailnet.ts.net:5553', 'capacitor://localhost']) {
    const r = await fetch(rig.direct, { method: 'OPTIONS', headers: { Origin: o } });
    assert.equal(r.status, 204, o);
    assert.equal(r.headers.get('access-control-allow-origin'), o);
    assert.equal(r.headers.get('access-control-allow-headers'), 'content-type');
  }
  assert.equal((await fetch(rig.direct, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })).status, 403);
  const { env } = await sealRequest(rig.aiKey);
  assert.equal((await fetch(rig.direct, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: JSON.stringify(env) })).status, 403);
});

test('wire capture: raw request bytes carry none of the keys, the note, or the mode', async () => {
  const before = rig.seen.length;
  const w0 = rig.wire.length;
  const chat = await rig.call('chat', GLM_KEY, chatPayload(NOTE), { url: rig.captured });
  const search = await rig.call('search', BRAVE_KEY, { q: QUERY, count: 5, extra_snippets: 'true' }, { url: rig.captured });
  const chosen = await rig.sealed({ mode: 'chat-url', url: rig.up + '/chat?version=endpoint-secret', key: GLM_KEY,
    payload: { model: 'custom-model-secret', messages: [{ role: 'user', content: NOTE }] } }, { url: rig.captured });
  assert.equal(chat.status, 200);
  assert.equal(search.status, 200);
  assert.equal(chosen.status, 200);
  // non-vacuous: the secrets really were in these requests (the upstream got them)...
  assert.equal(rig.seen.length, before + 3);
  assert.equal(rig.seen[before].headers.authorization, 'Bearer ' + GLM_KEY);
  assert.equal(rig.seen[before + 1].headers['x-subscription-token'], BRAVE_KEY);
  assert.equal(rig.seen[before + 2].url, '/chat?version=endpoint-secret');
  assert.equal(JSON.parse(rig.seen[before + 2].body).model, 'custom-model-secret');
  // ...and the capture really saw both POSTs
  assert.ok(rig.wire.length > w0, 'capture proxy saw connections');
  const raw = rig.wire.slice(w0).map((w) => Buffer.concat(w.bytes).toString('latin1')).join('\n');
  assert.equal((raw.match(/POST \/ai-proxy\.php HTTP\/1\.1/g) || []).length, 3, 'all three requests captured');
  for (const needle of [GLM_KEY, BRAVE_KEY, NOTE, QUERY, 'messages', 'model', 'Bearer', 'X-Noet-Upstream',
                        'X-Subscription-Token', 'Authorization', 'glm-5.3', 'search', rig.up, 'endpoint-secret', 'custom-model-secret', 'chat-url']) {
    assert.ok(!raw.toLowerCase().includes(needle.toLowerCase()), 'wire leaks ' + JSON.stringify(needle));
  }
});

test('chat-url: allowed endpoint gets the plain body, Bearer key, no thinking', async () => {
  const before = rig.seen.length;
  const payload = { model: 'custom-model', messages: [{ role: 'user', content: NOTE }], max_completion_tokens: 12000,
    thinking: { type: 'disabled' }, stream: true, tools: [{}], n: 2 };
  const r = await rig.sealed({ mode: 'chat-url', url: rig.up + '/chat?keep=yes', key: GLM_KEY, payload });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).choices[0].message.content, 'stub says OK');
  assert.equal(rig.seen.length, before + 1);
  const hit = rig.seen[before];
  assert.equal(hit.method, 'POST');
  assert.equal(hit.url, '/chat?keep=yes');
  assert.equal(hit.headers.authorization, 'Bearer ' + GLM_KEY);
  assert.equal(hit.headers.accept, 'application/json');
  assert.equal(hit.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(hit.body), { model: 'custom-model', messages: [{ role: 'user', content: NOTE }], max_completion_tokens: 12000 });
  assert.equal(hit.headers['x-noet-upstream'], undefined);
  assert.equal(hit.headers['x-subscription-token'], undefined);
});

test('chat: legacy mode unchanged (fixed upstream, temperature 0.3, thinking disabled)', async () => {
  const before = rig.seen.length;
  const r = await rig.call('chat', GLM_KEY, { model: 'glm-5.3-flash', messages: [{ role: 'user', content: NOTE }] });
  assert.equal(r.status, 200);
  assert.equal(rig.seen.length, before + 1);
  assert.equal(rig.seen[before].url, '/chat');
  assert.deepEqual(JSON.parse(rig.seen[before].body), { model: 'glm-5.3-flash', messages: [{ role: 'user', content: NOTE }],
    max_tokens: 16000, temperature: 0.3, thinking: { type: 'disabled' } });
});

test('chat-url: refused endpoints never reach any upstream', async () => {
  const urls = ['http://openrouter.ai/v1/chat/completions', 'https://127.0.0.1/v1', 'https://metadata.google.internal/v1',
    'https://server.example-tailnet.ts.net/v1', 'https://mixed.provider.com/v1', 'https://private.provider.com/v1',
    'https://mapped.provider.com/v1', 'https://user:secret@openrouter.ai/v1', 'https://openrouter.ai:444/v1'];
  const before = rig.seen.length, secondBefore = rig.redirected.length;
  for (const url of urls) {
    const r = await rig.sealed({ mode: 'chat-url', url, key: GLM_KEY });
    assert.equal(r.status, 400, url);
    assert.match(r.error, /^endpoint refused: /, url);
    assert.ok(!r.error.includes(url), 'never echoes a refused endpoint');
  }
  assert.equal(rig.seen.length, before);
  assert.equal(rig.redirected.length, secondBefore);
});

test('chat-url: a 302 to a private host is not followed', async () => {
  const before = rig.seen.length, secondBefore = rig.redirected.length;
  const r = await rig.sealed({ mode: 'chat-url', url: rig.up + '/redirect', key: GLM_KEY });
  assert.deepEqual(r, { status: 502, error: 'upstream redirected (not followed)' });
  assert.equal(rig.seen.length, before + 1);
  assert.equal(rig.redirected.length, secondBefore, 'private redirect target never called');
  assert.ok(!JSON.stringify(r).includes(rig.redirectUrl));
});

test('chat-url: oversized upstream answer is cut and refused', async () => {
  const before = rig.seen.length;
  const r = await rig.sealed({ mode: 'chat-url', url: rig.up + '/big', key: GLM_KEY });
  assert.deepEqual(r, { status: 502, error: 'upstream response too large' });
  assert.equal(rig.seen.length, before + 1);
  const boundary = await rig.sealed({ mode: 'chat-url', url: rig.up + '/cap', key: GLM_KEY });
  assert.equal(boundary.status, 200);
  assert.equal(boundary.body.length, 1048576);
});

test('chat-url without url, or chat with url, is 400', async () => {
  const before = rig.seen.length;
  for (const fields of [{ mode: 'chat-url' }, { mode: 'chat', url: rig.up + '/chat' }]) {
    const { env } = await sealRequest(rig.aiKey, fields);
    const r = await rig.post(JSON.stringify(env));
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'bad envelope contents');
  }
  assert.equal(rig.seen.length, before);
});

/* ---- models-url: the provider's GET <prefix>/models, derived on the server ---- */

test('models-url: GET reaches <prefix>/models with the Bearer key, answer comes back sealed', async () => {
  const before = rig.seen.length;
  const r = await rig.call('models-url', GLM_KEY, {}, { upstreamUrl: rig.up + '/v1/chat/completions?tenant=drop' });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body).data.map((m) => m.id), ['stub-model-b', 'stub-model-a']);
  assert.equal(rig.seen.length, before + 1);
  const hit = rig.seen[before];
  assert.equal(hit.method, 'GET');
  assert.equal(hit.url, '/v1/models');
  assert.equal(hit.body, '');
  assert.equal(hit.headers.authorization, 'Bearer ' + GLM_KEY);
  assert.equal(hit.headers.accept, 'application/json');
  assert.equal(hit.headers['content-type'], undefined);
});

test('models-url: the wire carries neither the key, the endpoint nor the mode', async () => {
  const w0 = rig.wire.length, before = rig.seen.length;
  const r = await rig.call('models-url', GLM_KEY, {}, { url: rig.captured, upstreamUrl: rig.up + '/models-secret/chat/completions' });
  assert.equal(r.status, 200);
  assert.equal(rig.seen[before].url, '/models-secret/models');
  const raw = rig.wire.slice(w0).map((w) => Buffer.concat(w.bytes).toString('latin1')).join('\n');
  assert.equal((raw.match(/POST \/ai-proxy\.php HTTP\/1\.1/g) || []).length, 1);
  for (const needle of [GLM_KEY, 'models-secret', 'models-url', rig.up, 'Bearer']) assert.ok(!raw.includes(needle), 'wire leaks ' + needle);
});

test('models-url: only a chat completions URL is accepted; the client cannot pick another path', async () => {
  const before = rig.seen.length;
  for (const url of [rig.up + '/v1/models', rig.up + '/v1', rig.up + '/redirect', rig.up + '/chat?x=/chat/completions']) {
    const r = await rig.sealed({ mode: 'models-url', url, key: GLM_KEY, payload: {} });
    assert.deepEqual(r, { status: 400, error: 'endpoint refused: not a chat completions url' }, url);
  }
  assert.equal(rig.seen.length, before);
});

test('models-url: refused endpoints are refused exactly like chat-url and reach nothing', async () => {
  // Hosts here are RFC 6761 .invalid / RFC 5737 TEST-NET names, so even a mutant that
  // skips the guard cannot contact a real private or live host.
  const urls = ['http://plain.noet-test.invalid/v1/chat/completions', 'https://192.0.2.1/v1/chat/completions',
    'https://models.noet-test.internal/v1/chat/completions', 'https://private.noet-test.invalid/v1/chat/completions',
    'https://mixed.noet-test.invalid/v1/chat/completions', 'https://user:secret@plain.noet-test.invalid/v1/chat/completions',
    'https://plain.noet-test.invalid:444/v1/chat/completions'];
  const before = rig.seen.length, secondBefore = rig.redirected.length;
  const codes = new Set();
  for (const url of urls) {
    const m = await rig.sealed({ mode: 'models-url', url, key: GLM_KEY, payload: {} });
    const c = await rig.sealed({ mode: 'chat-url', url, key: GLM_KEY });
    assert.deepEqual(m, c, url);
    assert.equal(m.status, 400, url);
    assert.match(m.error, /^endpoint refused: /, url);
    codes.add(m.error);
  }
  assert.ok(codes.size >= 4, 'several distinct guard refusals exercised: ' + [...codes].join(' | '));
  assert.equal(rig.seen.length, before);
  assert.equal(rig.redirected.length, secondBefore);
});

test('models-url without url is 400 bad envelope, and a bad key never leaves', async () => {
  const before = rig.seen.length;
  const { env } = await sealRequest(rig.aiKey, { mode: 'models-url', payload: {} });
  const r = await rig.post(JSON.stringify(env));
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'bad envelope contents');
  await assert.rejects(rig.call('models-url', GLM_KEY, {}), /requires an upstream URL/);
  const bad = await rig.sealed({ mode: 'models-url', url: rig.up + '/v1/chat/completions', key: 'key with spaces', payload: {} });
  assert.equal(bad.status, 400);
  assert.equal(rig.seen.length, before);
});

test('chat-url: invalid body or key never reaches upstream', async () => {
  const before = rig.seen.length;
  for (const fields of [{ payload: { model: '', messages: [] } }, { payload: { model: 'x', messages: [], temperature: 3 } },
    { payload: { model: 'x', messages: [], max_tokens: 1.5 } }, { payload: { model: 'x', messages: {} } },
    { payload: { model: 'x', messages: { 0: { role: 'user', content: 'hi' } } } }, { key: 'key with spaces' }]) {
    const r = await rig.sealed({ mode: 'chat-url', url: rig.up + '/chat', ...fields });
    assert.equal(r.status, 400);
  }
  assert.equal(rig.seen.length, before);
});

test('guard: directly requesting the include returns 404', async () => {
  const r = await fetch(new URL('./ai-url-guard.php', rig.direct));
  assert.equal(r.status, 404);
  assert.equal(await r.text(), '');
});

test('CORS: cli-server test origin is explicitly gated', async () => {
  const local = new URL(rig.direct).origin;
  const r2 = await startRig({ testOrigin: local });
  try {
    const allowed = await fetch(r2.direct, { method: 'OPTIONS', headers: { Origin: local } });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), local);
    assert.equal((await fetch(r2.direct, { method: 'OPTIONS', headers: { Origin: local + '1' } })).status, 403);
  } finally { await r2.close(); }
});

test('missing server key file → 503, nothing forwarded', async () => {
  const r2 = await startRig({ noKeyFile: true });
  try {
    await assert.rejects(r2.call('chat', GLM_KEY, chatPayload(NOTE)), /503: AI proxy key not installed/);
    assert.equal(r2.seen.length, 0);
  } finally { await r2.close(); }
});

test('every server response uses a fresh IV (N responses, N distinct IVs)', async () => {
  const ivs = new Set();
  const N = 8;
  for (let i = 0; i < N; i++) {
    const { env } = await sealRequest(rig.aiKey, { key: GLM_KEY });
    const r = await rig.post(JSON.stringify(env));
    assert.equal(r.status, 200);
    assert.equal(Crypt.unb64u(r.json.iv).length, 12);
    ivs.add(r.json.iv);
  }
  assert.equal(ivs.size, N, 'response IVs must never repeat');
});

test('unwritable replay cache fails closed: 503 and the upstream is NOT called', async () => {
  // a path under a regular file can never be created, whoever runs the test
  const r2 = await startRig({ nonceDir: '/dev/null/noet-nonces' });
  try {
    await assert.rejects(r2.call('chat', GLM_KEY, chatPayload(NOTE)), /AI proxy HTTP 503: replay cache unavailable/);
    const { env } = await sealRequest(r2.aiKey, { key: GLM_KEY });
    const r = await r2.post(JSON.stringify(env));
    assert.equal(r.status, 503);
    assert.equal(r2.seen.length, 0, 'nothing forwarded upstream');
  } finally { await r2.close(); }
});
