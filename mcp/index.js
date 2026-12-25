#!/usr/bin/env node
'use strict';
/**
 * Noet Notes MCP Server
 *
 * Exposes your Noet library (backed by the noet-notes sync service on
 * homeserver) to agents via MCP stdio. Acts as a sync client: an in-memory cache
 * of notes/folders refreshed incrementally via /sync?since, with writes
 * pushed through PUT /note and PUT /folder. Auth is a self-refreshing
 * Supabase session seeded from token.json (same pattern as the sweep).
 * The Supabase project is configuration (see supabase-config.js).
 *
 * Env:
 *   NOET_SERVICE    - sync service base (default http://localhost:5550)
 *   NOET_TOKEN_FILE - token store (default <dir>/token.json)
 *
 * Local-token mode (work Mac, data never leaves the computer):
 *   NOET_AUTH=local-token  - bearer is the single line in NOET_TOKEN_FILE
 *                            (default ~/.noet/runtime/local-token); Supabase is
 *                            never contacted and every fetch is refused unless
 *                            its host is loopback. NOET_SERVICE must be
 *                            loopback (default http://127.0.0.1:4321/api) or
 *                            the server refuses to start. delete_note is
 *                            registered only in this mode.
 *
 * Paired-device mode (no service, no account; see device.js and README.md):
 *   NOET_AUTH=device  - the program is one more device of a library synced with
 *                       devsync. Pair once with `node index.js pair`.
 *   NOET_MCP_DATA     - its copy of the library (default ~/.noet/mcp)
 *   NOET_RELAY_URL    - reach the server here instead of at the code's address
 *   Commands: pair (code on stdin), status, unpair, daemon (keep the copy current).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { noteIdFrom } = require('./note-ref');
const { matchNote } = require('./search');

const LOCAL = process.env.NOET_AUTH === 'local-token';
const COMMAND = ['pair', 'status', 'unpair', 'daemon'].includes(process.argv[2]) ? process.argv[2] : '';
const DEVICE = process.env.NOET_AUTH === 'device' || !!COMMAND;
// required only here: a token-mode install needs neither device.js nor the sync engine
const device = DEVICE ? require('./device').createDevice() : null;
function localTokenPath() {
  const home = require('os').homedir();
  let file = path.join(home, '.noet', 'runtime', 'local-token');
  return file;
}
const envVar = (name) => {
  let v = process.env['NOET_' + name];
  return v;
};
const SERVICE = (envVar('SERVICE') || (LOCAL ? 'http://127.0.0.1:4321/api' : 'http://localhost:5550')).replace(/\/+$/, '');
const TOKEN_FILE = envVar('TOKEN_FILE') || (LOCAL ? localTokenPath() : path.join(__dirname, 'token.json'));

// ---------- local-token mode: loopback only ----------
function isLoopbackUrl(u) {
  let x;
  try { x = new URL(u); } catch (e) { return false; }
  if (x.protocol !== 'http:' && x.protocol !== 'https:') return false;
  return ['127.0.0.1', 'localhost', '[::1]'].includes(x.hostname);
}
if (LOCAL) {
  if (!isLoopbackUrl(SERVICE)) {
    console.error('noet-mcp fatal: NOET_AUTH=local-token requires a loopback NOET_SERVICE (got ' + SERVICE + ')');
    process.exit(1);
  }
  // defence in depth: nothing in this process may reach a non-loopback host, and
  // a redirect (which could leave loopback) is an error rather than followed
  const realFetch = globalThis.fetch;
  globalThis.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (!isLoopbackUrl(url)) return Promise.reject(new Error('blocked: local-token mode only talks to loopback, not ' + url));
    return realFetch(input, Object.assign({}, init, { redirect: 'error' }));
  };
}

function readLocalToken() {
  let raw;
  try { raw = fs.readFileSync(TOKEN_FILE, 'utf8'); }
  catch (e) { throw new Error('local token file not readable: ' + TOKEN_FILE + ' (is the noet local service installed and started?)'); }
  const t = raw.split(/\r?\n/)[0].trim();
  if (!t) throw new Error('local token file is empty: ' + TOKEN_FILE);
  return t;
}

// ---------- token ----------
function readToken() { return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')); }
function writeToken(t) { fs.writeFileSync(TOKEN_FILE, JSON.stringify(t)); }

async function accessToken() {
  if (LOCAL) return readLocalToken();
  const t = readToken();
  if (t.access_token) {
    try {
      const payload = JSON.parse(Buffer.from(t.access_token.split('.')[1], 'base64url').toString());
      if ((payload.exp || 0) * 1000 > Date.now() + 120000) return t.access_token;
    } catch (e) {}
  }
  const sb = require('./supabase-config')();
  if (!sb) throw new Error('cannot refresh the session: set NOET_SUPABASE_URL and NOET_SUPABASE_ANON_KEY, or put {"url","anonKey"} in ' + path.join(__dirname, 'supabase.json'));
  const r = await fetch(sb.url + '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST', headers: { apikey: sb.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: t.refresh_token })
  });
  if (!r.ok) throw new Error('token refresh failed: ' + r.status);
  const d = await r.json();
  writeToken({ refresh_token: d.refresh_token, access_token: d.access_token });
  return d.access_token;
}

async function api(pathname, opts) {
  const o = opts || {};
  if (DEVICE) return device.request(pathname, o);
  const r = await fetch(SERVICE + pathname, {
    method: o.method || 'GET',
    headers: Object.assign({ Authorization: 'Bearer ' + await accessToken() },
      o.body ? { 'Content-Type': 'application/json' } : {}),
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw Object.assign(new Error((j && j.error) || 'HTTP ' + r.status), { status: r.status, body: j });
  return j;
}

// raw-bytes variant for PUT /att: the service reads the body as-is, so no JSON
// content-type — just the Authorization header. MUST NOT be used for the sync
// service paths of external URLs (it carries the Supabase bearer).
async function apiRaw(pathname, buf) {
  if (DEVICE) return device.putFile(pathname, buf);
  const r = await fetch(SERVICE + pathname, {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + await accessToken() },
    body: buf
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error((j && j.error) || 'HTTP ' + r.status);
  return j;
}

// ---------- cache ----------
const cache = { rev: 0, lastFetch: 0, notes: new Map(), folders: new Map() };

async function refresh(force) {
  // loopback sync is nearly free and the browser edits live, so local mode never throttles
  if (!force && !LOCAL && !DEVICE && Date.now() - cache.lastFetch < 30000) return;
  const j = await api('/sync?since=' + cache.rev);
  for (const n of (j.notes || [])) {
    if (n.deleted) cache.notes.delete(n.id);
    else {
      if (typeof n.attachments === 'string') { try { n.attachments = JSON.parse(n.attachments || '[]'); } catch (e) { n.attachments = []; } }
      cache.notes.set(n.id, n);
    }
  }
  for (const f of (j.folders || [])) {
    if (f.deleted) cache.folders.delete(f.id);
    else cache.folders.set(f.id, f);
  }
  cache.rev = j.rev || cache.rev;
  cache.lastFetch = Date.now();
}

// ---------- conversion ----------
function html2text(html) {
  return String(html || '')
    .replace(/<li\b[^>]*\bdata-check="([01])"[^>]*>(\s*<br\s*\/?>)?/gi, (m, done) => (done === '1' ? '- [x] ' : '- [ ] '))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
}

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function md2html(md) {
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  let out = [], list = null, fence = false, buf = [];
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
  const closeList = () => { if (list) { out.push(list === 'check' ? '</ul>' : '</' + list + '>'); list = null; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    if (l.trim().startsWith('```')) {
      if (fence) { out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>'); buf = []; fence = false; }
      else { closeList(); fence = true; }
      continue;
    }
    if (fence) { buf.push(l); continue; }
    let m;
    if (m = /^(#{1,6})\s+(.*)$/.exec(l)) {
      closeList();
      const lv = Math.min(3, Math.max(2, m[1].length)); // h1 renders enormous in noet
      out.push('<h' + lv + '>' + inline(m[2]) + '</h' + lv + '>');
    } else if (m = /^\s*[-*]\s+\[([ xX])\](?:\s+(.*))?$/.exec(l)) {
      if (list !== 'check') { closeList(); out.push('<ul data-checklist="1">'); list = 'check'; }
      out.push('<li data-check="' + (m[1] === ' ' ? '0' : '1') + '">' + (inline(m[2] || '') || '<br>') + '</li>');
    } else if (m = /^[-*]\s+(.*)$/.exec(l)) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push('<li>' + inline(m[1]) + '</li>');
    } else if (m = /^\d+\.\s+(.*)$/.exec(l)) {
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push('<li>' + inline(m[1]) + '</li>');
    } else if (m = /^>\s?(.*)$/.exec(l)) {
      closeList();
      out.push('<blockquote>' + inline(m[1]) + '</blockquote>');
    } else if (!l.trim()) {
      closeList();
      out.push('<div><br></div>');
    } else {
      closeList();
      out.push('<div>' + inline(l) + '</div>');
    }
  }
  closeList();
  if (fence && buf.length) out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
  return out.join('\n');
}

// ---------- helpers ----------
function folderName(id) { const f = cache.folders.get(id); return f ? f.name : ''; }

// note resolution shared by get_note / add_attachment: id first, else a
// unique case-insensitive title (substring/prefix) match among unarchived notes
function resolveNote(id, title) {
  id = noteIdFrom(id);   // a pasted Noet link (…#note=<id>) is accepted as the id
  let n = id ? cache.notes.get(id) : null;
  if (!n && title) {
    const tl = title.toLowerCase();
    const cands = [...cache.notes.values()].filter(x => !x.archived && (x.title || '').toLowerCase().includes(tl));
    if (cands.length === 1) return { note: cands[0] };
    return { error: cands.length > 1 ? 'Ambiguous title — matches: ' + cands.map(c => c.title).join(' | ') : 'Not found.' };
  }
  if (n) return { note: n };
  return { error: 'Note not found.' };
}

// ---------- attachments ----------
const ATT_CAP = 20 * 1048576;        // service hard cap (cloud/noet-notes-service.mjs)
const FETCH_TIMEOUT_MS = 30000;
const MAX_REDIRECTS = 5;

// fetch bytes from an http(s) URL — external, so NO Authorization header.
// Manual redirect following gives an explicit cap; a single 30s deadline spans
// all hops. The 20MB cap is enforced before the read (Content-Length, when
// present) and during it (stream aborted as soon as it exceeds).
async function fetchBytes(urlStr) {
  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  let current = urlStr;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const remain = deadline - Date.now();
    if (remain <= 0) throw new Error('fetch failed: timed out after ' + FETCH_TIMEOUT_MS / 1000 + 's');
    let res;
    try {
      res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(remain) });
    } catch (e) {
      throw new Error('fetch failed: ' + (e && e.name === 'TimeoutError' ? 'timed out after ' + FETCH_TIMEOUT_MS / 1000 + 's' : e.message));
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      try { if (res.body) await res.body.cancel(); } catch (e) {}
      if (!loc) throw new Error('fetch failed: redirect without Location (HTTP ' + res.status + ')');
      if (hop === MAX_REDIRECTS) throw new Error('fetch failed: more than ' + MAX_REDIRECTS + ' redirects');
      current = new URL(loc, current).href;   // resolves relative redirects too
      continue;
    }
    if (!res.ok) {
      try { if (res.body) await res.body.cancel(); } catch (e) {}
      throw new Error('fetch failed: HTTP ' + res.status + ' for ' + current);
    }
    const cl = Number(res.headers.get('content-length') || 0);
    if (cl && cl > ATT_CAP) {
      try { if (res.body) await res.body.cancel(); } catch (e) {}
      throw new Error('attachment too large: Content-Length ' + cl + ' exceeds the 20MB cap');
    }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!res.body) return { buf: Buffer.from(await res.arrayBuffer()), type };
    const chunks = []; let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > ATT_CAP) {
        try { await reader.cancel(); } catch (e) {}
        throw new Error('attachment too large: body exceeded the 20MB cap mid-stream');
      }
      chunks.push(Buffer.from(value));
    }
    return { buf: Buffer.concat(chunks), type };
  }
  throw new Error('fetch failed: more than ' + MAX_REDIRECTS + ' redirects');
}

// magic-byte sniffing for the local-path variant (and as a fallback when a
// server answers with a generic content-type) — jpg/png/gif/webp minimum
function sniffType(b) {
  if (!b || b.length < 12) return 'application/octet-stream';
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return 'application/octet-stream';
}

// mirrors the service's own sanitization so PUT /att never mangles what we
// recorded in the note's attachments array (same char class, ≤120 chars)
function sanitizeName(name) {
  const s = String(name || '').replace(/[\/\\?%*:|"<>\x00-\x1f]/g, '_').trim().slice(-120);
  return s || 'file';
}

function defaultName(urlStr, filePath) {
  let raw = '';
  if (urlStr) {
    try { raw = decodeURIComponent(new URL(urlStr).pathname.split('/').filter(Boolean).pop() || ''); } catch (e) {}
  } else if (filePath) {
    raw = String(filePath).split(/[\\/]/).pop() || '';
  }
  return raw || 'file';
}

// attribute-safe escaping, same set as the app's escHtml (noet-extras.js)
function attrEsc(s) { return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

// attachment id: same shape the app generates (crypto.randomUUID), which
// satisfies the service's /^[A-Za-z0-9_-]{6,64}$/ check; re-roll on the
// (astronomically unlikely) clash with any attachment already in the cache
function newAttId() {
  for (let i = 0; i < 5; i++) {
    const id = crypto.randomUUID();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) continue;
    let clash = false;
    for (const n of cache.notes.values()) {
      if ((n.attachments || []).some(a => a && a.id === id)) { clash = true; break; }
    }
    if (!clash) return id;
  }
  return 'att-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex');
}

// bytes + type for one attachment spec ({url|path}); throws on any failure
async function acquireBytes(spec) {
  if ((spec.url != null) === (spec.path != null)) throw new Error('provide exactly one of url or path');
  if (spec.url && !/^https?:\/\//i.test(spec.url)) throw new Error('url must be an http(s) URL');
  if (LOCAL && spec.url) throw new Error('url attachments are disabled in local-token mode (data never leaves this computer); use an absolute local path');
  if (spec.path && !path.isAbsolute(spec.path)) throw new Error('path must be absolute');
  let buf, type = '';
  if (spec.url) {
    const r = await fetchBytes(spec.url);
    buf = r.buf; type = r.type;
  } else {
    // one descriptor for stat AND read, so the file checked is the file read;
    // read at most size+1 bytes: a file that grew after fstat is refused
    const fd = fs.openSync(spec.path, 'r');   // throws if missing/unreadable
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw new Error('path is not a regular file');
      if (st.size > ATT_CAP) throw new Error('attachment too large: file exceeds the 20MB cap');
      const b = Buffer.alloc(st.size + 1);
      let n = 0, r;
      while (n < b.length && (r = fs.readSync(fd, b, n, b.length - n, n)) > 0) n += r;
      if (n > st.size) throw new Error('file changed while reading; try again');
      buf = b.subarray(0, n);
    } finally { fs.closeSync(fd); }
  }
  if (!type || type === 'application/octet-stream') type = sniffType(buf);
  return { buf, type, isImage: /^image\//i.test(type) };
}

// name: caller-supplied or URL-derived, then DISAMBIGUATED against `taken` —
// the Flipper exemplar shipped four identically-named renders ("flipper Zero
// render" x4, the owner's 2026-09-11 complaint); a note must never end up with twins.
// The blob name is part of the storage path, so this name is final.
function uniqueName(spec, taken) {
  const base = sanitizeName(spec.name != null && spec.name !== '' ? spec.name : defaultName(spec.url, spec.path));
  let name = base;
  if (taken.has(name)) {
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : '';
    let i = 2;
    while (taken.has(stem + '-' + i + ext)) i++;
    name = stem + '-' + i + ext;
  }
  return name;
}

// the app's hydrateInline() turns data-noet-att imgs into click-to-zoom thumbnails, or, with
// data-noet-size="large", into a picture the full width of the note's text (never past its own
// pixels). The size lives IN THE TEXT, like the image's place: an attachment's metadata does not
// survive the app's sync (toBody keeps id/name/type/size/added only), the text does.
/* the attribute namespaces of an inline attachment (noet-extras.js ATT_NS): all written, the first present is read */
const ATT_NS = [
  'data-noet-',
];
const ANY_ATT = '(?:' + ATT_NS.join('|') + ')att';
function imgTag(attId, alt, size) {
  const attrs = ATT_NS.map((p) => p + 'att="' + attId + '"').concat(size === 'large' ? ATT_NS.map((p) => p + 'size="large"') : []);
  return '<img ' + attrs.join(' ') + ' alt="' + attrEsc(alt) + '" style="max-width:100%;border-radius:8px;margin:4px 6px 4px 0;">';
}

// every <img> of one attachment in a body takes the size ('large' | 'thumbnail'); returns the new
// body and how many imgs it found
function resizeInlineImgs(html, attId, size) {
  const id = attId.replace(/[^A-Za-z0-9_-]/g, '');
  let found = 0;
  const out = String(html || '').replace(new RegExp('<img\\b[^>]*' + ANY_ATT + '="' + id + '"[^>]*>', 'g'), (tag) => {
    found++;
    const bare = tag.replace(new RegExp('\\s+(?:' + ATT_NS.join('|') + ')size="[^"]*"', 'g'), '');
    if (size !== 'large') return bare;
    const add = ATT_NS.filter((p) => bare.includes(p + 'att=')).map((p) => ' ' + p + 'size="large"').join('');
    return bare.replace(/^<img\b/, '<img' + add);
  });
  return { html: out, found };
}
const SIZE_DOC = "'thumbnail' (default: a small click-to-zoom picture) or 'large' (the full width of the note's text, for screenshots a reader must follow)";

// image placement: the note's Pictures section when it has one (the
// hardware-archive template), else the historical top-of-note insert.
function insertInlineImg(prev, tag) {
  prev = String(prev || '');
  const h2 = /<h2[^>]*>\s*Pictures\s*<\/h2>/i.exec(prev);
  if (h2) {
    const at = h2.index + h2[0].length;
    return prev.slice(0, at) + '<div><br></div><div>' + tag + '</div>' + prev.slice(at);
  }
  return tag + prev;
}

// drop every inline ref to an attachment from a body: the <img data-noet-att>
// tags (and a wrapper div left holding nothing else) plus attachment://id refs
function removeInlineRefs(html, attId) {
  const id = attId.replace(/[^A-Za-z0-9_-]/g, '');
  return String(html || '')
    .replace(new RegExp('<div>\\s*<img[^>]*' + ANY_ATT + '="' + id + '"[^>]*>\\s*</div>', 'g'), '')
    .replace(new RegExp('<img[^>]*' + ANY_ATT + '="' + id + '"[^>]*>', 'g'), '')
    .replace(new RegExp('!?\\[[^\\]]*\\]\\(attachment://' + id + '\\)', 'g'), '');
}

function hasInlineRef(html, attId) {
  const h = String(html || '');
  return ATT_NS.some((p) => h.includes(p + 'att="' + attId + '"')) || h.includes('attachment://' + attId);
}

async function ensureFolder(name, parentName) {
  await refresh();
  let parent = null;
  if (parentName) {
    for (const f of cache.folders.values()) if (f.name === parentName) { parent = f.id; break; }
    if (!parent) {
      const id = 'f-mcp-' + Date.now();
      await api('/folder', { method: 'PUT', body: { id, name: parentName, parent: null, updated: Date.now() } });
      cache.folders.set(id, { id, name: parentName, parent: null });
      parent = id;
    }
  }
  for (const f of cache.folders.values()) if (f.name === name && (f.parent || null) === parent) return f.id;
  let id = 'f-mcp-' + Date.now();
  if (id === parent) id += '-s';   // parent made in this same millisecond
  await api('/folder', { method: 'PUT', body: { id, name, parent, updated: Date.now() } });
  cache.folders.set(id, { id, name, parent });
  return id;
}

// ---------- server ----------
let toolQueue = Promise.resolve();
const server = new McpServer({ name: 'noet', version: '1.0.0' });
if (DEVICE) {
  // one tool at a time: a write is checked against what that same call read
  const register = server.tool.bind(server);
  server.tool = (name, description, shape, run) => register(name, description, shape, (...args) => {
    const out = toolQueue.then(async () => {
      // these two work from the cache alone; another device may have changed it since
      if (name === 'update_note' || name === 'archive_note') await refresh();
      return run(...args);
    });
    toolQueue = out.catch(() => {});
    return out;
  });
}

server.tool('list_folders', 'List the note folders in the Noet library as a tree.', {}, async () => {
  await refresh();
  const kids = new Map();
  for (const f of cache.folders.values()) {
    const p = f.parent || null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(f);
  }
  const lines = [];
  const walk = (parent, depth) => {
    for (const f of (kids.get(parent) || []).sort((a, b) => a.name.localeCompare(b.name))) {
      const live = [...cache.notes.values()].filter(n => n.folder === f.id && !n.archived).length;
      lines.push('  '.repeat(depth) + f.name + ' (' + live + ')');
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return { content: [{ type: 'text', text: lines.join('\n') || '(no folders)' }] };
});

server.tool('search_notes', 'Search note titles and content. Returns id, title, folder, updated, and a snippet for each match.', {
  query: z.string().describe('Case-insensitive search text'),
  limit: z.number().optional().describe('Max results (default 20)')
}, async (p) => {
  await refresh();
  const hits = [];
  for (const n of cache.notes.values()) {
    if (n.archived) continue;
    const title = n.title || '';
    const text = html2text(n.html);
    const m = matchNote(p.query, title, text);
    if (!m) continue;
    const inTitle = m.inTitle, idx = m.idx;
    const snip = idx >= 0 ? text.slice(Math.max(0, idx - 40), idx + 80).replace(/\n/g, ' ') : text.slice(0, 100).replace(/\n/g, ' ');
    hits.push({ score: (m.kind === 'phrase' ? 4 : 0) + (inTitle ? 2 : 0) + (n.updated || 0) / 1e15, id: n.id, title: title || '(untitled)', folder: folderName(n.folder), updated: new Date(n.updated || 0).toISOString().slice(0, 16), snippet: snip });
  }
  hits.sort((a, b) => b.score - a.score);
  const top = hits.slice(0, p.limit || 20);
  return { content: [{ type: 'text', text: top.length ? JSON.stringify(top, null, 1) : 'No matches.' }] };
});

server.tool('get_note', 'Read one note in full (plain text plus metadata). Accepts an id from search_notes, a title, or a Noet link copied from the app (any URL containing #note=<id>, e.g. https://<app-host>/#note=n123): pass the whole URL as id.', {
  id: z.string().optional().describe('Note id, or a pasted Noet link containing #note=<id>'),
  title: z.string().optional().describe('Note title (exact or unique prefix)')
}, async (p) => {
  await refresh();
  const r = resolveNote(p.id, p.title);
  if (r.error) return { content: [{ type: 'text', text: r.error }] };
  const n = r.note;
  const atts = (n.attachments || []).map(a => a.name).join(', ');
  return { content: [{ type: 'text', text: 'TITLE: ' + (n.title || '(untitled)') + '\nFOLDER: ' + folderName(n.folder) + '\nUPDATED: ' + new Date(n.updated || 0).toISOString() + '\nATTACHMENTS: ' + (atts || 'none') + '\n\n' + html2text(n.html) }] };
});

server.tool('create_note', 'Create a new note in Noet from Markdown (headings, lists, links, code, quotes supported), optionally with images and documents attached in the same call. `attachments` is a list of {url | path, name?, alt?, inline?, size?}: each image is INLINE by default (shown in the body as a click-to-zoom thumbnail) or a plain attachment chip with inline: false; size: "large" shows an inline image the full width of the note instead of a thumbnail (use it for screenshots a reader follows step by step: text, screenshot, text, screenshot); documents (PDF etc.) are always attachments. Place an inline image exactly where you want it with a Markdown line `![alt](attachment:N)` (N = 1-based position in `attachments`); inline images with no such line go at the top of the note. Plain Markdown ![](url) is NOT converted. All files are fetched before anything is written, so a bad url/path fails the call without creating the note.', {
  title: z.string().describe('Note title'),
  markdown: z.string().describe('Note body in Markdown'),
  folder: z.string().optional().describe('Folder name (created if missing)'),
  parent_folder: z.string().optional().describe('Parent folder name for nesting'),
  attachments: z.array(z.object({
    url: z.string().optional().describe('http(s) URL to fetch the bytes from'),
    path: z.string().optional().describe('Absolute local file path'),
    name: z.string().optional().describe('Attachment filename; default from the URL/path'),
    alt: z.string().optional().describe('Alt text for an inline image; defaults to name'),
    inline: z.boolean().optional().describe('Images only: true (default) = inline in the body; false = plain attachment'),
    size: z.enum(['thumbnail', 'large']).optional().describe('Inline images only: ' + SIZE_DOC)
  })).optional().describe('Images/documents to attach (max 20), each by url or path')
}, async (p) => {
  const fail = (msg) => ({ content: [{ type: 'text', text: 'Error: ' + msg }], isError: true });
  try {
    const specs = p.attachments || [];
    if (specs.length > 20) return fail('at most 20 attachments per note');
    // acquire EVERY file before writing anything (no half-made notes)
    const files = [];
    for (let i = 0; i < specs.length; i++) {
      try { files.push(await acquireBytes(specs[i])); }
      catch (e) { return fail('attachments[' + (i + 1) + ']: ' + e.message); }
    }
    await refresh();
    const folderId = p.folder ? await ensureFolder(p.folder, p.parent_folder) : null;
    const id = 'n-mcp-' + Date.now();

    const taken = new Set();
    const atts = specs.map((s, i) => {
      const f = files[i];
      const name = uniqueName(s, taken); taken.add(name);
      const meta = { id: newAttId(), name, type: f.type, size: f.buf.length, added: Date.now() };
      if (f.isImage) meta.inline = s.inline !== false;
      return meta;
    });
    const sizeOf = (i) => (atts[i].inline && specs[i].size === 'large') ? 'large' : 'thumbnail';
    const altOf = (i) => specs[i].alt != null && specs[i].alt !== '' ? specs[i].alt : atts[i].name;

    // body: `![alt](attachment:N)` becomes the img in place; every other
    // inline image goes to the top (same default as add_attachment)
    const placed = new Set();
    const marker = (n) => 'NOETATT' + n + 'X';
    const md = String(p.markdown || '').replace(/!\[[^\]]*\]\(attachment:(\d+)\)/g, (m, d) => {
      const i = Number(d) - 1;
      if (!(i >= 0 && i < atts.length) || !atts[i].inline || placed.has(i)) return m;
      placed.add(i);
      return marker(i);
    });
    let html = md2html(md);
    placed.forEach((i) => { html = html.replace(marker(i), imgTag(atts[i].id, altOf(i), sizeOf(i))); });
    html = atts.map((a, i) => (a.inline && !placed.has(i)) ? imgTag(a.id, altOf(i), sizeOf(i)) : '').join('') + html;

    // blobs first, so the note never references bytes the service lacks
    for (let i = 0; i < atts.length; i++) {
      await apiRaw('/att?id=' + encodeURIComponent(atts[i].id) + '&name=' + encodeURIComponent(atts[i].name), files[i].buf);
    }
    const updated = Date.now();
    const cj = await api('/note', { method: 'PUT', body: { id, updated, title: p.title, html, folder: folderId, attachments: atts, fontSize: null } });
    cache.notes.set(id, { id, title: p.title, html, folder: folderId, updated, attachments: atts, rev: cj.rev });
    const summary = atts.map((a, i) => a.name + (a.type.startsWith('image/') ? (a.inline ? (sizeOf(i) === 'large' ? ' (inline, large)' : ' (inline)') : ' (attachment)') : ' (document)')).join(', ');
    return { content: [{ type: 'text', text: 'Created "' + p.title + '"' + (p.folder ? ' in ' + (p.parent_folder ? p.parent_folder + ' > ' : '') + p.folder : '') + ' (id ' + id + ')' + (atts.length ? ' with ' + atts.length + ' attachment(s): ' + summary + '. Attachment ids: ' + atts.map(a => a.id).join(', ') : '') + '. Syncs to all devices.' }] };
  } catch (e) {
    return fail(e.message);
  }
});

server.tool('update_note', 'Update an existing note: replace or append to its body with Markdown. Text only: to add images or files use add_attachment (it does not touch the body text).', {
  id: z.string().describe('Note id (from search_notes)'),
  markdown: z.string().describe('New body (Markdown) or content to append'),
  mode: z.enum(['replace', 'append']).optional().describe('replace (default) or append')
}, async (p) => {
  const n = cache.notes.get(p.id);
  if (!n) return { content: [{ type: 'text', text: 'Note not found.' }] };
  const html = (p.mode === 'append') ? (n.html || '') + '\n' + md2html(p.markdown) : md2html(p.markdown);
  const uj = await api('/note', { method: 'PUT', body: { id: n.id, updated: Date.now(), title: n.title, html, folder: n.folder, attachments: n.attachments || [], fontSize: n.fontSize || null } });
  n.html = html; n.updated = Date.now(); if (uj.rev) n.rev = uj.rev;
  return { content: [{ type: 'text', text: 'Updated "' + (n.title || '(untitled)') + '" (' + p.mode + ').' }] };
});

server.tool('archive_note', 'Archive a note (moves it out of the active library; reversible with unarchive). Archiving is the agent-safe alternative to deletion.', {
  id: z.string().describe('Note id (from search_notes)'),
  unarchive: z.boolean().optional().describe('true to restore an archived note')
}, async (p) => {
  const n = cache.notes.get(p.id);
  if (!n) return { content: [{ type: 'text', text: 'Note not found.' }] };
  const aj = await api('/note', { method: 'PUT', body: { id: n.id, updated: Date.now(), title: n.title, html: n.html, folder: n.folder, attachments: n.attachments || [], fontSize: n.fontSize || null, archived: !p.unarchive } });
  n.archived = !p.unarchive; if (aj.rev) n.rev = aj.rev;
  return { content: [{ type: 'text', text: (p.unarchive ? 'Restored "' : 'Archived "') + (n.title || '(untitled)') + '" ' + (p.unarchive ? 'to the active library.' : '— find it under Archived in the app; reversible anytime.') }] };
});

server.tool('add_attachment',
  'Attach a file or image to a note (e.g. a YouTube thumbnail): uploads the bytes to the sync service and appends to the note\'s attachments array. Images are INLINE by default (inline: true): an <img> the app renders as a click-to-zoom thumbnail is inserted into the note\'s Pictures section when one exists (hardware-archive template) or at the top otherwise. Pass inline: false to keep an image as a plain attachment chip with nothing added to the body, or size: "large" to show it the full width of the note instead of a thumbnail. Documents (PDF, etc.) are always plain attachments. Names are disambiguated per note (never two attachments with the same name). Give exactly one of note_id/title and exactly one of url/path. To switch an existing image later use set_attachment_inline (inline or attachment) and set_attachment_size (thumbnail or large).', {
  note_id: z.string().optional().describe('Note id (preferred)'),
  title: z.string().optional().describe('Note title (exact or unique prefix) when note_id not given'),
  url: z.string().optional().describe('http(s) URL to fetch the bytes from (e.g. a YouTube thumbnail)'),
  path: z.string().optional().describe('Absolute local file path to read the bytes from'),
  name: z.string().optional().describe('Attachment filename; default derived from the URL path or local filename'),
  alt: z.string().optional().describe('Alt text for the img tag; defaults to name'),
  inline: z.boolean().optional().describe('Images only. true (default) = shown inline in the body; false = plain attachment chip. Ignored for non-images.'),
  size: z.enum(['thumbnail', 'large']).optional().describe('Inline images only: ' + SIZE_DOC)
}, async (p) => {
  const fail = (msg) => ({ content: [{ type: 'text', text: 'Error: ' + msg }], isError: true });
  if ((p.note_id != null) === (p.title != null)) return fail('provide exactly one of note_id or title');
  if ((p.url != null) === (p.path != null)) return fail('provide exactly one of url or path');
  if (p.url && !/^https?:\/\//i.test(p.url)) return fail('url must be an http(s) URL');
  if (LOCAL && p.url) return fail('url attachments are disabled in local-token mode (data never leaves this computer); use an absolute local path');
  if (p.path && !path.isAbsolute(p.path)) return fail('path must be absolute');
  try {
    await refresh();
    const probe = resolveNote(p.note_id, p.title);
    if (probe.error) return fail(probe.error);

    // acquire the bytes BEFORE composing any note state
    const { buf, type, isImage } = await acquireBytes(p);
    const inline = isImage && p.inline !== false;

    // re-read the note FRESH from the cache right before composing the write,
    // then preserve every existing field — only html/attachments/updated change
    const n = cache.notes.get(probe.note.id);
    if (!n) return fail('note vanished before the write: ' + probe.note.id);
    const existing = Array.isArray(n.attachments) ? n.attachments : [];
    const name = uniqueName(p, new Set(existing.map(a => a && a.name).filter(Boolean)));
    const attId = newAttId();

    const meta = { id: attId, name, type, size: buf.length, added: Date.now() };
    if (isImage) meta.inline = inline;   // inline imgs hydrate as thumbnails; keeps them out of the chip row
    const atts = existing.concat([meta]);
    let updated = Date.now();
    if (updated <= (n.updated || 0)) updated = (n.updated || 0) + 1;   // service drops non-newer writes

    const display = inline ? (p.size === 'large' ? 'large' : 'thumbnail') : null;
    const html = inline ? insertInlineImg(n.html, imgTag(attId, p.alt != null && p.alt !== '' ? p.alt : name, display)) : (n.html || '');

    // upload the blob first so the note never references bytes the service lacks
    await apiRaw('/att?id=' + encodeURIComponent(attId) + '&name=' + encodeURIComponent(name), buf);
    const j = await api('/note', {
      method: 'PUT',
      body: {
        id: n.id, updated, title: n.title, html, folder: n.folder,
        attachments: atts, fontSize: n.fontSize == null ? null : n.fontSize,
        icon: n.icon == null ? null : n.icon, favorite: n.favorite || 0,
        archived: n.archived || 0
      }
    });
    if (j.conflict) return fail('write conflict: the service is holding a newer version of this note (updated ' + n.updated + '). Re-read the note and retry.');
    n.attachments = atts; n.html = html; n.updated = updated; if (j.rev) n.rev = j.rev;
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, note_id: n.id, attachment_id: attId, name, type, size: buf.length, image: isImage, inline, display }) }] };
  } catch (e) {
    return fail(e.message);
  }
});

server.tool('set_attachment_inline',
  'Switch an existing IMAGE attachment between inline and plain attachment. inline: true sets meta.inline and inserts the <img> into the body (Pictures section, else top) unless the body already shows it; inline: false clears meta.inline and removes every inline ref to that image from the body, leaving it as an attachment chip. The attachment itself (bytes, name) is untouched. An image moved into the body shows as a thumbnail; make it large with set_attachment_size. Identify the attachment by id or by name; the note by note_id or title.', {
  note_id: z.string().optional().describe('Note id (preferred)'),
  title: z.string().optional().describe('Note title (exact or unique prefix) when note_id not given'),
  attachment: z.string().describe('Attachment id or filename (see the add_attachment / create_note result)'),
  inline: z.boolean().describe('true = show in the body; false = plain attachment')
}, async (p) => {
  const fail = (msg) => ({ content: [{ type: 'text', text: 'Error: ' + msg }], isError: true });
  if ((p.note_id != null) === (p.title != null)) return fail('provide exactly one of note_id or title');
  try {
    await refresh();
    const probe = resolveNote(p.note_id, p.title);
    if (probe.error) return fail(probe.error);
    const n = cache.notes.get(probe.note.id);
    if (!n) return fail('note vanished: ' + probe.note.id);
    const existing = Array.isArray(n.attachments) ? n.attachments : [];
    const idx = existing.findIndex(a => a && a.id === p.attachment);
    const hit = idx >= 0 ? [idx] : existing.map((a, i) => (a && a.name === p.attachment) ? i : -1).filter(i => i >= 0);
    if (!hit.length) return fail('attachment not found on this note: ' + p.attachment);
    if (hit.length > 1) return fail('attachment name is ambiguous; use the id');
    const att = existing[hit[0]];
    if (!/^image\//i.test(att.type || '')) return fail('only images can be inline; "' + att.name + '" is ' + (att.type || 'not an image'));

    const atts = existing.map((a, i) => i === hit[0] ? Object.assign({}, a, { inline: !!p.inline }) : a);
    let html = n.html || '';
    if (p.inline) {
      if (!hasInlineRef(html, att.id)) html = insertInlineImg(html, imgTag(att.id, att.name));
    } else {
      html = removeInlineRefs(html, att.id);
    }
    let updated = Date.now();
    if (updated <= (n.updated || 0)) updated = (n.updated || 0) + 1;
    const j = await api('/note', {
      method: 'PUT',
      body: {
        id: n.id, updated, title: n.title, html, folder: n.folder,
        attachments: atts, fontSize: n.fontSize == null ? null : n.fontSize,
        icon: n.icon == null ? null : n.icon, favorite: n.favorite || 0,
        archived: n.archived || 0
      }
    });
    if (j.conflict) return fail('write conflict: the service is holding a newer version of this note. Re-read the note and retry.');
    n.attachments = atts; n.html = html; n.updated = updated; if (j.rev) n.rev = j.rev;
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, note_id: n.id, attachment_id: att.id, name: att.name, inline: !!p.inline }) }] };
  } catch (e) {
    return fail(e.message);
  }
});

server.tool('set_attachment_size',
  'Show an INLINE image of a note as a thumbnail (a small click-to-zoom picture, the default) or large (the full width of the note\'s text, keeping its shape and never blown up past its own pixels; use it for screenshots a reader must follow). Only the note body changes (data-noet-size on the image\'s <img>); the attachment and its bytes are untouched. The image must be inline: an attachment chip has no size (use set_attachment_inline first). Identify the attachment by id or by name; the note by note_id or title.', {
  note_id: z.string().optional().describe('Note id (preferred)'),
  title: z.string().optional().describe('Note title (exact or unique prefix) when note_id not given'),
  attachment: z.string().describe('Attachment id or filename (see the add_attachment / create_note result)'),
  size: z.enum(['thumbnail', 'large']).describe(SIZE_DOC)
}, async (p) => {
  const fail = (msg) => ({ content: [{ type: 'text', text: 'Error: ' + msg }], isError: true });
  if ((p.note_id != null) === (p.title != null)) return fail('provide exactly one of note_id or title');
  try {
    await refresh();
    const probe = resolveNote(p.note_id, p.title);
    if (probe.error) return fail(probe.error);
    const n = cache.notes.get(probe.note.id);
    if (!n) return fail('note vanished: ' + probe.note.id);
    const existing = Array.isArray(n.attachments) ? n.attachments : [];
    const idx = existing.findIndex(a => a && a.id === p.attachment);
    const hit = idx >= 0 ? [idx] : existing.map((a, i) => (a && a.name === p.attachment) ? i : -1).filter(i => i >= 0);
    if (!hit.length) return fail('attachment not found on this note: ' + p.attachment);
    if (hit.length > 1) return fail('attachment name is ambiguous; use the id');
    const att = existing[hit[0]];
    if (!/^image\//i.test(att.type || '')) return fail('only images have a size; "' + att.name + '" is ' + (att.type || 'not an image'));
    const r = resizeInlineImgs(n.html, att.id, p.size);
    if (!r.found) return fail('"' + att.name + '" is not inline in the note (it is an attachment chip); make it inline with set_attachment_inline first');
    if (r.html !== (n.html || '')) {
      let updated = Date.now();
      if (updated <= (n.updated || 0)) updated = (n.updated || 0) + 1;
      const j = await api('/note', {
        method: 'PUT',
        body: {
          id: n.id, updated, title: n.title, html: r.html, folder: n.folder,
          attachments: existing, fontSize: n.fontSize == null ? null : n.fontSize,
          icon: n.icon == null ? null : n.icon, favorite: n.favorite || 0,
          archived: n.archived || 0
        }
      });
      if (j.conflict) return fail('write conflict: the service is holding a newer version of this note. Re-read the note and retry.');
      n.html = r.html; n.updated = updated; if (j.rev) n.rev = j.rev;
    }
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, note_id: n.id, attachment_id: att.id, name: att.name, size: p.size }) }] };
  } catch (e) {
    return fail(e.message);
  }
});

// local-token mode only: hard delete (tombstone). Compare-and-set on the rev this
// process last read, so a note the user edited since is never deleted from under them.
if (LOCAL) {
  server.tool('delete_note', 'Delete a note (tombstone; the nightly DB backup still holds its content). Refused with "edited since you read it; not deleted" when the note changed after you last read it: read it again and decide. To keep a note recoverable in the app, use archive_note instead.', {
    id: z.string().describe('Note id (from search_notes), or a pasted Noet link containing #note=<id>')
  }, async (p) => {
    const fail = (msg) => ({ content: [{ type: 'text', text: 'Error: ' + msg }], isError: true });
    try {
      const id = noteIdFrom(p.id);
      if (!cache.lastFetch) await refresh();
      const n = cache.notes.get(id);
      if (!n) return fail('Note not found (search_notes first).');
      if (n.rev == null) return fail('no revision known for this note; read it with get_note first');
      try {
        await api('/note?id=' + encodeURIComponent(n.id) + '&baseRev=' + encodeURIComponent(n.rev), { method: 'DELETE' });
      } catch (e) {
        if (e.status === 409) {
          await refresh(true).catch(() => {});
          return fail('"' + (n.title || '(untitled)') + '" was edited since you read it; not deleted. Read it again (get_note) and retry if you still mean it.');
        }
        throw e;
      }
      cache.notes.delete(n.id);
      return { content: [{ type: 'text', text: 'Deleted "' + (n.title || '(untitled)') + '" (id ' + n.id + ').' }] };
    } catch (e) {
      return fail(e.message);
    }
  });
}

// pair / status / unpair / daemon: the paired-device commands
async function command() {
  const say = (s) => process.stdout.write(s + '\n');
  const summary = () => { const c = device.counts(); return c.notes + ' notes, ' + c.folders + ' folders, ' + c.attachments + ' attachments in ' + device.dir; };
  if (COMMAND === 'unpair') { await device.unpair(); return say('unpaired; the local copy is removed'); }
  if (COMMAND === 'pair') {
    // never an argument: the code is the library key, and arguments show up in process lists
    let code = process.env.NOET_PAIR_CODE || '';
    if (!code) {
      const rl = require('readline').createInterface({ input: process.stdin, output: process.stderr });
      code = await new Promise((res) => { rl.question('Pairing code: ', res); rl.once('close', () => res('')); });
      rl.close();
    }
    if (!code.trim()) throw new Error('no pairing code given');
    const paired = await device.pair(code, process.env.NOET_DEVICE_NAME);
    if (paired.previous) say('the copy of the library paired before was not sent there; it is kept in ' + paired.previous);
    say('paired with ' + paired.relayUrl);
    // the notes arrive once another device is online to send them
    for (let i = 0; i < 15 && !device.counts().notes; i++) { await new Promise((r) => setTimeout(r, 2000)); await device.sync(); }
    say(summary());
    if (!device.counts().notes) say('No notes yet: open noet on another device and they will follow.');
    return device.close();
  }
  if (COMMAND === 'status') {
    if (!device.paired()) return say('not paired');
    await device.sync();
    say(summary());
    say(device.problem() ? 'sync problem: ' + device.problem() : 'sync: ok');
    return device.close();
  }
  // daemon: the engine polls on its own; wait for a pairing, and follow a new one
  for (;;) {
    if (device.paired()) await device.start().catch((e) => console.error('noet-mcp: ' + e.message));
    const trouble = device.paired() && device.problem();
    await new Promise((r) => setTimeout(r, trouble ? 60000 : 5000));
    if (trouble) await device.sync().catch(() => {});   // an engine that gave up tries again
  }
}

async function main() {
  if (COMMAND) return command();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (!DEVICE) return;
  if (device.paired()) device.start().catch((e) => console.error('noet-mcp: ' + e.message));
  // the sync timer would keep the process alive after its client is gone
  process.stdin.once('end', async () => { await toolQueue; await device.close(); process.exit(0); });
}
main().catch((e) => { console.error('noet-mcp fatal:', e.message); process.exit(1); });
