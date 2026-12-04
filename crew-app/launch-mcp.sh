#!/bin/sh
set -eu

app_root=${0%/*}
data=$1
channel=$2
if ! IFS= read -r node < "$data/node-executable"; then
  printf '%s\n' 'SIGNAL-99 backend is unavailable. Enable the app and check its health.' >&2
  exit 1
fi
case "$node" in
  /*/node) ;;
  *) printf '%s\n' 'SIGNAL-99 could not resolve the Crew backend Node executable.' >&2; exit 1 ;;
esac
if [ ! -x "$node" ]; then
  printf '%s\n' 'The Crew backend Node executable is missing. Restart the SIGNAL-99 App.' >&2
  exit 1
fi
exec "$node" "$app_root/mcp.mjs" --crew "$data" "$channel"
