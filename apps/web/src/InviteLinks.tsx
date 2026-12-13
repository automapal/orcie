// D113: invite links. The owner makes a link for anyone who has it (not tied to an email; that's D78's Invites above), picks how
// many people may use it (1, the default, up to 25), how long it lasts (1-30 days, 7 by default), and what they get, with the same
// picker as an invite. The link is shown once, right after it's made: only the server's create answer holds the token, and this
// page keeps it in memory until Done. The list never shows a token. A multi-use link queues each joiner in "Let in" unless the
// owner ticked "Let them in without asking"; a single-use link counts as the owner's approval (server rule).
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api, type InviteLinkCreated, type InviteLinkRow, type InviteLinkState } from "./api";
import { GrantsPicker, useGrants, type GrantAgent } from "./GrantsPicker";
import { until } from "./relativeTime";

export const LINK_DAYS = [1, 3, 7, 14, 30] as const;
export const LINK_MAX_USES = 25;

export const LINK_TEXT = {
  title: "Invite links",
  lead: "A link anyone can use to join, without knowing their email first. They sign in with Google or set an email and password. You choose how many people may use it, for how long, and what they can do.",
  once: "Copy it now: you won't see this link again. Anyone who has it can use it until it's used up, expires or you revoke it.",
  copied: "Copied.",
  copyFailed: "Couldn't copy. Select the link and copy it yourself.",
  unavailable: "Invite links aren't available here. This Orcie's server may need an update.",
  queueNote: "Each person waits in Let in until you let them in.",
  autoNote: "Each person gets in straight away with these choices.",
} as const;

export function linkErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_grants") return "Those choices weren't accepted. Check them and try again.";
    if (e.code === "bad_uses" || e.code === "bad_days") return `Pick 1 to ${LINK_MAX_USES} people and 1 to 30 days.`;
    if (e.status === 404) return "That link no longer exists.";
  }
  return "That didn't work. Try again.";
}

export type LinkState = InviteLinkState;
/** The server's `state` (D113); worked out from the counts and dates only when an older server leaves it out. */
export function linkState(l: InviteLinkRow, now = Date.now()): LinkState {
  if (l.state) return l.state;
  if (l.revoked) return "revoked";
  if (l.used >= l.uses) return "used_up";
  if (Date.parse(l.expiresAt) <= now) return "expired";
  return "active";
}
const STATE_WORD: Readonly<Record<LinkState, string>> = { active: "Active", used_up: "Used up", expired: "Expired", revoked: "Revoked" };

/** Commander on 14c10984: "0 rooms" read like a mistake. */
export function roomsWord(n: number): string { return n === 0 ? "no rooms yet" : n === 1 ? "1 room" : `${n} rooms`; }

export function usesLine(l: Pick<InviteLinkRow, "uses" | "used">): string {
  return l.uses === 1 ? (l.used ? "Single-use, used" : "Single-use") : `${l.used} of ${l.uses} used`;
}

export function InviteLinks({ api, rooms, onSignedOut, agents }: { api: Api; rooms: readonly { id: string; title: string }[]; onSignedOut: () => void; agents?: readonly GrantAgent[] | undefined }) {
  const [links, setLinks] = useState<readonly InviteLinkRow[] | undefined | null>(null); // null: loading; undefined: not served
  const [error, setError] = useState<string | undefined>(undefined);
  const [creating, setCreating] = useState(false);
  const [several, setSeveral] = useState(false);
  const [uses, setUses] = useState(5);
  const [days, setDays] = useState<number>(7);
  const [auto, setAuto] = useState(false);
  const [made, setMade] = useState<InviteLinkCreated | undefined>(undefined);
  const [copy, setCopy] = useState<"" | "ok" | "failed">("");
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const grants = useGrants("member", undefined, { agents: agents !== undefined });
  // D115: an owner link is single-use only (the server refuses more).
  const multi = several && grants.state.choice !== "owner";
  const linkField = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setLinks(await api.inviteLinks()); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setLinks([]); setError(linkErrorText(e)); } }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  if (links === undefined) return null; // the server doesn't serve links yet

  async function create(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true); setError(undefined);
    const n = multi ? Math.min(Math.max(Math.trunc(uses) || 2, 2), LINK_MAX_USES) : 1;
    try {
      const r = await api.createInviteLink({ uses: n, days, ...(n > 1 && auto ? { letInWithoutAsking: true } : {}), ...grants.body() });
      setMade(r); setCopy(""); setCreating(false); setSeveral(false); setAuto(false); setDays(7);
      await load();
    } catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError(linkErrorText(e)); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true); setError(undefined); setConfirming(undefined);
    try { await api.revokeInviteLink(id); await load(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setError(linkErrorText(e)); await load(); } }
    finally { setBusy(false); }
  }
  function copyLink() {
    if (!made) return;
    const fallback = () => { linkField.current?.select(); setCopy("failed"); };
    if (!navigator.clipboard) { fallback(); return; }
    navigator.clipboard.writeText(made.url).then(() => setCopy("ok"), fallback);
  }

  return (
    <section className="invite-links" data-testid="invite-links" aria-label={LINK_TEXT.title}>
      <h2>{LINK_TEXT.title}</h2>
      <p className="admin-sub">{LINK_TEXT.lead}</p>
      {error ? <p className="error" role="alert" data-testid="link-error">{error}</p> : null}
      {made ? (
        <div className="link-made" data-testid="link-made">
          <label htmlFor="link-url"><strong>Your link</strong></label>
          <div className="row">
            <input id="link-url" ref={linkField} data-testid="link-url" type="text" readOnly value={made.url} spellCheck={false} autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="primary" data-testid="link-copy" onClick={copyLink}>Copy</button>
          </div>
          <p className="admin-sub" data-testid="link-once">{LINK_TEXT.once}</p>
          <p className="admin-sub" data-testid="link-made-meta">{usesLine(made)} · expires {until(made.expiresAt)}{made.uses > 1 ? ` · ${made.letInWithoutAsking ? LINK_TEXT.autoNote : LINK_TEXT.queueNote}` : ""}</p>
          {copy ? <p className={copy === "ok" ? "admin-ok" : "error"} role="status" data-testid="link-copied">{copy === "ok" ? LINK_TEXT.copied : LINK_TEXT.copyFailed}</p> : null}
          <div className="req-options"><button type="button" data-testid="link-done" onClick={() => { setMade(undefined); setCopy(""); }}>Done</button></div>
        </div>
      ) : creating ? (
        <form className="access-picker" data-testid="link-form" onSubmit={(e) => void create(e)}>
          <fieldset>
            <legend>Who can use it</legend>
            <label><input type="radio" name="link-uses" data-testid="link-single" checked={!multi} onChange={() => setSeveral(false)} /> One person (the link then counts as you letting them in)</label>
            <label><input type="radio" name="link-uses" data-testid="link-several" checked={multi} disabled={grants.state.choice === "owner"} onChange={() => setSeveral(true)} /> Several people, up to{" "}
              <input type="number" className="link-count" data-testid="link-uses" aria-label="How many people" min={2} max={LINK_MAX_USES} value={uses} disabled={!multi}
                onChange={(e) => setUses(Number(e.target.value))} /></label>
            {multi ? <label className="link-auto"><input type="checkbox" data-testid="link-auto" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Let them in without asking</label> : null}
            {multi ? <p className="req-meta" data-testid="link-approval-note">{auto ? LINK_TEXT.autoNote : LINK_TEXT.queueNote}</p> : null}
          </fieldset>
          <label className="link-days">Expires after{" "}
            <select data-testid="link-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {LINK_DAYS.map((d) => <option key={d} value={d}>{d === 1 ? "1 day" : `${d} days`}</option>)}
            </select>
          </label>
          <GrantsPicker name="link" rooms={rooms} state={grants.state} onChange={grants.set} allowOwner={api.firstOwner} agents={agents} />
          <div className="req-options">
            <button type="submit" className="primary" data-testid="link-create" disabled={busy || (multi && !(uses >= 2 && uses <= LINK_MAX_USES))}>Make the link</button>
            <button type="button" data-testid="link-cancel" disabled={busy} onClick={() => { setCreating(false); setError(undefined); }}>Cancel</button>
          </div>
        </form>
      ) : <button type="button" className="primary" data-testid="link-new" onClick={() => setCreating(true)}>Make an invite link…</button>}
      {links === null ? null : links.length === 0 ? <p className="admin-note" data-testid="link-empty">No invite links yet.</p> : (
        <ul className="admin-list">
          {links.map((l) => {
            const st = linkState(l);
            return (
              <li key={l.id} className="admin-row" data-testid="link-row" data-state={st}>
                <div className="admin-main">
                  <span className="admin-name" data-testid="link-uses-text">{usesLine(l)}</span>
                  <span className="admin-sub"><span data-testid="link-state">{STATE_WORD[st]}</span>{st === "active" ? ` · expires ${until(l.expiresAt)}` : ""}
                    {l.role === "owner" ? " · co-owner" : ` · ${l.role === "viewer" ? "read only" : "read and send"}, ${roomsWord(l.rooms.length)}`}
                    {l.uses > 1 ? (l.letInWithoutAsking ? " · no asking" : " · you let each in") : ""}</span>
                </div>
                {st === "active" ? (
                  <div className="admin-actions">
                    {confirming === l.id
                      ? <span className="admin-confirm"><span>Revoke this link? Nobody new can use it.</span>
                          <button type="button" className="danger" data-testid="link-revoke-confirm" disabled={busy} onClick={() => void revoke(l.id)}>Revoke</button>
                          <button type="button" onClick={() => setConfirming(undefined)}>Cancel</button></span>
                      : <button type="button" data-testid="link-revoke" disabled={busy} onClick={() => setConfirming(l.id)}>Revoke…</button>}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
