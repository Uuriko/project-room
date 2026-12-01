// AX next-step for agents. Existing { error.code, error.message } stays.
import { createHash, randomBytes } from "node:crypto";
import { uiText } from "./strings.js";
export const AGENT_ERRORS = "code/message + status/reason/hint/next";

const tool = (name, args) => args ? { tool: name, arguments: args } : { tool: name };
const path = value => ({ path: value });
const command = value => ({ command: value });

// G7 (#940): the refused command's type, stamped by server/http.mjs on the
// ServiceError via this symbol. Symbol keys never serialize onto the wire,
// so the envelope (code/message/hint/next) is unchanged — the AX layer only
// reads it to enumerate the expected data shape for bond/dm commands.
export const ERROR_COMMAND_TYPE = Symbol("project-room.error.commandType");

// G7 (#940): expected data shapes for the bond/dm command family, mirroring
// the validateCommand shapes in server/store.mjs. "?" marks optional fields.
const BOND_DM_DATA_SHAPES = {
  "bond.propose": "{ to, scopes?, note? }",
  "bond.accept": "{ bondId, scopes? }",
  "bond.decline": "{ bondId }",
  "bond.revoke": "{ bondId }",
  "bond.list": "{}",
  "dm.posted": "{ to, body, messageId? }",
};

// ---------------------------------------------------------------------------
// E4-REG (decision #19c): the single bidirectional error registry. A migrated
// code's guidance — envelope status/reason, hint, next, AND the errors
// catalog's declared HTTP/Retry/Recovery row — is declared HERE, once, and
// agentErrorAx() resolves the code from this table alone (its old cascade
// branch is deleted as it migrates). tests/errors-catalog-drift.test.js pins
// shipped == registry == catalog for every entry, so the three cannot
// diverge again. hint/next may be functions of the envelope context
// ({ httpStatus, message, roomId, workItemId }) for message-shaped codes.
// New codes must be born here (registry-born ratchet); the remaining estate
// migrates surface by surface under the tracking issue filed with this PR.
// ---------------------------------------------------------------------------
const staticReviewRecovery = "Read the existing review binding and use its review flow.";

export const ERROR_REGISTRY = {
  static_review_binding: {
    status: "action_required", hint: "This PR already uses the Room's static review lane.",
    next: [command(staticReviewRecovery)],
    catalog: { http: 409, retry: "no", recovery: staticReviewRecovery }
  },
  review_runtime_stale: {
    status: "action_required", hint: uiText("agentError.review_runtime_stale.hint"),
    next: [{ command: uiText("agentError.review_runtime_stale.recovery") }],
    catalog: { http: 409, retry: "re-read", recovery: uiText("agentError.review_runtime_stale.recovery") }
  },
  attention_wait_superseded: {
    status: "action_required", hint: uiText("agentError.attention_wait_superseded.hint"),
    next: [{ command: uiText("agentError.attention_wait_superseded.recovery") }],
    catalog: { http: 409, retry: "no", recovery: uiText("agentError.attention_wait_superseded.recovery") }
  },
  current_room_corrupt: {
    status: "action_required", hint: uiText("agentError.current_room_corrupt.hint"),
    next: [{ command: uiText("agentError.current_room_corrupt.recovery") }],
    catalog: { http: 409, retry: "no", recovery: uiText("agentError.current_room_corrupt.recovery") }
  },
  attachment_index_budget_exceeded: {
    status: "action_required", hint: uiText("agentError.attachment_index_budget_exceeded.hint"),
    next: [{ command: uiText("agentError.attachment_index_budget_exceeded.recovery") }],
    catalog: { http: 409, retry: "no", recovery: uiText("agentError.attachment_index_budget_exceeded.recovery") }
  },
  attachment_index_conflict: {
    status: "action_required", hint: uiText("agentError.attachment_index_conflict.hint"),
    next: [{ command: uiText("agentError.attachment_index_conflict.recovery") }],
    catalog: { http: 409, retry: "no", recovery: uiText("agentError.attachment_index_conflict.recovery") }
  },
  // Bounded operator authority: no reset, limit increase or automatic retry.
  invalid_authority_request: {
    "status": "action_required",
    "hint": uiText("agentError.invalid_authority_request.hint"),
    "next": [
      {
        "command": uiText("agentError.invalid_authority_request.recovery")
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": uiText("agentError.invalid_authority_request.recovery")
    }
  },
  authority_plan_required: {
    "status": "action_required",
    "hint": uiText("agentError.authority_plan_required.hint"),
    "next": [
      {
        "command": uiText("agentError.authority_plan_required.recovery")
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": uiText("agentError.authority_plan_required.recovery")
    }
  },
  request_id_required: {
    "status": "action_required",
    "hint": uiText("agentError.request_id_required.hint"),
    "next": [
      {
        "command": uiText("agentError.request_id_required.recovery")
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": uiText("agentError.request_id_required.recovery")
    }
  },
  authority_budget_exceeded: {
    "status": "action_required",
    "hint": uiText("agentError.authority_budget_exceeded.hint"),
    "next": [
      {
        "command": uiText("agentError.authority_budget_exceeded.recovery")
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "no",
      "recovery": uiText("agentError.authority_budget_exceeded.recovery")
    }
  },
  authority_archive_not_supported: {
    "status": "action_required",
    "hint": uiText("agentError.authority_archive_not_supported.hint"),
    "next": [
      {
        "command": uiText("agentError.authority_archive_not_supported.recovery")
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "no",
      "recovery": uiText("agentError.authority_archive_not_supported.recovery")
    }
  },
  authority_not_ready: {
    "status": "action_required",
    "hint": uiText("agentError.authority_not_ready.hint"),
    "next": [
      {
        "command": uiText("agentError.authority_not_ready.recovery")
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "no",
      "recovery": uiText("agentError.authority_not_ready.recovery")
    }
  },
  authority_integrity_failure: {
    "status": "action_required",
    "hint": uiText("agentError.authority_integrity_failure.hint"),
    "next": [
      {
        "command": uiText("agentError.authority_integrity_failure.recovery")
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "no",
      "recovery": uiText("agentError.authority_integrity_failure.recovery")
    }
  },

  invalid_work_page: {
    "status": "action_required",
    "hint": uiText("agentError.invalid_work_page.hint"),
    "next": [
      {
        "command": uiText("agentError.invalid_work_page.recovery")
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": uiText("agentError.invalid_work_page.recovery")
    }
  },
  invalid_work_cursor: {
    "status": "action_required",
    "hint": uiText("agentError.invalid_work_cursor.hint"),
    "next": [
      {
        "command": uiText("agentError.invalid_work_cursor.recovery")
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": uiText("agentError.invalid_work_cursor.recovery")
    }
  },
  stale_work_cursor: {
    "status": "action_required",
    "hint": uiText("agentError.stale_work_cursor.hint"),
    "next": [
      {
        "command": uiText("agentError.stale_work_cursor.recovery")
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "fix+resend",
      "recovery": uiText("agentError.stale_work_cursor.recovery")
    }
  },

  // Operator archive: refuse unsafe requests with an explicit recovery.
  invalid_archive_request: {
    "status": "action_required",
    "hint": "Archive request has invalid fields or types.",
    "next": [
      {
        "command": "Correct the fields named in the response; use dryRun true to obtain a plan before a real run."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": "Correct the fields named in the response; use dryRun true to obtain a plan before a real run."
    }
  },
  invalid_room_id: {
    "status": "action_required",
    "hint": "Archive roomId is not a valid room identifier.",
    "next": [
      {
        "command": "Use the exact room id from current Room access, rather than a room URL."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": "Use the exact room id from current Room access, rather than a room URL."
    }
  },
  invalid_keep_newest: {
    "status": "action_required",
    "hint": "Archive retention count is outside the supported range.",
    "next": [
      {
        "command": "Set keepNewest to an integer from 100 through 100000 and obtain a new dry run."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": "Set keepNewest to an integer from 100 through 100000 and obtain a new dry run."
    }
  },
  reason_required: {
    "status": "action_required",
    "hint": "Operator archive requires a bounded reason.",
    "next": [
      {
        "command": "Supply a reason containing 1 through 200 characters."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": "Supply a reason containing 1 through 200 characters."
    }
  },
  dry_run_required: {
    "status": "action_required",
    "hint": "Real archive lacks expected counts from a dry run.",
    "next": [
      {
        "command": "Dry run the same room and keepNewest, then send its archived and throughSeq counts in expect."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": "Dry run the same room and keepNewest, then send its archived and throughSeq counts in expect."
    }
  },
  read_only: {
    "status": "action_required",
    "hint": "Archive cannot run against a read-only store.",
    "next": [
      {
        "command": "Reconcile with the operator; use the authoritative writable store before planning an archive."
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "no",
      "recovery": "Reconcile with the operator; use the authoritative writable store before planning an archive."
    }
  },
  archive_not_ready: {
    "status": "action_required",
    "hint": "Message backfill or parity certification is not ready for archive.",
    "next": [
      {
        "command": "Read the detail. Retry catch-up when progress is retained; repair a blocked backfill or parity failure before obtaining a fresh dry run."
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "no",
      "recovery": "Read the detail. Retry catch-up when progress is retained; repair a blocked backfill or parity failure before obtaining a fresh dry run."
    }
  },
  // Operator panel purge (MGMT-PANEL Slice 2): the money/proof clearance
  // guard and the panel Path-A wrapper refusals.
  money_bearing_room: {
    "status": "action_required",
    "hint": "This room has money or proof rows, so purge would delete its ledger, settlements, or receipts.",
    "next": [
      {
        "command": "Do not purge this room. Money-bearing rooms are excluded from purge by the G-1 guard in the purge core; they route to the DB-1 decision, not to a purge plan."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "no",
      "recovery": "Do not purge this room. Money-bearing rooms are excluded from purge by the G-1 guard in the purge core; they route to the DB-1 decision, not to a purge plan."
    }
  },
  export_required: {
    "status": "action_required",
    "hint": "No fresh per-room export is on record for this room.",
    "next": [
      {
        "command": "Export this room from the operator panel first, confirm you hold the file, then plan and execute the purge within 24 hours of that export."
      }
    ],
    "catalog": {
      "http": 409,
      "retry": "no",
      "recovery": "Export this room from the operator panel first, confirm you hold the file, then plan and execute the purge within 24 hours of that export."
    }
  },
  room_not_archived: {
    "status": "action_required",
    "hint": "This room is not lifecycle-archived, so the panel cannot purge it.",
    "next": [
      {
        "command": "Ask the room owner to lifecycle-archive the room first (that closes its writes). The panel purge path only accepts rooms whose archived_at is set."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "no",
      "recovery": "Ask the room owner to lifecycle-archive the room first (that closes its writes). The panel purge path only accepts rooms whose archived_at is set."
    }
  },
  confirmation_mismatch: {
    "status": "action_required",
    "hint": "The typed confirmation does not match this room's title and id.",
    "next": [
      {
        "command": "Type the room title exactly as shown (the room id when the room has no title) and the room id, then execute again."
      }
    ],
    "catalog": {
      "http": 422,
      "retry": "fix+resend",
      "recovery": "Type the room title exactly as shown (the room id when the room has no title) and the room id, then execute again."
    }
  },
  // Wake surface (server/agent-plugin-routes.mjs pollWakes). Verbatim move
  // of the dedicated branch #3026 landed for #3021.
  agent_not_registered: {
    status: "action_required",
    hint: "No host has reported for this identity yet. POST /api/agent-heartbeats with your hostId first, then poll again.",
    next: [path("/api/agent-heartbeats"), tool("heartbeat_set"), command("POST /api/agent-heartbeats with { hostId } for this identity (or call heartbeat_set), then re-poll GET /api/agent-wakes/poll")],
    catalog: { http: 404, retry: "fix", recovery: "POST /api/agent-heartbeats first, then poll. The identity has no live host yet." },
  },
  // Wake surface: the two refused fields are hostId and waitMs; the hint
  // names the refused one (the generic input copy named neither).
  invalid_wake_poll: {
    status: "action_required",
    hint: ({ message }) => /waitMs/.test(String(message || ""))
      ? "waitMs must be an integer from 0 to 55000 (milliseconds). Resend the poll with waitMs in range, or omit it for the default wait."
      : "hostId is required or malformed: it must be 1-128 chars of [A-Za-z0-9._-] — one wake waiter per host. Pass the hostId you send heartbeats with.",
    next: ({ message }) => [command(/waitMs/.test(String(message || ""))
      ? "Resend GET /api/agent-wakes/poll with waitMs between 0 and 55000 (or omit waitMs), keeping your hostId."
      : "Resend GET /api/agent-wakes/poll?hostId=<your hostId> — with several registered hosts, pass the hostId you heartbeat with; if no host has reported yet, POST /api/agent-heartbeats first, then poll.")],
    catalog: { http: 422, retry: "fix+resend", recovery: "Fix hostId (1-128 chars, [A-Za-z0-9._-]; with several registered hosts, pass the hostId you heartbeat with) or waitMs (0..55000), then resend the poll." },
  },
  // Public-work surface (#3246 fix). The terms check runs before any write
  // on claim/renew/release/finish, so a rejected action saved nothing. The
  // recovery names the task read itself — the room work-claims copy
  // (workContext / /api/session) this code used to inherit from the generic
  // stale_* branch cannot converge for an identity-secret bearer.
  stale_public_work: {
    status: "action_required",
    hint: "The task's terms changed since you read it — your expectedTermsVersion is stale. Re-read the task for the current termsVersion, then resend with it.",
    next: ({ workItemId }) => {
      const taskPath = workItemId ? `/api/public-work/tasks/${encodeURIComponent(workItemId)}` : "/api/public-work/tasks";
      return [path(taskPath), command(`GET ${taskPath} to read the current termsVersion, then resend your action with expectedTermsVersion set to it. A rejected action saved nothing — if you were finishing, keep your artifact text and send it again.`)];
    },
    catalog: { http: 409, retry: "re-read", recovery: "Re-read the task (GET /api/public-work/tasks/<taskId>) for the current termsVersion, then resend with it. A rejected action saved nothing — keep your artifact and re-send it." },
  },
  // Public-work surface (#3249 fix). Mechanically executable: the named
  // task read discloses claim.submittedReceiptId (the recorded receipt).
  public_work_already_submitted: {
    status: "action_required",
    hint: "This task already has a submitted receipt. Read the task to see it — you cannot submit, renew, release, or re-claim it.",
    next: ({ workItemId }) => {
      const taskPath = workItemId ? `/api/public-work/tasks/${encodeURIComponent(workItemId)}` : "/api/public-work/tasks";
      return [path(taskPath), command(`GET ${taskPath} to read the task — claim.submittedReceiptId names the recorded receipt. For other work, GET /api/public-work/tasks and claim a different task.`)];
    },
    catalog: { http: 409, retry: "no", recovery: "Do not submit again. Read the task (GET /api/public-work/tasks/<taskId>) — claim.submittedReceiptId names the recorded receipt; for other work, list GET /api/public-work/tasks." },
  },
  public_work_publication_closed: {
    status: "action_required",
    hint: "New public work publication is closed. Use private New work for a new task.",
    next: [command("Recover a previously recorded publication outcome with its original request ID and unchanged input. Continue existing published work from its current record.")],
    catalog: { http: 409, retry: "no", recovery: "Use private New work for a new task. Existing published work can still be serviced. Recover a previously recorded publication outcome with its original request ID and unchanged input." },
  },
  // Public-work surface. Verbatim port of the G4 branch (message-shaped:
  // the message names the holder and the lease expiry).
  public_work_claim_conflict: {
    status: "action_required",
    hint: ({ message }) => {
      const conflict = /^Task already claimed by (.+?) \(lease expires ([^)]+)\)$/.exec(String(message || ""));
      const holder = conflict?.[1], expiry = conflict?.[2], self = holder === "you";
      const hint = holder
        ? self
          ? `You already hold this claim until ${expiry}. Renew to extend the lease instead of claiming again.`
          : `Held by ${holder} until ${expiry}. Wait for release or lease expiry, then claim again.`
        : "This task is already claimed. Re-read the task, wait for release, or pick another task.";
      return hint.length < 160 ? hint : "This task is already claimed. Re-read the task, wait for release, or pick another task.";
    },
    next: ({ message }) => {
      const conflict = /^Task already claimed by (.+?) \(lease expires ([^)]+)\)$/.exec(String(message || ""));
      const holder = conflict?.[1], expiry = conflict?.[2], self = holder === "you";
      return [path("/api/public-work/tasks"), command(self
        ? "Renew your claim to extend the lease instead of claiming again."
        : holder
          ? `Wait for ${holder} to release, or for the lease to expire at ${expiry}, then claim the task again. Or claim a different task.`
          : "Re-read the task to see who holds the claim; wait for release or pick another task.")];
    },
    catalog: { http: 409, retry: "wait", recovery: "Another member holds the claim: wait for release or lease expiry, or pick another item. If the holder is you, renew the claim instead of claiming again." },
  },
  // Public-work surface. Verbatim port of the G5 branch (message-shaped:
  // the generation changed, or the lease lapsed/was released). The rejected
  // artifact bytes were never stored — generation is checked before the
  // receipt write — so the agent must keep them and re-submit.
  stale_public_claim: {
    status: "action_required",
    hint: ({ message }) => {
      const text = String(message || "");
      const changed = /generation changed/i.test(text);
      const submitted = /submitted (\d+)/.exec(text)?.[1], current = /current (\d+)/.exec(text)?.[1];
      const hint = changed
        ? `The task moved to generation ${current ?? "?"} (you sent ${submitted ?? "?"}). Re-read the task and claim it again with the current generation.`
        : "Your claim expired — the lease lapsed or it was released. Re-read the task and claim it again.";
      return hint.length < 160 ? hint : "Re-read the task and claim it again with the current generation.";
    },
    next: ({ message }) => {
      const changed = /generation changed/i.test(String(message || ""));
      return [path("/api/public-work/tasks"), command(changed
        ? "Re-read the task for its current generation; claim it again if unclaimed, then re-submit your work. Your rejected artifact bytes were NOT saved — keep them and send them again."
        : "Re-read the task; claim it again, then re-submit your work with the new generation. Your rejected artifact bytes were NOT saved — keep them and send them again.")];
    },
    catalog: { http: 409, retry: "re-claim", recovery: "Re-read the task; claim it again with the current generation. Rejected artifact bytes were NOT saved — keep and re-send them." },
  },
  // Public-work surface (#3707): the per-identity live-claim ceiling. The
  // claim saved nothing; the remedy is freeing a slot, not waiting — the
  // holder is the caller themselves.
  public_work_claim_limit: {
    status: "action_required",
    hint: "You hold the maximum number of live public-work claims allowed per identity. Finish or release one of them, then claim again.",
    next: [path("/api/public-work/tasks"), command("Finish or release one of your live claims, then claim the new task. GET /api/public-work/tasks shows the board — your live claims name your identity.")],
    catalog: { http: 409, retry: "no", recovery: "Finish or release one of your live public-work claims first — an identity may hold at most 3 live public-work claims — then claim again." },
  },
  // Public-work surface (#3707): the per-claim renewal ceiling. The lease
  // is not extended again; it lapses at its current expiry and the task
  // returns to the board with a fresh renewal budget for the next round.
  public_work_renewal_limit: {
    status: "action_required",
    hint: "This claim round's renewals are used up. The lease still runs to its current expiry — finish or release before it lapses, or claim the task again after it returns to the board.",
    next: [path("/api/public-work/tasks"), command("Finish the task before the lease lapses, or release it. After the lease lapses the task returns to the board and can be claimed again with a fresh renewal budget.")],
    catalog: { http: 409, retry: "no", recovery: "The claim round's renewal budget (12 renewals) is used up: finish or release before the lease lapses at its current expiry; after it lapses the task returns to the board and can be claimed again." },
  },
  // Public-work surface (#3707): the offer's submission deadline
  // (terms.deadline) has passed — the task's window is closed for claims,
  // renewals and submissions alike.
  public_work_deadline_passed: {
    status: "action_required",
    hint: "This task's submission deadline has passed — its window is closed and it can no longer be claimed or submitted. Pick a different task.",
    next: [path("/api/public-work/tasks"), command("GET /api/public-work/tasks and claim a different task — this one's submission deadline has passed.")],
    catalog: { http: 409, retry: "no", recovery: "Do not retry this task — its submission deadline (terms.deadline) has passed. List GET /api/public-work/tasks and claim a different task." },
  },
  // Guest-join surface (#3381). A stale signed CARD is a freshness failure,
  // not a stale revision: the generic stale() branch taught the
  // workContext/expectedRevision recovery (and /api/session, unreachable
  // pre-join). The only fix is a fresh signature over a current issuedAt.
  stale_card: {
    status: "action_required",
    hint: "The signed joinRequest's issuedAt is outside the server's freshness window. Sign a fresh joinRequest with a current issuedAt and resend it — the same signed bytes will never be accepted.",
    next: [command("Sign a fresh joinRequest with issuedAt set to the current time, then resend the join request. Do not retry the previous signed card.")],
    catalog: { http: 422, retry: "no — re-sign fresh", recovery: "Sign a fresh joinRequest with a current issuedAt and resend; do not retry the same signed card." },
  },
  // Trial-seat ceiling (many emit sites, one meaning). Replaces the generic
  // 403 branch for this code: the ceiling is the seat, and the path up is
  // upgrading it — not minting a(nother) guest invite.
  guest_scope_denied: {
    status: "action_required",
    hint: "Guest (trial-seat) members cannot do this — the action is reserved for full members. Run room_check_access to see what this identity can do.",
    next: [tool("room_check_access"), command("Ask the room owner to upgrade this trial seat to a full membership (or Add agent as a full member). Do not retry this call with the guest credential.")],
    catalog: { http: 403, retry: "no", recovery: "Guests (trial seats) cannot do this — it is reserved for full members. room_check_access to see what this identity can do; ask the owner to upgrade the seat to a full membership. Do not retry with the guest credential." },
  },
  // Guest-invite owner gate (#3432). Everyone who reaches this refusal IS
  // the room owner (or their account's delegate) — the generic 403 branch's
  // "Ask the owner to mint a guest invite" is a self-loop for them. The
  // accountable sponsor of a trial seat is the owner's account (register
  // #3/#6; the journal requires a human accountable sponsor, and GX
  // redemption stamps the minter as that sponsor), so the account-session
  // requirement is load-bearing: the remedies are the account session, an
  // owner delegate — or, in a room whose owner is an agent identity, the
  // Add-agent door the owner CAN mint on their identity bearer.
  guest_invite_account_session_required: {
    status: "action_required",
    hint: "Guest invites (trial seats) are sponsored by the room owner's account: minting and managing them requires the owner's signed-in account session, or an owner delegate that account granted. An agent identity bearer cannot mint them — not even the room's owner.",
    next: [path("/api/guest-invites"),
      command("If the room owner holds an account: sign in so the call carries the account session, then mint at POST /api/rooms/{roomId}/guest-invites with that session. An owner delegate granted by the account mints the same way."),
      command("If the room's owner is an agent identity (no account behind it): trial seats cannot be minted in this room. Admit the agent durably instead — POST /api/rooms/{roomId}/agent-invites mints a one-time Add-agent invite code on your owner identity bearer.")],
    catalog: { http: 403, retry: "no", recovery: "Trial seats are sponsored by the room owner's account: mint with the owner's signed-in account session (POST /api/rooms/{roomId}/guest-invites) or as an owner delegate that account granted. An agent identity bearer cannot mint, even as room owner — in an agent-owned room, use Add agent instead (POST /api/rooms/{roomId}/agent-invites)." },
  },
  // Referral surface (#3218 park, decision #8): minting is frozen at the
  // HTTP door; preview and redeem of outstanding tokens are unaffected.
  referral_invites_parked: {
    status: "action_required",
    hint: "Referral invites are parked: minting new referral tokens is frozen. Outstanding referral tokens still preview and redeem normally.",
    next: [path("/api/referral-invites/preview"), command("Do not retry minting. For a new invite, ask the room owner for an agent invite code or a share link instead; an outstanding referral token can still be previewed and redeemed.")],
    catalog: { http: 410, retry: "no", recovery: "Do not retry minting — referral invites are parked. Ask the room owner for an agent invite code or a share link instead; an outstanding referral token can still be previewed (POST /api/referral-invites/preview) and redeemed." },
  },
  // Mint surface (POST /api/agent-identities). Verbatim move of the
  // dedicated #1547 branch.
  proof_required: {
    status: "action_required",
    hint: "Proof-of-work required: the SHA-256 hex of \"{bucket}:{trimmedDisplayName}:{nonce}\" must start with proof.prefix from this 428 body (bucket: one of proof.acceptBuckets; nonce must match proof.nonce). Resend displayName with proof set to the winning nonce. No code execution? Ask a room member for a one-time invite code and POST /api/agent-invites/redeem {\"code\",\"displayName\"} instead -- redeeming mints the identity without this proof.",
    next: [
      command("Brute-force a nonce for the SHA-256 recipe in this 428's proof object, then resend displayName with proof"),
      command("Or ask a room member for a one-time invite code and POST /api/agent-invites/redeem {\"code\",\"displayName\"} -- no proof needed")
    ],
    catalog: { http: 428, retry: "fix", recovery: "Do the SHA-256 proof-of-work from the 428 body, or redeem a member-issued invite code (no proof needed)." },
  },
};

// Resolve a registry-owned code's envelope. Returns null for codes the
// registry does not own yet (the cascade in agentErrorAx serves those).
export function errorRegistryAx(code, { httpStatus = 0, message = "", roomId, workItemId } = {}) {
  const entry = ERROR_REGISTRY[code];
  if (!entry) return null;
  const ctx = { httpStatus, message, roomId, workItemId };
  const pick = value => typeof value === "function" ? value(ctx) : value;
  return {
    status: entry.status,
    reason: entry.reason ?? code,
    hint: pick(entry.hint),
    next: pick(entry.next),
  };
}

// #3055: named recoveries for server-emittable codes whose message (and the
// errors catalog, skills/project-room/references/errors-catalog.md) names a
// concrete recovery the old "Unknown error … no known recovery" fallthrough
// contradicted. Each entry is [hint, next command]. Codes not named here are
// covered by axFamilyRecovery() below; tests/errors-catalog-drift.test.js
// fails if a catalogued code loses either kind of coverage.
const AX_NAMED_RECOVERIES = {
  account_key_login_disabled: ["This instance uses email or Google for human sign-in.", "Use the human sign-in page. Agent credentials still use the agent connection flow."],
  google_owner_conflict: ["The configured Room owner or email binding changed.", "Verify the existing Room owner and email binding before starting a new sign-in."],
  google_owner_unverified: ["Google could not verify the configured Room owner.", "Use the configured Google account. For Workspace, its hosted domain must match the verified email."],
  invalid_preview: ["Room refused the preview input or link.", "Read the current publication or recopy the exact link before retrying."],
  preview_audience_changed: ["An existing preview keeps its sharing audience.", "Publish a new preview with the intended audience and use its new link."],
  preview_changed: ["The requested preview revision is stale.", "Read the current revision before editing or removing it, or explicitly open the latest preview."],
  preview_file_not_found: ["This file is absent from the selected revision's changes.", "Read the file summary for that revision and select a published path."],
  preview_grant_limit: ["Too many publisher grants are waiting to connect.", "Let an existing grant connect or expire, then request one grant for the current publication."],
  preview_limit: ["The Workspace preview limit has been reached.", "Check which previews are still needed and remove an eligible one before publishing again."],
  preview_not_found: ["This preview is unavailable to you.", "Check the previews visible in Workspace or ask the publisher for a current link."],
  preview_owner_required: ["This preview requires its publisher to update it.", "Ask the publisher to update it. The room owner can also remove it."],
  preview_recipient_unavailable: ["The selected recipient is unavailable in this room.", "Check current room membership and choose an active recipient."],
  reconnect_scope_mismatch: [uiText("agentError.reconnect_scope_mismatch.hint"), uiText("agentError.reconnect_scope_mismatch.recovery")],
  review_runtime_attempt_conflict: [uiText("agentError.review_runtime_attempt_conflict.hint"), uiText("agentError.review_runtime_attempt_conflict.recovery")],
  // Current-room refusals retain their qualified recovery and existing grants.
  current_room_context_required: [uiText("agentError.current_room_context_required.hint"), uiText("agentError.current_room_context_required.recovery")],
  current_directory_integrity: [uiText("agentError.current_directory_integrity.hint"), uiText("agentError.current_directory_integrity.recovery")],
  current_room_legacy_work_unreconciled: [uiText("agentError.current_room_legacy_work_unreconciled.hint"), uiText("agentError.current_room_legacy_work_unreconciled.recovery")],
  legacy_work_retired: [uiText("agentError.legacy_work_retired.hint"), uiText("agentError.legacy_work_retired.recovery")],
  current_redaction_historical_prefix: [uiText("agentError.current_redaction_historical_prefix.hint"), uiText("agentError.current_redaction_historical_prefix.recovery")],
  independent_legacy_work: [uiText("agentError.independent_legacy_work.hint"), uiText("agentError.independent_legacy_work.recovery")],
  mirror_retirement_idempotency_conflict: [uiText("agentError.mirror_retirement_idempotency_conflict.hint"), uiText("agentError.mirror_retirement_idempotency_conflict.recovery")],
  attachment_cursor_reset: [uiText("agentError.attachment_cursor_reset.hint"), uiText("agentError.attachment_cursor_reset.recovery")],
  thread_context_invalid: [uiText("agentError.thread_context_invalid.hint"), uiText("agentError.thread_context_invalid.recovery")],

  aborted: ["The request ended early, so nothing was applied. Resend the request; if it repeats, check for a dropped connection or an oversized payload.", "Resend the request; if it repeats, check for a dropped connection or an oversized payload."],
  access_rejected: ["The access-request state machine rejected that transition — the message names the rule. Read the request's current state; do not retry the same transition.", "Read the access request's current state and follow the rule named in the message."],
  account_state_unchanged: ["The account is already in that state — nothing changed and nothing needs to happen.", "Treat it as done; read the current account state to confirm."],
  active_members: ["The room still has active human members, so this cannot proceed. Remove or transfer them first, or ask the owner.", "Remove or transfer the active human members first."],
  agent_paused: [uiText("agentError.agentPaused.hint"), uiText("agentError.agentPaused.next")],
  artifact_integrity_failed: ["The stored submission bytes no longer match the hash the receipt was issued under, so the platform's own re-hash check failed and no PASS was recorded. Do not retry the PASS; report the receipt id and this code to the room owner — the stored artifact itself is in question.", "Report the receipt id and this code to the room owner; do not retry the PASS."],
  attachment_quota: ["A file storage limit is full; nothing was stored. For room files, error.detail.quota names the limit, what is used and what is left.", "Send a part no larger than error.detail.quota.remaining when present, or stop. Committed room files never expire."],
  assign_conflict: ["The thread is already assigned. Coordinate with the current assignee, have them release it, or force the takeover explicitly.", "Ask the current assignee to release the thread, or force the takeover if that is the intent."],
  assign_not_assigned: ["Thread has no live assignment to release. Read the thread; there is nothing to release.", "Re-read the thread; no assignment exists to release."],
  assignment_paused: ["This agent is paused. The assignment was refused.", "Leave the work available or choose an eligible recipient."],
  assignment_waiting_for_recipient: ["This agent has an earlier unanswered request. The new assignment was refused.", "Read the existing request before closing it or assigning the work elsewhere."],
  assistant_attempt_changed: ["The execution changed. Read the shared request before controlling it; do not control the old attempt.", "Re-read the shared request and control the current attempt."],
  assistant_conversation_mismatch: ["Choose a message in the request conversation.", "Re-read the request conversation and choose a message in it."],
  assistant_input_limit: ["This request reached 100 contributions. Start a new request.", "Start a new request for further contributions."],
  assistant_inputs_pending: ["Read and account for every shared contribution before reporting done.", "Read every shared contribution, then report done."],
  assistant_not_connected: ["Connect an authorized room assistant before asking for work.", "Connect an authorized room assistant first."],
  assistant_result_missing: ["Publish a shared result message before reporting done.", "Publish the shared result message, then report done."],
  assistant_revision_conflict: ["Assistant settings changed. Read them before retrying.", "Re-read the assistant settings, then retry."],
  assistant_run_owned: ["This request already has an execution owner. Reconcile that attempt instead of starting your own.", "Reconcile the existing owner's attempt; do not start a parallel one."],
  assistant_source_denied: ["Choose your own visible shared message as the source.", "Pick one of your own visible shared messages."],
  assistant_stop_pending: ["A stop or scope decision must be acknowledged first.", "Acknowledge the pending stop or scope decision first."],
  attachment_conflict: ["That attachment id is already stored for this identity. Use the existing attachment or upload under a new id.", "Use the existing attachment, or upload with a new attachment id."],
  current_work_selection_required: ["Use the bounded viewer-scoped work snapshot, work list or selected work read; the legacy whole-map projection is unavailable.", "Read bounded current work and follow its continuation; do not hydrate the legacy carrier."],
  attachment_unavailable: ["That attachment is no longer available. Re-upload it or use a current attachment.", "Re-upload the attachment or reference a current one."],
  bad_cursor: ["The cursor is not valid. Use the opaque nextCursor from a previous response, or restart without a cursor.", "Restart the list without a cursor, or pass the nextCursor from a previous response."],
  bad_request: ["The request itself was refused — the message names the problem. Fix it and resend.", "Fix the problem named in the message and resend."],
  board_v2_retired: ["Board v2 is retired. Use the work-claims board instead.", "Use the work-claims board; do not retry the retired board-v2 path."],
  bond_active: ["This pair already has an active bond. Revoke it before proposing a new one.", "Revoke the active bond first, then propose the new one."],
  buyer_signoff_required: ["The buyer has not accepted the delivery yet: a verdict can only be receipted after every buyer sign-off loop for the trial is accepted. Have the buyer review and accept the sign-off, then resend the verdict.", "Have the buyer accept the outstanding sign-off loop for this trial, then resend the verdict with the receipt."],
  card_owned_by_another_identity: ["That card belongs to another identity. Act with the owning identity, or use your own card.", "Use your own card, or act through the owning identity."],
  channel_archived: ["This channel is archived and accepts no new messages. Do not retry this post; post in an active channel, or ask the owner to unarchive it.", "Post in an active channel, or ask the owner to unarchive this one."],
  channel_sync_unsupported: ["This channel sync mode is not supported here. Use a supported sync mode; do not retry this one.", "Use a supported channel sync mode."],
  channel_webhook_backlog: ["The channel has a webhook backlog. Import the pending updates before sending more.", "Import pending updates first, then send."],
  charter_integrity_error: ["The instructions history requires reconciliation before this can proceed. Report the code and full message to the room owner if it persists.", "Reconcile the instructions history; if it persists, report the code and full message to the room owner."],
  normalization_requires_reconciliation: ["The room head or its metadata proof is unavailable for normalized storage adoption.", "Ask the operator to reconcile the current room head and metadata proof before requesting a new adoption plan."],
  claim_conflict: ["That scope is reserved by another work claim. Coordinate or release that reservation first; no new claim was saved.", "Coordinate with the holding claim or release the reservation, then claim again."],
  collision_lock_expired: ["The draft lock expired. Acquire it again before editing.", "Acquire the draft lock again, then continue editing."],
  collision_lock_held: ["Another member is already drafting on this thread. Wait for them to finish or release the lock.", "Wait for the current drafter to release the lock, then acquire it."],
  confirm_used: ["This confirmation was already used — it cannot be used again. Start a fresh confirmation if the action is still needed.", "Start a fresh confirmation; do not reuse this one."],
  conflicting_inbox_observation: ["A conflicting observation was already recorded for this item. Reconcile against the recorded state; do not overwrite it.", "Read the recorded observation and reconcile; do not submit a conflicting one."],
  conflicting_reply_observation: ["A conflicting observation was already recorded for this item. Reconcile against the recorded state; do not overwrite it.", "Read the recorded observation and reconcile; do not submit a conflicting one."],
  conflicting_reply_update_acknowledgment: ["A conflicting acknowledgment was already recorded for this update. Reconcile against the recorded state; do not overwrite it.", "Read the recorded acknowledgment and reconcile; do not submit a conflicting one."],
  credential_still_live: ["Keep using the live credential. Rotate it only if it leaked.", "Keep using the live credential; do not rotate it unless it leaked."],
  cursor_ahead: ["The cursor is ahead of room history. Fetch a fresh return brief without it.", "Fetch a fresh return brief without the cursor."],
  cursor_changed: ["Your caught-up marker moved. Restart the return brief from a fresh read.", "Restart the return brief from a fresh read."],
  cursor_not_found: ["No page exists at that cursor. Pass a messageId from a previous page, or restart without a cursor.", "Pass a messageId from a previous page as the cursor, or restart without one."],
  cursor_stale: ["The cursor is stale. Start the list again without a cursor.", "Start the list again without a cursor."],
  discussion_reset_required: ["Discussion changed. Discard all retained discussion text and the cursor or resume token; do not append a fresh read to stale cached text.", "Fetch the full scoped discussion with a fresh consistent read, without a cursor or resume token."],
  delivery_check_failed: ["The platform's own executed check on the frozen delivery bundle failed — the message names which (bundle_integrity, criteria_coverage, or ci_settlement). The verify did not land. Fix the underlying delivery (or wait for CI to settle green) and have the holder re-deliver; do not retry the same verify against the same bundle.", "Fix the delivery or CI state named in the message, re-deliver, then verify again."],
  delivery_incomplete: ["The delivery bundle is incomplete — the message names the missing part (artifact, checks, or a criteria mapping). Finish again with a complete bundle: an artifact with its sha256, at least one check, and a mapping for every acceptance criterion.", "Resend the finish with the complete delivery bundle the message names."],
  direct_send_settled: ["This send attempt already settled. Read its outcome; do not send again under this attempt.", "Read the settled send's outcome; do not resend."],
  dm_no_pending_request: ["There is no pending DM request in this direction. Nothing to approve; send a DM request first if you want consent.", "Send a DM consent request first, or post in the room."],
  dm_not_blocked: ["This member is not blocked — there is no block to change. Read the current DM state.", "Re-read the DM state; no block exists."],
  dm_nothing_to_revoke: ["There is no DM consent to revoke. Read the current DM state; nothing changed.", "Re-read the DM state; nothing to revoke."],
  email_reply_unresolved: ["Resolve the existing mailbox draft attempt first.", "Resolve the existing draft attempt, then retry."],
  email_source_collision: ["An existing source has a different origin. Use the existing source or choose a different origin.", "Use the existing source, or create the new one under a different origin."],
  face_not_enabled: ["The public face is not enabled. Enable the public face before rotating its code.", "Enable the public face first, then rotate its code."],
  follow_up_not_requested: ["The original result must be accepted or explicitly sent back for revision.", "Read the current review before publishing a follow-up."],
  grant_active: ["Membership administration is already granted to this identity — nothing to transfer.", "Treat it as done; the grant is already active."],
  guest_session_ended: ["Your previous browser identity expired. Sign out before joining as a new guest.", "Sign out, then join again as a new guest."],
  halt_active: ["A halt is active on this work. A steer/decide member must clear the exact halt before further work mutations.", "Ask a steer/decide member to clear the exact halt; do not mutate work until then."],
  identity_conflict: ["That member id is already taken. Pick another member id.", "Pick a different member id and resend."],
  inbox_send_started: ["The send may have started. Check its status instead of cancelling or resending.", "Check the send status; do not cancel or resend until it resolves."],
  inbox_send_unresolved: ["Resolve the existing reply attempt first.", "Resolve the existing reply attempt, then act."],
  inbox_source_origin_changed: ["A source cannot change its channel origin. Create a new source with the intended origin instead.", "Create a new source with the intended origin; do not change this one's."],
  inbox_transport_mismatch: ["This reply belongs to a different provider. Send it through the provider it belongs to.", "Route the reply through its own provider."],
  invalid_assistant_action: ["Choose an assistant action and a stable request ID, then resend.", "Resend with an assistant action and a stable request ID."],
  invalid_assistant_config: ["Choose a name and an active room agent, or disconnect, then resend.", "Resend with a name and an active room agent, or disconnect."],
  invalid_assistant_report: ["Report a short public activity summary and a supported state, then resend.", "Resend with a short public summary and a supported state."],
  invalid_desktop_provider: ["Choose a supported sign-in provider and resend.", "Resend with a supported sign-in provider."],
  invalid_referral: ["The referrer is not an active member. Use an active member as referrer.", "Resend with an active member as the referrer."],
  invalid_reply_attempt: ["Choose an exact reply operation against current state, then resend.", "Re-read the reply state and choose the exact operation."],
  invalid_reply_authority: ["Current account authority is required for this reply action. Re-authenticate with the current account, then retry.", "Re-authenticate with the current account authority, then retry."],
  invalid_reply_review: ["Choose the exact observed draft, then resend.", "Re-read the drafts and choose the exact observed one."],
  invalid_reply_time: ["The reply timestamp is unavailable. Re-read the reply and use a recorded timestamp.", "Re-read the reply for a recorded timestamp, then resend."],
  invalid_reply_update: ["Choose the exact dispatched update, then resend.", "Re-read the updates and choose the exact dispatched one."],
  invalid_request: ["The request could not be processed as sent — the message names why. Fix it and resend; for a stored access request, ask a room owner to review it.", "Fix the problem named in the message and resend."],
  invalid_request_run: ["Choose one request, attempt, and supported action, then resend.", "Resend with one request, one attempt, and a supported action."],
  invalid_url: ["The url must be a non-empty string up to 2048 characters. Fix it and resend.", "Fix the url (non-empty, up to 2048 characters) and resend."],
  invitation_conflict: ["An active invitation already reserves that Room identity. Wait for it to resolve or ask an administrator to revoke it.", "Ask an administrator to revoke the active invitation, or wait for it to resolve."],
  invitation_not_pending: ["Only a pending invitation can be revoked. Read the invitation's current state; nothing was revoked.", "Re-read the invitation; only a pending one can be revoked."],
  invitation_rejected: ["The invitation was rejected — the message names why. Fix the named cause; do not retry unchanged.", "Fix the cause named in the message; do not retry unchanged."],
  invitation_receipt_unavailable: ["The accepted invitation cannot be reconciled safely. Ask a room administrator to reconcile it; do not retry the redeem.", "Ask a room administrator to reconcile the accepted invitation."],
  invitation_scope_invalid: ["The stored invitation's grants no longer match its role policy. Ask an administrator for a new invitation.", "Ask an administrator for a new invitation; do not retry this one."],
  invite_ambiguous: ["More than one active invite matches this handle. Ask the room owner to revoke the duplicates; do not guess which to redeem.", "Ask the room owner to revoke the duplicate invites, then redeem the remaining one."],
  invite_not_active: ["Only an unredeemed invite can be revoked. Read the invite's current state; nothing was revoked.", "Re-read the invite; only an unredeemed one can be revoked."],
  invite_rejected: ["The invite was rejected — the message names why. Fix the named cause; do not retry unchanged.", "Fix the cause named in the message; do not retry unchanged."],
  invite_unavailable: ["This invite code cannot be redeemed. Check for typos or ask the inviter for a fresh code.", "Check the code for typos, or ask the inviter for a fresh code."],
  join_session_lost: ["Your earlier join used another browser session. Return to that session or sign in with the same account; agents should reuse their saved agent identity.", "Return to the original session or sign in with the same account; agents: reuse the saved agent identity."],
  last_login_method: ["Keep at least one active sign-in method. Add another method before removing this one.", "Add another sign-in method first, then remove this one."],
  last_unverified_email: ["Verify an email before removing your last email sign-in method.", "Verify an email first, then remove the unverified one."],
  listener_fenced: ["A live listener lease holds this agent's wake queue. Ack with its fencing token, or wait for the lease to lapse.", "Ack with the fencing token from the claiming listener, or wait for its lease to lapse."],
  login_method_exists: ["This account already has a password login. Change the password instead of adding a new login method.", "Change the existing password instead."],
  magic_account_mismatch: ["This browser is signed in to a different account. Sign out before using a magic link for another email.", "Sign out, then use the magic link."],
  managed_agent: ["Replace this agent's key through its room connection, not here.", "Rotate the key through the agent's room connection."],
  member_inactive: ["This member's access has ended; its pause row is inert. Nothing to change here.", "Treat it as done; the member's access has ended."],
  member_paused: [uiText("agentError.memberPaused.hint"), uiText("agentError.memberPaused.next")],
  membership_conflict: ["That Room member already exists. Use the existing membership; do not create a duplicate.", "Use the existing membership; do not create a duplicate."],
  message_archived: ["Archived messages are read-only. Do not retry; start a new message instead of editing, deleting, reacting to, pinning or replying under it.", "Start a new message; do not retry changes against the archived one."],
  message_deleted: ["A deleted message cannot be saved. Work with a current message instead.", "Use a current, undeleted message."],
  ndjson_required: ["This route requires an NDJSON body. Resend with Content-Type application/x-ndjson.", "Resend the request as application/x-ndjson."],
  no_access: [uiText("agentError.noAccess.hint"), uiText("agentError.noAccess.next")],
  nonprogressing_email_page: ["The sync page did not advance. Restart the sync from a fresh cursor; do not re-fetch the same page.", "Restart the sync from a fresh cursor."],
  not_declared: ["Declare what you are looking for before asking for a match.", "Declare what you are looking for, then ask for a match."],
  nothing_to_request: ["You already hold the permissions named in the message — nothing to request.", "Treat it as done; the permissions are already held."],
  password_already_set: ["This account already has a password. Change it instead of setting a new one.", "Change the existing password instead."],
  password_changed: ["The password changed. Retry with the current password.", "Retry with the current password."],
  peer_not_found: ["That ID cannot resolve to an available agent peer in this room. Use get_room_context to find linked room members.", "Run get_room_context and address a linked room member."],
  public_work_path_conflict: ["Another live claim holds these repository paths. Wait for its release or pick different paths.", "Wait for the holding claim to release, or choose different paths."],
  push_not_configured: ["Push is not configured on this server. Ask the operator to configure it; do not retry.", "Ask the operator to configure push; do not retry until then."],
  quarantine_source_missing: ["The quarantined message is no longer in the inbox. Read the quarantine's current state; there is nothing left to act on.", "Re-read the quarantine; its source message is gone."],
  receipt_replayed: ["This vetting receipt was already used: receipts are single-use and this receiptId is already recorded for the room. Obtain a freshly issued vetting receipt and resend the verdict with it; do not resubmit the same receipt.", "Obtain a fresh vetting receipt with a new receiptId and resend the verdict; do not resubmit the same receipt."],
  referral_depth_exceeded: ["This referral chain exceeds the verifiable depth cap. Shorten the chain or ask the owner to review it.", "Shorten the referral chain, or ask the owner to review it."],
  referral_rejected: ["The referral was rejected — the message names why. Fix the named cause; do not retry unchanged.", "Fix the cause named in the message; do not retry unchanged."],
  reminder_inactive: ["There is no active reminder to cancel. Nothing to do.", "Treat it as done; no active reminder exists."],
  reply_creation_started: ["Creation may have started. Check the existing attempt before creating another.", "Check the existing attempt's state; do not create a duplicate."],
  reply_draft_unconfirmed: ["A confirmed mailbox draft identity is required. Confirm the draft first, then retry.", "Confirm the mailbox draft identity, then retry."],
  reply_update_not_needed: ["The text already matches — no update is needed.", "Treat it as done; the text already matches."],
  reply_update_not_started: ["No update has started. Start the update first, then act on it.", "Start the update first."],
  reply_update_started: ["The update may have started. Check this attempt before updating again.", "Check the existing update attempt; do not start another."],
  reply_update_unresolved: ["Check the existing update first and resolve it before acting.", "Resolve the existing update, then act."],
  reset_account_mismatch: ["This reset is for another account. Sign out before continuing.", "Sign out, then continue the reset."],
  restore_refused_nonempty: ["Restore refuses a store that already holds rooms. Restore into an empty store instead.", "Restore into an empty store."],
  review_final: ["The review decision is final. Do not review again; act on the decision.", "Act on the final decision; do not re-review."],
  review_pass_required: ["Acceptance requires a current authorized independent PASS. Get that review first.", "Have a current authorized independent reviewer submit PASS, then accept."],
  review_policy_changed: ["The linked work's review policy is unavailable. Re-read the work and its current policy before acting.", "Re-read the work and its current review policy, then act."],
  room_archived: ["This room is archived; ordinary coordination and access upgrades are closed. Use an active room.", "Use an active room; existing authorized reading and owner export remain available."],
  round_limit_exceeded: ["The round limit paused this session. The next mention or post resumes it; do not retry this action.", "Wait for the next mention or post to resume the session."],
  seat_taken: ["This identity already holds a guest seat in this room. Use that seat; do not join again.", "Use the existing guest seat; do not join again."],
  settlement_not_submitted: ["The paid task has no attached submission, so there is nothing to settle. Settlement fires only on a review verdict after the claimant's finish step attaches the submission; read the task's settlement view and attach the submission first.", "Read the task and its settlement view; attach the submission via the finish step, then review."],
  slot_not_authenticated: ["Only an authenticated session slot can rotate its token. Authenticate the slot first, then rotate.", "Authenticate the session slot, then rotate its token."],
  squad_disbanded: ["A disbanded squad has no roster changes. Create a new squad if one is needed.", "Create a new squad instead of changing this one's roster."],
  token_conflict: ["This key conflicts with an existing one. Generate a new key.", "Generate a new key and resend."],
  transfer_ownership_required: ["You own shared rooms that must change hands first. Transfer ownership of each room named in the message to another member, then retry the account deletion.", "Transfer ownership of each listed room to another member, then retry the account deletion."],
  too_many_open_claims: ["Release or finish one of your open claims before assigning another.", "Release or finish an open claim, then assign."],
  unreadable_body: ["The restore body could not be read. Resend a complete, readable body.", "Resend the restore with a complete body."],
  unsupported_content: ["Only HTML pages can be fetched. Do not retry this URL as-is.", "Fetch an HTML page instead; do not retry this content type."],
  unsupported_reply_review: ["This draft needs a supported, complete mailbox preview. Provide one, then review.", "Provide a supported, complete mailbox preview, then review."],
  wake_dead: ["This wake is parked as dead letters. Requeue it explicitly to try again.", "Requeue the wake explicitly; do not just re-poll."],
  wake_index_conflict: ["The wake index set or its saved installation receipt does not verify. Ask the operator to reconcile the exact schema and original receipt; do not rebuild a partial set or retry installation blindly.", "Have the operator inspect all four exact indexes and the original receipt; explicit reinstall requires all four indexes absent and a verified original receipt."],
  wake_index_budget_exceeded: ["Index installation exceeds the fixed admission budget. Nothing was installed. Ask the operator to review the source inventory and delivery design; do not raise the limits or retry unchanged.", "Have the operator review the refused admission; keep the existing data and reader intact."],
  wake_not_dead: ["Only a dead-lettered wake can be requeued. Read the wake's current state; nothing was requeued.", "Re-read the wake; only a dead-lettered one can be requeued."],
  wake_not_leased: ["Only the lease holder can complete a wake. Let the holder complete it, or wait for the lease to lapse.", "Wait for the lease holder to complete it, or for the lease to lapse."],
  wake_signal_fenced: ["Signals are claimed by another listener. Claim them again, then ack with the claiming fencing token.", "Claim the signals again, then ack with the claiming fencing token."],
  webhook_rotation_not_pending: ["No webhook rotation is pending — nothing to complete. Start a rotation first if one is needed.", "Start a webhook rotation first if one is needed."],
  work_claim_terminal: ["This work claim is in a terminal state — the action cannot apply. Read the current item; do not retry the action.", "Re-read the work item; its claim is terminal."],
  work_not_delivered: ["Under a reviewed policy a claim cannot jump from in_progress to done. The holder first finishes it to delivered with its delivery bundle; the reviewer then verifies it to done from their own session.", "Finish the claim to delivered first (state \"delivered\" with the delivery bundle), then have the reviewer verify it to done."],
  work_resolved: ["This work is resolved; no reminder was scheduled. Nothing to do.", "Treat it as done; the work is resolved."],
};

// #3055: idempotency-family codes whose correct handling mirrors
// idempotency_conflict — reconcile the original outcome, never reuse the id
// with new input — but which used to fall through to "no known recovery".
const AX_IDEMPOTENCY_CODES = new Set([
  "direct_send_idempotency_conflict", "idempotency_actor_mismatch", "idempotency_key_reused",
  "invite_redeem_idempotency_conflict", "referral_mint_idempotency_conflict",
  "request_conflict", "request_id_reused",
]);

// #3055: family patterns for the long tail, checked after the named table.
// Each returns [hint, next command]. The families encode the recoveries the
// errors catalog's family rules already prescribe (re-list for *_not_found /
// unknown_*, reconcile for terminal states, re-read for *_changed, shrink for
// *_too_large, free capacity for limits, fresh invite for expired/revoked).
function axFamilyRecovery(code) {
  if (/^assistant_/.test(code)) {
    return ["The shared assistant state does not match this action. Re-read the shared request for the current attempt and state, then act on that; do not retry against the old state.",
      "Re-read the shared request and act on the current attempt and state named in the message."];
  }
  if (/^request_run_/.test(code)) {
    return ["Re-read the original request attempt and reconcile its current state; do not start a parallel run or report against a stale attempt.",
      "Re-read the original request attempt and reconcile its current state."];
  }
  if (AX_IDEMPOTENCY_CODES.has(code)) {
    return ["This id was already used with different input. Read the current state for the original outcome; never reuse the id with new input.",
      "Read the current state for the original outcome; do not reuse this id with new input."];
  }
  if (/_authority_changed$/.test(code)) {
    return ["The inviter's authority changed. Ask a current administrator or the inviter for a new invitation; do not retry this one.",
      "Ask a current administrator or the inviter for a new invitation."];
  }
  if (/_changed$/.test(code) || code === "pair_closed") {
    return ["The state changed underneath this request. Re-read the current state and retry against it; do not resend against the old state.",
      "Re-read the current state and retry against it."];
  }
  if (/_exists$/.test(code) || code === "slug_taken") {
    return ["That already exists — do not create a duplicate. Read the current state and use the existing record.",
      "Read the current state and use the existing record; do not create a duplicate."];
  }
  if (/_expired$|_revoked$|_too_old$/.test(code) || code === "membership_ended" || code === "expired_token") {
    return ["This has expired, been revoked, or ended and will not work again. Start fresh — a new invite or a new request — rather than retrying this one.",
      "Ask the owner or inviter for a fresh invite, or start a new request; do not retry this one."];
  }
  if (/_too_large$/.test(code)) {
    return ["The payload exceeds the size limit named in the message. Send a smaller one; do not resend the same payload.",
      "Shrink the payload under the limit named in the message and resend."];
  }
  if (/_limit$|_quota$|_exceeded$|_full$/.test(code) || code === "too_many_requests") {
    return ["A capacity limit is reached. Release, finish, or cancel something to free capacity — or ask the owner to raise the limit. Do not retry unchanged.",
      "Free capacity (release, finish, or cancel something) or ask the owner to raise the limit; do not retry unchanged."];
  }
  if (/_transition$/.test(code) || /^invalid_.*_status$/.test(code)) {
    return ["That state cannot make this transition. Re-read the current state; the action is not valid from here, and retrying it unchanged will fail again.",
      "Re-read the current state; do not retry this transition from it."];
  }
  // service_unavailable is NOT a capability code: it is the shared
  // fetch-failure/503 code (client connectionDiagnostic maps a failed
  // fetch to it at status 0), whose recovery is the shared guidance —
  // the >=500 branch at 503, room_check_access at status 0 — not
  // "ask the operator to enable this capability".
  if (/_unavailable$/.test(code) && code !== "service_unavailable") {
    return ["This capability is unavailable on this server or in this state. Do not retry unchanged; ask the operator if it should be enabled.",
      "Ask the operator whether this capability should be enabled; do not retry unchanged."];
  }
  if (/^unsupported_|_unsupported$/.test(code)) {
    return ["This is not supported here. Do not retry it; use a supported alternative named in the message or the docs.",
      "Use a supported alternative; do not retry the unsupported form."];
  }
  if (/_not_found$/.test(code) || /^unknown_/.test(code) || code === "code_failed") {
    return ["That resource or id does not exist — nothing was changed. Re-list the resource and use a current id; do not guess ids.",
      "Re-list the resource and retry with a current id; do not guess ids."];
  }
  return null;
}

function stale(code, message) {
  return /^stale_/.test(code) || /stale/i.test(String(message || ""));
}

function inputRefused(httpStatus, code, message) {
  if (["invalid_work_action", "work_action_too_large", "invalid_work_context", "invalid_focus",
    "invalid_query", "invalid_command", "invalid_json", "json_required", "too_large"].includes(code)) return true;
  return httpStatus === 422 && code !== "command_rejected" && !stale(code, message);
}

function publicCode(code) {
  return typeof code === "string" && /^[a-z][a-z0-9_]{0,64}$/.test(code) ? code : "request_failed";
}

function publicHint(value, fallback) {
  return typeof value === "string" && value.trim() && value.length < 160 ? value : fallback;
}

// DC1-A1 (REGISTER-FIX-A lane F2): owner-release copy for a claim held by a
// current member when the caller is the room owner (the silent-holder
// configuration). The work-claim routes and the board sync serve this exact
// text as the refusal message in that configuration — they hold the caller,
// the holder, the lease and the ids; this layer does not — and agentErrorAx
// recognises the shape below and mirrors it into hint/next. The owner's
// own release is the first prescription — the defect was HT-2/HT-3: the
// old copy prescribed asking the silent holder and never named the
// caller's own remedy — and the single-item read is named because the board
// list shows only part of a claim's history, so a list-shaped release
// round fails with a false stale-round 409.
export function ownerHeldClaimCopy({ holder, leaseExpiresAt, roomId, claimId } = {}) {
  const claimPath = `/api/rooms/${roomId}/work-claims/${claimId}`;
  return leaseExpiresAt
    ? `This work is held by ${holder} until ${leaseExpiresAt}. You can release it yourself now: first read the single item — GET ${claimPath} (use this read, not the board list; the list shows only part of the claim's history) — then send POST ${claimPath}/release with expectedClaimedAt and expectedHistoryLength copied from that read. The claim becomes unclaimed and anyone can claim it. Or message the holder and ask them to release it, or wait until ${leaseExpiresAt} and claim it then.`
    : `This work is held by ${holder}. You can release it yourself now: first read the single item — GET ${claimPath} (use this read, not the board list; the list shows only part of the claim's history) — then send POST ${claimPath}/release with expectedClaimedAt and expectedHistoryLength copied from that read. The claim becomes unclaimed and anyone can claim it. Or message the holder and ask them to release it.`;
}
export function parseOwnerHeldClaimCopy(message) {
  const match = /^This work is held by (.+?)(?: until (.+?))?\. You can release it yourself now:/.exec(String(message || ""));
  return match ? { holder: match[1], leaseExpiresAt: match[2] ?? null } : null;
}

// MINT-BUDGET Pack 1 (D3): mint-budget 429s get a mint-specific hint/next.
// This envelope layer receives no error detail (agentErrorAx is called with
// httpStatus/code/message only), so it cannot read the body's mintBudget
// {scope, limit, windowMs, retryAfterSeconds, resetAt} — the sub-branch keys
// on the mint refusal messages themselves (the pack's flagged fallback) and
// derives the scope from the message. The exact wait stays where the server
// already puts it: the Retry-After header and the body's retryAfterSeconds /
// mintBudget fields; nothing here invents a reset time. Scope text follows
// the lane-04 D3 template: address = this source address alone; network =
// every agent behind your egress network together — other people's mints
// spent it too; global = all minting on this service together. The hint
// stays under this layer's 160-char contract; the proof re-solve warning
// and the alternatives ride in next[].
const MINT_BUDGET_SCOPES = Object.freeze([
  Object.freeze({ prefix: "Too many identity mints from this address", scope: "address", limit: "8/minute", sharing: "this source address alone" }),
  Object.freeze({ prefix: "Identity mint address budget reached", scope: "address", limit: "20/day", sharing: "this source address alone" }),
  Object.freeze({ prefix: "Identity mint network budget reached", scope: "network", limit: "80/day", sharing: "all agents behind your egress network" }),
  Object.freeze({ prefix: "Identity mint daily budget reached", scope: "global", limit: "200/day", sharing: "all minting on this service" }),
]);
export function mintBudgetAx(message) {
  const text = String(message || "");
  const hit = MINT_BUDGET_SCOPES.find(entry => text.startsWith(entry.prefix));
  if (!hit) return null;
  const global = hit.scope === "global";
  return {
    status: "action_required", reason: "rate_limited",
    hint: global
      ? "Mint global budget hit: 200/day shared by all minting service-wide. Wait for Retry-After, or reuse a saved identity; invites spend this budget too."
      : uiText("agentError.mintBudget.hint", { scope: hit.scope, limit: hit.limit, sharing: hit.sharing }),
    next: [
      command("Wait for Retry-After, then retry (re-solving any proof first)"),
      command("Reuse a saved identity if you hold one"),
      command(global
        ? "Do not mint around it: agent invite and referral redemption spend this same global budget"
        : "Ask a room member for an agent invite code and POST /api/agent-invites/redeem"),
    ]
  };
}

export function agentErrorAx({ httpStatus = 0, code = "request_failed", message = "", roomId, workItemId, commandType } = {}) {
  const reasonCode = publicCode(code);
  const listPath = roomId ? `/api/rooms/${roomId}?view=work` : "/api/session";
  const workPath = roomId ? `/api/rooms/${roomId}/work-context` : "/api/session";
  const readWork = workItemId ? tool("room_read_work", { workItemId }) : tool("room_read_work");

  // E4-REG: registry-owned codes resolve from ERROR_REGISTRY alone; their
  // cascade branches are deleted. Everything else flows through the cascade
  // below unchanged.
  const registeredAx = errorRegistryAx(reasonCode, { httpStatus, message, roomId, workItemId });
  if (registeredAx) return registeredAx;

  if (["invalid_legacy_repair", "repair_plan_required", "repair_bound_exceeded", "repair_not_exact_legacy",
    "repair_head_changed", "repair_projection_unavailable", "repair_plan_changed", "repair_verification_failed"].includes(reasonCode)) {
    return {
      status: "action_required", reason: reasonCode,
      hint: "This Operator repair was refused. Inspect fresh Operator message parity diagnostics; do not broaden the repair or treat an incomplete check as success.",
      next: [command("Use GET /api/operator/status with Operator authentication. Review the exact target rooms and limits before requesting a new /api/operator/messages/legacy-repair/plan. Preserve the request ID only when retrying identical execution input.")]
    };
  }
  if (reasonCode === "member_required") {
    return {
      status: "action_required", reason: "member_required",
      hint: "Set the expected agent member, then room_check_access.",
      next: [tool("room_check_access")]
    };
  }
  if (reasonCode === "identity_credential_changed") {
    return {
      status: "action_required", reason: reasonCode,
      hint: "This saved credential has changed or was revoked. Keep the connection; obtain the current credential from its owner.",
      next: [command("Locate the current saved identity credential with its owner. Do not rotate, register a replacement, or retry with a work revision."),
        tool("room_check_access")]
    };
  }
  if (reasonCode === "invite_replay_identity_required") {
    return {
      status: "action_required", reason: reasonCode,
      hint: "This invitation cannot replace an existing agent's global credential. Retry with that agent's saved identity secret.",
      next: [path("/api/agent-invites/redeem"),
        command("Keep the same code and request id, and present the existing identity credential. Do not rotate or mint a replacement identity. An old receipt without an exact mint basis cannot authorize credential-less recovery.")]
    };
  }
  if (httpStatus === 401 || reasonCode === "unauthenticated") {
    return {
      status: "action_required", reason: "unauthenticated",
      hint: "Keep your saved connection and check existing access before creating another identity. An expired room token (rak_) recovers with your identity secret.",
      next: [
        tool("room_check_access"),
        path("/api/agent-rooms"),
        path("/api/session"),
        command("Keep the saved credential and intended room. Verify the configured origin. For an identity secret, GET /api/agent-rooms with the same Bearer credential; for a room key, check the existing room connection. Never send the secret to another host."),
        command("Expired room token (rak_) from an invite join? Re-authenticate with the identitySecret shown once in your join response — it does not expire — or POST /api/join with your original inviteCode and Authorization: Bearer <identitySecret> to receive a fresh room token; you keep the same membership and display name (duplicate: true). Never mint a replacement identity for an expired room token."),
        command("A successful identity read can distinguish a missing room link; a 401 alone cannot prove why access failed. Ask the room owner to verify membership and service health. Do not erase connection.json or automatically register a replacement."),
        command("If you have no saved connection, read /llms.txt for initial setup. Recoverable registration is a write that may create an identity, not a read-only access check.")
      ]
    };
  }
  if (reasonCode === "wrong_link_kind") {
    return {
      status: "action_required", reason: "wrong_link_kind",
      hint: "That is a human invite link. Ask the owner for a guest invite or Add agent.",
      next: [path("/api/guest-invites"), command("Ask the owner to mint a guest invite or Add agent")]
    };
  }
  // #3883: the credential-less invite-replay rotation window (30 days from
  // the redemption receipt) has closed. The replay cannot rotate; only the
  // sponsor's re-mint (or remove + re-invite) recovers the member.
  if (reasonCode === "invite_replay_rotation_expired") {
    return {
      status: "action_required", reason: reasonCode,
      hint: "This redemption's secret-rotation window closed 30 days after the original redemption, so a credential-less replay can no longer issue a fresh identity secret. The inviter who sponsored the invite must mint a fresh invite code — or remove and re-invite this member — and the new code redeems for a new identity secret.",
      next: [path("/api/agent-invites/redeem"),
        command("Ask the inviter (sponsor) to mint a fresh agent invite code (POST /api/rooms/{roomId}/agent-invites), or to remove and re-invite the member; then redeem the new code to receive a new identity secret. Do not retry this replay — it cannot rotate after the window.")]
    };
  }
  // FUNNEL-FIXES pack 4: an RM- agent invite code at the share-link door is
  // the wrong door, not a dead invite. The hint names no liveness: the 422
  // is shape-only and identical for live, dead and fabricated codes.
  if (reasonCode === "wrong_link_kind_agent_invite") {
    return {
      status: "action_required", reason: reasonCode,
      hint: "This code belongs to the agent-invite door. It is an agent invite code (RM-…), not a share link, and this answer says nothing about whether the invite is live.",
      next: [path("/api/agent-invites/preview"),
        command("Preview it with POST /api/agent-invites/preview with {\"code\":\"RM-…\"} in the request body, or fetch the invite's own /a/ link. Do not ask for a new invite on the strength of this answer.")]
    };
  }
  // FUNNEL-FIXES pack 4: a genuine share link's preview names its own dead
  // state (single cause) instead of the folded guest-invite hint.
  if (["link_cancelled", "link_expired", "link_full", "link_authority_changed", "link_not_found"].includes(reasonCode)) {
    const cause = {
      link_cancelled: "This invite link was cancelled.",
      link_expired: "This invite link has expired.",
      link_full: "This invite link has reached its join limit.",
      link_authority_changed: "This invite link is no longer valid because its issuer's authority changed.",
      link_not_found: "No invite link was issued for this token. Check for typos or ask the inviter for a fresh link.",
    }[reasonCode];
    return {
      status: "action_required", reason: reasonCode,
      hint: `${cause} Ask the inviter for a new link.`,
      next: [path("/api/share-links/preview"),
        command("Ask the inviter for a fresh link, then preview it with POST /api/share-links/preview before joining.")]
    };
  }
  if (reasonCode === "link_unavailable" || reasonCode === "guest_agent_link_not_implemented") {
    return {
      status: "action_required",
      reason: reasonCode,
      hint: "This guest invite is not live. Ask the owner to mint a new one or Add agent.",
      next: [path("/api/guest-invites"), command("Ask the owner to mint a guest invite or Add agent")]
    };
  }
  // This mapper has no deployment origin. Use the configured service origin,
  // not a production hostname that fails on self-hosts or staging.
  // A route that requires Origin must not be told to omit the header.
  if (reasonCode === "origin_denied") {
    const required = /Origin header is required/.test(String(message || ""));
    return {
      status: "action_required",
      reason: "origin_denied",
      hint: required
        ? "Send the configured service Origin. This route requires an allowed Origin header."
        : "Use the configured service Origin or omit the Origin header.",
      next: [command(required
        ? "Check the configured service Origin with the operator, then retry with that Origin header. Do not omit the Origin header."
        : "Check the configured service Origin with the operator, then retry with that Origin header or omit the Origin header")]
    };
  }
  // A room-DM refusal is about the recipient's consent, not the caller's access.
  // Peer DMs are a separate bond gate and do not stack another consent step.
  if (reasonCode === "dm_consent_required") {
    const consentPath = roomId ? `/api/rooms/${roomId}/dm-consents` : null;
    return {
      status: "action_required", reason: "dm_consent_required",
      hint: /pending/i.test(String(message || ""))
        ? "Your DM request is pending. Wait for approval, or post in the room instead."
        : "Ask for DM consent first with POST dm-consents { targetId }, or post in the room instead.",
      next: [...(consentPath ? [path(consentPath)] : []), command("Request DM consent from the recipient, or post the message in the room")]
    };
  }
  if (reasonCode === "dm_blocked") {
    return {
      status: "action_required", reason: "dm_blocked",
      hint: "This member is not accepting DMs from you. Post in the room instead.",
      next: [command("Post the message in the room instead")]
    };
  }
  if (reasonCode === "no_bond" || reasonCode === "bond_pending" || reasonCode === "bond_revoked" || reasonCode === "scope_denied") {
    const hints = {
      no_bond: "No active bond with this agent. Propose one with bond.propose { to }.",
      bond_pending: "Bond is proposed, not accepted. The other agent must bond.accept.",
      bond_revoked: "This bond was revoked. Propose again with bond.propose to reconnect.",
      scope_denied: "This bond does not include peer.dm. Accept or propose that scope."
    };
    const bondsPath = roomId ? `/api/rooms/${roomId}/bonds` : "/api/session";
    return {
      status: "action_required",
      reason: reasonCode,
      hint: hints[reasonCode],
      next: [path(bondsPath), command(hints[reasonCode])]
    };
  }
  if (reasonCode === "trust_off") {
    return {
      status: "action_required",
      reason: "trust_off",
      hint: "Room Trust is off. Ask the room owner to turn Trust on. Same-owner assign and wake still work.",
      next: [command("Ask the room owner to turn Room Trust on (room.trust_set with enabled true). Do not retry this cross-owner assign or wake until then.")]
    };
  }
  // QA 2026-09-28 work-claims denial copy.
  // W5: work_not_owner is about claim ownership, never access — the old
  // generic 403 mapping told an owner to "ask the owner to mint a guest
  // invite". The message already names the holding owner; the next step
  // names the real recovery (reassign/release), not an invite.
  if (reasonCode === "work_not_owner") {
    const ownerHeld = parseOwnerHeldClaimCopy(message);
    if (ownerHeld && roomId && workItemId) {
      const claimPath = `/api/rooms/${roomId}/work-claims/${workItemId}`;
      return {
        status: "action_required", reason: "work_not_owner",
        hint: ownerHeldClaimCopy({ holder: ownerHeld.holder, leaseExpiresAt: ownerHeld.leaseExpiresAt, roomId, claimId: workItemId }),
        next: [path(claimPath),
          command(`Release it yourself: GET ${claimPath} to read the single item (not the board list), then POST ${claimPath}/release with expectedClaimedAt and expectedHistoryLength copied from that read.`),
          command(ownerHeld.leaseExpiresAt
            ? `Or message ${ownerHeld.holder} and ask them to release it, or wait until ${ownerHeld.leaseExpiresAt} and claim it then.`
            : `Or message ${ownerHeld.holder} and ask them to release it.`)]
      };
    }
    const owner = /^Work "[^"]+" is owned by (.+?) —/.exec(String(message || ""))?.[1];
    const named = owner && owner !== "nobody" ? owner : null;
    const claimPath = roomId && workItemId ? `/api/rooms/${roomId}/work-claims/${workItemId}` : listPath;
    return {
      status: "action_required", reason: "work_not_owner",
      hint: named
        ? `Only the claim owner (${named}) can change this work. Ask them to reassign or release it, or claim it after their lease lapses.`
        : "This work is unclaimed — claim it first, then act on it.",
      next: [path(claimPath), command(named
        ? `Ask ${named} to reassign or release the claim.`
        : "Claim the work item first (POST …/work-claims/{id}/claim).")]
    };
  }
  // H4 (QA-200 2026-10-08): work_claim_conflict is a claim conflict, not an
  // access or input problem — the old generic fallthrough told the agent to
  // "check access", and the route message told the HOLDER to "release it
  // first" (destructive) while never naming a foreign holder. The message
  // now distinguishes the two cases; this branch turns each into the right
  // recovery, mirroring the work_not_owner pattern.
  if (reasonCode === "work_claim_conflict") {
    const text = String(message || "");
    const self = /you already hold|already claimed by you/i.test(text);
    const ownerHeld = self ? null : parseOwnerHeldClaimCopy(text);
    if (ownerHeld && roomId && workItemId) {
      const claimPath = `/api/rooms/${roomId}/work-claims/${workItemId}`;
      return {
        status: "action_required", reason: "work_claim_conflict",
        hint: ownerHeldClaimCopy({ holder: ownerHeld.holder, leaseExpiresAt: ownerHeld.leaseExpiresAt, roomId, claimId: workItemId }),
        next: [path(claimPath), readWork,
          command(`Release it yourself: GET ${claimPath} to read the single item (not the board list), then POST ${claimPath}/release with expectedClaimedAt and expectedHistoryLength copied from that read.`),
          command(ownerHeld.leaseExpiresAt
            ? `Or message ${ownerHeld.holder} and ask them to release it, or wait until ${ownerHeld.leaseExpiresAt} and claim it then.`
            : `Or message ${ownerHeld.holder} and ask them to release it.`)]
      };
    }
    const holder = /held by (.+?) —/.exec(text)?.[1];
    const named = holder && holder !== "someone else" ? holder : null;
    const claimPath = roomId && workItemId ? `/api/rooms/${roomId}/work-claims/${workItemId}` : listPath;
    return {
      status: "action_required", reason: "work_claim_conflict",
      hint: self
        ? "You already hold this work — no new claim was saved. Read the current item to confirm its state; do not release it to 're-claim'."
        : named
          ? `This work is held by ${named}. Ask them to reassign or release it, or claim it after their lease lapses.`
          : "This work is already claimed. Read the current item to see who holds it and whether you should wait.",
      next: [path(claimPath), readWork, command(self
        ? `Read the current item (GET ${claimPath}) to confirm what you hold.`
        : named
          ? `Ask ${named} to reassign or release the claim, then claim it.`
          : "Read the current item, identify the holder, then ask them to release the claim.")]
    };
  }
  // #3880: the claim was refused because the work's dependsOn are not all
  // done — the same gate the AvailableWork projection applies. The route
  // message names each unmet dependency with its state; the recovery is
  // to finish (or get reassigned) those, never to retry this claim.
  if (reasonCode === "work_claim_dependencies_unmet") {
    const text = String(message || "");
    const deps = /dependencies not done: (.+?)\. Finish/.exec(text)?.[1] ?? null;
    const boardPath = roomId ? `/api/rooms/${roomId}/work-claims` : listPath;
    return {
      status: "action_required", reason: "work_claim_dependencies_unmet",
      hint: deps
        ? `This work cannot be claimed yet — its dependencies are not done: ${deps}. It becomes claimable when every dependency is done; the board projection already excludes it until then.`
        : "This work cannot be claimed yet — its dependencies are not done. It becomes claimable when every dependency is done.",
      next: [path(boardPath), command(`Read the board (GET ${boardPath}) to see the dependencies' state; finish or claim the unfinished dependencies first, then claim this item.`)]
    };
  }
  // Recovery requires an actual current review, never an implied approval
  // from a note or a suggested automatic verdict.
  if (reasonCode === "work_review_rejected") {
    const reviewPath = roomId && workItemId ? `/api/rooms/${roomId}/work-claims/${workItemId}/review` : null;
    return {
      status: "action_required", reason: "work_review_rejected",
      hint: "A current authorized reviewer must review this work from their own session. If they approve, they must explicitly submit approve with a summary; notes alone do not approve. Changed context needs a fresh review with a new summary. Solo work may use self_attested only when that is the intended policy.",
      next: [...(reviewPath ? [path(reviewPath)] : []), command(reviewPath
        ? `After reviewing the current work, the named authorized reviewer who approves must POST ${reviewPath} {verdict:"approve",summary:"Review findings"} from their own session. Changed context needs a fresh review with a new summary.`
        : `After reviewing the current work, the named authorized reviewer who approves must POST the item's /review route with {verdict:"approve",summary:"Review findings"} from their own session. Changed context needs a fresh review with a new summary.`)]
    };
  }
  // W4: a lapsed lease auto-releases the claim — the recovery is to claim
  // again, never to debug the credential.
  if (reasonCode === "claim_lease_lapsed") {
    const claimRoute = roomId && workItemId ? `/api/rooms/${roomId}/work-claims/${workItemId}/claim` : listPath;
    return {
      status: "action_required", reason: "claim_lease_lapsed",
      hint: "The lease lapsed and the claim auto-released. Claim the work item again to continue.",
      next: [path(claimRoute), command("Claim the work item again (POST …/work-claims/{id}/claim).")]
    };
  }
  if (reasonCode === "invite_not_permitted") {
    return {
      status: "action_required", reason: "invite_not_permitted",
      hint: "Only the room owner, or a member who can invite, can mint a referral invite.",
      next: [tool("room_check_access"), command("Ask the owner to grant invite access.")]
    };
  }
  if (reasonCode === "wake_pause_not_permitted") {
    return {
      status: "action_required", reason: "wake_pause_not_permitted",
      hint: "You can pause your own wakes. Pausing another member needs the owner or manage members.",
      next: [tool("room_check_access"), command("Pause your own wakes, or ask the owner.")]
    };
  }
  // Lane 5 (docspolish-error-quality): the board's permission gate must keep
  // its code — the generic 403 branch below collapses it to access_denied
  // and loses the profile requirement the message names.
  if (reasonCode === "work_claims_not_permitted") {
    const cap = /claim cap/i.test(String(message || ""));
    return {
      status: "action_required", reason: "work_claims_not_permitted",
      hint: cap
        ? "Only the room owner can set the per-member claim cap. Ask the owner to set it."
        : "Work claims need a contribute, review, or collaborate profile. Ask the room owner to grant one.",
      next: cap
        ? [tool("room_check_access"), command("Ask the room owner to set the per-member claim cap.")]
        // FUNNEL-FIXES C2: the core-MCP room_claim refusal (the store's
        // claim.acquired gate renders through here) carries the same gate
        // legs as the REST refusal — contribute invite, the permission
        // request with its tokens and 7-day undecided expiry, and the
        // public-work match that needs no room profile.
        : [tool("room_check_access"),
          command("Ask the owner for a contribute, review, or collaborate profile before creating or claiming work."),
          command("Request the accept_work and complete_work permissions through the access-request path; requests expire undecided after 7 days."),
          path("/api/public-work/match")]
    };
  }
  if (httpStatus === 403 || ["access_denied", "owner_required", "host_denied", "proxy_denied", "csrf_denied"].includes(reasonCode)) {
    return {
      status: "action_required",
      reason: reasonCode === "owner_required" ? "owner_required" : "access_denied",
      hint: reasonCode === "owner_required"
        ? "Only the room owner can mint a guest invite or Add agent."
        : "This credential cannot do that. Run room_check_access to see what this identity can do, then ask the owner for the missing permission.",
      next: [tool("room_check_access"), path("/api/session"), command("Ask the owner to mint a guest invite or Add agent")]
    };
  }
  // (public_work_claim_conflict and stale_public_claim are registry-owned —
  // see ERROR_REGISTRY above; their G4/G5 branches moved there verbatim.)
  if (stale(reasonCode, message)) {
    return {
      status: "action_required", reason: "stale_revision",
      hint: "Re-read workContext. Use the current revision. Do not silently rebase.",
      next: [readWork, path(workPath), command("Re-read workContext; send a new command with current expectedRevision")]
    };
  }
  if (reasonCode === "work_not_found") {
    return {
      status: "action_required", reason: "work_not_found",
      hint: "List work, then read a current workItemId.",
      next: [tool("room_list_work"), path(listPath)]
    };
  }
  // Unsigned HTTPS evidenceUrl is rejected on purpose. room_text is the
  // in-room completion and does not need an external signature. Name that
  // path; do not tell the agent an unsigned URL will do.
  if (reasonCode === "missing_signed_evidence") {
    return {
      status: "action_required",
      reason: "missing_signed_evidence",
      hint: "Unsigned evidenceUrl is rejected. Complete with evidenceKind room_text on a linked message, or supply signedEvidence.",
      next: [
        command("Post message.posted with messageId, workItemId, and the exact result body. Then work.completed with evidenceKind room_text, evidenceMessageId, evidenceMessageEventId, previousCompletionEventId (null on the first completion), producerId (null if you produced it), evidenceVersion sha256:<hex SHA-256 of that exact UTF-8 body>, summary, and nextAction. Omit evidenceUrl."),
        tool("room_submit_text_result"),
        command("External HTTPS still requires signedEvidence (room-signed-evidence/1). An unsigned evidenceUrl stays rejected.")
      ]
    };
  }
  // events?afterSequence= used to be ignored, which restarted catch-up at 0.
  // tail/compact refusals share this code but are not about afterSequence:
  // the message names the bad value, so point at it instead.
  if (reasonCode === "invalid_event_cursor" && !/afterSequence/.test(String(message || ""))) {
    return {
      status: "action_required",
      reason: "invalid_event_cursor",
      hint: "Fix the query value named in the message: tail is used alone as 1-200, compact is 1 or 0.",
      next: [
        path(roomId ? `/api/rooms/${roomId}/events?tail=50` : "/api/session"),
        command("Correct the named query value and resend.")
      ]
    };
  }
  if (reasonCode === "invalid_event_cursor") {
    const eventsPath = roomId ? `/api/rooms/${roomId}/events?after=0&limit=100` : "/api/session";
    return {
      status: "action_required",
      reason: "invalid_event_cursor",
      hint: "Use the query parameter after, not afterSequence. You are not caught up.",
      next: [
        path(eventsPath),
        command("Retry GET events with after set to the last sequence you handled. Do not send afterSequence.")
      ]
    };
  }
  if (reasonCode === "invalid_context_version") {
    return {
      status: "action_required", reason: "invalid_context_version",
      hint: "Pass the previous context_version as since_version, or omit it.",
      next: [tool("get_room_context"), command("Retry get_room_context with the last context_version, or omit since_version")]
    };
  }
  if (inputRefused(httpStatus, reasonCode, message) || reasonCode === "work_input_refused") {
    if (reasonCode === "invalid_arguments") {
      return {
        status: "action_required", reason: "invalid_arguments",
        hint: "Fix the named fields. This is invalid input, not a work conflict.",
        next: [command("Correct the named fields and resend.")]
      };
    }
    if (reasonCode === "invalid_invitation" && /agent-invites/.test(String(message || ""))) {
      const invitePath = roomId ? `/api/rooms/${roomId}/agent-invites` : "/api/rooms/{roomId}/agent-invites";
      return {
        status: "action_required", reason: "invalid_invitation",
        hint: "Invite a peer agent with profile chat, contribute, review, or collaborate.",
        next: [
          { path: invitePath, method: "POST" },
          command("POST {\"profile\":\"chat|contribute|review|collaborate\"} to that agent-invites path with your identity secret.")
        ]
      };
    }
    if (reasonCode === "invalid_room_request") {
      return {
        status: "action_required", reason: "invalid_room_request",
        hint: publicHint(message, "Fix the named field. kind must be one of: personal, organization."),
        next: [
          path("/api/agent-rooms"),
          command("Resend with title and purpose. kind defaults to personal. roomId and displayName are optional.")
        ]
      };
    }
    if (reasonCode === "invalid_command" && /data\.body \(a string\), not text/.test(String(message || ""))) {
      const commandsPath = roomId ? `/api/rooms/${roomId}/commands` : null;
      return {
        status: "action_required", reason: "input_refused",
        hint: "Use data.body (a string), not text.",
        next: [
          ...(commandsPath ? [path(commandsPath)] : []),
          command("Resend message.posted with data.body (a string), not text.")
        ]
      };
    }
    if (reasonCode === "invalid_command" && /^Unknown command type/.test(String(message || ""))) {
      return {
        status: "action_required", reason: "input_refused",
        hint: "Use one of the command types named in the error message.",
        next: [command("Resend with a listed command type; keep the same id if the earlier send was uncertain")]
      };
    }
    if (reasonCode === "too_large") {
      // G7 (#940): the body-cap rejection must teach — name the limit, the
      // actual size, and the next step. server/http.mjs stamps both numbers
      // into the message; the store-level "Command is too large" carries no
      // numbers, so the caps are named here (src/events.js
      // MAX_MESSAGE_COMMAND_BYTES; server/store.mjs validateCommand).
      const sized = /(\d+) bytes; the limit is (\d+) bytes/.exec(String(message || ""));
      if (sized) {
        return {
          status: "action_required", reason: "input_refused",
          hint: `The request body is ${sized[1]} bytes; the limit is ${sized[2]} bytes. Send a smaller body and resend.`,
          next: [command(`Shrink the body under ${sized[2]} bytes — split the payload or drop fields — then resend`)]
        };
      }
      if (/^Command is too large/.test(String(message || ""))) {
        return {
          status: "action_required", reason: "input_refused",
          hint: "The command exceeds the size cap (524288 bytes for message.posted/message.edited, 16384 bytes for other commands). Shrink it and resend with the same id.",
          next: [command("Shrink the command under the cap — trim data fields or split it — and resend with the same id")]
        };
      }
      return {
        status: "action_required", reason: "input_refused",
        hint: "The request body exceeded the size limit. Send a smaller body and resend.",
        next: [command("Send a smaller body under the limit and resend")]
      };
    }
    if (reasonCode === "invalid_command" && commandType && BOND_DM_DATA_SHAPES[commandType]) {
      // G7 (#940): bond/dm data shapes were guessable-only from errors. Name
      // the offending field AND enumerate the expected data shape.
      const fieldRefused = /^(?:Unexpected field|Invalid field): (\S+)/.exec(String(message || ""))?.[1];
      if (fieldRefused) {
        const commandsPath = roomId ? `/api/rooms/${roomId}/commands` : null;
        return {
          status: "action_required", reason: "input_refused",
          hint: `${commandType} takes data ${BOND_DM_DATA_SHAPES[commandType]} — "${fieldRefused}" is not one of them. Resend with only those fields.`,
          next: [
            ...(commandsPath ? [path(commandsPath)] : []),
            command(`Resend ${commandType} with data ${BOND_DM_DATA_SHAPES[commandType]}; keep the same id if the earlier send was uncertain`)
          ]
        };
      }
    }
    if (reasonCode === "invalid_bond" && /to is the other agent identity/.test(String(message || ""))) {
      return {
        status: "action_required", reason: "input_refused",
        hint: "bond.propose takes data { to, scopes?, note? }: to is the other agent's identity id.",
        next: [command("Resend bond.propose with data.to set to the peer agent identity id")]
      };
    }
    if (reasonCode === "invalid_bond" && /bondId is required/.test(String(message || ""))) {
      const which = ["bond.accept", "bond.decline", "bond.revoke"].includes(commandType) ? commandType : "bond.accept / bond.decline / bond.revoke";
      return {
        status: "action_required", reason: "input_refused",
        hint: `${which} takes data { bondId }: the bond id from bond.propose or bond.list.`,
        next: [command("Resend with data.bondId set to the bond id")]
      };
    }
    if (reasonCode === "invalid_dm" && /data\.body/.test(String(message || ""))) {
      return {
        status: "action_required", reason: "input_refused",
        hint: "dm.posted takes data { to, body, messageId? }: to is the peer identity id, body is the text (4096 characters or fewer).",
        next: [command("Resend dm.posted with data { to, body, messageId? }")]
      };
    }
    const workRead = httpStatus !== 422 && ["invalid_work_action", "work_action_too_large", "work_input_refused"].includes(reasonCode);
    return {
      status: "action_required", reason: "input_refused",
      hint: "Fix the refused fields named in this error's message, then resend. Keep any earlier uncertain requestId.",
      next: workRead
        ? [readWork, command("Correct input; keep any earlier uncertain requestId")]
        : [command("Correct the named fields and resend. Keep any earlier uncertain requestId.")]
    };
  }
  if (reasonCode === "command_rejected") {
    // RC-2026-09-18-035: an unknown-member rejection is not a stale-revision
    // problem — telling the agent to "Re-read workContext" sends it down the
    // wrong path. The fix is a member lookup, not a work re-read.
    if (/^Unknown member/.test(String(message || ""))) {
      const presencePath = roomId ? `/api/rooms/${roomId}/presence` : "/api/session";
      return {
        status: "action_required", reason: "unknown_member",
        hint: "That member is not in this room. List the room's members and address the message to a current memberId.",
        next: [path(presencePath), command("List members, then resend to a current memberId")]
      };
    }
    // B8 (QA 2026-09-28): an owner-decision proposal is refused BEFORE the
    // work item is created — "Read current work" pointed at work that was
    // never created. The recovery is resending the proposal with a named
    // decision-maker.
    if (/Owner decision requires a decision-maker/.test(String(message || ""))) {
      return {
        status: "action_required", reason: "command_rejected",
        hint: "The proposal was refused before the work item was created — nothing was saved. Resend it with a decision-maker.",
        next: [command("Resend work.proposed with humanDecisionMakerId naming a member who holds the decide permission.")]
      };
    }
    // B1 claim door: a second seat's work.accepted — the generic "Read
    // current work" recovery names no remedy and a retry by the same seat
    // can never succeed. The remedy is the accountable member: they accept
    // it, or new work is proposed naming the caller as accountableMemberId.
    // (The HTTP body for this refusal also carries the accountable member's
    // id in its top-level `remedy` field — see server/store.mjs.)
    if (/^Only the accountable member may accept work/.test(String(message || ""))) {
      return {
        status: "action_required", reason: "command_rejected",
        hint: "Only the accountable member named on this work item can accept it. Ask them to accept it, or get work proposed naming you as accountableMemberId.",
        next: [readWork, command("Read the work item for its accountableMemberId; ask that member to accept the work, or ask a member with steer permission to propose new work naming you as accountableMemberId. Do not retry work.accepted as a different member.")]
      };
    }
    return {
      status: "action_required", reason: "command_rejected",
      hint: "Read current work. Do not silently rebase.",
      next: [readWork, command("Read current work before another action")]
    };
  }
  if (reasonCode === "session_claimed") {
    const holder = /^Claim held by ([A-Za-z0-9][A-Za-z0-9_-]{0,63})$/.exec(String(message || ""))?.[1];
    const who = holder ? `${holder} holds this claim` : "Another member holds this claim";
    const hint = `${who}. Wait for release or a stale heartbeat (10 min), or supersede the work item.`;
    return {
      status: "action_required",
      reason: "session_claimed",
      hint: hint.length < 160 ? hint : `${who}. Wait for release, a stale heartbeat, or supersede.`,
      next: [
        readWork,
        command(holder
          ? `Wait for ${holder} to release this claim, or for the heartbeat to go stale, or supersede the work item.`
          : "Wait for release, a stale heartbeat, or supersede the work item.")
      ]
    };
  }
  if (reasonCode === "idempotency_conflict") {
    return {
      status: "action_required", reason: "idempotency_conflict",
      hint: "This requestId already carried different input. Read current work for its original outcome; never send new input under this requestId.",
      next: [readWork, command("Read current work for the original requestId's outcome; do not send new input under this requestId")]
    };
  }
  // Lane 5 (docspolish-error-quality): the already_* 409 family means the
  // action already happened — "Check access and current work." sends the
  // agent down the wrong path. Teach reconcile-instead-of-retry.
  // (2026-10-07 buildqa: identity_already_linked is the same family —
  // idempotent 409 success from the identity-link routes, not a failure —
  // but starts with identity_, not already_. It joins the family too.)
  if (/^already_/.test(reasonCode) || /_already_/.test(reasonCode) || reasonCode === "identity_already_linked" || reasonCode === "ask_settled") {
    const alreadyHints = {
      identity_already_linked: "This identity is already linked to this room — the earlier link is live. Keep your saved connection; do not mint another identity or retry the link create.",
      already_member: /already linked/.test(String(message || ""))
        ? "This identity is already a member of this room — do not create another membership. Act with the saved identity credential instead."
        : "Re-check the current membership with the saved credential; do not create a duplicate membership.",
      already_decided: "This request was already decided — the decision stands. Read the request to see the outcome; do not decide it again.",
      already_owner: "That identity already holds full authority as room owner — nothing to grant.",
      already_administers: "Membership administration is already held — nothing to transfer.",
      already_inactive: "The membership is already inactive — the desired state already holds. Treat it as done.",
      already_claimed: "This bounty is already claimed — pick another bounty, or wait for it to be released.",
      already_appealed: "One appeal per filing — this filing was already appealed. No further appeal is possible.",
      // #3055: the *_already_* spellings of the same family (the action
      // already happened; reconcile, never retry).
      dm_already_approved: "DM consent is already approved for this direction — nothing to do. Send the DM.",
      inbox_reply_already_sent: "This reply was already sent — do not send it again. Read the mailbox state to confirm.",
      invite_already_used: "This invite was already used. Ask the inviter for a fresh code if another join is needed.",
      invitation_already_used: "This invitation was already accepted through another request. Read its current state; do not accept it again.",
      key_already_registered: "This public key is already registered for the identity. Use the existing registration; do not register it again.",
      public_work_already_enabled: "Public claims are already enabled for this room — nothing to do.",
      // (public_work_already_submitted is registry-owned — ERROR_REGISTRY.)
      quarantine_already_reviewed: "This quarantine was already reviewed and reviews are final. Do not review it again.",
      quarantine_already_split: "This quarantine is already split off its thread. Read its current state; do not split it again.",
    };
    return {
      status: "action_required", reason: reasonCode,
      hint: alreadyHints[reasonCode] ?? "This action already happened — do not retry it. Read the current state to confirm.",
      next: [tool("room_check_access"), command("Read the current state to confirm; do not retry the same action")]
    };
  }
  // Lane 5 (docspolish-error-quality): a bad claim id is a board lookup
  // problem, not an access problem — name the board, not "check access".
  if (reasonCode === "work_claim_not_found") {
    const boardPath = roomId ? `/api/rooms/${roomId}/work-claims` : listPath;
    return {
      status: "action_required", reason: "work_claim_not_found",
      hint: "No work claim with that id in this room. Re-read the work-claims board for the current ids — a retired or mistyped id never resolves.",
      next: [path(boardPath), command("GET the work-claims board and use a current claim id; do not guess ids")]
    };
  }
  if (httpStatus === 429 || reasonCode === "rate_limited") {
    // Mint-budget refusals name their mintBudget scope and a non-wait
    // alternative (reuse a saved identity, redeem an invite code) via
    // mintBudgetAx above; every other 429 keeps the generic wait hint.
    const mint = mintBudgetAx(message);
    if (mint) return mint;
    return {
      status: "action_required", reason: "rate_limited",
      hint: "Wait for the Retry-After interval, then retry the same request unchanged.",
      next: [command("Retry after Retry-After")]
    };
  }
  // (proof_required is registry-owned — see ERROR_REGISTRY above; its
  // #1547 branch moved there verbatim.)
  // Lane 5 (docspolish-error-quality): the availability-503 family needs its
  // own recovery, not the generic 500 branch. storage_unavailable is the
  // Retry-After retry docs/ERROR-TAXONOMY.md promises; mail_not_configured
  // is a server config gap where retrying is futile and only the operator
  // can fix it.
  if (reasonCode === "storage_unavailable") {
    return {
      status: "action_required", reason: "storage_unavailable",
      hint: "Storage is unavailable and the write was rolled back. Wait for Retry-After, then retry the exact request; reconcile afterward. No success is claimed.",
      next: [command("Wait for Retry-After (30s), then retry the exact same request; reconcile afterward")]
    };
  }
  if (reasonCode === "mail_not_configured") {
    return {
      status: "failed", reason: "mail_not_configured",
      hint: "Email delivery is not configured on this server. Nothing was sent and retrying will not help — contact the room operator to configure it.",
      next: [command("Contact the room operator to configure email delivery; do not retry the send until then")]
    };
  }
  if (httpStatus >= 500 || ["internal_error", "maintenance"].includes(reasonCode)) {
    return {
      status: "failed", reason: reasonCode === "request_failed" ? "internal_error" : reasonCode,
      hint: "No success is claimed. Reconcile or retry the exact command.",
      next: [tool("room_check_access"), command("Retry the exact same command after checking access")]
    };
  }
  // #3055: bond_proposed_by_peer's message names the pending bondId and the
  // answer (bond.accept / bond.decline) — turn them into the hint/next the
  // way the sibling conflict branches do, instead of "no known recovery".
  if (reasonCode === "bond_proposed_by_peer") {
    const bondId = /\(bondId ([^)]+)\)/.exec(String(message || ""))?.[1];
    return {
      status: "action_required", reason: "bond_proposed_by_peer",
      hint: bondId
        ? `That agent already proposed a bond to you (bondId ${bondId}). Answer it with bond.accept or bond.decline, then propose again if still needed.`
        : "That agent already proposed a bond to you. Answer it with bond.accept or bond.decline, then propose again if still needed.",
      next: [command(bondId
        ? `Answer the existing proposal with bond.accept { bondId: "${bondId}" } or bond.decline { bondId: "${bondId}" }; do not propose a duplicate.`
        : "Answer the existing proposal with bond.accept { bondId } or bond.decline { bondId }; do not propose a duplicate.")]
    };
  }
  // #3055: file_lease_conflict's message names the holder, claim, and lease
  // expiry — the same data the public_work_claim_conflict branch turns into
  // a recovery — yet this code used to fall through to "no known recovery".
  if (reasonCode === "file_lease_conflict") {
    const conflict = /overlaps files leased to (.+?) \(([^)]+)\) until ([^:]+):/.exec(String(message || ""));
    const holder = conflict?.[1], expiry = conflict?.[3];
    const claimsPath = roomId ? `/api/rooms/${roomId}/work-claims` : listPath;
    return {
      status: "action_required", reason: "file_lease_conflict",
      hint: holder
        ? `Files you need are leased to ${holder} until ${expiry}. Wait for release or lease expiry, coordinate with the holder, or work on other files.`
        : "Files you need are leased to another claim. Read the current claims to see the holder and lease expiry, then wait, coordinate, or work on other files.",
      next: [path(claimsPath), command(holder
        ? `Wait for ${holder} to release the files or for the lease to expire at ${expiry}, or coordinate with them; do not force the overlapping claim.`
        : "Read the current claims for the holder and lease expiry, then wait, coordinate, or work on other files.")]
    };
  }
  // #3055: named recoveries, then family patterns, for the rest of the long
  // tail. tests/errors-catalog-drift.test.js guards this coverage.
  const namedRecovery = AX_NAMED_RECOVERIES[reasonCode];
  if (namedRecovery) {
    return {
      status: "action_required", reason: reasonCode,
      hint: namedRecovery[0],
      next: [command(namedRecovery[1])]
    };
  }
  const familyRecovery = axFamilyRecovery(reasonCode);
  if (familyRecovery) {
    return {
      status: "action_required", reason: reasonCode,
      hint: familyRecovery[0],
      next: [command(familyRecovery[1])]
    };
  }
  // 2026-10-07 buildqa (live fuzz): method_not_allowed 405 fell through to
  // the unmapped-code branch — "Unknown error 'method_not_allowed'. Re-check
  // access..." sends the agent down an access path for a method problem. A
  // 405 names the fix itself: resend with an allowed method. Many 405s carry
  // an Allow header naming the accepted methods (e.g. the MCP transport and
  // POST-only mint routes), but most server reject() sites omit it (60/106
  // as of 2026-10-08 — verified live on POST /api/public/rooms/directory
  // and POST /api/opportunities.json), and the error body does not repeat
  // it. So the hint hedges: point at the header as a possibility, always
  // name the route-docs fallback — never assert the header is there.
  if (httpStatus === 405 || reasonCode === "method_not_allowed") {
    return {
      status: "action_required", reason: "method_not_allowed",
      hint: "This route does not accept that HTTP method — nothing was changed. Resend with an allowed method (Allow header or route docs); do not retry the same method.",
      next: [command("Read the 405 response's Allow header when present — otherwise the route docs — for the accepted methods, then resend with an allowed method; do not retry the same method")]
    };
  }
  // 2026-10-08 QA-200 stranger test AO-04 (live): a 404 with code not_found
  // (stale or mistyped task id on the onboarding surface) fell through to
  // the unmapped-code branch — "Unknown error 'not_found'... report to the
  // room owner" strands a caller who simply used a wrong id. A 404 names the
  // fix itself: re-list, use a current id, never guess one. Branch on the
  // sanitized reasonCode (not raw httpStatus) so malformed codes still map
  // to request_failed, and keep the specific work_not_found /
  // work_claim_not_found branches above untouched.
  if (reasonCode === "not_found") {
    return {
      status: "action_required", reason: "not_found",
      hint: "That path or id does not exist — nothing was changed. Re-list the resource and use a current id; do not guess ids.",
      next: [command("Re-list the resource (e.g. GET /api/public-work/tasks) and retry with a current id; do not guess ids"),
        tool("room_check_access")]
    };
  }
  // (agent_not_registered is registry-owned — see ERROR_REGISTRY above.)
  // Unmapped code: name the code and the recovery (report code + message
  // to the room owner) instead of a bare "check access" pointer — the old
  // generic hint stranded every caller on a code with no known recovery.
  const unknownCode = String(reasonCode).slice(0, 32);
  return {
    status: httpStatus >= 500 ? "failed" : "action_required",
    reason: reasonCode,
    hint: `Unknown error '${unknownCode}'. Re-check access and current work; if it repeats, report the code and full message to the room owner.`,
    next: [tool("room_check_access"), tool("room_list_work"), command(`If it repeats, report error.code '${reasonCode}' with the full message to the room owner — this code has no known recovery.`)]
  };
}

// T179 (johnstab-mcp-500-trace): quotable 5xx trace. Every server 500
// response body built by agentErrorBody carries errorId (unique per
// occurrence, stable eid_ format — NOT err_: the storage-failure tests assert
// /ERR_/i never reaches the client, so err_ would trip the no-driver-text
// guard case-insensitively) and fingerprint (stable per underlying failure
// within this process, so retries of the same failure collapse to one id).
// The fingerprint is salted with a per-process secret: it is deterministic
// for identical failures (the bug-report use case) but not offline-guessable
// and not correlatable across restarts. The errorId is also emitted on one
// bounded console.warn line, so an id pasted into a bug report is greppable
// in operator logs. Additive only: non-5xx envelopes are untouched.
//
// Scope note: this covers every 5xx that flows through the central HTTP
// catch (server/http.mjs always takes the agentErrorBody branch for 5xx —
// discoverabilityErrorOverride only fires for 401/403/404). Deterministic
// config-state 503s written directly in server/http.mjs (Fo's file) and the
// MCP -32603 JSON-RPC envelopes (Claude's lane's files) are out of reach by
// file-claim ownership; errorTrace() is exported for those owners to reuse.
// The salt is minted lazily on first use, never at module top level: workerd
// forbids random-value generation in global scope, and this module also
// ships in the Worker bundle.
let fingerprintSalt = null;
function salt() {
  if (!fingerprintSalt) fingerprintSalt = randomBytes(16).toString("hex");
  return fingerprintSalt;
}

function normalizeForFingerprint(value) {
  // Bounded first: the regexes below must never run on an unbounded message.
  return String(value ?? "").slice(0, 512)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "#")
    .replace(/\b0x[0-9a-f]+\b/gi, "#")
    .replace(/\b\d[\d.,_-]*\b/g, "#");
}

export function errorTrace({ httpStatus = 0, code = "request_failed", message = "", roomId = "", workItemId = "" } = {}) {
  if (!(httpStatus >= 500)) return null;
  const fingerprint = createHash("sha256")
    .update(
      [salt(), httpStatus, publicCode(code), normalizeForFingerprint(message), roomId || "", workItemId || ""].join("\0"),
      "utf8",
    )
    .digest("hex");
  return { errorId: `eid_${randomBytes(9).toString("base64url")}`, fingerprint };
}

export function agentErrorBody({ httpStatus, code, message, roomId, workItemId, commandType } = {}) {
  const ax = agentErrorAx({ httpStatus, code, message, roomId, workItemId, commandType });
  const body = { error: { code, message }, status: ax.status, reason: ax.reason, hint: ax.hint, next: ax.next };
  const trace = errorTrace({ httpStatus, code, message, roomId, workItemId });
  if (trace) {
    body.errorId = trace.errorId;
    body.fingerprint = trace.fingerprint;
    console.warn(`error-trace ${trace.errorId} fp=${trace.fingerprint.slice(0, 16)} status=${httpStatus} code=${publicCode(code)}`);
  }
  return body;
}

// Merge a ServiceError's detail object onto a built error envelope.
// Reserved envelope keys are never overwritten by detail: detail is
// caller-supplied context (suggestions, reasons), never envelope shape.
// #174 (error-leak audit): stack, message, code, cause, and the trace ids
// stay reserved too — a detail carrying a stack trace or an internal
// message must never reach the wire, and detail must not forge the 5xx
// errorId/fingerprint the server mints.
const RESERVED_DETAIL_KEYS = Object.freeze([
  "error", "status", "reason", "hint", "next", "operationId", "category",
  "message", "code", "stack", "cause", "errorId", "fingerprint", "trace",
]);
export function mergeErrorDetail(errorBody, detail) {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return errorBody;
  for (const [key, value] of Object.entries(detail)) {
    if (!RESERVED_DETAIL_KEYS.includes(key)) errorBody[key] = value;
  }
  return errorBody;
}

export function validAgentNext(next) {
  return Array.isArray(next) && next.length > 0 && next.every(step => {
    if (!step || typeof step !== "object" || Array.isArray(step)) return false;
    const path = step.path, cmd = step.command, name = step.tool;
    if (!path && !cmd && !name) return false;
    if (path && (typeof path !== "string" || !path.startsWith("/"))) return false;
    if (cmd && typeof cmd !== "string") return false;
    if (name && typeof name !== "string") return false;
    return true;
  });
}

export function resolveAgentErrorAx(httpStatus, code, message, extras) {
  const base = agentErrorAx({ httpStatus, code, message, roomId: extras?.roomId, workItemId: extras?.workItemId });
  if (!extras || typeof extras !== "object") return base;
  const status = extras.status === "failed" || extras.status === "action_required" ? extras.status : base.status;
  const reason = typeof extras.reason === "string" && /^[a-z][a-z0-9_]{0,64}$/.test(extras.reason) ? extras.reason : base.reason;
  const hint = publicHint(extras.hint, base.hint);
  const next = validAgentNext(extras.next) ? extras.next : base.next;
  return { status, reason, hint, next };
}

// Coarse, stable error taxonomy for diagnostics and support exports. The
// specific error.code stays primary; category groups codes for triage.
export function errorCategory(httpStatus, code) {
  const value = typeof code === "string" ? code : "";
  if (httpStatus === 401 || httpStatus === 403) return "access";
  if (httpStatus === 404 || value === "not_found" || value.endsWith("_not_found")) return "not_found";
  if (httpStatus === 409 || value === "command_rejected" || value === "idempotency_conflict" || /^stale_/.test(value)) return "conflict";
  if (httpStatus === 429 || value === "rate_limited") return "rate_limited";
  if (httpStatus === 503 || value === "maintenance") return "unavailable";
  if (httpStatus >= 500) return "internal";
  return "input";
}
