#!/usr/bin/env node
'use strict';
/**
 * MCP local-token mode tests (plan M1-M5). Drives the real MCP server over stdio.
 *
 *   node mcp/test-local-mode.js                 # source (needs mcp/node_modules) + the bundle
 *   NOET_TEST_SERVICE=http://127.0.0.1:PORT/api NOET_TEST_TOKEN_FILE=... node mcp/test-local-mode.js
 *       -> point at a real local-token service (track A) instead of the built-in stub;
 *          the stub-only checks (M2 simulated browser edit) are then skipped.
 *
 * The default service is an in-process stub of the plan's frozen contract: /api prefix,
 * Bearer token, /sync, PUT/DELETE /note (baseRev compare-and-set), /folder, /att.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn, spawnSync } = require('child_process');

const MCP = __dirname;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2) + 'abcdefghijklmnop';

// ---------- stub service ----------
function makeStub() {
  const st = { rev: 0, notes: new Map(), folders: new Map(), atts: new Map(), hits: [] };
  const send = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    st.hits.push(req.method + ' ' + u.pathname);
    if (!u.pathname.startsWith('/api/')) return send(res, 404, { ok: false, error: 'not found' });
    if (req.headers.authorization !== 'Bearer ' + TOKEN) return send(res, 401, { ok: false, error: 'unauthorized' });
    const p = u.pathname.slice(4);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      if (req.method === 'GET' && p === '/sync') {
        const since = Number(u.searchParams.get('since') || 0);
        return send(res, 200, { ok: true, rev: st.rev,
          notes: [...st.notes.values()].filter(n => n.rev > since).map(n => Object.assign({}, n, { attachments: JSON.stringify(n.attachments || []) })),
          folders: [...st.folders.values()].filter(f => f.rev > since) });
      }
      if (req.method === 'PUT' && p === '/note') {
        const b = JSON.parse(raw.toString());
        st.notes.set(b.id, { id: b.id, rev: ++st.rev, updated: b.updated, title: b.title, html: b.html, folder: b.folder || null,
          attachments: b.attachments || [], deleted: 0, archived: b.archived ? 1 : 0 });
        return send(res, 200, { ok: true, rev: st.rev });
      }
      if (req.method === 'DELETE' && p === '/note') {
        const row = st.notes.get(u.searchParams.get('id'));
        if (!row) return send(res, 200, { ok: true, rev: st.rev });
        if (u.searchParams.has('baseRev') && row.rev > Number(u.searchParams.get('baseRev'))) return send(res, 409, { ok: false, conflict: true, note: row });
        row.deleted = 1; row.rev = ++st.rev;
        return send(res, 200, { ok: true, rev: st.rev });
      }
      if (req.method === 'PUT' && p === '/folder') {
        const b = JSON.parse(raw.toString());
        st.folders.set(b.id, { id: b.id, rev: ++st.rev, name: b.name, parent: b.parent || null, deleted: 0 });
        return send(res, 200, { ok: true, rev: st.rev });
      }
      if (req.method === 'PUT' && p === '/att') { st.atts.set(u.searchParams.get('id'), raw); return send(res, 200, { ok: true }); }
      send(res, 404, { ok: false, error: 'not found' });
    });
  });
  // what the browser's edit looks like to the service: a newer rev on the same note
  st.browserEdit = (id, html) => { const n = st.notes.get(id); n.html = html; n.rev = ++st.rev; n.updated = Date.now() + 1; };
  st.live = (id) => { const n = st.notes.get(id); return !!n && !n.deleted; };
  return { st, server };
}

// ---------- stdio client ----------
function startMcp(entry, env, cwd) {
  const proc = spawn(process.execPath, [entry], { cwd, env: Object.assign({ PATH: process.env.PATH, HOME: process.env.HOME }, env), stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', err = ''; const pending = new Map(); let nextId = 1;
  proc.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try { const m = JSON.parse(line); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } } catch (e) {}
    }
  });
  proc.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((r) => proc.on('exit', (code) => r(code)));
  const rpc = (method, params) => new Promise((res) => { const id = nextId++; pending.set(id, res); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const c = {
    proc, exited, stderr: () => err,
    async init() { await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } }); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); },
    async tools() { return (await rpc('tools/list', {})).result.tools.map(t => t.name); },
    async call(name, args) { const r = await rpc('tools/call', { name, arguments: args }); return r.result ? { text: r.result.content[0].text, isError: !!r.result.isError } : { text: JSON.stringify(r.error), isError: true }; },
    stop() { try { proc.kill(); } catch (e) {} }
  };
  return c;
}

// ---------- harness ----------
let passed = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message || e).split('\n').join('\n     ')); }
}
const idOf = (text) => /\(id (n-mcp-[^)\s]+)\)/.exec(text)[1];

// preload: records every URL that actually reaches fetch (below the MCP's own guard)
const REC_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-mcp-rec-'));
const REC_FILE = path.join(REC_DIR, 'fetches.log');
const PRELOAD = path.join(REC_DIR, 'record-fetch.js');
fs.writeFileSync(PRELOAD, "const f=globalThis.fetch;globalThis.fetch=function(i,o){require('fs').appendFileSync(" + JSON.stringify(REC_FILE) + ",(typeof i==='string'?i:i.url||String(i))+'\\n');return f(i,o);};\n");
const fetched = () => (fs.existsSync(REC_FILE) ? fs.readFileSync(REC_FILE, 'utf8').split('\n').filter(Boolean) : []);

async function roundTrip(label, entry, service, tokenFile, env, cwd, st) {
  const mcp = startMcp(entry, Object.assign({ NOET_AUTH: 'local-token', NOET_SERVICE: service, NOET_TOKEN_FILE: tokenFile, NODE_OPTIONS: '--require ' + PRELOAD }, env), cwd);
  try {
    await mcp.init();
    await t(label + ': tool list has delete_note plus the home tools', async () => {
      const names = await mcp.tools();
      for (const n of ['list_folders', 'search_notes', 'get_note', 'create_note', 'update_note', 'archive_note', 'add_attachment', 'delete_note']) assert(names.includes(n), 'missing ' + n + ' in ' + names);
    });
    let id;
    await t(label + ': create (with a folder), list, search, get', async () => {
      const c = await mcp.call('create_note', { title: 'Local probe', markdown: '# Heading\n\nzebrafish content', folder: 'Probe folder' });
      assert(!c.isError, c.text); id = idOf(c.text);
      assert(/Probe folder \(1\)/.test((await mcp.call('list_folders', {})).text));
      const s = await mcp.call('search_notes', { query: 'zebrafish' });
      assert(s.text.includes(id) && s.text.includes('Local probe'), s.text);
      const g = await mcp.call('get_note', { id });
      assert(g.text.includes('TITLE: Local probe') && g.text.includes('zebrafish content'), g.text);
    });
    await t(label + ': update (replace + append) then archive and restore', async () => {
      assert(!(await mcp.call('update_note', { id, markdown: 'first body', mode: 'replace' })).isError);
      await mcp.call('update_note', { id, markdown: 'appended line', mode: 'append' });
      const g = (await mcp.call('get_note', { id })).text;
      assert(g.includes('first body') && g.includes('appended line'), g);
      assert(/Archived/.test((await mcp.call('archive_note', { id })).text));
      assert((await mcp.call('search_notes', { query: 'appended' })).text === 'No matches.');
      assert(/Restored/.test((await mcp.call('archive_note', { id, unarchive: true })).text));
      assert((await mcp.call('search_notes', { query: 'appended' })).text.includes(id));
    });
    await t(label + ': an own edit followed by delete succeeds (rev tracked from write responses)', async () => {
      const d = await mcp.call('delete_note', { id });
      assert(!d.isError && /Deleted "Local probe"/.test(d.text), d.text);
      assert((await mcp.call('search_notes', { query: 'zebrafish' })).text === 'No matches.');
      if (st) assert(!st.live(id), 'note still live in the service');
    });
    await t(label + ': a local file attaches (path), a URL is refused without any fetch', async () => {
      const f = path.join(REC_DIR, 'pic.png');
      fs.writeFileSync(f, Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(32)]));
      const before = fetched().length;
      const bad = await mcp.call('create_note', { title: 'url note', markdown: 'x', attachments: [{ url: 'https://example.com/a.png' }] });
      assert(bad.isError && /disabled in local-token mode/.test(bad.text), bad.text);
      const ok = await mcp.call('create_note', { title: 'path note', markdown: 'x', attachments: [{ path: f }] });
      assert(!ok.isError && /1 attachment/.test(ok.text), ok.text);
      assert(!fetched().slice(before).some(u => /example\.com/.test(u)), 'example.com was fetched');
      await mcp.call('delete_note', { id: idOf(ok.text) });
    });
    return mcp;
  } catch (e) { mcp.stop(); throw e; }
}

(async () => {
  const stubbed = !process.env.NOET_TEST_SERVICE;
  let stub = null, service = process.env.NOET_TEST_SERVICE, tokenFile = process.env.NOET_TEST_TOKEN_FILE;
  if (stubbed) {
    stub = makeStub();
    await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
    service = 'http://127.0.0.1:' + stub.server.address().port + '/api';
    tokenFile = path.join(REC_DIR, 'local-token');
    fs.writeFileSync(tokenFile, TOKEN + '\n');
  }
  const st = stub && stub.st;
  const haveSource = fs.existsSync(path.join(MCP, 'node_modules', '@modelcontextprotocol'));

  // ---- M5 first: the bundle, from an empty directory with no node_modules ----
  const bundle = path.join(MCP, 'dist', 'noet-mcp.cjs');
  if (!fs.existsSync(bundle)) {
    const b = spawnSync('sh', [path.join(MCP, 'build.sh')], { encoding: 'utf8' });
    if (b.status !== 0) { console.log('build failed:\n' + b.stdout + b.stderr); process.exit(1); }
  }
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-mcp-empty-'));
  const copy = path.join(empty, 'noet-mcp.cjs');
  fs.copyFileSync(bundle, copy);
  assert(fs.readdirSync(empty).join() === 'noet-mcp.cjs');
  let mcpB = null;
  try {
    mcpB = await roundTrip('bundle(empty dir)', copy, service, tokenFile, {}, empty, st);
    await t('bundle(empty dir): needs no node_modules anywhere on its path', async () => {
      assert(!fs.existsSync(path.join(empty, 'node_modules')));
      assert(!fs.existsSync(path.join(os.tmpdir(), 'node_modules')));
    });
  } finally { if (mcpB) mcpB.stop(); }

  // ---- source entry (same checks) ----
  let mcp = null;
  if (haveSource) {
    try { mcp = await roundTrip('source', path.join(MCP, 'index.js'), service, tokenFile, {}, MCP, st); }
    finally { if (mcp) mcp.stop(); }
  } else console.log('skip source round trip (no mcp/node_modules; run build.sh once)');

  // ---- M2: edit beats delete ----
  if (stubbed) {
    const m = startMcp(copy, { NOET_AUTH: 'local-token', NOET_SERVICE: service, NOET_TOKEN_FILE: tokenFile }, empty);
    try {
      await m.init();
      await t('M2: delete after a browser edit returns "edited since you read it; not deleted" and the note survives', async () => {
        const c = await m.call('create_note', { title: 'Contested', markdown: 'agent text' });
        const id = idOf(c.text);
        await m.call('get_note', { id });                 // the agent reads it...
        st.browserEdit(id, '<div>the user typed this</div>');  // ...the user edits in the browser...
        const d = await m.call('delete_note', { id });   // ...then the agent deletes
        assert(d.isError && /edited since you read it; not deleted/.test(d.text), d.text);
        assert(st.live(id), 'note was deleted despite the newer edit');
        const g = await m.call('get_note', { id });      // re-read, then the delete is allowed
        assert(g.text.includes('the user typed this'), g.text);
        const d2 = await m.call('delete_note', { id });
        assert(!d2.isError && /Deleted/.test(d2.text), d2.text);
        assert(!st.live(id));
      });
      await t('M1: a missing token file fails clearly, and a wrong token is a service error', async () => {
        fs.renameSync(tokenFile, tokenFile + '.gone');
        try {
          const r = await m.call('search_notes', { query: 'x' });
          assert(/local token file not readable/.test(r.text) || r.isError, r.text);
          assert(/local token file not readable/.test(r.text), r.text);
        } finally { fs.renameSync(tokenFile + '.gone', tokenFile); }
        fs.writeFileSync(tokenFile, 'wrong-token\n');
        try { const r = await m.call('search_notes', { query: 'x' }); assert(/unauthorized|HTTP 401/.test(r.text), r.text); }
        finally { fs.writeFileSync(tokenFile, TOKEN + '\n'); }
      });
    } finally { m.stop(); }
  }

  // ---- M1: non-loopback refused ----
  for (const bad of ['http://homeserver.example-tailnet.ts.net:5550', 'https://example.com/api', 'http://10.0.0.5:4321/api', 'http://127.0.0.1.evil.com:4321/api']) {
    await t('M1: NOET_SERVICE=' + bad + ' is refused at startup', async () => {
      const m = startMcp(copy, { NOET_AUTH: 'local-token', NOET_SERVICE: bad, NOET_TOKEN_FILE: tokenFile }, empty);
      const code = await Promise.race([m.exited, new Promise((r) => setTimeout(() => r('hung'), 5000))]);
      m.stop();
      assert(code === 1 && /requires a loopback NOET_SERVICE/.test(m.stderr()), 'exit ' + code + ' ' + m.stderr());
    });
  }

  // ---- M3: no Supabase / non-loopback traffic ----
  await t('M3: every fetch the MCP made in token mode went to loopback, none to Supabase', async () => {
    const urls = fetched();
    assert(urls.length > 20, 'recorder saw only ' + urls.length + ' fetches (is the preload working?)');
    for (const u of urls) assert(/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(u), 'non-loopback fetch: ' + u);
    assert(!urls.some(u => /supabase/i.test(u)));
  });
  await t('M3: the loopback guard also blocks a direct non-loopback fetch from inside the process', async () => {
    const probe = path.join(REC_DIR, 'probe.cjs');
    // loads the bundle's guard by running it as a module with a stdin that never speaks MCP
    fs.writeFileSync(probe, "process.env.NOET_AUTH='local-token';process.env.NOET_SERVICE='http://127.0.0.1:1/api';process.env.NOET_TOKEN_FILE=" + JSON.stringify(tokenFile) +
      ";require(" + JSON.stringify(copy) + ");fetch('https://exampleprojectref000.supabase.co/auth/v1/token').then(()=>{console.log('LEAK');process.exit(3)},(e)=>{console.log('BLOCKED '+e.message);process.exit(0)});\n");
    const r = spawnSync(process.execPath, [probe], { encoding: 'utf8', input: '', timeout: 8000 });
    assert(r.status === 0 && /BLOCKED blocked: local-token mode/.test(r.stdout), r.stdout + r.stderr);
  });

  // ---- M4: home mode unchanged ----
  await t('M4: without NOET_AUTH the tool list has no delete_note (home list unchanged)', async () => {
    const m = startMcp(copy, { NOET_SERVICE: 'http://localhost:5550', NOET_TOKEN_FILE: path.join(REC_DIR, 'nope.json') }, empty);
    try {
      await m.init();
      const names = (await m.tools()).sort();
      assert.deepStrictEqual(names, ['add_attachment', 'archive_note', 'create_note', 'get_note', 'list_folders', 'search_notes', 'set_attachment_inline', 'set_attachment_size', 'update_note']);
      assert(!names.includes('delete_note'));
    } finally { m.stop(); }
  });
  await t('M4: home mode keeps the Supabase-session path (sends the token.json access token, never the local token)', async () => {
    const jwt = ['x', Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url'), 'x'].join('.');
    const home = path.join(REC_DIR, 'home-token.json');
    fs.writeFileSync(home, JSON.stringify({ refresh_token: 'x', access_token: jwt }));
    // a tiny service that records the Authorization header it receives
    let seen = null;
    const probe = http.createServer((req, res) => { seen = req.headers.authorization; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, rev: 1, notes: [], folders: [] })); });
    await new Promise((r) => probe.listen(0, '127.0.0.1', r));
    const m = startMcp(copy, { NOET_SERVICE: 'http://127.0.0.1:' + probe.address().port, NOET_TOKEN_FILE: home }, empty);
    try {
      await m.init();
      const r = await m.call('search_notes', { query: 'x' });
      assert(!r.isError && r.text === 'No matches.', r.text);
      assert(seen === 'Bearer ' + jwt, 'sent ' + seen);
    } finally { m.stop(); probe.close(); }
  });

  if (stub) stub.server.close();
  fs.rmSync(REC_DIR, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('harness error', e); process.exit(2); });
