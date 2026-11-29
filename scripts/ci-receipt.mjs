// Post an exact-head qualification snapshot when PR CI completes. A workflow
// run is the observation trigger. All named head checks, including mechanical
// from a separate workflow, contribute to the shared qualification policy.
// The receipt is advisory and carries no merge or release authority.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fetchPullSnapshot } from "../server/land-queue.mjs";
import { parseRoomWork } from "./github-work-sync.mjs";

export function receiptId(repo, prNumber, headSha, verdict) {
  const h = createHash("sha256").update(`ci-receipt:${repo}:${prNumber}:${headSha}:${verdict}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function receiptBody({ prNumber, headSha, result, runUrl }) {
  return `CI #${prNumber} ${headSha.slice(0, 8)} ${result.verdict} ${result.detail} · ${runUrl}`;
}

async function gh(path, { token, fetchImpl }) {
  const response = await fetchImpl(`https://api.github.com${path}`, { redirect: "error", headers: {
    accept: "application/vnd.github+json", "user-agent": "project-room-ci-receipt", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  if (!response.ok) throw new Error(`GitHub ${response.status} for ${path.split("?")[0]}`);
  return response.json();
}

// Posts the receipt. Returns { posted, duplicate?, skipped? }.
export async function runCiReceipt({ event, repo, env = process.env, fetchImpl = globalThis.fetch }) {
  const run = event?.workflow_run;
  if (!run || run.name !== "test") return { skipped: "not the test workflow" };
  if (run.event !== "pull_request") return { skipped: `ignored ${run.event} run` };
  const token = env.GITHUB_TOKEN;
  if (!["success", "failure", "timed_out"].includes(run.conclusion)) return { skipped: "no verdict for this run" };
  // Resolve the pull request from the head commit; workflow_run.pull_requests is empty for forks.
  const pulls = (await gh(`/repos/${repo}/commits/${run.head_sha}/pulls?per_page=5`, { token, fetchImpl })).filter(pull => pull.state === "open");
  const pull = pulls.find(candidate => candidate.head?.sha === run.head_sha) ?? null;
  if (!pull) return { skipped: "no open pull request at this head" };
  const roomOrigin = env.PROD_ORIGIN || "https://room.trydemigod.com", roomId = env.RECEIPT_ROOM || "room-fafdae79cf8c";
  const receiptToken = env.ROOM_RECEIPT_TOKEN;
  if (!receiptToken) return { skipped: "ROOM_RECEIPT_TOKEN not set" };
  const observation = await fetchPullSnapshot({ repo, prNumber: pull.number, token, fetchImpl, projectQualification: true });
  if (observation.snapshot.headSha !== run.head_sha || observation.snapshot.closed) return { skipped: "pull request head changed or closed" };
  const result = observation.cache.qualification;
  const body = receiptBody({ prNumber: pull.number, headSha: run.head_sha, result, runUrl: `https://github.com/${repo}/commit/${run.head_sha}/checks` });
  const id = receiptId(repo, pull.number, run.head_sha, `v2:${run.id}:${run.run_attempt ?? 1}:${body}`);
  const workItemId = parseRoomWork(pull.body).find(ref => !ref.roomId || ref.roomId === roomId)?.workItemId;
  const post = async data => fetchImpl(`${roomOrigin}/api/rooms/${roomId}/commands`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${receiptToken}`, "content-type": "application/json", origin: roomOrigin,
      "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 project-room-ci-receipt" },
    body: JSON.stringify({ id, type: "message.posted", data: { messageId: id, body, ...data } }) });
  let response = await post(workItemId ? { workItemId } : {});
  let attached = Boolean(workItemId);
  // A work item that is closed or unknown must not lose the receipt: repost unattached.
  if (!response.ok && workItemId && response.status >= 400 && response.status < 500) { attached = false; response = await post({}); }
  if (!response.ok) throw new Error(`room receipt failed: HTTP ${response.status}`);
  const receipt = await response.json().catch(() => null);
  return { posted: true, duplicate: Boolean(receipt?.duplicate), attached, body };
}

export async function main(env = process.env) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  console.log(JSON.stringify({ ok: true, ...(await runCiReceipt({ event, repo: env.GITHUB_REPOSITORY, env })) }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
