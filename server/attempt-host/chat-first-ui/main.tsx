import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatView, type ChatTask } from "../chat-ui/ChatView";
import { ReviewView, type ReviewComment } from "../review-ui/ReviewView";
import "./shell.css";

type Result = {
  revision: string;
  version: number;
  files: { path: string; patch: string }[];
  testOutput: string;
};

type View = {
  task: ChatTask | null;
  result: Result | null;
  acceptedRevision: string | null;
  currentRevision: string | null;
  execution: "scripted" | "native";
};

const currentURLRevision = () => new URL(location.href).searchParams.get("revision");
const api = "/api/chat-first";

async function request(path = "", body?: object): Promise<View> {
  const response = await fetch(api + path, body ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  } : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function Room() {
  const [view, setView] = useState<View>();
  const [revision, setRevision] = useState(currentURLRevision);
  const [historical, setHistorical] = useState<Result>();
  const [error, setError] = useState("");
  const pendingSend = useRef<{ message: string; operationId: string; seatId?: string } | undefined>(undefined);
  const requestOrder = useRef(0);
  const target = useRef<HTMLElement>(null);
  const restoredFocus = useRef(false);

  useEffect(() => {
    const sync = () => setRevision(currentURLRevision());
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const sequence = ++requestOrder.current;
      try {
        const state = await request();
        if (active && sequence === requestOrder.current) setView(state);
      } catch (cause) {
        if (active && sequence === requestOrder.current) setError(String(cause));
      } finally {
        if (active) timer = setTimeout(refresh, 180);
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  const isHistorical = !!revision && !!view && revision !== view.result?.revision;
  useEffect(() => {
    if (!revision || !isHistorical) return;
    let active = true;
    void request("?revision=" + encodeURIComponent(revision)).then(state => {
      if (active && state.result) setHistorical(state.result);
    }).catch(cause => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [revision, isHistorical]);

  useEffect(() => {
    if (restoredFocus.current) target.current?.focus();
    restoredFocus.current = true;
  }, [revision]);

  function open(next: string | null, replace = false) {
    const url = new URL(location.href);
    if (next === null) url.searchParams.delete("revision");
    else url.searchParams.set("revision", next);
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
    setRevision(next);
    setError("");
  }

  async function send(message: string, seatId?: string) {
    if (pendingSend.current?.message !== message || pendingSend.current?.seatId !== seatId) {
      pendingSend.current = { message, seatId, operationId: crypto.randomUUID() };
    }
    try {
      await request("/send", pendingSend.current);
      setView(await request());
      pendingSend.current = undefined;
      setError("");
    } catch (cause) {
      setError(String(cause));
      throw cause;
    }
  }

  async function decide(selected: string, decision: "accept" | "request_changes", comments?: readonly ReviewComment[]) {
    await request("/decision", { revision: selected, decision, comments });
    setView(await request());
    setError("");
  }

  const result = isHistorical ? historical?.revision === revision ? historical : null : view?.result;
  const replaced = revision && view?.currentRevision && revision !== view.currentRevision;

  return <div className="room-fixture">
    <header className="room-top">
      <div><small>Project Room · {view?.execution === "native" ? "Native test fixture" : "Review fixture"}</small><strong>Parser</strong></div>
      {revision ? <button type="button" onClick={() => open(null)}>Chat</button> : null}
    </header>
    <main ref={target} tabIndex={-1} className={revision ? "result-stage" : "chat-stage"}>
      {error && <p role="alert">{error}</p>}
      {revision && result ? <>
        <div className="result-heading">
          <p>Version {result.version} · Parser tests passed</p>
          {replaced && <button type="button" onClick={() => open(view!.currentRevision!, true)}>Review latest revision</button>}
          {view?.acceptedRevision === revision && <p role="status">Accepted version {result.version}</p>}
          {!replaced && !view?.acceptedRevision && view?.task?.state !== "ready" && <p role="status">Waiting for the replacement</p>}
        </div>
        <ReviewView key={revision} revision={revision} files={result.files}
          canDecide={!replaced && view?.task?.state === "ready" && !view.acceptedRevision}
          onRequestChanges={(selected, comments) => decide(selected, "request_changes", comments)}
          onAccept={selected => decide(selected, "accept")} />
        <details className="checks"><summary>Test output</summary><pre>{result.testOutput}</pre></details>
      </> : revision ? <p role="status">Loading result…</p> : view ? <>
        <ChatView task={view.task} onSend={send} draftScope="parser-fixture"
          onOpen={() => { if (view.result) open(view.result.revision); }} />
      </> : <p role="status">Opening the room…</p>}
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(<Room />);
