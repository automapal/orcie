import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { SignedOutError, type Api } from "./api";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { Outbox } from "./outbox";
import { parseLocation, formatLocation } from "./routes";
import { resend, sendMessage } from "./send";
import { Sidebar } from "./Sidebar";
import { applyEvent, initialState, resyncDone, type StreamState } from "./stream-state";
import { openStream } from "./stream-client";
import type { ConversationView, MessageView, StreamEvent } from "./contract";

export interface AppProps {
  api: Api;
  EventSourceImpl?: new (url: string) => never;
  /** How often to recheck the session as a fallback to the stream. 0 turns it off. */
  pollMs?: number;
}

type Action = { type: "event"; ev: StreamEvent } | { type: "load"; id: string; messages: readonly MessageView[] } | { type: "resync-done" } | { type: "reset" };

function reducer(s: StreamState, a: Action): StreamState {
  switch (a.type) {
    case "event": return applyEvent(s, a.ev);
    case "resync-done": return resyncDone(s);
    case "reset": return initialState();
    case "load": {
      // Merge fetched messages into what the stream already delivered, unique by seq.
      const have = new Map((s.messages[a.id] ?? []).map((m) => [m.seq, m]));
      for (const m of a.messages) have.set(m.seq, { ...(have.get(m.seq) ?? {}), ...m });
      return { ...s, messages: { ...s.messages, [a.id]: [...have.values()].sort((x, y) => x.seq - y.seq) } };
    }
    default: return s;
  }
}

export function App({ api, EventSourceImpl, pollMs = 5000 }: AppProps) {
  const [signedOut, setSignedOut] = useState(false);
  const [ready, setReady] = useState(false);
  const [conversations, setConversations] = useState<readonly ConversationView[]>([]);
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const [location, setLocation] = useState(() => parseLocation(window.location.pathname));
  const [, bump] = useState(0);
  const outbox = useRef(new Outbox());
  const goSignedOut = useCallback(() => { outbox.current.freeze(); dispatch({ type: "reset" }); setConversations([]); setSignedOut(true); }, []);

  const selectedId = location.kind === "conversation" ? location.id : undefined;
  const selected = conversations.find((c) => c.id === selectedId);

  // Load the session and the conversation list once, and again after a local sign-in.
  const [loadTick, setLoadTick] = useState(0);
  const [loginMsg, setLoginMsg] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        await api.session();
        const list = await api.conversations();
        if (!live) return;
        outbox.current = new Outbox();
        setConversations(list);
        setSignedOut(false);
        setReady(true);
      } catch (e) {
        if (live && e instanceof SignedOutError) goSignedOut();
      }
    })();
    return () => { live = false; };
  }, [api, goSignedOut, loadTick]);
  async function localSignIn() {
    setLoginMsg(undefined);
    try { await api.localTestLogin(); setLoginMsg(undefined); setLoadTick((n) => n + 1); }
    catch { setLoginMsg("unavailable"); }
  }

  // Live stream. A revoke ends everything; a resync means refetch.
  useEffect(() => {
    if (!ready) return;
    const stream = openStream({ ...(EventSourceImpl ? { EventSourceImpl: EventSourceImpl as never } : {}), onEvent: (ev) => {
      if (ev.type === "session-revoked") { goSignedOut(); return; }
      dispatch({ type: "event", ev });
    } });
    return () => stream.close();
  }, [ready, EventSourceImpl, goSignedOut]);

  // Session recheck every few seconds, as a fallback to the stream.
  useEffect(() => {
    if (!ready || pollMs <= 0) return;
    const t = setInterval(() => { api.session().catch((e) => { if (e instanceof SignedOutError) goSignedOut(); }); }, pollMs);
    return () => clearInterval(t);
  }, [api, ready, pollMs, goSignedOut]);

  // Messages of the open conversation, and again after a resync.
  const loadMessages = useCallback(async (id: string) => {
    try { dispatch({ type: "load", id, messages: await api.messages(id) }); }
    catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
  }, [api, goSignedOut]);
  useEffect(() => { if (ready && selected) void loadMessages(selected.id); }, [ready, selected?.id, loadMessages]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!state.needsResync || signedOut) return;
    (async () => {
      try {
        setConversations(await api.conversations());
        if (selectedId) await loadMessages(selectedId);
        dispatch({ type: "resync-done" });
      } catch (e) { if (e instanceof SignedOutError) goSignedOut(); }
    })();
  }, [state.needsResync, signedOut, api, selectedId, loadMessages, goSignedOut]);

  useEffect(() => {
    const onPop = () => setLocation(parseLocation(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // A live message confirms a pending send when its echoed clientMessageId matches.
  useEffect(() => {
    for (const list of Object.values(state.messages)) {
      for (const m of list) if (m.clientMessageId) outbox.current.confirmByClientMessageId(m.clientMessageId);
    }
  }, [state.messages]);

  const messages = useMemo(() => (selectedId ? state.messages[selectedId] ?? [] : []), [state.messages, selectedId]);
  const unreadFromStream = (c: ConversationView): ConversationView => ({ ...c, unread: state.unread[c.id] ?? c.unread });
  const shown = useMemo(() => conversations.map(unreadFromStream), [conversations, state.unread]); // eslint-disable-line react-hooks/exhaustive-deps

  function open(c: ConversationView) {
    window.history.pushState({}, "", formatLocation({ kind: "conversation", id: c.id, seq: undefined }));
    setLocation({ kind: "conversation", id: c.id, seq: undefined });
  }
  async function send(text: string) {
    if (!selectedId) return;
    await sendMessage(api, outbox.current, selectedId, text);
    bump((n) => n + 1);
    if (outbox.current.isFrozen()) goSignedOut();
  }

  if (signedOut) {
    return (
      <main className="signed-out" data-testid="signed-out">
        <h1>Signed out</h1>
        <p>Your session has ended. Sign in again to continue.</p>
        <button type="button" data-testid="local-sign-in" onClick={() => void localSignIn()}>Sign in (local test)</button>
        {loginMsg ? <p data-testid="sign-in-unavailable" className="notice">Local sign-in is not turned on for this server.</p> : null}
      </main>
    );
  }
  if (!ready) return <main className="loading"><p>Loading…</p></main>;

  const unknown = location.kind === "unknown" || (location.kind === "conversation" && !selected);
  return (
    <div className="app">
      <Sidebar conversations={shown} selectedId={selectedId} onSelect={open} />
      <main className="chat">
        {unknown ? <p data-testid="unknown-conversation" className="notice">That conversation could not be found.</p> : null}
        {selected ? (
          <>
            <h1 className="chat-title">{selected.title}</h1>
            <MessageList messages={messages} isOwner pending={outbox.current.pending(selected.id)} />
            {outbox.current.pending(selected.id).some((p) => p.state === "failed") ? (
              <button type="button" className="retry" onClick={() => { const f = outbox.current.pending(selected.id).find((p) => p.state === "failed"); if (f) void resend(api, outbox.current, f.clientId).then(() => bump((n) => n + 1)); }}>Retry sending</button>
            ) : null}
            <Composer onSend={(t) => void send(t)} />
          </>
        ) : null}
      </main>
    </div>
  );
}
