// Run on a disposable in-memory Room with the separately compiled T3 artifact.
// ROOM_DECISION_GATE=1 node packages/decision-gate/parity-browser.mjs /path/to/built-artifact
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import { chromium } from "playwright";
import { RoomStore } from "../../server/store.mjs";
import { initialRoom } from "../../server/bootstrap.mjs";
import { createRoomServer } from "../../server/http.mjs";
import { openGate, recordReview, claimFix, verifyFix } from "./gate.mjs";

const dist = process.argv[2];
if (!dist || process.env.ROOM_DECISION_GATE !== "1") throw new Error("Pass the T3 distribution and enable the fixture decision gate.");
const store = new RoomStore(":memory:");
store.initialize(initialRoom());
const roomId = "commons", askId = "parity-review", revision = "a".repeat(40);
const goal = "Reconcile the private Ask authorization findings";
const keys = new Map();
const ownerKey = store.issueAccessKey(roomId, "owner");
const command = (token, type, data) => store.command(token, roomId, { id: randomUUID(), type, data });
for (const memberId of ["requester", "outsider"]) command(ownerKey, "member.added", { memberId, kind:"human", displayName: memberId, permissions: [] });
for (const memberId of ["owner","requester","outsider"]) {
  const account = store.ensureHumanAccountBinding(roomId, memberId);
  keys.set(memberId, { account:store.issueAccountAccessKey(account.id), room:store.issueAccessKey(roomId,memberId) });
}
const identity = store.identities.create("Primary agent");
const { linkCode } = store.identities.mintLinkCode(identity.identityId, identity.secret, { roomId });
const sponsorSession = store.createSession(keys.get("requester").room);
const agentKey = randomBytes(32).toString("base64url");
store.agentConnections.apply(sponsorSession.token, roomId, { action: "create", requestId: randomUUID(), memberId: "primary", displayName: "Primary agent",
  access:"chat", expectedOwnerRevision:0, expiresAt:store.now()+3600000,
  keyHash:createHash("sha256").update(agentKey).digest("hex"), identityId:identity.identityId, identityLinkCode:linkCode },sponsorSession.session.sessionBinding);
keys.set("primary", { room:agentKey, mcp:identity.secret });
command(keys.get("requester").room, "message.posted", { messageId:askId, toMemberId:"primary", requestKind:"reply", body:goal });
const evidence = { diff:"@@ -1 +1 @@\n-old\n+new", citations:[{path:"view.ts",line:12,quote:"read the bound session"}], testOutput:"requester received 401" };
const reviewers = [{actorId:"review-a",vendor:"vendor-a"},{actorId:"review-b",vendor:"vendor-b"}];
openGate(store.db, {authority:"requester",roomId,askId,revision,goal,requesterId:"requester",recipientId:"primary",decisionOwnerId:"requester",fixerId:"fixer",verifierId:"verifier",unblocks:"the authorization fix",reviewers,originalEvidence:evidence});
for (const [i, reviewer] of reviewers.entries()) recordReview(store.db,{ roomId,askId,revision,...reviewer,claim:i ? "Launcher links are sound" : "Authorized view gets 401",evidence });
const server = createRoomServer({store});
const normal = server.listeners("request");
const assets = new Set(["/room-ask.html", ...(await readdir(join(dist,"room-ask-assets"))).map(name=>"/room-ask-assets/"+name)]);
server.removeAllListeners("request");
server.on("request",(req,res) => {
  const path = new URL(req.url,"http://localhost").pathname;
  if (!assets.has(path)) { for(const handler of normal) handler.call(server,req,res); return; }
  const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".html") ? "text/html" : "text/css";
  void readFile(join(dist,path.slice(1))).then(data=>{res.writeHead(200,{"content-type":type});res.end(data);},()=>{res.writeHead(404);res.end();});
});
let browser;
try {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin = "http://127.0.0.1:"+server.address().port;
  const path = "/api/rooms/"+roomId+"/decision-gates/"+askId;
  const pageUrl = origin+"/room-ask.html?room="+roomId+"&needsYou=1&decision="+askId;
  browser = await chromium.launch();
  const matrix = [];
  let decisionPage, requesterRpc;
  for(const role of ["owner","requester","outsider","primary"]) {
    const page = await browser.newPage();
    const client = page.context().request, key = keys.get(role);
    let headers = {}, csrf;
    if(key.account) {
      const slot = await (await client.get(origin+"/api/account-session")).json();
      const login = await client.post(origin+"/api/account-session",{headers:{Origin:origin,"X-CSRF-Token":slot.csrf,"X-Session-Binding":slot.sessionBinding},
        data:{accountAccessKey:key.account,expectedSessionRevision:slot.sessionRevision}});
      assert.equal(login.status(),201);
      const session = await login.json();
      csrf = session.csrf;
      headers={"X-Project-Room-Auth":"account","X-Session-Binding":session.sessionBinding};
    } else {
      const login=await client.post(origin+"/api/auth/agent/session",{headers:{Origin:origin,Authorization:"Bearer "+key.mcp},data:{identityId:identity.identityId,roomId}});
      assert.equal(login.status(),201);
    }
    const http = await client.get(origin+path,{headers});
    const expectRead = ["requester","primary"].includes(role);
    assert.equal(http.status(),expectRead?200:404,role+" HTTP");
    const renderResponse=page.waitForResponse(response=>new URL(response.url()).pathname===path);
    await page.goto(pageUrl);
    const renderStatus=(await renderResponse).status();
    assert.equal(renderStatus,http.status());
    if(expectRead) {
      await page.getByRole("heading",{name:goal}).waitFor();
      await page.getByText("Authorized view gets 401",{exact:true}).waitFor();
      await page.getByText("Launcher links are sound",{exact:true}).waitFor();
      const canDecide=role==="requester";
      assert.equal(await page.getByRole("button",{name:"Record decision"}).count(),canDecide?1:0);
      assert.equal((await http.json()).canDecide,canDecide);
    } else {
      await page.getByRole("alert").waitFor();
      assert.equal(await page.getByText(goal,{exact:true}).count(),0);
    }
    const rpc=async(name,args,override={}) => {
      const response=await client.post(origin+"/mcp", {
        headers:{...(key.account ? {...headers,Origin:origin,"X-CSRF-Token":csrf} : {Authorization:"Bearer "+key.mcp}), ...override},
        data:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}}});
      const body=await response.json();
      return {status:response.status(), outcome:body.result?.structuredContent?.error?.status ?? response.status(), body};
    };
    const mcp=await rpc("room_read_decision_gate",{roomId,askId});
    assert.equal(mcp.outcome,http.status(),role+" MCP outcome "+JSON.stringify(mcp.body.error ?? mcp.body.result?.structuredContent?.error));
    if(expectRead) {
      const httpValue=await http.json();
      assert.deepEqual(mcp.body.result.structuredContent,httpValue,role+" same Ask and principal");
    }
    if(role==="primary") {
      assert.equal(mcp.status,200);
      assert.equal(mcp.body.result?.structuredContent?.askId,askId,JSON.stringify(mcp.body).slice(0,240));
      const needs=await rpc("room_list_needs_you",{roomId});
      assert.equal(needs.body.result?.structuredContent?.items?.[0]?.askId,askId);
      const denied=await rpc("room_record_decision",{roomId,askId,choice:"both_hold",expectedRevision:revision,rationale:"Agent cannot decide",defect:"Identity",requestId:"agent-action"});
      assert(denied.body.result?.isError||denied.body.error,"human-only decision refused");
    } else {
      const attempt={roomId,askId,choice:"both_hold",expectedRevision:revision,rationale:"Compare scopes",defect:"Identity selection",requestId:"invalid-mutation"};
      const csrfDenied=await rpc("room_record_decision",attempt,{"X-CSRF-Token":""});
      assert.equal(csrfDenied.outcome,403);
      const foreign=await rpc("room_read_decision_gate",{roomId,askId},{Origin:"https://unrelated.invalid"});
      assert.equal(foreign.status,403);
      if(!expectRead) assert.equal((await rpc("room_record_decision",attempt)).outcome,404);
      if(role==="requester") {
        requesterRpc=rpc; decisionPage=page;
        const staleBinding=await rpc("room_read_decision_gate",{roomId,askId},{"X-Session-Binding":"0".repeat(64)});
        assert.equal(staleBinding.status,409);
        const explicitAgent=await rpc("room_read_decision_gate",{roomId,askId},{Authorization:"Bearer "+identity.secret});
        assert.equal(explicitAgent.body.result.structuredContent.viewerId,"primary");
        assert.equal(explicitAgent.body.result.structuredContent.canDecide,false);
        if (process.env.ROOM_MCP_REFERENCE_CLIENT) {
          const { Client, StreamableHTTPClientTransport } = await import(process.env.ROOM_MCP_REFERENCE_CLIENT);
          const sdk = new Client({name:"decision-parity",version:"1"},{versionNegotiation:{mode:{pin:"2026-07-28"}}});
          const cookie=(await page.context().cookies(origin)).map(c=>c.name+"="+c.value).join("; ");
          try {
            await sdk.connect(new StreamableHTTPClientTransport(new URL(origin+"/mcp"),{requestInit:{headers:{...headers,Origin:origin,cookie}}}));
            assert.equal((await sdk.listTools()).tools.length,3);
            const item=await sdk.callTool({name:"room_read_decision_gate",arguments:{roomId,askId}});
            assert.deepEqual(item.structuredContent,mcp.body.result.structuredContent);
          } finally { await sdk.close(); }
        }
        const catalog=await client.post(origin+"/mcp",{headers:{...headers,Origin:origin},data:{jsonrpc:"2.0",id:2,method:"tools/list"}});
        const names=(await catalog.json()).result.tools.map(t=>t.name).sort();
        assert.deepEqual(names,["room_list_needs_you","room_read_decision_gate","room_record_decision"]);
        assert.equal((await rpc("room_post_message",{roomId})).body.error?.code,-32602);
      }
    }
    matrix.push({role,http:http.status(),view:renderStatus,mcp:mcp.outcome,mcpTransport:mcp.status,principal:role==="primary"?"saved agent linked by human":"human"});
  }
  await decisionPage.getByLabel("Both hold in their stated scopes").check();
  await decisionPage.getByLabel("Reasoning").fill("The launcher and session-bound reader are different scopes.");
  await decisionPage.getByLabel("Defect to fix").fill("Use shared session resolution to authorize the selected Ask.");
  const recorded=decisionPage.waitForResponse(response=>response.request().method()==="POST"&&new URL(response.url()).pathname===path);
  await decisionPage.getByRole("button",{name:"Record decision"}).click();
  assert.equal((await recorded).status(),200);
  await decisionPage.getByText("The launcher and session-bound reader are different scopes.",{exact:true}).waitFor();
  await decisionPage.getByRole("link",{name:"Work / Needs you"}).click();
  await decisionPage.getByText("No decisions need your attention.").waitFor();
  const selected=async()=> (await requesterRpc("room_read_decision_gate",{roomId,askId})).body.result.structuredContent;
  const initial=(await selected()).decision;
  assert.equal(initial.actorId,"requester");
  const secondRevision="b".repeat(40), fixedRevision="c".repeat(40);
  const base={roomId,askId};
  const firstClaim=claimFix(store.db,{...base,actorId:"fixer",decisionId:initial.requestId,expectedRevision:revision,observedRevision:secondRevision});
  assert.equal(firstClaim.started,false);
  assert.equal(firstClaim.status,"stale");
  const reopened=(await requesterRpc("room_list_needs_you",{roomId})).body.result.structuredContent.items;
  assert.equal(reopened[0].askId,askId);
  assert.equal(reopened[0].revision,secondRevision);
  const nextInput={roomId,askId,requestId:"simulated-requester-confirmation",choice:"both_hold",expectedRevision:secondRevision,
    rationale:"Both scoped findings still hold after the unrelated commit.",defect:"Authorize the selected Ask through the same account session."};
  const next=(await requesterRpc("room_record_decision",nextInput)).body.result.structuredContent;
  assert.equal(next.decision.actorId,"requester");
  const replay=(await requesterRpc("room_record_decision",nextInput)).body.result.structuredContent;
  assert.equal(replay.duplicate,true);
  assert.equal(next.decisions.length,2);
  assert.equal(next.decisions[0].status,"stale");
  assert(claimFix(store.db,{...base,actorId:"fixer",decisionId:nextInput.requestId,expectedRevision:secondRevision,observedRevision:secondRevision}).started);
  verifyFix(store.db,{...base,actorId:"verifier",revision:fixedRevision,evidence:{testOutput:"Disposable matrix fixture verification"}});
  assert.equal((await selected()).status,"complete");
  assert.deepEqual((await requesterRpc("room_list_needs_you",{roomId})).body.result.structuredContent.items,[]);
  console.log(JSON.stringify({matrix, simulatedHumanAccountDecisions:2, agentDecisionRefused:true, nativeMcpSupportsHumanAccountSession:true,
    staleClaimStarted:false,duplicateDecisionCount:0,complete:true,decisionClearsWorkList:true}));

} finally {
  await browser?.close(); server.closeStreams(); server.closeAllConnections();
  if(server.listening) await new Promise(resolve=>server.close(resolve)); store.close();
}
