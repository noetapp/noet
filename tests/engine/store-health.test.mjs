/* Silent-failure fix (NOET_STORAGE_REDESIGN "Must-fix regardless", 2026-09-25).
 * iPad Safari (~5 MB localStorage) threw QuotaExceededError on every persist while the
 * cloud line said "Syncing — up to date" and the engine retried forever. Pins:
 *   - the compressed write frees the plain copy to fit, and never leaves zero copies;
 *   - a store error / non-empty outbox / no completed pull is never "up to date";
 *   - quota errors are described in plain words;
 *   - retries back off, cap, and STOP after MAX_FAILURES until an explicit kick.
 * Pure: no service needed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../../source-app/noet-sync-engine.js');

/* localStorage with a byte cap (chars, like WebKit's accounting); throws the real DOMException shape */
function quotaStorage(cap) {
  const m = new Map();
  const used = () => { let n = 0; for (const [k, v] of m) n += k.length + v.length; return n; };
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    removeItem: (k) => { m.delete(k); },
    setItem(k, v) {
      v = String(v);
      const prev = m.has(k) ? k.length + m.get(k).length : 0;
      if (used() - prev + k.length + v.length > cap) {
        const e = new Error("The quota has been exceeded."); e.name = 'QuotaExceededError'; e.code = 22; throw e;
      }
      m.set(k, v);
    }
  };
}

test('compressed write frees the stale plain copy when both do not fit', () => {
  const ls = quotaStorage(1000);
  ls.setItem('catnotes.v1', 'x'.repeat(700));          // old plain copy holds most of the quota
  E.writeCompressed(ls, 'catnotes.v1', 'Z1' + 'y'.repeat(500));
  assert.equal(ls.getItem('catnotes.v1'), null);
  assert.equal(ls.getItem('catnotes.v1z'), 'Z1' + 'y'.repeat(500));
});

test('compressed write that cannot fit even alone keeps the plain copy (never zero copies) and throws', () => {
  const ls = quotaStorage(1000);
  ls.setItem('catnotes.v1', 'x'.repeat(700));
  assert.throws(() => E.writeCompressed(ls, 'catnotes.v1', 'Z1' + 'y'.repeat(2000)), (e) => e.name === 'QuotaExceededError');
  assert.equal(ls.getItem('catnotes.v1'), 'x'.repeat(700));
  assert.equal(ls.getItem('catnotes.v1z'), null);
});

test('quota errors are described in plain words', () => {
  const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError';
  assert.equal(E.isQuotaError(e), true);
  assert.match(E.describeStoreError(e), /out of storage for noet — changes are not being saved locally/);
  assert.equal(E.isQuotaError(new Error('HTTP 500')), false);
});

test('a failed local store write is never reported "up to date"', () => {
  const green = { state: 'ok', err: '', gaveUp: false, lastOk: 123, outbox: 0 };
  assert.equal(E.statusLine(green), 'up to date');
  const line = E.statusLine(Object.assign({}, green, { storeErr: E.describeStoreError({ name: 'QuotaExceededError' }) }));
  assert.notEqual(line, 'up to date');
  assert.match(line, /^error: This browser is out of storage/);
});

test('"up to date" also needs a completed pull and an empty outbox', () => {
  const green = { state: 'ok', err: '', gaveUp: false, lastOk: 123, outbox: 0 };
  assert.notEqual(E.statusLine(Object.assign({}, green, { lastOk: 0 })), 'up to date');
  assert.equal(E.statusLine(Object.assign({}, green, { outbox: 2 })), '2 changes waiting to upload');
  assert.equal(E.statusLine(Object.assign({}, green, { state: 'syncing' })), 'syncing…');
});

/* fake timers: record every scheduled delay, fire them by hand */
function fakeTimers() {
  let id = 0; const q = new Map(); const delays = [];
  return {
    delays, q,
    setTimeout(f, ms) { id++; q.set(id, f); delays.push(ms); return id; },
    clearTimeout(h) { q.delete(h); },
    setInterval(f) { id++; this.poll = f; return id; },
    clearInterval() { this.poll = null; },
    async fireAll() { const fs = Array.from(q.values()); q.clear(); for (const f of fs) f(); }
  };
}
const flush = () => new Promise((r) => setImmediate(r));

function failingEngine(T, calls) {
  const store = { readState: async () => ({ notes: [], folders: [] }), readMeta: async () => null, commit: async () => {} };
  return E.create({
    store, timers: T, random: () => 0.5,   // jitter factor 1.0: delays are exact
    transport: async () => { calls.n++; const e = new Error('QuotaExceededError: The quota has been exceeded.'); throw e; }
  });
}

test('giving up also disarms a local edit armed just before the last failure', async () => {
  // iOS sim, phase 8: a debounce armed by an edit fired after the 10th failure and ran
  // cycle 11 ("stopped retrying after 11 failed attempts", a second toast over the list)
  const T = fakeTimers(); const calls = { n: 0 };
  const eng = failingEngine(T, calls);
  eng.start();
  await flush(); await eng.idle();
  for (let i = 0; i < 40 && calls.n < 9; i++) { await T.fireAll(); await flush(); await eng.idle(); }
  assert.equal(calls.n, 9);
  assert.equal(eng.status.gaveUp, false);
  eng.localChange();                      // debounce armed while the engine is still trying
  await eng.kick('blur');                 // failure 10: gives up
  assert.equal(eng.status.gaveUp, true);
  await T.fireAll(); await flush(); await eng.idle();
  assert.equal(calls.n, 10, 'the armed debounce must not run an 11th cycle');
  eng.stop();
});

test('retries back off exponentially, cap, then STOP after MAX_FAILURES with a visible error', async () => {
  const T = fakeTimers(); const calls = { n: 0 };
  const eng = failingEngine(T, calls);
  eng.start();
  for (let i = 0; i < 40; i++) { await flush(); await eng.idle(); await T.fireAll(); }
  await flush(); await eng.idle();
  assert.equal(calls.n, 10, 'exactly MAX_FAILURES attempts, then no more');
  assert.equal(E.MAX_FAILURES, 10);
  assert.equal(eng.status.gaveUp, true);
  assert.equal(eng.status.state, 'err');
  assert.match(eng.status.err, /stopped retrying after 10 failed attempts/);
  // 9 retries scheduled (none after the 10th failure): 2s,4s,...,256s capped at 300s
  assert.deepEqual(T.delays, [2000, 4000, 8000, 16000, 32000, 64000, 128000, 256000, 300000]);
  assert.equal(T.q.size, 0, 'no retry timer left armed');
  // poll ticks and local edits do not restart a gave-up engine
  if (T.poll) T.poll();
  eng.localChange();
  await flush(); await eng.idle(); await T.fireAll(); await flush(); await eng.idle();
  assert.equal(calls.n, 10);
  // nor do the non-re-arming kicks: an editor blur / pushDirty after giving up used to run
  // a cycle each, counting failure 11, 12, … and re-toasting "stopped retrying" every time
  await eng.kick('blur'); await eng.kick('local');
  await flush(); await eng.idle();
  assert.equal(calls.n, 10, 'kick(blur|local) must not restart a gave-up engine');
  assert.match(eng.status.err, /stopped retrying after 10 failed attempts/);
  // the manual retry path re-arms it
  await eng.kick('manual');
  assert.equal(calls.n, 11);
  assert.equal(eng.status.gaveUp, false);
  eng.stop();
});
