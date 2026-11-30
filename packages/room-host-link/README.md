# Run one assigned Ask on a Room Host

The command takes one operator-selected Ask from an authenticated Room and runs it on an existing T3 Host. Use the same private local configuration and original basis files to reconcile a lost response. The Room record and Host journal carry the result across retries.

```sh
node packages/room-host-link/host-runner.mjs local-config.json attempt-basis.json
```

Supply the existing member credential in the local environment variable `ROOM_HOST_TOKEN`. The configuration binds the saved Room origin, room ID, member ID, work item (or explicit null for a standalone Ask), and the locally approved T3 executable, data directory, checkout, base branch, provider, model and private journal path. Field names are `origin`, `roomId`, `memberId`, `workItemId`, `binary`, `hostData`, `project`, `base`, `provider`, `model` and `journal`. The Host delivers the final answer bound to its provider attempt. An `evidencePath` option is refused before reservation. Original files and diffs can be attached through Room’s existing evidence path under its own authorization. The provider and project must already be available on that T3 Host.

The basis file contains `requestMessageId`, a stable caller `attemptId`, and the selected request’s original `expectedRequestRevision` and `contextEventId`. Get the latter two from the authorized selected Ask. Keep the original basis across retries, including after status updates advance the revision. The journal binds it to this machine's admission. The existing scoped receivers in Commons continue to serve their routes.

## Verification

```sh
node --test packages/room-host-link/*.test.mjs tests/selected-host-attempt.test.mjs tests/ask-run-status.test.js
node --test --test-name-pattern='original conversation shows host progress' scripts/reply-request-browser-check.mjs
```

The real-provider test accepts a disposable registered T3 project in `ROOM_TRIAL_T3_PROJECT`, the pinned binary in `ROOM_TRIAL_T3`, and its isolated Host data directory in `ROOM_TRIAL_T3_DATA`. Follow the Phase 0 Host instructions for their setup. It drives a native provider turn and checks the original Ask after a simulated lost delivery confirmation. Other tests exercise refusal, stale revisions, concurrent delivery, interruption, oversized answers, and private reads in isolated fixtures.

An existing authorized wake consumer can call `dispatchScopedWake` from `scoped-wake.mjs` with its received pointer and configured scope. The adapter re-reads the original Ask under the recipient’s saved Room identity, checks requester and work scope, and uses the same durable admission as the explicit CLI. In a disposable Room a fresh DM pointer reached a native turn in 3870 ms. Replaying the pointer left one provider attempt and one original answer. This callback is available to the Host integration; existing Commons receivers still use their installed release.

Set `ROOM_HOST_STATUS=1` on the Room server to expose the retained Host observation on authorized selected Ask reads and enable per-Ask receipt timing in the browser. With the setting absent or zero, selected reads skip the Host projection and the existing browser uses its prior run labels. Existing run control remains available.
