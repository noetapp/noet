CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, ord INTEGER, updated INTEGER, title TEXT, html TEXT,
     folder TEXT, attachments TEXT, fontSize REAL, archived INT, icon TEXT, favorite INT, extra TEXT,
     s_rev INTEGER, s_updated INTEGER, s_deleted INT DEFAULT 0, pending_remote TEXT);
CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY, ord INTEGER, name TEXT, parent TEXT, favorite INT,
     extra TEXT, s_sig TEXT, s_rev INTEGER);
CREATE TABLE IF NOT EXISTS ui(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, target TEXT, base_rev INTEGER,
     created INTEGER, attempts INT DEFAULT 0, next_at INTEGER, last_error TEXT);
CREATE TABLE IF NOT EXISTS att_local(file TEXT PRIMARY KEY, id TEXT, name TEXT, size INTEGER, sha256 TEXT,
     origin TEXT, state TEXT, uploaded INT, bytes INTEGER, attempts INT, last_error TEXT, unref_since INTEGER);
CREATE TABLE IF NOT EXISTS conflicts(id INTEGER PRIMARY KEY, note_id TEXT, fork_id TEXT, at INTEGER, seen INT DEFAULT 0);
INSERT OR IGNORE INTO kv(k,v) VALUES('schema_version','1');
