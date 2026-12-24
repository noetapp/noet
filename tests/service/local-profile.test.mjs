/* NOET_PROFILE=work-agents: the work Mac's local-token mode (the design notes
 * sections 4 and 8, L1-L10). Every test runs the real service file as a child process. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { startService, call, ROOT, PROXY_PORT, TOK_A } from './helpers.mjs';

const LOCAL_TOKEN = 'Zk3-local-token-0123456789abcdefghijklmnopqrstuvwxyz';
const INDEX = '<!doctype html><html><head><title>t</title></head><body>app</body></html>';

/* a throwaway ~/.noet-shaped tree: app/, runtime/local-token, backups/ */
function fixture(extra = {}) {
  const fx = mkdtempSync(path.join(os.tmpdir(), 'noet-work-fx-'));
  mkdirSync(path.join(fx, 'app'), { recursive: true });
  mkdirSync(path.join(fx, 'runtime'), { recursive: true });
  writeFileSync(path.join(fx, 'app', 'index.html'), INDEX);
  writeFileSync(path.join(fx, 'app', 'Notes.dc.html'), INDEX.replace('app', 'notes'));
  writeFileSync(path.join(fx, 'app', 'sw.js'), '// sw');
  writeFileSync(path.join(fx, 'app', 'font.woff2'), 'woff');
  writeFileSync(path.join(fx, 'secret.txt'), 'OUTSIDE-THE-APP-DIR');
  writeFileSync(path.join(fx, 'runtime', 'local-token'), LOCAL_TOKEN + '\n', { mode: 0o600 });
  for (const [f, c] of Object.entries(extra)) writeFileSync(path.join(fx, f), c);
  return fx;
}

async function withWork(opts, fn) {
  const fx = fixture(opts.files);
  const svc = await startService({
    env: Object.assign({
      NOET_PROFILE: 'work-agents', SUPABASE_URL: undefined, SUPABASE_ANON_KEY: undefined,
      NOET_STATIC_DIR: path.join(fx, 'app'), NOET_LOCAL_TOKEN_FILE: path.join(fx, 'runtime', 'local-token'),
      NOET_CONF_DIR: fx
    }, opts.env || {})
  });
  try { await fn(svc, fx); } finally { await svc.stop(); rmSync(fx, { recursive: true, force: true }); }
}

/* raw request: lets a test set Host and send a path exactly as written (fetch forbids both) */
function raw(svc, { method = 'GET', p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: svc.port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const bearer = (t = LOCAL_TOKEN) => ({ Authorization: 'Bearer ' + t });

test('L1: work-agents starts with no SUPABASE_URL; home mode still refuses to', async () => {
  await withWork({}, async (svc) => {
    assert.equal((await raw(svc, { p: '/health', headers: { host: '127.0.0.1:' + svc.port } })).status, 200);
  });
  await assert.rejects(startService({ env: { SUPABASE_URL: undefined } }), /refusing to start: SUPABASE_URL is not set/);
});

test('L1b: an unknown profile name, or a missing/short token file, refuses to start', async () => {
  await assert.rejects(startService({ env: { NOET_PROFILE: 'work-agent' } }), /unknown NOET_PROFILE/);
  const fx = fixture({ 'runtime/local-token': 'short' });
  try {
    await assert.rejects(startService({ env: { NOET_PROFILE: 'work-agents', SUPABASE_URL: undefined,
      NOET_STATIC_DIR: path.join(fx, 'app'), NOET_LOCAL_TOKEN_FILE: path.join(fx, 'runtime', 'local-token') } }), /shorter than 32/);
  } finally { rmSync(fx, { recursive: true, force: true }); }
});

test('L2: right token 200; wrong, missing, and test-token bearers 401', async () => {
  await withWork({}, async (svc) => {
    const ok = await call(svc, 'GET', '/api/sync?since=0', { token: LOCAL_TOKEN });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.notes, []);
    assert.equal((await call(svc, 'GET', '/api/sync?since=0', { token: LOCAL_TOKEN + 'x' })).status, 401);
    assert.equal((await call(svc, 'GET', '/api/sync?since=0', { token: LOCAL_TOKEN.slice(0, -1) })).status, 401);
    assert.equal((await call(svc, 'GET', '/api/sync?since=0', { token: null })).status, 401);
    // NOET_TEST_TOKENS is set by the harness: it must mean nothing in this mode
    assert.equal((await call(svc, 'GET', '/api/sync?since=0', { token: TOK_A })).status, 401);
  });
});

test('L2: a JWT-shaped token never reaches Supabase', async () => {
  const hits = [];
  const stub = http.createServer((req, res) => { hits.push(req.url); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":"u"}'); });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = b64({ alg: 'RS256' }) + '.' + b64({ sub: 'u', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
  try {
    await withWork({ env: { SUPABASE_URL: 'http://127.0.0.1:' + stub.address().port, SUPABASE_ANON_KEY: 'k' } }, async (svc) => {
      assert.equal((await call(svc, 'GET', '/api/sync?since=0', { token: jwt })).status, 401);
      assert.equal((await call(svc, 'GET', '/api/note?id=x', { token: jwt })).status, 401);
    });
    assert.deepEqual(hits, []);
  } finally { stub.close(); }
});

test('L3: a foreign Host gets 403 on /, /api/sync, /api/local-session, /health, /__sync', async () => {
  await withWork({}, async (svc) => {
    for (const host of ['evil.example.com', 'evil.example.com:' + svc.port, '127.0.0.1', 'localhost:1', '127.0.0.1.nip.io:' + svc.port]) {
      for (const p of ['/', '/api/sync?since=0', '/api/local-session', '/health', '/__health', '/index.html']) {
        const r = await raw(svc, { p, headers: Object.assign({ host, 'sec-fetch-site': 'same-origin' }, bearer()) });
        assert.equal(r.status, 403, 'Host "' + host + '" ' + p);
        assert.ok(!r.text.includes(LOCAL_TOKEN));
      }
      assert.equal((await raw(svc, { method: 'POST', p: '/__sync', headers: { host }, body: '{}' })).status, 403);
      assert.equal((await raw(svc, { method: 'OPTIONS', p: '/api/sync', headers: { host } })).status, 403);
    }
    for (const host of ['localhost:' + svc.port, '127.0.0.1:' + svc.port, '[::1]:' + svc.port, 'LOCALHOST:' + svc.port]) {
      assert.equal((await raw(svc, { p: '/', headers: { host } })).status, 200, host);
    }
  });
});

test('L4: /api/local-session hands the token to same-origin callers only', async () => {
  await withWork({}, async (svc) => {
    const host = '127.0.0.1:' + svc.port;
    for (const site of ['cross-site', 'same-site', 'none', undefined, 'Same-Origin-ish']) {
      const h = { host }; if (site !== undefined) h['sec-fetch-site'] = site;
      const r = await raw(svc, { p: '/api/local-session', headers: h });
      assert.equal(r.status, 403, String(site));
      assert.ok(!r.text.includes(LOCAL_TOKEN));
    }
    const ok = await raw(svc, { p: '/api/local-session', headers: { host, 'sec-fetch-site': 'same-origin' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.token, LOCAL_TOKEN);
    assert.match(ok.headers['cache-control'], /no-store/);
    assert.equal((await raw(svc, { method: 'POST', p: '/api/local-session', headers: { host, 'sec-fetch-site': 'same-origin' } })).status, 405);
    // the hand-out is not in any static file
    assert.ok(!(await raw(svc, { p: '/sync-config.js', headers: { host } })).text.includes(LOCAL_TOKEN));
  });
});

test('L5: a foreign Origin gets no ACAO and no Private-Network header', async () => {
  await withWork({}, async (svc) => {
    const host = '127.0.0.1:' + svc.port;
    for (const origin of ['https://noet.online', 'https://evil.example.com', 'capacitor://localhost']) {
      const reqs = [
        raw(svc, { p: '/api/sync?since=0', headers: Object.assign({ host, origin }, bearer()) }),
        raw(svc, { p: '/api/sync?since=0', headers: { host, origin } }),
        raw(svc, { method: 'OPTIONS', p: '/api/sync', headers: { host, origin, 'access-control-request-method': 'GET', 'access-control-request-private-network': 'true' } }),
        raw(svc, { p: '/', headers: { host, origin } })
      ];
      for (const r of await Promise.all(reqs)) {
        assert.equal(r.headers['access-control-allow-origin'], undefined, origin);
        assert.equal(r.headers['access-control-allow-private-network'], undefined, origin);
        assert.equal(r.headers['access-control-allow-methods'], undefined, origin);
      }
    }
  });
});

test('L6: the CSP is exact; relay off and ALLOW_CONNECT change connect-src only', async () => {
  const head = "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src ";
  const tail = "; img-src 'self' data: blob:; font-src 'self'; frame-src 'self' blob:; worker-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'";
  // inline scripts are allowed by sha256 (never 'unsafe-inline'); strip them to compare the fixed part
  const noHashes = (c) => c.replace(/ 'sha256-[A-Za-z0-9+\/=]+'/g, '').replace(" 'unsafe-hashes'", '');
  const hashesOf = (c) => [...c.matchAll(/'sha256-([A-Za-z0-9+\/=]+)'/g)].map((m) => m[1]);
  const inlineScripts = (t) => [...t.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => createHash('sha256').update(m[1]).digest('base64'));
  // no CLIPBOARD_RELAY_URL configured = no relay host in the CSP, even with the relay switch on
  await withWork({}, async (svc) => {
    const csp = (await raw(svc, { p: '/', headers: { host: '127.0.0.1:' + svc.port } })).headers['content-security-policy'];
    assert.equal(noHashes(csp), head + "'self'" + tail, 'no relay URL configured');
  });
  const relayConf = 'CLIPBOARD_RELAY=on\nCLIPBOARD_RELAY_URL=https://notes.example.com/app/clipboard.php\n';
  const relayFx = mkdtempSync(path.join(os.tmpdir(), 'noet-relay-conf-'));
  writeFileSync(path.join(relayFx, 'profile.conf'), relayConf);
  await withWork({ env: { NOET_PROFILE_CONF: path.join(relayFx, 'profile.conf') } }, async (svc) => {
    const host = '127.0.0.1:' + svc.port;
    for (const p of ['/', '/index.html', '/Notes.dc.html', '/sw.js']) {
      const r = await raw(svc, { p, headers: { host } });
      const csp = r.headers['content-security-policy'];
      assert.equal(noHashes(csp), head + "'self' https://notes.example.com/app/clipboard.php" + tail, p);
      assert.deepEqual(hashesOf(csp), p === '/sw.js' ? [] : inlineScripts(r.text), p + ': one hash per inline script');
      if (p !== '/sw.js') assert.equal(hashesOf(csp).length, 1, p + ': just the mirror snippet');
    }
    assert.equal((await raw(svc, { p: '/font.woff2', headers: { host } })).headers['content-type'], 'font/woff2');
  });
  const conf = 'MODE=agents\nCLIPBOARD_RELAY=off\nALLOW_CONNECT=http://127.0.0.1:11434 https://llm.corp.example/v1 https://x.example;img-src *\n';
  const fx = fixture({ 'profile.conf': conf });
  const svc = await startService({ env: { NOET_PROFILE: 'work-agents', SUPABASE_URL: undefined,
    NOET_STATIC_DIR: path.join(fx, 'app'), NOET_LOCAL_TOKEN_FILE: path.join(fx, 'runtime', 'local-token'),
    NOET_PROFILE_CONF: path.join(fx, 'profile.conf') } });
  try {
    const r = await raw(svc, { p: '/', headers: { host: '127.0.0.1:' + svc.port } });
    assert.equal(noHashes(r.headers['content-security-policy']), head + "'self' http://127.0.0.1:11434 https://llm.corp.example/v1" + tail);
    assert.ok(!r.headers['content-security-policy'].includes('noet.online'));
  } finally { await svc.stop(); rmSync(fx, { recursive: true, force: true }); }
});

test('L7: /fetchimg and /gate/code are 404 (with and without the token)', async () => {
  await withWork({ env: { NOET_GATE_TOTP_SECRET: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', NOET_GATE_USER_IDS: 'local', NOET_GATE_REFUSE_ORIGINS: 'https://noet.online' } }, async (svc) => {
    const host = '127.0.0.1:' + svc.port;
    for (const t of [bearer(), {}]) {
      assert.equal((await raw(svc, { p: '/api/fetchimg?page=https%3A%2F%2Fexample.com%2F', headers: Object.assign({ host }, t) })).status, 404);
      assert.equal((await raw(svc, { method: 'POST', p: '/api/gate/code', headers: Object.assign({ host }, t), body: '{}' })).status, 404);
    }
    // and the un-prefixed paths are not the API in this mode
    assert.equal((await raw(svc, { p: '/fetchimg?page=x', headers: { host } })).status, 404);
    assert.equal((await raw(svc, { p: '/sync?since=0', headers: Object.assign({ host }, bearer()) })).status, 404);
  });
});

test('L8: path traversal and symlink escapes return 404 and never leak the file', async () => {
  await withWork({}, async (svc, fx) => {
    symlinkSync(path.join(fx, 'secret.txt'), path.join(fx, 'app', 'link.txt'));
    const host = '127.0.0.1:' + svc.port;
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%2fsecret.txt', '/..%2f..%2fdata/noet.db',
                     '/../../../../etc/passwd', '/link.txt', '/%00', '/..\\secret.txt', '/.hidden', '/app/../../secret.txt']) {
      const r = await raw(svc, { p, headers: { host } });
      assert.equal(r.status, 404, p);
      assert.ok(!r.text.includes('OUTSIDE-THE-APP-DIR') && !r.text.includes('root:'), p);
    }
    assert.equal((await raw(svc, { p: '/index.html', headers: { host } })).status, 200);
  });
});

test('L9b: /__sync refuses posts from other web pages and writes nothing', async () => {
  const payload = JSON.stringify({ key: 'catnotes.v1', value: JSON.stringify({ notes: [], folders: [] }) });
  const dest = mkdtempSync(path.join(os.tmpdir(), 'noet-mirror-x-'));
  try {
    await withWork({ files: { 'backup.conf': 'MIRROR=true\nDEST=' + dest + '\n' } }, async (svc) => {
      const host = '127.0.0.1:' + svc.port;
      const post = (headers) => raw(svc, { method: 'POST', p: '/__sync', headers: Object.assign({ host, 'content-type': 'application/json' }, headers), body: payload });
      const file = path.join(dest, 'noet-notes-live.json');
      // a page on another site, another localhost port, or a no-cors form post with no Origin
      for (const h of [{ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }, { 'sec-fetch-site': 'same-site', origin: 'http://localhost:9999' },
        { 'sec-fetch-site': 'none' }, { origin: 'https://evil.example' }, { origin: 'http://localhost:9999' }, {}]) {
        const r = await post(h);
        assert.equal(r.status, 403, JSON.stringify(h));
        assert.equal(existsSync(file), false, 'nothing written for ' + JSON.stringify(h));
      }
      // the page's own fetch: same-origin (Sec-Fetch-Site), or an old browser's Origin equal to this server
      assert.equal((await post({ 'sec-fetch-site': 'same-origin' })).status, 204);
      assert.equal(existsSync(file), true);
      rmSync(file);
      assert.equal((await post({ origin: 'http://' + host })).status, 204);
      // a header that says cross-site wins over a matching Origin
      rmSync(file);
      assert.equal((await post({ 'sec-fetch-site': 'cross-site', origin: 'http://' + host })).status, 403);
      assert.equal(existsSync(file), false);
    });
  } finally { rmSync(dest, { recursive: true, force: true }); }
});

test('L6b: an inline script in a served page is allowed by hash only', async () => {
  const fx = fixture({ 'app/index.html': '<!doctype html><html><head><script>location.replace("./x")</script></head><body><button onClick="{{ open }}">a</button></body></html>' });
  const svc = await startService({ env: { NOET_PROFILE: 'work-agents', SUPABASE_URL: undefined,
    NOET_STATIC_DIR: path.join(fx, 'app'), NOET_LOCAL_TOKEN_FILE: path.join(fx, 'runtime', 'local-token') } });
  try {
    const r = await raw(svc, { p: '/', headers: { host: '127.0.0.1:' + svc.port } });
    const csp = r.headers['content-security-policy'];
    const want = createHash('sha256').update('location.replace("./x")').digest('base64');
    assert.ok(csp.includes("'sha256-" + want + "'"), csp);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), csp);
    // the dc-runtime's inert onClick="{{ open }}" template attributes are allowed by exact hash, nothing wider
    assert.ok(csp.includes("'sha256-" + createHash('sha256').update('{{ open }}').digest('base64') + "'") && csp.includes("'unsafe-hashes'"), csp);
  } finally { await svc.stop(); rmSync(fx, { recursive: true, force: true }); }
});

test('sync API works under /api with the local user, and /health reports notes + webRev', async () => {
  await withWork({}, async (svc) => {
    const host = '127.0.0.1:' + svc.port;
    const h = Object.assign({ host, 'content-type': 'application/json' }, bearer());
    const put = await raw(svc, { method: 'PUT', p: '/api/note', headers: h, body: JSON.stringify({ id: 'n1', updated: 1, title: 'T', html: '<p>x</p>' }) });
    assert.equal(put.status, 200);
    assert.equal((await raw(svc, { method: 'PUT', p: '/api/note', headers: h, body: JSON.stringify({ id: 'n2', updated: 1, title: 'U', html: '' }) })).status, 200);
    assert.equal((await raw(svc, { p: '/api/sync?since=0', headers: h })).json.notes.length, 2);
    let health = (await raw(svc, { p: '/health', headers: { host } })).json;
    assert.deepEqual([health.ok, health.notes, health.webRev, health.rev], [true, 2, 0, 2]);
    // only a web client moves webRev, and it never moves backwards
    await raw(svc, { p: '/api/sync?since=2', headers: h });
    assert.equal((await raw(svc, { p: '/health', headers: { host } })).json.webRev, 0);
    await raw(svc, { p: '/api/sync?since=2', headers: Object.assign({ 'x-noet-client': 'web' }, h) });
    await raw(svc, { p: '/api/sync?since=1', headers: Object.assign({ 'x-noet-client': 'web' }, h) });
    assert.equal((await raw(svc, { p: '/health', headers: { host } })).json.webRev, 2);
    assert.equal((await raw(svc, { method: 'DELETE', p: '/api/note?id=n1&baseRev=1', headers: h })).status, 200);
    health = (await raw(svc, { p: '/api/health', headers: h })).json;
    assert.equal(health.notes, 1);
    assert.equal((await raw(svc, { p: '/api/health', headers: { host } })).status, 401);
  });
});

