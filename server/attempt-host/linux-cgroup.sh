#!/bin/sh
# This helper runs under the attempt supervisor, outside the attempt cgroup.
# The supervisor serializes lifecycle calls and seals launches before stop.
# Its worker credentials must not be able to write to the cgroup hierarchy.
set -eu

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

[ "$#" -ge 3 ] || fail "usage: linux-cgroup.sh operation delegated-root room-attempt-id [arguments]"
operation=$1
root=$2
id=$3
shift 3

case "$id" in
  room-attempt-?*) ;;
  *) fail "invalid attempt identifier" ;;
esac
case "$id" in *[!a-zA-Z0-9_-]*) fail "invalid attempt identifier" ;; esac
[ "$(uname -s)" = Linux ] || fail "attempt containment requires Linux"
root=$(cd -P "$root" && pwd) || fail "delegated cgroup unavailable"
[ "$(stat -f -c '%t' "$root")" = 63677270 ] || fail "delegated root is not cgroup v2"
[ "$root" != /sys/fs/cgroup ] || fail "use a delegated cgroup subtree"
[ -f "$root/cgroup.controllers" ] && [ -f "$root/cgroup.events" ] || fail "use a delegated cgroup subtree"
group=$root/$id
[ ! -L "$group" ] || fail "symlink attempt path refused"

if [ "$operation" = create ]; then
  [ "$#" -eq 0 ] || fail "unexpected create arguments"
  mkdir "$group" || fail "attempt group exists or cannot be created"
  if [ ! -w "$group/cgroup.kill" ] || [ ! -w "$group/cgroup.freeze" ] || [ ! -w "$group/cgroup.procs" ]; then
    rmdir "$group"
    fail "attempt group lacks writable kill, freeze or procs"
  fi
  exit
fi

[ -d "$group" ] && [ -r "$group/cgroup.events" ] || fail "attempt group unavailable"
read_value() {
  expected_key=$1
  while read -r key value; do
    if [ "$key" = "$expected_key" ]; then
      printf '%s\n' "$value"
      return
    fi
  done < "$group/cgroup.events"
  fail "missing kernel status: $expected_key"
}

await_value() {
  key_to_wait=$1
  target=$2
  samples=0
  until [ "$(read_value "$key_to_wait")" = "$target" ]; do
    samples=$((samples + 1))
    [ "$samples" -lt 100 ] || fail "kernel did not confirm $key_to_wait=$target"
    sleep 0.05
  done
}

case "$operation" in
  start)
    [ "$#" -gt 0 ] || fail "supply a trusted worker launch command"
    [ "$(read_value frozen)" = 0 ] || fail "attempt is frozen"
    [ "$(read_value populated)" = 0 ] || fail "attempt already started"
    # No untrusted code runs in this process until the kernel accepts placement.
    printf '%s\n' "$$" > "$group/cgroup.procs" || fail "cannot join attempt group"
    joined=false
    while IFS= read -r member; do
      if [ "$member" = "$$" ]; then
        joined=true
        break
      fi
    done < "$group/cgroup.procs"
    [ "$joined" = true ] || fail "kernel did not confirm attempt membership"
    exec "$@"
    ;;
  freeze)
    [ "$#" -eq 0 ] || fail "unexpected freeze arguments"
    [ "$(read_value populated)" = 1 ] || fail "attempt has no live processes"
    printf '1\n' > "$group/cgroup.freeze"
    await_value frozen 1
    ;;
  resume)
    [ "$#" -eq 0 ] || fail "unexpected resume arguments"
    [ "$(read_value populated)" = 1 ] || fail "attempt has no live processes"
    printf '0\n' > "$group/cgroup.freeze"
    await_value frozen 0
    ;;
  stop)
    [ "$#" -eq 0 ] || fail "unexpected stop arguments"
    printf '1\n' > "$group/cgroup.freeze"
    printf '1\n' > "$group/cgroup.kill"
    await_value populated 0
    await_value frozen 1
    ;;
  state)
    [ "$#" -eq 0 ] || fail "unexpected state arguments"
    printf 'populated %s\nfrozen %s\n' "$(read_value populated)" "$(read_value frozen)"
    ;;
  remove)
    [ "$#" -eq 0 ] || fail "unexpected remove arguments"
    [ "$(read_value populated)" = 0 ] || fail "attempt still has live processes"
    rmdir "$group"
    ;;
  *) fail "unknown attempt operation" ;;
esac
