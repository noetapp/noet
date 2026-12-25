// Export all in the desktop app: noet-desktop.js's save dialog, against stand-ins for the commands.
//   node --test desktop/tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CODE = readFileSync(path.join(ROOT, 'source-app/noet-desktop.js'), 'utf8');

function load(picked) {
  const calls = [];
  const window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, args) => { calls.push([cmd, args]); return cmd === 'export_pick' ? picked : null; }
    }
  };
  vm.runInNewContext(CODE, { window, document: { addEventListener() {} }, Blob, DOMException, Uint8Array, console });
  return { window, calls };
}

test('an export reaches Rust whole, in order and a few MB at a time', async () => {
  const { window, calls } = load('mine.zip');
  const h = await window.showSaveFilePicker({ suggestedName: 'notes-2026-12-25.zip' });
  assert.equal(h.name, 'mine.zip');
  assert.equal(calls[0][0], 'export_pick');
  assert.equal(calls[0][1].name, 'notes-2026-12-25.zip');

  const pattern = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);
  const pieces = [pattern(30, 1), new Blob([pattern(9 * 1048576 + 5, 2)]), pattern(46, 3)];
  const w = await h.createWritable();
  for (const p of pieces) await w.write(p);
  await w.close();

  const sent = calls.filter((c) => c[0] === 'export_write').map((c) => c[1]);
  assert.deepEqual(sent.map((b) => b.length), [4194304, 4194304, 1048576 + 81]);
  const want = Buffer.from(await new Blob(pieces).arrayBuffer());
  assert.ok(Buffer.concat(sent).equals(want), 'the bytes are the same, in the same order');
  assert.equal(calls.at(-1)[0], 'export_close');
});

test('an abandoned export is not closed', async () => {
  const { window, calls } = load('mine.zip');
  const w = await (await window.showSaveFilePicker({ suggestedName: 'a.zip' })).createWritable();
  await w.write(new Uint8Array(10));
  await w.abort();
  assert.deepEqual(calls.map((c) => c[0]), ['export_pick', 'export_abort']);
});

test('closing the save dialog is a cancel, not a reason to fall back to a download', async () => {
  const { window } = load(null);
  await assert.rejects(window.showSaveFilePicker({ suggestedName: 'a.zip' }), { name: 'AbortError' });
});
