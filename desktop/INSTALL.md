# Install noet

noet is not signed with a paid Apple or Microsoft certificate yet, so your computer warns
you the first time. Download it only from the official noet page, and compare the file's
SHA-256 with `SHA256SUMS` if you want to be sure it is the same file.

## Mac (macOS 13 or later, Apple silicon or Intel)

1. Open `noet_<version>_universal.dmg` and drag **noet** onto **Applications**.
2. Open noet from Applications. macOS says **"noet" Not Opened** (Apple could not verify it
   is free of malware). Click **Done**. Do not click Move to Trash.
3. Open **System Settings > Privacy & Security** and scroll to **Security**. Next to
   *"noet" was blocked to protect your Mac*, click **Open Anyway**.
4. In the next box click **Open Anyway** again, then enter an administrator's name and
   password.

This happens once per installed version. A work Mac may not allow step 4.
Right-click > Open no longer gets past the warning on current macOS.

## Linux (x86-64; Ubuntu 22.04, Debian 12 or newer)

**Debian, Ubuntu, Mint, Zorin:** install the `.deb`. It adds noet to your app menu and
fetches what it needs.

    sudo apt install ./noet_<version>_amd64.deb

**Other distributions:** use the `.AppImage`. A downloaded file is not allowed to run, so
first tick *Properties > Allow executing file as program* (or `chmod +x`), then open it.
If nothing happens, run it from a terminal; if the message is about FUSE or `fusermount`,
install your distribution's `fuse3` package, or add `--appimage-extract-and-run`.

## Windows 10 or 11 (64-bit)

Tested on Windows 11. Run `noet_<version>_x64-setup.exe`. SmartScreen shows
**Windows protected your PC**: click **More info**, then **Run anyway**. It installs for
your user only, and downloads Microsoft's WebView2 if the PC does not have it.

## Your notes

Updating or reinstalling keeps them. There is no automatic update yet: install the newer
version over the old one. They are stored in:

- Mac: `~/Library/Application Support/online.noet.desktop/`
- Linux: `~/.local/share/online.noet.desktop/`
- Windows: `%APPDATA%\online.noet.desktop\`
