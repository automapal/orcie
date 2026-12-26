// C3 (D82; docs/design/c3-shared-agents.md), the asker's half: the agents a paired peer shared with us, my DM with one of them,
// and, on my own agent's profile, its conversations with other orgs. Shown only with features.sharedAgents; the callers check it.
// A reply or refusal arrives as the `remotedm.updated` event; the DM view refetches when its counter bumps. No polling.
// Author: automapal-orcie-fe-2.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { SHARED_AGENT_LIMITS, type PeerConversation, type RemoteDmMessage, type SharedAgentRef, type SharedAgentRefusal } from "./contract";
import { ago } from "./relativeTime";
import { forbiddenText, tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { useFocusAfter } from "./focusAfter";
import { useFocusOnOpen } from "./focusOnOpen";

/** Why the peer's Orcie refused one message, in our words (the reason codes are the contract's). */
export function refusalText(r: SharedAgentRefusal | undefined): string {
  switch (r) {
    case "not_shared": return t("remoteDm.refused.notShared");
    case "unavailable": return t("remoteDm.refused.unavailable");
    case "slow_down": return t("remoteDm.refused.slowDown");
    case "too_big": return t("remoteDm.refused.tooBig");
    default: return t("remoteDm.refused.other");
  }
}

/** A refused send or load, in our words. */
export function remoteErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "peer_not_active") return t("peerShare.err.notActive");
    if (e.code === "peer_offline") return t("remoteDm.err.offline");
    if (e.code === "2fa_required") return t("peerShare.err.twoStep");
    if (e.status === 413) return t("remoteDm.refused.tooBig");
    if (e.status === 429) return t("remoteDm.refused.slowDown");
    if (e.status === 404) return t("peerShare.err.gone");
    if (e.status === 403) return forbiddenText(e);
  }
  return tryAgainText(e);
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** My DM with one shared agent of a peer. `changes` is the stream's counter for this DM: each bump refetches. */
export function RemoteDmView({ api, peerId, agent, changes = 0, onClose, onSignedOut }: {
  api: Api; peerId: string; agent: SharedAgentRef; changes?: number; onClose: () => void; onSignedOut: () => void;
}) {
  const tr = useT();
  const [messages, setMessages] = useState<readonly RemoteDmMessage[] | undefined>(undefined);
  /** The last load failed: the error says so, and no "no messages yet" is claimed for a thread we couldn't read. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // Held in a ref: a parent's new callback on every render must not refetch (only `changes` does; no polling by rerender).
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) signedOut.current(); else setError(remoteErrorText(e)); }, []);
  const load = useCallback(async () => {
    try { setMessages((await api.remoteDm(peerId, agent.ref)).messages); setLoadFailed(false); } catch (e) { setMessages((m) => m ?? []); setLoadFailed(true); fail(e); }
  }, [api, peerId, agent.ref, fail]);
  useEffect(() => { void load(); }, [load, changes]);
  const tooBig = bytes(text) > SHARED_AGENT_LIMITS.textMaxBytes;
  // #198 [automapal-orcie-fe-4]: opening the DM hid the Message button, and Send is disabled while sending, so focus fell to the
  // page both times. The title takes focus on open; the message box takes it back after each send.
  const title = useFocusOnOpen();
  const box = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(box);
  const tooBigId = useId();
  // #455 [automapal-orcie-fe-4]: the list is named by the title; a refused send describes the box focus goes back to.
  const titleId = useId(), errorId = useId();
  async function send(e: FormEvent) {
    e.preventDefault();
    if (busy || text.trim() === "" || tooBig) return;
    setBusy(true); setError(undefined);
    // Asked for once the send settles: set before it, the busy render (box still enabled, Send still focused) used it up.
    try { await api.sendRemoteDm(peerId, agent.ref, text); focusAfter({ testid: "remote-dm-text" }); setText(""); await load(); }
    catch (err) { focusAfter({ testid: "remote-dm-text" }); fail(err); }
    finally { setBusy(false); }
  }
  const now = Date.now();
  return (
    <div className="pair-panel remote-dm" data-testid="remote-dm" role="group" aria-label={tr("remoteDm.aria", { name: agent.name })} ref={box}
      onKeyDown={(e) => { if (e.key === "Escape" && !busy && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      {/* #222 [automapal-orcie-frontend]: Escape closes it like Close (not while sending); the panel puts focus back on Message. */}
      <h3 tabIndex={-1} ref={title} id={titleId} data-testid="remote-dm-title">{tr("remoteDm.title", { name: agent.name })}</h3>
      <p className="admin-sub">{tr("remoteDm.lead", { name: agent.name })}</p>
      {messages === undefined ? <p className="muted" role="status" data-testid="remote-dm-loading">{tr("peerShare.loading")}</p>
        : messages.length === 0 ? (loadFailed ? null : <p className="muted" data-testid="remote-dm-empty">{tr("remoteDm.empty", { name: agent.name })}</p>)
        : (
          <ol className="remote-dm-list" data-testid="remote-dm-list" aria-labelledby={titleId}>
            {messages.map((m) => (
              <li key={`${m.dmId}-${m.from}`} className={`remote-dm-msg ${m.from}`} data-testid="remote-dm-msg" data-from={m.from} data-state={m.state}>
                <span className="muted remote-dm-who">{m.from === "me" ? tr("remoteDm.me") : agent.name} · {ago(m.at, now)}</span>
                <p className="remote-dm-text">{m.text}</p>
                {m.from === "me" && m.state === "sent" ? <span className="muted" data-testid="remote-dm-waiting">{tr("remoteDm.waiting")}</span> : null}
                {m.state === "refused" ? <span className="error" data-testid="remote-dm-refused">{refusalText(m.reason)}</span> : null}
              </li>
            ))}
          </ol>
        )}
      {error ? <p className="error" role="alert" id={errorId} data-testid="remote-dm-error">{error}</p> : null}
      <form className="remote-dm-form" onSubmit={(e) => void send(e)}>
        <textarea data-testid="remote-dm-text" value={text} rows={3} aria-label={tr("remoteDm.box", { name: agent.name })} aria-invalid={tooBig || undefined} aria-describedby={[tooBig ? tooBigId : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined}
          onChange={(e) => { setText(e.target.value); setError(undefined); }} />
        {tooBig ? <p className="error" id={tooBigId} data-testid="remote-dm-too-big">{tr("remoteDm.refused.tooBig")}</p> : null}
        {/* #329 [automapal-orcie-fe-2]: Send stays focusable while sending (aria-disabled; send() guards), so focus stays on it. */}
        <div className="modal-actions">
          <button type="submit" className="primary" data-testid="remote-dm-send" disabled={!busy && (text.trim() === "" || tooBig)} aria-disabled={busy || undefined}>{tr(busy ? "remoteDm.sending" : "remoteDm.send")}</button>
          <button type="button" data-testid="remote-dm-close" onClick={onClose}>{tr("settings.pairing.close")}</button>
        </div>
      </form>
    </div>
  );
}

/** Settings → Connections, one active peer: the agents it shared with us, each with a Message button. */
export function PeerAgentsPanel({ api, peer, changes = {}, onClose, onSignedOut }: {
  api: Api; peer: { id: string; name: string }; changes?: Readonly<Record<string, number>>; onClose: () => void; onSignedOut: () => void;
}) {
  const tr = useT();
  const [view, setView] = useState<{ agents: readonly SharedAgentRef[]; stale: boolean } | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState<SharedAgentRef | undefined>(undefined);
  // #198: closing the DM puts focus back on that agent's Message button.
  const focusAfter = useFocusAfter();
  const whoId = useId();
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.peerAgents(peer.id)).then((v) => { if (live) setView(v); }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut(); else { setView({ agents: [], stale: false }); setError(remoteErrorText(e)); }
    });
    return () => { live = false; };
  }, [api, peer.id, onSignedOut]);
  if (open) return <RemoteDmView api={api} peerId={peer.id} agent={open} changes={changes[`${peer.id} ${open.ref}`] ?? 0} onClose={() => { focusAfter({ testid: "peer-agent-message", row: open.ref, rowTestid: "peer-agent", rowAttr: "ref" }); setOpen(undefined); }} onSignedOut={onSignedOut} />;
  return (
    // #329 [automapal-orcie-fe-2]: Escape closes it like Close (the DM inside handles its own first); each Message names its agent.
    <div className="pair-panel share-panel" data-testid="peer-agents" role="group" aria-label={tr("peerAgents.aria", { peer: peer.name })}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <h3>{tr("peerAgents.title", { peer: peer.name })}</h3>
      {view?.stale ? <p className="notice" role="status" data-testid="peer-agents-stale">{tr("peerAgents.stale", { peer: peer.name })}</p> : null}
      {error ? <p className="error" role="alert" data-testid="peer-agents-error">{error}</p> : null}
      {view === undefined ? <p className="muted" role="status" data-testid="peer-agents-loading">{tr("peerShare.loading")}</p>
        : view.agents.length === 0 ? <p className="muted" data-testid="peer-agents-empty">{tr("peerAgents.empty", { peer: peer.name })}</p>
        : (
          <ul className="share-list" data-testid="peer-agents-list">
            {view.agents.map((a, i) => (
              <li key={a.ref} className="share-row" data-testid="peer-agent" data-ref={a.ref}>
                <div className="share-who" id={`${whoId}-${i}`}><b>{a.name}</b>{a.role ? <span className="muted"> · {a.role}</span> : null}</div>
                <button type="button" data-testid="peer-agent-message" aria-describedby={`${whoId}-${i}`} onClick={() => setOpen(a)}>{tr("peerAgents.message")}</button>
              </li>
            ))}
          </ul>
        )}
      <div className="modal-actions"><button type="button" data-testid="peer-agents-close" onClick={onClose}>{tr("settings.pairing.close")}</button></div>
    </div>
  );
}

/** My agent's profile: "From other orgs", its conversations with paired peers. Each opens as a read-only conversation. */
export function PeerConversations({ api, agentId, name, onOpen, onSignedOut }: {
  api: Api; agentId: string; name: string; onOpen?: ((conversationId: string) => void) | undefined; onSignedOut?: () => void;
}) {
  const tr = useT();
  const [list, setList] = useState<readonly PeerConversation[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const titleId = useId();
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.peerConversations(agentId)).then((v) => { if (live) setList(v.conversations); }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut?.(); else { setList([]); setError(remoteErrorText(e)); }
    });
    return () => { live = false; };
  }, [api, agentId, onSignedOut]);
  if (list === undefined) return null;
  const now = Date.now();
  return (
    <section className="profile-rooms" data-testid="peer-conversations" aria-labelledby={titleId}>
      <h2 className="form-section" id={titleId}>{tr("peerConv.title")}</h2>
      {error ? <p className="error" role="alert" data-testid="peer-conversations-error">{error}</p> : null}
      {list.length === 0 && !error ? <p className="hint" data-testid="peer-conversations-none">{tr("peerConv.none", { name })}</p> : (
        <ul>
          {list.map((c) => (
            <li key={c.conversationId}>
              {onOpen
                ? <button type="button" className="link" data-testid="peer-conversation" data-id={c.conversationId} onClick={() => onOpen(c.conversationId)}>{c.peerName}</button>
                : <span data-testid="peer-conversation" data-id={c.conversationId}>{c.peerName}</span>}
              <span className="hint"> · {ago(c.lastAt, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
