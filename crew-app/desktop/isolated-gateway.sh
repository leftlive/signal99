#!/bin/sh
# Starts a fresh headless test gateway in the foreground. Run with Node 24 on PATH.
set -eu
umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/s99-dan.XXXXXX")
mkdir -p "$scratch/home" "$scratch/crew" "$scratch/kiro" "$scratch/tmp" "$scratch/project"
node=$(command -v node)
export DAN_NODE_BIN=${node%/*}
printf '%s\n' '#!/bin/sh' 'set -eu' '
scratch=${0%/*}
: "${DAN_NODE_BIN:?Set DAN_NODE_BIN to the Node 24 bin directory}"
cd "$scratch/project"
exec /usr/bin/env -i HOME="$scratch/home" KIROCREW_HOME="$scratch/crew" \
  KIRO_HOME="$scratch/kiro" TMPDIR="$scratch/tmp" \
  XDG_CONFIG_HOME="$scratch/home/.config" XDG_STATE_HOME="$scratch/home/.local/state" \
  XDG_CACHE_HOME="$scratch/home/.cache" XDG_DATA_HOME="$scratch/home/.local/share" \
  NVM_DIR="$scratch/home/.nvm" PATH="$DAN_NODE_BIN:/usr/bin:/bin:/usr/sbin:/sbin" \
  KIROCREW_TELEMETRY=0 DO_NOT_TRACK=1 PYTHONDONTWRITEBYTECODE=1 \
  /Applications/KiroCrew.app/Contents/Resources/backend-dist/kirocrew-backend/bin/kirocrew "$@"' > "$scratch/crew-isolated"
chmod 700 "$scratch/crew-isolated"
printf '%s\n' "$scratch"
exec "$scratch/crew-isolated" gateway --test-mode --no-crons > "$scratch/gateway-private.log" 2>&1
