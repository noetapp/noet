#!/usr/bin/env bash
# noet iOS build: stage shared web bundle -> cap sync -> xcodebuild.
#
#   build-ios.sh sim     [--no-launch]
#       Debug build for the iOS 26.5 simulator, install + launch on SIM_NAME
#       (default "noet-iPhone", created on first use).
#   build-ios.sh device  [--install]
#       Debug build for a physical iPhone, automatic signing with your TEAM_ID. Installs via
#       `xcrun devicectl` only with --install (DEVICE_ID=<your device>). Env is always prod.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$HERE"
MODE="${1:-}"; shift || true
LAUNCH=1; INSTALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-launch) LAUNCH=0; shift ;;
    --install) INSTALL=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
BUNDLE_ID=online.noet.app
TEAM="${TEAM_ID:-}"
SIM_NAME="${NOET_SIM_NAME:-${SIM_NAME:-noet-iPhone}}"
SIM_RUNTIME="${SIM_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-26-5}"
SIM_TYPE="${NOET_SIM_TYPE:-${SIM_TYPE:-com.apple.CoreSimulator.SimDeviceType.iPhone-17}}"
DEVICE_ID="${DEVICE_ID:-}"
DERIVED="$HERE/build/DerivedData"
PROJ="$HERE/ios/App/App.xcodeproj"

stage_and_sync() {
  ./scripts/stage-web.sh
  npx cap sync ios >/dev/null
}

sim_udid() {
  local u
  u=$(xcrun simctl list devices -j | /usr/bin/python3 -c "
import json,sys
d=json.load(sys.stdin)['devices'].get('$SIM_RUNTIME',[])
print(next((x['udid'] for x in d if x['name']=='$SIM_NAME' and x['isAvailable']),''))")
  if [ -z "$u" ]; then u=$(xcrun simctl create "$SIM_NAME" "$SIM_TYPE" "$SIM_RUNTIME"); fi
  echo "$u"
}

case "$MODE" in
  sim)
    stage_and_sync
    UDID=$(sim_udid)
    xcrun simctl boot "$UDID" 2>/dev/null || true
    xcrun simctl bootstatus "$UDID" -b >/dev/null
    xcodebuild -project "$PROJ" -scheme App -configuration Debug \
      -destination "id=$UDID" -derivedDataPath "$DERIVED" -quiet build
    APP="$DERIVED/Build/Products/Debug-iphonesimulator/App.app"
    xcrun simctl install "$UDID" "$APP"
    echo "installed $BUNDLE_ID on $SIM_NAME ($UDID)"
    if [ "$LAUNCH" = 1 ]; then xcrun simctl launch "$UDID" "$BUNDLE_ID"; fi
    ;;
  device)
    [ -n "$TEAM" ] || { echo "set TEAM_ID to your Apple developer team" >&2; exit 2; }
    [ "$INSTALL" = 0 ] || [ -n "$DEVICE_ID" ] || { echo "set DEVICE_ID (xcrun devicectl list devices)" >&2; exit 2; }
    stage_and_sync
    xcodebuild -project "$PROJ" -scheme App -configuration Debug \
      -destination "generic/platform=iOS" -derivedDataPath "$DERIVED" \
      -allowProvisioningUpdates DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic -quiet build
    APP="$DERIVED/Build/Products/Debug-iphoneos/App.app"
    codesign -dv "$APP" 2>&1 | grep -E 'Identifier|TeamIdentifier|Authority' || true
    if [ "$INSTALL" = 1 ]; then
      echo "installing to $DEVICE_ID — unlock the phone first"
      xcrun devicectl device install app --device "$DEVICE_ID" "$APP"
      xcrun devicectl device process launch --device "$DEVICE_ID" "$BUNDLE_ID"
    else
      echo "built + signed: $APP (not installed; pass --install)"
    fi
    ;;
  *) echo "usage: build-ios.sh sim|device [...]" >&2; exit 2 ;;
esac
