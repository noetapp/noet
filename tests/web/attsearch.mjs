/* Search inside attached files, in the running app (source-app/noet-attsearch.js).
 *
 *   node tests/web/attsearch.mjs                    Chromium, WebKit, WebKit as an iPhone
 *   ENGINES=chromium node tests/web/attsearch.mjs
 *
 * The files (PDF, password PDF, damaged PDF, scan, docx, txt, html) are built here; the library is
 * put into the running app, and nothing leaves the machine (the clean-install sync-config.js is
 * served, so sync is off). Needs playwright, as the other web checks.
 */
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
const pw = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = process.env.NOET_APP_DIR || path.join(ROOT, 'source-app');
const Zip = createRequire(import.meta.url)(path.join(APP, 'noet-zip.js'));

/* ---------------- files ---------------- */

/* a PDF of pages, each a list of lines. `encrypt`: a password nobody here knows */
function pdf(pages, encrypt) {
  const objs = [];
  const font = 3, first = 4;
  objs[1] = '<</Type/Catalog/Pages 2 0 R>>';
  objs[2] = '<</Type/Pages/Kids[' + pages.map((_, i) => (first + i * 2) + ' 0 R').join(' ') + ']/Count ' + pages.length + '>>';
  objs[font] = '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>';
  pages.forEach((lines, i) => {
    const stream = lines.length ? 'BT /F1 12 Tf 14 TL 40 700 Td ' + lines.map((l) => '(' + l + ') Tj T*').join(' ') + ' ET' : '0 0 100 100 re f';
    objs[first + i * 2] = '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ' + (first + i * 2 + 1) + ' 0 R>>';
    objs[first + i * 2 + 1] = '<</Length ' + stream.length + '>>stream\n' + stream + '\nendstream';
  });
  let out = '%PDF-1.6\n'; const at = [];
  for (let n = 1; n < objs.length; n++) { at[n] = out.length; out += n + ' 0 obj' + objs[n] + 'endobj\n'; }
  const xref = out.length, hex = () => '<' + randomBytes(32).toString('hex') + '>';
  out += 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n' + at.slice(1).map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer<</Size ' + objs.length + '/Root 1 0 R' + (encrypt ? '/Encrypt<</Filter/Standard/V 2/R 3/Length 128/P -4/O' + hex() + '/U' + hex() + '>>/ID[<00112233445566778899aabbccddeeff><00112233445566778899aabbccddeeff>]' : '') +
    '>>\nstartxref\n' + xref + '\n%%EOF';
  return Buffer.from(out, 'latin1');
}

function zip(entries) {
  const locals = [], central = []; let off = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text), packed = deflateRawSync(data), n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(Zip.crc32(data), 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); h.copy(c, 8, 6, 30); c.writeUInt32LE(off, 42);
    locals.push(h, n, packed); central.push(c, n); off += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (...runs) => '<w:p>' + runs.map((r) => '<w:r><w:t xml:space="preserve">' + r + '</w:t></w:r>').join('') + '</w:p>';
const docx = zip([
  ['[Content_Types].xml', '<Types/>'],
  ['word/document.xml', '<w:document ' + W + '><w:body>' + para('The lease ', 'renews every ', 'Septem', 'ber') + para('Second paragraph') + '</w:body></w:document>'],
  ['word/footnotes.xml', '<w:footnotes ' + W + '><w:footnote>' + para('deposit held in escrow') + '</w:footnote></w:footnotes>']
]);

const FILES = {
  pdf: ['manual.pdf', 'application/pdf', pdf([['Quick start guide'], ['To recover, reset the hub by', 'holding the pinhole button']])],
  docx: ['lease.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx],
  txt: ['serials.txt', 'text/plain', Buffer.from('boiler serial number\nZX-99812-QQ\n')],
  html: ['page.html', 'text/html', Buffer.from('<html><script>var hiddencode=1</script><p>orchard</p><p>ladder</p></html>')],
  scan: ['scan.pdf', 'application/pdf', pdf([[]])],
  locked: ['locked.pdf', 'application/pdf', pdf([['secret words']], true)],
  broken: ['broken.pdf', 'application/pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(3000)])],
  last: ['last.txt', 'text/plain', Buffer.from('the queue reached the last marmalade file')]
};
const NOTES = [
  ['n-pdf', 'Router', 'Notes about my router warranty', ['pdf']],
  ['n-docx', 'Flat', 'Where the keys are', ['docx']],
  ['n-txt', 'Boiler', 'Annual service', ['txt']],
  ['n-html', 'Garden', 'Autumn jobs', ['html']],
  ['n-odd', 'Odd files', 'Things that cannot be read', ['scan', 'locked', 'broken']],
  ['n-last', 'Older', 'oldest note', ['last']],
  ['n-plain', 'Hub words in the text', 'reset the hub by hand', []]
].map(([id, title, text, atts], i) => ({
  id, title, html: '<p>' + text + '</p>', folder: '', archived: false, updated: 1700000000000 - i * 86400000, created: 1690000000000,
  attachments: atts.map((k) => ({ id: 'att-' + k, name: FILES[k][0], type: FILES[k][1], size: FILES[k][2].length, added: 1690000000000, local: true }))
}));

/* ---------------- server ---------------- */

const REG = JSON.parse(readFileSync(process.env.PORT_REGISTRY || new URL('../ports.json', import.meta.url), 'utf8'));
const BLOCK = REG.project_port_blocks.noet;
const inUse = (port) => new Promise((r) => { const s = net.createServer().once('error', () => r(true)).once('listening', () => s.close(() => r(false))).listen(port, '127.0.0.1'); });
let PORT = Number(process.env.NOET_WEB_PORT || 0);
if (!PORT) for (const k of ['test_web_local', 'test_web_compact', 'test_web_compact_base']) if (!(await inUse(BLOCK[k]))) { PORT = BLOCK[k]; break; }
if (!PORT) { console.error('every registered noet web test port is in use'); process.exit(2); }
const origin = 'http://127.0.0.1:' + PORT;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
let brokenPdfJs = false;   // an engine that cannot run pdf.js
const web = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, origin).pathname); if (p === '/') p = '/Notes.dc.html';
  const send = (code, type, body) => { res.writeHead(code, { 'Cache-Control': 'no-store', 'Content-Type': type }); res.end(body); };
  if (p === '/changelog.json') return send(200, TYPES['.json'], '{}');
  if (p === '/blank') return send(200, TYPES['.html'], '<!doctype html><title>blank</title>');
  if (p === '/pdf.min.js' && brokenPdfJs) return send(200, TYPES['.js'], 'this is ( not javascript');
  const f = path.join(APP, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(APP) || !existsSync(f) || !statSync(f).isFile()) return send(404, TYPES['.html'], 'nf');
  send(200, TYPES[path.extname(f)] || 'application/octet-stream', readFileSync(f));
});
await new Promise((r) => web.listen(PORT, '127.0.0.1', r));

/* ---------------- checks ---------------- */

let passed = 0, failed = 0;
const check = (name, ok, extra) => { ok ? passed++ : failed++; console.log((ok ? '  ok   ' : '  FAIL ') + name + (ok || extra === undefined ? '' : '  ' + JSON.stringify(extra))); };

const booted = (page) => page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });
const statuses = (page) => page.evaluate(() => Object.fromEntries(window.__noetApp.state.notes.flatMap((n) => (n.attachments || []).map((a) => [a.id.slice(4), window.NoetAttSearch.status(a)]))));
const settled = async (page) => {
  await page.waitForFunction(() => window.__noetApp.state.notes.every((n) => (n.attachments || []).every((a) => window.NoetAttSearch.status(a) !== 'Waiting to be read')), null, { timeout: 60000, polling: 250 });
  return statuses(page);
};
const library = (page) => page.evaluate(() => JSON.stringify(window.__noetApp.state.notes.filter((n) => n.id.startsWith('n-')).map((n) => [n.id, n.updated, n.html, n.attachments])));
const rows = async (page, q) => {
  await page.locator('input[aria-label="Search notes"]').fill(q);
  await page.waitForTimeout(500);
  return page.locator('.tk-listitem').evaluateAll((els) => els.map((e) => [e.dataset.tkId, e.querySelector('.dk-rowsnip').textContent]));
};
const put = (page, notes, files) => page.evaluate(async ({ notes, files }) => {
  const X = window.__noetExtras, app = window.__noetApp;
  for (const f of files) {
    const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
    if (!(await X.Attach.writeLocal(f.id, f.name, new File([bytes], f.name, { type: f.type })))) throw new Error('not stored: ' + f.name);
  }
  await new Promise((r) => app.setState({ notes, sel: 'all', activeId: notes[0].id, tabs: [notes[0].id] }, r));
  app.loadEditor(true); app.persist();
  await window.__noetPlatform.store.flush();   // the save is debounced: a reload must not beat it
}, { notes, files });
const payload = (keys) => keys.map((k) => ({ id: 'att-' + k, name: FILES[k][0], type: FILES[k][1], b64: FILES[k][2].toString('base64') }));

async function searches(page, label) {
  let r = await rows(page, 'pinhole button');
  check(label + ': a phrase only in a PDF finds its note and names the file', r.length === 1 && r[0][0] === 'n-pdf' && r[0][1].startsWith('In manual.pdf: ') && r[0][1].includes('pinhole button'), r);
  r = await rows(page, 'renews every september');
  check(label + ': a phrase only in a docx', r.length === 1 && r[0][0] === 'n-docx' && r[0][1].startsWith('In lease.docx: '), r);
  r = await rows(page, 'escrow');
  check(label + ': a docx footnote', r.length === 1 && r[0][0] === 'n-docx', r);
  r = await rows(page, 'serial number zx-99812');
  check(label + ': a phrase only in a txt, broken over two lines', r.length === 1 && r[0][0] === 'n-txt' && r[0][1].startsWith('In serials.txt: '), r);
  r = await rows(page, 'orchard ladder');
  check(label + ': html text', r.length === 1 && r[0][0] === 'n-html', r);
  r = await rows(page, 'hiddencode');
  check(label + ': a script inside html is not text', r.length === 0, r);
  r = await rows(page, 'warranty pinhole');
  check(label + ': two words, one in the note and one in its file', r.length === 1 && r[0][0] === 'n-pdf' && r[0][1].includes('pinhole'), r);
  r = await rows(page, 'reset the hub');
  check(label + ': both exact matches are listed, newest first', r.map((x) => x[0]).join() === 'n-pdf,n-plain' && !r[1][1].startsWith('In '), r);
  r = await rows(page, 'hub reset');
  check(label + ': words in any order', r.map((x) => x[0]).join() === 'n-pdf,n-plain', r);
  r = await rows(page, 'hub by hand');
  check(label + ': a word that is nowhere else does not match', r.map((x) => x[0]).join() === 'n-plain', r);
  await rows(page, '');
}

/* a profile of its own on disk: WebKit's private contexts cannot keep files in IndexedDB */
const profiles = [];
const open = async (engine, opts) => {
  profiles.push(mkdtempSync(path.join(os.tmpdir(), 'noet-attsearch-')));
  const ctx = await pw[engine].launchPersistentContext(profiles[profiles.length - 1], Object.assign({ viewport: { width: 1280, height: 800 } }, opts));
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  return ctx;
};
const ALL = { chromium: ['chromium', {}], webkit: ['webkit', {}], iphone: ['webkit', pw.devices['iPhone 15']] };
const EXPECT = {
  pdf: 'Searchable', docx: 'Searchable', txt: 'Searchable', html: 'Searchable', last: 'Searchable',
  scan: 'No text found. This may be a scan, so search can\'t see inside it.',
  locked: 'Password protected, so search can\'t read it.',
  broken: 'Could not be read for search. The file itself is untouched.'
};

for (const label of (process.env.ENGINES || 'chromium,webkit,iphone').split(',')) {
  const [engine, opts] = ALL[label];
  console.log(label);
  const context = await open(engine, opts);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const goto = async () => { await page.goto(origin + '/Notes.dc.html'); await booted(page); };
  await goto();
  await put(page, NOTES, payload(Object.keys(FILES)));
  if (await page.locator('.tk-listitem').count() === 0) await page.evaluate(() => window.NoetCompact && window.__noetApp.setState({ activeId: null }));
  const before = await library(page);
  const st = await settled(page);
  for (const k of Object.keys(EXPECT)) check(label + ': ' + FILES[k][0] + ' -> ' + EXPECT[k].split('.')[0], st[k] === EXPECT[k], st[k]);
  await searches(page, label);
  check(label + ': no note, date or attachment list changed', (await library(page)) === before);

  await page.evaluate(() => { window.__noetApp.openNote('n-odd'); window.__noetExtras.openPanel('atts'); });
  const lines = await page.locator('#__x-panel .att .srch').allTextContents();
  check(label + ': the attachments panel says why', lines.join('|') === [EXPECT.scan, EXPECT.locked, EXPECT.broken].join('|'), lines);
  await page.evaluate(() => window.__noetExtras.UI.closePanel());

  // restart, with the network off: the text comes from this device's index
  const worker = engine === 'chromium' && existsSync(path.join(APP, 'sw.js'));   // the desktop bundle has none
  if (worker) await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  if (worker) {
    await page.reload(); await booted(page);
    await context.setOffline(true);
    await page.reload(); await booted(page);
    await searches(page, label + ' offline restart');
    await context.setOffline(false);
  } else {
    // no offline switch here (playwright's WebKit under a service worker, or no worker): take the files' bytes away instead
    await page.evaluate(async () => { for (const n of window.__noetApp.state.notes) for (const a of n.attachments || []) await window.__noetExtras.Attach.removeLocal(a); });
    await page.reload(); await booted(page);
    await searches(page, label + ' restart without the files');
    await put(page, NOTES, payload(Object.keys(FILES)));
  }

  // an existing library with no index yet is read without any action
  await page.goto(origin + '/blank');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('noet-attsearch'); q.onsuccess = q.onerror = r; }));
  await goto();
  check(label + ': rebuilt after the index is lost', JSON.stringify(await settled(page)) === JSON.stringify(st));
  check(label + ': rebuilding changes no note', (await library(page)) === before);

  // the crash guard: a file the app died on twice is skipped, once is tried again
  const setTrying = (tries) => page.evaluate((tries) => new Promise((done) => {
    const o = indexedDB.open('noet-attsearch', 1);
    o.onsuccess = () => {
      const t = o.result.transaction(['meta', 'text'], 'readwrite'), s = t.objectStore('meta'), g = s.get('att-txt');
      g.onsuccess = () => { s.put(Object.assign(g.result, { state: 'trying', tries })); t.objectStore('text').delete('att-txt'); };
      t.oncomplete = () => { o.result.close(); done(); };
    };
  }), tries);
  await page.goto(origin + '/blank'); await setTrying(2); await goto();
  await page.waitForFunction(() => window.__noetApp.state.notes.some((n) => n.id === 'n-txt'));
  await page.waitForTimeout(1500);
  check(label + ': died on twice -> left alone', (await statuses(page)).txt === EXPECT.broken, (await statuses(page)).txt);
  await page.goto(origin + '/blank'); await setTrying(1); await goto();
  check(label + ': died on once -> read again', (await settled(page)).txt === 'Searchable');

  // a removed attachment leaves no text behind
  await page.evaluate(() => { const app = window.__noetApp; app.setState({ notes: app.state.notes.map((n) => (n.id === 'n-txt' ? Object.assign({}, n, { attachments: [] }) : n)) }); });
  await page.waitForFunction(() => new Promise((done) => {
    const o = indexedDB.open('noet-attsearch', 1);
    o.onsuccess = () => { const g = o.result.transaction('text').objectStore('text').getKey('att-txt'); g.onsuccess = () => { o.result.close(); done(g.result === undefined); }; };
  }), null, { timeout: 15000, polling: 500 });
  check(label + ': a removed file is dropped from the index', (await rows(page, 'zx-99812')).length === 0);
  check(label + ': no page errors', errors.length === 0, errors);
  await context.close();

  // an engine that cannot run pdf.js: PDFs are left unread, not marked failed, the rest still works
  brokenPdfJs = true;
  const c2 = await open(engine, Object.assign({ serviceWorkers: 'block' }, opts)), p2 = await c2.newPage();
  await p2.goto(origin + '/Notes.dc.html'); await booted(p2);
  await put(p2, NOTES, payload(Object.keys(FILES)));
  const old = await settled(p2);
  const want = 'Searching PDFs needs a newer ' + (label === 'iphone' ? 'iOS' : 'browser') + ' version.';
  check(label + ': no pdf.js -> PDFs say so', ['pdf', 'scan', 'locked', 'broken'].every((k) => old[k] === want), old);
  check(label + ': no pdf.js -> other files are still read', ['docx', 'txt', 'last'].every((k) => old[k] === 'Searchable'), old);
  brokenPdfJs = false;
  await p2.reload(); await booted(p2);
  const now = await settled(p2);
  check(label + ': a newer engine then reads them', JSON.stringify(now) === JSON.stringify(st), now);
  await c2.close();
}

web.close();
profiles.forEach((d) => rmSync(d, { recursive: true, force: true }));
console.log('\nattsearch: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed || !passed ? 1 : 0);
