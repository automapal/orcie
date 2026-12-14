import { useEffect, useState } from "react";
import { ApiError } from "./api";
import { roomErrorText, usePopover } from "./RoomControls";
import { notShareableText } from "./NoSharedRooms";

/** The contract's 409 codes (room-views.ts), in words; anything else falls back to the room wording. */
const SHARE_REFUSAL: Readonly<Record<string, string>> = {
  already_shared: "This room is already shared with that Orcie.",
  limit: "That's over the limit for shared rooms.",
  archived: "This room is archived, so it can't be shared.",
  peer_unreachable: "That Orcie can't be reached right now. Nothing was changed.",
};
// D119: the server names the agent, but its words are never shown; the generic line says what to do.
const shareErrorText = (e: unknown, blocked?: string) => notShareableText(e, blocked, "share") ?? ((e instanceof ApiError && e.status === 409 && e.code && SHARE_REFUSAL[e.code]) || roomErrorText(e));

/** An Orcie this room is shared with, and its agents in the room (C4, owner view only). */
export interface SharedOrg { readonly peerId: string; readonly org: string }
export interface RemoteMember { readonly peerId: string; readonly agentId: string; readonly name: string; readonly org: string }
export interface PairedOrcie { readonly id: string; readonly name: string; readonly connected: boolean }

/** Reads the owner-only C4 fields of a room view; anything malformed is dropped. */
export function sharingOf(c: unknown): { sharedWith: SharedOrg[]; remoteMembers: RemoteMember[] } {
  const o = (c ?? {}) as { sharedWith?: unknown; remoteMembers?: unknown };
  const str = (v: unknown, max = 80): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
  const sharedWith = (Array.isArray(o.sharedWith) ? o.sharedWith : []).filter((s): s is SharedOrg =>
    !!s && typeof s === "object" && str((s as SharedOrg).peerId) && str((s as SharedOrg).org));
  const remoteMembers = (Array.isArray(o.remoteMembers) ? o.remoteMembers : []).filter((m): m is RemoteMember =>
    !!m && typeof m === "object" && str((m as RemoteMember).peerId) && str((m as RemoteMember).agentId) && str((m as RemoteMember).name) && str((m as RemoteMember).org));
  return { sharedWith, remoteMembers };
}

/**
 * Owner control in a room header (C4 release 1): share the room with a paired Orcie, and take that Orcie or one of its agents
 * out again. The other side adds its own agents; this side never picks them.
 */
export function RoomSharing({ loadPaired, sharedWith, remoteMembers, onShare, onUnshare, onRemoveAgent, notShareable }: {
  /** D119: the name of an agent in this room set to "Don't add to shared rooms", for the refusal's words. */
  notShareable?: string | undefined;
  /** The active pairings, fetched each time the panel opens. */
  loadPaired: () => Promise<readonly PairedOrcie[]>; sharedWith: readonly SharedOrg[]; remoteMembers: readonly RemoteMember[];
  onShare: (peerId: string) => Promise<void>; onUnshare: (peerId: string) => Promise<void>;
  onRemoveAgent: (peerId: string, agentId: string) => Promise<void>;
}) {
  const pop = usePopover();
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [paired, setPaired] = useState<readonly PairedOrcie[] | undefined>(undefined);
  useEffect(() => {
    if (!pop.open) return;
    let live = true;
    setPaired(undefined);
    loadPaired().then((p) => { if (live) setPaired(p); }, (e: unknown) => { if (live) { setPaired([]); setError(roomErrorText(e)); } });
    return () => { live = false; };
  }, [pop.open, loadPaired]);
  const shared = new Set(sharedWith.map((s) => s.peerId));
  const notYet = (paired ?? []).filter((p) => !shared.has(p.id));
  async function run(key: string, f: () => Promise<void>) {
    setBusy(key); setError(undefined);
    try { await f(); } catch (e) { setError(shareErrorText(e, notShareable)); } finally { setBusy(undefined); }
  }
  return (
    <div className="hdr-pop" ref={pop.box}>
      <button type="button" className="hdr-btn" data-testid="room-share" title="Share this room with another Orcie you're paired with"
        aria-label={sharedWith.length > 0 ? `Share, shared with ${sharedWith.length}` : "Share"}
        aria-expanded={pop.open} onClick={() => { setError(undefined); pop.setOpen((o) => !o); }}>
        <svg className="hdr-icon" aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2v8M5 5l3-3 3 3M3 9v4h10V9" />
        </svg>
        <span aria-hidden="true" className="hdr-word">Share</span>{sharedWith.length > 0 ? <span aria-hidden="true" className="share-n"> ({sharedWith.length})</span> : null}
      </button>
      {pop.open ? (
        <div className="pop room-share-pop" role="dialog" aria-label="Share this room" data-testid="room-share-menu">
          <p className="pop-hint">A shared Orcie sees every message posted here from now on, and its owner can add their own agents.</p>
          {sharedWith.map((s) => {
            const agents = remoteMembers.filter((m) => m.peerId === s.peerId);
            return (
              <section key={s.peerId} className="share-org" data-testid="share-org">
                <div className="share-row">
                  <span className="share-name">Shared with <b>{s.org}</b></span>
                  <button type="button" className="link danger" data-testid="share-remove-org" disabled={busy !== undefined}
                    title={`Stop sharing this room with ${s.org}; its agents leave the room`}
                    onClick={() => void run(`org:${s.peerId}`, () => onUnshare(s.peerId))}>{busy === `org:${s.peerId}` ? "Removing…" : "Stop sharing"}</button>
                </div>
                {agents.length === 0 ? <p className="pop-hint" data-testid="share-no-agents">No agents from {s.org} yet. Its owner adds them.</p> : (
                  <ul className="share-agents">
                    {agents.map((m) => (
                      <li key={m.agentId} className="share-row" data-testid="share-agent">
                        <span className="share-name">{m.name}</span>
                        <button type="button" className="link danger" data-testid="share-remove-agent" disabled={busy !== undefined}
                          aria-label={`Remove ${m.name} (${m.org}) from this room`}
                          onClick={() => void run(`agent:${m.peerId}:${m.agentId}`, () => onRemoveAgent(m.peerId, m.agentId))}>{busy === `agent:${m.peerId}:${m.agentId}` ? "Removing…" : "Remove"}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
          {paired === undefined ? <p className="pop-hint" data-testid="share-loading">Loading your paired Orcies…</p> : notYet.length > 0 ? notYet.map((p) => (
            <button key={p.id} type="button" className="share-with" data-testid="share-with" disabled={busy !== undefined}
              onClick={() => void run(`share:${p.id}`, () => onShare(p.id))}>
              {busy === `share:${p.id}` ? "Sharing…" : <>Share with <b>{p.name}</b>{p.connected ? null : <span className="pop-hint"> (offline now)</span>}</>}
            </button>
          )) : sharedWith.length === 0 ? <p className="pop-hint" data-testid="share-none">Pair with another Orcie in Settings first.</p> : null}
          {error ? <p className="error" role="alert" data-testid="room-share-error">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
