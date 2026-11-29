// Receipt reads are sender-scoped. An offline receiver and an unanswered mention
// are independent observations, and neither implies the other.
export function mentionStatusText(receipt) {
  const status = receipt.receiverStatus;
  const route = {
    expired: "Receiver offline", unknown: "Receiver status unknown",
    paused: "Receiver paused", alternate: "Alternate receiver available",
    listener: "Receiver connected",
  }[status?.route];
  const activity = {
    waiting: "Waiting for activity", silent: "No activity reported in 10 seconds",
    acknowledged: "Acknowledged · waiting for a working report", responded: "Replied",
    accepted: "Accepted", needs_input: "Needs input", error: "Reported an error",
    cancelled: "Request cancelled", declined: "Request declined", working: "Working", result_ready: "Result saved · delivery pending",
  }[receipt.activity];
  if (!route || !activity) return "";
  if (receipt.activity === "responded") return receipt.displayName + " · Replied";
  return [receipt.displayName, route, activity].join(" · ");
}
