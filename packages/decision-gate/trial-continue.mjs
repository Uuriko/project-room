// Resume the existing disposable Ask. Never issue a human command here.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, realpathSync, symlinkSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { advanceRevision, claimFix, readDecision, verifyFix } from "./gate.mjs";
import { assign, firstActivity, submitResult } from "./assignments.mjs";

const [root,donor,deps,fullRoom,claude] = process.argv.slice(2);
assert(realpathSync(root).startsWith("/private/tmp/room-decision-"));
assert.equal(readFileSync(join(root,".room-decision-trial"),"utf8"),"");
const trace=JSON.parse(readFileSync(join(root,"trace.json")));
const db=new DatabaseSync(join(root,"hub-copy/source.sqlite"));
db.exec("PRAGMA busy_timeout=5000");
const ctx={roomId:trace.roomId,askId:trace.askId,actorMemberId:"owner"};
const state=()=>readDecision(db,ctx);
const repo=join(root,"repository"), cwd={cwd:repo,encoding:"utf8",timeout:120000};
const git=(...args)=>execFileSync("git",args,cwd).trimEnd();
const pin="d1c0b2c1ed19792a88a8a20501d321c3d85eecd8";
const ref="4a963a4db02679c403d2c07b089a820f158111e7";
const files=["apps/web/src/room-ask/link.ts","apps/web/src/room-ask/main.tsx"];
function source(sha,path){return execFileSync("git",["-C",donor,"show",sha+":"+path],{encoding:"utf8"});}
function attest(task,prompt){
  const output=JSON.parse(execFileSync(claude,["-p","--model","haiku","--tools","","--output-format","json","--no-session-persistence"],{...cwd,input:prompt,timeout:120000}));
  if(output.is_error || !output.result.startsWith("APPROVE")) throw Error(task+" withheld: "+output.result.slice(0,220));
  return {receipt:output.session_id,result:output.result};
}
async function approved(){
  for(;;){const s=state();if(s.status==="approved")return s;if(["active","complete"].includes(s.status))throw Error("Already admitted; reconcile original Host receipt");await delay(150);}
}
const first=await approved();
if(first.decisions.length===1){
  assert.equal(git("rev-parse","HEAD"),first.revision);
  writeFileSync(join(repo,"trial-revision-note.txt"),"Independent trial revision change.\n",{flag:"wx"});
  git("add","trial-revision-note.txt");git("commit","-m","Record independent trial revision note");
  advanceRevision(db,{...ctx,expectedRevision:first.revision,revision:git("rev-parse","HEAD"),originalEvidence:{diff:git("show","--format=short","HEAD"),testOutput:"Only the trial note changed. No fix admitted."}});
  console.log("First human decision stale; no fix started");
}
const current=await approved(), revision=git("rev-parse","HEAD");
const fix=claimFix(db,{...ctx,actorId:trace.roles.fixer,decisionId:current.decision.requestId,expectedRevision:current.revision,observedRevision:revision});
assert(fix.started);
function start(slot,actor,rev) {
  const id=assign(db,{askId:ctx.askId,slot,revision:rev,actor,vendor:"anthropic"});
  assert(firstActivity(db,{assignment:id,actor}));return id;
}
const fixId=start("fix",trace.roles.fixer,revision);
const patch = execFileSync("git",["-C",donor,"diff",ref,pin,"--",...files],{encoding:"utf8"});
const result=attest("Fixer","Decide whether this exact upstream patch implements the human decision, keeping the launcher isolated. If it does, output APPROVE followed by reasoning; otherwise output REJECT. Human decision: "+JSON.stringify(current.decision)+"\n"+patch);
for(const path of files){assert.equal(readFileSync(join(repo,path),"utf8"),source(ref,path));writeFileSync(join(repo,path),source(pin,path));}
git("add","--",...files);git("commit","-m","Apply the authorized requester session fix");
const fixed=git("rev-parse","HEAD");
submitResult(db,{assignment:fixId,actor:trace.roles.fixer,...result});
const verifyId=start("verification",trace.roles.verifier,fixed);
const build=join(root,"verification-build");
mkdirSync(join(build,"packages/room-ask"),{recursive:true});
mkdirSync(join(build,"apps/web/src/room-ask"),{recursive:true});
for(const path of files)writeFileSync(join(build,path),git("show",fixed+":"+path)+"\n");
for(const path of ["apps/web/room-ask.html","apps/web/src/room-ask/style.css","packages/room-ask/build.mjs","packages/room-ask/verify.mjs"]){
  writeFileSync(join(build,path),source(pin,path));
}
if(!existsSync(join(build,"node_modules")))symlinkSync(resolve(deps),join(build,"node_modules"),"dir");
const dist=join(build,"dist");
execFileSync(process.execPath,[join(build,"packages/room-ask/build.mjs"),dist],cwd);
const proof=execFileSync(process.execPath,[join(build,"packages/room-ask/verify.mjs"),dist,fullRoom],cwd);
const check=attest("Verifier","You are the independent verifier. Inspect the actual Chromium test result for the exact revision "+fixed+". Does it establish the account-only and dual-session outcomes and launcher isolation? Return APPROVE and reasoning only if yes.\n"+proof);
submitResult(db,{assignment:verifyId,actor:trace.roles.verifier,...check});
verifyFix(db,{...ctx,actorId:trace.roles.verifier,revision:fixed,evidence:{testOutput:proof+"\n"+check.result}});
console.log("Completed",fixed);db.close();
