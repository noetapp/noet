/* Device sync through devsync, end to end: browser profiles against the pinned relay.php
 * (delete-once-delivered, emailed code on) on this machine, driving the app's own screens.
 *
 *   node tests/web/devsync.mjs                 exit 0 = PASS, 1 = a check FAILED, 2 = harness
 *   ENGINES=chromium,webkit,chromium (default)  engine of device A, B, C
 *   DEVSYNC_REPO=… (another relay than the vendored one)  PLAYWRIGHT_FROM=…  APP_DIR=…
 *   OLD_APP_DIR=… (the released app for the mixed-version check; default: source-app at OLD_RELEASE, from git)
 *
 * Only the emailed code is stood in (the test server mints the same token pin-lib.php would), and
 * device C's camera is a canvas showing device A's QR square. */
import { createRequire } from 'node:module';
import { spawn, execSync } from 'node:child_process';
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

const OLD_RELEASE = 'a3290d7';   // noet 2026.12.24.3
const EXPECTED_CHECKS = 39;   // hard-coded on purpose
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
/* the legacy clipboard relay (host/clipboard.php's actions), one shared mailbox */
const box = { meta: null, atts: new Map() };
function clipboardPhp(req, res) {
  const q = new URL(req.url, 'http://x').searchParams, action = q.get('action'), id = q.get('id');
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let out = { ok: true };
    if (action === 'meta' && req.method === 'PUT') box.meta = JSON.parse(body);
    else if (action === 'meta') out = box.meta ? { ok: true, meta: box.meta } : { ok: true, empty: true };
    else if (action === 'att' && req.method === 'PUT') box.atts.set(id, body);
    else if (action === 'att' && req.method === 'DELETE') box.atts.delete(id);
    else if (action === 'att') out = { ok: true, data: box.atts.get(id) };
    else if (action === 'clear') { box.meta = null; box.atts.clear(); }
    res.writeHead(200, { 'content-type': TYPES['.json'] });
    res.end(JSON.stringify(out));
  });
}
const serve = (devsync, APP) => (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/clipboard.php') return clipboardPhp(req, res);
  /* stands in for the AI endpoint cleanup calls: a reply that keeps the note's words */
  if (p === '/v1/chat/completions') {
    req.resume();
    return req.on('end', () => {
      res.writeHead(200, { 'content-type': TYPES['.json'] });
      res.end(JSON.stringify({ choices: [{ message: { content: '# Gamma\n\ngamma words to keep, tidied up by the stand-in model for this run.' } }] }));
    });
  }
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
async function device(label, engine, devsync = { relayUrl: RELAY }, app = APP) {
  const s = http.createServer(serve(devsync, app));
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  /* a persistent profile: Playwright's throwaway WebKit context cannot put a Blob in IndexedDB */
  const ctx = await pw[engine].launchPersistentContext(path.join(TMP, 'profile-' + label), { viewport: { width: 1200, height: 800 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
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
    atts.sort((a, b) => (a[0] < b[0] ? -1 : 1));   // the order of a note's files is not synced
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

  /* Clean up with AI archives a copy of the note that lists the same attachments */
  const WANT = [['manual.pdf', 'pdf bytes'], ['photo.png', 'image bytes'], ['talk.m4a', 'recording bytes']];
  const filesOf = async (d, title) => ((await library(d)).find((n) => n[0] === title)?.[2] || []).slice();
  const onBoth = async (want, orig) => {
    for (const d of [A, B]) same(await filesOf(d, 'Gamma'), want, d.label + ': files on the cleaned note');
    same(await filesOf(A, 'Gamma — original'), orig, 'A: files on the archived original');
  };
  await check('a cleaned note keeps its image, PDF and recording on both devices, once each, through a restart', async () => {
    await addNote(A, 'n5001', 'Gamma', '<div>gamma words to keep</div>');
    await A.page.evaluate(() => window.__noetExtras.attachFiles([['photo.png', 'image/png', 'image bytes'], ['manual.pdf', 'application/pdf', 'pdf bytes'], ['talk.m4a', 'audio/mp4', 'recording bytes']]
      .map(([n, type, t]) => new File([t], n, { type }))));
    await settle();
    await until([A, B], 'B has the three files', async () => JSON.stringify(await filesOf(B, 'Gamma')) === JSON.stringify(WANT));
    await A.page.evaluate(async () => {
      const AI = window.__noetExtras.AI;
      AI.setEngine('api'); AI.setRoute('direct'); AI.setUrl(location.origin + '/v1/chat/completions'); AI.setModel('stand-in');
      window.__noetApp.setState({ activeId: 'n5001' });
      await AI.cleanupCurrent();
    });
    await settle();
    await until([A, B], 'the cleanup reaches B', async () => (await library(B)).some((n) => n[0] === 'Gamma — original') && (await library(B)).find((n) => n[0] === 'Gamma')[1].includes('stand-in model'));
    await onBoth(WANT, WANT);
    for (const d of [A, B]) {
      await d.page.reload();
      await d.page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });
    }
    for (let i = 0; i < 3; i++) for (const d of [A, B]) await d.page.evaluate(() => window.__noetDevsync.syncNow());
    await onBoth(WANT, WANT);
    same(await filesOf(B, 'Gamma — original'), [], 'B: the accepted limit');
  });

  await check('a file another note lists is not deleted elsewhere; removing the last listing deletes it', async () => {
    await A.page.evaluate(() => new Promise((done) => window.__noetApp.setState({ activeId: 'n5001' }, () => { window.__noetApp.loadEditor(true); done(); })));
    await A.page.evaluate(() => window.__noetExtras.Attach.remove(window.__noetApp.state.notes.find((n) => n.id === 'n5001').attachments.find((a) => a.name === 'manual.pdf')));
    await settle();
    const rest = WANT.slice(1);
    for (let i = 0; i < 3; i++) for (const d of [A, B]) await d.page.evaluate(() => window.__noetDevsync.syncNow());
    same(await filesOf(A, 'Gamma'), rest, 'A: removed from the cleaned note');
    same(await filesOf(A, 'Gamma — original'), WANT, 'A: kept on the original');
    same(await filesOf(B, 'Gamma'), WANT, 'B: still has the file and its bytes');
    same(await filesOf(B, 'Gamma — original'), [], 'B: nothing moved to the original');
    await A.page.evaluate(() => window.__noetApp.deleteNote('orig-n5001'));
    await settle();
    await until([A, B], 'the original is gone on both', async () => !(await library(B)).some((n) => n[0] === 'Gamma — original') && converged([A, B]));
    for (const d of [A, B]) same(await filesOf(d, 'Gamma'), rest, d.label + ': still on the cleaned note');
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

  /* ---------- the Trash: notes deleted before sync, on both devices, and after ---------- */
  let J, K;
  const inTrash = (d) => d.page.evaluate(() => window.NoetTrash.list().then((l) => l.map((i) => i.note.title).filter((t) => /^Trash /.test(t)).sort()));
  const del = (d, id) => d.page.evaluate((id) => window.__noetApp.deleteNote(id), id);
  const titled = async (d, title) => (await library(d)).find((n) => n[0] === title);
  await check('a note deleted before sync was turned on is still in the Trash after, and Restore takes it and its file to the other device', async () => {
    J = await device('J', engines[0]); K = await device('K', engines[1]);
    await addNote(J, 'n4001', 'Trash before sync', '<div>deleted with sync off</div>');
    await J.page.evaluate(() => window.__noetExtras.attachFiles([new File(['trashed file bytes'], 't.txt', { type: 'text/plain' })]));
    await settle();
    await del(J, 'n4001');
    await J.page.evaluate(() => window.__noetDevsync.open());
    await J.page.click('[data-dv=on]');
    await J.page.fill('[data-dv=email]', 'trash@example.com');
    await J.page.click('[data-dv=send]');
    await J.page.fill('[data-dv=pin]', '123456');
    await J.page.click('[data-dv=verify]');
    const c = await J.page.textContent('[data-dv=thecode]');
    await K.page.evaluate(([c, host]) => window.__noetDevsync.join(c, '', { confirmHost: host }), [c, new URL(RELAY).host]);
    await until([J, K], 'paired', () => converged([J, K]));
    same(await inTrash(J), ['Trash before sync'], 'still in the Trash');
    await J.page.evaluate(() => window.__noetDevsync.open('trash'));
    await J.page.click('#__dv .row:has-text("Trash before sync") [data-dv=restore]');
    await until([J, K], 'restored on K', async () => (await titled(K, 'Trash before sync'))?.[2][0]?.[1] === 'trashed file bytes' && converged([J, K]));
    same(await inTrash(J), [], 'gone from the Trash');
  });
  await check('Delete forever on one device empties the copy the other one kept', async () => {
    await addNote(K, 'n4002', 'Trash then forever', '<div>emptied</div>');
    await until([J, K], 'on both', () => converged([J, K]));
    await del(K, 'n4002');
    await until([J, K], 'in both Trashes', async () => (await inTrash(J)).length === 1 && (await inTrash(K)).length === 1);
    await J.page.evaluate(() => window.NoetTrash.forever(['n4002']));
    await until([J, K], 'gone from both', async () => !(await inTrash(J)).length && !(await inTrash(K)).length);
  });
  await check('a file a synced Trash entry needs is not removed with a local copy of it, and Restore brings it back', async () => {
    await addNote(K, 'n4004', 'Trash shared file', '<div>deleted on K</div>');
    await K.page.evaluate(() => window.__noetExtras.attachFiles([new File(['shared synced bytes'], 's.txt', { type: 'text/plain' })]));
    await until([J, K], 'on both', () => converged([J, K]));
    /* J holds a second note listing the same file, as a cleanup's archived copy does */
    const meta = await J.page.evaluate(() => new Promise((done) => {
      const a = window.__noetApp, n = a.state.notes.find((x) => x.id === 'n4004');
      a.setState({ notes: a.state.notes.concat([{ id: 'n4005', title: 'Holder', html: '<div>holder</div>', folder: null, updated: Date.now(), attachments: n.attachments.map((m) => Object.assign({}, m)) }]) },
        () => { a.persist(); done(n.attachments[0]); });
    }));
    await settle();
    await del(K, 'n4004');
    await until([J, K], 'only J\'s synced Trash has it', async () => !(await titled(J, 'Trash shared file')) && (await inTrash(J)).includes('Trash shared file'));
    same(await J.page.evaluate(() => window.__noetPlatform.store.kvGet('trash.n.n4004')), null, 'J keeps no copy of its own');
    await J.page.evaluate(async (meta) => {
      const a = window.__noetApp; a.openNote('n4005'); await new Promise((r) => setTimeout(r, 300));
      await window.__noetExtras.Attach.remove(meta);
    }, meta);
    await J.page.evaluate(() => window.NoetTrash.restore('n4004'));
    same((await titled(J, 'Trash shared file'))?.[2], [['s.txt', 'shared synced bytes']], 'restored with its file');
  });
  await check('a file is kept when its note was restored elsewhere and this device has not applied that yet', async () => {
    await addNote(K, 'n4006', 'Trash unsettled', '<div>deleted, then restored on K</div>');
    await K.page.evaluate(() => window.__noetExtras.attachFiles([new File(['unsettled bytes'], 'u.txt', { type: 'text/plain' })]));
    await until([J, K], 'on both', () => converged([J, K]));
    const meta = await J.page.evaluate(() => new Promise((done) => {
      const a = window.__noetApp, n = a.state.notes.find((x) => x.id === 'n4006');
      a.setState({ notes: a.state.notes.concat([{ id: 'n4007', title: 'Holder two', html: '<div>holder</div>', folder: null, updated: Date.now(), attachments: n.attachments.map((m) => Object.assign({}, m)) }]) },
        () => { a.persist(); done(n.attachments[0]); });
    }));
    await settle();
    await del(K, 'n4006');
    await until([J, K], 'deleted on J', async () => !(await titled(J, 'Trash unsettled')) && (await inTrash(J)).includes('Trash unsettled'));
    /* J keeps pulling but cannot apply to the app (as while it is still loading) */
    await J.page.evaluate(() => { window.__noetApp.booted = false; });
    await K.page.evaluate(() => window.NoetTrash.restore('n4006'));
    await until([J, K], 'the restore reached J, unapplied', async () => !(await inTrash(J)).includes('Trash unsettled'));
    expect(!(await titled(J, 'Trash unsettled')), 'not in J\'s library yet');
    const kept = await J.page.evaluate(async (meta) => {
      const a = window.__noetApp; a.openNote('n4007'); await new Promise((r) => setTimeout(r, 300));
      await window.__noetExtras.Attach.remove(meta);
      const f = await window.__noetExtras.Attach.readLocal(meta);
      window.__noetApp.booted = true;
      return f ? f.text() : null;
    }, meta);
    same(kept, 'unsettled bytes', 'the bytes are still on J');
    await until([J, K], 'back on J', async () => (await titled(J, 'Trash unsettled'))?.[2][0]?.[1] === 'unsettled bytes');
  });
  await check('turning sync off keeps in the Trash what another device deleted, with its file', async () => {
    await addNote(K, 'n4003', 'Trash kept', '<div>deleted on K</div>');
    await K.page.evaluate(() => window.__noetExtras.attachFiles([new File(['kept bytes'], 'k.txt', { type: 'text/plain' })]));
    await until([J, K], 'on both', () => converged([J, K]));
    await del(K, 'n4003');
    await until([J, K], 'gone from J', async () => !(await titled(J, 'Trash kept')) && (await inTrash(J)).includes('Trash kept'));
    await J.page.evaluate(() => window.__noetDevsync.turnOff());
    same(await inTrash(J), ['Trash kept'], 'still there with sync off');
    await J.page.evaluate(() => window.NoetTrash.restore('n4003'));
    same((await titled(J, 'Trash kept'))?.[2], [['k.txt', 'kept bytes']], 'restored with its file');
  });

  /* ---------- the pinned ⇄ Clipboard ---------- */
  let P, Q, pairCode = '';
  /* [its text, its files with their bytes, how many Clipboards, how many other notes named like one] */
  const clip = (d) => d.page.evaluate(async () => {
    const notes = window.__noetApp.state.notes, mine = notes.filter((n) => n.id === 'clipboard');
    const files = [];
    for (const a of (mine[0] && mine[0].attachments) || []) {
      const f = await window.__noetExtras.Attach.readLocal(a);
      files.push([a.name, f ? await f.text() : null]);
    }
    files.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const t = document.createElement('div');
    t.innerHTML = (mine[0] && mine[0].html) || '';
    return [t.textContent, files, mine.length, notes.filter((n) => n.id !== 'clipboard' && /clipboard/i.test(n.id + n.title)).length];
  });
  const openClip = async (d) => {
    await d.page.waitForFunction(() => window.__noetApp.state.notes.some((n) => n.id === 'clipboard'));
    await d.page.evaluate(() => { window.__noetDevsync.close(); window.__noetApp.openNote('clipboard'); });
    await d.page.waitForFunction(() => document.getElementById('ed')?.dataset.tkNote === 'clipboard');
  };
  /* real typing: it replaces the Clipboard's text */
  const typeClip = async (d, text) => {
    await openClip(d);
    await d.page.evaluate(() => { const ed = document.getElementById('ed'); ed.focus(); const r = document.createRange(); r.selectNodeContents(ed); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
    await d.page.keyboard.press('Backspace');
    if (text) await d.page.keyboard.type(text);
    await settle();
  };
  const attachClip = async (d, name, bytes) => {
    await openClip(d);
    await d.page.evaluate(([name, bytes]) => window.__noetExtras.attachFiles([new File([bytes], name, { type: 'text/plain' })]), [name, bytes]);
    await settle();
  };
  const clipsAre = async (devices, text, files, what) => {
    const want = JSON.stringify([text, files, 1, 0]);
    let got = [];
    await until(devices, what, async () => {
      got = [];
      for (const d of devices) got.push(JSON.stringify(await clip(d)));
      return got.every((g) => g === want);
    }, 30000).catch((e) => { throw new Error(e.message + '\n    got  ' + got.join(' | ') + '\n    want ' + want); });
  };
  const rounds = async (devices) => { for (let i = 0; i < 3; i++) for (const d of devices) await d.page.evaluate(() => window.__noetDevsync.syncNow()); };
  const paired = async (d, c) => { await d.page.evaluate(([c, host]) => window.__noetDevsync.join(c, '', { confirmHost: host }), [c, new URL(RELAY).host]); };

  await check('the Clipboard and its file reach a device that pairs, and its untouched Clipboard wipes nothing', async () => {
    P = await device('P', engines[0]); Q = await device('Q', engines[1]);
    await typeClip(P, 'copied on P');
    await attachClip(P, 'p.txt', 'file from P');
    await signUp(P, 'clip@example.com');
    pairCode = await P.page.textContent('[data-dv=thecode]');
    same((await clip(Q)).slice(0, 2), ['', []], 'Q starts empty');
    await paired(Q, pairCode);
    await clipsAre([P, Q], 'copied on P', [['p.txt', 'file from P']], 'P to Q');
    await rounds([P, Q]);
    await clipsAre([P, Q], 'copied on P', [['p.txt', 'file from P']], 'and it stays');
  });

  await check('text and a file typed on the second device reach the first, with no second Clipboard', async () => {
    await typeClip(Q, 'typed on Q');
    await attachClip(Q, 'q.txt', 'file from Q');
    await clipsAre([P, Q], 'typed on Q', [['p.txt', 'file from P'], ['q.txt', 'file from Q']], 'Q to P');
    await openClip(P);
    await P.page.waitForFunction(() => document.getElementById('ed').textContent === 'typed on Q');
    await until([P, Q], 'the card', async () => (await P.page.textContent('.tk-clipcard .dk-clipword')) === 'Syncs with your devices', 30000);
    same(await P.page.locator('.tk-clipcard .dk-clipfix').count(), 0, 'nothing to set up');
  });

  await check('edited on both while offline, the later text wins everywhere and nothing forks', async () => {
    await P.ctx.setOffline(true); await Q.ctx.setOffline(true);
    await typeClip(P, 'earlier, on P');
    await typeClip(Q, 'later, on Q');
    await P.ctx.setOffline(false); await Q.ctx.setOffline(false);
    const files = [['p.txt', 'file from P'], ['q.txt', 'file from Q']];
    await clipsAre([P, Q], 'later, on Q', files, 'the later one');
    await rounds([P, Q]);
    await clipsAre([P, Q], 'later, on Q', files, 'and it stays');
  });

  await check('Clear empties it on the other device, file bytes too, and it is never deleted or in a Trash', async () => {
    await openClip(P);
    const meta = await Q.page.evaluate(() => window.__noetApp.state.notes.find((n) => n.id === 'clipboard').attachments[0]);
    await P.page.evaluate(() => window.__noetExtras.Attach.clearAll());
    await clipsAre([P, Q], '', [], 'cleared on both');
    await until([P, Q], 'the bytes are gone from Q', async () => (await Q.page.evaluate(async (m) => !(await window.__noetExtras.Attach.readLocal(m)), meta)), 20000);
    for (const d of [P, Q]) same(await d.page.evaluate(() => window.NoetTrash.list().then((l) => l.map((i) => i.id))), [], d.label + ': Trash');
    await typeClip(Q, 'after the clear');
    await clipsAre([P, Q], 'after the clear', [], 'and it still works');
  });

  await check('a device that typed and erased before pairing, or lost its Clipboard since, wipes nothing', async () => {
    const R = await device('R', 'chromium');
    await typeClip(R, 'x');
    await typeClip(R, '');
    await attachClip(P, 'keep.txt', 'kept bytes');
    await clipsAre([P, Q], 'after the clear', [['keep.txt', 'kept bytes']], 'set up');
    await paired(R, pairCode);
    await clipsAre([P, Q, R], 'after the clear', [['keep.txt', 'kept bytes']], 'R receives it');
    /* what a reseeded store holds: a blank Clipboard, never touched */
    await R.page.evaluate(() => new Promise((done) => {
      const app = window.__noetApp;
      app.setState({ notes: app.state.notes.map((n) => (n.id === 'clipboard' ? { id: n.id, title: n.title, html: '', folder: null, updated: 0, attachments: [] } : n)) }, () => { app._loaded = null; app.loadEditor(true); app.persist(); done(); });
    }));
    await settle();
    await rounds([R, P, Q]);
    await clipsAre([P, Q, R], 'after the clear', [['keep.txt', 'kept bytes']], 'nothing lost, R has it again');
    await R.page.evaluate(() => window.__noetDevsync.turnOff());
  });

  await check('beside the clipboard relay: an old envelope there does not replace newer text, and a relay-only copy still gets through', async () => {
    const relayOn = async (d) => {
      await d.page.evaluate(() => localStorage.setItem('noet.sync.cfg', JSON.stringify({ token: 't', pass: 'passphrase for this run' })));
      await d.page.reload();
      await d.page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras?.status().clip.state === 'ok', null, { timeout: 30000 });
    };
    await relayOn(P);
    await typeClip(P, 'sent through the relay');
    for (let i = 0; i < 100 && !box.meta; i++) await sleep(200);
    expect(box.meta, 'P pushed to the relay');
    const old = JSON.stringify(box.meta);
    await clipsAre([P, Q], 'sent through the relay', [['keep.txt', 'kept bytes']], 'and device sync carries it too');
    await typeClip(Q, 'newer, by device sync');
    await clipsAre([P, Q], 'newer, by device sync', [['keep.txt', 'kept bytes']], 'Q to P');
    await relayOn(P);   // a new session pulls whatever the relay still holds
    await sleep(2000);
    await rounds([P, Q]);
    await clipsAre([P, Q], 'newer, by device sync', [['keep.txt', 'kept bytes']], 'the old envelope is ignored');
    same(JSON.stringify(box.meta), old, 'and nothing was pushed back by itself');
    const W = await device('W', 'chromium');
    await relayOn(W);
    await typeClip(W, 'from a relay-only copy');
    await until([P, Q], 'W reaches Q through P', async () => (await clip(Q))[0] === 'from a relay-only copy' && (await clip(P))[0] === 'from a relay-only copy', 40000);
    await P.page.evaluate(() => localStorage.removeItem('noet.sync.cfg'));
    await P.page.reload();
    await P.page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });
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
  await check('turning sync off and joining the same library again copies no note, and keeps a real difference', async () => {
    const own = await startRelay('echo');
    const D = await device('echoD', engines[0], { relayUrl: own.url }), E = await device('echoE', engines[1], { relayUrl: own.url });
    await addNote(D, 'n5001', 'Same', '<div>same on both</div>');
    await addNote(D, 'n5002', 'Changed', '<div>first text</div>');
    await D.page.evaluate(async () => { const S = window.__noetDevsync; S.open(); });
    await D.page.click('[data-dv=on]');
    await D.page.fill('[data-dv=email]', 'echo@example.com');
    await D.page.click('[data-dv=send]');
    await D.page.fill('[data-dv=pin]', '123456');
    await D.page.click('[data-dv=verify]');
    const c = await D.page.textContent('[data-dv=thecode]');
    const join = () => E.page.evaluate(async (c) => { const S = window.__noetDevsync, to = await S.inspect(c); await S.join(c, '', { confirmHost: to.host }); }, c);
    await join();
    await until([D, E], 'E holds what D holds', async () => (await library(E)).some((n) => n[0] === 'Changed') && converged([D, E]));
    const before = await library(D);
    await E.page.evaluate(() => window.__noetDevsync.turnOff());
    await editNote(E, 'n5002', { html: '<div>changed while apart</div>' });
    await join();
    await until([D, E], 'joined again', async () => (await converged([D, E])) && (await library(D)).some((n) => /conflict/.test(n[0])));
    for (let i = 0; i < 4; i++) { for (const d of [D, E]) await d.page.evaluate(() => window.__noetDevsync.syncNow()); await sleep(700); }
    const after = await library(D);
    same(after.map((n) => n[0].replace(/ \(conflict .*\)$/, ' (conflict)')).sort(), before.map((n) => n[0]).concat(['Changed (conflict)']).sort(), 'one copy, only of the note that differs');
    same(after.filter((n) => /^Changed/.test(n[0])).map((n) => n[1]).sort(), ['<div>changed while apart</div>', '<div>first text</div>'], 'both texts are kept');
    same((await D.page.evaluate(async () => (await window.__noetDevsync.trash()).map((n) => n.title))), [], 'nothing went to the Trash');
    /* a deleted note that was never dropped as a copy stays listed, even once its text matches */
    const mine = 'Same (conflict · mine · 2026-01-01 00:00)';
    await addNote(D, 'n5003', mine, '<div>later the same</div>');
    await until([D, E], 'the look-alike arrives', async () => (await library(E)).some((n) => n[0] === mine) && converged([D, E]));
    await D.page.evaluate(() => window.__noetApp.deleteNote('n5003'));
    await until([D, E], 'its delete arrives', async () => !(await library(E)).some((n) => n[0] === mine));
    await editNote(D, 'n5001', { html: '<div>later the same</div>' });
    await until([D, E], 'the text arrives', async () => (await library(E)).some((n) => n[0] === 'Same' && n[1] === '<div>later the same</div>') && converged([D, E]));
    for (const d of [E, D]) same(await d.page.evaluate(async () => (await window.__noetDevsync.trash()).map((n) => n.title)), [mine], d.label + ': the Trash lists it');
  });
  /* through the screen, as a person does: the chip's icon and title, then a click on it */
  const openOnScreen = async (d, id) => {
    await d.page.evaluate((id) => new Promise((done) => {
      const app = window.__noetApp;
      app.setState({ activeId: id, tabs: [id] }, () => { app._loaded = null; app.loadEditor(true); done(); });
    }), id);
    await until([d], d.label + ': the chip says the file is here', async () => (await d.page.getAttribute('.dk-att', 'title', { timeout: 500 })) === 'In your noet folder — click to open', 20000);
    await d.page.click('.dk-att');
    await d.page.waitForSelector('#__x-viewer', { timeout: 10000 });
    await d.page.evaluate(() => document.getElementById('__x-viewer').remove());
  };
  let R, S;
  await check('a note deleted and restored on one device opens its attachment on the other, both ways', async () => {
    const own = await startRelay('restore');
    R = await device('R', engines[0], { relayUrl: own.url }); S = await device('S', engines[1], { relayUrl: own.url });
    await addNote(R, 'n6001', 'Restore me', '<div>has a file</div>');
    await R.page.evaluate(() => window.__noetExtras.attachFiles([new File(['restored file bytes'], 'r.txt', { type: 'text/plain' })]));
    await R.page.evaluate(() => window.__noetDevsync.open());
    await R.page.click('[data-dv=on]');
    await R.page.fill('[data-dv=email]', 'restore@example.com');
    await R.page.click('[data-dv=send]');
    await R.page.fill('[data-dv=pin]', '123456');
    await R.page.click('[data-dv=verify]');
    const c = await R.page.textContent('[data-dv=thecode]');
    await S.page.evaluate(async (c) => { const D = window.__noetDevsync, to = await D.inspect(c); await D.join(c, '', { confirmHost: to.host }); }, c);
    const bytes = async (d) => (await library(d)).find((n) => n[0] === 'Restore me')?.[2]?.[0]?.[1];
    await until([R, S], 'S has the file', async () => (await bytes(S)) === 'restored file bytes');
    await R.page.evaluate(() => window.__noetDevsync.close && window.__noetDevsync.close());
    for (const [by, other] of [[R, S], [S, R]]) {
      await by.page.evaluate(() => window.__noetApp.deleteNote('n6001'));
      await until([R, S], 'the delete arrives', async () => !(await library(other)).some((n) => n[0] === 'Restore me'));
      await by.page.evaluate(() => window.NoetTrash.restore('n6001'));
      await until([R, S], 'the restore arrives', async () => (await bytes(other)) === 'restored file bytes');
      await openOnScreen(other, 'n6001');
      await openOnScreen(by, 'n6001');
    }
  });
  await check('a device left with the file unmarked recovers by itself when the app is next opened', async () => {
    /* what an earlier version saved after such a restore: the file listed, its bytes here, no mark */
    await S.page.evaluate(async () => {
      const app = window.__noetApp, s = window.__noetPlatform.store;
      window.__noetExtras.Attach.markHeldSoon = () => {};   // until the reload, as before the fix
      for (const n of app.state.notes) for (const a of n.attachments || []) delete a.local;
      await new Promise((done) => app.setState({ notes: app.state.notes.slice() }, () => { app.persist(); done(); }));
      for (let i = 0; i < 5 && (i === 0 || s.dirty()); i++) await s.flush();
    });
    await S.page.reload();
    await S.page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });
    await openOnScreen(S, 'n6001');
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
process.exit(process.exitCode);   // the relays would hold it open; the exit handler above stops them
