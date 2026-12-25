// Search inside files: the matching rule, the row preview, file kinds and panel messages
// (source-app/noet-attsearch.js). The extraction itself needs a browser: tests/web/attsearch.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const S = createRequire(import.meta.url)('../../source-app/noet-attsearch.js');
const noteOf = (text) => ({ has: (w) => S.norm(text).includes(w) });
const file = (name, text) => ({ name, text, lc: text.toLowerCase() });
const run = (q, text, files) => S.match(S.query(q), noteOf(text), files);

test('a phrase in the title or text ranks 2 and needs no file', () => {
  const hit = run('reset the hub', 'How to   Reset the\u00a0Hub today', [file('a.pdf', 'reset the hub')]);
  assert.equal(hit.rank, 2);
  assert.equal(hit.file, undefined);
});

test('a phrase only in a file names that file', () => {
  const f = file('manual.pdf', 'To begin, reset the hub by holding the button');
  const hit = run('Reset  THE hub', 'my router', [f]);
  assert.equal(hit.rank, 2);
  assert.equal(hit.file, f);
  assert.equal(S.snippet(hit), 'In manual.pdf: To begin, reset the hub by holding the button');
});

test('all the words, from different places, rank 1', () => {
  assert.equal(run('router warranty', 'warranty for the router', []).rank, 1);
  const hit = run('router warranty', 'my router', [file('a.txt', 'nothing'), file('receipt.pdf', 'five year warranty')]);
  assert.equal(hit.rank, 1);
  assert.equal(hit.file.name, 'receipt.pdf');
  assert.equal(S.snippet(hit), 'In receipt.pdf: five year warranty');
  const two = run('alpha beta', '', [file('1.txt', 'alpha'), file('2.txt', 'beta')]);
  assert.equal(two.rank, 1);
});

test('one missing word means no match', () => {
  assert.equal(run('router zebra', 'my router', [file('a.txt', 'warranty')]), null);
  assert.equal(run('zebra', 'my router', []), null);
  assert.equal(run('', 'my router', []), null);
});

test('file contents are searched from 2 characters', () => {
  assert.equal(run('z', 'my router', [file('a.txt', 'zz')]), null);
  assert.equal(run('zz', 'my router', [file('a.txt', 'zz')]).rank, 2);
});

test('a long match is previewed with an ellipsis on each cut side', () => {
  const hit = run('needle', '', [file('a.txt', 'x '.repeat(100) + 'needle ' + 'y '.repeat(100))]);
  const s = S.snippet(hit);
  assert.match(s, /^In a\.txt: …x/);
  assert.match(s, /needle.*y…$/);
  assert.ok(s.length < 140, String(s.length));
});

test('which files are read', () => {
  assert.equal(S.kindOf({ name: 'A.PDF' }), 'pdf');
  assert.equal(S.kindOf({ name: 'blob', type: 'application/pdf' }), 'pdf');
  assert.equal(S.kindOf({ name: 'cv.docx' }), 'docx');
  assert.equal(S.kindOf({ name: 'page.html', type: 'text/html' }), 'html');
  assert.equal(S.kindOf({ name: 'talk.m4a transcript.txt', type: 'text/plain' }), 'text');
  assert.equal(S.kindOf({ name: 'data.json' }), 'text');
  for (const name of ['a.png', 'a.svg', 'a.m4a', 'a.zip', 'a.xlsx']) assert.equal(S.kindOf({ name }), '', name);
});

test('the panel messages', () => {
  assert.equal(S.message('read', 'pdf', false), 'Searchable');
  assert.equal(S.message('empty', 'pdf', false), 'No text found. This may be a scan, so search can\'t see inside it.');
  assert.equal(S.message('password', 'pdf', false), 'Password protected, so search can\'t read it.');
  assert.equal(S.message('toobig', 'pdf', true), 'Too large to search on this phone (limit 75 MB).');
  assert.equal(S.message('failed', 'pdf', false), 'Could not be read for search. The file itself is untouched.');
  assert.equal(S.message('unsupported', 'pdf', true), 'Searching PDFs needs a newer iOS version.');
});
