# Phase 0 qualification

**Pass for the disposable spike, November 29, 2026.** Room main b07f1282 and T3 nightly 58a4e599 ran against an online SQLite backup of Commons. All provider input was synthetic. The Host was a real Darwin arm64 release with a verified SHA-256 and a signed-in Codex CLI. The real worktree patch, native turn record, Room events, separate reviewer decision and requester reads were correlated with the same Ask. The owner decision used a distinct fixture credential. No production receiver was replaced.

| Trial | Observed output |
|---|---|
| Persisted wake → native turn → requester-visible activity | 3527 ms to a strongly identified native turn, 3919 ms to requester read of working status. One worktree, one run, one attempt. |
| Diff, decision and delivery | Worktree diff SHA-256 2c566e8253e0c8305647676a3adc584d918ecc954e6b10cf7327ad66df6fbb70. Stale revision HTTP 409. Current revision approved. Requester read exact result HTTP 200 and original formal ask answered. |
| Two independent losses | First Host delivery withheld after durable save. Replaying the same Ask left one thread/run/attempt. A proxy dropped the Hub response after completion committed. Identical retry recovered one receipt and the same event. |
| SIGKILL after verified start | 3955 ms to native turn, 4339 ms to requester-visible activity. T3 recorded a failed run with zero final answers. Same requester read the interruption on the original Ask as outcome unknown. |
| Refusal before start | Unknown fixture project rejected by T3 before any provider attempt. Requester saw failed-before-start on the original Ask. |
| Hub unavailable at startup | Two failed GET probes with backoff, then Hub ready on attempt 3. T3's environment descriptor returned HTTP 200 and version 0.1.14-nightly.20261129.5452. Terminating the launcher during backoff also closed the readiness process. |
| Data integrity | Read-only online backup, source identities and links compared inside each copy, quick_check passed before and after, copies removed. |

## Reproduction

Follow [Host setup](../../packages/room-host/README.md) and [Hub copy setup](fixtures/README.md). Provider and Hub communicate through a private temporary handoff in this spike. The Hub fixture records normal Room commands and reads from a loopback server. A production wake transport and a tested migration are subsequent work.

From the repository root:

```sh
node --test packages/room-host-supervisor/startup.test.mjs
node packages/room-host-supervisor/boot-trial.mjs "$T3_BINARY"
python3 -m unittest discover -s packages/room-host -p 'test_*.py'
```

Full measured results: [successful Ask](fixtures/integrated.json), [Host replay](../../packages/room-host/phase0-replay-receipt.json), [SIGKILL](fixtures/interrupted.json), [preflight refusal](fixtures/failed-before-start.json), [Hub-only negative control](fixtures/hub-only.json). The boot trial prints only attempt numbers, retry delays, HTTP status and version.

The initial manually relayed run missed the deadline (14.45 seconds). Prearming the watcher removed the manual relay. These are individual trial timings, not a general latency guarantee. A killed process with no durable result cannot establish whether external side effects occurred. Admission prevents a blind second start; arbitrary in-flight provider sessions cannot be reconstructed from a Room receipt.

The scoreboard retains its released-main baseline. This qualifies the fork for the Phase 1 Ask integration. Production parity and Commons migration remain open.
