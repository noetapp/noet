// noet://open?q= — URL parsing, the matching rule, and the cold-start hold (source-app/noet-openlink.js).
// No service, no browser:  node --test tests/openlink/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OL = require(new URL('../../source-app/noet-openlink.js', import.meta.url).pathname);

const URL1 = 'https://sf.app/q/SFP1', URL12 = 'https://sf.app/q/SFP12';
const note = (id, title, body, extra) => Object.assign({ id, title, text: body }, extra || {});
const textOf = (n) => (n.title || '').toLowerCase() + ' ' + n.text.toLowerCase();
const open = (qs, notes) => OL.resolve(notes, qs, textOf);

test('parse: q is url-decoded, trimmed, required', () => {
  assert.deepEqual(OL.parse('noet://open?q=' + encodeURIComponent('QR code: ' + URL12)), { q: 'QR code: ' + URL12 });
  assert.deepEqual(OL.parse('noet://open/?q=%20abc%20'), { q: 'abc' });
  assert.deepEqual(OL.parse('noet://open?x=1&q=a%2Bb'), { q: 'a+b' });
  assert.equal(OL.parse('noet://open'), null);
  assert.equal(OL.parse('noet://open?q='), null);
  assert.equal(OL.parse('noet://open?q=%20%20'), null);
});

test('parse: other noet:// paths and junk are ignored (auth-callback is not ours)', () => {
  for (const u of ['noet://auth-callback?code=abc&q=x', 'noet://test/dump?q=x', 'noet://opener?q=x', 'noet://open-x?q=x',
    'https://open?q=x', 'noet://', '', null, undefined, 42, 'noet://open/extra?q=x'])
    assert.equal(OL.parse(u), null, String(u));
});

test('rule: exactly one live match opens it', () => {
  const r = open(URL12, [note('a', 'Shelf A', 'QR code: ' + URL12), note('b', 'Other', 'nothing here')]);
  assert.deepEqual([r.action, r.id], ['open', 'a']);
});

test('rule: several whole-token matches -> search', () => {
  const r = open('dishwasher', [note('a', 'Kitchen', 'dishwasher manual'), note('b', 'Garage', 'old dishwasher')]);
  assert.equal(r.action, 'search'); assert.equal(r.hits, 2);
});

test('rule: no match -> search, zero hits', () => {
  const r = open(URL12, [note('a', 'x', 'y')]);
  assert.deepEqual([r.action, r.hits], ['search', 0]);
});

test('rule: .../SFP1 opens SFP1 even though SFP12 also contains it', () => {
  const r = open(URL1, [note('n12', 'Twelve', 'QR code: ' + URL12), note('n1', 'One', 'QR code: ' + URL1)]);
  assert.deepEqual([r.action, r.id, r.hits], ['open', 'n1', 2]);
});

test('rule: a lone SFP12 is NOT opened for a scan of SFP1 (partial token only)', () => {
  const r = open(URL1, [note('n12', 'Twelve', 'QR code: ' + URL12)]);
  assert.deepEqual([r.action, r.hits, r.whole], ['search', 1, 0]);
});

test('rule: trailing punctuation and block boundaries still count as the token end', () => {
  assert.equal(open(URL1, [note('a', 't', 'see ' + URL1 + '.')]).action, 'open');
  assert.equal(open(URL1, [note('a', 't', '(' + URL1 + ')')]).action, 'open');
  assert.equal(open(URL1, [note('a', 't', 'x ' + URL1 + ' y')]).action, 'open');
  assert.equal(open(URL1, [note('a', 't', URL1)]).action, 'open');
  assert.equal(open(URL1, [note('a', 't', URL1 + '/more')]).action, 'search');   // path continues
  assert.equal(open(URL1, [note('a', 't', 'x' + URL1)]).action, 'search');       // glued in front
});

test('rule: case-insensitive, like the search box; punctuated text is literal (no regex)', () => {
  assert.equal(open(URL12.toUpperCase(), [note('a', 't', URL12)]).action, 'open');
  assert.equal(open('a.c', [note('a', 't', 'abc'), note('b', 't', 'a.c')]).id, 'b');   // "." is not a wildcard
  assert.equal(open('q?x=1&y=(2)+3', [note('a', 't', 'q?x=1&y=(2)+3')]).id, 'a');
});

test('rule: the title is searched too', () => {
  assert.equal(open('Shelf A', [note('a', 'Shelf A', 'body')]).id, 'a');
});

test('rule: archived notes and the Clipboard never count', () => {
  const q = URL12;
  assert.equal(open(q, [note('a', 't', q, { archived: true })]).hits, 0);
  assert.equal(open(q, [note('clipboard', 't', q)]).hits, 0);
  const r = open(q, [note('a', 't', q, { archived: true }), note('b', 't', q)]);
  assert.deepEqual([r.action, r.id], ['open', 'b']);
});

test('controller: a cold-start request is held until ready(), then applied once', () => {
  const calls = []; let notes = [];
  const c = OL.controller({ notes: () => notes, textOf, open: (id) => calls.push(['open', id]), search: (q) => calls.push(['search', q]) });
  assert.equal(c.handle('noet://open?q=' + encodeURIComponent(URL12)), true);
  assert.deepEqual(calls, [], 'nothing applied before the library is in');
  assert.equal(c.pending, true);
  notes = [note('a', 't', URL12)];            // the boot lands
  c.ready();
  assert.deepEqual(calls, [['open', 'a']], 'resolved against the notes AFTER boot, not before');
  c.ready(); assert.equal(calls.length, 1, 'ready() twice does not re-apply');
});

test('controller: only the latest held request survives; junk is not held', () => {
  const calls = [];
  const c = OL.controller({ notes: () => [note('a', 't', 'alpha'), note('b', 't', 'bravo')], textOf, open: (id) => calls.push(id), search: () => calls.push('S') });
  assert.equal(c.handle('noet://auth-callback?code=1'), false);
  c.handle('noet://open?q=alpha'); c.handle('noet://open?q=bravo');
  c.ready();
  assert.deepEqual(calls, ['b']);
});

test('controller: already running -> applied immediately; no match shows search with the text', () => {
  const calls = [];
  const c = OL.controller({ notes: () => [note('a', 't', 'alpha')], textOf, open: (id) => calls.push(['open', id]), search: (q) => calls.push(['search', q]) });
  c.ready();
  c.handle('noet://open?q=alpha'); c.handle('noet://open?q=' + encodeURIComponent('nope: ' + URL12));
  assert.deepEqual(calls, [['open', 'a'], ['search', 'nope: ' + URL12]]);
});
