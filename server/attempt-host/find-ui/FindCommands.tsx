import type { KeyboardEvent as ReactKeyboardEvent, Ref } from "react";
import { CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandRoot } from "../../../vendor/cmdk/command.ts";
import type { FindEntry } from "./GroupedFind.tsx";

const groupOrder = ["Recent", "Tasks", "Messages", "Results", "Actions"] as const;

export function FindCommands({ entries, query, onQueryChange, onSelect, inputRef, status }: {
  entries: readonly FindEntry[];
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (entry: FindEntry) => void;
  inputRef: Ref<HTMLInputElement>;
  status?: string;
}) {
  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.key === "Enter" && (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  }

  return (
    <CommandRoot label="Find in this room" loop shouldFilter={false} vimBindings={false} onKeyDown={onKeyDown} className="room-find-command">
      <CommandInput
        ref={inputRef}
        value={query}
        onValueChange={onQueryChange}
        placeholder="Search tasks, messages, results"
        className="room-find-input"
      />
      {status && <p role="status" className="room-find-status">{status}</p>}
      <CommandList label="Find results" className="room-find-results">
        {!status && <CommandEmpty>No matches. Try a different search.</CommandEmpty>}
        {groupOrder.map(group => {
          const rows = entries.filter(entry => entry.group === group);
          if (!rows.length) return null;
          return (
            <CommandGroup key={group} heading={group}>
              {rows.map(entry => {
                const key = JSON.stringify([group, entry.id]);
                return (
                  <CommandItem key={key} value={key} aria-label={entry.label} onSelect={() => onSelect(entry)}>
                    <span>{entry.label}</span>
                    {entry.detail && <small>{entry.detail}</small>}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          );
        })}
      </CommandList>
    </CommandRoot>
  );
}
