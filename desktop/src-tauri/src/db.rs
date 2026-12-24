//! The library: SQLite in the app-data folder, with the iPhone app's schema (schema.sql, pinned
//! to noet-platform.js by desktop/tests). The page's row store builds the statements; only
//! single SELECT / INSERT / UPDATE / DELETE statements are run, and no other database file can
//! be opened or written through them.
use rusqlite::{limits::Limit, params_from_iter, types::Value as Sql, types::ValueRef, Connection};
use serde_json::{Map, Value};
use std::{path::Path, sync::Mutex};
use tauri::State;

const SCHEMA: &str = include_str!("../schema.sql");

pub struct Db(Mutex<Connection>);

impl Db {
    pub fn open(dir: &Path) -> Result<Db, String> {
        std::fs::create_dir_all(dir).map_err(err)?;
        let conn = Connection::open(dir.join("noet.db")).map_err(err)?;
        // WAL with FULL: a finished save survives a power cut, not only a quit
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")
            .map_err(err)?;
        conn.execute_batch(SCHEMA).map_err(err)?;
        conn.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0); // no ATTACH, no VACUUM INTO
        Ok(Db(Mutex::new(conn)))
    }

    pub fn query(&self, statement: &str, values: &[Value]) -> Result<Vec<Value>, String> {
        allowed(statement)?;
        let conn = self.0.lock().map_err(err)?;
        let mut st = conn.prepare(statement).map_err(err)?;
        let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
        let mut rows = st.query(params_from_iter(values.iter().map(sql))).map_err(err)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(err)? {
            let mut o = Map::new();
            for (i, name) in names.iter().enumerate() {
                let v = match row.get_ref(i).map_err(err)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => n.into(),
                    ValueRef::Real(f) => f.into(),
                    ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                    ValueRef::Blob(_) => Value::Null,
                };
                o.insert(name.clone(), v);
            }
            out.push(Value::Object(o));
        }
        Ok(out)
    }

    /// One transaction: all of it lands or none of it does.
    pub fn exec(&self, batch: &[Statement]) -> Result<(), String> {
        for s in batch {
            allowed(&s.statement)?;
        }
        let mut conn = self.0.lock().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        for s in batch {
            tx.prepare_cached(&s.statement)
                .map_err(err)?
                .execute(params_from_iter(s.values.iter().map(sql)))
                .map_err(err)?;
        }
        tx.commit().map_err(err)
    }
}

#[derive(serde::Deserialize)]
pub struct Statement {
    statement: String,
    #[serde(default)]
    values: Vec<Value>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn allowed(statement: &str) -> Result<(), String> {
    let first = statement.split_whitespace().next().unwrap_or("").to_ascii_uppercase();
    match first.as_str() {
        "SELECT" | "INSERT" | "UPDATE" | "DELETE" => Ok(()),
        _ => Err("statement not allowed".into()),
    }
}

fn sql(v: &Value) -> Sql {
    match v {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(*b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => Sql::Integer(i),
            None => Sql::Real(n.as_f64().unwrap_or(0.0)),
        },
        Value::String(s) => Sql::Text(s.clone()),
        other => Sql::Text(other.to_string()),
    }
}

#[tauri::command]
pub async fn db_query(db: State<'_, Db>, statement: String, values: Vec<Value>) -> Result<Vec<Value>, String> {
    db.query(&statement, &values)
}

#[tauri::command]
pub async fn db_exec(db: State<'_, Db>, batch: Vec<Statement>) -> Result<(), String> {
    db.exec(&batch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn st(statement: &str, values: Value) -> Statement {
        serde_json::from_value(json!({ "statement": statement, "values": values })).unwrap()
    }
    const PUT: &str = "INSERT INTO notes(id,ord,updated,title) VALUES(?,?,?,?)";
    const ALL: &str = "SELECT id,updated,title FROM notes ORDER BY ord";

    #[test]
    fn rows_survive_reopening_and_a_failed_batch_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(dir.path()).unwrap();
        db.exec(&[st(PUT, json!(["a", 0, 1_766_500_000_000_i64, "Kept"]))]).unwrap();
        // the second statement repeats a primary key: the first must roll back with it
        let bad = db.exec(&[st(PUT, json!(["b", 1, 2, "B"])), st(PUT, json!(["a", 2, 3, "dup"]))]);
        assert!(bad.is_err());
        drop(db);
        let rows = Db::open(dir.path()).unwrap().query(ALL, &[]).unwrap();
        assert_eq!(rows, vec![json!({ "id": "a", "updated": 1_766_500_000_000_i64, "title": "Kept" })]);
    }

    #[test]
    fn a_statement_cannot_reach_another_file_or_drop_the_library() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(dir.path()).unwrap();
        let other = dir.path().join("other.db");
        let path = other.to_str().unwrap();
        for no in [
            format!("ATTACH DATABASE '{path}' AS x"),
            format!("VACUUM INTO '{path}'"),
            "DROP TABLE notes".into(),
            "PRAGMA journal_mode=OFF".into(),
        ] {
            assert!(db.query(&no, &[]).is_err(), "{no}");
            assert!(db.exec(&[st(&no, json!([]))]).is_err(), "{no}");
        }
        assert!(!other.exists());
    }

    #[test]
    fn nothing_after_the_first_statement_runs() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(dir.path()).unwrap();
        db.exec(&[st(PUT, json!(["a", 0, 1, "Kept"]))]).unwrap();
        for tail in ["DELETE FROM notes", "DROP TABLE notes", "UPDATE notes SET title='gone'"] {
            let _ = db.query(&format!("SELECT 1; {tail}"), &[]);
            let _ = db.exec(&[st(&format!("UPDATE notes SET ord=ord WHERE 0; {tail}"), json!([]))]);
            let rows = db.query(ALL, &[]).unwrap();
            assert_eq!(rows, vec![json!({ "id": "a", "updated": 1, "title": "Kept" })], "{tail}");
        }
    }
}
