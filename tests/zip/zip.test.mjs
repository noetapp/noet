// Import's zip reader (source-app/noet-zip.js). No browser:  node --test tests/zip/*.test.mjs
// The archives are built here byte by byte (stored, deflated, data-descriptor, encrypted, an
// unknown method), plus — where the machine has them — by the real tools people use: Info-ZIP
// `zip` and Finder's Compress (`ditto -c -k`), which streams with data descriptors.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Z = require(new URL('../../source-app/noet-zip.js', import.meta.url).pathname);

const enc = new TextEncoder();
const MD = '# Reset a locked-out user password\n\nOpen Active Directory Users and Computers.\n\n{{attachment:11111111-2222-4333-8444-555555555555|step-1.png|large}}\n';

/* a zip writer with the knobs the tests need. each file: { name, data, method: 0|8|12,
   descriptor (sizes 0 in the local header + a data descriptor), encrypted, badCrc } */
function makeZip(files, opts = {}) {
  const parts = [], central = [];
  let off = 0;
  const h16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
  const h32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
  for (const f of files) {
    const data = Buffer.from(f.data);
    const method = f.method == null ? 8 : f.method;
    const body = method === 8 ? zlib.deflateRawSync(data) : method === 12 ? Buffer.from('BZh9-not-really') : data;
    const crc = f.badCrc ? 0x12345678 : zlib.crc32(data);
    const flags = (f.descriptor ? 8 : 0) | (f.encrypted ? 1 : 0) | 0x800;
    const name = Buffer.from(f.name, 'utf8');
    const local = Buffer.concat([h32(0x04034b50), h16(20), h16(flags), h16(method), h16(0), h16(0),
      h32(f.descriptor ? 0 : crc), h32(f.descriptor ? 0 : body.length), h32(f.descriptor ? 0 : data.length), h16(name.length), h16(0), name]);
    const desc = f.descriptor ? Buffer.concat([h32(0x08074b50), h32(crc), h32(body.length), h32(data.length)]) : Buffer.alloc(0);
    parts.push(local, body, desc);
    central.push(Buffer.concat([h32(0x02014b50), h16(20), h16(20), h16(flags), h16(method), h16(0), h16(0),
      h32(crc), h32(body.length), h32(data.length), h16(name.length), h16(0), h16(0), h16(0), h16(0), h32(0), h32(off), name]));
    off += local.length + body.length + desc.length;
  }
  const cd = Buffer.concat(central);
  const comment = Buffer.from(opts.comment || '');
  const end = Buffer.concat([h32(0x06054b50), h16(0), h16(0), h16(files.length), h16(files.length), h32(cd.length), h32(off), h16(comment.length), comment]);
  return new Uint8Array(opts.noCentral ? Buffer.concat(parts) : Buffer.concat([...parts, cd, end]));
}
const text = (u8) => new TextDecoder().decode(u8);

test('stored entries read back as before', async () => {
  const z = makeZip([{ name: 'Notes/a.md', data: enc.encode('# A\n\nstored'), method: 0 }]);
  const r = await Z.readAll(z);
  assert.equal(r.failed.length, 0);
  assert.deepEqual(r.files.map((f) => [f.name, text(f.data)]), [['Notes/a.md', '# A\n\nstored']]);
});

test('deflated entries (every normal zip tool) are inflated', async () => {
  const png = zlib.deflateSync(Buffer.alloc(4000, 7));   // compressible binary payload
  const z = makeZip([
    { name: 'how-to.md', data: enc.encode(MD) },
    { name: '__migration/manifest.json', data: enc.encode('[{"id":"11111111-2222-4333-8444-555555555555","name":"step-1.png","type":"image/png"}]') },
    { name: '__migration/11111111-2222-4333-8444-555555555555__step-1.png', data: png }
  ]);
  const r = await Z.readAll(z);
  assert.equal(r.failed.length, 0, JSON.stringify(r.failed));
  assert.equal(r.files.length, 3);
  assert.equal(text(r.files[0].data), MD);
  assert.deepEqual(Buffer.from(r.files[2].data), png, 'the image payload comes back byte for byte');
});

test('data descriptors (sizes 0 in the local header, as Finder writes) are read from the central directory', async () => {
  const z = makeZip([{ name: 'a.md', data: enc.encode('# A\n\none'), descriptor: true }, { name: 'b.md', data: enc.encode('# B\n\ntwo'), descriptor: true }]);
  const r = await Z.readAll(z);
  assert.deepEqual(r.files.map((f) => text(f.data)), ['# A\n\none', '# B\n\ntwo']);
});

test('a trailing zip comment does not hide the central directory', async () => {
  const z = makeZip([{ name: 'a.md', data: enc.encode('# A') }], { comment: 'made by a tool that signs its archives' });
  assert.deepEqual((await Z.readAll(z)).files.map((f) => f.name), ['a.md']);
});

test('what cannot be read is reported with a reason, never dropped', async () => {
  const z = makeZip([
    { name: 'ok.md', data: enc.encode('# ok') },
    { name: 'secret.md', data: enc.encode('# s'), encrypted: true },
    { name: 'bz.md', data: enc.encode('# b'), method: 12 },
    { name: 'bad.md', data: enc.encode('# bad'), badCrc: true }
  ]);
  const r = await Z.readAll(z);
  assert.deepEqual(r.files.map((f) => f.name), ['ok.md']);
  assert.deepEqual(r.failed.map((f) => f.name + ': ' + f.why), [
    'secret.md: password-protected',
    'bz.md: compressed in a format noet cannot read (method 12)',
    'bad.md: damaged (checksum does not match)'
  ]);
});

test('folders and Finder junk are neither files nor failures', async () => {
  const z = makeZip([
    { name: 'Guide/', data: new Uint8Array(0), method: 0 },
    { name: 'Guide/one.md', data: enc.encode('# one') },
    { name: '__MACOSX/Guide/._one.md', data: enc.encode('rsrc') },
    { name: 'Guide/.DS_Store', data: enc.encode('ds') }
  ]);
  const r = await Z.readAll(z);
  assert.deepEqual(r.files.map((f) => f.name), ['Guide/one.md']);
  assert.equal(r.failed.length, 0);
});

test('no central directory (a cut-short download): stored and sized entries still read, a streamed one is reported', async () => {
  const z = makeZip([{ name: 'a.md', data: enc.encode('# A'), method: 0 }, { name: 'b.md', data: enc.encode('# B'), descriptor: true }], { noCentral: true });
  const r = await Z.readAll(z);
  assert.deepEqual(r.files.map((f) => f.name), ['a.md']);
  assert.deepEqual(r.failed.map((f) => f.name + ': ' + f.why), ['b.md: its size is not recorded']);
});

test('not a zip at all throws', async () => {
  await assert.rejects(() => Z.readAll(enc.encode('# just markdown, renamed .zip')), /not a zip/);
});

test('crc32 matches zlib', () => {
  const b = Buffer.from('Reset Password... (Active Directory)');
  assert.equal(Z.crc32(b), zlib.crc32(b));
});

/* the real tools, when this machine has them */
const has = (bin) => { try { execFileSync('/usr/bin/which', [bin], { stdio: 'ignore' }); return true; } catch (e) { return false; } };
function toolZip(make) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'noet-zip-test-'));
  try {
    const src = path.join(dir, 'Windows admin');
    mkdirSync(path.join(src, '__migration'), { recursive: true });
    writeFileSync(path.join(src, 'Reset a password.md'), MD + '\n' + 'Step text. '.repeat(200));
    writeFileSync(path.join(src, '__migration', '11111111-2222-4333-8444-555555555555__step-1.png'), zlib.deflateSync(Buffer.alloc(9000, 3)));
    const out = path.join(dir, 'bundle.zip');
    make(src, out, dir);
    return new Uint8Array(readFileSync(out));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test('a zip made by Info-ZIP `zip -r` (deflated) imports every file', { skip: !has('zip') }, async () => {
  const z = toolZip((src, out, dir) => execFileSync('zip', ['-r', '-q', out, 'Windows admin'], { cwd: dir }));
  const methods = Z.entries(z).filter((e) => !e.dir).map((e) => e.method);
  assert.ok(methods.includes(8), 'the tool really deflated something (' + methods + ')');
  const r = await Z.readAll(z);
  assert.equal(r.failed.length, 0, JSON.stringify(r.failed));
  assert.deepEqual(r.files.map((f) => f.name).sort(), ['Windows admin/Reset a password.md', 'Windows admin/__migration/11111111-2222-4333-8444-555555555555__step-1.png']);
  assert.ok(text(r.files.find((f) => /\.md$/.test(f.name)).data).startsWith('# Reset a locked-out user password'));
});
test('a zip made by Finder\'s Compress (`ditto -c -k`, data descriptors) imports every file', { skip: !existsSync('/usr/bin/ditto') }, async () => {
  const z = toolZip((src, out) => execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', src, out]));
  const es = Z.entries(z).filter((e) => !e.dir);
  assert.ok(es.some((e) => e.method === 8 && (e.flags & 8)), 'deflated with data descriptors, as Finder writes');
  const r = await Z.readAll(z);
  assert.equal(r.failed.length, 0, JSON.stringify(r.failed));
  assert.equal(r.files.filter((f) => /\.md$/.test(f.name)).length, 1);
  assert.equal(r.files.filter((f) => /__step-1\.png$/.test(f.name)).length, 1);
});
