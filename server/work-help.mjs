import { WORK_HELP_UPDATED, helpFromEvent, validateHelp } from "../src/work-help.js";
import { PERMISSIONS, validId, WORK_REVISION_TYPES } from "../src/events.js";
import { HELP_OFFER_OPENED, HELP_OFFER_UPDATED, helpOfferFromEvent } from "../src/help-offers.js";

const own = (value, key) => value != null && Object.hasOwn(value, key);
const check = condition => { if (!condition) throw new Error("Help invitation history requires operator reconciliation"); };
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}` : JSON.stringify(value);
const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value?.[key]]));
const workFields = ["id", "title", "definitionOfDone", "mode", "accountableMemberId", "verifierMemberId",
  "independentVerificationRequired", "humanDecisionMakerId", "ownerDecisionRequired", "sourceMessageId", "state", "revision"];
const memberFields = ["id", "kind", "active", "revision", "permissions"];
const workFacts = item => ({ ...pick(item, workFields), receipt: item?.receipt ? pick(item.receipt, ["eventId", "evidenceVersion"]) : null });
const helpMap = state => Object.fromEntries(Object.entries(state.workItems ?? {}).filter(([, item]) => own(item, "helpWanted"))
  .map(([id, item]) => [id, validateHelp(item.helpWanted)]));
const mutations = new Set(WORK_REVISION_TYPES);
const offerTypes = new Set([HELP_OFFER_OPENED, HELP_OFFER_UPDATED]);
const transitions = { "work.accepted": "accepted", "work.started": "working", "work.blocked": "blocked",
  "work.blocker_resolved": "accepted", "work.completed": "completed", "work.superseded": "superseded" };

// Reconstruct only facts needed for help consent. Do not run legacy work through
// today's completion/verification authorization rules. Check both retained help
// events and their supporting facts, even when hidden by a projection checkpoint.
export function auditWorkHelp(state, history, checkpoint = null) {
  const events = history.map(row => ({ sequence: row.sequence, event: typeof row.body === "string" ? JSON.parse(row.body) : row.event }));
  const relevant = new Set(events.filter(row => row.event.type === WORK_HELP_UPDATED || offerTypes.has(row.event.type)).map(row => row.event.data.workItemId));
  check([...relevant].every(validId));
  if (!relevant.size) {
    check(!Object.keys(helpMap(state)).length);
    check(!own(state, "helpOffers"));
    if (checkpoint) {
      const saved = JSON.parse(checkpoint.projection);
      check(!Object.keys(helpMap(saved)).length && !own(saved, "helpOffers"));
    }
    return;
  }
  const projected = { room: null, members: {}, workItems: {} };
  const compare = actual => {
    const expected = helpMap(projected);
    workHelpAuditValue(helpMap(actual),expected);
    workHelpAuditValue(actual.helpOffers,projected.helpOffers);
    if (!Object.keys(expected).length) return;
    check(actual.room?.id === projected.room.id && actual.room.ownerId === projected.room.ownerId);
    const participants = new Set([projected.room.ownerId]);
    for (const id of Object.keys(expected)) {
      workHelpAuditValue(workFacts(actual.workItems?.[id]),workFacts(projected.workItems[id]));
      participants.add(projected.workItems[id].accountableMemberId);
    }
    for (const offer of Object.values(projected.helpOffers ?? {})) participants.add(offer.offererId);
    for (const id of participants) workHelpAuditValue(workHelpAuditMemberFacts(actual.members?.[id]),workHelpAuditMemberFacts(projected.members[id]));
  };
  let checkpointChecked = !checkpoint;
  if (checkpoint?.sequence === 0) { compare(JSON.parse(checkpoint.projection)); checkpointChecked = true; }
  for (const { sequence, event: e } of events) {
    const d = e.data;
    advanceWorkHelpMembers(projected,e);
    if (relevant.has(d.workItemId)) {
      const next=advanceWorkHelpWork(projected.workItems[d.workItemId],e);
      if(next!==undefined)projected.workItems[d.workItemId]=next;
      if (e.type === WORK_HELP_UPDATED) {
        const help = helpFromEvent(projected, e);
        projected.workItems[d.workItemId].helpWanted = help;
      }
      if (offerTypes.has(e.type)) {
        const offer = helpOfferFromEvent(projected, e);
        (projected.helpOffers ??= {})[offer.id] = offer;
      }
    }
    if (checkpoint && sequence === checkpoint.sequence) { compare(JSON.parse(checkpoint.projection)); checkpointChecked = true; }
  }
  check(checkpointChecked); compare(state);
}

// Exact historical supporting-fact rules shared with durable recovery. These
// deliberately retain this audit's historical policy, not current work policy.
export function advanceWorkHelpMembers(state,e) {
 const d=e.data;
    if (e.type === "room.created") { check(!state.room); state.room = { id: e.roomId, ownerId: d.ownerId }; }
    // The owner can change, and compare() holds actual.room.ownerId against
    // this one. Taking it from room.created alone meant the first
    // ownership.transferred in a room that uses help failed this audit
    // permanently - the same mistake auditCharters made, found the same way.
    if (e.type === "ownership.transferred") {
      check(state.room && validId(d.toMemberId) && own(state.members, d.toMemberId) && e.actorId === state.room.ownerId);
      // A transfer is not only a new ownerId. src/events.js transferOwnership
      // gives the new owner the full permission set and bumps their revision,
      // and strips manage_members and decide from an outgoing AGENT owner,
      // bumping theirs. compare() holds permissions and revision for every
      // participant, so all of it has to be replayed or none of it matches.
      const incomingOwner = state.members[d.toMemberId];
      const outgoingOwner = state.members[state.room.ownerId];
      incomingOwner.permissions = [...PERMISSIONS];
      incomingOwner.revision += 1;
      if (outgoingOwner && outgoingOwner.kind === "agent") {
        outgoingOwner.permissions = outgoingOwner.permissions.filter(name => !["manage_members", "decide"].includes(name));
        outgoingOwner.revision += 1;
      }
      state.room.ownerId = d.toMemberId;
    }
    if (["member.added", "member.joined_via_invitation"].includes(e.type)) {
      check(validId(d.memberId) && !own(state.members, d.memberId) && Array.isArray(d.permissions));
      state.members[d.memberId] = { id: d.memberId, kind: e.type === "member.added" ? d.kind : "human",
        active: true, revision: 0, permissions: d.permissions };
    }
    if (e.type === "member.access_changed") {
      check(validId(d.memberId)); const person = state.members[d.memberId];
      check(person && typeof d.active === "boolean" && Array.isArray(d.permissions) && d.expectedMemberRevision === person.revision);
      Object.assign(person, { active: d.active, permissions: d.permissions, revision: person.revision + 1 });
    }

}
export function advanceWorkHelpWork(previous,e) {
 const d=e.data; let item=previous;
      if (e.type === "work.proposed") {
        check(item===undefined);
        item = { id: d.workItemId, title: d.title, definitionOfDone: d.definitionOfDone,
          accountableMemberId: d.accountableMemberId, mode: d.mode || "read", verifierMemberId: d.verifierMemberId || null,
          independentVerificationRequired: d.independentVerificationRequired === true, humanDecisionMakerId: d.humanDecisionMakerId || null,
          ownerDecisionRequired: d.ownerDecisionRequired === true, sourceMessageId: d.sourceMessageId || null,
          state: "proposed", revision: 0, receipt: null };
      }
      if (mutations.has(e.type)) {
        const verdictWithoutExpectedRevision = e.type === "work.verdict_published" && d.expectedRevision == null;
        check(item && (verdictWithoutExpectedRevision || d.expectedRevision === item.revision));
        if (transitions[e.type]) item.state = transitions[e.type];
        if (e.type === "work.completed") item.receipt = { eventId: e.id, evidenceVersion: d.evidenceVersion };
        if (e.type === "verification.recorded" && d.result === "fail" && d.completionEventId === item.receipt?.eventId
          && d.evidenceVersion === item.receipt?.evidenceVersion) item.state = "blocked";
        if (e.type === "owner.decision_recorded" && d.decision !== "approved") item.state = "blocked";
        item.revision++;
      }

 return item;
}
export const workHelpAuditWorkFacts=workFacts;
export const workHelpAuditMemberFacts=value=>pick(value,memberFields);
export const workHelpAuditValue=(actual,expected)=>check(canonical(actual)===canonical(expected));
export const workHelpAuditHelp=item=>own(item,'helpWanted')?validateHelp(item.helpWanted):undefined;
