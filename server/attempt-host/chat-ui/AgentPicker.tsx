import { useId, useState } from "react";
import { matchPerson } from "../../../vendor/buzz/mention-ranking/person-match.ts";

export type ChatAgent = {
  seatId: string;
  name: string;
  host: string;
  available?: boolean;
};

const recipientLabel = ({ name, host }: ChatAgent) => `${name} · ${host}`;

export function AgentPicker({ agents, selectedSeat, disabled, onSelect }: {
  agents: readonly ChatAgent[];
  selectedSeat: string;
  disabled?: boolean;
  onSelect: (seatId: string) => void;
}) {
  const pickerId = useId();
  const [query, setQuery] = useState("");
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
  const selected = agents.find(agent => agent.seatId === selectedSeat);
  const keepsSelected = matches.some(({ agent }) => agent.seatId === selectedSeat);

  return (
    <fieldset className="room-chat-recipient" disabled={disabled}>
      <legend>Send to an agent</legend>
      <div>
        <label htmlFor={`${pickerId}-search`}>Find an agent</label>
        <input
          type="search"
          id={`${pickerId}-search`}
          value={query}
          onChange={event => setQuery(event.currentTarget.value)}
        />
      </div>
      <div>
        <label htmlFor={pickerId}>Recipient</label>
        <select
          id={pickerId}
          size={Math.min(4, Math.max(2, matches.length + Number(!keepsSelected)))}
          value={selectedSeat}
          onChange={event => {
            const choice = agents.find(agent => agent.seatId === event.currentTarget.value);
            if (choice && choice.available !== false) onSelect(choice.seatId);
          }}
        >
          {!keepsSelected && <option value={selectedSeat} disabled={selected?.available === false || !selected}>
            {selected ? recipientLabel(selected) + (selected.available === false ? " (unavailable)" : " (current)")
              : selectedSeat ? "Previous recipient unavailable" : "Choose an agent"}
          </option>}
          {matches.map(({ agent }) => (
            <option key={agent.seatId} value={agent.seatId} disabled={agent.available === false}>
              {recipientLabel(agent)}{agent.available === false ? " (unavailable)" : ""}
            </option>
          ))}
        </select>
      </div>
      {matches.length === 0 && <p role="status">No matching agents. Your recipient is unchanged.</p>}
    </fieldset>
  );
}
