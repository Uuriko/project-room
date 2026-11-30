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

## Follow assigned decisions

The primary Host can follow all eligible decisions for its existing agent membership and approved requester/work scope. Start the existing Host command in decision mode:

```sh
node packages/room-host-link/host-runner.mjs local-config.json --follow-assigned
```

Set `followDecisionActions: true`, an explicit `allowedRequesterIds` list and an exact `workItemId` in the local config. The primary polls authorized Work every two seconds. It discovers existing and new original Asks, advances pending registered assignments, sends the approved defect to the assigned fixer, and returns the independently verified result on the original Ask. Startup recovers from Work without a new incoming message. The explicit `--follow-decision ORIGINAL_ASK_ID` variant follows one selected Ask until it settles. Neither command installs a service.

A Host with its own scheduler can call `decisionPoller({client,config,signal,onError}).tick()` on its existing poll cycle. Role Hosts use the existing `dispatchScopedWake` callback from a receiver already enrolled for registered private Ask wakes. Each role must allow the expected requester (the primary sends the builder/reviewer/fixer assignments; the fixer sends the verifier assignment) and its actual work scope. The decision-only receiver executes only Hub-projected, viewer-bound assignment metadata. Ordinary enrolled receivers keep their existing policy. Pin `decisionVendor` for provider aliases; Codex maps to OpenAI and Claude Agent maps to Anthropic. The selected Git revision must exist in the authorized local repository on each executing Host.

A stale fixer claim returns to the requester before a provider starts. Each provider uses its own isolated worktree. The fixer commits its change and reports a shareable test summary. The verifier must return a passing verdict with evidence on that exact, clean revision. The receiver journals the exact submission before sending it, and the Hub binds a retry to the same decision and role Ask.

Run `node --test packages/room-host-link/decision-continuation.test.mjs` for the isolated Hub/Git test. The opt-in native variant expects `ROOM_DECISION_NATIVE_FIXTURE` to name a private trial root under `/private/tmp/room-decision-qualification.*` with a `.scripted-copy-only` sentinel, an authenticated running T3 in `host/`, and the trial's pinned binary. It registers its own synthetic Git project.

For an independent evidence review on an operator's signed-in Mac, use `provider: "claudeCli"`, set `binary` to the absolute Claude CLI path and select a locally available `model`. This binding accepts registered Anthropic builder and reviewer assignments. It runs the restricted CLI with tools disabled, supplies the shared review brief over stdin, and pins its streamed native messages and structured result to the original session ID. A private sibling of the journal retains the attempt stream so restart can read the existing session. The operator must protect the journal and its sibling directories as sensitive local data. The native T3 binding handles fixes and command-based verification.

A separate verifier clone needs the exact committed fix object. An operator can configure `decisionObjectSource` with the absolute path to a local, authorized fixer repository. If the object is missing, the verifier imports that single SHA through Git's file transport and checks it again. The fetch leaves its checked-out branch untouched. Across machines, the operator must make the exact object available in the authorized verifier clone or its configured local source.

To exercise the full native journey, run `node --test tests/decision-delegation-journey.test.mjs` with the same disposable `ROOM_DECISION_NATIVE_FIXTURE` plus `ROOM_DECISION_REVIEW_CLI` pointing at the installed, signed-in Claude executable. The fixture enrolls existing Room wake receivers for five distinct roles and runs the primary’s two-second Work poll. Human input consists of sending one original Ask and recording one decision after returning.

### November 29 native qualification

In an isolated loopback Room on John's Mac, the primary's two-second poll and five existing receiver loops started before the human sent the Ask. The human left and opened a fresh account session to choose the decision. The original Ask received one final answer and disappeared from Needs you. The full run took 52.16 seconds, including five provider turns.

| Registered role | Provider | Time from filing to observed native work |
| --- | --- | ---: |
| Builder | OpenAI via T3 | 4.538 s |
| First reviewer | Anthropic via Claude CLI | 1.349 s |
| Second reviewer | OpenAI via T3 | 6.214 s |
| Fixer | OpenAI via T3 | 3.891 s |
| Independent verifier | OpenAI via T3, separate clone | 3.616 s |

The approved repair produced commit `2240e4b7e3c4e152615c6d81e2c9e7c059b347af` in the disposable fixture. The verifier obtained that exact object from its configured source, checked that it contained `after`, and retained `before` in its separate main checkout. The source and journal were removed at test teardown. A separate native fault run changed the base before pickup, refused the stale assignment before launching a provider, lost two HTTP confirmations, and ended with one answer. That run measured 4.825 s for fixer uptake and 4.168 s for verifier uptake. These are measurements on a warm local Host.
