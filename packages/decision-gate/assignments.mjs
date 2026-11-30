// A single writer transaction arbitrates the deadline against the Host's actual
// admission. Transport receipts and presence never change an assignment's state.
import { randomUUID } from 'node:crypto';

export function ensureAssignments(db) {
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS decision_host_assignments(
      id TEXT PRIMARY KEY, ask_id TEXT NOT NULL, slot TEXT NOT NULL, revision TEXT NOT NULL,
      actor TEXT NOT NULL, vendor TEXT NOT NULL, assigned INTEGER NOT NULL, deadline INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','active','completed','unresponsive','superseded')),
      first_activity INTEGER, reason TEXT, result TEXT, supersedes TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS decision_slot_current ON decision_host_assignments(ask_id,slot,revision)
      WHERE state IN ('pending','active','completed');
    CREATE TABLE IF NOT EXISTS decision_host_notices(
      id TEXT PRIMARY KEY, ask_id TEXT NOT NULL, kind TEXT NOT NULL, assignment TEXT NOT NULL,
      audience TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS decision_host_late(
      assignment TEXT NOT NULL, receipt TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(assignment,receipt));`);
}

function insert(db,{askId,slot,revision,actor,vendor,supersedes=null},now) {
  const id=randomUUID();
  db.prepare("INSERT INTO decision_host_assignments(id,ask_id,slot,revision,actor,vendor,assigned,deadline,state,supersedes) VALUES(?,?,?,?,?,?,?,?,'pending',?)")
    .run(id,askId,slot,revision,actor,vendor,now,now+10000,supersedes);
  return id;
}
export function assign(db,job,now=Date.now()){ return insert(db,job,now); }
export function firstActivity(db,{assignment,actor},now=Date.now()) {
  return db.prepare("UPDATE decision_host_assignments SET state='active',first_activity=? WHERE id=? AND actor=? AND state='pending' AND deadline>?")
    .run(now,assignment,actor,now).changes===1;
}
export function reassignExpired(db,{assignment,replacement,recipients},now=Date.now()){
  db.exec('BEGIN IMMEDIATE');
  try{
    const old=db.prepare('SELECT * FROM decision_host_assignments WHERE id=?').get(assignment);
    if (!old || old.state!=='pending' || old.deadline>now){db.exec('COMMIT');return null;}
    db.prepare("UPDATE decision_host_assignments SET state='unresponsive',reason='no Host first activity by deadline' WHERE id=?").run(assignment);
    const next=insert(db,{askId:old.ask_id,slot:old.slot,revision:old.revision,...replacement,supersedes:assignment},now);
    for (const actor of new Set(recipients)) db.prepare('INSERT INTO decision_host_notices VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(),old.ask_id,'reviewer_unresponsive',assignment,actor,now,'No verified startup by deadline; assigned replacement '+next);
    db.exec('COMMIT');return next;
  }catch(e){db.exec('ROLLBACK');throw e;}
}
export function submitResult(db,{assignment,actor,receipt,result},now=Date.now()){
  db.exec('BEGIN IMMEDIATE');
  try {
    const row=db.prepare('SELECT * FROM decision_host_assignments WHERE id=? AND actor=?').get(assignment,actor);
    if(!row) throw Error('Assignment or actor mismatch');
    if(['unresponsive','superseded'].includes(row.state)) {
      db.prepare('INSERT INTO decision_host_late VALUES(?,?,?) ON CONFLICT DO NOTHING').run(assignment,receipt,now);
      db.prepare("UPDATE decision_host_assignments SET state='superseded' WHERE id=?").run(assignment);
      db.exec('COMMIT');return 'superseded';
    }
    if(row.state==='completed' && row.result===result){db.exec('COMMIT');return 'duplicate';}
    if(row.state!=='active')throw Error('Only an admitted Host may submit a result');
    db.prepare("UPDATE decision_host_assignments SET state='completed',result=? WHERE id=?").run(result,assignment);
    db.exec('COMMIT');return 'accepted';
  }catch(e){db.exec('ROLLBACK');throw e;}
}
