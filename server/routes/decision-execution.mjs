import { executeDecision } from "../decision-execution.mjs";
import { authorizeRoomRead } from "./room-window.mjs";

export const DECISION_EXECUTION_ROUTES = [{
  id:"decision-execution",method:"POST",path:"/api/rooms/{roomId}/decision-gates/{askId}/execution",
  parity:"exempt:authenticated Host execution bridge for registered role Asks",
  auth:"room",capability:null,scope:"room",events:["message.posted"],
  schema:{params:{type:"object",required:["roomId","askId"],properties:{roomId:{type:"string"},askId:{type:"string"}}},response:{type:"object"}},
  async handler(ctx) {
    const {roomId,selected,fence,auth} = authorizeRoomRead(ctx);
    ctx.protectWrite(ctx.req,auth,selected.bearer);
    ctx.rate("write:"+auth.credentialHash,120);
    const record = await ctx.body(ctx.req,{fields:["action","decisionId","expectedRevision","brief","observedRevision","fixedRevision","evidence","verdict","answerBasis"]});
    return ctx.json(ctx.res,200,executeDecision(ctx.store,selected.token,roomId,ctx.params.askId,record,fence));
  },
}];
