/* Track B (the design notes): the web client in work profiles.
 * source-app/noet-extras.js runs in a vm with a deep-stub DOM; the pieces under test are real:
 * Cloud.init, StoreBoot (via boot()), the sync transport, loadLib, md2html. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = (f) => readFileSync(path.join(ROOT, 'source-app', f), 'utf8');
const require = createRequire(import.meta.url);

const stub = (own = {}) => new Proxy(function () {}, {
  get: (t, k) => (k in own ? own[k] :k === 'then' || k === Symbol.iterator ? undefined : k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : stub()),
  apply: () => stub(), construct: () => stub(), set: () => true
});

function load({ cfg, hostname = 'localhost', port = '4321', ls = {}, session = { ok: true, token: 'LOCALTOK' }, html = [] }) {
  const calls = { fetch: [], boot: [], scripts: [] };
  const store = new Map(Object.entries(ls));
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const origin = 'http://' + hostname + ':' + port;
  const fetch = async (url, init) => {
    calls.fetch.push({ url: String(url), init: init || {} });
    if (/local-session/.test(url)) {
      if (!session) throw new Error('connection refused');
      return { ok: true, status: 200, json: async () => session };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, notes: [], folders: [], rev: 0 }) };
  };
  const document = stub({
    readyState: 'complete',
    createElement: (tag) => { if (tag === 'script') { const el = {}; calls.scripts.push(el); return el; } return stub({ insertAdjacentHTML: (w, h) => html.push(String(h)) }); }
  });
  const window = { __NOET_SYNC_CONFIG: cfg, location: { hostname, origin, protocol: 'http:', pathname: '/', hash: '', port }, localStorage, fetch,
    __noetPlatform: { web: { mode: 'idb', boot: async (o) => { calls.boot.push(JSON.parse(JSON.stringify(o))); }, readOnly: false }, syncMeta: stub() } };
  for (const k of ['addEventListener', 'removeEventListener', 'matchMedia', 'getComputedStyle', 'requestAnimationFrame', 'dispatchEvent']) window[k] = () => stub();
  window.window = window;
  const ctx = vm.createContext(Object.assign(Object.create(null), {
    window, document, localStorage, fetch, location: window.location, navigator: stub(), console, setTimeout: (f, ms) => (ms <= 100 ? setTimeout(f, ms) : 0), clearTimeout() {}, setInterval: () => 0,
    clearInterval() {}, URL, Promise, Date, JSON, Math, Map, Set, Blob: function () {}, TextEncoder, TextDecoder, Intl, atob, btoa, encodeURIComponent, decodeURIComponent
  }));
  vm.runInContext(SRC('noet-extras.js'), ctx, { filename: 'noet-extras.js' });
  return { X: window.__noetExtras, calls, window, store };
}
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

const AGENTS = { profile: 'work-agents', serviceUrl: 'http://localhost:4321/api', localSession: 'http://localhost:4321/api/local-session', pollMs: 2000 };

test('work-agents: sync points at same-origin /api and the token comes from /api/local-session', async () => {
  const { X, calls } = load({ cfg: AGENTS });
  await settle();
  const ls = calls.fetch.filter((c) => /local-session/.test(c.url));
  assert.equal(ls.length, 1);
  assert.equal(ls[0].url, 'http://localhost:4321/api/local-session');
  assert.equal(X.Cloud.token(), 'LOCALTOK');
  assert.equal(X.Cloud.svc(), 'http://localhost:4321/api');
  const r = await X.Cloud.transport()('GET', '/sync?since=0');
  assert.equal(r.status, 200);
  const sync = calls.fetch.find((c) => /\/sync\?since=0/.test(c.url));
  assert.equal(sync.url, 'http://localhost:4321/api/sync?since=0');
  assert.equal(sync.init.headers.Authorization, 'Bearer LOCALTOK');
  assert.equal(sync.init.headers['X-Noet-Client'], 'web');
  assert.equal(X.Cloud.deviceName(), 'web · this Mac');
});

test('work-agents: sync defaults on, an explicit pause is respected, a dead service is a visible error', async () => {
  const a = load({ cfg: AGENTS });
  await settle();
  assert.equal(a.store.get('noet.cloud.on'), '1');
  const b = load({ cfg: AGENTS, ls: { 'noet.cloud.on': '' } });
  await settle();
  assert.equal(b.store.get('noet.cloud.on'), '');
  const c = load({ cfg: AGENTS, session: null });
  await settle();
  assert.equal(c.X.Cloud.session, null);
  assert.equal(c.X.Cloud.state, 'err');
  assert.match(c.X.Cloud.err, /Local noet service did not answer/);
  assert.equal(c.X.Cloud.settled, true);
});

test('work profiles: StoreBoot passes signedIn:false even with a local token (store-move guard)', async () => {
  // a legacy key makes StoreBoot wait for the session answer, so by then Cloud.session is the local token
  const w = load({ cfg: AGENTS, ls: { 'catnotes.v1': '[]' } });
  await settle();
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(w.X.Cloud.session, 'the local token makes Cloud.session truthy');
  assert.deepEqual(w.calls.boot, [{ signedIn: false, keepLegacy: true, freshMeta: true }]);
  const l = load({ cfg: { profile: 'work-browser' }, ls: { 'catnotes.v1': '[]' } });
  await settle();
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(l.calls.boot, [{ signedIn: false, keepLegacy: true, freshMeta: true }]);
});

test('home control: no profile + a session still boots signedIn:true, and makes no local-session call', async () => {
  const h = load({ cfg: { testToken: 'T', serviceUrl: 'http://127.0.0.1:9' }, ls: { 'catnotes.v1': '[]' } });
  await settle();
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(h.X.Cloud.session);
  assert.deepEqual(h.calls.boot, [{ signedIn: true, keepLegacy: false, freshMeta: false }]);
  assert.equal(h.calls.fetch.filter((c) => /local-session/.test(c.url)).length, 0);
});

test('work-browser: no service call, no session, settled', async () => {
  const { X, calls } = load({ cfg: { profile: 'work-browser' } });
  await settle();
  assert.equal(X.Cloud.session, null);
  assert.equal(X.Cloud.settled, true);
  assert.equal(calls.fetch.length, 0);
});

test('work profiles: no favicon image, Office libraries load same-origin only; home unchanged', () => {
  const md = '[docs](https://example.com/x) ![site](favicon://example.org)';
  const cdn = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
  const w = load({ cfg: AGENTS });
  const html = w.X.AI.md2html(md);
  assert.ok(!/google\.com|s2\/favicons/.test(html), html);
  assert.match(html, /example/i);
  w.X.loadLib(cdn, () => 1).catch(() => {});
  assert.equal(w.calls.scripts.at(-1).src, './jszip.min.js');
  const h = load({ cfg: { testToken: 'T' } });
  assert.match(h.X.AI.md2html(md), /google\.com\/s2\/favicons/);
  h.X.loadLib(cdn, () => 1).catch(() => {});
  assert.equal(h.calls.scripts.at(-1).src, cdn);
});

test('work profiles: AI cleanup (proxy route included) is left as today, not hidden or forced', () => {
  const p = load({ cfg: AGENTS, ls: { 'noet.ai.route': 'proxy' } });
  assert.equal(p.X.AI.route(), 'proxy');
  assert.equal(p.X.AI.directAllowed(), true);
  const d = load({ cfg: AGENTS, ls: { 'noet.ai.route': 'direct' } });
  assert.equal(d.X.AI.route(), 'direct');
});

test('AI relay comes from sync config only: none = no proxy route (direct by default, clear error on proxy)', async () => {
  const none = load({ cfg: AGENTS });
  assert.equal(none.X.AI.relayUrl(), null);
  assert.equal(none.X.AI.relayHost(), '');
  assert.equal(none.X.AI.route(), 'direct');
  await assert.rejects(none.X.AI.relay('chat', 'k', {}, 'https://api.example/v1'), /No AI relay configured/);
  const relay = 'https://relay.example/app/ai-proxy.php';
  const set = load({ cfg: { ...AGENTS, aiRelayUrl: relay } });
  assert.equal(set.X.AI.relayUrl(), relay);
  assert.equal(set.X.AI.relayHost(), 'relay.example');
  assert.equal(set.X.AI.route(), 'proxy');
});

test('work copy (workCopy in sync config): proxy route only, whatever was stored; the relay host is named', () => {
  const w = load({ cfg: { workCopy: true, workCopyHost: 'work.example.com', aiRelayUrl: 'https://work.example.com/app/ai-proxy.php' }, ls: { 'noet.ai.route': 'direct' } });
  assert.equal(w.X.AI.directAllowed(), false);
  assert.equal(w.X.AI.route(), 'proxy');
  assert.equal(w.X.AI.relayHost(), 'work.example.com');
});

test('sw.js never handles same-origin /api/*; other same-origin GETs still do', () => {
  const listeners = {};
  const self = { addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim: async () => {} }, location: { origin: 'http://localhost:4321' } };
  vm.runInNewContext(SRC('sw.js'), { self, caches: { keys: async () => [], match: async () => undefined, open: async () => ({ addAll: async () => {}, put: async () => {} }) }, URL, Promise, fetch: async () => { throw new Error('offline'); } });
  const ask = (u) => { let handled = false; listeners.fetch({ request: { method: 'GET', url: u, mode: 'cors' }, respondWith: () => { handled = true; } }); return handled; };
  assert.equal(ask('http://localhost:4321/api/sync?since=0'), false);
  assert.equal(ask('http://localhost:4321/api/local-session'), false);
  assert.equal(ask('http://localhost:4321/noet-extras.js'), true);
});

test('linkFor: a work profile on loopback http links to the local copy; without a profile nothing changes', () => {
  const OL = require(path.join(ROOT, 'source-app', 'noet-openlink.js'));
  const APP = 'https://homeserver.example-tailnet.ts.net:5553';
  const HOMESERVER = APP + '/#note=n1';
  const loc = { protocol: 'http:', hostname: 'localhost', origin: 'http://localhost:4321' };
  assert.equal(OL.linkFor('n1', loc, 'work-agents'), 'http://localhost:4321/#note=n1');
  assert.equal(OL.linkFor('n1', loc, 'work-browser'), 'http://localhost:4321/#note=n1');
  assert.equal(OL.linkFor('n1', loc, undefined, APP), HOMESERVER);
  assert.equal(OL.linkFor('n1', { protocol: 'http:', hostname: 'evil.example', origin: 'http://evil.example' }, 'work-agents', APP), HOMESERVER);
});

test('bundle-files.txt ships the offline Office preview libraries, unstamped', () => {
  const lines = SRC('bundle-files.txt').split('\n');
  for (const f of ['jszip.min.js', 'docx-preview.min.js', 'xlsx.full.min.js', 'pptx-preview.umd.min.js']) assert.ok(lines.includes(f), f);
});

test('work-agents sync card does not claim "Nothing leaves this computer"; it names AI cleanup and clipboard sync', async () => {
  const html = [];
  const { X, window } = load({ cfg: AGENTS, html });
  await settle();
  window.NoetSyncEngine = { statusLine: () => ({ text: 'ok', cls: '' }) };
  X.UI.panel('sync');
  const all = html.join('\n');
  assert.match(all, /Syncing with this Mac's local noet service/);
  assert.doesNotMatch(all, /Nothing leaves this computer/);
  assert.match(all, /Your notes only leave this computer if you turn on AI cleanup or clipboard sync\./);
});
