// Every command the page may call is listed here AND granted in capabilities/main.json.
fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "desktop_info",
        "open_external",
        "focus_main",
        "quit_ready",
        "db_query",
        "db_exec",
        "att_put",
        "att_get",
        "att_remove",
        "att_keys",
        "folder_current",
        "folder_pick",
        "folder_dir",
        "folder_list",
        "folder_read",
        "folder_write",
        "folder_remove",
        "ai_run",
        "ai_find",
        "ai_pick",
        "ai_http",
        "ai_key_status",
        "ai_key_set",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri build");
}
