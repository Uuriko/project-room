import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatView, type ChatTask, type ChatAgent, type ChatSendContext } from "../chat-ui/ChatView";
import { GroupedFind, type FindEntry } from "../find-ui/GroupedFind";
import { ResultView, type ResultSelection, type ResultFeedback, type Result } from "./ResultView";
import { SidebarFrame } from "../../../vendor/buzz/sidebar-frame/index.ts";
import "./shell.css";

type FocusedResult = {
  result: Result;
  currentCompletionEventId: string;
  canDecide: boolean;
  accepted: boolean;
};

type View = {
  task: ChatTask | null;
  agents: ChatAgent[];
  sendContext: ChatSendContext;
  result: { revision: string } | null;
  currentRevision: string | null;
  execution: "scripted" | "native";
  focusedResult: FocusedResult | null;
};

type RecordView = { kind: "task" | "message"; title: string; body: string; resultId?: string };
type Route = { param: "page" | "revision" | "result" | "record"; id: string };
const api = "/api/chat-first";
const routeParameters = ["result", "record", "revision", "page"] as const;

function readRoute(): Route | null {
  const { searchParams } = new URL(location.href);
  for (const param of routeParameters) {
    const id = searchParams.get(param);
    if (id && (param !== "page" || id === "tasks")) return { param, id };
  }
  return null;
}

async function request<T>(path = "", body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(api + path, {
    signal,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function Room() {
  const [view, setView] = useState<View>();
  const [route, setRoute] = useState(readRoute);
  const [review, setReview] = useState<{ path: string; data: FocusedResult }>();
  const [record, setRecord] = useState<{ id: string; data: RecordView }>();
  const [unavailable, setUnavailable] = useState("");
  const [error, setError] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; entries: FindEntry[] }>();
  const [findError, setFindError] = useState("");
  const [tasks, setTasks] = useState<FindEntry[] | null>(null);
  const [tasksError, setTasksError] = useState(false);
  const pendingSend = useRef<{ message: string; operationId: string; seatId?: string } | undefined>(undefined);
  const sending = useRef(false);
  const sendGeneration = useRef(0);
  const target = useRef<HTMLElement>(null);
  const restoreNavigation = useRef(false);
  const draftSelection = useRef<{ identity: string; start: number; end: number; direction: "forward" | "backward" | "none" } | undefined>(undefined);

  function snapshotDraft() {
    const active = document.activeElement;
    const identity = active?.closest<HTMLElement>("[data-room-draft]")?.dataset.roomDraft;
    if (identity && active instanceof HTMLTextAreaElement && target.current?.contains(active)) {
      draftSelection.current = { identity, start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection };
    }
  }

  function showFind() {
    snapshotDraft();
    setFindOpen(true);
  }

  useEffect(() => {
    const sync = () => { restoreNavigation.current = true; setError(""); setRoute(readRoute()); };
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, []);

  const tasksOpen = route?.param === "page";
  const recordId = route?.param === "record" ? route.id : "";
  const reviewPath = route?.param === "revision" ? "?revision=" + encodeURIComponent(route.id)
    : route?.param === "result" ? "?completion=" + encodeURIComponent(route.id) : "";

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const generation = sendGeneration.current;
        const state = await request<View>(reviewPath, undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (generation === sendGeneration.current) setView(state);
        if (reviewPath && state.focusedResult) {
          setReview({ path: reviewPath, data: state.focusedResult });
          setUnavailable(current => current === reviewPath ? "" : current);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (reviewPath) {
          setReview(current => current?.path === reviewPath ? undefined : current);
          setUnavailable(reviewPath);
        }
        else setError(cause instanceof Error ? cause.message : "Room unavailable");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 180);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [reviewPath]);

  useEffect(() => {
    if (!recordId) return;
    const controller = new AbortController();
    void request<RecordView>("/record?selector=" + encodeURIComponent(recordId), undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setRecord({ id: recordId, data }); })
      .catch(() => {
        if (controller.signal.aborted) return;
        setRecord(current => current?.id === recordId ? undefined : current);
        setUnavailable(recordId);
      });
    return () => controller.abort();
  }, [recordId]);

  useEffect(() => {
    if (!tasksOpen) return;
    const controller = new AbortController();
    setTasksError(false);
    void request<{ entries: FindEntry[] }>("/find?kind=Tasks", undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setTasks(data.entries); })
      .catch(() => { if (!controller.signal.aborted) setTasksError(true); });
    return () => controller.abort();
  }, [tasksOpen]);

  useEffect(() => {
    if (!findOpen) return;
    const controller = new AbortController();
    setFindError("");
    void request<{ entries: FindEntry[] }>("/find?q=" + encodeURIComponent(query), undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setFound({ query, entries: data.entries }); })
      .catch(() => { if (!controller.signal.aborted) setFindError("Search unavailable"); });
    return () => controller.abort();
  }, [findOpen, query]);

  useEffect(() => {
    if (!restoreNavigation.current || (!route && !view)) return;
    restoreNavigation.current = false;
    if (!route && draftSelection.current) {
      const draft = target.current?.querySelector("textarea");
      if (draft && draft.closest<HTMLElement>("[data-room-draft]")?.dataset.roomDraft === draftSelection.current.identity) {
        draft.focus();
        const { start, end, direction } = draftSelection.current;
        draft.setSelectionRange(start, end, direction);
        return;
      }
    }
    target.current?.focus();
  }, [route, view]);

  function open(next: Route | null, replace = false) {
    const url = new URL(location.href);
    for (const parameter of routeParameters) url.searchParams.delete(parameter);
    if (next) url.searchParams.set(next.param, next.id);
    if (url.href !== location.href) {
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    }
    restoreNavigation.current = true;
    setRoute(next);
    setUnavailable("");
    setError("");
  }

  function selectEntry(entry: FindEntry) {
    setFindOpen(false);
    if (entry.id === "action:chat") {
      open(null);
      return;
    }
    if (entry.id.startsWith("result:")) open({ param: "result", id: entry.id.slice("result:".length) });
    else open({ param: "record", id: entry.id });
  }

  async function send(message: string, seatId?: string) {
    if (sending.current) throw new Error("A send is already in progress.");
    sending.current = true;
    if (pendingSend.current?.message !== message || pendingSend.current?.seatId !== seatId) {
      pendingSend.current = { message, seatId, operationId: crypto.randomUUID() };
    }
    try {
      const state = await request<View>("/send", pendingSend.current);
      sendGeneration.current += 1;
      setView(state);
      pendingSend.current = undefined;
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send");
      throw cause;
    } finally {
      sending.current = false;
    }
  }

  const selected = review?.path === reviewPath ? review?.data : undefined;
  const currentRecord = record?.id === recordId ? record?.data : undefined;
  const replaced = selected && selected.result.completionEventId !== selected.currentCompletionEventId;

  async function decide(selection: ResultSelection, decision: "accept" | "request_changes", feedback?: ResultFeedback) {
    const artifact = selected?.result.artifact;
    const revision = artifact?.kind === "diff" ? artifact.revision : undefined;
    await request<View>("/decision", {
      ...selection, revision, decision,
      comments: feedback?.kind === "line" ? feedback.comments : undefined,
      note: feedback?.kind === "note" ? feedback.text : undefined,
    });
    if (reviewPath) {
      const state = await request<View>(reviewPath);
      if (state.focusedResult) setReview({ path: reviewPath, data: state.focusedResult });
    }
    setError("");
  }

  function latest() {
    if (route?.param === "revision" && view?.currentRevision) open({ param: "revision", id: view.currentRevision }, true);
    else if (selected) open({ param: "result", id: selected.currentCompletionEventId }, true);
  }

  return <div className="room-fixture">
    <div className="room-sidebar">
      <SidebarFrame label="Parser" header={<div className="room-project">
        <strong>Parser</strong>
      </div>}>
      <nav className="room-navigation" aria-label="Room navigation">
        <button className="room-find-trigger" type="button" onPointerDown={snapshotDraft} onClick={showFind}
          aria-keyshortcuts="Meta+K Control+K">Find <kbd aria-hidden="true">⌘K</kbd></button>
        <button type="button" aria-current={!route ? "page" : undefined} onPointerDown={snapshotDraft}
          onClick={() => { snapshotDraft(); open(null); }}>Chat</button>
        <button type="button" aria-current={tasksOpen || (recordId.startsWith("task:")) ? "page" : undefined}
          onPointerDown={snapshotDraft} onClick={() => { snapshotDraft(); open({ param: "page", id: "tasks" }); }}>Tasks</button>
      </nav>
      </SidebarFrame>
    </div>
    <div className="room-workspace">
    <main ref={target} tabIndex={-1} className={reviewPath ? "result-stage" : route ? "task-stage" : "chat-stage"}>
      {error && <p role="alert">{error}</p>}
      {reviewPath ? selected ? <>
        <div className="result-heading">
          {replaced && <button type="button" onClick={latest}>Review latest revision</button>}
          {selected.accepted && <p role="status">Accepted version {selected.result.version}</p>}
          {!replaced && !selected.accepted && !selected.canDecide && <p role="status">Waiting for the replacement</p>}
        </div>
        <ResultView key={selected.result.completionEventId} result={selected.result} canDecide={selected.canDecide}
          onRequestChanges={(selection, feedback) => decide(selection, "request_changes", feedback)}
          onAccept={selection => decide(selection, "accept")} />
      </> : <p role="status">{unavailable === reviewPath ? "Result unavailable" : "Loading result…"}</p>
      : tasksOpen ? <section className="room-tasks">
        <h1>Tasks</h1>
        {tasksError ? <p role="alert">Tasks unavailable</p> : tasks ? tasks.length ? (
          <ul>{tasks.map(task => <li key={task.id}><button type="button"
            onClick={() => open({ param: "record", id: task.id })}>{task.label}</button></li>)}</ul>
        ) : <p>No tasks yet.</p> : <p role="status">Opening tasks…</p>}
      </section>
      : recordId ? currentRecord ? <article>
        <h1>{currentRecord.title}</h1>
        <p>{currentRecord.body}</p>
        {currentRecord.resultId && <button type="button" onClick={() => open({ param: "result", id: currentRecord.resultId! })}>Review result</button>}
      </article> : <p role="status">{unavailable === recordId ? "Record unavailable" : "Loading record…"}</p>
      : view ? <ChatView task={view.task} onSend={send} draftScope="parser-fixture"
        agents={view.agents} sendContext={view.sendContext}
        onOpen={() => { if (view.result) open({ param: "revision", id: view.result.revision }); }} />
      : <p role="status">Opening the room…</p>}
    </main>
    </div>
    <GroupedFind entries={found?.query === query && !findError ? found.entries : []} query={query}
      status={findError || (found?.query !== query ? "Searching…" : undefined)}
      onOpen={showFind} onQueryChange={setQuery} open={findOpen} onClose={() => setFindOpen(false)} onSelect={selectEntry} />
  </div>;
}

const entry = new URLSearchParams(location.search);
const roomId = entry.get("room");
const AuthenticatedRequest = lazy(() => import("./AuthenticatedRequest").then(module => ({ default: module.AuthenticatedRequest })));
const AuthenticatedComposer = lazy(() => import("./AuthenticatedComposer").then(module => ({ default: module.AuthenticatedComposer })));

function AuthenticatedRoom({ roomId }: { roomId: string }) {
  const [requestId, setRequestId] = useState(() => new URLSearchParams(location.search).get("request"));
  useEffect(() => {
    const sync = () => setRequestId(new URLSearchParams(location.search).get("request"));
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, []);
  function openRequest(id: string) {
    const url = new URL(location.href);
    url.searchParams.set("request", id);
    history.pushState(null, "", url);
    setRequestId(id);
  }
  return requestId ? <AuthenticatedRequest roomId={roomId} requestId={requestId} />
    : <AuthenticatedComposer roomId={roomId} onOpenRequest={openRequest} />;
}

createRoot(document.getElementById("root")!).render(roomId
  ? <Suspense fallback={<p role="status">Opening the room…</p>}><AuthenticatedRoom roomId={roomId} /></Suspense>
  : <Room />);
