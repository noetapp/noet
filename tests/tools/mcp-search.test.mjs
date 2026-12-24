// mcp/search.js — search_notes matching. "Jobs" hit while "Steve Jobs" missed whenever the note
// spaced the name with a newline, NBSP or double space (substring test on raw text).
//   node --test tests/tools/mcp-search.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { matchNote } = createRequire(import.meta.url)(new URL('../../mcp/search.js', import.meta.url).pathname);

test('phrase matches plain text', () => {
  assert.equal(matchNote('Steve Jobs', 'Bio', 'About Steve Jobs and Apple').kind, 'phrase');
});
test('phrase matches across a newline, NBSP char, &#160; and double space', () => {
  for (const body of ['met Steve\nJobs today', 'met Steve Jobs today', 'met Steve&#160;Jobs today', 'met Steve   Jobs today'])
    assert.equal(matchNote('Steve Jobs', 'x', body)?.kind, 'phrase', JSON.stringify(body));
});
test('phrase is case-insensitive and also found in the title', () => {
  assert.equal(matchNote('steve jobs', 'STEVE JOBS notes', 'nothing').kind, 'phrase');
});
test('words apart in the note still match (all terms), ranked below a phrase', () => {
  assert.equal(matchNote('Steve Jobs', 'x', 'Jobs was founded by Steve').kind, 'terms');
});
test('a missing term does not match', () => {
  assert.equal(matchNote('Steve Jobs', 'x', 'Steve Wozniak built it'), null);
});
test('single word behaves as before', () => {
  assert.equal(matchNote('Jobs', 'x', 'a Jobs note').kind, 'phrase');
  assert.equal(matchNote('Jobs', 'x', 'nothing here'), null);
  assert.equal(matchNote('   ', 'x', 'anything'), null);
});
