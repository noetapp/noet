#!/usr/bin/env node
// test-create-with-attachments — drives the real noet MCP server (stdio) against
// a local stub service on 127.0.0.1 (no server, no Supabase, nothing touches the owner's
// real notes). The stub stores notes AND blobs, serves GET /att by id+name like
// the real service, so the test creates a note, reads it back and fetches every
// attachment's bytes back.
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
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); }

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(24, 9)]);
const JPG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(32, 7)]);
const PDF = Buffer.from('%PDF-1.4 fake but plausible document bytes');

const state = { notes: {}, blobs: new Map(), notePuts: [] };   // blobs: "id\0name" -> Buffer

const stub = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && u.pathname === '/sync') return json(res, 200, { ok: true, rev: 5, notes: Object.values(state.notes), folders: [] });
  if (req.method === 'PUT' && u.pathname === '/note') {
    let b = ''; req.on('data', (c) => b += c);
    req.on('end', () => {
      const body = JSON.parse(b);
      state.notePuts.push(body);
      state.notes[body.id] = Object.assign({}, state.notes[body.id], body, { attachments: JSON.stringify(body.attachments || []), rev: 6, deleted: 0 });
      json(res, 200, { ok: true, rev: 6 });
    });
    return;
  }
  if (req.method === 'PUT' && u.pathname === '/att') {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => { state.blobs.set(u.searchParams.get('id') + '\0' + u.searchParams.get('name'), Buffer.concat(chunks)); json(res, 200, { ok: true }); });
    return;
  }
  if (req.method === 'GET' && u.pathname === '/att') {
    const b = state.blobs.get(u.searchParams.get('id') + '\0' + u.searchParams.get('name'));
    if (!b) { res.writeHead(404); return res.end('{}'); }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    return res.end(b);
  }
  if (req.method === 'GET' && u.pathname === '/img/shot.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
  if (req.method === 'GET' && u.pathname === '/img/bad.jpg') { res.writeHead(404); return res.end('nope'); }
  res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
});

const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'noet-create-att-test-'));
const tokenFile = path.join(tmpdir, 'token.json');
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const fakeJwt = b64url({ alg: 'none', typ: 'JWT' }) + '.' + b64url({ exp: Math.floor(Date.now() / 1000) + 365 * 24 * 3600, sub: 'test-user' }) + '.sig';
fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'unused', access_token: fakeJwt }));
const jpgPath = path.join(tmpdir, 'photo.jpg');
const pdfPath = path.join(tmpdir, 'spec sheet.pdf');
fs.writeFileSync(jpgPath, JPG);
fs.writeFileSync(pdfPath, PDF);

const env = Object.assign({}, process.env, { NOET_TOKEN_FILE: tokenFile });
let proc = null, buf = '';
const pending = new Map();
let nextId = 1;
function rpc(method, params) {
  return new Promise((res) => { const id = nextId++; pending.set(id, res); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
}
async function call(tool, args) {
  const r = await rpc('tools/call', { name: tool, arguments: args });
  if (r.error) return { text: JSON.stringify(r.error), isError: true };
  return { text: r.result.content[0].text, isError: !!r.result.isError };
}

setTimeout(() => { console.error('TIMEOUT: test hung'); process.exit(1); }, 60000).unref();
const EXPECTED_CHECKS = 63;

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
      try { const msg = JSON.parse(line); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } } catch (e) {}
    }
  });
  proc.stderr.on('data', (d) => console.error('srv:', d.toString().trim()));
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const fetchBlob = async (a) => {
    const r = await fetch(STUB + '/att?id=' + encodeURIComponent(a.id) + '&name=' + encodeURIComponent(a.name));
    return r.ok ? Buffer.from(await r.arrayBuffer()) : null;
  };

  // --- 1. create with inline image (url), attachment-only image (path), PDF (path) ---
  const c1 = await call('create_note', {
    title: 'Create With Files', markdown: '# Intro\n\nBefore picture.\n\n![the shot](attachment:1)\n\nAfter picture.',
    attachments: [
      { url: STUB + '/img/shot.png', name: 'shot.png', alt: 'the shot' },
      { path: jpgPath, name: 'photo.jpg', inline: false },
      { path: pdfPath }
    ]
  });
  ok(!c1.isError, 'create_note with 3 attachments succeeds');
  const noteId = (/\(id (n-mcp-\d+)\)/.exec(c1.text) || [])[1];
  ok(!!noteId, 'result names the note id');
  eq(state.notePuts.length, 1, 'exactly one PUT /note (single write)');
  eq(state.blobs.size, 3, 'three blobs uploaded');

  // read back through the MCP and through the service state
  const g = await call('get_note', { id: noteId });
  ok(/ATTACHMENTS: shot\.png, photo\.jpg, spec sheet\.pdf/.test(g.text), 'get_note lists all three attachments');
  const stored = state.notes[noteId];
  const atts = JSON.parse(stored.attachments);
  eq(atts.length, 3, 'service has 3 attachment records');
  const [aInline, aPlain, aPdf] = atts;
  eq(aInline.type, 'image/png', 'inline image: type image/png');
  eq(aInline.inline, true, 'inline image: meta.inline === true');
  eq(aPlain.type, 'image/jpeg', 'attachment-only image: type image/jpeg (sniffed)');
  eq(aPlain.inline, false, 'attachment-only image: meta.inline === false');
  eq(aPdf.type, 'application/pdf', 'pdf: type application/pdf (sniffed)');
  ok(aPdf.inline === undefined, 'pdf: no inline flag');
  eq(aPdf.name, 'spec sheet.pdf', 'pdf: name derived from the local filename');
  eq(aInline.size, PNG.length, 'inline image: size recorded');
  const html = stored.html;
  ok(html.includes('data-noet-att="' + aInline.id + '"'), 'body has an img ref for the inline image');
  ok(!html.includes(aPlain.id), 'body has NO ref for the attachment-only image');
  ok(!html.includes(aPdf.id), 'body has NO ref for the pdf');
  eq((html.match(/<img /g) || []).length, 1, 'exactly one <img> in the body');
  ok(html.indexOf('Before picture') < html.indexOf('<img') && html.indexOf('<img') < html.indexOf('After picture'), 'attachment:1 placed the img in place between the paragraphs');
  ok(html.includes('alt="the shot"'), 'alt text carried');
  ok(!html.includes('NOETATT') && !html.includes('attachment:'), 'no placeholder or raw attachment: token leaked into the body');
  ok(/^[\x20-\x7e\n]*$/.test(JSON.stringify(state.notePuts[0]).replace(/\\n/g, '\n')), 'PUT body is printable ASCII');
  // bytes round-trip, by id AND name (blob name is part of the storage path)
  ok((await fetchBlob(aInline) || Buffer.alloc(0)).equals(PNG), 'inline image bytes fetch back');
  ok((await fetchBlob(aPlain) || Buffer.alloc(0)).equals(JPG), 'attachment-only image bytes fetch back');
  ok((await fetchBlob(aPdf) || Buffer.alloc(0)).equals(PDF), 'pdf bytes fetch back');
  eq(await fetchBlob({ id: aPdf.id, name: 'wrong.pdf' }), null, 'blob lookup by a different name 404s (name is part of the path)');

  // --- 2. default placement: inline image with no marker goes to the top ---
  const c2 = await call('create_note', { title: 'Top Placement', markdown: 'Just text.', attachments: [{ url: STUB + '/img/shot.png', name: 'top.png' }] });
  const id2 = (/\(id (n-mcp-\d+)\)/.exec(c2.text) || [])[1];
  ok(state.notes[id2].html.startsWith('<img ' + ATT_NS[0] + 'att="'), 'unreferenced inline image goes at the top');

  // --- 3. failure before any write ---
  const putsBefore = state.notePuts.length, blobsBefore = state.blobs.size;
  const c3 = await call('create_note', { title: 'Should Not Exist', markdown: 'x', attachments: [{ url: STUB + '/img/shot.png' }, { url: STUB + '/img/bad.jpg' }] });
  ok(c3.isError && /attachments\[2\]/.test(c3.text), 'bad second attachment fails and names it');
  eq(state.notePuts.length, putsBefore, 'failed create wrote no note');
  eq(state.blobs.size, blobsBefore, 'failed create uploaded no blobs');
  const c3b = await call('create_note', { title: 'Both', markdown: 'x', attachments: [{ url: STUB + '/img/shot.png', path: jpgPath }] });
  ok(c3b.isError && /exactly one of url or path/.test(c3b.text), 'url AND path rejected');

  // --- 4. plain create_note (no attachments) unchanged ---
  const c4 = await call('create_note', { title: 'Plain', markdown: 'hello' });
  const id4 = (/\(id (n-mcp-\d+)\)/.exec(c4.text) || [])[1];
  eq(state.notes[id4].attachments, '[]', 'text-only create_note: empty attachments');
  eq(state.notes[id4].html, '<div>hello</div>', 'text-only create_note: body unchanged');

  // --- 5. add_attachment inline flag ---
  const a1 = JSON.parse((await call('add_attachment', { note_id: noteId, path: jpgPath, name: 'second.jpg', inline: false })).text);
  eq(a1.inline, false, 'add_attachment inline:false reports inline false');
  ok(!state.notes[noteId].html.includes(a1.attachment_id), 'add_attachment inline:false adds nothing to the body');
  eq(JSON.parse(state.notes[noteId].attachments).find(a => a.id === a1.attachment_id).inline, false, 'add_attachment inline:false stores meta.inline false');
  const a2 = JSON.parse((await call('add_attachment', { note_id: noteId, path: jpgPath, name: 'third.jpg' })).text);
  eq(a2.inline, true, 'add_attachment default stays inline');
  const a3 = JSON.parse((await call('add_attachment', { note_id: noteId, path: pdfPath, name: 'doc2.pdf', inline: true })).text);
  eq(a3.inline, false, 'add_attachment document is never inline');

  // --- 6. toggle ---
  const t1 = JSON.parse((await call('set_attachment_inline', { note_id: noteId, attachment: aInline.name, inline: false })).text);
  eq(t1.inline, false, 'toggle inline->attachment reports false');
  ok(!state.notes[noteId].html.includes(aInline.id), 'toggle off removed the img from the body');
  eq(JSON.parse(state.notes[noteId].attachments).find(a => a.id === aInline.id).inline, false, 'toggle off: meta.inline false');
  await call('set_attachment_inline', { note_id: noteId, attachment: aPlain.id, inline: true });
  ok(state.notes[noteId].html.includes('data-noet-att="' + aPlain.id + '"'), 'toggle on by id inserted the img');
  eq(JSON.parse(state.notes[noteId].attachments).find(a => a.id === aPlain.id).inline, true, 'toggle on: meta.inline true');
  const t3 = await call('set_attachment_inline', { note_id: noteId, attachment: aPdf.id, inline: true });
  ok(t3.isError, 'toggling a document is refused');

  // --- 7. size: thumbnail (default) or large (2026-11-05: how-to screenshots a reader follows) ---
  const imgsOf = (h, id) => (h.match(new RegExp('<img[^>]*data-noet-att="' + id + '"[^>]*>', 'g')) || []);
  const c7 = await call('create_note', {
    title: 'Reset a password', markdown: 'Open the console.\n\n![step one](attachment:1)\n\nThen confirm.\n\n![step two](attachment:2)',
    attachments: [
      { url: STUB + '/img/shot.png', name: 'step-1.png', size: 'large' },
      { url: STUB + '/img/shot.png', name: 'step-2.png' },
      { path: jpgPath, name: 'chip.jpg', inline: false, size: 'large' }
    ]
  });
  ok(!c7.isError && /step-1\.png \(inline, large\), step-2\.png \(inline\), chip\.jpg \(attachment\)/.test(c7.text), 'create_note reports each image\'s size (' + c7.text.slice(0, 160) + ')');
  const id7 = (/\(id (n-mcp-\d+)\)/.exec(c7.text) || [])[1];
  const atts7 = JSON.parse(state.notes[id7].attachments), h7 = state.notes[id7].html;
  const [s1, s2, s3] = atts7;
  ok(imgsOf(h7, s1.id).length === 1 && /data-noet-size="large"/.test(imgsOf(h7, s1.id)[0]), 'size: large puts data-noet-size="large" on that image\'s img');
  ok(imgsOf(h7, s2.id).length === 1 && !/data-noet-size/.test(imgsOf(h7, s2.id)[0]), 'no size = a thumbnail: no data-noet-size');
  ok(!h7.includes(s3.id), 'size on an attachment-only image adds nothing to the body');
  ok(h7.indexOf('Open the console') < h7.indexOf(s1.id) && h7.indexOf(s1.id) < h7.indexOf('Then confirm') && h7.indexOf('Then confirm') < h7.indexOf(s2.id), 'text, screenshot, text, screenshot: each image where its marker was');
  ok(atts7.every((a) => !('display' in a) && !('large' in a)), 'the size is never written into the attachment metadata (it would not sync)');
  const a7 = JSON.parse((await call('add_attachment', { note_id: id7, url: STUB + '/img/shot.png', name: 'step-3.png', size: 'large' })).text);
  eq(a7.display, 'large', 'add_attachment size: large reports display large');
  ok(/data-noet-size="large"/.test(imgsOf(state.notes[id7].html, a7.attachment_id)[0] || ''), 'add_attachment size: large marks its img large');
  const a8 = JSON.parse((await call('add_attachment', { note_id: id7, url: STUB + '/img/shot.png', name: 'step-4.png' })).text);
  eq(a8.display, 'thumbnail', 'add_attachment default display is thumbnail');
  // set_attachment_size switches an existing inline image either way, by name or id
  const puts7 = state.notePuts.length;
  const z1 = await call('set_attachment_size', { note_id: id7, attachment: 'step-1.png', size: 'thumbnail' });
  ok(!z1.isError && JSON.parse(z1.text).size === 'thumbnail', 'set_attachment_size large -> thumbnail succeeds');
  ok(!/data-noet-size/.test(imgsOf(state.notes[id7].html, s1.id)[0] || 'x'), 'thumbnail took data-noet-size off the img');
  const z2 = await call('set_attachment_size', { title: 'Reset a pass', attachment: s2.id, size: 'large' });
  ok(!z2.isError && /data-noet-size="large"/.test(imgsOf(state.notes[id7].html, s2.id)[0] || ''), 'large (note by title, image by id) put data-noet-size on the img');
  eq(imgsOf(state.notes[id7].html, s2.id).length, 1, 'the image is still there once, not duplicated');
  eq(state.notePuts.length, puts7 + 2, 'each switch is one PUT /note');
  const z3 = await call('set_attachment_size', { note_id: id7, attachment: s2.id, size: 'large' });
  ok(!z3.isError, 'setting the size it already has is ok');
  eq(state.notePuts.length, puts7 + 2, '... and writes nothing');
  const z4 = await call('set_attachment_size', { note_id: id7, attachment: 'chip.jpg', size: 'large' });
  ok(z4.isError && /not inline/.test(z4.text), 'an attachment chip has no size: refused with the way to make it inline');
  const z5 = await call('set_attachment_size', { note_id: noteId, attachment: aPdf.id, size: 'large' });
  ok(z5.isError && /only images/.test(z5.text), 'a document has no size: refused');
  eq(JSON.parse(state.notes[id7].attachments).length, 5, 'set_attachment_size never touches the attachment list');

  console.log('\nchecks run: ' + runs + ', failures: ' + failures);
  if (runs !== EXPECTED_CHECKS) { failures++; console.log('  FAIL harness guard: expected ' + EXPECTED_CHECKS + ' checks, got ' + runs); }
  else console.log('  ok   harness guard: all ' + EXPECTED_CHECKS + ' expected checks ran');

  proc.kill();
  stub.close();
  fs.rmSync(tmpdir, { recursive: true, force: true });   // temp token + files; the stub's notes die with the process
  process.exit(failures ? 1 : 0);
}).on('error', (e) => { console.error('stub listen failed:', e.message); process.exit(1); });
