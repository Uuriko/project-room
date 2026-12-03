import { useLayoutEffect, useRef, useState } from "react";
import { CommandEmpty, CommandInput, CommandItem, CommandList, CommandRoot } from "../../../vendor/cmdk/command.ts";

export function ReviewFilePicker({ paths, opener, onSelect, onClose }: {
  paths: readonly string[];
  opener: HTMLButtonElement | null;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = paths.filter(path => path.toLowerCase().includes(needle));

  useLayoutEffect(() => {
    if (opener?.ownerDocument.activeElement === opener) field.current?.focus();
  }, [opener]);

  return <CommandRoot className="room-review-file-picker" label="Search changed files" shouldFilter={false}
    vimBindings={false} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        if (event.key === "Enter") event.preventDefault();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === "Enter" && event.repeat) {
        event.preventDefault();
      }
    }}>
    <CommandInput ref={field} value={query} onValueChange={setQuery}
      placeholder="Search changed files" />
    <CommandList label="Changed files">
      <CommandEmpty>No matching files.</CommandEmpty>
      {matches.map(path => (
        <CommandItem key={path} value={JSON.stringify(path)} onSelect={() => onSelect(path)}>
          <code>{path}</code>
        </CommandItem>
      ))}
    </CommandList>
  </CommandRoot>;
}
