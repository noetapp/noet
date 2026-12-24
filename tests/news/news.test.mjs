// What's New — reading changelog.json and choosing what the first-launch popup lists
// (source-app/noet-news.js). No browser:  node --test tests/news/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const N = require(new URL('../../source-app/noet-news.js', import.meta.url).pathname);

const R = (version, features = ['a feature'], fixes = []) => ({ version, date: '2026-11-02', features, fixes });
// newest first, and the versions do NOT sort as strings in release order (.10 after .9): the
// rule must go by position in the array
const LIST = [R('2026.11.02.10'), R('2026.11.02.9', [], ['a fix']), R('2026.11.01'), R('2026.10.30')];

test('parse: the shipped changelog.json is valid and names this build', () => {
  const rel = N.parse(readFileSync(new URL('../../source-app/changelog.json', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(rel) && rel.length >= 1, 'releases parsed');
  assert.match(rel[0].version, /^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/);
  for (const r of rel) {
    assert.ok(Array.isArray(r.features) && Array.isArray(r.fixes));
    assert.ok(r.features.length + r.fixes.length > 0, r.version + ' has entries');
  }
});

test('parse: keeps order, trims, drops non-strings and duplicates', () => {
  const rel = N.parse(JSON.stringify({ releases: [
    { version: ' 2026.11.02.2 ', date: '2026-11-02', features: [' New thing ', 7, '', null], fixes: 'not a list' },
    { version: '2026.11.02', date: 5, features: [], fixes: ['Fixed it'] },
    { version: '2026.11.02', features: ['dupe'] },
    { features: ['no version, not first: skipped'] },
    'junk'
  ] }));
  assert.deepEqual(rel, [
    { version: '2026.11.02.2', date: '2026-11-02', features: ['New thing'], fixes: [] },
    { version: '2026.11.02', date: '', features: [], fixes: ['Fixed it'] }
  ]);
});

test('parse: anything that cannot name the build is null', () => {
  for (const bad of ['', '{', 'null', '[]', '{}', '{"releases":[]}', '{"releases":{}}', '{"releases":[{"features":["x"]}]}', '{"releases":[{"version":"  "}]}', 42]) {
    assert.equal(N.parse(bad), null, JSON.stringify(bad));
  }
});

test('decide: a fresh install stores the version and shows nothing', () => {
  assert.deepEqual(N.decide(LIST, N.FRESH), { store: '2026.11.02.10', show: [] });
});

test('decide: the version already seen changes nothing', () => {
  assert.deepEqual(N.decide(LIST, '2026.11.02.10'), { store: null, show: [] });
});

test('decide: every release above the one last seen, newest first', () => {
  const d = N.decide(LIST, '2026.11.01');
  assert.equal(d.store, '2026.11.02.10');
  assert.deepEqual(d.show.map((r) => r.version), ['2026.11.02.10', '2026.11.02.9']);
  assert.deepEqual(N.decide(LIST, '2026.10.30').show.map((r) => r.version), ['2026.11.02.10', '2026.11.02.9', '2026.11.01']);
  assert.deepEqual(N.decide(LIST, '2026.11.02.9').show.map((r) => r.version), ['2026.11.02.10']);
});

test('decide: nothing recorded (an existing library) or an unknown version shows the newest only', () => {
  for (const seen of ['', undefined, null, '2025.01.01', '2026.11.02.99']) {
    const d = N.decide(LIST, seen);
    assert.equal(d.store, '2026.11.02.10', String(seen));
    assert.deepEqual(d.show.map((r) => r.version), ['2026.11.02.10'], String(seen));
  }
});

test('decide: releases with nothing in them are never shown, but the version is still stored', () => {
  const list = [R('2026.11.03', [], []), R('2026.11.02', ['x']), R('2026.11.01')];
  assert.deepEqual(N.decide(list, '2026.11.02'), { store: '2026.11.03', show: [] });
  assert.deepEqual(N.decide(list, '2026.11.01').show.map((r) => r.version), ['2026.11.02']);
});

test('decide: no changelog changes nothing', () => {
  assert.equal(N.decide(null, ''), null);
  assert.equal(N.decide([], '2026.11.01'), null);
});

test('fmtDate: ISO dates read as words, anything else as written', () => {
  assert.equal(N.fmtDate('2026-11-02'), 'November 2, 2026');
  assert.equal(N.fmtDate('2027-01-31'), 'January 31, 2027');
  assert.equal(N.fmtDate('2026-13-01'), '2026-13-01');
  assert.equal(N.fmtDate('soon'), 'soon');
  assert.equal(N.fmtDate(''), '');
});

test('load: resolves null on a failed or broken fetch, never rejects, fetches once', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  try {
    for (const [what, impl] of [
      ['network error', async () => { calls++; throw new TypeError('offline'); }],
      ['404', async () => { calls++; return { ok: false, status: 404, text: async () => 'nf' }; }],
      ['malformed', async () => { calls++; return { ok: true, text: async () => '{"releases":' }; }]
    ]) {
      N._reset(); calls = 0; globalThis.fetch = impl;
      assert.equal(await N.load(), null, what);
      assert.equal(await N.load(), null, what + ' (memoised)');
      assert.equal(calls, 1, what + ': one fetch per page');
    }
    N._reset();
    globalThis.fetch = async (u) => ({ ok: true, text: async () => JSON.stringify({ releases: [R('2026.11.02')] }), u });
    assert.equal((await N.load())[0].version, '2026.11.02');
  } finally { globalThis.fetch = real; N._reset(); }
});
