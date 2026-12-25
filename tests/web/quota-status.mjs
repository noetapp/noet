/* Web check for the silent-failure fix (2026-09-25): real WebKit (Playwright, iPad Pro
 * 11 profile) running source-app against a throwaway test service. Since storage stage 2
 * the web library lives in IndexedDB: the store's in-transaction test hook throws a real
 * QuotaExceededError DOMException for any write carrying a big note (the transaction
 * aborts with it), then the app persists a large incompressible note. (A REAL engine quota
 * — Chromium, CDP-capped — is tests/web/store-idb.mjs A7.) Asserts:
 *   1. before the quota hit, the cloud line reaches "up to date" (the check is live);
 *   2. after it: Cloud.state === 'err', the Settings › Sync line is NOT "up to date"
 *      and names the storage problem, a toast says it, and "Retry sync" is offered;
 *   3. after freeing the quota: back to "up to date", state ok, Retry gone, notes intact.
 * Never touches server.   node tests/web/quota-status.mjs   (exit 0 = PASS)
 * Needs playwright's webkit (resolved from another app's node_modules, as the repro did). */
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { startService, portInUse, ROOT, TOK_A } from '../service/helpers.mjs';

const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
const { webkit, devices } = require('playwright');
const REG = JSON.parse(readFileSync(new URL('../ports.json', import.meta.url), 'utf8'));
const WEB_PORT = Number(process.env.NOET_WEB_PORT || REG.project_port_blocks.noet.test_web_local);
const APP = path.join(ROOT, 'source-app');
const origin = 'http://127.0.0.1:' + WEB_PORT;
if (await portInUse(WEB_PORT)) { console.error('web port ' + WEB_PORT + ' in use — refusing'); process.exit(2); }
const svc = await startService({ env: { ALLOWED_ORIGINS: origin } });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.css': 'text/css' };
const cfg = readFileSync(new URL('../fixtures/sync-config.js', import.meta.url), 'utf8')
  .replace(/serviceUrl:[^\n]*,/, ("serviceUrl: '" + svc.url + "'") + ',')
  .replace(/relayUrl:\s*'[^']*'/, "relayUrl: 'http://127.0.0.1:9/disabled', testToken: '" + TOK_A + "'");
const web = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, origin).pathname); if (p === '/') p = '/Notes.dc.html';
  const h = { 'Cache-Control': 'no-store' };
  if (p === '/changelog.json') { res.writeHead(200, Object.assign(h, { 'Content-Type': 'application/json' })); return res.end('{}'); }   // What's New: no popup over this harness's library (desk-ui's news: checks own it)
  if (p === '/sync-config.js') { res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.js'] })); return res.end(cfg); }
  const f = path.join(APP, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(APP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404, h); return res.end('nf'); }
  res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' })); res.end(readFileSync(f));
});
await new Promise((r) => web.listen(WEB_PORT, '127.0.0.1', r));

const fails = [];
const check = (ok, what) => { console.log((ok ? 'PASS ' : 'FAIL ') + what); if (!ok) fails.push(what); };
const b = await webkit.launch();
try {
  const ctx = await b.newContext(devices['iPad Pro 11'] || {});
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  await ctx.addInitScript(() => { localStorage.setItem('noet.cloud.on', '1'); });
  const page = await ctx.newPage();
  await page.goto(origin + '/Notes.dc.html');
  for (let i = 0; i < 40; i++) { if (await page.evaluate(() => window.__noetPlatform.web.mode !== 'pending')) break; await page.waitForTimeout(250); }
  await page.evaluate(() => {
    window.__noetPlatform.store.testHooks.inTx = (tx, ops) => {
      if (window.__quotaOn && ops.some((o) => o.t === 'upsertRow' && o.obj && String(o.obj.html || '').length > 20000)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
  });
  const line = () => page.evaluate(() => window.__noetExtras && window.__noetExtras.Cloud.engine ? window.__noetExtras.Cloud.statusLine() : 'no engine');
  let l0 = '';
  for (let i = 0; i < 40 && l0 !== 'up to date'; i++) { await page.waitForTimeout(250); l0 = await line(); }
  check(l0 === 'up to date', 'baseline cloud line is "up to date" before any quota hit (got: ' + l0 + ')');

  await page.evaluate(() => {
    window.__quotaOn = true;
    const app = window.__noetApp;
    let big = ''; const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 200000; i++) big += a[(Math.random() * a.length) | 0];   // incompressible: v1z cannot fit either
    const n = { id: 'nq' + Date.now(), title: 'quota', html: '<p>' + big + '</p>', folder: null, updated: Date.now(), attachments: [] };
    app.setState({ notes: [n].concat(app.state.notes) }, () => app.persist());
  });
  await page.waitForTimeout(1500);
  const st = await page.evaluate(() => ({ state: window.__noetExtras.Cloud.state, err: window.__noetExtras.Cloud.err, toasts: document.body.innerText }));
  const l1 = await line();
  check(st.state === 'err', "Cloud.state === 'err' after the quota failure (got " + st.state + ')');
  check(l1 !== 'up to date' && /out of storage for noet/.test(l1), 'status line reports the storage error (got: ' + l1 + ')');
  check(/out of storage for noet — changes are not being saved locally/.test(st.toasts), 'a toast tells the user in plain words');
  await page.evaluate(() => window.__noetExtras.openPanel('sync'));
  await page.waitForTimeout(300);
  const panel = await page.evaluate(() => ({ cstat: (document.getElementById('__x-cstat') || {}).textContent || '', retry: !!document.getElementById('__x-cretry') }));
  check(/^Syncing — error: This browser is out of storage/.test(panel.cstat), 'Settings › Sync line shows the error (got: ' + panel.cstat.slice(0, 90) + ')');
  check(panel.retry, 'Settings › Sync offers "Retry sync"');
  await page.evaluate(() => window.__noetExtras.UI.closePanel && window.__noetExtras.UI.closePanel());

  // 3. free the quota (drop the big note, save again): the app must RECOVER on its own
  const keep = await page.evaluate(() => window.__noetApp.state.notes.length - 1);
  await page.evaluate(() => {
    window.__quotaOn = false; const app = window.__noetApp;
    app.setState({ notes: app.state.notes.filter((n) => n.title !== 'quota') }, () => app.persist());
  });
  let l2 = '';
  for (let i = 0; i < 80 && l2 !== 'up to date'; i++) { await page.waitForTimeout(250); l2 = await line(); }
  check(l2 === 'up to date', 'recovers to "up to date" after freeing quota (got: ' + l2.slice(0, 80) + ')');
  const s2 = await page.evaluate(async () => ({ state: window.__noetExtras.Cloud.state, se: window.__noetExtras.StoreHealth.err, n: window.__noetApp.state.notes.length,
    stored: await window.__noetPlatform.store.backend.count('notes') }));
  check(!s2.se, 'StoreHealth error cleared after a successful save');
  check(s2.state === 'ok', "Cloud.state back to 'ok' (got " + s2.state + ')');
  check(s2.n === keep && s2.stored === keep, 'notes intact: ' + s2.n + ' in app, ' + s2.stored + ' stored, expected ' + keep);
  await page.evaluate(() => window.__noetExtras.openPanel('sync'));
  await page.waitForTimeout(300);
  const p2 = await page.evaluate(() => ({ cstat: (document.getElementById('__x-cstat') || {}).textContent || '', retry: !!document.getElementById('__x-cretry') }));
  check(p2.cstat === 'Syncing — up to date', 'Settings › Sync line back to "Syncing — up to date" (got: ' + p2.cstat.slice(0, 80) + ')');
  check(!p2.retry, '"Retry sync" gone once healthy');
} finally {
  await b.close(); web.close(); await svc.stop();
}
console.log(fails.length ? 'RESULT FAIL (' + fails.length + ')' : 'RESULT PASS');
process.exit(fails.length ? 1 : 0);
