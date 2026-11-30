import {readFileSync} from "node:fs";
// Private fixture supervisor. The provider receives only the synthetic project
// prompt; the Commons backup and Room credentials stay outside its arguments.
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { firstActivity } from './assignments.mjs';

const seed=process.env.ROOM_TRIAL_ROOT;
if (!seed) throw Error('Set the disposable trial root');
const cliPath=process.env.ROOM_CLAUDE_CLI||'';
if(process.send) process.send({type:'ready'});

function quotaExhausted(output){
  return !!output && output.status==='failed' && /quota|rate.?limit/i.test(String(output.error||''));
}

// Spawns an external review service and records the moment it first produces
// output, the only host-observable proxy for "the service is actually alive"
// when the service itself (unlike t3) emits no separate native-start event.
function runService(bin,args,cwd,env,prompt){
  return new Promise((resolve,reject)=>{
    const child=spawn(bin,args,{cwd,env,stdio:['pipe','pipe','pipe']});
    let readyAt=null;
    child.stdout.once('data',()=>{readyAt=Date.now();});
    child.stdin.on('error',()=>{});child.stdin.end(prompt);
    let text='';child.stdout.on('data',b=>{text+=b;});
    child.stderr.resume();
    child.on('error',reject);
    child.on('close',status=>resolve({status,text,readyAt:readyAt??Date.now()}));
  });
}

async function runT3(job,safeEnv){
  const label='decision-trial-'+randomUUID();
  const binary=join(seed,'t3-0.1.14-nightly.20261129.5452-darwin-arm64/t3');
  const args=['thread','start',join(seed,'repository'),'-','--title',label,'--provider',job.provider,'--model',job.model,'--worktree',job.revision,'--wait','--json'];
  const {status,text,readyAt}=await runService(binary,args,join(seed,'host'),safeEnv,job.prompt);
  let output=null; try{output=JSON.parse(text);}catch{}
  return {status,output,label,readyAt};
}

async function runLocalClaude(job,safeEnv){
  const args=['-p','--output-format','json','--model','haiku','--tools','','--no-session-persistence'];
  const files=['evidence/observations.json','apps/web/src/room-ask/main.tsx'];
  const prompt=job.prompt+'\n'+(process.env.ROOM_TRIAL_CLI_HOME ? files.map(path=>path+'\n'+readFileSync(join(seed,'repository',path),'utf8')).join('\n') : '');
  if(process.env.ROOM_TRIAL_CLI_HOME) safeEnv={...safeEnv,HOME:process.env.ROOM_TRIAL_CLI_HOME};
  if (process.env.ROOM_TRIAL_ANTHROPIC_CLI === '1') {
    // The trusted supervisor invokes its already signed-in CLI. Its account
    // environment is never copied into the isolated worker or T3 Host.
    return await new Promise(resolve => {
      const receive = message => {
        if (message.type !== 'review-finished' || message.assignment !== job.assignment) return;
        process.off('message', receive); resolve(message.result);
      };
      process.on('message', receive);
      process.send({type:'review-ready',assignment:job.assignment});
    });
  }
  const {status,text,readyAt}=await runService(cliPath,args,join(seed,'repository'),safeEnv,prompt);
  let output=null; try{output=JSON.parse(text);}catch{}
  const reply=output?.result??output?.reply;
  return {status,completed:status===0&&!output?.is_error&&typeof reply==='string'&&reply.trim().length>0,reply,readyAt,sessionId:output?.session_id};
}

process.on('message', async job=>{
  if (!job?.database || job.type) return;
  try {
    // The assignment reached this exact process: record it before anything
    // else runs, so a caller can fault-inject a kill strictly between receipt
    // and admission and prove the kill landed before any host activity.
    process.send({type:'received',assignment:job.assignment,at:Date.now()});
    if(job.holdForAdmission){
      await new Promise(admit=>{
        function onAdmit(m){ if(m.type==='admit'&&m.assignment===job.assignment){process.off('message',onAdmit);admit();} }
        process.on('message',onAdmit);
      });
    }
    const db=new DatabaseSync(job.database);
    db.exec("PRAGMA busy_timeout=5000");
    const accepted=firstActivity(db,{assignment:job.assignment,actor:job.actor});
    db.close();
    if(!accepted) {process.send({type:'denied',assignment:job.assignment}); return;}
    process.send({type:'starting',assignment:job.assignment,at:Date.now()});
    const safeEnv={HOME:join(seed,'host'),T3CODE_HOME:join(seed,'host'),PATH:'/usr/bin:/bin',LANG:'C'};

    const direct=job.provider==='claudeAgent' && process.env.ROOM_TRIAL_ANTHROPIC_CLI==='1';
    const t3=direct ? {status:null,output:null} : await runT3(job,safeEnv);
    let route,reply,nativeStart,attempts,threadId,runId,worktree,serviceReadyAt;
    if(t3.status===0 && t3.output?.status==='completed' && t3.output?.reply?.trim()){
      route='t3';
      const source=new DatabaseSync(join(seed,'host','userdata','statev2.sqlite'),{readOnly:true});
      try{
        const matched=source.prepare(`SELECT r.run_id,r.thread_id,r.provider_instance_id,r.status,json_extract(t.payload_json,'$.worktreePath') worktree,p.workspace_root
          FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t USING(thread_id)
          JOIN projection_projects p ON p.project_id=t.project_id WHERE r.run_id=? AND t.thread_id=? AND t.title=?`).get(t3.output.runId,t3.output.threadId,t3.label);
        if(!matched||matched.status!=='completed'||matched.provider_instance_id!==job.provider||matched.workspace_root!==join(seed,'repository'))throw Error('Host result identity mismatch');
        const starts=source.prepare(`SELECT a.attempt_id,min(e.occurred_at) started FROM orchestration_v2_projection_run_attempts a JOIN orchestration_events e
          ON e.stream_id=a.thread_id AND json_extract(e.payload_json,'$.runAttemptId')=a.attempt_id
          WHERE a.run_id=? AND e.event_type='provider-turn.updated' AND json_extract(e.payload_json,'$.status')='running'
          GROUP BY a.attempt_id`).all(t3.output.runId);
        if(starts.length!==1)throw Error('Native provider attempt not uniquely observed');
        reply=t3.output.reply.trim();nativeStart=starts[0].started;attempts=starts.length;
        threadId=t3.output.threadId;runId=t3.output.runId;worktree=matched.worktree;serviceReadyAt=t3.readyAt;
      }finally{source.close();}
    } else if(direct || (job.provider==='claudeAgent' && quotaExhausted(t3.output))){
      // T3's Claude Fable quota is unavailable: route this same reviewer
      // assignment through an installed local Claude CLI instead. The actor,
      // vendor and admission lifecycle above are unchanged; only how we get a
      // reply differs. A failure here is a hard failure, never a silent retry.
      if(!cliPath) throw Error('T3 Claude Fable quota unavailable and no local Claude CLI is installed');
      const cli=await runLocalClaude(job,safeEnv);
      if(!cli.completed) throw Error('Local Claude CLI fallback did not return a completed reply ('+cli.status+')');
      route='claudeCli';reply=cli.reply.trim();attempts=1;threadId=null;
      runId=cli.sessionId??'local-cli-'+randomUUID();worktree=join(seed,'repository');
      nativeStart=new Date(cli.readyAt).toISOString();serviceReadyAt=cli.readyAt;
    } else {
      throw Error('Provider did not return completed final output ('+t3.status+', '+(t3.output?.status)+')');
    }
    process.send({type:'settled',assignment:job.assignment,route,threadId,runId,attempts,provider:job.provider,
      nativeStart,worktree,reply,serviceReadyAt});
  }catch(error){process.send({type:'failed',assignment:job.assignment,error:String(error.message).slice(0,300)});}
});
