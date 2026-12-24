# Install noet

## Which one

| You want | Use |
|---|---|
| One computer, the least fuss | The desktop app |
| Notes in a browser, on a machine you own | Docker |
| Several devices in step (when sync arrives) | Either, plus [your own server](self-host.md) or the shared relay |

Build and start commands are in the [README](../../README.md#install).

## First run

noet opens with a few sample notes and is ready to write in. There is no account. It offers once to set
up a backup folder, where your computer or browser allows one.

## Backups and restore

| Where you run noet | Backups |
|---|---|
| Desktop app | Choose any folder. Dated copies, attachments included, kept 30 days |
| Chrome, Edge | The same, after you choose a folder |
| Safari, Firefox | No folder access: use **Export all** in Settings |

To restore, open **Settings** and choose to restore a backup. It takes an Export all zip, a backup
folder or one dated snapshot.

## Updating

**Docker:** `git pull`, then `docker compose -f docker/compose.yaml up -d --build`. The relay's data is
in a Docker volume and stays. Notes you wrote in the web app stay in your browser. An open tab offers
**Update** when it sees the new version.

**Desktop:** `git pull`, then `desktop/scripts/build.sh`. Your notes are outside the app and stay.

## Removing

Export your notes first. `docker compose -f docker/compose.yaml down` stops the server;
`down -v` also **deletes** the server's copy of your library.
