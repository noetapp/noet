/* What a person with no support sees when a backup, an export or sync fails, in real Chromium on a
 * local-only copy: what happened, that the notes are safe, what to do, and a button that does it.
 *
 *   node tests/web/errors.mjs
 *   PLAYWRIGHT_FROM=/path/to/package.json   where to resolve playwright from
 *   SHOTS=/some/dir                         save screenshots
 *
 * The folder and the save dialog are private-filesystem handles made to fail on request.
 * exit 0 = PASS, 1 = a check FAILED, 2 = harness. */
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;
const APP = path.resolve(process.env.APP_DIR || path.join(ROOT, 'source-app'));
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.error('harness: ' + e.message); process.exit(2); }

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const web = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/Notes.dc.html';
  if (p === '/sync-config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end('window.__NOET_SYNC_CONFIG = {};'); }
  const f = path.join(APP, path.normalize(p));
  if (!f.startsWith(APP) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + web.address().port;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.addInitScript(() => {
  localStorage.setItem('noet.disclaimerSeen', '1');   // the first-run box would cover the page
  const opfs = async (name) => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  window.showDirectoryPicker = () => opfs('chosen');
  window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('export.zip', { create: true });
  const write = FileSystemWritableFileStream.prototype.write;
  FileSystemWritableFileStream.prototype.write = function (...a) {
    if (window.__failWrite) return Promise.reject(new DOMException('stubbed', window.__failWrite));
    return write.apply(this, a);
  };
  const real = FileSystemFileHandle.prototype.createWritable;
  FileSystemFileHandle.prototype.createWritable = function (...a) {
    if (window.__fail) return Promise.reject(new DOMException('stubbed ' + window.__fail, window.__fail));
    return real.apply(this, a);
  };
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base + '/');
await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });

let passed = 0, failed = 0;
const expect = (ok, what) => { if (!ok) throw new Error(what); };
async function check(name, fn) {
  try { await fn(); passed++; console.log('PASS  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + e.message); }
}
const card = (key) => page.locator('#__x-jobs [data-key="' + key + '"]');
const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };
const clear = () => page.evaluate(() => document.querySelectorAll('#__x-jobs .job, #__x-toasts .t').forEach((e) => e.remove()));

await page.evaluate(() => window.__noetExtras.FS.pick());
await page.waitForFunction(() => window.__noetExtras.FS.status === 'ok');

await check('a full disk: says so, notes safe, Try again writes the backup and clears the card', async () => {
  await page.evaluate(() => { window.__fail = 'QuotaExceededError'; return window.__noetExtras.backupNow(); });
  const c = card('backup');
  await c.waitFor({ timeout: 5000 });
  const said = await c.textContent();
  expect(/could not be written/.test(said) && /notes are safe on this device/.test(said) && /disk is full\. Free some space/.test(said), said);
  await shot('backup-disk-full');
  await page.evaluate(() => { window.__fail = ''; });
  await c.locator('button', { hasText: 'Try again' }).click();
  await page.waitForFunction(() => /Backup written/.test(document.querySelector('#__x-toasts').textContent), null, { timeout: 10000 });
  expect((await c.count()) === 0, 'the card stayed after a good backup');
});

await check('an automatic run that keeps failing says it once', async () => {
  await clear();
  await page.evaluate(async () => { window.__fail = 'QuotaExceededError'; await window.__noetExtras.Backups.run(); });
  expect((await card('backup').count()) === 1, 'no card for the first failure');
  await clear();
  await page.evaluate(async () => { await window.__noetExtras.Backups.run(); window.__fail = ''; });
  expect((await card('backup').count()) === 0, 'said twice');
});

await check('lost folder permission: Reconnect folder is offered', async () => {
  await clear();
  await page.evaluate(async () => { window.__noetExtras.Backups.said = ''; window.__fail = 'NotAllowedError'; await window.__noetExtras.backupNow(); window.__fail = ''; });
  const c = card('backup');
  expect((await c.locator('button', { hasText: 'Reconnect folder' }).count()) === 1, await c.textContent());
  await shot('backup-permission');
});

await check('a failed export: no file, notes unchanged, Try again exports', async () => {
  await clear();
  await page.evaluate(() => { window.__failWrite = 'QuotaExceededError'; window.__noetApp.exportAll(); });
  const c = page.locator('#__x-jobs .job', { hasText: 'Export' });
  await page.waitForFunction(() => /Export failed/.test(document.querySelector('#__x-jobs').textContent), null, { timeout: 10000 });
  const said = await c.textContent();
  expect(/No file was saved\. Your notes are unchanged\. The disk is full/.test(said), said);
  await shot('export-failed');
  await page.evaluate(() => { window.__failWrite = ''; });
  await c.locator('button', { hasText: 'Try again' }).click();
  await page.waitForFunction(() => /Saved as export\.zip/.test(document.querySelector('#__x-jobs').textContent), null, { timeout: 30000 });
});

await check('cloud sync that gave up: plain words, notes safe, Try again', async () => {
  await clear();
  await page.evaluate(() => {
    const C = window.__noetExtras.Cloud;
    C.engine = { status: { gaveUp: true }, kick: async () => { window.__kicked = true; }, stop() {} };
    C.client = { auth: {} }; C.session = { access_token: 'x' }; C.enabled = true;
    C.onEngineEvent({ type: 'status', state: 'err', err: 'stopped retrying after 10 failed attempts — Failed to fetch' });
  });
  const c = card('cloudsync');
  await c.waitFor({ timeout: 5000 });
  const said = await c.textContent();
  expect(/cannot reach the sync server/.test(said) && /notes are safe on this device/.test(said) && !/Failed to fetch/.test(said), said);
  await shot('cloud-sync-stopped');
  await c.locator('button', { hasText: 'Try again' }).click();
  await page.waitForFunction(() => window.__kicked, null, { timeout: 5000 });
  await page.evaluate(() => { const C = window.__noetExtras.Cloud; C.engine = null; C.session = null; C.enabled = false; });
});

await check('on a phone, a note short of a file is listed and opens', async () => {
  await clear();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.evaluate(async () => {
    const app = window.__noetApp;
    await new Promise((r) => app.setState({ notes: app.state.notes.concat([{ id: 'short', title: 'Trip receipts', html: '<div>x</div>', folder: null, updated: 1,
      attachments: [{ id: 'gone-1', name: 'receipt.png', type: 'image/png', size: 5 }, { id: 'gone-2', name: 'receipt.png', type: 'image/png', size: 5 }] }]) }, r));
    window.__noetExtras.FS.status = 'ok';   // the permission given back
    await window.__noetExtras.backupNow();
  });
  const c = card('attbackup');
  await c.locator('.x-files li').waitFor({ timeout: 10000 });
  const said = await c.textContent();
  expect(said.includes('There is no copy of 2 files on this device.') && said.includes('receipt.png ×2'), said);
  await shot('phone-missing');
  await c.locator('button', { hasText: 'Open note' }).click();
  await page.waitForFunction(() => window.__noetApp.state.activeId === 'short', null, { timeout: 5000 });
  await shot('phone-opened');
});

await check('no page errors', async () => expect(!errors.length, errors.join(' | ')));
console.log('errors: ' + passed + ' passed, ' + failed + ' failed');
await browser.close();
web.close();
process.exit(failed ? 1 : 0);
