import { decisionTeam, delegateDecision, teamRevision } from "../decision-delegation-intake.mjs";
import { authorizeRoomRead } from "./room-window.mjs";

async function intake(ctx) {
  if (process.env.ROOM_DECISION_GATE !== "1") ctx.reject(404,"not_found","Not found");
  const {selected,fence,roomId,auth}=authorizeRoomRead(ctx);
  if (selected.bearer || selected.mode!=="account") ctx.reject(403,"decision_forbidden","Use your account session.");
  if (ctx.req.method==="GET") {
    const team=decisionTeam(ctx.store,selected.token,roomId,fence);
    return ctx.json(ctx.res,200,{team,teamRevision:teamRevision(team)});
  }
  ctx.protectWrite(ctx.req,auth,false);ctx.rate("write:"+auth.credentialHash,120);
  const input=await ctx.body(ctx.req,{fields:["requestId","goal","settles","revision","evidence","expectedTeam"]});
  const result=delegateDecision(ctx.store,selected.token,roomId,fence,input);
  return ctx.json(ctx.res,result.duplicate?200:201,result);
}
export const DECISION_DELEGATION_INTAKE_ROUTES=["GET","POST"].map(method=>({
  id:"decision-delegation-intake-"+method.toLowerCase(),method,path:"/api/rooms/{roomId}/decision-delegations",
  parity:"exempt:bound human requester authorizes sharing this specific delegation with its Room-local team",
  auth:"room",capability:null,scope:"room",events:method==="POST"?["message.posted"]:[],
  schema:{params:{type:"object",required:["roomId"],properties:{roomId:{type:"string"}}},response:{type:"object"}},handler:intake,
}));
