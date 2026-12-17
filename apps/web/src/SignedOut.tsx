import { useEffect, useState } from "react";
import { isJoinToken, type Api, type JoinInfo } from "./api";
import type { MemberSessionState, SigninOutcome } from "./contract";
import { Logo } from "./Icons";
import { PasswordJoinForm, PasswordSignIn } from "./Password";

// The fixed ?signin= codes (spec 04 section 1, D40). cloud_unreachable arrives with D40's contract; until then it is simply known here.
type Outcome = SigninOutcome | "cloud_unreachable" | "requests_full" | "link_unknown" | "already_member";
const OUTCOME_TEXT: Readonly<Record<Outcome, string>> = {
  failed: "Signing in with Google didn't work.",
  cloud_unreachable: "Signing in with Google didn't work: the Automapal cloud may be unreachable, so try again in a few minutes.",
  rate_limited: "Too many sign-in attempts. Try again later.",
  requests_full: "Too many requests to use this Orcie are waiting. Try again later.",
  disabled: "This account has been turned off by the owner of this Orcie.",
  // D113: after "Sign in with Google" on a /join link.
  link_unknown: "That invite link doesn't work any more: it was used up, expired or revoked. Ask whoever sent it for a new one.",
  already_member: "You already have access to this Orcie, so the invite link wasn't used. Sign in as usual.",
};

/** Read the fixed `?signin=` code a failed Google callback adds, then take it out of the address so a reload doesn't repeat it. */
export type { Outcome as SigninOutcomeCode };
export function takeSigninOutcome(): Outcome | undefined {
  const params = new URLSearchParams(window.location.search);
  // D113 (backend-dev-2's ad11ca3f): a refused invite link lands on /?join=already_member or /?join=link_unknown.
  const key = params.has("signin") ? "signin" : params.has("join") ? "join" : undefined;
  if (!key) return undefined;
  const code = params.get(key)!;
  params.delete(key);
  const rest = params.toString();
  window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
  if (key === "join") return code === "already_member" || code === "link_unknown" ? code : "link_unknown";
  return Object.prototype.hasOwnProperty.call(OUTCOME_TEXT, code) ? (code as Outcome) : "failed";
}

const SIGNED_IN_BEFORE = "orcie.signedInBefore";
const SIGNED_OUT_BY_HAND = "orcie.signedOutByHand";
/** Remember this browser has been signed in, so a later signed-out screen can say "ended" instead of "welcome". */
export function noteSignedIn(): void { try { window.localStorage.setItem(SIGNED_IN_BEFORE, "1"); window.sessionStorage.removeItem(SIGNED_OUT_BY_HAND); } catch { /* storage may be off */ } }
/** The owner pressed Sign out (not an expired or revoked session). */
export function noteSignedOutByHand(): void { try { window.sessionStorage.setItem(SIGNED_OUT_BY_HAND, "1"); } catch { /* storage may be off */ } }
function signedOutKind(): "first" | "by-hand" | "ended" {
  try {
    if (window.sessionStorage.getItem(SIGNED_OUT_BY_HAND) === "1") return "by-hand";
    return window.localStorage.getItem(SIGNED_IN_BEFORE) === "1" ? "ended" : "first";
  } catch { return "first"; }
}
/** Installed with Homebrew (the owner's Mac): `orcie` is on the PATH. From the Orcie folder otherwise. */
const SIGNIN_COMMAND = "orcie signin";
const SIGNIN_COMMAND_FOLDER = "./orcie signin";

/** Signed out: what Orcie is (first visit) or what happened, then how to get in, step by step (spec 04 section 1). */
export function SignedOut({ api, outcome, onSignedIn }: { api: Api; outcome?: Outcome | undefined; onSignedIn?: () => void }) {
  const [google, setGoogle] = useState(false);
  const [copied, setCopied] = useState<"" | "brew" | "folder">("");
  const kind = signedOutKind();
  useEffect(() => { Promise.resolve().then(() => api.authMethods()).then((m) => setGoogle(m.google)).catch(() => undefined); }, [api]);
  const copy = (which: "brew" | "folder") => { void navigator.clipboard?.writeText(which === "brew" ? SIGNIN_COMMAND : SIGNIN_COMMAND_FOLDER).then(() => { setCopied(which); setTimeout(() => setCopied(""), 2000); }).catch(() => undefined); };
  return (
    <main className="signed-out" data-testid="signed-out">
      <p className="so-brand"><Logo />Orcie</p>
      <h1>{kind === "first" ? "Sign in to Orcie" : kind === "by-hand" ? "You signed out" : "Your sign-in has ended"}</h1>
      {outcome ? <p className="error" role="alert" data-testid="signin-outcome">{OUTCOME_TEXT[outcome]}</p>
        : <p className="so-lead">{kind === "first" ? "Orcie runs your team of AI agents on your own computer. Sign in to meet them." : kind === "by-hand" ? "Your agents keep working while you're away." : "This happens after a long time away, or when the sign-in was ended from another device. Your agents and messages are all still here."}</p>}
      {google ? <p><a className="google-signin" data-testid="google-signin" href="/api/auth/google/start">Sign in with Google</a></p> : null}
      {onSignedIn ? <PasswordSignIn api={api} onSignedIn={onSignedIn} /> : null}
      <div className="so-card">
        <h2>{google ? "Are you the owner? Use a sign-in link" : "Get a sign-in link"}</h2>
        <ol className="so-steps">
          <li>On the computer running Orcie, open Terminal.</li>
          <li>Run <span className="so-cmd"><code>{SIGNIN_COMMAND}</code><button type="button" className="so-copy" data-testid="signin-copy" onClick={() => copy("brew")}>{copied === "brew" ? "Copied" : "Copy"}</button></span>
            <span className="so-alt" data-testid="signin-alt">Not installed with Homebrew? In the Orcie folder, run <span className="so-cmd"><code>{SIGNIN_COMMAND_FOLDER}</code><button type="button" className="so-copy" data-testid="signin-copy-folder" onClick={() => copy("folder")}>{copied === "folder" ? "Copied" : "Copy"}</button></span></span></li>
          <li>Open the link it prints, in this browser. Each link works once, within 10 minutes.</li>
        </ol>
      </div>
    </main>
  );
}

/** What a signed-in member who can't use the app yet sees (D78). The words never name the owner: the address is the one the
 * person typed, taken from the browser. `status` comes from the session body; a body without one is treated as pending. */
export function WaitingScreen({ onSignOut, onRecheck, recheckMs = 15_000, state, host = window.location.host }: { onSignOut: () => void; onRecheck?: () => void; recheckMs?: number; state?: Pick<MemberSessionState, "status" | "retryAfter"> | undefined; host?: string }) {
  // Look again now and then, so approval shows without a reload.
  useEffect(() => {
    if (!onRecheck || recheckMs <= 0) return;
    const t = setInterval(onRecheck, recheckMs);
    return () => clearInterval(t);
  }, [onRecheck, recheckMs]);
  const denied = state?.status === "denied";
  return (
    <main className="signed-out" data-testid="waiting-approval" data-status={denied ? "denied" : "pending"}>
      <h1>{denied ? "Your request wasn't approved" : "Waiting to be let in"}</h1>
      {denied
        ? <p data-testid="waiting-denied">The owner of {host} did not approve this sign-in.{state?.retryAfter !== undefined ? ` You can ask again ${retryText(state.retryAfter)}.` : ""}</p>
        : <p data-testid="waiting-lead">Waiting for the owner of {host} to let you in. You're signed in, and you'll see conversations as soon as they approve you.</p>}
      <button type="button" className="link" data-testid="waiting-signout" onClick={onSignOut}>Sign out</button>
    </main>
  );
}

/**
 * Commander (resume plan, item 3): the session is valid but this Orcie refuses it (403 other than the two-step prompt: a member
 * denied or not yet let in, or an account with no place here). Say so, with Sign out, instead of "Loading…" for ever.
 */
export function NoAccessScreen({ onSignOut, code, host = window.location.host }: { onSignOut: () => void; code?: string | undefined; host?: string }) {
  return (
    <main className="signed-out" data-testid="no-access" data-code={code ?? ""}>
      <h1>No access</h1>
      <p data-testid="no-access-lead">{code === "denied" ? `The owner of ${host} did not let this account in.`
        : code === "pending" ? `This account is waiting for the owner of ${host} to let it in.`
        : `This account can't open ${host}. Ask its owner for access, or sign in with another account.`}</p>
      <button type="button" className="primary" data-testid="no-access-signout" onClick={onSignOut}>Sign out</button>
    </main>
  );
}

/**
 * Owner bug on 0.1.101 (D136): the owner opened the home-network address before two-step sign-in was set up. Over any address
 * but this computer's own, Orcie needs two-step, and setting it up shows its secret, so it happens on the computer Orcie runs
 * on (over the home network it is refused: unencrypted). The first load then answers 403 `2fa_setup_required`: say exactly
 * that and how, never "No access". Plain text only. Author: automapal-frontend-dev.
 */
export const SETUP_TWO_STEP_TEXT = {
  heading: "Set up two-step sign-in first",
  lead: "Over this address Orcie asks for your two-step code, and two-step sign-in isn't set up yet. Set it up on the computer Orcie runs on first.",
  lan: "It can't be set up over the home network: this address isn't encrypted, and setting it up shows its secret.",
  after: "When it's set up, sign in here again.",
} as const;
export function SetupTwoStepFirstScreen({ onRetry, onSignOut, lan = false }: { onRetry: () => void; onSignOut: () => void; lan?: boolean }) {
  return (
    <main className="signed-out" data-testid="setup-two-step-first">
      <h1>{SETUP_TWO_STEP_TEXT.heading}</h1>
      <p data-testid="setup-two-step-lead">{SETUP_TWO_STEP_TEXT.lead}</p>
      {lan ? <p data-testid="setup-two-step-lan">{SETUP_TWO_STEP_TEXT.lan}</p> : null}
      <p data-testid="setup-two-step-how">On that computer, run <code>orcie signin</code> (<code>sudo orcie signin</code> on a server install) and open the link it prints in a browser there. Then choose Set up two-factor in the sidebar.</p>
      <p className="admin-sub">On a server without a screen, forward its port over SSH from your own computer (<code>ssh -L PORT:127.0.0.1:PORT you@server</code>, with the port from the link) and open the link there.</p>
      <p>{SETUP_TWO_STEP_TEXT.after}</p>
      <div className="row">
        <button type="button" className="primary" data-testid="setup-two-step-retry" onClick={onRetry}>Try again</button>
        <button type="button" className="link" data-testid="setup-two-step-signout" onClick={onSignOut}>Sign out</button>
      </div>
    </main>
  );
}

/** The first load failed for another reason (server error, network): say so and offer to try again, instead of "Loading…" for ever. */
export function LoadFailedScreen({ onRetry, onSignOut }: { onRetry: () => void; onSignOut: () => void }) {
  return (
    <main className="signed-out" data-testid="load-failed">
      <h1>Couldn't load Orcie</h1>
      <p>The server didn't answer as expected. It may be restarting.</p>
      <div className="row">
        <button type="button" className="primary" data-testid="load-retry" onClick={onRetry}>Try again</button>
        <button type="button" className="link" data-testid="load-failed-signout" onClick={onSignOut}>Sign out</button>
      </div>
    </main>
  );
}

function retryText(seconds: number): string {
  if (seconds <= 90) return "in a minute";
  const hours = Math.round(seconds / 3600);
  if (hours < 36) return `in ${Math.max(1, hours)} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(seconds / 86_400);
  return `in ${days} days`;
}

/** D113: the token in a `/join/<token>` address, or undefined. */
export function joinTokenOf(pathname: string = window.location.pathname): string | undefined {
  const m = /^\/join\/([^/]+)\/?$/.exec(pathname);
  return m && isJoinToken(m[1]!) ? m[1] : undefined;
}

/** D113: what someone who opened an invite link sees before signing in. The token goes to the server's Google start only; the
 *  page shows nothing about the owner beyond the Orcie's name, and nothing about who else is in. */
export function JoinPage({ api, token, outcome, onSignedIn }: { api: Pick<Api, "joinInfo" | "joinWithPassword">; token: string; outcome?: Outcome | undefined; onSignedIn?: () => void }) {
  const [info, setInfo] = useState<JoinInfo | undefined | null>(null); // null: loading; undefined: not a working link
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.joinInfo(token)).then((v) => { if (live) setInfo(v); }, () => { if (live) setInfo(undefined); });
    return () => { live = false; };
  }, [api, token]);
  const name = info?.orcieName;
  return (
    <main className="signed-out join-page" data-testid="join-page">
      <p className="so-brand"><Logo />Orcie</p>
      {info === null ? <p className="so-lead" data-testid="join-loading">Checking your invite…</p>
        : info === undefined ? <>
          <h1>This invite link doesn't work</h1>
          <p className="so-lead" data-testid="join-unknown">It may have been used up, expired or been revoked. Ask whoever sent it for a new one.</p>
        </> : <>
          <h1 data-testid="join-title">{name ? <>You're invited to <span className="join-name">{name}</span></> : "You're invited to an Orcie"}</h1>
          {outcome ? <p className="error" role="alert" data-testid="signin-outcome">{OUTCOME_TEXT[outcome]}</p> : null}
          <p className="so-lead">Orcie is a team of AI agents and the people who work with them. Join with your Google account, or with an email and password below. The owner chose what you can see and do here.</p>
          <p><a className="google-signin" data-testid="join-google" rel="noreferrer" href={`/api/auth/google/start?join=${encodeURIComponent(token)}`}>Sign in with Google</a></p>
          <p className="admin-sub" data-testid="join-note">Some invites ask the owner to let you in first; you'll see a waiting page until they do.</p>
          {onSignedIn ? <PasswordJoinForm api={api} token={token} kind={info.kind} onSignedIn={onSignedIn} /> : null}
        </>}
    </main>
  );
}
