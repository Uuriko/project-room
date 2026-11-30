import { createHash } from "node:crypto";
import { buildReplyCommand } from "../client/reply-actions.mjs";
import { claimFix, verifyFix } from "../packages/decision-gate/gate.mjs";
import { mcpOAuthToolAllowed } from "./mcp-oauth.mjs";
import { isCurrentRoom, readCurrentMessage, readCurrentRecord } from "./current-room-repository.mjs";
import { messageRepository } from "./message-repository.mjs";
import { messageInHistory } from "./history-visibility.mjs";
import { ServiceError } from "./service-error.mjs";

const reject = (status, code, message) => { throw new ServiceError(status, code, message); };
const missing = () => reject(404, "not_found", "Decision assignment unavailable");
const conflict = () => reject(409, "decision_conflict", "Refresh this assignment and its revision");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const commit = value => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
function excerpt(value,limit=1800) {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    reject(422, "invalid_evidence", "Supply a shareable excerpt of up to " + limit + " characters");
  return value;
}

function table(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ask_decision_execution (
    room_id TEXT NOT NULL, ask_id TEXT NOT NULL, decision_id TEXT NOT NULL,
    original_context TEXT NOT NULL, fix_ask TEXT NOT NULL, brief_hash TEXT NOT NULL, verify_ask TEXT, fixed_revision TEXT,
    submission_hash TEXT, verification_hash TEXT, return_id TEXT, return_hash TEXT,
    PRIMARY KEY(room_id,ask_id,decision_id));
    CREATE INDEX IF NOT EXISTS decision_fix_ask ON ask_decision_execution(room_id,fix_ask);
    CREATE INDEX IF NOT EXISTS decision_verify_ask ON ask_decision_execution(room_id,verify_ask)`);
}

function pointer(roomId, askId, decisionId, revision, action, requiredInput, extra = {}) {
  const path = "/api/rooms/" + encodeURIComponent(roomId) + "/decision-gates/" + encodeURIComponent(askId) + "/execution";
  return {method:"POST", path, body:{action,decisionId,expectedRevision:revision,...extra}, requiredInput};
}

// The caller has already authorized the original Ask and its decision.
export function decisionExecutionNext(view, selected) {
  if (!view.decision || selected?.viewerId !== selected?.request?.recipientId || !selected?.request ||
      selected.request.status !== "open" || selected.request.id !== view.askId || selected.roomId !== view.roomId) return null;
  const args = [view.roomId, view.askId, view.decision.requestId, view.revision];
  if (view.status === "approved") return pointer(...args,"dispatch_fix",["brief"]);
  if (view.status === "complete") {
    const basis = selected.current?.answerBasis;
    return pointer(...args,"return_result",basis ? [] : ["answerBasis"],basis ? {answerBasis:basis} : {});
  }
  return null;
}

// Check the source grant without authenticating as its requester or reading its
// text into any generated role packet. A correction or withdrawal stops old work.
export function visibleOpening(store, roomId, id) {
  const opening=isCurrentRoom(store.db,roomId) ? readCurrentMessage(store.db,roomId,id)?.value
    : messageRepository(store,roomId).get(id);
  return opening && !opening.deletedAt ? opening : null;
}
export function sourceCurrent(store, gate, contextId, returned = null, viewerId = null) {
  const {roomId,askId,recipientId,requesterId} = gate;
  const current = isCurrentRoom(store.db,roomId);
  const legacy = current ? null : store.room(roomId).state;
  const record = (domain,id) => current ? readCurrentRecord(store.db,roomId,domain,id) : legacy[domain]?.[id];
  const request = record("replyRequests",askId);
  if (!request || request.requesterId !== requesterId || request.recipientId !== recipientId ||
      !(request.status === "open" || returned && request.responseMessageId === returned && visibleOpening(store,roomId,returned)) ||
      request.contextEventId !== (contextId ?? request.openingEventId)) return false;
  const opening = visibleOpening(store,roomId,askId);
  const readers=viewerId ? [viewerId] : [requesterId,recipientId];
  return !!opening && !opening.deletedAt && readers.every(id => record("members",id)?.active &&
    messageInHistory(opening,store.historyFloor(roomId,id))) && !store.dmConsents.deniedDirection(roomId,recipientId,requesterId) &&
    !store.dmConsents.deniedDirection(roomId,requesterId,recipientId);
}

function tableExists(db,name) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(name);
}

// A server-side pointer is bound to the selected, authenticated original or
// registered child Ask. Never derive executable actions from a message body.
export function selectedExecutionAction(store, token, roomId, selected, sessionBinding = null) {
  if (globalThis.process?.env?.ROOM_DECISION_GATE !== "1" || selected.request.status !== "open" ||
      selected.request.recipientId !== selected.viewerId || !tableExists(store.db,"ask_decision_gates")) return null;
  const auth = store.authenticate(token,roomId,sessionBinding);
  if (auth.member.kind !== "agent" || auth.member.id !== selected.viewerId || !canExecute(auth)) return null;
  const db=store.db, id=selected.request.id, rolesExist=tableExists(db,"ask_decision_execution");
  const original=db.prepare("SELECT state FROM ask_decision_gates WHERE room_id=? AND ask_id=?").get(roomId,id);
  let row = !original && rolesExist && db.prepare("SELECT * FROM ask_decision_execution WHERE room_id=? AND (fix_ask=? OR verify_ask=?)").get(roomId,id,id);
  const record=original ?? (row && db.prepare("SELECT state FROM ask_decision_gates WHERE room_id=? AND ask_id=?").get(roomId,row.ask_id));
  if (!record) return null;
  const gate=JSON.parse(record.state);
  if (!gate.decision) return null;
  const args=[roomId,gate.askId,gate.decision.requestId,gate.revision];
  if (original) {
    const binding=rolesExist && db.prepare("SELECT * FROM ask_decision_execution WHERE room_id=? AND ask_id=? AND decision_id=?").get(roomId,id,gate.decision.requestId);
    if (!sourceCurrent(store,gate,binding?.original_context ?? selected.request.contextEventId)) return null;
    if (binding && binding.fix_ask===id && !binding.verify_ask) row=binding;
    else {
      if (binding && gate.status==="approved") return null;
      return decisionExecutionNext(gate,selected);
    }
  }
  if (gate.decision.requestId !== row.decision_id || !visibleOpening(store,roomId,id) || !sourceCurrent(store,gate,row.original_context)) return null;
  const basis=selected.current?.answerBasis;
  const required = names => basis ? names : [...names,"answerBasis"];
  const extra = basis ? {answerBasis:basis} : {};
  if (id === row.fix_ask && gate.fixerId === selected.viewerId && !row.verify_ask) {
    if (gate.status === "approved") return pointer(...args,"claim_fix",["observedRevision"]);
    if (gate.status === "active") return pointer(...args,"submit_fix",required(["fixedRevision","evidence"]),extra);
  }
  if (id === row.verify_ask && gate.verifierId === selected.viewerId && gate.status === "active")
    return pointer(...args,"verify_fix",required(["verdict","evidence"]),{...extra,fixedRevision:row.fixed_revision});
  return null;
}

function canExecute(auth) {
  if (auth.kind === "oauth-agent") return ["room_record_decision","room_request_reply"].every(t=>mcpOAuthToolAllowed(t,auth.oauthScopes));
  if (auth.kind === "api-key") return (auth.apiKeyScopes ?? []).some(s=>s==="rooms:*" || s==="rooms:write");
  return true;
}

const fields = {
  dispatch_fix:["brief"], claim_fix:["observedRevision"], submit_fix:["fixedRevision","evidence","answerBasis"],
  verify_fix:["fixedRevision","evidence","verdict","answerBasis"], return_result:["answerBasis"],
};
const own = (obj,key) => Object.hasOwn(obj,key);
function validate(input) {
  if (!input || !own(fields,input.action)) reject(422,"invalid_execution","Unknown execution action");
  const names = ["action","decisionId","expectedRevision",...fields[input.action]];
  if (Object.keys(input).length !== names.length || !names.every(k=>own(input,k)) ||
      typeof input.decisionId !== "string" || !input.decisionId || !commit(input.expectedRevision))
    reject(422,"invalid_execution","Supply the exact execution action fields");
  if (own(input,"observedRevision") && !commit(input.observedRevision) || own(input,"fixedRevision") && !commit(input.fixedRevision))
    reject(422,"invalid_revision","Supply the full revision");
  if (own(input,"evidence")) excerpt(input.evidence);
  if (own(input,"brief")) excerpt(input.brief,4096);
  if (own(input,"verdict") && input.verdict !== "passed") reject(422,"verification_required","Only passing evidence completes verification");
  if (own(input,"answerBasis")) {
    const b = input.answerBasis;
    if (!b || Object.keys(b).length!==3 || !Number.isSafeInteger(b.expectedRequestRevision) ||
        !Number.isSafeInteger(b.contextSequence) || typeof b.contextEventId!=="string")
      reject(422,"invalid_answer_basis","Use the exact basis from your completed selected Ask read");
  }
}

export function executeDecision(store, token, roomId, askId, input, sessionBinding = null) {
  if (globalThis.process?.env?.ROOM_DECISION_GATE !== "1") missing();
  validate(input);
  return store.transaction(() => {
    const auth = store.authenticate(token,roomId,sessionBinding);
    if (auth.member.kind !== "agent") missing();
    if (!canExecute(auth)) reject(403,"insufficient_scope","Decision execution requires decision and chat write grants");

    const db = store.db, actor = auth.member.id, identity = {roomId,memberId:actor};
    const {action,decisionId,expectedRevision} = input;
    const pathArgs = [roomId, askId, decisionId, expectedRevision];
    const key = [roomId,askId,decisionId];
    const read = id => store.replyRequests.selected(token,roomId,id,{view:"compact", limit:1, expectedSessionBinding:sessionBinding});
    // Selected role Asks, created by the authorized delegator, are the grants.
    // Reading or writing one never requires borrowing the parent's identity.
    const coordinator = action === "dispatch_fix" || action === "return_result";
    const original = coordinator ? read(askId) : null;
    if (original && original.request.recipientId !== actor) missing();
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ask_decision_gates' AND type='table'").get()) missing();
    table(db);
    const binding = db.prepare("SELECT * FROM ask_decision_execution WHERE room_id=? AND ask_id=? AND decision_id=?").get(...key);
    if (!coordinator && !binding) missing();
    const grantId = action === "verify_fix" ? binding?.verify_ask : binding?.fix_ask;
    if (!coordinator && !grantId) missing();
    const grant = original ?? read(grantId);
    if (grant.request.recipientId !== actor || !visibleOpening(store,roomId,grant.request.id)) missing();
    const row = db.prepare("SELECT state FROM ask_decision_gates WHERE room_id=? AND ask_id=?").get(roomId,askId);
    if (!row) missing();
    const gate = JSON.parse(row.state);
    if (actor !== (coordinator ? gate.recipientId : action === "verify_fix" ? gate.verifierId : gate.fixerId)) missing();
    if (gate.decision?.requestId !== decisionId || gate.revision !== expectedRevision) conflict();
    if (!sourceCurrent(store,gate,binding?.original_context ?? original?.request.contextEventId,binding?.return_id)) missing();
    const basis = input.answerBasis;
    const fingerprint = hash([action,decisionId,expectedRevision,input.fixedRevision,input.evidence,input.verdict,
      basis?.expectedRequestRevision,basis?.contextEventId,basis?.contextSequence]);
    const tag = "execution-" + hash(key);
    const write = (name,args) => {
      const command = buildReplyCommand(identity,name,args);
      store.command(token,roomId,command,sessionBinding);
      return command.data.messageId;
    };
    function issue(role,toMemberId,body) {
      return write("room_request_reply",{requestId:tag+"-"+role,toMemberId,body});
    }
    function answer(kind,body) {
      if (grant.request.status !== "open") conflict();
      return write("room_respond_to_request",{requestId:tag+"-"+kind,responseToRequestId:grant.request.id,
        toMemberId:grant.request.requesterId,workItemId:grant.request.workItemId ?? null,
        responseOutcome:"answered",...input.answerBasis,body});
    }
    if (action === "dispatch_fix") {
      if (original.request.status !== "open") conflict();
      if (binding) {
        if (binding.brief_hash !== hash(input.brief)) conflict();
        return {status:gate.status,assignmentAskId:binding.fix_ask,duplicate:true};
      }
      if (gate.status !== "approved") conflict();
      const id = gate.fixerId === actor ? askId : issue("fix",gate.fixerId,input.brief);
      db.prepare("INSERT INTO ask_decision_execution(room_id,ask_id,decision_id,original_context,fix_ask,brief_hash) VALUES(?,?,?,?,?,?)")
        .run(...key,original.request.contextEventId,id,hash(input.brief));
      return {status:"assigned",assignmentAskId:id};
    }
    if (action === "claim_fix") {
      if (grant.request.status !== "open" || gate.fix && gate.fix.revision !== input.observedRevision) conflict();
      const result = claimFix(db,{roomId,askId,actorId:actor,decisionId,expectedRevision,observedRevision:input.observedRevision});
      return {...result,...(result.status === "active" ? {nextAction:pointer(...pathArgs,"submit_fix",fields.submit_fix)} : {})};
    }
    if (action === "submit_fix") {
      if (binding.verify_ask) {
        if (binding.submission_hash !== fingerprint) conflict();
        return {status:"awaiting_verification",assignmentAskId:binding.verify_ask,duplicate:true};
      }
      if (gate.status !== "active" || gate.fix?.decisionId !== decisionId || expectedRevision === input.fixedRevision) conflict();
      if (grant.request.id !== askId) answer("fixed","Fix revision " + input.fixedRevision + "\n" + input.evidence);
      else if (grant.request.status!=="open" || grant.request.revision!==input.answerBasis.expectedRequestRevision
        || grant.current.contextEventId!==input.answerBasis.contextEventId || grant.current.contextSequence!==input.answerBasis.contextSequence) conflict();
      const id = issue("verify",gate.verifierId,"Independently verify revision " + input.fixedRevision +
        ". Record a passing verdict only after checking the change. Fixer evidence:\n" + input.evidence);
      db.prepare("UPDATE ask_decision_execution SET verify_ask=?,fixed_revision=?,submission_hash=? WHERE room_id=? AND ask_id=? AND decision_id=?")
        .run(id,input.fixedRevision,fingerprint,...key);
      return {status:"awaiting_verification",assignmentAskId:id};
    }
    if (action === "verify_fix") {
      if (binding.verification_hash) {
        if (binding.verification_hash !== fingerprint) conflict();
        return {status:"complete",duplicate:true};
      }
      if (binding.fixed_revision !== input.fixedRevision) conflict();
      answer("verified","Verified revision " + input.fixedRevision + "\n" + input.evidence);
      verifyFix(db,{roomId,askId,actorId:actor,revision:input.fixedRevision,evidence:input.evidence});
      db.prepare("UPDATE ask_decision_execution SET verification_hash=? WHERE room_id=? AND ask_id=? AND decision_id=?")
        .run(fingerprint,...key);
      return {status:"complete"};
    }
    if (!binding?.verification_hash || gate.status !== "complete" || gate.verified?.revision !== binding.fixed_revision) conflict();
    if (binding.return_id) {
      if (binding.return_hash !== fingerprint || grant.request.responseMessageId !== binding.return_id) conflict();
      return {status:"returned",messageId:binding.return_id,duplicate:true};
    }
    const id = answer("returned","Verified revision " + gate.verified.revision + "\n" + gate.verified.evidence);
    db.prepare("UPDATE ask_decision_execution SET return_id=?,return_hash=? WHERE room_id=? AND ask_id=? AND decision_id=?")
      .run(id,fingerprint,...key);
    return {status:"returned",messageId:id};
  });
}
