import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

// A loopback-only visual replay of the Room HTTP contract.
const initialState = process.argv[2] ?? "waiting-for-approval";
if (!["waiting-for-approval", "approval-not-delivered-access-ended", "access-ended-stop-pending"].includes(initialState)) {
  throw new Error("Unsupported replay state");
}
const attempt = {
  attemptId: "room-attempt-wave1",
  worktree: "/fixture/room-attempt-wave1",
  baseRevision: "002097d80",
  state: initialState,
  approval: {
    requestId: "approval-typescript",
    summary: "Allow npm to fetch the pinned TypeScript package",
    canRespond: initialState === "waiting-for-approval",
  },
};

function reply(res, code, value) {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

async function body(req) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) throw new Error("Body too large");
  }
  return JSON.parse(text);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/attempt") {
      return reply(res, 200, attempt);
    }
    if (req.method === "POST" && req.url === "/attempt/approval") {
      const request = await body(req);
      if (
        attempt.state !== "waiting-for-approval" ||
        request.attemptId !== attempt.attemptId ||
        request.requestId !== attempt.approval.requestId ||
        !["accept", "decline"].includes(request.decision)
      ) return reply(res, 409, { accepted: false });
      attempt.state = "approval-recorded-waiting-room";
      attempt.approval.canRespond = false;
      return reply(res, 200, { accepted: true });
    }
    const path = req.url === "/" ? "index.html" : req.url?.slice(1) ?? "";
    if (req.method !== "GET" || !/^(index\.html|assets\/[\w-]+\.(js|css))$/.test(path)) {
      return reply(res, 404, { message: "Not found" });
    }
    const file = await readFile(new URL(`./dist/${path}`, import.meta.url));
    const contentType = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
    res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store" });
    return res.end(file);
  } catch {
    return reply(res, 400, { message: "Request rejected" });
  }
});

server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}/`));
