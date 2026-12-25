/* Device sync: an attachment listed by more than one note (noet-devsync merge(), the real vendored
 * engine's records, two devices exchanging changes in memory). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const ds = createRequire(import.meta.url)('../../source-app/noet-devsync-engine.js');
function load(file) {
  const window = { devsync: ds, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(new URL(file, import.meta.url), 'utf8'),
    { window, document: { addEventListener() {} }, localStorage: { getItem: () => null }, console });
  return window.__noetDevsync.merge;
}
const merge = load('../../source-app/noet-devsync.js');
const oldMerge = load('../fixtures/devsync-merge-00d9bfe.js');   // what installed apps run
const SCHEMA = { collections: { notes: { fork: ['html'], editRevives: true, titleField: 'title' }, folders: {}, atts: { editRevives: true }, devices: {} } };

const plain = (x) => JSON.parse(JSON.stringify(x));   // merge's objects come from the vm realm
const replica = (device, run = merge) => ({ run, app: { notes: [], folders: [] }, shadow: {}, sent: 0, p: { v: 2, device, state: ds.emptyState(), hlc: { l: 0, c: 0 }, vvSelf: 0, dseq: 0, outbox: { changes: [], envelopes: [] }, transports: {} } });
let wall = 1e12;
/* what reconcile does, minus the screen and the store */
function reconcile(d) {
  const res = d.run(d.app, d.p, d.shadow, 'test');
  if (res.ops.length) ds.applyLocalWrite(d.p, SCHEMA, plain(res.ops), ++wall);
  d.app = plain({ notes: res.notes, folders: res.folders });
  return plain(res.ops);
}
function send(from, to) {
  for (const ch of from.p.outbox.changes.slice(from.sent)) ds.mergeChange(to.p.state, plain(ch), SCHEMA);
  from.sent = from.p.outbox.changes.length;
}
function sync(a, b) {
  for (let i = 0; i < 3; i++) { reconcile(a); send(a, b); reconcile(b); send(b, a); }
}

const att = (id, name) => ({ id, name, type: 'application/octet-stream', size: 3, added: 5, local: true });
const FILES = () => [att('img', 'photo.png'), att('pdf', 'manual.pdf'), att('rec', 'talk.m4a')];
const note = (id, attachments, extra) => Object.assign({ id, title: id, html: '<div>' + id + '</div>', folder: null, updated: 1, attachments }, extra);
const byId = (d, id) => d.app.notes.find((n) => n.id === id);
const files = (d, id) => (byId(d, id).attachments || []).map((a) => a.id);
const ownerOf = (d, id) => ds.recordValues(d.p.state.colls.atts[id], SCHEMA.collections.atts).note;
const ALL = ['img', 'pdf', 'rec'];

/* two paired devices holding one note with three files, then cleaned on A (apply() in noet-extras) */
function cleaned(peer) {
  const a = replica('AAAAAAAA'), b = replica('BBBBBBBB', peer);
  a.app.notes = [note('n', FILES())];
  sync(a, b);
  assert.deepEqual(files(b, 'n'), ALL);
  a.app.notes = [note('n', FILES(), { html: '<div>cleaned</div>', updated: 2 }), note('orig-n', FILES(), { archived: true })];
  sync(a, b);
  return { a, b };
}

test('a cleaned note keeps its files on both devices, once each, and the archived copy keeps its own', () => {
  const { a, b } = cleaned();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(files(a, 'n'), ALL);
    assert.deepEqual(files(b, 'n'), ALL);
    assert.deepEqual(files(a, 'orig-n'), ALL);
    assert.deepEqual(files(b, 'orig-n'), []);   // the accepted limit
    for (const id of ALL) assert.equal(ownerOf(b, id), 'n');
    sync(a, b);
  }
  assert.deepEqual(reconcile(a), []);
  assert.deepEqual(reconcile(b), []);
});

test('deleting the archived original leaves the files on the cleaned note', () => {
  const { a, b } = cleaned();
  a.app.notes = a.app.notes.filter((n) => n.id !== 'orig-n');
  sync(a, b);
  assert.deepEqual(files(a, 'n'), ALL);
  assert.deepEqual(files(b, 'n'), ALL);
  for (const id of ALL) assert.ok(ds.isVisible(b.p.state.colls.atts[id]));
});

/* the record's note is never moved: older apps delete a file they see moved off a deleted note */
const movesNothing = (d) => { for (const id of ALL) assert.equal(ownerOf(d, id), 'n'); };
const alive = (d, id) => ds.isVisible(d.p.state.colls.atts[id]);

for (const [peer, run] of [['a new', merge], ['an old (00d9bfe)', oldMerge]]) {
  test('a file the cleaned note drops is not deleted while the archived copy lists it: ' + peer + ' peer', () => {
    const { a, b } = cleaned(run);
    byId(a, 'n').attachments = byId(a, 'n').attachments.filter((x) => x.id !== 'pdf');
    sync(a, b);
    sync(a, b);
    assert.deepEqual(files(a, 'n'), ['img', 'rec']);
    assert.deepEqual(files(a, 'orig-n'), ALL);
    assert.deepEqual(files(b, 'n'), ALL);   // the other device still has the file
    assert.ok(alive(a, 'pdf') && alive(b, 'pdf'));
    movesNothing(a);
    assert.deepEqual(reconcile(a), []);
    /* the last listing goes: now it is a removal, and reaches the other device */
    byId(a, 'orig-n').attachments = byId(a, 'orig-n').attachments.filter((x) => x.id !== 'pdf');
    sync(a, b);
    for (const d of [a, b]) {
      assert.deepEqual(files(d, 'n'), ['img', 'rec']);
      assert.ok(!alive(d, 'pdf'));
    }
  });
}

test('removing the only listing of a file deletes it on both devices', () => {
  const a = replica('AAAAAAAA'), b = replica('BBBBBBBB');
  a.app.notes = [note('n', FILES())];
  sync(a, b);
  byId(a, 'n').attachments = byId(a, 'n').attachments.filter((x) => x.id !== 'pdf');
  sync(a, b);
  assert.deepEqual(files(b, 'n'), ['img', 'rec']);
  assert.ok(!alive(a, 'pdf') && !alive(b, 'pdf'));
});

/* who deletes the cleaned note, against each app version; A cleaned, so only A has the archived copies */
for (const [peer, run] of [['a new', merge], ['an old (00d9bfe)', oldMerge]]) {
  for (const deleter of ['the device that cleaned', 'the other device']) {
    test('deleting the cleaned note loses no file: ' + peer + ' peer, deleted on ' + deleter, () => {
      const { a, b } = cleaned(run);
      const d = deleter === 'the other device' ? b : a;
      d.app.notes = d.app.notes.filter((n) => n.id !== 'n');
      sync(a, b);
      sync(a, b);
      for (const x of [a, b]) {
        for (const id of ALL) assert.ok(alive(x, id), x.p.device + ' deleted ' + id);
        movesNothing(x);
      }
      assert.deepEqual(files(a, 'orig-n'), ALL);
      /* restore from the Trash: the note comes back with its files on both */
      ds.applyLocalWrite(d.p, SCHEMA, [{ type: 'restore', coll: 'notes', id: 'n' }], ++wall);
      sync(a, b);
      sync(b, a);
      for (const x of [a, b]) assert.deepEqual(files(x, 'n').sort(), ALL);
      assert.deepEqual(files(a, 'orig-n'), ALL);
    });
  }

  test('removing a file and deleting the cleaned note in one sync loses nothing still listed: ' + peer + ' peer', () => {
    const { a, b } = cleaned(run);
    byId(a, 'n').attachments = byId(a, 'n').attachments.filter((x) => x.id !== 'pdf');
    reconcile(a);
    a.app.notes = a.app.notes.filter((n) => n.id !== 'n');
    sync(a, b);
    assert.deepEqual(files(a, 'orig-n'), ALL);
    for (const id of ['img', 'rec']) assert.ok(alive(a, id) && alive(b, id), id);
  });
}

test('a file removed on the other device stays on the archived copy here', () => {
  const { a, b } = cleaned();
  byId(b, 'n').attachments = byId(b, 'n').attachments.filter((x) => x.id !== 'rec');
  sync(b, a);
  sync(b, a);
  assert.deepEqual(files(a, 'n'), ['img', 'pdf']);
  assert.deepEqual(files(b, 'n'), ['img', 'pdf']);
  assert.deepEqual(files(a, 'orig-n'), ALL);
  assert.deepEqual(files(b, 'orig-n'), []);
  assert.ok(!alive(a, 'rec'));
});

test('a move an older app made, with the old note gone, is applied and not read as a delete', () => {
  const a = replica('AAAAAAAA'), b = replica('BBBBBBBB', oldMerge);
  a.app.notes = [note('n', FILES())];
  sync(a, b);
  b.app.notes = [note('n', FILES()), note('orig-n', FILES(), { archived: true })];   // the old app's cleanup moves them
  reconcile(b);
  b.app.notes = b.app.notes.filter((n) => n.id !== 'n');
  sync(b, a);
  assert.deepEqual(files(a, 'orig-n').sort(), ALL);
  for (const id of ALL) assert.ok(alive(a, id) && alive(b, id), id);
});

test('owner: first unarchived lister when the record names none of them, and one note never lists an id twice', () => {
  const a = replica('AAAAAAAA'), b = replica('BBBBBBBB');
  a.app.notes = [note('old', [att('img', 'p.png')], { archived: true }), note('live', [att('img', 'p.png'), att('img', 'p.png')]), note('later', [att('img', 'p.png')])];
  sync(a, b);
  assert.equal(ownerOf(b, 'img'), 'live');
  assert.deepEqual([files(a, 'old'), files(a, 'live'), files(a, 'later')], [['img'], ['img'], ['img']]);
  assert.deepEqual([files(b, 'old'), files(b, 'live'), files(b, 'later')], [[], ['img'], []]);
  /* the named owner stays the owner even when it is archived and another note comes first */
  byId(a, 'live').archived = true;
  sync(a, b);
  assert.equal(ownerOf(b, 'img'), 'live');
  /* every list drops it: then, and only then, it is deleted */
  for (const n of a.app.notes) n.attachments = [];
  sync(a, b);
  assert.ok(!ds.isVisible(a.p.state.colls.atts.img));
  assert.deepEqual(files(b, 'live'), []);
});
