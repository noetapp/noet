#!/usr/bin/env node
// test-device — the MCP program as a paired device, end to end: a real browser running the app,
// the real relay.php (the one the Docker image ships) on this machine, and a real MCP client over
// stdio. Nothing leaves loopback; every key and folder is made by the run.
//
//   node mcp/test-device.js                  exit 0 = PASS, 1 = a check FAILED, 2 = harness
//   DELIVERY=retain|until-synced (default: both)   PLAYWRIGHT_FROM=…
'use strict';
const { spawn, spawnSync } = require('child_process');
const { createRequire } = require('module');
const crypto = require('crypto');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.env.DELIVERY) {
  let code = 0;
  for (const d of ['until-synced', 'retain']) {
    console.log('== relay delivery: ' + d);
    code = Math.max(code, spawnSync(process.execPath, [__filename], { stdio: 'inherit', env: Object.assign({}, process.env, { DELIVERY: d }) }).status);
  }
  process.exit(code);
}

const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'source-app');
const INDEX = path.join(__dirname, 'index.js');
const RELAY_PHP = path.join(ROOT, 'docker/vendor/devsync/relay.php');
let pw;
try {
  pw = createRequire(process.env.PLAYWRIGHT_FROM || path.join(__dirname, '..', 'tests', 'package.json'))('playwright');
  require('@modelcontextprotocol/sdk/server/mcp.js');
} catch (e) { console.error('harness: ' + e.message); process.exit(2); }

const EXPECTED_CHECKS = 14;   // hard-coded on purpose
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-mcp-device-'));
const DATA = path.join(TMP, 'mcp'), RDATA = path.join(TMP, 'relay-data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const expect = (cond, what) => { if (!cond) throw new Error(what); };
const same = (a, b, what) => expect(JSON.stringify(a) === JSON.stringify(b), what + '\n    got  ' + JSON.stringify(a) + '\n    want ' + JSON.stringify(b));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);
const children = [];
process.on('exit', () => { for (const c of children) { try { c.kill('SIGTERM'); } catch (e) {} } });   // only our own

let passed = 0, failed = false;
async function check(name, fn) {
  if (failed) return;
  try { await fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed = true; console.log('FAIL ' + name + '\n  ' + e.message); }
}

(async () => {
  const relayPort = await freePort(), RELAY = 'http://127.0.0.1:' + relayPort;
  fs.writeFileSync(path.join(TMP, 'relay.config.php'), `<?php return ['dataDir'=>'${RDATA}','delivery'=>'${process.env.DELIVERY}','requireGate'=>false,'corsOrigins'=>['*'],'rateWritesPerMinute'=>100000,'rateReadsPerMinute'=>100000];\n`);
  const php = spawn('php', ['-d', 'post_max_size=32M', '-S', '127.0.0.1:' + relayPort, RELAY_PHP],
    { env: { ...process.env, DEVSYNC_CONFIG: path.join(TMP, 'relay.config.php'), PHP_CLI_SERVER_WORKERS: '4' }, stdio: 'ignore' });
  children.push(php);

  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
  const web = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/Notes.dc.html';
    if (p === '/changelog.json') { res.writeHead(200, { 'content-type': TYPES['.json'] }); return res.end('{}'); }
    const f = path.join(APP, path.normalize(p));
    fs.readFile(f, (err, buf) => {
      if (err || !f.startsWith(APP)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
      res.end(p === '/sync-config.js' ? buf + `\nwindow.__NOET_SYNC_CONFIG = { devsync: { relayUrl: '${RELAY}' } };\n` : buf);
    });
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  for (let i = 0; i < 50; i++) { try { await fetch(RELAY + '/v1/info'); break; } catch (e) { await sleep(100); } }

  /* ---------- the browser device ---------- */
  const browser = await pw.chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:' + web.address().port + '/Notes.dc.html');
  await page.waitForFunction(() => window.__noetDevsync && window.__noetApp && window.__noetApp.booted, null, { timeout: 30000 });
  const sync = () => page.evaluate(() => window.__noetDevsync.syncNow()).catch(() => {});
  const lib = () => page.evaluate(async () => {
    const app = window.__noetApp;
    app.flushEditor();
    const out = [];
    for (const n of app.state.notes) {
      const atts = [];
      for (const m of n.attachments || []) { const f = await window.__noetExtras.Attach.readLocal(m); atts.push([m.name, f ? await f.text() : null]); }
      const folder = (app.state.folders.find((x) => x.id === n.folder) || {}).name || '';
      out.push({ id: n.id, title: n.title, html: n.html, folder, archived: !!n.archived, atts });
    }
    return out;
  });
  const byTitle = async (t) => (await lib()).find((n) => n.title === t);
  const addNote = (id, title, html, folder) => page.evaluate(([id, title, html, folder]) => new Promise((done) => {
    const app = window.__noetApp;
    const folders = folder ? app.state.folders.concat([{ id: 'f-' + id, name: folder, parent: null }]) : app.state.folders;
    app.setState({ folders, notes: app.state.notes.concat([{ id, title, html, folder: folder ? 'f-' + id : null, updated: Date.now(), attachments: [] }]), activeId: id, tabs: [id] },
      () => { app.loadEditor(true); app.persist(); done(); });
  }), [id, title, html, folder]);
  const editNote = (id, patch) => page.evaluate(([id, patch]) => new Promise((done) => {
    const app = window.__noetApp;
    app.setState({ notes: app.state.notes.map((n) => (n.id === id ? Object.assign({}, n, patch, { updated: Date.now() }) : n)) },
      () => { app._loaded = null; app.loadEditor(true); app.persist(); done(); });
  }), [id, patch]);
  async function until(what, ok, ms = 60000) {
    const end = Date.now() + ms;
    for (;;) {
      await sync();
      if (await ok()) return;
      if (Date.now() > end) throw new Error('never happened: ' + what + '\n  browser: ' + JSON.stringify((await lib()).map((n) => [n.title, n.html.slice(0, 60)])));
      await sleep(400);
    }
  }

  /* ---------- the MCP program ---------- */
  const env = Object.assign({}, process.env, { NOET_MCP_DATA: DATA, NOET_DEVICE_NAME: 'Test agent' });
  delete env.NOET_RELAY_URL; delete env.NOET_PAIR_CODE; delete env.NOET_AUTH;
  const run = (args, input) => new Promise((done) => {
    const c = spawn(process.execPath, [INDEX, ...args], { env });
    children.push(c);
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (status, signal) => done({ status, signal, out, err }));
    c.stdin.end(input || '');
  });
  /* the other device has to be awake while this one joins */
  async function pair(code, awake = sync) {
    let res = null;
    run(['pair'], code + '\n').then((r) => { res = r; });
    while (!res) { await awake(); await sleep(500); }
    return res;
  }
  function client() {
    const c = spawn(process.execPath, [INDEX], { env: Object.assign({}, env, { NOET_AUTH: 'device' }) });
    children.push(c);
    const waiting = new Map();
    let buf = '', seq = 0;
    c.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
      }
    });
    const rpc = (method, params) => new Promise((res, rej) => {
      const id = ++seq;
      const t = setTimeout(() => rej(new Error('no reply to ' + method)), 30000);
      waiting.set(id, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); });
      c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    const ready = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
      .then(() => c.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'));
    return {
      proc: c,
      tools: async () => { await ready; return (await rpc('tools/list', {})).tools.map((t) => t.name).sort(); },
      call: async (name, args) => { await ready; const r = await rpc('tools/call', { name, arguments: args || {} }); return { text: r.content[0].text, error: !!r.isError }; },
      end: () => new Promise((done) => { c.on('close', done); c.stdin.end(); })
    };
  }
  const okCall = async (m, name, args) => { const r = await m.call(name, args); expect(!r.error && !/^Error/.test(r.text), name + ': ' + r.text); return r.text; };
  const code = () => page.evaluate(() => window.__noetDevsync.code());

  let mcp;
  await check('unpaired, the tools say how to pair and nothing is written', async () => {
    const m = client();
    const r = await m.call('list_folders');
    expect(r.error && /not paired/.test(r.text), r.text);
    await m.end();
    expect(!fs.existsSync(path.join(DATA, 'state.json')), 'state written while unpaired');
  });

  await check('pairs by code (stdin) and holds a readable copy, attachment bytes included', async () => {
    await page.evaluate((u) => window.__noetDevsync.createLibrary({ relayUrl: u, name: 'Browser' }), RELAY);
    await addNote('n1001', 'Alpha', '<div>alpha SECRETMARKER</div>', 'Work');
    await page.evaluate(() => window.__noetExtras.attachFiles([new File(['ATTMARKER bytes'], 'a.txt', { type: 'text/plain' })]));
    await sleep(1500); await sync();
    const r = await pair(await code());
    same(r.status, 0, 'pair exit: ' + r.signal + ' ' + r.err + r.out);
    expect(r.out.includes('paired with ' + RELAY), r.out);
    await until('the MCP copy has note and file', async () => {
      await run(['status']);
      return fs.readFileSync(path.join(DATA, 'state.json'), 'utf8').includes('SECRETMARKER') &&
        walk(path.join(DATA, 'files')).some((f) => fs.readFileSync(f, 'utf8') === 'ATTMARKER bytes');
    });
    same(fs.statSync(path.join(DATA, 'device.json')).mode & 0o777, 0o600, 'key file mode');
  });

  await check('lists, searches and reads what the browser wrote; no delete tool', async () => {
    mcp = client();
    same(await mcp.tools(), ['add_attachment', 'archive_note', 'create_note', 'get_note', 'list_folders', 'search_notes', 'set_attachment_inline', 'set_attachment_size', 'update_note'], 'tools');
    expect((await okCall(mcp, 'list_folders')).includes('Work (1)'), 'folder list');
    expect((await okCall(mcp, 'search_notes', { query: 'secretmarker' })).includes('n1001'), 'search');
    const note = await okCall(mcp, 'get_note', { id: 'n1001' });
    expect(/TITLE: Alpha/.test(note) && /FOLDER: Work/.test(note) && /ATTACHMENTS: a\.txt/.test(note) && /alpha SECRETMARKER/.test(note), note);
  });

  await check('a note it creates, with folders and a file, reaches the browser', async () => {
    const src = path.join(TMP, 'r.txt'); fs.writeFileSync(src, 'from the agent');
    await okCall(mcp, 'create_note', { title: 'From agent', markdown: '# Head\n\n- one', folder: 'Inbox', parent_folder: 'Agents', attachments: [{ path: src, name: 'r.txt' }] });
    await until('note in browser', async () => { const n = await byTitle('From agent'); return !!n && n.atts.length === 1 && n.atts[0][1] === 'from the agent'; });
    const n = await byTitle('From agent');
    same(n.html, '<h2>Head</h2>\n<div><br></div>\n<ul>\n<li>one</li>\n</ul>', 'body');
    same(n.folder, 'Inbox', 'folder');
    same(await page.evaluate(() => { const f = window.__noetApp.state.folders; const i = f.find((x) => x.name === 'Inbox'); return (f.find((x) => x.id === i.parent) || {}).name; }), 'Agents', 'parent folder');
  });

  await check('updates and archives converge, and browser edits are read back', async () => {
    await okCall(mcp, 'update_note', { id: 'n1001', markdown: 'added by agent', mode: 'append' });
    await until('append in browser', async () => /alpha SECRETMARKER[\s\S]*added by agent/.test((await byTitle('Alpha')).html));
    same((await byTitle('Alpha')).atts, [['a.txt', 'ATTMARKER bytes']], 'attachment kept');
    await editNote('n1001', { title: 'Alpha renamed' });
    await until('rename read by MCP', async () => (await okCall(mcp, 'get_note', { id: 'n1001' })).includes('TITLE: Alpha renamed'));
    const id = (await byTitle('From agent')).id;
    await okCall(mcp, 'archive_note', { id });
    await until('archived in browser', async () => (await byTitle('From agent')).archived);
    same((await byTitle('From agent')).atts.length, 1, 'archive keeps the file');
  });

  await check('the daemon keeps the copy current with no tool call', async () => {
    await mcp.end();
    const d = spawn(process.execPath, [INDEX, 'daemon'], { env, stdio: 'ignore' });
    children.push(d);
    await addNote('n1002', 'Daemon', '<div>DAEMONMARK</div>');
    await until('daemon copy', async () => fs.readFileSync(path.join(DATA, 'state.json'), 'utf8').includes('DAEMONMARK'));
    mcp = client();   // shares the folder with the running daemon
    await okCall(mcp, 'update_note', { id: 'n1002', markdown: 'beside the daemon', mode: 'append' });
    await until('write beside daemon', async () => (await byTitle('Daemon')).html.includes('beside the daemon'));
    const gone = new Promise((r) => d.on('close', r)); d.kill('SIGTERM'); await gone;
  });

  await check('the same text edited offline in the browser and by the agent keeps both', async () => {
    await ctx.setOffline(true);
    await editNote('n1002', { html: '<div>browser version</div>' });
    await sleep(1500); await sync();
    await okCall(mcp, 'update_note', { id: 'n1002', markdown: 'agent version', mode: 'replace' });
    await ctx.setOffline(false);
    await until('both versions on both', async () => {
      await mcp.call('list_folders');
      const b = (await lib()).filter((n) => n.title.startsWith('Daemon'));
      const m = await okCall(mcp, 'search_notes', { query: 'version' });
      return b.length === 2 && /browser version/.test(b.map((n) => n.html).join()) && /agent version/.test(b.map((n) => n.html).join()) && /browser version/.test(m) && /agent version/.test(m);
    });
  });

  await check('a write based on a stale read is refused, not applied over the other edit', async () => {
    const { createDevice } = require('./device');
    const dev = createDevice({ env });
    const stale = (await dev.request('/sync?since=0')).notes.find((n) => n.id === 'n1001');
    await editNote('n1001', { html: '<div>newer from browser</div>' });
    await until('newer text on the MCP side', async () => { await dev.sync(); return fs.readFileSync(path.join(DATA, 'state.json'), 'utf8').includes('newer from browser'); });
    let err = null;
    await dev.request('/note', { method: 'PUT', body: { id: 'n1001', updated: Date.now(), title: stale.title, html: stale.html + '<div>stale append</div>', folder: stale.folder, attachments: stale.attachments } }).catch((e) => { err = e; });
    same(err && err.status, 409, 'status');
    await sync();
    same((await byTitle('Alpha renamed')).html, '<div>newer from browser</div>', 'text kept');
    await dev.close();
  });

  await check('a note deleted in the browser disappears for the agent', async () => {
    await page.evaluate(() => new Promise((done) => {
      const app = window.__noetApp;
      app.setState({ notes: app.state.notes.filter((n) => n.id !== 'n1002'), activeId: 'n1001', tabs: ['n1001'] }, () => { app._loaded = null; app.loadEditor(true); app.persist(); done(); });
    }));
    await until('gone for the agent', async () => { const r = await mcp.call('get_note', { id: 'n1002' }); return /not found/i.test(r.text); });
  });

  await check('the relay never held anything readable', async () => {
    const files = walk(RDATA);
    expect(files.length > 0, 'relay has no files to inspect');
    for (const f of files) expect(!/SECRETMARKER|ATTMARKER|DAEMONMARK|from the agent|Test agent/.test(fs.readFileSync(f, 'latin1')), 'readable content in ' + f);
  });

  await check('after "change key" the agent is shut out until paired again', async () => {
    await page.evaluate(() => window.__noetDevsync.changeKey());
    await addNote('n1003', 'After', '<div>AFTERKEY</div>');
    await sleep(1500); await sync();
    const r = await mcp.call('search_notes', { query: 'AFTERKEY' });
    expect(r.error && /pair again/.test(r.text), r.text);
    const p = await pair(await code());
    same(p.status, 0, 're-pair: ' + p.err);
    await until('new note after re-pairing', async () => (await mcp.call('search_notes', { query: 'AFTERKEY' })).text.includes('n1003'));
  });

  await check('pairing with another library sends it nothing from the old copy', async () => {
    const other = await browser.newContext({ serviceWorkers: 'block' });
    const p2 = await other.newPage();
    await p2.goto('http://127.0.0.1:' + web.address().port + '/Notes.dc.html');
    await p2.waitForFunction(() => window.__noetDevsync && window.__noetApp && window.__noetApp.booted, null, { timeout: 30000 });
    await p2.evaluate((u) => window.__noetDevsync.createLibrary({ relayUrl: u, name: 'Stranger' }), RELAY);
    const awake = () => p2.evaluate(() => window.__noetDevsync.syncNow()).catch(() => {});
    const r = await pair(await p2.evaluate(() => window.__noetDevsync.code()), awake);
    same(r.status, 0, 'pair: ' + r.err);
    for (let i = 0; i < 6; i++) { await run(['status']); await awake(); await sleep(500); }
    const theirs = await p2.evaluate(() => JSON.stringify(window.__noetApp.state.notes));
    expect(!/AFTERKEY|newer from browser/.test(theirs), 'the other library received the old notes: ' + theirs.slice(0, 300));
    expect(!/AFTERKEY/.test(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')), 'old notes still in the live copy');
    expect(fs.readFileSync(path.join(DATA, 'previous/state.json'), 'utf8').includes('AFTERKEY'), 'old copy not kept');
    await other.close();
  });

  await check('a file id that is a path is never written', async () => {
    const dev = require('./device.js').createDevice({ env });
    for (const bad of ['../escaped', '../../escaped-further-out00', 'a/b']) {
      let err = null;
      await dev.files.write(bad, Buffer.from('x')).catch((e) => { err = e; });
      expect(err && /not a file id/.test(err.message), bad + ': ' + (err ? err.message : 'written'));
    }
    expect(!fs.existsSync(path.join(DATA, 'escaped')), 'escaped the files folder');
  });

  await check('unpair removes the key and the copy', async () => {
    await mcp.end();
    same((await run(['unpair'])).status, 0, 'exit');
    same(walk(DATA), [], 'left behind');
  });

  await browser.close(); web.close(); php.kill('SIGTERM');
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + passed + ' of ' + EXPECTED_CHECKS + ' checks passed');
  process.exit(failed || passed !== EXPECTED_CHECKS ? 1 : 0);
})().catch((e) => { console.error('harness: ' + e.stack); process.exit(2); });
