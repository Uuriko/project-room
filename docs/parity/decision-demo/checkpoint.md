# Requester 401 and launcher isolation

The same account requester received 200 from the selected Ask API and 401 from the original reader at T3 revision 4a963a4db02679c403d2c07b089a820f158111e7. The independent launcher received zero API requests and zero credentials. OpenAI reviewed the launcher and Anthropic reviewed the account-session failure. The first Anthropic model exhausted its quota. The subsequent Claude CLI review succeeded.

The fork fix at d1c0b2c1ed19792a88a8a20501d321c3d85eecd8 passed the Chromium qualification on a disposable Room. Account-only requester access worked, explicit account selection worked, the default dual-session case refused without fallback, the outsider received 404, revocation removed the visible body, and the launcher again received zero calls or credentials. The fixture logged an unrelated missing font asset.

| Assignment | Worker | Host first activity | Native provider activity |
| --- | --- | ---: | ---: |
| Builder | Cold worker, already-running T3 | 23 ms | 4,030 ms |
| Original launcher reviewer | Killed before pickup | None | None |
| Replacement launcher reviewer | Warm worker | 7 ms | 2,995 ms |

The supervisor recorded replacement at 10,005 ms. Two deliveries of the injected late receipt produced one superseded entry. Full service cold start was not measured. Native MCP parity for a human session and end-to-end delivery across all named seats remain unqualified.

The historical human-decision exercise ended with zero human approvals. Its worker and window were stopped. Engineering reconciliation defaults to the assigned agent in new gates, with source tests for HTTP/MCP authorization, stale revisions, and preserving explicitly reserved decisions. No Commons deployment.

A2A's task, status and artifact model, Linear's activity and input states, and the OpenAI Agents SDK's manager/specialist pattern informed this change. No source was imported from these projects for this change.

- https://github.com/a2aproject/A2A/blob/main/docs/specification.md
- https://linear.app/developers/agent-interaction
- https://openai.github.io/openai-agents-python/multi_agent/

## Account decision parity and simulated requester acceptance, November 29

Run the following in the decision branch, using the separately built T3 Room reader artifact:
```sh
ROOM_DECISION_GATE=1 node packages/decision-gate/parity-browser.mjs "$READER_DIST"
ROOM_DECISION_GATE=1 node --test packages/decision-gate/gate.test.mjs tests/decision-gate-access.test.mjs tests/mcp-modern.test.js tests/room-mcp-join.test.js
```

Chromium, the HTTP endpoint, and the native MCP endpoint selected the same original Ask for each principal. MCP reports tool denials inside HTTP 200 responses.

| Principal | HTTP | Rendered view | MCP decision tool |
| --- | ---: | ---: | ---: |
| Non-party owner | 404 | 404 | 404 |
| Original requester | 200 | 200 | 200 |
| Outsider | 404 | 404 | 404 |
| Requester's linked primary agent | 200 | 200 | 200 |

An explicit same-origin account MCP request selects the same account cookie and session binding as the reader, and lists three decision tools. Mutations require the current CSRF token. Agent bearer credentials keep their own identity even when account cookies and an account-selection header are present. The fixture covered wrong origin, a stale binding, missing CSRF and the delegated agent's refusal to decide. A requester-reserved gate rejects an owner other than its original requester at creation.

A simulated requester selected both scoped findings in Chromium. A changed revision stopped the pending fix and put the same Ask back in Work. A second decision through MCP named the same requester and the new revision. Replaying that decision produced one record. A distinct fixture verifier completed the new revision, and Work cleared. This is the controlled four-principal authorization and state-transition fixture. Real provider pickup and manual human participation are separate measurements.

With the official MCP client 2.4.0 supplied via ROOM_MCP_REFERENCE_CLIENT, all 14 focused tests passed without skips. The Chromium fixture additionally connected the reference client using its own local requester session and read the exact same decision as the HTTP and browser views.

Work supports `focus=work` across the HTTP list and MCP tool for pending, delegated, approved and completed gates. The default MCP listing and the Needs you filter still return only actionable human decisions. The authorized original Ask carries the final verification as `decisionVerification` after completion, including the verifier, exact revision and evidence. This is projected from the gate record and adds no synthetic reply. Both SQLite representations passed the completed/withdrawn checks.
