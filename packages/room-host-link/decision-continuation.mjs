// The saved connection and Hub projection determine the action. Messages,
// quoted transcripts and model output never supply a URL or a credential.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { isAbsolute } from "node:path";
import { isRequestEligible } from "../../client/request-runner.mjs";
import { validId } from "../../src/events.js";

const commit = value => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const actions = new Set(["dispatch_fix","claim_fix","submit_fix","verify_fix","return_result"]);

export function executionPointer(selected, config) {
  const pointer = selected.decisionExecution;
  if (!pointer) return null;
  const path = pointer.path?.split("/");
  if (pointer.method !== "POST" || path?.length !== 7 || path[0] !== "" || path[1] !== "api" || path[2] !== "rooms" ||
      path[3] !== encodeURIComponent(config.roomId) || path[4] !== "decision-gates" || !validId(path[5]) || path[6] !== "execution" ||
      !actions.has(pointer.body?.action) || !validId(pointer.body.decisionId) || !commit(pointer.body.expectedRevision))
    throw new Error("Invalid decision execution projection");
  return {askId:path[5],body:pointer.body};
}

function checkScope(client,config,selected,askId) {
  if (client.origin !== config.origin || client.roomId !== config.roomId || client.memberId !== config.memberId ||
      selected.roomId !== config.roomId || selected.viewerId !== config.memberId || selected.request?.id !== askId ||
      selected.request.recipientId !== config.memberId || !Object.hasOwn(config,"workItemId") ||
      selected.request.workItemId !== config.workItemId || !Array.isArray(config.allowedRequesterIds) ||
      !config.allowedRequesterIds.includes(selected.request.requesterId))
    throw new Error("Decision is outside the configured Host scope");
}

// One scheduler tick on the authenticated primary. Posting a dispatch is safe
// to repeat with the same decision ID, and the Hub owns the result receipt.
export async function continuePrimaryDecision({client,config,askId,signal}) {
  const selected = await client.readDecisionAsk(askId);
  checkScope(client,config,selected,askId);
  if (selected.request.status !== "open") {
    if (selected.request.status === "answered" && config.journal) {
      const {dispatchSelectedHost}=await import("./scoped-wake.mjs");
      await dispatchSelectedHost({client,config,selected,signal});
    }
    return {status:selected.request.status};
  }
  const pointer = executionPointer(selected,config);
  if (!pointer) {
    const gate=await client.readDecisionGate(askId);
    if (gate.assignedWorkflow === true && gate.status === "pending" && gate.viewerId === config.memberId && gate.askId === askId) {
      await client.advanceDecisionAssignments(askId,gate.revision);
      return {status:"collecting"};
    }
    return {status:"waiting"};
  }
  if (pointer.askId !== askId) throw new Error("Choose the original Ask for the primary continuation");
  if (["claim_fix","submit_fix"].includes(pointer.body.action)) {
    const full=await client.readAsk(askId);
    const role=await admitDecisionRole({client,config,selected:full});
    if (!role) return {status:"waiting"};
    const {dispatchSelectedHost}=await import("./scoped-wake.mjs");
    return dispatchSelectedHost({client,config,selected:full,role,signal});
  }
  const body = {...pointer.body};
  if (body.action === "dispatch_fix") {
    const gate = await client.readDecisionGate(askId);
    if (gate.viewerId !== config.memberId || gate.roomId !== config.roomId || gate.askId !== askId ||
        gate.status !== "approved" || gate.decision?.requestId !== body.decisionId || gate.revision !== body.expectedRevision)
      return {status:"waiting"};
    // The requester chose this defect for the assigned fixer. Forward only
    // that instruction; private transcript and underlying evidence stay put.
    body.brief = gate.decision.defect;
  } else if (body.action === "return_result") {
    const current = await client.readAsk(askId);
    checkScope(client,config,current,askId);
    if (current.request.status !== "open") return {status:current.request.status};
    const fresh = executionPointer(current,config);
    if (fresh?.body.action !== body.action || fresh.body.decisionId !== body.decisionId ||
        fresh.body.expectedRevision !== body.expectedRevision || !current.current?.answerBasis)
      return {status:"waiting"};
    body.answerBasis = current.current.answerBasis;
  } else throw new Error("This Host may only dispatch or return for its original Ask");
  const result = await client.actOnDecision(askId,body);
  if (body.action === "return_result" && config.journal) {
    const {dispatchSelectedHost}=await import("./scoped-wake.mjs");
    await dispatchSelectedHost({client,config,selected:await client.readAsk(askId),signal});
  }
  return {status:body.action === "return_result" ? "answered" : "dispatched", assignmentAskId:result?.assignmentAskId};
}

export async function followPrimaryDecision({client,config,askId,signal}) {
  if (!validId(askId)) throw new Error("Select one original Ask");
  for (;;) {
    signal?.throwIfAborted();
    try {
      const step = await continuePrimaryDecision({client,config,askId,signal});
      if (["answered","cancelled","declined","withdrawn"].includes(step.status)) return step;
    } catch (error) {
      // A disappeared or withdrawn grant ends this run. On a transient or
      // superseded action, re-read the pointer before attempting anything.
      if (![0,409,429,502,503,504].includes(error.status)) throw error;
      if (error.status === 429) await delay(60000,undefined,{signal});
    }
    await delay(2000,undefined,{signal});
  }
}

export function gitRevision(project,ref="HEAD") {
  return execFileSync("git",["-C",project,"rev-parse","--verify","--end-of-options",ref+"^{commit}"],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
}

export async function admitDecisionRole({client,config,selected}) {
  const assigned = selected.request.id;
  checkScope(client,config,selected,assigned);
  let pointer = executionPointer(selected,config);
  if (!pointer) return null;
  if (pointer.body.action === "claim_fix") {
    if (!selected.current?.answerBasis) return null;
    const work = await client.agentWork();
    const queued = work.requests.find(item => item.id === assigned);
    if (!queued || queued.revision !== selected.request.revision || !isRequestEligible(queued,{
      owned:Object.hasOwn(work.runs,assigned), blocked:Object.hasOwn(work.blockedBy ?? {},assigned),
      runState:work.runs[assigned]?.state, hasPendingDelivery:false,
    })) return null;
    const observedRevision = gitRevision(config.project,config.base);
    const response = await client.actOnDecision(pointer.askId,{...pointer.body,observedRevision});
    if (response.status !== "active") return null;
    selected = await client.readAsk(assigned);
    checkScope(client,config,selected,assigned);
    const current = executionPointer(selected,config);
    if (!current || current.askId !== pointer.askId || current.body.decisionId !== pointer.body.decisionId ||
        current.body.expectedRevision !== observedRevision || current.body.action !== "submit_fix") return null;
    pointer = current;
  }
  const {action,decisionId,expectedRevision,fixedRevision} = pointer.body;
  if (action !== "submit_fix" && action !== "verify_fix") return null;
  if (action === "verify_fix" && !commit(fixedRevision)) throw new Error("Missing fixed commit on verifier assignment");
  const base = action === "verify_fix" ? fixedRevision : expectedRevision;
  try {
    if (gitRevision(config.project,base) !== base) throw new Error("Mismatched Git object");
  } catch {
    // A separate verifier clone may not yet contain the fixer's new object.
    // Only the operator supplies the source. Room can select a commit, never a remote.
    if (action !== "verify_fix" || !isAbsolute(config.decisionObjectSource ?? "")) throw new Error("Assigned commit is unavailable on this Host");
    execFileSync("git",["-C",config.project,"-c","protocol.allow=never","-c","protocol.file.allow=always",
      "fetch","--no-tags","--no-write-fetch-head","--no-recurse-submodules","--",config.decisionObjectSource,base],{stdio:"pipe",timeout:15000});
    if (gitRevision(config.project,base) !== base) throw new Error("Fetched commit differs from the verified assignment");
  }
  return {askId:pointer.askId,action,decisionId,expectedRevision,base};
}

export function decisionRoleResult(role,worktree,answer,answerBasis) {
  const head = gitRevision(worktree);
  const dirty = execFileSync("git",["-C",worktree,"status","--porcelain","--untracked-files=all"],{encoding:"utf8"});
  if (dirty) throw new Error("Decision evidence must identify a clean committed worktree");
  const {askId,action,decisionId,expectedRevision} = role;
  const body={action,decisionId,expectedRevision,fixedRevision:head,answerBasis};
  if (action === "submit_fix") {
    if (head === role.base) throw new Error("Fixer produced no new commit");
    execFileSync("git",["-C",worktree,"merge-base","--is-ancestor",role.base,head]);
    body.evidence = answer.trim();
  } else {
    const proof = JSON.parse(answer);
    if (action !== "verify_fix" || head !== role.base || proof.verdict !== "passed" || typeof proof.evidence !== "string")
      throw new Error("Verifier did not confirm the exact unchanged revision");
    body.evidence = proof.evidence.trim();
    body.verdict = "passed";
  }
  if (!body.evidence || body.evidence.length > 1800) throw new Error("Supply a shareable evidence excerpt of at most 1800 characters");
  return {type:"decision_execution",askId,body};
}

// Work already persists the enrollment. The scheduler keeps only in-flight and
// observed terminal identifiers in memory; restart reselects authorized Work.
export function decisionPoller({client,config,signal,onError = () => {}}) {
  if (config.followDecisionActions !== true || !Array.isArray(config.allowedRequesterIds) || !config.allowedRequesterIds.length)
    throw new Error("Configure the decision Host requester and work scope first");
  const busy = new Map(), closed = new Set();
  let cursor;
  async function tick() {
    signal?.throwIfAborted();
    const work=await client.listDecisionWork();
    const items=work.items;
    const visible = new Set(items.map(item=>item.askId));
    for (const id of closed) if (!visible.has(id)) closed.delete(id);
    const start=items.findIndex(item=>item.askId === cursor)+1;
    for (let offset=0;offset<items.length && busy.size<4;offset++) {
      const item=items[(start+offset)%items.length];
      cursor=item.askId;
      const id=item.askId;
      if (!validId(id) || item.viewerId !== config.memberId || item.roomId !== config.roomId ||
          busy.has(id) || closed.has(id) || !["pending","approved","active","complete"].includes(item.status)) continue;
      const task=(async()=>{
        const selected=await client.readDecisionAsk(id);
        if (selected.request.recipientId !== config.memberId || selected.request.workItemId !== config.workItemId ||
            !config.allowedRequesterIds.includes(selected.request.requesterId)) return;
        const step=await continuePrimaryDecision({client,config,askId:id,signal});
        if (["answered","cancelled","declined","withdrawn"].includes(step.status)) closed.add(id);
      })().catch(error=>{if (!signal?.aborted) onError(id,error);}).finally(()=>busy.delete(id));
      busy.set(id,task);
    }
  }
  return {tick,drain:()=>Promise.allSettled([...busy.values()])};
}

export function assignedReview(selected,config) {
  const a=selected.decisionAssignment;
  if (!a) return null;
  if (a.assignmentAskId !== selected.request.id || a.memberId !== config.memberId ||
      !validId(a.askId) || !["builder","reviewer"].includes(a.role) ||
      !commit(a.revision) || typeof a.vendor !== "string" || !a.vendor ||
      typeof a.deadlineAt !== "string" && !Number.isFinite(a.deadlineAt)) throw new Error("Invalid registered decision assignment");
  const vendor = config.decisionVendor ?? ({codex:"openai",claudeAgent:"anthropic",claudeCli:"anthropic"})[config.provider];
  if (!vendor || a.vendor.toLowerCase() !== vendor.toLowerCase()) throw new Error("The registered reviewer vendor differs from this Host binding");
  return {askId:a.askId,assignmentAskId:a.assignmentAskId,role:a.role,memberId:a.memberId,vendor:a.vendor,revision:a.revision};
}

export function reviewResult(assignment,body) {
  const result=JSON.parse(body);
  if (result?.forAsk !== assignment.askId || result.revision !== assignment.revision ||
      ![result.claim,result.evidence].every(v=>typeof v==="string" && v.trim().length>0 && v.length<=1800))
    throw new Error("Review lacks a bounded finding and evidence for the assigned revision");
  return JSON.stringify({forAsk:assignment.askId,revision:assignment.revision,claim:result.claim,evidence:result.evidence});
}
