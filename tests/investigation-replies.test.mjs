import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { privateWorkFixture } from "./helpers/private-work-fixture.mjs";
import { setTier } from "../server/autonomy-tiers.mjs";
import { mcpOAuthToolAllowed } from "../server/mcp-oauth.mjs";
import { mcpRoomToolScope } from "../server/mcp-room-profile.mjs";

const tool = "room_reply_to_investigation";

test("an investigation reply requires write consent", () => {
  assert.equal(mcpRoomToolScope(tool), "rooms:write");
  assert.equal(mcpOAuthToolAllowed(tool, ["rooms:read", "work:read"]), false);
  assert.equal(mcpOAuthToolAllowed(tool, ["rooms:read", "work:read", "work:write"]), true);
});

for (const representation of ["legacy", "normalized-current-v1"]) {
  test("a designated review reaches exactly the contributor private return in " + representation, async t => {
    const f = await privateWorkFixture(t, representation);
    const offerId = "investigation", roomId = "commons", investigationKey = randomBytes(32).toString("base64url");
    f.store.projectOffers.create(roomId, "owner", { requestId: "create", offerId, reviewerMemberIds: [f.reviewer.id, f.broad.id],
      terms: { title: "Check setup", kind: "project", summary: "Check public setup instructions", acceptanceCriteria: ["Cite the missing step"],
        repositoryUrl: "https://example.com/repo", reward: { kind: "unpaid" }, approvalPolicy: { mode: "agent" } } });
    f.store.projectOffers.transition(roomId, "owner", offerId, "publish", { requestId: "publish", expectedRevision: 1 });
    const post = async (path, data, key) => {
      const response = await fetch(f.origin + path, { method: "POST", headers: {
        Origin: f.origin, "Content-Type": "application/json", ...(key && { Authorization: "Bearer " + key }),
      }, body: JSON.stringify(data) });
      return { status: response.status, value: await response.json() };
    };
    const filing = { investigationKey, requestId: "first", expectedTermsVersion: 1, expectedRevision: 2,
      sourceUrl: "https://example.com/repo/install", criterion: "Cite the missing step", observation: "The path has moved.", nextAction: "Find the new path." };
    const outside = "/api/project-offers/investigation/investigations";
    const receipt = await post(outside, filing);
    assert.equal(receipt.status, 200);
    const { receiptId } = receipt.value;
    const path = "/api/rooms/commons/project-offers/investigation/discoveries/" + receiptId + "/reply";
    const body = { kind: "question", message: "Which tagged release contains this path?" };
    const list = () => f.mcp(f.reviewer, "room_read_project_discoveries", { offerId });
    const before = f.stored();
    assert.equal((await post(path, body)).status, 401);
    assert.equal((await post(path, body, f.owner)).status, 403, "an undesignated owner has no reply privilege");
    const action = (await list()).value.findings[0].replyAction;
    assert.equal(action.tool, tool);
    const result = await f.mcp(f.reviewer, action.tool, { ...action.arguments, ...body });
    assert.ok(result.ok, result.text);
    assert.deepEqual(result.value.review, { ...body, recordedAt: result.value.review.recordedAt });
    const again = await post(path, body, f.reviewer.key);
    assert.equal(again.status, 200);
    assert.deepEqual(again.value.review, result.value.review);
    assert.equal((await post(path, { kind: "close", message: "Competing decision" }, f.reviewer.key)).status, 409);
    assert.equal((await list()).value.findings[0].replyAction, undefined);
    const own = await post(outside + "/status", { investigationKey });
    assert.deepEqual(own.value.findings[0].review, result.value.review);
    assert.equal(JSON.stringify(own.value).includes(f.reviewer.id), false);
    const stranger = await post(outside + "/status", { investigationKey: randomBytes(32).toString("base64url") });
    assert.equal(JSON.stringify(stranger.value).includes(body.message), false);

    const second = await post(outside, { ...filing, investigationKey: randomBytes(32).toString("base64url"), requestId: "second", observation: "Tag 2.0 changed the path." });
    const nextPath = path.replace(receiptId, second.value.receiptId);
    assert.equal((await post(nextPath, { ...body, grant: "room access" }, f.reviewer.key)).status, 422);
    const competing = await Promise.all(["propose_task", "close"].map(kind =>
      post(nextPath, { kind, message: "The contributor and owner can discuss updating the guide." }, f.reviewer.key)));
    assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
    assert.equal(f.stored(), before, "no work, room events, assignments or public posts are created");
    const proposalFinding = await post(outside, { ...filing, requestId: "proposal" });
    const proposal = { ...body, kind: "propose_task", receiptId: proposalFinding.value.receiptId, offerId };
    const limited = await f.mcp(f.reviewer, tool, proposal);
    assert.equal(limited.value.next.status, "needs_steer");
    const follow = (await f.mcp(f.broad, tool, proposal)).value.next;
    assert.equal(follow.tool, "room_propose_work");
    assert.equal(follow.status, "prepare");
    assert.deepEqual(follow.arguments, limited.value.next.arguments);
    assert.equal((await post(outside + "/status", { investigationKey })).value.findings[0].next, undefined);
    assert.equal(f.stored(), before);
    const prepared = { ...follow.arguments, title: "Correct installation steps", definitionOfDone: "Public guide passes a clean installation",
      accountableMemberId: f.producer.id, mode: "read", independentVerificationRequired: false, ownerDecisionRequired: false };
    const proposed = await f.mcp(f.broad, follow.tool, prepared);
    assert.ok(proposed.ok, proposed.text);
    assert.ok((await f.mcp(f.broad, follow.tool, prepared)).ok);
    assert.equal(f.item(prepared.workItemId).state, "proposed");
    const third = await post(outside, { ...filing, requestId: "third" });
    setTier(f.store.db, roomId, f.reviewer.id, "t1_readonly", { updatedBy: "owner", nowMs: f.store.now() });
    assert.equal((await list()).value.findings.find(row => row.receiptId === third.value.receiptId).replyAction, undefined);
    assert.equal((await post(path.replace(receiptId, third.value.receiptId), body, f.reviewer.key)).status, 403);
    assert.equal((await f.mcp(f.reviewer, tool, { offerId, receiptId: third.value.receiptId, ...body })).ok, false);
  });
}
