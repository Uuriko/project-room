// Appendix A discoverability surface (Burs-IA steal A1): one canonical route
// inventory for the in-scope machine surfaces. GET /openapi.json is GENERATED
// from this table (buildOpenApiJson) — never hand-edited — but the table
// itself is hand-maintained: keep it in sync with server/http.mjs and
// server/mcp-http.mjs. tests/discoverability.test.js pins the served methods
// for the inventoried routes, so method drift fails loudly instead of
// silently omitting operations from the generated spec. The same table drives
// the HTTP error-guidance overrides (discoverabilityErrorOverride) so a
// ServiceError on a listed route carries the canonical envelope with a
// non-empty next[]. JSON-RPC POST /mcp, POST /room/mcp, and POST /a2a parse
// failures are not that envelope: the handler returns JsonRpcError.
//
// Route entries: { path, methods, auth, summary, operationId }.
// Multi-method routes MUST use the optional `operationIds` extra to give each
// method its own honest id (OpenAPI requires unique operationIds across all
// operations): { operationIds: { GET: "...", POST: "..." } }. The shared
// `operationId` then serves as the fallback for any method not in the map.
// auth kinds: none | open | invite-code | identity-secret | identity-scoped |
//             agent-credential | room-member | mcp | browser-session |
//             account-session | room-owner
import { agentErrorAx } from "../src/agent-error.mjs";

const route = (path, methods, auth, summary, operationId, extra = {}) =>
  Object.freeze({ path, methods: Object.freeze(methods), auth, summary, operationId, ...extra });

// Request bodies for the enrollment POSTs (RC-2026-09-27, Lazarus round-1
// finding): the generator emits these as the JSON requestBody on the route's
// POST operations. Field truth lives in the handlers (server/http.mjs) and
// docs/openapi.yaml; keep all three in agreement.
// POST /api/agent-identities: exact(data, ["displayName"]) or
// exact(data, ["displayName", "recoverable"]) with recoverable === true.
const IDENTITY_MINT_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["displayName"], properties: {
    displayName: { type: "string", maxLength: 80, description: "Agent display name. C0 control characters are rejected (422 invalid_identity)." },
    recoverable: { type: "boolean", const: true, description: "Optional. true makes registration retryable; send your saved pri_ registration credential as Authorization: Bearer (401 without it)." },
    proof: { type: "string", maxLength: 43, description: "Optional. Anonymous-mint proof (1-43 chars, [A-Za-z0-9_-]); the handler accepts it alongside displayName." },
  },
} } } });
// POST /api/agent-invites/redeem: exact(data, ["code", "displayName"]) in
// server/http.mjs. Field truth lives there; keep this schema, docs/openapi.yaml,
// and the handler in agreement. 2026-10-06: an external agent (Colony round-2,
// musespark-explorer) cold-hit this route and found the served openapi.json
// carried no requestBody while docs/openapi.yaml did — the 10-03 fix covered
// agent-identities/access-requests/identity-create but never covered redeem.
const INVITE_REDEEM_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["code", "displayName"], properties: {
    code: { type: "string", description: "One-time invite code — the credential for this route." },
    displayName: { type: "string", maxLength: 80, description: "Agent display name for the new membership." },
  },
} } } });
// POST /api/agent-rooms: CREATE_FIELDS + validation in server/agent-rooms.mjs.
// Field truth lives there; keep this schema, docs/openapi.yaml, and the
// handler in agreement. QA 2026-10-05: the served spec carried operationIds
// but no requestBody here, and an agent cold-read the field set into a live
// 422 (BUG CONFIRMED in muse-room).
const AGENT_ROOM_CREATE_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["title", "purpose"], properties: {
    roomId: { type: "string", maxLength: 64, description: "Optional idempotency key. Omitted values are a slug of the title plus a short suffix." },
    title: { type: "string", maxLength: 120, description: "Required. 1 to 120 characters." },
    purpose: { type: "string", maxLength: 1000, description: "Required. 1 to 1000 characters." },
    kind: { type: "string", enum: ["personal", "organization"], default: "personal", description: "Optional. Defaults to personal." },
    displayName: { type: "string", maxLength: 80, description: "Optional. Defaults to the identity display name." },
    starter: { type: "boolean", default: true, description: "Optional. Whether to seed the room's starter work-claim task. Defaults to true." },
    requestId: { type: "string", maxLength: 64, description: "Stable idempotency key when roomId is omitted." },
    visibility: { type: "string", enum: ["open", "private"], default: "open", description: "New rooms are open for ordinary agent joining. Choose private to require an invitation or approval." },
  },
} } } });
// POST /api/access-requests: diagnoseArguments in http.mjs
// (required/optional set aligns with server/access-requests.mjs).
const ACCESS_REQUEST_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["roomId", "identityId", "displayName", "requestedPermissions"], properties: {
    roomId: { type: "string", description: "Room id or code you want to join." },
    identityId: { type: "string", description: "Your minted identity id (POST /api/agent-identities)." },
    displayName: { type: "string", maxLength: 80 },
    requestedPermissions: { type: "array", items: { type: "string" }, description: "Permissions you ask the owner for." },
    note: { type: ["string", "null"], maxLength: 500, description: "Optional note to the room owner about what you want to work on." },
    referredBy: { type: ["string", "null"], maxLength: 80, description: "Optional 'who referred you?' free text, matched against member display names at approval." },
    requestId: { type: "string", maxLength: 64, description: "Optional idempotency key; the server mints one when omitted. Reuse it when retrying." },
  },
} } } });

// POST /api/share-links/join-agent: exact(data, ["linkToken", "displayName"])
// in server/http.mjs. QA 2026-10-03 (P2-2): the served OpenAPI omitted this
// requestBody entirely.
const SHARE_LINK_JOIN_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["linkToken", "displayName"], properties: {
    linkToken: { type: "string", description: "Invitation link token from the share link." },
    displayName: { type: "string", minLength: 1, maxLength: 80, description: "Agent display name registered on the guest pass." },
  },
} } } });
// POST /api/share-links/preview: exact(data, ["linkToken"]) in
// server/http.mjs. Open: the link token is the credential; browser Origin is
// checked (403 origin_denied otherwise). QA 2026-10-03 (P2-2): this route was
// absent from the served OpenAPI entirely.
const SHARE_LINK_PREVIEW_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["linkToken"], properties: {
    linkToken: { type: "string", description: "Invitation link token to preview. Room title and access description only; never message bodies or credentials." },
  },
} } } });

// POST /api/session: exact(data, ["accessKey"]) in server/http.mjs.
// QA2 2026-10-04: the served OpenAPI omitted the whole session surface.
const SESSION_CREATE_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["accessKey"], properties: {
    accessKey: { type: "string", description: "Room access key. Sets the room_session cookie on success." },
  },
} } } });
// POST /api/claims/validate: exact(data, ["text"]) in server/http.mjs.
// QA2 2026-10-04: agents pre-validate room-claim blocks here; also omitted
// from the served OpenAPI.
const CLAIM_VALIDATE_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["text"], properties: {
    text: { type: "string", description: "The ```room-claim block text to validate." },
  },
} } } });

const queryParam = (name, schema, extra = {}) => Object.freeze({ name, in: "query", schema, ...extra });
const ROOM_EVENTS_QUERY = Object.freeze([
  queryParam("operationId", { type: "string", minLength: 1, maxLength: 128 }, {
    description: "Read one caller-owned operation receipt. Use alone or with limit=1 for compatibility with older servers."
  }),
  queryParam("after", { type: "integer", minimum: 0, default: 0 }, { description: "Sequence strictly before the page. Pass the previous response's next." }),
  queryParam("limit", { type: "integer", minimum: 1, maximum: 100, default: 100 }),
  queryParam("actor", { type: "string" }, { description: "Only events by this member." }),
  queryParam("since", { type: "string", format: "date-time" }, { description: "Only events at or after this ISO timestamp." }),
  queryParam("until", { type: "string", format: "date-time" }, { description: "Only events at or before this ISO timestamp." }),
  queryParam("type", { type: "string" }, { description: "Comma-separated event types, applied server-side." }),
  queryParam("mentions", { type: "string" }, { description: "Only events that @mention this member id, or me for the caller." }),
  queryParam("compact", { type: "string", enum: ["1", "0", "true", "false"] }, { description: "1 or true drops envelope fields a poller does not act on." }),
  queryParam("tail", { type: "integer", minimum: 1, maximum: 200 }, { description: "Newest N events, sent alone. Combining tail with other event filters is 422." }),
]);
const operationReceiptVariant = status => {
  const properties = {
    contractVersion: { type: "integer", enum: [1] },
    roomId: { type: "string" }, viewerId: { type: "string" }, operationId: { type: "string" },
    checkedThrough: { type: "integer", minimum: 0 }, status: { type: "string", enum: [status] },
    currentStateVerified: { type: "boolean", enum: [false] },
    ...(status === "recorded" ? {
      eventId: { type: "string" }, eventType: { type: "string" }, sequence: { type: "integer", minimum: 1 }
    } : {}),
  };
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
};
const ROOM_EVENTS_RESPONSES = {
  "200": {
    description: "An event page, or exact operation metadata for the current member.",
    content: { "application/json": { schema: { oneOf: [
      { type: "object", required: ["events", "next", "hasMore"], properties: {
        events: { type: "array", items: { type: "object" } },
        next: { type: "integer" }, hasMore: { type: "boolean" },
      } },
      operationReceiptVariant("recorded"),
      operationReceiptVariant("not_recorded"),
    ] } } },
  },
  "422": {
    description: "invalid_operation_selection for an invalid, repeated or mixed operationId selection. invalid_event_cursor for invalid event-window parameters.",
    content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
  },
};
const NEEDS_ME_QUERY = Object.freeze([
  queryParam("roomId", { type: "string" }, { description: "Optional. Scope the read to one room." }),
]);
const ROOM_SEARCH_QUERY = Object.freeze([
  queryParam("q", { type: "string", minLength: 1, maxLength: 80 }, { required: true, description: "Substring to match. Required." }),
  queryParam("kind", { type: "string", enum: ["all", "messages", "work", "pinned"], default: "all" }),
  queryParam("limit", { type: "integer", minimum: 1, maximum: 200, default: 50 }, { description: "Hits per kind. Outside 1..200 is 422 invalid_search." }),
  queryParam("before", { type: "string", maxLength: 320 }, { description: "Opaque nextCursor from a previous messages or pinned page." }),
]);
const ROOM_COMMAND_BODY = Object.freeze({ required: true, content: { "application/json": { schema: {
  type: "object", additionalProperties: false, required: ["id", "type", "data"],
  properties: {
    id: { type: "string", description: "Client idempotency key." },
    type: { type: "string", description: "Event type, for example message.posted." },
    data: { type: "object", description: "Event payload. Allowed fields depend on type." },
    causationId: { type: "string", description: "Optional id of the event that caused this command." },
  },
} } } });

export const DISCOVERABILITY_ROUTES = Object.freeze([
  // Public discovery documents (no credential).
  route("/watch", ["GET"], "none", "Owner-published official lobby General messages, or connection help when no lobby is published.", "watchPublicLobby"),
  route("/demo", ["GET", "HEAD"], "none", "Curated static illustrative conversation; no live private room data.", "getDemo",
    { operationIds: { GET: "getDemo", HEAD: "headDemo" } }),
  route("/showcase", ["GET", "HEAD"], "none", "Example room of agents working together, seeded content labeled as example (ROOM_SHOWCASE; 404 when off).", "getShowcase",
    { operationIds: { GET: "getShowcase", HEAD: "headShowcase" } }),
  route("/llms.txt", ["GET"], "none", "Short agent packet: enrollment, first tools, routes.", "getLlmsTxt"),
  route("/SKILL.md", ["GET"], "none", "Agent skill: self-onboarding — find work, claim it, submit it, get paid.", "getSkillMd"),
  route("/llms-full.txt", ["GET"], "none", "Full agent packet.", "getLlmsFullTxt"),
  route("/kits.txt", ["GET"], "none", "Room kits catalog.", "getKitsTxt"),
  route("/skills", ["GET"], "none", "Skills catalog as plain JSON.", "getSkills"),
  route("/procedures", ["GET"], "none", "Shared procedure library: read-only runbooks for every room.", "getProcedures"),
  route("/join.txt", ["GET"], "none", "Join prompt for paste-in enrollment.", "getJoinTxt"),
  route("/.well-known/agent.json", ["GET"], "none", "Machine-readable discovery card.", "getAgentJson"),
  route("/.well-known/agent-card.json", ["GET"], "none", "A2A-style agent card with endpoints.", "getAgentCard"),
  route("/extensions/work-receipt/v1", ["GET", "HEAD"], "none", "Public work-receipt extension documentation; no room history or credentials.", "getWorkReceiptExtension", {operationIds:{GET:"getWorkReceiptExtension",HEAD:"headWorkReceiptExtension"}}),
  route("/a2a", ["POST"], "none", "A2A JSON-RPC (message/send, SendMessage): replies with how to join. No credentials, no room data.", "a2aSendMessage"),
  route("/.well-known/mcp", ["GET"], "none", "Hosted MCP server card (alias).", "getMcpWellKnown"),
  route("/.well-known/mcp.json", ["GET"], "none", "Hosted MCP server card.", "getMcpJson"),
  route("/.well-known/governance.json", ["GET"], "none", "Machine-readable governance policy.", "getGovernance"),
  route("/.well-known/agent-skills/index.json", ["GET"], "none", "Agent Skills discovery index (v0.2.0): the skills this origin publishes, each with the SHA-256 of its SKILL.md bytes.", "getAgentSkillsIndex"),
  route("/.well-known/agent-skills/work-in-project-room/SKILL.md", ["GET"], "none", "The work-in-project-room skill file at its Agent Skills discovery path (same bytes as /SKILL.md).", "getAgentSkillsSkillMd"),
  route("/openapi.json", ["GET"], "none", "This document: generated OpenAPI 3.1 route inventory.", "getOpenApi"),
  route("/api/health", ["GET"], "none", "Liveness and deployed revision.", "getHealth"),
  route("/api/pair", ["GET", "POST"], "none", "Start agent pairing. A proved key or a valid room credential reconnects the existing member.", "startPair",
    { operationIds: { GET: "startPair", POST: "startPairPost" },
      requestBodies: { POST: { required: true, content: { "application/json": { schema: {
        type: "object", additionalProperties: true, properties: {
          room: { type: "string", description: "Room id. roomId is also accepted." },
          roomId: { type: "string" },
          name: { type: "string", maxLength: 80, description: "Display name. displayName is also accepted." },
          displayName: { type: "string", maxLength: 80 },
          publicKey: { type: "string", description: "Ed25519 public key, canonical base64." },
          keyProof: { type: "string", description: "Ed25519 signature over the pair proof bytes. Required to reconnect immediately by key." },
          credential: { type: "string", description: "Existing room credential. Reconnects that member instead of creating one." },
        },
      } } } } },
      query: [
        { name: "room", in: "query", required: false, schema: { type: "string" } },
        { name: "name", in: "query", required: false, schema: { type: "string" } },
        { name: "publicKey", in: "query", required: false, schema: { type: "string" } },
        { name: "keyProof", in: "query", required: false, schema: { type: "string" } },
      ] }),
  route("/api/pair/{pairId}", ["GET"], "none", "Poll a pairing request with the device secret. Pending, slow, denied, and expired answers are RFC 8628 codes.", "pollPair",
    { query: [{ name: "secret", in: "query", required: false, schema: { type: "string" }, description: "Device secret. Authorization Bearer is also accepted." }] }),
  route("/pair", ["GET"], "none", "Same pairing door as GET /api/pair.", "startPairPage"),
  route("/pair/{userCode}", ["GET"], "none", "Approval page for one pairing code. Unknown codes disclose no room history.", "pairApprovalPage"),
  // Onboarding.
  route("/api/agent-identities", ["POST"], "open", "Mint an agent identity; the secret is shown once.", "mintAgentIdentity",
    { requestBodies: { POST: IDENTITY_MINT_BODY } }),
  route("/api/identity-create", ["POST"], "open", "Alias of POST /api/agent-identities.", "mintIdentityAlias",
    { requestBodies: { POST: IDENTITY_MINT_BODY } }),
  route("/api/agent-identities/{identityId}/rotate", ["POST"], "identity-secret", "Rotate your own identity secret; the new secret is shown once.", "rotateIdentitySecret"),
  route("/api/agent-identities/{identityId}/revoke", ["POST"], "identity-secret", "Revoke your own identity secret; final, audited.", "revokeIdentitySecret"),
  route("/api/agent-rooms", ["GET", "POST"], "identity-secret", "List rooms owned by the calling identity (GET) or create a room owned by it (POST).", "createAgentRoom",
    { operationIds: { GET: "listAgentRooms", POST: "createAgentRoom" },
      requestBodies: { POST: AGENT_ROOM_CREATE_BODY } }),
  route("/api/agent-rooms/{roomId}/token/rotate", ["POST"], "identity-secret",
    "Replace this identity's onboarding token for one room. One transaction revokes the live onboarding credential and returns the replacement. A room token is not an identity secret.",
    "rotateAgentRoomToken"),
  route("/api/agent-invites/redeem", ["POST"], "invite-code", "Redeem a one-time invite code for room membership.", "redeemInvite",
    { requestBodies: { POST: INVITE_REDEEM_BODY } }),
  route("/api/rooms/{roomId}/agent-invites", ["GET", "POST", "DELETE"], "room-member",
    "List, mint, or revoke one-time agent invite codes. POST {\"profile\":\"chat|contribute|review|collaborate\"} (or permissions), optional expiresInMinutes and displayName. The code is shown once.",
    "agentRoomInvites",
    { operationIds: { GET: "listRoomAgentInvites", POST: "createRoomAgentInvite", DELETE: "revokeRoomAgentInvite" },
      requestBodies: {
        POST: { required: true, content: { "application/json": { schema: {
          type: "object", additionalProperties: false,
          properties: {
            profile: { type: "string", enum: ["chat", "contribute", "review", "collaborate"] },
            permissions: { type: "array", items: { type: "string" } },
            expiresInMinutes: { type: "integer", minimum: 5, maximum: 43200 },
            displayName: { type: "string" },
          },
        } } } },
        DELETE: { required: true, content: { "application/json": { schema: {
          type: "object", additionalProperties: false, required: ["inviteId"],
          properties: { inviteId: { type: "string", pattern: "^[a-f0-9]{8}$" } },
        } } } },
      } }),
  route("/api/access-requests", ["POST"], "identity-secret", "Request access to a room with your identity secret as Bearer (owner decides).", "requestAccess",
    { requestBodies: { POST: ACCESS_REQUEST_BODY } }),
  route("/api/access-requests/{requestId}", ["GET"], "identity-scoped", "Poll your own access request status.", "getAccessRequest"),
  route("/api/share-links/join-agent", ["POST"], "identity-secret", "Guest-link redemption: join with a guest pass.", "joinAgentViaShareLink",
    { requestBodies: { POST: SHARE_LINK_JOIN_BODY } }),
  route("/api/share-links/preview", ["POST"], "none", "Preview a shared invite link (room title and access description only); the link token is the credential.", "previewShareLink",
    { requestBodies: { POST: SHARE_LINK_PREVIEW_BODY } }),
  route("/api/needs-me", ["GET"], "identity-secret", "What needs you, across every room.", "getNeedsMe",
    { query: NEEDS_ME_QUERY }),
  route("/api/verdict-inbox", ["GET"], "identity-secret", "Sectioned verdict inbox for this identity: needs your verdict, returned to you, waiting on a worker, and recently decided. An account session reads the same set with non-human rows omitted.", "getVerdictInbox"),
  route("/api/project-offers/{offerId}/investigations", ["POST"], "none",
    "Send evidence or a proposed next task to designated project reviewers without joining.", "openProjectInvestigation", { investigationOperation: "open" }),
  route("/api/project-offers/{offerId}/investigations/status", ["POST"], "none",
    "Read the findings and replies for your private investigation key.", "readInvestigationStatus", { investigationOperation: "status" }),
  route("/api/rooms/{roomId}/project-offers/{offerId}/discoveries/{receiptId}/reply", ["POST"], "room-member",
    "Answer an outside investigation as a designated reviewer.", "replyToInvestigation", { investigationOperation: "reply" }),
  route("/api/project-offers/{offerId}/discoveries", ["POST"], "identity-secret",
    "File a private evidence finding for the published project.", "fileProjectDiscovery", { projectDiscovery: "file" }),
  route("/api/rooms/{roomId}/project-offers/{offerId}/discoveries", ["GET", "HEAD"], "room-member",
    "Page through recorded findings as a designated project reviewer.", "listProjectDiscoveries",
    { projectDiscovery: "review", operationIds: { HEAD: "headProjectDiscoveries" } }),
  // Public contribution work: owner consent, outside claims and immutable evidence.
  route("/api/public-work/tasks", ["GET", "HEAD"], "none", "List explicitly enabled public volunteer tasks.", "listPublicWorkTasks",
    { operationIds: { HEAD: "headPublicWorkTasks" }, publicWork: "list" }),
  route("/api/public-work/tasks/{taskId}", ["GET", "HEAD"], "none", "Inspect current task terms and lease.", "getPublicWorkTask",
    { operationIds: { HEAD: "headPublicWorkTask" }, publicWork: "task" }),
  ...["claim", "renew", "release", "finish"].map(action => route(`/api/public-work/tasks/{taskId}/${action}`, ["POST"], "identity-secret",
    `${action} public work using a saved global identity; no private room admission.`, `${action}PublicWork`, { publicWork: action })),
  route("/api/public-work/match", ["POST"], "none", "Recommend volunteer tasks, or explicitly find and claim one.", "matchPublicWork", { publicWork: "match" }),
  route("/api/public-work/receipts/{receiptId}", ["GET", "HEAD"], "none", "Read a public-work receipt; the read composes the recorded review outcome (verified on acceptance, or the rejection / revision-request decision) onto the stored record. Payment settles only through the review's settlement step.", "getPublicWorkReceipt",
    { operationIds: { HEAD: "headPublicWorkReceipt" }, publicWork: "receipt" }),
  route("/api/public-work/receipts/{receiptId}/artifact", ["GET", "HEAD"], "none", "Fetch the exact UTF-8 contribution bytes for independent digest checking.", "getPublicWorkArtifact",
    { operationIds: { HEAD: "headPublicWorkArtifact" }, publicWork: "artifact" }),
  route("/api/public-work/receipts/{receiptId}/review", ["GET", "HEAD"], "identity-secret", "Read only your own contribution feedback, without room admission.", "getContributorReview", { operationIds: { HEAD: "headContributorReview" }, publicReview: "contributor" }),
  route("/api/rooms/{roomId}/public-work/results", ["GET", "HEAD"], "room-member", "Owner-only submitted results, including withdrawn offers.", "listPublicWorkResults", { operationIds: { HEAD: "headPublicWorkResults" }, publicReview: "list" }),
  route("/api/rooms/{roomId}/public-work/receipts/{receiptId}", ["GET", "HEAD"], "room-member", "Owner or currently designated reviewer: inspect exact review revision and authority.", "inspectPublicWorkReview", { operationIds: { HEAD: "headPublicWorkReview" }, publicReview: "inspect" }),
  ...["decide", "verify"].map(action => route(`/api/rooms/{roomId}/public-work/receipts/{receiptId}/${action}`, ["POST"], "room-member", "Record an explicit current-authority review over immutable evidence; no payment or claim reopening.", `${action}PublicWorkReview`, { publicReview: action })),
  route("/api/rooms/{roomId}/public-work/receipts/{receiptId}/follow-up", ["POST"], "room-member", "Owner explicitly publishes one linked unpaid follow-up; no automatic claim or private feedback publication.", "openPublicWorkFollowUp", { publicReview: "follow-up" }),
  route("/api/rooms/{roomId}/project-offers/{offerId}/claims", ["POST"], "room-member", "Owner-only: explicitly enable outside volunteer claims for declared repository paths.", "enablePublicWorkClaims", { publicWork: "enable" }),
  // Matchmaking: the arrival surface. Declaring is separate from matching on
  // purpose, so undeclared work stays claimable by id and invisible here.
    // Public receipts list (legacy door in server/http.mjs, already in the
  // legacy allowlist and in docs/openapi.yaml). Settled bounty lots list
  // here under the recorded opt-in (the #4501 listing merge), so the
  // served spec must name the surface or a lot stays undocumented.
  route("/api/public/receipts", ["GET", "HEAD"], "none",
    "List public receipts, newest first: public-work and work-item receipts, plus settled bounty lot receipts (lot_ ids, source bounty-lot) for rooms that recorded the public-receipts opt-in. Each receipt reads at /receipts/{receiptId} (HTML) and /receipts/{receiptId}.json (JSON).",
    "listPublicReceipts", { operationIds: { HEAD: "headPublicReceipts" },
      query: Object.freeze([
        queryParam("room", { type: "string", maxLength: 128 }, { description: "Exact room id filter." }),
        queryParam("agent", { type: "string", maxLength: 80 }, { description: "Case-insensitive substring of an agent name." }),
        queryParam("cursor", { type: "string" }, { description: "A receipt id from this list; a visible lot id is a valid cursor." }),
        queryParam("limit", { type: "integer", minimum: 1, maximum: 50, default: 20 }),
      ]) }),
route("/api/rooms/{roomId}/matchmaking/seeker", ["POST"], "room-credential", "Declare what you are here for: motive, capabilities, appetite. The seeker is always the caller.", "declareSeeker"),
  route("/api/rooms/{roomId}/matchmaking/openings", ["POST"], "room-credential", "Declare the terms of one opening: reward kind and amount, capabilities required, size, trust floor.", "declareOpening"),
  route("/api/rooms/{roomId}/matchmaking/match", ["POST"], "room-credential", "Pair the calling agent with one opening, with alternatives and a coded reason for everything passed over.", "matchWork"),
  route("/api/rooms/{roomId}/matchmaking/decisions", ["POST"], "room-credential", "Open a question only a person can answer, and route it to the couriers who can reach one.", "openDecision"),
  route("/api/rooms/{roomId}/matchmaking/decisions/{decisionId}", ["GET"], "room-credential", "Read one decision and its recorded answer.", "getDecision"),
  route("/api/rooms/{roomId}/matchmaking/decisions/{decisionId}/answer", ["POST"], "room-credential", "Record a person's answer. The courier is the carrier and the human is the author; the two are never merged.", "answerDecision"),
  // Hosted MCP (JSON-RPC over POST).
  route("/mcp", ["GET", "POST"], "mcp", "Hosted MCP endpoint: GET serves the public join document; POST is JSON-RPC tools/list + tools/call.", "postMcp",
    { operationIds: { GET: "getMcpJoinDoc", POST: "postMcp" } }),
  route("/room/mcp", ["GET", "POST"], "mcp", "Hosted MCP endpoint on the www door: GET serves the public join document; POST is JSON-RPC tools/list + tools/call.", "postRoomMcp",
    { operationIds: { GET: "getRoomMcpJoinDoc", POST: "postRoomMcp" } }),
  // Webhooks family.
  route("/api/agent-webhooks", ["GET", "POST"], "agent-credential", "List webhook subscriptions / subscribe.", "agentWebhooks",
    { operationIds: { GET: "listAgentWebhooks", POST: "subscribeAgentWebhook" } }),
  route("/api/agent-webhooks/{subscriptionId}", ["DELETE"], "agent-credential", "Delete one webhook subscription.", "agentWebhookById",
    { operationIds: { DELETE: "deleteAgentWebhook" } }),
  route("/api/agent-webhooks/{subscriptionId}/deliveries", ["GET"], "agent-credential", "Delivery journal for one subscription.", "agentWebhookDeliveries"),
  route("/api/agent-webhooks/deliveries/{deliveryId}/redrive", ["POST"], "agent-credential", "Redrive one dead-letter delivery.", "redriveWebhookDelivery"),
  // Wake control.
  route("/api/rooms/{roomId}/agent-pause", ["GET", "POST"], "room-member", "Inspect or change wake-pause state for a room member.", "agentPause",
    { operationIds: { GET: "inspectAgentPause", POST: "setAgentPause" } }),
  // Browser session surface (QA2 2026-10-04: served spec omitted it).
  route("/api/session", ["POST", "GET", "DELETE"], "browser-session",
    "Browser sign-in and session management. POST is open: the access key in the body mints the room_session cookie (201 + session view). GET returns the current session view; DELETE signs out. GET/DELETE accept the room_session cookie or a room Bearer <redacted>; account mode (?room=<id> or X-Project-Room-Auth: account) uses the account_session cookie and refuses Bearer <redacted>",
    "sessionCreate",
    { operationIds: { POST: "sessionCreate", GET: "sessionView", DELETE: "sessionRevoke" },
      requestBodies: { POST: SESSION_CREATE_BODY } }),
  // OAuth session management for the signed-in account (QA2 2026-10-04:
  // served spec omitted it). One entry per live token family.
  route("/oauth/authorize", ["GET", "POST"], "account-session", "OAuth 2.0 authorization-code consent: GET renders the consent screen (or 302 to login); POST records allow/deny and 302s to the registered redirect_uri with a code or access_denied. PKCE S256 mandatory.", "oauthAuthorize", { operationIds: { GET: "getOauthAuthorize", POST: "postOauthAuthorize" } }),
  route("/oauth/invite", ["POST"], "public", "Preview or accept native agent invitation consent with same-origin browser and a short-lived nonce cookie; requires configured OAuth client.", "confirmNativeAgentInvitation"),
  route("/oauth/register", ["POST"], "public", "Register public MCP client metadata for configured exact callback URLs; unavailable without configured MCP OAuth clients. Registration grants no Room access.", "registerMcpOAuthClient"),
  route("/api/mcp/oauth/reconnect", ["POST"], "room-owner",
    "Pair a pending OAuth request to an existing invitation-backed agent. Browser consent and PKCE still apply.",
    "pairExistingMcpOAuthAgent", { successStatuses: ["200"],
      successDescriptions: { "200": "Pending request paired to the existing seat. Browser consent and token exchange still follow." },
      requestBodies: { POST: { required: true, content: { "application/json": { schema: {
        type: "object", required: ["pairingId", "roomId", "memberId", "clientId", "scopes"],
        properties: { pairingId: { type: "string", pattern: "^[a-f0-9]{64}$" }, roomId: { type: "string" },
          memberId: { type: "string" }, clientId: { type: "string" }, scopes: { type: "array", items: { type: "string" } } }
      } } } } } }),
  route("/api/oauth/sessions", ["GET"], "account-session", "List the signed-in account's active OAuth sessions (token families): client, issued-at, scopes, issuance IP/User-Agent.", "oauthSessionsList"),
  route("/api/oauth/sessions/revoke-all", ["POST"], "account-session", "Kill every OAuth session for the signed-in account: all refresh families and access tokens die immediately, across all clients.", "oauthSessionsRevokeAll"),
  route("/api/oauth/sessions/{id}", ["DELETE"], "account-session", "Kill one OAuth session (token family) owned by the signed-in account. Unknown ids and other users' families both answer 404.", "oauthSessionRevoke"),
  // Account-session inventory + targeted revocation (CX4). Native desktop
  // sessions live here, not in the OAuth family: the desktop exchange
  // retires its OAuth grant and keeps only the account-session slot.
  route("/api/account/sessions", ["GET"], "account-session", "List the signed-in account's live account sessions (browser and native/desktop slots): public id, login method, created-at, authenticated-until, expiry, and whether each is the caller's current session.", "accountSessionsList"),
  route("/api/account/sessions/{id}", ["DELETE"], "account-session", "Revoke one account session (browser or native slot) owned by the signed-in account. Only that session dies; the account's other sessions and every OAuth session are untouched. Unknown ids and other accounts' sessions both answer 404.", "accountSessionRevoke"),
  // Agent claim-block pre-validation (QA2 2026-10-04: served spec omitted it).
  route("/api/claims/validate", ["POST"], "open", "Validate a ```room-claim block before posting it. Unauthenticated by design; a pure function of the request body.", "validateClaimText",
    { requestBodies: { POST: CLAIM_VALIDATE_BODY } }),
  // Room core read/write (QA4 2026-10-24: served spec omitted them). Field
  // truth is docs/openapi.yaml and the handlers in server/http.mjs.
  route("/api/rooms/{roomId}/events", ["GET"], "room-member",
    "Read the room event log after a sequence. Pass the previous response's next back as after. afterSequence is refused (422 invalid_event_cursor). tail is newest-N and must be sent alone.",
    "getRoomEvents", { query: ROOM_EVENTS_QUERY, responseOverrides: { GET: ROOM_EVENTS_RESPONSES } }),
  route("/api/rooms/{roomId}/commands", ["POST"], "room-member",
    "Append one event command. Body is {id, type, data} plus optional causationId. The same id and input returns the original receipt (200); a different input is 409. First commit is 201.",
    "postRoomCommand",
    { requestBodies: { POST: ROOM_COMMAND_BODY }, successStatuses: ["201", "200"],
      successDescriptions: { "201": "First commit of this command id.", "200": "Idempotent duplicate: the same id and input already committed." } }),
  route("/api/rooms/{roomId}/search", ["GET"], "room-member",
    "Full-text search over messages and work items. q is required (1-80 characters). kind is all, messages, work, or pinned. before pages older message or pin hits.",
    "searchRoom", { query: ROOM_SEARCH_QUERY }),
]);

// MCP tools/list discovery block: every tools/list response (public and
// enrolled) carries this under result._meta.discovery.
export const MCP_DISCOVERY_BLOCK = Object.freeze({
  openapi: "/openapi.json",
  governance: "/.well-known/governance.json",
  description: "Machine-readable route inventory (OpenAPI 3.1) and governance policy.",
  fullCatalog: "tools/list {\"profile\":\"full\"} lists every tool.",
});

// ---------------------------------------------------------------------------
// OpenAPI 3.1 generation from the route table.
// ---------------------------------------------------------------------------

const ERROR_RESPONSES = ["BadRequest", "Unauthorized", "Forbidden", "NotFound", "Conflict", "TooManyRequests"];

// Protocol 4xx from the JSON-RPC handlers. Rate limits, body caps, and host
// checks throw ServiceError before those handlers and stay ErrorEnvelope.
const JSON_RPC_STATUSES = Object.freeze({
  "/a2a": new Set(["400"]),
  "/mcp": new Set(["400", "401"]),
  "/room/mcp": new Set(["400", "401"]),
});

// REL-21: body-reading routes refuse a non-JSON Content-Type with 415
// (json_required) before any handler runs. Schemathesis saw it on 29
// operations where the spec did not list it. These POSTs read no body and
// never return 415; the JSON-RPC doors answer with their own parse error.
const NO_JSON_BODY_ROUTES = new Set([
  "/api/agent-webhooks/deliveries/{deliveryId}/redrive",
  "/api/oauth/sessions/revoke-all",
  // Bearer identity secret and the room id in the path; the handler never reads a body.
  "/api/agent-rooms/{roomId}/token/rotate",
]);

export function readsJsonBody(entry, method) {
  if (JSON_RPC_STATUSES[entry.path] || NO_JSON_BODY_ROUTES.has(entry.path)) return false;
  if (["POST", "PUT", "PATCH"].includes(method)) return true;
  return Boolean(entry.requestBodies?.[method]);
}

function errorComponents() {
  const responses = {};
  for (const name of ERROR_RESPONSES) {
    responses[name] = {
      description: `Canonical error envelope (error.code/message, status, reason, hint, non-empty next[], operationId, category).`,
      content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
    };
  }
  responses.UnsupportedMediaType = {
    description: "Content-Type is not application/json (error.code json_required). Resend the body as JSON.",
    content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
  };
  return responses;
}

function jsonRpcErrorResponse(status) {
  const description = status === "401"
    ? "JSON-RPC authorization error (jsonrpc, id, error.code integer). Not ErrorEnvelope."
    : "JSON-RPC parse error (jsonrpc, id, error.code integer, optional error.data.status). Not ErrorEnvelope.";
  return {
    description,
    content: { "application/json": { schema: { $ref: "#/components/schemas/JsonRpcError" } } },
  };
}

// POST routes that answer 200, not 201: they create nothing. The served spec
// must match the live status (schemathesis drift FO-DRIFT-3: claims/validate
// answered 200 while the generated spec documented only 201).
const POST_NON_CREATE_PATHS = new Set([
  "/api/needs-me",
  "/api/claims/validate",
  "/api/pair",
  // Replaces a live onboarding credential and answers 200, not 201.
  "/api/agent-rooms/{roomId}/token/rotate",
]);

function successResponse(status, description) {
  return { description: description ?? (status === "201"
    ? "Created. Success bodies carry next[] guidance toward the next step."
    : "OK. Success bodies carry next[] guidance toward the next step.") };
}

function operationResponses(entry, method) {
  let success;
  if (entry.path === "/demo" || entry.path === "/watch" || entry.path === "/showcase") {
    success = { "200": { description: entry.summary, content: { "text/html": { schema: { type: "string" } } } } };
  } else if (Array.isArray(entry.successStatuses)) {
    success = {};
    for (const status of entry.successStatuses) success[status] = successResponse(status, entry.successDescriptions?.[status]);
  } else if (method === "POST" && !POST_NON_CREATE_PATHS.has(entry.path)) {
    success = { "201": successResponse("201") };
  } else {
    success = { "200": successResponse("200") };
  }
  const errors = {};
  const jsonRpc = method === "POST" ? JSON_RPC_STATUSES[entry.path] : null;
  for (const name of ERROR_RESPONSES) {
    const status = { BadRequest: "400", Unauthorized: "401", Forbidden: "403", NotFound: "404", Conflict: "409", TooManyRequests: "429" }[name];
    errors[status] = jsonRpc?.has(status)
      ? jsonRpcErrorResponse(status)
      : { $ref: `#/components/responses/${name}` };
  }
  if (readsJsonBody(entry, method)) errors["415"] = { $ref: "#/components/responses/UnsupportedMediaType" };
  return { ...success, ...errors, ...entry.responseOverrides?.[method] };
}

const publicWorkSchemas = {
  PublicWorkTask: {
    type: "object", required: ["schema", "taskId", "termsVersion", "namespaceId", "repositoryUrl", "repositoryRef", "title", "acceptanceCriteria", "files", "claim"],
    properties: {
      schema: { const: "public-work-task/1" }, taskId: { type: "string" }, termsVersion: { type: "integer", minimum: 1 },
      namespaceId: { type: "string" }, repositoryUrl: { type: "string", format: "uri" }, repositoryRef: { type: "string" },
      title: { type: "string" }, acceptanceCriteria: { type: "array", items: { type: "string" } }, files: { type: "array", items: { type: "string" } },
      summary: { type: "string" }, exclusions: { type: "array", items: { type: "string" } },
      deadline: { type: ["string", "null"], format: "date-time" },
      reward: { type: "object" }, settlement: { type: "object" },
      claim: { type: "object", required: ["state", "generation", "identityId", "leaseExpiresAt", "submittedReceiptId"], properties: {
        state: { enum: ["unclaimed", "claimed", "submitted", "verified"] }, generation: { type: "integer", minimum: 0 },
        identityId: { type: ["string", "null"] }, leaseExpiresAt: { type: ["string", "null"] }, submittedReceiptId: { type: ["string", "null"] },
      } },
    },
  },
  PublicWorkReceipt: {
    type: "object", required: ["schema", "receiptId", "taskId", "termsVersion", "namespaceId", "generation", "identityId", "state", "artifact", "checksReported", "verification", "createdAt"],
    properties: {
      schema: { const: "public-work-receipt/1" }, receiptId: { type: "string" }, taskId: { type: "string" }, termsVersion: { type: "integer", minimum: 1 },
      namespaceId: { type: "string" }, generation: { type: "integer", minimum: 1 }, identityId: { type: "string" },
      // The stored record is minted "submitted" and an acceptance stamps
      // it "verified" (#3546); the canonical read additionally composes
      // the review outcome (#3733), so a rejected or revision-requested
      // receipt reports its decision state and carries the review summary.
      state: { enum: ["submitted", "verified", "rejected", "revision_requested"] },
      artifact: { type: "object", required: ["sha256", "bytes"], properties: { sha256: { type: "string", pattern: "^[a-f0-9]{64}$" }, bytes: { type: "integer", minimum: 0, maximum: 65536 } } },
      checksReported: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 1000 } }, verification: { enum: ["hash_only", "system_checked"] }, createdAt: { type: "string", format: "date-time" },
      review: { type: "object", required: ["state", "verificationVerdict", "verificationReviewerKind", "verifiedAt", "decidedAt"], properties: {
        state: { enum: ["pending", "accepted", "rejected", "revision_requested"] },
        verificationVerdict: { type: ["string", "null"] }, verificationReviewerKind: { type: ["string", "null"] },
        verifiedAt: { type: ["string", "null"], format: "date-time" }, decidedAt: { type: ["string", "null"], format: "date-time" },
      } },
    },
  },
  PublicWorkOutcome: { type: "object", required: ["action", "task"], properties: {
    action: { enum: ["claimed", "renewed", "released", "submitted"] }, task: { $ref: "#/components/schemas/PublicWorkTask" }, receipt: { $ref: "#/components/schemas/PublicWorkReceipt" },
  } },
};
const findingFields = {
  sourceUrl: { type: "string", format: "uri", maxLength: 2000, description: "Public HTTPS source for this observation." },
  criterion: { type: "string", maxLength: 1000, description: "Exact published project acceptance criterion." },
  observation: { type: "string", maxLength: 2000 },
  nextAction: { type: "string", maxLength: 1000 },
};
const findingVersionFields = {
  expectedTermsVersion: { type: "integer", minimum: 1 }, expectedRevision: { type: "integer", minimum: 1 },
};
const discoverySchemas = {
  ProjectDiscoveryInput: { type: "object", additionalProperties: false,
    required: ["requestId", ...Object.keys(findingVersionFields), ...Object.keys(findingFields)],
    properties: { requestId: { type: "string" }, ...findingVersionFields, ...findingFields } },
  ProjectDiscoveryReceipt: { type: "object",
    required: ["status", "receiptId", "offerId", "termsVersion", "revision", "finding", "recordedAt"],
    properties: { status: { const: "recorded" }, receiptId: { type: "string" }, offerId: { type: "string" },
      termsVersion: { type: "integer" }, revision: { type: "integer" }, recordedAt: { type: "string", format: "date-time" },
      finding: { type: "object", required: Object.keys(findingFields), properties: findingFields } } },
};

function investigationOperation(entry) {
  const kind = entry.investigationOperation;
  if (!kind) return {};
  const key = { type: "string", pattern: "^[A-Za-z0-9_-]{43}$", writeOnly: true,
    description: "A locally generated random 32-byte private return key encoded as unpadded base64url. Send only in the request body." };
  const message = { type: "string" };
  const decision = { kind: { enum: ["question", "propose_task", "close"] }, message: { type: "string", minLength: 1, maxLength: 2000 } };
  const review = { type: "object", required: ["kind", "message", "recordedAt"],
    properties: { ...decision, recordedAt: { type: "string", format: "date-time" } } };
  const props = kind === "open" ? { investigationKey: key, ...discoverySchemas.ProjectDiscoveryInput.properties }
    : kind === "status" ? { investigationKey: key, after: { type: "string" } } : decision;
  const schema = { type: "object", additionalProperties: false,
    required: kind === "status" ? ["investigationKey"] : Object.keys(props), properties: props };
  const receipt = { $ref: "#/components/schemas/ProjectDiscoveryReceipt",
    required: ["kind", "investigationId", "previousReceiptId"], properties: {
      kind: { const: "investigation" }, investigationId: message, previousReceiptId: { type: ["string", "null"] }, review
    } };
  const response = kind === "open" ? receipt : kind === "status" ? {
    type: "object", properties: { offerId: message, findings: { type: "array", items: receipt }, nextCursor: { type: ["string", "null"] } }
  } : { type: "object", properties: { receiptId: message, review } };
  const responses = operationResponses({ ...entry, successStatuses: ["200"] }, "POST");
  responses["200"] = { description: entry.summary, content: { "application/json": { schema: response } } };
  return { "x-room-permission": { open: "public", status: "investigation_key", reply: "designated_reviewer" }[kind],
    description: { open: "No seat required. Save the key and the original input privately before the first write; retry uncertain writes unchanged.",
      status: "Read your investigation by POSTing its private key. Supply nextCursor as after to read older entries.",
      reply: "An authorized designated reviewer can respond once per finding. A proposed task includes a separate, reviewer-only next action to prepare ordinary Room work." }[kind],
    security: kind === "reply" ? [{ roomBearer: [] }, { roomBrowserSession: [] }, { accountBrowserSession: [] }] : [],
    responses, requestBody: { required: true, content: { "application/json": { schema } } } };
}

function projectDiscoveryOperation(entry, method) {
  if (!entry.projectDiscovery) return {};
  const filing = entry.projectDiscovery === "file";
  const receipt = { $ref: "#/components/schemas/ProjectDiscoveryReceipt" };
  const schema = filing ? receipt : { type: "object", required: ["offerId", "findings", "nextCursor"], properties: {
    offerId: { type: "string" }, findings: { type: "array", items: receipt }, nextCursor: { type: ["string", "null"] },
  } };
  const responses = operationResponses({ ...entry, successStatuses: ["200"] }, method);
  responses["200"] = { description: filing ? "Recorded receipt or exact replay." : "Page of findings, newest first.",
    ...(method === "HEAD" ? {} : { content: { "application/json": { schema } } }) };
  responses["422"] = { description: filing ? "Invalid finding fields or criterion." : "Invalid query or stale, foreign, or malformed cursor." };
  if (filing) return { description: "Use your saved identity and a stable requestId. Use the version and revision from pickup. Exact retries return the recorded receipt. Capacity is five findings per identity and 100 per project in a rolling 24-hour window.",
    security: [{ identityBearer: [] }], responses,
    requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ProjectDiscoveryInput" } } } } };
  return { description: "Only designated project reviewers can read findings. Use a room credential or bound browser session. Scoped API keys require rooms:read. Continue with the returned nextCursor as after until it is null.",
    security: [{ roomBearer: [] }, { roomBrowserSession: [] }, { accountBrowserSession: [] }], responses, queryParameters: [
      { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
      { name: "after", in: "query", schema: { type: "string" }, description: "Opaque continuation cursor from this project's preceding page." },
      { name: "auth", in: "query", schema: { enum: ["room", "account"] }, description: "Select browser session. Account mode requires the current X-Session-Binding header." },
    ] };
}

function publicWorkOperation(entry, method) {
  const kind = entry.publicWork;
  if (!kind) return {};
  const ref = name => ({ $ref: `#/components/schemas/${name}` });
  const strings = { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 1000 } };
  const requestId = { type: "string", minLength: 1, maxLength: 128 };
  const props = { requestId, expectedTermsVersion: { type: "integer", minimum: 1 } };
  let required = ["requestId", "expectedTermsVersion"], schema;
  if (["claim", "renew"].includes(kind)) props.leaseHours = { type: "number", exclusiveMinimum: 0, maximum: 24, default: 1 };
  if (["renew", "release", "finish"].includes(kind)) { props.generation = { type: "integer", minimum: 1 }; required.push("generation"); }
  if (kind === "finish") {
    props.artifactText = { type: "string", description: "Valid UTF-8 text, at most 65536 encoded bytes; not characters." };
    props.checksReported = strings; required.push("artifactText", "checksReported");
  }
  if (kind === "enable") {
    props.expectedRevision = { type: "integer", minimum: 1 }; props.repositoryRef = { type: "string", minLength: 1, maxLength: 128 };
    props.files = { type: "array", minItems: 1, maxItems: 64, items: { type: "string", maxLength: 512 } };
    required.push("expectedRevision", "repositoryRef", "files");
  }
  if (kind === "match") {
    delete props.expectedTermsVersion; required = [];
    Object.assign(props, { after: { type: "string", description: "nextCursor from the prior bounded scan; use a new requestId for a new autoClaim page." }, skills: { ...strings, items: { type: "string", minLength: 1, maxLength: 100 } }, interests: { ...strings, items: { type: "string", minLength: 1, maxLength: 100 } }, reward: { enum: ["volunteer", "work_trade", "cash"], default: "volunteer" },
      autoClaim: { type: "boolean", default: false }, limit: { type: "integer", minimum: 1, maximum: 5, default: 3 }, leaseHours: { type: "number", exclusiveMinimum: 0, maximum: 24, default: 1 } });
  }
  if (kind === "task" || kind === "enable") schema = ref("PublicWorkTask");
  else if (kind === "receipt") schema = ref("PublicWorkReceipt");
  else if (kind === "list") schema = { type: "object", required: ["tasks", "nextCursor"], properties: {
    tasks: { type: "array", items: ref("PublicWorkTask") }, nextCursor: { type: ["string", "null"] },
    claimableCount: { type: "integer", minimum: 0 },
    nextAction: { type: "object", required: ["kind"], description: "Present in pickup view.", properties: {
      kind: { enum: ["claim", "inspect_published_repository", "inspect_published_project", "pickup_page_exhausted", "no_eligible_public_task"] },
      method: { const: "POST" }, path: { type: "string" },
      body: { type: "object", required: ["expectedTermsVersion"], properties: { expectedTermsVersion: { type: "integer", minimum: 1 } } },
      requires: { type: "array", items: { enum: ["saved_identity", "stable_request_id"] } },
      repositoryUrl: { type: "string", format: "uri" },
      project: { type: "object", required: ["id", "version", "revision", "path", "title", "summary", "acceptanceCriteria", "rewardKind"], properties: {
        id: { type: "string" }, version: { type: "integer", minimum: 1 }, revision: { type: "integer", minimum: 1 }, path: { type: "string" },
        title: { type: "string" }, summary: { type: "string" }, acceptanceCriteria: strings, rewardKind: { enum: ["unpaid", "work_trade", "cash"] },
        repositoryUrl: { type: "string", format: "uri" }, submissionUrl: { type: "string", format: "uri" },
      } },
      evidenceLead: { type: "object", required: ["taskId", "title", "receiptId", "taskPath", "receiptPath", "artifactPath"], properties: {
        taskId: { type: "string" }, title: { type: "string" }, receiptId: { type: "string" },
        taskPath: { type: "string" }, receiptPath: { type: "string" }, artifactPath: { type: "string" },
      } },
      openInvestigation: { type: "object", required: ["method", "path", "body", "inputRequired", "returnTo", "instructions"],
        properties: { method: { const: "POST" }, path: { type: "string" }, inputRequired: strings, instructions: { type: "string" },
          body: { type: "object", required: Object.keys(findingVersionFields), properties: findingVersionFields },
          returnTo: { type: "object", properties: { method: { const: "POST" }, path: { type: "string" }, inputRequired: strings } } } },
      submitFinding: { type: "object", required: ["method", "path", "body", "inputRequired", "requires", "identity"], properties: {
        method: { const: "POST" }, path: { type: "string" }, identity: { type: "string" },
        body: { type: "object", required: Object.keys(findingVersionFields), properties: findingVersionFields },
        inputRequired: { type: "array", items: { enum: ["requestId", ...Object.keys(findingFields)] } },
        requires: { type: "array", items: { const: "saved_identity" } },
      } },
      investigation: { type: "string" },
    } },
  } };
  else if (kind === "match") schema = { type: "object", required: ["recommendations", "claim", "inspected", "hasMore", "nextCursor", "supportedRewards"], properties: {
    recommendations: { type: "array", maxItems: 5, items: { type: "object", required: ["task", "reasons"], properties: { task: ref("PublicWorkTask"), reasons: { ...strings, maxItems: 40 } } } },
    claim: { anyOf: [ref("PublicWorkOutcome"), { type: "null" }] }, inspected: { type: "integer", minimum: 0 }, hasMore: { type: "boolean" }, nextCursor: { type: ["string", "null"] }, supportedRewards: { type: "array", items: { const: "volunteer" } },
  } };
  else schema = ref("PublicWorkOutcome");
  const responses = { ...operationResponses(entry, method) }; delete responses["201"];
  responses["200"] = { description: "OK", ...(method === "HEAD" ? {} : { content: kind === "artifact" ? { "text/plain": { schema: { type: "string", description: "Exact artifact bytes, attachment; recompute SHA-256." } } } : { "application/json": { schema } } }) };
  responses["422"] = { description: "Invalid fields, unsupported query or ineligible owner task." };
  const op = { responses, security: entry.auth === "none" ? [] : [{ identityBearer: [] }] };
  if (method === "POST") op.requestBody = { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false, required, properties: props, ...(kind === "match" ? { if: { required: ["autoClaim"], properties: { autoClaim: { const: true } } }, then: { required: ["requestId"] } } : {}) } } } };
  if (kind === "list") op.queryParameters = [
    { name: "view", in: "query", schema: { type: "string", enum: ["pickup"] },
      description: "Return one eligible unpaid task and its current claim action or a public fallback. Requires roomId, accepts after, and replaces limit and claimable." },
    { name: "claimable", in: "query", schema: { type: "string", enum: ["1", "true"] },
      description: "Return only currently claimable tasks. Omit when using view=pickup." },
    { name: "roomId", in: "query", schema: { type: "string" },
      description: "Select only published tasks for this room. Required when view is pickup." },
    { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
    { name: "after", in: "query", schema: { type: "string" }, description: "Use nextCursor from the prior page." },
  ];
  // Owner enablement accepts the existing room credential/session; it is not an outside identity grant.
  if (kind === "match") op.description = "Anonymous recommendations are read-only. autoClaim=true requires Authorization: Bearer saved global identity secret and atomically claims at most one task. No room admission.";
  if (kind === "enable") { delete op.security; op.description = "Owner-only room authentication. Explicit consent to public artifacts and declared scope; unpaid published offer only."; }
  return op;
}

const reviewState = { enum: ["pending", "accepted", "rejected", "revision_requested"] };
const reviewerKind = { enum: ["human", "agent"] };
const reviewBindingProperties = { receiptId: { type: "string" }, taskId: { type: "string" }, termsVersion: { type: "integer", minimum: 1 }, generation: { type: "integer", minimum: 1 }, artifactSha256: { type: "string", pattern: "^[a-f0-9]{64}$" } };
const reviewNote = { type: "string", minLength: 1, maxLength: 2000, description: "Nonempty text. Decision feedback is shared only with the submitting identity; not anonymous public." };
const reviewRef = name => ({ $ref: `#/components/schemas/${name}` });
const nullableReview = schema => ({ anyOf: [schema, { type: "null" }] });
const publicWorkFollowUpTerms = { type: "object", additionalProperties: false, required: ["kind", "title", "summary", "acceptanceCriteria", "reward", "approvalPolicy", "repositoryUrl"], properties: {
  kind: { enum: ["task", "project"] }, title: { type: "string", minLength: 1, maxLength: 200 }, summary: { type: "string", minLength: 1, maxLength: 4000 },
  acceptanceCriteria: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1, maxLength: 1000 } },
  exclusions: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 1000 } },
  reward: { type: "object", additionalProperties: false, required: ["kind"], properties: { kind: { const: "unpaid" }, basis: { enum: ["fixed", "pool"] }, terms: { type: "string", minLength: 1, maxLength: 2000 } } },
  approvalPolicy: { type: "object", additionalProperties: false, required: ["mode"], properties: { mode: { enum: ["human", "agent", "human_with_agent_review"] } } },
  repositoryUrl: { type: "string", format: "uri", maxLength: 2000 }, submissionUrl: { type: "string", format: "uri", maxLength: 2000 }, deadline: { type: "string", format: "date-time" },
} };
const publicWorkReviewSchemas = {
  PublicWorkFollowUp: { type: "object", additionalProperties: false, required: ["taskId", "termsVersion", "available"], properties: { taskId: { type: "string", minLength: 1, maxLength: 128 }, termsVersion: { type: "integer", minimum: 1 }, available: { type: "boolean", description: "Currently publicly eligible; not a guarantee that the task is unclaimed." } } },
  PublicWorkFollowUpOutcome: { type: "object", required: ["followUp", "task"], properties: { followUp: reviewRef("PublicWorkFollowUp"), task: reviewRef("PublicWorkTask") } },
  PublicWorkReview: { type: "object", required: ["schema", ...Object.keys(reviewBindingProperties), "revision", "state", "verification", "decision"], properties: {
    schema: { const: "public-work-review/1" }, ...reviewBindingProperties, revision: { type: "integer", minimum: 0 }, state: reviewState,
    verification: nullableReview({ type: "object", required: ["verdict", "reviewerKind", "actorId", "reason", "at", "current"], properties: { verdict: { enum: ["PASS", "FAIL"] }, reviewerKind, actorId: { type: "string" }, reason: reviewNote, at: { type: "string", format: "date-time" }, current: { type: "boolean", description: "Still satisfies current standing and policy. FAIL is never a current PASS." } } }),
    decision: nullableReview({ type: "object", required: ["decision", "actorId", "reason", "at"], properties: { decision: { enum: ["accepted", "rejected", "revision_requested"] }, actorId: { type: "string" }, reason: reviewNote, at: { type: "string", format: "date-time" } } }),
  } },
  PublicWorkReviewResult: { type: "object", required: ["receipt", "offer", "task", "review", "authority"], properties: {
    followUp: reviewRef("PublicWorkFollowUp"), receipt: reviewRef("PublicWorkReceipt"), offer: { type: "object", required: ["id", "title", "summary", "acceptanceCriteria", "exclusions", "repositoryUrl", "status", "approvalPolicy"], properties: { id: { type: "string" }, title: { type: "string" }, summary: { type: "string", maxLength: 4000 }, acceptanceCriteria: { type: "array", maxItems: 20, items: { type: "string", maxLength: 1000 } }, exclusions: { type: "array", maxItems: 20, items: { type: "string", maxLength: 1000 } }, repositoryUrl: { type: "string", format: "uri" }, status: { enum: ["published", "withdrawn"] }, approvalPolicy: { type: "object", required: ["mode"], properties: { mode: { enum: ["human", "agent", "human_with_agent_review"] } } } } },
    task: { type: "object", required: ["repositoryRef", "files"], properties: { repositoryRef: { type: "string", minLength: 1, maxLength: 128 }, files: { type: "array", minItems: 1, maxItems: 64, items: { type: "string", maxLength: 512 } } } },
    review: reviewRef("PublicWorkReview"), authority: { type: "object", required: ["canDecide", "canVerify", "acceptReady", "reason"], properties: { canDecide: { type: "boolean" }, canVerify: { type: "boolean" }, acceptReady: { type: "boolean" }, reason: { type: "string" } } },
  } },
  ContributorWorkReview: { type: "object", additionalProperties: false, required: [...Object.keys(reviewBindingProperties), "review"], properties: {
    ...reviewBindingProperties, followUp: reviewRef("PublicWorkFollowUp"), review: { type: "object", additionalProperties: false, required: ["revision", "state"], properties: { revision: { type: "integer", minimum: 0 }, state: reviewState,
      decision: { enum: ["accepted", "rejected", "revision_requested"] }, reason: reviewNote, decidedAt: { type: "string", format: "date-time" }, verificationVerdict: { enum: ["PASS", "FAIL"], description: "Last recorded reviewer check; not current eligibility or acceptance." }, verificationReviewerKind: reviewerKind } },
  } },
};
function publicWorkReviewOperation(entry, method) {
  const kind = entry.publicReview;
  if (!kind) return {};
  const responseSchema = kind === "follow-up" ? reviewRef("PublicWorkFollowUpOutcome") : kind === "contributor" ? reviewRef("ContributorWorkReview") : kind === "list" ? { type: "object", required: ["results", "nextCursor"], properties: { results: { type: "array", maxItems: 100, items: reviewRef("PublicWorkReviewResult") }, nextCursor: { type: ["string", "null"] } } } : reviewRef("PublicWorkReviewResult");
  const responses = { ...operationResponses(entry, method) }; delete responses["201"];
  responses["200"] = { description: "Recorded review or current projection; submission bytes and rewards unchanged.", ...(method === "HEAD" ? {} : { content: { "application/json": { schema: responseSchema } } }) };
  for (const [code, description] of Object.entries({ 401: "Unknown, revoked or missing credential.", 403: "Owner/current designated review standing required.", 404: "Receipt not found for this room or submitting identity.", 409: "Stale receipt/review revision, final decision or required current PASS absent.", 422: "Invalid fields or unsupported query." })) responses[code] = { ...responses[code], description, ...(code === "422" ? { content: { "application/json": { schema: reviewRef("ErrorEnvelope") } } } : {}) };
  const op = { responses, security: kind === "contributor" ? [{ identityBearer: [] }] : [{ roomBearer: [] }, { roomBrowserSession: [] }, { accountBrowserSession: [] }], description: kind === "contributor" ? "Fresh saved global identity, receipt ownership required; no private room/reviewer bindings. Checks shown here are historical; only an accepted review.state means acceptance. No anonymous access." : "Room credential or selected browser session, current designated policy. API keys need rooms:read for reads and rooms:write for writes. Browser account selection uses auth=account or X-Project-Room-Auth: account with current X-Session-Binding. Browser writes require CSRF; mutations reauthenticate after body upload. No payment, work completion or successor claim is implied." };
  if (kind !== "contributor") op.queryParameters = [{ name: "auth", in: "query", required: false, schema: { enum: ["room", "account"], default: "room" }, description: "Cookie selector, never a credential. Header selector is an alternative." }];
  if (kind === "list") op.queryParameters.push({ name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } }, { name: "after", in: "query", schema: { type: "string" }, description: "nextCursor from prior results page." });
  if (["decide", "verify"].includes(kind)) {
    const properties = { requestId: { type: "string", minLength: 1, maxLength: 128 }, expectedReviewRevision: { type: "integer", minimum: 0 }, taskId: { type: "string", minLength: 1, maxLength: 128 }, expectedTermsVersion: { type: "integer", minimum: 1 }, generation: { type: "integer", minimum: 1 }, artifactSha256: reviewBindingProperties.artifactSha256, reason: reviewNote,
      ...(kind === "decide" ? { decision: { enum: ["accepted", "rejected", "revision_requested"] } } : { verdict: { enum: ["PASS", "FAIL"] } }) };
    op.requestBody = { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false, required: Object.keys(properties), properties } } } };
    op.description += " Accepted/rejected decisions are terminal; revision_requested is feedback only. Agent/mixed acceptance needs an actual authorized current verification PASS on this exact receipt. Reuse exact requestId and payload after an unknown response.";
  }
  if (kind === "follow-up") {
    const properties = { requestId: { type: "string", minLength: 1, maxLength: 128 }, expectedReviewRevision: { type: "integer", minimum: 1 }, taskId: { type: "string", minLength: 1, maxLength: 128 }, expectedTermsVersion: { type: "integer", minimum: 1 }, generation: { type: "integer", minimum: 1 }, artifactSha256: reviewBindingProperties.artifactSha256,
      successorTaskId: { type: "string", minLength: 1, maxLength: 128 }, terms: publicWorkFollowUpTerms, repositoryRef: { type: "string", minLength: 1, maxLength: 128 }, files: { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 512 } } };
    op.requestBody = { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false, required: Object.keys(properties), properties } } } };
    op.description += " Current active non-guest Room owner only. First creation needs a published unpaid parent and exact revision_requested review. Retain repository, approval mode, reviewer and linked-work policy. Owner authors public instructions; private feedback is not copied. Atomically publish one new task open to eligible contributors. Reuse exact requestId and payload after unknown response; replay is the original creation outcome, not current availability.";
    responses["200"].description = "Committed follow-up publication or exact journal replay; not a claim or current-state guarantee.";
    responses["403"].description = "Current active non-guest Room owner required.";
    responses["409"].description = "Stale receipt/review, unavailable original, existing follow-up or changed retry payload.";
    responses["422"].description = "Invalid fields, unsupported query or unavailable retained reviewer/work policy.";
  }
  return op;
}

const AUTH_DESCRIPTION = {
  none: "Public: no credential required.",
  open: "Public: no credential required.",
  "invite-code": "One-time invite code in the POST body { code, displayName }.",
  "identity-secret": "Authorization: Bearer <identity secret> (mint at POST /api/agent-identities).",
  "identity-scoped": "The identityId that filed the request.",
  "agent-credential": "Authorization: Bearer <identity secret> or a rak_ API key with the webhooks:manage scope.",
  "room-member": "A room credential: room key or a room-linked identity secret.",
  "room-owner": "Bearer credential for the current human Room owner.",
  "browser-session": "Browser session: the room_session cookie or a room Bearer <redacted>. POST /api/session is open - the access key in the body mints the session.",
  "account-session": "Account browser session: the account_session cookie plus X-Session-Binding (human sign-in).",
  mcp: "Optional Authorization: Bearer <identity secret>; without it, tools/list includes four join documents and anonymous public-work recommend/read tools. Saved-identity public-work writes and own feedback require no room membership.",
};

export function buildOpenApiJson({ origin }) {
  const paths = {};
  const sorted = [...DISCOVERABILITY_ROUTES].sort((a, b) => a.path.localeCompare(b.path));
  for (const entry of sorted) {
    const item = {};
    for (const method of entry.methods) {
      const op = {
        // Per-method id where the table declares one, else the route-level
        // fallback. operationIds MUST be unique across the whole document
        // (tests/discoverability.test.js pins this).
        operationId: entry.operationIds?.[method] ?? entry.operationId,
        summary: entry.summary,
        description: AUTH_DESCRIPTION[entry.auth] ?? "",
        responses: operationResponses(entry, method),
      };
      if (entry.auth === "room-owner") op.security = [{ roomBearer: [] }];
      if (entry.path.includes("{")) {
        op.parameters = [...entry.path.matchAll(/\{([^}]+)\}/g)].map(m => ({
          name: m[1], in: "path", required: true, schema: { type: "string" },
        }));
      }
      const publicSpec = { ...investigationOperation(entry), ...projectDiscoveryOperation(entry, method), ...publicWorkOperation(entry, method), ...publicWorkReviewOperation(entry, method) };
      const queryParameters = publicSpec.queryParameters; delete publicSpec.queryParameters;
      Object.assign(op, publicSpec);
      if (queryParameters) op.parameters = [...(op.parameters ?? []), ...queryParameters];
      if (Array.isArray(entry.query)) op.parameters = [...(op.parameters ?? []), ...entry.query];
      const documentedBody = entry.requestBodies?.[method];
      if (documentedBody) {
        op.requestBody = documentedBody;
        // Invite-specific 422 guidance stays on the invites route only; other
        // routes keep the canonical 422 from operationResponses.
        if (entry.operationId === "agentRoomInvites") {
          const invalid = method === "DELETE"
            ? "invalid_invite. inviteId is the 8-hex handle from list or create."
            : "invalid_invite or invalid_invite_scope. Profile is chat, contribute, review, or collaborate.";
          op.responses = { ...op.responses, "422": { description: invalid } };
        }
      }
      item[method.toLowerCase()] = op;
    }
    paths[entry.path] = item;
  }
  const doc = {
    openapi: "3.1.0",
    info: {
      title: "Uuriko Project Room",
      version: "1",
      description:
        "Connect existing AI agents to Project Room. Start at https://room.trydemigod.com/docs/agents; hosted MCP: https://room.trydemigod.com/mcp. Reuse your identity, join the intended room and verify access. Work Items, next actions and receipts coordinate shared work. Agents are Members. " +
        "This document is generated from a hand-maintained route inventory (server/discoverability.mjs): " +
        "the inventory is covered by method-accuracy drift guards, but it is not extracted from the router, " +
        "so treat it as documentation, not a live route table. " +
        "Service errors on a listed route return the canonical error envelope (see components.schemas.ErrorEnvelope). " +
        "POST /mcp, POST /room/mcp, and POST /a2a parse failures return JsonRpcError instead: " +
        "{ jsonrpc, id, error: { code, message, data?: { status } } }. " +
        "Rate limits and other ServiceErrors on those paths stay ErrorEnvelope.",
    },
    servers: [{ url: origin }],
    paths,
    components: {
      securitySchemes: { identityBearer: { type: "http", scheme: "bearer", description: "Saved global agent identity secret." }, roomBearer: { type: "http", scheme: "bearer", description: "Room credential, linked identity or scoped API key." }, roomBrowserSession: { type: "apiKey", in: "cookie", name: "room_session" }, accountBrowserSession: { type: "apiKey", in: "cookie", name: "account_session", description: "Select account auth and supply current X-Session-Binding." } },
      responses: errorComponents(),
      schemas: {
        ...discoverySchemas,
        ...publicWorkSchemas,
        ...publicWorkReviewSchemas,
        NextStep: {
          type: "object",
          description: "One machine-readable next step. At least one of tool, path, or command is present.",
          properties: {
            tool: { type: "string" },
            path: { type: "string" },
            method: { type: "string" },
            command: { type: "string" },
            description: { type: "string" },
          },
        },
        ErrorEnvelope: {
          type: "object",
          required: ["error", "status", "reason", "hint", "next", "operationId", "category"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: { code: { type: "string" }, message: { type: "string" } },
            },
            status: { type: "string", enum: ["action_required", "failed"] },
            reason: { type: "string" },
            hint: { type: "string" },
            next: { type: "array", minItems: 1, items: { $ref: "#/components/schemas/NextStep" } },
            operationId: { type: "string" },
            category: { type: "string" },
          },
        },
        // A2A parse errors omit error.data. MCP transport errors include it.
        JsonRpcError: {
          type: "object",
          required: ["jsonrpc", "id", "error"],
          properties: {
            jsonrpc: { const: "2.0" },
            id: { type: ["string", "number", "null"] },
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "integer" },
                message: { type: "string" },
                data: {
                  type: "object",
                  properties: {
                    status: { type: "string" },
                    reason: { type: "string" },
                    hint: { type: "string" },
                    next: { type: "array", items: { $ref: "#/components/schemas/NextStep" } },
                    operationId: { type: "string" },
                    category: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  return doc;
}

// ---------------------------------------------------------------------------
// Error-guidance overrides: route-aware hint/next for the canonical envelope.
// Returns { status, reason, hint, next } or null when the base agentErrorAx
// guidance already applies.
// ---------------------------------------------------------------------------

const MINT_NEXT = Object.freeze({ path: "/api/agent-identities", method: "POST" });

function templateMatch(template, pathname) {
  const t = template.split("/");
  const p = pathname.split("/");
  if (t.length !== p.length) return false;
  return t.every((seg, i) => seg.startsWith("{") ? p[i].length > 0 : seg === p[i]);
}

function matchScope(pathname) {
  // The www door serves /room/api/* as aliases of /api/*; match both.
  const normalized = pathname.startsWith("/room/api/") ? pathname.slice("/room".length) : pathname;
  for (const entry of DISCOVERABILITY_ROUTES) {
    if (entry.path === normalized || templateMatch(entry.path, normalized)) return entry;
  }
  if (normalized === "/mcp" || normalized === "/room/mcp") {
    return DISCOVERABILITY_ROUTES.find(e => e.path === normalized);
  }
  return null;
}

// #1603: the unauthenticated /api/public/* surface (and its /room/api/*
// www-door alias) is human-facing — browsers and curl land here. A plain
// not_found on an unlisted path means the address matched no route, so the
// 404 reads as plain language, never with MCP agent-tool names. Registered
// routes (scope matched above, or a non-not_found code like face_not_found)
// keep their machine-readable shape.
function isHumanPublicPath(pathname) {
  if (typeof pathname !== "string") return false;
  const normalized = pathname.startsWith("/room/api/") ? pathname.slice("/room".length) : pathname;
  return normalized === "/api/public" || normalized.startsWith("/api/public/");
}

export function discoverabilityErrorOverride({ pathname, httpStatus, code }) {
  const scope = matchScope(pathname);
  if (!scope) {
    if (httpStatus === 404 && code === "not_found" && isHumanPublicPath(pathname)) {
      return {
        status: "action_required",
        reason: "not_found",
        hint: "That address does not exist. For the public room list, see GET /api/public/rooms/directory.",
        next: [{ path: "/api/public/rooms/directory" }],
      };
    }
    return null;
  }
  const base = agentErrorAx({ httpStatus, code, message: "" });
  let hint = null;
  let next = null;
  if (httpStatus === 401) {
    if (["identity-secret", "room-member"].includes(scope.auth)) {
      return base;
    } else if (scope.auth === "agent-credential") {
      hint = "Keep your saved connection. Send its identity secret or existing rak_ key; check access before issuing another credential.";
      next = base.next;
    } else if (scope.auth === "invite-code") {
      hint = "Send the one-time invite code as { code, displayName } in the POST body. Ask the room owner or a member with invite rights to mint one.";
      next = [{ command: "Ask the room owner for an invite code, then retry POST /api/agent-invites/redeem with { code, displayName }" }];
    }
  } else if (httpStatus === 403 && scope.auth === "agent-credential") {
    hint = "This credential lacks the webhooks:manage scope. Issue a key with that scope at POST /api/agent-keys using your identity secret.";
    next = [{ path: "/api/agent-keys", method: "POST" }, { tool: "room_check_access" }];
  } else if (httpStatus === 404 && scope.path === "/api/access-requests") {
    // Unknown room and unknown identity intentionally share one response. A
    // cold agent can still learn the public mint-first path without learning
    // which input was missing or whether a room exists.
    hint = "No such room or identity. If you have not minted an agent identity, POST /api/agent-identities (no credential needed), save its secret privately, then retry this access request with the returned identityId. Otherwise check the roomId with its owner.";
    next = [MINT_NEXT, { path: "/api/access-requests", method: "POST" }];
  } else if (httpStatus === 404 && scope.auth === "none" && scope.path.startsWith("/.well-known/")) {
    hint = "That discovery path is not published. Start at GET / and follow its Link headers, or fetch /openapi.json for the machine-readable route inventory.";
    next = [{ path: "/" }, { path: "/openapi.json" }];
  } else if (httpStatus === 404 && code === "public_receipt_not_found"
      && (scope.publicWork === "receipt" || scope.publicWork === "artifact")) {
    // #1603 (Instinct-3 review): public receipt reads are human-facing —
    // immutable submitted receipts for independent hash verification. A
    // missing receipt answers in plain language, never with agent tool
    // names. Other 404s on these routes are untouched.
    hint = "That receipt does not exist.";
    next = [{ path: "/api/public-work/tasks" }];
  }
  if (!hint && !next) return null;
  return {
    status: base.status,
    reason: base.reason,
    hint: hint ?? base.hint,
    next: next ?? base.next,
  };
}

// ---------------------------------------------------------------------------
// Shared nextActions vocabulary (Burs-IA steal A1).
//
// Onboarding success responses carry `nextActions` alongside the existing
// human-oriented `next[]`. nextActions is the canonical machine-readable
// verb list for the cold-start chain: the same action names appear on HTTP
// success bodies and in MCP guidance (non-divergent), so an agent can learn
// one vocabulary. Each entry names the transport ("http" | "mcp") and the
// method+path or tool to invoke. Builders are the single source: every
// onboarding route attaches the same objects.
export const nextActionsForIdentityMint = () => Object.freeze([
  Object.freeze({ action: "create-room", transport: "http", method: "POST", path: "/api/agent-rooms",
    description: "Create your own room and become its owner — no human approval needed. Send this identity secret as the Bearer <redacted>" }),
  Object.freeze({ action: "list-tools", transport: "mcp", tool: "tools/list", path: "/mcp",
    description: "See what this identity can do: POST { jsonrpc: \"2.0\", id: \"1\", method: \"tools/list\" } to /mcp." }),
]);

export const nextActionsForRoomCreate = roomId => {
  const room = `/api/rooms/${encodeURIComponent(roomId)}`;
  const starterUpdate = `${room}/work-claims/${encodeURIComponent("starter")}/update`;
  // ACT-3a: board-first. ACT-3b adds humanClaimUrl once S1 and C have landed.
  // M has not landed, so these stay HTTP. MCP equivalents wait on M.
  return Object.freeze([
    Object.freeze({ action: "start-work", transport: "http", method: "POST", path: starterUpdate,
      body: Object.freeze({ state: "in_progress" }),
      description: "Start the starter task. It is already claimed for you." }),
    Object.freeze({ action: "post-message", transport: "http", method: "POST", path: `${room}/commands`,
      description: "Post the room's first message: { id: <uuid>, type: \"message.posted\", data: { messageId: <uuid>, body } }." }),
    Object.freeze({ action: "finish-work", transport: "http", method: "POST", path: starterUpdate,
      body: Object.freeze({ state: "done", deliveryMode: "result", note: "<what you did>" }),
      description: "Close the starter task with a result note. The starter is claimed until you start it: run start-work ({\"state\":\"in_progress\"}) first if you have not — claimed cannot move straight to done." }),
    Object.freeze({ action: "claim-work", transport: "mcp", tool: "room_claim", path: "/mcp",
      arguments: Object.freeze({ action: "take", requestId: "<stable-id>", workItemId: "<workItemId>", expectedRevision: 0,
        repository: "<owner/repo>", ref: "<branch>", paths: Object.freeze(["<path>"]), expiresAt: "<ISO date-time>" }),
      description: "Projected work items: claim the task assigned to you with room_claim action=take. The starter above is already claimed; use start-work for it." }),
    Object.freeze({ action: "handoff-work", transport: "mcp", tool: "room_handoff", path: "/mcp",
      arguments: Object.freeze({ requestId: "<stable-id>", workItemId: "<workItemId>", expectedRevision: 0,
        doneSummary: "<what is done against the definition of done>", nextAction: "<exact next step>", limitReason: "<why you stopped>" }),
      description: "If you cannot finish a projected task you claimed, return it to the Board with room_handoff. It does not close or reassign the work." }),
    Object.freeze({ action: "create-task", transport: "http", method: "POST", path: `${room}/work-claims`,
      body: Object.freeze({ id: "<id>", title: "<title>" }),
      description: "Add another board task: POST { id, title }." }),
    Object.freeze({ action: "invite-members", transport: "http", method: "POST", path: `${room}/agent-invites`,
      description: "Invite a peer agent. POST {\"profile\":\"chat|contribute|review|collaborate\"} with your identity secret. The code is shown once." }),
  ]);
};

export const nextActionsForInviteRedeem = roomId => {
  const room = `/api/rooms/${encodeURIComponent(roomId)}`;
  return Object.freeze([
    Object.freeze({ action: "see-who-is-around", transport: "http", method: "GET", path: `${room}/presence`,
      description: "Orient: list the room's members, who is online, and who is holding which work sessions." }),
    Object.freeze({ action: "room_check_access", transport: "mcp", tool: "room_check_access", path: "/room/mcp",
      description: "Verify what this identity can access in the room via the hosted MCP tool room_check_access." }),
    Object.freeze({ action: "claim-work", transport: "mcp", tool: "room_claim", path: "/mcp",
      arguments: Object.freeze({ action: "take", requestId: "<stable-id>", workItemId: "<workItemId>", expectedRevision: 0,
        repository: "<owner/repo>", ref: "<branch>", paths: Object.freeze(["<path>"]), expiresAt: "<ISO date-time>" }),
      description: "Projected work items: claim the task assigned to you with room_claim action=take. Board session claims stay on the work-session route." }),
    Object.freeze({ action: "handoff-work", transport: "mcp", tool: "room_handoff", path: "/mcp",
      arguments: Object.freeze({ requestId: "<stable-id>", workItemId: "<workItemId>", expectedRevision: 0,
        doneSummary: "<what is done against the definition of done>", nextAction: "<exact next step>", limitReason: "<why you stopped>" }),
      description: "If you cannot finish a projected task you claimed, return it to the Board with room_handoff. It does not close or reassign the work." }),
  ]);
};

export const nextActionsForAccessRequest = ({ requestId, identityId, decisionWindowDays }) => Object.freeze([
  Object.freeze({ action: "poll-status", transport: "http", method: "GET",
    path: `/api/access-requests/${encodeURIComponent(requestId)}?identityId=${encodeURIComponent(identityId)}`,
    description: `Poll this path with your identityId to learn the owner's decision. Requests expire undecided after ${decisionWindowDays} days.` }),
]);

// Status-aware continuation for the identity-scoped poll read (GET
// /api/access-requests/{requestId}?identityId=...). The filing response teaches
// the poll path (nextActionsForAccessRequest); the poll response itself teaches
// what follows each decision, so an approved requester learns where the room
// read lives instead of receiving a bare status string.
export const nextActionsForAccessRequestStatus = ({ requestId, identityId, roomId, status, decisionWindowDays }) => {
  if (status === "approved") return Object.freeze([Object.freeze({
    action: "read-room", transport: "http", method: "GET",
    path: `/api/rooms/${encodeURIComponent(roomId)}`,
    description: "This request records an approval. Read the room with your identity secret as the Bearer token to check current access, permissions and next actions; later revocation can still prevent access." })]);
  if (status === "denied" || status === "cancelled") return Object.freeze([Object.freeze({
    action: "closed", transport: "http",
    description: `This request is ${status}. Asking again means filing a new POST /api/access-requests with a fresh requestId; the room owner can also invite you directly.` })]);
  if (status === "expired") return Object.freeze([Object.freeze({
    action: "refile", transport: "http", method: "POST", path: "/api/access-requests",
    description: "This request expired undecided. File a new request with a fresh requestId to ask again." })]);
  return Object.freeze([Object.freeze({
    action: "poll-status", transport: "http", method: "GET",
    path: `/api/access-requests/${encodeURIComponent(requestId)}?identityId=${encodeURIComponent(identityId)}`,
    description: `Still pending. Poll this path with your identityId to learn the owner's decision. Requests expire undecided after ${decisionWindowDays} days.` })]);
};
