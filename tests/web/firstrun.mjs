/* First-run screens: the Restore window before anything is chosen, and the device sync dialog's
 * wording and Copy code button, in Chromium and WebKit against source-app.
 *
 *   node tests/web/firstrun.mjs                  exit 0 = PASS, 1 = a check FAILED, 2 = harness
 *   ENGINES=chromium node tests/web/firstrun.mjs one engine
 *   APP_DIR=/tmp/copy
 *   PLAYWRIGHT_FROM=/path/to/package.json       where to resolve playwright from
 *
 * Needs php: Copy code runs against the vendored relay on loopback. The clipboard is stood in, so a
 * run never touches this machine's. */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = path.resolve(process.env.APP_DIR || path.join(ROOT, 'source-app'));
const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url);
let pw;
try { pw = require('playwright'); } catch (e) { console.error('harness: ' + e.message); process.exit(2); }

const EXPECTED_CHECKS = 4;   // per engine; hard-coded on purpose
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-firstrun-'));
const expect = (cond, what) => { if (!cond) throw new Error(what); };

const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const relayPort = await freePort(), RELAY = 'http://127.0.0.1:' + relayPort, conf = path.join(TMP, 'relay.config.php');
fs.writeFileSync(conf, `<?php return ['dataDir'=>'${path.join(TMP, 'relay-data')}','delivery'=>'until-synced','requireGate'=>false,'corsOrigins'=>['*']];\n`);
const relay = spawn('php', ['-S', '127.0.0.1:' + relayPort, path.join(ROOT, 'docker/vendor/devsync/relay.php')], { env: { ...process.env, DEVSYNC_CONFIG: conf }, stdio: 'ignore' });
relay.on('error', (e) => { console.error('harness: ' + e.message); process.exit(2); });
process.on('exit', () => relay.kill());
for (let i = 0; i < 50; i++) { try { await fetch(RELAY + '/v1/info'); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const servers = [];
/* selfHosted: the sync-config.js a server of one's own ships, as docker/sync-config.js does */
async function origin(selfHosted) {
  const s = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/Notes.dc.html';
    if (p === '/changelog.json') { res.writeHead(200, { 'content-type': TYPES['.json'] }); return res.end('{}'); }
    if (p === '/sync-config.js' && selfHosted) { res.writeHead(200, { 'content-type': TYPES['.js'] }); return res.end(`window.__NOET_SYNC_CONFIG = { devsync: { relayUrl: '${RELAY}' } };`); }
    const f = path.join(APP, path.normalize(p));
    if (!f.startsWith(APP) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(f));
  });
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return 'http://127.0.0.1:' + s.address().port;
}

let failed = 0, ran = 0;
for (const engine of (process.env.ENGINES || 'chromium,webkit').split(',')) {
  const open = [];
  const profile = async (selfHosted) => {
    const ctx = await pw[engine].launchPersistentContext(fs.mkdtempSync(path.join(TMP, 'profile-')), { viewport: { width: 1280, height: 752 }, serviceWorkers: 'block' });
    open.push(ctx);
    const base = await origin(selfHosted);
    await ctx.addInitScript(() => {
      localStorage.setItem('noet.disclaimerSeen', '1');
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { if (window.__noClipboard) throw new Error('denied'); window.__copied = t; } } });
    });
    await ctx.route('**/*', (route) => (/^(data|blob):/.test(route.request().url()) || [base, RELAY].some((u) => route.request().url().startsWith(u)) ? route.continue() : route.abort()));
    const page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(base + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras && window.__noetDevsync, null, { timeout: 30000 });
    return page;
  };
  const check = async (name, fn) => {
    ran++;
    try { await fn(); console.log('  PASS ' + engine + ': ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + engine + ': ' + name + '\n    ' + e.message); }
  };
  try {
    const ours = await profile(false), own = await profile(true);
    const how = (page) => page.textContent('[data-dv=how]');

    await check('Restore shows no "Backup from" list until there are snapshots to list', async () => {
      await ours.evaluate(() => window.__noetExtras.openPanel('restore'));
      await ours.waitForSelector('#__x-rsnaps', { state: 'attached' });
      expect(!await ours.isVisible('#__x-rsnaps'), 'the empty list is on screen');
      await ours.evaluate(() => { document.getElementById('__x-rsnaps').hidden = false; });
      expect(await ours.isVisible('#__x-rsnaps'), 'the list cannot be shown');
    });

    await check('the sync dialog promises our server only where the changes go to it', async () => {
      await ours.goto(ours.url(), { waitUntil: 'load' });
      await ours.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetDevsync);
      await ours.evaluate(() => window.__noetDevsync.open());
      expect(/our server.*30 days at most\. If you use your own server instead/.test(await how(ours)), 'default text: ' + await how(ours));
      await ours.click('summary');
      await ours.fill('[data-dv=server]', 'https://mine.example');
      expect(/your server/.test(await how(ours)) && !/\bour server|30 days/.test(await how(ours)), 'own server typed: ' + await how(ours));
      await own.evaluate(() => window.__noetDevsync.open());
      expect(/your server/.test(await how(own)) && !/\bour server|30 days/.test(await how(own)), 'self-hosted copy: ' + await how(own));
    });

    await check('Add a device copies the pairing code', async () => {
      await own.click('[data-dv=on]');
      await own.waitForSelector('[data-dv=thecode]');
      const code = await own.textContent('[data-dv=thecode]');
      await own.click('[data-dv=copycode]');
      await own.waitForFunction(() => document.querySelector('[data-dv=copycode]').textContent === 'Copied');
      expect(code.length > 20 && await own.evaluate(() => window.__copied) === code, 'copied something else');
    });

    await check('with no clipboard the code is left selected and the dialog says so', async () => {
      await own.click('[data-dv=done]');
      await own.click('[data-dv=add]');
      await own.waitForSelector('[data-dv=thecode]');
      await own.evaluate(() => { window.__noClipboard = true; document.execCommand = () => false; });
      await own.click('[data-dv=copycode]');
      await own.waitForFunction(() => /Could not copy/.test(document.querySelector('#__dv .err[role=alert]').textContent));
      expect(await own.evaluate(() => String(getSelection()) === document.querySelector('[data-dv=thecode]').textContent), 'the code is not selected');
    });
  } catch (e) { failed++; console.log('  FAIL ' + engine + ': ' + e.message); }
  for (const c of open) await c.close();
}
for (const s of servers) s.close();
const want = EXPECTED_CHECKS * (process.env.ENGINES || 'chromium,webkit').split(',').length;
console.log(ran + '/' + want + ' checks ran, ' + failed + ' failed');
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(failed || ran !== want ? 1 : 0);
