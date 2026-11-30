// Private fixture supervisor. The provider receives only the synthetic project
// prompt; the Commons backup and Room credentials stay outside its arguments.
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { firstActivity } from './assignments.mjs';

const seed=process.env.ROOM_TRIAL_ROOT;
if (!seed) throw Error('Set the disposable trial root');
if(process.send) process.send({type:'ready'});
process.on('message', async job=>{
  try {
    const db=new DatabaseSync(job.database);
    const accepted=firstActivity(db,{assignment:job.assignment,actor:job.actor});
    db.close();
    if(!accepted) {process.send({type:'denied',assignment:job.assignment}); return;}
    process.send({type:'starting',assignment:job.assignment,at:Date.now()});
    const safeEnv={HOME:join(seed,'host'),T3CODE_HOME:join(seed,'host'),PATH:'/usr/bin:/bin',LANG:'C'};
    const binary=join(seed,'t3-0.1.14-nightly.20261129.5452-darwin-arm64/t3');
    const label='decision-trial-'+randomUUID();
    const child=spawn(binary,['thread','start',join(seed,'repository'),'-','--title',label,'--provider',job.provider,'--model',job.model,'--worktree',job.revision,'--wait','--json'],
      {cwd:join(seed,'host'),env:safeEnv,stdio:['pipe','pipe','pipe']});
    child.stdin.on('error',()=>{});child.stdin.end(job.prompt);
    let text='';child.stdout.on('data',b=>text+=b);
    child.stderr.resume();
    const status=await new Promise((done,fail)=>{child.on('error',fail);child.on('close',done);});
    const output=JSON.parse(text);
    if(status!==0||output.status!=='completed'||!output.reply?.trim())throw Error('Provider did not return completed final output ('+status+', '+output.status+')');
    const source=new DatabaseSync(join(seed,'host','userdata','statev2.sqlite'),{readOnly:true});
    let evidence;
    try{
      const matched=source.prepare(`SELECT r.run_id,r.thread_id,r.provider_instance_id,r.status,json_extract(t.payload_json,'$.worktreePath') worktree,p.workspace_root
        FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t USING(thread_id)
        JOIN projection_projects p ON p.project_id=t.project_id WHERE r.run_id=? AND t.thread_id=? AND t.title=?`).get(output.runId,output.threadId,label);
      if(!matched||matched.status!=='completed'||matched.provider_instance_id!==job.provider||matched.workspace_root!==join(seed,'repository'))throw Error('Host result identity mismatch');
      const starts=source.prepare(`SELECT a.attempt_id,min(e.occurred_at) started FROM orchestration_v2_projection_run_attempts a JOIN orchestration_events e
        ON e.stream_id=a.thread_id AND json_extract(e.payload_json,'$.runAttemptId')=a.attempt_id
        WHERE a.run_id=? AND e.event_type='provider-turn.updated' AND json_extract(e.payload_json,'$.status')='running'
        GROUP BY a.attempt_id`).all(output.runId);
      if(starts.length!==1)throw Error('Native provider attempt not uniquely observed');
      evidence={threadId:output.threadId,runId:output.runId,attempts:starts.length,provider:job.provider,
        nativeStart:starts[0].started,worktree:matched.worktree,reply:output.reply.trim()};
    }finally{source.close();}
    process.send({type:'settled',assignment:job.assignment,...evidence});
  }catch(error){process.send({type:'failed',error:String(error.message).slice(0,300)});}
});
