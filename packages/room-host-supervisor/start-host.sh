#!/bin/sh
# POSIX Host entry point. Pass the installed T3 server command and its arguments verbatim.
set -eu
: "${ROOM_HUB_ORIGIN:?set the Room Hub origin}"
[ "$#" -gt 0 ] || { echo 'Supply the Host executable and its arguments' >&2; exit 2; }
node "$(dirname "$0")/await-hub.mjs" "$ROOM_HUB_ORIGIN"
exec "$@"
