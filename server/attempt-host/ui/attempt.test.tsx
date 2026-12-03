import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { AttemptView } from "./AttemptView.tsx";
import { type AttemptState, canRespond, decodeAttempt, getAttempt, sendApproval } from "./attempt.ts";

const unknownAttempt = {
  attemptId: "attempt-14",
  worktree: "/fixture/wave1",
  baseRevision: "f006ea",
  state: "waiting-for-approval",
  approval: {
    requestId: "request-42",
    summary: "Run the fixture",
    canRespond: true,
  },
};
const attempt = decodeAttempt(unknownAttempt);

function render(state: AttemptState, busy = false) {
  return renderToStaticMarkup(
    <AttemptView attempt={{ ...attempt, state }} busy={busy} message="" onRespond={async () => {}} />,
  );
}

it("enables only the two bounded decisions on the current pending request", () => {
  const markup = render("waiting-for-approval");
  expect(markup).toContain("Approve");
  expect(markup).toContain("Decline");
  expect(markup).not.toContain("disabled");
  expect(markup).not.toContain("Always allow this session");
  expect(canRespond(attempt, "stale-request")).toBe(false);
  expect(render("waiting-for-approval", true).match(/disabled=""/g)).toHaveLength(2);
});

it.each([
  ["approval-recorded-waiting-room", "Approval recorded · waiting for Room."],
  ["approval-not-delivered-access-ended", "Approval recorded · not delivered, access ended."],
  ["access-ended-stop-pending", "Access ended · stop pending"],
  ["stopped", "Stopped"],
] as const)("renders %s and disables stale actions even if transport advertises canRespond", (state, label) => {
  const markup = render(state);
  expect(markup).toContain(label);
  expect(markup.match(/disabled=""/g)).toHaveLength(2);
});

it("does not decode invalid or whitespace-mutated approval identifiers", () => {
  expect(() => decodeAttempt({ ...unknownAttempt, state: "made-up" })).toThrow();
  expect(() => decodeAttempt({ ...unknownAttempt, approval: { ...unknownAttempt.approval, requestId: " request-42" } })).toThrow();
  expect(() => decodeAttempt({ ...unknownAttempt, approval: {} })).toThrow();
});

afterEach(() => vi.unstubAllGlobals());

it("uses an authoritative GET and sends only the exact Room attempt, request, and decision", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(unknownAttempt))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  const current = await getAttempt(signal);
  await sendApproval(current, "request-42", "decline", signal);

  expect(fetch.mock.calls).toEqual([
    ["/attempt", { signal, cache: "no-store" }],
    ["/attempt/approval", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attemptId: "attempt-14", requestId: "request-42", decision: "decline" }),
      signal,
    }],
  ]);
});

it("keeps stale and denied approvals off the wire", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  await expect(sendApproval(attempt, "stale", "accept", signal)).rejects.toThrow();
  await expect(sendApproval({ ...attempt, state: "stopped" }, "request-42", "accept", signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
