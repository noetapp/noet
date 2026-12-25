//! Export all, written piece by piece to the file the person picks in the system's save dialog, so
//! a library of gigabytes never has to fit in the web view. The page never names a path. The
//! pieces go to a hidden file beside the chosen one, which takes its place only when the zip is
//! whole: a cancelled or failed export leaves an earlier file alone.
use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::{Mutex, MutexGuard, PoisonError},
};
use tauri::{ipc::Request, AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

struct Open {
    file: fs::File,
    tmp: PathBuf,
    to: PathBuf,
}

/// Dropped before `commit` (cancel, error, a new export, quit): the unfinished file goes.
impl Drop for Open {
    fn drop(&mut self) {
        // after a commit there is nothing under this name any more
        let _ = fs::remove_file(&self.tmp);
    }
}

#[derive(Default)]
pub struct Export(Mutex<Option<Open>>);

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

impl Export {
    fn slot(&self) -> MutexGuard<'_, Option<Open>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn begin(&self, to: PathBuf) -> Result<(), String> {
        let mut slot = self.slot();
        *slot = None;
        let dir = to.parent().ok_or("that place cannot be used")?;
        let nanos = std::time::UNIX_EPOCH.elapsed().map_err(err)?.as_nanos();
        let tmp = dir.join(format!(".noet-{}-{nanos}-export.tmp", std::process::id()));
        // create_new: never write through a file or link that is already there
        let file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(err)?;
        *slot = Some(Open { file, tmp, to });
        Ok(())
    }

    fn write(&self, bytes: &[u8]) -> Result<(), String> {
        let mut slot = self.slot();
        slot.as_mut().ok_or("no export is running")?.file.write_all(bytes).map_err(err)
    }

    fn commit(&self) -> Result<(), String> {
        let open = self.slot().take().ok_or("no export is running")?;
        open.file.sync_all().map_err(err)?;
        fs::rename(&open.tmp, &open.to).map_err(err)
    }

    pub fn discard(&self) {
        *self.slot() = None;
    }
}

/// The system's save dialog; `None` when the user cancels, else the chosen file's name.
#[tauri::command]
pub async fn export_pick(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let dialog = app.dialog().file().set_file_name(crate::files::name(&name)?).add_filter("Zip archive", &["zip"]);
    let Some(picked) = dialog.blocking_save_file() else { return Ok(None) };
    let to = picked.into_path().map_err(err)?;
    let chosen = to.file_name().map(|n| n.to_string_lossy().into_owned()).ok_or("that file name cannot be used")?;
    app.state::<Export>().begin(to)?;
    Ok(Some(chosen))
}

#[tauri::command]
pub async fn export_write(export: State<'_, Export>, request: Request<'_>) -> Result<(), String> {
    export.write(&crate::files::body(&request)?)
}

#[tauri::command]
pub async fn export_close(export: State<'_, Export>) -> Result<(), String> {
    export.commit()
}

#[tauri::command]
pub async fn export_abort(export: State<'_, Export>) -> Result<(), String> {
    export.discard();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dir: &std::path::Path) -> Vec<String> {
        let mut n: Vec<_> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        n.sort();
        n
    }

    #[test]
    fn the_chosen_file_is_replaced_only_by_a_whole_export() {
        let dir = tempfile::tempdir().unwrap();
        let to = dir.path().join("notes.zip");
        fs::write(&to, "earlier").unwrap();
        let export = Export::default();

        export.begin(to.clone()).unwrap();
        export.write(b"half").unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"earlier");
        export.discard();
        assert_eq!(fs::read(&to).unwrap(), b"earlier");
        assert_eq!(names(dir.path()), ["notes.zip"]);
        assert!(export.write(b"late").is_err());
        assert!(export.commit().is_err());

        export.begin(to.clone()).unwrap();
        export.write(b"who").unwrap();
        export.write(b"le").unwrap();
        export.commit().unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"whole");
        assert_eq!(names(dir.path()), ["notes.zip"]);
    }
}
