/* Web release check: builds the Docker image from this checkout, runs it under its own compose
 * project on a free loopback port, and checks it from outside: the served files, the relay, and
 * the app in Chromium and WebKit. It removes its own containers and volume when it ends.
 *
 *   node tests/release-web/check.mjs
 *
 * Needs Docker, Node 24+ and Playwright with both browsers:
 *   PLAYWRIGHT_FROM=/path/to/package.json   where to resolve playwright from (default: tests/)
 *   NOET_RELEASE_ENGINES=chromium,webkit    default: both
 *   NOET_RELEASE_KEEP=1                     leave the container running afterwards
 */
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(process.env.PLAYWRIGHT_FROM || path.join(ROOT, 'tests/package.json'));
const pw = require('playwright');
const ENGINES = (process.env.NOET_RELEASE_ENGINES || 'chromium,webkit').split(',');

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const PORT = await freePort();
const BASE = 'http://localhost:' + PORT;   // localhost: a secure context, so the service worker and crypto work
const PROJECT = 'noet-release-' + process.pid;
const compose = (...args) => execFileSync('docker', ['compose', '-p', PROJECT, '-f', path.join(ROOT, 'docker/compose.yaml'), ...args],
  { env: { ...process.env, NOET_PORT: String(PORT), NOET_BIND: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

let passed = 0; const failed = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ok    ' + name); }
  catch (e) { failed.push(name); console.log('  FAIL  ' + name + '\n        ' + String(e && e.message || e).split('\n').slice(0, 6).join('\n        ')); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + '/v1/info')).ok) return; } catch (e) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('the container did not answer on ' + BASE);
}

/* ---- relay (protocol v1, request signatures per the devsync spec 7.1) ---- */
const b64u = (b) => Buffer.from(b).toString('base64url');
const lib = { id: b64u(randomBytes(16)), key: randomBytes(32), dev: b64u(randomBytes(6)), file: b64u(randomBytes(16)) };
function relay(method, target, body = Buffer.alloc(0), headers = {}) {
  const time = String(Date.now());
  const sig = createHmac('sha256', lib.key).update([method, target, time, b64u(createHash('sha256').update(body).digest())].join('|')).digest('base64url');
  return fetch(BASE + target, { method, body: body.length ? body : undefined, headers: { 'X-Devsync-Time': time, 'X-Devsync-Sig': sig, ...headers } });
}
const envelope = { v: 1, device: lib.dev, dseq: 1, iv: b64u(randomBytes(12)), ct: b64u(randomBytes(64)) };
const blob = Buffer.concat([Buffer.from([1]), randomBytes(2 * 1024 * 1024)]);   // 0x01 = blob version
async function relayHolds() {
  const page = await (await relay('GET', '/v1/m/' + lib.id + '/e?limit=10')).json();
  assert(JSON.stringify(page).includes(envelope.ct), 'the appended change is not in the page: ' + JSON.stringify(page).slice(0, 200));
  const f = await relay('GET', '/v1/m/' + lib.id + '/f/' + lib.file + '?device=' + lib.dev);
  assert(f.status === 200, 'file GET ' + f.status);
  assert(Buffer.from(await f.arrayBuffer()).equals(blob), 'the file came back different');
}

async function serverChecks() {
  console.log('server');
  await check('the vendored relay matches its pinned checksum', () => {
    const dir = path.join(ROOT, 'docker/vendor/devsync');
    const want = readFileSync(path.join(dir, 'relay.php.sha256'), 'utf8').split(/\s+/)[0];
    assert(createHash('sha256').update(readFileSync(path.join(dir, 'relay.php'))).digest('hex') === want, 'relay.php was edited');
  });
  await check('the vendored relay is the commit the app\'s sync engine was built from', () => {
    const relayAt = readFileSync(path.join(ROOT, 'docker/vendor/devsync/COMMIT'), 'utf8').trim();
    const engineAt = readFileSync(path.join(ROOT, 'vendor/devsync/VERSION'), 'utf8').trim();
    assert(/^[0-9a-f]{40}$/.test(relayAt) && relayAt === engineAt, 'relay ' + relayAt + ', engine ' + engineAt);
  });
  await check('every file in bundle-files.txt is served', async () => {
    const files = readFileSync(path.join(ROOT, 'source-app/bundle-files.txt'), 'utf8').split('\n')
      .filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ')[0]);
    assert(files.length > 30, 'only ' + files.length + ' files listed');
    const bad = [];
    for (const f of files) if ((await fetch(BASE + '/' + f)).status !== 200) bad.push(f);
    assert(!bad.length, 'not served: ' + bad.join(', '));
  });
  await check('the page is version-stamped and the sync config is the container one', async () => {
    const html = await (await fetch(BASE + '/Notes.dc.html')).text();
    assert(/noet-extras\.js\?v=docker-\d{14}/.test(html), 'scripts are not stamped');
    const cfg = await (await fetch(BASE + '/sync-config.js')).text();
    assert(cfg.includes('relayUrl: location.origin'), 'unexpected sync-config.js');
    assert(!/supabase|serviceUrl:|testToken/.test(cfg), 'sync-config.js carries another deployment');
  });
  await check('relay code, config and data are not downloadable', async () => {
    for (const p of ['/relay.php', '/relay.config.php', '/opt/noet-relay/relay.php', '/data/', '/__devsync-data/', '/../data/sweep-at']) {
      assert((await fetch(BASE + p)).status === 404, p + ' is served');
    }
  });
  await check('relay keeps data and lets any web origin call it', async () => {
    const r = await fetch(BASE + '/v1/info', { headers: { Origin: 'tauri://localhost' } });
    const info = await r.json();
    assert(info.delivery === 'retain' && info.requireGate === false && info.fileRetentionDays === 0, JSON.stringify(info));
    assert(r.headers.get('access-control-allow-origin') === '*', 'no CORS header');
    const pre = await fetch(BASE + '/v1/m/' + lib.id, { method: 'OPTIONS', headers: { Origin: 'https://example.org', 'Access-Control-Request-Method': 'POST' } });
    assert(pre.status === 204 && /x-devsync-sig/.test(pre.headers.get('access-control-allow-headers') || ''), 'preflight ' + pre.status);
  });
  await check('relay: create a library, store a change and a 2 MB file', async () => {
    let r = await relay('POST', '/v1/m/' + lib.id, Buffer.from(JSON.stringify({ authKey: b64u(lib.key) })));
    assert(r.status === 201, 'create ' + r.status + ' ' + await r.text());
    r = await relay('PUT', '/v1/m/' + lib.id + '/e/' + lib.dev + '/1', Buffer.from(JSON.stringify(envelope)));
    assert(r.status === 201, 'append ' + r.status + ' ' + await r.text());
    r = await relay('PUT', '/v1/m/' + lib.id + '/f/' + lib.file + '?device=' + lib.dev, blob, { 'Content-Type': 'application/octet-stream' });
    assert(r.status === 201 || r.status === 200, 'file PUT ' + r.status + ' ' + await r.text());
    await relayHolds();
  });
  await check('relay refuses an unsigned read', async () => {
    assert((await fetch(BASE + '/v1/m/' + lib.id + '/e')).status === 401, 'unsigned GET was answered');
  });
  await check('relay data survives a new container', async () => {
    compose('up', '-d', '--force-recreate');
    await ready();
    await relayHolds();
  });
}

/* ---- the app ---- */
const TITLE = 'Release check note';
async function open(browser, opts = {}, profile) {
  const settings = { viewport: { width: 1280, height: 850 }, acceptDownloads: true, ...opts };
  /* a profile on disk: WebKit's throwaway contexts cannot store attachment bytes */
  const context = profile ? await browser.launchPersistentContext(profile, settings) : await browser.newContext(settings);
  await context.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  const page = await context.newPage();
  const errors = [], foreign = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  context.on('request', (r) => { const u = r.url(); if (/^https?:/.test(u) && !u.startsWith(BASE)) foreign.push(u); });
  await page.goto(BASE + '/');
  await page.locator('#ed').first().waitFor({ state: 'attached' });
  await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted);
  return { context, page, errors, foreign };
}
const state = (page) => page.evaluate(() => window.__noetApp.state.notes.map((n) => ({ t: n.title, h: n.html })));
async function newNote(page, title, body) {
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__noetApp.newNote());
  await page.locator('#title').click();
  await page.keyboard.type(title);
  await page.locator('#ed').click();
  await page.keyboard.type(body);
  await saved(page);
}
/* "Saved" means the store has it (the app's own rule) */
const saved = (page) => page.waitForFunction(() => window.__noetApp.state.saveState === 'saved' && !window.__noetPlatform.store.dirty());
const has = async (page, title, text) => {
  const n = (await state(page)).find((x) => x.t === title);
  assert(n, 'note "' + title + '" is missing');
  assert(n.h.includes(text), 'note "' + title + '" lacks "' + text + '": ' + n.h.slice(0, 160));
};

/* two fresh browser profiles, the sync dialog, the relay in the same container */
const attach = (page, title, file, text) => page.evaluate(async ([title, file, text]) => {
  window.__noetApp.openNote(window.__noetApp.state.notes.find((n) => n.title === title).id);
  await window.__noetExtras.attachFiles([new File([text], file, { type: 'text/plain' })]);
}, [title, file, text]);
const attached = (page, title) => page.evaluate(async (title) => {
  const n = window.__noetApp.state.notes.find((x) => x.title === title), out = [];
  for (const a of (n && n.attachments) || []) { const f = await window.__noetExtras.Attach.readLocal(a); out.push(a.name + ':' + (f ? await f.text() : '')); }
  return out;
}, title);
async function arrives(page, title, body, want) {
  for (let i = 0; ; i++) {
    await page.evaluate(() => window.__noetDevsync.syncNow());
    const got = await attached(page, title);
    if (got.includes(want)) return has(page, title, body);
    assert(i < 60, 'after 60 tries "' + title + '" has ' + JSON.stringify(got));
    await sleep(500);
  }
}
async function pairing(type) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-release-'));
  const a = await open(type, {}, path.join(dir, 'a')), b = await open(type, {}, path.join(dir, 'b'));
  try {
    await newNote(a.page, 'From A', 'written on the first device');
    await attach(a.page, 'From A', 'a.txt', 'bytes from A');
    await a.page.evaluate(() => window.__noetDevsync.open('intro'));
    await a.page.click('[data-dv=on]');
    const code = await a.page.textContent('[data-dv=thecode]');
    await b.page.evaluate(() => window.__noetDevsync.open('intro'));
    await b.page.click('[data-dv=join]');
    await b.page.fill('[data-dv=paircode]', code);
    await b.page.click('[data-dv=connect]');
    await b.page.click('[data-dv=agree]');
    await arrives(b.page, 'From A', 'written on the first device', 'a.txt:bytes from A');
    await b.page.click('[data-dv=close]');
    await newNote(b.page, 'From B', 'written on the second device');
    await attach(b.page, 'From B', 'b.txt', 'bytes from B');
    await arrives(a.page, 'From B', 'written on the second device', 'b.txt:bytes from B');
    /* this relay keeps no device list: each side must still know it has been joined */
    for (const d of [a, b]) {
      const s = await d.page.evaluate(() => window.__noetDevsync.status());
      assert(s.line === 'Sent to your server.' && s.others.length === 1, 'status after pairing: ' + s.line + ' ' + JSON.stringify(s.others));
    }
    assert(!a.foreign.length && !b.foreign.length, 'left the server: ' + a.foreign.concat(b.foreign).join(', '));
    assert(!a.errors.length && !b.errors.length, a.errors.concat(b.errors).join('\n'));
  } finally { await a.context.close(); await b.context.close(); rmSync(dir, { recursive: true, force: true }); }
}

async function appChecks(engine) {
  console.log(engine);
  const browser = await pw[engine].launch();
  try {
    let s;
    await check(engine + ': a clean browser opens the app with the sample notes and no errors', async () => {
      s = await open(browser);
      assert((await state(s.page)).some((n) => n.t === 'Welcome'), 'no Welcome note');
    });
    if (!s) return;
    const { page, context } = s;
    await check(engine + ': two browsers pair through the container, and notes and attachments arrive both ways', () => pairing(pw[engine]));
    await check(engine + ': typed text survives a reload', async () => {
      await newNote(page, TITLE, 'written online');
      await page.reload();
      await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted);
      await has(page, TITLE, 'written online');
    });
    await check(engine + ': Export all saves a zip', async () => {
      // Chrome and Edge ask where to save (a system dialog a script cannot answer): stand in for the
      // chosen file and read what the app writes to it. Other browsers download the zip.
      if (await page.evaluate(() => !!window.showSaveFilePicker)) {
        await page.evaluate(() => {
          window.__saved = { parts: [], closed: false };
          window.showSaveFilePicker = async ({ suggestedName }) => ({ name: suggestedName, createWritable: async () => ({
            write: async (p) => { window.__saved.parts.push(p); }, close: async () => { window.__saved.closed = true; }, abort: async () => {} }) });
          window.__noetApp.exportAll();
        });
        await page.waitForFunction(() => window.__saved.closed);
        assert(await page.evaluate(async () => (await new Blob(window.__saved.parts).slice(0, 2).text()) === 'PK'), 'not a zip');
        return;
      }
      const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => { window.__noetApp.exportAll(); })]);
      const buf = readFileSync(await dl.path());
      assert(dl.suggestedFilename().endsWith('.zip') && buf.subarray(0, 2).toString() === 'PK', 'not a zip: ' + dl.suggestedFilename());
    });
    await check(engine + ': with the server stopped, the app reloads, edits and keeps the edit', async () => {
      await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);
      await page.waitForFunction(async () => !!(await caches.match(document.querySelector('script[src*="noet-extras"]').getAttribute('src'))));
      compose('stop');
      try {
        let answered = true;
        try { await fetch(BASE + '/v1/info'); } catch (e) { answered = false; }
        assert(!answered, 'the server still answers');
        await page.reload();
        await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted);
        await has(page, TITLE, 'written online');
        await newNote(page, 'Offline note', 'written offline');
        await page.reload();
        await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted);
        await has(page, 'Offline note', 'written offline');
      } finally { compose('start'); await ready(); }
    });
    await check(engine + ': no page errors and no request leaves the server', async () => {
      const real = s.errors.filter((e) => !/Failed to load resource|ServiceWorker|Load failed|access control checks|sw\.js|due to access|Could not connect|ERR_CONNECTION/i.test(e));
      assert(!real.length, real.slice(0, 3).join(' | '));
      assert(!s.foreign.length, 'requests elsewhere: ' + s.foreign.slice(0, 3).join(', '));
    });
    await context.close();
    await check(engine + ': phone-sized screen gets the phone layout without sideways scrolling', async () => {
      const p = await open(browser, { viewport: { width: 390, height: 844 } });
      assert(await p.page.evaluate(() => window.__noetApp.state.compact), 'desktop layout at 390px');
      assert(await p.page.evaluate(() => document.documentElement.scrollWidth <= 390), 'page is wider than the screen');
      assert(!p.errors.length, p.errors.slice(0, 3).join(' | '));
      await p.context.close();
    });
    await cloudCopy(engine, browser);
  } finally { await browser.close(); }
}

/* The signed-in web copy: the same app files against the notes sync service (a throwaway local
 * instance with a test token), editing offline, then syncing. */
async function cloudCopy(engine, browser) {
  await check(engine + ': signed-in copy edits offline, then syncs to the notes service', async () => {
    process.env.NOET_TEST_PORT ||= String(await freePort());
    process.env.NOET_PROXY_PORT ||= String(await freePort());
    const { startService, TOK_A } = await import('../service/helpers.mjs');
    const svc = await startService({ env: { ALLOWED_ORIGINS: BASE } });
    let context;
    try {
      context = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: 'block' });
      await context.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
      const cfg = 'window.__NOET_SYNC_CONFIG = ' + JSON.stringify({ supabaseUrl: 'http://127.0.0.1:9', supabaseAnonKey: 'test', serviceUrl: svc.url, testToken: TOK_A }) + ';';
      await context.route(/\/sync-config\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: cfg }));
      await context.addInitScript(() => localStorage.setItem('noet.cloud.on', '1'));   // sync switched on
      const page = await context.newPage();
      const log = []; page.on('console', (m) => log.push(m.text())); page.on('requestfailed', (r) => log.push(r.url() + ' ' + r.failure().errorText));
      await page.goto(BASE + '/Notes.dc.html');
      await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted);
      const onServer = async (text) => {
        for (let i = 0; i < 80; i++) {
          const r = await fetch(svc.url + '/sync?since=0', { headers: { Authorization: 'Bearer ' + TOK_A } });
          if (r.ok && (await r.text()).includes(text)) return true;
          await sleep(500);
        }
        return false;
      };
      await newNote(page, 'Synced note', 'sent while online');
      assert(await onServer('sent while online'), 'the note never reached the service: ' + await page.evaluate(() => JSON.stringify(window.__noetExtras.status().cloud)) + ' ' + log.slice(-4).join(' | '));
      await context.setOffline(true);
      await page.locator('#ed').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.type(' then offline');
      await saved(page);
      await has(page, 'Synced note', 'offline');
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      assert(await onServer('offline'), 'the offline edit never synced');
    } finally { if (context) await context.close(); await svc.stop(); }
  });
}

try {
  console.log('building and starting the image (' + PROJECT + ' on ' + BASE + ')');
  compose('up', '-d', '--build');
  await ready();
  await serverChecks();
  for (const engine of ENGINES) await appChecks(engine);
} catch (e) {
  failed.push('setup'); console.log('  FAIL  setup: ' + (e.stderr ? e.stderr.toString().slice(-2000) : e.stack || e));
} finally {
  if (process.env.NOET_RELEASE_KEEP) console.log('left running: ' + PROJECT);
  else try { compose('down', '-v'); } catch (e) { console.log('cleanup failed: ' + e.message); }
}
const expected = 9 + 8 * ENGINES.length;
console.log('\n' + passed + ' passed, ' + failed.length + ' failed (expected ' + expected + ' checks)');
process.exit(failed.length || passed !== expected ? 1 : 0);
