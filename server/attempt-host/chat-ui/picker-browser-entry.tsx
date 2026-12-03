import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatView, type ChatAgent } from "./ChatView.tsx";

const agents: readonly ChatAgent[] = [
  { name: "Codex", host: "MacBook Air", seatId: "codex-mac" },
  { name: "Codex", host: "Linux fixture", seatId: "codex-linux" },
];

function PickerFixture() {
  const [receipt, setReceipt] = useState<{ message: string; seatId?: string }>();
  return (
    <>
      <ChatView
        task={null}
        agents={agents}
        defaultSeatId={new URLSearchParams(location.search).has("unselected") ? undefined : "codex-mac"}
        draftScope="isolated-picker"
        onSend={(message, seatId) => setReceipt({ message, seatId })}
        onOpen={() => {}}
      />
      <pre aria-label="Send receipt">{JSON.stringify(receipt)}</pre>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<PickerFixture />);
