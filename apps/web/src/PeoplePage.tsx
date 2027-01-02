import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useFocusOnOpen } from "./focusOnOpen";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { InlineConfirm } from "./InlineConfirm";
import { copyText } from "./copyText";
import { ApiError, DM_CAP_DEFAULT, DM_CAP_MAX, SignedOutError, dmCapOf, ownerScopeOf, type Api } from "./api";
import { ownerScopeLine } from "./ownerScopeText";
import type { PersonView, SessionView } from "./contract";
import { ago, until } from "./relativeTime";
import { Invites } from "./Invites";
import { InviteLinks } from "./InviteLinks";
import { RolesPoliciesSection } from "./RolesPoliciesSection";
import { PersonAccess } from "./PersonAccess";
import { GrantsPicker, useGrants, type GrantAgent } from "./GrantsPicker";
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

/** "#General, #Design · can post". Names come from the room list; an id no longer in it is left out. */
export function scopeLine(p: PersonView, rooms: readonly RoomOpt[]): string {
  const g = p.grants ?? { rooms: [], agents: [] };
  const rn = g.rooms.map((id) => rooms.find((r) => r.id === id)?.title).filter((t): t is string => !!t);
  return [rn.length ? rn.join(t("people.listSep")) : t("people.scope.noRooms"), t(p.role === "viewer" || !p.canSend ? "people.scope.readOnly" : "people.scope.canPost")].join(" · ");
}
function EditAccess({ p, api, rooms, agents, onDone, onCancel, onError, errorId }: { /** #251 [automapal-orcie-fe]: the page's failed-save message, while it shows. */ errorId?: string | undefined; p: PersonView; api: Api; rooms: readonly RoomOpt[]; agents?: readonly GrantAgent[] | undefined; onDone: () => void; onCancel: () => void; onError: (e: unknown) => void }) {
  const tr = useT();
  const grants = useGrants("viewer", { choice: p.role === "member" && p.canSend ? "member" : "viewer", rooms: p.grants?.rooms ?? [], agents: p.grants?.agents ?? [] }, { agents: agents !== undefined });
  const [saving, setSaving] = useState(false);
  // #334 [automapal-orcie-fe-2]: Save and Cancel are aria-disabled while saving, so Save keeps focus; the ref turns back a second
  // press in the same tick, and Escape (which cancels) checks it too.
  const going = useRef(false);
  const held = () => saving || going.current;
  function cancel() { if (!held()) onCancel(); }
  function onKey(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    cancel();
  }
  // D116: the member's turns a day with agents. Empty means the default; shown once an agent is ticked.
  const capNow = dmCapOf(p);
  const [cap, setCap] = useState(capNow === undefined ? "" : String(capNow));
  const capN = cap.trim() === "" ? null : Number(cap.trim());
  const capBad = capN !== null && (!Number.isInteger(capN) || capN < 1 || capN > DM_CAP_MAX);
  const showCap = agents !== undefined && grants.state.agents.size > 0 && grants.state.choice !== "owner";
  // [automapal-orcie-fe-3] Lead #370: the field is named by its label text only; the note (or why the number is refused) describes it.
  const capId = useId();
  async function save() {
    if (held() || (showCap && capBad)) return;
    going.current = true;
    setSaving(true);
    try {
      const b = grants.body();
      // A member who can read but not post stays a member when the owner leaves them read only.
      await api.setAccess(p.id, { role: b.role === "member" || p.role === "member" ? "member" : "viewer", canSend: b.canSend === true, rooms: b.rooms ?? [], ...(b.agents ? { agents: b.agents } : {}) });
      if (showCap && capN !== (capNow ?? null)) await api.setDmCap(p.id, capN);
      onDone();
    } catch (e) { onError(e); } finally { going.current = false; setSaving(false); }
  }
  return (
    <div className="access-picker" data-testid="edit-access-form" onKeyDown={onKey}>
      {p.role === "owner" ? <p className="req-meta warn" data-testid="edit-access-demote-note">{tr("people.edit.demoteNote", { name: p.displayName })}</p> : null}
      <GrantsPicker name={`edit-${p.id}`} rooms={rooms} state={grants.state} onChange={grants.set} agents={agents} errorId={errorId} />
      {showCap ? (
        <label className="access-cap"><span id={`${capId}-label`}>{tr("people.edit.cap")}</span>
          <input type="number" aria-labelledby={`${capId}-label`} aria-describedby={`${capId}-note`} inputMode="numeric" min={1} max={DM_CAP_MAX} step={1} data-testid="edit-access-dm-cap" value={cap} placeholder={String(DM_CAP_DEFAULT)}
            aria-invalid={capBad} onChange={(e) => setCap(e.target.value)} />
          <span className="hint" id={`${capId}-note`} data-testid="edit-access-dm-cap-note">{capBad ? tr("people.edit.capBad", { max: DM_CAP_MAX, def: DM_CAP_DEFAULT })
            : tr("people.edit.capNote", { def: DM_CAP_DEFAULT })}</span>
        </label>
      ) : null}
      <div className="req-options">
        <button type="button" className="primary" data-testid="edit-access-save" aria-describedby={errorId} disabled={showCap && capBad} aria-disabled={saving} onClick={() => void save()}>{tr("people.save")}</button>
        <button type="button" data-testid="edit-access-cancel" aria-disabled={saving} onClick={cancel}>{tr("common.cancel")}</button>
      </div>
    </div>
  );
}

/** What the owner sees of a member's own two-step (D78). Only for people who can sign in. */
const STATE_WORD: Readonly<Record<PersonView["state"], string>> = Object.defineProperties({} as Record<PersonView["state"], string>, {
  pending: { get: () => t("people.state.pending"), enumerable: true },
  approved: { get: () => t("people.state.approved"), enumerable: true },
  disabled: { get: () => t("people.state.disabled"), enumerable: true },
});

function refusalText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "owner_record") return t("people.err.ownerRecord");
    if (e.code === "bad_cap") return t("people.err.badCap", { max: DM_CAP_MAX });
    if (e.code === "not_found" || e.status === 404) return t("people.err.notFound");
    if (e.status === 403) return forbiddenText(e);
  }
  return tryAgainText(e);
}

/** Owner only (spec 04 section 1): approve or turn off people, and see and end sign-ins. */
/** D125: what a person manages, named from the agent list (an agent it can't name is counted, never shown by id). */
export function managesLine(ids: readonly string[], agents: readonly { id: string; name: string }[] | undefined): string {
  const names = ids.flatMap((id) => { const a = agents?.find((x) => x.id === id); return a ? [a.name] : []; });
  const shown = names.slice(0, 5), rest = ids.length - shown.length;
  if (shown.length === 0) return t("people.manages.unnamed", { count: ids.length });
  const list = shown.join(t("people.listSep"));
  return t("people.manages.named", { count: ids.length, names: rest > 0 ? t("people.manages.more", { names: list, count: rest }) : list });
}

export function PeoplePage({ api, onSignedOut, onBack, onOpenNeeds, rooms, agents, twoFactor, onSetUpTwoFactor, policyVersion }: { api: Api; onSignedOut: () => void; onBack?: (() => void) | undefined; onOpenNeeds?: (() => void) | undefined; /** #1775 follow-up: false, no second step set up, so Roles & policies says so without a refused call. */ twoFactor?: boolean | undefined; /** #1672 slice 5: opens two-step setup from Roles & policies. */ onSetUpTwoFactor?: (() => void) | undefined; rooms?: readonly RoomOpt[]; /** D116: agents a member may be let DM (workers, not HR). */ agents?: readonly GrantAgent[] | undefined; /** #1672 slice 5: bumped on policy.changed. */ policyVersion?: number }) {
  const titleRef = useFocusOnOpen(); // #463: the title takes focus when the page opens
  const tr = useT();
  // [automapal-orcie-fe-3] Lead #370: each row's buttons are described by the row's name, so "Turn off" says whose it is.
  const rowId = useId();
  const [people, setPeople] = useState<readonly PersonView[] | undefined>(undefined);
  const [sessions, setSessions] = useState<readonly SessionView[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const [reset, setReset] = useState<{ id: string; url: string } | undefined>(undefined);
  const [accessOpen, setAccessOpen] = useState<string | undefined>(undefined); // #1672 slice 5 [automapal-orcie-fe-2]: Person → Access
  // Board #232 [automapal-orcie-fe-4]: a button that hides itself (Turn off, Cancel, Save, Done) hands focus to the next
  // control in the same row instead of dropping it on the page.
  const focusAfter = useFocusAfter();
  const inRow = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "person-row", rowAttr: "id" });
  const inSession = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "session-row", rowAttr: "id" });

  const load = useCallback(async () => {
    try { const [p, s] = await Promise.all([api.people(), api.sessions()]); setPeople(p); setSessions(s); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError(refusalText(e)); }
  }, [api, onSignedOut]);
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
  function openEdit(p: PersonView) {
    if (held()) return;
    setEditing(p.id); setSaved(undefined); setError(undefined);
    focusAfter(inRow(p.id, `access-role-${p.role === "member" && p.canSend ? "member" : "viewer"}`));
  }
  // Saving always leaves a member (a co-owner is demoted), so after Save focus goes to Edit access; Cancel goes back to the opener.
  const opener = (p: PersonView) => p.role === "owner" ? "person-demote" : "person-edit-access";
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
  const pending = (people ?? []).filter((p) => p.state === "pending" && !p.deniedUntil);
  // #1660 §5 [automapal-orcie-fe-2]: end every sign-in of one approved person (owner only, two steps); focus stays on the opener.
  const signOutAction = (p: PersonView, i: number) => p.state !== "approved" ? null : confirming === `signout:${p.id}`
    ? <InlineConfirm ask={tr("people.signout.ask", { name: p.displayName })} cancelTestid="person-signout-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-signout"))}>
        <button type="button" className="danger" data-testid="person-signout-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.signOutPerson(p.id), inRow(p.id, "person-signout"), inRow(p.id, "person-signout"), tr("people.done.signout", { name: p.displayName }))}>{tr("people.signout.confirm")}</button></InlineConfirm>
    : <button type="button" data-testid="person-signout" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={ask(`signout:${p.id}`, inRow(p.id, "person-signout-cancel"))}>{tr("people.signout")}</button>;
  // Q187 [automapal-orcie-fe-2]: remove a person for good, beside Turn off; the confirm names them. The row goes, so focus goes
  // to the page heading.
  const removeAction = (p: PersonView, i: number) => confirming === `remove:${p.id}`
    ? <InlineConfirm ask={tr("people.remove.ask", { name: p.displayName })} cancelTestid="person-remove-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-remove"))}>
        <button type="button" className="danger" data-testid="person-remove-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.removePerson(p.id), { testid: "people-title" }, inRow(p.id, "person-remove"), tr("people.done.remove", { name: p.displayName }))}>{tr("people.remove.confirm", { name: p.displayName })}</button></InlineConfirm>
    : <button type="button" className="danger" data-testid="person-remove" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={ask(`remove:${p.id}`, inRow(p.id, "person-remove-cancel"))}>{tr("people.remove")}</button>;

  return (
    <section className="admin" data-testid="people-page" aria-label={tr("side.people")}>
      {/* #470 [automapal-orcie-fe-4]: Back sits beside the heading, not in it, so the heading's name is only its title. */}
      <div className="page-head">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}
        <h1 ref={titleRef} tabIndex={-1} data-testid="people-title">{tr("side.people")}</h1>
      </div>
      <p className="admin-sub page-lead">{tr("people.lead")}</p>
      {error ? <p className="error" role="alert" data-testid="people-error" id={`${rowId}-err`}>{error}</p> : null}
      <p className="sr-only" role="status" data-testid="people-status">{said}</p>
      {people === undefined ? <p>{tr("common.loading")}</p> : (
        <>
          {pending.length > 0 ? <p className="admin-note" data-testid="people-pending-note">{tr("people.pending", { count: pending.length })}</p> : null}
          <ul className="admin-list">
            {people.map((p, i) => (
              <li key={p.id} className="admin-row" data-testid="person-row" data-id={p.id} data-state={p.state}>
                <div className={editing === p.id ? "admin-main editing" : "admin-main"}>
                  <span className="admin-name" id={`${rowId}-p${i}`}>{p.displayName}{p.role === "owner" && !sameWord(p.displayName, tr(p.id === "owner" ? "people.tag.owner" : "people.tag.coOwner")) ? <span className="admin-tag" data-testid="person-owner-tag">{tr(p.id === "owner" ? "people.tag.owner" : "people.tag.coOwner")}</span> : null}</span>
                  <span className="admin-sub">{p.email || tr("people.localOnly")} · {p.state === "pending" && p.deniedUntil ? <span data-testid="person-denied">{tr("people.denied", { when: until(p.deniedUntil) })}</span> : STATE_WORD[p.state]}{p.lastSeenAt ? ` · ${tr("people.seen", { when: ago(p.lastSeenAt) })}` : ""}</span>
                  {p.role !== "owner" && p.state === "approved" ? <span className="admin-sub" data-testid="person-scope">{scopeLine(p, rooms ?? [])}</span> : null}
                  {/* D153: a co-owner says what they own; GET /api/people sends ownerScope only for a scoped one. */}
                  {p.role === "owner" && p.id !== "owner" ? <span className="admin-sub" data-testid="person-owner-scope">{ownerScopeLine(ownerScopeOf((p as { ownerScope?: unknown }).ownerScope), agents)}</span> : null}
                  {p.role !== "owner" && p.manages && p.manages.agents.length > 0 ? <span className="admin-sub" data-testid="person-manages">{managesLine(p.manages.agents, agents)}</span> : null}
                  {/* #1632 slice 4 [automapal-orcie-frontend] (d1632 §3): a role set by hand is left alone by the sign-in group maps. */}
                  {p.role !== "owner" && p.roleByHand === true ? <span className="admin-sub" data-testid="person-role-by-hand">{tr("people.roleByHand")}</span> : null}
                  {/* The live region stays mounted so "Saved" is read out; the test id is on it only while it says so. */}
                  <span className={saved === p.id ? "admin-sub" : undefined} role="status" data-testid={saved === p.id ? "person-saved" : undefined}>{saved === p.id ? tr("people.saved") : ""}</span>
                  {editing === p.id ? <EditAccess p={p} api={api} rooms={rooms ?? []} agents={agents} errorId={error ? `${rowId}-err` : undefined} onCancel={() => { setEditing(undefined); focusAfter(inRow(p.id, opener(p))); }}
                      onError={(e) => { if (e instanceof SignedOutError) onSignedOut(); else setError(refusalText(e)); }}
                      onDone={() => { setEditing(undefined); setSaved(p.id); focusAfter(inRow(p.id, "person-edit-access")); void load(); }} /> : null}
                </div>
                {p.role === "owner" && p.id !== "owner" && api.firstOwner && editing !== p.id ? (
                  // D115: only the first owner manages a co-owner: make them a member (Edit access), clear their authenticator, or turn them off.
                  <div className="admin-actions">
                    <button type="button" data-testid="person-demote" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={() => openEdit(p)}>{tr("people.demote")}</button>
                    {confirming === `2fa:${p.id}`
                      ? <InlineConfirm ask={tr("people.2fa.ask", { name: p.displayName })} cancelTestid="person-2fa-reset-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-2fa-reset"))}>
                          <button type="button" className="danger" data-testid="person-2fa-reset-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.resetOwnerTwoFactor(p.id), inRow(p.id, "person-2fa-reset"), inRow(p.id, "person-2fa-reset"), tr("people.done.2fa", { name: p.displayName }))}>{tr("people.2fa.clear")}</button></InlineConfirm>
                      : <button type="button" data-testid="person-2fa-reset" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={ask(`2fa:${p.id}`, inRow(p.id, "person-2fa-reset-cancel"))}>{tr("people.2fa.reset")}</button>}
                    {signOutAction(p, i)}
                    {p.state !== "disabled" ? (confirming === p.id
                      ? <InlineConfirm ask={tr("people.off.ask", { name: p.displayName })} cancelTestid="person-disable-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-disable"))}>
                          <button type="button" className="danger" data-testid="person-disable-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.setPersonState(p.id, "disabled"), inRow(p.id, "person-approve"), inRow(p.id, "person-disable"), tr("people.done.off", { name: p.displayName }))}>{tr("people.off")}</button></InlineConfirm>
                      : <button type="button" data-testid="person-disable" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={ask(p.id, inRow(p.id, "person-disable-cancel"))}>{tr("people.off")}</button>)
                      : <button type="button" data-testid="person-approve" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={() => void act(p.id, () => api.setPersonState(p.id, "approved"), inRow(p.id, "person-disable"), inRow(p.id, "person-approve"), tr("people.done.on", { name: p.displayName }))}>{tr("people.on")}</button>}
                    {removeAction(p, i)}
                  </div>
                ) : null}
                {p.role !== "owner" && editing !== p.id ? (
                  <div className="admin-actions">
                    {p.state === "pending" && !p.deniedUntil && onOpenNeeds ? <button type="button" data-testid="person-answer" aria-describedby={`${rowId}-p${i}`} onClick={onOpenNeeds}>{tr("people.answer")}</button> : null}
                    {p.state === "approved" ? <button type="button" data-testid="person-edit-access" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={() => openEdit(p)}>{tr("people.editAccess")}</button> : null}
                    {p.state === "approved" ? <button type="button" data-testid="person-access-open" aria-expanded={accessOpen === p.id} aria-label={tr("access.person.openLabel", { name: p.displayName })}
                      onClick={() => setAccessOpen((o) => (o === p.id ? undefined : p.id))}>{tr("access.person.open")}</button> : null}
                    {p.state === "disabled" ? <button type="button" data-testid="person-approve" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={() => void act(p.id, () => api.setPersonState(p.id, "approved"), inRow(p.id, "person-disable"), inRow(p.id, "person-approve"), tr("people.done.on", { name: p.displayName }))}>{tr("people.on")}</button> : null}
                    {p.roleByHand === true ? <button type="button" data-testid="person-role-to-groups" aria-describedby={`${rowId}-p${i}`} aria-disabled={off}
                      onClick={() => void act(p.id, () => api.clearRoleByHand(p.id), inRow(p.id, p.state === "approved" ? "person-edit-access" : p.state === "disabled" ? "person-approve" : "person-disable"), inRow(p.id, "person-role-to-groups"), tr("people.done.toGroups", { name: p.displayName }))}>{tr("people.toGroups")}</button> : null}
                    {p.state !== "pending" && p.email && !p.googleLinked ? <button type="button" data-testid="person-reset" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={() => void makeReset(p.id)}>{tr("people.reset.title")}</button> : null}
                    {signOutAction(p, i)}
                    {p.state !== "disabled" ? (confirming === p.id
                      ? <InlineConfirm ask={tr("people.off.ask", { name: p.displayName })} cancelTestid="person-disable-cancel" busy={off} onCancel={unconfirm(inRow(p.id, "person-disable"))}>
                          <button type="button" className="danger" data-testid="person-disable-confirm" aria-disabled={off} onClick={() => void act(p.id, () => api.setPersonState(p.id, "disabled"), inRow(p.id, "person-approve"), inRow(p.id, "person-disable"), tr("people.done.off", { name: p.displayName }))}>{tr("people.off")}</button></InlineConfirm>
                      : <button type="button" data-testid="person-disable" aria-describedby={`${rowId}-p${i}`} aria-disabled={off} onClick={ask(p.id, inRow(p.id, "person-disable-cancel"))}>{tr("people.off")}</button>) : null}
                    {removeAction(p, i)}
                  </div>
                ) : null}
                {accessOpen === p.id && p.state === "approved" && p.role !== "owner" ? <PersonAccess api={api} person={p} onSignedOut={onSignedOut} policyVersion={policyVersion}
                  agents={(agents ?? []).map((a) => ({ id: a.id, name: a.name }))} rooms={(rooms ?? []).map((r) => ({ id: r.id, name: r.title }))} /> : null}
                {reset?.id === p.id ? <ResetLink url={reset.url} onDone={() => { setReset(undefined); focusAfter(inRow(p.id, "person-reset")); }} /> : null}
              </li>
            ))}
          </ul>
          <Invites api={api} rooms={rooms ?? []} onSignedOut={onSignedOut} agents={agents} />
          <InviteLinks api={api} rooms={rooms ?? []} onSignedOut={onSignedOut} agents={agents} />
          {/* #1672 slice 5 [automapal-orcie-fe-3]: Roles & policies replaces the #1633 per-key Roles section here. */}
          <RolesPoliciesSection api={api} onSignedOut={onSignedOut} twoFactor={twoFactor} onSetUpTwoFactor={onSetUpTwoFactor} rooms={rooms} agents={agents} />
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
        </>
      )}
    </section>
  );
}
