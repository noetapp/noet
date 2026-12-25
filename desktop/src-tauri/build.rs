// Every command the page may call is listed here AND granted in capabilities/main.json.
fn main() {
    let target = std::env::var("TARGET").expect("set by cargo");
    println!("cargo:rustc-env=NOET_TARGET={target}");
    // before tauri_build: it looks for the program tauri.macos.conf.json ships beside the app
    if target.ends_with("-apple-darwin") {
        build_speech_helper(&target);
    }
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
        "export_pick",
        "export_write",
        "export_close",
        "export_abort",
        "ai_run",
        "ai_find",
        "ai_pick",
        "ai_http",
        "ai_key_status",
        "ai_key_set",
        "ai_transcribe",
        "speech_status",
        "speech_run",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri build");
}

/// `swift/` → `binaries/noet-speech-<target>`, both architectures in one file, so a universal
/// build finds the same program under all three names.
fn build_speech_helper(target: &str) {
    use std::process::Command;
    println!("cargo:rerun-if-changed=swift");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("set by cargo"));
    let run = |command: &mut Command| {
        let status = command.status().unwrap_or_else(|e| panic!("{command:?}: {e}"));
        assert!(status.success(), "{command:?} failed");
    };
    let thin: Vec<_> = ["arm64", "x86_64"]
        .iter()
        .map(|arch| {
            let file = out.join(format!("noet-speech-{arch}"));
            run(Command::new("xcrun")
                .args(["swiftc", "-O", "-target", &format!("{arch}-apple-macosx13.0")])
                .args(["swift/SpeechCore.swift", "swift/main.swift", "-o"])
                .arg(&file));
            file
        })
        .collect();
    std::fs::create_dir_all("binaries").expect("binaries folder");
    for name in [target, "universal-apple-darwin"] {
        run(Command::new("xcrun").args(["lipo", "-create"]).args(&thin).arg("-output").arg(format!("binaries/noet-speech-{name}")));
    }
}
