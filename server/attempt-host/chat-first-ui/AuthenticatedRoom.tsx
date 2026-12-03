import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { exactResultDestination, exactResultHref } from "../../../src/record-link.js";

const AuthenticatedComposer = lazy(() => import("./AuthenticatedComposer").then(module => ({ default: module.AuthenticatedComposer })));

export type RequestResult = { workItemId: string; completionEventId: string };

export function AuthenticatedRoom({ roomId }: { roomId: string }) {
  function readRoute() {
    const requestId = new URLSearchParams(location.search).get("request");
    const exact = exactResultDestination(location);
    return { requestId, result: exact?.roomId === roomId ? exact as RequestResult : null };
  }
  const [route, setRoute] = useState(readRoute);
  const returning = useRef(false);
  useEffect(() => {
    const sync = () => {
      returning.current = false;
      setRoute(readRoute());
    };
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, [roomId]);
  function back() {
    if (returning.current) return;
    returning.current = true;
    history.back();
  }
  function selectRequest(id: string | null) {
    if (!id && route.requestId && history.state?.roomRequest === route.requestId) {
      back();
      return;
    }
    const url = new URL(location.href);
    url.hash = "";
    if (id) {
      if (url.searchParams.get("request") === id) return;
      url.searchParams.set("request", id);
      history.pushState({ roomRequest: id }, "", url);
    } else {
      url.searchParams.delete("request");
      history.replaceState(null, "", url);
    }
    setRoute(readRoute());
  }
  function selectResult(result: RequestResult | null) {
    if (!result && route.requestId && history.state?.roomRequestResult === route.requestId) {
      back();
      return;
    }
    const url = new URL(location.href);
    const exact = result && exactResultHref({ roomId, ...result });
    if (result && !exact) return;
    url.hash = exact ? new URL(exact).hash : "";
    if (result && !route.result) history.pushState({ roomRequestResult: route.requestId }, "", url);
    else history.replaceState(history.state, "", url);
    setRoute(readRoute());
  }
  return <Suspense fallback={<p role="status">Opening the room…</p>}>
    <AuthenticatedComposer key={roomId} roomId={roomId} requestId={route.requestId} result={route.result}
      onSelectRequest={selectRequest} onSelectResult={selectResult} />
  </Suspense>;
}
