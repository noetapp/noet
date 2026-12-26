# noet for iPhone and iPad

A Capacitor 8 shell around `../source-app`, with no fork of the app's logic. You need a Mac, Xcode 26 or newer with
an iOS simulator installed (Xcode: Settings, Components), Node.js 24 or newer, [pnpm](https://pnpm.io) and,
for a real device, an Apple developer account.

```sh
cd ios-app
pnpm install
scripts/build-ios.sh sim                               # build, install and launch in a simulator
TEAM_ID=<your team> scripts/build-ios.sh device        # a signed build; add --install DEVICE_ID=<id>
```

`scripts/stage-web.sh` copies the files in `source-app/bundle-files.txt` into `www/`. The app uses
`source-app/sync-config.js` (sync off) unless `NOET_SYNC_CONFIG=<file>` names another one.

Device sync works as on the desktop: Settings, then Sync with my other devices. Turn it on, or join with the
code (scan the square or paste it). iOS does not run the app in the background, so it catches up when you open it.

Set your own bundle identifier in Xcode before signing.
