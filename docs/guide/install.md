# Install noet

## Which one

| You want | Use |
|---|---|
| One computer, the least fuss | The desktop app |
| Notes in a browser, on a machine you own | Docker |
| Several devices in step | Either, plus [your own server](self-host.md) or the shared relay |

Installers are on the [releases page](https://github.com/noetapp/noet/releases/latest). Build and start
commands are in the [README](../../README.md#install).

## Installing a downloaded app

Download only from the releases page above. To be sure you have the same file, compare its SHA-256 with
`SHA256SUMS` there.

### Mac (macOS 13 or later, Apple silicon or Intel)

Open `noet_<version>_universal.dmg`, drag **noet** onto **Applications** and open it from there. The app
is signed and notarized by Apple, so macOS only asks you to confirm that you want to open something
downloaded from the internet: click **Open**.

### Windows 10 or 11 (64-bit)

The installer is not code-signed yet, so your browser and Windows may each warn you.

1. **Edge** may block the download: *noet_<version>_x64-setup.exe isn't commonly downloaded*. In the
   Downloads list, choose **…** next to the file, then **Keep**. In the box that opens, click the arrow
   next to **Delete**, then **Keep anyway**.
2. Run the file. SmartScreen shows **Windows protected your PC**: click **More info**, then
   **Run anyway**.

It installs for your user only, and downloads Microsoft's WebView2 if the PC does not have it.
Tested on Windows 11.

### Linux (x86-64; Ubuntu 22.04, Debian 12 or newer)

**Debian, Ubuntu, Mint, Zorin:** install the `.deb`. It adds noet to your app menu and fetches what it
needs. Run this in the folder you downloaded it to (the `./` matters):

```sh
sudo apt install ./noet_<version>_amd64.deb
```

**Other distributions:** use the `.AppImage`. A downloaded file is not allowed to run, so allow it
first, then start it:

```sh
chmod +x noet_<version>_amd64.AppImage
./noet_<version>_amd64.AppImage
```

If the message is about FUSE or `fusermount`, install your distribution's `fuse3` package, or add
`--appimage-extract-and-run`.

## First run

noet opens with a few sample notes and is ready to write in. There is no account. It offers once to set
up a backup folder, where your computer or browser allows one.

## Checklists

Type `/checklist` and press Enter, or start a line with `[] ` or `- [ ] `. Enter adds the next item;
Enter on an empty item ends the list. Click or tap a box to tick it, or press ⌘/Ctrl+Enter on the line.
Markdown export and import use `- [ ]` and `- [x]`.

## Trash

A deleted note goes to **Trash**, in the sidebar, with its files. Restore it from there, delete it
forever, or empty the Trash. Nothing leaves the Trash on its own. Without device sync the Trash is on
this device only. With device sync it also lists notes deleted on your other devices, and Delete
forever applies to them too. Backups and **Export all** do not include the Trash.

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
