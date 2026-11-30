// A real registered role receiver held at the handoff between wake delivery and
// Host admission. Its parent may kill this process to test missed pickup.
import { once } from "node:events";
import { AgentWakeClient } from "../../client/agent-wake.mjs";
import { dispatchScopedWake } from "../../packages/room-host-link/scoped-wake.mjs";

const [binding]=await once(process,"message");
const receiver=new AgentWakeClient({connection:binding.connection});
for (;;) {
  const result=await receiver.wait({hostId:"native-kill-review",cadenceSeconds:10,waitMs:6000});
  const wake=result.pendingWakes.find(w=>w.kind==="dm" && w.messageId);
  if (!wake) continue;
  process.send({type:"received",messageId:wake.messageId});
  const [next]=await once(process,"message");
  if (next.type==="admit") await dispatchScopedWake({...binding,wake});
  break;
}
