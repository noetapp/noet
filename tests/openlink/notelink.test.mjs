// #note=<id> links ("Copy link for agent"): parsing, link shape, hold + late-sync open (source-app/noet-openlink.js).
//   node --test tests/openlink/notelink.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OL = require(new URL('../../source-app/noet-openlink.js', import.meta.url).pathname);

test('parseNoteRef: id from a full URL, a hash, or nothing', () => {
  assert.equal(OL.parseNoteRef('https://homeserver.example-tailnet.ts.net:5553/#note=n1730000000000'), 'n1730000000000');
  assert.equal(OL.parseNoteRef('#note=abc-123&x=1'), 'abc-123');
  assert.equal(OL.parseNoteRef('#note=a%20b'), 'a b');
  assert.equal(OL.parseNoteRef('#link=tok'), null);
  assert.equal(OL.parseNoteRef('#note='), null);
  assert.equal(OL.parseNoteRef('#note=clipboard'), null);
  assert.equal(OL.parseNoteRef(undefined), null);
});

/* the personal copy's origin comes from sync config (appUrl, your deployment's sync-config.js), passed in */
const APP = 'https://homeserver.example-tailnet.ts.net:5553';
test('linkFor: own https ts.net origin, else the configured personal copy (appUrl)', () => {
  const HOMESERVER = APP + '/#note=n42';
  assert.equal(OL.linkFor('n42', { protocol: 'https:', hostname: 'devbox.example-tailnet.ts.net', origin: 'https://devbox.example-tailnet.ts.net:5553' }, '', APP), 'https://devbox.example-tailnet.ts.net:5553/#note=n42');
  assert.equal(OL.linkFor('n42', { protocol: 'https:', hostname: 'noet.online', origin: 'https://noet.online' }, '', APP), HOMESERVER);
  assert.equal(OL.linkFor('n42', { protocol: 'capacitor:', hostname: 'localhost', origin: 'capacitor://localhost' }, '', APP), HOMESERVER);
  assert.equal(OL.linkFor('n42', { protocol: 'file:', hostname: '', origin: 'null' }, '', APP), HOMESERVER);
  assert.equal(OL.linkFor('n42', { protocol: 'http:', hostname: 'x.ts.net', origin: 'http://x.ts.net' }, '', APP), HOMESERVER);
});

test('linkFor: with no configured personal copy (clean install) the link names the page itself, no host of ours', () => {
  assert.equal(OL.linkFor('n42', { protocol: 'https:', hostname: 'notes.example', origin: 'https://notes.example' }), 'https://notes.example/#note=n42');
  assert.equal(OL.linkFor('n42', { protocol: 'http:', hostname: 'localhost', origin: 'http://localhost:8080' }, undefined), 'http://localhost:8080/#note=n42');
  assert.ok(!OL.linkFor('n42', { protocol: 'https:', hostname: 'notes.example', origin: 'https://notes.example' }).includes('example-tailnet'));
  assert.equal(OL.linkFor('n42', { protocol: 'file:', hostname: '', origin: 'null' }), null);
});

test('linkFor: a work-Mac profile on loopback links to its own copy, whatever appUrl says', () => {
  assert.equal(OL.linkFor('n42', { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:4321' }, 'work-agents', APP), 'http://127.0.0.1:4321/#note=n42');
});

function noteCtl(have) {
  const log = { opened: [], missing: [], timers: [] };
  const present = new Set(have);
  const ctl = OL.controller({
    notes: () => [], textOf: () => '', search() {},
    hasNote: (id) => present.has(id),
    open: (id) => log.opened.push(id),
    missing: (id) => log.missing.push(id),
    schedule: (fn) => log.timers.push(fn),
    tries: 3
  });
  return { ctl, log, present };
}

test('handleNote: held until ready, then opens the note', () => {
  const { ctl, log } = noteCtl(['n1']);
  assert.equal(ctl.handleNote('#note=n1'), true);
  assert.deepEqual(log.opened, []);
  ctl.ready();
  assert.deepEqual(log.opened, ['n1']);
});

test('handleNote: a note that arrives by cloud sync later is opened; never arriving is a quiet miss', () => {
  const a = noteCtl([]); a.ctl.ready();
  a.ctl.handleNote('#note=late');
  a.present.add('late'); a.log.timers.shift()();
  assert.deepEqual(a.log.opened, ['late']);
  assert.deepEqual(a.log.missing, []);
  const b = noteCtl([]); b.ctl.ready();
  b.ctl.handleNote('#note=ghost');
  while (b.log.timers.length) b.log.timers.shift()();
  assert.deepEqual(b.log.opened, []);
  assert.deepEqual(b.log.missing, ['ghost']);
});

test('handleNote: not a note link -> false, nothing happens', () => {
  const { ctl, log } = noteCtl(['n1']); ctl.ready();
  assert.equal(ctl.handleNote('#link=abc'), false);
  assert.deepEqual(log.opened, []);
});
