// Explicit account consent enrolls an already controlled agent in another room.
// This is not identity-holder proof and never manufactures a holder link code.
import {createHash,randomBytes} from 'node:crypto';
import {listMcpOAuthAgents,validateMcpOAuthBinding} from './mcp-oauth.mjs';
import {ServiceError} from './service-error.mjs';
import {validId,ownMember} from '../src/events.js';
import {agentAccessProfiles} from './agent-connections.mjs';
import {buildReplyCommand} from '../client/reply-actions.mjs';
const scopes=new WeakMap();
const action='account_agent_enrollment_v1';
const batchAction='account_agent_bulk_enrollment_v1';
const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=(status,code,message)=>{throw new ServiceError(status,code,message);};
const fields=['action','requestId','choiceId','sourceRoomId','sourceMemberId','identityId','memberId','access','expectedOwnerRevision'];
function owner(store,token,roomId,binding){
 const auth=store.agentConnections.owner(token,roomId,binding);
 if(auth.delegate||auth.kind!=='session'||!auth.account||auth.member.kind!=='human'||auth.member.active!==true)
  fail(403,'owner_required','A signed-in human room owner must approve existing agent access');
 return auth;
}
function proofId(accountId,roomId,requestId){return `account-enroll-${hash(JSON.stringify([accountId,roomId,requestId]))}`;}
function savedProof(store,id){
 const row=store.db.prepare('SELECT action,target_kind,target_id,counts_json,result FROM operator_actions WHERE id=?').get(id);
 if(!row||row.action!==action||row.target_kind!=='room'||row.result!=='committed')return null;
 let proof;try{proof=JSON.parse(row.counts_json);}catch{return null;}
 if(proof?.version!==1||proof.targetRoomId!==row.target_id||hash(JSON.stringify(proof.request))!==proof.requestHash)return null;
 return proof;
}
export function assertAccountEnrollment(store,roomId,request,{history=false,accountId=null}={}){
 const proof=savedProof(store,request.accountEnrollment);
 if(!proof||request.accountEnrollment!==proofId(proof.accountId,roomId,request.requestId)||proof.targetRoomId!==roomId||proof.request.memberId!==request.memberId||proof.request.identityId!==request.identityId
  ||proof.request.access!==request.access||proof.request.requestId!==request.requestId||proof.request.expectedOwnerRevision!==request.expectedOwnerRevision
  ||proof.keyHash!==request.keyHash||proof.expiresAt!==request.expiresAt||proof.displayName!==request.displayName
  ||proof.sourceBinding.identityId!==request.identityId||proof.sourceBinding.memberId!==request.memberId
  ||accountId!==null&&proof.accountId!==accountId)
  fail(history?503:422,history?'connection_integrity_error':'identity_link_proof_required','Existing agent enrollment evidence requires reconciliation');
 if(!history&&scopes.get(store)!==request.accountEnrollment)
  fail(403,'access_denied','Explicit account enrollment consent required');
 return proof;
}
export function createAccountAgentEnrollment({store,resource,preferences=[],enabled=false}){
 // preferences is server configuration, never request-selected source authority.
 const configured=preferences.map(value=>({preferredRoomId:value.preferredRoomId,preferredMemberId:value.preferredMemberId}));
 function choices(auth,targetRoomId){
  const found=new Map();
  for(const preference of [{},...configured])for(const choice of listMcpOAuthAgents(store,auth.account.id,resource,preference)){
   const binding=choice.binding;
   if(binding.roomId===targetRoomId)continue;
   if(!validateMcpOAuthBinding(store,auth.account.id,binding))continue;
   const authority=store.agentSponsorAuthority(binding.roomId,[binding.memberId,binding.humanMemberId]);
   const member=ownMember(authority.members,binding.memberId);
   const source={binding,memberRevision:member.revision,humanRevision:ownMember(authority.members,binding.humanMemberId)?.revision,ownerId:authority.ownerId,ownershipRevision:authority.ownershipRevision??0};
   const choiceId=hash(JSON.stringify(source));
   found.set(`${binding.roomId}:${binding.memberId}`,{choiceId,sourceRoomId:binding.roomId,sourceMemberId:binding.memberId,
    identityId:binding.identityId,memberId:binding.memberId,displayName:member.displayName,label:choice.label,source});
  }
  return [...found.values()];
 }
 const publicChoice=({source,...choice})=>choice;
 const service={
  listForAccount(token,binding){
   return store.readTransaction(()=>{
    const auth=store.authenticateAccountSession(token,null,binding);
    return {available:enabled===true,choices:enabled===true?choices(auth,null).map(publicChoice):[]};
   });
  },
  batchStatus(token,roomId,requestId,binding){
   if(!validId(requestId))fail(422,'invalid_connection','Supply an enrollment request ID');
   return store.readTransaction(()=>{
    const auth=owner(store,token,roomId,binding);
    const id=`account-enroll-batch-${hash(JSON.stringify([auth.account.id,requestId]))}`;
    const row=store.db.prepare('SELECT counts_json FROM operator_actions WHERE id=? AND action=? AND target_id=?').get(id,batchAction,roomId);
    if(!row)fail(404,'not_found','No such enrollment request');
    const receipt=JSON.parse(row.counts_json);
    return {...receipt,agents:receipt.agents.map(agent=>{
     const member=ownMember(store.roomAuthority(roomId,{memberId:agent.memberId}).members,agent.memberId);
     const active=member?.active===true&&member.identityId===agent.identityId;
     const current={...agent,access:active?'unverified':'ended'};
     if(!agent.assignment)return current;
     const {request}=store.replyRequests.selected(token,roomId,agent.assignment.requestMessageId,{view:'compact',expectedSessionBinding:binding});
     const progressAt=request.acknowledgedAt??(request.progressState?request.lastActivityAt:null);
     const answeredAt=request.status==='answered'&&request.terminalActorId===agent.memberId?request.closedAt:null;
     const firstActivity=[progressAt,answeredAt].filter(Boolean).sort()[0]??null;
     const elapsed=store.now()-Date.parse(agent.assignment.recordedAt);
     const responseMs=firstActivity?Date.parse(firstActivity)-Date.parse(agent.assignment.recordedAt):null;
     return {...current,access:active&&firstActivity?'verified_by_task_activity':current.access,assignment:{
      ...agent.assignment,status:!active&&request.status==='open'?'stopped':request.status,
      progress:request.progressState??null,firstActivityAt:firstActivity,responseMs,
      responsiveness:responseMs!==null?(responseMs<=10000?'responsive':'late'):request.status==='open'&&active?(elapsed>=10000?'unresponsive_at_10_seconds':'waiting'):'stopped',
      resultMessageId:answeredAt?request.responseMessageId:null
     }};
    })};
   });
  },
  list(token,roomId,binding){return store.readTransaction(()=>{
   const auth=owner(store,token,roomId,binding);
   return {available:enabled===true,choices:enabled===true?choices(auth,roomId).map(publicChoice):[],...(enabled===true?{profiles:Object.fromEntries(['chat','guest','contribute','review','collaborate'].map(name=>[name,[...agentAccessProfiles[name]]]))}:{})};
  });},
  apply(token,roomId,input,binding){
   if(enabled!==true)fail(403,'access_denied','Existing agent enrollment is not enabled on this release');
   if(!input||Object.keys(input).length!==fields.length||fields.some(key=>!Object.hasOwn(input,key))||input.action!=='enroll-existing'
    ||!validId(input.requestId)||!validId(input.memberId)||typeof input.choiceId!=='string'||!/^[a-f0-9]{64}$/.test(input.choiceId)
    ||!Number.isSafeInteger(input.expectedOwnerRevision)||input.expectedOwnerRevision<0
    ||!['chat','guest','contribute','review','collaborate'].includes(input.access))
    fail(422,'invalid_connection','Choose an existing controlled agent and an explicit supported access profile');
   const request=Object.fromEntries(fields.map(key=>[key,input[key]])),requestHash=hash(JSON.stringify(request));
   return store.transaction(()=>{
    const auth=owner(store,token,roomId,binding),id=proofId(auth.account.id,roomId,input.requestId);
    let proof=savedProof(store,id);
    if(proof){if(proof.requestHash!==requestHash||proof.accountId!==auth.account.id)fail(409,'idempotency_conflict','This request was used for different settings');}
    else{
     if(auth.member.revision!==input.expectedOwnerRevision)fail(409,'stale_member_revision','Your room access changed; refresh first');
     const choice=choices(auth,roomId).find(value=>value.choiceId===input.choiceId);
     if(!choice||choice.sourceRoomId!==input.sourceRoomId||choice.sourceMemberId!==input.sourceMemberId
      ||choice.identityId!==input.identityId||choice.memberId!==input.memberId)
      fail(409,'connection_changed','Existing agent control changed; refresh the choices');
     if(store.db.prepare('SELECT 1 FROM identity_links WHERE room_id=? AND identity_id=?').get(roomId,input.identityId))
      fail(409,'identity_already_linked','This identity already belongs to the target room');
     proof={version:1,request,requestHash,accountId:auth.account.id,accountEpoch:auth.account.authEpoch,targetRoomId:roomId,
      sourceBinding:choice.source.binding,source:choice.source,displayName:choice.displayName,
      keyHash:hash(randomBytes(32)),expiresAt:store.now()+30*86400000};
     store.db.prepare('INSERT INTO operator_actions(id,at,action,target_kind,target_id,counts_json,result,request_id) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,store.now(),action,'room',roomId,JSON.stringify(proof),'committed',input.requestId);
    }
    const managed={action:'create',requestId:input.requestId,memberId:input.memberId,displayName:proof.displayName,access:input.access,
     expectedOwnerRevision:input.expectedOwnerRevision,keyHash:proof.keyHash,expiresAt:proof.expiresAt,identityId:input.identityId,accountEnrollment:id};
    const prior=scopes.get(store);scopes.set(store,id);
    try{
     const result=store.agentConnections.apply(token,roomId,managed,binding);
     return {...result,enrolledExisting:true,identityId:input.identityId,next:{tool:'room_check_access',arguments:{roomId},requires:'Separate target-room OAuth consent'}};
    }finally{if(prior)scopes.set(store,prior);else scopes.delete(store);}
   });
  },
  applyBatch(token,roomId,input,binding,{creation=null}={}){
   if(enabled!==true)fail(403,'access_denied','Existing agent enrollment is not enabled on this release');
   if(!input||input.action!=='enroll-existing-batch'||Object.keys(input).some(key=>!['action','requestId','agents'].includes(key))
    ||!validId(input.requestId)||!Array.isArray(input.agents)||!input.agents.length||input.agents.length>24)
    fail(422,'invalid_connection','Choose between 1 and 24 existing controlled agents');
   const agents=input.agents.map(agent=>{
    if(!agent||Object.keys(agent).some(key=>!['choiceId','identityId','assignment'].includes(key))
     ||typeof agent.choiceId!=='string'||!/^[a-f0-9]{64}$/.test(agent.choiceId)||!validId(agent.identityId)
     ||(agent.assignment!==undefined&&(typeof agent.assignment!=='string'||!agent.assignment.trim()||agent.assignment.length>4096)))
     fail(422,'invalid_connection','Supply the selected agent identity and an optional assignment');
    return {choiceId:agent.choiceId,identityId:agent.identityId,...(agent.assignment!==undefined?{assignment:agent.assignment.trim()}:{})};
   });
   if(new Set(agents.map(agent=>agent.identityId)).size!==agents.length)
    fail(422,'invalid_connection','Select each identity only once');
   const fingerprint=hash(JSON.stringify({agents,creation:creation&&Object.entries(creation).sort(([left],[right])=>left.localeCompare(right))}));
   return store.transaction(()=>{
    const account=store.authenticateAccountSession(token,null,binding).account;
    const id=`account-enroll-batch-${hash(JSON.stringify([account.id,input.requestId]))}`;
    const prior=store.db.prepare('SELECT target_id,plan_hash,counts_json FROM operator_actions WHERE id=? AND action=?').get(id,batchAction);
    if(prior){
     if(prior.target_id!==roomId||prior.plan_hash!==fingerprint)fail(409,'idempotency_conflict','This request was used for different settings');
     owner(store,token,roomId,binding);
     return {...JSON.parse(prior.counts_json),duplicate:true};
    }
    if(creation){
     const created=store.createAccountRoom(token,binding,creation);
     if(created.duplicate)fail(409,'room_exists','Open the existing room to add agents');
    }
    const auth=owner(store,token,roomId,binding);
    const catalog=new Map(choices(auth,roomId).map(choice=>[choice.choiceId,choice]));
    const selected=agents.map(agent=>{
     const choice=catalog.get(agent.choiceId);
     if(!choice||choice.identityId!==agent.identityId)
      fail(409,'connection_changed','Existing agent control changed; refresh the choices');
     return {agent,choice};
    });
    const members=selected.map(({agent,choice},index)=>{
     const link=store.identities.resolveIdentityLink(agent.identityId,roomId);
     const existing=store.db.prepare('SELECT member_id FROM identity_links WHERE room_id=? AND identity_id=?').get(roomId,agent.identityId);
     if(existing){
      if(link?.member?.active!==true||link.member.id!==existing.member_id)fail(409,'stale_membership','Review the existing agent membership');
      return {identityId:agent.identityId,memberId:link.member.id,displayName:link.member.displayName,membership:'already_member'};
     }
     const requestId=`enroll-${hash(JSON.stringify([id,index]))}`;
     service.apply(token,roomId,{
      action:'enroll-existing',requestId,choiceId:choice.choiceId,identityId:choice.identityId,
      sourceRoomId:choice.sourceRoomId,sourceMemberId:choice.sourceMemberId,memberId:choice.memberId,
      expectedOwnerRevision:auth.member.revision,access:'chat'
     },binding);
     return {identityId:agent.identityId,memberId:choice.memberId,displayName:choice.displayName,membership:'added'};
    });
    const result={
     roomId,requestId:input.requestId,created:Boolean(creation),authorizingAccountId:account.id,
     executingMemberId:auth.member.id,authority:'signed-in-room-owner',
     agents:members.map((member,index)=>{
      const task=agents[index].assignment;
      if(!task)return member;
      const command=buildReplyCommand({roomId,memberId:auth.member.id},'room_request_reply',{
       requestId:`assign-${hash(JSON.stringify([id,index]))}`,toMemberId:member.memberId,body:task
      });
      const recorded=store.command(token,roomId,command,binding);
      return {...member,assignment:{requestMessageId:command.data.messageId,sequence:recorded.sequence,recordedAt:recorded.event.at}};
     })
    };
    store.db.prepare('INSERT INTO operator_actions(id,at,action,target_kind,target_id,plan_hash,counts_json,result,request_id) VALUES(?,?,?,?,?,?,?,?,?)')
     .run(id,store.now(),batchAction,'room',roomId,fingerprint,JSON.stringify(result),'committed',input.requestId);
    return {...result,duplicate:false};
   });
  }
 };
 return service;
}
