// mcp/note-ref.js — a pasted Noet link is accepted where get_note wants an id.
//   node --test tests/tools/mcp-note-ref.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { noteIdFrom } = createRequire(import.meta.url)(new URL('../../mcp/note-ref.js', import.meta.url).pathname);

test('noteIdFrom: URL with #note= yields the id', () => {
  assert.equal(noteIdFrom('https://homeserver.example-tailnet.ts.net:5553/#note=n1730000000000'), 'n1730000000000');
  assert.equal(noteIdFrom('https://devbox.example-tailnet.ts.net:5553/Notes.dc.html#note=abc%2D1'), 'abc-1');
  assert.equal(noteIdFrom('see https://x.ts.net/#note=n5&y=1 thanks'), 'n5');
});
test('noteIdFrom: bare ids, empty and non-strings pass through', () => {
  assert.equal(noteIdFrom('n1730000000000'), 'n1730000000000');
  assert.equal(noteIdFrom(' n7 '), 'n7');
  assert.equal(noteIdFrom(undefined), undefined);
  assert.equal(noteIdFrom(''), '');
});
