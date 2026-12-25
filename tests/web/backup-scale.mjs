/* The folder backup and Export all on a library whose attachments are on the SERVER, not on this
 * device (cloud sync downloads lazily), in real Chromium against the real sync service.
 *
 *   node tests/web/backup-scale.mjs                       300 attachments, ~60 MB
 *   ATTS=3849 MB=3000 node tests/web/backup-scale.mjs     a large library
 *   APP_DIR=/tmp/copy ...                                 run against a copy of source-app
 *   PLAYWRIGHT_FROM=/path/to/package.json                 where to resolve playwright from
 *
 * A few attachments are listed by notes but exist nowhere. The folder and the save dialog are
 * stood in by private-filesystem handles (the native dialogs cannot be driven); everything after
 * the handle is the app's own path. exit 0 = PASS, 1 = a check FAILED, 2 = harness. */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startService, seedBlob, call, TOK_A, USER_A, ROOT } from '../service/helpers.mjs';

const APP = path.resolve(process.env.APP_DIR || path.join(ROOT, 'source-app'));
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.error('harness: ' + e.message); process.exit(2); }

const ATTS = Number(process.env.ATTS || 300);
const MB = Number(process.env.MB || 60);
const LOST = 7;
const BIG = Math.min(5, Math.floor(ATTS / 100));
const BIG_BYTES = Math.floor((MB * 1048576 * 0.2) / Math.max(1, BIG));
const SMALL_BYTES = Math.floor((MB * 1048576 * (BIG ? 0.8 : 1)) / (ATTS - BIG));
const PER_NOTE = 2;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-scale-'));
const noise = Buffer.alloc(1 << 20);
for (let i = 0, x = 12345; i < noise.length; i++) { x = (x * 1103515245 + 12345) >>> 0; noise[i] = x >>> 16; }
const bytesOf = (i) => {
  const b = Buffer.alloc(i < BIG ? BIG_BYTES : SMALL_BYTES + (i % 97));
  for (let at = 0; at < b.length; at += noise.length) noise.copy(b, at);
  b.write('attachment ' + i + '\n');
  return b;
};

let failed = 0, passed = 0;
const check = async (name, fn) => {
  const t = Date.now();
  try { const note = await fn(); passed++; console.log('PASS  ' + name + '  (' + ((Date.now() - t) / 1000).toFixed(1) + 's)' + (note ? '  ' + note : '')); }
  catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + String(e && e.message || e).split('\n').slice(0, 4).join('\n      ')); }
};
const expect = (cond, what) => { if (!cond) throw new Error(what); };

/* ---------- a static server for the app, signed in to a throwaway service ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
let config = 'window.__NOET_SYNC_CONFIG = {};';
const web = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/Notes.dc.html';
  if (p === '/changelog.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  if (p === '/sync-config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(config); }
  const f = path.join(APP, path.normalize(p));
  if (!f.startsWith(APP) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + web.address().port;
const svc = await startService({ env: { ALLOWED_ORIGINS: base } });
config = 'window.__NOET_SYNC_CONFIG = ' + JSON.stringify({ serviceUrl: svc.url, testToken: TOK_A }) + ';';

/* ---------- the library: on the server only ---------- */
const want = new Map();   // key -> { size, sha }
const sha = (b) => createHash('sha256').update(b).digest('hex');
{
  const atts = [];
  for (let i = 0; i < ATTS + LOST; i++) {
    const id = '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
    const name = i < ATTS ? 'file ' + i + '.bin' : 'lost.png';
    const b = bytesOf(i);
    if (i < ATTS) { seedBlob(svc.dataDir, USER_A, id + '__' + name, b); want.set(id + '__' + name, { size: b.length, sha: sha(b) }); }
    atts.push({ id, name, type: 'application/octet-stream', size: b.length, added: 1, local: false });
  }
  for (let i = 0, n = 0; i < atts.length; i += PER_NOTE, n++) {
    const r = await call(svc, 'PUT', '/note', { body: { id: 'note-' + n, title: 'Note ' + n, html: '<div>note ' + n + '</div>', folder: null, updated: 1000 + n, attachments: atts.slice(i, i + PER_NOTE) } });
    expect(r.status === 200, 'seeding a note: ' + r.status);
  }
}
console.log('library: ' + ATTS + ' attachments on the server, ' + LOST + ' lost, ' + [...want.values()].reduce((a, b) => a + b.size, 0) / 1048576 + ' MB');

/* ---------- the browser ---------- */
const profile = path.join(TMP, 'profile');
const ctx = await chromium.launchPersistentContext(profile, { acceptDownloads: true, viewport: { width: 1280, height: 800 } });
await ctx.addInitScript(() => {
  localStorage.setItem('noet.disclaimerSeen', '1');
  localStorage.setItem('noet.cloud.on', '1');
  const root = () => navigator.storage.getDirectory();
  window.showDirectoryPicker = async () => (await root()).getDirectoryHandle('chosen', { create: true });
  window.showSaveFilePicker = async () => (await root()).getFileHandle('export.zip', { create: true });
});
/* a little network distance, so a run is still going when it is looked at and cut off */
await ctx.route((u) => u.pathname === '/att' && u.href.startsWith(svc.url), async (route) => {
  await new Promise((r) => setTimeout(r, Number(process.env.DELAY || 40)));
  await route.continue().catch(() => {});
});
const page = ctx.pages()[0] || await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (process.env.LOG) console.log('  [page] ' + m.text()); });
const booted = () => page.waitForFunction((n) => window.__noetApp && window.__noetApp.booted && window.__noetExtras &&
  window.__noetApp.state.notes.filter((x) => (x.attachments || []).length).length === n, Math.ceil((ATTS + LOST) / PER_NOTE), { timeout: 180000 });
await page.goto(base + '/');
await booted();

/* what the chosen folder holds now */
const folder = () => page.evaluate(async () => {
  const out = { files: {}, snapshots: 0 };
  const chosen = await (await navigator.storage.getDirectory()).getDirectoryHandle('chosen', { create: true });
  try { for await (const [n, h] of (await chosen.getDirectoryHandle('files')).entries()) if (!n.endsWith('.crswap')) { try { out.files[n] = (await h.getFile()).size; } catch (e) {} } } catch (e) {}
  try { for await (const [n] of (await chosen.getDirectoryHandle('backups')).entries()) if (/\d{8}-\d{6}\.json$/.test(n)) out.snapshots++; } catch (e) {}
  return out;
});
const whole = (have) => [...want].filter(([k, v]) => have[k] === v.size).length;
/* until everything is there, or nothing has changed for 20 s */
const settle = async (limit) => {
  let last = -1, since = Date.now();
  const end = Date.now() + limit;
  for (;;) {
    const f = await folder(), n = whole(f.files);
    if (n === ATTS) return f;
    if (n !== last) { last = n; since = Date.now(); }
    if (Date.now() - since > 20000 || Date.now() > end) return f;
    await page.waitForTimeout(500);
  }
};
const LIMIT = 120000 + ATTS * 200 + MB * 100;

await check('the snapshot is written while the attachments are still being copied, with "x of y" shown', async () => {
  await page.evaluate(() => { window.__seen = []; new MutationObserver(() => { const d = document.querySelector('#__x-jobs .d'); if (d) window.__seen.push(d.textContent); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
  await page.evaluate(() => window.__noetExtras.FS.pick());
  await page.waitForFunction(async () => {
    const c = await (await navigator.storage.getDirectory()).getDirectoryHandle('chosen');
    try { for await (const [n] of (await c.getDirectoryHandle('backups')).entries()) if (/\.json$/.test(n)) return true; } catch (e) {}
    return false;
  }, null, { timeout: 30000, polling: 50 });
  const at = whole((await folder()).files);
  expect(at < ATTS, 'the snapshot only appeared once all ' + at + ' files were there');
  await page.waitForFunction(() => window.__seen.some((t) => /[\d,]+ of [\d,]+ attachments/.test(t)), null, { timeout: 30000 });
  return 'snapshot seen with ' + at + ' files copied';
});

await check('a reload part way through is finished by the next run; a truncated file is copied again', async () => {
  await page.waitForFunction((n) => { const m = /Copying: ([\d,]+) of/.exec(window.__noetExtras.AttBackup.line); return m && Number(m[1].replace(/,/g, '')) >= n; },
    Math.floor(ATTS / 4), { timeout: LIMIT, polling: 50 });
  const before = whole((await folder()).files);
  expect(before > 0 && before < ATTS, 'the run was not cut part way (' + before + ' whole files): this proves nothing about resuming');
  await page.reload();
  await booted();
  const cut = [...want.keys()][ATTS - 1];
  await page.evaluate(async (name) => {
    const files = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('chosen')).getDirectoryHandle('files', { create: true });
    const w = await (await files.getFileHandle(name, { create: true })).createWritable();
    await w.write('cut'); await w.close();
  }, cut);
  const f = await settle(LIMIT);
  if (process.env.LOG) console.log('  [kv]', await page.evaluate(async (n) => { const st = window.__noetPlatform.store; const r = await st.attGet(n); return [await st.kvGet('att_import_done'), r && r.blob.size, (await st.attKeys()).length]; }, cut));
  expect(whole(f.files) === ATTS, 'the folder holds ' + whole(f.files) + ' of ' + ATTS + ' whole files (' + before + ' before the reload)');
  return before + ' before the reload, ' + ATTS + ' after';
});

await check('every file in the folder is byte for byte the server\'s; the lost ones are counted and explained', async () => {
  const f = await folder();
  expect(Object.keys(f.files).length === ATTS, 'files in the folder: ' + Object.keys(f.files).length + ', want ' + ATTS);
  const keys = [...want.keys()].filter((_, i) => i < 8 || i % Math.max(1, Math.floor(ATTS / 40)) === 0);
  for (const k of keys) {
    const got = await page.evaluate(async (name) => {
      const files = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('chosen')).getDirectoryHandle('files');
      const d = await crypto.subtle.digest('SHA-256', await (await (await files.getFileHandle(name)).getFile()).arrayBuffer());
      return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
    }, k);
    expect(got === want.get(k).sha, 'different bytes: ' + k);
  }
  await page.evaluate(() => window.__noetExtras.backupNow());
  await page.waitForFunction(() => window.__noetExtras.AttBackup && /There is no copy of/.test(window.__noetExtras.AttBackup.line), null, { timeout: 60000 });
  const line = await page.evaluate(() => window.__noetExtras.AttBackup.line);
  expect(line.includes(ATTS.toLocaleString('en-US') + ' of ' + (ATTS + LOST).toLocaleString('en-US')), line);
  expect(line.includes('There is no copy of ' + LOST + ' files on this device or the server. Trying again will not bring them back.'), line);
  expect(line.includes('Your notes are backed up.'), line);
  return line;
});

const backupCard = page.locator('#__x-jobs [data-key="attbackup"]');
const lostNotes = Math.ceil((ATTS + LOST) / PER_NOTE) - Math.floor(ATTS / PER_NOTE);
await check('the card lists the notes short of a file, by title, and opens one', async () => {
  await backupCard.locator('.x-files li').first().waitFor({ timeout: 30000 });
  const titles = await backupCard.locator('.x-files b').allTextContents();
  expect(titles.length === lostNotes && titles.every((t) => /^Note \d+$/.test(t)) && new Set(titles).size === titles.length, 'listed: ' + titles.join(', '));
  const files = await backupCard.locator('.x-files small').last().textContent();
  expect(/^lost\.png( ×\d)?$/.test(files), 'a file name is repeated: ' + files);
  expect((await backupCard.locator('button', { hasText: 'Try again' }).count()) === 0, 'offered a retry that cannot work');
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'backup-missing.png') });
  const title = titles[titles.length - 1];
  await backupCard.locator('button[aria-label="Open note ' + title + '"]').click();
  await page.waitForFunction((t) => { const s = window.__noetApp.state; return (s.notes.find((n) => n.id === s.activeId) || {}).title === t; }, title, { timeout: 10000 });
  await backupCard.locator('button', { hasText: 'Close' }).click();
  return titles.join(', ');
});

await check('later runs do not raise the alarm again, after a reload too, and the status still says it', async () => {
  await page.reload();
  await booted();
  const r = await page.evaluate(async () => { await window.__noetExtras.backupNow(); const B = window.__noetExtras.AttBackup; B.failed.clear(); B.ok.clear(); B.said = ''; await B.start(false); return { line: B.line }; });
  await page.evaluate(async () => { document.querySelectorAll('#__x-jobs .job').forEach((e) => e.remove()); const B = window.__noetExtras.AttBackup; B.failed.clear(); B.said = ''; await B.start(false); });
  const alarms = await page.locator('#__x-jobs .job.bad, #__x-toasts .t.err').allTextContents();
  expect(!alarms.length, 'raised again: ' + alarms.join(' | '));
  await page.evaluate(() => window.__noetExtras.openPanel('folder'));
  const st = page.locator('#__x-fatt');
  await st.locator('.x-files li').first().waitFor({ timeout: 10000 });
  expect((await st.textContent()).includes('There is no copy of ' + LOST + ' files'), await st.textContent());
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'backup-status.png') });
  await page.keyboard.press('Escape');
  return 'silent, listed in the folder panel';
});

const openSettings = async () => {
  if (!(await page.locator('.dk-set').count())) await page.evaluate(() => window.__noetApp.setState({ settingsOpen: true }));
  await page.locator('.dk-act[data-act="exportall"]').waitFor();
};
const exportCard = page.locator('#__x-jobs .job', { hasText: 'Export all' });
const outSize = () => page.evaluate(async () => {
  try { return (await (await (await navigator.storage.getDirectory()).getFileHandle('export.zip')).getFile()).size; } catch (e) { return -1; }
});

/* a device that holds none of the files: the export fetches them all */
await page.goto(base + '/noet-zip.js');
await page.evaluate(async () => {
  await (await navigator.storage.getDirectory()).removeEntry('chosen', { recursive: true });
  for (const d of await indexedDB.databases()) if (/handles/.test(d.name)) await new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; });
});
await page.goto(base + '/');
await booted();

await check('Export all answers at once and Cancel writes nothing', async () => {
  await openSettings();
  await page.locator('.dk-act[data-act="exportall"]').click();
  await exportCard.waitFor({ timeout: 2000 });
  await exportCard.locator('button', { hasText: 'Cancel' }).click();
  await page.waitForFunction(() => /Export cancelled/.test(document.querySelector('#__x-jobs').textContent), null, { timeout: 30000 });
  expect((await outSize()) <= 0, 'a cancelled export left ' + (await outSize()) + ' bytes');
  await exportCard.locator('button', { hasText: 'Close' }).click();
});

const zipPath = path.join(TMP, 'export.zip');
await check('Export all writes a valid archive to the chosen file, showing progress', async () => {
  let peak = 0;
  const rss = () => {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { maxBuffer: 1 << 26 }).toString().split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean);
    const mine = new Set(rows.filter((r) => r[4].includes(profile)).map((r) => r[1]));
    for (let k = 0; k < 4; k++) for (const r of rows) if (mine.has(r[2])) mine.add(r[1]);
    return rows.filter((r) => mine.has(r[1])).reduce((a, r) => a + Number(r[3]) * 1024, 0) / 1048576;
  };
  const idle = rss();
  const sampler = setInterval(() => { try { peak = Math.max(peak, rss()); } catch (e) {} }, 500);
  try {
    await openSettings();
    await page.locator('.dk-act[data-act="exportall"]').click();
    await exportCard.waitFor({ timeout: 2000 });
    await page.waitForFunction(() => /[\d,]+ of [\d,]+ attachments/.test(document.querySelector('#__x-jobs').textContent), null, { timeout: 30000 });
    await page.waitForFunction(() => /Saved as export\.zip|Export failed/.test(document.querySelector('#__x-jobs').textContent), null, { timeout: LIMIT });
  } finally { clearInterval(sampler); }
  const said = await exportCard.textContent();
  expect(/Saved as export\.zip/.test(said), said);
  expect(said.includes(LOST + ' attachments are NOT in it. All your notes are.'), said);
  expect(said.includes('Trying again will not bring them back.'), said);
  const rows = await exportCard.locator('.x-files li').count();
  expect(rows === Math.ceil((ATTS + LOST) / PER_NOTE) - Math.floor(ATTS / PER_NOTE), 'the export card lists ' + rows + ' notes');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.evaluate(async () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await (await (await navigator.storage.getDirectory()).getFileHandle('export.zip')).getFile());
    a.download = 'export.zip'; document.body.appendChild(a); a.click();
  })]);
  await dl.saveAs(zipPath);
  execFileSync('unzip', ['-tqq', zipPath], { maxBuffer: 1 << 26 });   // every entry's CRC
  const names = execFileSync('unzip', ['-Z1', zipPath], { maxBuffer: 1 << 26 }).toString().split('\n');
  const inZip = names.filter((n) => n.startsWith('files/')).length;
  expect(inZip === ATTS, 'files in the zip: ' + inZip + ', want ' + ATTS);
  return (fs.statSync(zipPath).size / 1048576).toFixed(0) + ' MB; browser memory (all processes) ' + idle.toFixed(0) + ' MB idle, ' + peak.toFixed(0) + ' MB peak';
});

await check('the archive restores into an empty browser', async () => {
  config = 'window.__NOET_SYNC_CONFIG = {};';
  const other = await chromium.launchPersistentContext(path.join(TMP, 'other'), { viewport: { width: 1280, height: 800 } });
  try {
    await other.addInitScript(() => localStorage.setItem('noet.disclaimerSeen', '1'));
    const p = other.pages()[0] || await other.newPage();
    await p.goto(base + '/');
    await p.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetPlatform.web.mode === 'idb', null, { timeout: 60000 });
    await p.evaluate(() => window.__noetExtras.openPanel('restore'));
    await p.locator('#__x-rfile-in').setInputFiles(zipPath);
    await p.waitForFunction(() => !document.querySelector('#__x-rgo').disabled || /damaged|could not|Nothing was changed/.test(document.querySelector('#__x-rst').textContent), null, { timeout: LIMIT });
    await p.locator('#__x-rgo').click();
    await p.waitForFunction(() => /Restored|Nothing|damaged|could not/.test(document.querySelector('#__x-rst').textContent), null, { timeout: LIMIT });
    const said = await p.locator('#__x-rst').textContent();
    expect(said.includes(ATTS.toLocaleString('en-US') + ' files'), said);
    for (const k of [[...want.keys()][0], [...want.keys()][ATTS - 1]]) {
      const got = await p.evaluate(async (key) => {
        const r = await window.__noetPlatform.store.attGet(key);
        const d = await crypto.subtle.digest('SHA-256', await r.blob.arrayBuffer());
        return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
      }, k);
      expect(got === want.get(k).sha, 'restored bytes differ: ' + k);
    }
    return said;
  } finally { await other.close(); }
});

/* the iPhone app cannot download: the zip goes into its Files folder, in base64 slices. A stand-in
   Filesystem plugin records what would be written. */
await check('on the iPhone the same bytes go into a file in the app\'s folder', async () => {
  const got = await page.evaluate(async () => {
    const files = new Map(), P = window.__noetPlatform, was = P.native;
    const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    window.Capacitor = { Plugins: { Filesystem: {
      writeFile: async (o) => { files.set(o.directory + '/' + o.path, [bytes(o.data)]); },
      appendFile: async (o) => { files.get(o.directory + '/' + o.path).push(bytes(o.data)); },
      deleteFile: async (o) => { files.delete(o.directory + '/' + o.path); },
      stat: async (o) => { if (!files.has(o.directory + '/' + o.path)) throw new Error('no such file'); return {}; },
      rename: async (o) => { files.set(o.toDirectory + '/' + o.to, files.get(o.directory + '/' + o.from)); files.delete(o.directory + '/' + o.from); },
      getUri: async (o) => ({ uri: 'file:///x/' + o.path })
    } } };
    P.native = true;
    try {
      const whole = new Uint8Array(8 * 1048576 + 5).map((_, i) => i % 251);
      const sink = await window.__noetExtras.exportSink('n.zip');
      for (const [a, b] of [[0, 30], [30, 70], [70, 7 * 1048576], [7 * 1048576, whole.length]]) await sink.write(a ? new Blob([whole.slice(a, b)]) : whole.slice(a, b));
      const end = await sink.close();
      const out = new Uint8Array(await new Blob(files.get('DOCUMENTS/noet-exports/n.zip')).arrayBuffer());
      const text = async (p) => (files.has(p) ? new Blob(files.get(p)).text() : null);
      const old = () => files.set('DOCUMENTS/noet-exports/kept.zip', [new TextEncoder().encode('the earlier good export')]);
      // the same day's name again: cancelled part way, then failing part way, then finished
      old();
      const half = await window.__noetExtras.exportSink('kept.zip');
      await half.write(whole); await half.abort();
      const afterCancel = await text('DOCUMENTS/noet-exports/kept.zip');
      const append = window.Capacitor.Plugins.Filesystem.appendFile;
      window.Capacitor.Plugins.Filesystem.appendFile = async () => { throw new Error('disk full'); };
      const broken = await window.__noetExtras.exportSink('kept.zip');
      await broken.write(whole).catch(() => {}); await broken.abort();
      const afterFail = await text('DOCUMENTS/noet-exports/kept.zip');
      window.Capacitor.Plugins.Filesystem.appendFile = append;
      const next = await window.__noetExtras.exportSink('kept.zip');
      await next.write(new TextEncoder().encode('new'));
      await next.close();
      return {
        same: out.length === whole.length && out.every((v, i) => v === whole[i]), text: end.text,
        afterCancel, afterFail, after: await text('DOCUMENTS/noet-exports/kept.zip'), second: await text('DOCUMENTS/noet-exports/kept (2).zip'),
        parts: [...files.keys()].filter((k) => k.endsWith('.part'))
      };
    } finally { P.native = was; delete window.Capacitor; }
  });
  expect(got.same && /Files/.test(got.text) && !got.parts.length, JSON.stringify(got));
  for (const k of ['afterCancel', 'afterFail', 'after']) expect(got[k] === 'the earlier good export', k + ': the earlier export is ' + JSON.stringify(got[k]));
  expect(got.second === 'new', 'the new export: ' + JSON.stringify(got.second));
});

await check('cancelling an export leaves the file that was picked as it was', async () => {
  const got = await page.evaluate(async () => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('export.zip', { create: true });
    const w = await h.createWritable(); await w.write('the earlier good export'); await w.close();
    const sink = await window.__noetExtras.exportSink('export.zip');
    await sink.write(new TextEncoder().encode('half'));
    await sink.abort();
    const empty = await (await navigator.storage.getDirectory()).getFileHandle('export.zip');
    const kept = await (await empty.getFile()).text();
    // a file of no bytes was there before too: it is not ours to remove
    const e = await h.createWritable(); await e.close();
    await (await window.__noetExtras.exportSink('export.zip')).abort();
    let there = true; try { await (await navigator.storage.getDirectory()).getFileHandle('export.zip'); } catch (x) { there = false; }
    return { kept, there };
  });
  expect(got.kept === 'the earlier good export' && got.there, JSON.stringify(got));
});

/* what may be pruned from backups/: the 30 newest snapshots and the last one of each of the 30
   latest days stay; other files are never touched */
await check('pruning keeps the newest 30 and one per day, and touches nothing but snapshots', async () => {
  const got = await page.evaluate(async () => {
    const two = (n) => String(n).padStart(2, '0');
    const snap = (day, time) => 'noet-notes-' + day + '-' + time + '.json';
    const names = [];
    for (let i = 0; i < 40; i++) names.push(snap('20260331', '1000' + two(i)));
    for (let d = 1; d <= 28; d++) for (const t of ['010000', '230000']) names.push(snap('202602' + two(d), t));
    for (let d = 1; d <= 5; d++) for (const t of ['010000', '230000']) names.push(snap('202601' + two(d), t));
    const other = ['noet-notes-live.json', 'notes.txt', 'noet-notes-20200101-000000.json.bak', 'mine-20200101-000000.json', 'noet-notes-20200101.json'];
    const have = new Set(names.concat(other));
    await window.__noetExtras.Backups.prune({
      async *entries() { for (const n of [...have]) yield [n, {}]; },
      removeEntry: async (n) => { have.delete(n); }
    });
    return { left: [...have].sort(), other };
  });
  const two = (n) => String(n).padStart(2, '0');
  const want = [];
  for (let i = 10; i < 40; i++) want.push('noet-notes-20260331-1000' + two(i) + '.json');   // the 30 newest
  for (let d = 1; d <= 28; d++) want.push('noet-notes-202602' + two(d) + '-230000.json');   // 28 more days
  want.push('noet-notes-20260105-230000.json');                                              // the 30th day
  const all = want.concat(got.other).sort();
  expect(JSON.stringify(got.left) === JSON.stringify(all), 'left ' + got.left.length + ', want ' + all.length + '; extra ' +
    got.left.filter((n) => !all.includes(n)).slice(0, 3) + '; missing ' + all.filter((n) => !got.left.includes(n)).slice(0, 3));
});

await check('no page errors', async () => expect(!errors.length, errors.join('; ')));

await ctx.close();
await svc.stop();
web.close();
fs.rmSync(TMP, { recursive: true, force: true });
console.log('backup-scale: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed || passed !== 12 ? 1 : 0);
