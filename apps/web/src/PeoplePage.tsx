import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useFocusOnOpen } from "./focusOnOpen";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { InlineConfirm } from "./InlineConfirm";
import { copyText } from "./copyText";
import { ApiError, SignedOutError, type Api } from "./api";
import type { PersonView, SessionView } from "./contract";
import { ago, until } from "./relativeTime";
import { Invites } from "./Invites";
import { InviteLinks, roomsWord } from "./InviteLinks";
import type { GrantAgent } from "./GrantsPicker";
import { PASSWORD_TEXT } from "./Password";
import { forbiddenText, tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { sameWord } from "./sameWord";

type RoomOpt = { id: string; title: string };

function ResetLink({ url, onDone }: { url: string; onDone: () => void }) {
  const tr = useT();
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  // [automapal-orcie-fe-3] Lead #370: cleared first, so a second Copy is read out again; a failed copy puts focus in the link,
  // selected, as its message asks.
  const field = useRef<HTMLInputElement>(null);
  function copy() {
    setCopied("");
    copyText(url).then(() => setCopied("ok"), () => { field.current?.focus(); field.current?.select(); setCopied("fail"); });
  }
  return (
    <div className="link-made person-reset-made" data-testid="person-reset-made">
      <label><strong>{tr("people.reset.title")}</strong>
        <input ref={field} className="person-reset-url" data-testid="person-reset-url" type="text" readOnly value={url} spellCheck={false} autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
      </label>
      <p className="admin-sub" data-testid="person-reset-once">{tr("people.reset.once")}</p>
      <div className="req-options">
        <button type="button" className="primary" data-testid="person-reset-copy" onClick={copy}>{tr("common.copy")}</button>
        <button type="button" data-testid="person-reset-done" onClick={onDone}>{tr("people.done")}</button>
      </div>
      {/* Board #232 [automapal-orcie-fe-4]: the live region is there before its text, so "Copied" is read out. */}
      <p className={copied === "ok" ? "admin-ok" : copied ? "error" : undefined} role="status" data-testid="person-reset-copied">{copied ? tr(copied === "ok" ? "people.copied" : "people.copyFailed") : ""}</p>
    </div>
  );
}

/** What the owner sees of a member's own two-step (D78). Only for people who can sign in. */
const STATE_WORD: Readonly<Record<PersonView["state"], string>> = Object.defineProperties({} as Record<PersonView["state"], string>, {
  pending: { get: () => t("people.state.pending"), enumerable: true },
  approved: { get: () => t("people.state.approved"), enumerable: true },
  disabled: { get: () => t("people.state.disabled"), enumerable: true },
});

/** D3667 §4: the rooms a person is in. Q192 sends `rooms` with a room-owner flag; until then the room grants, none owned. */
type PersonRoom = { id: string; roomOwner: boolean };
export function personRooms(p: PersonView): PersonRoom[] {
  const r = (p as { rooms?: unknown }).rooms;
  if (Array.isArray(r)) return r.flatMap((x: unknown) => x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string" ? [{ id: (x as { id: string }).id, roomOwner: (x as { roomOwner?: unknown }).roomOwner === true }] : []);
  return (p.grants?.rooms ?? []).map((id) => ({ id, roomOwner: false }));
}

function refusalText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "owner_record") return t("people.err.ownerRecord");
    // D3667 §3 (Q195) [automapal-orcie-fe-4]: the first owner stays, and a space always keeps one owner.
    if (e.code === "first_owner") return t("people.err.firstOwner");
    if (e.code === "last_owner") return t("people.err.lastOwner");
    if (e.code === "not_found" || e.status === 404) return t("people.err.notFound");
    if (e.status === 403) return forbiddenText(e);
  }
  return tryAgainText(e);
}

/** D125: what a person manages, named from the agent list (an agent it can't name is counted, never shown by id). */
export function managesLine(ids: readonly string[], agents: readonly { id: string; name: string }[] | undefined): string {
  const names = ids.flatMap((id) => { const a = agents?.find((x) => x.id === id); return a ? [a.name] : []; });
  const shown = names.slice(0, 5), rest = ids.length - shown.length;
  if (shown.length === 0) return t("people.manages.unnamed", { count: ids.length });
  const list = shown.join(t("people.listSep"));
  return t("people.manages.named", { count: ids.length, names: rest > 0 ? t("people.manages.more", { names: list, count: rest }) : list });
}

/** D3667 §4 (Q195) [automapal-orcie-fe-4]: each person's name, role (owner or member), rooms count and last seen. Owners see the
 *  controls: Make owner / Make member and Remove from space, and Invite person (email or link) at the top. A person's own page
 *  (opened from the row) shows their role and rooms. No policy rows. `readOnly` is the members' list (no controls). */
export function PeoplePage({ api, onSignedOut, onBack, onOpenNeeds, rooms, agents, readOnly = false }: {
  api: Api; onSignedOut: () => void; onBack?: (() => void) | undefined; onOpenNeeds?: (() => void) | undefined;
  /** Kept for the caller; Q200 drops Roles & policies, which used them. */
  twoFactor?: boolean | undefined; onSetUpTwoFactor?: (() => void) | undefined; policyVersion?: number;
  rooms?: readonly RoomOpt[];
  /** Passed on to the invite forms. */
  agents?: readonly GrantAgent[] | undefined;
  /** A member's view: the list only. */
  readOnly?: boolean;
}) {
  const titleRef = useFocusOnOpen(); // #463: the title takes focus when the page opens
  const tr = useT();
  // [automapal-orcie-fe-3] Lead #370: each row's buttons are described by the row's name, so "Turn off" says whose it is.
  const rowId = useId();
  const [people, setPeople] = useState<readonly PersonView[] | undefined>(undefined);
  const [sessions, setSessions] = useState<readonly SessionView[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [reset, setReset] = useState<{ id: string; url: string } | undefined>(undefined);
  const [open, setOpen] = useState<string | undefined>(undefined);
  // Board #232 [automapal-orcie-fe-4]: a button that hides itself (Turn off, Cancel, Done) hands focus to the next
  // control in the same row instead of dropping it on the page.
  const focusAfter = useFocusAfter();
  const inRow = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "person-row", rowAttr: "id" });
  const inSession = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "session-row", rowAttr: "id" });

  const load = useCallback(async () => {
    try { const [p, s] = await Promise.all([api.people(), readOnly ? Promise.resolve([]) : api.sessions()]); setPeople(p); setSessions(s); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError(refusalText(e)); }
  }, [api, onSignedOut, readOnly]);
  useEffect(() => { void load(); }, [load]);

  // #334 [automapal-orcie-fe-2]: row buttons are aria-disabled, not disabled, while a change runs, and a confirm strip stays
  // open until it ends, so the button pressed keeps focus; the ref turns back a second press in the same tick.
  const going = useRef(false);
  const held = () => busy !== undefined || going.current;
  const off = busy !== undefined;
  // What the last change did, said in a live region that is always there (the buttons it came from often go).
  const [said, setSaid] = useState("");
  async function act(key: string, f: () => Promise<unknown>, ok: FocusTo, fail: FocusTo, done: string) {
    if (held()) return;
    going.current = true;
    setBusy(key); setError(undefined); setSaid("");
    try { await f(); await load(); setConfirming(undefined); setSaid(done); focusAfter(ok); }
    catch (e) { setConfirming(undefined); if (e instanceof SignedOutError) onSignedOut(); else { setError(refusalText(e)); focusAfter(fail); } }
    finally { going.current = false; setBusy(undefined); }
  }
  /** Cancel or Escape on a confirm strip: nothing while its change runs. */
  const unconfirm = (to: FocusTo) => () => { if (held()) return; setConfirming(undefined); focusAfter(to); };
  const ask = (key: string, to: FocusTo) => () => { if (held()) return; setConfirming(key); focusAfter(to); };
  /** After ending a sign-in, focus goes to the next one's End button, or the heading when it was the last. */
  function afterSession(id: string): FocusTo {
    const i = sessions.findIndex((s) => s.id === id);
    const next = sessions[i + 1] ?? sessions[i - 1];
    return next && next.id !== id ? inSession(next.id, "session-revoke") : { testid: "signins-title" };
  }
  // D109: a one-time reset link (24 h) the owner sends to a member who set a password. Shown once, only on that row.
  async function makeReset(id: string) {
    if (held()) return;
    going.current = true;
    setBusy(id); setError(undefined); setReset(undefined);
    try { setReset({ id, url: await api.createPasswordReset(id) }); focusAfter(inRow(id, "person-reset-url")); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setError(e instanceof ApiError && e.code === "no_password" ? PASSWORD_TEXT["no_password"] : refusalText(e)); focusAfter(inRow(id, "person-reset")); } }
    finally { going.current = false; setBusy(undefined); }
  }
  const nameOf = (id: string) => people?.find((p) => p.id === id)?.displayName ?? tr("people.someone");
  const roomName = (id: string) => rooms?.find((r) => r.id === id)?.title;
  const pending = (people ?? []).filter((p) => p.state === "pending" && !p.deniedUntil);
  // D3667 §3: the first owner can't be removed or made a member, nor can the last owner. You don't remove or turn off yourself here.
  const owners = (people ?? []).filter((p) => p.role === "owner");
  const self = sessions.find((s) => s.current)?.personId;
  const fixedOwner = (p: PersonView) => p.role === "owner" && (p.id === "owner" || owners.length <= 1);
  const isOwner = (p: PersonView) => p.role === "owner";
  // D115 (server rule first_owner_only): only the first owner manages another owner or makes one; a co-owner sees no such button.
  const manages = (p: PersonView) => !isOwner(p) || api.firstOwner;
  const d = (i: number) => `${rowId}-p${i}`;

  // D3667 §4: Make owner / Make member, two steps. The button keeps its test id either way, so focus comes back to it.
  const roleAction = (p: PersonView, i: number) => {
    if (p.state !== "approved" || p.id === self || fixedOwner(p) || !api.firstOwner) return null;
    const to = isOwner(p) ? "member" : "owner";
    return confirming === `role:${p.id}`
      ? <InlineConfirm ask={tr(to === "owner" ? "people.makeOwner.ask" : "people.makeMember.ask", { name: p.displayName })} cancelTestid="person-role-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-role-change"))}>
          <button type="button" className={to === "owner" ? "primary" : "danger"} data-testid="person-role-confirm" aria-disabled={off}
            onClick={() => void act(p.id, () => api.setSpaceRole(p.id, to), inRow(p.id, "person-role-change"), inRow(p.id, "person-role-change"), tr(to === "owner" ? "people.done.makeOwner" : "people.done.makeMember", { name: p.displayName }))}>
            {tr(to === "owner" ? "people.makeOwner" : "people.makeMember")}</button></InlineConfirm>
      : <button type="button" data-testid="person-role-change" data-to={to} aria-describedby={d(i)} aria-disabled={off} onClick={ask(`role:${p.id}`, inRow(p.id, "person-role-cancel"))}>{tr(to === "owner" ? "people.makeOwner" : "people.makeMember")}</button>;
  };
  // #1660 §5 [automapal-orcie-fe-2]: end every sign-in of one approved person (owner only, two steps); focus stays on the opener.
  const signOutAction = (p: PersonView, i: number) => p.state !== "approved" || p.id === "owner" || !manages(p) ? null : confirming === `signout:${p.id}`
    ? <InlineConfirm ask={tr("people.signout.ask", { name: p.displayName })} cancelTestid="person-signout-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-signout"))}>
        <button type="button" className="danger" data-testid="person-signout-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.signOutPerson(p.id), inRow(p.id, "person-signout"), inRow(p.id, "person-signout"), tr("people.done.signout", { name: p.displayName }))}>{tr("people.signout.confirm")}</button></InlineConfirm>
    : <button type="button" data-testid="person-signout" aria-describedby={d(i)} aria-disabled={off} onClick={ask(`signout:${p.id}`, inRow(p.id, "person-signout-cancel"))}>{tr("people.signout")}</button>;
  const onOffAction = (p: PersonView, i: number) => p.id === self || fixedOwner(p) || !manages(p) ? null : p.state === "disabled"
    ? <button type="button" data-testid="person-approve" aria-describedby={d(i)} aria-disabled={off} onClick={() => void act(p.id, () => api.setPersonState(p.id, "approved"), inRow(p.id, "person-disable"), inRow(p.id, "person-approve"), tr("people.done.on", { name: p.displayName }))}>{tr("people.on")}</button>
    : confirming === p.id
      ? <InlineConfirm ask={tr("people.off.ask", { name: p.displayName })} cancelTestid="person-disable-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-disable"))}>
          <button type="button" className="danger" data-testid="person-disable-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.setPersonState(p.id, "disabled"), inRow(p.id, "person-approve"), inRow(p.id, "person-disable"), tr("people.done.off", { name: p.displayName }))}>{tr("people.off")}</button></InlineConfirm>
      : <button type="button" data-testid="person-disable" aria-describedby={d(i)} aria-disabled={off} onClick={ask(p.id, inRow(p.id, "person-disable-cancel"))}>{tr("people.off")}</button>;
  // Q187 [automapal-orcie-fe-2]: remove a person for good; the confirm names them. The row goes, so focus goes to the page heading.
  const removeAction = (p: PersonView, i: number) => p.id === self || fixedOwner(p) || !manages(p) ? null : confirming === `remove:${p.id}`
    ? <InlineConfirm ask={tr("people.remove.ask", { name: p.displayName })} cancelTestid="person-remove-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-remove"))}>
        <button type="button" className="danger" data-testid="person-remove-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.removePerson(p.id), { testid: "people-title" }, inRow(p.id, "person-remove"), tr("people.done.remove", { name: p.displayName }))}>{tr("people.remove.confirm", { name: p.displayName })}</button></InlineConfirm>
    : <button type="button" className="danger" data-testid="person-remove" aria-describedby={d(i)} aria-disabled={off} onClick={ask(`remove:${p.id}`, inRow(p.id, "person-remove-cancel"))}>{tr("people.remove")}</button>;

  return (
    <section className="admin" data-testid="people-page" aria-label={tr("side.people")}>
      {/* #470 [automapal-orcie-fe-4]: Back sits beside the heading, not in it, so the heading's name is only its title. */}
      <div className="page-head">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}
        <h1 ref={titleRef} tabIndex={-1} data-testid="people-title">{tr("side.people")}</h1>
      </div>
      <p className="admin-sub page-lead">{tr(readOnly ? "people.leadMember" : "people.lead")}</p>
      {error ? <p className="error" role="alert" data-testid="people-error" id={`${rowId}-err`}>{error}</p> : null}
      <p className="sr-only" role="status" data-testid="people-status">{said}</p>
      {people === undefined ? <p>{tr("common.loading")}</p> : (
        <>
          {/* D3667 §4: Invite person sits at the top. */}
          {readOnly ? null : <>
            <Invites api={api} rooms={rooms ?? []} onSignedOut={onSignedOut} agents={agents} />
            <InviteLinks api={api} rooms={rooms ?? []} onSignedOut={onSignedOut} agents={agents} />
          </>}
          {!readOnly && pending.length > 0 ? <p className="admin-note" data-testid="people-pending-note">{tr("people.pending", { count: pending.length })}</p> : null}
          <ul className="admin-list" data-testid="people-list">
            {people.map((p, i) => {
              const pr = personRooms(p);
              const role = tr(isOwner(p) ? "people.role.owner" : "people.role.member");
              const panelId = `${rowId}-panel${i}`;
              return (
              <li key={p.id} className="admin-row" data-testid="person-row" data-id={p.id} data-state={p.state} data-role={isOwner(p) ? "owner" : "member"}>
                <div className="admin-main">
                  <span className="admin-name"><span id={d(i)}>{p.displayName}</span>{sameWord(p.displayName, role) ? null : <span className="admin-tag" data-testid="person-role">{role}</span>}</span>
                  <span className="admin-sub">{p.email || tr("people.localOnly")} · {p.state === "pending" && p.deniedUntil ? <span data-testid="person-denied">{tr("people.denied", { when: until(p.deniedUntil) })}</span> : STATE_WORD[p.state]}
                    {" · "}<span data-testid="person-rooms">{roomsWord(pr.length)}</span>
                    {" · "}<span data-testid="person-seen">{p.lastSeenAt ? tr("people.seen", { when: ago(p.lastSeenAt) }) : tr("people.neverSeen")}</span></span>
                  {!isOwner(p) && p.manages && p.manages.agents.length > 0 ? <span className="admin-sub" data-testid="person-manages">{managesLine(p.manages.agents, agents)}</span> : null}
                  {/* #1632 slice 4 [automapal-orcie-frontend] (d1632 §3): a role set by hand is left alone by the sign-in group maps. */}
                  {!readOnly && !isOwner(p) && p.roleByHand === true ? <span className="admin-sub" data-testid="person-role-by-hand">{tr("people.roleByHand")}</span> : null}
                </div>
                <div className="admin-actions">
                  <button type="button" data-testid="person-open" aria-expanded={open === p.id} aria-controls={panelId} aria-describedby={d(i)} onClick={() => setOpen((o) => (o === p.id ? undefined : p.id))}>{tr("people.open")}</button>
                  {readOnly ? null : <>
                    {p.state === "pending" && !p.deniedUntil && onOpenNeeds ? <button type="button" data-testid="person-answer" aria-describedby={d(i)} onClick={onOpenNeeds}>{tr("people.answer")}</button> : null}
                    {roleAction(p, i)}
                    {!isOwner(p) && p.roleByHand === true ? <button type="button" data-testid="person-role-to-groups" aria-describedby={d(i)} aria-disabled={off}
                      onClick={() => void act(p.id, () => api.clearRoleByHand(p.id), inRow(p.id, "person-open"), inRow(p.id, "person-role-to-groups"), tr("people.done.toGroups", { name: p.displayName }))}>{tr("people.toGroups")}</button> : null}
                    {!isOwner(p) && p.state !== "pending" && p.email && !p.googleLinked ? <button type="button" data-testid="person-reset" aria-describedby={d(i)} aria-disabled={off} onClick={() => void makeReset(p.id)}>{tr("people.reset.title")}</button> : null}
                    {/* D115: a co-owner's authenticator; the server lets only the first owner clear it. */}
                    {isOwner(p) && p.id !== "owner" && api.firstOwner ? (confirming === `2fa:${p.id}`
                      ? <InlineConfirm ask={tr("people.2fa.ask", { name: p.displayName })} cancelTestid="person-2fa-reset-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-2fa-reset"))}>
                          <button type="button" className="danger" data-testid="person-2fa-reset-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.resetOwnerTwoFactor(p.id), inRow(p.id, "person-2fa-reset"), inRow(p.id, "person-2fa-reset"), tr("people.done.2fa", { name: p.displayName }))}>{tr("people.2fa.clear")}</button></InlineConfirm>
                      : <button type="button" data-testid="person-2fa-reset" aria-describedby={d(i)} aria-disabled={off} onClick={ask(`2fa:${p.id}`, inRow(p.id, "person-2fa-reset-cancel"))}>{tr("people.2fa.reset")}</button>) : null}
                    {p.id === self ? null : signOutAction(p, i)}
                    {onOffAction(p, i)}
                    {removeAction(p, i)}
                  </>}
                </div>
                {open === p.id ? (
                  <div className="person-panel" id={panelId} data-testid="person-panel">
                    <p data-testid="person-panel-role">{tr("people.panel.role", { role })}</p>
                    {pr.length === 0 ? <p className="admin-sub" data-testid="person-panel-norooms">{tr("people.panel.noRooms")}</p> : (
                      <ul className="person-rooms" aria-label={tr("people.panel.rooms")}>
                        {pr.map((r) => (
                          <li key={r.id} data-testid="person-panel-room" data-id={r.id}>{roomName(r.id) ?? tr("people.panel.unknownRoom")}
                            {r.roomOwner ? <span className="admin-tag" data-testid="person-room-owner">{tr("people.roomOwner")}</span> : null}</li>
                        ))}
                      </ul>
                    )}
                    <p className="admin-sub" data-testid="person-panel-sentence">{tr("people.role.sentence")}</p>
                  </div>
                ) : null}
                {reset?.id === p.id ? <ResetLink url={reset.url} onDone={() => { setReset(undefined); focusAfter(inRow(p.id, "person-reset")); }} /> : null}
              </li>
              );
            })}
          </ul>
          {readOnly ? null : <>
          <h2 tabIndex={-1} data-testid="signins-title">{tr("people.signins")}</h2>
          <p className="admin-sub page-lead">{tr("people.signins.lead")}</p>
          <ul className="admin-list">
            {sessions.map((s, i) => (
              <li key={s.id} className="admin-row" data-testid="session-row" data-id={s.id}>
                <div className="admin-main">
                  <span className="admin-name" id={`${rowId}-s${i}`}>{nameOf(s.personId)}{s.current ? <span className="admin-tag">{tr("people.thisBrowser")}</span> : null}</span>
                  <span className="admin-sub">{tr("people.session.line", { created: ago(s.createdAt), used: ago(s.lastUsedAt) })}{s.secondFactorPassed ? ` · ${tr("people.session.2fa")}` : ""}</span>
                </div>
                <div className="admin-actions">
                  {confirming === s.id
                    ? <InlineConfirm ask={tr(s.current ? "people.session.endSelf" : "people.session.endAsk")} cancelTestid="session-revoke-cancel" busy={off} onCancel={unconfirm(inSession(s.id, "session-revoke"))}>
                        <button type="button" className="danger" data-testid="session-revoke-confirm" aria-disabled={off} onClick={() => void act(s.id, () => api.revokeSession(s.id), afterSession(s.id), inSession(s.id, "session-revoke"), tr("people.done.ended", { name: nameOf(s.personId) }))}>{tr("people.session.end")}</button></InlineConfirm>
                    : <button type="button" data-testid="session-revoke" aria-describedby={`${rowId}-s${i}`} aria-disabled={off} onClick={ask(s.id, inSession(s.id, "session-revoke-cancel"))}>{tr("people.session.endButton")}</button>}
                </div>
              </li>
            ))}
          </ul>
          </>}
        </>
      )}
    </section>
  );
}
