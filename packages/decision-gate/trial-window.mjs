// Private, foreground operator window for the single disposable trial.
import assert from "node:assert/strict";
import { readFile, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { RoomStore, PILOT_LIMITS } from "../../server/store.mjs";
import { createRoomServer } from "../../server/http.mjs";

const [root,dist,mode] = process.argv.slice(2);
const automated = mode === "--scripted-copy";
if (automated) {
  assert((await realpath(root)).startsWith("/private/tmp/room-decision-qualification."));
  assert.equal(await readFile(join(root,".scripted-copy-only"),"utf8"),"");
} else assert.equal(mode,undefined);
assert((await realpath(root)).startsWith("/private/tmp/room-decision-"));
assert.equal(await readFile(join(root,".room-decision-trial"),"utf8"),"");
assert.equal(process.env.ROOM_DECISION_GATE,"1");
const trace = JSON.parse(await readFile(join(root,"trace.json"),"utf8"));
const db = new RoomStore(join(root,"hub-copy/source.sqlite"),{bodiesAtRest:true,projectionByteLimit:PILOT_LIMITS.legacyProjectionCeilingBytes});
const gatePath = "/api/rooms/commons/decision-gates/"+trace.askId;
const assets = new Set(["/room-ask.html",...(await readdir(join(dist,"room-ask-assets"))).map(x=>"/room-ask-assets/"+x)]);
const server = createRoomServer({store:db});
const [handler] = server.listeners("request");
server.removeAllListeners("request");
let origin;
server.on("request",(req,res)=>{
  const pathname = new URL(req.url,origin).pathname;
  if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin!==origin)) {res.writeHead(403).end();return;}
  if (req.method==="GET" && assets.has(pathname)) {
    readFile(join(dist,pathname.slice(1))).then(bytes=>res.writeHead(200,{
      "content-type":pathname.endsWith(".html")?"text/html":pathname.endsWith(".css")?"text/css":"text/javascript",
      "cache-control":"no-store","referrer-policy":"no-referrer","x-content-type-options":"nosniff"
    }).end(bytes),()=>res.writeHead(404).end());return;
  }
  if (![gatePath, "/api/account-session","/api/rooms/commons/decision-gates"].includes(pathname)) {res.writeHead(404).end();return;}
  handler.call(server,req,res);
});
await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
origin = "http://127.0.0.1:"+server.address().port;
const browser = await chromium.launch({headless:automated});
try {
  const page = await browser.newPage();
  const client=page.context().request;
  const slot=await (await client.get(origin+"/api/account-session")).json();
  const account=db.ensureHumanAccountBinding("commons","owner").id;
  const response=await client.post(origin+"/api/account-session",{headers:{Origin:origin,"X-CSRF-Token":slot.csrf,"X-Session-Binding":slot.sessionBinding},
    data:{accountAccessKey:db.issueAccountAccessKey(account),expectedSessionRevision:slot.sessionRevision}});
  assert.equal(response.status(),201);
  const url=origin+"/room-ask.html?room=commons&needsYou=1&decision="+trace.askId+"&account=1";
  await page.goto(url);
  await page.getByText("Which findings hold?").waitFor();
  if (automated) {
    // The simulated requester acts only on a sibling copy of the rehearsal.
    const submit = async (rationale) => {
      await page.getByLabel("Both hold in their stated scopes").check();
      await page.getByLabel("Reasoning").fill(rationale);
      await page.getByLabel("Defect to fix").fill("The account-only requester needs the same session selection in the reader as the API.");
      const recorded = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === gatePath);
      await page.getByRole("button", {name:"Record decision"}).click();
      assert.equal((await recorded).status(),200);
    };
    await submit("Launcher isolation holds and the account-only reader refuses the requester at this revision.");
    await page.getByText(/The revision changed before the fix started/).first().waitFor();
    await submit("The unrelated commit preserves both observations. Apply the session fix to this revision.");
    await page.getByRole("status").getByText("complete",{exact:true}).or(page.getByText("complete",{exact:true})).first().waitFor({timeout:240000});
    await page.getByRole("link",{name:"Work / Needs you"}).click();
    await page.getByRole("heading",{name:"Needs you"}).waitFor();
    assert.equal(await page.locator("li a").evaluateAll((links,id)=>links.filter(a=>new URL(a.href).searchParams.get("decision")===id).length,trace.askId),0);
    console.log(JSON.stringify({fixture:true,browserDecisions:2,manualRelays:0,workCleared:true}));
  } else {
    await page.bringToFront();
    console.log("Human decision ready",url);
    await new Promise(ok=>browser.on("disconnected",ok));
  }
}finally{server.closeAllConnections();server.close();db.close();await browser.close();}
