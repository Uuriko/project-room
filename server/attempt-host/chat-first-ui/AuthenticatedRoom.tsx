import { lazy, Suspense, useEffect, useState } from "react";

const AuthenticatedComposer = lazy(() => import("./AuthenticatedComposer").then(module => ({ default: module.AuthenticatedComposer })));

export function AuthenticatedRoom({ roomId }: { roomId: string }) {
  const [requestId, setRequestId] = useState(() => new URLSearchParams(location.search).get("request"));
  useEffect(() => {
    const sync = () => setRequestId(new URLSearchParams(location.search).get("request"));
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, []);
  function selectRequest(id: string | null) {
    const url = new URL(location.href);
    if (id) {
      if (url.searchParams.get("request") === id) return;
      url.searchParams.set("request", id);
      history.pushState(null, "", url);
    } else {
      url.searchParams.delete("request");
      history.replaceState(null, "", url);
    }
    setRequestId(id);
  }
  return <Suspense fallback={<p role="status">Opening the room…</p>}>
    <AuthenticatedComposer key={roomId} roomId={roomId} requestId={requestId} onSelectRequest={selectRequest} />
  </Suspense>;
}
