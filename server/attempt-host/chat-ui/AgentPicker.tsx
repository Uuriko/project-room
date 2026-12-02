import { useId, useState } from "react";
import { matchPerson } from "../../../vendor/buzz/mention-ranking/person-match.ts";

export type ChatAgent = {
  seatId: string;
  name: string;
  host: string;
};

const recipientLabel = ({ name, host }: ChatAgent) => `${name} · ${host}`;

export function AgentPicker({ agents, selected, onSelect }: {
  agents: readonly ChatAgent[];
  selected: ChatAgent;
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
  const keepsSelected = matches.some(({ agent }) => agent.seatId === selected.seatId);

  return (
    <fieldset className="room-chat-recipient">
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
          value={selected.seatId}
          onChange={event => onSelect(event.currentTarget.value)}
        >
          {!keepsSelected && <option value={selected.seatId}>{recipientLabel(selected)} (current)</option>}
          {matches.map(({ agent }) => (
            <option key={agent.seatId} value={agent.seatId}>{recipientLabel(agent)}</option>
          ))}
        </select>
      </div>
      {matches.length === 0 && <p role="status">No matching agents. Your recipient is unchanged.</p>}
    </fieldset>
  );
}
