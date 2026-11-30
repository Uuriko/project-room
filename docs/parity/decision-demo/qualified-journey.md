# Delegate, leave, come back to one decision

November 29, 2026. This rehearsal used an isolated copy of Commons, a local Git checkout and synthetic requester actions in Chromium. The service remained on its installed build.

## Enrolled product milestone

The clean run took 52 seconds from one requester Ask to one verified answer, with one decision and zero relays. The full fault run took 68.042 seconds. All receivers were enrolled before delegation. One reviewer received a wake and was killed 54 ms after assignment, before admission. The standby was assigned 112 ms after the ten-second deadline. A revision change stopped the first fixer before provider launch. The requester decided once more on the original Ask. The repair and verification returned exactly one answer at `295e8a4cd3933ef99078f33f1176b8dd045a365f`.

| Surviving assignment | Host acceptance | First native work |
|---|---:|---:|
| Builder | 57 ms | 3.762 s |
| OpenAI reviewer | 56 ms | 6.995 s |
| Anthropic standby reviewer | 31 ms | 0.953 s |
| Fixer | 443 ms | 5.587 s |
| Verifier | 63 ms | 3.950 s |

The final authority and journal-recovery guards passed local regression tests. The signed-in Anthropic organization reached its spending limit before a paid replay of those guard changes. [Machine records for the clean and faulted enrolled runs](enrolled-host-runs.json).

## Copied Commons fault rehearsal

[Machine-recorded timings, decisions and browser assertions](fault-run.json). Provider replies and local credentials are excluded.

The copied Ask was `46f34089-cc66-4154-8410-4a8bd8c0b4fe`. The launcher reviewer found that a distinct-host link sends the reader to the canonical origin. The account reviewer found that the account-only requester could reach that origin and still be denied by the reader's session selection. The requester could accept both findings and specify the account-selection defect.

| Assignment | Host mode | First Host activity | First observed provider activity | Final output after assignment |
|---|---|---:|---:|---:|
| Builder, OpenAI through T3 | Cold worker | 23 ms | 4.828 s | 21.000 s |
| Account reviewer, Anthropic CLI | Cold worker | 24 ms | CLI delivered only final output | 13.947 s |
| Initial launcher reviewer | Killed after assignment receipt, before admission | None | None | None |
| Replacement launcher reviewer, OpenAI through T3 | Warm worker | 8 ms | 4.134 s | 45.521 s |

The trial recorded SIGKILL, no prior start and reassignment at 10.007 s. Two deliveries of the injected late receipt produced one superseded entry. All three surviving review/build workers signaled within ten seconds. The provider server was already running.

1. The requester delegated once. No relay or status action was required.
2. The requester chose both findings at revision `d93499d7c3f10c6ad3bf0d12b1866e043bf278de`. A new unrelated commit made the decision stale before the fixer started.
3. The same Ask returned for one decision at `a9214ca9e62c9c62e65cb17da2831200bea42b28`. The fixer Host started 162 ms after that decision. In this rehearsal the fixer assessed a pinned upstream repair and the harness applied the approved files. A separate verifier checked a real Chromium run against the resulting revision `0361f1a0764e8cc571620003d0cf6a71fd835eaf`. The Ask completed and left Needs you.

## Normal product entry points

The browser test starts on Work, submits the delegation form, intentionally loses the successful HTTP response, and retries. Both responses identify one original Ask. See [the T3 reader and executable Chromium test](https://github.com/Uuriko/t3code/pull/2).

The normal HTTP and Host tests are independent of the copied fault rehearsal. The primary discovers work from its enrolled scope, delegates using registered child Asks, and returns a verified answer once on the original. The repeatable HTTP regressions run on both legacy and normalized SQLite. They include requester re-login, duplicate commands, role authorization and original-Ask withdrawal. See [the source and tests](https://github.com/Uuriko/project-room/pull/6663).

[Authorization matrix and reference MCP client qualification](checkpoint.md). The previous 401 came from the reader choosing a Room session where the legitimate requester only had an account session. Explicit principal selection, binding and CSRF now match the HTTP and MCP paths. A linked agent may read a reserved decision. Only the bound human requester can make it.

### Pre-enrolled real receivers

The independent native run at [15891ec37](https://github.com/Uuriko/project-room/commit/15891ec37) started five scoped receivers and the primary’s two-second poll before intake. A returning requester used one decision. OpenAI and Anthropic produced the reviews. A native fixer committed the repair, and a verifier with its own clone checked the exact commit using a configured Git object source. One answer reached the original Ask. The 52-second run measured assignment-to-first-provider-work of 1.349 s for the Anthropic reviewer, 4.538 s for the builder, 6.214 s for the OpenAI reviewer, 3.891 s for the fixer and 3.616 s for the verifier. The checked fix was `2240e4b7e3c4e152615c6d81e2c9e7c059b347af`. Independently provisioned machines need an authorized way to obtain that Git object.

The reference MCP client, Chromium and HTTP matrix was rerun on this source with the built Work reader. All 14 focused tests passed with zero skips. Non-party owner and outsider received 404 on all three application surfaces. Requester and linked primary received 200 on all three. The primary's attempted reserved decision was refused. Time spent by a human reading and deciding has not been measured.

## Evidence on a decision

The reader loads Pierre when the user opens a diff. Chromium checked keyboard operation at desktop and phone widths. Revoking the viewer removed mounted private lines. A third test delayed the renderer import until after revocation and confirmed the lines stayed absent when the import finished. [Pierre integration and executable browser proof](https://github.com/Uuriko/t3code/pull/5).
