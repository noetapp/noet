#!/usr/bin/env node
/* noet-notes — the personal sync backend for noet, on homeserver.
 *
 * Deliberately boring: one Node file, zero dependencies, node:sqlite on disk.
 * Identity comes from Supabase (GitHub OAuth): requests carry a Supabase
 * session JWT, validated against the project's JWKS. Storage is per-user
 * rows in SQLite plus attachment blobs as plain files. Tailnet-only.
 *
 * Endpoints (all Bearer, JSON unless noted):
 *   GET  /health
 *   GET  /sync?since=<rev>[&limit=L] -> { rev, notes, folders[, more] }  (limit pages by rev)
 *   GET  /note?id=               -> { updated, deleted, archived }
 *   PUT  /note      {id,title,html,folder,updated,attachments[,baseRev|baseUpdated]}
 *   PUT  /folder    {id,name,parent,updated}
 *   DELETE /note?id=[&baseRev=]  -> tombstone (propagates as deleted)
 *   DELETE /folder?id=           -> tombstone
 *   PUT  /att?id=&name=          -> raw body (<=20MB) stored atomically as a blob
 *   PUT  /att?id=&name=&offset=&total=[&sha256=] -> resumable chunk (<=8MB, total<=512MB)
 *   GET  /att/status?id=&name=   -> { exists, size, partial }
 *   GET|HEAD /att?id=&name=[&ticket=] -> blob bytes, streamed; Range/If-Range/ETag
 *   POST /att/ticket             -> { ticket, exp }  (24h, user-scoped, GET/HEAD /att only)
 *   GET  /atts/manifest          -> { files: [{file,size,mtime,sha256|null}] }
 *   GET  /fetchimg?page=         -> representative image bytes of a page
 *   POST /gate/code              -> { code, step, periodEnds, now }  (work sign-in code
 *                                   for the noet.online gate; pinned users only)
 *
 * Conflict model: last-write-wins per row by the client's `updated` field;
 * the server assigns a monotonic `rev` so clients can pull deltas. Clients
 * that send `baseRev` (PUT/DELETE /note) opt into compare-and-set: a stale
 * base gets a 409 carrying the server row instead of a silent "conflict"
 * success. Every new parameter is optional — absent, behaviour is exactly
 * the pre-2026-09-23 service (old web builds and the MCP server rely on it).
 *
 * NOET_PROFILE=work-agents (unset everywhere else, and then none of the code
 * marked "work profile" runs): the work Mac's local service. A loopback-only
 * "local-token" auth mode with no Supabase, the same sync API under /api/, the
 * app served from NOET_STATIC_DIR with a Content-Security-Policy that pins all
 * egress, and the /__sync + /__health mirror contract of the old local mirror server.
 * See the design notes section 4.
 */
'use strict';

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { lookup as dnsLookup } from 'node:dns/promises';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  mkdirSync, existsSync, statSync, readdirSync, renameSync, unlinkSync, appendFileSync,
  createReadStream, createWriteStream, openSync, fsyncSync, closeSync, readFileSync, writeFileSync, realpathSync
} from 'node:fs';
import os from 'node:os';
import { pipeline } from 'node:stream';
import path from 'node:path';

const PORT = parseInt(process.env.PORT || '5550', 10);
/* NOET_* env is the name of every setting. */
const envVar = (name) => {
  const n = process.env['NOET_' + name];
  return n;
};
/* work profile switch. Any other non-empty value is a typo that must not silently fall back to
 * the multi-user Supabase mode, so it refuses to start. */
const PROFILE = (process.env.NOET_PROFILE || '').trim();
if (PROFILE && PROFILE !== 'work-agents') { console.error('unknown NOET_PROFILE "' + PROFILE + '" (only work-agents)'); process.exit(1); }
const WORK = PROFILE === 'work-agents';
/* Startup config (APP_STANDARDS 1): a missing or malformed setting stops the service here, naming the
 * setting, before any file is opened. No value is guessed: the library lives where NOET_DATA_DIR says. */
const refuseStart = (msg) => { console.error('noet-notes: refusing to start: ' + msg); process.exit(1); };
const DATA_DIR = envVar('DATA_DIR') || '';
if (!DATA_DIR) refuseStart('NOET_DATA_DIR is not set (the absolute path of the library directory: noet.db and atts/)');
if (!path.isAbsolute(DATA_DIR)) refuseStart('NOET_DATA_DIR must be an absolute path, got "' + DATA_DIR + '"');
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/^"+|"+$/g, '').replace(/\/+$/, '');
/* browser origins allowed to call the service (CORS). The work profile has no cross-origin callers, so it
 * does not need the list; every other mode does. */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGIN || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
if (!WORK) {
  if (!ALLOWED_ORIGINS.length) refuseStart('ALLOWED_ORIGINS is not set (comma-separated browser origins, e.g. https://noet.example.com)');
  for (const o of ALLOWED_ORIGINS) {
    if (!/^[a-z][a-z0-9+.-]*:\/\/[^\s/?#]+$/i.test(o)) refuseStart('ALLOWED_ORIGINS entry "' + o + '" is not an origin (scheme://host[:port], no path)');
  }
}
/* CORS is computed from the request itself (res.req), never from a module
 * global: with streamed responses several requests are in flight at once and
 * a shared "current request" would hand one caller another's origin. */
function corsHeaders(req) {
  /* work profile: no cross-origin callers exist, so no ACAO and no Private-Network opt-in, ever */
  if (WORK) return { Vary: 'Origin' };
  const origin = (req && req.headers && req.headers.origin) || '';
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : '';
  return {
    'Access-Control-Allow-Origin': allow || ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, content-type, range, if-range, content-range',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Expose-Headers': 'ETag, Content-Range, Accept-Ranges, Content-Length, Last-Modified',
    'Access-Control-Max-Age': '86400',
    // Chrome Private Network Access: a public page (noet.online) may only fetch
    // this tailnet host if it opts in explicitly
    'Access-Control-Allow-Private-Network': 'true',
    Vary: 'Origin'
  };
}
const ATT_CAP = 20 * 1048576;             // legacy single-shot PUT /att
const ATT_CHUNK_CAP = 8 * 1048576;        // one chunk of a resumable upload
const ATT_TOTAL_CAP = 512 * 1048576;      // whole resumable upload
const TICKET_TTL_S = 24 * 3600;
const TICKET_SECRET = (envVar('ATT_TICKET_SECRET') || '').trim();

/* Test-only auth. `NOET_TEST_TOKENS=tok1:userA,tok2:userB` maps bearer
 * tokens straight to users so the node:test suites need no Supabase. It is
 * honoured ONLY when NODE_ENV=test — anywhere else the variable is ignored
 * (and the deploy script refuses to write either into the prod env). */
const TEST_TOKENS = (() => {
  if (process.env.NODE_ENV !== 'test' || !envVar('TEST_TOKENS')) return null;
  const m = new Map();
  for (const pair of envVar('TEST_TOKENS').split(',')) {
    const i = pair.indexOf(':');
    if (i > 0) m.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  console.log(new Date().toISOString(), 'TEST MODE: ' + m.size + ' static test tokens active');
  return m;
})();

/* ---------- work sign-in code for the noet.online gate (RFC 6238 TOTP) ----------
 * The gate checks a gate-only password + this code offline (shared secret, no call
 * back here). The secret is NOET_GATE_TOTP_SECRET (base32, >= 160 bits; the same
 * value push-gate.sh puts on the island). Only the Supabase ids in NOET_GATE_USER_IDS
 * may read it: the service is multi-user, so the pin is mandatory and an unset list
 * means NOBODY (503), never everyone. */
function b32decode(str) {
  const s = String(str || '').toUpperCase().replace(/[=\s]/g, '');
  if (!s || !/^[A-Z2-7]+$/.test(s)) return null;
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0; const out = [];
  for (const ch of s) {
    val = (val << 5) | A.indexOf(ch); bits += 5;
    if (bits >= 8) { bits -= 8; out.push((val >> bits) & 0xff); }
    val &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}
function totp(raw, counter) {
  const c = Buffer.alloc(8);
  c.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', raw).update(c).digest();
  const o = h[19] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1000000).padStart(6, '0');
}
const GATE_STEP = 30;
const GATE_RAW = (() => { const r = b32decode(envVar('GATE_TOTP_SECRET')); return r && r.length >= 20 ? r : null; })();
const GATE_USERS = (envVar('GATE_USER_IDS') || '').split(',').map((x) => x.trim()).filter(Boolean);
/* origins that must never receive a gate code (the work copy, which the gate protects): a page there
 * must not be able to show the code it is gated by. the deploy script writes the work copy's origins.
 * Fail-closed: once the gate is configured (secret + pinned users) the list is required, and an
 * empty list refuses to start rather than leaving the work copy's origins able to mint codes. */
const GATE_REFUSE_ORIGINS = (envVar('GATE_REFUSE_ORIGINS') || '').split(',').map((x) => x.trim()).filter(Boolean);
if (GATE_RAW && GATE_USERS.length && !GATE_REFUSE_ORIGINS.length) refuseStart('NOET_GATE_REFUSE_ORIGINS is not set: the gate is configured (NOET_GATE_TOTP_SECRET and NOET_GATE_USER_IDS), so gate codes must be refused to the work copy origins (comma-separated, e.g. https://noet.online)');
/* Test-only clock (epoch seconds), honoured ONLY under NODE_ENV=test, like NOET_TEST_TOKENS;
 * the deploy script refuses to write it into the prod env. */
const TEST_NOW = (process.env.NODE_ENV === 'test' && /^\d+$/.test(envVar('TEST_NOW') || '')) ? Number(envVar('TEST_NOW')) : null;
const nowS = () => TEST_NOW !== null ? TEST_NOW : Math.floor(Date.now() / 1000);
const gateHits = new Map();   // user -> { at (window start, ms), n }
const GATE_RATE = 20;         // calls per user per minute

if (!WORK && !SUPABASE_URL) refuseStart('SUPABASE_URL is not set (the Supabase project URL that checks sign-in tokens)');

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(path.join(DATA_DIR, 'atts'), { recursive: true });
/* The library file is noet.db. */
let DB_FILE = 'noet.db';
const db = new DatabaseSync(path.join(DATA_DIR, DB_FILE));
db.exec(`
CREATE TABLE IF NOT EXISTS notes (
  user TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL,
  updated INTEGER NOT NULL, title TEXT, html TEXT, folder TEXT,
  attachments TEXT, deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user, id));
CREATE TABLE IF NOT EXISTS folders (
  user TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL,
  updated INTEGER NOT NULL, name TEXT, parent TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user, id));
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v INTEGER);
INSERT OR IGNORE INTO kv(k, v) VALUES ('rev', 0);
`);
try { db.exec('ALTER TABLE notes ADD COLUMN fontSize REAL'); } catch (e) { /* column exists */ }
try { db.exec('ALTER TABLE notes ADD COLUMN archived INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* column exists */ }
try { db.exec('ALTER TABLE notes ADD COLUMN icon TEXT'); } catch (e) { /* column exists */ }
try { db.exec('ALTER TABLE notes ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* column exists */ }
try { db.exec('ALTER TABLE folders ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* column exists */ }
const nextRev = () => {
  db.prepare('UPDATE kv SET v = v + 1 WHERE k = ?').run('rev');
  return Number(db.prepare('SELECT v FROM kv WHERE k = ?').get('rev').v);
};
const currentRev = () => Number(db.prepare('SELECT v FROM kv WHERE k = ?').get('rev').v);

/* blob_hash: lazily-computed sha256 of every stored blob, keyed by the
 * caller's blob DIRECTORY (sha1(user)[:12] — the same key the atts/ tree uses,
 * so the startup scan can fill it without knowing user ids) and file name.
 * A row is valid only while size+mtime still match the file on disk. */
db.exec(`CREATE TABLE IF NOT EXISTS blob_hash (
  user TEXT NOT NULL, file TEXT NOT NULL, size INTEGER NOT NULL,
  mtime INTEGER NOT NULL, sha256 TEXT NOT NULL,
  PRIMARY KEY (user, file));`);
mkdirSync(path.join(DATA_DIR, 'att_parts'), { recursive: true });

const NOTE_COLS = 'id, rev, updated, title, html, folder, attachments, deleted, fontSize, archived, icon, favorite';
const FOLDER_COLS = 'id, rev, updated, name, parent, deleted, favorite';
/* a rev as sent by a client: a non-negative integer (number, or its decimal string) */
const isRev = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) && Number.isSafeInteger(Number(v)) && Number(v) >= 0;
const noteRow = (user, id) => db.prepare('SELECT ' + NOTE_COLS + ' FROM notes WHERE user = ? AND id = ?').get(user, id);

/* ---------- attachment storage helpers ---------- */

const ATT_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const safeName = (name) => String(name).replace(/[\/\\?%*:|"<>\x00-\x1f]/g, '_').slice(-120);
const userDirKey = (user) => createHash('sha1').update(user).digest('hex').slice(0, 12);
const attDir = (user) => path.join(DATA_DIR, 'atts', userDirKey(user));
const partDir = (user) => path.join(DATA_DIR, 'att_parts', userDirKey(user));
const fileSize = (p) => { try { return statSync(p).size; } catch (e) { return -1; } };
const mtimeKey = (st) => Math.trunc(st.mtimeMs);

function hashFile(p) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const rs = createReadStream(p);
    rs.on('data', (c) => h.update(c));
    rs.on('end', () => resolve(h.digest('hex')));
    rs.on('error', reject);
  });
}

function recordHash(dirKey, file, st, sha) {
  db.prepare(`INSERT INTO blob_hash (user, file, size, mtime, sha256) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (user, file) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, sha256 = excluded.sha256`)
    .run(dirKey, file, st.size, mtimeKey(st), sha);
}

/* One-at-a-time background hasher: streams a single file at a time so a
 * 176 MB blob never sits in memory and the event loop stays responsive. */
const hashQueue = [];
let hashing = false;
function enqueueHash(dirKey, file) { hashQueue.push([dirKey, file]); pumpHashes(); }
async function pumpHashes() {
  if (hashing) return;
  hashing = true;
  try {
    while (hashQueue.length) {
      const [dirKey, file] = hashQueue.shift();
      const p = path.join(DATA_DIR, 'atts', dirKey, file);
      let st;
      try { st = statSync(p); } catch (e) { continue; }
      if (!st.isFile()) continue;
      const row = db.prepare('SELECT size, mtime FROM blob_hash WHERE user = ? AND file = ?').get(dirKey, file);
      if (row && row.size === st.size && row.mtime === mtimeKey(st)) continue;
      let sha;
      try { sha = await hashFile(p); } catch (e) { continue; }
      let st2;
      try { st2 = statSync(p); } catch (e) { continue; }
      // rewritten while we hashed — hash it again later rather than record a lie
      if (st2.size !== st.size || mtimeKey(st2) !== mtimeKey(st)) { hashQueue.push([dirKey, file]); continue; }
      recordHash(dirKey, file, st, sha);
    }
  } finally { hashing = false; }
}
function scanAllBlobsForHashing() {
  let dirs = [];
  try { dirs = readdirSync(path.join(DATA_DIR, 'atts')); } catch (e) { return; }
  for (const d of dirs) {
    let files = [];
    try { files = readdirSync(path.join(DATA_DIR, 'atts', d)); } catch (e) { continue; }
    for (const f of files) if (!f.startsWith('.')) hashQueue.push([d, f]);
  }
  pumpHashes();
}

/* ---------- download tickets (background URLSession outlives the 1h JWT) ----
 * ticket = <exp>.<b64url(user)>.<hex HMAC_SHA256(secret, user + '.' + exp)>
 * The user rides in the ticket (the URL carries no other identity); the MAC
 * covers it, so a ticket can neither be re-pointed at another user nor
 * extended. Accepted on GET/HEAD /att only. */
function makeTicket(user) {
  const exp = Math.floor(Date.now() / 1000) + TICKET_TTL_S;
  const mac = createHmac('sha256', TICKET_SECRET).update(user + '.' + exp).digest('hex');
  return { ticket: exp + '.' + Buffer.from(user).toString('base64url') + '.' + mac, exp };
}
function verifyTicket(t) {
  if (!TICKET_SECRET) return null;
  const parts = String(t).split('.');
  if (parts.length !== 3 || !/^\d{1,12}$/.test(parts[0]) || !/^[0-9a-f]{64}$/.test(parts[2])) return null;
  const exp = Number(parts[0]);
  let user;
  try { user = Buffer.from(parts[1], 'base64url').toString('utf8'); } catch (e) { return null; }
  if (!user) return null;
  const want = createHmac('sha256', TICKET_SECRET).update(user + '.' + exp).digest();
  const got = Buffer.from(parts[2], 'hex');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  if (exp * 1000 <= Date.now()) return null;
  return user;
}

/* single `bytes=a-b` / `bytes=a-` / `bytes=-n` range. Returns null to IGNORE
 * the header (malformed or multi-range -> plain 200, as RFC 9110 permits),
 * 'unsat' for 416, or {start, end} inclusive. */
function parseRange(h, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0 || size === 0) return 'unsat';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  if (m[2] !== '' && Number(m[2]) < start) return null;
  if (start >= size) return 'unsat';
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  return { start, end };
}

/* stream the request body into `dest` (created exclusively), fsync, resolve
 * {ok,size} — or {err:'cap'|'aborted'} with the temp file removed. The final
 * name is only ever produced by rename(), so a crash or a dropped connection
 * can never leave a truncated blob under the real name. */
function receiveToFile(req, dest, cap) {
  return new Promise((resolve) => {
    const ws = createWriteStream(dest, { flags: 'wx' });
    let total = 0, done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      ws.destroy();
      try { unlinkSync(dest); } catch (e) {}
      resolve({ err });
    };
    ws.on('error', () => fail('write'));
    req.on('data', (c) => {
      if (done) return;
      total += c.length;
      if (total > cap) return fail('cap');
      if (!ws.write(c)) { req.pause(); ws.once('drain', () => req.resume()); }
    });
    req.on('end', () => {
      if (done) return;
      ws.end(() => {
        if (done) return;
        try { const fd = openSync(dest, 'r+'); fsyncSync(fd); closeSync(fd); } catch (e) {}
        done = true;
        resolve({ ok: true, size: total });
      });
    });
    req.on('error', () => fail('aborted'));
    req.on('close', () => { if (!req.complete) fail('aborted'); });
  });
}

function serveAtt(req, res, p, headOnly) {
  let st;
  try { st = statSync(p); } catch (e) { return json(res, 404, { ok: false, error: 'no such attachment' }); }
  if (!st.isFile()) return json(res, 404, { ok: false, error: 'no such attachment' });
  const size = st.size;
  const etag = '"' + size + '-' + mtimeKey(st) + '"';
  const lastMod = new Date(st.mtimeMs).toUTCString();
  const base = Object.assign({}, corsHeaders(req), {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Accept-Ranges': 'bytes',
    ETag: etag,
    'Last-Modified': lastMod
  });
  let range = null;
  if (req.headers.range) {
    // If-Range: the range applies only while the validator still matches;
    // otherwise the client gets the whole (changed) file with a 200
    const ir = req.headers['if-range'];
    const valid = !ir || ir === etag || (!ir.startsWith('"') && !ir.startsWith('W/') && ir === lastMod);
    if (valid) range = parseRange(req.headers.range, size);
  }
  if (range === 'unsat') {
    res.writeHead(416, Object.assign(base, { 'Content-Range': 'bytes */' + size, 'Content-Length': 0 }));
    return res.end();
  }
  if (range) {
    res.writeHead(206, Object.assign(base, {
      'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + size,
      'Content-Length': range.end - range.start + 1
    }));
  } else {
    res.writeHead(200, Object.assign(base, { 'Content-Length': size }));
  }
  if (headOnly || size === 0) return res.end();
  const rs = createReadStream(p, range ? { start: range.start, end: range.end } : {});
  pipeline(rs, res, () => {});
}

/* ---------- Supabase JWT validation (RS256 against cached JWKS) ---------- */

/* ---------- Supabase token validation via issuer introspection ----------
 * Local JWKS verification proved brittle across runtimes (a key-rotation window
 * produced tokens Chrome accepted and Node/OpenSSL/Supabase's own Go verifier
 * rejected). The issuer is authoritative: GET /auth/v1/user with the token
 * returns 200 + the user for valid tokens. Results cached briefly. */

const ANON_KEY = (process.env.SUPABASE_ANON_KEY || '').trim().replace(/^"+|"+$/g, '');
function b64urlToBuf(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}
const introCache = new Map();   // tokenHash -> { ok, sub, at }

async function verifySupabaseJwt(token) {
  if (TEST_TOKENS) { const tu = TEST_TOKENS.get(token); if (tu) return { sub: tu }; }
  const h = createHash('sha256').update(token).digest('hex').slice(0, 24);
  const hit = introCache.get(h);
  if (hit && Date.now() - hit.at < 300e3) return hit.ok ? { sub: hit.sub } : null;
  // cheap local expiry fast-fail (unverified decode — trust comes from introspection)
  try {
    const parts = token.split('.');
    const payload = JSON.parse(b64urlToBuf(parts[1]).toString('utf8'));
    if (payload.exp && payload.exp * 1000 < Date.now()) { introCache.set(h, { ok: false, at: Date.now() }); return null; }
  } catch (e) { return null; }
  if (!ANON_KEY) { console.error('SUPABASE_ANON_KEY missing'); return null; }
  try {
    const r = await fetch(SUPABASE_URL + '/auth/v1/user', {
      headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + token }
    });
    if (!r.ok) { console.error(new Date().toISOString(), 'introspect', r.status, (await r.text()).slice(0, 200)); introCache.set(h, { ok: false, at: Date.now() }); return null; }
    const u = await r.json();
    introCache.set(h, { ok: true, sub: u.id, at: Date.now() });
    return { sub: u.id };
  } catch (e) { console.error(new Date().toISOString(), 'introspect fetch error', e.message); return null; }
}

/* ---------- HTTP plumbing ---------- */

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }, corsHeaders(res.req)));
  res.end(body);
}

/* ---------- work profile (NOET_PROFILE=work-agents) ----------
 * Everything in this section is dead code unless WORK. Auth is one random token in a 0600 file
 * (no login, no Supabase); the guarantees are: loopback bind, Host allowlist (DNS rebinding),
 * same-origin-only token hand-out, and a CSP that pins browser egress. */
const WORK_STATIC = WORK ? (() => {
  try { return realpathSync(envVar('STATIC_DIR') || ''); } catch (e) { console.error('NOET_STATIC_DIR must be an existing directory'); process.exit(1); }
})() : null;
const WORK_TOKEN = WORK ? (() => {
  const f = envVar('LOCAL_TOKEN_FILE') || path.join(DATA_DIR, '..', 'runtime', 'local-token');
  let t = '';
  try { t = readFileSync(f, 'utf8').trim(); } catch (e) { /* reported below */ }
  if (t.length < 32) { console.error('local token file missing or shorter than 32 chars: ' + f); process.exit(1); }
  return t;
})() : null;
const kvLines = (file) => {
  const o = {};
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const l = line.trim();
      const i = l.indexOf('=');
      if (!l || l[0] === '#' || i < 1) continue;
      o[l.slice(0, i).trim()] = l.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch (e) { /* absent = defaults */ }
  return o;
};
const WORK_CONF_FILE = WORK ? (envVar('PROFILE_CONF') || '') : '';
const WORK_PROFILE_CONF = WORK && WORK_CONF_FILE ? kvLines(WORK_CONF_FILE) : {};
const WORK_CONF_DIR = WORK ? (envVar('CONF_DIR') || (WORK_CONF_FILE ? path.dirname(WORK_CONF_FILE) : WORK_STATIC)) : '';
const WORK_CSP = WORK ? (() => {
  const connect = ["'self'"];
  /* the clipboard relay URL is profile config (CLIPBOARD_RELAY_URL); none set = no relay in the CSP */
  const relayUrl = String(WORK_PROFILE_CONF.CLIPBOARD_RELAY_URL || '').trim();
  if ((WORK_PROFILE_CONF.CLIPBOARD_RELAY || 'on').toLowerCase() !== 'off' && relayUrl) {
    if (/^https:\/\/[A-Za-z0-9.\-:\[\]]+(\/[^\s;,'"]*)?$/.test(relayUrl)) connect.push(relayUrl);
    else console.error('CLIPBOARD_RELAY_URL ignored (not a plain https URL): ' + relayUrl.slice(0, 80));
  }
  for (const e of String(WORK_PROFILE_CONF.ALLOW_CONNECT || '').split(/[\s,]+/).filter(Boolean)) {
    // a value that could end the directive or smuggle another one is dropped, never escaped
    if (/^https?:\/\/[A-Za-z0-9.\-:\[\]]+(\/[^\s;,'"]*)?$/.test(e)) connect.push(e);
    else console.error('ALLOW_CONNECT entry ignored (not a plain http(s) URL): ' + e.slice(0, 80));
  }
  // script-src has no 'unsafe-inline': each inline classic script in a served page is allowed by its sha256
  // (workCsp below). 'unsafe-eval' stays because the dc-runtime (support.js) builds components with new Function.
  return (hashes, attrHashes) => "default-src 'self'; script-src 'self' 'unsafe-eval'" + hashes.concat(attrHashes).map((h) => " 'sha256-" + h + "'").join('') +
    (attrHashes.length ? " 'unsafe-hashes'" : '') +
    "; style-src 'self' 'unsafe-inline'; connect-src " + connect.join(' ') +
    "; img-src 'self' data: blob:; font-src 'self'; frame-src 'self' blob:; worker-src 'self'; manifest-src 'self'; object-src 'none'" +
    "; frame-ancestors 'none'; form-action 'self'; base-uri 'self'";
})() : null;
const workCsp = (html) => {
  const hashes = [], attrHashes = [];
  if (html != null) {
    for (const m of html.matchAll(/<script\b(?![^>]*\b(?:src|type)\s*=)[^>]*>([\s\S]*?)<\/script>/gi)) {
      const h = createHash('sha256').update(m[1]).digest('base64');
      if (!hashes.includes(h)) hashes.push(h);
    }
    // The dc-runtime parses markup such as onClick="{{ open }}" into an inert template and never runs it, but
    // the browser still checks each such attribute against script-src and logs a violation for every one.
    // Allow exactly those strings (unsafe-hashes), so the console stays clean and no other handler is allowed.
    const dec = (v) => v.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    for (const m of html.matchAll(/\s(on[a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const h = createHash('sha256').update(dec(m[2] !== undefined ? m[2] : m[3])).digest('base64');
      if (!attrHashes.includes(h)) attrHashes.push(h);
    }
  }
  return WORK_CSP(hashes, attrHashes);
};

const WORK_HOSTS = new Set(['localhost:' + PORT, '127.0.0.1:' + PORT, '[::1]:' + PORT]);
const workHostOk = (req) => WORK_HOSTS.has(String(req.headers.host || '').toLowerCase());
const WORK_TOKEN_DIGEST = WORK ? createHash('sha256').update(WORK_TOKEN).digest() : null;
const workTokenOk = (t) => !!t && timingSafeEqual(createHash('sha256').update(t).digest(), WORK_TOKEN_DIGEST);

/* The mirror snippet's fetch('/__sync') is a same-origin browser request, so a browser always sends
 * Sec-Fetch-Site: same-origin. Any other web page open in the work browser sends cross-site (or same-site, for
 * a page on another localhost port) and is refused. A browser too old to send Sec-Fetch-Site must send an
 * Origin equal to this server's own (Host is already allowlisted). No header at all is refused. */
const workSameOrigin = (req) => {
  const sfs = req.headers['sec-fetch-site'];
  if (sfs !== undefined) return sfs === 'same-origin';
  const o = req.headers.origin;
  return typeof o === 'string' && o.toLowerCase() === 'http://' + String(req.headers.host || '').toLowerCase();
};

const WORK_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm'
};

/* Same contract as the old local mirror server: the page pushes its library to POST /__sync so the
 * backup job sees it. Prefers the app's full reader (IndexedDB-era libraries), else localStorage. */
const WORK_MIRROR_SNIPPET = `<script>
(function(){try{var KEY='catnotes.v1',last=null,busy=false;
function read(){var x=window.__noetExtras;
 var ls=function(){try{return localStorage.getItem(KEY);}catch(e){return null;}};
 if(x&&typeof x.readStateFull==='function'){return Promise.resolve(x.readStateFull()).then(function(s){
  if(s==null)return ls();return typeof s==='string'?s:JSON.stringify(s);});}
 return Promise.resolve(ls());}
function push(){if(busy)return;busy=true;
 read().then(function(v){busy=false;if(!v||v===last)return;last=v;
  return fetch('/__sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:KEY,value:v})}).catch(function(){});
 }).catch(function(){busy=false;});}
push();setInterval(push,4000);window.addEventListener('beforeunload',push);}catch(e){}})();
</script>`;

function workSend(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

function workStatic(req, res, pathname) {
  const nf = () => json(res, 404, { ok: false, error: 'not found' });
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { return nf(); }
  if (rel.includes('\0') || rel.includes('\\')) return nf();
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.split('/').some((seg) => seg.startsWith('.'))) return nf();   // dotfiles, and any ".." that survived decoding
  let real;
  try { real = realpathSync(path.join(WORK_STATIC, rel)); } catch (e) { return nf(); }
  if (!real.startsWith(WORK_STATIC + path.sep)) return nf();
  let st;
  try { st = statSync(real); } catch (e) { return nf(); }
  if (!st.isFile()) return nf();
  const ext = path.extname(real).toLowerCase();
  const base = path.basename(real);
  const h = {
    'Content-Type': WORK_TYPES[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Cache-Control': (ext === '.html' || ext === '.js') ? 'no-store' : 'no-cache'
  };
  let body = readFileSync(real);
  if (base === 'index.html' || base === 'Notes.dc.html') {
    const raw = body.toString('utf8');
    const i = raw.indexOf('</head>');
    body = Buffer.from(i === -1 ? WORK_MIRROR_SNIPPET + raw : raw.slice(0, i) + WORK_MIRROR_SNIPPET + raw.slice(i));
  }
  if (ext === '.html') h['Content-Security-Policy'] = workCsp(body.toString('utf8'));
  else if (base === 'sw.js') h['Content-Security-Policy'] = workCsp(null);
  h['Content-Length'] = body.length;
  res.writeHead(200, h);
  return res.end(req.method === 'HEAD' ? undefined : body);
}

async function workMirror(req, res) {
  let dest = path.join(os.homedir(), 'noet-backups');
  const conf = Object.assign({ MIRROR: 'true', DEST: dest }, kvLines(path.join(WORK_CONF_DIR, 'backup.conf')));
  if (String(conf.MIRROR).toLowerCase() !== 'true') return workSend(res, 503, 'mirror disabled', 'text/plain; charset=utf-8');
  const buf = await readBodyBuf(req, 32 * 1048576);
  if (buf === null) { res.on('finish', () => req.destroy()); return workSend(res, 413, 'too large', 'text/plain; charset=utf-8'); }
  let value;
  try {
    const p = JSON.parse(buf.toString('utf8'));
    value = p.value;
    if (!['catnotes.v1', 'bearlike.notes.v2'].includes(p.key) || typeof value !== 'string') throw new Error('bad payload');
    const inner = JSON.parse(value);
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) throw new Error('bad payload');
  } catch (e) { return workSend(res, 400, 'bad payload', 'text/plain; charset=utf-8'); }
  mkdirSync(conf.DEST, { recursive: true });
  const names = ['noet-notes-live.json',
  ];
  const tmp = path.join(conf.DEST, '.noet-notes-live.tmp');
  for (const name of names) {
    writeFileSync(tmp, value);
    renameSync(tmp, path.join(conf.DEST, name));
  }
  res.writeHead(204);
  return res.end();
}

const workHealth = () => ({
  ok: true, rev: currentRev(),
  notes: Number(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE deleted = 0').get().n),
  webRev: Number((db.prepare('SELECT v FROM kv WHERE k = ?').get('webRev') || { v: 0 }).v)
});

/* Returns { user, u } to continue into the shared handlers (u rewritten with /api stripped),
 * or null once a response has been sent. */
async function workGate(req, res, u) {
  const p = u.pathname;
  const deny405 = () => { json(res, 405, { ok: false, error: 'method not allowed' }); return null; };
  if (p === '/health') { json(res, 200, workHealth()); return null; }
  if (p === '/__health') { json(res, 200, { ok: true }); return null; }
  if (p === '/__sync') {
    if (req.method !== 'POST') return deny405();
    if (!workSameOrigin(req)) { json(res, 403, { ok: false, error: 'same-origin only' }); return null; }
    await workMirror(req, res); return null;
  }
  if (p !== '/api' && !p.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny405();
    workStatic(req, res, p); return null;
  }
  const sub = p.slice(4) || '/';
  if (sub === '/local-session') {
    if (req.method !== 'GET') return deny405();
    if (req.headers['sec-fetch-site'] !== 'same-origin') { json(res, 403, { ok: false, error: 'same-origin only' }); return null; }
    json(res, 200, { ok: true, token: WORK_TOKEN }); return null;
  }
  // outbound fetches and the noet.online gate code do not exist in this mode
  if (sub === '/fetchimg' || sub === '/gate/code') { json(res, 404, { ok: false, error: 'unknown route' }); return null; }
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  let user = null;
  if (token) { if (workTokenOk(token)) user = 'local'; }
  else if ((req.method === 'GET' || req.method === 'HEAD') && sub === '/att' && u.searchParams.get('ticket')) {
    if (verifyTicket(u.searchParams.get('ticket')) === 'local') user = 'local';
  }
  if (!user) { json(res, 401, { ok: false, error: token ? 'invalid token' : 'missing bearer token' }); return null; }
  if (sub === '/health') { json(res, 200, workHealth()); return null; }
  if (sub === '/sync' && req.headers['x-noet-client'] === 'web') {
    const since = u.searchParams.get('since') || '0';
    if (/^\d{1,15}$/.test(since)) {
      db.prepare("INSERT INTO kv (k, v) VALUES ('webRev', ?) ON CONFLICT (k) DO UPDATE SET v = MAX(v, excluded.v)").run(Number(since));
    }
  }
  const nu = new URL(u.href);
  nu.pathname = sub;
  return { user, u: nu };
}

const server = http.createServer(async (req, res) => {
  try {
    if (WORK && !workHostOk(req)) return json(res, 403, { ok: false, error: 'host not allowed' });
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders(req));
      return res.end();
    }
    let u = new URL(req.url, 'http://localhost');
    if (!WORK && u.pathname === '/health') return json(res, 200, { ok: true, rev: currentRev() });

    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const ticket = u.searchParams.get('ticket');
    const attRead = (req.method === 'GET' || req.method === 'HEAD') && u.pathname === '/att';
    let user;
    if (WORK) {
      const w = await workGate(req, res, u);
      if (!w) return;
      user = w.user; u = w.u;
    } else if (token) {
      let claims;
      try { claims = await verifySupabaseJwt(token); }
      catch (e) { return json(res, 503, { ok: false, error: 'auth backend unavailable' }); }
      if (!claims) return json(res, 401, { ok: false, error: 'invalid token' });
      user = claims.sub;
      if (!user) return json(res, 401, { ok: false, error: 'token has no subject' });
    } else if (ticket && attRead) {
      user = verifyTicket(ticket);
      if (!user) return json(res, 401, { ok: false, error: 'invalid or expired ticket' });
    } else {
      return json(res, 401, { ok: false, error: 'missing bearer token' });
    }

    if (req.method === 'GET' && u.pathname === '/sync') {
      const since = Number(u.searchParams.get('since') || 0);
      // a garbage cursor must not answer 'current rev, no rows' — the client would skip ahead
      if (!Number.isInteger(since) || since < 0) return json(res, 400, { ok: false, error: 'bad since' });
      if (!u.searchParams.has('limit')) {
        // legacy: everything past the cursor, exact pre-paging shape
        const notes = db.prepare('SELECT ' + NOTE_COLS + ' FROM notes WHERE user = ? AND rev > ?').all(user, since);
        const folders = db.prepare('SELECT ' + FOLDER_COLS + ' FROM folders WHERE user = ? AND rev > ?').all(user, since);
        return json(res, 200, { ok: true, rev: currentRev(), notes, folders });
      }
      const limit = Number(u.searchParams.get('limit'));
      if (!Number.isInteger(limit) || limit < 1 || limit > 100000) return json(res, 400, { ok: false, error: 'bad limit' });
      // upper = the limit-th smallest rev across notes + folders past the cursor;
      // revs come from one global counter, so the page boundary is exact
      const at = db.prepare(`SELECT rev FROM (SELECT rev FROM notes WHERE user = ? AND rev > ?
                              UNION ALL SELECT rev FROM folders WHERE user = ? AND rev > ?)
                              ORDER BY rev LIMIT 1 OFFSET ?`).get(user, since, user, since, limit - 1);
      let more = false;
      let upper = Number.MAX_SAFE_INTEGER;
      if (at) {
        upper = Number(at.rev);
        const nxt = db.prepare(`SELECT 1 FROM notes WHERE user = ? AND rev > ? UNION ALL
                                SELECT 1 FROM folders WHERE user = ? AND rev > ? LIMIT 1`).get(user, upper, user, upper);
        more = !!nxt;
      }
      const cap = more ? upper : Number.MAX_SAFE_INTEGER;
      const notes = db.prepare('SELECT ' + NOTE_COLS + ' FROM notes WHERE user = ? AND rev > ? AND rev <= ? ORDER BY rev').all(user, since, cap);
      const folders = db.prepare('SELECT ' + FOLDER_COLS + ' FROM folders WHERE user = ? AND rev > ? AND rev <= ? ORDER BY rev').all(user, since, cap);
      return json(res, 200, { ok: true, rev: more ? upper : currentRev(), more, notes, folders });
    }

    if (req.method === 'GET' && u.pathname === '/note') {
      const id = String(u.searchParams.get('id') || '');
      const row = db.prepare('SELECT updated, deleted, archived FROM notes WHERE user = ? AND id = ?').get(user, id);
      if (!row) return json(res, 404, { ok: false, error: 'no such note' });
      return json(res, 200, { ok: true, ...row });
    }

    if (req.method === 'PUT' && u.pathname === '/note') {
      const body = await readBody(req, 8 * 1048576);
      const n = JSON.parse(body);
      for (const k of ['id', 'updated']) if (!(k in n)) return json(res, 400, { ok: false, error: 'missing ' + k });
      const nid = String(n.id).slice(0, 128);
      const hasBaseRev = n.baseRev != null;
      // present-but-garbage baseRev is a client bug, not a conflict: 400 (null/absent = legacy LWW)
      if (hasBaseRev && !isRev(n.baseRev)) return json(res, 400, { ok: false, error: 'bad baseRev' });
      const hasBase = hasBaseRev || n.baseUpdated != null;
      if (hasBase) {
        /* compare-and-set (new clients). Accept when there is no row, the row
         * is a tombstone (an edit beats a delete: the note is revived), or the
         * caller's base still matches. A retry of a write that already landed
         * is idempotent success with no rev bump. Anything else is a 409 that
         * hands the caller the server row to merge against. */
        const row = noteRow(user, nid);
        if (row && !row.deleted) {
          if (row.updated === Number(n.updated) && row.html === String(n.html || '')) {
            return json(res, 200, { ok: true, rev: row.rev, idempotent: true });
          }
          const baseOk = hasBaseRev ? row.rev === Number(n.baseRev) : row.updated === Number(n.baseUpdated);
          if (!baseOk) return json(res, 409, { ok: false, conflict: true, note: row });
        }
      } else {
        const existing = db.prepare('SELECT rev, updated FROM notes WHERE user = ? AND id = ?').get(user, nid);
        if (existing && existing.updated > n.updated) {
          return json(res, 200, { ok: true, conflict: true, rev: existing.rev });
        }
      }
      const rev = nextRev();
      const fs_ = (typeof n.fontSize === 'number' && n.fontSize >= 0.5 && n.fontSize <= 2.5) ? n.fontSize : null;
      const arch = n.archived ? 1 : 0;
      const icn = (typeof n.icon === 'string' && n.icon.length <= 64) ? n.icon : null;
      const fav = n.favorite ? 1 : 0;
      db.prepare(`INSERT INTO notes (user, id, rev, updated, title, html, folder, attachments, deleted, fontSize, archived, icon, favorite)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
                  ON CONFLICT (user, id) DO UPDATE SET
                    rev = excluded.rev, updated = excluded.updated, title = excluded.title,
                    html = excluded.html, folder = excluded.folder,
                    attachments = excluded.attachments, deleted = 0, fontSize = excluded.fontSize,
                    archived = excluded.archived, icon = excluded.icon, favorite = excluded.favorite`)
        .run(user, nid, rev, Number(n.updated), String(n.title || '').slice(0, 2000),
             String(n.html || ''), n.folder == null ? null : String(n.folder).slice(0, 128),
             JSON.stringify(Array.isArray(n.attachments) ? n.attachments : []), fs_, arch, icn, fav);
      return json(res, 200, { ok: true, rev });
    }

    if (req.method === 'PUT' && u.pathname === '/folder') {
      const body = await readBody(req, 65536);
      const f = JSON.parse(body);
      for (const k of ['id', 'name', 'updated']) if (!(k in f)) return json(res, 400, { ok: false, error: 'missing ' + k });
      const fid = String(f.id).slice(0, 128), fname = String(f.name).slice(0, 200);
      const fparent = f.parent == null || f.parent === '' ? null : String(f.parent).slice(0, 128);
      const ffav = f.favorite ? 1 : 0;
      // idempotent: a PUT that changes nothing a client can see (name/parent/favorite,
      // live) keeps the row's rev. Without this every re-PUT of an unchanged folder
      // (pre-engine tabs re-push every folder they pulled, 2026-09-23 40-folder burst)
      // bumped 40 revs, which every other client then pulled.
      const cur = db.prepare('SELECT rev, name, parent, deleted, favorite FROM folders WHERE user = ? AND id = ?').get(user, fid);
      if (cur && !cur.deleted && cur.name === fname && (cur.parent || null) === fparent && (cur.favorite ? 1 : 0) === ffav) {
        return json(res, 200, { ok: true, rev: cur.rev });
      }
      const rev = nextRev();
      db.prepare(`INSERT INTO folders (user, id, rev, updated, name, parent, deleted, favorite)
                  VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                  ON CONFLICT (user, id) DO UPDATE SET
                    rev = excluded.rev, updated = excluded.updated, name = excluded.name,
                    parent = excluded.parent, deleted = 0, favorite = excluded.favorite`)
        .run(user, fid, rev, Number(f.updated), fname, fparent, ffav);
      return json(res, 200, { ok: true, rev });
    }

    if (req.method === 'DELETE' && u.pathname === '/folder') {
      const id = String(u.searchParams.get('id') || '').slice(0, 128);
      if (!id) return json(res, 400, { ok: false, error: 'missing id' });
      const row = db.prepare('SELECT rev, deleted FROM folders WHERE user = ? AND id = ?').get(user, id);
      if (!row) return json(res, 200, { ok: true, rev: currentRev() });   // never synced: nothing to tombstone
      if (row.deleted) return json(res, 200, { ok: true, rev: row.rev });  // idempotent
      const rev = nextRev();
      db.prepare('UPDATE folders SET deleted = 1, rev = ? WHERE user = ? AND id = ?').run(rev, user, id);
      return json(res, 200, { ok: true, rev });
    }

    if (req.method === 'DELETE' && u.pathname === '/note') {
      const id = String(u.searchParams.get('id') || '').slice(0, 128);
      if (!id) return json(res, 400, { ok: false, error: 'missing id' });
      if (u.searchParams.has('baseRev')) {
        const raw = u.searchParams.get('baseRev');
        // NaN used to slip past the edit-beats-delete guard and delete unconditionally
        if (!isRev(raw)) return json(res, 400, { ok: false, error: 'bad baseRev' });
        const baseRev = Number(raw);
        const row = noteRow(user, id);
        if (!row) return json(res, 200, { ok: true, rev: currentRev() });
        if (row.deleted) return json(res, 200, { ok: true, rev: row.rev });           // idempotent
        if (row.rev > baseRev) return json(res, 409, { ok: false, conflict: true, note: row });  // edit beats delete
      }
      const rev = nextRev();
      db.prepare('UPDATE notes SET deleted = 1, rev = ? WHERE user = ? AND id = ?').run(rev, user, id);
      return json(res, 200, { ok: true, rev });
    }

    if (req.method === 'POST' && u.pathname === '/att/ticket') {
      if (!TICKET_SECRET) return json(res, 503, { ok: false, error: 'tickets not configured' });
      return json(res, 200, Object.assign({ ok: true }, makeTicket(user)));
    }

    if (u.pathname === '/gate/code') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { ok: false, error: 'method not allowed' }); }
      if (!GATE_RAW || GATE_USERS.length === 0) return json(res, 503, { ok: false, error: 'gate codes not configured' });
      if (!GATE_USERS.includes(user)) return json(res, 403, { ok: false, error: 'not allowed' });
      // the work copy must never be able to show the code it is meant to be gated by
      if (GATE_REFUSE_ORIGINS.includes(req.headers.origin || ''))
        return json(res, 403, { ok: false, error: 'not from the work copy' });
      const t = Date.now(), h = gateHits.get(user);
      if (h && t - h.at < 60000) { if (++h.n > GATE_RATE) return json(res, 429, { ok: false, error: 'too many requests' }); }
      else gateHits.set(user, { at: t, n: 1 });
      const now = nowS(), step = Math.floor(now / GATE_STEP);
      console.log(new Date().toISOString(), 'gate-code user=' + user + ' step=' + step);   // never the code
      return json(res, 200, { ok: true, code: totp(GATE_RAW, step), step: GATE_STEP, periodEnds: (step + 1) * GATE_STEP, now });
    }

    if (req.method === 'GET' && u.pathname === '/atts/manifest') {
      const dirKey = userDirKey(user);
      const dir = attDir(user);
      let names = [];
      try { names = readdirSync(dir); } catch (e) { /* no blobs yet */ }
      const get = db.prepare('SELECT size, mtime, sha256 FROM blob_hash WHERE user = ? AND file = ?');
      const files = [];
      for (const f of names) {
        if (f.startsWith('.')) continue;   // in-flight .tmp- uploads
        let st;
        try { st = statSync(path.join(dir, f)); } catch (e) { continue; }
        if (!st.isFile()) continue;
        const h = get.get(dirKey, f);
        const fresh = h && h.size === st.size && h.mtime === mtimeKey(st);
        if (!fresh) enqueueHash(dirKey, f);
        files.push({ file: f, size: st.size, mtime: mtimeKey(st), sha256: fresh ? h.sha256 : null });
      }
      return json(res, 200, { ok: true, files });
    }

    if (u.pathname === '/att' || u.pathname === '/att/status') {
      const id = String(u.searchParams.get('id') || '');
      const name = String(u.searchParams.get('name') || 'file');
      if (!ATT_ID_RE.test(id)) return json(res, 400, { ok: false, error: 'bad id' });
      const file = id + '__' + safeName(name);
      const finalPath = path.join(attDir(user), file);
      const partPath = path.join(partDir(user), file + '.part');

      if ((req.method === 'GET' || req.method === 'HEAD') && u.pathname === '/att') {
        return serveAtt(req, res, finalPath, req.method === 'HEAD');
      }

      if (req.method === 'GET' && u.pathname === '/att/status') {
        const size = fileSize(finalPath);
        const partial = fileSize(partPath);
        return json(res, 200, { ok: true, exists: size >= 0, size: size >= 0 ? size : null, partial: partial > 0 ? partial : 0 });
      }

      if (req.method === 'PUT' && u.pathname === '/att' && u.searchParams.has('offset')) {
        /* resumable chunk. The .part file's own size IS the server offset;
         * a mismatched offset gets 409 {offset} so the client can resume. */
        const offset = Number(u.searchParams.get('offset'));
        const total = Number(u.searchParams.get('total'));
        if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(total) || total < 1)
          return json(res, 400, { ok: false, error: 'bad offset/total' });
        if (total > ATT_TOTAL_CAP) return json(res, 413, { ok: false, error: 'attachment too large' });
        const cl = Number(req.headers['content-length'] || 0);
        if (cl > ATT_CHUNK_CAP) return json(res, 413, { ok: false, error: 'chunk too large' });
        mkdirSync(partDir(user), { recursive: true });
        const cur = Math.max(0, fileSize(partPath));
        if (offset !== cur) return json(res, 409, { ok: false, error: 'offset mismatch', offset: cur });
        const buf = await readBodyBuf(req, ATT_CHUNK_CAP);
        if (buf === null) { res.on('finish', () => req.destroy()); return json(res, 413, { ok: false, error: 'chunk too large' }); }
        if (offset + buf.length > total) return json(res, 400, { ok: false, error: 'chunk runs past total' });
        // re-check after the await: another request may have appended meanwhile
        const cur2 = Math.max(0, fileSize(partPath));
        if (cur2 !== offset) return json(res, 409, { ok: false, error: 'offset mismatch', offset: cur2 });
        appendFileSync(partPath, buf);
        const now = offset + buf.length;
        if (now < total) return json(res, 200, { ok: true, offset: now, total });
        const sha = await hashFile(partPath);
        const want = String(u.searchParams.get('sha256') || '').toLowerCase();
        if (want && want !== sha) {
          try { unlinkSync(partPath); } catch (e) {}
          return json(res, 422, { ok: false, error: 'sha256 mismatch', sha256: sha, offset: 0 });
        }
        mkdirSync(attDir(user), { recursive: true });
        renameSync(partPath, finalPath);
        try { recordHash(userDirKey(user), file, statSync(finalPath), sha); } catch (e) {}
        return json(res, 200, { ok: true, rev: nextRev(), sha256: sha });
      }

      if (req.method === 'PUT' && u.pathname === '/att') {
        // legacy single-shot upload, now atomic: temp file + rename
        const cl = Number(req.headers['content-length'] || 0);
        if (cl > ATT_CAP) return json(res, 413, { ok: false, error: 'attachment too large' });
        const dir = attDir(user);
        mkdirSync(dir, { recursive: true });
        const tmp = path.join(dir, '.tmp-' + randomBytes(8).toString('hex'));
        const got = await receiveToFile(req, tmp, ATT_CAP);
        if (got.err === 'cap') { res.on('finish', () => req.destroy()); return json(res, 413, { ok: false, error: 'attachment too large' }); }
        if (got.err) return json(res, 400, { ok: false, error: 'upload ' + got.err });
        renameSync(tmp, finalPath);
        enqueueHash(userDirKey(user), file);
        return json(res, 200, { ok: true, rev: nextRev() });
      }
    }

    /* ---- AI-cleanup photo banner: page -> representative image bytes ----
     * The browser cannot read og:image cross-origin and the web host relay
     * is fixed-upstream by design, so the service does the hop: it takes a
     * PAGE url (never a direct image url), pulls the page, picks its
     * representative image from the usual meta tags, and streams the image
     * bytes back. Authenticated + tailnet-only: the same trust boundary as
     * PUT /att, which already accepts arbitrary bytes from this caller. No
     * disk writes — the client decides whether to keep the image and uploads
     * it through the normal /att path. */
    if (req.method === 'GET' && u.pathname === '/fetchimg') {
      const page = String(u.searchParams.get('page') || '');
      let parsed;
      try { parsed = new URL(page); } catch (e) { return json(res, 400, { ok: false, error: 'bad page url' }); }
      if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname)
        return json(res, 400, { ok: false, error: 'page must be an http(s) url' });
      // fetchCapped resolves + vets every hop (request url, each redirect) and pins the
      // vetted IP for the connect, so a private target is refused at the socket
      const pg = await fetchCapped(parsed.href, 3 * 1048576, 20000);
      if (pg.private) return json(res, 400, { ok: false, error: 'private host refused' });
      if (pg.err) return json(res, 502, { ok: false, error: 'page ' + pg.err });
      const img = pickPageImage(pg.buf.toString('latin1'), parsed.href);
      if (!img) return json(res, 404, { ok: false, error: 'page has no representative image' });
      // the page's declared image can itself aim at internal space; same per-hop vetting
      const im = await fetchCapped(img, ATT_CAP, 20000);
      if (im.private) return json(res, 400, { ok: false, error: 'private host refused (image url)' });
      if (im.err) return json(res, 502, { ok: false, error: 'image ' + im.err });
      let type = im.type;
      if (!/^image\//i.test(type || '')) type = sniffImageType(im.buf);
      if (!type) return json(res, 415, { ok: false, error: 'not an image — page pointed at "' + (im.type || 'unknown content type') + '"' });
      res.writeHead(200, Object.assign({
        'Content-Type': type,
        'Content-Length': im.buf.length,
        'Cache-Control': 'no-store',
        'X-Noet-Final-Url': (im.finalUrl || img).slice(0, 500),
        'X-Noet-Page-Image': img.slice(0, 500)
      }, corsHeaders(req)));
      return res.end(im.buf);
    }

    return json(res, 404, { ok: false, error: 'unknown route' });
  } catch (e) {
    console.error(new Date().toISOString(), req.method, req.url, e.message);
    if (!res.headersSent) json(res, 500, { ok: false, error: 'internal' });
  }
});

function readBody(req, cap) {
  return new Promise((res, rej) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > cap) rej(new Error('too large')); });
    req.on('end', () => res(b));
    req.on('error', rej);
  });
}
function readBodyBuf(req, cap) {
  return new Promise((res) => {
    const chunks = [];
    let total = 0;
    // over the cap: stop buffering and resolve null, but DON'T reset the socket here —
    // the caller must be able to answer 413 first (then drop the connection)
    let over = false;
    req.on('data', (c) => { if (over) return; total += c.length; if (total > cap) { over = true; chunks.length = 0; res(null); } else chunks.push(c); });
    req.on('end', () => res(Buffer.concat(chunks)));
    req.on('error', () => res(null));
  });
}

/* ---------- /fetchimg helpers (page -> og:image -> bytes) ---------- */

/* private/loopback/link-local host refusal for /fetchimg targets. Covers
 * IPv4 literals in every dress — plain, [::ffff:a.b.c.d], and the hex
 * ::ffff:7f00:1 form — plus IPv6 loopback/link-local/ULA. DNS names are
 * resolved by vetHost() below (every address must be public) and the vetted
 * IP is pinned for the connect, so rebinding between check and connect
 * cannot bypass it. Runs on the request URL, every redirect hop, and the
 * page-declared image URL. */
/* Test-only: lets the suites point /fetchimg at a loopback page. Honoured ONLY under NODE_ENV=test,
 * like NOET_TEST_TOKENS; the deploy script refuses every *_TEST_* name in the prod env. */
const TEST_ALLOW_PRIVATE_FETCH = process.env.NODE_ENV === 'test' && envVar('TEST_ALLOW_PRIVATE_FETCH') === '1';
function privateHost(hostname) {
  if (TEST_ALLOW_PRIVATE_FETCH) return false;
  const h = String(hostname || '').toLowerCase().replace(/^\[+|\]+$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal')) return true;
  if (h.includes(':')) {
    // IPv6 literal: loopback, unspecified, link-local (fe80::/10), ULA
    // (fc00::/7 — always colon-y literals, so no DNS-name false hits)
    if (h === '::' || h === '::1' || h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb') ||
        h.startsWith('fc') || h.startsWith('fd')) return true;
    // IPv4-mapped: reject the prefix outright, then test any dotted-quad
    // tail (::ffff:127.0.0.1 and friends)
    if (h.startsWith('::ffff:')) return true;
    const tail = h.split(':').pop();
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(tail)) return v4Private(tail);
  }
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(h) ? v4Private(h) : false;
}
function v4Private(v4) {
  const p = v4.split('.').map(Number);
  if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;   // CGNAT
  return false;
}

/* Test-only seams (NODE_ENV=test): NOET_TEST_DNS = JSON {name: ip} stands in for DNS;
 * NOET_TEST_FETCH_ALLOW_HOSTS = comma list of names exempt from the private check (so a
 * loopback "public" origin can redirect to a name that must be refused). */
const TEST_ENV = process.env.NODE_ENV === 'test';
const TEST_DNS = TEST_ENV ? JSON.parse(envVar('TEST_DNS') || '{}') : {};
const TEST_ALLOW_HOSTS = TEST_ENV ? String(envVar('TEST_FETCH_ALLOW_HOSTS') || '').split(',').filter(Boolean) : [];

/* resolve a hostname and vet EVERY address; returns { addr, family } to pin, or { private: true } */
async function vetHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[+|\]+$/g, '');
  const exempt = TEST_ALLOW_PRIVATE_FETCH || TEST_ALLOW_HOSTS.includes(h);
  if (net.isIP(h)) return exempt || !privateHost(h) ? { addr: h, family: net.isIP(h) } : { private: true };
  if (!exempt && privateHost(h)) return { private: true };
  let addrs;
  if (TEST_DNS[h]) addrs = [{ address: TEST_DNS[h], family: net.isIP(TEST_DNS[h]) }];
  else addrs = await dnsLookup(h, { all: true, verbatim: true });
  if (!addrs.length) throw new Error('no address for ' + h);
  if (!exempt && addrs.some((a) => privateHost(a.address))) return { private: true };
  return { addr: addrs[0].address, family: addrs[0].family };
}

/* capped, deadline-bounded fetch. Redirects are followed by hand (max 5) and every hop is
 * resolved, vetted and connected to the vetted IP (Host/SNI keep the name). Never throws;
 * returns { err, private? } or { buf, type, finalUrl } so route code has one error shape */
async function fetchCapped(urlStr, cap, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  try {
    let cur = urlStr;
    for (let hop = 0; hop <= 5; hop++) {
      const u = new URL(cur);
      if (!/^https?:$/.test(u.protocol)) return { err: 'bad redirect scheme' };
      const v = await vetHost(u.hostname);
      if (v.private) return { err: 'private host refused', private: true };
      const r = await pinnedGet(u, v, deadline - Date.now());
      if (r.status >= 300 && r.status < 400 && r.headers.location) {
        r.res.resume();
        cur = new URL(r.headers.location, u).href;
        continue;
      }
      if (r.status < 200 || r.status >= 300) { r.res.resume(); return { err: 'HTTP ' + r.status }; }
      const cl = Number(r.headers['content-length'] || 0);
      const enc = String(r.headers['content-encoding'] || '').toLowerCase();
      if (!enc && cl && cl > cap) { r.res.resume(); return { err: 'too large (' + cl + ' bytes)' }; }
      let stream = r.res;
      if (enc === 'gzip') stream = r.res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = r.res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = r.res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      let total = 0;
      for await (const c of stream) {
        total += c.length;
        if (total > cap) { r.res.destroy(); return { err: 'too large (stream exceeded cap)' }; }
        chunks.push(c);
      }
      return { buf: Buffer.concat(chunks), type: String(r.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), finalUrl: u.href };
    }
    return { err: 'too many redirects' };
  } catch (e) {
    return { err: e && (e.name === 'TimeoutError' || e.name === 'AbortError' || e.code === 'ABORT_ERR') ? 'timed out' : e.message };
  }
}

/* one GET with the connect pinned to the vetted address; resolves at response headers */
function pinnedGet(u, v, msLeft) {
  return new Promise((resolve, reject) => {
    if (msLeft <= 0) return reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || undefined,
      path: u.pathname + u.search, method: 'GET', agent: false,
      servername: net.isIP(u.hostname.replace(/^\[|\]$/g, '')) ? undefined : u.hostname,
      // pin: whatever the name would resolve to later, the socket goes to the vetted IP
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address: v.addr, family: v.family }]) : cb(null, v.addr, v.family)),
      signal: AbortSignal.timeout(msLeft),
      /* a realistic browser fingerprint: several store CDNs (Cloudflare-fronted
       * among them) 403 the bare "compatible" UA shape outright */
      headers: {
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        'accept-encoding': 'gzip, deflate, br'
      }
    }, (res) => resolve({ status: res.statusCode, headers: res.headers, res }));
    req.on('error', reject);
    req.end();
  });
}

/* first representative image a page declares: og:image (secure_url/url/plain,
 * in that order), twitter:image, itemprop image, <link rel=image_src>.
 * Returns an ABSOLUTE url or null. Meta attr order varies by site, so each
 * <meta> tag is parsed as a whole rather than by a single combined regex. */
function pickPageImage(htmlText, pageUrl) {
  const cands = [];
  const metas = htmlText.match(/<meta\b[^>]*>/gi) || [];
  for (const m of metas) {
    const prop = (/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i.exec(m) || [])[1] || '';
    const content = (/\bcontent\s*=\s*["']([^"']*)["']/i.exec(m) || [])[1] || '';
    const key = prop.toLowerCase().trim();
    if (!content) continue;
    const rank = { 'og:image:secure_url': 0, 'og:image:url': 1, 'og:image': 2, 'twitter:image': 3, 'twitter:image:src': 3, 'image': 4 }[key];
    if (rank !== undefined) cands.push([rank, content]);
  }
  const link = /<link\b[^>]*rel\s*=\s*["']image_src["'][^>]*>/i.exec(htmlText) ||
               /<link\b[^>]*href\s*=\s*["'][^"']+["'][^>]*rel\s*=\s*["']image_src["']/i.exec(htmlText);
  if (link) {
    const href = (/\bhref\s*=\s*["']([^"']+)["']/i.exec(link[0]) || [])[1];
    if (href) cands.push([99, href]);
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a[0] - b[0]);
  try { return new URL(cands[0][1], pageUrl).href; } catch (e) { return null; }
}

/* magic-byte image sniff for servers that answer without a usable type —
 * mirrors the MCP add_attachment sniffer (the service is self-contained
 * by design; the two stay in lockstep or attachments render as links) */
function sniffImageType(b) {
  if (!b || b.length < 12) return '';
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.slice(0, 200).toString('latin1').replace(/^\s+|[\s\S]*?<\?xml[^>]*\?>\s*/g, '').startsWith('<svg')) return 'image/svg+xml';
  return '';
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(new Date().toISOString(), 'noet-notes listening on 127.0.0.1:' + PORT);
  setImmediate(scanAllBlobsForHashing);
});
