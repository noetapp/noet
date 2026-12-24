// The desktop app's store: the real noet-desktop.js + noet-platform.js in one VM context, with
// the Rust commands stood in by node:sqlite (on the schema Rust embeds) and a Map of files.
// Rust's own side of the same commands is tested by `desktop/scripts/build.sh test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');
const SCHEMA = read('desktop/src-tauri/schema.sql');

function boot(dir) {
  const db = new DatabaseSync(path.join(dir, 'noet.db'));
  db.exec(SCHEMA);
  const files = boot.files.get(dir) || boot.files.set(dir, new Map()).get(dir);
  const calls = [];
  async function invoke(cmd, args, options) {
    calls.push(cmd);
    const name = () => decodeURIComponent(options.headers['x-name']);
    switch (cmd) {
      case 'db_query': return db.prepare(args.statement).all(...args.values).map((r) => ({ ...r }));
      case 'db_exec':
        db.exec('BEGIN');
        try { for (const s of args.batch) db.prepare(s.statement).run(...s.values); db.exec('COMMIT'); }
        catch (e) { db.exec('ROLLBACK'); throw e; }
        return null;
      case 'att_put': files.set(name(), Uint8Array.from(args)); return null;
      case 'att_get': if (!files.has(args.file)) throw 'missing'; return files.get(args.file);
      case 'att_remove': files.delete(args.file); return null;
      case 'att_keys': return [...files.keys()];
      default: throw new Error('unexpected command ' + cmd);
    }
  }
  const noop = () => {};
  const document = { addEventListener: noop, visibilityState: 'visible', readyState: 'loading' };
  const sandbox = {
    console, clearTimeout, setTimeout: (f, ms) => setTimeout(f, ms).unref(),   // the store's retry timers must not hold the run open
     Blob, File, DOMException, document, performance,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    __TAURI_INTERNALS__: { invoke }, addEventListener: noop
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ['source-app/noet-desktop.js', 'source-app/noet-platform.js']) vm.runInContext(read(f), sandbox, { filename: f });
  return { P: sandbox.__noetPlatform, calls, files, db };
}
boot.files = new Map();

const temp = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'noet-desk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const plain = (x) => JSON.parse(JSON.stringify(x));

test('the schema Rust creates is the iPhone schema', () => {
  const js = read('source-app/noet-platform.js');
  const block = js.slice(js.indexOf('const SCHEMA = ['), js.indexOf("].join('\\n');"));
  const phone = [...block.matchAll(/`([^`]*)`/g)].map((m) => m[1]).join('\n') + '\n';
  assert.equal(SCHEMA, phone);
});

test('notes, folders and view settings come back from the database after a restart', async (t) => {
  const dir = temp(t);
  const a = boot(dir);
  assert.equal(a.P.store.native, false);
  assert.equal(a.P.web, null);
  await a.P.ready;
  assert.equal(await a.P.store.load(), null);
  const state = {
    notes: [{ id: 'n1', updated: 1766500000000, title: 'Kept', html: '<b>x</b>', folder: 'f1', archived: true, attachments: [{ id: 'a', name: 'r.pdf' }], extraField: 7 }],
    folders: [{ id: 'f1', name: 'Work', parent: null, favorite: false }],
    activeId: 'n1'
  };
  a.P.store.save(state);
  await a.P.store.flush();
  a.db.close();

  const b = boot(dir);
  const got = plain(await b.P.store.load());
  assert.deepEqual(got.notes, state.notes);
  assert.equal(got.activeId, 'n1');
  assert.equal(got.folders[0].name, 'Work');
  b.db.close();
});

test('attachment bytes are files, and a quit waits for one still being written', async (t) => {
  const { P, files, db } = boot(temp(t));
  const writing = P.store.execSet([{ t: 'attPut', file: 'a__r.pdf', blob: new Blob([new Uint8Array([1, 2, 3])]) }]);
  await P.store.flush();
  assert.deepEqual([...files.get('a__r.pdf')], [1, 2, 3]);
  await writing;
  assert.equal((await P.store.attGet('a__r.pdf')).blob.size, 3);
  assert.equal(await P.store.attGet('nope'), null);
  assert.deepEqual(plain(await P.store.attKeys()), ['a__r.pdf']);
  await P.store.execSet([{ t: 'kvPut', k: 'att_import_done', v: 'yes' }]);
  assert.equal(await P.store.kvGet('att_import_done'), 'yes');
  await P.store.execSet([{ t: 'attDel', file: 'a__r.pdf' }]);
  assert.equal(files.size, 0);
  db.close();
});

test('a database that cannot be written rejects the save instead of using web-view storage', async (t) => {
  const { P, db } = boot(temp(t));
  await P.store.load();
  db.close();
  await assert.rejects(P.store.saveDurable({ notes: [{ id: 'n1', title: 't' }], folders: [] }));
  assert.equal(P.store.dirty(), true);
});
