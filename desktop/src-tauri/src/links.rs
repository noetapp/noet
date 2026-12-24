//! Which URLs the window may load, and which may be handed to the system.
use tauri::Url;

/// A link the system may open: web or mail only (never file:, never an app scheme).
pub fn external(url: &str) -> Option<Url> {
    let url = Url::parse(url).ok()?;
    matches!(url.scheme(), "http" | "https" | "mailto").then_some(url)
}

/// The app's own pages (tauri://localhost, or http://tauri.localhost on Windows) and the
/// in-memory frames the previews use.
pub fn stays_in_app(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => cfg!(windows) && url.host_str() == Some("tauri.localhost"),
        "about" | "blob" => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_links_leave_the_app() {
        for ok in ["https://example.org/a", "http://example.org", "mailto:a@example.org"] {
            assert!(external(ok).is_some(), "{ok}");
        }
        for no in ["file:///etc/passwd", "javascript:alert(1)", "smb://host/share", "/bin/sh", ""] {
            assert!(external(no).is_none(), "{no}");
        }
    }

    #[test]
    fn the_window_never_navigates_away_from_the_app() {
        let stays = |u: &str| stays_in_app(&Url::parse(u).unwrap());
        assert!(stays("tauri://localhost/Notes.dc.html"));
        assert!(stays("about:blank"));
        assert!(!stays("https://example.org/"));
        assert!(!stays("file:///etc/passwd"));
        assert!(!stays("data:text/html,<p>x</p>"));
    }
}
