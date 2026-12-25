/* Reading .zip files for Import (2026-11-05, the owner: "Import ordinary zips: right now compressed
   zips are skipped without a word").

   The old reader walked LOCAL headers and kept only STORED entries (method 0). Every zip a person
   or an agent makes with a normal tool (Finder's Compress, `zip`, Python's zipfile, Windows'
   "Send to › Compressed folder") DEFLATES its entries (method 8), so a whole how-to bundle
   imported nothing, and its __migration/ images were dropped too, silently. Finder and other
   streaming writers also leave the local header's sizes at 0 (flag bit 3, a data descriptor
   follows the data), so the local-header walk cannot even find the next entry.

   THE RULE: entries come from the CENTRAL DIRECTORY (the end-of-central-directory record → one
   record per entry, with the real sizes and the local header's offset). Only when there is no
   readable central directory (a truncated download) do we fall back to walking local headers.
     method 0 (stored)  -> the bytes as they are
     method 8 (deflate) -> DecompressionStream('deflate-raw'), the browser's own inflater
     anything else, an encrypted entry, a size or checksum that does not match, or a browser
     without DecompressionStream -> the entry is NOT imported and the reason is returned, so the
     importer can say what it left out instead of dropping it.
   ZIP64 archives (over 4 GB or 65,535 entries) are reported, not read.

   Pure functions over a Uint8Array; no DOM. node tests: tests/zip/zip.test.mjs. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NoetZip = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIG_LOCAL = 0x04034b50, SIG_CENTRAL = 0x02014b50, SIG_END = 0x06054b50;
  const u16 = (b, i) => b[i] | (b[i + 1] << 8);
  const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

  let _crcT = null;
  /* `prev` carries on a checksum over the next piece of the same data */
  function crc32(b, prev) {
    if (!_crcT) {
      _crcT = new Uint32Array(256);
      for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; _crcT[n] = c >>> 0; }
    }
    let c = ((prev || 0) ^ 0xFFFFFFFF) >>> 0;
    for (let i = 0; i < b.length; i++) c = _crcT[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* names: UTF-8 when flag bit 11 says so (and in practice almost always); a decoder that does
     not throw, so an odd CP437 name still yields something to report */
  const decodeName = (bytes) => { try { return new TextDecoder('utf-8').decode(bytes); } catch (e) { return String.fromCharCode.apply(null, bytes); } };

  /* the end-of-central-directory record: the last SIG_END within the final 64 KB + 22 bytes
     (a zip comment can sit after it) */
  function findEnd(b) {
    const stop = Math.max(0, b.length - 22 - 0xFFFF);
    for (let i = b.length - 22; i >= stop; i--) if (u32(b, i) === SIG_END) return i;
    return -1;
  }

  /* every entry of the archive: { name, method, flags, csize, usize, crc, offset (local
     header), dir, encrypted, zip64 }. Throws Error('not a zip') when nothing can be read. */
  function entries(b) {
    const end = findEnd(b);
    if (end >= 0) {
      const count = u16(b, end + 10), cdSize = u32(b, end + 12), cdOff = u32(b, end + 16);
      if (count === 0xFFFF || cdOff === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
        const e = new Error('too large (ZIP64)'); e.zip64 = true; throw e;
      }
      if (count === 0) return [];
      if (cdOff + cdSize <= b.length) {
        const out = [];
        let i = cdOff;
        for (let k = 0; k < count && i + 46 <= b.length && u32(b, i) === SIG_CENTRAL; k++) {
          const flags = u16(b, i + 8), method = u16(b, i + 10), crc = u32(b, i + 16);
          const csize = u32(b, i + 20), usize = u32(b, i + 24);
          const nlen = u16(b, i + 28), elen = u16(b, i + 30), clen = u16(b, i + 32);
          const offset = u32(b, i + 42);
          const name = decodeName(b.subarray(i + 46, i + 46 + nlen));
          out.push({ name, method, flags, csize, usize, crc, offset, dir: /\/$/.test(name),
            encrypted: !!(flags & 1), zip64: csize === 0xFFFFFFFF || usize === 0xFFFFFFFF || offset === 0xFFFFFFFF });
          i += 46 + nlen + elen + clen;
        }
        if (out.length) return out;
      }
    }
    return walkLocal(b);
  }

  /* fallback for an archive with no readable central directory: the local headers in order.
     An entry whose sizes live in a data descriptor (flag bit 3, sizes 0 here) cannot be
     measured this way: it ends the walk, reported as unreadable. */
  function walkLocal(b) {
    const out = [];
    let i = 0;
    while (i + 30 <= b.length && u32(b, i) === SIG_LOCAL) {
      const flags = u16(b, i + 6), method = u16(b, i + 8), crc = u32(b, i + 14);
      const csize = u32(b, i + 18), usize = u32(b, i + 22);
      const nlen = u16(b, i + 26), elen = u16(b, i + 28);
      const name = decodeName(b.subarray(i + 30, i + 30 + nlen));
      const sized = !(flags & 8) || csize > 0;
      out.push({ name, method, flags, csize, usize, crc, offset: i, dir: /\/$/.test(name), encrypted: !!(flags & 1), zip64: false, unsized: !sized });
      if (!sized) break;
      i += 30 + nlen + elen + csize;
    }
    if (!out.length) throw new Error('not a zip');
    return out;
  }

  /* `max` (optional): the bytes are counted as they unpack, and unpacking stops past it, whatever
     size the headers claim */
  async function inflateRaw(data, max) {
    if (typeof DecompressionStream === 'undefined') { const e = new Error('this browser cannot open compressed zips'); e.noInflate = true; throw e; }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([data]).stream().pipeThrough(ds);
    if (max === undefined) return new Uint8Array(await new Response(stream).arrayBuffer());
    const reader = stream.getReader(), chunks = [];
    let n = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) { reader.cancel().catch(() => {}); throw Object.assign(new Error('too large once unpacked'), { tooBig: true }); }
      chunks.push(value);
    }
    const out = new Uint8Array(n);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }

  /* one entry's bytes. Throws with a short, plain reason (it becomes the import's report). */
  async function read(b, e, max) {
    if (e.zip64) throw new Error('too large (ZIP64)');
    if (e.encrypted) throw new Error('password-protected');
    if (e.unsized) throw new Error('its size is not recorded');
    if (e.method !== 0 && e.method !== 8) throw new Error('compressed in a format noet cannot read (method ' + e.method + ')');
    const at = e.offset;
    if (at + 30 > b.length || u32(b, at) !== SIG_LOCAL) throw new Error('damaged (no local header)');
    const start = at + 30 + u16(b, at + 26) + u16(b, at + 28);
    if (start + e.csize > b.length) throw new Error('damaged (cut short)');
    const raw = b.subarray(start, start + e.csize);
    let data;
    if (max !== undefined && e.method === 0 && raw.length > max) throw Object.assign(new Error('too large once unpacked'), { tooBig: true });
    if (e.method === 0) data = raw.slice();
    else {
      try { data = await inflateRaw(raw, max); }
      catch (err) { if (err && (err.noInflate || err.tooBig)) throw err; throw new Error('damaged (could not decompress)'); }
    }
    if (data.length !== e.usize || crc32(data) !== e.crc) throw new Error('damaged (checksum does not match)');
    return data;
  }

  /* entries a person never meant as content: Finder's resource forks and folder settings */
  const junk = (name) => /(^|\/)__MACOSX\//.test(name) || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name) || /(^|\/)\._/.test(name);

  /* the whole archive: { files: [{ name, data }], failed: [{ name, why }] }. Folders and junk
     are left out of both lists. Throws Error('not a zip') / zip64 for an unreadable archive. */
  async function readAll(b) {
    const files = [], failed = [];
    for (const e of entries(b)) {
      if (e.dir || junk(e.name)) continue;
      try { files.push({ name: e.name, data: await read(b, e) }); }
      catch (err) { failed.push({ name: e.name, why: (err && err.message) || 'unreadable' }); }
    }
    return { files, failed };
  }

  /* ---- archives too big to hold in memory (Export all of a large library) ---- */

  /* a Blob's size and checksum, read a piece at a time */
  async function crcOfBlob(blob) {
    const r = blob.stream().getReader();
    let crc = 0, size = 0;
    for (;;) {
      const { done, value } = await r.read();
      if (done) return { crc, size };
      crc = crc32(value, crc); size += value.length;
    }
  }

  const u64 = (b, i) => u32(b, i) + u32(b, i + 4) * 0x100000000;

  /* a zip as a Blob/File (ZIP64 too): only its directory is read now; -> [{ name, size, dir,
     blob() }] where blob() is a slice of the archive (stored) or the inflated bytes */
  async function openBlob(file) {
    const at = async (from, n) => new Uint8Array(await file.slice(from, from + n).arrayBuffer());
    const tailFrom = Math.max(0, file.size - (22 + 0xFFFF));
    const tail = await at(tailFrom, file.size - tailFrom);
    const end = findEnd(tail);
    if (end < 0) throw new Error('not a zip');
    let count = u16(tail, end + 10), cdSize = u32(tail, end + 12), cdOff = u32(tail, end + 16);
    if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOff === 0xFFFFFFFF) {
      const loc = await at(tailFrom + end - 20, 20);
      if (loc.length < 20 || u32(loc, 0) !== 0x07064b50) throw new Error('not a zip');
      const rec = await at(u64(loc, 8), 56);
      if (rec.length < 56 || u32(rec, 0) !== 0x06064b50) throw new Error('not a zip');
      count = u64(rec, 32); cdSize = u64(rec, 40); cdOff = u64(rec, 48);
    }
    if (cdOff + cdSize > file.size) throw new Error('not a zip');
    const cd = await at(cdOff, cdSize), out = [];
    for (let i = 0; out.length < count; ) {
      if (i + 46 > cd.length || u32(cd, i) !== SIG_CENTRAL) throw new Error('not a zip');
      const flags = u16(cd, i + 8), method = u16(cd, i + 10), crc = u32(cd, i + 16);
      let csize = u32(cd, i + 20), size = u32(cd, i + 24), offset = u32(cd, i + 42);
      const nlen = u16(cd, i + 28), elen = u16(cd, i + 30), clen = u16(cd, i + 32);
      const name = decodeName(cd.subarray(i + 46, i + 46 + nlen));
      for (let x = i + 46 + nlen; x + 4 <= i + 46 + nlen + elen; x += 4 + u16(cd, x + 2)) {
        if (u16(cd, x) !== 1) continue;
        let p = x + 4;   // only the fields that overflowed are present, in this order
        if (size === 0xFFFFFFFF) { size = u64(cd, p); p += 8; }
        if (csize === 0xFFFFFFFF) { csize = u64(cd, p); p += 8; }
        if (offset === 0xFFFFFFFF) offset = u64(cd, p);
      }
      out.push({ name, size, crc, dir: /\/$/.test(name), blob: async () => {
        if (flags & 1) throw new Error(name + ' is encrypted');
        const h = await at(offset, 30);
        if (h.length < 30 || u32(h, 0) !== SIG_LOCAL) throw new Error(name + ' is damaged');
        const from = offset + 30 + u16(h, 26) + u16(h, 28);
        if (from + csize > file.size) throw new Error(name + ' is cut short');
        const raw = file.slice(from, from + csize);
        if (method === 0) return raw;
        if (method !== 8 || typeof DecompressionStream === 'undefined') throw new Error(name + ' uses a compression this browser cannot read');
        const data = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        if (data.size !== size) throw new Error(name + ' is damaged');
        return data;
      } });
      i += 46 + nlen + elen + clen;
    }
    return out;
  }

  return { entries, read, readAll, openBlob, crcOfBlob, crc32, junk };
});
