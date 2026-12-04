#!/bin/sh
# Runs on the user's Mac and needs only macOS system utilities.
set -eu
umask 077

base=$1
channel=$2
dan=$3
version=$4
bundle=$5
arm_url=$6
arm_sha=$7
intel_url=$8
intel_sha=$9
shift 9
case "$bundle" in
  live.left.signal99.pager.candidate.*) default_applications="$HOME/Applications/SIGNAL-99 Candidate" ;;
  *) default_applications="$HOME/Applications" ;;
esac
applications=${1:-"$default_applications"}
receiver="$base/pager?ch=$channel"
target="$applications/Signal99Pager.app"
prefs="$HOME/Library/Preferences/$bundle"
err() { printf '%s\n' "$1" "Web Receiver: $receiver" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || err "Run this installer on your Mac."
case "$base" in https://*|http://*) ;; *) err "Invalid Exchange URL." ;; esac
case "$channel" in ''|*[!A-Za-z0-9_-]*) err "Invalid channel." ;; esac
case "$dan" in show|hide) ;; *) err "Choose whether to show Dan." ;; esac
case "$bundle" in live.left.signal99.pager|live.left.signal99.pager.candidate.*) ;;
  *) err "Invalid app identifier." ;; esac
case "$bundle" in *[!A-Za-z0-9.-]*) err "Invalid app identifier." ;; esac

arch="$(uname -m)"
if [ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
case "$arch" in
  arm64) asset=$arm_url; expected=$arm_sha ;;
  x86_64) asset=$intel_url; expected=$intel_sha ;;
  *) err "No Mac package is available for $arch." ;;
esac
[ "${#expected}" -eq 64 ] || err "This release has no Mac package for $arch."
case "$expected" in *[!a-f0-9]*) err "Invalid SHA-256." ;; esac
case "$asset" in
  https://github.com/leftlive/signal99/releases/download/*) protocols='=https' ;;
  http://127.0.0.1:*) protocols='=http' ;;
  *) err "The download URL is not a SIGNAL-99 release endpoint." ;;
esac

mkdir -p "$applications" || err "Could not create the user Applications directory."
lock="$applications/.signal99-install.lock"
mkdir "$lock" 2>/dev/null || err "An installation is already in progress."
scratch="$applications/.signal99-pending-$bundle"
keep_pending=0
committed=0
rollback() {
  if [ -e "$scratch/moved" ] || [ -e "$scratch/previous.app" ]; then
    if [ -e "$target" ] && [ ! -e "$scratch/failed.app" ]; then
      /bin/mv "$target" "$scratch/failed.app" || return 1
    fi
    if [ -e "$scratch/previous.app" ]; then /bin/mv "$scratch/previous.app" "$target" || return 1; fi
    /bin/rm -f -- "$scratch/moved"
  fi
  [ -e "$scratch/preferences-changed" ] || return 0
  if [ -e "$scratch/preferences.plist" ]; then
    /usr/bin/defaults import "$prefs" "$scratch/preferences.plist" || return 1
  elif [ -e "$scratch/no-preferences" ]; then
    /usr/bin/defaults delete "$prefs" >/dev/null 2>&1 || true
  fi
}
cleanup() {
  if [ "$keep_pending" = 0 ]; then
    if [ "$committed" = 1 ] || rollback; then
      /bin/rm -rf -- "$scratch"
    else
      printf "%s\n" "Could not restore automatically. The previous version is backed up at $scratch." >&2
    fi
  fi
  /bin/rmdir "$lock"
}
trap cleanup EXIT
trap "exit 1" HUP INT TERM

zip="$scratch/Signal99Pager.zip"
staged="$scratch/Signal99Pager.app"
plist() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist"; }

download() {
  /usr/bin/curl --silent --show-error --fail --location --max-time 180 --max-filesize 104857600 \
    --proto "$protocols" --proto-redir "$protocols" --output "$zip" -- "$asset" ||
    err "Could not download the Mac package."
  receipt="$(/usr/bin/shasum -a 256 "$zip")"
  [ "${receipt%% *}" = "$expected" ] || err "The Mac package failed SHA-256 verification."
  /usr/bin/ditto -x -k "$zip" "$scratch" || err "Could not extract the Mac app."
  [ "$(plist "$staged" CFBundleIdentifier)" = "$bundle" ] &&
    [ "$(plist "$staged" CFBundleShortVersionString)" = "$version" ] &&
    [ "$(plist "$staged" CFBundleExecutable)" = Signal99Pager ] ||
    err "The Mac app version or identifier does not match the release."
  architectures="$(/usr/bin/file -b "$staged/Contents/MacOS/Signal99Pager")"
  printf '%s\n' "$architectures" | /usr/bin/grep -wq "$arch" || err "The Mac package does not contain a $arch executable."
  /usr/bin/codesign --verify --strict "$staged" >/dev/null 2>&1 || err "The Mac package failed signature verification."
  # curl does not set download provenance. Keep the normal per-app system check.
  /usr/bin/xattr -w com.apple.quarantine "0081;$(printf '%x' "$(date +%s)");SIGNAL-99;" "$staged" ||
    err "Could not mark the Mac package as downloaded."
}

signature="$(printf "%s\n" "$base" "$channel" "$dan" "$version" "$expected" | /usr/bin/shasum -a 256)"
pending_status() {
  touch "$scratch/awaiting-approval" || err "Could not save the pending approval state."
  keep_pending=1
  printf "%s\n" "status=waiting_approval" "macOS is waiting for approval. Verify the release source and SHA-256, then go to System Settings → Privacy & Security and choose Open Anyway. Retry the installation or use --cancel-pending to restore the previous version."
}

if [ -e "$scratch" ]; then
  [ -d "$scratch" ] && [ ! -L "$scratch" ] || { keep_pending=1; err "Invalid installation transaction directory."; }
  if [ "${2:-}" = --cancel-pending ]; then
    if ! rollback; then keep_pending=1; err "Could not restore the previous version. Keep the installation backup."; fi
    committed=1
    printf "%s\n" "status=cancelled"
    exit 0
  fi
  [ -f "$scratch/attempt" ] || err "The interrupted installation was rolled back. Run the installer again."
  [ "$(cat "$scratch/request")" = "$signature" ] || {
    keep_pending=1
    err "Another installation is waiting for approval. Resume or cancel that installation."
  }
  attempt="$(cat "$scratch/attempt")"
else
  [ "${2:-}" != --cancel-pending ] || err "There is no pending installation."
  mkdir "$scratch"
  if [ -e "$target" ] || [ -L "$target" ]; then
    [ ! -L "$target" ] && [ "$(plist "$target" CFBundleIdentifier)" = "$bundle" ] ||
      err "Another app already exists at the target path and has been preserved."
  fi

  headers="$(/usr/bin/curl --silent --show-error --fail --max-time 8 --dump-header - --output /dev/null -- "$receiver")" ||
    err "This Mac cannot reach the Exchange."
  printf '%s\n' "$headers" | /usr/bin/grep -qi '^x-signal99-receiver: 1' ||
    err "The URL did not identify itself as a SIGNAL-99 receiver."
  download
  if /usr/bin/defaults read "$prefs" >/dev/null 2>&1; then
    /usr/bin/defaults export "$prefs" "$scratch/preferences.plist" || err "Could not back up the existing app settings."
  else
    touch "$scratch/no-preferences"
  fi
  if [ ! -e "$target" ] || ! /usr/bin/diff -qr "$staged" "$target" >/dev/null 2>&1; then
    if [ -e "$target" ]; then /bin/mv -- "$target" "$scratch/previous.app"; fi
    touch "$scratch/moved"
    /bin/mv -- "$staged" "$target" || err "Could not write to the user Applications directory."
  fi
  touch "$scratch/preferences-changed"
  /usr/bin/defaults write "$prefs" signal99.serverBaseURL -string "$base"
  /usr/bin/defaults write "$prefs" signal99.channelId -string "$channel"
  /usr/bin/defaults write "$prefs" signal99.showDan -bool "$([ "$dan" = show ] && printf true || printf false)"
  attempt="$(/usr/bin/uuidgen)"
  /usr/bin/defaults write "$prefs" signal99.installAttempt -string "$attempt"
  printf "%s\n" "$signature" > "$scratch/request"
  printf "%s\n" "$attempt" > "$scratch/attempt"
fi

connected() {
  [ "$(/usr/bin/defaults read "$prefs" signal99.connectedInstallAttempt 2>/dev/null || true)" = "$attempt" ] &&
    [ "$(/usr/bin/defaults read "$prefs" signal99.connectedInstallVersion 2>/dev/null || true)" = "$version" ]
}
awaiting_system_approval() {
  # LaunchServices can return success while Gatekeeper still holds a process
  # before startup. The process can be gone by the time Open Anyway appears.
  [ "$(/usr/bin/defaults read "$prefs" signal99.startedInstallAttempt 2>/dev/null || true)" != "$attempt" ] || return 1
  /usr/bin/xattr -p com.apple.quarantine "$target" >/dev/null 2>&1 || return 1
  assessment=0
  /usr/sbin/spctl --assess --type execute "$target" >/dev/null 2>&1 || assessment=$?
  [ "$assessment" = 3 ] || return 1
  [ ! -f "$scratch/awaiting-approval" ] || return 0
  predicate="process == \"syspolicyd\" AND subsystem == \"com.apple.syspolicy.exec\" AND eventMessage CONTAINS \"(bundle_id: $bundle)\""
  /usr/bin/log show --start "$opened_at" --style compact --predicate "$predicate" 2>/dev/null |
    /usr/bin/grep -Eq 'Prompt shown \(6, 0\), waiting for response|Adding Gatekeeper denial breadcrumb \(open\)'
}
if ! connected; then
  opened_at="$(/bin/date '+%Y-%m-%d %H:%M:%S')"
  if ! opened="$(/usr/bin/open "$target" 2>&1)"; then
    case "$opened" in
      *-10826*|*unidentified\ developer*|*cannot\ be\ verified*|*无法验证*) pending_status; exit 0 ;;
      *NSPOSIXErrorDomain*"Code=16 "*)
        # LaunchServices can report EBUSY while an already observed approval
        # prompt owns the translocated process. Give that launch time to reply.
        [ -f "$scratch/awaiting-approval" ] ||
          err "macOS could not open the app. Restoring the previous version."
        ;;
      *) err "macOS could not open the app. Restoring the previous version." ;;
    esac
  fi
  for second in 1 2 3 4 5 6 7 8; do
    connected && break
    sleep 1
  done
fi
if ! connected; then
  if awaiting_system_approval && ! connected; then pending_status; exit 0; fi
  connected || err "The app did not confirm its channel connection. Restoring the previous version. Close any running copy and retry."
fi
committed=1
printf "%s\n" "status=connected" "Installed: $target" "Channel: $channel" "Connected: the Mac pager received the channel state."
