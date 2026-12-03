import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ChatView, type ChatTask } from "./ChatView.tsx";

const actions = { onSend: () => {}, onOpen: () => {} };
const example = {
  title: "Fix blank quantity parsing",
  agent: "Claude Code",
  message: "Fix the parser and add a regression test.",
};

function render(task: ChatTask | null) {
  return renderToStaticMarkup(<ChatView {...actions} task={task} agent="Claude Code" draftScope="private-room" />);
}

afterEach(() => vi.unstubAllGlobals());

it("opens an empty, scoped composer and no invented activity", () => {
  const markup = render(null);
  expect(markup).toContain("Message to Claude Code");
  expect(markup).toContain("Send to Claude Code");
  expect(markup).toContain('disabled=""');
  expect(markup).not.toContain("<article");
});

it("restores only the selected chat scope and agent's draft", () => {
  const getItem = vi.fn(() => "A usable draft");
  vi.stubGlobal("sessionStorage", { getItem });
  const markup = render(null);
  expect(getItem).toHaveBeenCalledWith(JSON.stringify(["room-chat-draft", "private-room", "Claude Code"]));
  expect(markup).toContain("A usable draft");
  expect(markup).not.toContain('disabled=""');
});

it.each([
  ["queued", "Queued"],
  ["working", "Working"],
  ["blocked", "Blocked"],
  ["ready", "Ready for review"],
  ["accepted", "Accepted"],
] as const)("projects a single task card in the %s state", (state, label) => {
  const markup = render({ ...example, state });
  expect(markup.match(/<article/g)).toHaveLength(1);
  expect(markup).toContain(label);
  expect(markup).toContain(example.message);
  expect(markup.includes("Review changes")).toBe(state === "ready");
  expect(markup.includes("View accepted changes")).toBe(state === "accepted");
});

it("uses the adopted activity formatter only while the task is working", () => {
  const activity = {
    title: "buzz-dev-mcp__read_file",
    input: JSON.stringify({ path: "/private/work/quantity.mjs" }),
    output: "",
  };
  const working = render({ ...example, state: "working", activity });
  expect(working).toContain("Read file");
  expect(working).toContain("quantity.mjs");
  expect(working).not.toContain("/private/work");
  expect(render({ ...example, state: "queued", activity })).not.toContain("Read file");
});

it("keeps unsent drafts editable while an assignment is under review", () => {
  vi.stubGlobal("sessionStorage", { getItem: () => "Draft during review" });
  const markup = render({ ...example, state: "ready" });
  expect(markup).toContain("Draft during review");
  expect(markup).toContain("Your draft stays in this tab.");
  expect(markup).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*disabled="")[^>]*>/);
  expect(markup).not.toContain('readOnly=""');
});

it("explains a blocked task with projected evidence", () => {
  const markup = render({ ...example, state: "blocked", blocker: "The agent needs a restored checkout." });
  expect(markup).toContain("The agent needs a restored checkout.");
  expect(markup).not.toContain("Review changes");
});

const agents = [
  { seatId: "codex-mac", name: "Codex", host: "MacBook Air" },
  { seatId: "codex-linux", name: "Codex", host: "Linux fixture" },
];

it("disambiguates namesakes and restores the scoped selected seat and draft", () => {
  const getItem = vi.fn((key: string) => ({
    [JSON.stringify(["room-chat-recipient", "private-room"])]: "codex-linux",
    [JSON.stringify(["room-chat-draft", "private-room", "codex-linux"])]: "Linux draft only",
  })[key] ?? null);
  vi.stubGlobal("sessionStorage", { getItem });
  const markup = renderToStaticMarkup(<ChatView {...actions} task={null} agents={agents} draftScope="private-room" />);
  expect(markup).not.toContain("Codex · MacBook Air");
  expect(markup).toContain('aria-label="Change agent: Codex · Linux fixture"');
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).toContain('aria-label="Send to Codex · Linux fixture"');
  expect(markup).toContain("Linux draft only");
});

it("takes the displayed task's seat from the authoritative projection", () => {
  vi.stubGlobal("sessionStorage", { getItem: () => "codex-mac" });
  const task: ChatTask = { ...example, agent: "Codex", state: "working", seatId: "codex-linux" };
  const markup = renderToStaticMarkup(<ChatView {...actions} task={task} agents={agents} />);
  expect(markup).toContain("Linux fixture");
  expect(markup).not.toContain("MacBook Air");
  expect(markup).not.toContain("Find an agent");
});
