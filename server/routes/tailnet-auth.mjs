// Tailnet sign-in: optional local-proxy SSO behind ROOM_TAILNET_SIGNIN=1.
// Tailscale Serve injects Tailscale-User-Login for tailnet requests and strips
// spoofed copies; Funnel (public) traffic carries none. Every gate fails closed
// with an empty 404 so public callers cannot probe the feature or allowlist.

function isLoopbackPeer(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function notFound(res) {
  res.writeHead(404, { "Cache-Control": "no-store", "Content-Length": 0 });
  return res.end();
}

async function readAllowlist(path) {
  if (typeof path !== "string" || path.trim() === "") return null;
  let raw;
  try {
    const { readFile } = await import("node:fs/promises");
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed;
}

export async function handleTailnetAuth(ctx) {
  const {
    req, res, url, store, remoteAddress, rate, cookie, setCookie,
    accountCookieName, roomCookieName, tokenPattern,
    tailnetSignin, tailnetAllowlistPath,
  } = ctx;

  if (tailnetSignin !== true) return notFound(res);

  const peer = req.socket?.remoteAddress ?? null;
  if (!isLoopbackPeer(peer)) return notFound(res);

  const rawLogin = req.headers["tailscale-user-login"];
  if (typeof rawLogin !== "string") return notFound(res);
  const login = rawLogin.trim();
  if (!login || login.length > 256) return notFound(res);

  const allowlist = await readAllowlist(tailnetAllowlistPath);
  if (!allowlist || !Object.hasOwn(allowlist, login)) return notFound(res);
  const accountId = allowlist[login];
  if (typeof accountId !== "string" || accountId.trim() === "") return notFound(res);

  rate(`tailnet-signin:${remoteAddress}`, 60);

  const existingSlotToken = cookie(req, accountCookieName);
  const oldRoomToken = cookie(req, roomCookieName);
  let result;
  try {
    result = store.transaction(() => {
      let slotToken = null;
      let expectedRevision = null;
      if (existingSlotToken) {
        try {
          const existing = store.accountSessionSlot(existingSlotToken);
          slotToken = existingSlotToken;
          expectedRevision = existing.sessionRevision;
        } catch {
          // Expired or unknown slot: mint a fresh one below.
        }
      }
      if (!slotToken) {
        const fresh = store.createAccountSessionSlot();
        slotToken = fresh.token;
        expectedRevision = fresh.session.sessionRevision;
      }
      return store.loginAccountSessionWithMethod(slotToken, accountId, expectedRevision, {
        method: { kind: "tailnet", ref: login },
        revokeRoomToken: oldRoomToken && tokenPattern.test(oldRoomToken) ? oldRoomToken : null,
        rotateSlot: true,
        renewBrowserSession: true,
      });
    });
  } catch {
    return notFound(res);
  }

  setCookie(res, accountCookieName, result.token, Math.max(0, Math.floor((result.session.expiresAt - store.now()) / 1000)));
  console.info(JSON.stringify({
    event: "auth.tailnet.signin",
    login,
    accountId,
    sessionId: store.accountSessionPublicId(result.session.credentialHash),
    peer,
    remoteAddress,
    at: new Date(store.now()).toISOString(),
  }));

  const requestedRoom = url.searchParams.get("room");
  const validRequested = requestedRoom && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(requestedRoom) ? requestedRoom : null;
  const firstRoom = validRequested ? null : store.db.prepare(`SELECT m.room_id FROM member_accounts m LEFT JOIN rooms r ON r.id=m.room_id
    WHERE m.account_id=? AND r.archived_at IS NULL ORDER BY m.room_id LIMIT 1`)
    .get(accountId);
  const target = validRequested
    ? `/?room=${encodeURIComponent(validRequested)}`
    : firstRoom ? `/?room=${encodeURIComponent(firstRoom.room_id)}` : "/?account=1";
  res.writeHead(302, { Location: target, "Cache-Control": "no-store" });
  return res.end();
}

export const TAILNET_AUTH_ROUTES = Object.freeze([
  Object.freeze({
    id: "auth.tailnet", method: "GET", path: "/api/auth/tailnet", auth: "none",
    capability: null, events: [], scope: "worker", handler: handleTailnetAuth,
    parity: "exempt:human tailnet sign-in redirect through local proxy; agents authenticate with saved identity secrets",
    schema: { response: { type: "object" } },
  }),
]);
