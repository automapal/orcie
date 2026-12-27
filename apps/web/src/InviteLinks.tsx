// D113: invite links. The owner makes a link for anyone who has it (not tied to an email; that's D78's Invites above), picks how
// many people may use it (1, the default, up to 25), how long it lasts (1-30 days, 7 by default), and what they get, with the same
// picker as an invite. The link is shown once, right after it's made: only the server's create answer holds the token, and this
// page keeps it in memory until Done. The list never shows a token. A multi-use link queues each joiner in "Let in" unless the
// owner ticked "Let them in without asking"; a single-use link counts as the owner's approval (server rule).
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { tryAgainText } from "./notEncrypted";
import { copyText } from "./copyText";
import { ApiError, SignedOutError, type Api, type InviteLinkCreated, type InviteLinkRow, type InviteLinkState, type ScopeConfirmView } from "./api";
import { ScopeConfirm, scopeConfirmOfError, scopeIds } from "./ScopeConfirm";
import { GrantsPicker, scopeIncomplete, useGrants, type GrantAgent } from "./GrantsPicker";
import { ownerScopeLine } from "./ownerScopeText";
import { until } from "./relativeTime";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { InlineConfirm } from "./InlineConfirm";
import { useBusy } from "./busy";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";

export const LINK_DAYS = [1, 3, 7, 14, 30] as const;
export const LINK_MAX_USES = 25;

/** D140: read in the current language each time. */
export const LINK_TEXT = {
  get title() { return t("people.links.title"); },
  get lead() { return t("people.links.lead"); },
  get once() { return t("people.links.once"); },
  get copied() { return t("people.copied"); },
  get copyFailed() { return t("people.links.copyFailed"); },
  get unavailable() { return t("people.links.unavailable"); },
  get queueNote() { return t("people.links.queueNote"); },
  get autoNote() { return t("people.links.autoNote"); },
};

export function linkErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_grants") return t("people.err.badGrants");
    if (e.code === "bad_scope") return t("people.err.badScope");
    if (e.code === "bad_uses" || e.code === "bad_days") return t("people.links.err.range", { max: LINK_MAX_USES });
    if (e.status === 404) return t("people.links.err.gone");
  }
  return tryAgainText(e);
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
const STATE_KEY = { active: "people.links.state.active", used_up: "people.links.state.usedUp", expired: "people.invite.status.expired", revoked: "people.links.state.revoked" } as const satisfies Record<LinkState, string>;

/** Commander on 14c10984: "0 rooms" read like a mistake. */
export function roomsWord(n: number): string { return n === 0 ? t("people.links.noRooms") : t("people.links.rooms", { count: n }); }

export function usesLine(l: Pick<InviteLinkRow, "uses" | "used">): string {
  return l.uses === 1 ? t(l.used ? "people.links.singleUsed" : "people.links.single") : t("people.links.usedOf", { used: l.used, uses: l.uses });
}

export function InviteLinks({ api, rooms, onSignedOut, agents }: { api: Api; rooms: readonly { id: string; title: string }[]; onSignedOut: () => void; agents?: readonly GrantAgent[] | undefined }) {
  const tr = useT();
  const [links, setLinks] = useState<readonly InviteLinkRow[] | undefined | null>(null); // null: loading; undefined: not served
  const [error, setError] = useState<string | undefined>(undefined);
  // #251 [automapal-orcie-fe]: a failed create is tied to the picker and to Create.
  const errId = useId();
  const errRef = error ? errId : undefined;
  const [creating, setCreating] = useState(false);
  const [several, setSeveral] = useState(false);
  const [uses, setUses] = useState(5);
  const [days, setDays] = useState<number>(7);
  const [auto, setAuto] = useState(false);
  const [made, setMade] = useState<InviteLinkCreated | undefined>(undefined);
  const [copy, setCopy] = useState<"" | "ok" | "failed">("");
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  // [automapal-orcie-fe-3] Lead #370: what the last revoke did, in a live region that is always there (the row it came from goes).
  const [said, setSaid] = useState("");
  // #305 [automapal-orcie-fe-2]: busy buttons keep focus (aria-disabled) and act once.
  const { busy, start, end, isBusy } = useBusy();
  // D153 slice 2 [automapal-orcie-fe-2]: a 409 scope_confirm names the agents; yes sends the same link again with those ids.
  const [scopeAsk, setScopeAsk] = useState<ScopeConfirmView | undefined>(undefined);
  const grants = useGrants("member", undefined, { agents: agents !== undefined });
  // D115: an owner link is single-use only (the server refuses more).
  const multi = several && grants.state.choice !== "owner";
  const linkField = useRef<HTMLInputElement>(null);
  // Board #232 [automapal-orcie-fe-4]: buttons that hide themselves hand focus on instead of dropping it on the page.
  const focusAfter = useFocusAfter();
  const inRow = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "link-row", rowAttr: "id" });

  const load = useCallback(async () => {
    try { setLinks(await api.inviteLinks()); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setLinks([]); setError(linkErrorText(e)); } }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  if (links === undefined) return null; // the server doesn't serve links yet

  async function create(ev: FormEvent | undefined, confirmScope?: readonly string[]) {
    ev?.preventDefault();
    if (ev && scopeAsk) return; // [automapal-orcie-fe-3] QA-1 of 1321: Enter while the card asks sends nothing
    if (!start()) return;
    setError(undefined);
    const n = multi ? Math.min(Math.max(Math.trunc(uses) || 2, 2), LINK_MAX_USES) : 1;
    try {
      const r = await api.createInviteLink({ uses: n, days, ...(n > 1 && auto ? { letInWithoutAsking: true } : {}), ...grants.body(), ...(confirmScope ? { confirmScope } : {}) });
      setScopeAsk(undefined); setMade(r); setCopy(""); setCreating(false); setSeveral(false); setAuto(false); setDays(7);
      focusAfter({ testid: "link-url" });
      await load();
    } catch (e) {
      const sc = scopeConfirmOfError(e);
      if (sc) { setScopeAsk(sc); focusAfter({ testid: "scope-confirm-no" }); }
      else { setScopeAsk(undefined); if (e instanceof SignedOutError) onSignedOut(); else { setError(linkErrorText(e)); focusAfter({ testid: "link-create" }); } }
    }
    finally { end(); }
  }
  async function revoke(id: string) {
    if (!start()) return;
    // [automapal-orcie-fe-3] Lead #370: the confirm strip stays (its Cancel aria-disabled) until the answer, so focus stays on Revoke.
    setError(undefined); setSaid("");
    try { await api.revokeInviteLink(id); await load(); setConfirming(undefined); setSaid(tr("people.links.done.revoked")); focusAfter({ testid: "link-new" }); }
    catch (e) { setConfirming(undefined); if (e instanceof SignedOutError) onSignedOut(); else { setError(linkErrorText(e)); await load(); focusAfter(inRow(id, "link-revoke")); } }
    finally { end(); }
  }
  function copyLink() {
    if (!made) return;
    // [automapal-orcie-fe-3] Lead #370: cleared first, so a second Copy is read out again; a failed copy puts focus in the
    // link, selected, as its message asks.
    const fallback = () => { linkField.current?.focus(); linkField.current?.select(); setCopy("failed"); };
    setCopy("");
    copyText(made.url).then(() => setCopy("ok"), fallback);
  }

  return (
    <section className="invite-links" data-testid="invite-links" aria-label={LINK_TEXT.title}>
      <h2>{LINK_TEXT.title}</h2>
      <p className="admin-sub">{LINK_TEXT.lead}</p>
      {error ? <p className="error" role="alert" data-testid="link-error" id={errId}>{error}</p> : null}
      <p className="sr-only" role="status" data-testid="link-status">{said}</p>
      {made ? (
        <div className="link-made" data-testid="link-made">
          <label htmlFor="link-url"><strong>{tr("people.links.yours")}</strong></label>
          <div className="row">
            <input id="link-url" ref={linkField} data-testid="link-url" type="text" readOnly value={made.url} spellCheck={false} autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="primary" data-testid="link-copy" onClick={copyLink}>{tr("common.copy")}</button>
          </div>
          <p className="admin-sub" data-testid="link-once">{LINK_TEXT.once}</p>
          <p className="admin-sub" data-testid="link-made-meta">{usesLine(made)} · {tr("people.expires", { when: until(made.expiresAt) })}{made.uses > 1 ? ` · ${made.letInWithoutAsking ? LINK_TEXT.autoNote : LINK_TEXT.queueNote}` : ""}</p>
          {/* Mounted before its text, so "Copied" is read out. */}
          <p className={copy === "ok" ? "admin-ok" : copy ? "error" : undefined} role="status" data-testid="link-copied">{copy === "ok" ? LINK_TEXT.copied : copy ? LINK_TEXT.copyFailed : ""}</p>
          <div className="req-options"><button type="button" data-testid="link-done" onClick={() => { setMade(undefined); setCopy(""); focusAfter({ testid: "link-new" }); }}>{tr("people.done")}</button></div>
        </div>
      ) : creating ? (
        <form className="access-picker" data-testid="link-form" onSubmit={(e) => void create(e)}>
          <fieldset>
            <legend>{tr("people.links.who")}</legend>
            <label><input type="radio" name="link-uses" data-testid="link-single" checked={!multi} onChange={() => setSeveral(false)} /> {tr("people.links.one")}</label>
            <label><input type="radio" name="link-uses" data-testid="link-several" checked={multi} disabled={grants.state.choice === "owner"} onChange={() => setSeveral(true)} /> {rich(tr("people.links.several"), { n: (
              <input type="number" className="link-count" data-testid="link-uses" aria-label={tr("people.links.howMany")} min={2} max={LINK_MAX_USES} value={uses} disabled={!multi}
                onChange={(e) => setUses(Number(e.target.value))} />) })}</label>
            {multi ? <label className="link-auto"><input type="checkbox" data-testid="link-auto" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> {tr("people.links.auto")}</label> : null}
            {multi ? <p className="req-meta" data-testid="link-approval-note">{auto ? LINK_TEXT.autoNote : LINK_TEXT.queueNote}</p> : null}
          </fieldset>
          <label className="link-days">{rich(tr("people.links.expiresAfter"), { days: (
            <select data-testid="link-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {LINK_DAYS.map((d) => <option key={d} value={d}>{tr("people.links.days", { count: d })}</option>)}
            </select>) })}
          </label>
          {/* [automapal-orcie-fe-3] QA-1 of 1321: while the card asks, the picker keeps what it asks about and the card's Cancel and
              Confirm are the only actions. */}
          <GrantsPicker name="link" rooms={rooms} state={grants.state} onChange={grants.set} allowOwner={api.firstOwner} agents={agents} scopeAgents={agents} busy={busy || !!scopeAsk} errorId={errRef} />
          {scopeAsk ? <ScopeConfirm view={scopeAsk} busy={busy} onConfirm={() => void create(undefined, scopeIds(scopeAsk))}
            onCancel={() => { if (isBusy()) return; setScopeAsk(undefined); focusAfter({ testid: "link-create" }); }} /> : null}
          {scopeAsk ? null : <div className="req-options">
            <button type="submit" className="primary" data-testid="link-create" aria-describedby={errRef} disabled={!busy && ((multi && !(uses >= 2 && uses <= LINK_MAX_USES)) || scopeIncomplete(grants.state))} aria-disabled={busy}>{tr("people.links.create")}</button>
            <button type="button" data-testid="link-cancel" aria-disabled={busy} onClick={() => { if (isBusy()) return; setCreating(false); setError(undefined); setScopeAsk(undefined); focusAfter({ testid: "link-new" }); }}>{tr("common.cancel")}</button>
          </div>}
        </form>
      ) : <button type="button" className="primary" data-testid="link-new" onClick={() => { setCreating(true); focusAfter({ testid: "link-single" }); }}>{tr("people.links.new")}</button>}
      {links === null ? <p className="admin-note" role="status" data-testid="link-loading">{tr("common.loading")}</p> : links.length === 0 ? <p className="admin-note" data-testid="link-empty">{tr("people.links.empty")}</p> : (
        <ul className="admin-list">
          {links.map((l) => {
            const st = linkState(l);
            return (
              <li key={l.id} className="admin-row" data-testid="link-row" data-id={l.id} data-state={st}>
                <div className="admin-main">
                  <span className="admin-name" id={`link-${l.id}-uses`} data-testid="link-uses-text">{usesLine(l)}</span>
                  <span className="admin-sub"><span data-testid="link-state">{tr(STATE_KEY[st])}</span>{st === "active" ? ` · ${tr("people.expires", { when: until(l.expiresAt) })}` : ""}
                    {/* D153: a co-owner link says what it makes them owner of. */}
                    {l.role === "owner" ? <> · <span data-testid="link-owner-scope">{l.ownerScope ? `${tr("people.links.coOwner")}: ${ownerScopeLine(l.ownerScope, agents)}` : tr("people.links.coOwner")}</span></> : ` · ${tr("people.links.access", { access: tr(l.role === "viewer" ? "people.scope.readOnly" : "people.links.readSend"), rooms: roomsWord(l.rooms.length) })}`}
                    {l.uses > 1 ? ` · ${tr(l.letInWithoutAsking ? "people.links.noAsking" : "people.links.youLetIn")}` : ""}</span>
                </div>
                {st === "active" ? (
                  <div className="admin-actions">
                    {confirming === l.id
                      ? <InlineConfirm ask={tr("people.links.revokeAsk")} cancelTestid="link-revoke-cancel" busy={busy} onCancel={() => { if (isBusy()) return; setConfirming(undefined); focusAfter(inRow(l.id, "link-revoke")); }}>
                          <button type="button" className="danger" data-testid="link-revoke-confirm" aria-disabled={busy} onClick={() => void revoke(l.id)}>{tr("people.revoke")}</button></InlineConfirm>
                      : <button type="button" data-testid="link-revoke" aria-describedby={`link-${l.id}-uses`} aria-disabled={busy} onClick={() => { if (isBusy()) return; setConfirming(l.id); focusAfter(inRow(l.id, "link-revoke-cancel")); }}>{tr("people.revokeDots")}</button>}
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
