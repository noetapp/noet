/* Device sync through devsync, end to end: browser profiles against the pinned relay.php
 * (delete-once-delivered, emailed code on) on this machine, driving the app's own screens.
 *
 *   node tests/web/devsync.mjs                 exit 0 = PASS, 1 = a check FAILED, 2 = harness
 *   ENGINES=chromium,webkit,chromium (default)  engine of device A, B, C
 *   DEVSYNC_REPO=… (another relay than the vendored one)  PLAYWRIGHT_FROM=…  APP_DIR=…
 *
 * Only the emailed code is stood in (the test server mints the same token pin-lib.php would), and
 * device C's camera is a canvas showing device A's QR square. */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = path.resolve(process.env.APP_DIR || path.join(ROOT, 'source-app'));
const RELAY_PHP = process.env.DEVSYNC_REPO ? path.join(process.env.DEVSYNC_REPO, 'php/relay.php') : path.join(ROOT, 'docker/vendor/devsync/relay.php');
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
let pw;
try { pw = require('playwright'); fs.accessSync(RELAY_PHP); }
catch (e) { console.error('harness: ' + e.message); process.exit(2); }

const EXPECTED_CHECKS = 23;   // hard-coded on purpose
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-devsync-'));
const SECRET = crypto.randomBytes(16).toString('hex');   // this run's own
const expect = (cond, what) => { if (!cond) throw new Error(what); };
const same = (a, b, what) => expect(JSON.stringify(a) === JSON.stringify(b), what + '\n    got  ' + JSON.stringify(a) + '\n    want ' + JSON.stringify(b));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- servers ---------- */
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const relays = [];
process.on('exit', () => { for (const p of relays) try { process.kill(-p.pid, 'SIGTERM'); } catch (e) {} });   // our own groups only
/* one relay with its own data; configure() rewrites its settings, which PHP reads on every request */
async function startRelay(name) {
  const port = await freePort(), data = path.join(TMP, name + '-data'), file = path.join(TMP, name + '.config.php');
  const configure = (extra = '') => fs.writeFileSync(file, `<?php return ['dataDir'=>'${data}','delivery'=>'until-synced','requireGate'=>true,'gateSecret'=>'${SECRET}','corsOrigins'=>['*'],${extra}];\n`);
  configure();
  relays.push(spawn('php', ['-d', 'post_max_size=32M', '-d', 'opcache.enable=0', '-S', '127.0.0.1:' + port, RELAY_PHP],
    { env: { ...process.env, DEVSYNC_CONFIG: file, PHP_CLI_SERVER_WORKERS: '4' }, stdio: 'ignore', detached: true }));
  const url = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 50; i++) { try { await fetch(url + '/v1/info'); break; } catch (e) { await sleep(100); } }
  return { url, data, configure };
}
const main = await startRelay('relay');
const RELAY = main.url, DATA = main.data;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const mails = [];
const serve = (devsync) => (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/pin-login.php') {
    let body = '';
    req.on('data', (c) => { body += c; });
    return req.on('end', () => {
      const f = new URLSearchParams(body), email = f.get('email');
      res.writeHead(200, { 'content-type': TYPES['.json'] });
      if (f.get('action') === 'request') { mails.push(email); return res.end('{"ok":true}'); }
      if (f.get('pin') !== '123456') return res.end('{"ok":false,"error":"wrong code"}');
      const token = Buffer.from(email).toString('base64url') + '.' + crypto.createHmac('sha256', SECRET).update('pin-token|1|' + email).digest('hex');
      res.end(JSON.stringify({ ok: true, token }));
    });
  }
  if (p === '/') p = '/Notes.dc.html';
  if (p === '/changelog.json') { res.writeHead(200, { 'content-type': TYPES['.json'] }); return res.end('{}'); }
  if (p === '/sync-config.js') {
    res.writeHead(200, { 'content-type': TYPES['.js'] });
    return res.end(fs.readFileSync(path.join(APP, 'sync-config.js'), 'utf8') +
      `\n;window.__NOET_SYNC_CONFIG = Object.assign({}, window.__NOET_SYNC_CONFIG, { devsync: Object.assign({ gateUrl: location.origin + '/pin-login.php' }, ${JSON.stringify(devsync)}) });`);
  }
  const f = path.join(APP, path.normalize(p));
  if (!f.startsWith(APP) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(f));
};
const servers = [], browsers = [], errors = [];
async function device(label, engine, devsync = { relayUrl: RELAY }) {
  const s = http.createServer(serve(devsync));
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  /* a persistent profile: Playwright's throwaway WebKit context cannot put a Blob in IndexedDB */
  const ctx = await pw[engine].launchPersistentContext(path.join(TMP, 'profile-' + label), { viewport: { width: 1200, height: 800 }, serviceWorkers: 'block' });
  browsers.push(ctx);
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', (e) => errors.push(label + ': ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /noet-devsync/.test(m.text())) errors.push(label + ': ' + m.text()); });
  await page.goto('http://127.0.0.1:' + s.address().port + '/');
  await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });
  return { label, ctx, page };
}

/* ---------- what a device holds ---------- */
const library = (d) => d.page.evaluate(async () => {
  const app = window.__noetApp, X = window.__noetExtras;
  const out = [];
  for (const n of app.state.notes) {
    if (n.id === 'clipboard') continue;
    const atts = [];
    for (const a of n.attachments || []) {
      const f = await X.Attach.readLocal(a);
      atts.push([a.name, f ? await f.text() : null]);
    }
    out.push([n.title, n.html, atts]);
  }
  return out.sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1));
});
const addNote = (d, id, title, html) => d.page.evaluate(([id, title, html]) => new Promise((done) => {
  const app = window.__noetApp;
  app.setState({ notes: app.state.notes.concat([{ id, title, html, folder: null, updated: Date.now(), attachments: [] }]), activeId: id, tabs: [id] },
    () => { app.loadEditor(true); app.persist(); done(); });
}), [id, title, html]);
const editNote = (d, id, patch) => d.page.evaluate(([id, patch]) => new Promise((done) => {
  const app = window.__noetApp;
  app.setState({ notes: app.state.notes.map((n) => (n.id === id ? Object.assign({}, n, patch, { updated: Date.now() }) : n)) },
    () => { app._loaded = null; app.loadEditor(true); app.persist(); done(); });
}), [id, patch]);
const settle = () => sleep(1500);   // the store's save and the sync debounce
async function until(devices, what, ok, ms = 90000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    for (const d of devices) await d.page.evaluate(() => window.__noetDevsync.syncNow()).catch(() => {});
    try { if (await ok()) return; } catch (e) { last = e; }
    if (Date.now() > end) {
      for (const d of devices) console.log(d.label, JSON.stringify(await d.page.evaluate(() => window.__noetDevsync.status())), JSON.stringify((await library(d)).map((n) => [n[0], n[1].slice(0, 40), n[2]])));
      throw new Error('never happened: ' + what + (last ? ' (' + last.message + ')' : ''));
    }
    await sleep(500);
  }
}
const converged = async (devices) => {
  const libs = [];
  for (const d of devices) libs.push(JSON.stringify(await library(d)));
  return libs.every((l) => l === libs[0]);
};
const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);
/* what the relay still holds for delivery: envelopes and file blobs */
const held = () => walk(path.join(DATA, 'mb')).filter((f) => /\/(e|f)\/[^/]+$/.test(f) && !/\.(lock|tmp)$/.test(f));

let passed = 0, failed = false;
async function check(name, fn) {
  if (failed) return;
  try { await fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed = true; console.log('FAIL ' + name + '\n  ' + e.message); }
}

try {
  const engines = (process.env.ENGINES || 'chromium,webkit,chromium').split(',');
  const A = await device('A', engines[0]), B = await device('B', engines[1]);
  let code = '';

  await check('A turns sync on with one emailed code and gets a QR square that reads back as its code', async () => {
    await A.page.evaluate(() => window.__noetDevsync.open());
    const [fg, bg] = await A.page.locator('[data-dv=on]').evaluate((b) => [getComputedStyle(b).color, getComputedStyle(b).backgroundColor]);
    expect(fg !== bg, 'the main button has a readable label: ' + fg + ' on ' + bg);
    await A.page.click('[data-dv=on]');
    await A.page.fill('[data-dv=email]', 'someone@example.com');
    await A.page.click('[data-dv=send]');
    await A.page.fill('[data-dv=pin]', '123456');
    await A.page.click('[data-dv=verify]');
    await A.page.waitForSelector('[data-dv=thecode]');
    code = await A.page.textContent('[data-dv=thecode]');
    same(mails, ['someone@example.com'], 'one code mailed');
    const read = await A.page.evaluate(async () => {
      await new Promise((r, j) => { const s = document.createElement('script'); s.src = './noet-qr-read.js'; s.onload = r; s.onerror = j; document.head.append(s); });
      const img = document.querySelector('#__dv img.qr');
      await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0);
      return window.jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data;
    });
    same(read, code, 'QR content');
    expect(!/^https?:/i.test(code) && /^[0-9A-Z-]+$/.test(code), 'the code is not a link');
  });

  await check('B pairs by typing the code, with no email, and has the library once (no duplicate samples)', async () => {
    await addNote(A, 'n1001', 'Alpha', '<div>alpha SECRETMARKER</div>');
    await addNote(A, 'n1002', 'Beta', '<div>beta first</div>');
    await A.page.evaluate(() => window.__noetExtras.attachFiles([new File(['attached ATTMARKER bytes'], 'a.txt', { type: 'text/plain' })]));
    await settle();
    await B.page.evaluate(() => window.__noetDevsync.open());
    await B.page.click('[data-dv=join]');
    await B.page.fill('[data-dv=paircode]', ' ' + code.toLowerCase() + ' ');
    await B.page.click('[data-dv=connect]');
    await B.page.click('[data-dv=agree]');
    await until([A, B], 'B holds what A holds', async () => (await converged([A, B])) && (await library(B)).some((n) => n[0] === 'Alpha'));
    const lib = await library(B);
    same(lib.filter((n) => n[0] === 'Welcome').length, 1, 'samples');
    same(mails.length, 1, 'no second email');
  });

  await check('Settings says notes travel once device sync is on', async () => {
    const got = await A.page.evaluate(async () => {
      window.__noetDevsync.close();
      window.__noetApp.openSettings();
      for (let i = 0; i < 40 && !document.querySelector('.dk-node-away .dk-nodesub'); i++) await new Promise((r) => setTimeout(r, 100));
      const q = (s) => document.querySelector(s)?.textContent || '';
      const out = [q('.dk-livesub'), q('.dk-node-away .dk-nodesub')];
      window.__noetApp.setState({ settingsOpen: false });
      return out;
    });
    same(got, ['Your notes also sync to your paired devices, encrypted.', 'Device sync is on: your notes travel between your paired devices, encrypted'], 'machines card');
  });

  await check('the attachment arrives with its bytes', async () => {
    await until([A, B], 'attachment on B', async () => (await library(B)).find((n) => n[0] === 'Beta')?.[2]?.[0]?.[1] === 'attached ATTMARKER bytes');
  });

  await check('the relay is left with nothing to hold, and never held anything readable', async () => {
    await until([A, B], 'relay empty', async () => held().length === 0);
    for (const f of walk(DATA)) expect(!/SECRETMARKER|ATTMARKER|Alpha|someone@example/.test(fs.readFileSync(f, 'latin1')), 'readable content in ' + f);
  });

  await check('offline edits on both sides converge; the same text edited twice keeps both versions', async () => {
    await A.ctx.setOffline(true); await B.ctx.setOffline(true);
    await editNote(A, 'n1001', { html: '<div>alpha from A</div>' });
    await editNote(B, 'n1001', { html: '<div>alpha from B</div>' });
    await addNote(B, 'n2001', 'Made on B', '<div>offline on B</div>');
    await settle();
    await A.ctx.setOffline(false); await B.ctx.setOffline(false);
    await until([A, B], 'both converged', async () => {
      const lib = await library(A), text = lib.map((n) => n[1]).join('|');
      return text.includes('alpha from A') && text.includes('alpha from B') && lib.some((n) => n[0] === 'Made on B') && converged([A, B]);
    });
    same((await library(A)).filter((n) => n[0].startsWith('Alpha')).length, 2, 'the note and one conflict copy');
  });

  await check('a delete made after an offline edit wins, and the edit is in the Trash on both', async () => {
    await A.ctx.setOffline(true);
    await editNote(A, 'n1002', { html: '<div>beta EDITED OFFLINE</div>' });
    await settle();
    await B.page.evaluate(() => window.__noetApp.deleteNote('n1002'));
    await settle();
    await A.ctx.setOffline(false);
    await until([A, B], 'gone from both lists', async () => !(await library(A)).some((n) => n[0] === 'Beta') && converged([A, B]));
    await until([A, B], 'edit in both Trashes', async () => {
      for (const d of [A, B]) if (!(await d.page.evaluate(() => window.__noetDevsync.trash())).some((n) => n.html.includes('EDITED OFFLINE'))) return false;
      return true;
    });
  });

  await check('Restore from the Trash screen brings the note and its attachment back everywhere', async () => {
    await B.page.evaluate(() => window.__noetDevsync.open('trash'));
    await B.page.click('[data-dv=restore]');
    await until([A, B], 'restored', async () => {
      const n = (await library(A)).find((x) => x[0] === 'Beta');
      return !!n && n[1].includes('EDITED OFFLINE') && n[2][0]?.[1] === 'attached ATTMARKER bytes' && converged([A, B]);
    });
  });

  let C;
  await check('C pairs by scanning the QR square and receives everything', async () => {
    C = await device('C', engines[2]);
    await A.page.evaluate(() => window.__noetDevsync.open('show'));
    await A.page.waitForSelector('#__dv img.qr');
    const src = await A.page.getAttribute('#__dv img.qr', 'src');
    await C.page.evaluate(async (src) => {
      const img = new Image(); img.src = src; await img.decode();
      const c = document.createElement('canvas'); c.width = 600; c.height = 600;
      const g = c.getContext('2d');
      const draw = () => { g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 600); g.imageSmoothingEnabled = false; g.drawImage(img, 60, 60, 480, 480); };
      draw(); setInterval(draw, 100);
      navigator.mediaDevices.getUserMedia = async () => c.captureStream(10);
      window.__noetDevsync.open('join');
    }, src);
    await C.page.click('[data-dv=scan]');
    await C.page.click('[data-dv=agree]');
    await until([A, B, C], 'C holds what A holds, with the attachment', async () => (await converged([A, B, C])) && (await library(C)).find((n) => n[0] === 'Beta')?.[2]?.[0]?.[1] === 'attached ATTMARKER bytes');
  });

  await check('three devices: an edit made on C while the others are offline reaches both, then the relay empties', async () => {
    await A.ctx.setOffline(true); await B.ctx.setOffline(true);
    await editNote(C, 'n2001', { title: 'Renamed on C' });
    await settle();
    await C.page.evaluate(() => window.__noetDevsync.syncNow());
    expect(held().length > 0, 'the relay holds it for the absent devices');
    await A.ctx.setOffline(false); await B.ctx.setOffline(false);
    await until([A, B, C], 'renamed everywhere', async () => (await library(A)).some((n) => n[0] === 'Renamed on C') && converged([A, B, C]));
    await until([A, B, C], 'relay empty', async () => held().length === 0);
    await until([A, B, C], 'status', async () => (await A.page.evaluate(() => window.__noetDevsync.status())).line === 'On all devices.');
  });

  await check('a store that lost its notes does not delete them on the other devices', async () => {
    await C.page.evaluate(() => new Promise((done) => {
      const app = window.__noetApp;
      app.setState({ notes: [], activeId: null, tabs: [] }, () => { app.persist(); done(); });
    }));
    await settle();
    const before = (await library(A)).length;
    await C.page.evaluate(() => window.__noetDevsync.syncNow());
    await A.page.evaluate(() => window.__noetDevsync.syncNow());
    same((await library(A)).length, before, 'A keeps its notes');
    expect((await C.page.evaluate(() => window.__noetDevsync.status())).massDelete > 0, 'C says it paused');
  });
  await check('an inline image shows on the others and causes no conflict copies', async () => {
    await C.page.evaluate(async () => { await window.__noetDevsync.turnOff(); });
    const titles = async (d) => (await library(d)).map((n) => n[0]);
    const before = (await titles(A)).length;
    await A.page.evaluate(() => window.__noetApp.openNote('n1001'));
    await A.page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = c.height = 8;
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      window.__noetExtras.attachFiles([new File([blob], 'dot.png', { type: 'image/png' })]);
    });
    await settle();
    await A.page.evaluate(() => { const n = window.__noetApp.state.notes.find((x) => x.id === 'n1001'); window.__noetExtras.placeAtt(n.attachments.find((a) => a.name === 'dot.png').id, true); });
    await until([A, B], 'image on B', async () => (await library(B)).some((n) => n[1].includes('data-noet-att') && n[2].some((a) => a[0] === 'dot.png' && a[1])) && converged([A, B]));
    await B.page.evaluate(() => window.__noetApp.openNote('n1001'));
    await B.page.waitForSelector('#ed img[data-noet-att][src^="blob:"]');
    for (let i = 0; i < 3; i++) { await settle(); for (const d of [A, B]) await d.page.evaluate(() => window.__noetDevsync.syncNow()); }
    same((await titles(A)).length, before, 'no new notes on A');
    expect(!(await library(B)).some((n) => n[1].includes('blob:')), 'no blob: address stored');
  });

  await check('after a reload a device carries on, with no duplicates', async () => {
    const before = (await library(B)).length;
    await B.page.reload();
    await B.page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });
    await addNote(B, 'n3001', 'After reload', '<div>still here</div>');
    await until([A, B], 'reaches A', async () => (await library(A)).some((n) => n[0] === 'After reload') && converged([A, B]));
    same((await library(B)).length, before + 1, 'note count');
  });

  await check('Change key: the other device is told, gets nothing new, and rejoins with the new code without loss', async () => {
    await A.page.evaluate(() => window.__noetDevsync.changeKey());
    const next = await A.page.evaluate(() => window.__noetDevsync.code());
    expect(next !== code, 'a new code');
    await addNote(A, 'n4001', 'After the key change', '<div>new key only</div>');
    await until([A, B], 'B is told', async () => (await B.page.evaluate(() => window.__noetDevsync.status())).gone);
    expect(!(await library(B)).some((n) => n[0] === 'After the key change'), 'B got nothing under the old key');
    await addNote(B, 'n4002', 'Written while cut off', '<div>kept</div>');
    await settle();
    const count = (await library(A)).length;
    await B.page.evaluate(([c, host]) => window.__noetDevsync.join(c, '', { confirmHost: host }), [next, new URL(RELAY).host]);
    await until([A, B], 'both hold both', async () => (await library(B)).some((n) => n[0] === 'After the key change') && (await library(A)).some((n) => n[0] === 'Written while cut off') && converged([A, B]));
    same((await library(A)).length, count + 1, 'no duplicates');
  });
  await check('Remove says it only frees the slot; "Remove and change the key" shuts the device out and shows the new code', async () => {
    await A.page.evaluate(() => window.__noetDevsync.open('status'));
    const key = () => A.page.evaluate(() => JSON.parse(localStorage.getItem('noet.devsync.cfg')).key);
    const before = await key();
    const bName = await B.page.evaluate(async () => (await window.__noetDevsync.status()).name);
    const row = () => A.page.locator('#__dv .row', { hasText: bName }).locator('[data-dv=remove]').first();
    await row().click();
    const warn = await A.page.textContent('[data-dv=rmwarn]');
    expect(warn.includes('only frees its slot') && warn.includes('can join again'), 'the warning is plain: ' + warn);
    await A.page.click('[data-dv=remove-cancel]');
    await A.page.waitForSelector('[data-dv=rmwarn]', { state: 'detached' });
    same(await key(), before, 'cancel changes nothing');
    await row().click();
    await A.page.click('[data-dv=remove-rotate]');
    await A.page.waitForSelector('[data-dv=thecode]');
    expect((await key()) !== before, 'the key changed');
    same(await A.page.textContent('[data-dv=thecode]'), await A.page.evaluate(() => window.__noetDevsync.code()), 'the new code is shown');
    await addNote(A, 'n4101', 'Removed device must not get this', '<div>private</div>');
    await until([A, B], 'B is shut out', async () => (await B.page.evaluate(() => window.__noetDevsync.status())).gone);
    expect(!(await library(B)).some((n) => n[0] === 'Removed device must not get this'), 'nothing new reaches B');
    await A.page.click('[data-dv=done]');
  });

  /* ---------- our hosted server: plans, limits and refusals ---------- */
  const hosted = await startRelay('hosted');
  const OURS = { relayUrl: hosted.url, hosted: true }, OWNER = 'owner@acme-co.com';
  let H, I;
  const st = (d) => d.page.evaluate(() => window.__noetDevsync.status());
  const card = async (d) => { await d.page.evaluate(() => window.__noetDevsync.open('status')); await d.page.waitForSelector('#__dv [data-dv=limits]', { timeout: 15000 }); return d.page.textContent('#__dv .card'); };
  const signUp = async (d, email) => {
    await d.page.evaluate(() => window.__noetDevsync.open());
    await d.page.click('[data-dv=on]');
    await d.page.fill('[data-dv=email]', email);
    await d.page.click('[data-dv=send]');
    await d.page.fill('[data-dv=pin]', '123456');
    await d.page.click('[data-dv=verify]');
    await d.page.waitForSelector('[data-dv=thecode]');
  };
  const has = (text, ...wants) => { for (const w of wants) expect(text.includes(w), 'missing “' + w + '” in: ' + text); };

  await check('on our server the sync window states the plan, its limits and Plus coming soon; on your own server none of it', async () => {
    await A.page.evaluate(() => window.__noetDevsync.open('status'));
    await A.page.waitForSelector('#__dv [data-dv=line]');
    await settle();
    expect(!/Your plan|Plus|share about/.test(await A.page.textContent('#__dv .card')), 'limits shown for another server');
    H = await device('H', 'chromium', OURS); I = await device('I', 'chromium', OURS);
    await signUp(H, OWNER);
    const c = await H.page.textContent('[data-dv=thecode]');
    await I.page.evaluate(([c, host]) => window.__noetDevsync.join(c, '', { confirmHost: host }), [c, new URL(hosted.url).host]);
    await until([H, I], 'both on all devices', async () => (await st(H)).line === 'On all devices.' && (await st(I)).line === 'On all devices.');
    has(await card(H), 'Your plan: Free — files up to 25 MB, 200 MB waiting to sync, 5 devices.', 'share about 1 GB on Free', 'Gmail are not shared', 'after 30 days at most',
      'your own server has none of these limits', 'Plus, $15 a year: files up to 100 MB, 2 GB waiting to sync. Coming soon.');
    same(await H.page.locator('#__dv [data-dv=upgrade]').count(), 0, 'no Upgrade button while payment is off');
    same(await H.page.getAttribute('#__dv [data-dv=plans]', 'href'), 'https://noet.online/plans.html', 'plans link');
  });

  await check('with a checkout address, Upgrade carries the sign-in email, also from a paired device; Plus then shows its own limits', async () => {
    await until([H, I], 'I knows the address', async () => (await st(I)).plan.email === OWNER);
    await I.page.evaluate(() => { window.__NOET_SYNC_CONFIG.devsync.checkoutUrl = 'https://pay.example/c'; window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
    await card(I);
    await I.page.click('[data-dv=upgrade]');
    same(await I.page.evaluate(() => window.__opened), ['https://pay.example/c#user_email=owner%40acme-co.com'], 'checkout address');
    const tag = crypto.createHmac('sha256', SECRET).update('devsync-owner|' + OWNER).digest('hex');
    fs.writeFileSync(path.join(hosted.data, 'plans.json'), JSON.stringify({ [tag]: Date.now() + 86400000 }));
    await until([I], 'Plus', async () => (await st(I)).plan.limits.plan === 'plus');
    const text = await card(I);
    has(text, 'Your plan: Plus — files up to 100 MB, 2 GB waiting to sync, 5 devices.');
    expect(!text.includes('$15') && !text.includes('share about'), 'Plus is still offered to Plus: ' + text);
    fs.rmSync(path.join(hosted.data, 'plans.json'));
    await until([I], 'Free again', async () => (await st(I)).plan.limits.plan === 'free');
  });

  await check('each refusal for lack of room is said in plain words, and clears once there is room', async () => {
    const roomy = "'mailboxMaxBytes'=>100000000,";   // the per-library cap would otherwise answer first
    const cases = [
      ['personMaxBytes', roomy + "'personMaxBytes'=>100,", 'Sync is waiting: your 100 bytes of room'],
      ['mailboxMaxBytes', "'mailboxMaxBytes'=>100,", 'cannot take more from this library for now. Up to 200 MB can wait for your other devices'],
      ['domainMaxBytes', roomy + "'domainMaxBytes'=>100,", 'people with addresses at your company or domain share about 1 GB'],
      ['relayMaxBytes', "'relayMaxBytes'=>100,", 'our server is full for now']];
    for (const [i, [key, config, words]] of cases.entries()) {
      hosted.configure(config);
      await addNote(H, 'n500' + i, 'Held ' + i, '<div>held</div>');
      await until([H], key, async () => (await st(H)).refused.includes(words));
      await sleep(3000);   // further cycles end 'idle' while the upload is still refused
      const now = await st(H);
      has(now.line, words);
      same(now.line, now.refused, 'the status line');
      hosted.configure();
      await until([H, I], key + ' cleared', async () => (await library(I)).some((n) => n[0] === 'Held ' + i) && (await st(H)).refused === '' && (await st(H)).line === 'On all devices.');
    }
  });

  await check('a file over the plan limit stays here, and the message names the limit', async () => {
    hosted.configure(`'fileMaxBytes'=>2048,`);
    await until([H], 'new limit heard', async () => (await st(H)).plan.fileMaxBytes === 2048);
    await H.page.evaluate(() => window.__noetExtras.attachFiles([new File(['x'.repeat(5000)], 'big.txt', { type: 'text/plain' })]));
    await settle();
    await until([H], 'refused', async () => (await st(H)).bigFiles === 1);
    has(await card(H), '1 file(s) over the 2 KB limit stay on this device only.');
    hosted.configure();
  });

  await check('a library our server will not create says why, for the address and for the domain', async () => {
    const J = await device('J', 'chromium', OURS);
    for (const [key, email, words] of [
      ['personMaxMailboxes', OWNER, 'your email already has as many libraries as it can'],
      ['domainMaxMailboxes', 'other@acme-co.com', 'people with addresses at your company or domain already have as many free libraries']]) {
      hosted.configure(`'${key}'=>1,`);
      await signUp(J, email);
      await J.page.waitForSelector('#__dv [data-dv=refused]', { timeout: 20000 });
      has(await J.page.textContent('#__dv [data-dv=refused]'), words);
      await J.page.evaluate(() => { window.__noetDevsync.close(); return window.__noetDevsync.turnOff(); });
    }
    hosted.configure();
  });

  /* a server someone else runs: it records what it is sent */
  const rogueSeen = [];
  const rogue = http.createServer((req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,DELETE', 'access-control-allow-headers': '*' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    rogueSeen.push({ method: req.method, url: req.url, gate: req.headers['x-devsync-gate'] || null });
    res.writeHead(req.url.endsWith('/v1/info') ? 200 : 403, { ...cors, 'content-type': TYPES['.json'] });
    res.end(req.url.endsWith('/v1/info') ? '{"v":1}' : '{"error":"gate"}');
  });
  servers.push(rogue);
  await new Promise((r) => rogue.listen(0, '127.0.0.1', r));
  const rogueHost = '127.0.0.1:' + rogue.address().port;
  const rogueCode = () => A.page.evaluate((url) => window.devsync.encodePairing({ key: crypto.getRandomValues(new Uint8Array(32)), relayUrl: url }), 'http://' + rogueHost);
  const config = () => A.page.evaluate(() => localStorage.getItem('noet.devsync.cfg'));

  await check('a pasted code is shown with its server and a warning, and nothing happens until it is confirmed', async () => {
    const before = await config();
    await A.page.evaluate(() => window.__noetDevsync.open('join'));
    await A.page.fill('[data-dv=paircode]', await rogueCode());
    await A.page.click('[data-dv=connect]');
    await A.page.waitForSelector('[data-dv=agree]', { timeout: 5000 });
    expect((await A.page.textContent('[data-dv=host]')).includes(rogueHost), 'host shown');
    expect(await A.page.isVisible('[data-dv=custom]'), 'warning for a server that is not the usual one');
    await settle();
    same(rogueSeen, [], 'requests before confirming');
    same(await config(), before, 'settings before confirming');
    await A.page.evaluate((c) => window.__noetDevsync.join(c).catch(() => {}), await rogueCode());
    same(await config(), before, 'join() without a confirmation');
    const usual = await A.page.evaluate(async () => window.__noetDevsync.inspect(await window.__noetDevsync.code()).then((x) => x.custom));
    same(usual, false, 'the configured server is not warned about');
    same((await A.page.textContent('#__dv .card')).includes('Whoever made this code can read what you put in that library, including the notes already here.'), true, 'the plain sentence');
  });

  await check('the emailed-code token is never sent to a server a pasted code names', async () => {
    expect(JSON.parse(await config()).gate, 'A holds a token');
    const c = await rogueCode();
    await A.page.evaluate(([c, host]) => window.__noetDevsync.join(c, '', { confirmHost: host }), [c, rogueHost]);
    for (let i = 0; i < 50 && !rogueSeen.some((r) => r.method === 'POST'); i++) await sleep(100);
    expect(rogueSeen.some((r) => r.method === 'POST'), 'the rogue server was asked to create a mailbox');
    same(rogueSeen.filter((r) => r.gate), [], 'requests carrying the token');
    expect(!JSON.parse(await config()).gate, 'the token is not carried into the new settings');
  });
  await check('the token is bound to the whole server address, path included', async () => {
    const mine = 'http://' + rogueHost + '/mine', theirs = 'http://' + rogueHost + '/theirs';
    const encode = (url) => A.page.evaluate((url) => window.devsync.encodePairing({ key: crypto.getRandomValues(new Uint8Array(32)), relayUrl: url }), url);
    const joinAs = async (url) => {
      await A.page.evaluate(([mine, origin]) => {
        window.__noetDevsync.close();
        localStorage.setItem('noet.devsync.cfg', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('noet.devsync.cfg')), { relayUrl: mine, gate: 'TOKEN-OF-MINE', gateBase: mine, gateOrigin: origin })));
      }, [mine, 'http://' + rogueHost]);
      rogueSeen.length = 0;
      await A.page.evaluate(async (c) => { const to = await window.__noetDevsync.inspect(c); await window.__noetDevsync.join(c, '', { confirmHost: to.host }); }, await encode(url));
      for (let i = 0; i < 50 && !rogueSeen.some((r) => r.method === 'POST'); i++) await sleep(100);
      return rogueSeen.filter((r) => r.method === 'POST').map((r) => [r.url.split('/v1/')[0], r.gate]);
    };
    same((await joinAs(mine))[0], ['/mine', 'TOKEN-OF-MINE'], 'the server that issued it gets it');
    same((await joinAs(theirs))[0], ['/theirs', null], 'another path on the same host does not');
    const shown = await A.page.evaluate(async (c) => window.__noetDevsync.inspect(c).then((x) => [x.host, x.custom]), await encode(RELAY + '/elsewhere'));
    same(shown, [RELAY.slice(7) + '/elsewhere', true], 'the usual host under another path is named in full and warned about');
  });
  if (errors.length) { failed = true; console.log('FAIL page errors\n  ' + errors.join('\n  ')); }
} catch (e) {
  console.error('harness: ' + (e.stack || e.message));
  process.exitCode = 2;
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`devsync: ${passed}/${EXPECTED_CHECKS} checks`);
if (!process.exitCode) process.exitCode = failed || passed !== EXPECTED_CHECKS ? 1 : 0;
