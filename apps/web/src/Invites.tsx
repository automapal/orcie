// D78: invite someone by email before they ask. The invite carries the grants the owner chose, so it uses the same picker as an
// approval, starting with nothing ticked. Email addresses are the owner's own typing or Google text: shown as plain text only.
// The backend enforces everything (two-step, one open invite per email, grants must exist); this page asks for the right thing.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api, type InviteRow } from "./api";
import { GrantsPicker, useGrants, type GrantAgent } from "./GrantsPicker";
import { until } from "./relativeTime";

export function inviteErrorText(e: unknown, when: "load" | "act" = "act"): string {
  if (e instanceof ApiError) {
    // Never a silent hide: the owner is told when this address or server can't do invites.
    if (when === "load" && (e.status === 403 || e.status === 404 || e.status === 501)) return "Invites aren't available here. This Orcie's server may need an update.";
    if (e.code === "invite_exists") return "There's already an open invite for that email.";
    if (e.code === "bad_email") return "That email address isn't one we can invite.";
    if (e.code === "bad_grants") return "Those choices weren't accepted. Check them and try again.";
    if (e.code === "invite_used") return "That invite was already used, so there is nothing to revoke.";
    if (e.code === "invite_not_open") return "That invite has been used or has expired, so it can't be changed.";
    if (e.status === 404) return "That invite no longer exists.";
  }
  return "That didn't work. Try again.";
}

const WORD: Readonly<Record<InviteRow["status"], string>> = { open: "Open", used: "Used", expired: "Expired" };

export function Invites({ api, rooms, onSignedOut, agents }: {
  /** D116: agents a member may be let DM. */
  agents?: readonly GrantAgent[] | undefined;
  api: Api;
  rooms: readonly { id: string; title: string }[];
  onSignedOut: () => void;
}) {
  const [invites, setInvites] = useState<readonly InviteRow[] | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [email, setEmail] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const grants = useGrants("member", undefined, { agents: agents !== undefined });
  // D109: the invite's own join link, for someone who'd rather set a password than use Google. Shown once, kept only here.
  const [made, setMade] = useState<{ email: string; url: string } | undefined>(undefined);
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");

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
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setError(inviteErrorText(e)); if (e instanceof ApiError && (e.code === "invite_used" || e.code === "invite_not_open")) { setEditing(undefined); await load(); } } return false; }
    finally { setBusy(false); }
  }
  async function create(ev: FormEvent) {
    ev.preventDefault();
    const addr = email.trim();
    if (!addr) return;
    let url: string | undefined;
    if (await run(async () => { url = (await api.createInvite({ email: addr, ...grants.body() })).joinUrl; })) {
      setEmail(""); setCreating(false); setCopied("");
      setMade(url ? { email: addr, url } : undefined);
    }
  }

  return (
    <section className="invites" data-testid="invites" aria-label="Invites">
      <h2>Invites</h2>
      <p className="admin-sub">Invite someone by email. When they sign in with Google using that address, or set a password with the link shown after you send it, they are let in with the choices you make here, without asking. An invite works once and lasts 14 days.</p>
      {error ? <p className="error" role="alert" data-testid="invite-error">{error}</p> : null}
      {made ? (
        <div className="link-made" data-testid="invite-made">
          <label htmlFor="invite-join-url"><strong>Invite sent to {made.email}</strong></label>
          <p className="admin-sub">They can sign in with Google using that address. If they'd rather use a password, send them this link; it works only with that address.</p>
          <div className="row">
            <input id="invite-join-url" data-testid="invite-join-url" type="text" readOnly value={made.url} spellCheck={false} autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="primary" data-testid="invite-join-copy" onClick={() => { void Promise.resolve().then(() => navigator.clipboard.writeText(made.url)).then(() => setCopied("ok"), () => setCopied("fail")); }}>Copy</button>
          </div>
          <p className="admin-sub" data-testid="invite-join-once">This link is shown only now.</p>
          {copied ? <p className={copied === "ok" ? "admin-ok" : "error"} role="status" data-testid="invite-join-copied">{copied === "ok" ? "Copied." : "Couldn't copy. Select the link and copy it."}</p> : null}
          <div className="req-options"><button type="button" data-testid="invite-join-done" onClick={() => { setMade(undefined); setCopied(""); }}>Done</button></div>
        </div>
      ) : null}
      {creating ? (
        <form className="access-picker" data-testid="invite-form" onSubmit={(e) => void create(e)}>
          <label className="invite-email">Their Google email
            <input type="email" data-testid="invite-email" value={email} maxLength={320} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
          </label>
          <GrantsPicker name="invite" rooms={rooms} state={grants.state} onChange={grants.set} allowOwner={api.firstOwner} agents={agents} />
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
              {i.status === "open" && editing === i.id && i.grants ? (
                <EditInvite invite={i} grants={i.grants} rooms={rooms} busy={busy} onCancel={() => setEditing(undefined)}
                  onSave={async (body) => { if (await run(() => api.editInvite(i.id, body))) setEditing(undefined); }} />
              ) : i.status === "open" ? (
                <div className="admin-actions">
                  {i.grants && confirming !== i.id ? <button type="button" data-testid="invite-edit" disabled={busy} onClick={() => { setError(undefined); setEditing(i.id); }}>Edit…</button> : null}
                  {confirming === i.id
                    ? <span className="admin-confirm"><span>Revoke the invite for {i.email}?</span>
                        <button type="button" className="danger" data-testid="invite-revoke-confirm" disabled={busy} onClick={() => { setConfirming(undefined); void run(() => api.deleteInvite(i.id)); }}>Revoke</button>
                        <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                    : <button type="button" data-testid="invite-revoke" disabled={busy} onClick={() => setConfirming(i.id)}>Revoke…</button>}
                  {/* The picker can't show these choices (a member who may not post, or agents), so there's no Edit…: say why (lead). */}
                  {!i.grants && confirming !== i.id ? <span className="admin-sub invite-edit-why" data-testid="invite-edit-why">Revoke and invite again to change it.</span> : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** GAPS 148: change an open invite's choices. The picker starts from what the invite grants now, since saving replaces them whole. */
function EditInvite({ invite, grants: from, rooms, busy, onCancel, onSave }: {
  invite: InviteRow;
  grants: NonNullable<InviteRow["grants"]>;
  rooms: readonly { id: string; title: string }[];
  busy: boolean;
  onCancel: () => void;
  onSave: (body: ReturnType<ReturnType<typeof useGrants>["body"]>) => Promise<void>;
}) {
  const grants = useGrants(from.choice, { choice: from.choice, rooms: from.rooms.filter((r) => rooms.some((c) => c.id === r)) });
  return (
    <form className="access-picker" data-testid="invite-edit-form" onSubmit={(e) => { e.preventDefault(); void onSave(grants.body()); }}>
      <p className="admin-sub">Change what {invite.email} can do once they sign in.</p>
      <GrantsPicker name={`edit-${invite.id}`} rooms={rooms} state={grants.state} onChange={grants.set} />
      <div className="req-options">
        <button type="submit" className="primary" data-testid="invite-edit-save" disabled={busy}>Save</button>
        <button type="button" data-testid="invite-edit-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
