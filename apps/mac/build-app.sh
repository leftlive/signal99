#!/bin/sh
# Package the SwiftPM executable as an ad-hoc signed .app (REQ-124).
set -eu
ROOT="$(cd "$(dirname "$0")" && pwd -P)"
cd "$ROOT"
REPO="$(cd "$ROOT/../.." && pwd -P)"
ASSETS="$REPO/apps/web/public/assets/v3"
ESBUILD="$REPO/node_modules/.bin/esbuild"
test -x "$ESBUILD" || { echo "Run npm ci at the repository root before packaging." >&2; exit 1; }
REVISION=""
if [ "${SIGNAL99_RELEASE_BUILD:-0}" = 1 ]; then
    test -z "$(git -C "$REPO" status --porcelain)" || { echo "Build release apps from a clean checkout." >&2; exit 1; }
    REVISION="$(git -C "$REPO" rev-parse HEAD)"
fi

if [ "${SIGNAL99_MAC_UNIVERSAL:-0}" = 1 ]; then
    set -- --arch arm64 --arch x86_64
else
    set --
fi
if [ -n "$REVISION" ]; then
    set -- "$@" -Xswiftc -file-prefix-map -Xswiftc "$REPO=/signal99-source" \
        -Xswiftc -debug-prefix-map -Xswiftc "$REPO=/signal99-source"
fi
swift build -c release --product Signal99Pager "$@"
BIN="$(swift build -c release --show-bin-path "$@")"

APP="${SIGNAL99_APP_OUTPUT:-$ROOT/dist/Signal99Pager.app}"
if [ -n "${SIGNAL99_APP_OUTPUT:-}" ] && [ -e "$APP" ]; then
    echo "Choose a new output path for the candidate: $APP" >&2
    exit 1
fi
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/Signal99Pager" "$APP/Contents/MacOS/Signal99Pager"
cp "$ROOT/Info.plist" "$APP/Contents/Info.plist"
cp "$ROOT"/Resources/* "$APP/Contents/Resources/"
PAGER="$APP/Contents/Resources/Pager"
mkdir -p "$PAGER"
cp "$REPO/apps/web/public/assets/pager/"d1.css "$REPO/apps/web/public/assets/pager/"d1.png "$PAGER/"
if [ -n "${SIGNAL99_BUNDLE_ID:-}" ]; then
    /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $SIGNAL99_BUNDLE_ID" "$APP/Contents/Info.plist"
fi
DAN="$APP/Contents/Resources/Dan"
mkdir -p "$DAN"
"$ESBUILD" "$ROOT/dan/player.ts" --bundle --format=iife --target=safari17 --outfile="$DAN/player.js"
node "$ROOT/dan/copy-assets.mjs" "$ASSETS" "$DAN"
if [ -n "$REVISION" ]; then
    printf '%s\n' "$REVISION" > "$APP/Contents/Resources/Signal99SourceRevision"
    /usr/bin/strip -S "$APP/Contents/MacOS/Signal99Pager"
fi
printf 'APPL????' > "$APP/Contents/PkgInfo"
/usr/bin/codesign --force --sign - "$APP"
/usr/bin/codesign --verify --strict "$APP"
echo "built $APP"
