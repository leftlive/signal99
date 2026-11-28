#!/bin/sh
# Package the SwiftPM executable as an ad-hoc signed .app (REQ-124).
set -eu
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

swift build -c release --product Signal99Pager
BIN="$(swift build -c release --show-bin-path)"

APP="$ROOT/dist/Signal99Pager.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/Signal99Pager" "$APP/Contents/MacOS/Signal99Pager"
cp "$ROOT/Info.plist" "$APP/Contents/Info.plist"
cp "$ROOT"/Resources/* "$APP/Contents/Resources/"
printf 'APPL????' > "$APP/Contents/PkgInfo"
codesign --force --sign - "$APP"
echo "built $APP"
