# Contributing to noet

Technical trap doors. Read before changing the app.

## Map

| Path | What it is |
|---|---|
| `source-app/` | The app, one set of web files for browser, desktop and phone. `Notes.dc.html` is markup and logic, rendered by `support.js`; `noet-extras.js` is attachments, backups, clipboard, sync sign-in and AI cleanup |
| `source-app/bundle-files.txt` | The one list of shipped files. A new `<script>` or stylesheet goes here, with ` v` |
| `desktop/`, `ios-app/`, `docker/` | Desktop (Tauri), iPhone (Capacitor) and server packaging |
| `mcp/` | Agent access over MCP |
| `cloud/`, `host/` | Optional self-run sync service and PHP relays |

## Trap doors

- The template runtime **fails silently** on a `{{ }}` expression it cannot parse. No ternaries or nested
  quotes in bindings: compute in `renderVals()` and bind a simple name.
- Bind boolean attributes (`multiple="{{ true }}"`). A bare attribute reaches React as `""`, which is false.
- Never bind `src` attributes; render images as `background` styles.
- Sync code reads state through `readStateFull()`, never `readState()`: the library may be compressed.
- A new persisted field goes in **both** `persist()` and the boot list. Reload-test it.
- **Stored note HTML is untrusted.** Never assign it to a live element, not even a detached `div`. Use
  `safeNodes()` / `safeHtml()`.
- A `blob:` URL runs on the app's origin: never make one from an attachment under its own type. Use
  `viewType()` / `viewUrl()`.
- `this.state` is ahead of the DOM. Read editor DOM into the note it is tagged with (`dataset.tkNote`).
- Every change of the active note calls `flushEditor()` first, or the pending save overwrites the new note.
- Attachment blobs are stored by id **and** name: renaming the metadata does not move the file.
- Web storage is IndexedDB: wait for `__noetPlatform.ready`, and never `await` a non-IDB promise inside a
  transaction.
- Never swallow a store write failure (`.catch(() => {})`). The user must see it.
- Never put markup into the editor to style or measure it: it gets saved and synced.
- A self-update never reloads by itself.
- No hostnames in code: deployment addresses are keys of `window.__NOET_SYNC_CONFIG` (`sync-config.js`).
- `vendor/`, `docker/vendor/` and the `*.min.js` files are pinned copies. Do not edit them.

## Tests

```sh
tests/run.sh                                  # node suites, against a real throwaway service
node --test desktop/tests/*.test.mjs tests/desktop/*.test.mjs tests/news/*.test.mjs tests/zip/*.test.mjs tests/openlink/*.test.mjs tests/auth/*.test.mjs tests/work-profile/*.test.mjs
(cd tests && npm install && npx playwright install chromium webkit)
node tests/web/desk-ui.mjs                    # the desktop layout in Chromium and WebKit
node tests/release-web/check.mjs              # builds the Docker image and checks it from outside
```

Check the test count, not only "pass". Test ports are in `tests/ports.json`. PHP is needed for the relay
tests.
