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
