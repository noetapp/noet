// Rig for the encrypted AI proxy: host/ai-proxy.php under `php -S`, a stub upstream
// (stands in for z.ai + Brave, records what the proxy forwarded) and a raw TCP
// capture proxy in front of php (records the exact request bytes on the wire —
// what a network HTTPS-inspection proxy would see after TLS interception).
// All ports are ephemeral (listen(0)), so these suites never collide with the
// registered noet test ports or each other.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const Crypt = createRequire(import.meta.url)(path.join(ROOT, 'source-app/noet-ai-crypt.js'));
export const ORIGIN = 'https://noet.online';

export const newKey = () => crypto.randomBytes(32).toString('base64url');

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

export async function startRig(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-aiproxy-'));
  const aiKey = opts.aiKey || newKey();
  const keyFile = path.join(dir, 'noet-ai-key.php');
  if (!opts.noKeyFile) fs.writeFileSync(keyFile, "<?php return '" + aiKey + "';\n");

  // stub upstream: /chat answers an OpenAI-shaped completion, /search a Brave-shaped result
  const seen = [];
  const redirected = [];
  const target = createServer((req, res) => {
    redirected.push({ url: req.url, headers: req.headers });
    res.end('redirect target must never be reached');
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const redirectUrl = 'http://127.0.0.1:' + target.address().port + '/private';
  const upstream = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: b });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: redirectUrl });
        res.end('redirect');
      } else if (req.url === '/big') {
        res.end('x'.repeat(2 * 1024 * 1024));
      } else if (req.url === '/cap') {
        res.end('x'.repeat(1048576));
      } else if (req.url.split('?')[0].endsWith('/models')) {
        // an OpenAI-shaped model list (Settings ▸ AI cleanup ▸ Browse models)
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model-b', name: 'Stub B' }, { id: 'stub-model-a' }] }));
      } else if (req.url.startsWith('/chat')) {
        res.statusCode = opts.chatStatus || 200;
        res.end(JSON.stringify({ choices: [{ message: { content: 'stub says OK' } }] }));
      } else {
        res.end(JSON.stringify({ web: { results: [{ title: 'Stub result', url: 'https://www.iana.org/', description: 'from the stub' }] } }));
      }
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const up = 'http://127.0.0.1:' + upstream.address().port;

  const phpPort = await freePort();
  const php = spawn('php', ['-S', '127.0.0.1:' + phpPort, '-t', path.join(ROOT, 'host')], {
    env: Object.assign({}, process.env, {
      NOET_AI_KEY_FILE: keyFile,
      NOET_AI_NONCE_DIR: opts.nonceDir || path.join(dir, 'nonces'),
      NOET_AI_UPSTREAM_CHAT: up + '/chat',
      NOET_AI_UPSTREAM_SEARCH: up + '/search',
      NOET_AI_TEST_UPSTREAM_ORIGIN: up,
      NOET_AI_TEST_DNS: JSON.stringify(opts.dns || {}),
      NOET_AI_TEST_ORIGIN: opts.testOrigin || ''
    }),
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let phpErr = '';
  php.stderr.on('data', (c) => { phpErr += c; });

  // raw capture proxy: client → [record bytes] → php
  const wire = [];
  const cap = net.createServer((c) => {
    const rec = { bytes: [] };
    wire.push(rec);
    const s = net.connect(phpPort, '127.0.0.1');
    c.on('data', (d) => { rec.bytes.push(Buffer.from(d)); s.write(d); });
    s.on('data', (d) => c.write(d));
    c.on('end', () => s.end()); s.on('end', () => c.end());
    c.on('error', () => s.destroy()); s.on('error', () => c.destroy());
  });
  await new Promise((r) => cap.listen(0, '127.0.0.1', r));

  const direct = 'http://127.0.0.1:' + phpPort + '/ai-proxy.php';
  const captured = 'http://127.0.0.1:' + cap.address().port + '/ai-proxy.php';
  for (let i = 0; i < 100; i++) {   // wait for php -S
    try { await fetch(direct, { method: 'OPTIONS' }); break; } catch (e) { await new Promise((r) => setTimeout(r, 50)); }
  }

  // the fetch the shipped client is handed; adds the Origin a browser would send
  const originFetch = (u, o) => fetch(u, Object.assign({}, o, { headers: Object.assign({ Origin: ORIGIN }, o.headers || {}) }));

  return {
    dir, aiKey, keyFile, seen, redirected, up, redirectUrl, wire, direct, captured, originFetch,
    phpErr: () => phpErr,
    wireText: () => wire.map((w) => Buffer.concat(w.bytes).toString('latin1')).join('\n'),
    // one call through the SHIPPED client code path (noet-ai-crypt.js request())
    call: (mode, upstreamKey, payload, o = {}) => Crypt.request(Object.assign({
      fetch: originFetch, url: o.url || direct, aiKey: o.aiKey || aiKey, mode, upstreamKey, payload
    }, o.now ? { now: o.now } : {}, o.upstreamUrl ? { upstreamUrl: o.upstreamUrl } : {})),
    // POST a hand-built wire body, return {status, json}
    post: async (body, headers = {}, relayUrl = direct) => {
      const r = await originFetch(relayUrl, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body });
      const t = await r.text();
      let j = null; try { j = JSON.parse(t); } catch (e) {}
      return { status: r.status, json: j, text: t };
    },
    // Protocol tests use the shipped seal/open primitives until WP-B wires request().
    sealed: async (fields, o = {}) => {
      const { env, nonce, key } = await sealRequest(aiKey, fields);
      const r = await originFetch(o.url || direct, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(env) });
      if (!r.ok) throw new Error('AI proxy HTTP ' + r.status + ': ' + (await r.json()).error);
      return Crypt.open(key, await r.json(), Crypt.AAD_RESP + nonce);
    },
    async close() {
      php.kill('SIGKILL');
      await new Promise((r) => upstream.close(r));
      await new Promise((r) => target.close(r));
      await new Promise((r) => cap.close(r));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/* a sealed request envelope built with the shipped primitives, for hostile-shape tests */
export async function sealRequest(aiKey, fields = {}) {
  const key = await Crypt.importKey(aiKey);
  const nonce = fields.nonce || Crypt.newNonce();
  const env = await Crypt.seal(key, Object.assign({
    v: 1, ts: Date.now(), nonce, mode: 'chat', key: 'glm-test-key',
    payload: { model: 'glm-5.3-flash', messages: [{ role: 'user', content: 'hi' }] }
  }, fields, { nonce }), Crypt.AAD_REQ);
  return { env, nonce, key };
}
