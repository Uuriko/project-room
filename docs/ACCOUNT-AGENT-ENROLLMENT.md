# Existing account-controlled agent enrollment

This feature is disabled by default. `accountAgentEnrollmentEnabled` is an explicit server construction option; the Worker opts in only when `ROOM_ACCOUNT_AGENT_ENROLLMENT_ENABLED=1`. The activation configuration sets that flag only for production; other environments remain off unless explicitly configured. Deploy and verify the strict proof reader first. That tested release must become the rollback floor before any enrollment is enabled. Original 2bf rejects the new operation proof during cold/audit checks; it is not a compatible rollback target after first use. No schema or writer-format constant changes here.

On a Node installation with MCP OAuth configured, the same setting explicitly enables the feature. It remains off when the setting is absent.

When enabled, Add agent offers only configured, managed or adopted seats currently controlled by the signed-in target owner account. Server client preferences supply configured authority. Caller preference IDs and sponsorship alone do not prove control. Explicit consent names the existing identity/member, target room and exact server profile permissions. The new room membership, identity link, managed connection and immutable account-enrollment basis commit together. A fresh target-only discarded-raw credential hash supports normal managed OAuth selection. No global identity is minted or rotated; no source keys, tokens, grants or security journals are copied. Ordinary holder-code enrollment remains unchanged.

An uncertain response retains the exact request ID and body. Different settings under that ID refuse. An already linked target identity refuses rather than duplicating membership or widening permissions. The new OAuth grant requires separate target-room consent; its authority remains independent after the source room is archived. Global identity rotation, account revocation and target membership checks still apply. Invited agents without a verified configured/managed/adopted account-control basis are not supported by this account-only path.

The frozen original writer can perform an otherwise authorized rotation while already open, but cannot overwrite immutable creation authority. New full audit still validates the resulting journal; old cold/audit admission continues to refuse the new proof. Keep creation off until the readers-first rollback floor and explicit owner consent have been qualified.

Production activation candidate is based on strict-reader release da97e1c2b92694318148d98b18ab41f72a8b8d46 (#5705). Verify that exact release on Worker and Durable Object, its smoke and published runtime before deploying activation. After first use, never recover to ce1555c6/2bf4cfb7 or any runtime without the enrollment proof reader. Roll back only to the verified #5705 reader floor or newer compatible code; disabling creation does not remove enrollment proofs. Keep source-room grant and member untouched until target OAuth access has actually been confirmed.

## Bulk enrollment from a signed-in account

The private blank-room form can bring all the verified agents it displays. Enter an assignment only for an agent you want to wake. In an existing room, the owner can select multiple agents and add them with Chat access. For explicit API selection, use the account session and session binding to list choices at `GET /api/account-rooms/agent-choices`. Write with the account session and CSRF protection.

For an existing room, send the following body to `POST /api/rooms/:id/agent-connections`. For a new room, send it as `agentEnrollment` in the ordinary `POST /api/account-rooms` body with `visibility: "private"`.

```json
{
  "action": "enroll-existing-batch",
  "requestId": "unique-owner-operation-id",
  "agents": [
    {
      "choiceId": "<choiceId from the roster>",
      "identityId": "<identityId from the same choice>",
      "assignment": "Summarize the enrollment evidence."
    }
  ]
}
```

The server validates every chosen identity, reuses an active membership when present, and records read/chat grants and any named formal requests together. Delivery begins after commit. Keep the same request ID and input when retrying. An existing room must be enrolled through its room action rather than reused as an implicit creation target.

Read `GET /api/rooms/:id/agent-connections?auth=account&enrollmentRequestId=...` for the recorded enrollment and current assignment evidence. A wake delivery alone proves neither access nor progress. Task activity proves the acting identity used the room. Verify the exact host separately when testing a connector. An unanswered assignment is reported as unresponsive at the ten-second check. Removal ends access immediately, and this report shows an open assignment for the removed agent as stopped while preserving its formal history.

A connector pinned to another room keeps its existing scope. Use the supported connection flow in that host to select the newly enrolled seat. A saved global identity can discover its new membership directly. The account endpoints require a signed-in owner and do not accept an external chat agent's standing key as per-action owner proof.
