/* Desk UI harness (Option D plan §6.3, track C): the standing gate every UI phase runs.
 * Real engines (Playwright Chromium + WebKit) drive source-app from an own static server,
 * with REAL input only — page.mouse / page.touchscreen / page.keyboard. No dispatchEvent,
 * no element.click(): synthetic events have missed two real bugs here (AGENTS.md).
 *
 * Nothing live is touched: sync-config.js is rewritten in flight to dead loopback URLs,
 * every request that is not this server is answered locally (an empty body) and listed,
 * and service workers are blocked so a reload always reads the files on disk.
 *
 *   node tests/web/desk-ui.mjs                       all checks, both engines (exit 0 = PASS)
 *   node tests/web/desk-ui.mjs "phone: open note, back, drawer"     one check (repeatable)
 *   node tests/web/desk-ui.mjs --list                the check names
 *   ENGINES=chromium node tests/web/desk-ui.mjs      one engine (default chromium,webkit)
 *   NOET_APP_DIR=/tmp/copy node tests/web/desk-ui.mjs "…"   run against a COPY of source-app
 *                                                    (tests/web/mutate-desk-ui.sh does this)
 *   DESK_DEBUG=1                                     print what each page looked like
 *
 * Exit codes: 0 every selected check passed and the count is right; 1 a check FAILED;
 * 2 the HARNESS could not run (port busy, engine missing, unknown check name, wrong
 * count). A mutation script must treat only "FAIL" lines as a kill, never exit 2.
 *
 * The count is asserted: "checks run: N (expected N)". A runner that ran nothing fails.
 * EXPECTED_CHECKS is a hard-coded number — when you add a check, raise it by hand.
 *
 * ---- adding a check (later phases) -------------------------------------------------
 * Append to CHECKS: { name, run: async (t) => { … } }. `t` gives you:
 *   t.open({ width, height, touch, seed })  -> page with the seeded library booted
 *   t.click(page, sel) / t.tap(page, sel) / t.box(page, sel)      real pointer input
 *   t.expect(cond, 'what must hold')        throws = the check FAILS with that text
 *   t.waitFor(page, fn, arg, 'what', ms) / t.state(page) / t.reload(page)
 * Then add its mutation to tests/web/mutate-desk-ui.sh and watch it get KILLED.
 *
 * Phase 1 (frame, sidebar, icon rail) added: rail: fold survives reload · rail: auto-folds at
 * 1180 · rail: search focus unfolds the rail · rail: drop on a folder files the note ·
 * rail: folder rows rename, menu, reorder · paint: sidebar icons draw, colours are the
 * mockups' (reads PIXELS from a screenshot) · status: ledger follows the copy (the plan's "cloud copy never shows work wording"; it starts
 * its own throwaway local service, so it needs the registered test_service port free).
 *
 * Phase 2 (the note index) added: index: groups cover every note once · index: sort flips group
 * order · index: row contract and path tags · index: snippet blocks are separated · index: drag
 * a row to a folder still files it · paint: index rows take the selection tokens.
 *
 * Phase 3 (the stage) added: sheet: tabs join the sheet and switch notes · sheet: More menu
 * reaches every per-note action · sheet: slash menu opens at the caret when scrolled · sheet:
 * colour popover opens in the sheet · sheet: word count counts across blocks · sheet: per-note
 * zoom persists · sheet: editor is never remounted by UI state · gutter: status follows the
 * copy (starts its own throwaway service, like the status: check, and switches sync on and off
 * through Settings' own button) · paint: stage icons draw, desk and sheet take the tokens.
 *
 * Phase 4 (the selection bubble) added: bubble: appears on mouse selection · bubble: editor DOM
 * untouched · bubble: bold changes saved html · bubble: no render on selection move (a render
 * counter on renderVals) · bubble: flips below near the top and stays in the sheet · bubble: hides
 * while dragging, on Esc, on collapse · touch: dock, not float (a hasTouch context: coarse pointer)
 * · bubble: every bar action is reachable without a selection · bubble: colour popover anchors to
 * the bubble · paint: the bubble draws and takes the bubble tokens. Selections are REAL mouse drags
 * (dragSelect); wait for bubbleAt, never for data-open alone (a drag can end inside one frame).
 *
 * Phase 5 (the ⇄ Clipboard) added: clipboard: card pinned above the day groups and opens the note
 * · clipboard: tab is first and cannot be closed · clipboard: tray hides on first keystroke ·
 * clipboard: dropping a file on the tray attaches it · clipboard: Clear reachable and empties it ·
 * clipboard: never claims sync when not set up · clipboard: state line follows the relay (runs a
 * php twin of host/clipboard.php on the registered test_service_alt port, reached same-origin
 * through /clipboard.php; never the live relay) · clipboard: chip retired, every chip action
 * reachable · clipboard: phone card, eyebrow and Clear at 390. The Clipboard is NOT a
 * .tk-listitem any more: the seeded library lists six rows, and the card sits above them.
 *
 * Phase 6 (the Settings dialog) added: settings: every control works and persists · theme:
 * accent restored per theme after reload · settings: slider moves text size · settings: theme
 * cards are the real palettes (reads PIXELS: each card's rail / index / sheet / accent) ·
 * settings: notes-live map follows the copy (starts its own throwaway service, like status:, and
 * switches sync on and off through the dialog's own link to the sync panel) · settings: every old
 * setting is reachable · settings: Esc, close and scrim close it; focus is trapped and returns ·
 * settings: phone sheet at 390 · paint: settings dialog draws and takes its tokens. Every plan
 * §6.3 check now exists. An extras panel opened over Settings is the top layer: Esc closes it
 * alone (gutter: status follows the copy presses Esc twice).
 *
 * Phase 7 (the extras layer, the context menus, the light-theme audit) added: panels: each extras
 * panel opens, takes the tokens and closes (reads PIXELS: paper, title ink, primary chip, the
 * viewer's head and desk) · panels: phone panels at 390 keep 44px targets · light: no raw accent
 * text on light themes (a computed-style walk of every visible text element on every surface, its
 * colour composited on the background it lands on) · toasts: sit above the gutter (and centred
 * on the sheet) · menus: context and folder menus speak the menu language.
 *
 * QA fixes (2026-10-01, FAIL-1..7) added: data: new note right after typing keeps the text (and
 * @390) · clipboard: plain paste stores plain text · slash: Cycle theme is found by every theme
 * name · sheet: More has Text colour… · sheet: open tab stays in view on resize · sheet: docked bar
 * never exceeds the sheet · gutter: status opens the ledger's details.
 *
 * Keyboard (2026-10-07) added: find: ⌘F finds in the note, not the all-notes search · find: re-runs on
 * edit and on note change · find: ⌘F works on the phone layout · keys: ⌘⇧F and / focus the all-notes
 * search · keys: e on a focused row archives that row, j/k move · keys: e typed in the note inserts
 * text, archives nothing · keys: e archives and w closes the open note when not typing.
 *
 * What's New (2026-11-02) added: news: a fresh install records the version and shows no popup ·
 * news: an existing library sees the newest release once · news: two unseen releases are both
 * shown, newest first · news: Settings lists every release, features and fixes apart · news: a
 * missing or broken changelog never blocks boot · news: phone sheet at 390. The server answers
 * /changelog.json with `newsBody` (a fixture), and with "{}" (no changelog the app can read: no
 * popup, nothing stored) for every other check, whose seeds record no version.
 *
 * 2026-09-30 added: settings: Import takes two .md files at once (the import input's `multiple`
 * is bound, `multiple="{{ true }}"`: a bare boolean attribute reaches React as "" = false).
 * Needs playwright (resolved from another app's node_modules, read-only, as the other web checks). */
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { portInUse, startService, ROOT, TOK_A, USER_A } from '../service/helpers.mjs';

const EXPECTED_CHECKS = 133;   // hard-coded on purpose: never derive it from CHECKS.length

const die = (msg) => { console.error('HARNESS ERROR: ' + msg); console.log('RESULT ERROR'); process.exit(2); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEBUG = !!process.env.DESK_DEBUG;

/* ------------------------------------------------------------------ setup ---- */
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
let pw;
try { pw = require('playwright'); } catch (e) { die('playwright not resolvable from another app (' + e.message + ')'); }
const REG = JSON.parse(readFileSync(process.env.PORT_REGISTRY || new URL('../ports.json', import.meta.url), 'utf8'));
const BLOCK = REG.project_port_blocks.noet;
const APP = path.resolve(process.env.NOET_APP_DIR || path.join(ROOT, 'source-app'));
if (!existsSync(path.join(APP, 'Notes.dc.html'))) die('no Notes.dc.html in ' + APP);

/* the registered local web ports, in order; other harnesses (store-idb, quota-status, the
   rig) share the first one, so fall through to the compact-check ports when it is busy */
async function pickPort() {
  if (process.env.NOET_WEB_PORT) {
    const p = Number(process.env.NOET_WEB_PORT);
    if (await portInUse(p)) die('web port ' + p + ' (NOET_WEB_PORT) in use');
    return p;
  }
  for (const k of ['test_web_local', 'test_web_compact', 'test_web_compact_base']) {
    const p = Number(BLOCK[k]);
    if (p && !(await portInUse(p))) return p;
  }
  die('every registered noet web test port is in use (test_web_local, test_web_compact, test_web_compact_base)');
}
const WEB_PORT = await pickPort();
const origin = 'http://127.0.0.1:' + WEB_PORT;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };
/* A check that needs a CLOUD copy sets this to a throwaway local test service
   ({ url, token }); sync-config.js then points at it with the static test token (honoured on
   loopback only) and its URL is the one non-origin address pages may reach. Null = every
   other check: the service URL is a dead port. Never server, never the relay. */
let cloudSvc = null;
/* A check that needs a CLIPBOARD RELAY sets this to a php twin of host/clipboard.php
   (startRelayTwin: a temp dir, a throwaway token, the registered test_service_alt port). Pages
   reach it same-origin as /clipboard.php (the real relay's CORS allow-list is prod-only), and
   sync-config.js points relayUrl there. Null = the relay URL is a dead port. Never noet.online. */
let relayTwin = null;
let aiRig = null;
/* `update:` check — appended to the served sw.js, so changing it is a new deploy's worker */
let swBump = '';
/* `news:` checks — what /changelog.json answers: null = "{}" (unreadable: the app shows no popup
   and stores nothing, so the other checks' libraries never meet one), a string or object = that
   body, { status: N } = that HTTP status, { drop: true } = the connection is cut (offline: fetch rejects) */
let newsBody = null;
const web = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, origin).pathname); if (p === '/') p = '/Notes.dc.html';
  const h = { 'Cache-Control': 'no-store' };
  if (p === '/sw.js' && swBump) { res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.js'] })); return res.end(readFileSync(path.join(APP, 'sw.js'), 'utf8') + '\n// deploy ' + swBump + '\n'); }
  if (p === '/clipboard.php') {
    if (!relayTwin) { res.writeHead(502, h); return res.end('{"ok":false,"error":"no relay twin"}'); }
    const up = http.request({ host: '127.0.0.1', port: relayTwin.port, method: req.method, path: req.url, headers: Object.assign({}, req.headers, { host: '127.0.0.1:' + relayTwin.port }) }, (ur) => { res.writeHead(ur.statusCode, ur.headers); ur.pipe(res); });
    up.on('error', () => { res.writeHead(502, h); res.end('{"ok":false,"error":"relay twin down"}'); });
    return req.pipe(up);
  }
  if (p === '/changelog.json') {
    if (newsBody && newsBody.drop) return req.socket.destroy();
    if (newsBody && newsBody.status) { res.writeHead(newsBody.status, h); return res.end('nf'); }
    res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.json'] }));
    return res.end(newsBody == null ? '{}' : typeof newsBody === 'string' ? newsBody : JSON.stringify(newsBody));
  }
  if (p === '/blank') { res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.html'] })); return res.end('<!doctype html><title>blank</title>'); }
  if (p === '/sync-config.js') {   // never the real service, relay or auth bridge
    const c = readFileSync(new URL('../fixtures/sync-config.js', import.meta.url), 'utf8')
      .replace(/serviceUrl:[^\n]*,/, (cloudSvc ? "serviceUrl: '" + cloudSvc.url + "', testToken: '" + cloudSvc.token + "'" : "serviceUrl: 'http://127.0.0.1:9/none'") + ',')
      .replace(/relayUrl:\s*'[^']*'/, "relayUrl: '" + (relayTwin ? origin + '/clipboard.php' : 'http://127.0.0.1:9/disabled') + "'")
      .replace(/authBridge:\s*'[^']*'/, "authBridge: 'http://127.0.0.1:9/nobridge'");
    res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.js'] })); return res.end(c + '\nwindow.__NOET_SYNC_CONFIG.aiRelayUrl = ' + JSON.stringify(aiRig ? aiRig.proxy : origin + '/no-ai') + ';');
  }
  const f = path.join(APP, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(APP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404, h); return res.end('nf'); }
  res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' })); res.end(readFileSync(f));
});
await new Promise((r) => web.listen(WEB_PORT, '127.0.0.1', r));

/* the php twin of the clipboard relay (as tests/web/store-idb.mjs runs it): host/clipboard.php
   with a throwaway token in a temp dir, `php -S` on the registered test_service_alt port. It is
   stopped by its own PID and its dir removed. */
const RELAY_PORT = Number(process.env.NOET_RELAY_PORT || REG.project_port_blocks.noet.test_service_alt);
async function startRelayTwin() {
  if (await portInUse(RELAY_PORT)) throw new Error('the relay twin port ' + RELAY_PORT + ' (noet.test_service_alt) is in use');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-relay-'));
  const token = 'desk-relay-' + Math.random().toString(36).slice(2);
  writeFileSync(path.join(dir, 'clipboard.php'), readFileSync(path.join(ROOT, 'host', 'clipboard.php'), 'utf8').replace('{{TOKEN}}', token));
  const php = spawn('php', ['-S', '127.0.0.1:' + RELAY_PORT, '-t', dir], { stdio: 'ignore' });
  for (let i = 0; i < 50 && !(await portInUse(RELAY_PORT)); i++) await sleep(100);
  if (!(await portInUse(RELAY_PORT))) { php.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); throw new Error('php -S did not start on ' + RELAY_PORT); }
  /* what the relay holds, read the way the app reads it (a GET, never a write) */
  const meta = () => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: RELAY_PORT, path: '/clipboard.php?action=meta', headers: { 'X-Noet-Token': token } }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve(null); } }); }).on('error', () => resolve(null));
  });
  return { port: RELAY_PORT, token, meta, stop: async () => { php.kill('SIGKILL'); await sleep(200); rmSync(dir, { recursive: true, force: true }); } };
}

/* The stub provider's model list: unsorted, one name that is markup (it must render as text),
   one name-only search target, and one id with a control character that must be dropped. */
const AI_STUB_MODELS = [{ id: 'zeta/claude-like', name: 'Zeta Claude' }, { id: 'alpha/gpt-x', name: 'Alpha GPT' },
  { id: 'beta/glm-4', name: '<img src=x onerror="window.__pwned=1">' }, { id: 'gamma/mini' }, { id: 'delta/x1', name: 'Fast Thinker' },
  { id: 'bad\u0001id' }];
const AI_STUB_IDS = ['alpha/gpt-x', 'beta/glm-4', 'delta/x1', 'gamma/mini', 'zeta/claude-like'];

/* Actual browser CORS and PHP decryption over registered local ports. */
async function startAiRig() {
  const upPort = Number(BLOCK.test_ai_upstream), proxyPort = Number(BLOCK.test_ai_proxy);
  if (await portInUse(upPort) || await portInUse(proxyPort)) throw new Error('AI rig ports in use');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-ai-'));
  const aiKey = Buffer.alloc(32, 17).toString('base64url'), seen = [];
  const up = 'http://127.0.0.1:' + upPort, proxy = 'http://127.0.0.1:' + proxyPort + '/ai-proxy.php';
  writeFileSync(path.join(dir, 'key.php'), "<?php return '" + aiKey + "';");
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/nocors')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url.split('?')[0].endsWith('/models')) {
        // the provider's model list (Browse models). A name carries markup: it must stay text.
        seen.push({ url: req.url, method: 'GET', body: null, headers: req.headers });
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ object: 'list', data: AI_STUB_MODELS }));
      }
      seen.push({ url: req.url, body: JSON.parse(body), headers: req.headers });
      res.setHeader('Content-Type', 'application/json');
      // a cleanup reply must keep the note's words (checkCleanup holds a summary), so it repeats them
      const content = req.url.startsWith('/clean') ? '# Cleaned note\n\nBODY-d1-marker plain text of note one. This is the cleaned note with all the original content preserved.\n\n## Queries for enrichment\nquery: test search' : 'stub says OK';
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise((r) => server.listen(upPort, '127.0.0.1', r));
  const php = spawn('php', ['-S', '127.0.0.1:' + proxyPort, '-t', path.join(ROOT, 'host')], {
    stdio: 'ignore', env: { ...process.env, NOET_AI_KEY_FILE: path.join(dir, 'key.php'), NOET_AI_NONCE_DIR: path.join(dir, 'nonces'), NOET_AI_TEST_UPSTREAM_ORIGIN: up, NOET_AI_TEST_ORIGIN: origin,
      // A wrong-URL mutation must fail closed locally, never reach the real provider.
      NOET_AI_TEST_DNS: JSON.stringify({ 'api.z.ai': ['127.0.0.1'] }) }
  });
  for (let i = 0; i < 50 && !(await portInUse(proxyPort)); i++) await sleep(100);
  if (!(await portInUse(proxyPort))) { php.kill('SIGKILL'); await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }); throw new Error('AI php twin did not start'); }
  return { up, proxy, aiKey, seen, stop: async () => { const done = new Promise((r) => php.once('exit', r)); php.kill('SIGKILL'); await done; await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }); } };
}
async function withAiRig(fn) { aiRig = await startAiRig(); try { await fn(aiRig); } finally { await aiRig.stop(); aiRig = null; } }
async function openAi(t, page) {
  await openSettings(t, page);
  await t.click(page, '.dk-setai .dk-setlink');
  await t.waitFor(page, () => !!document.querySelector('#__x-aiurl'), null, 'AI panel');
}
async function typeAi(t, page, id, value) {
  await t.click(page, '#__x-' + id);
  await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace'); await page.keyboard.type(value); await page.keyboard.press('Tab');
}
async function aiTest(t, page) {
  await t.click(page, '#__x-aitest');
  return t.waitFor(page, () => { const s = document.querySelector('#__x-aistat').textContent; return /^(OK:|failed:)/.test(s) && s; }, null, 'Test result');
}

/* ------------------------------------------------------------- the library ---- */
/* Six notes with unique titles, a body marker per note (so a row's snippet is provably
   ITS snippet) and a folder on four of them (so the meta line is provably the meta line),
   plus the Clipboard note every real library has. It is SEEDED, not left for the extras
   layer to add ~400ms after boot: that late insert made the row count a race (6 or 7
   depending on how fast a check ran). Its `updated` is 0, so it is always the last row. */
const WORDS = ['one', 'two', 'three', 'four', 'five', 'six'];
const FOLDER_OF = ['fa', 'fb', null, 'fa', 'fb', null];
const FOLDER_NAME = { fa: 'Alpha', fb: 'Beta' };
const TITLES = WORDS.map((w) => 'Desk note ' + w);          // newest first = d1 … d6
const BODY = (i) => 'BODY-d' + (i + 1) + '-marker';
const CLIP_TITLE = '⇄ Clipboard';
/* the find-in-note note (keyboard checks, 2026-10-07): "apple" five times — once split by <b>, once
   upper case and before a <br>, once inside <i>, once far down (.find-last) — and "e pie" once */
const FIND_HTML = '<p>Alpha apple, <b>app</b>le pie.</p><p>APPLE<br>sauce</p><ul><li>pine<i>apple</i></li></ul>'
  + '<p>filler line of text</p>'.repeat(90) + '<p class="find-last">the last apple</p>';
function seedState() {
  const base = Date.now() - 86400000;
  return {
    folders: [{ id: 'fa', name: 'Alpha', favorite: true }, { id: 'fb', name: 'Beta' }],
    notes: WORDS.map((w, i) => ({ id: 'd' + (i + 1), title: TITLES[i], html: '<p>' + BODY(i) + ' plain text of note ' + w + '.</p>', folder: FOLDER_OF[i], updated: base - i * 3600000 }))
      .concat([{ id: 'clipboard', title: CLIP_TITLE, html: '', folder: null, updated: 0, attachments: [] }]),
    activeId: 'd1', tabs: ['d1'], flavor: 'mocha'
  };
}

/* The index's day groups (phase 2): notes on fixed LOCAL days (the browser runs in this
   machine's time zone). Two notes 90 seconds apart across midnight are two days; g7 and g8 are
   the same calendar day a year apart, adjacent in the sort — a group key without the year puts
   them together. g5..g8 are written out as literal labels in the check. */
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const GDATE = (() => {
  const t0 = startOfToday();
  const back = (n, h, m) => { const d = new Date(t0); d.setDate(d.getDate() - n); d.setHours(h, m, 0, 0); return d.getTime(); };
  return { g1: t0 + 60000, g2: t0 + 30000, g3: back(1, 23, 59), g4: back(10, 12, 0),
    g5: new Date(2021, 2, 4, 0, 10).getTime(), g6: new Date(2021, 2, 3, 23, 30).getTime(),
    g7: new Date(2021, 2, 3, 10, 0).getTime(), g8: new Date(2020, 2, 3, 10, 0).getTime() };
})();
const WDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* the label of a day that is neither today nor yesterday: "Tuesday, Sep 8", year added when it
   is not this year (plan G5) — this file's own formatting, not the app's */
const dayLabelFor = (ts) => { const d = new Date(ts); return WDAY[d.getDay()] + ', ' + MON[d.getMonth()] + ' ' + d.getDate() + (d.getFullYear() !== new Date().getFullYear() ? ', ' + d.getFullYear() : ''); };
function groupSeed() {
  const s = seedState(), body = { g1: 'shared', g6: 'shared', g8: 'shared' };
  s.notes = Object.keys(GDATE).map((id) => ({ id, title: 'Group note ' + id, html: '<p>BODY-' + id + ' ' + (body[id] || 'plain') + ' text.</p>', folder: null, updated: GDATE[id] }))
    .concat([{ id: 'clipboard', title: CLIP_TITLE, html: '', folder: null, updated: 0, attachments: [] }]);
  s.activeId = 'g3'; s.tabs = ['g3'];
  return s;
}

/* ----------------------------------------------------------------- toolkit ---- */
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844, touch: true };
const appReady = () => !!(window.__noetApp && window.__noetApp.state && window.__noetApp.state.notes.length >= 7
  && window.__noetPlatform && window.__noetPlatform.web.mode !== 'pending' && document.querySelector('#ed')
  && !!document.querySelector('#ed').dataset.tkNote);   // rendered and the editor loaded — deliberately NOT keyed on a list hook a check is about to assert

function makeToolkit(run) {   // run = { engine, browser, sink, external, contexts, pages }
  const t = {
    engine: run.engine,
    expect(cond, what) { if (!cond) throw new Error(what); },
    async waitFor(page, fn, arg, what, ms = 8000) {
      const end = Date.now() + ms; let v;
      for (;;) {
        v = await page.evaluate(fn, arg).catch((e) => ({ __err: String(e) }));
        if (v && !v.__err) return v;
        if (Date.now() > end) throw new Error('timed out waiting for ' + what + ' (last: ' + JSON.stringify(v).slice(0, 160) + ')');
        await sleep(100);
      }
    },
    /* a context at the given size with the seeded library booted */
    async open({ width, height, touch = false, seed = seedState(), ls = null, files = false, pageOrigin = origin, sw = false, init = null, ready = appReady } = DESK) {
      // service workers stay blocked except for the check that is about them (`update:`)
      const opts = { viewport: { width, height }, hasTouch: touch, serviceWorkers: sw ? 'allow' : 'block' };
      let ctx;
      if (files && run.engine === 'webkit') {
        /* a check that STORES a file: WebKit's ephemeral contexts cannot put a Blob into IndexedDB
           ("Error preparing Blob/File data to be stored in object store" — the app then refuses the
           file, as it would on a real machine with no storage), so those get a persistent profile
           in a temp dir, removed when the context closes. Chromium's ephemeral context stores Blobs. */
        const ud = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-wk-'));
        ctx = await pw.webkit.launchPersistentContext(ud, opts);
        const close = ctx.close.bind(ctx);
        ctx.close = async () => { await close(); rmSync(ud, { recursive: true, force: true }); };
      } else ctx = await run.browser.newContext(opts);
      run.contexts.push(ctx);
      await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
      if (init) await ctx.addInitScript(init);   // runs before any page script (the noet://open checks stub Capacitor.Plugins.App)
      const svcUrl = cloudSvc ? cloudSvc.url : null;
      /* only network URLs are answered locally. blob: and data: are the page's own memory:
         WebKit routes blob: fetches too, and stubbing those made the sync engine read an
         empty body for its own compressed payloads ("error: HTTP 200"). */
      await ctx.route((u) => /^https?:/i.test(String(u)) && !String(u).startsWith(origin + '/') && !(svcUrl && String(u).startsWith(svcUrl)) && !(aiRig && [aiRig.up, aiRig.proxy].some((v) => String(u).startsWith(v))), async (route) => {
        const u = route.request().url();
        if (pageOrigin !== origin && u.startsWith(pageOrigin + '/')) {
          const res = await fetch(origin + new URL(u).pathname);
          let body = Buffer.from(await res.arrayBuffer());
          // the work copy is config (your deployment's sync-config.js: workCopy: true). The rig serves the personal
          // base for every page origin, so a work origin gets the same flag appended here.
          if (new URL(u).pathname === '/sync-config.js' && /^https:\/\/(www\.)?noet\.online$/.test(pageOrigin)) body = Buffer.concat([body, Buffer.from('\nwindow.__NOET_SYNC_CONFIG.workCopy = true;\n')]);
          return route.fulfill({ status: res.status, contentType: res.headers.get('content-type'), body });
        }
        run.external.add(new URL(u).host);
        route.fulfill({ status: 200, contentType: /\.css|\/css/.test(u) ? 'text/css' : 'text/plain', body: '' });
      });
      const page = await ctx.newPage();
      run.pages++;
      page.on('console', (m) => run.sink.push({ type: m.type(), text: m.text().slice(0, 300) }));
        await page.goto(pageOrigin + '/blank');
      // seed: null = a new install (nothing saved: the app seeds its starter notes; pass a `ready`)
      await page.evaluate(({ s, extra }) => { localStorage.clear(); if (s) localStorage.setItem('catnotes.v1', JSON.stringify(s)); for (const k of Object.keys(extra || {})) localStorage.setItem(k, extra[k]); }, { s: seed, extra: ls });
      await page.goto(pageOrigin + '/Notes.dc.html');
      await t.waitFor(page, ready, null, 'app boot', 25000);
      if (width <= 700) await t.waitFor(page, () => document.documentElement.classList.contains('tk-compact') && window.__noetApp.state.compact === true, null, 'compact layout on');
      if (DEBUG) console.log('  [debug ' + run.engine + ' ' + width + '] ' + JSON.stringify(await page.evaluate(() => ({
        cls: document.documentElement.className, pane: document.documentElement.dataset.tkPane,
        notes: window.__noetApp.state.notes.map((n) => n.id), xids: Array.from(document.querySelectorAll('[id^="__x"]')).map((e) => e.id),
        row: (document.querySelector('.tk-listitem') || document.body).outerHTML.replace(/ style(-hover)?="[^"]*"/g, '').slice(0, 500),
        tabs: document.querySelector('.tk-tabs').outerHTML.replace(/ style(-hover)?="[^"]*"/g, '').slice(0, 500) }))));
      return page;
    },
    /* the on-screen box of a hook, or a failure naming it */
    async box(page, sel, what) {
      const loc = typeof sel === 'string' ? page.locator(sel).first() : sel;
      const name = what || (typeof sel === 'string' ? sel : 'element');
      if (!(await loc.count())) throw new Error(name + ' is not in the DOM');
      await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      const b = await loc.boundingBox();
      if (!b || b.width < 1 || b.height < 1) throw new Error(name + ' has no on-screen box (hidden)');
      return b;
    },
    async click(page, sel, what) { const b = await t.box(page, sel, what); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); },
    async tap(page, sel, what) { const b = await t.box(page, sel, what); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); },
    /* pointer = the input the context has: touch on the phone, mouse on the desk */
    async press(page, sel, what) { return (await page.evaluate(() => navigator.maxTouchPoints > 0)) ? t.tap(page, sel, what) : t.click(page, sel, what); },
    state: (page) => page.evaluate(() => { const s = window.__noetApp.state; return { activeId: s.activeId, tabs: s.tabs, flavor: s.flavor, sel: s.sel, query: s.query, compact: !!s.compact, sidebarOpen: s.sidebarOpen, settingsOpen: !!s.settingsOpen, narrow: !!s.narrow, railPeek: !!s.railPeek, railW: s.railW }; }),
    /* the sidebar as it is on screen: its mode attribute and its real width */
    rail: (page) => page.evaluate(() => { const r = document.querySelector('.tk-rail'); return { mode: r ? r.getAttribute('data-mode') : null, w: r ? Math.round(r.getBoundingClientRect().width) : -1, root: document.querySelector('.tk-root').getAttribute('data-rail') }; }),
    waitRail: (page, mode, what) => t.waitFor(page, (m) => { const r = document.querySelector('.tk-rail'); return !!r && r.getAttribute('data-mode') === m; }, mode, what || ('the rail to be "' + mode + '"')),
    /* a REAL mouse drag (HTML5 drag and drop): press on the source, move in steps onto the
       target, run `mid` while still held over it, release. Two moves over the target: a
       dragover is only guaranteed after the second one. */
    async drag(page, fromSel, toSel, mid) {
      const a = await t.box(page, fromSel), b = await t.box(page, toSel);
      const ax = a.x + Math.min(a.width / 2, 60), ay = a.y + a.height / 2, bx = b.x + b.width / 2, by = b.y + b.height / 2;
      await page.mouse.move(ax, ay);
      await page.mouse.down();
      await page.mouse.move(ax + 6, ay + 6, { steps: 4 });
      await page.mouse.move(bx, by, { steps: 12 });
      await page.mouse.move(bx + 1, by + 1, { steps: 2 });
      try { if (mid) await mid(); } finally { await page.mouse.up(); }
    },
    /* land the pending store write, reload, wait for the app */
    async reload(page) {
      await page.evaluate(() => window.__noetPlatform.store.flush());
      await page.reload();
      await t.waitFor(page, appReady, null, 'app boot after reload', 25000);
    },
    /* what the list SHOULD show, recomputed from app state with the app's own rule
       (scope by sel, drop archived, filter by query, sort by updated) */
    expectedList: (page) => page.evaluate(() => {
      const a = window.__noetApp, st = a.state, q = st.query.trim().toLowerCase();
      let scoped;
      const notes = st.notes.filter((n) => n.id !== 'clipboard');   // phase 5: the Clipboard is the pinned card, not a row
      if (st.sel === 'archived') scoped = notes.filter((n) => n.archived);
      else if (st.sel === 'all' || st.sel === 'recent') scoped = notes.filter((n) => !n.archived);
      else scoped = notes.filter((n) => n.folder === st.sel && !n.archived);
      const txt = (n) => { const d = document.createElement('div'); d.innerHTML = n.html || ''; return (d.textContent || '').replace(/\s+/g, ' ').trim(); };
      return scoped.filter((n) => !q || (n.title + ' ' + txt(n)).toLowerCase().includes(q))
        .slice().sort((x, y) => (st.sortDesc === false ? x.updated - y.updated : y.updated - x.updated))
        .map((n) => ({ id: n.id, title: n.title || 'Untitled', body: txt(n), folder: (st.folders.find((f) => f.id === n.folder) || {}).name || '' }));
    }),
    /* what the list DOES show, read the way the iOS probes read it (the private iOS test probe) */
    domList: (page) => page.evaluate(() => ({
      all: document.querySelectorAll('.tk-listitem').length,
      titlesByProbe: Array.from(document.querySelectorAll('.tk-listitem > div:first-child')).map((e) => e.textContent.trim()),
      rows: Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => ({
        id: r.getAttribute('data-tk-id'), kids: r.children.length, tags: Array.from(r.children).map((c) => c.tagName),
        text: Array.from(r.children).map((c) => c.textContent.replace(/\s+/g, ' ').trim()) }))
    })),
    /* the index as day groups, read from the DOM in document order: a .dk-day header starts a
       group, the rows after it are its members. Rows before any header are orphans. */
    groups: (page) => page.evaluate(() => {
      const out = { groups: [], orphans: [], all: [] }; let cur = null;
      for (const c of document.querySelector('.tk-listscroll').querySelectorAll('.dk-day, .tk-listitem')) {
        if (c.classList.contains('dk-day')) {
          const r = c.getBoundingClientRect(), rule = c.querySelector('.dk-dayrule'), rr = rule ? rule.getBoundingClientRect() : null;
          cur = { label: (c.querySelector('.dk-daylabel') || c).textContent.trim(), ids: [], shown: getComputedStyle(c).display !== 'none' && r.height > 0, rule: !!rr && rr.width > 20 && rr.height >= 1 };
          out.groups.push(cur);
        } else if (c.classList.contains('tk-listitem')) { const id = c.getAttribute('data-tk-id'); out.all.push(id); if (cur) cur.ids.push(id); else out.orphans.push(id); }
      }
      return out;
    }),
    shown: (page, sels) => page.evaluate((list) => list.map((s) => {
      const e = document.querySelector(s); if (!e) return { s, inDom: false, shown: false };
      const cs = getComputedStyle(e), r = e.getBoundingClientRect();
      return { s, inDom: true, shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth };
    }), sels)
  };
  return t;
}

/* ------------------------------------------------------------ pixel reading ---- */
/* A small PNG reader for page.screenshot(): 8-bit RGB / RGBA, non-interlaced. Icons and
   colours are judged from PIXELS (AGENTS.md: a double-encoded icon once shipped "verified"
   while drawing nothing). Returns { w, h, at(x, y) -> [r, g, b] }. */
function readPng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let o = 8, w = 0, h = 0, bpp = 0; const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      const depth = data[8], colour = data[9], interlace = data[12];
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) throw new Error('unsupported PNG (depth ' + depth + ', colour type ' + colour + ', interlace ' + interlace + ')');
      bpp = colour === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[y * stride + i - bpp] : 0, b = y ? out[(y - 1) * stride + i] : 0, c = (y && i >= bpp) ? out[(y - 1) * stride + i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
      else if (f !== 0) throw new Error('bad PNG filter ' + f);
      out[y * stride + i] = v & 255;
    }
  }
  return { w, h, at: (x, y) => { const i = y * stride + x * bpp; return [out[i], out[i + 1], out[i + 2]]; } };
}
/* painted pixels inside a box: those that differ (any channel > 24) from the most common
   colour on the 1px ring just outside it. `k` = device pixels per CSS pixel. */
function painted(png, box, k) {
  const x0 = Math.floor(box.x * k), y0 = Math.floor(box.y * k), x1 = Math.ceil((box.x + box.w) * k), y1 = Math.ceil((box.y + box.h) * k);
  const ring = new Map(), add = (x, y) => { if (x < 0 || y < 0 || x >= png.w || y >= png.h) return; const c = png.at(x, y).join(','); ring.set(c, (ring.get(c) || 0) + 1); };
  for (let x = x0 - 1; x <= x1; x++) { add(x, y0 - 1); add(x, y1); }
  for (let y = y0 - 1; y <= y1; y++) { add(x0 - 1, y); add(x1, y); }
  const bg = [...ring.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
  let n = 0;
  for (let y = y0; y < Math.min(png.h, y1); y++) for (let x = x0; x < Math.min(png.w, x1); x++) { const p = png.at(x, y); if (Math.max(Math.abs(p[0] - bg[0]), Math.abs(p[1] - bg[1]), Math.abs(p[2] - bg[2])) > 24) n++; }
  return n;
}
/* in the page: the box of every icon the sidebar currently SHOWS (effective opacity counts:
   the hover-only ⋯ button is skipped until it is hovered), and three sample points */
const railGeo = () => {
  const rail = document.querySelector('.tk-rail'), rr = rail.getBoundingClientRect();
  const shown = (e) => {
    const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false;
    let o = 1; for (let n = e; n && n !== rail.parentElement; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.visibility === 'hidden' || cs.display === 'none') return false; o *= Number(cs.opacity); }
    return o > 0.5 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  };
  const label = (e) => { const o = e.closest('[aria-label]') || e.closest('[title]') || e.closest('.dk-row') || e.closest('button') || e.parentElement; return (o.getAttribute('aria-label') || o.getAttribute('title') || o.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30) + ' <' + e.tagName.toLowerCase() + '.' + String(e.getAttribute('class') || '').split(' ').pop() + '>'; };
  const icons = Array.from(rail.querySelectorAll('svg.dk-ic, .tk-ico, .dk-dot, .dk-chip, .dk-tile, .dk-led-dot, .dk-wordmark-dot')).filter(shown).map((e) => { const r = e.getBoundingClientRect(); return { n: label(e), x: r.x, y: r.y, w: r.width, h: r.height }; });
  const pt = (sel) => { const e = rail.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x + 4), y: Math.round(r.y + r.height / 2) }; };
  return { mode: rail.getAttribute('data-mode'), icons, vw: innerWidth,
    samples: { rail: { x: Math.round(rr.right - 4), y: Math.round(rr.top + 4) }, selected: pt('[data-on="1"]'), primary: pt('.dk-new') || pt('.dk-inew') } };
};

/* --------------------------------------------------- the hook contract (§4.3) ---- */
/* present in the DOM at every width, in every state the app boots into */
const HOOKS_ALWAYS = ['.tk-root', '.tk-rail', '.tk-railhead', '.tk-railcollapse', '.tk-raildrag', '.tk-list', '.tk-listhead',
  '.tk-drawerbtn', '.tk-sortbtn', '.tk-sortlbl', '.tk-listscroll', '.tk-listitem[data-tk-id]', '.tk-listfoot', '.tk-editor',
  '.tk-edhead', '.tk-edact', '.tk-back', '.tk-edarch', '.tk-ednew', '.tk-tabs', '.tk-toolbar', '.tk-pill', '.tk-scroll',
  '.tk-edinner', '.tk-c-only', '.tk-ico', '[class*="tk-ico-"]', '#ed', '#title', '.tk-toolbar .tk-pill',
  '#__x-toasts',
  // Option D phase 5: the pinned Clipboard card (NOT a .tk-listitem) and its open button
  '.tk-clipcard', '.tk-clipcard .dk-clipopen',
  // Option D phase 1: the explicit hooks the phone layer selects on (they replaced inline-style
  // and child-position selectors in noet-compact.css), and the one search field
  '.tk-rail .tk-railrow', '.tk-rail .tk-railfoot', '.tk-rail .tk-railfoot .tk-railrow', '.tk-rail .tk-railbtn', '.tk-searchbox', '.tk-searchbox input',
  // Option D phase 2: the row's three children by their hooks, in their places (noet-compact.css selects on these)
  '.tk-listitem > .tk-rowtitle:nth-child(1)', '.tk-listitem > .tk-rowsnip:nth-child(2)', '.tk-listitem > .tk-rowmeta:nth-child(3)'];
/* exactly one search input is mounted at any width (one searchRef) */
const HOOKS_SINGLE = ['.tk-toolbar', '#ed', '#title', '.tk-rail', '.tk-list', '.tk-editor', '.tk-searchbox input', '.tk-searchbox', '.tk-railfoot', '.tk-railhead'];
const PHONE_ONLY = ['.tk-drawerbtn', '.tk-edhead', '.tk-back', '.tk-edarch', '.tk-ednew', '.tk-sortlbl'];
/* where the search field lives: the list head on the phone (`.tk-listhead input` is the iOS
   probes' selector), the sidebar on the desk */
const SEARCH_AT = (phone) => phone ? '.tk-listhead input' : '.tk-rail .tk-searchbox input';

async function hooksCheck(t, size) {
  const phone = size.width <= 700;
  const page = await t.open(size);
  const tag = '@' + size.width + ': ';

  const miss = await page.evaluate((hs) => hs.filter((h) => !document.querySelector(h)), HOOKS_ALWAYS);
  t.expect(miss.length === 0, tag + 'hooks missing from the DOM: ' + miss.join(' '));
  const multi = await page.evaluate((hs) => hs.filter((h) => document.querySelectorAll(h).length !== 1), HOOKS_SINGLE);
  t.expect(multi.length === 0, tag + 'must be exactly one element: ' + multi.join(' '));
  const ed = await page.evaluate(() => ({ note: document.getElementById('ed').dataset.tkNote, title: document.getElementById('title').dataset.tkNote, active: window.__noetApp.state.activeId,
    fav: Array.from(document.querySelectorAll('.tk-rail span')).some((e) => e.textContent === 'Favorites') }));
  t.expect(ed.note === 'd1' && ed.title === 'd1' && ed.active === 'd1', tag + '#ed / #title are tagged with the active note (dataset.tkNote): ' + JSON.stringify(ed));
  t.expect(ed.fav, tag + 'the rail has a "Favorites" header (a favorite folder is seeded)');

  /* the search field is where this width puts it, and nowhere else */
  const sf = await page.evaluate(() => ({ head: document.querySelectorAll('.tk-listhead input').length, headBox: document.querySelectorAll('.tk-listhead .tk-searchbox').length,
    rail: document.querySelectorAll('.tk-rail .tk-searchbox input').length, mode: document.querySelector('.tk-rail').getAttribute('data-mode'),
    rows: document.querySelectorAll('.tk-rail .tk-railrow').length,
    // read the way the iOS probe reads favourites (the private iOS test probe): the header span's grandparent, its div[title] rows
    favs: (() => { const h = Array.from(document.querySelectorAll('.tk-rail span')).find((e) => e.textContent === 'Favorites'); return h ? Array.from(h.parentElement.parentElement.querySelectorAll('div[title]')).map((e) => e.title) : null; })() }));
  if (phone) t.expect(sf.head === 1 && sf.headBox === 1 && sf.rail === 0 && sf.mode === 'drawer', tag + 'the search field is `.tk-listhead input` inside .tk-searchbox, and the sidebar has none: ' + JSON.stringify(sf));
  else t.expect(sf.head === 0 && sf.rail === 1 && sf.mode === 'full', tag + 'the search field is in the sidebar (.tk-rail .tk-searchbox input) and the index head has none: ' + JSON.stringify(sf));
  // New note + 3 smart views + 1 favourite + 2 folders + Settings
  t.expect(sf.rows === 9, tag + 'the sidebar has 9 .tk-railrow rows for the seeded library (got ' + sf.rows + ')');
  t.expect(JSON.stringify(sf.favs) === '["Alpha"]', tag + 'the Favorites section reads as the iOS probe reads it: ' + JSON.stringify(sf.favs));

  /* rows: count, order, and three element children — title, snippet, meta */
  const exp = await t.expectedList(page), dom = await t.domList(page);
  t.expect(exp.length === 6, tag + 'the seeded library lists 6 note rows: six desk notes (the Clipboard is the pinned card, not a row) (got ' + exp.length + ')');
  t.expect(dom.rows.length > 0, tag + 'there is at least one .tk-listitem[data-tk-id]');
  t.expect(dom.rows.length === exp.length && dom.all === exp.length, tag + '.tk-listitem count ' + dom.all + ' (with data-tk-id: ' + dom.rows.length + ') equals the filtered note count ' + exp.length);
  t.expect(JSON.stringify(dom.rows.map((r) => r.id)) === JSON.stringify(exp.map((n) => n.id)), tag + 'row ids in order ' + dom.rows.map((r) => r.id) + ' equal the filtered notes ' + exp.map((n) => n.id));
  t.expect(JSON.stringify(dom.titlesByProbe) === JSON.stringify(exp.map((n) => n.title)), tag + 'titles read from .tk-listitem > div:first-child ' + JSON.stringify(dom.titlesByProbe) + ' equal the note titles in app state');
  t.expect(JSON.stringify(dom.titlesByProbe) === JSON.stringify(TITLES), tag + 'titles equal the seeded titles, newest first (the Clipboard is not among the rows)');
  const cc = await page.evaluate(() => ({ n: document.querySelectorAll('.tk-clipcard').length, row: !!document.querySelector('.tk-clipcard.tk-listitem, .tk-listitem .tk-clipcard, .tk-clipcard .tk-listitem') }));
  t.expect(cc.n === 1 && !cc.row, tag + 'one .tk-clipcard, and it is not a .tk-listitem (' + JSON.stringify(cc) + ')');
  dom.rows.forEach((r, i) => {
    const n = exp[i], row = tag + 'row ' + r.id + ' ';
    t.expect(r.kids === 3, row + 'has exactly three element children (has ' + r.kids + ': ' + r.tags.join(',') + ')');
    t.expect(r.text[0] === n.title, row + 'child 1 is the title ("' + r.text[0] + '")');
    t.expect(r.text[1].includes(BODY(i)) && !r.text[1].includes(n.title), row + 'child 2 is the snippet ("' + r.text[1].slice(0, 60) + '")');
    t.expect(!r.text[2].includes('BODY-') && !r.text[2].includes(n.title) && r.text[2].length > 0, row + 'child 3 is the meta line, not the snippet ("' + r.text[2].slice(0, 60) + '")');
    if (n.folder) t.expect(r.text[2].includes(FOLDER_NAME[FOLDER_OF[i]]), row + 'meta carries the folder name ' + FOLDER_NAME[FOLDER_OF[i]] + ' ("' + r.text[2] + '")');
  });

  /* layout mode at this width */
  const compactOn = await page.evaluate(() => document.documentElement.classList.contains('tk-compact'));
  t.expect(compactOn === phone, tag + 'html.tk-compact is ' + (phone ? 'on' : 'off'));
  if (!phone) {
    /* .tk-toolbar is in the DOM but hidden: at 1440 with a mouse it is the selection bubble
       (phase 4), and nothing is selected */
    const v = await t.shown(page, ['.tk-rail', '.tk-list', '.tk-editor', '.tk-tabs', '.tk-toolbar', '.tk-railcollapse'].concat(PHONE_ONLY.filter((s) => s !== '.tk-sortlbl')));
    const want = { '.tk-rail': true, '.tk-list': true, '.tk-editor': true, '.tk-tabs': true, '.tk-railcollapse': true };
    const wrong = v.filter((x) => x.shown !== !!want[x.s]).map((x) => x.s + (x.shown ? ' shown' : ' hidden'));
    t.expect(wrong.length === 0, tag + 'three panes shown, the bubble and the phone-only hooks hidden — wrong: ' + wrong.join(', '));
    t.expect((await page.getAttribute('.tk-toolbar', 'data-mode')) === 'float', tag + '.tk-toolbar is the floating bubble at 1440 with a mouse');
  } else {
    const v = await t.shown(page, ['.tk-list', '.tk-drawerbtn', '.tk-sortlbl', '.tk-editor', '.tk-rail']);
    const want = { '.tk-list': true, '.tk-drawerbtn': true, '.tk-sortlbl': true };
    const wrong = v.filter((x) => x.shown !== !!want[x.s]).map((x) => x.s + (x.shown ? ' shown' : ' hidden'));
    t.expect(wrong.length === 0, tag + 'list pane: list + drawer button + sort label shown, editor and rail hidden — wrong: ' + wrong.join(', '));
  }

  /* the search hook IS the search field; .tk-searchclear appears with a query */
  await t.press(page, SEARCH_AT(phone));
  await page.keyboard.type('three');
  await t.waitFor(page, () => window.__noetApp.state.query === 'three', null, tag + 'typing in ' + SEARCH_AT(phone) + ' to set the search query');
  await t.waitFor(page, () => document.querySelectorAll('.tk-listitem[data-tk-id]').length === 1, null, tag + 'the list to filter to one row');
  const f = await t.domList(page), fe = await t.expectedList(page);
  t.expect(fe.length === 1 && f.titlesByProbe.length === 1 && f.titlesByProbe[0] === 'Desk note three', tag + 'search "three" lists exactly "Desk note three" (got ' + JSON.stringify(f.titlesByProbe) + ')');
  await t.press(page, '.tk-searchclear');
  await t.waitFor(page, () => window.__noetApp.state.query === '' && document.querySelectorAll('.tk-listitem[data-tk-id]').length === 6 && !document.querySelector('.tk-searchclear'), null, tag + '.tk-searchclear to empty the query and restore all 6 rows');

  if (!phone) {
    /* hooks that exist only in a state: the colour popover (from the bubble, over selected
       words), and the sidebar re-open button */
    await dragSelect(t, page, { sel: '#ed p', find: BODY(0) });
    await t.waitFor(page, () => document.querySelector('.tk-toolbar').getAttribute('data-open') === '1', null, tag + 'a mouse selection to show the bubble');
    await t.click(page, '.tk-toolbar [title="Text color & highlight"]', 'the colour button in .tk-toolbar');
    await t.waitFor(page, () => !!document.querySelector('[data-pop="colors"]'), null, tag + '[data-pop="colors"] to open');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.querySelector('[data-pop="colors"]'), null, tag + '[data-pop="colors"] to close on Escape');
    /* .tk-railcollapse folds the sidebar to the icon rail (it no longer unmounts .tk-rail);
       .tk-sidebaropen — now the rail's monogram tile — unfolds it */
    await t.click(page, '.tk-railcollapse');
    await t.waitFor(page, () => { const r = document.querySelector('.tk-rail'); return !!r && r.getAttribute('data-mode') === 'icons' && !!document.querySelector('.tk-rail .tk-sidebaropen') && !document.querySelector('.tk-railcollapse'); }, null, tag + '.tk-railcollapse to fold .tk-rail to the icon rail and show .tk-sidebaropen');
    const folded = await page.evaluate(() => ({ one: document.querySelectorAll('.tk-rail').length, w: Math.round(document.querySelector('.tk-rail').getBoundingClientRect().width),
      dots: Array.from(document.querySelectorAll('.tk-rail .dk-ifolder')).map((b) => [b.getAttribute('aria-label'), b.title]) }));
    t.expect(folded.one === 1 && folded.w === 60, tag + 'the folded rail is the same single .tk-rail, 60px wide (count ' + folded.one + ', width ' + folded.w + ')');
    t.expect(folded.dots.length === 2 && folded.dots.every((d) => d[0] && d[1]) && /^Alpha, /.test(folded.dots[0][0]) && /^Beta, /.test(folded.dots[1][0]), tag + 'each root folder is a dot with an aria-label and a title: ' + JSON.stringify(folded.dots));
    await t.click(page, '.tk-sidebaropen');
    await t.waitFor(page, () => { const r = document.querySelector('.tk-rail'); return !!r && r.getAttribute('data-mode') === 'full' && !document.querySelector('.tk-sidebaropen') && !!document.querySelector('.tk-railcollapse'); }, null, tag + '.tk-sidebaropen to unfold the sidebar');
  } else {
    /* editor pane: the phone header hooks become visible, the tab strip stays hidden */
    await t.tap(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, tag + 'a row tap to show the editor pane');
    const v = await t.shown(page, ['.tk-editor', '.tk-edhead', '.tk-back', '.tk-edarch', '.tk-ednew', '.tk-toolbar', '.tk-list', '.tk-tabs']);
    const want = { '.tk-editor': true, '.tk-edhead': true, '.tk-back': true, '.tk-edarch': true, '.tk-ednew': true, '.tk-toolbar': true };
    const wrong = v.filter((x) => x.shown !== !!want[x.s]).map((x) => x.s + (x.shown ? ' shown' : ' hidden'));
    t.expect(wrong.length === 0, tag + 'editor pane: editor + phone header hooks + toolbar shown, list and tabs hidden — wrong: ' + wrong.join(', '));
  }
}

/* ------------------------------------------------ the selection bubble (phase 4) ---- */
/* the app's own Release checklist (a heading, a numbered list, the quote with "boring version"
   in it, as the editing mockups draw it), then 40 paragraphs that wrap onto a second line, so
   the sheet scrolls and a line runs to the sheet's right edge */
const BUBBLE_HTML = '<h2>Before shipping</h2><ol><li>Offline cache warm on first load</li><li>Import round-trips a full zip export</li><li>Theme choice survives a reload</li></ol><div><br></div><blockquote>Ship the boring version first.</blockquote>'
  + '<p>Start <b>bold words here</b> and then plain words after them, long enough to keep going for a while longer.</p>'
  + Array.from({ length: 40 }, (_, i) => '<p>Paragraph ' + i + ' of a long note, with plenty of words in it so that every one of them wraps onto a second line of the sheet.</p>').join('');
const bubbleSeed = (edit) => { const s = seedState(); s.notes[0].html = BUBBLE_HTML; if (edit) edit(s); return s; };

/* in the page: where some text is on screen. spec = { sel, nth, find } (the first occurrence
   of `find` in the text of the nth element matching `sel`) or { sel, nth, from, to } (offsets
   into that text). Returns the points just inside its first and last characters (a drag from
   one to the other selects exactly it) and its first / last line boxes. */
const textAt = (spec) => {
  const el = document.querySelectorAll(spec.sel)[spec.nth || 0]; if (!el) return null;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = []; let text = '';
  for (let n = w.nextNode(); n; n = w.nextNode()) { nodes.push([n, text.length]); text += n.nodeValue; }
  let a = spec.from, z = spec.to;
  if (spec.find != null) { a = text.indexOf(spec.find); if (a < 0) return null; z = a + spec.find.length; }
  const at = (off, end) => { for (let i = nodes.length - 1; i >= 0; i--) if (end ? nodes[i][1] < off : nodes[i][1] <= off) return [nodes[i][0], off - nodes[i][1]]; return [nodes[0][0], 0]; };
  const r = document.createRange(), s0 = at(a, false), s1 = at(z, true); r.setStart(s0[0], s0[1]); r.setEnd(s1[0], s1[1]);
  const rs = Array.from(r.getClientRects()).filter((x) => x.width > 0.5 && x.height > 0.5); if (!rs.length) return null;
  const f = rs[0], l = rs[rs.length - 1], box = (x) => ({ l: x.left, t: x.top, r: x.right, b: x.bottom });
  return { text: text.slice(a, z), x0: f.left + 1, y0: f.top + f.height / 2, x1: l.right - 1, y1: l.top + l.height / 2, first: box(f), last: box(l) };
};
/* select text with a REAL mouse drag (press, move in steps, release) */
async function dragSelect(t, page, spec) {
  const w = await page.evaluate(textAt, spec);
  t.expect(!!w, 'the text ' + JSON.stringify(spec) + ' is in the note');
  await page.mouse.move(w.x0, w.y0); await page.mouse.down();
  await page.mouse.move(w.x1, w.y1, { steps: 8 }); await page.mouse.up();
  try { await t.waitFor(page, (x) => getSelection().toString() === x, w.text, 'the drag to select "' + w.text + '"', 3000); }
  catch (e) { throw new Error(e.message + ' — selected: ' + JSON.stringify(await page.evaluate(() => getSelection().toString().slice(0, 80))) + ' (drag ' + [w.x0, w.y0, w.x1, w.y1].map(Math.round) + ')'); }
  return w;
}
/* in the page: the bar and the selection as they are on screen */
const bubbleGeo = () => {
  const bar = document.querySelector('.tk-toolbar'), cs = getComputedStyle(bar), r = bar.getBoundingClientRect();
  const host = document.querySelector('.dk-sheet'), hr = host.getBoundingClientRect(), sc = document.querySelector('.dk-scroll').getBoundingClientRect();
  const s = getSelection(), rs = s.rangeCount ? Array.from(s.getRangeAt(0).getClientRects()).filter((x) => x.width > 0.5 && x.height > 0.5) : [];
  const top = rs.length ? Math.min(...rs.map((x) => x.top)) : 0, bot = rs.length ? Math.max(...rs.map((x) => x.bottom)) : 0, h0 = rs.length ? Math.min(...rs.map((x) => x.height)) / 2 : 0;
  const span = (k) => k.length ? { l: Math.min(...k.map((x) => x.left)), r: Math.max(...k.map((x) => x.right)), t: Math.min(...k.map((x) => x.top)), b: Math.max(...k.map((x) => x.bottom)) } : null;
  const arrow = getComputedStyle(bar, '::after');
  return { mode: bar.getAttribute('data-mode'), open: bar.getAttribute('data-open'), side: bar.getAttribute('data-side'), transform: bar.style.transform,
    shown: cs.visibility === 'visible' && cs.display !== 'none' && r.width > 0 && r.height > 0, position: cs.position,
    parent: bar.parentElement.className, inEd: !!bar.closest('#ed'), count: document.querySelectorAll('.tk-toolbar').length,
    bar: { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height },
    arrowX: r.left + parseFloat(bar.style.getPropertyValue('--ax')), arrowShown: arrow.display !== 'none' && arrow.content !== 'none', arrowTop: arrow.top, arrowBottom: arrow.bottom,
    host: { l: hr.left + host.clientLeft, t: hr.top + host.clientTop, r: hr.left + host.clientLeft + host.clientWidth, b: hr.top + host.clientTop + host.clientHeight },
    view: { t: sc.top, b: sc.bottom }, sel: s.toString(), collapsed: s.isCollapsed,
    first: span(rs.filter((x) => x.top < top + h0)), last: span(rs.filter((x) => x.bottom > bot - h0)),
    hint: Array.from((document.querySelector('.dk-ghint') || { children: [] }).children).map((e) => e.textContent.trim()).join(' '),
    focus: document.activeElement ? (document.activeElement.id || document.activeElement.className) : '' };
};
const bubbleOpen = () => { const b = document.querySelector('.tk-toolbar'); return b.getAttribute('data-mode') === 'float' && b.getAttribute('data-open') === '1' && getComputedStyle(b).visibility === 'visible'; };
/* open AND placed for the selection there is now: its arrow at the middle of the selected line
   it points at (or at its 16px limit when the bubble is clamped). A fast drag can end inside one
   frame, and a key can land before the frame that follows it, so "open" alone may still be an
   earlier selection's place. */
const bubbleAt = () => {
  const b = document.querySelector('.tk-toolbar'); if (b.getAttribute('data-mode') !== 'float' || b.getAttribute('data-open') !== '1' || getComputedStyle(b).visibility !== 'visible') return false;
  const s = getSelection(); if (!s.rangeCount || s.isCollapsed) return false;
  const br = b.getBoundingClientRect(), x = br.left + parseFloat(b.style.getPropertyValue('--ax')), side = b.getAttribute('data-side');
  if (side === 'none') return true;
  const rs = Array.from(s.getRangeAt(0).getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5); if (!rs.length) return false;
  const top = Math.min(...rs.map((r) => r.top)), bot = Math.max(...rs.map((r) => r.bottom)), h0 = Math.min(...rs.map((r) => r.height)) / 2;
  const line = side === 'below' ? rs.filter((r) => r.bottom > bot - h0) : rs.filter((r) => r.top < top + h0);
  const l = Math.max(Math.min(...line.map((r) => r.left)), br.left - 1e4), r = Math.max(...line.map((q) => q.right));
  return Math.abs(x - (l + r) / 2) <= 1.5 || (x - br.left <= 16.5 && x >= l - 1 && x <= r + 1) || (br.right - x <= 16.5 && x >= l - 1 && x <= r + 1);
};
const bubbleClosed = () => { const b = document.querySelector('.tk-toolbar'); return b.getAttribute('data-open') !== '1' && getComputedStyle(b).visibility === 'hidden'; };
/* the bubble sits BUBBLE_GAP (10px, the mockups') above the first selected line, its arrow
   pointing into that line's words, all of it inside the sheet */
function expectAbove(t, g, what) {
  t.expect(g.shown && g.mode === 'float' && g.side === 'above', what + ': the bubble is shown, above the selection (' + JSON.stringify({ shown: g.shown, mode: g.mode, side: g.side }) + ')');
  t.expect(Math.abs(g.bar.b - (g.first.t - 10)) <= 1, what + ': its bottom is 10px above the selected line (bubble bottom ' + g.bar.b.toFixed(1) + ', line top ' + g.first.t.toFixed(1) + ')');
  t.expect(g.arrowShown && g.arrowX >= g.first.l - 1 && g.arrowX <= g.first.r + 1, what + ': its arrow points into the selected words (arrow ' + g.arrowX.toFixed(1) + ', words ' + g.first.l.toFixed(1) + '–' + g.first.r.toFixed(1) + ')');
  t.expect(g.bar.l >= g.host.l + 7 && g.bar.r <= g.host.r - 7 && g.bar.t >= g.host.t && g.bar.b <= g.view.b, what + ': it is inside the sheet (' + JSON.stringify({ bar: g.bar, host: g.host }) + ')');
}
/* put the text of `spec` at about `dy` px below the top of the note's view, by wheel */
async function wheelTo(t, page, spec, dy) {
  const sc = await t.box(page, '.dk-scroll');
  await page.mouse.move(sc.x + sc.width / 2, sc.y + sc.height / 2);
  for (let i = 0; i < 30; i++) {
    const d = await page.evaluate(({ sp, dy: y }) => { const e = document.querySelectorAll(sp.sel)[sp.nth || 0]; return e.getBoundingClientRect().top - (document.querySelector('.dk-scroll').getBoundingClientRect().top + y); }, { sp: spec, dy });
    if (Math.abs(d) <= 3) return;
    await page.mouse.wheel(0, Math.max(-600, Math.min(600, d))); await sleep(80);
  }
  const off = await page.evaluate(({ sp, dy: y }) => document.querySelectorAll(sp.sel)[sp.nth || 0].getBoundingClientRect().top - document.querySelector('.dk-scroll').getBoundingClientRect().top - y, { sp: spec, dy });
  t.expect(Math.abs(off) <= 6, 'the wheel put ' + JSON.stringify(spec) + ' ' + dy + 'px below the top of the view (off by ' + off + ')');
}
/* --------------------------------------------------------- QA fixes (2026-10-01) ---- */
/* in the page: a NEW note (not `prev`) is open, its title and body DOM are tagged with it, and
   the title has the focus -> its id */
const freshNote = (prev) => {
  const s = window.__noetApp.state, ti = document.getElementById('title'), ed = document.getElementById('ed');
  return s.activeId !== prev && /^n\d+$/.test(s.activeId || '') && ti.dataset.tkNote === s.activeId && ed.dataset.tkNote === s.activeId && document.activeElement === ti ? s.activeId : false;
};
/* in the page: a note's title and html as app state holds them */
const noteById = (id) => { const n = window.__noetApp.state.notes.find((x) => x.id === id); return n ? { title: n.title, html: n.html } : null; };
/* in the page: the open tab inside the strip's visible part (right of the sticky ⇄, left of +) */
const tabInView = () => {
  const s = document.querySelector('.tk-tabs'), sr = s.getBoundingClientRect(), on = s.querySelector('.dk-tab[data-on="1"]');
  const plus = s.querySelector('.dk-tabnew').getBoundingClientRect(), pin = s.querySelector('.dk-pin');
  if (!on) return { ok: false, why: 'no open tab' };
  const r = on.getBoundingClientRect(), pr = pin ? pin.getBoundingClientRect().right : sr.left;
  return { ok: r.left >= Math.max(sr.left, pr) - 0.5 && r.right <= Math.min(sr.right, plus.left) + 0.5, tab: [r.left, r.right], strip: [sr.left, sr.right], pin: pr, plus: plus.left, over: s.scrollWidth > s.clientWidth, sl: s.scrollLeft };
};

/* ------------------------------------------------------- the ⇄ Clipboard (phase 5) ---- */
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/* the default library with the Clipboard note changed as given */
const clipSeed = (c) => { const s = seedState(); Object.assign(s.notes.find((n) => n.id === 'clipboard'), c || {}); return s; };
/* in the page: the Clipboard card where it is, what it says, and the counts around it */
const clipCardGeo = () => {
  const c = document.querySelector('.tk-clipcard'); if (!c) return null;
  const sc = document.querySelector('.tk-listscroll'), kids = Array.from(sc.children).filter((e) => e.nodeType === 1), first = sc.querySelector('.dk-dayset');
  const r = c.getBoundingClientRect(), f = first ? first.getBoundingClientRect() : null, cs = getComputedStyle(c);
  const all = Array.from(document.querySelectorAll('.tk-rail .dk-row')).find((e) => /All notes/.test(e.textContent));
  return { inList: sc.contains(c), idx: kids.indexOf(c), firstDay: first ? kids.indexOf(first) : -1, above: !f || r.bottom <= f.top + 0.5,
    row: c.classList.contains('tk-listitem') || !!c.closest('.tk-listitem') || !!c.querySelector('.tk-listitem'),
    name: c.querySelector('.dk-clipname').textContent.trim(), snip: c.querySelector('.dk-clipsnip').textContent.trim(),
    look: cs.backgroundImage + ' ' + cs.backgroundColor + ' ' + cs.borderTopColor,
    count: document.querySelector('.dk-viewcount').textContent.trim(), rows: document.querySelectorAll('.tk-listitem').length,
    all: all ? all.querySelector('.dk-count').textContent.trim() : null };
};
/* in the page: the drop tray and the #ed it lies over (false while the sheet is not there) */
const trayGeo = () => {
  const tr = document.querySelector('.dk-tray'), ed = document.getElementById('ed'); if (!tr || !ed) return false;
  const r = tr.getBoundingClientRect(), e = ed.getBoundingClientRect(), cs = getComputedStyle(tr);
  const n = window.__noetApp.state.notes.find((x) => x.id === 'clipboard') || {};
  return { shown: cs.display !== 'none' && r.height > 40, t: r.top, l: r.left, w: r.width, h: r.height, edT: e.top, edL: e.left, edW: e.width, edH: e.height, pe: cs.pointerEvents, ring: cs.borderTopColor,
    html: ed.innerHTML, inEd: ed.contains(tr), sib: ed.nextElementSibling === tr, saved: n.html, saveState: window.__noetApp.state.saveState,
    title: (tr.querySelector('.dk-traytitle') || {}).textContent || '', hints: ((tr.querySelector('.dk-trayhints') || {}).textContent || '').replace(/\s+/g, ' ') };
};
/* in the page: every word the Clipboard's card, eyebrow, tray and gutter say about sync */
const clipWords = () => {
  const c = document.querySelector('.tk-clipcard'), q = (s) => { const e = document.querySelector(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; };
  const vis = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none'; };
  const lock = document.querySelector('.dk-cliplock');
  return { state: q('.tk-clipcard .dk-clipword'), tone: c && c.getAttribute('data-tone'), pill: !!document.querySelector('.tk-clipcard .dk-clippill'), act: q('.tk-clipcard .dk-clipfix'),
    lock: q('.dk-cliplocktext'), lockOn: lock ? lock.getAttribute('data-on') : null, link: q('.dk-cliplink'),
    tray: vis('.dk-tray') ? q('.dk-traytitle') : '', trayAll: vis('.dk-tray') ? q('.dk-tray') : '', gutter: q('.dk-gword'),
    claims: [q('.tk-clipcard'), q('.dk-eyebrow'), vis('.dk-tray') ? q('.dk-tray') : '', q('.dk-gstate')].join(' | '),
    status: window.__noetExtras.status().clip };
};

/* ---------------------------------------------------------- Settings (phase 6) ---- */
/* open Settings the way the owner does: the sidebar's Settings row (on the phone: ☰, then the drawer's
   row), a real click or tap; then wait for the dialog to settle (its pop-in scales it) */
/* ---- the work gate's sign-in code (GATE-WORK-OTP-PLAN §5.3, §6.3) ----
   A throwaway local service (never server) with the RFC 6238 seed and a frozen clock: at
   NOET_TEST_NOW=59 the code is 287082 and the period ends in 1 s, so the panel refetches
   every second. `env` overrides (undefined deletes). */
const GATE_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
async function withGateSvc(env, fn) {
  let svc;
  try { svc = await startService({ env: Object.assign({ ALLOWED_ORIGINS: origin, NOET_GATE_TOTP_SECRET: GATE_SEED, NOET_GATE_USER_IDS: USER_A, NOET_GATE_REFUSE_ORIGINS: 'https://noet.online,https://www.noet.online', NOET_TEST_NOW: '59' }, env) }); }
  catch (e) { web.close(); die('the local test service could not start (' + String(e.message).split('\n')[0] + ')'); }
  cloudSvc = { url: svc.url, token: TOK_A };
  try { await fn(svc); } finally { cloudSvc = null; await svc.stop().catch(() => {}); }
}
/* requests the page makes to POST /gate/code, counted as they leave */
function countGateCalls(page) {
  const c = { n: 0 };
  page.on('request', (r) => { if (/\/gate\/code$/.test(new URL(r.url()).pathname) && r.method() === 'POST') c.n++; });
  return c;
}
async function openWorkCode(t, page) {
  await openSettings(t, page);
  await t.click(page, '.dk-wclink', 'Settings › Work sign-in code…');
  await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return !!p && p.dataset.kind === 'workcode'; }, null, 'the work-code panel');
}
/* a signed-in session on a page whose origin cannot use the test token (an intercepted origin) */
const fakeSession = (page) => page.evaluate(() => {
  window.__noetExtras.Cloud.session = { access_token: 'not-a-real-token', refresh_token: '', user: { user_metadata: { user_name: 'someone' } } };
  window.__noetExtras.notifyStatus();
});
const wcLinks = (page) => page.evaluate(() => document.querySelectorAll('.dk-set .dk-wclink').length);
/* drop the console errors a check provoked on purpose (its own failed requests) */
function dropExpected(run, mark, re) {
  run.sink.splice(mark, run.sink.length - mark, ...run.sink.slice(mark).filter((m) => !((m.type === 'error' || m.type === 'pageerror') && re.test(m.text))));
}

async function openSettings(t, page) {
  const phone = await page.evaluate(() => window.__noetApp.state.compact === true);
  if (phone) {
    await t.tap(page, '.tk-drawerbtn', 'the ☰ drawer button');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-drawer') === 'open', null, 'the drawer to open');
    await t.waitFor(page, () => { const r = document.querySelector('.tk-rail').getBoundingClientRect(); return Math.round(r.left) === 0; }, null, 'the drawer to slide in');
    await t.tap(page, '.tk-rail .dk-settings', 'the drawer\'s Settings row');
  } else await t.click(page, '.tk-rail .dk-settings', 'the sidebar\'s Settings row');
  await t.waitFor(page, () => { const d = document.querySelector('.dk-set'); return !!d && window.__noetApp.state.settingsOpen === true && !d.getAnimations().some((a) => a.playState === 'running'); }, null, 'Settings to open and settle');
  // the readers below, callable from a waitFor inside the page
  await page.evaluate((src) => { window.__setGeo = eval('(' + src[0] + ')'); window.__liveGeo = eval('(' + src[1] + ')'); }, [setGeo.toString(), liveGeo.toString()]);
}
/* in the page: what the dialog shows — the chosen card in each group, the size, the preview */
const setGeo = () => {
  const d = document.querySelector('.dk-set'); if (!d) return null;
  const on = (sel) => Array.from(d.querySelectorAll(sel)).filter((e) => e.getAttribute('data-on') === '1' && e.getAttribute('aria-pressed') === 'true').map((e) => e.getAttribute('data-key'));
  const q = (s) => { const e = d.querySelector(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; };
  const body = d.querySelector('.dk-prevbody'), col = d.querySelector('.dk-prevcol'), card = d.querySelector('.dk-preview');
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
  const st = window.__noetApp.state;
  return {
    theme: on('.dk-themecard'), accent: on('.dk-accsw'), face: on('.dk-face'), width: on('.dk-width'),
    range: d.querySelector('.dk-range').value, sizeVal: q('.dk-sizeval'), accentName: q('.dk-accname'),
    prevFont: body ? getComputedStyle(body).fontFamily : '', prevSize: body ? getComputedStyle(body).fontSize : '',
    prevShare: col && card ? Math.round(col.getBoundingClientRect().width / (card.clientWidth - parseFloat(getComputedStyle(card).paddingLeft) - parseFloat(getComputedStyle(card).paddingRight)) * 100) : -1,
    caption: q('.dk-prevcap'), measure: q('.dk-mlabel'),
    vars: { accent: v('--accent'), sheet: v('--sheet-bg'), edfont: v('--edfont'), edsize: v('--edsize'), edw: v('--edw') },
    state: { flavor: st.flavor, accent: st.accent, accentBy: st.accentBy, font: st.font, size: st.size, width: st.width }
  };
};
/* in the page: the "Where your notes live" band, word for word */
const liveGeo = () => {
  const d = document.querySelector('.dk-set'); if (!d) return null;
  const q = (r, s) => { const e = r && r.querySelector(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; };
  const node = (s) => { const n = d.querySelector(s); return { on: n.getAttribute('data-on'), tone: n.getAttribute('data-tone'), title: q(n, '.dk-nodehead'), main: q(n, '.dk-nodemain'), sub: q(n, '.dk-nodesub'), link: q(n, '.dk-setlink') }; };
  const S = window.__noetExtras.status();
  return { sub: q(d, '.dk-livesub'), summary: q(d, '.dk-setsum'), foot: q(d, '.dk-livefoot'), n1: node('.dk-node-here'), n2: node('.dk-node-folder'), n3: node('.dk-node-away'),
    all: d.querySelector('.dk-setlive').textContent.replace(/\s+/g, ' ') + ' ' + q(d, '.dk-setsum'), copy: S.copy, line: S.cloud.line };
};

/* count renders: every render runs renderVals() once */
const countRenders = (page) => page.evaluate(() => { const a = window.__noetApp; if (!a.__rvWrapped) { const o = a.renderVals; a.renderVals = function () { window.__renders = (window.__renders || 0) + 1; return o.call(this); }; a.__rvWrapped = true; } window.__renders = 0; });

/* ------------------------------------------------------------------ checks ---- */
/* noet://open?q= checks. The stub is the App plugin only (isNativePlatform false: the web store and
   everything else stay as they are). window.__emitUrl(u) is the running-app delivery (appUrlOpen). */
const OL_URL = 'https://sf.app/q/SFP12', OL_URL1 = 'https://sf.app/q/SFP1';
const olStub = (launch) => '(() => { const L = []; window.__olListeners = L; window.Capacitor = { isNativePlatform: () => false, Plugins: { App: {'
  + ' addListener: (n, f) => { L.push([n, f]); return Promise.resolve({ remove() {} }); },'
  + ' getLaunchUrl: () => Promise.resolve(' + JSON.stringify(launch ? { url: launch } : {}) + ') } } };'
  + ' window.__emitUrl = (u) => L.filter((x) => x[0] === "appUrlOpen").forEach((x) => x[1]({ url: u })); })();';
const olLink = (q) => 'noet://open?q=' + encodeURIComponent(q);
function olSeed() {
  const s = seedState(), now = Date.now();
  s.notes.push(
    { id: 'q12', title: 'Shelf twelve', html: '<p>Contents of shelf twelve</p><p>QR code: ' + OL_URL + '</p>', folder: null, updated: now - 1000 },
    { id: 'q1', title: 'Shelf one', html: '<p>QR code: ' + OL_URL1 + '</p>', folder: null, updated: now - 2000 },
    { id: 'qa', title: 'Old shelf', html: '<p>QR code: https://sf.app/q/ARCH7</p>', folder: null, archived: true, updated: now - 3000 },
    { id: 'm1', title: 'Manual A', html: '<p>widget manual</p>', folder: null, updated: now - 4000 },
    { id: 'm2', title: 'Manual B', html: '<p>widget warranty</p>', folder: null, updated: now - 5000 });
  return s;
}
const olRows = (page) => page.evaluate(() => Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((e) => e.getAttribute('data-tk-id')));
const olSearchVal = (page) => page.evaluate(() => { const i = document.querySelector('.tk-searchbox input'); return i ? i.value : null; });
const OPENLINK_CHECKS = [
  { name: 'openlink: cold start, one match opens the note (URL arrives before boot)', run: async (t) => {
    const s = olSeed(); s.activeId = 'd1'; s.tabs = ['d1'];
    const page = await t.open({ ...DESK, seed: s, init: olStub(olLink('QR code: ' + OL_URL)) });
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'q12', null, 'the launch URL to open the note that holds the QR line');
    const st = await t.state(page);
    t.expect(st.query === '' && st.tabs.includes('q12'), 'opened, no search left behind: ' + JSON.stringify(st));
    t.expect(await page.evaluate(() => document.getElementById('ed').textContent.includes('Contents of shelf twelve')), 'the editor shows that note');
  } },
  { name: 'openlink: cold start, no match shows search with the text; unknown/auth URLs change nothing', run: async (t) => {
    const q = 'QR code: https://sf.app/q/NOPE9';
    const page = await t.open({ ...DESK, seed: olSeed(), init: olStub(olLink(q)) });
    await t.waitFor(page, (v) => window.__noetApp.state.query === v, q, 'the launch URL to fill the search box');
    t.expect((await olSearchVal(page)) === q, 'the search field shows the text: ' + (await olSearchVal(page)));
    t.expect((await olRows(page)).length === 0, 'no rows: the empty result is visible');
    t.expect((await page.locator('.dk-emptyline').count()) > 0, 'the empty-state line is on screen');
    const before = await t.state(page);
    await page.evaluate(() => { window.__emitUrl('noet://auth-callback?code=abc&q=widget'); window.__emitUrl('noet://bogus/path?q=widget'); window.__emitUrl('noet://open'); });
    await sleep(300);
    t.expect(JSON.stringify(await t.state(page)) === JSON.stringify(before), 'auth-callback / unknown paths / empty q left the state alone');
  } },
  { name: 'openlink: app running, one / many / none / archived-only / SFP1-vs-SFP12', run: async (t) => {
    const page = await t.open({ ...DESK, seed: olSeed(), init: olStub(null) });
    await page.evaluate((u) => window.__emitUrl(u), olLink(OL_URL1));
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'q1', null, 'SFP1 to open q1, not q12 that also contains it');
    await page.evaluate((u) => window.__emitUrl(u), olLink(OL_URL));
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'q12', null, 'SFP12 to open q12');
    await page.evaluate((u) => window.__emitUrl(u), olLink('widget'));
    await t.waitFor(page, () => window.__noetApp.state.query === 'widget', null, 'two matches to show the search');
    const rows = (await olRows(page)).sort();
    t.expect(JSON.stringify(rows) === JSON.stringify(['m1', 'm2']) && (await olSearchVal(page)) === 'widget', 'search lists both manuals: ' + rows);
    t.expect((await t.state(page)).activeId === 'q12', 'a many-match link does not open a note');
    await page.evaluate((u) => window.__emitUrl(u), olLink('https://sf.app/q/ARCH7'));
    await t.waitFor(page, () => window.__noetApp.state.query === 'https://sf.app/q/ARCH7', null, 'an archived-only match to show search');
    t.expect((await olRows(page)).length === 0 && (await t.state(page)).activeId === 'q12', 'archived note is neither listed nor opened');
  } },
  { name: 'openlink: phone, a single match lands on the editor; a search lands on the list', run: async (t) => {
    const page = await t.open({ ...PHONE, seed: olSeed(), init: olStub(null) });
    await page.evaluate((u) => window.__emitUrl(u), olLink(OL_URL));
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'q12' && document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'the editor pane with q12');
    await page.evaluate((u) => window.__emitUrl(u), olLink('widget'));
    await t.waitFor(page, () => window.__noetApp.state.query === 'widget' && document.documentElement.getAttribute('data-tk-pane') === 'list', null, 'the list pane with the search');
    t.expect((await olRows(page)).length === 2, 'two rows on the phone list');
  } },
];


/* ---- What's New (2026-11-02): the first-launch popup and Settings › What's New ----
   A fixture changelog, newest first. Same-day versions (.2 above the plain date) so the order is
   the array's, not the strings'. The middle release has fixes only, the oldest features only: the
   empty section must be left out. One feature is markup and must render as text. */
const NEWS_FIX = { releases: [
  { version: '2031.05.02.2', date: '2031-05-02', features: ['Fixture feature one, newest.', 'Fixture feature two <b>not markup</b>.'], fixes: ['Fixture fix one, newest.'] },
  { version: '2031.05.02', date: '2031-05-02', features: [], fixes: ['Fixture fix two, the middle release.'] },
  { version: '2031.04.30', date: '2031-04-30', features: ['Fixture feature three, the oldest.'], fixes: [] }
] };
const NEWS_CUR = '2031.05.02.2';
/* the What's New dialog as it is on screen: every release block, its head, and its sections in order */
const newsRead = () => {
  const d = document.querySelector('.dk-news'); if (!d) return null;
  const q = (e, s) => { const x = e.querySelector(s); return x ? x.textContent.replace(/\s+/g, ' ').trim() : null; };
  return { mode: d.getAttribute('data-mode'), over: d.parentElement.getAttribute('data-over'), title: q(d, '.dk-newstitle'), sub: q(d, '.dk-newssub'),
    note: q(d, '.dk-newsnote'), ok: q(d, '.dk-newsok'), focusIn: d.contains(document.activeElement),
    settled: !d.getAnimations().some((a) => a.playState === 'running'),
    rel: Array.from(d.querySelectorAll('.dk-rel')).map((r) => ({ version: r.getAttribute('data-version'), title: q(r, '.dk-reltitle'), ver: q(r, '.dk-relver'), cur: q(r, '.dk-reltag'),
      secs: Array.from(r.querySelectorAll('.dk-relsec')).map((h) => ({ kind: h.getAttribute('data-kind'), label: h.textContent.trim(),
        items: Array.from(h.nextElementSibling.querySelectorAll('.dk-relitem')).map((li) => li.textContent.trim()), markup: !!h.nextElementSibling.querySelector('b') })) })) };
};
/* the app's What's New boot step has run (the changelog was read, or found unreadable) */
const newsLoaded = () => !!window.__noetApp && window.__noetApp._newsRel !== undefined;
const newsOpen = (t, page, what) => t.waitFor(page, () => { const d = document.querySelector('.dk-news'); return !!d && !d.getAnimations().some((a) => a.playState === 'running'); }, null, what || 'What’s New to open and settle');
/* a new install boots the five starter notes (+ the Clipboard), not the six-note seed */
const freshReady = () => !!(window.__noetApp && window.__noetApp.state && window.__noetApp.state.notes.some((n) => n.id === 'n1')
  && window.__noetPlatform && window.__noetPlatform.web.mode !== 'pending' && document.querySelector('#ed') && !!document.querySelector('#ed').dataset.tkNote);
async function withNews(body, fn) { newsBody = body; try { await fn(); } finally { newsBody = null; } }
const seenSeed = (v) => Object.assign(seedState(), { newsSeen: v });

const NEWS_CHECKS = [
  { name: 'news: a fresh install records the version and shows no popup', run: async (t) => {
    /* first launch while the changelog cannot be read (offline): still a new install next time */
    let page;
    await withNews('{"releases":', async () => {
      page = await t.open(Object.assign({}, DESK, { seed: null, ready: freshReady }));
      await t.waitFor(page, newsLoaded, null, 'the What’s New step to run');
      const s = await page.evaluate(() => ({ seen: window.__noetApp.state.newsSeen, scrim: !!document.querySelector('.dk-newsscrim'), n1: window.__noetApp.state.notes.some((n) => n.id === 'n1') }));
      t.expect(s.n1 && s.seen === 'fresh' && !s.scrim, 'a new install with no readable changelog seeds the starter notes, marks itself new and shows nothing (' + JSON.stringify(s) + ')');
      await page.evaluate(() => window.__noetPlatform.store.flush());
    });
    /* the next launch can read it: the version is recorded, still no popup; and the one after that too */
    await withNews(NEWS_FIX, async () => {
      for (const round of ['second launch', 'third launch']) {
        await page.reload();
        await t.waitFor(page, freshReady, null, round + ': app boot', 25000);
        await t.waitFor(page, newsLoaded, null, round + ': the What’s New step to run');
        await t.waitFor(page, (v) => window.__noetApp.state.newsSeen === v, NEWS_CUR, round + ': the version to be recorded');
        await sleep(300);
        t.expect(!(await page.locator('.dk-newsscrim').count()), round + ': a new install never gets the popup');
        await page.evaluate(() => window.__noetPlatform.store.flush());
      }
    });
  } },

  { name: 'news: an existing library sees the newest release once', run: async (t) => {
    await withNews(NEWS_FIX, async () => {
      const page = await t.open(DESK);   // the seed records no version: every library before this build
      await newsOpen(t, page, 'the popup on the first launch of the new build');
      const g = await page.evaluate(newsRead);
      t.expect(g.mode === 'new' && g.title === 'What’s New' && g.sub === 'noet has been updated since you last opened it.' && g.ok === 'Got it' && /Settings › What’s New/.test(g.note || ''),
        'the popup says what it is and how to find it again (' + JSON.stringify(g) + ')');
      t.expect(g.rel.length === 1 && g.rel[0].version === NEWS_CUR && g.rel[0].title === 'May 2, 2031' && g.rel[0].ver === 'Version ' + NEWS_CUR && g.rel[0].cur === 'Current',
        'only the newest release, with its date, version and the Current tag (' + JSON.stringify(g.rel) + ')');
      const secs = g.rel[0].secs;
      t.expect(secs.length === 2 && secs[0].kind === 'feat' && secs[0].label === 'New features' && secs[1].kind === 'fix' && secs[1].label === 'Bug fixes'
        && JSON.stringify(secs[0].items) === JSON.stringify(NEWS_FIX.releases[0].features) && JSON.stringify(secs[1].items) === JSON.stringify(NEWS_FIX.releases[0].fixes) && !secs[0].markup,
        'features and fixes are separate lists, features first, the text shown as text (' + JSON.stringify(secs) + ')');
      t.expect(g.focusIn, 'the dialog takes the focus');
      t.expect((await page.evaluate(() => window.__noetApp.state.newsSeen)) === NEWS_CUR, 'the version is stored when the popup shows');
      /* keyboard: Tab never leaves it; bare keys do nothing under it */
      for (let i = 0; i < 5; i++) { await page.keyboard.press('Tab'); t.expect(await page.evaluate(() => document.querySelector('.dk-news').contains(document.activeElement)), 'Tab ' + (i + 1) + ' stays inside the dialog'); }
      await page.keyboard.press('e'); await sleep(150);
      t.expect(!(await page.evaluate(() => window.__noetApp.state.notes.some((n) => n.archived))), 'a bare e under the popup archives nothing');
      await t.click(page, '.dk-newsok', 'Got it');
      await t.waitFor(page, () => !document.querySelector('.dk-newsscrim') && window.__noetApp.state.news === null, null, 'Got it to close the popup');
      /* the next launch of the same build: nothing */
      await t.reload(page);
      await t.waitFor(page, newsLoaded, null, 'the What’s New step to run after the reload');
      await sleep(300);
      const after = await page.evaluate(() => ({ scrim: !!document.querySelector('.dk-newsscrim'), seen: window.__noetApp.state.newsSeen }));
      t.expect(!after.scrim && after.seen === NEWS_CUR, 'a reload of the same build shows no popup (' + JSON.stringify(after) + ')');
    });
  } },

  { name: 'news: two unseen releases are both shown, newest first', run: async (t) => {
    await withNews(NEWS_FIX, async () => {
      const page = await t.open(Object.assign({}, DESK, { seed: seenSeed('2031.04.30') }));
      await newsOpen(t, page, 'the popup for the two releases since 2031.04.30');
      const g = await page.evaluate(newsRead);
      t.expect(g.sub === 'noet has been updated 2 times since you last opened it.', 'the line counts the updates (' + g.sub + ')');
      t.expect(JSON.stringify(g.rel.map((r) => r.version)) === JSON.stringify([NEWS_CUR, '2031.05.02']) && g.rel[0].cur === 'Current' && g.rel[1].cur === null,
        'both releases above the one last seen, newest first, Current on the newest only (' + JSON.stringify(g.rel.map((r) => [r.version, r.cur])) + ')');
      t.expect(JSON.stringify(g.rel[1].secs.map((x) => x.label)) === '["Bug fixes"]' && g.rel[1].secs[0].items[0] === NEWS_FIX.releases[1].fixes[0],
        'a release with fixes only has no "New features" heading (' + JSON.stringify(g.rel[1].secs) + ')');
      /* Esc closes it */
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.querySelector('.dk-newsscrim'), null, 'Esc to close the popup');
      t.expect((await page.evaluate(() => window.__noetApp.state.newsSeen)) === NEWS_CUR, 'the newest version is stored');
      await t.reload(page);
      await t.waitFor(page, newsLoaded, null, 'the What’s New step to run after the reload');
      await sleep(300);
      t.expect(!(await page.locator('.dk-newsscrim').count()), 'no popup again after a reload');
    });
  } },

  { name: 'news: Settings lists every release, features and fixes apart', run: async (t) => {
    await withNews(NEWS_FIX, async () => {
      const page = await t.open(Object.assign({}, DESK, { seed: seenSeed(NEWS_CUR) }));
      await t.waitFor(page, newsLoaded, null, 'the changelog to be read');
      await sleep(200);
      t.expect(!(await page.locator('.dk-newsscrim').count()), 'the version already seen: no popup');
      await openSettings(t, page);
      const line = await page.evaluate(() => (document.querySelector('.dk-setnews .dk-newsline') || {}).textContent);
      t.expect(line === 'Version ' + NEWS_CUR + ', May 2, 2031: 2 new features, 1 bug fix.', 'the Settings card names this version and what is in it (' + line + ')');
      await t.click(page, '.dk-setnews .dk-newslink', 'See every release…');
      await newsOpen(t, page, 'Settings › What’s New');
      const g = await page.evaluate(newsRead);
      t.expect(g.mode === 'all' && g.over === '1' && g.ok === 'Done' && g.note === null && g.sub === 'Every release, newest first. This device has version ' + NEWS_CUR + '.',
        'the release notes open over Settings (' + JSON.stringify({ mode: g.mode, over: g.over, ok: g.ok, note: g.note, sub: g.sub }) + ')');
      t.expect(JSON.stringify(g.rel.map((r) => r.version)) === JSON.stringify(NEWS_FIX.releases.map((r) => r.version)), 'every release, newest first (' + JSON.stringify(g.rel.map((r) => r.version)) + ')');
      t.expect(JSON.stringify(g.rel.map((r) => r.secs.map((x) => x.label))) === '[["New features","Bug fixes"],["Bug fixes"],["New features"]]',
        'each release shows only the sections it has (' + JSON.stringify(g.rel.map((r) => r.secs.map((x) => x.label))) + ')');
      t.expect(JSON.stringify(g.rel.map((r) => r.title)) === '["May 2, 2031","May 2, 2031","April 30, 2031"]', 'dates as words (' + JSON.stringify(g.rel.map((r) => r.title)) + ')');
      for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); t.expect(await page.evaluate(() => document.querySelector('.dk-news').contains(document.activeElement)), 'Tab ' + (i + 1) + ' stays in What’s New, not in Settings under it'); }
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.querySelector('.dk-newsscrim'), null, 'Esc to close What’s New');
      await sleep(100);
      const w = await page.evaluate(() => ({ settings: window.__noetApp.state.settingsOpen, link: document.activeElement === document.querySelector('.dk-setnews .dk-newslink') }));
      t.expect(w.settings === true && w.link, 'Esc closed only What’s New; Settings is open with the focus back on its link (' + JSON.stringify(w) + ')');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'a second Esc to close Settings');
    });
  } },

  { name: 'news: a missing or broken changelog never blocks boot', run: async (t, run) => {
    for (const [what, body] of [['404', { status: 404 }], ['offline (the fetch fails)', { drop: true }], ['truncated JSON', '{"releases":[{"version":"2031.'], ['an HTML error page', '<html><body>Not here</body></html>'], ['no version', { releases: [{ date: '2031-05-02', features: ['x'] }] }]]) {
      const mark = run.sink.length;
      await withNews(body, async () => {
        const page = await t.open(DESK);   // appReady: the library booted and the editor is loaded
        await t.waitFor(page, newsLoaded, null, what + ': the What’s New step to run');
        await sleep(200);
        const s = await page.evaluate(() => ({ rel: window.__noetApp._newsRel, seen: window.__noetApp.state.newsSeen, scrim: !!document.querySelector('.dk-newsscrim'), err: window.__noetApp.state.bootError || null }));
        t.expect(s.rel === null && s.seen === '' && !s.scrim && !s.err, what + ': boots, no popup, nothing stored (' + JSON.stringify(s) + ')');
        await openSettings(t, page);
        const c = await page.evaluate(() => ({ line: (document.querySelector('.dk-setnews .dk-newsline') || {}).textContent, link: !!document.querySelector('.dk-newslink') }));
        t.expect(c.line === 'Release notes are not available on this device right now.' && !c.link, what + ': the Settings card says so and offers no link (' + JSON.stringify(c) + ')');
      });
      // the failed load is this check's own doing: the browser logs it, and the console check must not count it
      if (body.status || body.drop) run.sink.splice(mark, run.sink.length - mark, ...run.sink.slice(mark).filter((m) => !(m.type === 'error' && /Failed to load resource|404/.test(m.text))));
    }
  } },

  { name: 'news: phone sheet at 390', run: async (t) => {
    await withNews(NEWS_FIX, async () => {
      const page = await t.open(Object.assign({}, PHONE, { seed: seenSeed('2031.04.30') }));
      await newsOpen(t, page, 'the popup on the phone');
      const g = await page.evaluate(() => {
        const d = document.querySelector('.dk-news'), r = d.getBoundingClientRect(), body = d.querySelector('.dk-newsbody');
        const ok = d.querySelector('.dk-newsok').getBoundingClientRect(), x = d.querySelector('.dk-newsclose').getBoundingClientRect();
        return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight, scrollX: document.documentElement.scrollWidth - innerWidth,
          bodyOver: body.scrollWidth - body.clientWidth, okW: ok.width, okH: ok.height, xW: x.width, xH: x.height, rel: d.querySelectorAll('.dk-rel').length };
      });
      t.expect(g.l === 0 && Math.round(g.r) === g.w && Math.round(g.b) === g.h && g.t >= 20, 'a bottom sheet the width of the screen, clear of the top (' + JSON.stringify(g) + ')');
      t.expect(g.scrollX <= 0 && g.bodyOver <= 0, 'nothing runs off the side (' + JSON.stringify(g) + ')');
      t.expect(g.okH >= 44 && g.okW >= 300 && g.xW >= 44 && g.xH >= 44, 'Got it is a full-width 44px target, × too (' + JSON.stringify(g) + ')');
      t.expect(g.rel === 2, 'both unseen releases are listed (' + g.rel + ')');
      await t.tap(page, '.dk-newsok', 'Got it');
      await t.waitFor(page, () => !document.querySelector('.dk-newsscrim') && window.__noetApp.state.newsSeen === '2031.05.02.2', null, 'a tap on Got it to close the sheet');
    });
  } }
];

/* ---- inline or attachment (2026-11-05, the owner: "The images need to be able to be inline or as
   attachments"). An image's place is read from the note's text (Notes.dc.html attInBody, extras
   Attach.inBody), never from meta.inline. Attach adds every file as an attachment; Insert image puts
   one inline at the cursor; the viewer's foot and the attachments panel switch an image either way,
   keeping its attachment id and its stored bytes. Real file choosers, real clicks and taps. ---- */
function solidPng(w, h, rgb) {   // a real PNG of one colour (the thumbnails and the reload render read it)
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const attFixture = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-att-'));
  const png = path.join(dir, 'bench-photo.png');
  writeFileSync(png, solidPng(48, 32, [42, 157, 143]));
  return { dir, png, size: statSync(png).size };
};
/* one note as the page holds it: its attachments, its stored html, the images in #ed, the chip row */
const attState = (page, id) => page.evaluate((nid) => {
  const n = window.__noetApp.state.notes.find((x) => x.id === nid), ed = document.getElementById('ed');
  return {
    atts: (n.attachments || []).map((a) => ({ id: a.id, name: a.name, inline: a.inline === true })),
    html: n.html || '',
    edImgs: Array.from(ed.querySelectorAll('img[data-noet-att]')).map((i) => ({ id: i.getAttribute('data-noet-att'), ok: !!(i.complete && i.naturalWidth > 0) })),
    chips: Array.from(document.querySelectorAll('.dk-atts .dk-att')).map((b) => ({ name: b.querySelector('.dk-attname').textContent, img: !!b.querySelector('.dk-attthumb'), painted: b.getAttribute('data-img') === '1' }))
  };
}, id);
const ATT_CHECKS = [
  { name: 'attach: an image is attached, switched inline and back, and survives reload', run: async (t) => {
    const fx = attFixture();
    try {
      const page = await t.open(Object.assign({}, DESK, { files: true }));
      const html0 = (await attState(page, 'd1')).html;
      /* Attach (the eyebrow): the real chooser. An image comes in as an ATTACHMENT now */
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-attach', 'the eyebrow\'s Attach')]);
      await ch.setFiles(fx.png);
      await t.waitFor(page, () => (window.__noetApp.state.notes.find((x) => x.id === 'd1').attachments || []).some((a) => a.name === 'bench-photo.png'), null, 'the chosen image to be attached to d1', 8000);
      await t.waitFor(page, () => !!document.querySelector('.dk-atts .dk-att[data-img="1"] .dk-attthumb[data-on="1"]'), null, 'its chip to show its picture', 8000);
      let s = await attState(page, 'd1');
      const id = s.atts[0].id;
      t.expect(s.atts.length === 1 && !s.atts[0].inline && s.html === html0 && s.edImgs.length === 0 && JSON.stringify(s.chips) === '[{"name":"bench-photo.png","img":true,"painted":true}]',
        'Attach makes the image an attachment: a chip with its picture, nothing in the text (' + JSON.stringify(s) + ')');
      const thumb = await page.evaluate(() => getComputedStyle(document.querySelector('.dk-atts .dk-attthumb')).backgroundImage);
      t.expect(/^url\("?blob:/.test(thumb), 'the chip\'s picture is the stored image (' + thumb.slice(0, 48) + ')');
      /* the chip opens the viewer; its foot says Attachment; Inline moves it into the text */
      await t.click(page, '.dk-atts .dk-att[data-img="1"]', 'the image chip');
      await t.waitFor(page, () => { const b = document.querySelector('#__x-viewer .xv-foot [data-place="attached"]'); return !!b && b.getAttribute('aria-checked') === 'true'; }, null, 'the viewer to open with Attachment chosen');
      await t.click(page, '#__x-viewer .xv-foot [data-place="inline"]', 'the viewer\'s Inline');
      await t.waitFor(page, (aid) => (window.__noetApp.state.notes.find((x) => x.id === 'd1').html || '').includes('data-noet-att="' + aid + '"') && !document.querySelector('.dk-atts .dk-att'), id, 'Inline to put the image in the text and take its chip away');
      s = await attState(page, 'd1');
      const v = await page.evaluate(() => ({ on: document.querySelector('#__x-viewer [data-place="inline"]').getAttribute('aria-checked'), said: document.querySelector('#__x-viewer .xv-said').textContent }));
      t.expect(s.atts.length === 1 && s.atts[0].id === id && s.atts[0].inline && s.edImgs.length === 1 && s.edImgs[0].id === id && v.on === 'true' && v.said === 'bench-photo.png is now inline in the note.',
        'the same attachment (same id) is inline now: in #ed, flagged, and the viewer says so (' + JSON.stringify({ s, v }) + ')');
      // it renders in the text from the stored bytes (and a reload never cuts that load short:
      // WebKit logs a cancelled blob load as a console error)
      await t.waitFor(page, (aid) => { const i = document.querySelector('#ed img[data-noet-att="' + aid + '"]'); return !!i && i.complete && i.naturalWidth === 48; }, id, 'the moved image to render in the text', 8000);
      await t.click(page, '#__x-viewer .xv-x', 'the viewer\'s ×');
      await t.waitFor(page, () => !document.getElementById('__x-viewer'), null, 'the viewer to close');
      /* reload: still inline, and it renders from the stored bytes */
      await t.reload(page);
      await t.waitFor(page, (aid) => { const i = document.querySelector('#ed img[data-noet-att="' + aid + '"]'); return !!i && i.complete && i.naturalWidth === 48; }, id, 'the inline image to render after reload', 8000);
      s = await attState(page, 'd1');
      t.expect(s.atts.length === 1 && s.atts[0].id === id && s.atts[0].inline && s.chips.length === 0, 'after reload: one attachment, the same id, inline, no chip (' + JSON.stringify(s) + ')');
      /* the inline image opens the viewer; Attachment takes it back out of the text */
      await t.click(page, '#ed img[data-noet-att="' + id + '"]', 'the inline image');
      await t.waitFor(page, () => { const b = document.querySelector('#__x-viewer .xv-foot [data-place="inline"]'); return !!b && b.getAttribute('aria-checked') === 'true'; }, null, 'the viewer to open with Inline chosen');
      await t.click(page, '#__x-viewer .xv-foot [data-place="attached"]', 'the viewer\'s Attachment');
      await t.waitFor(page, () => !(window.__noetApp.state.notes.find((x) => x.id === 'd1').html || '').includes('data-noet-att') && !document.querySelector('#ed img[data-noet-att]') && !!document.querySelector('.dk-atts .dk-att[data-img="1"]'), null, 'Attachment to take the image out of the text and give it its chip back');
      s = await attState(page, 'd1');
      t.expect(s.html === html0, 'the line the image stood on went with it: the text is as it was (' + JSON.stringify(s.html) + ')');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.getElementById('__x-viewer'), null, 'Esc to close the viewer');
      /* reload: an attachment again, its picture painted from the same stored bytes */
      await t.reload(page);
      await t.waitFor(page, () => !!document.querySelector('.dk-atts .dk-att[data-img="1"] .dk-attthumb[data-on="1"]'), null, 'the chip to show its picture after reload', 8000);
      s = await attState(page, 'd1');
      const bytes = await page.evaluate(async (aid) => { const m = window.__noetApp.state.notes.find((x) => x.id === 'd1').attachments.find((a) => a.id === aid); const f = m && await window.__noetExtras.Attach.readLocal(m); return f ? f.size : -1; }, id);
      t.expect(s.atts.length === 1 && s.atts[0].id === id && !s.atts[0].inline && s.html === html0 && s.chips.length === 1 && bytes === fx.size,
        'after reload: the same attachment, not inline, one chip, and its ' + fx.size + ' stored bytes still read back (' + JSON.stringify({ s, bytes }) + ')');
    } finally { rmSync(fx.dir, { recursive: true, force: true }); }
  } },

  { name: 'attach: Insert image puts a picked image inline at the cursor', run: async (t) => {
    const fx = attFixture();
    try {
      const seed = seedState();
      seed.notes[0].html = '<p>First line of the bench note.</p><p>Second line of the bench note.</p>';
      const page = await t.open(Object.assign({}, DESK, { seed, files: true }));
      /* the caret at the end of the first line: a real click just past its last character */
      const at = await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#ed p')); const q = r.getClientRects(), l = q[q.length - 1]; return { x: l.right + 2, y: l.top + l.height / 2 }; });
      await page.mouse.click(at.x, at.y);
      await t.waitFor(page, () => { const s = getSelection(); return s.rangeCount > 0 && document.querySelector('#ed p').contains(s.anchorNode); }, null, 'the caret in the first line');
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-imgbtn', 'the eyebrow\'s Insert image')]);
      const accept = await page.evaluate(() => document.getElementById('__x-img').accept);
      t.expect(ch.isMultiple() && accept === 'image/*', 'Insert image opens a chooser for images, several at once (' + accept + ')');
      await ch.setFiles(fx.png);
      await t.waitFor(page, () => /data-noet-att/.test(window.__noetApp.state.notes.find((x) => x.id === 'd1').html || ''), null, 'the image to be saved into the text', 8000);
      const s = await attState(page, 'd1');
      const where = await page.evaluate(() => { const ed = document.getElementById('ed'), img = ed.querySelector('img[data-noet-att]'), ps = ed.querySelectorAll('p');
        return { inFirst: ps[0].contains(img) || !!(ps[0].compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING), beforeSecond: !!(ps[1].compareDocumentPosition(img) & Node.DOCUMENT_POSITION_PRECEDING) }; });
      t.expect(s.atts.length === 1 && s.atts[0].inline && s.edImgs.length === 1 && s.chips.length === 0 && where.inFirst && where.beforeSecond,
        'the image is inline where the caret stood, between the two lines, and has no chip (' + JSON.stringify({ s, where }) + ')');
    } finally { rmSync(fx.dir, { recursive: true, force: true }); }
  } },

  { name: 'attach: the phone switches an image in the attachments panel', run: async (t) => {
    const fx = attFixture();
    try {
      const page = await t.open(Object.assign({}, PHONE, { files: true }));
      await t.tap(page, '.tk-listitem[data-tk-id="d1"]', 'note d1');
      await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'the note to open');
      /* the bar's Insert image (beside the paperclip): the real chooser; with no caret placed it goes at the end */
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.tap(page, '.tk-pill .dk-tbimg', 'the bar\'s Insert image')]);
      await ch.setFiles(fx.png);
      await t.waitFor(page, () => /data-noet-att/.test(window.__noetApp.state.notes.find((x) => x.id === 'd1').html || ''), null, 'the image to go into the text', 8000);
      const id = (await attState(page, 'd1')).atts[0].id;
      /* the attachments panel lists every file of the note; the image's row carries Inline / Attachment */
      await page.evaluate(() => window.__noetExtras.openPanel('atts'));
      await t.waitFor(page, () => !!document.querySelector('#__x-panel .att[data-img="1"] .xseg'), null, 'the panel to list the image with its switch');
      const g = await page.evaluate(() => Array.from(document.querySelectorAll('#__x-panel .att[data-img="1"] .xseg[data-seg="place"] button')).map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent, on: b.getAttribute('aria-checked'), h: Math.round(r.height), l: Math.round(r.left), r: Math.round(r.right) }; }));
      t.expect(g.length === 2 && g[0].t === 'Inline' && g[0].on === 'true' && g[1].t === 'Attachment' && g[1].on === 'false' && g.every((x) => x.h >= 44 && x.l >= 0 && x.r <= 390),
        'the image row: Inline (chosen) and Attachment, 44px targets on screen (' + JSON.stringify(g) + ')');
      await t.tap(page, '#__x-panel .att[data-img="1"] [data-place="attached"]', 'the row\'s Attachment');
      await t.waitFor(page, (aid) => !(window.__noetApp.state.notes.find((x) => x.id === 'd1').html || '').includes(aid) && !!document.querySelector('.dk-atts .dk-att[data-img="1"]') && document.querySelector('#__x-panel [data-place="attached"]').getAttribute('aria-checked') === 'true', id, 'Attachment to take the image out of the text, the panel staying open');
      await t.tap(page, '#__x-panel .att[data-img="1"] [data-place="inline"]', 'the row\'s Inline');
      await t.waitFor(page, (aid) => (window.__noetApp.state.notes.find((x) => x.id === 'd1').html || '').includes('data-noet-att="' + aid + '"') && !document.querySelector('.dk-atts .dk-att'), id, 'Inline to put it back in the text');
      await t.waitFor(page, (aid) => { const i = document.querySelector('#ed img[data-noet-att="' + aid + '"]'); return !!i && i.complete && i.naturalWidth === 48; }, id, 'the image to render in the text again', 8000);
      await t.tap(page, '#__x-panel button.x', 'the panel\'s ×');
      await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'the panel to close');
      await t.reload(page);
      const s = await attState(page, 'd1');
      t.expect(s.atts.length === 1 && s.atts[0].id === id && s.atts[0].inline && s.html.includes('data-noet-att="' + id + '"'), 'after reload: the same image, inline (' + JSON.stringify(s) + ')');
    } finally { rmSync(fx.dir, { recursive: true, force: true }); }
  } },

  { name: 'attach: an image\'s place is read from the text, not its flag', run: async (t) => {
    /* the synced library's real shape: the sync engine's toBody() never carried `inline`, so an
       image in the text arrives unflagged (5,402 of 5,879 on 2026-11-05) and used to show twice */
    const seed = seedState(), now = Date.now();
    seed.notes[0].html = '<p>Synced bench note.</p><div><img data-noet-att="im-synced" alt="synced.png"></div>';
    seed.notes[0].attachments = [
      { id: 'im-synced', name: 'synced.png', type: 'image/png', size: 2048, added: now, local: false },
      { id: 'im-loose', name: 'loose.png', type: 'image/png', size: 2048, added: now, local: false, inline: true },
      { id: 'doc-1', name: 'manual.pdf', type: 'application/pdf', size: 4096, added: now, local: false }
    ];
    const page = await t.open(Object.assign({}, DESK, { seed }));
    await t.waitFor(page, () => document.querySelectorAll('.dk-atts .dk-att').length > 0, null, 'the attachment row');
    const chips = await page.evaluate(() => Array.from(document.querySelectorAll('.dk-atts .dk-attname')).map((e) => e.textContent));
    t.expect(JSON.stringify(chips) === '["loose.png","manual.pdf"]', 'the row lists the image that is not in the text and the document, not the image in the text (' + JSON.stringify(chips) + ')');
    await page.evaluate(() => window.__noetExtras.openPanel('atts'));
    await t.waitFor(page, () => document.querySelectorAll('#__x-panel .att').length === 3, null, 'the panel to list every file of the note');
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#__x-panel .att')).map((r) => { const on = r.querySelector('.xseg [aria-checked="true"]'); return r.querySelector('.nm').textContent + ':' + (on ? on.dataset.place : '-'); }));
    t.expect(JSON.stringify(rows) === '["synced.png:inline","loose.png:attached","manual.pdf:-"]', 'each image\'s switch says where it is; a document has none (' + JSON.stringify(rows) + ')');
  } }
];

/* ---- Thumbnail or Large, ordinary zips, pop-out (2026-11-05, the owner: "It needs to be able to support
   words, photos, words, photos, etc... The images must be large enough to allow the person to follow
   along and understand."). Large = data-noet-size="large" on the img in the note's TEXT (it syncs
   with it); the full width of the text, its own shape, never past its own pixels. Import reads the
   zip's central directory and inflates (noet-zip.js) and says what it left out. The pop-out is
   pop.html: read-only, fed by the noet window over BroadcastChannel. Real choosers, clicks, taps. */
const ZU = { wide: 'aaaaaaaa-1111-4111-8111-000000000001', small: 'aaaaaaaa-1111-4111-8111-000000000002', thumb: 'aaaaaaaa-1111-4111-8111-000000000003', ghost: 'aaaaaaaa-1111-4111-8111-00000000000f' };
const HOWTO_TITLE = 'Reset a locked-out password';
/* a zip as Finder's Compress writes one: every entry deflated, sizes in data descriptors (0 in the
   local header), names under the zipped folder, plus a __MACOSX resource fork */
function finderZip(entries) {
  const h16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
  const h32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
  const parts = [], central = []; let off = 0;
  for (const [name, data0] of entries) {
    const dir = name.endsWith('/'), data = Buffer.from(data0 || ''), body = dir ? Buffer.alloc(0) : zlib.deflateRawSync(data), crc = dir ? 0 : zlib.crc32(data);
    const nm = Buffer.from(name, 'utf8'), method = dir ? 0 : 8, flags = dir ? 0x800 : 0x808;
    const local = Buffer.concat([h32(0x04034b50), h16(20), h16(flags), h16(method), h16(0), h16(0), h32(0), h32(0), h32(0), h16(nm.length), h16(0), nm]);
    const desc = dir ? Buffer.alloc(0) : Buffer.concat([h32(0x08074b50), h32(crc), h32(body.length), h32(data.length)]);
    parts.push(local, body, desc);
    central.push(Buffer.concat([h32(0x02014b50), h16(20), h16(20), h16(flags), h16(method), h16(0), h16(0), h32(crc), h32(body.length), h32(data.length), h16(nm.length), h16(0), h16(0), h16(0), h16(0), h32(0), h32(off), nm]));
    off += local.length + body.length + desc.length;
  }
  const cd = Buffer.concat(central);
  return Buffer.concat([...parts, cd, h32(0x06054b50), h16(0), h16(0), h16(entries.length), h16(entries.length), h32(cd.length), h32(off), h16(0)]);
}
/* the how-to an agent writes: words, a wide screenshot (Large), words, a small dialog (Large: shown
   at its own size, never blown up), words, a thumbnail, and a reference the manifest lacks */
const howtoFixture = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-zip-'));
  const md = '# ' + HOWTO_TITLE + '\n\nOpen Active Directory Users and Computers.\n\n{{attachment:' + ZU.wide + '|step-1.png|large}}\n\n'
    + 'Type the temporary password twice.\n\n{{attachment:' + ZU.small + '|step-2.png|large}}\n\nThe confirmation looks like this.\n\n{{attachment:' + ZU.thumb + '|step-3.png}}\n\n'
    + 'Then {{attachment:' + ZU.ghost + '|ghost.png}} tell the user.\n';
  const manifest = JSON.stringify([{ id: ZU.wide, name: 'step-1.png', type: 'image/png' }, { id: ZU.small, name: 'step-2.png', type: 'image/png' }, { id: ZU.thumb, name: 'step-3.png', type: 'image/png' }]);
  const zip = finderZip([['Windows admin/', ''], ['Windows admin/Reset a password.md', md], ['Windows admin/__migration/', ''],
    ['Windows admin/__migration/manifest.json', manifest],
    ['Windows admin/__migration/' + ZU.wide + '__step-1.png', solidPng(1400, 600, [52, 101, 164])],
    ['Windows admin/__migration/' + ZU.small + '__step-2.png', solidPng(300, 180, [200, 120, 40])],
    ['Windows admin/__migration/' + ZU.thumb + '__step-3.png', solidPng(500, 400, [60, 140, 90])],
    ['Windows admin/reset-policy.pdf', '%PDF-1.4 policy'], ['__MACOSX/Windows admin/._Reset a password.md', 'rsrc']]);
  const file = path.join(dir, 'Windows admin.zip');
  writeFileSync(file, zip);
  return { dir, file };
};
/* the note's images as the page shows them: size attribute, drawn box, natural size; #ed's content width */
const imgBoxes = (page) => page.evaluate(() => {
  const ed = document.getElementById('ed'), cs = getComputedStyle(ed);
  return { ed: ed.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
    imgs: Array.from(ed.querySelectorAll('img[data-noet-att]')).map((i) => { const r = i.getBoundingClientRect(); return { id: i.getAttribute('data-noet-att'), large: i.getAttribute('data-noet-size') === 'large', w: Math.round(r.width), h: Math.round(r.height), nw: i.naturalWidth, nh: i.naturalHeight }; }) };
});
async function importZip(t, page, file) {
  await openSettings(t, page);
  const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.press(page, '.dk-act[data-act="import"]', 'Import .md or .zip')]);
  await ch.setFiles(file);
  await t.waitFor(page, (title) => !window.__noetApp.state.settingsOpen && window.__noetApp.state.notes.some((n) => n.title === title), HOWTO_TITLE, 'the zip\'s note to be imported', 12000);
}
/* n inline images in #ed, every one drawn from its stored bytes */
const loaded = (page, n) => page.waitForFunction((k) => { const l = Array.from(document.querySelectorAll('#ed img[data-noet-att]')); return l.length === k && l.every((i) => i.complete && i.naturalWidth > 0); }, n, { timeout: 10000 });

const SIZE_CHECKS = [
  { name: 'import: an ordinary (deflated) zip brings in text, screenshots and their sizes', run: async (t) => {
    const fx = howtoFixture();
    try {
      const page = await t.open(Object.assign({}, DESK, { files: true }));
      await importZip(t, page, fx.file);
      await loaded(page, 3);
      const n = await page.evaluate((title) => { const a = window.__noetApp, x = a.state.notes.find((k) => k.title === title); return { id: x.id, html: x.html, folder: (a.state.folders.find((f) => f.id === x.folder) || {}).name, atts: x.attachments.map((m) => m.id + ':' + m.local), active: a.state.activeId === x.id }; }, HOWTO_TITLE);
      const at = (s) => n.html.indexOf(s);
      t.expect(n.active && n.folder === 'Windows admin', 'the note opens, filed in the zip\'s folder (' + JSON.stringify({ folder: n.folder, active: n.active }) + ')');
      t.expect(JSON.stringify(n.atts) === JSON.stringify([ZU.wide + ':true', ZU.small + ':true', ZU.thumb + ':true']), 'the three images in the manifest are attached, their bytes kept on this device (' + JSON.stringify(n.atts) + ')');
      t.expect(at('Open Active Directory') < at(ZU.wide) && at(ZU.wide) < at('Type the temporary') && at('Type the temporary') < at(ZU.small) && at(ZU.small) < at('The confirmation') && at('The confirmation') < at(ZU.thumb),
        'words, picture, words, picture: each image stands where its token was (' + n.html.slice(0, 200) + ')');
      const b = await imgBoxes(page), by = (id) => b.imgs.find((i) => i.id === id);
      const W = by(ZU.wide), S = by(ZU.small), T = by(ZU.thumb);
      t.expect(W.large && S.large && !T.large, '|large made those two Large; no flag stayed a thumbnail (' + JSON.stringify(b.imgs) + ')');
      t.expect(Math.abs(W.w - b.ed) <= 1 && Math.abs(W.h / W.w - 600 / 1400) < 0.01, 'the wide screenshot fills the text\'s width and keeps its shape (' + JSON.stringify({ W, ed: b.ed }) + ')');
      t.expect(S.w <= S.nw + 2 && S.w >= S.nw, 'a small Large screenshot shows at its own size, never blown up (' + JSON.stringify(S) + ')');
      t.expect(T.h <= 134, 'the thumbnail stays a thumbnail (' + JSON.stringify(T) + ')');
      const toast = await t.waitFor(page, () => Array.from(document.querySelectorAll('#__x-toasts .t')).map((x) => x.textContent).find((x) => /^Imported 1 note\./.test(x)) || false, null, 'the import to say what it brought in');
      t.expect(/reset-policy\.pdf \(not a note\)/.test(toast) && /ghost\.png \(not in the zip's manifest\)/.test(toast) && !/MACOSX|\._Reset/.test(toast),
        'it names what it left out (a file that is not a note, a reference with no image), never Finder\'s junk: "' + toast + '"');
      /* the sizes are in the stored text: a reload shows them the same */
      await t.reload(page);
      await loaded(page, 3);
      const r = await imgBoxes(page), rw = r.imgs.find((i) => i.id === ZU.wide);
      t.expect(rw.large && Math.abs(rw.w - r.ed) <= 1 && r.imgs.filter((i) => i.large).length === 2, 'after reload: the same two Large, the wide one the text\'s width (' + JSON.stringify(r) + ')');
    } finally { rmSync(fx.dir, { recursive: true, force: true }); }
  } },

  { name: 'import: a Large screenshot fills the phone\'s width @390', run: async (t) => {
    const fx = howtoFixture();
    try {
      const page = await t.open(Object.assign({}, PHONE, { files: true }));
      await importZip(t, page, fx.file);
      const nid = await page.evaluate((title) => window.__noetApp.state.notes.find((n) => n.title === title).id, HOWTO_TITLE);
      if (await page.evaluate(() => document.documentElement.getAttribute('data-tk-pane') !== 'editor')) await t.tap(page, '.tk-listitem[data-tk-id="' + nid + '"]', 'the imported note\'s row');
      await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'the imported note to open on the phone');
      await loaded(page, 3);
      const b = await imgBoxes(page), W = b.imgs.find((i) => i.id === ZU.wide);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      t.expect(W.large && Math.abs(W.w - b.ed) <= 1 && b.ed > 300 && over <= 0, 'the wide screenshot is the width of the phone\'s text, nothing runs off the side (' + JSON.stringify({ W, ed: b.ed, over }) + ')');
    } finally { rmSync(fx.dir, { recursive: true, force: true }); }
  } },

  { name: 'attach: Thumbnail / Large switches in the viewer and survives reload', run: async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-size-')), png = path.join(dir, 'wide-shot.png');
    writeFileSync(png, solidPng(1300, 520, [52, 101, 164]));
    try {
      const page = await t.open(Object.assign({}, DESK, { files: true }));
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-imgbtn', 'the eyebrow\'s Insert image')]);
      await ch.setFiles(png);
      await loaded(page, 1);
      let b = await imgBoxes(page);
      t.expect(!b.imgs[0].large && b.imgs[0].h <= 134, 'a new inline image is a thumbnail (' + JSON.stringify(b.imgs[0]) + ')');
      await t.click(page, '#ed img[data-noet-att]', 'the inline image');
      await t.waitFor(page, () => { const g = document.querySelector('#__x-viewer .xv-grp[data-grp="size"]'), on = g && g.querySelector('[aria-checked="true"]'); return !!on && !g.hidden && on.dataset.size === 'thumb'; }, null, 'the viewer\'s Size to show Thumbnail');
      await t.click(page, '#__x-viewer .xv-foot [data-size="large"]', 'the viewer\'s Large');
      await t.waitFor(page, () => /data-noet-size="large"/.test(window.__noetApp.active().html), null, 'Large to be saved into the note\'s text');
      b = await imgBoxes(page);
      const said = await page.evaluate(() => document.querySelector('#__x-viewer .xv-said').textContent);
      t.expect(Math.abs(b.imgs[0].w - b.ed) <= 1 && said === 'wide-shot.png now shows large in the note.', 'Large: the text\'s width at once, and the viewer says so (' + JSON.stringify({ img: b.imgs[0], ed: b.ed, said }) + ')');
      /* Attachment hides Size (a chip has no size); Inline brings it back */
      await t.click(page, '#__x-viewer .xv-foot [data-place="attached"]', 'the viewer\'s Attachment');
      await t.waitFor(page, () => document.querySelector('#__x-viewer .xv-grp[data-grp="size"]').hidden === true, null, 'Size to hide for an attachment');
      await t.click(page, '#__x-viewer .xv-foot [data-place="inline"]', 'the viewer\'s Inline');
      await t.waitFor(page, () => document.querySelector('#__x-viewer .xv-grp[data-grp="size"]').hidden === false, null, 'Size to come back when it is in the text again');
      await t.click(page, '#__x-viewer .xv-foot [data-size="large"]', 'Large again');
      await t.waitFor(page, () => /data-noet-size="large"/.test(window.__noetApp.active().html), null, 'Large saved again');
      await page.keyboard.press('Escape');
      await t.reload(page);
      await loaded(page, 1);
      b = await imgBoxes(page);
      t.expect(b.imgs[0].large && Math.abs(b.imgs[0].w - b.ed) <= 1, 'after reload: still Large, the text\'s width (' + JSON.stringify(b) + ')');
      /* and back: Thumbnail, which also survives a reload */
      await t.click(page, '#ed img[data-noet-att]', 'the Large image');
      await t.waitFor(page, () => { const on = document.querySelector('#__x-viewer .xv-grp[data-grp="size"] [aria-checked="true"]'); return !!on && on.dataset.size === 'large'; }, null, 'the viewer to read Large from the text');
      await t.click(page, '#__x-viewer .xv-foot [data-size="thumb"]', 'the viewer\'s Thumbnail');
      await t.waitFor(page, () => !/data-noet-size/.test(window.__noetApp.active().html), null, 'Thumbnail to take the size off the text');
      await page.keyboard.press('Escape');
      await t.reload(page);
      await loaded(page, 1);
      b = await imgBoxes(page);
      t.expect(!b.imgs[0].large && b.imgs[0].h <= 134, 'after reload: a thumbnail again (' + JSON.stringify(b.imgs[0]) + ')');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },

  { name: 'attach: the phone sizes an image in the attachments panel', run: async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-size-')), png = path.join(dir, 'dialog.png');
    writeFileSync(png, solidPng(900, 500, [120, 60, 160]));
    try {
      const page = await t.open(Object.assign({}, PHONE, { files: true }));
      await t.tap(page, '.tk-listitem[data-tk-id="d1"]', 'note d1');
      await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'the note to open');
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.tap(page, '.tk-pill .dk-tbimg', 'the bar\'s Insert image')]);
      await ch.setFiles(png);
      await loaded(page, 1);
      await page.evaluate(() => window.__noetExtras.openPanel('atts'));
      await t.waitFor(page, () => !!document.querySelector('#__x-panel .att[data-img="1"] .xseg[data-seg="size"]'), null, 'the panel row to carry Thumbnail / Large');
      const g = await page.evaluate(() => Array.from(document.querySelectorAll('#__x-panel .att[data-img="1"] .xseg[data-seg="size"] button')).map((x) => { const r = x.getBoundingClientRect(); return { t: x.textContent, on: x.getAttribute('aria-checked'), h: Math.round(r.height), l: Math.round(r.left), r: Math.round(r.right) }; }));
      t.expect(g.length === 2 && g[0].t === 'Thumbnail' && g[0].on === 'true' && g[1].t === 'Large' && g.every((x) => x.h >= 44 && x.l >= 0 && x.r <= 390), 'Thumbnail (chosen) and Large, 44px targets on screen (' + JSON.stringify(g) + ')');
      await t.tap(page, '#__x-panel .att[data-img="1"] [data-size="large"]', 'the row\'s Large');
      await t.waitFor(page, () => /data-noet-size="large"/.test(window.__noetApp.state.notes.find((x) => x.id === 'd1').html), null, 'Large to be saved');
      await t.tap(page, '#__x-panel button.x', 'the panel\'s ×');
      await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'the panel to close');
      await t.reload(page);
      await loaded(page, 1);
      const b = await imgBoxes(page);
      t.expect(b.imgs[0].large && Math.abs(b.imgs[0].w - b.ed) <= 1, 'after reload: Large, the phone\'s text width (' + JSON.stringify(b) + ')');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },

  { name: 'popout: the note opens in its own window, follows saves, and its Large images follow the window', run: async (t) => {
    const fx = howtoFixture();
    /* a reload with a slow library read (the store's `ready` settles 2 s late, as on a big library):
       a window that asks during it must never be told its note is gone */
    const slowBoot = () => {
      if (sessionStorage.getItem('noet.test.slowBoot') !== '1') return;
      let P;
      Object.defineProperty(window, '__noetPlatform', { configurable: true, get: () => P,
        set: (v) => { const r = v.ready; v.ready = Promise.resolve(r).then((x) => new Promise((res) => setTimeout(() => res(x), 2000))); P = v; } });
    };
    try {
      const page = await t.open(Object.assign({}, DESK, { files: true, init: slowBoot }));
      await importZip(t, page, fx.file);
      await loaded(page, 3);
      const id = await page.evaluate(() => window.__noetApp.state.activeId);
      /* the eyebrow's button opens it */
      const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-popbtn', 'the eyebrow\'s Open in new window')]);
      await pop.waitForFunction(() => document.body.getAttribute('data-state') === 'live' && document.querySelectorAll('#body img[data-noet-att]').length === 3 && Array.from(document.querySelectorAll('#body img[data-noet-att]')).every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 10000 });
      const p0 = await pop.evaluate(() => ({ url: location.pathname + location.hash, title: document.getElementById('title').textContent, st: document.getElementById('st').textContent, app: typeof window.__noetApp, store: typeof window.__noetPlatform, scripts: document.querySelectorAll('script[src]').length }));
      t.expect(p0.url === '/pop.html#' + id && p0.title === HOWTO_TITLE && p0.st === 'Read only · follows your edits in noet', 'the window shows this note and says it is read-only (' + JSON.stringify(p0) + ')');
      t.expect(p0.app === 'undefined' && p0.store === 'undefined' && p0.scripts === 0, 'it loads no app code: no store, no lock, nothing that can write the library (' + JSON.stringify(p0) + ')');
      /* resizing the window: Large pictures follow it, never past their own pixels; thumbnails stay */
      const at = async (w) => {
        await pop.setViewportSize({ width: w, height: 800 }); await sleep(120);
        return pop.evaluate((Z) => {
          const g = (k) => { const b = document.querySelector('#body img[data-noet-att="' + k + '"]').getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
          return { body: document.getElementById('body').clientWidth, wide: g(Z.wide), small: g(Z.small), thumb: g(Z.thumb) };
        }, ZU);
      };
      const narrow = await at(520), wide = await at(1700);
      t.expect(Math.abs(narrow.wide.w - narrow.body) <= 1 && narrow.small.w <= 302 && narrow.thumb.h <= 134, 'narrow window: the wide Large fills it, the small one keeps its size, the thumbnail stays small (' + JSON.stringify(narrow) + ')');
      t.expect(wide.wide.w > narrow.wide.w + 300 && wide.wide.w <= 1402 && wide.wide.w < wide.body, 'wide window: the Large grows with it up to its own 1400px and no further (' + JSON.stringify(wide) + ')');
      /* an edit in noet reaches the window once it is saved */
      await page.bringToFront();
      const p = await page.evaluate(() => { const d = Array.from(document.querySelectorAll('#ed > *')).find((e) => /Type the temporary/.test(e.textContent)); const r = document.createRange(); r.selectNodeContents(d); const q = r.getClientRects(), l = q[q.length - 1]; return { x: l.right + 2, y: l.top + l.height / 2 }; });
      await page.mouse.click(p.x, p.y);
      await page.keyboard.type(' POPFOLLOW');
      await pop.waitForFunction(() => document.getElementById('body').textContent.includes('POPFOLLOW'), null, { timeout: 8000 });
      const after = await page.evaluate(() => { const h = window.__noetApp.active().html; return { typed: (h.match(/POPFOLLOW/g) || []).length, imgs: (h.match(/<img /g) || []).length, large: (h.match(/data-noet-size="large"/g) || []).length }; });
      t.expect(JSON.stringify(after) === '{"typed":1,"imgs":3,"large":2}', 'the window followed the save; the note holds the typed text once and its pictures as they were (' + JSON.stringify(after) + ')');
      /* the noet window reloads: the pop-out keeps its copy, is never told the note is gone, and follows again */
      await page.evaluate(() => sessionStorage.setItem('noet.test.slowBoot', '1'));
      const watching = (async () => { const seen = new Set(), end = Date.now() + 7000; while (Date.now() < end) { seen.add(await pop.evaluate(() => document.getElementById('st').textContent).catch(() => '')); await sleep(60); } return Array.from(seen); })();
      await t.reload(page);
      const seen = await watching;
      t.expect(!seen.some((x) => /deleted|not open/.test(x)), 'through the reload the window never says the note is gone (' + JSON.stringify(seen) + ')');
      await page.evaluate(() => { const a = window.__noetApp, n = a.active(); a.setState({ notes: a.state.notes.map((x) => x.id === n.id ? Object.assign({}, x, { title: x.title + ' (AD)', updated: Date.now() }) : x) }, () => a.persist()); });
      await pop.waitForFunction(() => document.getElementById('title').textContent.endsWith('(AD)') && document.body.getAttribute('data-state') === 'live', null, { timeout: 8000 });
      /* More › Open in new window opens it too */
      await pop.close();
      await t.click(page, '.dk-morebtn', 'More');
      await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="more"]'), null, 'the More menu');
      const [pop2] = await Promise.all([page.context().waitForEvent('page', { timeout: 8000 }), t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: 'Open in new window' }).first(), 'More › Open in new window')]);
      await pop2.waitForFunction((title) => document.body.getAttribute('data-state') === 'live' && document.getElementById('title').textContent === title + ' (AD)', HOWTO_TITLE, { timeout: 10000 });
      await pop2.close();
    } finally { rmSync(fx.dir, { recursive: true, force: true }); }
  } },

  { name: 'popout: a note\'s html cannot run script in the window (svg/mathml links, js: on any element)', run: async (t) => {
    const page = await t.open(DESK);
    const pop = await page.context().newPage();
    await pop.goto(new URL('/pop.html#xss-note', page.url()).href);
    await pop.evaluate(() => { window.__pwned = 0; });
    const evil = '<p>ok-text</p>' +
      '<svg><a xlink:href="javascript:window.opener=0;top.__pwned=1"><text x="0" y="15">svg-link</text></a></svg>' +
      '<svg><a href="javascript:top.__pwned=2"><text y="15">svg-href</text></a><animate attributeName="href" to="javascript:top.__pwned=3"/></svg>' +
      '<math><mtext><a href="javascript:top.__pwned=4">math-link</a></mtext></math>' +
      '<div><span data-x="1" formaction="javascript:top.__pwned=5">span</span></div>' +
      '<p><a id="tab" href="java&#x09;script:top.__pwned=6">tab-link</a> <a id="nl" href="java&#10;script:top.__pwned=7">nl-link</a> <a id="sp" href=" &#1;javascript:top.__pwned=8">ctl-link</a></p>' +
      '<a href="https://example.org/">safe-link</a>';
    await page.evaluate((html) => { const c = new BroadcastChannel('noet-pop'); c.postMessage({ t: 'note', id: 'xss-note', title: 'XSS', html, updated: Date.now(), files: {} }); }, evil);
    await pop.waitForFunction(() => document.getElementById('body').textContent.includes('ok-text'), null, { timeout: 8000 });
    const r = await pop.evaluate(() => {
      const b = document.getElementById('body');
      const bad = Array.from(b.querySelectorAll('*')).filter((el) => Array.from(el.attributes).some((a) => /^(javascript|vbscript|data):/i.test(a.value.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, ''))));
      return { svg: b.querySelectorAll('svg,math,animate,set').length, bad: bad.length, safe: !!b.querySelector('a[href="https://example.org/"]') };
    });
    for (const sel of ['svg a', 'math a', 'a#tab', 'a#nl', 'a#sp']) { const el = await pop.$('#body ' + sel); if (el) await el.click({ force: true }).catch(() => {}); }
    await sleep(200);
    const pwned = await pop.evaluate(() => window.__pwned);
    await pop.close();
    t.expect(r.svg === 0 && r.bad === 0 && r.safe && pwned === 0, 'svg/mathml dropped, no script-url attribute survives, plain links kept, nothing ran (' + JSON.stringify(Object.assign({ pwned }, r)) + ')');
  } },

  { name: 'popout: never offered on the phone layout or in the iOS app', run: async (t) => {
    const page = await t.open(PHONE);
    await t.tap(page, '.tk-listitem[data-tk-id="d1"]', 'note d1');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'the note to open');
    const ph = await page.evaluate(() => ({ btn: document.querySelectorAll('.dk-popbtn').length, ok: window.__noetApp.popOutOk() }));
    t.expect(ph.btn === 0 && ph.ok === false, 'the phone layout has no Open in new window (' + JSON.stringify(ph) + ')');
    /* the iOS app (iPad: the desk layout): the native store says so */
    const desk = await t.open(DESK);
    const d0 = await desk.evaluate(() => ({ btn: document.querySelectorAll('.dk-eyebrow .dk-popbtn').length, ok: window.__noetExtras.popOutAvailable() }));
    const d1 = await desk.evaluate(() => { const s = window.__noetPlatform.store, was = s.native; s.native = true; try { return window.__noetExtras.popOutAvailable(); } finally { s.native = was; } });
    t.expect(d0.btn === 1 && d0.ok === true && d1 === false, 'the desk web copy offers it; the iOS app does not (' + JSON.stringify({ d0, ios: d1 }) + ')');
  } }
];

/* ------------------------------------------------- paste, import, hostile html ---- */
/* a REAL paste: the page's own Cmd-C fills the clipboard with these flavours, then Cmd-V */
async function realPaste(page, plain, html) {
  await page.evaluate((d) => { document.addEventListener('copy', (e) => { e.clipboardData.setData('text/plain', d.plain); if (d.html) e.clipboardData.setData('text/html', d.html); e.preventDefault(); }, { once: true }); }, { plain, html });
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
}
/* #ed in reading order: each run of text outside tables, each table as its rows */
const outline = (page) => page.evaluate(() => {
  const out = [];
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { const x = c.nodeValue.replace(/\u00a0/g, ' '); if (x.trim()) out.push(x); }
      else if (c.nodeName === 'TABLE') out.push(Array.from(c.rows, (r) => Array.from(r.cells, (k) => k.textContent)));
      else walk(c);
    }
  };
  walk(document.getElementById('ed'));
  return out;
});
const emptyD1 = () => { const s = seedState(); s.notes[0].html = ''; return s; };
/* every payload records its name in window.__pwn if it runs */
const HOSTILE = '<p>KEEP-before</p><img src="data:image/png;base64,xxxx" onerror="P(\'img\')"><script>P(\'script\')</script>'
  + '<svg onload="P(\'svg\')"><a xlink:href="javascript:P(\'svglink\')"><text y="10">s</text></a></svg>'
  + '<p><a href="javascript:P(\'js\')">link-one</a> <a href="JaVa&#9;ScRiPt:P(\'js2\')">link-two</a></p>'
  + '<iframe srcdoc="<script>parent.P(\'frame\')</script>"></iframe><details open ontoggle="P(\'toggle\')"><summary>sum</summary></details>'
  + '<video><source src="data:video/mp4;base64,xxxx" onerror="P(\'source\')"></video><input autofocus onfocus="P(\'focus\')">'
  + '<col><img src="data:image/png;base64,yyyy" onerror="P(\'col\')">'
  + '<math><mtext><table><mglyph><style><img src="data:image/png;base64,zzzz" onerror="P(\'mxss\')"></style></mglyph></table></mtext></math>'
  + '<p onmouseover="P(\'hover\')">HOVER-me</p><p>KEEP-after</p>';
const PWN_INIT = () => { window.__pwn = []; window.P = (x) => window.__pwn.push(x); };
const dirt = (page, sel) => page.evaluate((q) => {
  const all = Array.from(document.querySelectorAll(q + ' *'));
  return all.filter((e) => /^(script|iframe|svg|math|style)$/i.test(e.localName)).map((e) => e.localName)
    .concat(all.flatMap((e) => Array.from(e.attributes).filter((a) => /^on|^srcdoc$/i.test(a.name) || /^\s*java\s*script:/i.test(a.value)).map((a) => e.localName + '[' + a.name + ']')));
}, sel);
/* formatting the app and its writers really store, in the browser's own serialization */
const RICH = '<h1>Title one</h1><h2>Two</h2><div><strong>bold</strong> <b>b</b> <em>em</em> <i>i</i> <u>u</u> <s>s</s> <mark>mark</mark> <code>a &lt; b</code></div>'
  + '<pre><code>x = 1\n  y = 2</code></pre><blockquote>quoted</blockquote><ul><li>one<ul><li>nested</li></ul></li></ul><ol><li>first</li></ol><hr>'
  + '<table><tbody><tr><th colspan="2">head</th></tr><tr><td>a</td><td><br></td></tr></tbody></table>'
  + '<div><a href="https://example.com/?q=1&amp;r=2">web</a> <a href="mailto:a@example.com">mail</a> <a href="obsidian://open?vault=v">app</a> <a href="#two">anchor</a></div>'
  + '<div><a href="#att-abcdef12" data-noet-att-link="abcdef12">📎 file.pdf</a> <span style="color: rgb(243, 139, 168);">red</span> <font color="#a6e3a1">green</font></div>'
  + '<div><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="dot &quot;q&quot;" style="max-width:100%;border-radius:8px;margin:4px 0;" data-noet-size="large"></div><div><br></div>';

/* attachments that would run on the app's origin if shown under their own type; each one leaves
   a mark in the origin's localStorage if it does */
const MARK = (k) => 'localStorage.setItem("pwn-' + k + '","1")';
const EVIL = [
  { name: 'page.html', mimeType: 'text/html', body: '<script>' + MARK('html') + '</script>' },
  { name: 'doc.xml', mimeType: 'application/xhtml+xml', body: '<html xmlns="http://www.w3.org/1999/xhtml"><script>' + MARK('xml') + '</script></html>' },
  { name: 'sheet.pdf', mimeType: 'text/html', body: '<script>' + MARK('pdf') + '</script>' },
  { name: 'odd.bin', mimeType: 'video/x+xml', body: '<html xmlns="http://www.w3.org/1999/xhtml"><script>' + MARK('video') + '</script></html>' },
];
const SVG = { name: 'drawing.svg', mimeType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30" onload=\'' + MARK('svg') + '\'><rect width="40" height="30" fill="red"/></svg>' };
const GOOD = [
  { name: 'dot.png', mimeType: 'image/png', body: Buffer.from(PNG_1PX, 'base64'), type: 'image/png' },
  { name: 'words.txt', mimeType: 'text/plain', body: 'plain words', type: 'text/plain' },
  { name: 'paper.pdf', mimeType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n', type: 'application/pdf' },
];
const marks = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('pwn-')));
/* window.open, recorded */
const OPEN_INIT = () => { window.__opened = []; const open = window.open.bind(window); window.open = (u, ...a) => { window.__opened.push(String(u)); return open(u, ...a); }; };

const DATA_CHECKS = [
  { name: 'paste: text around markdown and TSV tables is all kept, in order', run: async (t) => {
    const page = await t.open(Object.assign({}, DESK, { seed: emptyD1() }));
    const md = 'Intro line <x> & co\n\n| Name | Qty |\n| --- | --- |\n| apple | 3 |\n\nBetween the two.\n| k | v |\n| - | - |\n| a | b |\nOutro line.\n';
    const want = ['Intro line <x> & co', [['Name', 'Qty'], ['apple', '3']], 'Between the two.', [['k', 'v'], ['a', 'b']], 'Outro line.'];
    const tsv = 'Before the sheet\nName\tQty\npear\t4\nAfter the sheet';
    const wantTsv = ['Before the sheet', [['Name', 'Qty'], ['pear', '4']], 'After the sheet'];
    for (const [what, plain, html, exp] of [['markdown', md, '', want], ['tab-separated', tsv, '', wantTsv], ['markdown with a table-free html flavour', md, '<div>' + 'as html' + '</div>', want]]) {
      await page.click('#ed');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await realPaste(page, plain, html);
      await t.waitFor(page, () => !!document.querySelector('#ed table'), null, 'the ' + what + ' paste to land');
      const got = await outline(page);
      t.expect(JSON.stringify(got) === JSON.stringify(exp), what + ': ' + JSON.stringify(got));
    }
    await t.waitFor(page, () => window.__noetApp.state.saveState === 'saved' && /Outro line/.test(window.__noetApp.state.notes.find((n) => n.id === 'd1').html), null, 'the paste to be saved', 6000);
  } },

  { name: 'import: a file with no # heading is titled from its name', run: async (t) => {
    const page = await t.open(DESK);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-title-'));
    const put = (name, data) => { const f = path.join(dir, name); writeFileSync(f, data); return f; };
    const files = [put('Meeting notes.md', '## Agenda\n\nMARK-a\n'), put('file name.md', '# Heading wins\n\nMARK-b\n'), put('Shopping.txt', 'MARK-c\n'),
      put('vault.zip', finderZip([['Vault/Ideas/Obsidian idea v1.2.md', 'MARK-d\n']]))];
    try {
      await openSettings(t, page);
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-act[data-act="import"]', 'Import .md or .zip')]);
      await ch.setFiles(files);
      await t.waitFor(page, () => window.__noetApp.state.notes.some((n) => /MARK-d/.test(n.html)), null, 'the import to land');
      const got = await page.evaluate(() => { const st = window.__noetApp.state; return ['a', 'b', 'c', 'd'].map((k) => { const n = st.notes.find((x) => x.html.includes('MARK-' + k)); return [n.title, (st.folders.find((f) => f.id === n.folder) || {}).name || '']; }); });
      t.expect(JSON.stringify(got.map((g) => g[0])) === JSON.stringify(['Meeting notes', 'Heading wins', 'Shopping', 'Obsidian idea v1.2']), 'titles: ' + JSON.stringify(got));
      t.expect(got[3][1] === 'Ideas', 'the zip\'s folders survive: ' + JSON.stringify(got[3]));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },

  { name: 'security: hostile note html runs nothing (editor, export, pop-out, import)', run: async (t) => {
    const seed = seedState(); seed.notes[0].html = HOSTILE;
    const page = await t.open(Object.assign({}, DESK, { seed, init: PWN_INIT }));
    const ran = async (p, where) => { await sleep(600); const got = await p.evaluate(() => window.__pwn); t.expect(got.length === 0, where + ': ran ' + JSON.stringify(got)); };
    await ran(page, 'on open');
    await page.hover('#ed >> text=HOVER-me');
    for (const l of ['link-one', 'link-two']) { await page.click('#ed >> text=' + l); await page.click('#ed >> text=' + l, { modifiers: ['ControlOrMeta'] }); }
    await ran(page, 'after hovering and clicking');
    let bad = await dirt(page, '#ed');
    t.expect(bad.length === 0, 'nothing runnable is left in the editor: ' + JSON.stringify(bad));
    const text = await page.evaluate(() => document.getElementById('ed').textContent);
    t.expect(/KEEP-before/.test(text) && /KEEP-after/.test(text) && /link-one/.test(text), 'the note\'s words are all there: ' + text);
    await page.evaluate(() => { const a = window.__noetApp; a.toMd(a.state.notes.find((n) => n.id === 'd1')); });
    await ran(page, 'on export');
    /* the pop-out is sent the STORED html, which is still the hostile one */
    const [pop] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }), page.evaluate(() => window.__noetApp.popOutNote('d1'))]);
    await pop.waitForFunction(() => /KEEP-after/.test(document.getElementById('body').textContent), null, { timeout: 8000 });
    await ran(pop, 'in the pop-out window');
    bad = await dirt(pop, '#body');
    t.expect(bad.length === 0, 'nothing runnable is left in the pop-out: ' + JSON.stringify(bad));
    await pop.close();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-xss-'));
    try {
      const f = path.join(dir, 'evil.md');
      writeFileSync(f, '# Evil import\n\n[HOVER-import](http://a"onmouseover="__pwn[0]=1)\n');
      await openSettings(t, page);
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-act[data-act="import"]', 'Import .md or .zip')]);
      await ch.setFiles(f);
      await t.waitFor(page, () => /HOVER-import/.test(document.getElementById('ed').textContent), null, 'the hostile import to open');
      await page.hover('#ed >> text=HOVER-import');
      await ran(page, 'on an imported link');
      const stored = await page.evaluate(() => window.__noetApp.state.notes.find((n) => n.title === 'Evil import').html);
      t.expect(!/onmouseover=/.test(stored), 'the import stores no handler: ' + stored);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },

  { name: 'security: a rich note loads and saves unchanged', run: async (t) => {
    const seed = seedState(); seed.notes[0].html = RICH;
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const live = await page.evaluate(() => document.getElementById('ed').innerHTML);
    t.expect(live === RICH, 'the editor holds exactly the stored html: ' + live);
    await page.click('#ed >> text=Title one');
    await page.keyboard.press('End');
    await page.keyboard.type('Z');
    await t.waitFor(page, () => window.__noetApp.state.saveState === 'saved' && /Title oneZ/.test(window.__noetApp.state.notes.find((n) => n.id === 'd1').html), null, 'the edit to be saved', 6000);
    const saved = await page.evaluate(() => window.__noetApp.state.notes.find((n) => n.id === 'd1').html);
    t.expect(saved === RICH.replace('Title one', 'Title oneZ'), 'only the typed letter differs after a save: ' + saved);
  } },

  { name: 'security: no attachment runs script on the app origin (preview, Open, image tab, pop-out)', run: async (t) => {
    const page = await t.open(Object.assign({}, DESK, { files: true, init: OPEN_INIT }));
    const file = (f) => ({ name: f.name, mimeType: f.mimeType, buffer: Buffer.from(f.body) });
    const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-attach', 'the eyebrow\'s Attach')]);
    await ch.setFiles(EVIL.concat(GOOD).map(file));
    const atts = () => page.evaluate(() => window.__noetApp.state.notes.find((n) => n.id === 'd1').attachments || []);
    await t.waitFor(page, (n) => (window.__noetApp.state.notes.find((x) => x.id === 'd1').attachments || []).length === n, EVIL.length + GOOD.length, 'the files to be attached');
    await page.click('#ed');
    const [ic] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-imgbtn', 'the eyebrow\'s Insert image')]);
    await ic.setFiles(file(SVG));
    await t.waitFor(page, () => { const i = document.querySelector('#ed img[data-noet-att]'); return !!i && i.complete && i.naturalWidth === 40; }, null, 'the SVG to show in the note');

    /* an SVG attached as a file still gets its thumbnail on the chip */
    const [more] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-attach', 'the eyebrow\'s Attach')]);
    await more.setFiles(file(Object.assign({}, SVG, { name: 'chip.svg' })));
    const thumb = await t.waitFor(page, () => { const b = Array.from(document.querySelectorAll('.dk-att')).find((x) => x.textContent.includes('chip.svg')), c = b && b.querySelector('.dk-attthumb[data-on="1"]'); return !!c && getComputedStyle(c).backgroundImage; }, null, 'the SVG chip\'s thumbnail');
    const drawn = await page.evaluate((bg) => new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth); i.onerror = () => res(0); i.src = (/^url\("?(.*?)"?\)$/.exec(bg) || [])[1] || ''; }), thumb);
    t.expect(drawn === 40, 'the thumbnail is the picture: ' + thumb.slice(0, 60));
    /* "Open image in new tab" on the picture in the note: navigate to exactly its src */
    const src = await page.evaluate(() => document.querySelector('#ed img[data-noet-att]').src);
    const tab = await page.context().newPage();
    await tab.goto(src).catch(() => {});
    await sleep(500);
    await tab.close();
    t.expect((await marks(page)).length === 0, 'the note\'s image, opened in its own tab, ran: ' + (await marks(page)));

    const openOne = async (name) => {
      const id = (await atts()).find((a) => a.name === name).id;
      await page.evaluate((i) => { window.__opened = []; window.__noetExtras.openAtt(i); }, id);
      await page.waitForSelector('#__x-viewer .xv-name[title="' + name + '"]');
      await sleep(400);   // a preview that runs something has run it by now
      await page.click('#__x-viewer .xv-head button:has-text("Open")');
      await sleep(700);
      const url = await page.evaluate(() => window.__opened[0]);
      const type = await page.evaluate(async (u) => (await (await fetch(u)).blob()).type, url);
      await page.click('#__x-viewer .xv-x');
      return { url, type };
    };
    for (const f of EVIL.concat(SVG)) {
      const o = await openOne(f.name);
      const ran = await marks(page);
      t.expect(ran.length === 0, f.name + ' ran on the app origin (' + o.type + '): ' + ran);
    }
    for (const f of GOOD) {
      const o = await openOne(f.name);
      t.expect(o.type.split(';')[0] === f.type, f.name + ' still opens as ' + f.type + ' (got ' + o.type + ')');
    }
    /* the SVG's Open still shows the picture */
    const [shown] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }), openOne(SVG.name)]);
    await shown.waitForFunction(() => { const i = document.querySelector('img'); return !!i && i.naturalWidth === 40; }, null, { timeout: 8000 });

    const stored = await page.evaluate(() => window.__noetApp.state.notes.find((n) => n.id === 'd1').html);
    t.expect(!/src=/.test(stored), 'the saved note holds no URL for the picture: ' + stored.slice(0, 200));
    const [pop] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }), page.evaluate(() => window.__noetApp.popOutNote('d1'))]);
    await pop.waitForFunction(() => { const i = document.querySelector('#body img'); return !!i && i.naturalWidth === 40; }, null, { timeout: 8000 });
    const psrc = await pop.evaluate(() => document.querySelector('#body img').src);
    t.expect(psrc.startsWith('data:'), 'the pop-out shows the SVG from a URL with no origin: ' + psrc.slice(0, 40));
  } },
];

const CHECKS = [
  { name: 'hooks: contract present @1440', run: (t) => hooksCheck(t, DESK) },
  { name: 'hooks: contract present @390', run: (t) => hooksCheck(t, PHONE) },

  { name: 'phone: open note, back, drawer', run: async (t) => {
    const page = await t.open(PHONE);
    t.expect((await t.state(page)).compact === true, 'the app is in compact mode at 390');
    await t.tap(page, '.tk-listitem[data-tk-id="d3"]');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor' && window.__noetApp.state.activeId === 'd3', null, 'the tapped row to open in the editor pane');
    await t.waitFor(page, () => document.getElementById('title').textContent.trim() === 'Desk note three' && document.getElementById('title').dataset.tkNote === 'd3', null, '#title to show the tapped note\'s title');
    const e = await page.evaluate(() => {
      const tb = document.querySelector('.tk-toolbar').getBoundingClientRect(), vv = window.visualViewport;
      return { title: document.getElementById('title').textContent.trim(), ed: document.getElementById('ed').textContent, tbBottom: tb.bottom, tbH: tb.height, vvBottom: vv.offsetTop + vv.height, toolbars: document.querySelectorAll('.tk-toolbar').length };
    });
    t.expect(e.title === 'Desk note three', '#title text equals the tapped note\'s title (got "' + e.title + '")');
    t.expect(e.ed.includes(BODY(2)), '#ed holds the tapped note\'s body');
    const v1 = await t.shown(page, ['.tk-editor', '.tk-list']);
    t.expect(v1[0].shown && !v1[1].shown, 'editor pane shown and list hidden after the tap');
    t.expect(e.toolbars === 1 && e.tbH > 0 && Math.abs(e.tbBottom - e.vvBottom) <= 1, 'the formatting toolbar\'s bottom edge (' + e.tbBottom + ') equals the visual viewport bottom (' + e.vvBottom + ')');

    await t.tap(page, '.tk-back');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'list', null, '.tk-back to return to the list pane');
    const v2 = await t.shown(page, ['.tk-list', '.tk-editor']);
    t.expect(v2[0].shown && !v2[1].shown, 'list shown and editor hidden after back');

    const before = await t.shown(page, ['.tk-rail']);
    t.expect(before[0].inDom && !before[0].shown, 'the rail is mounted but off-screen before the drawer opens');
    await t.tap(page, '.tk-drawerbtn');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-drawer') === 'open', null, '.tk-drawerbtn to open the drawer');
    await t.waitFor(page, () => { const el = document.querySelector('.tk-rail'), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return cs.visibility === 'visible' && cs.display !== 'none' && Math.round(r.left) === 0 && r.width > 100 && r.height > 100; }, null, 'the rail to be visible at the left edge');
    /* the drawer holds the full sidebar at touch size. These are the rules that used to key on
       inline style text / child position (noet-compact.css); they now key on the hooks. */
    const d = await page.evaluate(() => {
      const h = (e) => Math.round(e.getBoundingClientRect().height);
      const rows = Array.from(document.querySelectorAll('.tk-rail .tk-railrow')).map((e) => ({ t: e.textContent.replace(/\s+/g, ' ').trim().slice(0, 24), h: h(e) }));
      const btns = Array.from(document.querySelectorAll('.tk-rail .tk-railbtn')).map((e) => { const r = e.getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)); });
      const rail = document.querySelector('.tk-rail').getBoundingClientRect(), foot = document.querySelector('.tk-railfoot').getBoundingClientRect();
      return { rows, btns, mode: document.querySelector('.tk-rail').getAttribute('data-mode'), headH: h(document.querySelector('.tk-railhead')),
        footH: Math.round(foot.height), footInside: foot.bottom <= rail.bottom + 1 && foot.top >= rail.top, fold: getComputedStyle(document.querySelector('.tk-railcollapse')).display,
        ledger: (document.querySelector('.dk-ledger') || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim(), inRailSearch: document.querySelectorAll('.tk-rail input').length };
    });
    t.expect(d.mode === 'drawer', 'the drawer renders the full sidebar (data-mode "' + d.mode + '")');
    t.expect(d.rows.length === 9 && d.rows.every((r) => r.h >= 44), 'every drawer row (.tk-railrow) is a 44px tap target: ' + JSON.stringify(d.rows));
    t.expect(d.btns.length >= 2 && d.btns.every((x) => x >= 44), 'the drawer\'s small buttons (.tk-railbtn) are 44px tap targets: ' + JSON.stringify(d.btns));
    t.expect(d.headH === 52 && d.footH >= 48 && d.footInside, 'drawer head is 52px and .tk-railfoot (ledger + Settings) sits inside the drawer (head ' + d.headH + ', foot ' + d.footH + ')');
    t.expect(d.fold === 'none' && d.inRailSearch === 0, 'no fold button and no search field in the drawer (fold display ' + d.fold + ', inputs ' + d.inRailSearch + ')');
    t.expect(/On this device/.test(d.ledger) && /notes/.test(d.ledger), 'the ledger is in the drawer ("' + d.ledger + '")');
    /* a row in the drawer still works: pick the Beta folder, the drawer closes onto its list */
    await t.tap(page, '.tk-rail [data-folder="fb"]');
    await t.waitFor(page, () => window.__noetApp.state.sel === 'fb' && document.documentElement.getAttribute('data-tk-drawer') !== 'open' && document.querySelectorAll('.tk-listitem[data-tk-id]').length === 2, null, 'a folder tap in the drawer to select it, close the drawer and list its 2 notes');
  } },

  { name: 'persist: theme and tabs survive reload', run: async (t) => {
    const page = await t.open(DESK);
    const rootBg = () => page.evaluate(() => getComputedStyle(document.querySelector('.tk-root')).backgroundColor);
    const tabTitles = () => page.evaluate(() => Array.from(document.querySelectorAll('.tk-tabs > .dk-tab')).map((e) => e.textContent.replace(/×/g, '').replace(/\s+/g, ' ').trim()).filter((x) => x && x !== '+'));
    const s0 = await t.state(page), bg0 = await rootBg();
    t.expect(s0.flavor === 'mocha' && JSON.stringify(s0.tabs) === '["d1"]', 'starts on mocha with one tab (' + JSON.stringify(s0) + ')');

    await t.click(page, page.locator('.tk-rail').getByText('Settings', { exact: true }), 'the Settings row in .tk-rail');
    await t.waitFor(page, () => window.__noetApp.state.settingsOpen === true, null, 'settings to open');
    await t.click(page, page.getByText('Latte', { exact: true }), 'the Latte theme card in settings');
    await t.waitFor(page, () => window.__noetApp.state.flavor === 'latte', null, 'a click on the Latte card to set the theme');
    const bg1 = await rootBg();
    t.expect(bg1 !== bg0, 'the page background changed with the theme (' + bg0 + ' -> ' + bg1 + ')');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'Escape to close settings');

    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2' && window.__noetApp.state.tabs.length === 2, null, 'a click on a second note to add a tab');
    t.expect(JSON.stringify(await tabTitles()) === '["Desk note one","Desk note two"]', 'two tabs are shown before the reload (' + JSON.stringify(await tabTitles()) + ')');

    await t.reload(page);
    const s1 = await t.state(page), bg2 = await rootBg(), tabs = await tabTitles();
    t.expect(s1.flavor === 'latte', 'theme survives the reload (flavor is "' + s1.flavor + '", expected "latte")');
    t.expect(bg2 === bg1 && bg2 !== bg0, 'the restored theme is painted (background ' + bg2 + ', latte was ' + bg1 + ', mocha was ' + bg0 + ')');
    t.expect(JSON.stringify(s1.tabs) === '["d1","d2"]' && s1.activeId === 'd2', 'tabs survive the reload (tabs ' + JSON.stringify(s1.tabs) + ', active ' + s1.activeId + ')');
    t.expect(JSON.stringify(tabs) === '["Desk note one","Desk note two"]', 'both tabs are rendered after the reload (' + JSON.stringify(tabs) + ')');
    const title = await page.evaluate(() => document.getElementById('title').textContent.trim());
    t.expect(title === 'Desk note two', 'the active note is loaded in the editor after the reload (#title "' + title + '")');
  } },

  /* ---- Option D phase 1: frame, sidebar, icon rail ---- */
  { name: 'rail: fold survives reload', run: async (t) => {
    const page = await t.open(DESK);
    let r = await t.rail(page), s = await t.state(page);
    t.expect(r.mode === 'full' && r.w === 244 && r.root === 'full' && s.sidebarOpen === true, 'boots with the full 244px sidebar (' + JSON.stringify(r) + ', sidebarOpen ' + s.sidebarOpen + ')');
    await t.click(page, '.tk-railcollapse');
    await t.waitRail(page, 'icons', 'the fold button to fold the sidebar to the icon rail');
    r = await t.rail(page); s = await t.state(page);
    t.expect(r.w === 60 && s.sidebarOpen === false, 'folded: a 60px rail and sidebarOpen false (width ' + r.w + ', sidebarOpen ' + s.sidebarOpen + ')');
    const shown = await t.shown(page, ['.tk-rail', '.tk-list', '.tk-editor']);
    t.expect(shown.every((x) => x.shown), 'rail, index and stage are all still on screen when folded');
    await t.reload(page);
    r = await t.rail(page); s = await t.state(page);
    t.expect(s.sidebarOpen === false, 'the fold survives the reload in app state (sidebarOpen is ' + s.sidebarOpen + ', expected false)');
    t.expect(r.mode === 'icons' && r.w === 60, 'the fold survives the reload on screen (mode "' + r.mode + '", width ' + r.w + ')');
    await t.click(page, '.tk-sidebaropen', 'the monogram tile on the icon rail');
    await t.waitRail(page, 'full', 'the monogram tile to unfold the sidebar');
    /* the resize handle still works on the full sidebar and is remembered with the fold */
    const h = await t.box(page, '.tk-raildrag');
    await page.mouse.move(h.x + h.width / 2, h.y + 300);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2 + 30, h.y + 300, { steps: 5 });
    await page.mouse.move(h.x + h.width / 2 + 56, h.y + 300, { steps: 5 });
    await page.mouse.up();
    await t.waitFor(page, () => Math.round(document.querySelector('.tk-rail').getBoundingClientRect().width) === 300, null, 'a 56px drag on .tk-raildrag to widen the sidebar to 300px');
    await t.reload(page);
    r = await t.rail(page); s = await t.state(page);
    t.expect(r.mode === 'full' && s.sidebarOpen === true, 'the unfold survives a reload too (mode "' + r.mode + '", sidebarOpen ' + s.sidebarOpen + ')');
    t.expect(r.w === 300 && s.railW === 300, 'the dragged width survives the reload (width ' + r.w + ', railW ' + s.railW + ')');
  } },

  { name: 'rail: auto-folds at 1180', run: async (t) => {
    const page = await t.open({ width: 1181, height: 900 });
    let r = await t.rail(page), s = await t.state(page);
    t.expect(r.mode === 'full' && s.narrow === false, 'at 1181 wide the sidebar is full (' + JSON.stringify(r) + ', narrow ' + s.narrow + ')');
    await page.setViewportSize({ width: 1180, height: 900 });
    await t.waitRail(page, 'icons', 'the sidebar to fold itself at 1180 wide');
    r = await t.rail(page); s = await t.state(page);
    t.expect(r.w === 60 && s.narrow === true, 'at 1180 wide: the 60px icon rail (width ' + r.w + ', narrow ' + s.narrow + ')');
    t.expect(s.sidebarOpen === true, 'the auto-fold does not rewrite the saved preference (sidebarOpen is ' + s.sidebarOpen + ')');
    /* it can still be unfolded by hand while narrow — for now only */
    await t.click(page, '.tk-sidebaropen');
    await t.waitRail(page, 'full', 'the tile to unfold the sidebar in a narrow window');
    s = await t.state(page);
    t.expect(s.railPeek === true && s.sidebarOpen === true && s.narrow === true, 'a narrow unfold is railPeek, not a change to sidebarOpen (' + JSON.stringify({ railPeek: s.railPeek, sidebarOpen: s.sidebarOpen }) + ')');
    await t.click(page, '.tk-railcollapse');
    await t.waitRail(page, 'icons', 'the fold button to fold it again in a narrow window');
    await page.setViewportSize({ width: 1181, height: 900 });
    await t.waitRail(page, 'full', 'the sidebar to come back at 1181 wide');
    /* a reload inside the narrow range boots folded, with the preference intact */
    await page.setViewportSize({ width: 1000, height: 900 });
    await t.waitRail(page, 'icons', 'the sidebar to fold at 1000 wide');
    await t.reload(page);
    r = await t.rail(page); s = await t.state(page);
    t.expect(r.mode === 'icons' && s.sidebarOpen === true, 'booting narrow: icon rail, sidebarOpen still true (mode "' + r.mode + '", sidebarOpen ' + s.sidebarOpen + ')');
    const lw = await page.evaluate(() => Math.round(document.querySelector('.tk-list').getBoundingClientRect().width));
    t.expect(lw === 300, 'the index narrows to 300px at or under 1180 (got ' + lw + ')');
  } },

  { name: 'rail: search focus unfolds the rail', run: async (t) => {
    const page = await t.open(DESK);
    const focused = () => page.evaluate(() => { const a = document.activeElement; return !!a && a.tagName === 'INPUT' && !!a.closest('.tk-rail .tk-searchbox'); });
    await t.click(page, '.tk-railcollapse');
    await t.waitRail(page, 'icons', 'the sidebar to fold');
    t.expect((await page.evaluate(() => document.querySelectorAll('.tk-searchbox input').length)) === 0, 'no search field is mounted on the icon rail');
    await page.keyboard.press('Control+Shift+f');
    await t.waitFor(page, () => { const r = document.querySelector('.tk-rail'), a = document.activeElement; return r.getAttribute('data-mode') === 'full' && !!a && a.tagName === 'INPUT' && !!a.closest('.tk-rail .tk-searchbox'); }, null, 'Ctrl/⌘+Shift+F on the icon rail to unfold the sidebar and focus its search field');
    await page.keyboard.type('five');
    await t.waitFor(page, () => window.__noetApp.state.query === 'five' && document.querySelectorAll('.tk-listitem[data-tk-id]').length === 1, null, 'typing right after the shortcut to filter the index to one note');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => window.__noetApp.state.query === '' && document.querySelectorAll('.tk-listitem[data-tk-id]').length === 6, null, 'Escape in the search field to empty it and list all 6 notes again');
    t.expect(await focused(), 'the search field keeps focus after Escape empties it');
    /* the rail's search icon does the same */
    await t.click(page, '.tk-railcollapse');
    await t.waitRail(page, 'icons', 'the sidebar to fold again');
    await t.click(page, '.tk-rail .dk-isearch', 'the search icon on the icon rail');
    await t.waitFor(page, () => { const r = document.querySelector('.tk-rail'), a = document.activeElement; return r.getAttribute('data-mode') === 'full' && !!a && a.tagName === 'INPUT' && !!a.closest('.tk-rail .tk-searchbox'); }, null, 'the rail\'s search icon to unfold the sidebar and focus the search field');
    /* focus mode hides the rail entirely; the shortcut brings the search back */
    await page.evaluate(() => window.__noetApp.toggleFocus());
    await t.waitFor(page, () => !document.querySelector('.tk-rail') && !document.querySelector('.tk-list'), null, 'focus mode to hide the rail and the index');
    await page.keyboard.press('Control+Shift+f');
    await t.waitFor(page, () => { const r = document.querySelector('.tk-rail'), a = document.activeElement; return !!r && r.getAttribute('data-mode') === 'full' && !!a && !!a.closest('.tk-rail .tk-searchbox'); }, null, 'Ctrl/⌘+Shift+F in focus mode to bring the sidebar back with the search field focused');
  } },

  { name: 'rail: drop on a folder files the note', run: async (t) => {
    const page = await t.open(DESK);
    const folderOf = (id) => page.evaluate((i) => (window.__noetApp.state.notes.find((n) => n.id === i) || {}).folder, id);
    const dropState = (sel) => page.evaluate((s) => { const e = document.querySelector(s), cs = getComputedStyle(e); return { drop: e.getAttribute('data-drop'), shadow: cs.boxShadow, label: e.getAttribute('aria-label') || '', title: e.title || '' }; }, sel);
    t.expect((await folderOf('d3')) == null && (await folderOf('d6')) == null, 'notes d3 and d6 start unfiled');

    /* full sidebar: drag an index row onto the Alpha folder row */
    const ROW = '.tk-rail .dk-frow[data-folder="fa"]';
    const before = await dropState(ROW);
    let mid = null;
    await t.drag(page, '.tk-listitem[data-tk-id="d3"]', ROW, async () => {
      await t.waitFor(page, (s) => document.querySelector(s).getAttribute('data-drop') === '1', ROW, 'the folder row to show its drop state while a note is held over it', 4000);
      mid = await dropState(ROW);
    });
    t.expect(before.drop === '0' && mid && mid.drop === '1' && mid.shadow !== 'none' && mid.shadow !== before.shadow, 'full sidebar: the folder row shows a visible drop ring while the note is over it (before "' + before.shadow + '", over "' + (mid && mid.shadow) + '")');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd3') || {}).folder === 'fa', null, 'the drop on the Alpha row to file note d3 in it');
    t.expect((await dropState(ROW)).drop === '0', 'the drop ring is gone after the drop');
    const count = await page.evaluate((s) => document.querySelector(s + ' .dk-count').textContent.trim(), ROW);
    t.expect(count === '3', 'the Alpha row\'s count includes the filed note (shows ' + count + ', expected 3)');

    /* folded icon rail: drag another row onto the Beta folder dot */
    await t.click(page, '.tk-railcollapse');
    await t.waitRail(page, 'icons', 'the sidebar to fold');
    const DOT = '.tk-rail .dk-ifolder[data-folder="fb"]';
    const b2 = await dropState(DOT);
    t.expect(/^Beta, /.test(b2.label) && /Beta/.test(b2.title), 'the Beta dot on the icon rail has an aria-label and a title ("' + b2.label + '" / "' + b2.title + '")');
    let mid2 = null;
    await t.drag(page, '.tk-listitem[data-tk-id="d6"]', DOT, async () => {
      await t.waitFor(page, (s) => document.querySelector(s).getAttribute('data-drop') === '1', DOT, 'the folder dot to show its drop state while a note is held over it', 4000);
      mid2 = await dropState(DOT);
    });
    t.expect(b2.drop === '0' && mid2 && mid2.drop === '1' && mid2.shadow !== 'none' && mid2.shadow !== b2.shadow, 'icon rail: the folder dot shows a visible drop ring while the note is over it (before "' + b2.shadow + '", over "' + (mid2 && mid2.shadow) + '")');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd6') || {}).folder === 'fb', null, 'the drop on the Beta dot (icon rail) to file note d6 in it');

    /* both moves were saved */
    await t.reload(page);
    t.expect((await folderOf('d3')) === 'fa' && (await folderOf('d6')) === 'fb', 'both filings survive a reload (d3 in ' + (await folderOf('d3')) + ', d6 in ' + (await folderOf('d6')) + ')');
    /* a click on the dot selects the folder */
    await t.click(page, DOT);
    await t.waitFor(page, () => window.__noetApp.state.sel === 'fb' && document.querySelector('.tk-rail .dk-ifolder[data-folder="fb"]').getAttribute('data-on') === '1' && document.querySelectorAll('.tk-listitem[data-tk-id]').length === 3, null, 'a click on the Beta dot to select the folder and list its 3 notes');
  } },

  { name: 'rail: folder rows rename, menu, reorder', run: async (t) => {
    /* the default library plus a subfolder (Gamma in Beta) and two favourite notes */
    const seed = seedState();
    seed.folders.push({ id: 'fc', name: 'Gamma', parent: 'fb' });
    seed.notes[1].favorite = true; seed.notes[4].favorite = true;
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const ROW = (id) => '.tk-rail .dk-frow[data-folder="' + id + '"]';
    const names = () => page.evaluate(() => window.__noetApp.state.folders.map((f) => f.name + (f.parent ? '<' + f.parent : '')));
    const menu = () => page.evaluate(() => { const m = Array.from(document.querySelectorAll('.tk-root > div')).find((e) => getComputedStyle(e).position === 'fixed' && getComputedStyle(e).zIndex === '80'); return m ? m.textContent.replace(/\s+/g, ' ') : ''; });
    const edit = () => page.evaluate(() => { const i = document.querySelector('.tk-rail input.dk-fedit'); return { has: !!i, value: i ? i.value : null, focused: !!i && document.activeElement === i, ph: i ? i.placeholder : null }; });
    const favs = () => page.evaluate(() => { const h = Array.from(document.querySelectorAll('.tk-rail span')).find((e) => e.textContent === 'Favorites'); return h ? Array.from(h.parentElement.parentElement.querySelectorAll('div[title]')).map((e) => e.title) : []; });

    /* subfolders: the chevron after the name discloses them; a child is indented, has the
       small dot and its parent's colour; the disclosure is remembered */
    let c = await page.evaluate((sel) => { const r = document.querySelector(sel), ch = r.querySelector('.dk-chev'); return { chev: !!ch, exp: ch && ch.getAttribute('aria-expanded'), label: ch && ch.getAttribute('aria-label'), child: !!document.querySelector('.dk-frow[data-folder="fc"]'), afterName: !!ch && ch.previousElementSibling === r.querySelector('.dk-rowbtn') }; }, ROW('fb'));
    t.expect(c.chev && c.afterName && c.exp === 'false' && c.label === 'Show subfolders of Beta' && !c.child, 'Beta has a collapsed chevron right after its name and Gamma is hidden (' + JSON.stringify(c) + ')');
    await t.click(page, ROW('fb') + ' .dk-chev');
    await t.waitFor(page, () => !!document.querySelector('.dk-frow[data-folder="fc"]'), null, 'the chevron to show the subfolder');
    const kid = await page.evaluate(() => { const k = document.querySelector('.dk-frow[data-folder="fc"]'), p = document.querySelector('.dk-frow[data-folder="fb"]'), a = document.querySelector('.dk-frow[data-folder="fa"]');
      const dot = (e) => getComputedStyle(e.querySelector('.dk-dot'));
      return { pad: getComputedStyle(k).paddingLeft, padParent: getComputedStyle(p).paddingLeft, size: dot(k).width, sizeParent: dot(p).width, color: dot(k).backgroundColor, colorParent: dot(p).backgroundColor, colorOther: dot(a).backgroundColor, sel: window.__noetApp.state.sel, exp: p.querySelector('.dk-chev').getAttribute('aria-expanded') }; });
    t.expect(kid.pad === '36px' && kid.padParent === '10px' && kid.size === '6px' && kid.sizeParent === '8px', 'a child row is indented 26px with a 6px dot (child ' + kid.pad + ' / ' + kid.size + ', parent ' + kid.padParent + ' / ' + kid.sizeParent + ')');
    t.expect(kid.color === kid.colorParent && kid.color !== kid.colorOther && /^rgb\(/.test(kid.color), 'a child inherits its parent\'s dot colour, which differs from the other folder\'s (child ' + kid.color + ', parent ' + kid.colorParent + ', Alpha ' + kid.colorOther + ')');
    t.expect(kid.sel === 'all' && kid.exp === 'true', 'the chevron discloses without selecting the folder (sel "' + kid.sel + '", aria-expanded ' + kid.exp + ')');

    /* the ⋯ button takes the count's place on hover and opens the folder menu */
    const b = await t.box(page, ROW('fb'));
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    const hov = await page.evaluate((sel) => { const r = document.querySelector(sel); return { more: getComputedStyle(r.querySelector('.dk-more')).opacity, count: getComputedStyle(r.querySelector('.dk-count')).visibility }; }, ROW('fb'));
    t.expect(hov.more === '1' && hov.count === 'hidden', 'hovering a folder row swaps its count for the ⋯ button (⋯ opacity ' + hov.more + ', count ' + hov.count + ')');
    await t.click(page, ROW('fb') + ' .dk-more', 'the ⋯ button on the Beta row');
    await t.waitFor(page, () => !!window.__noetApp.state.menu && window.__noetApp.state.menu.id === 'fb', null, 'a click on ⋯ to open the folder menu (not to select the row)');
    const m = await menu();
    t.expect(/Rename/.test(m) && /New subfolder/.test(m) && /Favorite/.test(m) && /Move up/.test(m) && /Move down/.test(m) && /Delete folder/.test(m) && (await t.state(page)).sel === 'all', 'the folder menu lists all six actions and the row was not selected ("' + m.trim() + '")');
    await t.click(page, page.getByText('Rename', { exact: true }), 'Rename in the folder menu');
    await t.waitFor(page, () => { const i = document.querySelector('.tk-rail input.dk-fedit'); return !!i && document.activeElement === i && i.value === 'Beta'; }, null, 'Rename to put a focused input holding "Beta" in the row\'s place');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Beta two');
    await page.keyboard.press('Enter');
    await t.waitFor(page, () => window.__noetApp.state.folders.find((f) => f.id === 'fb').name === 'Beta two' && !document.querySelector('.tk-rail input.dk-fedit'), null, 'Enter to commit the new name');

    /* double-click renames in place; Escape cancels */
    const lb = await t.box(page, ROW('fa') + ' .dk-label');
    await page.mouse.dblclick(lb.x + lb.width / 2, lb.y + lb.height / 2);
    await t.waitFor(page, () => { const i = document.querySelector('.tk-rail input.dk-fedit'); return !!i && i.value === 'Alpha' && document.activeElement === i; }, null, 'a double-click on the Alpha row to rename it in place');
    await page.keyboard.type('zzz');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.querySelector('.tk-rail input.dk-fedit'), null, 'Escape to close the rename input');
    t.expect((await names())[0] === 'Alpha', 'Escape cancels the rename (first folder is "' + (await names())[0] + '")');

    /* right-click opens the same menu */
    const rb = await t.box(page, ROW('fa'));
    await page.mouse.click(rb.x + 40, rb.y + rb.height / 2, { button: 'right' });
    await t.waitFor(page, () => !!window.__noetApp.state.menu && window.__noetApp.state.menu.id === 'fa', null, 'a right-click on a folder row to open its menu');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !window.__noetApp.state.menu, null, 'Escape to close the menu');

    /* + makes a root folder, named in place */
    await t.click(page, '.tk-rail .dk-secbtn', 'the New folder button');
    await t.waitFor(page, () => { const i = document.querySelector('.tk-rail input.dk-fedit'); return !!i && document.activeElement === i && i.placeholder === 'Folder name'; }, null, 'the New folder button to open a focused name input');
    await page.keyboard.type('Delta');
    await page.keyboard.press('Enter');
    await t.waitFor(page, () => window.__noetApp.state.folders.some((f) => f.name === 'Delta' && !f.parent), null, 'Enter to create the root folder "Delta"');
    t.expect(JSON.stringify(await names()) === '["Alpha","Beta two","Gamma<fb","Delta"]', 'folders after rename + new: ' + JSON.stringify(await names()));

    /* drag to reorder within a level (the drag starts on the row\'s name) */
    const delta = await page.evaluate(() => window.__noetApp.state.folders.find((f) => f.name === 'Delta').id);
    await t.drag(page, ROW(delta) + ' .dk-label', ROW('fa'));
    await t.waitFor(page, () => JSON.stringify(window.__noetApp.state.folders.filter((f) => !f.parent).map((f) => f.name)) === '["Delta","Alpha","Beta two"]', null, 'dragging Delta onto Alpha to move it to the top of the root level');

    /* favourites: folder with dot, notes with a star; drag to reorder; the order is saved */
    const f0 = await favs();
    t.expect(JSON.stringify(f0) === '["Alpha","Desk note two","Desk note five"]', 'Favorites lists the folder then the two notes (' + JSON.stringify(f0) + ')');
    const glyphs = await page.evaluate(() => Array.from(document.querySelectorAll('.tk-rail .dk-sec')).filter((s) => /Favorites/.test(s.querySelector('.dk-sechead').textContent)).flatMap((s) => Array.from(s.querySelectorAll('.dk-row')).map((r) => (r.querySelector('.dk-star') ? 'star' : '') + (r.querySelector('.dk-dot') ? 'dot' : ''))));
    t.expect(JSON.stringify(glyphs) === '["dot","star","star"]', 'a favourite folder shows its dot, a favourite note a star (' + JSON.stringify(glyphs) + ')');
    await t.drag(page, '.tk-rail .dk-row[title="Desk note five"]', '.tk-rail .dk-row[title="Alpha"]');
    await t.waitFor(page, () => { const h = Array.from(document.querySelectorAll('.tk-rail span')).find((e) => e.textContent === 'Favorites'); return JSON.stringify(Array.from(h.parentElement.parentElement.querySelectorAll('div[title]')).map((e) => e.title)) === '["Desk note five","Alpha","Desk note two"]'; }, null, 'dragging a favourite onto another to reorder the list');
    await t.click(page, '.tk-rail .dk-row[title="Desk note five"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd5', null, 'a click on a favourite note to open it');

    /* the Folders label folds the section away and back */
    await t.click(page, '.tk-rail .dk-seclabel');
    await t.waitFor(page, () => document.querySelectorAll('.tk-rail .dk-frow').length === 0 && document.querySelector('.dk-seclabel').getAttribute('aria-expanded') === 'false', null, 'the Folders label to hide the folder rows');
    await t.click(page, '.tk-rail .dk-seclabel');
    await t.waitFor(page, () => document.querySelectorAll('.tk-rail .dk-frow').length === 4, null, 'the Folders label to show the folder rows again');

    /* all of it is saved: names, order, disclosure, favourites order */
    await t.reload(page);
    t.expect(JSON.stringify(await names()) === '["Delta","Alpha","Beta two","Gamma<fb"]', 'folder names and order survive a reload (' + JSON.stringify(await names()) + ')');
    t.expect(JSON.stringify(await favs()) === '["Desk note five","Alpha","Desk note two"]', 'the favourites order survives a reload (' + JSON.stringify(await favs()) + ')');
    t.expect(await page.evaluate(() => !!document.querySelector('.dk-frow[data-folder="fc"]')), 'the open subfolder is still disclosed after a reload');
    t.expect((await edit()).has === false, 'no rename input is left open');
  } },

  { name: 'paint: sidebar icons draw, colours are the mockups\'', run: async (t) => {
    /* the mockups' literal colours (docs/design/option-d/*.dc.html), typed out here:
       rail, the selected row (dark: rgba(205,214,244,.07) over the rail), the primary button */
    const THEMES = [
      { flavor: 'mocha', accent: 'peach', rail: [17, 17, 27], selected: [30, 31, 42], primary: [250, 179, 135] },
      { flavor: 'honey', accent: 'yellow', rail: [242, 239, 232], selected: [255, 255, 255], primary: [27, 26, 22] }
    ];
    const near = (a, b) => a.length === 3 && Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= 1;
    for (const th of THEMES) {
      const seed = seedState(); seed.flavor = th.flavor; seed.accent = th.accent; seed.notes[1].favorite = true;
      const page = await t.open(Object.assign({}, DESK, { seed }));
      for (const mode of ['full', 'icons']) {
        const tag = th.flavor + ' ' + mode + ': ';
        if (mode === 'icons') { await t.click(page, '.tk-railcollapse'); await t.waitRail(page, 'icons', tag + 'the sidebar to fold'); }
        await page.mouse.move(1000, 500);   // nothing in the rail is hovered
        await sleep(150);
        const g = await page.evaluate(railGeo), png = readPng(await page.screenshot()), k = png.w / g.vw;
        t.expect(g.mode === mode && Number.isInteger(k) && k >= 1, tag + 'screenshot taken in that mode at an integer scale (mode ' + g.mode + ', scale ' + k + ')');
        const scan = g.icons.map((ic) => ({ n: ic.n, px: painted(png, ic, k) }));
        // full: fold, search, +, 3 smart views, Trash, star, favourite-folder dot, new-folder +, 2 folder dots,
        //       ledger icon + dot, settings, theme chip, wordmark dot.  icons: tile, search, +, 3 smart views, Trash, 2 dots, settings
        const want = mode === 'full' ? 17 : 10;
        t.expect(scan.length === want, tag + 'the sidebar shows ' + want + ' icons (found ' + scan.length + ': ' + scan.map((s) => s.n).join(' | ') + ')');
        const blank = scan.filter((s) => s.px === 0);
        t.expect(blank.length === 0, tag + 'every icon paints pixels — blank: ' + blank.map((s) => s.n).join(' | '));
        for (const name of ['rail', 'selected', 'primary']) {
          const p = g.samples[name];
          t.expect(!!p, tag + 'there is a sample point for ' + name);
          const got = png.at(p.x * k, p.y * k);
          t.expect(near(got, th[name]), tag + 'the ' + name + ' pixel is the mockup\'s rgb(' + th[name].join(',') + ') (painted rgb(' + got.join(',') + '))');
        }
        if (mode === 'full') {
          /* the hover-only ⋯ glyph: scanned while its row is hovered */
          const b = await t.box(page, '.tk-rail .dk-frow[data-folder="fa"]');
          await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
          await sleep(150);
          const mb = await page.evaluate(() => { const r = document.querySelector('.dk-frow[data-folder="fa"] .dk-more svg').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
          const dots = painted(readPng(await page.screenshot()), mb, k);
          t.expect(dots > 0, tag + 'the ⋯ glyph paints pixels on hover (' + dots + ')');
        }
      }
    }
  } },

  { name: 'status: ledger follows the copy', run: async (t, run) => {
    const led = (page) => page.evaluate(() => {
      const L = document.querySelector('.dk-ledger'), q = (s) => ((L && L.querySelector(s)) || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim();
      const S = window.__noetExtras.status();
      return { head: q('.dk-led-where'), state: q('.dk-led-word'), main: q('.dk-led-main'), foot: q('.dk-led-foot'), tone: L && L.getAttribute('data-tone'), copy: L && L.getAttribute('data-copy'),
        all: L ? L.textContent.replace(/\s+/g, ' ') : '', status: { copy: S.copy, line: S.cloud.line, account: S.cloud.account, signedIn: S.cloud.signedIn, ok: S.store.ok } };
    });
    const settled = (page) => t.waitFor(page, () => window.__noetExtras.status().store.mode === 'idb' && (document.querySelector('.dk-led-word') || {}).textContent === 'Saved', null, 'the store to open and the ledger to read "Saved"');

    /* ---- local copy, nobody signed in (the work copy): the mockup's wording is true here ---- */
    const local = await t.open(DESK);
    await settled(local);
    const a = await led(local);
    t.expect(a.status.copy === 'local' && a.status.signedIn === false && a.copy === 'local', 'cloud off, signed out: status().copy and the ledger are "local" (' + JSON.stringify(a.status) + ')');
    t.expect(a.head === 'On this device' && a.state === 'Saved' && a.tone === 'ok' && a.foot === 'Works offline · no account needed', 'local copy wording: "On this device" / "Saved" / "Works offline · no account needed" (got ' + JSON.stringify([a.head, a.state, a.foot, a.tone]) + ')');
    /* the size is the browser's storage estimate (web.lastEstimate), which lands asynchronously
       after the store opens: under load it was not there yet when "Saved" was (a flake seen in a
       mutation baseline, 2026-09-30), so wait for the line rather than read it once */
    /* six notes: the Clipboard is counted nowhere (phase 5: it is the index's pinned card) */
    await t.waitFor(local, () => /^6 notes · [\d,]+ (KB|B)$/.test(((document.querySelector('.dk-ledger .dk-led-main') || {}).textContent || '').replace(/\s+/g, ' ').trim()), null,
      'the count/size line to read "6 notes · <size>" (it read "' + a.main + '" when the ledger first said "Saved")');
    await t.click(local, '#ed');
    await local.keyboard.type('z');
    await t.waitFor(local, () => (document.querySelector('.dk-led-word') || {}).textContent === 'Saving…' && document.querySelector('.dk-ledger').getAttribute('data-tone') === 'busy', null, 'a keystroke to turn the ledger to "Saving…"', 3000);
    await t.waitFor(local, () => (document.querySelector('.dk-led-word') || {}).textContent === 'Saved' && document.querySelector('.dk-ledger').getAttribute('data-tone') === 'ok', null, 'the ledger to return to "Saved" once the edit is stored');
    await local.close();

    /* ---- a copy that CAN sync: a throwaway local service (never server) + the static test token ---- */
    let svc;
    try { svc = await startService({ env: { ALLOWED_ORIGINS: origin } }); }
    catch (e) { web.close(); die('the local test service could not start (' + String(e.message).split('\n')[0] + ')'); }
    cloudSvc = { url: svc.url, token: TOK_A };
    let stopped = false;
    try {
      const page = await t.open(DESK);
      await settled(page);
      /* signed in, sync not switched on: still a local copy, and the foot says which */
      const b = await led(page);
      t.expect(b.status.copy === 'local' && b.status.signedIn === true && b.copy === 'local' && b.head === 'On this device', 'signed in with sync off is still a local copy (' + JSON.stringify(b.status) + ', head "' + b.head + '")');
      t.expect(b.foot === 'Signed in · sync is off on this device', 'signed in with sync off: the foot says so instead of "no account needed" (got "' + b.foot + '")');

      /* ---- cloud copy: switched on through the real toggle ---- */
      await page.evaluate(() => window.__noetExtras.Cloud.setEnabled(true));
      await t.waitFor(page, () => { const S = window.__noetExtras.status(); return S.copy === 'cloud' && S.cloud.line === 'up to date'; }, null, 'the engine to report "up to date" after cloud sync is switched on', 20000);
      await t.waitFor(page, () => document.querySelector('.dk-ledger').getAttribute('data-copy') === 'cloud' && document.querySelector('.dk-led-word').textContent === window.__noetExtras.status().cloud.line, null, 'the ledger to follow the cloud copy');
      const c = await led(page);
      t.expect(c.status.line === 'up to date' && c.state === c.status.line && c.tone === 'ok', 'cloud copy: the state line is status().cloud.line verbatim (ledger "' + c.state + '", engine "' + c.status.line + '", tone ' + c.tone + ')');
      t.expect(/^Syncs to /.test(c.head) && c.head !== 'On this device', 'cloud copy: the head says where it syncs, not "On this device" (got "' + c.head + '")');
      t.expect(c.status.account === 'test-token' && c.foot === 'Signed in as test-token', 'cloud copy: the foot names the signed-in account (got "' + c.foot + '")');
      t.expect(!/no account needed|Works offline|On this device/.test(c.all), 'cloud copy: none of the local copy\'s (mockup) wording is shown — ledger reads "' + c.all.trim() + '"');
      t.expect(/^6 notes · /.test(c.main), 'the count/size line is still the library\'s (got "' + c.main + '")');

      /* "up to date" is only ever the engine's word: when the engine stops saying it, so does the ledger */
      const mark = run.sink.length;
      await svc.stop(); stopped = true;
      await t.click(page, '#ed');
      await page.keyboard.type('q');
      await t.waitFor(page, () => window.__noetExtras.status().cloud.line !== 'up to date', null, 'the engine to stop reporting "up to date" once its service is gone and an edit is waiting', 20000);
      /* the engine's line keeps moving now (syncing… → error … — retrying), and the ledger
         follows it one render later: take ledger and engine from the SAME instant, the first
         one at which they agree — a second read could land between a change and its render */
      const e = await t.waitFor(page, () => { const w = document.querySelector('.dk-led-word').textContent, l = window.__noetExtras.status().cloud.line; return (w === l && l !== 'up to date') ? { state: w, line: l, tone: document.querySelector('.dk-ledger').getAttribute('data-tone') } : false; }, null, 'the ledger to show the engine\'s new line instead of "up to date"', 8000);
      t.expect(e.state === e.line && e.state.length > 0 && e.state !== 'up to date' && e.tone !== 'ok', 'with the service gone the ledger shows the engine\'s line and is not green (ledger "' + e.state + '", engine "' + e.line + '", tone ' + e.tone + ')');
      /* this check stopped the service on purpose: the browser's own "could not connect"
         lines from that moment on are its doing, not the app's. Everything else logged
         (a [dc-runtime] warning, a page error) stays for the console check. */
      await page.close();   // nothing more can be logged after the filter below
      const net = /Failed to load resource|net::ERR_|Could not connect|Load failed|Fetch API cannot load|NetworkError|due to access control checks/i;
      // WebKit reports the same refused fetch as a page error naming the service URL
      const gone = (m) => (m.type === 'error' && net.test(m.text)) || (m.type === 'pageerror' && net.test(m.text) && m.text.indexOf(new URL(svc.url).host) >= 0);
      run.sink.splice(mark, run.sink.length - mark, ...run.sink.slice(mark).filter((m) => !gone(m)));
    } finally {
      cloudSvc = null;
      if (!stopped) await svc.stop().catch(() => {});
    }
  } },

  /* ---- Option D phase 2: the note index ---- */
  { name: 'index: groups cover every note once', run: async (t) => {
    const page = await t.open(Object.assign({}, DESK, { seed: groupSeed() }));
    const G = await t.groups(page), exp = await t.expectedList(page);
    t.expect(G.orphans.length === 0, 'every row sits under a day header (rows before the first header: ' + G.orphans.join(',') + ')');
    t.expect(G.all.length === exp.length && G.all.length === 8, '.tk-listitem count ' + G.all.length + ' equals the listed note count ' + exp.length + ' (8 seeded, the Clipboard aside)');
    const ids = G.groups.flatMap((g) => g.ids);
    t.expect(new Set(ids).size === ids.length && JSON.stringify(ids.slice().sort()) === JSON.stringify(exp.map((n) => n.id).sort()), 'every listed note appears in exactly one group (' + JSON.stringify(ids) + ')');
    t.expect(JSON.stringify(ids) === JSON.stringify(exp.map((n) => n.id)), 'the groups keep the sort order (' + JSON.stringify(ids) + ')');
    /* the day each group is, with the labels written out: two notes a year apart on Mar 3 are
       TWO groups, a note 40 minutes after midnight is not in the evening's group */
    const want = [['Today', ['g1', 'g2']], ['Yesterday', ['g3']], [dayLabelFor(GDATE.g4), ['g4']],
      ['Thursday, Mar 4, 2021', ['g5']], ['Wednesday, Mar 3, 2021', ['g6', 'g7']], ['Tuesday, Mar 3, 2020', ['g8']]];   // (the Clipboard's "No date" group is gone: it is the pinned card)
    t.expect(JSON.stringify(G.groups.map((g) => [g.label, g.ids])) === JSON.stringify(want), 'day groups ' + JSON.stringify(G.groups.map((g) => [g.label, g.ids])) + ' are ' + JSON.stringify(want));
    t.expect(G.groups.every((g) => g.shown && g.rule), 'every day header is on screen with its hairline rule');
    const count = await page.evaluate(() => document.querySelector('.dk-viewcount').textContent.trim());
    t.expect(count === '8', 'the count beside the index title is the listed note count (shows "' + count + '")');

    /* search: the same groups, only the matching notes, and the count says "of" */
    await t.click(page, '.tk-rail .tk-searchbox input');
    await page.keyboard.type('shared');
    await t.waitFor(page, () => window.__noetApp.state.query === 'shared' && document.querySelectorAll('.tk-listitem').length === 3, null, 'a search to list the three notes that say "shared"');
    const S = await t.groups(page);
    const wantS = [['Today', ['g1']], ['Wednesday, Mar 3, 2021', ['g6']], ['Tuesday, Mar 3, 2020', ['g8']]];
    t.expect(JSON.stringify(S.groups.map((g) => [g.label, g.ids])) === JSON.stringify(wantS) && S.orphans.length === 0, 'search results are grouped by day too: ' + JSON.stringify(S.groups.map((g) => [g.label, g.ids])));
    const countS = await page.evaluate(() => document.querySelector('.dk-viewcount').textContent.trim());
    t.expect(countS === '3 of 8', 'while searching the count reads "3 of 8" (shows "' + countS + '")');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => window.__noetApp.state.query === '' && document.querySelectorAll('.tk-listitem').length === 8, null, 'Escape to clear the search');

    /* Recent lists what All notes lists (unchanged behaviour), grouped the same way */
    await t.click(page, page.locator('.tk-rail .dk-row').filter({ hasText: 'Recent' }), 'the Recent smart view');
    await t.waitFor(page, () => window.__noetApp.state.sel === 'recent', null, 'Recent to be selected');
    const R = await t.groups(page);
    t.expect(JSON.stringify(R.groups.map((g) => [g.label, g.ids])) === JSON.stringify(want), 'Recent is grouped like All notes: ' + JSON.stringify(R.groups.map((g) => [g.label, g.ids])));

    /* a long list: while a day scrolls by, ITS header is the one pinned at the top (one header,
       not every header scrolled past piled up there), and it names the rows under it */
    const long = seedState();
    long.notes = Array.from({ length: 48 }, (_, i) => ({ id: 'L' + i, title: 'Long note ' + i, html: '<p>Row ' + i + ' of a long list, long enough for two lines of preview text in the index.</p>', folder: null, updated: new Date(2021, 5, 30 - Math.floor(i / 4), 20 - (i % 4)).getTime() }))
      .concat([{ id: 'clipboard', title: CLIP_TITLE, html: '', folder: null, updated: 0, attachments: [] }]);
    long.activeId = 'L0'; long.tabs = ['L0'];
    const lp = await t.open({ width: 1440, height: 700, seed: long });
    const box = await t.box(lp, '.tk-listscroll');
    await lp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    /* 2,250px lands mid-day: a day is a 36px header and four 63px rows (one-line preview, no
       tag), so 2,400 was the exact moment the next header pushes the pinned one out, with no
       row under it to name */
    for (const dy of [400, 400, 400, 400, 400, 250]) { await lp.mouse.wheel(0, dy); await sleep(80); }
    await sleep(300);
    const pin = await lp.evaluate(() => {
      const sc = document.querySelector('.tk-listscroll'), top = sc.getBoundingClientRect().top;
      const at = Array.from(document.querySelectorAll('.dk-day')).filter((d) => { const r = d.getBoundingClientRect(); return r.top <= top + 1 && r.bottom > top + 2; });
      const h = at[at.length - 1], hb = h ? h.getBoundingClientRect() : null;
      const under = hb ? document.elementFromPoint(hb.left + 40, hb.bottom + 14) : null, row = under && under.closest('.tk-listitem');
      return { scrollTop: Math.round(sc.scrollTop), pinned: at.map((d) => d.textContent.trim()), under: row ? row.getAttribute('data-tk-id') : null };
    });
    const underDay = pin.under ? dayLabelFor(long.notes.find((n) => n.id === pin.under).updated) : null;
    t.expect(pin.scrollTop > 1000 && pin.pinned.length === 1, 'scrolled ' + pin.scrollTop + 'px: exactly one day header is pinned at the top (pinned: ' + JSON.stringify(pin.pinned) + ')');
    t.expect(pin.pinned[0] === underDay, 'the pinned header names the day of the row under it ("' + pin.pinned[0] + '", row ' + pin.under + ' is ' + underDay + ')');
  } },

  { name: 'index: sort flips group order', run: async (t) => {
    const page = await t.open(Object.assign({}, DESK, { seed: groupSeed() }));
    const word = () => page.evaluate(() => ({ lbl: document.querySelector('.tk-sortbtn .tk-sortlbl').textContent, aria: document.querySelector('.tk-sortbtn').getAttribute('aria-label'), desc: window.__noetApp.state.sortDesc }));
    const A = await t.groups(page), w0 = await word();
    t.expect(w0.lbl === 'Newest first' && w0.desc !== false, 'starts "Newest first" (' + JSON.stringify(w0) + ')');
    await t.click(page, '.tk-sortbtn', 'the sort button in the index head');
    await t.waitFor(page, () => window.__noetApp.state.sortDesc === false && document.querySelector('.tk-sortbtn .tk-sortlbl').textContent === 'Oldest first', null, 'a click on the sort button to switch to "Oldest first"');
    const B = await t.groups(page);
    const rev = A.groups.slice().reverse().map((g) => [g.label, g.ids.slice().reverse()]);
    t.expect(B.orphans.length === 0 && JSON.stringify(B.groups.map((g) => [g.label, g.ids])) === JSON.stringify(rev), 'oldest first: the groups AND the rows in each are reversed — got ' + JSON.stringify(B.groups.map((g) => [g.label, g.ids])));
    t.expect(/Oldest first/.test((await word()).aria), 'the button names the order it shows (aria-label "' + (await word()).aria + '")');
    await t.reload(page);
    const C = await t.groups(page), w1 = await word();
    t.expect(w1.desc === false && w1.lbl === 'Oldest first' && JSON.stringify(C.groups.map((g) => [g.label, g.ids])) === JSON.stringify(rev), 'the order survives a reload (' + JSON.stringify(w1) + ')');
    await t.click(page, '.tk-sortbtn');
    await t.waitFor(page, () => window.__noetApp.state.sortDesc === true && document.querySelector('.tk-sortbtn .tk-sortlbl').textContent === 'Newest first', null, 'a second click to go back to "Newest first"');
    const D = await t.groups(page);
    t.expect(JSON.stringify(D.groups.map((g) => [g.label, g.ids])) === JSON.stringify(A.groups.map((g) => [g.label, g.ids])), 'newest first again: the original groups');
  } },

  { name: 'index: row contract and path tags', run: async (t) => {
    const seed = seedState();
    seed.folders.push({ id: 'fc', name: 'Gamma', parent: 'fb' });
    seed.notes[1].folder = 'fc';                      // d2 in Beta › Gamma
    seed.notes[3].favorite = true;                    // d4 (Alpha) is a favourite
    seed.notes[4].icon = '☕';                         // d5 keeps its emoji
    seed.notes[0].title = 'Desk note one with a title long enough that it has to give way to the folder tag';
    seed.notes[2].html = '<p>' + 'A preview long enough to fill two lines of the index and more, '.repeat(4) + '</p>';   // d3
    seed.indexRows = 'line';   // Settings › Note list "Title and one line": the preview is drawn (the default draws titles only)
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => {
      const k = r.children, box = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
      const tag = r.querySelector('.dk-rowtag'), dot = tag ? getComputedStyle(tag, '::before') : null;
      return { id: r.getAttribute('data-tk-id'), n: k.length, cls: Array.from(k).map((c) => c.className), tags: Array.from(k).map((c) => c.tagName),
        title: k[0] && k[0].textContent.trim(), tagIn: Array.from(k).findIndex((c) => !!c.querySelector('.dk-rowtag')),
        up: (r.querySelector('.dk-tagup') || {}).textContent || '', sep: (r.querySelector('.dk-tagsep') || {}).textContent || '', leaf: (r.querySelector('.dk-tagleaf') || {}).textContent || '',
        tagTitle: tag ? tag.title : '', dot: dot ? dot.backgroundColor : '', dotW: dot ? dot.width : '',
        star: !!(k[0] && k[0].querySelector('.dk-rowstar')), starShown: !!(k[0] && k[0].querySelector('.dk-rowstar') && k[0].querySelector('.dk-rowstar').getBoundingClientRect().width > 0),
        emoji: ((k[0] && k[0].querySelector('.dk-rowemoji')) || {}).textContent || '',
        row: box(r), name: box(r.querySelector('.dk-rowname')), tbox: box(k[0]), tagBox: box(tag), snip: box(k[1]),
        metaH: k[2].getBoundingClientRect().height, pad: parseFloat(getComputedStyle(r).paddingRight), padL: parseFloat(getComputedStyle(r).paddingLeft),
        nameLines: Math.round(r.querySelector('.dk-rowname').getBoundingClientRect().height / parseFloat(getComputedStyle(r.querySelector('.dk-rowname')).lineHeight)),
        snipLines: Math.round(k[1].getBoundingClientRect().height / parseFloat(getComputedStyle(k[1]).lineHeight)),
        snipCut: k[1].scrollWidth > k[1].clientWidth + 1, snipEll: getComputedStyle(k[1]).textOverflow,
        metaShown: getComputedStyle(k[2]).display !== 'none', metaTag: k[2].getAttribute('data-tag') };
    }));
    const exp = await t.expectedList(page), titles = await page.evaluate(() => Array.from(document.querySelectorAll('.tk-listitem > div:first-child')).map((e) => e.textContent.trim()));
    // the probe reads the title child's text: a note's own emoji comes first, as it always has
    t.expect(rows.length === 6 && JSON.stringify(titles) === JSON.stringify(exp.map((n) => (n.id === 'd5' ? '☕' : '') + n.title)), 'titles read from .tk-listitem > div:first-child are the note titles ' + JSON.stringify(titles));
    for (const r of rows) {
      t.expect(r.n === 3 && r.tags.join() === 'DIV,DIV,DIV', 'row ' + r.id + ' has exactly three div children (' + r.tags + ')');
      t.expect(/\btk-rowtitle\b/.test(r.cls[0]) && /\btk-rowsnip\b/.test(r.cls[1]) && /\btk-rowmeta\b/.test(r.cls[2]), 'row ' + r.id + ' children carry the hooks .tk-rowtitle, .tk-rowsnip, .tk-rowmeta in that order (' + r.cls.join(' | ') + ')');
      t.expect(r.metaH === 0, 'row ' + r.id + ': the row\'s own date and folder line are not drawn on the desk (the day header carries the date; a row is the title and one line at most)');
      t.expect(r.snip.t >= r.tbox.b - 1, 'row ' + r.id + ': the preview sits under the title line');
    }
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    /* nested folder: the full path, in the THIRD child. The desk no longer draws it (the owner,
       2026-11-15: a row is the title, or the title and one line); the phone shows its leaf. */
    const g = by.d2;
    t.expect(g.tagIn === 2, 'the folder tag is inside the third child (.tk-rowmeta), not the title child (found in child ' + (g.tagIn + 1) + ')');
    t.expect(g.up === 'Beta' && g.sep === '›' && g.leaf === 'Gamma' && g.tagTitle === 'Beta › Gamma', 'a note in a subfolder shows its path "Beta › Gamma" (' + JSON.stringify([g.up, g.sep, g.leaf, g.tagTitle]) + ')');
    t.expect(g.tagBox.l === 0 && g.tagBox.r === 0 && !g.metaShown, 'the desk does not draw the tag line, under the preview or anywhere (tag box ' + JSON.stringify(g.tagBox) + ')');
    // a root folder: no parent part
    t.expect(by.d1.up === '' && by.d1.leaf === 'Alpha' && by.d1.tagIn === 2, 'a root folder shows its name alone ("' + by.d1.leaf + '")');
    t.expect(by.d1.name.r <= by.d1.row.r - by.d1.pad + 0.5 && by.d1.name.r >= by.d1.row.r - by.d1.pad - 24 && by.d1.nameLines === 2, 'a long title has the row\'s whole width and two lines before it ellipsizes (title right ' + by.d1.name.r + ', row content right ' + (by.d1.row.r - by.d1.pad) + ', ' + by.d1.nameLines + ' lines)');
    // the preview is ONE line (2026-11-15: "remove 2nd row text"): a long one is cut with an
    // ellipsis on its first line, it does not wrap to a second
    t.expect(rows.every((r) => r.snipLines === 1), 'every row\'s preview is one line (' + rows.map((r) => r.id + ':' + r.snipLines).join(' ') + ')');
    t.expect(by.d3.snipCut && by.d3.snipEll === 'ellipsis', 'a long preview is cut on its first line with an ellipsis (d3 cut ' + by.d3.snipCut + ', text-overflow ' + by.d3.snipEll + ')');
    // unfiled: no tag at all; on the desk no row draws its tag line, filed or not (data-tag is the phone's)
    t.expect(by.d3.tagIn === -1 && by.d6.tagIn === -1, 'an unfiled note has no folder tag');
    t.expect(!by.d3.metaShown && by.d3.metaTag === '0' && !by.d2.metaShown && by.d2.metaTag === '1', 'no desk row draws a tag line, filed or not (d3 ' + by.d3.metaShown + ', d2 ' + by.d2.metaShown + ')');
    /* in a folder's own list a note filed right there has no tag (every row saying "Beta" in
       Beta was noise), and one in a subfolder carries the path BELOW the open folder; the tag's
       title keeps the full path. All notes (above) carries the full path. The phone draws it. */
    await t.click(page, '.tk-rail .dk-frow[data-folder="fb"] .dk-rowbtn', 'the Beta folder');
    await t.waitFor(page, () => window.__noetApp.state.sel === 'fb' && document.querySelectorAll('.tk-listitem').length === 2, null, 'Beta to list its two notes (d2 in Gamma, d5 in Beta)');
    const inBeta = await page.evaluate(() => Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => ({ id: r.getAttribute('data-tk-id'), shown: getComputedStyle(r.querySelector('.tk-rowmeta')).display !== 'none',
      up: (r.querySelector('.dk-tagup') || {}).textContent || '', leaf: (r.querySelector('.dk-tagleaf') || {}).textContent || '', tip: (r.querySelector('.dk-rowtag') || {}).title || '' })));
    const ib = Object.fromEntries(inBeta.map((x) => [x.id, x]));
    t.expect(ib.d5 && !ib.d5.shown && !ib.d5.leaf, 'in Beta, a note filed in Beta has no tag (' + JSON.stringify(ib.d5) + ')');
    t.expect(ib.d2 && !ib.d2.shown && ib.d2.up === '' && ib.d2.leaf === 'Gamma' && ib.d2.tip === 'Beta › Gamma', 'in Beta, a note in Beta › Gamma carries "Gamma" and keeps the full path in its title, undrawn on the desk (' + JSON.stringify(ib.d2) + ')');
    await t.click(page, page.locator('.tk-rail .dk-row').filter({ hasText: 'All notes' }), 'All notes');
    await t.waitFor(page, () => window.__noetApp.state.sel === 'all' && document.querySelectorAll('.tk-listitem').length === 6, null, 'All notes again');
    // favourite star beside the title; the emoji the note already had stays
    t.expect(by.d4.star && by.d4.starShown && rows.filter((r) => r.star).map((r) => r.id).join() === 'd4', 'only the favourite (d4) has the star, drawn in its title line (' + rows.filter((r) => r.star).map((r) => r.id) + ')');
    t.expect(by.d5.emoji === '☕', 'a note\'s own emoji stays in its row ("' + by.d5.emoji + '")');
    // the desk hides the phone's foot; the phone keeps it (and its own row look)
    const foot = await page.evaluate(() => ({ n: document.querySelectorAll('.tk-listfoot').length, d: getComputedStyle(document.querySelector('.tk-listfoot')).display }));
    t.expect(foot.n === 1 && foot.d === 'none', 'the desk keeps .tk-listfoot in the DOM but hides it (' + JSON.stringify(foot) + ')');
    const phone = await t.open(Object.assign({}, PHONE, { seed }));
    const ph = await phone.evaluate(() => { const r = document.querySelector('.tk-listitem[data-tk-id="d2"]'), cs = (s) => { const e = document.querySelector(s); return e ? getComputedStyle(e).display : 'absent'; };
      return { foot: cs('.tk-listfoot'), day: cs('.dk-day'), up: getComputedStyle(r.querySelector('.dk-tagup')).display, leaf: getComputedStyle(r.querySelector('.dk-tagleaf')).display, star: cs('.dk-rowstar'), date: getComputedStyle(r.querySelector('.dk-rowdate')).display, grid: getComputedStyle(r).display, kids: r.children.length,
        tw: getComputedStyle(r.querySelector('.tk-rowtitle')).fontWeight, ts: getComputedStyle(r.querySelector('.tk-rowtitle')).fontSize, ss: getComputedStyle(r.querySelector('.tk-rowsnip')).fontSize }; });
    t.expect(ph.foot === 'flex' && ph.day === 'none' && ph.up === 'none' && ph.star === 'none' && ph.date !== 'none' && ph.leaf !== 'none' && ph.grid === 'block' && ph.kids === 3, 'the phone keeps its row: date + folder name, no day headers, no path, no star, the foot shown (' + JSON.stringify(ph) + ')');
    // noet-compact.css styles the children by their hooks (polish #6: a 16.5px / 650 title, a 14px preview)
    t.expect(ph.tw === '650' && ph.ts === '16.5px' && ph.ss === '14px', 'the phone\'s row text keeps its sizes through the .tk-row* hooks (title ' + ph.ts + ' / ' + ph.tw + ', preview ' + ph.ss + ')');
  } },

  /* 2026-11-15: "for the note list I only want the title to be displayed by default. Let the
     user turn on title only or title with one extra row of text." A library that never chose (no
     indexRows saved, as every library before this) lists titles alone on the desk: no preview, no
     folder line, a row that is its title and its padding. The rows keep their three children
     (the probes and the phone read them), the day headers still date the groups, the selection
     bar fits the shorter row, an unknown saved value reads as the default without being
     rewritten, and the phone's list keeps its own rows. */
  { name: 'index: rows show the title alone by default', run: async (t) => {
    const seed = seedState();
    seed.notes[2].html = '<p>' + 'A preview long enough to fill a line of the index and more, '.repeat(3) + '</p>';   // d3
    seed.activeId = 'd2';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    await page.mouse.move(1000, 500);   // no row hovered
    const g = await page.evaluate(() => {
      const box = (e) => { const b = e.getBoundingClientRect(); return { t: b.top, b: b.bottom, h: b.height }; };
      return { saved: window.__noetApp.state.indexRows, mode: document.querySelector('.dk-list').getAttribute('data-rows'),
        rows: Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => { const k = r.children, cs = getComputedStyle(r), bar = getComputedStyle(r, '::before');
          return { id: r.getAttribute('data-tk-id'), n: k.length, snip: getComputedStyle(k[1]).display, snipH: k[1].getBoundingClientRect().height, snipText: k[1].textContent,
            meta: getComputedStyle(k[2]).display, metaH: k[2].getBoundingClientRect().height, row: box(r), title: box(k[0]),
            padT: parseFloat(cs.paddingTop), padB: parseFloat(cs.paddingBottom), on: r.getAttribute('data-on'), barT: parseFloat(bar.top), barB: parseFloat(bar.bottom), barC: bar.content }; }),
        days: Array.from(document.querySelectorAll('.dk-dayset > .dk-day')).map((d) => ({ shown: getComputedStyle(d).display !== 'none' && d.getBoundingClientRect().height > 0, text: d.textContent.trim() })) };
    });
    t.expect(g.saved === 'title' && g.mode === 'title', 'a library that never chose lists titles only (state ' + g.saved + ', data-rows ' + g.mode + ')');
    t.expect(g.rows.length === 6 && g.rows.every((r) => r.n === 3), 'six rows, each still with its three children (' + g.rows.map((r) => r.id + ':' + r.n).join(' ') + ')');
    for (const r of g.rows) {
      t.expect(r.snip === 'none' && r.snipH === 0 && r.meta === 'none' && r.metaH === 0, 'row ' + r.id + ' draws neither the preview nor the folder line (preview ' + r.snip + ' ' + r.snipH + 'px, folder line ' + r.meta + ' ' + r.metaH + 'px)');
      t.expect(r.row.h > 0 && Math.abs(r.row.h - (r.title.h + r.padT + r.padB)) <= 1, 'row ' + r.id + ' is its title and its padding, nothing under it (row ' + r.row.h + 'px, title ' + r.title.h + ' + ' + (r.padT + r.padB) + ')');
    }
    const d3 = g.rows.find((r) => r.id === 'd3');
    t.expect(d3 && d3.snipText.startsWith('A preview long enough'), 'the preview text is still in the row\'s second child, undrawn ("' + (d3 ? d3.snipText.slice(0, 30) : '') + '")');
    const sel = g.rows.find((r) => r.on === '1');
    t.expect(sel && sel.id === 'd2' && sel.barC !== 'none' && sel.barT > 0 && sel.barB > 0 && sel.barT + sel.barB < sel.row.h - 8, 'the open note\'s selection bar stands inside the shorter row (top ' + (sel && sel.barT) + ', bottom ' + (sel && sel.barB) + ', row ' + (sel && sel.row.h) + ')');
    t.expect(g.days.length >= 1 && g.days.every((d) => d.shown && d.text.length > 0), 'the day headers still date the groups (' + JSON.stringify(g.days) + ')');
    await openSettings(t, page);
    const o = await page.evaluate(() => Array.from(document.querySelectorAll('.dk-set .dk-rowopt')).map((b) => [b.getAttribute('data-key'), b.getAttribute('data-on'), b.getAttribute('aria-pressed'), b.textContent.trim()]));
    t.expect(JSON.stringify(o) === JSON.stringify([['title', '1', 'true', 'Title only'], ['line', '0', 'false', 'Title and one line']]), 'Settings › Note list offers "Title only" (chosen) and "Title and one line" (' + JSON.stringify(o) + ')');
    /* a value this build does not know reads as the default and is left as it was */
    const odd = seedState(); odd.indexRows = 'compact';
    const p2 = await t.open(Object.assign({}, DESK, { seed: odd }));
    const u = await p2.evaluate(() => ({ s: window.__noetApp.state.indexRows, mode: document.querySelector('.dk-list').getAttribute('data-rows'), snip: getComputedStyle(document.querySelector('.tk-listitem .tk-rowsnip')).display }));
    t.expect(u.s === 'compact' && u.mode === 'title' && u.snip === 'none', 'an unknown saved value shows titles only and is not rewritten (' + JSON.stringify(u) + ')');
    /* the phone keeps its own rows: title, preview, date line */
    const phone = await t.open(Object.assign({}, PHONE, { seed }));
    const ph = await phone.evaluate(() => { const r = document.querySelector('.tk-listitem[data-tk-id="d1"]'); return { mode: document.querySelector('.dk-list').getAttribute('data-rows'), snip: getComputedStyle(r.children[1]).display, meta: getComputedStyle(r.children[2]).display }; });
    t.expect(ph.snip !== 'none' && ph.meta !== 'none', 'the phone\'s rows still show their preview and date line (' + JSON.stringify(ph) + ')');
  } },

  { name: 'index: snippet blocks are separated', run: async (t) => {
    const seed = seedState();
    const tail = Array.from({ length: 60 }, (_, i) => '<p>Paragraph ' + i + ' of a long note that goes on well past what a preview can show.</p>').join('') + '<p>TAILMARK at the very end</p>';
    Object.assign(seed.notes[0], { html: '<div>V60, 1:16. 22g in, 352g out, 2:45 total.</div><div><br></div><blockquote>Grind coarser when it stalls.</blockquote>' });
    Object.assign(seed.notes[1], { html: '<h2>Before shipping</h2><ol><li>Offline cache</li><li>Import zip</li></ol>' });
    Object.assign(seed.notes[2], { html: '<p>one <b>bold</b> <i>word</i> here<br>next line</p>' });
    Object.assign(seed.notes[3], { html: '' });
    Object.assign(seed.notes[4], { html: tail });
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const snip = (id) => page.evaluate((i) => { const e = document.querySelector('.tk-listitem[data-tk-id="' + i + '"] > .tk-rowsnip'); return { text: e.textContent, empty: e.getAttribute('data-empty'), style: getComputedStyle(e).fontStyle }; }, id);
    const a = await snip('d1'), b = await snip('d2'), c = await snip('d3'), d = await snip('d4'), e = await snip('d5');
    t.expect(a.text === 'V60, 1:16. 22g in, 352g out, 2:45 total. · Grind coarser when it stalls.', 'blocks are joined with " · " (got "' + a.text + '")');
    t.expect(b.text === 'Before shipping · Offline cache · Import zip', 'a heading and list items are separate blocks (got "' + b.text + '")');
    t.expect(c.text === 'one bold word here · next line', 'inline formatting does not split a block; a line break does (got "' + c.text + '")');
    t.expect(d.text === 'No additional text' && d.empty === '1' && d.style === 'italic', 'an empty note says so, in italics (' + JSON.stringify(d) + ')');
    t.expect(e.text.length <= 401 && e.text.endsWith('…') && !e.text.includes('TAILMARK') && e.text.startsWith('Paragraph 0 of a long note'), 'a long note\'s preview is its start, capped (' + e.text.length + ' chars, ends "' + e.text.slice(-20) + '")');
    // the search still reads the whole note, not the preview
    await t.click(page, '.tk-rail .tk-searchbox input');
    await page.keyboard.type('tailmark');
    await t.waitFor(page, () => { const r = document.querySelectorAll('.tk-listitem[data-tk-id]'); return r.length === 1 && r[0].getAttribute('data-tk-id') === 'd5'; }, null, 'a search for text past the preview to find the long note');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => document.querySelectorAll('.tk-listitem').length === 6, null, 'Escape to clear the search');
    // the preview follows an edit: the memo is keyed on the note's html
    await t.click(page, '.tk-listitem[data-tk-id="d1"]');
    await t.waitFor(page, () => document.getElementById('ed').dataset.tkNote === 'd1', null, 'd1 to open');
    await t.click(page, '#ed');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Zanzibar reef');
    await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'd1'); return window.__noetApp.state.saveState === 'saved' && /Zanzibar reef/.test(n.html); }, null, 'the edit to be saved into the note', 6000);
    await t.waitFor(page, () => (document.querySelector('.tk-listitem[data-tk-id="d1"] > .tk-rowsnip') || {}).textContent === 'Zanzibar reef', null, 'the row\'s preview to follow the edit (it reads "' + (await snip('d1')).text + '" before)');
  } },

  { name: 'index: drag a row to a folder still files it', run: async (t) => {
    const seed = seedState();
    seed.folders.push({ id: 'fc', name: 'Gamma', parent: 'fb' });
    seed.folderOpen = { fb: true };
    seed.indexRows = 'line';   // Title and one line: the preview is there to be dragged by
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const note = (id) => page.evaluate((i) => { const n = window.__noetApp.state.notes.find((x) => x.id === i), r = document.querySelector('.tk-listitem[data-tk-id="' + i + '"]'); return { folder: n.folder, tag: r ? r.querySelector('.tk-rowmeta').textContent.replace(/\s+/g, '') : null, rows: document.querySelectorAll('.tk-listitem[data-tk-id="' + i + '"]').length, all: document.querySelectorAll('.tk-listitem').length, active: window.__noetApp.state.activeId }; }, id);
    t.expect((await note('d3')).folder == null && (await note('d6')).folder == null, 'd3 and d6 start unfiled');
    // drag by the PREVIEW (the grid's second row) onto a subfolder
    await t.drag(page, '.tk-listitem[data-tk-id="d3"] > .tk-rowsnip', '.tk-rail .dk-frow[data-folder="fc"]');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd3') || {}).folder === 'fc', null, 'a row dragged by its preview onto Gamma to be filed there');
    const a = await note('d3');
    t.expect(a.rows === 1 && a.all === 6 && a.active === 'd1', 'the filed note is still listed once, nothing else moved, the open note is unchanged (' + JSON.stringify(a) + ')');
    await t.waitFor(page, () => /Beta›Gamma/.test(document.querySelector('.tk-listitem[data-tk-id="d3"] .dk-rowtag').textContent.replace(/\s+/g, '')), null, 'the row\'s tag to read "Beta › Gamma"');
    // drag the SELECTED row by its title onto a root folder
    await t.drag(page, '.tk-listitem[data-tk-id="d1"] > .tk-rowtitle', '.tk-rail .dk-frow[data-folder="fb"]');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd1') || {}).folder === 'fb', null, 'the selected row dragged by its title onto Beta to be filed there');
    const b = await note('d1');
    t.expect(b.active === 'd1' && b.rows === 1 && b.tag.endsWith('Beta'), 'the selected row stays selected and now reads "Beta" (' + JSON.stringify(b) + ')');
    await t.reload(page);
    t.expect((await note('d3')).folder === 'fc' && (await note('d1')).folder === 'fb', 'both filings survive a reload');
  } },

  { name: 'index: multi-select ticks rows and archives, moves and deletes them together', run: async (t) => {
    const seed = seedState();
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const sel = (id) => '.tk-listitem[data-tk-id="' + id + '"]';
    const picks = () => page.evaluate(() => Array.from(document.querySelectorAll('.tk-listitem[data-pick="1"]')).map((r) => r.getAttribute('data-tk-id')).sort());
    const mod = async (key, fn) => { await page.keyboard.down(key); try { await fn(); } finally { await page.keyboard.up(key); } };
    t.expect((await picks()).length === 0 && !(await page.$('.dk-pickbar')), 'nothing is ticked and there is no bulk bar at the start');
    // ⌘-click adds rows WITHOUT opening them
    await mod('Meta', async () => { await t.click(page, sel('d3')); await t.click(page, sel('d5')); });
    await t.waitFor(page, () => document.querySelectorAll('.tk-listitem[data-pick="1"]').length === 2, null, 'two ⌘-clicked rows to be ticked');
    const a = await page.evaluate(() => ({ active: window.__noetApp.state.activeId, bar: (document.querySelector('.dk-pickn') || {}).textContent }));
    t.expect(a.active === 'd1' && a.bar === '2 selected', '⌘-click ticks without opening, and the bar reads "2 selected" (' + JSON.stringify(a) + ')');
    // Shift-click ticks the span from the last ticked row
    await mod('Shift', async () => { await t.click(page, sel('d2')); });
    await t.waitFor(page, () => document.querySelectorAll('.tk-listitem[data-pick="1"]').length >= 4, null, 'Shift-click to tick the rows between d5 and d2');
    const span = await picks();
    t.expect(['d2', 'd3', 'd4', 'd5'].every((i) => span.includes(i)) && !span.includes('d6'), 'the range d2..d5 is ticked and d6 is not (' + span + ')');
    // Esc clears
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.querySelector('.dk-pickbar') && !document.querySelector('.tk-listitem[data-pick="1"]'), null, 'Esc to clear the selection and hide the bar');
    // archive two together
    await mod('Meta', async () => { await t.click(page, sel('d3')); await t.click(page, sel('d4')); });
    await t.waitFor(page, () => !!document.querySelector('.dk-pickbar'), null, 'the bulk bar');
    await t.click(page, '.dk-pickbar .dk-pickbtn:nth-of-type(2)');
    await t.waitFor(page, () => { const n = window.__noetApp.state.notes; return n.find((x) => x.id === 'd3').archived && n.find((x) => x.id === 'd4').archived; }, null, 'both ticked notes to be archived by one click');
    const b = await page.evaluate(() => ({ rows: document.querySelectorAll('.tk-listitem').length, others: window.__noetApp.state.notes.filter((x) => x.archived).length, bar: !!document.querySelector('.dk-pickbar') }));
    t.expect(b.rows === 4 && b.others === 2 && !b.bar, 'only the two ticked notes archived, they left the list, the bar is gone (' + JSON.stringify(b) + ')');
    // delete two together through the bar's confirm
    await mod('Meta', async () => { await t.click(page, sel('d5')); await t.click(page, sel('d6')); });
    await t.click(page, '.dk-pickbar .dk-pickdel');
    await t.waitFor(page, () => !!document.querySelector('.dk-mitem[data-tone="err"]'), null, 'the delete confirm');
    await t.click(page, '.dk-mitem[data-tone="err"]');
    await t.waitFor(page, () => !window.__noetApp.state.notes.some((x) => x.id === 'd5' || x.id === 'd6'), null, 'both ticked notes to be deleted');
    const c = await page.evaluate(() => window.__noetApp.state.notes.filter((x) => !x.archived).map((x) => x.id).sort());
    t.expect(c.includes('d1') && c.includes('d2') && !c.includes('d5'), 'the unticked notes are untouched (' + c + ')');
  } },

  { name: 'paint: index rows take the selection tokens', run: async (t) => {
    /* the mockups' literal colours (OptionD-Library / OptionD-Light-Honey, middle column), typed
       out: index paper, the selected row's fill, its bar, Honey's ring (the tag dots went with the
       desk's tag line, 2026-11-15). Honey's bar is
       accent-DEEP (#b77e14) — the mockup's raw honey is ~2:1 on the white card. Text colours are
       read as computed styles (antialiased glyph pixels are not a colour). */
    const THEMES = [
      { flavor: 'mocha', accent: 'peach', index: [24, 24, 37], sel: [37, 37, 51], bar: [250, 179, 135], ring: null,
        title: 'rgb(205, 214, 244)', selTitle: 'rgb(250, 179, 135)', selWeight: '600', snip: 'rgb(147, 153, 178)' },
      { flavor: 'honey', accent: 'yellow', index: [247, 245, 240], sel: [255, 255, 255], bar: [183, 126, 20], ring: [230, 226, 216],
        title: 'rgb(27, 26, 22)', selTitle: 'rgb(27, 26, 22)', selWeight: '700', snip: 'rgb(90, 86, 77)' }
    ];
    const near = (a, b, d = 1) => a.length === 3 && Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= d;
    for (const th of THEMES) {
      const seed = seedState(); seed.flavor = th.flavor; seed.accent = th.accent;
      seed.folders = [{ id: 'f1', name: 'Getting started' }, { id: 'f2', name: 'Work' }, { id: 'f3', name: 'Personal' }];
      ['f1', 'f2', 'f3', 'f1', 'f2', 'f3'].forEach((f, i) => { seed.notes[i].folder = f; });
      seed.activeId = 'd2';
      seed.indexRows = 'line';   // Title and one line: the preview's colour is painted too
      const page = await t.open(Object.assign({}, DESK, { seed }));
      await page.mouse.move(1000, 500);   // no row hovered
      await sleep(150);
      const g = await page.evaluate(() => {
        const b = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
        const sel = document.querySelector('.tk-listitem[data-on="1"]'), other = document.querySelector('.tk-listitem[data-tk-id="d4"]');
        const cs = (e) => getComputedStyle(e);
        return { vw: innerWidth, sel: b(sel), other: b(other), selId: sel.getAttribute('data-tk-id'),
          title: cs(other.querySelector('.tk-rowtitle')).color, selTitle: cs(sel.querySelector('.tk-rowtitle')).color, selWeight: cs(sel.querySelector('.tk-rowtitle')).fontWeight,
          snip: cs(other.querySelector('.tk-rowsnip')).color,
          ff: cs(other.querySelector('.tk-rowtitle')).fontFamily };
      });
      const png = readPng(await page.screenshot()), k = png.w / g.vw, px = (x, y) => png.at(Math.round(x * k), Math.round(y * k));
      const tag = th.flavor + ': ';
      /* fills are sampled 40px into the row: the sheet's shadow (phase 3; the mockups draw it
         too) reaches the index's right edge by one level (23,23,36 at x 560 in OptionD-Library) */
      console.log('  [' + t.engine + '] ' + th.flavor + ' sRGB: selected row ' + px(g.sel.x + 40, g.sel.y + 4) + ' · index ' + px(g.other.x + 40, g.other.y + 4) + ' · bar ' + px(g.sel.x + 1, g.sel.y + g.sel.h / 2) + (th.ring ? ' · ring ' + px(g.sel.x - 1, g.sel.y + g.sel.h / 2) : '') + ' · title ' + g.title + ' / selected ' + g.selTitle + ' ' + g.selWeight + ' · preview ' + g.snip);
      t.expect(g.selId === 'd2', tag + 'the open note\'s row is the selected one (' + g.selId + ')');
      const selPx = px(g.sel.x + 40, g.sel.y + 4), idxPx = px(g.other.x + 40, g.other.y + 4);
      t.expect(near(selPx, th.sel), tag + 'the selected row is filled with the selection token rgb(' + th.sel + ') (painted rgb(' + selPx + '))');
      t.expect(near(idxPx, th.index), tag + 'an unselected row shows the index paper rgb(' + th.index + ') (painted rgb(' + idxPx + '))');
      const barPx = px(g.sel.x + 1, g.sel.y + g.sel.h / 2);
      t.expect(near(barPx, th.bar, 2), tag + 'the selection bar is rgb(' + th.bar + ') (painted rgb(' + barPx + '))');
      if (th.ring) { const ringPx = px(g.sel.x - 1, g.sel.y + g.sel.h / 2); t.expect(near(ringPx, th.ring, 2), tag + 'the selected card has its hairline ring rgb(' + th.ring + ') (painted rgb(' + ringPx + '))'); }
      t.expect(g.title === th.title && g.selTitle === th.selTitle && g.selWeight === th.selWeight, tag + 'titles: ' + th.title + ', selected ' + th.selTitle + ' at ' + th.selWeight + ' (got ' + g.title + ', ' + g.selTitle + ' at ' + g.selWeight + ')');
      t.expect(g.snip === th.snip, tag + 'preview ' + th.snip + ' (got ' + g.snip + ')');
      t.expect(/Iowan Old Style/.test(g.ff), tag + 'titles are set in the serif stack (' + g.ff.slice(0, 40) + ')');
    }
  } },

  /* ---- Option D phase 3: the stage (tabs, sheet, eyebrow, More, gutter) ---- */
  { name: 'sheet: tabs join the sheet and switch notes', run: async (t) => {
    const seed = seedState(); seed.tabs = ['d1', 'd2', 'd3']; seed.activeId = 'd2';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    /* the open tab stands ON the sheet: it covers the sheet's top border where it stands (its
       bottom is 1px below the sheet's top edge), it has the sheet's paper, and the others stop
       short of the border. Read from the boxes, then from the PIXELS of the border row.
       They read as TABS, not a row of words (2026-11-15): every other tab is a shape of its
       own, filled half-way between the bar and the paper with a gap of bar between two, the open
       tab carries the accent along its top, and a pointer over a tab lifts it. */
    const geo = () => page.evaluate(() => {
      const box = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
      const sheet = document.querySelector('.dk-sheet'), on = document.querySelector('.tk-tabs .dk-tab[data-on="1"]');
      const off = Array.from(document.querySelectorAll('.tk-tabs .dk-tab:not([data-on="1"])'));
      const cs = getComputedStyle(sheet), rgb = (c) => (/\d+, \d+, \d+/.exec(c) || [''])[0].split(', ').map(Number);
      return { vw: innerWidth, sheet: box(sheet), on: on && box(on), onBg: on && getComputedStyle(on).backgroundColor, sheetBg: cs.backgroundColor, corner: cs.borderTopLeftRadius,
        onTop: on && rgb(getComputedStyle(on).borderTopColor), offBg: off.map((e) => getComputedStyle(e).backgroundColor), barBg: getComputedStyle(document.querySelector('.dk-stage')).backgroundColor,
        off: off.map(box), tabs: Array.from(document.querySelectorAll('.tk-tabs .dk-tab')).map((e) => e.textContent.trim()),
        closeBtns: Array.from(document.querySelectorAll('.tk-tabs .dk-tab .dk-tabx')).map((b) => b.tagName + ':' + b.getAttribute('aria-label')) };
    });
    let g = await geo();
    t.expect(JSON.stringify(g.tabs) === '["Desk note one","Desk note two","Desk note three"]', 'three tabs, in order (' + JSON.stringify(g.tabs) + ')');
    t.expect(JSON.stringify(g.closeBtns) === '["BUTTON:Close Desk note one","BUTTON:Close Desk note two","BUTTON:Close Desk note three"]', 'every tab\'s close is a real <button> named for its note (' + JSON.stringify(g.closeBtns) + ')');
    t.expect(!!g.on && Math.abs(g.on.b - (g.sheet.t + 1)) <= 0.5, 'the open tab covers the sheet\'s top border: its bottom ' + (g.on && g.on.b) + ' is 1px below the sheet\'s top ' + g.sheet.t);
    t.expect(g.off.length === 2 && g.off.every((o) => o.b <= g.sheet.t + 0.01), 'the other tabs stop at the sheet\'s top edge (' + g.off.map((o) => o.b) + ' vs ' + g.sheet.t + ')');
    t.expect(g.onBg === g.sheetBg, 'the open tab has the sheet\'s paper (' + g.onBg + ' vs ' + g.sheetBg + ')');
    t.expect(g.corner === '0px', 'the sheet is flat: no rounded corner (' + g.corner + ')');
    t.expect(g.offBg.every((c) => c === g.offBg[0] && !/rgba\(.*, 0\)|transparent/.test(c) && c !== g.barBg && c !== g.sheetBg), 'every other tab has a fill of its own, neither the bar nor the paper (' + JSON.stringify({ off: g.offBg, bar: g.barBg, paper: g.sheetBg }) + ')');
    const png = readPng(await page.screenshot()), k = png.w / g.vw, px = (x, y) => png.at(Math.floor(x * k), Math.floor(y * k));
    const under = px(g.on.l + g.on.w / 2, g.sheet.t + 0.5), sheetPx = px(g.sheet.l + g.sheet.w / 2, g.sheet.t + 200), borderPx = px(g.off[0].l + g.off[0].w / 2, g.sheet.t + 0.5);
    t.expect(under.join() === sheetPx.join(), 'the border row under the open tab is the sheet\'s paper (rgb(' + under + ') vs sheet rgb(' + sheetPx + '))');
    t.expect(borderPx.join() !== sheetPx.join(), 'under an inactive tab the border row is the hairline, not paper (rgb(' + borderPx + '))');
    /* the pixels: a tab's face, the bar in the gap between two tabs and above them, the open tab's top edge */
    const o1 = g.off[0], face = px(o1.l + 4, o1.t + o1.h / 2), gap = px((o1.r + g.on.l) / 2, o1.t + o1.h / 2), bar = px(o1.l + o1.w / 2, o1.t - 4), edge = px(g.on.l + g.on.w / 2, g.on.t + 0.5);
    t.expect(g.on.l - o1.r >= 2 && gap.join() === bar.join() && face.join() !== bar.join() && face.join() !== sheetPx.join(), 'each other tab paints its own face on the bar with a gap of bar to the next (face rgb(' + face + '), gap rgb(' + gap + '), bar rgb(' + bar + '), paper rgb(' + sheetPx + '), gap ' + (g.on.l - o1.r) + 'px)');
    t.expect(g.onTop.length === 3 && Math.max(...edge.map((v, i) => Math.abs(v - g.onTop[i]))) <= 1 && edge.join() !== sheetPx.join(), 'the open tab\'s top edge is the accent (rgb(' + edge + ') vs accent-deep rgb(' + g.onTop + '))');
    { const ob = await t.box(page, page.locator('.tk-tabs .dk-tab').filter({ hasText: 'Desk note three' }), 'the third tab');
      await page.mouse.move(ob.x + ob.width / 3, ob.y + ob.height / 2);
      const hov = await t.waitFor(page, (c) => { const e = Array.from(document.querySelectorAll('.tk-tabs .dk-tab')).find((x) => x.textContent.includes('Desk note three')); const b = getComputedStyle(e).backgroundColor; return b !== c && !e.getAnimations().length ? b : false; }, g.offBg[1], 'a pointer over a tab to lift its fill');
      t.expect(hov !== g.sheetBg && hov !== g.barBg, 'a hovered tab is lifted toward the paper, not painted as the open one (' + hov + ')');
      await page.mouse.move(5, 600); }
    /* switch by clicking a tab */
    await t.click(page, page.locator('.tk-tabs .dk-tab').filter({ hasText: 'Desk note three' }).locator('.dk-tablabel'), 'the third tab');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd3' && document.getElementById('title').textContent === 'Desk note three' && document.getElementById('ed').textContent.includes('BODY-d3-marker'), null, 'a click on a tab to open its note in the sheet');
    await t.click(page, page.locator('.tk-tabs .dk-tab').filter({ hasText: 'Desk note one' }).locator('.dk-tablabel'), 'the first note tab');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1' && document.getElementById('title').textContent === 'Desk note one', null, 'a click on the first note tab to open its note');
    g = await geo();
    t.expect(g.corner === '0px', 'the first NOTE tab is open: the sheet stays flat (radius ' + g.corner + ')');
    /* the first tab is the pinned ⇄ Clipboard (phase 5): open, it is the strip's first tab, a few px in from the sheet's left edge, covers its border and has the paper */
    await t.click(page, '.tk-tabs .dk-pin .dk-pinlabel', 'the pinned ⇄ tab');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'clipboard', null, 'the pinned tab to open the Clipboard');
    const pin = await page.evaluate(() => { const p = document.querySelector('.tk-tabs .dk-pin'), r = p.getBoundingClientRect(), s = document.querySelector('.dk-sheet'), f = document.querySelector('.tk-tabs .dk-tab').getBoundingClientRect();
      return { l: r.left, r: r.right, b: r.bottom, first: f.left, sl: s.getBoundingClientRect().left, st: s.getBoundingClientRect().top, corner: getComputedStyle(s).borderTopLeftRadius, bg: getComputedStyle(p).backgroundColor, paper: getComputedStyle(s).backgroundColor }; });
    t.expect(pin.corner === '0px' && pin.l >= pin.sl - 0.5 && pin.l <= pin.sl + 12 && pin.r <= pin.first && Math.abs(pin.b - (pin.st + 1)) <= 0.5 && pin.bg === pin.paper, 'the FIRST tab (⇄) is open: it leads the strip at the sheet\'s left edge, covers its border with the paper, and the sheet stays flat (' + JSON.stringify(pin) + ')');
    await t.click(page, page.locator('.tk-tabs .dk-tab').filter({ hasText: 'Desk note one' }).locator('.dk-tablabel'), 'the first note tab again');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1', null, 'd1 to open again');
    /* close with the tab's own button; + is New note */
    await t.click(page, '.tk-tabs .dk-tab button[aria-label="Close Desk note two"]', 'the close button of the second tab');
    await t.waitFor(page, () => JSON.stringify(window.__noetApp.state.tabs) === '["d1","d3"]' && window.__noetApp.state.activeId === 'd1', null, 'the close button to close that tab only (the open note stays)');
    await t.click(page, '.tk-tabs .dk-tabnew', 'the + at the end of the tabs');
    await t.waitFor(page, () => { const s = window.__noetApp.state; return s.tabs.length === 3 && s.activeId === s.tabs[2] && /^n\d+$/.test(s.activeId) && document.activeElement === document.getElementById('title'); }, null, '+ to create a new note in a new tab with its title focused');

    /* the stated overflow behaviour: tabs shrink to fit (72px at least); past that the strip
       scrolls sideways, + stays at its right end, the open tab is kept in view, and a mouse
       wheel scrolls the strip (it has no scrollbar). 820 wide: a 466px strip for 7 tabs. */
    /* six note tabs and the pinned ⇄ (an old saved 'clipboard' in state.tabs is never drawn as a second tab) */
    const many = seedState(); many.tabs = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'clipboard']; many.activeId = 'd6';
    const narrow = await t.open({ width: 820, height: 900, seed: many });
    const strip = () => narrow.evaluate(() => {
      const s = document.querySelector('.tk-tabs'), sr = s.getBoundingClientRect(), plus = s.querySelector('.dk-tabnew').getBoundingClientRect();
      const tabs = Array.from(s.querySelectorAll('.dk-tab')).map((e) => { const r = e.getBoundingClientRect(); return { id: e.getAttribute('title'), on: e.getAttribute('data-on'), l: r.left, r: r.right, w: r.width }; });
      return { over: s.getAttribute('data-over'), sw: s.scrollWidth, cw: s.clientWidth, sl: s.scrollLeft, l: sr.left, r: sr.right, pad: parseFloat(getComputedStyle(s).paddingLeft) || 0, plus: { l: plus.left, r: plus.right }, tabs };
    });
    let o = await t.waitFor(narrow, () => document.querySelector('.tk-tabs').getAttribute('data-over') === '1' && document.querySelector('.tk-tabs').scrollLeft > 0, null, 'seven tabs in a 466px strip to overflow it and scroll to the open (last) tab');
    o = await strip();
    const onTab = o.tabs.find((x) => x.on === '1');
    const pinBox = await narrow.evaluate(() => { const r = document.querySelector('.tk-tabs .dk-pin').getBoundingClientRect(); return { l: r.left, r: r.right, n: document.querySelectorAll('.tk-tabs .dk-pin').length, dup: document.querySelectorAll('.tk-tabs .dk-tab[title="⇄ Clipboard"]').length }; });
    t.expect(o.tabs.length === 6 && pinBox.n === 1 && pinBox.dup === 0, 'six note tabs and one pinned ⇄ tab (a saved "clipboard" in state.tabs draws no second tab) (' + o.tabs.length + ' tabs, ' + JSON.stringify(pinBox) + ')');
    t.expect(o.pad >= 6 && Math.abs(pinBox.l - (o.l + o.pad)) <= 0.5 && onTab && onTab.l >= pinBox.r - 0.5, 'scrolled: the pinned tab stays at the strip\'s left end (its inset kept) and the open tab is clear of it (pin ' + [pinBox.l, pinBox.r] + ', strip ' + o.l + ' + ' + o.pad + ', open tab from ' + (onTab && onTab.l) + ')');
    t.expect(o.sw > o.cw && o.tabs.every((x) => x.w >= 71.5), 'the tabs overflow the strip and none is narrower than 72px (' + o.tabs.map((x) => Math.round(x.w)).join(',') + ' in ' + o.cw + ')');
    t.expect(onTab && onTab.l >= o.l - 0.5 && onTab.r <= o.plus.l + 0.5, 'the open tab is in view, left of the + (tab ' + (onTab && [onTab.l, onTab.r]) + ', strip ' + o.l + ', + at ' + o.plus.l + ')');
    t.expect(o.plus.l >= o.l && o.plus.r <= o.r + 0.5, 'the + stays inside the strip, at its right end (' + o.plus.l + '–' + o.plus.r + ' in ' + o.l + '–' + o.r + ')');
    t.expect(o.tabs[0].l < o.l, 'the first tab is scrolled out of view to the left (' + o.tabs[0].l + ' < ' + o.l + ')');
    await narrow.mouse.move(o.l + 60, 30);
    await narrow.mouse.wheel(0, -800);
    await t.waitFor(narrow, () => document.querySelector('.tk-tabs').scrollLeft === 0, null, 'a mouse wheel over the strip to scroll it back to its start');
    o = await strip();
    t.expect(o.tabs[0].l >= pinBox.r - 0.5, 'after the wheel the first note tab is in view, right of the pinned tab (' + o.tabs[0].l + ' vs ' + pinBox.r + ')');
    await narrow.mouse.click(o.tabs[0].l + 24, 36);
    await t.waitFor(narrow, () => window.__noetApp.state.activeId === 'd1', null, 'a click on the first tab (scrolled back into view) to open it');
  } },

  { name: 'sheet: More menu reaches every per-note action', run: async (t) => {
    const page = await t.open(DESK);
    const menu = () => page.evaluate(() => {
      const m = document.querySelector('.dk-menu'); if (!m) return null;
      const r = m.getBoundingClientRect(), s = document.querySelector('.dk-sheet').getBoundingClientRect(), a = document.activeElement;
      return { mode: m.getAttribute('data-mode'), parent: m.parentElement.className, items: Array.from(m.querySelectorAll('.dk-mitem')).map((b) => b.textContent.trim()), info: Array.from(m.querySelectorAll('.dk-minfo')).map((b) => b.textContent.trim()),
        roles: Array.from(m.querySelectorAll('.dk-mitem')).map((b) => b.tagName + ':' + b.getAttribute('role')), focus: a && a.classList.contains('dk-mitem') ? a.textContent.trim() : (a ? a.className || a.tagName : null),
        inside: r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom, l: r.left, t: r.top };
    });
    const MORE = ['Move to folder…', 'Archive', 'Clean up with AI', 'AI cleanup settings…', 'Attachments…', 'Text colour…', 'Open in new window', 'Export as .md', 'Delete note…'];
    const openMore = async () => { await t.click(page, '.dk-morebtn', 'the ⋯ More button'); return t.waitFor(page, () => { const m = document.querySelector('.dk-menu[data-mode="more"]'); return !!m && document.activeElement && document.activeElement.classList.contains('dk-mitem'); }, null, 'the More menu to open with its first item focused'); };
    const pick = async (label) => { await t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: label }).first(), 'the "' + label + '" item'); };
    await openMore();
    let m = await menu();
    t.expect(JSON.stringify(m.items) === JSON.stringify(MORE), 'More lists every per-note action: ' + JSON.stringify(m.items));
    t.expect(m.roles.every((r) => r === 'BUTTON:menuitem') && m.focus === 'Move to folder…', 'items are buttons with role menuitem, the first has the focus (' + m.focus + ')');
    t.expect(/\bdk-sheet\b/.test(m.parent) && m.inside, 'the menu lives in the overlay host (the sheet) and inside its box (parent "' + m.parent + '")');
    t.expect((await page.getAttribute('.dk-morebtn', 'aria-expanded')) === 'true', 'the ⋯ button says it is expanded');
    /* keyboard: ↓ ↑ Home End wrap through the items; Esc closes and gives the focus back */
    const focused = () => page.evaluate(() => (document.activeElement || {}).textContent.trim());
    await page.keyboard.press('ArrowDown'); t.expect((await focused()) === 'Archive', '↓ moves to Archive (' + (await focused()) + ')');
    await page.keyboard.press('End'); t.expect((await focused()) === 'Delete note…', 'End moves to the last item (' + (await focused()) + ')');
    await page.keyboard.press('ArrowDown'); t.expect((await focused()) === 'Move to folder…', '↓ on the last item wraps to the first (' + (await focused()) + ')');
    await page.keyboard.press('ArrowUp'); t.expect((await focused()) === 'Delete note…', '↑ on the first item wraps to the last (' + (await focused()) + ')');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.querySelector('.dk-menu') && document.activeElement === document.querySelector('.dk-morebtn'), null, 'Esc to close the menu and put the focus back on ⋯');
    /* the keyboard opens it too, and Enter runs an item */
    await page.keyboard.press('Enter');
    await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="more"]') && document.activeElement.classList.contains('dk-mitem'), null, 'Enter on the focused ⋯ to open the menu');
    /* an outside click closes it */
    await t.click(page, '#title', 'the title (outside the menu)');
    await t.waitFor(page, () => !document.querySelector('.dk-menu'), null, 'a click outside to close the menu');

    /* Export as .md: a real download of this note */
    await openMore();
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), pick('Export as .md')]);
    const body = readFileSync(await dl.path(), 'utf8');
    t.expect(dl.suggestedFilename() === 'desk-note-one.md' && body.startsWith('# Desk note one') && body.includes('BODY-d1-marker'), 'Export as .md downloads this note (' + dl.suggestedFilename() + ', ' + JSON.stringify(body.slice(0, 40)) + ')');
    t.expect(!(await menu()), 'the menu closes after an action');
    /* Clean up with AI: with no key set it opens the AI panel instead of calling anything */
    await openMore(); await pick('Clean up with AI');
    await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return !!p && /AI cleanup/.test(p.textContent); }, null, '"Clean up with AI" to reach the AI cleanup (no key: its panel opens)');
    await page.evaluate(() => window.__noetExtras.UI.closePanel());
    await openMore(); await pick('AI cleanup settings…');
    await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return !!p && /AI proxy key/.test(p.textContent); }, null, '"AI cleanup settings…" to open the AI panel');
    await page.evaluate(() => window.__noetExtras.UI.closePanel());
    await openMore(); await pick('Attachments…');
    await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return !!p && /Attachments — Desk note one/.test(p.textContent); }, null, '"Attachments…" to open this note\'s attachments panel');
    await page.evaluate(() => window.__noetExtras.UI.closePanel());
    /* the eyebrow: Attach opens the file picker, the star toggles the favourite */
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-attach', 'the eyebrow\'s Attach button')]);
    t.expect(!!chooser && chooser.isMultiple(), 'Attach opens the file picker');
    await t.click(page, '.dk-eyebrow .dk-sfav', 'the eyebrow star');
    await t.waitFor(page, () => window.__noetApp.state.notes.find((n) => n.id === 'd1').favorite === true && document.querySelector('.dk-sfav').getAttribute('aria-pressed') === 'true' && !!document.querySelector('.tk-listitem[data-tk-id="d1"] .dk-rowstar'), null, 'the star to make the note a favourite (and its row shows the star)');
    await t.click(page, '.dk-eyebrow .dk-sfav', 'the eyebrow star again');
    await t.waitFor(page, () => !window.__noetApp.state.notes.find((n) => n.id === 'd1').favorite && document.querySelector('.dk-sfav').getAttribute('aria-pressed') === 'false', null, 'a second click to unfavourite it');
    /* Move to folder…: from More, then from the folder tag */
    await openMore(); await pick('Move to folder…');
    await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="move"]'), null, 'Move to folder… to switch the menu to the folder list');
    m = await menu();
    t.expect(JSON.stringify(m.items) === '["Alpha","Beta","No folder"]' && m.inside && m.focus === 'Alpha', 'the folder list, in the host, focused on its first folder: ' + JSON.stringify(m));
    await pick('Beta');
    await t.waitFor(page, () => window.__noetApp.state.notes.find((n) => n.id === 'd1').folder === 'fb' && document.querySelector('.dk-ftag').textContent.trim() === 'Beta', null, 'picking Beta to file the note there (the tag reads Beta)');
    const tag = await t.box(page, '.dk-eyebrow .dk-ftag');
    await t.click(page, '.dk-eyebrow .dk-ftag', 'the folder tag');
    await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="move"]'), null, 'the folder tag to open Move to folder');
    m = await menu();
    t.expect(m.items.join('|') === 'Alpha|Beta|No folder' && Math.abs(m.l - tag.x) <= 12 && m.t > tag.y + tag.height, 'the tag\'s menu opens under the tag (menu ' + m.l + ',' + m.t + ', tag ' + tag.x + ',' + (tag.y + tag.height) + ')');
    await pick('No folder');
    await t.waitFor(page, () => window.__noetApp.state.notes.find((n) => n.id === 'd1').folder === null && document.querySelector('.dk-ftag').textContent.trim() === 'No folder', null, '"No folder" to unfile it');
    /* Delete: asks first; Cancel keeps the note */
    await openMore(); await pick('Delete note…');
    await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="confirm"]'), null, 'Delete note… to ask first');
    m = await menu();
    t.expect(m.info[0] === 'Delete “Desk note one”?' && JSON.stringify(m.items) === '["Yes, delete","Cancel"]', 'the question names the note: ' + JSON.stringify(m.info) + ' ' + JSON.stringify(m.items));
    await pick('Cancel');
    await t.waitFor(page, () => !document.querySelector('.dk-menu') && window.__noetApp.state.notes.some((n) => n.id === 'd1'), null, 'Cancel to keep the note');
    /* Archive, then Unarchive from the Archived view */
    await openMore(); await pick('Archive');
    await t.waitFor(page, () => { const s = window.__noetApp.state; return s.notes.find((n) => n.id === 'd1').archived === true && !s.tabs.includes('d1') && s.activeId !== 'd1'; }, null, 'Archive to archive the note and close its tab');
    await t.click(page, page.locator('.tk-rail .dk-row').filter({ hasText: 'Archived' }), 'the Archived view');
    await t.click(page, '.tk-listitem[data-tk-id="d1"]', 'the archived note');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1', null, 'the archived note to open');
    await openMore();
    m = await menu();
    t.expect(m.items[1] === 'Unarchive', 'on an archived note the item reads Unarchive (' + m.items[1] + ')');
    await pick('Unarchive');
    await t.waitFor(page, () => window.__noetApp.state.notes.find((n) => n.id === 'd1').archived === false, null, 'Unarchive to bring it back');
    /* and a delete that is confirmed */
    await openMore(); await pick('Delete note…'); await pick('Yes, delete');
    await t.waitFor(page, () => !window.__noetApp.state.notes.some((n) => n.id === 'd1'), null, 'Yes, delete to delete the note');
  } },

  { name: 'sheet: slash menu opens at the caret when scrolled', run: async (t) => {
    const seed = seedState();
    seed.notes[0].html = Array.from({ length: 90 }, (_, i) => '<p>Paragraph ' + i + ' of a long note.</p>').join('');   // short lines: the caret is never near the right edge, where the menu is clamped
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const sc = await t.box(page, '.dk-scroll');
    await page.mouse.move(sc.x + sc.width / 2, sc.y + sc.height / 2);
    const scrollTo = async (where) => {
      const want = await page.evaluate((w) => { const s = document.querySelector('.dk-scroll'); return w === 'top' ? 0 : w === 'bottom' ? s.scrollHeight - s.clientHeight : Math.round((s.scrollHeight - s.clientHeight) / 2); }, where);
      for (let i = 0; i < 40; i++) {
        const cur = await page.evaluate(() => document.querySelector('.dk-scroll').scrollTop);
        if (Math.abs(cur - want) < 60) break;
        await page.mouse.wheel(0, Math.max(-900, Math.min(900, want - cur))); await sleep(60);
      }
      return page.evaluate(() => document.querySelector('.dk-scroll').scrollTop);
    };
    const results = [];
    for (const [where, zone] of [['top', 0.12], ['middle', 0.5], ['bottom', 0.88]]) {
      const top = await scrollTo(where);
      /* the paragraph at this height of the visible sheet: click at the end of its text */
      const target = await page.evaluate((z) => {
        const s = document.querySelector('.dk-scroll').getBoundingClientRect(), y = s.top + s.height * z;
        const ps = Array.from(document.querySelectorAll('#ed p'));
        const p = ps.find((e) => { const r = e.getBoundingClientRect(); return r.top <= y && r.bottom >= y; }) || ps.find((e) => e.getBoundingClientRect().top > y) || ps.filter((e) => e.getBoundingClientRect().bottom < y).pop();
        const rg = document.createRange(); rg.selectNodeContents(p);   // the TEXT's line boxes (the element's own rect is the whole block)
        const rects = rg.getClientRects(), last = rects[rects.length - 1];
        return { i: ps.indexOf(p), x: last.right + 6, y: last.top + last.height / 2 };
      }, zone);
      // just past the end of the text: the caret goes to the line's end (no End key: on macOS
      // WebKit, End scrolls instead of moving the caret)
      await page.mouse.click(target.x, target.y);
      await page.keyboard.type('/');
      const g = await t.waitFor(page, () => {
        const m = document.querySelector('.dk-slash'); if (!m || !window.__noetApp.state.slash) return false;
        if (m.getAnimations && m.getAnimations().some((an) => an.playState === 'running')) return false;   // its pop-in scales it
        const sel = getSelection(), rr = sel.getRangeAt(0).cloneRange(); rr.collapse(true); const c = rr.getClientRects()[0];
        const mr = m.getBoundingClientRect(), h = document.querySelector('.dk-sheet').getBoundingClientRect();
        return { caret: { l: c.left, t: c.top, b: c.bottom }, menu: { l: mr.left, t: mr.top, b: mr.bottom, r: mr.right }, host: { l: h.left, t: h.top, r: h.right, b: h.bottom }, parent: m.parentElement.className };
      }, null, where + ': "/" to open the slash menu');
      const below = Math.abs(g.menu.t - (g.caret.b + 6)) <= 1, above = Math.abs(g.menu.b - (g.caret.t - 6)) <= 1;
      results.push({ where, top, para: target.i, caret: g.caret, menu: g.menu });
      t.expect(/\bdk-sheet\b/.test(g.parent), where + ': the slash menu is a child of the sheet (the overlay host)');
      t.expect(Math.abs(g.menu.l - g.caret.l) <= 1, where + ' (scrollTop ' + top + ', paragraph ' + target.i + '): the menu\'s left edge is at the caret (menu ' + g.menu.l.toFixed(1) + ', caret ' + g.caret.l.toFixed(1) + ')');
      t.expect(below || above, where + ': the menu opens 6px under the caret, or 6px above it (caret ' + JSON.stringify(g.caret) + ', menu ' + JSON.stringify(g.menu) + ')');
      if (where === 'bottom') t.expect(above, 'bottom: near the foot of the sheet the menu flips above the caret');
      else t.expect(below, where + ': with room below, the menu opens under the caret');
      t.expect(g.menu.t >= g.host.t && g.menu.b <= g.host.b && g.menu.r <= g.host.r, where + ': the menu stays inside the sheet');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Backspace');
      await t.waitFor(page, () => !window.__noetApp.state.slash && !document.querySelector('.dk-slash'), null, where + ': Escape to close the slash menu');
    }
    t.expect(results[0].top < 10 && results[1].top > 400 && results[2].top > results[1].top + 400, 'three different scroll positions were tested (' + results.map((r) => r.top).join(', ') + ')');
  } },

  { name: 'sheet: colour popover opens in the sheet', run: async (t) => {
    /* the colour & highlight popover is a child of the sheet (the overlay host, plan §4.5) and
       takes its place from what opened it: 8px above the docked bar's A button, or at the caret
       for /colors (under it, or above it near the sheet's foot). It used to sit at a fixed
       top:86px. Its swatches still colour the selection. At 1000px the bar is DOCKED (phase 4:
       the bubble floats only above 1000px); the bubble's own anchoring is "bubble: colour
       popover anchors to the bubble". */
    const seed = seedState();
    seed.notes[0].html = Array.from({ length: 60 }, (_, i) => '<p>Paragraph ' + i + ' of a long note.</p>').join('');
    const page = await t.open({ width: 1000, height: 900, seed });
    t.expect((await page.getAttribute('.tk-toolbar', 'data-mode')) === 'dock', 'at 1000px the formatting bar is docked');
    const dockUp = (what) => t.waitFor(page, () => { const b = document.querySelector('.tk-toolbar'); return b.getAttribute('data-open') === '1' && getComputedStyle(b).display !== 'none'; }, null, what);
    const pop = () => {   // runs in the page (t.waitFor)
      const m = document.querySelector('[data-pop="colors"]'); if (!m) return false;
      if (m.getAnimations && m.getAnimations().some((an) => an.playState === 'running')) return false;   // its pop-in scales it
      const r = m.getBoundingClientRect(), h = document.querySelector('.dk-sheet').getBoundingClientRect();
      return { parent: m.parentElement.className, l: r.left, r: r.right, t: r.top, b: r.bottom, host: { l: h.left, r: h.right, t: h.top, b: h.bottom } };
    };
    const closed = (what) => t.waitFor(page, () => !document.querySelector('[data-pop="colors"]') && !window.__noetApp.state.colorsOpen, null, what);
    const inside = (p) => p.l >= p.host.l && p.r <= p.host.r && p.t >= p.host.t && p.b <= p.host.b;
    /* 1. the docked bar's A: above the button, centred on it */
    await t.click(page, '#ed p', 'the note\'s first paragraph');   // (#ed's own centre is off screen: the note is 60 paragraphs long)
    await dockUp('the dock to show once the note has the focus');
    const a = await t.box(page, '.dk-bar .dk-tbcolor', 'the docked bar\'s A button');
    await t.click(page, '.dk-bar .dk-tbcolor', 'the docked bar\'s A button');
    let p = await t.waitFor(page, pop, null, 'A to open the colour popover');
    t.expect(/\bdk-sheet\b/.test(p.parent) && inside(p), 'the popover is a child of the sheet and inside it (parent "' + p.parent + '", ' + JSON.stringify(p) + ')');
    t.expect(Math.abs(p.b - (a.y - 8)) <= 1 && Math.abs((p.l + p.r) / 2 - (a.x + a.width / 2)) <= 1, 'it sits 8px above the A button, centred on it (popover ' + [p.l, p.b].map(Math.round) + ', button ' + [a.x + a.width / 2, a.y].map(Math.round) + ')');
    t.expect((await page.getAttribute('.dk-bar .dk-tbcolor', 'aria-expanded')) === 'true', 'the A button says it is expanded');
    await t.click(page, '.dk-bar .dk-tbcolor', 'the A button again');
    await closed('a second click on A to close it');
    await t.click(page, '.dk-bar .dk-tbcolor', 'the A button');
    await t.waitFor(page, pop, null, 'A to open it again');
    await t.click(page, '#title', 'the title (outside the popover)');
    await closed('a click outside to close it');
    /* 2. /colors at the top of the note (under the caret) and at the foot of the scrolled note (above it) */
    for (const where of ['top', 'bottom']) {
      if (where === 'bottom') {
        const sc = await t.box(page, '.dk-scroll');
        await page.mouse.move(sc.x + sc.width / 2, sc.y + sc.height / 2);
        for (let i = 0; i < 20 && (await page.evaluate(() => { const s = document.querySelector('.dk-scroll'); return s.scrollHeight - s.clientHeight - s.scrollTop; })) > 30; i++) { await page.mouse.wheel(0, 900); await sleep(60); }
      }
      const target = await page.evaluate((w) => {
        const s = document.querySelector('.dk-scroll').getBoundingClientRect(), y = s.top + s.height * (w === 'top' ? 0.15 : 0.9);
        const ps = Array.from(document.querySelectorAll('#ed p')), el = ps.find((e) => { const r = e.getBoundingClientRect(); return r.top <= y && r.bottom >= y; }) || ps[w === 'top' ? 0 : ps.length - 1];
        const rg = document.createRange(); rg.selectNodeContents(el); const rs = rg.getClientRects(), l = rs[rs.length - 1];
        return { x: l.right + 6, y: l.top + l.height / 2 };
      }, where);
      await page.mouse.click(target.x, target.y);   // the caret at the end of that line's text
      await page.keyboard.type('/picker');
      await t.waitFor(page, () => window.__noetApp.state.slash && document.querySelectorAll('.dk-slashitem').length === 1, null, where + ': "/picker" to leave one command');
      const caret = await page.evaluate(() => { const rr = getSelection().getRangeAt(0).cloneRange(); rr.collapse(true); const c = rr.getClientRects()[0] || rr.startContainer.parentElement.getBoundingClientRect(); return { t: c.top, b: c.bottom, l: c.left }; });
      await page.keyboard.press('Enter');
      p = await t.waitFor(page, pop, null, where + ': /picker to open the colour popover');
      const below = Math.abs(p.t - (caret.b + 6)) <= 1.5, above = Math.abs(p.b - (caret.t - 8)) <= 1.5;
      t.expect(/\bdk-sheet\b/.test(p.parent) && inside(p), where + ': the popover opens inside the sheet (' + JSON.stringify(p) + ')');
      t.expect(where === 'top' ? below : above, where + ': it opens ' + (where === 'top' ? 'under' : 'above') + ' the caret (caret ' + JSON.stringify(caret) + ', popover ' + [p.t, p.b].map(Math.round) + ')');
      await page.keyboard.press('Escape');
      await closed(where + ': Esc to close it');
    }
    /* 3. a swatch still colours the selected word (Mocha red #f38ba8), and the note saves it */
    await page.evaluate(() => document.querySelector('.dk-scroll').scrollTop = 0);
    const word = await page.evaluate(() => { const p0 = document.querySelector('#ed p'); const rg = document.createRange(); rg.setStart(p0.firstChild, 0); rg.setEnd(p0.firstChild, 9); const r = rg.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.dblclick(word.x, word.y);
    t.expect((await page.evaluate(() => getSelection().toString().trim())) === 'Paragraph', 'a double click selects the word "Paragraph"');
    await dockUp('the dock to show again');
    await t.click(page, '.dk-bar .dk-tbcolor', 'the A button');
    await t.waitFor(page, pop, null, 'the popover to open over the selection');
    await t.click(page, page.locator('[data-pop="colors"] .dk-swatches').first().locator('button[title="red"]'), 'the red ink swatch');
    await t.waitFor(page, () => /f38ba8|243,\s*139,\s*168/i.test((window.__noetApp.state.notes.find((n) => n.id === 'd1') || {}).html || ''), null, 'the red ink to reach the saved note');
  } },

  { name: 'sheet: word count counts across blocks', run: async (t) => {
    const seed = seedState();
    // the app's own seed note, verbatim (Notes.dc.html SEED): 24 words; the old count glued blocks and said 20
    seed.notes[0].html = "<h2>Before shipping</h2><ol><li>Offline cache warm on first load</li><li>Import round-trips a full zip export</li><li>Theme choice survives a reload</li></ol><div><br></div><blockquote>Ship the boring version first.</blockquote>";
    seed.notes[1].html = '';
    seed.notes[2].html = '<p>one <b>two</b><br>three</p><ul><li>four</li><li>five</li></ul>';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const words = () => page.evaluate(() => ({ gutter: (document.querySelector('.dk-gwords') || {}).textContent || '', meta: (document.querySelector('.dk-metawords') || { textContent: '(none)' }).textContent, note: window.__noetApp.state.activeId }));
    let w = await words();
    t.expect(w.gutter === '24 words' && w.meta === '24 words', 'Release checklist has 24 words in the gutter and the meta line (gutter "' + w.gutter + '", meta "' + w.meta + '")');
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2', null, 'the empty note to open');
    w = await words();
    t.expect(w.gutter === '0 words' && w.meta === '(none)', 'an empty note counts 0 words and the meta line leaves the count out (gutter "' + w.gutter + '", meta "' + w.meta + '")');
    await t.click(page, '.tk-listitem[data-tk-id="d3"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd3', null, 'd3 to open');
    w = await words();
    t.expect(w.gutter === '5 words' && w.meta === '5 words', 'a line break and list items separate words; inline bold does not split one (' + JSON.stringify(w) + ')');
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2', null, 'the empty note to open again');
    await t.click(page, '#ed');
    await page.keyboard.type('hello there');
    await page.keyboard.press('Enter');
    await page.keyboard.type('world');
    await t.waitFor(page, () => (document.querySelector('.dk-gwords') || {}).textContent === '3 words' && (document.querySelector('.dk-metawords') || {}).textContent === '3 words', null, 'typing two lines to count 3 words once the note is saved');
  } },

  { name: 'sheet: per-note zoom persists', run: async (t) => {
    const page = await t.open(DESK);
    const z = () => page.evaluate(() => ({ label: document.querySelector('.dk-zval').textContent, ed: getComputedStyle(document.getElementById('ed')).fontSize, title: getComputedStyle(document.getElementById('title')).fontSize,
      fs: (window.__noetApp.state.notes.find((n) => n.id === window.__noetApp.state.activeId) || {}).fontSize || null, active: document.activeElement && document.activeElement.id }));
    let s = await z();
    const pxIs = (v, want) => Math.abs(parseFloat(v) - want) < 0.01;   // WebKit reports 18.7 as "18.700001px"
    t.expect(s.label === '100%' && pxIs(s.ed, 17) && s.fs === null, 'starts at 100% (17px) with no per-note size (' + JSON.stringify(s) + ')');
    await t.click(page, '#ed');
    await t.click(page, '.dk-gutter .dk-zup', 'the gutter\'s +');
    await t.click(page, '.dk-gutter .dk-zup', 'the gutter\'s + again');
    await t.waitFor(page, () => document.querySelector('.dk-zval').textContent === '120%', null, 'two clicks on + to read 120%');
    s = await z();
    t.expect(pxIs(s.ed, 20.4) && Math.abs(parseFloat(s.title) - 20.4 * 2.35) < 0.1 && s.fs === 1.2, '120% scales this note\'s body and title (body ' + s.ed + ', title ' + s.title + ', fontSize ' + s.fs + ')');
    t.expect(s.active === 'ed', 'the zoom buttons leave the caret in the note (focus: ' + s.active + ')');
    /* saved by the zoom itself: reload straight away (opening another note would persist
       everything and hide a zoom that was never written) */
    await t.reload(page);
    s = await z();
    t.expect(s.label === '120%' && pxIs(s.ed, 20.4) && s.fs === 1.2, 'the zoom is saved the moment it is set: 120% after an immediate reload (' + JSON.stringify(s) + ')');
    await t.click(page, '.dk-gutter .dk-zdown', 'the gutter\'s −');
    await t.waitFor(page, () => document.querySelector('.dk-zval').textContent === '110%' && Math.abs(parseFloat(getComputedStyle(document.getElementById('ed')).fontSize) - 18.7) < 0.01, null, '− to step back to 110% (18.7px)');
    /* it is this note's size, not the app's */
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2' && document.querySelector('.dk-zval').textContent === '100%' && parseFloat(getComputedStyle(document.getElementById('ed')).fontSize) === 17, null, 'another note to show at 100%');
    await t.reload(page);
    await t.click(page, '.tk-listitem[data-tk-id="d1"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1', null, 'd1 to open after the reload');
    s = await z();
    t.expect(s.label === '110%' && pxIs(s.ed, 18.7) && s.fs === 1.1, 'the note\'s size survives a reload (' + JSON.stringify(s) + ')');
    await t.click(page, '.dk-gutter .dk-zval', 'the percentage (reset)');
    await t.waitFor(page, () => document.querySelector('.dk-zval').textContent === '100%' && parseFloat(getComputedStyle(document.getElementById('ed')).fontSize) === 17, null, 'a click on the percentage to reset the note to 100%');
    await t.reload(page);
    await t.click(page, '.tk-listitem[data-tk-id="d1"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1', null, 'd1 to open after a second reload');
    s = await z();
    t.expect(s.label === '100%' && s.fs === null, 'the reset survives a reload (' + JSON.stringify(s) + ')');
  } },

  { name: 'sheet: editor is never remounted by UI state', run: async (t) => {
    const page = await t.open(DESK);
    /* put the caret at a known place: in the body text, 5 characters from its end (a click just
       past the text's end, then ←: no End key, which scrolls on macOS WebKit) */
    const end = await page.evaluate(() => { const rg = document.createRange(); rg.selectNodeContents(document.querySelector('#ed p')); const r = rg.getClientRects(), l = r[r.length - 1]; return { x: l.right + 6, y: l.top + l.height / 2 }; });
    await page.mouse.click(end.x, end.y);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
    const mark = await page.evaluate(() => {
      const ed = document.getElementById('ed'), s = getSelection();
      window.__probe = { ed, title: document.getElementById('title'), node: s.anchorNode, off: s.anchorOffset, html: ed.innerHTML };
      return { off: s.anchorOffset, inEd: ed.contains(s.anchorNode), text: s.anchorNode.textContent.length };
    });
    t.expect(mark.inEd && mark.off === mark.text - 5, 'the caret is in #ed, 5 characters from the end (' + JSON.stringify(mark) + ')');
    const same = (what) => page.evaluate(() => {
      const P = window.__probe, ed = document.getElementById('ed'), s = getSelection();
      return { ed: ed === P.ed && P.ed.isConnected, title: document.getElementById('title') === P.title && P.title.isConnected, tag: ed.dataset.tkNote, html: ed.innerHTML === P.html,
        caret: s.rangeCount > 0 && s.anchorNode === P.node && s.anchorOffset === P.off, app: window.__noetApp.ed === P.ed };
    }).then((r) => { t.expect(r.ed && r.title && r.app && r.tag === 'd1' && r.html, what + ': #ed and #title are the same elements, still tagged d1, content untouched (' + JSON.stringify(r) + ')'); t.expect(r.caret, what + ': the caret is where it was'); });
    /* the More menu (it takes the focus; Esc gives it back to ⋯) */
    await t.click(page, '.dk-morebtn');
    await t.waitFor(page, () => !!document.querySelector('.dk-menu'), null, 'the More menu to open');
    await same('More menu open');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.querySelector('.dk-menu'), null, 'Esc to close it');
    await same('More menu closed');
    /* focus mode on (the gutter button) and off (Esc): rail and index unmount, the sheet stays */
    await t.click(page, '.dk-gutter .dk-gfocus', 'the gutter\'s focus button');
    await t.waitFor(page, () => window.__noetApp.state.focusMode === true && !document.querySelector('.tk-rail') && !document.querySelector('.tk-list'), null, 'focus mode to hide the rail and the index');
    const f = await page.evaluate(() => { const s = document.querySelector('.dk-sheet').getBoundingClientRect(), st = document.querySelector('.dk-stage').getBoundingClientRect(); return { l: s.left - st.left, r: st.right - s.right, pressed: document.querySelector('.dk-gfocus').getAttribute('aria-pressed') }; });
    t.expect(Math.abs(f.l - f.r) <= 1 && f.pressed === 'true', 'focus mode centres the sheet on the desk (left ' + f.l + ', right ' + f.r + ')');
    await same('focus mode on');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => window.__noetApp.state.focusMode === false && !!document.querySelector('.tk-rail') && !!document.querySelector('.tk-list'), null, 'Esc to leave focus mode');
    await same('focus mode off (Esc)');
    /* the rail folded and unfolded */
    await t.click(page, '.tk-railcollapse');
    await t.waitRail(page, 'icons', 'the rail to fold');
    await same('rail folded');
    await t.click(page, '.tk-sidebaropen');
    await t.waitRail(page, 'full', 'the rail to unfold');
    await same('rail unfolded');
    /* and the caret still types where it was */
    await page.evaluate(() => document.getElementById('ed').focus());
    await page.keyboard.type('Z');
    const typed = await page.evaluate(() => { const P = window.__probe; return { at: P.node.textContent.indexOf('Z'), off: P.off }; });
    t.expect(typed.at === typed.off, 'a keystroke lands at the remembered caret (Z at ' + typed.at + ', caret was ' + typed.off + ')');
  } },

  { name: 'gutter: status follows the copy', run: async (t, run) => {
    const gut = (page) => page.evaluate(() => { const g = document.querySelector('.dk-gstate'); return { word: g.querySelector('.dk-gword').textContent, tone: g.getAttribute('data-tone'), line: window.__noetExtras.status().cloud.line, copy: window.__noetExtras.status().copy }; });
    /* ---- local copy (cloud off): the app's own save state ---- */
    const local = await t.open(DESK);
    await t.waitFor(local, () => window.__noetExtras.status().store.mode === 'idb' && document.querySelector('.dk-gword').textContent === 'Saved', null, 'the gutter to read "Saved" once the store is open');
    const a = await gut(local);
    t.expect(a.copy === 'local' && a.word === 'Saved' && a.tone === 'ok', 'local copy: "Saved", ok (' + JSON.stringify(a) + ')');
    await t.click(local, '#ed'); await local.keyboard.type('z');
    await t.waitFor(local, () => document.querySelector('.dk-gword').textContent === 'Saving…' && document.querySelector('.dk-gstate').getAttribute('data-tone') === 'busy', null, 'a keystroke to turn the gutter to "Saving…"', 3000);
    await t.waitFor(local, () => document.querySelector('.dk-gword').textContent === 'Saved' && document.querySelector('.dk-gstate').getAttribute('data-tone') === 'ok', null, 'the gutter to return to "Saved"');
    await local.close();
    /* ---- a synced copy: a throwaway local service (never server), switched on through the real toggle ---- */
    let svc;
    try { svc = await startService({ env: { ALLOWED_ORIGINS: origin } }); }
    catch (e) { web.close(); die('the local test service could not start (' + String(e.message).split('\n')[0] + ')'); }
    cloudSvc = { url: svc.url, token: TOK_A };
    let stopped = false;
    try {
      const page = await t.open(DESK);
      await t.waitFor(page, () => window.__noetExtras.status().store.mode === 'idb', null, 'the store to open');
      /* signed in (the test token) with sync still off: a local copy, so the app's own word */
      const b = await t.waitFor(page, () => { const S = window.__noetExtras.status(), w = document.querySelector('.dk-gword').textContent; return S.cloud.signedIn && w === 'Saved' ? { copy: S.copy, word: w } : false; }, null, 'the signed-in copy with sync off to read "Saved"');
      t.expect(b.copy === 'local', 'signed in, sync off: still the local copy\'s "Saved" (' + JSON.stringify(b) + ')');
      /* switched on and off the way the owner does it: Settings → "Clipboard & cloud sign-in…" → the
         panel's "Sync all notes" / "Pause cloud sync" button, then Esc */
      const toggleSync = async (label) => {
        await t.click(page, '.tk-rail .dk-settings', 'the sidebar\'s Settings row');
        await t.waitFor(page, () => window.__noetApp.state.settingsOpen === true, null, 'Settings to open');
        await t.click(page, page.locator('button').filter({ hasText: 'Clipboard & cloud sign-in' }), 'the "Clipboard & cloud sign-in…" button');
        await t.waitFor(page, (l) => { const b2 = document.getElementById('__x-ctoggle'); return !!b2 && b2.offsetParent !== null && b2.textContent === l; }, label, 'the sync panel\'s "' + label + '" button');
        await t.click(page, '#__x-ctoggle', 'the "' + label + '" button');
        await t.waitFor(page, (l) => { const b2 = document.getElementById('__x-ctoggle'); return !!b2 && b2.textContent !== l; }, label, 'the panel to flip its button after "' + label + '"');
        /* Esc closes the top layer only (phase 6): the panel first, Settings stays under it; a
           second Esc closes Settings */
        await page.keyboard.press('Escape');
        await t.waitFor(page, () => !document.getElementById('__x-panel') && window.__noetApp.state.settingsOpen === true, null, 'Esc to close the panel and leave Settings open under it');
        await page.keyboard.press('Escape');
        await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'a second Esc to close Settings');
      };
      await toggleSync('Sync all notes');
      await t.waitFor(page, () => { const S = window.__noetExtras.status(); return S.copy === 'cloud' && S.cloud.line === 'up to date'; }, null, 'the engine to report "up to date"', 20000);
      const c = await t.waitFor(page, () => { const w = document.querySelector('.dk-gword').textContent, S = window.__noetExtras.status(); return w === S.cloud.line ? { word: w, line: S.cloud.line, tone: document.querySelector('.dk-gstate').getAttribute('data-tone') } : false; }, null, 'the gutter to show the engine\'s line');
      t.expect(c.word === 'up to date' && c.tone === 'ok', 'synced copy: the gutter is the engine\'s line verbatim, ok (' + JSON.stringify(c) + ')');
      t.expect(c.word !== 'Saved', 'synced copy: the local copy\'s "Saved" is not shown');
      /* an edit reads "Saving…" until it is stored, then the engine's line again */
      await t.click(page, '#ed'); await page.keyboard.type('y');
      await t.waitFor(page, () => document.querySelector('.dk-gword').textContent === 'Saving…', null, 'a keystroke to show "Saving…"', 3000);
      await t.waitFor(page, () => { const w = document.querySelector('.dk-gword').textContent; return w !== 'Saving…' && w === window.__noetExtras.status().cloud.line; }, null, 'the gutter to go back to the engine\'s line', 20000);
      /* the engine stops saying "up to date" once its service is gone: so does the gutter */
      const mark = run.sink.length;
      await svc.stop(); stopped = true;
      await t.click(page, '#ed'); await page.keyboard.type('q');
      await t.waitFor(page, () => window.__noetExtras.status().cloud.line !== 'up to date', null, 'the engine to stop reporting "up to date"', 20000);
      const e = await t.waitFor(page, () => { const w = document.querySelector('.dk-gword').textContent, l = window.__noetExtras.status().cloud.line; return (w === l && l !== 'up to date') ? { word: w, line: l, tone: document.querySelector('.dk-gstate').getAttribute('data-tone') } : false; }, null, 'the gutter to show the engine\'s new line', 8000);
      t.expect(e.word === e.line && e.word !== 'up to date' && e.tone !== 'ok', 'with the service gone the gutter shows the engine\'s line and is not green (' + JSON.stringify(e) + ')');
      /* paused through the same button: a local copy again, so the app's own word again */
      await toggleSync('Pause cloud sync');
      const f = await t.waitFor(page, () => { const S = window.__noetExtras.status(), g = document.querySelector('.dk-gstate'); return S.copy === 'local' && g.querySelector('.dk-gword').textContent === 'Saved' ? { word: 'Saved', tone: g.getAttribute('data-tone') } : false; }, null, 'sync paused: the gutter to read "Saved" again', 8000);
      t.expect(f.tone === 'ok', 'sync paused: "Saved", ok (' + JSON.stringify(f) + ')');
      await page.close();
      const net = /Failed to load resource|net::ERR_|Could not connect|Load failed|Fetch API cannot load|NetworkError|due to access control checks/i;
      const gone = (m) => (m.type === 'error' && net.test(m.text)) || (m.type === 'pageerror' && net.test(m.text) && m.text.indexOf(new URL(svc.url).host) >= 0);
      run.sink.splice(mark, run.sink.length - mark, ...run.sink.slice(mark).filter((m) => !gone(m)));
    } finally {
      cloudSvc = null;
      if (!stopped) await svc.stop().catch(() => {});
    }
  } },

  { name: 'paint: stage icons draw, desk and sheet take the tokens', run: async (t) => {
    /* the mockups' literal colours (OptionD-Library / OptionD-Light-Honey right column), typed
       out: the desk, the sheet's paper, the gutter's hairline, the favourite star's fill and the
       ok dot. Since the pane went flat (2026-11-15) the only desk left is the tab bar above the
       sheet: it is sampled at the strip's right end, above the tabs. Honey's bar is its stage
       (232,229,221); a dark theme's is its crust (Mocha 17,17,27), one step under the tabs. */
    const THEMES = [
      { flavor: 'mocha', accent: 'peach', desk: [17, 17, 27], sheet: [30, 30, 46], line: [42, 43, 60], star: [250, 179, 135], ok: [166, 227, 161], tab: [30, 30, 46], primary: [250, 179, 135], attachW: '400' },
      { flavor: 'honey', accent: 'yellow', desk: [232, 229, 221], sheet: [253, 252, 249], line: [230, 226, 216], star: [235, 162, 26], ok: [46, 154, 104], tab: [253, 252, 249], primary: [27, 26, 22], attachW: '600' }
    ];
    const near = (a, b, d = 1) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= d;
    for (const th of THEMES) {
      const seed = seedState(); seed.flavor = th.flavor; seed.accent = th.accent; seed.tabs = ['d1', 'd2']; seed.activeId = 'd1';
      seed.notes[0].favorite = true;
      seed.notes[0].attachments = [{ id: 'att1', name: 'plan.pdf', type: 'application/pdf', size: 2048, local: true, added: 1 }, { id: 'att2', name: 'relay.bin', type: 'application/octet-stream', size: 10, local: false, added: 1 }];
      const page = await t.open(Object.assign({}, DESK, { seed }));
      await t.waitFor(page, () => document.querySelector('.dk-gstate').getAttribute('data-tone') === 'ok', null, th.flavor + ': the gutter to settle on "Saved"');
      /* the pointer rests on the OTHER tab: an inactive tab shows its × only on hover (UI clean-up
         2026-10-03), so the hovered × must paint too */
      { const ob = await t.box(page, '.tk-tabs .dk-tab:not([data-on="1"]) .dk-tablabel', 'the other tab'); await page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2); await sleep(150); }
      const g = await page.evaluate(() => {
        const ed = document.querySelector('.tk-editor'), b = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
        const shown = (e) => { const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return false; for (let n = e; n && n !== ed; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) return false; } return r.bottom <= innerHeight && r.right <= innerWidth; };
        const label = (e) => { const o = e.closest('[aria-label]') || e.closest('[title]') || e.parentElement; return (o.getAttribute('aria-label') || o.getAttribute('title') || '').slice(0, 28) + ' <' + String(e.getAttribute('class')).split(' ').pop() + '>'; };
        const icons = Array.from(ed.querySelectorAll('svg.dk-ic, .dk-gdot')).filter(shown).map((e) => Object.assign({ n: label(e) }, b(e)));
        const st = ed.getBoundingClientRect(), sh = document.querySelector('.dk-sheet').getBoundingClientRect(), gu = document.querySelector('.dk-gutter').getBoundingClientRect();
        const star = document.querySelector('.dk-sfav svg').getBoundingClientRect(), dot = document.querySelector('.dk-gdot').getBoundingClientRect();
        const tab = document.querySelector('.tk-tabs .dk-tab[data-on="1"]').getBoundingClientRect(), pri = document.querySelector('.tk-rail .dk-new').getBoundingClientRect();
        const fw = (sel) => getComputedStyle(document.querySelector(sel)).fontWeight;
        const strip = document.querySelector('.tk-tabs').getBoundingClientRect();
        return { vw: innerWidth, icons, desk: { x: strip.right - 4, y: strip.top + 6 }, sheet: { x: sh.right - 20, y: sh.top + 220 }, line: { x: gu.left + 60, y: gu.top + 0.5 },
          star: { x: star.left + star.width / 2, y: star.top + star.height / 2 }, ok: { x: dot.left + dot.width / 2, y: dot.top + dot.height / 2 },
          tab: { x: tab.left + 6, y: tab.top + tab.height / 2 }, primary: { x: pri.left + 4, y: pri.top + pri.height / 2 },
          weights: { attach: fw('.dk-eyebrow .dk-attach'), zdown: fw('.dk-zoom .dk-zdown'), zup: fw('.dk-zoom .dk-zup') } };
      });
      const png = readPng(await page.screenshot()), k = png.w / g.vw, px = (p) => png.at(Math.floor(p.x * k), Math.floor(p.y * k));
      const scan = g.icons.map((ic) => ({ n: ic.n, px: painted(png, ic, k) }));
      // tabs: 2 close buttons (the hovered tab's and the open one's) + the + · eyebrow: star, Insert image
      // (2026-11-05), Attach, Open in new window (2026-11-05), More ·
      // attachments: 2 · gutter: dot, focus. The
      // formatting bar's three are not on screen: at 1440 with a mouse it is the selection bubble, and
      // nothing is selected ("paint: the bubble draws and takes the bubble tokens" scans it)
      t.expect(scan.length === 12, th.flavor + ': the stage shows 12 icons (found ' + scan.length + ': ' + scan.map((s) => s.n).join(' | ') + ')');
      const blank = scan.filter((s) => s.px === 0);
      t.expect(blank.length === 0, th.flavor + ': every stage icon paints pixels — blank: ' + blank.map((s) => s.n).join(' | '));
      const got = {};
      for (const k2 of ['desk', 'sheet', 'line', 'star', 'ok', 'tab', 'primary']) got[k2] = px(g[k2]);
      console.log('  [' + t.engine + '] ' + th.flavor + ' stage sRGB: ' + Object.keys(got).map((k2) => k2 + ' ' + got[k2].join(',')).join(' · ') + ' · icons ' + scan.map((s) => s.px).join('/'));
      for (const k2 of ['desk', 'sheet', 'line', 'star', 'ok', 'tab', 'primary']) t.expect(near(got[k2], th[k2], k2 === 'star' || k2 === 'ok' ? 2 : 1), th.flavor + ': the ' + k2 + ' pixel is rgb(' + th[k2] + ') (painted rgb(' + got[k2] + '))');
      /* type the tokens set: the eyebrow's Attach is --chip-weight (the Honey mockups' 600), the
         zoom's − + are 500. A `.dk-eyebrow button {font: inherit}` reset at class specificity ate both */
      t.expect(g.weights.attach === th.attachW && g.weights.zdown === '500' && g.weights.zup === '500', th.flavor + ': Attach is weight ' + th.attachW + ', the zoom\'s − + are 500 (' + JSON.stringify(g.weights) + ')');
    }
  } },

  /* ---------------- Option D phase 4: the selection bubble (plan §4.4) ---------------- */
  { name: 'bubble: appears on mouse selection', run: async (t) => {
    /* a fine pointer at 1440: no bar while nothing is selected; a mouse selection in #ed brings
       the bubble above it (arrow at the words, inside the sheet); it FOLLOWS the selection as the
       keyboard changes it, and goes when the selection collapses. The gutter says so. */
    const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed() }));
    let g = await page.evaluate(bubbleGeo);
    t.expect(g.mode === 'float' && g.count === 1 && /\bdk-sheet\b/.test(g.parent), 'the bar is ONE .tk-toolbar, the float presentation, a child of the sheet (' + JSON.stringify({ mode: g.mode, count: g.count, parent: g.parent }) + ')');
    t.expect(g.hint === 'Select text to format · / for blocks', 'the gutter hint promises the bubble: "' + g.hint + '"');
    await t.click(page, '#ed h2');
    await sleep(150);
    g = await page.evaluate(bubbleGeo);
    t.expect(g.collapsed && !g.shown && g.open !== '1', 'a caret in the note shows no bar (there is no always-on bar on a fine-pointer desk): ' + JSON.stringify({ shown: g.shown, open: g.open }));
    await dragSelect(t, page, { sel: '#ed blockquote', find: 'boring version' });
    await t.waitFor(page, bubbleAt, null, 'a mouse selection to open the bubble');
    g = await page.evaluate(bubbleGeo);
    expectAbove(t, g, '"boring version"');
    const quote = await page.evaluate(() => { const b = document.querySelector('.tk-toolbar [data-cmd="quote"]'); return [b.getAttribute('data-on'), b.getAttribute('aria-pressed')]; });
    t.expect(quote[0] === '1' && quote[1] === 'true', 'the quote button is on inside the quote (data-on, aria-pressed: ' + quote + ')');
    /* the keyboard extends it: the bubble follows, with no mouse involved */
    const x0 = g.arrowX, at0 = g.transform + ' ' + g.arrowX;
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
    await t.waitFor(page, (at) => { const b = document.querySelector('.tk-toolbar'), r = b.getBoundingClientRect(); return getSelection().toString() === 'boring version fir' && b.style.transform + ' ' + (r.left + parseFloat(b.style.getPropertyValue('--ax'))) !== at; }, at0, 'Shift+→ ×4 to extend the selection and move the bubble (or its arrow)');
    await t.waitFor(page, bubbleAt, null, 'the bubble to settle on "boring version fir"');
    g = await page.evaluate(bubbleGeo);
    expectAbove(t, g, '"boring version fir"');
    t.expect(g.arrowX > x0 + 5, 'the arrow moved right with the selection (' + x0.toFixed(1) + ' → ' + g.arrowX.toFixed(1) + ')');
    /* a collapse hides it */
    await page.keyboard.press('ArrowRight');
    await t.waitFor(page, bubbleClosed, null, '→ (the selection collapses) to hide the bubble');
  } },

  { name: 'bubble: editor DOM untouched', run: async (t) => {
    /* nothing is ever put into #ed to show, place or measure the bubble (AGENTS.md: WebKit turns
       injected markers into real content): #ed's html is the same string before a selection,
       with the bubble open, after it moved (keys, scroll) and after it was dismissed; the
       bubble is not inside #ed; the note is not edited (no save is queued) */
    const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed() }));
    await t.click(page, '#ed h2');
    const before = await page.evaluate(() => ({ html: document.getElementById('ed').innerHTML, kids: document.getElementById('ed').childNodes.length, saved: window.__noetApp.state.notes.find((n) => n.id === 'd1').html }));
    const same = async (what) => {
      const now = await page.evaluate(() => ({ html: document.getElementById('ed').innerHTML, kids: document.getElementById('ed').childNodes.length, inEd: !!document.querySelector('#ed .tk-toolbar, #ed .tk-pill, #ed [data-cmd]'),
        bars: document.querySelectorAll('.tk-toolbar').length, saving: window.__noetApp.state.saveState, saved: window.__noetApp.state.notes.find((n) => n.id === 'd1').html }));
      t.expect(!now.inEd && now.bars === 1, what + ': no bubble node inside #ed, one .tk-toolbar in the page (' + JSON.stringify({ inEd: now.inEd, bars: now.bars }) + ')');
      t.expect(now.html === before.html && now.kids === before.kids, what + ': #ed.innerHTML is unchanged (' + before.html.length + ' → ' + now.html.length + ' chars, ' + before.kids + ' → ' + now.kids + ' nodes)');
      t.expect(now.saving !== 'saving' && now.saved === before.saved, what + ': the note is not edited (save state "' + now.saving + '")');
    };
    await dragSelect(t, page, { sel: '#ed p', nth: 4, find: 'of a long note' });
    await t.waitFor(page, bubbleAt, null, 'the bubble to open');
    await same('bubble open');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
    await sleep(120);
    await same('selection extended');
    const sc = await t.box(page, '.dk-scroll');
    await page.mouse.move(sc.x + sc.width / 2, sc.y + sc.height / 2);
    await page.mouse.wheel(0, 120); await sleep(200);
    await same('sheet scrolled under the bubble');
    await page.keyboard.press('Escape');
    await t.waitFor(page, bubbleClosed, null, 'Esc to hide the bubble');
    await same('bubble dismissed');
  } },

  { name: 'bubble: bold changes saved html', run: async (t) => {
    /* the bubble's buttons act on mousedown and keep the selection: B bolds the selected word,
       the bubble stays on it with B on, and the note saves through commit() (it survives a
       reload); I, H2 (a second press turns the line back into body text) and the quote the same */
    const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed() }));
    const press = async (cmd) => { await t.click(page, '.tk-toolbar [data-cmd="' + cmd + '"]', 'the bubble\'s ' + cmd + ' button'); };
    await dragSelect(t, page, { sel: '#ed p', nth: 3, find: 'Paragraph' });
    await t.waitFor(page, bubbleAt, null, 'the bubble to open over "Paragraph"');
    await press('bold');
    await t.waitFor(page, () => { const b = document.querySelector('.tk-toolbar [data-cmd="bold"]'); return getSelection().toString() === 'Paragraph' && b.getAttribute('data-on') === '1' && b.getAttribute('aria-pressed') === 'true'; }, null, 'B to leave "Paragraph" selected with B on');
    t.expect(await page.evaluate(bubbleOpen), 'the bubble is still open on the selection after B');
    await t.waitFor(page, () => /<(b|strong)>Paragraph<\/(b|strong)> 2 of a long note/.test(window.__noetApp.state.notes.find((n) => n.id === 'd1').html) && window.__noetApp.state.saveState === 'saved', null, 'the bold word to reach the saved note (commit)', 5000);
    await press('italic');
    await t.waitFor(page, () => /<(i|em)>/.test(document.querySelector('#ed').innerHTML) && document.querySelector('.tk-toolbar [data-cmd="italic"]').getAttribute('data-on') === '1', null, 'I to italicise it');
    await dragSelect(t, page, { sel: '#ed p', nth: 5, find: 'of a long note' });
    await t.waitFor(page, bubbleAt, null, 'the bubble to open over paragraph 4');
    await press('h2');
    await t.waitFor(page, () => { const s = getSelection(), n = s.anchorNode; const h = n && (n.nodeType === 3 ? n.parentElement : n).closest('h2'); return !!h && /Paragraph 4 of a long note/.test(h.textContent) && s.toString() === 'of a long note' && document.querySelector('.tk-toolbar [data-cmd="h2"]').getAttribute('data-on') === '1'; }, null, 'H2 to make the line a heading, the words still selected, H2 on');
    await t.waitFor(page, bubbleAt, null, 'the bubble to stay open after H2');
    await press('h2');
    await t.waitFor(page, () => { const n = getSelection().anchorNode; return !(n.nodeType === 3 ? n.parentElement : n).closest('h2') && document.querySelector('.tk-toolbar [data-cmd="h2"]').getAttribute('data-on') === '0'; }, null, 'a second H2 to turn it back into body text');
    await press('quote');
    await t.waitFor(page, () => { const n = getSelection().anchorNode; return !!(n.nodeType === 3 ? n.parentElement : n).closest('#ed blockquote') && /Paragraph 4/.test((n.nodeType === 3 ? n.parentElement : n).closest('blockquote').textContent); }, null, 'the quote button to make the line a quote');
    await t.waitFor(page, () => { const h = window.__noetApp.state.notes.find((n) => n.id === 'd1').html; return /<blockquote>Paragraph 4 of a long note/.test(h) && window.__noetApp.state.saveState === 'saved'; }, null, 'the quote to reach the saved note', 5000);
    await t.reload(page);
    const after = await page.evaluate(() => {
      const ed = document.getElementById('ed'), w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); let word = null;
      for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue === 'Paragraph' && /^ 2 of a long note/.test((n.parentElement.closest('p,div,blockquote') || {}).textContent.slice(9))) word = n.parentElement;
      return { bold: !!(word && word.closest('b,strong')), italic: !!(word && word.closest('i,em')), quote: !!Array.from(ed.querySelectorAll('blockquote')).find((q) => /^Paragraph 4 of a long note/.test(q.textContent)) };
    });
    t.expect(after.bold && after.italic && after.quote, 'after a reload the note keeps the bold italic word and the quote (' + JSON.stringify(after) + ')');
  } },

  { name: 'bubble: no render on selection move', run: async (t) => {
    /* the bubble is placed, and the bar's marks are lit, by writing to the elements, not through
       state: moving the caret out of a bold run (B goes off), extending a selection with
       Shift+→ (the bubble appears and follows) and scrolling the sheet under it render NOTHING
       (every render re-renders ~1,570 index rows in the owner's library) */
    const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed() }));
    const bOn = () => document.querySelector('.tk-toolbar [data-cmd="bold"]').getAttribute('data-on');
    const w = await page.evaluate(textAt, { sel: '#ed p', nth: 0, find: 'bold' });
    await page.mouse.click(w.x0 + 6, w.y0);
    await t.waitFor(page, (f) => getSelection().isCollapsed && new Function('return (' + f + ')()')() === '1', bOn.toString(), 'a caret in the bold run to light B');
    await sleep(250);
    await countRenders(page);
    for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowRight');
    await t.waitFor(page, (f) => new Function('return (' + f + ')()')() === '0', bOn.toString(), '→ ×16 (the caret leaves the bold run) to turn B off');
    for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowRight');
    await t.waitFor(page, () => getSelection().toString().length === 20 && document.querySelector('.tk-toolbar').getAttribute('data-open') === '1', null, 'Shift+→ ×20 to select and open the bubble');
    await t.waitFor(page, bubbleAt, null, 'the bubble to settle on the 20 characters');
    const g1 = await page.evaluate(bubbleGeo);
    expectAbove(t, g1, 'after Shift+→ ×20');
    for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+ArrowRight');
    await t.waitFor(page, (tf) => getSelection().toString().length === 32 && document.querySelector('.tk-toolbar').style.transform !== tf, g1.transform, 'Shift+→ ×12 more to move the bubble');
    await t.waitFor(page, bubbleAt, null, 'the bubble to settle on the 32 characters');
    const g2 = await page.evaluate(bubbleGeo);
    expectAbove(t, g2, 'after Shift+→ ×32');
    const sc = await t.box(page, '.dk-scroll');
    /* wheel low in the sheet, clear of the bubble: the bubble sits in the sheet, not in its
       scroller, and in the full-height sheet it floats right over the middle of the view */
    await page.mouse.move(sc.x + sc.width / 2, sc.y + sc.height * 0.85);
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 60); await sleep(90); }
    await sleep(200);
    const g3 = await page.evaluate(bubbleGeo);
    t.expect(g3.transform !== g2.transform, 'scrolling moved the bubble with the words (' + g2.transform + ' → ' + g3.transform + ')');
    if (g3.shown && g3.side === 'above') expectAbove(t, g3, 'after the scroll');
    const n = await page.evaluate(() => window.__renders);
    t.expect(n === 0, 'no render while the caret and the selection moved and the sheet scrolled (renders: ' + n + ')');
  } },

  { name: 'bubble: flips below near the top and stays in the sheet', run: async (t) => {
    const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed() }));
    /* 1. a line 16px under the top of the view has no room above it: the bubble goes BELOW its
          last line, arrow on top, and does not cover the words */
    await wheelTo(t, page, { sel: '#ed p', nth: 13 }, 16);
    await dragSelect(t, page, { sel: '#ed p', nth: 13, find: 'Paragraph 12' });
    await t.waitFor(page, bubbleAt, null, 'the bubble to open near the top');
    let g = await page.evaluate(bubbleGeo);
    t.expect(g.side === 'below' && Math.abs(g.bar.t - (g.last.b + 10)) <= 1 && g.bar.t > g.first.b, 'no room above: the bubble is 10px under the line (side ' + g.side + ', bubble top ' + g.bar.t.toFixed(1) + ', line bottom ' + g.last.b.toFixed(1) + ')');
    t.expect(g.arrowShown && g.arrowTop === '-6px' && g.arrowX >= g.last.l - 1 && g.arrowX <= g.last.r + 1, 'its arrow is on its top edge, pointing up into the words (' + JSON.stringify({ top: g.arrowTop, x: g.arrowX, words: [g.last.l, g.last.r] }) + ')');
    t.expect(g.bar.t >= g.host.t && g.bar.b <= g.view.b && g.bar.l >= g.host.l + 7 && g.bar.r <= g.host.r - 7, 'it is inside the sheet: ' + JSON.stringify({ bar: g.bar, host: g.host }));
    /* 2. the last word of a line that runs to the sheet's right edge: clamped 8px inside the
          sheet, the arrow still at the word */
    await wheelTo(t, page, { sel: '#ed p', nth: 20 }, 200);
    const edge = await page.evaluate(() => {
      const p = document.querySelectorAll('#ed p')[20], tn = p.firstChild, r = document.createRange(); let end = 0;
      for (let i = 1; i <= tn.length; i++) { r.setStart(tn, 0); r.setEnd(tn, i); if (r.getClientRects().length > 1) break; end = i; }
      const line = tn.nodeValue.slice(0, end).trimEnd(), from = line.lastIndexOf(' ') + 1;
      return { from, to: line.length };
    });
    await dragSelect(t, page, { sel: '#ed p', nth: 20, from: edge.from, to: edge.to });
    await t.waitFor(page, bubbleAt, null, 'the bubble to open over the line\'s last word');
    g = await page.evaluate(bubbleGeo);
    t.expect((g.first.l + g.first.r) / 2 + g.bar.w / 2 > g.host.r - 8, 'the case is real: centred on the word the bubble would cross the sheet\'s right edge (word centre ' + ((g.first.l + g.first.r) / 2).toFixed(1) + ', half width ' + (g.bar.w / 2).toFixed(1) + ', sheet right ' + g.host.r.toFixed(1) + ')');
    t.expect(Math.abs(g.bar.r - (g.host.r - 8)) <= 1, 'it is clamped 8px inside the sheet\'s right edge (bubble right ' + g.bar.r.toFixed(1) + ', sheet right ' + g.host.r.toFixed(1) + ')');
    expectAbove(t, g, 'the last word of a full line');
    /* 3. the first word of a paragraph, at the sheet's left: clamped on the left */
    await dragSelect(t, page, { sel: '#ed p', nth: 21, find: 'Paragraph' });
    await t.waitFor(page, bubbleAt, null, 'the bubble over the first word');
    g = await page.evaluate(bubbleGeo);
    t.expect((g.first.l + g.first.r) / 2 - g.bar.w / 2 < g.host.l + 8 && Math.abs(g.bar.l - (g.host.l + 8)) <= 1, 'the first word: clamped 8px inside the left edge (bubble left ' + g.bar.l.toFixed(1) + ', sheet left ' + g.host.l.toFixed(1) + ')');
    expectAbove(t, g, 'the first word of a line');
    /* 4. scrolled out of the view it goes; scrolled back it returns, above the words */
    const sc = await t.box(page, '.dk-scroll');
    await page.mouse.move(sc.x + sc.width / 2, sc.y + sc.height / 2);
    await page.mouse.wheel(0, sc.height); await sleep(250);
    await t.waitFor(page, bubbleClosed, null, 'the bubble to hide once its words scrolled out of the view');
    await page.mouse.wheel(0, -sc.height); await sleep(250);
    await t.waitFor(page, bubbleAt, null, 'the bubble to come back when they scroll back');
    expectAbove(t, await page.evaluate(bubbleGeo), 'scrolled back');
  } },

  { name: 'bubble: hides while dragging, on Esc, on collapse', run: async (t) => {
    const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed() }));
    /* in focus mode, so Esc's other job (leaving focus mode) is on the line too */
    await t.click(page, '.dk-gutter .dk-gfocus', 'the gutter\'s focus button');
    await t.waitFor(page, () => window.__noetApp.state.focusMode === true, null, 'focus mode on');
    /* 1. hidden for as long as the mouse button is down, shown when it comes up */
    const w = await page.evaluate(textAt, { sel: '#ed p', nth: 3, find: 'Paragraph 2 of a long note' });
    await page.mouse.move(w.x0, w.y0); await page.mouse.down();
    await page.mouse.move(w.x1, w.y1, { steps: 10 });
    await sleep(150);
    const mid = await page.evaluate(bubbleGeo);
    t.expect(mid.sel === 'Paragraph 2 of a long note' && !mid.shown, 'during the drag the words are selected and the bubble is hidden (' + JSON.stringify({ sel: mid.sel, shown: mid.shown, open: mid.open }) + ')');
    await page.mouse.move(w.x1 - 2, w.y1, { steps: 2 }); await sleep(100);
    t.expect(!(await page.evaluate(bubbleGeo)).shown, 'still hidden while the button is held');
    await page.mouse.up();
    await t.waitFor(page, bubbleAt, null, 'the bubble to appear when the button comes up');
    /* 2. Esc hides it, keeps the selection, and is used up (focus mode stays on) */
    await page.keyboard.press('Escape');
    await t.waitFor(page, bubbleClosed, null, 'Esc to hide the bubble');
    let s = await page.evaluate(() => ({ sel: getSelection().toString(), focus: window.__noetApp.state.focusMode }));
    t.expect(s.sel === 'Paragraph 2 of a long note' && s.focus === true, 'Esc kept the selection and did not leave focus mode (' + JSON.stringify(s) + ')');
    await sleep(150);
    t.expect(!(await page.evaluate(bubbleGeo)).shown, 'the bubble stays away while the same words stay selected');
    /* 3. a new selection brings it back; a second Esc then does its usual job */
    await page.keyboard.press('Shift+ArrowRight');
    await t.waitFor(page, bubbleAt, null, 'Shift+→ (a new selection) to bring the bubble back');
    await page.keyboard.press('Escape');
    await t.waitFor(page, bubbleClosed, null, 'Esc to hide it again');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => window.__noetApp.state.focusMode === false, null, 'the next Esc to leave focus mode');
    /* 4. a click that collapses the selection hides it */
    await wheelTo(t, page, { sel: '#ed p', nth: 6 }, 200);
    await dragSelect(t, page, { sel: '#ed p', nth: 6, find: 'of a long note' });
    await t.waitFor(page, bubbleAt, null, 'the bubble over a new selection');
    const c = await page.evaluate(textAt, { sel: '#ed p', nth: 8, find: 'plenty' });
    await page.mouse.click(c.x0 + 4, c.y0);
    await t.waitFor(page, () => getSelection().isCollapsed, null, 'a click to collapse the selection');
    await t.waitFor(page, bubbleClosed, null, 'the collapsed selection to hide the bubble');
    /* 5. a selection that leaves #ed (the title) hides it */
    await dragSelect(t, page, { sel: '#ed p', nth: 6, find: 'of a long note' });
    await t.waitFor(page, bubbleAt, null, 'the bubble again');
    await t.click(page, '#title');
    await page.keyboard.press('Shift+ArrowLeft');
    await t.waitFor(page, bubbleClosed, null, 'a selection in the title to hide the bubble');
  } },

  { name: 'touch: dock, not float', run: async (t) => {
    /* 1. a coarse pointer at desk width (an iPad): the bar is the DOCK — no floating bubble,
          which would fight the system's own selection callout. Hidden until the note has the
          focus, then a band at the foot of the sheet right above the gutter; it stays there
          while words are selected */
    const pad = await t.open({ width: 1440, height: 900, touch: true, seed: bubbleSeed() });
    let g = await pad.evaluate(bubbleGeo);
    t.expect(g.mode === 'dock' && !g.shown, 'coarse pointer at 1440: the bar is the dock, hidden before the note has the focus (' + JSON.stringify({ mode: g.mode, shown: g.shown }) + ')');
    t.expect(g.hint === 'Type / for blocks', 'the dock\'s gutter hint does not promise a bubble: "' + g.hint + '"');
    const tp = await pad.evaluate(textAt, { sel: '#ed p', nth: 3, find: 'Paragraph' });
    await pad.touchscreen.tap(tp.x0 + 3, tp.y0);
    await t.waitFor(pad, () => { const b = document.querySelector('.tk-toolbar'); return document.activeElement.id === 'ed' && b.getAttribute('data-open') === '1' && getComputedStyle(b).display !== 'none'; }, null, 'a tap in the note to show the dock');
    const dockBox = async (what) => {
      const d = await pad.evaluate(() => { const b = document.querySelector('.tk-toolbar').getBoundingClientRect(), gu = document.querySelector('.dk-gutter').getBoundingClientRect(), bar = document.querySelector('.tk-toolbar');
        return { b: b.bottom, t: b.top, l: b.left, r: b.right, gt: gu.top, gl: gu.left, gr: gu.right, pos: getComputedStyle(bar).position, tf: bar.style.transform, side: bar.getAttribute('data-side'), mode: bar.getAttribute('data-mode') }; });
      t.expect(d.mode === 'dock' && d.pos !== 'absolute' && !d.tf && !d.side, what + ': the dock, not the float (' + JSON.stringify(d) + ')');
      t.expect(Math.abs(d.b - d.gt) <= 1 && Math.abs(d.l - d.gl) <= 1 && Math.abs(d.r - d.gr) <= 1, what + ': a band across the foot of the sheet right above the gutter (' + JSON.stringify(d) + ')');
      return d;
    };
    const d0 = await dockBox('focused');
    for (let i = 0; i < 9; i++) await pad.keyboard.press('Shift+ArrowRight');
    await t.waitFor(pad, () => getSelection().toString().length === 9, null, 'Shift+→ ×9 to select words');
    await sleep(150);
    const d1 = await dockBox('words selected');
    t.expect(d1.t === d0.t, 'the dock did not move to the selection (' + d0.t + ' → ' + d1.t + ')');
    await t.tap(pad, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(pad, () => document.querySelector('.tk-toolbar').getAttribute('data-open') === '0' && getComputedStyle(document.querySelector('.tk-toolbar')).display === 'none', null, 'the dock to go once the focus leaves the note');
    /* 2. a mouse at 1000px docks too (the bubble needs more than 1000px); widened to 1440 the
          same bar floats over the selection */
    const narrow = await t.open({ width: 1000, height: 900, seed: bubbleSeed() });
    await dragSelect(t, narrow, { sel: '#ed blockquote', find: 'boring version' });
    await sleep(150);
    g = await narrow.evaluate(bubbleGeo);
    t.expect(g.mode === 'dock' && g.shown && g.position !== 'absolute' && !g.side, 'a mouse at 1000px: the dock, shown, not floating (' + JSON.stringify({ mode: g.mode, shown: g.shown, position: g.position, side: g.side }) + ')');
    await narrow.setViewportSize({ width: 1440, height: 900 });
    await t.waitFor(narrow, bubbleAt, null, 'widening to 1440 to float the bar over the selection');
    expectAbove(t, await narrow.evaluate(bubbleGeo), 'widened to 1440');
  } },

  { name: 'bubble: every bar action is reachable without a selection', run: async (t) => {
    /* no bar is shown at a bare caret on a fine-pointer desk, so every formatting the bar offers
       must be a slash command (or a shortcut): each button's command is found by typing its name
       after "/", and a few are run at the caret to show they work there */
    const NAMES = { bold: ['bold', 'Bold'], italic: ['italic', 'Italic'], underline: ['underline', 'Underline'], strike: ['strike', 'Strikethrough'],
      colors: ['color', 'Color picker…'], h1: ['h1', 'Heading 1'], h2: ['h2', 'Heading 2'], h3: ['h3', 'Heading 3'], ul: ['bullet', 'Bullet list'],
      ol: ['numbered', 'Numbered list'], quote: ['quote', 'Quote block'], code: ['pre', 'Code block'], inlinecode: ['inline', 'Inline code'],
      hr: ['divider', 'Divider'], clear: ['clear', 'Clear formatting'] };   // (the slash query takes letters and digits only)
    const seed = bubbleSeed(); seed.notes[1].html = '';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const cmds = await page.evaluate(() => Array.from(document.querySelectorAll('.tk-toolbar [data-cmd]')).filter((b) => getComputedStyle(b).display !== 'none').map((b) => b.getAttribute('data-cmd')));
    t.expect(cmds.length === 15 && Object.keys(NAMES).every((k) => cmds.includes(k)) && cmds.every((k) => NAMES[k]), 'the bar offers the 15 formatting actions (' + cmds.join(' ') + ')');
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2', null, 'the empty note to open');
    await t.click(page, '#ed');
    const missing = [];
    for (const id of cmds) {
      const [q, name] = NAMES[id];
      await page.keyboard.type('/' + q);
      const got = await t.waitFor(page, () => window.__noetApp.state.slash ? Array.from(document.querySelectorAll('.dk-slashitem .dk-slashname')).map((e) => e.textContent) : false, null, '"/' + q + '" to open the slash menu');
      if (!got.includes(name)) missing.push(id + ' ("/' + q + '" offers ' + JSON.stringify(got) + ')');
      await page.keyboard.press('Escape');
      for (let i = 0; i <= q.length; i++) await page.keyboard.press('Backspace');
    }
    t.expect(missing.length === 0, 'every bar action is a slash command — missing: ' + missing.join('; '));
    /* run at the caret: a heading, a divider, and inline code (it used to do nothing without a selection) */
    await page.keyboard.type('Top line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/h2'); await page.keyboard.press('Enter');
    await page.keyboard.type('A heading');
    await t.waitFor(page, () => /^Top line<h2>A heading<\/h2>/.test(document.getElementById('ed').innerHTML.replace(/<br>/g, '')), null, '/h2 on a fresh line to make THAT line a heading (it used to head the line above)');
    await page.keyboard.press('Enter');
    await page.keyboard.type('# Md heading');   // the markdown shortcut, on a fresh line too
    await t.waitFor(page, () => /<h1>Md heading<\/h1>/.test(document.getElementById('ed').innerHTML.replace(/<br>/g, '')), null, '"# " at the start of a fresh line to make a heading');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/divider'); await page.keyboard.press('Enter');
    await t.waitFor(page, () => !!document.querySelector('#ed hr'), null, '/divider at the caret to insert a divider');
    await page.keyboard.type('Last ');
    await page.keyboard.type('/inline'); await page.keyboard.press('Enter');
    await t.waitFor(page, () => { const c = document.querySelector('#ed code'); return !!c && getSelection().toString() === 'code' && c.contains(getSelection().anchorNode); }, null, '/inline at the caret to insert a selected "code" placeholder');
    await page.keyboard.type('x = 1');
    await t.waitFor(page, () => /<code>x = 1<\/code>/.test(document.getElementById('ed').innerHTML), null, 'typing over the placeholder to write inline code');
    await t.waitFor(page, () => /<code>x = 1<\/code>/.test(window.__noetApp.state.notes.find((n) => n.id === 'd2').html), null, 'the note to save', 5000);
  } },

  { name: 'bubble: colour popover anchors to the bubble', run: async (t) => {
    /* the bubble's A opens the colour popover on the bubble's far side from the words: above a
       bubble that is above them, under a bubble flipped below them. It lives in the sheet; its
       swatch colours the words and the note saves them; it goes with the bubble */
    const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed() }));
    const pop = () => { const m = document.querySelector('[data-pop="colors"]'); if (!m) return false; if (m.getAnimations && m.getAnimations().some((a) => a.playState === 'running')) return false;
      const r = m.getBoundingClientRect(), a = document.querySelector('.tk-toolbar .dk-tbcolor').getBoundingClientRect(), b = document.querySelector('.tk-toolbar').getBoundingClientRect(), h = document.querySelector('.dk-sheet').getBoundingClientRect();
      return { parent: m.parentElement.className, t: r.top, b: r.bottom, l: r.left, r: r.right, ax: a.left + a.width / 2, bt: b.top, bb: b.bottom, host: { t: h.top, b: h.bottom, l: h.left, r: h.right } }; };
    const closed = (what) => t.waitFor(page, () => !document.querySelector('[data-pop="colors"]') && !window.__noetApp.state.colorsOpen, null, what);
    await dragSelect(t, page, { sel: '#ed blockquote', find: 'boring version' });
    await t.waitFor(page, bubbleAt, null, 'the bubble over "boring version"');
    await t.click(page, '.tk-toolbar .dk-tbcolor', 'the bubble\'s A');
    let p = await t.waitFor(page, pop, null, 'A to open the colour popover');
    t.expect(/\bdk-sheet\b/.test(p.parent) && p.t >= p.host.t && p.b <= p.host.b && p.l >= p.host.l && p.r <= p.host.r, 'the popover is in the sheet (' + JSON.stringify(p) + ')');
    t.expect(Math.abs(p.b - (p.bt - 8)) <= 1.5 && Math.abs((p.l + p.r) / 2 - p.ax) <= 1.5, 'above a bubble that is above the words: 8px over the bubble, centred on A (popover bottom ' + p.b.toFixed(1) + ', bubble top ' + p.bt.toFixed(1) + ')');
    t.expect((await page.getAttribute('.tk-toolbar .dk-tbcolor', 'aria-expanded')) === 'true' && (await page.evaluate(bubbleOpen)), 'A says it is expanded and the bubble stays open');
    await t.click(page, page.locator('[data-pop="colors"] .dk-swatches').first().locator('button[title="red"]'), 'the red ink swatch');
    await t.waitFor(page, () => /f38ba8|243,\s*139,\s*168/i.test(window.__noetApp.state.notes.find((n) => n.id === 'd1').html) && getSelection().toString() === 'boring version', null, 'the red ink to reach the saved note, the words still selected', 5000);
    await page.keyboard.press('Escape');
    await closed('Esc to close the popover');
    await sleep(120);
    const ge = await page.evaluate(bubbleGeo);
    t.expect(ge.shown && ge.open === '1' && ge.sel === 'boring version', 'the first Esc closes only the popover: the bubble stays (' + JSON.stringify({ shown: ge.shown, open: ge.open, sel: ge.sel, focus: ge.focus, side: ge.side }) + ')');
    /* too little room above the bubble for the popover (it once ran over the tab strip): it goes
       under the selected WORDS instead, never over them, and stays in the sheet */
    await wheelTo(t, page, { sel: '#ed p', nth: 14 }, 150);
    await dragSelect(t, page, { sel: '#ed p', nth: 14, find: 'Paragraph 13' });
    await t.waitFor(page, bubbleAt, null, 'the bubble over "Paragraph 13", 150px down the view');
    t.expect((await page.evaluate(bubbleGeo)).side === 'above', 'the bubble is above the words');
    await t.click(page, '.tk-toolbar .dk-tbcolor', 'the bubble\'s A');
    p = await t.waitFor(page, pop, null, 'A to open the popover with little room above the bubble');
    let words = await page.evaluate(() => getSelection().getRangeAt(0).getBoundingClientRect().bottom);
    t.expect(p.t >= p.host.t && Math.abs(p.t - (words + 8)) <= 1.5 && p.b <= p.host.b, 'no room above the bubble: the popover opens 8px under the words, inside the sheet (popover ' + [p.t, p.b].map(Math.round) + ', words bottom ' + words.toFixed(1) + ', sheet top ' + p.host.t.toFixed(1) + ')');
    await page.keyboard.press('Escape');
    await closed('Esc to close it');
    await page.keyboard.press('ArrowRight');   // collapse: the bubble must not stand over the next words to drag
    await t.waitFor(page, bubbleClosed, null, 'the bubble to go with the collapsed selection');
    /* flipped below near the top of the view: the popover goes under the bubble */
    await wheelTo(t, page, { sel: '#ed p', nth: 13 }, 16);
    await dragSelect(t, page, { sel: '#ed p', nth: 13, find: 'Paragraph 12' });
    await t.waitFor(page, () => document.querySelector('.tk-toolbar').getAttribute('data-side') === 'below' && getComputedStyle(document.querySelector('.tk-toolbar')).visibility === 'visible', null, 'the bubble flipped below the words');
    await t.click(page, '.tk-toolbar .dk-tbcolor', 'the flipped bubble\'s A');
    p = await t.waitFor(page, pop, null, 'A to open the popover from the flipped bubble');
    words = await page.evaluate(() => getSelection().getRangeAt(0).getBoundingClientRect().bottom);
    t.expect(Math.abs(p.t - (p.bb + 8)) <= 1.5 && p.t > words && p.b <= p.host.b, 'under a flipped bubble: 8px below it, clear of the words (popover top ' + p.t.toFixed(1) + ', bubble bottom ' + p.bb.toFixed(1) + ', words bottom ' + words.toFixed(1) + ')');
    /* it goes with the bubble: a scroll moves the bubble away, and the popover closes */
    const sc = await t.box(page, '.dk-scroll');
    await page.mouse.move(sc.x + sc.width / 2, sc.y + sc.height / 2);
    await page.mouse.wheel(0, 160);
    await closed('a scroll that moves the bubble to close its popover');
  } },

  { name: 'paint: the bubble draws and takes the bubble tokens', run: async (t) => {
    /* the bubble over words in the quote (so the quote button is on), read from PIXELS: every
       button draws, and the fill, a glyph, the on-state fill and glyph, a separator and the arrow
       are the bubble tokens (OptionD-Editing / -Honey, typed out) */
    const THEMES = [
      { flavor: 'mocha', accent: 'peach', bg: [17, 17, 27], fg: [186, 194, 222], onBg: [50, 40, 42], onFg: [250, 179, 135], sep: [36, 37, 49] },
      { flavor: 'honey', accent: 'yellow', bg: [27, 26, 22], fg: [236, 232, 223], onBg: [51, 48, 42], onFg: [235, 162, 26], sep: [58, 55, 49] }
    ];
    const dist = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    for (const th of THEMES) {
      const page = await t.open(Object.assign({}, DESK, { seed: bubbleSeed((s) => { s.flavor = th.flavor; s.accent = th.accent; }) }));
      await dragSelect(t, page, { sel: '#ed blockquote', find: 'boring version' });
      await t.waitFor(page, () => { const b = document.querySelector('.tk-toolbar'); return b.getAttribute('data-open') === '1' && getComputedStyle(b).visibility === 'visible' && !b.querySelector('.tk-pill').getAnimations().some((a) => a.playState === 'running'); }, null, th.flavor + ': the bubble to open and settle');
      await page.mouse.move(5, 895); await sleep(120);
      const g = await page.evaluate(() => {
        const bar = document.querySelector('.tk-toolbar'), pill = bar.querySelector('.tk-pill'), pr = pill.getBoundingClientRect(), br = bar.getBoundingClientRect();
        const b = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
        const btns = Array.from(pill.querySelectorAll('button')).filter((e) => getComputedStyle(e).display !== 'none').map((e) => ({ n: e.getAttribute('data-cmd'), on: e.getAttribute('data-on'), box: b(e), ink: b(e.querySelector('svg.dk-ic') && getComputedStyle(e.querySelector('svg.dk-ic')).display !== 'none' ? e.querySelector('svg.dk-ic') : (e.querySelector('.dk-tbglyph') || e.querySelector('.dk-tbA'))) }));
        const sep = pill.querySelector('.dk-tbsep').getBoundingClientRect();
        return { vw: innerWidth, btns, fill: { x: pr.left + 3, y: pr.top + pr.height / 2 }, sep: { x: sep.left + 0.5, y: sep.top + sep.height / 2 },
          arrow: { x: br.left + parseFloat(bar.style.getPropertyValue('--ax')), y: br.bottom + 2 } };
      });
      const png = readPng(await page.screenshot()), k = png.w / g.vw, px = (p) => png.at(Math.floor(p.x * k), Math.floor(p.y * k));
      /* every button paints something inside its glyph / icon box */
      const scan = g.btns.map((b) => ({ n: b.n, px: painted(png, b.ink, k) }));
      t.expect(scan.length === 15, th.flavor + ': the bubble shows 15 buttons (' + scan.map((s) => s.n).join(' ') + ')');
      const blank = scan.filter((s) => s.px === 0);
      t.expect(blank.length === 0, th.flavor + ': every bubble button paints pixels — blank: ' + blank.map((s) => s.n).join(' '));
      /* the strongest pixel of a glyph = the glyph's colour: B (off) and the quote mark (on) */
      const strongest = (box, from) => { let best = from, bd = -1; for (let y = Math.floor(box.y * k); y < Math.ceil((box.y + box.h) * k); y++) for (let x = Math.floor(box.x * k); x < Math.ceil((box.x + box.w) * k); x++) { const p = png.at(x, y), d = dist(p, from); if (d > bd) { bd = d; best = p; } } return best; };
      const bold = g.btns.find((b) => b.n === 'bold'), quote = g.btns.find((b) => b.n === 'quote');
      const got = { fill: px(g.fill), sep: px(g.sep), arrow: px(g.arrow), onBg: px({ x: quote.box.x + 3, y: quote.box.y + quote.box.h / 2 }) };
      got.fg = strongest(bold.ink, got.fill); got.onFg = strongest(quote.ink, got.onBg);
      console.log('  [' + t.engine + '] ' + th.flavor + ' bubble sRGB: ' + Object.keys(got).map((x) => x + ' ' + got[x].join(',')).join(' · ') + ' · buttons ' + scan.map((s) => s.px).join('/'));
      t.expect(quote.on === '1' && bold.on === '0', th.flavor + ': in the quote, the quote button is on and B is off');
      for (const [key, want, tol] of [['fill', th.bg, 1], ['arrow', th.bg, 1], ['sep', th.sep, 2], ['onBg', th.onBg, 2], ['fg', th.fg, 10], ['onFg', th.onFg, 10]]) {
        t.expect(dist(got[key], want) <= tol, th.flavor + ': the bubble\'s ' + key + ' pixel is rgb(' + want + ') (painted rgb(' + got[key] + '))');
      }
      await page.close();
    }
  } },

  /* ---------------- Option D phase 5: the ⇄ Clipboard ---------------- */
  { name: 'clipboard: card pinned above the day groups and opens the note', run: async (t) => {
    const seed = clipSeed({ html: '<p>CLIPLINE one two</p><p>second block</p>', updated: Date.now() - 60000 });
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const c0 = await page.evaluate(clipCardGeo);
    t.expect(!!c0 && c0.inList && c0.idx === 0 && c0.firstDay > c0.idx && c0.above, 'the card is the index\'s first item, above the first day group (' + JSON.stringify(c0) + ')');
    t.expect(!c0.row && c0.name === 'Clipboard' && c0.snip === 'CLIPLINE one two', 'it is not a note row, and shows "Clipboard" with the first line of its text (' + JSON.stringify([c0.row, c0.name, c0.snip]) + ')');
    t.expect(c0.count === '6' && c0.rows === 6 && c0.all === '6', 'the counts leave it out: the index head "' + c0.count + '", ' + c0.rows + ' rows, the sidebar\'s All notes "' + c0.all + '"');
    /* the views: All notes, Recent and a folder show it; Archived does not; a search shows it
       only when the Clipboard itself matches */
    const shownIn = async (label, want) => {
      await t.click(page, page.locator('.tk-rail .dk-row').filter({ hasText: label }).first(), 'the ' + label + ' view');
      await t.waitFor(page, (w) => !!document.querySelector('.tk-clipcard') === w, want, label + ': the card to be ' + (want ? 'shown' : 'gone'));
    };
    await shownIn('Recent', true); await shownIn('Alpha', true); await shownIn('Archived', false); await shownIn('All notes', true);
    await t.click(page, '.tk-rail .tk-searchbox input');
    await page.keyboard.type('five');
    await t.waitFor(page, () => window.__noetApp.state.query === 'five' && !document.querySelector('.tk-clipcard') && document.querySelectorAll('.tk-listitem').length === 1, null, 'a search the Clipboard does not match to hide the card');
    await page.keyboard.press('Escape');
    await page.keyboard.type('clipline');
    await t.waitFor(page, () => window.__noetApp.state.query === 'clipline' && !!document.querySelector('.tk-clipcard') && document.querySelectorAll('.tk-listitem').length === 0, null, 'a search for the Clipboard\'s own text to show the card (and no note rows)');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => window.__noetApp.state.query === '' && document.querySelectorAll('.tk-listitem').length === 6, null, 'Esc to clear the search');
    /* open it with a real click */
    const before = await page.evaluate(() => { window.__clipProbe = { ed: document.getElementById('ed'), title: document.getElementById('title') }; return window.__noetApp.state.tabs; });
    await t.click(page, '.tk-clipcard .dk-clipopen', 'the Clipboard card');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'clipboard' && document.getElementById('ed').dataset.tkNote === 'clipboard', null, 'a click on the card to open the Clipboard');
    const o = await page.evaluate(() => ({ same: document.getElementById('ed') === window.__clipProbe.ed && document.getElementById('title') === window.__clipProbe.title, tabs: window.__noetApp.state.tabs,
      title: document.getElementById('title').textContent, row: getComputedStyle(document.querySelector('.dk-titlerow')).display, desk: (document.querySelector('.dk-cliptitle') || { textContent: '' }).textContent.replace(/\s+/g, ''),
      ed: document.getElementById('ed').textContent, on: document.querySelector('.tk-clipcard').getAttribute('data-on'), cur: document.querySelector('.tk-clipcard .dk-clipopen').getAttribute('aria-current') }));
    t.expect(o.same, 'opening the Clipboard keeps #ed and #title (they are not remounted)');
    t.expect(JSON.stringify(o.tabs) === JSON.stringify(before), 'opening it adds no tab: its tab is pinned (' + JSON.stringify(o.tabs) + ')');
    t.expect(o.ed.includes('CLIPLINE') && o.title === '⇄ Clipboard' && o.row === 'none' && o.desk === '⇄Clipboard', 'the sheet holds the Clipboard under its fixed "⇄ Clipboard" title (#title hidden, still "⇄ Clipboard") (' + JSON.stringify(o) + ')');
    const c1 = await page.evaluate(clipCardGeo);
    t.expect(o.on === '1' && o.cur === 'true' && c1.look !== c0.look, 'the card takes its open, tinted look (' + c1.look + ' — it was ' + c0.look + ')');
    /* an edit saves into the Clipboard and keeps its name */
    await t.click(page, '#ed p');
    await page.keyboard.press('End');
    await page.keyboard.type(' more');
    await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'clipboard'); return window.__noetApp.state.saveState === 'saved' && /more/.test(n.html) && n.title === '⇄ Clipboard'; }, null, 'the edit to be saved into the Clipboard, its title unchanged', 6000);
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2' && document.querySelector('.tk-clipcard').getAttribute('data-on') === '0', null, 'opening a note row to put the card back to its plain look');
  } },

  { name: 'clipboard: tab is first and cannot be closed', run: async (t) => {
    const seed = clipSeed(); seed.tabs = ['d1', 'd2']; seed.activeId = 'd1';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const strip = () => page.evaluate(() => { const s = document.querySelector('.tk-tabs'), kids = Array.from(s.children), pin = s.querySelector('.dk-pin');
      return { first: !!kids[0] && kids[0].classList.contains('dk-pin'), pins: s.querySelectorAll('.dk-pin').length, btns: pin ? pin.querySelectorAll('button').length : -1, closers: pin ? pin.querySelectorAll('.dk-tabx, [aria-label^="Close"]').length : -1, glyph: pin ? pin.textContent.trim() : '', label: pin ? pin.querySelector('button').getAttribute('aria-label') : '',
        on: pin ? pin.getAttribute('data-on') : null, notes: Array.from(s.querySelectorAll('.dk-tab')).map((e) => e.getAttribute('title')), tabs: window.__noetApp.state.tabs, active: window.__noetApp.state.activeId,
        archived: !!(window.__noetApp.state.notes.find((n) => n.id === 'clipboard') || {}).archived, ink: pin ? getComputedStyle(pin).color : '' }; });
    let s = await strip();
    t.expect(s.first && s.pins === 1 && s.glyph === '⇄' && /pinned/.test(s.label), 'the pinned ⇄ tab is the strip\'s first child (' + JSON.stringify(s) + ')');
    t.expect(s.btns === 1 && s.closers === 0 && JSON.stringify(s.notes) === '["Desk note one","Desk note two"]' && JSON.stringify(s.tabs) === '["d1","d2"]', 'it has no close button (its one button opens it), and it is not in state.tabs (' + JSON.stringify(s) + ')');
    await t.click(page, '.tk-tabs .dk-pin .dk-pinlabel', 'the pinned ⇄ tab');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'clipboard' && document.querySelector('.tk-tabs .dk-pin').getAttribute('data-on') === '1', null, 'a click on the pinned tab to open the Clipboard');
    /* the bare "e" / "a" archive the open note and "w" closes its tab — none touches this one */
    await page.keyboard.press('e');
    await page.keyboard.press('a');
    await page.keyboard.press('w');
    await sleep(400);
    s = await strip();
    t.expect(s.active === 'clipboard' && s.pins === 1 && s.on === '1' && JSON.stringify(s.tabs) === '["d1","d2"]' && !s.archived, 'the bare "e", "a" and "w" keys neither close nor archive the pinned Clipboard (' + JSON.stringify(s) + ')');
    /* closing the last note tab leaves the pinned one open */
    await t.click(page, '.tk-tabs .dk-tab button[aria-label="Close Desk note two"]', 'the close button of Desk note two');
    await t.waitFor(page, () => JSON.stringify(window.__noetApp.state.tabs) === '["d1"]', null, 'Desk note two\'s tab to close');
    await t.click(page, page.locator('.tk-tabs .dk-tab').filter({ hasText: 'Desk note one' }).locator('.dk-tablabel'), 'Desk note one\'s tab');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1', null, 'd1 to open');
    await t.click(page, '.tk-tabs .dk-tab button[aria-label="Close Desk note one"]', 'the close button of the last note tab');
    await t.waitFor(page, () => { const st = window.__noetApp.state; return st.tabs.length === 0 && st.activeId === 'clipboard' && document.getElementById('ed').dataset.tkNote === 'clipboard'; }, null, 'closing the last note tab to land on the pinned Clipboard');
    s = await strip();
    t.expect(s.pins === 1 && s.on === '1' && s.notes.length === 0, 'the pinned tab is still there, open (' + JSON.stringify(s) + ')');
  } },

  { name: 'clipboard: tray hides on first keystroke', run: async (t) => {
    const seed = clipSeed(); seed.activeId = 'clipboard';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    await t.waitFor(page, () => { const tr = document.querySelector('.dk-tray'); return !!tr && getComputedStyle(tr).display !== 'none'; }, null, 'the drop tray to show on the empty Clipboard');
    let a = await page.evaluate(trayGeo);
    t.expect(a.shown && a.sib && !a.inEd && a.html === '', 'the drop tray shows on the empty Clipboard, as #ed\'s next sibling, nothing inside #ed (' + JSON.stringify(a) + ')');
    t.expect(Math.abs(a.t - a.edT) <= 1 && Math.abs(a.l - a.edL) <= 1 && Math.abs(a.w - a.edW) <= 1 && a.edH >= a.h - 1 && a.pe === 'none', 'the tray lies over the empty #ed (same box origin and width; #ed at least as tall) and lets the pointer through (' + JSON.stringify(a) + ')');
    t.expect(/^Paste it here\./.test(a.title) && /paste/.test(a.hints) && /drop a file/.test(a.hints) && /commands/.test(a.hints), 'the tray reads "Paste it here…" with its three hints (' + a.title + ' / ' + a.hints + ')');
    /* a real click on the tray puts the caret in #ed: the tray is only its face */
    const b = await t.box(page, '.dk-tray');
    const hit = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e ? (e.id || e.className) : null; }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    t.expect(hit === 'ed', 'the point in the middle of the tray is #ed (got ' + hit + ')');
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await t.waitFor(page, () => document.activeElement === document.getElementById('ed'), null, 'a click on the tray to focus #ed');
    const ring = await page.evaluate(() => getComputedStyle(document.querySelector('.dk-tray')).borderTopColor);
    t.expect(ring !== a.ring, 'with the focus in the empty Clipboard the tray\'s edge takes the accent (' + a.ring + ' → ' + ring + ')');
    /* the first keystroke hides it AT ONCE: CSS (#ed:empty), while the note's saved html is still '' */
    await page.keyboard.type('x');
    a = await page.evaluate(trayGeo);
    t.expect(!a.shown && a.saved === '' && a.html.includes('x'), 'one keystroke hides the tray before any save — the note\'s html in app state is still "" (' + JSON.stringify({ shown: a.shown, saved: a.saved, html: a.html, saveState: a.saveState }) + ')');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'clipboard') || {}).html.includes('x') && window.__noetApp.state.saveState === 'saved', null, 'the keystroke to be saved', 6000);
    t.expect(!(await page.evaluate(trayGeo)).shown, 'the tray stays hidden once the text is saved');
    if (t.engine === 'chromium') {
      /* a real paste (Chromium: the system clipboard through a granted permission) hides it too */
      await t.click(page, '.dk-eyebrow .dk-clear', 'the eyebrow\'s Clear');
      await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'clipboard') || {}).html === '' && getComputedStyle(document.querySelector('.dk-tray')).display !== 'none', null, 'Clear to empty the Clipboard and bring the tray back');
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await page.evaluate(() => navigator.clipboard.writeText('PASTED-INTO-CLIP'));
      const b2 = await t.box(page, '.dk-tray');
      await page.mouse.click(b2.x + b2.width / 2, b2.y + b2.height / 2);
      await page.keyboard.press('ControlOrMeta+v');
      a = await page.evaluate(trayGeo);
      t.expect(!a.shown && a.saved === '' && a.html.includes('PASTED-INTO-CLIP'), 'a paste hides the tray at once, before the save (' + JSON.stringify({ shown: a.shown, saved: a.saved, html: a.html.slice(0, 60) }) + ')');
    }
  } },

  { name: 'clipboard: dropping a file on the tray attaches it', run: async (t) => {
    /* HOW the file is dropped: Chromium — a real browser drag through the DevTools protocol
       (Input.dispatchDragEvent with a file path: dragEnter / dragOver / drop at the tray's centre,
       hit-tested by the browser like an OS drag). WebKit has no such channel: there the element the
       browser hit-tests at the tray's centre (it must be #ed) receives Playwright's dragover + drop
       with a DataTransfer holding the File (elementHandle.dispatchEvent). */
    const seed = clipSeed(); seed.activeId = 'clipboard';
    const page = await t.open(Object.assign({}, DESK, { seed, files: true }));
    await t.waitFor(page, () => { const tr = document.querySelector('.dk-tray'); return !!tr && getComputedStyle(tr).display !== 'none'; }, null, 'the drop tray to show');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-drop-'));
    const txt = path.join(dir, 'dropped-note.txt'), png = path.join(dir, 'dropped-pic.png');
    writeFileSync(txt, 'hello from a dropped file\n');
    writeFileSync(png, Buffer.from(PNG_1PX, 'base64'));
    const drop = async (file, type, midCheck) => {
      const b = await t.box(page, '.dk-tray'), x = Math.round(b.x + b.width / 2), y = Math.round(b.y + b.height / 2);
      const hit = await page.evaluate(({ x: px, y: py }) => { const e = document.elementFromPoint(px, py); return e ? (e.id || e.className) : null; }, { x, y });
      t.expect(hit === 'ed', 'the browser hit-tests #ed at the tray\'s centre: the tray lets the drop through (got ' + hit + ')');
      if (t.engine === 'chromium') {
        const cdp = await page.context().newCDPSession(page);
        const data = { items: [], files: [file], dragOperationsMask: 1 };
        await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
        await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
        if (midCheck) await midCheck();
        await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data });
        await cdp.detach().catch(() => {});
      } else {
        const b64 = readFileSync(file).toString('base64'), name = path.basename(file);
        const dt = await page.evaluateHandle(({ n, ty, d }) => { const x2 = new DataTransfer(); x2.items.add(new File([Uint8Array.from(atob(d), (ch) => ch.charCodeAt(0))], n, { type: ty })); return x2; }, { n: name, ty: type, d: b64 });
        const el = await page.evaluateHandle(({ x: px, y: py }) => document.elementFromPoint(px, py), { x, y });
        await el.asElement().dispatchEvent('dragover', { dataTransfer: dt });
        await el.asElement().dispatchEvent('drop', { dataTransfer: dt });
      }
    };
    try {
      const clip = () => page.evaluate(() => { const n = window.__noetApp.state.notes.find((x) => x.id === 'clipboard'); return { atts: (n.attachments || []).map((a) => a.name + (a.inline ? ':inline' : ':file')), html: n.html, row: Array.from(document.querySelectorAll('.dk-atts .dk-attname')).map((e) => e.textContent), tray: getComputedStyle(document.querySelector('.dk-tray')).display, snip: document.querySelector('.tk-clipcard .dk-clipsnip').textContent.trim() }; });
      /* 1. a file (not an image) becomes the Clipboard's attachment; the tray gives way to the file row */
      let lit = null;
      await drop(txt, 'text/plain', async () => { lit = await page.evaluate(() => ({ drag: document.querySelector('.dk-stage').getAttribute('data-drag'), style: getComputedStyle(document.querySelector('.dk-tray')).borderTopStyle })); });
      await t.waitFor(page, () => (window.__noetApp.state.notes.find((x) => x.id === 'clipboard').attachments || []).some((a) => a.name === 'dropped-note.txt'), null, 'the dropped file to be attached to the Clipboard', 8000);
      if (lit) t.expect(lit.drag === '1' && lit.style === 'solid', 'while the file is held over it the tray lights up (data-drag ' + lit.drag + ', border ' + lit.style + ')');
      await t.waitFor(page, () => document.querySelectorAll('.dk-atts .dk-attname').length === 1 && getComputedStyle(document.querySelector('.dk-tray')).display === 'none', null, 'the file row to show it and the tray to give way');
      let c = await clip();
      t.expect(JSON.stringify(c.atts) === '["dropped-note.txt:file"]' && JSON.stringify(c.row) === '["dropped-note.txt"]' && c.snip === '1 file · dropped-note.txt', 'the file went through the attach path: an attachment, the file row, the card says so (' + JSON.stringify(c) + ')');
      t.expect(await page.evaluate(() => document.querySelector('.dk-stage').getAttribute('data-drag') !== '1'), 'the tray\'s light goes out after the drop');
      /* 2. an image dropped on the (empty) tray lands INLINE in the Clipboard's text: the drop went to #ed */
      await t.click(page, '.dk-eyebrow .dk-clear', 'Clear');
      await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'clipboard'); return !(n.attachments || []).length && getComputedStyle(document.querySelector('.dk-tray')).display !== 'none'; }, null, 'Clear to empty it and bring the tray back');
      await drop(png, 'image/png');
      await t.waitFor(page, () => !!document.querySelector('#ed img[data-noet-att]'), null, 'the dropped image to land inline in #ed', 8000);
      await t.waitFor(page, () => /data-noet-att/.test(window.__noetApp.state.notes.find((x) => x.id === 'clipboard').html || ''), null, 'the inline image to be saved into the Clipboard', 6000);
      c = await clip();
      t.expect(JSON.stringify(c.atts) === '["dropped-pic.png:inline"]' && c.tray === 'none', 'the image is the Clipboard\'s inline attachment and the tray is gone (' + JSON.stringify(c) + ')');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },

  { name: 'clipboard: Clear reachable and empties it', run: async (t) => {
    const seed = clipSeed({ html: '<p>CLIP to clear</p>', updated: Date.now() - 60000, attachments: [{ id: 'catt1', name: 'plan.pdf', type: 'application/pdf', size: 2048, local: true, added: 1 }] });
    const page = await t.open(Object.assign({}, DESK, { seed }));
    t.expect(!(await page.evaluate(() => !!document.querySelector('.dk-eyebrow .dk-clear'))), 'another note\'s eyebrow has no Clear');
    await t.click(page, '.tk-clipcard .dk-clipopen', 'the Clipboard card');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'clipboard', null, 'the Clipboard to open');
    const e0 = await page.evaluate(() => ({ ed: document.getElementById('ed').textContent, files: document.querySelectorAll('.dk-atts .dk-attname').length, tray: getComputedStyle(document.querySelector('.dk-tray')).display }));
    t.expect(e0.ed.includes('CLIP to clear') && e0.files === 1 && e0.tray === 'none', 'the Clipboard opens with its text and its file, no tray (' + JSON.stringify(e0) + ')');
    await t.click(page, '.dk-eyebrow .dk-clear', 'the eyebrow\'s Clear');
    await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'clipboard'); return n.html === '' && !(n.attachments || []).length; }, null, 'Clear to empty the text and the files');
    const e1 = await t.waitFor(page, () => { const ed = document.getElementById('ed'), tr = document.querySelector('.dk-tray'); return ed.innerHTML === '' && getComputedStyle(tr).display !== 'none' ? { files: document.querySelectorAll('.dk-atts').length, snip: document.querySelector('.tk-clipcard .dk-clipsnip').textContent.trim(), toasts: Array.from(document.querySelectorAll('#__x-toasts .t')).map((x) => x.textContent) } : false; }, null, 'the sheet to show the empty Clipboard and its tray again');
    t.expect(e1.files === 0 && e1.snip === 'No additional text', 'no file row, and the card says "No additional text" (' + JSON.stringify(e1) + ')');
    t.expect(e1.toasts.some((x) => /^Clipboard cleared — text and all files removed\.$/.test(x)) && !e1.toasts.some((x) => /everywhere/.test(x)), 'the toast says it was cleared, and not "everywhere": no relay is set up (' + JSON.stringify(e1.toasts) + ')');
    await t.reload(page);
    const e2 = await page.evaluate(() => { const n = window.__noetApp.state.notes.find((x) => x.id === 'clipboard'); return { html: n.html, atts: (n.attachments || []).length }; });
    t.expect(e2.html === '' && e2.atts === 0, 'the Clear is saved: still empty after a reload (' + JSON.stringify(e2) + ')');
  } },

  { name: 'clipboard: never claims sync when not set up', run: async (t) => {
    const seed = clipSeed({ html: '', updated: 0 }); seed.activeId = 'clipboard';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    await t.waitFor(page, () => window.__noetExtras.status().store.mode === 'idb' && (document.querySelector('.dk-gword') || {}).textContent === 'Saved', null, 'the store to open and the gutter to settle');
    const w = await page.evaluate(clipWords);
    t.expect(w.status.on === false && w.status.state === 'off', 'no relay on this copy: status().clip is off (' + JSON.stringify(w.status) + ')');
    t.expect(w.state === 'Not set up' && w.tone === 'off' && !w.pill && w.act === 'Set up', 'the card says "Not set up", has no "Encrypted" pill, and offers the setup (' + JSON.stringify(w) + ')');
    t.expect(w.lock === 'Not set up — stays on this device' && w.lockOn === '0' && w.link === 'Set up sync', 'the eyebrow says plainly that it is not set up (' + JSON.stringify([w.lock, w.lockOn, w.link]) + ')');
    t.expect(w.tray === 'Paste it here.' && !/pick it up there|show up on your other machines/.test(w.trayAll), 'the tray does not promise the other machines ("' + w.trayAll + '")');
    t.expect(w.gutter === 'Saved', 'the gutter gives the note\'s own save state, not a sync state (' + w.gutter + ')');
    t.expect(!/Synced|Encrypted|syncs between your machines|pick it up there/.test(w.claims), 'nothing on the card, the eyebrow, the tray or the gutter claims sync or encryption: "' + w.claims + '"');
    /* the card's "Set up" and the eyebrow's "Set up sync" both open device sync, which needs no token */
    for (const sel of ['.tk-clipcard .dk-clipfix', '.dk-eyebrow .dk-cliplink']) {
      await t.click(page, sel);
      await t.waitFor(page, () => { const p = document.getElementById('__dv'); return !!p && !!p.querySelector('[data-dv=on]') && !document.getElementById('__x-tok'); }, null, sel + ' to open device sync');
      await t.click(page, '#__dv button:has-text("Not now")', 'Not now');
      await t.waitFor(page, () => !document.getElementById('__dv'), null, 'device sync to close');
    }
    /* the clipboard relay's own fields stay reachable (Settings), and point to device sync */
    await page.evaluate(() => window.__noetExtras.openPanel('sync'));
    await t.click(page, '#__x-sdev', 'the panel\'s Device sync…');
    await t.waitFor(page, () => !!document.querySelector('#__dv [data-dv=on]') && !document.getElementById('__x-panel'), null, 'the panel to hand over to device sync');
    await t.click(page, '#__dv button:has-text("Not now")', 'Not now');
    t.expect((await page.evaluate(() => window.__noetApp.state.activeId)) === 'clipboard', 'the card\'s Set up did not open the note under it');
    /* with another note open the card still says so */
    await t.click(page, '.tk-listitem[data-tk-id="d1"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1', null, 'd1 to open');
    const w2 = await page.evaluate(clipWords);
    t.expect(w2.state === 'Not set up' && !w2.pill, 'with another note open the card still says "Not set up" (' + JSON.stringify(w2) + ')');
    await page.close();

    /* a CLOUD copy with no relay: the Clipboard travels with the notes (the sync engine carries it,
       last writer wins), so "stays on this device" would be false there too. A throwaway local
       service (never server) and the static test token; cloud sync switched on as the status: check does. */
    let svc;
    try { svc = await startService({ env: { ALLOWED_ORIGINS: origin } }); }
    catch (e) { web.close(); die('the local test service could not start (' + String(e.message).split('\n')[0] + ')'); }
    cloudSvc = { url: svc.url, token: TOK_A };
    try {
      const cp = await t.open(Object.assign({}, DESK, { seed }));
      await cp.evaluate(() => window.__noetExtras.Cloud.setEnabled(true));
      await t.waitFor(cp, () => window.__noetExtras.status().copy === 'cloud' && window.__noetApp.state.activeId === 'clipboard' && /^No relay/.test((document.querySelector('.dk-cliplocktext') || {}).textContent || ''), null, 'the cloud copy\'s Clipboard eyebrow to say it has no relay', 20000);
      const c = await cp.evaluate(clipWords);
      t.expect(c.state === 'Not set up' && !c.pill && c.lock === 'No relay — syncs with your notes through your server', 'cloud copy, no relay: the card says "Not set up", no pill; the eyebrow says it syncs with the notes (' + JSON.stringify([c.state, c.pill, c.lock]) + ')');
      t.expect(!/stays on this device|Encrypted|syncs between your machines|pick it up there/.test(c.claims) && /syncs with your notes through your server/.test(c.trayAll), 'cloud copy: nothing claims the Clipboard stays here, or that it is encrypted end to end (' + c.claims + ' | tray: ' + c.trayAll + ')');
      await cp.close();
    } finally { cloudSvc = null; await svc.stop().catch(() => {}); }
  } },

  { name: 'clipboard: state line follows the relay', run: async (t, run) => {
    let twin;
    try { twin = await startRelayTwin(); } catch (e) { web.close(); die('the relay twin could not start (' + e.message + ')'); }
    relayTwin = twin;
    const mark = run.sink.length;
    try {
      const seed = clipSeed({ html: '', updated: 0 }); seed.activeId = 'clipboard';
      const page = await t.open(Object.assign({}, DESK, { seed, ls: { 'noet.sync.cfg': JSON.stringify({ token: twin.token, pass: 'desk-pass' }) } }));
      const w = await t.waitFor(page, () => { const x = window.__noetExtras.status().clip, c = document.querySelector('.tk-clipcard'); return x.on && x.state === 'ok' && c.querySelector('.dk-clipword').textContent === 'Synced' ? true : false; }, null, 'the relay to answer and the card to read "Synced"', 15000)
        .then(() => page.evaluate(clipWords));
      t.expect(w.tone === 'ok' && w.pill && w.lock === 'Encrypted · syncs between your machines' && w.lockOn === '1' && !w.act, 'relay set up and answering: "Synced", the Encrypted pill, the eyebrow\'s lock line, no button (' + JSON.stringify(w) + ')');
      t.expect(w.tray === 'Paste it here, pick it up there.' && w.gutter === 'Synced', 'the tray and the gutter say so too (' + JSON.stringify([w.tray, w.gutter]) + ')');
      /* an edit: "Syncing…" while it waits for its push, then "Synced · <time>" — and the relay holds it */
      const b = await t.box(page, '.dk-tray');
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.keyboard.type('relay words');
      await t.waitFor(page, () => { const c = document.querySelector('.tk-clipcard'); return c.querySelector('.dk-clipword').textContent === 'Syncing…' && c.getAttribute('data-tone') === 'busy'; }, null, 'the saved edit to read "Syncing…" until its push is done', 6000);
      const s1 = await t.waitFor(page, () => { const c = document.querySelector('.tk-clipcard'), wd = c.querySelector('.dk-clipword').textContent; return /^Synced · \w{3} \d{1,2}, \d{1,2}:\d{2}/.test(wd) && c.getAttribute('data-tone') === 'ok' ? { card: wd, gutter: document.querySelector('.dk-gword').textContent } : false; }, null, 'the card to read "Synced · <time>" once pushed', 10000);
      t.expect(s1.gutter === s1.card, 'the gutter reads what the card reads (' + JSON.stringify(s1) + ')');
      const held = await twin.meta();
      t.expect(!!held && held.ok !== false && !held.empty && held.meta && Number(held.meta.updated) > 0 && held.meta.ct, 'the relay twin holds the pushed (encrypted) Clipboard (' + JSON.stringify(held).slice(0, 120) + ')');
      /* an error: a wrong token, typed into the sync panel the way it is set up — reached from More */
      await t.click(page, '.dk-morebtn', 'the ⋯ More button');
      await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="more"]'), null, 'More to open');
      await t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: 'Clipboard sync…' }), 'Clipboard sync…');
      await t.waitFor(page, () => !!document.getElementById('__x-tok'), null, 'the sync panel to open');
      await t.click(page, '#__x-tok');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('not-the-token');
      await t.click(page, '#__x-stest', 'Test connection');
      await t.waitFor(page, () => /failed/.test((document.getElementById('__x-sstat') || {}).textContent || ''), null, 'the panel to report the failed test');
      await page.keyboard.press('Escape');
      const e = await t.waitFor(page, () => { const c = document.querySelector('.tk-clipcard'), wd = c.querySelector('.dk-clipword').textContent; return /^Sync error — /.test(wd) ? { card: wd, tone: c.getAttribute('data-tone'), act: (c.querySelector('.dk-clipfix') || {}).textContent, gutter: document.querySelector('.dk-gword').textContent, gtone: document.querySelector('.dk-gstate').getAttribute('data-tone'), msg: window.__noetExtras.status().clip.msg } : false; }, null, 'the card to show the relay\'s error', 10000);
      t.expect(e.card === 'Sync error — ' + e.msg && e.msg === 'bad token' && e.tone === 'err' && e.act === 'Details', 'the card names the error from status().clip ("' + e.card + '"), in the error tone, with Details (' + JSON.stringify(e) + ')');
      t.expect(e.gutter === e.card && e.gtone === 'err', 'the gutter shows the same error (' + JSON.stringify([e.gutter, e.gtone]) + ')');
      await t.click(page, '.tk-clipcard .dk-clipfix', 'Details');
      await t.waitFor(page, () => !!document.getElementById('__x-tok'), null, 'Details to open the sync panel');
      await page.close();
    } finally {
      relayTwin = null;
      await twin.stop();
      /* the relay's 401 and the refused polls after it stopped are this check's doing */
      const net = /Failed to load resource|status of 401|net::ERR_|Could not connect|Load failed|NetworkError/i;
      run.sink.splice(mark, run.sink.length - mark, ...run.sink.slice(mark).filter((m) => !((m.type === 'error' || m.type === 'pageerror') && net.test(m.text))));
    }
  } },

  { name: 'clipboard: chip retired, every chip action reachable', run: async (t) => {
    const seed = clipSeed(); seed.activeId = 'clipboard';
    const page = await t.open(Object.assign({}, DESK, { seed, files: true }));
    await sleep(600);   // the extras layer has mounted (it used to add the chip there)
    t.expect(!(await page.evaluate(() => !!document.getElementById('__x-chip'))), 'there is no #__x-chip');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-attach-'));
    const file = path.join(dir, 'chosen.txt');
    writeFileSync(file, 'picked with the file chooser\n');
    try {
      /* the chip's 📎 (attach): the eyebrow's Attach — the real file chooser */
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-eyebrow .dk-attach', 'the eyebrow\'s Attach')]);
      await chooser.setFiles(file);
      await t.waitFor(page, () => (window.__noetApp.state.notes.find((x) => x.id === 'clipboard').attachments || []).some((a) => a.name === 'chosen.txt'), null, 'the chosen file to be attached to the Clipboard', 8000);
      /* the chip's "📎 n" (the attachments panel): More › Attachments… — and More leaves out what makes no sense here */
      await t.click(page, '.dk-morebtn', 'the ⋯ More button');
      await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="more"]'), null, 'More to open');
      const items = await page.evaluate(() => Array.from(document.querySelectorAll('.dk-menu .dk-mitem')).map((b) => b.textContent.trim()));
      t.expect(JSON.stringify(items) === '["Attachments…","Clipboard sync…","Export as .md"]', 'the Clipboard\'s More: Attachments…, Clipboard sync…, Export as .md — no Move, Archive, AI cleanup or Delete (' + JSON.stringify(items) + ')');
      await t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: 'Attachments…' }), 'Attachments…');
      await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return !!p && /Attachments — ⇄ Clipboard/.test(p.textContent) && /chosen\.txt/.test(p.textContent); }, null, 'the attachments panel to list the Clipboard\'s file');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'Esc to close the panel');
      /* the chip's ⌫ Clear: the eyebrow's Clear */
      await t.click(page, '.dk-eyebrow .dk-clear', 'the eyebrow\'s Clear');
      await t.waitFor(page, () => !(window.__noetApp.state.notes.find((x) => x.id === 'clipboard').attachments || []).length, null, 'Clear to remove the file');
      /* and the phone has no chip either */
      const phone = await t.open(PHONE);
      await sleep(600);
      t.expect(!(await phone.evaluate(() => !!document.getElementById('__x-chip'))), 'there is no #__x-chip at 390 either');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },

  { name: 'clipboard: phone card, eyebrow and Clear at 390', run: async (t) => {
    const seed = clipSeed({ html: '<p>PHONECLIP text</p>', updated: Date.now() - 60000 });
    const page = await t.open(Object.assign({}, PHONE, { seed }));
    const l = await page.evaluate(() => { const c = document.querySelector('.tk-clipcard'), sc = document.querySelector('.tk-listscroll'), r = c.getBoundingClientRect(), first = sc.querySelector('.tk-listitem').getBoundingClientRect();
      return { first: Array.from(sc.children).filter((e) => e.nodeType === 1)[0] === c, above: r.bottom <= first.top + 0.5, w: r.width, h: r.height, rows: document.querySelectorAll('.tk-listitem').length, snip: c.querySelector('.dk-clipsnip').textContent.trim(), row: !!c.closest('.tk-listitem') }; });
    t.expect(l.first && l.above && !l.row && l.rows === 6 && l.snip === 'PHONECLIP text' && l.h >= 44, 'the phone list starts with the Clipboard card, above the six note rows (' + JSON.stringify(l) + ')');
    await t.tap(page, '.tk-clipcard .dk-clipopen', 'the Clipboard card');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor' && window.__noetApp.state.activeId === 'clipboard' && document.getElementById('ed').dataset.tkNote === 'clipboard', null, 'a tap on the card to open the Clipboard in the editor pane');
    const e = await page.evaluate(() => { const sh = (s) => { const x = document.querySelector(s); if (!x) return null; const cs = getComputedStyle(x), r = x.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 ? { w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right) } : null; };
      return { title: document.getElementById('title').textContent, titleShown: !!sh('#title'), eyebrow: !!sh('.dk-eyebrow'), attach: sh('.dk-eyebrow .dk-attach'), clear: sh('.dk-eyebrow .dk-clear'), more: sh('.dk-eyebrow .dk-morebtn'), lock: (document.querySelector('.dk-cliplocktext') || {}).textContent,
        arch: !!sh('.tk-edarch'), ai: !!sh('.dk-tbai'), back: !!sh('.tk-back'), tray: !!sh('.dk-tray'), vw: innerWidth }; });
    t.expect(e.title === '⇄ Clipboard' && e.titleShown && !e.tray, 'the phone keeps its editor: #title "⇄ Clipboard" is shown, no drop tray (' + JSON.stringify(e) + ')');
    t.expect(e.eyebrow && e.attach && e.clear && e.more && e.attach.h >= 40 && e.clear.h >= 40 && e.more.h >= 44 && e.more.r <= e.vw, 'the Clipboard\'s eyebrow is on the phone: Attach, Clear and ⋯ as touch targets, inside the screen (' + JSON.stringify(e) + ')');
    t.expect(!e.arch && !e.ai && e.back && e.lock === 'Not set up — stays on this device', 'Archive and AI cleanup leave the phone\'s header and bar on the Clipboard; it says it is not set up (' + JSON.stringify(e) + ')');
    /* ⋯ reaches the attachments panel on the phone too (the chip's "📎 n"), with touch-size rows */
    await t.tap(page, '.dk-eyebrow .dk-morebtn', 'the eyebrow\'s ⋯');
    const m = await t.waitFor(page, () => { const mm = document.querySelector('.dk-menu[data-mode="more"]'); if (!mm || (mm.getAnimations && mm.getAnimations().some((an) => an.playState === 'running'))) return false; const r = mm.getBoundingClientRect();   /* (its pop-in scales it) */ return { items: Array.from(mm.querySelectorAll('.dk-mitem')).map((b) => [b.textContent.trim(), Math.round(b.getBoundingClientRect().height)]), l: r.left, r: r.right, vw: innerWidth }; }, null, '⋯ to open the Clipboard\'s menu on the phone');
    t.expect(m.items.map((x) => x[0]).join('|') === 'Attachments…|Clipboard sync…|Export as .md' && m.items.every((x) => x[1] >= 44) && m.l >= 0 && m.r <= m.vw, 'the phone\'s ⋯ lists Attachments…, Clipboard sync…, Export as .md as 44px rows inside the screen (' + JSON.stringify(m) + ')');
    await t.tap(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: 'Attachments…' }), 'Attachments…');
    await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return !!p && /Attachments — ⇄ Clipboard/.test(p.textContent); }, null, 'the attachments panel to open on the phone');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'Esc to close the panel');
    await t.tap(page, '.dk-eyebrow .dk-clear', 'Clear');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((x) => x.id === 'clipboard') || {}).html === '' && document.getElementById('ed').innerHTML === '', null, 'a tap on Clear to empty the Clipboard');
    await t.tap(page, '.tk-back');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'list' && document.querySelector('.tk-clipcard .dk-clipsnip').textContent.trim() === 'No additional text', null, 'back in the list, the card says "No additional text"');
  } },

  /* ---------------- Option D phase 6: the Settings dialog ---------------- */
  { name: 'settings: every control works and persists', run: async (t) => {
    const page = await t.open(DESK);
    await openSettings(t, page);
    let g = await page.evaluate(setGeo);
    t.expect(JSON.stringify([g.theme, g.accent, g.face, g.width]) === '[["mocha"],["mauve"],["serif"],["medium"]]' && g.range === '2' && g.sizeVal === '17px',
      'opens on what is in force: Mocha, Mauve, Serif, 17px, Medium (' + JSON.stringify([g.theme, g.accent, g.face, g.width, g.range, g.sizeVal]) + ')');
    /* theme, accent, typeface, size, width — each by a real click on its own control */
    await t.click(page, '.dk-themecard[data-key="honey"]', 'the Honey theme card');
    await t.waitFor(page, () => window.__noetApp.state.flavor === 'honey' && getComputedStyle(document.documentElement).getPropertyValue('--sheet-bg').trim() === '#FDFCF9', null, 'Honey to be in force');
    await t.click(page, '.dk-accsw[data-key="red"]', 'the Coral swatch');
    await t.waitFor(page, () => window.__noetApp.state.accent === 'red' && getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#E0553A', null, 'Coral to be in force');
    await t.click(page, '.dk-face[data-key="mono"]', 'the Mono typeface card');
    await t.waitFor(page, () => window.__noetApp.state.font === 'mono', null, 'Mono to be chosen');
    await t.click(page, '.dk-sizeup', 'A+'); await t.click(page, '.dk-sizeup', 'A+ again');
    await t.waitFor(page, () => window.__noetApp.state.size === 4, null, 'A+ twice to reach 21px');
    await t.click(page, '.dk-width[data-key="wide"]', 'the Wide line width card');
    await t.waitFor(page, () => window.__noetApp.state.width === 'wide', null, 'Wide to be chosen');
    g = await t.waitFor(page, () => { const x = window.__setGeo(); return x.prevShare === 100 ? x : false; }, null, 'the preview column to take the full Wide measure');
    const want = (x) => JSON.stringify([x.theme, x.accent, x.face, x.width]) === '[["honey"],["red"],["mono"],["wide"]]' && x.range === '4' && x.sizeVal === '21px'
      && x.vars.edsize === '21px' && x.vars.edw === '1280px' && /ui-monospace/.test(x.vars.edfont) && x.vars.accent === '#E0553A' && x.accentName === 'Coral';
    t.expect(want(g), 'every control took effect: the chosen cards, the size, the tokens (' + JSON.stringify(g) + ')');
    t.expect(/ui-monospace/.test(g.prevFont) && g.prevSize === '21px' && g.caption === 'Mono · 21px · Wide · Coral on Honey' && g.measure === 'Wide line',
      'the live preview follows: Mono 21px, the full measure, "Mono · 21px · Wide · Coral on Honey" (' + JSON.stringify([g.prevFont, g.prevSize, g.caption, g.measure]) + ')');
    /* the editor itself took them too */
    const ed = await page.evaluate(() => { const cs = getComputedStyle(document.getElementById('ed')); return { font: cs.fontFamily, size: cs.fontSize }; });
    t.expect(/ui-monospace/.test(ed.font) && ed.size === '21px', 'the note itself is set in Mono 21px (' + JSON.stringify(ed) + ')');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'Esc to close Settings');
    /* reload: every one of them comes back, and the dialog says so */
    await t.reload(page);
    const s1 = await page.evaluate(() => { const s = window.__noetApp.state; return { flavor: s.flavor, accent: s.accent, accentBy: s.accentBy, font: s.font, size: s.size, width: s.width }; });
    t.expect(JSON.stringify(s1) === JSON.stringify({ flavor: 'honey', accent: 'red', accentBy: { honey: 'red' }, font: 'mono', size: 4, width: 'wide' }), 'all five survive the reload (' + JSON.stringify(s1) + ')');
    await openSettings(t, page);
    g = await page.evaluate(setGeo);
    t.expect(want(g), 'after the reload the dialog shows the same choices and the same tokens are in force (' + JSON.stringify(g) + ')');
  } },

  /* Settings › Note list: "Title and one line" draws one line of preview under every title (and
     still no folder line), it survives a reload, the dialog says so, and "Title only" goes back
     and survives too. The phone's Settings sheet does not offer it (its list keeps its rows). */
  { name: 'settings: Note list switches to title and one line and survives reload', run: async (t) => {
    const seed = seedState();
    seed.notes[2].html = '<p>' + 'A preview long enough to fill a line of the index and more, '.repeat(3) + '</p>';   // d3
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const rowsGeo = () => page.evaluate(() => ({ s: window.__noetApp.state.indexRows, mode: document.querySelector('.dk-list').getAttribute('data-rows'),
      rows: Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => { const k = r.children, sb = k[1].getBoundingClientRect(), tb = k[0].getBoundingClientRect(), lh = parseFloat(getComputedStyle(k[1]).lineHeight);
        return { id: r.getAttribute('data-tk-id'), h: sb.height, lines: Math.round(sb.height / lh), under: sb.top >= tb.bottom - 1, cut: k[1].scrollWidth > k[1].clientWidth + 1, metaH: k[2].getBoundingClientRect().height }; }) }));
    const chosen = () => page.evaluate(() => Array.from(document.querySelectorAll('.dk-set .dk-rowopt')).filter((b) => b.getAttribute('data-on') === '1' && b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-key')).join());
    const oneLine = (x) => x.rows.length === 6 && x.rows.every((r) => r.h > 0 && r.lines === 1 && r.under && r.metaH === 0);
    await openSettings(t, page);
    await t.click(page, '.dk-rowopt[data-key="line"]', 'the "Title and one line" card');
    await t.waitFor(page, () => window.__noetApp.state.indexRows === 'line' && document.querySelector('.dk-list').getAttribute('data-rows') === 'line', null, '"Title and one line" to be chosen');
    let g = await rowsGeo();
    t.expect(oneLine(g), 'every row shows ONE line of preview under its title, and no folder line (' + JSON.stringify(g.rows.map((r) => [r.id, r.lines, r.under, r.metaH])) + ')');
    t.expect(g.rows.find((r) => r.id === 'd3').cut, 'a long preview is cut at the end of its one line');
    t.expect((await chosen()) === 'line', 'the dialog marks "Title and one line" as chosen (' + (await chosen()) + ')');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'Esc to close Settings');
    await t.reload(page);
    g = await rowsGeo();
    t.expect(g.s === 'line' && g.mode === 'line' && oneLine(g), 'after a reload the index still shows the title and one line (state ' + g.s + ', data-rows ' + g.mode + ', ' + JSON.stringify(g.rows.map((r) => [r.id, r.lines])) + ')');
    await openSettings(t, page);
    t.expect((await chosen()) === 'line', 'after the reload the dialog still marks "Title and one line" (' + (await chosen()) + ')');
    /* and back to titles only, which is stored too (the reload would bring "line" back if it were not) */
    await t.click(page, '.dk-rowopt[data-key="title"]', 'the "Title only" card');
    await t.waitFor(page, () => window.__noetApp.state.indexRows === 'title' && document.querySelector('.dk-list').getAttribute('data-rows') === 'title', null, '"Title only" to be chosen');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'Esc to close Settings');
    await t.reload(page);
    g = await rowsGeo();
    t.expect(g.s === 'title' && g.mode === 'title' && g.rows.every((r) => r.h === 0), 'after another reload the index is back to titles only (state ' + g.s + ', data-rows ' + g.mode + ')');
    /* the phone's sheet does not offer it */
    const phone = await t.open(PHONE);
    await openSettings(t, phone);
    const n = await phone.evaluate(() => ({ sec: document.querySelectorAll('.dk-set .dk-setlist').length, opts: document.querySelectorAll('.dk-set .dk-rowopt').length, heads: Array.from(document.querySelectorAll('.dk-set .dk-seth')).map((h) => h.textContent.trim()) }));
    t.expect(n.sec === 0 && n.opts === 0 && !n.heads.some((h) => /Note list/.test(h)), 'the phone\'s Settings sheet has no Note list section (' + JSON.stringify(n) + ')');
  } },

  /* 2026-11-15: "let's try reducing the note list font or make it configurable. It is a lot
     larger than the other fonts." A library that never chose (no indexSize saved) sets the desk
     index's titles at the sidebar rows' 13.5px (they were 15.5px) and the preview at 12.5px (was
     13px); the favicon and the star still sit on the title's first line; an unknown saved value
     reads as Medium without being rewritten; and the phone's rows keep their own sizes. */
  { name: 'index: list text is the sidebar\'s size by default', run: async (t) => {
    const seed = seedState();
    seed.notes[2].html = '<p>' + 'A preview long enough to fill a line of the index and more, '.repeat(3) + '</p>';   // d3
    seed.notes[3].favorite = true;   // d4: the star
    seed.notes[0].title = 'Desk note one with a title long enough that it wraps onto a second line of the index';
    seed.notes[0].favorite = true;   // d1: the star on a wrapped title
    seed.indexRows = 'line';         // the preview is drawn, so its size can be read
    const read = (pg) => pg.evaluate(() => {
      const side = document.querySelector('.tk-rail .dk-frow, .tk-rail .dk-row');
      return { s: window.__noetApp.state.indexSize, mode: document.querySelector('.dk-list').getAttribute('data-size'),
        side: side ? getComputedStyle(side).fontSize : '',
        rows: Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => {
          const ti = r.children[0], tcs = getComputedStyle(ti), star = ti.querySelector('.dk-rowstar'), tb = ti.getBoundingClientRect(), sb = star && star.getBoundingClientRect();
          return { id: r.getAttribute('data-tk-id'), ts: tcs.fontSize, ss: getComputedStyle(r.children[1]).fontSize, lh: parseFloat(tcs.lineHeight),
            star: sb ? { t: sb.top - tb.top, b: sb.bottom - tb.top, h: sb.height } : null };
        }) };
    });
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const g = await read(page);
    t.expect(g.s === 'medium' && g.mode === 'medium', 'a library that never chose a size reads as Medium (state ' + g.s + ', data-size ' + g.mode + ')');
    t.expect(g.side === '13.5px', 'the sidebar rows are 13.5px (' + g.side + ')');
    t.expect(g.rows.length === 6 && g.rows.every((r) => r.ts === '13.5px'), 'every title is 13.5px, the sidebar\'s size, not the old 15.5px (' + g.rows.map((r) => r.id + ':' + r.ts).join(' ') + ')');
    t.expect(g.rows.every((r) => r.ss === '12.5px'), 'every preview is 12.5px, not the old 13px (' + g.rows.map((r) => r.id + ':' + r.ss).join(' ') + ')');
    for (const id of ['d1', 'd4']) {
      const r = g.rows.find((x) => x.id === id);
      t.expect(r && r.star && r.star.h >= 8 && r.star.t >= 0 && r.star.b <= r.lh + 0.5, 'row ' + id + '\'s star sits inside the title\'s first line (' + JSON.stringify(r && r.star) + ', line ' + (r && r.lh) + ')');
    }
    /* a value this build does not know reads as Medium and is left as it was */
    const odd = seedState(); odd.indexSize = 'huge';
    const p2 = await t.open(Object.assign({}, DESK, { seed: odd }));
    const u = await read(p2);
    t.expect(u.s === 'huge' && u.mode === 'medium' && u.rows.every((r) => r.ts === '13.5px'), 'an unknown saved size reads as Medium and is not rewritten (state ' + u.s + ', data-size ' + u.mode + ', ' + u.rows[0].ts + ')');
    /* the phone's list keeps its own sizes whatever the desk chose */
    const big = seedState(); big.indexSize = 'large';
    const phone = await t.open(Object.assign({}, PHONE, { seed: big }));
    const ph = await phone.evaluate(() => { const r = document.querySelector('.tk-listitem[data-tk-id="d1"]'); return { ts: getComputedStyle(r.children[0]).fontSize, ss: getComputedStyle(r.children[1]).fontSize }; });
    t.expect(ph.ts === '16.5px' && ph.ss === '14px', 'the phone\'s rows keep their 16.5px title and 14px preview with Large saved (' + JSON.stringify(ph) + ')');
  } },

  /* Settings › Note list › Text size: Small / Medium / Large set the desk index's title and preview
     sizes, each survives a reload, and the dialog marks the one in force. The cards' "Aa" step up
     with the sizes. The phone's sheet does not offer it. */
  { name: 'settings: Note list text size changes the rows and survives reload', run: async (t) => {
    const seed = seedState();
    seed.indexRows = 'line';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const sizes = () => page.evaluate(() => ({ s: window.__noetApp.state.indexSize, mode: document.querySelector('.dk-list').getAttribute('data-size'),
      ts: Array.from(new Set(Array.from(document.querySelectorAll('.tk-listitem .tk-rowtitle')).map((e) => getComputedStyle(e).fontSize))).join(),
      ss: Array.from(new Set(Array.from(document.querySelectorAll('.tk-listitem .tk-rowsnip')).map((e) => getComputedStyle(e).fontSize))).join(),
      h: document.querySelector('.tk-listitem[data-tk-id="d2"]').getBoundingClientRect().height }));
    const cards = () => page.evaluate(() => Array.from(document.querySelectorAll('.dk-set .dk-lsize')).map((b) => [b.getAttribute('data-key'), b.getAttribute('data-on'), b.getAttribute('aria-pressed'), b.textContent.replace('Aa', '').trim(), parseFloat(getComputedStyle(b.querySelector('.dk-lsizeaa')).fontSize)]));
    const closeAndReload = async () => {
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'Esc to close Settings');
      await t.reload(page);
    };
    const med = await sizes();
    t.expect(med.ts === '13.5px' && med.ss === '12.5px', 'Medium to start: 13.5px titles, 12.5px previews (' + med.ts + ' / ' + med.ss + ')');
    await openSettings(t, page);
    let c = await cards();
    t.expect(JSON.stringify(c.map((x) => x.slice(0, 4))) === JSON.stringify([['small', '0', 'false', 'Small'], ['medium', '1', 'true', 'Medium'], ['large', '0', 'false', 'Large']]), 'Settings › Note list offers Small, Medium (chosen) and Large (' + JSON.stringify(c) + ')');
    t.expect(c.length === 3 && c[0][4] < c[1][4] && c[1][4] < c[2][4], 'each card\'s "Aa" is bigger than the one before (' + c.map((x) => x[4]).join(' < ') + ')');
    /* Small */
    await t.click(page, '.dk-lsize[data-key="small"]', 'the Small card');
    await t.waitFor(page, () => window.__noetApp.state.indexSize === 'small' && document.querySelector('.dk-list').getAttribute('data-size') === 'small', null, 'Small to be chosen');
    let g = await sizes();
    t.expect(g.ts === '12.5px' && g.ss === '12px' && g.h < med.h, 'Small: 12.5px titles, 12px previews, a shorter row (' + g.ts + ' / ' + g.ss + ', row ' + g.h + ' < ' + med.h + ')');
    await closeAndReload();
    g = await sizes();
    t.expect(g.s === 'small' && g.mode === 'small' && g.ts === '12.5px' && g.ss === '12px', 'after a reload the index is still Small (state ' + g.s + ', data-size ' + g.mode + ', ' + g.ts + ' / ' + g.ss + ')');
    await openSettings(t, page);
    c = await cards();
    t.expect(c.filter((x) => x[1] === '1' && x[2] === 'true').map((x) => x[0]).join() === 'small', 'after the reload the dialog marks Small (' + JSON.stringify(c) + ')');
    /* Large: the size the list had before */
    await t.click(page, '.dk-lsize[data-key="large"]', 'the Large card');
    await t.waitFor(page, () => window.__noetApp.state.indexSize === 'large' && document.querySelector('.dk-list').getAttribute('data-size') === 'large', null, 'Large to be chosen');
    await closeAndReload();
    g = await sizes();
    t.expect(g.s === 'large' && g.mode === 'large' && g.ts === '15.5px' && g.ss === '13px' && g.h > med.h, 'after a reload the index is Large: 15.5px titles, 13px previews, a taller row (state ' + g.s + ', ' + g.ts + ' / ' + g.ss + ', row ' + g.h + ')');
    /* the phone's sheet does not offer it */
    const phone = await t.open(PHONE);
    await openSettings(t, phone);
    const n = await phone.evaluate(() => document.querySelectorAll('.dk-set .dk-lsize').length);
    t.expect(n === 0, 'the phone\'s Settings sheet has no text size cards (' + n + ')');
  } },

  { name: 'theme: accent restored per theme after reload', run: async (t) => {
    const page = await t.open(DESK);
    const accentNow = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    await openSettings(t, page);
    await t.click(page, '.dk-accsw[data-key="peach"]', 'Peach under Mocha');
    await t.waitFor(page, () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#fab387', null, 'Mocha peach');
    await t.click(page, '.dk-themecard[data-key="honey"]', 'the Honey card');
    await t.waitFor(page, () => window.__noetApp.state.flavor === 'honey', null, 'Honey');
    t.expect((await accentNow()) === '#EBA21A', 'Honey does not offer peach: it opens in its own Honey yellow (' + (await accentNow()) + ')');
    await t.click(page, '.dk-accsw[data-key="red"]', 'Coral under Honey');
    await t.waitFor(page, () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#E0553A', null, 'Honey coral');
    await page.keyboard.press('Escape');
    await t.reload(page);
    t.expect((await accentNow()) === '#E0553A', 'after the reload Honey is still coral (' + (await accentNow()) + ')');
    await openSettings(t, page);
    /* back and forth: each theme comes back in its own accent */
    await t.click(page, '.dk-themecard[data-key="mocha"]', 'the Mocha card');
    await t.waitFor(page, () => window.__noetApp.state.flavor === 'mocha', null, 'Mocha');
    const m = await page.evaluate(setGeo);
    t.expect(m.vars.accent === '#fab387' && JSON.stringify(m.accent) === '["peach"]' && m.accentName === 'Peach', 'Mocha comes back in peach, not the coral picked last under Honey (' + JSON.stringify([m.vars.accent, m.accent, m.accentName]) + ')');
    await t.click(page, '.dk-themecard[data-key="honey"]', 'the Honey card again');
    await t.waitFor(page, () => window.__noetApp.state.flavor === 'honey', null, 'Honey again');
    const h = await page.evaluate(setGeo);
    t.expect(h.vars.accent === '#E0553A' && JSON.stringify(h.accent) === '["red"]' && h.accentName === 'Coral', 'Honey comes back in coral (' + JSON.stringify([h.vars.accent, h.accent, h.accentName]) + ')');
    t.expect(JSON.stringify(h.state.accentBy) === JSON.stringify({ mocha: 'peach', honey: 'red' }) && h.state.accent === 'red', 'accentBy holds one accent per theme picked (' + JSON.stringify(h.state) + ')');
  } },

  { name: 'settings: slider moves text size', run: async (t) => {
    const page = await t.open(DESK);
    await openSettings(t, page);
    const read = () => page.evaluate(() => ({ size: window.__noetApp.state.size, val: document.querySelector('.dk-range').value, label: document.querySelector('.dk-sizeval').textContent.trim(),
      edsize: getComputedStyle(document.documentElement).getPropertyValue('--edsize').trim(), prev: getComputedStyle(document.querySelector('.dk-prevbody')).fontSize }));
    const r = await t.box(page, '.dk-range', 'the text size slider');
    const type = await page.evaluate(() => document.querySelector('.dk-range').type);
    t.expect(type === 'range', 'the text size control is a real <input type="range"> (' + type + ')');
    /* a real mouse drag of the thumb (it sits at the middle step, 17px) to the right end */
    const y = r.y + r.height / 2;
    await page.mouse.move(r.x + r.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width * 0.75, y, { steps: 5 });
    await page.mouse.move(r.x + r.width - 2, y, { steps: 5 });
    await page.mouse.up();
    let g = await t.waitFor(page, () => window.__noetApp.state.size === 4 ? true : false, null, 'a drag to the right end to reach the largest size').then(read);
    t.expect(g.val === '4' && g.label === '21px' && g.edsize === '21px' && g.prev === '21px', 'dragged to the end: 21px in the state, the label, --edsize and the preview (' + JSON.stringify(g) + ')');
    /* a click near the left end jumps there */
    await page.mouse.click(r.x + 3, y);
    g = await t.waitFor(page, () => window.__noetApp.state.size === 0 ? true : false, null, 'a click at the left end to reach the smallest size').then(read);
    t.expect(g.val === '0' && g.label === '15px' && g.edsize === '15px' && g.prev === '15px', 'clicked at the start: 15px everywhere (' + JSON.stringify(g) + ')');
    /* the keyboard: the slider has the focus now; → steps it */
    const focused = await page.evaluate(() => document.activeElement === document.querySelector('.dk-range'));
    if (!focused) await page.focus('.dk-range');
    await page.keyboard.press('ArrowRight');
    g = await t.waitFor(page, () => window.__noetApp.state.size === 1 ? true : false, null, '→ to step the slider to 16px').then(read);
    t.expect(g.val === '1' && g.label === '16px' && g.edsize === '16px', '→ steps one size up (' + JSON.stringify(g) + ')');
    /* and it is saved */
    await page.keyboard.press('Escape');
    await t.reload(page);
    t.expect((await page.evaluate(() => window.__noetApp.state.size)) === 1, 'the slider\'s size survives a reload');
  } },

  { name: 'settings: theme cards are the real palettes', run: async (t) => {
    /* each card's window is ITS theme's own rail, index and sheet, and the accent it opens in —
       typed out here from the palettes (Catppuccin, noet's Letterpress, the Honey mockup), not read
       from noet-theme.js. Mocha + peach is in force, so every Catppuccin card shows its peach;
       Letterpress opens in its steel blue, Honey in its own yellow (it has no peach). */
    const WANT = {
      latte: { rail: [220, 224, 232], index: [230, 233, 239], sheet: [239, 241, 245], accent: [254, 100, 11] },
      frappe: { rail: [35, 38, 52], index: [41, 44, 60], sheet: [48, 52, 70], accent: [239, 159, 118] },
      macchiato: { rail: [24, 25, 38], index: [30, 32, 48], sheet: [36, 39, 58], accent: [245, 169, 127] },
      mocha: { rail: [17, 17, 27], index: [24, 24, 37], sheet: [30, 30, 46], accent: [250, 179, 135] },
      arctic: { rail: [18, 18, 18], index: [240, 240, 240], sheet: [255, 255, 255], accent: [74, 127, 181] },
      honey: { rail: [242, 239, 232], index: [247, 245, 240], sheet: [253, 252, 249], accent: [235, 162, 26] }
    };
    const seed = seedState(); seed.accent = 'peach';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    await openSettings(t, page);
    await page.mouse.move(5, 5);   // no card is hovered (a hovered card grows a ring)
    const geo = await page.evaluate(() => Array.from(document.querySelectorAll('.dk-themecard')).map((c) => {
      const th = c.querySelector('.dk-thumb').getBoundingClientRect(), link = c.querySelector('.dk-tl-link').getBoundingClientRect(), ck = c.querySelector('.dk-thumbcheck').getBoundingClientRect();
      return { key: c.getAttribute('data-key'), name: c.textContent.trim(), on: c.getAttribute('data-on'), x: th.x, y: th.y, w: th.width, h: th.height,
        link: { x: link.x + link.width / 2, y: link.y + link.height / 2 }, check: { x: ck.x, y: ck.y, w: ck.width, h: ck.height } };
    }));
    t.expect(geo.map((c) => c.key).join(',') === 'latte,frappe,macchiato,mocha,arctic,honey' && geo.map((c) => c.name).join(',') === 'Latte,Frappé,Macchiato,Mocha,Letterpress,Honey', 'six cards, every theme the app has (' + geo.map((c) => c.name).join(',') + ')');
    const png = readPng(await page.screenshot()), vw = await page.evaluate(() => innerWidth), k = png.w / vw;
    const px = (x, y) => png.at(Math.floor(x * k), Math.floor(y * k));
    const dist = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    const got = {};
    for (const c of geo) {
      const by = c.y + c.h - 14;   // under the window's "lines", inside its corners
      got[c.key] = { rail: px(c.x + 4, by), index: px(c.x + c.w * 0.17 + 5, by), sheet: px(c.x + c.w - 12, by), accent: px(c.link.x, c.link.y) };
    }
    console.log('  [' + t.engine + '] theme cards sRGB: ' + Object.keys(got).map((kk) => kk + ' ' + ['rail', 'index', 'sheet', 'accent'].map((p) => got[kk][p].join(',')).join(' / ')).join(' · '));
    const off = [];
    for (const kk of Object.keys(WANT)) for (const part of ['rail', 'index', 'sheet', 'accent']) {
      if (!got[kk] || dist(got[kk][part], WANT[kk][part]) > 2) off.push(kk + ' ' + part + ' painted rgb(' + (got[kk] ? got[kk][part] : '?') + '), its palette is rgb(' + WANT[kk][part] + ')');
    }
    t.expect(off.length === 0, 'every card paints its own theme\'s colours: ' + off.join('; '));
    /* the chosen card (Mocha): ringed in the swatch-ring colour (Mocha: the accent) past a 2px gap of
       the dialog's paper, and ticked; no other card carries a tick */
    const mo = geo.find((c) => c.key === 'mocha');
    const ring = px(mo.x - 3, mo.y + mo.h / 2), gap = px(mo.x - 1, mo.y + mo.h / 2);
    t.expect(dist(ring, [250, 179, 135]) <= 2 && dist(gap, [30, 30, 46]) <= 2, 'the chosen card is ringed in peach past a gap of the paper (ring rgb(' + ring + '), gap rgb(' + gap + '))');
    t.expect(geo.filter((c) => c.check.w > 0).map((c) => c.key).join(',') === 'mocha' && painted(png, mo.check, k) > 20, 'only the chosen card is ticked, and its tick paints (' + painted(png, mo.check, k) + ' px)');
  } },

  { name: 'settings: notes-live map follows the copy', run: async (t, run) => {
    /* ---- the local copy, no relay: the mockups' own wording is true here ---- */
    const local = await t.open(DESK);
    await t.waitFor(local, () => window.__noetExtras.status().store.mode === 'idb' && /^6 notes · [\d,]+ (KB|B)$/.test(((document.querySelector('.dk-ledger .dk-led-main') || {}).textContent || '').replace(/\s+/g, ' ').trim()), null, 'the store to open and the size to be known');
    await openSettings(t, local);
    const a = await local.evaluate(liveGeo);
    t.expect(a.copy === 'local' && a.sub === 'Nothing leaves this browser unless you send it somewhere.', 'local copy: "Nothing leaves this browser unless you send it somewhere." (' + JSON.stringify([a.copy, a.sub]) + ')');
    t.expect(a.n1.on === '1' && a.n1.title === 'This browser' && /^6 notes · [\d,]+ (KB|B)$/.test(a.n1.main) && a.n1.sub === 'Local storage, available with no connection', 'node 1 is this browser, tinted, with the library\'s count and size (' + JSON.stringify(a.n1) + ')');
    t.expect(a.n3.on === '0' && a.n3.main === '' && /^Nothing travels yet/.test(a.n3.sub) && a.n3.link === 'Clipboard & cloud sign-in…', 'node 3: no relay, no cloud, so nothing travels — the mockup\'s "Only the Clipboard note travels" is not claimed (' + JSON.stringify(a.n3) + ')');
    t.expect(/^6 notes · .* stored on this device$/.test(a.summary) && /Install the app from your browser/.test(a.foot) && !/Only the Clipboard/.test(a.all), 'the summary and the footnote are the local copy\'s (' + JSON.stringify([a.summary, a.foot]) + ')');
    await local.close();

    /* ---- a copy that can sync: a throwaway local service (never server), switched on and off through
       Settings' own link to the sync panel, the dialog open under it the whole time ---- */
    let svc;
    try { svc = await startService({ env: { ALLOWED_ORIGINS: origin } }); }
    catch (e) { web.close(); die('the local test service could not start (' + String(e.message).split('\n')[0] + ')'); }
    cloudSvc = { url: svc.url, token: TOK_A };
    try {
      const page = await t.open(DESK);
      await t.waitFor(page, () => window.__noetExtras.status().store.mode === 'idb' && window.__noetExtras.status().cloud.signedIn, null, 'the store to open, signed in with the test token');
      await openSettings(t, page);
      const b = await page.evaluate(liveGeo);
      t.expect(b.copy === 'local' && b.n3.sub === 'Signed in, but sync is off here: nothing travels yet' && b.n3.on === '0', 'signed in with sync off: still a local copy, and node 3 says sync is off (' + JSON.stringify(b.n3) + ')');
      const toggle = async (label) => {
        await t.click(page, '.dk-node-away .dk-setlink', 'node 3\'s "Clipboard & cloud sign-in…"');
        await t.waitFor(page, (l) => { const b2 = document.getElementById('__x-ctoggle'); return !!b2 && b2.offsetParent !== null && b2.textContent === l; }, label, 'the sync panel\'s "' + label + '" button');
        await t.click(page, '#__x-ctoggle', 'the "' + label + '" button');
        await t.waitFor(page, (l) => { const b2 = document.getElementById('__x-ctoggle'); return !!b2 && b2.textContent !== l; }, label, 'the panel to flip its button');
        await page.keyboard.press('Escape');
        await t.waitFor(page, () => !document.getElementById('__x-panel') && window.__noetApp.state.settingsOpen === true, null, 'Esc to close the panel, Settings still open under it');
      };
      await toggle('Sync all notes');
      const c = await t.waitFor(page, () => { const g = window.__liveGeo(); return g.copy === 'cloud' && g.line === 'up to date' && g.n3.sub === g.line ? g : false; }, null, 'the band to follow the cloud copy ("up to date" from the engine)', 20000);
      t.expect(c.sub === 'Every note syncs to your server.' && c.n3.on === '1' && c.n3.main === 'Syncs to your server' && c.n3.tone === 'ok', 'cloud copy: every note syncs, node 3 is tinted and carries the engine\'s line verbatim (' + JSON.stringify([c.sub, c.n3]) + ')');
      t.expect(c.n1.sub === 'A full copy, available with no connection' && /on this device · syncs to your server$/.test(c.summary), 'cloud copy: node 1 and the summary say this is a synced copy (' + JSON.stringify([c.n1.sub, c.summary]) + ')');
      t.expect(!/Nothing leaves this browser|Install the app from your browser|Only the Clipboard note travels|Local storage, available/.test(c.all), 'cloud copy: none of the local copy\'s (mockup) lines is shown — "' + c.all.trim().slice(0, 300) + '"');
      await toggle('Pause cloud sync');
      const d = await t.waitFor(page, () => { const g = window.__liveGeo(); return g.copy === 'local' && g.sub === 'Nothing leaves this browser unless you send it somewhere.' ? g : false; }, null, 'sync paused: the band to say the local copy\'s words again', 8000);
      t.expect(d.n3.on === '0' && d.n3.main === '', 'sync paused: node 3 is plain again (' + JSON.stringify(d.n3) + ')');
      await page.close();
    } finally {
      cloudSvc = null;
      await svc.stop().catch(() => {});
    }
  } },

  { name: 'settings: Nunito typeface is bundled, applies and persists', run: async (t) => {
    /* the owner 2026-10-03: Nunito as an editor face. It ships as the app's own woff2 (no Google
       fetch), so the check is that the CSS-declared face actually LOADS from the bundle, the
       editor uses it, and the choice survives a reload. */
    const page = await t.open(DESK);
    await openSettings(t, page);
    await t.click(page, '.dk-face[data-key="nunito"]', 'the Nunito typeface card');
    await t.waitFor(page, () => window.__noetApp.state.font === 'nunito', null, 'Nunito to become the editor face');
    const got = await page.evaluate(async () => {
      const faces = await document.fonts.load('400 16px Nunito').catch((e) => 'error: ' + e);
      const ed = document.querySelector('#ed');
      return { loaded: Array.isArray(faces) ? faces.map((f) => f.family + ':' + f.status) : String(faces),
        card: getComputedStyle(document.querySelector('.dk-face[data-key="nunito"] .dk-faceaa')).fontFamily,
        ed: ed ? getComputedStyle(ed).fontFamily : '' };
    });
    t.expect(Array.isArray(got.loaded) && got.loaded.length > 0 && got.loaded.every((x) => /^"?Nunito"?:loaded$/.test(x)), 'the bundled Nunito woff2 loads (' + JSON.stringify(got.loaded) + ')');
    t.expect(/^'?"?Nunito/.test(got.ed) && /^'?"?Nunito/.test(got.card), 'the editor and its card render in Nunito (' + JSON.stringify(got) + ')');
    await t.reload(page);
    await t.waitFor(page, () => window.__noetApp && window.__noetApp.state.font === 'nunito', null, 'Nunito to survive a reload');
  } },

  { name: 'settings: every old setting is reachable', run: async (t) => {
    /* the old dialog's inventory (Notes.dc.html before phase 6: header storage line, ×, six theme
       cards, accents, typeface, text size A− / A+, line width, Import, Export all, Export this note,
       Attach file…, Attachments & backups…, Clipboard & cloud sign-in…, the offline line) plus AI
       cleanup's keys, walked with real clicks */
    const page = await t.open(DESK);
    await openSettings(t, page);
    const inv = await page.evaluate(() => { const d = document.querySelector('.dk-set'), n = (s) => d.querySelectorAll(s).length, q = (s) => (d.querySelector(s) || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim();
      return { summary: q('.dk-setsum'), themes: n('.dk-themecard'), accents: n('.dk-accsw'), faces: n('.dk-face'), widths: n('.dk-width'), range: n('input.dk-range'), down: n('.dk-sizedown'), up: n('.dk-sizeup'), foot: q('.dk-livefoot'),
        acts: Array.from(d.querySelectorAll('.dk-act .dk-acttitle')).map((e) => e.textContent.trim()), links: Array.from(d.querySelectorAll('.dk-setlink')).map((e) => e.textContent.replace(/\s+/g, ' ').trim()) }; });
    t.expect(/^6 notes · .* stored on this device$/.test(inv.summary) && inv.themes === 6 && inv.accents === 9 && inv.faces === 5 && inv.widths === 3 && inv.range === 1 && inv.down === 1 && inv.up === 1 && /local storage/.test(inv.foot),
      'the appearance controls and the storage lines are all there (' + JSON.stringify(inv) + ')');
    t.expect(JSON.stringify(inv.acts) === '["Import .md or .zip","Export all (.zip)","Export this note (.md)","Attach file…"]', 'the four action cards (' + JSON.stringify(inv.acts) + ')');
    t.expect(JSON.stringify(inv.links) === '["AI cleanup settings…","Attachments & backups…","Restore…","Clipboard & cloud sign-in…","Sync…"]', 'the links to the panels (' + JSON.stringify(inv.links) + ')');
    /* each appearance control, one real click */
    for (const [sel, test] of [['.dk-themecard[data-key="latte"]', () => window.__noetApp.state.flavor === 'latte'], ['.dk-accsw[data-key="blue"]', () => window.__noetApp.state.accent === 'blue'],
      ['.dk-face[data-key="sans"]', () => window.__noetApp.state.font === 'sans'], ['.dk-sizedown', () => window.__noetApp.state.size === 1], ['.dk-width[data-key="narrow"]', () => window.__noetApp.state.width === 'narrow']]) {
      await t.click(page, sel, sel);
      await t.waitFor(page, test, null, sel + ' to take effect');
    }
    /* Import: the app's own file input (.md, .zip) through the real file chooser */
    let [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-act[data-act="import"]', 'Import .md or .zip')]);
    const acc = await ch.element().getAttribute('accept');
    t.expect(acc === '.md,.markdown,.txt,.zip', 'Import opens the file chooser for .md / .zip (accept "' + acc + '")');
    t.expect(ch.isMultiple(), 'the Import chooser takes several files at once (a bare `multiple` reaches React as "" = false)');
    /* Export all, Export this note: real files. Chromium asks where to save Export all with a system
       dialog a script cannot answer, so a stand-in file takes what the app writes; WebKit downloads. */
    if (await page.evaluate(() => !!window.showSaveFilePicker)) {
      await page.evaluate(() => {
        window.__saved = { parts: [], name: '', closed: false };
        window.showSaveFilePicker = async ({ suggestedName }) => { window.__saved.name = suggestedName; return { name: suggestedName, createWritable: async () => ({
          write: async (p) => { window.__saved.parts.push(p); }, close: async () => { window.__saved.closed = true; }, abort: async () => {} }) }; };
      });
      await t.click(page, '.dk-act[data-act="exportall"]', 'Export all (.zip)');
      await t.waitFor(page, () => window.__saved.closed, null, 'Export all to finish writing');
      const all = await page.evaluate(async () => ({ name: window.__saved.name, head: await new Blob(window.__saved.parts).slice(0, 2).text() }));
      t.expect(/^notes-\d{4}-\d{2}-\d{2}\.zip$/.test(all.name) && all.head === 'PK', 'Export all saves the zip (' + all.name + ', starts "' + all.head + '")');
    } else {
      const [dlAll] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), t.click(page, '.dk-act[data-act="exportall"]', 'Export all (.zip)')]);
      t.expect(/^notes-\d{4}-\d{2}-\d{2}\.zip$/.test(dlAll.suggestedFilename()), 'Export all downloads the zip (' + dlAll.suggestedFilename() + ')');
    }
    const [dlOne] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), t.click(page, '.dk-act[data-act="exportone"]', 'Export this note (.md)')]);
    t.expect(/^desk-note-one\.md$/i.test(dlOne.suggestedFilename()), 'Export this note downloads the open note (' + dlOne.suggestedFilename() + ')');
    /* Attach file…: the extras layer's chooser, for the open note */
    [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-act[data-act="attach"]', 'Attach file…')]);
    const attId = await ch.element().getAttribute('id');
    t.expect(attId === '__x-file', 'Attach file… opens the attachments chooser (#' + attId + ')');
    /* the three panels, each over the dialog, each closed by Esc back into it */
    const panel = async (sel, label, wantIds, wantText) => {
      await t.click(page, sel, label);
      const p = await t.waitFor(page, (ids) => { const pp = document.getElementById('__x-panel'); if (!pp) return false; return { text: pp.textContent, ids: ids.filter((i) => !!pp.querySelector('#' + i)) }; }, wantIds, label + ' to open its panel');
      t.expect(p.ids.length === wantIds.length && wantText.test(p.text), label + ' opens its panel with ' + wantIds.join(', ') + ' (found ' + p.ids.join(', ') + '; "' + p.text.slice(0, 80) + '")');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.getElementById('__x-panel') && window.__noetApp.state.settingsOpen === true, null, 'Esc to close the ' + label + ' panel back to Settings');
    };
    await panel('.dk-node-folder .dk-setlink', 'Attachments & backups…', ['__x-fstat', '__x-fstore', '__x-fpick', '__x-fbk'], /Attachments & backups/);
    await panel('.dk-node-away .dk-setlink', 'Clipboard & cloud sign-in…', ['__x-tok', '__x-pass', '__x-stest', '__x-sclear', '__x-cstat', '__x-csign', '__x-ctoggle'], /Clipboard sync[\s\S]*Cloud sync/);
    await panel('.dk-setai .dk-setlink', 'AI cleanup settings…', ['__x-aiproxykey', '__x-aikey', '__x-aitest', '__x-bravekey', '__x-bravetest'], /AI cleanup/);
    /* and the close button */
    await t.click(page, '.dk-setclose', 'the close button');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen && !document.querySelector('.dk-set'), null, 'the close button to close Settings');
  } },

  { name: 'settings: Import takes two .md files at once', run: async (t) => {
    /* two Markdown files picked TOGETHER in the real chooser become two notes, listed and still
       there after a reload. Until 2026-09-30 the input's bare `multiple` reached React as "" (false):
       the chooser took one file, and setFiles of two throws "Non-multiple file input…" */
    const page = await t.open(DESK);
    const before = await page.evaluate(() => window.__noetApp.state.notes.length);
    await openSettings(t, page);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-desk-import-'));
    const files = [['import-alpha.md', '# Import alpha\n\nALPHA-import-marker\n'], ['import-beta.md', '# Import beta\n\nBETA-import-marker\n']]
      .map(([name, body]) => { const f = path.join(dir, name); writeFileSync(f, body); return f; });
    const imported = () => window.__noetApp.state.notes.filter((x) => /^Import (alpha|beta)$/.test(x.title)).map((x) => ({ title: x.title, alpha: x.html.includes('ALPHA-import-marker'), beta: x.html.includes('BETA-import-marker') })).sort((a, b) => a.title < b.title ? -1 : 1);
    const want = '[{"title":"Import alpha","alpha":true,"beta":false},{"title":"Import beta","alpha":false,"beta":true}]';
    try {
      const [ch] = await Promise.all([page.waitForEvent('filechooser', { timeout: 8000 }), t.click(page, '.dk-act[data-act="import"]', 'Import .md or .zip')]);
      await ch.setFiles(files);
      await t.waitFor(page, () => !window.__noetApp.state.settingsOpen && window.__noetApp.state.notes.some((x) => /^Import /.test(x.title)), null, 'the import to land and close Settings');
      const got = await page.evaluate(`(${imported})()`), count = await page.evaluate(() => window.__noetApp.state.notes.length);
      t.expect(JSON.stringify(got) === want && count === before + 2, 'both chosen files became notes, each with its own body (' + JSON.stringify(got) + '; ' + before + ' → ' + count + ' notes)');
      await t.waitFor(page, () => { const r = Array.from(document.querySelectorAll('.tk-listitem')).map((e) => e.textContent); return r.some((x) => x.includes('Import alpha')) && r.some((x) => x.includes('Import beta')); }, null, 'both imported notes to be listed in the index');
      await t.reload(page);
      const kept = await page.evaluate(`(${imported})()`);
      t.expect(JSON.stringify(kept) === want, 'both imported notes survive a reload (' + JSON.stringify(kept) + ')');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },

  { name: 'settings: Esc, close and scrim close it; focus is trapped and returns', run: async (t) => {
    const page = await t.open(DESK);
    await openSettings(t, page);
    const where = () => page.evaluate(() => { const a = document.activeElement, d = document.querySelector('.dk-set');
      return { inDialog: !!d && d.contains(a), dialog: a === d, cls: a ? String(a.className || a.tagName) : '', id: a ? a.id : '' }; });
    let w = await where();
    t.expect(w.dialog, 'opening moves the focus to the dialog (' + JSON.stringify(w) + ')');
    /* Tab and Shift+Tab never leave it */
    const seen = new Set();
    for (let i = 0; i < 45; i++) {
      await page.keyboard.press('Tab');
      w = await where(); seen.add(w.cls);
      t.expect(w.inDialog, 'Tab ' + (i + 1) + ' stays inside the dialog (' + JSON.stringify(w) + ')');
    }
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Shift+Tab'); w = await where(); t.expect(w.inDialog, 'Shift+Tab ' + (i + 1) + ' stays inside the dialog (' + JSON.stringify(w) + ')'); }
    t.expect(seen.size >= 2, 'Tab moved between controls (' + [...seen].join(' | ') + ')');
    /* Esc closes it; the focus is back on the Settings row that opened it */
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'Esc to close Settings');
    w = await page.evaluate(() => { const a = document.activeElement; return { row: !!a && a.classList.contains('dk-settings') }; });
    t.expect(w.row, 'the focus returns to the sidebar\'s Settings row (' + JSON.stringify(w) + ')');
    /* ⌘, from the note, closed by the × button: the focus returns to the note */
    await t.click(page, page.locator('#ed p').first(), 'a paragraph of the note');
    await page.keyboard.press((await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))) ? 'Meta+Comma' : 'Control+Comma');
    await t.waitFor(page, () => { const d = document.querySelector('.dk-set'); return !!d && !d.getAnimations().some((a) => a.playState === 'running'); }, null, '⌘, to open Settings');
    await t.click(page, '.dk-setclose', 'the close button');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen && document.activeElement === document.getElementById('ed'), null, 'the × to close Settings and give the focus back to the note');
    /* the scrim closes it — but a drag that starts on the slider and ends on the scrim does not */
    await openSettings(t, page);
    const r = await t.box(page, '.dk-range', 'the slider');
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2, 6, { steps: 8 });
    await page.mouse.move(6, 6, { steps: 4 });
    await page.mouse.up();
    await sleep(200);
    t.expect((await page.evaluate(() => window.__noetApp.state.settingsOpen)) === true, 'a drag from the slider released over the scrim leaves Settings open');
    await page.mouse.click(8, 8);
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'a click on the scrim to close Settings');
    /* a panel opened from Settings is the top layer: Esc closes it alone, and the focus comes back
       to the link that opened it */
    await openSettings(t, page);
    await t.click(page, '.dk-node-folder .dk-setlink', 'Attachments & backups…');
    await t.waitFor(page, () => !!document.getElementById('__x-panel'), null, 'the storage panel to open');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'Esc to close the panel');
    await sleep(150);
    w = await page.evaluate(() => ({ open: window.__noetApp.state.settingsOpen, link: document.activeElement === document.querySelector('.dk-node-folder .dk-setlink') }));
    t.expect(w.open === true && w.link, 'Esc closed only the panel; Settings is open and the focus is on its link again (' + JSON.stringify(w) + ')');
  } },

  { name: 'settings: phone sheet at 390', run: async (t) => {
    const page = await t.open(PHONE);
    await openSettings(t, page);
    const g = await page.evaluate(() => {
      const d = document.querySelector('.dk-set'), r = d.getBoundingClientRect(), body = d.querySelector('.dk-setcols'), bcs = getComputedStyle(body);
      const L = r.left + parseFloat(bcs.paddingLeft), R = r.right - parseFloat(bcs.paddingRight);
      const left = d.querySelector('.dk-setleft').getBoundingClientRect(), right = d.querySelector('.dk-setright').getBoundingClientRect();
      const sc = d.querySelector('.dk-setbody'); const out = [], small = [];
      // every control, scrolled into view in turn (the sheet scrolls), against the card's content box (m4-settings.sh)
      for (const el of d.querySelectorAll('button, input')) {
        const b = el.getBoundingClientRect(); if (!b.width) continue;
        const name = (el.getAttribute('aria-label') || el.textContent || el.className).replace(/\s+/g, ' ').trim().slice(0, 28);
        const inHead = !!el.closest('.dk-sethead');
        if (!inHead && (b.right > R + 0.5 || b.left < L - 0.5)) out.push({ name, l: Math.round(b.left), r: Math.round(b.right) });
        if (inHead && (b.right > r.right || b.left < r.left)) out.push({ name, l: Math.round(b.left), r: Math.round(b.right) });
        if (Math.min(b.width, b.height) < 44) small.push({ name, w: Math.round(b.width), h: Math.round(b.height) });
      }
      return { box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], vw: innerWidth, vh: innerHeight, card: [Math.round(L), Math.round(R)],
        oneCol: Math.abs(left.left - right.left) < 1 && right.top >= left.bottom, cols: getComputedStyle(d.querySelector('.dk-themes')).gridTemplateColumns.split(' ').length,
        hscroll: sc.scrollWidth > sc.clientWidth + 1, vscroll: sc.scrollHeight > sc.clientHeight, out, small, drawer: document.documentElement.getAttribute('data-tk-drawer') };
    });
    t.expect(g.box[0] === 0 && g.box[1] === 0 && g.box[2] === g.vw && g.box[3] === g.vh, 'a full-height sheet: the dialog fills the screen (' + JSON.stringify(g.box) + ' in ' + g.vw + 'x' + g.vh + ')');
    t.expect(g.oneCol && g.cols === 3 && !g.hscroll && g.vscroll && g.drawer !== 'open', 'one column (the preview under the editor block), three theme cards a row, no sideways scroll, the drawer closed (' + JSON.stringify({ oneCol: g.oneCol, cols: g.cols, hscroll: g.hscroll, drawer: g.drawer }) + ')');
    t.expect(g.out.length === 0, 'no control is wider than the card (content box ' + g.card.join('–') + '): ' + JSON.stringify(g.out));
    t.expect(g.small.length === 0, 'every target is at least 44px: ' + JSON.stringify(g.small));
    /* it works by touch: a swatch, then the far end of the sheet (an action card is reachable), then × */
    await t.tap(page, '.dk-accsw[data-key="blue"]', 'the Blue swatch');
    await t.waitFor(page, () => window.__noetApp.state.accent === 'blue', null, 'a tap on Blue to choose it');
    const last = await t.box(page, '.dk-act[data-act="attach"]', 'the last action card');
    t.expect(last.y + last.height <= g.vh, 'the sheet scrolls to its last action card (' + JSON.stringify(last) + ')');
    await t.tap(page, '.dk-setclose', 'the close button');
    await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'the 44px × to close the sheet');
  } },

  { name: 'paint: settings dialog draws and takes its tokens', run: async (t) => {
    /* from PIXELS, in both looks: the dialog's paper, the band, the preview card, a chosen option
       card, the chosen swatch's ring, the tinted node — the mockups' colours typed out
       (OptionD-Settings: Mocha + peach; OptionD-Settings-Honey: Honey + honey) — and every icon in
       the dialog paints */
    const THEMES = [
      { flavor: 'mocha', accent: 'peach', paper: [30, 30, 46], band: [24, 24, 37], preview: [24, 24, 37], opt: [48, 42, 53], ring: [250, 179, 135], node: [45, 40, 52] },
      { flavor: 'honey', accent: 'yellow', paper: [253, 252, 249], band: [247, 245, 240], preview: [247, 245, 240], opt: [251, 236, 209], ring: [27, 26, 22], node: [251, 236, 209] }
    ];
    const dist = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    for (const th of THEMES) {
      const seed = seedState(); seed.flavor = th.flavor; seed.accent = th.accent;
      /* a window tall enough to show the whole dialog, so every probe below is on screen (shorter
         windows scroll the scrim). 1200 since Settings › Note list grew a Text size row (2026-11-15),
         which took the dialog past 1100. */
      const page = await t.open(Object.assign({}, DESK, { height: 1200, seed }));
      await openSettings(t, page);
      await page.mouse.move(2, 2);
      const g = await page.evaluate(() => {
        const d = document.querySelector('.dk-set'), b = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
        const pt = (s, dx, dy) => { const r = d.querySelector(s).getBoundingClientRect(); return { x: r.x + (dx < 0 ? r.width + dx : dx), y: r.y + (dy < 0 ? r.height + dy : dy) }; };
        const sw = d.querySelector('.dk-accsw[data-on="1"] .dk-swdisc').getBoundingClientRect();
        const shown = (e) => { let n = e; while (n && n !== d) { const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden') return false; n = n.parentElement; } const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const icons = Array.from(d.querySelectorAll('svg.dk-ic, .dk-nodeglyph')).filter(shown).map((e) => { const o = e.closest('button') || e.parentElement; return { n: (o.getAttribute('aria-label') || o.textContent || o.className).replace(/\s+/g, ' ').trim().slice(0, 24), box: b(e) }; });
        return { vw: innerWidth, h: d.getBoundingClientRect().bottom <= innerHeight, paper: pt('.dk-sethead', 8, 8), band: pt('.dk-setlive', 6, 6), preview: pt('.dk-preview', 16, -4),
          opt: pt('.dk-face[data-on="1"]', 12, -4), ring: { x: sw.left - 3, y: sw.top + sw.height / 2 }, node: pt('.dk-node-here', 14, 4), icons };
      });
      t.expect(g.h, th.flavor + ': the whole dialog is on screen at 1440x1200');
      const png = readPng(await page.screenshot()), k = png.w / g.vw, px = (p) => png.at(Math.floor(p.x * k), Math.floor(p.y * k));
      const got = { paper: px(g.paper), band: px(g.band), preview: px(g.preview), opt: px(g.opt), ring: px(g.ring), node: px(g.node) };
      const scan = g.icons.map((i) => ({ n: i.n, px: painted(png, i.box, k) }));
      console.log('  [' + t.engine + '] ' + th.flavor + ' settings sRGB: ' + Object.keys(got).map((x) => x + ' ' + got[x].join(',')).join(' · ') + ' · icons ' + scan.map((s) => s.px).join('/'));
      t.expect(scan.length >= 13, th.flavor + ': the dialog shows its icons (' + scan.length + ')');
      const blank = scan.filter((s) => s.px === 0);
      t.expect(blank.length === 0, th.flavor + ': every icon paints pixels — blank: ' + blank.map((s) => s.n).join(' | '));
      for (const [key, tol] of [['paper', 1], ['band', 1], ['preview', 1], ['opt', 2], ['ring', 2], ['node', 3]]) {
        t.expect(dist(got[key], th[key]) <= tol, th.flavor + ': the ' + key + ' pixel is rgb(' + th[key] + ') (painted rgb(' + got[key] + '))');
      }
      await page.close();
    }
  } },

  /* ---------------- Option D phase 7: the extras layer, the context menus, the light audit ---- */
  { name: 'panels: each extras panel opens, takes the tokens and closes', run: async (t) => {
    /* every panel opened the way the owner opens it (More, the Clipboard card, Settings' link), read from
       PIXELS in both looks: the dialog's paper, the title's ink, the primary chip; each closed a
       different way (Esc, ×, the scrim, Esc back to Settings). Then the viewer, the same. */
    const THEMES = [
      { flavor: 'mocha', accent: 'peach', paper: [30, 30, 46], text: [205, 214, 244], primary: [250, 179, 135], stage: [24, 24, 37] },
      { flavor: 'honey', accent: 'yellow', paper: [253, 252, 249], text: [27, 26, 22], primary: [27, 26, 22], stage: [232, 229, 221] }
    ];
    const dist = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    for (const th of THEMES) {
      const seed = seedState(); seed.flavor = th.flavor; seed.accent = th.accent;
      seed.notes[0].attachments = [{ id: 'pa1', name: 'Quarterly plan.pdf', type: 'application/pdf', size: 482113, added: Date.now(), local: false }];
      const page = await t.open(Object.assign({}, DESK, { seed }));
      const more = async (label) => {
        await t.click(page, '.dk-morebtn', 'the ⋯ More button');
        await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="more"]'), null, 'More to open');
        await t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: label }).first(), 'More › ' + label);
      };
      const settled = () => t.waitFor(page, () => { const c = document.querySelector('#__x-panel .card'); return !!c && !c.getAnimations().some((a) => a.playState === 'running'); }, null, 'the panel to open and settle');
      /* the panel's paper, its title's ink and its primary chip, from a screenshot */
      const paint = async (name) => {
        await page.mouse.move(2, 2);
        const g = await page.evaluate(() => {
          const c = document.querySelector('#__x-panel .card'), r = c.getBoundingClientRect(), h = c.querySelector('h3').getBoundingClientRect(), p = c.querySelector('button.b.p');
          const pr = p ? p.getBoundingClientRect() : null, cs = getComputedStyle(c);
          return { vw: innerWidth, paper: { x: r.left + 12, y: r.top + r.height * 0.45 }, h3: { x: h.left, y: h.top, w: Math.min(h.width, 160), h: h.height },
            primary: pr ? { x: pr.left + 5, y: pr.top + pr.height / 2 } : null, font: getComputedStyle(c.querySelector('h3')).fontFamily, radius: cs.borderTopLeftRadius,
            ids: Array.from(c.querySelectorAll('[id^="__x-"]')).map((e) => e.id) };
        });
        const png = readPng(await page.screenshot()), k = png.w / g.vw, px = (p) => png.at(Math.floor(p.x * k), Math.floor(p.y * k));
        /* a tall panel scrolls inside its card: bring the chip into view before sampling it */
        const at = await page.evaluate(() => { const c = document.querySelector('#__x-panel .card'), p = c.querySelector('button.b.p'); if (!p) return null; const top = c.scrollTop; p.scrollIntoView({ block: 'center' }); const r = p.getBoundingClientRect(); return { top, x: r.left + 5, y: r.top + r.height / 2 }; });
        const shot = at ? readPng(await page.screenshot()) : null;
        if (at) await page.evaluate((top) => { document.querySelector('#__x-panel .card').scrollTop = top; }, at.top);
        const paper = px(g.paper);
        let ink = paper, best = -1;   // the title pixel furthest from the paper: its ink
        for (let y = Math.floor(g.h3.y * k); y < (g.h3.y + g.h3.h) * k; y++) for (let x = Math.floor(g.h3.x * k); x < (g.h3.x + g.h3.w) * k; x++) { const p = png.at(x, y), d = dist(p, paper); if (d > best) { best = d; ink = p; } }
        const prim = at ? shot.at(Math.floor(at.x * k), Math.floor(at.y * k)) : null;
        console.log('  [' + t.engine + '] ' + th.flavor + ' panel ' + name + ' sRGB: paper ' + paper.join(',') + ' · title ' + ink.join(',') + (prim ? ' · primary ' + prim.join(',') : ''));
        t.expect(dist(paper, th.paper) <= 1, th.flavor + ' ' + name + ': the panel is the dialog\'s paper rgb(' + th.paper + ') (painted rgb(' + paper + '))');
        t.expect(dist(ink, th.text) <= 6, th.flavor + ' ' + name + ': the title is set in the text ink rgb(' + th.text + ') (darkest rgb(' + ink + '))');
        t.expect(/Iowan|Charter|Georgia|serif/.test(g.font) && g.radius === '18px', th.flavor + ' ' + name + ': a serif head on an 18px dialog (' + g.font.slice(0, 30) + ', ' + g.radius + ')');
        if (prim) t.expect(dist(prim, th.primary) <= 2, th.flavor + ' ' + name + ': the primary chip is rgb(' + th.primary + ') (painted rgb(' + prim + '))');
        return g;
      };
      /* attachments: More › Attachments…, closed by Esc */
      await more('Attachments…'); await settled();
      let g = await paint('atts');
      t.expect(g.ids.includes('__x-aadd') && g.primary, 'atts: Attach files… is the primary chip (' + g.ids.join(',') + ')');
      t.expect(await page.evaluate(() => document.querySelectorAll('#__x-panel .att').length === 1 && !!document.querySelector('#__x-panel .att button[data-k="keep"]')), 'atts: the relay file is a row with keep and ×');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'Esc to close the attachments panel');
      /* AI cleanup: More › AI cleanup settings…, closed by × */
      await more('AI cleanup settings…'); await settled();
      g = await paint('ai');
      t.expect(['__x-aiproxykey', '__x-aikey', '__x-aitest', '__x-bravekey', '__x-bravetest'].every((i) => g.ids.includes(i)), 'ai: its fields and tests are all there (' + g.ids.join(',') + ')');
      await t.click(page, '#__x-panel button.x', 'the panel\'s × button');
      await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'the × to close the AI panel');
      /* Clipboard sync: the relay's panel, closed by a click on the scrim */
      await page.evaluate(() => window.__noetExtras.openPanel('sync'));
      await settled();
      g = await paint('sync');
      t.expect(['__x-tok', '__x-pass', '__x-stest', '__x-sclear', '__x-cstat', '__x-csign'].every((i) => g.ids.includes(i)), 'sync: token, passphrase, tests and the cloud lines are there (' + g.ids.join(',') + ')');
      await page.mouse.click(8, 8);
      await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'a click on the scrim to close the sync panel');
      /* a text drag that starts in a field and ends on the scrim does NOT close it */
      await page.evaluate(() => window.__noetExtras.openPanel('sync'));
      await settled();
      const f = await t.box(page, '#__x-tok', 'the token field');
      await page.mouse.move(f.x + 20, f.y + f.height / 2); await page.mouse.down(); await page.mouse.move(6, 6, { steps: 6 }); await page.mouse.up();
      await sleep(150);
      t.expect(await page.evaluate(() => !!document.getElementById('__x-panel')), 'a drag from the token field released over the scrim leaves the panel open');
      await page.keyboard.press('Escape');
      /* Attachments & backups: Settings' link, over the dialog; Esc goes back to Settings */
      await openSettings(t, page);
      await t.click(page, '.dk-node-folder .dk-setlink', 'Settings › Attachments & backups…');
      await settled();
      g = await paint('folder');
      t.expect(['__x-fstat', '__x-fstore', '__x-fpick', '__x-fbk', '__x-fwarn'].every((i) => g.ids.includes(i)), 'folder: its lines, the no-folder warning and the chips are there (' + g.ids.join(',') + ')');
      const warn = await page.evaluate(() => { const w = document.getElementById('__x-fwarn'), cs = getComputedStyle(document.documentElement); return { c: getComputedStyle(w).color, want: cs.getPropertyValue('--warn-ink').trim(), icon: !!w.querySelector('svg') }; });
      t.expect(warn.icon && warn.c === (await page.evaluate((h) => { const d = document.createElement('i'); d.style.color = h; document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; }, warn.want)), 'folder: the warning is set in warn-ink with its icon (' + JSON.stringify(warn) + ')');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.getElementById('__x-panel') && window.__noetApp.state.settingsOpen === true, null, 'Esc to close the storage panel back to Settings');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !window.__noetApp.state.settingsOpen, null, 'Esc to close Settings');
      /* the viewer: the dialog's paper, the file on the desk colour; × closes it, then Esc */
      for (const how of ['x', 'esc']) {
        await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 120; c.height = 80; const x = c.getContext('2d'); x.fillStyle = '#2a9d8f'; x.fillRect(0, 0, 120, 80);
          const b = await new Promise((r) => c.toBlob(r, 'image/png')); const fl = new File([b], 'shot.png', { type: 'image/png' }); await window.__noetExtras.Viewer.show({ id: 'v1', name: fl.name, type: fl.type, size: fl.size }, fl); });
        await t.waitFor(page, () => { const b = document.querySelector('#__x-viewer .xv-box'); return !!b && !b.getAnimations().some((a) => a.playState === 'running') && !!document.querySelector('#__x-viewer img').complete; }, null, 'the viewer to open');
        if (how === 'x') {
          await page.mouse.move(2, 2);
          const v = await page.evaluate(() => { const h = document.querySelector('#__x-viewer .xv-head').getBoundingClientRect(), s = document.querySelector('#__x-viewer .xv-stage').getBoundingClientRect(); return { vw: innerWidth, head: { x: h.left + 8, y: h.top + 6 }, stage: { x: s.left + 8, y: s.top + 8 }, btns: Array.from(document.querySelectorAll('#__x-viewer .xv-head button')).map((b) => b.textContent || b.getAttribute('aria-label')) }; });
          const png = readPng(await page.screenshot()), k = png.w / v.vw, px = (p) => png.at(Math.floor(p.x * k), Math.floor(p.y * k));
          const head = px(v.head), stage = px(v.stage);
          console.log('  [' + t.engine + '] ' + th.flavor + ' viewer sRGB: head ' + head.join(',') + ' · stage ' + stage.join(','));
          t.expect(dist(head, th.paper) <= 1 && dist(stage, th.stage) <= 1, th.flavor + ' viewer: head on the paper rgb(' + th.paper + '), file on the desk rgb(' + th.stage + ') (painted ' + head + ' / ' + stage + ')');
          t.expect(JSON.stringify(v.btns) === '["Open","Remove","Save to Downloads","Close"]', 'viewer: Open, Remove, Save to Downloads, × (' + JSON.stringify(v.btns) + ')');
          await t.click(page, '#__x-viewer .xv-x', 'the viewer\'s ×');
        } else await page.keyboard.press('Escape');
        await t.waitFor(page, () => !document.getElementById('__x-viewer'), null, (how === 'x' ? 'the ×' : 'Esc') + ' to close the viewer');
      }
      await page.close();
    }
  } },

  { name: 'panels: phone panels at 390 keep 44px targets', run: async (t) => {
    /* the phone: each panel is a bottom sheet, the viewer fills the screen, a context menu's items
       are 44px; every button and field is a 44px target and none runs off its card */
    const seed = seedState();
    seed.notes[0].attachments = [{ id: 'pa1', name: 'Quarterly plan.pdf', type: 'application/pdf', size: 482113, added: Date.now(), local: false }];
    const page = await t.open(Object.assign({}, PHONE, { seed }));
    const geo = () => page.evaluate(() => {
      const c = document.querySelector('#__x-panel .card'), r = c.getBoundingClientRect(), cs = getComputedStyle(c);
      const L = r.left + parseFloat(cs.paddingLeft), R = r.right - parseFloat(cs.paddingRight), out = [], small = [];
      for (const el of c.querySelectorAll('button, input')) {
        const b = el.getBoundingClientRect(); if (!b.width) continue;
        const name = (el.getAttribute('aria-label') || el.textContent || el.id || el.className).replace(/\s+/g, ' ').trim().slice(0, 26);
        if (b.right > R + 0.5 || b.left < L - 0.5) out.push({ name, l: Math.round(b.left), r: Math.round(b.right) });
        const hit = el.type === 'checkbox' && el.closest('label') ? el.closest('label').getBoundingClientRect() : b;   // the whole row ticks it
        if (Math.min(hit.width, hit.height) < 44) small.push({ name, w: Math.round(hit.width), h: Math.round(hit.height) });
      }
      return { box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.bottom)], vw: innerWidth, vh: innerHeight, n: c.querySelectorAll('button, input').length, out, small };
    });
    for (const k of ['sync', 'folder', 'ai', 'atts']) {
      await page.evaluate((x) => window.__noetExtras.UI.panel(x), k);
      await t.waitFor(page, () => { const c = document.querySelector('#__x-panel .card'); return !!c && !c.getAnimations().some((a) => a.playState === 'running'); }, null, 'the ' + k + ' panel to open');
      const g = await geo();
      t.expect(g.box[0] === 0 && g.box[2] === g.vw && g.box[3] === g.vh && g.box[1] >= 0, k + ': a bottom sheet the width of the screen, on its foot (' + JSON.stringify(g.box) + ' in ' + g.vw + 'x' + g.vh + ')');
      t.expect(g.n >= 3 && g.small.length === 0, k + ': every one of its ' + g.n + ' targets is at least 44px: ' + JSON.stringify(g.small));
      t.expect(g.out.length === 0, k + ': nothing runs off the card: ' + JSON.stringify(g.out));
      await t.tap(page, '#__x-panel button.x', 'the sheet\'s × button');
      await t.waitFor(page, () => !document.getElementById('__x-panel'), null, 'a tap on × to close the ' + k + ' sheet');
    }
    /* the viewer fills the screen; the name keeps a row with ×, the chips share the next */
    await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 120; c.height = 80; c.getContext('2d').fillRect(0, 0, 120, 80);
      const b = await new Promise((r) => c.toBlob(r, 'image/png')); const fl = new File([b], 'a-rather-long-screenshot-name.png', { type: 'image/png' }); await window.__noetExtras.Viewer.show({ id: 'v1', name: fl.name, type: fl.type, size: fl.size }, fl); });
    await t.waitFor(page, () => { const b = document.querySelector('#__x-viewer .xv-box'); return !!b && !b.getAnimations().some((a) => a.playState === 'running'); }, null, 'the viewer to open');
    const v = await page.evaluate(() => { const b = document.querySelector('#__x-viewer .xv-box').getBoundingClientRect(), n = document.querySelector('#__x-viewer .xv-name').getBoundingClientRect();
      return { box: [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)], vw: innerWidth, vh: innerHeight, name: Math.round(n.width), sw: document.querySelector('#__x-viewer .xv-head').scrollWidth <= document.querySelector('#__x-viewer .xv-head').clientWidth,
        small: Array.from(document.querySelectorAll('#__x-viewer .xv-head button')).map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent || 'x', w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right) }; }).filter((x) => Math.min(x.w, x.h) < 44 || x.r > innerWidth) }; });
    t.expect(v.box[0] === 0 && v.box[1] === 0 && v.box[2] === v.vw && v.box[3] === v.vh, 'viewer: fills the screen (' + JSON.stringify(v.box) + ')');
    t.expect(v.name >= 200 && v.sw && v.small.length === 0, 'viewer: the name has a row of its own (' + v.name + 'px), and every head button is a 44px target on screen: ' + JSON.stringify(v.small));
    await t.tap(page, '#__x-viewer .xv-x', 'the viewer\'s ×');
    await t.waitFor(page, () => !document.getElementById('__x-viewer'), null, 'a tap on × to close the viewer');
    /* the phone's Move to folder: a context menu of 44px items, inside the screen; a tap files the note */
    await t.tap(page, '.tk-listitem[data-tk-id="d1"]', 'the first note');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'the note to open');
    await page.evaluate(() => window.__noetApp.moveNote());
    // (its pop-in scales it for 120ms: measure after the animation)
    await t.waitFor(page, () => { const m = document.querySelector('.dk-ctxmenu[data-mode="note:move"]'); return !!m && !m.getAnimations().some((a) => a.playState === 'running'); }, null, 'Move to folder to open');
    const m = await page.evaluate(() => { const r = document.querySelector('.dk-ctxmenu').getBoundingClientRect(); return { box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], vw: innerWidth, vh: innerHeight,
      h: Array.from(document.querySelectorAll('.dk-ctxmenu .dk-mitem')).map((e) => Math.round(e.getBoundingClientRect().height)) }; });
    t.expect(m.h.length >= 3 && m.h.every((h) => h >= 44) && m.box[0] >= 0 && m.box[2] <= m.vw && m.box[3] <= m.vh, 'Move to folder: ' + m.h.length + ' items, each 44px (' + m.h.join('/') + '), inside the screen (' + JSON.stringify(m.box) + ')');
    await t.tap(page, page.locator('.dk-ctxmenu .dk-mitem').filter({ hasText: 'No folder' }).first(), 'No folder');
    await t.waitFor(page, () => !document.querySelector('.dk-ctxmenu') && window.__noetApp.state.notes.find((n) => n.id === 'd1').folder === null, null, 'a tap on No folder to file the note and close the menu');
  } },

  { name: 'light: no raw accent text on light themes', run: async (t) => {
    /* every visible text element on every surface, in the three light themes with their hardest
       accent (raw yellow is about 2:1 on paper): each one, the coloured ones (accent ink, ok, warn,
       err) included, must clear 4.5 on the background it lands on (ancestor backgrounds
       composited, opacity applied); a symbol standing alone (⇄, ★) is an icon, 3:1. Separators
       (· › |) are decorative and the logotype's dot is a logotype. A dark accent ink has little
       chroma, so "coloured" (counted, reported) cannot be the gate: every text is. */
    const WALK = (sel) => {
      const parse = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const n = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]; };
      const lum = (c) => { const v = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
      const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
      const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const accent = parse((() => { const d = document.createElement('i'); d.style.color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(); document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; })());
      const out = { n: 0, coloured: 0, rawAccent: 0, fail: [] };
      for (const root of document.querySelectorAll(sel)) for (const e of [root].concat(Array.from(root.querySelectorAll('*')))) {
        let txt = ''; for (const n of e.childNodes) if (n.nodeType === 3) txt += n.textContent;
        txt = txt.replace(/\s+/g, ' ').trim(); if (!txt || e.closest('svg, .dk-wordmark-dot, .dk-thumb')) continue;
        const glyph = !/[\p{L}\p{N}]/u.test(txt);
        if (glyph && /^[·•›|—–]$/.test(txt)) continue;
        const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0) || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
        let op = 1, hidden = false;
        for (let a = e; a; a = a.parentElement) { const cs = getComputedStyle(a); if (cs.display === 'none' || cs.visibility === 'hidden') { hidden = true; break; } op *= Number(cs.opacity); }
        if (hidden || op < 0.2) continue;
        const layers = []; let base = null;
        for (let a = e; a; a = a.parentElement) { const c = parse(getComputedStyle(a).backgroundColor); if (c && c[3] > 0) { if (c[3] >= 1) { base = c; break; } layers.push(c); } }
        if (!base) base = parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
        let bg = base; for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
        const fg0 = parse(getComputedStyle(e).color); if (!fg0) continue;
        const k = ratio(over([fg0[0], fg0[1], fg0[2], fg0[3] * op], bg), bg), chroma = Math.max(fg0[0], fg0[1], fg0[2]) - Math.min(fg0[0], fg0[1], fg0[2]);
        out.n++;
        if (accent && Math.max(Math.abs(fg0[0] - accent[0]), Math.abs(fg0[1] - accent[1]), Math.abs(fg0[2] - accent[2])) <= 2) out.rawAccent++;
        if (chroma >= 30) out.coloured++;
        if (k < (glyph ? 3 : 4.5)) out.fail.push('"' + txt.slice(0, 28) + '" <' + e.tagName.toLowerCase() + '.' + String(e.className).split(' ')[0] + '> rgb(' + fg0.slice(0, 3) + ') on rgb(' + bg.slice(0, 3).map(Math.round) + ') = ' + k.toFixed(2));
      }
      return out;
    };
    for (const [flavor, accent] of [['honey', 'yellow'], ['latte', 'yellow'], ['arctic', 'yellow']]) {
      const seed = seedState(); seed.flavor = flavor; seed.accent = accent; seed.accentBy = { [flavor]: accent };
      seed.notes[0].html = '<h2>Plan</h2><p>See <a href="https://iana.org/">the spec</a> and the list:</p><ol><li>one</li><li>two</li></ol><blockquote>A quote.</blockquote>';
      seed.notes[0].attachments = [{ id: 'pa1', name: 'plan.pdf', type: 'application/pdf', size: 482113, added: Date.now(), local: false }];
      const page = await t.open(Object.assign({}, DESK, { seed }));
      const total = { n: 0, coloured: 0, rawAccent: 0, fail: [] };
      const walk = async (where, sel) => { const w = await page.evaluate(WALK, sel); total.n += w.n; total.coloured += w.coloured; total.rawAccent += w.rawAccent; w.fail.forEach((f) => total.fail.push(where + ': ' + f)); };
      const settle = (sel) => t.waitFor(page, (s) => { const e = document.querySelector(s); return !!e && !e.getAnimations({ subtree: true }).some((a) => a.playState === 'running'); }, sel, sel + ' to settle');
      await walk('main', '.tk-root');
      await t.click(page, '.dk-morebtn', 'More'); await settle('.dk-menu'); await walk('More', '.dk-menu');
      await page.keyboard.press('Escape');
      const row = await t.box(page, '.tk-listitem[data-tk-id="d2"]');
      await page.mouse.click(row.x + 60, row.y + 20, { button: 'right' }); await settle('.dk-ctxmenu'); await walk('note menu', '.dk-ctxmenu');
      await page.keyboard.press('Escape');
      const fr = await t.box(page, '.tk-rail .dk-frow[data-folder="fa"]');
      await page.mouse.click(fr.x + 60, fr.y + fr.height / 2, { button: 'right' }); await settle('.dk-ctxmenu'); await walk('folder menu', '.dk-ctxmenu');
      await page.keyboard.press('Escape');
      await t.click(page, '.dk-morebtn', 'More'); await t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: 'Attachments…' }).first(), 'Attachments…');
      await settle('#__x-panel .card'); await walk('attachments panel', '#__x-panel .card'); await page.keyboard.press('Escape');
      await page.evaluate(() => window.__noetExtras.openPanel('sync')); await settle('#__x-panel .card'); await walk('sync panel', '#__x-panel .card'); await page.keyboard.press('Escape');
      await openSettings(t, page); await walk('Settings', '.dk-set');
      await t.click(page, '.dk-node-folder .dk-setlink', 'Attachments & backups…'); await settle('#__x-panel .card'); await walk('storage panel', '#__x-panel .card');
      await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
      await page.evaluate(() => { const U = window.__noetExtras.UI; U.toast('Backup written 14:32', false, 20000); U.toast('Saving on this device failed.', true, 20000); });
      await walk('toasts', '#__x-toasts');
      await t.click(page, '.tk-clipcard .dk-clipopen', 'the Clipboard card'); await t.waitFor(page, () => window.__noetApp.state.activeId === 'clipboard', null, 'the Clipboard to open');
      await walk('the Clipboard', '.tk-root');
      console.log('  [' + t.engine + '] ' + flavor + ' + ' + accent + ': ' + total.n + ' text elements, ' + total.coloured + ' coloured, ' + total.rawAccent + ' in the raw accent');
      t.expect(total.n >= 150 && total.coloured >= 8, flavor + ': the walk reached the text, coloured text included (' + total.coloured + ' coloured of ' + total.n + ')');
      t.expect(total.fail.length === 0, flavor + ' + ' + accent + ': text under its floor — ' + total.fail.slice(0, 5).join(' | '));
      await page.close();
    }
  } },

  { name: 'toasts: sit above the gutter', run: async (t) => {
    /* on the desk a toast stands above the gutter (and above the docked bar when it shows) and is
       centred on the SHEET; over a panel it is centred on the window; on the phone it clears the
       list's foot and is centred on the screen */
    const toastGeo = (page) => page.evaluate(() => {
      const w = document.getElementById('__x-toasts'), r = w.getBoundingClientRect();
      const sh = document.querySelector('.dk-sheet'), s = sh ? sh.getBoundingClientRect() : null, gu = document.querySelector('.dk-gutter'), gr = gu ? gu.getBoundingClientRect() : null;
      const bar = document.querySelector('.dk-bar[data-mode="dock"][data-open="1"]'), br = bar ? bar.getBoundingClientRect() : null, foot = document.querySelector('.tk-listfoot'), fr = foot ? foot.getBoundingClientRect() : null;
      return { n: w.children.length, top: r.top, bottom: r.bottom, cx: r.left + r.width / 2, vw: innerWidth, sheetCx: s ? s.left + s.width / 2 : null,
        gutterTop: gr && gr.height ? gr.top : null, dockTop: br && br.height ? br.top : null, footTop: fr && fr.height ? fr.top : null };
    });
    const show = (page) => page.evaluate(() => { const U = window.__noetExtras.UI; document.querySelectorAll('#__x-toasts > div').forEach((x) => x.remove()); U.toast('Backup written 14:32', false, 20000); U.toast('Saving on this device failed — changes are not being saved locally.', true, 20000); });
    for (const size of [DESK, { width: 1180, height: 820 }, { width: 1000, height: 800 }]) {
      const page = await t.open(size);
      if (size.width === 1000) {   // the docked bar shows while the note has the focus
        await t.click(page, page.locator('#ed p').first(), 'a paragraph of the note');
        await t.waitFor(page, () => !!document.querySelector('.dk-bar[data-mode="dock"][data-open="1"]'), null, 'the docked bar to show');
      }
      await show(page);
      const g = await t.waitFor(page, () => { const w = document.getElementById('__x-toasts'); return w && w.children.length === 2 && !Array.from(w.children).some((c) => c.getAnimations().some((a) => a.playState === 'running')); }, null, 'two toasts to show').then(() => toastGeo(page));
      const floor = Math.min(g.gutterTop, g.dockTop == null ? Infinity : g.dockTop);
      t.expect(g.gutterTop != null && g.bottom <= floor - 4, size.width + ': the toasts end above the gutter' + (g.dockTop != null ? ' and the docked bar' : '') + ' (toasts end at ' + Math.round(g.bottom) + ', gutter at ' + Math.round(g.gutterTop) + (g.dockTop != null ? ', bar at ' + Math.round(g.dockTop) : '') + ')');
      t.expect(Math.abs(g.cx - g.sheetCx) <= 1.5, size.width + ': the toasts are centred on the sheet (toast ' + Math.round(g.cx) + ', sheet ' + Math.round(g.sheetCx) + ', window ' + g.vw / 2 + ')');
      if (size === DESK) {
        /* over a panel the toast is centred on the window, as the panel is, and drops to the window's
           foot, clear of the panel's chips */
        await page.evaluate(() => window.__noetExtras.UI.panel('ai'));
        await t.waitFor(page, () => { const c = document.querySelector('#__x-panel .card'); return !!c && !c.getAnimations().some((a) => a.playState === 'running'); }, null, 'the panel to settle');
        const p = await toastGeo(page);
        const card = await page.evaluate(() => document.querySelector('#__x-panel .card').getBoundingClientRect().bottom);
        t.expect(Math.abs(p.cx - p.vw / 2) <= 1.5 && p.top >= card && p.bottom <= 900 - 12, 'over a panel the toasts are centred on the window and below the panel (' + Math.round(p.cx) + ', toasts ' + Math.round(p.top) + '–' + Math.round(p.bottom) + ', panel ends at ' + Math.round(card) + ')');
        await page.keyboard.press('Escape');
        /* the sheet moves when the sidebar folds: the toasts follow it */
        await t.click(page, '.tk-railcollapse', 'the sidebar\'s fold button');
        await t.waitRail(page, 'icons');
        const f = await t.waitFor(page, async () => { const w = document.getElementById('__x-toasts').getBoundingClientRect(), s = document.querySelector('.dk-sheet').getBoundingClientRect(); return Math.abs((w.left + w.width / 2) - (s.left + s.width / 2)) <= 1.5 ? { t: w.left + w.width / 2, s: s.left + s.width / 2 } : false; }, null, 'the toasts to follow the sheet when the sidebar folds');
        t.expect(!!f, 'folded: the toasts follow the sheet (' + JSON.stringify(f) + ')');
      }
      await page.close();
    }
    const phone = await t.open(PHONE);
    await show(phone);
    const g = await toastGeo(phone);
    t.expect(g.n === 2 && g.footTop != null && g.bottom <= g.footTop - 4 && Math.abs(g.cx - g.vw / 2) <= 1.5, '390: the toasts end above the list\'s foot (' + Math.round(g.bottom) + ' / ' + Math.round(g.footTop) + ') and are centred on the screen (' + Math.round(g.cx) + ')');
    /* the phone's open note: its formatting bar is at the foot; the toasts stand above it */
    await t.tap(phone, '.tk-listitem[data-tk-id="d2"]', 'a note');
    await t.waitFor(phone, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'the note to open');
    await show(phone);
    const e = await phone.evaluate(() => { const w = document.getElementById('__x-toasts').getBoundingClientRect(), b = document.querySelector('.tk-toolbar').getBoundingClientRect(); return { bottom: w.bottom, barTop: b.top, barH: b.height }; });
    t.expect(e.barH > 30 && e.bottom <= e.barTop - 4, '390, a note open: the toasts end above its formatting bar (' + Math.round(e.bottom) + ' / ' + Math.round(e.barTop) + ')');
    /* over a bottom sheet they go to the top of the screen, clear of the sheet */
    await phone.evaluate(() => window.__noetExtras.UI.panel('sync'));
    await t.waitFor(phone, () => { const c = document.querySelector('#__x-panel .card'); return !!c && !c.getAnimations().some((a) => a.playState === 'running'); }, null, 'the sync sheet to settle');
    const s = await phone.evaluate(() => { const w = document.getElementById('__x-toasts').getBoundingClientRect(), c = document.querySelector('#__x-panel .card').getBoundingClientRect(); return { top: w.top, bottom: w.bottom, n: document.getElementById('__x-toasts').children.length, sheet: c.top }; });
    t.expect(s.n === 2 && s.top >= 0 && s.bottom <= s.sheet, '390, a sheet open: the toasts sit above the sheet (toasts ' + Math.round(s.top) + '–' + Math.round(s.bottom) + ', sheet from ' + Math.round(s.sheet) + ')');
  } },

  { name: 'menus: context and folder menus speak the menu language', run: async (t) => {
    /* a note row's right-click and a folder's ⋯ open the sheet's menu (.dk-menu) on the fixed
       layer: buttons with role menuitem, the first focused, ↑ ↓ Home End move, the delete item in
       the error ink, Esc closes and gives the focus back; Honey paints it white (pop-bg), not the
       old --pop paper */
    const seed = seedState(); seed.flavor = 'honey'; seed.accent = 'yellow';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const menu = () => page.evaluate(() => {
      const m = document.querySelector('.dk-ctxmenu'); if (!m) return null;
      const a = document.activeElement, layer = m.parentElement, cs = getComputedStyle(layer);
      return { mode: m.getAttribute('data-mode'), role: m.getAttribute('role'), layer: cs.position + ':' + cs.zIndex + ':' + (layer.parentElement && layer.parentElement.classList.contains('tk-root')),
        items: Array.from(m.querySelectorAll('.dk-mitem')).map((b) => b.tagName + ':' + b.getAttribute('role') + ':' + b.textContent.trim()), focus: a && a.classList.contains('dk-mitem') ? a.textContent.trim() : (a ? a.tagName : null),
        del: (() => { const d = m.querySelector('.dk-mitem[data-tone="err"]'); return d ? getComputedStyle(d).color : null; })(),
        errInk: (() => { const i = document.createElement('i'); i.style.color = getComputedStyle(document.documentElement).getPropertyValue('--err-ink').trim(); document.body.appendChild(i); const c = getComputedStyle(i).color; i.remove(); return c; })(),
        bg: { x: m.getBoundingClientRect().left + 3, y: m.getBoundingClientRect().top + m.getBoundingClientRect().height / 2 }, vw: innerWidth };
    });
    const row = await t.box(page, '.tk-listitem[data-tk-id="d3"]');
    await page.mouse.click(row.x + 60, row.y + 20, { button: 'right' });
    await t.waitFor(page, () => { const m = document.querySelector('.dk-ctxmenu'); return !!m && !m.getAnimations().some((a) => a.playState === 'running'); }, null, 'a right-click to open the note menu');
    let m = await menu();
    t.expect(m.mode === 'note:default' && m.role === 'menu' && m.layer === 'fixed:80:true', 'the note menu is a role=menu on the fixed layer (' + JSON.stringify([m.mode, m.role, m.layer]) + ')');
    t.expect(JSON.stringify(m.items.map((x) => x.split(':').slice(2).join(':'))) === '["Open in tab","Copy link for agent","Move to folder…","Archive","Favorite","Export as .md","Delete note…"]' && m.items.every((x) => x.startsWith('BUTTON:menuitem:')), 'its seven actions (Copy link for agent since 2026-11-06) are buttons with role menuitem (' + JSON.stringify(m.items) + ')');
    t.expect(m.focus === 'Open in tab' && m.del === m.errInk, 'the first item has the focus, Delete is in the error ink (' + m.focus + ', ' + m.del + ' / ' + m.errInk + ')');
    const png = readPng(await page.screenshot()), k = png.w / m.vw, bgPx = png.at(Math.floor(m.bg.x * k), Math.floor(m.bg.y * k));
    console.log('  [' + t.engine + '] honey note menu sRGB: ' + bgPx.join(','));
    t.expect(bgPx.join(',') === '255,255,255', 'Honey paints the menu white, the pop-bg token (painted rgb(' + bgPx + '))');
    await page.keyboard.press('ArrowDown');
    t.expect((await menu()).focus === 'Copy link for agent', '↓ moves to the next item');
    await page.keyboard.press('End');
    t.expect((await menu()).focus === 'Delete note…', 'End moves to the last item');
    await page.keyboard.press('Enter');
    await t.waitFor(page, () => { const m = document.querySelector('.dk-ctxmenu'); return !!m && m.getAttribute('data-mode') === 'note:confirm'; }, null, 'Enter on Delete note… to ask first');
    m = await menu();
    t.expect(JSON.stringify(m.items.map((x) => x.split(':').slice(2).join(':'))) === '["Yes, delete","Cancel"]' && m.focus === 'Yes, delete', 'the confirm step: Yes, delete and Cancel, the first focused (' + JSON.stringify(m.items) + ')');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.querySelector('.dk-ctxmenu') && window.__noetApp.state.notes.some((n) => n.id === 'd3'), null, 'Esc to close the menu and keep the note');
    /* the folder menu from ⋯: Move up is quiet on the first folder, Move down works */
    const fb = await t.box(page, '.tk-rail .dk-frow[data-folder="fa"]');
    await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
    await t.click(page, '.tk-rail .dk-frow[data-folder="fa"] .dk-more', 'Alpha\'s ⋯');
    await t.waitFor(page, () => { const m = document.querySelector('.dk-ctxmenu'); return !!m && m.getAttribute('data-mode') === 'folder:default'; }, null, '⋯ to open the folder menu');
    const fm = await page.evaluate(() => Array.from(document.querySelectorAll('.dk-ctxmenu .dk-mitem')).map((b) => b.textContent.trim() + (b.getAttribute('data-tone') ? ':' + b.getAttribute('data-tone') : '')));
    t.expect(JSON.stringify(fm) === '["Rename","New subfolder","Unfavorite","Move up:off","Move down","Delete folder…:err"]', 'the folder menu: six actions, Move up quiet on the first folder (' + JSON.stringify(fm) + ')');
    await t.click(page, page.locator('.dk-ctxmenu .dk-mitem').filter({ hasText: 'Move down' }).first(), 'Move down');
    await t.waitFor(page, () => !document.querySelector('.dk-ctxmenu') && window.__noetApp.state.folders.map((f) => f.id).join(',') === 'fb,fa', null, 'Move down to reorder the folders');
  } },

  /* Reads the console of EVERY page this engine opened in this run (it is last, so in a
     full run that is all the checks above) plus two boots and a little use of its own,
     so it still means something when selected alone. */
  /* ---- QA fixes (2026-10-01): FAIL-1..7 of the independent QA pass at 7e36aee ---- */
  { name: 'data: new note right after typing keeps the text', run: async (t) => {
    /* FAIL-1: newNote() replaced the editor DOM without committing it, and the pending 1s save
       then wrote the NEW note's empty DOM: the note just typed was stored as {title:'', html:''}.
       Real keys, then the same New note entry point again 100 ms after the last key. */
    const page = await t.open(DESK);
    const ways = [
      ['the sidebar\'s New note', () => t.click(page, '.tk-rail .dk-new', 'the sidebar\'s New note')],
      ['the tab strip\'s +', () => t.click(page, '.tk-tabs .dk-tabnew', 'the tab strip\'s +')],
      ['Cmd/Ctrl-N', () => page.keyboard.press('ControlOrMeta+n')]
    ];
    const done = [];
    for (const [label, go] of ways) {
      const before = (await t.state(page)).activeId;
      await go();
      const id = await t.waitFor(page, freshNote, before, label + ' to open a new note with its title focused');
      const title = 'Fast title ' + done.length, body = 'fast body ' + done.length + ' words';
      await page.keyboard.type(title);
      await page.keyboard.press('Enter');
      await page.keyboard.type(body);
      await sleep(100);
      await go();   // the same entry point, 100 ms after the last key
      await t.waitFor(page, freshNote, id, label + ' again to open the next new note');
      const n = await page.evaluate(noteById, id);
      t.expect(n && n.title === title && n.html.includes(body), label + ' 100 ms after typing keeps the note it left (' + JSON.stringify(n) + ')');
      done.push({ id, title, body });
    }
    await sleep(1300);   // past the old 1s save timer: a late save must not move text between notes
    const last = (await t.state(page)).activeId, empty = await page.evaluate(noteById, last);
    t.expect(empty && empty.title === '' && empty.html === '', 'the note opened last is still empty (' + JSON.stringify(empty) + ')');
    for (const d of done) {
      const n = await page.evaluate(noteById, d.id);
      t.expect(n && n.title === d.title && n.html.includes(d.body), 'a second later ' + d.id + ' still holds what was typed (' + JSON.stringify(n) + ')');
    }
    /* the other paths that reload the editor: closing ANOTHER tab (loadEditor(true) rewrites the
       DOM even then), and archiving the open note from More */
    await t.click(page, '#title', 'the empty note\'s title');
    await page.keyboard.type('Close tab title'); await page.keyboard.press('Enter'); await page.keyboard.type('close tab body');
    await sleep(100);
    /* seven tabs overflow the strip since tabs keep 140px (UI clean-up 2026-10-03): bring that tab
       into the middle of the strip first, as a person would, so its × is not under the sticky + */
    await page.evaluate((x) => document.querySelector('.tk-tabs .dk-tab button[aria-label="Close ' + x + '"]').closest('.dk-tab').scrollIntoView({ inline: 'center', block: 'nearest' }), done[0].title);
    await t.click(page, '.tk-tabs .dk-tab button[aria-label="Close ' + done[0].title + '"]', 'the close button of another tab');
    await t.waitFor(page, (x) => !window.__noetApp.state.tabs.includes(x), done[0].id, 'that tab to close');
    await sleep(1300);
    let n = await page.evaluate(noteById, last);
    t.expect(n && n.title === 'Close tab title' && n.html.includes('close tab body'), 'closing another tab 100 ms after typing keeps the open note\'s text (' + JSON.stringify(n) + ')');
    await t.click(page, '#ed', 'the open note\'s body');
    await page.keyboard.press('ControlOrMeta+End').catch(() => {});
    await page.keyboard.type(' archived words');
    await t.click(page, '.dk-morebtn', 'the ⋯ More button');
    await t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: 'Archive' }).first(), 'Archive');
    await t.waitFor(page, (x) => window.__noetApp.state.activeId !== x, last, 'Archive to close the open note');
    await sleep(1300);
    n = await page.evaluate(noteById, last);
    t.expect(n && n.html.includes('archived words'), 'archiving the open note right after typing keeps the text (' + JSON.stringify(n) + ')');
    await t.reload(page);
    for (const d of done) {
      const n = await page.evaluate(noteById, d.id);
      t.expect(n && n.title === d.title && n.html.includes(d.body), 'after a reload ' + d.id + ' still holds what was typed (' + JSON.stringify(n) + ')');
    }
  } },

  { name: 'data: "Saved" means the text is in IndexedDB, and survives an immediate reload', run: async (t) => {
    /* TK-QA-20261003-01: commit() flipped the label to Saved when it queued the write; the store
       then waited its 300 ms coalesce before the IndexedDB transaction, so a reload right after
       "Saved" lost the last words. Real keys; at the first frame the gutter reads Saved, read the
       notes store through the backend (no flush forced, no delay added): the marker must be there.
       Then reload with NO flush (t.reload would land the write for us) and read the app state. */
    const page = await t.open(DESK);
    await t.waitFor(page, () => window.__noetExtras.status().store.mode === 'idb' && (document.querySelector('.dk-gword') || {}).textContent === 'Saved', null, 'the store to open and the gutter to settle');
    await t.click(page, '.tk-listitem[data-tk-id="d5"]', 'a note in the list');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd5', null, 'the note to open');
    await t.click(page, '#ed', 'the note body');
    await page.keyboard.press('ControlOrMeta+End').catch(() => {});
    const marker = 'zqmarker' + Date.now();
    await page.keyboard.type(' ' + marker);
    const inDb = await page.evaluate((m) => new Promise((res, rej) => {
      const t0 = performance.now();
      const tick = () => {
        const word = (document.querySelector('.dk-gword') || {}).textContent;
        const n = window.__noetApp.state.notes.find((x) => x.id === 'd5');
        if (word === 'Saved' && n && n.html.includes(m)) {
          window.__noetPlatform.store.backend.read(['notes'], (tx, out) => { const r = tx.objectStore('notes').getAll(); r.onsuccess = () => { out.v = r.result; }; })
            .then((x) => res(JSON.stringify(x.v || []).includes(m)), rej);
        } else if (performance.now() - t0 > 8000) rej(new Error('the gutter never read Saved with the marker committed'));
        else requestAnimationFrame(tick);
      };
      tick();
    }), marker);
    t.expect(inDb === true, 'at the moment the gutter reads "Saved" the typed words are already committed in IndexedDB');
    await page.reload();
    await t.waitFor(page, appReady, null, 'app boot after reload', 25000);
    const n = await page.evaluate(noteById, 'd5');
    t.expect(n && n.html.includes(marker), 'a reload right after "Saved" keeps the last words (' + JSON.stringify(n) + ')');
  } },

  { name: 'data: new note right after typing keeps the text @390', run: async (t) => {
    const page = await t.open(PHONE);
    await t.tap(page, '.tk-listitem[data-tk-id="d5"]');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'a note to open in the editor pane');
    await t.tap(page, '.tk-ednew', 'the phone\'s New note');
    const id = await t.waitFor(page, freshNote, 'd5', 'the phone\'s New note to open a new note with its title focused');
    await page.keyboard.type('Phone fast title');
    await page.keyboard.press('Enter');
    await page.keyboard.type('phone fast body');
    await sleep(100);
    await t.tap(page, '.tk-ednew', 'the phone\'s New note again');
    await t.waitFor(page, freshNote, id, 'the next new note to open');
    await sleep(1300);
    const n = await page.evaluate(noteById, id);
    t.expect(n && n.title === 'Phone fast title' && n.html.includes('phone fast body'), 'on the phone, New note 100 ms after typing keeps the note it left (' + JSON.stringify(n) + ')');
  } },

  { name: 'clipboard: plain paste stores plain text', run: async (t) => {
    /* FAIL-2: `#ed:empty { caret-color: transparent }` under the tray: a paste lands while :empty
       matches and Chromium wraps the pasted text in <span style="caret-color: rgba(0, 0, 0, 0);">
       to keep it looking as it did. Both engines: no INHERITED property of #ed may change when it
       stops being empty (that difference is what a paste copies). Chromium: a real Cmd-V. */
    const seed = clipSeed(); seed.activeId = 'clipboard';
    seed.notes.find((n) => n.id === 'd2').html = '<p>old <span style="caret-color: rgba(0, 0, 0, 0);">stuck</span> words</p>';
    seed.notes.find((n) => n.id === 'd3').html = '<p><span style="color: rgb(243, 139, 168); caret-color: rgba(0, 0, 0, 0);">red</span> text</p>';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    await t.waitFor(page, () => { const tr = document.querySelector('.dk-tray'); return !!tr && getComputedStyle(tr).display !== 'none'; }, null, 'the drop tray on the empty Clipboard');
    const INH = ['color', 'caretColor', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textTransform', 'textDecorationColor', 'textIndent', 'whiteSpace', 'webkitTextFillColor'];
    const inh = () => page.evaluate((ks) => { const cs = getComputedStyle(document.getElementById('ed')); return Object.fromEntries(ks.map((k) => [k, cs[k]])); }, INH);
    const b = await t.box(page, '.dk-tray');
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await t.waitFor(page, () => document.activeElement === document.getElementById('ed'), null, 'a click on the tray to focus #ed');
    const empty = await inh();
    await page.keyboard.type('x');
    await t.waitFor(page, () => document.getElementById('ed').textContent === 'x', null, 'a keystroke in the Clipboard');
    const typed = await inh();
    const diff = INH.filter((k) => empty[k] !== typed[k]).map((k) => k + ': ' + empty[k] + ' → ' + typed[k]);
    t.expect(diff.length === 0, 'the empty #ed under the tray inherits exactly what the typed-in #ed does; a paste copies any difference into the note (' + diff.join('; ') + ')');
    if (t.engine === 'chromium') {
      await t.click(page, '.dk-eyebrow .dk-clear', 'the eyebrow\'s Clear');
      await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'clipboard') || {}).html === '' && getComputedStyle(document.querySelector('.dk-tray')).display !== 'none', null, 'Clear to empty the Clipboard and bring the tray back');
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await page.evaluate(() => navigator.clipboard.writeText('PLAIN-PASTE-ONE two three'));
      const b2 = await t.box(page, '.dk-tray');
      await page.mouse.click(b2.x + b2.width / 2, b2.y + b2.height / 2);
      await page.keyboard.press('ControlOrMeta+v');
      await t.waitFor(page, () => document.getElementById('ed').textContent.includes('PLAIN-PASTE-ONE'), null, 'the paste to land');
      const live = await page.evaluate(() => document.getElementById('ed').innerHTML);
      t.expect(!/<span|style=/i.test(live), 'a plain paste into the empty Clipboard is plain text in the editor (' + live.slice(0, 120) + ')');
      await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'clipboard') || {}).html.includes('PLAIN-PASTE-ONE') && window.__noetApp.state.saveState === 'saved', null, 'the paste to be saved', 6000);
      const saved = await page.evaluate(() => window.__noetApp.state.notes.find((n) => n.id === 'clipboard').html);
      t.expect(!/<span|style=/i.test(saved), 'the saved Clipboard holds plain text, no styled span (' + saved.slice(0, 120) + ')');
      /* and into a note with text: no span either */
      await t.click(page, '.tk-listitem[data-tk-id="d1"]');
      await t.waitFor(page, () => window.__noetApp.state.activeId === 'd1' && document.getElementById('ed').dataset.tkNote === 'd1', null, 'd1 to open');
      const w = await page.evaluate(textAt, { sel: '#ed p', find: 'one.' });
      await page.mouse.click(w.x1 + 30, w.y1);
      await page.keyboard.press('ControlOrMeta+v');
      await t.waitFor(page, () => document.getElementById('ed').textContent.includes('PLAIN-PASTE-ONE'), null, 'the paste into d1 to land');
      const d1 = await page.evaluate(() => document.getElementById('ed').innerHTML);
      t.expect(!/<span|style=/i.test(d1), 'a plain paste into a note\'s text adds no styled span (' + d1.slice(0, 160) + ')');
    }
    /* a note that already holds such a span is cleaned as it loads, and the next save stores it clean */
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2' && document.getElementById('ed').dataset.tkNote === 'd2', null, 'd2 to open');
    let ed = await page.evaluate(() => document.getElementById('ed').innerHTML);
    const edText = await page.evaluate(() => document.getElementById('ed').textContent);
    t.expect(!/caret-color|<span/.test(ed) && edText === 'old stuck words', 'the stored caret-color span is gone from the editor, its text kept (' + ed + ')');
    const e2 = await page.evaluate(textAt, { sel: '#ed p', find: 'words' });
    await page.mouse.click(e2.x1 + 30, e2.y1);
    await page.keyboard.type('!');
    await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'd2'); return n.html.includes('!') && window.__noetApp.state.saveState === 'saved'; }, null, 'the edit to d2 to be saved', 6000);
    const d2 = await page.evaluate(noteById, 'd2');
    t.expect(!/caret-color|<span/.test(d2.html) && d2.html.includes('stuck'), 'the next save stores d2 without the span (' + d2.html + ')');
    await t.click(page, '.tk-listitem[data-tk-id="d3"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd3' && document.getElementById('ed').dataset.tkNote === 'd3', null, 'd3 to open');
    ed = await page.evaluate(() => document.getElementById('ed').innerHTML);
    t.expect(!/caret-color/.test(ed) && /<span style="color: rgb\(243, 139, 168\);">red<\/span>/.test(ed), 'a span with a real colour keeps it and loses only caret-color (' + ed + ')');
  } },

  { name: 'slash: Cycle theme is found by every theme name', run: async (t) => {
    /* FAIL-3 (plan §1.5): "Cycle Catppuccin flavor" is "Cycle theme"; Honey and Letterpress find it */
    const page = await t.open(DESK);
    const w = await page.evaluate(textAt, { sel: '#ed p', find: 'one.' });
    for (const q of ['honey', 'letterpress', 'theme']) {
      await page.mouse.click(w.x1 + 30, w.y1);
      await page.keyboard.press('Enter');
      await page.keyboard.type('/' + q);
      const names = await t.waitFor(page, () => { const m = document.querySelector('[data-pop="slash"]'); return m ? Array.from(m.querySelectorAll('.dk-slashname')).map((e) => e.textContent.trim()) : false; }, null, '/' + q + ' to open the slash menu');
      t.expect(names.includes('Cycle theme') && !names.some((n) => /Catppuccin/.test(n)), '/' + q + ' lists "Cycle theme" (' + JSON.stringify(names) + ')');
      if (q === 'theme') {
        const before = (await t.state(page)).flavor;
        await page.keyboard.press('Enter');
        await t.waitFor(page, (b) => window.__noetApp.state.flavor !== b, before, '"Cycle theme" to change the theme');
      } else {
        await page.keyboard.press('Escape');
        await t.waitFor(page, () => !document.querySelector('[data-pop="slash"]'), null, 'Esc to close the slash menu');
      }
    }
  } },

  { name: 'sheet: More has Text colour…', run: async (t) => {
    /* FAIL-4 (plan G10/E4): More › Text colour… opens the colour & highlight popover. No caret in
       the note: under the More button. A selection in the note: at it, and a swatch colours it. */
    const page = await t.open(DESK);
    const pop = () => { const m = document.querySelector('[data-pop="colors"]'); if (!m) return false; if (m.getAnimations && m.getAnimations().some((an) => an.playState === 'running')) return false; const r = m.getBoundingClientRect(), h = document.querySelector('.dk-sheet').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, host: { l: h.left, r: h.right, t: h.top, b: h.bottom } }; };
    const openMore = async () => { await t.click(page, '.dk-morebtn', 'the ⋯ More button'); await t.waitFor(page, () => !!document.querySelector('.dk-menu[data-mode="more"]'), null, 'the More menu'); };
    const pick = () => t.click(page, page.locator('.dk-menu .dk-mitem').filter({ hasText: 'Text colour…' }).first(), 'the "Text colour…" item');
    await t.click(page, '#title', 'the title (no caret in the note)');
    await openMore(); await pick();
    let p = await t.waitFor(page, pop, null, 'Text colour… to open the colour popover');
    const more = await t.box(page, '.dk-morebtn', 'the ⋯ More button');
    t.expect(p.l >= p.host.l && p.r <= p.host.r && p.t >= p.host.t && p.b <= p.host.b, 'the popover is inside the sheet (' + JSON.stringify(p) + ')');
    t.expect(p.t >= more.y + more.height && p.t <= more.y + more.height + 12 && Math.abs(p.r - (more.x + more.width)) <= 12, 'with no caret in the note it opens under the More button (popover ' + [p.l, p.t, p.r].map(Math.round) + ', button ' + [more.x, more.y + more.height, more.x + more.width].map(Math.round) + ')');
    t.expect(!(await page.$('.dk-menu')), 'the More menu closed');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => !document.querySelector('[data-pop="colors"]'), null, 'Esc to close the popover');
    const w = await dragSelect(t, page, { sel: '#ed p', find: BODY(0) });
    await openMore(); await pick();
    p = await t.waitFor(page, pop, null, 'Text colour… (with a selection) to open the popover');
    t.expect(p.t >= w.first.b && p.t <= w.first.b + 12, 'with a selection it opens at the selection (under its line), not under the button (popover top ' + Math.round(p.t) + ', line bottom ' + Math.round(w.first.b) + ')');
    t.expect(await page.evaluate((x) => getSelection().toString() === x, w.text), 'the selection survives the menu');
    await t.click(page, page.locator('[data-pop="colors"] button').first(), 'the first ink swatch');
    await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'd1'); return /color/.test(n.html) && /BODY-d1-marker/.test(n.html) && window.__noetApp.state.saveState === 'saved'; }, null, 'the swatch to colour the selection and be saved', 6000);
  } },

  { name: 'sheet: open tab stays in view on resize', run: async (t) => {
    /* FAIL-5: shrinking the window left the open tab scrolled out of the strip (only a change of
       the open tab re-scrolled it). Eight tabs, the last one open, 1440 → 1000 → 820 → 1000. */
    const seed = seedState();
    seed.notes.splice(6, 0, { id: 'd7', title: 'Release checklist for the autumn', html: '<p>seven</p>', folder: null, updated: Date.now() - 86400000 * 3 },
      { id: 'd8', title: 'A long running list of things', html: '<p>eight</p>', folder: null, updated: Date.now() - 86400000 * 4 });
    seed.tabs = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8']; seed.activeId = 'd8';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    for (const width of [1440, 1000, 820, 1000]) {
      await page.setViewportSize({ width, height: 900 });
      let g; const end = Date.now() + 3000;
      do { await sleep(100); g = await page.evaluate(tabInView); } while (!g.ok && Date.now() < end);
      t.expect(g.ok, 'at ' + width + ' the open tab is in view, between the pinned ⇄ tab and + (' + JSON.stringify(g) + ')');
      if (width <= 1000) t.expect(g.over, 'at ' + width + ' the eight tabs overflow the strip, so being in view needed a scroll (' + JSON.stringify(g) + ')');
    }
  } },

  { name: 'sheet: docked bar never exceeds the sheet', run: async (t) => {
    /* FAIL-6: 1180, the sidebar unfolded by hand, resized to 1000: a 416px sheet. The dock used
       to scroll sideways with no scrollbar and Clear formatting stood cut off at its edge. */
    const page = await t.open({ width: 1180, height: 900 });
    await t.waitRail(page, 'icons', 'the rail to auto-fold at 1180');
    await t.click(page, '.tk-sidebaropen', 'the monogram (unfold by hand)');
    await t.waitFor(page, () => window.__noetApp.state.railPeek === true, null, 'the sidebar to unfold by hand');
    await page.setViewportSize({ width: 1000, height: 900 });
    await t.waitFor(page, () => window.__noetApp.state.narrow === true && window.__noetApp.state.railPeek === true, null, 'still unfolded at 1000');
    await dragSelect(t, page, { sel: '#ed p', find: BODY(0) });
    const g = await t.waitFor(page, () => {
      const bar = document.querySelector('.tk-toolbar'); if (bar.getAttribute('data-open') !== '1' || getComputedStyle(bar).display === 'none') return false;
      const s = document.querySelector('.dk-sheet').getBoundingClientRect(), br = bar.getBoundingClientRect(), pill = bar.querySelector('.dk-barpill');
      const btns = Array.from(bar.querySelectorAll('button')).filter((b) => b.getBoundingClientRect().width > 0 && getComputedStyle(b).display !== 'none').map((b) => { const r = b.getBoundingClientRect(); return { n: b.getAttribute('aria-label') || b.textContent.trim(), l: r.left, r: r.right }; });
      return { mode: bar.getAttribute('data-mode'), sheet: [s.left, s.right], bar: [br.left, br.right], hidden: pill.scrollWidth - pill.clientWidth, out: btns.filter((b) => b.l < s.left - 0.5 || b.r > s.right + 0.5), n: btns.length, clear: btns.some((b) => /Clear formatting/i.test(b.n)) };
    }, null, 'the docked bar to show');
    t.expect(g.mode === 'dock' && g.sheet[1] - g.sheet[0] < 520, 'the bar is docked on a narrow sheet (' + JSON.stringify({ mode: g.mode, sheet: g.sheet }) + ')');
    t.expect(g.bar[0] >= g.sheet[0] - 0.5 && g.bar[1] <= g.sheet[1] + 0.5, 'the bar is inside the sheet (' + JSON.stringify(g) + ')');
    t.expect(g.n >= 15 && g.clear && g.out.length === 0 && g.hidden <= 1, 'every bar button, Clear formatting too, is on the sheet and none is scrolled out of sight (' + JSON.stringify(g) + ')');
  } },

  { name: 'gutter: status opens the ledger\'s details', run: async (t) => {
    /* FAIL-7: the gutter's state carried the ledger's "Click for details." and did nothing. */
    const page = await t.open(DESK);
    const panel = () => page.evaluate(() => { const p = document.getElementById('__x-panel'); return p ? p.textContent.replace(/\s+/g, ' ').trim().slice(0, 60) : null; });
    await t.click(page, '.dk-ledger', 'the ledger');
    const want = await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return p ? p.textContent.replace(/\s+/g, ' ').trim().slice(0, 60) : false; }, null, 'the ledger to open its panel');
    await page.evaluate(() => window.__noetExtras.UI.closePanel());
    const tag = await page.evaluate(() => { const g = document.querySelector('.dk-gstate'); return g.tagName + '|' + g.getAttribute('title'); });
    t.expect(/^BUTTON\|.*Click for details\./.test(tag), 'the gutter state is a button that says what a click does (' + tag + ')');
    await t.click(page, '.dk-gstate', 'the gutter\'s state');
    await t.waitFor(page, () => !!document.getElementById('__x-panel'), null, 'a click on the gutter state to open the ledger\'s panel');
    t.expect((await panel()) === want, 'it is the ledger\'s panel (' + (await panel()) + ' vs ' + want + ')');
    await page.evaluate(() => window.__noetExtras.UI.closePanel());
    await t.click(page, '.dk-gfocus', 'focus mode');
    await t.waitFor(page, () => window.__noetApp.state.focusMode === true && !document.querySelector('.dk-ledger'), null, 'focus mode (the ledger is gone with the rail)');
    await t.click(page, '.dk-gstate', 'the gutter\'s state in focus mode');
    await t.waitFor(page, () => !!document.getElementById('__x-panel'), null, 'in focus mode the gutter state still opens the details');
  } },

  /* ---- UI clean-up (2026-10-03): readable tabs, the sheet fills the stage, no scrollbars,
     no URLs in the index ---- */
  { name: 'sheet: tabs stay readable and the sheet fills the stage', run: async (t) => {
    /* Eight open tabs read "7 A…", "Serv…", "Th…": the strip was capped at the line width + 60
       (780px) and a tab shrank to 72px. The sheet floated in bare desk. Now the sheet takes the
       stage (inside the desk's margin), the strip is the sheet's width, and a tab is never
       narrower than 140px: past that the strip scrolls (it does not crush). */
    const TITLES8 = ['AI videos to watch', 'Professional Services', 'Trending Open-Source GitHub Projects : PentAGI, WebLLM, FreeMoCap',
      'The Black Wire Maker\'s Technical Reference Guide', 'The MacBook Notch Tier List', '10 Epic (Free!) Little Mac Utilities That Just Get On With It',
      'macOS 27 Golden Gate is INCREDIBLE! - First 15 Things To Do!', 'the Joule Oven Air Fryer Pro'];
    const seed = seedState();
    seed.notes.splice(6, 0, { id: 'd7', title: 'x', html: '<p>seven</p>', folder: null, updated: Date.now() - 86400000 * 3 },
      { id: 'd8', title: 'x', html: '<p>eight</p>', folder: null, updated: Date.now() - 86400000 * 4 });
    seed.notes.slice(0, 8).forEach((n, i) => { n.title = TITLES8[i]; });
    seed.tabs = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8']; seed.activeId = 'd8';
    const geo = (page) => page.evaluate(() => {
      const r = (e) => e.getBoundingClientRect(), stage = document.querySelector('.dk-stage'), cs = getComputedStyle(stage), s = document.querySelector('.tk-tabs');
      return { inner: r(stage).width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), sheet: r(document.querySelector('.dk-sheet')).width, strip: r(s).width,
        over: s.getAttribute('data-over'), sw: s.scrollWidth, cw: s.clientWidth,
        tabs: Array.from(s.querySelectorAll('.dk-tab')).map((e) => { const l = e.querySelector('.dk-tablabel'); return { w: Math.round(r(e).width * 10) / 10, label: Math.round(r(l).width), whole: l.scrollWidth <= l.clientWidth + 1 }; }) };
    });
    const pa = await t.open(Object.assign({}, DESK, { seed }));
    const a = await geo(pa);
    t.expect(a.tabs.length === 8, 'eight note tabs (' + a.tabs.length + ')');
    /* flat (2026-11-15: "flatten the right pane and expand to fill area"): no desk margin, no
       card. The sheet runs from the index's edge to the window's right edge and foot, square, with
       no shadow and no side borders; the tab strip and the gutter span it edge to edge */
    const flat = await pa.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect(), sh = document.querySelector('.dk-sheet'), cs = getComputedStyle(sh), st = getComputedStyle(document.querySelector('.dk-stage'));
      const s = r('.dk-sheet'), list = r('.tk-list'), strip = r('.tk-tabs'), gut = r('.dk-gutter');
      return { vw: innerWidth, vh: innerHeight, l: s.left, rt: s.right, b: s.bottom, list: list.right, pad: [st.paddingLeft, st.paddingRight, st.paddingBottom].join(' '),
        radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomLeftRadius, cs.borderBottomRightRadius].join(' '), shadow: cs.boxShadow,
        sides: [cs.borderLeftWidth, cs.borderRightWidth, cs.borderBottomWidth].join(' '), top: cs.borderTopWidth,
        strip: [strip.left, strip.right], gut: [gut.left, gut.right, gut.bottom] };
    });
    t.expect(flat.pad === '0px 0px 0px' && Math.abs(flat.l - flat.list) <= 0.5 && Math.abs(flat.rt - flat.vw) <= 0.5 && Math.abs(flat.b - flat.vh) <= 0.5,
      '@1440: the sheet reaches the index\'s edge, the window\'s right edge and its foot, with no desk margin (' + JSON.stringify({ pad: flat.pad, l: flat.l, index: flat.list, r: flat.rt, b: flat.b, vw: flat.vw, vh: flat.vh }) + ')');
    t.expect(flat.radius === '0px 0px 0px 0px' && flat.shadow === 'none' && flat.sides === '0px 0px 0px' && flat.top === '1px', '@1440: the sheet is flat, not a card: square, no shadow, no side borders, one hairline on top (' + JSON.stringify({ radius: flat.radius, shadow: flat.shadow, sides: flat.sides, top: flat.top }) + ')');
    t.expect(Math.abs(flat.strip[0] - flat.l) <= 0.5 && Math.abs(flat.strip[1] - flat.rt) <= 0.5 && Math.abs(flat.gut[0] - flat.l) <= 0.5 && Math.abs(flat.gut[1] - flat.rt) <= 0.5 && Math.abs(flat.gut[2] - flat.vh) <= 0.5,
      '@1440: the tab strip and the gutter line up with the sheet, edge to edge (' + JSON.stringify({ strip: flat.strip, gutter: flat.gut, sheet: [flat.l, flat.rt] }) + ')');
    t.expect(a.tabs.every((x) => x.w >= 139.5), '@1440: no tab is narrower than 140px (' + a.tabs.map((x) => x.w).join(', ') + ')');
    t.expect(a.tabs.every((x) => x.whole || x.label >= 105), '@1440: every tab shows its whole title or gives it at least 105px, about 13 characters (' + a.tabs.map((x) => x.label + (x.whole ? ' whole' : '')).join(', ') + ')');
    t.expect(a.over === '1' && a.sw > a.cw, '@1440: eight tabs that do not fit make the strip scroll instead of shrinking past 140px (over ' + a.over + ', ' + a.sw + ' in ' + a.cw + ')');
    t.expect(Math.abs(a.sheet - a.inner) <= 1 && Math.abs(a.strip - a.sheet) <= 1, '@1440: the sheet fills the stage and the strip is the sheet\'s width (stage ' + a.inner + ', sheet ' + a.sheet + ', strip ' + a.strip + ')');
    const b = await geo(await t.open({ width: 2560, height: 1458, seed }));
    t.expect(b.inner > 1800 && Math.abs(b.sheet - b.inner) <= 1 && Math.abs(b.strip - b.sheet) <= 1, '@2560: the sheet fills the stage, no bare desk beside it (stage ' + b.inner + ', sheet ' + b.sheet + ', strip ' + b.strip + ')');
    t.expect(b.tabs.every((x) => x.whole || x.label >= 150), '@2560: every tab shows its whole title or gives it at least 150px (' + b.tabs.map((x) => x.label + (x.whole ? ' whole' : '')).join(', ') + ')');
    /* the body keeps a line measure from the sheet's left edge: Medium is 960px of text */
    const m = await (await t.open({ width: 2560, height: 1458, seed })).evaluate(() => { const e = document.getElementById('ed').getBoundingClientRect(), s = document.querySelector('.dk-sheet').getBoundingClientRect(); return { w: Math.round(e.width), l: Math.round(e.left - s.left) }; });
    t.expect(m.w === 960 && m.l <= 60, '@2560: the note\'s text is the Medium measure (960px) from the sheet\'s left edge, not centred in it (' + JSON.stringify(m) + ')');
  } },

  { name: 'index: no scrollbars on the desk scrollers', run: async (t) => {
    /* "The scrollbars on the note list and the note itself need to be removed." The index, the
       note and the sidebar's folder list have no bar: a scroller's offsetWidth equals its
       clientWidth (the app's 9px bar made them differ by 9). Each is made to OVERFLOW first, so
       a scroller with nothing to scroll cannot pass, and each still scrolls by mouse wheel.
       Playwright launches headless Chromium with --hide-scrollbars, so the gutter half is decided
       in WebKit; in Chromium the old tree failed on the rows' edges (10px left, 1px right: the
       right padding the bar's room was taken from). */
    const seed = seedState();
    seed.folders = Array.from({ length: 30 }, (_, i) => ({ id: 'f' + i, name: 'Folder ' + i }));
    seed.notes = Array.from({ length: 40 }, (_, i) => ({ id: 'S' + i, title: 'Scroll note ' + i, html: '<p>' + 'A line of text in a long note. '.repeat(i === 0 ? 500 : 4) + '</p>', folder: 'f' + (i % 30), updated: Date.now() - i * 3600000 }))
      .concat([{ id: 'clipboard', title: CLIP_TITLE, html: '', folder: null, updated: 0, attachments: [] }]);
    seed.activeId = 'S0'; seed.tabs = ['S0'];
    const page = await t.open({ width: 1440, height: 700, seed });
    const SC = [['.tk-listscroll', 'the index'], ['.tk-scroll', 'the note'], ['.tk-rail .dk-railbody', 'the sidebar\'s folder list']];
    const g = await page.evaluate((list) => list.map(([s, n]) => { const e = document.querySelector(s), cs = getComputedStyle(e);
      return { n, gutter: e.offsetWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth) - e.clientWidth, over: e.scrollHeight - e.clientHeight }; }), SC);
    for (const x of g) {
      t.expect(x.over > 50, x.n + ' overflows, so it would show a bar if it had one (' + x.over + 'px more than it shows)');
      t.expect(x.gutter === 0, x.n + ' draws no scrollbar: offsetWidth equals clientWidth (a bar takes ' + x.gutter + 'px)');
    }
    const pad = await page.evaluate(() => { const sc = document.querySelector('.tk-listscroll').getBoundingClientRect(), row = document.querySelector('.tk-listitem').getBoundingClientRect(); return { l: Math.round(row.left - sc.left), r: Math.round(sc.right - row.right) }; });
    t.expect(pad.l === pad.r, 'the rows sit as far from the index\'s right edge as from its left one (' + JSON.stringify(pad) + ')');
    for (const [s, n] of SC) {
      const b = await t.box(page, s, n);
      await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 200));
      await page.mouse.wheel(0, 500);
      await t.waitFor(page, (sel) => document.querySelector(sel).scrollTop > 0, s, 'a mouse wheel over ' + n + ' to scroll it');
    }
  } },

  { name: 'index: URLs never show in a row\'s name or preview', run: async (t) => {
    /* "URLs should not show up in the name of a note in the note list." Display only: a row's
       name and preview lose their URLs (a link-only name shows its host), a note that opens with
       a "Source:" preamble (the YouTube pipeline's two formats) is previewed from its substance,
       and a line that repeats the title is dropped. The stored note is untouched, the editor
       shows the title as stored, the tab's tooltip keeps it, and the search still reads URLs. */
    const Y = (v) => 'https://www.youtube.com/watch?v=' + v;
    const N = {
      d1: { title: Y('Z9UAmDDeeFY'), html: '<div><a href="' + Y('Z9UAmDDeeFY') + '">' + Y('Z9UAmDDeeFY') + '</a></div><div>Watch later: open-design tools.</div>' },
      d2: { title: '10 Epic (Free!) Little Mac Utilities That Just Get On With It', html: '<div><strong>Source:</strong> <a href="' + Y('oEhaLd49oPY') + '">' + Y('oEhaLd49oPY') + '</a> · <code>oEhaLd49oPY</code> · Mostly Mac · 19:13 · published 2026-09-26 · processed 2026-09-30</div>\n<div><br></div>\n<h2>Takeaways &amp; Highlights</h2>\n<div><br></div>\n<ul><li>Free roundup: ten free Mac utilities.</li><li>Notch app: Boring Notch.</li></ul>' },
      d3: { title: 'The Best New MacOS Finder Replacement Is Finally Here!', html: '<div>Source: The Best New MacOS Finder Replacement Is Finally Here! — <a href="' + Y('FXHUpMGigJk') + '">' + Y('FXHUpMGigJk') + '</a> — id FXHUpMGigJk</div><div><br></div><div>Channel: AchoDev · Duration: 10:03</div><div><br></div><h2>Takeaways &amp; Highlights</h2><div>Pitch: a file explorer built to replace Finder.</div>' },
      d4: { title: 'AI videos to watch — https://www.youtube.com/playlist?list=PLx0sYbCqOb8', html: '<div>iDrive pricing: https://www.idrive.com/pricing</div><div>https://resend.com/</div>' },
      d5: { title: 'Kitchen list', html: '<div>Kitchen items.</div><div>Kitchen list</div><div>Gas grill (www.weber.com/grills)</div>' }
    };
    const WANT = {
      d1: ['youtube.com', 'Watch later: open-design tools.'],
      d2: ['10 Epic (Free!) Little Mac Utilities That Just Get On With It', 'Free roundup: ten free Mac utilities. · Notch app: Boring Notch.'],
      d3: ['The Best New MacOS Finder Replacement Is Finally Here!', 'Pitch: a file explorer built to replace Finder.'],
      d4: ['AI videos to watch', 'iDrive pricing · resend.com'],
      d5: ['Kitchen list', 'Kitchen items. · Gas grill']
    };
    const seed = seedState();
    seed.notes.forEach((n) => { if (N[n.id]) Object.assign(n, N[n.id]); });
    seed.tabs = ['d1', 'd4', 'd2']; seed.activeId = 'd4';
    const rowsOf = (page) => page.evaluate(() => Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => ({ id: r.getAttribute('data-tk-id'),
      title: r.querySelector('.tk-rowtitle').textContent.trim(), snip: r.querySelector('.tk-rowsnip').textContent.trim() })));
    const URLISH = /https?:\/\/|www\./i;
    for (const size of [DESK, PHONE]) {
      const page = await t.open(Object.assign({}, size, { seed })), tag = '@' + size.width + ': ';
      const rows = await rowsOf(page), by = Object.fromEntries(rows.map((r) => [r.id, r]));
      t.expect(rows.length === 6 && rows.every((r) => !URLISH.test(r.title) && !URLISH.test(r.snip)), tag + 'no row name or preview shows a URL (' + JSON.stringify(rows.filter((r) => URLISH.test(r.title + r.snip))) + ')');
      for (const id of Object.keys(WANT)) t.expect(by[id] && by[id].title === WANT[id][0] && by[id].snip === WANT[id][1], tag + id + ' reads "' + WANT[id][0] + '" / "' + WANT[id][1] + '" (got ' + JSON.stringify(by[id]) + ')');
      // the stored notes are untouched
      const stored = await page.evaluate(() => window.__noetApp.state.notes.filter((n) => /^d[1-5]$/.test(n.id)).map((n) => [n.id, n.title, n.html]));
      t.expect(stored.every(([id, title, html]) => title === N[id].title && html === N[id].html), tag + 'the stored titles and html are exactly as seeded');
      if (size === PHONE) continue;
      // the tabs show the same names; their tooltips keep the stored title; the editor shows it as stored
      const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('.tk-tabs .dk-tab')).map((e) => [e.querySelector('.dk-tablabel').textContent.trim(), e.getAttribute('title')]));
      t.expect(JSON.stringify(tabs) === JSON.stringify([['youtube.com', N.d1.title], ['AI videos to watch', N.d4.title], [WANT.d2[0], N.d2.title]]), 'the tabs read the same names and their tooltips keep the stored titles (' + JSON.stringify(tabs) + ')');
      t.expect((await page.evaluate(() => document.getElementById('title').textContent)) === N.d4.title, 'the open note\'s title in the editor is the stored one, URL and all');
      // the search still reads the URLs
      await t.click(page, '.tk-rail .tk-searchbox input');
      await page.keyboard.type('FXHUpMGigJk');
      await t.waitFor(page, () => { const r = document.querySelectorAll('.tk-listitem[data-tk-id]'); return r.length === 1 && r[0].getAttribute('data-tk-id') === 'd3'; }, null, 'a search for a video id that only the URL holds to find d3');
    }
  } },

  { name: 'ai: endpoint fields persist across reload', run: async (t) => {
    const page = await t.open(DESK);
    for (const q of ['api', 'model', 'url', 'provider']) {
      await t.click(page, '#ed'); await page.keyboard.press('End'); await page.keyboard.press('Enter');
      await page.keyboard.type('/' + q);
      const names = await t.waitFor(page, () => { const m = document.querySelector('[data-pop="slash"]'); return m && Array.from(m.querySelectorAll('.dk-slashname')).map((e) => e.textContent.trim()); }, null, '/' + q + ' provider command');
      t.expect(names.includes('AI cleanup — key & settings…'), '/' + q + ' discovers the endpoint settings');
      await page.keyboard.press('Escape');
    }
    await openAi(t, page);
    await typeAi(t, page, 'aiurl', 'https://provider.example/v1');
    await typeAi(t, page, 'aimodel', 'custom-model'); await typeAi(t, page, 'aikey', 'test-key');
    await t.click(page, '#__x-airoute-direct');
    t.expect(await page.locator('#__x-aiurlstat').textContent() === 'Calls https://provider.example/v1/chat/completions', 'normalised URL shown');
    await t.reload(page); await openAi(t, page);
    const got = await page.evaluate(() => ['aiurl', 'aimodel', 'aikey'].map((id) => document.getElementById('__x-' + id).value));
    t.expect(JSON.stringify(got) === JSON.stringify(['https://provider.example/v1/chat/completions', 'custom-model', 'test-key']), 'endpoint, model and key survive reload: ' + JSON.stringify(got));
    t.expect(await page.locator('#__x-airoute-direct').getAttribute('aria-pressed') === 'true', 'route survives reload');
    await typeAi(t, page, 'aiurl', 'https://user:pass@bad.example/v1');
    t.expect((await page.locator('#__x-aiurlstat').textContent()).startsWith('not saved:'), 'invalid URL explained');
    t.expect(await page.evaluate(() => localStorage.getItem('noet.ai.url')) === got[0], 'invalid URL keeps saved value');
  } },
  { name: 'ai: an existing key works with zero action', run: async (t) => {
    const page = await t.open({ ...DESK, ls: { 'noet.ai.key': 'existing-key', 'noet.ai.proxykey': Buffer.alloc(32, 17).toString('base64url') } });
    const ep = await page.evaluate(() => window.__noetExtras.AI.endpoint());
    t.expect(JSON.stringify(ep) === JSON.stringify({ url: 'https://api.z.ai/api/coding/paas/v4/chat/completions', model: 'glm-5.3-flash', route: 'proxy' }), 'frozen read-time defaults: ' + JSON.stringify(ep));
    await openAi(t, page);
    t.expect(await page.locator('[data-ai-preset="zai"]').getAttribute('aria-pressed') === 'true', 'z.ai preset derived without pressing it');
    t.expect((await page.locator('.dk-setaisub').textContent()).startsWith('Ready — api.z.ai · glm-5.3-flash,'), 'ledger uses frozen endpoint');
    t.expect(await page.evaluate(() => ['url', 'model', 'route'].every((k) => localStorage.getItem('noet.ai.' + k) === null)), 'opening panel does not migrate settings');
    // Exercise the existing-key call with a sealed local answer, never a live provider.
    let inner;
    await page.route('**/no-ai', async (route) => {
      const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const C = createRequire(import.meta.url)(path.join(ROOT, 'source-app/noet-ai-crypt.js'));
      const key = await C.importKey(Buffer.alloc(32, 17).toString('base64url'));
      inner = await C.open(key, JSON.parse(route.request().postData()), C.AAD_REQ);
      const env = await C.seal(key, { status: 200, body: JSON.stringify({ choices: [{ message: { content: 'migration OK' } }] }) }, C.AAD_RESP + inner.nonce);
      await route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(env) });
    });
    const status = await aiTest(t, page);
    t.expect(status.includes('migration OK'), 'existing keys can call unchanged: ' + status);
    t.expect(inner.mode === 'chat-url' && inner.url === ep.url && inner.payload.model === 'glm-5.3-flash', 'sealed frozen endpoint');
  } },
  { name: 'ai: Test round-trips direct to a CORS endpoint', run: async (t) => {
    await withAiRig(async (rig) => {
      const page = await t.open(DESK); await openAi(t, page); await t.click(page, '#__x-airoute-direct');
      await typeAi(t, page, 'aiurl', rig.up + '/cors'); await typeAi(t, page, 'aimodel', 'cors-model'); await typeAi(t, page, 'aikey', 'direct-test-key');
      const status = await aiTest(t, page);
      t.expect(status.startsWith('OK:') && status.includes('cors-model') && status.includes('stub says OK'), 'direct Test without proxy key: ' + status);
      t.expect(rig.seen.length === 1 && rig.seen[0].headers.authorization === 'Bearer direct-test-key' && rig.seen[0].body.model === 'cors-model' && !('thinking' in rig.seen[0].body), 'stub gets model and Bearer without thinking');
      t.expect(!rig.seen[0].headers.cookie && !rig.seen[0].headers.referer, 'omit credentials and referrer');
      t.expect((await page.locator('.dk-setaisub').textContent()).startsWith('Ready — 127.0.0.1:'), 'ledger Ready without proxy key');
      await typeAi(t, page, 'aikey', '');
      t.expect((await aiTest(t, page)).startsWith('OK:'), 'local direct endpoints may have no API key');
      t.expect(rig.seen.length === 2 && !rig.seen[1].headers.authorization, 'no empty Bearer header');
    });
  } },
  { name: 'ai: direct route explains a CORS refusal', run: async (t, run) => {
    await withAiRig(async (rig) => {
      const page = await t.open({ ...DESK, ls: { 'noet.ai.url': rig.up + '/nocors/chat/completions', 'noet.ai.route': 'direct', 'noet.ai.model': 'cors-model' } });
      await openAi(t, page);
      const proxyCalls = []; page.on('request', (r) => { if (r.url() === rig.proxy) proxyCalls.push(r); });
      const mark = run.sink.length;
      const status = await aiTest(t, page);
      t.expect(status === "failed: Couldn't reach 127.0.0.1:" + BLOCK.test_ai_upstream + ' from this browser. Either it is offline or it does not allow browser calls (CORS); for the latter, switch Route to the island proxy.', 'CORS/offline explanation: ' + status);
      t.expect(proxyCalls.length === 0, 'CORS error never falls back to proxy');
      await page.close();
      // This page deliberately provokes CORS. Keep every runtime warning/page error.
      const net = /CORS|Access-Control|access control|net::ERR_FAILED|Load failed|Fetch API cannot load/i;
      run.sink.splice(mark, run.sink.length - mark, ...run.sink.slice(mark).filter((m) => !((m.type === 'error' && net.test(m.text)) || (m.type === 'pageerror' && m.text.includes(new URL(rig.up).host) && /due to access control checks/.test(m.text)))));
    });
  } },
  { name: 'ai: Test round-trips through the island proxy', run: async (t) => {
    await withAiRig(async (rig) => {
      const page = await t.open({ ...DESK, ls: { 'noet.ai.url': rig.up + '/cors/chat/completions', 'noet.ai.model': 'proxy-model', 'noet.ai.key': 'proxy-test-key', 'noet.ai.proxykey': rig.aiKey } });
      // Only the pure URL mirror is relaxed for the local PHP fixture. The shipped
      // route, call, body, crypt and PHP paths run unchanged. URL guards have their
      // own hostile-input suites; this check proves the stored URL reaches PHP.
      await page.evaluate(() => { const E = window.NoetAiEndpoint, normal = E.normalizeUrl; E.normalizeUrl = (u, r) => normal(u, u.startsWith('http://127.0.0.1:') ? 'direct' : r); });
      await openAi(t, page);
      const wire = []; page.on('request', (r) => { if (r.url() === rig.proxy && r.method() === 'POST') wire.push(r); });
      const status = await aiTest(t, page);
      t.expect(status.startsWith('OK:') && status.includes('proxy-model'), 'proxy Test: ' + status);
      t.expect(rig.seen.length === 1 && rig.seen[0].url === '/cors/chat/completions' && rig.seen[0].body.model === 'proxy-model' && rig.seen[0].headers.authorization === 'Bearer proxy-test-key', 'PHP gets configured endpoint, key and model');
      t.expect(wire.length === 1, 'one real sealed browser request');
      const body = wire[0].postData(), headers = await wire[0].allHeaders();
      t.expect(Object.keys(JSON.parse(body)).sort().join(',') === 'ct,iv,v' && ![rig.up, 'proxy-test-key', 'proxy-model'].some((s) => body.includes(s)) && !headers.authorization, 'URL, model and key sealed on wire');
    });
  } },
  { name: 'ai: Direct is absent on the work origin and offered elsewhere', run: async (t) => {
    for (const pageOrigin of ['https://noet.online', 'https://www.noet.online', origin]) {
      const page = await t.open({ ...DESK, pageOrigin, ls: { 'noet.ai.route': 'direct' } }); await openAi(t, page);
      const work = pageOrigin.endsWith('noet.online');
      t.expect(await page.locator('#__x-airoute-direct').count() === (work ? 0 : 1), 'Direct visibility on ' + pageOrigin);
      t.expect(await page.evaluate(() => window.__noetExtras.AI.route()) === (work ? 'proxy' : 'direct'), 'stored direct effective route on ' + pageOrigin);
    }
  } },
  { name: 'ai: presets keep custom models and unverified routes sealed', run: async (t) => {
    const page = await t.open(DESK); await openAi(t, page);
    t.expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-ai-preset="zai"]')).backgroundColor !== getComputedStyle(document.querySelector('[data-ai-preset="openai"]')).backgroundColor), 'pressed preset has a visible selected style');
    for (const [id, url] of [['ollama', 'https://ollama.com/v1'], ['openrouter', 'https://openrouter.ai/api/v1'], ['openai', 'https://api.openai.com/v1'], ['zai', 'https://api.z.ai/api/coding/paas/v4']]) {
      await t.click(page, '[data-ai-preset="' + id + '"]');
      t.expect(await page.locator('#__x-aiurl').inputValue() === url + '/chat/completions', 'preset URL ' + id);
      t.expect(await page.locator('#__x-airoute-proxy').getAttribute('aria-pressed') === 'true', 'unverified hint proxy ' + id);
      t.expect(await page.locator('[data-ai-preset="' + id + '"]').getAttribute('aria-pressed') === 'true', 'derived preset ' + id);
    }
    t.expect(await page.locator('#__x-aimodel').inputValue() === 'glm-5.3-flash', 'z.ai restores model hint when empty');
    await typeAi(t, page, 'aimodel', 'my-explicit-model'); await t.click(page, '[data-ai-preset="openai"]');
    t.expect(await page.locator('#__x-aimodel').inputValue() === 'my-explicit-model', 'custom model survives preset switch');
    await t.click(page, '[data-ai-preset="custom"]'); await typeAi(t, page, 'aiurl', 'https://custom.example/v1');
    t.expect(await page.locator('[data-ai-preset="custom"]').getAttribute('aria-pressed') === 'true', 'Custom derived from free-form URL');
  } },
  { name: 'ai: invalid drafts never call a saved endpoint', run: async (t) => {
    const page = await t.open(DESK); await openAi(t, page);
    await typeAi(t, page, 'aiurl', 'http://private.example/v1'); await t.click(page, '#__x-aitest');
    t.expect((await page.locator('#__x-aiurlstat').textContent()).startsWith('not saved:'), 'invalid URL prevents Test');
    t.expect(await page.locator('#__x-aistat').textContent() !== 'testing…', 'no request for invalid URL');
    await typeAi(t, page, 'aiurl', 'https://provider.example/v1');
    await typeAi(t, page, 'aimodel', ''); await t.click(page, '#__x-aitest');
    t.expect((await page.locator('#__x-aistat').textContent()).includes('not saved: Model'), 'empty model prevents Test');
    await typeAi(t, page, 'aimodel', 'valid-model'); await typeAi(t, page, 'aikey', 'bad key'); await t.click(page, '#__x-aitest');
    t.expect((await page.locator('#__x-aistat').textContent()).includes('not saved: API key'), 'invalid key prevents Test');
    t.expect(await page.evaluate(() => localStorage.getItem('noet.ai.key')) === null, 'invalid key not saved');
    await typeAi(t, page, 'aikey', 'good-key'); await typeAi(t, page, 'aiproxykey', 'bad-proxy-key'); await t.click(page, '#__x-aitest');
    t.expect((await page.locator('#__x-aiproxystat').textContent()).startsWith('not saved:'), 'invalid proxy key prevents Test');
  } },
  { name: 'ai: direct cleanup skips search without a proxy key', run: async (t) => {
    await withAiRig(async (rig) => {
      const page = await t.open({ ...DESK, ls: { 'noet.ai.url': rig.up + '/clean/chat/completions', 'noet.ai.model': 'cleanup-model', 'noet.ai.route': 'direct', 'noet.ai.bravekey': 'brave-test-key' } });
      await t.click(page, '.dk-morebtn');
      await t.click(page, page.getByRole('menuitem', { name: 'Clean up with AI', exact: true }));
      await t.waitFor(page, () => window.__noetApp.state.notes.some((n) => n.id === 'orig-d1' && n.archived), null, 'real cleanup applied');
      t.expect(rig.seen.length === 1 && rig.seen[0].body.model === 'cleanup-model', 'cleanup uses direct call without keys');
      t.expect((await page.locator('body').textContent()).includes('Web enrichment needs the AI proxy key'), 'enrichment-skipped explanation');
      t.expect(await page.evaluate(() => window.__noetApp.state.notes.find((n) => n.id === 'd1').html.includes('cleaned note')), 'cleaned HTML applied');
    });
  } },
  { name: 'ai: cleanup notice stays up through a slow run and an error', run: async (t) => {
    await withAiRig(async (rig) => {
      const page = await t.open({ ...DESK, ls: { 'noet.ai.url': rig.up + '/slow/chat/completions', 'noet.ai.model': 'cleanup-model', 'noet.ai.route': 'direct' } });
      await page.clock.install();
      const running = (p) => p.evaluate(() => [...document.querySelectorAll('#__x-toasts .t')].some((e) => /^Cleaning /.test(e.textContent)));
      const hold = []; let mode = 'ok';
      await page.route(rig.up + '/slow/**', (route) => hold.push(route));
      const start = async () => {
        await t.click(page, '.dk-morebtn');
        await t.click(page, page.getByRole('menuitem', { name: 'Clean up with AI', exact: true }));
        await t.waitFor(page, () => [...document.querySelectorAll('#__x-toasts .t')].some((e) => /^Cleaning /.test(e.textContent)), null, 'the running notice');
        await t.waitFor(page, () => true, null, 'tick');
        for (let i = 0; i < 100 && !hold.length; i++) await new Promise((r) => setTimeout(r, 50));
        t.expect(hold.length === 1, 'the request is in flight');
      };
      // slow success: 60 s of page time passes (every 4 s toast timer would have fired many times over)
      await start();
      await page.clock.fastForward(60000);
      t.expect(await running(page), 'notice still on screen after 60 s of a pending request');
      const cleaned = JSON.stringify({ choices: [{ message: { content: '# Cleaned note\n\nBODY-d1-marker plain text of note one. This is the cleaned note with all the original content preserved.' } }] });
      await hold.pop().fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: cleaned });
      await t.waitFor(page, () => window.__noetApp.state.notes.some((n) => n.id === 'orig-d1' && n.archived), null, 'cleanup applied');
      t.expect(!(await running(page)), 'notice gone once the result is applied');
      t.expect((await page.locator('#__x-toasts').textContent()).includes('Cleaned'), 'the applied outcome is shown');
      // slow failure: same wait, then an upstream error
      await page.evaluate(() => { document.querySelectorAll('#__x-toasts .t').forEach((e) => e.remove()); });
      await start();
      await page.clock.fastForward(60000);
      t.expect(await running(page), 'notice still on screen after 60 s before an error');
      await hold.pop().fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ error: { message: 'upstream exploded' } }) });
      await t.waitFor(page, () => [...document.querySelectorAll('#__x-toasts .t.err')].some((e) => /AI cleanup failed: upstream exploded/.test(e.textContent)), null, 'the error toast');
      t.expect(!(await running(page)), 'notice replaced by the error');
    });
  } },
  { name: 'ai: ledger distinguishes missing provider and proxy keys', run: async (t) => {
    for (const [ls, text] of [[{}, 'No API key yet'], [{ 'noet.ai.key': 'provider-key' }, 'Off — no AI proxy key'], [{ 'noet.ai.key': 'provider-key', 'noet.ai.route': 'direct' }, 'Ready — api.z.ai · glm-5.3-flash']]) {
      const page = await t.open({ ...DESK, ls }); await openAi(t, page);
      t.expect((await page.locator('.dk-setaisub').textContent()).startsWith(text), 'ledger: ' + text);
    }
  } },
  { name: 'ai: ledger says a local model needs no key', run: async (t) => {
    const page = await t.open({ ...DESK, ls: { 'noet.ai.url': 'http://localhost:11434/v1/chat/completions', 'noet.ai.route': 'direct', 'noet.ai.model': 'llama' } });
    await openAi(t, page);
    const line = await page.locator('.dk-setaisub').textContent();
    t.expect(line.startsWith('Ready — localhost:11434 · llama, no key needed'), 'ledger: ' + line);
  } },
  { name: 'ai: old proxy explains its protocol refusal', run: async (t, run) => {
    const page = await t.open({ ...DESK, ls: { 'noet.ai.key': 'provider-key', 'noet.ai.proxykey': Buffer.alloc(32, 17).toString('base64url') } });
    await page.route('**/no-ai', (route) => route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 400, headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type' }, contentType: 'application/json', body: route.request().method() === 'OPTIONS' ? '' : '{"error":"bad envelope contents"}' }));
    await openAi(t, page);
    const mark = run.sink.length;
    t.expect((await aiTest(t, page)) === 'failed: The AI relay is older than this app — update the relay.', 'old proxy upgrade explanation');
    await page.close();
    run.sink.splice(mark, run.sink.length - mark, ...run.sink.slice(mark).filter((m) => !(m.type === 'error' && /Failed to load resource.*400/.test(m.text))));
  } },
  { name: 'ai: Browse models lists, filters and picks one', run: async (t) => {
    await withAiRig(async (rig) => {
      // direct, on the desk and on the phone (touch)
      for (const size of [DESK, PHONE]) {
        const page = await t.open({ ...size, ls: { 'noet.ai.url': rig.up + '/cors/chat/completions', 'noet.ai.route': 'direct', 'noet.ai.key': 'browse-key', 'noet.ai.model': 'old-model' } });
        await openAi(t, page);
        const at = '@' + size.width + ' ';
        t.expect(!(await page.locator('#__x-aimodels').isVisible()), at + 'no list before Browse');
        const before = rig.seen.length;
        await t.press(page, '#__x-aibrowse');
        const ids = await t.waitFor(page, () => { const r = Array.from(document.querySelectorAll('#__x-aimodellist [data-model-id]')).map((b) => b.dataset.modelId); return r.length && r; }, null, 'the model list');
        t.expect(JSON.stringify(ids) === JSON.stringify(AI_STUB_IDS), at + 'sorted ids, the control-character id dropped: ' + JSON.stringify(ids));
        t.expect(await page.locator('#__x-aimodelq').getAttribute('placeholder') === 'Search 5 models…', at + 'filter placeholder counts the models');
        const hit = rig.seen[before];
        t.expect(rig.seen.length === before + 1 && hit.method === 'GET' && hit.url === '/cors/models' && hit.headers.authorization === 'Bearer browse-key' && !hit.headers.cookie && !hit.headers.referer, at + 'one direct GET <prefix>/models with the Bearer key: ' + JSON.stringify(hit && { url: hit.url, method: hit.method }));
        const markup = await page.evaluate(() => ({ img: document.querySelectorAll('#__x-aimodellist img').length, text: document.querySelector('#__x-aimodellist [data-model-id="beta/glm-4"]').textContent, pwned: window.__pwned === 1 }));
        t.expect(markup.img === 0 && !markup.pwned && markup.text.includes('<img src=x'), at + 'a provider\'s name is text, never markup: ' + JSON.stringify(markup));
        // filter: case-insensitive, over id AND name ("THINKER" is only in delta's name)
        await t.press(page, '#__x-aimodelq'); await page.keyboard.type('THINKER');
        await t.waitFor(page, () => { const r = Array.from(document.querySelectorAll('#__x-aimodellist [data-model-id]')).filter((b) => b.offsetParent); return r.length === 1 && r[0].dataset.modelId === 'delta/x1'; }, null, at + 'the filter to narrow to delta/x1 by name');
        await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace');
        await page.keyboard.type('De');
        const narrowed = await t.waitFor(page, () => { const r = Array.from(document.querySelectorAll('#__x-aimodellist [data-model-id]')).filter((b) => b.offsetParent).map((b) => b.dataset.modelId); return r.length === 2 && r; }, null, at + 'the filter "De"');
        t.expect(JSON.stringify(narrowed) === '["delta/x1","zeta/claude-like"]', at + 'filter "De" keeps delta and zeta (claude): ' + JSON.stringify(narrowed));
        // pick one: the field, the saved model and the highlight follow
        await t.press(page, '#__x-aimodellist [data-model-id="delta/x1"]');
        await t.waitFor(page, () => localStorage.getItem('noet.ai.model') === 'delta/x1', null, at + 'the picked model to be saved');
        const picked = await page.evaluate(() => ({ field: document.getElementById('__x-aimodel').value, sel: Array.from(document.querySelectorAll('#__x-aimodellist [aria-selected="true"]')).map((b) => b.dataset.modelId), ep: window.__noetExtras.AI.endpoint().model }));
        t.expect(picked.field === 'delta/x1' && picked.ep === 'delta/x1' && JSON.stringify(picked.sel) === '["delta/x1"]', at + 'pick sets the field, the endpoint and the highlight: ' + JSON.stringify(picked));
        if (size.touch) {
          const small = await page.evaluate(() => Array.from(document.querySelectorAll('#__x-aibrowse, #__x-aimodelq, #__x-aimodellist [data-model-id]')).filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect()).filter((r) => Math.min(r.width, r.height) < 44).length);
          t.expect(small === 0, at + 'Browse, the filter and every row are 44px targets (' + small + ' small)');
        }
        // a provider change clears the list (it belongs to the old endpoint)
        await t.press(page, '[data-ai-preset="custom"]');
        await t.waitFor(page, () => !document.querySelector('#__x-aimodels') || document.querySelector('#__x-aimodels').hidden, null, at + 'the list to clear on a provider change');
      }
      // proxy: the same list through the sealed island relay (PHP derives the /models path)
      const page = await t.open({ ...DESK, ls: { 'noet.ai.url': rig.up + '/cors/chat/completions', 'noet.ai.model': 'proxy-model', 'noet.ai.key': 'proxy-browse-key', 'noet.ai.proxykey': rig.aiKey } });
      await page.evaluate(() => { const E = window.NoetAiEndpoint, normal = E.normalizeUrl; E.normalizeUrl = (u, r) => normal(u, u.startsWith('http://127.0.0.1:') ? 'direct' : r); });
      await openAi(t, page);
      const wire = []; page.on('request', (r) => { if (r.url() === rig.proxy && r.method() === 'POST') wire.push(r); });
      const before = rig.seen.length;
      await t.click(page, '#__x-aibrowse');
      const ids = await t.waitFor(page, () => { const r = Array.from(document.querySelectorAll('#__x-aimodellist [data-model-id]')).map((b) => b.dataset.modelId); return r.length && r; }, null, 'the proxied model list');
      t.expect(JSON.stringify(ids) === JSON.stringify(AI_STUB_IDS), 'proxy: same sorted list');
      const hit = rig.seen[before];
      t.expect(rig.seen.length === before + 1 && hit.method === 'GET' && hit.url === '/cors/models' && hit.headers.authorization === 'Bearer proxy-browse-key', 'proxy: PHP GETs <prefix>/models with the key');
      t.expect(wire.length === 1 && Object.keys(JSON.parse(wire[0].postData())).sort().join(',') === 'ct,iv,v' && !wire[0].postData().includes('proxy-browse-key'), 'proxy: one sealed request');
    });
  } },
  { name: 'update: a new build offers Update and keeps unsaved typing', run: async (t) => {
    const offer = () => { const e = document.getElementById('__x-update'); if (!e) return null; const r = e.getBoundingClientRect(), gu = document.querySelector('.dk-gutter'), gr = gu && gu.offsetParent ? gu.getBoundingClientRect() : null; return r.width ? { text: e.textContent, l: r.left, r: r.right, b: r.bottom, w: innerWidth, h: innerHeight, gutter: gr ? gr.top : null } : null; };
    for (const size of [DESK, PHONE]) {
      const at = '@' + size.width + ' ';
      swBump = 'one-' + size.width;
      try {
        const page = await t.open({ ...size, sw: true });
        // first install: the worker claims the page — that is not an update
        await t.waitFor(page, () => !!navigator.serviceWorker.controller, null, at + 'the first worker to control the page', 15000);
        await sleep(500);
        t.expect(!(await page.locator('#__x-update').count()), at + 'no update offer on the first install');
        await page.evaluate(() => { window.__stillHere = 1; });
        // a deploy lands; the tab comes back into view -> the page re-checks, the new build takes over
        swBump = 'two-' + size.width;
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        const g = await t.waitFor(page, offer, null, at + 'the update offer', 15000);
        t.expect(g.text.includes('Update available') && g.text.includes('Update'), at + 'says "Update available" with an Update button: ' + g.text);
        if (size.touch) t.expect(g.l >= 8 && g.w - g.r >= 8 && g.h - g.b >= 40, at + 'phone: full width, above the bottom bar: ' + JSON.stringify(g));
        else t.expect(g.w - g.r <= 24 && g.w - g.r >= 8 && g.l > g.w / 2 && g.gutter !== null && g.gutter - g.b >= 43, at + 'desk: bottom-right, clear of the gutter and the docked bar (43px) above it: ' + JSON.stringify(g));
        await sleep(800);
        t.expect(await page.evaluate(() => window.__stillHere === 1), at + 'never reloads by itself');
        // type, then Update inside the 1 s save debounce: the text must survive the reload
        await t.press(page, '.tk-listitem[data-tk-id="d4"]');
        await t.waitFor(page, () => window.__noetApp.state.activeId === 'd4' && document.getElementById('ed').dataset.tkNote === 'd4', null, at + 'd4 open');
        await t.press(page, '#ed'); await page.keyboard.press('End'); await page.keyboard.type(' UPDATE-KEEP-7');
        t.expect(await page.evaluate(() => window.__noetApp.state.saveState === 'saving'), at + 'the edit is still inside its save debounce');
        const nav = page.waitForEvent('framenavigated', { timeout: 15000 });
        await t.press(page, '#__x-update .go');
        await nav;
        await t.waitFor(page, appReady, null, at + 'app boot after Update', 25000);
        const kept = await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'd4'); return n && n.html; }, null, at + 'd4 after reload');
        t.expect(kept.includes('UPDATE-KEEP-7'), at + 'typing just before Update is saved: ' + kept.slice(0, 120));
        t.expect(!(await page.evaluate(() => window.__stillHere)), at + 'Update reloaded');
        t.expect(!(await page.locator('#__x-update').count()), at + 'no offer once the new build is running');
      } finally { swBump = ''; }
    }
  } },
  { name: 'settings: work code link only on a signed-in cloud copy', run: async (t) => {
    // signed out (the local copy): no link
    const out = await t.open(DESK);
    await openSettings(t, out);
    t.expect(await wcLinks(out) === 0, 'signed out: no "Work sign-in code…" link');
    await out.close();
    // the work copy, even signed in: never (www too); a personal origin signed in the same way: shown
    for (const pageOrigin of ['https://noet.online', 'https://www.noet.online', 'https://server.example-tailnet.ts.net:5553']) {
      const page = await t.open({ ...DESK, pageOrigin });
      await fakeSession(page);
      await openSettings(t, page);
      const work = pageOrigin.endsWith('noet.online');
      t.expect(await wcLinks(page) === (work ? 0 : 1), 'link count on ' + pageOrigin + ' signed in: ' + (await wcLinks(page)) + ' (want ' + (work ? 0 : 1) + ')');
      t.expect(await page.evaluate(() => window.__noetExtras.gateCodeAvailable()) === !work, 'gateCodeAvailable() on ' + pageOrigin);
      await page.close();
    }
    // a real cloud copy (the test token on loopback): the link opens the panel
    await withGateSvc({}, async () => {
      const page = await t.open(DESK);
      await t.waitFor(page, () => window.__noetExtras.status().cloud.signedIn, null, 'signed in with the test token');
      await openWorkCode(t, page);
      t.expect(await page.evaluate(() => window.__noetApp.state.settingsOpen === true), 'Settings stays open under the panel');
      await page.close();
    });
  } },

  { name: 'workcode: panel shows the service\'s code', run: async (t) => {
    await withGateSvc({}, async () => {
      const page = await t.open(DESK);
      await t.waitFor(page, () => window.__noetExtras.status().cloud.signedIn, null, 'signed in with the test token');
      await openWorkCode(t, page);
      const got = await t.waitFor(page, () => { const c = document.getElementById('__x-wccode'), st = document.getElementById('__x-wcstat'); return c && c.textContent === '287 082' && { code: c.textContent, st: st.textContent }; }, null, 'the RFC 6238 code "287 082" (T=59)');
      t.expect(/^Valid for \d+ s$/.test(got.st), 'the status line counts down: "' + got.st + '"');
      const ff = await page.evaluate(() => getComputedStyle(document.getElementById('__x-wccode')).fontVariantNumeric);
      t.expect(/tabular-nums/.test(ff), 'tabular figures (' + ff + ')');
    });
  } },

  { name: 'workcode: refetches at rollover', run: async (t) => {
    await withGateSvc({}, async () => {
      const page = await t.open(DESK);
      const calls = countGateCalls(page);
      await t.waitFor(page, () => window.__noetExtras.status().cloud.signedIn, null, 'signed in with the test token');
      await openWorkCode(t, page);
      await t.waitFor(page, () => (document.getElementById('__x-wccode') || {}).textContent === '287 082', null, 'the first code');
      const first = calls.n;
      const end = Date.now() + 3000;
      while (calls.n <= first && Date.now() < end) await sleep(100);
      t.expect(calls.n > first, 'a second request when the period (1 s left) rolled over: ' + calls.n + ' request(s) in 3 s');
    });
  } },

  { name: 'workcode: closing the panel stops fetching', run: async (t) => {
    await withGateSvc({}, async () => {
      const page = await t.open(DESK);
      const calls = countGateCalls(page);
      await t.waitFor(page, () => window.__noetExtras.status().cloud.signedIn, null, 'signed in with the test token');
      await openWorkCode(t, page);
      await t.waitFor(page, () => (document.getElementById('__x-wccode') || {}).textContent === '287 082', null, 'the first code');
      await page.keyboard.press('Escape');
      await t.waitFor(page, () => !document.getElementById('__x-panel') && window.__noetApp.state.settingsOpen === true, null, 'Esc to close the panel, Settings still open');
      await sleep(300);   // a request already in flight at Esc may still leave
      const at = calls.n;
      await sleep(3000);
      t.expect(calls.n === at, 'no request for 3 s after closing (' + (calls.n - at) + ' left)');
    });
  } },

  { name: 'workcode: 403 / 503 show their named lines', run: async (t, run) => {
    const mark = run.sink.length;
    const line = async (want) => {
      const page = await t.open(DESK);
      await t.waitFor(page, () => window.__noetExtras.status().cloud.signedIn, null, 'signed in with the test token');
      await openWorkCode(t, page);
      const got = await t.waitFor(page, (w) => { const st = document.getElementById('__x-wcstat'); return st && st.textContent !== 'Fetching…' && st.textContent; }, null, 'the status line');
      t.expect(got === want, 'status "' + got + '" (want "' + want + '")');
      t.expect(await page.evaluate(() => document.getElementById('__x-wccode').textContent) === '— — —', 'no code shown');
      await page.close();
    };
    await withGateSvc({ NOET_GATE_USER_IDS: 'someone-else' }, () => line('This account cannot issue work codes.'));
    await withGateSvc({ NOET_GATE_TOTP_SECRET: undefined }, () => line('Not configured on the sync server.'));
    // signed in, but the service does not answer (a personal copy off the tailnet)
    cloudSvc = { url: 'http://127.0.0.1:9', token: TOK_A };
    try { await line('Can\'t reach the sync server from this network.'); } finally { cloudSvc = null; }
    dropExpected(run, mark, /Failed to load resource|gate\/code|127\.0\.0\.1:9|Could not connect|ERR_CONNECTION_REFUSED/);
  } },

  { name: 'sync: no GitHub sign-in on the work copy', run: async (t) => {
    for (const pageOrigin of ['https://noet.online', 'https://www.noet.online', 'https://server.example-tailnet.ts.net:5553']) {
      const work = pageOrigin.endsWith('noet.online');
      const page = await t.open({ ...DESK, pageOrigin });
      await openSettings(t, page);
      await t.click(page, '.dk-node-away .dk-setlink', 'Clipboard & cloud sign-in…');
      await t.waitFor(page, () => { const p = document.getElementById('__x-panel'); return !!p && p.dataset.kind === 'sync'; }, null, 'the sync panel');
      const p = await page.evaluate(() => { const c = document.querySelector('#__x-panel .card'); const b = document.getElementById('__x-csign');
        return { gh: /Sign in with GitHub/.test(c.textContent), btn: b ? b.textContent : null, note: !!document.getElementById('__x-cwork') }; });
      if (work) t.expect(!p.gh && p.btn === null && p.note, pageOrigin + ': no GitHub sign-in offered, the work-copy note instead (' + JSON.stringify(p) + ')');
      else t.expect(p.gh && p.btn === 'Sign in with GitHub' && !p.note, pageOrigin + ': "Sign in with GitHub" offered (' + JSON.stringify(p) + ')');
      if (work) {
        // and the sign-in itself refuses here, whatever calls it
        await page.evaluate(() => window.__noetExtras.Cloud.signIn());
        await t.waitFor(page, () => /Personal sign-in is not offered on the work copy/.test(document.getElementById('__x-toasts').textContent), null, pageOrigin + ': Cloud.signIn() refuses with a toast');
      }
      await page.close();
    }
  } },

  /* ---- keyboard (2026-10-07): ⌘F finds in the open note, ⌘⇧F and / search all notes, e archives
     (a focused row's note, else the open one), w closes the tab, j / k move through the index ---- */
  { name: 'find: ⌘F finds in the note, not the all-notes search', run: async (t) => {
    const seed = seedState();
    seed.notes[0].html = FIND_HTML;
    const page = await t.open(Object.assign({}, DESK, { seed }));
    const before = await page.evaluate(() => { const n = window.__noetApp.state.notes.find((x) => x.id === 'd1'); return { html: n.html, updated: n.updated, dom: document.getElementById('ed').innerHTML }; });
    const bar = () => page.evaluate(() => {
      const b = document.querySelector('.dk-find'), a = document.activeElement, H = window.CSS && CSS.highlights;
      const all = H && H.get('tk-find'), cur = H && H.get('tk-find-cur'), r = cur && cur.size ? Array.from(cur)[0] : null;
      const rr = r ? r.getBoundingClientRect() : null, sc = document.querySelector('.dk-scroll').getBoundingClientRect();
      return { open: b.getAttribute('data-open'), shown: getComputedStyle(b).display !== 'none', count: document.querySelector('.dk-findn').textContent,
        inFind: !!a && a.classList.contains('dk-findq'), inSearch: !!a && !!a.closest('.tk-searchbox'), query: window.__noetApp.state.query,
        api: !!H, all: all ? all.size : 0, curText: r ? r.toString() : '', curInB: !!r && !!r.startContainer.parentElement.closest('b') && !r.endContainer.parentElement.closest('b'),
        curLast: !!r && !!r.startContainer.parentElement.closest('.find-last'), inView: !!rr && rr.top >= sc.top && rr.bottom <= sc.bottom,
        val: a && a.value, selAll: !!a && a.selectionStart === 0 && a.selectionEnd === (a.value || '').length };
    });
    const count = (want, what) => t.waitFor(page, (w) => document.querySelector('.dk-findn').textContent === w, want, what + ' (count "' + want + '")');
    await page.keyboard.press('ControlOrMeta+f');
    await t.waitFor(page, () => document.querySelector('.dk-find').getAttribute('data-open') === '1' && document.activeElement.classList.contains('dk-findq'), null, '⌘F to open the find bar with its field focused');
    let b = await bar();
    /* the bar sits below the note header: More (and the rest of the header) stays clickable */
    const more = await page.evaluate(() => { const m = document.querySelector('.dk-morebtn').getBoundingClientRect(), f = document.querySelector('.dk-find').getBoundingClientRect();
      const hit = document.elementFromPoint(m.left + m.width / 2, m.top + m.height / 2);
      return { apart: m.right <= f.left || f.right <= m.left || m.bottom <= f.top || f.bottom <= m.top, hitMore: !!hit && !!hit.closest('.dk-morebtn'), more: [m.left, m.top, m.right, m.bottom].map(Math.round), find: [f.left, f.top, f.right, f.bottom].map(Math.round) }; });
    t.expect(more.apart && more.hitMore, 'the find bar does not cover the header\'s More button: rects apart and More is what sits at its centre (' + JSON.stringify(more) + ')');
    t.expect(b.shown && !b.inSearch && b.query === '', '⌘F opens the in-note find bar, NOT the sidebar search (' + JSON.stringify(b) + ')');
    await page.keyboard.type('apple');
    await count('1 of 5', 'typing "apple" to count the five matches in the note');
    b = await bar();
    t.expect(b.api && b.all === 5 && b.curText.toLowerCase() === 'apple', 'every match and the current one are painted as CSS highlights (' + JSON.stringify(b) + ')');
    await page.keyboard.press('Enter');
    await count('2 of 5', 'Enter to step to the next match');
    b = await bar();
    t.expect(b.curInB && b.curText === 'apple', 'match 2 spans <b>app</b>le: it starts inside the <b> and ends outside it (' + JSON.stringify(b) + ')');
    await page.keyboard.press('ControlOrMeta+g');
    await count('3 of 5', '⌘G to step forward');
    await page.keyboard.press('ControlOrMeta+Shift+g');
    await count('2 of 5', '⌘⇧G to step back');
    await page.keyboard.press('Shift+Enter');
    await count('1 of 5', 'Shift+Enter to step back');
    await page.keyboard.press('Shift+Enter');
    await count('5 of 5', 'Shift+Enter on the first match to wrap to the last');
    await page.keyboard.press('Enter');
    await count('1 of 5', 'Enter on the last match to wrap to the first');
    await page.keyboard.press('Shift+Enter');
    await count('5 of 5', 'Shift+Enter to wrap back to the last');
    b = await bar();
    t.expect(b.curLast && b.inView, 'the last match (far down the note) is scrolled into view (' + JSON.stringify(b) + ')');
    await page.keyboard.press('ControlOrMeta+f');
    b = await bar();
    t.expect(b.open === '1' && b.inFind && b.val === 'apple' && b.selAll, '⌘F with the bar open re-focuses its field and selects the query (' + JSON.stringify(b) + ')');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => document.querySelector('.dk-find').getAttribute('data-open') === '0', null, 'Esc to close the find bar');
    const after = await page.evaluate(() => { const s = window.getSelection(), H = window.CSS && CSS.highlights, a = document.activeElement;
      return { focus: a && a.id, sel: s.toString(), inLast: !!s.anchorNode && !!(s.anchorNode.nodeType === 3 ? s.anchorNode.parentElement : s.anchorNode).closest('.find-last'),
        hl: H ? ((H.get('tk-find') || { size: 0 }).size + (H.get('tk-find-cur') || { size: 0 }).size) : -1, shown: getComputedStyle(document.querySelector('.dk-find')).display !== 'none' }; });
    t.expect(after.focus === 'ed' && after.sel === 'apple' && after.inLast && after.hl === 0 && !after.shown, 'Esc returns the focus to the note with the current match selected and clears the highlights (' + JSON.stringify(after) + ')');
    /* the note was never touched: same html, same updated stamp, same DOM, nothing saving */
    await sleep(1500);
    const now = await page.evaluate(() => { const n = window.__noetApp.state.notes.find((x) => x.id === 'd1'); return { html: n.html, updated: n.updated, dom: document.getElementById('ed').innerHTML, save: window.__noetApp.state.saveState }; });
    t.expect(now.html === before.html && now.updated === before.updated && now.dom === before.dom && now.save === 'saved', 'a find leaves the note untouched: html, updated and #ed\'s DOM unchanged (' + JSON.stringify({ same: [now.html === before.html, now.updated === before.updated, now.dom === before.dom], save: now.save }) + ')');
    /* reopened: the selection seeds the query; no match across a <br>; a new query counts afresh */
    await page.keyboard.press('ControlOrMeta+f');
    await count('1 of 5', 'reopening with "apple" selected to seed the query');
    await page.keyboard.press('ArrowRight');   // to the end of the seeded query (End does nothing in a WebKit field on macOS)
    await page.keyboard.type('sauce');
    await count('No matches', '"applesauce" not to match across the <br> in "APPLE<br>sauce"');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('E PIE');
    await count('1 of 1', 'a new query, any case, to count afresh');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => document.querySelector('.dk-find').getAttribute('data-open') === '0' && document.activeElement.id === 'ed' && window.getSelection().toString() === 'e pie', null, 'Esc to leave "e pie" selected in the note');
  } },

  { name: 'find: re-runs on edit and on note change', run: async (t) => {
    const page = await t.open(DESK);
    const st = () => page.evaluate(() => { const H = window.CSS && CSS.highlights, cur = H && H.get('tk-find-cur'), r = cur && cur.size ? Array.from(cur)[0] : null;
      return { count: document.querySelector('.dk-findn').textContent, curIn: r ? document.getElementById('ed').contains(r.startContainer) : false, note: document.getElementById('ed').dataset.tkNote, open: document.querySelector('.dk-find').getAttribute('data-open') }; });
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('marker');
    await t.waitFor(page, () => document.querySelector('.dk-findn').textContent === '1 of 1', null, '"marker" to match once in Desk note one');
    await t.click(page, '#ed p');
    await page.keyboard.press('End');
    await page.keyboard.type(' marker');
    await t.waitFor(page, () => document.querySelector('.dk-findn').textContent === '1 of 2', null, 'typing another "marker" in the note to re-run the search (1 of 2)');
    await t.click(page, '.tk-listitem[data-tk-id="d3"]');
    await t.waitFor(page, () => document.getElementById('ed').dataset.tkNote === 'd3', null, 'Desk note three to open');
    await t.waitFor(page, () => document.querySelector('.dk-findn').textContent === '1 of 1', null, 'the search to re-run on the new note (1 of 1)');
    const s = await st();
    t.expect(s.open === '1' && s.curIn && s.note === 'd3', 'the bar stays open and the current match is in the new note\'s text (' + JSON.stringify(s) + ')');
    const saved = await page.evaluate(() => window.__noetApp.state.notes.find((n) => n.id === 'd1').html);
    t.expect(/marker marker/.test(saved) || (saved.match(/marker/g) || []).length === 2, 'the edit made while the bar was open was saved into Desk note one (' + saved + ')');
  } },

  { name: 'find: ⌘F works on the phone layout', run: async (t) => {
    const page = await t.open(PHONE);
    await t.tap(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => document.documentElement.getAttribute('data-tk-pane') === 'editor' && document.getElementById('ed').dataset.tkNote === 'd2', null, 'Desk note two to open in the editor pane');
    await page.keyboard.press('ControlOrMeta+f');
    await t.waitFor(page, () => document.querySelector('.dk-find').getAttribute('data-open') === '1' && document.activeElement.classList.contains('dk-findq'), null, '⌘F from a hardware keyboard to open the find bar at 390');
    await page.keyboard.type('PLAIN');
    await t.waitFor(page, () => document.querySelector('.dk-findn').textContent === '1 of 1', null, '"PLAIN" to match once');
    const b = await page.evaluate(() => { const r = document.querySelector('.dk-find').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth, h: r.height }; });
    t.expect(b.l >= 0 && b.r <= b.w && b.h > 0, 'the find bar fits the phone\'s width (' + JSON.stringify(b) + ')');
    await page.keyboard.press('Escape');
    await t.waitFor(page, () => document.querySelector('.dk-find').getAttribute('data-open') === '0' && window.getSelection().toString().toLowerCase() === 'plain', null, 'Esc to close it with the match selected');
  } },

  { name: 'keys: ⌘⇧F and / focus the all-notes search', run: async (t) => {
    const page = await t.open(DESK);
    const inSearch = () => page.evaluate(() => { const a = document.activeElement; return !!a && a.tagName === 'INPUT' && !!a.closest('.tk-rail .tk-searchbox'); });
    await t.click(page, '#ed p');
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await t.waitFor(page, () => { const a = document.activeElement; return !!a && !!a.closest('.tk-rail .tk-searchbox'); }, null, '⌘⇧F (from inside the note) to focus the sidebar search');
    t.expect((await page.evaluate(() => document.querySelector('.dk-find').getAttribute('data-open'))) !== '1', '⌘⇧F does not open the in-note find bar');
    /* / from a focused row (not typing) */
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => document.activeElement && document.activeElement.getAttribute('data-tk-id') === 'd2', null, 'the clicked row to keep the focus');
    await page.keyboard.press('/');
    await t.waitFor(page, () => { const a = document.activeElement; return !!a && !!a.closest('.tk-rail .tk-searchbox'); }, null, 'a bare / to focus the sidebar search');
    const q = await page.evaluate(() => ({ q: window.__noetApp.state.query, v: document.activeElement.value }));
    t.expect(q.q === '' && q.v === '', 'the / is used up, not typed into the search field (' + JSON.stringify(q) + ')');
    await page.keyboard.type('five');
    await t.waitFor(page, () => window.__noetApp.state.query === 'five' && document.querySelectorAll('.tk-listitem[data-tk-id]').length === 1, null, 'typing after / to filter the index');
    t.expect(await inSearch(), 'the search field keeps the focus');
  } },

  { name: 'keys: e on a focused row archives that row, j/k move', run: async (t) => {
    const page = await t.open(DESK);
    const S = () => page.evaluate(() => { const st = window.__noetApp.state, a = document.activeElement;
      return { focus: a && a.getAttribute ? a.getAttribute('data-tk-id') : null, active: st.activeId, tabs: st.tabs.slice(), arch: st.notes.filter((n) => n.archived).map((n) => n.id).sort(),
        rows: Array.from(document.querySelectorAll('.tk-listitem[data-tk-id]')).map((r) => r.getAttribute('data-tk-id')) }; });
    const focusOn = (id, what) => t.waitFor(page, (i) => document.activeElement && document.activeElement.getAttribute('data-tk-id') === i, id, what);
    await t.click(page, '.tk-listitem[data-tk-id="d2"]');
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd2', null, 'the clicked row d2 to open');
    await focusOn('d2', 'row d2 to keep the focus');
    await page.keyboard.press('j');
    await focusOn('d3', 'j to move the focus down to d3');
    await page.keyboard.press('j');
    await focusOn('d4', 'j again to d4');
    await page.keyboard.press('k');
    await focusOn('d3', 'k to move the focus up to d3');
    let s = await S();
    t.expect(s.active === 'd2' && JSON.stringify(s.arch) === '[]', 'j / k only move the focus: nothing opens, nothing is archived (' + JSON.stringify(s) + ')');
    /* e on d3, which is NOT the open note */
    await page.keyboard.press('e');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd3') || {}).archived === true, null, 'e on row d3 to archive d3');
    await focusOn('d4', 'the focus to land on the next row, d4');
    s = await S();
    t.expect(s.active === 'd2' && JSON.stringify(s.arch) === '["d3"]' && !s.rows.includes('d3') && JSON.stringify(s.tabs).includes('d2'), 'only d3 was archived; the open note d2 and its tab are untouched (' + JSON.stringify(s) + ')');
    await page.keyboard.press('e');
    await focusOn('d5', 'a second e to archive d4 and move on to d5');
    /* e on the open note's row */
    await page.keyboard.press('k');
    await focusOn('d2', 'k to go back up to d2 (d3 and d4 have left the list)');
    await page.keyboard.press('e');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd2') || {}).archived === true && window.__noetApp.state.activeId === 'd5', null, 'e on the open note\'s row to archive it and open the next listed note, d5');
    await focusOn('d5', 'the focus to move to the next row, d5');
    /* the last row: the focus goes back to the previous one */
    await page.keyboard.press('End');
    await focusOn('d6', 'End to reach the last row, d6');
    await page.keyboard.press('e');
    await focusOn('d5', 'e on the last row to move the focus up to d5');
    s = await S();
    t.expect(JSON.stringify(s.arch) === '["d2","d3","d4","d6"]' && JSON.stringify(s.rows) === '["d1","d5"]', 'exactly d2, d3, d4 and d6 are archived (' + JSON.stringify(s) + ')');
    /* in the Archived view e unarchives the focused row's note */
    await page.evaluate(() => window.__noetApp.setState({ sel: 'archived' }));
    await t.waitFor(page, () => document.querySelectorAll('.tk-listitem[data-tk-id]').length === 4, null, 'the Archived view to list the four notes');
    await page.evaluate(() => document.querySelector('.tk-listitem[data-tk-id]').focus());
    const first = await page.evaluate(() => document.activeElement.getAttribute('data-tk-id'));
    await page.keyboard.press('e');
    await t.waitFor(page, (id) => (window.__noetApp.state.notes.find((n) => n.id === id) || {}).archived === false, first, 'e in the Archived view to unarchive the focused row (' + first + ')');
  } },

  { name: 'keys: e typed in the note inserts text, archives nothing', run: async (t) => {
    const page = await t.open(DESK);
    await t.click(page, '#ed p');
    await page.keyboard.press('End');
    await page.keyboard.type(' eawjk');
    await t.waitFor(page, () => { const n = window.__noetApp.state.notes.find((x) => x.id === 'd1'); return window.__noetApp.state.saveState === 'saved' && /eawjk/.test(n.html); }, null, 'the typed "eawjk" to be saved into the note', 6000);
    await t.click(page, '#title');
    await page.keyboard.press('End');
    await page.keyboard.type('e');
    await t.waitFor(page, () => document.getElementById('title').textContent === 'Desk note onee', null, 'an e typed in the title to land there');
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('e');
    await sleep(300);
    const s = await page.evaluate(() => { const st = window.__noetApp.state; return { active: st.activeId, tabs: st.tabs, arch: st.notes.filter((n) => n.archived).map((n) => n.id), find: document.querySelector('.dk-findq').value }; });
    t.expect(s.active === 'd1' && JSON.stringify(s.tabs) === '["d1"]' && s.arch.length === 0 && s.find === 'e', 'typing e / a / w in the note, the title or the find field archives and closes nothing (' + JSON.stringify(s) + ')');
  } },

  { name: 'keys: e archives and w closes the open note when not typing', run: async (t) => {
    const seed = seedState(); seed.tabs = ['d1', 'd2', 'd3']; seed.activeId = 'd3';
    const page = await t.open(Object.assign({}, DESK, { seed }));
    await t.click(page, page.locator('.tk-tabs .dk-tab').filter({ hasText: 'Desk note two' }).locator('.dk-tablabel'), 'Desk note two\'s tab');
    /* the focus is on the tab button (Chromium) or the page (WebKit: a click does not focus a button) — not typing either way */
    await t.waitFor(page, () => { const a = document.activeElement; return window.__noetApp.state.activeId === 'd2' && !!a && a.id !== 'ed' && a.id !== 'title' && a.tagName !== 'INPUT'; }, null, 'd2 to open with the focus outside the note and any field');
    await page.keyboard.press('w');
    await t.waitFor(page, () => JSON.stringify(window.__noetApp.state.tabs) === '["d1","d3"]', null, 'w to close the open tab (d2)');
    const s1 = await page.evaluate(() => ({ active: window.__noetApp.state.activeId, arch: window.__noetApp.state.notes.filter((n) => n.archived).length }));
    t.expect(s1.active === 'd3' && s1.arch === 0, 'w closed the tab without archiving anything (' + JSON.stringify(s1) + ')');
    await page.keyboard.press('e');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd3') || {}).archived === true, null, 'e (focus not in the list) to archive the open note d3');
    /* archiving the open note opens the NEXT note in the list (d4), not the last tab (d1) — 2026-11-05 */
    await t.waitFor(page, () => window.__noetApp.state.activeId === 'd4', null, 'archiving d3 to open the next listed note, d4 (not the last tab, d1)');
    await page.keyboard.press('a');
    await t.waitFor(page, () => (window.__noetApp.state.notes.find((n) => n.id === 'd4') || {}).archived === true && window.__noetApp.state.activeId === 'd5', null, 'a to archive the open note d4 and open the next one, d5');
  } },

  /* ---- noet://open?q= (source-app/noet-openlink.js): Capacitor.Plugins.App is stubbed BEFORE the
     page scripts run, so the launch URL is delivered the way iOS delivers it on a cold start --- */
  ...OPENLINK_CHECKS,

  ...NEWS_CHECKS,

  ...ATT_CHECKS,

  ...SIZE_CHECKS,
  ...DATA_CHECKS,

  { name: 'console: no runtime warnings', run: async (t, run) => {
    const desk = await t.open(DESK);
    await t.click(desk, '.tk-listitem[data-tk-id="d4"]');
    await t.waitFor(desk, () => window.__noetApp.state.activeId === 'd4', null, 'a note to open at 1440');
    await t.click(desk, '#ed');
    await desk.keyboard.type('x');
    await t.waitFor(desk, () => document.getElementById('ed').textContent.includes('x'), null, 'a keystroke to land in #ed');
    const phone = await t.open(PHONE);
    await t.tap(phone, '.tk-listitem[data-tk-id="d5"]');
    await t.waitFor(phone, () => document.documentElement.getAttribute('data-tk-pane') === 'editor', null, 'a note to open at 390');
    await sleep(600);   // let late async boot work (extras, store) log if it is going to
    t.expect(run.pages >= 2, 'at least two pages were watched (' + run.pages + ')');
    const bad = run.sink.filter((m) => m.type === 'error' || m.type === 'pageerror' || (/\[dc-runtime\]/.test(m.text) && m.type !== 'info' && m.type !== 'log' && m.type !== 'debug'));
    t.expect(bad.length === 0, bad.length + ' console error(s) / [dc-runtime] warning(s) across ' + run.pages + ' pages: ' + bad.slice(0, 4).map((m) => m.type + ': ' + m.text).join(' | '));
  } }
];

/* ------------------------------------------------------------------ runner ---- */
const args = process.argv.slice(2);
if (args.includes('--list')) { CHECKS.forEach((c) => console.log(c.name)); web.close(); process.exit(0); }
const wanted = args.filter((a) => !a.startsWith('--'));
const names = CHECKS.map((c) => c.name);
if (new Set(names).size !== names.length) die('duplicate check names');
if (CHECKS.length !== EXPECTED_CHECKS) die('the registry holds ' + CHECKS.length + ' checks but EXPECTED_CHECKS is ' + EXPECTED_CHECKS + ' — raise it by hand when you add a check');
const unknown = wanted.filter((w) => !names.includes(w));
if (unknown.length) die('unknown check name(s): ' + unknown.map((u) => '"' + u + '"').join(', ') + ' — see --list');
const selected = wanted.length ? CHECKS.filter((c) => wanted.includes(c.name)) : CHECKS;
const ENGINES = (process.env.ENGINES || 'chromium,webkit').split(',').map((s) => s.trim()).filter(Boolean);
for (const e of ENGINES) if (!['chromium', 'webkit'].includes(e)) die('unknown engine "' + e + '"');
const expectedRuns = (wanted.length ? new Set(wanted).size : EXPECTED_CHECKS) * ENGINES.length;

console.log('desk-ui: ' + APP + ' on ' + origin + ' — ' + selected.length + ' check(s) x ' + ENGINES.join(' + '));
let ran = 0; const fails = []; const external = new Set();
for (const engine of ENGINES) {
  let browser;
  try { browser = await pw[engine].launch(); }
  catch (e) { web.close(); die('engine ' + engine + ' could not launch — NOT skipped: ' + String(e.message).split('\n')[0]); }
  const run = { engine, browser, sink: [], external, contexts: [], pages: 0 };
  const t = makeToolkit(run);
  for (const c of selected) {
    const label = '[' + engine + '] ' + c.name;
    try { await c.run(t, run); console.log('PASS ' + label); }
    catch (e) { const why = String(e && e.message || e).split('\n')[0].slice(0, 400); console.log('FAIL ' + label + ' — ' + why); fails.push(label); }
    ran++;
    for (const ctx of run.contexts.splice(0)) await ctx.close().catch(() => {});
  }
  await browser.close();
}
web.close();
if (external.size) console.log('external hosts requested (answered locally, nothing left this machine): ' + [...external].sort().join(', '));
console.log('checks run: ' + ran + ' (expected ' + expectedRuns + ')');
if (ran !== expectedRuns) die('ran ' + ran + ' checks, expected ' + expectedRuns);
console.log(fails.length ? 'RESULT FAIL ' + fails.length + ' of ' + ran : 'RESULT PASS ' + ran + ' of ' + ran);
process.exit(fails.length ? 1 : 0);
