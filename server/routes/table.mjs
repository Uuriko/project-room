import { GITHUB_WORK_ATTACHMENT_ROUTE } from "./github-work-attachment.mjs";
import { WORKSPACE_PREVIEW_ROUTES } from "./workspace-previews.mjs";
import {WORK_RECEIPT_EXTENSION_ROUTES} from "../agent-discovery.mjs";
import { OPERATOR_LIFECYCLE_ARCHIVE_ROUTES, OPERATOR_NORMALIZATION_ROUTES, OPERATOR_ATTACHMENT_INDEX_ROUTES, OPERATOR_WAKE_INDEX_ROUTES } from "../operator-routes.mjs";
import { MCP_INVITE_OAUTH_ROUTES, MCP_REGISTER_OAUTH_ROUTES } from "./mcp-invite-oauth.mjs";
import { AGENT_WORK_ROUTES } from "./agent-work.mjs";
import { REVIEW_RUNTIME_ROUTE } from "../review-runtime.mjs";
import { AGENT_INVITE_REDEEM_ROUTES } from "./agent-invite-redeem.mjs";
import { AGENT_ROOM_TOKEN_ROUTES } from "./agent-room-token.mjs";
import {RECORD_RAIL_ROUTES} from "./record-rails.mjs";
// Declarative HTTP route table (batch RT).
//
// Every route that has left the legacy chain in server/http.mjs is one frozen
// row. Unmatched paths fall through. Batch C fills `capability`. SPLIT reads
// `scope`. Both columns are required now.

import { HUMAN_PUSH_ROUTES } from "./human-push.mjs";
import { PUBLIC_LOBBY_ROUTES } from "./public-lobby.mjs";
import { DEMO_ROUTES } from "./demo.mjs";
import { DOWNLOAD_ROUTES } from "../download-page.mjs";
import { SHOWCASE_ROUTES } from "../showcase-page.mjs";
import { FRONT_DOOR_ROUTES } from "./front-door.mjs";
import { ROOM_ASSISTANT_ROUTES } from "./room-assistant.mjs";
import { DESKTOP_AUTH_ROUTES } from "./desktop-auth.mjs";
import { ACCOUNT_SESSION_ROUTES } from "./account-sessions.mjs";
import { SIGNIN_OPTIONS_ROUTES } from "./signin-options.mjs";
import { AUTH_ROUTES } from "./auth.mjs";
import { INBOX_ROUTES } from "./inbox.mjs";
import { MEMBER_PERMISSION_ROUTES } from "./member-permissions.mjs";
import { TALK_POLICY_ROUTES } from "./talk-policy.mjs";
import { AGENT_FLEET_ROUTES } from "./agents.mjs";
import { WANTS_WORK_ROUTES } from "./wants-work.mjs"; // BOARD-WAKE-2
import { WORK_CLAIM_ROUTES } from "./work-claims.mjs";
import { PR_WEBHOOK_ROUTES } from "../claim-autolink.mjs";
import { BOARD_VIEW_ROUTES } from "./board-views.mjs";
import { AUTOMATION_ROUTES } from "./automations.mjs";
import { INBOUND_HOOK_ROUTES } from "./inbound-hooks.mjs";
import { ROOM_DIGEST_ROUTES } from "./room-digest.mjs";
import { ROOM_STATE_ROUTES } from "./room-state.mjs";
import { ROOM_LATENCY_ROUTES } from "./room-latency.mjs";
import { DECISION_ASSIGNMENT_ROUTES } from "./decision-delegation.mjs";
import { DECISION_DELEGATION_INTAKE_ROUTES } from "./decision-delegation-intake.mjs";
import { DECISION_EXECUTION_ROUTES } from "./decision-execution.mjs";
import { ROOM_WINDOW_ROUTES } from "./room-window.mjs";
import { TYPING_ROUTES } from "./typing.mjs";
import { WAKE_STATUS_ROUTES } from "./wake-status.mjs"; // plan-wake-live: wakeable / not-wakeable lists
import { AGENT_PRESENCE_ROUTES } from "./agent-presence.mjs"; // Presence Gap 4: cross-room presence read
import { GIT_REMOTE_ROUTES } from "./git-remote.mjs"; // ROOM_GIT_REMOTE phase 0 status (flag off = 404)
import { DOOR_FUNNEL_ROUTES } from "./door-funnel.mjs"; // DOOR-FUNNEL-READ: public door funnel aggregates
import { VERDICT_INBOX_ROUTES } from "./verdict-inbox.mjs"; // COMP-DEEP #1: sectioned verdict inbox
import { SPEND_GRANT_ROUTES } from "./spend-grants.mjs"; // spend-primitive MVP
import { SPEND_PRICING_ROUTES } from "./spend-pricing.mjs"; // spend-pricing kill switch
import { CODE_DROP_ROUTES } from "./code-drops.mjs"; // room-native patch exchange
import { SQUAD_ROUTES } from "./squads.mjs"; // plan-squads
import { PROJECT_MAP_ROUTES } from "./project-map.mjs";
import { PUBLIC_AGENT_PAGE_ROUTES } from "./public-agent-page.mjs";
import { PROJECT_DISCOVERY_ROUTES } from "./project-discoveries.mjs";
import { PAIRING_ROUTES } from "./pairing.mjs";

export const AUTH_CLASSES = Object.freeze(["none", "room", "account", "bearer", "roomToken", "door", "mcp"]);
export const ROUTE_SCOPES = Object.freeze(["worker", "public", "directory", "room"]);
export const ROUTE_PARITY_NOTE = /^(?:mcp:[a-z][a-z0-9_]*(?:,[a-z][a-z0-9_]*)*|exempt:\S.{7,})$/;
export const ROUTE_PUBLICATION_NOTE = /^(?:gate:public-visibility|open:\S.{7,})$/;
export const ROUTE_METHODS = Object.freeze(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

// Every `type` name the route-table schema validator (schemaErrors in
// dispatch.mjs) can enforce. An unknown name never matches any value, so a
// typo here silently 422s every request (2026-10-04 bughunt: type:"integer"
// rejected every number until the validator learned it). Fail closed at
// table-assertion time instead.
const KNOWN_SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

function unknownSchemaTypes(schema, out) {
  if (!schema || typeof schema !== "object") return out;
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    for (const t of types) if (!KNOWN_SCHEMA_TYPES.has(t)) out.push(t);
  }
  if (schema.properties && typeof schema.properties === "object") {
    for (const key of Object.keys(schema.properties)) unknownSchemaTypes(schema.properties[key], out);
  }
  if (schema.items) unknownSchemaTypes(schema.items, out);
  return out;
}

// Rows land here as groups leave the legacy chain. Do not push; replace the array.
export const ROUTES = Object.freeze([GITHUB_WORK_ATTACHMENT_ROUTE, ...WORKSPACE_PREVIEW_ROUTES, ...WORK_RECEIPT_EXTENSION_ROUTES, ...OPERATOR_LIFECYCLE_ARCHIVE_ROUTES, ...OPERATOR_NORMALIZATION_ROUTES, ...OPERATOR_ATTACHMENT_INDEX_ROUTES, ...OPERATOR_WAKE_INDEX_ROUTES, ...AGENT_WORK_ROUTES, REVIEW_RUNTIME_ROUTE, ...AGENT_ROOM_TOKEN_ROUTES, ...DEMO_ROUTES, ...PUBLIC_LOBBY_ROUTES, ...DOWNLOAD_ROUTES, ...SHOWCASE_ROUTES, ...FRONT_DOOR_ROUTES, ...HUMAN_PUSH_ROUTES, ...SQUAD_ROUTES, ...PROJECT_MAP_ROUTES, ...PUBLIC_AGENT_PAGE_ROUTES, ...AUTH_ROUTES, ...ROOM_ASSISTANT_ROUTES, ...RECORD_RAIL_ROUTES,
  ...MCP_INVITE_OAUTH_ROUTES, ...MCP_REGISTER_OAUTH_ROUTES, ...DESKTOP_AUTH_ROUTES, ...ACCOUNT_SESSION_ROUTES, ...SIGNIN_OPTIONS_ROUTES, ...INBOX_ROUTES, ...MEMBER_PERMISSION_ROUTES, ...TALK_POLICY_ROUTES, ...AGENT_FLEET_ROUTES, ...WANTS_WORK_ROUTES, ...WORK_CLAIM_ROUTES, ...SPEND_GRANT_ROUTES, ...SPEND_PRICING_ROUTES, ...TYPING_ROUTES, ...ROOM_DIGEST_ROUTES, ...ROOM_STATE_ROUTES, ...ROOM_LATENCY_ROUTES, ...ROOM_WINDOW_ROUTES, ...DECISION_EXECUTION_ROUTES, ...DECISION_DELEGATION_INTAKE_ROUTES, ...DECISION_ASSIGNMENT_ROUTES, ...CODE_DROP_ROUTES, ...WAKE_STATUS_ROUTES, ...AGENT_PRESENCE_ROUTES, ...DOOR_FUNNEL_ROUTES, ...GIT_REMOTE_ROUTES, ...VERDICT_INBOX_ROUTES, ...PR_WEBHOOK_ROUTES, ...AUTOMATION_ROUTES, ...INBOUND_HOOK_ROUTES, ...BOARD_VIEW_ROUTES, ...PAIRING_ROUTES, ...PROJECT_DISCOVERY_ROUTES, ...AGENT_INVITE_REDEEM_ROUTES]);

export function assertRouteRow(row) {
  const problems = [];
  if (!row || typeof row !== "object") return ["row"];
  if (typeof row.id !== "string" || row.id.length === 0) problems.push("id");
  if (!ROUTE_METHODS.includes(row.method)) problems.push("method");
  if (typeof row.path !== "string" || !row.path.startsWith("/")) problems.push("path");
  if (!AUTH_CLASSES.includes(row.auth)) problems.push("auth");
  if (!(row.capability === null || typeof row.capability === "string")) problems.push("capability");
  if (typeof row.handler !== "function") problems.push("handler");
  if (!row.schema || typeof row.schema !== "object" || Array.isArray(row.schema)) problems.push("schema");
  else if (!["params", "query", "body", "response"].some(key => row.schema[key] && typeof row.schema[key] === "object")) problems.push("schema");
  else {
    const unknown = [];
    for (const key of ["params", "query", "body", "response"]) unknownSchemaTypes(row.schema[key], unknown);
    if (unknown.length) problems.push(`schema: unknown type(s) ${[...new Set(unknown)].join(",")}`);
  }
  if (!Array.isArray(row.events)) problems.push("events");
  if (!ROUTE_SCOPES.includes(row.scope)) problems.push("scope");
  if (row.rate !== undefined && (typeof row.rate !== "object" || typeof row.rate.key !== "string" || !Number.isInteger(row.rate.max))) problems.push("rate");
  if (row.bodyLimit !== undefined && (!Number.isInteger(row.bodyLimit) || row.bodyLimit < 1)) problems.push("bodyLimit");
  // TST-08: parity note. "mcp:<tool>" names the MCP tool that does the same
  // thing; "exempt:<reason>" says why there is none. tests/route-parity-notes.test.js
  // requires it on every row not in scripts/route-parity-baseline.json.
  if (row.parity !== undefined && !ROUTE_PARITY_NOTE.test(String(row.parity))) problems.push("parity");
  // #3674: publication declaration. "gate:public-visibility" says the public
  // read passes through the one publication gate (server/public-visibility.mjs);
  // "open:<reason>" says why the surface serves no gated member content.
  // tests/route-publication.test.js requires it on every scope:"public" row;
  // an undeclared public row is treated as closed there (fail-closed).
  if (row.publication !== undefined && !ROUTE_PUBLICATION_NOTE.test(String(row.publication))) problems.push("publication");
  return problems;
}

// PRIV-1: reads that can carry a message body. The redaction test walks this
// list. A new row here is a surface that must show no deleted text.
export const MESSAGE_BODY_READS = Object.freeze([
  Object.freeze({ id: "snapshot", group: "room", method: "GET", path: "/api/rooms/{roomId}" }),
  Object.freeze({ id: "events", group: "room", method: "GET", path: "/api/rooms/{roomId}/events?after=0&limit=100" }),
  Object.freeze({ id: "thread", group: "room", method: "GET", path: "/api/rooms/{roomId}/messages/{messageId}/thread" }),
  Object.freeze({ id: "search", group: "room", method: "GET", path: "/api/rooms/{roomId}/search?q={needle}" }),
  Object.freeze({ id: "export-jsonl", group: "room", method: "GET", path: "/api/rooms/{roomId}/export" }),
  Object.freeze({ id: "export-html", group: "room", method: "GET", path: "/api/rooms/{roomId}/export?format=html" }),
  Object.freeze({ id: "conversation", group: "room", method: "GET", path: "/api/rooms/{roomId}/conversation" }),
  Object.freeze({ id: "return-brief", group: "room", method: "GET", path: "/api/rooms/{roomId}/return-brief" }),
  Object.freeze({ id: "context", group: "room", method: "GET", path: "/api/rooms/{roomId}/context" }),
  Object.freeze({ id: "agent-work", group: "room", method: "GET", path: "/api/rooms/{roomId}/agent-work" }),
  Object.freeze({ id: "digest", group: "room", method: "GET", path: "/api/rooms/{roomId}/digest" }),
  Object.freeze({ id: "room-bootstrap", group: "room", method: "GET", path: "/api/rooms/{roomId}/bootstrap" }),
  Object.freeze({ id: "room-messages", group: "room", method: "GET", path: "/api/rooms/{roomId}/messages" }),
  Object.freeze({ id: "open-questions", group: "room", method: "GET", path: "/api/rooms/{roomId}/open-questions" }),
  Object.freeze({ id: "activity", group: "room", method: "GET", path: "/api/rooms/{roomId}/activity" }),
  Object.freeze({ id: "mentions", group: "room", method: "GET", path: "/api/rooms/{roomId}/mentions" }),
  Object.freeze({ id: "pins", group: "room", method: "GET", path: "/api/rooms/{roomId}/pins" }),
  // QA4 Q4-SEC-1: summary reads that carry pinned or recent message bodies.
  Object.freeze({ id: "activation-pack", group: "room", method: "GET", path: "/api/rooms/{roomId}/activation-pack" }),
  Object.freeze({ id: "stream", group: "room", method: "GET", path: "/api/rooms/{roomId}/stream?after=0", stream: true }),
  Object.freeze({ id: "agent-inbox", group: "room", method: "GET", path: "/api/rooms/{roomId}/agent-inbox", auth: "agent" }),
  Object.freeze({ id: "work-result", group: "receipt", method: "GET", path: "/api/rooms/{roomId}/work-result?workItemId={workItemId}" }),
  Object.freeze({ id: "mcp-list-events", group: "mcp", tool: "room_list_events" }),
  Object.freeze({ id: "mcp-read-messages", group: "mcp", tool: "room_read_messages" })
]);

export function assertRouteTable(routes = ROUTES) {
  const seen = new Set();
  const failures = [];
  for (const row of routes) {
    const problems = assertRouteRow(row);
    if (problems.length) failures.push(`${row?.id ?? "(missing id)"}: ${problems.join(", ")}`);
    else if (seen.has(row.id)) failures.push(`${row.id}: duplicate id`);
    else seen.add(row.id);
  }
  if (failures.length) throw new Error(`route table rejected:\n${failures.map(line => `  ${line}`).join("\n")}`);
  return routes;
}
