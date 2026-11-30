import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { claudeReviewSnapshot } from "./claude-review.mjs";

test("a restarted reviewer recovers only native work and the final result from the bound Claude session",t=>{
  const root=mkdtempSync(join(tmpdir(),"room-cli-review-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config={journal:join(root,"journal.sqlite")},session="a1234567-cdfa-4123-a012-0123456789ab",label="room-ask-"+session;
  const dir=join(config.journal+".reviews",label), file=join(dir,"events.jsonl");
  mkdirSync(dir,{recursive:true,mode:0o700});
  const event=obj=>JSON.stringify({session_id:session,...obj})+"\n";
  writeFileSync(file,event({type:"system",subtype:"init"}),{mode:0o600});
  assert.equal(claudeReviewSnapshot(config,label).started,null);
  const native=event({type:"stream_event",event:{type:"message_start",message:{role:"assistant",id:"msg_a12"}}});
  appendFileSync(file,native.slice(0,-3));
  assert.equal(claudeReviewSnapshot(config,label).started,null);
  appendFileSync(file,native.slice(-3));
  assert.ok(claudeReviewSnapshot(config,label).started);
  const review={forAsk:"ask",revision:"a".repeat(40),claim:"Mismatch",evidence:"Observed failed test"};
  appendFileSync(file,event({type:"result",subtype:"success",is_error:false,result:"",structured_output:review}));
  const result=claudeReviewSnapshot(config,label);
  assert.equal(result.status,"completed");
  assert.deepEqual(JSON.parse(result.body),review);
  appendFileSync(file,event({session_id:"another",type:"result",subtype:"success",result:"wrong"}));
  assert.equal(claudeReviewSnapshot(config,label).status,"failed");
});

test("review recovery refuses exposed local storage and oversized streams",t=>{
  const root=mkdtempSync(join(tmpdir(),"room-private-review-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config={journal:join(root,"journal.sqlite")};
  const label="room-ask-a1234567-cdfa-4123-a012-0123456789ab";
  const reviews=config.journal+".reviews";
  const attempt=join(reviews,label);
  const output=join(attempt,"events.jsonl");
  mkdirSync(attempt,{recursive:true,mode:0o700});
  writeFileSync(output,"",{mode:0o600});
  const snapshot=()=>claudeReviewSnapshot(config,label);

  for (const entry of [reviews,attempt,output]) {
    const privateMode=entry===output ? 0o600 : 0o700;
    chmodSync(entry,privateMode | 0o044);
    assert.throws(snapshot,/Private Claude review storage/);
    chmodSync(entry,privateMode);
  }
  assert.equal(snapshot().status,"running");
  truncateSync(output,4_194_305);
  assert.deepEqual(snapshot(),{status:"failed"});
});
