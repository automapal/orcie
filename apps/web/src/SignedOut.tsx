import { useEffect, useState } from "react";
import { copyText } from "./copyText";
import { isJoinToken, type Api, type JoinInfo } from "./api";
import type { MemberSessionState, SigninOutcome } from "./contract";
import { Logo } from "./Icons";
import { PasswordJoinForm, PasswordSignIn } from "./Password";
import { t, type TKey, useT } from "./i18n";
import { LanguagePicker } from "./i18n/LanguagePicker";
import { rich } from "./i18n/rich";

// The fixed ?signin= codes (spec 04 section 1, D40). cloud_unreachable arrives with D40's contract; until then it is simply known here.
type Outcome = SigninOutcome | "cloud_unreachable" | "requests_full" | "link_unknown" | "already_member";
// D140: the words are in the catalogs (i18n/en.json, zh-CN.json), one key per code.
const OUTCOME_KEY: Readonly<Record<Outcome, TKey>> = {
  failed: "signin.outcome.failed", cloud_unreachable: "signin.outcome.cloud_unreachable", rate_limited: "signin.outcome.rate_limited",
  requests_full: "signin.outcome.requests_full", disabled: "signin.outcome.disabled",
  // D113: after "Sign in with Google" on a /join link.
  link_unknown: "signin.outcome.link_unknown", already_member: "signin.outcome.already_member",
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
  return Object.prototype.hasOwnProperty.call(OUTCOME_KEY, code) ? (code as Outcome) : "failed";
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
const LAN_LINK_COMMAND = "sudo orcie lan link";

/** Signed out: what Orcie is (first visit) or what happened, then how to get in, step by step (spec 04 section 1). */
export function SignedOut({ api, outcome, onSignedIn }: { api: Api; outcome?: Outcome | undefined; onSignedIn?: () => void }) {
  const [google, setGoogle] = useState(false);
  const [lan, setLan] = useState(false);
  const [copied, setCopied] = useState<"" | "brew" | "folder" | "lan">("");
  const kind = signedOutKind();
  const tr = useT();
  useEffect(() => { Promise.resolve().then(() => api.authMethods()).then((m) => { setGoogle(m.google); setLan(m.lan === true); }).catch(() => undefined); }, [api]);
  const copy = (which: "brew" | "folder" | "lan") => { void copyText(which === "brew" ? SIGNIN_COMMAND : which === "lan" ? LAN_LINK_COMMAND : SIGNIN_COMMAND_FOLDER).then(() => { setCopied(which); setTimeout(() => setCopied(""), 2000); }).catch(() => undefined); };
  // Owner, 2026-12-17: on the home-network address only a link from the server signs you in, so say that and nothing else.
  if (lan) return (
    <main className="signed-out" data-testid="signed-out">
      <div className="so-top"><p className="so-brand"><Logo />Orcie</p><LanguagePicker /></div>
      <div className="so-card" data-testid="signin-lan-card">
        <h1>{tr("signin.lan.title")}</h1>
        <p className="so-lead">{tr("signin.lan.lead")}</p>
        <p className="so-cmd-label">{tr("signin.lan.cmd")}</p>
        <span className="so-cmd"><code>{LAN_LINK_COMMAND}</code><button type="button" className="so-copy" data-testid="signin-lan-copy" onClick={() => copy("lan")}>{tr(copied === "lan" ? "common.copied" : "common.copy")}</button></span>
      </div>
    </main>
  );
  return (
    <main className="signed-out" data-testid="signed-out">
      <div className="so-top"><p className="so-brand"><Logo />Orcie</p><LanguagePicker /></div>
      <h1>{tr(kind === "first" ? "signin.title.first" : kind === "by-hand" ? "signin.title.byHand" : "signin.title.ended")}</h1>
      {outcome ? <p className="error" role="alert" data-testid="signin-outcome">{tr(OUTCOME_KEY[outcome])}</p>
        : <p className="so-lead">{tr(kind === "first" ? "signin.lead.first" : kind === "by-hand" ? "signin.lead.byHand" : "signin.lead.ended")}</p>}
      {google ? <p><a className="google-signin" data-testid="google-signin" href="/api/auth/google/start">{tr("signin.google")}</a></p> : null}
      {onSignedIn ? <PasswordSignIn api={api} onSignedIn={onSignedIn} /> : null}
      <div className="so-card">
        <h2>{tr(google ? "signin.card.owner" : "signin.card")}</h2>
        <ol className="so-steps">
          <li>{tr("signin.step.terminal")}</li>
          <li>{tr("signin.step.run")} <span className="so-cmd"><code>{SIGNIN_COMMAND}</code><button type="button" className="so-copy" data-testid="signin-copy" onClick={() => copy("brew")}>{tr(copied === "brew" ? "common.copied" : "common.copy")}</button></span>
            <span className="so-alt" data-testid="signin-alt">{tr("signin.step.alt")} <span className="so-cmd"><code>{SIGNIN_COMMAND_FOLDER}</code><button type="button" className="so-copy" data-testid="signin-copy-folder" onClick={() => copy("folder")}>{tr(copied === "folder" ? "common.copied" : "common.copy")}</button></span></span></li>
          <li>{tr("signin.step.open")}</li>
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
  get heading() { return t("twostep.first.heading"); },
  get lead() { return t("twostep.first.lead"); },
  get lan() { return t("twostep.first.lan"); },
  get after() { return t("twostep.first.after"); },
};
// D141: the commands stay as written in every language.
const ENROLL_CMD = "orcie 2fa enroll";
const SUDO_ENROLL_CMD = "sudo orcie 2fa enroll";
const SIGNIN_CMD = "orcie signin";
const SUDO_SIGNIN_CMD = "sudo orcie signin";
const SSH_CMD = "ssh -L PORT:127.0.0.1:PORT you@server";
export function SetupTwoStepFirstScreen({ onRetry, onSignOut, lan = false }: { onRetry: () => void; onSignOut: () => void; lan?: boolean }) {
  const tr = useT();
  return (
    <main className="signed-out" data-testid="setup-two-step-first">
      <h1>{SETUP_TWO_STEP_TEXT.heading}</h1>
      <p data-testid="setup-two-step-lead">{SETUP_TWO_STEP_TEXT.lead}</p>
      {lan ? <p data-testid="setup-two-step-lan">{SETUP_TWO_STEP_TEXT.lan}</p> : null}
      <p data-testid="setup-two-step-enroll">{rich(tr("twostep.first.enroll"), { enroll: <code>{ENROLL_CMD}</code>, sudoEnroll: <code>{SUDO_ENROLL_CMD}</code> })}</p>
      <p data-testid="setup-two-step-how">{rich(tr("twostep.first.how"), { signin: <code>{SIGNIN_CMD}</code>, sudoSignin: <code>{SUDO_SIGNIN_CMD}</code> })}</p>
      <p className="admin-sub">{rich(tr("twostep.first.ssh"), { ssh: <code>{SSH_CMD}</code> })}</p>
      <p>{SETUP_TWO_STEP_TEXT.after}</p>
      <div className="row">
        <button type="button" className="primary" data-testid="setup-two-step-retry" onClick={onRetry}>{tr("twostep.first.retry")}</button>
        <button type="button" className="link" data-testid="setup-two-step-signout" onClick={onSignOut}>{tr("twostep.first.signOut")}</button>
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
          {outcome ? <p className="error" role="alert" data-testid="signin-outcome">{t(OUTCOME_KEY[outcome])}</p> : null}
          <p className="so-lead">Orcie is a team of AI agents and the people who work with them. Join with your Google account, or with an email and password below. The owner chose what you can see and do here.</p>
          <p><a className="google-signin" data-testid="join-google" rel="noreferrer" href={`/api/auth/google/start?join=${encodeURIComponent(token)}`}>Sign in with Google</a></p>
          <p className="admin-sub" data-testid="join-note">Some invites ask the owner to let you in first; you'll see a waiting page until they do.</p>
          {onSignedIn ? <PasswordJoinForm api={api} token={token} kind={info.kind} onSignedIn={onSignedIn} /> : null}
        </>}
    </main>
  );
}
