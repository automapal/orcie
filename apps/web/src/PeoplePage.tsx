import { useCallback, useEffect, useState } from "react";
import { ApiError, DM_CAP_DEFAULT, DM_CAP_MAX, SignedOutError, dmCapOf, type Api } from "./api";
import type { PersonView, SessionView } from "./contract";
import { ago, until } from "./relativeTime";
import { Invites } from "./Invites";
import { InviteLinks } from "./InviteLinks";
import { GrantsPicker, useGrants, type GrantAgent } from "./GrantsPicker";
import { PASSWORD_TEXT } from "./Password";
import { forbiddenText } from "./notEncrypted";

type RoomOpt = { id: string; title: string };

function ResetLink({ url, onDone }: { url: string; onDone: () => void }) {
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  return (
    <div className="link-made person-reset-made" data-testid="person-reset-made">
      <label><strong>Password reset link</strong>
        <input className="person-reset-url" data-testid="person-reset-url" type="text" readOnly value={url} spellCheck={false} autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
      </label>
      <p className="admin-sub" data-testid="person-reset-once">Send it to them yourself. It works once, for 24 hours, and is shown only now. Their sign-ins end when they use it.</p>
      <div className="req-options">
        <button type="button" className="primary" data-testid="person-reset-copy" onClick={() => { void Promise.resolve().then(() => navigator.clipboard.writeText(url)).then(() => setCopied("ok"), () => setCopied("fail")); }}>Copy</button>
        <button type="button" data-testid="person-reset-done" onClick={onDone}>Done</button>
      </div>
      {copied ? <p className={copied === "ok" ? "admin-ok" : "error"} role="status" data-testid="person-reset-copied">{copied === "ok" ? "Copied." : "Couldn't copy. Select the link and copy it."}</p> : null}
    </div>
  );
}

/** "#General, #Design · can post". Names come from the room list; an id no longer in it is left out. */
export function scopeLine(p: PersonView, rooms: readonly RoomOpt[]): string {
  const g = p.grants ?? { rooms: [], agents: [] };
  const rn = g.rooms.map((id) => rooms.find((r) => r.id === id)?.title).filter((t): t is string => !!t);
  return [rn.length ? rn.join(", ") : "No rooms", p.role === "viewer" || !p.canSend ? "read only" : "can post"].join(" · ");
}
function EditAccess({ p, api, rooms, agents, onDone, onCancel, onError }: { p: PersonView; api: Api; rooms: readonly RoomOpt[]; agents?: readonly GrantAgent[] | undefined; onDone: () => void; onCancel: () => void; onError: (e: unknown) => void }) {
  const grants = useGrants("viewer", { choice: p.role === "member" && p.canSend ? "member" : "viewer", rooms: p.grants?.rooms ?? [], agents: p.grants?.agents ?? [] }, { agents: agents !== undefined });
  const [saving, setSaving] = useState(false);
  // D116: the member's turns a day with agents. Empty means the default; shown once an agent is ticked.
  const capNow = dmCapOf(p);
  const [cap, setCap] = useState(capNow === undefined ? "" : String(capNow));
  const capN = cap.trim() === "" ? null : Number(cap.trim());
  const capBad = capN !== null && (!Number.isInteger(capN) || capN < 1 || capN > DM_CAP_MAX);
  const showCap = agents !== undefined && grants.state.agents.size > 0 && grants.state.choice !== "owner";
  async function save() {
    if (showCap && capBad) return;
    setSaving(true);
    try {
      const b = grants.body();
      // A member who can read but not post stays a member when the owner leaves them read only.
      await api.setAccess(p.id, { role: b.role === "member" || p.role === "member" ? "member" : "viewer", canSend: b.canSend === true, rooms: b.rooms ?? [], ...(b.agents ? { agents: b.agents } : {}) });
      if (showCap && capN !== (capNow ?? null)) await api.setDmCap(p.id, capN);
      onDone();
    } catch (e) { onError(e); } finally { setSaving(false); }
  }
  return (
    <div className="access-picker" data-testid="edit-access-form">
      {p.role === "owner" ? <p className="req-meta warn" data-testid="edit-access-demote-note">Saving makes {p.displayName} a member with only what you tick here. Their sign-ins end and their authenticator is cleared.</p> : null}
      <GrantsPicker name={`edit-${p.id}`} rooms={rooms} state={grants.state} onChange={grants.set} agents={agents} />
      {showCap ? (
        <label className="access-cap">Turns a day with agents
          <input type="number" inputMode="numeric" min={1} max={DM_CAP_MAX} step={1} data-testid="edit-access-dm-cap" value={cap} placeholder={String(DM_CAP_DEFAULT)}
            aria-invalid={capBad} onChange={(e) => setCap(e.target.value)} />
          <span className="hint" data-testid="edit-access-dm-cap-note">{capBad ? `Use a whole number from 1 to ${DM_CAP_MAX}, or leave it empty for ${DM_CAP_DEFAULT}.`
            : `Across all their agent chats, per day. Past it their messages are kept but get no answer until tomorrow. Empty means ${DM_CAP_DEFAULT}.`}</span>
        </label>
      ) : null}
      <div className="req-options">
        <button type="button" className="primary" data-testid="edit-access-save" disabled={saving || (showCap && capBad)} onClick={() => void save()}>Save</button>
        <button type="button" data-testid="edit-access-cancel" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** What the owner sees of a member's own two-step (D78). Only for people who can sign in. */
const STATE_WORD: Readonly<Record<PersonView["state"], string>> = { pending: "Waiting for approval", approved: "Approved", disabled: "Turned off" };

function refusalText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "owner_record") return "The owner's own account can't be changed here.";
    if (e.code === "bad_cap") return `Turns a day must be a whole number from 1 to ${DM_CAP_MAX}.`;
    if (e.code === "not_found" || e.status === 404) return "That person or sign-in no longer exists.";
    if (e.status === 403) return forbiddenText(e);
  }
  return "That didn't work. Try again.";
}

/** Owner only (spec 04 section 1): approve or turn off people, and see and end sign-ins. */
/** D125: what a person manages, named from the agent list (an agent it can't name is counted, never shown by id). */
export function managesLine(ids: readonly string[], agents: readonly { id: string; name: string }[] | undefined): string {
  const names = ids.flatMap((id) => { const a = agents?.find((x) => x.id === id); return a ? [a.name] : []; });
  const shown = names.slice(0, 5), rest = ids.length - shown.length;
  const list = shown.length > 0 ? `: ${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}` : "";
  return `Manages ${ids.length === 1 ? "1 agent" : `${ids.length} agents`}${list}. They can message ${ids.length === 1 ? "it" : "them"}. Change it with Reports to on the Org chart.`;
}

export function PeoplePage({ api, onSignedOut, onBack, onOpenNeeds, rooms, agents }: { api: Api; onSignedOut: () => void; onBack?: (() => void) | undefined; onOpenNeeds?: (() => void) | undefined; rooms?: readonly RoomOpt[]; /** D116: agents a member may be let DM (workers, not HR). */ agents?: readonly GrantAgent[] | undefined }) {
  const [people, setPeople] = useState<readonly PersonView[] | undefined>(undefined);
  const [sessions, setSessions] = useState<readonly SessionView[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const [reset, setReset] = useState<{ id: string; url: string } | undefined>(undefined);

  const load = useCallback(async () => {
    try { const [p, s] = await Promise.all([api.people(), api.sessions()]); setPeople(p); setSessions(s); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError(refusalText(e)); }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  async function act(key: string, f: () => Promise<unknown>) {
    setBusy(key); setError(undefined); setConfirming(undefined);
    try { await f(); await load(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setError(refusalText(e)); } }
    finally { setBusy(undefined); }
  }
  // D109: a one-time reset link (24 h) the owner sends to a member who set a password. Shown once, only on that row.
  async function makeReset(id: string) {
    setBusy(id); setError(undefined); setReset(undefined);
    try { setReset({ id, url: await api.createPasswordReset(id) }); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError(e instanceof ApiError && e.code === "no_password" ? PASSWORD_TEXT["no_password"] : refusalText(e)); }
    finally { setBusy(undefined); }
  }
  const nameOf = (id: string) => people?.find((p) => p.id === id)?.displayName ?? "Someone";
  const pending = (people ?? []).filter((p) => p.state === "pending" && !p.deniedUntil);

  return (
    <section className="admin" data-testid="people-page" aria-label="People">
      <h1>{onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}People</h1>
      <p className="admin-sub page-lead">Who can use this Orcie. People other than you sign in with Google or with an email and password. They see nothing until you approve them here, and you can turn anyone off at any time.</p>
      {error ? <p className="error" role="alert" data-testid="people-error">{error}</p> : null}
      {people === undefined ? <p>Loading…</p> : (
        <>
          {pending.length > 0 ? <p className="admin-note" data-testid="people-pending-note">{pending.length === 1 ? "1 person is" : `${pending.length} people are`} waiting for your approval.</p> : null}
          <ul className="admin-list">
            {people.map((p) => (
              <li key={p.id} className="admin-row" data-testid="person-row" data-state={p.state}>
                <div className={editing === p.id ? "admin-main editing" : "admin-main"}>
                  <span className="admin-name">{p.displayName}{p.role === "owner" ? <span className="admin-tag" data-testid="person-owner-tag">{p.id === "owner" ? "Owner" : "Co-owner"}</span> : null}</span>
                  <span className="admin-sub">{p.email || "Local sign-in only"} · {p.state === "pending" && p.deniedUntil ? <span data-testid="person-denied">Denied, can ask again {until(p.deniedUntil)}</span> : STATE_WORD[p.state]}{p.lastSeenAt ? ` · seen ${ago(p.lastSeenAt)}` : ""}</span>
                  {p.role !== "owner" && p.state === "approved" ? <span className="admin-sub" data-testid="person-scope">{scopeLine(p, rooms ?? [])}</span> : null}
                  {p.role !== "owner" && p.manages && p.manages.agents.length > 0 ? <span className="admin-sub" data-testid="person-manages">{managesLine(p.manages.agents, agents)}</span> : null}
                  {saved === p.id ? <span className="admin-sub" role="status" data-testid="person-saved">Saved</span> : null}
                  {editing === p.id ? <EditAccess p={p} api={api} rooms={rooms ?? []} agents={agents} onCancel={() => setEditing(undefined)}
                      onError={(e) => { if (e instanceof SignedOutError) onSignedOut(); else setError(refusalText(e)); }}
                      onDone={() => { setEditing(undefined); setSaved(p.id); void load(); }} /> : null}
                </div>
                {p.role === "owner" && p.id !== "owner" && api.firstOwner && editing !== p.id ? (
                  // D115: only the first owner manages a co-owner: make them a member (Edit access), clear their authenticator, or turn them off.
                  <div className="admin-actions">
                    <button type="button" data-testid="person-demote" disabled={busy !== undefined} onClick={() => { setEditing(p.id); setSaved(undefined); setError(undefined); }}>Make a member…</button>
                    {confirming === `2fa:${p.id}`
                      ? <span className="admin-confirm"><span>Clear {p.displayName}'s authenticator? Their sign-ins end, and they set up a new one next time.</span>
                          <button type="button" className="danger" data-testid="person-2fa-reset-confirm" onClick={() => void act(p.id, () => api.resetOwnerTwoFactor(p.id))}>Clear</button>
                          <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                      : <button type="button" data-testid="person-2fa-reset" disabled={busy !== undefined} onClick={() => setConfirming(`2fa:${p.id}`)}>Reset authenticator…</button>}
                    {p.state !== "disabled" ? (confirming === p.id
                      ? <span className="admin-confirm"><span>Turn off {p.displayName}? Their sign-ins end now.</span>
                          <button type="button" className="danger" data-testid="person-disable-confirm" onClick={() => void act(p.id, () => api.setPersonState(p.id, "disabled"))}>Turn off</button>
                          <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                      : <button type="button" data-testid="person-disable" disabled={busy !== undefined} onClick={() => setConfirming(p.id)}>Turn off</button>)
                      : <button type="button" data-testid="person-approve" disabled={busy !== undefined} onClick={() => void act(p.id, () => api.setPersonState(p.id, "approved"))}>Turn back on</button>}
                  </div>
                ) : null}
                {p.role !== "owner" && editing !== p.id ? (
                  <div className="admin-actions">
                    {p.state === "pending" && !p.deniedUntil ? <button type="button" data-testid="person-answer" onClick={onOpenNeeds}>Answer on Needs you</button> : null}
                    {p.state === "approved" ? <button type="button" data-testid="person-edit-access" disabled={busy !== undefined} onClick={() => { setEditing(p.id); setSaved(undefined); setError(undefined); }}>Edit access</button> : null}
                    {p.state === "disabled" ? <button type="button" data-testid="person-approve" disabled={busy !== undefined} onClick={() => void act(p.id, () => api.setPersonState(p.id, "approved"))}>Turn back on</button> : null}
                    {p.state !== "pending" && p.email && !p.googleLinked ? <button type="button" data-testid="person-reset" disabled={busy !== undefined} onClick={() => void makeReset(p.id)}>Password reset link</button> : null}
                    {p.state !== "disabled" ? (confirming === p.id
                      ? <span className="admin-confirm"><span>Turn off {p.displayName}? Their sign-ins end now.</span>
                          <button type="button" className="danger" data-testid="person-disable-confirm" onClick={() => void act(p.id, () => api.setPersonState(p.id, "disabled"))}>Turn off</button>
                          <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                      : <button type="button" data-testid="person-disable" disabled={busy !== undefined} onClick={() => setConfirming(p.id)}>Turn off</button>) : null}
                  </div>
                ) : null}
                {reset?.id === p.id ? <ResetLink url={reset.url} onDone={() => setReset(undefined)} /> : null}
              </li>
            ))}
          </ul>
          <Invites api={api} rooms={rooms ?? []} onSignedOut={onSignedOut} agents={agents} />
          <InviteLinks api={api} rooms={rooms ?? []} onSignedOut={onSignedOut} agents={agents} />
          <h2>Sign-ins</h2>
          <p className="admin-sub page-lead">Every browser or device that is signed in right now. End one you don't recognise: it is signed out within seconds.</p>
          <ul className="admin-list">
            {sessions.map((s) => (
              <li key={s.id} className="admin-row" data-testid="session-row">
                <div className="admin-main">
                  <span className="admin-name">{nameOf(s.personId)}{s.current ? <span className="admin-tag">This browser</span> : null}</span>
                  <span className="admin-sub">Signed in {ago(s.createdAt)} · last used {ago(s.lastUsedAt)}{s.secondFactorPassed ? " · two-factor passed" : ""}</span>
                </div>
                <div className="admin-actions">
                  {confirming === s.id
                    ? <span className="admin-confirm"><span>{s.current ? "This signs you out here." : "End this sign-in?"}</span>
                        <button type="button" className="danger" data-testid="session-revoke-confirm" onClick={() => void act(s.id, () => api.revokeSession(s.id))}>End</button>
                        <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                    : <button type="button" data-testid="session-revoke" disabled={busy !== undefined} onClick={() => setConfirming(s.id)}>End sign-in</button>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
