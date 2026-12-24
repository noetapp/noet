/* source-app/sw.js owns only the caches whose name starts with its prefix (plan Phase 2, caveat 3).
 * The origin is shared with the other apps on noet.online; "delete every cache that is not mine" wiped their offline copies. The worker is
 * run in a vm with a fake CacheStorage, so nothing here depends on a browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../service/helpers.mjs';

const SRC = readFileSync(path.join(ROOT, 'source-app', 'sw.js'), 'utf8');

function boot(existing) {
  const listeners = {}, deleted = [], matched = [];
  const caches = {
    keys: async () => existing.slice(),
    delete: async (k) => { deleted.push(k); return true; },
    open: async () => ({ addAll: async () => {}, put: async () => {} }),
    match: async (req, opts) => { matched.push(opts || null); return undefined; }
  };
  const self = { addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim: async () => {} }, location: { origin: 'https://noet.online' } };
  vm.runInNewContext(SRC, { self, caches, URL, Promise, fetch: async () => { throw new Error('offline'); } });
  return { listeners, deleted, matched };
}

test('activate: deletes only older noet-* caches; other apps\' stay', async () => {
  const w = boot(['noet-20261101-0900-aaaaaaa', 'noet-2026-09-13-auto1', 'otherapp-20261001-0900-bbbbbbb', 'other-app-v3', 'workbox-precache', 'unrelated-cache']);
  let p;
  w.listeners.activate({ waitUntil: (x) => { p = x; } });
  await p;
  assert.deepEqual(w.deleted.sort(), ['noet-20261101-0900-aaaaaaa']);
});

test('activate: with nothing of its own to delete it deletes nothing', async () => {
  const w = boot(['noet-2026-09-13-auto1', 'otherapp-x', 'someone-else']);
  let p;
  w.listeners.activate({ waitUntil: (x) => { p = x; } });
  await p;
  assert.deepEqual(w.deleted, []);
});

test('offline fallback reads only this worker\'s own cache, never another app\'s', async () => {
  const w = boot([]);
  let resp;
  w.listeners.fetch({ request: { method: 'GET', mode: 'navigate', url: 'https://notes.example.com/app/Notes.dc.html' }, respondWith: (x) => { resp = x; } });
  await resp.catch(() => {});
  assert.ok(w.matched.length >= 1, 'the fallback looked in the cache');
  for (const o of w.matched) assert.equal(o && o.cacheName, 'noet-2026-09-13-auto1', 'caches.match must be scoped to the worker\'s own cache');
});
