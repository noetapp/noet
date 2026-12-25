/* Storage stage 2 in REAL engines (storage plan §2.6/§2.7): Playwright WebKit (iPad Pro 11
 * profile) and Chromium running source-app against a throwaway test service (never server),
 * behind the netem proxy, with a library the size of the owner's (tests/web/lib-gen.mjs: 1,570
 * notes, ~10.6 M chars, low-compressibility text). No fakes for IndexedDB: transaction
 * auto-commit and quota behaviour are exactly what differs between engines.
 *
 *   P  personal move (WebKit): a catnotes.v1z library + engine meta with k dirty notes and
 *      d outbox deletes -> IDB rebuilt from the service: counts equal the service's live
 *      counts, no catnotes.* keys, "up to date", exactly k PUT and d DELETE on the wire;
 *      then 1,570 notes load after reload, an edit persists across reload, no quota error.
 *   Q  atomic commit + quota (WebKit, continues P): a pull commit whose transaction is
 *      aborted inside IndexedDB changes neither rows nor cursor; a QuotaExceededError
 *      shows the storage error in Settings within 1 s, never "up to date"; recovery.
 *   O  offline carry (WebKit): the service cut (netem 503) during the move -> the move
 *      completes and carries k + d; with the service back the server rows equal the edits.
 *   W  work copy (WebKit AND Chromium): v1z library, cloud off -> full copy into IDB, old
 *      keys gone, edit survives reload, grown to the owner's size with no quota error, ZERO
 *      requests to the service (R2).
 *   A  work copy extras (Chromium): attachment renders from IndexedDB with no folder
 *      (pixel scan), the no-folder warning, a second tab is read-only, and a REAL quota
 *      (CDP Storage.overrideQuotaForOrigin) surfaces as the storage error.
 *
 *   C  clipboard (Chromium, two browser profiles = two machines, work copies on IndexedDB):
 *      push on one, pull on the other, and back — through a LOCAL twin of host/clipboard.php
 *      (php -S, served same-origin; never the live relay: a push there overwrites the owner's
 *      clipboard). The one real cross-machine check stays the owner's step (storage plan §2.7).
 *
 *   node tests/web/store-idb.mjs            (exit 0 = PASS)     ONLY=P,Q,O,W,A,C to select
 * Needs playwright (resolved from another app's node_modules, as the other web checks). */
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { startService, portInUse, ROOT, TOK_A, USER_A, PROXY_PORT } from '../service/helpers.mjs';
import { startProxy } from '../netem-proxy.mjs';
import { genLibrary, v1z, seedServiceDb } from './lib-gen.mjs';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync } from 'node:fs';

const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
const { webkit, chromium, devices } = require('playwright');
const REG = JSON.parse(readFileSync(new URL('../ports.json', import.meta.url), 'utf8'));
const WEB_PORT = Number(process.env.NOET_WEB_PORT || REG.project_port_blocks.noet.test_web_local);
const APP = path.join(ROOT, 'source-app');
const origin = 'http://127.0.0.1:' + WEB_PORT;
const ONLY = (process.env.ONLY || 'P,Q,O,W,A,C').split(',');
// the local clipboard-relay twin (php -S) — registry port noet.test_service_alt, local only
const RELAY_PORT = Number(process.env.NOET_RELAY_PORT || REG.project_port_blocks.noet.test_service_alt);
if (await portInUse(WEB_PORT)) { console.error('web port ' + WEB_PORT + ' in use — refusing'); process.exit(2); }

const fails = [];
const check = (ok, what) => { console.log((ok ? 'PASS ' : 'FAIL ') + what); if (!ok) fails.push(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const lib = genLibrary();
lib.notes.push({ id: 'clipboard', title: '⇄ Clipboard', html: '<p>clip</p>', folder: null, updated: 1_758_000_000_500, attachments: [] });
/* P/Q/O can run on a REAL server snapshot (tests/fixtures/server-snapshot.sh, read-only copy):
   NOET_SNAPSHOT=<path> — otherwise on the synthetic library */
const SNAP = process.env.NOET_SNAPSHOT || '';
const plib = SNAP ? snapshotLib(SNAP) : lib;
function snapshotLib(p) {
  const db = new DatabaseSync(p, { readOnly: true });
  const notes = db.prepare('SELECT id,rev,updated,title,html,folder,attachments,fontSize,archived,icon,favorite FROM notes WHERE deleted=0 ORDER BY updated DESC').all()
    .map((r) => ({ id: r.id, title: r.title || '', html: r.html || '', folder: r.folder, updated: Number(r.updated), attachments: (() => { try { return JSON.parse(r.attachments || '[]'); } catch (e) { return []; } })(),
      fontSize: r.fontSize, archived: !!r.archived, icon: r.icon, favorite: !!r.favorite, _rev: Number(r.rev) }));
  const folders = db.prepare('SELECT id,rev,name,parent,favorite FROM folders WHERE deleted=0').all().map((r) => ({ id: r.id, name: r.name || '', parent: r.parent || null, favorite: !!r.favorite, _rev: Number(r.rev) }));
  const rev = Number(db.prepare("SELECT v FROM kv WHERE k='rev'").get().v);
  db.close();
  const revs = { notes: {}, folders: {} };
  for (const n of notes) { revs.notes[n.id] = n._rev; delete n._rev; }
  for (const f of folders) { revs.folders[f.id] = f._rev; delete f._rev; }
  return { notes, folders, chars: notes.reduce((a, n) => a + n.html.length, 0), deflateRatio: 0, rv: { rev, revs } };
}
if (SNAP) console.log('P/Q/O on the server snapshot ' + path.basename(SNAP) + ': ' + plib.notes.length + ' live notes, ' + plib.chars + ' chars');
if (plib.notes.slice(0, 1002).some((n, i) => [10, 11, 12, 20, 500, 1000, 1001, 1002].includes(i) && n.id === 'clipboard')) throw new Error('test ids collide with the clipboard note');
const PID = { e: [10, 11, 12].map((i) => plib.notes[i].id), d: [1000, 1001].map((i) => plib.notes[i].id), u: plib.notes[1002].id, p: plib.notes[500].id, q: plib.notes[20].id };
console.log('library: ' + lib.notes.length + ' notes, ' + lib.chars + ' chars html, deflate ratio ' + lib.deflateRatio.toFixed(2) + ' (' + (Date.now() - t0) + ' ms)');
const folderSig = (f) => String(f.name || '') + '|' + (f.parent || '') + '|' + (f.favorite ? 1 : 0);

/* ------------------------------------------------------------- web server ---- */
let cfgMode = { serviceUrl: 'http://127.0.0.1:9/none', token: true, relay: false };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.css': 'text/css' };
const cfgSrc = readFileSync(new URL('../fixtures/sync-config.js', import.meta.url), 'utf8');
const web = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, origin).pathname); if (p === '/') p = '/Notes.dc.html';
  const h = { 'Cache-Control': 'no-store' };
  if (p === '/changelog.json') { res.writeHead(200, Object.assign(h, { 'Content-Type': 'application/json' })); return res.end('{}'); }   // What's New: no popup over this harness's library (desk-ui's news: checks own it)
  if (p === '/clipboard.php') {   // same-origin pass-through to the php twin (the real relay's CORS allow-list is prod-only)
    const up = http.request({ host: '127.0.0.1', port: RELAY_PORT, method: req.method, path: req.url, headers: Object.assign({}, req.headers, { host: '127.0.0.1:' + RELAY_PORT }) }, (ur) => { res.writeHead(ur.statusCode, ur.headers); ur.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end('{"ok":false,"error":"relay twin down"}'); });
    return req.pipe(up);
  }
  if (p === '/blank') { res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.html'] })); return res.end('<!doctype html><title>blank</title>'); }
  if (p === '/sync-config.js') {
    const c = cfgSrc.replace(/serviceUrl:[^\n]*,/, ("serviceUrl: '" + cfgMode.serviceUrl + "'") + ',')
      .replace(/relayUrl:\s*'[^']*'/, "relayUrl: '" + (cfgMode.relay ? origin + '/clipboard.php' : 'http://127.0.0.1:9/disabled') + "'" + (cfgMode.token ? ", testToken: '" + TOK_A + "'" : ''));
    res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.js'] })); return res.end(c);
  }
  const f = path.join(APP, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(APP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404, h); return res.end('nf'); }
  res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' })); res.end(readFileSync(f));
});
await new Promise((r) => web.listen(WEB_PORT, '127.0.0.1', r));

/* ---------------------------------------------------------------- helpers ---- */
async function newRig(onSnapshot) {
  let rv = null;
  const svc = await startService({ env: { ALLOWED_ORIGINS: origin }, seed: (dir) => {
    if (onSnapshot && SNAP) { copyFileSync(SNAP, path.join(dir, 'noet.db')); rv = plib.rv; }
    else rv = seedServiceDb(dir, USER_A, lib);
  } });
  const proxy = await startProxy({ port: PROXY_PORT, target: svc.url });
  return { svc, proxy, rv, async stop() { await proxy.stop(); await svc.stop(); } };
}
async function svcLive(svc) {
  const r = await fetch(svc.url + '/sync?since=0', { headers: { Authorization: 'Bearer ' + TOK_A } });
  const j = await r.json();
  return { notes: j.notes.filter((n) => !n.deleted), folders: j.folders.filter((f) => !f.deleted), rev: j.rev };
}
const wire = (proxy) => proxy.log.filter((e) => !e.url.startsWith('/__netem'));
async function seedLocal(page, entries) {
  await page.goto(origin + '/blank');
  const err = await page.evaluate((e) => {
    localStorage.clear();
    try { for (const k of Object.keys(e)) localStorage.setItem(k, e[k]); return ''; } catch (x) { return x.name + ': ' + x.message; }
  }, entries);
  if (err) throw new Error('could not seed localStorage: ' + err);
}
const statusLine = (page) => page.evaluate(() => (window.__noetExtras && window.__noetExtras.Cloud.engine) ? window.__noetExtras.Cloud.statusLine() : 'no engine');
async function waitFor(page, fn, arg, ms, what) {
  const end = Date.now() + ms;
  let v;
  for (;;) {
    v = await page.evaluate(fn, arg).catch((e) => ({ __err: String(e) }));
    if (v && v !== false && !v.__err) return v;
    if (Date.now() > end) { console.log('  (timeout waiting for ' + what + '; last: ' + JSON.stringify(v).slice(0, 200) + ')'); return null; }
    await sleep(250);
  }
}
const appReady = (n) => window.__noetApp && window.__noetApp.state && window.__noetApp.state.notes.length >= n && window.__noetPlatform.web.mode !== 'pending';
const lsKeys = (page) => page.evaluate(() => Object.keys(localStorage));
const LEGACY = ['catnotes.v1', 'catnotes.v1z', 'bearlike.notes.v2', 'noet.cloud.shadow', 'noet.cloud.outbox', 'noet.cloud.rev2', 'noet.cloud.pushed', 'noet.cloud.pushedF'];
const idbCounts = (page) => page.evaluate(async () => {
  const B = window.__noetPlatform.store.backend;
  return { notes: await B.count('notes'), folders: await B.count('folders'), outbox: await B.count('outbox'), cursor: (await B.get('kv', 'cursor') || {}).v || null };
});
function watchConsole(page, sink) {
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || /QuotaExceeded|noet-store/.test(t)) sink.push(m.type() + ': ' + t.slice(0, 300)); });
  page.on('pageerror', (e) => sink.push('pageerror: ' + e.message));
}

/* the personal device's localStorage before the move: `sub` notes of the library as last
   synced (shadows = server revs), 3 of them edited locally, 1 created locally, 2 deleted
   locally (outbox), cursor = the service rev */
function personalLocal(rv) {
  const sub = plib.notes.slice(0, 400);
  const clip = plib.notes.find((n) => n.id === 'clipboard');
  if (clip && !sub.includes(clip)) sub.push(clip);
  const shadows = {}, fsh = {};
  for (const n of sub) shadows[n.id] = { rev: rv.revs.notes[n.id], updated: n.updated };
  // QA D1: deleted locally, still shadowed, NOT yet in the outbox — must delete, not resurrect
  shadows[PID.u] = { rev: rv.revs.notes[PID.u], updated: plib.notes[1002].updated };
  for (const f of plib.folders) fsh[f.id] = { rev: rv.revs.folders[f.id], sig: folderSig(f) };
  const edited = PID.e;
  const notes = sub.map((n) => (edited.includes(n.id) ? Object.assign({}, n, { html: n.html + '<p>LOCAL EDIT ' + n.id + '</p>', updated: n.updated + 5000 }) : n));
  notes.unshift({ id: 'local-new', title: 'made offline', html: '<p>brand new</p>', folder: null, updated: 1_759_000_000_000, attachments: [] });
  const outbox = PID.d.map((id) => ({ kind: 'deleteNote', target: id, baseRev: rv.revs.notes[id], at: 1 }));
  const state = { notes, folders: plib.folders, activeId: PID.e[0], tabs: [PID.e[0]], flavor: 'latte' };
  return {
    entries: {
      'catnotes.v1z': v1z(state),
      'noet.cloud.shadow': JSON.stringify({ n: shadows, f: fsh, p: {}, c: [] }),
      'noet.cloud.outbox': JSON.stringify(outbox), 'noet.cloud.rev2': String(rv.rev),
      'noet.cloud.pushed': '{}', 'noet.cloud.pushedF': '{}', 'noet.cloud.on': '1'
    },
    edited, k: edited.length + 1, d: outbox.length + 1, carriedNotes: edited.length + 1 + (clip ? 1 : 0), expectLive: plib.notes.length + 1 - 3
  };
}

/* ======================================================= P + Q (WebKit) ==== */
async function scenarioPQ() {
  const rig = await newRig(true);
  cfgMode = { serviceUrl: rig.proxy.url, token: true };
  const b = await webkit.launch();
  const logs = [];
  try {
    const ctx = await b.newContext(devices['iPad Pro 11'] || {});
    await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
    const page = await ctx.newPage();
    watchConsole(page, logs);
    const L = personalLocal(rig.rv);
    await seedLocal(page, L.entries);
    console.log('P: seeded catnotes.v1z = ' + L.entries['catnotes.v1z'].length + ' chars + engine meta');
    rig.proxy.log.length = 0;
    const tBoot = Date.now();
    await page.goto(origin + '/Notes.dc.html');
    let line = '';
    for (let i = 0; i < 480 && line !== 'up to date'; i++) { await sleep(250); line = await statusLine(page); }
    console.log('P: synced in ' + (Date.now() - tBoot) + ' ms');
    check(line === 'up to date', 'P1 personal move ends "up to date" (got: ' + line + ')');
    const mv = await page.evaluate(() => window.__noetPlatform.web.migration);
    check(mv && mv.path === 'personal' && mv.carried.notes === L.carriedNotes && mv.carried.ops === L.d,
      'P2 the move carried only the unsynced notes (+clipboard) and the outbox: ' + JSON.stringify(mv && mv.carried));
    const keys = await lsKeys(page);
    check(!keys.some((k) => LEGACY.includes(k)), 'P3 no catnotes.* / legacy engine keys left (' + keys.filter((k) => LEGACY.includes(k)).join(',') + ')');
    const live = await svcLive(rig.svc);
    const ic = await idbCounts(page);
    check(ic.notes === live.notes.length && live.notes.length === L.expectLive, 'P4 IDB notes == service live notes: ' + ic.notes + ' vs ' + live.notes.length + ' (expected ' + L.expectLive + ')');
    check(ic.folders === live.folders.length, 'P5 IDB folders == service live folders: ' + ic.folders + ' vs ' + live.folders.length);
    const w = wire(rig.proxy);
    const puts = w.filter((e) => e.method === 'PUT' && e.url.startsWith('/note')).length;
    const dels = w.filter((e) => e.method === 'DELETE' && e.url.startsWith('/note')).length;
    check(puts === L.k && dels === L.d, 'P6 exactly k=' + L.k + ' PUT /note and d=' + L.d + ' DELETE /note on the wire (got ' + puts + ' / ' + dels + ')');
    const E0 = live.notes.find((n) => n.id === PID.e[0]);
    check(!!E0 && E0.html.endsWith('<p>LOCAL EDIT ' + PID.e[0] + '</p>'), 'P7 a carried edit reached the service');
    check(live.notes.some((n) => n.id === 'local-new') && !live.notes.some((n) => PID.d.includes(n.id) || n.id === PID.u), 'P8 the new note pushed, the deleted notes stayed deleted');
    // reload: 1,570 notes load from IndexedDB, an edit persists
    await page.evaluate((id) => { const a = window.__noetApp; a.setState({ notes: a.state.notes.map((n) => (n.id === id ? Object.assign({}, n, { title: 'EDITED-P', updated: Date.now() }) : n)) }, () => a.persist()); }, PID.p);
    await sleep(1500);
    const tRe = Date.now();
    await page.reload();
    const ready = await waitFor(page, appReady, L.expectLive, 30000, 'reload');
    console.log('P: reload to a usable list in ' + (Date.now() - tRe) + ' ms');
    const after = await page.evaluate((id) => ({ n: window.__noetApp.state.notes.length, t: (window.__noetApp.state.notes.find((x) => x.id === id) || {}).title, mode: window.__noetPlatform.web.mode, se: window.__noetExtras.StoreHealth.err }), PID.p);
    check(ready && after.n === L.expectLive && after.mode === 'idb', 'P9 after reload all ' + after.n + ' notes load from IndexedDB');
    check(after.t === 'EDITED-P', 'P10 the edit persisted across reload');
    let l2 = '';
    for (let i = 0; i < 80 && l2 !== 'up to date'; i++) { await sleep(250); l2 = await statusLine(page); }
    check(l2 === 'up to date' && !after.se, 'P11 back to "up to date", no store error (got: ' + l2 + ')');
    check(!logs.some((l) => /QuotaExceeded/.test(l)), 'P12 no quota error anywhere in the console');
    const liveNow = await svcLive(rig.svc);
    check((liveNow.notes.find((n) => n.id === PID.p) || {}).title === 'EDITED-P', 'P13 the edit synced to the service');

    if (ONLY.includes('Q')) await scenarioQ(page, rig);
  } finally {
    if (logs.length) console.log('  console (P/Q): ' + logs.slice(0, 12).join('\n    '));
    await b.close(); await rig.stop();
  }
}

async function scenarioQ(page, rig) {
  // a server-side edit arrives; its pull commit is ABORTED inside the IndexedDB transaction
  const QID = PID.q;
  const cur = (await svcLive(rig.svc)).notes.find((n) => n.id === QID);
  const r = await fetch(rig.svc.url + '/note', { method: 'PUT', headers: { Authorization: 'Bearer ' + TOK_A, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: QID, updated: Date.now(), title: 'SERVER-Q', html: '<p>from elsewhere</p>', folder: null, attachments: [], baseRev: cur.rev }) });
  check(r.ok, 'Q0 a second device edits ' + QID + ' on the service');
  const before = await page.evaluate(async (id) => { const B = window.__noetPlatform.store.backend; return { cursor: (await B.get('kv', 'cursor')).v, t: (await B.get('notes', id)).obj.title }; }, QID);
  await page.evaluate(() => {
    window.__abortSeen = 0;
    window.__noetPlatform.store.testHooks.inTx = (tx, ops) => { if (ops.some((o) => o.t === 'kvPut' && o.k === 'cursor')) { window.__abortSeen++; tx.abort(); } };
    window.__noetExtras.Cloud.engine.kick('manual');
  });
  const ab = await waitFor(page, () => window.__abortSeen > 0 && window.__noetExtras.Cloud.state === 'err', null, 15000, 'aborted commit');
  const mid = await page.evaluate(async (id) => { const B = window.__noetPlatform.store.backend; return { cursor: (await B.get('kv', 'cursor')).v, t: (await B.get('notes', id)).obj.title }; }, QID);
  check(!!ab && mid.cursor === before.cursor && mid.t === before.t, 'Q1 an aborted pull commit changed neither the cursor (' + mid.cursor + ') nor the row (' + mid.t + ')');
  check((await statusLine(page)) !== 'up to date', 'Q2 an aborted commit is never "up to date"');
  // quota: the transaction fails with a QuotaExceededError
  await page.evaluate(() => {
    window.__noetPlatform.store.testHooks.inTx = (tx, ops) => { if (ops.some((o) => o.t === 'kvPut' && o.k === 'cursor')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
    window.__noetExtras.StoreHealth.err = ''; window.__noetExtras.Cloud.retry();
  });
  const tq = Date.now();
  const seen = await waitFor(page, () => /out of storage for noet/.test(window.__noetExtras.Cloud.statusLine()), null, 5000, 'quota status');
  const dt = Date.now() - tq;
  await page.evaluate(() => window.__noetExtras.openPanel('sync'));
  await sleep(200);
  const cstat = await page.evaluate(() => (document.getElementById('__x-cstat') || {}).textContent || '');
  check(!!seen && /out of storage/.test(cstat), 'Q3 QuotaExceededError -> Settings shows "' + cstat.slice(0, 70) + '…" (' + dt + ' ms after the retry)');
  check(await page.evaluate(() => window.__noetExtras.Cloud.state === 'err'), "Q4 Cloud.state === 'err' on a quota failure");
  await page.evaluate(() => window.__noetExtras.UI.closePanel());
  // recovery
  await page.evaluate(() => { window.__noetPlatform.store.testHooks.inTx = null; window.__noetExtras.Cloud.retry(); });
  let l = '';
  for (let i = 0; i < 80 && l !== 'up to date'; i++) { await sleep(250); l = await statusLine(page); }
  const fin = await page.evaluate(async (id) => (await window.__noetPlatform.store.backend.get('notes', id)).obj.title, QID);
  check(l === 'up to date' && fin === 'SERVER-Q', 'Q5 recovers: "up to date" and the remote edit applied (' + l + ', ' + fin + ')');
}

/* ============================================================ O (WebKit) ==== */
async function scenarioO() {
  const rig = await newRig(true);
  cfgMode = { serviceUrl: rig.proxy.url, token: true };
  const b = await webkit.launch();
  try {
    const ctx = await b.newContext(devices['iPad Pro 11'] || {});
    await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
    const page = await ctx.newPage();
    const L = personalLocal(rig.rv);
    await seedLocal(page, L.entries);
    await rig.proxy.set({ mode: '503' });
    await page.goto(origin + '/Notes.dc.html');
    const mv = await waitFor(page, () => window.__noetPlatform.web.migration, null, 20000, 'move');
    check(!!mv && mv.path === 'personal' && mv.carried.notes === L.carriedNotes && mv.carried.ops === L.d, 'O1 with the service cut the move completes and carries k+d: ' + JSON.stringify(mv && mv.carried));
    const ic = await idbCounts(page);
    check(ic.notes === L.carriedNotes && ic.outbox === L.d, 'O2 IndexedDB holds the carried notes and delete ops (' + ic.notes + ' notes, ' + ic.outbox + ' ops)');
    check(!(await lsKeys(page)).some((k) => LEGACY.includes(k)), 'O3 old keys removed');
    await sleep(1500);
    check((await statusLine(page)) !== 'up to date', 'O4 not "up to date" while the service is cut');
    await rig.proxy.set({ mode: 'pass' });
    await page.evaluate(() => window.__noetExtras.Cloud.engine.kick('online'));
    let line = '';
    for (let i = 0; i < 480 && line !== 'up to date'; i++) { await sleep(250); line = await statusLine(page); }
    const live = await svcLive(rig.svc);
    const ok = L.edited.every((id) => { const n = live.notes.find((x) => x.id === id); return n && n.html.endsWith('<p>LOCAL EDIT ' + id + '</p>'); });
    check(line === 'up to date' && ok, 'O5 service back: the server rows equal the local edits (' + line + ')');
    check(live.notes.some((n) => n.id === 'local-new') && !live.notes.some((n) => PID.d.includes(n.id) || n.id === PID.u), 'O6 the new note landed and the deletes applied');
    const ic2 = await idbCounts(page);
    check(ic2.notes === live.notes.length, 'O7 IDB rebuilt to the service live count (' + ic2.notes + ' vs ' + live.notes.length + ')');
  } finally { await b.close(); await rig.stop(); }
}

/* ================================================= W (WebKit + Chromium) ==== */
async function scenarioW(engineName) {
  const rig = await newRig();
  cfgMode = { serviceUrl: rig.proxy.url, token: false };      // the work copy: never signed in
  const eng = engineName === 'webkit' ? webkit : chromium;
  const b = await eng.launch();
  const logs = [];
  const tag = 'W-' + engineName;
  try {
    const ctx = await b.newContext(engineName === 'webkit' ? (devices['iPad Pro 11'] || {}) : {});
    await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
    const page = await ctx.newPage();
    watchConsole(page, logs);
    const sub = lib.notes.slice(0, 300);
    const state = { notes: sub, folders: lib.folders, activeId: 'L5', tabs: ['L5'], flavor: 'mocha' };
    await seedLocal(page, { 'catnotes.v1z': v1z(state), 'catnotes.v1': JSON.stringify({ notes: [{ id: 'stale', title: 'stale', html: '', updated: 1 }] }) });
    rig.proxy.log.length = 0;
    await page.goto(origin + '/Notes.dc.html');
    const ready = await waitFor(page, appReady, 300, 30000, 'work boot');
    const mv = await page.evaluate(() => window.__noetPlatform.web.migration);
    check(!!ready && mv && mv.path === 'copy' && mv.carried.notes === 300, tag + '1 work copy: the whole v1z library copied into IndexedDB (' + JSON.stringify(mv && mv.carried) + ')');
    check(!(await lsKeys(page)).some((k) => LEGACY.includes(k)), tag + '2 old keys removed');
    const n0 = await page.evaluate(() => window.__noetApp.state.notes.map((n) => n.id));
    check(!n0.includes('stale') && n0.includes('L0') && n0.includes('L299'), tag + '3 v1z (not the stale plain copy) was the truth');
    // edit -> reload -> survives
    await page.evaluate(() => { const a = window.__noetApp; a.setState({ notes: a.state.notes.map((n) => (n.id === 'L7' ? Object.assign({}, n, { html: '<p>WORK EDIT</p>', updated: Date.now() }) : n)) }, () => a.persist()); });
    await sleep(1200);
    await page.reload();
    await waitFor(page, appReady, 300, 30000, 'reload');
    const e = await page.evaluate(() => (window.__noetApp.state.notes.find((n) => n.id === 'L7') || {}).html);
    check(e === '<p>WORK EDIT</p>', tag + '4 the edit survived a reload');
    // grow to the owner's size — the old ~5 MB localStorage ceiling does not apply any more
    const rest = lib.notes.slice(300, lib.notes.length - 1);
    for (let i = 0; i < rest.length; i += 300) {
      await page.evaluate((chunk) => { const a = window.__noetApp; a.setState({ notes: a.state.notes.concat(chunk) }, () => a.persist()); }, rest.slice(i, i + 300));
      await sleep(400);
    }
    await sleep(2500);
    const g = await page.evaluate(() => ({ se: window.__noetExtras.StoreHealth.err, st: window.__noetExtras.Cloud.state }));
    check(!g.se, tag + '5 a ' + lib.notes.length + '-note / 10.6 M-char library saved with no store error (' + (g.se || 'ok') + ')');
    await page.reload();
    const full = await waitFor(page, appReady, lib.notes.length - 1, 60000, 'full reload');
    const cnt = await page.evaluate(() => window.__noetApp.state.notes.length);
    const est = await page.evaluate(() => window.__noetPlatform.web.estimate());
    check(!!full && cnt >= lib.notes.length - 1, tag + '6 after reload the full library loads from IndexedDB (' + cnt + ' notes; origin usage ' + Math.round((est.usage || 0) / 1048576) + ' MB, persisted=' + est.persisted + ')');
    check(!logs.some((l) => /QuotaExceeded/.test(l)), tag + '7 no quota error in the console');
    await page.evaluate(() => window.__noetExtras.openPanel('folder'));
    await sleep(600);
    const panel = await page.evaluate(() => ({ store: (document.getElementById('__x-fstore') || {}).textContent || '' }));
    check(/IndexedDB/.test(panel.store) && /used/.test(panel.store), tag + '8 storage panel shows IndexedDB usage (' + panel.store.slice(0, 90) + ')');
    check(wire(rig.proxy).length === 0, tag + '9 R2: ZERO requests to the service from the signed-out work copy (' + wire(rig.proxy).length + ')');
  } finally {
    if (logs.length) console.log('  console (' + tag + '): ' + logs.slice(0, 8).join('\n    '));
    await b.close(); await rig.stop();
  }
}

/* ======================================================= A (Chromium) ==== */
async function scenarioA() {
  const rig = await newRig();
  cfgMode = { serviceUrl: rig.proxy.url, token: false };
  const b = await chromium.launch();
  const logs = [];
  try {
    const ctx = await b.newContext();
    await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
    const page = await ctx.newPage();
    watchConsole(page, logs);
    await seedLocal(page, { 'catnotes.v1': JSON.stringify({ notes: lib.notes.slice(0, 50), folders: lib.folders, activeId: 'L3', tabs: ['L3'] }) });
    await page.goto(origin + '/Notes.dc.html');
    await waitFor(page, appReady, 50, 30000, 'boot');
    const fs = await page.evaluate(() => window.__noetExtras.FS.status);
    check(fs !== 'ok', 'A0 no storage folder connected (FS.status=' + fs + ')');
    await sleep(3500);
    const offer = await page.evaluate(() => [...document.querySelectorAll('#__x-offer')].map((e) => e.textContent));
    check(offer.length === 1 && /Keep a backup on this computer/.test(offer[0]) && !/these notes are gone/.test(await page.evaluate(() => document.body.innerText)), 'A1 one calm boot card offers a backup folder when none is connected (' + offer.length + ')');
    await page.evaluate(() => window.__noetExtras.openPanel('folder'));
    await sleep(400);
    const warn = await page.evaluate(() => { const el = document.getElementById('__x-fwarn'); return el ? { t: el.textContent, c: getComputedStyle(el).color } : null; });
    check(!!warn && /No folder connected/.test(warn.t), 'A2 the storage panel carries the peach no-folder warning (' + (warn && warn.c) + ')');
    await page.evaluate(() => window.__noetExtras.UI.closePanel());
    // attachment: stored in IndexedDB (no folder), renders after reload
    await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 64; c.height = 48;
      const g = c.getContext('2d'); g.fillStyle = '#e64553'; g.fillRect(0, 0, 64, 48); g.fillStyle = '#1e66f5'; g.fillRect(16, 12, 32, 24);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const file = new File([blob], 'red-blue.png', { type: 'image/png' });
      document.getElementById('ed').focus();
      await window.__noetExtras.Attach.insertInline(file);
    });
    await sleep(1500);
    const meta = await page.evaluate(() => { const n = window.__noetApp.state.notes.find((x) => x.id === 'L3'); return (n.attachments || []).map((a) => ({ local: a.local, name: a.name })); });
    check(meta.length === 1 && meta[0].local === true, 'A3 the attachment was stored locally without a folder (meta.local=' + (meta[0] && meta[0].local) + ')');
    await page.reload();
    await waitFor(page, appReady, 50, 30000, 'reload');
    const px = await waitFor(page, async () => {
      const img = document.querySelector('#ed img[data-noet-att]');
      if (!img || !img.src || !img.complete || !img.naturalWidth) return false;
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let painted = 0, blue = 0;
      for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 0) painted++; if (d[i + 2] > 200 && d[i] < 80) blue++; }
      return { painted, blue, src: img.src.slice(0, 5) };
    }, null, 15000, 'inline image');
    check(!!px && px.painted === 64 * 48 && px.blue === 32 * 24 && px.src === 'blob:', 'A4 after reload the image renders from IndexedDB, folder disconnected (pixel scan: ' + JSON.stringify(px) + ')');
    // second tab: read-only
    const page2 = await ctx.newPage();
    await page2.goto(origin + '/Notes.dc.html');
    await waitFor(page2, appReady, 50, 30000, 'tab 2');
    const ro = await page2.evaluate(() => ({ ro: window.__noetPlatform.web.readOnly, banner: (document.getElementById('__x-rotab') || {}).textContent || '', ce: (document.getElementById('ed') || {}).getAttribute && document.getElementById('ed').getAttribute('contenteditable') }));
    check(ro.ro === true && /open in another tab/.test(ro.banner) && ro.ce === 'false', 'A5 a second tab opens READ-ONLY with a banner (' + JSON.stringify(ro).slice(0, 120) + ')');
    await page2.evaluate(() => { const a = window.__noetApp; a.setState({ notes: a.state.notes.map((n) => (n.id === 'L4' ? Object.assign({}, n, { title: 'FROM-TAB-2', updated: Date.now() }) : n)) }, () => a.persist()); });
    await sleep(800);
    const t2 = await page2.evaluate(() => document.body.innerText);
    const stored = await page.evaluate(async () => (await window.__noetPlatform.store.backend.get('notes', 'L4')).obj.title);
    check(/read-only/.test(t2) && stored !== 'FROM-TAB-2', 'A6 a write in the read-only tab is refused and said so; the store is untouched');
    await page2.close();
    // REAL quota (Chromium). Chromium fixes an origin's quota when its storage is first
    // used, so the cap goes on a FRESH context before the app ever opens IndexedDB: 4 MB,
    // a small library, then one big note that cannot fit.
    const qctx = await b.newContext();
    await qctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
    const qp = await qctx.newPage();
    watchConsole(qp, logs);
    const cdp = await qctx.newCDPSession(qp);
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 4_000_000 });
    await seedLocal(qp, { 'catnotes.v1': JSON.stringify({ notes: lib.notes.slice(40, 60), folders: [] }) });
    await qp.goto(origin + '/Notes.dc.html');
    await waitFor(qp, appReady, 20, 30000, 'quota boot');
    const u0 = await qp.evaluate(() => window.__noetExtras.StoreHealth.err);
    check(!u0, 'A7a the small library fits under the 4 MB cap (' + (u0 || 'ok') + ')');
    await qp.evaluate(() => {
      let big = ''; const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
      for (let i = 0; i < 3_000_000; i++) big += a[(Math.random() * a.length) | 0];
      const app = window.__noetApp;
      app.setState({ notes: [{ id: 'bigq', title: 'quota', html: '<p>' + big + '</p>', folder: null, updated: Date.now(), attachments: [] }].concat(app.state.notes) }, () => app.persist());
    });
    const q = await waitFor(qp, () => window.__noetExtras.StoreHealth.err, null, 8000, 'quota');
    const qs = await qp.evaluate(() => ({ st: window.__noetExtras.Cloud.state, body: document.body.innerText }));
    check(!!q && /out of storage for noet/.test(q) && qs.st === 'err', 'A7 a REAL QuotaExceededError (CDP quota) -> Cloud.state err + "' + String(q).slice(0, 60) + '…"');
    check(/out of storage for noet — changes are not being saved locally/.test(qs.body), 'A8 the user is told in plain words (toast)');
    await qp.evaluate(() => { const app = window.__noetApp; app.setState({ notes: app.state.notes.filter((n) => n.id !== 'bigq') }, () => app.persist()); });
    const clr = await waitFor(qp, () => !window.__noetExtras.StoreHealth.err, null, 10000, 'recovery');
    const kept = await qp.evaluate(async () => ({ n: await window.__noetPlatform.store.backend.count('notes'), big: !!(await window.__noetPlatform.store.backend.get('notes', 'bigq')) }));
    check(!!clr && !kept.big && kept.n >= 20, 'A9 recovers once the big note is gone: error cleared, library intact (' + JSON.stringify(kept) + ')');
    await cdp.detach();
  } finally {
    if (logs.length) console.log('  console (A): ' + logs.slice(0, 8).join('\n    '));
    await b.close(); await rig.stop();
  }
}

/* ================================================ C (Chromium, relay twin) ==== */
async function scenarioC() {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  if (await portInUse(RELAY_PORT)) throw new Error('relay twin port ' + RELAY_PORT + ' in use');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-relay-'));
  const TOKEN = 'relay-twin-' + Math.random().toString(36).slice(2);
  writeFileSync(path.join(dir, 'clipboard.php'), readFileSync(path.join(ROOT, 'host', 'clipboard.php'), 'utf8').replace('{{TOKEN}}', TOKEN));
  const php = spawn('php', ['-S', '127.0.0.1:' + RELAY_PORT, '-t', dir], { stdio: 'ignore' });
  await sleep(600);
  cfgMode = { serviceUrl: 'http://127.0.0.1:9/none', token: false, relay: true };
  const b = await chromium.launch();
  try {
    const mk = async (name) => {
      const ctx = await b.newContext();
      await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
      const page = await ctx.newPage();
      await seedLocal(page, { 'catnotes.v1': JSON.stringify({ notes: lib.notes.slice(0, 20).map((n) => Object.assign({}, n, { id: name + n.id })), folders: [] }), 'noet.sync.cfg': JSON.stringify({ token: TOKEN, pass: 'twin-pass' }) });
      await page.goto(origin + '/Notes.dc.html');
      await waitFor(page, appReady, 20, 30000, name + ' boot');
      await waitFor(page, () => window.__noetApp.state.notes.some((n) => n.id === 'clipboard'), null, 10000, name + ' clipboard note');
      return page;
    };
    const m1 = await mk('A'), m2 = await mk('B');
    const put = (page, html) => page.evaluate(async (h) => {
      const a = window.__noetApp;
      await new Promise((r) => a.setState({ notes: a.state.notes.map((n) => (n.id === 'clipboard' ? Object.assign({}, n, { html: h, updated: Date.now() }) : n)) }, r));
      a.persist();
      await new Promise((r) => setTimeout(r, 600));
      await window.__noetExtras.Sync.push();
      return window.__noetExtras.Sync.state;
    }, html);
    const get = (page) => page.evaluate(async () => {
      await window.__noetExtras.Sync.pull();
      const inApp = (window.__noetApp.state.notes.find((n) => n.id === 'clipboard') || {}).html;
      const stored = ((await window.__noetPlatform.store.backend.get('notes', 'clipboard')) || { obj: {} }).obj.html;
      return { inApp, stored, mode: window.__noetPlatform.web.mode };
    });
    check((await put(m1, '<p>CLIP-FROM-A</p>')) === 'ok', 'C1 machine A pushes its clipboard note to the relay twin');
    const g2 = await get(m2);
    check(g2.inApp === '<p>CLIP-FROM-A</p>' && g2.stored === '<p>CLIP-FROM-A</p>' && g2.mode === 'idb', 'C2 machine B pulls it — in the app AND stored in IndexedDB (' + JSON.stringify(g2).slice(0, 120) + ')');
    await sleep(1100);
    check((await put(m2, '<p>CLIP-FROM-B</p>')) === 'ok', 'C3 machine B pushes back');
    const g1 = await get(m1);
    check(g1.inApp === '<p>CLIP-FROM-B</p>' && g1.stored === '<p>CLIP-FROM-B</p>', 'C4 machine A pulls it (' + JSON.stringify(g1).slice(0, 120) + ')');
  } finally { await b.close(); php.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); }
}

try {
  if (ONLY.includes('C')) await scenarioC();
  if (ONLY.includes('P') || ONLY.includes('Q')) await scenarioPQ();
  if (ONLY.includes('O')) await scenarioO();
  if (ONLY.includes('W')) { await scenarioW('webkit'); await scenarioW('chromium'); }
  if (ONLY.includes('A')) await scenarioA();
} catch (e) {
  console.error('HARNESS ERROR', e); fails.push('harness: ' + e.message);
} finally { web.close(); }
console.log(fails.length ? 'RESULT FAIL (' + fails.length + ')' : 'RESULT PASS');
process.exit(fails.length ? 1 : 0);
