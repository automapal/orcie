// D78: invite someone by email before they ask. The invite carries the grants the owner chose, so it uses the same picker as an
// approval, starting with nothing ticked. Email addresses are the owner's own typing or Google text: shown as plain text only.
// The backend enforces everything (two-step, one open invite per email, grants must exist); this page asks for the right thing.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { tryAgainText } from "./notEncrypted";
import { copyText } from "./copyText";
import { ApiError, SignedOutError, type Api, type InviteRow, type ScopeConfirmView } from "./api";
import { ScopeConfirm, scopeConfirmOfError, scopeIds } from "./ScopeConfirm";
import { GrantsPicker, scopeIncomplete, useGrants, type GrantAgent } from "./GrantsPicker";
import { ownerScopeLine } from "./ownerScopeText";
import { until } from "./relativeTime";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { InlineConfirm } from "./InlineConfirm";
import { t, useT } from "./i18n";

export function inviteErrorText(e: unknown, when: "load" | "act" = "act"): string {
  if (e instanceof ApiError) {
    // Never a silent hide: the owner is told when this address or server can't do invites.
    if (when === "load" && (e.status === 403 || e.status === 404 || e.status === 501)) return t("people.invite.err.unavailable");
    if (e.code === "invite_exists") return t("people.invite.err.exists");
    if (e.code === "bad_email") return t("people.invite.err.badEmail");
    if (e.code === "bad_grants") return t("people.err.badGrants");
    if (e.code === "bad_scope") return t("people.err.badScope");
    if (e.code === "invite_used") return t("people.invite.err.used");
    if (e.code === "invite_not_open") return t("people.invite.err.notOpen");
    if (e.status === 404) return t("people.invite.err.gone");
  }
  return tryAgainText(e);
}

const WORD_KEY = { open: "people.invite.status.open", used: "people.invite.status.used", expired: "people.invite.status.expired" } as const satisfies Record<InviteRow["status"], string>;

export function Invites({ api, rooms, onSignedOut, agents }: {
  /** D116: agents a member may be let DM. */
  agents?: readonly GrantAgent[] | undefined;
  api: Api;
  rooms: readonly { id: string; title: string }[];
  onSignedOut: () => void;
}) {
  const tr = useT();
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
  // Board #232 [automapal-orcie-fe-4]: buttons that hide themselves hand focus on instead of dropping it on the page.
  // #251 [automapal-orcie-fe]: a failed send or save is tied to the picker and the button it is about.
  const errId = useId();
  const errRef = error ? errId : undefined;
  const focusAfter = useFocusAfter();
  const inRow = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "invite-row", rowAttr: "id" });

  const load = useCallback(async () => {
    try { setInvites(await api.invites()); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(inviteErrorText(e, "load"));
    }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  // #235 [automapal-orcie-fe]: set before the re-render that marks the page busy, so the revoke confirm turns back a press
  // that lands while another change is still out (it is aria-disabled, not disabled, so focus stays on it).
  const going = useRef(false);
  // D153 slice 2 [automapal-orcie-fe-2]: a 409 scope_confirm on create ("create") or edit (the invite's id) waits here for a yes.
  const [scopeAsk, setScopeAsk] = useState<{ where: string; view: ScopeConfirmView; again: (ids: readonly string[]) => void; cancel: () => void } | undefined>(undefined);
  async function run(f: () => Promise<unknown>, onScope?: (view: ScopeConfirmView) => void): Promise<boolean | "asked"> {
    going.current = true;
    setBusy(true); setError(undefined);
    try { await f(); await load(); return true; }
    catch (e) {
      const sc = onScope ? scopeConfirmOfError(e) : undefined;
      if (sc && onScope) { onScope(sc); return "asked"; }
      if (e instanceof SignedOutError) onSignedOut(); else { setError(inviteErrorText(e)); if (e instanceof ApiError && (e.code === "invite_used" || e.code === "invite_not_open")) { setEditing(undefined); await load(); } } return false; }
    finally { going.current = false; setBusy(false); }
  }
  async function create(ev: FormEvent) {
    ev.preventDefault();
    if (going.current || scopeAsk) return; // [automapal-orcie-fe-3] Enter in the email box while the card asks sends nothing
    const addr = email.trim();
    if (!addr) return;
    let url: string | undefined;
    const body = grants.body();
    await confirmed("create", (confirmScope) => api.createInvite({ email: addr, ...body, ...(confirmScope ? { confirmScope } : {}) }).then((r) => { url = r.joinUrl; }), () => {
      setEmail(""); setCreating(false); setCopied("");
      setMade(url ? { email: addr, url } : undefined);
      focusAfter({ testid: url ? "invite-join-url" : "invite-new" });
    }, () => focusAfter({ testid: "invite-email" }));
  }
  /** Sends `f`; a scope_confirm shows the agents, and yes sends again with exactly those ids (a stale list asks again). */
  async function confirmed(where: string, f: (confirmScope?: readonly string[]) => Promise<unknown>, done: () => void, failed: () => void, confirmScope?: readonly string[]): Promise<void> {
    const r = await run(() => f(confirmScope), (view) => {
      setScopeAsk({ where, view, again: (ids) => { void confirmed(where, f, done, failed, ids); }, cancel: failed });
      focusAfter({ testid: "scope-confirm-no" });
    });
    if (r === "asked") return;
    setScopeAsk(undefined);
    if (r) done(); else failed();
  }
  const scopeCard = (where: string) => scopeAsk && scopeAsk.where === where ? (
    <ScopeConfirm view={scopeAsk.view} busy={busy} onConfirm={() => { if (!going.current) scopeAsk.again(scopeIds(scopeAsk.view)); }}
      onCancel={() => { if (going.current) return; setScopeAsk(undefined); scopeAsk.cancel(); }} />
  ) : null;

  return (
    <section className="invites" data-testid="invites" aria-label={tr("people.invites")}>
      <h2>{tr("people.invites")}</h2>
      <p className="admin-sub">{tr("people.invites.lead")}</p>
      {error ? <p className="error" role="alert" data-testid="invite-error" id={errId}>{error}</p> : null}
      {made ? (
        <div className="link-made" data-testid="invite-made">
          <label htmlFor="invite-join-url"><strong>{tr("people.invite.sentTo", { email: made.email })}</strong></label>
          <p className="admin-sub">{tr("people.invite.passwordHint")}</p>
          <div className="row">
            <input id="invite-join-url" data-testid="invite-join-url" type="text" readOnly value={made.url} spellCheck={false} autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="primary" data-testid="invite-join-copy" onClick={() => { void Promise.resolve().then(() => copyText(made.url)).then(() => setCopied("ok"), () => setCopied("fail")); }}>{tr("common.copy")}</button>
          </div>
          <p className="admin-sub" data-testid="invite-join-once">{tr("people.invite.once")}</p>
          {/* Mounted before its text, so "Copied" is read out. */}
          <p className={copied === "ok" ? "admin-ok" : copied ? "error" : undefined} role="status" data-testid="invite-join-copied">{copied ? tr(copied === "ok" ? "people.copied" : "people.copyFailed") : ""}</p>
          <div className="req-options"><button type="button" data-testid="invite-join-done" onClick={() => { setMade(undefined); setCopied(""); focusAfter({ testid: "invite-new" }); }}>{tr("people.done")}</button></div>
        </div>
      ) : null}
      {creating ? (
        <form className="access-picker" data-testid="invite-form" onSubmit={(e) => void create(e)}>
          <label className="invite-email">{tr("people.invite.email")}
            <input type="email" data-testid="invite-email" value={email} readOnly={scopeAsk?.where === "create" || undefined} maxLength={320} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
          </label>
          {/* [automapal-orcie-fe-3] QA-1 of 1321: while the card asks, the picker and the address keep what it was asked about
              (Confirm resends that body), and the card's Cancel and Confirm are the only actions, as on the org form. */}
          <GrantsPicker name="invite" rooms={rooms} state={grants.state} onChange={grants.set} allowOwner={api.firstOwner} agents={agents} scopeAgents={agents} busy={busy || scopeAsk?.where === "create"} errorId={errRef} />
          {scopeCard("create")}
          {scopeAsk?.where === "create" ? null : <div className="req-options">
            <button type="submit" className="primary" data-testid="invite-create" aria-describedby={errRef} disabled={!busy && (email.trim() === "" || scopeIncomplete(grants.state))} aria-disabled={busy}>{tr("people.invite.send")}</button>
            <button type="button" data-testid="invite-cancel" aria-disabled={busy} onClick={() => { if (going.current) return; setCreating(false); setError(undefined); setScopeAsk(undefined); focusAfter({ testid: "invite-new" }); }}>{tr("common.cancel")}</button>
          </div>}
        </form>
      ) : <button type="button" className="primary" data-testid="invite-new" onClick={() => { setCreating(true); focusAfter({ testid: "invite-email" }); }}>{tr("people.invite.new")}</button>}
      {invites === undefined ? null : invites.length === 0 ? <p className="admin-note" data-testid="invite-empty">{tr("people.invite.empty")}</p> : (
        <ul className="admin-list">
          {invites.map((i) => (
            <li key={i.id} className="admin-row" data-testid="invite-row" data-id={i.id} data-status={i.status}>
              <div className="admin-main">
                <span className="admin-name" id={`invite-${i.id}-email`} data-testid="invite-email-text">{i.email}</span>
                <span className="admin-sub"><span data-testid="invite-status">{tr(WORD_KEY[i.status])}</span>{i.status === "open" ? ` · ${tr("people.expires", { when: until(i.expiresAt) })}` : ""}</span>
                {/* D153: a co-owner invite says what it makes them owner of. */}
                {i.coOwner ? <span className="admin-sub" data-testid="invite-owner-scope">{tr("people.tag.coOwner")}: {ownerScopeLine(i.ownerScope, agents)}</span> : null}
              </div>
              {editing === i.id ? scopeCard(i.id) : null}
              {i.status === "open" && editing === i.id && i.grants ? (
                <EditInvite invite={i} grants={i.grants} rooms={rooms} allowOwner={api.firstOwner} agents={agents} busy={busy} asking={scopeAsk?.where === i.id} errorId={errRef} onCancel={() => { setEditing(undefined); focusAfter(inRow(i.id, "invite-edit")); }}
                  onSave={async (body) => {
                    if (going.current) return;
                    await confirmed(i.id, (confirmScope) => api.editInvite(i.id, { ...body, ...(confirmScope ? { confirmScope } : {}) }),
                      () => { setEditing(undefined); focusAfter(inRow(i.id, "invite-edit")); }, () => focusAfter(inRow(i.id, "invite-edit-save")));
                  }} />
              ) : i.status === "open" ? (
                <div className="admin-actions">
                  {i.grants && confirming !== i.id ? <button type="button" data-testid="invite-edit" aria-describedby={`invite-${i.id}-email`} aria-disabled={busy} onClick={() => { if (going.current) return; setError(undefined); setEditing(i.id); focusAfter(inRow(i.id, `access-role-${i.grants?.choice ?? "member"}`)); }}>{tr("people.invite.edit")}</button> : null}
                  {confirming === i.id
                    ? <InlineConfirm ask={tr("people.invite.revokeAsk", { email: i.email })} cancelTestid="invite-revoke-cancel" busy={busy} onCancel={() => { setConfirming(undefined); focusAfter(inRow(i.id, "invite-revoke")); }}>
                        <button type="button" className="danger" data-testid="invite-revoke-confirm" aria-disabled={busy} onClick={() => {
                          if (going.current) return;
                          setConfirming(undefined);
                          void run(() => api.deleteInvite(i.id)).then((ok) => focusAfter(ok ? { testid: "invite-new" } : inRow(i.id, "invite-revoke")));
                        }}>{tr("people.revoke")}</button></InlineConfirm>
                    : <button type="button" data-testid="invite-revoke" aria-describedby={`invite-${i.id}-email`} aria-disabled={busy} onClick={() => { if (going.current) return; setConfirming(i.id); focusAfter(inRow(i.id, "invite-revoke-cancel")); }}>{tr("people.revokeDots")}</button>}
                  {/* The picker can't show these choices (a member who may not post, or agents), so there's no Edit…: say why (lead). */}
                  {!i.grants && confirming !== i.id ? <span className="admin-sub invite-edit-why" data-testid="invite-edit-why">{tr("people.invite.editWhy")}</span> : null}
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
function EditInvite({ invite, grants: from, rooms, allowOwner, agents, busy, asking = false, errorId, onCancel, onSave }: {
  invite: InviteRow;
  errorId?: string | undefined;
  /** [automapal-orcie-fe-3] QA-1 of 1321: a scope confirm for this edit is shown; the picker keeps what it asks about. */
  asking?: boolean;
  /** D153: the first owner may make it a co-owner invite, or change a co-owner invite's scope. */
  allowOwner: boolean;
  agents?: readonly GrantAgent[] | undefined;
  grants: NonNullable<InviteRow["grants"]>;
  rooms: readonly { id: string; title: string }[];
  busy: boolean;
  onCancel: () => void;
  onSave: (body: ReturnType<ReturnType<typeof useGrants>["body"]>) => Promise<void>;
}) {
  const tr = useT();
  // D153: a full co-owner sends `ownerScope: null` here, so narrowing and widening both save.
  const grants = useGrants(from.choice, { choice: from.choice, rooms: from.rooms.filter((r) => rooms.some((c) => c.id === r)), ownerScope: invite.ownerScope }, { clearScope: true });
  return (
    <form className="access-picker" data-testid="invite-edit-form" onSubmit={(e) => { e.preventDefault(); if (!busy && !asking) void onSave(grants.body()); }}>
      <p className="admin-sub">{tr("people.invite.editLead", { email: invite.email })}</p>
      <GrantsPicker name={`edit-${invite.id}`} rooms={rooms} state={grants.state} onChange={grants.set} allowOwner={allowOwner} scopeAgents={allowOwner ? agents ?? [] : undefined} busy={busy || asking} errorId={errorId} />
      {asking ? null : <div className="req-options">
        <button type="submit" className="primary" data-testid="invite-edit-save" disabled={!busy && scopeIncomplete(grants.state)} aria-disabled={busy} aria-describedby={errorId}>{tr("people.save")}</button>
        <button type="button" data-testid="invite-edit-cancel" aria-disabled={busy} onClick={() => { if (!busy) onCancel(); }}>{tr("common.cancel")}</button>
      </div>}
    </form>
  );
}
