import { lazy, Suspense, useEffect, useState } from "react";

const AuthenticatedRequest = lazy(() => import("./AuthenticatedRequest").then(module => ({ default: module.AuthenticatedRequest })));
const AuthenticatedComposer = lazy(() => import("./AuthenticatedComposer").then(module => ({ default: module.AuthenticatedComposer })));

export function AuthenticatedRoom({ roomId }: { roomId: string }) {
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
  return <Suspense fallback={<p role="status">Opening the room…</p>}>{requestId
    ? <AuthenticatedRequest roomId={roomId} requestId={requestId} />
    : <AuthenticatedComposer roomId={roomId} onOpenRequest={openRequest} />}</Suspense>;
}
