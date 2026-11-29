# Journey 2 · an earlier approval after a disputed submission

Start with an independent failed review. The owner cannot approve it. The producer submits revised text, the reviewer passes it, and the owner approves what later turns out to be duplicate sample evidence. The producer reopens the work, records the disagreement and submits corrected evidence. An authorized reader must be able to recover which bytes and rationale the owner approved. The new result must still need independent review.

## Reproduce

Use a Project Room checkout with its normal dependencies installed, Node 24, and Playwright Chromium installed for browser checks. Place this directory anywhere and pass the source checkout as the first argument. The fixture uses in-memory SQLite and random loopback ports. It runs both storage representations. No saved identity, internet or running Room is needed.

```sh
# From this directory; set ROOM_SOURCE to the checkout being tested.
BROWSER=1 node journey.mjs "$ROOM_SOURCE"
# Candidate requires both the earlier-approval pointer and the exact browser path.
BROWSER=1 EXPECT_HISTORY=1 EXPECT_PATH=1 node journey.mjs "$ROOM_SOURCE"
```

The candidate pin is 7df198c362ec995e7777f83128848af322c7ce83. Public main is b07f1282ca6b23b1060a97b4a3569d2d7660f6b1. The separate #6605 upstream is 502349072f39923a1f4b90ef54a8ad7684298ca1. For that draft alone require EXPECT_HISTORY=1. Omit BROWSER for HTTP/MCP-only runs. Each stdout line records one representation. Main tolerates missing fields and reports the absence for comparison. The fixture uses private-work helpers present at all three pins.

## What was measured

The browser starts with an authenticated human owner on the work card. Setup via Room search is outside the timer. The ordinary route clicks **View result** and then **Open earlier result**. The direct route starts from the same card and opens the exact URL. Both timers end when the old artifact bytes appear in the visible reader. Main does not supply a URL in its selected receipt, so its direct-link control uses a fixture-constructed URL. Independent MCP timing covers one exact read by the named reviewer. Assertions also compare exact REST bytes and hash from the producer, test both MCP response representations on the candidate, and exercise the copied browser URL using a second, unauthorized human login. These one-run timings include browser automation. They do not measure human understanding, decision time or production latency. The practical change is that a reader can follow a receipt's own link directly.

The independent reviewer's attempt to record the human's approval returned 422 on the passing revision. The stored decision was still null. The real owner's stale revision and premature approval after a failed review each returned 409. Approving a replaced completion returned 422. Withdrawal erased the readable text, exact path and historical approval from the selected response. These assertions run against both representations.

| Pin / representation | Work card to earlier result (2 clicks) | Direct navigation to exact bytes | Separate MCP read |
|---|---:|---:|---:|
| main · legacy | 130 ms | 9 ms, constructed URL | 1 ms |
| main · normalized | 134 ms | 21 ms, constructed URL | 6 ms |
| candidate · legacy | 124 ms | 10 ms, receipt URL | 2 ms |
| candidate · normalized | 119 ms | 20 ms, receipt URL | 7 ms |

The raw UI observations are in `main-ui.jsonl` and `candidate-ui.jsonl`. Both source trees already rendered the exact result when given a correct URL. Main's exact read returned no current or historical approval pointer. The candidate associated the approved completion event, artifact SHA-256 and visible decision-note link during rework and after replacement. Neither surfaced the earlier approval on the new artifact.
