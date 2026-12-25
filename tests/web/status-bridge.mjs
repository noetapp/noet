/* Web check for the extras status bridge (Option D plan §4.6): real WebKit (Playwright)
 * running source-app against a throwaway test service. The bridge is the ONE snapshot every
 * status string in the new UI is built from, so it has to be true on both copies.
 *   S1-S6   cloud off: copy 'local', exact shape, JSON round-trip, cloud.line is
 *           Cloud.statusLine() verbatim, two calls with no change are equal
 *   S7-S9   a real typed edit lands in the store and the store fields say so; a failed
 *           write (the store's in-transaction quota hook) turns store.ok false with the
 *           reason, and a good write clears it
 *   S10-S11 no render storm: across a quiet second, with notify() and UI.render() hammered,
 *           the bridge asks the app for ZERO re-renders and the app does not render
 *   S12-S16 cloud switched on through the real toggle: the bridge DOES ask for a re-render,
 *           copy becomes 'cloud', the line reaches "up to date" and equals both
 *           Cloud.statusLine() and the Settings > Sync panel text
 *   S17     toasts sit at var(--tk-toast-bottom): 120px on the desk (noet-desk.css lifts them over the
 *           sheet's gutter and docked bar; extras' own default, 52px, is the phone's), an override wins
 * Never touches server or the clipboard relay.   node tests/web/status-bridge.mjs   (exit 0 = PASS) */
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { startService, portInUse, ROOT, TOK_A } from '../service/helpers.mjs';

const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
const { webkit } = require('playwright');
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
let ran = 0;
const check = (ok, what) => { ran++; console.log((ok ? 'PASS ' : 'FAIL ') + what); if (!ok) fails.push(what); };
const b = await webkit.launch();
try {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  const page = await ctx.newPage();
  await page.goto(origin + '/Notes.dc.html');
  for (let i = 0; i < 40; i++) { if (await page.evaluate(() => window.__noetPlatform.web.mode !== 'pending' && !!window.__noetApp && !!window.__noetExtras)) break; await page.waitForTimeout(250); }
  await page.waitForTimeout(1500);   // boot settles (folder probe, store estimate, clipboard note)

  // count what the bridge asks of the app (setState with an EMPTY patch) and real renders
  await page.evaluate(() => {
    const app = window.__noetApp;
    window.__sb = { bridge: 0, renders: 0 };
    const set = app.setState;
    app.setState = function (patch, cb) {
      if (patch && typeof patch === 'object' && !Object.keys(patch).length) window.__sb.bridge++;
      return set.call(this, patch, cb);
    };
    const rv = app.renderVals;
    app.renderVals = function () { window.__sb.renders++; return rv.apply(this, arguments); };
  });
  const status = () => page.evaluate(() => window.__noetExtras.status());
  const counts = () => page.evaluate(() => Object.assign({}, window.__sb));

  // ---- cloud off ----
  const s0 = await status();
  console.log('SNAPSHOT local ' + JSON.stringify(s0));
  check(s0.copy === 'local', "S1 copy is 'local' with cloud off (got " + s0.copy + ')');
  const shape = (o) => Object.keys(o).sort().join(',');
  check(shape(s0) === 'clip,cloud,copy,folder,store' && shape(s0.store) === 'bytes,err,mode,ok,readOnly' && shape(s0.cloud) === 'account,line,signedIn' &&
    shape(s0.clip) === 'msg,on,pending,state,updated' && shape(s0.folder) === 'mode,native,status', 'S2 snapshot has exactly the plan §4.6 fields (+ clip.pending, Option D phase 5: a push is waiting)');
  check(s0.clip.pending === false && s0.clip.state === 'off', 'S2b no relay set up: clip is off with no pending push (' + JSON.stringify(s0.clip) + ')');
  const rt = await page.evaluate(() => {
    const s = window.__noetExtras.status();
    const bad = [];
    const walk = (v, p) => {
      if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) return;
      if (typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) { bad.push(p + ':' + typeof v); return; }
      for (const k of Object.keys(v)) walk(v[k], p + '.' + k);
    };
    walk(s, 's');
    const again = JSON.parse(JSON.stringify(s));
    const eq = (a, c) => (a && typeof a === 'object') ? Object.keys(a).length === Object.keys(c).length && Object.keys(a).every((k) => eq(a[k], c[k])) : a === c;
    return { bad, same: eq(s, again) };
  });
  check(rt.bad.length === 0 && rt.same, 'S3 snapshot is plain data and survives a JSON round-trip (non-plain: ' + (rt.bad.join(' ') || 'none') + ')');
  const pair = await page.evaluate(() => { const X = window.__noetExtras; return { line: X.status().cloud.line, real: X.Cloud.statusLine(), a: JSON.stringify(X.status()), c: JSON.stringify(X.status()) }; });
  check(pair.line === pair.real && pair.real.length > 0, 'S4 cloud.line is Cloud.statusLine() verbatim with cloud off (status: "' + pair.line + '", Cloud: "' + pair.real + '")');
  check(pair.a === pair.c, 'S5 two consecutive status() calls with no state change are equal');
  check(s0.store.ok === true && s0.store.err === '' && s0.store.mode === 'idb' && s0.store.readOnly === false && s0.clip.on === false && s0.clip.state === 'off' && s0.folder.native === false,
    'S6 local copy reads: store ok in IndexedDB, clipboard relay off, not native (mode ' + s0.store.mode + ', clip ' + s0.clip.state + ')');

  // ---- a real edit, then a failed write, then recovery ----
  const MARK = 'bridge-edit-' + Date.now();
  await page.click('#ed');
  await page.keyboard.type(' ' + MARK);
  let stored = false;
  for (let i = 0; i < 40 && !stored; i++) {
    await page.waitForTimeout(250);
    stored = await page.evaluate(async (m) => { const s = await window.__noetExtras.readStateFull(); return !!s && (s.notes || []).some((n) => String(n.html || '').includes(m)); }, MARK);
  }
  const s1 = await status();
  check(stored && s1.store.ok === true && s1.store.err === '' && s1.store.mode === 'idb', 'S7 after a real typed edit the text is in the store and store reads ok (stored=' + stored + ', ok=' + s1.store.ok + ')');

  await page.evaluate(() => {
    window.__noetPlatform.store.testHooks.inTx = (tx, ops) => {
      if (window.__quotaOn && ops.some((o) => o.t === 'upsertRow' && o.obj && String(o.obj.html || '').length > 20000)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
    window.__quotaOn = true;
    const app = window.__noetApp;
    let big = ''; const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 200000; i++) big += a[(Math.random() * a.length) | 0];
    const n = { id: 'nq' + Date.now(), title: 'quota', html: '<p>' + big + '</p>', folder: null, updated: Date.now(), attachments: [] };
    app.setState({ notes: [n].concat(app.state.notes) }, () => app.persist());
  });
  await page.waitForTimeout(1500);
  const s2 = await status();
  const he = await page.evaluate(() => window.__noetExtras.StoreHealth.err);
  check(s2.store.ok === false && /out of storage for noet/.test(s2.store.err) && s2.store.err === he, 'S8 a failed write shows in the snapshot: ok=false with the reason (got: ' + String(s2.store.err).slice(0, 60) + ')');
  await page.evaluate(() => {
    window.__quotaOn = false; const app = window.__noetApp;
    app.setState({ notes: app.state.notes.filter((n) => n.title !== 'quota') }, () => app.persist());
  });
  // dropping a note that never reached the store is a no-op write, which reports nothing;
  // the reason clears on the next write that actually stores something
  await page.click('#ed');
  await page.keyboard.type(' again');
  let s3 = await status();
  for (let i = 0; i < 40 && !s3.store.ok; i++) { await page.waitForTimeout(250); s3 = await status(); }
  check(s3.store.ok === true && s3.store.err === '', 'S9 the next good write clears it: ok=true, no reason');

  // ---- no render storm ----
  await page.waitForTimeout(1500);   // let the error toast / recovery renders drain
  const q0 = await counts();
  await page.evaluate(async () => {
    const X = window.__noetExtras;
    for (let i = 0; i < 40; i++) { X.notifyStatus(); X.UI.render(); X.SyncStatus.render(); X.status(); await new Promise((r) => setTimeout(r, 25)); }
  });
  await page.waitForTimeout(300);
  const q1 = await counts();
  check(q1.bridge - q0.bridge === 0, 'S10 quiet second: notify()/UI.render() x40 with no state change asks for 0 re-renders (got ' + (q1.bridge - q0.bridge) + ')');
  check(q1.renders - q0.renders === 0, 'S11 quiet second: the app did not render (got ' + (q1.renders - q0.renders) + ' renders)');

  // ---- cloud on, through the real toggle ----
  await page.evaluate(() => window.__noetExtras.Cloud.setEnabled(true));
  let s4 = await status();
  for (let i = 0; i < 60 && s4.cloud.line !== 'up to date'; i++) { await page.waitForTimeout(250); s4 = await status(); }
  const q2 = await counts();
  console.log('SNAPSHOT cloud ' + JSON.stringify(s4));
  check(q2.bridge - q1.bridge >= 1 && q2.renders - q1.renders >= 1, 'S12 a real state change DOES ask the app to re-render (bridge ' + (q2.bridge - q1.bridge) + ', renders ' + (q2.renders - q1.renders) + ')');
  check(s4.copy === 'cloud', "S13 copy is 'cloud' once cloud sync is on (got " + s4.copy + ')');
  check(s4.cloud.signedIn === true && s4.cloud.account === 'test-token', 'S14 cloud.signedIn/account come from the session (account "' + s4.cloud.account + '")');
  const p4 = await page.evaluate(() => { const X = window.__noetExtras; return { line: X.status().cloud.line, real: X.Cloud.statusLine() }; });
  check(s4.cloud.line === 'up to date' && p4.line === p4.real, 'S15 cloud.line reaches "up to date" and is Cloud.statusLine() verbatim (status: "' + p4.line + '", Cloud: "' + p4.real + '")');
  await page.evaluate(() => window.__noetExtras.openPanel('sync'));
  await page.waitForTimeout(300);
  const panel = await page.evaluate(() => ({ cstat: (document.getElementById('__x-cstat') || {}).textContent || '', line: window.__noetExtras.status().cloud.line }));
  check(panel.cstat === 'Syncing — ' + panel.line, 'S16 the Settings › Sync panel text matches the snapshot (panel: "' + panel.cstat + '")');
  await page.evaluate(() => window.__noetExtras.UI.closePanel && window.__noetExtras.UI.closePanel());

  // ---- toast offset is a custom property ----
  const tb = await page.evaluate(() => {
    const t = document.getElementById('__x-toasts');
    const a = getComputedStyle(t).bottom;
    document.documentElement.style.setProperty('--tk-toast-bottom', '77px');
    const c = getComputedStyle(t).bottom;
    document.documentElement.style.removeProperty('--tk-toast-bottom');
    return { a, c, chip: !!document.getElementById('__x-chip') };
  });
  // the floating #__x-chip was retired in Option D phase 5 (its actions live on the Clipboard's sheet)
  check(tb.a === '120px' && tb.c === '77px' && !tb.chip, 'S17 toasts sit above the gutter on the desk (120px) and follow --tk-toast-bottom (desk ' + tb.a + ', overridden ' + tb.c + '); no #__x-chip');
} finally {
  await b.close(); web.close(); await svc.stop();
}
check(ran === 18, 'S18 all 18 checks ran (ran ' + ran + ')');
console.log(fails.length ? 'RESULT FAIL (' + fails.length + ')' : 'RESULT PASS');
process.exit(fails.length ? 1 : 0);
