#!/usr/bin/env node
// test-add-attachment — drives the real noet MCP server (spawned over stdio)
// against a local stub service on 127.0.0.1 (OS-assigned ephemeral port; no
// server, no Supabase — the fake token's exp is ~1y out, so accessToken()'s
// local decode never refreshes). Asserts full tools/call round-trips; the
// stub-recorded PUT bodies are the ground truth for what the server wrote.
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

// the attribute namespaces of an inline image, in the order the server writes them
const ATT_NS = [
  'data-noet-',
];
const imgOpen = (id) => '<img ' + ATT_NS.map((p) => p + 'att="' + id + '"').join(' ') + ' ';

const T0 = 1700000000000;          // fixed seed updated for most stub notes
const FUTURE = Date.now() + 300000; // future stamp: forces the stored+1 branch

// ---------- assert harness (the run counter is itself asserted at the end) ----------
let runs = 0, failures = 0;
function ok(cond, label) {
  runs++;
  if (cond) console.log('  ok   ' + label);
  else { failures++; console.log('  FAIL ' + label); }
}
function eq(actual, expected, label) {
  runs++;
  if (actual === expected) console.log('  ok   ' + label);
  else { failures++; console.log('  FAIL ' + label + '\n         expected: ' + JSON.stringify(expected) + '\n         got:      ' + JSON.stringify(actual)); }
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

// ---------- stub noet-notes service ----------
const state = {
  notes: {
    'n-test-1': { id: 'n-test-1', rev: 1, updated: T0, title: 'Tube Notes', html: '<div>original body</div>', folder: 'f-1', attachments: JSON.stringify([{ id: 'existing0', name: 'old.png', type: 'image/png', size: 10, added: T0 }]), deleted: 0, fontSize: 1.25, archived: 0, icon: 'star', favorite: 1 },
    'n-test-2': { id: 'n-test-2', rev: 1, updated: T0, title: 'Alpha Prefix Note', html: '<div>alpha body</div>', folder: null, attachments: '[]', deleted: 0, fontSize: null, archived: 0, icon: null, favorite: 0 },
    'n-test-3': { id: 'n-test-3', rev: 1, updated: T0, title: 'Zed Other Note', html: '<div>zed body</div>', folder: null, attachments: '[]', deleted: 0, fontSize: null, archived: 0, icon: null, favorite: 0 },
    'n-dup-a': { id: 'n-dup-a', rev: 1, updated: T0, title: 'Dup One', html: '<div>a</div>', folder: null, attachments: '[]', deleted: 0, fontSize: null, archived: 0, icon: null, favorite: 0 },
    'n-dup-b': { id: 'n-dup-b', rev: 1, updated: T0, title: 'Dup Two', html: '<div>b</div>', folder: null, attachments: '[]', deleted: 0, fontSize: null, archived: 0, icon: null, favorite: 0 },
    'n-future': { id: 'n-future', rev: 1, updated: FUTURE, title: 'Future Stamped', html: '<div>future</div>', folder: null, attachments: '[]', deleted: 0, fontSize: null, archived: 0, icon: null, favorite: 0 }
  },
  folders: [],
  atts: [],        // recorded PUT /att {id, name, bytes}
  notePuts: [],    // recorded PUT /note bodies (ground truth)
  conflictMode: false
};

const JPG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(32, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(24, 9)]);

const stub = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && u.pathname === '/sync') {
    return json(res, 200, { ok: true, rev: 5, notes: Object.values(state.notes), folders: state.folders });
  }
  if (req.method === 'PUT' && u.pathname === '/note') {
    let b = '';
    req.on('data', (c) => b += c);
    req.on('end', () => {
      const body = JSON.parse(b);
      state.notePuts.push(body);
      if (state.conflictMode) return json(res, 200, { ok: true, conflict: true, rev: 99 });
      state.notes[body.id] = Object.assign({}, state.notes[body.id], body, { rev: 6 });
      return json(res, 200, { ok: true, rev: 6 });
    });
    return;
  }
  if (req.method === 'PUT' && u.pathname === '/att') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      state.atts.push({ id: u.searchParams.get('id'), name: u.searchParams.get('name'), bytes: Buffer.concat(chunks) });
      return json(res, 200, { ok: true, rev: 6 });
    });
    return;
  }
  if (req.method === 'GET' && u.pathname === '/img/thumb.jpg') {
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': JPG.length });
    return res.end(JPG);
  }
  if (req.method === 'GET' && u.pathname === '/img/redir') {
    res.writeHead(302, { Location: '/img/thumb.jpg' });
    return res.end();
  }
  if (req.method === 'GET' && u.pathname === '/img/huge-declared.jpg') {
    // declared Content-Length over the cap, tiny actual body — the pre-read
    // cap check must reject without downloading
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': 21 * 1048576 });
    return res.end(Buffer.alloc(16));
  }
  if (req.method === 'GET' && u.pathname === '/img/huge-stream.jpg') {
    // no Content-Length: 22MB chunked — the stream must abort past the cap
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    const MB = Buffer.alloc(1024 * 1024, 1);
    let sent = 0, stopped = false;
    res.on('close', () => { stopped = true; });
    res.on('error', () => { stopped = true; });
    const pump = () => {
      while (sent < 22 && !stopped) {
        let flush;
        try { flush = res.write(MB); } catch (e) { stopped = true; break; }
        sent++;
        if (!flush) { res.once('drain', pump); return; }
      }
      if (!stopped) { try { res.end(); } catch (e) {} }
    };
    pump();
    return;
  }
  if (req.method === 'GET' && u.pathname === '/img/404.jpg') {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('nope');
  }
  if (req.method === 'GET' && u.pathname === '/doc.pdf') {
    const pdf = Buffer.from('%PDF-1.4 fake but plausible');
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length });
    return res.end(pdf);
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{}');
});

// ---------- spawn the MCP server ----------
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-att-test-'));
const tokenFile = path.join(tmpdir, 'token.json');
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const fakeJwt = b64url({ alg: 'none', typ: 'JWT' }) + '.' +
  b64url({ exp: Math.floor(Date.now() / 1000) + 365 * 24 * 3600, sub: 'test-user' }) + '.sig';
fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'unused', access_token: fakeJwt }));

const env = Object.assign({}, process.env, { NOET_TOKEN_FILE: tokenFile });
let proc = null;
let buf = '';
const pending = new Map();
let nextId = 1;
function rpc(method, params) {
  return new Promise((res) => {
    const id = nextId++;
    pending.set(id, res);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
async function call(tool, args) {
  const r = await rpc('tools/call', { name: tool, arguments: args });
  if (r.error) return { text: JSON.stringify(r.error), isError: true };
  return { text: r.result.content[0].text, isError: !!r.result.isError };
}

setTimeout(() => { console.error('TIMEOUT: test hung'); process.exit(1); }, 90000).unref();

const EXPECTED_CHECKS = 64;

stub.listen(0, '127.0.0.1', async () => {
  const STUB = 'http://127.0.0.1:' + stub.address().port;
  env.NOET_SERVICE = STUB;
  proc = spawn('node', [path.join(__dirname, 'index.js')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      } catch (e) {}
    }
  });
  proc.stderr.on('data', (d) => console.error('srv:', d.toString().trim()));
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  // --- 1. happy path: note_id + url, explicit name + alt ---
  const r1 = await call('add_attachment', { note_id: 'n-test-1', url: STUB + '/img/thumb.jpg', name: 'abc123.jpg', alt: 'the thumbnail' });
  ok(!r1.isError, 'happy path: tool succeeds');
  const s1 = JSON.parse(r1.text);
  ok(s1.ok === true && s1.note_id === 'n-test-1' && s1.name === 'abc123.jpg' && s1.type === 'image/jpeg' && s1.size === JPG.length && s1.image === true, 'happy path: summary fields (id/name/type/size/image)');
  ok(/^[A-Za-z0-9_-]{6,64}$/.test(s1.attachment_id), 'attachment id matches the service regex shape');
  eq(state.atts.length, 1, 'one blob uploaded to PUT /att');
  ok(state.atts[0].id === s1.attachment_id && state.atts[0].name === 'abc123.jpg' && state.atts[0].bytes.equals(JPG), 'uploaded blob: right id, name, and raw bytes');
  const p1 = state.notePuts[0];
  ok(!!p1, 'note PUT recorded');
  eq(p1.title, 'Tube Notes', 'title preserved');
  eq(p1.folder, 'f-1', 'folder preserved');
  eq(p1.fontSize, 1.25, 'fontSize preserved');
  eq(p1.icon, 'star', 'icon preserved');
  eq(p1.favorite, 1, 'favorite preserved');
  eq(p1.archived, 0, 'archived preserved');
  ok(Array.isArray(p1.attachments) && p1.attachments.length === 2 && p1.attachments[0].id === 'existing0', 'attachments APPENDED to the existing array, not replaced');
  eq(p1.attachments[1].id, s1.attachment_id, 'new attachment appended with its id');
  eq(p1.attachments[1].name, 'abc123.jpg', 'appended meta: name');
  eq(p1.attachments[1].type, 'image/jpeg', 'appended meta: type');
  eq(p1.attachments[1].size, JPG.length, 'appended meta: size');
  ok(typeof p1.attachments[1].added === 'number', 'appended meta: added is a number');
  const imgTag = imgOpen(s1.attachment_id) + 'alt="the thumbnail" style="max-width:100%;border-radius:8px;margin:4px 6px 4px 0;">';
  eq(p1.html, imgTag + '<div>original body</div>', 'img tag prepended at the very top, original html intact');
  ok(p1.updated > T0, 'updated strictly increased');

  // --- 2. redirect + default name derivation ---
  const r2 = await call('add_attachment', { note_id: 'n-test-2', url: STUB + '/img/redir' });
  ok(!r2.isError, 'redirect: tool succeeds');
  const s2 = JSON.parse(r2.text);
  eq(s2.name, 'redir', 'default name derived from the URL path');
  eq(s2.type, 'image/jpeg', 'type from the FINAL response after redirect');
  ok(s2.image === true && s2.attachment_id !== s1.attachment_id, 'fresh attachment id per upload');

  // --- 3. title-prefix resolution ---
  const r3 = await call('add_attachment', { title: 'Alpha Pref', url: STUB + '/img/thumb.jpg' });
  ok(!r3.isError, 'title prefix: tool succeeds');
  const p3 = state.notePuts[state.notePuts.length - 1];
  eq(p3.id, 'n-test-2', 'title prefix resolved to n-test-2');
  const s3 = JSON.parse(r3.text);
  eq(state.notes['n-test-2'].attachments.length, 2, 'n-test-2 now carries two attachments (both calls appended)');
  const img2 = imgOpen(s2.attachment_id) + 'alt="redir" style="max-width:100%;border-radius:8px;margin:4px 6px 4px 0;">';
  const img3 = imgOpen(s3.attachment_id) + 'alt="thumb.jpg" style="max-width:100%;border-radius:8px;margin:4px 6px 4px 0;">';
  eq(state.notes['n-test-2'].html, img3 + img2 + '<div>alpha body</div>', 'second image prepended above the first, original html intact');

  // --- 4. exactly-one-of validation ---
  const v1 = await call('add_attachment', { note_id: 'n-test-1', title: 'Tube Notes', url: STUB + '/img/thumb.jpg' });
  ok(v1.isError && /exactly one of note_id or title/.test(v1.text), 'rejects note_id AND title');
  const v2 = await call('add_attachment', { url: STUB + '/img/thumb.jpg' });
  ok(v2.isError && /exactly one of note_id or title/.test(v2.text), 'rejects neither note_id nor title');
  const pngTmp = path.join(tmpdir, 'photo.bin');
  fs.writeFileSync(pngTmp, PNG);
  const v3 = await call('add_attachment', { note_id: 'n-test-3', url: STUB + '/img/thumb.jpg', path: pngTmp });
  ok(v3.isError && /exactly one of url or path/.test(v3.text), 'rejects url AND path');
  const v4 = await call('add_attachment', { note_id: 'n-test-3' });
  ok(v4.isError && /exactly one of url or path/.test(v4.text), 'rejects neither url nor path');
  const v5 = await call('add_attachment', { note_id: 'n-test-3', url: 'ftp://x/y.png' });
  ok(v5.isError && /http\(s\)/.test(v5.text), 'rejects non-http url');
  const v6 = await call('add_attachment', { note_id: 'n-test-3', path: 'relative/x.png' });
  ok(v6.isError && /absolute/.test(v6.text), 'rejects relative path');
  const v7 = await call('add_attachment', { note_id: 'n-test-3', path: tmpdir });
  ok(v7.isError && /not a regular file/.test(v7.text), 'rejects a directory path');
  const bigTmp = path.join(tmpdir, 'big.bin');
  fs.closeSync(fs.openSync(bigTmp, 'w'));
  fs.truncateSync(bigTmp, 21 * 1024 * 1024);   // sparse: over the 20MB cap without writing 21MB
  const v8 = await call('add_attachment', { note_id: 'n-test-3', path: bigTmp });
  ok(v8.isError && /too large/.test(v8.text), 'rejects a path over the size cap');

  // --- 5. resolution failures ---
  const f1 = await call('add_attachment', { note_id: 'nope', url: STUB + '/img/thumb.jpg' });
  ok(f1.isError && /not found/i.test(f1.text), 'unknown note_id errors');
  const f2 = await call('add_attachment', { title: 'Dup', url: STUB + '/img/thumb.jpg' });
  ok(f2.isError && /ambiguous/i.test(f2.text) && f2.text.includes('Dup One') && f2.text.includes('Dup Two'), 'ambiguous title prefix errors and lists matches');

  // --- 6. local-path variant: sniffed image, alt escaping ---
  const r6 = await call('add_attachment', { note_id: 'n-test-3', path: pngTmp, alt: 'quote "x" <b>' });
  ok(!r6.isError, 'path variant (image): tool succeeds');
  const s6 = JSON.parse(r6.text);
  eq(s6.type, 'image/png', 'magic-byte sniff: PNG');
  eq(s6.name, 'photo.bin', 'default name from local filename');
  ok(s6.image === true, 'sniffed image classified as image');
  const p6 = state.notePuts[state.notePuts.length - 1];
  const img6 = imgOpen(s6.attachment_id) + 'alt="quote &quot;x&quot; &lt;b&gt;" style="max-width:100%;border-radius:8px;margin:4px 6px 4px 0;">';
  eq(p6.html, img6 + '<div>zed body</div>', 'alt attribute HTML-escaped, img prepended');

  // --- 7. local-path variant: non-image leaves html alone ---
  fs.writeFileSync(path.join(tmpdir, 'notes.txt'), 'plain text bytes');
  const r7 = await call('add_attachment', { note_id: 'n-test-3', path: path.join(tmpdir, 'notes.txt'), name: 'evil/../notes.txt' });
  ok(!r7.isError, 'path variant (non-image): tool succeeds');
  const s7 = JSON.parse(r7.text);
  eq(s7.type, 'application/octet-stream', 'unknown bytes default to octet-stream');
  eq(s7.image, false, 'non-image flag');
  eq(s7.name, 'evil_.._notes.txt', 'client-side name sanitization strips path separators');
  const p7 = state.notePuts[state.notePuts.length - 1];
  eq(p7.html, img6 + '<div>zed body</div>', 'non-image: html untouched (chip renders from attachments)');
  eq(state.notes['n-test-3'].attachments.length, 2, 'non-image still appended to attachments');

  // --- 8. url non-image content-type ---
  const r8 = await call('add_attachment', { note_id: 'n-dup-a', url: STUB + '/doc.pdf' });
  ok(!r8.isError, 'url pdf: tool succeeds');
  const s8 = JSON.parse(r8.text);
  eq(s8.type, 'application/pdf', 'type from Content-Type header');
  eq(s8.image, false, 'pdf is not an image');
  eq(state.notes['n-dup-a'].html, '<div>a</div>', 'pdf: html untouched');

  // --- 9. oversize: declared Content-Length ---
  const attsBefore = state.atts.length;
  const o1 = await call('add_attachment', { note_id: 'n-dup-b', url: STUB + '/img/huge-declared.jpg' });
  ok(o1.isError && /too large/i.test(o1.text), 'oversize (declared Content-Length) rejected before download');
  eq(state.atts.length, attsBefore, 'oversize declared: no blob uploaded');

  // --- 10. oversize: streamed body with no Content-Length ---
  const o2 = await call('add_attachment', { note_id: 'n-dup-b', url: STUB + '/img/huge-stream.jpg' });
  ok(o2.isError && /too large/i.test(o2.text), 'oversize (streamed) aborted mid-stream');
  eq(state.atts.length, attsBefore, 'oversize streamed: no blob uploaded');

  // --- 11. fetch failure surfaces the status ---
  const e1 = await call('add_attachment', { note_id: 'n-dup-b', url: STUB + '/img/404.jpg' });
  ok(e1.isError && /HTTP 404/.test(e1.text), 'fetch failure errors with the status');

  // --- 12. conflict: service returns conflict:true -> must error, not fake success ---
  state.conflictMode = true;
  const c1 = await call('add_attachment', { note_id: 'n-dup-b', url: STUB + '/img/thumb.jpg' });
  ok(c1.isError && /conflict/i.test(c1.text), 'conflict:true surfaced as an error');
  state.conflictMode = false;
  eq(state.notes['n-dup-b'].html, '<div>b</div>', 'conflict: note body unchanged on the service side');

  // --- 13. monotonic updated: stored stamp in the future -> stored+1 ---
  const r13 = await call('add_attachment', { note_id: 'n-future', url: STUB + '/img/thumb.jpg' });
  ok(!r13.isError, 'future-stamped note: tool succeeds');
  const p13 = state.notePuts[state.notePuts.length - 1];
  eq(p13.updated, FUTURE + 1, 'updated = stored+1 when Date.now() is not newer');

  // --- 14. get_note regression after the resolveNote factoring ---
  const g1 = await call('get_note', { title: 'Alpha Pref' });
  ok(!g1.isError && g1.text.startsWith('TITLE: Alpha Prefix Note'), 'get_note: title prefix still resolves');
  ok(/ATTACHMENTS: redir, thumb\.jpg/.test(g1.text), 'get_note lists appended attachments from the mirrored cache');

  // --- harness guard: prove the suite actually ran its checks ---
  console.log('\nchecks run: ' + runs + ', failures: ' + failures);
  if (runs !== EXPECTED_CHECKS) { failures++; console.log('  FAIL harness guard: expected ' + EXPECTED_CHECKS + ' checks to run, got ' + runs + ' — the runner skipped or gained tests'); }
  else console.log('  ok   harness guard: all ' + EXPECTED_CHECKS + ' expected checks ran');

  proc.kill();
  stub.close();
  fs.rmSync(tmpdir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
}).on('error', (e) => { console.error('stub listen failed:', e.message); process.exit(1); });
