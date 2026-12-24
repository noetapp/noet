/* Shared harness for the noet-notes service suites.
 *
 * Starts the REAL service file (cloud/noet-notes-service.mjs) as a child
 * process on the registered test port (tests/ports.json → noet.test_service)
 * with NODE_ENV=test, a throwaway NOET_DATA_DIR and static test tokens — no
 * Supabase, never server. Suites run one file at a time (tests/run.sh passes
 * --test-concurrency=1) because they share the port. */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SERVICE_FILE = path.join(ROOT, 'cloud', 'noet-notes-service.mjs');

/* ports come from the registry (never hardcoded); env overrides for other hosts */
const REGISTRY = process.env.PORT_REGISTRY || new URL('../ports.json', import.meta.url);
function registryPort(key, envName) {
  if (process.env[envName]) return Number(process.env[envName]);
  const reg = JSON.parse(readFileSync(REGISTRY, 'utf8'));
  const p = reg.project_port_blocks && reg.project_port_blocks.noet && reg.project_port_blocks.noet[key];
  if (!p) throw new Error('tests/ports.json has no noet.' + key + ' (set ' + envName + ')');
  return Number(p);
}
export const TEST_PORT = registryPort('test_service', 'NOET_TEST_PORT');
export const PROXY_PORT = registryPort('test_netem_proxy', 'NOET_PROXY_PORT');

export const TICKET_SECRET = 'test-ticket-secret-not-for-prod';
export const TOK_A = 'tok-alice';
export const TOK_B = 'tok-bob';
export const USER_A = 'user-a-0000';
export const USER_B = 'user-b-1111';

export const userDirKey = (u) => createHash('sha1').update(u).digest('hex').slice(0, 12);
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const forgeTicket = (user, exp, secret = TICKET_SECRET) =>
  exp + '.' + Buffer.from(user).toString('base64url') + '.' +
  createHmac('sha256', secret).update(user + '.' + exp).digest('hex');

/* start a service instance. opts.env overrides/extends (undefined deletes);
 * opts.seed(dataDir) runs before start (pre-seeded blobs for the hasher). */
/* true when something is already accepting connections on 127.0.0.1:port */
export function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1000, () => { s.destroy(); resolve(false); });
  });
}

/* children still alive when this process exits are killed — a timed-out or
 * interrupted suite must never leave a service squatting on the test port
 * (a leftover once made 10 tests fail against someone else's stale build) */
const live = new Set();
function reapAll() { for (const c of live) { try { c.kill('SIGKILL'); } catch (e) {} } }
process.once('exit', reapAll);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { reapAll(); process.exit(130); });

export async function startService(opts = {}) {
  const port = opts.port || TEST_PORT;
  // refuse BEFORE spawning: a foreign listener would answer /health and the
  // suite would silently run against a service that is not this build
  if (await portInUse(port)) {
    throw new Error('test port ' + port + ' is already in use by another process — refusing to start ' +
      '(find it: lsof -iTCP:' + port + ' -sTCP:LISTEN; or set NOET_TEST_PORT to a free registered port)');
  }
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'noet-svc-test-'));
  if (opts.seed) opts.seed(dataDir);
  const env = Object.assign({
    PATH: process.env.PATH,
    HOME: dataDir,
    PORT: String(port),
    NODE_ENV: 'test',
    NOET_DATA_DIR: dataDir,
    NOET_TEST_TOKENS: TOK_A + ':' + USER_A + ',' + TOK_B + ':' + USER_B,
    NOET_ATT_TICKET_SECRET: TICKET_SECRET,
    SUPABASE_URL: 'http://127.0.0.1:9',          // discard port: any real introspection fails fast
    SUPABASE_ANON_KEY: 'test-anon',
    ALLOWED_ORIGINS: 'https://noet.online,capacitor://localhost'
  }, opts.env || {});
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const child = spawn(process.execPath, ['--no-warnings', SERVICE_FILE], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });
  live.add(child);
  child.once('exit', () => live.delete(child));
  const url = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 10000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('service exited early: ' + log);
    // ready = OUR child logged that it bound the port AND /health answers
    if (log.includes('listening on 127.0.0.1:' + port)) {
      try { const r = await fetch(url + '/health'); if (r.ok) break; } catch (e) {}
    }
    if (Date.now() > deadline) { child.kill('SIGKILL'); throw new Error('service did not come up: ' + log); }
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    url, dataDir, child, port,
    log: () => log,
    attPath: (user, file) => path.join(dataDir, 'atts', userDirKey(user), file),
    async stop() {
      if (child.exitCode === null) {
        const gone = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await gone;
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
  };
}

export function seedBlob(dataDir, user, file, buf) {
  const d = path.join(dataDir, 'atts', userDirKey(user));
  mkdirSync(d, { recursive: true });
  writeFileSync(path.join(d, file), buf);
}

/* fetch wrapper: bearer token + JSON convenience. base defaults to svc.url */
export async function call(svc, method, p, { token = TOK_A, body, headers = {}, base } = {}) {
  const h = Object.assign({}, headers);
  if (token) h.Authorization = 'Bearer ' + token;
  let payload = body;
  if (body !== undefined && !(body instanceof Uint8Array) && typeof body !== 'string') {
    payload = JSON.stringify(body); h['Content-Type'] = 'application/json';
  }
  const r = await fetch((base || svc.url) + p, { method, headers: h, body: payload });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch (e) {}
  return { status: r.status, headers: r.headers, buf, json };
}

/* raw http request that sends only part of a declared body, then drops the
 * connection — a client dying mid-upload */
export function abortedPut(url, headers, declaredLen, partial) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'PUT',
      headers: Object.assign({ 'Content-Length': declaredLen }, headers) });
    req.on('error', () => resolve());
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.write(partial, () => setTimeout(() => { req.destroy(); resolve(); }, 150));
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* deterministic pseudo-random bytes (xorshift) */
export function bytes(n, seed = 1) {
  const b = Buffer.alloc(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; b[i] = x & 0xff; }
  return b;
}
