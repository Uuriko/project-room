import { createHash } from "node:crypto";
import { buildReplyCommand } from "../client/reply-actions.mjs";
import { recordReview } from "../packages/decision-gate/gate.mjs";
import { sourceCurrent } from "./decision-execution.mjs";
import { isCurrentRoom, readCurrentRecord } from "./current-room-repository.mjs";
import { mcpOAuthToolAllowed } from "./mcp-oauth.mjs";
import { ServiceError } from "./service-error.mjs";

const fail=(status,code,message)=>{throw new ServiceError(status,code,message);};
const unavailable=()=>fail(404,"not_found","Decision assignment unavailable");
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const exists=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const role=slot=>slot==="builder" ? "builder" : "reviewer";
const text=(v,max)=>typeof v==="string" && v.trim() && v.length<=max;
function canWork(auth,tools) {
  if (auth.member.kind!=="agent") return false;
  if (auth.kind==="oauth-agent") return tools.every(tool=>mcpOAuthToolAllowed(tool,auth.oauthScopes));
  if (auth.kind==="api-key") return (auth.apiKeyScopes??[]).some(scope=>["rooms:*","rooms:write"].includes(scope));
  return true;
}
function assignmentTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS decision_role_asks (
    room_id TEXT NOT NULL, original_id TEXT NOT NULL, revision TEXT NOT NULL, slot TEXT NOT NULL,
    member_id TEXT NOT NULL, vendor TEXT NOT NULL, child_id TEXT NOT NULL, context_id TEXT NOT NULL,
    original_context TEXT NOT NULL, deadline INTEGER NOT NULL, state TEXT NOT NULL,
    first_activity INTEGER, reason TEXT,
    PRIMARY KEY(room_id,child_id), UNIQUE(room_id,original_id,revision,slot,member_id))`);
}
// Called only after authorization on the original decision. The requester
// can see the team and timing it approved without reading role conversations.
export function decisionAssignmentReceipts(store,roomId,askId,revision) {
  const db=store.db;
  if (!exists(db,"decision_role_asks")) return [];
  const rows=db.prepare("SELECT * FROM decision_role_asks WHERE room_id=? AND original_id=? AND revision=? ORDER BY rowid").all(roomId,askId,revision);
  return rows.map(row=>{
    let state=row.state,reason=row.reason;
    if (state==="unresponsive") {
      const child=isCurrentRoom(db,roomId) ? readCurrentRecord(db,roomId,"replyRequests",row.child_id) : store.room(roomId).state.replyRequests[row.child_id];
      if (child?.status==="answered") {state="superseded";reason="Late result after pickup deadline";}
    }
    const member=isCurrentRoom(db,roomId) ? readCurrentRecord(db,roomId,"members",row.member_id) : store.room(roomId).state.members[row.member_id];
    return {role:role(row.slot),memberId:row.member_id,displayName:member?.displayName ?? row.member_id,vendor:row.vendor,askId:row.child_id,state,
      deadlineAt:row.deadline,firstActivityAt:row.first_activity,reason};
  });
}
function source(db,roomId,askId) {
  if (!exists(db,"decision_delegations")) return;
  const row=db.prepare(`SELECT d.plan,g.state FROM decision_delegations d
    JOIN ask_decision_gates g USING(room_id,ask_id) WHERE room_id=? AND ask_id=?`).get(roomId,askId);
  return row && {plan:JSON.parse(row.plan),gate:JSON.parse(row.state)};
}
function childGrant(store,row,request) {
  return request.id===row.child_id && request.contextEventId===row.context_id &&
    sourceCurrent(store,{roomId:row.room_id,askId:row.child_id,requesterId:request.requesterId,recipientId:row.member_id},
      row.context_id,request.status==="answered" ? request.responseMessageId : null);
}
function workingTime(request) {
  const at=request.workingAt ?? (request.progressState==="working" ? request.lastActivityAt : null);
  return at ? Date.parse(at) : null;
}
function marker(row,evidence) {
  return {askId:row.original_id,assignmentAskId:row.child_id,role:role(row.slot),memberId:row.member_id,
    vendor:row.vendor,revision:row.revision,deadlineAt:row.deadline,evidence};
}
// Only reached after Room's selected Ask authorization. Avoid recursive selected reads.
export function selectedDelegationAssignment(store,token,roomId,selected,sessionBinding=null) {
  const request=selected.request,db=store.db;
  if (process.env.ROOM_DECISION_GATE!=="1" || !request || request.status!=="open" ||
      selected.viewerId!==request.recipientId || !exists(db,"decision_role_asks")) return null;
  const row=db.prepare("SELECT * FROM decision_role_asks WHERE room_id=? AND child_id=?").get(roomId,request.id);
  if (!row || !["pending","active"].includes(row.state) || row.member_id!==selected.viewerId) return null;
  const auth=store.authenticate(token,roomId,sessionBinding);
  if (auth.member.id!==row.member_id || !canWork(auth,["room_read_request","room_progress_request","room_respond_to_request"])) return null;
  const {plan,gate}=source(db,roomId,row.original_id)??{};
  if (!gate || gate.status!=="pending" || gate.revision!==row.revision || gate.recipientId!==request.requesterId ||
      !sourceCurrent(store,gate,row.original_context) || !childGrant(store,row,request)) return null;
  const started=workingTime(request);
  if (row.state==="pending" && store.now()>=row.deadline && !(started!==null && started<row.deadline)) return null;
  return marker(row,plan.evidence);
}

function reportFrom(selected,row) {
  const request=selected.request;
  if (request.status!=="answered" || request.terminalActorId!==row.member_id) return null;
  const answer=selected.page.items.find(item=>item.kind==="answered" && item.message?.id===request.responseMessageId);
  if (!answer || answer.message.deletedAt || answer.actorId!==row.member_id) return null;
  let value;
  try {value=JSON.parse(answer.message.body);} catch {return null;}
  if (!value || typeof value!=="object" || Object.keys(value).length!==4 || value.forAsk!==row.original_id ||
      value.revision!==row.revision || !text(value.claim,1800) || !text(value.evidence,2800)) return null;
  return {claim:value.claim,evidence:value.evidence};
}

export function advanceDelegation(store,token,roomId,askId,input,binding=null) {
  if (process.env.ROOM_DECISION_GATE!=="1") unavailable();
  if (input?.action!=="advance" || Object.keys(input).length!==2 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.expectedRevision))
    fail(422,"invalid_delegation","Supply the current revision and advance action");
  return store.transaction(()=>{
    const db=store.db,auth=store.authenticate(token,roomId,binding);
    if (!canWork(auth,["room_request_reply","room_record_decision"])) unavailable();
    const select=id=>store.replyRequests.selected(token,roomId,id,{view:"compact",limit:50,expectedSessionBinding:binding});
    const original=select(askId).request;
    const {plan,gate}=source(db,roomId,askId)??{};
    const primary=auth.member.id;
    if (!gate || original.recipientId!==primary || plan.primary.memberId!==primary || gate.recipientId!==primary ||
        !sourceCurrent(store,gate,original.openingEventId)) unavailable();
    if (gate.revision!==input.expectedRevision || gate.revision!==plan.revision)
      fail(409,"decision_conflict","Refresh the delegated revision");
    assignmentTable(db);
    const key=[roomId,askId,gate.revision];
    const rows=()=>db.prepare("SELECT * FROM decision_role_asks WHERE room_id=? AND original_id=? AND revision=? ORDER BY rowid").all(...key);
    const now=store.now();
    const init=(slot,seat)=>{
      const requestId="role-"+hash([...key,slot,seat.memberId]);
      const packet=[role(slot)==="builder" ? "Build or reproduce the requested change and check the completion condition." :
        "Independently review the specified revision. State what you actually observed.",
        "Goal: "+plan.goal,"Completion condition: "+plan.settles,"Revision: "+gate.revision,
        "Shared evidence: "+JSON.stringify(plan.evidence),
        "Your formal answer publishes the claim and evidence to the original Ask's requester and primary agent.",
        "Reply as JSON: "+JSON.stringify({forAsk:askId,revision:gate.revision,claim:"your shareable finding (up to 1800 characters)",evidence:"your shareable observed evidence (up to 2800 characters)"})];
      const command=buildReplyCommand({roomId,memberId:primary},"room_request_reply",{requestId,toMemberId:seat.memberId,body:packet.join("\n\n")});
      const result=store.command(token,roomId,command,binding);
      db.prepare("INSERT INTO decision_role_asks VALUES(?,?,?,?,?,?,?,?,?,?,'pending',NULL,NULL)")
        .run(...key,slot,seat.memberId,seat.vendor,command.data.messageId,result.event.id,original.openingEventId,store.now()+10000);
    };
    const set=(row,state,reason=null,first=null)=>db.prepare("UPDATE decision_role_asks SET state=?,reason=?,first_activity=coalesce(first_activity,?) WHERE room_id=? AND child_id=?")
      .run(state,reason,first,roomId,row.child_id);
    const summary=()=>({status:source(db,roomId,askId).gate.status,assignments:decisionAssignmentReceipts(store,...key)});
    if (gate.status!=="pending") return summary();
    if (rows().length===0) {
      init("builder",plan.builder);
      plan.reviewers.forEach((seat,i)=>init("reviewer"+i,seat));
      return summary();
    }
    const reports=new Map(),silent=[];
    for (const row of rows()) {
      let selected;
      try {selected=select(row.child_id);} catch (err) {if (![403,404,409].includes(err.status)) throw err;}
      const request=selected?.request;
      if (!request || !childGrant(store,row,request)) {
        if (["pending","active","completed"].includes(row.state)) set(row,"unavailable","Assignment access or context changed");
        continue;
      }
      if (row.state==="unresponsive" && request.status==="answered") set(row,"superseded","Late result after pickup deadline");
      if (!["pending","active","completed"].includes(row.state)) continue;
      if (row.state==="pending") {
        const started=workingTime(request) ?? (request.status==="answered" ? Date.parse(request.closedAt) : null);
        if (started!==null && started<row.deadline) set(row,"active",null,started);
        else if (now>=row.deadline) {set(row,"unresponsive","No recipient work or result within 10 seconds");silent.push(row);continue;}
      }
      if (request.status==="answered") {
        const report=reportFrom(selected,row);
        if (!report) {set(row,"unavailable","Formal result lacks a visible, shareable report for this Ask and revision");continue;}
        set(row,"completed");
        reports.set(row.slot,{row,report});
      }
    }
    const current=rows();
    if (!current.some(row=>row.member_id===plan.standby.memberId)) {
      const replace=current.find(row=>row.state==="unresponsive" && (row.slot==="builder" ||
        gate.reviewers[1-Number(row.slot.slice(-1))].vendor!==plan.standby.vendor));
      if (replace) {
        init(replace.slot,plan.standby);
        if (replace.slot!=="builder") {
          gate.reviewers[Number(replace.slot.slice(-1))]={actorId:plan.standby.memberId,vendor:plan.standby.vendor};
          db.prepare("UPDATE ask_decision_gates SET state=? WHERE room_id=? AND ask_id=?").run(JSON.stringify(gate),roomId,askId);
        }
      }
    }
    for (const missed of silent) {
      const replacement=rows().find(row=>row.slot===missed.slot && row.member_id!==missed.member_id && row.state==="pending");
      const detail=replacement ? replacement.member_id+" is taking this assignment." : "No eligible standby is available for this role.";
      for (const actor of new Set([plan.builder.memberId,...plan.reviewers.map(r=>r.memberId),plan.standby.memberId])) {
        if (store.dmConsents.deniedDirection(roomId,primary,actor)) continue;
        const member=isCurrentRoom(db,roomId) ? readCurrentRecord(db,roomId,"members",actor) : store.room(roomId).state.members[actor];
        if (!member?.active) continue;
        const id="notice-"+hash([...key,missed.child_id,actor]);
        store.command(token,roomId,{id,type:"message.posted",data:{messageId:id,toMemberId:actor,
          body:"The "+role(missed.slot)+" assignment to "+missed.member_id+" had no verified pickup in 10 seconds. "+detail}},binding);
      }
    }
    if (reports.size===3) {
      for (const slot of ["reviewer0","reviewer1"]) {
        const {row,report}=reports.get(slot);
        recordReview(db,{roomId,askId,actorId:row.member_id,vendor:row.vendor,revision:gate.revision,...report});
      }
    }
    return summary();
  });
}
