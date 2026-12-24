/* A synthetic library the size and shape of the owner's (storage plan §1 corpus numbers, read on
 * server 2026-09-25): 1,570 live notes, ~10.6 M chars of html, max ~373 K, two notes over
 * 200 K, 41 folders. Text is deliberately LOW-compressibility — words drawn from a large
 * random vocabulary plus numbers, ids and urls — so a deflated catnotes.v1z is as big as a
 * real one (never the 20x of repeated filler). Deterministic (seeded PRNG).
 *   genLibrary({ notes, totalChars, seed }) -> { notes, folders, chars, deflateRatio }
 *   seedServiceDb(dataDir, user, lib) -> writes a noet.db the service opens as-is */
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function prng(seed) {
  let a = seed >>> 0 || 1;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function genLibrary(o = {}) {
  const N = o.notes || 1570, TOTAL = o.totalChars || 10_630_000, rnd = prng(o.seed || 7);
  const letters = 'etaoinshrdlucmfwypvbgkjqxz';
  const vocab = [];
  for (let i = 0; i < 30000; i++) {
    let w = '';
    const len = 2 + Math.floor(Math.pow(rnd(), 1.6) * 11);
    for (let j = 0; j < len; j++) w += letters[Math.floor(Math.pow(rnd(), 1.8) * 26)];
    vocab.push(w);
  }
  const word = () => {
    const r = rnd();
    if (r < 0.02) return String(Math.floor(rnd() * 1e6));
    if (r < 0.025) return 'https://' + vocab[Math.floor(rnd() * 3000)] + '.com/' + Math.floor(rnd() * 1e9).toString(36);
    if (r < 0.03) return Math.floor(rnd() * 1e12).toString(36) + '-' + Math.floor(rnd() * 1e8).toString(16);
    return vocab[Math.floor(Math.pow(rnd(), o.zipf || 4) * vocab.length)];
  };
  const para = (chars) => {
    let s = '';
    while (s.length < chars) { s += word(); s += rnd() < 0.08 ? '. ' : rnd() < 0.05 ? ', ' : ' '; }
    return s;
  };
  // sizes: two big notes (373 K, 240 K), the rest lognormal-ish, scaled to TOTAL
  const raw = [];
  for (let i = 0; i < N; i++) raw.push(Math.exp(rnd() * 4.2 + rnd() * 2));
  const big = [373_000, 240_000];
  const restTotal = TOTAL - big.reduce((a, b) => a + b, 0);
  const sum = raw.slice(2).reduce((a, b) => a + b, 0);
  const sizes = raw.map((x, i) => (i < 2 ? big[i] : Math.max(40, Math.round(x / sum * restTotal))));
  const folders = [];
  for (let i = 0; i < 41; i++) folders.push({ id: 'f' + i, name: 'Folder ' + vocab[i * 7], parent: i > 5 && rnd() < 0.3 ? 'f' + Math.floor(rnd() * 5) : null, favorite: i === 0 });
  const now = 1_758_000_000_000;
  const notes = [];
  let chars = 0;
  for (let i = 0; i < N; i++) {
    let html = '';
    while (html.length < sizes[i]) {
      const r = rnd();
      html += r < 0.1 ? '<h2>' + para(30) + '</h2>' : r < 0.3 ? '<ul><li>' + para(60) + '</li><li>' + para(50) + '</li></ul>' : '<p>' + para(Math.min(sizes[i], 400 + rnd() * 900)) + '</p>';
    }
    html = html.slice(0, sizes[i]);
    chars += html.length;
    notes.push({ id: 'L' + i, title: para(12 + rnd() * 30).trim(), html, folder: rnd() < 0.8 ? 'f' + Math.floor(rnd() * 41) : null,
      updated: now - i * 60_000, attachments: [], favorite: i === 3 });
  }
  const sample = notes.slice(0, 200).map((n) => n.html).join('');
  const deflateRatio = sample.length / deflateRawSync(Buffer.from(sample)).length;
  return { notes, folders, chars, deflateRatio };
}

/* deflate-raw + base64 with the app's 'Z1' prefix (noet-extras storeStateCompressed) */
export function v1z(state) { return 'Z1' + deflateRawSync(Buffer.from(JSON.stringify(state))).toString('base64'); }

/* the service's schema (cloud/noet-notes-service.mjs), rows owned by `user`, one global rev */
export function seedServiceDb(dataDir, user, lib) {
  const db = new DatabaseSync(path.join(dataDir, 'noet.db'));
  db.exec(`CREATE TABLE IF NOT EXISTS notes (user TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL, title TEXT, html TEXT, folder TEXT, attachments TEXT, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user, id));
    CREATE TABLE IF NOT EXISTS folders (user TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL, name TEXT, parent TEXT, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user, id));
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v INTEGER);
    ALTER TABLE notes ADD COLUMN fontSize REAL; ALTER TABLE notes ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE notes ADD COLUMN icon TEXT; ALTER TABLE notes ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE folders ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;`);
  let rev = 0;
  const revs = { notes: {}, folders: {} };
  db.exec('BEGIN');
  const f = db.prepare('INSERT INTO folders(user,id,rev,updated,name,parent,favorite) VALUES(?,?,?,?,?,?,?)');
  for (const x of lib.folders) { f.run(user, x.id, ++rev, 1, x.name, x.parent, x.favorite ? 1 : 0); revs.folders[x.id] = rev; }
  const n = db.prepare('INSERT INTO notes(user,id,rev,updated,title,html,folder,attachments,favorite) VALUES(?,?,?,?,?,?,?,?,?)');
  for (const x of lib.notes) { n.run(user, x.id, ++rev, x.updated, x.title, x.html, x.folder, '[]', x.favorite ? 1 : 0); revs.notes[x.id] = rev; }
  db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES('rev',?)").run(rev);
  db.exec('COMMIT');
  db.close();
  return { rev, revs };
}
