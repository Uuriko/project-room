export const REQUIRED_CHECKS = Object.freeze([
  "safety-net",
  "mechanical",
  "test",
  "contract",
  "lint",
  "browser",
  "cloudflare",
]);
export const PASSING_CONCLUSIONS = Object.freeze(["success", "skipped", "neutral"]);

export function indexLatestCheckRuns(runs) {
  const byName = new Map();
  for (const run of runs || []) {
    if (!run || typeof run.name !== "string" || !run.name) continue;
    const previous = byName.get(run.name);
    if (!previous || prefer(run, previous)) byName.set(run.name, run);
  }
  return byName;
}

// One check name can report from several workflow runs on the same head (the
// pull_request event fires again on every label change). A real result beats a
// `skipped` one from a later event: an unrelated label change must not hide an
// earlier failure behind a newer skipped run. Otherwise the newer run wins.
function prefer(candidate, previous) {
  const candidateSkipped = candidate.conclusion === "skipped";
  const previousSkipped = previous.conclusion === "skipped";
  if (candidateSkipped !== previousSkipped) return !candidateSkipped;
  return newerCheck(candidate, previous);
}

function newerCheck(a, b) {
  const at = Date.parse(a.completed_at || a.started_at);
  const bt = Date.parse(b.completed_at || b.started_at);
  if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at > bt;
  // A queued rerun may have no start clock yet. GitHub still gives it a run id.
  if (a.id === b.id && a.status !== b.status) return a.status !== "completed";
  return (a.id || 0) > (b.id || 0);
}

export function indexLatestStatuses(statuses) {
  const byContext = new Map();
  for (const status of statuses || []) {
    if (!status || typeof status.context !== "string" || !status.context) continue;
    const previous = byContext.get(status.context);
    const at = Date.parse(status.updated_at || 0) || 0;
    const bt = previous ? Date.parse(previous.updated_at || 0) || 0 : -1;
    if (!previous || at > bt || (at === bt && (status.id || 0) > (previous.id || 0))) {
      byContext.set(status.context, status);
    }
  }
  return byContext;
}

/**
 * Every latest check run on the head must have completed with a passing
 * conclusion. Browser shards are not treated as advisory: the repo does
 * not mark them continue-on-error or otherwise optional, so a failed
 * shard blocks land. Named jobs from RELEASE-MERGE-GATE.md must also be
 * present, so an `autoland` label cannot skip the ready-to-land suite.
 */
export function evaluateHeadChecks(runs, statuses = []) {
  const byName = indexLatestCheckRuns(runs);
  const problems = [];
  const pending = [];
  const failed = [];
  const absent = [];
  for (const [name, run] of byName) {
    if (run.status !== "completed") {
      pending.push(`${name}: ${run.status || "unknown"}`);
      continue;
    }
    if (!PASSING_CONCLUSIONS.includes(run.conclusion)) {
      failed.push(name);
      problems.push(`${name}: ${run.conclusion || "unknown"}`);
    }
  }
  const byContext = indexLatestStatuses(statuses);
  for (const [context, status] of byContext) {
    if (byName.has(context)) continue;
    if (status.state === "pending") pending.push(`${context}: pending`);
    else if (status.state !== "success") {
      failed.push(context);
      problems.push(`${context}: ${status.state || "unknown"}`);
    }
  }
  for (const name of REQUIRED_CHECKS) {
    const run = byName.get(name);
    if (!run || run.conclusion === "skipped") absent.push(name);
    if (!run) problems.push(`${name}: missing`);
    // `skipped` alone means the labeled suite did not run (no ready-to-land).
    else if (run.conclusion === "skipped") problems.push(`${name}: only skipped (add ready-to-land)`);
  }
  return {
    ok: problems.length === 0 && pending.length === 0,
    verdict: failed.length ? "FAILED" : pending.length ? "PENDING" : absent.length ? "INCOMPLETE" : "PASSED",
    safetyOnly: byName.get("safety-net")?.conclusion === "success" &&
      REQUIRED_CHECKS.filter(name => name !== "safety-net" && name !== "mechanical").every(name => absent.includes(name)),
    failed,
    problems,
    pending,
  };
}

export function describeHeadQualification(runs, status, incomplete) {
  const statuses = Array.isArray(status?.statuses) ? status.statuses : [];
  const result = evaluateHeadChecks(runs, statuses);
  if (result.verdict === "FAILED") {
    // Check names are supplied by the forge and may be posted in Room.
    const names = result.failed.filter(name => /^[\w .()/:+-]{1,60}$/.test(name)).slice(0, 6);
    return { verdict: "FAILED", detail: `Head checks failed. ${names.join(", ")}`.trim() };
  }
  if (incomplete || !Array.isArray(status?.statuses) || status.total_count !== statuses.length ||
      statuses.some(entry => !entry?.context || !entry.state)) {
    return { verdict: "INCOMPLETE", detail: "Head evidence incomplete." };
  }
  if (result.verdict === "PENDING") return { verdict: "PENDING", detail: "Checks in progress." };
  if (result.verdict === "INCOMPLETE") {
    return { verdict: "INCOMPLETE", detail: result.safetyOnly
      ? "Safety net passed. Qualification hasn’t run." : "Required qualification missing or skipped." };
  }
  return { verdict: "PASSED", detail: "Head checks passed." };
}
