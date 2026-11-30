# Phase 0 disposable Host

The spike drives a real pinned T3 server through its host-local CLI. T3 runs the signed-in Codex provider, creates the git worktree and records the native provider turn. The adapter reads one synthetic Hub Ask, reconciles its title, T3 thread, run, native turn and actual worktree diff, then writes evidence back to the disposable Hub handoff. This file transport is a spike boundary. It does not install a receiver, grant access or import an identity.

## Reproduce on an ARM Mac

Use a private temporary directory with at least 700 MiB free for the release and its data. In our trial a 768 MiB HFS+ RAM disk avoided consuming the Mac's remaining startup-disk space. The release was extracted there and the archive removed after hash verification. The version and source pin are recorded in ADOPTED.md.

```sh
trial=$(mktemp -d)
export T3CODE_HOME="$trial/host"
version=0.1.14-nightly.20261129.5452
archive="t3-$version-darwin-arm64.tar.gz"
curl -fLsS "https://github.com/pingdotgg/t3code/releases/download/v$version/$archive" -o "$trial/$archive"
(cd "$trial" && echo "9fd6e418330d7a351ed1ea8f7401a362e3c751e41e4bced252fdec1832906b5d  $archive" | shasum -a 256 -c - && tar -xzf "$archive")
binary="$trial/t3-$version-darwin-arm64/t3"
mkdir -p "$trial/repo" "$trial/handoff"
git -C "$trial/repo" init -q -b main
echo before > "$trial/repo/fixture.txt"
git -C "$trial/repo" add fixture.txt
git -C "$trial/repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm seed
port=$(python3 -c "import socket;s=socket.socket();s.bind(('127.0.0.1',0));print(s.getsockname()[1]);s.close()")
"$binary" serve --mode desktop --no-browser --host 127.0.0.1 --port "$port" "$trial/repo" > "$trial/server.log" 2>&1 &
server_pid=$!
```

Once ready, register the test project and start the watcher. The Hub copy harness can then emit its persisted Ask into the same handoff directory.

```sh
"$binary" project add "$trial/repo"
python3 packages/room-host/spike-turn.py --binary "$binary" --host-data "$T3CODE_HOME" --project "$trial/repo" --handoff "$trial/handoff"
```

A session counts as started only on a running provider turn with a strong native reference, looked up under the matching Ask and attempt. The published happy-path receipt measured 3527 ms from recorded wake to provider activity. The resulting worktree patch changed the one fixture line from `before` to `after`. One provider attempt was present. The watcher requires Python 3.9 or newer and a signed-in Codex provider offering the selected model.

For the interruption control create an empty second handoff directory and touch `$T3CODE_HOME/phase0-test-only`. Run the watcher with `--interrupt` and the new directory. Once it observes the real provider turn it checks the fixture Host owns exactly one active run, finds the unique direct Codex child of that Host PID and kills that child. The harness reports how the T3 projection classified the run and whether a final assistant message was saved. Its local CLI client is cleaned up even if the provider never returns. Stop the fixture server with `kill "$server_pid"` when finished. Never use your normal T3 data directory for the interruption test.

## Replay and uncertainty

Run the first watcher with `--drop-delivery` to inject loss after the Host SQLite transaction stores the result. The watcher exits without creating `result.diff`. Invoke the same command again with the same Ask and omit `--drop-delivery`. The saved diff and receipt are delivered without a new T3 launch. The matching Host and replay receipts in this directory record one thread, run and provider attempt on both sides of the retry. Run `python3 -B packages/room-host/test_admission.py` to exercise concurrent admission and saved-result replay without a vendor call.

The ledger admits the Ask before launching the provider. A crash between admission and saving a result leaves the original admission outstanding. Redelivery reports uncertainty and withholds a second launch. Automatic reconciliation of that window and takeover authorization are subsequent integration work.

To verify a failure before starting, run the watcher with a fresh handoff and `--unregistered-project`. It asks the real T3 server to resolve a nonexistent test project. The watcher requires the explicit preflight refusal and checks that zero threads exist for that Ask before publishing the failure. In the killed-provider control T3 instead persisted `failed` on a real run after a native start at 3955 ms. The two interruption receipts preserve the difference between an action that could never start and one whose effects require reconciliation.
