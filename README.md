# noet

**Notes you and your AI agents share, on your own machine.**

noet is a fast, quiet notes app. You open it and write. No account, no subscription, and your notes
stay on your own computer. Run it as a desktop app, or run it as a web app on a machine you own and
use it from any browser.

![noet on a desktop: folders, the note list and an open note](docs/guide/images/desktop-dark.png)

<p>
<img src="docs/guide/images/desktop-light.png" alt="The same note in the light Latte theme" width="68%">
<img src="docs/guide/images/phone.png" alt="noet on a phone-sized screen" width="24%">
</p>

## Why

- **Yours.** Notes live on your device. The app works with no network at all.
- **Easy to get out.** Export everything, attachments included, as one zip, any time.
- **Pleasant to write in.** Type `/` for blocks, `#` for a heading, `-` for a list. Tabs, folders,
  search, find in note, pictures and file attachments, several themes.
- **Sync without giving up your notes.** Changes are encrypted on your device before they
  leave it, and devices pair with a QR code, through a relay that cannot read them: the public one at
  relay.noet.online, or your own.
- **Room for agents.** An agent can join your library over MCP, like one more device: see
  [mcp/README.md](mcp/README.md).

**Where things stand.** Writing, folders, checklists, Trash, attachments, backups, export, device sync, the
Docker web app and agent access work today. Installers for Mac, Windows and Linux are on the
[releases page](https://github.com/noetapp/noet/releases/latest): the Mac one is signed and notarized, the
Windows one is not signed yet, so Edge and SmartScreen ask before it downloads and runs
([what to click](docs/guide/install.md#installing-a-downloaded-app)). The iPhone app is built from source and
needs a Mac and Xcode: see [ios-app/](ios-app/README.md). It does device sync like the desktop apps.

## Install

### Web app, with Docker

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

```sh
git clone https://github.com/noetapp/noet
cd noet
docker compose -f docker/compose.yaml up -d --build
```

Open <http://localhost:8080>. That is the whole app, plus your own sync relay.

To use it from your other devices you need HTTPS: see [Run your own server](docs/guide/self-host.md).
To use another port, start it with `NOET_PORT=<port>`.

### Desktop app

Download an installer from the [releases page](https://github.com/noetapp/noet/releases/latest), or
build it yourself (Mac, Linux):

You need [Rust](https://rustup.rs) and [Node.js](https://nodejs.org) 24 or newer. On a Mac also the
Xcode command line tools; on Linux Python 3 and the [Tauri system packages](https://v2.tauri.app/start/prerequisites/).

```sh
git clone https://github.com/noetapp/noet
cd noet
desktop/scripts/build.sh
```

The build leaves its packages in `desktop/dist/`.

- **Mac:** open the `.dmg` and drag noet onto Applications. A copy you build yourself is not signed.
- **Linux:** install the `.deb` with `sudo apt install ./desktop/dist/noet_*.deb`, or run the `.AppImage`.

More in [Install](docs/guide/install.md).

## Your notes and backups

The desktop app keeps notes in a database in your user's app-data folder; the web app keeps them in the
browser. **A browser can clear its storage**, so make backups: the desktop app, Chrome and Edge can
save dated copies to a folder you choose. In any other browser use **Export all** now and then. Restore
is in Settings.

## For developers

| Path | What it is |
|---|---|
| `source-app/` | The app: one set of web files used by the browser, the desktop and the phone |
| `desktop/` | The desktop shell (Tauri) |
| `ios-app/` | The iPhone and iPad shell (Capacitor) |
| `docker/` | The web app and relay image |
| `mcp/` | Agent access over MCP |
| `cloud/`, `host/` | Optional self-run sync service and PHP relays |
| `tests/release-web/` | The web release check, with Docker running: `(cd tests && npm install && npx playwright install chromium webkit)`, then `node tests/release-web/check.mjs` |

The desktop layout check, `node tests/web/desk-ui.mjs`, needs the same `npm install` in `tests/` and
`php` on your PATH (it starts the PHP relay).

Read `AGENTS.md` before changing the app.

## Help and security

No warranty, and back up your notes: see [the disclaimer](DISCLAIMER.md).

Questions: noet.support@gmail.com. Security reports: see [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). Third-party parts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
