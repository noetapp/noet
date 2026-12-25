//! Transcripts on this Mac (Apple's engine). The work is done by `noet-speech`, a small Swift
//! program built by build.rs and shipped beside the app (swift/main.swift). Nothing is sent.
//! The page hands over the recording's bytes and an extension from a fixed list; it names no path.
//! The bytes go to a temporary copy that is removed when the run ends.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use tauri::ipc::{InvokeBody, Request};

const TIMEOUT: Duration = Duration::from_secs(3600);
const STATUS_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_REPLY: u64 = 4_000_000;
const EXTENSIONS: [&str; 12] = ["m4a", "mp3", "mp4", "m4v", "mov", "wav", "aac", "aif", "aiff", "caf", "flac", "3gp"];

fn helper() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let beside = std::env::current_exe().ok()?.parent()?.join("noet-speech");
    beside.is_file().then_some(beside)
}

/// Run the helper with one argument and read its JSON reply.
pub fn ask(program: &Path, argument: &std::ffi::OsStr, timeout: Duration) -> Result<serde_json::Value, String> {
    let mut child = Command::new(program)
        .arg(argument)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not start the speech reader: {e}"))?;
    let pipe = child.stdout.take().expect("piped");
    let out = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = pipe.take(MAX_REPLY).read_to_end(&mut out);
        out
    });
    let started = Instant::now();
    loop {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            break;
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err("the speech reader took too long".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    serde_json::from_slice(&out.join().unwrap_or_default()).map_err(|_| "the speech reader stopped".into())
}

/// Write the recording beside nothing else, run the helper on it, remove the copy.
pub fn transcribe(program: &Path, bytes: &[u8], extension: &str, timeout: Duration) -> Result<serde_json::Value, String> {
    let extension = extension.to_ascii_lowercase();
    if !EXTENSIONS.contains(&extension.as_str()) {
        return Ok(serde_json::json!({ "kind": "unreadable" }));
    }
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("noet-speech-{}-{n}-{now}", std::process::id()));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("recording.{extension}"));
    let result = std::fs::write(&file, bytes).map_err(|e| e.to_string()).and_then(|()| ask(program, file.as_os_str(), timeout));
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// Whether this computer can transcribe by itself.
#[tauri::command]
pub async fn speech_status() -> bool {
    tauri::async_runtime::spawn_blocking(|| {
        helper()
            .and_then(|p| ask(&p, std::ffi::OsStr::new("--status"), STATUS_TIMEOUT).ok())
            .is_some_and(|v| v["available"] == true)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub async fn speech_run(request: Request<'_>) -> Result<serde_json::Value, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("no recording".into());
    };
    let bytes = bytes.clone();
    let extension = request.headers().get("ext").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let program = helper().ok_or("this computer has no speech reader")?;
        transcribe(&program, &bytes, &extension, TIMEOUT)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn stub(dir: &Path, script: &str) -> PathBuf {
        let p = dir.join("noet-speech");
        std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[test]
    fn the_helper_reads_a_copy_that_is_removed_afterwards() {
        let dir = tempfile::tempdir().unwrap();
        let exe = stub(dir.path(), r#"printf '{"kind":"text","text":"%s","note":"%s"}' "$(cat "$1")" "$1""#);
        let out = transcribe(&exe, b"hello", "M4A", Duration::from_secs(10)).unwrap();
        assert_eq!(out["text"], "hello");
        let copy = out["note"].as_str().unwrap();
        assert!(copy.ends_with("recording.m4a"), "{copy}");
        assert!(!Path::new(copy).exists() && !Path::new(copy).parent().unwrap().exists());
    }

    #[test]
    fn an_unlisted_extension_never_reaches_the_disk_or_the_helper() {
        let dir = tempfile::tempdir().unwrap();
        let ran = dir.path().join("ran");
        let exe = stub(dir.path(), &format!("touch '{}'; echo '{{}}'", ran.display()));
        for ext in ["sh", "", "m4a/../../x", "webm"] {
            assert_eq!(transcribe(&exe, b"x", ext, Duration::from_secs(5)).unwrap()["kind"], "unreadable", "{ext}");
        }
        assert!(!ran.exists());
    }

    #[test]
    fn a_crash_or_a_hang_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let crash = stub(dir.path(), "exit 134");
        assert!(transcribe(&crash, b"x", "m4a", Duration::from_secs(5)).unwrap_err().contains("stopped"));
        let hang = stub(dir.path(), "exec sleep 30");
        assert!(transcribe(&hang, b"x", "m4a", Duration::from_millis(300)).unwrap_err().contains("too long"));
    }

    /// The real engine on real speech: `say` speaks, the built helper reads it back.
    #[cfg(target_os = "macos")]
    #[test]
    fn apple_engine_reads_spoken_words() {
        let program = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("binaries/noet-speech-{}", env!("NOET_TARGET")));
        if ask(&program, std::ffi::OsStr::new("--status"), STATUS_TIMEOUT).unwrap()["available"] != true {
            eprintln!("skipped: no on-device speech on this Mac");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("talk.aiff");
        assert!(Command::new("say").arg("-o").arg(&file).arg("The boiler service is booked for Tuesday").status().unwrap().success());
        let out = transcribe(&program, &std::fs::read(&file).unwrap(), "aiff", Duration::from_secs(300)).unwrap();
        assert_eq!(out["kind"], "text", "{out}");
        let text = out["text"].as_str().unwrap().to_lowercase();
        assert!(text.contains("boiler service") && text.contains("tuesday"), "{text}");
    }
}
