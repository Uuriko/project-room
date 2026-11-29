// QA2-CONTRACT served-spec coverage gate (2026-10-04).
//
// GET /openapi.json is generated from DISCOVERABILITY_ROUTES
// (server/discoverability.mjs): a hand-maintained inventory of the in-scope
// machine surfaces, not the full route table. Round 1 caught real drift by
// hand twice (served spec omitted /api/session and /api/oauth/sessions/*);
// this test mechanizes the check so the next omission fails CI instead of
// shipping silently.
//
// It boots a real server and diffs the SERVED document (not the table) against
// the routes the server actually serves, so generator bugs are caught too:
//
//   1. every /api path in the served spec must match a route the server
//      actually serves (no phantom spec paths), and
//   2. every served /api route template must be in the spec or covered by an
//      explicit exclusion in scripts/openapi-served-exclusions.json with a
//      reason (no silent omissions).
//
// The exclusion file is the machine-readable form of the table's scope: a new
// machine route fails CI until it is inventoried in server/discoverability.mjs
// or an exclusion is added with a reason. Stale exclusions (matching no
// served route) also fail, so the scope list cannot rot.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { RoomStore } from "../server/store.mjs";
import { createRoomServer } from "../server/http.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { servedRouteTemplates, routeSources, templateKey } from "../scripts/route-docs-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

async function serve(t) {
  const directory = mkdtempSync(join(tmpdir(), "openapi-served-coverage-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  store.initialize(initialRoom("commons"));
  const server = createRoomServer({ store });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close(); rmSync(directory, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function loadExclusions() {
  const raw = readFileSync(join(ROOT, "scripts", "openapi-served-exclusions.json"), "utf8");
  const parsed = JSON.parse(raw);
  assert.ok(Array.isArray(parsed.exclusions) && parsed.exclusions.length > 0, "exclusions file has entries");
  return parsed.exclusions.map(({ prefix, reason }) => {
    assert.equal(typeof prefix, "string", "exclusion prefix is a string");
    assert.ok(typeof reason === "string" && reason.length > 10, `exclusion ${prefix} has a real reason`);
    return prefix.replace(/\/+$/, "");
  });
}

const excludedBy = (template, prefixes) =>
  prefixes.some(p => template === p || template.startsWith(p + "/"));

test("served /openapi.json matches the routes the server actually serves", async t => {
  const origin = await serve(t);
  const res = await fetch(`${origin}/openapi.json`, { headers: { Origin: origin } });
  assert.equal(res.status, 200, "GET /openapi.json is served");
  const doc = await res.json();
  assert.equal(doc.openapi, "3.1.0", "served document is OpenAPI 3.1");
  assert.ok(doc.paths && typeof doc.paths === "object", "served document has paths");

  const publicTasks = doc.paths["/api/public-work/tasks"];
  for (const method of ["get", "head"]) {
    const params = new Map(publicTasks[method].parameters.map(parameter => [parameter.name, parameter]));
    const view = params.get("view");
    assert.deepEqual(view.schema.enum, ["pickup"]);
    assert.equal(params.get("roomId").schema.type, "string");
    const claimable = params.get("claimable");
    assert.deepEqual(claimable.schema, { type: "string", enum: ["1", "true"] });
    const list = origin + "/api/public-work/tasks?roomId=commons";
    for (const [query, status] of [
      ["claimable=1", 200], ["claimable=true", 200], ["claimable=false", 422],
      ["view=pickup&claimable=1", 422], ["view=pickup&claimable=true", 422],
    ]) {
      const response = await fetch(list + "&" + query, { method: method.toUpperCase() });
      assert.equal(response.status, status, method + " " + query);
    }
    const scoped = await fetch(origin + "/api/public-work/tasks?roomId=commons&view=pickup", { method: method.toUpperCase() });
    assert.equal(scoped.status, 200);
    if (method === "get") assert.equal((await scoped.json()).nextAction.kind, "no_eligible_public_task");
    else assert.equal(await scoped.text(), "");
  }
  assert.deepEqual(publicTasks.get.responses["200"].content["application/json"].schema
    .properties.nextAction.properties.kind.enum, ["claim", "inspect_published_repository", "inspect_published_project", "pickup_page_exhausted", "no_eligible_public_task"]);

  const action = publicTasks.get.responses["200"].content["application/json"].schema.properties.nextAction.properties;
  assert.ok(action.evidenceLead.required.includes("artifactPath"));
  assert.ok(action.submitFinding.required.includes("identity"));
  assert.ok(action.openInvestigation.required.includes("returnTo"));
  const base = "/api/project-offers/{offerId}/investigations";
  for (const path of [base, base + "/status"]) {
    const operation = doc.paths[path].post;
    assert.deepEqual(operation.security, []);
    const input = operation.requestBody.content["application/json"].schema;
    assert.ok(input.required.includes("investigationKey"));
    assert.equal(input.properties.investigationKey.writeOnly, true);
  }
  const fileFinding = doc.paths["/api/project-offers/{offerId}/discoveries"].post;
  assert.deepEqual(fileFinding.security, [{ identityBearer: [] }]);
  assert.equal(fileFinding.requestBody.content["application/json"].schema.$ref, "#/components/schemas/ProjectDiscoveryInput");
  const review = doc.paths["/api/rooms/{roomId}/project-offers/{offerId}/discoveries"];
  for (const operation of [review.get, review.head]) {
    const parameters = new Map(operation.parameters.map(p => [p.name, p.schema]));
    assert.deepEqual(parameters.get("limit"), { type: "integer", minimum: 1, maximum: 50, default: 20 });
    assert.equal(parameters.get("after").type, "string");
  }
  const page = review.get.responses["200"].content["application/json"].schema;
  assert.ok(page.required.includes("nextCursor"));
  assert.equal(page.properties.findings.items.$ref, fileFinding.responses["200"].content["application/json"].schema.$ref);
  assert.equal(review.head.responses["200"].content, undefined);

  // /demo is the declarative public HTML exception to the API inventory.
  // Its served documentation must describe the actual anonymous response.
  for (const method of ["get", "head"]) {
    const operation = doc.paths["/demo"]?.[method];
    assert.ok(operation, `served inventory includes ${method.toUpperCase()} /demo`);
    assert.deepEqual(operation.security ?? doc.security ?? [], []);
    assert.equal(operation.responses["200"].content["text/html"].schema.type, "string");
    const demo = await fetch(origin + "/demo", { method: method.toUpperCase() });
    assert.equal(demo.status, 200);
    assert.match(demo.headers.get("content-type"), /text\/html/);
    if (method === "head") assert.equal(await demo.text(), "");
  }

  const served = servedRouteTemplates(routeSources(ROOT + "/"));
  const specApi = new Map();
  for (const [path, item] of Object.entries(doc.paths)) {
    if (!path.startsWith("/api/") && !served.has(templateKey(path))) continue;
    assert.ok(item && typeof item === "object", `spec path ${path} has an operations object`);
    specApi.set(templateKey(path), path);
  }
  assert.ok(specApi.size > 20, "served spec carries a real /api inventory");

  const prefixes = loadExclusions();

  // Direction 1: no phantom spec paths.
  const phantoms = [...specApi].filter(([key]) => !served.has(key));
  assert.deepEqual(phantoms.map(([, path]) => path), [],
    `served spec paths with no matching server route: ${phantoms.map(([, p]) => p).join(", ")}`);

  // Direction 2: no silently omitted routes.
  const omissions = [...served]
    .filter(([key]) => !specApi.has(key) && !excludedBy(key, prefixes))
    .map(([, template]) => template)
    .sort();
  assert.deepEqual(omissions, [],
    `served routes neither in the served OpenAPI spec nor excluded - inventory them in server/discoverability.mjs or add an exclusion with a reason:\n  ${omissions.join("\n  ")}`);

  // No stale exclusions.
  const stale = prefixes.filter(p => ![...served.keys()].some(k => k === p || k.startsWith(p + "/")));
  assert.deepEqual(stale, [], `stale exclusions match no served route: ${stale.join(", ")}`);
});

// QA 2026-10-05: the served spec carried operationIds for POST /api/agent-rooms
// but no requestBody, so agents cold-read the field set and hit a live 422.
// A route documented with requestBodies in DISCOVERABILITY_ROUTES must emit
// them in the served document, and the schema must match the server's
// CREATE_FIELDS exactly (server/agent-rooms.mjs).
test("served /openapi.json documents the POST /api/agent-rooms request body", async t => {
  const origin = await serve(t);
  const res = await fetch(`${origin}/openapi.json`, { headers: { Origin: origin } });
  assert.equal(res.status, 200);
  const doc = await res.json();
  const op = doc.paths?.["/api/agent-rooms"]?.post;
  assert.ok(op, "POST /api/agent-rooms is in the served spec");
  const schema = op.requestBody?.content?.["application/json"]?.schema;
  assert.ok(schema, "POST /api/agent-rooms carries a requestBody schema in the served spec");
  assert.deepEqual(Object.keys(schema.properties ?? {}).sort(),
    ["displayName", "kind", "purpose", "requestId", "roomId", "starter", "title", "visibility"],
    "schema properties match the server's CREATE_FIELDS");
  assert.deepEqual(schema.required ?? [], ["title", "purpose"],
    "schema required matches the server's required fields");
  assert.equal(schema.properties.starter?.type, "boolean");
  assert.deepEqual(schema.properties.visibility?.enum, ["open", "private"]);
  assert.equal(schema.properties.visibility?.default, "open");
});
