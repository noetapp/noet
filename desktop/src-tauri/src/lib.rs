mod ai;
mod db;
mod export;
mod files;
mod fit;
mod links;
mod quit;
mod speech;
mod windows;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
fn desktop_info() -> serde_json::Value {
    serde_json::json!({ "version": env!("CARGO_PKG_VERSION"), "os": std::env::consts::OS })
}

/// Open a web or mail link in the system's browser or mail program.
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let url = links::external(&url).ok_or("only web and mail links can be opened")?;
    open::that_detached(url.as_str()).map_err(|e| e.to_string())
}

/// Bring the main window forward (a pop-out's "Edit in noet", or a second launch).
fn front(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn focus_main(app: tauri::AppHandle) {
    front(&app);
}

pub fn run() {
    let builder = tauri::Builder::default()
        // first, so a second copy hands over before it touches the library
        .plugin(tauri_plugin_single_instance::init(|app, _, _| front(app)))
        // used from Rust only: the page is granted none of its commands
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            open_external,
            focus_main,
            quit::quit_ready,
            db::db_query,
            db::db_exec,
            files::att_put,
            files::att_get,
            files::att_remove,
            files::att_keys,
            files::folder_current,
            files::folder_pick,
            files::folder_dir,
            files::folder_list,
            files::folder_read,
            files::folder_write,
            files::folder_remove,
            export::export_pick,
            export::export_write,
            export::export_close,
            export::export_abort,
            ai::ai_run,
            ai::ai_find,
            ai::ai_pick,
            ai::ai_http,
            ai::ai_key_status,
            ai::ai_key_set,
            ai::ai_transcribe,
            speech::speech_status,
            speech::speech_run
        ])
        .on_window_event(quit::on_window_event);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(quit::menu).on_menu_event(quit::on_menu_event);
    builder
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            app.manage(db::Db::open(&data)?);
            app.manage(files::Data(data));
            app.manage(export::Export::default());
            let (opener, saver) = (app.handle().clone(), app.handle().clone());
            let area = app.primary_monitor().ok().flatten().map(|m| {
                let (r, scale) = (m.work_area(), m.scale_factor());
                let (at, size) = (r.position.to_logical::<f64>(scale), r.size.to_logical::<f64>(scale));
                (at.x, at.y, size.width, size.height)
            });
            let fit = fit::fit(area);
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("Notes.dc.html".into()));
            if let Some((x, y)) = fit.position {
                window = window.position(x, y);
            }
            window
                .title("noet")
                .inner_size(fit.size.0, fit.size.1)
                .min_inner_size(fit.min.0, fit.min.1)
                // Tauri's own drop handler swallows the page's drag and drop (notes, folders, files).
                .disable_drag_drop_handler()
                // A link in a note must never replace the app with another page.
                .on_navigation(links::stays_in_app)
                .on_new_window(move |url, features| windows::open_window(&opener, url, features))
                .on_download(move |_, event| windows::download(&saver, event))
                .build()?;
            #[cfg(target_os = "macos")]
            quit::watch_system_quit(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Noet");
}
