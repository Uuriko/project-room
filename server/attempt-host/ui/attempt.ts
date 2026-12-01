import type { RuntimeRequestId } from "../../../vendor/t3/effect-codex-app-server/approval/contracts/index.ts";

export const attemptStatuses = {
  starting: "Starting attempt",
  active: "Attempt active",
  "waiting-for-approval": "Waiting for approval",
  "approval-recorded-waiting-room": "Approval recorded · waiting for Room.",
  "approval-not-delivered-access-ended": "Approval recorded · not delivered, access ended.",
  "access-ended-stop-pending": "Access ended · stop pending",
  stopped: "Stopped",
  completed: "Completed",
} as const;

export type AttemptState = keyof typeof attemptStatuses;
export type ApprovalDecision = "accept" | "decline";

export type Attempt = {
  attemptId: string;
  worktree: string;
  baseRevision: string;
  state: AttemptState;
  approval: { requestId: RuntimeRequestId; summary: string; canRespond: boolean } | null;
};

type Data = Record<string, unknown>;

function isObject(value: unknown): value is Data {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function decodeAttempt(value: unknown): Attempt {
  if (
    !isObject(value) ||
    typeof value.attemptId !== "string" || !value.attemptId ||
    typeof value.worktree !== "string" ||
    typeof value.baseRevision !== "string" ||
    typeof value.state !== "string" || !Object.hasOwn(attemptStatuses, value.state)
  ) throw new Error("Invalid Room attempt response");

  const approval = value.approval;
  if (
    approval !== null &&
    (!isObject(approval) ||
      typeof approval.requestId !== "string" || !approval.requestId || approval.requestId !== approval.requestId.trim() ||
      typeof approval.summary !== "string" ||
      typeof approval.canRespond !== "boolean")
  ) throw new Error("Invalid Room approval response");

  return value as Attempt;
}

export function canRespond(attempt: Attempt, requestId: string): boolean {
  return attempt.state === "waiting-for-approval" &&
    attempt.approval?.requestId === requestId && attempt.approval.canRespond;
}

export async function getAttempt(signal: AbortSignal): Promise<Attempt> {
  const response = await fetch("/attempt", { cache: "no-store", signal });
  if (response.status === 401 || response.status === 403) throw new Error("Room access unavailable.");
  if (!response.ok) throw new Error("Room connection unavailable. Checking again…");
  return decodeAttempt(await response.json());
}

export async function sendApproval(
  attempt: Attempt, requestId: string, decision: ApprovalDecision, signal: AbortSignal,
): Promise<void> {
  if (!canRespond(attempt, requestId)) throw new Error("Room approval is no longer pending");
  const response = await fetch("/attempt/approval", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ attemptId: attempt.attemptId, requestId, decision }),
    signal,
  });
  if (!response.ok) throw new Error("Room did not confirm the approval");
}
