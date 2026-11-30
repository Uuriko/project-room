# Real Room Hub on a disposable database

Use Node 24 and a Room source checkout with dependencies installed. This harness opens the source SQLite database read-only, backs it up using SQLite’s online backup API (including WAL state), and opens only the private temporary copy with RoomStore. New producer and reviewer identities, an owner token, and a work request exist only on that copy. The HTTP server and connection-drop proxy bind exclusively to loopback. Only synthetic wake fields and worktree output travel to the provider. No captured database or credentials belong in the repository.

On macOS, run the standalone Hub control with outbound networking restricted to loopback:

```sh
sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
  node docs/parity/fixtures/hub-copy.mjs "$ROOM_SOURCE" "$ROOM_DATABASE"
```

For the integrated qualification set `ROOM_SPIKE_HANDOFF` to a private, empty directory shared with the forked T3 Host runner. Start its watcher before the Hub harness. The harness writes the recorded Ask atomically into `ask.json`, waits for `started.json` produced from the provider event, and verifies the exact Ask’s requester can already see working status. The Host supplies the diff and receipt for that Ask. The Hub checks the diff hash, event, provider attempt count, timestamps, T3 thread and run; then validates independent review and revision-bound owner approval. After the Hub commits completion, the proxy destroys the original HTTP response. The producer retries with the same command ID and body. The requester reads the approved work result and the final answer through the ordinary endpoints.

For a native process-kill trial, use a fresh directory, the Host kill watcher and `ROOM_SPIKE_INTERRUPT=1`. A verified start followed by a failed provider and zero final answers yields an interrupted, open Ask. The requester reads the cause on the original request. For a genuine prestart refusal, use the unregistered-project watcher and `ROOM_SPIKE_BEFORE_START=1`. The Hub reads the exact Ask after it records an error and verifies zero attempts in the Host receipt. A recorded failure does not establish whether a worker that already started produced external side effects.

The optional `ROOM_SPIKE_DIFF` input is for a Hub-only control. Its output is always labelled external and cannot provide integrated Host evidence. Run each mode on a freshly created copy. Whole-database `quick_check` runs before and after writes; pre-existing agent identity records and their identity links are compared inside the harness. Temporary copies are removed on normal completion and assertion failures. After a forced termination of the harness itself, its private temporary directory may need removal.

Room source baseline was b07f1282ca6b23b1060a97b4a3569d2d7660f6b1. The checked files contain only the asserted observations. The early integrated run predates the stricter host-receipt and requester-visible timing checks. The final integrated, interruption and refused-before-start records use the strict harness. Owner decisions in these trials are simulated by a separate fixture credential. A production migration or recovery of effects on an arbitrary external provider requires additional evidence.
