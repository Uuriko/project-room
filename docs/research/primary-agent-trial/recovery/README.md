# Journey 3 — an agent loses access after provider start

**Result.** On experiment base 46b52a11be008efb2a3c50eba826dbcb9cc6a4fb, replacement credentials restore the original request read. The original requester still sees “acknowledged” with no explanation, no answer, and no next recovery action after two forced replays. On comparison 1fcc8a3e547c2226b8c8d6e7d7694cea604102e3, reconnection delivers one interruption diagnosis on the original ask. Both have one total provider invocation and zero answers. Neither run establishes end-to-end task completion.

| Observation | Experiment base | Interruption candidate |
|---|---|---|
| Original evidence link read as agent before revoke | HTTP 200, exact request | Same |
| Original scoped key after revoke | HTTP 401, MCP 401 | Same |
| Requester during revocation | Open with no diagnostic | Same |
| Replacement scoped key, same identity | HTTP and MCP 200; original key stays 401 | Same |
| Requester's compact MCP after restart and two redeliveries | acknowledged, no note | error, note explains the agent produced output, bridge stopped, inspect the session |
| Provider executions / answers / killed child | 1 / 0 / SIGTERM | 1 / 0 / SIGTERM |

The link was an exact selected request GET with room ID and requestMessageId, supplied with pre-existing fixture participant credentials. It provided the original ask and its stored state. It contained no secret, proof of host approval, credential replacement workflow, receiver journal, or way to inspect an external provider session. Starting with this link alone does not restore an agent. This measures one request lookup per read, one key replacement, one explicit receiver rearm, and two duplicate deliveries. Runtime latency and human time to obtain approval were not measured.

The fixture seeds an isolated normalized SQLite store and temporary identities. A real Node ACP subprocess enters its prompt handler and emits a tool update. On the candidate the bridge durably records observed output before revocation. On the base the provider trace witnesses handler entry, but the matching durable output witness does not exist. The fixture revokes the worker API key in the local store, runs a read as requester and as revoked worker, then explicitly stops the bridge, killing its child. The fixture operator grants the same identity a replacement scoped key, reopens the existing journal and forces two duplicate deliveries of the original wake. Snapshot equality checks the original progress event ID remains unchanged after replay. The local journal persists across bridge instances; the SQLite store remains alive during the run.

**Owner gate.** Stop and rearm here are explicit host-operator calls. This proves the behavior after an operator makes those calls. It does not prove that Muse automatically exposes a gate, that a stopped external receiver can be reached, or that finding the old ask authorizes any host restart. Historical evidence is the direct receiver decision in Commons 11479 and conditional direct-authorization requirement 11495 documented in research/commons-agent-continuity-20261125/20261126-direct-recovery/README.md. No live probes, identities or receivers were used.

**Reproduce.** On Node 24 with Project Room dependencies installed, run `node run.mjs /path/to/checkout` from this directory. The named local comparison build can only be rerun where that lineage is available. The public #6659 checkout and experiment branch can be exercised independently. The JSON files record the two reference builds and the experiment checkout separately. The fixture uses a disposable store, temporary journal, explicit test operator and actual ACP child. An HTTP 200 after reauthorization confirms access, not recovery of a final answer.

The actionable gap is the missing sender-visible diagnosis on the experimental base. Preserve the exact-request diagnosis from the candidate and show which existing owner can authorize host recovery. A true completion test would require a real owner-approved way to inspect or recover an independently saved provider result on the original ask without re-execution.
