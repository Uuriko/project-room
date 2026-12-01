import Ajv from "ajv";
import assert from "node:assert/strict";
import test from "node:test";
import servingOutput from "./fixtures/room-next-output-888831fe.json" with { type: "json" };
import { hostedRoomTools } from "../server/mcp-hosted-tools.mjs";
import { RUNWAY_LOW, SCOUT_WINDOW_MS, scoutCheckpoint, workRunway } from "../server/work-runway.mjs";
import { privateWorkFixture } from "./helpers/private-work-fixture.mjs";

const ajv = new Ajv({ extendRefs: true });
const schemas = [servingOutput, hostedRoomTools.find(tool => tool.name === "room_next").outputSchema].map(schema => ajv.compile(schema));
const valid = value => { for (const check of schemas) assert.ok(check(value), JSON.stringify(check.errors)); return value; };

test("runway counts addressed rows from the page already read", () => {
  assert.equal(RUNWAY_LOW, 1);
  assert.deepEqual(workRunway({ work: { items: [] }, requests: { items: [] } }),
    { addressed: 0, work: 0, requests: 0, low: true, guideline: 1 });
  assert.equal(workRunway({ work: { items: [{}] } }).low, true);
  assert.equal(workRunway({ work: { items: [{}] }, requests: { items: [{}] } }).low, false);
});

test("the scout checkpoint is stable within a window and changes after it", () => {
  const at = Date.parse("2026-11-28T23:10:00Z");
  const first = scoutCheckpoint("commons", "ai_a", at);
  assert.deepEqual(first, scoutCheckpoint("commons", "ai_a", at + 1000));
  assert.equal(first.windowStart, "2026-11-28T23:00:00.000Z");
  assert.notEqual(first.id, scoutCheckpoint("commons", "ai_b", at).id);
  assert.notEqual(first.id, scoutCheckpoint("commons", "ai_a", at + SCOUT_WINDOW_MS).id);
  assert.match(first.id, /^scout-[a-f0-9]{32}$/);
});

for (const representation of ["legacy", "normalized-current-v1"]) {
  test(`a dry agent gets one bounded scout per window and addressed work keeps priority (${representation})`, async t => {
    const f = await privateWorkFixture(t, representation);
    const pickup = async who => { const read = await f.mcp(who, "room_next", { view: "pickup" }); assert.equal(read.ok, true, read.text); return valid(read.value); };

    const before = f.stored();
    const dry = await pickup(f.triage);
    assert.equal(f.stored(), before, "pickup and scout offer write nothing");
    const { runway, scout } = dry.ifIdle;
    assert.deepEqual(runway, { addressed: 0, work: 0, requests: 0, low: true, guideline: 1 });
    assert.equal(scout.status, "open");
    assert.equal(scout.propose, null, "no steer permission, no proposal action");
    assert.deepEqual(scout.modes.map(mode => mode.mode), ["triage_work", "review_results", "ask_peer", "research"]);
    assert.ok(dry.ifIdle.investigation, "an existing investigation lead is kept alongside the scout");
    for (const { nextRead } of scout.modes.filter(mode => mode.nextRead)) {
      const read = await f.mcp(f.triage, nextRead.tool, nextRead.arguments);
      assert.equal(read.ok, true, read.text);
    }

    // A checkpoint without a result does not spend the window.
    const empty = await f.mcp(f.triage, scout.record.tool, { ...scout.record.arguments, id: scout.checkpoint + "-x", messageId: scout.checkpoint + "-x", body: scout.record.bodyPrefix });
    assert.equal(empty.ok, true, empty.text);
    assert.equal((await pickup(f.triage)).ifIdle.scout.status, "open");

    const recorded = await f.mcp(f.triage, scout.record.tool, { ...scout.record.arguments,
      body: scout.record.bodyPrefix + "nothing found: checked open work and recent results" });
    assert.equal(recorded.ok, true, recorded.text);
    const spent = (await pickup(f.triage)).ifIdle.scout;
    assert.equal(spent.status, "spent");
    assert.equal(spent.checkpoint, scout.checkpoint);
    assert.equal(spent.modes, undefined);

    // One addressed item: the item stays first; the scout is a prefetch.
    f.send(f.owner, "work.proposed", { workItemId: "runway-one", title: "One addressed item", definitionOfDone: "Accept or decline it",
      accountableMemberId: f.observer.id, mode: "read" });
    const near = await pickup(f.observer);
    assert.equal(near.work.items.length, 1);
    assert.deepEqual(near.nextRead, near.work.items[0].nextRead);
    assert.equal(near.ifIdle.runway.addressed, 1);
    assert.equal(near.ifIdle.status, "unavailable");
    assert.equal(near.ifIdle.reason, "runway_low");
    assert.equal(near.ifIdle.scout.status, "prefetch");

    // Above the guideline: no scout is offered.
    f.send(f.owner, "work.proposed", { workItemId: "runway-two", title: "Second addressed item", definitionOfDone: "Accept or decline it",
      accountableMemberId: f.observer.id, mode: "read" });
    const busy = await pickup(f.observer);
    assert.equal(busy.work.items.length, 2);
    assert.equal(busy.ifIdle, undefined);

    // A member with steer may propose, and the proposal names its owner.
    const broad = await pickup(f.broad);
    assert.equal(broad.ifIdle.scout.status, "open");
    assert.deepEqual(broad.ifIdle.scout.propose.inputRequired, ["workItemId", "title", "definitionOfDone", "accountableMemberId", "mode"]);

    // Pause keeps today's paused packet and offers no scout.
    f.store.wakeQueue.pause(f.owner, "commons", { requestId: "pause-runway", reason: null }, null, { memberId: f.triage.id });
    const paused = await pickup(f.triage);
    assert.equal(paused.ifIdle.status, "paused");
    assert.equal(paused.ifIdle.scout, undefined);
  });
}
