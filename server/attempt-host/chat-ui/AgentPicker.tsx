import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { matchPerson } from "../../../vendor/buzz/mention-ranking/person-match.ts";

export type ChatAgent = {
  seatId: string;
  name: string;
  host?: string;
  available?: boolean;
};

const recipientLabel = ({ name, host }: ChatAgent) => host ? `${name} · ${host}` : name;

export function AgentPicker({ agents, selectedSeat, disabled, onSelect, onRestoreDraft }: {
  agents: readonly ChatAgent[];
  selectedSeat: string;
  disabled?: boolean;
  onSelect: (seatId: string) => void;
  onRestoreDraft: () => void;
}) {
  const popupId = useId();
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [placement, setPlacement] = useState({ below: false, maxHeight: 360 });
  const selected = agents.find(agent => agent.seatId === selectedSeat);
  const unavailable = Boolean(selectedSeat && (!selected || selected.available === false));
  const label = selected ? recipientLabel(selected) : unavailable ? "Previous recipient unavailable" : "Choose an agent";
  const matches = agents
    .map(agent => ({
      agent,
      tier: Math.min(
        matchPerson(agent.name, query)?.tier ?? Infinity,
        matchPerson(recipientLabel(agent), query)?.tier ?? Infinity,
      ),
    }))
    .filter(({ tier }) => Number.isFinite(tier))
    .sort((left, right) => left.tier - right.tier);

  function positionPopup() {
    const frame = root.current?.closest("[data-composer-surface]")?.getBoundingClientRect();
    if (!frame) return;
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const above = frame.top - top - 12;
    const below = bottom - frame.bottom - 12;
    const flip = above < 360 && below > above;
    const maxHeight = Math.max(44, Math.min(360, flip ? below : above));
    setPlacement(previous => previous.below === flip && previous.maxHeight === maxHeight
      ? previous : { below: flip, maxHeight });
  }

  useEffect(() => {
    if (!open) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    search.current?.focus();
    const viewport = window.visualViewport;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismissOutside);
    window.addEventListener("resize", positionPopup);
    window.addEventListener("scroll", positionPopup, { passive: true });
    viewport?.addEventListener("resize", positionPopup);
    viewport?.addEventListener("scroll", positionPopup);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      window.removeEventListener("resize", positionPopup);
      window.removeEventListener("scroll", positionPopup);
      viewport?.removeEventListener("resize", positionPopup);
      viewport?.removeEventListener("scroll", positionPopup);
    };
  }, [open, disabled]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const editing = event.target === search.current;
    if (event.key === "Enter" && (editing || event.repeat || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      onRestoreDraft();
      return;
    }
    const rows = [...(popup.current?.querySelectorAll<HTMLButtonElement>("[data-agent-choice]:not(:disabled)") ?? [])];
    if (rows.length === 0) return;
    const index = rows.findIndex(row => row === event.target);
    const next = event.key === "ArrowDown" ? Math.min(index + 1, rows.length - 1)
      : event.key === "ArrowUp" ? (index < 0 ? rows.length - 1 : index - 1)
        : !editing && event.key === "Home" ? 0
          : !editing && event.key === "End" ? rows.length - 1
            : undefined;
    if (next === undefined) return;
    event.preventDefault();
    if (next < 0) search.current?.focus();
    else rows[next].focus();
  }

  return <div ref={root} className="room-agent-picker" onBlur={event => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button
      type="button"
      className="room-agent-trigger"
      aria-label={unavailable ? "Previous recipient unavailable" : selected ? "Change agent: " + label : label}
      aria-haspopup="dialog"
      aria-expanded={open && !disabled}
      aria-controls={open && !disabled ? popupId : undefined}
      disabled={disabled}
      onClick={() => {
        if (open) {
          setOpen(false);
          return;
        }
        positionPopup();
        setQuery("");
        setOpen(true);
      }}
    >
      <span>{label}{selected && unavailable ? " (unavailable)" : ""}</span>
      <span className="room-agent-caret" aria-hidden="true" />
    </button>
    {open && !disabled && <div
      id={popupId}
      ref={popup}
      className="room-agent-popup"
      role="dialog"
      aria-label="Choose an agent"
      data-below={placement.below || undefined}
      style={{ maxHeight: placement.maxHeight }}
      onKeyDown={onKeyDown}
    >
      <input
        ref={search}
        type="search"
        aria-label="Find an agent"
        placeholder="Find an agent"
        value={query}
        onChange={event => setQuery(event.currentTarget.value)}
      />
      <div className="room-agent-choices">
        {matches.map(({ agent }) => <button
          key={agent.seatId}
          type="button"
          data-agent-choice=""
          aria-pressed={agent.seatId === selectedSeat}
          disabled={agent.available === false}
          onClick={() => {
            setOpen(false);
            onSelect(agent.seatId);
          }}
        >{recipientLabel(agent)}{agent.available === false ? " (unavailable)" : ""}</button>)}
        {matches.length === 0 && <p role="status">No matching agents.</p>}
      </div>
    </div>}
  </div>;
}
