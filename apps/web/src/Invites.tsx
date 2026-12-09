// D78: invite someone by email before they ask. The invite carries the grants the owner chose, so it uses the same picker as an
// approval, starting with nothing ticked. Email addresses are the owner's own typing or Google text: shown as plain text only.
// The backend enforces everything (two-step, one open invite per email, grants must exist); this page asks for the right thing.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { Invite, InviteEdit } from "./contract";
import { GrantsPicker, useGrants } from "./GrantsPicker";
import { until } from "./relativeTime";

export function inviteErrorText(e: unknown, when: "load" | "act" = "act"): string {
  if (e instanceof ApiError) {
    // Never a silent hide: the owner is told when this address or server can't do invites.
    if (when === "load" && (e.status === 403 || e.status === 404 || e.status === 501)) return "Invites aren't available here. This Orcie's server may need an update.";
    if (e.code === "invite_exists") return "There's already an open invite for that email.";
    if (e.code === "bad_email") return "That email address isn't one we can invite.";
    if (e.code === "bad_grants") return "Those choices weren't accepted. Check them and try again.";
    if (e.code === "invite_not_open") return "That invite was used or has expired, so it can't be edited.";
    if (e.code === "invite_used") return "That invite was already used, so there is nothing to revoke.";
    if (e.status === 404) return "That invite no longer exists.";
  }
  return "That didn't work. Try again.";
}

/** Edit form for one open invite, preloaded with its current grants. The picker has no agent list, so the invite's agents are sent back unchanged: an edit never drops them. */
function EditInvite({ invite, rooms, busy, onSave, onCancel }: { invite: Invite; rooms: readonly { id: string; title: string }[]; busy: boolean; onSave: (b: InviteEdit) => void; onCancel: () => void }) {
  const g = invite.grants;
  const known = new Set(rooms.map((r) => r.id));
  const grants = useGrants("viewer", { choice: g?.role === "member" && g.canSend ? "member" : "viewer", rooms: (g?.rooms ?? []).filter((r) => known.has(r)) });
  return (
    <div className="access-picker" data-testid="invite-edit-form">
      <GrantsPicker name={`invite-edit-${invite.id}`} rooms={rooms} state={grants.state} onChange={grants.set} />
      <div className="req-options">
        <button type="button" className="primary" data-testid="invite-edit-save" disabled={busy} onClick={() => onSave({ ...grants.body(), role: g?.role === "member" || grants.state.choice === "member" ? "member" : "viewer", agents: g?.agents ?? [] })}>Save</button>
        <button type="button" data-testid="invite-edit-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

const WORD: Readonly<Record<Invite["status"], string>> = { open: "Open", used: "Used", expired: "Expired" };

export function Invites({ api, rooms, onSignedOut }: {
  api: Api;
  rooms: readonly { id: string; title: string }[];
  onSignedOut: () => void;
}) {
  const [invites, setInvites] = useState<readonly Invite[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [email, setEmail] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const grants = useGrants("member");

  const load = useCallback(async () => {
    try { setInvites(await api.invites()); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(inviteErrorText(e, "load"));
    }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  async function run(f: () => Promise<unknown>) {
    setBusy(true); setError(undefined);
    try { await f(); await load(); return true; }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setError(inviteErrorText(e)); if (e instanceof ApiError && e.code === "invite_used") await load(); } return false; }
    finally { setBusy(false); }
  }
  async function create(ev: FormEvent) {
    ev.preventDefault();
    const addr = email.trim();
    if (!addr) return;
    if (await run(() => api.createInvite({ email: addr, ...grants.body() }))) { setEmail(""); setCreating(false); }
  }

  return (
    <section className="invites" data-testid="invites" aria-label="Invites">
      <h2>Invites</h2>
      <p className="admin-sub">Invite someone by email. When they sign in with Google using that address they are let in with the choices you make here, without asking. An invite works once and lasts 14 days.</p>
      {error ? <p className="error" role="alert" data-testid="invite-error">{error}</p> : null}
      {creating ? (
        <form className="access-picker" data-testid="invite-form" onSubmit={(e) => void create(e)}>
          <label className="invite-email">Their Google email
            <input type="email" data-testid="invite-email" value={email} maxLength={320} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
          </label>
          <GrantsPicker name="invite" rooms={rooms} state={grants.state} onChange={grants.set} />
          <div className="req-options">
            <button type="submit" className="primary" data-testid="invite-create" disabled={busy || email.trim() === ""}>Send invite</button>
            <button type="button" data-testid="invite-cancel" disabled={busy} onClick={() => { setCreating(false); setError(undefined); }}>Cancel</button>
          </div>
        </form>
      ) : <button type="button" className="primary" data-testid="invite-new" onClick={() => setCreating(true)}>Invite someone…</button>}
      {invites === undefined ? null : invites.length === 0 ? <p className="admin-note" data-testid="invite-empty">No invites yet.</p> : (
        <ul className="admin-list">
          {invites.map((i) => (
            <li key={i.id} className="admin-row" data-testid="invite-row" data-status={i.status}>
              <div className="admin-main">
                <span className="admin-name" data-testid="invite-email-text">{i.email}</span>
                <span className="admin-sub"><span data-testid="invite-status">{WORD[i.status]}</span>{i.status === "open" ? ` · expires ${until(i.expiresAt)}` : ""}</span>
              </div>
              {i.status === "open" ? (
                <div className="admin-actions">
                  {confirming === i.id
                    ? <span className="admin-confirm"><span>Revoke the invite for {i.email}?</span>
                        <button type="button" className="danger" data-testid="invite-revoke-confirm" disabled={busy} onClick={() => { setConfirming(undefined); void run(() => api.deleteInvite(i.id)); }}>Revoke</button>
                        <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                    : <>{i.grants ? <button type="button" data-testid="invite-edit" disabled={busy} onClick={() => { setEditing(editing === i.id ? undefined : i.id); setConfirming(undefined); }}>Edit</button> : null}
                      <button type="button" data-testid="invite-revoke" disabled={busy} onClick={() => { setConfirming(i.id); setEditing(undefined); }}>Revoke…</button></>}
                </div>
              ) : null}
              {i.status === "open" && editing === i.id ? (
                <EditInvite invite={i} rooms={rooms} busy={busy} onCancel={() => setEditing(undefined)}
                  onSave={(b) => void run(() => api.editInvite(i.id, b)).then((ok) => { if (ok) setEditing(undefined); })} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
