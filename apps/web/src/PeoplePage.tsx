import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { PersonView, SessionView } from "./contract";
import { ago, until } from "./relativeTime";
import { Invites } from "./Invites";
import { GrantsPicker, useGrants } from "./GrantsPicker";

type RoomOpt = { id: string; title: string; agentIds?: readonly string[] };
type AgentOpt = { id: string; name: string };

/** "#General, #Design · 2 agents · can post". Names come from the room and agent lists; an id no longer in them is left out. */
export function scopeLine(p: PersonView, rooms: readonly RoomOpt[], agents: readonly AgentOpt[]): string {
  const g = p.grants ?? { rooms: [], agents: [] };
  const rn = g.rooms.map((id) => rooms.find((r) => r.id === id)?.title).filter((t): t is string => !!t);
  const an = g.agents.filter((id) => agents.some((a) => a.id === id)).length;
  return [rn.length ? rn.join(", ") : "No rooms", an === 0 ? "no agents" : an === 1 ? "1 agent" : `${an} agents`, p.role === "viewer" || !p.canSend ? "read only" : "can post"].join(" · ");
}
/** A room granted with none of its agents: nobody would answer them there. */
export function silentRooms(p: PersonView, rooms: readonly RoomOpt[]): string[] {
  const g = p.grants; if (!g) return [];
  return g.rooms.map((id) => rooms.find((r) => r.id === id)).filter((r): r is RoomOpt => !!r && (r.agentIds ?? []).length > 0 && (r.agentIds ?? []).every((a) => !g.agents.includes(a))).map((r) => r.title);
}

function EditAccess({ p, api, rooms, agents, onDone, onCancel, onError }: { p: PersonView; api: Api; rooms: readonly RoomOpt[]; agents: readonly AgentOpt[]; onDone: () => void; onCancel: () => void; onError: (e: unknown) => void }) {
  const grants = useGrants("viewer", { choice: p.role === "member" && p.canSend ? "member" : "viewer", rooms: p.grants?.rooms ?? [], agents: p.grants?.agents ?? [] });
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      const b = grants.body();
      // A member who can read but not post stays a member when the owner leaves them read only.
      await api.setAccess(p.id, { role: b.role === "member" || p.role === "member" ? "member" : "viewer", canSend: b.canSend === true, rooms: b.rooms ?? [], agents: b.agents ?? [] });
      onDone();
    } catch (e) { onError(e); } finally { setSaving(false); }
  }
  return (
    <div className="access-picker" data-testid="edit-access-form">
      <GrantsPicker name={`edit-${p.id}`} rooms={rooms} agents={agents} state={grants.state} onChange={grants.set} />
      <div className="req-options">
        <button type="button" className="primary" data-testid="edit-access-save" disabled={saving} onClick={() => void save()}>Save</button>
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
    if (e.code === "not_found" || e.status === 404) return "That person or sign-in no longer exists.";
    if (e.status === 403) return "You are not allowed to do that.";
  }
  return "That didn't work. Try again.";
}

/** Owner only (spec 04 section 1): approve or turn off people, and see and end sign-ins. */
export function PeoplePage({ api, onSignedOut, onBack, onOpenNeeds, rooms, agents }: { api: Api; onSignedOut: () => void; onBack?: (() => void) | undefined; onOpenNeeds?: (() => void) | undefined; rooms?: readonly RoomOpt[]; agents?: readonly AgentOpt[] }) {
  const [people, setPeople] = useState<readonly PersonView[] | undefined>(undefined);
  const [sessions, setSessions] = useState<readonly SessionView[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);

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
  const nameOf = (id: string) => people?.find((p) => p.id === id)?.displayName ?? "Someone";
  const pending = (people ?? []).filter((p) => p.state === "pending" && !p.deniedUntil);

  return (
    <section className="admin" data-testid="people-page" aria-label="People">
      <h1>{onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}People</h1>
      <p className="admin-sub page-lead">Who can use this Orcie. People other than you sign in with Google. They see nothing until you approve them here, and you can turn anyone off at any time.</p>
      {error ? <p className="error" role="alert" data-testid="people-error">{error}</p> : null}
      {people === undefined ? <p>Loading…</p> : (
        <>
          {pending.length > 0 ? <p className="admin-note" data-testid="people-pending-note">{pending.length === 1 ? "1 person is" : `${pending.length} people are`} waiting for your approval.</p> : null}
          <ul className="admin-list">
            {people.map((p) => (
              <li key={p.id} className="admin-row" data-testid="person-row" data-state={p.state}>
                <div className={editing === p.id ? "admin-main editing" : "admin-main"}>
                  <span className="admin-name">{p.displayName}{p.role === "owner" ? <span className="admin-tag">Owner</span> : null}</span>
                  <span className="admin-sub">{p.email || "Local sign-in only"} · {p.state === "pending" && p.deniedUntil ? <span data-testid="person-denied">Denied, can ask again {until(p.deniedUntil)}</span> : STATE_WORD[p.state]}{p.lastSeenAt ? ` · seen ${ago(p.lastSeenAt)}` : ""}</span>
                  {p.role !== "owner" && p.state === "approved" ? <span className="admin-sub" data-testid="person-scope">{scopeLine(p, rooms ?? [], agents ?? [])}</span> : null}
                  {p.role !== "owner" && p.state === "approved" ? silentRooms(p, rooms ?? []).map((t) => <span key={t} className="admin-sub" data-testid="person-silent-room">{t} is shared, but none of its agents will answer them. Edit access to add one.</span>) : null}
                  {saved === p.id ? <span className="admin-sub" role="status" data-testid="person-saved">Saved</span> : null}
                  {editing === p.id ? <EditAccess p={p} api={api} rooms={rooms ?? []} agents={agents ?? []} onCancel={() => setEditing(undefined)}
                      onError={(e) => { if (e instanceof SignedOutError) onSignedOut(); else setError(refusalText(e)); }}
                      onDone={() => { setEditing(undefined); setSaved(p.id); void load(); }} /> : null}
                </div>
                {p.role !== "owner" && editing !== p.id ? (
                  <div className="admin-actions">
                    {p.state === "pending" && !p.deniedUntil ? <button type="button" data-testid="person-answer" onClick={onOpenNeeds}>Answer on Needs you</button> : null}
                    {p.state === "approved" ? <button type="button" data-testid="person-edit-access" disabled={busy !== undefined} onClick={() => { setEditing(p.id); setSaved(undefined); setError(undefined); }}>Edit access</button> : null}
                    {p.state === "disabled" ? <button type="button" data-testid="person-approve" disabled={busy !== undefined} onClick={() => void act(p.id, () => api.setPersonState(p.id, "approved"))}>Turn back on</button> : null}
                    {p.state !== "disabled" ? (confirming === p.id
                      ? <span className="admin-confirm"><span>Turn off {p.displayName}? Their sign-ins end now.</span>
                          <button type="button" className="danger" data-testid="person-disable-confirm" onClick={() => void act(p.id, () => api.setPersonState(p.id, "disabled"))}>Turn off</button>
                          <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                      : <button type="button" data-testid="person-disable" disabled={busy !== undefined} onClick={() => setConfirming(p.id)}>Turn off</button>) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          <Invites api={api} rooms={rooms ?? []} agents={agents ?? []} onSignedOut={onSignedOut} />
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
