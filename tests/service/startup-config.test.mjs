// Startup config of the sync service (APP_STANDARDS 1): NOET_DATA_DIR and ALLOWED_ORIGINS are required,
// and a missing or malformed one stops the service before it opens anything, naming the setting.
//   node --test tests/service/startup-config.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const SERVICE_FILE = new URL('../../cloud/noet-notes-service.mjs', import.meta.url).pathname;
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'noet-startcfg-'));
// only the variables under test; nothing inherited from the caller (a prod or test env must not leak in)
const baseEnv = (dir, extra) => ({ PATH: process.env.PATH, HOME: dir, PORT: '0', NOET_DATA_DIR: dir, ALLOWED_ORIGINS: 'https://noet.example', ...extra });
function refuses(env) {
  const r = spawnSync(process.execPath, ['--no-warnings', SERVICE_FILE], { env, encoding: 'utf8', timeout: 15000 });
  return { status: r.status, err: r.stderr || '', out: r.stdout || '' };
}

test('NOET_DATA_DIR missing: refuses to start and names the setting', () => {
  const d = tmp();
  try {
    const r = refuses(baseEnv(d, { NOET_DATA_DIR: undefined }));
    assert.equal(r.status, 1, r.err);
    assert.match(r.err, /refusing to start: NOET_DATA_DIR is not set/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('NOET_DATA_DIR relative: refuses to start (no guessing a library location)', () => {
  const d = tmp();
  try {
    const r = refuses(baseEnv(d, { NOET_DATA_DIR: 'relative/dir' }));
    assert.equal(r.status, 1, r.err);
    assert.match(r.err, /NOET_DATA_DIR must be an absolute path, got "relative\/dir"/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('ALLOWED_ORIGINS missing: refuses to start and names the setting', () => {
  const d = tmp();
  try {
    const r = refuses(baseEnv(d, { ALLOWED_ORIGINS: undefined, ALLOWED_ORIGIN: undefined }));
    assert.equal(r.status, 1, r.err);
    assert.match(r.err, /refusing to start: ALLOWED_ORIGINS is not set/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('ALLOWED_ORIGINS with a path or no scheme: refuses to start and names the bad entry', () => {
  const d = tmp();
  try {
    let r = refuses(baseEnv(d, { ALLOWED_ORIGINS: 'https://noet.example/app' }));
    assert.equal(r.status, 1, r.err);
    assert.match(r.err, /ALLOWED_ORIGINS entry "https:\/\/noet\.example\/app" is not an origin/);
    r = refuses(baseEnv(d, { ALLOWED_ORIGINS: 'https://noet.example,noet.example' }));
    assert.equal(r.status, 1, r.err);
    assert.match(r.err, /entry "noet\.example" is not an origin/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('with exactly the two required settings the service starts and listens (no other config, no defaults)', async () => {
  const d = tmp();
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const child = spawn(process.execPath, ['--no-warnings', SERVICE_FILE], {
    env: baseEnv(d, { PORT: String(port), ALLOWED_ORIGINS: 'https://noet.example,capacitor://localhost', SUPABASE_URL: 'http://127.0.0.1:9' }), stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });
  try {
    const deadline = Date.now() + 10000;
    while (!log.includes('listening on 127.0.0.1:' + port)) {
      if (child.exitCode !== null) assert.fail('service exited: ' + log);
      if (Date.now() > deadline) assert.fail('service did not listen: ' + log);
      await new Promise((r) => setTimeout(r, 50));
    }
    const h = await fetch('http://127.0.0.1:' + port + '/health', { headers: { Origin: 'capacitor://localhost' } });
    assert.equal(h.status, 200);
    assert.equal(h.headers.get('access-control-allow-origin'), 'capacitor://localhost', 'a listed origin is allowed');
    const other = await fetch('http://127.0.0.1:' + port + '/health', { headers: { Origin: 'https://unlisted.example' } });
    assert.equal(other.headers.get('access-control-allow-origin'), 'https://noet.example', 'an unlisted origin falls back to the first listed one');
  } finally {
    if (child.exitCode === null) { const gone = new Promise((r) => child.once('exit', r)); child.kill('SIGTERM'); await gone; }
    rmSync(d, { recursive: true, force: true });
  }
});

// the gate is fail-closed: once configured (a TOTP secret and pinned users) the work-copy origin list is required
const GATE_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const gateEnv = { NOET_GATE_TOTP_SECRET: GATE_SEED, NOET_GATE_USER_IDS: 'u1' };
async function startsListening(extra, dir) {
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const child = spawn(process.execPath, ['--no-warnings', SERVICE_FILE], { env: baseEnv(dir, Object.assign({ PORT: String(port) }, extra)), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });
  try {
    const deadline = Date.now() + 10000;
    while (!log.includes('listening on 127.0.0.1:' + port)) {
      if (child.exitCode !== null || Date.now() > deadline) return { listened: false, log };
      await new Promise((r) => setTimeout(r, 50));
    }
    return { listened: true, log };
  } finally {
    if (child.exitCode === null) { const gone = new Promise((r) => child.once('exit', r)); child.kill('SIGTERM'); await gone; }
  }
}

test('gate configured with no NOET_GATE_REFUSE_ORIGINS: refuses to start and names the setting', async () => {
  const d = tmp();
  try {
    const r = refuses(baseEnv(d, gateEnv));
    assert.notEqual(r.status, 0);
    assert.match(r.err, /refusing to start: NOET_GATE_REFUSE_ORIGINS is not set/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('gate configured with the work origins listed: starts and listens', async () => {
  const d = tmp();
  try {
    const r = await startsListening(Object.assign({ NOET_GATE_REFUSE_ORIGINS: 'https://noet.online,https://www.noet.online', SUPABASE_URL: 'http://127.0.0.1:9' }, gateEnv), d);
    assert.equal(r.listened, true, r.log);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('gate not configured (no secret): no refuse list is needed and the service starts', async () => {
  const d = tmp();
  try {
    const r = await startsListening({ SUPABASE_URL: 'http://127.0.0.1:9' }, d);
    assert.equal(r.listened, true, r.log);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
