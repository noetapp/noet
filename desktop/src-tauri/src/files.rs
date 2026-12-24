//! Attachments as plain files beside the database, and the backup folder the user picked.
//! The page never names a path: an attachment is one file name, and the backup folder is chosen
//! only in the system's folder dialog. Inside it, only `backups/` and `files/` are touched.
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager, State,
};
use tauri_plugin_dialog::DialogExt;

pub struct Data(pub PathBuf);

impl Data {
    fn attachments(&self) -> PathBuf {
        self.0.join("attachments")
    }
    /// The chosen folder, whether or not it is there right now (a drive can be unplugged).
    fn backup_root(&self) -> Option<PathBuf> {
        let s = fs::read_to_string(self.0.join("backup-folder")).ok()?;
        (!s.is_empty()).then(|| PathBuf::from(s))
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// One plain file name: a single normal path component, with no separators and no `:` (on
/// Windows "C:x" is drive-relative and `join` would replace the folder with it).
fn name(n: &str) -> Result<&str, String> {
    let mut parts = Path::new(n).components();
    let one = matches!((parts.next(), parts.next()), (Some(Component::Normal(c)), None) if c == n);
    if !one || n.len() > 255 || n.contains(['/', '\\', ':', '\0']) {
        Err("not a file name".into())
    } else {
        Ok(n)
    }
}

/// Write beside, sync, rename: a crash leaves the old file or the new one, never half.
pub fn write_atomic(dir: &Path, file: &str, bytes: &[u8]) -> Result<(), String> {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let file = name(file)?;
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!(".noet-{}-{n}.tmp", std::process::id()));
    let done = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        fs::rename(&tmp, dir.join(file))
    })();
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done.map_err(err)
}

/// `backups` or `files` under the chosen folder. The chosen folder itself is never re-created:
/// with its drive unplugged, a write must fail rather than land on the system disk.
pub fn sub(root: &Path, dir: &str, create: bool) -> Result<PathBuf, String> {
    if dir != "backups" && dir != "files" {
        return Err("not a backup sub-folder".into());
    }
    if !root.is_dir() {
        return Err("the backup folder is not available".into());
    }
    let p = root.join(dir);
    // a link here would send writes and removals outside the chosen folder
    if p.is_symlink() {
        return Err("the backup sub-folder is a link".into());
    }
    if !p.is_dir() {
        if !create {
            return Err("missing".into());
        }
        fs::create_dir(&p).map_err(err)?;
    }
    Ok(p)
}

fn chosen(data: &Data, dir: &str, create: bool) -> Result<PathBuf, String> {
    sub(&data.backup_root().ok_or("no backup folder chosen")?, dir, create)
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    size: u64,
    mtime: u64,
}

fn list(dir: &Path) -> Result<Vec<Entry>, String> {
    let mut out = Vec::new();
    for e in fs::read_dir(dir).map_err(err)? {
        let e = e.map_err(err)?;
        let Ok(meta) = e.metadata() else { continue };
        let Ok(name) = e.file_name().into_string() else { continue };
        if !meta.is_file() || name.starts_with(".noet-") {
            continue;
        }
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
        out.push(Entry { name, size: meta.len(), mtime: mtime.map_or(0, |d| d.as_millis() as u64) });
    }
    Ok(out)
}

/// Copy into `files/` every attachment the folder does not hold yet (those added before the
/// folder was chosen, or while it was unplugged).
pub fn mirror_attachments(from: &Path, root: &Path) -> Result<usize, String> {
    if !from.is_dir() {
        return Ok(0);
    }
    let to = sub(root, "files", true)?;
    let mut n = 0;
    for e in list(from)? {
        if fs::metadata(to.join(&e.name)).map(|m| m.len()).ok() != Some(e.size) {
            write_atomic(&to, &e.name, &fs::read(from.join(&e.name)).map_err(err)?)?;
            n += 1;
        }
    }
    Ok(n)
}

/* ---- raw request bodies: the bytes, with the names in headers ---- */
fn header(req: &Request<'_>, key: &str) -> Result<String, String> {
    let v = req.headers().get(key).and_then(|v| v.to_str().ok()).ok_or("missing header")?;
    percent_encoding::percent_decode_str(v).decode_utf8().map(|s| s.into_owned()).map_err(err)
}
fn body(req: &Request<'_>) -> Result<Vec<u8>, String> {
    match req.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        // the fallback channel (no custom protocol) sends the bytes as a JSON array
        InvokeBody::Json(v) => serde_json::from_value(v.clone()).map_err(err),
    }
}

#[tauri::command]
pub async fn att_put(data: State<'_, Data>, request: Request<'_>) -> Result<(), String> {
    let dir = data.attachments();
    fs::create_dir_all(&dir).map_err(err)?;
    write_atomic(&dir, &header(&request, "x-name")?, &body(&request)?)
}

/// `None` when there is no such attachment.
#[tauri::command]
pub async fn att_get(data: State<'_, Data>, file: String) -> Result<Response, String> {
    match fs::read(data.attachments().join(name(&file)?)) {
        Ok(b) => Ok(Response::new(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err("missing".into()),
        Err(e) => Err(err(e)),
    }
}

#[tauri::command]
pub async fn att_remove(data: State<'_, Data>, file: String) -> Result<(), String> {
    match fs::remove_file(data.attachments().join(name(&file)?)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
        _ => Ok(()),
    }
}

#[tauri::command]
pub async fn att_keys(data: State<'_, Data>) -> Result<Vec<String>, String> {
    let dir = data.attachments();
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    Ok(list(&dir)?.into_iter().map(|e| e.name).collect())
}

#[derive(Serialize)]
pub struct Folder {
    name: String,
    path: String,
    available: bool,
}

fn describe(root: PathBuf) -> Folder {
    Folder {
        name: root.file_name().map_or_else(|| root.to_string_lossy(), |n| n.to_string_lossy()).into_owned(),
        available: root.is_dir(),
        path: root.to_string_lossy().into_owned(),
    }
}

#[tauri::command]
pub async fn folder_current(data: State<'_, Data>) -> Result<Option<Folder>, String> {
    Ok(data.backup_root().map(|root| {
        if root.is_dir() {
            if let Err(e) = mirror_attachments(&data.attachments(), &root) {
                eprintln!("noet: attachments not copied to the backup folder: {e}");
            }
        }
        describe(root)
    }))
}

/// The system's folder dialog; `None` when the user cancels.
#[tauri::command]
pub async fn folder_pick(app: AppHandle) -> Result<Option<Folder>, String> {
    let Some(picked) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let root = picked.into_path().map_err(err)?;
    let data = app.state::<Data>();
    let text = root.to_str().ok_or("that folder's name cannot be used")?;
    write_atomic(&data.0, "backup-folder", text.as_bytes())?;
    mirror_attachments(&data.attachments(), &root)?;
    Ok(Some(describe(root)))
}

#[tauri::command]
pub async fn folder_dir(data: State<'_, Data>, dir: String, create: bool) -> Result<(), String> {
    chosen(&data, &dir, create).map(|_| ())
}

#[tauri::command]
pub async fn folder_list(data: State<'_, Data>, dir: String) -> Result<Vec<Entry>, String> {
    list(&chosen(&data, &dir, false)?)
}

#[tauri::command]
pub async fn folder_read(data: State<'_, Data>, dir: String, file: String) -> Result<Response, String> {
    fs::read(chosen(&data, &dir, false)?.join(name(&file)?)).map(Response::new).map_err(err)
}

#[tauri::command]
pub async fn folder_write(data: State<'_, Data>, request: Request<'_>) -> Result<(), String> {
    let dir = chosen(&data, &header(&request, "x-dir")?, false)?;
    write_atomic(&dir, &header(&request, "x-name")?, &body(&request)?)
}

#[tauri::command]
pub async fn folder_remove(data: State<'_, Data>, dir: String, file: String) -> Result<(), String> {
    fs::remove_file(chosen(&data, &dir, false)?.join(name(&file)?)).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_cannot_leave_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        for no in ["", ".", "..", "../x", "a/b", "a\\b", "/etc/passwd"] {
            assert!(write_atomic(dir.path(), no, b"x").is_err(), "{no}");
        }
        // Windows: a drive-relative name replaces the folder in join(), and so does a UNC path
        for no in ["C:x", "C:", "x:stream", "\\\\server\\share\\x"] {
            assert!(name(no).is_err(), "{no}");
            assert!(write_atomic(dir.path(), no, b"x").is_err(), "{no}");
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        // what the app writes
        for yes in [
            "1b4e28ba-2fa1-11d2-883f-0016d3cca427__a file (1).pdf",
            "id-1766500000000-k3j9x__.env",
            "noet-notes-20261223-181500.json",
            "noet-notes-live.json",
            "backup-folder",
        ] {
            assert_eq!(name(yes), Ok(yes));
        }
        assert!(sub(dir.path(), "..", true).is_err());
        assert!(sub(dir.path(), "elsewhere", true).is_err());
        write_atomic(dir.path(), "att__a file.pdf", b"bytes").unwrap();
        assert_eq!(fs::read(dir.path().join("att__a file.pdf")).unwrap(), b"bytes");
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_sub_folder_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let (root, outside) = (dir.path().join("chosen"), dir.path().join("outside"));
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        for d in ["backups", "files"] {
            std::os::unix::fs::symlink(&outside, root.join(d)).unwrap();
            assert!(sub(&root, d, false).is_err(), "{d}");
            assert!(sub(&root, d, true).is_err(), "{d}");
        }
    }

    #[test]
    fn an_unplugged_backup_folder_is_not_recreated() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("drive");
        assert!(sub(&gone, "backups", true).is_err());
        assert!(!gone.exists());
    }

    #[test]
    fn attachments_added_before_the_folder_was_chosen_are_copied_to_it() {
        let dir = tempfile::tempdir().unwrap();
        let (from, root) = (dir.path().join("att"), dir.path().join("chosen"));
        fs::create_dir(&from).unwrap();
        fs::create_dir(&root).unwrap();
        write_atomic(&from, "a__one.txt", b"one").unwrap();
        assert_eq!(mirror_attachments(&from, &root).unwrap(), 1);
        assert_eq!(fs::read(root.join("files/a__one.txt")).unwrap(), b"one");
        assert_eq!(mirror_attachments(&from, &root).unwrap(), 0);
    }
}
