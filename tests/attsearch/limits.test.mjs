// What a hostile file may cost: the docx unpacking caps and the PDF text cap (source-app/noet-attsearch.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { deflateRawSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const Zip = require('../../source-app/noet-zip.js');
globalThis.NoetZip = Zip;
globalThis.self = globalThis;
// the caps act before and between parsing: an empty document is all the parser has to give
globalThis.DOMParser = class { parseFromString() { return { getElementsByTagName: () => [], documentElement: { firstElementChild: null } }; } };
const S = require('../../source-app/noet-attsearch.js');
const MB = 1024 * 1024;

/* `lie`: the size the headers claim, instead of the real one */
function docx(parts, lie) {
  const locals = [], central = []; let off = 0;
  for (const [name, data] of parts) {
    const packed = deflateRawSync(data), n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(Zip.crc32(data), 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(lie ?? data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); h.copy(c, 8, 6, 30); c.writeUInt32LE(off, 42);
    locals.push(h, n, packed); central.push(c, n); off += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(parts.length, 8); end.writeUInt16LE(parts.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return new Blob([Buffer.concat([...locals, cd, end])]);
}
const read = (blob) => S.extract('docx', blob);

test('a part that inflates far past what its header claims is stopped at the cap', async () => {
  const bomb = docx([['word/document.xml', Buffer.alloc(80 * MB)]], 100);
  assert.ok(bomb.size < MB, 'a small file');
  await assert.rejects(read(bomb), { code: 'unpacked' });
});

test('parts that are each under the cap are bounded together', async () => {
  const part = Buffer.alloc(40 * MB);
  await assert.rejects(read(docx([['word/document.xml', part], ['word/header1.xml', part], ['word/header2.xml', part]])), { code: 'unpacked' });
});

test('the number of parts is bounded', async () => {
  const parts = [['word/document.xml', Buffer.from('<a/>')]];
  for (let i = 0; i < 300; i++) parts.push(['word/header' + i + '.xml', Buffer.from('<a/>')]);
  await assert.rejects(read(docx(parts)), { code: 'unpacked' });
});

test('an ordinary docx still reads', async () => {
  await read(docx([['word/document.xml', Buffer.from('<a/>')], ['word/footer1.xml', Buffer.from('<a/>')]]));
});

test('a PDF page stops being read at the text cap', { timeout: 20000 }, async () => {
  let chunks = 0, cancelled = false;
  const page = {
    cleanup() {},
    streamTextContent: () => ({ getReader: () => ({
      // a page with no end in sight (bounded here so that code without the cap fails, not hangs)
      read: async () => (++chunks > 100 ? { done: true } : { done: false, value: { items: [{ str: 'x'.repeat(MB), hasEOL: false }] } }),
      cancel: async (reason) => { assert.ok(reason instanceof Error, 'pdf.js requires a reason'); cancelled = true; }
    }) })
  };
  const lib = { getDocument: () => ({ promise: Promise.resolve({ numPages: 3, getPage: async () => page }), destroy: async () => {} }) };
  const out = await S.readPdf(lib, new Uint8Array(1));
  assert.ok(out.length <= 4e6 + MB + 8, String(out.length));
  assert.equal(chunks, 4);
  assert.equal(cancelled, true);
});
