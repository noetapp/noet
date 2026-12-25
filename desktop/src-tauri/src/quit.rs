//! Closing the window or choosing Quit must not drop the last words typed: the page is asked
//! to save first (noet-desktop.js saveAndQuit), then calls `quit_ready`. On a Mac that includes
//! quitting from the Dock and logging out (`watch_system_quit`).
use std::time::Duration;
use tauri::{AppHandle, Manager, Window, WindowEvent};

/// A broken page must not make the app impossible to close.
const GIVE_UP: Duration = Duration::from_secs(3);

/// Set while macOS is waiting to hear whether it may end the app.
#[cfg(target_os = "macos")]
static SYSTEM_QUIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn finish(app: &AppHandle) {
    // an export still being written does not leave its unfinished file behind
    if let Some(export) = app.try_state::<crate::export::Export>() {
        export.discard();
    }
    #[cfg(target_os = "macos")]
    if SYSTEM_QUIT.swap(false, std::sync::atomic::Ordering::SeqCst) {
        // answering "yes" lets a logout or shutdown carry on; exiting ourselves would cancel it
        let _ = app.run_on_main_thread(mac::reply_terminate);
        return;
    }
    app.exit(0);
}

fn save_then_quit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval("window.__noetDesktop && window.__noetDesktop.saveAndQuit()");
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(GIVE_UP);
        finish(&app);
    });
}

#[tauri::command]
pub fn quit_ready(app: AppHandle) {
    eprintln!("noet: saved, quitting");
    finish(&app);
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    // only the main window: closing a pop-out closes just that window
    if window.label() != "main" {
        return;
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        save_then_quit(window.app_handle());
    }
}

/// The Mac menu bar. Its Quit is our own item: the built-in one ends the app without asking.
/// The Edit menu is what makes copy, paste and undo shortcuts work.
#[cfg(target_os = "macos")]
pub fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as P, Submenu};
    let quit = MenuItem::with_id(app, "quit", "Quit noet", true, Some("CmdOrCtrl+Q"))?;
    let name = Submenu::with_items(
        app,
        "noet",
        true,
        &[
            &P::about(app, None, None)?,
            &P::separator(app)?,
            &P::hide(app, None)?,
            &P::hide_others(app, None)?,
            &P::show_all(app, None)?,
            &P::separator(app)?,
            &quit,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &P::undo(app, None)?,
            &P::redo(app, None)?,
            &P::separator(app)?,
            &P::cut(app, None)?,
            &P::copy(app, None)?,
            &P::paste(app, None)?,
            &P::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &P::minimize(app, None)?,
            &P::maximize(app, None)?,
            &P::fullscreen(app, None)?,
            &P::separator(app)?,
            &P::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&name, &edit, &window])
}

#[cfg(target_os = "macos")]
pub fn on_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    if event.id() == "quit" {
        save_then_quit(app);
    }
}

/// Quit from the Dock, logout and shutdown send `terminate:`, which the window library does not
/// intercept. Add `applicationShouldTerminate:` to its application delegate: answer "later",
/// save, then answer "yes".
#[cfg(target_os = "macos")]
pub fn watch_system_quit(app: &AppHandle) {
    mac::watch(app);
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::{
        class, ffi, msg_send,
        runtime::{AnyClass, AnyObject, Imp, Sel},
        sel,
    };
    use std::sync::{atomic::Ordering, OnceLock};
    use tauri::AppHandle;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    const LATER: usize = 2; // NSTerminateLater

    extern "C" fn should_terminate(_this: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> usize {
        match APP.get() {
            Some(app) => {
                eprintln!("noet: macOS asked to quit; saving first");
                super::SYSTEM_QUIT.store(true, Ordering::SeqCst);
                super::save_then_quit(app);
                LATER
            }
            None => 1, // NSTerminateNow
        }
    }

    pub fn watch(app: &AppHandle) {
        let _ = APP.set(app.clone());
        // SAFETY: called on the main thread during setup; the method's signature matches the
        // type string (NSUInteger return; self, _cmd, sender).
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let delegate: *mut AnyObject = msg_send![ns_app, delegate];
            if delegate.is_null() {
                eprintln!("noet: no application delegate; Dock quit will not save first");
                return;
            }
            let class = (&*delegate).class() as *const AnyClass as *mut AnyClass;
            let imp = std::mem::transmute::<extern "C" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize, Imp>(
                should_terminate,
            );
            if !ffi::class_addMethod(class, sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr()).as_bool() {
                eprintln!("noet: the delegate already answers quit requests; Dock quit may not save first");
            }
        }
    }

    pub fn reply_terminate() {
        // SAFETY: on the main thread (run_on_main_thread).
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let () = msg_send![ns_app, replyToApplicationShouldTerminate: true];
        }
    }
}
