import {readCurrentRecord,withCurrentReadContext} from "../server/current-room-repository.mjs";
import { captureDesignEvidence } from "./visual-regression-helper.mjs";
import { clickChrome } from "./room-chrome.mjs";
// Simulated human journey against disposable first-party data, not human research.
// Issue #6 A2: an account that administers membership creates a room from Rooms,
// opens it, archives it as its owner (read only afterwards; the switcher shows it
// as a read-only entry, never as a working "Open" button), and a member leaves a
// room from About and no longer finds it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { chromium } from "playwright";
import { createAcceptanceFixture } from "./acceptance-fixture.mjs";
import { createRoomServer } from "../server/http.mjs";
import { EVENT_TYPES as T } from "../src/events.js";
import { signInFixture } from "./auth-signin.mjs";
import { ensureSidebarClosed, ensureSidebarOpen, openSettings, openConversation } from "./room-chrome.mjs";
import { seedAccountAgentEnrollment } from "../tests/helpers/account-agent-enrollment-source.mjs";

async function setup(t, viewport, {withEnrollment=false}={}) {
  const f = createAcceptanceFixture();
  f.store.command(f.keys.owner, "commons", { id: crypto.randomUUID(), type: T.MEMBER_ADDED,
    data: { memberId: "admin", displayName: "Test admin", kind: "human", permissions: ["manage_members"] } });
  f.store.createAccount("admin-account"); f.store.completeOnboarding("admin-account"); f.store.bindHumanAccount("commons", "admin", "admin-account");
  const enrollment = withEnrollment ? seedAccountAgentEnrollment(f.store) : null;
  if(enrollment)f.store.completeOnboarding("john");
  let proxy, server, secureOrigin;
  if(withEnrollment){
    const key=join(f.directory,"browser-key.pem"), cert=join(f.directory,"browser-cert.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=localhost"],{stdio:"ignore"});
    proxy=createServer({key:readFileSync(key),cert:readFileSync(cert)},(req,res)=>{
      const upstream=request({hostname:"127.0.0.1",port:server.address().port,path:req.url,method:req.method,headers:req.headers},response=>{
        res.writeHead(response.statusCode,response.headers); response.pipe(res);
      });
      upstream.on("error",()=>{res.writeHead(502);res.end();}); req.pipe(upstream);
    });
    await new Promise((resolve,reject)=>proxy.once("error",reject).listen(0,"127.0.0.1",resolve));
    secureOrigin="https://127.0.0.1:"+proxy.address().port;
  }
  server = createRoomServer({ store: f.store, streamInterval: 40,
    ...(withEnrollment?{origin:secureOrigin,accountAgentEnrollmentEnabled:true,mcpOAuthLoopback:true}:{}) });
  await new Promise((resolve,reject) => server.once("error",reject).listen(0, "127.0.0.1", resolve));
  const origin = secureOrigin ?? ("http://127.0.0.1:" + server.address().port);
  let browser;
  t.after(async () => {
    await browser?.close(); server.closeStreams(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    if(proxy){proxy.closeAllConnections();await new Promise(resolve=>proxy.close(resolve));}
    f.store.close(); rmSync(f.directory, { recursive: true, force: true });
  });
  browser = await chromium.launch({ headless: true, ...(process.env.ROOM_TEST_CHROMIUM_PATH ? { executablePath: process.env.ROOM_TEST_CHROMIUM_PATH } : {}) });
  const context = await browser.newContext({ viewport, reducedMotion: "reduce", ignoreHTTPSErrors:withEnrollment });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message)); page.on("dialog", dialog => dialog.accept());
  t.after(() => assert.deepEqual(errors, []));
  const login = async accountId => {
    await page.goto(origin + "/?account=1");
    await signInFixture(page, f.store.issueAccountAccessKey(accountId));
    await page.locator("#account-rooms-panel").waitFor();
  };
  const roomCount = () => f.store.db.prepare("SELECT count(*) AS n FROM rooms").get().n;
  const roomMetadata = id => withCurrentReadContext(f.store.db, id, () => readCurrentRecord(f.store.db, id, "metadata", "room"));
  return { ...f, page, origin, login, roomCount, roomMetadata, enrollment };
}

test("signed-in owner creates a private room with a saved agent and an assignment", {timeout:60000}, async t=>{
  const f=await setup(t,{width:1440,height:1000},{withEnrollment:true});
  const {page}=f;
  await f.login("john");
  await clickChrome(page,"#nav-rooms");
  await page.locator("#account-room-create summary").click();
  await page.locator("#account-room-title").fill("Private agent research");
  await page.locator("#account-room-purpose").fill("Review the enrollment fixture.");
  await page.locator("#account-room-name").fill("John");
  await page.locator("#account-room-private").check();
  await page.getByRole("checkbox",{name:"Bring my verified agents"}).check();
  const task="Summarize the fixture enrollment evidence.";
  await page.locator("#account-room-agent-tasks textarea").fill(task);
  await page.locator("#account-room-submit").click();
  await page.locator("#main").waitFor({state:"visible"});
  assert.equal(await page.locator("#room-title").textContent(),"Private agent research");
  const roomId=new URL(page.url()).searchParams.get("room");
  assert.equal(f.store.accountForMember(roomId,"owner").id,"john");
  assert.equal(f.store.db.prepare("SELECT identity_id FROM identity_links WHERE room_id=? AND member_id='claude'").get(roomId).identity_id,f.enrollment.identity.identityId);
  assert.equal(f.roomMetadata(roomId).publicPage?.enabled??false,false);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM commands WHERE room_id=? AND actor_id='claude'").get(roomId).n,0);
  const receipt=JSON.parse(f.store.db.prepare("SELECT counts_json FROM operator_actions WHERE target_id=? AND action='account_agent_bulk_enrollment_v1'").get(roomId).counts_json);
  assert.ok(receipt.agents[0].assignment.requestMessageId);
  await page.locator("#room-agent-enrollment-results").getByText(/host access unverified.*assignment recorded/).waitFor();
});

for (const [label, viewport] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }]]) {
  test(`room lifecycle ${label}: create from Rooms, archive as owner, archived rooms are read-only switcher entries`, { timeout: 60000 }, async t => {
    const f = await setup(t, viewport), { page } = f;
    await f.login("admin-account");
    await clickChrome(page, "#nav-rooms");
    const commons = page.locator('[data-account-room="commons"]');
    await commons.waitFor();
    assert.equal(await commons.getAttribute("data-room-archived"), "false");
    assert.equal(await commons.locator("small").textContent(), "Personal");
    assert.equal(await commons.locator("span").textContent(), "Open");
    // Create: the form asks for what the room.created event needs and nothing else.
    await page.locator("#account-room-create summary").click();
    await page.locator("#account-room-title").fill("Pilot planning");
    await page.locator("#account-room-purpose").fill("Plan the synthetic pilot together.");
    await page.locator("#account-room-kind").selectOption("organization");
    await page.locator("#account-room-name").fill("Test admin");
    await captureDesignEvidence(page, { id: "create-room", title: "Create room form", fixture: "acceptance admin account; existing room membership", testName: t.name, component: "form controls" });
    const before = f.roomCount();
    await page.locator("#account-room-submit").click();
    await page.locator("#main").waitFor({ state: "visible" });
    assert.equal(await page.locator("#room-title").textContent(), "Pilot planning");
    assert.equal(await page.locator("#room-kind-badge").textContent(), "Organization");
    assert.equal(f.roomCount(), before + 1);
    const created = new URL(page.url()).searchParams.get("room");
    assert.ok(created); assert.ok(f.store.db.prepare("SELECT id FROM rooms WHERE id=?").get(created));
    assert.equal(f.roomMetadata(created).title, "Pilot planning");
    assert.equal(f.store.accountForMember(created, "owner").id, "admin-account", "the creator owns the room through the same account");
    assert.equal(f.roomMetadata(created).kind, "organization");
    assert.equal(await page.locator("#room-archived-note").isHidden(), true);
    assert.equal(await page.locator("#message-input").isDisabled(), false);
    await openConversation(page); // #6322: entering the new room lands on Updates
    await captureDesignEvidence(page, { id: "created-room", title: "Created room and empty composer", fixture: "actual room creation from Rooms", testName: t.name, component: "empty state and composer" });
    await page.locator("#message-input").fill("First note before archiving.");
    await page.locator('#message-form button[type="submit"]').click();
    await page.locator("#message-list").getByText("First note before archiving.").first().waitFor();
    // Archive: owner only, from About; afterwards the room is read only and says so.
    await openSettings(page, "room-about");
    await page.locator("#room-archive-button").waitFor({ state: "visible" });
    assert.equal(await page.locator("#room-leave-button").isHidden(), true, "the owner cannot leave");
    // A failed archive is reported inside the dialog the button lives in. A
    // page notice is painted under a modal's backdrop, so it used to look as
    // though the click had done nothing at all.
    await page.route("**/commands", route => route.request().method() === "POST"
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "synthetic" } }) })
      : route.continue());
    await page.locator("#room-archive-button").click();
    await page.locator("#room-about-status").waitFor({ state: "visible" });
    assert.match(await page.locator("#room-about-status").textContent(), /Couldn’t archive the room/);
    assert.equal(await page.locator("#settings-dialog").evaluate(node => node.open), true, "the dialog stays where the reader is");
    assert.equal(await page.locator("#room-archive-button").isDisabled(), false, "and the control is ready to try again");
    assert.equal(f.roomMetadata(created).archivedAt ?? null, null, "nothing was archived");
    await page.unroute("**/commands");
    await page.locator("#room-archive-button").click();
    // The note lives in the sidebar, which is behind the Menu button on a
    // phone, so on mobile the archived state is one tap away rather than on
    // screen. The toast the archive raises is the immediate signal there.
    await ensureSidebarOpen(page);
    await page.locator("#room-archived-note").waitFor({ state: "visible" });
    assert.match(await page.locator("#room-archived-note").textContent(), /^Archived .+ · read only\. Reading, export and explicit owner erasure stay available; ordinary coordination is closed\.$/);
    await ensureSidebarClosed(page);
    assert.equal(await page.locator("#message-input").isDisabled(), true);
    assert.equal(await page.locator('#message-form button[type="submit"]').isDisabled(), true);
    assert.equal(await page.locator("#new-work-button").isHidden(), true);
    assert.equal(await page.locator("#room-archive-button").isHidden(), true);
    const state = { room: f.roomMetadata(created) };
    assert.equal(typeof state.room.archivedAt, "string"); assert.equal(state.room.archivedById, "owner");
    assert.equal(f.store.db.prepare("SELECT archived_at FROM rooms WHERE id=?").get(created).archived_at, state.room.archivedAt);
    const sequence = f.store.headSequence(created);
    await page.locator("#message-list").getByText("First note before archiving.").first().waitFor();
    // Switcher: the archived room is listed read only, never as a working "Open" button.
    await clickChrome(page, "#choose-room");
    const row = page.locator(`[data-account-room="${created}"]`);
    await row.waitFor();
    assert.equal(await row.getAttribute("data-room-archived"), "true");
    assert.equal(await row.locator("small").textContent(), "Organization · Archived");
    assert.equal(await row.locator("span").textContent(), "Read only");
    assert.equal(await row.getAttribute("aria-label"), "Read archived room Pilot planning");
    assert.equal(await commons.locator("span").textContent(), "Open", "the other room is unchanged");
    await row.click();
    await page.locator("#main").waitFor({ state: "visible" });
    await ensureSidebarOpen(page);
    await page.locator("#room-archived-note").waitFor({ state: "visible" });
    assert.equal(await page.locator("#message-input").isDisabled(), true);
    await page.locator("#message-list").getByText("First note before archiving.").first().waitFor();
    assert.equal(f.store.headSequence(created), sequence, "reading an archived room records nothing");
    assert.equal(f.roomMetadata(created).archivedAt, state.room.archivedAt);
  });
}

test("room lifecycle: a member leaves from About, the room leaves the switcher, and a conversation-only account cannot create rooms", { timeout: 60000 }, async t => {
  const f = await setup(t, { width: 1440, height: 1000 }), { page } = f;
  await f.login(f.store.accountForMember("commons", "guest").id);
  await clickChrome(page, "#nav-rooms");
  const row = page.locator('[data-account-room="commons"]');
  await row.waitFor(); await row.click();
  await page.locator("#main").waitFor({ state: "visible" });
  assert.equal(await page.locator("#room-kind-badge").textContent(), "Personal", "rooms from before the kind attribute read as personal");
  await openSettings(page, "room-about");
  await page.locator("#room-leave-button").waitFor({ state: "visible" });
  assert.equal(await page.locator("#room-archive-button").isHidden(), true, "only the owner archives");
  const sequence = f.store.headSequence("commons");
  await page.locator("#room-leave-button").click();
  // Access ends with the leave; the account home lands on Rooms, which no longer lists the room.
  await page.locator("#main").waitFor({ state: "hidden" });
  await page.locator("#account-rooms-panel").waitFor({ state: "visible" });
  assert.equal(f.store.roomAuthority("commons", { memberId: "guest" }).members.guest.active, false);
  assert.equal(f.store.headSequence("commons"), sequence + 1, "leaving is one recorded access change");
  await page.getByText("No rooms yet.", { exact: true }).waitFor();
  assert.equal(await page.locator("#account-rooms-list button").count(), 0);
  const before = f.roomCount();
  await page.locator("#account-room-create summary").click();
  await page.locator("#account-room-title").fill("Not allowed");
  await page.locator("#account-room-purpose").fill("A guest account cannot spawn rooms.");
  await page.locator("#account-room-name").fill("Guest");
  // The refusal still holds - leaving sets the membership inactive and keeps
  // its member_accounts row, so this account is a member who does not
  // administer, not a stranger with no rooms. Only its wording changed, with
  // RC-2026-09-19-080's "your first room is free".
  await page.locator("#account-room-submit").click();
  await page.getByText("Your first room is free to create, but more rooms need membership administration in one of your rooms.", { exact: true }).waitFor();
  assert.equal(f.roomCount(), before, "no room was created");
  assert.equal(await page.locator("#account-room-title").inputValue(), "Not allowed", "the form keeps what was typed");
});
