/* noet-attsearch — search inside attached PDF, Word and text files.
   Each device reads its own copy of a file and keeps the text in its own IndexedDB database
   (`noet-attsearch`). Nothing here is synced or backed up, and nothing here writes to a note:
   losing the database costs a rebuild. window.NoetAttSearch in the app, module.exports in node. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NoetAttSearch = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const EXTRACTOR_V = 1;          // raise it and every file is read again
  const MAX_CHARS = 4e6;          // text kept per file
  const MB = 1024 * 1024;
  const LIMITS = { pdf: [200, 75], docx: [200, 75], text: [5, 5], html: [5, 5] };   // [computer, phone], MB
  // unpacked, counted while unpacking (a zip's headers can claim any size): one part, all parts, how many
  const DOCX_PART_MAX = 50 * MB, DOCX_TOTAL_MAX = 100 * MB, DOCX_PARTS_MAX = 200;
  const FILE_QUERY_MIN = 2;       // file contents are searched from this many characters
  const READ_TIMEOUT = 5 * 60 * 1000;
  const PDF_SRC = './pdf.min.js', PDF_WORKER = './pdf.worker.min.js';

  /* ---------------- matching (pure) ---------------- */

  const norm = (s) => String(s || '').replace(/[\s\u00a0\u200b\ufeff]+/g, ' ').trim().toLowerCase();

  /* q: a normalised query -> what the matching below needs, worked out once per keystroke */
  const query = (raw) => {
    const q = norm(raw);
    return { q, terms: q ? Array.from(new Set(q.split(' '))) : [], files: q.length >= FILE_QUERY_MIN };
  };

  /* does a file's text hold `w`? remembered per file, so a re-render does not scan megabytes again */
  const has = (file, w) => {
    const memo = file.memo || (file.memo = new Map());
    let v = memo.get(w);
    if (v === undefined) {
      if (memo.size > 40) memo.clear();
      v = file.lc.includes(w);
      memo.set(w, v);
    }
    return v;
  };

  /* one note against a query. `note`: { has(w) } over its title and text; `files`: [{ name, lc, text }].
     null = no match. rank 2 = the exact phrase somewhere, 1 = every word somewhere.
     file/word are set when the match needs a file: that file, and what to show from it. */
  const match = (qy, note, files) => {
    if (!qy.q) return null;
    if (note.has(qy.q)) return { rank: 2 };
    const fs = qy.files ? files || [] : [];
    for (const f of fs) if (has(f, qy.q)) return { rank: 2, file: f, word: qy.q };
    if (qy.terms.length < 2) return null;
    const missing = qy.terms.filter((w) => !note.has(w));
    if (!missing.length) return { rank: 1 };
    let first = null;
    for (const w of missing) {
      const f = fs.find((x) => has(x, w));
      if (!f) return null;
      if (!first) first = { file: f, word: w };
    }
    return { rank: 1, file: first.file, word: first.word };
  };

  /* "In manual.pdf: …reset the hub by holding…" */
  const snippet = (hit) => {
    if (!hit || !hit.file) return '';
    const f = hit.file;
    const src = f.text.length === f.lc.length ? f.text : f.lc;   // a few letters change length when lowercased
    const at = Math.max(0, f.lc.indexOf(hit.word));
    let from = Math.max(0, at - 24);
    if (from > 0) { const sp = src.indexOf(' ', from); if (sp >= 0 && sp < at) from = sp + 1; }
    const to = Math.min(src.length, at + hit.word.length + 90);
    let name = String(f.name || 'file');
    if (name.length > 34) name = name.slice(0, 20) + '…' + name.slice(-12);
    return 'In ' + name + ': ' + (from > 0 ? '…' : '') + src.slice(from, to).trim() + (to < src.length ? '…' : '');
  };

  /* ---------------- which files, and what the panel says ---------------- */

  const kindOf = (meta) => {
    const type = String((meta && meta.type) || '').toLowerCase().split(';')[0].trim();
    const ext = (/\.([a-z0-9]+)$/i.exec((meta && meta.name) || '') || [])[1];
    const e = (ext || '').toLowerCase();
    if (e === 'pdf' || type === 'application/pdf') return 'pdf';
    if (e === 'docx' || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
    if (e === 'html' || e === 'htm' || type === 'text/html') return 'html';
    if (['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'xml', 'yaml', 'yml'].includes(e)) return 'text';
    if (type.startsWith('text/') || type === 'application/json') return 'text';
    return '';
  };
  const limitFor = (kind, phone) => LIMITS[kind][phone ? 1 : 0] * MB;
  const tooBig = (meta, phone) => (meta.size || 0) > limitFor(kindOf(meta), phone);
  const current = (rec, meta) => !!rec && rec.v === EXTRACTOR_V && rec.size === (meta.size || 0);
  /* a file the app died on twice is left alone */
  const gaveUp = (rec) => rec.state === 'trying' && rec.tries >= 2;
  const isDone = (rec, meta) => current(rec, meta) && (rec.state !== 'trying' || gaveUp(rec));

  const message = (state, kind, phone) => {
    switch (state) {
      case 'read': return 'Searchable';
      case 'waiting': return 'Waiting to be read';
      case 'empty': return kind === 'pdf' ? 'No text found. This may be a scan, so search can\'t see inside it.' : 'No text found in this file.';
      case 'password': return 'Password protected, so search can\'t read it.';
      case 'toobig': return 'Too large to search on this ' + (phone ? 'phone' : 'computer') + ' (limit ' + LIMITS[kind][phone ? 1 : 0] + ' MB).';
      case 'unpacked': return 'Too large to search once unpacked.';
      case 'failed': return 'Could not be read for search. The file itself is untouched.';
      case 'unsupported': return 'Searching ' + (kind === 'pdf' ? 'PDFs' : 'Word files') + ' needs a newer ' + (phone ? 'iOS' : 'browser') + ' version.';
      default: return '';
    }
  };

  /* ---------------- extraction ---------------- */

  const fail = (code, msg) => Object.assign(new Error(msg || code), { code });
  const clip = (s) => String(s || '').replace(/[\s\u00a0\u200b\ufeff\u0000]+/g, ' ').trim().slice(0, MAX_CHARS);

  const decodeText = (bytes) => {
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
    const s = new TextDecoder(utf16 || 'utf-8').decode(bytes);
    // a binary file under a text name has NULs: it has no text to search
    return !utf16 && s.slice(0, 4000).includes('\u0000') ? '' : s;
  };

  /* an inert <template>: nothing is fetched and nothing runs */
  const htmlText = (s) => {
    const tpl = document.createElement('template');
    tpl.innerHTML = s.replace(/<(\/(p|div|li|h[1-6]|tr|td|th|blockquote|pre)|br)\b/gi, ' $&');
    tpl.content.querySelectorAll('script,style').forEach((e) => e.remove());
    return tpl.content.textContent;
  };

  const docxText = async (bytes) => {
    const Zip = root.NoetZip;
    // a password-protected .docx is an OLE container, not a zip
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) throw fail('password');
    const parts = Zip.entries(bytes).filter((e) => /^word\/(document|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(e.name))
      .sort((a, b) => (b.name === 'word/document.xml') - (a.name === 'word/document.xml'));
    if (!parts.length || parts[0].name !== 'word/document.xml') throw fail('failed', 'not a Word document');
    if (parts.length > DOCX_PARTS_MAX) throw fail('unpacked');
    let out = '', unpacked = 0;
    for (const e of parts) {
      if (e.encrypted) throw fail('password');
      let data;
      try { data = await Zip.read(bytes, e, Math.min(DOCX_PART_MAX, DOCX_TOTAL_MAX - unpacked)); unpacked += data.length; } catch (err) {
        if (err.tooBig) throw fail('unpacked');
        if (typeof DecompressionStream === 'undefined') throw fail('unsupported');
        throw fail('failed', err.message);
      }
      const xml = new DOMParser().parseFromString(new TextDecoder().decode(data), 'application/xml');
      if (xml.getElementsByTagName('parsererror').length) throw fail('failed', 'bad xml');
      const walk = (node) => {
        for (let c = node.firstElementChild; c && out.length < MAX_CHARS; c = c.nextElementSibling) {
          const n = c.localName;
          if (n === 't') out += c.textContent;
          else if (n === 'tab' || n === 'br' || n === 'cr') out += ' ';
          else if (n !== 'Fallback') { walk(c); if (n === 'p') out += ' '; }   // Fallback repeats a text box
        }
      };
      walk(xml.documentElement);
      out += ' ';
    }
    return out;
  };

  /* pdf.js (vendored, legacy build) is loaded when the first PDF needs reading. A file that does
     not load is a network matter ('later'); an engine that cannot run it is 'unsupported'. */
  let pdfLib = null;
  const loadPdf = () => {
    if (pdfLib) return pdfLib;
    pdfLib = (async () => {
      const base = document.baseURI;
      for (const src of [PDF_SRC, PDF_WORKER]) {
        const r = await fetch(new URL(src, base)).catch(() => null);
        if (!r || !r.ok) throw fail('later', 'pdf.js not reachable');
        await r.arrayBuffer();
      }
      try {
        const lib = await import(new URL(PDF_SRC, base).href);
        lib.GlobalWorkerOptions.workerSrc = new URL(PDF_WORKER, base).href;
        const probe = await readPdf(lib, tinyPdf('noet'));
        if (probe.trim() !== 'noet') throw new Error('probe read ' + JSON.stringify(probe));
        return lib;
      } catch (e) {
        console.warn('noet: this engine cannot run pdf.js', e);
        throw fail('unsupported');
      }
    })();
    pdfLib.catch((e) => { if (e.code === 'later') pdfLib = null; });
    return pdfLib;
  };

  /* a one-page PDF with one word, to try the engine with before any of the user's files */
  const tinyPdf = (word) => {
    const stream = 'BT /F1 12 Tf 20 100 Td (' + word + ') Tj ET';
    const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>',
      '<</Length ' + stream.length + '>>stream\n' + stream + '\nendstream', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
    let pdf = '%PDF-1.4\n'; const at = [];
    objs.forEach((o, i) => { at.push(pdf.length); pdf += (i + 1) + ' 0 obj' + o + 'endobj\n'; });
    const xref = pdf.length;
    pdf += 'xref\n0 6\n0000000000 65535 f \n' + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
      'trailer<</Size 6/Root 1 0 R>>\nstartxref\n' + xref + '\n%%EOF';
    return new TextEncoder().encode(pdf);
  };

  /* text only, no rendering. getDocument takes the buffer over: `bytes` is unusable afterwards */
  const readPdf = async (lib, bytes) => {
    const task = lib.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, enableXfa: false, verbosity: 0 });
    let timer;
    const limit = new Promise((_, no) => { timer = setTimeout(() => no(fail('failed', 'took too long')), READ_TIMEOUT); });
    try {
      return await Promise.race([limit, (async () => {
        const doc = await task.promise;
        let out = '', bad = null;
        for (let p = 1; p <= doc.numPages && out.length < MAX_CHARS; p++) {
          try {
            const page = await doc.getPage(p);
            // getReader, not getTextContent: that one needs `for await` over a stream (newer WebKit only)
            const reader = page.streamTextContent().getReader();
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              for (const it of value.items) {
                if (out.length >= MAX_CHARS) break;
                if (it.str !== undefined) out += it.str + (it.hasEOL ? ' ' : '');
              }
              // one page can hold any amount of text: stop reading it (pdf.js wants a reason)
              if (out.length >= MAX_CHARS) { reader.cancel(new Error('enough text')).catch(() => {}); break; }
            }
            out += ' ';
            page.cleanup();
          } catch (e) { bad = e; }
        }
        if (bad && !out.trim()) throw bad;
        return out;
      })()]);
    } catch (e) {
      if (e && e.name === 'PasswordException') throw fail('password');
      throw e;
    } finally {
      clearTimeout(timer);
      task.destroy().catch(() => {});
    }
  };

  const extract = async (kind, blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (kind === 'pdf') return clip(await readPdf(await loadPdf(), bytes));
    if (kind === 'docx') return clip(await docxText(bytes));
    const s = decodeText(bytes);
    return clip(kind === 'html' ? htmlText(s) : s);
  };

  /* ---------------- the local index ---------------- */

  const DB = 'noet-attsearch';
  let dbp = null;
  const openDb = () => dbp || (dbp = new Promise((resolve) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'id' }); r.result.createObjectStore('text', { keyPath: 'id' }); };
      r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); resolve(r.result); };
      r.onerror = () => resolve(null);
    } catch (e) { resolve(null); }   // no IndexedDB: work in memory
  }));
  const tx = async (stores, mode, fn) => {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const t = db.transaction(stores, mode);
        const req = fn(t);
        t.oncomplete = () => resolve(req ? req.result : true);
        t.onerror = t.onabort = () => { console.warn('noet: search index not written/read', t.error); resolve(null); };
      } catch (e) { console.warn('noet: search index unavailable', e); resolve(null); }
    });
  };

  const meta = new Map();     // id -> { id, size, v, state, tries }
  const texts = new Map();    // id -> { text, lc, memo }, loaded at the first search
  let textsWanted = null;
  const later = new Map();    // id -> { at, n }: no bytes yet (network, not downloaded)
  const blocked = {};         // kind -> true: this engine cannot read it

  const holdText = (id, text) => { texts.set(id, { text, lc: text.toLowerCase() }); };
  const loadMeta = async () => {
    const rows = await tx(['meta'], 'readonly', (t) => t.objectStore('meta').getAll());
    for (const r of rows || []) meta.set(r.id, r);
  };
  const loadTexts = async () => {
    const rows = await tx(['text'], 'readonly', (t) => t.objectStore('text').getAll());
    for (const r of rows || []) if (!texts.has(r.id)) holdText(r.id, r.text);
  };
  const wantTexts = () => textsWanted || (textsWanted = Promise.all([loadMeta(), loadTexts()]).then(changed));
  const save = (rec, text) => {
    meta.set(rec.id, rec);
    if (text) holdText(rec.id, text); else texts.delete(rec.id);
    return tx(['meta', 'text'], 'readwrite', (t) => {
      t.objectStore('meta').put(rec);
      if (text) t.objectStore('text').put({ id: rec.id, text }); else t.objectStore('text').delete(rec.id);
    });
  };
  const forget = (ids) => {
    for (const id of ids) { meta.delete(id); texts.delete(id); later.delete(id); }
    return tx(['meta', 'text'], 'readwrite', (t) => {
      for (const id of ids) { t.objectStore('meta').delete(id); t.objectStore('text').delete(id); }
    });
  };

  /* ---------------- the queue ---------------- */

  let host = null;            // { notes(), activeId(), bytes(meta, note), phone(), ready(), changed(), say(text) }
  let pending = 0, reading = null, running = false, again = false, timer = null, loaded = false, lastInput = 0;
  let metaById = new Map();   // id -> meta of every searchable file in the library

  let notifyTimer = null;
  function changed() {
    if (notifyTimer || !host) return;
    notifyTimer = setTimeout(() => { notifyTimer = null; host.changed(); }, 250);
  }

  /* every searchable file once: the open note's first, then the newest notes' */
  const jobs = () => {
    const active = host.activeId();
    const notes = host.notes().slice().sort((a, b) => (b.id === active) - (a.id === active) || (b.updated || 0) - (a.updated || 0));
    const out = new Map();
    for (const note of notes) for (const a of note.attachments || []) if (a && a.id && !out.has(a.id) && kindOf(a)) out.set(a.id, { att: a, note });
    return out;
  };
  const readable = (att) => !blocked[kindOf(att)] && !tooBig(att, host.phone()) && !isDone(meta.get(att.id), att);
  const due = (att) => { const l = later.get(att.id); return !l || l.at <= Date.now(); };

  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  /* between files: wait for a moment with no typing, then for the browser to be idle */
  const idle = async () => {
    while (Date.now() - lastInput < 700) await pause(700);
    await new Promise((r) => (root.requestIdleCallback ? root.requestIdleCallback(r, { timeout: 1500 }) : setTimeout(r, 40)));
  };

  const defer = (id) => {
    const n = ((later.get(id) || {}).n || 0) + 1;
    later.set(id, { n, at: Date.now() + Math.min(n * n * 15000, 10 * 60000) });
  };

  const readOne = async ({ att, note }) => {
    let blob = null;
    try { blob = await host.bytes(att, note); } catch (e) { blob = null; }
    if (!blob) { defer(att.id); return; }   // not a failure of the file
    const kind = kindOf(att), size = att.size || 0, before = meta.get(att.id);
    const tries = before && current(before, att) && before.state === 'trying' ? before.tries : 0;
    const rec = (state, n) => ({ id: att.id, size, v: EXTRACTOR_V, state, tries: n || 0 });
    if (blob.size > limitFor(kind, host.phone())) { await save(rec('toobig')); return; }
    // the crash guard: written before the file is touched, so an app that dies here remembers
    reading = { before: rec('trying', tries) };
    await save(rec('trying', tries + 1));
    try {
      const text = await extract(kind, blob);
      await save(rec(text ? 'read' : 'empty'), text);
      later.delete(att.id);
    } catch (e) {
      if (e.code === 'later') { await save(reading.before); defer(att.id); }
      else if (e.code === 'unsupported') {
        blocked[kind] = true;
        await forget([att.id]);
        host.say(message('unsupported', kind, host.phone()));
      } else {
        if (!e.code) console.warn('noet: could not read a file for search', e);
        await save(rec(e.code === 'password' || e.code === 'unpacked' ? e.code : 'failed'));
      }
    }
    reading = null;
  };

  const drain = async (holder) => {
    await loadMeta();                          // another tab may have read some
    if (textsWanted) await loadTexts();
    for (;;) {
      if (!host.ready()) return;
      const all = jobs();
      metaById = new Map(Array.from(all, ([id, j]) => [id, j.att]));
      if (holder) {
        const ids = new Set();
        for (const n of host.notes()) for (const a of n.attachments || []) ids.add(a.id);
        const gone = Array.from(meta.keys()).filter((id) => !ids.has(id));
        if (gone.length) await forget(gone);
      }
      const todo = Array.from(all.values()).filter((j) => readable(j.att) && due(j.att));
      pending = todo.length;
      changed();
      if (!holder || !pending) return;
      await idle();
      await readOne(todo[0]);
      if (textsWanted === null) texts.clear();   // nobody has searched yet: the database has it
    }
  };

  const run = async () => {
    if (running) { again = true; return; }
    if (!host || !host.ready()) return;
    running = true;
    try {
      if (navigator.locks) await navigator.locks.request(DB, { ifAvailable: true }, (lock) => drain(!!lock));
      else await drain(true);
      loaded = loaded || host.ready();   // until the library is in, the next kick stays short
    } catch (e) { console.warn('noet: file search queue stopped', e); }
    running = false;
    if (again) { again = false; kick(); }
  };

  /* call whenever attachments may have changed; cheap, and debounced */
  function kick() {
    if (timer || !host) return;
    timer = setTimeout(() => { timer = null; run(); }, loaded ? 1500 : 300);
  }

  /* what changes when a file is added or removed, so a re-render alone does not start a scan */
  let shape = '';
  const touch = (notes) => {
    let s = '';
    for (const n of notes) for (const a of n.attachments || []) s += a.id + ' ';
    if (s !== shape) { shape = s; kick(); }
  };

  const start = (h) => {
    if (host) return;
    host = h;
    const input = () => { lastInput = Date.now(); };
    ['keydown', 'pointerdown', 'wheel', 'touchmove'].forEach((ev) => root.addEventListener(ev, input, { capture: true, passive: true }));
    root.addEventListener('online', () => { later.clear(); kick(); });
    // a normal close is not a crash: give the try back
    root.addEventListener('pagehide', () => { if (reading) save(reading.before); });
    setInterval(kick, 20000);   // files that arrive later (a download finishing, a sync)
    kick();
  };

  /* the note's read files, for match() */
  const filesOf = (note) => {
    const out = [];
    for (const a of note.attachments || []) {
      const t = texts.get(a.id);
      if (t && current(meta.get(a.id), a)) { t.name = a.name; out.push(t); }
    }
    return out;
  };

  const status = (att) => {
    const kind = kindOf(att);
    if (!kind || !host) return '';
    const phone = host.phone(), rec = meta.get(att.id);
    if (tooBig(att, phone)) return message('toobig', kind, phone);
    if (isDone(rec, att)) return message(gaveUp(rec) ? 'failed' : rec.state, kind, phone);
    return message(blocked[kind] ? 'unsupported' : 'waiting', kind, phone);
  };

  return {
    norm, query, match, snippet, kindOf, message, extract, readPdf, tinyPdf,
    start, kick, touch, filesOf, status, wantTexts,
    /* files still to be read by the running queue */
    pending: () => pending,
    EXTRACTOR_V
  };
});
