// D98/D101: pairing with another Orcie by its cloud name. The sender invites from Settings → Other Orcies; the receiver accepts
// from Needs you (and sees the same card in Settings). Both sides show a 6-digit code their own server computed, which the two
// people compare outside Orcie before the receiver accepts. Wording is D98's, word for word. Plain JSX, text only.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useBusy } from "./busy";
import { ApiError, SignedOutError, type Api, type InviteView } from "./api";
import { checkName, NAME_MAX } from "./contract";
import { t, useT, type TKey } from "./i18n";
import { tryAgainText } from "./notEncrypted";

/** D98's words (English word for word), in the chosen language: read when used, so a language switch applies at once. */
const word = (key: TKey) => ({ get: () => t(key), enumerable: true });
export const INVITE_TEXT = Object.defineProperties({
  waiting: (name: string) => t("invite.waiting", { name }),
  wants: (name: string) => t("invite.wants", { name }),
  confirming: (name: string) => t("invite.confirming", { name }),
}, {
  label: word("invite.label"), placeholder: word("invite.placeholder"), button: word("invite.button"), linked: word("invite.linked"),
  readIt: word("invite.readIt"), checkIt: word("invite.checkIt"), compareOutside: word("invite.compareOutside"),
  publicAddress: word("invite.publicAddress"), notAccepted: word("invite.notAccepted"), failedSender: word("invite.failedSender"),
  failedReceiver: word("invite.failedReceiver"), ended: word("invite.ended"), blocked: word("invite.blocked"),
}) as {
  readonly label: string; readonly placeholder: string; readonly button: string; readonly linked: string;
  readonly waiting: (name: string) => string; readonly readIt: string; readonly wants: (name: string) => string; readonly checkIt: string;
  readonly compareOutside: string; readonly publicAddress: string; readonly confirming: (name: string) => string; readonly notAccepted: string;
  readonly failedSender: string; readonly failedReceiver: string; readonly ended: string; readonly blocked: string;
};

/** 403 `2fa_required` means "verify your two-step code": the app's two-step screen takes over, so no refusal line is left behind. */
const twoStep = (e: unknown) => e instanceof ApiError && e.code === "2fa_required";

export function inviteErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "invite_ended") return INVITE_TEXT.ended;
    if (e.code === "invite_blocked") return INVITE_TEXT.blocked;
    if (e.code === "already_open") return t("invite.err.alreadyOpen");
    if (e.code === "name_invalid") return t("invite.err.nameInvalid");
    if (e.code === "name_unknown" || e.code === "not_found") return t("invite.err.unknown");
    if (e.code === "self_invite") return t("invite.err.self");
    if (e.code === "rate_limited" || e.status === 429) return t("invite.err.rate");
    if (e.code === "cloud_unreachable") return t("invite.err.cloud");
    if (e.code === "not_registered") return t("invite.err.notRegistered");
    if (e.code === "no_name") return t("invite.err.noName");
  }
  return tryAgainText(e);
}

/** The code, large, with D98's lines under it. */
function CodeBlock({ code, lead, publicAddress, testId }: { code: string; lead: string; publicAddress: boolean; testId: string }) {
  const tr = useT();
  return (
    <div className="invite-code-block">
      <p className="invite-code" data-testid={testId} role="img" aria-label={tr("invite.codeLabel", { digits: code.split("").join(" ") })}>{code}</p>
      <p>{lead}</p>
      {publicAddress ? <p className="admin-sub" data-testid="invite-public-note">{INVITE_TEXT.publicAddress}</p> : null}
      <p className="admin-sub">{INVITE_TEXT.compareOutside}</p>
    </div>
  );
}

/** Polls this Orcie's invites while mounted. `undefined` = this server has no invite routes yet. */
function useInvites(api: Api, onSignedOut: () => void, pollMs: number, changes = 0) {
  const [invites, setInvites] = useState<readonly InviteView[] | undefined>(undefined);
  const load = useCallback(async () => {
    try { setInvites(await api.peerInvites()); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load, changes]);
  useEffect(() => {
    if (pollMs <= 0) return;
    const t = setInterval(() => { void load(); }, pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);
  return { invites, load };
}

/** The receiver's card: "{name} wants to connect…", the code, Accept and Decline; then the confirming and failed states. */
export function IncomingInvite({ invite, api, publicAddress, onDone, onSignedOut }: { invite: Extract<InviteView, { direction: "in" }>; api: Api; publicAddress: boolean; onDone: (how?: "accepted" | "declined") => void; onSignedOut: () => void }) {
  const tr = useT();
  // #448 [automapal-orcie-fe-4]: Accept and Decline say whose invite they answer, and a refusal is their description.
  const errorId = `${useId()}-error`;
  // #305 [automapal-orcie-fe-2]: a busy Accept or Decline keeps focus (aria-disabled) and sends once.
  const { busy, start, end } = useBusy();
  const [error, setError] = useState<string | undefined>(undefined);
  // [automapal-orcie-fe-3] Lead #370: Accept's buttons go once the card says it is confirming, so focus moves to that line.
  const confirming = useRef<HTMLParagraphElement>(null);
  const accepted = useRef(false);
  useEffect(() => {
    if (invite.state === "confirming" && accepted.current) { accepted.current = false; confirming.current?.focus(); }
  }, [invite.state]);
  async function act(f: () => Promise<void>, how: "accepted" | "declined") {
    if (!start()) return;
    setError(undefined);
    try { await f(); end(); accepted.current = how === "accepted"; onDone(how); }
    catch (e) { end(); if (e instanceof SignedOutError) onSignedOut(); else if (!twoStep(e)) setError(inviteErrorText(e)); }
  }
  return (
    <li className="invite-card" data-testid="invite-in" data-id={invite.id} data-state={invite.state}>
      {invite.state === "code" && invite.code ? <>
        <p><b>{INVITE_TEXT.wants(invite.name)}</b></p>
        <CodeBlock code={invite.code} lead={INVITE_TEXT.checkIt} publicAddress={publicAddress} testId="invite-in-code" />
        <div className="row">
          <button type="button" className="primary" data-testid="invite-accept" aria-disabled={busy}
            aria-label={tr("invite.acceptFrom", { name: invite.name })} aria-describedby={error ? errorId : undefined} onClick={() => void act(() => api.acceptInvite(invite.id), "accepted")}>{tr("invite.accept")}</button>
          <button type="button" data-testid="invite-decline" aria-disabled={busy}
            aria-label={tr("invite.declineFrom", { name: invite.name })} aria-describedby={error ? errorId : undefined} onClick={() => void act(() => api.declineInvite(invite.id), "declined")}>{tr("invite.decline")}</button>
        </div>
      </> : invite.state === "confirming" ? <>
        {/* D98 (lead, 4fea7d9e): after Accept only the sender can cancel; the row ends as paired or failed, or at expiry. */}
        <p data-testid="invite-confirming" ref={confirming} tabIndex={-1}>{INVITE_TEXT.confirming(invite.name)}</p>
      </> : invite.state === "failed" ? <p className="error" data-testid="invite-in-failed"><b>{invite.name}</b>: {INVITE_TEXT.failedReceiver}</p> : null}
      {error ? <p className="error" role="alert" id={errorId} data-testid="invite-error">{error}</p> : null}
    </li>
  );
}

/** Rows the receiver acts on or should read; paired and declined rows are gone (a paired Orcie is in the list of Other Orcies). */
export const showIncoming = (i: InviteView): i is Extract<InviteView, { direction: "in" }> => i.direction === "in" && (i.state === "code" || i.state === "confirming" || i.state === "failed");
/** A `code` row without a code (a malformed or old server answer) has nothing to compare, so it isn't offered for Accept. */
const actionable = (i: Extract<InviteView, { direction: "in" }>) => i.state !== "code" || i.code !== undefined;

/** Needs you: the invites waiting for this owner. Renders nothing when there are none or the server has no invite routes. */
export function IncomingInvites({ api, publicAddress, changes = 0, pollMs = 5000, onCount, onSignedOut }: { api: Api; publicAddress: boolean; changes?: number; pollMs?: number; onCount?: (n: number) => void; onSignedOut: () => void }) {
  const { invites, load } = useInvites(api, onSignedOut, pollMs, changes);
  const rows = (invites ?? []).filter(showIncoming).filter(actionable);
  const tr = useT();
  const waiting = rows.filter((i) => i.state === "code").length;
  useEffect(() => { onCount?.(waiting); }, [waiting, onCount]);
  // [automapal-orcie-fe-3] Lead #370: a declined card is gone, so focus goes to the next card's Accept, if one is left.
  // The focus waits for the render without the declined card, else it lands on that card's own Accept as it goes.
  const list = useRef<HTMLUListElement>(null);
  // #448 [automapal-orcie-fe-4]: with no card left, focus goes to the nearest focusable box round the section (Needs you's
  // panel) instead of the page, and a status line that stays in the page says the decline went through.
  const host = useRef<HTMLElement | null>(null);
  const [said, setSaid] = useState("");
  const [declined, setDeclined] = useState<{ id: string; name: string } | undefined>(undefined);
  const ids = rows.map((i) => i.id).join(",");
  useEffect(() => {
    if (declined === undefined || ids.split(",").includes(declined.id)) return;
    setDeclined(undefined);
    setSaid(t("invite.done.declined", { name: declined.name }));
    const next = list.current?.querySelector<HTMLElement>('[data-testid="invite-accept"]');
    if (next) next.focus(); else host.current?.closest<HTMLElement>("[tabindex]")?.focus();
  }, [declined, ids]);
  const done = async (i: InviteView, how?: "accepted" | "declined") => {
    if (how === "declined") { setSaid(""); setDeclined({ id: i.id, name: i.name }); }
    await load();
  };
  const status = <p className="sr-only" role="status" data-testid="invites-incoming-status">{said}</p>;
  if (rows.length === 0) return status;
  return (
    <>
      <section className="invite-section" data-testid="invites-incoming" aria-label={tr("invite.incomingLabel")} ref={(el) => { if (el?.parentElement) host.current = el.parentElement; }}>
        <ul className="invite-list" ref={list}>{rows.map((i) => <IncomingInvite key={i.id} invite={i} api={api} publicAddress={publicAddress} onDone={(how) => void done(i, how)} onSignedOut={onSignedOut} />)}</ul>
      </section>
      {status}
    </>
  );
}

/** One sent invite: waiting, then the code with Cancel, then gone once paired; "Not accepted" and failed say so. */
function OutgoingInvite({ invite, api, publicAddress, onDone, onSignedOut }: { invite: Extract<InviteView, { direction: "out" }>; api: Api; publicAddress: boolean; onDone: (how?: "cancelled") => void; onSignedOut: () => void }) {
  const tr = useT();
  const { busy, start, end } = useBusy();
  const [error, setError] = useState<string | undefined>(undefined);
  // #448 [automapal-orcie-fe-4]: Cancel says which invite it takes back, and a refusal is its description.
  const errorId = `${useId()}-error`;
  async function cancel() {
    if (!start()) return;
    setError(undefined);
    try { await api.cancelInvite(invite.id); end(); onDone("cancelled"); }
    catch (e) { end(); if (e instanceof SignedOutError) onSignedOut(); else if (!twoStep(e)) setError(inviteErrorText(e)); }
  }
  const open = invite.state === "waiting" || invite.state === "code";
  return (
    <li className="invite-card" data-testid="invite-out" data-id={invite.id} data-state={invite.state}>
      {invite.state === "waiting" || (invite.state === "code" && !invite.code) ? <p data-testid="invite-waiting">{INVITE_TEXT.waiting(invite.name)}</p>
        : invite.state === "code" && invite.code ? <>
          <p><b>{invite.name}</b></p>
          <CodeBlock code={invite.code} lead={INVITE_TEXT.readIt} publicAddress={publicAddress} testId="invite-out-code" />
        </>
        : invite.state === "not_accepted" ? <p data-testid="invite-not-accepted"><b>{invite.name}</b>: {INVITE_TEXT.notAccepted}</p>
        : invite.state === "failed" ? <p className="error" data-testid="invite-out-failed"><b>{invite.name}</b>: {INVITE_TEXT.failedSender}</p> : null}
      {open ? <div className="row"><button type="button" data-testid="invite-cancel" aria-disabled={busy}
        aria-label={tr("invite.cancelTo", { name: invite.name })} aria-describedby={error ? errorId : undefined} onClick={() => void cancel()}>{tr("common.cancel")}</button></div> : null}
      {error ? <p className="error" role="alert" id={errorId} data-testid="invite-error">{error}</p> : null}
    </li>
  );
}

/** Settings → Other Orcies: the invite field, this Orcie's sent invites, and any invite waiting for this owner. */
export function InviteSection({ api, publicAddress, changes = 0, pollMs = 5000, onPaired, onSignedOut, liveRelayNames = [] }: {
  api: Api; publicAddress: boolean; changes?: number; pollMs?: number; onPaired?: () => void; onSignedOut: () => void;
  /** The names of the peers at `relay:<name>` (api.peers() already drops cut ones): a paired invite is "linked" only while its peer is (QA on 0b58d6ec). */
  liveRelayNames?: readonly string[];
}) {
  const tr = useT();
  const { invites, load } = useInvites(api, onSignedOut, pollMs, changes);
  const [name, setName] = useState("");
  const { busy, start, end } = useBusy();
  const [error, setError] = useState<string | undefined>(undefined);
  // #305 [automapal-orcie-fe-2]: a refused name puts focus back in the field next to the error.
  const field = useRef<HTMLInputElement>(null);
  // [automapal-orcie-fe-3] Lead #370: a sent, declined or cancelled invite is said in a status line that is always there, and focus
  // goes back to the name field (Invite turns disabled once the field is empty; a declined or cancelled card is gone).
  const [said, setSaid] = useState("");
  const settled = async (text: string) => {
    setSaid("");
    await load();
    setSaid(text);
    field.current?.focus();
  };
  const paired = (invites ?? []).filter((i) => i.state === "paired").map((i) => i.id).join(",");
  // A pairing that completes shows up in the list of Other Orcies, so that list reloads.
  useEffect(() => { if (paired) onPaired?.(); }, [paired, onPaired]);
  if (invites === undefined) return null;
  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim().toLowerCase();
    setError(undefined);
    // The contract's own rule, the one the cloud applies. A reserved name can't belong to any Orcie, so it reads as unknown.
    const check = checkName(n);
    if (check !== "ok") { setError(inviteErrorText(new ApiError(400, check === "name_reserved" ? "name_unknown" : "name_invalid"))); field.current?.focus(); return; }
    if (!start()) return;
    setSaid("");
    try { await api.sendInvite(n); setName(""); await settled(INVITE_TEXT.waiting(n)); }
    catch (err) { if (err instanceof SignedOutError) onSignedOut(); else if (!twoStep(err)) { setError(inviteErrorText(err)); field.current?.focus(); } }
    finally { end(); }
  }
  const out = invites.filter((i): i is Extract<InviteView, { direction: "out" }> => i.direction === "out" && i.state !== "paired" && i.state !== "cancelled");
  const incoming = invites.filter(showIncoming).filter(actionable);
  // Commander's D101 walk: after Accept, the section showed only the empty name box. Each Orcie this one paired with by invite
  // gets one line here, pointing at the list of Other Orcies below, where it can be checked or cut.
  const linked = [...new Set(invites.filter((i) => i.state === "paired" && liveRelayNames.includes(i.name)).map((i) => i.name))];
  return (
    <div className="invite-section" data-testid="invite-section">
      <form className="invite-form" onSubmit={(e) => void submit(e)}>
        <label htmlFor="invite-name">{INVITE_TEXT.label}</label>
        {linked.length > 0 ? <ul className="invite-list">{linked.map((n) => <li key={n} className="admin-ok" data-testid="invite-linked"><b>{n}</b>: {INVITE_TEXT.linked}</li>)}</ul> : null}
        <div className="row">
          <input id="invite-name" ref={field} data-testid="invite-name" value={name} maxLength={NAME_MAX} placeholder={INVITE_TEXT.placeholder} autoComplete="off" autoCapitalize="none" spellCheck={false}
            aria-invalid={error !== undefined} aria-describedby={error ? "invite-form-error" : undefined}
            onChange={(e) => { setName(e.target.value.toLowerCase()); setError(undefined); }} />
          <button type="submit" className="primary" data-testid="invite-send" disabled={!busy && name.trim() === ""} aria-disabled={busy}>{busy ? tr("invite.inviting") : INVITE_TEXT.button}</button>
        </div>
        {error ? <p className="error" role="alert" id="invite-form-error" data-testid="invite-form-error">{error}</p> : null}
        <p className="sr-only" role="status" data-testid="invite-status">{said}</p>
      </form>
      {incoming.length > 0 ? <ul className="invite-list">{incoming.map((i) => <IncomingInvite key={i.id} invite={i} api={api} publicAddress={publicAddress}
        onDone={(how) => void (how === "declined" ? settled(tr("invite.done.declined", { name: i.name })) : load())} onSignedOut={onSignedOut} />)}</ul> : null}
      {out.length > 0 ? <ul className="invite-list">{out.map((i) => <OutgoingInvite key={i.id} invite={i} api={api} publicAddress={publicAddress}
        onDone={() => void settled(tr("invite.done.cancelled", { name: i.name }))} onSignedOut={onSignedOut} />)}</ul> : null}
    </div>
  );
}
