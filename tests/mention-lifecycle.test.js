import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RoomStore } from "../server/store.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { redactSelectedEventPage } from "../server/current-room-events.mjs";
import { EVENT_TYPES as T } from "../src/events.js";
import {
  MENTION_STATES, isMentionState, isTerminalMentionState, canTransitionMention,
  assertTransitionMention, effectiveMentionState, resolveMentionTarget,
  resolveMentionTargetsInText, MENTION_TIMEOUT_MS_DEFAULT, mentionTargetWarnings,
} from "../server/mention-lifecycle.mjs";
import { extractAgentMentions } from "../server/inbox-agent-routing.mjs";

// #658: mention lifecycle tracking (delivered → acknowledged → responded,
// delivered|acknowledged → timed_out).
function setup(t, representation) {
  const directory = mkdtempSync(join(tmpdir(), "project-room-mentions-"));
  const clock = { now: Date.parse("2026-09-21T12:00:00Z") };
  const store = new RoomStore(join(directory, "room.sqlite"), { now: () => clock.now });
  store.initialize(initialRoom("commons"), representation ? { representation } : undefined);
  const keys = { owner: store.issueAccessKey("commons", "owner") };
  const send = (actor, type, data, id = randomUUID()) => store.command(keys[actor], "commons", { id, type, data });
  send("owner", T.MEMBER_ADDED, { memberId: "alice", displayName: "Alice", kind: "human", permissions: [] });
  send("owner", T.MEMBER_ADDED, { memberId: "bob", displayName: "Bobby Tables", kind: "human", permissions: [] });
  keys.alice = store.issueAccessKey("commons", "alice");
  keys.bob = store.issueAccessKey("commons", "bob");
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, keys, send, clock };
}

const post = (f, actor, body, id = randomUUID()) =>
  f.send(actor, T.MESSAGE_POSTED, { body }, id).event.id;

// --- Pure state machine -------------------------------------------------

test("state machine: legal transitions and terminal states", () => {
  assert.deepEqual([...MENTION_STATES], ["delivered", "acknowledged", "responded", "timed_out"]);
  assert.ok(isMentionState("delivered") && !isMentionState("bogus"));
  assert.ok(isTerminalMentionState("responded") && isTerminalMentionState("timed_out"));
  assert.ok(!isTerminalMentionState("delivered") && !isTerminalMentionState("acknowledged"));
  assert.ok(canTransitionMention("delivered", "acknowledged"));
  assert.ok(canTransitionMention("delivered", "responded"));
  assert.ok(canTransitionMention("delivered", "timed_out"));
  assert.ok(canTransitionMention("acknowledged", "responded"));
  assert.ok(canTransitionMention("acknowledged", "timed_out"));
  assert.ok(!canTransitionMention("acknowledged", "delivered"));
  assert.ok(!canTransitionMention("responded", "acknowledged"));
  assert.ok(!canTransitionMention("timed_out", "responded"));
  assert.ok(!canTransitionMention("delivered", "delivered"));
  assert.throws(() => assertTransitionMention("acknowledged", "delivered"), /illegal mention transition/);
  assert.throws(() => assertTransitionMention("responded", "timed_out"), /illegal mention transition/);
  assert.doesNotThrow(() => assertTransitionMention("delivered", "acknowledged"));
});

test("effectiveMentionState: lazy timeout without a writer", () => {
  const now = 1_000_000;
  assert.equal(effectiveMentionState({ state: "delivered", timeoutAt: now - 1 }, now), "timed_out");
  assert.equal(effectiveMentionState({ state: "acknowledged", timeoutAt: now - 1 }, now), "timed_out");
  assert.equal(effectiveMentionState({ state: "delivered", timeoutAt: now + 1 }, now), "delivered");
  assert.equal(effectiveMentionState({ state: "responded", timeoutAt: now - 1 }, now), "responded", "terminal rows never flip");
  assert.equal(effectiveMentionState({ state: "timed_out", timeoutAt: now - 1 }, now), "timed_out");
});

// --- Shared parser --------------------------------------------------------

test("mentions reuse the shared @agent parser", () => {
  assert.deepEqual(extractAgentMentions("hey @alice, meet @bob"), ["alice", "bob"]);
  assert.deepEqual(extractAgentMentions("@alice @alice twice"), ["alice"], "deduped in encounter order");
  assert.deepEqual(extractAgentMentions("no mentions here"), []);
  assert.deepEqual(extractAgentMentions("email me@home is not a mention"), []);
});

// --- Resolution -----------------------------------------------------------

test("resolveMentionTarget: id, display name, identity; unresolved is null", () => {
  const members = {
    alice: { displayName: "Alice", active: true },
    bob: { displayName: "Bobby Tables", active: true },
    carol: { displayName: "Carol", active: false },
  };
  const identities = { bob: "helper-bot" };
  assert.equal(resolveMentionTarget(members, identities, "alice"), "alice", "member id wins first");
  assert.equal(resolveMentionTarget(members, identities, "ALICE"), "alice", "case-insensitive");
  assert.equal(resolveMentionTarget(members, identities, "Bobby Tables"), "bob", "display name second");
  assert.equal(resolveMentionTarget(members, identities, "helper-bot"), "bob", "linked identity third");
  assert.equal(resolveMentionTarget(members, identities, "nobody"), null, "unresolved names create no row");
  assert.equal(resolveMentionTarget(members, identities, "carol"), null, "inactive members are skipped");
  assert.equal(resolveMentionTarget(members, identities, "alice", "alice"), null, "self-mentions never resolve");
});

test("G16b: legacy duplicate display names notify all non-sender candidates", () => {
  const members = {
    instinct1: { displayName: "Instinct", active: true },
    instinct2: { displayName: "Instinct", active: true },
    instinct3: { displayName: "Instinct-3", active: true },
  };
  // resolveMentionTargetsInText delivers to all matching non-sender candidates
  const targets = resolveMentionTargetsInText(members, {}, "ping @Instinct please");
  assert.deepEqual(targets.sort(), ["instinct1", "instinct2"]);
  // A sender inside the tied tier stays an ambiguity candidate (as on main): nobody.
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Instinct please", "instinct1"), []);
  // Exact handle for Instinct-3 reaches instinct3 alone
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Instinct-3 please"), ["instinct3"]);
  // Self-mention never falls through to weaker prefix matches
  const prefixMembers = {
    alice: { displayName: "Alice", active: true },
    alice2: { displayName: "Alice Smith", active: true },
  };
  assert.deepEqual(resolveMentionTargetsInText(prefixMembers, {}, "@Alice can you check?", "alice"), []);
});

test("a non-ascii suffix is not a mention of the shorter display name", () => {
  const members = { "mem-grok": { displayName: "Grok", active: true } };
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Groké please", "me"), []);
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Groḱ please", "me"), []);
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Grok中 please", "me"), []);
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Grok please", "me"), ["mem-grok"]);
  assert.deepEqual(
    resolveMentionTargetsInText(members, {}, "ping @Groké and @Grok please", "me"),
    ["mem-grok"]
  );
  const warnings = mentionTargetWarnings(members, {}, "ping @Groké please", "me");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].reason, "not_member");
});

test("a hyphen suffix is not a mention of the shorter display name", () => {
  const members = { instinct1: { displayName: "Instinct", active: true } };
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Instinct-3 please", "me"), []);
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "ping @Instinct please", "me"), ["instinct1"]);
  const warnings = mentionTargetWarnings(members, {}, "ping @Instinct-3 please", "me");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].handle, "Instinct-3");
  assert.equal(warnings[0].reason, "not_member");
});

// --- Store: tracking ------------------------------------------------------

test("posting @alice creates a delivered mention row; unknown names do not", t => {
  const f = setup(t);
  const eventId = post(f, "owner", "hey @alice can you look?");
  const view = f.store.mentionView("commons", eventId, "alice");
  assert.equal(view.state, "delivered");
  assert.equal(view.memberId, "alice");
  assert.equal(view.displayName, "Alice");
  assert.equal(view.decidedAt, null);
  assert.equal(f.store.mentionView("commons", eventId, "bob"), null, "bob was not mentioned");
  const ghost = post(f, "owner", "hey @ghost are you there?");
  assert.equal(f.store.mentionView("commons", ghost, "ghost"), null, "unresolved names create no row");
});

test("self-mention creates no row", t => {
  const f = setup(t);
  const eventId = post(f, "alice", "note to self @alice");
  assert.equal(f.store.mentionView("commons", eventId, "alice"), null);
});

test("mention timeout defaults to 30 minutes", () => {
  assert.equal(MENTION_TIMEOUT_MS_DEFAULT, 30 * 60 * 1000);
});

// --- Store: acknowledgement ------------------------------------------------

for (const representation of [null, "normalized-current-v1"]) {
  test(`${representation ?? "legacy"} ack: member-only, idempotent, 403 for another member's row, 404 for none`, t => {
    const f = setup(t, representation);
    const eventId = post(f, "owner", "@alice please ack this");
    const first = f.store.acknowledgeMention(f.keys.alice, "commons", eventId, null);
    assert.equal(first.state, "acknowledged");
    assert.equal(first.displayName, "Alice");
    const observation = () => f.store.db.prepare(
      "SELECT acknowledged_at AS at FROM mention_observations WHERE room_id=? AND message_event_id=? AND mentioned_member_id=?",
    ).get("commons", eventId, "alice");
    const acknowledgedAt = observation().at;
    assert.equal(acknowledgedAt, f.clock.now);
    f.clock.now += 1000;
    const second = f.store.acknowledgeMention(f.keys.alice, "commons", eventId, null);
    assert.deepEqual(second, first, "idempotent re-ack returns the same view");
    assert.equal(observation().at, acknowledgedAt, "first acknowledgment time survives retry");
    assert.throws(() => f.store.acknowledgeMention(f.keys.bob, "commons", eventId, null),
      { status: 403, code: "mention_not_yours" }, "another member cannot ack alice's row");
    const other = post(f, "owner", "no mentions at all");
    assert.throws(() => f.store.acknowledgeMention(f.keys.alice, "commons", other, null),
      { status: 404, code: "mention_not_found" }, "no row anywhere on the message");
  });
}

// --- Store: auto-response ---------------------------------------------------

test("a reply to the mentioning message implies responded; an unrelated post does not", t => {
  const f = setup(t);
  const eventId = post(f, "owner", "@alice your turn");
  const other = post(f, "owner", "@alice and this one");
  assert.equal(f.store.mentionView("commons", eventId, "alice").state, "delivered");
  post(f, "alice", "I'm online");
  assert.equal(f.store.mentionView("commons", eventId, "alice").state, "delivered", "an unrelated post answers nothing");
  f.send("alice", T.MESSAGE_POSTED, { body: "on it", replyToId: eventId }, randomUUID());
  assert.equal(f.store.mentionView("commons", eventId, "alice").state, "responded");
  assert.equal(f.store.mentionView("commons", other, "alice").state, "delivered", "only the answered mention resolves");
  // Ack after responding is a no-op view of the terminal state.
  const view = f.store.acknowledgeMention(f.keys.alice, "commons", eventId, null);
  assert.equal(view.state, "responded");
});

// --- Store: lazy timeout ----------------------------------------------------

test("expired mentions flip to timed_out lazily on read", t => {
  const f = setup(t);
  f.store.setMentionTimeout(f.keys.owner, "commons", 60_000, null);
  const eventId = post(f, "owner", "@alice quick?");
  assert.equal(f.store.mentionView("commons", eventId, "alice").state, "delivered");
  f.clock.now += 61_000;
  const listed = f.store.listMentions(f.keys.alice, "commons", {}, null);
  assert.equal(listed.mentions[0].state, "timed_out");
  assert.ok(listed.mentions[0].decidedAt, "terminal transition stamps decidedAt");
  assert.equal(f.store.mentionView("commons", eventId, "alice").state, "timed_out");
});

test("setMentionTimeout: owner-only with bounds", t => {
  const f = setup(t);
  assert.deepEqual(f.store.setMentionTimeout(f.keys.owner, "commons", 3_600_000, null),
    { roomId: "commons", timeoutMs: 3_600_000 });
  assert.throws(() => f.store.setMentionTimeout(f.keys.alice, "commons", 3_600_000, null),
    { status: 403, code: "owner_required" });
  for (const bad of [59_999, 86_400_001, 1.5, Number.NaN, "60000"]) {
    assert.throws(() => f.store.setMentionTimeout(f.keys.owner, "commons", bad, null),
      { status: 422, code: "invalid_mention_timeout" }, `rejects ${String(bad)}`);
  }
});

// --- Store: listing ----------------------------------------------------------

for (const representation of [null, "normalized-current-v1"]) {
  test(`${representation ?? "legacy"} listMentions: defaults to caller; owner may query another member`, t => {
    const f = setup(t, representation);
    post(f, "owner", "@alice one");
    post(f, "owner", "@bob two");
    const alice = f.store.listMentions(f.keys.alice, "commons", {}, null);
    assert.equal(alice.memberId, "alice");
    assert.equal(alice.mentions.length, 1);
    assert.equal(alice.mentions[0].state, "delivered");
    const ownerView = f.store.listMentions(f.keys.owner, "commons", { memberId: "bob" }, null);
    assert.equal(ownerView.memberId, "bob");
    assert.equal(ownerView.mentions.length, 1);
    assert.equal(ownerView.mentions[0].displayName, "Bobby Tables");
    assert.throws(() => f.store.listMentions(f.keys.alice, "commons", { memberId: "bob" }, null),
      { status: 403, code: "mention_forbidden" }, "non-owner cannot read another member's mentions");
    const filtered = f.store.listMentions(f.keys.alice, "commons", { state: "responded" }, null);
    assert.equal(filtered.mentions.length, 0, "state filter applies");
    assert.throws(() => f.store.listMentions(f.keys.alice, "commons", { state: "bogus" }, null),
      { status: 422, code: "invalid_mention_query" });
  });
}

// --- Store: chips on message views --------------------------------------------

test("eventsAfter attaches mention chips to message events in one batch", t => {
  const f = setup(t);
  const first = post(f, "owner", "@alice first");
  const second = post(f, "owner", "@alice @bob second");
  post(f, "owner", "plain message");
  const page = f.store.eventsAfter(f.keys.owner, "commons", 0, 100, null);
  const byId = new Map(page.events.map(({ event }) => [event.id, event]));
  assert.ok(Array.isArray(byId.get(first).mentions), "chip array present");
  assert.deepEqual(byId.get(first).mentions.map(m => m.memberId), ["alice"]);
  assert.deepEqual(byId.get(second).mentions.map(m => m.memberId).sort(), ["alice", "bob"]);
  assert.equal(byId.get(first).mentions[0].state, "delivered");
  const nonMessage = page.events.find(({ event }) => event.type !== T.MESSAGE_POSTED);
  if (nonMessage) assert.equal(nonMessage.event.mentions, undefined, "non-message events carry no chips");
});

for (const representation of [null, "normalized-current-v1"]) {
  test(`${representation ?? "legacy"} message events keep delivery state scoped to the sender and each recipient`, t => {
    const f = setup(t, representation);
    f.send("owner", T.MEMBER_ADDED, { memberId: "carol", displayName: "Carol", kind: "human", permissions: [] });
    f.keys.carol = f.store.issueAccessKey("commons", "carol");
    const body = "@bob @carol Please check the draft.";
    const message = post(f, "alice", body);
    const privateReply = f.send("bob", T.MESSAGE_POSTED, { body: "Private feedback", replyToId: message, toMemberId: "alice" }).event.id;
    const view = (viewer, compact = false) => {
      const { events } = f.store.eventsAfter(f.keys[viewer], "commons", 0, 100, { compact });
      const source = events.find(({ event }) => event.id === message).event;
      assert.equal(source.data.body, body);
      return source;
    };
    for (const compact of [false, true]) {
      const bob = { memberId: "bob", state: "responded" };
      const carol = { memberId: "carol", state: "delivered" };
      const states = event => event.mentions.map(({ memberId, state }) => ({ memberId, state }));
      assert.deepEqual(states(view("alice", compact)).sort((a, b) => a.memberId.localeCompare(b.memberId)), [bob, carol]);
      assert.deepEqual(states(view("bob", compact)), [bob]);
      assert.deepEqual(states(view("carol", compact)), [carol]);
      assert.equal(Object.hasOwn(view("owner", compact), "mentions"), false);
      const owner = f.store.eventsAfter(f.keys.owner, "commons", 0, 100, { compact });
      assert.ok(!owner.events.some(({ event }) => event.id === privateReply));
    }
  });
}

for (const representation of [null, "normalized-current-v1"]) {
  test(`${representation ?? "legacy"} canonical mention labels use only visible current message text`, t => {
    const f = setup(t, representation);
    const send = (messageId, body, extra = {}) => f.send("alice", T.MESSAGE_POSTED, { messageId, body, ...extra }).event.id;
    const exact = send("canonical-label-source", "<@bob> check the draft. <@missing> is an unknown identity.");
    const plain = send("plain-label-source", "@bob check this other draft.");
    f.store.dmConsents.request("commons", "alice", "bob", "Fixture direct conversation");
    f.store.dmConsents.decide("commons", "bob", "alice", "approve");
    const direct = send("private-label-source", "<@bob> a private draft", { toMemberId: "bob" });

    const events = (viewer, compact = false) => redactSelectedEventPage(f.store, "commons",
      f.store.eventsAfter(f.keys[viewer], "commons", 0, 100, { compact })).events;
    const at = (eventsPage, id) => eventsPage.find(({ event }) => event.id === id)?.event;
    const visible = events("owner");
    assert.deepEqual(at(visible, exact).mentions, [{ memberId: "bob", displayName: "Bobby Tables" }]);
    assert.equal(at(visible, plain).mentions, undefined, "ordinary names do not create label metadata");
    assert.equal(at(visible, direct), undefined, "a private source produces no label for another viewer");
    assert.equal(at(events("owner", true), exact).mentions, undefined, "compact reads omit presentation-only labels");
    assert.deepEqual(at(events("bob"), exact).mentions, [{ memberId: "bob", displayName: "Bobby Tables", state: "delivered" }]);

    f.send("alice", T.MESSAGE_EDITED, { messageId: "canonical-label-source", expectedMessageRevision: 0, body: "Revised for <@alice>." });
    const edited = at(events("owner"), exact);
    assert.equal(edited.data.body, "Revised for <@alice>.");
    assert.deepEqual(edited.mentions, [{ memberId: "alice", displayName: "Alice" }]);

    f.send("alice", T.MESSAGE_DELETED, { messageId: "canonical-label-source", expectedMessageRevision: 1 });
    const deleted = at(events("owner"), exact);
    assert.equal(deleted.data.body, null);
    assert.equal(deleted.mentions, undefined);
  });
}

// Production GET /api/rooms/:id/events?limit=100 returns 500 internal_error
// once the page is 100 message.posted rows. Durable Object SQL allows 100
// bound parameters; mention chips bound room_id plus every message id in one
// statement (101). limit=20 stayed under the cap. Node SQLite allows thousands
// of binds, so the suite has to enforce the platform cap itself.
test("a full page of 100 messages still returns when SQL rejects more than 100 binds", t => {
  const f = setup(t);
  const before = f.store.room("commons").sequence;
  const mentioned = post(f, "owner", "@alice on a full page");
  // Live chat is burst-limited. The injected clock refills the bucket
  // without waiting; the jump stays inside the mention timeout.
  for (let i = 1; i < 100; i += 1) {
    f.clock.now += 2000;
    post(f, "owner", `plain ${i}`);
  }
  const db = f.store.db, prepare = db.prepare.bind(db);
  db.prepare = sql => {
    const stmt = prepare(sql);
    const placeholders = (String(sql).match(/\?/g) || []).length;
    const limited = method => (...args) => {
      if (placeholders > 100 || args.length > 100) throw new Error(`too many SQL variables: ${Math.max(placeholders, args.length)}`);
      return method.apply(stmt, args);
    };
    return new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === "all" || prop === "get" || prop === "run" || prop === "iterate" || prop === "bind") return limited(target[prop]);
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
  };
  const page = f.store.eventsAfter(f.keys.alice, "commons", before, 100, null);
  const messages = page.events.filter(({ event }) => event.type === T.MESSAGE_POSTED);
  assert.equal(messages.length, 100);
  assert.equal(page.hasMore, false);
  const chip = page.events.find(({ event }) => event.id === mentioned);
  assert.deepEqual(chip.event.mentions.map(m => m.memberId), ["alice"]);
});
// --- HTTP routes ---------------------------------------------------------------

import { createRoomServer } from "../server/http.mjs";

async function serve(t) {
  const directory = mkdtempSync(join(tmpdir(), "project-room-mention-http-"));
  const store = new RoomStore(join(directory, "room.sqlite"));
  store.initialize(initialRoom("commons"));
  const ownerKey = store.issueAccessKey("commons", "owner");
  for (const [id, name] of [["alice", "Alice"], ["bob", "Bob"]]) {
    store.command(ownerKey, "commons", { id: randomUUID(), type: "member.added",
      data: { memberId: id, displayName: name, kind: "human", permissions: [] } });
  }
  const aliceKey = store.issueAccessKey("commons", "alice");
  const bobKey = store.issueAccessKey("commons", "bob");
  const server = createRoomServer({ store });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeStreams(); server.closeAllConnections(); await new Promise(r => server.close(r)); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, origin: `http://127.0.0.1:${server.address().port}`, ownerKey, aliceKey, bobKey };
}
async function httpPost(origin, path, body, token) {
  const res = await fetch(`${origin}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function httpGet(origin, path, token) {
  const res = await fetch(`${origin}${path}`, { headers: { Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const httpPostMessage = (origin, token, body) => httpPost(origin, "/api/rooms/commons/commands",
  { id: randomUUID(), type: "message.posted", data: { body } }, token);

test("HTTP: list, ack, and settings routes", async t => {
  const { origin, ownerKey, aliceKey, bobKey } = await serve(t);
  const msg = await httpPostMessage(origin, ownerKey, "hey @alice look at this");
  assert.equal(msg.status, 201, JSON.stringify(msg.json));
  const eventId = msg.json.event.id;

  const list = await httpGet(origin, "/api/rooms/commons/mentions", aliceKey);
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.equal(list.json.memberId, "alice");
  assert.equal(list.json.mentions.length, 1);
  assert.equal(list.json.mentions[0].state, "delivered");

  const forbidden = await httpGet(origin, "/api/rooms/commons/mentions?memberId=bob", aliceKey);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.error.code, "mention_forbidden");
  const ownerPeek = await httpGet(origin, "/api/rooms/commons/mentions?memberId=alice", ownerKey);
  assert.equal(ownerPeek.status, 200);
  assert.equal(ownerPeek.json.mentions.length, 1);

  const ack = await httpPost(origin, `/api/rooms/commons/mentions/${eventId}/ack`, {}, aliceKey);
  assert.equal(ack.status, 200, JSON.stringify(ack.json));
  assert.equal(ack.json.state, "acknowledged");
  const ackAgain = await httpPost(origin, `/api/rooms/commons/mentions/${eventId}/ack`, {}, aliceKey);
  assert.equal(ackAgain.status, 200, "idempotent");
  assert.equal(ackAgain.json.state, "acknowledged");

  const notYours = await httpPost(origin, `/api/rooms/commons/mentions/${eventId}/ack`, {}, bobKey);
  assert.equal(notYours.status, 403);
  assert.equal(notYours.json.error.code, "mention_not_yours");

  const plain = await httpPostMessage(origin, ownerKey, "no mentions here");
  const noRow = await httpPost(origin, `/api/rooms/commons/mentions/${plain.json.event.id}/ack`, {}, aliceKey);
  assert.equal(noRow.status, 404);
  assert.equal(noRow.json.error.code, "mention_not_found");

  const settings = await httpPost(origin, "/api/rooms/commons/mentions/settings", { timeoutMs: 3_600_000 }, ownerKey);
  assert.equal(settings.status, 200, JSON.stringify(settings.json));
  assert.equal(settings.json.timeoutMs, 3_600_000);
  const settingsForbidden = await httpPost(origin, "/api/rooms/commons/mentions/settings", { timeoutMs: 3_600_000 }, aliceKey);
  assert.equal(settingsForbidden.status, 403);
  const settingsBad = await httpPost(origin, "/api/rooms/commons/mentions/settings", { timeoutMs: 5 }, ownerKey);
  assert.equal(settingsBad.status, 422);

  const events = await httpGet(origin, "/api/rooms/commons/events?after=0&limit=100", aliceKey);
  assert.equal(events.status, 200);
  const mentioned = events.json.events.map(({ event }) => event).find(e => e.id === eventId);
  assert.ok(Array.isArray(mentioned.mentions), "chips ride on the message view");
  assert.equal(mentioned.mentions[0].memberId, "alice");
  assert.equal(mentioned.mentions[0].state, "acknowledged", "chip reflects the ack");
});

// --- COMMS-02: ambiguous-mention warnings -----------------------------------
// A posted @mention that could resolve to several members (or to none)
// silently reaches nobody. The message.posted response must warn the poster,
// naming the candidates, without blocking the post. Unambiguous mentions
// behave exactly as before (no warnings field).

test("mentionTargetWarnings: ambiguous handle names every candidate", () => {
  const members = {
    a: { displayName: "Instinct", active: true },
    b: { displayName: "Instinct", active: true },
    poster: { displayName: "Poster", active: true },
  };
  const warnings = mentionTargetWarnings(members, {}, "hey @Instinct what do you think?", "poster");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].handle, "Instinct");
  assert.equal(warnings[0].reason, "ambiguous");
  assert.deepEqual(warnings[0].candidates.map(c => c.memberId).sort(), ["a", "b"]);
});

test("mentionTargetWarnings: unknown handle reports not_member", () => {
  const members = { a: { displayName: "Alice", active: true } };
  const warnings = mentionTargetWarnings(members, {}, "hey @Zxqwv!", "a");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].handle, "Zxqwv");
  assert.equal(warnings[0].reason, "not_member");
  assert.deepEqual(warnings[0].candidates, []);
});

test("mentionTargetWarnings: unique, self, and mention-free text warn nothing", () => {
  const members = {
    me: { displayName: "Me", active: true },
    alice: { displayName: "Alice", active: true },
  };
  assert.deepEqual(mentionTargetWarnings(members, {}, "hey @Alice", "me"), []);
  assert.deepEqual(mentionTargetWarnings(members, {}, "hi @me", "me"), []);
  assert.deepEqual(mentionTargetWarnings(members, {}, "no mentions here", "me"), []);
  assert.deepEqual(mentionTargetWarnings(members, {}, "email bob@example.com", "me"), []);
  assert.deepEqual(mentionTargetWarnings(members, {}, "nothing @_silent here", "me"), []);
});

test("message.posted carries mentionWarnings for an ambiguous @mention", t => {
  const f = setup(t);
  // "Bobby Tables" and "Bobby Fisher" share the "Bobby" display-name prefix:
  // @Bobby can reach either member, so delivery silently reaches nobody.
  f.send("owner", T.MEMBER_ADDED, { memberId: "robert", displayName: "Bobby Fisher", kind: "human", permissions: [] });
  const result = f.send("alice", T.MESSAGE_POSTED, { body: "hey @Bobby, thoughts?" });
  assert.ok(result.event, "the post still lands");
  assert.ok(Array.isArray(result.mentionWarnings), "warnings ride on the response");
  assert.equal(result.mentionWarnings.length, 1);
  const [warning] = result.mentionWarnings;
  assert.equal(warning.reason, "ambiguous");
  assert.deepEqual(warning.candidates.map(c => c.memberId).sort(), ["bob", "robert"]);
});

test("message.posted omits mentionWarnings when every @mention resolves", t => {
  const f = setup(t);
  const result = f.send("alice", T.MESSAGE_POSTED, { body: "hey @bob, thoughts?" });
  assert.ok(result.event, "the post still lands");
  assert.ok(!("mentionWarnings" in result), "unambiguous posts carry no warnings field");
});

test("message.posted warns not_member for an unknown handle", t => {
  const f = setup(t);
  const result = f.send("alice", T.MESSAGE_POSTED, { body: "hey @Zxqwv, thoughts?" });
  assert.ok(result.event, "the post still lands");
  assert.equal(result.mentionWarnings?.length, 1);
  assert.equal(result.mentionWarnings[0].reason, "not_member");
});

test("a spaced display name is reachable as one joined handle", () => {
  const members = { a: { displayName: "QA Friend 7" }, o: { displayName: "Potter" } };
  for (const text of ["@QA Friend 7 hi", "@QA-Friend-7 hi", "@qa_friend_7 hi", "@QAFriend7, hi"]) {
    assert.deepEqual(resolveMentionTargetsInText(members, {}, text, "o"), ["a"], text);
  }
  assert.deepEqual(resolveMentionTargetsInText(members, {}, "@QA-Friend-77 hi", "o"), [], "no partial joined match");
});
