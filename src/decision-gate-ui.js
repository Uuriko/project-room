function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function installDecisionGate({ client, getSession, nav, panel }) {
  let activeSession, timer, pending = false;

  function reset() {
    clearTimeout(timer);
    timer = null;
    activeSession = null;
    pending = false;
    panel.replaceChildren();
    nav.hidden = true;
    panel.hidden = true;
  }

  function sync() {
    const session = getSession();
    if (!session?.decisionGateEnabled) { if (activeSession) reset(); return; }
    if (activeSession && activeSession !== session) reset();
    const query = new URLSearchParams({room:session.roomId,needsYou:"1"});
    nav.href = "/?" + query;
    nav.hidden = false;
    activeSession = session;
    const selected = new URLSearchParams(location.search);
    if (selected.get("room") !== session.roomId || selected.get("needsYou") !== "1") return;
    function view(askId) {
      const link = new URLSearchParams(query);
      link.set("decision",askId);
      if (session.authMode === "account") link.set("account","1");
      return "/room-ask.html?" + link;
    }
    if (selected.get("decision")) { location.replace(view(selected.get("decision"))); return; }
    if (timer || pending) return;
    panel.hidden = false;
    pending = true;
    const path = "/api/rooms/" + encodeURIComponent(session.roomId) + "/decision-gates?focus=needs_you";
    const current = () => activeSession === session && getSession() === session;
    client.request(path,{fresh:true}).then(({items}) => {
      if (!current()) return;
      const list = document.createElement("ul");
      for (const item of items) {
        const row = document.createElement("li"), link = element("a",item.goal);
        link.href = view(item.askId);
        row.append(link, element("p",item.reason), element("code",item.revision), element("p","Unblocks " + item.unblocks));
        list.append(row);
      }
      panel.replaceChildren(element("h2","Needs you"), items.length ? list : element("p","No decisions waiting."));
    }).catch(error => {
      if (current()) panel.replaceChildren(element("h2","Needs you"),element("p",error.message));
    }).finally(() => {
      if (!current()) return;
      pending = false;
      timer = setTimeout(() => { timer = null; if (!document.hidden) sync(); },10000);
    });
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  return {sync, reset};
}
