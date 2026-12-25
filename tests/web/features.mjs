/* Trash with device sync off, and checklists: real mouse, touch and keyboard input in Chromium and
 * WebKit, desk (1200 wide) and phone (390, touch), from an own static server over source-app.
 * (The synced half of the Trash is in tests/web/devsync.mjs.)
 *
 *   node tests/web/features.mjs                 exit 0 = PASS, 1 = a check FAILED, 2 = harness
 *   ENGINES=chromium,webkit (default)  ONLY="text of a check name"  APP_DIR=…  PLAYWRIGHT_FROM=…
 */
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = path.resolve(process.env.APP_DIR || path.join(ROOT, 'source-app'));
const require = createRequire(process.env.PLAYWRIGHT_FROM || new URL('../package.json', import.meta.url));
let pw;
try { pw = require('playwright'); } catch (e) { console.error('harness: ' + e.message); process.exit(2); }

const ENGINES = (process.env.ENGINES || 'chromium,webkit').split(',');
const CHECKS = 15;   // hard-coded on purpose: per engine and layout
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-features-'));
const expect = (cond, what) => { if (!cond) throw new Error(what); };
const same = (a, b, what) => expect(JSON.stringify(a) === JSON.stringify(b), what + '\n    got  ' + JSON.stringify(a) + '\n    want ' + JSON.stringify(b));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/Notes.dc.html';
  if (p === '/changelog.json') { res.writeHead(200, { 'content-type': TYPES['.json'] }); return res.end('{}'); }
  const f = path.join(APP, path.normalize(p));
  if (!f.startsWith(APP) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = 'http://127.0.0.1:' + server.address().port + '/';

/* ---------- a page and its helpers ---------- */
async function open(engine, phone, errors) {
  const ctx = await pw[engine].launchPersistentContext(fs.mkdtempSync(path.join(TMP, 'p-')), Object.assign(
    { serviceWorkers: 'block', acceptDownloads: true },
    phone ? { viewport: { width: 390, height: 760 }, hasTouch: true } : { viewport: { width: 1200, height: 800 } }));
  await ctx.addInitScript(() => { try { localStorage.setItem('noet.disclaimerSeen', '1'); } catch (e) { /* no storage */ } });   // the first-run disclaimer (tests/web/report.mjs covers it)
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const ready = () => page.waitForFunction(() => window.__noetApp && window.__noetApp.booted && window.__noetExtras, null, { timeout: 30000 });
  await page.goto(URL_);
  await ready();
  const press = async (locator) => { const el = page.locator(locator).first(); await el.waitFor(); if (phone) await el.tap(); else await el.click(); };
  const reload = async () => { await sleep(1600); await page.reload(); await ready(); };
  const notes = () => page.evaluate(() => window.__noetApp.state.notes.map((n) => ({ id: n.id, title: n.title, html: n.html })));
  /* a fresh, empty note with the caret in its body */
  async function fresh(title) {
    await page.evaluate(() => window.__noetApp.newNote());
    if (phone) await page.waitForFunction(() => document.documentElement.getAttribute('data-tk-pane') === 'editor');
    await sleep(250);
    await press('#title');
    await page.keyboard.type(title);
    await page.keyboard.press('Enter');
    await sleep(150);
  }
  /* the items of the open note's lists, as they are on screen */
  const items = () => page.evaluate(() => Array.from(document.querySelectorAll('#ed li')).map((li) => [li.textContent, li.parentElement.hasAttribute('data-checklist') ? li.getAttribute('data-check') : '-']));
  /* a real press on the box of the i-th item: in the padding left of its first line */
  async function box(i) {
    const li = page.locator('#ed li').nth(i);
    await li.scrollIntoViewIfNeeded();
    const r = await li.boundingBox();
    if (phone) await page.touchscreen.tap(r.x + 10, r.y + 12); else await page.mouse.click(r.x + 10, r.y + 12);
    await sleep(100);
  }
  async function deleteOpenNote() {
    await press('#ed');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/delete');
    await sleep(300);
    await page.keyboard.press('Enter');
    await press('.dk-menu button:has-text("Yes, delete")');
  }
  async function openTrash() {
    if (phone) {
      if (await page.evaluate(() => document.documentElement.getAttribute('data-tk-pane') === 'editor')) await press('.tk-back');
      await press('.tk-drawerbtn');
      await sleep(400);
    }
    await press('.tk-rail .tk-railrow:has-text("Trash")');
    await page.waitForSelector('#__dv h3:has-text("Trash")');
    await sleep(300);
  }
  const closeTrash = async () => { await press('#__dv [data-dv=close]'); if (phone) await page.evaluate(() => document.documentElement.setAttribute('data-tk-drawer', '')); };
  const trashRows = () => page.locator('#__dv .row span').allTextContents();
  return { page, ctx, press, reload, notes, fresh, items, box, deleteOpenNote, openTrash, closeTrash, trashRows };
}

/* ---------- the checks, in order, on one profile ---------- */
function checks(t, phone) {
  const { page, press } = t;
  return [
    ['the / menu makes a checklist, Enter continues it, an empty item leaves it', async () => {
      await t.fresh('Shopping');
      await page.keyboard.type('/checklist');
      await sleep(300);
      await page.keyboard.press('Enter');
      await page.keyboard.type('milk');
      await page.keyboard.press('Enter');
      await page.keyboard.type('eggs');
      same(await t.items(), [['milk', '0'], ['eggs', '0']], 'two unticked items');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('after the list');
      same(await t.items(), [['milk', '0'], ['eggs', '0']], 'still two items');
      expect(await page.evaluate(() => { const ed = document.getElementById('ed'); return ed.textContent.includes('after the list') && !Array.from(ed.querySelectorAll('li')).some((li) => li.textContent.includes('after')); }), 'the next line is outside the list');
    }],
    ['a press on the box ticks and unticks without moving the caret; a press on the words does not', async () => {
      const caret = () => page.evaluate(() => { const s = getSelection(); return [s.anchorNode && s.anchorNode.textContent, s.anchorOffset]; });
      const before = await caret();
      await t.box(0);
      same(await t.items(), [['milk', '1'], ['eggs', '0']], 'milk ticked');
      same(await caret(), before, 'the caret stayed');
      const r = await page.locator('#ed li').nth(1).boundingBox(), x = r.x + 50, y = r.y + 12;
      if (phone) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
      await sleep(100);
      same(await t.items(), [['milk', '1'], ['eggs', '0']], 'a press on the words ticks nothing');
      await t.box(0);
      same(await t.items(), [['milk', '0'], ['eggs', '0']], 'unticked');
      await t.box(0);
      same(await t.items(), [['milk', '1'], ['eggs', '0']], 'ticked again');
    }],
    ['Enter after or before a ticked item gives an unticked one; the keyboard ticks too', async () => {
      const r = await page.locator('#ed li').nth(0).boundingBox();
      await page.mouse.click(r.x + r.width - 5, r.y + 12);   // past the words: the caret goes to their end
      await page.keyboard.press('Enter');
      await page.keyboard.type('bread');
      same(await t.items(), [['milk', '1'], ['bread', '0'], ['eggs', '0']], 'the new item is unticked');
      await page.keyboard.press('Control+Enter');
      same(await t.items(), [['milk', '1'], ['bread', '1'], ['eggs', '0']], 'Ctrl+Enter ticks the line');
      for (let i = 0; i < 'bread'.length; i++) await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Enter');
      same(await t.items(), [['milk', '1'], ['', '0'], ['bread', '1'], ['eggs', '0']], 'the line opened above is unticked, the ticked one keeps its tick');
    }],
    ['ticks survive a save and reload, and search finds the words', async () => {
      await t.reload();
      const n = (await t.notes()).find((x) => x.title === 'Shopping');
      expect(/data-checklist="1"/.test(n.html) && (n.html.match(/data-check="1"/g) || []).length === 2, 'stored: ' + n.html);
      await page.evaluate((id) => window.__noetApp.openNote(id), n.id);
      await sleep(300);
      same(await t.items(), [['milk', '1'], ['', '0'], ['bread', '1'], ['eggs', '0']], 'back on screen');
      const hit = await page.evaluate((id) => { const a = window.__noetApp, n = a.state.notes.find((x) => x.id === id); return [a.matches(n, 'bread'), a.matches(n, '[x]')]; }, n.id);
      same(hit, [true, false], 'search sees the words, not markup');
    }],
    ['"[] " and "- [ ] " make a checklist; "[]" mid-line stays text; a bullet list above stays bullets', async () => {
      await t.fresh('Shortcuts');
      await page.keyboard.type('- plain bullet');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('[] first');
      same(await t.items(), [['plain bullet', '-'], ['first', '0']], '[] made a checklist and left the bullet alone');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('type x [] y');
      same(await t.items(), [['plain bullet', '-'], ['first', '0']], '[] in the middle of a line is text');
      await t.fresh('Markdown');
      await page.keyboard.type('- [ ] second');
      same(await t.items(), [['second', '0']], '- [ ]');
    }],
    ['Tab nests an item as an item, Bulleted list and Checklist switch back, a paste keeps the ticks', async () => {
      const run = async (cmd) => { await page.keyboard.type('/' + cmd); await sleep(300); await page.keyboard.press('Enter'); await sleep(150); };
      await t.fresh('Nesting');
      await page.keyboard.type('[] top');
      await page.keyboard.press('Enter');
      await page.keyboard.type('child');
      await page.keyboard.press('Tab');
      same(await t.items(), [['top', '0'], ['child', '0']], 'the indented line is still an item');
      expect(await page.evaluate(() => !!document.querySelector('#ed ul ul > li[data-check]')), 'and it is nested');
      const md = await page.evaluate(() => { const a = window.__noetApp; a.flushEditor(); return a.toMd(a.active()); });
      expect(md.includes('- [ ] top\n  - [ ] child\n'), 'exported nested: ' + JSON.stringify(md));
      await t.fresh('Switching');
      await page.keyboard.type('[] one');
      await page.keyboard.press('Enter');
      await page.keyboard.type('two');
      await run('bullet');
      same(await t.items(), [['one', '0'], ['two', '-']], 'only the current line became a bullet');
      await run('checklist');
      same(await t.items(), [['one', '0'], ['two', '0']], 'and an item again');
      await run('checklist');
      same(await t.items(), [['one', '0']], 'Checklist on an item makes it plain text');
      expect(await page.evaluate(() => document.getElementById('ed').textContent.includes('two') && !document.querySelector('#ed div[data-check], #ed span[data-check]')), 'the words are kept, the attribute is not');
      await t.fresh('Pasted');
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData('text/html', '<ul data-checklist="1"><li data-check="1">copied done</li><li data-check="0">copied open</li></ul>');
        data.setData('text/plain', 'copied done\ncopied open');
        const e = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(e, 'clipboardData', { value: data });   // the system clipboard is not scriptable in both engines
        document.getElementById('ed').dispatchEvent(e);
      });
      await sleep(300);
      same(await t.items(), [['copied done', '1'], ['copied open', '0']], 'pasted');
    }],
    ['export writes "- [ ]" / "- [x]" and import reads it back', async () => {
      await t.fresh('Round trip');
      await page.keyboard.type('[] alpha');
      await page.keyboard.press('Enter');
      await page.keyboard.type('beta');
      await t.box(1);
      await sleep(1300);
      const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.__noetApp.exportOne())]);
      const md = fs.readFileSync(await dl.path(), 'utf8');
      expect(md.includes('- [ ] alpha\n- [x] beta\n'), 'exported: ' + JSON.stringify(md));
      const file = path.join(TMP, 'imported.md');
      fs.writeFileSync(file, '# Imported list\n\n- [ ] one\n- [x] two\n  - [ ] under two\n- [ ] \n\n- ordinary\n');
      await page.locator('input[type=file][accept*=".md"]').setInputFiles(file);
      await page.waitForFunction(() => window.__noetApp.state.notes.some((n) => n.title === 'Imported list'));
      await page.evaluate(() => { const a = window.__noetApp; a.openNote(a.state.notes.find((n) => n.title === 'Imported list').id); });
      await sleep(300);
      same(await page.evaluate(() => Array.from(document.querySelectorAll('#ed li')).map((li) => [li.firstChild.textContent, li.getAttribute('data-check')])),
        [['one', '0'], ['two', '1'], ['under two', '0'], ['', '0'], ['ordinary', null]], 'imported');
      const again = await page.evaluate(() => { const a = window.__noetApp; return a.toMd(a.active()); });
      expect(again.includes('- [ ] one\n- [x] two\n  - [ ] under two\n- [ ] \n') && again.includes('- ordinary'), 'exported again: ' + JSON.stringify(again));
    }],
    ['a deleted note is in the Trash after a reload, and Restore brings it back with its file', async () => {
      await t.fresh('Keep me');
      await page.keyboard.type('precious words');
      await page.evaluate(() => window.__noetExtras.attachFiles([new File(['attached bytes'], 'a.txt', { type: 'text/plain' })]));
      await sleep(800);
      await t.deleteOpenNote();
      await page.waitForFunction(() => !window.__noetApp.state.notes.some((n) => n.title === 'Keep me'));
      await t.reload();
      expect(!(await t.notes()).some((n) => n.title === 'Keep me'), 'gone from the library');
      await t.openTrash();
      same((await t.trashRows()).filter((r) => r.startsWith('Keep me')), ['Keep me · 1 file'], 'listed in the Trash');
      await press('#__dv .row:has-text("Keep me") [data-dv=restore]');
      await page.waitForFunction(() => window.__noetApp.state.notes.some((n) => n.title === 'Keep me'));
      await t.closeTrash();
      await t.reload();
      const got = await page.evaluate(async () => {
        const n = window.__noetApp.state.notes.find((x) => x.title === 'Keep me');
        const f = n && await window.__noetExtras.Attach.readLocal(n.attachments[0]);
        return [n && /precious words/.test(n.html), f ? await f.text() : null];
      });
      same(got, [true, 'attached bytes'], 'text and file are back after a reload');
    }],
    ['words typed just before Delete are in the Trash copy', async () => {
      await t.fresh('Last words');
      await page.keyboard.type('typed a moment ago');
      await page.evaluate(() => { const a = window.__noetApp; a.deleteNote(a.state.activeId); });
      await page.waitForFunction(() => !window.__noetApp.state.notes.some((n) => n.title === 'Last words'));
      const kept = await page.evaluate(async () => (await window.NoetTrash.list()).find((i) => i.note.title === 'Last words'));
      expect(kept && kept.note.html.includes('typed a moment ago'), 'kept: ' + JSON.stringify(kept));
    }],
    ['removing a file from a copy of a trashed note does not remove the file the Trash needs', async () => {
      await t.fresh('Shares a file');
      await page.evaluate(() => window.__noetExtras.attachFiles([new File(['shared bytes'], 's.txt', { type: 'text/plain' })]));
      await sleep(800);
      const meta = await page.evaluate(() => {
        const a = window.__noetApp, n = a.active();
        a.setState({ notes: a.state.notes.concat([Object.assign({}, n, { id: 'copy-' + n.id, title: 'The copy', attachments: n.attachments.slice() })]) });
        return n.attachments[0];
      });
      await page.evaluate(() => { const a = window.__noetApp; return a.deleteNote(a.state.activeId); });
      await page.evaluate(async (m) => { const a = window.__noetApp; a.openNote('copy-' + a.state.notes.find((n) => n.title === 'The copy').id.slice(5)); await new Promise((r) => setTimeout(r, 300)); await window.__noetExtras.Attach.remove(m); }, meta);
      same(await page.evaluate(async (m) => { const f = await window.__noetExtras.Attach.readLocal(m); return f ? await f.text() : null; }, meta), 'shared bytes', 'the bytes are still there');
      /* and when the Trash cannot be read, or a note comes back while it is being read, they stay */
      const kept = await page.evaluate(async (m) => {
        const a = window.__noetApp, X = window.__noetExtras.Attach, holds = window.NoetTrash.holds, out = [];
        const read = async () => { const f = await X.readLocal(m); return f ? f.text() : null; };
        window.NoetTrash.holds = () => Promise.reject(new Error('unreadable (test)'));
        await X.dropBytes('nobody', Object.assign({}, m));
        out.push(await read());
        const gone = a.state.notes.map((n) => Object.assign({}, n, { attachments: (n.attachments || []).filter((x) => x.id !== m.id) }));
        a.setState({ notes: gone });
        window.NoetTrash.holds = async () => { a.setState({ notes: gone.concat([{ id: 'came-back', title: 'Back', html: '', updated: Date.now(), attachments: [m] }]) }); return false; };
        await X.dropBytes('nobody', m);
        out.push(await read());
        window.NoetTrash.holds = holds;
        return out;
      }, meta);
      same(kept, ['shared bytes', 'shared bytes'], 'kept on an unreadable Trash and on a note that came back');
    }],
    ['the delete question says the note can be restored', async () => {
      await t.fresh('Ask first');
      await page.evaluate(() => window.__noetApp.openSheetMenu('confirm', document.querySelector('.dk-morebtn')));
      await page.getByText('Delete “Ask first”?').first().waitFor();
      expect(await page.getByText('You can restore it from the Trash.').count() === 1, 'no restore line');
      expect(await page.getByText('cannot be undone').count() === 0, 'still says it cannot be undone');
    }],
    ['when the Trash cannot be written the note is not deleted', async () => {
      await t.fresh('Stays put');
      await page.keyboard.type('do not lose me');
      await sleep(1300);
      await page.evaluate(() => { const s = window.__noetPlatform.store; window.__execSet = s.execSet; s.execSet = () => Promise.reject(new Error('disk full (test)')); });
      await t.deleteOpenNote();
      await sleep(600);
      await page.evaluate(() => { window.__noetPlatform.store.execSet = window.__execSet; });
      expect((await t.notes()).some((n) => n.title === 'Stays put' && n.html.includes('do not lose me')), 'the note is still there');
      expect((await page.locator('text=Not deleted').count()) > 0, 'and says so');
    }],
    ['Delete forever asks twice and removes it for good', async () => {
      await t.openTrash();
      await press('#__dv .row:has-text("Last words") [data-dv=forever]');
      await sleep(200);
      expect((await t.trashRows()).includes('Last words'), 'one press only asks');
      await press('#__dv .row:has-text("Last words") [data-dv=forever]');
      await sleep(500);
      expect(!(await t.trashRows()).includes('Last words'), 'gone');
      await t.closeTrash();
    }],
    ['a note deleted from the list selection goes to the Trash too', async () => {
      await t.fresh('Bulk one');
      await t.fresh('Bulk two');
      await page.evaluate(async () => { const a = window.__noetApp; a.flushEditor(); await a.deleteNotes(a.state.notes.filter((n) => /^Bulk/.test(n.title)).map((n) => n.id)); });
      await t.openTrash();
      same((await t.trashRows()).filter((r) => /^Bulk/.test(r)).sort(), ['Bulk one', 'Bulk two'], 'both listed');
    }],
    ['Empty Trash asks twice, then nothing is left, also after a reload', async () => {
      await press('#__dv [data-dv=empty]');
      await sleep(200);
      expect((await t.trashRows()).length > 0, 'one press only asks');
      await press('#__dv [data-dv=empty]');
      await page.waitForSelector('#__dv p:has-text("Nothing here.")');
      await t.closeTrash();
      await t.reload();
      same(await page.evaluate(async () => (await window.NoetTrash.list()).length), 0, 'still empty');
    }]
  ];
}

let passed = 0, failed = 0, ran = 0;
const runs = ENGINES.flatMap((engine) => [false, true].map((phone) => ({ engine, phone })));
try {
  for (const { engine, phone } of runs) {
    const label = engine + (phone ? ' phone' : ' desk');
    const errors = [];
    const t = await open(engine, phone, errors);
    const list = checks(t, phone);
    expect(list.length === CHECKS, 'expected ' + CHECKS + ' checks, have ' + list.length);
    for (const [name, fn] of list) {
      if (process.env.ONLY && !name.includes(process.env.ONLY)) continue;
      ran++;
      try { await fn(); passed++; console.log('PASS ' + label + ': ' + name); }
      catch (e) {
        failed++;
        console.log('FAIL ' + label + ': ' + name + '\n  ' + e.message.split('\n').slice(0, 6).join('\n  '));
        if (process.env.SHOTS) await t.page.screenshot({ path: path.join(process.env.SHOTS, label.replace(' ', '-') + '-' + ran + '.png') });
        /* a later check must not fail only because a sheet or menu was left open */
        await t.page.evaluate(() => { window.__noetDevsync && window.__noetDevsync.close(); window.__noetApp.setState({ menu: null, slash: null }); document.documentElement.setAttribute('data-tk-drawer', ''); }).catch(() => {});
      }
    }
    if (process.env.SHOTS && !process.env.ONLY) {
      await t.page.evaluate(() => { const a = window.__noetApp; const n = a.state.notes.find((x) => x.title === 'Imported list'); if (n) a.openNote(n.id); });
      await sleep(500);
      await t.page.screenshot({ path: path.join(process.env.SHOTS, label.replace(' ', '-') + '-list.png') });
    }
    if (errors.length) { failed++; console.log('FAIL ' + label + ': page errors: ' + errors.slice(0, 5).join(' | ')); }
    await t.ctx.close();
  }
} finally {
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
if (!process.env.ONLY && ran !== CHECKS * runs.length) { console.error('harness: ran ' + ran + ' of ' + CHECKS * runs.length); process.exit(2); }
console.log('features: ' + passed + ' passed, ' + failed + ' failed (' + ran + ' checks)');
process.exit(failed ? 1 : 0);
