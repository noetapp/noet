//! Pop-out windows and downloads. A window the page opens gets no commands: capabilities
//! grant them to "main" only.
use crate::links;
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};
use tauri::{
    webview::{DownloadEvent, NewWindowFeatures, NewWindowResponse},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

/// `name`, or `name (2)`, `name (3)`...: an export never replaces an earlier file.
pub fn unused(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = p.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    let mut i = 2;
    loop {
        let next = dir.join(format!("{stem} ({i}){ext}"));
        if !next.exists() {
            return next;
        }
        i += 1;
    }
}

/// Put every download in the Downloads folder and tell the page its name.
pub fn download(app: &AppHandle, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { destination, .. } => {
            let Ok(dir) = app.path().download_dir() else { return false };
            let name = destination.file_name().and_then(|n| n.to_str()).unwrap_or("noet-download").to_string();
            *destination = unused(&dir, &name);
            announce(app, destination.clone());
        }
        DownloadEvent::Finished { success: false, .. } => tell(app, "", false),
        _ => {}
    }
    true
}

/// Say so once the file is there (the Mac's web view does not report where a download landed).
fn announce(app: &AppHandle, file: PathBuf) {
    let app = app.clone();
    std::thread::spawn(move || {
        for _ in 0..600 {
            std::thread::sleep(std::time::Duration::from_millis(200));
            if file.is_file() {
                let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("");
                return tell(&app, name, true);
            }
        }
    });
}

fn tell(app: &AppHandle, name: &str, ok: bool) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!(
            "window.__noetDesktop && window.__noetDesktop.saved({}, {ok})",
            serde_json::Value::from(name)
        ));
    }
}

/// `window.open`: the app's own pages get a window; web and mail links go to the browser.
pub fn open_window(app: &AppHandle, url: Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    if !links::stays_in_app(&url) {
        if let Some(url) = links::external(url.as_str()) {
            let _ = open::that_detached(url.as_str());
        }
        return NewWindowResponse::Deny;
    }
    static N: AtomicUsize = AtomicUsize::new(0);
    let label = format!("pop-{}", N.fetch_add(1, Ordering::Relaxed));
    let blank: Url = "about:blank".parse().expect("a fixed URL");
    let handle = app.clone();
    let built = WebviewWindowBuilder::new(app, label, WebviewUrl::External(blank))
        .window_features(features)
        .title("noet")
        .disable_drag_drop_handler()
        .on_navigation(links::stays_in_app)
        .on_download(move |_, event| download(&handle, event))
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
        .build();
    match built {
        Ok(window) => NewWindowResponse::Create { window },
        Err(e) => {
            eprintln!("noet: could not open a window: {e}");
            NewWindowResponse::Deny
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_never_replaces_a_file() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(unused(dir.path(), "a.md"), dir.path().join("a.md"));
        std::fs::write(dir.path().join("a.md"), "1").unwrap();
        std::fs::write(dir.path().join("a (2).md"), "2").unwrap();
        assert_eq!(unused(dir.path(), "a.md"), dir.path().join("a (3).md"));
    }
}
