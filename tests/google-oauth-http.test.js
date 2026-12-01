// HTTP integration tests for Google sign-in (phase 2): the
// /api/auth/google/start and /api/auth/google/callback routes in
// server/http.mjs, wired to server/google-oauth.mjs with no Clerk and no
// provider-onboarding. Google's token and JWKS endpoints are mocked; no
// network calls, no real credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { clientId, clientSecret, sub, googleAuth } from "../scripts/helpers/google-oauth-fixture.mjs";
import { createAcceptanceFixture } from "../scripts/acceptance-fixture.mjs";
import { createRoomServer } from "../server/http.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { GOOGLE_START_PATH, GOOGLE_CALLBACK_PATH, GOOGLE_SCOPES, googleCallbackResumePage } from "../server/google-oauth.mjs";
import * as T from "../src/events.js";

async function startServer(t, f, options = {}) {
  const server = createRoomServer({ store: f.store, ...options });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    f.store.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}


function authCookie(f, accountId, withMethod = null) {
  const slot = f.store.createAccountSessionSlot();
  const revision = slot.session.sessionRevision;
  if (withMethod) f.store.loginAccountSessionWithMethod(slot.token, accountId, revision, { method: withMethod });
  else f.store.loginAccountSession(slot.token, f.store.issueAccountAccessKey(accountId), revision);
  return { cookie: `account_session=${slot.token}`, csrf: f.store.accountSessionSlot(slot.token).csrf };
};

const accountCookie = res => {
  const setCookie = res.headers.get("set-cookie") || "";
  const match = /account_session=([A-Za-z0-9_-]{43})/.exec(setCookie);
  return match?.[1] ?? null;
};

async function beginFlow(origin, cookieHeader) {
  const start = await fetch(origin + GOOGLE_START_PATH, {
    redirect: "manual", headers: cookieHeader ? { Cookie: cookieHeader } : {}
  });
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.get("location"));
  assert.equal(authorize.origin, "https://accounts.google.com");
  assert.equal(authorize.searchParams.get("client_id"), clientId);
  assert.equal(authorize.searchParams.get("redirect_uri"), origin + GOOGLE_CALLBACK_PATH);
  assert.equal(authorize.searchParams.get("scope"), GOOGLE_SCOPES);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.match(authorize.searchParams.get("state") || "", /^[A-Za-z0-9_-]{43}$/);
  return { authorize, slotCookie: accountCookie(start) };
}

test("start redirects to Google with PKCE and mints an account session slot", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const { slotCookie } = await beginFlow(origin);
  assert.ok(slotCookie, "start sets the account session cookie");
  const slot = f.store.accountSessionSlot(slotCookie);
  assert.equal(slot.account, null, "slot is unauthenticated until the callback");
});

test("start reuses the existing account session slot", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const first = await beginFlow(origin);
  const second = await beginFlow(origin, `account_session=${first.slotCookie}`);
  assert.equal(second.slotCookie, null, "no new slot cookie when one already exists");
});

test("start is 503 with honest JSON when Google is not configured", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f);
  const res = await fetch(origin + GOOGLE_START_PATH, { redirect: "manual" });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.reason, "google_not_configured");
  assert.equal(JSON.stringify(body).includes(clientSecret), false);
});

test("unconfigured Google browser navigation returns to sign-in without minting a session", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f);
  const res = await fetch(origin + GOOGLE_START_PATH, { redirect: "manual", headers: { Accept: "text/html,application/xhtml+xml" } });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/?google=unavailable");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(await res.text(), "");
});

test("configured Google browser navigation still begins the PKCE flow", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const res = await fetch(origin + GOOGLE_START_PATH, { redirect: "manual", headers: { Accept: "text/html" } });
  assert.equal(res.status, 302);
  const authorize = new URL(res.headers.get("location"));
  assert.equal(authorize.origin, "https://accounts.google.com");
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.ok(accountCookie(res));
});

test("start rejects non-GET methods", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const res = await fetch(origin + GOOGLE_START_PATH, { method: "POST" });
  assert.equal(res.status, 405);
});

test("callback success establishes the session and returns the same-origin page", async t => {
  const f = createAcceptanceFixture();
  // The Google account already belongs to commons, so the landing opens it.
  const pre = f.store.createAccountSessionSlot();
  f.store.loginAccountSessionWithGoogle(pre.token, sub, 0);
  f.store.command(f.keys.owner, "commons", { id: "google-member-1", type: T.EVENT_TYPES.MEMBER_ADDED,
    data: { memberId: "googler", displayName: "Googler", kind: "human", permissions: [] } });
  f.store.bindHumanAccount("commons", "googler", `google:${sub}`);

  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const { authorize, slotCookie } = await beginFlow(origin);
  const callback = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&code=code-fixture`,
    { redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` } });
  assert.equal(callback.status, 200);
  const html = await callback.text();
  assert.match(html, /content="0;url=\/\?room=commons&amp;google=signed-in"/);
  const sessionCookie = accountCookie(callback);
  // QAS-702: the callback mints a fresh slot token — the pre-login token is
  // dead and the fresh cookie token carries the Google session.
  assert.ok(sessionCookie && sessionCookie !== slotCookie, "the callback rotates the session slot");
  assert.throws(() => f.store.authenticateAccountSession(slotCookie), { code: "unauthenticated" });
  const session = f.store.authenticateAccountSession(sessionCookie);
  assert.equal(session.account.id, `google:${sub}`);
  assert.doesNotMatch(session.account.id, /@/);
  // The account row uses the Google subject, never the email address.
  const row = f.store.db.prepare("SELECT id, origin FROM accounts WHERE id=?").get(`google:${sub}`);
  assert.equal(row.origin, "google");
  // No secret material leaks into the returned page.
  assert.equal(html.includes(clientSecret), false);
  assert.equal(html.includes("code-fixture"), false);
});

test("callback success without rooms lands on the account home, session established", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const { authorize, slotCookie } = await beginFlow(origin);
  const callback = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&code=code-fixture`,
    { redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` } });
  assert.equal(callback.status, 200);
  const html = await callback.text();
  // A fresh account has no rooms: the post-login page must land on the
  // account home (room list + "New room" + invite redemption), not the
  // error path that silently bounced users back to the login form.
  assert.match(html, /url=\/\?account=1/);
  const sessionCookie = accountCookie(callback);
  assert.ok(sessionCookie, "session cookie is set even without a room to open");
  const session = f.store.authenticateAccountSession(sessionCookie);
  assert.equal(session.account.id, `google:${sub}`);
});

async function googleLanding(t, f) {
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const { authorize, slotCookie } = await beginFlow(origin);
  const callback = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&code=code-fixture`,
    { redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` } });
  assert.equal(callback.status, 200);
  assert.equal(callback.headers.get("x-room-auth-failure"), null);
  const sessionCookie = accountCookie(callback);
  assert.equal(f.store.authenticateAccountSession(sessionCookie).account.id, `google:${sub}`);
  return /content="0;url=([^"]+)"/.exec(await callback.text())?.[1];
}

function googleMemberOfCommons(f) {
  const pre = f.store.createAccountSessionSlot();
  f.store.loginAccountSessionWithGoogle(pre.token, sub, 0);
  f.store.command(f.keys.owner, "commons", { id: "google-member-1", type: T.EVENT_TYPES.MEMBER_ADDED,
    data: { memberId: "googler", displayName: "Googler", kind: "human", permissions: [] } });
  f.store.bindHumanAccount("commons", "googler", `google:${sub}`);
}

test("callback never lands on an archived room: archived-only membership goes to the account home", async t => {
  const f = createAcceptanceFixture();
  googleMemberOfCommons(f);
  f.store.command(f.keys.owner, "commons", { id: "archive-commons", type: T.EVENT_TYPES.ROOM_ARCHIVED, data: {} });
  assert.match(await googleLanding(t, f), /^\/\?account=1&amp;google=signed-in$/);
});

test("callback skips an archived room that sorts before the active one", async t => {
  const f = createAcceptanceFixture();
  googleMemberOfCommons(f);
  // "a-archived" sorts before "commons"; it is archived history, so the active room wins.
  f.store.db.prepare("INSERT INTO rooms (id, sequence, projection, archived_at) VALUES ('a-archived', 0, ?, ?)")
    .run(JSON.stringify({ room: { ownerId: "owner", title: "Old" }, members: {} }), new Date(0).toISOString());
  f.store.db.prepare("INSERT INTO member_accounts (room_id, member_id, account_id, origin) VALUES ('a-archived', 'googler', ?, 'human')")
    .run(`google:${sub}`);
  assert.match(await googleLanding(t, f), /^\/\?room=commons&amp;google=signed-in$/);
});

test("callback with a state mismatch provisions no account", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const { slotCookie } = await beginFlow(origin);
  const bad = await fetch(`${origin}${GOOGLE_CALLBACK_PATH}?state=${"x".repeat(43)}&code=code-fixture`, { redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` } });
  assert.equal(bad.status, 200);
  assert.match(await bad.text(), /url=\/\?google=error/);
  assert.equal(bad.headers.get("set-cookie") || "", "");
  // Internal stage and schema hints stay in the server log, never on the response.
  assert.equal(bad.headers.get("X-Room-Auth-Diagnostic"), null);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM accounts WHERE id LIKE 'google:%'").get().n, 0);
});

test("callback with a provider denial provisions no account", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const { authorize, slotCookie } = await beginFlow(origin);
  const denied = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&error=access_denied`,
    { redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` } });
  assert.equal(denied.status, 200);
  assert.match(await denied.text(), /url=\/\?google=error/);
  assert.equal(denied.headers.get("X-Room-Auth-Diagnostic"), null);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM accounts WHERE id LIKE 'google:%'").get().n, 0);
});

test("callback is 503 with honest JSON when Google is not configured", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f);
  const res = await fetch(`${origin}${GOOGLE_CALLBACK_PATH}?state=${"y".repeat(43)}&code=x`, { redirect: "manual" });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.reason, "google_not_configured");
});

test("callback rejects non-GET methods", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const res = await fetch(origin + GOOGLE_CALLBACK_PATH, { method: "POST" });
  assert.equal(res.status, 405);
});

test("second login with the same Google subject reuses the account", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  for (let i = 0; i < 2; i++) {
    const { authorize, slotCookie } = await beginFlow(origin);
    const callback = await fetch(
      `${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&code=code-${i}`,
      { redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` } });
    assert.equal(callback.status, 200);
    const session = f.store.authenticateAccountSession(accountCookie(callback));
    assert.equal(session.account.id, `google:${sub}`);
  }
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM accounts WHERE id=?").get(`google:${sub}`).n, 1);
});


test("GET /api/auth/google/link/start 401s anonymously, 503s when Google is not configured", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f);
  // Auth is checked before provider configuration: anonymous callers get
  // 401 without learning whether Google is configured.
  const anon = await fetch(origin + "/api/auth/google/link/start", { redirect: "manual" });
  assert.equal(anon.status, 401);

  const accountId = "google-link-start-503";
  f.store.createAccount(accountId, "link-start-fixture");
  const magic = f.store.accountLogins.linkMagicMethod(accountId, { email: "googlelink503@example.invalid" });
  const creds = authCookie(f, accountId, { kind: "magic", ref: magic.id });
  const res = await fetch(origin + "/api/auth/google/link/start", {
    redirect: "manual", headers: { Cookie: creds.cookie } });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).reason, "google_not_configured");
});

test("Google callback links through the shared account-login model", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const { authorize, slotCookie } = await beginFlow(origin);
  const callback = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&code=code-shared`,
    { redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` } });
  assert.equal(callback.status, 200);
  const session = f.store.authenticateAccountSession(accountCookie(callback));
  // The account is linked through the shared model: the OAuth subject
  // resolves to the signed-in account via findAccountByOAuth.
  assert.equal(f.store.accountLogins.findAccountByOAuth("google", sub), session.account.id);
  const methods = f.store.accountLogins.listMethods(session.account.id);
  assert.ok(methods.some(m => m.type === "oauth" && m.provider === "google" && !m.disabled),
    "expected a linked Google OAuth method");
});

test("Google link intent attaches the subject to the signed-in account", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const accountId = "google-link-target";
  f.store.createAccount(accountId, "link-fixture");
  const magic = f.store.accountLogins.linkMagicMethod(accountId, { email: "googlelink@example.invalid" });
  const creds = authCookie(f, accountId, { kind: "magic", ref: magic.id });
  // Start the link flow (authenticated).
  const start = await fetch(origin + "/api/auth/google/link/start", {
    redirect: "manual", headers: { Cookie: creds.cookie } });
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.get("location"));
  const callback = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&code=code-link`,
    { redirect: "manual", headers: { Cookie: creds.cookie } });
  assert.equal(callback.status, 200);
  assert.equal(f.store.accountLogins.findAccountByOAuth("google", sub), accountId);
  const methods = f.store.accountLogins.listMethods(accountId);
  assert.ok(methods.some(m => m.type === "oauth" && m.provider === "google" && !m.disabled),
    "expected Google linked to the signed-in account");
});

for (const stale of ["missing", "expired", "malformed"]) test(`Google start replaces a ${stale} session cookie`, async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const slot = f.store.createAccountSessionSlot();
  if (stale === "expired") f.store.db.prepare("UPDATE account_session_slots SET expires_at=0 WHERE hash=?").run(slot.session.credentialHash);
  const old = stale === "missing" ? "x".repeat(43) : stale === "malformed" ? "bad" : slot.token;
  const flow = await beginFlow(origin, `account_session=${old}`);
  assert.ok(flow.slotCookie);
  assert.notEqual(flow.slotCookie, old);
  // A real browser sends back the cookie the start response set; the callback
  // must carry the same session slot the flow's state was issued for.
  const callback = await fetch(origin + GOOGLE_CALLBACK_PATH + "?state=" + flow.authorize.searchParams.get("state") + "&code=fixture",
    { redirect: "manual", headers: { Cookie: `account_session=${flow.slotCookie}` } });
  assert.equal(callback.headers.get("X-Room-Auth-Failure"), null);
  const token = accountCookie(callback);
  assert.ok(token);
  const session = await fetch(origin + "/api/account-session", { headers: { Cookie: `account_session=${token}` } });
  assert.equal((await session.json()).authenticated, true);
});

// Login-CSRF: the OAuth state is issued for the browser session that started
// the flow (RFC 6749 section 10.12). An attacker who starts a flow, completes
// Google's consent themselves, and tricks a victim into loading the captured
// callback URL must not land the victim in the attacker's session.
test("callback completing a state issued to another browser fails closed (login CSRF)", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  // Attacker starts the flow in their own browser and completes Google's
  // consent, capturing the callback URL for their state.
  const attacker = await beginFlow(origin);
  const attackerState = attacker.authorize.searchParams.get("state");
  // The victim has their own unrelated session slot.
  const victim = await beginFlow(origin);
  // The victim is tricked into loading the attacker's callback URL.
  const attack = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${attackerState}&code=code-fixture`,
    { redirect: "manual", headers: { Cookie: `account_session=${victim.slotCookie}` } });
  assert.equal(attack.status, 200);
  // Fail closed: the victim must not be authenticated, and no Google account
  // may be provisioned from the cross-session completion.
  assert.match(await attack.text(), /url=\/\?google=error/);
  assert.equal(attack.headers.get("set-cookie") || "", "");
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM accounts WHERE id LIKE 'google:%'").get().n, 0);
});

test("callback with a valid state but no session cookie fails closed", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { googleAuth: googleAuth() });
  const attacker = await beginFlow(origin);
  const attackerState = attacker.authorize.searchParams.get("state");
  // A browser carrying no session cookie cannot be the one that started the
  // flow, so the completion must fail rather than adopting the state's slot.
  const attack = await fetch(
    `${origin}${GOOGLE_CALLBACK_PATH}?state=${attackerState}&code=code-fixture`,
    { redirect: "manual" });
  assert.equal(attack.status, 200);
  const bridge = await attack.text();
  assert.match(bridge, /room_oauth_resume=1/);
  assert.equal(attack.headers.get("referrer-policy"), "no-referrer");
  const refused = await fetch(`${origin}${GOOGLE_CALLBACK_PATH}?state=${attackerState}&code=code-fixture&room_oauth_resume=1`);
  assert.match(await refused.text(), /url=\/\?google=error/);
  assert.equal(attack.headers.get("set-cookie") || "", "");
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM accounts WHERE id LIKE 'google:%'").get().n, 0);
  // A missing browser cookie never adopts or consumes the saved state's slot.
  const legitimate = await fetch(`${origin}${GOOGLE_CALLBACK_PATH}?state=${attackerState}&code=code-fixture&room_oauth_resume=1`, {headers:{Cookie:`account_session=${attacker.slotCookie}`}});
  assert.equal(legitimate.headers.get("x-room-auth-failure"), null);

});


test("Google callback bridge is bounded, local and escapes provider query data", () => {
  const html = googleCallbackResumePage('https://room.example/api/auth/google/callback?state=x&code=%22%3E%3Cscript%3E&next=https://evil.example');
  assert.match(html, /url=\/api\/auth\/google\/callback\?/);
  assert.match(html, /room_oauth_resume=1/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /name="referrer" content="no-referrer"/);
  assert.throws(() => googleCallbackResumePage('https://room.example/evil?state=x'), {code:'google_callback_invalid'});
  assert.throws(() => googleCallbackResumePage('https://room.example/api/auth/google/callback?code='+'x'.repeat(16385)), {code:'google_callback_invalid'});
});

test('research: Google login renews an old browser slot and cookie', async t => {
 const f=createAcceptanceFixture();f.store.now=()=>Date.now()-29*86400000;const slot=f.store.createAccountSessionSlot();
 f.store.now=()=>Date.now();
 const origin=await startServer(t,f,{googleAuth:googleAuth()});
 const flow=await beginFlow(origin,`account_session=${slot.token}`);
 const callback=await fetch(`${origin}${GOOGLE_CALLBACK_PATH}?state=${flow.authorize.searchParams.get('state')}&code=code-fixture`,{redirect:'manual',headers:{Cookie:`account_session=${slot.token}`}});
 assert.equal(callback.status,200,await callback.clone().text());const token=accountCookie(callback);assert.ok(token);assert.notEqual(token,slot.token);
 const session=f.store.authenticateAccountSession(token);assert.ok(session.expiresAt-f.store.now()>29*86400000);
 const cookie=callback.headers.get('set-cookie');const maxAge=Number(/Max-Age=(\d+)/i.exec(cookie)?.[1]);assert.ok(maxAge>29*86400,`max-age ${maxAge}`);
 assert.throws(()=>f.store.authenticateAccountSession(slot.token),{code:'unauthenticated'});
});

const bootstrapEmail = "fixture-owner@example.com";
const ownerBootstrap = { roomId: "owner-bootstrap-room", accountId: "local-fixture-owner", email: bootstrapEmail };
function provisionFixtureOwner(f) {
  f.store.initialize(initialRoom(ownerBootstrap.roomId));
  f.store.createAccount(ownerBootstrap.accountId);
  f.store.bindHumanAccount(ownerBootstrap.roomId, "owner", ownerBootstrap.accountId);
}
async function finishFixtureGoogle(origin) {
  const { authorize, slotCookie } = await beginFlow(origin);
  return fetch(`${origin}${GOOGLE_CALLBACK_PATH}?state=${authorize.searchParams.get("state")}&code=owner-fixture`, {
    redirect: "manual", headers: { Cookie: `account_session=${slotCookie}` }
  });
}

test("first verified Workspace sign-in attaches to the exact local Room owner and remembers the Google subject", async t => {
  const f = createAcceptanceFixture();
  provisionFixtureOwner(f);
  const accountsBefore = f.store.db.prepare("SELECT COUNT(*) n FROM accounts").get().n;
  const origin = await startServer(t, f, {
    emailGoogleOnly: true, googleOwnerBootstrap: ownerBootstrap,
    googleAuth: googleAuth({ email: bootstrapEmail, email_verified: true, hd: "example.com" })
  });
  let ownerSession;
  for (let index = 0; index < 2; index++) {
    const callback = await finishFixtureGoogle(origin);
    const token = accountCookie(callback);
    assert.ok(token, callback.headers.get("x-room-auth-failure"));
    assert.equal(f.store.authenticateAccountSession(token).account.id, ownerBootstrap.accountId);
    ownerSession = token;
  }
  assert.equal(f.store.roomOwnerId(ownerBootstrap.roomId), "owner");
  assert.equal(f.store.db.prepare("SELECT COUNT(*) n FROM accounts").get().n, accountsBefore);
  assert.equal(f.store.accountLogins.findAccountByOAuth("google", sub), ownerBootstrap.accountId);
  assert.equal(f.store.accountLogins.findAccountHoldingEmail(bootstrapEmail), ownerBootstrap.accountId);
  assert.equal(f.store.accountLogins.listMethods(ownerBootstrap.accountId).length, 2);
  const credentials = { email: bootstrapEmail, password: "synthetic-owner-password" };
  const owner = f.store.authenticateAccountSession(ownerSession);
  const headers = { Origin: origin, "Content-Type": "application/json" };
  const googleMethod = f.store.accountLogins.listMethods(ownerBootstrap.accountId).find(method => method.provider === "google");
  const disable = await fetch(origin + "/api/auth/methods/disable", {
    method: "POST", headers: { ...headers, Cookie: `account_session=${ownerSession}`, "X-CSRF-Token": owner.csrf },
    body: JSON.stringify({ id: googleMethod.id })
  });
  assert.equal(disable.status, 409, "a magic method cannot serve as a fallback when mail is disabled");
  const password = await fetch(origin + "/api/auth/password/set", {
    method: "POST", headers: { ...headers, Cookie: `account_session=${ownerSession}`, "X-CSRF-Token": owner.csrf },
    body: JSON.stringify({ password: credentials.password })
  });
  assert.equal(password.status, 201);
  assert.ok(f.store.accountLogins.listMethods(ownerBootstrap.accountId).find(method => method.type === "password").verifiedAt);
  const slot = f.store.createAccountSessionSlot();
  const signedIn = await fetch(origin + "/api/auth/password/login", {
    method: "POST", headers,
    body: JSON.stringify({ ...credentials, sessionToken: slot.token, sessionRevision: slot.session.sessionRevision })
  });
  assert.equal(signedIn.status, 200);
  assert.equal(f.store.authenticateAccountSession(accountCookie(signedIn)).account.id, ownerBootstrap.accountId);
  assert.equal(f.store.accountForMember(ownerBootstrap.roomId, "owner").id, ownerBootstrap.accountId);
});

for (const [label, claims, conflict] of [
  ["external Google email", { email: bootstrapEmail, email_verified: true }, false],
  ["wrong Workspace", { email: bootstrapEmail, email_verified: true, hd: "other.example" }, false],
  ["held email", { email: bootstrapEmail, email_verified: true, hd: "example.com" }, true],
]) {
  test(`Google bootstrap refuses ${label} without assigning room ownership`, async t => {
    const f = createAcceptanceFixture();
    provisionFixtureOwner(f);
    if (conflict) {
      f.store.createAccount("other-account");
      f.store.accountLogins.linkMagicMethod("other-account", { email: bootstrapEmail });
    }
    const origin = await startServer(t, f, { googleOwnerBootstrap: ownerBootstrap, googleAuth: googleAuth(claims) });
    const callback = await finishFixtureGoogle(origin);
    assert.equal(accountCookie(callback), null);
    assert.equal(f.store.accountLogins.listMethods(ownerBootstrap.accountId).length, 0);
    assert.equal(f.store.accountForMember(ownerBootstrap.roomId, "owner").id, ownerBootstrap.accountId);
  });
}

test("a different Google subject cannot re-claim an owner that already has its Google login", async t => {
  const f = createAcceptanceFixture();
  provisionFixtureOwner(f);
  f.store.accountLogins.linkOAuthMethod(ownerBootstrap.accountId, {
    provider: "google", subject: "111111111111111111111", email: bootstrapEmail
  });
  const origin = await startServer(t, f, {
    googleOwnerBootstrap: ownerBootstrap,
    googleAuth: googleAuth({ email: bootstrapEmail, email_verified: true, hd: "example.com" })
  });
  const callback = await finishFixtureGoogle(origin);
  assert.equal(accountCookie(callback), null);
  assert.equal(f.store.accountLogins.findAccountByOAuth("google", sub), null);
  assert.equal(f.store.accountLogins.listMethods(ownerBootstrap.accountId).length, 1);
});

test("email and Google policy hides legacy providers and rejects other human login routes", async t => {
  const f = createAcceptanceFixture();
  const origin = await startServer(t, f, { emailGoogleOnly: true, googleAuth: googleAuth() });
  const { providers } = await (await fetch(origin + "/api/auth/signin-options")).json();
  assert.equal(providers.google.configured, true);
  assert.equal(providers.github.configured, false);
  assert.equal(providers.passkey.configured, false);
  for (const path of ["/api/auth/github/start", "/api/auth/passkey/authenticate/options", "/api/auth/recovery-codes/redeem"]) {
    const response = await fetch(origin + path, { redirect: "manual" });
    assert.equal(response.status, 404, path);
  }
  const denied = await fetch(origin + "/api/account-session", { method: "POST", headers: { Origin: origin } });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, "account_key_login_disabled");
});
