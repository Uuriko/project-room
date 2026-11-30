import { createHash } from "node:crypto";
import { buildReplyCommand } from "../client/reply-actions.mjs";
import { openGate } from "../packages/decision-gate/gate.mjs";
import { validId } from "../src/events.js";
import { isCurrentRoom, readCurrentRecord } from "./current-room-repository.mjs";
import { ServiceError } from "./service-error.mjs";

const fail = (status, code, message) => { throw new ServiceError(status,code,message); };
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const hidden = () => fail(404,"not_found","Decision delegation unavailable");

function account(store, token, roomId, binding) {
  if (process.env.ROOM_DECISION_GATE !== "1") hidden();
  const auth = store.authenticate(token,roomId,binding);
  if (auth.member.kind !== "human" || auth.kind !== "session" || auth.credentialScope !== "account-session" || !auth.account || auth.delegate)
    fail(403,"decision_forbidden","Use your bound account session to delegate an Ask.");
  return auth.member.id;
}

// Room-local installation configuration. Request bodies cannot override member
// IDs or vendor labels, and a team is only usable while its members are active.
export function decisionTeam(store, token, roomId, binding) {
  account(store,token,roomId,binding);
  let team;
  try {team = JSON.parse(process.env.ROOM_DECISION_TEAMS ?? "{}")[roomId];} catch {hidden();}
  if (!team || !Array.isArray(team.reviewers) || team.reviewers.length !== 2) hidden();
  const current = isCurrentRoom(store.db,roomId);
  function role(input) {
    if (!validId(input?.memberId) || !text(input.vendor,80)) hidden();
    const member = current ? readCurrentRecord(store.db,roomId,"members",input.memberId) : store.room(roomId).state.members[input.memberId];
    if (!member?.active || member.kind !== "agent") hidden();
    return {memberId:member.id,displayName:member.displayName || member.id,vendor:input.vendor.trim().toLowerCase()};
  }
  const roles = {primary:role(team.primary),builder:role(team.builder),reviewers:team.reviewers.map(role),standby:role(team.standby),
    fixer:role(team.fixer),verifier:role(team.verifier)};
  const dispatch = [roles.primary,roles.builder,...roles.reviewers,roles.standby];
  if (new Set(dispatch.map(v=>v.memberId)).size !== dispatch.length || roles.fixer.memberId===roles.verifier.memberId ||
      roles.reviewers[0].vendor===roles.reviewers[1].vendor) hidden();
  return roles;
}

export function teamRevision(team) { return digest(team); }

function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS decision_delegations (
    room_id TEXT NOT NULL, ask_id TEXT NOT NULL, request_key TEXT NOT NULL, requester TEXT NOT NULL,
    input_hash TEXT NOT NULL, plan TEXT NOT NULL, PRIMARY KEY(room_id,ask_id), UNIQUE(room_id,requester,request_key))`);
}

export function delegateDecision(store,token,roomId,binding,input) {
  const requester = account(store,token,roomId,binding);
  const {requestId,goal,settles,revision,evidence} = input;
  if (!validId(requestId) || !text(goal,1800) || !text(settles,512) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) ||
      !evidence || typeof evidence !== "object" || Array.isArray(evidence) || !Object.keys(evidence).length ||
      Object.keys(evidence).some(k=>!["diff","testOutput"].includes(k) || !text(evidence[k],8000)))
    fail(422,"invalid_delegation","Supply a goal, completion condition, full Git revision and shared diff or test output.");
  if (JSON.stringify({goal,settles,evidence}).length > 2600) fail(422,"delegation_brief_too_long","The shared brief must fit within 2,600 characters.");
  const hash=digest([goal,settles,revision,evidence.diff??null,evidence.testOutput??null]);
  return store.transaction(()=>{
    schema(store.db);
    const prior=store.db.prepare("SELECT ask_id,input_hash FROM decision_delegations WHERE room_id=? AND requester=? AND request_key=?").get(roomId,requester,requestId);
    if (prior) {
      if (prior.input_hash !== hash) fail(409,"decision_conflict","This request ID already refers to another Ask.");
      store.replyRequests.selected(token,roomId,prior.ask_id,{limit:1,expectedSessionBinding:binding});
      return {askId:prior.ask_id,duplicate:true};
    }
    const team=decisionTeam(store,token,roomId,binding);
    if (input.expectedTeam !== undefined && input.expectedTeam !== teamRevision(team))
      fail(409,"team_changed","The recipients changed. Review the team again.");
    const command=buildReplyCommand({roomId,memberId:requester},"room_request_reply",{requestId:"delegate-"+digest([roomId,requester,requestId]),toMemberId:team.primary.memberId,body:goal+"\n\nCompletion condition: "+settles+"\nRevision: "+revision});
    store.command(token,roomId,command,binding);
    const askId=command.data.messageId;
    const plan={...team,goal,settles,revision,evidence,unblocks:settles};
    openGate(store.db,{roomId,askId,authority:"requester",requesterId:requester,decisionOwnerId:requester,recipientId:team.primary.memberId,
      goal,revision,originalEvidence:evidence,unblocks:settles,reviewers:team.reviewers.map(r=>({actorId:r.memberId,vendor:r.vendor})),
      fixerId:team.fixer.memberId,verifierId:team.verifier.memberId});
    store.db.prepare("INSERT INTO decision_delegations VALUES(?,?,?,?,?,?)").run(roomId,askId,requestId,requester,hash,JSON.stringify(plan));
    return {askId,duplicate:false};
  });
}

export function isDelegation(db,roomId,askId) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='decision_delegations'").get()
    && !!db.prepare("SELECT 1 FROM decision_delegations WHERE room_id=? AND ask_id=?").get(roomId,askId);
}
