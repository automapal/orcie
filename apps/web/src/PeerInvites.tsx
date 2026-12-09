// D98/D101: pairing with another Orcie by its cloud name. The sender invites from Settings → Other Orcies; the receiver accepts
// from Needs you (and sees the same card in Settings). Both sides show a 6-digit code their own server computed, which the two
// people compare outside Orcie before the receiver accepts. Wording is D98's, word for word. Plain JSX, text only.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api, type InviteView } from "./api";
import { checkName, NAME_MAX } from "./contract";

export const INVITE_TEXT = {
  label: "Link with another Orcie",
  placeholder: "Its name, like ann",
  button: "Invite",
  linked: "linked with this Orcie. It's in the list of Other Orcies below.",
  waiting: (name: string) => `Invite sent to ${name}. When they open it, a code will show here for you both to compare.`,
  readIt: "Read this code to them, or send it, so they can check it.",
  wants: (name: string) => `${name} wants to connect with your Orcie.`,
  checkIt: "Check this code matches the one on their screen before you accept.",
  compareOutside: "Compare it by phone, in person or in another app, not in an Orcie room.",
  publicAddress: "On your public address the cloud could change this code. It's a real check only when both of you read it at 127.0.0.1.",
  confirming: (name: string) => `Waiting for ${name} to finish pairing.`,
  notAccepted: "Not accepted",
  failedSender: "this pairing didn't work. Invite them again if you still want to connect.",
  failedReceiver: "this pairing didn't work. Ask them to invite you again.",
  ended: "This invite is no longer open.",
  blocked: "You can't invite this name right now.",
} as const;

/** 403 `2fa_required` means "verify your two-step code": the app's two-step screen takes over, so no refusal line is left behind. */
const twoStep = (e: unknown) => e instanceof ApiError && e.code === "2fa_required";

export function inviteErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "invite_ended") return INVITE_TEXT.ended;
    if (e.code === "invite_blocked") return INVITE_TEXT.blocked;
    if (e.code === "already_open") return "You already have an open invite with this Orcie.";
    if (e.code === "name_invalid") return "Use the other Orcie's name: 3 to 32 characters, a-z, 0-9 and -, not starting or ending with -.";
    if (e.code === "name_unknown" || e.code === "not_found") return "No Orcie uses that name.";
    if (e.code === "self_invite") return "That's this Orcie's own name.";
    if (e.code === "rate_limited" || e.status === 429) return "Too many invites today. Try again tomorrow.";
    if (e.code === "cloud_unreachable") return "The Automapal cloud can't be reached right now. Try again in a minute.";
    if (e.code === "not_registered") return "Connect this Orcie to the Automapal cloud first.";
    if (e.code === "no_name") return "Link this Orcie and claim a name in Settings before you invite another Orcie.";
  }
  return "That didn't work. Try again.";
}

/** The code, large, with D98's lines under it. */
function CodeBlock({ code, lead, publicAddress, testId }: { code: string; lead: string; publicAddress: boolean; testId: string }) {
  return (
    <div className="invite-code-block">
      <p className="invite-code" data-testid={testId} aria-label={`Code ${code.split("").join(" ")}`}>{code}</p>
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
export function IncomingInvite({ invite, api, publicAddress, onDone, onSignedOut }: { invite: Extract<InviteView, { direction: "in" }>; api: Api; publicAddress: boolean; onDone: () => void; onSignedOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  async function act(f: () => Promise<void>) {
    setBusy(true); setError(undefined);
    try { await f(); onDone(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else if (!twoStep(e)) setError(inviteErrorText(e)); }
    finally { setBusy(false); }
  }
  return (
    <li className="invite-card" data-testid="invite-in" data-id={invite.id} data-state={invite.state}>
      {invite.state === "code" && invite.code ? <>
        <p><b>{INVITE_TEXT.wants(invite.name)}</b></p>
        <CodeBlock code={invite.code} lead={INVITE_TEXT.checkIt} publicAddress={publicAddress} testId="invite-in-code" />
        <div className="row">
          <button type="button" className="primary" data-testid="invite-accept" disabled={busy} onClick={() => void act(() => api.acceptInvite(invite.id))}>Accept</button>
          <button type="button" data-testid="invite-decline" disabled={busy} onClick={() => void act(() => api.declineInvite(invite.id))}>Decline</button>
        </div>
      </> : invite.state === "confirming" ? <>
        {/* D98 (lead, 4fea7d9e): after Accept only the sender can cancel; the row ends as paired or failed, or at expiry. */}
        <p data-testid="invite-confirming">{INVITE_TEXT.confirming(invite.name)}</p>
      </> : invite.state === "failed" ? <p className="error" data-testid="invite-in-failed"><b>{invite.name}</b>: {INVITE_TEXT.failedReceiver}</p> : null}
      {error ? <p className="error" role="alert" data-testid="invite-error">{error}</p> : null}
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
  const waiting = rows.filter((i) => i.state === "code").length;
  useEffect(() => { onCount?.(waiting); }, [waiting, onCount]);
  if (rows.length === 0) return null;
  return (
    <section className="invite-section" data-testid="invites-incoming" aria-label="Invites from other Orcies">
      <ul className="invite-list">{rows.map((i) => <IncomingInvite key={i.id} invite={i} api={api} publicAddress={publicAddress} onDone={() => void load()} onSignedOut={onSignedOut} />)}</ul>
    </section>
  );
}

/** One sent invite: waiting, then the code with Cancel, then gone once paired; "Not accepted" and failed say so. */
function OutgoingInvite({ invite, api, publicAddress, onDone, onSignedOut }: { invite: Extract<InviteView, { direction: "out" }>; api: Api; publicAddress: boolean; onDone: () => void; onSignedOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  async function cancel() {
    setBusy(true); setError(undefined);
    try { await api.cancelInvite(invite.id); onDone(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else if (!twoStep(e)) setError(inviteErrorText(e)); }
    finally { setBusy(false); }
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
      {open ? <div className="row"><button type="button" data-testid="invite-cancel" disabled={busy} onClick={() => void cancel()}>Cancel</button></div> : null}
      {error ? <p className="error" role="alert" data-testid="invite-error">{error}</p> : null}
    </li>
  );
}

/** Settings → Other Orcies: the invite field, this Orcie's sent invites, and any invite waiting for this owner. */
export function InviteSection({ api, publicAddress, changes = 0, pollMs = 5000, onPaired, onSignedOut, liveRelayNames = [] }: {
  api: Api; publicAddress: boolean; changes?: number; pollMs?: number; onPaired?: () => void; onSignedOut: () => void;
  /** The names of the peers at `relay:<name>` (api.peers() already drops cut ones): a paired invite is "linked" only while its peer is (QA on 0b58d6ec). */
  liveRelayNames?: readonly string[];
}) {
  const { invites, load } = useInvites(api, onSignedOut, pollMs, changes);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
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
    if (check !== "ok") { setError(inviteErrorText(new ApiError(400, check === "name_reserved" ? "name_unknown" : "name_invalid"))); return; }
    setBusy(true);
    try { await api.sendInvite(n); setName(""); await load(); }
    catch (err) { if (err instanceof SignedOutError) onSignedOut(); else if (!twoStep(err)) setError(inviteErrorText(err)); }
    finally { setBusy(false); }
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
          <input id="invite-name" data-testid="invite-name" value={name} maxLength={NAME_MAX} placeholder={INVITE_TEXT.placeholder} autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={(e) => { setName(e.target.value.toLowerCase()); setError(undefined); }} />
          <button type="submit" className="primary" data-testid="invite-send" disabled={busy || name.trim() === ""}>{busy ? "Inviting…" : INVITE_TEXT.button}</button>
        </div>
        {error ? <p className="error" role="alert" data-testid="invite-form-error">{error}</p> : null}
      </form>
      {incoming.length > 0 ? <ul className="invite-list">{incoming.map((i) => <IncomingInvite key={i.id} invite={i} api={api} publicAddress={publicAddress} onDone={() => void load()} onSignedOut={onSignedOut} />)}</ul> : null}
      {out.length > 0 ? <ul className="invite-list">{out.map((i) => <OutgoingInvite key={i.id} invite={i} api={api} publicAddress={publicAddress} onDone={() => void load()} onSignedOut={onSignedOut} />)}</ul> : null}
    </div>
  );
}
