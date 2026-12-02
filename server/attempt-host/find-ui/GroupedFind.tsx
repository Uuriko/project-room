import { useCallback, useEffect, useId, useRef, useState } from "react";
import "./grouped-find.css";

export type FindEntry = {
  id: string;
  group: "Recent" | "Tasks" | "Messages" | "Results" | "Actions";
  label: string;
  detail?: string;
};

type GroupedFindProps = {
  entries: readonly FindEntry[];
  open: boolean;
  onOpen?: () => void;
  onClose: () => void;
  onSelect: (entry: FindEntry) => void;
  query: string;
  onQueryChange: (query: string) => void;
  status?: string;
};

let commandModule: typeof import("./FindCommands.tsx") | undefined;
let commandLoad: Promise<typeof import("./FindCommands.tsx")> | undefined;

function loadCommands() {
  commandLoad ??= import("./FindCommands.tsx").then(module => {
    commandModule = module;
    return module;
  }).catch(error => {
    commandLoad = undefined;
    throw error;
  });
  return commandLoad;
}

function restoreCaret(input: HTMLInputElement | HTMLTextAreaElement) {
  const { value, selectionStart: start, selectionEnd: end, selectionDirection: direction } = input;
  return (target: HTMLInputElement | HTMLTextAreaElement) => {
    if (target.value === value && start !== null && end !== null) {
      target.setSelectionRange(start, end, direction ?? undefined);
    }
  };
}

function captureFocus() {
  const opener = document.activeElement;
  const input = opener instanceof HTMLInputElement || opener instanceof HTMLTextAreaElement ? opener : null;
  const caret = input && restoreCaret(input);

  return () => {
    if (!(opener instanceof HTMLElement) || !opener.isConnected || !opener.getClientRects().length) return;
    opener.focus({ preventScroll: true });
    if (input && caret) caret(input);
  };
}

function isFindShortcut(event: KeyboardEvent) {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
    && event.key.toLowerCase() === "k" && !event.isComposing && event.keyCode !== 229 && !event.repeat;
}

export function GroupedFind({ entries, open, onOpen, onClose, onSelect, query, onQueryChange, status }: GroupedFindProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<((input: HTMLInputElement) => void) | null>(null);
  const acted = useRef(false);
  const titleId = useId();
  const [commands, setCommands] = useState(() => commandModule);
  const [loadFailed, setLoadFailed] = useState(false);

  const attachInput = useCallback((node: HTMLInputElement | null) => {
    if (input.current && document.activeElement === input.current) pendingCaret.current = restoreCaret(input.current);
    input.current = node;
    if (node && pendingCaret.current && dialog.current?.open) {
      node.focus({ preventScroll: true });
      pendingCaret.current(node);
      pendingCaret.current = null;
    }
  }, []);

  useEffect(() => {
    const node = dialog.current;
    if (!open || !node) return;
    const restore = captureFocus();
    acted.current = false;
    pendingCaret.current = null;
    node.showModal();
    input.current?.focus();
    return () => {
      const destination = document.activeElement;
      node.close();
      if (!acted.current) restore();
      else if (destination instanceof HTMLElement && destination.isConnected && !node.contains(destination)) {
        // The dialog's default restoration must leave focus set by the route.
        destination.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open || commands) return;
    let current = true;
    setLoadFailed(false);
    void loadCommands().then(module => {
      if (current) setCommands(module);
    }).catch(() => {
      if (current) setLoadFailed(true);
    });
    return () => { current = false; };
  }, [open, commands]);

  useEffect(() => {
    if (!onOpen) return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || !isFindShortcut(event)) return;
      if (!open && document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (open) close();
      else onOpen?.();
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [open, onOpen, onClose]);

  function close() {
    acted.current = false;
    onClose();
  }

  function select(entry: FindEntry) {
    // The Room route resolves the selection against current authority.
    acted.current = true;
    onSelect(entry);
  }

  const FindCommands = (commands ?? commandModule)?.FindCommands;

  return (
    <dialog className="room-grouped-find" ref={dialog} aria-labelledby={titleId} onCancel={event => {
      event.preventDefault();
      close();
    }}>
      {open && (
        <div className="room-find-shell">
          <div className="room-find-header">
            <h2 id={titleId}>Find in this room</h2>
            <button type="button" onClick={close}>Close</button>
          </div>
          {FindCommands ? (
            <FindCommands
              entries={entries}
              query={query}
              onQueryChange={onQueryChange}
              onSelect={select}
              inputRef={attachInput}
              status={status}
            />
          ) : (
            <div className="room-find-command">
              <input
                ref={attachInput}
                aria-label="Find in this room"
                className="room-find-input"
                placeholder="Search tasks, messages, results"
                value={query}
                onChange={event => onQueryChange(event.currentTarget.value)}
              />
              <p role="status" className="room-find-status">
                {loadFailed ? "Find could not load. Reload this page to try again." : "Loading Find…"}
              </p>
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
