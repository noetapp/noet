// Native auth rules (plan §9) — noet-auth.js core against (a) a stubbed Supabase
// client and (b) the REAL vendored supabase-js with a stubbed network + in-memory
// Keychain. No service needed:  node --test tests/auth/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = new URL('../../', import.meta.url).pathname;
const A = require(ROOT + 'source-app/noet-auth.js');

const NOW = 1_800_000_000_000;
const sess = (uid, tok, expInSec) => ({
  access_token: tok, refresh_token: 'rt-' + tok, expires_at: Math.floor(NOW / 1000) + expInSec,
  user: { id: uid, user_metadata: { user_name: uid } }
});
// in-memory kv. { ready: false } models the native store before its SQLite connection is
// open (QA D2): every get/set throws the plugin's own error until open() is called.
const memKv = (init, o = {}) => {
  const m = new Map(Object.entries(init || {}));
  const kv = { m, ready: o.ready !== false, sets: 0, open() { kv.ready = true; } };
  const gate = () => { if (!kv.ready) throw new Error('Database noet not opened'); };
  kv.get = async (k) => { gate(); return m.get(k) ?? null; };
  kv.set = async (k, v) => { kv.sets++; gate(); m.set(k, v); };
  return kv;
};

function stubClient(o) {
  const calls = { refresh: [], exchange: [], oauth: [] };
  return {
    calls,
    auth: {
      refreshSession: async (a) => { calls.refresh.push(a); return o.refresh(a); },
      getSession: async () => (o.getSession ? o.getSession() : { data: { session: null }, error: null }),
      signInWithOAuth: async (a) => { calls.oauth.push(a); return { data: { url: 'https://x.supabase.co/auth/v1/authorize?provider=github&code_challenge=abc' }, error: null }; },
      exchangeCodeForSession: async (c) => { calls.exchange.push(c); return o.exchange ? o.exchange(c) : { data: { session: sess('u1', 'ex', 3600) }, error: null }; },
      signOut: async () => ({ error: null })
    }
  };
}
const recTransport = (statuses) => {
  const seen = [];
  const t = async (m, p) => { seen.push(core_token()); return { status: statuses.length ? statuses.shift() : 200, json: { ok: true } }; };
  let core_token = () => null;
  return { t, seen, bind: (c) => { core_token = () => c.session && c.session.access_token; } };
};

test('refresh-before-call: < 60 s left refreshes first, > 60 s does not', async () => {
  const client = stubClient({ refresh: async () => ({ data: { session: sess('u1', 'fresh', 3600) }, error: null }) });
  const core = A.createCore({ client, kv: memKv(), now: () => NOW });
  await core.adopt(sess('u1', 'old', 30));
  const r = recTransport([]); r.bind(core);
  await core.wrapTransport(r.t)('GET', '/sync');
  assert.equal(client.calls.refresh.length, 1);
  assert.deepEqual(r.seen, ['fresh']);

  const c2 = stubClient({ refresh: async () => assert.fail('must not refresh') });
  const k2 = A.createCore({ client: c2, kv: memKv(), now: () => NOW });
  await k2.adopt(sess('u1', 'ok', 120));
  const r2 = recTransport([]); r2.bind(k2);
  await k2.wrapTransport(r2.t)('GET', '/sync');
  assert.deepEqual(r2.seen, ['ok']);
});

test('401 → refresh once → retry once (no loop on a second 401)', async () => {
  const client = stubClient({ refresh: async () => ({ data: { session: sess('u1', 'r' + client.calls.refresh.length, 3600) }, error: null }) });
  const core = A.createCore({ client, kv: memKv(), now: () => NOW });
  await core.adopt(sess('u1', 'a', 3600));
  const r = recTransport([401, 200]); r.bind(core);
  const res = await core.wrapTransport(r.t)('PUT', '/note');
  assert.equal(res.status, 200);
  assert.deepEqual(r.seen, ['a', 'r1']);
  const r2 = recTransport([401, 401, 401]); r2.bind(core);
  const res2 = await core.wrapTransport(r2.t)('PUT', '/note');
  assert.equal(res2.status, 401);
  assert.equal(r2.seen.length, 2);
  assert.equal(client.calls.refresh.length, 2);
});

test('network error during refresh never signs out', async () => {
  for (const failure of [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => ({ data: { session: null }, error: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }) }),
    async () => ({ data: { session: null }, error: Object.assign(new Error('Bad Gateway'), { status: 502 }) })
  ]) {
    const client = stubClient({ refresh: failure });
    const core = A.createCore({ client, kv: memKv(), now: () => NOW });
    const s = sess('u1', 'stale', -3600);
    await core.adopt(s);
    const ok = await core.refresh();
    assert.equal(ok, false);
    assert.equal(core.session, s, 'stale session kept');
    assert.equal(core.state, 'offline');
  }
});

test('only a dead grant sets auth-needed', async () => {
  for (const dead of [
    { error: Object.assign(new Error('Invalid Refresh Token: Refresh Token Not Found'), { code: 'refresh_token_not_found', status: 400 }) },
    { error: Object.assign(new Error('invalid_grant'), { status: 400 }) }
  ]) {
    const client = stubClient({ refresh: async () => Object.assign({ data: { session: null } }, dead) });
    const core = A.createCore({ client, kv: memKv(), now: () => NOW });
    await core.adopt(sess('u1', 'x', -10));
    assert.equal(await core.refresh(), false);
    assert.equal(core.state, 'auth-needed');
    assert.equal(core.session, null);
  }
  assert.equal(A.isDeadGrant(new TypeError('Failed to fetch')), false);
});

test('startup offline with expired access token: stored session is kept (state offline)', async () => {
  const stored = sess('u1', 'expired', -86400 * 7);
  const storage = { getItem: async (k) => (k === 'sb-k' ? JSON.stringify(stored) : null) };
  const client = stubClient({
    refresh: async () => assert.fail(),
    getSession: async () => ({ data: { session: null }, error: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError' }) })
  });
  const core = A.createCore({ client, kv: memKv(), now: () => NOW, storage, storageKey: 'sb-k' });
  assert.equal(await core.load(), true);
  assert.equal(core.state, 'offline');
  assert.equal(core.session.access_token, 'expired');
});

test('user pin: first sign-in pins kv.user_id; a different user blocks sync', async () => {
  const kv = memKv();
  const client = stubClient({ refresh: async () => ({ data: { session: null }, error: null }) });
  const core = A.createCore({ client, kv, now: () => NOW });
  assert.equal(await core.adopt(sess('alice', 'a', 3600)), true);
  assert.equal(kv.m.get('user_id'), 'alice');
  assert.equal(await core.adopt(sess('mallory', 'm', 3600)), false);
  assert.equal(core.state, 'blocked');
  assert.equal(core.session, null);
  assert.match(core.message, /different account/);
  assert.equal(kv.m.get('user_id'), 'alice', 'pin never overwritten');
  const r = recTransport([]); r.bind(core);
  await assert.rejects(core.wrapTransport(r.t)('GET', '/sync'), /different account/);
  assert.equal(r.seen.length, 0);
});

test('user pin: a store that is not ready blocks — the pin is never guessed or written (QA D2)', async () => {
  const client = stubClient({ refresh: async () => ({ data: { session: null }, error: null }) });
  // pinned to alice, store not open yet, an intruder's session arrives (the cold-launch race)
  const kv = memKv({ user_id: 'alice' }, { ready: false });
  const core = A.createCore({ client, kv, now: () => NOW });
  assert.equal(await core.adopt(sess('intruder', 'i', 3600)), false);
  assert.equal(core.state, 'blocked');
  assert.equal(core.session, null);
  assert.match(core.message, /could not confirm which account/);
  assert.match(core.message, /not opened/);
  assert.equal(kv.sets, 0, 'no pin write attempted');
  const r = recTransport([]); r.bind(core);
  await assert.rejects(core.wrapTransport(r.t)('GET', '/sync'), /could not confirm/);
  assert.equal(r.seen.length, 0, 'no request reached the wire');
  // once the store is open: the pin decides — the intruder is still out, alice gets in
  kv.open();
  assert.equal(await core.adopt(sess('intruder', 'i', 3600)), false);
  assert.match(core.message, /different account/);
  assert.equal(await core.adopt(sess('alice', 's', 3600)), true);
  assert.equal(core.state, 'ok');
  assert.equal(kv.m.get('user_id'), 'alice');
  // a fresh device (no pin) whose store is not ready does not pin the first user blind
  const kv2 = memKv({}, { ready: false });
  const c2 = A.createCore({ client, kv: kv2, now: () => NOW });
  assert.equal(await c2.adopt(sess('someone', 'x', 3600)), false);
  assert.equal(c2.state, 'blocked');
  assert.equal(kv2.sets, 0);
  assert.equal(kv2.m.has('user_id'), false);
});

test('sign-in: authorize url → oauth(noet) → exchangeCodeForSession(code)', async () => {
  const client = stubClient({ refresh: async () => ({}) });
  const core = A.createCore({ client, kv: memKv(), now: () => NOW });
  const oauthCalls = [];
  const ok = await core.signIn(async (o) => { oauthCalls.push(o); return { url: 'noet://auth-callback?code=CODE123' }; });
  assert.equal(ok, true);
  assert.deepEqual(client.calls.oauth[0], { provider: 'github', options: { redirectTo: 'noet://auth-callback', skipBrowserRedirect: true } });
  assert.equal(oauthCalls[0].callbackScheme, 'noet');
  assert.match(oauthCalls[0].url, /code_challenge=/);
  assert.deepEqual(client.calls.exchange, ['CODE123']);
  assert.equal(core.state, 'ok');
  await assert.rejects(core.complete('noet://auth-callback?error=access_denied&error_description=denied'), /denied/);
  assert.equal(client.calls.exchange.length, 1);
});

test('offline launch is signed in before getSession settles (no 25 s retry wait)', async () => {
  const stored = sess('u1', 'expired', -3600);
  const storage = { getItem: async () => JSON.stringify(stored) };
  const client = stubClient({ refresh: async () => assert.fail(), getSession: () => new Promise(() => {}) });
  const core = A.createCore({ client, kv: memKv(), now: () => NOW, storage, storageKey: 'sb-k' });
  core.load();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(core.session && core.session.access_token, 'expired');
  assert.equal(core.state, 'offline');
});

/* ---------------- the REAL vendored supabase-js ---------------- */
function loadSupabase() {
  const ctx = { console, URL, URLSearchParams, TextEncoder, TextDecoder, crypto: globalThis.crypto, setTimeout, clearTimeout, setInterval, clearInterval, Headers, Request, Response, AbortController, btoa, atob, WebSocket: globalThis.WebSocket || class {} };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(ROOT + 'source-app/supabase-js.min.js', 'utf8'), ctx);
  return ctx.supabase;
}
function memKeychain() {
  const m = new Map();
  return { m, secureGet: async ({ key }) => ({ value: m.has(key) ? m.get(key) : null }), secureSet: async ({ key, value }) => { m.set(key, value); }, secureRemove: async ({ key }) => { m.delete(key); } };
}
const tokenBody = (tok, uid, exp) => JSON.stringify({ access_token: tok, token_type: 'bearer', expires_in: exp, expires_at: Math.floor(Date.now() / 1000) + exp, refresh_token: 'rt-' + tok, user: { id: uid, aud: 'authenticated', user_metadata: { user_name: uid } } });

test('real supabase-js: PKCE authorize url + code exchange carries the Keychain verifier', async () => {
  const sb = loadSupabase();
  const kc = memKeychain();
  const reqs = [];
  const fetchStub = async (url, init) => {
    reqs.push({ url: String(url), body: init && init.body });
    if (/\/token\?grant_type=pkce/.test(String(url))) return new Response(tokenBody('AT1', 'u-real', 3600), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const client = sb.createClient('https://exampleprojectref000.supabase.co', 'anon', {
    auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false, persistSession: true, storage: A.KeychainStorage(kc), storageKey: 'sb-test-auth-token' },
    global: { fetch: fetchStub }
  });
  const core = A.createCore({ client, kv: memKv(), now: () => Date.now() });
  let authorize = null;
  await core.signIn(async ({ url }) => { authorize = new URL(url); return { url: 'noet://auth-callback?code=REALCODE' }; });
  assert.equal(authorize.host, 'exampleprojectref000.supabase.co');
  assert.equal(authorize.pathname, '/auth/v1/authorize');
  assert.equal(authorize.searchParams.get('provider'), 'github');
  assert.equal(authorize.searchParams.get('redirect_to'), 'noet://auth-callback');
  assert.ok(authorize.searchParams.get('code_challenge').length >= 43);
  assert.equal(authorize.searchParams.get('code_challenge_method'), 's256');
  const tok = reqs.find((r) => /grant_type=pkce/.test(r.url));
  const body = JSON.parse(tok.body);
  assert.equal(body.auth_code, 'REALCODE');
  assert.ok(body.code_verifier && body.code_verifier.length >= 43, 'verifier came back out of the Keychain');
  const saved = JSON.parse(kc.m.get('sb-test-auth-token'));
  assert.equal(saved.access_token, 'AT1', 'session persisted to Keychain');
  assert.equal(core.state, 'ok');
});

test('real supabase-js: expired session + network down → still signed in, Keychain intact', async () => {
  const sb = loadSupabase();
  const kc = memKeychain();
  const expired = JSON.parse(tokenBody('OLD', 'u-real', 3600));
  expired.expires_at = Math.floor(Date.now() / 1000) - 7 * 86400;
  kc.m.set('sb-test-auth-token', JSON.stringify(expired));
  const client = sb.createClient('https://exampleprojectref000.supabase.co', 'anon', {
    auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false, persistSession: true, storage: A.KeychainStorage(kc), storageKey: 'sb-test-auth-token' },
    global: { fetch: async () => { throw new TypeError('Failed to fetch'); } }
  });
  const core = A.createCore({ client, kv: memKv(), now: () => Date.now(), storage: A.KeychainStorage(kc), storageKey: 'sb-test-auth-token' });
  assert.equal(await core.load(), true);
  assert.equal(core.session.access_token, 'OLD');
  assert.equal(core.state, 'offline');
  assert.equal(await core.refresh(), false);
  assert.equal(core.state, 'offline');
  assert.ok(kc.m.has('sb-test-auth-token'), 'Keychain session not removed');
});

test('real supabase-js: revoked refresh token → auth-needed', async () => {
  const sb = loadSupabase();
  const kc = memKeychain();
  const expired = JSON.parse(tokenBody('OLD', 'u-real', 3600));
  expired.expires_at = Math.floor(Date.now() / 1000) - 60;
  kc.m.set('sb-test-auth-token', JSON.stringify(expired));
  const client = sb.createClient('https://exampleprojectref000.supabase.co', 'anon', {
    auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: false, persistSession: true, storage: A.KeychainStorage(kc), storageKey: 'sb-test-auth-token' },
    global: { fetch: async () => new Response(JSON.stringify({ code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' }), { status: 400, headers: { 'content-type': 'application/json' } }) }
  });
  const core = A.createCore({ client, kv: memKv(), now: () => Date.now() });
  await core.adopt(expired);
  assert.equal(await core.refresh(), false);
  assert.equal(core.state, 'auth-needed');
});
