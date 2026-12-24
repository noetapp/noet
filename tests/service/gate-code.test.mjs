/* POST /gate/code — the work sign-in code for the noet.online gate (GATE-WORK-OTP-PLAN §5.1, §6.2).
 * RFC 6238 SHA-1 vectors (last 6 digits of the 8-digit column), seed "12345678901234567890"
 * = base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ. Expected codes are HARDCODED, never computed
 * here: the PHP gate (the web gate/test-gate.sh) pins the same values for the same counters. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startService, call, TOK_A, TOK_B, USER_A } from './helpers.mjs';

const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const GATE_ENV = { NOET_GATE_TOTP_SECRET: SECRET, NOET_GATE_USER_IDS: USER_A, NOET_GATE_REFUSE_ORIGINS: 'https://noet.online,https://www.noet.online' };

async function withService(env, fn) {
  const svc = await startService({ env: Object.assign({}, GATE_ENV, env) });
  try { await fn(svc); } finally { await svc.stop(); }
}
const code = (svc, opts) => call(svc, 'POST', '/gate/code', opts);

test('gate-code: no bearer → 401', async () => {
  await withService({}, async (svc) => {
    assert.equal((await code(svc, { token: null })).status, 401);
  });
});

test('gate-code: ticket only → 401', async () => {
  await withService({}, async (svc) => {
    const t = await call(svc, 'POST', '/att/ticket');
    assert.equal(t.status, 200);
    const r = await call(svc, 'POST', '/gate/code?ticket=' + encodeURIComponent(t.json.ticket), { token: null });
    assert.equal(r.status, 401);
  });
});

test('gate-code: USER_B (unpinned) → 403', async () => {
  await withService({}, async (svc) => {
    const r = await code(svc, { token: TOK_B });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'not allowed');
    assert.equal((await code(svc, { token: TOK_A })).status, 200, 'positive control: the pinned user gets a code');
  });
});

test('gate-code: an origin on NOET_GATE_REFUSE_ORIGINS → 403 (the work copy is configured, not hardcoded)', async () => {
  await withService({ NOET_GATE_REFUSE_ORIGINS: 'https://noet.online,https://www.noet.online' }, async (svc) => {
    for (const o of ['https://noet.online', 'https://www.noet.online']) {
      const r = await code(svc, { headers: { Origin: o } });
      assert.equal(r.status, 403, o);
      assert.equal(r.json.error, 'not from the work copy');
    }
    assert.equal((await code(svc, { headers: { Origin: 'https://server.example-tailnet.ts.net:5553' } })).status, 200, 'the home copy gets one');
  });
});

test('gate-code: a page origin that is not a work origin still gets the code', async () => {
  await withService({}, async (svc) => {
    assert.equal((await code(svc, { headers: { Origin: 'https://example.com' } })).status, 200);
  });
});

test('gate-code: GET → 405', async () => {
  await withService({}, async (svc) => {
    assert.equal((await call(svc, 'GET', '/gate/code')).status, 405);
    assert.equal((await call(svc, 'PUT', '/gate/code', { body: '{}' })).status, 405);
  });
});

test('gate-code: RFC vectors', async () => {
  const vectors = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']];
  for (const [t, want] of vectors) {
    await withService({ NOET_TEST_NOW: String(t) }, async (svc) => {
      const r = await code(svc);
      assert.equal(r.status, 200);
      assert.equal(r.json.code, want, 'T=' + t);
      assert.equal(r.json.now, t);
      assert.equal(r.json.step, 30);
    });
  }
});

test('gate-code: periodEnds − now ∈ (0, 30] and Cache-Control: no-store', async () => {
  await withService({ NOET_TEST_NOW: '59' }, async (svc) => {
    const r = await code(svc);
    assert.equal(r.json.periodEnds, 60);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });
  await withService({}, async (svc) => {   // the real clock
    const r = await code(svc);
    const d = r.json.periodEnds - r.json.now;
    assert.ok(d > 0 && d <= 30, 'periodEnds - now = ' + d);
    assert.match(r.json.code, /^\d{6}$/);
  });
});

test('gate-code: the journal names the user and step, never the code', async () => {
  await withService({ NOET_TEST_NOW: '59' }, async (svc) => {
    assert.equal((await code(svc)).json.code, '287082');
    await new Promise((r) => setTimeout(r, 100));
    assert.match(svc.log(), /gate-code user=user-a-0000 step=1\b/);
    assert.doesNotMatch(svc.log(), /287082/);
  });
});

test('gate-code: more than 20 calls a minute → 429', async () => {
  await withService({}, async (svc) => {
    for (let i = 0; i < 20; i++) assert.equal((await code(svc)).status, 200, 'call ' + (i + 1));
    assert.equal((await code(svc)).status, 429);
  });
});

test('gate-code: secret unset → 503', async () => {
  await withService({ NOET_GATE_TOTP_SECRET: undefined }, async (svc) => {
    assert.equal((await code(svc)).status, 503);
  });
  await withService({ NOET_GATE_TOTP_SECRET: 'GEZDGNBV' }, async (svc) => {   // 5 bytes: too short = unset
    assert.equal((await code(svc)).status, 503);
  });
});

test('gate-code: user list unset → 503 (not "everyone")', async () => {
  await withService({ NOET_GATE_USER_IDS: undefined }, async (svc) => {
    const r = await code(svc);
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'gate codes not configured');
  });
});

test('gate-code: NOET_TEST_NOW ignored without NODE_ENV=test', async () => {
  /* no NODE_ENV=test means no static test tokens either, so a stub Supabase answers the
     introspection (an ephemeral port: it is this test's own, nothing registered) */
  const stub = http.createServer((req, res) => {
    if (req.url === '/auth/v1/user' && req.headers.authorization === 'Bearer ' + JWT) {
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ id: USER_A }));
    }
    res.writeHead(401); res.end('{}');
  });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const JWT = b64({ alg: 'none' }) + '.' + b64({ sub: USER_A, exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  try {
    await withService({ NODE_ENV: undefined, NOET_TEST_NOW: '59', SUPABASE_URL: 'http://127.0.0.1:' + stub.address().port }, async (svc) => {
      const r = await code(svc, { token: JWT });
      assert.equal(r.status, 200, 'the stub-introspected user gets a code');
      assert.ok(Math.abs(r.json.now - Date.now() / 1000) < 10, 'the real clock is used (now = ' + r.json.now + ')');
      assert.notEqual(r.json.code, '287082');
    });
  } finally { await new Promise((r) => stub.close(r)); }
});
