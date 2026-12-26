/* Basic mode: Export all, Restore, the backup folder and the first-run offer, in Chromium and
 * WebKit (Safari's engine), against source-app from an own static server with the CLEAN-INSTALL
 * config. Each "profile" is a fresh browser context: its own storage, nothing shared.
 *
 *   node tests/web/restore.mjs                  exit 0 = PASS, 1 = a check FAILED, 2 = harness
 *   ENGINES=chromium node tests/web/restore.mjs one engine
 *   APP_DIR=/tmp/copy node tests/web/restore.mjs        run against a copy of source-app
 *   PLAYWRIGHT_FROM=/path/to/package.json       where to resolve playwright from
 *
 * The desktop check loads the real noet-desktop.js, so the app takes its desktop path (SQLite
 * store, attachment files, folder commands); the Rust commands are stood in by node:sqlite on the
 * schema Rust embeds and by a real directory. The Tauri window itself is not driven.
 *
 * The folder checks stand a private-filesystem directory in for showDirectoryPicker (the native
 * picker cannot be driven); everything after the handle is the app's own path. */
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = path.resolve(process.env.APP_DIR || path.join(ROOT, 'source-app'));
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
let pw, Zip;
try { pw = require('playwright'); Zip = require(path.join(APP, 'noet-zip.js')); }
catch (e) { console.error('harness: ' + e.message); process.exit(2); }

const EXPECTED_CHECKS = 13;   // per engine; hard-coded on purpose

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const serve = (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/Notes.dc.html';
  if (p === '/changelog.json') { res.writeHead(200, { 'content-type': TYPES['.json'] }); return res.end('{}'); }
  const f = path.join(APP, path.normalize(p));
  if (!f.startsWith(APP) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(f));
};
/* a server (so an origin) per profile: Playwright's WebKit keeps the private filesystem outside
   the profile directory, so only the origin keeps two profiles apart */
const servers = [];
async function origin() {
  const s = http.createServer(serve);
  servers.push(s);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return 'http://127.0.0.1:' + s.address().port;
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-restore-'));

const expect = (cond, what) => { if (!cond) throw new Error(what); };
const same = (a, b, what) => expect(JSON.stringify(a) === JSON.stringify(b), what + '\n    got  ' + JSON.stringify(a) + '\n    want ' + JSON.stringify(b));

/* ---------- the Rust side of the desktop app ---------- */

async function rust(ctx) {
  const { DatabaseSync } = require('node:sqlite');
  const data = fs.mkdtempSync(path.join(TMP, 'appdata-'));
  const db = new DatabaseSync(path.join(data, 'noet.db'));
  db.exec(fs.readFileSync(path.join(ROOT, 'desktop/src-tauri/schema.sql'), 'utf8'));
  const files = new Map();
  const state = { folder: null };
  const at = (...p) => path.join(state.folder, ...p);
  const bytes = (b) => ({ bytes: Array.from(b) });
  await ctx.exposeFunction('__rust', (cmd, args, headers) => {
    const head = (k) => decodeURIComponent(headers['x-' + k]);
    switch (cmd) {
      case 'db_query': return db.prepare(args.statement).all(...args.values).map((r) => ({ ...r }));
      case 'db_exec':
        db.exec('BEGIN');
        try { for (const s of args.batch) db.prepare(s.statement).run(...s.values); db.exec('COMMIT'); }
        catch (e) { db.exec('ROLLBACK'); throw e; }
        return null;
      case 'att_put': files.set(head('name'), Buffer.from(args)); return null;
      case 'att_get': if (!files.has(args.file)) throw new Error('missing'); return bytes(files.get(args.file));
      case 'att_remove': files.delete(args.file); return null;
      case 'att_keys': return [...files.keys()];
      case 'folder_current': return state.folder ? { name: path.basename(state.folder), path: state.folder, available: true } : null;
      case 'folder_pick': state.folder = state.next; return { name: path.basename(state.folder), path: state.folder, available: true };
      case 'folder_dir': if (args.create) fs.mkdirSync(at(args.dir), { recursive: true }); else if (!fs.existsSync(at(args.dir))) throw new Error('missing'); return null;
      case 'folder_list': return fs.readdirSync(at(args.dir)).map((name) => { const s = fs.statSync(at(args.dir, name)); return { name, size: s.size, mtime: Math.round(s.mtimeMs) }; });
      case 'folder_read': return bytes(fs.readFileSync(at(args.dir, args.file)));
      case 'folder_write': fs.writeFileSync(at(head('dir'), head('name')), Buffer.from(args)); return null;
      case 'folder_remove': fs.rmSync(at(args.dir, args.file)); return null;
      case 'export_pick': state.zip = path.join(TMP, 'export-' + Math.random().toString(36).slice(2) + '.zip'); fs.writeFileSync(state.zip, ''); return path.basename(state.zip);
      case 'export_write': fs.appendFileSync(state.zip, Buffer.from(args)); return null;
      case 'export_close': state.saved = state.zip; return null;
      case 'export_abort': fs.rmSync(state.zip, { force: true }); return null;
      default: return null;
    }
  });
  await ctx.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args, options) => {
        const r = await window.__rust(cmd, args instanceof Uint8Array ? Array.from(args) : args || {}, (options && options.headers) || {});
        return r && r.bytes ? new Uint8Array(r.bytes).buffer : r;
      }
    };
  });
  return state;
}

/* ---------- a profile ---------- */

/* a persistent context on its own empty directory: WebKit's throwaway contexts cannot keep Blobs
   in IndexedDB, which real Safari profiles do */
const open = new Set();
async function profile(engine, { picker, desktop } = {}) {
  const ctx = await pw[engine].launchPersistentContext(fs.mkdtempSync(path.join(TMP, 'profile-')), { viewport: { width: 1280, height: 820 }, serviceWorkers: 'block', acceptDownloads: true });
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  open.add(ctx);
  const base = await origin();
  await ctx.route('**/*', (route) => (/^(data|blob):/.test(route.request().url()) || route.request().url().startsWith(base) ? route.continue() : route.abort()));
  /* picker: true = a browser with a folder picker (its folder lives in the private filesystem);
     false = one without (Safari) */
  /* Export all here goes to the browser's downloads (the save dialog cannot be driven;
     tests/web/backup-scale.mjs covers it) */
  await ctx.addInitScript(() => { delete window.showSaveFilePicker; });
  await ctx.addInitScript((has) => {
    if (has === undefined) return;
    if (!has) { delete window.showDirectoryPicker; return; }
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('chosen', { create: true });
  }, picker);
  const disk = desktop ? await rust(ctx) : null;
  const page = desktop ? await ctx.newPage() : ctx.pages()[0] || await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { errors.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  const boot = async () => {
    await page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && (window.__noetPlatform.desktop || window.__noetPlatform.web.mode === 'idb') &&
      window.__noetApp.state.notes.some((n) => n.id === 'clipboard'), null, { timeout: 30000 });
  };
  await page.goto(base + '/', { waitUntil: 'load' });
  await boot();
  if ((await page.evaluate(() => window.__noetPlatform.store.attKeys().then((k) => k.length))) !== 0) throw new Error('the profile is not empty');
  await page.evaluate(async () => { for await (const [n, h] of (await navigator.storage.getDirectory()).entries()) if (h.kind === 'directory' && (await h.getDirectoryHandle('files').catch(() => null))) { for await (const x of (await h.getDirectoryHandle('files')).keys()) throw new Error('leftover file ' + x); } });
  return { ctx, page, errors, disk, reload: async () => { await page.reload(); await boot(); } };
}

/* the library as a person would describe it, with each attachment's real bytes */
const library = (page) => page.evaluate(async () => {
  const app = window.__noetApp, s = app.state, X = window.__noetExtras;
  const folders = new Map(s.folders.map((f) => [f.id, f]));
  const where = (id) => { const out = []; let f = folders.get(id), g = 0; while (f && g++ < 20) { out.unshift(f.name); f = folders.get(f.parent); } return out.join('/'); };
  const notes = [];
  for (const n of s.notes) {
    const atts = [];
    for (const a of n.attachments || []) {
      const f = await X.Attach.readLocal(a);
      atts.push({ name: a.name, type: a.type, size: a.size, local: !!a.local, bytes: f ? Array.from(new Uint8Array(await f.arrayBuffer())).join(',') : null });
    }
    notes.push({ title: n.title, html: n.html, folder: where(n.folder), archived: !!n.archived, favorite: !!n.favorite, updated: n.updated, atts });
  }
  notes.sort((a, b) => (a.title + a.html < b.title + b.html ? -1 : 1));
  return { notes, folders: s.folders.map((f) => where(f.id) + (f.favorite ? ' *' : '')).sort() };
});
const attKeys = (page) => page.evaluate(async () => (await window.__noetPlatform.store.attKeys()).sort());
const raw = (page) => page.evaluate(() => JSON.stringify([window.__noetApp.state.notes, window.__noetApp.state.folders]));

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/* a library with what a restore has to bring back: folders (one empty), a favourite, an archived
   note, an inline image, a binary file, text on the Clipboard */
async function fill(page) {
  await page.evaluate(async (png) => {
    const app = window.__noetApp, X = window.__noetExtras;
    const set = (p) => new Promise((r) => app.setState(p, r));
    const note = (id, title, html, folder, extra) => Object.assign({ id, title, html, folder, updated: 1700000000000 + id.length, attachments: [] }, extra);
    await set({
      folders: app.state.folders.concat([{ id: 'fa', name: 'Trips', favorite: true }, { id: 'fb', name: 'Japan', parent: 'fa' }, { id: 'fc', name: 'Empty' }]),
      notes: app.state.notes.map((n) => (n.id === 'clipboard' ? Object.assign({}, n, { html: '<div>on the clipboard</div>', updated: 1700000000000 }) : n)).concat([
        note('n100', 'Trip plan', '<div>Kyoto <b>first</b>.</div>', 'fb', { favorite: true }),
        note('n101', 'Old receipts', '<div>2019</div>', null, { archived: true })
      ])
    });
    app.openNote('n100');
    await new Promise((r) => setTimeout(r, 300));
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    await X.Attach.insertInline(new File([bytes], 'map.png', { type: 'image/png' }));
    await X.Attach.addFiles([new File([new Uint8Array(70000).map((_, i) => (i * 7) % 251)], 'tickets.bin', { type: 'application/octet-stream' })]);
    app.queueSave(); app.flushEditor();
    await set({});
    app.persist();
    await window.__noetPlatform.store.flush();
  }, PNG);
}

async function openSettings(page) {
  await page.locator('.dk-settings').click();
  await page.locator('.dk-set').waitFor();
}
async function exportAll(page) {
  await openSettings(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.dk-act[data-act="exportall"]').click()]);
  const to = path.join(TMP, 'export-' + Math.random().toString(36).slice(2) + '.zip');
  await dl.saveAs(to);
  await page.keyboard.press('Escape');
  return to;
}
/* the desktop app saves through its own dialog and commands, not a browser download */
async function exportToDisk(page, disk) {
  disk.saved = null;
  await openSettings(page);
  await page.locator('.dk-act[data-act="exportall"]').click();
  for (let i = 0; i < 300 && !disk.saved; i++) await page.waitForTimeout(100);
  if (!disk.saved) throw new Error('the export was never saved');
  await page.keyboard.press('Escape');
  return disk.saved;
}
async function openRestore(page) {
  await openSettings(page);
  await page.locator('.dk-restorelink').click();
  await page.locator('#__x-rgo').waitFor();
}
const status = (page) => page.locator('#__x-rst').textContent();
const settled = (page) => page.waitForFunction(() => { const t = (document.querySelector('#__x-rst') || {}).textContent || ''; return t && !/^(Reading|Restoring)…$/.test(t); });
async function chooseFile(page, file) {
  await page.evaluate(() => { document.querySelector('#__x-rst').textContent = ''; });
  await page.locator('#__x-rfile-in').setInputFiles(file);
  await settled(page);
}
async function restore(page) {
  await page.locator('#__x-rgo').click();
  await page.waitForFunction(() => /^(Restored|Nothing to restore)|Nothing (was|has)/.test(document.querySelector('#__x-rst').textContent));
  return status(page);
}
const closePanels = async (page) => { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); };

/* ---------- checks ---------- */

const CHECKS = [
  ['export then restore into an empty profile: same notes, folders and bytes; twice adds nothing', async (b, shared) => {
    const src = await profile(b);
    await fill(src.page);
    const want = await library(src.page);
    expect(want.notes.length === 9 && want.notes.flatMap((n) => n.atts).length === 2 && want.notes.flatMap((n) => n.atts).every((a) => a.bytes), 'the source library is set up (' + want.notes.length + ' notes)');
    const zip = await exportAll(src.page);
    shared.zip = zip; shared.want = want;
    const got = await Zip.readAll(new Uint8Array(fs.readFileSync(zip)));
    same([got.failed.length, got.files.filter((f) => f.name.startsWith('files/')).length, got.files.filter((f) => f.name.endsWith('.md')).length], [0, 2, 9], 'the zip holds 2 files and 9 .md notes');

    const dst = await profile(b);
    await openRestore(dst.page);
    await chooseFile(dst.page, zip);
    expect(/8 notes in this backup\. Restoring adds/.test(await status(dst.page)), 'a preview first: ' + await status(dst.page));
    expect(/^Restored \d+ notes? and 2 files\.$/.test(await restore(dst.page)), 'restored: ' + await status(dst.page));
    const local = (lib) => ({ folders: lib.folders, notes: lib.notes.map((n) => Object.assign({}, n, { updated: /^(Trip|Old|⇄)/.test(n.title) ? n.updated : 0 })) });
    same(local(await library(dst.page)), local(want), 'the restored library matches');
    await dst.reload();
    same(local(await library(dst.page)), local(want), 'and still does after a reload');

    const before = await raw(dst.page), keys = await attKeys(dst.page);
    await openRestore(dst.page);
    await chooseFile(dst.page, zip);
    expect(/Nothing to restore/.test(await restore(dst.page)), 'second restore says so: ' + await status(dst.page));
    same(await raw(dst.page), before, 'second restore changes no note or folder');
    same(await attKeys(dst.page), keys, 'and stores no file');
    same(src.errors.concat(dst.errors), [], 'no page errors');
    await src.ctx.close(); await dst.ctx.close();
  }],

  ['a note changed here is kept, the backup comes back beside it once', async (b, shared) => {
    const p = await profile(b);
    await openRestore(p.page);
    await chooseFile(p.page, shared.zip);
    await restore(p.page);
    await closePanels(p.page);
    await p.page.evaluate(async () => {
      const app = window.__noetApp;
      await new Promise((r) => app.setState({ notes: app.state.notes.map((n) => (n.id === 'n100' ? Object.assign({}, n, { html: n.html + '<div>changed here</div>', updated: Date.now() }) : n)).filter((n) => n.id !== 'n101') }, r));
      app.loadEditor(true); app.persist();
    });
    const mine = await p.page.evaluate(() => JSON.stringify(window.__noetApp.state.notes.find((n) => n.id === 'n100')));
    await openRestore(p.page);
    await chooseFile(p.page, shared.zip);
    await restore(p.page);
    const titles = () => p.page.evaluate(() => window.__noetApp.state.notes.map((n) => n.title).filter((t) => /Trip|Old/.test(t)).sort());
    same(await titles(), ['Old receipts', 'Trip plan', 'Trip plan (from backup)'], 'the deleted note is back and the changed one has a copy beside it');
    same(await p.page.evaluate(() => JSON.stringify(window.__noetApp.state.notes.find((n) => n.id === 'n100'))), mine, 'my note is untouched');
    /* the copy owns its files: removing them from it must not empty the original */
    const ids = await p.page.evaluate(() => window.__noetApp.state.notes.filter((n) => /^Trip plan/.test(n.title)).map((n) => n.attachments.map((a) => a.id)));
    expect(ids.length === 2 && ids[0].every((id) => !ids[1].includes(id)), 'no attachment id is shared: ' + JSON.stringify(ids));
    const bytes = (await library(p.page)).notes.filter((n) => /^Trip plan/.test(n.title)).map((n) => n.atts.map((a) => a.bytes));
    same(bytes[0], bytes[1], 'both notes hold the same bytes');
    const before = await raw(p.page);
    await chooseFile(p.page, shared.zip);
    expect(/Nothing to restore/.test(await restore(p.page)), 'again: ' + await status(p.page));
    same(await raw(p.page), before, 'a second restore adds no second copy');
    await p.ctx.close();
  }],

  ['a damaged backup changes nothing and says so', async (b, shared) => {
    const good = new Uint8Array(fs.readFileSync(shared.zip));
    const at = Zip.entries(good).find((e) => e.name.endsWith('tickets.bin'));
    const flipped = good.slice(); flipped[at.offset + 30 + Buffer.byteLength(at.name) + 500] ^= 1;
    const gone = good.slice(); gone[Buffer.from(gone).lastIndexOf('files/')] = 'F'.charCodeAt(0);   // a listed file is not there
    const manifest = JSON.parse(Buffer.from((await Zip.readAll(good)).files.find((f) => f.name === 'noet-backup.json').data).toString());
    delete manifest.files;
    const json = JSON.stringify(manifest);
    const cases = [
      ['truncated.zip', good.slice(0, good.length >> 1)],
      ['flipped.zip', flipped],
      ['missing.zip', gone],
      ['truncated.json', Buffer.from(json.slice(0, json.length - 40))],
      ['altered.json', Buffer.from(json.replace('Kyoto', 'Osaka'))],
      ['short.json', Buffer.from(JSON.stringify(Object.assign({}, manifest, { notesCount: manifest.notesCount + 1 })))]
    ];
    const p = await profile(b);
    const before = await raw(p.page);
    await openRestore(p.page);
    for (const [name, bytes] of cases) {
      const f = path.join(TMP, name);
      fs.writeFileSync(f, bytes);
      await chooseFile(p.page, f);
      expect(/damaged.*Nothing was changed/.test(await status(p.page)), name + ': ' + await status(p.page));
      expect(await p.page.locator('#__x-rgo').isDisabled(), name + ': Restore stays off');
    }
    same(await raw(p.page), before, 'no note or folder changed');
    same(await attKeys(p.page), [], 'no file stored');
    await p.ctx.close();
  }],

  ['a write that fails part-way leaves nothing behind', async (b, shared) => {
    const p = await profile(b);
    const before = await raw(p.page);
    await p.page.evaluate(() => {
      const A = window.__noetExtras.Attach, real = A.keepBytes.bind(A);
      let n = 0;
      A.keepBytes = (m, blob) => (++n === 2 ? Promise.resolve(false) : real(m, blob));
    });
    await openRestore(p.page);
    await chooseFile(p.page, shared.zip);
    expect(/could not be stored.*Nothing was restored/.test(await restore(p.page)), await status(p.page));
    same(await raw(p.page), before, 'no note added');
    same(await attKeys(p.page), [], 'the file already written was taken back');
    await p.ctx.close();
  }],

  ['html from a backup goes through the sanitiser', async (b) => {
    const state = { folders: [], notes: [{ id: 'evil', title: 'evil', folder: null, updated: 1, attachments: [], html: '<div>ok<img src="x" onerror="window.__pwned=1"><script>window.__pwned=2</' + 'script><a href="javascript:window.__pwned=3">l</a><iframe srcdoc="<script>parent.__pwned=4</' + 'script>"></iframe></div>' }] };
    const f = path.join(TMP, 'evil.json');
    fs.writeFileSync(f, JSON.stringify({ type: 'noet-backup', notesCount: 1, value: JSON.stringify(state) }));   // an old snapshot: no checksum
    const p = await profile(b);
    await openRestore(p.page);
    await chooseFile(p.page, f);
    await restore(p.page);
    await closePanels(p.page);
    await p.page.evaluate(() => window.__noetApp.openNote('evil'));
    await p.page.waitForTimeout(700);
    const r = await p.page.evaluate(() => ({ html: window.__noetApp.state.notes.find((n) => n.id === 'evil').html, pwned: window.__pwned || 0 }));
    expect(r.pwned === 0 && !/onerror|<script|javascript:|<iframe/i.test(r.html) && /ok/.test(r.html), JSON.stringify(r));
    await p.ctx.close();
  }],

  ['Export all on a library without attachments counts its notes on screen', async (b) => {
    const { ctx, page } = await profile(b);
    try {
      const out = await page.evaluate(async () => {
        const app = window.__noetApp;
        const html = '<p>some <b>bold</b> and <i>slanted</i> words in a line</p>'.repeat(40);
        const notes = Array.from({ length: 2500 }, (_, i) => ({ id: 'bulk' + i, folder: null, title: 'Bulk ' + i, html, updated: 1, attachments: [] }));
        await new Promise((r) => app.setState({ notes }, r));
        /* one look per painted frame: a count that changes only inside a busy loop is never seen */
        const frames = [];
        let looking = true;
        const look = () => {
          const d = document.querySelector('#__x-jobs .job .d');
          if (d && frames.at(-1) !== d.textContent) frames.push(d.textContent);
          if (looking) requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
        app.exportAll();
        for (let i = 0; i < 1200 && !document.querySelector('#__x-jobs .job.done'); i++) await new Promise((r) => setTimeout(r, 100));
        looking = false;
        return { frames, end: (document.querySelector('#__x-jobs .job.done .d') || {}).textContent || '' };
      });
      const counts = out.frames.map((t) => /^([\d,]+) of 2,500 notes$/.exec(t)).filter(Boolean).map((m) => Number(m[1].replace(/,/g, '')));
      expect(counts.filter((n) => n > 0 && n < 2500).length >= 2, 'a moving note count was on screen (' + JSON.stringify(out.frames.slice(0, 12)) + ')');
      expect(counts.every((n, i) => !i || n > counts[i - 1]), 'the count only goes up');
      expect(/downloads/.test(out.end), 'the export finished (' + out.end + ')');
    } finally { await ctx.close(); }
  }],

  ['Import of an Export all zip restores it instead of making second copies', async (b, shared) => {
    const p = await profile(b);
    await openSettings(p.page);
    await p.page.locator('input[type=file][accept*=".md"]').setInputFiles(shared.zip);
    await p.page.locator('#__x-rgo:not([disabled])').waitFor();
    await restore(p.page);
    same((await library(p.page)).notes.length, shared.want.notes.length, 'the same number of notes as the source');
    await p.ctx.close();
  }],

  ['first run offers a backup folder in a corner, no warning over the notes; Not now is remembered', async (b) => {
    const p = await profile(b, { picker: true });
    await p.page.locator('#__x-offer').waitFor({ timeout: 15000 });
    await p.page.waitForTimeout(3000);
    same(await p.page.locator('#__x-toasts .t.err').count(), 0, 'no red toast');
    const card = await p.page.locator('#__x-offer').boundingBox(), title = await p.page.locator('#title').boundingBox();
    expect(card.width <= 320 && card.y > 410 && card.y > title.y + title.height, 'the card is small and low: ' + JSON.stringify(card));
    expect(/Choose folder/.test(await p.page.locator('#__x-offer').textContent()), 'it offers a folder');
    await p.page.screenshot({ path: path.join(os.tmpdir(), 'noet-offer-' + b + '.png') });
    await p.page.locator('#__x-offer .no').click();
    await p.reload();
    await p.page.waitForTimeout(3000);
    same(await p.page.locator('#__x-offer').count(), 0, 'not offered again');
    await p.ctx.close();

    const safari = await profile(b, { picker: false });
    await safari.page.locator('#__x-offer').waitFor({ timeout: 15000 });
    expect(/cannot save to a folder.*Export all/.test(await safari.page.locator('#__x-offer').textContent()), 'without a folder picker it says so');
    const [dl] = await Promise.all([safari.page.waitForEvent('download'), safari.page.locator('#__x-offer .go').click()]);
    expect(/^notes-.*\.zip$/.test(dl.suggestedFilename()), 'Export all from the card');
    await safari.ctx.close();
  }],

  ['a backup folder made by the app restores into an empty profile', async (b) => {
    const src = await profile(b, { picker: true });
    await fill(src.page);   // the files are attached BEFORE any folder is connected
    await src.page.locator('#__x-offer .go').click();
    await src.page.waitForFunction(() => window.__noetExtras.FS.status === 'ok' && window.__noetExtras.FS.mode === 'native');
    await src.page.waitForTimeout(500);
    expect(await src.page.evaluate(() => window.__noetExtras.Backups.run(true)), 'a backup is written');
    const want = await library(src.page);
    const dump = await src.page.evaluate(async () => {
      const out = [];
      const walk = async (dir, at) => { for await (const [name, h] of dir.entries()) { if (h.kind === 'directory') await walk(h, at + name + '/'); else out.push([at + name, Array.from(new Uint8Array(await (await h.getFile()).arrayBuffer()))]); } };
      await walk(window.__noetExtras.FS.root, '');
      return out;
    });
    const dir = fs.mkdtempSync(path.join(TMP, 'folder-'));
    for (const [name, bytes] of dump) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), Buffer.from(bytes)); }
    same([dump.filter(([n]) => n.startsWith('files/')).length, dump.some(([n]) => /^backups\/noet-notes-\d{8}-\d{6}\.json$/.test(n))], [2, true], 'files/ and a dated snapshot');

    const dst = await profile(b);
    await openRestore(dst.page);
    await dst.page.locator('#__x-rdir-in').setInputFiles(dir);
    await dst.page.locator('#__x-rgo:not([disabled])').waitFor();
    expect(/^Restored \d+ notes? and 2 files\.$/.test(await restore(dst.page)), await status(dst.page));
    const strip = (lib) => lib.notes.map((n) => [n.title, n.html, n.folder, n.archived, n.favorite, n.atts]);
    same(strip(await library(dst.page)), strip(want), 'notes and bytes match');
    const before = await raw(dst.page);
    await restore(dst.page).catch(() => {});
    same(await raw(dst.page), before, 'twice adds nothing');

    /* a file in the folder cut short: nothing changes */
    const victim = fs.readdirSync(path.join(dir, 'files')).find((n) => n.endsWith('tickets.bin'));
    fs.writeFileSync(path.join(dir, 'files', victim), 'short');
    const third = await profile(b);
    const clean = await raw(third.page);
    await openRestore(third.page);
    await third.page.locator('#__x-rdir-in').setInputFiles(dir);
    await third.page.locator('#__x-rgo:not([disabled])').waitFor();
    expect(/damaged.*Nothing was changed/.test(await restore(third.page)), await status(third.page));
    same([await raw(third.page) === clean, await attKeys(third.page)], [true, []], 'nothing changed');
    await src.ctx.close(); await dst.ctx.close(); await third.ctx.close();
  }],

  ['a connected folder that already has backups lists them, newest useful one first', async (b) => {
    const p = await profile(b, { picker: true });
    await p.page.evaluate(async () => {
      const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('chosen', { create: true })).getDirectoryHandle('backups', { create: true });
      const state = { folders: [], notes: [{ id: 'kept', title: 'From before', html: '<div>x</div>', folder: null, updated: 5, attachments: [] }] };
      const w = await (await d.getFileHandle('noet-notes-20200101-101010.json', { create: true })).createWritable();
      await w.write(window.NoetRestore.wrap(state, '2020-01-01')); await w.close();
    });
    await p.page.locator('#__x-offer .go').click();
    await p.page.locator('#__x-toasts .t', { hasText: 'already holds backups' }).click();
    await p.page.locator('#__x-rgo:not([disabled])').waitFor();
    expect((await p.page.locator('#__x-rsnap option:checked').textContent()).startsWith('2020-01-01'), 'the older backup, which would add a note, is selected');
    await restore(p.page);
    expect(await p.page.evaluate(() => window.__noetApp.state.notes.some((n) => n.title === 'From before')), 'restored');
    expect(await p.page.evaluate(async () => { const d = await window.__noetExtras.FS.root.getDirectoryHandle('backups'); await d.getFileHandle('noet-notes-20200101-101010.json'); return true; }), 'the old backup survived the new ones');
    await p.ctx.close();
  }],

  ['desktop app: folder offer, export, restore into its database, its own words', async (engine) => {
    const folder = fs.mkdtempSync(path.join(TMP, 'desktop-folder-'));
    const src = await profile(engine, { desktop: true });
    src.disk.next = folder;
    same(await src.page.evaluate(() => [window.__noetPlatform.kind, window.__noetPlatform.store.kind]), ['desktop', 'idb'], 'the desktop path');
    await fill(src.page);
    await src.page.locator('#__x-offer').waitFor({ timeout: 15000 });
    expect(/on this computer.*Choose a folder/.test(await src.page.locator('#__x-offer').textContent()), 'the offer: ' + await src.page.locator('#__x-offer').textContent());
    await src.page.locator('#__x-offer .go').click();
    await src.page.waitForFunction(() => window.__noetExtras.FS.status === 'ok');
    await src.page.waitForTimeout(500);
    expect(await src.page.evaluate(() => window.__noetExtras.Backups.run(true)), 'a backup is written');
    same([fs.readdirSync(path.join(folder, 'files')).length, fs.readdirSync(path.join(folder, 'backups')).some((n) => /^noet-notes-\d{8}-\d{6}\.json$/.test(n))], [2, true], 'the folder holds files and a snapshot');
    const want = await library(src.page);
    const strip = (lib) => lib.notes.map((n) => [n.title, n.html, n.folder, n.archived, n.favorite, n.atts]);
    const zip = await exportToDisk(src.page, src.disk);
    await openSettings(src.page);
    const words = await src.page.locator('.dk-set').innerText();
    expect(/this computer/i.test(words) && !/this browser|your browser|browser.s local/i.test(words), 'Settings speaks of the computer: ' + words.match(/.{0,40}browser.{0,40}/i));
    await closePanels(src.page);

    const dst = await profile(engine, { desktop: true });
    await openRestore(dst.page);
    await chooseFile(dst.page, zip);
    expect(/^Restored \d+ notes? and 2 files\.$/.test(await restore(dst.page)), await status(dst.page));
    await dst.reload();
    same(strip(await library(dst.page)), strip(want), 'the database holds the same notes and bytes after a reload');
    const before = await raw(dst.page);
    await openRestore(dst.page);
    await chooseFile(dst.page, zip);
    expect(/Nothing to restore/.test(await restore(dst.page)), 'twice: ' + await status(dst.page));
    same(await raw(dst.page), before, 'twice adds nothing');

    const third = await profile(engine, { desktop: true });
    third.disk.folder = folder;   // a folder chosen earlier
    await third.reload();
    await openRestore(third.page);
    await third.page.locator('#__x-rgo:not([disabled])').waitFor();
    /* the folder's files count as here already (readLocal reads them, and copies them in) */
    expect(/^Restored 3 notes /.test(await restore(third.page)), await status(third.page));
    same(strip(await library(third.page)), strip(want), 'restored from the connected folder');
    same(src.errors.concat(dst.errors, third.errors), [], 'no page errors');
    await src.ctx.close(); await dst.ctx.close(); await third.ctx.close();
  }],

  ['a busy day does not push older days out of the backups', async (engine) => {
    const p = await profile(engine);
    const gone = await p.page.evaluate(async () => {
      const name = (day, i) => 'noet-notes-202001' + String(day).padStart(2, '0') + '-' + String(100000 + i) + '.json';
      const files = [name(1, 0), name(2, 0), name(2, 1)].concat(Array.from({ length: 50 }, (_, i) => name(3, i)));
      const removed = [];
      await window.__noetExtras.Backups.prune({
        entries: async function* () { for (const [i, n] of files.entries()) yield [n, { getFile: async () => ({ lastModified: Date.now() - (files.length - i) * 1000 }) }]; },
        removeEntry: async (n) => { removed.push(n.slice(17, 19) + ':' + (Number(n.slice(20, 26)) - 100000)); }
      });
      return removed;
    });
    same([gone.includes('01:0'), gone.includes('02:1'), gone.includes('02:0'), gone.includes('03:20'), gone.includes('03:19'), gone.length], [false, false, true, false, true, 21], 'removed: ' + JSON.stringify(gone));
    await p.ctx.close();
  }],

  ['a clean install names none of our machines and offers no sign-in', async (b) => {
    const p = await profile(b, { picker: true });
    const seen = [];
    const grab = async () => seen.push(await p.page.evaluate(() => document.body.innerText + ' ' + Array.from(document.querySelectorAll('[title],[placeholder],[aria-label]')).map((e) => [e.title, e.placeholder, e.getAttribute('aria-label')].join(' ')).join(' ')));
    await grab();
    await openSettings(p.page); await grab(); await closePanels(p.page);
    for (const k of ['folder', 'sync', 'ai', 'restore', 'atts']) {
      await p.page.evaluate((x) => window.__noetExtras.openPanel(x), k);
      await p.page.waitForTimeout(150);
      await grab();
      if (k === 'sync') same(await p.page.locator('#__x-csign').count(), 0, 'no sign-in button without a sync service');
    }
    const bad = seen.join(' ').match(/island|tailnet|tailscale|\.ts\.net|work mac|noet\.online|brave mode/gi);
    same(bad, null, 'no machine names on screen');
    await p.ctx.close();
  }]
];

/* ---------- run ---------- */

let failed = 0;
const engines = (process.env.ENGINES || 'chromium,webkit').split(',');
try {
  for (const engine of engines) {
    const shared = {};
    let ran = 0;
    for (const [name, run] of CHECKS) {
      ran++;
      try { await run(engine, shared); console.log('PASS ' + engine + ': ' + name); }
      catch (e) { failed++; console.log('FAIL ' + engine + ': ' + name + '\n    ' + e.message.split('\n').join('\n    ')); }
      for (const c of open) await c.close().catch(() => {});
      open.clear();
    }
    console.log(engine + ' checks run: ' + ran + ' (expected ' + EXPECTED_CHECKS + ')');
    if (ran !== EXPECTED_CHECKS) failed++;
  }
} finally {
  servers.forEach((s) => { s.closeAllConnections(); s.close(); });
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log('RESULT ' + (failed ? 'FAIL (' + failed + ')' : 'PASS'));
process.exit(failed ? 1 : 0);
