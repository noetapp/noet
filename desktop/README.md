# Noet desktop (Tauri)

The same app files as the web (`../source-app`), in a system web view. Build for this
machine with `desktop/scripts/build.sh`; it stages the files into `desktop/www` first. What users do to install: [INSTALL.md](INSTALL.md).

- The page reaches Rust only through the commands in `src-tauri/build.rs`.
- Notes are in SQLite (`noet.db`) in the app-data folder, on the iPhone schema (`src-tauri/schema.sql`,
  pinned to `noet-platform.js` by `tests/desktop`). Attachments are files in `attachments/` beside it.
- The backup folder is set only by the system's folder dialog. Snapshots go to `backups/`,
  attachments to `files/`.
- Export all is written to the file picked in the system's save dialog, a few MB at a time. Other
  downloads land in Downloads. Pop-out windows get no commands.
- AI calls and their keys go through Rust. Device sync calls its relay from the page, so the content
  policy allows any https address and this computer's loopback (`scripts/stage-web.mjs`).
- Tests: `desktop/scripts/build.sh test`, `node --test tests/desktop/*.test.mjs desktop/tests/*.test.mjs`.
