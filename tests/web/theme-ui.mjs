/* Theme module in a REAL engine (Option D Track A): Playwright Chromium running source-app
 * from its own static server, cloud off (work-copy shape, zero service calls).
 *
 *   1  boot: no console errors, no page errors, no [dc-runtime] warnings
 *   2  the default theme (Mocha + mauve) writes the legacy tokens the golden fixture pins
 *      AND the new role tokens onto <html>
 *   3  Settings lists six themes; a real click on Honey flips --sheet-bg to #FDFCF9, the
 *      saved accent (mauve, which Honey does not offer) renders as Honey yellow without
 *      being rewritten, and only Honey's four accents are offered
 *   4  the choice survives a reload, and state.accent is still the saved key
 *   5  a real click on Coral then back on Mocha: Mocha shows its own nine accents and the
 *      accent chosen under Honey (red) carries over as Mocha red
 *
 *   node tests/web/theme-ui.mjs        (exit 0 = PASS)
 * Expected values are typed out here, not read from noet-theme.js.
 * Needs playwright (resolved from another app's node_modules, as the other web checks). */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..', '..', 'source-app');
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const REG = JSON.parse(readFileSync(new URL('../ports.json', import.meta.url), 'utf8'));
const WEB_PORT = Number(process.env.NOET_WEB_PORT || REG.project_port_blocks.noet.test_web_local);
const origin = 'http://127.0.0.1:' + WEB_PORT;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.css': 'text/css' };
const cfgSrc = readFileSync(new URL('../fixtures/sync-config.js', import.meta.url), 'utf8')
  .replace(/serviceUrl:[^\n]*,/, ("serviceUrl: 'http://127.0.0.1:9/none'") + ',')
  .replace(/relayUrl:\s*'[^']*'/, "relayUrl: 'http://127.0.0.1:9/disabled'");
const served = [];
const web = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, origin).pathname); if (p === '/') p = '/Notes.dc.html';
  const h = { 'Cache-Control': 'no-store' };
  served.push(p);
  if (p === '/changelog.json') { res.writeHead(200, Object.assign(h, { 'Content-Type': 'application/json' })); return res.end('{}'); }   // What's New: no popup over this harness's library (desk-ui's news: checks own it)
  if (p === '/sync-config.js') { res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES['.js'] })); return res.end(cfgSrc); }
  const f = path.join(APP, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(APP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404, h); return res.end('nf'); }
  res.writeHead(200, Object.assign(h, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' })); res.end(readFileSync(f));
});
await new Promise((r) => web.listen(WEB_PORT, '127.0.0.1', r));

let failed = 0, ran = 0;
const check = (name, got, want) => {
  ran++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '  = ' + JSON.stringify(got) : '\n        got  ' + JSON.stringify(got) + '\n        want ' + JSON.stringify(want)));
};

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  const page = await ctx.newPage();
  const noise = [];
  // the one tolerated line is this harness's own doing (serviceWorkers: 'block', so a cached
  // build can never stand in for the files on disk)
  const OWN = 'Service Worker registration blocked by Playwright';
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning' || /\[dc-runtime\]/.test(m.text())) && m.text() !== OWN) noise.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => noise.push('pageerror: ' + e.message));

  const cssVar = (name) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
  const vars = async (names) => { const o = {}; for (const n of names) o[n] = await cssVar(n); return o; };
  const boot = async () => {
    await page.waitForFunction(() => window.__noetApp && window.__noetApp.state && window.__noetApp.state.ready !== false
      && getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() !== '', null, { timeout: 20000 });
    await page.waitForSelector('.tk-rail');
  };
  const state = () => page.evaluate(() => ({ flavor: window.__noetApp.state.flavor, accent: window.__noetApp.state.accent }));
  const openSettings = async () => {
    await page.locator('.tk-rail').getByText('Settings', { exact: true }).click();
    await page.waitForSelector('.tk-flavors');
  };
  // the Accent block's swatches (phase 6: .dk-accents, each a button titled with the accent's name)
  const accentTitles = () => page.evaluate(() => [...document.querySelectorAll('.dk-accents button')].map((b) => b.title));

  // ---- 1 + 2: boot, default theme ----
  await page.goto(origin + '/');
  await boot();
  check('1  theme script was requested', served.includes('/noet-theme.js'), true);
  check('1  window.NoetTheme is the module', await page.evaluate(() => typeof window.NoetTheme.roles), 'function');
  check('2  default state', await state(), { flavor: 'mocha', accent: 'mauve' });
  check('2  legacy tokens on <html> (golden: mocha/mauve)',
    await vars(['--accent', '--bg', '--editorbg', '--rail', '--sel', '--pill', '--onaccent', '--railborder']),
    { '--accent': '#cba6f7', '--bg': '#181825', '--editorbg': '#1e1e2e', '--rail': '#11111b', '--sel': 'rgba(203,166,247,0.16)',
      '--pill': 'rgba(49,50,68,0.62)', '--onaccent': '#11111b', '--railborder': '#313244' });
  check('2  new role tokens on <html>',
    await vars(['--sheet-bg', '--index-bg', '--rail-bg', '--text-2', '--line', '--accent-ink', '--sel-weight', '--primary-bg']),
    { '--sheet-bg': '#1e1e2e', '--index-bg': '#181825', '--rail-bg': '#11111b', '--text-2': '#bac2de', '--line': 'rgba(205,214,244,0.07)',
      '--accent-ink': '#cba6f7', '--sel-weight': '600', '--primary-bg': '#cba6f7' });
  check('2  body background is the legacy bg', await page.evaluate(() => document.body.style.background), 'rgb(24, 24, 37)');

  // ---- 3: Honey through the settings UI, real clicks ----
  await openSettings();
  check('3  six theme cards', await page.locator('.tk-flavors > button').allInnerTexts().then((a) => a.map((s) => s.trim())),
    ['Latte', 'Frappé', 'Macchiato', 'Mocha', 'Letterpress', 'Honey']);
  check('3  Mocha offers nine accents', await accentTitles(), ['Mauve', 'Blue', 'Teal', 'Green', 'Yellow', 'Peach', 'Red', 'Pink', 'Ember']);
  await page.locator('.tk-flavors > button', { hasText: 'Honey' }).click();
  await page.waitForFunction(() => window.__noetApp.state.flavor === 'honey');
  await page.waitForTimeout(300);
  check('3  Honey tokens after the click',
    await vars(['--sheet-bg', '--editorbg', '--bg', '--rail', '--text', '--accent', '--accent-ink', '--primary-bg', '--sel-weight', '--appfont']),
    { '--sheet-bg': '#FDFCF9', '--editorbg': '#FDFCF9', '--bg': '#F7F5F0', '--rail': '#F2EFE8', '--text': '#1B1A16', '--accent': '#EBA21A',
      '--accent-ink': '#7f570e', '--primary-bg': '#1B1A16', '--sel-weight': '700', '--appfont': '' });
  check('3  saved accent is NOT rewritten', await state(), { flavor: 'honey', accent: 'mauve' });
  check('3  Honey offers only its four accents', await accentTitles(), ['Honey', 'Coral', 'Leaf', 'Blue']);
  if (process.env.NOET_SHOT) await page.screenshot({ path: process.env.NOET_SHOT });
  check('3  the editor really paints Honey paper', await page.evaluate(() => {
    const el = document.querySelector('#ed'); let n = el;
    while (n && getComputedStyle(n).backgroundColor === 'rgba(0, 0, 0, 0)') n = n.parentElement;
    return n ? getComputedStyle(n).backgroundColor : null;
  }), 'rgb(253, 252, 249)');

  // ---- 4: reload ----
  await page.waitForTimeout(1200);           // let persist() land in the store
  await page.reload();
  await boot();
  check('4  after reload: state', await state(), { flavor: 'honey', accent: 'mauve' });
  check('4  after reload: tokens', await vars(['--sheet-bg', '--accent']), { '--sheet-bg': '#FDFCF9', '--accent': '#EBA21A' });

  // ---- 5: accent under Honey, then back to Mocha ----
  await openSettings();
  await page.locator('button[title="Coral"]').click();
  await page.waitForFunction(() => window.__noetApp.state.accent === 'red');
  check('5  Coral', await vars(['--accent', '--accent-ink']), { '--accent': '#E0553A', '--accent-ink': '#792e1f' });
  await page.locator('.tk-flavors > button', { hasText: 'Mocha' }).click();
  await page.waitForFunction(() => window.__noetApp.state.flavor === 'mocha');
  await page.waitForTimeout(300);
  check('5  back on Mocha: red carries over, legacy values intact',
    await vars(['--accent', '--sel', '--bg', '--sheet-bg']),
    { '--accent': '#f38ba8', '--sel': 'rgba(243,139,168,0.16)', '--bg': '#181825', '--sheet-bg': '#1e1e2e' });
  check('5  Mocha offers nine accents again', (await accentTitles()).length, 9);

  check('1  no console errors / warnings / [dc-runtime] output / page errors', noise, []);
} finally {
  await browser.close();
  web.close();
}
console.log('\n' + (ran - failed) + '/' + ran + ' checks passed');
if (ran !== 18) { console.log('FAIL  expected 18 checks, ran ' + ran); process.exit(1); }
process.exit(failed ? 1 : 0);
