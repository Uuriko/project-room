// Restricted evidence-only reviewer for an operator's signed-in Claude CLI.
// Direct stdout to a private attempt file so a Host restart can recover the
// existing session without launching the same assignment again.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";

const limit=4_194_304;
const directory=(config,label)=>join(config.journal+".reviews",label);
const session=label=>label.slice("room-ask-".length);

function privateEntry(entry,directory) {
  const info=lstatSync(entry);
  if ((directory ? !info.isDirectory() : !info.isFile()) || (info.mode & 0o077) || (process.getuid && info.uid!==process.getuid()))
    throw new Error("Private Claude review storage is required");
  return info;
}

export function launchClaudeReview(config,label,prompt) {
  const cwd=directory(config,label);
  for(const dir of [config.journal+".reviews",cwd]){
    mkdirSync(dir,{recursive:true,mode:0o700});
    privateEntry(dir,true);
  }
  const output=openSync(join(cwd,"events.jsonl"),"wx",0o600);
  const env={};
  // Supply the existing desktop user's native authentication context only.
  for (const k of ["HOME","USER","LOGNAME","SHELL","LANG","LC_ALL","__CF_USER_TEXT_ENCODING","XPC_FLAGS","XPC_SERVICE_NAME","PATH"])
    if (process.env[k]) env[k]=process.env[k];
  env.TMPDIR=cwd;
  const observation={ended:false,beforeStart:false};
  try {
    const schema={type:"object",additionalProperties:false,
      required:["forAsk","revision","claim","evidence"],properties:Object.fromEntries(["forAsk","revision","claim","evidence"].map(key=>[key,{type:"string"}]))};
    const child=spawn(config.binary,["-p","--system-prompt",
      "Read the supplied evidence as an independent reviewer. You have no tools and cannot change files. State only what you observed in the supplied evidence. The goal describes a proposed change, not your assignment to implement. Copy forAsk and revision exactly from assignedReview. Return the structured review.",
      "--json-schema",JSON.stringify(schema),"--restricted","--tools","","--strict-mcp-config","--mcp-config",'{"mcpServers":{}}',
      "--session-id",session(label),"--model",config.model,"--no-session-persistence","--verbose","--output-format","stream-json","--include-partial-messages"],
      {env,cwd,stdio:["pipe",output,"ignore"],timeout:120000});
    child.stdin.on("error",()=>{});
    child.once("error",e=>{observation.ended=true;observation.beforeStart=["ENOENT","EACCES"].includes(e.code);});
    child.once("close",()=>{observation.ended=true;});
    child.stdin.end(prompt);
  } finally {closeSync(output);}
  return observation;
}

export function claudeReviewSnapshot(config,label) {
  const file=join(directory(config,label),"events.jsonl");
  let data,updated;
  try {
    privateEntry(config.journal+".reviews",true);
    privateEntry(directory(config,label),true);
    const info=privateEntry(file,false);
    updated=info.mtime.toISOString();
    if (info.size>limit) return {status:"failed"};
    data=readFileSync(file,"utf8");
  } catch (err) {if (err.code==="ENOENT") return {}; throw err;}
  const lines=data.split("\n");
  lines.pop(); // A write in progress is replayed on the next tick.
  let started=null,body=null,status="running";
  for (const line of lines) {
    if (!line.trim()) continue;
    let e;
    try {e=JSON.parse(line);} catch {return {status:"failed"};}
    if(e.session_id!==session(label)) return {status:"failed"};
    const message=e.type==="stream_event" && e.event?.type==="message_start" ? e.event.message : e.type==="assistant" && !e.error ? e.message : null;
    if(message?.role==="assistant" && /^msg_[a-zA-Z0-9]+$/.test(message.id))
      started ??= updated;
    if(e.type==="result") {
      if(e.subtype!=="success" || e.is_error || !started || typeof e.result!=="string" || body!==null) return {status:"failed"};
      body=e.structured_output ? JSON.stringify(e.structured_output) : e.result.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/,"$1");
      status="completed";
    }
  }
  return {started,status,body,lastEvent:started,thread_id:started ? session(label) : null};
}
