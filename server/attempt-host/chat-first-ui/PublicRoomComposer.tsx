import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Composer } from "../../../vendor/buzz/composer/Composer.tsx";
import { matchPerson } from "../../../vendor/buzz/mention-ranking/person-match.ts";
import { matchesMentionQuery, mentionQuery } from "../../../vendor/buzz/mention-query/mention-query.ts";
import { sendsOnEnter } from "../../../src/conversation.js";
import type { ChatAgent } from "../chat-ui/AgentPicker.tsx";
import { draftAfterEdit, readMentionDraft, withoutMention, type MentionDraft } from "./public-mention-draft.ts";
import "./public-room-composer.css";

const storageKey = (scope: string) => JSON.stringify(["room-public-mention-draft", scope]);
const legacyKey = (scope: string, seatId: string) => JSON.stringify(["room-chat-draft", scope, seatId]);

function readTab(key: string) {
  try { return sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}

function writeTab(key: string, value?: string) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // Browser storage can be disabled while the controlled editor remains usable.
  }
}

export function clearPublicRoomDraft(scope: string, expected?: { body: string; sharedAgentId?: string }) {
  const key = storageKey(scope);
  if (expected) {
    const draft = readMentionDraft(readTab(key));
    if (withoutMention(draft).trim() !== expected.body || draft.mention?.seatId !== expected.sharedAgentId) return;
  }
  writeTab(key);
}

type PublicRoomComposerProps = {
  agents: readonly ChatAgent[];
  draftScope: string;
  roomTitle: string;
  replyContextId?: string;
  composerTool?: ReactNode;
  legacyRoomDraftScope?: string;
  legacySharedDraftScope?: string;
  disabled?: boolean;
  onSend: (body: string, sharedAgentId?: string) => void | boolean | Promise<void | boolean>;
};

const agentLabel = ({ name, host }: ChatAgent) => host ? `${name} · ${host}` : name;

export function PublicRoomComposer(props: PublicRoomComposerProps) {
  return <PublicDraft key={props.draftScope} {...props} />;
}

function PublicDraft({ agents, draftScope, roomTitle, replyContextId, composerTool, legacyRoomDraftScope, legacySharedDraftScope, disabled, onSend }: PublicRoomComposerProps) {
  const key = storageKey(draftScope);
  const [draft, setDraft] = useState(() => {
    const saved = readTab(key);
    if (saved) return readMentionDraft(saved);
    const oldKey = legacyRoomDraftScope && legacyKey(legacyRoomDraftScope, "general");
    const text = oldKey ? readTab(oldKey) : "";
    return { text } as MentionDraft;
  });
  const root = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const caret = useRef<number | undefined>(undefined);
  const beforeInput = useRef<{ start: number; end: number } | undefined>(undefined);
  const pending = useRef(false);
  const [query, setQuery] = useState<ReturnType<typeof mentionQuery>>(null);
  const [highlighted, setHighlighted] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const menuId = useId();
  const recipientDescriptionId = useId();
  const selected = draft.mention && agents.find(agent => agent.seatId === draft.mention?.seatId && agent.available !== false);
  const unavailable = Boolean(draft.mention && !selected);
  const body = withoutMention(draft).trim();
  const activeAgents = agents.filter(agent => agent.available !== false);
  const choices = !query ? [] : activeAgents
    .map(agent => ({ agent, tier: Math.min(matchPerson(agent.name, query.query)?.tier ?? Infinity,
      matchPerson(agentLabel(agent), query.query)?.tier ?? Infinity) }))
    .filter(choice => Number.isFinite(choice.tier))
    .sort((left, right) => left.tier - right.tier);
  const rowIndex = Math.min(highlighted, choices.length - 1);
  const optionId = (index: number) => `${menuId}-${index}`;
  const menuOpen = Boolean(query && choices.length && !disabled && !sending);
  const boundMention = selected ? draft.mention : undefined;

  function alignMention() {
    const input = root.current?.querySelector("textarea");
    const target = mirror.current;
    if (!input || !target) return;
    target.style.inlineSize = `${input.clientWidth}px`;
    target.style.blockSize = `${input.clientHeight}px`;
    target.scrollTop = input.scrollTop;
    target.scrollLeft = input.scrollLeft;
  }

  useLayoutEffect(() => {
    const input = root.current?.querySelector("textarea");
    if (!input) return;
    const rememberRange = () => {
      beforeInput.current = { start: input.selectionStart, end: input.selectionEnd };
    };
    input.addEventListener("beforeinput", rememberRange);
    input.addEventListener("scroll", alignMention);
    const observer = new ResizeObserver(alignMention);
    observer.observe(input, { box: "content-box" });
    return () => {
      observer.disconnect();
      input.removeEventListener("scroll", alignMention);
      input.removeEventListener("beforeinput", rememberRange);
    };
  }, []);

  useLayoutEffect(alignMention, [draft.text, boundMention]);

  function updateDraft(next: MentionDraft) {
    setDraft(next);
    if (!next.text) clearPublicRoomDraft(draftScope);
    else writeTab(key, JSON.stringify(next));
    if (legacyRoomDraftScope) writeTab(legacyKey(legacyRoomDraftScope, "general"));
  }

  useLayoutEffect(() => {
    if (caret.current === undefined) return;
    const input = root.current?.querySelector("textarea");
    if (input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(caret.current, caret.current);
      const finalFragment = [...(mirror.current?.querySelector("mark")?.getClientRects() ?? [])].at(-1);
      if (finalFragment) {
        const frame = input.getBoundingClientRect();
        const scale = frame.height / input.offsetHeight;
        if (scale > 0 && finalFragment.bottom > frame.bottom) {
          input.scrollTop += Math.ceil((finalFragment.bottom - frame.bottom) / scale);
          alignMention();
        }
      }
    }
    caret.current = undefined;
  });

  useLayoutEffect(() => {
    if (!menuOpen || rowIndex < 0) return;
    const row = root.current?.ownerDocument.getElementById(optionId(rowIndex));
    const menu = row?.parentElement;
    if (!menu || !row) return;
    // Scroll the popup independently from the room timeline.
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    }
  }, [menuOpen, rowIndex, menuId]);

  function searchAt(text: string, position: number, preferredStart?: number) {
    const next = mentionQuery(text, position);
    if (!next || (preferredStart !== undefined && next.start !== preferredStart) ||
      !matchesMentionQuery(next.query, activeAgents.map(agentLabel))) {
      setQuery(null);
      return;
    }
    if (next.query !== query?.query) setHighlighted(0);
    setQuery(next);
  }

  function change(text: string, event: ChangeEvent<HTMLTextAreaElement>) {
    const input = event.nativeEvent as InputEvent;
    const { selectionStart, selectionEnd } = event.currentTarget;
    const next = draftAfterEdit(draft, text, selectionStart, input.inputType, beforeInput.current);
    beforeInput.current = undefined;
    updateDraft(next);
    if (next.mention || input.isComposing || /Paste|Drop|^history/.test(input.inputType ?? "") || selectionStart !== selectionEnd) {
      setQuery(null);
      return;
    }
    if (query) searchAt(text, selectionStart, query.start);
    else if (text[selectionStart - 1] === "@" && draft.text !== text) searchAt(text, selectionStart);
  }

  function choose(index: number) {
    const choice = choices[index]?.agent;
    if (!choice || !query || pending.current) return;
    const label = `@${choice.name}`;
    const remaining = draft.text.slice(0, query.start) + draft.text.slice(query.end);
    const oldKey = legacySharedDraftScope && legacyKey(legacySharedDraftScope, choice.seatId);
    const old = oldKey && !remaining.trim() ? readTab(oldKey) : "";
    const suffix = old || draft.text.slice(query.end);
    const prefix = old ? "" : draft.text.slice(0, query.start);
    const start = prefix.length;
    const separator = /^\s/u.test(suffix) ? "" : " ";
    const text = prefix + label + separator + suffix;
    caret.current = old ? text.length : start + label.length + separator.length;
    updateDraft({ text, mention: { seatId: choice.seatId, start, label } });
    if (old && oldKey) writeTab(oldKey);
    setQuery(null);
  }

  function removeMention() {
    if (!draft.mention || pending.current) return;
    caret.current = Math.min(draft.mention.start, withoutMention(draft).length);
    updateDraft({ text: withoutMention(draft) });
    setQuery(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (query && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setQuery(null);
      return;
    }
    if (menuOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setHighlighted(event.key === "ArrowDown" ? (rowIndex + 1) % choices.length :
        (rowIndex + choices.length - 1) % choices.length);
      return;
    }
    if (menuOpen && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) choose(rowIndex);
      return;
    }
    if (sendsOnEnter(event.nativeEvent, matchMedia("(hover: none) and (pointer: coarse)").matches)) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || disabled || unavailable || menuOpen || !body) return;
    pending.current = true;
    setSending(true);
    setError("");
    setQuery(null);
    try {
      if (await onSend(body, selected?.seatId) !== false) updateDraft({ text: "" });
    } catch {
      setError("Couldn’t send. Your draft is still here.");
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  return <div className="room-chat room-chat-compact room-public-composer" ref={root}
    onInputCapture={event => {
      const input = event.target;
      // React skips onChange when a native replacement produces identical text.
      if (input instanceof HTMLTextAreaElement && input.value === draft.text) {
        const next = draftAfterEdit(draft, input.value, input.selectionStart,
          (event.nativeEvent as InputEvent).inputType, beforeInput.current);
        beforeInput.current = undefined;
        if (draft.mention && !next.mention) {
          updateDraft(next);
          setQuery(null);
        }
      }
    }}>
    <Composer value={draft.text} onValueChange={change} onSubmit={submit}
      label={replyContextId ? "Message reply in room" : `Message room ${roomTitle}`}
      placeholder={replyContextId ? "Reply in #general · @ to ask an agent" : "Message the room · @ to ask an agent"} tools={composerTool}
      sending={sending} sendDisabled={disabled || unavailable || menuOpen || !body} error={error}
      submitLabel={selected ? `Ask ${agentLabel(selected)} in ${replyContextId ? "thread" : "room"}`
        : replyContextId ? "Send reply in #general" : "Post to room"}
      editorDecoration={<div ref={mirror} className="buzz-composer-input room-public-mention-mirror" aria-hidden="true">
        {boundMention && <>{draft.text.slice(0, boundMention.start)}
          <mark data-bound-mention>{boundMention.label}</mark>
          {draft.text.slice(boundMention.start + boundMention.label.length)}
        </>}
      </div>}
      trailingTool={draft.mention && <span className="room-public-mention-target">
        {!selected && <span>Agent unavailable</span>}
        <button type="button" aria-label="Remove agent mention" title={selected ? `Remove ${agentLabel(selected)}` : undefined}
          disabled={sending || disabled} onClick={removeMention}>×</button>
      </span>}
      textareaProps={{
        readOnly: disabled,
        "aria-autocomplete": "list",
        "aria-controls": menuOpen ? menuId : undefined,
        "aria-activedescendant": menuOpen ? optionId(rowIndex) : undefined,
        "aria-describedby": [replyContextId, selected && recipientDescriptionId].filter(Boolean).join(" ") || undefined,
        onPaste: () => setQuery(null),
        onCompositionStart: () => setQuery(null),
        onBlur: () => setQuery(null),
        onKeyDown,
        onSelect: event => {
          if (!query) return;
          const input = event.currentTarget;
          if (input.selectionStart !== input.selectionEnd) setQuery(null);
          else searchAt(input.value, input.selectionStart, query.start);
        },
      }} />
    {selected && <span className="buzz-composer-label" id={recipientDescriptionId}>
      Asking {agentLabel(selected)} in #general.
    </span>}
    {menuOpen && <div id={menuId} className="room-agent-popup room-agent-choices room-public-mention-menu"
      role="listbox" aria-label="Choose an agent to ask">
      {choices.map(({ agent }, index) => <button type="button" role="option" aria-selected={index === rowIndex}
        tabIndex={-1} key={agent.seatId} id={optionId(index)} onMouseDown={event => event.preventDefault()}
        onClick={() => choose(index)}>{agentLabel(agent)}</button>)}
    </div>}
  </div>;
}
