// The DOM-free halves of the backup folder's copy and of Export all / Restore (noet-restore.js,
// noet-zip.js). The browser half, at size: tests/web/backup-scale.mjs.
//   node --test tests/backup/backup.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const app = (f) => new URL('../../source-app/' + f, import.meta.url).pathname;
globalThis.NoetZip = require(app('noet-zip.js'));
require(app('noet-restore.js'));
const R = globalThis.NoetRestore, Z = globalThis.NoetZip;

const enc = new TextEncoder();
const att = (i, size, name) => ({ id: 'att-' + String(i).padStart(6, '0'), name: name || 'f' + i + '.bin', type: 'x/y', size });
const body = (i, size = 40 + (i % 7)) => new Blob([new Uint8Array(size).fill(i % 251)]);
const note = (i, attachments) => ({ id: 'n' + i, title: 'N' + i, html: '', folder: null, updated: 1, attachments });

/* a folder handle over a Map; `breakOn` fails a write part way, as a closed tab or full disk does */
function folder(files = new Map(), breakOn) {
  const handle = (name) => ({
    kind: 'file',
    getFile: async () => files.get(name),
    createWritable: async () => {
      let got = null;
      return {
        write: async (b) => { const e = breakOn && breakOn(name); if (e) throw e; got = b; },
        close: async () => { files.set(name, got); },
        abort: async () => {}
      };
    }
  });
  return {
    files,
    async *entries() { for (const name of files.keys()) yield [name, handle(name)]; },
    getFileHandle: async (name) => { if (!files.has(name)) files.set(name, new Blob([])); return handle(name); },
    removeEntry: async (name) => { files.delete(name); }
  };
}

/* thousands of attachments, `local` of them on this device */
function library(n, local = 12) {
  const notes = [];
  for (let i = 0; i < n; i += 2) notes.push(note(i, [att(i, 40 + (i % 7)), att(i + 1, 40 + ((i + 1) % 7))].slice(0, n - i)));
  const items = R.attachmentList(notes);
  const manifest = new Map(items.map((it) => [it.key, { size: it.meta.size }]));
  const idx = (meta) => Number(meta.id.slice(4));
  return {
    notes, items, manifest,
    local: async (meta) => (idx(meta) < local ? body(idx(meta)) : null),
    fetch: async (meta) => body(idx(meta))
  };
}

test('the backup folder ends up with every attachment, not only the ones on this device', async () => {
  const lib = library(3849), dir = folder(), seen = [];
  const r = await R.copyAttachments({ ...lib, dir, onProgress: (p) => seen.push(p.done) });
  assert.equal(dir.files.size, 3849);
  assert.deepEqual([r.total, r.copied, r.present, r.failed.length, r.stopped], [3849, 3849, 0, 0, '']);
  assert.equal(seen[seen.length - 1], 3849);
  const again = await R.copyAttachments({ ...lib, dir, fetch: async () => { throw new Error('asked twice'); } });
  assert.deepEqual([again.present, again.copied, again.failed.length], [3849, 0, 0]);
});

test('a truncated or empty file in the folder is not counted as done', async () => {
  for (const manifest of [true, false]) {
    const lib = library(20, 0), dir = folder();
    dir.files.set(lib.items[3].key, new Blob(['cut']));
    dir.files.set(lib.items[4].key, new Blob([]));
    const r = await R.copyAttachments({ ...lib, manifest: manifest ? lib.manifest : null, dir });
    assert.equal(r.copied, 20);
    assert.equal(dir.files.get(lib.items[3].key).size, lib.items[3].meta.size);
  }
});

test('a short download and a failed write leave no file, and each failure says why', async () => {
  const lib = library(30, 0);
  const dir = folder(new Map(), (name) => (name === lib.items[5].key ? new TypeError('nope') : null));
  const fetch = async (meta) => {
    if (meta === lib.items[1].meta) throw new Error('not on this device or the server');
    if (meta === lib.items[2].meta) return new Blob(['sh']);
    return lib.fetch(meta);
  };
  const r = await R.copyAttachments({ ...lib, dir, fetch });
  assert.deepEqual(r.failed.map((f) => [f.name, f.why]).sort(), [
    ['f1.bin', 'not on this device or the server'],
    ['f2.bin', 'arrived incomplete'],
    ['f5.bin', 'could not be written: nope']
  ]);
  assert.equal(r.copied, 27);
  for (const i of [1, 2, 5]) assert.equal(dir.files.has(lib.items[i].key), false);
});

test('a full disk and a lost server stop the run instead of failing thousands of files', async () => {
  const lib = library(500, 0);
  const full = await R.copyAttachments({ ...lib, dir: folder(new Map(), () => Object.assign(new Error('x'), { name: 'QuotaExceededError' })) });
  assert.equal(full.stopped, 'the disk is full');
  assert.ok(full.failed.length <= 4, String(full.failed.length));
  // the desktop app's commands reject with plain text
  const rust = await R.copyAttachments({ ...lib, dir: folder(new Map(), () => 'No space left on device (os error 28)') });
  assert.equal(rust.stopped, 'the disk is full');
  const off = await R.copyAttachments({ ...lib, dir: folder(), fetch: async () => { throw Object.assign(new Error('no connection'), { network: true }); } });
  assert.equal(off.stopped, 'the sync server cannot be reached');
  assert.ok(off.failed.length < 20, String(off.failed.length));
});

test('a very long non-Latin name is shortened to what a file system takes', () => {
  const key = 'att-000001__' + 'é'.repeat(200) + '.pdf';
  const fit = R.fitName(key);
  assert.ok(enc.encode(fit).length <= 240 && fit.startsWith('att-000001__') && fit.endsWith('.pdf'), fit);
  assert.equal(R.fitName('att-000001__a.pdf'), 'att-000001__a.pdf');
});

const exported = async (opts, n = 60) => {
  const notes = [];
  for (let i = 0; i < n; i++) notes.push(note(i, [att(i, 40 + (i % 7))]));
  const out = [];
  const r = await R.build({ notes, folders: [], favOrder: [] }, [{ name: 'n.md', data: enc.encode('# n') }],
    async (meta) => { const i = Number(meta.id.slice(4)); if (i === 7) throw new Error('not on this device'); return body(i); },
    '2026-01-01 00:00:00', { write: async (p) => { out.push(p); }, ...opts });
  return { r, zip: new Blob(out), notes };
};

test('Export all streams out, reports progress and what is not in it, and restores', async () => {
  const seen = [];
  const { r, zip } = await exported({ onProgress: (p) => seen.push(p.done + '/' + p.total) });
  assert.equal(r.files, 59);
  assert.deepEqual(r.why, [{ name: 'f7.bin', why: 'not on this device' }]);
  assert.deepEqual([seen[0], seen[seen.length - 1]], ['0/60', '60/60']);
  const src = await R.loadZip(zip);
  assert.equal(src.state.notes.length, 60);
  assert.equal((await src.getFile('att-000009__f9.bin')).size, 42);
});

/* a library with no attachments used to show only "Preparing…" for the whole export */
test('Export all counts the notes as it writes them, and lets the page run in between', async () => {
  const seen = [], made = [];
  let turns = 0;
  const probe = setInterval(() => turns++, 1);
  const docs = Array.from({ length: 41 }, (_, i) => ({ name: 'n' + i + '.md', clip: i === 0,
    get data() { made.push(i); const t = Date.now(); while (Date.now() - t < 5); return enc.encode('# ' + i); } }));
  try {
    await R.build({ notes: [], folders: [], favOrder: [] }, docs, async () => null, '2026-01-01 00:00:00',
      { write: async () => {}, onNotes: (p) => seen.push({ done: p.done, total: p.total, turns }) });
  } finally { clearInterval(probe); }
  assert.equal(made.length, 41, 'each note is converted once');
  assert.ok(seen.length >= 4, 'the count moved (' + seen.length + ' reports)');
  assert.deepEqual([seen[0].done, seen[0].total], [0, 40]);   // the Clipboard's .md is not a note
  assert.deepEqual([seen.at(-1).done, seen.at(-1).total], [40, 40]);
  assert.ok(seen.every((p, i) => !i || p.done >= seen[i - 1].done), 'it only goes up');
  assert.ok(seen.at(-1).turns > seen[0].turns, 'timers ran while it was writing');
});

test('Export all can be cancelled', async () => {
  const ctl = new AbortController();
  await assert.rejects(exported({ signal: ctl.signal, onProgress: (p) => { if (p.done === 10) ctl.abort(); } }), { name: 'AbortError' });
});

/* past 4 GB / 65,535 entries the archive needs ZIP64 records; the limits are lowered to make them
   here, and the system's own unzip reads the result */
test('a ZIP64 archive is valid to unzip and to Restore', async () => {
  const { zip } = await exported({ limits: { max32: 1000, max16: 10 } });
  const bytes = new Uint8Array(await zip.arrayBuffer());
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'noet-zip64-'));
  try {
    writeFileSync(path.join(tmp, 'a.zip'), bytes);
    execFileSync('unzip', ['-tqq', path.join(tmp, 'a.zip')]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  assert.equal((await Z.openBlob(zip)).length, 61);
  assert.equal((await R.loadZip(zip)).state.notes.length, 60);
});

test('Restore refuses an altered or cut-off archive', async () => {
  const { zip } = await exported({});
  const bytes = new Uint8Array(await zip.arrayBuffer());
  await assert.rejects(R.loadZip(bytes.slice(0, bytes.length - 40)), /damaged/);
  const at = Buffer.from(bytes).indexOf(Buffer.alloc(42, 9));
  bytes[at + 3] ^= 1;
  await assert.rejects(R.loadZip(bytes), /missing or altered/);
});

/* `unzip` above aside, everything here is the code the page runs */
test('the Export all of a big library is not read whole to restore it', async () => {
  const { zip } = await exported({}, 3000);   // larger than the 64 KB a zip's tail can be
  let read = 0;
  class Watched extends Blob {
    slice(a, b) { read = Math.max(read, b - a); return zip.slice(a, b); }
    arrayBuffer() { throw new Error('read whole'); }
  }
  const w = new Watched([zip]);
  await R.loadZip(w);
  assert.ok(read < zip.size, read + ' of ' + zip.size);
});

/* ---------- what a failure says ---------- */

test('each reason a file or a run failed is told apart, and a lost file is never offered a retry', () => {
  const table = [
    ['not on this device or the server', 'gone'],
    ['not on this device', 'gone'],
    ['not on this device, and sync is signed out', 'signin'],
    ['not on this device, and sync is turned off', 'paused'],
    ['not on this device yet (another of your devices may have it)', 'elsewhere'],
    ['could not be downloaded (server error 500)', 'server'],
    ['could not be downloaded (server error 401)', 'signin'],
    ['could not be downloaded (no connection)', 'offline'],
    ['the sync server cannot be reached', 'offline'],
    ['arrived incomplete', 'incomplete'],
    ['could not be written: it broke', 'write'],
    ['the disk is full', 'disk'],
    ['noet no longer has permission to write to the folder', 'permission'],
    ['the backup folder is not available', 'folder']
  ];
  for (const [why, cause] of table) assert.equal(R.causeOf(why), cause, why);
  assert.match(R.ADVICE.gone, /^Trying again will not bring them back\..*add it to the note again; if not, remove it from the note\.$/);
  const [first, second] = R.explainFailed([{ why: 'could not be downloaded (no connection)' }, { why: 'not on this device or the server' }, { why: 'not on this device or the server' }]);
  assert.equal(first.cause, 'gone');
  assert.match(first.text, /^There is no copy of 2 files on this device or the server\./);
  assert.equal(second.cause, 'offline');
  assert.match(second.text, /^1 file could not be copied: .*Check your internet/);
});

test('the notes short of a file are listed by title, each once, a shared file name once', () => {
  const notes = [
    note(1, [att(1, 5, 'shot.png'), att(2, 5, 'shot.png'), att(3, 5, 'here.txt')]),
    { id: 'n2', title: '  ', attachments: [att(4, 5, 'a.pdf')] },
    note(3, [att(5, 5)])
  ];
  const keys = [1, 2, 4].map((i) => att(i).id + '__' + (i === 4 ? 'a.pdf' : 'shot.png'));
  assert.deepEqual(R.affected(notes, keys), [
    { id: 'n1', title: 'N1', files: ['shot.png ×2'] },
    { id: 'n2', title: 'Untitled', files: ['a.pdf'] }
  ]);
});
