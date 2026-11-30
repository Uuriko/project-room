import { advanceDelegation } from "../decision-delegation.mjs";
import { authorizeRoomRead } from "./room-window.mjs";

export const DECISION_ASSIGNMENT_ROUTES = [{
  id:"decision-assignments",method:"POST",path:"/api/rooms/{roomId}/decision-gates/{askId}/assignments",
  parity:"exempt:authenticated primary Host delegation",auth:"room",capability:null,scope:"room",events:["message.posted"],
  schema:{params:{type:"object",required:["roomId","askId"],properties:{roomId:{type:"string"},askId:{type:"string"}}},response:{type:"object"}},
  async handler(ctx) {
    const {roomId,selected,fence,auth}=authorizeRoomRead(ctx);
    ctx.protectWrite(ctx.req,auth,selected.bearer);
    ctx.rate("write:"+auth.credentialHash,120);
    const input=await ctx.body(ctx.req,{fields:["action","expectedRevision"]});
    return ctx.json(ctx.res,200,advanceDelegation(ctx.store,selected.token,roomId,ctx.params.askId,input,fence));
  },
}];
