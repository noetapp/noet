/* Legacy suite: replays TODAY'S clients byte-for-byte in request shape —
 * the web copies (source-app/noet-extras.js Cloud.api/pushDirty/uploadAtt/
 * pull/fetchAtt) and the MCP server (mcp/index.js api/apiRaw) — and pins the
 * pre-2026-09-23 response semantics. None of these send baseRev/limit/offset,
 * so every assertion here is "absent new params = old behaviour". */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startService, TOK_A, bytes, sha256 } from './helpers.mjs';

let svc;
before(async () => { svc = await startService(); });
after(() => svc.stop());

/* noet-extras.js Cloud.api — JSON body pre-stringified, content-type only with a body,
 * throws on !r.ok || j.ok === false */
async function webApi(p, o = {}) {
  const r = await fetch(svc.url + p, {
    method: o.method || 'GET',
    headers: Object.assign({ Authorization: 'Bearer ' + TOK_A }, o.body ? { 'Content-Type': 'application/json' } : {}),
    body: o.body || undefined
  });
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || 'HTTP ' + r.status);
  return j;
}
/* mcp/index.js api — object body stringified inside */
async function mcpApi(p, o = {}) {
  const r = await fetch(svc.url + p, {
    method: o.method || 'GET',
    headers: Object.assign({ Authorization: 'Bearer ' + TOK_A }, o.body ? { 'Content-Type': 'application/json' } : {}),
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error((j && j.error) || 'HTTP ' + r.status);
  return j;
}
/* mcp/index.js apiRaw + noet-extras uploadAtt — raw PUT, bearer only */
async function rawPut(p, buf) {
  const r = await fetch(svc.url + p, { method: 'PUT', headers: { Authorization: 'Bearer ' + TOK_A }, body: buf });
  return { status: r.status, j: await r.json().catch(() => ({})) };
}

const pushBody = (n) => JSON.stringify({   // exact pushDirty payload shape
  id: n.id, updated: n.updated || 0, title: n.title || '', html: n.html || '',
  folder: n.folder || null, fontSize: n.fontSize || null, archived: !!n.archived,
  icon: typeof n.icon === 'string' ? n.icon.slice(0, 64) : null, favorite: !!n.favorite,
  attachments: (n.attachments || []).map((a) => ({ id: a.id, name: a.name, type: a.type, size: a.size, added: a.added }))
});

let cursor = 0;

test('legacy web: pushDirty PUT /note -> {ok, rev}', async () => {
  const j = await webApi('/note', { method: 'PUT', body: pushBody({ id: 'webN1', updated: 1000, title: 'W', html: '<p>w</p>', icon: '📓', favorite: true, fontSize: 1.2,
    attachments: [{ id: 'webAtt001', name: 'p.png', type: 'image/png', size: 3, added: 1 }] }) });
  assert.deepEqual(Object.keys(j).sort(), ['ok', 'rev']);
});

test('legacy web: stale updated -> 200 {ok:true, conflict:true, rev} and row unchanged (LWW)', async () => {
  const j = await webApi('/note', { method: 'PUT', body: pushBody({ id: 'webN1', updated: 500, html: '<p>older</p>' }) });
  assert.equal(j.ok, true);
  assert.equal(j.conflict, true);
  const s = await webApi('/sync?since=0');
  assert.equal(s.notes.find((n) => n.id === 'webN1').html, '<p>w</p>');
});

test('legacy web: equal updated overwrites (old LWW tie rule), bumps rev', async () => {
  const before = (await webApi('/sync?since=0')).notes.find((n) => n.id === 'webN1').rev;
  const j = await webApi('/note', { method: 'PUT', body: pushBody({ id: 'webN1', updated: 1000, title: 'W', html: '<p>tie</p>', icon: '📓', favorite: true, fontSize: 1.2,
    attachments: [{ id: 'webAtt001', name: 'p.png', type: 'image/png', size: 3, added: 1 }] }) });
  assert.ok(j.rev > before);
  assert.equal(j.conflict, undefined);
});

test('legacy web: PUT /folder with pushDirty shape', async () => {
  const j = await webApi('/folder', { method: 'PUT', body: JSON.stringify({ id: 'webF1', name: 'Web', parent: null, favorite: true, updated: Date.now() }) });
  assert.deepEqual(Object.keys(j).sort(), ['ok', 'rev']);
});

test('legacy web: uploadAtt raw PUT /att + fetchAtt GET returns identical bytes', async () => {
  const b = bytes(4096, 31);
  const r = await rawPut('/att?id=webAtt001&name=' + encodeURIComponent('p.png'), b);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.j).sort(), ['ok', 'rev']);
  const g = await fetch(svc.url + '/att?id=webAtt001&name=p.png', { headers: { Authorization: 'Bearer ' + TOK_A } });
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('content-type'), 'application/octet-stream');
  assert.equal(g.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(sha256(Buffer.from(await g.arrayBuffer())), sha256(b));
});

test('legacy web: pull /sync?since=<rev> -> {ok, rev, notes, folders} with full row columns', async () => {
  const j = await webApi('/sync?since=' + cursor);
  assert.deepEqual(Object.keys(j).sort(), ['folders', 'notes', 'ok', 'rev']);
  const n = j.notes.find((x) => x.id === 'webN1');
  assert.deepEqual(Object.keys(n).sort(),
    ['archived', 'attachments', 'deleted', 'favorite', 'folder', 'fontSize', 'html', 'icon', 'id', 'rev', 'title', 'updated'].sort());
  assert.equal(typeof n.attachments, 'string');                 // client JSON.parses it
  assert.equal(JSON.parse(n.attachments)[0].id, 'webAtt001');
  assert.equal(n.favorite, 1); assert.equal(n.icon, '📓'); assert.equal(n.fontSize, 1.2);
  const f = j.folders.find((x) => x.id === 'webF1');
  assert.deepEqual(Object.keys(f).sort(), ['deleted', 'favorite', 'id', 'name', 'parent', 'rev', 'updated']);
  cursor = j.rev;
});

test('legacy web: DELETE /note?id= (no baseRev) tombstones and propagates', async () => {
  const j = await webApi('/note?id=' + encodeURIComponent('webN1'), { method: 'DELETE' });
  assert.ok(j.rev > cursor);
  const s = await webApi('/sync?since=' + cursor);
  assert.equal(s.notes.find((n) => n.id === 'webN1').deleted, 1);
});

test('legacy web: DELETE of an unknown id still 200 and bumps rev (old behaviour)', async () => {
  const before = (await webApi('/sync?since=0')).rev;
  const j = await webApi('/note?id=neverExisted', { method: 'DELETE' });
  assert.equal(j.rev, before + 1);
});

test('legacy web: plain LWW PUT onto a tombstone revives it (old behaviour)', async () => {
  await webApi('/note', { method: 'PUT', body: pushBody({ id: 'webN1', updated: 2000, html: '<p>back</p>' }) });
  const s = await webApi('/sync?since=0');
  assert.equal(s.notes.find((n) => n.id === 'webN1').deleted, 0);
});

test('legacy mcp: create note shape (attachments [], fontSize null) + GET /note', async () => {
  await mcpApi('/folder', { method: 'PUT', body: { id: 'mcpF1', name: 'Agents', parent: null, updated: Date.now() } });
  const j = await mcpApi('/note', { method: 'PUT', body: { id: 'mcpN1', updated: Date.now(), title: 'M', html: '<p>m</p>', folder: 'mcpF1', attachments: [], fontSize: null } });
  assert.ok(j.rev > 0);
  const g = await mcpApi('/note?id=mcpN1');
  assert.deepEqual(Object.keys(g).sort(), ['archived', 'deleted', 'ok', 'updated']);
  assert.equal(g.deleted, 0);
});

test('legacy mcp: archive shape + add_attachment (apiRaw then PUT /note)', async () => {
  const t = Date.now() + 10;
  await mcpApi('/note', { method: 'PUT', body: { id: 'mcpN1', updated: t, title: 'M', html: '<p>m</p>', folder: 'mcpF1', attachments: [], fontSize: null, archived: true } });
  assert.equal((await mcpApi('/note?id=mcpN1')).archived, 1);
  const buf = bytes(777, 32);
  const r = await rawPut('/att?id=mcpAtt0001&name=' + encodeURIComponent('shot 1.png'), buf);
  assert.equal(r.status, 200);
  await mcpApi('/note', { method: 'PUT', body: { id: 'mcpN1', updated: t + 1, title: 'M', html: '<p>m ![x](attachment://mcpAtt0001)</p>', folder: 'mcpF1',
    attachments: [{ id: 'mcpAtt0001', name: 'shot 1.png', type: 'image/png', size: 777, added: t }], fontSize: null } });
  const g = await fetch(svc.url + '/att?id=mcpAtt0001&name=' + encodeURIComponent('shot 1.png'), { headers: { Authorization: 'Bearer ' + TOK_A } });
  assert.equal(sha256(Buffer.from(await g.arrayBuffer())), sha256(buf));
});

test('legacy: unknown GET /note -> 404; missing bearer -> 401; bad token -> 401; bad att id -> 400', async () => {
  assert.equal((await fetch(svc.url + '/note?id=zzz', { headers: { Authorization: 'Bearer ' + TOK_A } })).status, 404);
  assert.equal((await fetch(svc.url + '/sync?since=0')).status, 401);
  assert.equal((await fetch(svc.url + '/sync?since=0', { headers: { Authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await fetch(svc.url + '/att?id=x&name=y', { headers: { Authorization: 'Bearer ' + TOK_A } })).status, 400);
});

test('legacy: /health is public and returns {ok, rev}', async () => {
  const r = await fetch(svc.url + '/health');
  const j = await r.json();
  assert.deepEqual(Object.keys(j).sort(), ['ok', 'rev']);
});

test('legacy: CORS preflight for noet.online still allowed', async () => {
  const r = await fetch(svc.url + '/sync', { method: 'OPTIONS', headers: { Origin: 'https://noet.online' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://noet.online');
  assert.equal(r.headers.get('access-control-allow-private-network'), 'true');
  assert.ok(r.headers.get('access-control-allow-methods').includes('PUT'));
});
