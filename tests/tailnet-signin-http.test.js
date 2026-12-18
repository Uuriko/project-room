// HTTP integration tests for optional local-proxy Tailnet sign-in
// (GET /api/auth/tailnet, behind ROOM_TAILNET_SIGNIN=1 + ROOM_TAILNET_ALLOWLIST).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { createAcceptanceFixture } from "../scripts/acceptance-fixture.mjs";
import { initialRoom } from "../server/bootstrap.mjs";
import { createRoomServer } from "../server/http.mjs";
import { defaultServerArgs } from "../server/boot-options.mjs";
import { attemptTailnetSignin } from "../src/auth-signin-ui.js";

function provisionAccount(f, { roomId = "tailnet-room", accountId = "tailnet-owner" } = {}) {
  f.store.initialize(initialRoom(roomId));
  f.store.createAccount(accountId, "tailnet-fixture");
  f.store.bindHumanAccount(roomId, "owner", accountId);
  return { roomId, accountId };
}

function writeAllowlist(t, entries) {
  const dir = mkdtempSync(join(tmpdir(), "tailnet-allowlist-"));
  const file = join(dir, "allowlist.json");
  writeFileSync(file, JSON.stringify(entries), "utf8");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return file;
}

async function startServer(t, f, options = {}) {
  const server = createRoomServer({ store: f.store, ...options });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeStreams(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    f.store.close();
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

// Dispatch a request with a specific TCP socket peer address so non-loopback
// peer and header-spoofing cases exercise the real server handler without any
// test-only seam in production code.
async function emitWithPeer(server, { host, url = "/api/auth/tailnet", headers = {}, peer }) {
  const req = Object.assign(new EventEmitter(), {
    method: "GET",
    url,
    headers: { host, ...headers },
    socket: { remoteAddress: peer },
  });
  const responseHeaders = new Map();
  let statusCode = 200;
  const chunks = [];
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const res = {
    statusCode: 200,
    setHeader(name, value) { responseHeaders.set(String(name).toLowerCase(), value); },
    getHeader(name) { return responseHeaders.get(String(name).toLowerCase()); },
    writeHead(code, hdrs = {}) {
      statusCode = code;
      this.statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) responseHeaders.set(k.toLowerCase(), v);
      return this;
    },
    write(chunk) { if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
    end(chunk) {
      if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      finish({ status: statusCode, headers: responseHeaders, body: Buffer.concat(chunks).toString("utf8") });
    },
  };
  server.emit("request", req, res);
  return done;
}

test("tailnet sign-in returns 404 with no detail when ROOM_TAILNET_SIGNIN is off", async t => {
  const f = createAcceptanceFixture();
  const { accountId } = provisionAccount(f);
  const allowlist = writeAllowlist(t, { "owner@example.com": accountId });
  const args = defaultServerArgs({ store: f.store, env: { ROOM_TAILNET_ALLOWLIST: allowlist } });
  const { origin } = await startServer(t, f, args);

  const res = await fetch(`${origin}/api/auth/tailnet`, {
    redirect: "manual",
    headers: { "Tailscale-User-Login": "owner@example.com" },
  });
  assert.equal(res.status, 404);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("set-cookie"), null);
});

test("tailnet sign-in returns 404 with no detail when Tailscale-User-Login header is absent", async t => {
  const f = createAcceptanceFixture();
  const { accountId } = provisionAccount(f);
  const allowlist = writeAllowlist(t, { "owner@example.com": accountId });
  const { origin } = await startServer(t, f, { tailnetSignin: true, tailnetAllowlistPath: allowlist });

  const res = await fetch(`${origin}/api/auth/tailnet`, { redirect: "manual" });
  assert.equal(res.status, 404);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("set-cookie"), null);
});

test("tailnet sign-in returns 404 with no detail for non-loopback TCP peer", async t => {
  const f = createAcceptanceFixture();
  const { accountId } = provisionAccount(f);
  const allowlist = writeAllowlist(t, { "owner@example.com": accountId });
  const { server, origin } = await startServer(t, f, { tailnetSignin: true, tailnetAllowlistPath: allowlist });

  const res = await emitWithPeer(server, {
    host: new URL(origin).host,
    peer: "203.0.113.10",
  });
  assert.equal(res.status, 404);
  assert.equal(res.body, "");
  assert.equal(res.headers.get("set-cookie"), undefined);
});

test("tailnet sign-in rejects spoofed Tailscale-User-Login header from non-loopback TCP peer", async t => {
  const f = createAcceptanceFixture();
  const { accountId } = provisionAccount(f);
  const allowlist = writeAllowlist(t, { "owner@example.com": accountId });
  const auditLines = [];
  t.mock.method(console, "info", line => auditLines.push(line));
  const { server, origin } = await startServer(t, f, { tailnetSignin: true, tailnetAllowlistPath: allowlist });

  const res = await emitWithPeer(server, {
    host: new URL(origin).host,
    peer: "203.0.113.10",
    headers: {
      "tailscale-user-login": "owner@example.com",
      "x-real-ip": "127.0.0.1",
      "x-forwarded-for": "127.0.0.1",
    },
  });
  assert.equal(res.status, 404);
  assert.equal(res.body, "");
  assert.equal(res.headers.get("set-cookie"), undefined);
  assert.equal(auditLines.filter(l => String(l).includes("auth.tailnet.signin")).length, 0);
});

test("tailnet sign-in returns 404 with no detail when login is not in allowlist", async t => {
  const f = createAcceptanceFixture();
  const { accountId } = provisionAccount(f);
  const allowlist = writeAllowlist(t, { "owner@example.com": accountId });
  const { origin } = await startServer(t, f, { tailnetSignin: true, tailnetAllowlistPath: allowlist });

  for (const login of ["stranger@example.com", "constructor", "__proto__"]) {
    const res = await fetch(`${origin}/api/auth/tailnet`, {
      redirect: "manual",
      headers: { "Tailscale-User-Login": login },
    });
    assert.equal(res.status, 404, `expected 404 for ${login}`);
    assert.equal(await res.text(), "");
    assert.equal(res.headers.get("set-cookie"), null);
  }
});

test("tailnet sign-in mints account session cookie, records method 'tailnet', logs audit line, and redirects to room", async t => {
  const f = createAcceptanceFixture();
  const { roomId, accountId } = provisionAccount(f);
  const allowlist = writeAllowlist(t, { "owner@example.com": accountId });
  const auditLines = [];
  t.mock.method(console, "info", line => auditLines.push(line));
  const proxyOrigin = "https://room.example.ts.net";
  const args = defaultServerArgs({
    store: f.store,
    origin: proxyOrigin,
    trustedLocalProxy: true,
    env: { ROOM_TAILNET_SIGNIN: "1", ROOM_TAILNET_ALLOWLIST: allowlist },
  });
  const { server } = await startServer(t, f, args);

  // Pre-existing anonymous slot cookie should be rotated on login (fixation guard).
  const preSlot = f.store.createAccountSessionSlot();
  const res = await emitWithPeer(server, {
    host: new URL(proxyOrigin).host,
    peer: "127.0.0.1",
    headers: {
      "tailscale-user-login": "owner@example.com",
      "x-real-ip": "100.64.0.42",
      cookie: `__Host-account_session=${preSlot.token}`,
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), `/?room=${encodeURIComponent(roomId)}`);
  assert.equal(res.headers.get("cache-control"), "no-store");

  const setCookie = String(res.headers.get("set-cookie") || "");
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  assert.match(setCookie, /;\s*Secure/i);
  const token = /__Host-account_session=([A-Za-z0-9_-]{43})/.exec(setCookie)?.[1] ?? null;
  assert.ok(token, "mints __Host-account_session cookie on HTTPS origin");
  assert.notEqual(token, preSlot.token, "rotates pre-login slot token");
  assert.throws(() => f.store.accountSessionSlot(preSlot.token), /unauthenticated|Invalid|expired/i);

  // Cookie works with requireAccountSession routes and records method 'tailnet'.
  const methodsRes = await emitWithPeer(server, {
    host: new URL(proxyOrigin).host,
    url: "/api/auth/methods",
    peer: "127.0.0.1",
    headers: { cookie: `__Host-account_session=${token}`, "x-real-ip": "100.64.0.42" },
  });
  assert.equal(methodsRes.status, 200);

  const auth = f.store.authenticateAccountSession(token);
  const sessionsRes = await emitWithPeer(server, {
    host: new URL(proxyOrigin).host,
    url: "/api/account/sessions",
    peer: "127.0.0.1",
    headers: {
      cookie: `__Host-account_session=${token}`,
      "x-session-binding": auth.sessionBinding,
      "x-real-ip": "100.64.0.42",
    },
  });
  assert.equal(sessionsRes.status, 200);
  const { sessions } = JSON.parse(sessionsRes.body);
  const current = sessions.find(s => s.current);
  assert.ok(current);
  assert.equal(current.method, "tailnet");
  assert.equal(current.methodRef, "owner@example.com");

  // Audit log line emitted without leaking the session token.
  const auditEntry = auditLines
    .map(line => { try { return JSON.parse(String(line)); } catch { return null; } })
    .find(entry => entry?.event === "auth.tailnet.signin");
  assert.ok(auditEntry, "emits structured audit log line");
  assert.equal(auditEntry.login, "owner@example.com");
  assert.equal(auditEntry.accountId, accountId);
  assert.equal(auditEntry.sessionId, current.id);
  assert.equal(auditEntry.peer, "127.0.0.1");
  assert.equal(auditEntry.remoteAddress, "100.64.0.42");
  assert.equal(JSON.stringify(auditEntry).includes(token), false);
});

test("attemptTailnetSignin navigates on success and falls back silently on 404 or error", async () => {
  const calls = [];
  const navigated = [];

  // 404 -> silent fallback
  const fellBack = await attemptTailnetSignin({
    fetcher: async (path, opts) => {
      calls.push({ path, opts });
      return { ok: false, status: 404, redirected: false, url: "" };
    },
    navigate: href => navigated.push(href),
  });
  assert.equal(fellBack, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/auth/tailnet");
  assert.equal(calls[0].opts.credentials, "same-origin");
  assert.deepEqual(navigated, []);

  // Network error -> silent fallback
  const errored = await attemptTailnetSignin({
    fetcher: async () => { throw new Error("offline"); },
    navigate: href => navigated.push(href),
  });
  assert.equal(errored, false);
  assert.deepEqual(navigated, []);

  // 200 after 302 redirect -> navigates to redirected room URL
  let hinted = false;
  const succeeded = await attemptTailnetSignin({
    room: "general",
    fetcher: async (path) => {
      calls.push({ path });
      return { ok: true, status: 200, redirected: true, url: "https://example.ts.net/?room=general" };
    },
    onBeforeNavigate: () => { hinted = true; },
    navigate: href => navigated.push(href),
  });
  assert.equal(succeeded, true);
  assert.equal(hinted, true);
  assert.equal(calls[1].path, "/api/auth/tailnet?room=general");
  assert.deepEqual(navigated, ["https://example.ts.net/?room=general"]);
});
