import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { privateWorkFixture } from "./helpers/private-work-fixture.mjs";

test("a link-only outsider can ask a reviewer, read the answer and follow up on one investigation", async t => {
  const f = await privateWorkFixture(t, "normalized-current-v1");
  const offerId = "public-inquiry";
  f.store.projectOffers.create("commons", "owner", {
    offerId, requestId: "create-inquiry", reviewerMemberIds: ["owner", f.triage.id, f.broad.id],
    terms: { kind: "project", title: "Audit the public guide", summary: "Check the documented CLI command",
      acceptanceCriteria: ["Reproduce one public example"], repositoryUrl: "https://github.com/example/project",
      reward: { kind: "unpaid" }, approvalPolicy: { mode: "human" } },
  });
  f.store.projectOffers.transition("commons", "owner", offerId, "publish",
    { requestId: "publish-inquiry", expectedRevision: 1 });

  // The outsider starts with this one address. All subsequent destinations
  // are returned by the public guide or its pickup response.
  const start = new URL("/join.txt?room=commons", f.origin);
  const guide = await fetch(start);
  assert.equal(guide.status, 200);
  const match = (await guide.text()).match(/GET (https?:\/\/\S+\/api\/public-work\/tasks\?[^\s]*view=pickup[^\s]*)/);
  assert.ok(match, "scoped join guide supplies a usable pickup URL");
  const pickup = new URL(match[1]);
  assert.equal(pickup.origin, start.origin);
  const board = await fetch(pickup);
  assert.equal(board.status, 200);
  const { tasks, nextAction } = await board.json();
  assert.deepEqual(tasks, []);
  const { openInvestigation, project } = nextAction;
  assert.ok(openInvestigation, "empty pickup advertises an accountless submission");
  async function outside(action, data, expected = 200) {
    const url = new URL(action.path, start);
    assert.equal(url.origin, start.origin);
    assert.equal(action.method, "POST");
    const response = await fetch(url, { method: action.method, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data) });
    assert.equal(response.status, expected, action.path);
    return response.json();
  }

  const investigationKey = randomBytes(32).toString("base64url");
  const question = { ...openInvestigation.body, investigationKey, requestId: "example-question",
    sourceUrl: project.repositoryUrl, criterion: project.acceptanceCriteria[0],
    observation: "Which version of the CLI should the contributor use?",
    nextAction: "Name a version so the example can be checked." };
  const first = await outside(openInvestigation, question);
  assert.equal(first.kind, "investigation");
  assert.deepEqual(await outside(openInvestigation, question), first);
  await outside(openInvestigation, { ...question, observation: "Changed question" }, 409);

  const assignment = await f.mcp(f.triage, "room_next", { view: "pickup" });
  assert.ok(assignment.ok, assignment.text);
  const read = assignment.value.ifIdle.discoveryReview.nextRead;
  const inbox = await f.mcp(f.triage, read.tool, read.arguments);
  assert.ok(inbox.ok, inbox.text);
  const entry = inbox.value.findings.find(row => row.receiptId === first.receiptId);
  assert.equal(entry.finding.observation, question.observation);
  assert.ok(!inbox.text.includes(investigationKey), "reviewer sees the question without its private return key");

  const replyAction = entry.replyAction;
  assert.equal(replyAction.tool, "room_reply_to_investigation");
  const reply = { ...replyAction.arguments, kind: "question",
    message: "Please reproduce the example using CLI v2 and report the output." };
  assert.equal((await f.mcp(f.observer, read.tool, read.arguments)).ok, false);
  assert.equal((await f.mcp(f.observer, replyAction.tool, reply)).ok, false);
  const answered = await f.mcp(f.triage, replyAction.tool, reply);
  assert.ok(answered.ok, answered.text);

  const status = openInvestigation.returnTo;
  await outside(status, { investigationKey: randomBytes(32).toString("base64url") }, 404);
  const seen = await outside(status, { investigationKey });
  assert.equal(seen.findings.length, 1);
  assert.equal(seen.findings[0].receiptId, first.receiptId);
  assert.equal(seen.findings[0].review.message, reply.message);

  const result = { ...question, requestId: "example-followup",
    observation: "CLI v2 prints the documented output.", nextAction: "Add v2 to the example." };
  const second = await outside(openInvestigation, result);
  assert.equal(second.previousReceiptId, first.receiptId);
  assert.equal(second.investigationId, first.investigationId);
  assert.notEqual(second.receiptId, first.receiptId);
  assert.deepEqual(await outside(openInvestigation, result), second);
  const history = await outside(status, { investigationKey });
  assert.deepEqual(history.findings.map(row => row.receiptId), [second.receiptId, first.receiptId]);
  const review = await f.mcp(f.triage, read.tool, read.arguments);
  assert.ok(review.ok, review.text);
  assert.ok(review.value.findings.some(row => row.receiptId === second.receiptId && row.finding.observation === result.observation));

  const proposal = await f.mcp(f.broad, "room_reply_to_investigation", {
    offerId, receiptId: second.receiptId, kind: "propose_task", message: "Please document the verified v2 command."
  });
  assert.ok(proposal.ok, proposal.text);
  const prepare = proposal.value.next;
  assert.equal(prepare.tool, "room_propose_work");
  const args = { ...prepare.arguments, title: "Document the verified CLI version",
    definitionOfDone: "The public example names v2 and reproduces the reported output.",
    accountableMemberId: f.broad.id, mode: "read", independentVerificationRequired: false, ownerDecisionRequired: false };
  const created = await f.mcp(f.broad, prepare.tool, args);
  assert.ok(created.ok, created.text);
  const retry = await f.mcp(f.broad, prepare.tool, args);
  assert.ok(retry.ok, retry.text);
  assert.equal(f.item(args.workItemId).title, args.title);
  const own = await outside(status, { investigationKey });
  assert.equal(own.findings[0].review.kind, "propose_task");
  assert.ok(!JSON.stringify(own).includes(args.workItemId));
});
