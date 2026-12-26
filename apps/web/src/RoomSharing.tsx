import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, type InviteOrcieState } from "./api";
import { StatusDot } from "./Avatar";
import { roomErrorText, usePopover } from "./RoomControls";
import { notShareableText } from "./NoSharedRooms";
import { remoteActivityText, uiStatus } from "./status";
import { t, useT, type TKey } from "./i18n";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { rich } from "./i18n/rich";

/** The contract's 409 codes (room-views.ts), in words; anything else falls back to the room wording. */
const SHARE_REFUSAL: Readonly<Record<string, TKey>> = {
  already_shared: "room.share.alreadyShared",
  limit: "room.share.limit",
  archived: "room.share.archived",
  peer_unreachable: "room.share.unreachable",
  // C4 r2, invite by identifier: nothing was sent in any of these.
  not_paired: "room.invite.err.notPaired",
  name_changed: "room.invite.err.nameChanged",
  name_unchecked: "room.invite.err.nameUnchecked",
};
// D119: the server names the agent, but its words are never shown; the generic line says what to do.
const shareErrorText = (e: unknown, blocked?: string) => notShareableText(e, blocked, "share") ?? ((e instanceof ApiError && e.code === "bad_identifier" && t("room.invite.err.bad")) || (e instanceof ApiError && e.status === 409 && e.code && SHARE_REFUSAL[e.code] && t(SHARE_REFUSAL[e.code]!)) || roomErrorText(e));

/** An Orcie this room is shared with, and its agents in the room (C4, owner view only). */
export interface SharedOrg { readonly peerId: string; readonly org: string }
/** C3 #359: a remote agent's live state in the shared room (ephemeral, never its work); absent reads as idle. */
export type RemoteState = "idle" | "working" | "browsing";
export interface RemoteMember {
  readonly peerId: string; readonly agentId: string; readonly name: string; readonly org: string;
  /** Live state; absent (or expired on the server) reads as idle. */
  readonly state?: RemoteState;
  /** The activity row's tool label only (never arguments or output), with working or browsing. */
  readonly tool?: string;
}
export interface PairedOrcie { readonly id: string; readonly name: string; readonly connected: boolean }
/** C4 r2: our invite to an Orcie we are not paired with yet, waiting in the host's room view until the pairing accepts. */
export interface PendingInvite { readonly identifier: string; readonly name: string; readonly since: string }

const remoteState = (v: unknown): RemoteState | undefined => (v === "working" || v === "browsing" || v === "idle" ? v : undefined);
// The contract's tool-label alphabet (room-views.ts / c4-rooms.md §2): letters, digits, _ . -, at most 40 characters.
const TOOL_LABEL = /^[A-Za-z0-9_.-]{1,40}$/;

/**
 * C3 #359: overlay the live `room.activity` state (`byAgent`: agentId → state/tool, from the owner's stream) on the remote
 * members last fetched with the room view. The live state replaces both the state and the tool label (idle carries no tool).
 */
export function withRemoteActivity(members: readonly RemoteMember[], byAgent: Readonly<Record<string, { readonly state: RemoteState; readonly tool?: string }>> | undefined): RemoteMember[] {
  if (!byAgent) return [...members];
  return members.map((m) => {
    const live = byAgent[m.agentId];
    if (!live) return m;
    const { tool: _old, ...rest } = m;
    const tool = live.state !== "idle" && live.tool && TOOL_LABEL.test(live.tool) ? live.tool : undefined;
    return { ...rest, state: live.state, ...(tool ? { tool } : {}) };
  });
}

/** Reads the owner-only C4 fields of a room view; anything malformed is dropped. */
export function sharingOf(c: unknown): { sharedWith: SharedOrg[]; remoteMembers: RemoteMember[]; invitesPending: PendingInvite[] } {
  const o = (c ?? {}) as { sharedWith?: unknown; remoteMembers?: unknown; invitesPending?: unknown };
  const str = (v: unknown, max = 80): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
  const sharedWith = (Array.isArray(o.sharedWith) ? o.sharedWith : []).filter((s): s is SharedOrg =>
    !!s && typeof s === "object" && str((s as SharedOrg).peerId) && str((s as SharedOrg).org));
  const remoteMembers = (Array.isArray(o.remoteMembers) ? o.remoteMembers : []).flatMap((m): RemoteMember[] => {
    if (!m || typeof m !== "object") return [];
    const r = m as Record<string, unknown>;
    if (!str(r["peerId"]) || !str(r["agentId"]) || !str(r["name"]) || !str(r["org"])) return [];
    const state = remoteState(r["state"]);
    // A tool label travels only with a busy state (never with idle), and only in the contract's alphabet.
    const tool = (state === "working" || state === "browsing") && typeof r["tool"] === "string" && TOOL_LABEL.test(r["tool"]) ? r["tool"] : undefined;
    return [{ peerId: r["peerId"], agentId: r["agentId"], name: r["name"], org: r["org"], ...(state ? { state } : {}), ...(tool ? { tool } : {}) }];
  });
  const invitesPending = (Array.isArray(o.invitesPending) ? o.invitesPending : []).flatMap((p): PendingInvite[] => {
    if (!p || typeof p !== "object") return [];
    const r = p as Record<string, unknown>;
    const identifier = r["identifier"], name = r["name"], since = r["since"];
    if (!str(identifier) || !str(name) || typeof since !== "string" || since.length > 40 || !Number.isFinite(Date.parse(since))) return [];
    return [{ identifier, name, since }];
  });
  return { sharedWith, remoteMembers, invitesPending };
}

/**
 * Owner control in a room header (C4 release 1): share the room with a paired Orcie, and take that Orcie or one of its agents
 * out again. The other side adds its own agents; this side never picks them.
 */
export function RoomSharing({ loadPaired, sharedWith, remoteMembers, invitesPending = [], onShare, onInvite, onUnshare, onRemoveAgent, notShareable }: {
  /** C4 r2: invite another Orcie by its identifier (POST …/orcies). An unpaired Orcie starts pairing (`pairing`); absent: the form is not shown. */
  onInvite?: ((identifier: string) => Promise<InviteOrcieState | void>) | undefined;
  /** D119: the name of an agent in this room set to "Don't add to shared rooms", for the refusal's words. */
  notShareable?: string | undefined;
  /** The active pairings, fetched each time the panel opens. */
  loadPaired: () => Promise<readonly PairedOrcie[]>; sharedWith: readonly SharedOrg[]; remoteMembers: readonly RemoteMember[];
  /** C4 r2: unpaired invites from the host room view (server-driven, absent from older servers). */
  invitesPending?: readonly PendingInvite[] | undefined;
  onShare: (peerId: string) => Promise<void>; onUnshare: (peerId: string) => Promise<void>;
  onRemoveAgent: (peerId: string, agentId: string) => Promise<void>;
}) {
  const tr = useT();
  const pop = usePopover();
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [asking, setAsking] = useState<string | undefined>(undefined);
  const [error, setError] = useState<{ readonly text: string; readonly from: string } | undefined>(undefined);
  // #388 [automapal-orcie-fe-3]: what the last share, removal or invite did, read from a live region that stays in the page.
  const [done, setDone] = useState("");
  const ids = useId();
  const errorId = `${ids}-error`;
  /** #388: the refusal describes the control that was pressed (`from` is that control's run key). */
  const whyFor = (key: string) => (error?.from === key ? errorId : undefined);
  const [identifier, setIdentifier] = useState("");
  const [sent, setSent] = useState<{ readonly identifier: string; readonly state: InviteOrcieState } | undefined>(undefined);
  const [paired, setPaired] = useState<readonly PairedOrcie[] | undefined>(undefined);
  const pendingIds = new Set(invitesPending.map((p) => p.identifier));
  useEffect(() => {
    if (!pop.open) return;
    let live = true;
    setPaired(undefined);
    loadPaired().then((p) => { if (live) setPaired(p); }, (e: unknown) => { if (live) { setPaired([]); setError({ text: roomErrorText(e), from: "load" }); } });
    return () => { live = false; };
  }, [pop.open, loadPaired]);
  // Once the room view lists a pairing request, that row is the source of truth; drop the local confirmation so it can't linger after the invite goes out.
  useEffect(() => {
    if (sent?.state === "pairing" && invitesPending.some((p) => p.identifier === sent.identifier)) setSent(undefined);
  }, [sent, invitesPending]);
  const shared = new Set(sharedWith.map((s) => s.peerId));
  const notYet = (paired ?? []).filter((p) => !shared.has(p.id));
  // #198 [automapal-orcie-fe-4]: every button is disabled while one runs and the one pressed often goes away, so focus fell to the
  // page after each action. `ok` is where it goes after success, `bad` after a refusal (by default the control pressed).
  const focusAfter = useFocusAfter(pop.box);
  const inOrg = (peerId: string, testid: string): FocusTo => ({ testid, row: peerId, rowTestid: "share-org", rowAttr: "id" });
  // #388 [automapal-orcie-fe-3]: busy buttons are aria-disabled (not disabled), so the one pressed keeps focus; the ref ignores
  // a second press before the busy re-render. `said` is the status line read after success.
  const running = useRef(false);
  async function run(key: string, f: () => Promise<void>, ok: FocusTo, bad: FocusTo, said?: string) {
    if (running.current) return;
    running.current = true;
    setBusy(key); setError(undefined); setDone("");
    try { await f(); focusAfter(ok); if (said) setDone(said); } catch (e) { focusAfter(bad); setError({ text: shareErrorText(e, notShareable), from: key }); } finally { running.current = false; setBusy(undefined); }
  }
  const isBusy = busy !== undefined;
  /** After removing an agent: the next agent's Remove, else the one before, else that org's Stop sharing. */
  const afterAgent = (m: RemoteMember): FocusTo => {
    const rest = remoteMembers.filter((x) => x.peerId === m.peerId);
    const i = rest.findIndex((x) => x.agentId === m.agentId);
    const near = rest[i + 1] ?? rest[i - 1];
    return near ? { testid: "share-remove-agent", row: `${near.peerId} ${near.agentId}`, rowTestid: "share-agent", rowAttr: "key" } : inOrg(m.peerId, "share-remove-org");
  };
  async function invite(e: FormEvent) {
    e.preventDefault();
    const id = identifier.trim();
    if (!id || !onInvite || running.current) return;
    setSent(undefined);
    await run("invite", async () => {
      const state = await onInvite(id);
      setSent({ identifier: id, state: state === "pairing" ? "pairing" : "sent" });
      setIdentifier("");
    }, { testid: "share-invite-identifier" }, { testid: "share-invite-send" });
  }
  // #209 [automapal-orcie-frontend]: Escape in the "Remove <org>?" question answers it (Cancel) and puts focus back on that org's
  // Stop sharing; only a second Escape closes the dialog. The popover's own Escape listens on document, so stopping here keeps it open.
  const cancelAsk = (peerId: string) => { if (running.current) return; focusAfter(inOrg(peerId, "share-remove-org")); setAsking(undefined); };
  const askKey = (peerId: string) => (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation(); e.nativeEvent.stopImmediatePropagation();
    cancelAsk(peerId); // #388: while Remove runs, Escape does nothing (it used to fall through and close the whole dialog)
  };
  // #388 [automapal-orcie-fe-3]: Escape while a share or removal runs keeps the dialog open, so focus and the result aren't lost.
  const popKey = (e: KeyboardEvent) => { if (e.key === "Escape" && running.current) e.preventDefault(); };
  const inviteError = error?.from === "invite";
  return (
    <div className="hdr-pop" ref={pop.box}>
      <button type="button" className="hdr-btn" data-testid="room-share" title={tr("room.share.title")}
        aria-label={sharedWith.length > 0 ? tr("room.share.buttonCount", { count: sharedWith.length }) : tr("room.share.button")}
        aria-expanded={pop.open} onClick={() => { setError(undefined); pop.setOpen((o) => !o); }}>
        <svg className="hdr-icon" aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2v8M5 5l3-3 3 3M3 9v4h10V9" />
        </svg>
        <span aria-hidden="true" className="hdr-word">{tr("room.share.button")}</span>{sharedWith.length > 0 ? <span aria-hidden="true" className="share-n"> ({sharedWith.length})</span> : null}
      </button>
      {pop.open ? (
        <div className="pop room-share-pop" role="dialog" aria-label={tr("room.share.dialog")} data-testid="room-share-menu" onKeyDown={popKey}>
          <p className="pop-hint">{tr("room.share.hint")}</p>
          {sharedWith.map((s) => {
            const agents = remoteMembers.filter((m) => m.peerId === s.peerId);
            return (
              <section key={s.peerId} className="share-org" data-testid="share-org" data-id={s.peerId}>
                <div className="share-row">
                  <span className="share-name">{rich(tr("room.share.sharedWith"), { org: <b>{s.org}</b> })}</span>
                  {asking !== s.peerId ? (
                    <button type="button" className="link danger" data-testid="share-remove-org" aria-disabled={isBusy}
                      title={tr("room.share.stopTitle", { org: s.org })} aria-label={tr("room.share.stopOrg", { org: s.org })}
                      onClick={() => { if (running.current) return; setError(undefined); setDone(""); setAsking(s.peerId); }}>{tr("room.share.stop")}</button>
                  ) : null}
                </div>
                {asking === s.peerId ? (
                  <div className="provider-confirm" role="alertdialog" aria-label={tr("room.share.removeAsk", { org: s.org })} aria-describedby={`${ids}-warn`} data-testid="share-remove-ask" onKeyDown={askKey(s.peerId)}>
                    <p><strong>{tr("room.share.removeAsk", { org: s.org })}</strong> <span id={`${ids}-warn`}>{tr("room.share.removeWarn", { org: s.org })}</span></p>
                    <div className="row">
                      <button type="button" data-testid="share-remove-cancel" autoFocus aria-disabled={isBusy} onClick={() => cancelAsk(s.peerId)}>{tr("room.share.cancel")}</button>
                      <button type="button" className="danger" data-testid="share-remove-confirm" aria-disabled={isBusy}
                        aria-describedby={whyFor(`org:${s.peerId}`)}
                        onClick={() => void run(`org:${s.peerId}`, async () => { await onUnshare(s.peerId); setAsking(undefined); },
                          { testid: "room-share" }, inOrg(s.peerId, "share-remove-confirm"), tr("room.share.removedOrg", { org: s.org }))}>{tr(busy === `org:${s.peerId}` ? "room.share.removing" : "room.share.removeOrg", { org: s.org })}</button>
                    </div>
                  </div>
                ) : null}
                {agents.length === 0 ? <p className="pop-hint" data-testid="share-no-agents">{tr("room.share.noAgents", { org: s.org })}</p> : (
                  <ul className="share-agents" aria-label={tr("room.share.agentsList", { org: s.org })}>
                    {agents.map((m) => (
                      <li key={m.agentId} className="share-row" data-testid="share-agent" data-key={`${m.peerId} ${m.agentId}`} data-state={m.state ?? "idle"}>
                        <StatusDot status={uiStatus(m.state ?? "idle")} />
                        <span className="share-name">{m.name}</span>
                        {remoteActivityText(m.state, m.tool) ? <span className="share-tool" data-testid="share-agent-activity">{remoteActivityText(m.state, m.tool)}</span> : null}
                        <button type="button" className="link danger" data-testid="share-remove-agent" aria-disabled={isBusy}
                          aria-label={tr("room.share.removeAgent", { name: m.name, org: m.org })} aria-describedby={whyFor(`agent:${m.peerId}:${m.agentId}`)}
                          onClick={() => void run(`agent:${m.peerId}:${m.agentId}`, () => onRemoveAgent(m.peerId, m.agentId),
                            afterAgent(m), { testid: "share-remove-agent", row: `${m.peerId} ${m.agentId}`, rowTestid: "share-agent", rowAttr: "key" },
                            tr("room.share.removedAgent", { name: m.name, org: m.org }))}>{tr(busy === `agent:${m.peerId}:${m.agentId}` ? "room.share.removing" : "room.share.remove")}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
          {paired === undefined ? <p className="pop-hint" role="status" data-testid="share-loading">{tr("room.share.loading")}</p> : notYet.length > 0 ? notYet.map((p) => (
            <button key={p.id} type="button" className="share-with" data-testid="share-with" data-id={p.id} aria-disabled={isBusy}
              aria-describedby={whyFor(`share:${p.id}`)}
              onClick={() => void run(`share:${p.id}`, () => onShare(p.id),
                inOrg(p.id, "share-remove-org"), { testid: "share-with", row: p.id, rowTestid: "share-with", rowAttr: "id" }, tr("room.share.sharedNow", { org: p.name }))}>
              {busy === `share:${p.id}` ? tr("room.share.sharing") : <>{rich(tr("room.share.with"), { name: <b>{p.name}</b> })}{p.connected ? null : <span className="pop-hint">{tr("room.share.offline")}</span>}</>}
            </button>
          )) : sharedWith.length === 0 && invitesPending.length === 0 ? <p className="pop-hint" data-testid="share-none">{tr("room.share.none")}</p> : null}
          {invitesPending.length > 0 ? (
            <ul className="share-pending" aria-label={tr("room.share.pendingList")}>
              {invitesPending.map((p) => (
                <li key={p.identifier} className="pop-hint" data-testid="share-invite-pending" data-identifier={p.identifier} data-since={p.since}>
                  {tr("room.invite.pairing", { identifier: p.identifier })}
                </li>
              ))}
            </ul>
          ) : null}
          {onInvite ? (
            <form className="share-invite" data-testid="share-invite" onSubmit={(e) => void invite(e)}>
              <label htmlFor="share-invite-identifier">{tr("room.invite.label")}</label>
              <div className="share-invite-row">
                <input id="share-invite-identifier" data-testid="share-invite-identifier" value={identifier} readOnly={busy === "invite"} autoComplete="off" autoCapitalize="none" spellCheck={false}
                  placeholder={tr("room.invite.placeholder")} aria-invalid={inviteError || undefined} aria-describedby={inviteError ? errorId : undefined} onChange={(e) => { setIdentifier(e.target.value); setSent(undefined); }} />
                <button type="submit" data-testid="share-invite-send" aria-disabled={isBusy} disabled={!isBusy && identifier.trim() === ""} aria-describedby={whyFor("invite")}>{busy === "invite" ? tr("room.invite.sending") : tr("room.invite.send")}</button>
              </div>
              {/* #209: the live region stays in the page so a screen reader hears the line when it is filled in, not only when it appears. */}
              <div role="status">
                {sent && !(sent.state === "pairing" && pendingIds.has(sent.identifier)) ? <p className="pop-hint share-invite-sent" data-testid="share-invite-sent" data-state={sent.state}>
                  {tr(sent.state === "pairing" ? "room.invite.pairing" : "room.invite.sent", { identifier: sent.identifier })}
                </p> : null}
              </div>
            </form>
          ) : null}
          <p className="sr-only" role="status" data-testid="share-status">{done}</p>
          {error ? <p className="error" role="alert" id={errorId} data-testid="room-share-error">{error.text}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
